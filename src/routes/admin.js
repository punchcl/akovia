const router = require('express').Router();
const { db } = require('../db');
const m = require('../market');
const mail = require('../mail');
const auth = require('../auth');
const { text, need, hundredths } = require('../form');
const { isValidId } = require('../promptpay');

const { UserError } = m;
router.use(auth.requireAdmin);

router.get('/', async (req, res) => res.page('admin/home', 'ภาพรวมแพลตฟอร์ม', {
  t: await db.get(`SELECT COALESCE(SUM(subtotal),0) AS sales, COUNT(*) AS n,
    COALESCE(SUM(commission) FILTER (WHERE status = 'completed'),0) AS earned,
    COALESCE(SUM(commission) FILTER (WHERE status <> 'completed'),0) AS upcoming
    FROM shop_orders so JOIN orders o ON o.id = so.order_id WHERE status IN ('to_ship','shipped','disputed','completed') AND NOT o.money_missing`),
  todo: await db.get(`SELECT (SELECT COUNT(*) FROM orders WHERE payment_status='review') AS payments,
    (SELECT COUNT(*) FROM shops WHERE status='pending') AS shops,
    (SELECT COUNT(*) FROM payouts WHERE status='requested') AS payouts,
    (SELECT COUNT(*) FROM shop_orders WHERE status='disputed') AS disputes`),
  top: await db.all(`SELECT s.name, COUNT(*) AS n, SUM(so.subtotal) AS sales, SUM(so.commission) AS commission FROM shop_orders so JOIN shops s ON s.id = so.shop_id
    WHERE so.status IN ('to_ship','shipped','disputed','completed') GROUP BY s.id ORDER BY sales DESC LIMIT 10`),
  partners: (await db.get("SELECT COUNT(*) AS n FROM shops WHERE status = 'approved'")).n,
  cfg: await m.settings(),
}));

// Shops that sell with us, and how to reach them.
router.get('/partners', async (req, res) => res.page('admin/partners', 'พาร์ตเนอร์', {
  partners: await db.all(`SELECT s.id, s.name, s.province, s.phone, s.status, s.created_at, u.name AS owner, u.email,
    (SELECT COUNT(*) FROM products p WHERE p.shop_id = s.id AND p.active = 1) AS products,
    (SELECT COUNT(*) FROM shop_orders so WHERE so.shop_id = s.id AND so.status IN ('to_ship','shipped','disputed','completed')) AS orders
    FROM shops s JOIN users u ON u.id = s.owner_id WHERE s.status IN ('approved','suspended') ORDER BY s.status, s.name`),
}));

router.get('/shops', async (req, res) => res.page('admin/shops', 'ร้านค้า', {
  shops: await db.all("SELECT s.*, u.email FROM shops s JOIN users u ON u.id = s.owner_id ORDER BY s.status = 'pending' DESC, s.id DESC"), rate: await m.defaultRate(),
}));
// The commission box and the status buttons share one form, so whatever was typed is kept whichever button is pressed.
const saveRate = (id, percent) => db.run('UPDATE shops SET commission_bps = ? WHERE id = ?', text(percent) === '' ? null : hundredths(percent, 'เปอร์เซ็นต์', { max: 10000 }), id);
router.post('/shops/:id/status', async (req, res) => res.act('/admin/shops', 'อัปเดตสถานะร้านแล้ว', () => db.tx(async () => {
  if (req.body.percent !== undefined) await saveRate(req.params.id, req.body.percent);
  await m.decideShop(req.params.id, req.body.status);
})));
router.post('/shops/:id/commission', async (req, res) => res.act('/admin/shops', 'บันทึกค่าคอมมิชชั่นแล้ว มีผลกับคำสั่งซื้อใหม่', () => saveRate(req.params.id, req.body.percent)));

