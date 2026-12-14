// The storefront: the menu (filtered by allergies), a cart of quantities, a quote from the API.
const $ = (id) => document.querySelector(`[data-testid="${id}"]`);
const yen = (n) => `¥${n.toLocaleString('ja-JP')}`;
const cart = new Map();

async function loadMenu() {
  const without = [...document.querySelectorAll('[data-allergy]:checked')].map((c) => `without=${c.dataset.allergy}`);
  const { items } = await (await fetch(`/api/menu?${without.join('&')}`)).json();
  $('menu').replaceChildren(
    ...items.map((i) => {
      const li = document.createElement('li');
      li.dataset.sku = i.sku;
      const qty = Object.assign(document.createElement('input'), { type: 'number', min: 0, max: 20, value: cart.get(i.sku) ?? 0 });
      qty.setAttribute('aria-label', `${i.name} quantity`);
      qty.addEventListener('input', () => cart.set(i.sku, Number(qty.value)));
      li.append(`${i.name} ${yen(i.price)} `, qty);
      return li;
    }),
  );
  $('menu').dataset.state = 'ready';
}

async function getQuote() {
  const lines = [...cart].filter(([, qty]) => qty > 0).map(([sku, qty]) => ({ sku, qty }));
  const postcode = document.querySelector('[name=postcode]').value;
  const res = await fetch('/api/quote', { method: 'POST', body: JSON.stringify({ lines, postcode }) });
  const body = await res.json();
  if (!res.ok) {
    $('error').textContent = body.error;
    $('error').hidden = false;
    $('summary').hidden = true;
    return;
  }
  for (const k of ['subtotal', 'discount', 'delivery', 'total']) $(k).textContent = yen(body[k]);
  $('error').hidden = true;
  $('summary').hidden = false;
}

for (const c of document.querySelectorAll('[data-allergy]')) c.addEventListener('change', loadMenu);
$('quote').addEventListener('click', getQuote);
loadMenu();
