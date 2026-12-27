// In-site notifications. The Thai message is stored as a translation key plus its values, so everyone reads it
// in their own language. Called inside a transaction, a notification is only kept if the change itself is.
const { db } = require('./db');
const mail = require('./mail');

const KEEP = 90 * 24 * 3600e3;
const notify = async (users, link, message, ...args) => {
  await db.run(`INSERT INTO notifications (user_id,message,args,link,created_at,mail)
    SELECT DISTINCT u, ?, ?, ?, ?::bigint, EXISTS (SELECT 1 FROM settings WHERE key = 'brevo_key' AND value <> '') FROM UNNEST(?::int[]) AS u`, message, JSON.stringify(args), link, Date.now(), users);
  mail.soon();
};
const notifyAdmins = async (...rest) => notify((await db.all('SELECT id FROM users WHERE is_admin = 1')).map((u) => u.id), ...rest);
const unread = async (user) => (user ? (await db.get('SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND NOT seen', user.id)).n : 0);
// The latest messages. Showing them marks them as seen; the returned rows still say which were new.
async function open(userId) {
  const rows = await db.all('SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 100', userId);
  if (rows.length) await db.run('UPDATE notifications SET seen = TRUE WHERE user_id = ? AND id <= ? AND NOT seen', userId, rows[0].id);
  return rows.map((r) => ({ ...r, args: JSON.parse(r.args) }));
}
const forgetOld = (now) => db.run('DELETE FROM notifications WHERE created_at < ?', now - KEEP);
module.exports = { notify, notifyAdmins, unread, open, forgetOld };
