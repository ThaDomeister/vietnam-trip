(() => {
'use strict';
const CFG = window.TRIP_CONFIG || {};
const ROOT = document.getElementById('root');
const TZN = CFG.timeZone || 'Asia/Ho_Chi_Minh';
const CODEK = 'trip-code', POSK = 'trip-pos', VIEWK = 'trip-view';

let S = null, version = 0, code = '', gateErr = '', gateBusy = false;
let viewDoc = null, lockY = 0, locked = false, sheet = null, delArm = false, toastT = 0, upT = null;
let saving = false, saveAgain = false;
let first = '', last = '', today = '', inTrip = false;

/* ---------- server ---------- */
const configured = () => /^https:\/\//.test(CFG.supabaseUrl || '') && !/YOUR-PROJECT/.test(CFG.supabaseUrl) && CFG.supabaseAnonKey && !/PASTE-YOUR/.test(CFG.supabaseAnonKey);
async function rpc(fn, args) {
  const key = CFG.supabaseAnonKey, h = {'Content-Type':'application/json', apikey:key};
  if (/^eyJ/.test(key)) h.Authorization = 'Bearer ' + key;
  const r = await fetch(String(CFG.supabaseUrl).replace(/\/+$/, '') + '/rest/v1/rpc/' + fn, {method:'POST', headers:h, body:JSON.stringify(args)});
  if (!r.ok) throw new Error('http_' + r.status);
  return r.json();
}
function norm(d) {
  d = d && typeof d === 'object' ? d : {};
  ['stays', 'legs', 'days', 'photos', 'todos'].forEach(k => { if (!Array.isArray(d[k])) d[k] = []; });
  d.days.forEach(x => { if (!Array.isArray(x.items)) x.items = []; });
  d.days.sort((a, b) => a.date.localeCompare(b.date));
  if (!d.title) d.title = 'Our trip';
  if (!d.home) d.home = 'Home';
  return d;
}
function calc() {
  today = new Date().toLocaleDateString('en-CA', {timeZone:TZN});
  first = S.days[0] ? S.days[0].date : today; last = S.days.length ? S.days[S.days.length - 1].date : today;
  inTrip = !!S.days.length && today >= first && today <= last;
  document.title = S.title;
}
const errMsg = e => ({bad_code:"That passcode didn't work.", too_many_tries:'Too many wrong tries. Wait 15 minutes and try again.', no_passcode_set:"The passcode hasn't been set up yet."}[e] || "Couldn't reach the trip. Check your connection and try again.");
async function unlock(c) {
  gateBusy = true; gateErr = ''; render();
  try {
    const r = await rpc('get_trip', {p_code:c});
    if (!r.ok) { gateErr = errMsg(r.error); if (r.error === 'bad_code') localStorage.removeItem(CODEK); }
    else { code = c; localStorage.setItem(CODEK, c); S = norm(r.data); version = r.version; startAt(); }
  } catch (e) { gateErr = errMsg(); }
  gateBusy = false; render();
  if (S && tab() === 'transport') setTimeout(scrollToNextLeg, 30);
}
function lockOut(msg) { S = null; code = ''; localStorage.removeItem(CODEK); gateErr = msg || ''; sheet = null; viewDoc = null; gal = null; setLock(false); render(); }

async function save() {
  if (pendDel) { clearTimeout(pendDel.t); pendDel = null; }
  if (saving) { saveAgain = true; return; }
  saving = true; toast('Saving…', 20000);
  try {
    const r = await rpc('save_trip', {p_code:code, p_data:S, p_version:version});
    if (r.ok) { version = r.version; if (!saveAgain) toast('Saved'); }
    else if (r.error === 'conflict') {
      saveAgain = false; S = norm(r.data); version = r.version; sheet = null; render();
      toast("Someone else saved at the same moment, so your last change didn't go through. This is the latest version, so please redo it.", 7000);
    } else if (r.error === 'bad_code') lockOut('The passcode has changed. Enter the new one.');
    else toast("Couldn't save (" + r.error + '). Try again.');
  } catch (e) { toast("Couldn't save. Check your connection and try again.", 5000); }
  saving = false;
  if (saveAgain) { saveAgain = false; save(); }
}
async function poll() {
  if (!S || document.hidden || saving || sheet || drag || pendDel || cm || gal != null || viewDoc || sw) return;
  try {
    const r = await rpc('trip_version', {p_code:code});
    if (!r.ok) { if (r.error === 'bad_code') lockOut('The passcode has changed. Enter the new one.'); return; }
    if (r.version === version) return;
    const g = await rpc('get_trip', {p_code:code});
    if (!g.ok || saving || sheet || drag || pendDel || cm || gal != null || viewDoc) return;
    S = norm(g.data); version = g.version; render(); toast('Updated with the latest changes');
  } catch (e) {}
}
setInterval(poll, 15000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

/* ---------- files ---------- */
const fileCache = new Map();
function fileUrl(id) {
  if (!fileCache.has(id)) {
    const p = rpc('get_file', {p_code:code, p_id:id}).then(r => {
      if (!r.ok) throw new Error(r.error);
      const bin = atob(r.b64), u8 = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
      return URL.createObjectURL(new Blob([u8], {type:r.ct}));
    });
    p.catch(() => fileCache.delete(id));
    fileCache.set(id, p);
  }
  return fileCache.get(id);
}
function hydrate(root) {
  (root || document).querySelectorAll('img[data-fid]').forEach(img => { if (!img.getAttribute('src')) fileUrl(img.dataset.fid).then(u => { img.src = u; }).catch(() => {}); });
  (root || document).querySelectorAll('a[data-fhref]').forEach(a => { fileUrl(a.dataset.fhref).then(u => { a.href = u; a.removeAttribute('aria-disabled'); }).catch(() => { a.textContent = "Couldn't load file"; }); });
}
const toB64 = blob => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1] || ''); fr.onerror = rej; fr.readAsDataURL(blob); });
async function shrink(f) {
  if (!/^image\/(jpeg|png|webp|heic|heif)/.test(f.type || '') || !window.createImageBitmap) return f;
  try {
    const bmp = await createImageBitmap(f), s = Math.min(1, 1800 / Math.max(bmp.width, bmp.height));
    if (s === 1 && f.size < 1.5e6) return f;
    const cv = document.createElement('canvas'); cv.width = Math.round(bmp.width * s); cv.height = Math.round(bmp.height * s);
    cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
    const b = await new Promise(r => cv.toBlob(r, 'image/jpeg', .82));
    return b && b.size < f.size ? b : f;
  } catch (e) { return f; }
}
async function uploadFile(f) {
  const b = await shrink(f), ct = b.type || f.type || '';
  if (!/^image\//.test(ct) && ct !== 'application/pdf') throw new Error('bad_type');
  if (b.size > 8 * 1024 * 1024) throw new Error('too_big');
  const r = await rpc('upload_file', {p_code:code, p_name:String(f.name || 'file').slice(0, 120), p_ct:ct, p_b64:await toB64(b)});
  if (!r.ok) throw new Error(r.error);
  return {id:r.id, ct:r.ct};
}
const dropFile = id => { if (id) rpc('delete_file', {p_code:code, p_id:id}).catch(() => {}); };

/* ---------- helpers ---------- */
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[c]));
const d0 = s => new Date(s + 'T00:00:00Z');
const fd = (s, o) => d0(s).toLocaleDateString('en-AU', Object.assign({timeZone:'UTC'}, o));
const wk = s => fd(s, {weekday:'short'});
const dm = s => fd(s, {day:'numeric', month:'short'});
const addDays = (s, n) => new Date(d0(s).getTime() + n * 864e5).toISOString().slice(0, 10);
const fmtT = t => String(t || '').replace(/\b(\d{1,2}):(\d{2})\b/g, (m, h, mm) => { h = +h; return (h % 12 || 12) + ':' + mm + ' ' + (h >= 12 ? 'pm' : 'am'); });
const maps = q => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(q);
const nights = (a, b) => Math.round((d0(b) - d0(a)) / 864e5);
const safeUrl = u => /^https:\/\//.test(u || '') ? u : '';
const stayOn = d => S.stays.find(s => s.inD <= d && d < s.outD);
const mins = t => { const m = /(\d{1,2}):(\d{2})/.exec(t || ''); return m ? +m[1] * 60 + +m[2] : null; };
const clockOf = v => { const m = /^\s*~?(\d{1,2}):(\d{2})\s*$/.exec(v || ''); return m ? m[1].padStart(2, '0') + ':' + m[2] : ''; };
const hhmm = m => String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
const short = s => String(s || '').replace(/\s*\(.*\)$/, '');
const lsGet = k => { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} };
const nowLocal = () => new Date().toLocaleString('sv-SE', {timeZone:TZN}).slice(0, 16).replace(' ', 'T');

