const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
// Uses a throwaway in-process Postgres. Set TEST_DATABASE_URL (an EMPTY database) to test against a server.
delete process.env.DATABASE_URL;
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'market-'));
const { db, migrate } = require('../src/db');
const m = require('../src/market');
const { createUser } = require('../src/auth');
const { payload, crc16 } = require('../src/promptpay');
const app = require('../src/app');

let server, base;
const people = {};
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// A tiny browser: keeps cookies and sends Origin.
function client() {
  const jar = {};
  const go = async (method, url, body) => {
    const r = await fetch(base + url, { method, body, redirect: 'manual', headers: { 'accept-language': 'th', origin: base, cookie: Object.entries(jar).map((e) => e.join('=')).join('; ') } });
    for (const c of r.headers.getSetCookie()) { const [k, v] = c.split(';')[0].split('='); if (v) jar[k] = v; else delete jar[k]; }
    return { status: r.status, to: r.headers.get('location'), text: await r.text() };
  };
  return { get: (u) => go('GET', u), post: (u, b = {}) => go('POST', u, b instanceof FormData ? b : new URLSearchParams(b)) };
}
const slip = (buf = PNG) => { const f = new FormData(); f.set('image', new Blob([buf]), 'slip.png'); return f; };
const stock = async (id) => (await db.get('SELECT stock FROM products WHERE id = ?', id)).stock;
const lastOrder = () => db.get('SELECT * FROM orders ORDER BY id DESC LIMIT 1');
const partsOf = (id) => db.all('SELECT * FROM shop_orders WHERE order_id = ? ORDER BY shop_id', id);

before(async () => {
  await migrate();
  server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://localhost:${server.address().port}`;
  await createUser({ email: 'admin@x.test', name: 'A', password: 'password1', isAdmin: true });
  for (const n of ['s1', 's2', 'buyer', 'other']) {
    people[n] = client();
    assert.equal((await people[n].post('/register', { email: n + '@x.test', name: n, password: 'password1' })).status, 303);
  }
  people.admin = client();
  await people.admin.post('/login', { email: 'admin@x.test', password: 'password1' });
});
after(async () => { server.close(); await db.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true }); });

const shopForm = (name) => { const f = new FormData(); f.set('logo', new Blob([PNG]), 'l.png'); for (const [k, v] of Object.entries({ name, province: 'กรุงเทพมหานคร', address: '1 ถนนร้าน', postcode: '10110', phone: '0812345678', bank_name: 'ธนาคารกสิกรไทย', bank_account: '1234567890', bank_holder: 'ก' })) f.set(k, v); return f; };
const productForm = (name, price, qty, photos = 1) => { const f = new FormData(); for (let i = 0; i < photos; i++) f.append('images', new Blob([PNG]), 'a.png'); for (const [k, v] of Object.entries({ name, price, stock: qty, category_id: 1, shipping_fee: name === 'กีตาร์' ? '50' : '0', shipping_extra: '0', condition: 'new' })) f.set(k, v); return f; };

