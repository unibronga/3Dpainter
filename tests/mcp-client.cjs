/**
 * Клиент MCP для проверок: своя папка данных с ключом и запросы, какими их
 * шлёт Claude Code. Программу поднимает `live.cjs`.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

module.exports = function клиент() {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), '3dpainter-mcp-')));
  const можно = path.join(tmp, 'Разрешено');
  fs.mkdirSync(можно); fs.mkdirSync(path.join(tmp, 'user'));
  const порт = 5900 + Math.floor(Math.random() * 90);
  const КЛЮЧ = '-test-only-key-'.padEnd(40, '0');   // короче 32 знаков программа заменит своим
  fs.writeFileSync(path.join(tmp, 'user', 'mcp.json'), JSON.stringify({ enabled: true, port: порт, token: КЛЮЧ, folders: [можно] }));

  let номер = 0;
  async function rpc(method, params) {
    const r = await fetch(`http://127.0.0.1:${порт}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${КЛЮЧ}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++номер, method, params }),
    });
    const d = JSON.parse(await r.text());
    if (d.error) throw new Error(JSON.stringify(d.error));
    return d.result;
  }

  /** Команда: ответ разобран; отказ — { отказ: текст }. */
  async function tool(name, args = {}) {
    const r = await rpc('tools/call', { name, arguments: args });
    const текст = r.content.find((c) => c.type === 'text')?.text || '';
    if (r.isError) return { отказ: текст };
    return { ...JSON.parse(текст), картинка: r.content.find((c) => c.type === 'image')?.data };
  }

  async function готов() {
    for (let i = 0; i < 80; i++) { try { await rpc('ping'); return; } catch { await new Promise((r) => setTimeout(r, 100)); } }
    throw new Error('сервер MCP не поднялся');
  }

  const провалы = [];
  function check(условие, что) {
    console.log(`${условие ? '  ok ' : '  FAIL'} ${что}`);
    if (!условие) провалы.push(что);
  }

  return { tmp, можно, rpc, tool, готов, check, провалы };
};
