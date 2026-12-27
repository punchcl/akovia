const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { dict, THAI, translateTemplate, translator, pickLanguage } = require('../src/i18n');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
// Every Thai text on the site. value = true when customers or shops can see it, not only the admin.
function collect() {
  const keys = new Map();
  const add = (k, open) => keys.set(k, keys.get(k) || open);
  for (const f of fs.readdirSync(path.join(root, 'views'), { recursive: true })) {
    if (f.endsWith('.ejs')) translateTemplate(read('views/' + f), (k) => { add(k, !f.startsWith('admin')); return k; });
  }
  for (const f of ['app', 'auth', 'db', 'form', 'market', 'uploads', 'routes/public', 'routes/seller', 'routes/admin']) {
    for (const [, a, b] of read(`src/${f}.js`).matchAll(/'([^'\n]*)'|`([^`]*)`/g)) if (THAI.test(a ?? b)) add(a ?? b, f !== 'routes/admin');
  }
  for (const k of ['คำขอนี้ไม่ได้มาจากเว็บไซต์ของเรา', 'คำขอไม่ถูกต้อง', 'ไม่พบรูป', 'ไทย']) keys.delete(k); // plain responses, never on a page
  for (const k of ['กรุงเทพมหานคร', 'กรุงเทพ', 'กรุงเทพฯ', 'กทม', 'กทม.']) keys.delete(k); // stored province names
  return keys;
}
module.exports = { collect };

const slots = (s) => [...s.matchAll(/\{\d\}/g)].map(String).sort().join();
for (const lang of Object.keys(dict)) {
  test(`${lang} covers the site`, () => {
    const keys = collect();
    assert.deepEqual([...keys].filter(([k, open]) => (open || lang === 'en') && !dict[lang][k]).map(([k]) => k), [], 'missing');
    assert.deepEqual(Object.keys(dict[lang]).filter((k) => !keys.has(k)), [], 'no longer used');
    assert.deepEqual(Object.entries(dict[lang]).filter(([k, v]) => slots(k) !== slots(v) || THAI.test(v)), [], 'bad entry');
  });
}
test('sentences keep their values, and values keep their escaping', () => {
  const out = translateTemplate('<p title="สวัสดี <%= a %>">มี <%= n %> ชิ้น<% if (x) { %> หมด<% } %></p>', (k) => ({ 'มี {0} ชิ้น': '{0} left', 'สวัสดี {0}': 'Hi {0}', หมด: 'gone' })[k]);
  assert.equal(out, '<p title="Hi <%= a %>"><%= n %> left<% if (x) { %> gone<% } %></p>');
  assert.equal(translator('th')('กรุณากรอก{0}', 'ชื่อ'), 'กรุณากรอกชื่อ');
  assert.equal(pickLanguage('ja'), 'ja');
  assert.equal(pickLanguage(undefined), 'th');
  assert.equal(pickLanguage('constructor'), 'th');
});
