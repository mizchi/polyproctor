// The page: the same modules the unit tests test, loaded as they are (no bundler in a project this size).
import { formatAmount, parseAmount } from '../src/money.js';
import { split } from '../src/split.js';
import { tipFor } from '../src/tip.js';

const form = document.querySelector('#bill');
const $ = (id) => document.querySelector(`[data-testid="${id}"]`);

function render() {
  const f = new FormData(form);
  try {
    const bill = parseAmount(f.get('bill'));
    const tip = tipFor(bill, Number(f.get('percent')), f.get('round') ? 100 : 1);
    const shares = split(bill + tip, Number(f.get('people')));
    $('tip').textContent = formatAmount(tip);
    $('total').textContent = formatAmount(bill + tip);
    $('shares').replaceChildren(...shares.map((s) => Object.assign(document.createElement('li'), { textContent: formatAmount(s) })));
    $('error').hidden = true;
  } catch (e) {
    $('error').textContent = e.message;
    $('error').hidden = false;
  }
}

form.addEventListener('input', render);
render();
