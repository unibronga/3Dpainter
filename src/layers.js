/**
 * Слои покраски и сборка итоговых карт.
 *
 * У каждого меша свой PaintTarget: развёртки разных объектов занимают один и
 * тот же квадрат 0..1, общая текстура на всех смешала бы их в кашу.
 *
 * Слой хранит не только цвет. Материал выбирается кистью и ложится вместе с
 * краской, поэтому шероховатость и металл живут по текселям, рядом с цветом:
 * иначе «покрасить железом» означало бы сделать железной всю модель.
 *
 * Хранение — сырые буферы Uint8, а не canvas: кисти нужен произвольный доступ
 * к пикселям, через 2D-контекст это было бы на порядок медленнее.
 */

import { t } from './i18n.js';

import * as THREE from 'three';

export const BLEND_MODES = ['normal', 'multiply', 'screen'];

export class Layer {
  /**
   * @param {number} size сторона текстуры
   * @param {string} name готовое имя, либо null — тогда имя даётся номером
   * @param {number} [auto] номер для автоимени: оно переводится вместе с
   *   интерфейсом, а переименованный вручную слой остаётся как назвали
   */
  constructor(size, name, auto) {
    this.name = name;
    this.auto = auto ?? null;
    this.rgba = new Uint8ClampedArray(size * size * 4); // прозрачный
    this.rough = new Uint8Array(size * size);           // 0..255 → 0..1
    this.metal = new Uint8Array(size * size);
    // Непрозрачность самого материала: стекло видно насквозь, краска — нет.
    this.opac = new Uint8Array(size * size).fill(255);
    this.mask = null;      // Uint8Array или null, пока маска не заведена
    this.visible = true;
    this.opacity = 1;
    this.blend = 'normal';
    // Вариант покраски, которому принадлежит слой (номер), либо null — слой
    // общий и виден во всех вариантах. Так «разные лица» живут на одной
    // развёртке: общие слои — тело и одежда, у каждого варианта — своё лицо.
    this.variant = null;
    // Слой лица: 'eyes' | 'mouth' | null. Такой слой — рабочий холст
    // выражения: в нём лежит показанное выражение, остальные хранятся
    // вырезками по прямоугольнику лица (`face.js`). Красится только по
    // граням лица (`PaintTarget.faceMask`).
    this.slot = null;
    // Кто завёл слой: 'ai' — Claude по MCP, null — человек. Свои слои ИИ
    // переименовывает и удаляет, чужие — нет. `touched` — человек поработал
    // на слое ИИ: с этого момента слой для ИИ тоже чужой.
    this.by = null;
    this.touched = false;
  }

  ensureMask(size) {
    if (!this.mask) this.mask = new Uint8Array(size * size).fill(255);
    return this.mask;
  }
}

