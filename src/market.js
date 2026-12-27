// All rules that move money, stock or order status live here.
const crypto = require('crypto');
const { db } = require('./db');
const { notify, notifyAdmins, forgetOld } = require('./notify');

// A problem to show to the user. key is translated by i18n.js; args fill {0}, {1}...
class UserError extends Error {
  constructor(key, ...args) {
    super(key);
    this.key = key;
    this.args = args;
  }
}

const HOUR = 3600e3;
const PAY_WINDOW = 24 * HOUR;
const AUTO_COMPLETE = 7 * 24 * HOUR;

const settings = async () => Object.fromEntries((await db.all('SELECT key, value FROM settings')).map((r) => [r.key, r.value]));
const setSetting = (key, value) => db.run('UPDATE settings SET value = ? WHERE key = ?', String(value), key);
const defaultRate = async () => Number((await settings()).commission_bps);

function split(subtotal, shipping, bps) {
  const commission = Math.round((subtotal * bps) / 10000); // charged on goods only, never on shipping
  return { commission, net: subtotal - commission + shipping };
}

// cart: Map(productId -> qty). Returns lines grouped by shop, dropping unavailable products.
async function priceCart(cart) {
  const products = cart.size ? await db.all(`
    SELECT p.*, p.images[1] AS image, s.name AS shop_name, s.shipping_fee, s.commission_bps, s.owner_id, c.art
    FROM products p JOIN shops s ON s.id = p.shop_id JOIN categories c ON c.id = p.category_id
    WHERE p.id = ANY(?::int[]) AND p.active = 1 AND p.stock > 0 AND s.status = 'approved'
    ORDER BY p.shop_id, p.id`, [...cart.keys()]) : [];
  const groups = [];
  for (const p of products) {
    const qty = Math.min(cart.get(p.id), p.stock);
    let g = groups.at(-1);
    if (g?.id !== p.shop_id) {
      g = { id: p.shop_id, name: p.shop_name, ownerId: p.owner_id, shipping: p.shipping_fee, bps: p.commission_bps, items: [], subtotal: 0, count: 0 };
      groups.push(g);
    }
    g.items.push({ product: p, qty });
    g.subtotal += p.price * qty;
    g.count += qty;
  }
  const sum = (key) => groups.reduce((n, g) => n + g[key], 0);
  return { groups, subtotal: sum('subtotal'), shipping: sum('shipping'), total: sum('subtotal') + sum('shipping'), count: sum('count') };
}

const placeOrder = (userId, cart, { recipient, phone, address }, expectedTotal) => db.tx(async () => {
  const priced = await priceCart(cart);
  if (!priced.groups.length) throw new UserError('ไม่มีสินค้าที่สั่งซื้อได้ในตะกร้า');
  if (priced.total !== expectedTotal) throw new UserError('ราคาหรือจำนวนสินค้าเปลี่ยนไป กรุณาตรวจสอบยอดอีกครั้งก่อนยืนยัน');
  if (priced.groups.some((g) => g.ownerId === userId)) throw new UserError('ไม่สามารถสั่งซื้อสินค้าจากร้านของตัวเองได้');

  const now = Date.now();
  const code = 'AK' + crypto.randomBytes(5).toString('hex').toUpperCase();
  const { id: orderId } = await db.run(`INSERT INTO orders (code,user_id,recipient,phone,address,total,expires_at,created_at)
    VALUES (?,?,?,?,?,?,?,?) RETURNING id`, code, userId, recipient, phone, address, priced.total, now + PAY_WINDOW, now);
  const fallback = await defaultRate();
  for (const g of priced.groups) {
    const bps = g.bps ?? fallback;
    const { commission, net } = split(g.subtotal, g.shipping, bps);
    const { id: soId } = await db.run(`INSERT INTO shop_orders (order_id,shop_id,subtotal,shipping,commission_bps,commission,net)
      VALUES (?,?,?,?,?,?,?) RETURNING id`, orderId, g.id, g.subtotal, g.shipping, bps, commission, net);
    for (const { product, qty } of g.items) {
      const r = await db.run('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?', qty, product.id, qty);
      if (r.changes !== 1) throw new UserError('"{0}" มีสินค้าไม่พอ', product.name);
      await db.run('INSERT INTO order_items (shop_order_id,product_id,name,price,qty) VALUES (?,?,?,?,?)', soId, product.id, product.name, product.price, qty);
    }
  }
  await notifyAdmins('/orders/' + code, 'มีคำสั่งซื้อใหม่ {0} รอลูกค้าชำระเงิน', code);
  return code;
});

// Runs a guarded UPDATE: if the row was not in the expected state nothing happened, so say so.
async function must(result) {
  if ((await result).changes !== 1) throw new UserError('รายการนี้เปลี่ยนสถานะไปแล้ว กรุณาโหลดหน้าใหม่');
}
const restock = (shopOrderId) => db.run(`UPDATE products SET stock = stock +
  (SELECT SUM(qty) FROM order_items WHERE shop_order_id = @id AND product_id = products.id)
  WHERE id IN (SELECT product_id FROM order_items WHERE shop_order_id = @id)`, { id: shopOrderId });

