/**
 * Команды ИИ вокруг файла: открыть, сохранить, выгрузить, слои, зоны, референсы.
 *
 * Покраска — в `mcp.js`, здесь остальной путь модели: из файла в проект, из
 * проекта в игру. Правила, на которых всё держится:
 *
 *   - работа человека не пропадает. Открыть другое или закрыть при
 *     несохранённых правках нельзя; выбросить можно только свои;
 *   - пути проверяет оболочка (`electron/mcp-files.cjs`). Сюда приходит номер
 *     билета, по нему читаются и пишутся ровно файлы этой команды;
 *   - отказ — текстом: что не так и что делать дальше.
 */

import * as THREE from 'three';
import { countTris, subtractTris, zoneNameProblem } from './zones.js';
import { decodeImage } from './references.js';
import { описаниеЛица } from './mcp-look.js';

const ПУТЬ = { type: 'string', description: 'Absolute path inside the allowed folders (see get_state).' };
const SAVE_FIRST = { type: 'boolean', description: 'Save the current project to its own file first, then continue. Refused if it has never been saved.' };
const DISCARD = { type: 'boolean', description: 'Throw away unsaved changes. Works only when all of them were made by Claude in this session; the owner\'s work is never thrown away.' };
const OVERWRITE = { type: 'boolean', description: 'Allow replacing files that already exist. Default false: the call is refused.' };
const схема = (properties, required = []) => ({ type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false });

