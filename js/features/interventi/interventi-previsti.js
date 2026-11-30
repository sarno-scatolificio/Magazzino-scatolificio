// =============================================================
// interventi-previsti.js — Ricambi PREVISTI per un intervento da effettuare + disponibilità in tempo reale
// =============================================================
// Alla creazione di un intervento (da effettuare) si possono indicare, facoltativamente, i ricambi necessari. Si salvano nel
// campo `ricambi` dell'intervento con il segno `previsto: true` (nessuna modifica al database): finché l'intervento non è
// effettuato non sono ricambi usati, e il resto dell'app non li vede (ricambiDi() li scarta). Quando l'intervento passa a
// «Effettuato» il foglio ricambi si apre con questi già preselezionati e li sostituisce con i prelievi reali.
// Qui: lettura della giacenza attuale (con una piccola cache di 15 s), esito «bastano / mancano» e il segnale rosso nelle liste.

import { supabase } from '../../data/supabase.js';
import { ricambiPrevistiDi } from './interventi-data.js';
import { state } from './interventi-shared.js';

const TTL_MS = 15 * 1000;
const LIVE_MS = 45 * 1000; // aggiornamento periodico del segnale nelle liste
const stock = new Map(); // product_id → { qty, at }

/** Legge la giacenza attuale (totale su tutti gli scaffali) degli articoli indicati; errori ignorati (resta «da verificare») */
export async function loadStock(ids, { force = false } = {}) {
  const now = Date.now();
  const need = [...new Set(ids.filter(Boolean))].filter((id) => force || !stock.has(id) || now - stock.get(id).at > TTL_MS);
  if (!need.length) return;
  try {
    const { data, error } = await supabase.from('products').select('id, quantita_disponibile').in('id', need);
    if (error) throw error;
    (data || []).forEach((r) => stock.set(r.id, { qty: Number(r.quantita_disponibile) || 0, at: Date.now() }));
  } catch (err) {
    console.warn('Giacenza dei ricambi previsti non disponibile.', err);
  }
}

/** Ricorda la giacenza appena letta altrove (es. nel foglio di scelta) così non serve rileggerla */
export function rememberStock(id, qty) {
  stock.set(id, { qty: Number(qty) || 0, at: Date.now() });
}

/** @returns {{ state: 'ok'|'miss'|'unknown', have: number|null, need: number, text: string }} */
export function disponibilita(p) {
  const need = Number(p.quantita) || 1;
  const have = stock.has(p.product_id) ? stock.get(p.product_id).qty : null;
  if (have === null) return { state: 'unknown', have, need, text: 'Verifica giacenza…' };
  if (have >= need) return { state: 'ok', have, need, text: `Disponibili ${have} · bastano` };
  return { state: 'miss', have, need, text: have <= 0 ? 'Esaurito' : `Disponibili ${have} · mancano ${need - have}` };
}

/** Ricambi previsti che oggi non bastano */
export const mancantiDi = (r) => ricambiPrevistiDi(r).map((p) => ({ p, d: disponibilita(p) })).filter((x) => x.d.state === 'miss');

/** Colore del testo di disponibilità */
export const dispClass = (d) => (d.state === 'miss' ? 'text-rose-700' : d.state === 'ok' ? 'text-emerald-700' : 'text-graphite-500');

/** Riempie i segnali rossi «Ricambi non disponibili» già presenti nelle liste (mobile e desktop) */
export function paintPrevistiChips(root = document) {
  root.querySelectorAll('[data-prev-chip]').forEach((el) => {
    const r = state.open.find((x) => String(x.id) === el.dataset.prevChip);
    const miss = r ? mancantiDi(r) : [];
    el.style.display = miss.length ? '' : 'none';
    const label = miss.length ? 'Ricambi non disponibili' : '';
    if (el.textContent !== label) el.textContent = label;
    el.title = miss.map((x) => `${x.p.codice}: ${x.d.text}`).join(' · ');
  });
}

async function refreshAndPaint() {
  const ids = state.open.flatMap((r) => ricambiPrevistiDi(r).map((p) => p.product_id));
  if (ids.length) await loadStock(ids);
  paintPrevistiChips();
}

let initialized = false;
/** Segnale rosso nelle liste: si aggiorna quando la lista viene ridisegnata e poi ogni 45 secondi finché la schermata è aperta */
export function initPrevisti() {
  if (initialized) return;
  initialized = true;
  const view = document.getElementById('view-interventi');
  if (!view) return;
  let timer = null;
  new MutationObserver((records) => {
    // le modifiche ai segnali stessi non devono far ripartire il ciclo
    if (records.every((m) => m.target.closest?.('[data-prev-chip]') || m.target.dataset?.prevChip != null)) return;
    clearTimeout(timer);
    timer = setTimeout(refreshAndPaint, 80);
  }).observe(view, { childList: true, subtree: true });
  setInterval(() => {
    if (view.offsetParent !== null && !document.hidden) refreshAndPaint();
  }, LIVE_MS);
}