const svg = (p, fill) => '<svg viewBox="0 0 24 24" ' + (fill ? 'fill="currentColor"' : 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"') + ' aria-hidden="true">' + p + '</svg>';
const I = {
  plane:svg('<path d="M21 15.5v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V8.5l-8 5v2l8-2.5V18l-2 1.5V21l3.5-1 3.5 1v-1.5L13 18v-5z"/>', 1),
  train:svg('<rect x="5" y="3" width="14" height="14" rx="3"/><path d="M5 11h14M9 21l-2-3M15 21l2-3"/>'),
  bus:svg('<rect x="4" y="3" width="16" height="15" rx="2.5"/><path d="M4 11h16M7 21v-3M17 21v-3"/>'),
  car:svg('<path d="M5 16l1.5-5.5A2 2 0 0 1 8.4 9h7.2a2 2 0 0 1 1.9 1.5L19 16"/><rect x="3" y="14" width="18" height="5" rx="1.5"/><path d="M6 19v2M18 19v2"/>'),
  boat:svg('<path d="M3 16l2 4h14l2-4z"/><path d="M12 4v12M12 5l6 8h-6"/>'),
  bike:svg('<circle cx="6" cy="17" r="3"/><circle cx="18" cy="17" r="3"/><path d="M6 17l4-7h5l3 7M10 10l-1-3H6M15 10l1-3h3"/>'),
  transfer:svg('<path d="M4 8h14l-4-4M20 16H6l4 4"/>'),
  img:svg('<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="2"/><path d="M21 17l-5-5-9 8"/>'),
  file:svg('<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>'),
  clip:svg('<path d="M21 11.5l-8.6 8.6a5 5 0 0 1-7.1-7.1l8.6-8.6a3.3 3.3 0 0 1 4.7 4.7l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9"/>'),
  link:svg('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  trash:svg('<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>'),
  pen:svg('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
  pin:svg('<path d="M12 2a7 7 0 0 0-7 7c0 5 7 13 7 13s7-8 7-13a7 7 0 0 0-7-7zm0 9.5A2.5 2.5 0 1 1 12 6a2.5 2.5 0 0 1 0 5.5z"/>', 1),
  bed:svg('<path d="M3 18V6M3 14h18v4M21 14v-2a3 3 0 0 0-3-3h-7v5"/><circle cx="7" cy="11" r="1.6"/>'),
  home:svg('<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/><path d="M10 20v-5h4v5"/>'),
  cal:svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
  check:svg('<path d="M5 12l5 5 9-10"/>'),
  plus:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
  star:'<svg viewBox="0 0 64 64" aria-hidden="true"><path d="M32 6l6.4 19.7H59L42.3 37.9l6.4 19.7L32 45.4 15.3 57.6l6.4-19.7L5 25.7h20.6z" fill="#ffcd00"/></svg>'
};
const ico = k => I[k === 'flight' ? 'plane' : k] || I.train;
const KINDS = [['flight', 'Flight'], ['train', 'Train'], ['bus', 'Bus'], ['car', 'Car / Grab / taxi'], ['bike', 'Motorbike'], ['boat', 'Boat'], ['transfer', 'Transfer']];
const kindName = k => (KINDS.find(x => x[0] === k) || [0, 'Train'])[1].split(' ')[0];
const isBig = l => l.k === 'flight' || !!l.big;

/* ---------- header ---------- */
const TRAIN = '<svg viewBox="0 0 96 26"><g class="spd"><path d="M30 10h10M34 15h9M28 20h8" stroke="#fff" stroke-width="2" stroke-linecap="round" opacity=".8"/></g>' +
  '<path d="M50 21c0-7 4-10 10-10h7l1 10z" fill="#fff"/><rect x="56" y="17" width="27" height="4" rx="2" fill="#fff"/><path d="M78 20l4-14h4l-2 14z" fill="#fff"/>' +
  '<path d="M84 18l2.5 4" stroke="#2a2f3a" stroke-width="2" stroke-linecap="round"/><circle cx="87" cy="8.5" r="1.4" fill="#ffcd00"/><rect x="54" y="9" width="14" height="3" rx="1.5" fill="#1b2a4a"/>' +
  '<path d="M64 11l8 1 3 6" fill="none" stroke="#1b2a4a" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M59 11.5l4-12.5h6l-1 12.5z" fill="#12a150"/>' +
  '<path d="M67.5 1l12.5 4.5" stroke="#12a150" stroke-width="3" stroke-linecap="round"/><path d="M79 4.5h8" stroke="#2a2f3a" stroke-width="2" stroke-linecap="round"/>' +
  '<circle cx="68" cy="-5" r="4.5" fill="#12a150"/><path d="M69.5 -6.5h3.5a2.5 2.5 0 0 1-1 3.5h-2.5z" fill="#1b2a4a"/>' +
  '<g fill="#2a2f3a"><circle cx="58" cy="22" r="4"/><circle cx="86" cy="22" r="4"/></g><g fill="#9aa3b5"><circle cx="58" cy="22" r="1.5"/><circle cx="86" cy="22" r="1.5"/></g></svg>';
const DECO = '<svg class="deco" viewBox="0 0 200 110" aria-hidden="true"><path class="dstar" d="M150 4l5 15.4h16.2l-13.1 9.5 5 15.4-13.1-9.5-13.1 9.5 5-15.4-13.1-9.5H145z" fill="#ffcd00"/>' +
  '<path d="M0 110 C20 60 30 58 40 110Z M30 110 C48 40 64 40 80 110Z M70 110 C84 70 96 66 108 110Z M100 110 C122 52 140 50 160 110Z M150 110 C166 76 180 74 200 110Z" fill="rgba(0,0,0,.16)"/></svg>';
const LOOK = (() => { const q = new URLSearchParams(location.search).get('look'); return /^[abc]$/.test(q || '') ? q : 'a'; })();
const tripMeta = () => S.days.length ? dm(first) + ' – ' + dm(last) + ' · ' + S.days.length + ' days' : 'Set your dates';
function countdown() {
  if (!S.days.length) return null;
  const firstCity = S.stays[0] ? S.stays[0].city : 'the first stop';
  if (today < first) { const n = nights(today, first); return {chip:n + (n === 1 ? ' day' : ' days') + ' to go', big:String(n), line:(n === 1 ? 'day' : 'days') + '<br>until ' + esc(firstCity)}; }
  if (inTrip) { const n = nights(first, today) + 1, st = stayOn(today); return {chip:'Day ' + n + ' of ' + S.days.length, big:'Day ' + n, line:'of ' + S.days.length + (st ? '<br>in ' + esc(st.city) : '')}; }
  return {chip:'Trip complete', big:'Done', line:'Welcome home'};
}
function route() {
  const stops = [{c:S.home, a:first, e:1}].concat(S.stays.map(s => ({c:s.city, a:s.inD, b:s.outD}))).concat([{c:S.home, a:last, e:1}]);
  const now = inTrip ? stayOn(today) : null;
  return '<div class="route">' + stops.map(s => '<button class="stop' + (s.e ? ' end' : '') + (now && now.inD === s.a && !s.e ? ' now' : '') + '" data-go="' + esc(s.a) + '"><i></i><b>' + esc(s.c) + '</b><span>' +
      esc(s.e ? dm(s.a) : nights(s.a, s.b) + (nights(s.a, s.b) === 1 ? ' night' : ' nights')) + '</span></button>').join('') +
    '<span class="rfill" aria-hidden="true"></span><span class="rtrain" aria-hidden="true">' + TRAIN + '</span></div>';
}
function header() {
  const cd = countdown();
  if (LOOK === 'b') return '<header class="top lookB">' + DECO + '<div class="wrap"><p class="eyebrow">' + esc(S.title) + '</p>' +
    (cd ? '<div class="cdbig"><b>' + esc(cd.big) + '</b><span>' + cd.line + '</span></div>' : '<h1>' + esc(S.title) + '</h1>') + route() + '</div></header>';
  if (LOOK === 'c') return '<header class="top lookC">' + DECO + '<div class="wrap"><div class="tbar"><span class="logo">' + I.star + '</span><button class="tedit2" data-tripedit>' + I.pen + '<span>Edit trip</span></button></div>' +
    '<h1>' + esc(S.title) + '</h1><p class="tmeta"><span>' + esc(tripMeta()) + '</span>' + (cd ? '<span class="cd">' + esc(cd.chip) + '</span>' : '') + '</p>' + route() + '</div></header>';
  return '<header class="top lookA">' + DECO + '<div class="wrap"><div class="ttl"><h1>' + esc(S.title) + '</h1><button class="tpen" data-tripedit aria-label="Edit trip name and dates">' + I.pen + '</button></div>' +
    '<p class="tmeta"><span>' + esc(tripMeta()) + '</span>' + (cd ? '<span class="cd">' + esc(cd.chip) + '</span>' : '') + '</p>' + route() + '</div></header>';
}
let trainShown = false;
function placeTrain() {
  const r = ROOT.querySelector('.route'), tr = r && r.querySelector('.rtrain'), fill = r && r.querySelector('.rfill');
  if (!tr) return;
  const stops = [...r.querySelectorAll('.stop')], xs = stops.map(s => s.offsetLeft + s.querySelector('i').offsetLeft + 9);
  const ms = s => Date.parse(s + 'Z'), now = ms(nowLocal());
  const tm = (v, pick, def) => { const p = String(v || '').split('–'); return clockOf(pick === 'last' ? p[p.length - 1] : p[0]) || def; };
  const fl = S.legs.filter(l => l.k === 'flight');
  const dep0 = fl[0] ? fl[0].date + 'T' + (clockOf(fl[0].dt) || '12:00') : first + 'T12:00';
  const lastF = fl[fl.length - 1], arrE = lastF ? (lastF.ad || lastF.date) + 'T' + (clockOf(lastF.at) || '12:00') : last + 'T12:00';
  const M = [[ms(dep0), xs[0]]];
  S.stays.forEach((s, k) => { M.push([ms(s.inD + 'T' + tm(s.inT, 'first', '16:00')), xs[k + 1]]); M.push([ms(s.outD + 'T' + tm(s.outT, 'last', '10:00')), xs[k + 1]]); });
  M.push([ms(arrE), xs[xs.length - 1]]);
  M.sort((p, q) => p[0] - q[0]);
  let x = xs[0];
  if (now >= M[M.length - 1][0]) x = M[M.length - 1][1];
  else for (let k = 0; k < M.length - 1; k++) { if (now >= M[k][0] && now < M[k + 1][0]) { const f = (now - M[k][0]) / ((M[k + 1][0] - M[k][0]) || 1); x = M[k][1] + (M[k + 1][1] - M[k][1]) * f; break; } }
  const go = () => { tr.style.transform = 'translateX(' + (x - 100) + 'px)'; fill.style.width = Math.max(0, x - xs[0]) + 'px'; };
  fill.style.left = xs[0] + 'px';
  if (!trainShown && !matchMedia('(prefers-reduced-motion: reduce)').matches) { trainShown = true; tr.style.transform = 'translateX(' + (xs[0] - 100) + 'px)'; fill.style.width = '0px'; requestAnimationFrame(() => requestAnimationFrame(() => { r.classList.add('anim'); go(); })); }
  else { trainShown = true; go(); }
  r.scrollLeft = now <= M[0][0] ? 0 : Math.max(0, x - r.clientWidth / 2);
}

/* ---------- itinerary ---------- */
let cur = 0, rafS = 0, resetY = false, resume = null;
let view = lsGet(VIEWK) === 'slots' ? 'slots' : 'ov';
function startAt() {
  calc();
  const ti = S.days.findIndex(d => d.date === today);
  cur = inTrip && ti >= 0 ? ti : today > last ? Math.max(0, S.days.length - 1) : 0;
  try { const p = JSON.parse(sessionStorage.getItem(POSK) || 'null'); if (p && Date.now() - p.t < 20 * 60 * 1000) resume = p; } catch (e) {}
  if (resume) { const ri = S.days.findIndex(d => d.date === resume.day); if (ri >= 0) cur = ri; }
}
const heading = d => { if (/→/.test(d.title || '')) return d.title; const st = stayOn(d.date); return d.title || (st ? st.city : wk(d.date) + ' ' + dm(d.date)); };
const subTitle = d => d.desc || '';
const travelLinks = d => S.legs.map((l, i) => [l, i]).filter(([l]) => l.date === d.date && isBig(l))
  .map(([l, i]) => '<a class="trv" href="#transport" data-leg="' + i + '">' + ico(l.k) + '<span>' + esc(l.k === 'flight' ? (l.no || 'Flight to ' + short(l.to)) : kindName(l.k) + ' to ' + short(l.to)) + '</span></a>').join('');
const opened = new Set();
const okey = (di, ii) => di + ':' + ii;
const CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
function more(it, di, ii) {
  const u = safeUrl(it.u), acts = [];
  if (it.p) acts.push('<a href="' + esc(maps(it.p)) + '" target="_blank" rel="noopener">Map</a>');
  if (u) acts.push('<a href="' + esc(u) + '" target="_blank" rel="noopener">Link</a>');
  acts.push('<button type="button" data-edit="item" data-d="' + di + '" data-i="' + ii + '">Edit</button>');
  return '<div class="more">' + (it.d ? '<p>' + esc(it.d) + '</p>' : '') + '<div class="acts">' + acts.join('') + '</div></div>';
}
const tParts = t => { const s = fmtT(t), m = /^(\d{1,2}:\d{2})\s*(am|pm)$/.exec(s); return m ? esc(m[1]) + '<small>' + m[2] + '</small>' : esc(s); };
function ovRow(it, di, ii) {
  const o = opened.has(okey(di, ii));
  return '<li class="ov2' + (o ? ' xp' : '') + '" data-tog="' + okey(di, ii) + '" role="button" tabindex="0" aria-expanded="' + o + '"><span class="t">' + tParts(it.t) + '</span><span class="n">' + esc(it.n) + '</span>' + CHEV + (o ? more(it, di, ii) : '') + '</li>';
}
const PARTS = [['Morning', 0, 720], ['Afternoon', 720, 1020], ['Evening', 1020, 1441]];
function dayBody(d, di) {
  if (!d.items.length) return '<div class="emptyd"><b>Free day</b><p>Nothing planned yet. Tap + to add something.</p></div>';
  if (view === 'slots') return timeline(d, di);
  const ord = d.items.map((it, ii) => ({it, ii, m:mins(it.t)})).sort((x, y) => (x.m ?? -1) - (y.m ?? -1) || x.ii - y.ii);
  const groups = [['Anytime', ord.filter(e => e.m == null)]].concat(PARTS.map(([lab, a, b]) => [lab, ord.filter(e => e.m != null && e.m >= a && e.m < b)]));
  return groups.filter(g => g[1].length).map(([lab, list]) => '<section class="part"><h3>' + lab + '</h3><ul class="rail">' + list.map(e => ovRow(e.it, di, e.ii)).join('') + '</ul></section>').join('');
}
function daySlide(di) {
  const d = S.days[di], v = view === 'slots', sub = subTitle(d), trv = travelLinks(d);
  return '<section class="slide' + (d.date === today ? ' today' : '') + '" data-di="' + di + '"><div class="wrap">' +
    '<header class="dhd"><div class="hrow"><h2 class="city edd" data-dayedit="' + di + '">' + esc(heading(d)) + '<span class="dpen">' + I.pen + '</span></h2>' +
    '<div class="seg" role="group" aria-label="Day view"><button data-view="ov" aria-pressed="' + !v + '">Overview</button><button data-view="slots" aria-pressed="' + v + '">Times</button></div></div>' +
    ((sub || trv) ? '<div class="subl">' + (sub ? '<span class="st2">' + esc(sub) + '</span>' : '') + trv + '</div>' : '') + '</header>' +
    '<div class="db">' + dayBody(d, di) + '</div></div></section>';
}
const APPROX = [[/breakfast/, 8], [/early/, 7], [/morn/, 9], [/midday|noon|lunch/, 12], [/arvo|afternoon/, 14], [/sunset|dusk/, 17], [/dinner/, 19], [/evening/, 18], [/night/, 21], [/late/, 22]];
const atMin = t => { const m = mins(t); if (m != null) return {m, ex:true}; const s = String(t || '').toLowerCase(); for (const [re, hr] of APPROX) if (re.test(s)) return {m:hr * 60, ex:false}; return null; };
const hrLab = x => { x = x % 24; return (x % 12 || 12) + (x < 12 ? ' am' : ' pm'); };
function tlCard(it, di, ii, a) {
  const o = opened.has(okey(di, ii));
  return '<div class="ti' + (a.ex ? '' : ' ap') + ' ed' + (o ? ' xp' : '') + '" data-tog="' + okey(di, ii) + '" data-d="' + di + '" data-i="' + ii + '" role="button" tabindex="0" aria-expanded="' + o + '"><div><span class="tt">' + esc(a.ex ? fmtT(it.t) : it.t) + '</span><span class="n">' + esc(it.n) + '</span></div>' + CHEV + (o ? more(it, di, ii) : '') + '</div>';
}
function timeline(d, di) {
  const ent = d.items.map((it, ii) => ({it, ii, a:atMin(it.t)}));
  const any = ent.filter(e => !e.a), timed = ent.filter(e => e.a).sort((x, y) => x.a.m - y.a.m || x.ii - y.ii);
  let h0 = 7, h1 = 22;
  timed.forEach(e => { const hr = Math.floor(e.a.m / 60); h0 = Math.min(h0, hr); h1 = Math.max(h1, hr); });
  const nowM = d.date === today ? mins(nowLocal().slice(11)) : null;
  let rows = '';
  for (let hr = h0; hr <= h1; hr++) {
    let inner = '', placed = nowM == null || Math.floor(nowM / 60) !== hr;
    timed.filter(e => Math.floor(e.a.m / 60) === hr).forEach(e => {
      if (!placed && e.a.m > nowM) { inner += '<div class="nowln"><span>Now</span></div>'; placed = true; }
      inner += tlCard(e.it, di, e.ii, e.a);
    });
    if (!placed) inner += '<div class="nowln"><span>Now</span></div>';
    rows += '<div class="hr' + (inner ? '' : ' e') + '" data-h="' + hr + '"><span class="hl">' + hrLab(hr) + '</span><div class="hc">' + inner + '</div></div>';
  }
  return (any.length ? '<div class="anyt"><b>Anytime</b>' + any.map(e => tlCard(e.it, di, e.ii, {ex:true})).join('') + '</div>' : '') + '<div class="tl">' + rows + '</div>';
}
function itinerary() {
  if (!S.days.length) return '<div class="wrap"><div class="emptyd"><b>No days yet</b><p>Tap Edit trip on Home to set the dates.</p></div></div>';
  const chips = S.days.map((d, i) => '<button class="chip' + (d.date === today ? ' today' : '') + (i === cur ? ' cur' : '') + '" data-go="' + esc(d.date) + '" aria-label="' + esc(fd(d.date, {weekday:'long', day:'numeric', month:'long'})) + '"><span class="wd">' + esc(wk(d.date)) + '</span><b>' + esc(fd(d.date, {day:'numeric'})) + '</b></button>').join('');
  return '<div class="strip"><div class="wrap in">' + chips + '</div></div><div class="car" id="car">' + S.days.map((_, i) => daySlide(i)).join('') + '</div>';
}
const carEl = () => document.getElementById('car');
function posNow() {
  const m = ROOT.querySelector('main'), c = carEl();
  return {tab:tab(), day:S && S.days[cur] && S.days[cur].date, my:m ? m.scrollTop : 0, sy:c && c.children[cur] ? c.children[cur].scrollTop : 0, t:Date.now()};
}
let posT = 0;
function savePos() { clearTimeout(posT); posT = setTimeout(() => { try { sessionStorage.setItem(POSK, JSON.stringify(posNow())); } catch (e) {} }, 120); }
function markStrip(smooth) {
  savePos();
  const strip = ROOT.querySelector('.strip .in'); if (!strip) return;
  const cs = strip.querySelectorAll('.chip');
  cs.forEach((c, i) => c.classList.toggle('cur', i === cur));
  const c = cs[cur];
  if (c) strip.scrollTo({left:strip.scrollLeft + c.getBoundingClientRect().left - strip.getBoundingClientRect().left - (strip.clientWidth - c.offsetWidth) / 2, behavior:smooth ? 'smooth' : 'auto'});
}
let carAnim = 0;
function go(i, smooth) {
  const c = carEl(); if (!c) return;
  cur = Math.max(0, Math.min(S.days.length - 1, i));
  const to = cur * c.clientWidth, from = c.scrollLeft;
  cancelAnimationFrame(carAnim); markStrip(smooth);
  if (!smooth || from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { c.scrollLeft = to; return; }
  const dur = Math.min(700, 320 + Math.abs(to - from) / c.clientWidth * 55), t0 = performance.now();
  c.style.scrollSnapType = 'none'; c.dataset.anim = '1';
  const ease = t => t < .5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  const step = now => {
    const t = Math.min(1, (now - t0) / dur);
    c.scrollLeft = from + (to - from) * ease(t);
    if (t < 1) carAnim = requestAnimationFrame(step); else { c.scrollLeft = to; c.style.scrollSnapType = ''; delete c.dataset.anim; }
  };
  carAnim = requestAnimationFrame(step);
}
function onCarScroll() {
  cancelAnimationFrame(rafS);
  rafS = requestAnimationFrame(() => { const c = carEl(); if (!c || !c.clientWidth || c.dataset.anim) return; const i = Math.round(c.scrollLeft / c.clientWidth); if (i !== cur) { cur = i; markStrip(true); } });
}

/* ---------- home ---------- */
function home() {
  const sec = (t, body) => '<section class="hsec"><h3>' + t + '</h3>' + body + '</section>';
  let plan = '<p class="empty">No days yet. Tap Edit trip to set the dates.</p>';
  if (S.days.length) {
    const ti = S.days.findIndex(d => d.date === today), gi = inTrip && ti >= 0 ? ti : today < first ? 0 : S.days.length - 1, d = S.days[gi];
    const items = d.items.slice().sort((x, y) => (mins(x.t) ?? -1) - (mins(y.t) ?? -1)), shown = items.slice(0, 5);
    plan = '<div class="hcard hday" data-go="' + esc(d.date) + '" role="button" tabindex="0"><div class="tday"><b>' + esc(dm(d.date)) + '</b><span>' + esc(wk(d.date)) + (today < first ? ' · first day' : '') + '</span></div>' +
      '<h2 class="hcity">' + esc(heading(d)) + '</h2>' + (subTitle(d) ? '<p class="st2">' + esc(subTitle(d)) + '</p>' : '') +
      (shown.length ? '<ul class="rail">' + shown.map(it => '<li class="ov2 static"><span class="t">' + tParts(it.t) + '</span><span class="n">' + esc(it.n) + '</span></li>').join('') + '</ul>' : '<p class="empty">Nothing planned yet.</p>') +
      '<span class="hlink">' + (items.length > shown.length ? (items.length - shown.length) + ' more · ' : '') + 'Open day →</span></div>';
  }
  const nl = nextLeg(), l = nl >= 0 ? S.legs[nl] : null;
  const legHtml = l ? '<div class="hcard hleg" data-leg="' + nl + '" role="button" tabindex="0"><div class="tday"><b>' + esc(dm(l.date)) + '</b><span>' + esc(wk(l.date)) + '</span></div>' + (isBig(l) ? bigCard(l, nl) : trainRow(l, nl)) + '</div>' : '';
  const s = S.stays.find(x => x.outD > today);
  const stayHtml = s ? '<a class="hcard hstay" href="#stays"><div class="sdate"><b>' + esc(dm(s.inD) + ' → ' + dm(s.outD)) + '</b><span>' + nights(s.inD, s.outD) + ' nights</span></div><h4>' + esc(s.city) + '</h4>' +
    (s.name ? '<div class="snm">' + esc(s.name) + '</div>' : '') +
    '<div class="stimes"><div><small>Check-in</small><b>' + esc(fmtT(String(s.inT || '').split('–')[0]) || '—') + '</b></div><div><small>Check-out</small><b>' + esc(fmtT(String(s.outT || '').split('–').pop()) || '—') + '</b></div></div></a>' : '';
  const trow = LOOK === 'b' ? '<button class="trow" data-tripedit><span><b>Trip details</b><small>' + esc(tripMeta()) + ' · from ' + esc(S.home) + '</small></span><em>Edit</em></button>' : '';
  return header() + '<div class="wrap home">' + trow + sec('Plan', plan) +
    (legHtml ? sec('Next trip', legHtml) : '') + (stayHtml ? sec('Where we’re staying', stayHtml) : '') +
    sec('Photos<button class="hadd" data-addph>+ Add</button>', photosHtml()) + '</div>';
}
let deckTop = 0;
function photosHtml() {
  const ph = S.photos.slice().reverse(), n = ph.length;
  if (deckTop >= n) deckTop = 0;
  if (!n) return '<div class="phempty">' + I.img + '<p>No photos yet. Add the first one and everyone in the group will see it.</p></div>';
  const ROT = [0, -5, 4, -2], cards = [];
  for (let k = Math.min(n, 4) - 1; k >= 0; k--) { const j = (deckTop + k) % n; cards.push('<div class="pcard' + (k === 0 ? ' top' : '') + '" data-pj="' + j + '" style="--r:' + ROT[k] + 'deg;--z:' + (10 - k) + '"><img data-fid="' + esc(ph[j].id) + '" alt="" draggable="false"></div>'); }
  return '<div class="pstack" id="pstack" role="button" tabindex="0" aria-label="Photos, swipe to see more">' + cards.join('') + '</div>';
}
let pdrag = null;
function wireDeck() {
  const st = document.getElementById('pstack'); if (!st) return;
  st.addEventListener('pointerdown', e => { const top = st.querySelector('.pcard.top'); if (!top || e.button > 0) return; pdrag = {top, x0:e.clientX, y0:e.clientY, dx:0, on:false}; });
}
addEventListener('pointermove', e => {
  if (!pdrag) return;
  const dx = e.clientX - pdrag.x0, dy = e.clientY - pdrag.y0;
  if (!pdrag.on) { if (Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy)) pdrag.on = true; else if (Math.abs(dy) > 10) { pdrag = null; return; } else return; }
  pdrag.dx = dx; pdrag.top.style.transition = 'none';
  pdrag.top.style.transform = 'translate(calc(-50% + ' + dx + 'px),-50%) rotate(' + (dx / 18) + 'deg)';
});
addEventListener('pointerup', () => {
  if (!pdrag) return;
  const d = pdrag; pdrag = null;
  if (!d.on) { gal = +d.top.dataset.pj; showGal(); return; }
  skipClick = true; setTimeout(() => { skipClick = false; }, 80);
  const n = S.photos.length; d.top.style.transition = '';
  if (Math.abs(d.dx) > 70 && n > 1) {
    d.top.style.transform = 'translate(calc(-50% + ' + (d.dx > 0 ? 420 : -420) + 'px),-50%) rotate(' + (d.dx > 0 ? 18 : -18) + 'deg)'; d.top.style.opacity = '0';
    setTimeout(() => { deckTop = d.dx < 0 ? (deckTop + 1) % n : (deckTop - 1 + n) % n; const s = document.getElementById('pstack'); if (s) { s.outerHTML = photosHtml(); wireDeck(); hydrate(); } }, 220);
  } else d.top.style.transform = '';
});
addEventListener('pointercancel', () => { if (pdrag) { pdrag.top.style.transform = ''; pdrag = null; } });
let gal = null;
function showGal() {
  const v = document.getElementById('vw'); if (!v) return;
  const ph = S.photos.slice().reverse();
  v.innerHTML = gal == null || !ph.length ? '' : '<div class="viewer gal"><div class="vbar"><b id="gcount">' + (gal + 1) + ' / ' + ph.length + '</b><button data-gclose>Close</button></div>' +
    '<div class="gtrack" id="gtrack">' + ph.map(p => '<div class="gslide"><img data-fid="' + esc(p.id) + '" alt=""></div>').join('') + '</div><div class="vfoot"><button data-gdel>Delete photo</button></div></div>';
  setLock(gal != null || !!sheet); hydrate(v);
  const tr = document.getElementById('gtrack');
  if (tr) { tr.scrollLeft = gal * tr.clientWidth; tr.addEventListener('scroll', () => { const n = Math.round(tr.scrollLeft / tr.clientWidth); if (n !== gal) { gal = n; const c = document.getElementById('gcount'); if (c) c.textContent = (n + 1) + ' / ' + S.photos.length; } }, {passive:true}); }
}

/* ---------- stays & transport ---------- */
function stays() {
  return '<div class="wrap"><div class="sec"><h2>Accommodation</h2></div>' + (S.stays.length ? '' : '<p class="empty">No stays yet. Tap + to add one.</p>') + '<ol class="srail">' +
    S.stays.map((s, i) => {
      const n = nights(s.inD, s.outD), now = inTrip && s.inD <= today && today < s.outD;
      const tin = fmtT(String(s.inT || '').split('–')[0]), tout = fmtT(String(s.outT || '').split('–').pop());
      return '<li class="sitem">' + swWrap('stay', i, '<article class="tk stay2" id="stay-' + i + '">' +
        '<div class="sdate"><b>' + esc(dm(s.inD) + ' → ' + dm(s.outD)) + '</b><span>' + (now ? '<i class="nxt">Tonight</i>' : '') + n + (n === 1 ? ' night' : ' nights') + '</span></div>' +
        '<h3 class="scity">' + esc(s.city) + '</h3>' + (s.name ? '<div class="snm">' + esc(s.name) + '</div>' : '') +
        (s.addr ? '<a class="sadr" href="' + esc(maps(s.addr)) + '" target="_blank" rel="noopener">' + I.pin + '<span>' + esc(s.addr) + '</span></a>' : '') +
        (s.note ? '<p class="snote">' + esc(s.note) + '</p>' : '') +
        '<div class="stimes"><div><small>Check-in</small><b>' + esc(tin || '—') + '</b></div><div><small>Check-out</small><b>' + esc(tout || '—') + '</b></div></div>' +
        docRow('stay', i) + '</article>') + '</li>';
    }).join('') + '</ol></div>';
}
const TZ = {SYD:11, MEL:11, BNE:10, SGN:7, DAD:7, HAN:7, CXR:7, PQC:7, HUI:7, SIN:8, KUL:8, BKK:7, DMK:7};
function legDur(l) {
  const a = mins(l.dt), b = mins(l.at);
  if (a == null || b == null) return '';
  let d = (b - (TZ[l.tc] ?? 7) * 60) - (a - (TZ[l.fc] ?? 7) * 60) + (l.ad && l.ad !== l.date ? nights(l.date, l.ad) * 1440 : 0);
  while (d <= 0) d += 1440;
  const hh = Math.floor(d / 60), mm = d % 60;
  return (hh ? hh + 'h' : '') + (mm ? (hh ? ' ' : '') + mm + 'm' : '');
}
const ownerOf = (k, i) => k === 'stay' ? S.stays[i] : S.legs[i];
function docRow(k, i) {
  const docs = (ownerOf(k, i) || {}).docs || [];
  if (!docs.length) return '';
  return '<div class="docs">' + docs.map((dc, j) => '<button class="doc" data-doc="' + k + ':' + i + ':' + j + '">' + (dc.url ? I.link : /^image\//.test(dc.ct || '') ? I.img : I.file) + '<span>' + esc(dc.name || 'Confirmation') + '</span></button>').join('') + '</div>';
}
const SWA = (k, i) => '<div class="swa"><button class="swt" data-att="' + k + ':' + i + '">' + I.clip + '<span>Attach</span></button><button class="swe" data-edit="' + k + '" data-i="' + i + '">' + I.pen + '<span>Edit</span></button><button class="swd" data-del="' + k + ':' + i + '">' + I.trash + '<span>Delete</span></button></div>';
const swWrap = (k, i, inner, cls) => '<div class="swr' + (cls ? ' ' + cls : '') + '" data-sw="' + k + ':' + i + '">' + SWA(k, i) + inner + '</div>';
const legEnd = l => (l.ad || l.date) + 'T' + (clockOf(l.at) || clockOf(l.dt) || '23:59');
const isPast = l => legEnd(l) < nowLocal();
const tbk = l => l.st === 'booked' ? '' : '<span class="tbk">To book</span>';
function bigCard(l, i) {
  const fl = l.k === 'flight', dur = legDur(l), nx = l.ad && l.ad !== l.date ? '<sup>+' + nights(l.date, l.ad) + '</sup>' : '';
  const a = fl ? (l.fc || short(l.from)) : short(l.from), b = fl ? (l.tc || short(l.to)) : short(l.to);
  const sub = [fl ? [l.carrier, l.no].filter(Boolean).join(' ') : (l.carrier || kindName(l.k)), fl && l.fc ? short(l.from) + ' → ' + short(l.to) : '', l.term].filter(Boolean).join(' · ');
  return '<article class="tk fly ' + (fl ? 'bk' : 'blt') + '" id="leg-' + i + '"><div class="fr">' +
    '<div class="fe"><b>' + esc(a) + '</b><span>' + (l.dt ? esc(fmtT(l.dt)) : 'TBC') + '</span></div>' +
    '<div class="fpath"><div class="fline"><i></i>' + ico(l.k) + '<i></i></div>' + (dur ? '<small>' + esc(dur) + '</small>' : '') + '</div>' +
    '<div class="fe r"><b>' + esc(b) + '</b><span>' + (l.at ? esc(fmtT(l.at)) : 'TBC') + nx + '</span></div></div>' +
    '<div class="bline">' + esc(sub) + tbk(l) + '</div>' + (l.note ? '<p class="lnote">' + esc(l.note) + '</p>' : '') + docRow('leg', i) + '</article>';
}
function trainRow(l, i) {
  const dur = legDur(l), sub = [l.carrier || kindName(l.k), dur, l.at ? 'arrive ' + fmtT(l.at) : ''].filter(Boolean).join(' · ');
  return '<article class="tk trn" id="leg-' + i + '"><div class="trw"><span class="trt">' + (l.dt ? esc(fmtT(l.dt)) : '<em>TBC</em>') + '</span><span class="tri">' + ico(l.k) + '</span>' +
    '<div class="trb"><b>' + esc(short(l.from) + ' → ' + short(l.to)) + tbk(l) + '</b>' + (sub ? '<small>' + esc(sub) + '</small>' : '') + (l.note ? '<small>' + esc(l.note) + '</small>' : '') + '</div></div>' + docRow('leg', i) + '</article>';
}
const nextLeg = () => S.legs.findIndex(l => !isPast(l));
function transport() {
  let out = '', lastD = '';
  S.legs.forEach((l, i) => {
    const past = isPast(l), big = isBig(l);
    if (l.date !== lastD) { out += '<div class="tday' + (past ? ' past' : '') + '"><b>' + esc(dm(l.date)) + '</b><span>' + esc(wk(l.date)) + '</span></div>'; lastD = l.date; }
    out += swWrap('leg', i, big ? bigCard(l, i) : trainRow(l, i), (big ? 'fw' : 'tw') + (past ? ' past' : ''));
  });
  return '<div class="wrap"><div class="sec"><h2>Getting around</h2></div>' + (out || '<p class="empty">No flights or transfers yet. Tap + to add one.</p>') + '</div>';
}
function scrollToNextLeg() {
  const n = nextLeg(); if (n <= 0) return;
  const el = document.getElementById('leg-' + n), w = el && el.closest('.swr'), dd = w && w.previousElementSibling;
  const tgt = dd && dd.classList.contains('tday') ? dd : w, m = ROOT.querySelector('main');
  if (tgt && m) m.scrollTop = Math.max(0, tgt.getBoundingClientRect().top - m.getBoundingClientRect().top + m.scrollTop - 16);
}
function viewerHtml() {
  const [k, i, j] = viewDoc, o = ownerOf(k, i), dc = o && (o.docs || [])[j];
  if (!dc) return '';
  const nm = esc(dc.name || 'Confirmation');
  let body;
  if (dc.url) { const u = safeUrl(dc.url); body = '<div class="vpdf">' + I.link + '<p>' + nm + '</p>' + (u ? '<a class="open" href="' + esc(u) + '" target="_blank" rel="noopener">Open link</a>' : '') + '</div>'; }
  else if (/^image\//.test(dc.ct || '')) body = '<img data-fid="' + esc(dc.id) + '" alt="' + nm + '">';
  else body = '<div class="vpdf">' + I.file + '<p>' + nm + '</p><a class="open" data-fhref="' + esc(dc.id) + '" aria-disabled="true" target="_blank" rel="noopener" download="' + nm + '">Open PDF</a></div>';
  return '<div class="viewer" id="viewer"><div class="vbar"><b>' + nm + '</b><button data-vclose>Close</button></div><div class="vbody">' + body + '</div><div class="vfoot"><button data-vdel>Remove</button></div></div>';
}
function setLock(on) {
  if (on === locked) return;
  locked = on; const b = document.body;
  if (on) { lockY = scrollY; b.style.position = 'fixed'; b.style.top = -lockY + 'px'; b.style.left = '0'; b.style.right = '0'; document.documentElement.classList.add('lock'); }
  else { b.style.position = ''; b.style.top = ''; b.style.left = ''; b.style.right = ''; document.documentElement.classList.remove('lock'); scrollTo(0, lockY); }
}
function showViewer() { const v = document.getElementById('vw'); if (v) { v.innerHTML = viewDoc ? viewerHtml() : ''; hydrate(v); } setLock(!!(viewDoc || sheet)); }
const TABS = [['home', 'Home', I.home], ['itinerary', 'Itinerary', I.cal], ['stays', 'Stays', I.bed], ['transport', 'Transport', I.plane]];
const tab = () => { const h = location.hash.slice(1) || (resume && resume.tab) || ''; return TABS.some(t => t[0] === h) ? h : 'home'; };

/* ---------- render ---------- */
function gate() {
  const msg = configured() ? '' : 'This app isn’t connected to its database yet. Fill in config.js (see the setup steps).';
  return '<div class="gate"><form id="gate" autocomplete="on">' + I.star + '<h1>Trip planner</h1><p>Enter the group passcode to open the trip.</p>' +
    '<input name="code" type="password" autocomplete="current-password" placeholder="Passcode" aria-label="Passcode" required' + (gateBusy ? ' disabled' : '') + '>' +
    '<button type="submit"' + (gateBusy || !configured() ? ' disabled' : '') + '>' + (gateBusy ? 'Opening…' : 'Open trip') + '</button><div class="err" role="alert">' + esc(msg || gateErr) + '</div></form></div>';
}
let lastTab = '';
function render() {
  if (!S) { ROOT.className = 'v-gate'; ROOT.innerHTML = '<main>' + gate() + '</main>'; const i = ROOT.querySelector('input'); if (i && !gateBusy) i.focus(); return; }
  calc();
  if (cur >= S.days.length) cur = Math.max(0, S.days.length - 1);
  const om = ROOT.querySelector('main'), keepM = om && lastTab === tab() ? om.scrollTop : 0;
  const t = tab(), c0 = carEl(), keepY = !resetY && c0 && c0.children[cur] ? c0.children[cur].scrollTop : 0; resetY = false;
  ROOT.className = 'v-' + t + (t === 'itinerary' ? ' one' : '');
  ROOT.innerHTML = '<main>' + (t === 'home' ? home() : t === 'stays' ? stays() : t === 'transport' ? transport() : itinerary()) + '</main>' +
    '<nav class="tabs"><div class="in">' + TABS.map(x => '<a href="#' + x[0] + '"' + (x[0] === t ? ' class="on" aria-current="page"' : '') + '>' + x[2] + '<span>' + esc(x[1]) + '</span></a>').join('') + '</div></nav>' +
    (t !== 'home' && (t !== 'itinerary' || S.days.length) ? '<button class="fab" data-fab aria-label="Add">' + I.plus + '</button>' : '') +
    '<div id="sh"></div><div id="vw"></div><input type="file" id="upf" accept="image/*,application/pdf" multiple hidden><input type="file" id="upph" accept="image/*" multiple hidden>';
  if (t === 'home') { placeTrain(); wireDeck(); }
  if (t === 'itinerary' && S.days.length) {
    const c = carEl(); c.scrollLeft = cur * c.clientWidth;
    if (c.children[cur]) c.children[cur].scrollTop = keepY;
    c.addEventListener('scroll', onCarScroll, {passive:true}); markStrip(false);
  }
  const nm = ROOT.querySelector('main'); if (nm && t !== 'itinerary') nm.scrollTop = keepM;
  lastTab = t; hydrate();
  if (sheet) showSheet();
  if (viewDoc) showViewer();
  if (gal != null) showGal();
}
function showSheet() { const s = document.getElementById('sh'); if (s) s.innerHTML = sheet ? sheetHtml() : ''; setLock(!!(sheet || viewDoc)); }
function closeSheet() { sheet = null; delArm = false; showSheet(); }

/* ---------- sheets ---------- */
const F = {
  item:[['t', 'Time', 'time'], ['n', 'What', 'text'], ['d', 'Details', 'textarea'], ['p', 'Map search', 'text', 'Place name or address'], ['u', 'Link', 'url', 'https://']],
  stay:[['city', 'City', 'text'], ['name', 'Place name', 'text'], ['addr', 'Address', 'textarea'], ['inD', 'Check-in date', 'date'], ['inT', 'Check-in time', 'text', '14:00'], ['outD', 'Check-out date', 'date'], ['outT', 'Check-out time', 'text', '11:00'], ['ref', 'Booking ref', 'text'], ['note', 'Notes', 'textarea']],
  leg:[['k', 'Type', 'select', KINDS], ['st', 'Status', 'select', [['todo', 'To book'], ['booked', 'Booked']]], ['big', 'Show as a big card', 'select', [['', 'Only for flights'], ['1', 'Yes, long trip']]], ['date', 'Date', 'date'], ['from', 'From', 'text'], ['fc', 'From airport code', 'text', 'SYD'], ['dt', 'Departs', 'text', '09:35'], ['to', 'To', 'text'], ['tc', 'To airport code', 'text', 'SGN'], ['at', 'Arrives', 'text', '16:40'], ['ad', 'Arrival date if next day', 'date'], ['carrier', 'Airline / company', 'text'], ['no', 'Flight or booking no.', 'text'], ['term', 'Terminal / pickup point', 'text'], ['ref', 'Booking ref', 'text'], ['note', 'Notes', 'textarea']],
  day:[['title', 'Title', 'text', 'e.g. Hoi An'], ['desc', 'Short description', 'text', 'e.g. Tailors and lantern boats']],
  trip:[['title', 'Trip name', 'text'], ['home', 'Home city', 'text', 'Sydney'], ['start', 'First day', 'date'], ['end', 'Last day', 'date']],
  todo:[['n', 'To do', 'text']]
};
function target() {
  const {kind, d, i} = sheet;
  if (kind === 'item') return i < 0 ? {} : S.days[d].items[i];
  if (kind === 'stay') return i < 0 ? {} : S.stays[i];
  if (kind === 'day') return S.days[d];
  if (kind === 'trip') return {title:S.title, home:S.home, start:first, end:last};
  if (kind === 'todo') return i < 0 ? {} : S.todos[i];
  return i < 0 ? {k:'train', st:'todo'} : S.legs[i];
}
function defTime() {
  const d = S.days[sheet.d], ms = (d ? d.items : []).map(it => mins(it.t)).filter(m => m != null);
  return ms.length ? hhmm(Math.min(1380, Math.max(...ms) + 60)) : '12:00';
}
const shell = (ttl, body, foot) => '<div class="sheet" id="sheet"><form id="sf" novalidate><div class="shd"><h3>' + esc(ttl) + '</h3><button type="button" class="xbtn" data-x="cancel">Close</button></div><div class="sbody">' + body + '</div>' + (foot || '') + '</form></div>';
const SAVEF = '<div class="sfoot btns"><button type="submit" class="pri">Save</button></div>';
function sheetHtml() {
  const {kind, d, i} = sheet;
  if (kind === 'attach') return shell('Add a confirmation', '<button type="button" class="upbig" data-up="' + sheet.ok + ':' + i + '">' + I.file + '<span>Upload a PDF or screenshot</span></button><div class="or">or save a link</div>' +
    '<label for="f-an">Name</label><input id="f-an" name="an" type="text" placeholder="e.g. Booking confirmation"><label for="f-au">Link</label><input id="f-au" name="au" type="url" inputmode="url" placeholder="https://">', '<div class="sfoot btns"><button type="submit" class="pri">Save link</button></div>');
  if (kind === 'iact') {
    const it = S.days[d] && S.days[d].items[i]; if (!it) return '';
    return shell(it.n, '<div class="iact"><button type="button" class="upbig" data-edit="item" data-d="' + d + '" data-i="' + i + '">' + I.pen + '<span>Edit</span></button><button type="button" class="upbig" data-x="del">' + I.trash + '<span>' + (delArm ? 'Tap again to delete' : 'Delete') + '</span></button></div>');
  }
  const o = target();
  const ttl = kind === 'item' ? (i < 0 ? 'Add to ' : 'Edit · ') + wk(S.days[d].date) + ' ' + dm(S.days[d].date) : kind === 'stay' ? (i < 0 ? 'Add a stay' : 'Edit ' + o.city) :
    kind === 'day' ? 'Edit ' + wk(o.date) + ' ' + dm(o.date) : kind === 'trip' ? 'Edit trip' : kind === 'todo' ? (i < 0 ? 'Add to the list' : 'Edit to do') : (i < 0 ? 'Add a trip' : 'Edit ' + (o.no || o.from + ' → ' + o.to));
  const fields = F[kind].map(([k, lab, type, ph]) => {
    const id = 'f-' + k, v = o[k] ?? '';
    let ctl;
    if (type === 'time') ctl = '<input id="f-t" name="t" type="time" step="300" value="' + esc(clockOf(v) || (i < 0 ? defTime() : '')) + '">' + (v && !clockOf(v) ? '<p class="hint">Was “' + esc(v) + '”. Clear the time to keep it as “Anytime”.</p>' : '');
    else if (type === 'textarea') ctl = '<textarea id="' + id + '" name="' + k + '">' + esc(v) + '</textarea>';
    else if (type === 'select') ctl = '<select id="' + id + '" name="' + k + '">' + ph.map(p => '<option value="' + p[0] + '"' + (p[0] === v ? ' selected' : '') + '>' + p[1] + '</option>').join('') + '</select>';
    else ctl = '<input id="' + id + '" name="' + k + '" type="' + type + '" value="' + esc(v) + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>';
    return '<label for="' + id + '">' + esc(lab) + '</label>' + ctl;
  }).join('');
  const extra = kind === 'item' && o.p ? '<a class="maplink" href="' + esc(maps(o.p)) + '" target="_blank" rel="noopener">Open in Google Maps</a>' :
    kind === 'day' ? '<p class="hint">Leave the title empty to use the city you’re staying in.</p>' :
    kind === 'trip' ? '<p class="hint">Changing the dates adds or removes days. Days that already have plans are kept.</p><button type="button" class="lout" data-logout>Forget the passcode on this device</button>' : '';
  const canDel = i >= 0 && kind !== 'day' && kind !== 'trip';
  return shell(ttl, fields + extra + (canDel ? '<button type="button" class="del" data-x="del">' + (delArm ? 'Tap again to delete' : 'Delete') + '</button>' : ''), SAVEF);
}
let cm = null, pendDel = null;
function openMenu(el, di, ii) {
  closeMenu();
  const it = S.days[di] && S.days[di].items[ii]; if (!it || !el) return;
  el.classList.add('lift');
  const m = document.createElement('div'); m.className = 'cmenu'; m.setAttribute('role', 'menu');
  m.innerHTML = '<button role="menuitem" data-cm="edit">' + I.pen + '<span>Edit</span></button><button role="menuitem" class="cdel" data-cm="del">' + I.trash + '<span>Delete</span></button>';
  const scrim = document.createElement('div'); scrim.className = 'cscrim';
  document.body.append(scrim, m);
  const r = el.getBoundingClientRect(), mh = m.offsetHeight, mw = m.offsetWidth, below = r.bottom + 8 + mh < innerHeight - 96;
  m.style.top = (below ? r.bottom + 8 : Math.max(12, r.top - mh - 8)) + 'px';
  m.style.left = Math.min(innerWidth - mw - 16, Math.max(16, r.right - mw)) + 'px';
  requestAnimationFrame(() => m.classList.add('in'));
  cm = {el, m, scrim, di, ii};
  const sl = el.closest('.slide') || ROOT.querySelector('main');
  if (sl) sl.addEventListener('scroll', () => closeMenu(), {once:true, passive:true});
}
function closeMenu() { if (!cm) return; const c = cm; cm = null; c.m.remove(); c.scrim.remove(); c.el.classList.remove('lift', 'drag'); c.el.style.transform = ''; }
function deleteItem(di, ii) {
  const d = S.days[di]; if (!d || !d.items[ii]) return;
  if (pendDel) { clearTimeout(pendDel.t); pendDel = null; save(); }
  const [it] = d.items.splice(ii, 1); opened.clear(); render();
  pendDel = {di, ii, it, t:setTimeout(() => { pendDel = null; save(); }, 4500)};
  const el = toastEl(); el.innerHTML = '<span>Activity deleted</span><button class="undo">Undo</button>';
  el.querySelector('.undo').addEventListener('click', () => {
    if (!pendDel) return;
    clearTimeout(pendDel.t); S.days[pendDel.di].items.splice(pendDel.ii, 0, pendDel.it); pendDel = null; el.remove(); render();
  });
  clearTimeout(toastT); toastT = setTimeout(() => el.remove(), 4500);
}
function toastEl() { let el = document.querySelector('.toast'); if (!el) { el = document.createElement('div'); el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); } return el; }
function toast(m, ms) { const el = toastEl(); el.textContent = m; clearTimeout(toastT); toastT = setTimeout(() => el.remove(), ms || 3000); }

function rebuildDays(start, end) {
  if (!start || !end || end < start || nights(start, end) > 120) { toast('Check the first and last day.'); return false; }
  const by = new Map(S.days.map(d => [d.date, d])), out = [];
  for (let x = start; x <= end; x = addDays(x, 1)) out.push(by.get(x) || {date:x, title:'', items:[]});
  const kept = S.days.filter(d => (d.date < start || d.date > end) && (d.items.length || d.desc));
  S.days = out.concat(kept).sort((a, b) => a.date.localeCompare(b.date));
  if (kept.length) toast('Kept ' + kept.length + ' day' + (kept.length > 1 ? 's' : '') + ' outside those dates because they have plans.', 5000);
  return true;
}
function commit(form) {
  const {kind, d, i} = sheet, o = {};
  if (kind === 'attach') {
    const u = safeUrl(form.elements.au.value.trim()), own = ownerOf(sheet.ok, i);
    if (!u) { toast('Paste a link starting with https://'); return; }
    let nm = form.elements.an.value.trim(); if (!nm) { try { nm = new URL(u).hostname.replace(/^www\./, ''); } catch (er) { nm = 'Link'; } }
    (own.docs = own.docs || []).push({url:u, name:nm.slice(0, 80)});
    sheet = null; setLock(false); render(); save(); return;
  }
  F[kind].forEach(([k]) => { const el = form.elements[k]; const v = el ? el.value.trim() : ''; if (v) o[k] = v; });
  if (kind === 'item') {
    if (!o.n) { toast('Add a “What” first.'); return; }
    const prev = i >= 0 ? S.days[d].items[i] : null;
    if (!o.t && prev && prev.t && !clockOf(prev.t) && !form.elements.t.value) o.t = prev.t;
    if (i < 0) S.days[d].items.push(o); else S.days[d].items[i] = o;
  } else if (kind === 'stay') {
    if (!o.city || !o.inD || !o.outD) { toast('City and both dates are needed.'); return; }
    if (o.outD <= o.inD) { toast('Check-out has to be after check-in.'); return; }
    if (i >= 0 && S.stays[i].docs) o.docs = S.stays[i].docs;
    if (i < 0) S.stays.push(o); else S.stays[i] = o;
    S.stays.sort((a, b) => a.inD.localeCompare(b.inD));
  } else if (kind === 'leg') {
    if (!o.date || !o.from || !o.to) { toast('Date, from and to are needed.'); return; }
    if (i >= 0 && S.legs[i].docs) o.docs = S.legs[i].docs;
    if (i < 0) S.legs.push(o); else S.legs[i] = o;
    const key = l => l.date + ' ' + ((/\d{1,2}:\d{2}/.exec(l.dt || '') || ['99:99'])[0]).padStart(5, '0');
    S.legs.sort((a, b) => key(a).localeCompare(key(b)));
  } else if (kind === 'day') {
    const day = S.days[d]; day.title = o.title || ''; day.desc = o.desc || '';
  } else if (kind === 'trip') {
    if (!rebuildDays(o.start, o.end)) return;
    S.title = o.title || S.title; S.home = o.home || S.home;
  } else if (kind === 'todo') {
    if (!o.n) { toast('Write something first.'); return; }
    if (i < 0) S.todos.push({n:o.n, done:false}); else S.todos[i].n = o.n;
  }
  sheet = null; setLock(false); render(); save();
}
function remove() {
  const {kind, d, i} = sheet;
  const ownDocs = kind === 'stay' ? S.stays[i].docs : kind === 'leg' ? S.legs[i].docs : null;
  if (kind === 'item' || kind === 'iact') { S.days[d].items.splice(i, 1); opened.clear(); }
  else if (kind === 'stay') S.stays.splice(i, 1);
  else if (kind === 'leg') S.legs.splice(i, 1);
  else if (kind === 'todo') S.todos.splice(i, 1);
  (ownDocs || []).forEach(dc => dropFile(dc.id));
  sheet = null; delArm = false; setLock(false); render(); save();
}

/* ---------- gestures ---------- */
let drag = null, holdT = 0, skipClick = false;
function minuteAt(y) {
  const rows = drag.tl.querySelectorAll('.hr'); let row = rows[0];
  rows.forEach(rw => { if (rw.getBoundingClientRect().top <= y) row = rw; });
  const rr = row.getBoundingClientRect(), f = Math.max(0, Math.min(1, (y - rr.top) / rr.height));
  return Math.max(0, Math.min(1425, +row.dataset.h * 60 + Math.round(f * 4) * 15));
}
function moveDrag(y) {
  if (!drag.moved && Math.abs(y - drag.y0) > 6) { drag.moved = true; if (cm) { const c = cm; cm = null; c.m.remove(); c.scrim.remove(); c.el.classList.remove('lift'); } }
  drag.y = y;
  drag.card.style.transform = 'translateY(' + (y - drag.y0 + drag.slide.scrollTop - drag.s0) + 'px)';
  drag.m = minuteAt(y - drag.off);
  const tt = drag.card.querySelector('.tt'); if (tt && drag.moved) tt.textContent = fmtT(hhmm(drag.m));
}
function dragLoop() {
  if (!drag) return;
  const top = drag.slide.getBoundingClientRect().top;
  if (drag.moved && drag.y < top + 50) drag.slide.scrollTop -= 10;
  else if (drag.moved && drag.y > innerHeight - 150) drag.slide.scrollTop += 10;
  moveDrag(drag.y); requestAnimationFrame(dragLoop);
}
function beginDrag(card, y) {
  const slide = card.closest('.slide'), tl = slide && slide.querySelector('.tl');
  if (!tl || !card.closest('.tl')) return;
  drag = {card, slide, tl, di:+card.dataset.d, ii:+card.dataset.i, y0:y, s0:slide.scrollTop, off:y - card.getBoundingClientRect().top, y, m:null, moved:false};
  card.classList.add('drag'); document.body.classList.add('dragging');
  try { navigator.vibrate && navigator.vibrate(12); } catch (e) {}
  moveDrag(y); requestAnimationFrame(dragLoop);
}
function endDrag(ok) {
  if (!drag) return;
  const d = drag; drag = null; document.body.classList.remove('dragging');
  skipClick = true; setTimeout(() => { skipClick = false; }, 80);
  const it = S.days[d.di].items[d.ii];
  if (ok && !d.moved && cm) { d.card.style.transform = ''; return; }
  if (ok && d.moved && d.m != null && it && clockOf(it.t) !== hhmm(d.m)) { it.t = hhmm(d.m); render(); save(); }
  else render();
}
function longPress(el, e, fire) {
  const x0 = e.clientX, y0 = e.clientY;
  clearTimeout(holdT);
  const off = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', up); };
  const mv = ev => { if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) { clearTimeout(holdT); el.classList.remove('press'); off(); } };
  const up = () => { clearTimeout(holdT); el.classList.remove('press'); off(); };
  el.classList.add('press');
  holdT = setTimeout(() => { off(); el.classList.remove('press'); skipClick = true; setTimeout(() => { skipClick = false; }, 400); fire(x0, y0); }, 420);
  addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', up);
}
ROOT.addEventListener('pointerdown', e => {
  if (!S || e.button > 0 || e.target.closest('a,button,.more')) return;
  const row = e.target.closest('.ov2[data-tog]');
  if (row) { longPress(row, e, () => { const [di, ii] = row.dataset.tog.split(':').map(Number); try { navigator.vibrate && navigator.vibrate(12); } catch (er) {} openMenu(row, di, ii); }); return; }
  const card = e.target.closest('.ti.ed');
  if (card && !drag) longPress(card, e, (x, y) => { beginDrag(card, y); openMenu(card, +card.dataset.d, +card.dataset.i); });
});
ROOT.addEventListener('contextmenu', e => { if (e.target.closest('.ov2,.ti')) e.preventDefault(); });
addEventListener('pointermove', e => { if (drag) moveDrag(e.clientY); });
addEventListener('pointerup', () => endDrag(true));
addEventListener('pointercancel', () => endDrag(false));
document.addEventListener('touchmove', e => { if (drag) e.preventDefault(); }, {passive:false});
let sw = null, swOpen = null, delKey = '';
function closeSw() {
  if (!swOpen) return;
  const c = swOpen.querySelector('.tk'); if (c) { c.style.transition = ''; c.style.transform = ''; }
  swOpen.classList.remove('swo'); swOpen = null; resetDel();
}
function resetDel() { delKey = ''; document.querySelectorAll('.swd.arm').forEach(b => { b.classList.remove('arm'); b.querySelector('span').textContent = 'Delete'; }); }
ROOT.addEventListener('pointerdown', e => {
  const wr = e.target.closest('.swr');
  if (swOpen && wr !== swOpen) closeSw();
  if (!wr || e.button > 0 || e.target.closest('button,a')) return;
  const aw = (wr.querySelector('.swa') || {}).offsetWidth || 216;
  sw = {wr, aw, card:wr.querySelector('.tk'), x0:e.clientX, y0:e.clientY, dx:0, base:wr === swOpen ? -aw : 0, on:false};
});
addEventListener('pointermove', e => {
  if (!sw) return;
  const dx = e.clientX - sw.x0, dy = e.clientY - sw.y0;
  if (!sw.on) {
    if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) { sw.on = true; sw.card.style.transition = 'none'; sw.wr.classList.add('swiping'); }
    else if (Math.abs(dy) > 10) { sw = null; return; } else return;
  }
  sw.dx = Math.max(-sw.aw - 24, Math.min(0, sw.base + dx));
  sw.card.style.transform = 'translateX(' + sw.dx + 'px)';
});
const swEnd = () => {
  if (!sw) return;
  const s = sw; sw = null; if (!s.on) return;
  s.card.style.transition = ''; s.wr.classList.remove('swiping');
  skipClick = true; setTimeout(() => { skipClick = false; }, 80);
  if (s.dx < -s.aw / 2) { s.card.style.transform = 'translateX(' + -s.aw + 'px)'; swOpen = s.wr; s.wr.classList.add('swo'); }
  else { s.card.style.transform = ''; s.wr.classList.remove('swo'); if (swOpen === s.wr) swOpen = null; resetDel(); }
};
addEventListener('pointerup', swEnd);
addEventListener('pointercancel', swEnd);

/* ---------- clicks ---------- */
function openSheet(s) { sheet = s; delArm = false; showSheet(); }
ROOT.addEventListener('click', e => {
  if (!S) return;
  if (skipClick) { skipClick = false; e.preventDefault(); return; }
  const db = e.target.closest('[data-del]');
  if (db) {
    const key = db.dataset.del;
    if (delKey !== key) { resetDel(); delKey = key; db.classList.add('arm'); db.querySelector('span').textContent = 'Confirm'; return; }
    const [k, i] = [key.split(':')[0], +key.split(':')[1]], own = ownerOf(k, i);
    ((own && own.docs) || []).forEach(dc => dropFile(dc.id));
    if (k === 'stay') S.stays.splice(i, 1); else S.legs.splice(i, 1);
    swOpen = null; delKey = ''; render(); save(); return;
  }
  const swe = e.target.closest('.swe');
  if (swe) { closeSw(); openSheet({kind:swe.dataset.edit, d:0, i:+swe.dataset.i}); return; }
  if (e.target.closest('[data-tripedit]')) { openSheet({kind:'trip', d:0, i:0}); return; }
  if (e.target.closest('[data-logout]')) { lockOut(''); return; }
  const g = e.target.closest('[data-go]');
  if (g && S.days.length) {
    const i = Math.max(0, S.days.findIndex(d => d.date === g.dataset.go));
    if (tab() !== 'itinerary') { cur = i; location.hash = 'itinerary'; } else go(i, true);
    return;
  }
  if (e.target.closest('[data-fab]')) { const t = tab(); openSheet(t === 'stays' ? {kind:'stay', d:0, i:-1} : t === 'transport' ? {kind:'leg', d:0, i:-1} : {kind:'item', d:cur, i:-1}); return; }
  const vw = e.target.closest('[data-view]');
  if (vw) { if (vw.dataset.view !== view) { view = vw.dataset.view; lsSet(VIEWK, view); resetY = true; render(); } return; }
  const de = e.target.closest('[data-dayedit]');
  if (de) { openSheet({kind:'day', d:+de.dataset.dayedit, i:0}); return; }
  const tck = e.target.closest('[data-tck]');
  if (tck) { const t = S.todos[+tck.dataset.tck]; if (t) { t.done = !t.done; render(); save(); } return; }
  if (e.target.closest('[data-addtodo]')) { openSheet({kind:'todo', d:0, i:-1}); return; }
  const lg = e.target.closest('[data-leg]');
  if (lg && !e.target.closest('.doc')) { e.preventDefault(); const n = lg.dataset.leg; location.hash = 'transport'; setTimeout(() => { const el = document.getElementById('leg-' + n); if (el) el.scrollIntoView({block:'center'}); }, 30); return; }
  if (e.target.closest('[data-vclose]') || e.target.id === 'viewer') { viewDoc = null; showViewer(); return; }
  if (e.target.closest('[data-vdel]')) {
    const [k, i, j] = viewDoc, o = ownerOf(k, i), dc = o && o.docs && o.docs[j];
    if (dc) { o.docs.splice(j, 1); if (!o.docs.length) delete o.docs; dropFile(dc.id); }
    viewDoc = null; setLock(!!sheet); render(); save(); return;
  }
  if (e.target.closest('[data-gclose]')) { gal = null; showGal(); return; }
  if (e.target.closest('[data-gdel]')) {
    const p = S.photos.slice().reverse()[gal];
    if (p) { S.photos = S.photos.filter(x => x !== p); dropFile(p.id); }
    gal = null; showGal(); render(); save(); return;
  }
  if (e.target.closest('a')) return;
  if (e.target.closest('[data-addph]')) { document.getElementById('upph').click(); return; }
  const dcb = e.target.closest('[data-doc]');
  if (dcb) { const q = dcb.dataset.doc.split(':'); viewDoc = [q[0], +q[1], +q[2]]; showViewer(); return; }
  const atb = e.target.closest('[data-att]');
  if (atb) { closeSw(); const q = atb.dataset.att.split(':'); openSheet({kind:'attach', ok:q[0], i:+q[1], d:0}); return; }
  const upb = e.target.closest('[data-up]');
  if (upb) { const q = upb.dataset.up.split(':'); upT = {k:q[0], i:+q[1]}; document.getElementById('upf').click(); return; }
  const x = e.target.closest('[data-x]');
  if (x) { if (x.dataset.x === 'cancel') closeSheet(); else if (!delArm) { delArm = true; showSheet(); } else remove(); return; }
  if (e.target.id === 'sheet') { closeSheet(); return; }
  const ed = e.target.closest('[data-edit]');
  if (ed) { openSheet({kind:ed.dataset.edit, d:+ed.dataset.d || 0, i:+ed.dataset.i}); return; }
  if (e.target.closest('.more')) return;
  const tg = e.target.closest('[data-tog]');
  if (tg) toggleItem(tg);
});
function toggleItem(el) {
  const k = el.dataset.tog, [di, ii] = k.split(':').map(Number), it = S.days[di] && S.days[di].items[ii];
  if (!it) return;
  if (opened.has(k)) opened.delete(k); else opened.add(k);
  el.outerHTML = el.classList.contains('ti') ? tlCard(it, di, ii, atMin(it.t) || {ex:true}) : ovRow(it, di, ii);
}
ROOT.addEventListener('keydown', e => {
  if (!S) return;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('hcard') && !e.target.href) { e.preventDefault(); e.target.click(); return; }
  const tg = e.target.closest && e.target.closest('[data-tog]');
  if (tg && (e.key === 'Enter' || e.key === ' ') && e.target === tg) { e.preventDefault(); toggleItem(tg); }
});
document.addEventListener('click', e => {
  if (!cm) return;
  const b = e.target.closest('[data-cm]');
  if (e.target.classList.contains('cscrim')) { e.preventDefault(); closeMenu(); return; }
  if (!b) return;
  const {di, ii} = cm; closeMenu();
  if (b.dataset.cm === 'edit') openSheet({kind:'item', d:di, i:ii}); else deleteItem(di, ii);
}, true);
ROOT.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'gate') { const c = e.target.elements.code.value.trim(); if (c) unlock(c); return; }
  commit(e.target);
});
ROOT.addEventListener('change', async e => {
  if (e.target.id === 'upph') {
    const files = [...e.target.files]; e.target.value = '';
    if (!files.length) return;
    let n = 0, bad = 0;
    for (const f of files) {
      toast('Uploading ' + (n + bad + 1) + ' of ' + files.length + '…', 120000);
      try { const r = await uploadFile(f); S.photos.push({id:r.id, ct:r.ct}); n++; } catch (er) { bad++; }
    }
    if (n) { deckTop = 0; render(); save(); }
    if (bad) toast("Couldn't upload " + bad + ' photo' + (bad > 1 ? 's' : '') + '. Each must be an image under 8 MB.', 5000);
    return;
  }
  if (e.target.id !== 'upf') return;
  const files = [...e.target.files], l = upT && ownerOf(upT.k, upT.i); e.target.value = '';
  if (!files.length || !l) return;
  sheet = null; setLock(false); showSheet();
  toast('Uploading…', 120000);
  let n = 0;
  try {
    for (const f of files) { const r = await uploadFile(f); (l.docs = l.docs || []).push({id:r.id, name:String(f.name || 'Confirmation').slice(0, 80), ct:r.ct}); n++; }
  } catch (er) { toast("Couldn't upload that file. Try a PDF or image under 8 MB.", 5000); }
  if (n) { render(); save(); }
});
document.addEventListener('keydown', e => {
  if (!S) return;
  if (e.key === 'Escape') { if (cm) closeMenu(); else if (gal != null) { gal = null; showGal(); } else if (viewDoc) { viewDoc = null; showViewer(); } else if (sheet) closeSheet(); return; }
  if (sheet || tab() !== 'itinerary' || /INPUT|TEXTAREA|SELECT/.test((document.activeElement || {}).tagName || '')) return;
  if (e.key === 'ArrowRight') { e.preventDefault(); go(cur + 1, true); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); go(cur - 1, true); }
});
addEventListener('hashchange', () => { if (!S) return; resume = null; sheet = null; viewDoc = null; gal = null; setLock(false); render(); if (tab() === 'transport') scrollToNextLeg(); });
addEventListener('resize', () => { if (!S) return; const c = carEl(); if (c) c.scrollLeft = cur * c.clientWidth; if (tab() === 'home') placeTrain(); });
ROOT.addEventListener('scroll', () => { if (S) savePos(); }, {capture:true, passive:true});
addEventListener('pagehide', () => { if (S) try { sessionStorage.setItem(POSK, JSON.stringify(posNow())); } catch (e) {} });

/* ---------- start ---------- */
render();
const saved = localStorage.getItem(CODEK);
if (saved && configured()) unlock(saved);
})();
