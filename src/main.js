/**
 * Сборка инструмента: состояние, связь панелей с вьюпортом, развёрткой и
 * ядром покраски.
 */

import './style.css';
import { Viewport, ORBIT_SPEED } from './viewport.js';
import { UVEditor } from './uveditor.js';
import { ViewCube } from './viewcube.js';
import { MenuBar } from './menubar.js';
import { PaintTarget, History, bleedLayer, remapLayer, Layer } from './layers.js';
import { Stroke, rectStencil, ellipseStencil, imageStencil } from './painter.js';
import { loadDecalImage, decalStencil, DecalOverlay, quadFromDrag, hitQuad, dragQuad, quadBounds, quadInverse } from './decal.js';
import * as THREE from 'three';
import { floodFaces, OVERLAP_LIMIT, queryGrid } from './mesh-cache.js';
import * as UI from './ui.js';
import { createBrushModal, createMaterialModal, createHelpModal,
         createSaveAsModal, createSettingsModal, createViewPngModal, createAboutModal,
         createEffectModal, createAskSaveModal } from './modals.js';
import { createLevelMaker } from './levelmaker.js';
import { LEVELS_OFF } from './effects.js';
import { createMcpTools } from './mcp.js';
import { trisMask } from './mcp-draw.js';
import { createReferences } from './references.js';
import { matchModels } from './model-match.js';
import значокПрограммы from './app-icon.png';
import { drawMaterialBall } from './matball.js';
import { t, setLang, getLang, onLangChange, applyDOM, LANGS } from './i18n.js';
import { acceptAttribute, isSupported, isSidecar, extensionOf, parseModel, exportGLTF, exportOBJ, exportGeometryGLB } from './formats.js';
import { packProject, describeProject, unpackProject, isProject, PROJECT_EXT } from './project.js';
import { version as APP_VERSION } from '../package.json';
import { createWelcome } from './welcome.js';
import { addRecent, recentId, setThumb } from './recent.js';
import { withBusy, busyNote, busyState } from './busy.js';
import { rasterPolygon, projectCover, combine, isEmpty, outline } from './selection.js';
import { initTooltips } from './tooltip.js';
import { canSaveToFolder, pickerOpen, pickFolder, writeToFolder, pickFile, writeFile, canReveal, reveal, downloadBlob, canvasBlob, safeName } from './savefiles.js';
import { showSaved, showSaveFailed, toastState } from './toast.js';
import { EXPRESSIONS, SLOTS, faceMaskOf, trisFromSelection, cropLayer, putCrop, cropIsEmpty, buildAtlas, faceDescription } from './face.js';
import { zoneNameProblem, freeZoneName, countTris, subtractTris } from './zones.js';
import { getThemePref, setThemePref, onThemeChange, themeColor } from './theme.js';

// Сбор ошибок с самого начала загрузки: в консоли браузера вперемешку лежат
// сообщения от прошлых версий модулей, и по ней не понять, живая ошибка или
// след горячей перезагрузки.
const bootErrors = [];
window.addEventListener('error', (e) => bootErrors.push(e.message));
window.addEventListener('unhandledrejection', (e) => bootErrors.push('promise: ' + e.reason));

const $ = (id) => document.getElementById(id);
const app = $('app');

/**
 * Лежит ли цель события внутри узла.
 * Node.contains() бросает исключение, если ему дать не узел, — а целью
 * события вполне может оказаться само окно. Раньше это исключение обрывало
 * обработчик мазка на полуслове.
 */
const inside = (node, target) => target instanceof Node && node.contains(target);

/* ── Состояние ─────────────────────────────────────────────────── */

const state = {
  tool: 'brush',
  // Есть изменения, которые не ушли ни в проект, ни в LevelMaker.
  unsaved: false,
  // Материал, которым красим: цвет плюс поверхность. Кисть несёт его целиком,
  // поэтому «покрасить железом» делает железной только закрашенную область.
  color: [200, 86, 60],
  roughness: 0.9,
  metalness: 0,
  opacity: 1,                 // прозрачность самого материала (стекло)
  color2: [120, 50, 34],      // второй цвет узора
  pattern: { id: 'none', scale: 8, contrast: 1 },
  texture: null,              // своя картинка для покраски: {data, w, h, name}
  matName: () => t('mat.paint'),
  // Фигуры и текст: чем печатаем и какой толщины.
  shape: { outline: false, thickness: 4, text: t('shape.textDefault'), font: 96, family: 'system' },
  pivot: 'local',             // вокруг чего вращаем вид
  sizePct: 4,        // диаметр кисти в % от габарита модели
  // Кисть одним объектом: её же получают ядро покраски и окно кистей.
  brush: { hardness: 0.7, flow: 1, grain: 0, shape: 'round', spacing: 0.25, scatter: 0 },
  frontOnly: true,
  fillAngle: 40,
  // Вращение шагами: включено ли и по сколько градусов.
  orbitSnap: false,
  orbitStep: 30,
  selMode: 'new',    // как лассо складывается с выделенным: new | add | sub | and
  activeLayer: 0,
  // Варианты покраски — общие для всех мешей модели: [{id, name, auto}].
  // Пусто — вариантов нет, все слои собираются вместе, как раньше.
  variants: [],
  activeVariant: null,
  nextVariant: 1,
  texSize: 1024,
  // Размер, выбранный человеком. texSize — у текущей модели: его может
  // поднять или урезать программа, а следующая модель считается отсюда.
  texSizeBase: 1024,
  showWire: true,
  viewMode: 'material',   // показ модели: material | clay | wire | normals
  unlit: false,            // «Без света»: цвета ровно как в текстуре
  facets: true,            // «Грани»: плоские грани, как в low-poly
  light: { power: 1, angle: 0 },
  grid: true,
  uvOpen: false,
  painted: false,
};

/*
 * Несохранённое — с автором: правки человека и правки ИИ (MCP) помнятся
 * порознь. Свои ИИ вправе выбросить, человека — никогда (`mcp-project.js`).
 *
 * `state.unsaved = true` записывается на того, кто правит сейчас: обычно это
 * человек, внутри `отИИ()` — ИИ. `false` — сохранено всё.
 */
const несохранено = { owner: false, ai: false };
let автор = 'owner';
let правка = 0;             // растёт с каждой правкой: заметить те, что пришли, пока шла запись
Object.defineProperty(state, 'unsaved', {
  enumerable: true,
  get: () => несохранено.owner || несохранено.ai,
  set: (v) => {
    if (v) { несохранено[автор] = true; правка += 1; } else { несохранено.owner = несохранено.ai = false; }
  },
});
/** Правка от имени ИИ. Только синхронная: между кадрами красит человек. */
function отИИ(дело) {
  const было = автор;
  автор = 'ai';
  try { return дело(); } finally { автор = было; }
}

const viewport = new Viewport($('viewport'));
const history = new History(40);
history.author = () => автор;
// Человек поработал на слое ИИ — слой больше не только его.
history.onPush = (e) => {
  if (автор !== 'owner') return;
  for (const x of e.group || [e]) {
    if (x.layer?.by) x.layer.touched = true;
    const строка = x.face && state.face?.list.find((s) => s.slot === x.face.slot && s.id === x.face.expr);
    if (строка?.by) строка.touched = true;
  }
};

/** meshUUID -> PaintTarget. У каждого меша своя текстура: развёртки совпадают. */
const targets = new Map();
let activeMesh = null;
let modelName = '—';
let lastReport = null;   // последний отчёт о загрузке: нужен, чтобы пересобрать статистику при смене языка

const uvEditor = new UVEditor($('uv-body'), {
  currentTool: () => state.tool,
  brushRadiusScreen: () => uvBrushRadiusTexels() * uvEditor.view.scale / (activeTarget()?.size || 1024),
  onBegin: uvBegin,
  onMove: uvMove,
  onEnd: uvEnd,
  onFill: uvFill,
  onPick: uvPick,
  onShape: uvShape,
  onDecal: (phase, e, p) => decalPointer('uv', phase, e, p),
  afterDraw: () => drawDecal(),
  lassoMode,
  onLasso: (pts, mode) => {
    const target = activeTarget();
    if (!target) return;
    const S = target.size;
    const fresh = new Map([[target, rasterPolygon(pts.map((p) => ({ x: p.tx, y: p.ty })), S, S)]]);
    applySelection(fresh, mode);
  },
  onLassoClick: (mode) => { if (mode === 'new') clearSelection(); },
});

/* ── Настройки интерфейса переживают перезагрузку ──────────────── */

const PREFS = 'paint-tool.ui';
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREFS) || '{}'); } catch { return {}; }
}
function savePrefs(patch) {
  try { localStorage.setItem(PREFS, JSON.stringify({ ...loadPrefs(), ...patch })); } catch { /* приватный режим */ }
}

/* ── Масштаб интерфейса ────────────────────────────────────────── */

/** Пределы ползунка: мельче 80% текст не читается, крупнее 200% панели
    съедают вьюпорт даже на большом экране. */
const UI_MIN = 0.8, UI_MAX = 2;

function uiScale() {
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--ui'));
  return v > 0 ? v : 1;
}

/** Применить масштаб. Панели меняют ширину — холсты подстраиваются сами
    через ResizeObserver, покраска не теряется. */
function setUiScale(v, save = true) {
  const k = Math.min(UI_MAX, Math.max(UI_MIN, Math.round(v * 20) / 20));
  document.documentElement.style.setProperty('--ui', String(k));
  if (save) {
    savePrefs({ uiScale: k });
    // Превью развёртки рисуется под плотность — перерисовать по новой.
    requestAnimationFrame(() => refreshUV());
  }
  return k;
}
// Сразу, до первой отрисовки: иначе программа мелькнула бы мелкой.
setUiScale(loadPrefs().uiScale || 1, false);

/* ── Слои: структура общая для всех мешей модели ───────────────── */

function eachTarget(fn) { targets.forEach(fn); }
function activeTarget() { return activeMesh ? targets.get(activeMesh) : null; }
function refLayers() { const t = activeTarget(); return t ? t.layers : null; }

/**
 * Сколько текселей достаётся медианному треугольнику меша при стороне S.
 * Медиана, а не среднее: у персонажа крупные грани тянут среднее вверх, а
 * лесенка видна как раз на мелких (замер: среднее 91, медиана 20 при 1024).
 */
function медианаТекселей(cache, S) {
  const { uv, idx, triCount } = cache;
  if (!triCount) return Infinity;
  const площади = new Float32Array(triCount);
  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    площади[t] = Math.abs((uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1])
      - (uv[c * 2] - uv[a * 2]) * (uv[b * 2 + 1] - uv[a * 2 + 1])) / 2;
  }
  площади.sort();
  return площади[triCount >> 1] * S * S;
}

/** Меньше стольких текселей на медианный треугольник — край заливки идёт лесенкой. */
const МАЛО_ТЕКСЕЛЕЙ = 64;

/** @param {number} [размерПроекта] размер карт из проекта: слои лежат в нём байт в байт, правила ниже не при чём */
function buildTargets(paintables, имя = null, размерПроекта = 0) {
  targets.forEach((t) => t.dispose());
  targets.clear();

  // Много мешей на крупной текстуре съедят память: 2048² × RGBA = 16 МБ на
  // слой на меш. Для уровня с десятком объектов сбрасываем размер сами.
  let size = state.texSizeManualFor === имя ? state.texSize : state.texSizeBase;
  let downgraded = false;
  let upgraded = false;
  if (размерПроекта) size = размерПроекта;
  else if (paintables.length > 8 && size > 512) { size = 512; downgraded = true; }
  // Плотная модель на мелкой текстуре: треугольнику достаётся пятно в
  // несколько пикселей, и край любой заливки вблизи идёт лесенкой (у
  // персонажа в 6953 трис — 20 текселей на медианный треугольник при 1024).
  // Берём 2048 сами — если человек не выбрал размер для этой модели руками.
  else if (size < 2048 && paintables.length && state.texSizeManualFor !== имя
    && paintables.some(({ cache }) => медианаТекселей(cache, size) < МАЛО_ТЕКСЕЛЕЙ)) {
    size = 2048;
    upgraded = true;
  }

  for (const { mesh } of paintables) {
    const t = new PaintTarget(size);
    targets.set(mesh, t);
    viewport.applyPaintMaterial(mesh, t);
  }

  state.activeLayer = 0;
  однаРазвёртка();
  остановитьРазговор();
  state.face = null;        // лицо жило на прежних целях
  state.zones = [];         // зоны — на прежних мешах
  state.zoneCurrent = null;
  state.faceEye = false;
  activeMesh = paintables.length ? paintables[0].mesh : null;
  // Выделение жило у прежних целей и ушло вместе с ними.
  uvEditor.setSelectionOutline(null);
  history.clear();
  state.painted = state.unsaved = false;
  return { size, downgraded, upgraded };
}

/**
 * Выпечь цвета материалов из файла в первый слой.
 *
 * Модель из интернета приходит раскрашенной материалами, а не текстурой:
 * в .mtl лежат плоские Kd. Показать их нечем — мы кладём на меш свою
 * текстуру, — поэтому цвета переносятся в покраску. Заодно они становятся
 * правимыми: это ровно то, ради чего инструмент и нужен.
 *
 * В журнал не пишем: это не действие человека, а состояние, с которого он
 * начинает. `buildTargets` историю уже очистил.
 *
 * @returns {number} сколько цветов перенесено
 */
function bakeSourceColors(paintables) {
  let перенесено = 0;
  for (const { mesh, cache } of paintables) {
    const groups = mesh.userData.sourceGroups;
    const target = targets.get(mesh);
    if (!groups?.length || !target) continue;
    target.activeIndex = 0;
    for (const g of groups) {
      const набор = new Set();
      for (let t = g.from; t < g.to; t++) набор.add(t);
      if (!набор.size) continue;
      const s = new Stroke(target, cache, {
        channel: 'rgba', mode: 'paint', color: g.rgb, color2: g.rgb,
        opacity: 1, alpha: 1, roughness: 0.9, metalness: 0, pattern: { id: 'none' },
      });
      s.fillTriangles(набор);
      s.flush();
      s.end(toolLabel());
      перенесено += 1;
    }
    // Промежутки между островами получают цвет ближайшего острова. Иначе
    // видеокарта подмешивает в края швов некрашеную подложку, и вдоль них
    // ползёт серая кайма; в редакторе развёртки та же пустота читается
    // серым прямоугольником вокруг кисти.
    if (groups.length) {
      bleedLayer(target.layers[0], target.size);
      target.compositeRect(null);
      target.updateTransparency?.();
    }
  }
  return перенесено;
}

/**
 * Перенести готовые карты из файла в первый слой: модель, сохранённая с
 * покраской, открывается с ней же, и её можно красить дальше.
 *
 * Карта кладётся по текселям целиком — это та же развёртка, что у файла.
 *   цвет        → цвет слоя, альфа карты → прозрачность материала (так её
 *                 и пишет наша выгрузка);
 *   карта ORM   → шероховатость из зелёного канала, металл из синего.
 *
 * Ориентация: наш холст покраски лежит строками сверху вниз, как текстура с
 * flipY. Картинки glTF приходят без flipY — их переворачиваем.
 *
 * @returns {number} на скольких мешах карта легла
 */
function bakeSourceMaps(paintables) {
  let легло = 0;
  for (const { mesh } of paintables) {
    const карты = mesh.userData.sourceMaps;
    const target = targets.get(mesh);
    if (!карты?.color || !target) continue;
    if (!картаВСлой(target.layers[0], карты, target.size)) continue;
    target.compositeRect(null);
    target.updateTransparency?.();
    легло += 1;
  }
  if (легло) viewport.syncTransparency();
  return легло;
}

/** Карты из файла — в слой целиком. @returns {boolean} легла ли карта цвета */
function картаВСлой(L, карты, S) {
  const цвет = пикселиКарты(карты.color, S);
  if (!цвет) return false;
  for (let p = 0; p < S * S; p++) {
    const o = p * 4;
    L.rgba[o] = цвет[o]; L.rgba[o + 1] = цвет[o + 1]; L.rgba[o + 2] = цвет[o + 2];
    L.rgba[o + 3] = 255;
    L.opac[p] = цвет[o + 3];
  }
  const орм = карты.orm && пикселиКарты(карты.orm, S);
  if (орм) {
    for (let p = 0; p < S * S; p++) { L.rough[p] = орм[p * 4 + 1]; L.metal[p] = орм[p * 4 + 2]; }
  }
  return true;
}

/**
 * Варианты покраски из GLB (`KHR_materials_variants`) — обратно вариантами:
 * карта каждого ложится единственным слоем своего варианта. Общих слоёв в
 * файле нет — там уже сведённые картинки, — поэтому вариант приходит целиком.
 *
 * @returns {number} сколько вариантов вернулось
 */
function bakeSourceVariants(paintables, имена) {
  if (!имена || имена.length < 2) return 0;
  const сКартами = paintables.filter(({ mesh }) => mesh.userData.sourceVariantMaps && targets.get(mesh));
  if (!сКартами.length) return 0;
  state.variants = имена.map((name, i) => ({ id: i + 1, name, auto: null }));
  state.nextVariant = имена.length + 1;
  state.mapThumbs = new Map();
  // Включён тот, что был включён при сохранении: его материал — по умолчанию.
  const поУмолчанию = Math.max(0, сКартами[0].mesh.userData.defaultVariant ?? 0);
  for (const { mesh } of сКартами) {
    const target = targets.get(mesh);
    const S = target.size;
    target.layers = имена.map((_, i) => {
      const L = new Layer(S, null, i + 1);
      L.variant = i + 1;
      const карты = mesh.userData.sourceVariantMaps[i];
      if (карты?.color) картаВСлой(L, карты, S);
      return L;
    });
  }
  // Меши без вариантов: у всех целей слоёв поровну (номер слоя общий на
  // модель) — прежний слой остаётся первой развёртке, остальным — пустые.
  for (const [mesh, target] of targets) {
    if (сКартами.some((p) => p.mesh === mesh)) continue;
    const первый = target.layers[0];
    target.layers = имена.map((_, i) => {
      const L = i === 0 && первый ? первый : new Layer(target.size, null, 1);
      L.variant = i + 1;
      return L;
    });
  }
  state.mapsOpen = new Set([поУмолчанию + 1]);
  включитьВариант(поУмолчанию + 1, { тихо: true });
  return имена.length;
}

/** Картинку текстуры — в пиксели S×S, в ориентации холста покраски. */
function пикселиКарты(карта, S) {
  try {
    const c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    if (!карта.flipY) { g.translate(0, S); g.scale(1, -1); }
    g.drawImage(карта.image, 0, 0, S, S);
    return g.getImageData(0, 0, S, S).data;
  } catch (err) {
    console.warn('[3DPainter] карта из файла не прочиталась:', err);
    return null;
  }
}

/** @param {string} [name] своё имя; без него — номером. Кнопка передаёт событие — его не берём. */
function addLayer(name) {
  const имя = typeof name === 'string' && name.trim() ? name.trim() : null;
  // Новый слой — в показанную развёртку, над её активным слоем; если активен
  // слой лица — над верхним слоем развёртки (слои лица всегда сверху).
  const L = refLayers() || [];
  let над = state.activeLayer;
  if (!L[над] || L[над].slot || L[над].variant !== state.activeVariant) {
    над = -1;
    L.forEach((x, k) => { if (!x.slot && x.variant === state.activeVariant) над = k; });
  }
  eachTarget((t) => { t.activeIndex = над; t.addLayer(имя, state.activeVariant); });
  state.activeLayer = над + 1;
  eachTarget((t) => { t.activeIndex = state.activeLayer; });
  if (автор === 'ai') eachTarget((t) => { t.activeLayer.by = 'ai'; });
  state.unsaved = true;
  syncLayers();
}

/** @param {number} [i] номер слоя; без него — активный. Кнопка передаёт событие — его не берём. */
function removeLayer(i) {
  const k = typeof i === 'number' ? i : state.activeLayer;
  const L = refLayers();
  const cur = L?.[k];
  if (!cur) return;
  // Слои лица уходят только вместе с лицом — «Убрать лицо».
  if (cur.slot) { setStatusHint(t('face.layerLocked')); return; }
  // Последний слой развёртки не удаляется: развёртка без слоёв — пустое место.
  if (L.filter((x) => !x.slot && x.variant === cur.variant).length <= 1) { setStatusHint(t('layers.lastInMap')); return; }

  // Записи журнала держат ссылку на сам слой: после удаления они вели бы
  // правку в никуда. Чистим их, чтобы история не врала.
  const doomed = new Set();
  eachTarget((t) => doomed.add(t.layers[k]));
  history.prune((e) => !(e.group || [e]).some((x) => doomed.has(x.layer)));

  eachTarget((t) => t.removeLayer(k));
  if (k <= state.activeLayer) state.activeLayer = Math.max(0, state.activeLayer - 1);
  state.unsaved = true;
  eachTarget((t) => { t.activeIndex = state.activeLayer; });
  поправитьАктивныйСлой();
  viewport.syncTransparency();
  syncLayers();
  refreshUV();
}

/** Показать или спрятать слой — у всех мешей сразу. */
function показатьСлой(i, vis) {
  eachTarget((t) => { t.layers[i].visible = vis; t.compositeRect(null); });
  state.unsaved = true;
  viewport.syncTransparency();
  syncLayers(); refreshUV();
}

function назватьСлой(i, name) {
  eachTarget((t) => {
    const L = t.layers[i];
    L.name = name; L.auto = null;
    if (автор === 'owner' && L.by) L.touched = true;
  });
  state.unsaved = true;
  syncLayers();
}

function setActiveLayer(i) {
  state.activeLayer = i;
  eachTarget((t) => { t.activeIndex = i; });
  syncLayers();
}

/* ── Развёртки: карты со своими слоями ─────────────────────────── */

/*
 * Развёртка — карта покраски со своими слоями на той же UV: разные лица
 * Kian, разные сундуки. Слой принадлежит ровно одной развёртке (`L.variant`
 * — её номер), показана всегда одна — её слои и собираются. Слои лица
 * (`L.slot`) лежат поверх любой развёртки, ими управляет раздел «Лицо».
 * Развёрток две и больше — в GLB каждая уходит своим материалом
 * (`KHR_materials_variants`), в Blender они переключаются в панели glTF Variants.
 */

function имяВарианта(v) { return v.auto ? t('variants.name', v.auto) : v.name; }
function слойВВарианте(L) { return L.variant == null || L.variant === state.activeVariant; }

/** Развёртка по умолчанию: одна, все обычные слои — её. */
function однаРазвёртка() {
  state.variants = [{ id: 1, name: null, auto: 1 }];
  state.activeVariant = 1;
  state.nextVariant = 2;
  state.mapsOpen = new Set([1]);
  state.mapThumbs = new Map();
  eachTarget((tg) => { tg.variant = 1; tg.layers.forEach((L) => { if (!L.slot) L.variant = 1; }); });
}

/** Активный слой должен быть виден — иначе мазок ушёл бы в невидимое. */
function поправитьАктивныйСлой() {
  const L = refLayers();
  if (!L || (L[state.activeLayer] && слойВВарианте(L[state.activeLayer]))) return;
  for (let i = L.length - 1; i >= 0; i--) {
    if (!L[i].slot && слойВВарианте(L[i])) { state.activeLayer = i; eachTarget((t) => { t.activeIndex = i; }); return; }
  }
}

/** Миниатюра развёртки: показанная — живая, остальные — снимком. */
function нарисоватьМиниатюру(id, canvas) {
  const tg = activeTarget();
  const S = 60;
  canvas.width = canvas.height = S;
  if (!tg) return;
  let src = state.mapThumbs.get(id);
  if (id === state.activeVariant) src = tg.canvas;
  else if (!src) {
    // Снимка нет (развёртка пришла из файла) — собираем её один раз.
    src = document.createElement('canvas');
    src.width = src.height = S;
    src.getContext('2d').drawImage(tg.renderVariant(id).color, 0, 0, S, S);
    state.mapThumbs.set(id, src);
  }
  const g = canvas.getContext('2d');
  g.imageSmoothingQuality = 'high';
  g.drawImage(src, 0, 0, S, S);
}
function снятьМиниатюру(id) {
  const tg = activeTarget();
  if (!tg || id == null) return;
  const c = document.createElement('canvas');
  c.width = c.height = 60;
  c.getContext('2d').drawImage(tg.canvas, 0, 0, 60, 60);
  state.mapThumbs.set(id, c);
}

function включитьВариант(id, { тихо = false } = {}) {
  if (state.activeVariant !== id) снятьМиниатюру(state.activeVariant);
  state.activeVariant = id;
  state.mapsOpen.add(id);
  eachTarget((t) => { t.variant = id; t.compositeRect(null); });
  // Показали развёртку — значит, будут красить её: активным становится её
  // верхний слой.
  const L = refLayers() || [];
  let свой = -1;
  for (let i = L.length - 1; i >= 0 && свой < 0; i--) if (!L[i].slot && L[i].variant === id) свой = i;
  if (свой >= 0) { state.activeLayer = свой; eachTarget((t) => { t.activeIndex = свой; }); }
  поправитьАктивныйСлой();
  if (тихо) return;
  viewport.syncTransparency();
  syncLayers(); drawUVRows(); refreshUV();
}

/** Новая развёртка: своя карта с одним пустым слоем, сразу показана. */
function addVariant() {
  if (!targets.size) return;
  const номер = Math.max(0, ...state.variants.map((v) => v.auto || 0)) + 1;
  const v = { id: state.nextVariant++, name: null, auto: номер };
  state.variants.push(v);
  // Пустой слой — под слоями лица: они всегда сверху.
  const L = refLayers();
  let куда = L.findIndex((x) => x.slot);
  if (куда < 0) куда = L.length;
  eachTarget((t) => { t.activeIndex = куда - 1; t.addLayer(null, v.id); });
  state.mapsOpen = new Set([v.id]);
  state.unsaved = true;
  включитьВариант(v.id);
  setStatusHint(t('variants.created', имяВарианта(v)));
}

function renameVariant(id) {
  const v = state.variants.find((x) => x.id === id);
  if (!v) return;
  const имя = prompt(t('variants.renamePrompt'), имяВарианта(v));
  if (!имя || !имя.trim()) return;
  v.name = имя.trim(); v.auto = null;
  state.unsaved = true;
  syncLayers();
}

/** Удалить развёртку вместе с её слоями. Последняя не удаляется. */
function removeVariant(id) {
  const v = state.variants.find((x) => x.id === id);
  if (!v || state.variants.length <= 1) return;
  const свои = refLayers().filter((L) => L.variant === id).length;
  if (!confirm(t('variants.confirmDelete', имяВарианта(v), свои))) return;

  // Записи журнала держат ссылку на слой — см. removeLayer.
  const doomed = new Set();
  eachTarget((tg) => tg.layers.forEach((L) => { if (L.variant === id) doomed.add(L); }));
  history.prune((e) => !(e.group || [e]).some((x) => doomed.has(x.layer)));
  eachTarget((tg) => { tg.layers = tg.layers.filter((L) => L.variant !== id); });
  state.variants = state.variants.filter((x) => x.id !== id);
  state.unsaved = true;
  state.mapThumbs.delete(id);
  state.mapsOpen.delete(id);
  state.activeLayer = Math.min(state.activeLayer, refLayers().length - 1);
  eachTarget((tg) => { tg.activeIndex = state.activeLayer; });
  включитьВариант(state.activeVariant === id ? state.variants[0].id : state.activeVariant);
}

$('btn-variant-add').addEventListener('click', (e) => { e.stopPropagation(); addVariant(); });

/* ── Лицо с выражениями ────────────────────────────────────────── */

/*
 * Лицо — набор граней одного меша. Над развёрткой лежат три слоя лица:
 * «Всё лицо» (глаза и рот одной картинкой), «Глаза» и «Рот». Выражение —
 * строка списка: часть лица и имя («Глаза · радость», «Всё лицо · злость»).
 * Слой лица — рабочий холст показанного выражения своей части, остальные
 * хранятся вырезками по прямоугольнику лица (`face.js`). Кисть, заливки и
 * аппликация в слоях лица красят только грани лица.
 *
 * state.face = { mesh, tris, source, materialName, rect, mouth,
 *                shown: {full, eyes, mouth} — показанное выражение или null,
 *                exprs: {full, eyes, mouth} — Map: выражение → вырезка (нарисованные),
 *                list: [{slot, id}] — строки списка, current: {slot, id} | null } | null
 */
state.face = null;
state.facePart = loadPrefs().facePart || 'eyes';

/** Имена для подсказки при вводе: встроенные и свои — свои общие для всех моделей. */
function списокВыражений() { return [...EXPRESSIONS, ...(loadPrefs().faceExprs || [])]; }
function имяВыражения(id) { return EXPRESSIONS.includes(id) ? t('expr.' + id) : id; }
/** Введённое имя → общее имя: «радость» и «joy» — одно выражение `joy`. */
function idВыражения(имя) {
  const s = имя.trim();
  const низ = s.toLowerCase();
  return EXPRESSIONS.find((id) => id === низ || t('expr.' + id).toLowerCase() === низ) || s;
}
function рабочийСлой(slot) {
  const tg = state.face && targets.get(state.face.mesh);
  return tg ? tg.layers.find((L) => L.slot === slot) : null;
}
/** Слои лица у цели: недостающие дописываются сверху в порядке SLOTS. */
function слоиЛица(tg) {
  for (const slot of SLOTS) {
    if (tg.layers.some((L) => L.slot === slot)) continue;
    const L = new Layer(tg.size, null, null);
    L.slot = slot; L.expr = null;
    // «Всё лицо» — под глазами и ртом.
    const выше = tg.layers.findIndex((x) => x.slot && SLOTS.indexOf(x.slot) > SLOTS.indexOf(slot));
    if (выше < 0) tg.layers.push(L); else tg.layers.splice(выше, 0, L);
  }
}

/**
 * Задать лицо: грани меша становятся отдельным материалом «Face».
 * Развёртка не трогается — лицо берёт её как есть.
 */
function задатьЛицо(mesh, tris, source, materialName = null) {
  const target = targets.get(mesh);
  const cache = mesh.userData.paintCache;
  if (!target || !cache) return false;
  if (state.face) убратьЛицо(true);
  const { mask, rect } = faceMaskOf(cache, target.size, tris);
  if (!rect) { setStatusHint(t('face.empty')); return false; }
  target.faceMask = mask;
  state.face = {
    mesh, tris, source, materialName, rect, mouth: true,
    shown: { full: null, eyes: null, mouth: null },
    exprs: { full: new Map(), eyes: new Map(), mouth: new Map() },
    overlays: { full: new Map(), eyes: new Map(), mouth: new Map() },
    list: [], current: null, by: автор === 'ai' ? 'ai' : null,
  };
  state.unsaved = true;
  // Слои лица — у всех мешей: номер слоя общий на модель.
  eachTarget(слоиЛица);
  // Грань — либо в лице, либо в зоне: лицо забирает свои грани из зон.
  отнятьУЗон(mesh, tris);
  setActiveMesh(mesh);
  syncLayers(); syncFace(); syncZones(); drawUVRows(); refreshUV();
  let граней = 0;
  for (let i = 0; i < tris.length; i++) граней += tris[i];
  setStatusHint(t('face.set', граней));
  return true;
}

