/**
 * MCP-сервер: ИИ (Claude и другие клиенты MCP) красит открытую модель.
 *
 * Только транспорт. Сами инструменты живут на странице (`src/mcp.js`), а
 * здесь — приём запросов и вызов `window.__mcp` через executeJavaScript:
 * страница остаётся без Node, как и была.
 *
 * Протокол — MCP поверх HTTP («Streamable HTTP») в самом простом виде: без
 * сессий и без потока событий. POST с JSON-RPC — ответ JSON. Этого хватает:
 * инструменты отвечают разом, уведомлений сервер не шлёт.
 *
 * 🔴 Безопасность. Локальный порт — дверь для любой программы на машине:
 *   - слушаем только 127.0.0.1, в сеть сервер не виден;
 *   - по умолчанию выключен — включает человек галкой в «Настройках»;
 *   - без ключа (Authorization: Bearer …) не отвечаем ничего;
 *   - запрос с заголовком Origin отклоняем: так приходят страницы из
 *     браузера, а клиенту MCP он не нужен. Это закрывает подмену DNS и
 *     попытки чужого сайта постучаться на localhost.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { McpFiles, Refusal, defaultFolders } = require('./mcp-files.cjs');

const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_PORT = 5290;
/** Больше тела запроса не читаем: инструментам хватает килобайт. */
const MAX_BODY = 1 << 20;
/**
 * Дольше этого ответа не ждём: молчание хуже отказа. Сама работа при этом не
 * прерывается — страница доделает её, а `get_state` скажет, чем она занята.
 */
const TIMEOUT = 180000;

