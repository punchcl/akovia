// Demo data for trying the site locally. Shops, people and products are made up.
if (process.env.NODE_ENV === 'production') { console.error('ห้ามใส่ข้อมูลตัวอย่างบนเว็บจริง'); process.exit(1); }
const { db, migrate } = require('../src/db');
const { createUser } = require('../src/auth');
const m = require('../src/market');
const PASSWORD = 'demo1234';

(async () => {
  await migrate();
  if ((await db.get('SELECT COUNT(*) AS n FROM users')).n) { console.error('มีข้อมูลอยู่แล้ว ลบโฟลเดอร์ data ก่อนถ้าต้องการเริ่มใหม่'); process.exit(1); }
  const admin = await createUser({ email: 'admin@example.com', name: 'ผู้ดูแลระบบ', password: PASSWORD, isAdmin: true });
  const sellers = [];
  for (const n of [1, 2, 3]) sellers.push(await createUser({ email: `shop${n}@example.com`, name: `เจ้าของร้าน ${n}`, password: PASSWORD }));
  const buyer = await createUser({ email: 'buyer@example.com', name: 'ผู้ซื้อ ตัวอย่าง', password: PASSWORD });

  const shop = async (...a) => (await db.run(`INSERT INTO shops (owner_id,name,description,province,phone,bank_name,bank_account,bank_holder,shipping_fee,commission_bps,status,created_at)
    VALUES (?,?,?,?,'000-000-0000','ธนาคารตัวอย่าง','0000000000','บัญชีตัวอย่าง',?,?,?,?) RETURNING id`, ...a, Date.now())).id;
  const own = await shop(admin, 'Akovia Official', 'ร้านของแพลตฟอร์มเอง', 'กรุงเทพมหานคร', 0, 0, 'approved');
  const six = await shop(sellers[0], 'หกสายกีตาร์', 'กีตาร์ เบส และเอฟเฟกต์ ทั้งมือหนึ่งและมือสอง ตั้งแอ็กชันให้ทุกตัวก่อนส่ง', 'เชียงใหม่', 15000, null, 'approved');
  const thai = await shop(sellers[1], 'เรือนระนาด', 'เครื่องดนตรีไทยจากช่างในอยุธยา', 'พระนครศรีอยุธยา', 25000, 800, 'approved');
  await shop(sellers[2], 'บ้านเครื่องเป่า', 'แซกโซโฟนและฟลูต', 'ขอนแก่น', 10000, null, 'pending');

  const p = async (s, c, art, name, cond, baht, stock, desc) => (await db.run(`INSERT INTO products (shop_id,category_id,name,condition,description,price,stock,images,created_at)
    VALUES (?,(SELECT id FROM categories WHERE slug = ?),?,?,?,?,?,?,?) RETURNING id`, s, c, name, cond, desc, baht * 100, stock, [`/art/${art}.svg`], Date.now())).id;
  await p(own, 'accessories', 'picks', 'ชุดปิ๊กและสายกีตาร์โปร่ง', 'new', 390, 40, 'ปิ๊ก 6 อัน ความหนา 0.6–1.0 มม. พร้อมสายกีตาร์โปร่งขนาด 11 หนึ่งชุด');
  await p(own, 'audio', 'headphones', 'หูฟังมอนิเตอร์แบบปิด', 'new', 2490, 12, 'หูฟังครอบหู สายถอดได้ยาว 3 เมตร เหมาะกับอัดเสียงและซ้อมตอนกลางคืน');
  await p(own, 'drums', 'cajon', 'คาฮองไม้เบิร์ช', 'new', 3200, 6, 'หน้าไม้เบิร์ช ปรับเสียงสแนร์ได้ แถมกระเป๋า');
  await p(own, 'audio', 'mic', 'ไมโครโฟนไดนามิก มีสวิตช์', 'new', 1290, 25, 'ไมค์ร้องสำหรับเวที มีสวิตช์เปิดปิด แถมสาย 5 เมตร');
  await p(thai, 'strings', 'violin', 'ไวโอลิน 4/4 พร้อมคันชักและกล่อง', 'new', 5900, 4, 'ไวโอลินสำหรับผู้เริ่มเรียน หน้าไม้สปรูซ พร้อมคันชัก ยางสน และกล่อง');
  await p(own, 'wind', 'flute', 'ฟลูตนักเรียน ชุบเงิน', 'used', 7800, 1, 'ใช้งาน 2 ปี เปลี่ยนนวมใหม่แล้ว มีรอยขนแมวที่ข้อต่อหัว');
  await p(own, 'drums', 'drums', 'กลองชุด 5 ใบ พร้อมฉาบ', 'new', 18900, 2, 'กระเดื่อง 22 นิ้ว ทอม 2 ใบ ฟลอร์ทอม สแนร์ พร้อมฉาบและเก้าอี้');
  const amp = await p(six, 'audio', 'amp', 'แอมป์กีตาร์หลอด 15 วัตต์', 'used', 12500, 1, 'เปลี่ยนหลอดเมื่อต้นปี เสียงคลีนอุ่น มีรอยถลอกมุมล่างขวา');
  const pedal = await p(six, 'accessories', 'pedal', 'เอฟเฟกต์โอเวอร์ไดรฟ์', 'new', 2350, 9, 'ปรับ drive, tone และ level ใช้ไฟ 9 โวลต์');
  await p(own, 'wind', 'sax', 'อัลโตแซกโซโฟน เคลือบแลกเกอร์', 'new', 24900, 3, 'พร้อมกล่อง ปากเป่า สายสะพาย และลิ้นเบอร์ 2.5');
  await p(own, 'keys', 'keyboard', 'คีย์บอร์ดไฟฟ้า 61 คีย์', 'new', 8900, 7, 'คีย์ตอบสนองน้ำหนักนิ้ว เสียงในตัว 400 เสียง ต่อ USB ได้');
  const ranat = await p(thai, 'thai', 'ranat', 'ระนาดเอกไม้ชิงชัน', 'new', 16500, 2, 'ผืนไม้ชิงชัน 21 ลูก รางไม้สัก เทียบเสียงแล้ว พร้อมไม้นวมและไม้แข็ง');
  const acoustic = await p(six, 'guitar', 'acoustic', 'กีตาร์โปร่ง หน้าไม้สปรูซแท้', 'new', 6900, 5, 'ทรงเดรดนอท หน้าไม้สปรูซแท้ หลังและข้างมะฮอกกานี ตั้งแอ็กชันพร้อมเล่น');
  await p(six, 'guitar', 'electric', 'กีตาร์ไฟฟ้า 3 ปิ๊กอัพ สีแดง', 'used', 9800, 1, 'คอเมเปิล เฟรตเหลือ 80% ปิ๊กอัพเดิม มีบิ่นเล็กน้อยที่ขอบบอดี้');

  const to = { recipient: 'ผู้ซื้อ ตัวอย่าง', phone: '000-000-0000', address: 'ที่อยู่ตัวอย่าง กรุงเทพมหานคร' };
  const order = async (items) => {
    const cart = new Map(items);
    const code = await m.placeOrder(buyer, cart, to, (await m.priceCart(cart)).total);
    return (await db.get('SELECT id FROM orders WHERE code = ?', code)).id;
  };
  const parts = (id) => db.all('SELECT * FROM shop_orders WHERE order_id = ?', id);
  // The demo skips the slip upload, so set the state the upload would have produced.
  const pay = async (id) => { await db.run("UPDATE orders SET payment_status = 'review' WHERE id = ?", id); await m.confirmPayment(id); };
  const a = await order([[acoustic, 1], [ranat, 1]]); await pay(a);
  for (const so of await parts(a)) { await m.ship(so.id, so.shop_id, 'ขนส่งตัวอย่าง', 'DEMO' + so.id); await m.complete(so.id, 'shipped'); }
  const b = await order([[pedal, 2]]); await pay(b);
  await order([[amp, 1]]);
  console.log(`ใส่ข้อมูลตัวอย่างแล้ว ทุกบัญชีใช้รหัสผ่าน ${PASSWORD}
  แอดมิน  admin@example.com
  ร้านค้า  shop1@example.com, shop2@example.com (shop3 รออนุมัติ)
  ผู้ซื้อ   buyer@example.com`);
  await db.close();
})();
