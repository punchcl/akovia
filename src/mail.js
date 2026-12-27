// Emails a copy of every notification through Brevo's web API (free Render services cannot use SMTP).
// Notifications waiting to be sent are marked in the database, so a restart loses nothing.
const { db } = require('./db');
const { translator } = require('./i18n');

const API = 'https://api.brevo.com/v3/smtp/email';
const SITE = process.env.SITE_NAME || 'Akovia';
const URL_BASE = process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`;
const MAX_AGE = 24 * 3600e3; // older news is no longer worth an email
const t = translator('th');
const esc = (s) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

const config = async () => {
  const s = Object.fromEntries((await db.all("SELECT key, value FROM settings WHERE key IN ('brevo_key','mail_from')")).map((r) => [r.key, r.value]));
  return s.brevo_key && s.mail_from ? s : null;
};
async function send(cfg, to, text, link) {
  const url = URL_BASE + link;
  const r = await fetch(API, {
    method: 'POST', signal: AbortSignal.timeout(15000),
    headers: { 'api-key': cfg.brevo_key, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      sender: { name: SITE, email: cfg.mail_from }, to: [{ email: to }], subject: text, textContent: `${text}\n\n${url}\n\n${SITE}`,
      htmlContent: `<div style="font:16px/1.6 sans-serif;color:#111"><h2>${esc(SITE)}</h2><p>${esc(text)}</p><p><a href="${esc(url)}" style="display:inline-block;padding:10px 20px;background:#111;color:#fff;text-decoration:none;border-radius:4px">เปิดดูในเว็บ</a></p></div>`,
    }),
  });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))).message || `HTTP ${r.status}`).slice(0, 300));
}

// Each notification is claimed before it is sent, so two servers never send the same one.
async function deliver() {
  const cfg = await config();
  if (!cfg) return true;
  for (;;) {
    const n = await db.get(`UPDATE notifications n SET mail = FALSE FROM users u WHERE u.id = n.user_id AND n.id =
      (SELECT id FROM notifications WHERE mail AND created_at > ? ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING n.id, n.message, n.args, n.link, u.email`, Date.now() - MAX_AGE);
    if (!n) break;
    try { await send(cfg, n.email, t(n.message, ...JSON.parse(n.args)), n.link); } catch (e) {
      console.error('email failed:', e.message);
      await db.run('UPDATE notifications SET mail = TRUE WHERE id = ?', n.id);
      await db.run("UPDATE settings SET value = ? WHERE key = 'mail_error'", e.message);
      return false;
    }
  }
  await db.run("UPDATE settings SET value = '' WHERE key = 'mail_error' AND value <> ''");
  return true;
}

// Called after a notification is stored. The short wait lets the change around it commit first.
// A failure is tried again after a minute, then with the hourly housekeeping.
let timer, running = Promise.resolve();
function soon(wait = 3000, retry = true) {
  if (timer) return;
  timer = db.outside(() => setTimeout(() => { timer = null; flush(retry); }, wait).unref());
}
const flush = (retry = false) => (running = running.then(deliver).then((ok) => { if (!ok && retry) soon(60e3, false); }).catch((e) => console.error('email failed:', e.message)));
module.exports = { config, send, soon, flush };
