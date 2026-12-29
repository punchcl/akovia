const path = require('path');
const express = require('express');
const { UserError, priceCart } = require('./market');
const auth = require('./auth');
const { LANGS, LOCALES, HTML_LANG, translator, pickLanguage, render } = require('./i18n');
const { CATEGORIES } = require('./db');
const { BANKS } = require('./banks');
const { PROVINCES } = require('./provinces');
const CARRIERS = require('./carriers');
const { unread } = require('./notify');

const SITE = process.env.SITE_NAME || 'Akovia';
const SLOGAN = 'Music everywhere';
const root = path.join(__dirname, '..');
const app = express();
app.disable('x-powered-by');
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY));

const money = new Intl.NumberFormat('th-TH', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const dates = Object.fromEntries(Object.entries(LOCALES).map(([lang, locale]) => [lang, {
  day: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'Asia/Bangkok' }),
  dayTime: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' }),
}]));
const STATUS = {
  awaiting: 'รอชำระเงิน', review: 'รอตรวจสลิป', paid: 'ชำระแล้ว', cancelled: 'ยกเลิก',
  to_ship: 'รอจัดส่ง', shipped: 'จัดส่งแล้ว', disputed: 'แจ้งปัญหา', completed: 'สำเร็จ', refunded: 'คืนเงินแล้ว',
  pending: 'รออนุมัติ', approved: 'เปิดอยู่', rejected: 'ไม่ผ่านการอนุมัติ', suspended: 'ถูกระงับ', requested: 'รอโอน',
};
const helpers = {
  BANKS, PROVINCES, CARRIERS,
  SITE, SLOGAN, CATEGORIES, LANGS,
  baht: (satang) => '฿' + money.format(satang / 100),
  pct: (bps) => money.format(bps / 100) + '%',
  mapUrl: (pin) => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(pin),
  img: (p) => p.image || `/art/${p.art}.svg`,
};

app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob: https://tile.openstreetmap.org; style-src 'self' 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin',
  });
  next();
});
app.get('/healthz', (req, res) => res.send('ok')); // for the host; does not wake the database
app.use(express.static(path.join(root, 'public')));
app.use('/leaflet', express.static(path.join(root, 'node_modules/leaflet/dist'), { maxAge: '30d' }));
app.use('/fonts', express.static(path.join(root, 'node_modules/@fontsource/ibm-plex-sans-thai/files'), { maxAge: '30d' }));

// CSRF defence: browsers always send Origin on POST, and it must be this site.
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  let host = null;
  try { host = new URL(req.get('origin')).host; } catch {}
  if (host === req.host) return next();
  res.status(403).send('คำขอนี้ไม่ได้มาจากเว็บไซต์ของเรา');
});
app.use(express.urlencoded({ extended: false, limit: '50kb' }));
app.use((req, res, next) => {
  req.cookies = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) try { req.cookies[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1)); } catch {}
  }
  // The cart is only product ids and quantities; prices always come from the database.
  req.cart = new Map();
  for (const pair of (req.cookies.cart || '').split('.').slice(0, 50)) {
    const m = /^(\d{1,9})-(\d{1,3})$/.exec(pair);
    if (m && +m[2] > 0) req.cart.set(+m[1], +m[2]);
  }
  res.saveCart = () => res.cookie('cart', [...req.cart].map((e) => e.join('-')).join('.'), { ...auth.cookieOptions(), maxAge: 30 * 24 * 3600e3 });
  next();
});
app.use(auth.loadUser);
app.use((req, res, next) => {
  req.lang = pickLanguage(req.cookies.lang);
  req.t = translator(req.lang);
  next();
});

app.use((req, res, next) => {
  res.page = async (view, title, data = {}) => {
    let flash;
    if (req.cookies.flash) {
      try { flash = JSON.parse(req.cookies.flash); } catch {}
      res.clearCookie('flash', auth.cookieOptions());
    }
    const { day, dayTime } = dates[req.lang];
    const locals = {
      ...helpers, t: req.t, lang: req.lang, htmlLang: HTML_LANG[req.lang] || req.lang, url: req.originalUrl,
      day: (at) => day.format(at), dayTime: (at) => dayTime.format(at),
      badge: (status) => `<span class="badge ${status}">${req.t(STATUS[status])}</span>`,
      user: req.user, shop: req.shop, path: req.path, query: req.query, error: null, ...data, title: req.t(title),
    };
    const cartCount = (await priceCart(req.cart)).count;
    const body = render(view, req.lang, locals);
    res.send(render('layout', req.lang, { ...locals, flash, body, cartCount, news: await unread(req.user), area: view.split('/')[0] }));
  };
  res.flash = (text, kind = 'ok') => res.cookie('flash', JSON.stringify({ text: req.t(text), kind }), auth.cookieOptions());
  // One-button actions: do it, report the outcome, go back to the page.
  res.act = async (back, message, fn) => {
    try { await fn(); res.flash(message); } catch (e) {
      if (!(e instanceof UserError)) throw e;
      res.flash(e, 'bad');
    }
    res.redirect(303, back);
  };
  next();
});

app.use(require('./routes/public'));
app.use('/seller', require('./routes/seller'));
app.use('/admin', require('./routes/admin'));

const notFound = (res) => { res.status(404); return res.page('public/message', 'ไม่พบหน้านี้', { text: res.req.t('ลิงก์อาจหมดอายุ หรือสินค้าถูกนำออกไปแล้ว') }); };
app.use((req, res) => notFound(res));
app.use((err, req, res, next) => {
  // 22P02 / 22003: the id in the address is not a usable number
  if (err === 'route-404' || err.code === '22P02' || err.code === '22003') return notFound(res);
  if (res.headersSent) return next(err);
  if (err.status >= 400 && err.status < 500) return res.status(err.status).send('คำขอไม่ถูกต้อง');
  console.error(err);
  res.status(500);
  return res.page('public/message', 'ระบบขัดข้อง', { text: req.t('กรุณาลองใหม่อีกครั้งในอีกสักครู่') });
});
module.exports = app;
