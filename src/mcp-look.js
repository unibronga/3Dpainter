/**
 * Команды ИИ: палитра материалов, прозрачность и наложение слоя, лицо с
 * выражениями, свет и эффекты вида.
 *
 * Красит лицо не отдельная команда, а те же инструменты: `edit_expression`
 * показывает выражение и делает его слой активным, дальше кисть, фигуры,
 * картинка и заливка ложатся в него — и только на грани лица.
 *
 * Что принадлежит человеку (его слой, лицо, выражение), меняется только с
 * `replace_owner: true` — то есть после его «да». Прежние значения команда
 * возвращает, чтобы их можно было вернуть: свет, эффекты и свойства слоя
 * в историю не пишутся.
 */

import { MATERIAL_GROUPS, materialFrom } from './modals.js';
import { PATTERNS, patternAt } from './patterns.js';
import { drawMaterialBall } from './matball.js';
import { EXPRESSIONS, SLOTS } from './face.js';
import { LEVELS_OFF } from './effects.js';
import { countTris } from './zones.js';

const схема = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });
const СПРОСИ = { type: 'boolean', description: 'Allow changing what belongs to the owner. Ask the owner first.' };
const НАЛОЖЕНИЯ = ['normal', 'multiply', 'screen'];
const ЧАСТЬ = { type: 'string', enum: SLOTS, description: '"eyes" (with brows), "mouth", or "full": the whole face as one picture. The face shows either full, or eyes + mouth.' };
const имя = (key) => key.slice(key.indexOf('.') + 1);

/** @param {object} target отбор граней — тот же, что у `fill` */
export const lookTools = (target) => [
  {
    name: 'list_materials',
    description: 'The material library: metal, wood, stone, brick, glass, water, fabric, rust and others, with their colors, surface and pattern, and a picture of the samples. Paint with one by passing material (and a color from the list, or any other) to fill, fill_at, paint_stroke or draw_shape. Read-only.',
    inputSchema: схема({}),
  },
  {
    name: 'set_layer',
    description: 'Set the opacity and the blend mode of a layer: normal; multiply darkens what is below (shadows, dirt, ambient occlusion); screen lightens it (highlights, glow). Works on your own layers; a layer of the owner needs replace_owner:true. Not an undo step: the previous values are returned.',
    inputSchema: схема({
      layer: { type: 'integer', minimum: 0, description: 'Layer index from get_state. Default: the active layer.' },
      opacity: { type: 'number', minimum: 0, maximum: 1 },
      blend: { type: 'string', enum: НАЛОЖЕНИЯ },
      replace_owner: СПРОСИ,
    }),
  },
  {
    name: 'set_face',
    description: 'Make the face of a character: name its triangles, and expressions can then be drawn on them. They leave as the separate material "Face", with an atlas per part and a JSON for the game. Give target (as in fill, on one mesh) or material (a material of the model). With neither, only turns the mouth part on or off. A face that already exists has to be removed first.',
    inputSchema: схема({
      target,
      material: { type: 'string', description: 'Name of a material of the model that covers the face.' },
      mouth: { type: 'boolean', description: 'false for a character without a mouth. Default true.' },
      replace_owner: СПРОСИ,
    }),
  },
  {
    name: 'remove_face',
    description: 'Remove the face together with all its expressions. The paint of the ordinary layers stays. Cannot be undone.',
    inputSchema: схема({ replace_owner: СПРОСИ }),
  },
  {
    name: 'edit_expression',
    description: 'Show an expression of the face and start drawing it: creates it if it is new and makes its layer active. After that paint_stroke, erase, draw_shape, place_image, fill go into this expression and stay on the face. Look at the face with the returned view and focus. Call set_active_layer to go back to ordinary layers. An expression of the owner is shown, but needs replace_owner:true to be drawn on.',
    inputSchema: схема({
      part: ЧАСТЬ,
      name: { type: 'string', minLength: 1, maxLength: 40, description: `Built-in: ${EXPRESSIONS.join(', ')}. Any other name makes your own expression. The game expects "neutral"; "blink" is used for blinking.` },
      copy_from: { type: 'string', maxLength: 40, description: 'Start a new expression as a copy of this drawn one of the same part.' },
      replace_owner: СПРОСИ,
    }, ['part', 'name']),
  },
  {
    name: 'delete_expression',
    description: 'Delete an expression with everything drawn in it. Its undo steps go with it.',
    inputSchema: схема({ part: ЧАСТЬ, name: { type: 'string', maxLength: 40 }, replace_owner: СПРОСИ }, ['part', 'name']),
  },
  {
    name: 'set_light',
    description: 'Light of the view: strength, direction, or off (colors exactly as in the texture). Changes only how the model is shown, in the window and in render_view, never the paint. The owner sees it: put the returned previous values back when you are done, unless the owner asked for this light.',
    inputSchema: схема({
      power: { type: 'number', minimum: 0.3, maximum: 2, description: '1 is normal.' },
      angle: { type: 'number', minimum: 0, maximum: 360, description: 'Turn of the sun around the model, degrees. 0 is normal.' },
      unlit: { type: 'boolean', description: 'true: no light and shadow at all.' },
    }),
  },
  {
    name: 'set_effect',
    description: 'View effect: pixelArt or anime (cel shading), or none. Changes only how the model is shown, in the window and in render_view; paint, maps and exported files stay the same. One effect at a time. The previous state is returned.',
    inputSchema: схема({
      effect: { type: 'string', enum: ['none', 'pixelArt', 'anime'] },
      size: { type: 'integer', minimum: 2, maximum: 24, description: 'pixelArt: pixel size.' },
      levels: { type: 'integer', minimum: 2, maximum: LEVELS_OFF, description: `pixelArt: shades per channel (4 gives 64 colors); ${LEVELS_OFF} is all colors.` },
      outline: { type: 'boolean', description: 'pixelArt: dark outline.' },
      steps: { type: 'integer', minimum: 2, maximum: 4, description: 'anime: steps of light.' },
      line: { type: 'integer', minimum: 0, maximum: 6, description: 'anime: outline width in pixels, 0 is none.' },
      creases: { type: 'boolean', description: 'anime: lines on sharp edges too.' },
      rim: { type: 'number', minimum: 0, maximum: 1, description: 'anime: rim light.' },
    }, ['effect']),
  },
];