test('full journey: apply, approve, list, buy from two shops, pay, ship, receive, withdraw', async () => {
  const { s1, s2, buyer, other, admin } = people;
  await s1.post('/sell', shopForm('ร้านหนึ่ง'));
  await s2.post('/sell', shopForm('ร้านสอง'));
  assert.equal((await s1.get('/seller')).to, '/sell', 'pending shop has no back office');
  assert.equal((await s1.post('/admin/shops/1/status', { status: 'approved' })).status, 404, 'seller cannot approve themselves');
  await admin.post('/admin/shops/1/status', { status: 'approved', percent: '0' });
  assert.equal((await db.get('SELECT commission_bps FROM shops WHERE id = 1')).commission_bps, 0, 'the rate typed next to the approve button is kept');
  await admin.post('/admin/shops/1/commission', { percent: '' });
  await admin.post('/admin/shops/2/status', { status: 'approved' });
  await admin.post('/admin/shops/2/commission', { percent: '7.5' });

  assert.equal((await s1.post('/seller/products/new', productForm('กีตาร์', '999.99', '3'))).to, '/seller/products');
  await s2.post('/seller/products/new', productForm('กลอง', '2,000', '1'));
  assert.equal((await s2.post('/seller/products/1', productForm('แฮ็ก', '1', '1'))).status, 404, "cannot edit another shop's product");
  assert.match((await buyer.get('/products?q=กีตาร์')).text, /999\.99/);

  await buyer.post('/cart', { product_id: 1, qty: 2, mode: 'add' });
  await buyer.post('/cart', { product_id: 2, qty: 1, mode: 'add' });
  const address = { recipient: 'ข', phone: '0899999999', address: 'บ้าน', province: 'ตาก' };
  assert.match((await buyer.post('/checkout', { ...address, total: 1 })).text, /ราคาหรือจำนวนสินค้าเปลี่ยนไป/);
  const total = 199998 + 5000 + 200000;
  await buyer.post('/checkout', { ...address, total });
  const o = await lastOrder();
  assert.equal(o.total, total);
  assert.deepEqual([await stock(1), await stock(2)], [1, 0]);
  const [a, b] = await partsOf(o.id);
  assert.deepEqual([a.commission, a.net], [20000, 199998 - 20000 + 5000]); // 10% of 1,999.98, shipping untouched
  assert.deepEqual([b.commission, b.net], [15000, 185000]);
  assert.equal(a.commission + a.net + b.commission + b.net, total, 'nothing lost in the split');

  assert.equal((await other.get('/orders/' + o.code)).status, 404);
  await buyer.post(`/orders/${o.code}/slip`, slip(Buffer.from('<svg onload=alert(1)>')));
  assert.equal((await lastOrder()).payment_status, 'awaiting', 'non-image refused');
  await buyer.post(`/orders/${o.code}/slip`, slip());
  assert.equal((await other.get(`/orders/${o.code}/slip`)).status, 404, 'slips are private');
  assert.equal((await admin.get(`/orders/${o.code}/slip`)).status, 200);
  await s1.post(`/seller/orders/${a.id}/ship`, { carrier: 'Flash Express', tracking: 'y' });
  assert.equal((await partsOf(o.id))[0].status, 'awaiting', 'cannot ship before payment');
  const early = (await s1.get('/seller/orders')).text;
  assert.match(early, /ยืนยันคำสั่งซื้อ/, 'the shop sees the order as soon as the slip is in');
  assert.match(early, /0899999999/);
  assert.doesNotMatch(early, /name="tracking"/, 'but cannot ship yet');
  assert.match((await admin.get('/admin/orders')).text, /0899999999/);
  assert.equal((await s1.get(`/seller/orders/${a.id}/slip`)).status, 200);
  assert.equal((await s2.get(`/seller/orders/${a.id}/slip`)).status, 404, "a shop only sees slips for its own orders");
  await s2.post(`/seller/orders/${a.id}/confirm`);
  assert.equal((await partsOf(o.id))[0].status, 'awaiting', "a shop cannot accept another shop's part");
  await s1.post(`/seller/orders/${a.id}/confirm`);
  assert.deepEqual((await partsOf(o.id)).map((p) => p.status), ['to_ship', 'awaiting']);
  assert.equal((await lastOrder()).payment_status, 'review', 'waits for the other shop');
  await s2.post(`/seller/orders/${b.id}/reject`, { note: 'x' });
  assert.equal((await lastOrder()).payment_status, 'review', 'too late to send the slip back');
  await s2.post(`/seller/orders/${b.id}/confirm`);
  assert.equal((await lastOrder()).payment_status, 'paid');
  await s1.post(`/seller/orders/${a.id}/ship`, { carrier: 'x', tracking: 'y' });
  assert.equal((await partsOf(o.id))[0].status, 'to_ship', 'unknown carrier refused');
  assert.match((await s1.get('/seller/orders')).text, /name="tracking"/);
  await s2.post(`/seller/orders/${a.id}/ship`, { carrier: 'Flash Express', tracking: 'y' });
  assert.equal((await partsOf(o.id))[0].status, 'to_ship', "cannot ship another shop's parcel");
  await s1.post(`/seller/orders/${a.id}/ship`, { carrier: 'Flash Express', tracking: 'y' });

  await s1.post('/seller/payouts');
  assert.equal((await db.get('SELECT COUNT(*) n FROM payouts')).n, 0, 'no withdrawal before delivery');
  await other.post(`/orders/${o.code}/${a.id}/received`);
  assert.equal((await partsOf(o.id))[0].status, 'shipped');
  await buyer.post(`/orders/${o.code}/${a.id}/received`);
  await s1.post('/seller/payouts');
  await s1.post('/seller/payouts');
  const payouts = await db.all('SELECT * FROM payouts');
  assert.equal(payouts.length, 1, 'cannot withdraw twice');
  assert.equal(payouts[0].amount, a.net);
  await admin.post('/admin/payouts/1/paid', { reference: 'REF' });
  assert.equal((await db.get('SELECT status FROM payouts')).status, 'paid');

  await admin.post(`/admin/parts/${b.id}/refund`);
  assert.equal((await partsOf(o.id))[1].status, 'refunded');
  assert.equal(await stock(2), 1);
});

