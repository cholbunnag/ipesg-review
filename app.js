'use strict';
/* IPESG Review — offline PDF reader + assessment form. All data lives in this device's IndexedDB. */

pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

/* ---------------- helpers ---------------- */
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'html') el.innerHTML = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) { if (c == null || c === false) continue; el.append(c.nodeType ? c : document.createTextNode(c)); }
  return el;
}
const ICON = {
  x: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>',
  note: '<svg viewBox="0 0 24 24"><path d="M5 6h14M5 11h14M5 16h9"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
};
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const wordCount = s => (String(s || '').trim().match(/\S+/g) || []).length;
const isTouch = navigator.maxTouchPoints > 0;
let toastT;
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), ms); }
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = ts => ts ? new Date(ts).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';

/* ---------------- IndexedDB ---------------- */
let dbP;
function db() {
  if (!dbP) dbP = new Promise((res, rej) => {
    const r = indexedDB.open('ipesg-review', 1);
    r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('docs', { keyPath: 'id' }); d.createObjectStore('files'); };
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbP;
}
function tx(store, mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction(store, mode); const r = fn(t.objectStore(store)); let out;
    if (r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => res(out); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('aborted'));
  }));
}
const idb = {
  all: () => tx('docs', 'readonly', s => s.getAll()),
  put: d => tx('docs', 'readwrite', s => s.put(d)),
  del: id => tx('docs', 'readwrite', s => s.delete(id)),
  putFile: (id, buf) => tx('files', 'readwrite', s => s.put(buf, id)),
  getFile: id => tx('files', 'readonly', s => s.get(id)),
  delFile: id => tx('files', 'readwrite', s => s.delete(id)),
};

const pending = new Map(); let saveT;
function saveDoc(doc, touch = true) {
  if (touch) doc.updated = Date.now();
  pending.set(doc.id, doc); clearTimeout(saveT); saveT = setTimeout(flush, 350);
}
function flush() {
  clearTimeout(saveT);
  const list = [...pending.values()]; pending.clear();
  return Promise.all(list.map(d => idb.put(d).catch(e => { console.error(e); toast('⚠️ Could not save: ' + e.message, 5000); })));
}
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
window.addEventListener('pagehide', flush);

/* ---------------- preferences ---------------- */
const PREF_KEY = 'ipesg-prefs';
const prefs = Object.assign({ penColor: '#dc2626', hlColor: '#facc15', fingerDraw: true, fingerSet: false, zoom: 1, panelOpen: null }, (() => { try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; } })());
const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch {} };
const PEN_COLORS = ['#dc2626', '#2563eb', '#111827', '#16a34a'];
const HL_COLORS = ['#facc15', '#4ade80', '#f472b6', '#60a5fa'];

/* ---------------- assessment schema ---------------- */
const FIELDS = [
  { key: 'title', label: 'Article title / reference', type: 'line', help: 'Pre-filled from the PDF — edit so it matches the platform entry.' },
  { key: 'fullText', label: 'I have access to the full text.', type: 'choice', options: ['Yes', 'No'], req: true, col: 'I have access to the full text' },
  { key: 'relevant', label: 'This article is ‘Relevant’ for full text assessment.', type: 'choice', options: ['Yes', 'No'], req: true, col: 'Relevant for full text assessment' },
  { section: 'Method Assessment' },
  { key: 'methodGeneral', label: 'Method General', type: 'choice', options: ['Quantitative', 'Qualitative', 'Mixed Methods'], req: true, gated: true },
  { key: 'methodSpecific', label: 'Method specific', type: 'choice', stack: true, gated: true, req: true,
    options: ['Single case study', 'Smaller -n comparative case study (<=10)', 'Larger -n cross-case analysis (>10)', 'Survey'] },
  { section: 'Findings' },
  { key: 'countries', label: 'Country appear in the research', type: 'countries', gated: true, col: 'Country appear in the research' },
  { key: 'strength', label: 'Substantive (Concluding): Strength of evidence presented to support the findings in the publication.', type: 'choice',
    options: ['High', 'Moderate', 'Low', 'Insufficient'], req: true, gated: true, col: 'Strength of evidence' },
  { key: 'justification', label: 'Narrative justification for scoring the strength of evidence presented to support the findings of this publication', type: 'text', maxWords: 150, req: true, gated: true, col: 'Narrative justification for scoring the strength of evidence' },
  { key: 'uncertainty', label: 'Flagging uncertainty in the conducted assessment', type: 'text', maxWords: 150, gated: true,
    help: 'If you faced significant uncertainties when assessing this publication (e.g., about the main findings or how to relate them to the domain’s research questions), please specify them here.', col: 'Flagging uncertainty in the conducted assessment' },
  { key: 'remarks', label: 'Any additional remarks (optional)', type: 'text', help: 'Add any additional points that you think could be of value', col: 'Any additional remarks' },
];

function isFilled(v) { return Array.isArray(v) ? v.length > 0 : v != null && String(v).trim() !== ''; }
function gatedOut(a) { return a.fullText === 'No' || a.relevant === 'No'; }
function statusOf(doc) {
  const a = doc.assess || {};
  const touched = FIELDS.some(f => f.key && f.key !== 'title' && isFilled(a[f.key]));
  if (!touched) return 'Not started';
  if (a.fullText === 'No') return 'Complete';
  if (a.relevant === 'No' && isFilled(a.fullText)) return 'Complete';
  const ok = FIELDS.filter(f => f.req).every(f => isFilled(a[f.key]));
  const within = FIELDS.filter(f => f.maxWords).every(f => wordCount(a[f.key]) <= f.maxWords);
  return ok && within ? 'Complete' : 'In progress';
}
const pillClass = s => s === 'Complete' ? 'pill c' : s === 'In progress' ? 'pill ip' : 'pill';

