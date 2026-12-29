const router = require('express').Router();
const { db } = require('../db');
const m = require('../market');
const auth = require('../auth');
const { text, need, hundredths, shopFields, shippingFields, shippingForm, uniqueName } = require('../form');
const { MAX_PHOTOS, receivePhotos, receiveLogo, saveImages, saveLogo, dropImage, sendImage } = require('../uploads');

const CARRIERS = require('../carriers');

const { UserError } = m;
router.use(auth.requireShop);
const rateOf = async (shop) => shop.commission_bps ?? m.defaultRate();
const categories = () => db.all('SELECT * FROM categories ORDER BY id');

router.get('/', async (req, res) => res.page('seller/home', 'ภาพรวมร้าน', {
  b: await m.balance(req.shop.id), rate: await rateOf(req.shop),
  toShip: (await db.get("SELECT COUNT(*) AS n FROM shop_orders WHERE shop_id = ? AND status = 'to_ship'", req.shop.id)).n,
  toCheck: (await db.get("SELECT COUNT(*) AS n FROM shop_orders so JOIN orders o ON o.id = so.order_id WHERE so.shop_id = ? AND so.status = 'awaiting' AND o.payment_status = 'review'", req.shop.id)).n,
  low: await db.all('SELECT id, name, stock FROM products WHERE shop_id = ? AND active = 1 AND stock <= 2 ORDER BY stock LIMIT 6', req.shop.id),
  recent: await db.all(`SELECT so.*, o.code, o.created_at FROM shop_orders so JOIN orders o ON o.id = so.order_id
    WHERE shop_id = ? AND so.status NOT IN ('awaiting','cancelled') ORDER BY so.id DESC LIMIT 6`, req.shop.id),
}));

// ---- products
router.get('/products', async (req, res) => res.page('seller/products', 'สินค้าในร้าน', {
  products: await db.all('SELECT p.*, p.images[1] AS image, c.name AS category, c.art FROM products p JOIN categories c ON c.id = p.category_id WHERE shop_id = ? ORDER BY active DESC, p.id DESC', req.shop.id),
}));
const form = async (req, res, p, v, error) => res.page('seller/product-form', p ? 'แก้ไขสินค้า' : 'เพิ่มสินค้า', { p, v, error, categories: await categories(), rate: await rateOf(req.shop), MAX_PHOTOS });
const own = async (req, res, next) => {
  req.product = await db.get('SELECT * FROM products WHERE id = ? AND shop_id = ?', req.params.id, req.shop.id);
  return req.product ? next() : next('route-404');
};
const save = async (req, res) => {
  const b = req.body;
  try {
    const f = {
      name: need(b, 'name', 'ชื่อสินค้า', 120), brand: text(b.brand, 60), description: text(b.description, 4000),
      category_id: Number(b.category_id), condition: b.condition === 'used' ? 'used' : 'new',
      price: hundredths(b.price, 'ราคา', { min: 100 }), stock: Number(b.stock), ...shippingFields(b),
    };
    if (!(await categories()).some((c) => c.id === f.category_id)) throw new UserError('กรุณาเลือกหมวดหมู่');
    if (!text(b.stock) || !Number.isInteger(f.stock) || f.stock < 0 || f.stock > 99999) throw new UserError('จำนวนสต็อกไม่ถูกต้อง');
    const before = req.product?.images ?? [];
    const keep = before.filter((url) => [].concat(b.keep ?? []).includes(url));
    keep.sort((x, y) => (y === b.cover) - (x === b.cover)); // the chosen cover goes first
    if (req.uploadError) throw req.uploadError;
    const total = keep.length + (req.files?.length ?? 0);
    if (total < 1) throw new UserError('กรุณาใส่รูปสินค้าจริงอย่างน้อย 1 รูป');
    if (total > MAX_PHOTOS) throw new UserError('ใส่รูปได้ไม่เกิน {0} รูป', MAX_PHOTOS);
    await db.tx(async () => {
      f.images = [...keep, ...(await saveImages(req, 'product')).map((name) => '/uploads/' + name)];
      if (req.product) {
        await db.run(`UPDATE products SET name=@name, brand=@brand, description=@description, category_id=@category_id, condition=@condition,
          price=@price, stock=@stock, images=@images,
          shipping_fee=@shipping_fee, shipping_extra=@shipping_extra, shipping_rates=@shipping_rates WHERE id=@id`, { ...f, id: req.product.id });
        for (const url of before) if (!keep.includes(url)) await dropImage(url);
      } else {
        await db.run(`INSERT INTO products (shop_id,category_id,name,brand,condition,description,price,stock,images,shipping_fee,shipping_extra,shipping_rates,created_at)
          VALUES (@shop,@category_id,@name,@brand,@condition,@description,@price,@stock,@images,@shipping_fee,@shipping_extra,@shipping_rates,@now)`, { ...f, shop: req.shop.id, now: Date.now() });
      }
    });
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return form(req, res, req.product, b, req.t(e));
  }
  res.flash('บันทึกสินค้าแล้ว');
  return res.redirect(303, '/seller/products');
};
router.get('/products/new', async (req, res) => {
  // Start from the shipping of the newest product, so the fees are only typed once.
  const last = await db.get('SELECT shipping_fee, shipping_extra, shipping_rates FROM products WHERE shop_id = ? ORDER BY id DESC LIMIT 1', req.shop.id);
  return form(req, res, null, { stock: 1, ...(last && shippingForm(last, req.shop)) });
});
router.post('/products/new', receivePhotos, save);
router.get('/products/:id', own, async (req, res) => form(req, res, req.product, { ...req.product, price: req.product.price / 100, ...shippingForm(req.product, req.shop) }));
router.post('/products/:id', own, receivePhotos, save);
router.post('/products/:id/toggle', own, async (req, res) => res.act('/seller/products', req.product.active ? 'ซ่อนสินค้าแล้ว' : 'เปิดขายแล้ว', () =>
  db.run('UPDATE products SET active = 1 - active WHERE id = ?', req.product.id)));