/** Убрать лицо вместе с выражениями. Развёртки остаются как были. */
function убратьЛицо(тихо = false) {
  const f = state.face;
  if (!f) return;
  if (!тихо) {
    const нарисовано = SLOTS.reduce((n, s) => n + нарисованные(s).length, 0);
    if (нарисовано && !confirm(t('face.confirmRemove', нарисовано))) return;
  }
  остановитьРазговор();
  if (decal.face) cancelDecal();
  history.prune((e) => !(e.group || [e]).some((x) => x.layer?.slot));
  eachTarget((tg) => { tg.layers = tg.layers.filter((L) => !L.slot); tg.faceMask = null; tg.compositeRect(null); });
  state.face = null;
  state.activeLayer = Math.min(state.activeLayer, (refLayers()?.length || 1) - 1);
  eachTarget((tg) => { tg.activeIndex = state.activeLayer; });
  поправитьАктивныйСлой();
  if (state.zoneCurrent === 'face') state.zoneCurrent = null;
  state.faceEye = false;
  state.unsaved = true;
  if (тихо) return;
  панелиЛица();
}
function панелиЛица() { syncLayers(); syncFace(); syncZones(); drawUVRows(); refreshUV(); }

function выбратьСлойЛица(slot) {
  const i = (refLayers() || []).findIndex((L) => L.slot === slot);
  if (i >= 0) setActiveLayer(i);
}

/** Показанное выражение — из рабочего слоя в его вырезку. */
function зафиксировать(slot) {
  const f = state.face, L = рабочийСлой(slot);
  const id = f?.shown[slot];
  if (!L || id == null) return;
  const c = cropLayer(L, targets.get(f.mesh).size, f.rect);
  if (cropIsEmpty(c)) f.exprs[slot].delete(id);
  else f.exprs[slot].set(id, c);
}

/** Какие выражения части нарисованы — в порядке списка. */
function нарисованные(slot) {
  if (!state.face) return [];
  зафиксировать(slot);
  return state.face.list.filter((x) => x.slot === slot && state.face.exprs[slot].has(x.id)).map((x) => x.id);
}

/** Показать выражение в части (null — ничего): прежнее уходит в вырезку, новое — в слой. */
function показатьВыражение(slot, id, { тихо = false } = {}) {
  const f = state.face;
  const L = рабочийСлой(slot);
  if (!f || !L || f.shown[slot] === id) return;
  const tg = targets.get(f.mesh);
  зафиксировать(slot);
  putCrop(L, tg.size, f.rect, id == null ? null : f.exprs[slot].get(id) || null);
  f.shown[slot] = id;
  eachTarget((t2) => t2.layers.forEach((x) => { if (x.slot === slot) x.expr = id; }));
  tg.compositeRect(f.rect);
  if (тихо) return;
  syncFace(); drawUVRow(f.mesh); refreshUV();
}

/**
 * Выбрать строку списка: её выражение показывается, её слой — активный.
 * «Всё лицо» прячет отдельные глаза и рот, и наоборот: на лице одно из двух.
 */
function выбратьВыражение(slot, id, { тихо = false } = {}) {
  const f = state.face;
  if (!f) return;
  остановитьРазговор();
  if (decal.face && !(decal.face.slot === slot && decal.face.id === id)) cancelDecal();
  показатьВыражение(slot, id, { тихо: true });
  if (slot === 'full') { показатьВыражение('eyes', null, { тихо: true }); показатьВыражение('mouth', null, { тихо: true }); }
  else показатьВыражение('full', null, { тихо: true });
  f.current = { slot, id };
  выбратьСлойЛица(slot);
  if (тихо) return;
  syncFace(); drawUVRow(f.mesh); refreshUV();
}

/** Новая строка: часть — выбранная над списком, имя — введённое. */
function добавитьВыражение(slot, имя) {
  const f = state.face;
  if (!f || !имя || !имя.trim()) return false;
  const id = idВыражения(имя);
  if (!EXPRESSIONS.includes(id) && !(loadPrefs().faceExprs || []).includes(id)) {
    savePrefs({ faceExprs: [...(loadPrefs().faceExprs || []), id] });
  }
  if (!f.list.some((x) => x.slot === slot && x.id === id)) { f.list.push({ slot, id, ...(автор === 'ai' ? { by: 'ai' } : {}) }); state.unsaved = true; }
  выбратьВыражение(slot, id);
  setStatusHint(t('face.exprAdded', `${t('face.' + slot)} · ${имяВыражения(id)}`));
  return true;
}

/** Удалить строку вместе с нарисованным. `тихо` — без вопроса: ИИ своё удаляет сам. */
function удалитьВыражение(slot, id, { тихо = false } = {}) {
  const f = state.face;
  if (!f) return;
  if (!тихо && нарисованные(slot).includes(id) && !confirm(t('face.confirmDeleteExpr', `${t('face.' + slot)} · ${имяВыражения(id)}`))) return;
  if (decal.face) cancelDecal();
  if (f.shown[slot] === id) показатьВыражение(slot, null, { тихо: true });
  f.exprs[slot].delete(id);
  f.overlays[slot].delete(id);
  f.list = f.list.filter((x) => !(x.slot === slot && x.id === id));
  state.unsaved = true;
  history.prune((e) => !(e.group || [e]).some((x) => x.face?.slot === slot && x.face?.expr === id));
  if (f.current?.slot === slot && f.current?.id === id) {
    f.current = null;
    поправитьАктивныйСлой();
    const L = refLayers() || [];
    if (L[state.activeLayer]?.slot) { for (let i = L.length - 1; i >= 0; i--) if (!L[i].slot && слойВВарианте(L[i])) { setActiveLayer(i); break; } }
  }
  syncLayers(); syncFace(); drawUVRow(f.mesh); refreshUV();
}

/** Слой «Рот» выключается — у зверя без рта; в выгрузку он тогда не идёт. */
function включитьРот(on) {
  if (!state.face) return;
  state.face.mouth = on;
  state.unsaved = true;
  eachTarget((tg) => { tg.layers.forEach((L) => { if (L.slot === 'mouth') L.visible = on; }); tg.compositeRect(null); });
  syncFace(); drawUVRows(); refreshUV();
}

/** Что показано сейчас — чтобы просмотр вернул лицо как было. */
function снимокЛица() { return { ...state.face.shown }; }
function вернутьЛицо(с) { for (const slot of SLOTS) показатьВыражение(slot, с[slot], { тихо: true }); syncFace(); drawUVRow(state.face.mesh); refreshUV(); }

/** Моргнуть: на миг показать «моргание» в глазах (целое лицо на это время прячется). */
function моргнуть() {
  const f = state.face;
  if (!f) return;
  if (!нарисованные('eyes').includes('blink')) { setStatusHint(t('face.noBlink')); return; }
  if (f.shown.eyes === 'blink') return;
  const было = снимокЛица();
  показатьВыражение('full', null, { тихо: true });
  показатьВыражение('eyes', 'blink');
  setTimeout(() => { if (state.face === f) вернутьЛицо(было); }, 160);
}

/** Говорить: рот перебирает нарисованные выражения, пока не нажать снова. */
state.talk = null;
function говорить() {
  const f = state.face;
  if (!f) return;
  if (state.talk) { остановитьРазговор(); return; }
  const рты = нарисованные('mouth');
  if (рты.length < 2 || !f.mouth) { setStatusHint(t('face.noTalk')); return; }
  const было = снимокЛица();
  // Глаза на время разговора — те, что были, или первые нарисованные.
  if (f.shown.full != null && f.shown.eyes == null) показатьВыражение('eyes', нарисованные('eyes')[0] ?? null, { тихо: true });
  показатьВыражение('full', null, { тихо: true });
  let k = 0;
  показатьВыражение('mouth', рты[0]);
  state.talk = { было, id: setInterval(() => { k = (k + 1) % рты.length; показатьВыражение('mouth', рты[k]); }, 130) };
  syncFace();
}
function остановитьРазговор() {
  if (!state.talk) return;
  clearInterval(state.talk.id);
  const было = state.talk.было;
  state.talk = null;
  if (state.face) вернутьЛицо(было);
}

/** Лицо из выделения (лассо на модели или в развёртке): меш с наибольшим числом граней. */
function лицоИзВыделения() {
  let лучшее = null;
  for (const { mesh, cache } of viewport.paintables) {
    const tg = targets.get(mesh);
    if (!tg?.selection) continue;
    const r = trisFromSelection(cache, tg.size, tg.selection);
    if (r.count && (!лучшее || r.count > лучшее.count)) лучшее = { mesh, ...r };
  }
  if (!лучшее) { setStatusHint(t('face.noSelection')); return false; }
  const ok = задатьЛицо(лучшее.mesh, лучшее.tris, 'select');
  if (ok) clearSelection();
  return ok;
}

/**
 * Материалы модели, из которых можно взять лицо: меш целиком (GLB из Blender
 * приходит мешем на материал) или группа граней внутри меша (OBJ с .mtl).
 */
function материалыМодели() {
  const out = [];
  for (const { mesh, cache } of viewport.paintables) {
    const имя = mesh.userData.sourceMaterialName;
    if (имя) out.push({ name: имя, mesh, tris: new Uint8Array(cache.triCount).fill(1), whole: true });
    for (const g of mesh.userData.sourceGroups || []) {
      if (!g.name || g.name === имя) continue;
      const tris = new Uint8Array(cache.triCount);
      for (let t2 = g.from; t2 < g.to; t2++) tris[t2] = 1;
      out.push({ name: g.name, mesh, tris, whole: false });
    }
  }
  return out;
}
function лицоПоМатериалу(имя) {
  const м = материалыМодели().find((x) => x.name.toLowerCase() === String(имя).toLowerCase());
  if (!м) { setStatusHint(t('face.noMaterial', имя)); return false; }
  return задатьЛицо(м.mesh, м.tris, 'material', м.name);
}

/** Лицо целиком в одном меше (взято по материалу и весь меш) — тогда грани не делятся. */
function лицоЦелымМешем() {
  const f = state.face;
  if (!f) return false;
  for (let i = 0; i < f.tris.length; i++) if (!f.tris[i]) return false;
  return true;
}

/** Миниатюра выражения: его вырезка на шахматке. */
function миниатюраВыражения(canvas, slot, id) {
  const f = state.face;
  const S = 40;
  canvas.width = canvas.height = S;
  const g = canvas.getContext('2d');
  for (let y = 0; y < S; y += 8) for (let x = 0; x < S; x += 8) {
    g.fillStyle = ((x + y) / 8) % 2 ? themeColor('--thumb-1', '#3a424c') : themeColor('--thumb-2', '#2c333b');
    g.fillRect(x, y, 8, 8);
  }
  const c = f.exprs[slot].get(id);
  if (!c) return;
  const w = f.rect.x1 - f.rect.x0 + 1, h = f.rect.y1 - f.rect.y0 + 1;
  const tmp = document.createElement('canvas');
  tmp.width = w; tmp.height = h;
  tmp.getContext('2d').putImageData(new ImageData(c.rgba.slice(), w, h), 0, 0);
  const k = Math.min(S / w, S / h);
  g.imageSmoothingQuality = 'high';
  g.drawImage(tmp, (S - w * k) / 2, (S - h * k) / 2, w * k, h * k);
}

const ЗНАЧОК = {
  плюс: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  ручки: '<svg viewBox="0 0 24 24"><rect x="6" y="6" width="12" height="12"/><rect x="3.5" y="3.5" width="4" height="4" class="f"/><rect x="16.5" y="3.5" width="4" height="4" class="f"/><rect x="16.5" y="16.5" width="4" height="4" class="f"/><rect x="3.5" y="16.5" width="4" height="4" class="f"/></svg>',
  заменить: '<svg viewBox="0 0 24 24"><path d="M4 9a8 8 0 0 1 14-3l2 2"/><path d="M20 4v4h-4"/><path d="M20 15a8 8 0 0 1-14 3l-2-2"/><path d="M4 20v-4h4"/></svg>',
  стереть: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
};

/**
 * Поле для имени нового выражения со своим списком подсказок (системный
 * datalist выбивается из оформления). Стрелки — по списку, Enter — добавить
 * выбранное или введённое, Esc — передумать.
 */
let вводВыражения = false;
function полеВыражения() {
  const строка = элемент('div', 'expr-row editing');
  const поле = элемент('input', 'expr-input');
  поле.type = 'text';
  поле.placeholder = t('face.newExprPrompt');
  поле.autocomplete = 'off';
  const список = элемент('div', 'expr-suggest');
  let выбор = -1;
  const варианты = () => {
    const q = поле.value.trim().toLowerCase();
    return списокВыражений().map(имяВыражения).filter((n) => !q || n.toLowerCase().includes(q));
  };
  const показать = () => {
    список.textContent = '';
    const все = варианты();
    выбор = Math.min(выбор, все.length - 1);
    все.forEach((n, k) => {
      const п = элемент('div', 'expr-suggest-item' + (k === выбор ? ' on' : ''), n);
      // mousedown, а не click: иначе поле теряет фокус раньше выбора.
      п.addEventListener('mousedown', (e) => { e.preventDefault(); готово(n); });
      список.appendChild(п);
    });
    список.hidden = !все.length;
  };
  const готово = (имя) => { вводВыражения = false; добавитьВыражение(state.facePart, имя) || syncFace(); };
  поле.addEventListener('input', () => { выбор = -1; показать(); });
  поле.addEventListener('keydown', (e) => {
    e.stopPropagation();          // буквы — в поле, а не инструментам
    const все = варианты();
    if (e.key === 'ArrowDown') { e.preventDefault(); выбор = Math.min(все.length - 1, выбор + 1); показать(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); выбор = Math.max(-1, выбор - 1); показать(); }
    if (e.key === 'Enter') готово(выбор >= 0 ? все[выбор] : поле.value);
    if (e.key === 'Escape') { вводВыражения = false; syncFace(); }
  });
  поле.addEventListener('blur', () => { if (вводВыражения) { вводВыражения = false; setTimeout(syncFace); } });
  строка.append(элемент('span', 'expr-part', t('face.' + state.facePart)), поле, список);
  показать();
  setTimeout(() => поле.focus());      // кадра в свёрнутом окне может не быть
  return строка;
}
function начатьВводВыражения() {
  if (!state.face) return;
  вводВыражения = true;
  syncFace();
}

/** Панель «Лицо»: способы задать, часть, список выражений, просмотр, выгрузка. */
function syncFace() {
  const f = state.face;
  $('face-none').hidden = !!f;
  $('face-on').hidden = !f;
  const выбор = $('face-material');
  const мат = материалыМодели();
  выбор.textContent = '';
  выбор.appendChild(элемент('option', null, t('face.byMaterial')));
  выбор.options[0].value = '';
  for (const м of мат) { const o = элемент('option', null, м.name); o.value = м.name; выбор.appendChild(o); }
  выбор.disabled = !мат.length;
  if (!f) return;

  let граней = 0;
  for (let i = 0; i < f.tris.length; i++) граней += f.tris[i];
  $('face-info').textContent = t('face.info', f.mesh.name || t('model.unnamed'), граней,
    f.rect.x1 - f.rect.x0 + 1, f.rect.y1 - f.rect.y0 + 1);
  $('face-mouth').checked = f.mouth;
  document.querySelectorAll('#face-part button').forEach((b) => b.classList.toggle('on', b.dataset.part === state.facePart));

  for (const slot of SLOTS) зафиксировать(slot);
  const box = $('face-list');
  box.textContent = '';
  if (вводВыражения) box.appendChild(полеВыражения());
  // Новые сверху — как слои.
  for (const { slot, id } of [...f.list].reverse()) {
    const on = f.current?.slot === slot && f.current?.id === id;
    const строка = элемент('div', 'expr-row' + (on ? ' on' : '') + (f.shown[slot] === id ? ' shown' : '')
      + (slot === 'mouth' && !f.mouth ? ' off' : ''));
    const мини = document.createElement('canvas');
    мини.className = 'expr-thumb';
    миниатюраВыражения(мини, slot, id);
    const действия = элемент('span', 'expr-acts');
    // На выбранной строке — картинка: пустая строка «+», заполненная —
    // поправить (если клали картинку), заменить, стереть.
    if (on) {
      const кнопка = (класс, svg, подсказка, дело) => {
        const b = элемент('button', 'expr-act ' + класс);
        b.innerHTML = svg;
        b.title = t(подсказка);
        b.addEventListener('click', (e) => { e.stopPropagation(); дело(); });
        действия.appendChild(b);
      };
      const нарисовано = f.exprs[slot].has(id);
      if (!нарисовано) кнопка('add', ЗНАЧОК.плюс, 'tip.faceOverlayAdd', () => наложитьСпереди(null));
      else {
        if (f.overlays[slot].has(id)) кнопка('edit', ЗНАЧОК.ручки, 'tip.faceOverlayEdit', () => поправитьНаложение(slot, id));
        кнопка('replace', ЗНАЧОК.заменить, 'tip.faceOverlayReplace', () => наложитьСпереди(null, { replace: true }));
        кнопка('clear', ЗНАЧОК.стереть, 'tip.faceClear', () => стеретьВыражение(slot, id));
      }
    }
    const крест = элемент('span', 'expr-del', '×');
    крест.title = t('face.deleteExpr');
    крест.addEventListener('click', (e) => { e.stopPropagation(); удалитьВыражение(slot, id); });
    // Имя сверху, кнопки картинки под ним — иначе в узкой колонке имя не видно.
    const середина = элемент('div', 'expr-mid');
    середина.append(элемент('span', 'expr-name', имяВыражения(id)));
    if (действия.childElementCount) середина.append(действия);
    строка.append(мини, середина, элемент('span', 'expr-part', t('face.' + slot)), крест);
    строка.title = t('face.exprTip');
    строка.addEventListener('click', () => выбратьВыражение(slot, id));
    box.appendChild(строка);
  }
  if (!f.list.length && !вводВыражения) box.appendChild(элемент('div', 'face-hint', t('face.listEmpty')));

  $('face-talk').classList.toggle('on', !!state.talk);
}

$('face-from-sel').addEventListener('click', лицоИзВыделения);
$('face-material').addEventListener('change', (e) => { if (e.target.value) лицоПоМатериалу(e.target.value); e.target.value = ''; });
$('face-remove').addEventListener('click', () => убратьЛицо());
$('face-mouth').addEventListener('change', (e) => включитьРот(e.target.checked));
document.querySelectorAll('#face-part button').forEach((b) => b.addEventListener('click', () => {
  state.facePart = b.dataset.part;
  savePrefs({ facePart: state.facePart });
  syncFace();
}));
$('face-add-expr').addEventListener('click', начатьВводВыражения);
$('face-blink').addEventListener('click', моргнуть);
$('face-talk').addEventListener('click', говорить);
$('face-export').addEventListener('click', () => saveAs('game'));

// Отмена правки выражения: сперва показать то выражение, которое правили.
history.beforeRestore = (e) => {
  for (const x of (e.group || [e])) {
    if (x.face && state.face && x.face.expr != null && state.face.shown[x.face.slot] !== x.face.expr) {
      выбратьВыражение(x.face.slot, x.face.expr, { тихо: true });
    }
  }
};

/* ── Зоны: именованные наборы граней → материалы в выгрузке ────── */

/*
 * state.zones = [{ name, mesh, tris }] — порядок списка = порядок
 * примитивов в выгрузке. Грань — в одной зоне и не в лице (zones.js).
 * state.zoneCurrent — номер выбранной зоны, 'face' — строка лица, null.
 * Глаз строки — zone.eye (у лица — state.faceEye): подсветка граней на
 * модели и в развёртке.
 */
state.zones = [];
state.zoneCurrent = null;
state.faceEye = false;
let вводЗоны = null;            // { mode: 'new', mesh, tris } | { mode: 'rename', index }

/** Грани выделения — с того меша, где их больше (как у лица). */
function граниВыделения() {
  let лучшее = null;
  for (const { mesh, cache } of viewport.paintables) {
    const tg = targets.get(mesh);
    if (!tg?.selection) continue;
    const r = trisFromSelection(cache, tg.size, tg.selection);
    if (r.count && (!лучшее || r.count > лучшее.count)) лучшее = { mesh, ...r };
  }
  return лучшее;
}

/** Убрать грани из всех зон меша; опустевшие зоны уходят. */
function отнятьУЗон(mesh, tris, кроме = null) {
  const ушли = [];
  for (const z of state.zones) {
    if (z === кроме || z.mesh !== mesh) continue;
    subtractTris(z.tris, tris);
    if (!countTris(z.tris)) ушли.push(z);
  }
  if (!ушли.length) return [];
  const выбрана = typeof state.zoneCurrent === 'number' ? state.zones[state.zoneCurrent] : null;
  state.zones = state.zones.filter((z) => !ушли.includes(z));
  if (выбрана) state.zoneCurrent = state.zones.includes(выбрана) ? state.zones.indexOf(выбрана) : null;
  return ушли.map((z) => z.name);
}

/** Грани для зоны: из выделения, без лица. null — брать нечего (сказано словами). */
function граниДляЗоны() {
  const выбор = граниВыделения();
  if (!выбор) { setStatusHint(t('zones.noSelection')); return null; }
  let лица = 0;
  if (state.face?.mesh === выбор.mesh) лица = subtractTris(выбор.tris, state.face.tris);
  if (!countTris(выбор.tris)) { setStatusHint(t('zones.allFace')); return null; }
  return { ...выбор, лица };
}

/** Занятые имена: другие зоны и материалы модели — в файле имена не должны совпасть. */
function занятыеИмена(кроме = null) {
  return [...state.zones.filter((z) => z !== кроме).map((z) => z.name),
    ...viewport.paintables.map((p) => p.mesh.userData.sourceMaterialName)];
}

/** «+ зона из выделения»: грани берутся сейчас, имя — в строке ввода. */
function начатьЗонуИзВыделения() {
  const грани = граниДляЗоны();
  if (!грани) return false;
  вводЗоны = { mode: 'new', mesh: грани.mesh, tris: грани.tris, лица: грани.лица };
  syncZones();
  return true;
}

/** Создать зону. Для проверок и MCP — без строки ввода, сразу именем. */
function создатьЗону(имя, грани = null) {
  грани = грани || граниДляЗоны();
  if (!грани) return false;
  имя = String(имя || '').trim();
  const беда = zoneNameProblem(имя, занятыеИмена());
  if (беда) { setStatusHint(t(беда, имя)); return false; }
  const z = { name: имя, mesh: грани.mesh, tris: грани.tris, eye: false };
  const ушли = отнятьУЗон(z.mesh, z.tris);
  state.zones.push(z);
  state.zoneCurrent = state.zones.length - 1;
  state.unsaved = true;
  clearSelection();
  syncZones(); syncZoneHighlight();
  const n = countTris(z.tris);
  setStatusHint(грани.лица ? t('zones.createdNoFace', имя, n, грани.лица)
    : ушли.length ? t('zones.createdMoved', имя, n, ушли.join(', ')) : t('zones.created', имя, n));
  return true;
}

/** «Обновить из выделения»: грани выбранной зоны заменяются выделенными. */
function обновитьЗону() {
  const z = state.zones[state.zoneCurrent];
  if (!z) { setStatusHint(t('zones.pickFirst')); return false; }
  const грани = граниДляЗоны();
  if (!грани) return false;
  if (грани.mesh !== z.mesh) { setStatusHint(t('zones.otherMesh', z.name)); return false; }
  z.tris = грани.tris;
  z.by = null;                 // человек задал грани сам — зона теперь его
  const ушли = отнятьУЗон(z.mesh, z.tris, z);
  state.zoneCurrent = state.zones.indexOf(z);
  state.unsaved = true;
  clearSelection();
  syncZones(); syncZoneHighlight();
  setStatusHint(ушли.length ? t('zones.updatedMoved', z.name, countTris(z.tris), ушли.join(', '))
    : t('zones.updated', z.name, countTris(z.tris)));
  return true;
}

/** Выбрать строку: грани зоны (или лица) снова выделяются — добавить или убрать лассо. */
function выбратьЗону(k) {
  const часть = k === 'face' ? state.face : state.zones[k];
  if (!часть) return;
  state.zoneCurrent = k;
  setActiveMesh(часть.mesh);
  const tg = targets.get(часть.mesh);
  applySelection(new Map([[tg, faceMaskOf(часть.mesh.userData.paintCache, tg.size, часть.tris).mask]]), 'new');
  syncZones();
}

function удалитьЗону(k) {
  const z = state.zones[k];
  if (!z || !confirm(t('zones.confirmDelete', z.name))) return;
  state.zones.splice(k, 1);
  if (state.zoneCurrent === k) state.zoneCurrent = null;
  else if (typeof state.zoneCurrent === 'number' && state.zoneCurrent > k) state.zoneCurrent -= 1;
  state.unsaved = true;
  syncZones(); syncZoneHighlight();
}

function переименоватьЗону(k, имя) {
  const z = state.zones[k];
  if (!z) return false;
  имя = String(имя || '').trim();
  if (имя === z.name) return true;
  const беда = zoneNameProblem(имя, занятыеИмена(z));
  if (беда) { setStatusHint(t(беда, имя)); return false; }
  z.name = имя;
  z.by = null;
  state.unsaved = true;
  syncZones();
  return true;
}

function глазЗоны(k) {
  if (k === 'face') state.faceEye = !state.faceEye;
  else if (state.zones[k]) state.zones[k].eye = !state.zones[k].eye;
  syncZones(); syncZoneHighlight();
}

/** Грани с открытым глазом по мешу (Uint8Array) — для модели и развёртки. */
function подсвеченныеГрани(mesh) {
  let tris = null;
  const добавить = (x) => {
    tris = tris || new Uint8Array(x.length);
    for (let i = 0; i < x.length; i++) if (x[i]) tris[i] = 1;
  };
  if (state.faceEye && state.face?.mesh === mesh) добавить(state.face.tris);
  for (const z of state.zones) if (z.eye && z.mesh === mesh) добавить(z.tris);
  return tris;
}

/** Подсветка на модели и в развёртке — заново по глазам. */
function syncZoneHighlight() {
  for (const { mesh, cache } of viewport.paintables) {
    const tg = targets.get(mesh);
    if (!tg) continue;
    const tris = подсвеченныеГрани(mesh);
    viewport.setHighlight(mesh, tris ? faceMaskOf(cache, tg.size, tris).mask : null, tg.size);
  }
  мешПодсветкиUV = activeMesh;
  uvEditor.setHighlight(activeMesh ? подсвеченныеГрани(activeMesh) : null);
}

/** Строка ввода имени зоны: новая зона или переименование. */
function полеЗоны(исходное, готово) {
  const строка = элемент('div', 'zone-row editing');
  const поле = элемент('input', 'expr-input');
  поле.type = 'text';
  поле.value = исходное;
  поле.placeholder = t('zones.namePrompt');
  поле.autocomplete = 'off';
  поле.spellcheck = false;
  const подсказка = элемент('div', 'zone-name-hint', t('zones.nameRule'));
  const закрыть = () => { вводЗоны = null; syncZones(); };
  поле.addEventListener('keydown', (e) => {
    e.stopPropagation();          // буквы — в поле, а не инструментам
    if (e.key === 'Enter') { if (готово(поле.value)) { вводЗоны = null; syncZones(); } }
    if (e.key === 'Escape') закрыть();
  });
  поле.addEventListener('input', () => {
    const беда = поле.value && !/^[A-Za-z0-9_]*$/.test(поле.value);
    поле.classList.toggle('bad', !!беда);
  });
  поле.addEventListener('blur', () => { if (вводЗоны) setTimeout(() => { if (вводЗоны && !строка.contains(document.activeElement)) закрыть(); }); });
  строка.append(поле, подсказка);
  setTimeout(() => { поле.focus(); поле.select(); });   // кадра в свёрнутом окне может не быть
  return строка;
}

/** Панель «Зоны»: строка лица, строки зон, кнопки. */
function syncZones() {
  const box = $('zone-list');
  if (!box) return;
  box.textContent = '';
  const f = state.face;
  const строкаЧасти = (k, имя, метка, граней, eye, можноУдалить) => {
    const on = state.zoneCurrent === k;
    const строка = элемент('div', 'zone-row' + (on ? ' on' : '') + (k === 'face' ? ' face' : ''));
    const глаз = элемент('span', 'zone-eye' + (eye ? '' : ' off'));
    глаз.innerHTML = eye ? UI.EYE_ON : UI.EYE_OFF;
    глаз.title = t('tip.zoneEye');
    глаз.addEventListener('click', (e) => { e.stopPropagation(); глазЗоны(k); });
    const название = элемент('span', 'zone-name', имя);
    const сколько = элемент('span', 'zone-count', метка ? `${метка} · ${граней}` : String(граней));
    строка.append(глаз, название, сколько);
    if (можноУдалить) {
      const крест = элемент('span', 'expr-del', '×');
      крест.title = t('zones.delete');
      крест.addEventListener('click', (e) => { e.stopPropagation(); удалитьЗону(k); });
      строка.append(крест);
      название.title = t('tip.zoneRename');
      название.addEventListener('dblclick', (e) => { e.stopPropagation(); вводЗоны = { mode: 'rename', index: k }; syncZones(); });
    } else строка.append(элемент('span'));
    строка.title = t('tip.zoneRow');
    строка.addEventListener('click', () => выбратьЗону(k));
    return строка;
  };
  if (f) box.appendChild(строкаЧасти('face', 'Face', t('zones.faceTag'), countTris(f.tris), state.faceEye, false));
  state.zones.forEach((z, k) => {
    if (вводЗоны?.mode === 'rename' && вводЗоны.index === k) {
      box.appendChild(полеЗоны(z.name, (имя) => переименоватьЗону(k, имя)));
      return;
    }
    box.appendChild(строкаЧасти(k, z.name, z.mesh.name && viewport.paintables.length > 1 ? z.mesh.name : '', countTris(z.tris), z.eye, true));
  });
  if (вводЗоны?.mode === 'new') {
    const ввод = вводЗоны;
    box.appendChild(полеЗоны(freeZoneName(занятыеИмена()), (имя) => создатьЗону(имя, ввод)));
  }
  if (!f && !state.zones.length && !вводЗоны) box.appendChild(элемент('div', 'face-hint', t('zones.listEmpty')));
  $('zone-update').disabled = typeof state.zoneCurrent !== 'number';
  // Лицо и зоны — строками и в списке развёрток.
  renderUVList();
  $('zones-count').textContent = state.zones.length ? String(state.zones.length) : '';
}

$('zone-add').addEventListener('click', начатьЗонуИзВыделения);
$('zone-update').addEventListener('click', обновитьЗону);
$('zones-export').addEventListener('click', () => saveAs('game'));

/* ── Размеры кисти ─────────────────────────────────────────────── */

/** Верхний предел кисти, % габарита модели. */
const КИСТЬ_МАКС = 40;
const текселиМешей = new WeakMap();

/**
 * Сторона медианного текселя меша в мировых метрах при стороне текстуры S.
 * Медиана отношения площадей грани и её следа в развёртке — плотность, какую
 * встречает кисть на большей части модели.
 */
