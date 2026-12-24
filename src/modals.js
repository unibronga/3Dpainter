/**
 * Модальные окна: расширенный выбор кисти и выбор материала с цветом.
 *
 * В боковой панели остаётся только то, что нужно каждую минуту (размер,
 * жёсткость, нажим, текущий цвет). Всё остальное — библиотека кистей, зерно и
 * разброс, подбор цвета и библиотека материалов — живёт здесь: иначе панель
 * растёт до нечитаемости.
 */

import { drawBrushSample } from './painter.js';
import { drawMaterialBall } from './matball.js';
import { PATTERNS, drawPatternSample } from './patterns.js';
import { PALETTE, SIZE_STEPS } from './ui.js';
import { rgbToHex, hexToRgb } from './ui.js';
import { t, onLangChange, LANGS } from './i18n.js';
import { themeColor } from './theme.js';

/* ── Библиотека кистей ─────────────────────────────────────────── */

export const BRUSH_PRESETS = [
  { key: 'preset.hardRound', brush: { hardness: 1, flow: 1, grain: 0, shape: 'round', spacing: 0.25, scatter: 0 } },
  { key: 'preset.softRound', brush: { hardness: 0.15, flow: 1, grain: 0, shape: 'round', spacing: 0.2, scatter: 0 } },
  { key: 'preset.marker', brush: { hardness: 0.9, flow: 0.85, grain: 0, shape: 'round', spacing: 0.12, scatter: 0 } },
  { key: 'preset.ink', brush: { hardness: 1, flow: 1, grain: 0, shape: 'round', spacing: 0.05, scatter: 0 } },
  { key: 'preset.pencil', brush: { hardness: 0.95, flow: 0.55, grain: 0.3, shape: 'round', spacing: 0.08, scatter: 0.03 } },
  { key: 'preset.airbrush', brush: { hardness: 0, flow: 0.22, grain: 0, shape: 'round', spacing: 0.06, scatter: 0 } },
  { key: 'preset.pastel', brush: { hardness: 0.5, flow: 0.9, grain: 0.5, shape: 'round', spacing: 0.18, scatter: 0.06 } },
  { key: 'preset.dryBrush', brush: { hardness: 0.6, flow: 0.95, grain: 0.7, shape: 'round', spacing: 0.3, scatter: 0.12 } },
  { key: 'preset.chalk', brush: { hardness: 0.35, flow: 1, grain: 0.85, shape: 'round', spacing: 0.22, scatter: 0.05 } },
  { key: 'preset.sponge', brush: { hardness: 0.25, flow: 0.7, grain: 0.9, shape: 'round', spacing: 0.45, scatter: 0.4 } },
  { key: 'preset.spatter', brush: { hardness: 0.5, flow: 0.8, grain: 0.55, shape: 'round', spacing: 0.6, scatter: 0.7 } },
  { key: 'preset.scratches', brush: { hardness: 1, flow: 0.9, grain: 0.8, shape: 'round', spacing: 0.75, scatter: 0.85 } },
  { key: 'preset.squareBrush', brush: { hardness: 1, flow: 1, grain: 0, shape: 'square', spacing: 0.3, scatter: 0 } },
  { key: 'preset.flatChisel', brush: { hardness: 0.85, flow: 1, grain: 0.15, shape: 'square', spacing: 0.15, scatter: 0 } },
  { key: 'preset.softSquare', brush: { hardness: 0.25, flow: 1, grain: 0, shape: 'square', spacing: 0.2, scatter: 0 } },
  { key: 'preset.plaster', brush: { hardness: 0.7, flow: 1, grain: 0.6, shape: 'square', spacing: 0.5, scatter: 0.45 } },
];

const BRUSH_KEYS = ['hardness', 'flow', 'grain', 'shape', 'spacing', 'scatter'];

/* ── Библиотека материалов ─────────────────────────────────────── */

/**
 * У группы своя поверхность: дерево матовое, металл гладкий и отражающий,
 * вода почти зеркальная. Выбор материала ставит и цвет, и поверхность —
 * иначе шар в библиотеке обещал бы одно, а модель показывала другое.
 */
export const MATERIAL_GROUPS = [
  // Обычная краска: ни узора, ни блеска — просто цвет. Самый частый случай,
  // поэтому стоит первым.
  { key: 'matgroup.paint', roughness: 0.9, metalness: 0, colors: PALETTE },

  { key: 'matgroup.wood', roughness: 0.95, metalness: 0, pattern: { id: 'wood', scale: 9, contrast: 1.2 },
    colors: ['#9b7653', '#6b4f3a', '#c8a074', '#4a3728', '#b98c5a', '#7d5d42'] },
  { key: 'matgroup.stone', roughness: 0.92, metalness: 0, pattern: { id: 'stone', scale: 7, contrast: 1.1 },
    colors: ['#a8a49b', '#6e6a63', '#d9d4c7', '#4a4844', '#8d9096', '#5d5f63'] },
  { key: 'matgroup.brick', roughness: 0.95, metalness: 0, pattern: { id: 'brick', scale: 5, contrast: 1.4 },
    colors: ['#b0563c', '#8d4a36', '#c98f6b', '#6d6a66', '#a89880', '#7a3f2e'] },
  { key: 'matgroup.metal', roughness: 0.3, metalness: 1, pattern: { id: 'scratch', scale: 8, contrast: 1 },
    colors: ['#b9bec6', '#7d848d', '#565c66', '#c9a227', '#b87333', '#3f444b'] },
  { key: 'matgroup.green', roughness: 1, metalness: 0, pattern: { id: 'grass', scale: 9, contrast: 1.2 },
    colors: ['#8fae5a', '#4f7a4b', '#2f5d50', '#b5c96a', '#35553a', '#6d9150'] },
  { key: 'matgroup.earth', roughness: 1, metalness: 0, pattern: { id: 'noise', scale: 9, contrast: 0.8 },
    colors: ['#b08050', '#8a5e3c', '#d9b483', '#5e4530', '#c99a6b', '#6f4e33'] },
  { key: 'matgroup.water', roughness: 0.1, metalness: 0, opacity: 0.8,
    colors: ['#56809e', '#2f4858', '#7fb0c4', '#1e3644', '#9fd0d9', '#3d6b83'] },
  { key: 'matgroup.fabric', roughness: 1, metalness: 0, pattern: { id: 'noise', scale: 14, contrast: 0.5 },
    colors: ['#c8563c', '#e0a355', '#f2d6a2', '#7a4b6b', '#3c4a6b', '#a33f2e'] },
  { key: 'matgroup.glass', roughness: 0.06, metalness: 0, opacity: 0.25,
    colors: ['#cfe3e8', '#9fc2cc', '#6f97a4', '#d6c9e0', '#b7d6b2', '#e8e4dc'] },
  { key: 'matgroup.rust', roughness: 0.85, metalness: 0.35, pattern: { id: 'rust', scale: 8, contrast: 1.3 },
    colors: ['#8a4b2a', '#6d3a20', '#a86336', '#4f2e1c', '#93664a', '#5c4534'] },
  { key: 'matgroup.lightShadow', roughness: 0.85, metalness: 0,
    colors: ['#ffffff', '#e8e4dc', '#a09c94', '#3c3a37', '#1e1c1a', '#ffd9a0'] },
];

/** Материал из группы и цвета — с узором, поверхностью и прозрачностью. */
export function materialFrom(group, hex) {
  const color = hexToRgb(hex);
  return {
    color,
    // Второй цвет узора — затемнение основного: так узор читается на любом
    // цвете и не требует ручной настройки на каждый материал.
    color2: color.map((v) => Math.round(v * 0.55)),
    pattern: group.pattern ? { ...group.pattern } : { id: 'none', scale: 8, contrast: 1 },
    roughness: group.roughness,
    metalness: group.metalness,
    opacity: group.opacity ?? 1,
    name: () => `${t(group.key)} · ${hex.toUpperCase()}`,
  };
}

