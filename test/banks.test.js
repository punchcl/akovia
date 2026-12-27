const { test } = require('node:test');
const assert = require('node:assert/strict');
const { shopFields } = require('../src/form');
const { BANKS } = require('../src/banks');

const form = (bank_name) => ({ name: 'ร้าน', province: 'กรุงเทพ', phone: '0812345678', bank_name, bank_account: '1234567890', bank_holder: 'ก' });
test('a shop can only be paid to a listed bank', () => {
  const names = BANKS.flatMap((g) => g.banks.map(([th]) => th));
  assert.equal(new Set(names).size, names.length);
  for (const n of names) assert.equal(shopFields(form(n)).bank_name, n);
  for (const bad of ['', undefined, 'ธนาคารปลอม']) assert.throws(() => shopFields(form(bad)), /กรุณาเลือกธนาคารจากรายการ/);
});