const INSTRUCTIONS =
  '3DPainter is a tool for hand-painting low-poly 3D models. Work like a careful artist: ' +
  'small details matter as much as big areas, and every view of the reference counts.\n' +
  '0. INVENTORY FIRST. Before painting, study the reference view by view (front, side, back) ' +
  'and write a numbered list of every visible element with its color and the views where it ' +
  'shows — big parts and small ones alike: hair, skin, eye whites, iris, pupils, highlights, ' +
  'brows, mouth; collar, sleeves, cuffs, shirt and its hem (a hem showing below a jacket at ' +
  'the sides and back too), holes and tears, pendants; belt, belt loops, buckle; trousers, ' +
  'their holes; wristbands; boots, straps, soles. Keep this list and work through it.\n' +
  '1. Learn the model: describe_model lists its separate geometry pieces (a boot, a wristband, ' +
  'a belt loop, an eye, the rim and center of a gem). Name each piece by its bounds and by ' +
  'close-ups: render_view {focus:{piece:id}}. Map every inventory item to pieces or regions.\n' +
  '2. Paint on your own layer (new_layer). Paint whole pieces with fill {target:{pieces:[...]}}.\n' +
  '3. A piece that carries several colors (a torso with a jacket and a shirt, a face with eye ' +
  'whites and brows, a boot with a sole) is split by its regions — describe_model {piece:id} — ' +
  'or by fill_at points on a close-up. Never split a piece with a height band (above/below): ' +
  'it cuts across faces and leaves saw-teeth, and catches the edges and inner sides of nearby ' +
  'surfaces. Before painting a split, check it with fill {dry_run:true, preview:<view>, ' +
  'focus:{...}} from at least two sides, including from below or behind: the selection comes ' +
  'back tinted magenta.\n' +
  '4. Never conclude that a detail "has no geometry" or "cannot be painted" until you have ' +
  'looked for it on a close-up from the view where the reference shows it and tried fill_at ' +
  'with dry_run there; if something covers it, use isolate:{pieces:[...]} (only those pieces ' +
  'are drawn). Earlier runs wrongly gave up on jeans holes and on a shirt hem that were there.\n' +
  '5. Review: compare render_view {view:"turnaround", flat:true} (front, side, back side by ' +
  'side) with the reference sheet as a whole, then close-ups (focus, flat:true) of the face, ' +
  'hands, belt area, hems and feet from front, back and sides. Fix with undo, not by painting ' +
  'over.\n' +
  '6. INVENTORY PASS. Go through your list item by item; for each, make a close-up from the ' +
  'view where the reference shows it and confirm the color. Mark each item done or not done ' +
  'with the reason, and fix what is not done.\n' +
  '7. Finally call find_patches: fix only leftovers (paintedBy "broad" or "none"); keep ' +
  'patches with paintedBy "detail". In your final reply include the inventory with its marks.\n' +
  '\n' +
  'HAND TOOLS. Fills follow the triangles; for everything finer than a triangle there are the same ' +
  'tools the owner has: paint_stroke (brush), erase, draw_shape, draw_text, place_image (decal), ' +
  'select_area (lasso), pick_material (eyedropper).\n' +
  '- Points are pixels of a render_view image: look first, then pass the same view, width, height, ' +
  'focus and isolate. For small details use a focus close-up; for flat work use space:"uv" with ' +
  'render_uv. Pass render:true to get the result back at once.\n' +
  '- Base colors first with fill, then details on top: a brow, stitching, dirt, an emblem. Keep a ' +
  'stroke on its part with within:{pieces:[...]}; brush size is in meters.\n' +
  '- A selection limits every tool, the owner\'s brush too: clear yours when done.\n' +
  '- undo takes back any of your steps, not only fills.\n' +
  '\n' +
  'MATERIALS. Not everything is flat color: metal, wood, stone, glass, fabric, rust and others are ' +
  'in the library. Call list_materials once and look at the samples, then pass material with a color ' +
  'to fill, fill_at, paint_stroke or draw_shape: a buckle is metal, a boot sole is not. Your own ' +
  'picture works as paint too: texture:{image, repeat}. Metal and gloss show only in render_view ' +
  'with light: check them without flat.\n' +
  '- set_layer gives a layer opacity and a blend mode: shadows and dirt on a multiply layer, ' +
  'highlights on a screen layer, over the base colors.\n' +
  '- set_light and set_effect change the owner\'s view, not the paint. Put them back when done, ' +
  'unless the owner asked for that look.\n' +
  '\n' +
  'FACE. For a game character: set_face names the triangles of the face, edit_expression {part, name} ' +
  'opens an expression (neutral, joy, blink...), then draw it with the hand tools from the returned ' +
  'view and focus. Start from neutral eyes and mouth; make the others with copy_from and repaint what ' +
  'differs. get_face {render:true} shows them all. Go back with set_active_layer.\n' +
  '\n' +
  'FILES AND PROJECTS. The whole path of a model: get_state, then new_project {model} or ' +
  'open_project {path}, paint, save_project {path}, export_for_game {folder}, close_project.\n' +
  '- The owner works in the same window and may step in at any moment: call get_state before ' +
  'opening, saving or closing, and after any pause.\n' +
  '- The owner\'s unsaved work is never lost. new_project, open_project and close_project are ' +
  'refused while there are unsaved changes and say whose they are. save_first:true saves the ' +
  'project to its own file and goes on; discard_unsaved:true works only when every unsaved ' +
  'change is yours. If the owner\'s project was never saved, ask the owner; do not work around it.\n' +
  '- Paths are absolute and inside the allowed folders (get_state lists them). Existing files are ' +
  'replaced only with overwrite:true: use it for files you made, otherwise ask.\n' +
  '- add_reference puts the reference images beside the model; pick_color reads exact colors ' +
  'from them, which beats guessing by eye.\n' +
  '- Your layers and zones are marked as yours. Those of the owner you may look at, and hide or ' +
  'show layers, but not rename, change or delete.\n' +
  '- When the model file gets a skeleton or new clips, update_model keeps the paint.\n' +
  '- "Busy: ..." means nothing was done: wait, check get_state, then repeat the call.';

