/**
 * Файлы для ИИ: разрешённые папки и билеты на чтение и запись.
 *
 * Команды MCP называют пути сами, поэтому путь проверяется здесь, в оболочке,
 * до того как о нём узнает страница: только абсолютный, только внутри папок,
 * которые разрешил человек. Странице уходит номер билета — по нему она читает
 * и пишет ровно то, что назвала эта команда, и ничего больше. Команда
 * закончилась — билет погашен.
 *
 * 🔴 Папка сверяется по настоящему пути (`realpath`): ссылка внутри
 * разрешённой папки, ведущая наружу, наружу и не пустит. У файла, которого
 * ещё нет, настоящим берётся ближайший существующий предок.
 */

const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { writeAtomic } = require('./levelmaker.cjs');

const MODEL_EXT = ['.glb', '.gltf', '.obj', '.fbx', '.dae', '.3mf', '.wrl', '.vrml', '.stl', '.ply', '.amf'];
const IMAGE_EXT = ['.png', '.jpg', '.jpeg', '.webp'];
const EXPORT_EXT = new Set(['.glb', '.png', '.json']);
const MAX_MODEL = 1024 * 1024 * 1024;
const MAX_IMAGE = 32 * 1024 * 1024;

/** Отказ, который ИИ прочитает и по которому поймёт, что делать дальше. */
class Refusal extends Error {}

/** Папки по умолчанию: своя рабочая и, если она есть на машине, папка игры. */
function defaultFolders(home = os.homedir()) {
  const игра = path.join(home, 'AI_Projects', 'X_Project');
  return [path.join(home, '3DPainter'), ...(fs.existsSync(игра) ? [игра] : [])];
}

/** Настоящий путь: ссылки раскрыты у той части, что уже существует. */
function realPath(p) {
  let есть = path.resolve(p);
  const хвост = [];
  for (;;) {
    try { return path.join(fs.realpathSync.native(есть), ...хвост); } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw new Refusal(`Cannot access ${p}: ${e.message}`);
      const выше = path.dirname(есть);
      if (выше === есть) return path.resolve(p);
      хвост.unshift(path.basename(есть));
      есть = выше;
    }
  }
}

function isInside(p, корень) {
  const rel = path.relative(корень, p);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };

class McpFiles {
  /**
   * @param {object} o
   * @param {() => string[]} o.folders разрешённые папки сейчас
   * @param {(p: string) => Promise<{name: string, data: Uint8Array}[]>} o.companions соседи .obj
   * @param {(p: string, kind: string) => object} o.written запомнить записанное: итог для плашки и ⌘S
   */
  constructor({ folders, companions, written }) {
    this.folders = folders;
    this.companions = companions;
    this.written = written;
    this.tickets = new Map();
    this.last = 0;
  }

  /** Путь из команды → проверенный путь. Нельзя — Refusal со списком папок. */
  allowed(p, что = 'path') {
    if (typeof p !== 'string' || !p.trim()) throw new Refusal(`${что} is required: an absolute path.`);
    if (p.includes('\0') || !path.isAbsolute(p)) throw new Refusal(`${что} must be an absolute path, got ${JSON.stringify(p)}.`);
    const настоящий = realPath(p);
    if (!this.folders().some((f) => isInside(настоящий, realPath(f)))) {
      throw new Refusal(`Not allowed: ${p} is outside the allowed folders. Allowed folders: ${this.folders().join('; ') || '(none)'}. `
        + 'Only the owner can add a folder: 3DPainter > Settings > AI (MCP) > folders.');
    }
    return path.resolve(p);
  }

  _readable(p, что, окончания) {
    const файл = this.allowed(p, что);
    if (!окончания.includes(path.extname(файл).toLowerCase())) {
      throw new Refusal(`${что}: unsupported file ${path.basename(файл)}. Supported: ${окончания.join(', ')}.`);
    }
    let st;
    try { st = fs.statSync(файл); } catch { throw new Refusal(`File does not exist: ${файл}`); }
    if (!st.isFile()) throw new Refusal(`Not a file: ${файл}`);
    if (st.size > (окончания === IMAGE_EXT ? MAX_IMAGE : MAX_MODEL)) throw new Refusal(`File is too large (${st.size} bytes): ${файл}`);
    return файл;
  }

