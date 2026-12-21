{
// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
const app = $('app');
const enc = new TextEncoder();
const utf8 = new TextDecoder('utf-8');
const bin = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 8192) s += String.fromCharCode.apply(null, u8.subarray(i, i + 8192)); return s; };
const words = (t) => (t.match(/[\p{L}\p{N}][\p{L}\p{N}'’\-]*/gu) || []).length;
const escH = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let toastT;
function toast(msg, ms = 3200) { const t = $('toast'); t.textContent = msg; t.style.display = 'block'; clearTimeout(toastT); toastT = setTimeout(() => (t.style.display = 'none'), ms); }
function ask(title, text, yes = 'OK', danger = false) {
  return new Promise((res) => {
    const d = $('askDlg'); $('askT').textContent = title; $('askP').textContent = text;
    const y = $('askYes'); y.textContent = yes; y.className = danger ? 'del' : 'pri';
    $('askNo').hidden = yes === 'Close';
    const done = (v) => { d.close(); y.onclick = $('askNo').onclick = null; res(v); };
    y.onclick = () => done(true); $('askNo').onclick = () => done(false); d.oncancel = () => done(false);
    d.showModal();
  });
}
function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0'), o = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())} ${o >= 0 ? '+' : '-'}${p(Math.floor(Math.abs(o) / 60))}${p(Math.abs(o) % 60)}`;
}
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => { const r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); })).toUpperCase();

