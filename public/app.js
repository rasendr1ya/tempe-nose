'use strict';

(function () {
  const state = {
    summary: null,
    sensors: [],
    sessions: [],
    chartRows: [],
    hiddenSeries: new Set(),
    chartMetric: 'value',
    chartWindow: '180',
    chartSessionId: '',
    dbPageOffset: 0,
    dbPageLimit: 50,
    dbFilterSession: '',
    dbFilterStage: '',
    dbTotalFiltered: 0
  };

  let lineChart = null;
  let eventSource = null;

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function toast(msg, isError = false) {
    const region = $('#toast-region');
    const el = document.createElement('div');
    el.className = `toast${isError ? ' error' : ''}`;
    el.textContent = msg;
    region.appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) },
      ...opts
    });
    const data = await res.json();
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ==================== DIALOG LIGHT-DISMISS FALLBACK ====================
  function setupDialogFallbacks() {
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dialog of $$('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
        dialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && outside(e, dialog)) dialog.close();
        });
      }
    }
  }

  function confirmModal(title, message) {
    const dlg = $('#confirm-dialog');
    $('#confirm-dialog-title').textContent = title;
    $('#confirm-dialog-message').textContent = message;
    dlg.returnValue = '';
    return new Promise((resolve) => {
      const onClose = () => {
        const val = dlg.returnValue;
        dlg.returnValue = '';
        dlg.removeEventListener('close', onClose);
        resolve(val === 'confirm');
      };
      dlg.addEventListener('close', onClose);
      dlg.showModal();
    });
  }

  // ==================== THEME ====================
  function initTheme() {
    const saved = localStorage.getItem('enose_theme');
    if (saved === 'light' || saved === 'dark') {
      document.documentElement.dataset.theme = saved;
    }
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', () => lineChart?.render());

    $('#btn-theme-toggle').addEventListener('click', () => {
      const current = document.documentElement.dataset.theme;
      const isDarkNow = current === 'dark' || (!current && mq.matches);
      const next = isDarkNow ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      localStorage.setItem('enose_theme', next);
      lineChart?.render();
    });
  }

  // ==================== NAVIGATION ====================
  function switchTab(tabName) {
    for (const btn of $$('.nav-pill')) {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    }
    for (const panel of $$('.tab-panel')) {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    }
    if (tabName === 'monitor') {
      setTimeout(() => lineChart?.render(), 20);
    } else if (tabName === 'database') {
      loadDatabaseTable();
    } else if (tabName === 'acquisition') {
      loadSessions();
    }
  }

  function switchSubtab(subName) {
    for (const btn of $$('.subtab-btn')) {
      btn.classList.toggle('active', btn.dataset.subtab === subName);
    }
    for (const panel of $$('.subtab-panel')) {
      panel.classList.toggle('active', panel.id === `subtab-${subName}`);
    }
    if (subName === 'db-view') loadDatabaseTable();
  }

  // ==================== LIVE PHASE STATUS CARD ====================
  function renderPhaseStatus() {
    const isOnline = Boolean(state.summary?.device?.is_online);
    const card = $('#phase-status-card');
    if (!isOnline) {
      card.className = 'phase-card idle';
      $('#phase-status-name').textContent = '—';
      $('#phase-status-reason').textContent = 'ESP32 offline — hubungkan alat untuk memantau fase fermentasi secara realtime.';
      return;
    }

    const cls = state.summary?.classification || {
      phase: 'Belum Diatur',
      level: 'idle',
      reason: 'Kumpulkan data 3 fase dulu, lalu klik "Atur Batas Fase" untuk mengaktifkan klasifikasi otomatis.'
    };
    card.className = `phase-card ${cls.level || 'idle'}`;
    $('#phase-status-name').textContent = cls.phase || 'Belum Diatur';
    $('#phase-status-reason').textContent = cls.reason || '';
  }

  function openRulesDialog() {
    const r = state.summary?.phase_rules || {};
    $('#rf-enabled').checked = Boolean(r.enabled);
    $('#rf-metric').value = r.metric === 'value' ? 'value' : 'delta_v';
    $('#rf-act-mq3').value = r.active_mq3 ?? '';
    $('#rf-act-mq2').value = r.active_mq2 ?? '';
    $('#rf-act-mq135').value = r.active_mq135 ?? '';
    $('#rf-over-mq137').value = r.overripe_mq137 ?? '';
    $('#rf-over-mq135').value = r.overripe_mq135 ?? '';
    $('#rules-dialog').showModal();
  }

  // ==================== RENDER SUMMARY ====================
  function renderSummary() {
    const s = state.summary;
    if (!s) return;

    state.sensors = s.sensors || [];
    const activeSensors = state.sensors.filter((x) => x.is_active === 1);
    const dev = s.device || {};

    // Topbar Online Badge
    const pill = $('#device-pill');
    pill.classList.toggle('online', Boolean(dev.is_online));
    pill.classList.toggle('offline', !dev.is_online);
    $('#device-pill-text').textContent = dev.is_online ? 'Online' : 'Offline';

    // Compact status strip
    $('#kpi-total-readings').textContent = String(s.total_readings);
    const pct = Math.min(100, Math.round((s.total_readings / 200) * 100));
    $('#kpi-progress-bar').style.width = `${pct}%`;
    $('#kpi-last-update').textContent = (dev.is_online && s.latest_reading)
      ? `${s.latest_reading.timestamp_wib}`
      : '—';

    // Relay toggle button
    const relayBtn = $('#btn-relay-toggle');
    const relayOn = Boolean(dev.relay_desired);
    relayBtn.classList.toggle('relay-on', relayOn);
    $('#relay-btn-label').textContent = relayOn ? 'Kipas: ON' : 'Kipas: OFF';

    // Subtab sensor badge
    $('#subtab-sensor-count').textContent = String(activeSensors.length);

    if (dev.sample_interval_ms) {
      const sel = $('#select-interval');
      if (Array.from(sel.options).some((o) => Number(o.value) === Number(dev.sample_interval_ms))) {
        sel.value = String(dev.sample_interval_ms);
      }
    }

    renderPhaseStatus();
    renderActiveSessionBanner();
    renderSensorCards();
    renderChartLegend();
    updateMainChart();
    renderSensorManager();
    renderTargetMatrix();
    renderSetupUrls();
  }

  // ==================== SESSION BANNER ====================
  function renderActiveSessionBanner() {
    const sess = state.summary?.active_session;
    const banner = $('#active-session-banner');
    if (!sess || (sess.status !== 'active' && sess.status !== 'purging')) {
      banner.classList.add('hidden');
      return;
    }

    banner.classList.remove('hidden');
    const isPurging = sess.status === 'purging' || sess.stage === 'purge';
    banner.classList.toggle('purging', isPurging);

    const badge = $('#banner-stage-badge');
    badge.textContent = isPurging ? 'PURGE' : 'SAMPLING';
    badge.className = `stage-badge ${isPurging ? 'purge' : 'sampling'}`;

    $('#banner-session-title').textContent = sess.title;
    $('#banner-session-meta').textContent = `${sess.fermentation_phase} · ${sess.condition_group} #${sess.trial_number}`;
    $('#btn-banner-purge').classList.toggle('hidden', isPurging);
    updateBannerCountdown();
  }

  function updateBannerCountdown() {
    const sess = state.summary?.active_session;
    if (!sess || (sess.status !== 'active' && sess.status !== 'purging')) return;
    const isPurging = sess.status === 'purging' || sess.stage === 'purge';
    const targetSec = isPurging ? sess.purge_duration_sec : sess.sample_duration_sec;
    const elapsed = Math.floor((Date.now() - sess.stage_started_ms) / 1000);
    const remain = Math.max(0, targetSec - elapsed);
    const mm = String(Math.floor(remain / 60)).padStart(2, '0');
    const ss = String(remain % 60).padStart(2, '0');
    $('#banner-timer').textContent = `${mm}:${ss}`;
  }

  // ==================== MINIMALIST SENSOR CARDS ====================
  function renderSensorCards() {
    const grid = $('#sensor-cards-grid');
    const activeSensors = state.sensors.filter((x) => x.is_active === 1);
    const isOnline = Boolean(state.summary?.device?.is_online);
    const latest = isOnline ? state.summary?.latest_reading : null;

    grid.innerHTML = activeSensors.map((s) => {
      const rv = latest?.values?.[s.sensor_key];
      const val = rv?.value;
      const delta = rv?.delta_v;
      const hasVal = isOnline && Number.isFinite(val);
      const isSpike = isOnline && Number.isFinite(delta) && Math.abs(delta) >= (s.alert_delta || 0.12);

      let deltaHtml = '';
      if (!isOnline) {
        deltaHtml = '<span class="delta-pill tabular">—</span>';
      } else if (Number.isFinite(delta)) {
        const sign = delta >= 0 ? '+' : '';
        deltaHtml = `<span class="delta-pill ${isSpike ? 'spike' : ''} tabular">${sign}${delta.toFixed(3)} ${escapeHtml(s.unit)}</span>`;
      } else {
        deltaHtml = `<span class="delta-pill">${escapeHtml(s.pcb_slot.split('·')[0].trim())}</span>`;
      }

      return `
        <article class="sensor-card ${isSpike ? 'responding' : ''}" style="--sensor-color:${escapeHtml(s.color)}" title="${escapeHtml(s.pcb_slot)} · RL ${s.rl_kohm}kΩ">
          <div class="sensor-head">
            <div class="sensor-name">
              <span class="color-swatch" style="background:${escapeHtml(s.color)}"></span>
              ${escapeHtml(s.name)}
            </div>
            <span class="sensor-target">${escapeHtml(s.gas_target || s.pcb_slot)}</span>
          </div>

          <div class="sensor-val-row">
            <div class="tabular">
              <span class="sensor-big-val">${hasVal ? val.toFixed(3) : '—'}</span>
              ${hasVal ? `<span class="sensor-unit">${escapeHtml(s.unit)}</span>` : ''}
            </div>
            ${deltaHtml}
          </div>

          <canvas class="sparkline-canvas" data-spark="${escapeHtml(s.sensor_key)}" aria-hidden="true"></canvas>
        </article>
      `;
    }).join('');

    const recent = isOnline ? state.chartRows.slice(-40) : [];
    for (const s of activeSensors) {
      const cvs = grid.querySelector(`canvas[data-spark="${CSS.escape(s.sensor_key)}"]`);
      if (!cvs) continue;
      const vals = recent.map((r) => r.values?.[s.sensor_key]?.value).filter(Number.isFinite);
      window.ENoseCharts.drawSparkline(cvs, vals, s.color);
    }
  }

  // ==================== CHART ====================
  function renderChartLegend() {
    const activeSensors = state.sensors.filter((x) => x.is_active === 1);
    const wrap = $('#chart-legend');
    wrap.innerHTML = activeSensors.map((s) => {
      const off = state.hiddenSeries.has(s.sensor_key);
      return `
        <button type="button" class="legend-chip ${off ? 'off' : ''}" data-key="${escapeHtml(s.sensor_key)}">
          <span class="color-swatch" style="background:${escapeHtml(s.color)}"></span>
          ${escapeHtml(s.name)}
        </button>
      `;
    }).join('');

    for (const btn of wrap.querySelectorAll('.legend-chip')) {
      btn.addEventListener('click', () => {
        const k = btn.dataset.key;
        if (state.hiddenSeries.has(k)) state.hiddenSeries.delete(k);
        else state.hiddenSeries.add(k);
        renderChartLegend();
        updateMainChart();
      });
    }
  }

  function updateMainChart() {
    if (!lineChart) return;
    const isOnline = Boolean(state.summary?.device?.is_online);
    const activeSensors = state.sensors
      .filter((x) => x.is_active === 1)
      .map((s) => ({ ...s, visible: !state.hiddenSeries.has(s.sensor_key) }));

    // Saat offline di mode live monitoring, kosongkan grafik agar jelas tidak ada data live.
    // Jika user sengaja memilih "Per sesi" untuk melihat riwayat sesi tersimpan, tetap tampilkan.
    const hideBecauseOffline = !isOnline && state.chartWindow !== 'session';
    const rowsToShow = hideBecauseOffline ? [] : state.chartRows;
    const msg = hideBecauseOffline ? 'ESP32 Offline — hubungkan alat untuk melihat grafik realtime.' : '';
    lineChart.setData(rowsToShow, activeSensors, state.chartMetric, msg);
  }

  async function loadChartData() {
    const params = new URLSearchParams({ order: 'DESC' });
    if (state.chartWindow === 'session' && state.chartSessionId) {
      params.set('session_id', state.chartSessionId);
      params.set('limit', '1000');
    } else {
      params.set('limit', String(Number(state.chartWindow) || 180));
    }
    const res = await api(`/api/readings?${params.toString()}`);
    state.chartRows = (res.rows || []).reverse();
    updateMainChart();
    renderSensorCards();
  }

  // ==================== TARGET MATRIX & SESSIONS ====================
  function renderTargetMatrix() {
    const matrix = state.summary?.target_progress?.matrix || [];
    const tbody = $('#target-matrix-body');
    if (!matrix.length) {
      tbody.innerHTML = '<tr><td colspan="4" class="empty-cell">Belum ada sesi akuisisi.</td></tr>';
      return;
    }
    tbody.innerHTML = matrix.map((m) => `
      <tr>
        <td><strong>${escapeHtml(m.fermentation_phase)}</strong></td>
        <td>${escapeHtml(m.condition_group)}</td>
        <td class="tabular">${m.trial_count} / 5</td>
        <td class="tabular">${m.total_points || 0}</td>
      </tr>
    `).join('');
  }

  async function loadSessions() {
    const res = await api('/api/sessions');
    state.sessions = res.sessions || [];
    renderSessionsTable();
    populateSessionSelectors();
  }

  function populateSessionSelectors() {
    const opts = state.sessions
      .map((s) => `<option value="${s.id}">#${s.id} · ${escapeHtml(s.title)} (${s.reading_count})</option>`)
      .join('');

    const dbSel = $('#filter-session');
    const prevDb = dbSel.value;
    dbSel.innerHTML = `<option value="">Semua Sesi</option>${opts}`;
    dbSel.value = prevDb;

    const chartSel = $('#chart-session-select');
    const prevChart = chartSel.value;
    chartSel.innerHTML = `<option value="">Pilih sesi...</option>${opts}`;
    if (prevChart) chartSel.value = prevChart;
  }

  function renderSessionsTable() {
    const tbody = $('#sessions-tbody');
    if (!state.sessions.length) {
      tbody.innerHTML = '<tr><td colspan="8" class="empty-cell">Belum ada sesi tercatat.</td></tr>';
      return;
    }
    tbody.innerHTML = state.sessions.map((s) => `
      <tr>
        <th class="tabular">#${s.id}</th>
        <td data-label="Sampel"><strong>${escapeHtml(s.sample_label)}</strong></td>
        <td data-label="Fase">${escapeHtml(s.fermentation_phase)}</td>
        <td data-label="Kondisi">${escapeHtml(s.condition_group)}</td>
        <td data-label="Trial" class="tabular">#${s.trial_number}</td>
        <td data-label="Status"><span class="stage-badge ${escapeHtml(s.status)}">${escapeHtml(s.status)}</span></td>
        <td data-label="Data" class="tabular">${s.reading_count}</td>
        <td data-label="Aksi">
          <div class="btn-row">
            <button type="button" class="btn btn-outline btn-sm" data-view-sess="${s.id}">Grafik</button>
            <a class="btn btn-outline btn-sm" href="/api/export/csv?session_id=${s.id}">CSV</a>
            <button type="button" class="btn btn-ghost btn-sm" data-del-sess="${s.id}">Hapus</button>
          </div>
        </td>
      </tr>
    `).join('');

    for (const btn of tbody.querySelectorAll('[data-view-sess]')) {
      btn.addEventListener('click', () => {
        const sid = btn.dataset.viewSess;
        state.chartWindow = 'session';
        state.chartSessionId = sid;
        $('#chart-window').value = 'session';
        $('#chart-session-select').classList.remove('hidden');
        $('#chart-session-select').value = sid;
        switchTab('monitor');
        loadChartData();
      });
    }

    for (const btn of tbody.querySelectorAll('[data-del-sess]')) {
      btn.addEventListener('click', async () => {
        const sid = btn.dataset.delSess;
        const ok = await confirmModal('Hapus Sesi?', `Hapus sesi #${sid} beserta semua datanya dari SQLite?`);
        if (!ok) return;
        try {
          await api(`/api/sessions/${sid}`, { method: 'DELETE' });
          toast(`Sesi #${sid} dihapus.`);
          await refreshAll();
        } catch (err) {
          toast(err.message, true);
        }
      });
    }
  }

  // ==================== DATABASE TABLE ====================
  async function loadDatabaseTable() {
    const params = new URLSearchParams({
      limit: String(state.dbPageLimit),
      offset: String(state.dbPageOffset),
      order: 'DESC'
    });
    if (state.dbFilterSession) params.set('session_id', state.dbFilterSession);
    if (state.dbFilterStage) params.set('stage', state.dbFilterStage);

    const expParams = new URLSearchParams();
    if (state.dbFilterSession) expParams.set('session_id', state.dbFilterSession);
    if (state.dbFilterStage) expParams.set('stage', state.dbFilterStage);
    $('#btn-export-filtered').href = `/api/export/csv${expParams.toString() ? '?' + expParams.toString() : ''}`;

    const res = await api(`/api/readings?${params.toString()}`);
    state.dbTotalFiltered = res.total || 0;
    const rows = res.rows || [];
    const activeSensors = state.sensors.filter((x) => x.is_active === 1);

    $('#db-table-meta').textContent = `${state.dbTotalFiltered} baris tersimpan di database SQLite.`;

    $('#readings-thead').innerHTML = `
      <tr>
        <th>#</th>
        <th>Waktu (WIB)</th>
        <th>Sesi / Fase</th>
        <th>Tahap</th>
        ${activeSensors.map((s) => `<th>${escapeHtml(s.name)} (${escapeHtml(s.unit)})</th>`).join('')}
        <th></th>
      </tr>
    `;

    const tbody = $('#readings-tbody');
    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="${activeSensors.length + 5}" class="empty-cell">Belum ada data pada filter ini.</td></tr>`;
    } else {
      tbody.innerHTML = rows.map((r) => `
        <tr>
          <th class="tabular">#${r.id}</th>
          <td class="tabular">${escapeHtml(r.timestamp_wib)}</td>
          <td>${r.session_title ? escapeHtml(r.session_title) : '<span class="muted">Monitoring</span>'}</td>
          <td><span class="stage-badge ${escapeHtml(r.stage)}">${escapeHtml(r.stage)}</span></td>
          ${activeSensors.map((s) => {
            const v = r.values?.[s.sensor_key]?.value;
            return `<td class="tabular">${Number.isFinite(v) ? v.toFixed(3) : '—'}</td>`;
          }).join('')}
          <td><button type="button" class="btn btn-ghost btn-sm" data-del-row="${r.id}">Hapus</button></td>
        </tr>
      `).join('');

      for (const btn of tbody.querySelectorAll('[data-del-row]')) {
        btn.addEventListener('click', async () => {
          const rid = btn.dataset.delRow;
          const ok = await confirmModal('Hapus Data?', `Hapus rekaman #${rid} dari database?`);
          if (!ok) return;
          try {
            await api(`/api/readings/${rid}`, { method: 'DELETE' });
            toast(`Data #${rid} dihapus.`);
            await refreshAll();
          } catch (err) {
            toast(err.message, true);
          }
        });
      }
    }

    const start = state.dbTotalFiltered === 0 ? 0 : state.dbPageOffset + 1;
    const end = Math.min(state.dbTotalFiltered, state.dbPageOffset + rows.length);
    $('#pagination-info').textContent = `${start}–${end} dari ${state.dbTotalFiltered}`;
    $('#btn-prev-page').disabled = state.dbPageOffset <= 0;
    $('#btn-next-page').disabled = state.dbPageOffset + state.dbPageLimit >= state.dbTotalFiltered;
  }

  // ==================== SENSOR MANAGER ====================
  function renderSensorManager() {
    const wrap = $('#sensor-manager-list');
    wrap.innerHTML = state.sensors.map((s) => `
      <div class="sensor-row-item ${s.is_active ? '' : 'inactive'}">
        <div class="sensor-row-left">
          <span class="color-swatch" style="background:${escapeHtml(s.color)}"></span>
          <div>
            <strong>${escapeHtml(s.name)}</strong>
            ${s.is_mandatory ? '<span class="pill-soft">Wajib</span>' : ''}
            <div class="sensor-row-meta">
              ${escapeHtml(s.gas_target || 'Sensor')} · ${escapeHtml(s.pcb_slot)} · field <code>${escapeHtml(s.payload_field)}</code> · RL ${s.rl_kohm}kΩ
            </div>
          </div>
        </div>
        <div class="btn-row">
          <button type="button" class="btn btn-outline btn-sm" data-edit-sensor="${s.id}">Edit</button>
          ${!s.is_mandatory ? `
            <button type="button" class="btn btn-sm ${s.is_active ? 'btn-outline' : 'btn-primary'}" data-toggle-sensor="${s.id}">
              ${s.is_active ? 'Nonaktifkan' : 'Aktifkan'}
            </button>
            <button type="button" class="btn btn-ghost btn-sm" data-del-sensor="${s.id}">Hapus</button>
          ` : ''}
        </div>
      </div>
    `).join('');

    for (const btn of wrap.querySelectorAll('[data-edit-sensor]')) {
      btn.addEventListener('click', () => {
        const s = state.sensors.find((x) => x.id === Number(btn.dataset.editSensor));
        if (s) openSensorDialog(s);
      });
    }

    for (const btn of wrap.querySelectorAll('[data-toggle-sensor]')) {
      btn.addEventListener('click', async () => {
        const s = state.sensors.find((x) => x.id === Number(btn.dataset.toggleSensor));
        if (!s) return;
        try {
          await api(`/api/sensors/${s.id}`, { method: 'PATCH', body: JSON.stringify({ is_active: !s.is_active }) });
          toast(`${s.name} ${s.is_active ? 'dinonaktifkan' : 'diaktifkan'}.`);
          await refreshAll();
        } catch (err) {
          toast(err.message, true);
        }
      });
    }

    for (const btn of wrap.querySelectorAll('[data-del-sensor]')) {
      btn.addEventListener('click', async () => {
        const s = state.sensors.find((x) => x.id === Number(btn.dataset.delSensor));
        if (!s) return;
        const ok = await confirmModal('Hapus Sensor?', `Hapus sensor "${s.name}"?`);
        if (!ok) return;
        try {
          await api(`/api/sensors/${s.id}`, { method: 'DELETE' });
          toast(`Sensor ${s.name} dihapus.`);
          await refreshAll();
        } catch (err) {
          toast(err.message, true);
        }
      });
    }
  }

  function openSensorDialog(sensor = null) {
    const dlg = $('#sensor-dialog');
    $('#sensor-dialog-title').textContent = sensor ? `Edit ${sensor.name}` : 'Tambah Sensor Baru';
    $('#sf-id').value = sensor ? sensor.id : '';
    $('#sf-name').value = sensor ? sensor.name : '';
    $('#sf-key').value = sensor ? sensor.sensor_key : '';
    $('#sf-key').disabled = Boolean(sensor);
    $('#sf-payload').value = sensor ? sensor.payload_field : 's3';
    $('#sf-slot').value = sensor ? sensor.pcb_slot : 'S3 · ADS1 A2';
    $('#sf-gas').value = sensor ? sensor.gas_target : '';
    $('#sf-unit').value = sensor ? sensor.unit : 'V';
    $('#sf-rl').value = sensor ? sensor.rl_kohm : 10;
    $('#sf-delta').value = sensor ? sensor.alert_delta : 0.12;
    $('#sf-color').value = sensor ? sensor.color : '#0891b2';
    dlg.showModal();
  }

  function renderSetupUrls() {
    const net = state.summary?.network;
    if (!net) return;
    const list = $('#lan-urls-list');
    const urls = (net.addresses || []).slice(0, 3).map((a) => ({
      label: a.interface,
      url: `http://${a.address}:${net.port}/api/ingest`
    }));
    if (!urls.length) {
      urls.push({ label: 'Localhost', url: `http://localhost:${net.port}/api/ingest` });
    }
    list.innerHTML = urls.map((u) => `
      <div class="url-item">
        <span><strong>${escapeHtml(u.label)}:</strong> ${escapeHtml(u.url)}</span>
        <button type="button" class="btn btn-outline btn-sm" data-copy="${escapeHtml(u.url)}">Salin</button>
      </div>
    `).join('');

    for (const btn of list.querySelectorAll('[data-copy]')) {
      btn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(btn.dataset.copy);
          toast('URL disalin!');
        } catch {
          toast('Salin URL secara manual.', true);
        }
      });
    }
  }

  // ==================== REALTIME SSE ====================
  function connectSSE() {
    if (eventSource) eventSource.close();
    eventSource = new EventSource('/api/stream');

    eventSource.addEventListener('reading', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (!state.summary) return;
        state.summary.total_readings = msg.total_readings;
        state.summary.device = msg.device;
        state.summary.active_session = msg.active_session;
        state.summary.latest_reading = msg.reading;
        if (msg.classification) state.summary.classification = msg.classification;

        const isMatchingSession = state.chartWindow === 'session'
          && String(msg.reading.session_id || '') === String(state.chartSessionId);
        if (state.chartWindow !== 'session' || isMatchingSession) {
          state.chartRows.push(msg.reading);
          const maxLen = state.chartWindow === 'session' ? 1000 : (Number(state.chartWindow) || 180);
          if (state.chartRows.length > maxLen) {
            state.chartRows = state.chartRows.slice(-maxLen);
          }
          updateMainChart();
        }

        renderSummary();

        if ($('#tab-database').classList.contains('active') && $('#subtab-db-view').classList.contains('active') && state.dbPageOffset === 0) {
          loadDatabaseTable();
        }
      } catch (err) {
        console.error('SSE error:', err);
      }
    });

    eventSource.addEventListener('state_changed', async () => {
      await refreshAll();
    });
  }

  async function refreshAll() {
    const summary = await api('/api/summary');
    state.summary = summary;
    renderSummary();
    await Promise.all([loadChartData(), loadSessions()]);
    if ($('#tab-database').classList.contains('active') && $('#subtab-db-view').classList.contains('active')) {
      await loadDatabaseTable();
    }
  }

  // ==================== EVENTS ====================
  function bindEvents() {
    for (const btn of $$('.nav-pill')) {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    }
    for (const btn of $$('.subtab-btn')) {
      btn.addEventListener('click', () => switchSubtab(btn.dataset.subtab));
    }

    for (const chip of $$('#phase-chips .phase-chip')) {
      chip.addEventListener('click', () => {
        for (const c of $$('#phase-chips .phase-chip')) c.classList.remove('active');
        chip.classList.add('active');
        const customInput = $('#sess-phase-custom');
        if (chip.dataset.phase === '__custom__') {
          customInput.classList.remove('hidden');
          customInput.required = true;
          $('#sess-phase').value = customInput.value.trim();
          customInput.focus();
        } else {
          customInput.classList.add('hidden');
          customInput.required = false;
          $('#sess-phase').value = chip.dataset.phase;
        }
      });
    }

    $('#sess-phase-custom').addEventListener('input', (e) => {
      $('#sess-phase').value = e.target.value.trim();
    });

    $('#btn-open-rules').addEventListener('click', openRulesDialog);
    $('#rf-cancel').addEventListener('click', () => $('#rules-dialog').close());

    $('#btn-auto-rules').addEventListener('click', async () => {
      try {
        const res = await api('/api/phase-rules/auto', { method: 'POST', body: '{}' });
        toast('Ambang batas fase berhasil dihitung otomatis dari database!');
        state.summary.phase_rules = res.rules;
        openRulesDialog();
        await refreshAll();
      } catch (err) {
        toast(err.message, true);
      }
    });

    $('#rules-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = {
        enabled: $('#rf-enabled').checked,
        metric: $('#rf-metric').value,
        active_mq3: $('#rf-act-mq3').value,
        active_mq2: $('#rf-act-mq2').value,
        active_mq135: $('#rf-act-mq135').value,
        overripe_mq137: $('#rf-over-mq137').value,
        overripe_mq135: $('#rf-over-mq135').value,
        source: 'manual'
      };
      try {
        await api('/api/phase-rules', { method: 'POST', body: JSON.stringify(body) });
        toast('Aturan klasifikasi fase disimpan!');
        $('#rules-dialog').close();
        await refreshAll();
      } catch (err) {
        toast(err.message, true);
      }
    });

    $('#btn-open-add-sensor').addEventListener('click', () => openSensorDialog(null));
    $('#btn-add-sensor-tab').addEventListener('click', () => openSensorDialog(null));
    $('#btn-open-setup').addEventListener('click', () => $('#setup-dialog').showModal());
    $('#setup-close').addEventListener('click', () => $('#setup-dialog').close());
    $('#sf-cancel').addEventListener('click', () => $('#sensor-dialog').close());

    document.addEventListener('click', (e) => {
      if (e.target.closest('a[href*="/api/export/"]')) {
        toast('Mengunduh CSV...');
      }
    });

    $('#btn-relay-toggle').addEventListener('click', async () => {
      const current = Boolean(state.summary?.device?.relay_desired);
      try {
        await api('/api/device/relay', { method: 'POST', body: JSON.stringify({ relay_desired: !current }) });
        toast(`Kipas Purge: ${!current ? 'ON' : 'OFF'}`);
        await refreshAll();
      } catch (err) {
        toast(err.message, true);
      }
    });

    $('#select-interval').addEventListener('change', async (e) => {
      try {
        await api('/api/device/config', { method: 'POST', body: JSON.stringify({ sample_interval_ms: Number(e.target.value) }) });
        toast(`Interval kirim: ${Number(e.target.value) / 1000} detik`);
      } catch (err) {
        toast(err.message, true);
      }
    });

    $('#btn-calibrate').addEventListener('click', async () => {
      try {
        await api('/api/sensors/calibrate-baseline', { method: 'POST' });
        toast('Baseline udara bersih berhasil dikalibrasi!');
        await refreshAll();
      } catch (err) {
        toast(err.message, true);
      }
    });

    $('#chart-metric').addEventListener('change', (e) => {
      state.chartMetric = e.target.value;
      updateMainChart();
    });

    $('#chart-window').addEventListener('change', (e) => {
      state.chartWindow = e.target.value;
      const showSess = state.chartWindow === 'session';
      $('#chart-session-select').classList.toggle('hidden', !showSess);
      if (showSess && !state.chartSessionId && state.sessions.length) {
        state.chartSessionId = String(state.sessions[0].id);
        $('#chart-session-select').value = state.chartSessionId;
      }
      loadChartData();
    });

    $('#chart-session-select').addEventListener('change', (e) => {
      state.chartSessionId = e.target.value;
      loadChartData();
    });

    $('#sf-name').addEventListener('input', (e) => {
      if ($('#sf-id').value) return;
      $('#sf-key').value = e.target.value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    });

    $('#sensor-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const id = $('#sf-id').value;
      const payload = {
        name: $('#sf-name').value.trim(),
        sensor_key: $('#sf-key').value.trim(),
        payload_field: $('#sf-payload').value.trim(),
        pcb_slot: $('#sf-slot').value.trim(),
        gas_target: $('#sf-gas').value.trim(),
        unit: $('#sf-unit').value.trim() || 'V',
        rl_kohm: Number($('#sf-rl').value) || 10,
        alert_delta: Number($('#sf-delta').value) || 0.12,
        color: $('#sf-color').value
      };
      try {
        if (id) {
          await api(`/api/sensors/${id}`, { method: 'PATCH', body: JSON.stringify(payload) });
          toast(`Sensor ${payload.name} diperbarui.`);
        } else {
          await api('/api/sensors', { method: 'POST', body: JSON.stringify(payload) });
          toast(`Sensor "${payload.name}" ditambahkan!`);
        }
        $('#sensor-dialog').close();
        await refreshAll();
      } catch (err) {
        toast(err.message, true);
      }
    });

    $('#session-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const activeChip = $('#phase-chips .phase-chip.active');
      const phaseVal = activeChip?.dataset.phase === '__custom__'
        ? $('#sess-phase-custom').value.trim()
        : (activeChip?.dataset.phase || fd.get('fermentation_phase'));
      if (!phaseVal) {
        toast('Isi nama fase custom terlebih dahulu.', true);
        $('#sess-phase-custom').focus();
        return;
      }
      const body = {
        sample_label: fd.get('sample_label'),
        fermentation_phase: phaseVal,
        condition_group: fd.get('condition_group'),
        trial_number: Number(fd.get('trial_number')) || 1,
        sample_duration_sec: Number(fd.get('sample_duration_sec')) || 60,
        purge_duration_sec: Number(fd.get('purge_duration_sec')) || 60,
        auto_purge_relay: $('#sess-auto-purge').checked,
        notes: fd.get('notes') || ''
      };
      try {
        const res = await api('/api/sessions', { method: 'POST', body: JSON.stringify(body) });
        toast(`Sesi "${res.session.title}" dimulai!`);
        $('#sess-trial').value = String(body.trial_number + 1);
        switchTab('monitor');
        await refreshAll();
      } catch (err) {
        toast(err.message, true);
      }
    });

    $('#btn-banner-purge').addEventListener('click', async () => {
      const sess = state.summary?.active_session;
      if (!sess) return;
      await api(`/api/sessions/${sess.id}`, { method: 'PATCH', body: JSON.stringify({ action: 'start_purge' }) });
      toast('Tahap PURGE aktif (Kipas ON).');
      await refreshAll();
    });

    $('#btn-banner-finish').addEventListener('click', async () => {
      const sess = state.summary?.active_session;
      if (!sess) return;
      await api(`/api/sessions/${sess.id}`, { method: 'PATCH', body: JSON.stringify({ action: 'complete' }) });
      toast('Sesi selesai dan tersimpan.');
      await refreshAll();
    });

    $('#filter-session').addEventListener('change', (e) => {
      state.dbFilterSession = e.target.value;
      state.dbPageOffset = 0;
      loadDatabaseTable();
    });
    $('#filter-stage').addEventListener('change', (e) => {
      state.dbFilterStage = e.target.value;
      state.dbPageOffset = 0;
      loadDatabaseTable();
    });
    $('#filter-limit').addEventListener('change', (e) => {
      state.dbPageLimit = Number(e.target.value) || 50;
      state.dbPageOffset = 0;
      loadDatabaseTable();
    });
    $('#btn-db-reload').addEventListener('click', () => loadDatabaseTable());
    $('#btn-clear-db').addEventListener('click', async () => {
      const ok = await confirmModal(
        'Bersihkan Seluruh Database?',
        'Semua baris data sensor (termasuk data monitoring bebas) dan seluruh riwayat sesi akan dihapus permanen dari SQLite. Pengaturan sensor tetap aman.'
      );
      if (!ok) return;
      try {
        await api('/api/database/clear', { method: 'POST', body: '{}' });
        state.dbPageOffset = 0;
        state.dbFilterSession = '';
        state.chartSessionId = '';
        $('#filter-session').value = '';
        toast('Seluruh data & sesi di database berhasil dibersihkan!');
        await refreshAll();
      } catch (err) {
        toast(err.message, true);
      }
    });
    $('#btn-prev-page').addEventListener('click', () => {
      state.dbPageOffset = Math.max(0, state.dbPageOffset - state.dbPageLimit);
      loadDatabaseTable();
    });
    $('#btn-next-page').addEventListener('click', () => {
      state.dbPageOffset += state.dbPageLimit;
      loadDatabaseTable();
    });
  }

  async function init() {
    initTheme();
    setupDialogFallbacks();
    lineChart = new window.ENoseCharts.LineChart($('#main-line-chart'), $('#chart-tooltip'));
    bindEvents();

    try {
      await refreshAll();
    } catch (err) {
      toast('Gagal memuat data: ' + err.message, true);
    }

    connectSSE();

    setInterval(() => {
      updateBannerCountdown();
      if (state.summary?.device?.last_seen_ms > 0) {
        const dev = state.summary.device;
        const maxAge = Math.max(8000, (dev.sample_interval_ms || 1000) * 5);
        const nowOnline = (Date.now() - dev.last_seen_ms) < maxAge;
        if (nowOnline !== dev.is_online) {
          dev.is_online = nowOnline;
          renderSummary();
        }
      }
    }, 1000);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
