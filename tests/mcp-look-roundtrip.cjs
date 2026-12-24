/**
 * Палитра материалов, свойства слоя, лицо с выражениями, свет и эффекты —
 * через подключение ИИ.
 *
 *   node tests/mcp-look-roundtrip.cjs              (npm test зовёт сам, после сборки)
 *   MCP_SHOTS=/папка  node tests/mcp-look-roundtrip.cjs   — со снимками
 *
 * Проверяются пиксели снимков и содержимое записанных файлов, а не ответы команд.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { tmp, можно, tool, готов, check, провалы } = require('./mcp-client.cjs')();
const { запустить, cdp } = require('./live.cjs')({ tmp });
const кадры = process.env.MCP_SHOTS;

/** Ткань 8×8: красно-зелёная клетка по 4 пикселя. */
function ткань(файл) {
  const N = 8, b = [];
  for (let y = 0; y < N; y++) { b.push(0); for (let x = 0; x < N; x++) b.push(...((x < 4) === (y < 4) ? [220, 20, 20] : [20, 160, 40])); }
  const кусок = (имя, d) => { const т = Buffer.concat([Buffer.from(имя), d]), о = Buffer.alloc(12 + d.length); о.writeUInt32BE(d.length, 0); т.copy(о, 4); о.writeUInt32BE(zlib.crc32(т) >>> 0, 8 + d.length); return о; };
  const h = Buffer.alloc(13); h.writeUInt32BE(N, 0); h.writeUInt32BE(N, 4); h[8] = 8; h[9] = 2;
  fs.writeFileSync(файл, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), кусок('IHDR', h), кусок('IDAT', zlib.deflateSync(Buffer.from(b))), кусок('IEND', Buffer.alloc(0))]));
}
const модель = path.join(можно, 'kid.glb'), клетка = path.join(можно, 'клетка.png'), проект = path.join(можно, 'kid.3dpaint');
fs.copyFileSync(path.join(__dirname, 'fixtures', 'kid.glb'), модель);
ткань(клетка);

