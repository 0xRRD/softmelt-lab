// Opens the locked file.  The password never leaves the browser: it is turned into a key (PBKDF2, SHA-256), and only the
// right key can open app.bin (AES-256-GCM).  Without the password app.bin cannot be read, also not with this source code.
// The key is not stored: when the page is loaded again, the password is needed again.
'use strict';
(() => {
  const $ = q => document.querySelector(q), msg = (t, bad) => { const e = $('#msg'); if (e) { e.textContent = t; e.className = bad ? 'bad' : ''; } };
  const at = new URL('.', location.href), bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const busy = b => { ['#pw', '#open', '#eye'].forEach(q => $(q).disabled = b); $('#bar').hidden = !b; };
  if (!isSecureContext || !crypto?.subtle || !window.DecompressionStream || !window.WebAssembly || !navigator.locks || !location.protocol.startsWith('http')) {
    $('#open').disabled = true; msg(location.protocol == 'file:' ? 'This page works only through its web address, not as a file on the PC.' : 'This browser is too old, or the address does not start with https. Use a current Edge, Chrome, Firefox or Safari.', true); return;
  }

  // ---- Python in the background; it starts to load at once
  const worker = new Worker('worker.js', { type: 'module' }), wait = new Map(); let count = 0, step = 0, open = null, dead = '';
  const WAY = ['Loading Python', 'Loading the number packages', 'Starting the number packages', 'Starting the app'];
  const show = () => { if (open) { msg(WAY[step] + ' …'); $('#bar i').style.width = 12 + 22 * step + '%'; } };
  let good, bad; const ready = new Promise((a, b) => { good = a; bad = b; }); ready.catch(() => { });
  const stop = t => { console.error(t); t = 'The calculation could not be loaded. Check the internet connection and load the page again.'; dead = t; bad(new Error(t)); wait.forEach(([, no]) => no(new Error(t))); wait.clear(); };
  worker.onerror = e => { e.preventDefault(); stop(e.message || 'worker'); };
  worker.onmessage = ({ data: m }) => {
    if (m.step) { step = m.step; show(); } else if (m.ready) good(); else if (m.failed) stop(m.failed);
    else { const w = wait.get(m.id); wait.delete(m.id); if (w) m.stopped ? w[1](new Error('stopped')) : w[0](m); }
  };

  // ---- the pages of v3.1 ask /api/...; here the answer comes from Python in this browser
  const ask = (method, path, body) => new Promise((ok, no) => { if (dead) return no(new Error(dead)); const id = ++count; wait.set(id, [ok, no]); worker.postMessage({ id, method, path, body }, body ? [body.buffer] : []); });
  const real = window.fetch.bind(window);
  window.fetch = async (url, o = {}) => {
    const path = typeof url == 'string' ? url : url.url || String(url); if (!path.startsWith('/api/')) return real(url, o);
    const body = o.body == null ? null : new Uint8Array(await new Response(o.body).arrayBuffer()), m = await ask(o.method || 'GET', path, body);
    return new Response(o.method == 'HEAD' ? null : m.body, { status: m.status, headers: { 'Content-Type': m.type, 'Content-Disposition': m.name } });
  };
  document.addEventListener('click', async e => {                                    // files that the app makes
    const a = e.target.closest?.('a[href^="/api/"]'); if (!a) return; e.preventDefault();
    try {
      const r = await fetch(a.getAttribute('href')); if (!r.ok) throw new Error((await r.json()).error); const d = r.headers.get('Content-Disposition') || '';
      const n = /filename\*=UTF-8''([^;]+)/.exec(d), x = document.createElement('a'); x.href = URL.createObjectURL(await r.blob()); x.download = n ? decodeURIComponent(n[1]) : /filename="([^"]+)"/.exec(d)?.[1] || 'file';
      document.body.append(x); x.click(); x.remove(); setTimeout(() => URL.revokeObjectURL(x.href), 60000);
    } catch (x) { const s = $('#say'); if (s) { s.textContent = 'The file could not be made: ' + x.message; s.classList.add('on'); setTimeout(() => s.classList.remove('on'), 6000); } }
  }, true);

  // ---- open
  const get = async (n, use = r => r.arrayBuffer()) => {
    try { const r = await real(new URL(n, at), { cache: 'no-cache' }); if (r.ok) return await use(r); } catch { }
    throw new Error('A part of the page could not be loaded. Check the internet connection and load the page again.');
  };
  const lock = get('lock.json', r => r.json()), file = get('app.bin'); lock.catch(() => { }); file.catch(() => { });
  const plain = s => s.trim();                                                        // must be typed exactly; only spaces around it do not matter
  async function toKey(pw, l) {
    const k = await crypto.subtle.importKey('raw', new TextEncoder().encode(plain(pw)), 'PBKDF2', false, ['deriveBits']);
    return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: bytes(l.salt), iterations: l.rounds }, k, 256));
  }
  const unlock = async (raw, iv, data, what) => new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv), additionalData: new TextEncoder().encode(what) }, await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['decrypt']), data));
  async function enter(raw) {
    const l = await lock; try { await unlock(raw, l.check_iv, bytes(l.check), 'check ' + l.build); } catch { return false; }
    open = true; show(); let data;
    const box = await file; try { data = await unlock(raw, l.iv, box, 'app ' + l.build); } catch { throw new Error('The page is being updated. Wait a few minutes and load it again.'); }
    const all = new Uint8Array(await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
    const n = new DataView(all.buffer).getUint32(0), head = JSON.parse(new TextDecoder().decode(all.subarray(4, 4 + n))), part = {}; let p = 4 + n;
    for (const [name, size] of head) { part[name] = all.slice(p, p + size); p += size; }
    const pick = d => Object.fromEntries(Object.entries(part).filter(([k]) => k.startsWith(d)).map(([k, v]) => [k.slice(d.length), v]));
    worker.postMessage({ files: pick('python/') }); await ready;
    start(pick('web/')); return true;
  }
  function start(web) {
    const text = n => new TextDecoder().decode(web[n]), link = (x, type) => URL.createObjectURL(new Blob([x], { type })), css = document.createElement('link');
    // every module gets its own address; the list is sorted so that a module comes after those it uses
    const url = {}; for (const n of JSON.parse(text('order.json'))) url[n] = link(text('js/' + n).replace(/(['"])\.\/([\w]+\.js)\1/g, (_, q, x) => { if (!url[x]) throw new Error(x); return q + url[x] + q; }), 'text/javascript');
    window.modules = url; css.rel = 'stylesheet'; css.href = link(web['app.css'], 'text/css');
    css.onload = css.onerror = () => { document.body.className = ''; document.body.innerHTML = text('body.html'); $('link[href="start.css"]').remove(); import(url['main.js']); };
    document.documentElement.dataset.theme = 'light'; $('meta[name=color-scheme]').remove(); document.head.append(css);
  }
  const problem = e => { console.error(e); open = null; busy(false); msg(e.message, true); };
  $('#eye').onclick = () => { const h = $('#pw').type == 'password'; $('#pw').type = h ? 'text' : 'password'; $('#eye').textContent = h ? 'Hide' : 'Show'; $('#eye').setAttribute('aria-pressed', h); $('#pw').focus(); };
  $('#f').onsubmit = async e => {
    e.preventDefault(); const pw = $('#pw').value; if (!plain(pw)) { msg('Enter the password.', true); $('#pw').focus(); return; }
    busy(true); msg('Checking the password …');
    try { if (!await enter(await toKey(pw, await lock))) { busy(false); msg('This password is not right.', true); $('#pw').select(); } } catch (x) { problem(x); }
  };
  $('#pw').focus();
})();
