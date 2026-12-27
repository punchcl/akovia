const { db, migrate } = require('./src/db');
const app = require('./src/app');
const { sweep } = require('./src/market');
const mail = require('./src/mail');
const { createUser } = require('./src/auth');

(async () => {
  await migrate();
  // Free hosts give no shell, so the first admin comes from the environment.
  const { ADMIN_EMAIL, ADMIN_PASSWORD } = process.env;
  if (ADMIN_EMAIL && ADMIN_PASSWORD && !(await db.get('SELECT 1 AS x FROM users WHERE is_admin = 1 LIMIT 1'))) {
    await createUser({ email: ADMIN_EMAIL.trim(), password: ADMIN_PASSWORD, name: 'ผู้ดูแลระบบ', isAdmin: true });
    console.log('สร้างบัญชีแอดมินแล้ว');
  }
  const clean = () => sweep().catch((e) => console.error('sweep failed:', e)).then(() => { mail.flush(); });
  await clean();
  setInterval(clean, 3600e3).unref();
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => console.log(`เปิดเว็บที่ http://localhost:${port}`));
})().catch((e) => { console.error(e); process.exit(1); });
