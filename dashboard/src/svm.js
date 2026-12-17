'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MODEL_PATH = path.join(__dirname, 'svm_model.json');
let cachedModel = null;

function loadSvmModel() {
  if (cachedModel) return cachedModel;
  if (!fs.existsSync(MODEL_PATH)) return null;
  try {
    cachedModel = JSON.parse(fs.readFileSync(MODEL_PATH, 'utf8'));
    return cachedModel;
  } catch (err) {
    console.error('[SVM] Gagal memuat svm_model.json:', err.message);
    return null;
  }
}

function standardize(x, scaler) {
  const out = new Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const s = scaler.scale[i] || 1;
    out[i] = (x[i] - scaler.mean[i]) / s;
  }
  return out;
}

function ovoLinearDecision(xScaled, model) {
  const nClasses = model.classes.length;
  const nPairs = (nClasses * (nClasses - 1)) / 2;
  const dec = new Array(nPairs);
  for (let p = 0; p < nPairs; p++) {
    const w = model.coef[p];
    let sum = model.intercept[p];
    for (let j = 0; j < xScaled.length; j++) {
      sum += w[j] * xScaled[j];
    }
    dec[p] = sum;
  }
  return dec;
}

function ovoRbfDecision(xScaled, model) {
  const nClasses = model.classes.length;
  const svs = model.support_vectors;
  const nSv = svs.length;
  const gamma = model.gamma;

  // Kernel values k(x, sv_s)
  const kvals = new Array(nSv);
  for (let s = 0; s < nSv; s++) {
    const sv = svs[s];
    let distSq = 0;
    for (let j = 0; j < xScaled.length; j++) {
      const diff = xScaled[j] - sv[j];
      distSq += diff * diff;
    }
    kvals[s] = Math.exp(-gamma * distSq);
  }

  // Support vector index offsets per class
  const starts = new Array(nClasses);
  let offset = 0;
  for (let c = 0; c < nClasses; c++) {
    starts[c] = offset;
    offset += model.n_support[c];
  }

  const dec = [];
  let p = 0;
  for (let i = 0; i < nClasses; i++) {
    for (let j = i + 1; j < nClasses; j++) {
      let sum = model.intercept[p];
      const si = starts[i];
      const ci = model.n_support[i];
      const sj = starts[j];
      const cj = model.n_support[j];
      const dualRowJ = model.dual_coef[j - 1];
      const dualRowI = model.dual_coef[i];

      for (let k = 0; k < ci; k++) {
        sum += dualRowJ[si + k] * kvals[si + k];
      }
      for (let k = 0; k < cj; k++) {
        sum += dualRowI[sj + k] * kvals[sj + k];
      }
      dec.push(sum);
      p++;
    }
  }
  return dec;
}

// Exact scikit-learn OvO -> OvR conversion (monotonic tie-breaking)
function predictFromOvo(ovoDec, classes) {
  const n = classes.length;
  const votes = new Array(n).fill(0);
  const sumConf = new Array(n).fill(0);

  let p = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = ovoDec[p++];
      if (d > 0) votes[i] += 1;
      else votes[j] += 1;
      sumConf[i] += d;
      sumConf[j] -= d;
    }
  }

  const ovrScores = new Array(n);
  let bestIdx = 0;
  for (let c = 0; c < n; c++) {
    ovrScores[c] = votes[c] + sumConf[c] / (3 * (Math.abs(sumConf[c]) + 1));
    if (ovrScores[c] > ovrScores[bestIdx]) bestIdx = c;
  }

  // Intuitive confidence from pairwise margins against the winning class
  let minMargin = Infinity;
  p = 0;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const d = ovoDec[p++];
      if (i === bestIdx) minMargin = Math.min(minMargin, d);
      else if (j === bestIdx) minMargin = Math.min(minMargin, -d);
    }
  }
  // Map margin via sigmoid into [0.5, 0.99] when positive
  const confidence = Number.isFinite(minMargin)
    ? Math.max(0.34, Math.min(0.99, 1 / (1 + Math.exp(-Math.max(-6, Math.min(6, minMargin))))))
    : 0.5;

  return {
    phase: classes[bestIdx],
    confidence: Number(confidence.toFixed(3)),
    ovr_scores: Object.fromEntries(classes.map((c, idx) => [c, Number(ovrScores[idx].toFixed(4))]))
  };
}

