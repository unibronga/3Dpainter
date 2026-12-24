/**
 * Весь путь модели через подключение ИИ, без единого клика человека:
 * файл модели → проект → покраска → сохранение → выгрузка для игры → закрыть.
 *
 *   node tests/mcp-roundtrip.cjs                 (npm test зовёт сам, после сборки)
 *   MCP_MODEL=/путь/merc_1.glb MCP_SHOTS=/папка  node tests/mcp-roundtrip.cjs
 *
 * Настоящая оболочка и настоящий HTTP-запрос с ключом; «человек» — это вызовы
 * страницы через CDP. Модель по умолчанию — лист со скелетом из fixtures,
 * свою можно назвать в `MCP_MODEL`: она копируется, исходник не трогается.
 */

const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const { tmp, можно, rpc, tool, готов, check, провалы } = require('./mcp-client.cjs')();
const нельзя = path.join(tmp, 'Чужое');
fs.mkdirSync(нельзя);
const { запустить, cdp, пауза } = require('./live.cjs')({ tmp });

/* ── GLB: прочитать и переписать описание ── */
function glb(файл) {
  const b = fs.readFileSync(файл);
  const n = b.readUInt32LE(12);
  return { json: JSON.parse(b.subarray(20, 20 + n).toString('utf8')), хвост: b.subarray(20 + n) };
}
function записатьGLB(файл, { json, хвост }) {
  let j = Buffer.from(JSON.stringify(json), 'utf8');
  j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const h = Buffer.alloc(20);
  h.write('glTF', 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(20 + j.length + хвост.length, 8);
  h.writeUInt32LE(j.length, 12); h.write('JSON', 16);
  fs.writeFileSync(файл, Buffer.concat([h, j, хвост]));
}
function паспорт(файл) {
  const { json: j, хвост } = glb(файл);
  const A = j.accessors, V = j.bufferViews;
  const числа = (i) => {
    const a = A[i], v = V[a.bufferView], ш = { SCALAR: 1, VEC3: 3, VEC4: 4, MAT4: 16 }[a.type];
    const с = 8 + (v.byteOffset || 0) + (a.byteOffset || 0);
    return Array.from({ length: a.count * ш }, (_, k) => хвост.readFloatLE(с + k * 4));
  };
  const P = j.meshes.flatMap((m) => m.primitives.map((p) => A[p.attributes.POSITION]));
  const узлы = j.nodes;
  return {
    материалы: j.materials.map((m) => m.name), карты: j.materials.map((m) => Object.keys(m.pbrMetallicRoughness || {}).filter((k) => k.endsWith('Texture')).length),
    картинок: (j.images || []).length,
    треугольников: j.meshes.reduce((n, m) => n + m.primitives.reduce((k, p) => k + A[p.indices ?? p.attributes.POSITION].count / 3, 0), 0),
    вершин: P.reduce((n, a) => n + a.count, 0), низ: Math.min(...P.map((a) => a.min[1])), верх: Math.max(...P.map((a) => a.max[1])),
    кости: (j.skins || []).flatMap((s) => s.joints.map((k) => узлы[k].name)),
    покой: (j.skins || []).flatMap((s) => s.joints.map((k) => [узлы[k].translation || [0, 0, 0], узлы[k].rotation || [0, 0, 0, 1], узлы[k].scale || [1, 1, 1]].flat())).flat(),
    клипы: (j.animations || []).map((a) => ({ имя: a.name, длина: +Math.max(...a.samplers.map((s) => A[s.input].max[0])).toFixed(4),
      ключей: a.samplers.reduce((n, s) => n + A[s.input].count, 0), дорожки: a.channels.map((c) => `${узлы[c.target.node].name}.${c.target.path}`).sort().join() })),
    ключи: (j.animations || []).flatMap((a) => a.channels
      .map((c) => [`${узлы[c.target.node].name}.${c.target.path}`, числа(a.samplers[c.sampler].output)]).sort((x, y) => (x[0] < y[0] ? -1 : 1)).flatMap((x) => x[1])),
  };
}
const близко = (a, b, eps = 1e-4) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) <= eps);