test('everyone involved is told, once, and only about their own business', async () => {
  const list = async (who) => (await db.all('SELECT n.message, n.args FROM notifications n JOIN users u ON u.id = n.user_id WHERE u.email = ? ORDER BY n.id', who + '@x.test')).map((n) => JSON.parse(n.args).reduce((s, a, i) => s.replace(`{${i}}`, a), n.message).replace(/AK\w{10}/g, 'AK'));
  assert.deepEqual(await list('admin'), ['มีร้านใหม่สมัคร: ร้านหนึ่ง รออนุมัติ', 'มีร้านใหม่สมัคร: ร้านสอง รออนุมัติ', 'มีคำสั่งซื้อใหม่ AK รอลูกค้าชำระเงิน', 'มีสลิปใหม่ คำสั่งซื้อ AK รอร้านยืนยัน', 'ร้าน ร้านหนึ่ง ขอถอนเงิน']);
  assert.deepEqual(await list('s1'), ['ร้าน ร้านหนึ่ง ได้รับการอนุมัติแล้ว เริ่มลงสินค้าได้เลย', 'มีคนสั่งสินค้าของคุณ คำสั่งซื้อ AK กรุณาตรวจสลิปแล้วยืนยัน', 'คำสั่งซื้อ AK สำเร็จแล้ว ถอนเงินได้', 'โอนเงินเข้าบัญชีร้านของคุณแล้ว เลขอ้างอิง REF']);
  assert.deepEqual(await list('buyer'), ['ร้านหนึ่ง ยืนยันคำสั่งซื้อ AK แล้ว กำลังเตรียมจัดส่ง', 'ร้านสอง ยืนยันคำสั่งซื้อ AK แล้ว กำลังเตรียมจัดส่ง', 'ร้านหนึ่ง จัดส่งคำสั่งซื้อ AK แล้ว เลขพัสดุ y', 'คืนเงินคำสั่งซื้อ AK แล้ว']);
  assert.deepEqual(await list('other'), []);
  const { buyer } = people;
  assert.equal((await buyer.get('/notifications/count')).text, '4');
  assert.match((await buyer.get('/notifications')).text, /เลขพัสดุ y/);
  assert.equal((await buyer.get('/notifications/count')).text, '0', 'reading them clears the count');
  assert.equal((await client().get('/notifications/count')).text, '0');
  assert.equal((await client().get('/notifications')).status, 302);
});