// ---------- storage of the working copy (IndexedDB) ----------
const DB = {
  db: null,
  async open() {
    if (this.db) return this.db;
    this.db = await new Promise((res, rej) => { const r = indexedDB.open('scriv-editor', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    return this.db;
  },
  async get(k) { try { const db = await this.open(); return await new Promise((res, rej) => { const r = db.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); } catch (e) { return undefined; } },
  async set(k, v) { try { const db = await this.open(); await new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = res; t.onerror = () => rej(t.error); }); return true; } catch (e) { return false; } },
  async del(k) { try { const db = await this.open(); await new Promise((res) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').delete(k); t.oncomplete = res; t.onerror = res; }); } catch (e) {} }
};

// ---------- project state ----------
// P.files: original files, rel path -> Uint8Array. P.changes: rel path -> new text content.
let P = null;
let cur = null;          // selected binder id
let curFmt = null;       // RTF formatting of the open document
let notesFmt = null;
let view = 'text';
const expanded = new Set();
const parsed = new Map(); // rel -> {paras, fmt}
let dirty = false;        // changed since last Save .zip
let pending = false;      // editor changed, not yet committed

// Find the stored file for a standard path, tolerating different letter case,
// backslashes and extra folders in the zip.
function keyFor(rel) {
  if (P.changes.has(rel) || P.files.has(rel)) return rel;
  if (!P.lower) buildLower();
  const k = P.lower.get(rel.toLowerCase());
  if (k) return k;
  const m = rel.match(/Files\/(?:Data\/([^/]+)\/(.+)|Docs\/(.+))$/);
  if (m) { const tail = (m[1] ? 'data/' + m[1] + '/' + m[2] : 'docs/' + m[3]).toLowerCase(); return P.tails.get(tail) || null; }
  return null;
}
function buildLower() {
  P.lower = new Map(); P.tails = new Map();
  for (const k of [...P.files.keys(), ...P.changes.keys()]) {
    P.lower.set(k.toLowerCase(), k);
    const m = k.toLowerCase().match(/(?:^|\/)files\/((?:data|docs)\/.+)$/);
    if (m && !P.tails.has(m[1])) P.tails.set(m[1], k);
  }
}
function readText(rel) {
  const k = keyFor(rel);
  if (k == null) return null;
  if (P.changes.has(k)) return P.changes.get(k);
  const f = P.files.get(k);
  return k.toLowerCase().endsWith('.rtf') ? bin(f) : utf8.decode(f);
}
function setText(rel, text) {
  const k = keyFor(rel) || rel;
  const isNew = !P.changes.has(k) && !P.files.has(k);
  P.changes.set(k, text); parsed.delete(rel);
  if (isNew && P.lower) { P.lower = null; }
  markDirty();
}
function parseRel(rel) {
  if (parsed.has(rel)) return parsed.get(rel);
  const t = readText(rel);
  const m = t == null ? null : RTF.parse(t);
  parsed.set(rel, m);
  return m;
}
const paths = (id) => P.v3
  ? { text: `Files/Data/${id}/content.rtf`, syn: `Files/Data/${id}/synopsis.txt`, notes: `Files/Data/${id}/notes.rtf`, dir: `Files/Data/${id}/` }
  : { text: `Files/Docs/${id}.rtf`, syn: `Files/Docs/${id}_synopsis.txt`, notes: `Files/Docs/${id}_notes.rtf`, dir: null };

const items = new Map(); // id -> element
function indexItems() {
  items.clear();
  P.xml.querySelectorAll('BinderItem').forEach((el) => items.set(idOf(el), el));
}
const idOf = (el) => el.getAttribute(P.v3 ? 'UUID' : 'ID');
const typeOf = (el) => el.getAttribute('Type') || 'Text';
const titleOf = (el) => { const t = [...el.children].find((c) => c.tagName === 'Title'); return t ? t.textContent : ''; };
const kids = (el) => { const c = [...el.children].find((x) => x.tagName === 'Children'); return c ? [...c.children].filter((x) => x.tagName === 'BinderItem') : []; };
const parentItem = (el) => { const p = el.parentElement && el.parentElement.parentElement; return p && p.tagName === 'BinderItem' ? p : null; };
const childEl = (el, tag, make) => { let c = [...el.children].find((x) => x.tagName === tag); if (!c && make) { c = P.xml.createElement(tag); el.appendChild(c); } return c; };
const isRoot = (el) => /^(DraftFolder|ResearchFolder|TrashFolder)$/.test(typeOf(el));
const inTrash = (el) => { for (let p = el; p; p = parentItem(p)) if (typeOf(p) === 'TrashFolder') return true; return false; };
const inDraft = (el) => { for (let p = el; p; p = parentItem(p)) if (typeOf(p) === 'DraftFolder') return true; return false; };
function touchXml() { setText(P.scrivx, '<?xml version="1.0" encoding="UTF-8"?>\n' + new XMLSerializer().serializeToString(P.xml.documentElement)); }

function metaVal(el, tag) { const m = childEl(el, 'MetaData'); const c = m && childEl(m, tag); return c ? c.textContent : ''; }
function setMeta(el, tag, val) {
  const m = childEl(el, 'MetaData', true);
  let c = childEl(m, tag, val !== '');
  if (val === '') { if (c) c.remove(); } else c.textContent = val;
  touchXml();
}
function lists() {
  const lab = [...P.xml.querySelectorAll('LabelSettings Labels Label')].map((l) => ({ id: l.getAttribute('ID'), name: l.textContent, color: l.getAttribute('Color') }));
  const st = [...P.xml.querySelectorAll('StatusSettings StatusItems Status')].map((l) => ({ id: l.getAttribute('ID'), name: l.textContent }));
  return { lab, st };
}
function cssColor(c) {
  if (!c) return null;
  const n = c.trim().split(/\s+/).map(Number);
  if (n.length < 3 || n.some(isNaN)) return null;
  return `rgb(${n.slice(0, 3).map((v) => Math.round(v * 255)).join(',')})`;
}
function labelColor(el) {
  const id = metaVal(el, 'LabelID');
  if (!id || id === '-1') return null;
  const l = lists().lab.find((x) => x.id === id);
  return l ? cssColor(l.color) : null;
}

// ---------- loading ----------
function loadFiles(map, nameHint) {
  // map: rel path (inside archive) -> Uint8Array
  const norm = new Map();
  for (const [k, v] of map) norm.set(k.replace(/\\/g, '/').replace(/^\/+/, ''), v);
  map = norm;
  const all = [...map.keys()].filter((k) => !/(^|\/)(__MACOSX\/|\._)/.test(k));
  const dirOf = (k) => k.slice(0, k.lastIndexOf('/') + 1);
  const hasFiles = (k) => all.some((x) => x.toLowerCase().startsWith(dirOf(k).toLowerCase() + 'files/'));
  const scrivx = all.filter((k) => k.toLowerCase().endsWith('.scrivx')).sort((a, b) => (hasFiles(b) - hasFiles(a)) || (a.split('/').length - b.split('/').length))[0];
  if (!scrivx) throw new Error('No Scrivener project found. Pick the zip of a .scriv folder.');
  const prefix = scrivx.slice(0, scrivx.lastIndexOf('/') + 1);
  const files = new Map();
  for (const k of all) if (k.startsWith(prefix)) files.set(k.slice(prefix.length), map.get(k));
  const scrivxRel = scrivx.slice(prefix.length);
  let name = prefix ? prefix.replace(/\/$/, '').split('/').pop().replace(/\.scriv$/i, '') : (nameHint || scrivxRel.replace(/\.scrivx$/i, ''));
  return { name, files, scrivx: scrivxRel, changes: new Map(), zipList: all };
}
function setupProject(p) {
  const xml = new DOMParser().parseFromString(readTextRaw(p, p.scrivx), 'application/xml');
  if (xml.querySelector('parsererror') || !xml.querySelector('Binder')) throw new Error("The project's binder file couldn't be read.");
  p.xml = xml;
  const first = xml.querySelector('BinderItem');
  p.v3 = !!(first && first.hasAttribute('UUID'));
  P = p;
  P.lower = null;
  parsed.clear();
  indexItems();
  expanded.clear();
  const draft = [...items.values()].find((e) => typeOf(e) === 'DraftFolder');
  if (draft) expanded.add(idOf(draft));
}
function readTextRaw(p, rel) { if (p.changes.has(rel)) return p.changes.get(rel); const f = p.files.get(rel); return f ? utf8.decode(f) : ''; }

async function openZip(file) {
  if (!window.JSZip) throw new Error("The zip reader didn't load. Check your connection and reload.");
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  if (!(head[0] === 0x50 && head[1] === 0x4b)) {
    const txt = await file.text();
    if (/<ScrivenerProject/.test(txt)) return loadFiles(new Map([[file.name.replace(/\.scriv$/i, '.scrivx'), enc.encode(txt)]]));
    throw new Error("That file isn't a Scrivener project or a .zip of one.");
  }
  const zip = await JSZip.loadAsync(file);
  const entries = Object.values(zip.files).filter((f) => !f.dir);
  const map = new Map();
  let n = 0;
  for (const e of entries) {
    map.set(e.name, await e.async('uint8array'));
    progress(++n / entries.length);
  }
  return loadFiles(map, file.name.replace(/\.zip$/i, '').replace(/\.scriv$/i, ''));
}
async function openDir(fileList) {
  const list = [...fileList];
  const map = new Map();
  let n = 0;
  for (const f of list) { map.set(f.webkitRelativePath || f.name, new Uint8Array(await f.arrayBuffer())); progress(++n / list.length); }
  return loadFiles(map);
}
function progress(f) { const p = $('prog'); p.style.display = 'block'; p.firstElementChild.style.width = Math.round(f * 100) + '%'; }

async function adopt(p, sample) {
  const zipList = p.zipList;
  commit();
  setupProject(p);
  P.sample = !!sample;
  P.zipList = zipList;
  dirty = false;
  const firstText = [...items.values()].find((e) => inDraft(e) && typeOf(e) === 'Text');
  cur = null;
  renderAll();
  select(firstText ? idOf(firstText) : idOf(P.xml.querySelector('BinderItem')), false);
  if (!sample) {
    const ok = await DB.set('project', { name: P.name, scrivx: P.scrivx, files: P.files, zipList: P.zipList });
    await DB.set('changes', { changes: P.changes, dirty, cur });
    if (!ok) toast("This browser can't keep the project between visits. Save before you close the page.", 6000);
  } else { await DB.del('project'); await DB.del('changes'); }
  countDraft();
}

// ---------- persistence of edits ----------
let persistT;
function persistSoon() { if (!P || P.sample) return; clearTimeout(persistT); persistT = setTimeout(() => DB.set('changes', { changes: P.changes, dirty, cur }), 400); }
function markDirty() { dirty = true; $('saveBtn').classList.add('dirty'); persistSoon(); }

// ---------- rendering the binder ----------
const ICON = {
  DraftFolder: '<path d="M4 20l1-5L15 5l4 4L9 19z M13 7l4 4"/>',
  ResearchFolder: '<path d="M4 5h6l2 2h8v12H4z M11 13a2 2 0 1 0 4 0 2 2 0 1 0-4 0m3.5 1.5L17 17"/>',
  TrashFolder: '<path d="M5 7h14M9 7V4h6v3M7 7l1 13h8l1-13"/>',
  Folder: '<path d="M3 7h6l2 2h10v10H3z"/>',
  Text: '<path d="M14 3H6v18h12V7zM14 3v4h4M9 12h6M9 16h6"/>',
  Image: '<path d="M4 5h16v14H4z M4 16l5-5 4 4 2-2 5 5 M15 9h.01"/>',
  PDF: '<path d="M14 3H6v18h12V7zM14 3v4h4M9 14h6"/>',
  Other: '<path d="M14 3H6v18h12V7zM14 3v4h4"/>'
};
let filter = '', hits = null;
function rowHtml(el, depth) {
  const id = idOf(el), ch = kids(el), t = typeOf(el);
  const show = !hits || hits.has(id);
  if (!show) return '';
  const open = hits ? true : expanded.has(id);
  const icon = ICON[t] || (ch.length ? ICON.Folder : ICON.Text);
  const lc = labelColor(el);
  const tw = ch.length ? `<span class="tw" data-tw="${escH(id)}"><svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="${open ? 'M5 8h14l-7 9z' : 'M8 5v14l9-7z'}"/></svg></span>` : '<span class="tw"></span>';
  const hc = hits && hits.get(id) > 0 ? `<span class="hits">${hits.get(id)}</span>` : '';
  let h = `<li><button class="row${id === cur ? ' sel' : ''}" data-id="${escH(id)}">${tw}<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${icon}</svg><span class="t">${escH(titleOf(el) || 'Untitled')}</span>${hc}${lc ? `<span class="lab" style="background:${lc}"></span>` : ''}</button>`;
  if (ch.length && open) h += '<ul>' + ch.map((c) => rowHtml(c, depth + 1)).join('') + '</ul>';
  return h + '</li>';
}
function renderTree() {
  const top = [...P.xml.querySelector('Binder').children].filter((x) => x.tagName === 'BinderItem');
  $('tree').innerHTML = '<ul>' + top.map((e) => rowHtml(e, 0)).join('') + '</ul>';
  const sel = $('tree').querySelector('.row.sel');
  if (sel) sel.scrollIntoView({ block: 'nearest' });
  updateActions();
}
function renderHead() {
  const h = $('pname');
  h.textContent = P.name;
  const s = document.createElement('small');
  s.textContent = (P.sample ? 'Sample project' : (P.v3 ? 'Scrivener 3 project' : 'Scrivener 2 project'));
  h.appendChild(s);
  $('saveBtn').classList.toggle('dirty', dirty);
  const h2 = health();
  $('banner').innerHTML = P.sample ? '<div class="banner">This is a sample. Open your own project to edit it.<button id="bOpen">Open project</button></div>'
    : h2.missing && h2.found === 0 && P.files.size <= 2 ? `<div class="banner">You opened only the project's binder file, so you see titles but no text. The text is in the project's other files: open the whole project instead, downloaded from Dropbox as a .zip.<button id="bOpen">Open project</button></div>`
    : h2.missing && h2.found < h2.docs / 2 ? `<div class="banner">Text was found for ${h2.found} of ${h2.docs} documents.<button id="bCheck">Show what's in the file</button></div>` : '';
  const b = $('bOpen'); if (b) b.onclick = openDialog;
  const c = $('bCheck'); if (c) c.onclick = showCheck;
}
function health() {
  let docs = 0, found = 0;
  for (const el of items.values()) if (typeOf(el) === 'Text') { docs++; if (keyFor(paths(idOf(el)).text)) found++; }
  return { docs, found, missing: docs - found };
}
function showCheck() {
  const h = health();
  const keys = [...P.files.keys()];
  const missingEx = [...items.values()].filter((el) => typeOf(el) === 'Text' && !keyFor(paths(idOf(el)).text)).slice(0, 3)
    .map((el) => '  ' + (titleOf(el) || 'Untitled') + ' → ' + paths(idOf(el)).text);
  const lines = [
    `Binder file: ${P.scrivx}`,
    `Format: ${P.v3 ? 'Scrivener 3' : 'Scrivener 1–2'}`,
    `Files in the zip: ${P.zipList ? P.zipList.length : keys.length} (${keys.length} inside the project)`,
    `Documents with text found: ${h.found} of ${h.docs}`,
    '', 'Looked for, not found:', ...missingEx,
    '', 'First files in the project:', ...keys.slice(0, 25).map((k) => '  ' + k)
  ];
  $('askP').style.whiteSpace = 'pre-wrap'; $('askP').style.fontSize = '13px'; $('askP').style.maxHeight = '55dvh'; $('askP').style.overflow = 'auto';
  ask('What the app found', lines.join('\n'), 'Close').then(() => { $('askP').removeAttribute('style'); });
}
function renderAll() { renderHead(); renderTree(); }

// ---------- opening a document ----------
function select(id, toDoc = true) {
  commit();
  const el = items.get(id);
  if (!el) return;
  cur = id;
  for (let p = parentItem(el); p; p = parentItem(p)) expanded.add(idOf(p));
  renderTree();
  const t = typeOf(el), ch = kids(el);
  const ps = paths(id);
  $('title').value = titleOf(el);
  titleLocked = isRoot(el);
  const media = $('media');
  media.hidden = true; media.innerHTML = '';
  let canText = t === 'Text' || /Folder/.test(t);
  if (!canText) {
    media.hidden = false;
    const f = ps.dir && [...P.files.keys()].find((k) => k.startsWith(ps.dir + 'content.'));
    if (t === 'Image' && f) {
      const ext = f.split('.').pop().toLowerCase();
      const mime = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp' }[ext];
      if (mime) { const img = document.createElement('img'); img.alt = titleOf(el); img.src = URL.createObjectURL(new Blob([P.files.get(f)], { type: mime })); media.appendChild(img); }
      else media.textContent = 'This image type can only be viewed in Scrivener.';
    } else media.textContent = 'This research file (' + t + ') can only be viewed in Scrivener.';
  }
  // text
  const m = canText ? parseRel(ps.text) : null;
  curFmt = m ? m.fmt : null;
  $('ed').innerHTML = canText ? toHtml(m ? m.paras : [{ align: 'l', runs: [] }]) : '';
  curCanEdit = canText && !inTrash(el);
  // inspector
  $('syn').value = readText(ps.syn) || '';
  const nm = parseRel(ps.notes);
  notesFmt = nm ? nm.fmt : null;
  $('notes').innerHTML = nm && RTF.plain(nm.paras).trim() ? toHtml(nm.paras) : '';
  fillMeta(el);
  // view
  let pref = 'flow'; try { pref = localStorage.getItem('scriv-folder-view') || 'flow'; } catch (e) {}
  setView(ch.length && (/Folder/.test(t) || !(m && RTF.plain(m.paras).trim())) ? pref : 'text');
  if (!canText) { $('ed').hidden = true; }
  applyEditing();
  updateCounts();
  if (toDoc) { app.dataset.view = 'doc'; $('scroll').scrollTop = 0; }
  if (found.length) { paintHits(false); updateFindBar(); }
  persistSoon();
}
function setView(v) {
  view = v;
  const el = items.get(cur);
  $('ed').hidden = v !== 'text';
  $('cards').hidden = v !== 'cards';
  $('flow').hidden = v !== 'flow';
  $('title').hidden = v === 'flow';
  if (v === 'cards') renderCards(el);
  if (v === 'flow') renderFlow(el); else $('flow').innerHTML = '';
  applyEditing();
  updateCounts();
  if (found.length) paintHits(false);
}
// Continuous view: the item and everything inside it, as one scroll.
function flowItems(el, depth = 0, out = []) {
  const t = typeOf(el);
  if (t === 'Text' || /Folder/.test(t)) out.push({ el, depth });
  for (const c of kids(el)) flowItems(c, depth + 1, out);
  return out;
}
function renderFlow(el) {
  const locked = inTrash(el);
  const list = flowItems(el);
  $('flow').innerHTML = list.map(({ el: it, depth }) => {
    const id = idOf(it), folder = /Folder/.test(typeOf(it)) || kids(it).length > 0;
    const m = parseRel(paths(id).text);
    const has = m && RTF.plain(m.paras).trim();
    const head = `<button class="sh${folder ? ' ch' : ''}" data-open="${escH(id)}">${escH(titleOf(it) || 'Untitled')}</button>`;
    const body = folder && !has ? '' : `<div class="sed" contenteditable="${locked || !editing ? 'false' : 'true'}" spellcheck="true" data-id="${escH(id)}">${toHtml(m ? m.paras : [{ align: 'l', runs: [] }])}</div>`;
    return `<section class="sec">${head}${body}</section>`;
  }).join('') || '<p style="color:var(--mute)">Nothing to show here.</p>';
}
const flowPending = new Set();
let flowT;
function commitFlow() {
  clearTimeout(flowT);
  for (const id of flowPending) {
    const div = $('flow').querySelector(`.sed[data-id="${CSS.escape(id)}"]`);
    if (!div) continue;
    const rel = paths(id).text;
    const old = parseRel(rel);
    const fmt = (old && old.fmt && old.fmt.header) ? old.fmt : projectFmt();
    const paras = fromDom(div);
    setText(rel, RTF.write(paras, fmt));
    parsed.set(rel, { paras, fmt });
  }
  if (flowPending.size) countDraft();
  flowPending.clear();
}
function renderCards(el) {
  $('cards').innerHTML = kids(el).map((c) => {
    const id = idOf(c), lc = labelColor(c);
    const syn = (readText(paths(id).syn) || '').trim();
    let preview = syn;
    if (!preview) { const m = parseRel(paths(id).text); preview = m ? RTF.plain(m.paras).slice(0, 300) : ''; }
    return `<button class="card" data-id="${escH(id)}"${lc ? ` style="--lc:${lc}"` : ''}><b>${escH(titleOf(c) || 'Untitled')}</b><span>${escH(preview || 'No synopsis')}</span></button>`;
  }).join('') || '<p style="color:var(--mute)">This folder is empty.</p>';
}
function fillMeta(el) {
  const { lab, st } = lists();
  const lv = metaVal(el, 'LabelID') || '-1', sv = metaVal(el, 'StatusID') || '-1';
  $('label').innerHTML = '<option value="-1">No label</option>' + lab.filter((l) => l.id !== '-1').map((l) => `<option value="${escH(l.id)}">${escH(l.name)}</option>`).join('');
  $('statusSel').innerHTML = '<option value="-1">No status</option>' + st.filter((l) => l.id !== '-1').map((l) => `<option value="${escH(l.id)}">${escH(l.name)}</option>`).join('');
  $('label').value = lv; $('statusSel').value = sv;
  $('label').disabled = !lab.length; $('statusSel').disabled = !st.length;
  $('compile').checked = metaVal(el, 'IncludeInCompile') === 'Yes';
}

// ---------- paragraphs <-> editor HTML ----------
function toHtml(paras) {
  return paras.map((p) => {
    const al = { c: 'center', r: 'right', j: 'justify' }[p.align];
    let inner = p.runs.map((r) => {
      let h = escH(r.text).replace(/\n/g, '<br>');
      if (r.s) h = `<s>${h}</s>`; if (r.u) h = `<u>${h}</u>`; if (r.i) h = `<i>${h}</i>`; if (r.b) h = `<b>${h}</b>`;
      return h;
    }).join('');
    if (!inner || inner.endsWith('<br>')) inner += '<br>';
    return `<p${al ? ` style="text-align:${al}"` : ''}>${inner}</p>`;
  }).join('');
}
const BLOCK = /^(P|DIV|H[1-6]|LI|BLOCKQUOTE|PRE|UL|OL)$/;
function fromDom(root) {
  const paras = [];
  let p = null;
  const alignOf = (el) => ({ center: 'c', right: 'r', justify: 'j' }[el.style.textAlign || el.getAttribute('align')] || 'l');
  const start = (al) => { if (p && !p.runs.length) { p.align = al; return; } p = { align: al, runs: [] }; paras.push(p); };
  const add = (text, f) => {
    if (!text) return;
    if (!p) start('l');
    const last = p.runs[p.runs.length - 1];
    if (last && last.b === f.b && last.i === f.i && last.u === f.u && last.s === f.s) last.text += text;
    else p.runs.push({ text, b: f.b, i: f.i, u: f.u, s: f.s });
  };
  const trimEnd = () => { if (!p) return; const l = p.runs[p.runs.length - 1]; if (l && l.text.endsWith('\n')) { l.text = l.text.slice(0, -1); if (!l.text) p.runs.pop(); } };
  const walk = (node, f) => {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { add(c.data.replace(/\r/g, ''), f); continue; }
      if (c.nodeType !== 1) continue;
      const tag = c.tagName;
      if (tag === 'BR') { if (!p) start('l'); add('\n', f); continue; }
      const st = c.style, g = Object.assign({}, f);
      if (tag === 'B' || tag === 'STRONG' || st.fontWeight === 'bold' || +st.fontWeight >= 600) g.b = 1;
      if (tag === 'I' || tag === 'EM' || st.fontStyle === 'italic') g.i = 1;
      if (tag === 'U' || /underline/.test(st.textDecoration || st.textDecorationLine)) g.u = 1;
      if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL' || /line-through/.test(st.textDecoration || st.textDecorationLine)) g.s = 1;
      if (BLOCK.test(tag)) { trimEnd(); start(alignOf(c)); walk(c, g); trimEnd(); p = null; }
      else walk(c, g);
    }
  };
  walk(root, { b: 0, i: 0, u: 0, s: 0 });
  trimEnd();
  if (!paras.length) paras.push({ align: 'l', runs: [] });
  return paras;
}
function projectFmt() {
  for (const m of parsed.values()) if (m && m.fmt && m.fmt.header) return m.fmt;
  return RTF.DEFAULT_FMT;
}

// ---------- committing edits ----------
let commitT, notesT;
function commitSoon() { pending = true; clearTimeout(commitT); commitT = setTimeout(commit, 700); updateCounts(); }
function commit() {
  clearTimeout(commitT);
  if (notesFor != null) commitNotes();
  if (flowPending.size) commitFlow();
  if (!pending || !P || cur == null) { pending = false; return; }
  pending = false;
  const ps = paths(cur);
  const fmt = curFmt || projectFmt();
  setText(ps.text, RTF.write(fromDom($('ed')), fmt));
  parsed.set(ps.text, { paras: fromDom($('ed')), fmt });
  countDraft();
}
let notesFor = null;
function commitNotes() {
  clearTimeout(notesT);
  if (notesFor == null || !P) return;
  const ps = paths(notesFor);
  notesFor = null;
  const paras = fromDom($('notes'));
  const fmt = notesFmt || projectFmt();
  setText(ps.notes, RTF.write(paras, fmt));
}

// ---------- counts ----------
function updateCounts() {
  const t = view === 'flow' ? [...$('flow').querySelectorAll('.sed')].map((d) => d.innerText).join(' ') : ($('ed').innerText || '');
  $('wDoc').textContent = words(t).toLocaleString();
  $('wLbl').textContent = view === 'flow' ? 'Showing' : 'Document';
}
let draftT;
function countDraft() {
  clearTimeout(draftT);
  draftT = setTimeout(() => {
    let n = 0;
    for (const el of items.values()) if (inDraft(el) && !inTrash(el)) { const m = parseRel(paths(idOf(el)).text); if (m) n += words(RTF.plain(m.paras)); }
    $('wDraft').textContent = n.toLocaleString();
  }, 300);
}

// ---------- binder actions ----------
function updateActions() {
  const el = cur != null && items.get(cur);
  const fixed = !el || isRoot(el);
  const prev = el && el.previousElementSibling, next = el && el.nextElementSibling;
  $('mvUp').disabled = fixed || !prev || prev.tagName !== 'BinderItem' || isRoot(prev);
  $('mvDown').disabled = fixed || !next || next.tagName !== 'BinderItem';
  $('mvIn').disabled = fixed || !prev || prev.tagName !== 'BinderItem' || /^(ResearchFolder|TrashFolder)$/.test(typeOf(prev)) ;
  $('mvOut').disabled = fixed || !parentItem(el) || isRoot(parentItem(el));
  $('trash').disabled = fixed || inTrash(el);
  $('addDoc').disabled = $('addFolder').disabled = !el || (el && inTrash(el));
}
function newItem(type) {
  commit();
  const el = items.get(cur);
  if (!el) return;
  const id = P.v3 ? uuid() : String(Math.max(-1, ...[...items.keys()].map(Number).filter((n) => !isNaN(n))) + 1);
  const it = P.xml.createElement('BinderItem');
  it.setAttribute(P.v3 ? 'UUID' : 'ID', id);
  it.setAttribute('Type', type);
  const now = stamp();
  it.setAttribute('Created', now); it.setAttribute('Modified', now);
  const t = P.xml.createElement('Title'); t.textContent = type === 'Folder' ? 'New Folder' : 'Untitled'; it.appendChild(t);
  const md = P.xml.createElement('MetaData'); const inc = P.xml.createElement('IncludeInCompile'); inc.textContent = 'Yes'; md.appendChild(inc); it.appendChild(md);
  const asChild = /Folder/.test(typeOf(el)) || kids(el).length > 0 && expanded.has(cur);
  if (asChild) { childEl(el, 'Children', true).appendChild(it); expanded.add(cur); }
  else el.after(it);
  items.set(id, it);
  setText(paths(id).text, RTF.write([{ align: 'l', runs: [] }], projectFmt()));
  touchXml();
  select(id);
  setEditing(true);
  $('title').focus(); $('title').select();
}
function move(dir) {
  const el = items.get(cur); if (!el) return;
  if (dir === 'up') { const p = el.previousElementSibling; if (p) p.before(el); }
  if (dir === 'down') { const n = el.nextElementSibling; if (n) n.after(el); }
  if (dir === 'in') { const p = el.previousElementSibling; if (p) { childEl(p, 'Children', true).appendChild(el); expanded.add(idOf(p)); } }
  if (dir === 'out') { const par = parentItem(el); if (par) { const c = el.parentElement; par.after(el); if (!c.children.length) c.remove(); } }
  touchXml(); renderTree(); countDraft();
}
async function toTrash() {
  const el = items.get(cur); if (!el) return;
  const tr = [...items.values()].find((e) => typeOf(e) === 'TrashFolder');
  if (!tr) { toast("This project has no Trash folder."); return; }
  const ok = await ask('Move to Trash?', `"${titleOf(el) || 'Untitled'}"${kids(el).length ? ' and everything inside it' : ''} will go to the Trash folder. You can move it back later; nothing is deleted.`, 'Move to Trash', true);
  if (!ok) return;
  commit();
  const next = el.nextElementSibling || el.previousElementSibling || parentItem(el);
  const c = el.parentElement;
  childEl(tr, 'Children', true).appendChild(el);
  if (!c.children.length) c.remove();
  touchXml();
  select(next && next.tagName === 'BinderItem' ? idOf(next) : idOf(tr), false);
  countDraft();
}

// ---------- search ----------
// Matches are walked in binder order. Each document is one stop per match in
// its text (or one stop if only its title or synopsis matches).
let searchT, found = [], fDoc = -1, fK = 0, fRanges = [];
const hlOK = typeof CSS !== 'undefined' && CSS.highlights && typeof Highlight !== 'undefined';
function runSearch() {
  const q = filter.trim().toLowerCase();
  found = []; fDoc = -1; clearHits();
  if (!q) { hits = null; renderTree(); updateFindBar(); return; }
  commit();
  hits = new Map();
  for (const el of P.xml.querySelectorAll('BinderItem')) {
    const id = idOf(el);
    let n = 0, other = 0;
    if (titleOf(el).toLowerCase().includes(q)) other++;
    const m = parseRel(paths(id).text);
    if (m) { const t = RTF.plain(m.paras).toLowerCase(); let i = -1; while ((i = t.indexOf(q, i + 1)) >= 0) n++; }
    const s = (readText(paths(id).syn) || '').toLowerCase(); if (s.includes(q)) other++;
    if (n + other) {
      hits.set(id, n + other); found.push({ id, n });
      for (let p = parentItem(el); p; p = parentItem(p)) if (!hits.has(idOf(p))) hits.set(idOf(p), 0);
    }
  }
  renderTree();
  if (!hits.size) $('tree').innerHTML = '<p style="padding:10px 14px;color:var(--sidemute)">Nothing matches.</p>';
  updateFindBar();
}
function clearHits() { fRanges = []; if (hlOK) { CSS.highlights.delete('hit'); CSS.highlights.delete('hitcur'); } }
// Ranges for every match in the text now on screen.
function findRanges() {
  const q = filter.trim().toLowerCase();
  const box = view === 'flow' ? $('flow') : view === 'text' ? $('ed') : null;
  if (!q || !box || box.hidden) return [];
  const nodes = [], starts = []; let all = '';
  const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT);
  for (let n; (n = w.nextNode());) {
    if (view === 'flow' && !n.parentElement.closest('.sed')) continue;
    nodes.push(n); starts.push(all.length); all += n.nodeValue;
  }
  const low = all.toLowerCase(), out = [];
  const at = (pos) => { let lo = 0, hi = nodes.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; } return [nodes[lo], pos - starts[lo]]; };
  for (let i = low.indexOf(q); i >= 0; i = low.indexOf(q, i + q.length)) {
    const r = document.createRange();
    r.setStart(...at(i));
    const [en, eo] = at(i + q.length - 1); r.setEnd(en, eo + 1);
    out.push(r);
  }
  return out;
}
// Colour every match on screen; with scroll, also mark match k and bring it into view.
function paintHits(scroll) {
  clearHits();
  if (!found.length) return;
  fRanges = findRanges();
  if (fRanges.length && fK >= fRanges.length) fK = fRanges.length - 1;
  if (hlOK && fRanges.length) {
    CSS.highlights.set('hit', new Highlight(...fRanges));
    if (scroll && fDoc >= 0) { const h = new Highlight(fRanges[fK]); h.priority = 1; CSS.highlights.set('hitcur', h); }
  }
  if (scroll && fRanges[fK]) {
    const sc = $('scroll'), r = fRanges[fK].getBoundingClientRect(), b = sc.getBoundingClientRect();
    sc.scrollTop += r.top - b.top - sc.clientHeight / 3;
  }
}
function goMatch(i, k) {
  if (!found.length) return;
  fDoc = (i + found.length) % found.length;
  const f = found[fDoc];
  if (f.id !== cur || app.dataset.view !== 'doc') select(f.id);
  if (f.n && view !== 'text') setView('text');
  if (!f.n) { fK = 0; $('scroll').scrollTop = 0; paintHits(false); updateFindBar(); return; } // title or synopsis match: one stop
  fRanges = findRanges();
  f.n = fRanges.length; // the text as shown is the truth
  fK = k < 0 ? Math.max(0, fRanges.length - 1) : k;
  if (!fRanges.length) $('scroll').scrollTop = 0;
  paintHits(true);
  updateFindBar();
}
function stepMatch(d) {
  if (!found.length) return;
  if (fDoc < 0 || found[fDoc].id !== cur) { const i = found.findIndex((f) => f.id === cur); goMatch(i < 0 ? 0 : i, d > 0 ? 0 : -1); return; }
  const k = fK + d;
  if (found[fDoc].n && k >= 0 && k < fRanges.length) { fK = k; paintHits(true); updateFindBar(); }
  else goMatch(fDoc + d, d > 0 ? 0 : -1);
}
function updateFindBar() {
  const bar = $('findBar'), on = found.length > 0;
  bar.hidden = !on;
  if (!on) return;
  const stops = (f) => Math.max(1, f.n);
  const total = found.reduce((a, f) => a + stops(f), 0);
  let pos = 0;
  if (fDoc >= 0 && found[fDoc].id === cur) { for (let i = 0; i < fDoc; i++) pos += stops(found[i]); pos += Math.min(fK, stops(found[fDoc]) - 1) + 1; }
  $('findTerm').textContent = filter.trim();
  $('findPos').textContent = pos ? `${pos} of ${total}` : `${total} found`;
  $('findIn').textContent = `in ${found.length} document${found.length > 1 ? 's' : ''}`;
}
function endSearch() {
  filter = ''; $('search').value = ''; found = []; fDoc = -1; hits = null;
  clearHits(); updateFindBar(); renderTree();
}

// ---------- saving ----------
const fileName = (n) => (n || 'Project').replace(/[\u2018\u2019]/g, "'").replace(/[\u201C\u201D]/g, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim() || 'Project';
async function saveZip() {
  if (!P) return;
  commit();
  const inClaude = !!(window.claude && window.claude.use);
  const dl = inClaude ? await window.claude.use('downloads').catch(() => null) : null;
  if (inClaude && !dl) { toast("Saving isn't available here. Open this page in Chrome (not inside an app) to save.", 6500); return; }
  const btn = $('saveBtn'); btn.disabled = true;
  try {
    const zip = new JSZip();
    const root = P.name + '.scriv/';
    for (const [rel, data] of P.files) if (!P.changes.has(rel) && !/(^|\/)user\.lock$/.test(rel)) zip.file(root + rel, data);
    for (const [rel, text] of P.changes) zip.file(root + rel, rel.toLowerCase().endsWith('.rtf') ? Uint8Array.from(text, (c) => c.charCodeAt(0) & 255) : enc.encode(text));
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    if (dl) await dl.save({ filename: fileName(P.name) + '.zip', data: blob });
    else {
      // Standalone (installed) app: an ordinary browser download.
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = fileName(P.name) + '.zip';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
    dirty = false; btn.classList.remove('dirty'); persistSoon();
    $('saved').textContent = 'Saved ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    toast('Saved ' + fileName(P.name) + '.zip to your Downloads.');
  } catch (e) {
    const code = e && e.code;
    if (code === 'declined') toast('Not saved.');
    else if (code === 'host_unavailable' || code === 'unavailable') toast("This app can't save files. Open this page in Chrome to save.", 6500);
    else toast('Could not save: ' + (e && e.message || e), 6000);
  } finally { btn.disabled = false; }
}

// ---------- open dialog ----------
function openDialog() { $('prog').style.display = 'none'; $('openDlg').showModal(); }
async function guardUnsaved() {
  if (!P || P.sample || !dirty) return true;
  return ask('Replace this project?', `"${P.name}" has edits you haven't saved as a zip. They'll be lost on this phone.`, 'Open anyway', true);
}
async function handleOpen(getter) {
  if (!(await guardUnsaved())) return;
  try {
    const p = await getter();
    $('openDlg').close();
    await adopt(p, false);
    toast('Opened ' + P.name);
  } catch (e) { $('prog').style.display = 'none'; toast(e.message || String(e), 6000); }
}

// ---------- sample project ----------
function sampleProject() {
  const ids = {}; const mk = (k) => (ids[k] = uuid());
  ['draft', 'ch1', 's1', 's2', 'ch2', 's3', 'res', 'chars', 'mara', 'place', 'trash'].forEach(mk);
  const P_ = (t, o = {}) => ({ align: o.align || 'l', runs: Array.isArray(t) ? t : [{ text: t, b: 0, i: 0, u: 0, s: 0 }] });
  const R = (text, f = {}) => ({ text, b: f.b ? 1 : 0, i: f.i ? 1 : 0, u: 0, s: 0 });
  const fmt = Object.assign({}, RTF.DEFAULT_FMT, { fonttbl: '{\\fonttbl\\f0\\fnil\\fcharset0 Palatino-Roman;}', fs: 26 });
  const texts = {
    s1: [P_('The lamp at Gull Point had not failed in forty-one years, and Mara Quill did not intend to let it fail on her watch.'), P_([R('She climbed the ninety-two steps each evening at dusk, counting them under her breath, and each evening the sea answered with the same grey shrug. Tonight, though, there was a light '), R('out there', { i: 1 }), R(' where no light should be.')]), P_('“A boat,” she said to no one, and reached for the almanac.')],
    s2: [P_('The almanac had belonged to her grandfather. Its margins were thick with his handwriting: tides, wind, the names of ships that had passed and the few that had not.'), P_('On the page for the fourteenth of March, beneath the printed tables, he had written a single line in red ink.'), P_([R('Do not answer the second light.', { i: 1 })], { align: 'c' })],
    s3: [P_('By morning the light was gone, and so was the dinghy from the boathouse.')],
    mara: [P_([R('Mara Quill', { b: 1 }), R(' — keeper of the Gull Point light, thirty-four. Practical, stubborn, privately afraid of deep water.')])],
    place: [P_('Gull Point: a granite headland, ninety-two steps to the lamp room. The boathouse sits below the cliff on the lee side.')]
  };
  const syn = { s1: 'Mara sees a light at sea where no boat should be.', s2: 'Her grandfather’s almanac holds a warning for tonight’s date.', s3: 'The light is gone, and so is the dinghy.', ch1: 'Mara and the strange light.', ch2: 'The search begins.' };
  const item = (k, type, title, children = '', meta = '<IncludeInCompile>Yes</IncludeInCompile>') =>
    `<BinderItem UUID="${ids[k]}" Type="${type}" Created="${stamp()}" Modified="${stamp()}"><Title>${title}</Title><MetaData>${meta}</MetaData>${children ? `<Children>${children}</Children>` : ''}</BinderItem>`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<ScrivenerProject Template="No" Version="2.0" Identifier="${uuid()}" Creator="SCRWIN-3.1" Modified="${stamp()}" ModID="${uuid()}"><Binder>${
  item('draft', 'DraftFolder', 'Manuscript',
    item('ch1', 'Folder', 'Chapter One',
      item('s1', 'Text', 'The second light', '', '<IncludeInCompile>Yes</IncludeInCompile><LabelID>1</LabelID><StatusID>2</StatusID>') +
      item('s2', 'Text', 'The almanac', '', '<IncludeInCompile>Yes</IncludeInCompile><LabelID>1</LabelID><StatusID>1</StatusID>')) +
    item('ch2', 'Folder', 'Chapter Two', item('s3', 'Text', 'Morning', '', '<IncludeInCompile>Yes</IncludeInCompile><LabelID>2</LabelID><StatusID>1</StatusID>')))
}${item('res', 'ResearchFolder', 'Research', item('chars', 'Folder', 'Characters', item('mara', 'Text', 'Mara Quill')) + item('place', 'Text', 'Gull Point'))}${item('trash', 'TrashFolder', 'Trash')}</Binder>
<LabelSettings><Title>Label</Title><Labels><Label ID="-1">No Label</Label><Label ID="1" Color="0.235 0.4 0.87">Mara</Label><Label ID="2" Color="0.85 0.4 0.2">Search</Label></Labels></LabelSettings>
<StatusSettings><Title>Status</Title><StatusItems><Status ID="-1">No Status</Status><Status ID="1">First Draft</Status><Status ID="2">Revised</Status><Status ID="3">Done</Status></StatusItems></StatusSettings></ScrivenerProject>`;
  const files = new Map();
  files.set('Sample.scrivx', enc.encode(xml));
  for (const k in texts) files.set(`Files/Data/${ids[k]}/content.rtf`, enc.encode(RTF.write(texts[k], fmt)));
  for (const k in syn) files.set(`Files/Data/${ids[k]}/synopsis.txt`, enc.encode(syn[k]));
  files.set(`Files/Data/${ids.s2}/notes.rtf`, enc.encode(RTF.write([P_('Check: was the red ink added later? Maybe a different pen.')], fmt)));
  return { name: 'The Keeper’s Almanac', files, scrivx: 'Sample.scrivx', changes: new Map() };
}

// ---------- reading and editing ----------
let editing = false, curCanEdit = false, titleLocked = false;
function applyEditing() {
  document.body.classList.toggle('editing', editing);
  const eb = $('editBtn'); eb.classList.toggle('on', editing); eb.setAttribute('aria-pressed', editing);
  $('editLbl').textContent = editing ? 'Done' : 'Edit';
  const can = editing && curCanEdit;
  $('ed').contentEditable = can ? 'true' : 'false';
  $('flow').querySelectorAll('.sed').forEach((d) => { d.contentEditable = can ? 'true' : 'false'; });
  $('title').readOnly = !editing || titleLocked;
  $('syn').readOnly = !editing;
  $('notes').contentEditable = editing ? 'true' : 'false';
  $('label').disabled = !editing || $('label').options.length < 2;
  $('statusSel').disabled = !editing || $('statusSel').options.length < 2;
  $('compile').disabled = !editing;
}
function setEditing(on) {
  if (!on) { commit(); if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); }
  editing = on;
  applyEditing();
  if (on && app.dataset.view === 'doc' && view === 'text' && curCanEdit) $('ed').focus();
}

// ---------- menus ----------
let menuFor = null;
function closeMenu() { $('menu').hidden = true; if (menuFor) menuFor.setAttribute('aria-expanded', 'false'); menuFor = null; }
function openMenu(btn, build) {
  if (menuFor === btn) { closeMenu(); return; }
  closeMenu();
  const m = $('menu');
  m.innerHTML = '';
  build(m);
  m.hidden = false;
  const r = btn.getBoundingClientRect();
  const w = m.offsetWidth;
  m.style.top = (r.bottom + 6) + 'px';
  m.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.right - w)) + 'px';
  menuFor = btn; btn.setAttribute('aria-expanded', 'true');
}
function mItem(m, label, act, opts = {}) {
  const b = document.createElement('button');
  b.className = 'mi'; b.setAttribute('role', 'menuitem');
  const ck = document.createElement('span'); ck.className = 'ck'; ck.textContent = opts.on ? '✓' : '';
  const t = document.createElement('span'); t.textContent = label;
  b.append(ck, t);
  b.disabled = !!opts.disabled;
  b.onclick = () => { closeMenu(); act(); };
  m.appendChild(b);
}
const mHead = (m, t) => { const d = document.createElement('div'); d.className = 'mh'; d.textContent = t; m.appendChild(d); };
const mSep = (m) => m.appendChild(document.createElement('hr'));
function showAs(v) {
  commit();
  const el = items.get(cur); if (!el) return;
  if (v !== 'text' && !kids(el).length) v = 'text';
  setEditing(false);
  setView(v);
  if (v !== 'text' && /Folder/.test(typeOf(el))) try { localStorage.setItem('scriv-folder-view', v); } catch (er) {}
  app.dataset.view = 'doc';
}
$('newBtn').onclick = () => openMenu($('newBtn'), (m) => {
  const el = items.get(cur);
  const blocked = !el || inTrash(el);
  mItem(m, 'New document', () => newItem('Text'), { disabled: blocked });
  mItem(m, 'New folder', () => newItem('Folder'), { disabled: blocked });
  mSep(m);
  mItem(m, 'Open project…', openDialog);
});
$('viewBtn').onclick = () => openMenu($('viewBtn'), (m) => {
  const el = items.get(cur);
  const many = !!(el && kids(el).length);
  const reading = app.dataset.view === 'doc' && !editing;
  mHead(m, el ? 'Show “' + (titleOf(el) || 'Untitled') + '” as' : 'Show');
  mItem(m, 'Text', () => showAs('text'), { on: reading && view === 'text', disabled: !el });
  mItem(m, 'Continuous', () => showAs('flow'), { on: reading && view === 'flow', disabled: !many });
  mItem(m, 'Cards', () => showAs('cards'), { on: reading && view === 'cards', disabled: !many });
  const draft = [...items.values()].find((e) => typeOf(e) === 'DraftFolder');
  if (draft) mItem(m, 'Whole manuscript', () => { select(idOf(draft)); showAs('flow'); });
  mSep(m);
  if (matchMedia('(max-width:1100px)').matches) mItem(m, 'Synopsis & notes', () => { app.dataset.view = 'doc'; $('insp').classList.add('open'); }, { disabled: !el });
  mItem(m, 'Binder', () => { commit(); app.dataset.view = 'binder'; renderTree(); });
  mItem(m, 'About this app', aboutApp);
  mItem(m, 'Reload app', () => { commit(); if (P && !P.sample) DB.set('changes', { changes: P.changes, dirty, cur }).then(() => location.reload()); else location.reload(); });
  const z = document.createElement('div'); z.className = 'zr';
  const zl = document.createElement('span'); zl.textContent = 'Text size';
  const a = document.createElement('button'); a.textContent = 'A−'; a.setAttribute('aria-label', 'Smaller text'); a.onclick = () => zoomBy(-0.1);
  const b = document.createElement('button'); b.textContent = 'A+'; b.style.fontSize = '19px'; b.setAttribute('aria-label', 'Larger text'); b.onclick = () => zoomBy(0.1);
  z.append(zl, a, b); m.appendChild(z);
});
$('editBtn').onclick = () => { closeMenu(); setEditing(!editing); };
document.addEventListener('pointerdown', (e) => { if (menuFor && !e.target.closest('#menu') && !e.target.closest('.hn')) closeMenu(); });
addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
addEventListener('resize', closeMenu);

// ---------- events ----------
$('tree').addEventListener('click', (e) => {
  const tw = e.target.closest('[data-tw]');
  if (tw) { const id = tw.dataset.tw; expanded.has(id) ? expanded.delete(id) : expanded.add(id); renderTree(); return; }
  const r = e.target.closest('.row'); if (!r) return;
  const i = found.findIndex((f) => f.id === r.dataset.id);
  if (i >= 0) { $('search').blur(); goMatch(i, 0); } else select(r.dataset.id);
});
$('cards').addEventListener('click', (e) => { const c = e.target.closest('.card'); if (c) select(c.dataset.id); });
$('back').onclick = () => { commit(); app.dataset.view = 'binder'; renderTree(); };
$('openCancel').onclick = () => $('openDlg').close();
$('saveBtn').onclick = saveZip;
$('zipIn').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) handleOpen(() => openZip(f)); };
$('dirIn').onchange = (e) => { const fl = e.target.files; if (fl && fl.length) { const copy = [...fl]; e.target.value = ''; handleOpen(() => openDir(copy)); } };
$('sampleBtn').onclick = async () => { if (!(await guardUnsaved())) return; $('openDlg').close(); adopt(sampleProject(), true); };

$('ed').addEventListener('input', commitSoon);
$('ed').addEventListener('paste', (e) => { e.preventDefault(); const t = (e.clipboardData || window.clipboardData).getData('text/plain'); document.execCommand('insertText', false, t); });
$('notes').addEventListener('paste', (e) => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
$('notes').addEventListener('input', () => { notesFor = cur; clearTimeout(notesT); notesT = setTimeout(commitNotes, 600); });
$('syn').addEventListener('input', () => setText(paths(cur).syn, $('syn').value));
$('title').addEventListener('input', () => {
  const el = items.get(cur); if (!el || isRoot(el)) return;
  childEl(el, 'Title', true).textContent = $('title').value;
  touchXml();
  const r = $('tree').querySelector('.row.sel .t'); if (r) r.textContent = $('title').value || 'Untitled';
});
$('title').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('ed').focus(); } });
$('label').onchange = () => { setMeta(items.get(cur), 'LabelID', $('label').value === '-1' ? '' : $('label').value); renderTree(); };
$('statusSel').onchange = () => setMeta(items.get(cur), 'StatusID', $('statusSel').value === '-1' ? '' : $('statusSel').value);
$('compile').onchange = () => setMeta(items.get(cur), 'IncludeInCompile', $('compile').checked ? 'Yes' : 'No');
$('flow').addEventListener('input', (e) => {
  const d = e.target.closest('.sed'); if (!d) return;
  flowPending.add(d.dataset.id); markDirty();
  clearTimeout(flowT); flowT = setTimeout(commitFlow, 700); updateCounts();
});
$('flow').addEventListener('paste', (e) => { if (!e.target.closest('.sed')) return; e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
$('flow').addEventListener('click', (e) => { const h = e.target.closest('[data-open]'); if (h) select(h.dataset.open); });
$('closeInsp').onclick = () => $('insp').classList.remove('open');

document.execCommand('defaultParagraphSeparator', false, 'p');
$('tools').addEventListener('mousedown', (e) => { if (e.target.closest('[data-cmd]')) e.preventDefault(); });
$('tools').addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]'); if (!b) return;
  const sel = getSelection();
  const n = sel.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement);
  const sec = n && n.closest && n.closest('#flow .sed');
  if (view === 'flow') {
    if (!sec || sec.contentEditable !== 'true') return;
    document.execCommand(b.dataset.cmd, false, null);
    flowPending.add(sec.dataset.id); markDirty(); clearTimeout(flowT); flowT = setTimeout(commitFlow, 700);
    return;
  }
  if ($('ed').contentEditable !== 'true') return;
  if (!$('ed').contains(sel.anchorNode)) $('ed').focus();
  document.execCommand(b.dataset.cmd, false, null);
  commitSoon();
});
let zoom = 1; try { zoom = +localStorage.getItem('scriv-zoom') || 1; } catch (e) {}
const applyZoom = () => { document.documentElement.style.setProperty('--zoom', zoom); try { localStorage.setItem('scriv-zoom', zoom); } catch (e) {} };
const zoomBy = (d) => { zoom = Math.min(1.6, Math.max(0.7, +(zoom + d).toFixed(2))); applyZoom(); };
applyZoom();

$('addDoc').onclick = () => newItem('Text');
$('addFolder').onclick = () => newItem('Folder');
$('mvUp').onclick = () => move('up');
$('mvDown').onclick = () => move('down');
$('mvIn').onclick = () => move('in');
$('mvOut').onclick = () => move('out');
$('trash').onclick = toTrash;
$('search').addEventListener('input', () => { filter = $('search').value; clearTimeout(searchT); searchT = setTimeout(runSearch, 250); });
$('search').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); clearTimeout(searchT); runSearch(); if (found.length) { $('search').blur(); goMatch(0, 0); } } });
$('findNext').onclick = () => stepMatch(1);
$('findPrev').onclick = () => stepMatch(-1);
$('findX').onclick = endSearch;

addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveZip(); } });
addEventListener('pagehide', () => { commit(); if (P && !P.sample) DB.set('changes', { changes: P.changes, dirty, cur }); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { commit(); if (P && !P.sample) DB.set('changes', { changes: P.changes, dirty, cur }); } });
addEventListener('claude:export', (e) => {
  if (!P || !e.detail) return;
  const rows = [...items.values()].map((el) => { const m = parseRel(paths(idOf(el)).text); return { Title: titleOf(el), Type: typeOf(el), Synopsis: readText(paths(idOf(el)).syn) || '', Text: m ? RTF.plain(m.paras) : '' }; });
  e.detail.setRows('#tree', rows);
});

// ---------- install button (when the browser says the app can be installed) ----------
let installEvt = null;
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone;
function showInstall() {
  const bar = $('installBar');
  bar.hidden = !(installEvt && !standalone());
}
addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; showInstall(); });
addEventListener('appinstalled', () => { installEvt = null; showInstall(); toast('Installed. Open Scriv Editor from your home screen.', 6000); });
$('installGo').onclick = async () => {
  if (!installEvt) return;
  installEvt.prompt();
  try { await installEvt.userChoice; } catch (e) {}
  installEvt = null; showInstall();
};
$('installX').onclick = () => { $('installBar').hidden = true; };

async function aboutApp() {
  const yes = (v) => (v ? 'yes' : 'no');
  let sw = 'not supported', ctl = 'no';
  try { if ('serviceWorker' in navigator) { const r = await navigator.serviceWorker.getRegistration(); sw = r ? (r.active ? 'active' : 'starting') : 'none'; ctl = yes(!!navigator.serviceWorker.controller); } } catch (e) { sw = 'error'; }
  let man = 'not found';
  try { const l = document.querySelector('link[rel=manifest]'); if (l) { const r = await fetch(l.href, { cache: 'no-store' }); man = r.ok ? 'loaded' : 'error ' + r.status; } } catch (e) { man = 'error'; }
  let related = 'unknown';
  try { if (navigator.getInstalledRelatedApps) related = String((await navigator.getInstalledRelatedApps()).length); } catch (e) {}
  const mode = ['standalone', 'minimal-ui', 'fullscreen', 'browser'].find((m) => matchMedia('(display-mode: ' + m + ')').matches) || 'unknown';
  const lines = [
    'Version: 8',
    'Address: ' + location.href,
    'Opened as: ' + mode,
    'Offline helper: ' + sw + ' (in control: ' + ctl + ')',
    'App details file: ' + man,
    'Ready to install: ' + yes(!!installEvt),
    'Browser: ' + navigator.userAgent
  ];
  ask('About this app', lines.join('\n'), 'Close').then(() => $('askP').removeAttribute('style'));
  $('askP').style.whiteSpace = 'pre-wrap'; $('askP').style.fontSize = '14px'; $('askP').style.overflowWrap = 'anywhere';
}

// ---------- installed app: offline support ----------
if (!window.claude && 'serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ---------- start ----------
(async () => {
  const saved = await DB.get('project');
  if (saved && saved.files) {
    try {
      const ch = await DB.get('changes');
      const p = { name: saved.name, scrivx: saved.scrivx, files: saved.files, zipList: saved.zipList, changes: ch && ch.changes instanceof Map ? ch.changes : new Map() };
      setupProject(p);
      P.sample = false;
      P.zipList = saved.zipList;
      dirty = !!(ch && ch.dirty);
      renderAll();
      const want = ch && ch.cur != null && items.has(ch.cur) ? ch.cur : null;
      const firstText = [...items.values()].find((e) => inDraft(e) && typeOf(e) === 'Text');
      select(want || (firstText ? idOf(firstText) : idOf(P.xml.querySelector('BinderItem'))), false);
      countDraft();
      return;
    } catch (e) { console.error(e); }
  }
  await adopt(sampleProject(), true);
})();
}