export class PaintTarget {
  /**
   * @param {number} size — сторона текстуры в пикселях
   * @param {number[]} background — цвет подложки RGB 0..255, виден там, где не крашено
   */
  constructor(size, background = [176, 176, 176]) {
    this.size = size;
    this.background = background;
    // Некрашеная подложка — матовая, неметаллическая и непрозрачная.
    this.bgRough = 230;
    this.bgMetal = 0;
    this.hasTransparency = false;

    this.layers = [new Layer(size, null, 1)];
    this.activeIndex = 0;
    // Включённый вариант покраски: в сборку идут общие слои и слои этого
    // варианта. null — вариантов нет, собираются все слои.
    this.variant = null;
    // Маска текселей лица (Uint8Array S×S, 255 — лицо) — у меша, где лицо
    // задано. По ней мазок в слоях «Глаза» и «Рот» не выходит за лицо.
    this.faceMask = null;
    // Выделение лассо: маска текселей, где разрешено красить, либо null —
    // тогда красится всё. Живёт у цели, а не у слоя: смена слоя его не снимает.
    this.selection = null;

    this.composite = new Uint8ClampedArray(size * size * 4);
    this.imageData = new ImageData(this.composite, size, size);
    this.canvas = document.createElement('canvas');
    this.canvas.width = this.canvas.height = size;
    this.ctx = this.canvas.getContext('2d');

    this.texture = new THREE.CanvasTexture(this.canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = 8;

    // Карта материала. three.js читает шероховатость из зелёного канала, а
    // металл из синего — стандартная упаковка, обе карты в одной текстуре.
    this.orm = new Uint8ClampedArray(size * size * 4);
    this.ormImageData = new ImageData(this.orm, size, size);
    this.ormCanvas = document.createElement('canvas');
    this.ormCanvas.width = this.ormCanvas.height = size;
    this.ormCtx = this.ormCanvas.getContext('2d');

    this.ormTexture = new THREE.CanvasTexture(this.ormCanvas);
    // Это данные, а не картинка: цветовое пространство трогать нельзя.
    this.ormTexture.colorSpace = THREE.NoColorSpace;

    this.compositeRect(null);
  }

  get activeLayer() { return this.layers[this.activeIndex]; }

  /** Виден ли слой в сборке при включённом варианте. */
  inVariant(L) { return L.variant == null || L.variant === this.variant; }

  addLayer(name, variant = null) {
    // Номер в имени — по слоям своей развёртки: в каждой счёт с единицы.
    const номер = this.layers.filter((x) => x.variant === variant && !x.slot).length + 1;
    const l = new Layer(this.size, name || null, name ? null : номер);
    l.variant = variant;
    this.layers.splice(this.activeIndex + 1, 0, l);
    this.activeIndex += 1;
    return l;
  }

  removeLayer(i) {
    if (this.layers.length <= 1) return false;
    this.layers.splice(i, 1);
    this.activeIndex = Math.min(this.activeIndex, this.layers.length - 1);
    this.compositeRect(null);
    return true;
  }

  /**
   * Пересобрать итоговые карты. rect = null — целиком, иначе только
   * прямоугольник мазка: перебирать миллион пикселей на каждое движение мыши
   * нельзя.
   * @param {{x0:number,y0:number,x1:number,y1:number}|null} rect
   */
  compositeRect(rect) {
    const S = this.size;
    const x0 = rect ? Math.max(0, rect.x0) : 0;
    const y0 = rect ? Math.max(0, rect.y0) : 0;
    const x1 = rect ? Math.min(S - 1, rect.x1) : S - 1;
    const y1 = rect ? Math.min(S - 1, rect.y1) : S - 1;
    if (x1 < x0 || y1 < y0) return;

    const out = this.composite;
    const orm = this.orm;
    const [bgR, bgG, bgB] = this.background;
    const layers = this.layers;

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const p = y * S + x;
        const o = p * 4;

        let r = bgR, g = bgG, b = bgB;
        let rough = this.bgRough, metal = this.bgMetal;
        let opac = 255;

        for (let li = 0; li < layers.length; li++) {
          const L = layers[li];
          if (!L.visible || L.opacity <= 0) continue;
          if (L.variant != null && L.variant !== this.variant) continue;

          let a = L.rgba[o + 3] / 255;
          if (a <= 0) continue;
          a *= L.opacity;
          if (L.mask) a *= L.mask[p] / 255;
          if (a <= 0) continue;

          const sr = L.rgba[o], sg = L.rgba[o + 1], sb = L.rgba[o + 2];
          let br, bg2, bb;
          switch (L.blend) {
            case 'multiply':
              br = (r * sr) / 255; bg2 = (g * sg) / 255; bb = (b * sb) / 255;
              break;
            case 'screen':
              br = 255 - ((255 - r) * (255 - sr)) / 255;
              bg2 = 255 - ((255 - g) * (255 - sg)) / 255;
              bb = 255 - ((255 - b) * (255 - sb)) / 255;
              break;
            default:
              br = sr; bg2 = sg; bb = sb;
          }
          r += (br - r) * a;
          g += (bg2 - g) * a;
          b += (bb - b) * a;

          // Поверхность режимами наложения не смешивается: «умножение»
          // осмысленно для цвета, но не для шероховатости.
          rough += (L.rough[p] - rough) * a;
          metal += (L.metal[p] - metal) * a;
          opac += (L.opac[p] - opac) * a;
        }

        // Альфа цветовой карты — это прозрачность материала: её читает
        // three.js, когда у меша включена прозрачность.
        out[o] = r; out[o + 1] = g; out[o + 2] = b; out[o + 3] = opac;
        orm[o] = 255; orm[o + 1] = rough; orm[o + 2] = metal; orm[o + 3] = 255;
      }
    }