/** Поверхность — только для показа: в выдачу материалы идут плоскими. */
export const SURFACES = [
  { key: 'surface.matte', roughness: 1.0, metalness: 0 },
  { key: 'surface.normal', roughness: 0.9, metalness: 0 },
  { key: 'surface.smooth', roughness: 0.45, metalness: 0 },
  { key: 'surface.metal', roughness: 0.3, metalness: 1 },
];

/* ── Преобразования цвета ──────────────────────────────────────── */

export function rgbToHsv([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, max ? d / max : 0, max];
}

export function hsvToRgb(h, s, v) {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const t = [[c, x, 0], [x, c, 0], [0, c, x], [0, x, c], [x, 0, c], [c, 0, x]][Math.floor(h / 60) % 6];
  return t.map((k) => Math.round((k + m) * 255));
}

/** Ряд оттенков одного цвета: от тени к свету. Основа зонирования low-poly. */
export function shadesOf(rgb) {
  const [h, s, v] = rgbToHsv(rgb);
  const steps = [0.35, 0.52, 0.7, 0.85, 1, 1.12, 1.26, 1.45];
  return steps.map((k) => {
    const nv = Math.max(0.02, Math.min(1, v * k));
    // К свету цвет чуть блёкнет, к тени — насыщается: так работает глаз.
    const ns = Math.max(0, Math.min(1, s * (k > 1 ? 1 - (k - 1) * 0.5 : 1 + (1 - k) * 0.25)));
    return hsvToRgb(h, ns, nv);
  });
}

/* ── Оболочка окна ─────────────────────────────────────────────── */

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}

/**
 * Узел с переводимой надписью: текст ставится сразу, а ключ остаётся в
 * разметке, и applyDOM() перечитает его при смене языка. Так окна не надо
 * пересобирать — а пересобрать их значило бы потерять начатый выбор.
 */
function elT(tag, cls, ключ) {
  const n = el(tag, cls, t(ключ));
  n.dataset.i18n = ключ;
  return n;
}

/** То же для подсказки. */
function tip(узел, ключ) {
  узел.dataset.i18nTitle = ключ;
  узел.title = t(ключ);
  return узел;
}

class Modal {
  constructor(titleKey, cls = '') {
    this.back = el('div', 'modal-back');
    this.box = el('div', 'modal ' + cls);

    const head = el('div', 'modal-head');
    head.appendChild(elT('span', 't', titleKey));
    const x = el('button', 'modal-x', '×');
    tip(x, 'modal.closeTip');
    x.addEventListener('click', () => this.cancel());
    head.appendChild(x);

    this.body = el('div', 'modal-body');
    this.box.append(head, this.body);

    this.foot = el('div', 'modal-foot');
    this.box.appendChild(this.foot);

    this.back.appendChild(this.box);
    document.body.appendChild(this.back);

    this.back.addEventListener('pointerdown', (e) => { if (e.target === this.back) this.cancel(); });
  }

  /** Закрытие «мимо окна» и Esc считаются отказом, а не подтверждением. */
  cancel() {
    if (this.onCancel) this.onCancel();
    this.close();
  }

  open() {
    this.back.classList.add('open');
    if (this.onOpen) this.onOpen();
    Modal.current = this;
  }

  close() {
    this.back.classList.remove('open');
    if (Modal.current === this) Modal.current = null;
  }
}
Modal.current = null;

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && Modal.current) Modal.current.cancel();
});

/* ── Ряд с ползунком ───────────────────────────────────────────── */

function slider(parent, labelKey, min, max, step, get, set, fmt) {
  const row = el('div', 'row');
  row.appendChild(elT('label', null, labelKey));
  const inp = el('input');
  inp.type = 'range';
  inp.min = min; inp.max = max; inp.step = step;
  const val = el('span', 'val');
  row.append(inp, val);
  parent.appendChild(row);

  const sync = () => { inp.value = get(); val.textContent = fmt(get()); };
  inp.addEventListener('input', () => { set(+inp.value); val.textContent = fmt(+inp.value); });
  sync();
  return sync;
}

/* ── Окно кистей ───────────────────────────────────────────────── */

export function createBrushModal(api) {
  const m = new Modal('brush.modalTitle', 'wide');

  const preview = el('canvas', 'brush-preview');
  preview.width = 600; preview.height = 96;
  m.body.appendChild(preview);

  m.body.appendChild(elT('div', 'modal-sub', 'brush.presets'));
  const grid = el('div', 'brush-grid');
  m.body.appendChild(grid);

  const cards = BRUSH_PRESETS.map((p) => {
    const card = el('button', 'brush-card');
    const c = el('canvas');
    c.width = 150; c.height = 46;
    card.append(c, elT('span', 'n', p.key));
    card.addEventListener('click', () => { api.setBrush({ ...p.brush }); refresh(); });
    grid.appendChild(card);
    return { card, canvas: c, preset: p };
  });

  m.body.appendChild(elT('div', 'modal-sub', 'brush.settings'));
  const opts = el('div', 'modal-grid2');
  m.body.appendChild(opts);
  const colA = el('div'); const colB = el('div');
  opts.append(colA, colB);

  const b = () => api.getBrush();

  /**
   * Перерисовать образец сверху и подсветку карточек, не трогая сами
   * ползунки: их сейчас тянет рука, дёргать их значения нельзя.
   */
  function redraw() {
    drawBrushSample(preview, b(), api.getColor());
    markCards();
  }

  const tweak = (patch) => { api.setBrush(patch); redraw(); };

  const syncs = [];
  syncs.push(slider(colA, 'brush.size', 0, SIZE_STEPS, 1, api.getSizePos, (p) => { api.setSizePos(p); redraw(); }, (p) => api.sizeLabel(p)));
  syncs.push(slider(colA, 'brush.hardness', 0, 100, 1, () => Math.round(b().hardness * 100), (v) => tweak({ hardness: v / 100 }), (v) => v + '%'));
  syncs.push(slider(colA, 'brush.flow', 1, 100, 1, () => Math.round(b().flow * 100), (v) => tweak({ flow: v / 100 }), (v) => v + '%'));
  syncs.push(slider(colB, 'brush.grain', 0, 100, 1, () => Math.round((b().grain || 0) * 100), (v) => tweak({ grain: v / 100 }), (v) => v + '%'));
  syncs.push(slider(colB, 'brush.spacing', 3, 80, 1, () => Math.round((b().spacing ?? 0.25) * 100), (v) => tweak({ spacing: v / 100 }), (v) => v + '%'));
  syncs.push(slider(colB, 'brush.scatter', 0, 100, 1, () => Math.round((b().scatter || 0) * 100), (v) => tweak({ scatter: v / 100 }), (v) => v + '%'));

  const shapeRow = el('div', 'row wide');
  shapeRow.appendChild(elT('label', null, 'brush.shape'));
  const shapeBox = el('div', 'seg');
  const shapeBtns = [['round', 'brush.round'], ['square', 'brush.square']].map(([id, ключ]) => {
    const btn = elT('button', 'btn', ключ);
    btn.addEventListener('click', () => { tweak({ shape: id }); syncShape(); });
    shapeBox.appendChild(btn);
    return { btn, id };
  });
  shapeRow.appendChild(shapeBox);
  opts.appendChild(shapeRow);

  const syncShape = () => shapeBtns.forEach(({ btn, id }) => btn.classList.toggle('on', (b().shape || 'round') === id));

  function markCards() {
    const cur = b();
    for (const { card, preset } of cards) {
      card.classList.toggle('active', BRUSH_KEYS.every((k) => (preset.brush[k] ?? 0) === (cur[k] ?? 0)));
    }
  }

  function refresh() {
    const color = api.getColor();
    for (const { canvas, preset } of cards) drawBrushSample(canvas, preset.brush, color);
    redraw();
    syncShape();
    syncs.forEach((s) => s());
    if (api.onChange) api.onChange();
  }

  m.onOpen = refresh;
  onLangChange(() => refresh());
  return { open: () => m.open(), refresh, modal: m };
}