const COUNTRIES = 'Afghanistan|Albania|Algeria|Andorra|Angola|Antigua and Barbuda|Argentina|Armenia|Australia|Austria|Azerbaijan|Bahamas|Bahrain|Bangladesh|Barbados|Belarus|Belgium|Belize|Benin|Bhutan|Bolivia|Bosnia and Herzegovina|Botswana|Brazil|Brunei|Bulgaria|Burkina Faso|Burundi|Cabo Verde|Cambodia|Cameroon|Canada|Central African Republic|Chad|Chile|China|Colombia|Comoros|Congo (Brazzaville)|Congo (DRC)|Costa Rica|Côte d’Ivoire|Croatia|Cuba|Cyprus|Czechia|Denmark|Djibouti|Dominica|Dominican Republic|Ecuador|Egypt|El Salvador|Equatorial Guinea|Eritrea|Estonia|Eswatini|Ethiopia|Fiji|Finland|France|Gabon|Gambia|Georgia|Germany|Ghana|Greece|Grenada|Guatemala|Guinea|Guinea-Bissau|Guyana|Haiti|Honduras|Hong Kong|Hungary|Iceland|India|Indonesia|Iran|Iraq|Ireland|Israel|Italy|Jamaica|Japan|Jordan|Kazakhstan|Kenya|Kiribati|Kosovo|Kuwait|Kyrgyzstan|Laos|Latvia|Lebanon|Lesotho|Liberia|Libya|Liechtenstein|Lithuania|Luxembourg|Madagascar|Malawi|Malaysia|Maldives|Mali|Malta|Marshall Islands|Mauritania|Mauritius|Mexico|Micronesia|Moldova|Monaco|Mongolia|Montenegro|Morocco|Mozambique|Myanmar|Namibia|Nauru|Nepal|Netherlands|New Zealand|Nicaragua|Niger|Nigeria|North Korea|North Macedonia|Norway|Oman|Pakistan|Palau|Palestine|Panama|Papua New Guinea|Paraguay|Peru|Philippines|Poland|Portugal|Qatar|Romania|Russia|Rwanda|Saint Kitts and Nevis|Saint Lucia|Saint Vincent and the Grenadines|Samoa|San Marino|Sao Tome and Principe|Saudi Arabia|Senegal|Serbia|Seychelles|Sierra Leone|Singapore|Slovakia|Slovenia|Solomon Islands|Somalia|South Africa|South Korea|South Sudan|Spain|Sri Lanka|Sudan|Suriname|Sweden|Switzerland|Syria|Taiwan|Tajikistan|Tanzania|Thailand|Timor-Leste|Togo|Tonga|Trinidad and Tobago|Tunisia|Türkiye|Turkmenistan|Tuvalu|Uganda|Ukraine|United Arab Emirates|United Kingdom|United States|Uruguay|Uzbekistan|Vanuatu|Vatican City|Venezuela|Vietnam|Yemen|Zambia|Zimbabwe|Global / multi-country|Not country-specific'.split('|');

/* ---------------- library ---------------- */
const S = { docs: [], filter: 'all', q: '' };
const sortDocs = () => S.docs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
function visibleDocs() {
  const q = S.q.trim().toLowerCase();
  return S.docs.filter(d => (S.filter === 'all' || statusOf(d) === S.filter) &&
    (!q || (d.assess?.title || '').toLowerCase().includes(q) || d.name.toLowerCase().includes(q)));
}
function renderLibrary() {
  const list = $('#doc-list'); list.innerHTML = '';
  const vis = visibleDocs();
  $('#empty').hidden = S.docs.length > 0;
  const done = S.docs.filter(d => statusOf(d) === 'Complete').length;
  const ip = S.docs.filter(d => statusOf(d) === 'In progress').length;
  $('#progress').hidden = !S.docs.length;
  $('#counts').textContent = `${done} of ${S.docs.length} complete · ${ip} in progress`;
  $('.progress-bar span').style.width = S.docs.length ? (100 * done / S.docs.length) + '%' : 0;
  vis.forEach(d => {
    const a = d.assess || {}; const st = statusOf(d);
    const chips = [];
    if (a.fullText === 'No') chips.push('No full text');
    if (a.relevant === 'No') chips.push('Not relevant');
    if (a.methodGeneral) chips.push(a.methodGeneral);
    if (a.methodSpecific) chips.push(a.methodSpecific.replace(/ \(.*\)/, ''));
    if (a.strength) chips.push('Evidence: ' + a.strength);
    if (a.countries?.length) chips.push(a.countries.slice(0, 3).join(', ') + (a.countries.length > 3 ? ' +' + (a.countries.length - 3) : ''));
    const annN = Object.values(d.annots || {}).reduce((n, l) => n + l.length, 0);
    list.append(h('li', { class: 'doc', onclick: () => openDoc(d.id) },
      h('div', { class: 'num' }, String(S.docs.indexOf(d) + 1)),
      h('div', { class: 'main' },
        h('div', { class: 't' }, a.title || d.name),
        h('div', { class: 's' }, `${d.name} · ${d.numPages || '?'} pp${annN ? ` · ${annN} annotation${annN > 1 ? 's' : ''}` : ''}${d.updated ? ' · edited ' + fmtDate(d.updated) : ''}`),
        h('div', { class: 'chips' }, h('span', { class: pillClass(st) }, st), chips.map(c => h('span', { class: 'chip' }, c)))),
      h('button', { class: 'btn icon ghost', 'aria-label': 'Delete', html: ICON.trash, onclick: e => { e.stopPropagation(); deleteDoc(d); } })));
  });
  if (S.docs.length && !vis.length) list.append(h('li', { class: 'empty' }, 'No articles match.'));
}

async function addFiles(files) {
  const pdfs = [...files].filter(f => f.type === 'application/pdf' || /\.pdf$/i.test(f.name));
  if (!pdfs.length) { toast('Please choose PDF files'); return; }
  let added = 0, skipped = 0;
  for (const f of pdfs) {
    if (S.docs.some(d => d.name === f.name && d.size === f.size)) { skipped++; continue; }
    toast(`Importing ${f.name}…`, 20000);
    try {
      const buf = await f.arrayBuffer();
      let title = '', numPages = 0;
      try {
        const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
        numPages = pdf.numPages;
        const meta = await pdf.getMetadata().catch(() => null);
        title = (meta?.info?.Title || '').replace(/^Microsoft (Word|PowerPoint) - /, '').trim();
        if (title.length < 6 || /^(untitled|document|\S+\.(docx?|pdf|indd))$/i.test(title)) title = '';
        pdf.destroy();
      } catch (e) { console.warn('metadata', e); }
      const id = uid();
      await idb.putFile(id, buf);
      const doc = { id, name: f.name, size: f.size, added: Date.now(), updated: 0, numPages, lastPage: 0,
        assess: { title: title || f.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' ') }, annots: {} };
      await idb.put(doc); S.docs.push(doc); added++;
    } catch (e) { console.error(e); toast(`⚠️ ${f.name}: ${e.message}`, 5000); }
  }
  sortDocs(); renderLibrary();
  toast(`Added ${added} PDF${added === 1 ? '' : 's'}${skipped ? ` · ${skipped} already in library` : ''}`);
}

