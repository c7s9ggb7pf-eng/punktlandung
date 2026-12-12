// Punktlandung 1.22 – mehrere Konten auf einem Gerät.
// Das aktive Konto nutzt die normalen pl.*-Schlüssel. Beim Wechsel wird alles davon in pl.acc.<Konto> „weggepackt“
// und das andere Konto wieder ausgepackt. Liste der Konten: pl.accounts, aktives Konto: pl.active.
import { idbPut } from './lib.js';

const GLOBAL = /^pl\.(accounts|active|adding|acc\..+)$/;
const ls = () => globalThis.localStorage;
const get = (k, fb) => { try { const v = ls().getItem(k); return v == null ? fb : JSON.parse(v); } catch { return fb; } };
const set = (k, v) => { try { if (v == null) ls().removeItem(k); else ls().setItem(k, JSON.stringify(v)); } catch { /* egal */ } };

/** Eindeutig je Untis-Zugang – derselbe Login auf einem anderen Gerät ergibt denselben Schlüssel. */
export const keyOf = (acc) => (acc?.server && acc?.user ? `${acc.server}|${acc.school}|${acc.user}`.toLowerCase() : null);

export const list = () => get('pl.accounts', []);
export const active = () => get('pl.active', null);
export const others = () => list().filter((a) => a.key !== active());
export const adding = () => get('pl.adding', null);
export const setAdding = (v) => set('pl.adding', v);

/** Konto in die Liste eintragen bzw. aktualisieren und als aktiv merken. */
export function remember(acc, label) {
  const key = keyOf(acc);
  if (!key) return null;
  const all = list();
  const entry = { key, id: acc.id || null, name: label || acc.user, school: acc.schoolName || acc.school || '', teacher: !!acc.teacher };
  const i = all.findIndex((a) => a.key === key);
  if (i >= 0) {
    if (JSON.stringify({ ...all[i], ...entry, id: entry.id || all[i].id }) === JSON.stringify(all[i]) && active() === key) return key;
    all[i] = { ...all[i], ...entry, id: entry.id || all[i].id };
  } else all.push(entry);
  set('pl.accounts', all);
  set('pl.active', key);
  return key;
}

const accountKeys = () => Object.keys(ls()).filter((k) => k.startsWith('pl.') && !GLOBAL.test(k));

/** Daten des aktiven Kontos wegpacken (danach ist das Gerät „leer“). */
export function stash(key) {
  if (!key) return;
  const bundle = {};
  for (const k of accountKeys()) bundle[k] = ls().getItem(k);
  for (const k of Object.keys(bundle)) ls().removeItem(k);
  try {
    ls().setItem('pl.acc.' + key, JSON.stringify(bundle));
  } catch (e) { // Speicher voll → zurück, nichts verlieren
    for (const [k, v] of Object.entries(bundle)) ls().setItem(k, v);
    throw e;
  }
  set('pl.active', null);
  idbPut('token', null);
  idbPut('grades', null);
}

/** Weggepacktes Konto wieder auspacken und aktiv machen. */
export function unstash(key) {
  const bundle = get('pl.acc.' + key, null);
  if (!bundle) return false;
  for (const k of accountKeys()) ls().removeItem(k);
  for (const [k, v] of Object.entries(bundle)) if (typeof v === 'string') ls().setItem(k, v);
  ls().removeItem('pl.acc.' + key);
  set('pl.active', key);
  try { idbPut('token', JSON.parse(bundle['pl.token'] || 'null')); } catch { /* egal */ }
  try { idbPut('grades', JSON.parse(bundle['pl.grades'] || 'null')); } catch { /* egal */ }
  return true;
}

export const hasStash = (key) => ls().getItem('pl.acc.' + key) != null;

/** Konto vom Gerät entfernen (Liste + weggepackte Daten). */
export function forget(key) {
  set('pl.accounts', list().filter((a) => a.key !== key));
  ls().removeItem('pl.acc.' + key);
  if (active() === key) set('pl.active', null);
}

/** Alle Daten des aktiven Kontos vom Gerät löschen (beim Abmelden, wenn noch andere Konten da sind). */
export function wipeActive() {
  for (const k of accountKeys()) ls().removeItem(k);
  idbPut('token', null);
  idbPut('grades', null);
}

/** Konto für eine Mitteilung (?acc=<Server-ID>) finden. */
export const byId = (id) => list().find((a) => a.id && a.id === id) || null;