/* ── Окно материалов ───────────────────────────────────────────── */

/**
 * @param {object} api
 *   getMaterial() -> {color, alpha, roughness, metalness, name}
 *   setMaterial(patch)
 */
export function createMaterialModal(api) {
  const m = new Modal('mat.modalTitle', 'xwide');
  let snapshot = null;   // состояние на момент открытия — для «Отмены»

  const cols = el('div', 'mat-cols');
  m.body.appendChild(cols);

  /* ── Колонка 1: подбор цвета ─────────────────────────────── */
  const colPick = el('div', 'mat-col');
  colPick.appendChild(elT('div', 'modal-sub', 'mat.color'));

  const pick = el('div', 'picker');
  const sv = el('canvas', 'picker-sv');
  // Ширина — ровно то, что остаётся в колонке (254) за вычетом полосы тона
  // (24 с рамкой), промежутка (8) и своей рамки (2). При 236 палитра
  // вылезала на 16 px, и под ней появлялась горизонтальная прокрутка.
  sv.width = 220; sv.height = 190;
  const hue = el('canvas', 'picker-hue');
  hue.width = 22; hue.height = 190;
  pick.append(sv, hue);
  colPick.appendChild(pick);

  const hex = el('input', 'hex');
  hex.spellcheck = false;
  colPick.appendChild(hex);

  colPick.appendChild(elT('div', 'modal-sub', 'mat.shades'));
  const shadeRow = el('div', 'shade-row');
  colPick.appendChild(shadeRow);

  /* ── Колонка 2: что получилось ───────────────────────────── */
  const colMat = el('div', 'mat-col');
  colMat.appendChild(elT('div', 'modal-sub', 'mat.whatWePaint'));

  const bigBall = el('canvas', 'mat-big');
  bigBall.width = 180; bigBall.height = 180;
  colMat.appendChild(bigBall);

  const matName = el('div', 'mat-current-name', t('mat.paint'));
  colMat.appendChild(matName);

  colMat.appendChild(elT('div', 'modal-sub', 'mat.surface'));
  const surf = el('div', 'seg-grid');
  const surfBtns = SURFACES.map((sp) => {
    const btn = elT('button', 'btn', sp.key);
    btn.addEventListener('click', () => {
      api.setMaterial({ roughness: sp.roughness, metalness: sp.metalness });
      refreshSurface();
    });
    surf.appendChild(btn);
    return { btn, sp };
  });
  colMat.appendChild(surf);

  const surfOpts = el('div');
  colMat.appendChild(surfOpts);
  const syncRough = slider(surfOpts, 'mat.rough', 0, 100, 1,
    () => Math.round(api.getMaterial().roughness * 100),
    (v) => { api.setMaterial({ roughness: v / 100 }); refreshSurface(); }, (v) => v + '%');
  const syncMetal = slider(surfOpts, 'mat.metal', 0, 100, 1,
    () => Math.round(api.getMaterial().metalness * 100),
    (v) => { api.setMaterial({ metalness: v / 100 }); refreshSurface(); }, (v) => v + '%');
  // Потолок 90%: материал, прозрачный полностью, ничем не отличается от
  // нетронутой поверхности — такой ползунок только сбивает с толку.
  const syncOpacity = slider(surfOpts, 'mat.opacity', 0, 90, 1,
    () => Math.round((1 - api.getMaterial().opacity) * 100),
    (v) => { api.setMaterial({ opacity: 1 - v / 100 }); refreshSurface(); }, (v) => v + '%');

  colMat.appendChild(elT('div', 'modal-note', 'mat.opacityNote'));

  /* Узор материала */
  colMat.appendChild(elT('div', 'modal-sub', 'mat.patternTitle'));
  const patGrid = el('div', 'pat-grid');
  colMat.appendChild(patGrid);

  // Своя картинка — такой же источник цвета, как процедурный узор, поэтому
  // стоит в том же списке, а не отдельной кнопкой в стороне.
  const fileInput = el('input');
  fileInput.type = 'file';
  fileInput.accept = 'image/*';
  fileInput.hidden = true;
  colMat.appendChild(fileInput);

  const imgCard = el('button', 'pat-card');
  const imgCanvas = el('canvas');
  imgCanvas.width = 72; imgCanvas.height = 40;
  const imgLabel = el('span', 'n', t('mat.own'));
  imgCard.append(imgCanvas, imgLabel);
  imgCard.addEventListener('click', () => {
    if (api.getMaterial().texture) api.setMaterial({ pattern: { id: 'image' } });
    else fileInput.click();
    refreshPattern();
  });
  imgCard.addEventListener('contextmenu', (e) => { e.preventDefault(); fileInput.click(); });
  tip(imgCard, 'mat.ownTip');

  fileInput.addEventListener('change', async (e) => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const tex = await loadTextureFile(f);
      api.setMaterial({ texture: tex, pattern: { id: 'image' } });
      refreshPattern();
    } catch (err) {
      imgLabel.textContent = t('mat.readFailed');
      console.error(err);
    }
  });

  const patCards = PATTERNS.map((pt) => {
    const card = el('button', 'pat-card');
    const cv = el('canvas');
    cv.width = 72; cv.height = 40;
    card.append(cv, elT('span', 'n', pt.key));
    card.addEventListener('click', () => {
      api.setMaterial({ pattern: { id: pt.id } });
      refreshPattern();
    });
    patGrid.appendChild(card);
    return { card, canvas: cv, pt };
  });

  const patOpts = el('div');
  colMat.appendChild(patOpts);
  const syncScale = slider(patOpts, 'mat.repeat', 1, 30, 1,
    () => Math.round(api.getMaterial().pattern.scale),
    (v) => { api.setMaterial({ pattern: { scale: v } }); refreshPattern(); }, (v) => String(v));
  const syncContrast = slider(patOpts, 'mat.contrast', 10, 250, 5,
    () => Math.round(api.getMaterial().pattern.contrast * 100),
    (v) => { api.setMaterial({ pattern: { contrast: v / 100 } }); refreshPattern(); }, (v) => v + '%');

  /* ── Колонка 3: библиотека ───────────────────────────────── */
  const colLib = el('div', 'mat-col lib');
  colLib.appendChild(elT('div', 'modal-sub', 'mat.library'));
  const lib = el('div', 'mat-lib');
  colLib.appendChild(lib);

  const libBalls = [];
  MATERIAL_GROUPS.forEach((g, gi) => {
    const group = el('div', 'mat-group');
    group.dataset.open = gi === 0 ? '1' : '0';

    const head = el('button', 'mat-group-head');
    head.append(el('i', 'chev'), elT('span', 'gn', g.key), el('span', 'cnt', String(g.colors.length)));
    head.addEventListener('click', () => {
      group.dataset.open = group.dataset.open === '1' ? '0' : '1';
    });

    const body = el('div', 'mat-group-body');
    for (const c of g.colors) {
      const btn = el('button', 'mat-ball');
      const cv = el('canvas');
      cv.width = cv.height = 108;   // рисуем крупнее, показываем мельче — края чище
      btn.appendChild(cv);
      btn.title = `${t(g.key)} · ${c.toUpperCase()}`;
      const mat = materialFrom(g, c);
      btn.addEventListener('click', () => { api.setMaterial(mat); refresh(); });
      body.appendChild(btn);
      libBalls.push({ canvas: cv, mat, btn });
    }

    group.append(head, body);
    lib.appendChild(group);
  });
  let libDrawn = false;

  cols.append(colPick, colMat, colLib);

  /* ── Подвал ──────────────────────────────────────────────── */
  const hint = elT('div', 'foot-hint', 'mat.footHint');
  const cancelBtn = elT('button', 'btn', 'mat.cancel');
  const okBtn = elT('button', 'btn accent', 'mat.ok');
  cancelBtn.addEventListener('click', () => m.cancel());
  okBtn.addEventListener('click', () => m.close());
  m.foot.append(hint, cancelBtn, okBtn);

  m.onCancel = () => { if (snapshot) api.setMaterial({ ...snapshot }); };

  /* ── Отрисовка ───────────────────────────────────────────── */

  let hsv = [0, 0, 0];

  function paintSV() {
    const ctx = sv.getContext('2d');
    ctx.fillStyle = `rgb(${hsvToRgb(hsv[0], 1, 1).join(',')})`;
    ctx.fillRect(0, 0, sv.width, sv.height);

    const gw = ctx.createLinearGradient(0, 0, sv.width, 0);
    gw.addColorStop(0, '#fff'); gw.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = gw; ctx.fillRect(0, 0, sv.width, sv.height);

    const gb = ctx.createLinearGradient(0, 0, 0, sv.height);
    gb.addColorStop(0, 'rgba(0,0,0,0)'); gb.addColorStop(1, '#000');
    ctx.fillStyle = gb; ctx.fillRect(0, 0, sv.width, sv.height);

    ctx.beginPath();
    ctx.arc(hsv[1] * sv.width, (1 - hsv[2]) * sv.height, 6, 0, Math.PI * 2);
    ctx.strokeStyle = hsv[2] > 0.55 ? '#000' : '#fff';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  function paintHue() {
    const ctx = hue.getContext('2d');
    const g = ctx.createLinearGradient(0, 0, 0, hue.height);
    for (let i = 0; i <= 6; i++) g.addColorStop(i / 6, `rgb(${hsvToRgb(i * 60, 1, 1).join(',')})`);
    ctx.fillStyle = g; ctx.fillRect(0, 0, hue.width, hue.height);
    const y = (hsv[0] / 360) * hue.height;
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, Math.max(0, y - 1.5), hue.width, 3);
  }

  function paintCurrent() {
    const mt = api.getMaterial();
    // Шахматка под шаром: иначе прозрачность материала ничем себя не выдаёт.
    // Гасим шар и плотностью краски, и прозрачностью самого материала.
    drawMaterialBall(bigBall, { ...mt, alpha: mt.opacity, checker: true });
    hex.value = rgbToHex(mt.color).toUpperCase();
    matName.textContent = typeof mt.name === 'function' ? mt.name() : mt.name;
  }

  function refreshPattern() {
    const mt = api.getMaterial();
    const a = mt.color, b = mt.color2 || mt.color;
    for (const { canvas, pt, card } of patCards) {
      drawPatternSample(canvas, { ...mt.pattern, id: pt.id }, a, b);
      card.classList.toggle('active', mt.pattern.id === pt.id);
    }

    const tex = mt.texture;
    imgCard.classList.toggle('active', mt.pattern.id === 'image');
    imgLabel.textContent = tex ? (tex.name.length > 9 ? tex.name.slice(0, 8) + '…' : tex.name) : t('mat.own');
    const ic = imgCanvas.getContext('2d');
    ic.clearRect(0, 0, imgCanvas.width, imgCanvas.height);
    if (tex) {
      ic.imageSmoothingEnabled = true;
      ic.drawImage(tex.canvas, 0, 0, imgCanvas.width, imgCanvas.height);
    } else {
      ic.fillStyle = themeColor('--panel', '#242b33');
      ic.fillRect(0, 0, imgCanvas.width, imgCanvas.height);
      ic.fillStyle = themeColor('--text-dim', '#9199a3');
      ic.font = '600 15px system-ui';
      ic.textAlign = 'center'; ic.textBaseline = 'middle';
      ic.fillText('+', imgCanvas.width / 2, imgCanvas.height / 2);
    }

    syncScale(); syncContrast();
    paintCurrent();
  }

  function paintShades() {
    shadeRow.innerHTML = '';
    for (const rgb of shadesOf(api.getMaterial().color)) {
      const sw = el('button', 'swatch');
      sw.style.background = `rgb(${rgb.join(',')})`;
      sw.title = rgbToHex(rgb).toUpperCase();
      sw.addEventListener('click', () => { api.setMaterial({ color: rgb, name: () => t('mat.shade') }); refresh(); });
      shadeRow.appendChild(sw);
    }
  }

  function refreshSurface() {
    const mt = api.getMaterial();
    surfBtns.forEach(({ btn, sp }) => btn.classList.toggle('on',
      Math.abs(sp.roughness - mt.roughness) < 0.02 && Math.abs(sp.metalness - mt.metalness) < 0.02));
    syncRough(); syncMetal(); syncOpacity();
    paintCurrent();   // шар обязан отзываться на ползунок, иначе его не видно
  }

  function setFromHsv() {
    api.setMaterial({ color: hsvToRgb(hsv[0], hsv[1], hsv[2]), name: () => t('mat.paint') });
    paintSV(); paintShades(); refreshPattern();
  }

  const dragOn = (canvas, handler) => {
    let on = false;
    const go = (e) => {
      const r = canvas.getBoundingClientRect();
      handler(
        Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
        Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
      );
    };
    canvas.addEventListener('pointerdown', (e) => {
      on = true;
      try { canvas.setPointerCapture(e.pointerId); } catch { /* не беда */ }
      go(e);
    });
    canvas.addEventListener('pointermove', (e) => { if (on) go(e); });
    canvas.addEventListener('pointerup', () => { on = false; });
    canvas.addEventListener('pointercancel', () => { on = false; });
  };

  dragOn(sv, (x, y) => { hsv[1] = x; hsv[2] = 1 - y; setFromHsv(); });
  dragOn(hue, (_x, y) => { hsv[0] = y * 360; setFromHsv(); paintHue(); });

  hex.addEventListener('change', () => {
    const v = hex.value.trim();
    if (/^#?[0-9a-fA-F]{6}$/.test(v)) {
      api.setMaterial({ color: hexToRgb(v.startsWith('#') ? v : '#' + v), name: () => t('mat.paint') });
      refresh();
    } else paintCurrent();
  });

  function refresh() {
    const mt = api.getMaterial();
    hsv = rgbToHsv(mt.color);
    paintHue(); paintSV(); paintShades();
    refreshSurface(); refreshPattern();

    // Шары библиотеки не меняются — рисуем их один раз, при первом показе.
    if (!libDrawn) {
      libBalls.forEach(({ canvas, mat }) => drawMaterialBall(canvas, mat));
      libDrawn = true;
    }
    const cur = rgbToHex(mt.color);
    libBalls.forEach(({ btn, mat }) => btn.classList.toggle('active', rgbToHex(mat.color) === cur));

    if (api.onChange) api.onChange();
  }

  m.onOpen = () => {
    snapshot = { ...api.getMaterial() };
    refresh();
  };

  // Имя материала и подписи шаров собираются из состояния, а не из
  // разметки: смена языка их не тронет, пока окно само не пересчитает.
  onLangChange(() => refresh());

  return { open: () => m.open(), refresh, modal: m };
}