function deleteDoc(d) {
  const st = statusOf(d);
  modal({
    title: 'Delete this article?',
    body: h('p', {}, `“${d.assess?.title || d.name}” and its ${st === 'Not started' ? '' : 'assessment and '}annotations will be removed from this iPad. This cannot be undone — export your spreadsheet first if you need it.`),
    buttons: [{ label: 'Cancel' }, { label: 'Delete', cls: 'btn danger', onClick: async () => {
      await idb.del(d.id); await idb.delFile(d.id); pending.delete(d.id);
      S.docs = S.docs.filter(x => x !== d); renderLibrary(); toast('Deleted');
    } }],
  });
}

/* ---------------- modal ---------------- */
function modal({ title, body, buttons = [{ label: 'OK' }] }) {
  const wrap = $('#modal-wrap'), m = $('#modal'); m.innerHTML = '';
  const close = () => { wrap.hidden = true; m.innerHTML = ''; };
  m.append(h('h2', {}, title));
  if (body) m.append(body);
  m.append(h('div', { class: 'modal-btns' }, buttons.map(b => h('button', { class: b.cls || 'btn', onclick: async () => {
    if (b.onClick) { const r = await b.onClick(); if (r === false) return; } close();
  } }, b.label))));
  wrap.hidden = false;
  wrap.onclick = e => { if (e.target === wrap) close(); };
  return close;
}

/* ---------------- export ---------------- */
const EXPORT_COLS = [
  ['No.', (d, i) => i + 1],
  ['File name', d => d.name],
  ['Article title / reference', d => d.assess?.title || ''],
  ...FIELDS.filter(f => f.key && f.key !== 'title').map(f => [f.col || f.label, d => {
    const v = d.assess?.[f.key]; return Array.isArray(v) ? v.join('; ') : (v || '');
  }]),
  ['Justification word count', d => wordCount(d.assess?.justification)],
  ['Uncertainty word count', d => wordCount(d.assess?.uncertainty)],
  ['Annotations', d => Object.values(d.annots || {}).reduce((n, l) => n + l.length, 0)],
  ['Status', d => statusOf(d)],
  ['Last edited', d => d.updated ? new Date(d.updated).toLocaleString('en-GB') : ''],
];
function exportRows() {
  return [EXPORT_COLS.map(c => c[0]), ...S.docs.map((d, i) => EXPORT_COLS.map(c => c[1](d, i)))];
}
async function saveFile(blob, name, { askFirst = false } = {}) {
  const file = new File([blob], name, { type: blob.type });
  const canShare = isTouch && navigator.canShare && navigator.canShare({ files: [file] });
  const download = () => {
    const a = h('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 5000);
  };
  const share = async () => {
    try { await navigator.share({ files: [file], title: name }); return true; }
    catch (e) { if (e.name === 'AbortError') return true; console.warn(e); return false; }
  };
  if (canShare && !askFirst && await share()) return;
  if (canShare) {
    // user activation may have expired (long export) — ask for a fresh tap
    modal({ title: 'File ready', body: h('p', {}, `${name} is ready. Choose “Save to Files”, AirDrop or Mail in the next sheet.`),
      buttons: [{ label: 'Cancel' }, { label: 'Save / Share…', cls: 'btn primary', onClick: async () => { if (!await share()) download(); } }] });
    return;
  }
  download();
}
async function exportXLSX() {
  await flush();
  if (!S.docs.length) return toast('Nothing to export yet');
  const ws = XLSX.utils.aoa_to_sheet(exportRows());
  ws['!cols'] = EXPORT_COLS.map(([n]) => ({ wch: /justification|uncertainty|remarks|title/i.test(n) && !/count/i.test(n) ? 60 : Math.max(10, Math.min(28, n.length + 2)) }));
  ws['!freeze'] = { xSplit: 0, ySplit: 1 };
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, ws, 'IPESG review');
  const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  saveFile(new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `IPESG-review-${today()}.xlsx`);
}
async function exportCSV() {
  await flush();
  if (!S.docs.length) return toast('Nothing to export yet');
  const esc = v => { const s = String(v ?? ''); return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const csv = '﻿' + exportRows().map(r => r.map(esc).join(',')).join('\r\n');
  saveFile(new Blob([csv], { type: 'text/csv;charset=utf-8' }), `IPESG-review-${today()}.csv`);
}
async function exportBackup() {
  await flush();
  const data = { app: 'ipesg-review', version: 1, exported: new Date().toISOString(),
    docs: S.docs.map(({ id, name, size, added, updated, numPages, lastPage, assess, annots }) => ({ id, name, size, added, updated, numPages, lastPage, assess, annots })) };
  saveFile(new Blob([JSON.stringify(data)], { type: 'application/json' }), `IPESG-backup-${today()}.json`);
}
function restoreBackup() {
  const inp = h('input', { type: 'file', accept: 'application/json,.json' });
  inp.onchange = async () => {
    const f = inp.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (data.app !== 'ipesg-review') throw new Error('Not an IPESG Review backup');
      let n = 0, miss = 0;
      for (const b of data.docs) {
        const d = S.docs.find(x => x.id === b.id) || S.docs.find(x => x.name === b.name && x.size === b.size);
        if (!d) { miss++; continue; }
        d.assess = b.assess || {}; d.annots = b.annots || {}; d.updated = b.updated; d.lastPage = b.lastPage || 0;
        saveDoc(d, false); n++;
      }
      await flush(); renderLibrary();
      toast(`Restored ${n} article${n === 1 ? '' : 's'}${miss ? ` · ${miss} skipped (add those PDFs first, then restore again)` : ''}`, 5000);
    } catch (e) { toast('⚠️ ' + e.message, 5000); }
  };
  inp.click();
}
async function moreMenu() {
  let usage = '';
  try { const e = await navigator.storage.estimate(); usage = `Storage used: ${(e.usage / 1048576).toFixed(1)} MB`; } catch {}
  let persisted = false; try { persisted = await navigator.storage.persisted(); } catch {}
  const close = modal({
    title: 'More',
    body: h('div', { class: 'menu-list' },
      h('button', { class: 'btn', onclick: () => { close(); exportBackup(); } }, 'Back up assessments & annotations (.json)'),
      h('button', { class: 'btn', onclick: () => { close(); restoreBackup(); } }, 'Restore from backup…'),
      h('p', { class: 'muted small' }, `${usage}${usage ? ' · ' : ''}${persisted ? 'Storage is protected from automatic clean-up.' : 'Tip: add this app to your Home Screen so iPadOS keeps its data.'}`),
      h('p', { class: 'muted small' }, 'PDFs, annotations and assessments are stored only on this device. Export the spreadsheet (or a backup) before deleting the app or clearing Safari data.')),
    buttons: [{ label: 'Close' }],
  });
}

