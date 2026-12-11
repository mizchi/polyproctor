// The menu: its button arrives with the rest of the page's data, 0-600ms after load.

export function addButton(nav, menu) {
  const b = document.createElement('button');
  b.textContent = 'Menu';
  b.onclick = () => openMenu(menu);
  nav.append(b);
}

export function openMenu(menu) {
  menu.hidden = false;
}

setTimeout(() => addButton(document.getElementById('nav'), document.getElementById('menu')), Math.random() * 600);
