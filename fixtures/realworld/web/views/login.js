/** The login form (`#/login?next=/checkout`). After logging in it goes to `next` (default: the catalog). */
import { h } from '../dom.js';

export const title = 'Log in';

/** Demo accounts seeded by the API (api/src/seed.ts). */
const DEMO_ACCOUNTS = [
  ['alice@example.com', 'wonderland'],
  ['bob@example.com', 'builder123'],
  ['chika@example.com', 'origami'],
];

export function render(root, { query, api, navigate }) {
  const next = query.get('next')?.startsWith('/') ? query.get('next') : '/';
  const email = h('input', { type: 'email', name: 'email', required: true, autocomplete: 'username', 'data-testid': 'login-email' });
  const password = h('input', { type: 'password', name: 'password', required: true, autocomplete: 'current-password', 'data-testid': 'login-password' });
  const submit = h('button', { type: 'submit', class: 'primary', 'data-testid': 'login-submit' }, 'Log in');
  const error = h('p', { class: 'error', role: 'alert', 'data-testid': 'login-error', hidden: true });

  const form = h(
    'form',
    { class: 'login-form', 'data-testid': 'login-form' },
    h('label', { class: 'field' }, 'Email', email),
    h('label', { class: 'field' }, 'Password', password),
    submit,
    error,
  );
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    error.hidden = true;
    try {
      await api.login(email.value, password.value);
      navigate(next);
    } catch (err) {
      error.textContent = err.code === 'invalid_credentials' ? 'Wrong email or password.' : err.message;
      error.hidden = false;
      submit.disabled = false;
    }
  });

  root.append(
    h(
      'section',
      { class: 'login', 'data-testid': 'login-view', 'data-state': 'ready' },
      h('h2', {}, 'Log in'),
      form,
      h(
        'details',
        { class: 'muted', 'data-testid': 'login-demo-accounts' },
        h('summary', {}, 'Demo accounts'),
        h('ul', {}, DEMO_ACCOUNTS.map(([user, pass]) => h('li', {}, `${user} / ${pass}`))),
      ),
    ),
  );
  email.focus();
}