/** @param {object} target схема отбора граней — та же, что у `fill` */
export const projectTools = (target) => [
  {
    name: 'get_state',
    description: 'What is going on in 3DPainter right now: program version, open project and its file, unsaved changes and whose they are, layers, the current selection, light and view effect, skeleton and clips, material zones, face, references, whether the program is busy, and the folders you may read and write. Read-only and always available. Call it first and before anything that opens, saves or closes: the owner works in the same window.',
    inputSchema: schemaПусто(),
  },
  {
    name: 'new_project',
    description: 'Start a new project from a model file (.glb, .gltf, .obj, .fbx, .dae, .3mf, .stl, .ply, .amf, .wrl). The model comes in as it is: meters, floor, skeleton, clips, UV, material names. Refused while there are unsaved changes. Answers when the model is fully loaded.',
    inputSchema: схема({ model: { ...ПУТЬ, description: 'Absolute path of the model file.' }, name: { type: 'string', maxLength: 80, description: 'Project name; by default the file name.' }, save_first: SAVE_FIRST, discard_unsaved: DISCARD }, ['model']),
  },
  {
    name: 'open_project',
    description: 'Open a .3dpaint project with all its layers, zones, face and references. Refused while there are unsaved changes.',
    inputSchema: схема({ path: { ...ПУТЬ, description: 'Absolute path of the .3dpaint file.' }, save_first: SAVE_FIRST, discard_unsaved: DISCARD }, ['path']),
  },
  {
    name: 'close_project',
    description: 'Close the project; the window stays open and empty. Refused while there are unsaved changes.',
    inputSchema: схема({ save_first: SAVE_FIRST, discard_unsaved: DISCARD }),
  },
  {
    name: 'update_model',
    description: 'Replace the model inside the open project with a newer file of the same model (a skeleton or clips were added) and keep all paint. Geometry and UV must match the project: then layers, face and zones stay, and skeleton, weights and clips come from the new file. If they do not match, nothing changes and the report says what differs. The undo history is cleared.',
    inputSchema: схема({ model: { ...ПУТЬ, description: 'Absolute path of the new model file.' } }, ['model']),
  },
  {
    name: 'export_for_game',
    description: 'The same as the "For game" button: <name>.glb with the painted color and roughness maps, skeleton, all clips, the "Face" material and zones as materials; with a face also <name>_face.json and its atlases. Scale, position, bones, weights and clips stay as in the source file. The project itself is not saved by this.',
    inputSchema: схема({ folder: { ...ПУТЬ, description: 'Absolute path of the folder; created if missing.' }, name: { type: 'string', maxLength: 80, description: 'Base file name without extension; by default the project name.' }, overwrite: OVERWRITE }, ['folder']),
  },
  {
    name: 'export_texture',
    description: 'Save one map as PNG: color, or roughness / metalness as a grayscale image (black 0, white 1).',
    inputSchema: схема({ path: { ...ПУТЬ, description: 'Absolute path ending in .png.' }, map: { type: 'string', enum: ['color', 'roughness', 'metalness'], description: 'Default color.' }, size: { type: 'integer', minimum: 16, maximum: 4096, description: 'Side in pixels; by default as painted.' }, mesh: { type: ['integer', 'string'], description: 'Mesh index or name; required when the model has several meshes.' }, overwrite: OVERWRITE }, ['path']),
  },
  {
    name: 'set_active_layer',
    description: 'Choose the layer that fill and fill_at paint into by default.',
    inputSchema: схема({ layer: { type: 'integer', minimum: 0, description: 'Layer index from get_state.' } }, ['layer']),
  },
  {
    name: 'rename_layer',
    description: 'Rename a layer you created. Layers of the owner cannot be renamed.',
    inputSchema: схема({ layer: { type: 'integer', minimum: 0 }, name: { type: 'string', maxLength: 60 } }, ['layer', 'name']),
  },
  {
    name: 'set_layer_visibility',
    description: 'Show or hide any layer.',
    inputSchema: схема({ layer: { type: 'integer', minimum: 0 }, visible: { type: 'boolean' } }, ['layer', 'visible']),
  },
  {
    name: 'delete_layer',
    description: 'Delete a layer you created. Layers of the owner, and your layers the owner has painted on, cannot be deleted. Its undo steps go with it.',
    inputSchema: схема({ layer: { type: 'integer', minimum: 0 } }, ['layer']),
  },
  {
    name: 'add_reference',
    description: 'Attach reference images (PNG, JPEG, WebP) to the project. They are shown beside the model for the owner and saved inside the project.',
    inputSchema: схема({ paths: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 12, description: 'Absolute paths of images.' } }, ['paths']),
  },
  {
    name: 'pick_color',
    description: 'Exact color of a reference image at a pixel, averaged over a small circle, as #RRGGBB. Also returns a close-up with the measured circle marked — check that it is on the right spot. Use it instead of guessing colors by eye.',
    inputSchema: схема({
      image: { type: ['string', 'integer'], description: 'Absolute path of an image, or the index or name of an attached reference.' },
      x: { type: 'number' }, y: { type: 'number' },
      radius: { type: 'number', minimum: 0, maximum: 200, description: 'In pixels of the image file. Default 2; 0 is one pixel.' },
      width: { type: 'integer', minimum: 1, description: 'If you saw the image scaled: the width x and y refer to.' },
      height: { type: 'integer', minimum: 1, description: 'The same for the height.' },
    }, ['image', 'x', 'y']),
  },
  {
    name: 'list_zones',
    description: 'Material zones: named sets of triangles that leave as separate materials in the exported GLB, so the game can find a part by name.',
    inputSchema: schemaПусто(),
  },
  {
    name: 'set_zone',
    description: 'Create a material zone, or replace the triangles of your own zone with the same name. The target is the same as in fill and must lie on one mesh. Triangles of the face and of the owner\'s zones are left out. A zone does not change paint.',
    inputSchema: схема({ name: { type: 'string', maxLength: 60, description: 'Latin letters, digits and _: it becomes the material name.' }, target }, ['name', 'target']),
  },
  {
    name: 'remove_zone',
    description: 'Remove a zone you created. Zones of the owner cannot be removed.',
    inputSchema: схема({ name: { type: 'string' } }, ['name']),
  },
  {
    name: 'get_face',
    description: 'The face with expressions, read-only: mesh, triangles, which expressions are drawn for the eyes, the mouth and the whole face, and whose they are. With render:true also one picture of all drawn expressions on the model.',
    inputSchema: схема({ render: { type: 'boolean', description: 'Also return a sheet of all drawn expressions.' } }),
  },
];
function schemaПусто() { return схема({}); }

/** Команды, которые заменяют или закрывают открытую работу. */
export const REPLACES = new Set(['new_project', 'open_project', 'close_project', 'update_model']);
/** Долгие команды с файлами: пока идёт одна, остальные получают «Busy». */
export const FILE_TOOLS = new Set([...REPLACES, 'save_project', 'export_for_game', 'export_texture', 'add_reference']);

const ПРИЧИНЫ_ИМЕНИ = {
  'zones.nameEmpty': 'is empty', 'zones.nameBad': 'may contain only Latin letters, digits and _',
  'zones.nameFace': 'is reserved for the face', 'zones.nameTaken': 'is already used by a zone or a material of the model',
};