function текселМира(mesh, cache, S) {
  const было = текселиМешей.get(cache);
  if (было && было.S === S) return было.w;
  const { pos, uv, idx, triCount } = cache;
  const r = new Float32Array(triCount);
  let n = 0;
  for (let t = 0; t < triCount; t++) {
    const a = idx[t * 3], b = idx[t * 3 + 1], c = idx[t * 3 + 2];
    const uA = Math.abs((uv[b * 2] - uv[a * 2]) * (uv[c * 2 + 1] - uv[a * 2 + 1])
      - (uv[c * 2] - uv[a * 2]) * (uv[b * 2 + 1] - uv[a * 2 + 1]));
    if (uA < 1e-12) continue;
    const e1x = pos[b * 3] - pos[a * 3], e1y = pos[b * 3 + 1] - pos[a * 3 + 1], e1z = pos[b * 3 + 2] - pos[a * 3 + 2];
    const e2x = pos[c * 3] - pos[a * 3], e2y = pos[c * 3 + 1] - pos[a * 3 + 1], e2z = pos[c * 3 + 2] - pos[a * 3 + 2];
    const A = Math.hypot(e1y * e2z - e1z * e2y, e1z * e2x - e1x * e2z, e1x * e2y - e1y * e2x);
    r[n++] = A / uA;            // обе площади удвоены — множитель сокращается
  }
  if (!n) return 0;
  const отн = r.subarray(0, n).sort();
  const s = mesh.getWorldScale(mesh.position.clone());
  const w = Math.sqrt(отн[n >> 1]) / S * (Math.max(s.x, s.y, s.z) || 1);
  текселиМешей.set(cache, { S, w });
  return w;
}

/**
 * Нижний предел кисти, % габарита: полтора текселя самого плотного меша.
 * Кисть в тексель рвёт линию на точки — в её шар попадает не всякий центр
 * текселя. Замер на Kian (тексель 1,25 мм), доля краски в худшей точке
 * вдоль мазка с фильтрацией видеокарты: 1 тексель — 0,06 (обрывы),
 * 1,2 — 0,49 на диагонали (бусы), 1,5 — 0,62, 2 — 0,88.
 */
function минКисти() {
  const S = activeTarget()?.size;
  if (!S || !viewport.modelSize) return 0.3;
  let w = Infinity;
  for (const { mesh, cache } of viewport.paintables) {
    const x = текселМира(mesh, cache, S);
    if (x > 0 && x < w) w = x;
  }
  if (!Number.isFinite(w)) return 0.3;
  return Math.min(1, Math.max(0.01, +(1.5 * w / viewport.modelSize * 100).toPrecision(2)));
}

function brushRadiusWorld() {
  return ((viewport.modelSize || 1) * state.sizePct) / 200;
}

/** Радиус кисти в пикселях экрана — по нему выбираем шаг мазка. */
function brushRadiusScreen() {
  const cam = viewport.camera;
  const h = viewport.container.clientHeight || 1;
  if (cam.isOrthographicCamera) {
    return brushRadiusWorld() / ((cam.top - cam.bottom) / cam.zoom / h);
  }
  const dist = cam.position.distanceTo(viewport.controls.target) || 1;
  const worldPerPixel = (2 * Math.tan((cam.fov * Math.PI) / 360) * dist) / h;
  return brushRadiusWorld() / worldPerPixel;
}

/** В развёртке кисть меряется текселями: она рисует по текстуре, не по форме. */
function uvBrushRadiusTexels() {
  const t = activeTarget();
  return ((t ? t.size : 1024) * state.sizePct) / 200;
}

/* ── Мазок ─────────────────────────────────────────────────────── */

let stroke = null;
let strokeMesh = null;
let lastScreen = null;
let lastTexel = null;
let pumpId = 0;
let perfMs = 0;

function strokeOpts() {
  return {
    channel: 'rgba',
    mode: state.tool === 'eraser' ? 'erase' : 'paint',
    color: state.color,
    // 🔴 Два разных понятия, и путать их нельзя:
    //   opacity — укрывистость мазка. Сила мазка живёт в кисти («Нажим»),
    //             у материала её нет, поэтому здесь всегда 1.
    //   alpha   — прозрачность самого материала, то самое стекло. Уходит
    //             в карту прозрачности и ничего не решает про укрывистость.
    // Когда оба звались opacity, второй ключ молча затирал первый: краска
    // с «Прозрачностью 50%» ложилась вполсилы и мешалась с подложкой
    // (замер: синий по красному давал 130,65,135 вместо 40,90,230), а само
    // стекло выходило вдвое слабее заказанного — 191 вместо 128.
    opacity: 1,
    alpha: state.opacity,
    roughness: state.roughness,
    metalness: state.metalness,
    pattern: state.pattern,
    color2: state.color2,
    texture: state.texture,
  };
}

/**
 * Ключ названия действия — не готовая строка: шаг истории живёт дольше,
 * чем выбранный язык, и переводится при каждой отрисовке списка.
 */
function toolLabel() {
  return { brush: 'act.brush', eraser: 'act.eraser',
           'fill-faces': 'act.fillFaces', 'fill-island': 'act.fillIsland',
           'fill-layer': 'act.fillLayer',
           rect: 'act.rect', ellipse: 'act.ellipse', text: 'act.text',
           decal: 'act.decal' }[state.tool] || 'act.edit';
}

const SHAPE_TOOLS = new Set(['rect', 'ellipse', 'text']);

/**
 * Покраска легла, а на модели её не видно: в «Глине» и «Нормалях» модель
 * рисуется своим материалом, без карты. Владелец красил в «Глине», видел
 * краску в развёртке и белую модель — и решил, что покраска не применяется.
 * Подсказка — после правки, не запрет: форму в «Глине» смотрят нарочно.
 */
function warnHiddenPaint() {
  const m = state.viewMode;
  if (m !== 'clay' && m !== 'normals') return;
  setStatusHint(t('status.hiddenPaint', t('vm.' + m), t('vm.material')));
}

/**
 * Перенос накопленного в текстуру — раз в кадр.
 *
 * За один взмах мыши отпечатков ставятся десятки, и каждая сборка тянет
 * перезаливку текстуры на видеокарту. Именно на этом инструмент тормозил.
 */
let pumpFrame = 0;
function pump() {
  if (!stroke) { pumpId = 0; return; }
  const t0 = performance.now();
  const changed = stroke.flush();
  if (changed) {
    perfMs = perfMs * 0.8 + (performance.now() - t0) * 0.2;
    if (state.uvOpen) uvEditor.drawTexelRect(stroke.lastApplied);
    // Превью — целая текстура в маленький квадрат; каждый кадр ни к чему.
    if ((pumpFrame++ % 6) === 0) {
      drawUVRow(activeMesh);
    }
    syncPerf();
  }
  pumpId = requestAnimationFrame(pump);
}
function startPump() { if (!pumpId) pumpId = requestAnimationFrame(pump); }

function beginStroke(target, cache, mesh, shift) {
  target.activeIndex = state.activeLayer;
  stroke = new Stroke(target, cache, strokeOpts());
  strokeMesh = mesh;
  lastScreen = null;
  lastTexel = null;
  startPump();
}

function endStroke() {
  if (!stroke) return;
  const entry = stroke.end(toolLabel());
  if (entry) history.push(entry);
  if (entry) warnHiddenPaint();
  stroke = null; strokeMesh = null; lastScreen = null; lastTexel = null;
  if (pumpId) { cancelAnimationFrame(pumpId); pumpId = 0; }
  viewport.syncTransparency();
  refreshUV();
}

/* Мазок во вьюпорте ------------------------------------------------ */

function dabAtScreen(x, y) {
  // Разброс сдвигает каждый отпечаток — так кисть перестаёт быть лентой.
  const sc = state.brush.scatter || 0;
  if (sc) {
    const r = brushRadiusScreen() * sc;
    x += (Math.random() * 2 - 1) * r;
    y += (Math.random() * 2 - 1) * r;
  }
  const hit = viewport.pick(x, y);
  if (!hit || hit.mesh !== strokeMesh) return;
  stroke.dab(hit.local, brushRadiusWorld() / hit.scale, hit.viewDir,
             state.brush, state.frontOnly, hit.basis);
  state.painted = state.unsaved = true;
}

/**
 * Продолжение мазка. Промежуток между событиями мыши добиваем шагами
 * ПО ЭКРАНУ, заново бросая луч на каждом шаге.
 *
 * Интерполировать по прямой в пространстве нельзя: когда курсор перескакивает
 * с крыши на стену, прямая между двумя точками проходит сквозь объём дома, и
 * кисть мажет изнутри — по дальним стенам, где её не вели.
 */
function strokeMove(x, y) {
  if (!stroke) return;
  if (lastScreen) {
    const dx = x - lastScreen.x, dy = y - lastScreen.y;
    const dist = Math.hypot(dx, dy);
    const spacing = Math.max(1.2, brushRadiusScreen() * (state.brush.spacing ?? 0.25));
    const steps = Math.min(120, Math.max(1, Math.ceil(dist / spacing)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      dabAtScreen(lastScreen.x + dx * t, lastScreen.y + dy * t);
    }
  } else {
    dabAtScreen(x, y);
  }
  lastScreen = { x, y };
}

/* Мазок в развёртке ------------------------------------------------ */

function uvBegin(tx, ty, shift) {
  const target = activeTarget();
  if (!target || !activeMesh) return;
  beginStroke(target, activeMesh.userData.paintCache, activeMesh, shift);
  uvMove(tx, ty);
}

function uvMove(tx, ty) {
  if (!stroke) return;
  const r = uvBrushRadiusTexels();
  const sc = (state.brush.scatter || 0) * r;
  const jitter = (v) => (sc ? v + (Math.random() * 2 - 1) * sc : v);

  if (lastTexel) {
    const dx = tx - lastTexel.x, dy = ty - lastTexel.y;
    const dist = Math.hypot(dx, dy);
    const step = Math.max(1, r * (state.brush.spacing ?? 0.25));
    const steps = Math.min(200, Math.max(1, Math.ceil(dist / step)));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      stroke.dab2D(jitter(lastTexel.x + dx * t), jitter(lastTexel.y + dy * t), r, state.brush);
    }
  } else {
    stroke.dab2D(jitter(tx), jitter(ty), r, state.brush);
  }
  lastTexel = { x: tx, y: ty };
  state.painted = state.unsaved = true;
}

function uvEnd() { endStroke(); }

/**
 * Напечатать фигуру или надпись прямо по развёртке.
 *
 * На модели трафарет кладётся проекцией на экран — там иначе нельзя, грань
 * повёрнута. Здесь развёртка и есть плоскость текстуры, поэтому тот же
 * трафарет считается прямо в текселях, без проекции.
 */
function uvShape(a, b, shift) {
  const target = activeTarget();
  const cache = activeMesh?.userData.paintCache;
  if (!target || !cache) return;
  target.activeIndex = state.activeLayer;

  let ax = a.tx, ay = a.ty, bx = b.tx, by = b.ty;

  // Shift равняет стороны — квадрат и правильный круг, как и на модели.
  if (shift && state.tool !== 'text') {
    const d = Math.max(Math.abs(bx - ax), Math.abs(by - ay));
    bx = ax + Math.sign(bx - ax || 1) * d;
    by = ay + Math.sign(by - ay || 1) * d;
  }

  const st = shapeStencil(state.tool, { x: ax, y: ay }, { x: bx, y: by });
  const fn = st.fn || st;

  // Область печати: рамка с запасом на толщину контура, у надписи — её
  // собственный размер. Без запаса контур срезало бы по краю рамки.
  const пад = Math.ceil((state.shape.thickness || 1) + 2);
  const box = st.img
    ? { x0: ax - st.img.w / 2, y0: ay - st.img.h / 2, x1: ax + st.img.w / 2, y1: ay + st.img.h / 2 }
    : { x0: Math.min(ax, bx) - пад, y0: Math.min(ay, by) - пад,
        x1: Math.max(ax, bx) + пад, y1: Math.max(ay, by) + пад };

  const s = new Stroke(target, cache, strokeOpts());
  s.stampStencil2D(fn, box, state.brush);

  const entry = s.end(toolLabel());
  if (entry) history.push(entry);
  if (entry) warnHiddenPaint();
  state.painted = state.unsaved = true;

  renderHistory();
  syncHistoryButtons();
  refreshUV();
}

function uvFill(tri) {
  const target = activeTarget();
  if (!target || !activeMesh) return;
  const cache = activeMesh.userData.paintCache;
  if (tri < 0 && state.tool !== 'fill-layer') { setStatusHint(t('status.missedUV')); return; }
  runFill(target, cache, tri);
}

function uvPick(tx, ty) {
  const target = activeTarget();
  if (!target) return;
  const S = target.size;
  // Пипетка берёт материал целиком: цвет и поверхность под ним.
  setMaterial({ ...target.sampleMaterialUV(tx / S, 1 - ty / S), name: () => t('mat.fromModel') });
}

/* Заливки ---------------------------------------------------------- */

function runFill(target, cache, faceIndex) {
  target.activeIndex = state.activeLayer;
  const s = new Stroke(target, cache, strokeOpts());

  if (state.tool === 'fill-layer') {
    s.fillAll();
  } else {
    const island = state.tool === 'fill-island';
    const set = floodFaces(cache, faceIndex,
      island ? 180 : state.fillAngle, island ? 'uv' : 'geom');
    s.fillTriangles(set);
    setStatusHint(t('status.filled', set.size));
  }

  const entry = s.end(toolLabel());
  if (entry) history.push(entry);
  if (entry) warnHiddenPaint();
  state.painted = state.unsaved = true;
  viewport.syncTransparency();
  refreshUV();
}

/* ── Фигуры и текст ────────────────────────────────────────────── */

/** Картинка с надписью — из неё получается трафарет для печати текста. */
/**
 * Шрифты для надписей. Только те, что есть в системе без загрузки: надпись
 * печатается в текстуру сразу, и ждать веб-шрифт посреди мазка нечем.
 * Первый — системный, дальше по характеру: гротеск, антиква, машинопись,
 * плакат.
 */
const FONTS = [
  { name: 'system', key: 'font.system', css: '-apple-system, "SF Pro Text", system-ui, sans-serif' },
  { name: 'Helvetica', css: 'Helvetica, Arial, sans-serif' },
  { name: 'Verdana', css: 'Verdana, Geneva, sans-serif' },
  { name: 'Trebuchet', css: '"Trebuchet MS", sans-serif' },
  { name: 'Georgia', css: 'Georgia, serif' },
  { name: 'Times', css: '"Times New Roman", Times, serif' },
  { name: 'Courier', css: '"Courier New", Courier, monospace' },
  { name: 'Impact', css: 'Impact, Haettenschweiler, sans-serif' },
];

/** @param {string} [краска] цвет букв: трафарету хватает белого, картинке нужен свой */
function textCanvas(text, fontPx, семья, краска = '#fff') {
  const pad = Math.ceil(fontPx * 0.25);
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d', { willReadFrequently: true });
  const семейство = (FONTS.find((f) => f.name === семья) || FONTS[0]).css;
  const font = `700 ${fontPx}px ${семейство}`;

  ctx.font = font;
  const m = ctx.measureText(text);
  c.width = Math.max(1, Math.ceil(m.width) + pad * 2);
  c.height = Math.ceil(fontPx * 1.35) + pad * 2;

  const x = c.getContext('2d', { willReadFrequently: true });
  x.font = font;
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillStyle = краска;
  x.fillText(text, c.width / 2, c.height / 2);

  return c;
}

function renderText(text, fontPx) {
  const c = textCanvas(text, fontPx, state.shape.family);
  return { data: c.getContext('2d').getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
}

/**
 * Трафарет выбранной фигуры в координатах экрана (или текселей — считается
 * одинаково, меняется только система координат).
 */
function shapeStencil(kind, a, b) {
  const { outline, thickness, text, font } = state.shape;
  if (kind === 'rect') return rectStencil(a.x, a.y, b.x, b.y, outline, thickness);
  if (kind === 'ellipse') return ellipseStencil(a.x, a.y, b.x, b.y, outline, thickness);

  // Текст: тянем — задаём кегль высотой протяжки, щёлкаем — берём из панели.
  const h = Math.abs(b.y - a.y);
  const px = Math.max(8, h > 6 ? h : font);
  const img = renderText(text || t('shape.textDefault'), px);
  return { fn: imageStencil(img.data, img.w, img.h, a.x - img.w / 2, a.y - img.h / 2), img };
}

/**
 * Матрица «локальные координаты меша → экран» и направление взгляда в осях
 * меша — по нему отбрасываются отвёрнутые грани.
 */
function projectionFor(mesh, cam = viewport.camera) {
  cam.updateMatrixWorld();
  mesh.updateMatrixWorld();
  const mvp = new THREE.Matrix4()
    .multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
    .multiply(mesh.matrixWorld);
  const inv = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
  const viewDir = new THREE.Vector3(0, 0, -1)
    .applyQuaternion(cam.quaternion).applyMatrix3(inv).normalize();
  return { mvp, viewDir };
}

/** Напечатать фигуру по поверхности — через проекцию на экран. */
function applyShape3D(mesh, a, b) {
  const target = targets.get(mesh);
  const cache = mesh.userData.paintCache;
  if (!target || !cache) return;
  target.activeIndex = state.activeLayer;

  const canvas = viewport.renderer.domElement;
  const { mvp, viewDir } = projectionFor(mesh);

  const st = shapeStencil(state.tool, a, b);
  const fn = st.fn || st;

  // Рамка на экране — с запасом на контур; у надписи — её картинка.
  const пад = Math.ceil((state.shape.thickness || 1) + 2);
  const clip = st.img
    ? { x0: a.x - st.img.w / 2, y0: a.y - st.img.h / 2, x1: a.x + st.img.w / 2, y1: a.y + st.img.h / 2 }
    : { x0: Math.min(a.x, b.x) - пад, y0: Math.min(a.y, b.y) - пад,
        x1: Math.max(a.x, b.x) + пад, y1: Math.max(a.y, b.y) + пад };
  const dep = viewport.depthSnapshot();

  const s = new Stroke(target, cache, strokeOpts());
  s.stampProjected(mvp.elements, canvas.clientWidth, canvas.clientHeight,
                   fn, viewDir, state.brush, state.frontOnly,
                   { clip, depth: dep && { ...dep, mv: dep.mvFor(mesh) } });

  const entry = s.end(toolLabel());
  if (entry) history.push(entry);
  if (entry) warnHiddenPaint();
  else setStatusHint(t('status.shapeMissed'));
  state.painted = state.unsaved = true;
  viewport.syncTransparency();
  refreshUV();
}

/* Предпросмотр рамки поверх вьюпорта */
const preview = $('shape-preview');
function showPreview(kind, a, b) {
  const r = el.getBoundingClientRect();
  preview.className = 'on' + (kind === 'ellipse' ? ' ellipse' : '');
  preview.style.left = Math.min(a.cx, b.cx) - r.left + 'px';
  preview.style.top = Math.min(a.cy, b.cy) - r.top + 'px';
  preview.style.width = Math.abs(b.cx - a.cx) + 'px';
  preview.style.height = Math.abs(b.cy - a.cy) + 'px';
}
function hidePreview() { preview.className = ''; }

/* ── Вращение шагами ───────────────────────────────────────────── */

/**
 * Вращать только целыми шагами по state.orbitStep градусов.
 *
 * Протяжка копится в градусах отдельно по горизонтали и вертикали; как
 * только набралось на шаг — вид доворачивается ровно на шаг, остаток ждёт
 * следующего. Шаг считается от положения на начало жеста: «повернуть на 30°»
 * значит на 30° от того, как стояло.
 */
function orbitSnapped(dx, dy) {
  const градусНаПиксель = (ORBIT_SPEED * 180) / Math.PI;
  const шаг = state.orbitStep;
  navDrag.yaw += dx * градусНаПиксель;
  navDrag.pitch += dy * градусНаПиксель;
  const nYaw = Math.trunc(navDrag.yaw / шаг);
  const nPitch = Math.trunc(navDrag.pitch / шаг);
  if (!nYaw && !nPitch) return;
  navDrag.yaw -= nYaw * шаг;
  navDrag.pitch -= nPitch * шаг;
  // Обратно в пиксели — так поворот идёт тем же путём, что и обычный, с
  // той же точкой вращения и защитой от переваливания через полюс.
  viewport.orbitBy((nYaw * шаг) / градусНаПиксель, (nPitch * шаг) / градусНаПиксель);
  navDrag.turnedYaw += nYaw * шаг;
  navDrag.turnedPitch += nPitch * шаг;
  setStatusHint(t('status.orbitTurned', navDrag.turnedYaw, navDrag.turnedPitch));
}

function syncOrbitUI() {
  $('orbit-snap').checked = state.orbitSnap;
  $('orbit-step').value = state.orbitStep;
  $('orbit-step-num').value = state.orbitStep;
  $('orbit-snap').closest('.opt-group').classList.toggle('snap-off', !state.orbitSnap);
}
function setOrbitStep(v) {
  const k = Math.round(+v);
  if (!(k >= 1)) return;                       // пустое поле, пока печатают
  state.orbitStep = Math.min(90, k);
  savePrefs({ orbitStep: state.orbitStep });
  syncOrbitUI();
}
$('orbit-snap').addEventListener('change', (e) => {
  state.orbitSnap = e.target.checked;
  savePrefs({ orbitSnap: state.orbitSnap });
  syncOrbitUI();
});
$('orbit-step').addEventListener('input', (e) => setOrbitStep(e.target.value));
$('orbit-step-num').addEventListener('change', (e) => setOrbitStep(e.target.value));
$('orbit-step-num').addEventListener('input', (e) => {
  // Число меняет шаг сразу, но недописанное поле не трогаем.
  const v = +e.target.value;
  if (v >= 1 && v <= 90) { state.orbitStep = Math.round(v); $('orbit-step').value = state.orbitStep; savePrefs({ orbitStep: state.orbitStep }); }
});
$('orbit-reset').addEventListener('click', () => { viewport.resetView(); syncViewUI(); });
{
  const p = loadPrefs();
  if (typeof p.orbitSnap === 'boolean') state.orbitSnap = p.orbitSnap;
  if (p.orbitStep >= 1 && p.orbitStep <= 90) state.orbitStep = p.orbitStep;
  syncOrbitUI();
}

/* ── Выделение ─────────────────────────────────────────────────── */

/**
 * Режим сложения для нового контура. Модификаторы на первом нажатии — как в
 * Photoshop: Shift добавляет, Alt вычитает, оба вместе — пересечение. Без них
 * действует режим из полосы параметров.
 */
function lassoMode(e) {
  if (e.shiftKey && e.altKey) return 'and';
  if (e.shiftKey) return 'add';
  if (e.altKey) return 'sub';
  return state.selMode;
}

function hasSelection() {
  for (const tg of targets.values()) if (tg.selection) return true;
  return false;
}

/**
 * Сложить новый контур с выделенным.
 *
 * Выделение одно на всю модель, но хранится по мешу. Пока оно есть, маска
 * есть у КАЖДОГО меша, пусть и пустая: меш без маски красился бы целиком, а
 * лассо, обведённое по другому объекту, его не задевало.
 *
 * @param {Map<PaintTarget, Uint8Array|null>} fresh новый контур по мешам;
 *        меша нет в списке — контур его не задел
 */
function applySelection(fresh, mode) {
  const had = hasSelection();
  let any = false;
  targets.forEach((tg) => {
    tg.selection = combine(had ? tg.selection : null, fresh.get(tg) || null, mode);
    if (tg.selection && isEmpty(tg.selection)) tg.selection = null;
    if (tg.selection) any = true;
  });
  if (any) {
    targets.forEach((tg) => { if (!tg.selection) tg.selection = new Uint8Array(tg.size * tg.size); });
  }
  selectionChanged();
}

function clearSelection() {
  if (!hasSelection()) return;
  targets.forEach((tg) => { tg.selection = null; });
  selectionChanged();
}

function selectAll() {
  targets.forEach((tg) => { tg.selection = new Uint8Array(tg.size * tg.size).fill(255); });
  selectionChanged();
}

function invertSelection() {
  if (!hasSelection()) return;
  targets.forEach((tg) => {
    const s = tg.selection;
    for (let i = 0; i < s.length; i++) s[i] = 255 - s[i];
  });
  let any = false;
  targets.forEach((tg) => { if (!isEmpty(tg.selection)) any = true; });
  if (!any) targets.forEach((tg) => { tg.selection = null; });
  selectionChanged();
}

/** Показать выделение везде, где оно видно: на модели, в развёртке, в строке. */
let выделил = 'owner';      // кто трогал выделение последним: чужое ИИ не сбрасывает
function selectionChanged() {
  выделил = автор;
  for (const [mesh, tg] of targets) viewport.setSelection(mesh, tg.selection, tg.size);
  syncSelectionOutline();
  $('sel-clear').disabled = !hasSelection();
  setStatusHint(t(hasSelection() ? 'status.selOn' : 'status.selOff'));
}

function syncSelectionOutline() {
  const tg = activeTarget();
  uvEditor.setSelectionOutline(tg && tg.selection ? outline(tg.selection, tg.size) : null);
}

/**
 * Лассо на модели: контур лежит на экране, и каждый тексель каждого меша
 * спрашивает, куда он проецируется. Тот же путь, что у фигур.
 */
function selectFromScreen(pts, mode) {
  const canvas = viewport.renderer.domElement;
  const W = canvas.clientWidth, H = canvas.clientHeight;
  const дело = () => {
    const cover = rasterPolygon(pts, W, H);
    const cam = viewport.camera;
    cam.updateMatrixWorld();
    const fresh = new Map();
    for (const { mesh } of viewport.paintables) {
      const tg = targets.get(mesh);
      const cache = mesh.userData.paintCache;
      if (!tg || !cache) continue;
      mesh.updateMatrixWorld();
      const mvp = new THREE.Matrix4()
        .multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
        .multiply(mesh.matrixWorld);
      const inv = new THREE.Matrix3().setFromMatrix4(mesh.matrixWorld).invert();
      const viewDir = new THREE.Vector3(0, 0, -1)
        .applyQuaternion(cam.quaternion).applyMatrix3(inv).normalize();
      const sel = projectCover(cache, tg.size, mvp.elements, W, H, cover, viewDir, state.frontOnly);
      if (sel) fresh.set(tg, sel);
    }
    applySelection(fresh, mode);
  };

  // Работа — обход текселей всех мешей. На одной текстуре 1024 это около
  // 60 мс: индикатор на такой срок только мигает тёмной пеленой на весь
  // экран (замер: 58 мс работы против 260 мс пелены с ожиданием кадра и
  // угасанием). Показываем его, лишь когда текселей вдвое больше и счёт
  // пойдёт на сотни миллисекунд.
  let текселей = 0;
  targets.forEach((tg) => { текселей += tg.size * tg.size; });
  if (текселей <= 2 * 1024 * 1024) { дело(); return; }
  return withBusy('busy.select', дело);
}

/* Контур лассо поверх вьюпорта — SVG: линия не должна зависеть от сцены. */
const lassoSvg = $('lasso-preview');
let lasso = null;   // { pts, mode, poly, hover, at, far, sx, sy } — в пикселях холста

function drawLassoPreview() {
  if (!lasso) { lassoSvg.classList.remove('on'); return; }
  const pts = lasso.poly && lasso.hover ? [...lasso.pts, lasso.hover] : lasso.pts;
  const d = pts.map((p, i) => (i ? 'L' : 'M') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ')
          + (lasso.poly ? '' : ' Z');
  lassoSvg.querySelectorAll('path').forEach((pth) => pth.setAttribute('d', d));
  const f = lasso.pts[0];
  const start = lassoSvg.querySelector('rect');
  start.style.display = lasso.poly ? '' : 'none';
  start.setAttribute('x', f.x - 3.5); start.setAttribute('y', f.y - 3.5);
  lassoSvg.classList.add('on');
}

function closeLasso() {
  const l = lasso;
  lasso = null;
  drawLassoPreview();
  if (l && l.pts.length >= 3) selectFromScreen(l.pts, l.mode);
}

function cancelLasso() {
  const had = !!lasso || uvEditor.cancelLasso();
  lasso = null;
  drawLassoPreview();
  return had;
}

/** Точка лассо в координатах холста вьюпорта. */
function lassoPoint(e) {
  const r = viewport.renderer.domElement.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}

function lassoDown(e) {
  const p = lassoPoint(e);
  if (state.tool === 'lasso') {
    lasso = { pts: [p], mode: lassoMode(e), poly: false, far: false, sx: p.x, sy: p.y };
  } else if (!lasso) {
    lasso = { pts: [p], mode: lassoMode(e), poly: true, hover: p, at: performance.now() };
  } else {
    // Щелчок по началу или двойной щелчок замыкают контур.
    const now = performance.now();
    const f = lasso.pts[0], last = lasso.pts[lasso.pts.length - 1];
    const nearFirst = lasso.pts.length >= 3 && Math.hypot(p.x - f.x, p.y - f.y) <= 8;
    const dbl = now - lasso.at < 350 && Math.hypot(p.x - last.x, p.y - last.y) <= 5;
    if (nearFirst || dbl) { closeLasso(); return; }
    lasso.pts.push(p);
    lasso.at = now;
  }
  drawLassoPreview();
}

function lassoMove(e) {
  const p = lassoPoint(e);
  if (lasso.poly) {
    lasso.hover = p;
  } else {
    const last = lasso.pts[lasso.pts.length - 1];
    if (Math.hypot(p.x - last.x, p.y - last.y) >= 2) lasso.pts.push(p);
    if (Math.hypot(p.x - lasso.sx, p.y - lasso.sy) > 3) lasso.far = true;
  }
  drawLassoPreview();
}

function lassoUp() {
  if (!lasso || lasso.poly) return;
  // Щелчок без протяжки снимает выделение, как в Photoshop.
  if (!lasso.far || lasso.pts.length < 3) {
    const mode = lasso.mode;
    lasso = null;
    drawLassoPreview();
    if (mode === 'new') clearSelection();
    return;
  }
  closeLasso();
}

/** Enter, Esc и Backspace для лассо по точкам — в той панели, где его ведут. */
function lassoKey(key) {
  if (uvEditor.lassoKey(key)) return true;
  if (!lasso || !lasso.poly) return false;
  if (key === 'Escape') return cancelLasso();
  if (key === 'Enter') { closeLasso(); return true; }
  if (key === 'Backspace') {
    lasso.pts.pop();
    if (!lasso.pts.length) lasso = null;
    drawLassoPreview();
    return true;
  }
  return false;
}

function syncSelModeUI() {
  document.querySelectorAll('#sel-modes .btn').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.selMode));
}
document.querySelectorAll('#sel-modes .btn').forEach((b) => {
  b.addEventListener('click', () => { state.selMode = b.dataset.mode; syncSelModeUI(); });
});
$('sel-clear').addEventListener('click', clearSelection);

/* ── Ввод во вьюпорте ──────────────────────────────────────────── */

const el = $('viewport');
let spaceDown = false;
let navDrag = null;   // жест вращения или приближения левой кнопкой
let shapeDrag = null;

