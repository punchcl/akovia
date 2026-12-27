const crypto = require('crypto');
const multer = require('multer');
const { db } = require('./db');
const { UserError } = require('./market');

const MAX_PHOTOS = 5;
const form = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: MAX_PHOTOS, fields: 130 } });

// Parses a multipart form; an upload problem becomes req.uploadError so the form can be shown again.
const receive = (parse) => (req, res, next) => parse(req, res, (err) => {
  if (err instanceof multer.MulterError) {
    req.uploadError = new UserError({
      LIMIT_FILE_SIZE: 'รูปต้องมีขนาดไม่เกิน 5 MB', LIMIT_FILE_COUNT: 'ใส่รูปได้ไม่เกิน {0} รูป', LIMIT_UNEXPECTED_FILE: 'ใส่รูปได้ไม่เกิน {0} รูป',
    }[err.code] || 'อัปโหลดรูปไม่สำเร็จ', MAX_PHOTOS);
    err = null;
  }
  req.body ||= {};
  next(err);
});
const receiveSlip = receive(form.array('image', 1));
const receiveLogo = receive(form.array('logo', 1));
const receivePhotos = receive(form.array('images', MAX_PHOTOS));

// The type is taken from the file's own bytes, never from its name.
function imageType(buf) {
  if (buf.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  throw new UserError('รองรับเฉพาะรูป JPG, PNG หรือ WebP');
}
// Returns the stored names. Images live in the database because free hosts wipe the disk on every restart.
async function saveImages(req, kind) {
  if (req.uploadError) throw req.uploadError;
  const files = (req.files || []).map((f) => ({ data: f.buffer, type: imageType(f.buffer) }));
  const names = [];
  for (const { data, type } of files) {
    const name = `${crypto.randomUUID()}.${type}`;
    await db.run('INSERT INTO files (name,kind,type,data,created_at) VALUES (?,?,?,?,?)', name, kind, 'image/' + type, data, Date.now());
    names.push(name);
  }
  return names;
}
const dropImage = async (url) => { if (url?.startsWith('/uploads/')) await db.run("DELETE FROM files WHERE name = ? AND kind = 'product'", url.slice(9)); };

// The shop's logo or the seller's photo. Without a new file the old one stays.
async function saveLogo(req, old) {
  const [name] = await saveImages(req, 'product');
  if (!name && !old) throw new UserError('กรุณาใส่โลโก้ร้านหรือรูปผู้ขาย');
  if (name) await dropImage(old);
  return name ? '/uploads/' + name : old;
}

// Keeps recent product photos in memory so they do not use up the database's transfer allowance.
const RECENT_BYTES = 60 * 1024 * 1024;
const recent = new Map();
let recentBytes = 0;
async function sendImage(res, name, kind, cacheControl) {
  let f = kind === 'product' ? recent.get(name) : undefined;
  if (!f) {
    f = await db.get('SELECT type, data FROM files WHERE name = ? AND kind = ?', name, kind);
    if (!f) return res.status(404).send('ไม่พบรูป');
    if (kind === 'product') {
      if (!recent.has(name)) recentBytes += f.data.length;
      recent.set(name, f);
      for (const [old, { data }] of recent) {
        if (recentBytes <= RECENT_BYTES) break;
        recent.delete(old);
        recentBytes -= data.length;
      }
    }
  }
  return res.set({ 'Content-Type': f.type, 'Cache-Control': cacheControl }).send(Buffer.from(f.data));
}
module.exports = { MAX_PHOTOS, receiveSlip, receivePhotos, receiveLogo, saveImages, saveLogo, dropImage, sendImage };