/* ---------------- reader ---------------- */
const V = { doc: null, pdf: null, pages: [], undo: [], tool: 'read', active: null, pan: null, raf: 0, loadToken: 0, selRange: null };
const scroller = $('#scroller'), pagesEl = $('#pages');

const annotsOf = i => (V.doc.annots[i] ||= []);

async function openDoc(id) {
  const doc = S.docs.find(d => d.id === id); if (!doc) return;
  const token = ++V.loadToken;
  closePdf();
  V.doc = doc; V.undo = []; doc.annots ||= {}; doc.assess ||= {};
  $('#library').hidden = true; $('#reader').hidden = false;
  const wide = innerWidth >= 1000;
  setPanel(prefs.panelOpen == null ? wide : (wide ? prefs.panelOpen : false), false);
  updateHeader(); renderForm(); setTool(V.tool === 'note' || V.tool === 'erase' ? 'read' : V.tool);
  pagesEl.innerHTML = '<div class="muted" style="padding:40px">Loading…</div>';
  const buf = await idb.getFile(id);
  if (token !== V.loadToken) return;
  if (!buf) { pagesEl.innerHTML = '<div style="padding:40px">⚠️ The PDF file is missing on this device. Delete and re-add it.</div>'; return; }
  try {
    V.pdf = await pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
  } catch (e) { pagesEl.innerHTML = `<div style="padding:40px">⚠️ Could not open this PDF: ${e.message}</div>`; return; }
  if (token !== V.loadToken) return;
  pagesEl.innerHTML = '';
  V.pages = [];
  for (let i = 0; i < V.pdf.numPages; i++) {
    const page = await V.pdf.getPage(i + 1);
    if (token !== V.loadToken) return;
    const vp = page.getViewport({ scale: 1 });
    const el = h('div', { class: 'page', 'data-i': i });
    const pdfC = h('canvas', { class: 'pdf' }), tl = h('div', { class: 'textLayer' }), ink = h('canvas', { class: 'ink' }), notes = h('div', { class: 'notes' });
    el.append(pdfC, tl, ink, notes, h('div', { class: 'pno' }, String(i + 1)));
    pagesEl.append(el);
    const p = { i, page, vw: vp.width, vh: vp.height, el, pdfC, tl, ink, notes, W: 0, gen: 0, rendered: false, rendering: false, task: null };
    bindInk(p); V.pages.push(p);
    if (i === 0) layout();
  }
  if (doc.numPages !== V.pdf.numPages) { doc.numPages = V.pdf.numPages; saveDoc(doc, false); }
  layout();
  const lp = V.pages[Math.min(doc.lastPage || 0, V.pages.length - 1)];
  scroller.scrollTop = lp ? lp.el.offsetTop - 12 : 0;
  V.pages.forEach(renderNotes);
  updateVisible();
}
function closePdf() {
  V.pages.forEach(p => { try { p.task?.cancel(); } catch {} p.pdfC.width = p.pdfC.height = 0; p.ink.width = p.ink.height = 0; });
  V.pages = []; pagesEl.innerHTML = '';
  if (V.pdf) { V.pdf.destroy(); V.pdf = null; }
  hideSelPop();
}
function backToLibrary() {
  V.loadToken++; flush(); closePdf(); V.doc = null;
  $('#reader').hidden = true; $('#library').hidden = false; renderLibrary();
}
function stepDoc(dir) {
  const list = visibleDocs().length ? visibleDocs() : S.docs;
  let i = list.findIndex(d => d.id === V.doc.id);
  if (i < 0) i = S.docs.findIndex(d => d.id === V.doc.id);
  const next = list[i + dir];
  if (next) { flush(); openDoc(next.id); } else toast(dir > 0 ? 'This is the last article' : 'This is the first article');
}
function updateHeader() {
  const d = V.doc; if (!d) return;
  $('#doc-title').textContent = d.assess.title || d.name;
  $('#doc-file').textContent = d.name;
  const st = statusOf(d), pill = $('#doc-status'); pill.textContent = st; pill.className = pillClass(st);
}

/* layout & lazy rendering */
function baseWidth() { return Math.min(scroller.clientWidth - 32, 1100); }
function layout() {
  if (!V.pages.length) return;
  const anchor = currentPageFrac();
  const W = Math.round(baseWidth() * prefs.zoom);
  for (const p of V.pages) {
    if (p.W !== W) {
      p.W = W; p.gen++; try { p.task?.cancel(); } catch {}
      p.rendered = p.rendering = false;
      p.el.style.width = W + 'px'; p.el.style.height = Math.round(W * p.vh / p.vw) + 'px';
    }
  }
  $('#zoom-label').textContent = Math.round(prefs.zoom * 100) + '%';
  if (anchor) { const p = V.pages[anchor.i]; scroller.scrollTop = p.el.offsetTop + anchor.f * p.el.offsetHeight - scroller.clientHeight / 3; }
  updateVisible();
}
function currentPageFrac() {
  if (!V.pages.length || !V.pages[0].W) return null;
  const y = scroller.scrollTop + scroller.clientHeight / 3;
  for (const p of V.pages) { const t = p.el.offsetTop, b = t + p.el.offsetHeight + 14; if (y < b) return { i: p.i, f: Math.max(0, (y - t) / p.el.offsetHeight) }; }
  return { i: V.pages.length - 1, f: 1 };
}
let visT;
function updateVisible() {
  const top = scroller.scrollTop, bot = top + scroller.clientHeight;
  for (const p of V.pages) {
    const t = p.el.offsetTop, b = t + p.el.offsetHeight;
    if (b > top - 1200 && t < bot + 1200) renderPage(p);
    else if ((b < top - 5000 || t > bot + 5000) && (p.rendered || p.rendering)) unrenderPage(p);
  }
  const cur = currentPageFrac();
  if (cur && V.doc) {
    $('#page-ind').textContent = `${cur.i + 1} / ${V.pages.length}`;
    if (V.doc.lastPage !== cur.i) { V.doc.lastPage = cur.i; clearTimeout(visT); visT = setTimeout(() => V.doc && saveDoc(V.doc, false), 1500); }
  }
}
scroller.addEventListener('scroll', () => { if (!V.raf) V.raf = requestAnimationFrame(() => { V.raf = 0; updateVisible(); }); }, { passive: true });
new ResizeObserver(() => { if (V.pages.length && Math.round(baseWidth() * prefs.zoom) !== V.pages[0].W) layout(); }).observe(scroller);

