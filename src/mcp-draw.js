/**
 * Команды ИИ «от руки»: кисть, ластик, фигуры, надписи, картинки, лассо,
 * пипетка. Ядро то же, что у человека (`Stroke`, трафареты, маска выделения),
 * разница одна: рука водит по экрану, а ИИ — по снимку, который видел.
 *
 * Поэтому точки везде — пиксели `render_view` с теми же видом, размером,
 * `focus` и `isolate` (или пиксели `render_uv`, если `space: "uv"`). Размер
 * кисти — в метрах, как и всё остальное в описании модели: он не зависит от
 * того, насколько крупный был снимок.
 */

import * as THREE from 'three';
import { rasterTri, rectStencil, ellipseStencil } from './painter.js';
import { rasterPolygon, projectCover } from './selection.js';
import { loadDecalImage, decalFromCanvas, decalStencil, quadBounds } from './decal.js';
import { BRUSH_PRESETS, MATERIAL_GROUPS } from './modals.js';
import { PATTERNS } from './patterns.js';

const имя = (key) => key.slice(key.indexOf('.') + 1);
const КИСТИ = new Map(BRUSH_PRESETS.map((p) => [имя(p.key), p.brush]));
const МАТЕРИАЛЫ = new Map(MATERIAL_GROUPS.map((g) => [имя(g.key), g]));
/** Больше отпечатков за вызов — уже секунды тишины в окне человека. */
const МНОГО = 4000;

const число = (min, max, description) => ({ type: 'number', ...(min === null ? {} : { minimum: min }), ...(max === null ? {} : { maximum: max }), description });
const ТОЧКА = { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } }, required: ['x', 'y'], additionalProperties: false };

/** Чем красить: общее у кисти, заливок и фигур. */
export const MATERIAL_PROPS = {
  material: { type: 'string', enum: [...МАТЕРИАЛЫ.keys()], description: 'Ready material from the library (see samples with list_materials): paints with its look, not just a flat color. Sets roughness, metalness, opacity and pattern; color and any of these given explicitly win.' },
  pattern: {
    type: 'object',
    description: 'Procedural pattern mixed from color and color2.',
    properties: {
      id: { type: 'string', enum: PATTERNS.map((p) => p.id) },
      scale: число(0.5, 64, 'Pattern repeats across the texture. Default 8.'),
      contrast: число(0, 4, 'Default 1.'),
      color2: { type: 'string', pattern: '^#?[0-9a-fA-F]{6}$', description: 'Second color. Default: the color darkened.' },
    },
    required: ['id'],
    additionalProperties: false,
  },
  texture: {
    type: 'object',
    description: 'Your own picture as paint (cloth, camouflage, leather) instead of color and pattern: repeated over the UV map. For one emblem in one place use place_image.',
    properties: {
      image: { type: ['string', 'integer'], description: 'Absolute path of a PNG, JPEG or WebP inside the allowed folders, or the index or name of an attached reference.' },
      repeat: число(0.05, 64, 'Repeats across the whole UV map. Default 4.'),
    },
    required: ['image'],
    additionalProperties: false,
  },
};

