const router = require('express').Router();
const { db } = require('../db');
const m = require('../market');
const auth = require('../auth');
const { text, need, pinField, shopFields, uniqueName } = require('../form');
const { receiveSlip, receiveLogo, saveImages, saveLogo, sendImage } = require('../uploads');
const { feeRange } = require('../shipping');
const { isProvince } = require('../provinces');
const { qrDataUrl } = require('../promptpay');
const { LANGS } = require('../i18n');
const news = require('../notify');

const { UserError } = m;
const LISTING = `FROM products p JOIN shops s ON s.id = p.shop_id JOIN categories c ON c.id = p.category_id
  WHERE p.active = 1 AND s.status = 'approved'`;
const CARD = 'p.id, p.name, p.price, p.stock, p.condition, p.images[1] AS image, p.category_id, c.art, s.name AS shop_name';
const categories = () => db.all('SELECT * FROM categories ORDER BY id');

router.get('/uploads/:name', async (req, res) => sendImage(res, req.params.name, 'product', 'public, max-age=31536000, immutable'));

router.get('/', async (req, res) => res.page('public/home', 'ตลาดเครื่องดนตรี', {
  categories: await categories(),
  latest: await db.all(`SELECT ${CARD} ${LISTING} AND p.stock > 0 ORDER BY p.id DESC LIMIT 8`),
  shops: await db.all(`SELECT s.id, s.name, s.province, COUNT(p.id) AS n FROM shops s LEFT JOIN products p ON p.shop_id = s.id AND p.active = 1
    WHERE s.status = 'approved' GROUP BY s.id ORDER BY n DESC LIMIT 6`),
  rate: await m.defaultRate(),
}));

const SORTS = { new: 'p.id DESC', cheap: 'p.price ASC', expensive: 'p.price DESC' };
router.get('/products', async (req, res) => {
  const f = {
    q: text(req.query.q, 80), cat: text(req.query.cat, 30), condition: text(req.query.condition, 5),
    min: text(req.query.min, 9), max: text(req.query.max, 9), sort: SORTS[req.query.sort] ? req.query.sort : 'new',
  };
  let where = '';
  const args = [];
  const add = (sql, ...v) => { where += ' AND ' + sql; args.push(...v); };
  for (const word of f.q.split(/\s+/).filter(Boolean)) {
    const like = `%${word.replace(/[\\%_]/g, '\\$&')}%`;
    add(`(p.name ILIKE ? ESCAPE '\\' OR p.brand ILIKE ? ESCAPE '\\' OR p.description ILIKE ? ESCAPE '\\')`, like, like, like);
  }
  if (f.cat) add('c.slug = ?', f.cat);
  if (['new', 'used'].includes(f.condition)) add('p.condition = ?', f.condition);
  if (/^\d+$/.test(f.min)) add('p.price >= ?', f.min * 100);
  if (/^\d+$/.test(f.max)) add('p.price <= ?', f.max * 100);
  const size = 12;
  const count = (await db.get(`SELECT COUNT(*) AS n ${LISTING}${where}`, ...args)).n;
  const pages = Math.max(1, Math.ceil(count / size));
  const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
  const products = await db.all(`SELECT ${CARD} ${LISTING}${where} ORDER BY ${SORTS[f.sort]} LIMIT ? OFFSET ?`, ...args, size, (page - 1) * size);
  const href = (change) => {
    const all = { ...f, ...change };
    if (all.sort === 'new') delete all.sort;
    return '/products?' + new URLSearchParams(Object.entries(all).filter(([, v]) => v));
  };
  const cats = await categories();
  const title = f.q ? req.t('ค้นหา "{0}"', f.q) : cats.find((c) => c.slug === f.cat)?.name || 'สินค้าทั้งหมด';
  return res.page('public/products', title, { f, categories: cats, products, count, pages, page, href });
});

router.get('/products/:id', async (req, res, next) => {
  const p = await db.get(`SELECT p.*, p.images[1] AS image, c.name AS category, c.slug, c.art, s.name AS shop_name, s.province, s.logo, s.shipping_fee AS shop_shipping_fee ${LISTING} AND p.id = ?`, req.params.id);
  if (!p) return next();
  const more = await db.all(`SELECT ${CARD} ${LISTING} AND p.category_id = ? AND p.id <> ? ORDER BY p.stock > 0 DESC, p.id DESC LIMIT 4`, p.category_id, p.id);
  return res.page('public/product', p.name, { p, more, fee: feeRange(p) });
});

router.get('/trust', async (req, res) => res.page('public/trust', 'การคุ้มครองผู้ซื้อ'));