    // Грязный прямоугольник putImageData — заливаем в canvas только изменённое.
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    this.ctx.putImageData(this.imageData, 0, 0, x0, y0, w, h);
    this.ormCtx.putImageData(this.ormImageData, 0, 0, x0, y0, w, h);
    this.texture.needsUpdate = true;
    this.ormTexture.needsUpdate = true;
  }

  /**
   * Итоговые карты другого варианта — для выдачи: в GLB каждый вариант
   * уходит своим материалом. Собирается во временные холсты, рабочая сборка
   * после этого возвращается к включённому варианту.
   *
   * @returns {{color: HTMLCanvasElement, orm: HTMLCanvasElement, transparent: boolean, materialPaint: boolean}}
   */
  renderVariant(variant) {
    const прежний = this.variant;
    this.variant = variant;
    this.compositeRect(null);
    const копия = (src) => {
      const c = document.createElement('canvas');
      c.width = c.height = this.size;
      c.getContext('2d').drawImage(src, 0, 0);
      return c;
    };
    const S = this.size;
    let transparent = false, materialPaint = false;
    for (let p = 0; p < S * S; p++) {
      if (this.composite[p * 4 + 3] < 250) transparent = true;
      if (this.orm[p * 4 + 2] > 4 || Math.abs(this.orm[p * 4 + 1] - this.bgRough) > 3) materialPaint = true;
      if (transparent && materialPaint) break;
    }
    const out = { color: копия(this.canvas), orm: копия(this.ormCanvas), transparent, materialPaint };
    this.variant = прежний;
    this.compositeRect(null);
    return out;
  }

  /**
   * Пересчитать признак прозрачности. Полный проход по альфе: узнать, что
   * прозрачности больше НЕТ, иначе нельзя — накопительный флаг умел бы только
   * включаться.
   */
  updateTransparency() {
    const n = this.size * this.size;
    for (let p = 0; p < n; p++) {
      if (this.composite[p * 4 + 3] < 250) { this.hasTransparency = true; return true; }
    }
    this.hasTransparency = false;
    return false;
  }

  /** Цвет итоговой текстуры в точке UV — для пипетки. */
  sampleUV(u, v) {
    const o = this._offsetUV(u, v) * 4;
    return [this.composite[o], this.composite[o + 1], this.composite[o + 2]];
  }

  /** Материал целиком в точке UV: цвет плюс поверхность. */
  sampleMaterialUV(u, v) {
    const p = this._offsetUV(u, v);
    const o = p * 4;
    return {
      color: [this.composite[o], this.composite[o + 1], this.composite[o + 2]],
      roughness: this.orm[o + 1] / 255,
      metalness: this.orm[o + 2] / 255,
      opacity: this.composite[o + 3] / 255,
    };
  }

  _offsetUV(u, v) {
    const S = this.size;
    const x = Math.min(S - 1, Math.max(0, Math.floor(u * S)));
    const y = Math.min(S - 1, Math.max(0, Math.floor((1 - v) * S)));
    return y * S + x;
  }

  dispose() {
    this.texture.dispose();
    this.ormTexture.dispose();
  }
}

/**
 * Журнал правок — линейный список с указателем на текущее состояние, как
 * палитра «История» в Photoshop: можно не только шагнуть назад, но и прыгнуть
 * к любому шагу.
 *
 * Хранится только прямоугольник правки, а не весь слой: полный снимок
 * текстуры 2048² — это 16 МБ на каждый мазок.
 */
export class History {
  constructor(limit = 40) {
    this.limit = limit;
    this.entries = [];
    this.index = -1;          // -1 = исходное состояние, до первой правки
    this.onChange = null;
    // Перед применением шага: правка выражения лица лежит в рабочем слое,
    // и прежде чем её откатить, надо показать то выражение, которое правили.
    this.beforeRestore = null;
    // Кто сейчас правит ('owner' | 'ai') и что сделать с новым шагом.
    this.author = () => 'owner';
    this.onPush = null;
  }

  push(entry) {
    this.onPush?.(entry);
    // Новая правка после отмены обрубает всё, что было впереди.
    this.entries.length = this.index + 1;
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
    this.index = this.entries.length - 1;
    this._changed();
  }

