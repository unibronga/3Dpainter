/**
 * Инструменты «от руки» через подключение ИИ: кисть, ластик, фигуры, надпись,
 * картинка, лассо, пипетка.
 *
 *   node tests/mcp-draw-roundtrip.cjs              (npm test зовёт сам, после сборки)
 *   MCP_MODEL=/путь/merc_1.glb MCP_SHOTS=/папка  node tests/mcp-draw-roundtrip.cjs
 *
 * Куда легла краска, проверяется по пикселям снимка без света, а не по ответам
 * команд: промах камеры иначе не виден — и мазок, и пипетка ошиблись бы вместе.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { tmp, можно, rpc, tool, готов, check, провалы } = require('./mcp-client.cjs')();
const { запустить, cdp } = require('./live.cjs')({ tmp });

/** PNG 64×32 с прозрачным полем: слева красный, справа синий, верх — зелёная полоса. */
function эмблема(файл) {
  const W = 64, H = 32, b = [];
  for (let y = 0; y < H; y++) { b.push(0); for (let x = 0; x < W; x++) b.push(...(x < 4 || x >= 60 ? [0, 0, 0, 0] : y < 10 ? [0, 200, 0, 255] : x < 32 ? [255, 0, 0, 255] : [0, 0, 255, 255])); }
  const кусок = (имя, d) => { const т = Buffer.concat([Buffer.from(имя), d]), о = Buffer.alloc(12 + d.length); о.writeUInt32BE(d.length, 0); т.copy(о, 4); о.writeUInt32BE(zlib.crc32(т) >>> 0, 8 + d.length); return о; };
  const h = Buffer.alloc(13); h.writeUInt32BE(W, 0); h.writeUInt32BE(H, 4); h[8] = 8; h[9] = 6;
  fs.writeFileSync(файл, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), кусок('IHDR', h), кусок('IDAT', zlib.deflateSync(Buffer.from(b))), кусок('IEND', Buffer.alloc(0))]));
}

const модель = path.join(можно, 'модель.glb');
fs.copyFileSync(process.env.MCP_MODEL || path.join(__dirname, 'fixtures', 'kid.glb'), модель);
const знак = path.join(можно, 'знак.png');
эмблема(знак);
const кадры = process.env.MCP_SHOTS;
const СЕРЫЙ = '#808080';