router.get('/shops/:id', async (req, res, next) => {
  const s = await db.get("SELECT id, name, description, province, address, postcode, pin, logo, created_at FROM shops WHERE id = ? AND status = 'approved'", req.params.id);
  if (!s) return next();
  return res.page('public/shop', s.name, { s, products: await db.all(`SELECT ${CARD} ${LISTING} AND s.id = ? ORDER BY p.id DESC`, s.id) });
});

// ---- cart and checkout
router.get('/cart', async (req, res) => res.page('public/cart', 'ตะกร้าสินค้า', { cart: await m.priceCart(req.cart) }));
router.post('/cart', async (req, res) => {
  const id = parseInt(req.body.product_id, 10);
  const qty = parseInt(req.body.qty, 10);
  if (id > 0 && qty >= 0 && qty <= 999) {
    const next = Math.min(999, req.body.mode === 'add' ? (req.cart.get(id) || 0) + qty : qty);
    if (next > 0) req.cart.set(id, next); else req.cart.delete(id);
    res.saveCart();
    if (req.body.mode === 'add') res.flash('เพิ่มลงตะกร้าแล้ว');
  }
  res.redirect(303, '/cart');
});

const checkoutPage = async (req, res, error = null) => {
  const province = isProvince(req.body?.province) ? req.body.province : undefined;
  const cart = { ...(await m.priceCart(req.cart, province)), province };
  if (!cart.groups.length) return res.redirect(303, '/cart');
  return res.page('public/checkout', 'ยืนยันคำสั่งซื้อ', { cart, error, v: { recipient: req.user.name, ...req.body } });
};
router.get('/checkout', auth.requireUser, async (req, res) => checkoutPage(req, res));
// Shows the form again with shipping for the chosen province; nothing is ordered.
router.get('/checkout/quote', (req, res) => res.redirect('/checkout')); // reloads and language changes
router.post('/checkout/quote', auth.requireUser, async (req, res) => checkoutPage(req, res));
router.post('/checkout', auth.requireUser, async (req, res) => {
  let code;
  try {
    const to = { recipient: need(req.body, 'recipient', 'ชื่อผู้รับ', 100), phone: need(req.body, 'phone', 'เบอร์โทร', 20), address: need(req.body, 'address', 'ที่อยู่จัดส่ง', 500), province: req.body.province, pin: pinField(req.body) };
    if (!isProvince(to.province)) throw new UserError('กรุณาเลือกจังหวัดจากรายการ');
    if (!/^[\d\s+-]{9,20}$/.test(to.phone)) throw new UserError('เบอร์โทรไม่ถูกต้อง');
    code = await m.placeOrder(req.user.id, req.cart, to, Number(req.body.total));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return checkoutPage(req, res, req.t(e));
  }
  req.cart.clear();
  res.saveCart();
  return res.redirect(303, '/orders/' + code);
});

// ---- buyer's orders
router.get('/orders', auth.requireUser, async (req, res) => res.page('public/orders', 'คำสั่งซื้อของฉัน', {
  orders: await db.all(`SELECT o.*, (SELECT STRING_AGG(i.name, ', ') FROM order_items i JOIN shop_orders so ON so.id = i.shop_order_id WHERE so.order_id = o.id) AS items
    FROM orders o WHERE user_id = ? ORDER BY id DESC`, req.user.id),
}));
router.param('code', async (req, res, next, code) => {
  if (!req.user) return auth.requireUser(req, res, next);
  req.order = await db.get('SELECT * FROM orders WHERE code = ?', code);
  if (!req.order || (req.order.user_id !== req.user.id && !req.user.is_admin)) return next('route-404');
  return next();
});
router.get('/orders/:code', async (req, res) => {
  const o = req.order;
  const parts = await db.all('SELECT so.*, s.name AS shop_name, s.phone AS shop_phone FROM shop_orders so JOIN shops s ON s.id = so.shop_id WHERE order_id = ?', o.id);
  for (const p of parts) p.items = await db.all('SELECT * FROM order_items WHERE shop_order_id = ?', p.id);
  const pay = await m.settings();
  const qr = o.payment_status === 'awaiting' && pay.promptpay_id ? await qrDataUrl(pay.promptpay_id, o.total) : null;
  return res.page('public/order', req.t('คำสั่งซื้อ {0}', o.code), { o, parts, pay, qr, mine: o.user_id === req.user.id });
});
router.get('/orders/:code/slip', async (req, res, next) => (req.order.slip ? sendImage(res, req.order.slip, 'slip', 'private, no-store') : next()));

