document.addEventListener('submit', (e) => {
  const msg = e.target.dataset.confirm;
  if (msg && !confirm(msg)) e.preventDefault();
});
document.addEventListener('change', (e) => {
  if (e.target.matches('[data-autosubmit]')) e.target.form.requestSubmit(document.getElementById(e.target.dataset.autosubmit)); // the value names the button to press
  if (e.target.matches('input[type=file]') && e.target.files[0]) takePhotos(e.target);
});
// Shows the commission and what the seller keeps while they type a price.
const baht = (n) => '฿' + n.toLocaleString('th-TH', { maximumFractionDigits: 2 });
for (const box of document.querySelectorAll('[data-rate]')) {
  const input = document.querySelector(box.dataset.input);
  const update = () => {
    const satang = Math.round((parseFloat(input.value.replace(/,/g, '')) || 0) * 100);
    const fee = Math.round((satang * Number(box.dataset.rate)) / 10000);
    box.querySelector('[data-fee]').textContent = baht(fee / 100);
    box.querySelector('[data-net]').textContent = baht((satang - fee) / 100);
  };
  input.addEventListener('input', update);
  update();
}

// Phone photos are several megabytes; 1600px is plenty here and uploads much faster.
async function shrink(file) {
  try {
    const photo = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(photo.width, photo.height));
    if (scale === 1 && file.size <= 600 * 1024) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(photo.width * scale);
    canvas.height = Math.round(photo.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(photo, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.85));
    return new File([blob], 'photo.jpg', { type: 'image/jpeg' });
  } catch {
    return file; // not a readable image: the server explains
  }
}
function setFiles(input, files) {
  const list = new DataTransfer();
  for (const f of files) list.items.add(f);
  input.files = list.files;
}
const chosen = new WeakMap(); // file input -> photos picked so far, so picking again adds to them
async function takePhotos(input) {
  const button = input.form.querySelector('button:not([type=button])');
  const picked = [...input.files];
  button.disabled = true;
  const files = [];
  for (const f of picked) files.push(await shrink(f));
  button.disabled = false;
  const box = input.closest('[data-photos]');
  if (!box) return setFiles(input, files);
  chosen.set(input, [...(chosen.get(input) || []), ...files]);
  showPhotos(input, box);
}
function showPhotos(input, box) {
  const max = Number(box.dataset.photos);
  const room = max - box.querySelectorAll('[name=keep]:checked').length;
  const all = chosen.get(input) || [];
  const files = all.slice(0, Math.max(0, room));
  chosen.set(input, files);
  setFiles(input, files);
  box.querySelector('[data-note]').textContent = all.length > files.length ? box.dataset.full : '';
  box.querySelectorAll('[data-new]').forEach((el) => { URL.revokeObjectURL(el.querySelector('img').src); el.remove(); });
  files.forEach((file, i) => {
    const shot = document.createElement('div');
    shot.className = 'shot';
    shot.dataset.new = '';
    const img = document.createElement('img');
    img.src = URL.createObjectURL(file);
    img.alt = `${box.dataset.newPhoto} ${i + 1}`;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'linkbtn';
    remove.textContent = box.dataset.remove;
    remove.addEventListener('click', () => { chosen.set(input, files.filter((f) => f !== file)); showPhotos(input, box); });
    shot.append(img, remove);
    box.querySelector('.shots').append(shot);
  });
}
// Product page: small photos swap the large one.
document.addEventListener('click', (e) => {
  const link = e.target.closest('[data-show]');
  if (!link) return;
  e.preventDefault();
  document.getElementById('photo').src = link.href;
  document.querySelectorAll('[data-show]').forEach((a) => a.toggleAttribute('aria-current', a === link));
});
// Keeps the notification count fresh while the page is being looked at.
const badge = document.querySelector('[data-news]');
if (badge) {
  const title = document.title;
  const show = (n) => { badge.textContent = n; badge.hidden = !n; document.title = n ? `(${n}) ${title}` : title; };
  const check = async () => {
    if (document.hidden) return;
    try { const r = await fetch('/notifications/count'); if (r.ok) show(await r.json()); } catch {} // offline: try again later
  };
  show(Number(badge.textContent));
  setInterval(check, 60e3);
  document.addEventListener('visibilitychange', check);
}
