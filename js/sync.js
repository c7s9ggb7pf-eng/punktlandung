// Punktlandung 1.22 – Sync: Noten, Lernstand, eigene Karteikarten und Einstellungen liegen zusätzlich beim Konto.
// So sieht man mit demselben Untis-Login auf jedem Gerät dasselbe. Die neueste Änderung gewinnt.
// Beim ersten Abgleich eines Kontos wird nichts überschrieben: Weichen die Noten ab, fragt die App nach.

const META = 'pl.sync';
const LS_KEY = /^pl\.(grades|prefs|examLog|(?:study|cards)\.[A-Za-z0-9_-]{1,64})$/;

/** Server-Schlüssel zu einem localStorage-Schlüssel (pl.grades → grades), sonst null. */
export const keyOf = (ls) => LS_KEY.exec(ls)?.[1] ?? null;
const lsOf = (k) => 'pl.' + k;

let deps = null; // { api, storage, now, onChange }
let timer = null;
let running = null;
let again = false;
let off = false; // Server kennt „sync“ noch nicht (alte Version) → für diese Sitzung aus
let applying = false;

export function init(d) {
  deps = { storage: globalThis.localStorage, now: () => Date.now(), ...d };
  off = false;
}

const store = () => deps.storage;
function meta() {
  try { return { at: {}, dirty: {}, since: null, ...JSON.parse(store().getItem(META) || '{}') }; } catch { return { at: {}, dirty: {}, since: null }; }
}
const saveMeta = (m) => { try { store().setItem(META, JSON.stringify(m)); } catch { /* egal */ } };
function readLocal(k) {
  const v = store().getItem(lsOf(k));
  if (v == null) return null;
  try { return JSON.parse(v); } catch { return null; }
}
function writeLocal(k, d) {
  applying = true;
  try {
    if (d == null) store().removeItem(lsOf(k));
    else store().setItem(lsOf(k), JSON.stringify(d));
  } catch { /* voll – dann eben beim nächsten Mal */ } finally { applying = false; }
}
const localKeys = () => Object.keys(store()).map(keyOf).filter(Boolean);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const hasGrades = (g) => !!(g && Array.isArray(g.entries) && (g.entries.length || g.subjects?.length));

/** Wird bei jedem Speichern aufgerufen (lib.js → touch). */
export function markDirty(ls) {
  const k = keyOf(ls);
  if (!k || !deps || applying) return;
  const m = meta();
  m.at[k] = Math.max(deps.now(), (m.at[k] || 0) + 1);
  m.dirty[k] = 1;
  saveMeta(m);
  clearTimeout(timer);
  timer = setTimeout(() => syncNow().then((r) => r && deps.onChange?.(r)), 1500);
}

/** Gleicht ab. Ergebnis: { changed: Set<key>, conflict?: { server, local, at } } oder null (aus/offline). */
export function syncNow() {
  if (!deps || off) return Promise.resolve(null);
  if (running) { again = true; return running; }
  running = (async () => {
    try {
      let r = await once();
      while (again) { again = false; const r2 = await once(); if (r2) r = { ...r2, changed: new Set([...(r?.changed || []), ...r2.changed]), conflict: r?.conflict || r2.conflict }; }
      return r;
    } finally { running = null; }
  })();
  return running;
}

async function once() {
  const m = meta();
  try {
    // Offene Nachfrage (Noten weichen ab) → beim nächsten Start noch einmal fragen.
    return m.since && !m.hold?.length ? await regular(m) : await first(m);
  } catch (e) {
    if (e?.status === 404 || e?.status === 400) off = true; // Server noch ohne Sync
    return null;
  }
}