test('commission rate is frozen on existing orders', async () => {
  const buyer = (await db.get("SELECT id FROM users WHERE email = 'buyer@x.test'")).id;
  const cart = new Map([[1, 1]]);
  await m.placeOrder(buyer, cart, { recipient: 'x', phone: 'x', address: 'x' }, (await m.priceCart(cart)).total);
  const o = await lastOrder();
  await m.setSetting('commission_bps', 5000);
  assert.equal((await partsOf(o.id))[0].commission_bps, 1000);
  await m.setSetting('commission_bps', 1000);
  assert.equal(await stock(1), 0);
  await assert.rejects(() => m.placeOrder(buyer, cart, {}, 1), m.UserError);
  await m.sweep(Date.now() + 25 * 3600e3);
  assert.equal((await lastOrder()).payment_status, 'cancelled', 'unpaid orders expire');
  assert.equal(await stock(1), 1, 'and give the stock back');
});

test('disputed orders are held until the admin decides', async () => {
  const buyer = (await db.get("SELECT id FROM users WHERE email = 'buyer@x.test'")).id;
  const cart = new Map([[1, 1]]);
  await m.placeOrder(buyer, cart, { recipient: 'x', phone: 'x', address: 'x' }, (await m.priceCart(cart)).total);
  const o = await lastOrder();
  await m.attachSlip(o.id, 'x.png'); await m.confirmPayment(o.id);
  const [p] = await partsOf(o.id);
  await m.ship(p.id, p.shop_id, 'c', 't'); await m.dispute(p.id, 'พัง');
  await m.sweep(Date.now() + 30 * 24 * 3600e3);
  assert.equal((await partsOf(o.id))[0].status, 'disputed');
  assert.equal((await m.balance(p.shop_id)).available, 0);
  await m.complete(p.id, 'disputed');
  assert.equal((await m.balance(p.shop_id)).available, p.net);
  await assert.rejects(() => m.refund(p.id), m.UserError);
});

test('a slip with no money behind it is never paid out', async () => {
  const { admin, s1, buyer } = people;
  const user = (await db.get("SELECT id FROM users WHERE email = 'buyer@x.test'")).id;
  await db.run('UPDATE products SET stock = 5 WHERE id = 1');
  const buy = async () => {
    const cart = new Map([[1, 1]]);
    await m.placeOrder(user, cart, { recipient: 'x', phone: 'x', address: 'x' }, (await m.priceCart(cart)).total);
    const o = await lastOrder();
    await m.attachSlip(o.id, 'x.png');
    const [p] = await partsOf(o.id);
    return { o, p };
  };
  const finish = async ({ p }) => { await m.confirmPart(p.id, 1); await m.ship(p.id, 1, 'c', 't'); await m.complete(p.id, 'shipped'); };
  const back = await buy();
  await s1.post(`/seller/orders/${back.p.id}/reject`, { note: 'ยอดไม่ตรง' });
  assert.equal((await lastOrder()).payment_status, 'awaiting', 'the shop can ask for a new slip');
  await m.cancelUnpaid(back.o.id);

  const start = (await m.balance(1)).available;
  const good = await buy(); await finish(good);
  const fake = await buy(); await finish(fake);
  await m.requestPayout(1);
  const pay = () => db.get("SELECT * FROM payouts WHERE status = 'requested'");
  assert.equal((await pay()).amount, start + good.p.net + fake.p.net);
  assert.match((await admin.get('/admin/payouts')).text, new RegExp(fake.o.code));
  await s1.post(`/admin/orders/${fake.o.id}/missing`);
  await admin.post(`/admin/orders/${fake.o.id}/missing`, { back: 'payouts' });
  assert.equal((await pay()).amount, start + good.p.net, 'taken out of the withdrawal');
  assert.deepEqual([(await m.balance(1)).available, (await m.balance(1)).missing], [0, fake.p.net]);
  await assert.rejects(() => m.requestPayout(1), m.UserError);
  await m.markPayoutPaid((await pay()).id, 'R2');
  await assert.rejects(() => m.setMoneyMissing(good.o.id, true), m.UserError, 'too late once paid');
  await admin.post(`/admin/orders/${fake.o.id}/found`);
  assert.equal((await m.balance(1)).available, fake.p.net, 'and back when the money turns up');
  await db.run('UPDATE products SET stock = 1 WHERE id = 1');
  assert.equal((await buyer.post(`/admin/orders/${good.o.id}/missing`)).status, 404);
});

