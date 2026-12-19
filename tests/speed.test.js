/* ============================================================
   Loading speed: pages share database reads instead of repeating
   them, and the Vercel step stamps every local script and style.
   ============================================================ */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const UID = 'user-1';

/* a tiny database that records what it is asked */
const saved = new Map();
global.localStorage = {
  getItem: k => (saved.has(k) ? saved.get(k) : null),
  setItem: (k, v) => saved.set(k, String(v)),
  removeItem: k => saved.delete(k),
};
global.SupaAuth = { getUser: async () => ({ id: UID }) };
let asked = [], rows = {}, fail = null;
global.sb = {
  from(table) {
    const ops = [];
    const chain = new Proxy({}, {
      get(_, name) {
        if (name === 'then') return (res, rej) => {
          asked.push(`${table}:${ops.map(o => o[0]).join('.')}`);
          const one = ops.some(o => o[0] === 'single' || o[0] === 'maybeSingle');
          const data = rows[table] || [];
          return new Promise(r => setTimeout(r, 5))
            .then(() => (fail ? { data: null, error: { message: fail } } : { data: one ? data[0] || null : data, error: null }))
            .then(res, rej);
        };
        return (...args) => { ops.push([name, args]); return chain; };
      },
    });
    return chain;
  },
};

const { TransactionStore, AccountStore, ShiftStore, SettingsStore } = require('../scripts/data/store.js');

test.beforeEach(async () => {
  fail = null;
  rows = {
    transactions: [{ id: 't1', date: '2026-01-01', amount: 5, type: 'expense', created_at: '2026-01-01' }],
    accounts: [{ id: 'a1', name: 'Bank' }],
    shifts: [{ id: 's1', date: '2026-01-01', hours: 4 }],
    user_settings: [{ user_id: UID, currency: 'CAD' }],
  };
  await TransactionStore.delete('none');   /* a write drops every shared read */
  SettingsStore._invalidate();
  asked = [];
});

test('the same list asked for twice is one request, and each caller gets its own copy', async () => {
  const [a, b] = await Promise.all([TransactionStore.getAll(), TransactionStore.query({ type: '', search: '' })]);
  assert.equal(asked.length, 1);
  a[0].amount = 99;
  assert.equal(b[0].amount, 5);
  assert.equal((await TransactionStore.getAll())[0].amount, 5);
});

test('different filters are different requests', async () => {
  await Promise.all([TransactionStore.query({ type: 'income' }), TransactionStore.query({ type: 'expense' })]);
  assert.equal(asked.length, 2);
});

test('a change shows on the next read', async () => {
  await TransactionStore.getAll();
  rows.transactions = [];
  await TransactionStore.delete('t1');
  assert.deepEqual(await TransactionStore.getAll(), []);
});

test('a read that started before a change is not reused after it', async () => {
  const early = AccountStore.getAll();
  await AccountStore.delete('a1');
  rows.accounts = [];
  await early;
  assert.deepEqual(await AccountStore.getAll(), []);
});

test('a failed read is not kept', async () => {
  fail = 'offline';
  await assert.rejects(TransactionStore.query({ type: 'income' }), /offline/);
  fail = null;
  assert.equal((await TransactionStore.query({ type: 'income' })).length, 1);
});

test('settings asked for at the same time are one request', async () => {
  await Promise.all([SettingsStore._load(), SettingsStore._load()]);
  assert.equal(asked.length, 1);
});

test('the table check is remembered for this account only', async () => {
  const checks = () => asked.filter(q => q === 'shifts:select.limit').length;
  ShiftStore._mode = null;
  await ShiftStore.getAll();
  assert.equal(checks(), 1);

  ShiftStore._mode = null;               /* the next page */
  await ShiftStore.getAll();
  assert.equal(checks(), 1);

  saved.set('pf_has_table_shifts', 'someone-else');
  ShiftStore._mode = null;
  await ShiftStore.getAll();
  assert.equal(checks(), 2);
});

test('stamping covers every local script and style, and refuses to edit the working files', () => {
  const tool = path.join(ROOT, 'tools', 'stamp-assets.mjs');
  const env = { ...process.env };
  delete env.VERCEL;
  assert.equal(spawnSync(process.execPath, [tool], { cwd: ROOT, env }).status, 1);

  const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'flow-stamp-'));
  try {
    for (const name of fs.readdirSync(ROOT)) {
      if (/\.html$|^(sw\.js|pages|guides|scripts|styles)$/.test(name)) {
        fs.cpSync(path.join(ROOT, name), path.join(copy, name), { recursive: true });
      }
    }
    execFileSync(process.execPath, [tool, '--root', copy], { env });
    const read = f => fs.readFileSync(path.join(copy, f), 'utf8');
    const files = ['dashboard.html', 'login.html', 'index.html', 'sw.js', 'scripts/components/nav.js',
      ...fs.readdirSync(path.join(copy, 'pages')).map(f => 'pages/' + f)];
    for (const f of files) {
      assert.doesNotMatch(read(f), /["'](?:\.\.\/|\/)?(?:scripts|styles)\/[^"'?]+\.(?:js|css)["']/, `${f} has an unstamped file`);
    }
    assert.match(read('sw.js'), /CACHE_VERSION = 'pf-v\d+-[0-9a-f]{8}'/);
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
  }
});
