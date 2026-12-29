(() => {
'use strict';
const CFG = window.TRIP_CONFIG || {};
const ROOT = document.getElementById('root');
const CODEK = 'preview-code', POSK = 'preview-pos', VIEWK = 'preview-view';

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
  today = nowLocal().slice(0, 10);
  first = S.days[0] ? S.days[0].date : today; last = S.days.length ? S.days[S.days.length - 1].date : today;
  inTrip = !!S.days.length && today >= first && today <= last;
  document.title = S.title;
  const at = document.querySelector('meta[name=apple-mobile-web-app-title]'); if (at) at.content = S.title; // the name offered for the home screen icon
  foldNotes();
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

let ops = [], praise = '';
/* op re-applies a small change (a tick, a booking) to a newer copy of the trip, so two people
   doing those at once don't undo each other. Bigger edits pass none and ask for a redo. */
async function save(op, quiet) {
  if (pendDel) { clearTimeout(pendDel.t); pendDel = null; op = null; }
  ops.push(op || null);
  if (saving) { saveAgain = true; return; }
  saving = true; if (!quiet) toast('Saving…', 20000);
  const batch = ops; ops = [];
  try {
    const r = await rpc('save_trip', {p_code:code, p_data:S, p_version:version});
    if (r.ok) { version = r.version; if (!saveAgain) { if (praise) toast(praise, 3600, I.star); else if (!quiet) toast('Saved for everyone', 2200, I.check); praise = ''; } }
    else if (r.error === 'conflict') {
      const all = batch.concat(ops); ops = []; saveAgain = false; S = norm(r.data); version = r.version;
      if (all.every(Boolean)) { all.forEach(f => f(S)); render(); saving = false; ops = all; return save(ops.pop(), quiet); }
      praise = ''; sheet = null; render();
      toast("Someone else saved at the same moment, so your last change didn't go through. This is the latest version, so please redo it.", 7000);
    } else if (r.error === 'bad_code') lockOut('The passcode has changed. Enter the new one.');
    else { praise = ''; toast("Couldn't save (" + r.error + '). Try again.'); }
  } catch (e) { praise = ''; toast("Couldn't save. Check your connection and try again.", 5000); }
  saving = false;
  if (saveAgain) { saveAgain = false; save(ops.pop(), quiet); }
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
const fileCache = new Map(), blobs = new Map();
function fileUrl(id) {
  if (!fileCache.has(id)) {
    const p = rpc('get_file', {p_code:code, p_id:id}).then(r => {
      if (!r.ok) throw new Error(r.error);
      const bin = atob(r.b64), u8 = new Uint8Array(bin.length);
      for (let k = 0; k < bin.length; k++) u8[k] = bin.charCodeAt(k);
      const b = new Blob([u8], {type:r.ct}), u = URL.createObjectURL(b); blobs.set(u, b); return u;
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
const plur = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const buzz = n => { try { navigator.vibrate && navigator.vibrate(n); } catch (e) {} };
/* a plan typed in by hand for a flight or bus that Transport already has is hidden, so each trip shows once */
const vis = d => d.items.filter(it => !dupLeg(d, it));
const planned = d => vis(d).length > 0 || travel(d).length > 0;
const dayDone = d => { const v = vis(d); return v.length > 0 && v.every(it => it.done); };
function burst(el) {
  if (!el || calm()) return;
  const r = el.getBoundingClientRect(), b = document.createElement('div'), C = ['#ffcd00', '#c8201a', '#1f4fa8', '#ffcd00', '#12a150'];
  b.className = 'burst'; b.style.left = r.left + r.width / 2 + 'px'; b.style.top = r.top + r.height / 2 + 'px';
  b.innerHTML = Array.from({length:16}, (_, k) => { const a = k / 16 * Math.PI * 2, d = 44 + k % 3 * 22; return '<i style="--dx:' + Math.round(Math.cos(a) * d) + 'px;--dy:' + Math.round(Math.sin(a) * d - 14) + 'px;--c:' + C[k % 5] + ';--w:' + k % 4 * 20 + 'ms"></i>'; }).join('');
  document.body.appendChild(b); setTimeout(() => b.remove(), 1100);
}
const HR = 36e5, TZ = {SYD:11, WSI:11, MEL:11, BNE:10, SGN:7, DAD:7, HAN:7, CXR:7, PQC:7, HUI:7, SIN:8, KUL:8, BKK:7, DMK:7};
/* the real moment a flight or bus leaves and arrives: each clock time is read in its own city, and buses run in Vietnam */
const moment = (date, t, code) => { const m = mins(t); return m == null ? null : Date.parse(date + 'T' + hhmm(m) + 'Z') - (TZ[code] ?? 7) * HR; };
const legDep = l => moment(l.date, l.dt, l.fc), legArr = l => moment(arrD(l), l.at, l.tc);
const legEnds = l => { const a = legArr(l), d = legDep(l); return a ?? (d == null ? null : d + (l.k === 'flight' ? 3 : 6) * HR); }; // no arrival time: a guess, never shown
/* "now" is the time where the group is: home until the first flight leaves, then wherever the last flight went. The phone's own zone is only the fallback. */
function hereOff() {
  const fl = S ? S.legs.filter(l => l.k === 'flight' && l.date) : [];
  let o = fl[0] && TZ[fl[0].fc]; if (o == null) return -new Date().getTimezoneOffset() / 60;
  fl.forEach(l => { const at = legDep(l) ?? legArr(l) ?? Date.parse(l.date + 'T23:59Z') - o * HR; if (Date.now() >= at && TZ[l.tc] != null) o = TZ[l.tc]; });
  return o;
}
const nowLocal = () => new Date(Date.now() + hereOff() * HR).toISOString().slice(0, 16);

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
const PI = {
  food:svg('<path d="M8 3v6a3 3 0 0 1-6 0V3M5 3v18M20 21V3c-3 1-4.5 4-4.5 8.5H20"/>'),
  glass:svg('<path d="M5 4h14l-7 8zM12 12v8M8 20h8"/>'),
  bag:svg('<path d="M5 8h14l1 13H4zM8.5 8a3.5 3.5 0 0 1 7 0"/>'),
  shirt:svg('<path d="M8 3L3 7l2.5 4L7 10v11h10V10l1.5 1L21 7l-5-4c-1 2.5-7 2.5-8 0z"/>'),
  hill:svg('<path d="M2 20l7-13 4.5 8L16 11l6 9z"/>'),
  sun:svg('<circle cx="12" cy="12" r="4"/><path d="M12 2.500v2M12 19.500v2M2.5 12h2M19.5 12h2M5.3 5.300l1.4 1.400M17.3 17.300l1.4 1.400M5.3 18.700l1.4-1.400M17.3 6.700l1.4-1.4"/>'),
  cup:svg('<path d="M5 9h12v6a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5zM17 11h1.500a2.5 2.5 0 0 1 0 5H17M9 3v3M13 3v3"/>'),
  spot:svg('<path d="M12 21s7-7.5 7-12a7 7 0 1 0-14 0c0 4.5 7 12 7 12z"/><circle cx="12" cy="9" r="2.5"/>')
};
const PLAN_ICONS = [[/\b(land|fly|flight|airport|depart)/i, 'plane'], [/\b(check.?in|check.?out|hotel|airbnb|luggage|sleep|rest)\b/i, 'bed'], [/\b(coffee|cafe|café|tea|breakfast|brunch)\b/i, 'cup'],
  [/\b(dinner|lunch|eat|food|crab|hawker|market|pho|banh|restaurant|bbq|seafood)\b/i, 'food'], [/\b(night out|bar|club|drinks?|rooftop|skybar|beers?)\b/i, 'glass'], [/\b(clothes|tailor|suit|dress)/i, 'shirt'], [/\b(shop|mall|souvenir)/i, 'bag'],
  [/\b(boat|cruise|kayak|ferry|river)/i, 'boat'], [/\b(motorbike|scooter|bike|loop day|ride)\b/i, 'bike'], [/\b(pickup|bus|transfer|back in)\b/i, 'bus'], [/\b(mountains?|hike|trek|cave|waterfall|loop)\b/i, 'hill'], [/\b(beach|pool|swim|explore|walk|tour)\b/i, 'sun'], [/\b(photo|museum|temple|pagoda)/i, 'img']];
const planIcon = it => { const m = PLAN_ICONS.find(([re]) => re.test(it.n || '')); return m ? PI[m[1]] || I[m[1]] : PI.spot; };
const ico = k => I[k === 'flight' ? 'plane' : k] || I.train;
const KINDS = [['flight', 'Flight'], ['car', 'Car or Grab'], ['bus', 'Bus'], ['bike', 'Motorbike'], ['train', 'Train'], ['boat', 'Boat'], ['transfer', 'Transfer']];
const isBig = l => ['flight', 'bus', 'train'].includes(l.k) || !!l.big;

/* ---------- header ---------- */
const wheel = x => '<g class="whl"><circle cx="' + x + '" cy="38" r="8" fill="#22252d"/><circle cx="' + x + '" cy="38" r="3.6" fill="#d8dde5"/><path d="M' + x + ' 32v12M' + (x - 6) + ' 38h12" stroke="#565c69" stroke-width="1.3"/></g>';
const RIDER = '<svg viewBox="0 -14 68 60"><g class="bob"><rect x="1" y="3" width="18" height="16" rx="2.5" fill="#0c8a43"/><path d="M1 9h18" stroke="#075f2d" stroke-width="1.5"/><rect x="3" y="19" width="15" height="2.5" fill="#4a505c"/>' +
  '<path d="M6 33c-1-8 4-12 13-12h15l2 9h7l5-17h5l3 19-9 3H18z" fill="#fff"/><path d="M8 34c6-5 14-5 18 1l17 0 8-3 4 0-8 5H18z" fill="#d5dae3"/><rect x="17" y="18.5" width="19" height="4" rx="2" fill="#22252d"/>' +
  '<path d="M50 11h6" stroke="#22252d" stroke-width="2.6" stroke-linecap="round"/><circle cx="55" cy="17" r="2.6" fill="#ffcf33"/><path d="M28 18l12 3 1 9h4" fill="none" stroke="#26314f" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<path d="M22 19c0-7 1-13 4-17 3-3 9-2 9 2l0 15z" fill="#12a150"/><path d="M22 19c0-7 1-13 4-17l2-1c-2 5-2 12-1 18z" fill="#0c8a43"/><path d="M31 4l8 7 10 0" fill="none" stroke="#17b65c" stroke-width="4.6" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<circle cx="50" cy="11" r="2.3" fill="#e2a77c"/><circle cx="33" cy="-5" r="5.5" fill="#e2a77c"/><path d="M25.5-4c0-6 3-9.5 8-9.5 5 0 7 3.5 7 7.5l-7-.5-1 4-2 3.5c-3 0-5-2-5-5z" fill="#12a150"/><path d="M34-7l6.5.5" stroke="#26314f" stroke-width="1.8" stroke-linecap="round"/></g>' + wheel(15) + wheel(54) + '</svg>';
const DECO = '<svg class="deco" viewBox="0 0 24 24" aria-hidden="true"><path class="dstar" d="M12 1.8l3.1 6.6 7.2.9-5.3 5 1.4 7.1L12 17.9l-6.4 3.5L7 14.3l-5.3-5 7.2-.9z" fill="#ffcd00"/></svg>';
const tripMeta = () => S.days.length ? dm(first) + ' to ' + dm(last) : 'Set your dates';
function countdown() {
  if (!S.days.length) return '';
  if (today < first) return plur(nights(today, first), 'day') + ' to go';
  return inTrip ? 'Day ' + (nights(first, today) + 1) + ' of ' + (nights(first, last) + 1) : 'Trip complete';
}
function route() {
  const stops = [{c:S.home, a:first, e:1}].concat(S.stays.map(s => ({c:s.city, a:s.inD, b:s.outD}))).concat([{c:S.home, a:last, e:1}]);
  const now = inTrip ? stayOn(today) : null;
  return '<div class="route">' + stops.map(s => '<button class="stop' + (s.e ? ' end' : '') + (now && now.inD === s.a && !s.e ? ' now' : '') + '" data-go="' + esc(s.a) + '" aria-label="' + esc(s.c + ', from ' + dm(s.a)) + '"><i></i><b>' + esc(s.c) + '</b></button>').join('') +
    '<span class="rfill" aria-hidden="true"></span><span class="rtrain" aria-hidden="true">' + RIDER + '</span></div>';
}
function header() {
  const cd = countdown();
  return '<header class="top">' + DECO + '<div class="wrap"><div class="ttl"><h1>' + esc(S.title) + '</h1><button class="tpen" data-tripedit aria-label="Edit trip name and dates">' + I.pen + '</button></div>' +
    '<p class="tmeta"><span>' + esc(tripMeta()) + '</span>' + (cd ? '<span class="cd">' + esc(cd) + '</span>' : '') + '</p>' + route() + '</div></header>';
}
let trainShown = false;
function placeTrain() {
  const r = ROOT.querySelector('.route'), tr = r && r.querySelector('.rtrain'), fill = r && r.querySelector('.rfill');
  if (!tr) return;
  const stops = [...r.querySelectorAll('.stop')], xs = stops.map(s => s.offsetLeft + s.querySelector('i').offsetLeft + 8);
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
  const go = () => { tr.style.transform = 'translateX(' + (x - 48) + 'px)'; fill.style.width = Math.max(0, x - xs[0]) + 'px'; };
  fill.style.left = xs[0] + 'px';
  if (!trainShown && !calm()) { trainShown = true; tr.style.transform = 'translateX(' + (xs[0] - 150) + 'px)'; fill.style.width = '0px'; requestAnimationFrame(() => requestAnimationFrame(() => { r.classList.add('anim'); go(); })); }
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
/* a travel day is named after where you end up; the flight or bus above it shows the way there */
const heading = d => { const t = d.title || '', st = stayOn(d.date); return /→/.test(t) ? t.split('→').pop().trim() : t || (st ? st.city : (travel(d).map(x => short(x.l.to)).pop() || fd(d.date, {weekday:'long'}))); };
const subTitle = d => d.desc || '';
const ends = l => l.k === 'flight' ? [l.fc || short(l.from), l.tc || short(l.to)] : [short(l.from), short(l.to)];
const WAY = '<svg class="way" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-label="to"><path d="M4 12h15M13 6l6 6-6 6"/></svg>';
/* Transport is the one source for flights and buses. Each one takes its own time in the itinerary, from leaving to landing,
   on both days when it runs past midnight. Times are local at each end. */
const arrD = l => {
  if (l.ad) return l.ad;
  const a = mins(l.dt), b = mins(l.at);
  return a != null && b != null && b - (TZ[l.tc] ?? 7) * 60 <= a - (TZ[l.fc] ?? 7) * 60 ? addDays(l.date, 1) : l.date;
};
const travel = d => S.legs.map((l, i) => {
  if (!isBig(l)) return null;
  const end = arrD(l), out = l.date === d.date, inn = end === d.date;
  if (!out && !inn) return null;
  const a = mins(l.dt), b = mins(l.at), t = {l, i, a:null, b:null, m:null};
  if (out && inn) { t.m = a ?? b; if (a != null && b > a) { t.a = a; t.b = b; } }
  else if (out) { t.m = a; if (a != null) { t.a = a; t.b = 1440; } }
  else { t.m = 0; if (b) { t.a = 0; t.b = b; } else if (b == null) t.m = null; }
  return t;
}).filter(Boolean);
/* certain matches only: same day, same clock time, the right kind of word, and the right place */
const DEPW = /\b(fly|flight|depart|leave|take.?off|pick.?up|bus|train|board)/i, ARRW = /\b(land|arrive|arrival|touch.?down|back in|get to|get in)/i;
const names = (n, c, code) => { const x = n.toLowerCase(), y = short(c).toLowerCase(); return (y && x.includes(y)) || !!(code && new RegExp('\\b' + code.replace(/\W/g, '') + '\\b', 'i').test(n)); };
function dupEnd(d, it, l) {
  const t = clockOf(it.t), n = it.n || '';
  if (!t || !isBig(l) || /check.?in/i.test(n)) return '';
  if (l.date === d.date && t === clockOf(l.dt) && DEPW.test(n) && (names(n, l.to, l.tc) || names(n, l.from, l.fc))) return 'dep';
  if (arrD(l) === d.date && t === clockOf(l.at) && ARRW.test(n) && names(n, l.to, l.tc)) return 'arr';
  return '';
}
const dupLeg = (d, it) => S.legs.some(l => dupEnd(d, it, l));
const twins = l => S.days.flatMap(day => day.items.map(it => ({day, it, end:dupEnd(day, it, l)})).filter(x => x.end));
/* a note, map place or link on a hidden typed plan moves onto its ride, so it shows once and is edited in one place */
function foldNotes() {
  S.legs.forEach(l => twins(l).forEach(({it}) => {
    const add = t => { if (t && !('\n' + (l.note || '') + '\n').includes('\n' + t + '\n')) l.note = l.note ? l.note + '\n' + t : t; };
    add(it.d); delete it.d;
    ['p', 'u'].forEach(k => { if (it[k]) { if (!l[k]) l[k] = it[k]; else if (l[k] !== it[k]) add(it[k]); } delete it[k]; });
  }));
}
/* when a ride is deleted its typed plan shows again, so the note goes back with it */
function dropLeg(i) {
  const l = S.legs[i], back = l && twins(l)[0];
  if (back) { if (l.note) back.it.d = l.note; if (l.p) back.it.p = l.p; if (l.u) back.it.u = l.u; }
  S.legs.splice(i, 1);
}
const noteBtn = (k, i, t, d, f) => '<button type="button" class="nt" data-edit="' + k + '" data-i="' + i + '" data-d="' + (d || 0) + '" data-f="' + f + '"><span>' + esc(t) + '</span>' + I.pen + '</button>';
function travelBlock(t, h) {
  const {l} = t, [a, b] = ends(l), fl = l.k === 'flight', end = arrD(l), over = end !== l.date;
  const row = (c, city, time, day) => '<span class="te"><span class="tm">' + (time ? tParts(time) : '') + '</span><i></i><span class="pl2"><b>' + esc(c) + '</b>' + (c !== city ? ' ' + esc(city) : '') + '</span>' + (day ? '<em>' + esc(wk(day)) + '</em>' : '') + '</span>';
  const timed = l.dt || l.at;
  return '<a class="trv' + (timed ? ' sp' : '') + '" href="#transport" data-leg="' + t.i + '"' + (h ? ' style="min-height:' + h + 'px"' : '') + ' aria-label="' + esc((fl ? 'Flight ' : 'Trip ') + a + ' to ' + b + (l.dt ? ', leaves ' + fmtT(l.dt) : '') + (l.at ? ', arrives ' + fmtT(l.at) : '')) + '">' +
    (timed ? row(a, short(l.from), l.dt, over && l.date) + row(b, short(l.to), l.at, over && end) : '<b class="one">' + esc(a) + WAY + esc(b) + '</b>');
}
const opened = new Set();
const okey = (di, ii) => di + ':' + ii;
const CHEV = '<svg class="chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
const hasMore = it => !!(it.d || it.p || safeUrl(it.u));
function more(it, di, ii) {
  const u = safeUrl(it.u), acts = [];
  if (it.p) acts.push('<a href="' + esc(maps(it.p)) + '" target="_blank" rel="noopener">' + I.pin + 'Map</a>');
  if (u) acts.push('<a href="' + esc(u) + '" target="_blank" rel="noopener">' + I.link + 'Link</a>');
  acts.push('<button type="button" data-edit="item" data-d="' + di + '" data-i="' + ii + '">' + I.pen + 'Edit</button>');
  return '<div class="more">' + (it.d ? noteBtn('item', ii, it.d, di, 'd') : '') + '<div class="acts">' + acts.join('') + '</div></div>';
}
const tParts = t => { const s = fmtT(t), m = /^(\d{1,2}:\d{2})\s*(am|pm)$/.exec(s); return m ? esc(m[1]) + '<small>' + m[2] + '</small>' : esc(s); };
function ovRow(it, di, ii) {
  const o = opened.has(okey(di, ii)), k = okey(di, ii);
  return '<li class="ov2' + (it.done ? ' dn' : '') + '"><button class="tick" data-tick="' + k + '" aria-pressed="' + !!it.done + '" aria-label="Done: ' + esc(it.n) + '"><i>' + planIcon(it) + I.check.replace('<svg', '<svg class="ok"') + '</i></button>' +
    '<div class="icard' + (o ? ' xp' : '') + '" data-tog="' + k + '" role="button" tabindex="0" aria-expanded="' + o + '"><span class="n">' + esc(it.n) + (hasMore(it) ? CHEV : '') + '</span>' + (it.t ? '<span class="t">' + tParts(it.t) + '</span>' : '') + (o ? more(it, di, ii) : '') + '</div></li>';
}
/* the day in order: travel and plans together, travel first when both start at once or it has no time yet */
const byTime = d => travel(d).map(t => ({t, ii:-1, m:t.m})).concat(d.items.map((it, ii) => ({it, ii, m:(atMin(it.t) || {}).m})).filter(e => !dupLeg(d, e.it)))
  .sort((x, y) => (x.m ?? (x.t ? -1 : 9999)) - (y.m ?? (y.t ? -1 : 9999)) || x.ii - y.ii);
const travelRow = t => '<li class="ov2 tr"><a class="tri" href="#transport" data-leg="' + t.i + '" tabindex="-1" aria-hidden="true">' + ico(t.l.k) + '</a>' + travelBlock(t, t.a != null ? Math.round(64 + Math.min(44, (t.b - t.a) / 60 * 5)) : 0) + '</a></li>';
const FABS = {itinerary:['data-additem', 'Add a plan to this day'], stays:['data-addown="stay"', 'Add a stay'], transport:['data-addown="leg"', 'Add a flight or bus']};
const fab = t => FABS[t] && (t !== 'itinerary' || S.days.length) ? '<div class="fabw"><button class="fab" ' + FABS[t][0] + ' aria-label="' + FABS[t][1] + '">' + I.plus + '</button></div>' : '';
function dayBody(d, di) {
  if (view !== 'slots' && !planned(d)) return '<div class="emptyd">' + PI.sun + '<b>Free day</b></div>';
  return (view === 'slots' ? timeline(d, di) : '<ul class="rail">' + byTime(d).map(e => e.t ? travelRow(e.t) : ovRow(e.it, di, e.ii)).join('') + '</ul>');
}
function daySlide(di) {
  const d = S.days[di], sub = subTitle(d);
  return '<section class="slide' + (d.date === today ? ' today' : '') + '" data-di="' + di + '" aria-label="' + esc(fd(d.date, {weekday:'long', day:'numeric', month:'long'})) + '"><div class="wrap"><header class="dh"><h2 class="city">' + esc(heading(d)) + '</h2>' +
    '<button class="rpen" data-dayedit="' + di + '" aria-label="Edit the title of this day">' + I.pen + '</button></header>' + (sub ? '<p class="st2">' + esc(sub) + '</p>' : '') +
    '<div class="db">' + dayBody(d, di) + '</div></div></section>';
}
const VIEWS = () => [['ov', 'List', LISTI], ['slots', 'Hours', CLOCKI]];
const viewSwitch = () => '<div class="wrap segw"><div class="seg" role="group" aria-label="How the day is shown">' + VIEWS().map(([k, n, ic]) => '<button data-view="' + k + '" aria-pressed="' + (view === k) + '">' + ic + n + '</button>').join('') + '</div></div>';
const CLOCKI = svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3.5 2"/>'), LISTI = svg('<path d="M8 6h12M8 12h12M8 18h12M3.5 6h.01M3.5 12h.01M3.5 18h.01"/>');
const APPROX = [[/breakfast/, 8], [/early/, 7], [/morn/, 9], [/midday|noon|lunch/, 12], [/arvo|afternoon/, 14], [/sunset|dusk/, 17], [/dinner/, 19], [/evening/, 18], [/night/, 21], [/late/, 22]];
const atMin = t => { const m = mins(t); if (m != null) return {m, ex:true}; const s = String(t || '').toLowerCase(); for (const [re, hr] of APPROX) if (re.test(s)) return {m:hr * 60, ex:false}; return null; };
const hrLab = x => { x = x % 24; return (x % 12 || 12) + (x < 12 ? ' am' : ' pm'); };
const GRIP = '<span class="grip" aria-hidden="true"><svg viewBox="0 0 12 20" fill="currentColor"><circle cx="3" cy="4" r="1.6"/><circle cx="9" cy="4" r="1.6"/><circle cx="3" cy="10" r="1.6"/><circle cx="9" cy="10" r="1.6"/><circle cx="3" cy="16" r="1.6"/><circle cx="9" cy="16" r="1.6"/></svg></span>';
function tlCard(it, di, ii, a) {
  const o = opened.has(okey(di, ii)), any = !atMin(it.t);
  return '<div class="ti' + (any ? ' an' : a.ex ? '' : ' ap') + (it.done ? ' dn' : '') + ' ed' + (o ? ' xp' : '') + '" data-tog="' + okey(di, ii) + '" data-d="' + di + '" data-i="' + ii + '" role="button" tabindex="0" aria-expanded="' + o + '">' + (any ? GRIP : '') + '<div><span class="tt">' + esc(a.ex ? fmtT(it.t) : it.t) + '</span><span class="n">' + esc(it.n) + '</span></div>' + CHEV + (o ? more(it, di, ii) : '') + '</div>';
}
/* minutes into the day for the Now line; in the air it moves along the flight, since the two ends keep different clocks */
function dayNow(d) {
  if (d.date !== today) return null;
  const t = travel(d).find(x => x.a != null && legDep(x.l) != null && legArr(x.l) != null && Date.now() >= legDep(x.l) && Date.now() < legArr(x.l) && x.l.date === arrD(x.l));
  return t ? t.a + (t.b - t.a) * (Date.now() - legDep(t.l)) / (legArr(t.l) - legDep(t.l)) : nowMin();
}
function timeline(d, di) {
  const all = byTime(d), ent = all.map(e => e.t ? {t:e.t, m:e.m} : {it:e.it, ii:e.ii, a:atMin(e.it.t), m:e.m});
  const any = ent.filter(e => e.m == null), timed = ent.filter(e => e.m != null);
  const lastHr = e => e.t && e.t.a != null ? Math.floor((e.t.b - 1) / 60) : Math.floor(e.m / 60);
  let h0 = 7, h1 = 22;
  timed.forEach(e => { h0 = Math.min(h0, Math.floor(e.m / 60)); h1 = Math.max(h1, lastHr(e)); });
  const nowM = dayNow(d), NOW = '<div class="nowln"><span>Now</span></div>';
  let rows = '';
  for (let hr = h0; hr <= h1; hr++) {
    /* a trip that runs for hours joins its hours into one row that it fills */
    let to = hr;
    for (let q = hr; q <= to; q++) timed.forEach(e => { if (Math.floor(e.m / 60) === q) to = Math.max(to, lastHr(e)); });
    let inner = '', placed = nowM == null || nowM < hr * 60 || nowM >= (to + 1) * 60;
    timed.filter(e => e.m >= hr * 60 && e.m < (to + 1) * 60).forEach(e => {
      if (!placed && e.m > nowM) { inner += NOW; placed = true; }
      if (!e.t) { inner += tlCard(e.it, di, e.ii, e.a); return; }
      const t = e.t, on = !placed && t.a != null && nowM >= t.a && nowM < t.b;
      if (on) placed = true;
      inner += travelBlock(t, t.a != null ? Math.round(Math.max(60, (t.b - t.a) / 60 * 28)) : 0) + (on ? '<span class="nowin" style="top:' + Math.round((nowM - t.a) / (t.b - t.a) * 100) + '%"></span>' : '') + '</a>';
    });
    if (!placed) inner += NOW;
    let labs = ''; for (let q = hr; q <= to; q++) labs += '<span class="hl">' + hrLab(q) + '</span>';
    rows += '<div class="hr' + (inner ? '' : ' e') + (to > hr ? ' ms' : '') + '" data-h="' + hr + '" data-n="' + (to - hr + 1) + '"><div class="hls">' + labs + '</div><div class="hc">' + inner + '</div></div>';
    hr = to;
  }
  return '<div class="anyt' + (any.length ? '' : ' none') + '"><b>Anytime</b>' + any.map(e => e.t ? travelBlock(e.t) + '</a>' : tlCard(e.it, di, e.ii, {ex:true})).join('') + '</div><div class="tl">' + rows + '</div>';
}
function itinerary() {
  if (!S.days.length) return '<div class="wrap"><div class="emptyd"><b>No days yet</b></div></div>';
  const chips = S.days.map((d, i) => '<button class="chip' + (d.date === today ? ' today' : '') + (planned(d) ? ' pl' : '') + (dayDone(d) ? ' al' : '') + (i === cur ? ' cur' : '') + '" data-go="' + esc(d.date) + '" aria-label="' + esc(fd(d.date, {weekday:'long', day:'numeric', month:'long'}) + (dayDone(d) ? ', all done' : planned(d) ? ', planned' : ', free')) + '"><span class="wd">' + esc(wk(d.date)) + '</span><b>' + esc(fd(d.date, {day:'numeric'})) + '</b><em>' + I.star + '</em></button>').join('');
  return '<div class="strip"><div class="wrap in">' + chips + '</div>' + viewSwitch() + '</div><div class="car" id="car">' + S.days.map((_, i) => daySlide(i)).join('') + '</div>';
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
let freshLeg = -1;
const sec = (t, body, act) => '<section class="hsec"><h3>' + t + (act || '') + '</h3>' + body + '</section>';
const nowMin = () => mins(nowLocal().slice(11));
/* flights and long buses that leave within 24 hours, or are on the way now. With no time set: the day before and the day itself. */
function soonLegs() {
  const now = Date.now();
  return S.legs.map((l, i) => ({l, i, d:legDep(l), e:legEnds(l)})).filter(x => {
    if (!isBig(x.l) || !x.l.date) return false;
    if (x.d != null) return now >= x.d - 24 * HR && now < x.e;
    return (x.l.date === today || x.l.date === addDays(today, 1)) && !(x.e != null && now >= x.e);
  }).map(x => ({...x, on:x.d != null && now >= x.d})).sort((p, q) => (p.d ?? Date.parse(p.l.date + 'T05:00Z')) - (q.d ?? Date.parse(q.l.date + 'T05:00Z')));
}
const RIDE = {flight:'Flight', bus:'Bus', train:'Train', boat:'Boat', bike:'Ride'};
const inFor = ms => { const m = Math.max(1, Math.ceil(ms / 6e4)), hh = Math.floor(m / 60); return hh ? hh + 'h' + (m % 60 ? ' ' + m % 60 + 'm' : '') : m + ' min'; };
/* words that can't be misread around midnight */
function whenWords(l) {
  const m = mins(l.dt), day = wk(l.date) + ' ' + dm(l.date), tom = l.date !== today;
  if (m == null) return [tom ? 'tomorrow' : 'today', day + ', time not set'];
  if (m < 300) return [tom ? 'tonight, after midnight' : 'tonight, ' + fmtT(l.dt), tom ? day + ', ' + fmtT(l.dt) : day];
  return [(tom ? 'tomorrow, ' : m >= 1080 ? 'tonight, ' : 'today, ') + fmtT(l.dt), day];
}
function hero(list) {
  if (!list.length) return '';
  const {l, i, d, on} = list[0], kind = RIDE[l.k] || 'Ride', fl = l.k === 'flight', a = legArr(l), [x, y] = ends(l), left = d == null ? null : d - Date.now();
  let head, sub, pill = '';
  if (on) { head = 'On the way to ' + short(l.to); sub = a != null ? (fl ? 'Lands ' : 'Arrives ') + fmtT(l.at) + (arrD(l) !== today ? ', ' + wk(arrD(l)) + ' ' + dm(arrD(l)) : '') : 'Left at ' + fmtT(l.dt); if (a != null) pill = inFor(a - Date.now()) + ' to go'; }
  else { const w = whenWords(l); head = kind + ' ' + w[0]; sub = w[1]; if (left != null) pill = 'Leaves in ' + inFor(left); }
  const from = fl ? [short(l.from), l.no, l.term && (/term/i.test(l.term) ? l.term : 'Terminal ' + l.term)] : [String(l.pu || '').split('\n').find(s => s.trim()) || (safeUrl(l.pm) ? 'Pickup on the map' : 'From ' + short(l.from))];
  const big = on || l.date === today || (left != null && left < 6 * HR), rest = list.slice(1);
  return '<section class="hero' + (big ? ' big' : '') + '"><button class="hbox" data-leg="' + i + '"><i>' + ico(l.k) + '</i><strong>' + esc(head) + '</strong><span class="hs">' + esc(sub) + '</span>' + (pill ? '<em>' + esc(pill) + '</em>' : '') +
    '<span class="hr2"><b>' + esc(x) + WAY + esc(y) + '</b><span>' + (fl ? '' : I.pin) + '<span>' + esc(from.filter(Boolean).join(' · ')) + '</span></span></span></button>' +
    (rest.length ? '<div class="soon">' + rest.map(q => { const w = whenWords(q.l), e = ends(q.l); return '<button class="srow" data-leg="' + q.i + '"><i>' + ico(q.l.k) + '</i><b>' + esc(e[0]) + WAY + esc(e[1]) + '</b><span>' + esc(mins(q.l.dt) == null ? w[0] + ', time not set' : mins(q.l.dt) < 300 ? w[1] : w[0]).replace(/^t/, 'T') + '</span></button>'; }).join('') + '</div>' : '') + '</section>';
}
/* where each plan of the day stands: gone, on now, or next. Only one stands out. */
function dayState(list, heroI) {
  const n = nowMin(), t = Date.now(), st = new Map(), open = e => !(e.it && e.it.done);
  list.forEach((e, k) => {
    if (e.t) { const a = legDep(e.t.l), b = legEnds(e.t.l); if (b != null) st.set(e, t >= b ? 'past' : a != null && t >= a ? 'on' : 'later'); return; }
    if (e.m == null) return;
    const nx = list.slice(k + 1).find(x => x.m != null && x.m > e.m), end = Math.min(e.m + 90, nx ? nx.m : 1440);
    st.set(e, n >= end ? 'past' : n >= e.m ? 'on' : 'later');
  });
  const on = list.filter(e => st.get(e) === 'on' && open(e)).pop(), next = list.find(e => st.get(e) === 'later' && open(e)), top = on || next;
  return e => e === top ? (e.t && e.t.i === heroI ? '' : on ? 'Now' : 'Next') : st.get(e) === 'past' || (st.get(e) === 'on' && top) || !open(e) ? 'past' : '';
}
function miniRow(e, d, s) {
  const tag = s === 'Now' || s === 'Next' ? '<em>' + s + '</em>' : '', cls = (e.t ? 'tr ' : '') + (tag ? 'hot' : s === 'past' ? 'dn' : '');
  if (!e.t) return '<li class="' + cls + '"><i>' + planIcon(e.it) + '</i><span>' + esc(e.it.n) + tag + '</span>' + (e.it.t ? '<span class="t">' + tParts(e.it.t) + '</span>' : '') + '</li>';
  const l = e.t.l, [a, b] = ends(l), arr = l.at && (s === 'Now' || !(l.date === d.date && l.dt)), t = arr ? l.at : l.dt;
  return '<li class="' + cls + '"><i>' + ico(l.k) + '</i><span>' + esc(a) + WAY + esc(b) + tag + '</span>' + (t ? '<span class="t">' + (arr && s === 'Now' ? '<small class="l">' + (l.k === 'flight' ? 'lands' : 'arrives') + '</small> ' : '') + tParts(t) + '</span>' : '') + '</li>';
}
function dayCard(soon) {
  const ti = S.days.findIndex(d => d.date === today), d = S.days[inTrip && ti >= 0 ? ti : 0], list = byTime(d), st = inTrip ? dayState(list, soon[0] && soon[0].i) : () => '';
  return sec((inTrip ? 'Today' : 'First day') + '<span>' + esc(wk(d.date) + ' ' + dm(d.date)) + '</span>', '<div class="hcard hday" data-go="' + esc(d.date) + '" role="button" tabindex="0"><h2 class="hcity">' + esc(heading(d)) + '</h2>' +
    (list.length ? '<ul class="mini">' + list.map(e => miniRow(e, d, st(e))).join('') + '</ul>' : '<p class="hfree">Free day</p>') + '</div>');
}
const nowBlock = () => { const soon = soonLegs(); return hero(soon) + (today > last ? '' : dayCard(soon)); };
function home() {
  if (!S.days.length) return header() + '<div class="wrap home">' + photoSec() + '</div>';
  const row = (at, ic, a, b) => '<button class="srow" ' + at + '><i>' + ic + '</i><b>' + a + '</b><span>' + esc(b) + '</span></button>', day = s => wk(s) + ' ' + dm(s), rows = [];
  if (today > last) return header() + '<div class="wrap home"><div id="now">' + nowBlock() + '</div>' + photoSec() + '<section class="hsec"><div class="soon">' + row('data-go="' + esc(first) + '"', I.cal, 'Look back at the trip', '') + '</div></section></div>';
  const s = S.stays.find(x => x.outD > today), now = s && inTrip && s.inD <= today;
  if (s) rows.push(row('data-tabto="stays"', I.bed, esc(s.city), now ? 'Tonight' : day(s.inD)));
  if (inTrip) {
    const nd = S.days.find(d => d.date === addDays(today, 1)), seen = soonLegs().map(e => e.i), li = S.legs.findIndex((l, i) => isBig(l) && l.date > today && !seen.includes(i));
    if (nd) rows.push(row('data-go="' + esc(nd.date) + '"', I.cal, esc(heading(nd)), 'Tomorrow'));
    if (li >= 0) { const l = S.legs[li], [a, b] = ends(l); rows.push(row('data-leg="' + li + '"', ico(l.k), esc(a) + WAY + esc(b), day(l.date))); }
  }
  return header() + '<div class="wrap home"><div id="now">' + nowBlock() + '</div>' + (rows.length ? sec('Coming up', '<div class="soon">' + rows.join('') + '</div>') : '') + photoSec() + '</div>';
}
const photoSec = () => '<div id="photos">' + sec('Photos', photosHtml(), S.photos.length ? '<button class="rpen" data-addph aria-label="Add photos">' + I.plus + '</button>' : '') + '</div>';
/* Now and Next move on by themselves while Home is open, and a new day brings its own plans */
function tickHome() {
  if (!S || document.hidden || tab() !== 'home' || sheet || viewDoc || gal != null || pdrag) return;
  const was = today; calc();
  const el = document.getElementById('now');
  if (was !== today) { render(); return; }
  const n = nowBlock(); if (el && el.dataset.h !== n) { el.innerHTML = n; el.dataset.h = n; }
}
setInterval(tickHome, 30000);
document.addEventListener('visibilitychange', tickHome);
let deckTop = 0;
function photosHtml() {
  const ph = S.photos.slice().reverse(), n = ph.length;
  if (deckTop >= n) deckTop = 0;
  if (!n) return '<button class="phempty" data-addph>' + I.img + '<b>Add a photo</b></button>';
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
const pageHead = t => '<div class="phd"><h2 class="pg">' + t + '</h2></div>';
const openS = new Set();
function stayCard(s, i) {
  const o = openS.has(i), n = nights(s.inD, s.outD), now = inTrip && s.inD <= today && today < s.outD;
  const tin = fmtT(String(s.inT || '').split('–')[0]), tout = fmtT(String(s.outT || '').split('–').pop());
  return '<article class="tk stay2' + (now ? ' now' : '') + '" id="stay-' + i + '"><div class="lr" data-st="' + i + '" role="button" tabindex="0" aria-expanded="' + o + '">' +
    '<div class="stop1"><b>' + esc(dm(s.inD)) + WAY + esc(dm(s.outD)) + '</b><span aria-label="' + plur(n, 'night') + '">' + MOON + n + CHEV + '</span></div>' +
    '<h3 class="scity">' + esc(s.city) + '</h3>' + (s.name ? '<div class="snm">' + esc(short(s.name)) + '</div>' : '') + '</div>' +
    (o ? '<div class="lmore">' + (tin || tout ? '<div class="stimes">' + (tin ? '<div><small>Check in</small><b>' + esc(tin) + '</b></div>' : '') + (tout ? '<div><small>Check out</small><b>' + esc(tout) + '</b></div>' : '') + '</div>' : '') +
      (s.addr ? '<a class="sadr" href="' + esc(maps(s.addr)) + '" target="_blank" rel="noopener">' + I.pin + '<span>' + esc(s.addr) + '</span></a>' : '') +
      (short(s.name) !== (s.name || '') ? '<p class="snote">' + esc(s.name) + '</p>' : '') + (s.ref ? '<p class="snote">Booking ref ' + esc(s.ref) + '</p>' : '') + (s.note ? noteBtn('stay', i, s.note, 0, 'note') : '') + docRow('stay', i) + ownActs('stay', i) + '</div>' : '') + '</article>';
}
const MOON = svg('<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z"/>', 1);
function stays() {
  return '<div class="wrap">' + pageHead('Stays') + '<div class="legs">' +
    S.stays.map((s, i) => swWrap('stay', i, stayCard(s, i), 'fw' + (s.outD <= today ? ' past' : ''))).join('') + '</div></div>';
}

function legDur(l) {
  const a = mins(l.dt), b = mins(l.at);
  if (a == null || b == null) return '';
  let d = (b - (TZ[l.tc] ?? 7) * 60) - (a - (TZ[l.fc] ?? 7) * 60) + nights(l.date, arrD(l)) * 1440;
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
const isPast = l => { const e = legEnds(l); return e != null ? Date.now() >= e : l.date < today; };
const ownActs = (k, i) => '<div class="acts"><button data-edit="' + k + '" data-i="' + i + '">' + I.pen + 'Edit</button><button data-att="' + k + ':' + i + '">' + I.clip + 'Attach</button></div>';
const nextDay = l => arrD(l) !== l.date ? '<sup>+' + nights(l.date, arrD(l)) + '</sup>' : '';
const openL = new Set();
/* where a bus picks you up and drops you off: a tap opens the map, at the group's own pin when there is one */
const stopRow = (lab, t, pin) => { const u = safeUrl(pin); return t || u ? '<a class="sadr" href="' + esc(u || maps(t.replace(/\s*\n\s*/g, ', '))) + '" target="_blank" rel="noopener">' + I.pin + '<span><small>' + lab + '</small>' + esc(t || 'Open the map') + '</span></a>' : ''; };
/* one big line per trip: where from, how, where to. Everything else opens with a tap. */
function legCard(l, i, full) {
  const o = full && openL.has(i), dur = legDur(l), [a, b] = ends(l), fl = l.k === 'flight';
  const end = (c, city, t, x, r) => '<div class="fe' + (r ? ' r' : '') + '"><b>' + esc(c) + '</b>' + (c !== city ? '<span>' + esc(city) + '</span>' : '') + (t ? '<em>' + esc(fmtT(t)) + x + '</em>' : '') + '</div>';
  const info = [[l.carrier, l.no, l.term, dur].filter(Boolean).join(' · '), l.ref ? 'Booking ref ' + l.ref : ''].filter(Boolean);
  const u = safeUrl(l.u), go2 = (l.p ? '<a href="' + esc(maps(l.p)) + '" target="_blank" rel="noopener">' + I.pin + 'Map</a>' : '') + (u ? '<a href="' + esc(u) + '" target="_blank" rel="noopener">' + I.link + 'Link</a>' : '');
  const main = '<div class="ftop"><b>' + esc(wk(l.date) + ' ' + dm(l.date)) + '</b>' + (l.st === 'booked' ? (i === freshLeg ? '<span class="stamp fresh">Booked</span>' : '') : '<span class="stamp todo">To book</span>') + (full ? CHEV : '') + '</div>' +
    '<div class="fr' + (fl ? '' : ' wd') + '">' + end(a, short(l.from), l.dt, '') + '<div class="fline"><i></i>' + (fl ? '<span class="pl">' + ico(l.k) + '</span>' : ico(l.k)) + '<i></i></div>' + end(b, short(l.to), l.at, nextDay(l), 1) + '</div>';
  return '<article class="tk fly' + (i === nextLeg() ? ' nx' : '') + '" id="leg-' + i + '">' + (full ? '<div class="lr" data-lt="' + i + '" role="button" tabindex="0" aria-expanded="' + !!o + '">' + main + '</div>' : main) +
    (o ? '<div class="lmore">' + info.map(m => '<p class="snote">' + esc(m) + '</p>').join('') + stopRow('Pickup', l.pu, l.pm) + stopRow('Drop-off', l.dr) + (l.note ? noteBtn('leg', i, l.note, 0, 'note') : '') + docRow('leg', i) + '<div class="acts">' + go2 + (l.st === 'booked' ? '' : '<button data-book="' + i + '">' + I.check + 'Mark booked</button>') + ownActs('leg', i).replace('<div class="acts">', '') + '</div>' : '') + '</article>';
}
const nextLeg = () => S.legs.findIndex(l => isBig(l) && !isPast(l));
/* flights and long buses only. Short rides (Grab, taxi) stay in the saved trip but aren't listed. */
function transport() {
  return '<div class="wrap">' + pageHead('Transport') + '<div class="legs">' +
    S.legs.map((l, i) => isBig(l) ? swWrap('leg', i, legCard(l, i, true), 'fw' + (isPast(l) ? ' past' : '')) : '').join('') + '</div></div>';
}
function scrollToNextLeg() {
  const n = nextLeg(); if (n <= S.legs.findIndex(isBig)) return;
  const el = document.getElementById('leg-' + n), w = el && el.closest('.swr'), m = ROOT.querySelector('main');
  if (w && m) m.scrollTop = Math.max(0, w.getBoundingClientRect().top - m.getBoundingClientRect().top + m.scrollTop - 16);
}
function viewerHtml() {
  const [k, i, j] = viewDoc, o = ownerOf(k, i), dc = o && (o.docs || [])[j];
  if (!dc) return '';
  const nm = esc(dc.name || 'Confirmation');
  let body;
  if (dc.url) { const u = safeUrl(dc.url); body = '<div class="vpdf">' + I.link + '<p>' + nm + '</p>' + (u ? '<a class="open" href="' + esc(u) + '" target="_blank" rel="noopener">Open link</a>' : '') + '</div>'; }
  else if (/^image\//.test(dc.ct || '')) body = '<img data-fid="' + esc(dc.id) + '" alt="' + nm + '">';
  else body = '<div class="vpdf">' + I.file + '<p>' + nm + '</p><a class="open" data-fhref="' + esc(dc.id) + '" aria-disabled="true" target="_blank" rel="noopener" download="' + nm + '">Open PDF</a></div>';
  return '<div class="viewer" id="viewer"><div class="vbar"><b>' + nm + '</b><button data-vclose>Close</button></div><div class="vbody">' + body + '</div><div class="vfoot"><button class="vren" data-vren>Rename</button><button data-vdel>Remove</button></div></div>';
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
  ROOT.innerHTML = '<main' + (lastTab === t ? '' : ' class="enter"') + '>' + (t === 'home' ? home() : t === 'stays' ? stays() : t === 'transport' ? transport() : itinerary()) + '</main>' + fab(t) +
    '<nav class="tabs"><div class="in">' + TABS.map(x => '<a href="#' + x[0] + '"' + (x[0] === t ? ' class="on" aria-current="page"' : '') + '><i>' + x[2] + '</i><span>' + esc(x[1]) + '</span></a>').join('') + '</div></nav>' +
    '<div id="sh"></div><div id="vw"></div><input type="file" id="upf" accept="image/*,application/pdf" multiple hidden><input type="file" id="upph" accept="image/*" multiple hidden>';
  if (t === 'home') {
    placeTrain(); wireDeck();
  }
  freshLeg = -1;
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
let sheetNew = false;
function showSheet() {
  const s = document.getElementById('sh'); if (s) s.innerHTML = sheet ? sheetHtml() : '';
  if (sheet && sheetNew && s && s.firstChild) {
    s.firstChild.classList.add('in');
    const box = sheet.f && document.getElementById('f-' + sheet.f);
    if (box) { box.focus({preventScroll:true}); if (box.setSelectionRange) box.setSelectionRange(box.value.length, box.value.length); box.scrollIntoView({block:'center'}); }
  }
  sheetNew = false; setLock(!!(sheet || viewDoc));
}
function closeSheet() {
  const el = document.getElementById('sheet'), trip = sheet && sheet.kind === 'trip';
  sheet = null; delArm = false; setLock(!!viewDoc);
  if (trip) { const h = ROOT.querySelector('.top h1'); if (h) h.textContent = S.title; }
  if (!el || calm()) { showSheet(); return; }
  el.classList.remove('in'); el.classList.add('out'); el.removeAttribute('id');
  setTimeout(() => { if (el.isConnected) el.remove(); }, 170);
}

/* ---------- sheets ---------- */
/* fields: key, label, type, placeholder or options, h = half width, m = under More details,
   f = only for flights, g = only for buses and other rides (a box that holds something always shows) */
const F = {
  item:[['n', 'What', 'text', 'Dinner, boat ride…'], ['t', 'Time', 'time'], ['d', 'Notes', 'textarea', '', 'm'], ['p', 'Place on the map', 'text', '', 'm'], ['u', 'Link', 'url', 'https://', 'm']],
  stay:[['city', 'City', 'text'], ['name', 'Place', 'text'], ['inD', 'Check in', 'date', '', 'h'], ['outD', 'Check out', 'date', '', 'h'], ['inT', 'Check in time', 'text', '14:00', 'hm'], ['outT', 'Check out time', 'text', '11:00', 'hm'], ['addr', 'Address', 'textarea', '', 'm'], ['ref', 'Booking ref', 'text', '', 'm'], ['note', 'Notes', 'textarea', '', 'm']],
  leg:[['k', 'How', 'pick', KINDS], ['from', 'From', 'text', '', 'h'], ['to', 'To', 'text', '', 'h'], ['date', 'Date', 'date'], ['dt', 'Leaves', 'text', '09:35', 'h'], ['at', 'Arrives', 'text', '16:40', 'h'], ['st', 'Status', 'pick', [['todo', 'To book'], ['booked', 'Booked']]],
    ['fc', 'From airport code', 'text', 'SYD', 'hm', 'f'], ['tc', 'To airport code', 'text', 'SGN', 'hm', 'f'], ['pu', 'Pickup', 'textarea', '', 'm', 'g'], ['pm', 'Pickup map link', 'url', 'https://', 'm', 'g'], ['dr', 'Drop-off', 'textarea', '', 'm', 'g'], ['ad', 'Arrives on another day', 'date', '', 'm'], ['carrier', 'Airline or company', 'text', '', 'm'], ['no', 'Flight number', 'text', '', 'hm', 'f'], ['term', 'Terminal', 'text', '', 'hm', 'f'], ['ref', 'Booking ref', 'text', '', 'm'], ['p', 'Place on the map', 'text', '', 'm'], ['u', 'Link', 'url', 'https://', 'm'], ['note', 'Notes', 'textarea', '', 'm']],
  day:[['title', 'Title', 'text', 'Beach day'], ['desc', 'Short description', 'text']],
  doc:[['name', 'Name', 'text']],
  trip:[['title', 'Trip name', 'text'], ['start', 'First day', 'date', '', 'h'], ['end', 'Last day', 'date', '', 'h'], ['home', 'Starting from', 'text', 'Sydney']]
};
const SMALL = ['car', 'transfer'];
function target() {
  const {kind, d, i} = sheet;
  if (kind === 'item') return i < 0 ? {} : S.days[d].items[i];
  if (kind === 'stay') return i < 0 ? {} : S.stays[i];
  if (kind === 'day') return S.days[d];
  if (kind === 'doc') return ownerOf(sheet.ok, i).docs[sheet.j];
  if (kind === 'trip') return {title:S.title, home:S.home, start:first, end:last};
  return i < 0 ? {k:'flight', st:'todo'} : S.legs[i];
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
  const ttl = kind === 'item' ? (i < 0 ? 'Add to ' : 'Edit ') + wk(S.days[d].date) + ' ' + dm(S.days[d].date) : kind === 'stay' ? (i < 0 ? 'Add a stay' : 'Edit ' + o.city) :
    kind === 'day' ? 'Edit ' + wk(o.date) + ' ' + dm(o.date) : kind === 'trip' ? 'Edit trip' : kind === 'doc' ? 'Rename file' : (i < 0 ? 'Add a flight or bus' : short(o.from) + ' to ' + short(o.to));
  const field = ([k, lab, type, ph, at, only]) => {
    const half = /h/.test(at || '');
    const id = 'f-' + k, v = o[k] ?? '';
    if (kind === 'day' && k === 'title') ph = heading(o);
    let ctl;
    if (type === 'time') {
      const word = v && !clockOf(v), at0 = word ? 'keep' : v || i < 0 ? 'set' : 'any';
      return '<div class="fd when" role="radiogroup" aria-label="When"><span class="lab">When</span><div class="pick">' + [word && ['keep', v], ['set', 'Set a time'], ['any', 'Anytime']].filter(Boolean).map(p => '<label><input type="radio" name="tm" value="' + p[0] + '"' + (p[0] === at0 ? ' checked' : '') + '><span>' + esc(p[1]) + '</span></label>').join('') + '</div>' +
        '<input id="f-t" name="t" type="time" step="300" aria-label="Time" value="' + esc(clockOf(v) || defTime()) + '"></div>';
    }
    if (type === 'textarea') ctl = '<textarea id="' + id + '" name="' + k + '">' + esc(v) + '</textarea>';
    else if (type === 'pick') return '<div class="fd" role="radiogroup" aria-label="' + esc(lab) + '"><span class="lab">' + esc(lab) + '</span><div class="pick">' + ph.filter(p => k !== 'k' || !SMALL.includes(p[0]) || p[0] === v).map(p => '<label><input type="radio" name="' + k + '" value="' + p[0] + '"' + (p[0] === v ? ' checked' : '') + '><span>' + (k === 'k' ? ico(p[0]) : '') + p[1] + '</span></label>').join('') + '</div></div>';
    else if (type === 'select') ctl = '<select id="' + id + '" name="' + k + '">' + ph.map(p => '<option value="' + p[0] + '"' + (p[0] === v ? ' selected' : '') + '>' + p[1] + '</option>').join('') + '</select>';
    else ctl = '<input id="' + id + '" name="' + k + '" type="' + type + '" value="' + esc(v) + '"' + (ph ? ' placeholder="' + esc(ph) + '"' : '') + '>';
    return '<div class="fd' + (half ? ' h' : '') + (only && !v ? ' for-' + only : '') + '"><label for="' + id + '">' + esc(lab) + '</label>' + ctl + '</div>';
  };
  const all = F[kind], under = f => /m/.test(f[4] || '') && !(i >= 0 && f[1] === 'Notes'), main = all.filter(f => !under(f)), rest = all.filter(under);
  const fields = main.map(field).join('') + (rest.length ? '<details class="fd"' + (rest.some(f => o[f[0]]) ? ' open' : '') + '><summary>More details</summary><div class="fg">' + rest.map(field).join('') + '</div></details>' : '');
  const extra = kind === 'item' && o.p ? '<a class="maplink" href="' + esc(maps(o.p)) + '" target="_blank" rel="noopener">Open in Google Maps</a>' :
    kind === 'trip' ? '<button type="button" class="lout" data-logout>Forget the passcode on this phone</button>' : '';
  const canDel = i >= 0 && !['day', 'trip', 'doc'].includes(kind);
  return shell(ttl, '<div class="fg">' + fields + '</div>' + extra + (canDel ? '<button type="button" class="del" data-x="del">' + (delArm ? 'Tap again to delete' : 'Delete') + '</button>' : ''), SAVEF);
}
let cm = null, pendDel = null;
function openMenu(el, di, ii) {
  closeMenu();
  const it = S.days[di] && S.days[di].items[ii]; if (!it || !el) return;
  el.classList.add('lift');
  const m = document.createElement('div'); m.className = 'cmenu'; m.setAttribute('role', 'menu');
  m.innerHTML = '<button role="menuitem" data-cm="edit">' + I.pen + '<span>Edit</span></button>' + (it.t ? '<button role="menuitem" data-cm="any">' + CLOCKI + '<span>Move to Anytime</span></button>' : '') + '<button role="menuitem" class="cdel" data-cm="del">' + I.trash + '<span>Delete</span></button>';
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
function toast(m, ms, icon) { const old = document.querySelector('.toast'); if (old && icon) old.remove(); const el = toastEl(); el.textContent = m; if (icon) el.insertAdjacentHTML('afterbegin', icon); clearTimeout(toastT); toastT = setTimeout(() => el.remove(), ms || 3000); }

function rebuildDays(start, end) {
  if (!start || !end || end < start || nights(start, end) > 120) { toast('Check the first and last day.'); return false; }
  /* days outside the new dates leave the app but stay saved in offDays, and come back if the dates are widened again */
  const by = new Map((S.offDays || []).concat(S.days).map(d => [d.date, d])), out = [];
  for (let x = start; x <= end; x = addDays(x, 1)) { out.push(by.get(x) || {date:x, title:'', items:[]}); by.delete(x); }
  const had = new Set(S.days.map(d => d.date)), off = [...by.values()].filter(d => d.items.length || d.desc || d.title);
  S.days = out; S.offDays = off;
  const n = off.filter(d => had.has(d.date)).length;
  if (n) praise = 'Saved. Plans on ' + (n > 1 ? 'those days are' : 'that day are') + ' kept if you add ' + (n > 1 ? 'them' : 'it') + ' back';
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
  let win = false;
  F[kind].forEach(([k]) => { const el = form.elements[k]; const v = el ? el.value.trim() : ''; if (v) o[k] = v; });
  if (kind === 'item') {
    if (!o.n) { toast('Add a “What” first.'); return; }
    const prev = i >= 0 ? S.days[d].items[i] : null;
    const tm = form.elements.tm.value; if (tm === 'keep' && prev) o.t = prev.t; else if (tm === 'any') delete o.t;
    if (prev && prev.done) o.done = true;
    const was = vis(S.days[d]).length > 0;
    if (i < 0) S.days[d].items.push(o); else S.days[d].items[i] = o;
    if (!was) { win = true; praise = dm(S.days[d].date) + ' is planned'; }
  } else if (kind === 'stay') {
    if (!o.city || !o.inD || !o.outD) { toast('City and both dates are needed.'); return; }
    if (o.outD <= o.inD) { toast('Check-out has to be after check-in.'); return; }
    if (i >= 0 && S.stays[i].docs) o.docs = S.stays[i].docs;
    if (i < 0) S.stays.push(o); else S.stays[i] = o;
    S.stays.sort((a, b) => a.inD.localeCompare(b.inD));
    openS.clear();
  } else if (kind === 'leg') {
    if (!o.date || !o.from || !o.to) { toast('Date, from and to are needed.'); return; }
    if (i >= 0 && S.legs[i].docs) o.docs = S.legs[i].docs;
    if (o.k !== 'flight') o.big = i < 0 || S.legs[i].k !== o.k ? '1' : S.legs[i].big || ''; // keep it on the Transport page, or keep a short ride off it
    if (!o.big) delete o.big;
    const typed = i >= 0 ? twins(S.legs[i]) : [];
    if (i < 0) S.legs.push(o); else S.legs[i] = o;
    /* the hidden typed plan follows the new time, so the old time doesn't come back as a second line */
    typed.forEach(({day, it, end}) => {
      const t = clockOf(end === 'dep' ? o.dt : o.at), to = S.days.find(x => x.date === (end === 'dep' ? o.date : arrD(o)));
      if (!t || !to) return;
      it.t = t; if (to !== day) { day.items.splice(day.items.indexOf(it), 1); to.items.push(it); }
    });
    const key = l => l.date + ' ' + ((/\d{1,2}:\d{2}/.exec(l.dt || '') || ['99:99'])[0]).padStart(5, '0');
    S.legs.sort((a, b) => key(a).localeCompare(key(b))); openL.clear();
  } else if (kind === 'day') {
    const day = S.days[d]; day.title = o.title || ''; day.desc = o.desc || '';
  } else if (kind === 'doc') {
    target().name = (o.name || 'Confirmation').slice(0, 80);
  } else if (kind === 'trip') {
    if (!rebuildDays(o.start, o.end)) return;
    S.title = o.title || S.title; S.home = o.home || S.home;
  }
  sheet = null; setLock(false); render(); save();
  if (win) { buzz(18); burst(ROOT.querySelector('.chip.cur b')); }
}
function remove() {
  const {kind, d, i} = sheet;
  const ownDocs = kind === 'stay' ? S.stays[i].docs : kind === 'leg' ? S.legs[i].docs : null;
  if (kind === 'item' || kind === 'iact') { S.days[d].items.splice(i, 1); opened.clear(); }
  else if (kind === 'stay') { S.stays.splice(i, 1); openS.clear(); }
  else if (kind === 'leg') { dropLeg(i); openL.clear(); }
  (ownDocs || []).forEach(dc => dropFile(dc.id));
  sheet = null; delArm = false; setLock(false); render(); save();
}

/* ---------- gestures ---------- */
let drag = null, holdT = 0, skipClick = false;
function minuteAt(y) {
  const rows = drag.tl.querySelectorAll('.hr'); let row = rows[0];
  rows.forEach(rw => { if (rw.getBoundingClientRect().top <= y) row = rw; });
  const rr = row.getBoundingClientRect(), f = Math.max(0, Math.min(1, (y - rr.top) / rr.height));
  return Math.max(0, Math.min(1425, +row.dataset.h * 60 + Math.round(f * 4 * (+row.dataset.n || 1)) * 15));
}
function moveDrag(y) {
  if (!drag.moved && Math.abs(y - drag.y0) > 6) { drag.moved = true; if (cm) { const c = cm; cm = null; c.m.remove(); c.scrim.remove(); c.el.classList.remove('lift'); } }
  drag.y = y;
  drag.card.style.transform = 'translateY(' + (y - drag.y0 + drag.slide.scrollTop - drag.s0) + 'px)';
  /* above the hours is Anytime, below it a timed card takes the time its top edge is on, an untimed one the time under the finger */
  drag.any = y < drag.tl.getBoundingClientRect().top - 4; drag.m = drag.any ? null : minuteAt(y - drag.off);
  drag.zone.classList.toggle('over', drag.moved && drag.any);
  drag.tl.querySelectorAll('.hr').forEach(rw => rw.classList.toggle('over', drag.moved && !drag.any && drag.m >= +rw.dataset.h * 60 && drag.m < (+rw.dataset.h + +rw.dataset.n) * 60));
  const tt = drag.card.querySelector('.tt'); if (tt && drag.moved) tt.textContent = drag.any ? 'Anytime' : fmtT(hhmm(drag.m));
}
function dragLoop() {
  if (!drag) return;
  const top = drag.slide.getBoundingClientRect().top;
  if (drag.moved && drag.y < top + 50) drag.slide.scrollTop -= 10;
  else if (drag.moved && drag.y > innerHeight - 150) drag.slide.scrollTop += 10;
  moveDrag(drag.y); requestAnimationFrame(dragLoop);
}
function beginDrag(card, y) {
  const slide = card.closest('.slide'), tl = slide && slide.querySelector('.tl'), zone = slide && slide.querySelector('.anyt');
  if (!tl || !zone) return;
  drag = {card, slide, tl, zone, any:false, di:+card.dataset.d, ii:+card.dataset.i, y0:y, s0:slide.scrollTop, off:card.closest('.anyt') ? 0 : y - card.getBoundingClientRect().top, y, m:null, moved:false};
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
  const t = d.any ? '' : d.m != null ? hhmm(d.m) : null;
  if (ok && d.moved && it && t != null && (t ? clockOf(it.t) !== t : it.t)) setTime(d.di, d.ii, t); else render();
}
/* a new time (or none, for Anytime) for one plan, with a way back */
function setTime(di, ii, t) {
  const day = S.days[di], it = day && day.items[ii]; if (!it) return;
  const old = it.t || '', {date} = day, {n} = it;
  const put = (from, to) => { const f = d => { const x = d.days.find(q => q.date === date), y = x && x.items.find(q => q.n === n && (q.t || '') === from); if (y) { if (to) y.t = to; else delete y.t; } }; f(S); render(); save(f, true); };
  put(old, t); buzz(12);
  const c = ROOT.querySelector('.ti[data-d="' + di + '"][data-i="' + ii + '"]'); if (c) c.classList.add('land');
  const el = toastEl(); el.innerHTML = '<span>' + (t ? 'Moved to ' + esc(fmtT(t)) : 'Moved to Anytime') + '</span><button class="undo">Undo</button>';
  el.querySelector('.undo').addEventListener('click', () => { clearTimeout(toastT); el.remove(); put(t, old); });
  clearTimeout(toastT); toastT = setTimeout(() => el.remove(), 5000);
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
  const gp = e.target.closest('.grip');
  if (gp && !drag) { closeMenu(); beginDrag(gp.closest('.ti'), e.clientY); return; }
  const row = e.target.closest('.icard[data-tog]');
  if (row) { longPress(row, e, () => { const [di, ii] = row.dataset.tog.split(':').map(Number); try { navigator.vibrate && navigator.vibrate(12); } catch (er) {} openMenu(row, di, ii); }); return; }
  const card = e.target.closest('.ti.ed');
  if (card && !drag) longPress(card, e, (x, y) => { beginDrag(card, y); openMenu(card, +card.dataset.d, +card.dataset.i); });
});
ROOT.addEventListener('contextmenu', e => { if (e.target.closest('.icard,.ti')) e.preventDefault(); });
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
function openSheet(s) { sheet = s; delArm = false; sheetNew = true; showSheet(); }
function tick(btn) {
  const [di, ii] = btn.dataset.tick.split(':').map(Number), day = S.days[di], it = day && day.items[ii]; if (!it) return;
  const want = !it.done; if (want) it.done = true; else delete it.done;
  const li = btn.closest('.ov2'), chip = ROOT.querySelectorAll('.chip')[di], all = dayDone(day);
  li.classList.toggle('dn', want); btn.setAttribute('aria-pressed', want);
  if (chip) chip.classList.toggle('al', all);
  if (want) { buzz(all ? [20, 40, 30] : 12); burst(btn); }
  if (want && all) { praise = 'Day ' + (di + 1) + ' done'; setTimeout(() => burst(chip && chip.querySelector('b')), 180); }
  const date = day.date, n = it.n, t = it.t || '';
  save(d => { const x = d.days.find(q => q.date === date), y = x && x.items.find(q => q.n === n && (q.t || '') === t); if (y) { if (want) y.done = true; else delete y.done; } }, true);
}
function book(i) {
  const l = S.legs[i]; if (!l) return;
  l.st = 'booked'; freshLeg = i; buzz(18);
  const {date, from, to} = l; praise = 'Booked'; openL.delete(i);
  render(); burst(ROOT.querySelector('#leg-' + i + ' .stamp'));
  save(d => { const x = d.legs.find(q => q.date === date && q.from === from && q.to === to); if (x) x.st = 'booked'; }, true);
}
ROOT.addEventListener('click', e => {
  if (!S) return;
  if (skipClick) { skipClick = false; e.preventDefault(); return; }
  const db = e.target.closest('[data-del]');
  if (db) {
    const key = db.dataset.del;
    if (delKey !== key) { resetDel(); delKey = key; db.classList.add('arm'); db.querySelector('span').textContent = 'Confirm'; return; }
    const [k, i] = [key.split(':')[0], +key.split(':')[1]], own = ownerOf(k, i);
    ((own && own.docs) || []).forEach(dc => dropFile(dc.id));
    if (k === 'stay') S.stays.splice(i, 1); else dropLeg(i);
    openL.clear(); openS.clear();
    swOpen = null; delKey = ''; render(); save(); return;
  }
  const swe = e.target.closest('.swe');
  if (swe) { closeSw(); openSheet({kind:swe.dataset.edit, d:0, i:+swe.dataset.i}); return; }
  const tk = e.target.closest('[data-tick]'); if (tk) { tick(tk); return; }
  const bk = e.target.closest('[data-book]'); if (bk) { book(+bk.dataset.book); return; }
  if (e.target.closest('[data-additem]')) { openSheet({kind:'item', d:cur, i:-1}); return; }
  if (e.target.closest('[data-tripedit]')) { openSheet({kind:'trip', d:0, i:0}); return; }
  if (e.target.closest('[data-logout]')) { lockOut(''); return; }
  const g = e.target.closest('[data-go]');
  if (g && S.days.length) {
    const i = Math.max(0, S.days.findIndex(d => d.date === g.dataset.go));
    if (tab() !== 'itinerary') { cur = i; location.hash = 'itinerary'; } else go(i, true);
    return;
  }
  const tt = e.target.closest('[data-tabto]'); if (tt) { location.hash = tt.dataset.tabto; return; }
  const ao = e.target.closest('[data-addown]'); if (ao) { openSheet({kind:ao.dataset.addown, d:0, i:-1}); return; }
  const vw = e.target.closest('[data-view]');
  if (vw) { if (vw.dataset.view !== view) { view = vw.dataset.view; lsSet(VIEWK, view); resetY = true; render(); } return; }
  const de = e.target.closest('[data-dayedit]');
  if (de) { openSheet({kind:'day', d:+de.dataset.dayedit, i:0}); return; }
  const lg = e.target.closest('[data-leg]');
  if (lg && !e.target.closest('.doc') && tab() !== 'transport') { e.preventDefault(); const n = lg.dataset.leg; openL.clear(); openL.add(+n); location.hash = 'transport'; setTimeout(() => { const el = document.getElementById('leg-' + n); if (el) el.scrollIntoView({block:'center'}); }, 30); return; }
  if (e.target.closest('[data-vclose]') || e.target.id === 'viewer') { viewDoc = null; showViewer(); return; }
  if (e.target.closest('[data-vren]')) { const [k, i, j] = viewDoc; viewDoc = null; showViewer(); openSheet({kind:'doc', ok:k, i, j, d:0, f:'name'}); return; }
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
  /* in the home screen app a PDF would replace the app with no way back, so it opens in the phone's own share screen */
  const pdf = e.target.closest('a[data-fhref]');
  if (pdf && installed() && blobs.has(pdf.href) && navigator.canShare) {
    const b = blobs.get(pdf.href), f = new File([b], /\.pdf$/i.test(pdf.download) ? pdf.download : (pdf.download || 'File') + '.pdf', {type:b.type});
    if (navigator.canShare({files:[f]})) { e.preventDefault(); navigator.share({files:[f]}).catch(() => {}); return; }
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
  if (ed) { openSheet({kind:ed.dataset.edit, d:+ed.dataset.d || 0, i:+ed.dataset.i, f:ed.dataset.f}); return; }
  if (e.target.closest('.more')) return;
  const lt = e.target.closest('[data-lt]');
  if (lt) { toggleLeg(lt); return; }
  const st = e.target.closest('[data-st]');
  if (st) { toggleStay(st); return; }
  const tg = e.target.closest('[data-tog]');
  if (tg) toggleItem(tg);
});
function toggleLeg(el) {
  const i = +el.dataset.lt, a = el.closest('.tk');
  if (openL.has(i)) openL.delete(i); else openL.add(i);
  a.outerHTML = legCard(S.legs[i], i, true);
  const f = ROOT.querySelector('[data-lt="' + i + '"]'); if (f) f.focus({preventScroll:true});
}
function toggleStay(el) {
  const i = +el.dataset.st;
  if (openS.has(i)) openS.delete(i); else openS.add(i);
  el.closest('.tk').outerHTML = stayCard(S.stays[i], i);
  const f = ROOT.querySelector('[data-st="' + i + '"]'); if (f) f.focus({preventScroll:true});
}
function toggleItem(el) {
  const k = el.dataset.tog, [di, ii] = k.split(':').map(Number), it = S.days[di] && S.days[di].items[ii];
  if (!it) return;
  if (opened.has(k)) opened.delete(k); else opened.add(k);
  if (el.classList.contains('ti')) el.outerHTML = tlCard(it, di, ii, atMin(it.t) || {ex:true}); else el.closest('.ov2').outerHTML = ovRow(it, di, ii);
  const f = ROOT.querySelector('[data-tog="' + k + '"]'); if (f) f.focus({preventScroll:true});
}
ROOT.addEventListener('keydown', e => {
  if (!S) return;
  if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('hcard') && !e.target.href) { e.preventDefault(); e.target.click(); return; }
  const lt = e.target.closest && e.target.closest('[data-lt],[data-st]');
  if (lt && (e.key === 'Enter' || e.key === ' ') && e.target === lt) { e.preventDefault(); lt.click(); return; }
  const tg = e.target.closest && e.target.closest('[data-tog]');
  if (tg && (e.key === 'Enter' || e.key === ' ') && e.target === tg) { e.preventDefault(); toggleItem(tg); }
});
document.addEventListener('click', e => {
  if (!cm) return;
  const b = e.target.closest('[data-cm]');
  if (e.target.classList.contains('cscrim')) { e.preventDefault(); closeMenu(); return; }
  if (!b) return;
  const {di, ii} = cm; closeMenu();
  if (b.dataset.cm === 'edit') openSheet({kind:'item', d:di, i:ii}); else if (b.dataset.cm === 'any') setTime(di, ii, ''); else deleteItem(di, ii);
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
ROOT.addEventListener('input', e => {
  if (!sheet || sheet.kind !== 'trip') return;
  const f = e.target.form, h = ROOT.querySelector('.top h1');
  if (h) h.textContent = f.elements.title.value.trim() || S.title;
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

/* ---------- fitting the phone ---------- */
const installed = () => navigator.standalone === true || matchMedia('(display-mode:standalone)').matches;
/* On an iPhone, a home screen app is drawn behind the clock, yet the height the phone reports leaves the clock's strip out,
   so everything pinned to the bottom ends up that much too high. Only when that is what the numbers show, use the whole screen. */
const edge = side => { const p = document.createElement('i'); p.style.cssText = 'position:fixed;visibility:hidden;height:0;width:0;padding-top:var(--' + side + ')'; document.body.append(p); const n = parseFloat(getComputedStyle(p).paddingTop) || 0; p.remove(); return n; };
let fitW = 0;
function fitScreen() {
  const h = document.documentElement, turned = fitW !== innerWidth; fitW = innerWidth;
  const app = navigator.standalone === true && edge('sat') > 0;
  h.classList.toggle('app', app); if (app) h.style.setProperty('--veil', edge('sat') > 40 ? '36px' : '16px'); else h.style.removeProperty('--veil');
  const full = (innerWidth > innerHeight ? Math.min : Math.max)(screen.width, screen.height), top = edge('sat'), gap = full - innerHeight;
  if (app && gap >= 0 && gap <= top + edge('sab') + 2) h.style.setProperty('--app', full + 'px');
  else if (turned) h.style.removeProperty('--app');
}
addEventListener('resize', fitScreen); addEventListener('pageshow', fitScreen); document.addEventListener('visibilitychange', fitScreen);
fitScreen(); [100, 500, 1500].forEach(ms => setTimeout(fitScreen, ms));
/* the keyboard covers the page instead of resizing it, so forms are fitted to the part that is still in view */
const vv = window.visualViewport;
function fitKeyboard() {
  const h = document.documentElement, typing = /^(INPUT|TEXTAREA)$/.test((document.activeElement || {}).tagName || '');
  const open = typing && vv.scale < 1.05 && h.clientHeight - vv.height > 120;
  h.classList.toggle('kb', open);
  if (!open) { h.style.removeProperty('--vh'); h.style.removeProperty('--vt'); if (scrollY) scrollTo(0, 0); return; }
  h.style.setProperty('--vh', Math.round(vv.height) + 'px'); h.style.setProperty('--vt', Math.round(vv.offsetTop) + 'px');
  const el = document.activeElement, box = el.closest('.sbody'); if (!box) return;
  const a = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  if (a.bottom > b.bottom - 12) box.scrollTop += Math.min(a.bottom - b.bottom + 12, a.top - b.top - 32); else if (a.top < b.top + 28) box.scrollTop -= b.top + 28 - a.top;
}
if (vv) { vv.addEventListener('resize', fitKeyboard); vv.addEventListener('scroll', fitKeyboard); document.addEventListener('focusout', () => setTimeout(fitKeyboard, 60)); document.addEventListener('focusin', () => setTimeout(fitKeyboard, 350)); }
/* a home screen copy can stay open for days: when it comes back into view it checks for a newer version of the app and loads it once */
const MINE = +((/\?v=(\d+)/.exec((document.currentScript || {}).src || '') || [])[1] || 0);
let checked = Date.now();
async function freshen() {
  if (!MINE || document.hidden || Date.now() - checked < 60000) return;
  checked = Date.now();
  try {
    const t = await (await fetch(location.pathname + location.search, {cache:'reload'})).text(), v = +((/app\.js\?v=(\d+)/.exec(t) || [])[1] || 0);
    if (v <= MINE || sessionStorage.getItem('trip-up') === String(v) || sheet || saving || pendDel || viewDoc || gal != null || drag || cm) return;
    sessionStorage.setItem('trip-up', String(v)); location.reload();
  } catch (e) {}
}
document.addEventListener('visibilitychange', freshen);

/* ---------- start ---------- */
render();
const saved = localStorage.getItem(CODEK);
if (saved && configured()) unlock(saved);
})();