test('shipping follows the province, and further pieces of the same product', async () => {
  const { s1, buyer, other } = people;
  const f = productForm('กลองใหญ่', '100', '9');
  for (const [k, v] of Object.entries({ shipping_fee: '100', shipping_extra: '', 'rate:Chiang Mai': '80', 'rate:Yala': '250.50', 'rate:Nowhere': '1' })) f.set(k, v);
  await s1.post('/seller/products/new', f);
  const p = await db.get('SELECT * FROM products ORDER BY id DESC LIMIT 1');
  assert.deepEqual(JSON.parse(p.shipping_rates), { เชียงใหม่: 8000, ยะลา: 25050 });
  const fee = async (qty, province) => (await m.priceCart(new Map([[p.id, qty]]), province)).shipping;
  assert.deepEqual([await fee(1), await fee(2), await fee(1, 'ตาก'), await fee(3, 'เชียงใหม่')], [10000, 20000, 10000, 24000]);
  await db.run('UPDATE products SET shipping_extra = 1000 WHERE id = ?', p.id);
  assert.equal(await fee(3, 'ยะลา'), 27050);
  await db.run('UPDATE products SET shipping_extra = 0 WHERE id = ?', p.id);
  assert.equal(await fee(3), 10000);
  assert.match((await s1.get('/seller/products/new')).text, /name="rate:Yala" inputmode="decimal" value="250.5"/, 'the next product starts with the same fees');
  assert.match((await buyer.get('/products/' + p.id)).text, /฿80–฿250.5/);

  await other.post('/cart', { product_id: p.id, qty: 1, mode: 'add' });
  const to = { recipient: 'ข', phone: '0899999999', address: 'บ้าน', province: 'ยะลา' };
  const quote = (await other.post('/checkout/quote', to)).text;
  assert.match(quote, /name="total" value="35050"/);
  assert.match(quote, /method="post" action="\/checkout"/, 'the order button on this page places the order');
  assert.match((await other.post('/checkout', { ...to, total: 20000 })).text, /ราคาหรือจำนวนสินค้าเปลี่ยนไป/, 'a total for another province is refused');
  assert.match((await other.post('/checkout', { ...to, province: 'ปลอม', total: 20000 })).text, /กรุณาเลือกจังหวัด/);
  await other.post('/checkout', { ...to, total: 35050 });
  const o = await lastOrder();
  assert.deepEqual([o.total, o.address], [35050, 'บ้าน\nยะลา']);
  await m.cancelUnpaid(o.id);
  await db.run('UPDATE products SET active = 0 WHERE id = ?', p.id);
});

