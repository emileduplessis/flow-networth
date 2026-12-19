/* ============================================================
   market.js — public crypto market data. No wallet, account or key.

   - Live prices: Coinbase Exchange's public WebSocket feed (USD pairs).
   - History, USD exchange rate, Fear & Greed: through /api/crypto, which
     caches them. The service worker never caches /api/, so prices can't go
     stale there. Without the proxy (local preview) we call the source.

   Coinbase has no CAD pairs, so USD prices are converted at today's rate.
   ============================================================ */

const Market = {
  COINS: [
    { id: 'btc',  symbol: 'BTC',  label: 'Bitcoin' },
    { id: 'eth',  symbol: 'ETH',  label: 'Ethereum' },
    { id: 'sol',  symbol: 'SOL',  label: 'Solana' },
    { id: 'xrp',  symbol: 'XRP',  label: 'XRP' },
    { id: 'doge', symbol: 'DOGE', label: 'Dogecoin' },
    { id: 'ada',  symbol: 'ADA',  label: 'Cardano' },
    { id: 'avax', symbol: 'AVAX', label: 'Avalanche' },
    { id: 'link', symbol: 'LINK', label: 'Chainlink' },
    { id: 'ltc',  symbol: 'LTC',  label: 'Litecoin' },
    { id: 'sui',  symbol: 'SUI',  label: 'Sui' },
  ],
  /* step = seconds per candle (Coinbase accepts only these sizes) */
  RANGES: {
    '1h': { step: 60,    count: 60,  noun: 'hour' },
    '1d': { step: 900,   count: 96,  noun: '24 hours' },
    '1w': { step: 3600,  count: 168, noun: 'week' },
    '1m': { step: 21600, count: 120, noun: 'month' },
    '1y': { step: 86400, count: 365, noun: 'year' },
  },
  PAGE: 300,                /* candles per request */
  FEED: 'wss://ws-feed.exchange.coinbase.com',

  /* ---- requests ---- */
  async _get(query, directUrl) {
    const read = async url => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 9000);
      try {
        const r = await fetch(url, { signal: ctrl.signal });
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return await r.json();
      } finally { clearTimeout(timer); }
    };
    try { return await read('/api/crypto?' + query); }
    catch (_) { return read(directUrl); }
  },

  /* [start, end] in epoch seconds of one page of candles; page 0 is the latest.
     Aligned to the candle size so everyone asks for the same cacheable page. */
  pageWindow(step, page, now = Date.now()) {
    const end = (Math.floor(now / 1000 / step) + 1) * step - page * this.PAGE * step;
    return [end - this.PAGE * step, end - step];
  },

  /* the last `count` candles, oldest first, in USD: { t, o, h, l, c } */
  async candles(coin, step, count) {
    const pair = coin.toUpperCase() + '-USD';
    const pages = Array.from({ length: Math.ceil(count / this.PAGE) }, (_, page) => {
      const [start, end] = this.pageWindow(step, page);
      const q = `granularity=${step}&start=${start}&end=${end}`;
      return this._get(`type=candles&pair=${pair}&${q}`,
        `https://api.exchange.coinbase.com/products/${pair}/candles?${q}`);
    });
    const seen = new Map();
    (await Promise.all(pages)).flat().forEach(([t, l, h, o, c]) => seen.set(t, { t, o, h, l, c }));
    return [...seen.values()].sort((a, b) => a.t - b.t).slice(-count);
  },

  /* ---- USD → display currency ---- */
  fx: { currency: 'USD', rate: 1 },
  /* → true once a fresh rate is in; until then a saved one, or US dollars */
  async loadFx(currency) {
    if (currency === 'USD') { this.fx = { currency, rate: 1 }; return true; }
    const key = 'pf_usd_rate';
    try {
      const saved = JSON.parse(localStorage.getItem(key) || 'null');
      if (saved?.currency === currency && Date.now() - saved.ts < 7 * 86400000) this.fx = { currency, rate: saved.rate };
    } catch (_) {}
    try {
      const j = await this._get('type=rates', 'https://api.coinbase.com/v2/exchange-rates?currency=USD');
      const rate = Number((j.data?.rates || {})[currency]);
      if (!(rate > 0)) return false;
      this.fx = { currency, rate };
      localStorage.setItem(key, JSON.stringify({ currency, rate, ts: Date.now() }));
      return true;
    } catch (_) { return false; }
  },

  /* { value, label, previous } */
  async mood() {
    const j = await this._get('type=mood', 'https://api.alternative.me/fng/?limit=2');
    const [now, before] = j.data || [];
    const value = Number(now?.value);
    if (!Number.isFinite(value)) throw new Error('No mood data');
    return { value, label: String(now.value_classification || ''), previous: before ? Number(before.value) : null };
  },

  /* ---- live feed ---- */
  quotes: {},               /* coin id → { price, open, high, low, volume } in USD */
  _ws: null, _retry: 0, _timer: null, _wanted: false, _last: 0,

  /* onQuote(coinId) on every trade; onStatus('connecting' | 'live' | 'offline') */
  connect(onQuote, onStatus) {
    this._wanted = true;
    clearTimeout(this._timer);
    if (this._ws) return;
    onStatus(this._retry > 2 ? 'offline' : 'connecting');
    let ws;
    const again = () => {
      if (this._ws !== ws) return;
      this._ws = null;
      clearInterval(watch);
      if (!this._wanted) return;
      this._retry++;
      onStatus(this._retry > 2 ? 'offline' : 'connecting');
      this._timer = setTimeout(() => this.connect(onQuote, onStatus), Math.min(30000, 1000 * 2 ** this._retry));
    };
    try { ws = this._ws = new WebSocket(this.FEED); }
    catch (_) { onStatus('offline'); return; }
    this._last = Date.now();
    /* a dropped network can leave the socket open but silent */
    const watch = setInterval(() => { if (Date.now() - this._last > 20000) { ws.close(); again(); } }, 5000);
    ws.onopen = () => ws.send(JSON.stringify({
      type: 'subscribe', channels: ['ticker'], product_ids: this.COINS.map(c => c.symbol + '-USD'),
    }));
    ws.onmessage = e => {
      if (this._ws !== ws) return;
      let m;
      try { m = JSON.parse(e.data); } catch (_) { return; }
      if (m.type !== 'ticker') return;
      this._last = Date.now();
      const price = Number(m.price);
      if (!(price > 0)) return;
      const id = m.product_id.split('-')[0].toLowerCase();
      this.quotes[id] = { price, open: Number(m.open_24h), high: Number(m.high_24h), low: Number(m.low_24h), volume: Number(m.volume_24h) };
      this._retry = 0;
      onStatus('live');
      onQuote(id);
    };
    ws.onclose = again;
    ws.onerror = () => ws.close();
  },
  disconnect() {
    this._wanted = false;
    clearTimeout(this._timer);
    const ws = this._ws;
    this._ws = null;
    if (ws) ws.close();
  },

  /* ---- maths ---- */

  /* fold a live price into the newest candle, starting a new one when due */
  applyPrice(candles, price, step, now = Date.now()) {
    const last = candles[candles.length - 1];
    if (!last) return candles;
    const t = Math.floor(now / 1000 / step) * step;
    if (t > last.t) return [...candles.slice(1), { t, o: last.c, h: Math.max(last.c, price), l: Math.min(last.c, price), c: price }];
    last.c = price;
    last.h = Math.max(last.h, price);
    last.l = Math.min(last.l, price);
    return candles;
  },

  /* merge every n candles into one (a year of daily candles is too dense) */
  group(candles, n) {
    const out = [];
    for (let end = candles.length; end > 0; end -= n) {
      const part = candles.slice(Math.max(0, end - n), end);
      out.unshift({ t: part[0].t, o: part[0].o, c: part[part.length - 1].c,
        h: Math.max(...part.map(c => c.h)), l: Math.min(...part.map(c => c.l)) });
    }
    return out;
  },

  /* Buying `amount` of a coin, once or every so often, at each day's close.
     amount and price share one currency. → { invested, coins, value, buys, since } */
  backtest(daily, amount, everyDays, price) {
    if (!daily.length || !(amount > 0) || !(price > 0)) return null;
    let coins = 0, buys = 0;
    const first = daily[0].t;
    let next = first;
    for (const day of daily) {
      if (day.t < next) continue;
      coins += amount / day.c;
      buys++;
      if (!everyDays) break;
      next += everyDays * 86400;
      while (next <= day.t) next += everyDays * 86400;
    }
    return { invested: buys * amount, coins, value: coins * price, buys, since: first };
  },
};

/* Export for the Node tests; harmless in the browser. */
if (typeof module !== 'undefined' && module.exports) module.exports = { Market };
