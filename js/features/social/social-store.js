// =============================================================
// social-store.js — Dati del micro social in memoria (riepiloghi per elemento)
// =============================================================
// Ogni barra delle reazioni «guarda» un elemento (movimento o intervento). Le richieste dei riepiloghi di una
// stessa lista vengono raggruppate in UNA sola chiamata al database. Cambiando una reazione la barra si aggiorna
// subito (ottimistico) e poi si riallinea con la risposta del server; se fallisce torna com'era.

import { socialReact, socialSummary } from '../../data/supabase.js';

const cache = new Map(); // "tipo:id" -> { r: { chiave: n }, mine: chiave|null, c: n commenti }
const watchers = new Map(); // "tipo:id" -> Set<{ fn, el, seen }>
const pending = new Map(); // tipo -> Set<id> da caricare
let flushTimer = null;

const keyOf = (type, id) => `${type}:${id}`;
const emptySummary = () => ({ r: {}, mine: null, c: 0 });
const normalize = (row) => ({ r: { ...(row?.reactions || {}) }, mine: row?.mine || null, c: row?.comments || 0 });

export function getSummary(type, id) {
  return cache.get(keyOf(type, id)) || emptySummary();
}

export const totalReactions = (s) => Object.values(s.r || {}).reduce((a, n) => a + n, 0);

/** Reazioni presenti, dalla più usata (a parità: ordine del catalogo) */
export function topReactions(s, max = 3) {
  return Object.entries(s.r || {})
    .filter(([, n]) => n > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, max)
    .map(([key]) => key);
}

function emit(key) {
  const set = watchers.get(key);
  if (!set) return;
  const [type, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
  for (const w of [...set]) {
    if (w.el?.isConnected) w.seen = true;
    else if (w.seen) {
      set.delete(w); // l'elemento è uscito dalla pagina (elenco ridisegnato): non serve più aggiornarlo
      continue;
    }
    try {
      w.fn(getSummary(type, id));
    } catch (err) {
      console.error(err);
    }
  }
  if (!set.size) watchers.delete(key);
}

/**
 * Segue un elemento: `fn(riepilogo)` viene chiamata appena i dati ci sono e a ogni cambiamento.
 * `el` = nodo della barra: quando esce dalla pagina il controllo si interrompe da solo.
 * Ritorna la funzione per smettere di seguire.
 */
export function watchSummary(type, id, fn, el = null) {
  const key = keyOf(type, id);
  const w = { fn, el, seen: false };
  if (!watchers.has(key)) watchers.set(key, new Set());
  watchers.get(key).add(w);
  if (cache.has(key)) {
    try {
      fn(cache.get(key));
    } catch (err) {
      console.error(err);
    }
  } else {
    if (!pending.has(type)) pending.set(type, new Set());
    pending.get(type).add(id);
    clearTimeout(flushTimer);
    flushTimer = setTimeout(flushPending, 40);
  }
  return () => watchers.get(key)?.delete(w);
}

async function loadMany(type, ids) {
  // Una sola richiesta per un massimo di 400 elementi
  for (let i = 0; i < ids.length; i += 400) {
    const chunk = ids.slice(i, i + 400);
    const rows = await socialSummary(type, chunk);
    const byId = new Map(rows.map((r) => [r.target_id, r]));
    for (const id of chunk) {
      const row = byId.get(id);
      cache.set(keyOf(type, id), row ? normalize(row) : emptySummary());
      emit(keyOf(type, id));
    }
  }
}

async function flushPending() {
  const batches = [...pending.entries()];
  pending.clear();
  for (const [type, set] of batches) {
    try {
      await loadMany(type, [...set]);
    } catch (err) {
      // Offline o funzione non ancora creata: la barra resta vuota (si può comunque riprovare toccandola)
      console.warn('Reazioni non disponibili.', err);
      for (const id of set) {
        if (!cache.has(keyOf(type, id))) {
          cache.set(keyOf(type, id), emptySummary());
          emit(keyOf(type, id));
          cache.delete(keyOf(type, id)); // non si ricorda l'esito: alla prossima apertura si riprova
        }
      }
    }
  }
}

/** Ricarica i riepiloghi di tutti gli elementi attualmente seguiti (un cambiamento in arrivo dal tempo reale) */
export async function refreshWatched() {
  const byType = new Map();
  for (const [key, set] of watchers) {
    for (const w of [...set]) if (w.seen && !w.el?.isConnected) set.delete(w);
    if (!set.size) {
      watchers.delete(key);
      continue;
    }
    const type = key.slice(0, key.indexOf(':'));
    const id = key.slice(key.indexOf(':') + 1);
    if (!byType.has(type)) byType.set(type, []);
    byType.get(type).push(id);
  }
  for (const [type, ids] of byType) {
    try {
      await loadMany(type, ids);
    } catch (err) {
      console.warn('Aggiornamento reazioni non riuscito.', err);
    }
  }
}

/** Cambia la mia reazione (chiave) o la toglie (null). Aggiornamento subito visibile; se il server rifiuta torna com'era e lancia l'errore. */
export async function setReaction(type, id, next) {
  const key = keyOf(type, id);
  const prev = getSummary(type, id);
  const cur = { r: { ...prev.r }, mine: prev.mine, c: prev.c };
  if (cur.mine) {
    cur.r[cur.mine] = (cur.r[cur.mine] || 1) - 1;
    if (cur.r[cur.mine] <= 0) delete cur.r[cur.mine];
  }
  if (next) cur.r[next] = (cur.r[next] || 0) + 1;
  cur.mine = next || null;
  cache.set(key, cur);
  emit(key);
  try {
    const row = await socialReact(type, id, next);
    if (row) {
      // La risposta del server vale più della stima; il numero dei commenti arriva dal server solo se c'è
      cache.set(key, normalize(row));
      emit(key);
    }
  } catch (err) {
    cache.set(key, prev);
    emit(key);
    throw err;
  }
}

/** Aggiorna il numero dei commenti di un elemento (dopo averne aggiunto o eliminato uno) */
export function setCommentCount(type, id, count) {
  const key = keyOf(type, id);
  const cur = getSummary(type, id);
  cache.set(key, { ...cur, c: Math.max(0, count) });
  emit(key);
}

/** Allineamento diretto dopo aver letto i dati veri (apertura della scheda) */
export function putSummary(type, id, summary) {
  cache.set(keyOf(type, id), summary);
  emit(keyOf(type, id));
}

/** All'uscita dell'utente: nulla deve restare per il prossimo che entra sullo stesso telefono */
export function resetSocialStore() {
  cache.clear();
  watchers.clear();
  pending.clear();
  clearTimeout(flushTimer);
}