const ownOnly = async (req, res, next) => (req.order.user_id === req.user.id ? next() : next('route-404'));
router.post('/orders/:code/slip', ownOnly, receiveSlip, async (req, res) => res.act('/orders/' + req.order.code, 'ส่งสลิปแล้ว ร้านจะตรวจสอบและยืนยัน', async () => {
  const [name] = await saveImages(req, 'slip');
  if (!name) throw new UserError('กรุณาเลือกรูปสลิป');
  await m.attachSlip(req.order.id, name);
}));
router.post('/orders/:code/cancel', ownOnly, async (req, res) => res.act('/orders/' + req.order.code, 'ยกเลิกคำสั่งซื้อแล้ว', () => m.cancelUnpaid(req.order.id)));
const partOf = async (req) => {
  const so = await db.get('SELECT id FROM shop_orders WHERE id = ? AND order_id = ?', req.params.part, req.order.id);
  if (!so) throw new UserError('ไม่พบรายการนี้');
  return so.id;
};
router.post('/orders/:code/:part/received', ownOnly, async (req, res) => res.act('/orders/' + req.order.code, 'ยืนยันรับสินค้าแล้ว ขอบคุณครับ', async () => m.complete(await partOf(req), 'shipped')));
router.post('/orders/:code/:part/dispute', ownOnly, async (req, res) => res.act('/orders/' + req.order.code, 'รับเรื่องแล้ว เงินของร้านจะถูกพักไว้จนกว่าทีมงานจะตัดสิน', async () =>
  m.dispute(await partOf(req), need(req.body, 'note', 'รายละเอียดปัญหา', 1000))));

// ---- language
router.get('/lang', (req, res) => {
  if (Object.hasOwn(LANGS, String(req.query.set))) res.cookie('lang', req.query.set, { ...auth.cookieOptions(), maxAge: 365 * 24 * 3600e3 });
  res.redirect(303, safeNext(req.query.next));
});

// ---- account
const safeNext = (n) => (/^\/(?![/\\])/.test(n || '') ? n : '/');
router.get('/login', async (req, res) => res.page('public/login', 'เข้าสู่ระบบ', { v: {}, next: safeNext(req.query.next) }));
router.get('/register', async (req, res) => res.page('public/register', 'สมัครสมาชิก', { v: {}, next: safeNext(req.query.next) }));
const account = (view, title, getId) => async (req, res) => {
  const next = safeNext(req.body.next);
  try {
    await auth.startSession(res, await getId(req));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return res.page(view, title, { error: req.t(e), v: req.body, next });
  }
  return res.redirect(303, next);
};
router.post('/login', account('public/login', 'เข้าสู่ระบบ', (req) => auth.login(text(req.body.email), String(req.body.password || ''), req.ip)));
router.post('/register', account('public/register', 'สมัครสมาชิก', (req) =>
  auth.createUser({ email: text(req.body.email), name: text(req.body.name, 100), password: String(req.body.password || '') })));
router.post('/logout', async (req, res) => { await auth.endSession(req, res); res.redirect(303, '/'); });

// ---- notifications
router.get('/notifications', auth.requireUser, async (req, res) => res.page('public/notifications', 'แจ้งเตือน', { items: await news.open(req.user.id) }));
router.get('/notifications/count', async (req, res) => res.set('Cache-Control', 'no-store').json(await news.unread(req.user)));

// ---- open a shop
router.get('/sell', async (req, res) => {
  if (req.shop && ['approved', 'suspended'].includes(req.shop.status)) return res.redirect('/seller');
  return res.page('public/sell', 'เปิดร้านกับเรา', { v: req.shop || {}, rate: await m.defaultRate() });
});
router.post('/sell', auth.requireUser, receiveLogo, async (req, res) => {
  try {
    const f = shopFields(req.body);
    if (req.shop && req.shop.status !== 'rejected') throw new UserError('คุณมีร้านอยู่แล้ว');
    await uniqueName(() => db.tx(async () => {
      f.logo = await saveLogo(req, req.shop?.logo);
      await (req.shop
      ? db.run(`UPDATE shops SET name=@name, description=@description, province=@province, phone=@phone, bank_name=@bank_name,
          bank_account=@bank_account, bank_holder=@bank_holder, address=@address, postcode=@postcode, logo=@logo, pin=@pin, status='pending' WHERE id=@id`, { ...f, id: req.shop.id })
      : db.run(`INSERT INTO shops (owner_id,name,description,province,phone,bank_name,bank_account,bank_holder,address,postcode,logo,pin,created_at)
          VALUES (@owner,@name,@description,@province,@phone,@bank_name,@bank_account,@bank_holder,@address,@postcode,@logo,@pin,@now)`, { ...f, owner: req.user.id, now: Date.now() }));
      await news.notifyAdmins('/admin/shops', 'มีร้านใหม่สมัคร: {0} รออนุมัติ', f.name);
    }));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return res.page('public/sell', 'เปิดร้านกับเรา', { v: req.body, rate: await m.defaultRate(), error: req.t(e) });
  }
  return res.redirect(303, '/sell');
});
module.exports = router;
