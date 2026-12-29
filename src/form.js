const { UserError } = require('./market');
const { isBank } = require('./banks');
const { PROVINCES, isProvince } = require('./provinces');
const { rates } = require('./shipping');
const text = (v, max = 200) => String(v ?? '').trim().slice(0, max);
function need(body, key, label, max) {
  const v = text(body[key], max);
  if (!v) throw new UserError('กรุณากรอก{0}', label);
  return v;
}
// "1,250.50" -> 125050 satang (also used for percent -> basis points)
function hundredths(v, label, { min = 0, max = 1e9 } = {}) {
  const s = text(v).replace(/,/g, '');
  const n = Math.round(Number(s) * 100);
  if (!/^\d+(\.\d{1,2})?$/.test(s) || n < min || n > max) throw new UserError('{0}ไม่ถูกต้อง', label);
  return n;
}
// A place marked on the map: "lat,lng" inside Thailand, or nothing.
function pinField(b) {
  const s = text(b.pin, 40);
  if (!s) return '';
  const [, lat, lng] = (/^(\d{1,2}\.\d{1,8}),(\d{2,3}\.\d{1,8})$/.exec(s) || []).map(Number);
  if (!(lat >= 5.5 && lat <= 20.6 && lng >= 97.2 && lng <= 105.8)) throw new UserError('หมุดต้องอยู่ในประเทศไทย');
  return s;
}
function shopFields(b) {
  const f = {
    name: need(b, 'name', 'ชื่อร้าน', 60), description: text(b.description, 1000), province: text(b.province),
    address: need(b, 'address', 'ที่อยู่ร้าน', 300), postcode: text(b.postcode), pin: pinField(b),
    phone: need(b, 'phone', 'เบอร์โทร', 20), bank_name: text(b.bank_name),
    bank_account: need(b, 'bank_account', 'เลขที่บัญชี', 20).replace(/[-\s]/g, ''), bank_holder: need(b, 'bank_holder', 'ชื่อบัญชี', 100),
  };
  if (!isProvince(f.province)) throw new UserError('กรุณาเลือกจังหวัดจากรายการ');
  if (!/^\d{5}$/.test(f.postcode)) throw new UserError('รหัสไปรษณีย์ต้องเป็นตัวเลข 5 หลัก');
  if (!isBank(f.bank_name)) throw new UserError('กรุณาเลือกธนาคารจากรายการ');
  if (!/^\d{8,15}$/.test(f.bank_account)) throw new UserError('เลขที่บัญชีต้องเป็นตัวเลข 8–15 หลัก');
  if (!/^[\d\s+-]{9,20}$/.test(f.phone)) throw new UserError('เบอร์โทรไม่ถูกต้อง');
  return f;
}
// The shipping boxes of the product form, and back. Box names use the English province: uploads garble Thai ones.
function shippingFields(b) {
  const rates = {};
  for (const [th, en] of PROVINCES) if (text(b['rate:' + en])) rates[th] = hundredths(b['rate:' + en], 'ค่าส่งรายจังหวัด');
  return {
    shipping_fee: hundredths(b.shipping_fee, 'ค่าส่ง'), shipping_rates: JSON.stringify(rates),
    shipping_extra: text(b.shipping_extra) ? hundredths(b.shipping_extra, 'ค่าส่งชิ้นถัดไป') : null,
  };
}
const shippingForm = (p, shop) => ({
  shipping_fee: (p.shipping_fee ?? shop.shipping_fee) / 100,
  shipping_extra: p.shipping_fee === null ? 0 : p.shipping_extra === null ? '' : p.shipping_extra / 100,
  ...Object.fromEntries(PROVINCES.filter(([th]) => th in rates(p)).map(([th, en]) => ['rate:' + en, rates(p)[th] / 100])),
});
const uniqueName = async (fn) => {
  try { return await fn(); } catch (e) {
    if (e.code === '23505') throw new UserError('ชื่อร้านนี้ถูกใช้แล้ว หรือคุณมีร้านอยู่แล้ว');
    throw e;
  }
};
module.exports = { text, need, hundredths, pinField, shopFields, shippingFields, shippingForm, uniqueName };
