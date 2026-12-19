/* ============================================================
   crypto.js (page) — the crypto dashboard: portfolio value over time,
   each coin's market + holding, and the wallets behind them.
   Public addresses only; never handles keys/seeds. See
   scripts/data/crypto.js for the security model and storage.
   ============================================================ */

/* Brand hues; the light theme needs darker steps to stay readable on white. */
const COIN_COLORS = {
  dark:  { btc: '#f7931a', sol: '#14f195' },
  light: { btc: '#c96f00', sol: '#0a8f5a' },
};
/* CoinGecko's public API stops at 365 days, so there is no 5Y here. */
const CRYPTO_RANGES = ['24h', '1w', '1m', '1y'];
const RANGE_NOUN = { '24h': '24 hours', '1w': 'week', '1m': 'month', '1y': 'year' };

let _range  = localStorage.getItem('pf_crypto_page_range');
if (!CRYPTO_RANGES.includes(_range)) _range = '1w';
let _unit   = localStorage.getItem('pf_crypto_unit') || 'fiat';   /* 'fiat' | chain id */
if (_unit !== 'fiat' && !CHAINS[_unit]) _unit = 'fiat';
let _snap   = null;      /* what is on screen (last known, then live) */
let _charts = {};        /* price history for _range */
let _loadSeq = 0, _chartSeq = 0;