// Перехват в фазе погружения: иначе орбита успевает схватить нажатие раньше
// нас и модель уезжает вместо мазка.
el.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;      // вращение и сдвиг — не наше дело
  if (spaceDown) return;           // пробел + ЛКМ — перемещение
  // Сдвигом занимается OrbitControls, ему мешать нечем. Вращение и
  // приближение начинаем здесь — и до проверки попадания в модель: вид
  // крутят и за её пределами, по пустому кадру.
  if (state.tool === 'pan') return;
  if (VIEW_TOOLS.has(state.tool)) {
    e.preventDefault();
    try { el.setPointerCapture(e.pointerId); } catch { /* не беда */ }
    navDrag = { kind: state.tool, x: e.clientX, y: e.clientY, yaw: 0, pitch: 0, turnedYaw: 0, turnedPitch: 0 };
    if (state.tool === 'orbit') viewport.beginNav();
    return;
  }
  // Оверлей вида лежит внутри вьюпорта, а перехват у нас в фазе погружения:
  // без этой проверки щелчок по кнопке вида заодно ставил бы мазок.
  if (inside($('view-overlay'), e.target)) return;
  // Аппликацию ставят и правят по всему кадру: углы часто уходят за модель.
  if (state.tool === 'decal') {
    e.stopPropagation();
    e.preventDefault();
    try { viewport.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* не беда */ }
    decalPointer('view', 'down', e);
    return;
  }
  // Лассо ведут и по пустому кадру: контур часто начинают мимо модели.
  if (LASSO_TOOLS.has(state.tool)) {
    e.stopPropagation();
    e.preventDefault();
    try { viewport.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* не беда */ }
    lassoDown(e);
    return;
  }
  const hit = viewport.pick(e.clientX, e.clientY);
  if (!hit) return;                // мимо модели — красить нечего

  e.stopPropagation();
  e.preventDefault();
  // Захват указателя — удобство (мазок продолжается за краем окна), но не
  // условие работы: на некоторых указателях он бросает исключение, и тогда
  // без try весь мазок не начинался бы вовсе.
  try { viewport.renderer.domElement.setPointerCapture(e.pointerId); } catch { /* не беда */ }
  setActiveMesh(hit.mesh);

  switch (state.tool) {
    // Выбор объекта ничего не красит: меш уже стал активным выше, а вместе с
    // ним — его развёртка. На составной модели это единственный способ
    // переключиться между картами, не ставя мазка.
    case 'select':
      break;

    case 'eyedropper': {
      // 🔴 Цель нельзя звать `t`: это затенило бы функцию перевода, и замыкание
      // с именем материала падало бы при каждой отрисовке подписи.
      const цель = targets.get(hit.mesh);
      if (цель && hit.uv) {
        setMaterial({ ...цель.sampleMaterialUV(hit.uv.x, hit.uv.y), name: () => t('mat.fromModel') });
      }
      break;
    }
    case 'fill-faces':
    case 'fill-island':
    case 'fill-layer': {
      const t = targets.get(hit.mesh);
      if (t) runFill(t, hit.cache, hit.faceIndex);
      break;
    }
    case 'rect':
    case 'ellipse':
    case 'text': {
      const cr = viewport.renderer.domElement.getBoundingClientRect();
      const pt = { x: e.clientX - cr.left, y: e.clientY - cr.top, cx: e.clientX, cy: e.clientY };
      shapeDrag = { mesh: hit.mesh, kind: state.tool, a: pt, b: pt };
      break;
    }
    default: {
      const t = targets.get(hit.mesh);
      if (!t) break;
      beginStroke(t, hit.cache, hit.mesh, e.shiftKey);
      strokeMove(e.clientX, e.clientY);
    }
  }
}, true);

window.addEventListener('pointermove', (e) => {
  // Луч бьём только когда курсор над вьюпортом: поиск попадания на каждое
  // движение мыши по всему окну — лишняя работа на ровном месте.
  // 🔴 Мало попасть в прямоугольник вьюпорта: поверх него лежат выпавшее
  // меню, окна, подсказки. Курсор над пунктом «Размер текстуры» попадал в
  // дракона — кольцо кисти и отметка в развёртке шли за мышью по меню. Над
  // вьюпортом — только когда под курсором он сам (при захвате указателя
  // цель — его же холст).
  const r = el.getBoundingClientRect();
  const over = e.clientX >= r.left && e.clientX <= r.right
            && e.clientY >= r.top && e.clientY <= r.bottom
            && inside(el, e.target)
            && !inside($('view-overlay'), e.target);
  if (lasso && (over || !lasso.poly)) { lassoMove(e); return; }
  if (state.tool === 'decal' && (over || decal.drag)) {
    viewport.hideCursor();
    if (decal.drag?.pane === 'uv') return;
    decalPointer('view', 'move', e);
    return;
  }
  if (!over && !stroke) { viewport.hideCursor(); показатьВРазвёртке(null); return; }

  if (shapeDrag) {
    const cr = viewport.renderer.domElement.getBoundingClientRect();
    let x = e.clientX, y = e.clientY;
    // Shift равняет стороны: квадрат и правильный круг.
    if (e.shiftKey && shapeDrag.kind !== 'text') {
      const d = Math.max(Math.abs(x - shapeDrag.a.cx), Math.abs(y - shapeDrag.a.cy));
      x = shapeDrag.a.cx + Math.sign(x - shapeDrag.a.cx || 1) * d;
      y = shapeDrag.a.cy + Math.sign(y - shapeDrag.a.cy || 1) * d;
    }
    shapeDrag.b = { x: x - cr.left, y: y - cr.top, cx: x, cy: y };
    showPreview(shapeDrag.kind, shapeDrag.a, shapeDrag.b);
    return;
  }

  if (navDrag) {
    const dx = e.clientX - navDrag.x, dy = e.clientY - navDrag.y;
    navDrag.x = e.clientX; navDrag.y = e.clientY;
    if (navDrag.kind === 'orbit') {
      if (state.orbitSnap) orbitSnapped(dx, dy);
      else viewport.orbitBy(dx, dy);
    } else {
      // Вверх — ближе, вниз — дальше, как в любом «зуме протяжкой».
      viewport.zoomBy(Math.pow(1.01, -dy));
      viewport.showPivotMarker(viewport.pivotPoint());
    }
    return;
  }

  if (stroke && strokeMesh) {
    const pts = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const p of (pts.length ? pts : [e])) strokeMove(p.clientX, p.clientY);
  }
  // Кольцо кисти показывает, куда ляжет краска. У выбора объекта краски
  // нет, и кольцо только врало бы про размер мазка.
  const безКисти = state.tool === 'select' || VIEW_TOOLS.has(state.tool) || LASSO_TOOLS.has(state.tool);
  // Луч нужен кольцу кисти и, при открытой развёртке, отметке в ней.
  const hit = over && (!безКисти || state.uvOpen) ? viewport.pick(e.clientX, e.clientY) : null;
  if (over && !безКисти) {
    viewport.showCursor(hit, brushRadiusWorld());
  } else if (безКисти) {
    viewport.showCursor(null, 0);
  }
  показатьВРазвёртке(hit);
});

/**
 * Что под курсором на модели — отметкой в развёртке: какие треугольники
 * заденет кисть и где сама точка. Мелочь вроде пуговиц Kian, приваренных к
 * мундиру, лежит в атласе пятном в десяток текселей посреди чужого острова:
 * наведи на неё на модели — и видно, где она в развёртке.
 * Отбор — как у отпечатка кисти (`Stroke.dab`): по оболочке треугольника и
 * лицом к камере. У прочих инструментов — один треугольник под курсором.
 */
let отметкаЕсть = false;
function показатьВРазвёртке(hit) {
  if (!state.uvOpen || !hit?.uv || hit.mesh !== activeMesh) {
    if (отметкаЕсть) { uvEditor.setProbe(null); отметкаЕсть = false; }
    return;
  }
  const tris = [];
  if (state.tool === 'brush' || state.tool === 'eraser') {
    const r = brushRadiusWorld() / hit.scale;
    const { centroid, triRadius, faceNormal, grid } = hit.cache;
    const c = hit.local, d = hit.viewDir;
    queryGrid(grid, c.x, c.y, c.z, r, (t) => {
      const gx = centroid[t * 3] - c.x, gy = centroid[t * 3 + 1] - c.y, gz = centroid[t * 3 + 2] - c.z;
      const reach = r + triRadius[t];
      if (gx * gx + gy * gy + gz * gz > reach * reach) return;
      if (state.frontOnly && faceNormal[t * 3] * d.x + faceNormal[t * 3 + 1] * d.y + faceNormal[t * 3 + 2] * d.z >= 0) return;
      tris.push(t);
    });
  }
  if (!tris.length && hit.faceIndex != null) tris.push(hit.faceIndex);
  uvEditor.setProbe({ tris, u: hit.uv.x, v: hit.uv.y });
  отметкаЕсть = true;
}

window.addEventListener('pointerup', () => {
  if (decal.drag?.pane === 'view') decalPointer('view', 'up');
  if (lasso) lassoUp();
  if (navDrag) { navDrag = null; viewport.endNav(); }
  if (shapeDrag) {
    hidePreview();
    applyShape3D(shapeDrag.mesh, shapeDrag.a, shapeDrag.b);
    shapeDrag = null;
    return;
  }
  if (stroke) endStroke();
});
el.addEventListener('contextmenu', (e) => e.preventDefault());

/* ── Аппликация ────────────────────────────────────────────────── */

/**
 * Картинка ставится углами поверх вьюпорта или развёртки и впекается в слой
 * по Enter. Пока не впечена, вид можно крутить: на модели картинка стоит на
 * экране, как проектор, и ляжет на то, что окажется под ней в миг наложения.
 *
 * Углы живут в координатах своей панели: на модели — пиксели холста, в
 * развёртке — тексели (картинка едет вместе с полотном при сдвиге и зуме).
 */
const decal = { img: null, quad: null, pane: null, drag: null, part: null, anchor: null, face: null };
// Одна деталь: аппликация ложится только на связную оболочку под первым
// щелчком. Волосы, нависшие над лицом, тогда не перехватывают картинку и не
// загораживают его — краска ложится и под ними.
state.decalPart = loadPrefs().decalPart ?? true;
$('decal-part').checked = state.decalPart;

/**
 * Деталь под точкой экрана: связная оболочка меша — то, что держится вместе
 * общими рёбрами. У составной модели это часть меша (волосы, лицо, тело —
 * отдельные куски одной геометрии), у сундука — доска или оковка.
 */
function decalPartAt(clientX, clientY) {
  // На слоях лица деталь одна — само лицо: рисунок выражения не уйдёт на шею.
  const лицо = частьЛица();
  if (лицо) return лицо;
  if (!state.decalPart) return null;
  const hit = viewport.pick(clientX, clientY);
  if (!hit) return null;
  const set = floodFaces(hit.cache, hit.faceIndex, 180, 'geom');
  const tris = new Uint8Array(hit.cache.triCount);
  for (const t of set) tris[t] = 1;
  return { mesh: hit.mesh, tris };
}
const decalOv = { view: new DecalOverlay(el), uv: new DecalOverlay($('uv-body')) };

/** Углы картинки в пикселях холста своей панели. */
function decalScreenQuad() {
  if (decal.pane === 'uv') return decal.quad.map((c) => uvEditor._toScreen(c.x, c.y));
  return decal.quad;
}

/** Где лежит холст панели внутри её контейнера — туда кладётся слой. */
function paneBox(canvas, host) {
  const c = canvas.getBoundingClientRect(), h = host.getBoundingClientRect();
  return { left: c.left - h.left, top: c.top - h.top, width: c.width, height: c.height };
}

function drawDecal() {
  const on = decal.quad && decal.img && state.tool === 'decal';
  const view = on && decal.pane === 'view';
  const uv = on && decal.pane === 'uv' && state.uvOpen && !!uvEditor.target;
  // Над моделью картинку рисует видеокарта прямо на поверхности — сверху
  // остаются только рамка и ручки.
  if (view) {
    decalOv.view.show(decal.img, decal.quad, paneBox(viewport.renderer.domElement, el), false);
    viewport.setDecalPreview(decal.img, quadInverse(decal.quad),
      { flow: state.brush.flow ?? 1, frontOnly: state.frontOnly, part: decal.part });
  } else {
    decalOv.view.hide();
    viewport.setDecalPreview(null);
  }
  if (uv) decalOv.uv.show(decal.img, decalScreenQuad(), paneBox(uvEditor.canvas, $('uv-body')));
  else decalOv.uv.hide();
}

function syncDecalUI() {
  const img = decal.img;
  $('decal-thumb').hidden = !img;
  if (img) $('decal-thumb').src = img.url;
  $('decal-name').textContent = img ? img.name : t('decal.none');
  $('decal-apply').disabled = !decal.quad;
  $('decal-cancel').disabled = !decal.quad;
}

/**
 * Ввод аппликации в панели.
 * @param {'view'|'uv'} pane
 * @param {object} [p] точка развёртки (у панели развёртки), в текселях
 */
function decalPointer(pane, phase, e, p) {
  const canvas = pane === 'uv' ? uvEditor.canvas : viewport.renderer.domElement;
  if (phase === 'up') {
    if (decal.drag) { decal.drag = null; syncDecalUI(); setStatusHint(t('decal.hint')); }
    return;
  }
  const r = canvas.getBoundingClientRect();
  const s = { x: e.clientX - r.left, y: e.clientY - r.top };      // экран панели
  const at = pane === 'uv' ? { x: p.tx, y: p.ty } : s;             // пространство углов

  if (phase === 'down') {
    if (!decal.img) { $('decal-input').click(); return; }
    // Своя картинка в этой же панели: ручки, перенос, вращение.
    const hit = decal.quad && decal.pane === pane ? hitQuad(decalScreenQuad(), s.x, s.y) : null;
    if (hit) {
      decal.drag = { pane, kind: hit, start: decal.quad.map((c) => ({ ...c })), from: at };
    } else {
      // Мимо — ставим заново: протяжкой задаётся ширина, высота по картинке.
      // Деталь берётся под первым щелчком и дальше не меняется, куда бы
      // картинку ни тянули.
      decal.pane = pane;
      decal.anchor = pane === 'view' ? { x: e.clientX, y: e.clientY } : null;
      decal.part = pane === 'view' ? decalPartAt(e.clientX, e.clientY) : null;
      decal.drag = { pane, kind: { kind: 'new' }, from: at };
      decal.quad = quadFromDrag(at, at, decal.img.w / decal.img.h, decalDefaultSize(pane));
    }
    drawDecal();
    return;
  }

  // Движение: тянем — правим; нет — подсказываем курсором, что будет.
  const d = decal.drag;
  if (d && d.pane === pane) {
    decal.quad = d.kind.kind === 'new'
      ? quadFromDrag(d.from, at, decal.img.w / decal.img.h, decalDefaultSize(pane))
      : dragQuad(d.kind, d.start, d.from, at, e.shiftKey);
    drawDecal();
    return;
  }
  const hit = decal.quad && decal.pane === pane ? hitQuad(decalScreenQuad(), s.x, s.y) : null;
  canvas.style.cursor = !hit ? 'crosshair'
    : hit.kind === 'move' ? 'move'
    : hit.kind === 'rotate' ? 'grab'
    : (hit.i % 2 ? 'nesw-resize' : 'nwse-resize');
}

/** Размер картинки, поставленной щелчком: треть кадра или четверть атласа. */
function decalDefaultSize(pane) {
  if (pane === 'uv') return (activeTarget()?.size || 1024) * 0.25;
  const c = viewport.renderer.domElement;
  return Math.min(c.clientWidth, c.clientHeight) * 0.35;
}

function cancelDecal() {
  отменитьНаложение();
  decal.quad = null;
  decal.drag = null;
  decal.part = null;
  drawDecal();
  syncDecalUI();
}

/** Впечь картинку в активный слой — одним шагом истории на все объекты. */
function applyDecal() {
  if (!decal.quad || !decal.img) return;
  if (частьЛица() && decal.pane === 'view') decal.part = частьЛица();
  const stencil = decalStencil(decal.img, decal.quad);
  const entries = [];

  if (decal.pane === 'uv') {
    const target = activeTarget();
    const cache = activeMesh?.userData.paintCache;
    if (target && cache) {
      target.activeIndex = state.activeLayer;
      const s = new Stroke(target, cache, strokeOpts());
      s.stampStencil2D(stencil, quadBounds(decal.quad), state.brush);
      const entry = s.end('act.decal');
      if (entry) entries.push(entry);
    }
  } else {
    // На модели — на деталь под первым щелчком, а без неё на все объекты
    // разом: картинка поверх сундука ложится и на доски, и на окованные углы.
    // Что видно, решает снимок глубины — у детали её собственный.
    const canvas = viewport.renderer.domElement;
    const part = decal.part;
    const dep = viewport.depthSnapshot(part);
    const clip = quadBounds(decal.quad);
    const where = part ? viewport.paintables.filter((p) => p.mesh === part.mesh) : viewport.paintables;
    for (const { mesh, cache } of where) {
      const target = targets.get(mesh);
      if (!target) continue;
      target.activeIndex = state.activeLayer;
      const { mvp, viewDir } = projectionFor(mesh);
      const s = new Stroke(target, cache, strokeOpts());
      s.stampProjected(mvp.elements, canvas.clientWidth, canvas.clientHeight,
                       stencil, viewDir, state.brush, state.frontOnly,
                       { clip, depth: dep && { ...dep, mv: dep.mvFor(mesh) }, tris: part?.tris });
      const entry = s.end('act.decal');
      if (entry) entries.push(entry);
    }
  }

  if (!entries.length) { setStatusHint(t('decal.missed')); return; }
  if (decal.face) наложениеВпечатано();
  else history.push(entries.length === 1 ? entries[0] : { label: 'act.decal', group: entries });
  warnHiddenPaint();
  state.painted = state.unsaved = true;
  cancelDecal();
  viewport.syncTransparency();
  refreshUV();
  renderHistory();
  syncHistoryButtons();
}

$('decal-pick').addEventListener('click', () => $('decal-input').click());
$('decal-part').addEventListener('change', (e) => {
  state.decalPart = e.target.checked;
  savePrefs({ decalPart: state.decalPart });
  // Поставленная картинка переходит на новое правило сразу — по той же
  // точке первого щелчка.
  if (decal.quad && decal.pane === 'view' && decal.anchor) {
    decal.part = decalPartAt(decal.anchor.x, decal.anchor.y);
    drawDecal();
  }
});
$('decal-apply').addEventListener('click', applyDecal);

/** Лицо как деталь аппликации — когда активен слой «Глаза» или «Рот». */
function частьЛица() {
  const f = state.face;
  if (!f || !refLayers()?.[state.activeLayer]?.slot) return null;
  return { mesh: f.mesh, tris: f.tris };
}

/*
 * Картинка на строке выражения. Наложение помнит, что и как клали: файл,
 * рамку, вид и «основу» — выражение без этой картинки. Поэтому картинку
 * можно поправить теми же ручками или заменить: основа возвращается в слой,
 * картинка ложится заново. Всё наложение — один шаг журнала на прямоугольник
 * лица.
 *
 * state.face.overlays[slot]: Map выражение → { bytes, img, quad, view, base, sum }
 * decal.face: идущий сеанс { slot, id, bytes, before, base } | null
 */

/** Отпечаток вырезки — заметить, что поверх картинки уже рисовали. */
function отпечаток(c) {
  if (!c) return 0;
  let s = 0;
  for (let i = 0; i < c.rgba.length; i += 3) s = (s * 31 + c.rgba[i]) >>> 0;
  return s;
}
/** Вырезка рабочего слоя части сейчас (null — пусто). */
function вырезкаСейчас(slot) {
  const f = state.face;
  const c = cropLayer(рабочийСлой(slot), targets.get(f.mesh).size, f.rect);
  return cropIsEmpty(c) ? null : c;
}
/** Положить вырезку в рабочий слой части и пересобрать лицо. */
function положитьВырезку(slot, c) {
  const f = state.face;
  const tg = targets.get(f.mesh);
  putCrop(рабочийСлой(slot), tg.size, f.rect, c);
  tg.compositeRect(f.rect);
}

/**
 * Шаг журнала на прямоугольник лица: было → стало. Буферы те же, что у
 * мазка, поэтому отмена работает как обычно и сперва показывает выражение.
 */
function шагЛица(label, slot, id, было, стало) {
  const f = state.face;
  const tg = targets.get(f.mesh);
  const L = рабочийСлой(slot);
  const r = f.rect;
  const n = (r.x1 - r.x0 + 1) * (r.y1 - r.y0 + 1);
  const пусто = { rgba: new Uint8ClampedArray(n * 4), rough: new Uint8Array(n), metal: new Uint8Array(n), opac: new Uint8Array(n).fill(255) };
  const parts = ['rgba', 'rough', 'metal', 'opac'].map((k) => ({
    buf: L[k], stride: k === 'rgba' ? 4 : 1, before: (было || пусто)[k].slice(), after: (стало || пусто)[k].slice(),
  }));
  history.push({ label, target: tg, layer: L, channel: 'rgba', rect: { ...r }, parts, face: { slot, expr: id } });
}

/**
 * Наложить картинку на выбранную строку спереди: вид спереди в ортографии
 * на лицо, рамка встаёт по части (глаза — верх, рот — низ, всё лицо —
 * целиком). Дальше ручки аппликации; Enter впекает, Esc — как было.
 * @param {File|Blob} [file] картинка; без неё откроется выбор файла
 * @param {{replace?: boolean}} [how] заменить картинку строки, а не добавить поверх
 */
async function наложитьСпереди(file = null, { replace = false } = {}) {
  const f = state.face;
  if (!f) return false;
  if (!f.current) { setStatusHint(t('face.pickFirst')); return false; }
  if (!file) { лицоФайл = { replace }; $('face-file').click(); return true; }
  const { slot, id } = f.current;
  отменитьНаложение();
  выбратьВыражение(slot, id);
  const было = вырезкаСейчас(slot);
  // Заменить: под новой картинкой — основа прежней (или пусто, если
  // выражение рисовали кистью без картинки). Добавить: то, что есть.
  const ov = f.overlays[slot].get(id);
  const основа = replace ? (ov ? ov.base : null) : было;
  let img;
  try { img = await loadDecalImage(file); } catch (err) { console.error(err); setStatusHint(t('decal.readFailed')); return false; }
  const bytes = new Uint8Array(await file.arrayBuffer());
  viewport.frameFront(viewport.trisBox(f.mesh, f.mesh.userData.paintCache, f.tris));
  syncViewUI();
  setTool('decal');
  положитьВырезку(slot, основа);
  decal.face = { slot, id, bytes, before: было, base: основа };
  decal.img = img;
  поставитьНаЛицо();
  syncDecalUI(); syncFace();
  return true;
}

/** Поправить наложенную картинку: тот же вид, та же рамка с ручками. */
async function поправитьНаложение(slot, id) {
  const f = state.face;
  const ov = f?.overlays[slot].get(id);
  if (!ov) return false;
  отменитьНаложение();
  выбратьВыражение(slot, id);
  const было = вырезкаСейчас(slot);
  // Поверх картинки рисовали кистью — эти мазки уйдут вместе со старой картинкой.
  if (отпечаток(было) !== ov.sum && !confirm(t('face.confirmEditLoses'))) return false;
  if (!ov.img) ov.img = await loadDecalImage(new File([ov.bytes], 'overlay.png', { type: 'image/png' }));
  viewport.setViewState(ov.view);
  syncViewUI();
  setTool('decal');
  положитьВырезку(slot, ov.base);
  decal.face = { slot, id, bytes: ov.bytes, before: было, base: ov.base };
  decal.img = ov.img;
  decal.pane = 'view';
  decal.anchor = null;
  decal.part = { mesh: f.mesh, tris: f.tris };
  decal.quad = ov.quad.map((c) => ({ ...c }));
  drawDecal();
  syncDecalUI(); syncFace();
  setStatusHint(t('face.editHint'));
  return true;
}

/** Сеанс наложения на строку прерван — выражение как было до него. */
function отменитьНаложение() {
  const d = decal.face;
  if (!d) return;
  decal.face = null;
  if (state.face) { положитьВырезку(d.slot, d.before); drawUVRow(state.face.mesh); refreshUV(); }
}

/** Впечатано: шаг журнала и запись о наложении — для правки и замены. */
function наложениеВпечатано() {
  const d = decal.face;
  decal.face = null;
  const f = state.face;
  const стало = вырезкаСейчас(d.slot);
  // Сперва запись о наложении: шаг журнала перерисует строку, и на ней
  // уже должна быть кнопка «поправить».
  f.overlays[d.slot].set(d.id, {
    bytes: d.bytes, img: decal.img, quad: decal.quad.map((c) => ({ ...c })),
    view: viewport.viewState(), base: d.base, sum: отпечаток(стало),
  });
  шагЛица('act.decal', d.slot, d.id, d.before, стало);
}

/** Стереть выражение строки: и картинку, и мазки. Одним шагом журнала. */
function стеретьВыражение(slot, id) {
  const f = state.face;
  if (!f) return;
  отменитьНаложение();
  выбратьВыражение(slot, id);
  const было = вырезкаСейчас(slot);
  if (!было) return;
  положитьВырезку(slot, null);
  f.overlays[slot].delete(id);
  шагЛица('act.faceClear', slot, id, было, null);
  syncFace(); drawUVRow(f.mesh); refreshUV();
}

let лицоФайл = null;      // что делать с файлом, выбранным кнопкой на строке
$('face-file').addEventListener('change', (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const как = лицоФайл;
  лицоФайл = null;
  if (file && как) наложитьСпереди(file, как);
});

/** Рамка картинки — по рамке лица на экране, с пропорциями картинки. */
function поставитьНаЛицо() {
  const f = state.face;
  if (!f || !decal.img) return;
  const b = viewport.trisScreenBox(f.mesh, f.mesh.userData.paintCache, f.tris);
  // Рамка по части: глаза — верх лица, рот — низ, всё лицо — целиком.
  const часть = f.current?.slot;
  const H = b.y1 - b.y0;
  if (часть === 'eyes') b.y1 = b.y0 + H * 0.6;
  if (часть === 'mouth') b.y0 = b.y0 + H * 0.55;
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  const k = decal.img.w / decal.img.h;
  let w = b.x1 - b.x0, h = b.y1 - b.y0;
  if (w / h > k) w = h * k; else h = w / k;
  decal.pane = 'view';
  decal.anchor = null;
  decal.part = { mesh: f.mesh, tris: f.tris };
  decal.quad = [
    { x: cx - w / 2, y: cy - h / 2 }, { x: cx + w / 2, y: cy - h / 2 },
    { x: cx + w / 2, y: cy + h / 2 }, { x: cx - w / 2, y: cy + h / 2 },
  ];
  drawDecal();
  setStatusHint(t('face.overlayHint'));
}
$('decal-cancel').addEventListener('click', cancelDecal);
$('decal-input').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    decal.img = await loadDecalImage(f);
    // Поставленная рамка остаётся, но под пропорции новой картинки её
    // никто не подгоняет: углы — уже работа человека.
    setStatusHint(t(decal.quad ? 'decal.hint' : 'decal.place'));
  } catch (err) {
    console.error(err);
    setStatusHint(t('decal.readFailed'));
  }
  syncDecalUI();
  drawDecal();
});
syncDecalUI();
// Панели меняют размер — слой поверх переезжает вместе с холстом.
window.addEventListener('resize', () => requestAnimationFrame(drawDecal));

/* ── Сворачиваемые секции ──────────────────────────────────────── */

document.querySelectorAll('.section > h3').forEach((h) => {
  h.addEventListener('click', () => {
    const s = h.parentElement;
    const open = s.dataset.open === '1' ? '0' : '1';
    s.dataset.open = open;
    const prefs = loadPrefs();
    prefs.sections = { ...(prefs.sections || {}), [s.dataset.key]: open };
    savePrefs(prefs);
  });
});

/* ── Инструменты ───────────────────────────────────────────────── */

/**
 * Инструменты вида: то же, что делают колесо и правая кнопка, но взятое в
 * руку. Кнопками мыши это быстрее, а значками — понятнее и доступно там, где
 * второй кнопки нет (перо, трекпад).
 */
const VIEW_TOOLS = new Set(['pan', 'orbit', 'zoom']);
/** Лассо: вольное и по точкам. Выделяют, а не красят. */
const LASSO_TOOLS = new Set(['lasso', 'lasso-poly']);

function setTool(tool) {
  // Незамкнутый контур другому инструменту ни к чему.
  if (tool !== state.tool) cancelLasso();
  // Ушли с аппликации посреди наложения на лицо — выражение как было.
  if (tool !== 'decal' && decal.face) cancelDecal();
  state.tool = tool;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === tool));
  // Сдвиг уже умеет OrbitControls — тем же переключателем, что и пробел.
  // Вращение и приближение ведём сами: у них своя точка вращения.
  if (!spaceDown) viewport.setLeftButtonPan(tool === 'pan');
  el.style.cursor = tool === 'orbit' ? 'grab' : tool === 'zoom' ? 'zoom-in'
                  : LASSO_TOOLS.has(tool) ? 'crosshair' : '';
  uvEditor.canvas.style.cursor = LASSO_TOOLS.has(tool) ? 'crosshair' : '';
  syncToolOptions();
  syncLayers();
  // Окно выбора — сразу по нажатию: браузер открывает его только в ответ
  // на действие человека, а выбор инструмента и есть это действие.
  if (tool === 'decal' && !decal.img) $('decal-input').click();
  drawDecal();
}
/** Клавиши инструментов — для тултипа. Лассо по точкам — второе нажатие L. */
const TOOL_HINTS = { select: 'V', pan: 'H', orbit: 'O', zoom: 'Z', lasso: 'L', 'lasso-poly': 'L L',
  brush: 'B', rect: 'R', ellipse: 'C', text: 'T', decal: 'A', 'fill-faces': 'F', 'fill-island': 'G',
  eraser: 'E', eyedropper: 'I' };

initTooltips((id) => {
  const ключ = id.replace(/-(\w)/g, (_, c) => c.toUpperCase());   // fill-faces → fillFaces
  return { title: t('tool.' + ключ), key: TOOL_HINTS[id], text: t('tip.' + ключ) };
});

document.querySelectorAll('.tool').forEach((b) => {
  b.addEventListener('click', () => setTool(b.dataset.tool));
});

/* ── Кисть и цвет ──────────────────────────────────────────────── */

function syncBrushLabels() {
  // Предел зависит от текстуры и развёртки — после их смены кисть могла
  // оказаться мельче текселя.
  const мин = минКисти();
  state.sizePct = Math.min(КИСТЬ_МАКС, Math.max(мин, state.sizePct));
  const d = (viewport.modelSize || 1) * state.sizePct / 100;
  $('brush-size-val').textContent = UI.formatSize(d);
  $('brush-hardness-val').textContent = Math.round(state.brush.hardness * 100) + '%';
  $('brush-flow-val').textContent = Math.round(state.brush.flow * 100) + '%';
  $('brush-size').value = UI.sizeToPos(state.sizePct, мин, КИСТЬ_МАКС);
  $('brush-hardness').value = Math.round(state.brush.hardness * 100);
  $('brush-flow').value = Math.round(state.brush.flow * 100);
}

$('brush-size').addEventListener('input', (e) => {
  state.sizePct = UI.posToSize(+e.target.value, минКисти(), КИСТЬ_МАКС);
  syncBrushLabels(); uvEditor.draw();
});
$('brush-hardness').addEventListener('input', (e) => { state.brush.hardness = +e.target.value / 100; syncBrushLabels(); });
$('brush-flow').addEventListener('input', (e) => { state.brush.flow = +e.target.value / 100; syncBrushLabels(); });
$('brush-frontface').addEventListener('change', (e) => { state.frontOnly = e.target.checked; });
/**
 * Полоска параметров показывает только то, что относится к выбранному
 * инструменту: у кисти своих настроек в ней нет, и пустая рамка над моделью
 * была бы просто помехой.
 */
function syncToolOptions() {
  document.querySelectorAll('#tool-options .opt-group').forEach((g) => {
    g.classList.toggle('on', g.dataset.for.split(' ').includes(state.tool));
  });
}

function syncShapeUI() {
  $('shape-fill').classList.toggle('on', !state.shape.outline);
  $('shape-outline').classList.toggle('on', state.shape.outline);
  $('shape-thickness-val').textContent = state.shape.thickness + ' px';
  $('shape-font-val').textContent = state.shape.font + ' px';
  $('shape-family').value = state.shape.family;
}
$('shape-fill').addEventListener('click', () => { state.shape.outline = false; syncShapeUI(); });
$('shape-outline').addEventListener('click', () => { state.shape.outline = true; syncShapeUI(); });
$('shape-thickness').addEventListener('input', (e) => { state.shape.thickness = +e.target.value; syncShapeUI(); });
$('shape-font').addEventListener('input', (e) => { state.shape.font = +e.target.value; syncShapeUI(); });
$('shape-text').addEventListener('input', (e) => { state.shape.text = e.target.value; });

