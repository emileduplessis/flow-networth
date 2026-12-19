/* ============================================================
   charts.js — Canvas charts with hover tooltips
   ============================================================ */

const Charts = {

  COLORS: [
    '#e8e8ec','#9a9aa4','#00d18f','#ff5c7a','#d4a64a',
    '#5b8def','#8b5cf6','#67b7c9','#ec4899','#52525b',
  ],

  /* Category hues, in a fixed order checked for colour-blind separation between
     neighbours. Past these, categories share one neutral slice. */
  CAT_COLORS: {
    dark:  ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef'],
    light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2'],
  },
  catColors() { return this.CAT_COLORS[this._isLight() ? 'light' : 'dark']; },

  _state: {},

  /* First draw: set pixel buffer from layout size. Subsequent redraws: only clearRect. */
  _setup(canvasId) {
    const canvas = document.getElementById(canvasId);
    if (!canvas) return null;
    const w = canvas.offsetWidth;
    const h = canvas.offsetHeight;
    /* No layout size = the panel is hidden (or not laid out yet). Sizing the
       buffer to 0 wipes the bitmap and leaves the chart permanently blank once
       it's shown again, so keep what we have and let the next draw — when it's
       actually visible — measure properly. Callers all treat null as "skip". */
    if (!w || !h) return null;
    const dpr = window.devicePixelRatio || 1;
    canvas.width  = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    return { ctx, w, h, canvas };
  },

  _clear(s) {
    s._ctx.clearRect(0, 0, s._w, s._h);
    return { ctx: s._ctx, w: s._w, h: s._h, canvas: s._canvas };
  },

  /* Flow mono chart palette — follows the black/white theme switch */
  _isLight()    { return document.documentElement.dataset.theme === 'light'; },
  _textColor()  { return this._isLight() ? '#71717a' : '#62626c'; },
  _textLight()  { return this._isLight() ? '#8a8a94' : '#9a9aa4'; },
  _textStrong() { return this._isLight() ? '#101014' : '#ffffff'; },
  _gridColor()  { return this._isLight() ? 'rgba(0,0,0,0.08)'  : 'rgba(255,255,255,0.07)'; },
  _surface()    { return this._isLight() ? '#ffffff' : '#0d0d0f'; },
  _lineColor()  { return this._isLight() ? '#101014' : '#ffffff'; },
  _tooltipBg()      { return this._isLight() ? 'rgba(255,255,255,0.97)' : 'rgba(10,10,12,0.96)'; },
  _tooltipBorder()  { return this._isLight() ? 'rgba(0,0,0,0.18)'       : 'rgba(255,255,255,0.18)'; },
  /* monochrome ink at a given alpha — white on black, black on white */
  _mono(a)          { return this._isLight() ? `rgba(0,0,0,${a})` : `rgba(255,255,255,${a})`; },

  _reducedMotion() {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  },

  /* Match formatCurrency()'s locale so the symbol agrees across the page
     (e.g. CAD → en-CA → "$", not the en-US "CA$"). */
  _locale() {
    const c = localStorage.getItem('pf_currency') || 'CAD';
    return (typeof CURRENCY_LOCALES !== 'undefined' && CURRENCY_LOCALES[c]) || 'en-CA';
  },

  _currencySymbol() {
    const c = localStorage.getItem('pf_currency') || 'CAD';
    try { return (0).toLocaleString(this._locale(), { style: 'currency', currency: c, minimumFractionDigits: 0 }).replace(/[\d,.\s]/g, '').trim() || '$'; }
    catch { return '$'; }
  },

  /* Room for the widest y-axis label (68px fit "$75.6k" but cut seven-figure
     euro amounts to ".260.027 €") */
  _axisWidth(ctx, labels) {
    ctx.save();
    ctx.font = '11px "Inter", sans-serif';
    const widest = Math.max(0, ...labels.map(l => ctx.measureText(l).width));
    ctx.restore();
    return Math.max(68, Math.ceil(widest) + 16);
  },

  _fmt(val) {
    /* Compact, in the currency's own convention — "$1.8k" for CAD/USD but
       "1,8 k €" for EUR, matching how formatCurrency() writes full amounts
       (the old hand-rolled "€2.7k" put the symbol on the wrong side). */
    const sym = this._currencySymbol();
    const { suffix, decimal } = this._currencyShape();
    const abs = Math.abs(val);
    const sign = Math.round(val) < 0 ? '−' : '';     /* −$400, not $-400 */
    const num = abs >= 1000000 ? (abs / 1000000).toFixed(1).replace('.', decimal) + 'M'
              : abs >= 1000    ? (abs / 1000).toFixed(1).replace('.', decimal) + 'k'
              : String(Math.round(abs));
    return suffix ? `${sign}${num} ${sym}` : `${sign}${sym}${num}`;
  },

  /* where the currency's locale puts the symbol, and its decimal mark */
  _currencyShape() {
    const currency = localStorage.getItem('pf_currency') || 'CAD';
    try {
      const parts = new Intl.NumberFormat(this._locale(), { style: 'currency', currency }).formatToParts(1.5);
      const cur = parts.findIndex(p => p.type === 'currency');
      const int = parts.findIndex(p => p.type === 'integer');
      const dec = parts.find(p => p.type === 'decimal');
      return { suffix: cur > int, decimal: dec ? dec.value : '.' };
    } catch (_) { return { suffix: false, decimal: '.' }; }
  },

  /* Axis tick labels: compact ("$1.8k") unless that would print the same
     label twice — a narrow range ($1,778 → $1,840) read "$1.8k" on every
     line. Then fall back to whole units ("$1,794"), or cents for tiny ranges. */
  _fmtTicks(values) {
    const compact = values.map(v => this._fmt(v));
    if (new Set(compact).size === compact.length) return compact;
    const step = values.length > 1 ? Math.abs(values[1] - values[0]) : 1;
    const currency = localStorage.getItem('pf_currency') || 'CAD';
    const digits = step < 1 ? 2 : 0;
    return values.map(v => {
      try {
        const txt = new Intl.NumberFormat(this._locale(), { style: 'currency', currency,
          minimumFractionDigits: digits, maximumFractionDigits: digits }).format(Math.abs(v));
        return (Math.round(v * 100) < 0 ? '−' : '') + txt;
      } catch { return this._fmt(v); }
    });
  },

  _fmtFull(val) {
    const currency = localStorage.getItem('pf_currency') || 'CAD';
    try { return new Intl.NumberFormat(this._locale(), { style: 'currency', currency }).format(val); }
    catch { return `$${Math.abs(val).toFixed(2)}`; }
  },

  /* Swap a drawn line chart's historical points in place: no new draw-in
     animation, and one already running carries on with the new data. */
  updateLineChart(canvasId, points, projection) {
    const s = this._state[canvasId];
    if (!s || s.type !== 'line') return;
    s.data = points;
    if (projection) s.proj = projection;
    this.drawLineChart(canvasId, points, true);
  },

  /* ── LINE CHART ──────────────────────────────────────────────
     Optional `projection`: an array of forecast points appended after the
     historical series, drawn as a dashed line with a shaded ±band and a
     "now" divider. Each may carry { balance, lower, upper, label }. Passing
     no projection renders exactly as before (fully backward-compatible). */
  drawLineChart(canvasId, points, _redraw, projection) {
    if (!_redraw) {
      const r = this._setup(canvasId);
      if (!r) return;
      this._state[canvasId] = { type: 'line', data: points, proj: projection || [], hoverIdx: -1,
        _ctx: r.ctx, _w: r.w, _h: r.h, _canvas: r.canvas };
    }
    const s = this._state[canvasId];
    if (!s || !s._ctx) return;
    const { ctx, w, h } = _redraw ? this._clear(s) : { ctx: s._ctx, w: s._w, h: s._h };
    if (!_redraw) ctx.clearRect(0, 0, w, h);

    if (!points.length) return;

    const proj     = s.proj || [];
    const all      = proj.length ? points.concat(proj) : points;
    const splitIdx = points.length;          /* first projected index */

    const values   = all.map(p => p.balance);
    const bandVals = proj.flatMap(p => [p.lower ?? p.balance, p.upper ?? p.balance]);
    const minVal   = Math.min(...values, ...bandVals);
    const maxVal   = Math.max(...values, ...bandVals);
    const rawRange = maxVal - minVal || Math.abs(maxVal) || 1;
    const lo    = minVal - rawRange * 0.12;
    const hiVal = maxVal + rawRange * 0.12;
    const range = hiVal - lo;

    const gridCount = 4;
    const tickVals = Array.from({ length: gridCount + 1 }, (_, g) => lo + (g / gridCount) * range);
    const tickLabels = this._fmtTicks(tickVals);
    const pad = { top: 28, right: 20, bottom: 44, left: this._axisWidth(ctx, tickLabels) };
    const cw  = w - pad.left - pad.right;
    const ch  = h - pad.top  - pad.bottom;

    const toX = i => pad.left + (i / Math.max(all.length - 1, 1)) * cw;
    const toY = v => pad.top + ch - ((v - lo) / range) * ch;

    /* Grid + Y labels */
    for (let g = 0; g <= gridCount; g++) {
      const v = tickVals[g];
      const y = toY(v);
      ctx.strokeStyle = this._gridColor();
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(pad.left + cw, y); ctx.stroke();
      ctx.fillStyle = this._textColor();
      ctx.font = '11px "Inter", sans-serif';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(tickLabels[g], pad.left - 8, y);
    }

    /* X labels — evenly spaced; always include the last, but if it lands too
       close to the previous tick, replace it rather than overprint (avoids the
       collision seen at the right edge). */
    const maxLabels = Math.max(2, Math.floor(cw / 46));
    const labelStep = Math.max(1, Math.ceil(all.length / maxLabels));
    const labelIdx  = [];
    for (let i = 0; i < all.length; i += labelStep) labelIdx.push(i);
    const lastI = all.length - 1;
    if (labelIdx[labelIdx.length - 1] !== lastI) {
      if (lastI - labelIdx[labelIdx.length - 1] < labelStep * 0.6) labelIdx[labelIdx.length - 1] = lastI;
      else labelIdx.push(lastI);
    }
    ctx.fillStyle = this._textColor();
    ctx.font = '11px "Inter", sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    labelIdx.forEach(i => ctx.fillText(all[i].label, toX(i), pad.top + ch + 10));

    /* Draw-in: clip fill + line to animated progress (1 = fully drawn) */
    const animT = s.animT === undefined ? 1 : s.animT;
    ctx.save();
    if (animT < 1) {
      ctx.beginPath();
      ctx.rect(0, 0, pad.left + cw * animT + 2, h);
      ctx.clip();
    }

    /* Gradient fill — white fading up from the baseline (historical only) */
    const lastHist = splitIdx - 1;
    const grad = ctx.createLinearGradient(0, pad.top, 0, pad.top + ch);
    grad.addColorStop(0, this._mono(0.13));
    grad.addColorStop(1, this._mono(0));
    ctx.beginPath();
    ctx.moveTo(toX(0), toY(values[0]));
    for (let i = 1; i <= lastHist; i++) ctx.lineTo(toX(i), toY(values[i]));
    ctx.lineTo(toX(lastHist), pad.top + ch);
    ctx.lineTo(toX(0), pad.top + ch);
    ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();

    /* Historical line (solid) */
    ctx.beginPath();
    ctx.strokeStyle = this._lineColor(); ctx.lineWidth = 2;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    ctx.moveTo(toX(0), toY(values[0]));
    for (let i = 1; i <= lastHist; i++) ctx.lineTo(toX(i), toY(values[i]));
    ctx.stroke();

    /* Projection: shaded band + dashed line + "now" divider */
    if (proj.length) {
      /* band (connects from the last historical point for continuity) */
      ctx.beginPath();
      ctx.moveTo(toX(lastHist), toY(values[lastHist]));
      for (let i = splitIdx; i < all.length; i++) ctx.lineTo(toX(i), toY(all[i].upper ?? all[i].balance));
      for (let i = all.length - 1; i >= splitIdx; i--) ctx.lineTo(toX(i), toY(all[i].lower ?? all[i].balance));
      ctx.closePath();
      ctx.fillStyle = this._mono(0.06); ctx.fill();

      /* dashed projection line */
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.strokeStyle = this._mono(0.6); ctx.lineWidth = 2;
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.moveTo(toX(lastHist), toY(values[lastHist]));
      for (let i = splitIdx; i < all.length; i++) ctx.lineTo(toX(i), toY(values[i]));
      ctx.stroke();
      ctx.restore();

      /* "now" divider */
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = this._mono(0.18); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(toX(lastHist), pad.top); ctx.lineTo(toX(lastHist), pad.top + ch); ctx.stroke();
      ctx.restore();
    }
    ctx.restore();

    /* Hover */
    const hi = animT < 1 ? -1 : s.hoverIdx;
    if (hi >= 0 && hi < all.length) {
      const hx = toX(hi), hy = toY(values[hi]);

      ctx.strokeStyle = this._mono(0.25); ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(hx, pad.top); ctx.lineTo(hx, pad.top + ch); ctx.stroke();
      ctx.setLineDash([]);

      ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2);
      ctx.fillStyle = this._lineColor(); ctx.fill();
      ctx.strokeStyle = this._surface(); ctx.lineWidth = 2; ctx.stroke();

      const projected = hi >= splitIdx;
      const t1 = all[hi].label + (projected ? ' · projected' : '');
      const t2 = this._fmtFull(values[hi]);
      ctx.font = 'bold 13px "Inter", sans-serif';
      const bw = Math.max(ctx.measureText(t1).width, ctx.measureText(t2).width) + 24;
      const bh = 46;
      let bx = hx + 12, by = hy - bh / 2;
      if (bx + bw > w - 4) bx = hx - bw - 12;
      if (by < pad.top)    by = pad.top;
      if (by + bh > h - 4) by = h - bh - 4;

      ctx.fillStyle = this._tooltipBg();
      ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 7); ctx.fill();
      ctx.strokeStyle = this._tooltipBorder(); ctx.lineWidth = 1; ctx.stroke();

      ctx.fillStyle = this._textLight();
      ctx.font = '11px "Inter", sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'top';
      ctx.fillText(t1, bx + 12, by + 9);
      ctx.fillStyle = this._textStrong();
      ctx.font = 'bold 13px "Inter", sans-serif';
      ctx.fillText(t2, bx + 12, by + 26);
    } else if (animT >= 1) {
      const lx = toX(all.length - 1), ly = toY(values[values.length - 1]);
      ctx.beginPath(); ctx.arc(lx, ly, 4, 0, Math.PI * 2);
      ctx.fillStyle = this._lineColor(); ctx.fill();
      ctx.strokeStyle = this._surface(); ctx.lineWidth = 2; ctx.stroke();
    }

    if (!_redraw) {
      /* Draw-in animation on first render */
      if (!this._reducedMotion() && all.length > 1 && !document.hidden) {
        s.animT = 0;
        const dur = 900, t0 = performance.now();
        const easeOut = t => 1 - Math.pow(1 - t, 3);
        const step = (now) => {
          if (this._state[canvasId] !== s) return; /* superseded by a newer draw */
          s.animT = Math.min((now - t0) / dur, 1);
          s.animT = s.animT >= 1 ? 1 : easeOut(s.animT);
          this.drawLineChart(canvasId, s.data, true);
          if (s.animT < 1) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }
      const canvas = s._canvas;
      canvas.style.cursor = 'crosshair';
      canvas.onmousemove = (e) => {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        let closest = 0, minDist = Infinity;
        all.forEach((_, i) => {
          const d = Math.abs(toX(i) - mx);
          if (d < minDist) { minDist = d; closest = i; }
        });
        if (s.hoverIdx !== closest) {
          s.hoverIdx = closest;
          this.drawLineChart(canvasId, s.data, true);
        }
      };
      canvas.onmouseleave = () => {
        if (s.hoverIdx !== -1) { s.hoverIdx = -1; this.drawLineChart(canvasId, s.data, true); }
      };
    }
  },

  _income()  { return this._isLight() ? '#00875d' : '#00d18f'; },
  _expense() { return this._isLight() ? '#bf2850' : '#ff5c7a'; },

  /* ── FLOW CHART ──────────────────────────────────────────────
     Income and spending lines from PeriodEngine.flowSeries. With `shade`,
     the gap between them is tinted by whichever is ahead, i.e. what was kept
     or overspent. Lines are named at their ends: green/red alone isn't
     readable for colour-blind users. */
  drawFlowChart(canvasId, series, { shade = false } = {}, _redraw) {
    if (!_redraw) {
      const r = this._setup(canvasId);
      if (!r) return;
      this._state[canvasId] = { type: 'flow', data: series, hoverIdx: -1, animT: 1,
        _ctx: r.ctx, _w: r.w, _h: r.h, _canvas: r.canvas };
    }
    const s = this._state[canvasId];
    if (!s || !s._ctx) return;
    const { ctx, w, h } = this._clear(s);
    const { points, slots, ticks } = series;
    if (!points.length) return;
    const redraw = () => this.drawFlowChart(canvasId, series, { shade }, true);

    const last  = points.length - 1;
    const reach = slots > 1 ? last / (slots - 1) : 0;
    /* room for the line names only when the lines get near the right edge */
    const pad = { top: 16, right: reach > 0.8 ? 70 : 18, bottom: 32, left: 56 };
    const cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;

    /* zero-based axis with round ticks */
    const max  = Math.max(1, ...points.map(p => Math.max(p.income, p.expense)));
    const mag  = Math.pow(10, Math.floor(Math.log10(max / 4)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(v => v * 4 >= max);
    const top  = step * Math.ceil(max / step);
    const toX = i => pad.left + (slots > 1 ? i / (slots - 1) : 0.5) * cw;
    const toY = v => pad.top + ch - (v / top) * ch;

    ctx.font = '11px "Inter", sans-serif';
    ctx.lineWidth = 1;
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.strokeStyle = this._gridColor();
    ctx.fillStyle = this._textColor();
    for (let v = 0; v <= top + step / 2; v += step) {
      ctx.beginPath(); ctx.moveTo(pad.left, toY(v)); ctx.lineTo(pad.left + cw, toY(v)); ctx.stroke();
      ctx.fillText(this._fmt(v), pad.left - 8, toY(v));
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const widest = Math.max(0, ...ticks.map(t => ctx.measureText(t.label).width));
    const every  = Math.max(1, Math.ceil((ticks.length * (widest + 18)) / Math.max(cw, 1)));
    for (let n = 0; n < ticks.length; n += every) {
      const { i, label } = ticks[n];
      if (toX(i) + ctx.measureText(label).width / 2 <= w) ctx.fillText(label, toX(i), pad.top + ch + 12);
    }

    const lines = [
      { key: 'income',  name: 'Income',   color: this._income() },
      { key: 'expense', name: 'Spending', color: this._expense() },
    ];

    /* draw-in: clip lines + shading to the animated progress */
    ctx.save();
    if (s.animT < 1) { ctx.beginPath(); ctx.rect(0, 0, pad.left + cw * reach * s.animT + 2, h); ctx.clip(); }

    /* gap between the lines, split exactly where they cross */
    if (shade) {
      const quad = (x0, i0, e0, x1, i1, e1, ahead) => {
        ctx.beginPath();
        ctx.moveTo(x0, toY(i0)); ctx.lineTo(x1, toY(i1));
        ctx.lineTo(x1, toY(e1)); ctx.lineTo(x0, toY(e0));
        ctx.closePath();
        ctx.fillStyle = ahead ? this._income() : this._expense();
        ctx.fill();
      };
      ctx.globalAlpha = 0.13;
      for (let i = 0; i < last; i++) {
        const a = points[i], b = points[i + 1];
        const da = a.income - a.expense, db = b.income - b.expense;
        if (da * db < 0) {
          const t = da / (da - db);
          const x = toX(i + t), v = a.income + (b.income - a.income) * t;
          quad(toX(i), a.income, a.expense, x, v, v, da > 0);
          quad(x, v, v, toX(i + 1), b.income, b.expense, db > 0);
        } else {
          quad(toX(i), a.income, a.expense, toX(i + 1), b.income, b.expense, da + db >= 0);
        }
      }
      ctx.globalAlpha = 1;
    }
    lines.forEach(l => {
      ctx.beginPath();
      points.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](toX(i), toY(p[l.key])));
      ctx.strokeStyle = l.color; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.stroke();
    });
    ctx.restore();

    const dot = (x, y, r, color) => {
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.strokeStyle = this._surface(); ctx.lineWidth = 2; ctx.stroke();
    };
    const hi = s.animT < 1 ? -1 : s.hoverIdx;

    if (s.animT >= 1 && hi < 0) {
      /* end dots + names, pushed apart when the lines finish close together */
      const ends = lines.map(l => ({ ...l, y: toY(points[last][l.key]) })).sort((a, b) => a.y - b.y);
      ends.forEach(e => dot(toX(last), e.y, 4, e.color));
      const gap = 14 - (ends[1].y - ends[0].y);
      if (gap > 0) { ends[0].y -= gap / 2; ends[1].y += gap / 2; }
      const over = ends[1].y - (pad.top + ch - 6);
      if (over > 0) { ends[1].y -= over; ends[0].y = Math.min(ends[0].y, ends[1].y - 14); }
      ctx.font = '600 11px "Inter", sans-serif';
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillStyle = this._textStrong();
      ends.forEach(e => ctx.fillText(e.name, toX(last) + 10, e.y));
    }

    if (hi >= 0 && hi <= last) {
      const p = points[hi], x = toX(hi);
      ctx.strokeStyle = this._mono(0.25); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, pad.top); ctx.lineTo(x, pad.top + ch); ctx.stroke();
      lines.forEach(l => dot(x, toY(p[l.key]), 5, l.color));

      const net = p.income - p.expense;
      const rows = [
        ['Income', this._fmtFull(p.income), this._income()],
        ['Spending', this._fmtFull(p.expense), this._expense()],
        ['Net', (net > 0 ? '+' : '') + this._fmtFull(net), null],
      ];
      const title = p.label + (p.partial ? ' · so far' : '');
      ctx.font = 'bold 12px "Inter", sans-serif';
      const bw = Math.max(...rows.map(r => ctx.measureText(r[1]).width)) + 100, bh = 88;
      let bx = x + 14;
      if (bx + bw > w - 4) bx = x - bw - 14;
      bx = Math.max(4, Math.min(bx, w - bw - 4));
      const by = pad.top + 2;
      ctx.fillStyle = this._tooltipBg();
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = this._tooltipBorder(); ctx.lineWidth = 1; ctx.strokeRect(bx, by, bw, bh);
      ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.font = '11px "Inter", sans-serif'; ctx.fillStyle = this._textLight();
      ctx.fillText(title, bx + 12, by + 15);
      rows.forEach(([name, val, color], i) => {
        const y = by + 35 + i * 18;
        if (color) { ctx.fillStyle = color; ctx.fillRect(bx + 12, y - 1, 10, 2); }
        ctx.textAlign = 'left'; ctx.font = '11px "Inter", sans-serif'; ctx.fillStyle = this._textLight();
        ctx.fillText(name, bx + 28, y);
        ctx.textAlign = 'right'; ctx.font = 'bold 12px "Inter", sans-serif'; ctx.fillStyle = this._textStrong();
        ctx.fillText(val, bx + bw - 12, y);
      });
    }

    if (_redraw) return;
    if (!this._reducedMotion() && last > 0 && !document.hidden) {
      s.animT = 0;
      const t0 = performance.now();
      const tick = now => {
        if (this._state[canvasId] !== s) return;   /* superseded by a newer draw */
        const t = Math.max(0, Math.min((now - t0) / 700, 1));
        s.animT = t >= 1 ? 1 : 1 - Math.pow(1 - t, 3);
        redraw();
        if (t < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
    const canvas = s._canvas;
    canvas.style.cursor = 'crosshair';
    canvas.onmousemove = e => {
      const mx = e.clientX - canvas.getBoundingClientRect().left;
      const i = slots > 1 ? Math.round(((mx - pad.left) / cw) * (slots - 1)) : 0;
      const idx = Math.max(0, Math.min(i, last));
      if (s.hoverIdx !== idx) { s.hoverIdx = idx; redraw(); }
    };
    canvas.onmouseleave = () => { if (s.hoverIdx !== -1) { s.hoverIdx = -1; redraw(); } };
  },

  clear(canvasId) {
    const s = this._state[canvasId];
    if (s) { this._clear(s); s._canvas.onmousemove = s._canvas.onmouseleave = null; }
    delete this._state[canvasId];
  },

  /* ── AREA CHART ──────────────────────────────────────────────
     One value over time, styled like the Projected balance chart.
     points: [{ label, tick, value, parts: [{ name, color, value }] }]. The
     tooltip lists `parts` when there is more than one. `quiet` skips the
     draw-in animation. */
  drawAreaChart(canvasId, points, { format = v => this._fmt(v), axis = format, quiet = false } = {}, _redraw) {
    if (!_redraw) {
      const r = this._setup(canvasId);
      if (!r) return;
      this._state[canvasId] = { type: 'area', data: points, hoverIdx: -1, animT: 1,
        _ctx: r.ctx, _w: r.w, _h: r.h, _canvas: r.canvas };
    }
    const s = this._state[canvasId];
    if (!s || points.length < 2) return;
    const { ctx, w, h } = this._clear(s);
    const redraw = () => this.drawAreaChart(canvasId, points, { format, axis }, true);

    const last = points.length - 1;
    const vals = points.map(p => p.value);
    const min = Math.min(...vals), max = Math.max(...vals);
    const span = (max - min) || Math.abs(max) * 0.02 || 1;
    const lo = Math.max(min >= 0 ? 0 : -Infinity, min - span * 0.12);
    const range = max + span * 0.12 - lo;
    const pad = { top: 16, right: 20, bottom: 32, left: 72 };
    const cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;
    const base = pad.top + ch;
    const toX = i => pad.left + (i / last) * cw;
    const toY = v => base - ((v - lo) / range) * ch;
    const color = this._lineColor();

    /* grid + scale */
    ctx.font = '11px "Inter", sans-serif';
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    ctx.strokeStyle = this._gridColor(); ctx.lineWidth = 1;
    ctx.fillStyle = this._textColor();
    for (let g = 0; g <= 4; g++) {
      const v = lo + (g / 4) * range, y = toY(v);
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(pad.left + cw, y); ctx.stroke();
      ctx.fillText(axis(v), pad.left - 8, y);
    }

    ctx.save();
    if (s.animT < 1) { ctx.beginPath(); ctx.rect(0, 0, pad.left + cw * s.animT, h); ctx.clip(); }
    const trace = () => points.forEach((p, i) => ctx[i ? 'lineTo' : 'moveTo'](toX(i), toY(p.value)));
    const grad = ctx.createLinearGradient(0, pad.top, 0, base);
    grad.addColorStop(0, this._mono(0.13));
    grad.addColorStop(1, this._mono(0));
    ctx.beginPath(); trace();
    ctx.lineTo(toX(last), base); ctx.lineTo(toX(0), base); ctx.closePath();
    ctx.fillStyle = grad; ctx.fill();
    ctx.beginPath(); trace();
    ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.stroke();
    ctx.restore();

    /* time axis */
    ctx.font = '11px "Inter", sans-serif';
    ctx.fillStyle = this._textColor();
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'center';
    const n = Math.max(2, Math.min(7, Math.floor(cw / 90)));
    let prev = '';
    for (let k = 0; k < n; k++) {
      const i = Math.round(((k + 0.5) / n) * last);
      if (points[i].tick !== prev) ctx.fillText(points[i].tick, toX(i), h - 8);
      prev = points[i].tick;
    }

    const hi = s.animT < 1 ? -1 : s.hoverIdx;
    const dot = (x, y, r) => {
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fillStyle = color; ctx.fill();
      ctx.strokeStyle = this._surface(); ctx.lineWidth = 2; ctx.stroke();
    };
    if (hi < 0 && s.animT >= 1) dot(toX(last), toY(vals[last]), 4);
    if (hi >= 0) {
      const p = points[hi], x = toX(hi);
      ctx.strokeStyle = this._mono(0.25); ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(x, pad.top); ctx.lineTo(x, base); ctx.stroke();
      ctx.setLineDash([]);
      dot(x, toY(p.value), 5);
      const rows = p.parts?.length > 1 ? p.parts : [];
      ctx.font = 'bold 13px "Inter", sans-serif';
      const bw = Math.max(ctx.measureText(format(p.value)).width + 24,
        ...rows.map(r => ctx.measureText(format(r.value)).width + 76), 110);
      const bh = 48 + rows.length * 18;
      let bx = x + 14;
      if (bx + bw > w - 4) bx = x - bw - 14;
      bx = Math.max(4, bx);
      const by = 6;
      ctx.fillStyle = this._tooltipBg(); ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = this._tooltipBorder(); ctx.strokeRect(bx, by, bw, bh);
      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.font = '11px "Inter", sans-serif'; ctx.fillStyle = this._textLight();
      ctx.fillText(p.label, bx + 12, by + 14);
      ctx.font = 'bold 13px "Inter", sans-serif'; ctx.fillStyle = this._textStrong();
      ctx.fillText(format(p.value), bx + 12, by + 32);
      ctx.font = '11px "Inter", sans-serif';
      rows.forEach((r, i) => {
        const y = by + 53 + i * 18;
        ctx.textAlign = 'left';
        ctx.fillStyle = r.color; ctx.fillRect(bx + 12, y - 4, 8, 8);
        ctx.fillStyle = this._textLight(); ctx.fillText(r.name, bx + 26, y);
        ctx.textAlign = 'right'; ctx.fillStyle = this._textStrong(); ctx.fillText(format(r.value), bx + bw - 12, y);
      });
    }

    if (_redraw) return;
    if (!quiet && !this._reducedMotion() && !document.hidden) {
      s.animT = 0;
      const t0 = performance.now();
      const tick = now => {
        if (this._state[canvasId] !== s) return;   /* superseded by a newer draw */
        const t = Math.max(0, Math.min((now - t0) / 700, 1));
        s.animT = t >= 1 ? 1 : 1 - Math.pow(1 - t, 3);
        redraw();
        if (t < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
    const canvas = s._canvas;
    canvas.style.cursor = 'crosshair';
    canvas.onmousemove = e => {
      const i = Math.round(((e.clientX - canvas.getBoundingClientRect().left - pad.left) / cw) * last);
      const idx = Math.max(0, Math.min(i, last));
      if (s.hoverIdx !== idx) { s.hoverIdx = idx; redraw(); }
    };
    canvas.onmouseleave = () => { if (s.hoverIdx !== -1) { s.hoverIdx = -1; redraw(); } };
  },

  /* ── PRICE CHART ─────────────────────────────────────────────
     A live price as a line or candles, with the current price marked.
     bars: [{ o, h, l, c, label, tick }]. Call it again with fresh bars as
     prices move: it redraws in place and keeps the crosshair where it is. */
  drawPriceChart(canvasId, bars, { candles = false, format = v => this._fmt(v), axis = format } = {}) {
    const canvas = document.getElementById(canvasId);
    let s = this._state[canvasId];
    if (!canvas || bars.length < 2) return;
    if (s?.type !== 'price' || s._w !== canvas.offsetWidth || s._h !== canvas.offsetHeight) {
      const r = this._setup(canvasId);
      if (!r) return;
      s = this._state[canvasId] = { type: 'price', hoverIdx: -1, _ctx: r.ctx, _w: r.w, _h: r.h, _canvas: r.canvas };
    }
    s.data = bars;
    s.draw = () => this._paintPrice(s, candles, format, axis);
    s.draw();
    canvas.style.cursor = 'crosshair';
    canvas.onmousemove = e => {
      const x = e.clientX - canvas.getBoundingClientRect().left;
      const i = Math.max(0, Math.min(s.data.length - 1, Math.floor((x / (s._w - s.right)) * s.data.length)));
      if (s.hoverIdx !== i) { s.hoverIdx = i; s.draw(); }
    };
    canvas.onmouseleave = () => { s.hoverIdx = -1; s.draw(); };
  },
  _paintPrice(s, candles, format, axis) {
    const { ctx, w, h } = this._clear(s);
    const bars = s.data, n = bars.length;
    const top = 12, bottom = 30, ch = h - top - bottom, base = top + ch;
    const min = Math.min(...bars.map(b => candles ? b.l : b.c)), max = Math.max(...bars.map(b => candles ? b.h : b.c));
    const span = (max - min) || max * 0.01 || 1;
    const lo = Math.max(0, min - span * 0.08), range = max + span * 0.08 - lo;
    const toY = v => base - ((v - lo) / range) * ch;

    /* scale on the right, beside the current price */
    ctx.font = '11px "Inter", sans-serif';
    const ticks = [0, 1, 2, 3, 4].map(g => lo + (g / 4) * range);
    const now = bars[n - 1].c;
    const right = s.right = Math.ceil(Math.max(...[...ticks, now].map(v => ctx.measureText(axis(v)).width))) + 20;
    const cw = w - right, slot = cw / n;
    const toX = i => (i + 0.5) * slot;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.strokeStyle = this._gridColor(); ctx.lineWidth = 1;
    const nowY = toY(now);
    ticks.forEach(v => {
      const y = toY(v);
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(cw, y); ctx.stroke();
      ctx.fillStyle = this._textColor();
      if (Math.abs(y - nowY) > 16) ctx.fillText(axis(v), cw + 10, y);
    });
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
    const labels = Math.max(2, Math.min(8, Math.floor(cw / 80)));
    let prev = '';
    for (let k = 0; k < labels; k++) {
      const i = Math.floor(((k + 0.5) / labels) * n);
      if (bars[i].tick !== prev) ctx.fillText(bars[i].tick, toX(i), h - 8);
      prev = bars[i].tick;
    }

    if (candles) {
      const body = Math.max(1, Math.min(14, slot * 0.64));
      bars.forEach((b, i) => {
        const x = toX(i), yo = toY(b.o), yc = toY(b.c);
        ctx.fillStyle = ctx.strokeStyle = b.c >= b.o ? this._income() : this._expense();
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, toY(b.h)); ctx.lineTo(x, toY(b.l)); ctx.stroke();
        ctx.fillRect(x - body / 2, Math.min(yo, yc), body, Math.max(1, Math.abs(yc - yo)));
      });
    } else {
      const trace = () => bars.forEach((b, i) => ctx[i ? 'lineTo' : 'moveTo'](toX(i), toY(b.c)));
      const grad = ctx.createLinearGradient(0, top, 0, base);
      grad.addColorStop(0, this._mono(0.13)); grad.addColorStop(1, this._mono(0));
      ctx.beginPath(); trace();
      ctx.lineTo(toX(n - 1), base); ctx.lineTo(toX(0), base); ctx.closePath();
      ctx.fillStyle = grad; ctx.fill();
      ctx.beginPath(); trace();
      ctx.strokeStyle = this._lineColor(); ctx.lineWidth = 2; ctx.lineJoin = 'round'; ctx.stroke();
    }

    /* current price */
    ctx.strokeStyle = this._mono(0.4); ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(0, nowY); ctx.lineTo(cw, nowY); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = this._lineColor(); ctx.fillRect(cw + 2, nowY - 10, right - 2, 20);
    ctx.fillStyle = this._surface(); ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = 'bold 11px "Inter", sans-serif'; ctx.fillText(axis(now), cw + 9, nowY);

    if (s.hoverIdx < 0 || s.hoverIdx >= n) return;
    const b = bars[s.hoverIdx], x = toX(s.hoverIdx);
    ctx.strokeStyle = this._mono(0.25); ctx.setLineDash([4, 4]);
    ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, base); ctx.stroke(); ctx.setLineDash([]);
    if (!candles) {
      ctx.beginPath(); ctx.arc(x, toY(b.c), 5, 0, Math.PI * 2);
      ctx.fillStyle = this._lineColor(); ctx.fill();
      ctx.strokeStyle = this._surface(); ctx.lineWidth = 2; ctx.stroke();
    }
    const rows = candles ? [['Open', b.o], ['High', b.h], ['Low', b.l], ['Close', b.c]] : [['Price', b.c]];
    ctx.font = 'bold 11px "Inter", sans-serif';
    const bw = Math.max(ctx.measureText(b.label).width + 24, ...rows.map(([, v]) => ctx.measureText(format(v)).width + 72));
    const bh = 30 + rows.length * 18, by = 6;
    let bx = x + 14;
    if (bx + bw > cw) bx = Math.max(4, x - bw - 14);
    ctx.fillStyle = this._tooltipBg(); ctx.fillRect(bx, by, bw, bh);
    ctx.strokeStyle = this._tooltipBorder(); ctx.lineWidth = 1; ctx.strokeRect(bx, by, bw, bh);
    ctx.font = '11px "Inter", sans-serif'; ctx.fillStyle = this._textLight();
    ctx.fillText(b.label, bx + 12, by + 14);
    rows.forEach(([k, v], i) => {
      const y = by + 34 + i * 18;
      ctx.textAlign = 'left'; ctx.font = '11px "Inter", sans-serif'; ctx.fillStyle = this._textLight(); ctx.fillText(k, bx + 12, y);
      ctx.textAlign = 'right'; ctx.font = 'bold 11px "Inter", sans-serif'; ctx.fillStyle = this._textStrong(); ctx.fillText(format(v), bx + bw - 12, y);
    });
  },

  /* ── DONUT CHART ─────────────────────────────────────────── */
  drawDonutChart(canvasId, slices, _redraw, centerLabel) {
    if (!_redraw) {
      const r = this._setup(canvasId);
      if (!r) return;
      this._state[canvasId] = { type: 'donut', data: slices, hoverIdx: -1,
        centerLabel: centerLabel || 'Total spent',
        _ctx: r.ctx, _w: r.w, _h: r.h, _canvas: r.canvas };
    }
    const s = this._state[canvasId];
    if (!s || !s._ctx) return;
    const { ctx, w, h } = _redraw ? this._clear(s) : { ctx: s._ctx, w: s._w, h: s._h };
    if (!_redraw) ctx.clearRect(0, 0, w, h);

    if (!slices.length) return;

    const cx = w / 2, cy = h / 2;
    const outerR = Math.min(w, h) / 2 - 10;
    const innerR = outerR * 0.60;
    const total  = slices.reduce((acc, sl) => acc + sl.value, 0);

    let angle = -Math.PI / 2;
    const segAngles = [];

    slices.forEach((sl, i) => {
      const sweep   = (sl.value / total) * Math.PI * 2;
      const hovered = s.hoverIdx === i;
      const r2      = hovered ? outerR + 7 : outerR;

      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, r2, angle, angle + sweep);
      ctx.closePath();
      ctx.fillStyle = sl.color || this.COLORS[i % this.COLORS.length];
      ctx.fill();
      ctx.strokeStyle = this._surface(); ctx.lineWidth = 2; ctx.stroke();

      segAngles.push({ start: angle, end: angle + sweep });
      angle += sweep;
    });

    /* Hole */
    ctx.beginPath(); ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.fillStyle = this._surface(); ctx.fill();

    /* Center label */
    ctx.textAlign = 'center';
    if (s.hoverIdx >= 0 && s.hoverIdx < slices.length) {
      const sl  = slices[s.hoverIdx];
      const pct = Math.round((sl.value / total) * 100);
      ctx.fillStyle = this._textStrong();
      ctx.font = 'bold 15px "Inter", sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.fillText(this._fmtFull(sl.value), cx, cy + 2);
      ctx.fillStyle = this._textLight();
      ctx.font = '11px "Inter", sans-serif';
      ctx.textBaseline = 'top';
      /* keep long names inside the hole */
      let name = sl.label;
      while (name.length > 1 && ctx.measureText(`${pct}% · ${name}`).width > innerR * 1.7) name = name.slice(0, -1);
      ctx.fillText(`${pct}% · ${name}${name === sl.label ? '' : '…'}`, cx, cy + 6);
    } else {
      ctx.fillStyle = this._textColor();
      ctx.font = '11px "Inter", sans-serif';
      ctx.textBaseline = 'bottom';
      ctx.fillText(s.centerLabel || 'Total spent', cx, cy + 1);
      ctx.fillStyle = this._textStrong();
      ctx.font = 'bold 16px "Inter", sans-serif';
      ctx.textBaseline = 'top';
      /* exact under 1k (the list beside it shows cents — "$15" next to
         "$14.75" looked like a different number); compact above that */
      ctx.fillText(Math.abs(total) < 1000 ? this._fmtFull(total) : this._fmt(total), cx, cy + 5);
    }

    if (!_redraw) {
      const canvas = s._canvas;
      canvas.style.cursor = 'pointer';
      canvas.onmousemove = (e) => {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left - cx;
        const my = e.clientY - rect.top  - cy;
        const dist = Math.sqrt(mx * mx + my * my);
        if (dist < innerR || dist > outerR + 12) {
          if (s.hoverIdx !== -1) { s.hoverIdx = -1; this.drawDonutChart(canvasId, slices, true); }
          return;
        }
        /* Normalize to [-PI/2, 3*PI/2] to match segment angle range */
        let a = Math.atan2(my, mx);
        if (a < -Math.PI / 2) a += Math.PI * 2;
        let found = -1;
        segAngles.forEach(({ start, end }, i) => { if (a >= start && a < end) found = i; });
        if (s.hoverIdx !== found) { s.hoverIdx = found; this.drawDonutChart(canvasId, slices, true); }
      };
      canvas.onmouseleave = () => {
        if (s.hoverIdx !== -1) { s.hoverIdx = -1; this.drawDonutChart(canvasId, slices, true); }
      };
    }
  },

  /* ── BAR CHART ───────────────────────────────────────────── */
  /* One bar per label ([{ label, value }]), with a round-number money axis. */
  drawColumnChart(canvasId, bars) {
    const r = this._setup(canvasId);
    if (!r) return;
    const { ctx, w, h, canvas } = r;
    const max  = Math.max(...bars.map(b => b.value), 1);
    const mag  = 10 ** Math.floor(Math.log10(max / 4));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s * 4 >= max);
    const top  = step * Math.ceil(max / step);
    const pad  = { top: 12, right: 8, bottom: 26, left: 56 };
    const cw = w - pad.left - pad.right, ch = h - pad.top - pad.bottom;
    const slot = cw / bars.length, barW = Math.min(44, slot * 0.6);
    const yOf = v => pad.top + ch - (v / top) * ch;

    const paint = hover => {
      ctx.clearRect(0, 0, w, h);
      ctx.font = '11px "Inter", sans-serif';
      ctx.lineWidth = 1;
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      for (let v = 0; v <= top + step / 2; v += step) {
        ctx.strokeStyle = this._gridColor();
        ctx.beginPath(); ctx.moveTo(pad.left, yOf(v)); ctx.lineTo(w - pad.right, yOf(v)); ctx.stroke();
        ctx.fillStyle = this._textColor();
        ctx.fillText(this._fmt(v), pad.left - 8, yOf(v));
      }
      ctx.textAlign = 'center'; ctx.textBaseline = 'top';
      bars.forEach((b, i) => {
        const x = pad.left + slot * i + slot / 2, y = yOf(b.value);
        if (b.value > 0) {
          ctx.beginPath(); ctx.roundRect(x - barW / 2, y, barW, pad.top + ch - y, [4, 4, 0, 0]);
          ctx.globalAlpha = hover === i ? 0.35 : 0.18;
          ctx.fillStyle = ctx.strokeStyle = this._textStrong();
          ctx.fill();
          ctx.globalAlpha = 1; ctx.lineWidth = 2;
          ctx.stroke();
          ctx.lineWidth = 1;
        }
        ctx.fillStyle = hover === i ? this._textStrong() : this._textColor();
        ctx.fillText(b.label, x, pad.top + ch + 9);
      });
      if (hover < 0) return;
      const text = this._fmtFull(bars[hover].value);
      ctx.font = 'bold 12px "Inter", sans-serif';
      const bw = ctx.measureText(text).width + 20;
      const bx = Math.max(pad.left, Math.min(w - bw - 2, pad.left + slot * (hover + 0.5) - bw / 2));
      const by = Math.max(2, yOf(bars[hover].value) - 34);
      ctx.fillStyle = this._tooltipBg(); ctx.strokeStyle = this._tooltipBorder();
      ctx.beginPath(); ctx.roundRect(bx, by, bw, 26, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = this._textStrong(); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(text, bx + bw / 2, by + 13);
    };

    let hovered = -1;
    canvas.onmousemove = e => {
      const i = Math.floor((e.clientX - canvas.getBoundingClientRect().left - pad.left) / slot);
      const next = i >= 0 && i < bars.length ? i : -1;
      if (next !== hovered) paint(hovered = next);
    };
    canvas.onmouseleave = () => { if (hovered !== -1) paint(hovered = -1); };
    paint(-1);
  },

  drawBarChart(canvasId, months, _redraw) {
    if (!_redraw) {
      const r = this._setup(canvasId);
      if (!r) return;
      this._state[canvasId] = { type: 'bar', data: months, hoverIdx: -1,
        _ctx: r.ctx, _w: r.w, _h: r.h, _canvas: r.canvas };
    }
    const s = this._state[canvasId];
    if (!s || !s._ctx) return;
    const { ctx, w, h } = _redraw ? this._clear(s) : { ctx: s._ctx, w: s._w, h: s._h };
    if (!_redraw) ctx.clearRect(0, 0, w, h);

    const maxVal    = Math.max(...months.flatMap(m => [m.income, m.expense]), 1);
    const barTicks  = this._fmtTicks([0, 1, 2, 3, 4].map(g => maxVal * (1 - g / 4)));
    const pad = { top: 24, right: 16, bottom: 44, left: this._axisWidth(ctx, barTicks) };
    const cw  = w - pad.left - pad.right;
    const ch  = h - pad.top  - pad.bottom;

    const barGroupW = cw / months.length;
    const gap       = Math.max(6, barGroupW * 0.12);
    const barW      = Math.max(4, (barGroupW - gap * 3) / 2);

    /* Grid */
    for (let g = 0; g <= 4; g++) {
      const y = pad.top + (g / 4) * ch;
      ctx.strokeStyle = this._gridColor(); ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(pad.left, y); ctx.lineTo(pad.left + cw, y); ctx.stroke();
      ctx.fillStyle = this._textColor();
      ctx.font = '11px "Inter", sans-serif';
      ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
      ctx.fillText(barTicks[g], pad.left - 8, y);
    }

    /* Store hit areas relative to w so hover detection stays consistent */
    const hitAreas = [];

    months.forEach((m, i) => {
      const groupX = pad.left + i * barGroupW + gap;
      const isCur  = !!m.highlight;
      const isHov  = s.hoverIdx === i;

      const ih = m.income  > 0 ? Math.max(3, (m.income  / maxVal) * ch) : 0;
      const eh = m.expense > 0 ? Math.max(3, (m.expense / maxVal) * ch) : 0;

      /* Income bar */
      ctx.fillStyle = isHov ? '#2ee8a5' : (isCur ? '#00d18f' : 'rgba(0,209,143,0.5)');
      if (ih > 0) {
        ctx.beginPath();
        ctx.roundRect(groupX, pad.top + ch - ih, barW, ih, [3, 3, 0, 0]);
        ctx.fill();
      }

      /* Expense bar */
      ctx.fillStyle = isHov ? '#ff7d95' : (isCur ? '#ff5c7a' : 'rgba(255,92,122,0.5)');
      if (eh > 0) {
        ctx.beginPath();
        ctx.roundRect(groupX + barW + gap, pad.top + ch - eh, barW, eh, [3, 3, 0, 0]);
        ctx.fill();
      }

      /* Month label — skip every other on narrow canvases */
      const barLabelStep = Math.max(1, Math.ceil(months.length / Math.max(2, Math.floor(cw / 28))));
      if (i % barLabelStep === 0) {
        ctx.fillStyle    = isCur ? this._textStrong() : this._textColor();
        ctx.font         = isCur ? 'bold 11px "Inter", sans-serif' : '11px "Inter", sans-serif';
        ctx.textAlign    = 'center'; ctx.textBaseline = 'top';
        ctx.fillText(m.label, groupX + barW + gap / 2, pad.top + ch + 10);
      }

      hitAreas.push({ x: groupX - gap / 2, width: barGroupW });

      /* Tooltip */
      if (isHov) {
        const net   = m.income - m.expense;
        const lines = [
          { text: m.label,                                                       color: this._textLight(), bold: false },
          { text: `In   ${this._fmtFull(m.income)}`,                             color: '#00d18f',         bold: true  },
          { text: `Out  ${this._fmtFull(m.expense)}`,                            color: '#ff5c7a',         bold: true  },
          { text: `Net  ${net >= 0 ? '+' : ''}${this._fmtFull(net)}`,            color: net >= 0 ? '#00d18f' : '#ff5c7a', bold: true },
        ];

        ctx.font = '12px "Inter", sans-serif';
        const maxTW = Math.max(...lines.map(l => ctx.measureText(l.text).width));
        const bw = maxTW + 24;
        const bh = lines.length * 18 + 14;

        let bx = groupX + barW - bw / 2;
        let by = pad.top + ch - Math.max(ih, eh, 1) - bh - 10;
        if (bx < pad.left)     bx = pad.left;
        if (bx + bw > w - 4)  bx = w - bw - 4;
        if (by < pad.top + 2) by = pad.top + 2;

        ctx.fillStyle = this._tooltipBg();
        ctx.beginPath(); ctx.roundRect(bx, by, bw, bh, 7); ctx.fill();
        ctx.strokeStyle = this._tooltipBorder(); ctx.lineWidth = 1; ctx.stroke();

        lines.forEach((l, li) => {
          ctx.fillStyle = l.color;
          ctx.font = l.bold ? 'bold 12px "Inter", sans-serif' : '11px "Inter", sans-serif';
          ctx.textAlign = 'left'; ctx.textBaseline = 'top';
          ctx.fillText(l.text, bx + 12, by + 8 + li * 18);
        });
      }
    });

    /* Legend — laid out right-to-left from measured widths so no label is
       clipped at the canvas edge */
    ctx.textBaseline = 'bottom'; ctx.font = '11px "Inter", sans-serif'; ctx.textAlign = 'left';
    let lx = w - 4;
    [['Expenses', 'rgba(255,92,122,0.75)'], ['Income', 'rgba(0,209,143,0.75)']].forEach(([label, color]) => {
      lx -= ctx.measureText(label).width;
      ctx.fillStyle = this._textColor();
      ctx.fillText(label, lx, h - 10);
      lx -= 11;
      ctx.fillStyle = color;
      ctx.fillRect(lx, h - 10 - 8, 8, 8);
      lx -= 12;
    });

    if (!_redraw) {
      const canvas = s._canvas;
      canvas.onmousemove = (e) => {
        const rect = canvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        let found = -1;
        hitAreas.forEach((a, i) => { if (mx >= a.x && mx < a.x + a.width) found = i; });
        if (s.hoverIdx !== found) { s.hoverIdx = found; this.drawBarChart(canvasId, months, true); }
      };
      canvas.onmouseleave = () => {
        if (s.hoverIdx !== -1) { s.hoverIdx = -1; this.drawBarChart(canvasId, months, true); }
      };
    }
  },
};
