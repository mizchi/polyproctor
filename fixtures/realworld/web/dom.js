/**
 * A tiny DOM builder. Text always goes in as text nodes, never as HTML, so catalog data cannot
 * inject markup.
 *
 *   h('button', { type: 'button', 'data-testid': 'x', onclick: fn, disabled: true }, 'Label')
 *
 * Props: `on*` functions become event listeners; `hidden`, `disabled`, `checked`, `value` and
 * `selected` are set as properties; `false`, `null` and `undefined` are skipped; everything else
 * is an attribute. Children may be nodes, strings, numbers, arrays, or null/false (skipped).
 */
const PROPERTIES = new Set(['hidden', 'disabled', 'checked', 'value', 'selected']);

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (PROPERTIES.has(key)) el[key] = value;
    else if (value !== false && value !== null && value !== undefined) el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : String(child));
  }
}

/** Calls `fn` once `ms` have passed without another call. */
export function debounce(fn, ms) {
  let timer;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  debounced.cancel = () => clearTimeout(timer);
  return debounced;
}
