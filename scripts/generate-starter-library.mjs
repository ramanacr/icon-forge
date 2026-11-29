// Generates apps/web/src/starter-library.data.ts: original IconForge starter icons (MIT, see LICENSE).
// All geometry below was authored for this repository from primitive descriptions; nothing is copied or traced
// from third-party icon sets. Run `node scripts/generate-starter-library.mjs` (add --check to verify the output).
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const out = resolve(import.meta.dirname, '../apps/web/src/starter-library.data.ts');
const n = value => String(Math.round(value * 1000) / 1000);

// ---- element model: { k: 'path', d } | { k: 'circle', cx, cy, r } | { k: 'rect', x, y, w, h, rx } -------------
// Normalise to absolute M/L/C/Q/Z so transforms and extents only deal with coordinate pairs.
function normalise(d) {
  let x = 0, y = 0, out = '';
  for (const [, cmd, rest] of d.matchAll(/([MLHVCQZ])([^MLHVCQZ]*)/g)) {
    const v = rest.trim() ? rest.trim().split(/[\s,]+/).map(Number) : [];
    if (cmd === 'H') { x = v[0]; out += `L${n(x)} ${n(y)}`; }
    else if (cmd === 'V') { y = v[0]; out += `L${n(x)} ${n(y)}`; }
    else if (cmd === 'Z') out += 'Z';
    else { out += cmd + v.map((c, i) => n(c) + (i % 2 ? (i < v.length - 1 ? ' ' : '') : ' ')).join('').replace(/ $/, ''); x = v[v.length - 2]; y = v[v.length - 1]; }
  }
  return out;
}
const P = d => ({ k: 'path', d: normalise(d) });
const C = (cx, cy, r) => ({ k: 'circle', cx, cy, r });
const R = (x, y, w, h, rx = 0) => ({ k: 'rect', x, y, w, h, rx });
const poly = (points, close = true) => P(`${points.map(([x, y], i) => `${i ? 'L' : 'M'}${n(x)} ${n(y)}`).join('')}${close ? 'Z' : ''}`);
const ngon = (sides, radius, rotation = -90, cx = 12, cy = 12) => poly(Array.from({ length: sides }, (_, i) => {
  const a = (rotation + (360 / sides) * i) * Math.PI / 180;
  return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)];
}));
const star = (points, outer, inner, cx = 12, cy = 12) => poly(Array.from({ length: points * 2 }, (_, i) => {
  const a = (-90 + (180 / points) * i) * Math.PI / 180;
  const r = i % 2 ? inner : outer;
  return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
}));
const ray = (angle, from, to, cx = 12, cy = 12) => {
  const a = angle * Math.PI / 180;
  return `M${n(cx + from * Math.cos(a))} ${n(cy + from * Math.sin(a))}L${n(cx + to * Math.cos(a))} ${n(cy + to * Math.sin(a))}`;
};
const rays = (count, from, to, offset = 0, cx = 12, cy = 12) =>
  P(Array.from({ length: count }, (_, i) => ray(offset + (360 / count) * i, from, to, cx, cy)).join(''));

// Transform every coordinate pair of absolute M/L/C/Q/Z path data.
function mapPath(d, f) {
  return d.replace(/([MLCQ])([^MLCQZ]*)/g, (_, cmd, nums) => {
    const v = nums.trim().split(/[\s,]+/).map(Number);
    const pairs = [];
    for (let i = 0; i < v.length; i += 2) pairs.push(f(v[i], v[i + 1]));
    return cmd + pairs.map(([x, y]) => `${n(x)} ${n(y)}`).join(' ');
  });
}
function mapEl(el, f, s) {
  if (el.k === 'path') return P(mapPath(el.d, f));
  if (el.k === 'circle') { const [cx, cy] = f(el.cx, el.cy); return C(cx, cy, el.r * s); }
  const [x, y] = f(el.x, el.y);
  return R(x, y, el.w * s, el.h * s, el.rx * s);
}
const scaleEls = (els, s, tx, ty) => els.map(el => mapEl(el, (x, y) => [x * s + tx, y * s + ty], s));
const rotateEls = (els, deg) => {
  const a = deg * Math.PI / 180, cos = Math.cos(a), sin = Math.sin(a);
  return els.map(el => {
    if (el.k === 'rect') throw new Error('cannot rotate rect');
    return mapEl(el, (x, y) => [12 + (x - 12) * cos - (y - 12) * sin, 12 + (x - 12) * sin + (y - 12) * cos], 1);
  });
};
const render = els => els.map(el => el.k === 'path' ? `<path d="${el.d}"/>`
  : el.k === 'circle' ? `<circle cx="${n(el.cx)}" cy="${n(el.cy)}" r="${n(el.r)}"/>`
  : `<rect x="${n(el.x)}" y="${n(el.y)}" width="${n(el.w)}" height="${n(el.h)}"${el.rx ? ` rx="${n(el.rx)}"` : ''}/>`).join('');

