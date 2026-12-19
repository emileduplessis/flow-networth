/* ============================================================
   crypto.js — Read-only crypto wallet balances.

   SECURITY MODEL — read this before changing anything:
   - Viewing a balance needs only the PUBLIC address. This file
     never accepts, stores, or transmits a private key or seed
     phrase, and never signs or sends a transaction.
   - validateAddress() actively REJECTS anything that looks like
     a secret (mnemonic / private key / WIF) so a user can't paste
     one by mistake.
   - Storage is localStorage (public addresses only). Worst case
     of a leak is a privacy cost, never loss of funds.

   Data sources (all keyless, CORS-friendly — verified):
   - BTC:    https://blockstream.info/api/address/{addr}
   - SOL:    https://solana-rpc.publicnode.com  (getBalance)
   - Prices: https://api.coingecko.com/api/v3/simple/price
   ============================================================ */

const CHAINS = {
  btc: { id: 'btc', label: 'Bitcoin', symbol: 'BTC', coingecko: 'bitcoin', decimals: 8, color: '#f7931a' },
  sol: { id: 'sol', label: 'Solana',  symbol: 'SOL', coingecko: 'solana',  decimals: 9, color: '#14f195' },
};

const CryptoBalances = {

  /* ---- network helper: fetch with a timeout + a couple of retries.
     Mobile cold-starts frequently drop the very first request to an
     external host, which surfaced as a one-off "lookup failed" that a
     manual page refresh (i.e. a manual retry) would clear. This auto-
     retries transient failures (network error, abort/timeout, 429, 5xx)
     so the first load behaves like the refresh did. ---- */
  async _fetch(url, opts = {}, { tries = 3, timeout = 8000, delay = 500 } = {}) {
    let lastErr;
    for (let attempt = 1; attempt <= tries; attempt++) {
      try {
        const ctrl  = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeout);
        let r;
        try { r = await fetch(url, { ...opts, signal: ctrl.signal }); }
        finally { clearTimeout(timer); }
        /* success, or a non-retryable client error → hand back to caller */
        if (r.ok || (r.status >= 400 && r.status < 500 && r.status !== 429)) return r;
        lastErr = new Error('HTTP ' + r.status);
      } catch (e) {
        lastErr = e;
      }
      if (attempt < tries) await new Promise(res => setTimeout(res, delay * attempt));
    }
    throw lastErr;
  },

  /* CoinGecko via our serverless proxy (/api/crypto) — dodges browser CORS
     and centralises rate-limiting + edge caching, so the dozen-error 429
     storm from calling CoinGecko directly in the browser goes away. Falls
     back to a direct call when the proxy isn't there (e.g. local serve). */
  async _gecko(proxyQuery, directUrl) {
    try {
      const r = await this._fetch('/api/crypto?' + proxyQuery, {}, { tries: 2, timeout: 9000 });
      if (r.ok) return r;
    } catch (_) { /* proxy missing/failed → fall through to direct */ }
    return this._fetch(directUrl);
  },

  /* ---- last-known balance cache (localStorage). Lets a failed live
     lookup fall back to the most recent good coin amount instead of
     showing nothing — the value is then flagged `stale` for the UI. ---- */
  _cacheKey: 'pf_crypto_lastknown',
  _cacheGet() {
    try {
      if (typeof localStorage === 'undefined') return {};
      return JSON.parse(localStorage.getItem(this._cacheKey) || '{}') || {};
    } catch { return {}; }
  },
  _cacheSet(map) {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(this._cacheKey, JSON.stringify(map)); }
    catch { /* quota / private mode — non-fatal */ }
  },

  /* ---- last full snapshot (localStorage), so the dashboard can show crypto
     immediately and refresh it in place. Kept per user and currency; holds
     wallet names and values, never addresses. ---- */
  _snapKey: 'pf_crypto_snap',
  _displayCurrency() { return (localStorage.getItem('pf_currency') || 'CAD').toUpperCase(); },
  cachedSnapshot(uid) {
    try {
      const c = JSON.parse(localStorage.getItem(this._snapKey) || 'null');
      return c && uid && c.uid === uid && c.snap.currency === this._displayCurrency() ? c.snap : null;
    } catch { return null; }
  },
  _saveSnapshot(uid, snap) {
    try {
      if (!uid || snap.currency !== this._displayCurrency()) return;
      const strip = w => ({ id: w.id, label: w.label, chain: w.chain });
      localStorage.setItem(this._snapKey, JSON.stringify({ uid, snap: {
        ...snap,
        wallets: snap.wallets.map(strip),
        items: snap.items.map(it => ({ ...it, wallet: strip(it.wallet) })),
      } }));
    } catch { /* quota / private mode — non-fatal */ }
  },
  /* A failed price lookup would drop a wallet's value to nothing: price it at
     the last known rate instead, flagged stale. */
  _fillFromLast(items, last) {
    return items.map(it => {
      if (it.fiat != null || it.amount == null) return it;
      const old = last?.items.find(x => x.wallet.chain === it.wallet.chain && x.fiat != null && x.amount > 0);
      if (!old) return it;
      return { ...it, fiat: it.amount * (old.fiat / old.amount), stale: true,
        change24h: it.change24h ?? old.change24h, sparkline: it.sparkline.length ? it.sparkline : old.sparkline };
    });
  },

  /* ---- secret detection: returns a human label if the input looks
     like a key/seed, else null. Used to refuse dangerous input. ---- */
  looksSecret(input) {
    const s = String(input || '').trim();
    if (!s) return null;
    const words = s.split(/\s+/);
    if (words.length >= 12 && words.every(w => /^[a-zA-Z]+$/.test(w))) return 'seed phrase';
    if (/^(0x)?[0-9a-fA-F]{64}$/.test(s)) return 'private key';
    if (/^[5KL][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(s)) return 'private key';        // BTC WIF
    if (/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(s)) return 'private key';             // SOL secret key (base58)
    return null;
  },

  /* ---- per-chain public-address validation ---- */
  validateAddress(chain, addr) {
    const s = String(addr || '').trim();
    if (!s) return { ok: false, error: 'Enter a public address.' };
    const secret = this.looksSecret(s);
    if (secret) {
      return { ok: false, error: `That looks like a ${secret}. Never paste that here — only your PUBLIC receive address.` };
    }
    if (chain === 'btc') {
      if (/^bc1[0-9a-z]{20,87}$/i.test(s) || /^[13][1-9A-HJ-NP-Za-km-z]{25,39}$/.test(s)) return { ok: true, value: s };
      return { ok: false, error: 'That is not a valid Bitcoin address.' };
    }
    if (chain === 'sol') {
      if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s)) return { ok: true, value: s };
      return { ok: false, error: 'That is not a valid Solana address.' };
    }
    return { ok: false, error: 'Unsupported chain.' };
  },

  /* ---- balance per address (in whole coins) ---- */
  async fetchBtcAddress(addr) {
    const r = await this._fetch(`https://blockstream.info/api/address/${encodeURIComponent(addr)}`);
    if (!r.ok) throw new Error('Bitcoin lookup failed');
    const j = await r.json();
    const c = j.chain_stats, m = j.mempool_stats;
    const sats = (c.funded_txo_sum - c.spent_txo_sum) + (m.funded_txo_sum - m.spent_txo_sum);
    return sats / 1e8;
  },

  async fetchSolAddress(addr) {
    const r = await this._fetch('https://solana-rpc.publicnode.com', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: [addr] }),
    });
    if (!r.ok) throw new Error('Solana lookup failed');
    const j = await r.json();
    if (j.error) throw new Error(j.error.message || 'Solana lookup failed');
    return (j.result?.value ?? 0) / 1e9;
  },

  fetchAddress(chain, addr) {
    if (chain === 'btc') return this.fetchBtcAddress(addr);
    if (chain === 'sol') return this.fetchSolAddress(addr);
    return Promise.reject(new Error('Unsupported chain'));
  },

  /* total coin amount across all of a wallet's addresses */
  async walletAmount(wallet) {
    const amounts = await Promise.all((wallet.addresses || []).map(a => this.fetchAddress(wallet.chain, a)));
    return amounts.reduce((s, x) => s + x, 0);
  },

  /* ---- spot price + 24h change + 7-day sparkline, in the user's
     currency (falls back to USD). One CoinGecko call. ---- */
  async prices() {
    let cur = (localStorage.getItem('pf_currency') || 'CAD').toLowerCase();
    const ids = Object.values(CHAINS).map(c => c.coingecko).join(',');
    const fetchFor = async (vs) => {
      const r = await this._gecko(
        `type=markets&vs=${vs}&ids=${ids}`,
        `https://api.coingecko.com/api/v3/coins/markets?vs_currency=${vs}&ids=${ids}&sparkline=true&price_change_percentage=24h`);
      if (!r.ok) throw new Error('Price lookup failed');
      return r.json();
    };
    let arr = await fetchFor(cur);
    if (!Array.isArray(arr) || !arr.length) { cur = 'usd'; arr = await fetchFor(cur); }
    const byGecko = {};
    (Array.isArray(arr) ? arr : []).forEach(c => { byGecko[c.id] = c; });
    const map = {};
    for (const c of Object.values(CHAINS)) {
      const d = byGecko[c.coingecko];
      map[c.id] = {
        price:     d?.current_price ?? null,
        change24h: d?.price_change_percentage_24h ?? null,
        sparkline: d?.sparkline_in_7d?.price || [],
      };
    }
    return { currency: cur.toUpperCase(), map };
  },

  /* ---- dashboard mini-chart timeframes ---- */
  RANGES: [
    { key: '24h', label: '24H', days: 1 },
    { key: '1w',  label: '1W',  days: 7 },
    { key: '1m',  label: '1M',  days: 30 },
    { key: '1y',  label: '1Y',  days: 365 },
    { key: '5y',  label: '5Y',  days: 1825 },
  ],

  /* ---- price history per chain over a range (for the sparkline). One
     CoinGecko market_chart call per chain, downsampled. Returns
     { [chainId]: { spark: number[], changePct: number|null } }. ---- */
  /* Chart cache, persisted to localStorage so flipping between ranges is
     instant — even across reloads — and gentle on the CoinGecko rate limit.
     A 10-minute TTL keeps the preview reasonably fresh. */
  _chartCache: null,
  _chartCacheKey: 'pf_crypto_chart',
  _chartTTL: 600000,
  _loadChartCache() {
    if (this._chartCache) return this._chartCache;
    try { this._chartCache = JSON.parse(localStorage.getItem(this._chartCacheKey) || '{}') || {}; }
    catch { this._chartCache = {}; }
    return this._chartCache;
  },
  _saveChartCache() {
    try { localStorage.setItem(this._chartCacheKey, JSON.stringify(this._chartCache)); } catch (_) {}
  },
  /* Best price history already on hand for a span of `days`, without any
     network: the narrowest cached range that covers it, however old. Returns
     { charts, rangeDays }; charts is {} when nothing is cached. */
  cachedChart(days) {
    const cur = (localStorage.getItem('pf_currency') || 'CAD').toLowerCase();
    const cache = this._loadChartCache();
    for (const r of this.RANGES) {
      const data = cache[r.key + ':' + cur]?.data;
      if (r.days >= days && data && Object.values(data).some(c => c.spark?.length)) {
        return { charts: data, rangeDays: r.days };
      }
    }
    return { charts: {}, rangeDays: days };
  },
  /* last known charts for exactly this range, however old ({} if none) */
  cachedRange(rangeKey) {
    const cur = (localStorage.getItem('pf_currency') || 'CAD').toLowerCase();
    return this._loadChartCache()[rangeKey + ':' + cur]?.data || {};
  },
  async chartFor(rangeKey) {
    const range = this.RANGES.find(r => r.key === rangeKey) || this.RANGES[0];
    let cur = (localStorage.getItem('pf_currency') || 'CAD').toLowerCase();
    const cacheKey = range.key + ':' + cur;
    const cache = this._loadChartCache();
    const hit = cache[cacheKey];
    if (hit && Date.now() - hit.ts < this._chartTTL) return hit.data;
    const downsample = (arr, n = 48) => {
      if (arr.length <= n) return arr;
      const step = (arr.length - 1) / (n - 1);
      return Array.from({ length: n }, (_, i) => arr[Math.round(i * step)]);
    };
    const out = {};
    await Promise.all(Object.values(CHAINS).map(async (c) => {
      const fetchChart = async (vs) => {
        const r = await this._gecko(
          `type=chart&coin=${c.coingecko}&vs=${vs}&days=${range.days}`,
          `https://api.coingecko.com/api/v3/coins/${c.coingecko}/market_chart?vs_currency=${vs}&days=${range.days}`);
        if (!r.ok) throw new Error('chart lookup failed');
        return r.json();
      };
      try {
        const j = await fetchChart(cur).catch(() => { cur = 'usd'; return fetchChart('usd'); });
        const prices = (j.prices || []).map(p => p[1]).filter(Number.isFinite);
        const changePct = prices.length > 1 ? ((prices[prices.length - 1] - prices[0]) / prices[0]) * 100 : null;
        if (!prices.length) throw new Error('empty chart');
        out[c.id] = { spark: downsample(prices), changePct, high: Math.max(...prices), low: Math.min(...prices) };
      } catch {
        /* keep the last good history for this coin rather than blanking it */
        out[c.id] = hit?.data?.[c.id]?.spark?.length ? hit.data[c.id] : { spark: [], changePct: null };
      }
    }));
    cache[cacheKey] = { ts: Date.now(), data: out };
    this._saveChartCache();
    return out;
  },

  /* ---- one-shot holdings snapshot: per-wallet amount + fiat + total.
     Shared by the Crypto page, the dashboard, and the accounts net
     worth. Pass `wallets` to skip the store round-trip. ---- */
  async snapshot(wallets) {
    wallets = wallets || await CryptoStore.getAll();
    const fallbackCur = (localStorage.getItem('pf_currency') || 'CAD').toUpperCase();
    const uid = typeof userId === 'function' ? await userId().catch(() => null) : null;
    if (!wallets.length) {
      const none = { wallets: [], items: [], total: 0, currency: fallbackCur, anyMissing: false };
      this._saveSnapshot(uid, none);
      return none;
    }

    let prices;
    try { prices = await this.prices(); }
    catch { prices = { currency: fallbackCur, map: {} }; }

    const cache = this._cacheGet();
    let items = await Promise.all(wallets.map(async (w) => {
      const p = prices.map[w.chain] || {};
      try {
        const amount = await this.walletAmount(w);
        cache[w.id]  = { amount, ts: Date.now() };
        const fiat   = p.price != null ? amount * p.price : null;
        return { wallet: w, amount, fiat, change24h: p.change24h ?? null, sparkline: p.sparkline || [], error: null, stale: false };
      } catch (e) {
        /* live lookup failed — fall back to the last known balance if we
           have one, priced at the current rate, and mark it stale */
        const cached = cache[w.id];
        if (cached && typeof cached.amount === 'number') {
          const fiat = p.price != null ? cached.amount * p.price : null;
          return { wallet: w, amount: cached.amount, fiat, change24h: p.change24h ?? null, sparkline: p.sparkline || [], error: null, stale: true, asOf: cached.ts };
        }
        return { wallet: w, amount: null, fiat: null, change24h: null, sparkline: [], error: e.message || 'Lookup failed', stale: false };
      }
    }));
    this._cacheSet(cache);
    if (prices.currency === fallbackCur) items = this._fillFromLast(items, this.cachedSnapshot(uid));

    const snap = {
      wallets, items,
      prices: Object.fromEntries(Object.entries(prices.map).map(([c, p]) => [c, { price: p.price, change24h: p.change24h }])),
      total: items.reduce((s, x) => s + (x.fiat || 0), 0),
      currency: prices.currency,
      anyMissing: items.some(x => x.fiat == null),
      anyStale: items.some(x => x.stale),
    };
    this._saveSnapshot(uid, snap);
    return snap;
  },
};