const вRGB = (hex, что) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
  if (!m) throw new Error(`${что} must be #RRGGBB.`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const доля = (v) => Math.min(1, Math.max(0, +v));

/** Материал из параметров команды — в том виде, какой ждёт `Stroke`. */
export function materialOf({ material, color, roughness, metalness, opacity, pattern }) {
  const g = material === undefined ? null : МАТЕРИАЛЫ.get(material);
  if (material !== undefined && !g) throw new Error(`No material "${material}". Materials: ${[...МАТЕРИАЛЫ.keys()].join(', ')}.`);
  const rgb = вRGB(color ?? (g && g.colors[0]), 'color');
  const узор = pattern ? { id: pattern.id, scale: pattern.scale ?? 8, contrast: pattern.contrast ?? 1 } : g?.pattern ? { ...g.pattern } : { id: 'none' };
  if (!PATTERNS.some((p) => p.id === узор.id)) throw new Error(`No pattern "${узор.id}". Patterns: ${PATTERNS.map((p) => p.id).join(', ')}.`);
  return {
    color: rgb,
    color2: pattern?.color2 ? вRGB(pattern.color2, 'color2') : rgb.map((v) => Math.round(v * 0.55)),
    pattern: узор,
    roughness: доля(roughness ?? g?.roughness ?? 0.9),
    metalness: доля(metalness ?? g?.metalness ?? 0),
    alpha: доля(opacity ?? g?.opacity ?? 1),
  };
}

/**
 * Описания команд.
 * @param {object} at параметры `fill_at`: вид, размер, focus, isolate — те же самые
 * @param {object} target отбор граней — тот же, что у `fill`
 */
export function drawTools(at, target) {
  const ГДЕ = {
    space: { type: 'string', enum: ['view', 'uv'], description: '"view" (default): points are pixels of a render_view image with the same view, width, height, focus and isolate. "uv": points are pixels of a render_uv image of `mesh` with the same `uv_size`.' },
    view: at.view, width: at.width, height: at.height, focus: at.focus, isolate: at.isolate,
    mesh: { type: ['integer', 'string'], description: 'Only for space "uv": the mesh. Default the first.' },
    uv_size: { type: 'integer', minimum: 256, maximum: 2048, description: 'Only for space "uv": the size passed to render_uv. Default 1024.' },
  };
  const ГРАНИЦА = { ...target, description: 'Paint only inside these triangles (same criteria as the target of fill), e.g. {pieces:[12]} keeps the paint on one piece and off its neighbours.' };
  const КРАСКА = { color: at.color, roughness: at.roughness, metalness: at.metalness, opacity: at.opacity, ...MATERIAL_PROPS };
  const КУДА = {
    within: ГРАНИЦА,
    layer: { type: 'integer', minimum: 0, description: 'Layer index; default is the active layer.' },
    render: { type: 'boolean', description: 'Also return an image of the result from the same view (or the UV map).' },
  };
  const FLOW = число(0.01, 1, 'Strength: below 1 the paint is translucent over what is there. Default 1.');
  const КИСТЬ = {
    size: число(0, null, 'Brush diameter in meters on the surface (same units as describe_model). Default 2% of the model size. Never thinner than 1.5 texels: the size used is reported.'),
    brush: { type: 'string', enum: [...КИСТИ.keys()], description: 'Brush preset. Default "hardRound". The settings below override it.' },
    hardness: число(0, 1, '0 soft edge .. 1 hard edge.'),
    flow: число(0.01, 1, 'Strength of the stroke.'),
    grain: число(0, 1, 'Dry-brush grain.'),
    scatter: число(0, 1, 'Random offset of the dabs.'),
    spacing: число(0.05, 1, 'Distance between dabs as a share of the radius.'),
    shape: { type: 'string', enum: ['round', 'square'] },
  };
  const ПУТИ = {
    paths: {
      type: 'array', minItems: 1, maxItems: 64,
      items: { type: 'array', minItems: 1, maxItems: 256, items: ТОЧКА },
      description: 'Strokes: each is a list of points {x, y} the brush goes through; one point is a single dab. All of them are one undo step.',
    },
    curve: { type: 'boolean', description: 'Draw a smooth curve through the points instead of straight segments.' },
  };
  const схема = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
  const РИСОВАНИЕ = 'Sticks to the surface you see from that view, crosses UV seams, stays inside the current selection.';

  return [
    {
      name: 'paint_stroke',
      description: `Paint with the brush along paths, like a hand: brows, seams, stripes, dirt, highlights, soft shading — anything that does not follow the triangles. Look with render_view first and take the points from that image. ${РИСОВАНИЕ} For a whole part use fill: it is exact.`,
      inputSchema: схема({ ...ПУТИ, ...КИСТЬ, ...КРАСКА, ...ГДЕ, ...КУДА }, ['paths']),
    },
    {
      name: 'erase',
      description: 'Erase paint from a layer down to the layers below: along paths with the brush (same as paint_stroke), or over whole triangles with target (same as fill). Erases only the given or active layer.',
      inputSchema: схема({ ...ПУТИ, target: { ...target, description: 'Instead of paths: erase these triangles completely.' }, ...КИСТЬ, ...ГДЕ, ...КУДА }),
    },
    {
      name: 'draw_shape',
      description: `Print a rectangle or an ellipse, filled or as an outline, onto the surface as seen from the view. from and to are opposite corners of its box. ${РИСОВАНИЕ}`,
      inputSchema: схема({
        shape: { type: 'string', enum: ['rect', 'ellipse'] },
        from: ТОЧКА, to: ТОЧКА,
        outline: { type: 'boolean', description: 'Only the outline. Default false: filled.' },
        thickness: число(0.5, 200, 'Outline thickness in pixels of the image. Default 3.'),
        angle: число(-360, 360, 'Turn clockwise around the center, degrees.'),
        flow: FLOW, ...КРАСКА, ...ГДЕ, ...КУДА,
      }, ['shape', 'from', 'to']),
    },
    {
      name: 'draw_text',
      description: `Print one line of text onto the surface as seen from the view. ${РИСОВАНИЕ} In space "uv" the text lies along the UV map, which may be turned relative to the model.`,
      inputSchema: схема({
        text: { type: 'string', minLength: 1, maxLength: 120 },
        at: { ...ТОЧКА, description: 'Center of the text.' },
        text_height: число(4, 1024, 'Font size in pixels of the image. Default 48.'),
        font: { type: 'string', description: 'Font: system (default), Helvetica, Verdana, Trebuchet, Georgia, Times, Courier, Impact.' },
        angle: число(-360, 360, 'Turn clockwise around the center, degrees.'),
        flow: FLOW,
        ...Object.fromEntries(Object.entries({ ...КРАСКА, ...ГДЕ, ...КУДА }).filter(([k]) => k !== 'pattern' && k !== 'texture')),
      }, ['text', 'at']),
    },
    {
      name: 'place_image',
      description: 'Print a picture (logo, emblem, face, label; PNG transparency is kept) onto the surface as seen from the view, like the Decal tool. Place it with at + image_width + angle, or with four corners for perspective. By default it lies only on the piece under its center, even where another piece covers it.',
      inputSchema: схема({
        image: { type: ['string', 'integer'], description: 'Absolute path of a PNG, JPEG or WebP inside the allowed folders, or the index or name of an attached reference.' },
        at: { ...ТОЧКА, description: 'Center of the picture.' },
        image_width: число(2, 4096, 'Width in pixels of the view image; the height follows the proportions. Default a third of the smaller side.'),
        angle: число(-360, 360, 'Turn clockwise around the center, degrees.'),
        corners: { type: 'array', minItems: 4, maxItems: 4, items: ТОЧКА, description: 'Instead of at: top-left, top-right, bottom-right, bottom-left.' },
        one_piece: { type: 'boolean', description: 'Default true: only the piece under the center. false: everything visible under the picture.' },
        flow: FLOW, roughness: at.roughness, metalness: at.metalness, opacity: at.opacity, ...ГДЕ, ...КУДА,
      }, ['image']),
    },
    {
      name: 'select_area',
      description: 'The lasso: select part of the surface. While a selection exists, every tool (fill too, and the owner\'s brush) paints only inside it. Give points (a contour on the view or UV image) or target (triangles, as in fill). Clear it with action "clear" when you are done. A selection made by the owner is changed only with replace_owner: true.',
      inputSchema: схема({
        action: { type: 'string', enum: ['set', 'all', 'invert', 'clear'], description: 'Default "set".' },
        points: { type: 'array', minItems: 3, maxItems: 512, items: ТОЧКА, description: 'Contour of the lasso; it closes by itself.' },
        target: { ...target, description: 'Instead of points: select these triangles.' },
        mode: { type: 'string', enum: ['new', 'add', 'sub', 'and'], description: 'Combine with the current selection: replace, add, subtract, intersect. Default "new".' },
        through: { type: 'boolean', description: 'Also select surfaces hidden behind the front one. Default false.' },
        replace_owner: { type: 'boolean', description: 'Allow changing a selection the owner made. Ask the owner first.' },
        render: { type: 'boolean', description: 'Also return an image with the selection tinted magenta.' },
        ...ГДЕ,
      }),
    },
    {
      name: 'pick_material',
      description: 'The eyedropper: read what the model is painted with at given pixels — color, roughness, metalness and opacity — so you can repeat it exactly. For colors of a reference image use pick_color.',
      inputSchema: схема({ points: { type: 'array', minItems: 1, maxItems: 64, items: ТОЧКА }, ...ГДЕ }, ['points']),
    },
  ];
}

/* ── Работа ────────────────────────────────────────────────────── */

/** Точки кривой Катмулла — Рома через заданные: по 12 на отрезок. */
function кривая(p) {
  if (p.length < 3) return p;
  const out = [p[0]];
  for (let i = 0; i < p.length - 1; i++) {
    const a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(p.length - 1, i + 2)];
    for (let k = 1; k <= 12; k++) {
      const s = k / 12, s2 = s * s, s3 = s2 * s;
      const f = (o) => 0.5 * (2 * b[o] + (c[o] - a[o]) * s + (2 * a[o] - 5 * b[o] + 4 * c[o] - d[o]) * s2 + (3 * b[o] - a[o] - 3 * c[o] + d[o]) * s3);
      out.push({ x: f('x'), y: f('y') });
    }
  }
  return out;
}

