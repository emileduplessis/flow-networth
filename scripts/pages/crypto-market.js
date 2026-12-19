/* ============================================================
   crypto-market.js — the live market half of the Crypto page: coin list and
   price chart, converter, "what if" calculator and market mood.
   Works with no wallet at all. Data comes from scripts/data/market.js.
   ============================================================ */
(() => {
  const el = id => document.getElementById(id);
  const coinOf = id => Market.COINS.find(c => c.id === id);
  const stored = (key, ok, fallback) => {
    try { const v = localStorage.getItem(key); return ok(v) ? v : fallback; } catch (_) { return fallback; }
  };
  const remember = (key, v) => { try { localStorage.setItem(key, v); } catch (_) {} };

  let coin  = stored('pf_market_coin', coinOf, 'btc');
  let range = stored('pf_market_range', v => !!Market.RANGES[v], '1d');
  let style = stored('pf_market_style', v => v === 'candles', 'line');
  let candles = [];          /* for coin + range, USD */
  let chartSeq = 0;
  let edited = 'coin';       /* converter field the user typed in last */
  const daily = {};          /* coin → promise of 3 years of daily candles */
  const shown = {};          /* coin → last price on screen, to flash changes */

  /* ---- formatting (USD in, display currency out) ---- */
  const home = (localStorage.getItem('pf_currency') || 'CAD').toUpperCase();   /* what the app shows money in */
  const toFiat = usd => usd * Market.fx.rate;
  function money(v, digits) {
    const { currency } = Market.fx;
    const abs = Math.abs(v);
    const d = digits ?? (currency === 'JPY' && abs >= 100 ? 0 : abs >= 1 ? 2 : abs >= 0.01 ? 4 : 6);
    return new Intl.NumberFormat(CURRENCY_LOCALES[home] || 'en-CA',
      { style: 'currency', currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(v);
  }
  const price = usd => Number.isFinite(usd) ? money(toFiat(usd)) : '—';
  const compact = n => new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);
  function delta(pct) {
    if (!Number.isFinite(pct)) return '';
    const up = pct >= 0;
    return `<span class="delta delta--${up ? 'up' : 'down'}">${up ? '▲ +' : '▼ −'}${Math.abs(pct).toFixed(2)}%</span>`;
  }
  /* live price, else the latest candle */
  const priceNow = id => Market.quotes[id]?.price ?? (id === coin ? candles[candles.length - 1]?.c : undefined);

  /* ---- coin list ---- */
  function buildList() {
    el('mkList').innerHTML = Market.COINS.map(c => `
      <button type="button" class="mk-row" data-coin="${c.id}" aria-pressed="false">
        <span class="mk-row__name"><b>${c.symbol}</b><span>${c.label}</span></span>
        <span class="mk-row__price" data-price>—</span>
        <span class="mk-row__chg" data-chg></span>
      </button>`).join('');
    document.querySelectorAll('[data-coins]').forEach(sel => {
      sel.innerHTML = Market.COINS.map(c => `<option value="${c.id}">${c.label} (${c.symbol})</option>`).join('');
      sel.value = coin;
    });
  }
  function paintRow(id) {
    const q = Market.quotes[id], row = document.querySelector(`.mk-row[data-coin="${id}"]`);
    if (!q || !row) return;
    const cell = row.querySelector('[data-price]');
    const text = price(q.price);
    if (cell.textContent !== text) {
      flash(cell, shown[id], q.price);
      cell.textContent = text;
    }
    shown[id] = q.price;
    row.querySelector('[data-chg]').innerHTML = delta((q.price / q.open - 1) * 100);
  }
  function flash(node, before, after) {
    if (before === undefined || before === after) return;
    node.classList.remove('mk-up', 'mk-down');
    void node.offsetWidth;                         /* restart the animation */
    node.classList.add(after > before ? 'mk-up' : 'mk-down');
  }

  /* ---- selected coin ---- */
  let bigBefore;
  function paintHead() {
    const c = coinOf(coin), q = Market.quotes[coin], now = priceNow(coin);
    el('mkBadge').textContent = c.symbol;
    el('mkName').textContent = c.label;
    const big = el('mkPrice'), text = price(now);
    if (big.textContent !== text) { flash(big, bigBefore, now); big.textContent = text; }
    bigBefore = now;
    const first = candles[0]?.o;
    el('mkChange').innerHTML = first && now
      ? `${delta((now / first - 1) * 100)} <span class="cx-hero__diff">past ${Market.RANGES[range].noun}</span>` : '';
    const facts = [
      ['24h high', q ? price(q.high) : '—'],
      ['24h low', q ? price(q.low) : '—'],
      ['24h change', q ? delta((q.price / q.open - 1) * 100) : '—'],
      ['24h volume', q ? `${compact(q.volume)} ${c.symbol}` : '—'],
    ];
    el('mkFacts').innerHTML = facts.map(([k, v]) =>
      `<div class="cx-fact"><div class="cx-fact__k">${k}</div><div class="cx-fact__v">${v}</div></div>`).join('');
  }

  const LABELS = {
    '1h': [{ hour: 'numeric', minute: '2-digit' }, { hour: 'numeric', minute: '2-digit' }],
    '1d': [{ weekday: 'short', hour: 'numeric', minute: '2-digit' }, { hour: 'numeric' }],
    '1w': [{ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' }, { weekday: 'short' }],
    '1m': [{ month: 'short', day: 'numeric', hour: 'numeric' }, { month: 'short', day: 'numeric' }],
    '1y': [{ month: 'short', day: 'numeric', year: 'numeric' }, { month: 'short' }],
  };
  function paintChart() {
    if (candles.length < 2) return;
    const bars = style === 'candles' && range === '1y' ? Market.group(candles, 7) : candles;
    const [full, tick] = LABELS[range];
    /* daily candles are stamped at midnight UTC: name that day, not the local one */
    const zone = range === '1y' ? { timeZone: 'UTC' } : {};
    const rate = Market.fx.rate;
    Charts.drawPriceChart('mkChart', bars.map(b => {
      const at = new Date(b.t * 1000);
      return { o: b.o * rate, h: b.h * rate, l: b.l * rate, c: b.c * rate,
        label: at.toLocaleString('en-US', { ...full, ...zone }), tick: at.toLocaleString('en-US', { ...tick, ...zone }) };
    }), { candles: style === 'candles', format: v => money(v), axis: v => money(v, v >= 1000 ? 0 : undefined) });
    el('mkChart').setAttribute('aria-label',
      `${coinOf(coin).label} price over the past ${Market.RANGES[range].noun}, now ${price(priceNow(coin))}`);
  }

  async function loadChart() {
    const seq = ++chartSeq, r = Market.RANGES[range], note = el('mkEmpty');
    candles = [];
    Charts.clear('mkChart');
    note.hidden = false;
    note.textContent = 'Loading chart…';
    syncControls();
    paintHead();
    let data = [];
    try { data = await Market.candles(coin, r.step, r.count); } catch (_) {}
    if (seq !== chartSeq) return;
    if (data.length < 2) { note.textContent = "Couldn't load this chart. Try another range or come back in a minute."; return; }
    candles = data;
    note.hidden = true;
    const live = Market.quotes[coin]?.price;
    if (live) candles = Market.applyPrice(candles, live, r.step);
    paintHead();
    paintChart();
  }

  function syncControls() {
    const press = (sel, on) => document.querySelectorAll(sel).forEach(b => {
      b.classList.toggle('active', on(b));
      b.setAttribute('aria-pressed', String(on(b)));
    });
    press('#mkRange .seg-btn', b => b.dataset.range === range);
    press('#mkStyle .seg-btn', b => b.dataset.style === style);
    press('.mk-row', b => b.dataset.coin === coin);
  }

  /* ---- live updates: trades arrive many times a second, so collect them
     and paint at most twice a second ---- */
  const dirty = new Set();
  let paintTimer = null;
  function onQuote(id) {
    dirty.add(id);
    if (paintTimer) return;
    paintTimer = setTimeout(() => {
      paintTimer = null;
      dirty.forEach(paintRow);
      if (dirty.has(coin)) {
        if (candles.length) {
          candles = Market.applyPrice(candles, Market.quotes[coin].price, Market.RANGES[range].step);
          paintChart();
        }
        paintHead();
      }
      if (dirty.has(el('cvCoin').value)) paintConverter();
      dirty.clear();
    }, 500);
  }
  function onStatus(s) {
    const node = el('mkStatus');
    if (node.dataset.state === s) return;
    node.dataset.state = s;
    node.textContent = { live: 'Live', connecting: 'Connecting…', offline: 'Live prices unavailable, retrying' }[s];
  }

  /* ---- currency ---- */
  async function loadRate(tries = 6) {
    const before = JSON.stringify(Market.fx);
    const ok = await Market.loadFx(home);
    if (JSON.stringify(Market.fx) !== before) paintCurrency();
    if (!ok && tries > 1) setTimeout(() => loadRate(tries - 1), 5000);
  }
  /* redraw everything that shows money */
  function paintCurrency() {
    const { currency } = Market.fx;
    el('cvFiatLabel').textContent = currency;
    el('mkSource').textContent = currency !== home ? `Prices from Coinbase, in US dollars until the ${home} rate loads.`
      : home === 'USD' ? 'Prices from Coinbase.'
      : `Prices from Coinbase in US dollars, converted to ${home} at today's rate.`;
    if (!candles.length) return;
    Object.keys(Market.quotes).forEach(paintRow);
    paintHead();
    paintChart();
    paintConverter();
    paintWhatIf();
  }

  /* ---- converter ---- */
  function paintConverter() {
    const p = priceNow(el('cvCoin').value);
    const from = el(edited === 'coin' ? 'cvAmount' : 'cvFiat'), to = el(edited === 'coin' ? 'cvFiat' : 'cvAmount');
    const n = parseFloat(from.value);
    el('cvRate').textContent = p ? `1 ${coinOf(el('cvCoin').value).symbol} = ${price(p)}` : 'Waiting for a live price…';
    if (!p || !(n >= 0)) { to.value = ''; return; }
    const rate = toFiat(p);
    to.value = edited === 'coin' ? (n * rate).toFixed(2) : String(Number((n / rate).toFixed(8)));
  }

  /* ---- what if ---- */
  let whatSeq = 0;
  async function paintWhatIf() {
    const seq = ++whatSeq, out = el('wiResult');
    const id = el('wiCoin').value, amount = parseFloat(el('wiAmount').value);
    const every = Number(el('wiEvery').value), days = Number(el('wiSince').value);
    if (!(amount > 0)) { out.innerHTML = '<span class="mk-muted">Enter an amount to see the result.</span>'; return; }
    let history;
    try {
      daily[id] = daily[id] || Market.candles(id, 86400, 1095);
      history = await daily[id];
    } catch (_) { delete daily[id]; }
    if (seq !== whatSeq) return;
    if (!history?.length) { out.innerHTML = '<span class="mk-muted">Price history is unavailable right now.</span>'; return; }
    const from = Date.now() / 1000 - days * 86400;
    const span = history.filter(d => d.t >= from);
    const rate = Market.fx.rate;
    const now = Market.quotes[id]?.price ?? history[history.length - 1].c;
    const r = Market.backtest(span.map(d => ({ t: d.t, c: d.c * rate })), amount, every, now * rate);
    if (!r) { out.innerHTML = '<span class="mk-muted">Not enough history for this coin.</span>'; return; }
    const gain = r.value - r.invested;
    const since = new Date(r.since * 1000).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    out.innerHTML = `
      <div class="mk-result font-display">${money(r.value, 2)}</div>
      <div>${delta((gain / r.invested) * 100)} <span class="mk-muted">${gain >= 0 ? '+' : '−'}${money(Math.abs(gain), 2)}</span></div>
      <div class="mk-muted">${money(r.invested, 2)} put in since ${since}${r.buys > 1 ? `, over ${r.buys} buys` : ''}</div>`;
  }

  /* ---- mood ---- */
  async function loadMood() {
    const out = el('moodBody');
    try {
      const m = await Market.mood();
      const diff = m.previous == null ? 0 : m.value - m.previous;
      out.innerHTML = `
        <div class="mk-result font-display">${m.value}<small> / 100</small></div>
        <div class="mk-mood" aria-hidden="true"><span style="left:${Math.max(0, Math.min(100, m.value))}%"></span></div>
        <div class="mk-mood__ends" aria-hidden="true"><span>Fear</span><span>Greed</span></div>
        <div><b>${escapeHTML(m.label)}</b> <span class="mk-muted">${diff ? `${diff > 0 ? 'up' : 'down'} ${Math.abs(diff)} since yesterday` : 'same as yesterday'}</span></div>`;
    } catch (_) { out.innerHTML = '<span class="mk-muted">Unavailable right now.</span>'; }
  }

  /* ---- wiring ---- */
  function wire() {
    el('mkList').addEventListener('click', e => {
      const id = e.target.closest('[data-coin]')?.dataset.coin;
      if (!id || id === coin) return;
      coin = id;
      bigBefore = undefined;
      remember('pf_market_coin', id);
      loadChart();
    });
    el('mkRange').addEventListener('click', e => {
      const next = e.target.closest('[data-range]')?.dataset.range;
      if (!next || next === range) return;
      range = next;
      remember('pf_market_range', next);
      loadChart();
    });
    el('mkStyle').addEventListener('click', e => {
      const next = e.target.closest('[data-style]')?.dataset.style;
      if (!next || next === style) return;
      style = next;
      remember('pf_market_style', next);
      syncControls();
      paintChart();
    });

    el('cvAmount').addEventListener('input', () => { edited = 'coin'; paintConverter(); });
    el('cvFiat').addEventListener('input', () => { edited = 'fiat'; paintConverter(); });
    el('cvCoin').addEventListener('change', paintConverter);

    let typing;
    el('wiAmount').addEventListener('input', () => { clearTimeout(typing); typing = setTimeout(paintWhatIf, 250); });
    ['wiCoin', 'wiEvery', 'wiSince'].forEach(id => el(id).addEventListener('change', paintWhatIf));

    let width = window.innerWidth, resizing;
    window.addEventListener('resize', () => {
      if (window.innerWidth === width) return;
      width = window.innerWidth;
      clearTimeout(resizing);
      resizing = setTimeout(paintChart, 150);
    });

    /* no live feed while the tab is in the background; catch up on return */
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { hiddenAt = Date.now(); Market.disconnect(); return; }
      Market.connect(onQuote, onStatus);
      if (Date.now() - hiddenAt > 60000) loadChart();
    });
  }

  document.addEventListener('DOMContentLoaded', async () => {
    buildList();
    wire();
    syncControls();
    loadMood();
    /* Wait briefly for the rate so prices don't first appear in US dollars,
       but never hold the page up for it: if it is late, repaint then. */
    const rate = loadRate();
    await Promise.race([rate, new Promise(done => setTimeout(done, 2000))]);
    paintCurrency();
    if (!document.hidden) Market.connect(onQuote, onStatus);
    loadChart().then(paintConverter);
    paintWhatIf();
  });
})();
