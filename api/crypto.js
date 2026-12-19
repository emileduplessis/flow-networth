/* ============================================================
   api/crypto.js — Vercel serverless proxy for CoinGecko and public
   market data (Coinbase candles + USD rates, Fear & Greed index).
   The browser calling CoinGecko directly hit CORS failures and a
   429 rate-limit storm (each user, each page, fresh calls). This
   proxies those two endpoints server-side with an in-memory cache
   plus CDN cache headers, so the whole site shares a handful of
   upstream calls. Same-origin, so no CORS in the browser.

   Query:
     ?type=markets&vs=cad&ids=bitcoin,solana
     ?type=chart&coin=bitcoin&vs=cad&days=1
     ?type=candles&pair=BTC-USD&granularity=60&start=…&end=…  (epoch s)
     ?type=rates
     ?type=mood
   ============================================================ */

const CACHE = new Map();                 // url -> { ts, data }
const MAXAGE = { markets: 60, chart: 600, candles: 30, rates: 3600, mood: 1800 };   /* seconds */
const CACHE_MAX = 400;                   // entries; oldest go first
const CANDLE_STEPS = new Set([60, 300, 900, 3600, 21600, 86400]);

/* Only well-formed values reach the Coinbase URL; null = bad request. */
function candlesUrl(q) {
  const pair = String(q.pair || ''), step = Number(q.granularity), start = Number(q.start), end = Number(q.end);
  if (!/^[A-Z]{2,6}-USD$/.test(pair) || !CANDLE_STEPS.has(step)) return null;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || (end - start) / step > 300) return null;
  return `https://api.exchange.coinbase.com/products/${pair}/candles?granularity=${step}&start=${start}&end=${end}`;
}

module.exports = async (req, res) => {
  const q = req.query || {};
  const type = Object.hasOwn(MAXAGE, String(q.type)) ? String(q.type) : 'markets';
  const vs   = String(q.vs || 'usd').toLowerCase().replace(/[^a-z]/g, '').slice(0, 8) || 'usd';

  let url;
  if (type === 'candles') {
    url = candlesUrl(q);
    if (!url) { res.setHeader('Cache-Control', 'no-store'); return res.status(400).json({ error: 'bad candles request' }); }
  } else if (type === 'rates') {
    url = 'https://api.coinbase.com/v2/exchange-rates?currency=USD';
  } else if (type === 'mood') {
    url = 'https://api.alternative.me/fng/?limit=2';
  } else if (type === 'chart') {
    const coin = String(q.coin || 'bitcoin').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 40);
    const days = String(q.days || '1').replace(/[^0-9]/g, '').slice(0, 5) || '1';
    url = `https://api.coingecko.com/api/v3/coins/${coin}/market_chart?vs_currency=${vs}&days=${days}`;
  } else {
    const ids = String(q.ids || 'bitcoin,solana').toLowerCase().replace(/[^a-z0-9,-]/g, '').slice(0, 200);
    url = `https://api.coingecko.com/api/v3/coins/markets?vs_currency=${vs}&ids=${ids}&sparkline=true&price_change_percentage=24h`;
  }

  const sMaxAge = MAXAGE[type];
  const hit = CACHE.get(url);
  const fresh = hit && (Date.now() - hit.ts < sMaxAge * 1000);

  if (fresh) {
    res.setHeader('Cache-Control', `public, s-maxage=${sMaxAge}, stale-while-revalidate=${type === 'candles' ? 30 : sMaxAge * 6}`);
    res.setHeader('X-Cache', 'HIT');
    return res.status(200).json(hit.data);
  }

  try {
    const upstream = await fetch(url, { headers: { accept: 'application/json' } });
    if (!upstream.ok) {
      if (hit) { res.setHeader('X-Cache', 'STALE'); return res.status(200).json(hit.data); }
      res.setHeader('Cache-Control', 'no-store');
      return res.status(upstream.status === 429 ? 429 : 502).json({ error: `upstream ${upstream.status}` });
    }
    const data = await upstream.json();
    CACHE.delete(url);
    CACHE.set(url, { ts: Date.now(), data });
    if (CACHE.size > CACHE_MAX) CACHE.delete(CACHE.keys().next().value);
    res.setHeader('Cache-Control', `public, s-maxage=${sMaxAge}, stale-while-revalidate=${type === 'candles' ? 30 : sMaxAge * 6}`);
    res.setHeader('X-Cache', 'MISS');
    return res.status(200).json(data);
  } catch (err) {
    if (hit) { res.setHeader('X-Cache', 'STALE-ERR'); return res.status(200).json(hit.data); }
    res.setHeader('Cache-Control', 'no-store');
    return res.status(502).json({ error: String((err && err.message) || err) });
  }
};
