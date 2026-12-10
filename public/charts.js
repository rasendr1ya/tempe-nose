'use strict';

(function (global) {
  function getThemeColors() {
    const cs = getComputedStyle(document.documentElement);
    return {
      text: cs.getPropertyValue('--text').trim() || '#13221a',
      muted: cs.getPropertyValue('--muted').trim() || '#52685b',
      border: cs.getPropertyValue('--border').trim() || '#d7e2d9',
      surface: cs.getPropertyValue('--surface').trim() || '#ffffff',
      brand: cs.getPropertyValue('--brand').trim() || '#0f6e3f'
    };
  }

  function prepCanvas(canvas) {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.max(1, window.devicePixelRatio || 1);
    const w = Math.max(10, Math.floor(rect.width));
    const h = Math.max(10, Math.floor(rect.height));
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }

  function formatShortTime(wibStr) {
    if (!wibStr) return '';
    const parts = String(wibStr).split(' ');
    return parts[1] || wibStr;
  }

  class LineChart {
    constructor(canvas, tooltipEl) {
      this.canvas = canvas;
      this.tooltipEl = tooltipEl;
      this.rows = [];
      this.series = [];
      this.metric = 'value';
      this.emptyMessage = '';
      this.hoverIndex = -1;
      this.pad = { top: 18, right: 20, bottom: 34, left: 58 };

      canvas.addEventListener('pointermove', (e) => this.onMove(e));
      canvas.addEventListener('pointerleave', () => {
        this.hoverIndex = -1;
        if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
        this.render();
      });

      this.ro = new ResizeObserver(() => this.render());
      this.ro.observe(canvas);
    }

    setData(rows, series, metric, emptyMessage = '') {
      this.rows = rows || [];
      this.series = series || [];
      this.metric = metric || 'value';
      this.emptyMessage = emptyMessage || '';
      if (!this.rows.length) {
        this.hoverIndex = -1;
        if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
      }
      this.render();
    }

    getPointVal(row, sensorKey) {
      const entry = row.values?.[sensorKey];
      if (!entry) return null;
      const v = entry[this.metric];
      return Number.isFinite(v) ? v : null;
    }

    onMove(e) {
      if (!this.rows.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const plotW = rect.width - this.pad.left - this.pad.right;
      if (plotW <= 10 || x < this.pad.left || x > rect.width - this.pad.right) {
        this.hoverIndex = -1;
        if (this.tooltipEl) this.tooltipEl.classList.add('hidden');
        this.render();
        return;
      }
      const n = this.rows.length;
      const idx = n === 1
        ? 0
        : Math.max(0, Math.min(n - 1, Math.round(((x - this.pad.left) / plotW) * (n - 1))));

      this.hoverIndex = idx;
      this.render();
      this.updateTooltip(idx, e.clientX - rect.left, e.clientY - rect.top, rect.width);
    }

    updateTooltip(idx, px, py, containerW) {
      if (!this.tooltipEl) return;
      const row = this.rows[idx];
      if (!row) {
        this.tooltipEl.classList.add('hidden');
        return;
      }

      const unitSuffix = this.metric === 'rs_kohm'
        ? ' kΩ'
        : this.metric === 'raw_adc'
          ? ' adc'
          : this.metric === 'delta_v'
            ? ' ΔV'
            : '';

      const lines = this.series
        .filter((s) => s.visible)
        .map((s) => {
          const val = this.getPointVal(row, s.sensor_key);
          const u = this.metric === 'value' ? ` ${s.unit || 'V'}` : unitSuffix;
          const formatted = val === null ? '—' : (this.metric === 'raw_adc' ? Math.round(val) : val.toFixed(3)) + u;
          return `<div class="tooltip-row">
            <span><span class="color-swatch" style="background:${s.color}"></span> ${s.name}</span>
            <strong class="tabular">${formatted}</strong>
          </div>`;
        })
        .join('');

      const stageTag = row.stage ? ` · ${row.stage}` : '';
      this.tooltipEl.innerHTML = `
        <div class="tooltip-time">#${row.id} · ${row.timestamp_wib}${stageTag}</div>
        ${lines}
      `;
      this.tooltipEl.classList.remove('hidden');

      const tipW = this.tooltipEl.offsetWidth || 190;
      const left = px + 14 + tipW > containerW ? Math.max(8, px - tipW - 14) : px + 14;
      const top = Math.max(8, Math.min(py - 10, this.canvas.clientHeight - this.tooltipEl.offsetHeight - 8));
      this.tooltipEl.style.left = `${left}px`;
      this.tooltipEl.style.top = `${top}px`;
    }

    render() {
      const { ctx, w, h } = prepCanvas(this.canvas);
      const theme = getThemeColors();
      ctx.clearRect(0, 0, w, h);

      const { top, right, bottom, left } = this.pad;
      const plotW = w - left - right;
      const plotH = h - top - bottom;
      if (plotW <= 20 || plotH <= 20) return;

      const visibleSeries = this.series.filter((s) => s.visible);

      if (!this.rows.length || !visibleSeries.length) {
        ctx.strokeStyle = theme.border;
        ctx.strokeRect(left, top, plotW, plotH);
        ctx.fillStyle = theme.muted;
        ctx.font = '600 13px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          !this.rows.length
            ? (this.emptyMessage || 'Menunggu data sensor masuk ke database SQLite dari ESP32-C3...')
            : 'Pilih minimal satu sensor pada legenda di atas.',
          left + plotW / 2,
          top + plotH / 2
        );
        return;
      }

      // Compute Y bounds
      let minY = Infinity;
      let maxY = -Infinity;
      for (const row of this.rows) {
        for (const s of visibleSeries) {
          const v = this.getPointVal(row, s.sensor_key);
          if (v !== null) {
            if (v < minY) minY = v;
            if (v > maxY) maxY = v;
          }
        }
      }

      if (!Number.isFinite(minY)) {
        ctx.fillStyle = theme.muted;
        ctx.font = '600 13px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(
          this.metric === 'delta_v'
            ? 'Klik "Kalibrasi Baseline (Udara Bersih)" terlebih dahulu untuk melihat grafik ΔV.'
            : 'Belum ada nilai untuk metrik ini pada rentang data terpilih.',
          left + plotW / 2,
          top + plotH / 2
        );
        return;
      }

      if (minY === maxY) {
        const padVal = Math.max(0.2, Math.abs(minY) * 0.15);
        minY -= padVal;
        maxY += padVal;
      } else {
        const span = maxY - minY;
        minY -= span * 0.08;
        maxY += span * 0.1;
      }
      if (this.metric === 'value' && minY > 0 && minY < 0.3) minY = 0;

      const n = this.rows.length;
      const xOf = (i) => (n === 1 ? left + plotW / 2 : left + (i / (n - 1)) * plotW);
      const yOf = (v) => top + plotH - ((v - minY) / (maxY - minY)) * plotH;

      // Stage background shading (sampling vs purge)
      for (let i = 0; i < n; i++) {
        const st = this.rows[i].stage;
        if (st === 'sampling' || st === 'purge') {
          const x1 = i === 0 ? left : (xOf(i - 1) + xOf(i)) / 2;
          const x2 = i === n - 1 ? left + plotW : (xOf(i) + xOf(i + 1)) / 2;
          ctx.fillStyle = st === 'sampling' ? 'rgba(15, 110, 63, 0.06)' : 'rgba(217, 119, 6, 0.08)';
          ctx.fillRect(x1, top, Math.max(1, x2 - x1), plotH);
        }
      }

      // Horizontal gridlines & Y ticks
      const ticks = 5;
      ctx.font = '11px ui-monospace, SFMono-Regular, Consolas, monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (let t = 0; t <= ticks; t++) {
        const frac = t / ticks;
        const val = minY + frac * (maxY - minY);
        const y = yOf(val);
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(left, y);
        ctx.lineTo(left + plotW, y);
        ctx.stroke();

        ctx.fillStyle = theme.muted;
        const label = this.metric === 'raw_adc' ? Math.round(val).toString() : val.toFixed(2);
        ctx.fillText(label, left - 8, y);
      }

      // Zero line for delta_v
      if (this.metric === 'delta_v' && minY < 0 && maxY > 0) {
        const zy = yOf(0);
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = theme.muted;
        ctx.beginPath();
        ctx.moveTo(left, zy);
        ctx.lineTo(left + plotW, zy);
        ctx.stroke();
        ctx.restore();
      }

      // X axis time ticks
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = theme.muted;
      const xTickCount = Math.min(6, n);
      for (let k = 0; k < xTickCount; k++) {
        const idx = xTickCount === 1 ? 0 : Math.round((k / (xTickCount - 1)) * (n - 1));
        const x = xOf(idx);
        ctx.fillText(formatShortTime(this.rows[idx].timestamp_wib), x, top + plotH + 10);
      }

      // Draw each series line
      for (const s of visibleSeries) {
        ctx.strokeStyle = s.color;
        ctx.lineWidth = 2.2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.beginPath();
        let started = false;
        for (let i = 0; i < n; i++) {
          const v = this.getPointVal(this.rows[i], s.sensor_key);
          if (v === null) {
            started = false;
            continue;
          }
          const x = xOf(i);
          const y = yOf(v);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();

        // Draw point dots if few points
        if (n <= 40) {
          ctx.fillStyle = s.color;
          for (let i = 0; i < n; i++) {
            const v = this.getPointVal(this.rows[i], s.sensor_key);
            if (v === null) continue;
            ctx.beginPath();
            ctx.arc(xOf(i), yOf(v), 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Hover crosshair
      if (this.hoverIndex >= 0 && this.hoverIndex < n) {
        const hx = xOf(this.hoverIndex);
        ctx.save();
        ctx.strokeStyle = theme.muted;
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(hx, top);
        ctx.lineTo(hx, top + plotH);
        ctx.stroke();
        ctx.restore();

        for (const s of visibleSeries) {
          const v = this.getPointVal(this.rows[this.hoverIndex], s.sensor_key);
          if (v === null) continue;
          ctx.fillStyle = s.color;
          ctx.strokeStyle = theme.surface;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(hx, yOf(v), 4.8, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    }
  }

  class RadarChart {
    constructor(canvas) {
      this.canvas = canvas;
      this.sensors = [];
      this.latest = null;
      this.ro = new ResizeObserver(() => this.render());
      this.ro.observe(canvas);
    }

    setData(sensors, latestReading) {
      this.sensors = sensors || [];
      this.latest = latestReading || null;
      this.render();
    }

    render() {
      const { ctx, w, h } = prepCanvas(this.canvas);
      const theme = getThemeColors();
      ctx.clearRect(0, 0, w, h);

      const items = this.sensors.filter((s) => s.is_active && s.unit === 'V');
      if (items.length < 3 || !this.latest) {
        ctx.fillStyle = theme.muted;
        ctx.font = '600 13px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(
          !this.latest
            ? 'Pola aroma tampil otomatis saat data sensor diterima.'
            : 'Perlu minimal 3 sensor tegangan aktif untuk grafik radar.',
          w / 2,
          h / 2
        );
        return;
      }

      const cx = w / 2;
      const cy = h / 2 + 4;
      const radius = Math.min(w, h) * 0.34;
      const maxVal = 5.0; // ADS1115 0–5V MQ range
      const count = items.length;

      // Concentric rings
      for (let r = 1; r <= 5; r++) {
        const rad = (radius * r) / 5;
        ctx.strokeStyle = theme.border;
        ctx.lineWidth = 1;
        ctx.beginPath();
        for (let i = 0; i < count; i++) {
          const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
          const x = cx + Math.cos(ang) * rad;
          const y = cy + Math.sin(ang) * rad;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.closePath();
        ctx.stroke();
      }

      // Axes & Labels
      ctx.font = '700 12px system-ui, sans-serif';
      for (let i = 0; i < count; i++) {
        const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        const x = cx + Math.cos(ang) * radius;
        const y = cy + Math.sin(ang) * radius;
        ctx.strokeStyle = theme.border;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(x, y);
        ctx.stroke();

        const lx = cx + Math.cos(ang) * (radius + 22);
        const ly = cy + Math.sin(ang) * (radius + 18);
        ctx.fillStyle = theme.text;
        ctx.textAlign = Math.cos(ang) > 0.2 ? 'left' : Math.cos(ang) < -0.2 ? 'right' : 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(items[i].name, lx, ly);
      }

      // Baseline polygon (dashed)
      const hasBaseline = items.some((s) => Number.isFinite(s.baseline_v));
      if (hasBaseline) {
        ctx.save();
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = theme.muted;
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        items.forEach((s, i) => {
          const v = Math.max(0, Math.min(maxVal, Number.isFinite(s.baseline_v) ? s.baseline_v : 0));
          const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
          const x = cx + Math.cos(ang) * (radius * (v / maxVal));
          const y = cy + Math.sin(ang) * (radius * (v / maxVal));
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.closePath();
        ctx.stroke();
        ctx.restore();
      }

      // Live polygon
      ctx.fillStyle = 'rgba(15, 110, 63, 0.22)';
      ctx.strokeStyle = theme.brand;
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      items.forEach((s, i) => {
        const raw = this.latest.values?.[s.sensor_key]?.value ?? 0;
        const v = Math.max(0, Math.min(maxVal, raw));
        const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        const x = cx + Math.cos(ang) * (radius * (v / maxVal));
        const y = cy + Math.sin(ang) * (radius * (v / maxVal));
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Vertex dots
      items.forEach((s, i) => {
        const raw = this.latest.values?.[s.sensor_key]?.value ?? 0;
        const v = Math.max(0, Math.min(maxVal, raw));
        const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        const x = cx + Math.cos(ang) * (radius * (v / maxVal));
        const y = cy + Math.sin(ang) * (radius * (v / maxVal));
        ctx.fillStyle = s.color;
        ctx.beginPath();
        ctx.arc(x, y, 4.2, 0, Math.PI * 2);
        ctx.fill();
      });
    }
  }

  function drawSparkline(canvas, values, color) {
    if (!canvas) return;
    const { ctx, w, h } = prepCanvas(canvas);
    ctx.clearRect(0, 0, w, h);
    const nums = values.filter((v) => Number.isFinite(v));
    if (nums.length < 2) return;

    let min = Math.min(...nums);
    let max = Math.max(...nums);
    if (min === max) {
      min -= 0.1;
      max += 0.1;
    }

    const pad = 4;
    ctx.strokeStyle = color || '#0f6e3f';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    nums.forEach((v, i) => {
      const x = pad + (i / (nums.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - min) / (max - min)) * (h - pad * 2);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();
  }

  global.ENoseCharts = { LineChart, RadarChart, drawSparkline };
})(window);
