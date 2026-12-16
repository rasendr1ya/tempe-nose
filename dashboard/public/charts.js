'use strict';

(function (global) {
  const FONT = "'Plus Jakarta Sans', 'Segoe UI', system-ui, -apple-system, sans-serif";

  function cssVar(name, fallback) {
    const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    return value || fallback;
  }

  function isDarkTheme() {
    return document.documentElement.dataset.theme !== 'light';
  }

  function adaptColor(color) {
    if (!isDarkTheme()) return color;
    const map = {
      '#16a34a': '#4ade80',
      '#2563eb': '#60a5fa',
      '#ea580c': '#fb923c',
      '#9333ea': '#c084fc',
      '#0891b2': '#38bdf8',
      '#dc2626': '#f87171',
      '#ca8a04': '#facc15',
      '#db2777': '#f472b6'
    };
    return map[String(color || '').trim().toLowerCase()] || color;
  }

  function getThemeColors() {
    const bodyCs = getComputedStyle(document.body);
    const dark = isDarkTheme();
    return {
      isDark: dark,
      text: cssVar('--text', bodyCs.color || (dark ? '#eef3f1' : '#12202a')),
      muted: cssVar('--muted', dark ? '#8b9a97' : '#5d6f7b'),
      border: cssVar('--chart-grid', dark ? 'rgba(255,255,255,.065)' : 'rgba(18,32,42,.09)'),
      surface: cssVar('--surface', dark ? '#111a1e' : '#ffffff'),
      brand: cssVar('--brand', dark ? '#4ade80' : '#16a34a')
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

  function hexToRgba(color, alpha) {
    const c = String(color || '').trim();
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c);
    if (!m) return c;
    let hex = m[1];
    if (hex.length === 3) hex = hex.split('').map((ch) => ch + ch).join('');
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function drawWrappedText(ctx, text, cx, cy, maxWidth, lineHeight = 19) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    const lines = [];
    let line = '';
    for (const word of words) {
      const test = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(test).width > maxWidth) {
        lines.push(line);
        line = word;
      } else {
        line = test;
      }
    }
    if (line) lines.push(line);
    const startY = cy - ((lines.length - 1) * lineHeight) / 2;
    lines.forEach((l, i) => ctx.fillText(l, cx, startY + i * lineHeight));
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
            <span><span class="color-swatch" style="background:${adaptColor(s.color)}"></span> ${s.name}</span>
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
        ctx.fillStyle = theme.text;
        ctx.globalAlpha = 0.72;
        ctx.font = "500 12.5px " + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        drawWrappedText(
          ctx,
          !this.rows.length
            ? (this.emptyMessage || 'Menunggu data sensor masuk dari ESP32-C3...')
            : 'Pilih minimal satu sensor pada legenda di atas.',
          left + plotW / 2,
          top + plotH / 2,
          Math.max(140, plotW - 32),
          20
        );
        ctx.globalAlpha = 1;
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
        ctx.fillStyle = theme.text;
        ctx.globalAlpha = 0.72;
        ctx.font = "500 12.5px " + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        drawWrappedText(
          ctx,
          this.metric === 'delta_v'
            ? 'Klik "Kalibrasi Baseline (Udara Bersih)" terlebih dahulu untuk melihat grafik ΔV.'
            : 'Belum ada nilai untuk metrik ini pada rentang data terpilih.',
          left + plotW / 2,
          top + plotH / 2,
          Math.max(140, plotW - 32),
          20
        );
        ctx.globalAlpha = 1;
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
          ctx.fillStyle = st === 'sampling'
            ? (theme.isDark ? 'rgba(74, 222, 128, 0.05)' : 'rgba(22, 163, 74, 0.055)')
            : (theme.isDark ? 'rgba(251, 191, 36, 0.055)' : 'rgba(217, 119, 6, 0.06)');
          ctx.fillRect(x1, top, Math.max(1, x2 - x1), plotH);
        }
      }

      // Horizontal gridlines & Y ticks
      const ticks = 5;
      ctx.font = "500 10px " + FONT;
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
        ctx.setLineDash([3, 4]);
        ctx.strokeStyle = theme.muted;
        ctx.globalAlpha = 0.6;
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
        const color = adaptColor(s.color);
        ctx.strokeStyle = color;
        ctx.lineWidth = 1.8;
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
          ctx.fillStyle = color;
          for (let i = 0; i < n; i++) {
            const v = this.getPointVal(this.rows[i], s.sensor_key);
            if (v === null) continue;
            ctx.beginPath();
            ctx.arc(xOf(i), yOf(v), 2.4, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Hover crosshair
      if (this.hoverIndex >= 0 && this.hoverIndex < n) {
        const hx = xOf(this.hoverIndex);
        ctx.save();
        ctx.strokeStyle = theme.muted;
        ctx.globalAlpha = 0.45;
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
          ctx.fillStyle = adaptColor(s.color);
          ctx.strokeStyle = theme.surface;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.arc(hx, yOf(v), 4.2, 0, Math.PI * 2);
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
        ctx.fillStyle = theme.text;
        ctx.globalAlpha = 0.72;
        ctx.font = "500 12px " + FONT;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        drawWrappedText(
          ctx,
          !this.latest
            ? 'Pola aroma tampil otomatis saat data sensor diterima.'
            : 'Perlu minimal 3 sensor tegangan aktif untuk grafik radar.',
          w / 2,
          h / 2,
          Math.max(120, w - 28),
          19
        );
        ctx.globalAlpha = 1;
        return;
      }

      const cx = w / 2;
      const cy = h / 2 + 2;
      const radius = Math.min(w * 0.31, h * 0.33);
      const count = items.length;
      const rawVals = items
        .map((s) => this.latest.values?.[s.sensor_key]?.value)
        .filter((v) => Number.isFinite(v));
      // Auto-scale agar pola tetap terbaca saat tegangan MQ sekitar 0.5–2 V.
      const maxVal = Math.max(1.0, Math.min(5.0, Math.max(...rawVals, 0) * 1.25));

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
      ctx.font = "600 10.5px " + FONT;
      for (let i = 0; i < count; i++) {
        const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        const x = cx + Math.cos(ang) * radius;
        const y = cy + Math.sin(ang) * radius;
        ctx.strokeStyle = theme.border;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(x, y);
        ctx.stroke();

        const lx = cx + Math.cos(ang) * (radius + 18);
        const ly = cy + Math.sin(ang) * (radius + 15);
        ctx.fillStyle = theme.text;
        ctx.textAlign = Math.cos(ang) > 0.2 ? 'left' : Math.cos(ang) < -0.2 ? 'right' : 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(items[i].name, lx, ly);
      }

      // Baseline polygon (dashed)
      const hasBaseline = items.some((s) => Number.isFinite(s.baseline_v));
      if (hasBaseline) {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = theme.muted;
        ctx.globalAlpha = 0.55;
        ctx.lineWidth = 1.3;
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
      ctx.fillStyle = theme.brand || '#4ade80';
      ctx.globalAlpha = theme.isDark ? 0.14 : 0.13;
      ctx.strokeStyle = theme.brand;
      ctx.lineWidth = 2;
      ctx.lineJoin = 'round';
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
      ctx.globalAlpha = 1;
      ctx.stroke();

      // Vertex dots
      items.forEach((s, i) => {
        const raw = this.latest.values?.[s.sensor_key]?.value ?? 0;
        const v = Math.max(0, Math.min(maxVal, raw));
        const ang = -Math.PI / 2 + (i * 2 * Math.PI) / count;
        const x = cx + Math.cos(ang) * (radius * (v / maxVal));
        const y = cy + Math.sin(ang) * (radius * (v / maxVal));
        ctx.fillStyle = adaptColor(s.color);
        ctx.beginPath();
        ctx.arc(x, y, 3.6, 0, Math.PI * 2);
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

    const padX = 4;
    const padY = 6;
    const pts = nums.map((v, i) => ({
      x: padX + (i / (nums.length - 1)) * (w - padX * 2),
      y: h - padY - ((v - min) / (max - min)) * (h - padY * 2)
    }));

    // Soft area fill under the trend line
    const lineColor = adaptColor(color || '#4ade80');
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, hexToRgba(lineColor, 0.22));
    grad.addColorStop(1, hexToRgba(lineColor, 0));
    ctx.beginPath();
    ctx.moveTo(pts[0].x, h);
    for (const p of pts) ctx.lineTo(p.x, p.y);
    ctx.lineTo(pts[pts.length - 1].x, h);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();

    // Trend line
    ctx.strokeStyle = lineColor;
    ctx.lineWidth = 1.7;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.beginPath();
    pts.forEach((p, i) => {
      if (i === 0) ctx.moveTo(p.x, p.y);
      else ctx.lineTo(p.x, p.y);
    });
    ctx.stroke();

    // Latest point marker
    const last = pts[pts.length - 1];
    ctx.fillStyle = lineColor;
    ctx.beginPath();
    ctx.arc(last.x, last.y, 2.2, 0, Math.PI * 2);
    ctx.fill();
  }

  global.ENoseCharts = { LineChart, RadarChart, drawSparkline, adaptColor };
})(window);