  undo() {
    if (!this.canUndo) return false;
    this.beforeRestore?.(this.entries[this.index]);
    restore(this.entries[this.index], 'before');
    this.entries[this.index].undoneBy = this.author();
    this.index -= 1;
    this._changed();
    return true;
  }

  redo() {
    if (!this.canRedo) return false;
    this.index += 1;
    this.beforeRestore?.(this.entries[this.index]);
    restore(this.entries[this.index], 'after');
    this._changed();
    return true;
  }

  /** Перейти к состоянию после шага i (-1 — исходное). */
  goto(i) {
    const target = Math.max(-1, Math.min(this.entries.length - 1, i));
    while (this.index > target) { this.beforeRestore?.(this.entries[this.index]); restore(this.entries[this.index], 'before'); this.entries[this.index].undoneBy = this.author(); this.index -= 1; }
    while (this.index < target) { this.index += 1; this.beforeRestore?.(this.entries[this.index]); restore(this.entries[this.index], 'after'); }
    this._changed();
  }

  get canUndo() { return this.index >= 0; }
  get canRedo() { return this.index < this.entries.length - 1; }

  clear() { this.entries.length = 0; this.index = -1; this._changed(); }

  /**
   * Выбросить записи, которые больше не к чему применять — например, правки
   * удалённого слоя. Указатель съезжает вместе с ними, чтобы история не
   * обещала шагов, которых уже нет.
   */
  prune(keep) {
    const kept = [];
    let index = -1;
    this.entries.forEach((e, i) => {
      if (!keep(e)) return;
      kept.push(e);
      if (i <= this.index) index = kept.length - 1;
    });
    this.entries = kept;
    this.index = index;
    this._changed();
  }

  _changed() { if (this.onChange) this.onChange(this); }
}

/**
 * Вернуть прямоугольник в состояние «до» или «после» правки.
 * Правка трогает несколько буферов сразу (цвет, шероховатость, металл),
 * поэтому запись хранит их списком.
 */
function restore(entry, which) {
  // Шаг на несколько объектов сразу (аппликация поверх составной модели).
  if (entry.group) { entry.group.forEach((e) => restore(e, which)); return; }
  const { target, rect } = entry;
  const S = target.size;
  const w = rect.x1 - rect.x0 + 1;

  for (const part of entry.parts) {
    const data = part[which];
    for (let y = rect.y0, row = 0; y <= rect.y1; y++, row++) {
      const off = (y * S + rect.x0) * part.stride;
      part.buf.set(data.subarray(row * w * part.stride, (row + 1) * w * part.stride), off);
    }
  }
  target.compositeRect(rect);
}

/**
 * Вырезать прямоугольник из буфера канала — для записи в журнал отмены.
 * @param {Uint8ClampedArray|Uint8Array} src
 * @param {number} size — сторона текстуры
 * @param {number} stride — 4 для цвета, 1 для одноканальных
 */
/**
 * Растечь покраску слоя в незанятые тексели.
 *
 * Острова развёртки занимают около половины атласа, остальное — пустота.
 * Она мешает дважды. На экране: мазок у края острова заходит на неё, и
 * вокруг кисти появляется серый прямоугольник промежутка. На модели хуже:
 * видеокарта берёт тексели с запасом (фильтрация, мип-уровни), подмешивает
 * пустоту — и вдоль каждого шва ползёт серая кайма.
 *
 * Лечится тем же, чем лечат любой атлас: пустые тексели получают цвет
 * ближайшего закрашенного. Идём волной от краёв покраски наружу — так
 * каждый тексель достаётся ближайшему соседу, а весь атлас проходится за
 * один раз, а не за сотню расширений подряд.
 *
 * Вместе с цветом переносятся и карты поверхности: иначе в промежутках
 * осталась бы чужая шероховатость.
 *
 * @param {Layer} layer
 * @param {number} size сторона текстуры
 * @returns {number} сколько текселей заполнено
 */