const DPR = () => Math.min(window.devicePixelRatio || 1, 2);
async function renderPage(p) {
  if (p.rendered || p.rendering || !p.W) return;
  p.rendering = true; const g = p.gen;
  const scale = p.W / p.vw, vp = p.page.getViewport({ scale });
  let dpr = DPR(); const maxPx = 10e6;
  if (vp.width * vp.height * dpr * dpr > maxPx) dpr = Math.sqrt(maxPx / (vp.width * vp.height));
  // render into an offscreen canvas first so the old image stays visible while zooming
  const c = document.createElement('canvas'); c.width = Math.floor(vp.width * dpr); c.height = Math.floor(vp.height * dpr);
  try {
    p.task = p.page.render({ canvasContext: c.getContext('2d'), viewport: vp, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null });
    await p.task.promise;
  } catch (e) { if (g === p.gen) p.rendering = false; if (e?.name !== 'RenderingCancelledException') console.warn(e); return; }
  if (g !== p.gen) return;
  c.className = 'pdf'; p.pdfC.width = p.pdfC.height = 0; p.pdfC.replaceWith(c); p.pdfC = c;
  p.tl.innerHTML = ''; p.tl.style.setProperty('--scale-factor', scale);
  try { await pdfjsLib.renderTextLayer({ textContentSource: p.page.streamTextContent(), container: p.tl, viewport: vp }).promise; } catch (e) { console.warn('textlayer', e); }
  if (g !== p.gen) return;
  p.tl.append(h('div', { class: 'endOfContent' }));
  sizeInk(p); drawInk(p);
  p.rendered = true; p.rendering = false;
}
function unrenderPage(p) {
  p.gen++; try { p.task?.cancel(); } catch {}
  p.pdfC.width = p.pdfC.height = 0; p.ink.width = p.ink.height = 0; p.tl.innerHTML = '';
  p.rendered = p.rendering = false;
}

/* ink */
function sizeInk(p) { const d = DPR(); p.ink.width = Math.round(p.W * d); p.ink.height = Math.round(p.W * p.vh / p.vw * d); }
function drawInk(p, live) {
  const c = p.ink; if (!c.width) return;
  const ctx = c.getContext('2d'); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.clearRect(0, 0, c.width, c.height);
  for (const a of annotsOf(p.i)) drawAnnot(ctx, a, c.width, c.height);
  if (live) drawAnnot(ctx, live, c.width, c.height);
}
function drawAnnot(ctx, a, cw, ch) {
  if (a.type === 'rect') {
    ctx.globalAlpha = 0.4; ctx.fillStyle = a.color; ctx.beginPath();
    for (const r of a.rects) ctx.rect(r[0] * cw, r[1] * ch, r[2] * cw, r[3] * ch);
    ctx.fill(); ctx.globalAlpha = 1; return;
  }
  if (a.type !== 'stroke') return;
  const pts = a.pts; if (!pts.length) return;
  ctx.globalAlpha = a.tool === 'hl' ? 0.4 : 1;
  ctx.strokeStyle = a.color; ctx.lineWidth = a.w * cw; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.beginPath(); ctx.moveTo(pts[0][0] * cw, pts[0][1] * ch);
  if (pts.length === 1) ctx.lineTo(pts[0][0] * cw + 0.1, pts[0][1] * ch);
  for (let k = 1; k < pts.length - 1; k++) {
    const mx = (pts[k][0] + pts[k + 1][0]) / 2, my = (pts[k][1] + pts[k + 1][1]) / 2;
    ctx.quadraticCurveTo(pts[k][0] * cw, pts[k][1] * ch, mx * cw, my * ch);
  }
  if (pts.length > 1) { const l = pts[pts.length - 1]; ctx.lineTo(l[0] * cw, l[1] * ch); }
  ctx.stroke(); ctx.globalAlpha = 1;
}
function norm(e, p) {
  const r = p.ink.getBoundingClientRect();
  return [+((e.clientX - r.left) / r.width).toFixed(4), +((e.clientY - r.top) / r.height).toFixed(4)];
}
function pushUndo(i) { V.undo.push({ i, before: JSON.stringify(annotsOf(i)) }); if (V.undo.length > 100) V.undo.shift(); $('#btn-undo').disabled = false; }
function annotsChanged(p) { drawInk(p); renderNotes(p); saveDoc(V.doc); renderLibraryCountsLater(); }
let libT; function renderLibraryCountsLater() { clearTimeout(libT); libT = setTimeout(updateHeader, 300); }

function bindInk(p) {
  const c = p.ink;
  c.addEventListener('pointerdown', e => {
    if (V.tool === 'read') return;
    if (e.pointerType === 'pen' && !prefs.fingerSet && prefs.fingerDraw) {
      prefs.fingerDraw = false; savePrefs(); updateFingerBtn();
      toast('Apple Pencil detected — Pencil draws, finger scrolls. Change with the hand button.', 4500);
    }
    if (e.pointerType === 'touch' && !prefs.fingerDraw) {
      V.pan = { id: e.pointerId, x: e.clientX, y: e.clientY }; c.setPointerCapture(e.pointerId); return;
    }
    if (V.active) return;
    e.preventDefault(); c.setPointerCapture(e.pointerId);
    const pt = norm(e, p);
    if (V.tool === 'note') { addNote(p, pt); return; }
    if (V.tool === 'erase') { V.active = { id: e.pointerId, p, erase: true, before: JSON.stringify(annotsOf(p.i)), changed: false }; eraseAt(p, pt); return; }
    V.active = { id: e.pointerId, p, stroke: { type: 'stroke', tool: V.tool, color: V.tool === 'hl' ? prefs.hlColor : prefs.penColor, w: V.tool === 'hl' ? 0.02 : 0.0028, pts: [pt] } };
    drawInk(p, V.active.stroke);
  });
  c.addEventListener('pointermove', e => {
    if (V.pan && V.pan.id === e.pointerId) {
      scroller.scrollTop -= e.clientY - V.pan.y; scroller.scrollLeft -= e.clientX - V.pan.x; V.pan.x = e.clientX; V.pan.y = e.clientY; return;
    }
    const A = V.active; if (!A || A.id !== e.pointerId) return;
    e.preventDefault();
    const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of (evs.length ? evs : [e])) {
      const pt = norm(ev, p);
      if (A.erase) { eraseAt(p, pt); continue; }
      const l = A.stroke.pts[A.stroke.pts.length - 1];
      if (Math.abs(pt[0] - l[0]) + Math.abs(pt[1] - l[1]) > 0.0012) A.stroke.pts.push(pt);
    }
    if (!A.erase && !A.raf) A.raf = requestAnimationFrame(() => { A.raf = 0; if (V.active === A) drawInk(p, A.stroke); });
  });
  const end = e => {
    if (V.pan && V.pan.id === e.pointerId) { V.pan = null; return; }
    const A = V.active; if (!A || A.id !== e.pointerId) return;
    V.active = null;
    if (A.erase) { if (A.changed) { V.undo.push({ i: p.i, before: A.before }); $('#btn-undo').disabled = false; saveDoc(V.doc); updateHeader(); } return; }
    if (e.type === 'pointercancel' && A.stroke.pts.length < 3) { drawInk(p); return; }
    // highlighter: straighten mostly-horizontal strokes for a neat look
    const s = A.stroke;
    if (s.tool === 'hl' && s.pts.length > 2) {
      const a = s.pts[0], b = s.pts[s.pts.length - 1];
      const ys = s.pts.map(q => q[1]); const spread = Math.max(...ys) - Math.min(...ys);
      if (spread < 0.012 && Math.abs(b[0] - a[0]) > 0.02) { const y = +(ys.reduce((m, v) => m + v, 0) / ys.length).toFixed(4); s.pts = [[Math.min(a[0], b[0]), y], [Math.max(a[0], b[0]), y]]; }
    }
    pushUndo(p.i); annotsOf(p.i).push(s); annotsChanged(p);
  };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);
}
function eraseAt(p, [x, y]) {
  const list = annotsOf(p.i), ar = p.vh / p.vw, thr = 0.014;
  const keep = list.filter(a => {
    if (a.type === 'stroke') {
      const t = thr + a.w / 2;
      return !a.pts.some(q => Math.hypot(q[0] - x, (q[1] - y) * ar) < t);
    }
    if (a.type === 'rect') return !a.rects.some(r => x > r[0] - 0.005 && x < r[0] + r[2] + 0.005 && y > r[1] - 0.004 && y < r[1] + r[3] + 0.004);
    return true;
  });
  if (keep.length !== list.length) { V.doc.annots[p.i] = keep; V.active.changed = true; drawInk(p); }
}
function undo() {
  const u = V.undo.pop(); if (!u) return;
  V.doc.annots[u.i] = JSON.parse(u.before);
  const p = V.pages[u.i]; if (p) annotsChanged(p); else saveDoc(V.doc);
  $('#btn-undo').disabled = !V.undo.length;
}