/* ============================================================
   CRYPTO STORE — Supabase table `crypto_wallets`, syncing across
   devices. Falls back to localStorage until the table exists
   (run supabase-schema.sql), then migrates local wallets into it
   on first load. Public addresses only — never keys/seeds.
   Wallet: { id, label, chain, addresses: string[] }
   ============================================================ */
const CryptoStore = {
  _key: 'pf_crypto_wallets',
  _mode: null,

  _local() {
    try { return JSON.parse(localStorage.getItem(this._key) || '[]'); }
    catch { return []; }
  },
  _persistLocal(list) { localStorage.setItem(this._key, JSON.stringify(list)); },

  _normalize(w) {
    return { id: w.id, label: w.label, chain: w.chain, addresses: Array.isArray(w.addresses) ? w.addresses : [] };
  },

  async _detect() {
    if (this._mode) return this._mode;
    const { error } = await sb.from('crypto_wallets').select('id').limit(1);
    this._mode = error ? 'local' : 'table';
    if (this._mode === 'table') await this._migrate();
    return this._mode;
  },

  async _migrate() {
    try {
      const legacy = this._local();
      if (!legacy.length) return;
      const uid = await userId();
      if (!uid) return;
      const rows = legacy.map(w => ({ user_id: uid, label: w.label, chain: w.chain, addresses: w.addresses || [] }));
      const { error } = await sb.from('crypto_wallets').insert(rows);
      if (!error) this._persistLocal([]);
    } catch (_) { /* local data stays until the next successful load */ }
  },

  async getAll() {
    if (await this._detect() === 'local') return this._local().map(w => this._normalize(w));
    const { data, error } = await sb.from('crypto_wallets').select('*').order('created_at');
    if (error) throw new Error(error.message);
    return (data || []).map(w => this._normalize(w));
  },

  async add({ label, chain, addresses }) {
    const wallet = {
      label: (label || '').trim() || CHAINS[chain]?.label || 'Wallet',
      chain,
      addresses: (addresses || []).filter(Boolean),
    };
    if (await this._detect() === 'local') {
      const list = this._local();
      wallet.id = 'cw_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
      list.push(wallet);
      this._persistLocal(list);
      return wallet;
    }
    const uid = await userId();
    const { data, error } = await sb.from('crypto_wallets').insert({ user_id: uid, ...wallet }).select().single();
    if (error) throw new Error(error.message);
    return this._normalize(data);
  },

  async addAddress(id, addr) {
    const wallets = await this.getAll();
    const w = wallets.find(x => x.id === id);
    if (!w || w.addresses.includes(addr)) return w;
    const addresses = [...w.addresses, addr];
    if (await this._detect() === 'local') {
      const list = this._local();
      const lw = list.find(x => x.id === id);
      if (lw) { lw.addresses = addresses; this._persistLocal(list); }
      return lw && this._normalize(lw);
    }
    const { error } = await sb.from('crypto_wallets').update({ addresses }).eq('id', id);
    if (error) throw new Error(error.message);
    return { ...w, addresses };
  },

  async update(id, patch) {
    if (await this._detect() === 'local') {
      const list = this._local();
      const w = list.find(x => x.id === id);
      if (w) { Object.assign(w, patch); this._persistLocal(list); }
      return w && this._normalize(w);
    }
    const row = {};
    if (patch.label     !== undefined) row.label     = patch.label;
    if (patch.addresses !== undefined) row.addresses = patch.addresses;
    const { data, error } = await sb.from('crypto_wallets').update(row).eq('id', id).select().single();
    if (error) throw new Error(error.message);
    return this._normalize(data);
  },

  async remove(id) {
    try { localStorage.removeItem(CryptoBalances._snapKey); } catch (_) {}   /* don't flash a removed wallet */
    if (await this._detect() === 'local') {
      this._persistLocal(this._local().filter(w => w.id !== id));
      return;
    }
    const { error } = await sb.from('crypto_wallets').delete().eq('id', id);
    if (error) throw new Error(error.message);
  },
};

/* Export for Node-based unit tests. Harmless in the browser, where there is
   no `module` and these stay globals. */
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { CryptoBalances, CHAINS, CryptoStore };
}
