const router = require('express').Router();
const { db } = require('../db');
const m = require('../market');
const auth = require('../auth');
const { text, need, hundredths } = require('../form');
const { isValidId } = require('../promptpay');

const { UserError } = m;
router.use(auth.requireAdmin);

router.get('/', async (req, res) => res.page('admin/home', 'ภาพรวมแพลตฟอร์ม', {
  t: await db.get(`SELECT COALESCE(SUM(subtotal),0) AS sales, COUNT(*) AS n,
    COALESCE(SUM(commission) FILTER (WHERE status = 'completed'),0) AS earned,
    COALESCE(SUM(commission) FILTER (WHERE status <> 'completed'),0) AS upcoming
    FROM shop_orders WHERE status IN ('to_ship','shipped','disputed','completed')`),
  todo: await db.get(`SELECT (SELECT COUNT(*) FROM orders WHERE payment_status='review') AS payments,
    (SELECT COUNT(*) FROM shops WHERE status='pending') AS shops,
    (SELECT COUNT(*) FROM payouts WHERE status='requested') AS payouts,
    (SELECT COUNT(*) FROM shop_orders WHERE status='disputed') AS disputes`),
  top: await db.all(`SELECT s.name, COUNT(*) AS n, SUM(so.subtotal) AS sales, SUM(so.commission) AS commission FROM shop_orders so JOIN shops s ON s.id = so.shop_id
    WHERE so.status IN ('to_ship','shipped','disputed','completed') GROUP BY s.id ORDER BY sales DESC LIMIT 10`),
  cfg: await m.settings(),
}));

router.get('/shops', async (req, res) => res.page('admin/shops', 'ร้านค้า', {
  shops: await db.all("SELECT s.*, u.email FROM shops s JOIN users u ON u.id = s.owner_id ORDER BY s.status = 'pending' DESC, s.id DESC"), rate: await m.defaultRate(),
}));
router.post('/shops/:id/status', async (req, res) => res.act('/admin/shops', 'อัปเดตสถานะร้านแล้ว', async () => {
  if (!['approved', 'rejected', 'suspended'].includes(req.body.status)) throw new UserError('สถานะไม่ถูกต้อง');
  await db.run('UPDATE shops SET status = ? WHERE id = ?', req.body.status, req.params.id);
}));
router.post('/shops/:id/commission', async (req, res) => res.act('/admin/shops', 'บันทึกค่าคอมมิชชั่นแล้ว มีผลกับคำสั่งซื้อใหม่', async () => {
  const bps = text(req.body.percent) === '' ? null : hundredths(req.body.percent, 'เปอร์เซ็นต์', { max: 10000 });
  await db.run('UPDATE shops SET commission_bps = ? WHERE id = ?', bps, req.params.id);
}));

router.get('/orders', async (req, res) => res.page('admin/orders', 'การชำระเงินและคำสั่งซื้อ', {
  review: await db.all("SELECT o.*, u.name AS buyer FROM orders o JOIN users u ON u.id = o.user_id WHERE payment_status = 'review' ORDER BY o.id"),
  parts: await db.all(`SELECT so.*, o.code, o.created_at, o.recipient, o.phone, s.name AS shop_name FROM shop_orders so JOIN orders o ON o.id = so.order_id JOIN shops s ON s.id = so.shop_id
    ORDER BY so.status = 'disputed' DESC, so.id DESC LIMIT 200`),
}));
router.post('/orders/:id/confirm', async (req, res) => res.act('/admin/orders', 'ยืนยันการชำระเงินแล้ว ร้านค้าเริ่มจัดส่งได้', () => m.confirmPayment(req.params.id)));
router.post('/orders/:id/reject', async (req, res) => res.act('/admin/orders', 'แจ้งให้ผู้ซื้อส่งสลิปใหม่แล้ว', () => m.rejectPayment(req.params.id, text(req.body.note, 300))));
router.post('/parts/:id/refund', async (req, res) => res.act('/admin/orders', 'บันทึกการคืนเงินแล้ว', () => m.refund(req.params.id)));
router.post('/parts/:id/release', async (req, res) => res.act('/admin/orders', 'ปล่อยเงินให้ร้านค้าแล้ว', () => m.complete(req.params.id, 'disputed')));

router.get('/payouts', async (req, res) => res.page('admin/payouts', 'โอนเงินให้ร้านค้า', {
  payouts: await db.all("SELECT p.*, s.name AS shop_name FROM payouts p JOIN shops s ON s.id = p.shop_id ORDER BY p.status = 'requested' DESC, p.id DESC"),
}));
router.post('/payouts/:id/paid', async (req, res) => res.act('/admin/payouts', 'บันทึกการโอนแล้ว', () => m.markPayoutPaid(req.params.id, need(req.body, 'reference', 'เลขอ้างอิงการโอน', 100))));

router.get('/settings', async (req, res) => res.page('admin/settings', 'ตั้งค่าแพลตฟอร์ม', { cfg: await m.settings() }));
router.post('/settings', async (req, res) => res.act('/admin/settings', 'บันทึกแล้ว', async () => {
  const bps = hundredths(req.body.percent, 'เปอร์เซ็นต์', { max: 10000 });
  const pp = text(req.body.promptpay_id).replace(/[-\s]/g, '');
  if (pp && !isValidId(pp)) throw new UserError('พร้อมเพย์ต้องเป็นเบอร์มือถือ 10 หลัก หรือเลขประจำตัว 13 หลัก');
  await m.setSetting('commission_bps', bps);
  await m.setSetting('promptpay_id', pp);
  for (const k of ['bank_name', 'bank_account', 'bank_holder']) await m.setSetting(k, text(req.body[k], 100));
}));
module.exports = router;