router.get('/orders', async (req, res) => res.page('admin/orders', 'การชำระเงินและคำสั่งซื้อ', {
  review: await db.all(`SELECT o.*, u.name AS buyer, u.email, (SELECT STRING_AGG(i.name || ' × ' || i.qty, ', ') FROM order_items i JOIN shop_orders so ON so.id = i.shop_order_id WHERE so.order_id = o.id) AS items,
    (SELECT STRING_AGG(s.name, ', ') FROM shop_orders so JOIN shops s ON s.id = so.shop_id WHERE so.order_id = o.id AND so.status = 'awaiting') AS shops FROM orders o JOIN users u ON u.id = o.user_id WHERE payment_status = 'review' ORDER BY o.id`),
  parts: await db.all(`SELECT so.*, o.code, o.payment_status, o.created_at, o.total, o.slip, o.money_missing, o.recipient, o.phone, o.address, s.name AS shop_name FROM shop_orders so JOIN orders o ON o.id = so.order_id JOIN shops s ON s.id = so.shop_id
    ORDER BY so.status = 'disputed' DESC, so.id DESC LIMIT 200`),
}));
router.post('/orders/:id/confirm', async (req, res) => res.act('/admin/orders', 'ยืนยันการชำระเงินแล้ว ร้านค้าเริ่มจัดส่งได้', () => m.confirmPayment(req.params.id)));
router.post('/orders/:id/reject', async (req, res) => res.act('/admin/orders', 'แจ้งให้ผู้ซื้อส่งสลิปใหม่แล้ว', () => m.rejectPayment(req.params.id, text(req.body.note, 300))));
for (const [path, missing, done] of [['missing', true, 'บันทึกว่าไม่พบเงินเข้าแล้ว ร้านจะถอนยอดนี้ไม่ได้'], ['found', false, 'บันทึกว่าเงินเข้าแล้ว']]) {
  router.post('/orders/:id/' + path, async (req, res) => res.act(req.body.back === 'payouts' ? '/admin/payouts' : '/admin/orders', done, () => m.setMoneyMissing(req.params.id, missing)));
}
router.post('/parts/:id/refund', async (req, res) => res.act('/admin/orders', 'บันทึกการคืนเงินแล้ว', () => m.refund(req.params.id)));
router.post('/parts/:id/release', async (req, res) => res.act('/admin/orders', 'ปล่อยเงินให้ร้านค้าแล้ว', () => m.complete(req.params.id, 'disputed')));

router.get('/payouts', async (req, res) => {
  const payouts = await db.all("SELECT p.*, s.name AS shop_name FROM payouts p JOIN shops s ON s.id = p.shop_id ORDER BY p.status = 'requested' DESC, p.id DESC");
  for (const p of payouts) if (p.status === 'requested') p.orders = await db.all('SELECT o.id, o.code, o.total, o.created_at, so.net FROM shop_orders so JOIN orders o ON o.id = so.order_id WHERE so.payout_id = ? ORDER BY o.id', p.id);
  return res.page('admin/payouts', 'โอนเงินให้ร้านค้า', { payouts });
});
router.post('/payouts/:id/paid', async (req, res) => res.act('/admin/payouts', 'บันทึกการโอนแล้ว', () => m.markPayoutPaid(req.params.id, need(req.body, 'reference', 'เลขอ้างอิงการโอน', 100))));

router.get('/settings', async (req, res) => res.page('admin/settings', 'ตั้งค่าแพลตฟอร์ม', { cfg: { ...(await m.settings()), brevo_key: undefined }, hasKey: !!(await m.settings()).brevo_key }));
// The key is never sent back to the browser: an empty box keeps the saved one.
router.post('/settings/mail', async (req, res) => res.act('/admin/settings', 'ส่งอีเมลทดสอบแล้ว กรุณาเช็กกล่องจดหมายและโฟลเดอร์สแปม', async () => {
  const from = need(req.body, 'mail_from', 'อีเมลผู้ส่ง', 200);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(from)) throw new UserError('อีเมลไม่ถูกต้อง');
  const key = text(req.body.brevo_key, 300) || (await m.settings()).brevo_key;
  if (!key) throw new UserError('กรุณากรอก{0}', 'คีย์ API');
  try { await mail.send({ brevo_key: key, mail_from: from }, req.user.email, 'อีเมลแจ้งเตือนพร้อมใช้งานแล้ว', '/admin'); } catch (e) { throw new UserError('ส่งอีเมลไม่สำเร็จ: {0}', e.message); }
  await db.tx(async () => { await m.setSetting('mail_from', from); await m.setSetting('brevo_key', key); await m.setSetting('mail_error', ''); });
}));
router.post('/settings/mail/off', async (req, res) => res.act('/admin/settings', 'ปิดอีเมลแจ้งเตือนแล้ว', () => m.setSetting('brevo_key', '')));
router.post('/settings', async (req, res) => res.act('/admin/settings', 'บันทึกแล้ว', async () => {
  const bps = hundredths(req.body.percent, 'เปอร์เซ็นต์', { max: 10000 });
  const pp = text(req.body.promptpay_id).replace(/[-\s]/g, '');
  if (pp && !isValidId(pp)) throw new UserError('พร้อมเพย์ต้องเป็นเบอร์มือถือ 10 หลัก หรือเลขประจำตัว 13 หลัก');
  await m.setSetting('commission_bps', bps);
  await m.setSetting('promptpay_id', pp);
  for (const k of ['bank_name', 'bank_account', 'bank_holder']) await m.setSetting(k, text(req.body[k], 100));
}));
module.exports = router;
