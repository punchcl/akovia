// What one product costs to ship. The shop sets a normal fee, its own fee for any province (shipping_rates, a JSON
// object of Thai province name -> satang), and what each further piece of the same product adds (NULL = the full fee again).
const rates = (p) => JSON.parse(p.shipping_rates || '{}');
const feeOf = (p, province) => rates(p)[province] ?? p.shipping_fee ?? p.shop_shipping_fee ?? 0;
const shippingFor = (p, qty, province) => {
  const first = feeOf(p, province);
  const next = p.shipping_fee === null ? 0 : p.shipping_extra ?? first;
  return first + next * (qty - 1);
};
// The cheapest and dearest destination, for the product page.
const feeRange = (p) => { const all = [feeOf(p), ...Object.values(rates(p))]; return [Math.min(...all), Math.max(...all)]; };
module.exports = { rates, shippingFor, feeRange };