const СВОИ = { pixelArt: ['size', 'levels', 'outline'], anime: ['steps', 'line', 'creases', 'rim'] };

/**
 * @param {object} api страница (`main.js`)
 * @param {object} k общее с `mcp.js`: requireModel, select, render_view
 */
export function createLookTools(api, k) {
  const { viewport } = api;

  /* ── Палитра ── */

  /** Лист образцов: шар — цвет и блеск, полоска под ним — узор. */
  function листОбразцов() {
    const Ш = 92, В = 116, ПОЛЕ = 118, СТОЛБЦОВ = 6;
    const c = document.createElement('canvas');
    c.width = ПОЛЕ + Ш * СТОЛБЦОВ; c.height = В * MATERIAL_GROUPS.length;
    const g = c.getContext('2d');
    g.fillStyle = '#5b616a';
    g.fillRect(0, 0, c.width, c.height);
    MATERIAL_GROUPS.forEach((гр, j) => {
      g.fillStyle = '#fff'; g.font = 'bold 15px sans-serif';
      g.fillText(имя(гр.key), 8, j * В + 44);
      гр.colors.slice(0, СТОЛБЦОВ).forEach((hex, i) => {
        const m = materialFrom(гр, hex);
        const x = ПОЛЕ + i * Ш, y = j * В;
        const шар = document.createElement('canvas');
        шар.width = шар.height = 76;
        drawMaterialBall(шар, { ...m, alpha: m.opacity, checker: m.opacity < 1 });
        g.drawImage(шар, x + 8, y + 2);
        const полоса = g.createImageData(76, 16);
        for (let v = 0; v < 16; v++) for (let u = 0; u < 76; u++) {
          const доля = m.pattern.id === 'none' ? 0 : patternAt(m.pattern, (u + 0.5) / 256, (v + 0.5) / 256);
          for (let q = 0; q < 3; q++) полоса.data[(v * 76 + u) * 4 + q] = m.color[q] + (m.color2[q] - m.color[q]) * доля;
          полоса.data[(v * 76 + u) * 4 + 3] = 255;
        }
        g.putImageData(полоса, x + 8, y + 80);
        g.fillStyle = '#fff'; g.font = '11px monospace';
        g.fillText(hex.toUpperCase(), x + 20, y + 109);
      });
    });
    return c.toDataURL('image/png').split(',')[1];
  }

  function list_materials() {
    return {
      image: листОбразцов(), mimeType: 'image/png',
      materials: MATERIAL_GROUPS.map((g) => ({
        material: имя(g.key), roughness: g.roughness, metalness: g.metalness, opacity: g.opacity ?? 1,
        pattern: g.pattern || null, colors: g.colors.map((c) => c.toUpperCase()),
      })),
      patterns: PATTERNS.map((p) => p.id),
      use: 'fill {target, material:"metal", color:"#C9A227"}. Any color works with any material; without color the first of the list is taken. For a clean surface without scratches or grain add pattern {id:"none"}. Your own picture as paint: texture {image, repeat}.',
    };
  }

  /* ── Слой ── */

  function set_layer({ layer = api.activeLayer(), opacity, blend, replace_owner = false }) {
    k.requireModel();
    const L = api.layersInfo()[layer];
    if (!L) throw new Error(`No layer ${layer}. Layers: ${api.layersInfo().map((l) => `${l.index} "${l.name}"`).join(', ')}.`);
    if (opacity === undefined && blend === undefined) throw new Error('Give opacity, blend, or both.');
    if (blend !== undefined && !НАЛОЖЕНИЯ.includes(blend)) throw new Error(`blend must be one of ${НАЛОЖЕНИЯ.join(', ')}.`);
    if (opacity !== undefined && !(opacity >= 0 && opacity <= 1)) throw new Error('opacity must be from 0 to 1.');
    if (L.face) throw new Error(`Layer ${layer} holds the expressions of the face: they go to the game as pictures, without layer opacity and blending.`);
    if (L.by !== 'claude' && !replace_owner) throw new Error(`Layer ${layer} "${L.name}" belongs to the owner. Nothing was changed. Ask the owner, then pass replace_owner:true.`);
    api.styleLayer(layer, { opacity, blend });
    const стало = api.layersInfo()[layer];
    api.say('mcp.did.layerStyle', L.name, Math.round(стало.opacity * 100));
    return { layer, opacity: стало.opacity, blend: стало.blend, before: { opacity: L.opacity, blend: L.blend }, ...(стало.visible ? {} : { note: 'The layer is hidden.' }) };
  }

  /* ── Лицо ── */

  const безЛица = () => new Error('The model has no face yet. Make it with set_face {target} or set_face {material}.');
  const r3 = (v) => Math.round(v * 1000) / 1000;

  /** Куда смотреть: вид и рамка лица — готовыми параметрами `render_view`. */
  function взгляд(f) {
    const b = viewport.trisBox(f.mesh, f.mesh.userData.paintCache, f.tris);
    return { view: 'front', focus: { box: { min: b.min.toArray().map(r3), max: b.max.toArray().map(r3) } } };
  }

  /** Чьё выражение: ИИ не трогает нарисованное человеком без его «да». */
  const чужое = (e) => e && (e.by !== 'claude' || e.touchedByOwner);

  function set_face({ target, material, mouth, replace_owner = false }) {
    k.requireModel();
    const f = api.face();
    if (target && material) throw new Error('Give either target or material, not both.');
    if (!target && !material) {
      if (typeof mouth !== 'boolean') throw new Error(`Give target or material. Materials of the model: ${api.faceMaterials().join(', ') || 'none'}.`);
      if (!f) throw безЛица();
      if (f.by !== 'claude' && !replace_owner) throw new Error('The face was made by the owner. Nothing was changed. Ask the owner, then pass replace_owner:true.');
      if (f.mouth !== mouth) api.faceMouth(mouth);
    } else {
      if (f) throw new Error(`The model already has a face (made by ${f.by === 'claude' ? 'you' : 'the owner'}), nothing was changed. Draw on it with edit_expression, or remove it with remove_face first.`);
      let mesh, tris, имяМатериала = null;
      if (material) {
        const м = api.faceMaterial(material);
        if (!м) throw new Error(`No material "${material}". Materials of the model: ${api.faceMaterials().join(', ') || 'none'}.`);
        ({ mesh, tris } = м); имяМатериала = м.name;
      } else {
        const hits = k.select(target);
        if (!hits.length) throw new Error('The target matched no triangles. Check the ids with describe_model.');
        if (hits.length > 1) throw new Error(`A face lies on one mesh, but the target matched ${hits.map((h) => `"${h.mesh.name}"`).join(', ')}. Add mesh to the target.`);
        mesh = hits[0].mesh;
        tris = new Uint8Array(mesh.userData.paintCache.triCount);
        for (const t of hits[0].set) tris[t] = 1;
      }
      const задеты = api.zones().filter((z) => z.by !== 'ai' && z.mesh === mesh && z.tris.some((v, i) => v && tris[i])).map((z) => z.name);
      if (задеты.length && !replace_owner) throw new Error(`The target overlaps zones of the owner (${задеты.join(', ')}): the face would take their triangles. Nothing was changed. Ask the owner, then pass replace_owner:true.`);
      if (!api.setFace(mesh, tris, имяМатериала)) throw new Error('No face was made: these triangles have no place on the UV map.');
      if (mouth === false) api.faceMouth(false);
    }
    const стало = api.face();
    api.say('mcp.did.face', countTris(стало.tris));
    return { face: { mesh: стало.mesh.name, triangles: countTris(стало.tris), mouth: стало.mouth }, look: взгляд(стало),
      hint: 'Paint the skin of the face on an ordinary layer; draw eyes and mouth with edit_expression.' };
  }

  function remove_face({ replace_owner = false } = {}) {
    k.requireModel();
    const f = api.face();
    if (!f) throw безЛица();
    const чужие = f.list.filter((e) => e.drawn && чужое(e)).map((e) => `${e.part} ${e.name}`);
    if (!replace_owner && (f.by !== 'claude' || чужие.length)) {
      throw new Error(`${f.by !== 'claude' ? 'The face was made by the owner' : `The owner has drawn on it (${чужие.join(', ')})`}. Nothing was removed. Ask the owner, then pass replace_owner:true; it cannot be undone.`);
    }
    api.removeFace();
    api.say('mcp.did.faceRemove');
    return { removed: true, expressions: f.list.length };
  }

  function edit_expression({ part, name, copy_from, replace_owner = false }) {
    k.requireModel();
    const f = api.face();
    if (!f) throw безЛица();
    if (!SLOTS.includes(part)) throw new Error(`part must be one of ${SLOTS.join(', ')}.`);
    if (part === 'mouth' && !f.mouth) throw new Error('The mouth is turned off for this face. Turn it on with set_face {mouth:true}.');
    const id = api.expressionId(String(name || ''));
    if (!id) throw new Error('name is empty.');
    const было = f.list.find((e) => e.part === part && e.name === id);
    if (чужое(было) && было.drawn && !replace_owner) {
      throw new Error(`The expression ${part} "${id}" was drawn by the owner. Nothing was changed. See it with get_face {render:true}; to draw on it, ask the owner and pass replace_owner:true.`);
    }
    if (copy_from !== undefined) {
      const из = api.expressionId(String(copy_from));
      const нарисованы = f.list.filter((e) => e.part === part && e.drawn).map((e) => e.name);
      if (было?.drawn) throw new Error(`${part} "${id}" is already drawn; copy_from works only for a new expression.`);
      if (!нарисованы.includes(из)) throw new Error(`No drawn expression ${part} "${copy_from}" to copy. Drawn: ${нарисованы.join(', ') || 'none'}.`);
      api.editExpression(part, id, из);
    } else api.editExpression(part, id);
    api.say('mcp.did.expr', api.expressionTitle(part, id));
    const стало = api.face();
    return { part, name: id, created: !было, layer: api.activeLayer(), shown: стало.shown, look: взгляд(стало),
      hint: 'The layer is active: paint now. It keeps to the face; the paint of the skin is below it.' };
  }

  function delete_expression({ part, name, replace_owner = false }) {
    k.requireModel();
    const f = api.face();
    if (!f) throw безЛица();
    const id = api.expressionId(String(name || ''));
    const e = f.list.find((x) => x.part === part && x.name === id);
    if (!e) throw new Error(`No expression ${part} "${name}". Expressions: ${f.list.map((x) => `${x.part} ${x.name}`).join(', ') || 'none'}.`);
    if (чужое(e) && !replace_owner) throw new Error(`The expression ${part} "${id}" belongs to the owner. Nothing was deleted. Ask the owner, then pass replace_owner:true; it cannot be undone.`);
    api.deleteExpression(part, id);
    api.say('mcp.did.exprDelete', api.expressionTitle(part, id));
    return { deleted: { part, name: id }, expressions: api.face().list };
  }

  /** Все нарисованные выражения одним листом: каждое на модели, спереди. */
  async function листВыражений() {
    const f = api.face();
    const все = f.list.filter((e) => e.drawn).slice(0, 24);
    if (!все.length) return null;
    const S = 256, вид = взгляд(f);
    // Снимки — подряд, без ожиданий: в окне человека лицо не мелькнёт.
    const снимки = api.withExpressions((показать) => все.map((e) => {
      показать(e.part, e.name);
      return k.render_view({ ...вид, width: S, height: S, flat: true });
    }));
    const столбцов = Math.min(4, все.length);
    const c = document.createElement('canvas');
    c.width = столбцов * S; c.height = Math.ceil(все.length / столбцов) * (S + 22);
    const g = c.getContext('2d');
    g.fillStyle = '#2b2f35'; g.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < все.length; i++) {
      const im = new Image();
      im.src = 'data:image/png;base64,' + (await снимки[i]).image;
      await im.decode();
      const x = (i % столбцов) * S, y = Math.floor(i / столбцов) * (S + 22);
      g.drawImage(im, x, y + 22);
      g.fillStyle = '#fff'; g.font = '14px sans-serif';
      g.fillText(`${все[i].part}: ${все[i].name}`, x + 8, y + 16);
    }
    return { image: c.toDataURL('image/png').split(',')[1], mimeType: 'image/png' };
  }

  async function get_face({ render = false } = {}) {
    k.requireModel();
    const f = api.face();
    const материалы = api.faceMaterials();
    if (!f) return { face: null, modelMaterials: материалы };
    const лист = render ? await листВыражений() : null;
    return { ...(лист || {}), face: описаниеЛица(f), look: взгляд(f), ...(render && !лист ? { note: 'No expression is drawn yet.' } : {}) };
  }

  /* ── Свет и эффекты ── */

  function set_light({ power, angle, unlit }) {
    if (power === undefined && angle === undefined && unlit === undefined) throw new Error('Give power, angle or unlit.');
    const before = api.look().light;
    const в = (v, a, b, что) => { if (!(v >= a && v <= b)) throw new Error(`${что} must be from ${a} to ${b}.`); return +v; };
    const patch = {
      ...(power === undefined ? {} : { power: в(power, 0.3, 2, 'power') }),
      ...(angle === undefined ? {} : { angle: в(angle, 0, 360, 'angle') }),
    };
    api.setLight(patch, unlit);
    api.say('mcp.did.light');
    return { light: api.look().light, before };
  }

  function set_effect({ effect, ...параметры }) {
    if (effect !== 'none' && !СВОИ[effect]) throw new Error('effect must be none, pixelArt or anime.');
    const чужие = Object.keys(параметры).filter((x) => !СВОИ[effect]?.includes(x));
    if (чужие.length) throw new Error(`${чужие.join(', ')}: not a setting of ${effect}.${СВОИ[effect] ? ` Its settings: ${СВОИ[effect].join(', ')}.` : ''}`);
    const before = api.look().effect;
    api.setEffect(effect, параметры);
    api.say(effect === 'none' ? 'mcp.did.effectOff' : `mcp.did.effect.${effect}`);
    return { effect: api.look().effect, before };
  }

  return { list_materials, set_layer, set_face, remove_face, edit_expression, delete_expression, get_face, set_light, set_effect };
}

/** Лицо словами для ИИ — одно и то же в `get_face` и `get_state`. */
export function описаниеЛица(f) {
  if (!f) return null;
  return { by: f.by, mesh: f.mesh.name, triangles: countTris(f.tris), material: f.materialName || null, mouth: f.mouth, expressions: f.drawn, shown: f.shown, list: f.list };
}