/** PNG 64×64 из двух половин: слева красная, справа синяя. */
function образец(файл) {
  const S = 64, строки = [];
  for (let y = 0; y < S; y++) { строки.push(0); for (let x = 0; x < S; x++) строки.push(...(x < 32 ? [200, 30, 40] : [20, 60, 180])); }
  const кусок = (имя, d) => {
    const т = Buffer.concat([Buffer.from(имя), d]), о = Buffer.alloc(8 + d.length + 4);
    о.writeUInt32BE(d.length, 0); т.copy(о, 4); о.writeUInt32BE(zlib.crc32(т) >>> 0, 8 + d.length);
    return о;
  };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(S, 0); ihdr.writeUInt32BE(S, 4); ihdr[8] = 8; ihdr[9] = 2;
  fs.writeFileSync(файл, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), кусок('IHDR', ihdr), кусок('IDAT', zlib.deflateSync(Buffer.from(строки))), кусок('IEND', Buffer.alloc(0))]));
}

const исходник = process.env.MCP_MODEL || path.join(__dirname, 'fixtures', 'leaf-rig.glb');
const модель = path.join(можно, 'боец.glb');
fs.copyFileSync(исходник, модель);
const реф = path.join(можно, 'образец.png');
образец(реф);
const кадры = process.env.MCP_SHOTS;