(async () => {
  console.log('\nИнструменты «от руки» через MCP:');
  const app = запустить();
  process.on('exit', () => app.kill());
  const c = await cdp();
  await готов();
  /** Цвета пикселей снимка (без света): [r,g,b] по точкам. */
  const пиксели = (b64, точки) => c.js(`(async () => { const im = new Image(); im.src = 'data:image/png;base64,${b64}'; await im.decode();
    const k = document.createElement('canvas'); k.width = im.width; k.height = im.height; const g = k.getContext('2d'); g.drawImage(im, 0, 0);
    return ${JSON.stringify(точки)}.map((p) => [...g.getImageData(p.x | 0, p.y | 0, 1, 1).data].slice(0, 3)); })()`);
  const как = (px, hex, допуск = 40) => [1, 3, 5].every((i, k) => Math.abs(px[k] - parseInt(hex.slice(i, i + 2), 16)) <= допуск);
  const краска = () => c.js(`(() => { let h = 7; for (const [, t] of window.__paint.targets) for (const b of [t.composite, t.orm]) for (let i = 0; i < b.length; i++) h = (Math.imul(h, 31) + b[i]) | 0; return h; })()`);
  const снять = (имя, b64) => { if (кадры) fs.writeFileSync(path.join(кадры, имя + '.png'), Buffer.from(b64, 'base64')); };

  const имена = (await rpc('tools/list')).tools.map((x) => x.name);
  check(['paint_stroke', 'erase', 'draw_shape', 'draw_text', 'place_image', 'select_area', 'pick_material'].every((x) => имена.includes(x)), `команд ${имена.length}, рисующие на месте`);

  let s = await tool('new_project', { model: модель });
  check(!s.отказ && s.selection === null, `модель открыта ${s.отказ || ''}`);
  await tool('fill', { target: {}, color: СЕРЫЙ });
  await tool('new_layer', { name: 'От руки' });

  // Кадр — верхняя половина спереди; точка на теле в его середине.
  const { min, max } = s.model.bounds;
  const рост = max[1] - min[1];
  const вид = { view: 'front', width: 800, height: 800, focus: { box: { min: [null, min[1] + рост * 0.35, null], max: [null, min[1] + рост * 0.8, null] } } };
  const снимок = async () => (await tool('render_view', { ...вид, flat: true })).картинка;
  const сетка = [];
  for (let y = 240; y <= 560; y += 20) for (let x = 240; x <= 560; x += 20) сетка.push({ x, y });
  const попали = (await tool('pick_material', { ...вид, points: сетка.slice(0, 64) })).points;
  check(попали.length === 64 && попали.some((p) => p.hit) && попали.filter((p) => p.hit).every((p) => p.color === '#808080' && p.roughness === 0.9), 'pick_material читает цвет и поверхность');

  // Самое широкое место тела в кадре: там и рисуем.
  const чисто = await снимок();
  const ряд = async (y) => { const т = Array.from({ length: 80 }, (_, i) => ({ x: i * 10, y })); const ц = await пиксели(чисто, т); let a = -1, лучший = [0, 0]; т.forEach((p, i) => { const да = как(ц[i], СЕРЫЙ, 3); if (да && a < 0) a = i; if ((!да || i === 79) && a >= 0) { if (i - a > лучший[1] - лучший[0]) лучший = [a, i]; a = -1; } }); return лучший.map((v) => v * 10); };
  let y0 = 0, x0 = 0, x1 = 0;
  for (let y = 200; y <= 600; y += 40) { const [a, b] = await ряд(y); if (b - a > x1 - x0) { x0 = a; x1 = b; y0 = y; } }
  const cx = Math.round((x0 + x1) / 2), ш = x1 - x0;
  check(ш > 80, `место для рисования: ряд ${y0}, ширина ${ш}`);
  const пусто = await краска();

  // Кисть: линия по середине, толщина в метрах — в пикселях снимка.
  const путь = [{ x: cx - ш * 0.3, y: y0 }, { x: cx + ш * 0.3, y: y0 }];
  let r = await tool('paint_stroke', { ...вид, paths: [путь], size: рост * 0.03, color: '#ff0000', roughness: 0.3, render: true });
  check(!r.отказ && r.painted[0].texels > 50 && r.картинка.length > 2000, `paint_stroke: текселей ${r.painted?.[0].texels}, отпечатков ${r.dabs} ${r.отказ || ''}`);
  let к = await снимок();
  снять('рука-1-кисть', к);
  const доли = [0, 0.2, 0.4, 0.6, 0.8, 1].map((d) => ({ x: путь[0].x + (путь[1].x - путь[0].x) * d, y: y0 }));
  let ц = await пиксели(к, доли);
  check(ц.every((p) => как(p, '#ff0000')), `линия сплошная от точки до точки ${JSON.stringify(ц[2])}`);
  const столбец = Array.from({ length: 200 }, (_, i) => ({ x: cx, y: y0 - 100 + i }));
  const толщина = (await пиксели(к, столбец)).filter((p) => как(p, '#ff0000', 90)).length;
  const наМетр = 800 / (Math.max(рост * 0.45, max[0] - min[0]) * 1.15);   // кадр вписан по большей стороне
  check(Math.abs(толщина - рост * 0.03 * наМетр) < рост * 0.03 * наМетр * 0.3, `толщина ${толщина} px при заказанных ~${(рост * 0.03 * наМетр).toFixed(0)}`);
  check((await tool('pick_material', { ...вид, points: [{ x: cx, y: y0 }] })).points[0].roughness === 0.3, 'поверхность легла вместе с цветом');
  check((await tool('get_state')).unsaved.by.join() === 'claude', 'правка записана на Claude');
  check(await c.js('window.__paint.history.entries.at(-1).label') === 'act.aiBrush', 'шаг истории — «ИИ: кисть»');

  // Отмена и возврат.
  const сКистью = await краска();
  await tool('undo');
  check(await краска() === пусто, 'undo снимает мазок');
  await tool('redo');
  check(await краска() === сКистью, 'redo возвращает его');

  // Ластик — по пути и по граням.
  r = await tool('erase', { ...вид, paths: [[{ x: cx, y: y0 }]], size: рост * 0.05 });
  ц = await пиксели(await снимок(), [{ x: cx, y: y0 }, путь[0]]);
  check(!r.отказ && как(ц[0], СЕРЫЙ) && как(ц[1], '#ff0000'), 'ластик стёр середину, край остался');
  r = await tool('erase', { target: {} });
  check(!r.отказ && await c.js('(() => { const t = [...window.__paint.targets.values()][0]; const a = t.activeLayer.rgba; for (let i = 3; i < a.length; i += 4) if (a[i] && t.composite[i] === 0) return false; return true; })()'), 'erase {target} стирает грани целиком');
  ц = await пиксели(await снимок(), [путь[0]]);
  check(как(ц[0], СЕРЫЙ), 'под стёртым — слой ниже');
  check(/Give either paths/.test((await tool('erase', {})).отказ), 'erase без цели отказан');

  // Фигуры.
  const п = ш * 0.2;
  await tool('draw_shape', { ...вид, shape: 'rect', from: { x: cx - п, y: y0 - п / 2 }, to: { x: cx + п, y: y0 + п / 2 }, color: '#00aa00' });
  ц = await пиксели(к = await снимок(), [{ x: cx, y: y0 }, { x: cx + п * 0.8, y: y0 }, { x: cx, y: y0 + п * 0.8 }]);
  check(как(ц[0], '#00aa00') && как(ц[1], '#00aa00') && как(ц[2], СЕРЫЙ), 'прямоугольник лёг по рамке');
  await tool('undo');
  await tool('draw_shape', { ...вид, shape: 'rect', from: { x: cx - п, y: y0 - п / 2 }, to: { x: cx + п, y: y0 + п / 2 }, angle: 90, color: '#00aa00' });
  ц = await пиксели(await снимок(), [{ x: cx + п * 0.8, y: y0 }, { x: cx, y: y0 + п * 0.8 }]);
  check(как(ц[0], СЕРЫЙ) && как(ц[1], '#00aa00'), 'с углом 90° — стоймя');
  await tool('undo');
  await tool('draw_shape', { ...вид, shape: 'ellipse', from: { x: cx - п, y: y0 - п }, to: { x: cx + п, y: y0 + п }, outline: true, thickness: 8, color: '#00aa00' });
  ц = await пиксели(await снимок(), [{ x: cx, y: y0 }, { x: cx - п + 1, y: y0 }]);
  check(как(ц[0], СЕРЫЙ) && как(ц[1], '#00aa00', 70), 'контур эллипса: край есть, середина пустая');
  await tool('undo');

  // Надпись.
  r = await tool('draw_text', { ...вид, text: 'ЁЖ 7', at: { x: cx, y: y0 }, text_height: Math.max(20, ш * 0.18), color: '#ffff00', font: 'impact', render: true });
  const рамка = Array.from({ length: 900 }, (_, i) => ({ x: cx - ш * 0.25 + (i % 30) * ш * 0.5 / 30, y: y0 - ш * 0.1 + Math.floor(i / 30) * ш * 0.2 / 30 }));
  к = await снимок();
  снять('рука-2-надпись', к);
  const жёлтых = (await пиксели(к, рамка)).filter((p) => как(p, '#ffff00', 60)).length;
  check(!r.отказ && жёлтых > 60 && жёлтых < 800, `надпись читается: ${жёлтых} из 900 точек её рамки ${r.отказ || ''}`);
  await tool('undo');
  check(/Fonts:/.test((await tool('draw_text', { ...вид, text: 'a', at: { x: cx, y: y0 }, color: '#000000', font: 'Nope' })).отказ), 'чужой шрифт — отказ со списком');

  // Картинка: стороны не перепутаны, прозрачное не кладётся.
  const w = ш * 0.5;
  const точки = [{ x: cx - w * 0.3, y: y0 + w * 0.12 }, { x: cx + w * 0.3, y: y0 + w * 0.12 }, { x: cx + w * 0.1, y: y0 - w * 0.17 }, { x: cx - w * 0.485, y: y0 }];
  r = await tool('place_image', { ...вид, image: знак, at: { x: cx, y: y0 }, image_width: w, one_piece: false });
  ц = await пиксели(к = await снимок(), точки);
  снять('рука-3-картинка', к);
  check(!r.отказ && как(ц[0], '#ff0000') && как(ц[1], '#0000ff') && как(ц[2], '#00c800') && как(ц[3], СЕРЫЙ), `картинка: лево красное, право синее, верх зелёный, поля прозрачны ${r.отказ || JSON.stringify(ц)}`);
  await tool('undo');
  await tool('add_reference', { paths: [знак] });
  r = await tool('place_image', { ...вид, image: 0, corners: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([a, b]) => ({ x: cx + a * w / 2, y: y0 + b * w / 4 })) });
  check(!r.отказ, `референс по номеру, четырьмя углами ${r.отказ || ''}`);
  await tool('undo');
  check(/outside the allowed folders/.test((await tool('place_image', { ...вид, image: path.join(tmp, 'x.png'), at: { x: cx, y: y0 } })).отказ), 'картинка вне папок отказана');
  check(/missed the surface|misses the model/.test((await tool('place_image', { ...вид, image: знак, at: { x: 3, y: 3 }, image_width: 5 })).отказ), 'мимо модели — отказ, а не молчание');

  // Лассо: краска только внутри, чужое выделение не трогается.
  const кв = (a) => [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => ({ x: cx + i * a, y: y0 + j * a }));
  r = await tool('select_area', { ...вид, points: кв(п), render: true });
  check(r.selection?.by === 'claude' && r.selection.triangles > 0 && r.картинка, `select_area: граней ${r.selection?.triangles} ${r.отказ || ''}`);
  await tool('fill', { target: {}, color: '#0044ff' });
  ц = await пиксели(к = await снимок(), [{ x: cx, y: y0 }, { x: cx + п * 1.4, y: y0 }]);
  снять('рука-4-лассо', к);
  check(как(ц[0], '#0044ff') && как(ц[1], СЕРЫЙ), 'заливка легла только внутри лассо');
  // Волоски старого цвета вдоль складок: полоса за краем грани не должна считаться спрятанной.
  const внутри = Array.from({ length: 10000 }, (_, i) => ({ x: cx - п * 0.9 + (i % 100) * п * 0.018, y: y0 - п * 0.9 + Math.floor(i / 100) * п * 0.018 }));
  const волосков = (await пиксели(к, внутри)).filter((p) => !как(p, '#0044ff', 60)).length;
  check(волосков < 40, `внутри лассо закрашено сплошь: чужих точек ${волосков} из 10000`);
  const спина = await tool('pick_material', { view: 'back', points: Array.from({ length: 60 }, (_, i) => ({ x: 300 + (i % 10) * 16, y: 150 + Math.floor(i / 10) * 40 })) });
  check(спина.points.filter((p) => p.hit).every((p) => p.color === '#808080'), 'сзади лассо ничего не задело');
  check(/outside the current selection/.test((await tool('paint_stroke', { ...вид, view: 'back', paths: [[{ x: cx, y: y0 }]], color: '#ff0000' })).отказ), 'мазок мимо выделения объясняет, почему пусто');
  await tool('select_area', { ...вид, points: кв(п / 2), mode: 'sub' });
  await tool('fill', { target: {}, color: '#ff8800' });
  ц = await пиксели(await снимок(), [{ x: cx, y: y0 }, { x: cx + п * 0.75, y: y0 }]);
  check(как(ц[0], '#0044ff') && как(ц[1], '#ff8800'), 'режим sub вырезал середину');
  r = await tool('select_area', { action: 'clear' });
  check(r.selection === null && (await tool('get_state')).selection === null, 'выделение снято');
  await c.js('window.__paint.selectAll?.() ?? document.dispatchEvent(new KeyboardEvent("keydown", { key: "a", code: "KeyA", metaKey: true, bubbles: true }))');
  s = await tool('get_state');
  check(s.selection?.by === 'owner', `выделение человека видно как его (${JSON.stringify(s.selection)})`);
  check(/made by the owner/.test((await tool('select_area', { action: 'clear' })).отказ), 'и без спроса не снимается');
  check((await tool('select_area', { action: 'clear', replace_owner: true })).selection === null, 'с replace_owner — снимается');

  // Развёртка: точки снимка render_uv.
  await tool('undo', { steps: 2 });
  const uv = await tool('render_uv', { mesh: 0, size: 1024 });
  const центр = await c.js(`(() => { const { cache } = window.__paint.viewport.paintables[0]; const { uv, idx, triCount } = cache; let best = 0, t0 = 0;
    for (let t = 0; t < triCount; t++) { const [a, b, d] = [0, 1, 2].map((k) => idx[t * 3 + k] * 2); const A = Math.abs((uv[b] - uv[a]) * (uv[d + 1] - uv[a + 1]) - (uv[d] - uv[a]) * (uv[b + 1] - uv[a + 1])); if (A > best) { best = A; t0 = t; } }
    const [a, b, d] = [0, 1, 2].map((k) => idx[t0 * 3 + k] * 2); return { x: (uv[a] + uv[b] + uv[d]) / 3 * 1024, y: (1 - (uv[a + 1] + uv[b + 1] + uv[d + 1]) / 3) * 1024 }; })()`);
  r = await tool('paint_stroke', { space: 'uv', uv_size: 1024, paths: [[центр]], color: '#ff00ff', render: true });
  ц = await пиксели(r.картинка || uv.картинка, [центр]);
  check(!r.отказ && ц[0][0] > 150 && ц[0][1] < 90 && ц[0][2] > 150, `мазок в развёртке лёг в свою точку ${JSON.stringify(ц[0])} ${r.отказ || ''}`);
  check((await tool('pick_material', { space: 'uv', points: [центр] })).points[0].color === '#FF00FF', 'пипетка в развёртке');

  // Граница, материал, узор, тонкая кисть, отказы.
  const детали = (await tool('describe_model', { limit: 5 })).meshes[0].pieces.items;
  const деталь = (await tool('pick_material', { ...вид, points: [{ x: cx, y: y0 }] })).points[0].piece;
  const чужая = детали.find((d) => d.id !== деталь);
  if (чужая) check(/Nothing was painted/.test((await tool('paint_stroke', { ...вид, paths: [[{ x: cx, y: y0 }]], size: 0.001, color: '#ff0000', within: { pieces: [чужая.id] } })).отказ), 'within держит краску на своей детали');
  r = await tool('paint_stroke', { ...вид, paths: [путь], size: 0.00001, material: 'metal', brush: 'dryBrush', curve: true });
  check(!r.отказ && /widened/.test(r.note), `слишком тонкая кисть расширена: ${r.size} м`);
  r = await tool('fill', { target: {}, material: 'wood' });
  const цвета = await c.js('new Set(Array.from({ length: 400 }, (_, i) => { const t = [...window.__paint.targets.values()][0]; const o = (i * 2621) % (t.size * t.size) * 4; return t.composite.slice(o, o + 3).join(); })).size');
  check(!r.отказ && цвета > 20, `заливка материалом «дерево» — с узором (${цвета} оттенков)`);
  check(/Too many dabs/.test((await tool('paint_stroke', { ...вид, paths: Array.from({ length: 60 }, (_, i) => [{ x: x0, y: y0 + i / 10 }, { x: x1, y: y0 }]), size: 0.00001, color: '#ff0000' })).отказ), 'слишком длинная работа отказана целиком');

  // Мазок человека поверх: ИИ его не отменит.
  await c.js(`(() => { const p = window.__paint; const e = p.history.entries.at(-1); p.history.push({ ...e, by: undefined, label: 'act.brush' }); })()`);
  check(/not yours/.test((await tool('undo')).отказ), 'чужой шаг не отменяется');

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