/** Erster Abgleich dieses Kontos auf diesem Gerät: nichts blind überschreiben. */
async function first(m) {
  const r = await deps.api('sync', { put: [] });
  const changed = new Set();
  let conflict = null;
  const onServer = new Set();
  for (const it of r.items || []) {
    onServer.add(it.k);
    const local = readLocal(it.k);
    if (it.d == null) { // auf einem anderen Gerät gelöscht
      if (local == null) m.at[it.k] = it.at;
      else { m.at[it.k] = Math.max(deps.now(), it.at + 1); m.dirty[it.k] = 1; }
      continue;
    }
    if (local == null || same(local, it.d)) {
      if (local == null) { writeLocal(it.k, it.d); changed.add(it.k); }
      m.at[it.k] = it.at;
      continue;
    }
    if (it.k === 'grades') {
      if (!hasGrades(local)) { writeLocal(it.k, it.d); changed.add(it.k); m.at[it.k] = it.at; }
      else if (!hasGrades(it.d)) { m.at[it.k] = Math.max(deps.now(), it.at + 1); m.dirty[it.k] = 1; }
      else conflict = { server: it.d, local, at: it.at }; // fragt die App
      continue;
    }
    // Lernstand, Karten, Einstellungen: was im Konto steht, gilt.
    writeLocal(it.k, it.d);
    changed.add(it.k);
    m.at[it.k] = it.at;
  }
  for (const k of localKeys()) {
    if (onServer.has(k)) continue;
    m.at[k] = Math.max(m.at[k] || 0, deps.now());
    m.dirty[k] = 1;
  }
  m.since = r.now;
  m.hold = conflict ? ['grades'] : [];
  saveMeta(m);
  const r2 = await regular(meta());
  return { changed: new Set([...changed, ...(r2?.changed || [])]), conflict };
}

async function regular(m) {
  const keys = Object.keys(m.dirty).filter((k) => !(m.hold || []).includes(k));
  const sentAt = {};
  const put = keys.map((k) => { sentAt[k] = m.at[k]; return { k, d: readLocal(k), at: m.at[k] || deps.now() }; });
  const r = await deps.api('sync', { put, since: m.since });
  const m2 = meta(); // inzwischen gespeicherte Änderungen nicht verlieren
  const changed = new Set();
  const hold = new Set(m2.hold || []);
  for (const it of r.items || []) {
    if (hold.has(it.k)) continue; // wartet auf die Antwort des Users
    if ((m2.at[it.k] || 0) >= it.at) continue;
    if (m2.dirty[it.k] && !(it.k in sentAt)) continue; // lokal neu, wird gleich hochgeladen
    writeLocal(it.k, it.d);
    m2.at[it.k] = it.at;
    delete m2.dirty[it.k];
    changed.add(it.k);
  }
  for (const k of keys) if (m2.at[k] === sentAt[k]) delete m2.dirty[k];
  m2.since = r.now;
  saveMeta(m2);
  return { changed };
}

/** Antwort auf die Nachfrage beim ersten Abgleich. keep = 'here' | 'account'. */
export function resolve(conflict, keep) {
  const m = meta();
  m.hold = (m.hold || []).filter((k) => k !== 'grades');
  if (keep === 'account') {
    try { store().setItem('pl.grades.prev', JSON.stringify(conflict.local)); } catch { /* egal */ }
    writeLocal('grades', conflict.server);
    m.at.grades = conflict.at;
    delete m.dirty.grades;
    saveMeta(m);
    return;
  }
  try { store().setItem('pl.grades.prev', JSON.stringify(conflict.server)); } catch { /* egal */ }
  m.at.grades = Math.max(deps.now(), conflict.at + 1);
  m.dirty.grades = 1;
  saveMeta(m);
  syncNow().then((r) => r && deps.onChange?.(r));
}

/** Für den Kontowechsel: offene Änderungen noch schnell hochladen (max. ~4 s). */
export async function flush() {
  clearTimeout(timer);
  if (!deps || off || !Object.keys(meta().dirty).length) return;
  await Promise.race([syncNow(), new Promise((r) => setTimeout(r, 4000))]).catch(() => {});
}
