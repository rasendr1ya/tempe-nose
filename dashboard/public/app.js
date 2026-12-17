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
    dbTotalFiltered: 0,
    demoMode: false,
    demoRows: [],
    liveSession: null
  };

  let lineChart = null;
  let radarChart = null;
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

  function sensorColor(color) {
    return window.ENoseCharts?.adaptColor ? window.ENoseCharts.adaptColor(color) : color;
  }

  // ==================== CUSTOM SELECT (styled glass dropdown) ====================
  const customSelectBoxes = [];
  let openSelectBox = null;

  function enhanceCustomSelects() {
    $$('select').forEach((select, index) => {
      if (select.dataset.enhanced === '1') return;
      select.dataset.enhanced = '1';

      const compact = select.classList.contains('select-clean');
      const box = document.createElement('div');
      box.className = `select-box ${compact ? 'compact' : 'block'}`;
      select.parentNode.insertBefore(box, select);
      box.appendChild(select);

      select.classList.add('select-native');
      select.tabIndex = -1;
      select.setAttribute('aria-hidden', 'true');

      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'select-trigger';
      if (select.id) trigger.id = `${select.id}-trigger`;
      trigger.setAttribute('role', 'combobox');
      trigger.setAttribute('aria-haspopup', 'listbox');
      trigger.setAttribute('aria-expanded', 'false');
      const menuId = `${select.id || 'select-' + index}-menu`;
      trigger.setAttribute('aria-controls', menuId);
      trigger.innerHTML = `
        <span class="select-value"></span>
        <svg class="select-arrow" viewBox="0 0 12 8" width="10" height="7" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1.5 1.75 6 6.25l4.5-4.5"/></svg>
      `;
      box.appendChild(trigger);

      if (select.id) {
        const label = document.querySelector(`label[for="${CSS.escape(select.id)}"]`);
        if (label) label.htmlFor = trigger.id;
      }

      const menu = document.createElement('div');
      menu.className = 'select-menu';
      menu.id = menuId;
      menu.setAttribute('role', 'listbox');
      document.body.appendChild(menu);

      const valueEl = trigger.querySelector('.select-value');
      const measureCtx = compact ? document.createElement('canvas').getContext('2d') : null;
      let optionEls = [];
      let activeIndex = -1;

      function updateWidth() {
        if (!compact || !measureCtx) return;
        const cs = getComputedStyle(trigger);
        measureCtx.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
        let maxText = 0;
        for (const opt of select.options) {
          maxText = Math.max(maxText, measureCtx.measureText(opt.textContent || '').width);
        }
        const chromeWidth = 11 + 9 + 6 + 10 + 2;
        box.style.minWidth = `${Math.min(240, Math.ceil(maxText + chromeWidth))}px`;
      }

      function setActive(idx, scroll = true) {
        if (!optionEls.length) return;
        activeIndex = Math.max(0, Math.min(optionEls.length - 1, idx));
        optionEls.forEach((el, k) => el.classList.toggle('active', k === activeIndex));
        const activeEl = optionEls[activeIndex];
        if (!activeEl) return;
        trigger.setAttribute('aria-activedescendant', activeEl.id);
        if (scroll) {
          const top = activeEl.offsetTop;
          const bottom = top + activeEl.offsetHeight;
          if (top < menu.scrollTop) menu.scrollTop = Math.max(0, top - 6);
          else if (bottom > menu.scrollTop + menu.clientHeight) menu.scrollTop = bottom - menu.clientHeight + 6;
        }
      }

      function moveActive(delta) {
        const n = optionEls.length;
        if (!n) return;
        let i = activeIndex < 0 ? (delta > 0 ? -1 : 0) : activeIndex;
        for (let step = 0; step < n; step++) {
          i = (i + delta + n) % n;
          if (!optionEls[i].disabled) break;
        }
        setActive(i);
      }

      function sync() {
        const opt = select.options[select.selectedIndex];
        valueEl.textContent = opt ? opt.textContent : '';
        trigger.title = opt ? opt.textContent.trim() : '';
        const isHidden = select.hidden || select.classList.contains('hidden');
        box.classList.toggle('hidden', isHidden);
        trigger.disabled = select.disabled;
        box.classList.toggle('disabled', select.disabled);
        updateWidth();
        menu.setAttribute('aria-label', select.getAttribute('aria-label') || valueEl.textContent || 'Pilihan');
        optionEls.forEach((el, i) => {
          el.setAttribute('aria-selected', i === select.selectedIndex ? 'true' : 'false');
        });
        if (optionEls[activeIndex]) trigger.setAttribute('aria-activedescendant', optionEls[activeIndex].id);
        else trigger.removeAttribute('aria-activedescendant');
      }

      function buildOptions() {
        menu.innerHTML = '';
        optionEls = [];
        Array.from(select.options).forEach((opt, i) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'select-option';
          btn.id = `${menuId}-opt-${i}`;
          btn.setAttribute('role', 'option');
          btn.tabIndex = -1;
          btn.dataset.value = opt.value;
          btn.disabled = Boolean(opt.disabled);
          btn.title = opt.textContent;

          const label = document.createElement('span');
          label.className = 'option-label';
          label.textContent = opt.textContent;

          const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
          check.setAttribute('class', 'option-check');
          check.setAttribute('viewBox', '0 0 24 24');
          check.setAttribute('width', '14');
          check.setAttribute('height', '14');
          check.setAttribute('fill', 'none');
          check.setAttribute('stroke', 'currentColor');
          check.setAttribute('stroke-width', '2.4');
          check.setAttribute('stroke-linecap', 'round');
          check.setAttribute('stroke-linejoin', 'round');
          check.setAttribute('aria-hidden', 'true');
          const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
          path.setAttribute('d', 'M5 12.5l4.2 4.2L19 6.8');
          check.appendChild(path);

          btn.append(label, check);
          btn.addEventListener('mouseenter', () => setActive(i));
          btn.addEventListener('click', () => commit(i));
          menu.appendChild(btn);
          optionEls.push(btn);
        });
        sync();
      }

      function positionMenu() {
        const margin = 8;
        const gap = 6;
        const r = trigger.getBoundingClientRect();
        menu.style.minWidth = `${Math.round(r.width)}px`;
        menu.style.maxHeight = '';
        const mw = menu.offsetWidth;
        const naturalH = menu.offsetHeight;
        const spaceBelow = window.innerHeight - r.bottom - gap - margin;
        const spaceAbove = r.top - gap - margin;
        const up = naturalH > spaceBelow && spaceAbove > spaceBelow;
        const maxH = Math.max(120, Math.floor(up ? spaceAbove : spaceBelow));
        menu.style.maxHeight = `${Math.min(naturalH, maxH)}px`;
        const mh = Math.min(naturalH, maxH);

        let left = r.left;
        if (left + mw > window.innerWidth - margin) left = Math.max(margin, r.right - mw);
        let top = up ? r.top - gap - mh : r.bottom + gap;
        top = Math.max(margin, Math.min(top, window.innerHeight - mh - margin));

        menu.classList.toggle('place-up', up);
        menu.style.left = `${Math.round(left)}px`;
        menu.style.top = `${Math.round(top)}px`;
      }

      function openMenu() {
        if (select.disabled || openSelectBox === api) return;
        if (openSelectBox) openSelectBox.close();
        const dlg = select.closest('dialog');
        const host = dlg || document.body;
        if (menu.parentElement !== host) host.appendChild(menu);
        buildOptions();
        setActive(Math.max(0, select.selectedIndex), false);
        menu.classList.add('open');
        box.classList.add('open');
        trigger.setAttribute('aria-expanded', 'true');
        positionMenu();
        openSelectBox = api;
      }

      function closeMenu() {
        menu.classList.remove('open', 'place-up');
        box.classList.remove('open');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.removeAttribute('aria-activedescendant');
        if (openSelectBox === api) openSelectBox = null;
      }

      function commit(idx) {
        const opt = optionEls[idx];
        if (!opt || opt.disabled) return;
        const changed = select.value !== opt.dataset.value;
        select.value = opt.dataset.value;
        sync();
        closeMenu();
        trigger.focus();
        if (changed) {
          select.dispatchEvent(new Event('input', { bubbles: true }));
          select.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }

      trigger.addEventListener('click', () => {
        if (box.classList.contains('open')) closeMenu();
        else openMenu();
      });

      trigger.addEventListener('keydown', (e) => {
        const isOpen = box.classList.contains('open');
        if (e.key === 'ArrowDown') {
          e.preventDefault();
          if (!isOpen) openMenu(); else moveActive(1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          if (!isOpen) openMenu(); else moveActive(-1);
        } else if (e.key === 'Home' && isOpen) {
          e.preventDefault();
          setActive(0);
        } else if (e.key === 'End' && isOpen) {
          e.preventDefault();
          setActive(optionEls.length - 1);
        } else if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          if (!isOpen) openMenu(); else commit(activeIndex);
        } else if (e.key === 'Escape' && isOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeMenu();
        } else if (e.key === 'Tab' && isOpen) {
          closeMenu();
        } else if (!isOpen && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const ch = e.key.toLowerCase();
          const idx = Array.from(select.options).findIndex((o) => !o.disabled && o.textContent.trim().toLowerCase().startsWith(ch));
          if (idx >= 0) {
            e.preventDefault();
            openMenu();
            setActive(idx);
          }
        }
      });

      const observer = new MutationObserver(() => {
        if (box.classList.contains('open')) {
          buildOptions();
          setActive(Math.max(0, select.selectedIndex), false);
          positionMenu();
        } else {
          sync();
        }
      });
      observer.observe(select, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['disabled', 'class', 'hidden']
      });

      // Mirror programmatic .value / .selectedIndex changes into the trigger label
      for (const prop of ['value', 'selectedIndex']) {
        const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
        if (!desc || !desc.get || !desc.set) continue;
        Object.defineProperty(select, prop, {
          configurable: true,
          get() { return desc.get.call(this); },
          set(v) { desc.set.call(this, v); sync(); }
        });
      }

      const api = { select, box, trigger, menu, sync, updateWidth, close: closeMenu, open: openMenu };
      select._customSelect = api;
      customSelectBoxes.push(api);
      sync();
    });

    window.ENoseSelects = {
      syncAll: () => customSelectBoxes.forEach((b) => b.sync())
    };

    if (document.fonts?.ready) {
      document.fonts.ready.then(() => customSelectBoxes.forEach((b) => b.sync()));
    }

    document.addEventListener('pointerdown', (e) => {
      if (!openSelectBox) return;
      if (openSelectBox.box.contains(e.target) || openSelectBox.menu.contains(e.target)) return;
      openSelectBox.close();
    }, true);

    document.addEventListener('scroll', (e) => {
      if (!openSelectBox) return;
      if (e.target instanceof Node && openSelectBox.menu.contains(e.target)) return;
      openSelectBox.close();
    }, true);

    window.addEventListener('resize', () => openSelectBox?.close());
    for (const dlg of $$('dialog')) dlg.addEventListener('close', () => openSelectBox?.close());
  }

  // ==================== DEMO MODE (FRONTEND-ONLY, NEVER SAVED TO DB) ====================
  const DEMO_SPEC = {
    mq3: { base: 1.05, amp: 0.3, freq: 0.052, phase: 0 },
    mq2: { base: 0.95, amp: 0.24, freq: 0.046, phase: 1.2 },
    mq135: { base: 1.25, amp: 0.16, freq: 0.038, phase: 2.4 },
    mq137: { base: 0.35, amp: 0.1, freq: 0.031, phase: 3.1 }
  };

  const DEMO_CLASSIFICATION = {
    phase: 'Fase Aktif',
    level: 'active',
    reason: 'Simulasi — ΔV MQ-3 & MQ-2 meningkat, MQ-135 stabil. Data ini hanya tampilan dan tidak disimpan ke SQLite.'
  };

  function buildDemoRows() {
    const sensors = state.sensors.filter((s) => s.is_active === 1);
    const now = new Date();
    const rows = [];
    const total = 120;
    for (let i = 0; i < total; i++) {
      const t = i;
      const ts = new Date(now.getTime() - (total - 1 - i) * 1000);
      const hh = String(ts.getHours()).padStart(2, '0');
      const mm = String(ts.getMinutes()).padStart(2, '0');
      const ss = String(ts.getSeconds()).padStart(2, '0');
      const values = {};
      sensors.forEach((s, idx) => {
        const spec = DEMO_SPEC[s.sensor_key] || { base: 1.0, amp: 0.12, freq: 0.04, phase: idx * 1.1 };
        const wave = Math.sin(t * spec.freq + spec.phase) * spec.amp;
        const ripple = Math.sin(t * 0.17 + spec.phase * 2) * 0.025;
        const drift = s.sensor_key === 'mq3' || s.sensor_key === 'mq2' ? (t / total) * 0.12 : 0;
        const value = Math.max(0.05, Math.min(4.5, spec.base + wave + ripple + drift));
        const delta = value - spec.base;
        const rl = Number(s.rl_kohm) || 10;
        const rs = value > 0.005 && value < 4.995 ? Number((((5 - value) / value) * rl).toFixed(3)) : null;
        values[s.sensor_key] = {
          value: Number(value.toFixed(4)),
          delta_v: Number(delta.toFixed(4)),
          rs_kohm: rs,
          raw_adc: Math.round((value / 5) * 32767)
        };
      });
      rows.push({
        id: `SIM-${i + 1}`,
        timestamp_wib: `SIM ${hh}:${mm}:${ss}`,
        stage: 'sampling',
        session_title: 'Mode Simulasi',
        values
      });
    }
    return rows;
  }

  function viewSummary() {
    if (!state.demoMode || !state.summary) return state.summary;
    const last = state.demoRows[state.demoRows.length - 1] || null;
    return {
      ...state.summary,
      device: { ...(state.summary.device || {}), is_online: true, relay_desired: 0 },
      latest_reading: last,
      classification: DEMO_CLASSIFICATION
    };
  }

  function viewRows() {
    return state.demoMode ? state.demoRows : state.chartRows;
  }

  function toggleDemoMode() {
    if (!state.demoMode) {
      if (state.summary?.device?.is_online) {
        toast('ESP32 sedang online — mode simulasi hanya untuk kondisi offline.', true);
        return;
      }
      state.demoRows = buildDemoRows();
      state.demoMode = true;
      toast('Mode simulasi aktif — data tampilan saja, tidak disimpan ke database.');
    } else {
      state.demoMode = false;
      state.demoRows = [];
      toast('Mode simulasi dimatikan. Memuat ulang data nyata...');
      refreshAll().catch((err) => toast(err.message, true));
      return;
    }
    renderSummary();
    renderChartLegend();
    updateMainChart();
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
    const syncThemeToggle = () => {
      const isLight = document.documentElement.dataset.theme === 'light';
      const btn = $('#btn-theme-toggle');
      const label = isLight ? 'Ganti ke tema gelap' : 'Ganti ke tema terang';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    };
    syncThemeToggle();

    const rerenderForTheme = () => {
      if (state.summary) renderSummary();
      else {
        lineChart?.render();
        radarChart?.render();
      }
    };

    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener('change', rerenderForTheme);

    $('#btn-theme-toggle').addEventListener('click', () => {
      const isDarkNow = document.documentElement.dataset.theme !== 'light';
      const next = isDarkNow ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      localStorage.setItem('enose_theme', next);
      syncThemeToggle();
      rerenderForTheme();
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
  const PHASE_ORDER = { early: 0, active: 1, overripe: 2 };

  function renderPhaseStatus() {
    const realOnline = Boolean(state.summary?.device?.is_online);
    const card = $('#phase-status-card');
    const demoBtn = $('#btn-demo-toggle');
    const stepper = $('#phase-stepper');
    const meta = $('#phase-status-meta');

    demoBtn.classList.toggle('hidden', realOnline && !state.demoMode);
    demoBtn.classList.toggle('is-demo', state.demoMode);
    demoBtn.textContent = state.demoMode ? 'Keluar Mode Simulasi' : 'Gunakan Data Simulasi';

    const view = viewSummary();
    const isOnline = Boolean(view?.device?.is_online);
    const setStep = (activeIdx) => {
      for (const li of stepper.querySelectorAll('.phase-step')) {
        const idx = PHASE_ORDER[li.dataset.step] ?? -1;
        li.classList.toggle('done', activeIdx >= 0 && idx < activeIdx);
        li.classList.toggle('current', activeIdx >= 0 && idx === activeIdx);
      }
    };

    if (!isOnline) {
      card.className = 'phase-card idle';
      $('#phase-status-name').textContent = '—';
      $('#phase-status-reason').textContent = 'ESP32 offline — hubungkan alat untuk memantau fase fermentasi secara realtime, atau gunakan data simulasi untuk demo tampilan.';
      meta.textContent = 'Offline';
      setStep(-1);
      return;
    }

    const cls = view?.classification || {
      phase: 'Belum Diatur',
      level: 'idle',
      reason: 'Kumpulkan data 3 fase dulu, lalu klik "Atur Batas Fase" untuk mengaktifkan klasifikasi otomatis.'
    };
    const level = cls.level || 'idle';
    card.className = `phase-card ${level}`;
    $('#phase-status-name').textContent = cls.phase || 'Belum Diatur';
    $('#phase-status-reason').textContent = cls.reason || '';
    if (state.demoMode) {
      meta.textContent = 'Simulasi';
    } else if (cls.method === 'svm') {
      const modeTag = cls.feature_mode === 'v_dv' ? 'V+ΔV' : (cls.feature_mode === 'v_only' ? '4V' : '');
      const confTag = Number.isFinite(cls.confidence) ? ` · ${Math.round(cls.confidence * 100)}%` : '';
      meta.textContent = modeTag ? `SVM · ${modeTag}${confTag}` : 'SVM';
    } else {
      const metric = state.summary?.phase_rules?.metric === 'value' ? 'V' : 'ΔV';
      meta.textContent = cls.phase === 'Belum Diatur' ? 'Rule-based · nonaktif' : `Rule-based · ${metric}`;
    }
    setStep(LEVEL_TO_STEP[level] ?? -1);
  }

  const LEVEL_TO_STEP = { early: 0, active: 1, overripe: 2 };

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
    const s = viewSummary();
    if (!s) return;

    state.sensors = s.sensors || [];
    const activeSensors = state.sensors.filter((x) => x.is_active === 1);
    const dev = s.device || {};

    // Topbar Online Badge
    const pill = $('#device-pill');
    pill.classList.toggle('online', Boolean(dev.is_online));
    pill.classList.toggle('offline', !dev.is_online);
    pill.classList.toggle('demo', Boolean(state.demoMode));
    $('#device-pill-text').textContent = state.demoMode ? 'Simulasi' : (dev.is_online ? 'Online' : 'Offline');

    // Compact status strip
    $('#kpi-total-readings').textContent = String(s.total_readings);
    const pct = Math.min(100, Math.round((s.total_readings / 200) * 100));
    $('#kpi-progress-bar').style.width = `${pct}%`;
    $('#kpi-last-update').textContent = state.demoMode
      ? 'Mode simulasi (tidak disimpan)'
      : ((dev.is_online && s.latest_reading) ? `${s.latest_reading.timestamp_wib}` : '—');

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
    renderRadarLegend();
    updateMainChart();
    renderSensorManager();
    renderTargetMatrix();
    renderSetupUrls();
  }

  // ==================== SESSION BANNER & ACQUISITION CYCLE ====================
  function bumpTrialAfterComplete(prevSession) {
    const input = $('#sess-trial');
    if (!input || !prevSession) return;
    const completedTrial = Number(prevSession.trial_number) || 1;
    const current = Number(input.value) || 1;
    const nextTrial = Math.max(current, completedTrial + 1);
    if (nextTrial !== current) {
      input.value = String(nextTrial);
      toast(`Sesi pengulangan #${completedTrial} selesai — pengulangan berikutnya #${nextTrial}.`);
    }
  }

  function renderActiveSessionBanner() {
    const sess = state.summary?.active_session;
    const banner = $('#active-session-banner');
    const isLive = Boolean(sess && (sess.status === 'active' || sess.status === 'purging'));
    const prevLive = state.liveSession;

    // Auto-increment "Pengulangan #" saat sesi aktif sebelumnya selesai/berakhir
    // (baik lewat tombol Selesai maupun transisi otomatis setelah purge).
    if (prevLive && (!isLive || Number(sess.id) !== Number(prevLive.id))) {
      bumpTrialAfterComplete(prevLive);
    }
    state.liveSession = isLive
      ? { id: sess.id, trial_number: sess.trial_number }
      : null;

    if (!isLive) {
      banner.classList.add('hidden');
      renderAcqCycle();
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
    if (sess && (sess.status === 'active' || sess.status === 'purging')) {
      const isPurging = sess.status === 'purging' || sess.stage === 'purge';
      const targetSec = isPurging ? sess.purge_duration_sec : sess.sample_duration_sec;
      const elapsed = Math.floor((Date.now() - sess.stage_started_ms) / 1000);
      const remain = Math.max(0, targetSec - elapsed);
      const mm = String(Math.floor(remain / 60)).padStart(2, '0');
      const ss = String(remain % 60).padStart(2, '0');
      $('#banner-timer').textContent = `${mm}:${ss}`;
    }
    renderAcqCycle();
  }

  function renderAcqCycle() {
    const card = $('#acq-cycle');
    if (!card) return;
    const sess = state.summary?.active_session;
    const isIdle = !sess || (sess.status !== 'active' && sess.status !== 'purging');
    const setWidth = (sel, pct) => {
      const el = $(sel);
      if (el) el.style.width = `${Math.max(0, Math.min(100, pct))}%`;
    };
    const setPctText = (sel, pct) => {
      const el = $(sel);
      if (el) el.textContent = `${Math.round(pct)}%`;
    };

    if (isIdle) {
      card.className = 'cycle-card idle';
      $('#acq-cycle-status').textContent = 'Belum ada sesi aktif';
      $('#acq-timer-big').textContent = '00:00';
      $('#cycle-step-sample').className = 'cycle-step';
      $('#cycle-step-purge').className = 'cycle-step';
      setWidth('#cycle-sample-fill', 0);
      setWidth('#cycle-purge-fill', 0);
      setPctText('#cycle-sample-pct', 0);
      setPctText('#cycle-purge-pct', 0);
      const sDur = Number($('#sess-sample-sec')?.value) || 60;
      const pDur = Number($('#sess-purge-sec')?.value) || 60;
      $('#cycle-sample-note').textContent = `Sampling ${sDur} dtk`;
      $('#cycle-purge-note').textContent = `Purge ${pDur} dtk`;
      return;
    }

    const isPurging = sess.status === 'purging' || sess.stage === 'purge';
    const elapsed = Math.max(0, Math.floor((Date.now() - sess.stage_started_ms) / 1000));
    const sampleDur = Math.max(1, Number(sess.sample_duration_sec) || 60);
    const purgeDur = Math.max(1, Number(sess.purge_duration_sec) || 60);
    const sampleElapsed = isPurging ? sampleDur : Math.min(sampleDur, elapsed);
    const purgeElapsed = isPurging ? Math.min(purgeDur, elapsed) : 0;
    const samplePct = (sampleElapsed / sampleDur) * 100;
    const purgePct = (purgeElapsed / purgeDur) * 100;
    const remain = Math.max(0, (isPurging ? purgeDur : sampleDur) - elapsed);
    const mm = String(Math.floor(remain / 60)).padStart(2, '0');
    const ss = String(remain % 60).padStart(2, '0');

    card.className = `cycle-card ${isPurging ? 'purging' : 'sampling'}`;
    $('#acq-cycle-status').textContent = `${isPurging ? 'Tahap 2 · Purge' : 'Tahap 1 · Sampling'} · ${sess.fermentation_phase} #${sess.trial_number}`;
    $('#acq-timer-big').textContent = `${mm}:${ss}`;

    $('#cycle-step-sample').className = `cycle-step ${isPurging ? 'done' : 'current'}`;
    $('#cycle-step-purge').className = `cycle-step ${isPurging ? 'current' : ''}`;
    setWidth('#cycle-sample-fill', samplePct);
    setWidth('#cycle-purge-fill', purgePct);
    setPctText('#cycle-sample-pct', samplePct);
    setPctText('#cycle-purge-pct', purgePct);
    $('#cycle-sample-note').textContent = `${Math.min(sampleElapsed, sampleDur)} / ${sampleDur} dtk`;
    $('#cycle-purge-note').textContent = `${Math.min(purgeElapsed, purgeDur)} / ${purgeDur} dtk`;
  }

  // ==================== MINIMALIST SENSOR CARDS ====================
  function renderSensorCards() {
    const grid = $('#sensor-cards-grid');
    const activeSensors = state.sensors.filter((x) => x.is_active === 1);
    const view = viewSummary();
    const isOnline = Boolean(view?.device?.is_online);
    const latest = isOnline ? view?.latest_reading : null;

    grid.innerHTML = activeSensors.map((s) => {
      const rv = latest?.values?.[s.sensor_key];
      const val = rv?.value;
      const delta = rv?.delta_v;
      const hasVal = isOnline && Number.isFinite(val);
      const alert = Number(s.alert_delta) || 0.12;
      const isSpike = isOnline && Number.isFinite(delta) && Math.abs(delta) >= alert;
      const baseline = Number(s.baseline_v);

      let statusLabel = 'Menunggu';
      let statusCls = 'idle';
      if (!isOnline) {
        statusLabel = 'Offline';
      } else if (Number.isFinite(delta)) {
        const abs = Math.abs(delta);
        if (abs >= alert) { statusLabel = 'Tinggi'; statusCls = 'high'; }
        else if (abs >= alert * 0.45) { statusLabel = 'Meningkat'; statusCls = 'rising'; }
        else { statusLabel = 'Normal'; statusCls = 'normal'; }
      }

      let deltaHtml = '';
      if (!isOnline) {
        deltaHtml = '<span class="delta-pill tabular">—</span>';
      } else if (Number.isFinite(delta)) {
        const sign = delta >= 0 ? '+' : '';
        let text = `${sign}${delta.toFixed(3)} ${escapeHtml(s.unit)}`;
        if (Number.isFinite(baseline) && baseline > 0) {
          const pctDelta = (delta / baseline) * 100;
          text += ` (${sign}${pctDelta.toFixed(1)}%)`;
        }
        deltaHtml = `<span class="delta-pill ${isSpike ? 'high' : ''} tabular">${text}</span>`;
      } else {
        deltaHtml = `<span class="delta-pill">${escapeHtml(s.pcb_slot.split('·')[0].trim())}</span>`;
      }

      const color = sensorColor(s.color);
      return `
        <article class="sensor-card ${isSpike ? 'responding' : ''}" style="--sensor-color:${escapeHtml(color)}" title="${escapeHtml(s.pcb_slot)} · RL ${s.rl_kohm}kΩ">
          <div class="sensor-head">
            <div class="sensor-name">
              <span class="color-swatch" style="background:${escapeHtml(color)}"></span>
              ${escapeHtml(s.name)}
            </div>
            <span class="sensor-status ${statusCls}">${statusLabel}</span>
          </div>
          <span class="sensor-target">${escapeHtml(s.gas_target || s.pcb_slot)}</span>

          <div class="sensor-val-row">
            <span class="sensor-big-val tabular">${hasVal ? val.toFixed(3) : '—'}</span>
            ${hasVal ? `<span class="sensor-unit">${escapeHtml(s.unit)}</span>` : ''}
          </div>

          <div class="sensor-sub-row">
            ${deltaHtml}
          </div>

          <canvas class="sparkline-canvas" data-spark="${escapeHtml(s.sensor_key)}" aria-hidden="true"></canvas>
        </article>
      `;
    }).join('');

    const recent = isOnline ? viewRows().slice(-40) : [];
    for (const s of activeSensors) {
      const cvs = grid.querySelector(`canvas[data-spark="${CSS.escape(s.sensor_key)}"]`);
      if (!cvs) continue;
      const vals = recent.map((r) => r.values?.[s.sensor_key]?.value).filter(Number.isFinite);
      window.ENoseCharts.drawSparkline(cvs, vals, sensorColor(s.color));
    }
  }

  // ==================== CHART + RADAR ====================
  function renderRadarLegend() {
    const wrap = $('#radar-legend');
    if (!wrap) return;
    const activeSensors = state.sensors.filter((x) => x.is_active === 1 && x.unit === 'V');
    wrap.innerHTML = activeSensors.map((s) => `
      <span class="radar-legend-item">
        <span class="color-swatch" style="background:${escapeHtml(sensorColor(s.color))}"></span>
        ${escapeHtml(s.name)}
      </span>
    `).join('');
  }

  function renderChartLegend() {
    const activeSensors = state.sensors.filter((x) => x.is_active === 1);
    const wrap = $('#chart-legend');
    wrap.innerHTML = activeSensors.map((s) => {
      const off = state.hiddenSeries.has(s.sensor_key);
      return `
        <button type="button" class="legend-chip ${off ? 'off' : ''}" data-key="${escapeHtml(s.sensor_key)}">
          <span class="color-swatch" style="background:${escapeHtml(sensorColor(s.color))}"></span>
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
    const view = viewSummary();
    const isOnline = Boolean(view?.device?.is_online);
    const activeSensors = state.sensors
      .filter((x) => x.is_active === 1)
      .map((s) => ({ ...s, visible: !state.hiddenSeries.has(s.sensor_key) }));

    // Saat offline di mode live monitoring, kosongkan grafik agar jelas tidak ada data live.
    // Jika user sengaja memilih "Per sesi" untuk melihat riwayat sesi tersimpan, tetap tampilkan.
    // Mode simulasi mengisi grafik dari baris demo di memori (tidak pernah dikirim ke server).
    const hideBecauseOffline = !isOnline && state.chartWindow !== 'session';
    const rowsToShow = hideBecauseOffline ? [] : viewRows();
    const msg = hideBecauseOffline
      ? 'ESP32 Offline — hubungkan alat atau klik "Gunakan Data Simulasi" untuk demo tampilan.'
      : '';
    lineChart.setData(rowsToShow, activeSensors, state.chartMetric, msg);
    radarChart?.setData(activeSensors, isOnline ? view?.latest_reading : null);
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
    tbody.innerHTML = matrix.map((m) => {
      const trials = Number(m.trial_count) || 0;
      const trialPct = Math.min(100, (trials / 5) * 100);
      const samplingPoints = Number.isFinite(Number(m.sampling_points))
        ? Number(m.sampling_points)
        : (Number(m.total_points) || 0);
      const dataPct = Math.min(100, (samplingPoints / 200) * 100);
      return `
        <tr>
          <td><strong>${escapeHtml(m.fermentation_phase)}</strong></td>
          <td>${escapeHtml(m.condition_group)}</td>
          <td>
            <div class="matrix-cell">
              <span class="tabular">${trials} / 5 trial</span>
              <div class="mini-progress" aria-hidden="true">
                <div class="mini-progress-fill ${trials >= 5 ? 'complete' : ''}" style="width:${trialPct}%"></div>
              </div>
            </div>
          </td>
          <td>
            <div class="matrix-cell" title="Hanya menghitung data tahap sampling">
              <span class="tabular">${samplingPoints} / 200 data</span>
              <div class="mini-progress" aria-hidden="true">
                <div class="mini-progress-fill ${samplingPoints >= 200 ? 'complete' : ''}" style="width:${dataPct}%"></div>
              </div>
            </div>
          </td>
        </tr>
      `;
    }).join('');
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
          <span class="color-swatch" style="background:${escapeHtml(sensorColor(s.color))}"></span>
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
        if (state.demoMode) return;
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
    $('#btn-demo-toggle').addEventListener('click', toggleDemoMode);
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
    enhanceCustomSelects();
    setupDialogFallbacks();
    lineChart = new window.ENoseCharts.LineChart($('#main-line-chart'), $('#chart-tooltip'));
    radarChart = new window.ENoseCharts.RadarChart($('#radar-chart'));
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