/* sticky notes */
function renderNotes(p) {
  p.notes.innerHTML = '';
  annotsOf(p.i).filter(a => a.type === 'note').forEach(n => {
    p.notes.append(h('button', { class: 'note-pin', style: `left:${n.x * 100}%;top:${n.y * 100}%`, title: n.text, html: ICON.note,
      onclick: e => { e.stopPropagation(); editNote(p, n); } }));
  });
}
function addNote(p, [x, y]) {
  noteDialog('', text => { if (!text.trim()) return; pushUndo(p.i); annotsOf(p.i).push({ type: 'note', id: uid(), x, y, text }); annotsChanged(p); });
}
function editNote(p, n) {
  noteDialog(n.text, text => { pushUndo(p.i); n.text = text; annotsChanged(p); }, () => {
    pushUndo(p.i); V.doc.annots[p.i] = annotsOf(p.i).filter(a => a !== n); annotsChanged(p);
  });
}
function noteDialog(text, onSave, onDelete) {
  const ta = h('textarea', { placeholder: 'Type your note…' }); ta.value = text;
  modal({ title: onDelete ? 'Note' : 'New note', body: ta, buttons: [
    ...(onDelete ? [{ label: 'Delete', cls: 'btn danger', onClick: onDelete }] : []),
    { label: 'Cancel' }, { label: 'Save', cls: 'btn primary', onClick: () => onSave(ta.value) }] });
  setTimeout(() => ta.focus(), 60);
}

/* text selection → highlight / quote */
const selPop = $('#sel-pop');
function hideSelPop() { selPop.hidden = true; V.selRange = null; }
document.addEventListener('selectionchange', () => {
  if (!V.doc || V.tool !== 'read') return;
  const sel = getSelection();
  if (sel.rangeCount && !sel.isCollapsed && pagesEl.contains(sel.anchorNode) && sel.toString().trim()) {
    V.selRange = sel.getRangeAt(0).cloneRange(); selPop.hidden = false;
  } else setTimeout(() => { const s = getSelection(); if (!s.rangeCount || s.isCollapsed) selPop.hidden = true; }, 400);
});
selPop.addEventListener('pointerdown', e => e.preventDefault());
function selectionByPage() {
  const r = V.selRange; if (!r) return null;
  const by = new Map();
  for (const cr of r.getClientRects()) {
    if (cr.width < 1 || cr.height < 1) continue;
    const cx = cr.left + cr.width / 2, cy = cr.top + cr.height / 2;
    const p = V.pages.find(p => { const b = p.el.getBoundingClientRect(); return cx >= b.left && cx <= b.right && cy >= b.top && cy <= b.bottom; });
    if (!p) continue;
    const b = p.el.getBoundingClientRect();
    const rect = [(cr.left - b.left) / b.width, (cr.top - b.top) / b.height, cr.width / b.width, cr.height / b.height].map(v => +v.toFixed(4));
    if (!by.has(p)) by.set(p, []);
    by.get(p).push(rect);
  }
  return by;
}
$('#btn-sel-hl').addEventListener('click', () => {
  const by = selectionByPage(); if (!by || !by.size) return hideSelPop();
  for (const [p, rects] of by) { pushUndo(p.i); annotsOf(p.i).push({ type: 'rect', color: prefs.hlColor, rects, text: V.selRange.toString().slice(0, 2000) }); annotsChanged(p); }
  getSelection().removeAllRanges(); hideSelPop();
});
$('#btn-sel-quote').addEventListener('click', () => {
  if (!V.selRange) return;
  const by = selectionByPage(); const pg = by && by.size ? [...by.keys()][0].i + 1 : null;
  const q = V.selRange.toString().replace(/\s+/g, ' ').trim();
  const a = V.doc.assess; a.remarks = (a.remarks ? a.remarks.trimEnd() + '\n' : '') + `“${q}”${pg ? ` (p. ${pg})` : ''}`;
  saveDoc(V.doc); renderForm(); getSelection().removeAllRanges(); hideSelPop();
  setPanel(true); toast('Quote added to “Additional remarks”');
});

