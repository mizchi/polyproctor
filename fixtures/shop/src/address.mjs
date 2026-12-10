// Address checks the page does not use yet: only the unit tests reach this module.

export function postalCode(s) {
  const m = /^(\d{3})-?(\d{4})$/.exec(s.trim());
  if (!m) return { ok: false, error: 'expected 123-4567' };
  return { ok: true, value: `${m[1]}-${m[2]}` };
}

export function email(s) {
  if (!s.includes('@')) return { ok: false, error: 'missing @' };
  const [local, domain] = s.split('@');
  if (!local || !domain.includes('.')) return { ok: false, error: 'bad address' };
  return { ok: true, value: s.toLowerCase() };
}