/**
 * Прочитать картинку в буфер для покраски.
 *
 * Держим и пиксели, и маленькое полотно: по пикселям кисть берёт цвет
 * тексель за текселем, полотно нужно превью. Большие снимки ужимаем —
 * для покраски low-poly хватает тысячи точек по стороне, а выборка из
 * четырёхмегапиксельной картинки заметно медленнее.
 */
export async function loadTextureFile(file) {
  const bitmap = await createImageBitmap(file);
  const MAX = 1024;
  const k = Math.min(1, MAX / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * k));
  const h = Math.max(1, Math.round(bitmap.height * k));

  const canvas = document.createElement('canvas');
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();

  return { data: ctx.getImageData(0, 0, w, h).data, w, h, canvas, name: file.name };
}

/* ── Справка ───────────────────────────────────────────────────── */

/**
 * Что можно нажать. Держим таблицей: клавиш набралось столько, что
 * держать их в голове уже нельзя, а разбросанные по коду подписи
 * рассинхронизируются в первый же день.
 */
export const HELP = [
  { key: 'help.mouse', rows: [
    ['key.lmb', 'help.mouse.lmb'],
    ['key.rmb', 'help.mouse.rmb'],
    ['key.spaceLmb', 'help.mouse.space'],
    ['key.middle', 'help.mouse.middle'],
    ['key.wheel', 'help.mouse.wheel'],
  ] },
  { key: 'help.cube', rows: [
    ['key.drag', 'help.cube.drag'],
    ['key.clickFace', 'help.cube.face'],
    ['key.clickEdge', 'help.cube.edge'],
    ['key.clickCorner', 'help.cube.corner'],
  ] },
  { key: 'help.tools', rows: [
    ['B', 'help.tools.brush'],
    ['E', 'help.tools.eraser'],
    ['I', 'help.tools.eyedropper'],
    ['F', 'help.tools.fillFaces'],
    ['G', 'help.tools.fillIsland'],
    ['R', 'help.tools.rect'],
    ['C', 'help.tools.ellipse'],
    ['T', 'help.tools.text'],
    ['L', 'help.tools.lasso'],
    ['[  ]', 'help.tools.size'],
  ] },
  { key: 'help.view', rows: [
    ['1 · 2', 'help.view.fb'],
    ['3 · 4', 'help.view.lr'],
    ['6 · 7', 'help.view.tb'],
    ['0', 'help.view.user'],
    ['5', 'help.view.proj'],
    ['Home', 'help.view.fit'],
  ] },
  { key: 'help.panels', rows: [
    ['U', 'help.panels.uv'],
    ['Tab', 'help.panels.tab'],
    ['Esc', 'help.panels.esc'],
  ] },
  { key: 'help.edit', rows: [
    ['⌘Z', 'help.edit.undo'],
    ['⇧⌘Z', 'help.edit.redo'],
    ['key.histStep', 'help.edit.step'],
    ['⌘A · ⌘D', 'help.edit.selAll'],
    ['⇧⌘I', 'help.edit.selInvert'],
  ] },
  { key: 'help.uv', rows: [
    ['key.lmb', 'help.uv.lmb'],
    ['key.rmbSpace', 'help.uv.pan'],
    ['key.wheel', 'help.uv.zoom'],
  ] },
  { key: 'help.know', rows: [
    ['key.redLine', 'help.know.overlap'],
  ] },
];

