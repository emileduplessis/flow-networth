/* ============================================================
   Unit tests for Market (scripts/data/market.js): candle maths, the
   "what if" calculator, and the market types of the /api/crypto proxy.

   Run:  node --test tests/      (or: npm test)
   ============================================================ */

const test = require('node:test');
const assert = require('node:assert/strict');
const { Market } = require('../scripts/data/market.js');
const handler = require('../api/crypto.js');

const DAY = 86400;

test('applyPrice updates the newest candle, and starts a new one when due', () => {
  const c = [{ t: 0, o: 1, h: 1, l: 1, c: 1 }, { t: 60, o: 10, h: 12, l: 9, c: 11 }];
  const same = Market.applyPrice(c, 14, 60, 90 * 1000);
  assert.deepEqual(same.at(-1), { t: 60, o: 10, h: 14, l: 9, c: 14 });
  const next = Market.applyPrice(same, 8, 60, 125 * 1000);
  assert.equal(next.length, 2);
  assert.deepEqual(next.at(-1), { t: 120, o: 14, h: 14, l: 8, c: 8 });
});

test('group merges candles from the newest end', () => {
  const c = [1, 2, 3, 4, 5].map(n => ({ t: n, o: n, h: n + 10, l: n - 1, c: n + 0.5 }));
  assert.deepEqual(Market.group(c, 2), [
    { t: 1, o: 1, h: 11, l: 0, c: 1.5 },
    { t: 2, o: 2, h: 13, l: 1, c: 3.5 },
    { t: 4, o: 4, h: 15, l: 3, c: 5.5 },
  ]);
});

test('backtest: one purchase and repeated purchases', () => {
  const days = Array.from({ length: 15 }, (_, i) => ({ t: i * DAY, c: i < 7 ? 10 : 20 }));
  assert.deepEqual(Market.backtest(days, 100, 0, 20), { invested: 100, coins: 10, value: 200, buys: 1, since: 0 });
  const weekly = Market.backtest(days, 100, 7, 20);      /* days 0, 7 and 14 */
  assert.equal(weekly.buys, 3);
  assert.equal(weekly.value, 400);
  assert.equal(Market.backtest(days, 0, 7, 20), null);
  assert.equal(Market.backtest([], 100, 7, 20), null);
});

test('backtest buys on the next available day when one is missing', () => {
  const days = [0, 1, 9, 14].map(d => ({ t: d * DAY, c: 10 }));
  assert.equal(Market.backtest(days, 10, 7, 10).buys, 3);   /* 0, 9 (for 7), 14 */
});

test('candle pages are contiguous and do not overlap', () => {
  const now = 1_800_000_123_000;
  const [s0, e0] = Market.pageWindow(60, 0, now), [, e1] = Market.pageWindow(60, 1, now);
  assert.equal((e0 - s0) / 60 + 1, 300);
  assert.equal(e1 + 60, s0);
  assert.equal(s0 % 60, 0);
});

/* ---- proxy ---- */
function call(query) {
  const urls = [];
  const real = global.fetch;
  global.fetch = async url => { urls.push(url); return { ok: true, json: async () => [] }; };
  const res = { code: 0, setHeader() {}, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  return handler({ query }, res).then(() => ({ urls, res })).finally(() => { global.fetch = real; });
}

test('proxy builds a candles request from checked values only', async () => {
  const { urls } = await call({ type: 'candles', pair: 'BTC-USD', granularity: '60', start: '60', end: '120' });
  assert.deepEqual(urls, ['https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=60&end=120']);
});

test('proxy refuses bad candle requests without contacting Coinbase', async () => {
  for (const bad of [
    { pair: '../accounts', granularity: '60', start: '60', end: '120' },
    { pair: 'BTC-USD', granularity: '61', start: '60', end: '120' },
    { pair: 'BTC-USD', granularity: '60', start: '0', end: '999999' },
    { pair: 'BTC-USD', granularity: '60', start: 'x', end: '120' },
  ]) {
    const { urls, res } = await call({ type: 'candles', ...bad });
    assert.equal(res.code, 400);
    assert.deepEqual(urls, []);
  }
});

test('proxy still serves prices as before', async () => {
  const { urls } = await call({ type: 'markets', vs: 'cad', ids: 'bitcoin,solana' });
  assert.match(urls[0], /^https:\/\/api\.coingecko\.com\/api\/v3\/coins\/markets\?vs_currency=cad&ids=bitcoin,solana/);
});