test('pins are optional, stay in Thailand, and open in Google Maps', async () => {
  const { s1, buyer, other } = people;
  const link = 'https://www.google.com/maps/search/?api=1&amp;query=13.756300%2C100.501800';
  const save = (pin) => { const f = shopForm('ร้านหนึ่ง'); f.set('pin', pin); return s1.post('/seller/settings', f); };
  assert.ok(!(await buyer.get('/shops/1')).text.includes('google.com/maps'));
  for (const bad of ['48.8566,2.3522', '35.676200,139.650300', '"><script>', '13.7']) assert.match((await save(bad)).text, /หมุดต้องอยู่ในประเทศไทย/);
  assert.equal((await save('13.756300,100.501800')).status, 303);
  assert.ok((await buyer.get('/shops/1')).text.includes(link));
  assert.match((await s1.get('/seller/settings')).text, /name="pin" value="13.756300,100.501800"/);

  const p = await db.get('SELECT * FROM products WHERE shop_id = 1 AND active = 1 ORDER BY id LIMIT 1');
  await db.run('UPDATE products SET stock = stock + 1 WHERE id = ?', p.id);
  await other.post('/cart', { product_id: p.id, qty: 1, mode: 'add' });
  const to = { recipient: 'ข', phone: '0899999999', address: 'บ้าน', province: 'ตาก', pin: '13.756300,100.501800' };
  const quote = (await other.post('/checkout/quote', to)).text;
  assert.match(quote, /name="pin" value="13.756300,100.501800"/, 'kept when the province changes');
  await other.post('/checkout', { ...to, total: /name="total" value="(\d+)"/.exec(quote)[1] });
  const o = await lastOrder();
  assert.equal(o.pin, to.pin);
  assert.ok((await other.get('/orders/' + o.code)).text.includes(link));
  await other.post(`/orders/${o.code}/slip`, slip());
  assert.ok((await s1.get('/seller/orders')).text.includes(link));
  await m.rejectPayment(o.id);
  await m.cancelUnpaid(o.id);
});

