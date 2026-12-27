const { UserError } = require('./market');
const { isBank } = require('./banks');
const { isProvince } = require('./provinces');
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
function shopFields(b) {
  const f = {
    name: need(b, 'name', 'ชื่อร้าน', 60), description: text(b.description, 1000), province: text(b.province),
    phone: need(b, 'phone', 'เบอร์โทร', 20), bank_name: text(b.bank_name),
    bank_account: need(b, 'bank_account', 'เลขที่บัญชี', 20).replace(/[-\s]/g, ''), bank_holder: need(b, 'bank_holder', 'ชื่อบัญชี', 100),
    shipping_fee: hundredths(b.shipping_fee || '0', 'ค่าจัดส่ง'),
  };
  if (!isProvince(f.province)) throw new UserError('กรุณาเลือกจังหวัดจากรายการ');
  if (!isBank(f.bank_name)) throw new UserError('กรุณาเลือกธนาคารจากรายการ');
  if (!/^\d{8,15}$/.test(f.bank_account)) throw new UserError('เลขที่บัญชีต้องเป็นตัวเลข 8–15 หลัก');
  if (!/^[\d\s+-]{9,20}$/.test(f.phone)) throw new UserError('เบอร์โทรไม่ถูกต้อง');
  return f;
}
const uniqueName = async (fn) => {
  try { return await fn(); } catch (e) {
    if (e.code === '23505') throw new UserError('ชื่อร้านนี้ถูกใช้แล้ว หรือคุณมีร้านอยู่แล้ว');
    throw e;
  }
};
module.exports = { text, need, hundredths, shopFields, uniqueName };