// Список шрифтов: каждый пункт написан своим шрифтом — выбирают по виду
// буквы, а не по названию.
for (const f of FONTS) {
  const o = document.createElement('option');
  o.value = f.name;
  o.textContent = f.key ? t(f.key) : f.name;
  if (f.key) o.dataset.i18n = f.key;
  o.style.fontFamily = f.css;
  $('shape-family').appendChild(o);
}
$('shape-family').addEventListener('change', (e) => { state.shape.family = e.target.value; });

$('fill-angle').addEventListener('input', (e) => {
  state.fillAngle = +e.target.value;
  $('fill-angle-val').textContent = e.target.value + '°';
});

function setColor(rgb) { setMaterial({ color: rgb, name: () => t('mat.paint') }); }

/**
 * Сменить материал кисти целиком или частями.
 * @param {object} patch {color, color2, pattern, roughness, metalness, opacity, alpha, name}
 */
/** Демо-модель — из меню и с начального экрана. */
async function открытьДемо() {
  afterModelLoaded(await viewport.loadDemo());
  файлы.demo = true;
}

/** Имя модели: у файла это его имя, у демо — подпись, зависящая от языка. */
function имяМодели() {
  return typeof modelName === 'function' ? modelName() : modelName;
}

/** Имя материала: готовая строка или функция, считающая её под язык. */
function имяМатериала() {
  return typeof state.matName === 'function' ? state.matName() : state.matName;
}

function setMaterial(patch) {
  if (patch.color) state.color = patch.color;
  if (patch.color2) state.color2 = patch.color2;
  if (patch.pattern) state.pattern = { ...state.pattern, ...patch.pattern };
  if (patch.texture !== undefined) state.texture = patch.texture;
  if (patch.roughness != null) state.roughness = patch.roughness;
  if (patch.metalness != null) state.metalness = patch.metalness;
  if (patch.opacity != null) state.opacity = patch.opacity;
  if (patch.name) state.matName = patch.name;

  // Второй цвет узора по умолчанию — затемнение основного.
  if (patch.color && !patch.color2) {
    state.color2 = state.color.map((v) => Math.round(v * 0.55));
  }

  syncMaterialChip();
}

/**
 * Шар и подпись текущего материала в боковой панели.
 * Панель показывает именно материал, а не просто цвет: цвет — лишь одно из
 * его свойств, рядом живут узор, поверхность и прозрачность.
 */
function syncMaterialChip() {
  drawMaterialBall($('mat-chip-ball'), {
    color: state.color, color2: state.color2, pattern: state.pattern,
    texture: state.texture,
    roughness: state.roughness, metalness: state.metalness,
    alpha: state.opacity, checker: true,
  });

  $('mat-chip-name').textContent = имяМатериала();

  const bits = [UI.rgbToHex(state.color).toUpperCase()];
  bits.push(t('mat.roughShort', Math.round(state.roughness * 100)));
  if (state.metalness > 0.01) bits.push(t('mat.metalShort', Math.round(state.metalness * 100)));
  if (state.opacity < 0.99) bits.push(t('mat.opacityShort', Math.round((1 - state.opacity) * 100)));
  if (state.pattern.id === 'image') bits.push(t('mat.ownTexture'));
  else if (state.pattern.id !== 'none') bits.push(t('mat.patternShort'));
  $('mat-chip-sub').textContent = bits.join(' · ');
}

// Быстрая палитра — это обычная краска: цвет, матовая поверхность, без узора.
UI.renderSwatches($('quick-mats'), (hex) => setMaterial({
  color: UI.hexToRgb(hex),
  pattern: { id: 'none' },
  roughness: 0.9, metalness: 0, opacity: 1,
  name: () => t('mat.chipName', hex.toUpperCase()),
}));

/* ── Слои ──────────────────────────────────────────────────────── */

function syncLayers() {
  const L = refLayers() || [];
  const слои = (id) => L.map((x, i) => ({ L: x, i })).filter(({ L: x }) => !x.slot && x.variant === id);
  UI.renderMapTree($('map-tree'), {
    maps: state.variants.map((v) => ({
      id: v.id, name: имяВарианта(v), count: слои(v.id).length,
      on: v.id === state.activeVariant, open: state.mapsOpen.has(v.id),
      drawThumb: (c) => нарисоватьМиниатюру(v.id, c),
    })),
    layersOf: слои,
    activeIndex: state.activeLayer,
  }, {
    onMap: (id) => { if (id !== state.activeVariant) включитьВариант(id); },
    onToggle: (id) => { if (state.mapsOpen.has(id)) state.mapsOpen.delete(id); else state.mapsOpen.add(id); syncLayers(); },
    onRename: renameVariant,
    onDelete: state.variants.length > 1 ? removeVariant : null,
    onSelect: (i) => {
      // Слой другой развёртки — сперва показать её.
      if (L[i].variant !== state.activeVariant) включитьВариант(L[i].variant, { тихо: true });
      setActiveLayer(i);
      viewport.syncTransparency(); drawUVRows(); refreshUV();
    },
    onToggleVisible: (i) => показатьСлой(i, !refLayers()[i].visible),
    onRenameLayer: назватьСлой,
  });

  $('layer-count').textContent = state.variants.length > 1 ? String(state.variants.length) : '';
  const cur = L[state.activeLayer];
  if (cur) {
    $('layer-opacity').value = Math.round(cur.opacity * 100);
    $('layer-opacity-val').textContent = Math.round(cur.opacity * 100) + '%';
    $('layer-blend').value = cur.blend;
  }
}

$('btn-layer-add').addEventListener('click', addLayer);
$('btn-layer-del').addEventListener('click', removeLayer);
$('layer-opacity').addEventListener('input', (e) => {
  $('layer-opacity-val').textContent = e.target.value + '%';
  свойстваСлоя(state.activeLayer, { opacity: +e.target.value / 100 });
});
/** Прозрачность и наложение слоя — у всех мешей сразу. */
function свойстваСлоя(i, { opacity, blend }) {
  eachTarget((t) => {
    const L = t.layers[i];
    if (opacity !== undefined) L.opacity = opacity;
    if (blend !== undefined) L.blend = blend;
    t.compositeRect(null);
  });
  if (targets.size) state.unsaved = true;
  scheduleUV();
}
function setBlend(v) {
  свойстваСлоя(state.activeLayer, { blend: v });
  $('layer-blend').value = v;
}
function currentBlend() {
  const L = refLayers();
  return L ? L[state.activeLayer].blend : 'normal';
}
$('layer-blend').addEventListener('change', (e) => setBlend(e.target.value));

/* ── История ───────────────────────────────────────────────────── */

// Отмена, возврат и переход по истории — тоже изменения: файл проекта прежний.
history.onChange = () => { state.unsaved = true; renderHistory(); syncHistoryButtons(); viewport.syncTransparency(); refreshUV(); if (state.face) { syncFace(); syncLayers(); } };

function renderHistory() {
  const list = $('history-list');
  list.innerHTML = '';

  const row = (label, idx) => {
    const d = document.createElement('div');
    d.className = 'hist' + (idx === history.index ? ' current' : (idx > history.index ? ' future' : ''));
    d.innerHTML = '<span class="dot"></span>';
    const t = document.createElement('span');
    t.className = 't';
    t.textContent = label;
    d.appendChild(t);
    d.addEventListener('click', () => history.goto(idx));
    list.appendChild(d);
  };

  row(t('hist.start'), -1);
  history.entries.forEach((e, i) => row(`${i + 1}. ${t(e.label)}`, i));

  $('history-count').textContent = history.entries.length ? String(history.entries.length) : '';
  const cur = list.querySelector('.hist.current');
  if (cur) cur.scrollIntoView({ block: 'nearest' });
}

function syncHistoryButtons() {
  for (const id of ['btn-undo', 'btn-hist-undo']) $(id).disabled = !history.canUndo;
  for (const id of ['btn-redo', 'btn-hist-redo']) $(id).disabled = !history.canRedo;
}
$('btn-undo').addEventListener('click', () => history.undo());
$('btn-redo').addEventListener('click', () => history.redo());
$('btn-hist-undo').addEventListener('click', () => history.undo());
$('btn-hist-redo').addEventListener('click', () => history.redo());

/* ── Развёртка ─────────────────────────────────────────────────── */

function setUVOpen(open) {
  state.uvOpen = open;
  if (!open) открытаЧасть = null;      // закрыли — в следующий раз откроется меш целиком
  syncUVList();
  app.classList.toggle('uv-open', open);
  savePrefs({ uvOpen: open });
  if (open) {
    requestAnimationFrame(() => { uvEditor.resize(); refreshUV(); });
  }
  viewport.resize();
  drawDecal();
}

$('uv-close').addEventListener('click', () => setUVOpen(false));
$('uv-fit').addEventListener('click', () => { uvEditor.fit(); uvEditor.draw(); });
$('uv-wire').addEventListener('change', (e) => setShowWire(e.target.checked));
$('uv-preview-wire').addEventListener('change', (e) => setShowWire(e.target.checked));
$('btn-uv-open').addEventListener('click', (e) => { e.stopPropagation(); setUVOpen(true); });

let uvPending = false;
function scheduleUV() {
  if (uvPending) return;
  uvPending = true;
  requestAnimationFrame(() => { uvPending = false; refreshUV(); });
}
let мешПодсветкиUV = null;
function refreshUV() {
  drawUVRow(activeMesh);
  if (!state.uvOpen) return;
  uvEditor.setTarget(activeTarget(), activeMesh?.userData.paintCache);
  // Подсветка зон — по показанному мешу; пересчёт только при его смене:
  // refreshUV зовётся каждый кадр мазка.
  if (мешПодсветкиUV !== activeMesh) {
    мешПодсветкиUV = activeMesh;
    uvEditor.setHighlight(activeMesh ? подсвеченныеГрани(activeMesh) : null);
  }
  $('uv-mesh').textContent = activeMesh?.name ? `· ${activeMesh.name}` : '';
}

/* ── Список развёрток ──────────────────────────────────────────── */

/** Короткий создатель элемента: в этом файле `el` занят вьюпортом. */
function элемент(тег, класс, текст) {
  const у = document.createElement(тег);
  if (класс) у.className = класс;
  if (текст != null) у.textContent = текст;
  return у;
}

// Карта меша → строка списка: по ней перерисовывается только нужная,
// а не весь список. За мазок это происходит десятки раз.
const uvRows = new Map();
/** Строки частей меша — лица и зон — под строкой меша: { mesh, part, row, canvas }. */
let uvPartRows = [];
/** Какая часть открыта в развёртке: 'face', объект зоны или null — меш целиком. */
let открытаЧасть = null;

/**
 * Список развёрток модели — по карте на меш.
 *
 * У составной модели каждый объект несёт свою развёртку, и одной карточкой
 * их не показать: непонятно, чья она. Список делает выбор явным, а заодно
 * заменяет кнопку «Развёртка» — щелчок по строке открывает нужную карту.
 */
function renderUVList() {
  const box = $('uv-list');
  box.textContent = '';
  uvRows.clear();
  uvPartRows = [];

  if (!viewport.paintables.length) {
    box.appendChild(элемент('div', 'uv-empty', t('uv.none')));
    $('btn-uv-rebuild').hidden = true;
    return;
  }

  for (const { mesh, cache } of viewport.paintables) {
    const row = элемент('button', 'uv-row');
    const thumb = элемент('div', 'uv-thumb');
    const canvas = document.createElement('canvas');
    thumb.appendChild(canvas);
    const info = элемент('div', 'uv-row-info');
    // Имя меша не переводится: оно уходит в файл и в списки 3D-редакторов.
    const мета = элемент('div', 'uv-row-meta', t('uv.rowTris', cache.triCount));
    if ((cache.overlap || 0) > OVERLAP_LIMIT) {
      мета.append(' · ', элемент('span', 'uv-overlap', t('uv.rowOverlap', Math.round(cache.overlap * 100))));
    }
    info.append(элемент('div', 'uv-row-name', mesh.name || t('model.unnamed')), мета);
    row.append(thumb, info);
    row.addEventListener('click', () => {
      // Открыта была часть этого меша — показать меш целиком.
      if (открытаЧасть != null && activeMesh === mesh) {
        открытаЧасть = null;
        state.zoneCurrent = null;
        clearSelection();
        syncZones();
        setActiveMesh(mesh);
        setUVOpen(true);
        requestAnimationFrame(() => { uvEditor.fit(); uvEditor.draw(); });
        return;
      }
      // Щелчок по уже открытой развёртке закрывает её — как переключатель.
      if (activeMesh === mesh && state.uvOpen) { setUVOpen(false); return; }
      setActiveMesh(mesh);
      setUVOpen(true);
    });
    box.appendChild(row);
    uvRows.set(mesh, { row, canvas });
    for (const part of частиМеша(mesh)) box.appendChild(строкаЧасти(mesh, part));
  }
  // Видна всегда, пока есть что перестраивать; красная — при наложении.
  $('btn-uv-rebuild').hidden = !viewport.paintables.length;
  $('btn-uv-rebuild').classList.toggle('warn', мешиСНаложением().length > 0);
  syncUVList();
}

/**
 * Части меша для списка развёрток: лицо (выделенными гранями) и зоны — в
 * выгрузке они уходят своими примитивами, и в списке видны так же, как
 * отдельные меши выгруженного GLB. Часть на весь меш — это сам меш.
 */
function частиМеша(mesh) {
  const части = [];
  const весь = (tris) => tris.every((v) => v);
  if (state.face?.mesh === mesh && !весь(state.face.tris)) части.push({ id: 'face', name: 'Face', tris: state.face.tris, лицо: true });
  for (const z of state.zones) if (z.mesh === mesh && !весь(z.tris)) части.push({ id: z, name: z.name, tris: z.tris });
  return части;
}

/** Номер части в панели «Зоны»: 'face' или номер зоны. */
const номерЧасти = (part) => (part.id === 'face' ? 'face' : state.zones.indexOf(part.id));

/** Строка части: миниатюра её развёртки, имя, граней. Щелчок — развёртка части. */
function строкаЧасти(mesh, part) {
  const row = элемент('button', 'uv-row uv-part');
  const thumb = элемент('div', 'uv-thumb');
  const canvas = document.createElement('canvas');
  thumb.appendChild(canvas);
  const info = элемент('div', 'uv-row-info');
  const мета = part.лицо ? `${t('zones.faceTag')} · ${t('uv.rowTris', countTris(part.tris))}` : t('uv.rowTris', countTris(part.tris));
  info.append(элемент('div', 'uv-row-name', part.name), элемент('div', 'uv-row-meta', мета));
  row.append(thumb, info);
  row.title = t('tip.uvPart');
  row.addEventListener('click', () => {
    const k = номерЧасти(part);
    if (k === -1) return;
    // Щелчок по открытой части закрывает развёртку — как у строки меша.
    if (state.uvOpen && activeMesh === mesh && открытаЧасть === part.id) { setUVOpen(false); return; }
    setActiveMesh(mesh);
    открытаЧасть = part.id;
    выбратьЗону(k);                 // грани части выделены: кисть красит только их
    setUVOpen(true);
    // После того как редактор встанет на меш (setUVOpen перерисовывает в
    // следующем кадре) — приблизить острова части.
    requestAnimationFrame(() => {
      const r = UI.trisUVBox(mesh.userData.paintCache, part.tris);
      if (r) uvEditor.fitRect(r.u0, r.v0, r.u1, r.v1);
    });
  });
  uvPartRows.push({ mesh, part, row, canvas });
  return row;
}

/** Подсветить строку активного меша и обновить её карту. */
function syncUVList() {
  // Открыта часть — подсвечена её строка, а не строка меша.
  if (открытаЧасть && !uvPartRows.some((p) => p.part.id === открытаЧасть && p.mesh === activeMesh)) открытаЧасть = null;
  const частьОткрыта = открытаЧасть != null;
  for (const [mesh, { row }] of uvRows) {
    row.classList.toggle('on', mesh === activeMesh && !частьОткрыта);
    row.classList.toggle('open', mesh === activeMesh && state.uvOpen && !частьОткрыта);
  }
  for (const { mesh, part, row } of uvPartRows) {
    const эта = mesh === activeMesh && открытаЧасть === part.id;
    row.classList.toggle('on', эта);
    row.classList.toggle('open', эта && state.uvOpen);
  }
  // Выгружается только выделенная (открытая) развёртка — нет её, нечего и
  // выгружать.
  $('btn-uv-png').disabled = !(state.uvOpen && activeMesh && targets.get(activeMesh));
  drawUVRow(activeMesh);
}

/** Перерисовать карту одной строки. Без меша — ничего не делаем. */
function drawUVRow(mesh) {
  const row = mesh && uvRows.get(mesh);
  if (!row) return;
  UI.drawUVPreview(row.canvas, targets.get(mesh), mesh.userData.paintCache, state.showWire);
  for (const p of uvPartRows) {
    if (p.mesh === mesh) UI.drawZonePreview(p.canvas, targets.get(mesh), mesh.userData.paintCache, p.part.tris, state.showWire);
  }
}

/** Перерисовать карты всех строк — после загрузки и при смене сетки. */
function drawUVRows() {
  for (const [mesh] of uvRows) drawUVRow(mesh);
}

function setShowWire(on) {
  state.showWire = on;
  $('uv-wire').checked = on;
  $('uv-preview-wire').checked = on;
  drawUVRows();
  uvEditor.setShowWire(on);
  refreshUV();
}

/* Сплиттер — ширина панели развёртки */
$('splitter').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const panes = $('panes');
  const sp = $('splitter');
  sp.setPointerCapture(e.pointerId);
  sp.classList.add('dragging');

  const onMove = (ev) => {
    const r = panes.getBoundingClientRect();
    const pct = Math.max(18, Math.min(80, ((r.right - ev.clientX) / r.width) * 100));
    document.documentElement.style.setProperty('--uv-width', pct + '%');
    viewport.resize();
    uvEditor.resize();
  };
  const onUp = () => {
    sp.classList.remove('dragging');
    sp.removeEventListener('pointermove', onMove);
    sp.removeEventListener('pointerup', onUp);
    savePrefs({ uvWidth: getComputedStyle(document.documentElement).getPropertyValue('--uv-width') });
  };
  sp.addEventListener('pointermove', onMove);
  sp.addEventListener('pointerup', onUp);
});

/* ── Вид: оверлей, куб ориентации, список видов ────────────────── */

// Куб показывает, с какой стороны смотрит камера, и сам служит переключателем:
// грань — осевой вид, ребро — под 45°, угол — изометрия.
const viewCube = new ViewCube($('viewcube-host'), {
  onPick: (dir) => { viewport.setViewDirection(dir); syncViewUI(); },
  onOrbit: (dx, dy) => { viewport.orbitBy(dx, dy); syncViewUI(); },
});
viewport.afterRender = () => viewCube.sync(viewport.camera);

/**
 * Точка, вокруг которой вращается и приближается вид.
 * @param {'world'|'local'|'camera'} mode
 */
function setPivot(mode) {
  state.pivot = mode;
  viewport.setPivotMode(mode);
  document.querySelectorAll('#pivot-seg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.pivot === mode);
  });
  savePrefs({ pivot: mode });
}

document.querySelectorAll('#pivot-seg button').forEach((b) => {
  b.addEventListener('click', () => setPivot(b.dataset.pivot));
});

function applyView(name) { viewport.setView(name); syncViewUI(); }

function setProjection(kind) { viewport.setProjection(kind); syncViewUI(); }

/**
 * Показ модели — как строка вида в 3DModelist. Глина и нормали подменяют
 * материал покраски целиком; сетка кладёт рёбра поверх покраски; «Без
 * света» — та же покраска без светотени.
 */
function applyShading() {
  const m = state.viewMode;
  viewport.setDisplayMode(m === 'clay' || m === 'normals' ? m : state.unlit ? 'flat' : 'material');
  viewport.setVerticesVisible(m === 'wire');
  viewport.setFacets(state.facets);
  syncViewUI();
}
function setViewMode(mode) { state.viewMode = mode; applyShading(); }
function setUnlit(on) { state.unlit = on; applyShading(); }
function setFacets(on) { state.facets = on; savePrefs({ facets: on }); applyShading(); }

function setLight(patch) {
  Object.assign(state.light, patch);
  viewport.setLight(state.light);
  savePrefs({ light: state.light });
  syncLightUI();
}
function setSpin(on) { viewport.setSpin(on); syncLightUI(); }

function syncLightUI() {
  const L = state.light;
  $('light-power').value = L.power;
  $('light-power-val').textContent = Math.round(L.power * 100) + '%';
  $('light-angle').value = L.angle;
  $('light-angle-val').textContent = L.angle + '°';
  $('light-spin').checked = viewport.spin;
  $('light-unlit').checked = state.unlit;
}

function setGrid(on) { state.grid = on; viewport.setGridVisible(on); syncViewUI(); }


const lightPop = $('light-pop');
function syncViewUI() {
  const cur = viewport.currentViewName();
  document.querySelectorAll('#view-flyout button').forEach((b) => {
    // «3/4» не подсвечиваем по совпадению: любой свободный разворот тоже
    // «не осевой», и кнопка горела бы всё время.
    b.classList.toggle('on', cur !== 'user' && b.dataset.view === cur);
  });
  $('ov-proj').classList.toggle('on', viewport.projection === 'ortho');
  $('ov-grid').classList.toggle('on', state.grid);
  document.querySelectorAll('#view-mode button').forEach((b) => b.classList.toggle('on', b.dataset.mode === state.viewMode));
  $('vm-facets').classList.toggle('on', state.facets);
  $('ov-light').classList.toggle('on', lightPop.classList.contains('open'));
  syncLightUI();
}

const flyout = $('view-flyout');
function closeFlyout() { flyout.classList.remove('open'); $('ov-views').classList.remove('on'); }

$('ov-views').addEventListener('click', () => {
  closePoseFlyout();
  closeLightPop();
  const open = flyout.classList.toggle('open');
  $('ov-views').classList.toggle('on', open);
});
document.addEventListener('pointerdown', (e) => {
  if (!flyout.classList.contains('open')) return;
  if (inside(flyout, e.target) || inside($('ov-views'), e.target)) return;
  closeFlyout();
});
document.querySelectorAll('#view-flyout button').forEach((b) => {
  b.addEventListener('click', () => { applyView(b.dataset.view); closeFlyout(); });
});

/* ── Положение модели ──────────────────────────────────────────── */

/*
 * Модель при открытии всегда встаёт на пол в центр мира. Поворот — «где
 * перед, где верх» — задаёт человек: в файле этого нет. Заданное
 * запоминается по модели (имя + размер, как у недавних), и в следующий раз
 * она открывается уже стоящей как надо.
 */
let modelKey = 'dragon';
const POSES = 'paint-tool.poses';
function loadPoses() {
  try { return JSON.parse(localStorage.getItem(POSES) || '{}'); } catch { return {}; }
}
function savePose(q) {
  const все = loadPoses();
  const как_в_файле = Math.abs(q[3]) > 0.999999;          // поворота нет
  if (как_в_файле) delete все[modelKey]; else все[modelKey] = q;
  try { localStorage.setItem(POSES, JSON.stringify(все)); } catch { /* приватный режим */ }
}

/**
 * Поменять положение модели. После поворота модель заново ставится на пол,
 * камера — на вид «спереди» (или прежний ракурс для поворотов на 90°), и
 * модель вписывается в кадр.
 */
function applyPose(что) {
  if (!viewport.model) return;
  let q;
  if (что === 'front') q = viewport.poseFrontFromCamera();
  else if (что === 'up') q = viewport.poseUpFromCamera();
  else if (что === 'left') q = viewport.poseTurn(90);
  else if (что === 'right') q = viewport.poseTurn(-90);
  else q = viewport.setPose(null);
  savePose(q);
  state.unsaved = true;       // положение хранится и в проекте
  if (что === 'front' || что === 'up') viewport.setView('front');
  viewport.frameModel(true);
  syncViewUI();
  syncPoseUI();
  syncModelInfo();
  setStatusHint(t(что === 'reset' ? 'status.poseReset' : 'status.poseSet'));
}

/**
 * Модель открыта из файла — любым путём: диалогом, перетаскиванием, из
 * недавних.
 *
 * 🔴 Начальный экран закрываем здесь, а не в местах вызова: кнопка «Открыть
 * модель» на нём только зовёт диалог, файл приходит в общий обработчик, и
 * экран оставался висеть поверх открытой модели.
 */
function модельОткрыта() {
  welcome.hide();
  // Положение ещё не задавали — подсказать, где это делается: перед модели в
  // файле не записан, и без подсказки кнопку не найти.
  if (!loadPoses()[modelKey]) показатьПодсказкуПоложения();
}

let таймерПодсказки = 0;
function показатьПодсказкуПоложения() {
  const п = $('pose-callout');
  п.classList.add('on');
  $('ov-pose').classList.add('hint');
  clearTimeout(таймерПодсказки);
  таймерПодсказки = setTimeout(спрятатьПодсказкуПоложения, 9000);
}
function спрятатьПодсказкуПоложения() {
  clearTimeout(таймерПодсказки);
  $('pose-callout').classList.remove('on');
  $('ov-pose').classList.remove('hint');
}
$('pose-callout').addEventListener('click', () => {
  спрятатьПодсказкуПоложения();
  $('ov-pose').click();
});

function syncPoseUI() {
  const повёрнута = Math.abs(viewport.pose()[3]) < 0.999999;
  $('ov-pose').classList.toggle('changed', повёрнута);
}

const poseFlyout = $('pose-flyout');
function closePoseFlyout() { poseFlyout.classList.remove('open'); $('ov-pose').classList.remove('on'); }
$('ov-pose').addEventListener('click', () => {
  closeFlyout();
  closeLightPop();
  спрятатьПодсказкуПоложения();
  const open = poseFlyout.classList.toggle('open');
  $('ov-pose').classList.toggle('on', open);
});
document.addEventListener('pointerdown', (e) => {
  if (!poseFlyout.classList.contains('open')) return;
  if (inside(poseFlyout, e.target) || inside($('ov-pose'), e.target)) return;
  closePoseFlyout();
});
poseFlyout.querySelectorAll('button').forEach((b) => {
  b.addEventListener('click', () => { applyPose(b.dataset.pose); closePoseFlyout(); });
});

$('ov-center').addEventListener('click', () => viewport.centerCamera());
$('ov-frame').addEventListener('click', () => viewport.centerCamera());
$('ov-proj').addEventListener('click', () => setProjection(viewport.projection === 'ortho' ? 'persp' : 'ortho'));
$('ov-grid').addEventListener('click', () => setGrid(!state.grid));
document.querySelectorAll('#view-mode button').forEach((b) => {
  b.addEventListener('click', () => setViewMode(b.dataset.mode));
});
$('vm-facets').addEventListener('click', () => setFacets(!state.facets));

/* ── Свет: окошко у кнопки колонки ─────────────────────────────── */

function closeLightPop() { lightPop.classList.remove('open'); $('ov-light').classList.remove('on'); }
$('ov-light').addEventListener('click', () => {
  closeFlyout();
  closePoseFlyout();
  const open = lightPop.classList.toggle('open');
  $('ov-light').classList.toggle('on', open);
});
document.addEventListener('pointerdown', (e) => {
  if (!lightPop.classList.contains('open')) return;
  if (inside(lightPop, e.target) || inside($('ov-light'), e.target)) return;
  closeLightPop();
});
$('light-power').addEventListener('input', (e) => setLight({ power: Number(e.target.value) }));
$('light-angle').addEventListener('input', (e) => setLight({ angle: Number(e.target.value) }));
$('light-spin').addEventListener('change', (e) => setSpin(e.target.checked));
$('light-unlit').addEventListener('change', (e) => setUnlit(e.target.checked));
$('light-reset').addEventListener('click', () => setLight({ power: 1, angle: 0 }));

/* ── Панели ────────────────────────────────────────────────────── */

function togglePanel(cls, btn) {
  const off = app.classList.toggle(cls);
  btn.classList.toggle('on', !off);
  savePrefs({ [cls]: off });
  viewport.resize();
  if (state.uvOpen) uvEditor.resize();
}
$('btn-tools-toggle').addEventListener('click', () => togglePanel('no-tools', $('btn-tools-toggle')));

/* Вторая колонка (развёртки и слои, UV объектов) сворачивается в полоску
   значков, как панели Photoshop; значок раздела разворачивает её и
   прокручивает к разделу. */
function свернутьДок(on) {
  app.classList.toggle('dock-min', on);
  savePrefs({ dockMin: on });
  viewport.resize();
  if (state.uvOpen) uvEditor.resize();
}
$('dock-toggle').addEventListener('click', () => свернутьДок(!app.classList.contains('dock-min')));
document.querySelectorAll('.dock-icon').forEach((b) => b.addEventListener('click', () => {
  свернутьДок(false);
  const раздел = document.querySelector(`#dock-body [data-key="${b.dataset.dock}"]`);
  if (раздел) { раздел.dataset.open = '1'; раздел.scrollIntoView({ block: 'start' }); }
}));
if (loadPrefs().dockMin) app.classList.add('dock-min');
$('btn-side-toggle').addEventListener('click', () => togglePanel('no-side', $('btn-side-toggle')));

function toggleAllPanels() {
  const hide = !app.classList.contains('no-side');
  app.classList.toggle('no-side', hide);
  app.classList.toggle('no-tools', hide);
  $('btn-side-toggle').classList.toggle('on', !hide);
  $('btn-tools-toggle').classList.toggle('on', !hide);
  savePrefs({ 'no-side': hide, 'no-tools': hide });
  viewport.resize();
  if (state.uvOpen) uvEditor.resize();
}

/* Ширина правой панели тянется за ручку */
$('side-splitter').addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const sp = $('side-splitter');
  try { sp.setPointerCapture(e.pointerId); } catch { /* не беда */ }
  sp.classList.add('dragging');

  const onMove = (ev) => {
    // Указатель меряется в пикселях экрана, а ширина панели живёт под
    // масштабом интерфейса — переводим.
    const w = Math.max(190, Math.min(560, (window.innerWidth - ev.clientX) / uiScale()));
    document.documentElement.style.setProperty('--side-w', w + 'px');
    viewport.resize();
    if (state.uvOpen) uvEditor.resize();
    refreshUV();
  };
  const onUp = () => {
    sp.classList.remove('dragging');
    sp.removeEventListener('pointermove', onMove);
    sp.removeEventListener('pointerup', onUp);
    savePrefs({ sideWidth: getComputedStyle(document.documentElement).getPropertyValue('--side-w').trim() });
  };
  sp.addEventListener('pointermove', onMove);
  sp.addEventListener('pointerup', onUp);
});

/* ── Окна кистей и материалов ──────────────────────────────────── */

const brushModal = createBrushModal({
  getBrush: () => state.brush,
  setBrush: (patch) => { Object.assign(state.brush, patch); syncBrushLabels(); },
  getColor: () => state.color,
  // Ползунок окна — в положениях, как и в боковой панели.
  getSizePos: () => UI.sizeToPos(state.sizePct, минКисти(), КИСТЬ_МАКС),
  setSizePos: (p) => { state.sizePct = UI.posToSize(p, минКисти(), КИСТЬ_МАКС); syncBrushLabels(); },
  sizeLabel: (p) => UI.formatSize((viewport.modelSize || 1) * UI.posToSize(p, минКисти(), КИСТЬ_МАКС) / 100),
});