/* tools */
function setTool(t) {
  V.tool = t;
  $$('#tools button').forEach(b => b.classList.toggle('on', b.dataset.tool === t));
  $('#reader').classList.toggle('drawing', t !== 'read');
  if (t !== 'read') { getSelection().removeAllRanges(); hideSelPop(); }
  const colors = t === 'hl' ? HL_COLORS : t === 'pen' ? PEN_COLORS : null;
  const sw = $('#swatches'); sw.innerHTML = '';
  if (colors) colors.forEach(c => sw.append(h('button', { style: `background:${c}`, class: (t === 'hl' ? prefs.hlColor : prefs.penColor) === c ? 'on' : '', 'aria-label': 'Colour',
    onclick: () => { if (t === 'hl') prefs.hlColor = c; else prefs.penColor = c; savePrefs(); setTool(t); } })));
  if (t === 'read') sw.append(h('button', { style: `background:${prefs.hlColor}`, class: 'on', title: 'Colour used by “Highlight” on selected text',
    onclick: () => { const k = HL_COLORS.indexOf(prefs.hlColor); prefs.hlColor = HL_COLORS[(k + 1) % HL_COLORS.length]; savePrefs(); setTool(t); } }));
  $('#btn-finger').hidden = t === 'read';
}
function updateFingerBtn() {
  const b = $('#btn-finger'); b.classList.toggle('on', prefs.fingerDraw);
  $('#finger-label').textContent = prefs.fingerDraw ? 'Finger draws' : 'Pencil only';
}
function setPanel(open, remember = true) {
  $('#reader').classList.toggle('panel-closed', !open);
  if (remember && innerWidth >= 1000) { prefs.panelOpen = open; savePrefs(); }
}
function zoom(z) { prefs.zoom = Math.max(0.5, Math.min(3, Math.round(z * 100) / 100)); savePrefs(); layout(); }

/* annotated PDF export */
async function exportAnnotatedPdf() {
  const d = V.doc; await flush();
  toast('Preparing annotated PDF…', 20000);
  try {
    const { PDFDocument, rgb, StandardFonts, LineCapStyle, BlendMode } = PDFLib;
    const buf = await idb.getFile(d.id);
    const pdf = await PDFDocument.load(buf, { ignoreEncryption: true });
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const col = hex => { const n = parseInt(hex.slice(1), 16); return rgb((n >> 16 & 255) / 255, (n >> 8 & 255) / 255, (n & 255) / 255); };
    const safe = s => [...s].map(ch => { try { font.encodeText(ch); return ch; } catch { return ch === '“' || ch === '”' ? '"' : ch === '’' || ch === '‘' ? "'" : '?'; } }).join('');
    const pages = pdf.getPages();
    for (const [k, list] of Object.entries(d.annots || {})) {
      const page = pages[+k]; if (!page || !list.length) continue;
      const box = page.getCropBox(); const rot = ((page.getRotation().angle % 360) + 360) % 360;
      const dispW = rot % 180 ? box.height : box.width;
      const tp = (u, v) => {
        const { x: bx, y: by, width: bw, height: bh } = box;
        if (rot === 90) return [bx + v * bw, by + u * bh];
        if (rot === 180) return [bx + bw - u * bw, by + v * bh];
        if (rot === 270) return [bx + bw - v * bw, by + bh - u * bh];
        return [bx + u * bw, by + bh - v * bh];
      };
      const P = (u, v) => { const [x, y] = tp(u, v); return `${x.toFixed(2)} ${(-y).toFixed(2)}`; };
      for (const a of list) {
        if (a.type === 'stroke') {
          const pts = a.pts.length === 1 ? [a.pts[0], [a.pts[0][0] + 0.0005, a.pts[0][1]]] : a.pts;
          page.drawSvgPath('M ' + pts.map(q => P(q[0], q[1])).join(' L '), { x: 0, y: 0, borderColor: col(a.color), borderWidth: a.w * dispW,
            borderOpacity: a.tool === 'hl' ? 0.4 : 1, borderLineCap: LineCapStyle.Round, blendMode: a.tool === 'hl' ? BlendMode.Multiply : undefined });
        } else if (a.type === 'rect') {
          for (const r of a.rects) {
            const path = `M ${P(r[0], r[1])} L ${P(r[0] + r[2], r[1])} L ${P(r[0] + r[2], r[1] + r[3])} L ${P(r[0], r[1] + r[3])} Z`;
            page.drawSvgPath(path, { x: 0, y: 0, color: col(a.color), opacity: 0.4, blendMode: BlendMode.Multiply });
          }
        } else if (a.type === 'note') {
          const [x, y] = tp(a.x, a.y); const size = 8, maxW = 170, lh = 10;
          const words = safe(a.text).split(/\s+/); const lines = []; let cur = '';
          for (const w of words) { const t = cur ? cur + ' ' + w : w; if (font.widthOfTextAtSize(t, size) > maxW && cur) { lines.push(cur); cur = w; } else cur = t; }
          if (cur) lines.push(cur);
          const hgt = lines.length * lh + 8;
          const bx = Math.min(x, box.x + box.width - maxW - 10), byy = Math.max(y - hgt, box.y + 2);
          page.drawRectangle({ x: bx, y: byy, width: maxW + 8, height: hgt, color: rgb(1, 0.95, 0.55), borderColor: rgb(0.8, 0.6, 0.05), borderWidth: 0.6, opacity: 0.95 });
          lines.forEach((l, j) => page.drawText(l, { x: bx + 4, y: byy + hgt - 4 - size - j * lh, size, font, color: rgb(0.25, 0.2, 0.05) }));
        }
      }
    }
    const bytes = await pdf.save();
    toast('Annotated PDF ready', 1500);
    saveFile(new Blob([bytes], { type: 'application/pdf' }), d.name.replace(/\.pdf$/i, '') + ' (annotated).pdf', { askFirst: true });
  } catch (e) { console.error(e); toast('⚠️ Could not export PDF: ' + e.message, 5000); }
}