/** Ошибка из оболочки приходит с приставкой Electron — ИИ она ни к чему. */
const безПриставки = (e) => new Error(String(e?.message || e).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, ''));
const хост = () => {
  const h = window.painterHost?.mcp;
  if (!h?.read) throw new Error('Files are available only in the 3DPainter app.');
  return h;
};

/**
 * @param {object} api что даёт программа (main.js)
 * @param {{requireModel, meshesFor, select, islands}} kit общее с покраской (mcp.js)
 */
export function createProjectTools(api, { requireModel, meshesFor, select, islands }) {
  const { viewport } = api;

  /* ── Файлы команды ── */

  const прочесть = async (ctx, k = 0) => {
    try { return await хост().read(ctx.ticket, k); } catch (e) { throw безПриставки(e); }
  };
  const записать = (ctx, что) => async (bytes) => {
    try { return await хост().writeFile(ctx.ticket, что, bytes); } catch (e) { throw безПриставки(e); }
  };
  const байты = async (blob) => new Uint8Array(await blob.arrayBuffer());

  /* ── Состояние ── */

  const ктоПравил = () => {
    const { owner, ai } = api.unsaved();
    return [...(owner ? ['owner'] : []), ...(ai ? ['claude'] : [])];
  };

  function скелет(корень) {
    const кости = new Set();
    корень.traverse((o) => { if (o.isSkinnedMesh) o.skeleton.bones.forEach((b) => кости.add(b)); });
    return { bones: кости.size, clips: (корень.animations || []).map((c) => ({ name: c.name, seconds: Math.round(c.duration * 1000) / 1000 })) };
  }

  const r3 = (v) => Math.round(v * 1000) / 1000;
  function рамка(корень) {
    const b = new THREE.Box3().setFromObject(корень);
    return { min: b.min.toArray().map(r3), max: b.max.toArray().map(r3), height: r3(b.max.y - b.min.y) };
  }

  function проект() {
    if (!viewport.model) return null;
    const ф = api.files();
    return {
      name: api.projectName(),
      file: ф.project,
      ...(ф.project ? {} : { note: ф.demo ? 'The demo model; never saved.' : ф.opened ? 'Opened from a project whose file path is unknown; save_project needs a path.' : 'Never saved to a file.' }),
      sourceModel: ф.source,
    };
  }

  function состояние(ctx) {
    const занято = api.busy({ замена: true });
    const база = {
      program: { name: '3DPainter', version: api.version },
      busy: ctx.running || занято || null,
      allowedFolders: ctx.folders || [],
      project: проект(),
      unsaved: { any: ктоПравил().length > 0, by: ктоПравил() },
    };
    if (!viewport.model) return { ...база, note: 'The window is empty. Use new_project or open_project.' };
    return {
      ...база,
      model: {
        meshes: viewport.paintables.map(({ mesh, cache }, index) => ({ index, name: mesh.name, triangles: cache.triCount })),
        bounds: рамка(viewport.stand),
      },
      layers: api.layersInfo(),
      activeLayer: api.activeLayer(),
      selection: api.selection(),
      ...скелет(viewport.model),
      zones: зоны(),
      face: лицо(),
      look: api.look(),
      references: api.references.list().map(({ by, ...р }) => ({ ...р, by: by === 'ai' ? 'claude' : 'owner' })),
      ...(api.levelmaker.active() ? { levelmakerJob: { model: api.levelmaker.model(), sentBack: !api.levelmaker.pending() } } : {}),
    };
  }

  const зоны = () => api.zones().map((z) => ({
    name: z.name, mesh: z.mesh.name, triangles: countTris(z.tris), by: z.by === 'ai' ? 'claude' : 'owner',
  }));

  function лицо() {
    return описаниеЛица(api.face());
  }

  /* ── Чужая работа не пропадает ── */

  /** Можно ли заменить открытую работу. Возвращает проверку на миг самой замены. */
  async function освободить(args, ctx) {
    if (api.levelmaker.pending()) {
      throw new Error(`A LevelMaker job is open ("${api.levelmaker.model()}") and has not been sent back yet; replacing the model would cancel it. Nothing was changed. Ask the owner to press "Save and return" first.`);
    }
    const кто = ктоПравил();
    if (кто.length) {
      const чьё = кто.map((x) => (x === 'owner' ? 'the owner' : 'Claude')).join(' and ');
      const что = `"${api.projectName()}" (${api.files().project || 'never saved to a file'}) has unsaved changes made by ${чьё}. Nothing was changed.`;
      if (args.save_first) {
        if (!ctx.save?.path) throw new Error(`${что} Cannot save first: ${ctx.save?.error || 'no project file.'}`);
        await api.saveProject(записать(ctx, 'project'));
      } else if (args.discard_unsaved) {
        if (кто.includes('owner')) throw new Error(`${что} discard_unsaved never throws away the owner's work. Pass save_first:true, call save_project, or ask the owner.`);
      } else {
        throw new Error(`${что} Pass save_first:true to save it to its own file, or call save_project {path} first.`
          + (кто.includes('owner') ? '' : ' Or pass discard_unsaved:true: all these changes are yours.'));
      }
    }
    // Между проверкой и заменой проходит чтение файла: правка, пришедшая за
    // это время, тоже чья-то работа.
    const было = api.revision();
    return () => {
      if (api.revision() !== было) throw new Error('The project was changed while the file was loading. Nothing was replaced. Check get_state and try again.');
    };
  }

  function сводка(ctx) {
    const { overlapping = [], unwrapped = [], noUV = [] } = api.report() || {};
    return {
      ...состояние(ctx),
      summary: {
        meshes: viewport.paintables.length,
        triangles: viewport.paintables.reduce((n, p) => n + p.cache.triCount, 0),
        uvIslands: viewport.paintables.reduce((n, p) => n + islands(p.mesh, p.cache), 0),
        ...скелет(viewport.model),
      },
      ...(unwrapped.length ? { uvBuilt: unwrapped.map((x) => x.name) } : {}),
      ...(noUV.length ? { notPaintable: noUV } : {}),
      ...(overlapping.length ? { warning: `UV islands overlap on ${overlapping.map((x) => x.name).join(', ')}: paint will show up in several places at once. Ask the owner to press "Rebuild UV".` } : {}),
    };
  }

  /** Картинка команды: файл по билету или уже приложенный референс — по номеру или имени. */
  async function картинка(image, ctx) {
    if (ctx.reads) return прочесть(ctx);
    const все = api.references.list();
    const i = typeof image === 'number' ? image : все.findIndex((r) => r.name.toLowerCase() === String(image).toLowerCase());
    const есть = api.references.get(i);
    if (!есть) throw new Error(`No reference ${JSON.stringify(image)}. Attached: ${все.map((r) => `${r.index} "${r.name}"`).join(', ') || 'none'}. Or pass an absolute path.`);
    return есть;
  }

  /* ── Команды ── */

  const handlers = {
    get_state: (_a, ctx) => состояние(ctx),

    async new_project(args, ctx) {
      // Сперва сохранить, потом читать: открыть могут тот же самый файл.
      const проверить = await освободить(args, ctx);
      const файл = await прочесть(ctx);
      const имя = args.name ? String(args.name).trim().slice(0, 80) : '';
      await api.openFile(файл, { проверить, имя });
      api.say('mcp.did.new', api.projectName());
      return сводка(ctx);
    },

    async open_project(args, ctx) {
      // Сперва сохранить, потом читать: открыть могут тот же самый файл.
      const проверить = await освободить(args, ctx);
      const файл = await прочесть(ctx);
      await api.openFile(файл, { проверить });
      api.say('mcp.did.open', api.projectName());
      return сводка(ctx);
    },

    async close_project(args, ctx) {
      if (!viewport.model) return { closed: false, note: 'Nothing is open.' };
      const проверить = await освободить(args, ctx);
      проверить();
      const имя = api.projectName();
      api.closeProject();
      api.say('mcp.did.close', имя);
      return { closed: true, name: имя };
    },

    async save_project(args, ctx) {
      requireModel();
      const итог = await api.saveProject(записать(ctx, 'file'));
      api.say('mcp.did.save', итог.name);
      return { saved: итог.path, bytes: итог.bytes, unsaved: { any: ктоПравил().length > 0, by: ктоПравил() } };
    },

    async update_model(_args, ctx) {
      requireModel();
      if (api.levelmaker.active()) throw new Error('The open model belongs to a LevelMaker job; it cannot be replaced here.');
      const файл = await прочесть(ctx);
      const { report } = await api.updateModel(файл);
      if (report) {
        throw new Error(`The new model does not match the project; nothing was changed. ${JSON.stringify(report)} `
          + 'Paint can only be kept on the same geometry and UV. Export the model again without changing the mesh, or start a new_project.');
      }
      api.say('mcp.did.update');
      return { updated: true, undoHistory: 'cleared', ...сводка(ctx) };
    },

    async export_for_game({ name }, ctx) {
      requireModel();
      const основа = api.safeName(name ? String(name).trim().replace(/\.glb$/i, '') : api.projectName());
      const файлы = await api.gameFiles(основа);
      let итог;
      const набор = await Promise.all(файлы.map(async (f) => ({ name: f.name, bytes: await байты(f.blob) })));
      try { итог = await хост().writeFolder(ctx.ticket, набор); } catch (e) { throw безПриставки(e); }
      api.saved(итог);
      api.say('mcp.did.export', `${основа}.glb`);
      return { folder: итог.path, files: итог.files, ...(await чтоВФайле(набор[0].bytes)) };
    },

    async export_texture({ map = 'color', size, mesh }, ctx) {
      requireModel();
      if (!['color', 'roughness', 'metalness'].includes(map)) throw new Error('map must be color, roughness or metalness.');
      const меши = meshesFor(mesh);
      if (меши.length > 1) throw new Error(`The model has several meshes, each with its own map. Pass mesh: ${меши.map((m) => `${m.index} "${m.mesh.name}"`).join(', ')}.`);
      const холст = картаХолстом(api.targets.get(меши[0].mesh), map, size);
      const blob = await new Promise((r) => { холст.toBlob(r, 'image/png'); });
      const итог = await записать(ctx, 'file')(await байты(blob));
      api.saved(итог);
      api.say('mcp.did.texture', итог.name);
      return { saved: итог.path, bytes: итог.bytes, map, size: холст.width, mesh: меши[0].mesh.name };
    },

    set_active_layer({ layer }) {
      const L = слой(layer);
      if (!L.inActiveMap) throw new Error(`Layer ${layer} belongs to another map ("${L.map}") that is not shown; painting there would be invisible.`);
      if (L.face) throw new Error(`Layer ${layer} is a face layer: choose the expression with edit_expression {part:"${L.face}", name}, it makes the layer active.`);
      api.setActiveLayer(layer);
      api.say('mcp.did.layerActive', L.name);
      return слои();
    },

    rename_layer({ layer, name }) {
      const L = свойСлой(layer, 'rename');
      const имя = String(name || '').trim().slice(0, 60);
      if (!имя) throw new Error('name is empty.');
      api.renameLayer(layer, имя);
      api.say('mcp.did.layerRename', L.name, имя);
      return слои();
    },

    set_layer_visibility({ layer, visible }) {
      const L = слой(layer);
      if (typeof visible !== 'boolean') throw new Error('visible must be true or false.');
      if (L.visible !== visible) api.showLayer(layer, visible);
      api.say(visible ? 'mcp.did.layerShow' : 'mcp.did.layerHide', L.name);
      return слои();
    },

    delete_layer({ layer }) {
      const L = свойСлой(layer, 'delete');
      if (api.layersInfo().filter((x) => !x.face && x.map === L.map).length <= 1) throw new Error('This is the only layer of the map and cannot be deleted. Add another one with new_layer first.');
      api.removeLayer(layer);
      api.say('mcp.did.layerDelete', L.name);
      return слои();
    },

    async add_reference(_args, ctx) {
      requireModel();
      const файлы = [];
      for (let k = 0; k < ctx.reads; k++) файлы.push(await прочесть(ctx, k));
      const итог = await api.addReferences(файлы);
      api.say('mcp.did.refs', файлы.map((f) => f.name).join(', '));
      return { ...итог, references: api.references.list().map(({ index, name, width, height }) => ({ index, name, width, height })) };
    },

    async pick_color({ image, x, y, radius = 2, width, height }, ctx) {
      const источник = await картинка(image, ctx);
      const итог = await цветТочки(источник, { x, y, radius, width, height });
      api.say('mcp.did.color', итог.color);
      return итог;
    },

    list_zones() { requireModel(); return { zones: зоны() }; },

    set_zone({ name, target }) {
      requireModel();
      const имя = String(name || '').trim();
      const своя = api.zones().find((z) => z.name.toLowerCase() === имя.toLowerCase());
      if (своя && своя.by !== 'ai') throw new Error(`Zone "${своя.name}" belongs to the owner and cannot be changed. Choose another name.`);
      const беда = zoneNameProblem(имя, api.takenNames(своя));
      if (беда) throw new Error(`Zone name "${имя}" ${ПРИЧИНЫ_ИМЕНИ[беда]}.`);
      if (!target || !Object.keys(target).length) throw new Error('target is required: the same criteria as in fill.');
      const hits = select(target);
      if (!hits.length) throw new Error('The target matched no triangles. Check the ids with describe_model.');
      if (hits.length > 1) throw new Error(`A zone lies on one mesh, but the target matched ${hits.map((h) => `"${h.mesh.name}"`).join(', ')}. Add mesh to the target.`);
      const [{ mesh, set }] = hits;
      const tris = new Uint8Array(mesh.userData.paintCache.triCount);
      for (const i of set) tris[i] = 1;
      const f = api.face();
      const изЛица = f?.mesh === mesh ? subtractTris(tris, f.tris) : 0;
      let изЧужих = 0;
      for (const z of api.zones()) if (z.by !== 'ai' && z.mesh === mesh) изЧужих += subtractTris(tris, z.tris);
      const n = countTris(tris);
      if (!n) throw new Error('Every triangle of the target belongs to the face or to the owner\'s zones; no zone was made.');
      const исчезли = api.setZone(имя, mesh, tris, своя);
      api.say('mcp.did.zoneSet', имя);
      return { zone: имя, mesh: mesh.name, triangles: n,
        ...(изЛица ? { leftToFace: изЛица } : {}), ...(изЧужих ? { leftToOwnerZones: изЧужих } : {}),
        ...(исчезли.length ? { emptiedAndRemoved: исчезли } : {}), zones: зоны() };
    },

    remove_zone({ name }) {
      requireModel();
      const z = api.zones().find((x) => x.name.toLowerCase() === String(name || '').trim().toLowerCase());
      if (!z) throw new Error(`No zone "${name}". Zones: ${api.zones().map((x) => x.name).join(', ') || 'none'}.`);
      if (z.by !== 'ai') throw new Error(`Zone "${z.name}" belongs to the owner and cannot be removed.`);
      api.removeZone(z);
      api.say('mcp.did.zoneRemove', z.name);
      return { removed: z.name, zones: зоны() };
    },
  };

  /* ── Слои ── */

  const слои = () => ({ activeLayer: api.activeLayer(), layers: api.layersInfo() });
  function слой(i) {
    requireModel();
    const L = api.layersInfo()[i];
    if (!Number.isInteger(i) || !L) throw new Error(`No layer ${i}. Layers: ${api.layersInfo().map((l) => `${l.index} "${l.name}"`).join(', ')}.`);
    return L;
  }
  function свойСлой(i, что) {
    const L = слой(i);
    if (L.by !== 'claude') throw new Error(`Layer ${i} "${L.name}" belongs to the owner: you may not ${что} it. You can hide it with set_layer_visibility.`);
    if (L.touchedByOwner) throw new Error(`The owner has worked on layer ${i} "${L.name}", so you may not ${что} it any more. You can hide it with set_layer_visibility.`);
    return L;
  }

  /* ── Карты и цвет ── */

  /** Карта меша холстом: цвет как есть, шероховатость и металл — серым. */
  function картаХолстом(target, map, size) {
    const S = target.size;
    let c = target.canvas;
    if (map !== 'color') {
      const k = map === 'roughness' ? 1 : 2;       // упаковка glTF: G — шероховатость, B — металл
      const img = new ImageData(S, S);
      for (let p = 0; p < S * S; p++) {
        img.data[p * 4] = img.data[p * 4 + 1] = img.data[p * 4 + 2] = target.orm[p * 4 + k];
        img.data[p * 4 + 3] = 255;
      }
      c = document.createElement('canvas');
      c.width = c.height = S;
      c.getContext('2d').putImageData(img, 0, 0);
    }
    const нужно = Math.min(4096, Math.max(16, size | 0 || S));
    if (нужно === S) return c;
    const out = document.createElement('canvas');
    out.width = out.height = нужно;
    const g = out.getContext('2d');
    g.imageSmoothingQuality = 'high';
    g.drawImage(c, 0, 0, нужно, нужно);
    return out;
  }

  async function цветТочки({ name, bytes }, { x, y, radius, width, height }) {
    const b = await decodeImage(name, bytes);
    const W = b.width, H = b.height;
    const px = Math.floor(x * (width ? W / width : 1)), py = Math.floor(y * (height ? H / height : 1));
    if (!(px >= 0 && py >= 0 && px < W && py < H)) throw new Error(`Point ${x}, ${y} is outside the image: ${name} is ${W}x${H} pixels${width || height ? ` (scaled to ${width || W}x${height || H})` : ''}.`);
    const r = Math.min(200, Math.max(0, +radius || 0));
    const c = document.createElement('canvas');
    // Крупный план: кружок замера с запасом вокруг — видно, на что он попал.
    const поле = Math.max(12, Math.ceil(r * 3));
    const x0 = Math.max(0, px - поле), y0 = Math.max(0, py - поле);
    const w = Math.min(W, px + поле + 1) - x0, h = Math.min(H, py + поле + 1) - y0;
    c.width = w; c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(b, -x0, -y0);
    b.close();
    const d = g.getImageData(0, 0, w, h).data;
    const сумма = [0, 0, 0], lo = [255, 255, 255], hi = [0, 0, 0];
    let вес = 0, n = 0;
    for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
      if (Math.hypot(i + x0 - px, j + y0 - py) > r + 0.001) continue;
      const p = (j * w + i) * 4, a = d[p + 3];
      if (!a) continue;
      n++; вес += a;
      for (let k = 0; k < 3; k++) { сумма[k] += d[p + k] * a; lo[k] = Math.min(lo[k], d[p + k]); hi[k] = Math.max(hi[k], d[p + k]); }
    }
    if (!вес) throw new Error(`The image is fully transparent at ${px}, ${py}.`);
    const hex = '#' + сумма.map((s) => Math.round(s / вес).toString(16).padStart(2, '0')).join('').toUpperCase();
    const разброс = Math.max(...hi.map((v, k) => v - lo[k]));
    const M = Math.max(1, Math.floor(256 / Math.max(w, h)));
    const вид = document.createElement('canvas');
    вид.width = w * M; вид.height = h * M;
    const v = вид.getContext('2d');
    v.imageSmoothingEnabled = false;
    v.drawImage(c, 0, 0, w * M, h * M);
    for (const [цвет, толщина] of [['#000', 3], ['#fff', 1]]) {
      v.strokeStyle = цвет; v.lineWidth = толщина;
      v.beginPath(); v.arc((px - x0 + 0.5) * M, (py - y0 + 0.5) * M, (r + 0.5) * M + 1, 0, Math.PI * 2); v.stroke();
    }
    return { image: вид.toDataURL('image/png').split(',')[1], mimeType: 'image/png',
      color: hex, name, x: px, y: py, imageWidth: W, imageHeight: H, pixels: n, spread: разброс,
      ...(разброс > 60 ? { warning: 'The circle covers different colors (an edge or a pattern). Check the close-up; use a smaller radius or another point.' } : {}) };
  }

  /** Что на самом деле лежит в выгруженном GLB: читаем сам файл, а не свои намерения. */
  async function чтоВФайле(bytes) {
    const корень = await api.parseModel(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), 'model.glb');
    const материалы = new Map();
    корень.traverse((o) => { if (o.isMesh) for (const m of [o.material].flat()) материалы.set(m.name, m); });
    const список = [...материалы.values()].map((m) => ({
      name: m.name,
      maps: [...(m.map ? ['color'] : []), ...(m.roughnessMap ? ['roughness'] : []), ...(m.metalnessMap ? ['metalness'] : [])],
    }));
    const out = { materials: список, ...скелет(корень), bounds: рамка(корень) };
    if (список.some((m) => !m.maps.includes('roughness'))) {
      out.note = 'No roughness map: nothing was painted with a roughness or metalness different from plain matte (0.9 / 0), so a constant value is enough.';
    }
    корень.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); for (const m of [o.material].flat()) { m.map?.dispose(); m.roughnessMap?.dispose(); m.dispose(); } } });
    return out;
  }

  return { команды: handlers, картинка };
}