// ---- orders
router.get('/orders', async (req, res) => {
  const orders = await db.all(`SELECT so.*, o.code, o.created_at, o.payment_status, o.total, o.money_missing, o.paid_at, o.recipient, o.phone, o.address, o.pin FROM shop_orders so JOIN orders o ON o.id = so.order_id
    WHERE shop_id = ? AND (so.status NOT IN ('awaiting','cancelled') OR o.payment_status = 'review') ORDER BY so.status = 'awaiting' DESC, so.status = 'to_ship' DESC, so.id DESC LIMIT 200`, req.shop.id);
  for (const o of orders) o.items = await db.all('SELECT * FROM order_items WHERE shop_order_id = ?', o.id);
  return res.page('seller/orders', 'คำสั่งซื้อ', { orders });
});
router.get('/orders/:id/slip', async (req, res, next) => {
  const o = await db.get('SELECT o.slip FROM orders o JOIN shop_orders so ON so.order_id = o.id WHERE so.id = ? AND so.shop_id = ?', req.params.id, req.shop.id);
  return o?.slip ? sendImage(res, o.slip, 'slip', 'private, no-store') : next();
});
router.post('/orders/:id/confirm', async (req, res) => res.act('/seller/orders', 'ยืนยันคำสั่งซื้อแล้ว จัดส่งได้เลย', () => m.confirmPart(req.params.id, req.shop.id)));
router.post('/orders/:id/reject', async (req, res) => res.act('/seller/orders', 'แจ้งให้ผู้ซื้อส่งสลิปใหม่แล้ว', () => m.rejectPart(req.params.id, req.shop.id, need(req.body, 'note', 'เหตุผล', 300))));
const carrier = (b) => {
  if (b.carrier === 'other') return need(b, 'carrier_other', 'บริษัทขนส่ง', 60);
  if (!CARRIERS.includes(b.carrier)) throw new UserError('กรุณาเลือกบริษัทขนส่ง');
  return b.carrier;
};
router.post('/orders/:id/ship', async (req, res) => res.act('/seller/orders', 'บันทึกการจัดส่งแล้ว', () =>
  m.ship(req.params.id, req.shop.id, carrier(req.body), need(req.body, 'tracking', 'เลขพัสดุ', 60))));

// ---- money
router.get('/payouts', async (req, res) => res.page('seller/payouts', 'รายได้และการถอนเงิน', {
  b: await m.balance(req.shop.id), rate: await rateOf(req.shop),
  payouts: await db.all('SELECT * FROM payouts WHERE shop_id = ? ORDER BY id DESC', req.shop.id),
}));
router.post('/payouts', async (req, res) => res.act('/seller/payouts', 'ส่งคำขอถอนเงินแล้ว', () => m.requestPayout(req.shop.id)));

router.get('/settings', async (req, res) => res.page('seller/settings', 'ตั้งค่าร้าน', { v: req.shop }));
router.post('/settings', receiveLogo, async (req, res) => {
  try {
    const f = shopFields(req.body);
    await uniqueName(() => db.tx(async () => {
      f.logo = await saveLogo(req, req.shop.logo);
      await db.run(`UPDATE shops SET name=@name, description=@description, province=@province, phone=@phone, bank_name=@bank_name,
      bank_account=@bank_account, bank_holder=@bank_holder, address=@address, postcode=@postcode, logo=@logo, pin=@pin WHERE id=@id`, { ...f, id: req.shop.id });
    }));
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    return res.page('seller/settings', 'ตั้งค่าร้าน', { v: req.body, error: req.t(e) });
  }
  res.flash('บันทึกแล้ว');
  return res.redirect(303, '/seller/settings');
});
module.exports = router;
