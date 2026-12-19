/* ============================================================
   spending.js — Cash Flow page
   One income-vs-spending line chart, and one category panel (small donut +
   list) that switches between spending and income.
   Pages through Week / Month / Year / All-time ranges via PeriodEngine.
   ============================================================ */

const RANGE_KEY = 'pf_spend_range';
const VIEW_KEY  = 'pf_flow_view';

let period = { mode: 'month', offset: 0 };   /* mode ∈ week|month|year|all */
let mode   = 'expense';                       /* category panel: 'expense' | 'income' */
let view   = 'total';                         /* chart: 'total' (running) | 'each' (per day/month) */
let showAllCats = false;
let _data = null;                             /* latest { allTx, rangeTx, from, to } */
let _loadSeq = 0, _catSeq = 0;                /* drop async renders a newer one replaced */

/* Category hues, in a fixed order checked for colour-blind separation between
   neighbours. Past these, categories share one neutral slice. */
const CAT_COLORS = {
  dark:  ['#338ced', '#e76624', '#00a888', '#d28e05', '#e24d8b', '#0aac23', '#9887ef'],
  light: ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2'],
};

try {
  const saved = localStorage.getItem(RANGE_KEY);
  if (saved && PeriodEngine.MODES.includes(saved)) period.mode = saved;
  if (localStorage.getItem(VIEW_KEY) === 'each') view = 'each';
} catch (_) {}

function setText(id, text) { const el = document.getElementById(id); if (el) el.textContent = text; }

/* Wipe a canvas and drop its chart state so a stale chart from a previous
   period never shows through the empty overlay. */
function clearCanvas(id) {
  const cv = document.getElementById(id);
  if (cv) { const ctx = cv.getContext('2d'); ctx && ctx.clearRect(0, 0, cv.width, cv.height); }
  if (typeof Charts !== 'undefined' && Charts._state) delete Charts._state[id];
}