(async () => {
  console.log('\nМатериалы, слой, лицо, свет и эффекты через MCP:');
  const app = запустить();
  process.on('exit', () => app.kill());
  const c = await cdp();
  await готов();
  const снять = (имя, b64) => { if (кадры && b64) fs.writeFileSync(path.join(кадры, имя + '.png'), Buffer.from(b64, 'base64')); };
  const пиксели = (b64, точки) => c.js(`(async () => { const im = new Image(); im.src = 'data:image/png;base64,${b64}'; await im.decode();
    const k = document.createElement('canvas'); k.width = im.width; k.height = im.height; const g = k.getContext('2d'); g.drawImage(im, 0, 0);
    return ${JSON.stringify(точки)}.map((p) => [...g.getImageData(p.x | 0, p.y | 0, 1, 1).data].slice(0, 3)); })()`);
  const близко = (a, b, д = 12) => a.every((v, i) => Math.abs(v - b[i]) <= д);
  const карты = () => c.js(`(() => { const t = [...window.__paint.targets.values()][0]; let h = 7; for (const b of [t.composite, t.orm]) for (let i = 0; i < b.length; i++) h = (Math.imul(h, 31) + b[i]) | 0; return h; })()`);

  let s = await tool('new_project', { model: модель });
  check(!s.отказ, `модель открыта ${s.отказ || ''}`);

  /* Палитра */
  let r = await tool('list_materials');
  снять('вид-1-палитра', r.картинка);
  check(r.materials.length === 12 && r.картинка.length > 20000 && r.materials.find((m) => m.material === 'metal').metalness === 1, `палитра: групп ${r.materials.length}, с картинкой образцов`);
  await tool('new_layer', { name: 'Основа' });
  for (const m of r.materials) {
    const к = await tool('fill', { target: {}, material: m.material });
    const есть = await c.js(`(() => { const t = [...window.__paint.targets.values()][0]; const { uv, idx } = window.__paint.viewport.paintables[0].cache; const u = (uv[idx[0] * 2] + uv[idx[1] * 2] + uv[idx[2] * 2]) / 3, v = (uv[idx[0] * 2 + 1] + uv[idx[1] * 2 + 1] + uv[idx[2] * 2 + 1]) / 3; return t.sampleMaterialUV(u, v); })()`);
    const ок = !к.отказ && Math.abs(есть.roughness - m.roughness) < 0.01 && Math.abs(есть.metalness - m.metalness) < 0.01 && Math.abs(есть.opacity - m.opacity) < 0.01;
    if (!ок || m.material === 'metal') check(ок, `заливка «${m.material}»: шероховатость ${есть.roughness.toFixed(2)}, металл ${есть.metalness.toFixed(2)}, непрозрачность ${есть.opacity.toFixed(2)} ${к.отказ || ''}`);
    if (['metal', 'glass', 'wood', 'brick'].includes(m.material)) снять(`вид-2-${m.material}`, (await tool('render_view', { width: 400, height: 500 })).картинка);
  }
  r = await tool('fill', { target: {}, material: 'metal', color: '#C9A227', texture: undefined });
  const золото = await c.js(`(() => { const t = [...window.__paint.targets.values()][0]; let n = 0; for (let i = 0; i < t.composite.length; i += 4) if (Math.abs(t.composite[i] - 201) < 8 && Math.abs(t.composite[i + 1] - 162) < 8 && Math.abs(t.composite[i + 2] - 39) < 8) n++; return n; })()`);
  check(золото > 1000, 'металл со своим цветом — золото');

  /* Своя картинка краской */
  r = await tool('fill', { target: {}, texture: { image: клетка, repeat: 16 }, material: 'fabric' });
  const краски = await c.js(`(() => { const t = [...window.__paint.targets.values()][0]; let a = 0, b = 0, m = 0; for (let i = 0; i < t.composite.length; i += 4) { const [r, g, l] = t.composite.slice(i, i + 3); if (r === 220 && g === 20) a++; else if (r === 20 && g === 160) b++; else m++; } return [a, b, m]; })()`);
  check(!r.отказ && краски[0] > 1000 && краски[1] > 1000 && Math.abs(краски[0] / краски[1] - 1) < 0.25, `краска из картинки: красных ${краски[0]}, зелёных ${краски[1]} ${r.отказ || ''}`);
  снять('вид-3-ткань', (await tool('render_view', { width: 400, height: 500 })).картинка);
  check(/outside the allowed folders/.test((await tool('fill', { target: {}, texture: { image: path.join(tmp, 'x.png') } })).отказ), 'картинка вне папок отказана');

  /* Слой */
  await tool('fill', { target: {}, color: '#C08040' });
  await tool('new_layer', { name: 'Тени' });
  await tool('fill', { target: {}, color: '#808080' });
  const центр = async () => c.js(`(() => { const t = [...window.__paint.targets.values()][0]; const { uv, idx } = window.__paint.viewport.paintables[0].cache; const u = (uv[idx[0] * 2] + uv[idx[1] * 2] + uv[idx[2] * 2]) / 3, v = (uv[idx[0] * 2 + 1] + uv[idx[1] * 2 + 1] + uv[idx[2] * 2 + 1]) / 3; return Array.from(t.sampleMaterialUV(u, v).color).map(Math.round); })()`);
  r = await tool('set_layer', { opacity: 0.5 });
  check(близко(await центр(), [160, 128, 96], 3) && r.before.opacity === 1, `непрозрачность 50%: ${await центр()}`);
  await tool('set_layer', { opacity: 1, blend: 'multiply' });
  check(близко(await центр(), [96, 64, 32], 3), `умножение: ${await центр()}`);
  await tool('set_layer', { blend: 'screen' });
  check(близко(await центр(), [224, 192, 160], 3), `экран: ${await центр()}`);
  check(await c.js('document.getElementById("layer-blend").value') === 'screen', 'панель слоёв показывает то же');
  check(/belongs to the owner/.test((await tool('set_layer', { layer: 0, opacity: 0.5 })).отказ), 'слой человека — только с разрешения');
  r = await tool('set_layer', { layer: 0, opacity: 0.5, replace_owner: true });
  check(r.opacity === 0.5 && r.before.opacity === 1, 'с разрешением — меняется, прежнее в ответе');
  await tool('set_layer', { layer: 0, opacity: 1, replace_owner: true });
  await tool('set_layer_visibility', { layer: 2, visible: false });

  /* Лицо */
  const S = 600;
  const { min, max } = s.model.bounds, рост = max[1] - min[1];
  // Лицо — грани головы, смотрящие вперёд.
  r = await tool('set_face', { target: { facing: 'front', above: min[1] + рост * 0.7 } });
  if (r.отказ) console.log('     ', r.отказ);
  check(r.face?.triangles > 0 && r.look, `set_face: граней ${r.face?.triangles}`);
  const взгляд = { ...r.look, width: S, height: S };
  check(/already has a face/.test((await tool('set_face', { target: {} })).отказ), 'второе лицо поверх первого не ставится');
  r = await tool('edit_expression', { part: 'eyes', name: 'neutral' });
  check(r.created && r.shown.eyes === 'neutral', 'выражение создано и показано');
  const точки = Array.from({ length: 400 }, (_, i) => ({ x: 30 * (i % 20) + 10, y: 30 * Math.floor(i / 20) + 10 }));
  const лицом = [];
  for (let i = 0; i < 400; i += 64) лицом.push(...(await tool('pick_material', { ...взгляд, points: точки.slice(i, i + 64) })).points);
  // Глаза — слева и справа от середины видимого лица.
  const наЛице = await c.js(`(() => 1)()`) && лицом.filter((p) => p.hit);
  const cx = наЛице.reduce((n, p) => n + p.x, 0) / наЛице.length, cy = наЛице.reduce((n, p) => n + p.y, 0) / наЛице.length;
  const L = { x: cx - 70, y: cy - 30 }, R = { x: cx + 70, y: cy - 30 }, M = { x: cx, y: cy + 70 };
  const глаз = (p, color, rx = 26, ry = 18) => tool('draw_shape', { ...взгляд, shape: 'ellipse', from: { x: p.x - rx, y: p.y - ry }, to: { x: p.x + rx, y: p.y + ry }, color });
  const кадр = async (имя) => { const к = (await tool('render_view', { ...взгляд, flat: true })).картинка; снять(имя, к); return к; };
  await глаз(L, '#ffffff'); r = await глаз(R, '#ffffff');
  check(!r.отказ, `глаза нарисованы ${r.отказ || ''}`);
  await глаз(L, '#102060', 9, 12); await глаз(R, '#102060', 9, 12);
  let ц = await пиксели(await кадр('вид-4-глаза'), [L, R, { x: L.x - 18, y: L.y }]);
  check(близко(ц[0], [16, 32, 96]) && близко(ц[1], [16, 32, 96]) && близко(ц[2], [255, 255, 255]), 'на модели — белки и зрачки');
  // Рот
  await tool('edit_expression', { part: 'mouth', name: 'neutral' });
  r = await tool('paint_stroke', { ...взгляд, paths: [[{ x: M.x - 35, y: M.y }, { x: M.x + 35, y: M.y }]], size: рост * 0.012, color: '#a02030' });
  ц = await пиксели(await кадр('вид-5-рот'), [L, M]);
  check(!r.отказ && близко(ц[0], [16, 32, 96]) && близко(ц[1], [160, 32, 48]), `рот кистью, глаза на месте ${r.отказ || ''}`);
  // Моргание — отдельное выражение; радость — копией.
  await tool('edit_expression', { part: 'eyes', name: 'blink' });
  ц = await пиксели(await кадр('вид-6-пусто'), [L]);
  check(!близко(ц[0], [16, 32, 96]), 'новое выражение начинается пустым');
  await tool('paint_stroke', { ...взгляд, paths: [[{ x: L.x - 22, y: L.y }, { x: L.x + 22, y: L.y }], [{ x: R.x - 22, y: R.y }, { x: R.x + 22, y: R.y }]], size: рост * 0.01, color: '#201008' });
  r = await tool('edit_expression', { part: 'eyes', name: 'joy', copy_from: 'neutral' });
  ц = await пиксели(await кадр('вид-7-копия'), [L]);
  check(!r.отказ && близко(ц[0], [16, 32, 96]), `copy_from переносит рисунок ${r.отказ || ''}`);
  await tool('undo');
  ц = await пиксели(await кадр('x'), [L]);
  check(!близко(ц[0], [16, 32, 96]), 'копия отменяется своим шагом');
  await tool('redo');
  await tool('undo', { steps: 2 });
  check(await c.js('window.__paint.state.face.shown.eyes') === 'blink', 'отмена сперва показывает то выражение, которое правит');
  await tool('redo', { steps: 2 });
  r = await tool('get_face', { render: true });
  снять('вид-8-лист', r.картинка);
  check(r.картинка && r.face.expressions.eyes.join() === 'neutral,blink,joy' && r.face.expressions.mouth.join() === 'neutral' && r.face.list.every((e) => e.by === 'claude'), `лист выражений: ${JSON.stringify(r.face?.expressions)}`);
  // Покраска не выходит за лицо
  await tool('edit_expression', { part: 'full', name: 'anger' });
  r = await tool('fill', { target: {}, color: '#ff00ff' });
  const вне = await c.js(`(() => { const f = window.__paint.state.face, t = window.__paint.targets.get(f.mesh), L = t.layers.find((x) => x.slot === 'full'); let a = 0, b = 0; for (let p = 0; p < t.faceMask.length; p++) if (L.rgba[p * 4 + 3]) { if (t.faceMask[p]) a++; else b++; } return [a, b]; })()`);
  check(вне[0] > 100 && вне[1] === 0, `заливка в выражении — только на лице: ${вне}`);
  r = await tool('fill', { target: { facing: 'back' }, color: '#00ff00' });
  check(/outside the face/.test(r.отказ), 'заливка мимо лица объясняет, почему пусто');
  r = await tool('delete_expression', { part: 'full', name: 'anger' });
  check(r.expressions?.length === 4, 'выражение удалено без вопроса в окне');
  r = await tool('set_active_layer', { layer: 1 });
  check(!r.отказ && r.layers.find((x) => x.active).index === 1, 'возврат к обычному слою');
  check(/edit_expression/.test((await tool('set_active_layer', { layer: r.layers.find((x) => x.face === 'full').index })).отказ), 'слой лица выбирается выражением');
  check(/none of its expressions is shown/.test((await tool('fill', { target: {}, color: '#ff0000', layer: r.layers.find((x) => x.face === 'full').index })).отказ), 'в слой без показанного выражения краска не уходит');

  // Человек порисовал на выражении — без спроса больше не трогаем.
  await tool('edit_expression', { part: 'eyes', name: 'joy' });
  await c.js(`(() => { const p = window.__paint; const e = p.history.entries[p.history.index]; const L = [...p.targets.values()][0].layers.find((x) => x.slot === 'eyes'); p.history.push({ ...e, by: undefined, layer: L, face: { slot: 'eyes', expr: 'joy' }, label: 'act.brush' }); })()`);
  check((await tool('get_face')).face.list.find((e) => e.name === 'joy').touchedByOwner === true, 'рука человека на выражении замечена');
  check(/drawn by the owner/.test((await tool('edit_expression', { part: 'eyes', name: 'joy' })).отказ), 'его выражение без разрешения не правится');
  check(/belongs to the owner/.test((await tool('delete_expression', { part: 'eyes', name: 'joy' })).отказ), 'и не удаляется');
  check(/owner has drawn/.test((await tool('remove_face')).отказ), 'и лицо целиком не убирается');

  // Проект и выгрузка
  const до = await карты();
  r = await tool('save_project', { path: проект });
  await tool('close_project');
  await tool('open_project', { path: проект });
  const f2 = (await tool('get_face')).face;
  check(!r.отказ && f2?.by === 'claude' && f2.expressions.eyes.join() === 'neutral,blink,joy' && f2.list.find((e) => e.name === 'joy').touchedByOwner && await карты() === до, 'сохранено и открыто: выражения и авторы на месте, карта та же');
  check((await tool('get_state')).layers[2].blend === 'screen', 'наложение слоя сохранилось');
  r = await tool('export_for_game', { folder: можно, name: 'kid_game' });
  const файлы = fs.readdirSync(можно);
  const j = файлы.includes('kid_game_face.json') && JSON.parse(fs.readFileSync(path.join(можно, 'kid_game_face.json'), 'utf8'));
  check(j && j.eyes.expressions.join() === 'neutral,blink,joy' && файлы.includes(j.eyes.file) && r.materials.some((m) => m.name === 'Face'), `выгрузка для игры: Face, атласы, JSON ${r.отказ || ''}`);

  /* Свет и эффекты */
  await tool('set_layer_visibility', { layer: 2, visible: false });
  const вид = { view: 'front', width: 300, height: 400 };
  const картина = async (имя) => { const b = (await tool('render_view', вид)).картинка; снять(имя, b); return b; };
  const светлота = (b) => c.js(`(async () => { const im = new Image(); im.src = 'data:image/png;base64,${b}'; await im.decode(); const k = document.createElement('canvas'); k.width = im.width; k.height = im.height; const g = k.getContext('2d'); g.drawImage(im, 0, 0); const d = g.getImageData(0, 0, im.width, im.height).data; let n = 0, s = 0; for (let i = 0; i < d.length; i += 4) if (d[i] !== 122 || d[i + 1] !== 127) { n++; s += d[i]; } return s / n; })()`);
  const обычный = await картина('вид-9-свет');
  const работа = (await tool('get_state')).unsaved.any;
  r = await tool('set_light', { power: 0.4 });
  const темно = await светлота(await картина('вид-10-темно'));
  check(r.before.power === 1 && темно < (await светлота(обычный)) * 0.85, `слабый свет темнее: ${темно.toFixed(0)} против ${(await светлота(обычный)).toFixed(0)}`);
  await tool('set_light', { power: 1, angle: 180 });
  check(await картина('x') !== обычный, 'поворот света меняет снимок');
  await tool('set_light', { angle: 0, unlit: true });
  check(await c.js('document.getElementById("light-unlit").checked'), 'без света — и в окне галка стоит');
  await tool('set_light', { unlit: false });
  check(await картина('x') === обычный, 'свет возвращён — снимок прежний');
  check(/from 0.3 to 2/.test((await tool('set_light', { power: 9 })).отказ), 'сила вне пределов отказана');
  r = await tool('set_effect', { effect: 'pixelArt', size: 8, levels: 4 });
  check(r.before.effect === 'none' && r.effect.size === 8 && await картина('вид-11-пиксели') !== обычный, 'пиксель-арт виден на снимке');
  r = await tool('set_effect', { effect: 'anime', steps: 3, line: 3 });
  check(r.before.effect === 'pixelArt' && r.effect.effect === 'anime' && await картина('вид-12-аниме') !== обычный, 'аниме сменяет пиксель-арт');
  check(/not a setting of anime/.test((await tool('set_effect', { effect: 'anime', size: 4 })).отказ), 'чужая настройка отказана');
  await tool('set_effect', { effect: 'none' });
  check(await картина('x') === обычный && (await tool('get_state')).look.effect.effect === 'none', 'эффект выключен — снимок прежний');
  check((await tool('get_state')).unsaved.any === работа, 'свет и эффекты проект не меняют');

  r = await tool('remove_face', { replace_owner: true });
  check(r.removed && (await tool('get_face')).face === null, 'лицо убрано с разрешения');
  check(!(await c.js('window.__paint.bootErrors')).length, 'без ошибок запуска');
  const непойманные = app.лог.split('\n').filter((x) => /Uncaught|TypeError|ReferenceError/.test(x));
  check(!непойманные.length, `без исключений в журнале ${непойманные[0] || ''}`);
  c.close();
  app.kill();
  await app.вышел;
  console.log(провалы.length ? `\nПРОВАЛ: ${провалы.length}` : '\nВсё на месте.');
  if (!провалы.length) fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(провалы.length ? 1 : 0);
})().catch((e) => { console.error('Ошибка проверки:', e); process.exit(2); });
