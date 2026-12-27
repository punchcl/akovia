const crypto = require('crypto');
const { promisify } = require('util');
const { db } = require('./db');
const { UserError } = require('./market');

const scrypt = promisify(crypto.scrypt);
const SESSION_MS = 14 * 24 * 3600e3;
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}
async function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':').map((h) => Buffer.from(h, 'hex'));
  return crypto.timingSafeEqual(await scrypt(password, salt, 64), hash);
}
const dummyHash = hashPassword('no-such-user');

async function createUser({ email, name, password, isAdmin = false }) {
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError('รูปแบบอีเมลไม่ถูกต้อง');
  if (!name) throw new UserError('กรุณากรอกชื่อ');
  if (password.length < 8 || password.length > 200) throw new UserError('รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร');
  const hash = await hashPassword(password);
  try {
    return (await db.run('INSERT INTO users (email,name,password_hash,is_admin,created_at) VALUES (?,?,?,?,?) RETURNING id', email.toLowerCase(), name, hash, isAdmin ? 1 : 0, Date.now())).id;
  } catch (e) {
    if (e.code === '23505') throw new UserError('อีเมลนี้มีบัญชีอยู่แล้ว');
    throw e;
  }
}

// In-memory throttle: 10 failures per address and account per 15 minutes.
const failures = new Map();
async function login(email, password, ip) {
  const now = Date.now();
  const key = `${ip} ${email.toLowerCase()}`;
  for (const [k, f] of failures) if (f.until < now) failures.delete(k);
  const f = failures.get(key) || { n: 0, until: now + 15 * 60e3 };
  if (f.n >= 10) throw new UserError('ลองเข้าสู่ระบบหลายครั้งเกินไป กรุณารอ 15 นาที');
  const user = await db.get('SELECT * FROM users WHERE email = ?', email.toLowerCase());
  const ok = await verifyPassword(password.slice(0, 200), user ? user.password_hash : await dummyHash);
  if (!user || !ok) {
    f.n++;
    failures.set(key, f);
    throw new UserError('อีเมลหรือรหัสผ่านไม่ถูกต้อง');
  }
  return user.id;
}

const cookieOptions = () => ({ httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', path: '/' });
async function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await db.run('DELETE FROM sessions WHERE expires_at < ?', Date.now());
  await db.run('INSERT INTO sessions (token_hash,user_id,expires_at) VALUES (?,?,?)', sha(token), userId, Date.now() + SESSION_MS);
  res.cookie('sid', token, { ...cookieOptions(), maxAge: SESSION_MS });
}
async function endSession(req, res) {
  if (req.cookies.sid) await db.run('DELETE FROM sessions WHERE token_hash = ?', sha(req.cookies.sid));
  res.clearCookie('sid', cookieOptions());
}
async function loadUser(req, res, next) {
  req.user = req.cookies.sid
    ? await db.get(`SELECT u.id, u.email, u.name, u.is_admin FROM sessions s JOIN users u ON u.id = s.user_id
        WHERE s.token_hash = ? AND s.expires_at > ?`, sha(req.cookies.sid), Date.now())
    : undefined;
  req.shop = req.user && await db.get('SELECT * FROM shops WHERE owner_id = ?', req.user.id);
  next();
}

function requireUser(req, res, next) {
  if (req.user) return next();
  res.redirect('/login?next=' + encodeURIComponent(req.method === 'GET' ? req.originalUrl : '/'));
}
const requireAdmin = [requireUser, (req, res, next) => (req.user.is_admin ? next() : next('route-404'))];
const requireShop = [requireUser, (req, res, next) => {
  if (!req.shop || !['approved', 'suspended'].includes(req.shop.status)) return res.redirect('/sell');
  next();
}];

module.exports = { createUser, login, startSession, endSession, loadUser, requireUser, requireAdmin, requireShop, cookieOptions };