const materialModal = createMaterialModal({
  getMaterial: () => ({
    color: state.color,
    color2: state.color2,
    pattern: state.pattern,
    texture: state.texture,
    opacity: state.opacity,
    roughness: state.roughness,
    metalness: state.metalness,
    name: имяМатериала(),
  }),
  setMaterial: (patch) => setMaterial(patch),
});

const helpModal = createHelpModal();

const saveAsModal = createSaveAsModal({ save: (формат) => saveAs(формат) });

const settingsModal = createSettingsModal({
  getLang,
  setLang,
  getTexSize: () => state.texSize,
  setTexSize: (v) => setTexSize(v),
  getUiScale: uiScale,
  setUiScale: (v) => setUiScale(v),
  getStartup: () => loadPrefs().showWelcome !== false,
  setStartup: (v) => savePrefs({ showWelcome: v }),
  getTheme: getThemePref,
  setTheme: setThemePref,
  version: APP_VERSION,
});

// Тема сменилась — холсты, нарисованные кодом, перерисовать в её цветах.
onThemeChange(() => {
  state.mapThumbs = new Map();
  drawUVRows();
  if (state.uvOpen) uvEditor.draw();
  syncFace();
  syncLayers();
  syncMaterialChip();
});

/* ── ИИ: инструменты для MCP ───────────────────────────────────── */

/** Приложенные картинки-образцы: видны рядом с моделью, живут в проекте. */
const референсы = createReferences({ host: $('panes'), onChange: () => { state.unsaved = true; } });

/**
 * Что страница даёт ИИ. Сервер живёт в оболочке Electron и зовёт
 * `window.__mcp.call(…)`; в браузере объект есть, но звать его некому.
 * Заливка ИИ — тот же `Stroke`, что у человека: шаг в истории, ⌘Z отменяет.
 */
function aiFill(mesh, set, material, layer) {
  return aiDraw([{ mesh, draw: (s) => s.fillTriangles(set) }], { material, layer, label: 'act.aiFill' }).entry;
}

/**
 * Любая правка ИИ в слое — одним шагом истории на все объекты.
 * @param {{mesh, tris?: Uint8Array, draw: (s: Stroke) => void}[]} части
 *   tris — за эти грани краска не выйдет
 * @returns {{entry: object|null, texels: number, touched: {mesh, tris: number[]}[], meshes: object[]}}
 *   touched — грани, чей центр закрашен: ими `find_patches` отличает задуманное
 */
function aiDraw(части, { mode = 'paint', material = null, layer, label }) {
  return отИИ(() => {
    const entries = [], touched = [], meshes = [];
    let texels = 0;
    for (const { mesh, tris, draw } of части) {
      const target = targets.get(mesh);
      const cache = mesh.userData.paintCache;
      if (!target || !cache) continue;
      const S = target.size;
      target.activeIndex = layer ?? state.activeLayer;
      const s = new Stroke(target, cache, { channel: 'rgba', mode, opacity: 1, ...(material || {}) });
      if (tris) {
        const m = trisMask(cache, S, tris);
        if (s.sel) for (let p = 0; p < m.length; p++) m[p] = Math.min(m[p], s.sel[p]);
        s.sel = m;
      }
      draw(s);
      const entry = s.end(label);
      target.activeIndex = state.activeLayer;
      if (!entry) continue;
      // Мазок мимо выделения след в накопителе оставляет, а краски не кладёт.
      let n = 0;
      for (let p = 0; p < s.acc.length; p++) if (s.acc[p] && (!s.sel || s.sel[p])) n++;
      if (!n) continue;
      const { uv, idx, triCount } = cache, грани = [];
      for (let k = 0; k < triCount; k++) {
        const a = idx[k * 3] * 2, b = idx[k * 3 + 1] * 2, c = idx[k * 3 + 2] * 2;
        const p = target._offsetUV((uv[a] + uv[b] + uv[c]) / 3, (uv[a + 1] + uv[b + 1] + uv[c + 1]) / 3);
        if (s.acc[p] >= 128 && (!s.sel || s.sel[p] >= 128)) грани.push(k);
      }
      entries.push(entry); touched.push({ mesh, tris: грани }); meshes.push({ mesh: mesh.name, texels: n });
      texels += n;
    }
    const entry = entries.length > 1 ? { label, group: entries } : entries[0] || null;
    if (entry) { entry.by = 'ai'; history.push(entry); state.painted = state.unsaved = true; }
    viewport.syncTransparency();
    refreshUV();
    for (const { mesh } of touched) drawUVRow(mesh);
    return { entry, texels, touched, meshes };
  });
}

/** Какое выделение сейчас и чьё: доля текселей и грани, попавшие в него центром. */
function выделениеДляИИ() {
  if (!hasSelection()) return null;
  let грани = 0;
  for (const [mesh, tg] of targets) {
    const { uv, idx, triCount } = mesh.userData.paintCache;
    for (let k = 0; k < triCount; k++) {
      const a = idx[k * 3] * 2, b = idx[k * 3 + 1] * 2, c = idx[k * 3 + 2] * 2;
      if (tg.selection[tg._offsetUV((uv[a] + uv[b] + uv[c]) / 3, (uv[a + 1] + uv[b + 1] + uv[c + 1]) / 3)] >= 128) грани++;
    }
  }
  return { by: выделил === 'ai' ? 'claude' : 'owner', triangles: грани };
}

/** Метров в текселе: у меша, а без него — у самого подробного. */
function метровВТекселе(mesh = null) {
  let w = Infinity;
  for (const { mesh: m, cache } of viewport.paintables) {
    if (mesh && m !== mesh) continue;
    const x = текселМира(m, cache, targets.get(m)?.size || 1024);
    if (x > 0 && x < w) w = x;
  }
  return Number.isFinite(w) ? w : 0;
}

/** Что мешает команде ИИ прямо сейчас — словами для ИИ; null — свободно. */
function чемЗанято({ замена = false, правка: меняет = false } = {}) {
  const b = busyState();
  if (b) return b.text || b.key;
  if (меняет || замена) {
    if (stroke || shapeDrag || lasso) return 'the owner is drawing right now';
    if (decal.face) return 'the owner is placing a picture on the face';
  }
  if (замена) {
    if (decal.quad) return 'the owner is placing a picture (Decal tool) that is not applied yet';
    if (pickerOpen()) return 'the owner has a file dialog open';
    if (levelmaker.busy()) return 'a LevelMaker job is being received or sent';
  }
  return null;
}

/** Открыть файл, который назвал ИИ: тем же путём, что и человек. */
async function открытьДляИИ({ name, bytes, path, companions = [] }, { проверить, имя = '' }) {
  const срез = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  const буфер = срез(bytes);
  const соседи = new Map(companions.map((f) => [f.name.toLowerCase(), срез(f.data)]));
  viewport.beforeReplace = проверить;
  let открылось;
  try { открылось = await openBuffer(буфер, name, соседи, path); } finally { viewport.beforeReplace = null; }
  if (!открылось) throw new Error(`Could not open ${name}: ${ошибкаОткрытия || 'unknown reason'}`);
  welcome.hide();
  if (имя) {
    // Имя проекта живёт с расширением, как у открытого файла: выгрузка его срезает.
    modelName = lastReport.name = `${имя}.${extensionOf(name)}`;
    syncStatusModel();
  }
  if (!isProject(name)) await rememberRecent(name, буфер, соседи);
}

/** Закрыть модель: окно остаётся пустым, как до открытия файла. */
function закрытьПроект() {
  viewport.onModelReplaced?.();
  cancelDecal();
  viewport.clearModel();
  buildTargets([]);
  modelKey = ''; modelName = ''; lastReport = null;
  спрятатьПодсказкуПоложения();
  перерисоватьПанели();
}

/** Записать проект туда, куда указала команда ИИ; дальше ⌘S пишет туда же. */
async function сохранитьДляИИ(записать) {
  return withBusy('busy.project', async () => {
    const { байты, сохранено } = await собратьДляЗаписи();
    const итог = await записать(байты);
    projectHandle = { id: итог.place };
    файлы.project = итог.path;
    сохранено();
    сообщитьОСохранении({ name: итог.name, parent: итог.parent, count: 1, reveal: итог.id });
    return итог;
  }, имяМодели());
}

/**
 * Новая версия той же модели в открытом проекте: скелет и клипы — из файла,
 * вся работа — прежняя. Сверка идёт до первой перемены: не та модель — проект
 * не тронут.
 * @returns {Promise<{report?: object}>} report — чем модели разошлись
 */
async function обновитьМодель({ name, bytes, path, companions = [] }) {
  const срез = (b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  return withBusy('busy.open', async () => {
    const новая = await parseModel(срез(bytes), name, companions.length ? new Map(companions.map((f) => [f.name.toLowerCase(), срез(f.data)])) : null);
    const сверка = await viewport.inFileSpace(() => matchModels(viewport.model, новая));
    if (!сверка.ok) return { report: сверка.report };

    busyNote('busy.prepare');
    остановитьРазговор();
    const было = { несохранено: { ...несохранено }, handle: projectHandle, файлы: { ...файлы }, имя: modelName, ключ: modelKey,
      меши: viewport.paintables.map((p) => p.mesh), glb: await viewport.inFileSpace(() => exportGeometryGLB(viewport.model)) };
    const работа = describeProject(описаниеРаботы());
    const meta = JSON.parse(JSON.stringify(работа.meta));
    const file = (п) => работа.files[п] || null;
    // Порядок мешей в новом файле может быть другим — описание следует за ним.
    const поНовому = (м) => {
      const куда = (i) => сверка.order.indexOf(i);
      return { ...м, meshes: сверка.order.map((i) => м.meshes[i]),
        ...(м.face ? { face: { ...м.face, mesh: куда(м.face.mesh) } } : {}),
        ...(м.zones ? { zones: м.zones.map((z) => ({ ...z, mesh: куда(z.mesh) })) } : {}) };
    };
    const поставить = (report, описание) => {
      report.name = было.имя;
      afterModelLoaded(report, было.ключ, meta.texSize);
      наложитьРаботу(описание, file);
      modelName = было.имя;
      projectHandle = было.handle;
      Object.assign(файлы, было.файлы);
      Object.assign(несохранено, было.несохранено);
      syncStatusModel();
    };
    try {
      поставить(viewport.setModel(новая, было.имя), поНовому(meta));
    } catch (err) {
      поставить(await viewport.loadFile(срез(было.glb), 'model.glb'), meta);
      throw err;
    }
    файлы.source = path;
    отИИ(() => { state.unsaved = true; });
    window.__mcp.moveKinds(viewport.paintables.map((p, i) => [было.меши[сверка.order[i]], p.mesh]));
    return {};
  }, name);
}

/** Выражения человека, на которых он разрешил рисовать ИИ, — до закрытия программы. */
const разрешено = new WeakSet();

window.__mcp = createMcpTools({
  viewport,
  targets,
  history,
  version: APP_VERSION,
  modelName: () => имяМодели(),
  projectName: () => имяМодели().replace(/\.[^.]+$/, '') || 'model',
  safeName: (имя) => safeName(имя) || 'model',
  files: () => ({ ...файлы }),
  unsaved: () => ({ ...несохранено }),
  revision: () => правка,
  busy: чемЗанято,
  report: () => lastReport,
  levelmaker: { active: () => levelmaker.active(), pending: () => levelmaker.pending(), model: () => levelmaker.model() },
  openFile: открытьДляИИ,
  closeProject: закрытьПроект,
  saveProject: сохранитьДляИИ,
  updateModel: обновитьМодель,
  parseModel,
  gameFiles: (основа) => withBusy('busy.save', () => файлыДляИгры(основа), `${основа}.glb`),
  saved: (итог) => сообщитьОСохранении({ name: итог.name, parent: итог.parent, count: итог.count || 1, reveal: итог.id }),
  activeLayer: () => state.activeLayer,
  layers: () => (refLayers() || []).map((L, i) => ({
    index: i, name: L.auto ? t('layers.name', L.auto) : L.name, visible: L.visible !== false,
  })),
  // То же с автором — для команд над слоями: своё от чужого.
  layersInfo: () => (refLayers() || []).map((L, i) => {
    const карта = state.variants.find((v) => v.id === L.variant);
    return {
      index: i, name: L.slot ? t('face.' + L.slot) : L.auto ? t('layers.name', L.auto) : L.name, visible: L.visible !== false,
      by: L.by === 'ai' ? 'claude' : 'owner', ...(L.by && L.touched ? { touchedByOwner: true } : {}),
      opacity: L.opacity, blend: L.blend,
      active: i === state.activeLayer, inActiveMap: слойВВарианте(L), map: карта ? имяВарианта(карта) : null,
      ...(L.slot ? { face: L.slot } : {}),
    };
  }),
  addLayer: (name) => отИИ(() => { addLayer(name); return state.activeLayer; }),
  setActiveLayer,
  renameLayer: (i, name) => отИИ(() => назватьСлой(i, name)),
  styleLayer: (i, свойства) => отИИ(() => { свойстваСлоя(i, свойства); viewport.syncTransparency(); syncLayers(); refreshUV(); }),
  showLayer: (i, vis) => отИИ(() => показатьСлой(i, vis)),
  removeLayer: (i) => отИИ(() => removeLayer(i)),
  fillTriangles: aiFill,
  draw: aiDraw,
  projectionFor,
  texelSize: метровВТекселе,
  textCanvas: (text, семья, краска) => {
    const f = семья === undefined ? FONTS[0] : FONTS.find((x) => x.name.toLowerCase() === String(семья).toLowerCase());
    if (!f) throw new Error(`No font "${семья}". Fonts: ${FONTS.map((x) => x.name).join(', ')}.`);
    return { canvas: textCanvas(text, 192, f.name, краска), px: 192 };
  },
  selection: выделениеДляИИ,
  trisMask: (mesh, set) => trisMask(mesh.userData.paintCache, targets.get(mesh).size, set),
  select: (fresh, mode) => отИИ(() => applySelection(fresh, mode)),
  selectAll: () => отИИ(selectAll),
  selectInvert: () => отИИ(invertSelection),
  selectClear: () => отИИ(clearSelection),
  undo: () => отИИ(() => history.undo()),
  redo: () => отИИ(() => history.redo()),
  references: { list: () => референсы.list(), get: (i) => референсы.get(i) },
  addReferences: async (картинки) => {
    const итог = await референсы.add(картинки.map((f) => ({ name: f.name, bytes: new Uint8Array(f.bytes) })), 'ai');
    if (итог.added.length) отИИ(() => { state.unsaved = true; });
    return итог;
  },
  face: () => {
    const f = state.face;
    if (!f) return null;
    const drawn = Object.fromEntries(SLOTS.map((slot) => [slot, нарисованные(slot)]));
    return {
      mesh: f.mesh, tris: f.tris, materialName: f.materialName, mouth: f.mouth, by: f.by === 'ai' ? 'claude' : 'owner',
      shown: { ...(state.talk?.было || f.shown) }, drawn,
      list: f.list.map(({ slot, id, by, touched }) => ({ part: slot, name: id, drawn: drawn[slot].includes(id), by: by === 'ai' ? 'claude' : 'owner', ...(by && touched ? { touchedByOwner: true } : {}) })),
    };
  },
  faceMaterials: () => [...new Set(материалыМодели().map((м) => м.name))],
  faceMaterial: (имя) => материалыМодели().find((x) => x.name.toLowerCase() === String(имя).toLowerCase()) || null,
  setFace: (mesh, tris, материал) => отИИ(() => задатьЛицо(mesh, tris, материал ? 'material' : 'select', материал)),
  faceMouth: (on) => отИИ(() => включитьРот(on)),
  removeFace: () => отИИ(() => { убратьЛицо(true); панелиЛица(); }),
  expressionId: (имя) => idВыражения(имя),
  expressionTitle: (slot, id) => `${t('face.' + slot)} · ${имяВыражения(id)}`,
  editExpression: (slot, id, из = null) => отИИ(() => {
    добавитьВыражение(slot, id);
    // Сюда доходят, только когда рисовать можно: своё, пустое или с «да» человека.
    разрешено.add(state.face.list.find((x) => x.slot === slot && x.id === id));
    if (из == null) return;
    // Копия — шаг истории, как картинка: отмена оставляет строку пустой.
    const c = state.face.exprs[slot].get(из);
    положитьВырезку(slot, c);
    шагЛица('act.aiExprCopy', slot, id, null, c);
    history.entries[history.index].by = 'ai';
    state.painted = state.unsaved = true;
    viewport.syncTransparency(); syncFace(); drawUVRow(state.face.mesh); refreshUV();
  }),
  deleteExpression: (slot, id) => отИИ(() => удалитьВыражение(slot, id, { тихо: true })),
  /** Готов ли слой лица к покраске; нет — ошибка с тем, что сделать. */
  faceReady: (slot) => {
    остановитьРазговор();
    const id = state.face?.shown[slot];
    if (id == null) throw new Error(`The layer is the "${slot}" part of the face, but none of its expressions is shown. Call edit_expression {part:"${slot}", name} first, or choose an ordinary layer with set_active_layer.`);
    if (slot === 'mouth' && !state.face.mouth) throw new Error('The mouth is turned off for this face. Turn it on with set_face {mouth:true}.');
    const с = state.face.list.find((x) => x.slot === slot && x.id === id);
    if (!с) return;
    if (!нарисованные(slot).includes(id)) { с.by = 'ai'; delete с.touched; return; }   // пусто: рисует ИИ — его и будет
    if ((с.by !== 'ai' || с.touched) && !разрешено.has(с)) {
      throw new Error(`The shown expression ${slot} "${id}" was drawn by the owner. Nothing was painted. Ask the owner, then call edit_expression with replace_owner:true, or start a new expression.`);
    }
  },
  /** Показать выражения по очереди и вернуть лицо как было. `дело` — без ожиданий. */
  withExpressions: (дело) => {
    остановитьРазговор();
    const было = снимокЛица();
    const рот = было.mouth ?? нарисованные('mouth')[0] ?? null, глаза = было.eyes ?? нарисованные('eyes')[0] ?? null;
    try {
      return дело((slot, id) => {
        const надо = slot === 'full' ? { full: id, eyes: null, mouth: null } : { full: null, eyes: глаза, mouth: рот, [slot]: id };
        for (const s of SLOTS) показатьВыражение(s, надо[s], { тихо: true });
      });
    } finally { вернутьЛицо(было); }
  },
  // Свет и эффекты вида: показ, не работа — несохранённым не считаются.
  look: () => {
    const эффект = Object.keys(EFFECTS).find((x) => EFFECTS[x].obj().enabled);
    const { enabled, ...настройки } = эффект ? effectSettings(эффект) : {};
    return { light: { ...state.light, unlit: state.unlit }, effect: эффект ? { effect: эффект, ...настройки } : { effect: 'none' } };
  },
  setLight: (patch, unlit) => {
    if (Object.keys(patch).length) setLight(patch);
    if (typeof unlit === 'boolean') { setUnlit(unlit); syncLightUI(); }
  },
  setEffect: (эффект, настройки) => {
    if (эффект === 'none') { for (const x of Object.keys(EFFECTS)) if (EFFECTS[x].obj().enabled) setEffect(x, { enabled: false }); }
    else setEffect(эффект, { ...настройки, enabled: true });
  },
  zones: () => state.zones,
  takenNames: занятыеИмена,
  setZone: (имя, mesh, tris, прежняя) => отИИ(() => {
    const z = прежняя || { eye: false, by: 'ai' };
    Object.assign(z, { name: имя, mesh, tris });
    const ушли = отнятьУЗон(mesh, tris, z);
    if (!прежняя) state.zones.push(z);
    state.unsaved = true;
    syncZones(); syncZoneHighlight();
    return ушли;
  }),
  removeZone: (z) => отИИ(() => {
    const выбрана = state.zones[state.zoneCurrent];
    state.zones = state.zones.filter((x) => x !== z);
    if (typeof state.zoneCurrent === 'number') state.zoneCurrent = выбрана === z ? null : state.zones.indexOf(выбрана);
    state.unsaved = true;
    syncZones(); syncZoneHighlight();
  }),
  // Строка «Claude: …» — дольше обычной подсказки: человек смотрит на модель.
  say: (ключ, ...значения) => setStatusHint(t('mcp.say', t(ключ, ...значения)), 6000),
});

/* ── Эффекты вида ──────────────────────────────────────────────── */

/**
 * Эффекты меняют только показ: покраска, карты и файлы прежние. Каждый
 * описан данными — где живёт, какие у него настройки и их пределы; окно,
 * меню и запоминание строятся по описанию.
 *
 * Включён всегда один: пиксель-арт поверх аниме — отдельная задача, а два
 * эффекта, молча перебивающие друг друга, путают.
 *
 * Настройки помнятся между запусками — это вкус человека, а не свойство
 * модели. А сам эффект при запуске выключен: модель, открывшаяся квадратами
 * или контуром без видимой причины, выглядит поломкой.
 */
const EFFECTS = {
  pixelArt: {
    obj: () => viewport.pixelArt,
    title: 'fx.pixelTitle', menu: 'fx.pixel', menuSettings: 'fx.pixelSettings',
    rows: [
      { kind: 'range', key: 'size', label: 'fx.size', min: 2, max: 24, fmt: (v) => v + ' px' },
      // Уровней на канал, а показываем число цветов — так понятнее: 4
      // уровня — это 64 цвета. Крайнее правое положение — «все».
      { kind: 'range', key: 'levels', label: 'fx.colors', min: 2, max: LEVELS_OFF,
        fmt: (v) => (v >= LEVELS_OFF ? t('fx.colorsAll') : String(v ** 3)) },
      { kind: 'check', key: 'outline', label: 'fx.outline' },
    ],
  },
  anime: {
    obj: () => viewport.anime,
    title: 'fx.animeTitle', menu: 'fx.anime', menuSettings: 'fx.animeSettings',
    rows: [
      { kind: 'range', key: 'steps', label: 'fx.steps', min: 2, max: 4, fmt: (v) => String(v) },
      { kind: 'range', key: 'line', label: 'fx.line', min: 0, max: 6,
        fmt: (v) => (v ? v + ' px' : t('fx.lineOff')) },
      { kind: 'check', key: 'creases', label: 'fx.creases' },
      { kind: 'range', key: 'rim', label: 'fx.rim', min: 0, max: 1, step: 0.05,
        fmt: (v) => Math.round(v * 100) + '%' },
    ],
  },
};

function effectSettings(имя) {
  const o = EFFECTS[имя].obj();
  const s = { enabled: o.enabled };
  for (const row of EFFECTS[имя].rows) s[row.key] = o[row.key];
  return s;
}

function setEffect(имя, patch) {
  const fx = EFFECTS[имя];
  const o = fx.obj();
  for (const row of fx.rows) {
    if (!(row.key in patch)) continue;
    const v = patch[row.key];
    o[row.key] = row.kind === 'check' ? !!v : Math.min(row.max, Math.max(row.min, +v));
  }
  if ('enabled' in patch) {
    o.enabled = !!patch.enabled;
    if (o.enabled) {
      for (const другое of Object.keys(EFFECTS)) {
        if (другое !== имя) { EFFECTS[другое].obj().enabled = false; EFFECTS[другое].modal?.sync(); }
      }
    }
  }
  savePrefs({ [имя]: effectSettings(имя) });
  fx.modal?.sync();
}

for (const [имя, fx] of Object.entries(EFFECTS)) {
  fx.modal = createEffectModal(fx.title, fx.rows, {
    get: () => effectSettings(имя),
    set: (patch) => setEffect(имя, patch),
  });
  const p = loadPrefs()[имя];
  if (p) setEffect(имя, { ...p, enabled: false });
}

/**
 * Начальный экран. Показывается на старте, пока человек не снимет галку, и
 * открывается из меню — чтобы вернуться к нему было чем, а не только
 * перезапуском программы.
 */
const welcome = createWelcome({
  openFile: (файл) => openFile(файл),
  openBuffer: (буфер, имя, соседи) => openBuffer(буфер, имя, соседи),
  openDemo: открытьДемо,
  pickFile: () => $('file-input').click(),
  getShowOnStartup: () => loadPrefs().showWelcome !== false,
  setShowOnStartup: (v) => savePrefs({ showWelcome: v }),
});

// Кнопки сидят в заголовках секций, а заголовок сворачивает секцию —
// нажатие до него доходить не должно.
$('btn-brush-modal').addEventListener('click', (e) => { e.stopPropagation(); brushModal.open(); });
$('btn-material-modal').addEventListener('click', (e) => { e.stopPropagation(); materialModal.open(); });
$('mat-chip').addEventListener('click', () => materialModal.open());

/* ── Модель ────────────────────────────────────────────────────── */

function setActiveMesh(mesh) {
  if (activeMesh === mesh) return;
  activeMesh = mesh;
  syncSelectionOutline();
  syncLayers();
  refreshUV();
  syncUVList();
  syncStatusModel();
}

/** Меши, у которых развёртка с наложением. */
function мешиСНаложением() {
  return viewport.paintables.filter(({ cache }) => (cache.overlap || 0) > OVERLAP_LIMIT).map((p) => p.mesh);
}

/**
 * Перестроить развёртку своей: детали крупными островами рядом друг с
 * другом, без наложения.
 *
 * Развёртку из файла программа не трогает сама: в ней может лежать покраска
 * автора. С наложением красить нельзя — мазок дублируется, — и тогда кнопка
 * красная и перестраивает меши с наложением. Без наложения она перестраивает
 * все меши — когда человеку не нравится, как развёртка порезана (прежний
 * построитель дробил лицо на осколки), — и спрашивает подтверждение: годную
 * развёртку одним случайным щелчком не меняют. Всё, что уже есть на слоях (и карта
 * из файла, выпеченная в первый слой), переносится на новую развёртку.
 *
 * Журнал отмены очищается: его шаги — куски старых текселей, к новой
 * развёртке они легли бы кашей. Выделение — по той же причине.
 */
function rebuildOverlappingUV() {
  let меши = мешиСНаложением();
  if (!меши.length) {
    if (!viewport.paintables.length || !window.confirm(t('uv.rebuildConfirm'))) return;
    меши = viewport.paintables.map((p) => p.mesh);
  }
  withBusy('busy.uvRebuild', () => {
    let островов = 0;
    for (const mesh of меши) {
      const вышло = viewport.rebuildUV(mesh);
      const target = targets.get(mesh);
      if (!вышло || !target) continue;
      островов += вышло.islands;
      // Выражения лица лежат вырезками по старой развёртке — переносим их
      // через полный слой и режем заново по новому прямоугольнику лица.
      const f = state.face?.mesh === mesh ? state.face : null;
      const вырезки = [];
      if (f) {
        for (const slot of SLOTS) зафиксировать(slot);
        for (const slot of SLOTS) for (const [id, c] of f.exprs[slot]) {
          const L = new Layer(target.size, null, null);
          putCrop(L, target.size, f.rect, c);
          вырезки.push({ slot, id, L });
        }
      }
      for (const L of target.layers) remapLayer(L, target.size, вышло.from, вышло.to);
      if (f) {
        const { mask, rect } = faceMaskOf(вышло.to, target.size, f.tris);
        if (rect) {
          target.faceMask = mask;
          f.rect = rect;
          for (const в of вырезки) {
            remapLayer(в.L, target.size, вышло.from, вышло.to);
            f.exprs[в.slot].set(в.id, cropLayer(в.L, target.size, rect));
          }
        }
      }
      target.selection = null;
      target.compositeRect(null);
      target.updateTransparency?.();
      lastReport?.unwrapped?.push({ name: mesh.name || t('model.unnamed'), reason: 'overlap', islands: вышло.islands });
    }
    viewport.syncTransparency();
    history.clear();
    state.painted = state.unsaved = true;      // геометрия другая — проект стоит сохранить
    selectionChanged();
    syncZoneHighlight();                       // маска подсветки — по новой развёртке
    renderUVList();
    if (state.uvOpen) { uvEditor.setTarget(null, null); refreshUV(); uvEditor.fit(); uvEditor.draw(); }
    renderHistory();
    syncHistoryButtons();
    syncModelNotes();
    setStatusHint(t('uv.rebuilt', меши.length, островов));
  });
}

/**
 * @param {object} report что сообщил загрузчик
 * @param {string} [key] чем модель помечена для запомненного положения:
 *        файл — именем и размером, демо — 'dragon'; при пересборке текстур
 *        (та же модель) остаётся прежним
 * @param {number} [размерПроекта] размер карт из проекта
 */
function afterModelLoaded(report, key, размерПроекта = 0) {
  modelKey = key ?? (typeof report.name === 'function' ? 'dragon' : modelKey);
  cancelDecal();       // углы стояли над прежней моделью
  // Положение, в которое эту модель уже ставили, — сразу, до кадрирования.
  const поза = loadPoses()[modelKey];
  if (поза) { viewport.setPose(поза); viewport.frameModel(false); }
  syncPoseUI();
  const собрано = buildTargets(viewport.paintables, report.name, размерПроекта);
  report.downgraded = собрано.downgraded ? собрано.size : null;
  report.upgraded = собрано.upgraded ? собрано.size : null;
  report.baked = bakeSourceColors(viewport.paintables);
  report.bakedMaps = bakeSourceMaps(viewport.paintables);
  report.bakedVariants = bakeSourceVariants(viewport.paintables, viewport.model?.userData.variants);
  modelName = report.name;
  lastReport = report;
  state.texSize = собрано.size;
  перерисоватьПанели();
}

/** Всё, что показывает модель, кроме неё самой, — заново: открыли, закрыли. */
function перерисоватьПанели() {
  renderUVList();
  syncFace();
  syncZones();
  syncLayers();
  syncBrushLabels();
  renderHistory();
  syncHistoryButtons();
  syncStatusModel();
  syncPerf();
  if (state.uvOpen) { uvEditor.setTarget(null, null); refreshUV(); uvEditor.fit(); uvEditor.draw(); }

  syncStatusCounts();
  syncModelNotes();
  syncModelInfo();
}

/**
 * Заметки о модели в строке состояния.
 *
 * Пишутся кодом, поэтому `data-i18n` на них вешать нельзя — `applyDOM()`
 * затёр бы содержимое. Собираются из отчёта о загрузке заново при каждой
 * смене языка: иначе на экране остаётся вчерашний язык.
 */
function syncModelNotes() {
  const uvEl = $('stat-uv');
  const report = lastReport;
  if (!report) { uvEl.textContent = ''; uvEl.style.color = ''; return; }

  const notes = [];
  if (report.downgraded) notes.push(t('status.manyMeshes', report.downgraded));
  if (report.upgraded) notes.push(t('status.denseMesh', report.upgraded));
  if (report.noUV?.length) notes.push(t('status.noUVList', report.noUV.join(', ')));
  if (report.baked && !report.bakedMaps) notes.push(t('status.baked', report.baked));
  if (report.bakedMaps && !report.bakedVariants) notes.push(t('status.bakedMaps', report.bakedMaps));
  if (report.bakedVariants) notes.push(t('status.bakedVariants', report.bakedVariants));
  if (report.mapsDropped) notes.push(t('status.mapsDropped', report.mapsDropped));
  if (report.unwrapped?.length) {
    // Развёртку подменили — об этом надо сказать вслух: человек открыл свой
    // файл, а красит по другим координатам, чем в нём лежали.
    const островов = report.unwrapped.reduce((n, u) => n + u.islands, 0);
    notes.push(t('status.unwrapped', report.unwrapped.length, островов));
  }
  // Наложенная развёртка — не мелочь: мазок по одной грани проступит на
  // другой. Лучше сказать сразу, чем гадать, почему кисть «мажет мимо».
  // Считаем по живым мешам, а не по отчёту загрузки: после перестройки или
  // смены размера текстуры отчёт уже не тот.
  const наложение = мешиСНаложением();
  if (наложение.length) {
    const worst = Math.round(Math.max(...наложение.map((m) => m.userData.paintCache.overlap)) * 100);
    notes.push(t('status.overlap', worst, наложение.map((m) => m.name || t('model.unnamed')).join(', ')));
  }
  uvEl.textContent = notes.join(' · ');
  uvEl.style.color = наложение.length ? 'var(--danger)' : '';
}

/**
 * Строка над моделью, как в 3DModelist: ширина × глубина × высота в метрах,
 * треугольники, формат файла. Пишется кодом и переписывается сменой языка.
 */
function syncModelInfo() {
  const box = $('model-info');
  if (!viewport.model) { box.textContent = ''; return; }
  const b = new THREE.Box3().setFromObject(viewport.stand);
  const d = b.getSize(new THREE.Vector3());
  const tris = viewport.paintables.reduce((n, p) => n + p.cache.triCount, 0);
  const i = modelKey.lastIndexOf(':');
  const ext = modelKey === 'dragon' ? t('info.demo') : (modelKey.slice(0, i > 0 ? i : undefined).split('.').pop() || '').toUpperCase();
  box.textContent = [
    t('info.size', d.x.toFixed(2), d.z.toFixed(2), d.y.toFixed(2)),
    t('info.tris', tris.toLocaleString(getLang())),
    ext,
  ].filter(Boolean).join(' · ');
}

/** Счётчик треугольников: разделитель разрядов зависит от языка. */
function syncStatusCounts() {
  $('stat-tris').textContent = lastReport
    ? t('status.tris',
        (lastReport.tris || 0).toLocaleString(getLang()),
        lastReport.meshes)
    : '';
}

function syncStatusModel() {
  // Надпись пишется кодом, поэтому ключа в разметке у неё нет: applyDOM()
  // затирал бы имя модели каждой сменой языка.
  $('stat-model').innerHTML = viewport.model
    ? `<b>${имяМодели()}</b> · ${t('status.mesh', activeMesh?.name || '—')}`
    : t('status.noModel');
}
function syncPerf() {
  $('stat-perf').textContent = perfMs > 0.05 ? t('status.perf', perfMs.toFixed(1)) : '';
}

let hintTimer = null;
const HINT = () => t('status.hint');
function setStatusHint(text, мс = 2500) {
  const hint = document.querySelector('#statusbar .hint');
  clearTimeout(hintTimer);
  hint.textContent = text;
  hintTimer = setTimeout(() => { hint.textContent = HINT(); }, мс);
}

$('file-input').multiple = true;
$('file-input').addEventListener('change', async (e) => {
  if (e.target.files.length) await openFile(e.target.files);
  e.target.value = '';
});

/** Положить файл в недавние — вместе с .mtl и текстурами. Не удалось (квота,
    приватный режим) — не беда. */
function rememberRecent(name, buffer, sidecars) {
  return addRecent(name, buffer, sidecars).catch(() => false);
}

/**
 * Снять превью открытой модели для начального экрана.
 *
 * Момент выбран не случайно: модель уже разобрана и скадрирована, значит в
 * кадре ровно то, что человек увидит в списке. Кадр перерисовывается только
 * по движению указателя, поэтому рисуем его здесь руками — иначе в снимок
 * попадёт предыдущая модель.
 */
async function rememberThumb(name, size) {
  try {
    const { снятьСВьюпорта } = await import('./thumb.js');
    viewport.renderer.render(viewport.scene, viewport.camera);
    const картинка = снятьСВьюпорта(viewport.renderer.domElement);
    if (картинка) await setThumb(recentId(name, size), картинка);
  } catch { /* превью — удобство, не обязанность */ }
}

/**
 * Файлы открытой работы на диске: проект и исходная модель — если программа
 * знает их пути (в браузере и из «Недавних» — нет). Показывает `get_state`.
 */
const файлы = { project: null, source: null, demo: false, opened: false };
/** Чем кончилась последняя неудача открытия — словами, для ИИ. */
let ошибкаОткрытия = '';
/** Путь выбранного файла: знает только оболочка. */
function путьФайла(file) {
  try { return window.painterHost?.model?.pathOf?.(file) || null; } catch { return null; }
}

/** Открыть модель из уже прочитанного буфера — так возвращаются недавние.
    Соседние файлы (.mtl, текстуры) хранятся вместе с моделью и приходят сюда же. */
async function openBuffer(buffer, name, sidecars = null, путь = null) {
  if (isProject(name)) return openProject(buffer.slice(0), name, путь);
  ошибкаОткрытия = '';
  setStatusHint(t('load.loading', name));
  return withBusy('busy.open', async () => {
    try {
      const report = await viewport.loadFile(buffer.slice(0), name, sidecars && sidecars.size ? sidecars : null);
      if (!report.meshes && !report.noUV?.length) { ошибкаОткрытия = t('load.noMesh'); setStatusHint(ошибкаОткрытия); return false; }
      файлы.source = путь;
      // Разбор позади, дальше считаются цели покраски — про это и пишем.
      busyNote('busy.prepare');
      afterModelLoaded(report, recentId(name, buffer.byteLength));
      модельОткрыта();
      rememberThumb(name, buffer.byteLength);
      return true;
    } catch (err) {
      ошибкаОткрытия = err.message;
      setStatusHint(t('load.failed', name, err.message));
      console.error(err);
      return false;
    }
  }, name);
}

/**
 * Открыть модель. На вход можно дать не один файл, а весь комплект из папки:
 * сама модель выбирается по расширению, остальное идёт спутниками — .obj без
 * соседнего .mtl теряет цвета автора, а найти его сам браузер не может.
 *
 * @param {File|File[]|FileList} что
 */
/**
 * Файлы из перетаскивания, включая брошенную папку.
 *
 * Папка в `dataTransfer.files` не приходит вовсе — её видно только через
 * записи (`webkitGetAsEntry`). А ронять папку с моделью человек будет чаще,
 * чем выбирать файлы поштучно.
 */
async function filesFromDrop(dt) {
  const записи = [...(dt.items || [])]
    .map((it) => (it.webkitGetAsEntry ? it.webkitGetAsEntry() : null))
    .filter(Boolean);
  if (!записи.length) return [...dt.files];

  const собрано = [];
  const прочитать = (entry) => new Promise((ок) => {
    if (entry.isFile) { entry.file((f) => { собрано.push(f); ок(); }, ок); return; }
    if (!entry.isDirectory) { ок(); return; }
    const reader = entry.createReader();
    const шаг = () => reader.readEntries(async (пачка) => {
      if (!пачка.length) { ок(); return; }
      // Вложенные папки не обходим: комплект модели лежит одной папкой.
      await Promise.all(пачка.filter((e) => e.isFile).map(прочитать));
      шаг();
    }, ок);
    шаг();
  });
  await Promise.all(записи.map(прочитать));
  return собрано.length ? собрано : [...dt.files];
}

async function openFile(что) {
  const набор = что instanceof File ? [что] : [...что];
  // Проект открывается сам по себе: модель и слои у него внутри.
  const проект = набор.find((f) => isProject(f.name));
  if (проект) return openProject(await проект.arrayBuffer(), проект.name, путьФайла(проект));
  const file = набор.find((f) => isSupported(f.name) && !isSidecar(f.name));
  if (!file) {
    const первый = набор[0];
    setStatusHint(t('load.unknown', (первый && extensionOf(первый.name)) || первый?.name || ''));
    return false;
  }
  const спутники = new Map();
  for (const f of набор) {
    if (f === file || !isSidecar(f.name)) continue;
    спутники.set(f.name.split(/[\\/]/).pop().toLowerCase(), await f.arrayBuffer());
  }
  // В приложении соседей .obj (.mtl и его картинки) оболочка читает сама:
  // выбирают обычно один файл модели, а цвета автора лежат рядом.
  if (extensionOf(file.name) === 'obj' && window.painterHost?.model?.companions) {
    try {
      for (const f of await window.painterHost.model.companions(file)) {
        const ключ = f.name.toLowerCase();
        if (!спутники.has(ключ)) спутники.set(ключ, f.data.buffer.slice(f.data.byteOffset, f.data.byteOffset + f.data.byteLength));
      }
    } catch { /* нет соседей — откроем как есть */ }
  }

  setStatusHint(t('load.loading', file.name));
  return withBusy('busy.open', async () => {
    try {
      const buf = await file.arrayBuffer();
      const report = await viewport.loadFile(buf, file.name, спутники);
      if (!report.meshes && !report.noUV?.length) {
        setStatusHint(t('load.noMesh'));
        return false;
      }
      файлы.source = путьФайла(file);
      busyNote('busy.prepare');
      afterModelLoaded(report, recentId(file.name, buf.byteLength));
      модельОткрыта();
      // Превью дописывается к уже сохранённой записи, поэтому сначала запись.
      await rememberRecent(file.name, buf, спутники);
      rememberThumb(file.name, buf.byteLength);
      return true;
    } catch (err) {
      setStatusHint(t('load.failed', file.name, err.message));
      console.error(err);
      return false;
    }
  }, file.name);
}

el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('dragover'); });
el.addEventListener('dragleave', () => el.classList.remove('dragover'));
el.addEventListener('drop', async (e) => {
  e.preventDefault();
  el.classList.remove('dragover');
  const набор = await filesFromDrop(e.dataTransfer);
  if (набор.length) await openFile(набор);
});