function predictSubmodel(xRaw, submodel) {
  const xScaled = standardize(xRaw, submodel.scaler);
  const ovo = submodel.kernel === 'linear'
    ? ovoLinearDecision(xScaled, submodel)
    : ovoRbfDecision(xScaled, submodel);
  return predictFromOvo(ovo, submodel.classes);
}

function phaseToLevel(phase) {
  const p = String(phase || '').toLowerCase();
  if (p.includes('lewat') || p.includes('over')) return 'overripe';
  if (p.includes('aktif') || p.includes('matang')) return 'active';
  if (p.includes('awal')) return 'early';
  return 'idle';
}

function classifyWithSvm(reading) {
  const bundle = loadSvmModel();
  if (!bundle) return null;
  if (!reading || !reading.values) {
    return {
      phase: 'Menunggu Data',
      level: 'idle',
      method: 'svm',
      reason: 'Model SVM siap — menunggu pembacaan sensor dari ESP32-C3.'
    };
  }

  const keys = ['mq3', 'mq135', 'mq2', 'mq137'];
  const vArr = keys.map((k) => {
    const val = reading.values[k]?.value;
    return Number.isFinite(val) ? val : null;
  });

  if (vArr.some((v) => v === null)) {
    return {
      phase: 'Data Tidak Lengkap',
      level: 'idle',
      method: 'svm',
      reason: 'Model SVM memerlukan pembacaan keempat sensor wajib (MQ-3, MQ-135, MQ-2, MQ-137).'
    };
  }

  const dvArr = keys.map((k) => {
    const dv = reading.values[k]?.delta_v;
    return Number.isFinite(dv) ? dv : null;
  });
  const hasAllDv = dvArr.every((v) => v !== null);

  let pred;
  let featureMode;
  let submodel;
  if (hasAllDv && bundle.primary_v_dv) {
    submodel = bundle.primary_v_dv;
    featureMode = 'v_dv';
    pred = predictSubmodel([...vArr, ...dvArr], submodel);
  } else if (bundle.fallback_v_only) {
    submodel = bundle.fallback_v_only;
    featureMode = 'v_only';
    pred = predictSubmodel(vArr, submodel);
  } else {
    return null;
  }

  const cvPct = submodel.metrics?.row_accuracy
    ? `${(submodel.metrics.row_accuracy * 100).toFixed(1)}%`
    : '';
  const kernelLabel = submodel.kernel === 'linear' ? 'Linear' : 'RBF';
  const modeLabel = featureMode === 'v_dv' ? 'V+ΔV' : '4V';
  const confPct = `${Math.round(pred.confidence * 100)}%`;

  const fmtV = (v) => `${v.toFixed(2)}V`;
  const reason = `SVM ${kernelLabel} (${modeLabel}${cvPct ? ` · akurasi CV ${cvPct}` : ''}) · keyakinan ${confPct} — MQ-3 ${fmtV(vArr[0])}, MQ-135 ${fmtV(vArr[1])}, MQ-2 ${fmtV(vArr[2])}, MQ-137 ${fmtV(vArr[3])}`;

  return {
    phase: pred.phase,
    level: phaseToLevel(pred.phase),
    method: 'svm',
    feature_mode: featureMode,
    confidence: pred.confidence,
    ovr_scores: pred.ovr_scores,
    model_metrics: submodel.metrics || null,
    reason
  };
}

module.exports = {
  loadSvmModel,
  predictSubmodel,
  classifyWithSvm
};