test('a shop page shows its address and logo, never its phone or bank', async () => {
  const { s1, buyer } = people;
  const page = (await buyer.get('/shops/1')).text;
  assert.match(page, /1 ถนนร้าน กรุงเทพมหานคร 10110/);
  assert.match(page, /class="logo big" src="\/uploads\//);
  assert.ok(!page.includes('0812345678') && !page.includes('1234567890'));
  const logo = async () => (await db.get('SELECT logo FROM shops WHERE id = 1')).logo;
  const before = await logo();
  const f = shopForm('ร้านหนึ่ง'); f.delete('logo');
  assert.equal((await s1.post('/seller/settings', f)).status, 303);
  assert.equal(await logo(), before, 'kept when no new file is sent');
  await s1.post('/seller/settings', shopForm('ร้านหนึ่ง'));
  assert.notEqual(await logo(), before);
  assert.equal((await buyer.get(before)).status, 404, 'the old file is gone');
  const bad = shopForm('ร้านสาม'); bad.delete('logo');
  assert.match((await buyer.post('/sell', bad)).text, /กรุณาใส่โลโก้ร้านหรือรูปผู้ขาย/);
});

test('simultaneous buyers and withdrawals', async () => {
  const buyer = (await db.get("SELECT id FROM users WHERE email = 'buyer@x.test'")).id;
  const cart = new Map([[2, 1]]); // one left
  const { total } = await m.priceCart(cart);
  const tries = await Promise.allSettled(Array.from({ length: 6 }, () => m.placeOrder(buyer, cart, { recipient: 'x', phone: 'x', address: 'x' }, total)));
  assert.equal(tries.filter((t) => t.status === 'fulfilled').length, 1, 'the last item sells once');
  assert.equal(await stock(2), 0);
  const { available } = await m.balance(1);
  assert.ok(available > 0);
  const before = (await db.get('SELECT COALESCE(SUM(amount), 0) AS n FROM payouts')).n;
  const asks = await Promise.allSettled(Array.from({ length: 6 }, () => m.requestPayout(1)));
  assert.equal(asks.filter((t) => t.status === 'fulfilled').length, 1);
  assert.equal((await db.get('SELECT SUM(amount) AS n FROM payouts')).n - before, available);
});

test('product photos are stored and served, slips are not public', async () => {
  const { s1 } = people;
  const latest = () => db.get('SELECT id, name, images FROM products ORDER BY id DESC LIMIT 1');
  const count = async () => (await db.get("SELECT COUNT(*) AS n FROM files WHERE kind = 'product'")).n;
  const start = await count();
  assert.match((await s1.post('/seller/products/new', productForm('ไม่มีรูป', '10', '1', 0))).text, /อย่างน้อย 1 รูป/);
  assert.match((await s1.post('/seller/products/new', productForm('หกรูป', '10', '1', 6))).text, /ไม่เกิน 5 รูป/);
  assert.equal(await count(), start, 'refused forms store nothing');
  assert.equal((await s1.post('/seller/products/new', productForm('มีรูป', '10', '1', 3))).status, 303);
  const { id, images } = await latest();
  assert.equal(images.length, 3);
  const r = await fetch(base + images[0]);
  assert.equal(r.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG);

  const edit = productForm('แก้แล้ว', '10', '1', 1); // drop the first, make the third the cover, add one
  edit.append('keep', images[1]); edit.append('keep', images[2]); edit.append('keep', '/uploads/not-mine.png'); edit.set('cover', images[2]);
  await s1.post('/seller/products/' + id, edit);
  const after = await latest();
  assert.deepEqual(after.images.slice(0, 2), [images[2], images[1]]);
  assert.equal(after.images.length, 3);
  assert.equal(await count(), start + 3, 'the dropped photo is deleted');
  const none = productForm('ลบหมด', '10', '1', 0);
  assert.match((await s1.post('/seller/products/' + id, none)).text, /อย่างน้อย 1 รูป/);
  assert.equal((await latest()).name, 'แก้แล้ว');
  const { slip: name } = await db.get("SELECT slip FROM orders WHERE slip LIKE '%.png' AND slip <> 'x.png' LIMIT 1");
  assert.equal((await fetch(base + '/uploads/' + name)).status, 404);
});

test('every page renders', async () => {
  for (const [who, urls] of Object.entries({
    buyer: ['/', '/products', '/products?cat=guitar&condition=new&min=1&max=99999&sort=cheap', '/products/1', '/shops/1', '/cart', '/orders', '/sell', '/notifications'],
    s1: ['/seller', '/seller/orders', '/seller/products', '/seller/products/new', '/seller/products/1', '/seller/payouts', '/seller/settings'],
    admin: ['/admin', '/admin/orders', '/admin/partners', '/admin/shops', '/admin/payouts', '/admin/settings'],
  })) for (const u of urls) assert.equal((await people[who].get(u)).status, 200, u);
  assert.equal((await people.buyer.get('/admin')).status, 404);
  assert.equal((await people.s1.get('/admin/partners')).status, 404, 'contact details are for the admin only');
  const partners = (await people.admin.get('/admin/partners')).text;
  assert.match(partners, /<strong>2<\/strong>/);
  assert.match(partners, /mailto:s1@x\.test/);
  assert.equal((await people.buyer.get('/nope')).status, 404);
  assert.equal((await people.buyer.get('/products/abc')).status, 404);
  assert.equal((await people.buyer.get('/trust')).status, 200);
});

test('language: remembered, applied to errors, safe redirect', async () => {
  const c = client();
  assert.equal((await c.get('/lang?set=es&next=/login')).to, '/login');
  assert.equal((await c.get('/lang?set=xx&next=//evil.test')).to, '/');
  assert.match((await c.get('/')).text, /<html lang="es">[\s\S]*Añadir|<html lang="es">[\s\S]*Guitarras y bajos/);
  assert.match((await c.post('/login', { email: 'no@x.test', password: 'x' })).text, /Correo o contraseña incorrectos/);
  assert.match((await c.post('/register', { email: 'bad', name: 'x', password: 'password1' })).text, /no es válido/);
});

test('cross-site posts and open redirects are refused', async () => {
  const r = await fetch(base + '/logout', { method: 'POST', headers: { origin: 'https://evil.test' } });
  assert.equal(r.status, 403);
  assert.equal((await client().post('/login', { email: 'buyer@x.test', password: 'password1', next: '//evil.test' })).to, '/');
});

test('PromptPay payload', () => {
  assert.equal(crc16('123456789'), '29B1');
  const p = payload('0812345678', 12345);
  assert.ok(p.startsWith('00020101021229370016A0000006770101110113006681234567853037645406123.455802TH6304'));
  assert.equal(p.slice(-4), crc16(p.slice(0, -4)));
});
