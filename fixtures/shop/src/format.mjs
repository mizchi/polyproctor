// How amounts look on the page.

export function yen(n) {
  const s = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (n < 0 ? '-' : '') + '¥' + s;
}

export function plural(n, word) {
  return n === 1 ? `1 ${word}` : `${n} ${word}s`;
}
