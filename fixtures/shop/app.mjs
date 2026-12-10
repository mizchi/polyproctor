// The page: renders the cart and wires the buttons. Only the e2e tests run this.

import { Cart } from './src/cart.mjs';
import { plural, yen } from './src/format.mjs';

const cart = new Cart();
const $ = (id) => document.getElementById(id);

function render() {
  const list = $('items');
  list.textContent = '';
  if (cart.items.length === 0) {
    const li = document.createElement('li');
    li.textContent = 'Your cart is empty';
    list.append(li);
  }
  for (const it of cart.items) {
    const li = document.createElement('li');
    li.dataset.sku = it.sku;
    li.textContent = `${it.sku} x${it.qty} ${yen(it.price * it.qty)}`;
    const rm = document.createElement('button');
    rm.textContent = 'Remove';
    rm.addEventListener('click', () => {
      cart.remove(it.sku);
      render();
    });
    li.append(' ', rm);
    list.append(li);
  }
  const t = cart.total($('coupon').value);
  $('count').textContent = plural(cart.count(), 'item');
  $('total').textContent = yen(t.total);
  $('error').textContent = t.error ?? '';
}

for (const b of document.querySelectorAll('[data-add]')) {
  b.addEventListener('click', () => {
    cart.add(b.dataset.add, Number(b.dataset.price));
    render();
  });
}
$('apply').addEventListener('click', render);
render();