function setTexSize(next) {
  if (next === state.texSize) return;
  if (state.painted && !confirm(t('confirm.texSize'))) return;
  state.texSize = next;
  state.texSizeBase = next;
  // Выбор человека для этой модели — сильнее правила о плотных моделях.
  state.texSizeManualFor = modelName;
  const tris = $('stat-tris').textContent;
  // Зоны — по номерам граней, размер карт их не касается: переживают пересборку.
  const зоны = state.zones;
  const было = { ...несохранено };
  withBusy('busy.texSize', () => {
    afterModelLoaded({ name: modelName, meshes: viewport.paintables.length, tris: 0, noUV: [] });
    $('stat-tris').textContent = tris;
    state.zones = зоны;
    Object.assign(несохранено, было);       // зоны и положение могли быть ещё не сохранены
    syncZones(); syncZoneHighlight();
  }, next);
}

/* ── Сохранение ────────────────────────────────────────────────── */

/**
 * Сохранить набор файлов.
 *
 * 🔴 Больше одного файла — одна папка, а не окно на каждый: Electron на
 * каждое «скачивание» показывает своё окно сохранения, и OBJ с материалом и
 * картой спрашивал три раза подряд. Место выбирается сразу по нажатию — до
 * экспорта под индикатором, иначе браузер уже не даст открыть окно выбора.
 * Один файл — окном «Сохранить как» с готовым именем.
 *
 * @param {object} о
 * @param {string} о.папка папка, которая будет создана в выбранном месте
 * @param {number} о.сколько сколько файлов будет — решает, нужна ли папка
 * @param {string} [о.имя] имя файла, если он один (предлагается в окне)
 * @param {() => Promise<{name: string, blob: Blob}[]>} о.собрать
 * @param {[string, ...any]} о.занятость ключ надписи индикатора и подстановки
 * @returns {Promise<number>} сколько файлов сохранено
 */
async function сохранитьФайлы({ папка: имяПапки, всегдаПапкой = false, сколько, имя, собрать, занятость }) {
  let место;                            // undefined — спросить нечем, скачиванием
  // Папкой — набор файлов, и выгрузка «Для игры» даже из одного GLB: игра
  // ждёт его на одном и том же месте, `<имя>/<имя>.glb`.
  const папкой = сколько > 1 || всегдаПапкой;
  try {
    место = папкой ? (canSaveToFolder() ? await pickFolder() : undefined) : await pickFile(имя);
  } catch (err) { console.warn(err); }
  if (место === null) { setStatusHint(t('save.cancelled')); return 0; }
  const [ключ, ...значения] = занятость;
  return withBusy(ключ, async () => {
    try {
      const файлы = await собрать();
      let итог;
      if (папкой && место) {
        итог = await writeToFolder(место, имяПапки, файлы);
        setStatusHint(t('save.toFolder', файлы.length, итог.name));
      } else if (файлы.length === 1) {
        итог = await writeFile(место, файлы[0].blob, файлы[0].name);
        setStatusHint(t('save.done', 1));
      } else {
        for (const { name, blob } of файлы) downloadBlob(blob, name);
        итог = { name: имяПапки, count: файлы.length, download: true };
        setStatusHint(t('save.done', файлы.length));
      }
      сообщитьОСохранении(итог);
      return файлы.length;
    } catch (err) {
      провалСохранения(err);
      return 0;
    }
  }, ...значения);
}

/** Итог — заметной плашкой; в приложении с кнопкой «Показать в Finder». */
function сообщитьОСохранении(итог) {
  showSaved(итог, canReveal(итог) ? () => reveal(итог) : null);
}
function провалСохранения(err) {
  const сырой = String(err?.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
  // Системные коды — словами: путь к .part человеку ничего не скажет.
  const текст = /EACCES|EPERM|EROFS|NotAllowedError/.test(сырой) ? t('save.errAccess')
    : /ENOSPC|QuotaExceeded/.test(сырой) ? t('save.errSpace') : сырой;
  setStatusHint(t('save.failed', текст));
  showSaveFailed(текст);
  console.error(err);
}

/**
 * Карты покраски по мешам — в том виде, в каком их ждёт экспортёр.
 * Карта материала прикладывается только если по ней красили: пустая
 * заставила бы редактор считать всю модель шероховатым металлом.
 */
function картыДляЭкспорта(сВариантами = false) {
  const карты = new Map();
  const варианты = сВариантами && state.variants.length > 1 ? state.variants : null;
  for (const [mesh, t] of targets) {
    карты.set(mesh, картыМешаДляЭкспорта(mesh, t, варианты));
    // Зоны меша — в порядке списка: так они и лягут примитивами.
    const зоны = state.zones.filter((z) => z.mesh === mesh && countTris(z.tris));
    if (зоны.length) карты.get(mesh).zones = зоны.map((z) => ({ name: z.name, tris: z.tris }));
  }
  return карты;
}

/** Имена зон в выгрузке — в порядке примитивов: меши по обходу, зоны по списку. */
function именаЗонВВыгрузке() {
  return viewport.paintables.flatMap(({ mesh }) =>
    state.zones.filter((z) => z.mesh === mesh && countTris(z.tris)).map((z) => z.name));
}

/** Карты одного меша для экспортёра: лицо, варианты или одна сборка. */
function картыМешаДляЭкспорта(mesh, t, варианты) {
  // Меш с лицом уходит одним видом — показанным; его грани лица — «Face».
  if (state.face?.mesh === mesh) {
    return {
      colorCanvas: t.canvas,
      ormCanvas: hasMaterialPaint(t) ? t.ormCanvas : null,
      transparent: !!mesh.material?.transparent,
      face: { whole: лицоЦелымМешем(), tris: state.face.tris },
    };
  }
  if (варианты) {
    // Каждый вариант — своими картами. Карта материала — у всех, если
    // поверхностью красили хоть в одном: материалы вариантов должны быть
    // одного устройства, иначе переключение меняло бы и блеск.
    const сборки = варианты.map((v) => ({ v, r: t.renderVariant(v.id) }));
    const сМатериалом = сборки.some(({ r }) => r.materialPaint);
    return {
      variants: сборки.map(({ v, r }) => ({
        name: имяВарианта(v), color: r.color, orm: сМатериалом ? r.orm : null, transparent: r.transparent,
      })),
      activeVariant: варианты.findIndex((v) => v.id === state.activeVariant),
    };
  }
  return {
    colorCanvas: t.canvas,
    ormCanvas: hasMaterialPaint(t) ? t.ormCanvas : null,
    transparent: !!mesh.material?.transparent,
  };
}

/**
 * Сохранить наружу. Карты кладут на модель сами; модель с покраской
 * открывается в редакторе уже готовой — это разные потребности, и формат
 * выбирает человек.
 */
async function saveAs(формат) {
  if (!targets.size || !viewport.model) {
    setStatusHint(t('save.nothing'));
    return 0;
  }

  const основа = safeName(имяМодели().replace(/\.[^.]+$/, '') || 'model');

  if (формат === 'png') return saveTextures();
  if (формат === 'project') return saveProject(true);
  // «Для игры» — одна выгрузка на всё: модель со скелетом и клипами, лицо с
  // атласами и описанием, зоны материалами. Бывшее «Лицо с выражениями» —
  // она же (старое имя формата держим для MCP и старых вызовов).
  if (формат === 'game' || формат === 'face') {
    const сколько = state.face ? 2 + (нарисованные('eyes').length ? 1 : 0) + (state.face.mouth && нарисованные('mouth').length ? 1 : 0)
      + (нарисованные('full').length ? 1 : 0) : 1;
    return сохранитьФайлы({ папка: основа, всегдаПапкой: true, сколько, собрать: () => файлыДляИгры(основа), занятость: ['busy.save', основа] });
  }

  const карты = картыДляЭкспорта();

  // В файл — в исходных координатах: поворот модели нужен для работы, а не
  // для чужого пайплайна.
  if (формат === 'glb' || формат === 'gltf') {
    return сохранитьФайлы({ сколько: 1, имя: `${основа}.${формат}`, собрать: async () => [{
      name: `${основа}.${формат}`,
      blob: await viewport.inFileSpace(() => exportGLTF(viewport.model, картыДляЭкспорта(true), формат === 'glb')),
    }], занятость: ['busy.save', `${основа}.${формат}`] });
  }

  // OBJ — три файла: геометрия, материал и карта. OBJ ссылается на карту по
  // имени, поэтому все три должны лечь рядом — одной папкой.
  return сохранитьФайлы({ папка: основа, сколько: 3, занятость: ['busy.save', `${основа}.obj`], собрать: async () => {
    const { obj, mtl } = await viewport.inFileSpace(() => exportOBJ(viewport.model, карты, основа));
    const [, первая] = [...targets][0];
    return [
      { name: `${основа}.obj`, blob: obj },
      { name: `${основа}.mtl`, blob: mtl },
      { name: `${основа}.png`, blob: await canvasBlob(первая.canvas) },
    ];
  } });
}

/** Есть ли на карте материала хоть что-то, кроме подложки. */
function hasMaterialPaint(t) {
  for (let p = 0; p < t.size * t.size; p++) {
    if (t.orm[p * 4 + 2] > 4 || Math.abs(t.orm[p * 4 + 1] - t.bgRough) > 3) return true;
  }
  return false;
}

/**
 * Карты меша: цветовая и, если по ней красили поверхностью, карта материала.
 * Без неё работа по поверхности молча потерялась бы.
 */
function картыМеша(mesh, t, всеВарианты = false) {
  const stem = имяКарты(mesh);
  // С вариантами — по карте на каждый, к имени добавляется имя варианта.
  if (всеВарианты && state.variants.length > 1) {
    const сборки = state.variants.map((v) => ({ v, r: t.renderVariant(v.id) }));
    const сМатериалом = сборки.some(({ r }) => r.materialPaint);
    return сборки.flatMap(({ v, r }) => {
      const имя = `${stem}_${safeName(имяВарианта(v))}`;
      const к = [{ name: `${имя}.png`, canvas: r.color }];
      if (сМатериалом) к.push({ name: `${имя}_material.png`, canvas: r.orm });
      return к;
    });
  }
  const список = [{ name: `${stem}.png`, canvas: t.canvas }];
  if (hasMaterialPaint(t)) список.push({ name: `${stem}_material.png`, canvas: t.ormCanvas });
  return список;
}

/* ── Проект: свой формат со слоями и настройками ───────────────── */

/**
 * Куда сохранён открытый проект. Есть — ⌘S пишет туда же молча, как
 * «Сохранить» в любом редакторе; нет — спрашивает место. Проект, открытый
 * из файла, адреса не даёт (браузер его не раскрывает), поэтому первое
 * сохранение после открытия тоже спрашивает.
 */
let projectHandle = null;

/** Всё, что нужно, чтобы открыть работу ровно такой, какой её оставили.
    @param {object} [доп] свои поля описания (задание LevelMaker — подпись модели) */
async function собратьПроект(доп = null) {
  const modelGLB = await viewport.inFileSpace(() => exportGeometryGLB(viewport.model));
  return packProject({ modelGLB, ...описаниеРаботы(доп) });
}

/** Всё, кроме геометрии: слои, лицо, зоны, референсы, настройки. */
function описаниеРаботы(доп = null) {
  const meshes = viewport.paintables.map(({ mesh, cache }) => {
    const tg = targets.get(mesh);
    return { name: mesh.name, triCount: cache.triCount, size: tg.size, activeIndex: tg.activeIndex, layers: tg.layers };
  });
  const meta = {
    name: имяМодели(),
    texSize: state.texSize,
    activeLayer: state.activeLayer,
    pose: viewport.pose(),
    view: viewport.viewState(),
    display: state.unlit ? 'flat' : 'material',
    material: {
      color: state.color, color2: state.color2, roughness: state.roughness,
      metalness: state.metalness, opacity: state.opacity, pattern: state.pattern,
      name: typeof state.matName === 'string' ? state.matName : null,
    },
    brush: { ...state.brush }, sizePct: state.sizePct, frontOnly: state.frontOnly,
    variants: state.variants, activeVariant: state.activeVariant,
    ...(доп || {}),
  };
  // Лицо: грани, выражения вырезками. Рабочие слои «Глаза» и «Рот» лежат
  // среди слоёв; показанное выражение сперва уходит в свою вырезку.
  const files = {};
  const f = state.face;
  if (f) {
    for (const slot of SLOTS) зафиксировать(slot);
    files['face/tris.bin'] = f.tris;
    const выражения = {};
    for (const slot of SLOTS) {
      выражения[slot] = {};
      let k = 0;
      for (const [id, c] of f.exprs[slot]) {
        const путь = `face/${slot}/${k++}/`;
        выражения[slot][id] = {};
        for (const ключ of ['rgba', 'rough', 'metal', 'opac']) {
          files[путь + ключ + '.bin'] = new Uint8Array(c[ключ].buffer, c[ключ].byteOffset, c[ключ].byteLength);
          выражения[slot][id][ключ] = путь + ключ + '.bin';
        }
      }
    }
    meta.face = {
      mesh: viewport.paintables.findIndex((p) => p.mesh === f.mesh),
      source: f.source, materialName: f.materialName, rect: f.rect, mouth: f.mouth, by: f.by,
      shown: f.shown, tris: 'face/tris.bin', expressions: выражения,
      list: f.list, current: f.current,
      overlays: наложенияВПроект(f, files),
    };
  }
  // Зоны — по номерам граней (1 байт на треугольник, как у лица): геометрия
  // в проекте своя, порядок граней тот же при любой развёртке.
  if (state.zones.length) {
    meta.zones = state.zones.map((z, k) => {
      files[`zones/${k}/tris.bin`] = z.tris;
      return { name: z.name, mesh: viewport.paintables.findIndex((p) => p.mesh === z.mesh), tris: `zones/${k}/tris.bin`, by: z.by || undefined };
    });
  }
  if (референсы.list().length) meta.references = референсы.toProject(files);
  return { meta, meshes, app: APP_VERSION, files };
}

/**
 * Зоны из проекта. Не тот меш или другое число граней — зона не ложится;
 * класть её наугад нельзя, об этом сказано словами.
 */
function зоныИзПроекта(список, file) {
  const пропущены = [];
  for (const м of список) {
    const пара = viewport.paintables[м.mesh];
    const байты = file(м.tris);
    if (!пара || !байты || байты.length !== пара.cache.triCount || zoneNameProblem(м.name, state.zones.map((z) => z.name))) {
      пропущены.push(м.name);
      continue;
    }
    const tris = new Uint8Array(байты);
    if (state.face?.mesh === пара.mesh) subtractTris(tris, state.face.tris);
    if (!countTris(tris)) { пропущены.push(м.name); continue; }
    state.zones.push({ name: м.name, mesh: пара.mesh, tris, eye: false, by: м.by || null });
  }
  if (пропущены.length) {
    console.warn('зоны не легли на модель проекта:', пропущены);
    // Строку состояния позже перепишет «Проект открыт» — пусть сообщение
    // встанет после него.
    setTimeout(() => setStatusHint(t('zones.notApplied', пропущены.join(', '))), 0);
  }
}

/**
 * Проект для записи и отметка «сохранено». Правки, пришедшие, пока файл
 * собирался и писался, в него не попали — тогда работа остаётся несохранённой.
 */
async function собратьДляЗаписи() {
  const было = правка;
  const байты = await собратьПроект();
  return { байты, сохранено: () => { if (правка === было) state.unsaved = false; } };
}

/**
 * Сохранить проект. Место спрашивается сразу по нажатию — до сборки под
 * индикатором, иначе браузер уже не даст открыть окно.
 * @param {boolean} какНовый «Сохранить как…»: спросить место заново
 */
async function saveProject(какНовый = false) {
  if (!targets.size || !viewport.model) { setStatusHint(t('save.nothing')); return 0; }
  const имя = `${safeName(имяМодели().replace(/\.[^.]+$/, '') || 'model')}.${PROJECT_EXT}`;
  let место = какНовый ? null : projectHandle;
  if (!место) {
    место = await pickFile(имя, t('save.projectType'));
    if (место === null) { setStatusHint(t('save.cancelled')); return 0; }
  }
  return withBusy('busy.project', async () => {
    try {
      const { байты, сохранено } = await собратьДляЗаписи();
      const blob = new Blob([байты], { type: 'application/octet-stream' });
      const итог = await writeFile(место, blob, имя);
      if (!итог.download) { projectHandle = место; файлы.project = итог.path || null; }
      сохранено();
      setStatusHint(t('project.saved', итог.name, UI.formatBytes(blob.size)));
      сообщитьОСохранении(итог);
      return 1;
    } catch (err) {
      провалСохранения(err);
      return 0;
    }
  }, имя);
}

/**
 * Открыть проект: модель, слои, свойства слоёв, положение, ракурс, материал
 * и кисть — всё как при сохранении.
 */
async function openProject(buffer, fileName, путь = null) {
  ошибкаОткрытия = '';
  setStatusHint(t('load.loading', fileName));
  return withBusy('busy.open', async () => {
    try {
      const { meta, modelGLB, file } = unpackProject(buffer);
      busyNote('busy.prepare');
      const glb = modelGLB.buffer.slice(modelGLB.byteOffset, modelGLB.byteOffset + modelGLB.byteLength);
      const report = await viewport.loadFile(glb, 'model.glb');
      report.name = meta.name || fileName;
      afterModelLoaded(report, recentId(fileName, buffer.byteLength), meta.texSize || meta.meshes[0]?.size);
      наложитьРаботу(meta, file);
      файлы.project = путь;
      файлы.opened = true;
      projectHandle = null;
      welcome.hide();
      setStatusHint(t('project.opened', fileName));
      await rememberRecent(fileName, buffer);
      rememberThumb(fileName, buffer.byteLength);
      return true;
    } catch (err) {
      ошибкаОткрытия = err.message;
      setStatusHint(t('load.failed', fileName, err.message));
      console.error(err);
      return false;
    }
  }, fileName);
}

/**
 * Положить работу из проекта на открытую модель: слои, развёртки, лицо, зоны,
 * референсы, положение, ракурс, материал и кисть. Модель уже стоит — своя, из
 * проекта, или её новая версия с той же геометрией (`обновитьМодель`).
 */
function наложитьРаботу(meta, file) {
  // Слои — по мешам в порядке обхода. Геометрия своя, из проекта, поэтому
  // порядок и число треугольников обязаны совпасть; не совпали — значит,
  // файл повреждён, и класть краску наугад нельзя.
  const пары = viewport.paintables;
  if (пары.length !== meta.meshes.length) throw new Error(t('project.mismatch'));
  пары.forEach(({ mesh, cache }, i) => {
    const м = meta.meshes[i];
    const tg = targets.get(mesh);
    if (!tg || tg.size !== м.size || cache.triCount !== м.triCount) throw new Error(t('project.mismatch'));
    tg.layers = м.layers.map((L) => {
      const слой = new Layer(tg.size, L.name, L.auto);
      слой.visible = L.visible; слой.opacity = L.opacity; слой.blend = L.blend;
      слой.variant = L.variant ?? null;
      слой.slot = L.slot ?? null;
      слой.by = L.by || null; слой.touched = !!L.touched;
      if (L.slot) слой.expr = L.expr;
      for (const [ключ, путь] of Object.entries(L.files)) {
        const байты = file(путь);
        if (!байты) continue;
        if (ключ === 'mask') слой.ensureMask(tg.size);
        слой[ключ].set(байты);
      }
      return слой;
    });
    tg.activeIndex = Math.min(м.activeIndex ?? 0, tg.layers.length - 1);
    tg.variant = meta.activeVariant ?? null;
    tg.compositeRect(null);
  });
  state.activeLayer = Math.min(meta.activeLayer ?? 0, (пары.length ? targets.get(пары[0].mesh).layers.length : 1) - 1);
  // Развёртки. Старый проект: развёрток нет — одна; общие слои (из 0.8.6)
  // кладутся копией в каждую развёртку — так каждая выглядит как была.
  state.variants = Array.isArray(meta.variants) && meta.variants.length ? meta.variants : [{ id: 1, name: null, auto: 1 }];
  state.activeVariant = state.variants.some((v) => v.id === meta.activeVariant) ? meta.activeVariant : state.variants[0].id;
  state.nextVariant = state.variants.reduce((n, v) => Math.max(n, v.id + 1), 1);
  state.mapsOpen = new Set([state.activeVariant]);
  state.mapThumbs = new Map();
  пары.forEach(({ mesh }) => {
    const tg = targets.get(mesh);
    tg.layers = tg.layers.flatMap((L) => {
      if (L.slot || L.variant != null) return [L];
      return state.variants.map((v, k) => {
        const копия = k === 0 ? L : Object.assign(new Layer(tg.size, L.name, L.auto), {
          visible: L.visible, opacity: L.opacity, blend: L.blend, by: L.by, touched: L.touched,
          rgba: L.rgba.slice(), rough: L.rough.slice(), metal: L.metal.slice(), opac: L.opac.slice(),
          mask: L.mask ? L.mask.slice() : null,
        });
        копия.variant = v.id;
        return копия;
      });
    });
    tg.variant = state.activeVariant;
    tg.compositeRect(null);
  });
  if (пары.length) state.activeLayer = Math.min(state.activeLayer, targets.get(пары[0].mesh).layers.length - 1);
  поправитьАктивныйСлой();
  if (meta.face) лицоИзПроекта(meta.face, file);
  if (meta.zones) зоныИзПроекта(meta.zones, file);

  if (meta.pose) { viewport.setPose(meta.pose); savePose(meta.pose); }
  viewport.setViewState(meta.view);
  if (meta.display) setUnlit(meta.display === 'flat');
  if (meta.material) {
    const { name, ...остальное } = meta.material;
    setMaterial({ ...остальное, name: name || (() => t('mat.paint')) });
  }
  if (meta.brush) state.brush = { ...state.brush, ...meta.brush };
  if (meta.sizePct) state.sizePct = meta.sizePct;
  if (typeof meta.frontOnly === 'boolean') { state.frontOnly = meta.frontOnly; $('brush-frontface').checked = meta.frontOnly; }

  viewport.syncTransparency();
  syncBrushLabels(); syncLayers(); syncFace(); syncZones(); syncZoneHighlight(); syncPoseUI(); syncViewUI();
  drawUVRows(); refreshUV();
  референсы.fromProject(meta.references, file);
  history.clear(); renderHistory(); syncHistoryButtons();
  state.painted = state.unsaved = false;
}

/**
 * Выгрузка лица для игры: `<имя>.glb` с материалом «Face» и нейтральным
 * выражением, атласы `<имя>_face_eyes.png`, `<имя>_face_mouth.png` и
 * `<имя>_face_full.png` (всё лицо одной картинкой), описание
 * `<имя>_face.json`. Анимации и имена материалов уходят в GLB как обычно.
 */
/**
 * Выгрузка «Для игры»: всегда всё, что есть. С лицом — набор лица (GLB с
 * «Face» и зонами, атласы, описание с полем `zones`); без лица — один GLB,
 * тот же, что «GLB — один файл» (с зонами, если они есть). Скелет, скин и
 * все клипы уходят в GLB в обоих случаях — их пишет exportGLTF.
 */
async function файлыДляИгры(основа = safeName(имяМодели().replace(/\.[^.]+$/, '') || 'model')) {
  if (state.face) return файлыЛица(основа);
  return [{ name: `${основа}.glb`, blob: await viewport.inFileSpace(() => exportGLTF(viewport.model, картыДляЭкспорта(true), true)) }];
}

async function файлыЛица(основа = safeName(имяМодели().replace(/\.[^.]+$/, '') || 'model')) {
  const f = state.face;
  остановитьРазговор();
  const было = { ...f.shown };
  // В GLB — нейтральное: глаза и рот, а если их нет — всё лицо.
  for (const slot of SLOTS) зафиксировать(slot);
  const есть = (slot) => f.exprs[slot].has('neutral');
  const отдельно = есть('eyes') || есть('mouth');
  for (const slot of SLOTS) {
    const нужно = (slot === 'full' ? !отдельно : true) && есть(slot) ? 'neutral' : null;
    показатьВыражение(slot, нужно, { тихо: true });
  }
  let glb;
  try {
    glb = await viewport.inFileSpace(() => exportGLTF(viewport.model, картыДляЭкспорта(true), true));
  } finally {
    for (const slot of SLOTS) показатьВыражение(slot, было[slot], { тихо: true });
  }
  const атлас = (slot) => {
    const ids = нарисованные(slot);
    if (!ids.length) return null;
    return { ...buildAtlas(f.exprs[slot], ids, f.rect), ids, file: `${основа}_face_${slot}.png` };
  };
  const глаза = атлас('eyes');
  const рот = f.mouth ? атлас('mouth') : null;
  const всё = атлас('full');
  const описание = faceDescription({ name: основа, size: targets.get(f.mesh).size, rect: f.rect, eyes: глаза, mouth: рот, full: всё,
    zones: именаЗонВВыгрузке() });
  const файлы = [{ name: `${основа}.glb`, blob: glb }];
  for (const а of [глаза, рот, всё]) if (а) файлы.push({ name: а.file, blob: await canvasBlob(а.canvas) });
  файлы.push({ name: `${основа}_face.json`, blob: new Blob([JSON.stringify(описание, null, 2)], { type: 'application/json' }) });
  return файлы;
}

/** Наложения — в файлы проекта: картинка как была, основа сырыми байтами. */
function наложенияВПроект(f, files) {
  const out = {};
  for (const slot of SLOTS) {
    out[slot] = {};
    let k = 0;
    for (const [id, ov] of f.overlays[slot]) {
      const путь = `face/overlay/${slot}/${k++}/`;
      files[путь + 'image'] = ov.bytes;
      const base = {};
      if (ov.base) for (const ключ of ['rgba', 'rough', 'metal', 'opac']) {
        files[путь + 'base-' + ключ + '.bin'] = new Uint8Array(ov.base[ключ].buffer, ov.base[ключ].byteOffset, ov.base[ключ].byteLength);
        base[ключ] = путь + 'base-' + ключ + '.bin';
      }
      out[slot][id] = { image: путь + 'image', quad: ov.quad, view: ov.view, sum: ov.sum, base: ov.base ? base : null };
    }
  }
  return out;
}
function наложенияИзПроекта(м, file, w, h) {
  const out = { full: new Map(), eyes: new Map(), mouth: new Map() };
  for (const slot of SLOTS) {
    for (const [id, ov] of Object.entries(м?.[slot] || {})) {
      const bytes = file(ov.image);
      if (!bytes) continue;
      let base = null;
      if (ov.base) {
        base = { rgba: new Uint8ClampedArray(w * h * 4), rough: new Uint8Array(w * h), metal: new Uint8Array(w * h), opac: new Uint8Array(w * h) };
        for (const ключ of Object.keys(base)) { const b = file(ov.base[ключ]); if (b && b.length === base[ключ].length) base[ключ].set(b); }
      }
      out[slot].set(id, { bytes: new Uint8Array(bytes), img: null, quad: ov.quad, view: ov.view, base, sum: ov.sum });
    }
  }
  return out;
}

/** Лицо из проекта: грани, маска, вырезки выражений. Рабочие слои уже на месте. */
function лицоИзПроекта(м, file) {
  const пара = viewport.paintables[м.mesh];
  const байты = file(м.tris);
  if (!пара || !байты) return;
  const tg = targets.get(пара.mesh);
  const tris = new Uint8Array(байты);
  const { mask, rect } = faceMaskOf(пара.cache, tg.size, tris);
  if (!rect) return;
  tg.faceMask = mask;
  const exprs = { full: new Map(), eyes: new Map(), mouth: new Map() };
  const w = rect.x1 - rect.x0 + 1, h = rect.y1 - rect.y0 + 1;
  for (const slot of SLOTS) {
    for (const [id, пути] of Object.entries(м.expressions?.[slot] || {})) {
      const c = { rgba: new Uint8ClampedArray(w * h * 4), rough: new Uint8Array(w * h), metal: new Uint8Array(w * h), opac: new Uint8Array(w * h) };
      for (const ключ of Object.keys(c)) { const b = file(пути[ключ]); if (b && b.length === c[ключ].length) c[ключ].set(b); }
      exprs[slot].set(id, c);
    }
  }
  state.face = {
    mesh: пара.mesh, tris, source: м.source, materialName: м.materialName, rect, mouth: м.mouth !== false,
    shown: { full: м.shown?.full ?? null, eyes: м.shown?.eyes ?? null, mouth: м.shown?.mouth ?? null }, exprs,
    // Проект 0.9.0 списка не знал — строки по нарисованному.
    list: Array.isArray(м.list) ? м.list : SLOTS.flatMap((slot) => [...exprs[slot].keys()].map((id) => ({ slot, id }))),
    current: м.current || null, by: м.by || null,
    overlays: наложенияИзПроекта(м.overlays, file, w, h),
  };
  // В проекте 0.9.0 не было слоя «Всё лицо» — дописываем недостающие.
  eachTarget(слоиЛица);
}

/** Все карты всех мешей — одной папкой, если их больше одной. */
async function saveTextures() {
  if (!targets.size) return 0;
  const base = safeName(имяМодели().replace(/\.[^.]+$/, '') || 'model');
  const все = [...targets].flatMap(([mesh, t]) => картыМеша(mesh, t, true));
  return сохранитьФайлы({ папка: `${base} — карты`, сколько: все.length, имя: все[0]?.name, занятость: ['busy.maps'],
    собрать: async () => Promise.all(все.map(async (к) => ({ name: к.name, blob: await canvasBlob(к.canvas) }))) });
}

/** Имя файла для карт меша: у составной модели к имени модели — имя меша. */
function имяКарты(mesh) {
  const base = safeName(имяМодели().replace(/\.[^.]+$/, '') || 'model');
  if (targets.size <= 1) return base;
  const i = [...targets.keys()].indexOf(mesh);
  return safeName(`${base}_${mesh.name || 'mesh' + i}`);
}

/**
 * Сохранить выделенную развёртку: её цветовую карту, а если по ней красили
 * поверхностью — и карту материала рядом, как и при полной выгрузке.
 */
function saveUVPng() {
  const target = activeTarget();
  if (!state.uvOpen || !target) return;
  const карты = картыМеша(activeMesh, target);
  return сохранитьФайлы({ папка: имяКарты(activeMesh), сколько: карты.length, имя: карты[0]?.name, занятость: ['busy.maps'],
    собрать: async () => Promise.all(карты.map(async (к) => ({ name: к.name, blob: await canvasBlob(к.canvas) }))) });
}
$('btn-uv-png').addEventListener('click', saveUVPng);
$('btn-uv-rebuild').addEventListener('click', rebuildOverlappingUV);

const aboutModal = createAboutModal({ version: APP_VERSION, icon: значокПрограммы });

/* «Вид в PNG» — снимок модели в текущем ракурсе на прозрачном фоне. */
const viewPngModal = createViewPngModal({
  viewSize: () => viewport.viewSize(),
  maxSide: () => viewport.maxRenderSide(),
  save: async ({ w, h, ss }) => {
    const имя = `${safeName(имяМодели().replace(/\.[^.]+$/, '') || 'model')}_view.png`;
    let место;
    try { место = await pickFile(имя); } catch (err) { console.warn(err); }
    if (место === null) { setStatusHint(t('save.cancelled')); return; }
    return withBusy('busy.view', async () => {
      try {
        const картинка = viewport.renderView(w, h, ss);
        const холст = document.createElement('canvas');
        холст.width = w; холст.height = h;
        холст.getContext('2d').putImageData(картинка, 0, 0);
        const итог = await writeFile(место, await canvasBlob(холст), имя);
        setStatusHint(t('status.viewSaved', w, h));
        сообщитьОСохранении(итог);
      } catch (err) {
        провалСохранения(err);
      }
    }, w, h);
  },
});
$('btn-view-png').addEventListener('click', () => {
  if (!targets.size) { setStatusHint(t('status.noModel')); return; }
  viewPngModal.open();
});

/* ── Клавиатура ────────────────────────────────────────────────── */

const TOOL_KEYS = { l: 'lasso', v: 'select', h: 'pan', o: 'orbit', z: 'zoom', b: 'brush', e: 'eraser', i: 'eyedropper', f: 'fill-faces', g: 'fill-island', r: 'rect', c: 'ellipse', t: 'text', a: 'decal' };
const VIEW_KEYS = { 1: 'front', 2: 'back', 3: 'left', 4: 'right', 6: 'top', 7: 'bottom', 0: 'user' };

/**
 * Печатает ли человек текст — тогда клавиши его, а не инструмента.
 * 🔴 Ползунок, галка и кнопка фокус держат, но текста в них нет: раньше
 * после любого ползунка молчали ⌘Z и все клавиши инструментов — событие
 * доходило до страницы, а обработчик его пропускал.
 */
const NOT_TEXT = new Set(['range', 'checkbox', 'radio', 'button', 'color', 'file', 'submit', 'reset']);
function typingInto(el, e) {
  if (!el || el === document.body) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') return !NOT_TEXT.has(el.type);
  // В списке буквы листают пункты, а сочетания с ⌘ ему не нужны.
  if (el.tagName === 'SELECT') return !(e.metaKey || e.ctrlKey);
  return false;
}

window.addEventListener('keydown', (e) => {
  if (typingInto(e.target, e)) return;

  // Пробел — временный режим перемещения, как принято в графических пакетах.
  if (e.code === 'Space') {
    e.preventDefault();
    if (!spaceDown) { spaceDown = true; uvEditor.spaceDown = true; viewport.setLeftButtonPan(true); }
    return;
  }

  // Выделение — те же сочетания, что в Photoshop.
  if (e.metaKey || e.ctrlKey) {
    const kk = e.key.toLowerCase();
    if (kk === 's') { e.preventDefault(); saveProject(e.shiftKey); return; }
    if (kk === 'a' && !e.shiftKey) { e.preventDefault(); selectAll(); return; }
    if (kk === 'd' && !e.shiftKey) { e.preventDefault(); clearSelection(); return; }
    if (kk === 'i' && e.shiftKey) { e.preventDefault(); invertSelection(); return; }
  }
  if (!e.metaKey && !e.ctrlKey && !e.altKey && lassoKey(e.key)) { e.preventDefault(); return; }
  if (!e.metaKey && !e.ctrlKey && !e.altKey && decal.quad && state.tool === 'decal') {
    if (e.key === 'Enter') { e.preventDefault(); applyDecal(); return; }
    if (e.key === 'Escape') { e.preventDefault(); cancelDecal(); return; }
  }

  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    if (e.shiftKey) history.redo(); else history.undo();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey) return;

  if (e.key === 'Tab') { e.preventDefault(); toggleAllPanels(); return; }
  if (e.key === 'Home') { viewport.centerCamera(); return; }
  if (e.key === 'F1') { e.preventDefault(); helpModal.open(); return; }

  const k = e.key.toLowerCase();
  // L переключает вольное лассо и лассо по точкам — как Shift+L в Photoshop.
  if (k === 'l' && state.tool === 'lasso') { setTool('lasso-poly'); return; }
  if (TOOL_KEYS[k]) { setTool(TOOL_KEYS[k]); return; }
  if (k === 'u') { setUVOpen(!state.uvOpen); return; }
  if (k === '5') { setProjection(viewport.projection === 'ortho' ? 'persp' : 'ortho'); return; }
  if (VIEW_KEYS[k]) { applyView(VIEW_KEYS[k]); return; }

  if (e.key === '[' || e.key === ']') {
    state.sizePct = +(state.sizePct * (e.key === ']' ? 1.25 : 0.8)).toPrecision(3);
    syncBrushLabels();      // прижмёт к пределам и поставит ползунок
    uvEditor.draw();
  }
});

