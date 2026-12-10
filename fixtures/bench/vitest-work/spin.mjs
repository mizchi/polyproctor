export function spin(n) {
  let x = 0;
  for (let i = 0; i < n; i++) x = (x + Math.sqrt(i * 7 + x)) % 1e9;
  return x;
}