const $ = id => document.getElementById(id);
const coinColor = chain =>
  COIN_COLORS[document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'][chain] || 'var(--color-text)';
const trimAmount = (n, dec) => n.toFixed(dec).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
const isNum = Number.isFinite;

/* ---- maths ---------------------------------------------------------------- */

function holdings() {
  const h = {};
  (_snap?.items || []).forEach(it => {
    if (isNum(it.amount)) h[it.wallet.chain] = (h[it.wallet.chain] || 0) + it.amount;
  });
  return h;
}
const spark = chain => _charts[chain]?.spark || [];

/* current price: live quote, else implied by a held value, else latest chart point */
function priceOf(chain) {
  const quoted = _snap?.prices?.[chain]?.price;
  if (isNum(quoted)) return quoted;
  const it = _snap?.items.find(x => x.wallet.chain === chain && isNum(x.fiat) && x.amount > 0);
  if (it) return it.fiat / it.amount;
  const s = spark(chain);
  return s.length ? s[s.length - 1] : null;
}

/* a fiat value shown in the chosen unit */
function inUnit(fiat) {
  const unitPrice = _unit === 'fiat' ? 1 : priceOf(_unit);
  return isNum(fiat) && unitPrice ? fiat / unitPrice : null;
}
function fmtUnit(v) {
  if (!isNum(v)) return '—';
  if (_unit === 'fiat') return formatCurrency(v);
  const dec = Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 4 : 6;
  return `${v.toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: dec })} ${CHAINS[_unit].symbol}`;
}

/* shorter labels for the chart's scale: whole amounts are precise enough */
function fmtAxis(v) {
  return _unit === 'fiat'
    ? (Math.abs(v) >= 100 ? formatCurrency(v).replace(/\.\d\d$/, '') : formatCurrency(v))
    : v.toLocaleString('en-US', { maximumSignificantDigits: 4 });
}

/* Portfolio value across the range: today's coins at each past price. Returns
   null until every coin involved has history, rather than drawing a guess. */
function portfolioSeries() {
  const h = holdings();
  const held = Object.keys(h).filter(c => h[c] > 0);
  const needed = _unit === 'fiat' ? held : [...new Set([...held, _unit])];
  if (!held.length || needed.some(c => spark(c).length < 2 || !isNum(priceOf(c)))) return null;

  const n = Math.min(...needed.map(c => spark(c).length));
  const at = (chain, i) => i === n - 1
    ? priceOf(chain)                                   /* end on the live value */
    : spark(chain)[Math.round((i / (n - 1)) * (spark(chain).length - 1))];
  const days = CryptoBalances.RANGES.find(r => r.key === _range).days;
  const now  = Date.now();
  const opt  = _range === '24h' ? { hour: 'numeric', minute: '2-digit' }
    : _range === '1w' ? { weekday: 'short', hour: 'numeric' }
    : _range === '1m' ? { month: 'short', day: 'numeric' }
    : { month: 'short', day: 'numeric', year: 'numeric' };
  const tick = _range === '24h' ? { hour: 'numeric' } : _range === '1w' ? { weekday: 'short' }
    : _range === '1m' ? { month: 'short', day: 'numeric' } : { month: 'short' };

  return Array.from({ length: n }, (_, i) => {
    const when  = new Date(now - days * 86400000 * (1 - i / (n - 1)));
    const unitP = _unit === 'fiat' ? 1 : at(_unit, i);
    const parts = held.map(c => ({ name: CHAINS[c].symbol, color: coinColor(c), value: (h[c] * at(c, i)) / unitP }));
    return {
      label: i === n - 1 ? 'Now' : when.toLocaleString('en-US', opt),
      tick:  when.toLocaleString('en-US', tick),
      value: parts.reduce((s, p) => s + p.value, 0),
      parts,
    };
  });
}

/* ---- pieces --------------------------------------------------------------- */

function deltaHTML(pct, suffix = '') {
  if (!isNum(pct)) return '';
  const up = pct >= 0;
  return `<span class="delta delta--${up ? 'up' : 'down'}">${up ? '▲ +' : '▼ −'}${Math.abs(pct).toFixed(Math.abs(pct) < 10 ? 2 : 1)}%${suffix}</span>`;
}

function sparkSVG(values, color) {
  if (values.length < 2) return '';
  const w = 300, h = 80, min = Math.min(...values), span = (Math.max(...values) - min) || 1;
  const pts = values.map((v, i) =>
    `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 4 - ((v - min) / span) * (h - 8)).toFixed(1)}`).join(' ');
  return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">
    <polygon points="0,${h} ${pts} ${w},${h}" fill="${color}" opacity=".1"/>
    <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

/* ---- render --------------------------------------------------------------- */

function renderHero({ quiet = false } = {}) {
  const series = portfolioSeries();
  const h = holdings();
  const value = c => (h[c] || 0) * (priceOf(c) || 0);
  const held  = Object.keys(h).filter(c => h[c] > 0).sort((a, b) => value(b) - value(a));

  $('cryptoTotal').textContent = fmtUnit(inUnit(_snap.total)) + (_snap.anyMissing ? ' +' : '');

  const first = series?.[0].value, last = series?.[series.length - 1].value;
  const change = $('cryptoHeroChange');
  if (series && first > 0) {
    const diff = last - first;
    const amount = fmtUnit(Math.abs(diff));
    change.innerHTML = `${deltaHTML((diff / first) * 100)}
      <span class="cx-hero__diff">${diff >= 0 ? '+' : '−'}${amount} past ${RANGE_NOUN[_range]}</span>`;
  } else change.innerHTML = '';

  const empty = $('cxChartEmpty');
  if (series) {
    empty.hidden = true;
    $('cxChart').setAttribute('aria-label',
      `Portfolio value over the past ${RANGE_NOUN[_range]}, from ${fmtUnit(first)} to ${fmtUnit(last)}`);
    Charts.drawAreaChart('cxChart', series, { format: fmtUnit, axis: fmtAxis, quiet });
  } else {
    Charts.clear('cxChart');
    empty.hidden = false;
    empty.textContent = !_snap.wallets.length ? 'Your portfolio chart appears here once you add a wallet.'
      : !held.length ? (_snap.anyMissing ? "Couldn't reach your wallets. Try refreshing." : 'These wallets are empty.')
      : _chartsPending ? 'Loading price history…'
      : 'Price history is unavailable right now. Try again in a minute.';
  }

  const total = held.reduce((s, c) => s + value(c), 0);
  $('cryptoAlloc').innerHTML = total ? held.map(c =>
    `<span style="width:${(value(c) / total) * 100}%;background:${coinColor(c)}"></span>`).join('') : '';

  /* at-a-glance facts for the range */
  const vals = series?.map(p => p.value);
  const best = held.filter(c => isNum(rangeChange(c))).sort((a, b) => rangeChange(b) - rangeChange(a))[0];
  const facts = [
    ['High', vals ? fmtUnit(Math.max(...vals)) : '—'],
    ['Low',  vals ? fmtUnit(Math.min(...vals)) : '—'],
    ['Best performer', best ? `${CHAINS[best].label} ${deltaHTML(rangeChange(best))}` : '—'],
    ['Holding', held.length ? `${held.length} coin${held.length === 1 ? '' : 's'} in ${_snap.wallets.length} wallet${_snap.wallets.length === 1 ? '' : 's'}` : '—'],
  ];
  $('cxFacts').innerHTML = facts.map(([k, v]) =>
    `<div class="cx-fact"><div class="cx-fact__k">${k}</div><div class="cx-fact__v">${v}</div></div>`).join('');
}

/* % price change over the chosen range */
function rangeChange(chain) {
  const s = spark(chain), now = priceOf(chain);
  if (s.length > 1 && isNum(now) && s[0] > 0) return ((now - s[0]) / s[0]) * 100;
  return _range === '24h' ? (_snap?.prices?.[chain]?.change24h ?? null) : null;
}

function renderCoins() {
  const h = holdings();
  const total = _snap?.total || 0;
  $('cxCoins').innerHTML = Object.keys(CHAINS).map(c => {
    const chain = CHAINS[c], price = priceOf(c), amount = h[c] || 0, s = spark(c);
    const all   = isNum(price) ? [...s, price] : s;
    const value = isNum(price) ? amount * price : null;
    const stat  = (k, v) => `<div><dt>${k}</dt><dd>${v}</dd></div>`;
    return `
      <article class="cx-coin" style="--coin:${coinColor(c)}">
        <header class="cx-coin__head">
          <span class="cx-badge">${chain.symbol}</span>
          <div class="cx-coin__name"><h3>${chain.label}</h3><span>${amount > 0 ? `${trimAmount(amount, chain.decimals)} ${chain.symbol}` : 'Not held'}</span></div>
          <div class="cx-coin__price"><b>${isNum(price) ? formatCurrency(price) : '—'}</b>${deltaHTML(rangeChange(c))}</div>
        </header>
        <div class="cx-coin__chart">${sparkSVG(s, coinColor(c))}</div>
        <dl class="cx-coin__stats">
          ${stat('High', all.length ? formatCurrency(Math.max(_charts[c]?.high || 0, ...all)) : '—')}
          ${stat('Low',  all.length ? formatCurrency(Math.min(_charts[c]?.low || Infinity, ...all)) : '—')}
          ${stat('Your value', amount > 0 ? fmtUnit(inUnit(value)) : '—')}
          ${stat('Share', amount > 0 && total && isNum(value) ? `${((value / total) * 100).toFixed(1)}%` : '—')}
        </dl>
      </article>`;
  }).join('');
}

const shortAddr = a => a.length > 16 ? `${a.slice(0, 6)}…${a.slice(-5)}` : a;

function renderWallets() {
  const list = $('cryptoList');
  const items = [...(_snap?.items || [])].sort((a, b) => (b.fiat || 0) - (a.fiat || 0));
  $('cryptoWalletCount').textContent = items.length || '';
  if (!items.length) {
    list.innerHTML = `
      <div class="cx-empty"><b>No wallets yet</b>
        <span>Add a Bitcoin or Solana public address to see its live balance.</span></div>`;
    return;
  }
  list.innerHTML = items.map(it => {
    const w = it.wallet, chain = CHAINS[w.chain] || { symbol: '?', label: w.chain, decimals: 8 };
    const share = _snap.total && isNum(it.fiat) ? (it.fiat / _snap.total) * 100 : 0;
    const addrs = w.addresses || [];
    const where = addrs.length
      ? `<button type="button" class="cx-addr" data-copy="${escapeHTML(addrs[0])}" title="Copy address">${escapeHTML(shortAddr(addrs[0]))}</button>${addrs.length > 1 ? ` +${addrs.length - 1}` : ''}`
      : chain.label;
    return `
      <div class="cx-wallet" style="--coin:${coinColor(w.chain)}" data-id="${escapeHTML(w.id)}">
        <span class="cx-badge">${chain.symbol}</span>
        <div class="cx-wallet__id"><div class="cx-wallet__name">${escapeHTML(w.label)}</div><div class="cx-wallet__sub">${where}</div></div>
        <div class="cx-wallet__share"><span><i style="width:${share}%"></i></span>${share ? `${share.toFixed(share < 10 ? 1 : 0)}%` : ''}</div>
        <div class="cx-wallet__val">
          <b>${it.error ? '—' : fmtUnit(inUnit(it.fiat))}</b>
          <span>${it.error ? '<em>Lookup failed</em>'
            : `${isNum(it.amount) ? trimAmount(it.amount, chain.decimals) : '0'} ${chain.symbol}${it.stale ? ' · <span title="Live lookup failed. Showing the last known value.">last known</span>' : ''}`}</span>
        </div>
        <div class="cx-wallet__actions">
          <button type="button" data-act="rename" aria-label="Rename ${escapeHTML(w.label)}" title="Rename"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/></svg></button>
          <button type="button" data-act="remove" aria-label="Remove ${escapeHTML(w.label)}" title="Remove"><svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg></button>
        </div>
      </div>`;
  }).join('');
}

function syncToggles() {
  const press = (group, attr, val) => document.querySelectorAll(`#${group} .seg-btn`).forEach(b => {
    const on = b.dataset[attr] === val;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  press('cxRange', 'range', _range);
  press('cxUnit', 'unit', _unit);
}

function render(opts) {
  if (!_snap) return;
  syncToggles();
  renderHero(opts);
  renderCoins();
  /* don't wipe a rename in progress */
  if (!document.querySelector('.crypto-rename-input')) renderWallets();
}

/* ---- loading -------------------------------------------------------------- */

let _chartsPending = false;
/* Known prices draw at once; fresh ones replace them when they arrive. */
async function loadCharts() {
  const seq = ++_chartSeq;
  _charts = CryptoBalances.cachedRange(_range);
  _chartsPending = true;
  render();
  let fresh = null;
  try { fresh = await CryptoBalances.chartFor(_range); } catch (_) {}
  if (seq !== _chartSeq) return;
  _chartsPending = false;
  if (fresh) _charts = fresh;
  render({ quiet: true });
}

async function loadWallets() {
  const seq = ++_loadSeq;
  const status = $('cxStatus');
  status.textContent = 'Updating…';
  try {
    const wallets = await CryptoStore.getAll();
    const snap = await CryptoBalances.snapshot(wallets);
    if (seq !== _loadSeq) return;
    _snap = snap;
    const failed = snap.items.some(it => it.error || it.stale);
    status.textContent = failed ? 'Some values are from an earlier update'
      : `Updated ${new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
    if (!wallets.length) openAddPanel(true);
    render({ quiet: true });
  } catch (e) {
    if (seq !== _loadSeq) return;
    status.textContent = "Couldn't update";
    if (_snap) return;                       /* keep the last known values up */
    $('cryptoTotal').textContent = '—';
    $('cxFacts').innerHTML = ''; $('cxCoins').innerHTML = '';
    $('cxChartEmpty').hidden = false; $('cxChartEmpty').textContent = '';
    showErrorState('cryptoList', "Couldn't load your wallets. " + (e.message || ''), () => location.reload());
  }
}

/* ---- wallet actions ------------------------------------------------------- */

async function removeWallet(id) {
  const w = _snap.wallets.find(x => x.id === id);
  if (!w) return;
  if (!await confirmDialog(`Remove "${w.label}"? This only removes it from this view — your wallet and funds are untouched.`, { confirmText: 'Remove' })) return;
  try {
    await CryptoStore.remove(id);
    showToast('Wallet removed', 'success');
    await loadWallets();
  } catch (e) { showToast(e.message || 'Failed to remove', 'error'); }
}

/* inline rename: save on Enter/blur, cancel on Escape */
function renameWallet(row) {
  const nameEl = row.querySelector('.cx-wallet__name');
  const current = nameEl.textContent;
  const input = document.createElement('input');
  input.type = 'text'; input.value = current; input.maxLength = 32;
  input.className = 'crypto-rename-input';
  input.setAttribute('aria-label', 'Wallet name');
  nameEl.replaceChildren(input);
  input.focus(); input.select();

  let settled = false;
  const finish = async commit => {
    if (settled) return; settled = true;
    const next = input.value.trim();
    nameEl.textContent = current;
    if (!commit || !next || next === current) return;
    try {
      await CryptoStore.update(row.dataset.id, { label: next });
      _snap.items.forEach(it => { if (it.wallet.id === row.dataset.id) it.wallet.label = next; });
      _snap.wallets.forEach(w => { if (w.id === row.dataset.id) w.label = next; });
      renderWallets();
      showToast('Wallet renamed', 'success');
    } catch (err) { showToast(err.message || 'Rename failed', 'error'); }
  };
  input.addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); finish(true); }
    else if (ev.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

function openAddPanel(open) {
  $('cwPanel').hidden = !open;
  $('cwToggle').setAttribute('aria-expanded', String(open));
}

function wireAddForm() {
  const chainEl = $('cwChain'), labelEl = $('cwLabel'), addrEl = $('cwAddress');
  const errEl = $('cwError'), btcHintEl = $('cwBtcHint'), addBtn = $('cwAddBtn');

  const showError = msg => { errEl.textContent = msg; errEl.style.display = msg ? '' : 'none'; };
  const syncHint  = () => { btcHintEl.style.display = chainEl.value === 'btc' ? '' : 'none'; };

  $('cwToggle').addEventListener('click', () => {
    const open = $('cwPanel').hidden;
    openAddPanel(open);
    if (open) addrEl.focus();
  });
  chainEl.addEventListener('change', () => { syncHint(); showError(''); });
  addrEl.addEventListener('input', () => showError(''));
  syncHint();

  const submit = async () => {
    const chain = chainEl.value;
    const check = CryptoBalances.validateAddress(chain, addrEl.value);
    if (!check.ok) { showError(check.error); return; }
    addBtn.disabled = true;
    try {
      await CryptoStore.add({ label: labelEl.value, chain, addresses: [check.value] });
      labelEl.value = ''; addrEl.value = ''; showError('');
      openAddPanel(false);
      showToast('Wallet added', 'success');
      await loadWallets();
    } catch (e) {
      showError(e.message || 'Failed to add wallet');
    } finally {
      addBtn.disabled = false;
    }
  };
  addBtn.addEventListener('click', submit);
  addrEl.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
}

function wireControls() {
  document.querySelector('#cxUnit [data-unit="fiat"]').textContent = CryptoBalances._displayCurrency();
  $('cxRange').addEventListener('click', e => {
    const next = e.target.closest('[data-range]')?.dataset.range;
    if (!next || next === _range) return;
    _range = next;
    try { localStorage.setItem('pf_crypto_page_range', next); } catch (_) {}
    syncToggles();
    loadCharts();
  });
  $('cxUnit').addEventListener('click', e => {
    const next = e.target.closest('[data-unit]')?.dataset.unit;
    if (!next || next === _unit) return;
    _unit = next;
    try { localStorage.setItem('pf_crypto_unit', next); } catch (_) {}
    syncToggles();
    render();
  });
  $('cryptoRefresh').addEventListener('click', () => { loadWallets(); loadCharts(); });

  $('cryptoList').addEventListener('click', async e => {
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      try { await navigator.clipboard.writeText(copy.dataset.copy); showToast('Address copied', 'success'); }
      catch (_) { showToast("Couldn't copy the address", 'error'); }
      return;
    }
    const act = e.target.closest('[data-act]')?.dataset.act;
    const row = e.target.closest('.cx-wallet');
    if (act === 'remove') removeWallet(row.dataset.id);
    if (act === 'rename') renameWallet(row);
  });

  /* the canvas is sized per draw; redraw when the width changes */
  let width = window.innerWidth, timer;
  window.addEventListener('resize', () => {
    if (window.innerWidth === width) return;
    width = window.innerWidth;
    clearTimeout(timer);
    timer = setTimeout(() => { if (_snap) renderHero({ quiet: true }); }, 150);
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  const user = await SupaAuth.requireAuth();
  if (!user) return;
  wireAddForm();
  wireControls();
  syncToggles();
  const last = CryptoBalances.cachedSnapshot(user.id);   /* show last known values at once */
  if (last?.wallets.length) _snap = last;
  loadWallets();
  loadCharts();
});