(async () => {
  console.log('\nВесь путь модели через MCP:');
  const app = запустить();
  process.on('exit', () => app.kill());       // упала проверка — программа не остаётся висеть
  const c = await cdp();
  const снять = async (имя) => { if (кадры) { await пауза(400); await c.снимок(); fs.writeFileSync(path.join(кадры, имя + '.png'), await c.снимок()); } };
  /** Отпечаток цвета и поверхности — сверить покраску до и после. */
  const краска = () => c.js(`(() => { let h = 7; for (const [, t] of window.__paint.targets) for (const b of [t.composite, t.orm]) for (let i = 0; i < b.length; i++) h = (Math.imul(h, 31) + b[i]) | 0; return h; })()`);
  const слоёв = () => c.js('[...window.__paint.targets.values()][0].layers.length');
  await c.js(`window.__диалоги = []; window.confirm = (x) => { window.__диалоги.push(x); return false; }; window.prompt = () => null; 1`);
  await готов();

  const до = паспорт(модель);
  const { tools } = await rpc('tools/list');
  const имена = tools.map((x) => x.name);
  const старые = ['describe_model', 'render_view', 'render_uv', 'fill', 'fill_at', 'find_patches', 'new_layer', 'undo', 'save_project'];
  check(старые.every((x) => имена.includes(x)) && new Set(имена).size === имена.length, `команд ${имена.length}, прежние девять на месте`);

  // 1. Несохранённая работа человека.
  let s = await tool('get_state');
  check(s.project?.name && !s.unsaved.any && s.allowedFolders[0] === можно, `get_state: демо открыто, правок нет, папки названы (${s.program.version})`);
  await c.js(`(() => { const p = window.__paint; const t = [...p.targets.values()][0]; document.getElementById('btn-layer-add').click(); return t.layers.length; })()`);
  const чужая = await краска(), чужихСлоёв = await слоёв();
  s = await tool('get_state');
  check(s.unsaved.by.join() === 'owner', `правка человека видна как его (${s.unsaved.by})`);
  let r = await tool('new_project', { model: модель });
  check(/unsaved changes made by the owner/.test(r.отказ), `new_project отказан: ${r.отказ?.slice(0, 90)}…`);
  r = await tool('new_project', { model: модель, discard_unsaved: true });
  check(/never throws away the owner's work/.test(r.отказ), 'discard_unsaved при работе человека отказан');
  r = await tool('new_project', { model: модель, save_first: true });
  check(/Cannot save first/.test(r.отказ), 'save_first без файла проекта отказан, просит путь');
  r = await tool('close_project', { discard_unsaved: true });
  check(!!r.отказ, 'close_project отказан тоже');
  check(await краска() === чужая && await слоёв() === чужихСлоёв && (await tool('get_state')).unsaved.by.join() === 'owner', 'проект человека цел, правка по-прежнему не сохранена');

  // 2. Сохранили — можно открывать.
  const чужой = path.join(можно, 'чужой.3dpaint');
  r = await tool('save_project', { path: чужой });
  check(r.saved === чужой && fs.statSync(чужой).size === r.bytes && !r.unsaved.any, `работа человека сохранена (${r.bytes} байт)`);
  s = await tool('new_project', { model: модель });
  check(!s.отказ && s.summary.triangles === до.треугольников && s.bones === до.кости.length && s.clips.length === до.клипы.length,
    `new_project: граней ${s.summary?.triangles}, островов ${s.summary?.uvIslands}, костей ${s.bones}, клипов ${s.clips?.length} ${s.отказ || ''}`);
  check(s.sourceModel === undefined && s.project.sourceModel === модель && s.project.file === null, 'исходник известен, файла проекта ещё нет');
  const рост = до.верх - до.низ;
  const d = await tool('describe_model', { limit: 5 });
  check(!d.отказ && Math.abs(s.model.bounds.height - рост) < 0.002, `describe_model отвечает, высота ${s.model.bounds.height} (в файле ${рост.toFixed(3)})`);
  await снять('1-новый');
  if (кадры) { await c.js('window.__paint.settingsModal.open("ai")'); await снять('настройки'); await c.js('window.__paint.settingsModal.modal.close()'); }

  // 3. Референс, слой, заливки.
  r = await tool('add_reference', { paths: [реф] });
  check(r.added?.join() === 'образец.png' && await c.js('!document.querySelector(".refs").hidden'), 'референс приложен и виден в окне');
  r = await tool('add_reference', { paths: [реф] });
  check(r.already?.length === 1 && r.references.length === 1, 'тот же референс второй раз не ложится');
  const красный = await tool('pick_color', { image: 0, x: 10, y: 20 });
  const синий = await tool('pick_color', { image: реф, x: 100, y: 40, width: 128, height: 128, radius: 3 });
  check(красный.color === '#C81E28' && синий.color === '#143CB4', `pick_color: ${красный.color}, ${синий.color}`);
  const край = await tool('pick_color', { image: 'образец.png', x: 32, y: 32, radius: 6 });
  check(!!край.warning && !!край.картинка, 'на границе цветов pick_color предупреждает и даёт крупный план');
  r = await tool('new_layer', { name: 'Одежда' });
  const слой = r.layer;
  check(!r.отказ && r.layers[слой].name === 'Одежда', 'new_layer');
  await tool('fill', { target: {}, color: красный.color, roughness: 0.8 });
  const верх = до.низ + рост * 0.6;
  await tool('fill', { target: { above: верх }, color: синий.color, roughness: 0.35 });
  const двеЗаливки = await краска();
  await tool('fill', { target: { below: до.низ + рост * 0.2 }, color: '#202020', roughness: 0.5, metalness: 0.4 });
  const триЗаливки = await краска();
  r = await tool('undo');
  check(r.undone === 1 && await краска() === двеЗаливки, 'undo убрал последнюю заливку');
  r = await tool('redo');
  check(r.redone === 1 && await краска() === триЗаливки, 'redo вернул её точь-в-точь');
  check(/Nothing to redo/.test((await tool('redo')).отказ), 'возвращать больше нечего');
  await tool('undo');
  await c.js('window.__paint.history.redo(); window.__paint.history.undo()');
  check(/Nothing to redo/.test((await tool('redo')).отказ), 'шаг, отменённый человеком, ИИ не возвращает');
  await c.js('window.__paint.history.redo()');
  r = await tool('render_view', { view: 'front' });
  check((r.картинка || '').length > 2000, 'render_view отдаёт кадр');
  if (кадры) fs.writeFileSync(path.join(кадры, 'вид-до.png'), Buffer.from(r.картинка, 'base64'));
  const строка = await c.js('document.querySelector("#statusbar .hint").textContent');
  check(/^Claude: /.test(строка), `строка в окне: «${строка}»`);
  s = await tool('get_state');
  check(s.unsaved.any && s.layers[слой].by === 'claude' && s.layers[0].by === 'owner', `слои с авторами, не сохранено: ${s.unsaved.by}`);
  await снять('2-покрашен');

  // Слои: своё — можно, чужое — только спрятать.
  check(/belongs to the owner/.test((await tool('delete_layer', { layer: 0 })).отказ) && /belongs to the owner/.test((await tool('rename_layer', { layer: 0, name: 'x' })).отказ), 'слой человека не удалить и не переименовать');
  await tool('set_layer_visibility', { layer: слой, visible: false });
  const безСлоя = await краска();
  await tool('set_layer_visibility', { layer: слой, visible: true });
  check(безСлоя !== триЗаливки && await краска() === триЗаливки, 'слой прячется и возвращается');
  await tool('rename_layer', { layer: слой, name: 'Броня' });
  r = await tool('new_layer', { name: 'Лишний' });
  r = await tool('delete_layer', { layer: r.layer });
  check(r.layers?.length === 2 && r.layers[1].name === 'Броня', 'свой слой переименован, лишний удалён');
  r = await tool('set_active_layer', { layer: 0 });
  check(r.activeLayer === 0, 'set_active_layer');
  await tool('set_active_layer', { layer: слой });

  // Зоны.
  r = await tool('set_zone', { name: 'Belt', target: { above: верх } });
  check(r.triangles > 0 && r.zones[0].by === 'claude', `set_zone: граней ${r.triangles}`);
  check(/may contain only Latin/.test((await tool('set_zone', { name: 'Пояс', target: { above: верх } })).отказ), 'кириллица в имени зоны отказана');
  await tool('set_zone', { name: 'Temp', target: { below: до.низ + рост * 0.2 } });
  r = await tool('remove_zone', { name: 'temp' });
  check(r.zones.length === 1 && r.zones[0].name === 'Belt', 'remove_zone');
  await c.js(`(() => { const z = window.__paint.state.zones[0]; z.by = null; })()`);
  check(/belongs to the owner/.test((await tool('remove_zone', { name: 'Belt' })).отказ), 'зону человека не убрать');
  await c.js(`(() => { window.__paint.state.zones[0].by = 'ai'; })()`);
  check((await tool('get_face')).face === null, 'get_face: лица нет');

  // 4. Сохранить, закрыть, открыть.
  const свой = path.join(можно, 'новая папка', 'боец.3dpaint');
  check(/no file of its own/.test((await tool('save_project')).отказ), 'save_project без пути до первого сохранения отказан');
  r = await tool('save_project', { path: свой });
  check(r.saved === свой && fs.existsSync(свой), `save_project: файл на месте (${r.bytes} байт)`);
  const крашено = await краска();
  r = await tool('close_project');
  s = await tool('get_state');
  check(r.closed && s.project === null, 'close_project: окно пустое');
  await снять('3-пусто');
  check(/No model is open/.test((await tool('describe_model')).отказ), 'без модели покраска объясняет, что делать');
  const ошибкиПустого = await c.js(`(() => { const p = window.__paint; const out = []; for (const f of [() => p.setTool('fill-faces'), () => p.setTool('brush'), () => p.setLang('en'), () => p.setLang('ru'), () => p.viewport.frameModel(), () => p.settingsModal.open('ai'), () => p.settingsModal.modal.close(), () => p.saveAs('glb'), () => p.saveProject(), () => dispatchEvent(new Event('resize'))]) { try { f(); } catch (e) { out.push(String(e.stack)); } } return out; })()`);
  check(!ошибкиПустого.length, `пустое окно живёт: инструменты, язык, настройки ${ошибкиПустого[0] || ''}`);
  s = await tool('open_project', { path: свой });
  check(!s.отказ && await краска() === крашено, `open_project: покраска та же до текселя ${s.отказ || ''}`);
  check(s.layers[слой].name === 'Броня' && s.layers[слой].by === 'claude' && s.references.length === 1 && s.zones[0]?.name === 'Belt' && s.project.file === свой, 'слой, автор, референс и зона вернулись');
  check((await tool('pick_color', { image: 0, x: 10, y: 20 })).color === '#C81E28', 'референс из проекта — те же байты');
  await снять('4-открыт');

  // Свою несохранённую правку выбросить можно, сохранить в свой файл — тоже.
  await tool('fill', { target: {}, color: '#00ff00' });
  check(/All these|all these changes are yours/.test((await tool('open_project', { path: свой })).отказ), 'своя правка: отказ подсказывает discard_unsaved');
  s = await tool('open_project', { path: свой, discard_unsaved: true });
  check(!s.отказ && await краска() === крашено, 'discard_unsaved выбросил только свою правку');
  await tool('fill', { target: { above: верх }, color: синий.color, roughness: 0.3 });
  const перекрашено = await краска();
  s = await tool('open_project', { path: свой, save_first: true });
  check(!s.отказ && await краска() === перекрашено, 'save_first сохранил в свой файл и открыл его');

  // 5. Для игры.
  const игра = path.join(можно, 'игра', 'боец');
  r = await tool('export_for_game', { folder: игра, name: 'merc_test' });
  const файлИгры = path.join(игра, 'merc_test.glb');
  check(!r.отказ && r.files[0].path === файлИгры && fs.statSync(файлИгры).size === r.files[0].bytes, `export_for_game: ${r.files?.map((f) => `${path.basename(f.path)} ${f.bytes}`)} ${r.отказ || ''}`);
  const после = паспорт(файлИгры);
  check(Math.abs(r.bounds.height - рост) < 0.001 && Math.abs(после.верх - до.верх) < 1e-5 && Math.abs(после.низ - до.низ) < 1e-5, `рост ${r.bounds.height}, низ ${после.низ}`);
  check(после.кости.join() === до.кости.join() && близко(после.покой, до.покой, 1e-6), `костей ${после.кости.length}, имена и поза покоя те же`);
  check(JSON.stringify(после.клипы) === JSON.stringify(до.клипы), `клипы: ${после.клипы.map((k) => `${k.имя} ${k.длина}`).join(', ')}`);
  check(близко(после.ключи, до.ключи), `ключи анимаций те же (${после.ключи.length} чисел)`);
  check(после.треугольников === до.треугольников && после.картинок >= 2 && после.карты.every((n) => n === 2), `граней ${после.треугольников}, карты цвета и шероховатости на ${после.материалы}`);
  check(r.materials.map((m) => m.name).includes('Belt') && r.clips.length === до.клипы.length && r.bones === до.кости.length, 'ответ называет материалы, кости и клипы');
  const часы = fs.statSync(файлИгры).mtimeMs;
  check(/Already exists/.test((await tool('export_for_game', { folder: игра, name: 'merc_test' })).отказ) && fs.statSync(файлИгры).mtimeMs === часы, 'выгрузка поверх без overwrite отказана, файл не тронут');
  check(!(await tool('export_for_game', { folder: игра, name: 'merc_test', overwrite: true })).отказ, 'с overwrite — выгружено');
  for (const map of ['color', 'roughness', 'metalness']) {
    r = await tool('export_texture', { path: path.join(можно, map + '.png'), map, size: 512 });
    check(r.size === 512 && fs.readFileSync(r.saved).readUInt32BE(16) === 512, `export_texture ${map}`);
  }

  // 6. Новая версия модели: добавлен клип.
  const { json, хвост } = glb(модель);
  json.animations.push({ ...json.animations[0], name: 'новый-loop' });
  const сКлипом = path.join(можно, 'боец+клип.glb');
  записатьGLB(сКлипом, { json, хвост });
  let доОбновления = await краска();
  s = await tool('update_model', { model: сКлипом });
  check(!s.отказ && s.clips.length === до.клипы.length + 1 && await краска() === доОбновления, `update_model: клипов ${s.clips?.length}, покраска та же ${s.отказ || ''}`);
  check(s.zones?.[0]?.name === 'Belt' && s.references.length === 1 && s.project.file === свой && s.project.sourceModel === сКлипом && s.unsaved.by.join() === 'claude', 'зона, референс и файл проекта на месте, правка — за Claude');
  await снять('5-обновлён');
  check((await tool('save_project')).saved === свой, 'save_project без пути — в свой файл');
  s = await tool('open_project', { path: свой });
  check(s.clips.length === до.клипы.length + 1 && await краска() === доОбновления, 'после сохранения и открытия — те же клипы и покраска');
  // Лицо: грани на месте после новой версии модели, в выгрузке — описание лица.
  await c.js(`(() => { const p = window.__paint; const { mesh, cache } = p.viewport.paintables[0];
    const tris = new Uint8Array(cache.triCount); for (let i = 0; i < 12; i++) tris[i] = 1;
    p.selectTris(mesh, tris); p.faceFromSelection(); p.faceAdd('eyes', 'neutral'); return 1; })()`);
  const лицо = (await tool('get_face')).face;
  check(лицо?.triangles >= 12 && (await tool('get_state')).unsaved.by.join() === 'owner', `get_face видит лицо (граней ${лицо?.triangles}), правка — человека`);
  s = await tool('update_model', { model: модель });
  check(s.face?.triangles === лицо.triangles && s.clips?.length === до.клипы.length && s.unsaved.by.join() === 'owner,claude', `update_model: лицо на месте, правка человека по-прежнему не сохранена ${s.отказ || ''}`);
  r = await tool('export_for_game', { folder: игра, name: 'с_лицом' });
  check(r.files?.some((f) => f.path.endsWith('с_лицом_face.json')) && r.materials.some((m) => m.name === 'Face'), `с лицом — описание и материал «Face» (${r.files?.map((f) => path.basename(f.path))})`);
  s = await tool('update_model', { model: сКлипом });
  await tool('save_project');
  доОбновления = await краска();
  const чужая2 = path.join(можно, 'другая.glb');
  fs.copyFileSync(path.join(__dirname, 'fixtures', 'fox.glb'), чужая2);
  r = await tool('update_model', { model: чужая2 });
  check(/does not match/.test(r.отказ) && /vertices/.test(r.отказ) && /uvIslands/.test(r.отказ), `другая геометрия отказана с отчётом: ${r.отказ?.slice(0, 160)}…`);
  s = await tool('get_state');
  check(await краска() === доОбновления && !s.unsaved.any && s.clips.length === до.клипы.length + 1, 'проект после отказа не изменился');

  // 7. Папки и перезапись.
  fs.copyFileSync(модель, path.join(нельзя, 'm.glb'));
  fs.symlinkSync(нельзя, path.join(можно, 'ссылка'));
  for (const [имя, args] of [
    ['new_project', { model: path.join(нельзя, 'm.glb') }], ['new_project', { model: path.join(можно, 'ссылка', 'm.glb') }],
    ['save_project', { path: path.join(можно, '..', 'Чужое', 'x.3dpaint') }], ['save_project', { path: path.join(можно, 'ссылка', 'x.3dpaint') }],
    ['export_for_game', { folder: нельзя }], ['export_texture', { path: path.join(нельзя, 'x.png') }], ['add_reference', { paths: [path.join(нельзя, 'x.png')] }],
  ]) {
    r = await tool(имя, args);
    check(/outside the allowed folders/.test(r.отказ) && r.отказ.includes(можно), `${имя} вне папок отказан (${path.relative(tmp, Object.values(args).flat()[0])})`);
  }
  check(/must be an absolute path/.test((await tool('save_project', { path: 'x.3dpaint' })).отказ), 'относительный путь отказан');
  check(fs.readdirSync(нельзя).join() === 'm.glb', 'в чужой папке ничего не появилось');
  r = await tool('save_project', { path: чужой });
  check(/already exists/.test(r.отказ), 'save_project поверх чужого файла без overwrite отказан');

  // Занято: вторая команда не встаёт в очередь.
  const две = await Promise.all([tool('save_project'), ...[['fill', { target: {}, color: '#ffffff' }], ['get_state']].map(([и, а]) => пауза(120).then(() => tool(и, а)))]);
  check(!!две[0].saved && /^Busy: save_project/.test(две[1].отказ) && !!две[2].busy, `занято: «${две[1].отказ?.slice(0, 50)}», get_state отвечает (busy: ${две[2].busy})`);

  // ⌘S человека после сохранения ИИ — в тот же файл, без окна выбора.
  await tool('fill', { target: {}, color: '#808080' });
  const было = fs.statSync(свой).mtimeMs;
  await c.js('window.__paint.saveProject()');
  check(fs.statSync(свой).mtimeMs > было && !(await tool('get_state')).unsaved.any, '⌘S пишет в файл, куда сохранил ИИ');

  // Человек поработал на слое ИИ — слой больше не удалить; его правка защищена.
  await c.js(`(() => { const p = window.__paint; p.setTool('fill-layer'); const [m, t] = [...p.targets][0]; t.activeIndex = ${слой}; p.history.push({ label: 'act.brush', target: t, layer: t.layers[${слой}], rect: { x0: 0, y0: 0, x1: 0, y1: 0 }, parts: [] }); })()`);
  check(/owner has worked on layer/.test((await tool('delete_layer', { layer: слой })).отказ), 'слой ИИ, на котором работал человек, не удаляется');
  check(/by the owner/.test((await tool('close_project', { discard_unsaved: true })).отказ), 'и его правка не выбрасывается');

  check((await c.js('window.__диалоги.length')) === 0, 'ни одного вопроса человеку за весь путь');
  const ошибки = await c.js('window.__paint.bootErrors');
  check(!ошибки.length, `без ошибок запуска ${ошибки}`);
  const непойманные = app.лог.split('\n').filter((x) => /Uncaught|TypeError|ReferenceError/.test(x));
  check(!непойманные.length, `без исключений в журнале ${непойманные[0] || ''}`);

  c.close();
  app.kill();
  await app.вышел;
  console.log(провалы.length ? `\nПРОВАЛ: ${провалы.length}` : '\nВсё на месте.');
  if (!провалы.length) fs.rmSync(tmp, { recursive: true, force: true });
  process.exit(провалы.length ? 1 : 0);
})().catch((e) => { console.error('Ошибка проверки:', e); process.exit(2); });