export function bleedLayer(layer, size) {
  const N = size * size;
  const { rgba, rough, metal, opac } = layer;

  // Очередь: сперва всё закрашенное, дальше волна растекается от него.
  const очередь = new Int32Array(N);
  const откуда = new Int32Array(N).fill(-1);
  let хвост = 0;
  for (let p = 0; p < N; p++) if (rgba[p * 4 + 3] > 0) очередь[хвост++] = p;

  if (!хвост || хвост === N) return 0;   // красить нечем или нечего

  let голова = 0, заполнено = 0;
  while (голова < хвост) {
    const p = очередь[голова++];
    const x = p % size, y = (p / size) | 0;

    for (let e = 0; e < 4; e++) {
      const nx = x + (e === 0 ? -1 : e === 1 ? 1 : 0);
      const ny = y + (e === 2 ? -1 : e === 3 ? 1 : 0);
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;

      const n = ny * size + nx;
      if (rgba[n * 4 + 3] > 0 || откуда[n] >= 0) continue;   // занято или уже в очереди

      // 🔴 Запоминаем не соседа, а сам остров: сосед по волне ещё пуст, и
      // цепочка «сосед соседа» протащила бы прозрачность через весь атлас.
      откуда[n] = rgba[p * 4 + 3] > 0 ? p : откуда[p];
      очередь[хвост++] = n;
    }
  }

  // Переносим значения по готовым ссылкам: во время обхода этого делать
  // нельзя — свежезаполненный тексель стал бы источником для следующего,
  // и цвет уползал бы от острова полосами.
  for (let i = 0; i < хвост; i++) {
    const p = очередь[i];
    const src = откуда[p];
    if (src < 0) continue;
    const a = p * 4, b = src * 4;
    rgba[a] = rgba[b]; rgba[a + 1] = rgba[b + 1]; rgba[a + 2] = rgba[b + 2];
    rgba[a + 3] = rgba[b + 3];
    rough[p] = rough[src]; metal[p] = metal[src]; opac[p] = opac[src];
    заполнено += 1;
  }
  return заполнено;
}

export function cutRect(src, size, stride, rect) {
  const w = rect.x1 - rect.x0 + 1;
  const h = rect.y1 - rect.y0 + 1;
  const out = stride === 4 ? new Uint8ClampedArray(w * h * 4) : new Uint8Array(w * h);

  for (let y = rect.y0, row = 0; y <= rect.y1; y++, row++) {
    const off = (y * size + rect.x0) * stride;
    out.set(src.subarray(off, off + w * stride), row * w * stride);
  }
  return out;
}

/**
 * Перенести слой со старой развёртки на новую.
 *
 * Развёртку перестраивают, когда в файле она с наложением, — а человек к
 * этому времени мог уже покрасить, и у модели могла быть своя карта. Терять
 * это нельзя. Треугольники у обеих развёрток одни и те же и в том же порядке
 * (меняются только UV), поэтому каждый тексель новой карты знает своё место
 * на старой: та же точка треугольника, те же барицентрические координаты.
 *
 * Тексели в полутора пикселях за краем треугольника тоже заполняются — по
 * ближайшей точке на нём, как полоса PAD у мазка: иначе видеокарта подмешает
 * в шов пустоту. Внутренний тексель всегда сильнее чужой полосы.
 *
 * Читается со старой карты билинейно, цвет — с учётом альфы: прозрачный
 * сосед иначе затемнял бы край покраски.
 *
 * @param {Layer} layer
 * @param {number} size сторона текстуры
 * @param {{uv:Float32Array, idx:ArrayLike<number>, triCount:number}} from кэш старой развёртки
 * @param {{uv:Float32Array, idx:ArrayLike<number>, triCount:number}} to кэш новой
 */