// ---- library assembly -------------------------------------------------------------------------------------------
const library = new Map();
function extent(el) {
  if (el.k === 'circle') return [el.cx - el.r, el.cy - el.r, el.cx + el.r, el.cy + el.r];
  if (el.k === 'rect') return [el.x, el.y, el.x + el.w, el.y + el.h];
  const v = el.d.replace(/[A-Z]/g, ' ').trim().split(/\s+/).map(Number);
  const xs = v.filter((_, i) => i % 2 === 0), ys = v.filter((_, i) => i % 2 === 1);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function add(name, label, category, tags, els) {
  if (library.has(name)) return;
  for (const el of els) {
    const [x0, y0, x1, y1] = extent(el);
    if (Math.min(x0, y0) < 2 - 1e-6 || Math.max(x1, y1) > 22 + 1e-6) throw new Error(`${name} leaves the safe area: ${render([el])}`);
  }
  library.set(name, { name, label, category, tags: [...new Set(tags)].join(' '), body: render(els) });
}
const title = name => { const t = name.replace(/-/g, ' '); return t[0].toUpperCase() + t.slice(1); };

// The five original starters keep their historical bodies.
add('home', 'Home', 'Interface', ['house', 'main', 'start'], [P('M3 11L12 4L21 11V20H14V14H10V20H3Z')]);
add('search', 'Search', 'Interface', ['find', 'magnify', 'lookup'], [C(10.5, 10.5, 6.5), P('M15.5 15.5L21 21')]);
add('plus', 'Plus', 'Symbols', ['add', 'new', 'increase'], [P('M12 4V20M4 12H20')]);
add('check', 'Check', 'Symbols', ['done', 'ok', 'tick', 'confirm'], [P('M4 12L9.5 17.5L20 6')]);
add('arrow-right', 'Arrow right', 'Arrows', ['next', 'forward', 'direction'], [P('M4 12H20M14 6L20 12L14 18')]);

// Objects: [name, category, tags, elements]; each is also generated with add/remove/confirm/dismiss badges.
const objects = [
  ['document', 'Files', 'file page paper text', [P('M6 3H14L19 8V21H6Z M14 3V8H19 M9 13H16 M9 17H16')]],
  ['folder', 'Files', 'directory files organize', [P('M3 6H9L11 8H21V19H3Z')]],
  ['image', 'Files', 'photo picture gallery', [R(3, 4, 18, 16, 2), C(9, 9.5, 1.5), P('M3 17L9 12L13 16L16 13L21 18')]],
  ['mail', 'Communication', 'email message inbox letter', [R(3, 5, 18, 14, 2), P('M3 7L12 13L21 7')]],
  ['bell', 'Communication', 'notification alert ring', [P('M6 17V11C6 7.5 8.5 5 12 5C15.5 5 18 7.5 18 11V17L20 19H4Z M10 21H14')]],
  ['chat', 'Communication', 'message comment speech talk', [P('M4 5H20V16H11L7 20V16H4Z')]],
  ['phone', 'Devices', 'mobile handset smartphone', [R(7, 3, 10, 18, 2), P('M11 18H13')]],
  ['monitor', 'Devices', 'screen display desktop computer', [R(3, 4, 18, 12, 2), P('M9 20H15 M12 16V20')]],
  ['battery', 'Devices', 'power charge energy', [R(3, 7, 16, 10, 2), P('M21 10V14')]],
  ['printer', 'Devices', 'print paper output', [P('M7 9V3H17V9 M7 14H17V21H7Z'), R(3, 9, 18, 8, 2)]],
  ['microphone', 'Devices', 'mic audio record voice', [R(9, 3, 6, 11, 3), P('M5 11C5 15 8 18 12 18C16 18 19 15 19 11 M12 18V21')]],
  ['camera', 'Devices', 'photo capture shoot', [P('M3 8H7L9 5H15L17 8H21V19H3Z'), C(12, 13, 3.5)]],
  ['wifi', 'Devices', 'wireless network signal internet', [P('M3.5 9.5C9 5 15 5 20.5 9.5 M6.5 13C10 10.5 14 10.5 17.5 13 M9.5 16.5C11 15.5 13 15.5 14.5 16.5'), C(12, 19.5, 0.75)]],
  ['lock', 'Security', 'secure padlock private closed', [R(5, 11, 14, 10, 2), P('M8 11V8C8 5.8 9.8 4 12 4C14.2 4 16 5.8 16 8V11')]],
  ['key', 'Security', 'access password unlock', [C(8, 15, 4), P('M11 12L20 3 M17 6L19 8 M14 9L16 11')]],
  ['shield', 'Security', 'protect safe guard defense', [P('M12 3L20 6V12C20 16.5 16.5 19.5 12 21C7.5 19.5 4 16.5 4 12V6Z')]],
  ['eye', 'Security', 'view visible watch look', [P('M2.5 12C5 7.5 8.5 5.5 12 5.5C15.5 5.5 19 7.5 21.5 12C19 16.5 15.5 18.5 12 18.5C8.5 18.5 5 16.5 2.5 12Z'), C(12, 12, 3)]],
  ['user', 'People', 'person account profile avatar', [C(12, 8, 4), P('M4 21C4 16.5 7.5 14 12 14C16.5 14 20 16.5 20 21')]],
  ['users', 'People', 'group team people community', [C(9, 8, 3.5), P('M2.5 20C2.5 16 5.5 14 9 14C12.5 14 15.5 16 15.5 20 M15.5 4.8C17.8 5.3 18.8 7.5 17.8 9.6 M18 14.3C20.3 15 21.5 16.8 21.5 20')]],
  ['calendar', 'Time', 'date schedule day event', [R(3, 5, 18, 16, 2), P('M3 10H21 M8 3V7 M16 3V7')]],
  ['clock', 'Time', 'time hour watch duration', [C(12, 12, 9), P('M12 7V12L15.5 14')]],
  ['hourglass', 'Time', 'wait timer pending sand', [P('M6 3H18 M6 21H18 M7 3C7 8 11 10 12 12C13 10 17 8 17 3 M7 21C7 16 11 14 12 12C13 14 17 16 17 21')]],
  ['cloud', 'Nature', 'sky storage weather online', [P('M7 18C4.5 18 3 16.2 3 14C3 12 4.4 10.5 6.4 10.2C7 7.3 9.3 5.5 12 5.5C14.8 5.5 17 7.4 17.5 10C19.6 10.2 21 11.8 21 14C21 16.3 19.4 18 17 18Z')]],
  ['globe', 'Nature', 'world earth planet international web', [C(12, 12, 9), P('M3 12H21 M12 3C9 6 8 9 8 12C8 15 9 18 12 21 M12 3C15 6 16 9 16 12C16 15 15 18 12 21')]],
  ['leaf', 'Nature', 'plant eco green grow', [P('M5 19C5 10 10 5 20 4C20 14 15 19 6 19 M5 19L13 11')]],
  ['tag', 'Commerce', 'label price category', [P('M3 12V4H11L21 14L14 21Z'), C(7.5, 8.5, 1.5)]],
  ['cart', 'Commerce', 'shopping basket buy store', [P('M3 4H6L8 15H18L20 8H7'), C(9.5, 19, 1.25), C(17, 19, 1.25)]],
  ['bag', 'Commerce', 'shopping purchase tote', [P('M5 8H19L20 21H4Z M9 8V6C9 4.3 10.3 3 12 3C13.7 3 15 4.3 15 6V8')]],
  ['gift', 'Commerce', 'present reward surprise', [R(4, 9, 16, 12), R(3, 6, 18, 3), P('M12 6V21 M12 6C10 6 8.5 5 8.5 4C8.5 3 9.5 3 10.5 3.5C11.5 4 12 5 12 6 M12 6C14 6 15.5 5 15.5 4C15.5 3 14.5 3 13.5 3.5C12.5 4 12 5 12 6')]],
  ['bookmark', 'Interface', 'save favorite marker', [P('M6 3H18V21L12 16L6 21Z')]],
  ['flag', 'Interface', 'report mark milestone', [P('M5 21V4 M5 4H19L16 8.5L19 13H5')]],
  ['pin', 'Interface', 'location place map marker', [P('M12 21C7 15.5 5 12.5 5 9.5C5 5.9 8 3 12 3C16 3 19 5.9 19 9.5C19 12.5 17 15.5 12 21Z'), C(12, 9.5, 2.5)]],
  ['heart', 'Interface', 'love like favorite', [P('M12 20C5 15 3 11.5 3 8.5C3 6 5 4 7.5 4C9.4 4 11 5 12 6.5C13 5 14.6 4 16.5 4C19 4 21 6 21 8.5C21 11.5 19 15 12 20Z')]],
  ['star', 'Interface', 'rating favorite bookmark', [star(5, 9, 4)]],
  ['filter', 'Interface', 'funnel refine sort narrow', [P('M3 4H21L14 12.5V19L10 21V12.5Z')]],
  ['share', 'Interface', 'send social network connect', [C(6, 12, 2.5), C(18, 6, 2.5), C(18, 18, 2.5), P('M8.2 10.8L15.8 7.2 M8.2 13.2L15.8 16.8')]],
  ['sliders', 'Interface', 'settings controls adjust tune', [P('M4 7H20 M4 17H20'), C(9, 7, 2.5), C(15, 17, 2.5)]],
  ['gear', 'Interface', 'settings cog preferences configure', [poly(Array.from({ length: 8 }, (_, i) => [[-12, 6.8], [-8, 9], [8, 9], [12, 6.8]].map(([d, r]) => {
    const a = (i * 45 + d) * Math.PI / 180; return [12 + r * Math.cos(a), 12 + r * Math.sin(a)];
  })).flat()), C(12, 12, 3)]],
  ['trash', 'Interface', 'delete remove bin garbage', [P('M4 7H20 M9 7V4H15V7 M6 7L7 21H17L18 7 M10 11V17 M14 11V17')]],
  ['pencil', 'Interface', 'edit write draw compose', [P('M4 20L5 15L16 4L20 8L9 19Z M14 6L18 10')]],
  ['book', 'Files', 'read library manual docs', [P('M4 5C7 4 10 4.5 12 6C14 4.5 17 4 20 5V19C17 18 14 18.5 12 20C10 18.5 7 18 4 19Z M12 6V20')]],
  ['box', 'Commerce', 'package cube parcel shipping', [P('M12 3L20 7.5V16.5L12 21L4 16.5V7.5Z M4 7.5L12 12L20 7.5 M12 12V21')]],
  ['lightbulb', 'Objects', 'idea tip bright light', [P('M9 17C9 15 6 13.5 6 9C6 5.6 8.5 3 12 3C15.5 3 18 5.6 18 9C18 13.5 15 15 15 17Z M10 20H14')]],
  ['cup', 'Objects', 'coffee tea drink mug', [P('M5 8H17V15C17 17.8 14.8 20 12 20H10C7.2 20 5 17.8 5 15Z M17 10H19C20.2 10 21 10.8 21 12C21 13.2 20.2 14 19 14H17')]],
  ['music', 'Media', 'note song audio sound', [P('M9 18V5L19 3V16'), C(6.5, 18, 2.5), C(16.5, 16, 2.5)]],
  ['umbrella', 'Nature', 'rain weather cover protection', [P('M3 12C3 7 7 4 12 4C17 4 21 7 21 12Z M12 12V18C12 19.7 10.9 20.5 9.5 20.5')]],
];
const badges = [
  ['plus', 'add new', 'M17 14.8V19.2M14.8 17H19.2'],
  ['minus', 'remove subtract', 'M14.8 17H19.2'],
  ['check', 'done verified', 'M14.7 17.2L16.4 18.9L19.4 15.4'],
  ['x', 'close cancel', 'M15 15L19 19M19 15L15 19'],
];
for (const [name, category, tags, els] of objects) {
  add(name, title(name), category, [...tags.split(' '), category.toLowerCase()], els);
  const small = scaleEls(els, 0.64, 1.5, 1.5);
  for (const [badge, badgeTags, glyph] of badges) {
    add(`${name}-${badge}`, `${title(name)} ${badge}`, category, [...tags.split(' '), ...badgeTags.split(' '), category.toLowerCase()],
      [...small, C(17, 17, 4.25), P(glyph)]);
  }
}

// Arrows: eight directions x seven styles, rotated from a right-pointing glyph.
const directions = [['right', 0], ['down-right', 45], ['down', 90], ['down-left', 135], ['left', 180], ['up-left', 225], ['up', 270], ['up-right', 315]];
const arrowStyles = [
  ['arrow', 'Arrow', [P('M4 12H20M14 6L20 12L14 18')], null],
  ['chevron', 'Chevron', [P('M9 5L16 12L9 19')], null],
  ['chevrons', 'Double chevron', [P('M5 6L11 12L5 18M13 6L19 12L13 18')], null],
  ['arrow-bar', 'Arrow to bar', [P('M4 12H14M9 7L14 12L9 17M18 6V18')], null],
  ['caret', 'Caret', [P('M8 6L17 12L8 18Z')], null],
  ['arrow-circle', 'Circled arrow', [P('M7 12H17M13 8L17 12L13 16')], C(12, 12, 9)],
  ['arrow-square', 'Boxed arrow', [P('M7 12H17M13 8L17 12L13 16')], R(3, 3, 18, 18, 3)],
];
for (const [style, label, glyph, frame] of arrowStyles) {
  for (const [dir, deg] of directions) {
    add(`${style}-${dir}`, `${label} ${dir.replace('-', ' ')}`, 'Arrows',
      ['direction', 'navigate', dir.split('-'), style].flat(), [...(frame ? [frame] : []), ...rotateEls(glyph, deg)]);
  }
}

// Symbols.
const symbolSet = [
  ['x', 'Close', 'close cancel remove dismiss multiply', [P('M5 5L19 19M19 5L5 19')]],
  ['minus', 'Minus', 'subtract remove decrease', [P('M4 12H20')]],
  ['divide', 'Divide', 'math division split', [P('M4 12H20'), C(12, 6.5, 1), C(12, 17.5, 1)]],
  ['equals', 'Equals', 'math equal same', [P('M5 9H19M5 15H19')]],
  ['not-equal', 'Not equal', 'math different unequal', [P('M5 9H19M5 15H19M8 20L16 4')]],
  ['percent', 'Percent', 'math ratio discount', [P('M19 5L5 19'), C(7, 7, 2.5), C(17, 17, 2.5)]],
  ['hash', 'Hash', 'number pound channel', [P('M9 4L7 20M17 4L15 20M4 9H20M4 15H20')]],
  ['asterisk', 'Asterisk', 'star required footnote', [rays(6, 0, 8, -90)]],
  ['infinity', 'Infinity', 'loop endless unlimited', [P('M12 12C10 8.5 8.5 8 7 8C4.8 8 3.5 9.7 3.5 12C3.5 14.3 4.8 16 7 16C8.5 16 10 15.5 12 12C14 8.5 15.5 8 17 8C19.2 8 20.5 9.7 20.5 12C20.5 14.3 19.2 16 17 16C15.5 16 14 15.5 12 12Z')]],
  ['info', 'Info', 'information about details', [C(12, 12, 9), P('M12 11V17'), C(12, 7.75, 0.5)]],
  ['help', 'Help', 'question support unknown', [C(12, 12, 9), P('M9.5 9.5C9.5 8 10.6 7 12 7C13.4 7 14.5 8 14.5 9.5C14.5 11.5 12 11.5 12 14'), C(12, 17, 0.5)]],
  ['alert-circle', 'Alert circle', 'warning error attention', [C(12, 12, 9), P('M12 7V13'), C(12, 16.5, 0.5)]],
  ['alert-triangle', 'Alert triangle', 'warning caution hazard', [P('M12 3L22 20H2Z M12 9V14'), C(12, 17, 0.5)]],
  ['alert-octagon', 'Alert octagon', 'stop error critical', [ngon(8, 9.5, -67.5), P('M12 7.5V13'), C(12, 16.2, 0.5)]],
  ['check-double', 'Double check', 'done read delivered', [P('M2 13L7 18L16 7 M12 16.5L13 17.5L22 7')]],
  ['ban', 'Ban', 'forbidden prohibited block no', [C(12, 12, 9), P('M5.6 5.6L18.4 18.4')]],
  ['plus-circle', 'Plus circle', 'add new', [C(12, 12, 9), P('M12 7.5V16.5M7.5 12H16.5')]],
  ['minus-circle', 'Minus circle', 'remove subtract', [C(12, 12, 9), P('M7.5 12H16.5')]],
  ['x-circle', 'Close circle', 'cancel dismiss error', [C(12, 12, 9), P('M8.5 8.5L15.5 15.5M15.5 8.5L8.5 15.5')]],
  ['check-circle', 'Check circle', 'done success complete', [C(12, 12, 9), P('M8 12.2L11 15.2L16.2 9')]],
  ['plus-square', 'Plus square', 'add new', [R(3, 3, 18, 18, 3), P('M12 7.5V16.5M7.5 12H16.5')]],
  ['minus-square', 'Minus square', 'remove subtract', [R(3, 3, 18, 18, 3), P('M7.5 12H16.5')]],
  ['x-square', 'Close square', 'cancel dismiss', [R(3, 3, 18, 18, 3), P('M8.5 8.5L15.5 15.5M15.5 8.5L8.5 15.5')]],
  ['check-square', 'Check square', 'done checkbox complete', [R(3, 3, 18, 18, 3), P('M8 12.2L11 15.2L16.2 9')]],
  ['menu', 'Menu', 'hamburger navigation list', [P('M4 6H20M4 12H20M4 18H20')]],
  ['more-horizontal', 'More horizontal', 'ellipsis options dots', [C(5, 12, 1), C(12, 12, 1), C(19, 12, 1)]],
  ['more-vertical', 'More vertical', 'ellipsis options dots', [C(12, 5, 1), C(12, 12, 1), C(12, 19, 1)]],
  ['refresh', 'Refresh', 'reload sync repeat', [P('M20 12C20 7.6 16.4 4 12 4C9.2 4 6.8 5.4 5.4 7.5 M4 4V8H8 M4 12C4 16.4 7.6 20 12 20C14.8 20 17.2 18.6 18.6 16.5 M20 20V16H16')]],
  ['download', 'Download', 'save get import tray', [P('M12 3V15M7 10L12 15L17 10M4 17V21H20V17')]],
  ['upload', 'Upload', 'send export tray', [P('M12 15V3M7 8L12 3L17 8M4 17V21H20V17')]],
  ['external-link', 'External link', 'open new window out', [P('M14 4H20V10M20 4L11 13M18 14V20H4V6H10')]],
  ['link', 'Link', 'chain url connect', [R(2.5, 8.5, 11, 7, 3.5), R(10.5, 8.5, 11, 7, 3.5)]],
  ['copy', 'Copy', 'duplicate clone', [R(8, 8, 13, 13, 2), P('M16 8V5C16 3.9 15.1 3 14 3H5C3.9 3 3 3.9 3 5V14C3 15.1 3.9 16 5 16H8')]],
  ['maximize', 'Maximize', 'expand fullscreen enlarge', [P('M4 9V4H9M15 4H20V9M20 15V20H15M9 20H4V15')]],
  ['minimize', 'Minimize', 'shrink collapse reduce', [P('M9 4V9H4M15 9V4M15 9H20M20 15H15V20M9 20V15H4')]],
  ['power', 'Power', 'on off shutdown', [P('M12 3V12M6.3 6.3C4.9 7.7 4 9.7 4 12C4 16.4 7.6 20 12 20C16.4 20 20 16.4 20 12C20 9.7 19.1 7.7 17.7 6.3')]],
  ['zoom-in', 'Zoom in', 'magnify enlarge', [C(10.5, 10.5, 6.5), P('M15.5 15.5L21 21M10.5 7.5V13.5M7.5 10.5H13.5')]],
  ['zoom-out', 'Zoom out', 'magnify reduce', [C(10.5, 10.5, 6.5), P('M15.5 15.5L21 21M7.5 10.5H13.5')]],
];
for (const [name, label, tags, els] of symbolSet) add(name, label, 'Symbols', tags.split(' '), els);

// Shapes.
const polyNames = ['triangle', 'diamond', 'pentagon', 'hexagon', 'heptagon', 'octagon', 'nonagon', 'decagon'];
const polySides = [3, 4, 5, 6, 7, 8, 9, 10];
polyNames.forEach((name, i) => add(name, title(name), 'Shapes', ['polygon', 'geometry', `${polySides[i]}-sides`], [ngon(polySides[i], 9.2, i === 1 ? -90 : -90)]));
for (const count of [4, 5, 6, 7, 8]) add(`star-${count}`, `${count}-point star`, 'Shapes', ['star', 'burst', 'geometry'], [star(count, 9.5, count < 6 ? 4.2 : 6)]);
add('circle', 'Circle', 'Shapes', ['round', 'geometry', 'ring'], [C(12, 12, 9)]);
add('square', 'Square', 'Shapes', ['box', 'geometry', 'rectangle'], [R(3.5, 3.5, 17, 17)]);
add('rounded-square', 'Rounded square', 'Shapes', ['box', 'geometry', 'tile'], [R(3.5, 3.5, 17, 17, 4)]);
add('squircle', 'Squircle', 'Shapes', ['app', 'geometry', 'tile'], [R(3, 3, 18, 18, 7)]);
add('rectangle-wide', 'Wide rectangle', 'Shapes', ['landscape', 'geometry', 'banner'], [R(2.5, 6.5, 19, 11, 2)]);
add('rectangle-tall', 'Tall rectangle', 'Shapes', ['portrait', 'geometry', 'page'], [R(6.5, 2.5, 11, 19, 2)]);
add('ellipse-wide', 'Wide ellipse', 'Shapes', ['oval', 'geometry', 'landscape'], [P('M2.5 12C2.5 8.5 6.5 6.5 12 6.5C17.5 6.5 21.5 8.5 21.5 12C21.5 15.5 17.5 17.5 12 17.5C6.5 17.5 2.5 15.5 2.5 12Z')]);
add('ellipse-tall', 'Tall ellipse', 'Shapes', ['oval', 'geometry', 'portrait'], [P('M12 2.5C15.5 2.5 17.5 6.5 17.5 12C17.5 17.5 15.5 21.5 12 21.5C8.5 21.5 6.5 17.5 6.5 12C6.5 6.5 8.5 2.5 12 2.5Z')]);
add('ring', 'Ring', 'Shapes', ['donut', 'geometry', 'concentric'], [C(12, 12, 9), C(12, 12, 5)]);
add('target', 'Target', 'Shapes', ['bullseye', 'goal', 'aim'], [C(12, 12, 9), C(12, 12, 5.5), C(12, 12, 1.5)]);
add('crosshair', 'Crosshair', 'Shapes', ['aim', 'precision', 'sight'], [C(12, 12, 6.5), P('M12 3V8M12 16V21M3 12H8M16 12H21')]);
add('cross', 'Cross', 'Shapes', ['medical plus', 'geometry'], [P('M9 3H15V9H21V15H15V21H9V15H3V9H9Z')]);
add('chevron-shape', 'Chevron shape', 'Shapes', ['badge', 'geometry', 'rank'], [P('M4 5H14L20 12L14 19H4L10 12Z')]);
add('parallelogram', 'Parallelogram', 'Shapes', ['slant', 'geometry', 'skew'], [P('M7 6H21L17 18H3Z')]);
add('trapezoid', 'Trapezoid', 'Shapes', ['geometry', 'bucket', 'trapezium'], [P('M7 6H17L21 18H3Z')]);
add('semicircle', 'Semicircle', 'Shapes', ['half', 'geometry', 'dome'], [P('M3 16C3 10.5 7 6.5 12 6.5C17 6.5 21 10.5 21 16Z')]);
add('quarter-circle', 'Quarter circle', 'Shapes', ['wedge', 'geometry', 'sector'], [P('M4 20V6C12 6 18 12 18 20Z')]);
add('crescent', 'Crescent', 'Shapes', ['moon', 'geometry', 'curve'], [P('M18 15C13.5 16.5 8.5 13.5 8.5 8.5C8.5 6.5 9.3 5 10.5 3.8C6.5 4.5 3.5 8 3.5 12.5C3.5 17.5 7.5 21 12 21C14.5 21 16.8 20 18 18Z')]);
add('droplet', 'Droplet', 'Shapes', ['water drop liquid', 'geometry'], [P('M12 3C12 3 5 10.5 5 15C5 18.9 8.1 21 12 21C15.9 21 19 18.9 19 15C19 10.5 12 3 12 3Z')]);
add('shield-shape', 'Shield shape', 'Shapes', ['badge', 'geometry', 'crest'], [P('M4 4H20V13C20 17.5 16.5 20 12 21C7.5 20 4 17.5 4 13Z')]);
const containers = [['circle', C(12, 12, 9)], ['square', R(3, 3, 18, 18, 2)], ['hexagon', ngon(6, 9.5, -90)]];
const insides = [['triangle', ngon(3, 4.2)], ['square', R(8.5, 8.5, 7, 7)], ['circle', C(12, 12, 3.5)], ['diamond', ngon(4, 4.6)], ['star', star(5, 5, 2.2)]];
for (const [outerName, outer] of containers) {
  for (const [innerName, inner] of insides) {
    if (innerName === outerName) continue;
    add(`${innerName}-in-${outerName}`, `${title(innerName)} in ${outerName}`, 'Shapes', ['nested', 'geometry', innerName, outerName], [outer, inner]);
  }
}

// Media.
const mediaGlyphs = {
  play: [P('M8 5L19 12L8 19Z')], pause: [P('M8 5V19M16 5V19')], stop: [R(6, 6, 12, 12, 1)],
  record: [C(12, 12, 6)], eject: [P('M5 15L12 5L19 15Z M5 19H19')],
};
add('play', 'Play', 'Media', ['start video audio'], mediaGlyphs.play);
add('pause', 'Pause', 'Media', ['hold video audio'], mediaGlyphs.pause);
add('stop', 'Stop', 'Media', ['end halt video audio'], mediaGlyphs.stop);
add('record', 'Record', 'Media', ['capture video audio'].flatMap(t => t.split(' ')), [C(12, 12, 8)]);
add('eject', 'Eject', 'Media', ['remove disc drive'], mediaGlyphs.eject);
add('skip-next', 'Skip next', 'Media', ['forward track'], [P('M6 5L15 12L6 19Z M18 5V19')]);
add('skip-previous', 'Skip previous', 'Media', ['back track'], [P('M18 5L9 12L18 19Z M6 5V19')]);
add('fast-forward', 'Fast forward', 'Media', ['skip speed'], [P('M3 6L11 12L3 18Z M12 6L20 12L12 18Z')]);
add('rewind', 'Rewind', 'Media', ['back reverse'], [P('M21 6L13 12L21 18Z M12 6L4 12L12 18Z')]);
add('shuffle', 'Shuffle', 'Media', ['random mix'], [P('M3 7H7C11 7 13 17 17 17H21M18 14L21 17L18 20M3 17H7C8.6 17 9.8 15.7 10.8 14M13.2 10C14.2 8.3 15.4 7 17 7H21M18 4L21 7L18 10')]);
add('repeat', 'Repeat', 'Media', ['loop again'], [P('M4 11V9C4 7.9 4.9 7 6 7H20M17 4L20 7L17 10M20 13V15C20 16.1 19.1 17 18 17H4M7 14L4 17L7 20')]);
const speaker = P('M3 9H7L12 5V19L7 15H3Z');
add('volume-off', 'Volume off', 'Media', ['mute silent sound'], [speaker, P('M16 9L21 15M21 9L16 15')]);
add('volume-low', 'Volume low', 'Media', ['quiet sound'], [speaker, P('M15.5 9.5C16.8 10.8 16.8 13.2 15.5 14.5')]);
add('volume-high', 'Volume high', 'Media', ['loud sound'], [speaker, P('M15.5 9.5C16.8 10.8 16.8 13.2 15.5 14.5M18 7C20.8 9.8 20.8 14.2 18 17')]);
for (const [name, glyph] of [['play', mediaGlyphs.play], ['pause', mediaGlyphs.pause], ['stop', mediaGlyphs.stop], ['record', [C(12, 12, 6)]]]) {
  add(`${name}-circle`, `${title(name)} circle`, 'Media', ['media', name, 'button'], [C(12, 12, 9), ...scaleEls(glyph, 0.5, 6, 6)]);
}

// Text and layout.
add('align-left', 'Align left', 'Text', ['paragraph', 'format', 'left'], [P('M4 5H20M4 10H14M4 15H20M4 20H14')]);
add('align-center', 'Align center', 'Text', ['paragraph', 'format', 'middle'], [P('M4 5H20M7 10H17M4 15H20M7 20H17')]);
add('align-right', 'Align right', 'Text', ['paragraph', 'format', 'right'], [P('M4 5H20M10 10H20M4 15H20M10 20H20')]);
add('align-justify', 'Align justify', 'Text', ['paragraph', 'format', 'block'], [P('M4 5H20M4 10H20M4 15H20M4 20H20')]);
add('list', 'List', 'Text', ['bullets', 'items', 'outline'], [P('M9 6H20M9 12H20M9 18H20'), C(4.75, 6, 0.75), C(4.75, 12, 0.75), C(4.75, 18, 0.75)]);
add('list-check', 'Checklist', 'Text', ['todo', 'tasks', 'done'], [P('M3.5 6L5 7.5L7.5 4.5M3.5 15L5 16.5L7.5 13.5M11 6H20M11 15H20')]);
add('indent', 'Indent', 'Text', ['format', 'tab', 'increase'], [P('M4 5H20M12 10H20M12 15H20M4 20H20M4 9L8 12.5L4 16')]);
add('outdent', 'Outdent', 'Text', ['format', 'tab', 'decrease'], [P('M4 5H20M12 10H20M12 15H20M4 20H20M8 9L4 12.5L8 16')]);
add('quote', 'Quote', 'Text', ['blockquote', 'citation', 'format'], [P('M4 18V12C4 9 5.5 7 8.5 6M12 18V12C12 9 13.5 7 16.5 6M4 12H8V18H4ZM12 12H16V18H12Z')]);
add('code', 'Code', 'Text', ['developer', 'brackets', 'source'], [P('M8 6L2.5 12L8 18M16 6L21.5 12L16 18M14 4L10 20')]);
add('table', 'Table', 'Text', ['grid', 'spreadsheet', 'data'], [R(3, 4, 18, 16, 2), P('M3 10H21M3 15H21M9.5 10V20')]);
add('grid-2x2', 'Grid 2 by 2', 'Layout', ['tiles', 'dashboard', 'apps'], [R(3.5, 3.5, 7, 7, 1.5), R(13.5, 3.5, 7, 7, 1.5), R(3.5, 13.5, 7, 7, 1.5), R(13.5, 13.5, 7, 7, 1.5)]);
add('grid-3x3', 'Grid 3 by 3', 'Layout', ['tiles', 'matrix', 'apps'], Array.from({ length: 9 }, (_, i) => R(3.5 + (i % 3) * 6.5, 3.5 + Math.floor(i / 3) * 6.5, 4.5, 4.5, 1)));
add('columns-2', 'Two columns', 'Layout', ['split', 'panel', 'side by side'], [R(3, 4, 18, 16, 2), P('M12 4V20')]);
add('columns-3', 'Three columns', 'Layout', ['split', 'panel', 'side by side'], [R(3, 4, 18, 16, 2), P('M9 4V20M15 4V20')]);
add('rows-2', 'Two rows', 'Layout', ['stack', 'panel', 'split'], [R(3, 4, 18, 16, 2), P('M3 12H21')]);
add('rows-3', 'Three rows', 'Layout', ['stack', 'panel', 'split'], [R(3, 4, 18, 16, 2), P('M3 9.3H21M3 14.7H21')]);
add('sidebar-left', 'Sidebar left', 'Layout', ['panel', 'navigation', 'drawer'], [R(3, 4, 18, 16, 2), P('M9 4V20')]);
add('sidebar-right', 'Sidebar right', 'Layout', ['panel', 'inspector', 'drawer'], [R(3, 4, 18, 16, 2), P('M15 4V20')]);
add('panel-top', 'Panel top', 'Layout', ['header', 'toolbar', 'banner'], [R(3, 4, 18, 16, 2), P('M3 9H21')]);
add('panel-bottom', 'Panel bottom', 'Layout', ['footer', 'console', 'drawer'], [R(3, 4, 18, 16, 2), P('M3 15H21')]);
add('layout-masonry', 'Masonry layout', 'Layout', ['cards', 'pinboard', 'gallery'], [R(3.5, 3.5, 7, 10, 1.5), R(13.5, 3.5, 7, 5, 1.5), R(13.5, 11.5, 7, 9, 1.5), R(3.5, 16.5, 7, 4, 1.5)]);
add('window', 'Window', 'Layout', ['app', 'browser', 'frame'], [R(3, 4, 18, 16, 2), P('M3 9H21'), C(6, 6.5, 0.5), C(8.5, 6.5, 0.5)]);
add('layers', 'Layers', 'Layout', ['stack', 'levels', 'order'], [P('M12 3L21 8L12 13L3 8Z M3 12L12 17L21 12 M3 16L12 21L21 16')]);
add('crop', 'Crop', 'Layout', ['trim', 'resize', 'frame'], [P('M7 3V17H21M3 7H17V21')]);
add('move', 'Move', 'Layout', ['drag pan', 'arrows', 'reposition'], [P('M12 3V21M3 12H21M9 6L12 3L15 6M9 18L12 21L15 18M6 9L3 12L6 15M18 9L21 12L18 15')]);
add('cursor', 'Cursor', 'Layout', ['pointer', 'select', 'arrow'], [P('M5 3L19 11L12 13L9.5 20Z')]);

// Charts.
add('bar-chart', 'Bar chart', 'Charts', ['graph', 'statistics', 'data'], [P('M4 21H20M7 21V13M12 21V6M17 21V10')]);
add('bar-chart-horizontal', 'Horizontal bar chart', 'Charts', ['graph', 'statistics', 'data'], [P('M3 4V20M3 7H11M3 12H18M3 17H8')]);
add('line-chart', 'Line chart', 'Charts', ['graph', 'trend', 'data'], [P('M3 3V21H21M7 15L11 10L14.5 13L20 6')]);
add('area-chart', 'Area chart', 'Charts', ['graph', 'trend', 'data'], [P('M3 21H21M3 17L8 11L13 14L21 5V21H3Z')]);
add('pie-chart', 'Pie chart', 'Charts', ['graph', 'share', 'data'], [C(12, 12, 9), P('M12 12V3M12 12L19.5 16.5')]);
add('donut-chart', 'Donut chart', 'Charts', ['graph', 'share', 'data'], [C(12, 12, 9), C(12, 12, 4), P('M12 3V8M12 12.5L19.8 16.5')]);
add('trending-up', 'Trending up', 'Charts', ['growth', 'increase', 'rise'], [P('M3 17L9 11L13 15L21 7M15 7H21V13')]);
add('trending-down', 'Trending down', 'Charts', ['decline', 'decrease', 'fall'], [P('M3 7L9 13L13 9L21 17M15 17H21V11')]);
add('scatter-chart', 'Scatter chart', 'Charts', ['graph', 'points', 'data'], [P('M3 3V21H21'), C(8, 15, 1.25), C(11, 9, 1.25), C(15, 14, 1.25), C(18, 7, 1.25)]);
add('gauge', 'Gauge', 'Charts', ['meter', 'speed', 'dial'], [P('M3.5 17C3.5 10.5 7.5 6 12 6C16.5 6 20.5 10.5 20.5 17Z M12 17L16 10')]);
add('candlestick', 'Candlestick chart', 'Charts', ['stocks', 'finance', 'market'], [R(5, 8, 4, 8, 0.5), R(15, 6, 4, 10, 0.5), P('M7 4V8M7 16V20M17 3V6M17 16V21')]);

// Weather.
const weatherCloud = scaleEls([P('M7 18C4.5 18 3 16.2 3 14C3 12 4.4 10.5 6.4 10.2C7 7.3 9.3 5.5 12 5.5C14.8 5.5 17 7.4 17.5 10C19.6 10.2 21 11.8 21 14C21 16.3 19.4 18 17 18Z')], 0.85, 1.5, -1.5);
add('sun', 'Sun', 'Weather', ['day', 'bright', 'clear'], [C(12, 12, 4), rays(8, 7, 9.5, 0)]);
add('moon', 'Moon', 'Weather', ['night', 'dark', 'sleep'], [P('M19 14.5C13.5 16.5 7.5 12.5 7.5 6.8C7.5 5.6 7.7 4.5 8 3.5C4.8 5 3 8.2 3 12C3 17 7 21 12 21C15 21 17.7 19.4 19 14.5Z')]);
add('cloud-rain', 'Cloud rain', 'Weather', ['shower', 'wet', 'storm'], [...weatherCloud, P('M8 19L7 22M12 19L11 22M16 19L15 22')]);
add('cloud-snow', 'Cloud snow', 'Weather', ['winter', 'flakes', 'cold'], [...weatherCloud, C(8, 20, 0.5), C(12, 21, 0.5), C(16, 20, 0.5)]);
add('cloud-lightning', 'Cloud lightning', 'Weather', ['thunder', 'storm', 'bolt'], [...weatherCloud, P('M12.5 16L10 19.5H14L11.5 22')]);
add('cloud-sun', 'Cloud and sun', 'Weather', ['partly', 'cloudy', 'day'], [C(9, 9, 3), rays(5, 5, 6.5, -150, 9, 9), P('M9 20C7 20 5.5 18.7 5.5 17C5.5 15.5 6.6 14.4 8.2 14.2C8.7 12.4 10.2 11.2 12 11.2C14 11.2 15.6 12.5 15.9 14.4C17.6 14.5 18.5 15.7 18.5 17C18.5 18.5 17.2 20 15.5 20Z')]);
add('wind', 'Wind', 'Weather', ['breeze', 'air', 'gust'], [P('M3 9H13C15.5 9 16.5 5.5 14 5 M3 14H18C21 14 21 18.5 17.5 18.5 M3 19H9')]);
add('thermometer', 'Thermometer', 'Weather', ['temperature', 'heat', 'degree'], [P('M10 14V5C10 3.9 10.9 3 12 3C13.1 3 14 3.9 14 5V14C15.5 15 16.5 16.5 16.5 18.5C16.5 21 14.5 22 12 22C9.5 22 7.5 21 7.5 18.5C7.5 16.5 8.5 15 10 14Z M12 8V16')]);
add('snowflake', 'Snowflake', 'Weather', ['winter', 'cold', 'frost'], [rays(6, 0, 9, -90), P('M9.5 5L12 7.5L14.5 5M9.5 19L12 16.5L14.5 19')]);
add('rainbow', 'Rainbow', 'Weather', ['arc', 'colors', 'sky'], [P('M3 19C3 12.9 7 8 12 8C17 8 21 12.9 21 19 M7 19C7 15.5 9.2 12.5 12 12.5C14.8 12.5 17 15.5 17 19')]);
add('sunrise', 'Sunrise', 'Weather', ['dawn', 'morning', 'day'], [P('M3 19H21M7 19C7 16.2 9.2 14 12 14C14.8 14 17 16.2 17 19 M12 5V9M9.5 7L12 4.5L14.5 7 M4.5 12L6 13.5M19.5 12L18 13.5')]);
add('sunset', 'Sunset', 'Weather', ['dusk', 'evening', 'night'], [P('M3 19H21M7 19C7 16.2 9.2 14 12 14C14.8 14 17 16.2 17 19 M12 9V5M9.5 7L12 9.5L14.5 7 M4.5 12L6 13.5M19.5 12L18 13.5')]);
add('fog', 'Fog', 'Weather', ['mist', 'haze', 'low visibility'], [...scaleEls([P('M7 18C4.5 18 3 16.2 3 14C3 12 4.4 10.5 6.4 10.2C7 7.3 9.3 5.5 12 5.5C14.8 5.5 17 7.4 17.5 10C19.6 10.2 21 11.8 21 14C21 16.3 19.4 18 17 18Z')], 0.85, 1.5, -1), P('M5 17H19M8 20.5H16')]);
add('compass', 'Compass', 'Nature', ['direction', 'navigate', 'explore'], [C(12, 12, 9), P('M15.5 8.5L13.5 13.5L8.5 15.5L10.5 10.5Z')]);
add('mountain', 'Mountain', 'Nature', ['peak', 'hike', 'landscape'], [P('M2.5 19L9.5 6L14 14L16 11L21.5 19Z')]);
add('tree', 'Tree', 'Nature', ['forest', 'plant', 'pine'], [P('M12 3L18 12H15L19 18H5L9 12H6Z M12 18V21')]);
add('flame', 'Flame', 'Nature', ['fire', 'hot', 'trending'], [P('M12 21C7.5 21 5.5 17.8 5.5 14.5C5.5 11 8.5 9.5 9 5.5C12 7 14 9.5 14 12C15 11.5 15.5 10.5 15.5 9C17.5 10.8 18.5 12.8 18.5 15C18.5 18.5 16 21 12 21Z')]);
add('bolt', 'Bolt', 'Nature', ['lightning', 'energy', 'fast'], [P('M13 2.5L5 13.5H11.5L10.5 21.5L19 10H12.5Z')]);

const entries = [...library.values()];
const header = `// GENERATED by scripts/generate-starter-library.mjs. Do not edit by hand.
// Original IconForge starter shapes (MIT, see LICENSE); authored for this repository, not derived from other icon sets.
export interface StarterEntry { name: string; label: string; category: string; tags: string; body: string }
`;
const lines = entries.map(e => `  ${JSON.stringify(e)},`);
const text = `${header}export const STARTER_LIBRARY: readonly StarterEntry[] = [\n${lines.join('\n')}\n];\n`;

if (new Set(entries.map(e => e.name)).size !== entries.length) throw new Error('duplicate names');
if (process.argv.includes('--check')) {
  if (readFileSync(out, 'utf8') !== text) { console.error('starter-library.data.ts is stale'); process.exit(1); }
} else writeFileSync(out, text);
console.log(`${entries.length} starter icons`);