  _writable(p, что, окончание, overwrite) {
    const файл = this.allowed(p, что);
    if (path.extname(файл).toLowerCase() !== окончание) throw new Refusal(`${что} must end with ${окончание}.`);
    if (exists(файл)) {
      if (fs.statSync(файл, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal(`${файл} is a folder.`);
      if (!overwrite) throw new Refusal(`File already exists: ${файл}. Nothing was written. Pass overwrite:true to replace it, or choose another path.`);
    }
    return файл;
  }

  /**
   * Билет команды: что она вправе прочесть и записать.
   * @param {string} name команда
   * @param {object} args её параметры
   * @param {() => Promise<string|null>} projectPath файл открытого проекта (знает страница)
   * @returns {Promise<{id: number, save: {path?: string, error?: string}|null}|null>} null — файлы не нужны
   */
  async ticket(name, args, projectPath) {
    const т = { reads: [], file: null, folder: null, project: null, overwrite: args.overwrite === true };
    // Сохранить открытый проект в его же файл. Нельзя — не отказ сразу: решает
    // страница, ей видно, есть ли вообще что сохранять.
    const вСвойФайл = async () => {
      const p = await projectPath();
      if (!p) return { error: 'The project has no file of its own yet, so there is nowhere to save it. Call save_project {path} first.' };
      try { т.project = this._writable(p, 'project file', '.3dpaint', true); return { path: т.project }; } catch (e) { return { error: e.message }; }
    };
    let save = null;
    switch (name) {
      case 'new_project':
        т.reads.push(this._readable(args.model, 'model', MODEL_EXT));
        if (args.save_first) save = await вСвойФайл();
        break;
      case 'open_project':
        т.reads.push(this._readable(args.path, 'path', ['.3dpaint']));
        if (args.save_first) save = await вСвойФайл();
        break;
      case 'close_project':
        if (args.save_first) save = await вСвойФайл();
        break;
      case 'update_model':
        т.reads.push(this._readable(args.model, 'model', MODEL_EXT));
        break;
      case 'save_project':
        if (args.path === undefined || args.path === null) {
          save = await вСвойФайл();
          if (save.error) throw new Refusal(save.error);
          т.file = save.path;
        } else т.file = this._writable(args.path, 'path', '.3dpaint', т.overwrite);
        break;
      case 'export_texture':
        т.file = this._writable(args.path, 'path', '.png', т.overwrite);
        break;
      case 'export_for_game':
        т.folder = this.allowed(args.folder, 'folder');
        if (exists(т.folder) && !fs.statSync(т.folder, { throwIfNoEntry: false })?.isDirectory()) throw new Refusal(`Not a folder: ${т.folder}`);
        break;
      case 'add_reference':
        if (!Array.isArray(args.paths) || !args.paths.length) throw new Refusal('paths is required: a list of absolute image paths.');
        for (const p of args.paths) т.reads.push(this._readable(p, 'paths', IMAGE_EXT));
        break;
      case 'pick_color':
      case 'place_image':
        // Не путь — значит, номер или имя уже приложенного референса.
        if (typeof args.image === 'string' && path.isAbsolute(args.image)) т.reads.push(this._readable(args.image, 'image', IMAGE_EXT));
        break;
      case 'fill':
      case 'fill_at':
      case 'paint_stroke':
      case 'draw_shape':
        // Краска из своей картинки; без неё покраске файлы не нужны.
        if (typeof args.texture?.image !== 'string' || !path.isAbsolute(args.texture.image)) return null;
        т.reads.push(this._readable(args.texture.image, 'texture.image', IMAGE_EXT));
        break;
      default:
        return null;
    }
    const id = ++this.last;
    this.tickets.set(id, т);
    return { id, save, reads: т.reads.length };
  }

  done(id) { this.tickets.delete(id); }

  _by(id) {
    const т = this.tickets.get(id);
    if (!т) throw new Refusal('This file operation is already over.');
    return т;
  }

  /** Прочесть k-й файл билета. У .obj — вместе с соседями, .gltf — одним куском. */
  async read(id, k) {
    const файл = this._by(id).reads[k];
    if (!файл) throw new Refusal('No such file in this operation.');
    const ext = path.extname(файл).toLowerCase();
    const bytes = ext === '.gltf' ? await this._gltf(файл) : new Uint8Array(await fsp.readFile(файл));
    return { path: файл, name: path.basename(файл), bytes, companions: ext === '.obj' ? await this.companions(файл) : [] };
  }

  /**
   * .gltf хранит сетку и картинки соседними файлами, а страница видит только
   * сам файл. Вшиваем их в него строками data: — те, что лежат в разрешённых
   * папках.
   */
  async _gltf(файл) {
    const j = JSON.parse((await fsp.readFile(файл, 'utf8')).replace(/^\uFEFF/, ''));
    const ТИП = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' };
    for (const x of [...(j.buffers || []), ...(j.images || [])]) {
      if (typeof x.uri !== 'string' || /^data:/i.test(x.uri)) continue;
      if (/^[a-z][a-z0-9+.-]*:/i.test(x.uri)) throw new Refusal(`${path.basename(файл)} refers to ${x.uri}: only files next to the model are read.`);
      const сосед = this.allowed(path.resolve(path.dirname(файл), decodeURIComponent(x.uri)), 'model part');
      if (!exists(сосед)) throw new Refusal(`The model needs ${сосед}, but this file does not exist.`);
      x.uri = `data:${ТИП[path.extname(сосед).toLowerCase()] || 'application/octet-stream'};base64,${(await fsp.readFile(сосед)).toString('base64')}`;
    }
    return new Uint8Array(Buffer.from(JSON.stringify(j), 'utf8'));
  }

  /** Записать один файл билета: `project` — открытый проект в свой файл, `file` — названный в команде. */
  async writeFile(id, что, bytes) {
    const т = this._by(id);
    const куда = что === 'project' ? т.project : т.file;
    if (!куда) throw new Refusal('This operation may not write a file.');
    // Пока считали, файл мог появиться: проверяем ещё раз перед самой записью.
    if (что === 'file' && куда !== т.project && !т.overwrite && exists(куда)) {
      throw new Refusal(`File already exists: ${куда}. Nothing was written. Pass overwrite:true to replace it.`);
    }
    await writeAtomic(куда, bytes);
    return { ...this.written(куда, 'file'), path: куда, bytes: bytes.length };
  }

  /** Набор файлов в папку билета. Сначала проверяются все имена, потом пишется первый. */
  async writeFolder(id, files) {
    const т = this._by(id);
    if (!т.folder) throw new Refusal('This operation may not write to a folder.');
    const куда = files.map(({ name }) => {
      if (name !== path.basename(name) || /[\\/:*?"<>|]/.test(name) || name.startsWith('.') || !EXPORT_EXT.has(path.extname(name).toLowerCase())) {
        throw new Refusal(`Bad file name: ${name}`);
      }
      return this.allowed(path.join(т.folder, name), 'folder');
    });
    const заняты = куда.filter(exists);
    if (заняты.length && !т.overwrite) {
      throw new Refusal(`Already exists: ${заняты.join('; ')}. Nothing was written. Pass overwrite:true to replace, or choose another folder or name.`);
    }
    for (let i = 0; i < files.length; i++) await writeAtomic(куда[i], files[i].bytes);
    return { ...this.written(т.folder, 'folder'), path: т.folder, count: files.length,
      files: files.map((f, i) => ({ path: куда[i], bytes: f.bytes.length })) };
  }
}

module.exports = { McpFiles, Refusal, defaultFolders, isInside, realPath };