class McpServer {
  /**
   * @param {object} o
   * @param {string} o.file где хранить настройки (включён, порт, ключ)
   * @param {() => Electron.WebContents|null} o.page страница инструмента
   * @param {string} o.version версия программы
   * @param {Function} o.companions соседи .obj (main.cjs, companionsOf)
   * @param {Function} o.written запомнить записанное место: итог для плашки и ⌘S
   */
  constructor({ file, page, version, companions, written, timeout = TIMEOUT }) {
    this.file = file;
    this.page = page;
    this.version = version;
    this.timeout = timeout;
    this.files = new McpFiles({ folders: () => this.folders(), companions, written });
    this.server = null;
    this.error = null;
    this.cfg = this._load();
  }

  _load() {
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { /* первый запуск */ }
    if (typeof cfg.token !== 'string' || cfg.token.length < 32) cfg.token = crypto.randomBytes(24).toString('hex');
    if (!Number.isInteger(cfg.port)) cfg.port = DEFAULT_PORT;
    cfg.enabled = cfg.enabled === true;
    return cfg;
  }

  _save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      // Ключ — секрет: файл читает только владелец.
      fs.writeFileSync(this.file, JSON.stringify(this.cfg, null, 1), { mode: 0o600 });
    } catch (e) {
      console.error('[paint-tool] mcp: не сохранил настройки:', e.message);
    }
  }

  /** Что показать в «Настройках». */
  state() {
    return {
      enabled: this.cfg.enabled,
      running: !!this.server,
      port: this.cfg.port,
      url: `http://127.0.0.1:${this.cfg.port}/mcp`,
      token: this.cfg.token,
      error: this.error,
      folders: this.folders(),
    };
  }

  /** Папки, где ИИ читает и пишет файлы. Меняет их только человек в «Настройках». */
  folders() { return Array.isArray(this.cfg.folders) ? this.cfg.folders : defaultFolders(); }

  addFolder(p) {
    if (!this.folders().includes(p)) { this.cfg.folders = [...this.folders(), p]; this._save(); }
    return this.state();
  }

  removeFolder(p) {
    this.cfg.folders = this.folders().filter((x) => x !== p);
    this._save();
    return this.state();
  }

  async setEnabled(on) {
    this.cfg.enabled = !!on;
    this._save();
    if (on) await this.start(); else await this.stop();
    return this.state();
  }

  async newKey() {
    this.cfg.token = crypto.randomBytes(24).toString('hex');
    this._save();
    return this.state();
  }

  start() {
    if (this.server) return Promise.resolve();
    this.error = null;
    return new Promise((resolve) => {
      const srv = http.createServer((req, res) => this._handle(req, res));
      srv.on('error', (e) => {
        this.error = e.code === 'EADDRINUSE' ? `port ${this.cfg.port} is busy` : e.message;
        console.error('[paint-tool] mcp:', this.error);
        this.server = null;
        resolve();
      });
      srv.listen(this.cfg.port, '127.0.0.1', () => {
        this.server = srv;
        console.log(`[paint-tool] mcp: слушаю http://127.0.0.1:${this.cfg.port}/mcp`);
        resolve();
      });
    });
  }

  stop() {
    if (!this.server) return Promise.resolve();
    const srv = this.server;
    this.server = null;
    return new Promise((resolve) => srv.close(() => resolve()));
  }

  /* ── HTTP ────────────────────────────────────────────────────── */

  _authorized(req) {
    const h = req.headers.authorization || '';
    const m = /^Bearer\s+(.+)$/i.exec(h);
    if (!m) return false;
    const a = Buffer.from(m[1].trim());
    const b = Buffer.from(this.cfg.token);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  _handle(req, res) {
    const send = (code, body, headers = {}) => {
      res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };

    if (req.headers.origin) return send(403, { error: 'Browser requests are not accepted.' });
    const url = (req.url || '').split('?')[0];
    if (url !== '/mcp') return send(404, { error: 'Not found. The endpoint is /mcp.' });
    if (!this._authorized(req)) return send(401, { error: 'Missing or wrong key.' }, { 'WWW-Authenticate': 'Bearer' });
    // Потока событий нет: сервер ничего не шлёт сам.
    if (req.method === 'GET' || req.method === 'DELETE') return send(405, undefined, { Allow: 'POST' });
    if (req.method !== 'POST') return send(405, undefined, { Allow: 'POST' });

    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { send(413, { error: 'Request too large.' }); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      let msg;
      try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
        return send(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
      const batch = Array.isArray(msg) ? msg : [msg];
      const out = [];
      for (const m of batch) {
        const r = await this._rpc(m);
        if (r) out.push(r);
      }
      // Одни уведомления — ответа нет, только «принято».
      if (!out.length) return send(202);
      send(200, Array.isArray(msg) ? out : out[0]);
    });
  }

  /* ── JSON-RPC ────────────────────────────────────────────────── */

  async _rpc(m) {
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') {
      return { jsonrpc: '2.0', id: m?.id ?? null, error: { code: -32600, message: 'Invalid request' } };
    }
    const isNote = m.id === undefined || m.id === null;
    const ok = (result) => (isNote ? null : { jsonrpc: '2.0', id: m.id, result });
    const fail = (code, message) => (isNote ? null : { jsonrpc: '2.0', id: m.id, error: { code, message } });

    try {
      switch (m.method) {
        case 'initialize': {
          const asked = m.params?.protocolVersion;
          return ok({
            protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: '3dpainter', title: '3DPainter', version: this.version },
            instructions: INSTRUCTIONS,
          });
        }
        case 'ping':
          return ok({});
        case 'tools/list':
          return ok({ tools: await this._page('list') });
        case 'tools/call': {
          const name = m.params?.name;
          const args = m.params?.arguments || {};
          if (typeof name !== 'string') return fail(-32602, 'Tool name is required.');
          return ok(await this._tool(name, args));
        }
        default:
          if (m.method.startsWith('notifications/')) return null;
          return fail(-32601, `Method not found: ${m.method}`);
      }
    } catch (e) {
      return fail(-32603, e.message);
    }
  }

  /** Позвать страницу. Аргументы — только через JSON: в текст скрипта не попадает ничего сырого. */
  async _page(fn, ...args) {
    const wc = this.page();
    if (!wc || wc.isDestroyed()) throw new Error('3DPainter window is closed.');
    if (!['list', 'call', 'projectPath'].includes(fn)) throw new Error(`Unknown page function ${fn}.`);
    const js = `(window.__mcp ? window.__mcp.${fn}(...${JSON.stringify(args)})`
      + ` : Promise.reject(new Error('3DPainter is still starting.')))`;
    return wc.executeJavaScript(js);
  }

  /**
   * Команда целиком: билет на файлы, вызов страницы, предел ожидания.
   * Отказ — тоже ответ (isError): ИИ должен прочитать, что делать дальше.
   */
  async _tool(name, args) {
    const отказ = (text) => ({ content: [{ type: 'text', text }], isError: true });
    let билет = null;
    try {
      билет = await this.files.ticket(name, args, () => this._page('projectPath'));
    } catch (e) {
      if (e instanceof Refusal) return отказ(e.message);
      throw e;
    }
    const работа = this._page('call', name, args, { ticket: билет?.id ?? null, reads: билет?.reads ?? 0, save: билет?.save ?? null, folders: this.folders() });
    // Билет живёт, пока работает страница, а не пока ждёт ИИ.
    const погасить = () => { if (билет) this.files.done(билет.id); };
    работа.then(погасить, погасить);
    let часы;
    const предел = new Promise((r) => {
      часы = setTimeout(() => r(отказ(`No answer to ${name} in ${Math.round(this.timeout / 1000)} seconds. It may still be running, or a dialog in the 3DPainter window waits for the owner. `
        + 'Do not repeat the call: check get_state first — "busy" says what is going on.')), this.timeout);
    });
    try { return await Promise.race([работа, предел]); } finally { clearTimeout(часы); }
  }
}

module.exports = { McpServer };
