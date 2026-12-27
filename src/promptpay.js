const QRCode = require('qrcode');

const field = (id, value) => id + String(value.length).padStart(2, '0') + value;
function crc16(s) {
  let crc = 0xffff;
  for (const ch of s) {
    crc ^= ch.charCodeAt(0) << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
const isValidId = (id) => /^0\d{9}$/.test(id) || /^\d{13}$/.test(id);

// EMVCo merchant-presented payload. id: 10-digit mobile or 13-digit citizen/tax ID.
function payload(id, satang) {
  const account = id.length === 10 ? field('01', '0066' + id.slice(1)) : field('02', id);
  const body = field('00', '01') + field('01', '12') +
    field('29', field('00', 'A000000677010111') + account) +
    field('53', '764') + field('54', (satang / 100).toFixed(2)) + field('58', 'TH') + '6304';
  return body + crc16(body);
}
const qrDataUrl = (id, satang) => QRCode.toDataURL(payload(id, satang), { margin: 2, width: 480 });

module.exports = { payload, qrDataUrl, isValidId, crc16 };
