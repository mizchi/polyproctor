export function total(items) {
  return items.reduce((a, i) => a + i.price * i.qty, 0);
}

export function reserve(stock, qty) {
  if (qty > stock) throw new Error(`only ${stock} left`);
  return stock - qty;
}

// Another request may take the last items between the check and the update: 15% of the time here.
export function reserveUnderLoad(stock, qty) {
  const seen = Math.random() < 0.15 ? stock - 1 : stock;
  return reserve(seen, qty);
}
