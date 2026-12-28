// Runs Python in the background, so that the page never waits.  This file holds nothing secret: the calculation comes
// from the locked file after the password was accepted.
import { loadPyodide } from './python/pyodide.mjs';

const FILES = '/data', DB = 'softening-melting-lab ' + new URL('.', location.href).pathname;
const KEEPS = /^\/api\/(init|settings|save|saved|forget|blind|lock|measured|report|pdf)$/;                 // calls that read or change saved data
let py = null, call = null, memory = false, broken = false, queue = Promise.resolve();

// ---- the saved data: small files in the storage of this browser
const done = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
let base = null;
async function db() {
  if (base) return base;
  const r = indexedDB.open(DB, 1); r.onupgradeneeded = () => r.result.createObjectStore('files');
  const d = await done(r); d.onclose = d.onversionchange = () => { d.close(); base = null; }; return base = d;
}
async function pull() {
  const s = (await db()).transaction('files').objectStore('files'), [names, data] = await Promise.all([done(s.getAllKeys()), done(s.getAll())]);
  for (const n of list()) py.FS.unlink(`${FILES}/${n}`);
  names.forEach((n, i) => py.FS.writeFile(`${FILES}/${n}`, data[i])); return new Map(names.map((n, i) => [n, data[i]]));
}
const list = () => py.FS.readdir(FILES).filter(n => n != '.' && n != '..');
const same = (a, b) => a && a.length == b.length && a.every((x, i) => x == b[i]);
async function push(old) {
  const now = new Map(list().map(n => [n, py.FS.readFile(`${FILES}/${n}`)])), put = [...now].filter(([n, x]) => !same(old.get(n), x)), gone = [...old.keys()].filter(n => !now.has(n));
  if (!put.length && !gone.length) return;
  const t = (await db()).transaction('files', 'readwrite', { durability: 'strict' }), s = t.objectStore('files');
  put.forEach(([n, x]) => s.put(x, n)); gone.forEach(n => s.delete(n));
  await new Promise((ok, no) => { t.oncomplete = ok; t.onabort = t.onerror = () => no(t.error); });
}

// ---- one call of the page
const text = (status, error) => ({ status, type: 'application/json', name: '', body: new TextEncoder().encode(JSON.stringify({ error })) });
function run({ method, path, body }) {
  const r = call(method, path, body ?? new Uint8Array()), [status, type, name, b] = [0, 1, 2, 3].map(i => r.get(i));
  const out = { status, type, name, body: b.toJs() }; b.destroy(); r.destroy(); return out;
}
async function answer(m) {
  if (!KEEPS.test(m.path)) return run(m);
  // two windows of the same browser take turns, and each one reads the newest data first
  return navigator.locks.request(DB, async () => {
    let old = null;
    if (!memory) try { old = await pull(); } catch (e) { console.warn(e); if (m.path != '/api/init') return text(500, 'The saved data of this browser cannot be read at the moment. Load the page again.'); memory = true; }
    const out = run(m);
    if (memory && m.path == '/api/init' && out.status == 200) {
      const j = JSON.parse(new TextDecoder().decode(out.body)); j.notes = [...(j.notes || []), 'This browser does not allow the page to save. You can use everything, but what you save is lost when you close the page.'];
      out.body = new TextEncoder().encode(JSON.stringify(j));
    }
    if (!memory) try { await push(old); } catch (e) { console.warn(e); return text(500, 'This was not saved. The storage of this browser is full or not allowed.'); }
    return out;
  });
}

// ---- start: Python first (it can load while the password is typed), then the files from the locked file
const begin = (async () => {
  const at = new URL('python/', location.href).href, big = await fetch(at + 'pyodide.asm.wasm');      // without this file loadPyodide would wait for ever
  if (!big.ok || !WebAssembly.validate(await big.arrayBuffer())) throw new Error('pyodide.asm.wasm is missing or damaged');
  const p = await loadPyodide({ indexURL: at });
  postMessage({ step: 1 }); await p.loadPackage(['numpy', 'pandas', 'openpyxl'], { messageCallback() { }, errorCallback: e => console.warn(e) });
  postMessage({ step: 2 }); await p.runPythonAsync('import numpy, pandas, openpyxl, http.server'); postMessage({ step: 3 }); return p;
})();
begin.catch(e => postMessage({ failed: String(e?.message || e) }));
addEventListener('unhandledrejection', e => { if (!py) postMessage({ failed: String(e.reason?.message || e.reason) }); });

onmessage = ({ data: m }) => {
  queue = queue.then(async () => {
    try {
      if (m.files) {
        py = await begin;
        for (const [n, x] of Object.entries(m.files)) { const f = '/lab/' + n; py.FS.mkdirTree(f.slice(0, f.lastIndexOf('/'))); py.FS.writeFile(f, x); }
        await py.runPythonAsync("import sys; sys.path.insert(0, '/lab'); import warnings; warnings.filterwarnings('ignore'); import lab_bridge"); call = py.globals.get('lab_bridge').call; postMessage({ ready: true });
      } else if (broken) postMessage({ id: m.id, stopped: true });
      else { const r = await answer(m); postMessage({ id: m.id, ...r }, [r.body.buffer]); }
    } catch (e) {                                                                    // Python itself has crashed (server.py answers all other errors)
      broken = true; console.error(e); postMessage(m.files ? { failed: String(e?.message || e) } : { id: m.id, stopped: true }); }
  });
};