const releaseSpace = () => {
  if (!spaceDown) return;
  spaceDown = false;
  uvEditor.spaceDown = false;
  // 🔴 Не просто выключаем: у инструмента сдвига левая кнопка так и должна
  // остаться сдвигом. Пробел его лишь временно повторяет.
  viewport.setLeftButtonPan(state.tool === 'pan');
};
window.addEventListener('keyup', (e) => { if (e.code === 'Space') releaseSpace(); });
window.addEventListener('blur', releaseSpace);

/* ── Покраска из LevelMaker ────────────────────────────────────── */

/**
 * Задание LevelMaker: модель открывается сама, «Сохранить и вернуть» пишет
 * результат туда, где его ждут (`src/levelmaker.js`, `electron/levelmaker.cjs`).
 * Выдача — те же файлы, что «Сохранить как»: GLB, а с лицом — набор лица.
 */
const askSaveModal = createAskSaveModal();
const levelmaker = createLevelMaker({
  viewport,
  isUnsaved: () => !!state.unsaved,
  markSaved: () => { state.unsaved = false; },
  saveProject: () => saveProject(false),
  askSave: (имя) => askSaveModal.ask(имя),
  openBuffer: (буфер, имя) => openBuffer(буфер, имя),
  hint: (текст) => setStatusHint(текст),
  build: async (основа, levelmakerMeta) => {
    if (!targets.size || !viewport.model) throw new Error(t('save.nothing'));
    const файлы = await файлыДляИгры(основа);
    const байты = async (b) => new Uint8Array(await b.arrayBuffer());
    const [модель, ...спутники] = файлы;
    return {
      model: await байты(модель.blob),
      extras: await Promise.all(спутники.map(async (f) => ({ name: f.name, bytes: await байты(f.blob) }))),
      project: levelmakerMeta ? await собратьПроект({ levelmaker: levelmakerMeta }) : null,
    };
  },
});

// Модель заменили или закрыли — прежние файлы и референсы к новой не относятся.
// 🔴 `projectHandle` раньше переживал открытие другой модели, и ⌘S молча
// записывал её поверх чужого проекта.
{
  const заданиеЗакрыто = viewport.onModelReplaced;
  viewport.onModelReplaced = () => {
    projectHandle = null;
    Object.assign(файлы, { project: null, source: null, demo: false, opened: false });
    референсы.clear();
    заданиеЗакрыто?.();
  };
}

/* ── Меню программы ────────────────────────────────────────────── */

const MOD = navigator.userAgent.includes('Mac') ? '⌘' : 'Ctrl+';

const menuBar = new MenuBar($('menubar'), [
  { title: () => t('menu.file'), items: [
    { label: () => t('file.start'), action: () => welcome.show() },
    '-',
    { label: () => t('file.open'), action: () => $('file-input').click() },
    { label: () => t('file.demo'), action: открытьДемо },
    '-',
    { label: () => t('file.saveProject'), hint: MOD + 'S', disabled: () => !targets.size, action: () => saveProject(false) },
    { label: () => t('file.saveProjectAs'), hint: '⇧' + MOD + 'S', disabled: () => !targets.size, action: () => saveProject(true) },
    '-',
    { label: () => t('lm.return', levelmaker.caller()), hidden: () => !levelmaker.active(), action: () => levelmaker.send() },
    { label: () => t('file.saveAs'), disabled: () => !targets.size, action: () => saveAsModal.open() },
    { label: () => t('file.savePng'), disabled: () => !targets.size, action: saveTextures },
    '-',
    { label: () => `${t('file.texSize')}: 512`, radio: () => state.texSize === 512, action: () => setTexSize(512) },
    { label: () => `${t('file.texSize')}: 1024`, radio: () => state.texSize === 1024, action: () => setTexSize(1024) },
    { label: () => `${t('file.texSize')}: 2048`, radio: () => state.texSize === 2048, action: () => setTexSize(2048) },
    '-',
    { label: () => t('file.settings'), action: () => settingsModal.open() },
  ] },

  { title: () => t('menu.edit'), items: [
    { label: () => t('edit.undo'), hint: MOD + 'Z', disabled: () => !history.canUndo, action: () => history.undo() },
    { label: () => t('edit.redo'), hint: '⇧' + MOD + 'Z', disabled: () => !history.canRedo, action: () => history.redo() },
    '-',
    { label: () => t('edit.toStart'), disabled: () => !history.canUndo, action: () => history.goto(-1) },
    { label: () => t('edit.toEnd'), disabled: () => !history.canRedo, action: () => history.goto(history.entries.length - 1) },
  ] },

  { title: () => t('menu.select'), items: [
    { label: () => t('select.all'), hint: MOD + 'A', disabled: () => !targets.size, action: selectAll },
    { label: () => t('select.none'), hint: MOD + 'D', disabled: () => !hasSelection(), action: clearSelection },
    { label: () => t('select.invert'), hint: '⇧' + MOD + 'I', disabled: () => !hasSelection(), action: invertSelection },
  ] },

  { title: () => t('menu.layer'), items: [
    { label: () => t('layer.new'), action: addLayer },
    { label: () => t('layer.remove'), disabled: () => (refLayers()?.length ?? 0) <= 1, action: removeLayer },
    '-',
    { label: () => t('layer.blend.normal'), radio: () => currentBlend() === 'normal', action: () => setBlend('normal') },
    { label: () => t('layer.blend.multiply'), radio: () => currentBlend() === 'multiply', action: () => setBlend('multiply') },
    { label: () => t('layer.blend.screen'), radio: () => currentBlend() === 'screen', action: () => setBlend('screen') },
  ] },

  { title: () => t('menu.view'), items: [
    { label: () => t('view.front'), hint: '1', radio: () => viewport.currentViewName() === 'front', action: () => applyView('front') },
    { label: () => t('view.back'), hint: '2', radio: () => viewport.currentViewName() === 'back', action: () => applyView('back') },
    { label: () => t('view.left'), hint: '3', radio: () => viewport.currentViewName() === 'left', action: () => applyView('left') },
    { label: () => t('view.right'), hint: '4', radio: () => viewport.currentViewName() === 'right', action: () => applyView('right') },
    { label: () => t('view.top'), hint: '6', radio: () => viewport.currentViewName() === 'top', action: () => applyView('top') },
    { label: () => t('view.bottom'), hint: '7', radio: () => viewport.currentViewName() === 'bottom', action: () => applyView('bottom') },
    { label: () => t('view.user'), hint: '0', action: () => applyView('user') },
    '-',
    { label: () => t('view.ortho'), hint: '5', checked: () => viewport.projection === 'ortho',
      action: () => setProjection(viewport.projection === 'ortho' ? 'persp' : 'ortho') },
    { label: () => t('view.fit'), hint: 'Home', action: () => viewport.centerCamera() },
    '-',
    { label: () => t('pose.front'), disabled: () => !viewport.model, action: () => applyPose('front') },
    { label: () => t('pose.up'), disabled: () => !viewport.model, action: () => applyPose('up') },
    { label: () => t('pose.left'), disabled: () => !viewport.model, action: () => applyPose('left') },
    { label: () => t('pose.right'), disabled: () => !viewport.model, action: () => applyPose('right') },
    { label: () => t('pose.reset'), disabled: () => !viewport.model, action: () => applyPose('reset') },
    '-',
    { label: () => t('view.pivot.world'), radio: () => state.pivot === 'world', action: () => setPivot('world') },
    { label: () => t('view.pivot.local'), radio: () => state.pivot === 'local', action: () => setPivot('local') },
    { label: () => t('view.pivot.camera'), radio: () => state.pivot === 'camera', action: () => setPivot('camera') },
    '-',
    { label: () => t('vm.material'), radio: () => state.viewMode === 'material', action: () => setViewMode('material') },
    { label: () => t('vm.clay'), radio: () => state.viewMode === 'clay', action: () => setViewMode('clay') },
    { label: () => t('vm.wire'), radio: () => state.viewMode === 'wire', action: () => setViewMode('wire') },
    { label: () => t('vm.normals'), radio: () => state.viewMode === 'normals', action: () => setViewMode('normals') },
    '-',
    { label: () => t('vm.facets'), checked: () => state.facets, action: () => setFacets(!state.facets) },
    { label: () => t('light.unlit'), checked: () => state.unlit, action: () => setUnlit(!state.unlit) },
    { label: () => t('light.spin'), checked: () => viewport.spin, action: () => setSpin(!viewport.spin) },
    { label: () => t('view.grid'), checked: () => state.grid, action: () => setGrid(!state.grid) },
  ] },

  { title: () => t('menu.tool'), items: [
    { label: () => t('tool.brush'), hint: 'B', radio: () => state.tool === 'brush', action: () => setTool('brush') },
    { label: () => t('tool.eraser'), hint: 'E', radio: () => state.tool === 'eraser', action: () => setTool('eraser') },
    { label: () => t('tool.eyedropper'), hint: 'I', radio: () => state.tool === 'eyedropper', action: () => setTool('eyedropper') },
    '-',
    { label: () => t('tool.select'), hint: 'V', radio: () => state.tool === 'select', action: () => setTool('select') },
    '-',
    { label: () => t('tool.pan'), hint: 'H', radio: () => state.tool === 'pan', action: () => setTool('pan') },
    { label: () => t('tool.orbit'), hint: 'O', radio: () => state.tool === 'orbit', action: () => setTool('orbit') },
    { label: () => t('tool.zoom'), hint: 'Z', radio: () => state.tool === 'zoom', action: () => setTool('zoom') },
    '-',
    { label: () => t('tool.fillFaces'), hint: 'F', radio: () => state.tool === 'fill-faces', action: () => setTool('fill-faces') },
    { label: () => t('tool.fillIsland'), hint: 'G', radio: () => state.tool === 'fill-island', action: () => setTool('fill-island') },
    { label: () => t('tool.fillLayer'), radio: () => state.tool === 'fill-layer', action: () => setTool('fill-layer') },
    '-',
    { label: () => t('tool.lasso'), hint: 'L', radio: () => state.tool === 'lasso', action: () => setTool('lasso') },
    { label: () => t('tool.lassoPoly'), hint: 'L L', radio: () => state.tool === 'lasso-poly', action: () => setTool('lasso-poly') },
    '-',
    { label: () => t('tool.rect'), hint: 'R', radio: () => state.tool === 'rect', action: () => setTool('rect') },
    { label: () => t('tool.ellipse'), hint: 'C', radio: () => state.tool === 'ellipse', action: () => setTool('ellipse') },
    { label: () => t('tool.text'), hint: 'T', radio: () => state.tool === 'text', action: () => setTool('text') },
    { label: () => t('tool.decal'), hint: 'A', radio: () => state.tool === 'decal', action: () => setTool('decal') },
    '-',
    { label: () => t('tool.brushes'), action: () => brushModal.open() },
    { label: () => t('tool.materials'), action: () => materialModal.open() },
  ] },

  { title: () => t('menu.effects'), items: [
    { label: () => t('fx.pixel'), checked: () => viewport.pixelArt.enabled,
      action: () => setEffect('pixelArt', { enabled: !viewport.pixelArt.enabled }) },
    { label: () => t('fx.pixelSettings'), action: () => EFFECTS.pixelArt.modal.open() },
    '-',
    { label: () => t('fx.anime'), checked: () => viewport.anime.enabled,
      action: () => setEffect('anime', { enabled: !viewport.anime.enabled }) },
    { label: () => t('fx.animeSettings'), action: () => EFFECTS.anime.modal.open() },
  ] },

  { title: () => t('menu.panels'), items: [
    { label: () => t('panels.uv'), hint: 'U', checked: () => state.uvOpen, action: () => setUVOpen(!state.uvOpen) },
    { label: () => t('panels.uvWire'), checked: () => state.showWire, action: () => setShowWire(!state.showWire) },
    '-',
    { label: () => t('panels.tools'), checked: () => !app.classList.contains('no-tools'),
      action: () => togglePanel('no-tools', $('btn-tools-toggle')) },
    { label: () => t('panels.side'), checked: () => !app.classList.contains('no-side'),
      action: () => togglePanel('no-side', $('btn-side-toggle')) },
    { label: () => t('panels.hideAll'), hint: 'Tab', action: toggleAllPanels },
  ] },

  { title: () => t('menu.help'), items: [
    { label: () => t('help.keys'), hint: 'F1', action: () => helpModal.open() },
    '-',
    { label: () => t('about.menu'), action: () => aboutModal.open() },
  ] },
]);

/**
 * Смена языка на лету. Меню и разметка перечитывают ключи, а всё, что
 * собрано из строк в коде — подписи кисти, имя материала, слои, история,
 * строка состояния, — пересчитывается заново. Покраска при этом остаётся:
 * ради переключения языка терять работу незачем.
 */
onLangChange(() => {
  menuBar.relabel();
  applyDOM();

  syncBrushLabels();
  syncMaterialChip();
  syncFace();
  syncZones();
  syncLayers();
  renderHistory();
  syncStatusModel();
  syncPerf();
  syncShapeUI();
  syncDecalUI();
  syncStatusCounts();
  syncModelNotes();
  syncModelInfo();
  // Список развёрток строится кодом: «N трис» на вчерашнем языке остался бы
  // висеть, пока не откроют другую модель.
  renderUVList();
  document.querySelector('#statusbar .hint').textContent = HINT();
});

/* ── Старт ─────────────────────────────────────────────────────── */

(function restoreUI() {
  const p = loadPrefs();
  if (p.sections) {
    for (const [key, open] of Object.entries(p.sections)) {
      const s = document.querySelector(`.section[data-key="${key}"]`);
      if (s) s.dataset.open = open;
    }
  }
  if (p.uvWidth) document.documentElement.style.setProperty('--uv-width', p.uvWidth.trim());
  if (p.sideWidth) document.documentElement.style.setProperty('--side-w', p.sideWidth);
  if (p['no-tools']) { app.classList.add('no-tools'); }
  if (p['no-side']) { app.classList.add('no-side'); }
  $('btn-tools-toggle').classList.toggle('on', !app.classList.contains('no-tools'));
  $('btn-side-toggle').classList.toggle('on', !app.classList.contains('no-side'));
  setUVOpen(!!p.uvOpen);
})();

setMaterial({ color: state.color, name: () => t('mat.paint') });
syncShapeUI();
setTool('brush');
setProjection('persp');
setGrid(true);
{
  const p = loadPrefs();
  state.facets = p.facets !== false;   // по умолчанию включены: low-poly видно гранями
  if (p.light) Object.assign(state.light, p.light);
  viewport.setLight(state.light);
}
applyShading();
// Ждём дракона до всего остального: файл из Finder или задание LevelMaker,
// пришедшие следом, должны лечь поверх демо, а не под него.
try { await открытьДемо(); } catch (e) { bootErrors.push(String(e?.stack || e)); }
setPivot(loadPrefs().pivot || 'local');
syncViewUI();

// Перевести разметку и принимать все форматы, которые умеем читать.
applyDOM();
syncStatusModel();   // applyDOM() прошёл по разметке — вернуть имя модели на место
$('file-input').accept = acceptAttribute() + ',.' + PROJECT_EXT;

// Начальный экран — поверх готовой программы: под ним уже стоит демо-модель,
// поэтому закрыть его можно в любой момент и сразу красить.
if (loadPrefs().showWelcome !== false) welcome.show();

// Доступ из консоли браузера — чтобы проверять инструмент вручную и видеть,
// куда попадает луч, не угадывая координаты по скриншоту.
window.__paint = { viewport, uvEditor, viewCube, menuBar, brushModal, materialModal, helpModal,
  saveAsModal, settingsModal, welcome, targets, state, history,
  setTool, setColor, setMaterial, setLang, getLang, saveAs, openBuffer, openFile, bootErrors, decal,
  // Для проверок (`tests/`): тот же путь, что «Сохранить как ▸ GLB», без окна сохранения.
  exportGLB: () => viewport.inFileSpace(() => exportGLTF(viewport.model, картыДляЭкспорта(true), true)),
  projectBytes: () => собратьПроект(),
  // Лицо — те же функции, что у кнопок панели «Лицо».
  faceFromSelection: лицоИзВыделения, faceFromMaterial: лицоПоМатериалу, removeFace: убратьЛицо,
  faceAdd: добавитьВыражение, faceSelect: выбратьВыражение, faceDelete: удалитьВыражение, showExpression: показатьВыражение,
  faceOverlay: наложитьСпереди, faceOverlayEdit: поправитьНаложение, faceClear: стеретьВыражение, decal, cancelDecal, applyDecal, faceFiles: файлыЛица, faceCommit: () => SLOTS.forEach(зафиксировать), setMouth: включитьРот, blink: моргнуть, talk: говорить,
  // Зоны и выгрузка «Для игры» — те же функции, что у кнопок панели «Зоны».
  zoneFromSelection: (имя) => создатьЗону(имя), zoneUpdate: обновитьЗону, zoneSelect: выбратьЗону, zoneDelete: (k) => { state.zones.splice(k, 1); syncZones(); syncZoneHighlight(); },
  zoneRename: переименоватьЗону, zoneEye: глазЗоны, uvPart: () => (открытаЧасть?.name ?? открытаЧасть), gameFiles: файлыДляИгры, exportOBJ: (основа) => viewport.inFileSpace(() => exportOBJ(viewport.model, картыДляЭкспорта(), основа)),
  selectTris: (mesh, tris) => {
    const tg = targets.get(mesh);
    applySelection(new Map([[tg, faceMaskOf(mesh.userData.paintCache, tg.size, tris).mask]]), 'new');
  },
  addVariant, включитьВариант, levelmaker, toastState, saveProject, references: референсы, busyState,
  unsaved: () => ({ ...несохранено }) };

// Оболочка: файлы, которыми открыли программу (задание LevelMaker — в
// levelmaker.js, модель или проект — как перетаскиванием). Страница готова —
// можно присылать.
if (window.painterHost?.host) {
  window.painterHost.host.onOpenFile(({ name, bytes, path }) => {
    openBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), name, null, path);
  });
  window.painterHost.host.ready();
}