/* ── О программе ───────────────────────────────────────────────── */

const РЕПОЗИТОРИЙ = 'https://github.com/unibronga/3Dpainter';
const АВТОР = 'https://github.com/unibronga';
const ПОЧТА = 'icon.dnepr@gmail.com';

/**
 * О программе: что это, кто сделал, где код и на каких условиях.
 * Ссылки уходят во внешний браузер — окно инструмента их не открывает
 * (см. setWindowOpenHandler в electron/main.cjs).
 *
 * @param {{version: string, icon: string}} о
 */
export function createAboutModal({ version, icon }) {
  const m = new Modal('about.title');

  const ссылка = (адрес, текст) => {
    const a = el('a', 'about-link', текст ?? адрес.replace(/^https:\/\//, ''));
    a.href = адрес; a.target = '_blank'; a.rel = 'noopener noreferrer';
    return a;
  };
  const ряд = (ключ, ...содержимое) => {
    const r = el('div', 'about-row');
    const знач = el('div', 'about-val');
    знач.append(...содержимое);
    r.append(elT('div', 'about-key', ключ), знач);
    return r;
  };

  const шапка = el('div', 'about-head');
  const значок = el('img', 'about-icon');
  значок.src = icon; значок.alt = ''; значок.width = 64; значок.height = 64;
  const имя = el('div', 'about-titles');
  const версия = el('div', 'about-version');
  имя.append(el('div', 'about-name', '3DPainter'), версия);
  шапка.append(значок, имя);

  const описание = elT('p', 'about-desc', 'about.desc');

  const лицензия = el('span');
  лицензия.append(ссылка(`${РЕПОЗИТОРИЙ}/blob/main/LICENSE`, 'MIT'), el('span', 'about-dim', ' · © 2026 Kostiantyn Timchenko'));
  const пояснениеЛицензии = elT('div', 'about-note', 'about.licenseNote');

  const основа = el('span');
  основа.append(ссылка('https://threejs.org', 'three.js'), el('span', null, ', '),
                ссылка('https://www.electronjs.org', 'Electron'), el('span', 'about-dim', ' — MIT'));

  m.body.append(
    шапка, описание,
    ряд('about.author', el('span', null, 'Kostiantyn Timchenko '), ссылка(АВТОР, '(Unibronga)')),
    ряд('about.email', ссылка(`mailto:${ПОЧТА}`, ПОЧТА)),
    ряд('about.source', ссылка(РЕПОЗИТОРИЙ)),
    ряд('about.license', лицензия),
    пояснениеЛицензии,
    ряд('about.builtWith', основа),
  );

  const готово = elT('button', 'btn accent', 'settings.close');
  готово.addEventListener('click', () => m.close());
  m.foot.append(el('div', 'foot-hint'), готово);   // пустое место слева — кнопка встаёт вправо, как в других окнах

  const синхронизировать = () => { версия.textContent = t('about.version', version); };
  onLangChange(синхронизировать);
  синхронизировать();

  return { open: () => { синхронизировать(); m.open(); }, modal: m };
}

export function createHelpModal() {
  const m = new Modal('help.title', 'xwide');

  const grid = el('div', 'help-grid');
  for (const block of HELP) {
    const box = el('div', 'help-block');
    box.appendChild(elT('div', 'modal-sub', block.key));
    const list = el('div', 'help-rows');
    for (const [key, what] of block.rows) {
      const row = el('div', 'help-row');
      // Клавиша бывает буквой (её не переводят) и бывает словом вроде
      // «протяжка» — тогда это ключ и его надо перевести.
      const подпись = key.includes('.') ? elT('kbd', null, key) : el('kbd', null, key);
      row.append(подпись, elT('span', null, what));
      list.appendChild(row);
    }
    box.appendChild(list);
    grid.appendChild(box);
  }
  m.body.appendChild(grid);

  const hint = elT('div', 'foot-hint', 'help.foot');
  const ok = elT('button', 'btn accent', 'help.ok');
  ok.addEventListener('click', () => m.close());
  m.foot.append(hint, ok);

  return { open: () => m.open(), modal: m };
}

/* ── Окно «Сохранить как» ──────────────────────────────────────── */

/**
 * Выбор того, что уходит из инструмента наружу.
 *
 * Развилка одна и важная: отдать карты (их кладут на модель сами) или отдать
 * модель вместе с покраской — файл, который откроется в редакторе уже
 * покрашенным. Второе людям нужно чаще, поэтому стоит первым.
 *
 * @param {{save: (формат: string) => Promise<number>}} api
 */
export function createSaveAsModal(api) {
  const m = new Modal('save.title');

  const ФОРМАТЫ = [
    { id: 'glb',  kind: 'model', key: 'save.glb' },
    { id: 'gltf', kind: 'model', key: 'save.gltf' },
    { id: 'obj',  kind: 'model', key: 'save.obj' },
    { id: 'png',  kind: 'maps',  key: 'save.png' },
    { id: 'project', kind: 'project', key: 'save.project' },
    { id: 'game', kind: 'game', key: 'save.game' },
  ];

  let выбран = 'glb';
  const кнопки = new Map();

  const подпись = elT('div', 'modal-sub', 'save.format');
  const список = el('div', 'save-list');

  for (const ф of ФОРМАТЫ) {
    const строка = el('button', 'save-row');
    строка.append(
      el('span', 'save-dot'),
      elT('span', 'save-text', ф.key),
    );
    строка.addEventListener('click', () => { выбран = ф.id; синхронизировать(); });
    список.appendChild(строка);
    кнопки.set(ф.id, { строка, ф });
  }

  const пояснение = el('div', 'foot-hint');

  // Надписи переводит applyDOM() по ключам; здесь — только то, что зависит
  // от выбора: подсветка строки и пояснение под ней.
  function синхронизировать() {
    кнопки.forEach((_, id) => кнопки.get(id).строка.classList.toggle('on', id === выбран));
    const ф = ФОРМАТЫ.find((x) => x.id === выбран);
    пояснение.dataset.i18n = ф.kind === 'model' ? 'save.modelHint'
      : ф.kind === 'project' ? 'save.projectHint'
      : ф.kind === 'game' ? 'save.gameHint' : 'save.mapsHint';
    пояснение.textContent = t(пояснение.dataset.i18n);
  }

  m.body.append(подпись, список);

  const отмена = elT('button', 'btn', 'save.cancel');
  отмена.addEventListener('click', () => m.close());
  const готово = elT('button', 'btn accent', 'save.go');
  // Окно закрывается сразу: дальше — выбор папки и индикатор занятости на
  // чистом экране. Ждать сохранения с погашенной кнопкой — выглядит как
  // зависание (выгрузка лица на плотной модели идёт секунды).
  готово.addEventListener('click', () => {
    m.close();
    api.save(выбран);
  });
  m.foot.append(пояснение, отмена, готово);

  onLangChange(синхронизировать);
  синхронизировать();

  return { open: () => { синхронизировать(); m.open(); }, modal: m };
}

/* ── Вопрос о несохранённой работе ─────────────────────────────── */

/**
 * «Сохранить / Не сохранять / Отмена» перед тем, как открыть другое (задание
 * LevelMaker). Закрытие мимо окна и Esc — отмена: ничего не теряется.
 * @returns {{ask: (имя: string) => Promise<'save'|'discard'|'cancel'>}}
 */
export function createAskSaveModal() {
  const m = new Modal('ask.title');
  const текст = el('div', 'ask-text');
  m.body.appendChild(текст);
  let имя = '';
  let ответить = null;
  const синхронизировать = () => { текст.textContent = t('ask.text', имя); };
  onLangChange(синхронизировать);

  const кнопка = (ключ, cls, ответ) => {
    const b = elT('button', cls, ключ);
    b.addEventListener('click', () => { const f = ответить; ответить = null; m.close(); f?.(ответ); });
    return b;
  };
  m.foot.append(el('div', 'foot-hint'), кнопка('ask.cancel', 'btn', 'cancel'), кнопка('ask.discard', 'btn', 'discard'),
    кнопка('ask.save', 'btn accent', 'save'));
  m.onCancel = () => { const f = ответить; ответить = null; f?.('cancel'); };

  return {
    ask: (что) => new Promise((ok) => {
      ответить?.('cancel');
      ответить = ok;
      имя = что;
      синхронизировать();
      m.open();
    }),
    modal: m,
  };
}

/* ── Окно «Вид в PNG» ──────────────────────────────────────────── */

/** Сколько пикселей снимка держим в памяти за раз (с учётом сглаживания):
    64 Мп — это 256 МБ буфера, больше вкладка может не пережить. */
const БЮДЖЕТ_ПИКСЕЛЕЙ = 64e6;

/**
 * Снимок вида модели: размер и качество.
 *
 * PNG сжимает без потерь, поэтому «качество» здесь — сглаживание края:
 * снимок считается в 2×2 или 3×3 раза крупнее и усредняется. Размер — от
 * кадра вьюпорта или свой, с замком пропорций.
 *
 * @param {{viewSize: () => {w,h}, maxSide: () => number,
 *          save: (o: {w:number, h:number, ss:number}) => Promise<void>}} api
 */
export function createViewPngModal(api) {
  const m = new Modal('view.title');

  const РАЗМЕРЫ = [
    { id: '1', k: 1, key: 'view.size1' },
    { id: '2', k: 2, key: 'view.size2' },
    { id: '4', k: 4, key: 'view.size4' },
    { id: 'custom', key: 'view.sizeCustom' },
  ];
  const КАЧЕСТВО = [
    { ss: 1, key: 'view.q1' },
    { ss: 2, key: 'view.q2' },
    { ss: 3, key: 'view.q3' },
  ];

  let размер = '2';
  let ss = 2;
  let свой = { w: 1920, h: 1080 };
  let замок = true;
  let кадр = { w: 1600, h: 900 };

  /** Строка выбора: точка, подпись и справа — число, которое она даст. */
  function строка(ключ, наЩелчок) {
    const r = el('button', 'save-row');
    const мета = el('span', 'save-meta');
    r.append(el('span', 'save-dot'), elT('span', 'save-text', ключ), мета);
    r.addEventListener('click', наЩелчок);
    return { r, мета };
  }

  const строкиРазмера = new Map();
  const списокРазмера = el('div', 'save-list');
  for (const р of РАЗМЕРЫ) {
    const x = строка(р.key, () => { размер = р.id; синхронизировать(); });
    списокРазмера.appendChild(x.r);
    строкиРазмера.set(р.id, x);
  }

  // Свой размер: ширина × высота и замок пропорций кадра.
  const свойБлок = el('div', 'view-custom');
  const полеW = el('input', 'opt-num view-num'); полеW.type = 'number'; полеW.min = 16;
  const полеH = el('input', 'opt-num view-num'); полеH.type = 'number'; полеH.min = 16;
  const галкаЗамка = el('input'); галкаЗамка.type = 'checkbox'; галкаЗамка.checked = true;
  const подписьЗамка = el('label', 'opt-check');
  подписьЗамка.append(галкаЗамка, elT('span', null, 'view.lock'));
  свойБлок.append(полеW, el('span', 'opt-label', '×'), полеH, el('span', 'opt-label', 'px'), подписьЗамка);
  полеW.addEventListener('input', () => {
    свой.w = Math.max(16, Math.round(+полеW.value) || 16);
    if (замок) { свой.h = Math.max(16, Math.round(свой.w * кадр.h / кадр.w)); полеH.value = свой.h; }
    синхронизировать(false);
  });
  полеH.addEventListener('input', () => {
    свой.h = Math.max(16, Math.round(+полеH.value) || 16);
    if (замок) { свой.w = Math.max(16, Math.round(свой.h * кадр.w / кадр.h)); полеW.value = свой.w; }
    синхронизировать(false);
  });
  галкаЗамка.addEventListener('change', () => { замок = галкаЗамка.checked; });

  const строкиКачества = new Map();
  const списокКачества = el('div', 'save-list');
  for (const к of КАЧЕСТВО) {
    const x = строка(к.key, () => { ss = к.ss; синхронизировать(); });
    списокКачества.appendChild(x.r);
    строкиКачества.set(к.ss, x);
  }

  m.body.append(
    elT('div', 'modal-sub', 'view.size'), списокРазмера, свойБлок,
    elT('div', 'modal-sub', 'view.quality'), списокКачества,
  );

  /**
   * Что получится на самом деле: размер урезается до предела видеокарты,
   * а сглаживание понижается, пока снимок не влезет в память.
   */
  function итог() {
    const max = api.maxSide();
    let w, h;
    if (размер === 'custom') { w = свой.w; h = свой.h; }
    else { const k = РАЗМЕРЫ.find((р) => р.id === размер).k; w = кадр.w * k; h = кадр.h * k; }
    const уменьшить = Math.min(1, max / Math.max(w, h));
    w = Math.max(16, Math.floor(w * уменьшить));
    h = Math.max(16, Math.floor(h * уменьшить));
    let s = ss;
    while (s > 1 && (w * s > max || h * s > max || w * h * s * s > БЮДЖЕТ_ПИКСЕЛЕЙ)) s -= 1;
    return { w, h, ss: s, урезан: уменьшить < 1, понижено: s < ss };
  }

  const пояснение = el('div', 'foot-hint');

  function синхронизировать(обновитьПоля = true) {
    строкиРазмера.forEach(({ r, мета }, id) => {
      r.classList.toggle('on', id === размер);
      const р = РАЗМЕРЫ.find((x) => x.id === id);
      мета.textContent = р.k ? `${кадр.w * р.k} × ${кадр.h * р.k}` : '';
    });
    свойБлок.classList.toggle('on', размер === 'custom');
    if (обновитьПоля) { полеW.value = свой.w; полеH.value = свой.h; }
    строкиКачества.forEach(({ r }, к) => r.classList.toggle('on', к === ss));

    const и = итог();
    let текст = t('view.result', и.w, и.h);
    if (и.урезан) текст += ' · ' + t('view.clamped', api.maxSide());
    if (и.понижено) текст += ' · ' + t('view.lowered', и.ss);
    пояснение.textContent = текст;
  }

  const отмена = elT('button', 'btn', 'save.cancel');
  отмена.addEventListener('click', () => m.close());
  const готово = elT('button', 'btn accent', 'save.go');
  готово.addEventListener('click', async () => {
    готово.disabled = true;
    const и = итог();
    m.close();
    try { await api.save(и); } finally { готово.disabled = false; }
  });
  m.foot.append(пояснение, отмена, готово);

  onLangChange(() => синхронизировать(false));

  return {
    open: () => {
      // Кадр берём в момент открытия: вьюпорт могли растянуть или сузить.
      кадр = api.viewSize();
      if (замок) свой.h = Math.max(16, Math.round(свой.w * кадр.h / кадр.w));
      синхронизировать();
      m.open();
    },
    modal: m,
  };
}

/* ── Окно настроек ─────────────────────────────────────────────── */

/**
 * Настройки программы. Нарочно короткие: сюда попадает то, что человек
 * ставит один раз и забывает. Всё, что крутят по ходу работы, остаётся на
 * панелях — иначе за настройками начнут ходить каждую минуту.
 *
 * @param {{getLang, setLang, getTheme, setTheme, getUiScale, setUiScale, getTexSize, setTexSize,
 *          getStartup, setStartup, version}} api
 */
export function createSettingsModal(api) {
  // Как в 3DModelist: слева меню разделов, справа один раздел. Всё
  // применяется сразу — кнопки «Сохранить» нет, «Готово» просто закрывает.
  const m = new Modal('settings.title', 'settings-modal');

  const шапка = el('div', 'set-head');
  const заголовок = el('div', 'set-head-t');
  заголовок.append(elT('div', 'set-title', 'settings.title'), elT('div', 'set-sub', 'settings.sub'));
  const закрыть = elT('button', 'btn ghost', 'settings.closeBtn');
  tip(закрыть, 'modal.closeTip');
  закрыть.addEventListener('click', () => m.close());
  шапка.append(заголовок, закрыть);
  m.box.insertBefore(шапка, m.body);

  const меню = el('nav', 'set-nav');
  const страницы = el('div', 'set-pages');
  m.body.append(меню, страницы);

  const разделы = new Map();     // id → { кнопка, страница }
  let открыт = 'ui';
  function раздел(id, ключ, значок) {
    const кнопка = el('button', 'set-nav-btn');
    const ико = el('span', 'set-nav-ico');
    ико.innerHTML = значок;
    кнопка.append(ико, elT('span', 'set-nav-t', ключ));
    кнопка.addEventListener('click', () => показать(id));
    меню.appendChild(кнопка);
    const страница = el('section', 'set-page');
    страница.appendChild(elT('h3', 'set-page-t', ключ));
    страницы.appendChild(страница);
    разделы.set(id, { кнопка, страница });
    return страница;
  }
  function показать(id) {
    открыт = разделы.has(id) ? id : 'ui';
    разделы.forEach((р, k) => { р.кнопка.classList.toggle('on', k === открыт); р.страница.hidden = k !== открыт; });
  }

  /** Ряд: подпись слева, управление справа, пояснение под управлением. */
  function ряд(родитель, ключПодписи, ключПояснения, control) {
    const блок = el('div', 'set-block');
    блок.append(elT('label', 'set-label', ключПодписи));
    const справа = el('div', 'set-control');
    справа.appendChild(control);
    if (ключПояснения) справа.appendChild(elT('div', 'set-hint', ключПояснения));
    блок.appendChild(справа);
    родитель.appendChild(блок);
  }

  /* ── Интерфейс ── */
  const стрИнтерфейс = раздел('ui', 'settings.secUi', ЗНАЧКИ_НАСТРОЕК.ui);

  const выборЯзыка = el('select', 'set-select');
  for (const [код, имя] of Object.entries(LANGS)) {
    const o = el('option', null, имя);
    o.value = код;
    выборЯзыка.appendChild(o);
  }
  выборЯзыка.addEventListener('change', () => api.setLang(выборЯзыка.value));
  ряд(стрИнтерфейс, 'settings.language', 'settings.languageHint', выборЯзыка);

  // Тема: три кнопки одним бруском, как у 3DModelist.
  const темы = el('div', 'seg set-seg');
  const кнопкиТем = new Map();
  for (const [id, ключ] of [['light', 'settings.themeLight'], ['dark', 'settings.themeDark'], ['system', 'settings.themeSystem']]) {
    const b = elT('button', null, ключ);
    b.addEventListener('click', () => { api.setTheme(id); синхронизироватьТему(); });
    темы.appendChild(b);
    кнопкиТем.set(id, b);
  }
  const синхронизироватьТему = () => кнопкиТем.forEach((b, id) => b.classList.toggle('on', id === api.getTheme()));
  ряд(стрИнтерфейс, 'settings.theme', null, темы);

  // Размер интерфейса: ползунок, число и «100%» рядом; двойной щелчок — тоже 100%.
  const масштаб = el('div', 'set-scale');
  const ползунок = el('input', 'set-range');
  ползунок.type = 'range';
  ползунок.min = 80; ползунок.max = 200; ползунок.step = 5;
  const число = el('span', 'val');
  const сброс = el('button', 'btn ghost set-100', '100%');
  tip(сброс, 'settings.uiScale100');
  масштаб.append(ползунок, число, сброс);
  const показатьМасштаб = (k) => { ползунок.value = Math.round(k * 100); число.textContent = Math.round(k * 100) + '%'; };
  // Меняем на лету, пока тянут: видно сразу, каким станет интерфейс.
  ползунок.addEventListener('input', () => показатьМасштаб(api.setUiScale(+ползунок.value / 100)));
  ползунок.addEventListener('dblclick', () => показатьМасштаб(api.setUiScale(1)));
  сброс.addEventListener('click', () => показатьМасштаб(api.setUiScale(1)));
  ряд(стрИнтерфейс, 'settings.uiScale', 'settings.uiScaleHint', масштаб);

  // Начальный экран.
  const старт = el('label', 'set-checkrow');
  const галкаСтарта = el('input', 'set-check');
  галкаСтарта.type = 'checkbox';
  галкаСтарта.addEventListener('change', () => api.setStartup(галкаСтарта.checked));
  старт.append(галкаСтарта, elT('span', null, 'settings.startupShow'));
  ряд(стрИнтерфейс, 'settings.startup', null, старт);

  /* ── Покраска ── */
  const стрПокраска = раздел('paint', 'settings.secPaint', ЗНАЧКИ_НАСТРОЕК.paint);
  const выборТекстуры = el('select', 'set-select');
  for (const размер of [512, 1024, 2048]) {
    const o = el('option', null, `${размер} × ${размер}`);
    o.value = размер;
    выборТекстуры.appendChild(o);
  }
  выборТекстуры.addEventListener('change', () => api.setTexSize(+выборТекстуры.value));
  ряд(стрПокраска, 'settings.texture', 'settings.textureHint', выборТекстуры);

  /* ── ИИ (MCP) — сервер живёт в оболочке Electron, в браузере его нет ── */
  const стрИИ = раздел('ai', 'settings.secAi', ЗНАЧКИ_НАСТРОЕК.ai);
  стрИИ.appendChild(elT('p', 'set-text', 'settings.mcpHint'));
  const хост = window.painterHost?.mcp;
  let синхрИИ = () => {};
  if (!хост) {
    стрИИ.appendChild(elT('p', 'set-text set-note', 'settings.mcpAppOnly'));
  } else {
    const вкл = el('label', 'set-checkrow');
    const галкаИИ = el('input', 'set-check');
    галкаИИ.type = 'checkbox';
    вкл.append(галкаИИ, elT('span', null, 'settings.mcp'));
    стрИИ.appendChild(вкл);
    const блокИИ = el('div', 'set-mcp');
    const состояние = el('div', 'set-hint');
    const команда = el('code', 'set-mcp-cmd');
    const кнопки = el('div', 'set-mcp-btns');
    const копировать = elT('button', 'btn', 'settings.mcpCopy');
    const новыйКлюч = elT('button', 'btn', 'settings.mcpNewKey');
    кнопки.append(копировать, новыйКлюч);
    блокИИ.append(elT('div', 'set-hint', 'settings.mcpCommand'), команда, кнопки, состояние);
    // Папки, где ИИ читает и пишет файлы. Меняет их только человек: у ИИ
    // такой команды нет, а «добавить» открывает системное окно выбора.
    const папки = el('div', 'set-folders');
    const добавить = elT('button', 'btn', 'settings.mcpAddFolder');
    добавить.addEventListener('click', async () => показатьИИ(await хост.addFolder()));
    блокИИ.append(elT('div', 'set-label set-folders-t', 'settings.mcpFolders'), elT('div', 'set-hint', 'settings.mcpFoldersHint'), папки, добавить);
    стрИИ.appendChild(блокИИ);

    let st = null;
    const строка = (s) => `claude mcp add --transport http 3dpainter ${s.url} --header "Authorization: Bearer ${s.token}"`;
    const показатьИИ = (s) => {
      st = s;
      галкаИИ.checked = s.enabled;
      блокИИ.style.display = s.enabled ? '' : 'none';
      команда.textContent = строка(s);
      состояние.textContent = s.error ? t('settings.mcpError', s.error)
        : s.running ? t('settings.mcpRunning', s.url) : '';
      состояние.classList.toggle('bad', !!s.error);
      папки.textContent = '';
      if (!s.folders.length) папки.appendChild(el('div', 'set-hint', t('settings.mcpNoFolders')));
      for (const p of s.folders) {
        const строкаПапки = el('div', 'set-folder');
        const крест = el('button', 'set-folder-x', '×');
        крест.title = t('settings.mcpRemoveFolder');
        крест.addEventListener('click', async () => показатьИИ(await хост.removeFolder(p)));
        строкаПапки.append(el('span', 'set-folder-p', p), крест);
        папки.appendChild(строкаПапки);
      }
    };
    галкаИИ.addEventListener('change', async () => показатьИИ(await хост.setEnabled(галкаИИ.checked)));
    новыйКлюч.addEventListener('click', async () => показатьИИ(await хост.newKey()));
    копировать.addEventListener('click', async () => {
      if (!st) return;
      try {
        await navigator.clipboard.writeText(строка(st));
        копировать.textContent = t('settings.mcpCopied');
        setTimeout(() => { копировать.textContent = t('settings.mcpCopy'); }, 1500);
      } catch { /* буфер недоступен — строку можно выделить руками */ }
    });
    синхрИИ = async () => показатьИИ(await хост.state());
  }

  const версия = el('span', 'foot-hint');
  const готово = elT('button', 'btn accent', 'settings.close');
  готово.addEventListener('click', () => m.close());
  m.foot.append(версия, готово);

  // Надписи переводит applyDOM(); здесь — только значения управления.
  function синхронизировать() {
    синхрИИ();
    выборЯзыка.value = api.getLang();
    синхронизироватьТему();
    показатьМасштаб(api.getUiScale());
    выборТекстуры.value = api.getTexSize();
    галкаСтарта.checked = api.getStartup();
    версия.textContent = t('settings.foot', api.version);
  }

  onLangChange(синхронизировать);
  показать('ui');

  return {
    /** @param {'ui'|'paint'|'ai'} [раздел] открыть сразу на нём; иначе — где были. */
    open: (id) => { if (id) показать(id); синхронизировать(); m.open(); },
    modal: m,
  };
}

const значок = (d) => `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ЗНАЧКИ_НАСТРОЕК = {
  ui: значок('<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M8 21h8M12 18v3"/>'),
  paint: значок('<path d="M14.5 4.5l5 5L10 19H5v-5z"/><path d="M12.5 6.5l5 5"/>'),
  ai: значок('<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/>'),
};

/* ── Окно эффекта ──────────────────────────────────────────────── */

/**
 * Настройки эффекта вида. Окно не заслоняет вид: подложка прозрачна и мышь
 * пропускает — крутить модель и красить можно, не закрывая его, а ползунки
 * меняют картинку на лету. Ряды описаны данными: у каждого эффекта свои.
 *
 * Ряд: { kind: 'range', key, label, min, max, step?, fmt(v) }
 *    | { kind: 'check', key, label }
 * Первым всегда идёт «Включён». Тронул настройку — эффект включается: раз
 * её меняют, результат хотят видеть.
 *
 * @param {string} titleKey
 * @param {Array} rows
 * @param {{get: () => object, set: (patch: object) => void}} api
 */
export function createEffectModal(titleKey, rows, api) {
  const m = new Modal(titleKey, 'fx-modal');
  m.back.classList.add('fx-float');

  function ряд(ключПодписи, control) {
    const блок = el('div', 'set-block');
    const шапка = el('div', 'set-row');
    шапка.append(elT('label', 'set-label', ключПодписи), control);
    блок.appendChild(шапка);
    m.body.appendChild(блок);
  }

  const синхры = [];

  const вкл = el('input', 'set-check');
  вкл.type = 'checkbox';
  вкл.addEventListener('change', () => api.set({ enabled: вкл.checked }));
  ряд('fx.on', вкл);
  синхры.push((s) => { вкл.checked = s.enabled; });

  for (const row of rows) {
    if (row.kind === 'check') {
      const галка = el('input', 'set-check');
      галка.type = 'checkbox';
      галка.addEventListener('change', () => api.set({ [row.key]: галка.checked, enabled: true }));
      ряд(row.label, галка);
      синхры.push((s) => { галка.checked = !!s[row.key]; });
    } else {
      const обёртка = el('div', 'set-scale');
      const inp = el('input', 'set-range');
      inp.type = 'range';
      inp.min = row.min; inp.max = row.max; inp.step = row.step || 1;
      const val = el('span', 'val');
      обёртка.append(inp, val);
      inp.addEventListener('input', () => api.set({ [row.key]: +inp.value, enabled: true }));
      ряд(row.label, обёртка);
      синхры.push((s) => { inp.value = s[row.key]; val.textContent = row.fmt(s[row.key]); });
    }
  }

  m.body.appendChild(elT('div', 'set-hint', 'fx.hint'));

  const готово = elT('button', 'btn accent', 'settings.close');
  готово.addEventListener('click', () => m.close());
  m.foot.append(готово);

  function синхронизировать() {
    const s = api.get();
    for (const f of синхры) f(s);
  }

  onLangChange(синхронизировать);

  return { open: () => { синхронизировать(); m.open(); }, sync: синхронизировать, modal: m };
}