/** Трафарет, повёрнутый по часовой стрелке вокруг точки. */
function повернуть(fn, c, угол) {
  if (!угол) return fn;
  const cos = Math.cos(угол), sin = Math.sin(угол);
  return (x, y) => { const dx = x - c.x, dy = y - c.y; return fn(c.x + dx * cos + dy * sin, c.y - dx * sin + dy * cos); };
}
const углы = (c, w, h, угол = 0) => {
  const cos = Math.cos(угол), sin = Math.sin(угол);
  return [[-w, -h], [w, -h], [w, h], [-w, h]].map(([x, y]) => ({ x: c.x + (x * cos - y * sin) / 2, y: c.y + (x * sin + y * cos) / 2 }));
};
const рад = (v) => ((v || 0) * Math.PI) / 180;

/**
 * @param {object} api страница (`main.js`)
 * @param {object} k общее с `mcp.js`: requireModel, meshesFor, select, withView,
 *   isolateOn, size, partsOf, draw(части, …), render_view, render_uv, previewOf, readImage
 */
export function createDrawTools(api, k) {
  const { viewport } = api;
  const ray = new THREE.Raycaster();

  const { проверитьСлой } = k;

  /** Где красить можно: меш → Uint8Array граней. null — везде. */
  function граница(within, изол) {
    let m = null;
    if (within) {
      const hits = k.select(within);
      if (!hits.length) throw new Error('within matched no triangles. Check the ids with describe_model.');
      m = new Map(hits.map(({ mesh, set }) => {
        const tris = new Uint8Array(mesh.userData.paintCache.triCount);
        for (const t of set) tris[t] = 1;
        return [mesh, tris];
      }));
    }
    if (изол) {
      const было = m?.get(изол.mesh);
      const tris = new Uint8Array(изол.mesh.userData.paintCache.triCount);
      for (const t of изол.tris) if (!m || было?.[t]) tris[t] = 1;
      m = new Map([[изол.mesh, tris]]);
    }
    return m;
  }

  /** Камера снимка: луч, проекция и глубина — всё для точек этого кадра. */
  function кадр({ view = 'three-quarter', width, height, focus, isolate }, дело) {
    const W = k.size(width, 768), H = k.size(height, 576);
    return k.withView(view, W, H, (cam) => {
      const изол = k.isolateOn(isolate);
      try {
        const цели = изол ? [изол.copy] : viewport.paintables.map((p) => p.mesh);
        const луч = (x, y) => {
          ray.setFromCamera(new THREE.Vector2((x / W) * 2 - 1, -(y / H) * 2 + 1), cam);
          const h = ray.intersectObjects(цели, false)[0];
          if (!h) return null;
          const mesh = изол ? изол.mesh : h.object;
          return { ...viewport.hitInfo(h, mesh, cam), faceIndex: изол ? изол.tris[h.faceIndex] : h.faceIndex, far: h.point.clone().applyMatrix4(cam.matrixWorldInverse).z * -1 };
        };
        const пиксель = (z) => (cam.isPerspectiveCamera
          ? (2 * Math.tan((cam.fov * Math.PI) / 360) * z) / cam.zoom / H
          : (cam.top - cam.bottom) / cam.zoom / H);
        return дело({ W, H, cam, изол, луч, пиксель });
      } finally {
        изол?.restore();
      }
    }, focus);
  }

  /** Полотно развёртки: пиксели снимка `render_uv` → тексели. */
  function полотно({ mesh, uv_size: S0 }) {
    const [{ mesh: m, cache }] = k.meshesFor(mesh ?? 0);
    const S = api.targets.get(m).size;
    const f = S / Math.min(2048, Math.max(256, (S0 | 0) || 1024));
    return { mesh: m, cache, S, f, в: (p) => ({ x: p.x * f, y: p.y * f }) };
  }

  async function ответ(res, args) {
    if (!args.render) return res;
    const вид = args.space === 'uv'
      ? k.render_uv({ mesh: args.mesh ?? 0, size: args.uv_size })
      : await k.render_view({ view: args.view, width: args.width, height: args.height, focus: args.focus, isolate: args.isolate });
    return { ...вид, ...res };
  }

  function итог(r, args, прочее = {}) {
    if (!r.texels) {
      throw new Error('Nothing was painted: the points or the shape missed the surface'
        + `${args.within ? ', or it is outside "within"' : ''}${api.selection() ? `, or it is outside the current selection (made by ${api.selection().by})` : ''}${api.layersInfo()[args.layer ?? api.activeLayer()]?.face ? ', or it is outside the face (the active layer is an expression)' : ''}. Check the pixels against the same render_view.`);
    }
    return { painted: r.meshes, layer: args.layer ?? api.activeLayer(), ...прочее, ...(api.selection() ? { insideSelection: true } : {}) };
  }

  /* Кисть и ластик */

  function кистьИз(args) {
    if (args.brush !== undefined && !КИСТИ.has(args.brush)) throw new Error(`No brush "${args.brush}". Brushes: ${[...КИСТИ.keys()].join(', ')}.`);
    const b = { ...КИСТИ.get(args.brush ?? 'hardRound') };
    for (const n of ['hardness', 'flow', 'grain', 'scatter', 'spacing', 'shape']) if (args[n] !== undefined) b[n] = args[n];
    return b;
  }

  /** Пройти путь шагами не длиннее `шаг`: первая точка, потом всё между. */
  function* шаги(p, шаг) {
    yield p[0];
    for (let i = 1; i < p.length; i++) {
      const dx = p[i].x - p[i - 1].x, dy = p[i].y - p[i - 1].y;
      const n = Math.max(1, Math.ceil(Math.hypot(dx, dy) / шаг));
      for (let j = 1; j <= n; j++) yield { x: p[i - 1].x + (dx * j) / n, y: p[i - 1].y + (dy * j) / n };
    }
  }

  function вести(args, режим, material) {
    const brush = кистьИз(args);
    const пути = args.paths.map((p) => (args.curve ? кривая(p) : p));
    const просили = args.size > 0 ? args.size : viewport.modelSize * 0.02;
    const отпечатки = new Map();          // меш → список (рисующих) функций
    let мимо = 0, всего = 0, диаметр = просили;
    const поставить = (mesh, fn) => {
      if (++всего > МНОГО) throw new Error(`Too many dabs for one call (over ${МНОГО}). Nothing was painted. Split the paths, or take a larger size or spacing.`);
      if (!отпечатки.has(mesh)) отпечатки.set(mesh, []);
      отпечатки.get(mesh).push(fn);
    };
    const дрожь = (r) => (brush.scatter ? (Math.random() * 2 - 1) * r * brush.scatter : 0);
    let изол = null;

    if (args.space === 'uv') {
      const п = полотно(args);
      const тексель = api.texelSize(п.mesh) || 1;
      диаметр = Math.max(просили, 1.5 * тексель);
      const r = диаметр / 2 / тексель;
      for (const p of пути) {
        for (const q of шаги(p.map(п.в), Math.max(0.5, r * (brush.spacing ?? 0.25)))) {
          const x = q.x + дрожь(r), y = q.y + дрожь(r);
          if (x < -r || y < -r || x > п.S + r || y > п.S + r) { мимо++; continue; }
          поставить(п.mesh, (s) => s.dab2D(x, y, r, brush));
        }
      }
    } else {
      кадр(args, (к) => {
        изол = к.изол && { mesh: к.изол.mesh, tris: к.изол.tris };
        диаметр = Math.max(просили, 1.5 * api.texelSize());
        for (const p of пути) {
          // Радиус в пикселях снимка — по глубине первой точки, попавшей в модель.
          let z = 0;
          for (const q of p) { const h = к.луч(q.x, q.y); if (h) { z = h.far; break; } }
          if (!z) { мимо += p.length; continue; }
          const rпикс = диаметр / 2 / к.пиксель(z);
          for (const q of шаги(p, Math.max(0.2, rпикс * (brush.spacing ?? 0.25)))) {
            const h = к.луч(q.x + дрожь(rпикс), q.y + дрожь(rпикс));
            if (!h) { мимо++; continue; }
            const r = диаметр / 2 / h.scale;
            поставить(h.mesh, (s) => s.dab(h.local, r, h.viewDir, brush, true, h.basis));
          }
        }
      });
    }
    const где = граница(args.within, изол);
    const r = k.draw([...отпечатки].filter(([m]) => !где || где.has(m)).map(([mesh, список]) => ({ mesh, tris: где?.get(mesh), draw: (s) => { for (const f of список) f(s); } })),
      { mode: режим, material, layer: args.layer, label: режим === 'erase' ? 'act.aiErase' : 'act.aiBrush' });
    const d = +диаметр.toPrecision(3);
    return итог(r, args, { size: d, dabs: всего, ...(мимо ? { missedDabs: мимо } : {}),
      ...(диаметр > просили ? { note: `The texture cannot hold a thinner line: the brush was widened to ${d} m (1.5 texels).` } : {}) });
  }

  async function paint_stroke(args, ctx) {
    k.requireModel(); проверитьСлой(args.layer);
    const res = вести(args, 'paint', await k.материал(args, ctx));
    api.say('mcp.did.brush');
    return ответ(res, args);
  }

  async function erase(args) {
    k.requireModel(); проверитьСлой(args.layer);
    if (!!args.paths === !!args.target) throw new Error('Give either paths (brush) or target (whole triangles).');
    let res;
    if (args.paths) res = вести(args, 'erase', null);
    else {
      const hits = k.select(args.target);
      if (!hits.length) throw new Error('The target matched no triangles. Check the ids with describe_model.');
      const где = граница(args.within, null);
      res = итог(k.draw(hits.filter(({ mesh }) => !где || где.has(mesh)).map(({ mesh, set }) => ({ mesh, tris: где?.get(mesh), draw: (s) => s.fillTriangles(set) })),
        { mode: 'erase', layer: args.layer, label: 'act.aiErase' }), args);
    }
    api.say('mcp.did.erase');
    return ответ(res, args);
  }

  /* Трафареты: фигура, надпись, картинка */

  /**
   * Напечатать трафарет: в кадре — проекцией на всё, что видно спереди, в
   * развёртке — прямо по текселям.
   * @param {(в: Function, f: number) => {fn: Function, box: object}} собрать
   *   трафарет в координатах панели; `в` переводит точку, f — масштаб
   * @param {object} [деталь] точка снимка: печатать только на детали под ней
   */
  function напечатать(args, собрать, { material, label, деталь = null }) {
    const brush = { flow: args.flow ?? 1 };
    if (args.space === 'uv') {
      const п = полотно(args);
      const { fn, box } = собрать(п.в, п.f);
      const где = граница(args.within, null);
      if (где && !где.has(п.mesh)) return { texels: 0 };
      return k.draw([{ mesh: п.mesh, tris: где?.get(п.mesh), draw: (s) => s.stampStencil2D(fn, box, brush) }], { material, layer: args.layer, label });
    }
    let где = null;
    const части = кадр(args, (к) => {
      let изол = к.изол && { mesh: к.изол.mesh, tris: к.изол.tris };
      // На слое лица деталь одна — само лицо: чёлка его не загораживает.
      const лицо = api.layersInfo()[args.layer ?? api.activeLayer()]?.face && api.face();
      if (!изол && лицо) изол = { mesh: лицо.mesh, tris: Array.from(лицо.tris.keys()).filter((t) => лицо.tris[t]) };
      if (!изол && деталь) {
        const h = к.луч(деталь.x, деталь.y);
        if (!h) throw new Error('The center of the picture misses the model. Move it, or pass one_piece:false.');
        const parts = k.partsOf(h.mesh, h.cache).pieces;
        изол = { mesh: h.mesh, tris: parts.list[parts.id[h.faceIndex]] };
      }
      где = граница(args.within, изол);
      const { fn, box } = собрать((p) => p, 1);
      let одна = null;
      if (изол) { одна = { mesh: изол.mesh, tris: new Uint8Array(изол.mesh.userData.paintCache.triCount) }; for (const t of изол.tris) одна.tris[t] = 1; }
      const dep = viewport.depthSnapshot(одна, { cam: к.cam, W: к.W, H: к.H });
      return viewport.paintables.filter(({ mesh }) => !где || где.has(mesh)).map(({ mesh }) => {
        const { mvp, viewDir } = api.projectionFor(mesh, к.cam);
        const depth = dep && { ...dep, mv: dep.mvFor(mesh) };
        return { mesh, tris: где?.get(mesh), draw: (s) => s.stampProjected(mvp.elements, к.W, к.H, fn, viewDir, brush, true, { clip: box, depth, tris: где?.get(mesh) }) };
      });
    });
    return k.draw(части, { material, layer: args.layer, label });
  }

  async function draw_shape(args, ctx) {
    k.requireModel(); проверитьСлой(args.layer);
    const material = await k.материал(args, ctx);
    const { shape, from, to, outline = false, thickness = 3 } = args;
    const делать = { rect: rectStencil, ellipse: ellipseStencil }[shape];
    if (!делать) throw new Error('shape must be "rect" or "ellipse".');
    const r = напечатать(args, (в, f) => {
      const a = в(from), b = в(to), c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, у = рад(args.angle);
      const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y), т = Math.max(0.5, thickness * f);
      return { fn: повернуть(делать(a.x, a.y, b.x, b.y, outline, т), c, у), box: quadBounds(углы(c, w, h, у), Math.ceil(т) + 2) };
    }, { material, label: 'act.aiShape' });
    const res = итог(r, args);
    api.say('mcp.did.shape');
    return ответ(res, args);
  }

  async function draw_text(args) {
    k.requireModel(); проверитьСлой(args.layer);
    const material = materialOf(args);
    const холст = api.textCanvas(String(args.text), args.font, `rgb(${material.color.join(',')})`);
    // Надпись — та же картинка с прозрачностью: тогда край ровный на любой развёртке.
    const img = decalFromCanvas('text', холст.canvas);
    const h = (args.text_height ?? 48) * (img.h / холст.px);
    const r = напечатать(args, (в, f) => {
      const q = углы(в(args.at), (h * f * img.w) / img.h, h * f, рад(args.angle));
      return { fn: decalStencil(img, q), box: quadBounds(q) };
    }, { material, label: 'act.aiText' });
    const res = итог(r, args, { textWidth: Math.round((h * img.w) / img.h) });
    api.say('mcp.did.text', String(args.text));
    return ответ(res, args);
  }

  async function place_image(args, ctx) {
    k.requireModel(); проверитьСлой(args.layer);
    if (!!args.at === !!args.corners) throw new Error('Give either at (center) or corners (four points).');
    const f0 = await k.readImage(args.image, ctx);
    let img;
    try { img = await loadDecalImage(new File([f0.bytes], f0.name)); } catch { throw new Error(`Could not read the picture ${f0.name}.`); }
    k.неЗанято(); проверитьСлой(args.layer);
    const uv = args.space === 'uv';
    const центр = args.at || { x: args.corners.reduce((s, p) => s + p.x, 0) / 4, y: args.corners.reduce((s, p) => s + p.y, 0) / 4 };
    const сторона = uv ? (args.uv_size || 1024) : Math.min(k.size(args.width, 768), k.size(args.height, 576));
    const w = args.image_width ?? сторона / 3;
    const r = напечатать(args, (в, f) => {
      const q = args.corners ? args.corners.map(в) : углы(в(центр), w * f, (w * f * img.h) / img.w, рад(args.angle));
      return { fn: decalStencil(img, q), box: quadBounds(q) };
    }, {
      material: materialOf({ color: '#ffffff', roughness: args.roughness, metalness: args.metalness, opacity: args.opacity }),
      label: 'act.aiImage', деталь: args.one_piece === false || args.within ? null : центр,
    });
    const res = итог(r, args, { image: { name: f0.name, width: img.w, height: img.h } });
    api.say('mcp.did.image', f0.name);
    return ответ(res, args);
  }

  /* Лассо */

  async function select_area(args) {
    k.requireModel();
    const { action = 'set', points, target, mode = 'new', through = false } = args;
    const было = api.selection();
    if (было?.by === 'owner' && !args.replace_owner) {
      throw new Error('The current selection was made by the owner. Nothing was changed. Ask the owner, then pass replace_owner:true, or paint inside it.');
    }
    if (action === 'set') {
      if (!!points === !!target) throw new Error('Give either points (a contour) or target (triangles).');
      const fresh = new Map();
      if (target) {
        const hits = k.select(target);
        if (!hits.length) throw new Error('The target matched no triangles. Check the ids with describe_model.');
        for (const { mesh, set } of hits) fresh.set(api.targets.get(mesh), api.trisMask(mesh, set));
      } else if (args.space === 'uv') {
        const п = полотно(args);
        fresh.set(api.targets.get(п.mesh), rasterPolygon(points.map(п.в), п.S, п.S));
      } else {
        кадр(args, (к) => {
          const cover = rasterPolygon(points, к.W, к.H);
          let одна = null;
          if (к.изол) { одна = { mesh: к.изол.mesh, tris: new Uint8Array(к.изол.mesh.userData.paintCache.triCount) }; for (const t of к.изол.tris) одна.tris[t] = 1; }
          const dep = through ? null : viewport.depthSnapshot(одна, { cam: к.cam, W: к.W, H: к.H });
          for (const { mesh, cache } of viewport.paintables) {
            if (одна && mesh !== одна.mesh) continue;
            const tg = api.targets.get(mesh);
            const { mvp, viewDir } = api.projectionFor(mesh, к.cam);
            const sel = projectCover(cache, tg.size, mvp.elements, к.W, к.H, cover, viewDir, true,
              { depth: dep && { ...dep, mv: dep.mvFor(mesh) }, tris: одна?.tris });
            if (sel) fresh.set(tg, sel);
          }
        });
      }
      if (!fresh.size && mode === 'new') throw new Error('The contour selected nothing; the selection was not changed. Check the pixels against the same render_view.');
      api.select(fresh, mode);
    } else if (action === 'all') api.selectAll();
    else if (action === 'invert') { if (!было) throw new Error('There is no selection to invert.'); api.selectInvert(); }
    else if (action === 'clear') api.selectClear();
    else throw new Error('action must be set, all, invert or clear.');

    const стало = api.selection();
    api.say(стало ? 'mcp.did.select' : 'mcp.did.deselect');
    const res = { selection: стало };
    if (!args.render || !стало) return res;
    const все = viewport.paintables.map(({ mesh, cache }) => ({ mesh, set: new Set(Array.from({ length: cache.triCount }, (_, i) => i)) }));
    return { ...(await k.previewOf(все, args.view ?? 'three-quarter', args.focus, args.isolate)), ...res };
  }

  /* Пипетка */

  function pick_material(args) {
    k.requireModel();
    const взять = (mesh, u, v) => {
      const m = api.targets.get(mesh).sampleMaterialUV(u, v);
      const o = (x) => Math.round(x * 100) / 100;
      return { color: '#' + m.color.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('').toUpperCase(), roughness: o(m.roughness), metalness: o(m.metalness), opacity: o(m.opacity) };
    };
    if (args.space === 'uv') {
      const п = полотно(args);
      return { points: args.points.map((p) => ({ ...p, ...взять(п.mesh, п.в(p).x / п.S, 1 - п.в(p).y / п.S) })) };
    }
    return { points: кадр(args, (к) => args.points.map((p) => {
      const h = к.луч(p.x, p.y);
      if (!h) return { ...p, hit: false };
      return { ...p, hit: true, mesh: h.mesh.name, piece: k.partsOf(h.mesh, h.cache).pieces.id[h.faceIndex], ...взять(h.mesh, h.uv.x, h.uv.y) };
    })) };
  }

  return { paint_stroke, erase, draw_shape, draw_text, place_image, select_area, pick_material };
}

/** Маска текселей под гранями — ею мазок держится в границах, ею же задаётся выделение. */
export function trisMask(cache, S, tris) {
  const out = new Uint8Array(S * S);
  const put = (t) => rasterTri(cache, S, t, (p) => { out[p] = 255; });
  if (tris instanceof Set) for (const t of tris) put(t);
  else for (let t = 0; t < tris.length; t++) if (tris[t]) put(t);
  return out;
}