function syncRangeControls(rangeLabel) {
  document.querySelectorAll('#rangeToggle .seg-btn').forEach(b => {
    const on = b.dataset.range === period.mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  setText('periodLabel', rangeLabel);
  const prev = document.getElementById('periodPrev');
  const next = document.getElementById('periodNext');
  if (prev) prev.disabled = !PeriodEngine.canPrev(period.mode, period.offset);
  if (next) next.disabled = !PeriodEngine.canNext(period.mode, period.offset);
}

function setPressed(groupId, attr, value) {
  document.querySelectorAll(`#${groupId} .seg-btn`).forEach(b => {
    const on = b.dataset[attr] === value;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
}

function hideSkeletons() {
  ['spendCatSkeleton', 'flowSkeleton'].forEach(id => document.getElementById(id)?.setAttribute('hidden', ''));
}

/* Headline figures above the chart; they double as its legend. */
function renderStats() {
  const { rangeTx, from, to } = _data;
  const { income, expense } = SummaryEngine.getTotals(rangeTx);
  const net = income - expense;
  setText('spendIncome', formatCurrency(income));
  setText('spendTotal',  formatCurrency(expense));
  setText('spendNet',    (net > 0 ? '+' : '') + formatCurrency(net));
  const netEl = document.getElementById('spendNet');
  if (netEl) netEl.style.color = net >= 0 ? 'var(--color-income)' : 'var(--color-expense)';

  const today = PeriodEngine._ymd(new Date());
  const end   = to < today ? to : today;
  const days  = Math.max(1, Math.round((new Date(end + 'T00:00:00') - new Date(from + 'T00:00:00')) / 86400000) + 1);
  const count = rangeTx.filter(t => t.type === 'income').length;
  setText('spendIncomeSub', `${count} payment${count === 1 ? '' : 's'}`);
  setText('spendTotalSub',  `${formatCurrency(expense / days)} a day`);
  setText('spendNetSub',
    net < 0      ? 'Spent more than earned'
    : income > 0 ? `Kept ${Math.round((net / income) * 100)}% of income`
    : '—');
}

function renderFlow() {
  const series = cumulative => PeriodEngine.flowSeries(period.mode, period.offset, _data.allTx, cumulative);
  const each = series(false);
  setText('viewEach', each.unit === 'month' ? 'By month' : 'By day');
  setPressed('viewToggle', 'view', view);

  const { income, expense } = SummaryEngine.getTotals(_data.rangeTx);
  const empty = document.getElementById('flowEmpty');
  if (!income && !expense) {
    clearCanvas('flowCanvas');
    empty?.removeAttribute('hidden');
    return;
  }
  empty?.setAttribute('hidden', '');
  document.getElementById('flowCanvas')?.setAttribute('aria-label',
    `Income ${formatCurrency(income)} and spending ${formatCurrency(expense)}, ${document.getElementById('periodLabel')?.textContent || ''}`);
  const total = view === 'total';
  Charts.drawFlowChart('flowCanvas', total ? series(true) : each, { shade: total });
}

/* Category panel: the top categories get a hue and a row, the rest fold into
   one neutral slice behind a "show more" button. */
async function renderCategories() {
  const seq = ++_catSeq;
  const { rangeTx, from, to } = _data;
  const kind = mode, isIncome = kind === 'income';
  setPressed('modeToggle', 'mode', mode);

  const byCategory = SummaryEngine.getByCategory(rangeTx, kind);
  const cats = await Promise.all(byCategory.map(b => CategoryStore.getById(b.categoryId)));
  if (seq !== _catSeq) return;

  const list = document.getElementById('spendingBreakdown');
  const body = document.getElementById('catBody');
  body.classList.toggle('cf-cats--empty', !byCategory.length);
  body.classList.toggle('cf-cats--few', byCategory.length > 0 && byCategory.length <= 4);   /* one column */
  if (!byCategory.length) {
    clearCanvas('categoryCanvas');
    list.innerHTML = `<div class="empty-state">No ${isIncome ? 'income' : 'spending'} this period.</div>`;
    return;
  }

  const hues  = CAT_COLORS[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'];
  const gray  = Charts._textColor();
  const total = byCategory.reduce((sum, b) => sum + b.total, 0);
  const rows  = byCategory.map((b, i) => ({
    id: b.categoryId, cat: cats[i], value: b.total,
    label: cats[i]?.name || 'Uncategorized',
    color: hues[i] || gray,
  }));
  const top = rows.slice(0, hues.length), rest = rows.slice(hues.length);
  const restTotal = rest.reduce((sum, r) => sum + r.value, 0);
  Charts.drawDonutChart('categoryCanvas',
    rest.length ? [...top, { label: `${rest.length} more`, value: restTotal, color: gray }] : top,
    false, isIncome ? 'Earned' : 'Spent');

  /* each row opens Transactions filtered to that category, type and period */
  list.innerHTML = (showAllCats ? rows : top).map(r => {
    const pct = (r.value / total) * 100;
    const q = new URLSearchParams({ type: kind });
    if (r.id) q.set('category', r.id);
    q.set('from', from);
    q.set('to', to);
    return `
      <a class="cf-cat" href="/transactions?${escapeHTML(q.toString())}" title="View these transactions">
        <span class="cf-cat__icon">${categoryIconHTML(r.cat, 18)}</span>
        <span class="cf-cat__name">${escapeHTML(r.label)}</span>
        <span class="cf-cat__pct">${pct < 1 ? '&lt;1' : Math.round(pct)}%</span>
        <span class="cf-cat__amt font-display">${formatCurrency(r.value)}</span>
        <span class="cf-cat__bar"><span style="width:${pct}%;background:${r.color}"></span></span>
      </a>`;
  }).join('') + (rest.length ? `
      <button type="button" class="cf-cat" id="catMore" aria-expanded="${showAllCats}">
        <span class="cf-cat__icon" aria-hidden="true">${showAllCats ? '−' : '+'}</span>
        <span class="cf-cat__name">${showAllCats ? 'Show fewer' : `Show ${rest.length} more`}</span>
        ${showAllCats ? '' : `
        <span class="cf-cat__pct">${Math.round((restTotal / total) * 100)}%</span>
        <span class="cf-cat__amt font-display">${formatCurrency(restTotal)}</span>
        <span class="cf-cat__bar"><span style="width:${(restTotal / total) * 100}%;background:${gray}"></span></span>`}
      </button>` : '');
}

async function renderSpending() {
  const seq = ++_loadSeq;
  const allTx = await TransactionStore.getAll();
  if (seq !== _loadSeq) return;
  const { from, to, label } = PeriodEngine.range(period.mode, period.offset, allTx);
  _data = { allTx, from, to, rangeTx: PeriodEngine.filter(allTx, from, to) };
  syncRangeControls(label);
  hideSkeletons();   /* the data is in — real charts or empty states take over */
  renderStats();
  renderFlow();
  await renderCategories();
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await SupaAuth.requireAuth();
  if (!user) return;

  try {
    await renderSpending();
  } catch (err) {
    console.error('Spending page error:', err);
    showErrorState('spendingBreakdown', "Couldn't load your cash flow. " + (err.message || ''), () => location.reload());
    ['spendTotal', 'spendIncome', 'spendNet'].forEach(id => setText(id, '—'));
    hideSkeletons();
  }

  /* canvases are sized once per draw, so redraw when the width changes (height
     alone changes as a phone's address bar hides) */
  let width = window.innerWidth, timer;
  window.addEventListener('resize', () => {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (!_data) return;
      renderFlow();
      renderCategories().catch(console.error);
    }, 150);
  });

  /* Running total / By day */
  document.querySelectorAll('#viewToggle .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!_data || btn.dataset.view === view) return;
      view = btn.dataset.view;
      try { localStorage.setItem(VIEW_KEY, view); } catch (_) {}
      renderFlow();
    });
  });

  /* Category panel: Spending / Income, and show all */
  document.querySelectorAll('#modeToggle .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!_data || btn.dataset.mode === mode) return;
      mode = btn.dataset.mode;
      showAllCats = false;
      renderCategories().catch(console.error);
    });
  });
  document.getElementById('spendingBreakdown')?.addEventListener('click', async e => {
    if (!e.target.closest('#catMore')) return;
    showAllCats = !showAllCats;
    await renderCategories().catch(console.error);
    document.getElementById('catMore')?.focus({ preventScroll: true });   /* the list was rebuilt */
  });

  /* Range toggle (Week / Month / Year / All) — reset to the current period */
  document.querySelectorAll('#rangeToggle .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      if (btn.dataset.range === period.mode) return;
      period.mode = btn.dataset.range;
      period.offset = 0;
      try { localStorage.setItem(RANGE_KEY, period.mode); } catch (_) {}
      renderSpending().catch(console.error);
    });
  });

  document.getElementById('periodPrev')?.addEventListener('click', async () => {
    if (!PeriodEngine.canPrev(period.mode, period.offset)) return;
    period.offset--;
    await renderSpending();
  });

  document.getElementById('periodNext')?.addEventListener('click', async () => {
    if (!PeriodEngine.canNext(period.mode, period.offset)) return;
    period.offset++;
    await renderSpending();
  });
});
