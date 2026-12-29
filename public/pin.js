// Map for marking an address (views/_pin.ejs). The hidden input holds "lat,lng", or nothing.
const THAILAND = [[5.5, 97.2], [20.6, 105.8]];
for (const box of document.querySelectorAll('[data-pin]')) {
  const input = box.querySelector('[name=pin]');
  const status = box.querySelector('[data-status]');
  const google = box.querySelector('[data-google]');
  const clear = box.querySelector('[data-clear]');
  const map = L.map(box.querySelector('[data-map]'), { scrollWheelZoom: false }).fitBounds(THAILAND);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    referrerPolicy: 'strict-origin-when-cross-origin', // their servers refuse requests that do not say which site they are for
  }).addTo(map);
  let marker;
  const set = (at) => {
    if (marker) marker.setLatLng(at);
    else {
      marker = L.marker(at, { draggable: true, title: box.dataset.label, alt: box.dataset.label }).addTo(map);
      marker.on('dragend', () => set(marker.getLatLng()));
    }
    const { lat, lng } = marker.getLatLng();
    input.value = `${lat.toFixed(6)},${lng.toFixed(6)}`;
    google.href = 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(input.value);
    google.hidden = clear.hidden = false;
    status.textContent = box.dataset.set;
  };
  map.on('click', (e) => { // from far away a tap would land kilometres off
    if (map.getZoom() < 15) { map.setView(e.latlng, Math.min(15, map.getZoom() + 3)); status.textContent = box.dataset.far; } else set(e.latlng);
  });
  clear.addEventListener('click', () => {
    marker.remove();
    marker = null;
    input.value = status.textContent = '';
    google.hidden = clear.hidden = true;
  });
  box.querySelector('[data-here]').addEventListener('click', () => {
    const denied = () => { status.textContent = box.dataset.denied; };
    if (!navigator.geolocation) return denied();
    status.textContent = box.dataset.finding;
    navigator.geolocation.getCurrentPosition(({ coords }) => {
      const at = [coords.latitude, coords.longitude];
      map.setView(at, 17);
      set(at);
    }, denied, { enableHighAccuracy: true, timeout: 15000 });
  });
  const saved = input.value.split(',').map(Number);
  if (saved.length === 2 && saved.every(Number.isFinite)) { map.setView(saved, 17); set(saved); }
}