export function remapLayer(layer, size, from, to) {
  const S = size, N = S * S;
  const PAD = 1.5;
  const srcRgba = layer.rgba, srcRough = layer.rough, srcMetal = layer.metal;
  const srcOpac = layer.opac, srcMask = layer.mask;

  const rgba = new Uint8ClampedArray(N * 4);
  const rough = new Uint8Array(N);
  const metal = new Uint8Array(N);
  const opac = new Uint8Array(N).fill(255);
  const mask = srcMask ? new Uint8Array(N).fill(255) : null;
  const занято = new Float32Array(N).fill(Infinity);   // насколько далеко от своего треугольника

  const nx = [0, 0, 0], ny = [0, 0, 0], ox = [0, 0, 0], oy = [0, 0, 0], h = [0, 0, 0];
  const count = Math.min(from.triCount, to.triCount);

  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const a = to.idx[t * 3 + k], b = from.idx[t * 3 + k];
      nx[k] = to.uv[a * 2] * S;   ny[k] = (1 - to.uv[a * 2 + 1]) * S;
      ox[k] = from.uv[b * 2] * S; oy[k] = (1 - from.uv[b * 2 + 1]) * S;
    }
    const den = (ny[1] - ny[2]) * (nx[0] - nx[2]) + (nx[2] - nx[1]) * (ny[0] - ny[2]);
    if (Math.abs(den) < 1e-9) continue;
    const inv = 1 / den;
    // Высота из каждой вершины: расстояние до противолежащей стороны —
    // это минус барицентрическая координата, умноженная на высоту.
    for (let k = 0; k < 3; k++) {
      const i = (k + 1) % 3, j = (k + 2) % 3;
      h[k] = Math.abs(den) / Math.max(1e-9, Math.hypot(nx[j] - nx[i], ny[j] - ny[i]));
    }

    const x0 = Math.max(0, Math.floor(Math.min(nx[0], nx[1], nx[2]) - PAD));
    const x1 = Math.min(S - 1, Math.ceil(Math.max(nx[0], nx[1], nx[2]) + PAD));
    const y0 = Math.max(0, Math.floor(Math.min(ny[0], ny[1], ny[2]) - PAD));
    const y1 = Math.min(S - 1, Math.ceil(Math.max(ny[0], ny[1], ny[2]) + PAD));

    for (let y = y0; y <= y1; y++) {
      const py = y + 0.5;
      for (let x = x0; x <= x1; x++) {
        const px = x + 0.5;
        let l0 = ((ny[1] - ny[2]) * (px - nx[2]) + (nx[2] - nx[1]) * (py - ny[2])) * inv;
        let l1 = ((ny[2] - ny[0]) * (px - nx[2]) + (nx[0] - nx[2]) * (py - ny[2])) * inv;
        let l2 = 1 - l0 - l1;
        const d = Math.max(0, -l0 * h[0], -l1 * h[1], -l2 * h[2]);
        const p = y * S + x;
        if (d > PAD || d >= занято[p]) continue;
        занято[p] = d;

        // Снаружи — ближайшая точка на треугольнике.
        if (d > 0) {
          l0 = Math.max(0, l0); l1 = Math.max(0, l1); l2 = Math.max(0, l2);
          const s = l0 + l1 + l2; l0 /= s; l1 /= s; l2 /= s;
        }
        const fx = l0 * ox[0] + l1 * ox[1] + l2 * ox[2] - 0.5;
        const fy = l0 * oy[0] + l1 * oy[1] + l2 * oy[2] - 0.5;
        const cx = Math.floor(fx), cy = Math.floor(fy);
        const ax = fx - cx, ay = fy - cy;

        let A = 0, R = 0, G = 0, B = 0, Ro = 0, Me = 0, Op = 0, Ma = 0, Wa = 0;
        for (let c = 0; c < 4; c++) {
          const sx = Math.min(S - 1, Math.max(0, cx + (c & 1)));
          const sy = Math.min(S - 1, Math.max(0, cy + (c >> 1)));
          const w = ((c & 1) ? ax : 1 - ax) * ((c >> 1) ? ay : 1 - ay);
          const q = sy * S + sx, o = q * 4;
          const wa = w * srcRgba[o + 3];
          A += wa; Wa += wa;
          R += wa * srcRgba[o]; G += wa * srcRgba[o + 1]; B += wa * srcRgba[o + 2];
          Ro += wa * srcRough[q]; Me += wa * srcMetal[q];
          Op += w * srcOpac[q];
          if (srcMask) Ma += w * srcMask[q];
        }
        const o = p * 4;
        if (Wa > 0) {
          rgba[o] = R / Wa; rgba[o + 1] = G / Wa; rgba[o + 2] = B / Wa;
          rough[p] = Ro / Wa; metal[p] = Me / Wa;
        }
        rgba[o + 3] = A;
        opac[p] = Op;
        if (mask) mask[p] = Ma;
      }
    }
  }

  layer.rgba = rgba; layer.rough = rough; layer.metal = metal; layer.opac = opac;
  layer.mask = mask;
}
