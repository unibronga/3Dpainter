/**
 * Референсы — картинки-образцы рядом с моделью.
 *
 * Плавающая карточка в углу вьюпорта: видно, с чем сверяется ИИ (он их и
 * прикладывает, `add_reference`), и человеку не надо держать второе окно.
 * В проекте лежат байт в байт, как приложены: пипетка ИИ (`pick_color`)
 * меряет цвет по исходнику, а не по пережатой копии.
 *
 * Карточка стоит рядом с #viewport, а не внутри: перехват указателя у
 * вьюпорта в фазе погружения, и щелчок по карточке заодно ставил бы мазок.
 */

import { t, onLangChange } from './i18n.js';

export const MAX_REFERENCES = 12;
const ТИПЫ = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

const эл = (тег, класс) => {
  const у = document.createElement(тег);
  if (класс) у.className = класс;
  return у;
};
const равны = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** Картинка из байтов — без пересчёта цвета: числа как в файле. */
export async function decodeImage(name, bytes) {
  const тип = ТИПЫ[(name.split('.').pop() || '').toLowerCase()] || 'image/png';
  try {
    return await createImageBitmap(new Blob([bytes], { type: тип }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  } catch { throw new Error(`${name} is not a readable image.`); }
}

/**
 * @param {object} о
 * @param {HTMLElement} о.host куда поставить карточку
 * @param {() => void} о.onChange человек убрал картинку — работа изменилась
 */
export function createReferences({ host, onChange }) {
  let список = [];             // [{ name, bytes, width, height, by, url }]
  let выбран = 0;
  let свёрнута = false, крупно = false;

  const карточка = эл('div', 'refs');
  карточка.hidden = true;
  const шапка = эл('div', 'refs-head');
  const свернуть = эл('button', 'refs-toggle');
  const убрать = эл('button', 'refs-x');
  убрать.textContent = '×';
  шапка.append(свернуть, убрать);
  const картинка = эл('img', 'refs-img');
  const лента = эл('div', 'refs-strip');
  карточка.append(шапка, картинка, лента);
  host.appendChild(карточка);

  свернуть.addEventListener('click', () => { свёрнута = !свёрнута; нарисовать(); });
  картинка.addEventListener('click', () => { крупно = !крупно; нарисовать(); });
  убрать.addEventListener('click', () => {
    const р = список[выбран];
    if (!р || !confirm(t('refs.confirmRemove', р.name))) return;
    URL.revokeObjectURL(р.url);
    список.splice(выбран, 1);
    onChange();
    нарисовать();
  });
  onLangChange(нарисовать);

  function нарисовать() {
    карточка.hidden = !список.length;
    if (!список.length) return;
    выбран = Math.min(выбран, список.length - 1);
    const р = список[выбран];
    карточка.classList.toggle('closed', свёрнута);
    карточка.classList.toggle('big', крупно);
    свернуть.textContent = `${свёрнута ? '▸' : '▾'} ${t('refs.title')} · ${список.length}`;
    свернуть.title = t(свёрнута ? 'refs.show' : 'refs.hide');
    убрать.title = t('refs.remove');
    картинка.src = р.url;
    картинка.alt = р.name;
    картинка.title = `${р.name} — ${t(крупно ? 'refs.smaller' : 'refs.bigger')}`;
    лента.textContent = '';
    лента.hidden = список.length < 2;
    список.forEach((x, i) => {
      const м = эл('button', 'refs-thumb' + (i === выбран ? ' on' : ''));
      м.style.backgroundImage = `url(${x.url})`;
      м.title = x.name;
      м.addEventListener('click', () => { выбран = i; нарисовать(); });
      лента.appendChild(м);
    });
  }

  const запись = (name, bytes, width, height, by) => ({
    name, bytes, width, height, by,
    url: URL.createObjectURL(new Blob([bytes], { type: ТИПЫ[(name.split('.').pop() || '').toLowerCase()] || 'image/png' })),
  });

  return {
    /** Что приложено: номер, имя, размер, кто приложил. */
    list: () => список.map(({ name, width, height, by }, i) => ({ index: i, name, width, height, by })),
    get: (i) => список[i] || null,

    /**
     * Приложить картинки. Сначала читаются все, потом добавляется первая:
     * одна битая — и не приложено ничего. Та же картинка второй раз не ложится.
     * @returns {Promise<{added: string[], already: string[]}>}
     */
    async add(файлы, by) {
      const новые = [], уже = [];
      for (const { name, bytes } of файлы) {
        if ([...список, ...новые].some((р) => равны(р.bytes, bytes))) { уже.push(name); continue; }
        const b = await decodeImage(name, bytes);
        новые.push({ name, bytes, width: b.width, height: b.height });
        b.close();
      }
      if (список.length + новые.length > MAX_REFERENCES) {
        throw new Error(`Too many references: ${список.length} attached, ${новые.length} more, the limit is ${MAX_REFERENCES}. Nothing was added.`);
      }
      for (const н of новые) список.push(запись(н.name, н.bytes, н.width, н.height, by));
      if (новые.length) { выбран = список.length - новые.length; свёрнута = false; }
      нарисовать();
      return { added: новые.map((н) => н.name), already: уже };
    },

    clear() {
      список.forEach((р) => URL.revokeObjectURL(р.url));
      список = [];
      выбран = 0;
      нарисовать();
    },

    /** В проект: описание в meta, картинки — файлами `refs/<n>`. */
    toProject: (files) => список.map((р, i) => {
      files[`refs/${i}`] = р.bytes;
      return { name: р.name, width: р.width, height: р.height, by: р.by || undefined, file: `refs/${i}` };
    }),

    fromProject(описание, file) {
      this.clear();
      for (const м of Array.isArray(описание) ? описание : []) {
        const байты = file(м.file);
        if (байты) список.push(запись(String(м.name), new Uint8Array(байты), м.width, м.height, м.by || null));
      }
      нарисовать();
    },
  };
}
