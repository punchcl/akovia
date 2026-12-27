// Banks a shop can be paid to: [Thai name (stored), English name]. Names are shown in both, so they need no translation.
const BANKS = [
  { group: 'ธนาคารไทย / Thai banks', banks: [
    ['ธนาคารกสิกรไทย', 'Kasikornbank'], ['ธนาคารกรุงเทพ', 'Bangkok Bank'], ['ธนาคารกรุงไทย', 'Krungthai Bank'],
    ['ธนาคารไทยพาณิชย์', 'SCB'], ['ธนาคารกรุงศรีอยุธยา', 'Krungsri'], ['ธนาคารทหารไทยธนชาต', 'ttb'],
    ['ธนาคารเกียรตินาคินภัทร', 'Kiatnakin Phatra'], ['ธนาคารซีไอเอ็มบี ไทย', 'CIMB Thai'], ['ธนาคารทิสโก้', 'TISCO'],
    ['ธนาคารยูโอบี', 'UOB'], ['ธนาคารแลนด์ แอนด์ เฮ้าส์', 'LH Bank'], ['ธนาคารไทยเครดิต', 'Thai Credit'],
    ['ธนาคารไอซีบีซี (ไทย)', 'ICBC (Thai)'], ['ธนาคารสแตนดาร์ดชาร์เตอร์ด (ไทย)', 'Standard Chartered (Thai)'],
    ['ธนาคารเมกะ สากลพาณิชย์', 'Mega ICBC'], ['ธนาคารแห่งประเทศจีน (ไทย)', 'Bank of China (Thai)'],
    ['ธนาคารเอเอ็นแซด (ไทย)', 'ANZ (Thai)'], ['ธนาคารซูมิโตโม มิตซุย ทรัสต์ (ไทย)', 'Sumitomo Mitsui Trust (Thai)'],
    ['ธนาคารคลิกซ์', 'CLICX'],
  ] },
  { group: 'ธนาคารของรัฐ / State banks', banks: [
    ['ธนาคารออมสิน', 'GSB'], ['ธนาคารเพื่อการเกษตรและสหกรณ์การเกษตร (ธ.ก.ส.)', 'BAAC'],
    ['ธนาคารอาคารสงเคราะห์ (ธอส.)', 'GHB'], ['ธนาคารอิสลามแห่งประเทศไทย', 'Islamic Bank of Thailand'],
  ] },
  { group: 'สาขาธนาคารต่างประเทศ / Foreign bank branches', banks: [
    ['ธนาคารซิตี้แบงก์', 'Citibank'], ['ธนาคารฮ่องกงและเซี่ยงไฮ้', 'HSBC'], ['ธนาคารดอยซ์แบงก์', 'Deutsche Bank'],
    ['ธนาคารเจพีมอร์แกน เชส', 'JPMorgan Chase'], ['ธนาคารแห่งอเมริกา', 'Bank of America'], ['ธนาคารบีเอ็นพี พารีบาส์', 'BNP Paribas'],
    ['ธนาคารมิซูโฮ', 'Mizuho'], ['ธนาคารซูมิโตโม มิตซุย แบงกิ้ง คอร์ปอเรชั่น', 'SMBC'], ['ธนาคารโอเวอร์ซี-ไชนีสแบงกิ้ง', 'OCBC'],
    ['ธนาคารอาร์ เอช บี', 'RHB'], ['ธนาคารอินเดียนโอเวอร์ซีส์', 'Indian Overseas Bank'],
  ] },
];
const isBank = (name) => BANKS.some((g) => g.banks.some(([th]) => th === name));
module.exports = { BANKS, isBank };