/* ---------------- assessment form ---------------- */
function renderForm() {
  const form = $('#form'), a = V.doc.assess; form.innerHTML = '';
  const skip = gatedOut(a);
  const change = (key, val) => {
    a[key] = val; saveDoc(V.doc); updateHeader();
    if (key === 'fullText' || key === 'relevant' || key === 'title') renderForm();
  };
  for (const f of FIELDS) {
    if (f.section) { form.append(h('div', { class: 'sect' + (skip ? ' dim' : '') }, f.section)); continue; }
    const fld = h('div', { class: 'fld' + (f.gated && skip ? ' dim' : '') });
    fld.append(h('label', { class: 'lbl' }, f.label, f.req ? h('span', { class: 'req', title: 'Required' }, '*') : null));
    if (f.help) fld.append(h('div', { class: 'help' }, f.help));
    if (f.type === 'choice') {
      const box = h('div', { class: 'opts' + (f.stack ? ' stack' : '') });
      f.options.forEach(o => box.append(h('button', { type: 'button', class: `opt ${f.key === 'strength' ? 'strength-' + o : ''} ${a[f.key] === o ? 'on' : ''}`,
        onclick: () => {
          change(f.key, a[f.key] === o ? '' : o);
          $$('.opt', box).forEach(b => b.classList.toggle('on', b.textContent === a[f.key]));
        } }, o)));
      fld.append(box);
    } else if (f.type === 'line') {
      const inp = h('input', { type: 'text' }); inp.value = a[f.key] || '';
      inp.addEventListener('input', () => { a[f.key] = inp.value; saveDoc(V.doc); updateHeader(); });
      fld.append(inp);
    } else if (f.type === 'text') {
      const ta = h('textarea', { rows: 5 }); ta.value = a[f.key] || '';
      const wc = h('div', { class: 'wc' });
      const upd = () => { const n = wordCount(ta.value); wc.textContent = f.maxWords ? `${n} / ${f.maxWords} words${n > f.maxWords ? ' — please shorten' : ''}` : `${n} words`; wc.classList.toggle('over', !!f.maxWords && n > f.maxWords); };
      const grow = () => { ta.style.height = 'auto'; ta.style.height = Math.max(110, ta.scrollHeight + 2) + 'px'; };
      ta.addEventListener('input', () => { a[f.key] = ta.value; upd(); grow(); saveDoc(V.doc); updateHeader(); });
      upd(); fld.append(ta, wc); requestAnimationFrame(grow);
    } else if (f.type === 'countries') {
      const list = a.countries ||= [];
      const inp = h('input', { type: 'text', list: 'country-list', placeholder: 'Type a country, then Add', enterkeyhint: 'done' });
      const tags = h('div', { class: 'tags' });
      const drawTags = () => { tags.innerHTML = ''; list.forEach((c, i) => tags.append(h('span', { class: 'tag' }, c,
        h('button', { type: 'button', 'aria-label': 'Remove ' + c, html: ICON.x, onclick: () => { list.splice(i, 1); drawTags(); saveDoc(V.doc); updateHeader(); } })))); };
      const add = () => {
        inp.value.split(/[,;]/).map(s => s.trim()).filter(Boolean).forEach(s => {
          const m = COUNTRIES.find(c => c.toLowerCase() === s.toLowerCase()) || s;
          if (!list.some(c => c.toLowerCase() === m.toLowerCase())) list.push(m);
        });
        inp.value = ''; drawTags(); saveDoc(V.doc); updateHeader();
      };
      inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); add(); } });
      inp.addEventListener('change', () => { if (COUNTRIES.some(c => c === inp.value)) add(); });
      fld.append(h('div', { class: 'country-row' }, inp, h('button', { type: 'button', class: 'btn', onclick: add }, 'Add')), tags);
      drawTags();
    }
    form.append(fld);
    if (f.key === 'relevant' && skip) form.append(h('div', { class: 'skip-note' },
      a.fullText === 'No' ? 'No full-text access — this article counts as complete. The remaining fields are optional.' : 'Marked not relevant — this article counts as complete. The remaining fields are optional.'));
  }
  form.append(h('div', { class: 'muted small', style: 'padding:14px 0' }, 'Saved automatically on this device. Fields marked * are needed for “Complete”.'));
}

/* ---------------- wiring ---------------- */
document.body.append(h('datalist', { id: 'country-list' }, COUNTRIES.map(c => h('option', { value: c }))));
$('#file-input').addEventListener('change', e => { addFiles(e.target.files); e.target.value = ''; });
$('#btn-xlsx').onclick = exportXLSX;
$('#btn-csv').onclick = exportCSV;
$('#btn-more').onclick = moreMenu;
$('#search').addEventListener('input', e => { S.q = e.target.value; renderLibrary(); });
$$('#filter button').forEach(b => b.onclick = () => { S.filter = b.dataset.f; $$('#filter button').forEach(x => x.classList.toggle('on', x === b)); renderLibrary(); });
$('#btn-back').onclick = backToLibrary;
$('#btn-prev').onclick = () => stepDoc(-1);
$('#btn-next').onclick = () => stepDoc(1);
$('#btn-panel').onclick = () => setPanel($('#reader').classList.contains('panel-closed'));
$('#btn-panel-close').onclick = () => setPanel(false);
$$('#tools button').forEach(b => b.onclick = () => setTool(b.dataset.tool));
$('#btn-undo').onclick = undo; $('#btn-undo').disabled = true;
$('#btn-finger').onclick = () => { prefs.fingerDraw = !prefs.fingerDraw; prefs.fingerSet = true; savePrefs(); updateFingerBtn(); toast(prefs.fingerDraw ? 'Finger and Pencil both draw' : 'Pencil draws, finger scrolls'); };
$('#btn-zin').onclick = () => zoom(prefs.zoom + 0.25);
$('#btn-zout').onclick = () => zoom(prefs.zoom - 0.25);
$('#btn-zfit').onclick = () => zoom(1);
$('#btn-pdf').onclick = exportAnnotatedPdf;
document.addEventListener('keydown', e => {
  if (!V.doc || /INPUT|TEXTAREA/.test(document.activeElement?.tagName)) return;
  if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); undo(); }
});
// drag & drop (desktop)
let dragN = 0;
addEventListener('dragenter', e => { if (e.dataTransfer?.types?.includes('Files')) { dragN++; $('#drop-hint').hidden = false; } });
addEventListener('dragleave', () => { if (--dragN <= 0) { dragN = 0; $('#drop-hint').hidden = true; } });
addEventListener('dragover', e => e.preventDefault());
addEventListener('drop', e => { e.preventDefault(); dragN = 0; $('#drop-hint').hidden = true; if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

/* ---------------- offline / start ---------------- */
async function setupOffline() {
  const el = $('#offline-status');
  if (!('serviceWorker' in navigator) || !isSecureContext) { el.textContent = 'Offline mode unavailable here — open from the web address'; return; }
  try {
    await navigator.serviceWorker.register('sw.js');
    await navigator.serviceWorker.ready;
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    el.textContent = standalone ? '✓ Ready to work offline' : '✓ Ready offline · Share → Add to Home Screen';
  } catch (e) { el.textContent = 'Offline setup failed: ' + e.message; }
  try { if (navigator.storage?.persist) await navigator.storage.persist(); } catch {}
}
(async function start() {
  updateFingerBtn(); setTool('read');
  try { S.docs = await idb.all(); } catch (e) { toast('⚠️ Storage unavailable: ' + e.message, 6000); }
  sortDocs(); renderLibrary(); setupOffline();
})();