// Who to tell about an order: the buyer, and the owner of each shop in it (or of one part).
const PEOPLE = `SELECT o.code, o.user_id AS buyer, s.name AS shop, s.owner_id AS owner, so.tracking FROM shop_orders so
  JOIN orders o ON o.id = so.order_id JOIN shops s ON s.id = so.shop_id`;
const inOrder = (orderId) => db.all(PEOPLE + ' WHERE o.id = ?', orderId);
const inPart = (soId) => db.get(PEOPLE + ' WHERE so.id = ?', soId);

const attachSlip = (orderId, slip) => db.tx(async () => {
  await must(db.run("UPDATE orders SET slip = ?, payment_status = 'review', payment_note = '' WHERE id = ? AND payment_status = 'awaiting'", slip, orderId));
  const parts = await inOrder(orderId);
  await notifyAdmins('/admin/orders', 'มีสลิปใหม่รอตรวจ คำสั่งซื้อ {0}', parts[0].code);
  await notify(parts.map((p) => p.owner), '/seller/orders', 'มีคนสั่งสินค้าของคุณ คำสั่งซื้อ {0} รอตรวจยอดโอน อย่าเพิ่งจัดส่ง', parts[0].code);
});

const confirmPayment = (orderId) => db.tx(async () => {
  await must(db.run("UPDATE orders SET payment_status = 'paid', paid_at = ? WHERE id = ? AND payment_status = 'review'", Date.now(), orderId));
  await db.run("UPDATE shop_orders SET status = 'to_ship' WHERE order_id = ?", orderId);
  const parts = await inOrder(orderId);
  await notify([parts[0].buyer], '/orders/' + parts[0].code, 'ยืนยันการชำระเงินแล้ว คำสั่งซื้อ {0} กำลังเตรียมจัดส่ง', parts[0].code);
  await notify(parts.map((p) => p.owner), '/seller/orders', 'มีคำสั่งซื้อใหม่ {0} ชำระเงินแล้ว กรุณาจัดส่ง', parts[0].code);
});

const rejectPayment = (orderId, note) => db.tx(async () => {
  await must(db.run("UPDATE orders SET payment_status = 'awaiting', payment_note = ?, expires_at = ? WHERE id = ? AND payment_status = 'review'", note || 'ตรวจสอบสลิปไม่ผ่าน', Date.now() + PAY_WINDOW, orderId));
  const [p] = await inOrder(orderId);
  await notify([p.buyer], '/orders/' + p.code, 'สลิปของคำสั่งซื้อ {0} ไม่ผ่าน กรุณาส่งใหม่', p.code);
});

const cancelUnpaid = (orderId) => db.tx(async () => {
  await must(db.run("UPDATE orders SET payment_status = 'cancelled' WHERE id = ? AND payment_status = 'awaiting'", orderId));
  for (const so of await db.all('SELECT id FROM shop_orders WHERE order_id = ?', orderId)) await restock(so.id);
  await db.run("UPDATE shop_orders SET status = 'cancelled' WHERE order_id = ?", orderId);
});

const ship = (soId, shopId, carrier, tracking) => db.tx(async () => {
  await must(db.run("UPDATE shop_orders SET status = 'shipped', carrier = ?, tracking = ?, shipped_at = ? WHERE id = ? AND shop_id = ? AND status = 'to_ship'", carrier, tracking, Date.now(), soId, shopId));
  const p = await inPart(soId);
  await notify([p.buyer], '/orders/' + p.code, '{0} จัดส่งคำสั่งซื้อ {1} แล้ว เลขพัสดุ {2}', p.shop, p.code, p.tracking);
});

const complete = (soId, from) => db.tx(async () => {
  await must(db.run("UPDATE shop_orders SET status = 'completed', completed_at = ? WHERE id = ? AND status = ?", Date.now(), soId, from));
  await tellReleased(await inPart(soId));
});
const tellReleased = (p) => notify([p.owner], '/seller/payouts', 'คำสั่งซื้อ {0} สำเร็จแล้ว ถอนเงินได้', p.code);

const dispute = (soId, note) => db.tx(async () => {
  await must(db.run("UPDATE shop_orders SET status = 'disputed', dispute_note = ? WHERE id = ? AND status = 'shipped'", note, soId));
  const p = await inPart(soId);
  await notifyAdmins('/admin/orders', 'ผู้ซื้อแจ้งปัญหาในคำสั่งซื้อ {0}', p.code);
  await notify([p.owner], '/seller/orders', 'ผู้ซื้อแจ้งปัญหาในคำสั่งซื้อ {0}', p.code);
});

