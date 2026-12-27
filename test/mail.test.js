const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
delete process.env.DATABASE_URL;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-'));
const { db, migrate } = require('../src/db');
const { createUser } = require('../src/auth');
const { notify } = require('../src/notify');
const mail = require('../src/mail');
const { setSetting } = require('../src/market');

let sent = [], fail = false;
before(async () => {
  global.fetch = async (url, o) => {
    if (fail) return { ok: false, status: 401, json: async () => ({ message: 'Key not found' }) };
    sent.push({ url, key: o.headers['api-key'], ...JSON.parse(o.body) });
    return { ok: true };
  };
  await migrate();
  for (const n of ['a', 'b']) await createUser({ email: n + '@x.test', name: n, password: 'password1' });
});
after(async () => { await db.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true }); });
const error = async () => (await db.get("SELECT value FROM settings WHERE key = 'mail_error'")).value;

test('every notification is emailed once to its own reader, and kept when sending fails', async () => {
  await notify([1], '/x', 'ร้าน {0}', 'before setup');
  await mail.flush();
  await setSetting('brevo_key', 'k'); await setSetting('mail_from', 'shop@x.test');
  await mail.flush();
  assert.equal(sent.length, 0, 'news from before email was set up is not sent');

  await notify([1, 2, 2], '/orders/A', 'ร้าน {0}', '<b>');
  fail = true; await mail.flush();
  assert.equal(await error(), 'Key not found');
  fail = false; await mail.flush(); await mail.flush();
  assert.deepEqual(sent.map((s) => s.to), [[{ email: 'a@x.test' }], [{ email: 'b@x.test' }]]);
  assert.equal(sent[0].subject, 'ร้าน <b>');
  assert.ok(!sent[0].htmlContent.includes('<b>') && sent[0].htmlContent.includes('/orders/A'));
  assert.equal(await error(), '');

  await db.tx(async () => { await notify([1], '/x', 'x'); throw new Error('undone'); }).catch(() => {});
  await mail.flush();
  assert.equal(sent.length, 2, 'a change that was undone sends nothing');
});