// Records a refund the admin has made by hand. Goods not yet shipped go back on the shelf.
const refund = (soId) => db.tx(async () => {
  const so = await db.get('SELECT status FROM shop_orders WHERE id = ? FOR UPDATE', soId);
  await must(db.run("UPDATE shop_orders SET status = 'refunded' WHERE id = ? AND status IN ('to_ship','disputed')", soId));
  if (so.status === 'to_ship') await restock(soId);
  const p = await inPart(soId);
  await notify([p.buyer], '/orders/' + p.code, 'คืนเงินคำสั่งซื้อ {0} แล้ว', p.code);
  await notify([p.owner], '/seller/orders', 'คืนเงินคำสั่งซื้อ {0} ให้ผู้ซื้อแล้ว', p.code);
});

const balance = (shopId) => db.get(`SELECT
  COALESCE(SUM(net) FILTER (WHERE status IN ('to_ship','shipped','disputed')), 0) AS held,
  COALESCE(SUM(net) FILTER (WHERE status = 'completed' AND payout_id IS NULL), 0) AS available,
  COALESCE(SUM(net) FILTER (WHERE payout_id IS NOT NULL), 0) AS withdrawn,
  COALESCE(SUM(subtotal) FILTER (WHERE status = 'completed'), 0) AS sales,
  COALESCE(SUM(commission) FILTER (WHERE status = 'completed'), 0) AS commission
  FROM shop_orders WHERE shop_id = ?`, shopId);

// Locks exactly the orders being paid out, so two requests can never pay the same order twice.
const requestPayout = (shopId) => db.tx(async () => {
  const shop = await db.get("SELECT * FROM shops WHERE id = ? AND status = 'approved' FOR UPDATE", shopId);
  if (!shop) throw new UserError('ร้านนี้ยังถอนเงินไม่ได้');
  const due = await db.all("SELECT id, net FROM shop_orders WHERE shop_id = ? AND status = 'completed' AND payout_id IS NULL FOR UPDATE", shopId);
  const amount = due.reduce((n, o) => n + o.net, 0);
  if (amount <= 0) throw new UserError('ยังไม่มียอดที่ถอนได้');
  const { id } = await db.run('INSERT INTO payouts (shop_id,amount,bank_name,bank_account,bank_holder,created_at) VALUES (?,?,?,?,?,?) RETURNING id',
    shopId, amount, shop.bank_name, shop.bank_account, shop.bank_holder, Date.now());
  await db.run('UPDATE shop_orders SET payout_id = ? WHERE id = ANY(?::int[])', id, due.map((o) => o.id));
  await notifyAdmins('/admin/payouts', 'ร้าน {0} ขอถอนเงิน', shop.name);
});

const markPayoutPaid = (id, reference) => db.tx(async () => {
  await must(db.run("UPDATE payouts SET status = 'paid', reference = ?, paid_at = ? WHERE id = ? AND status = 'requested'", reference, Date.now(), id));
  const s = await db.get('SELECT s.owner_id FROM payouts p JOIN shops s ON s.id = p.shop_id WHERE p.id = ?', id);
  await notify([s.owner_id], '/seller/payouts', 'โอนเงินเข้าบัญชีร้านของคุณแล้ว เลขอ้างอิง {0}', reference);
});

const DECISIONS = {
  approved: ['/seller', 'ร้าน {0} ได้รับการอนุมัติแล้ว เริ่มลงสินค้าได้เลย'],
  rejected: ['/sell', 'ใบสมัครร้าน {0} ไม่ผ่านการอนุมัติ แก้ไขแล้วส่งใหม่ได้'],
  suspended: ['/seller', 'ร้าน {0} ถูกระงับชั่วคราว กรุณาติดต่อผู้ดูแล'],
};
const decideShop = (id, status) => db.tx(async () => {
  if (!Object.hasOwn(DECISIONS, status)) throw new UserError('สถานะไม่ถูกต้อง');
  const s = await db.get('UPDATE shops SET status = ? WHERE id = ? AND status <> ? RETURNING owner_id, name', status, id, status);
  if (s) await notify([s.owner_id], ...DECISIONS[status], s.name);
});

// Housekeeping: release stock from unpaid orders, and complete deliveries nobody disputed.
async function sweep(now = Date.now()) {
  for (const o of await db.all("SELECT id FROM orders WHERE payment_status = 'awaiting' AND expires_at < ?", now)) {
    await db.tx(async () => {
      await cancelUnpaid(o.id);
      const [p] = await inOrder(o.id);
      await notify([p.buyer], '/orders/' + p.code, 'คำสั่งซื้อ {0} ถูกยกเลิก เพราะไม่ได้ชำระเงินในเวลา', p.code);
    }).catch((e) => { if (!(e instanceof UserError)) throw e; }); // someone else got there first
  }
  for (const so of await db.all("SELECT id FROM shop_orders WHERE status = 'shipped' AND shipped_at < ?", now - AUTO_COMPLETE)) {
    await complete(so.id, 'shipped').catch((e) => { if (!(e instanceof UserError)) throw e; });
  }
  await forgetOld(now);
}

module.exports = {
  UserError, settings, setSetting, defaultRate, split, priceCart, placeOrder, attachSlip, confirmPayment, rejectPayment,
  cancelUnpaid, ship, complete, dispute, refund, balance, requestPayout, markPayoutPaid, decideShop, sweep,
};
