// =============================================================
// social.js — Micro social del reparto: avvio, avvisi in arrivo e collegamento con il resto dell'app
// =============================================================
// Reazioni e commenti su movimenti e interventi. Questo modulo:
//   • tiene aggiornata la campanella in testata (avvisi non letti);
//   • riceve gli avvisi nuovi in tempo reale (con controllo ogni 30 s di riserva) e, con l'app aperta, li annuncia con
//     suono, vibrazione e un'animazione a schermo intero (solo se la scheda non è già aperta proprio su quell'elemento);
//   • apre l'elemento giusto quando si tocca un avviso o una notifica push.
// File del gruppo: social-config (reazioni/icone) · social-store (dati in memoria) · social-actions (invio reazione) ·
// social-bar (barra e selettore) · social-sheet (scheda) · social-inbox (campanella) · social-fx (animazioni).

import feedback from '../../shared/feedback.js';
import { socialMarkRead, socialNotificationsSince, socialSubscribe, socialUnreadCount } from '../../data/supabase.js';
import { refreshWatched, resetSocialStore } from './social-store.js';
import { isSheetOpenFor, openSocialSheet, refreshOpenSheet } from './social-sheet.js';
import { getBadge, initInbox, pushIntoInbox, setBadge } from './social-inbox.js';
import { playReceiveFx } from './social-fx.js';

const POLL_MS = 30000;
const seen = new Set(); // id degli avvisi già annunciati (tempo reale e controllo periodico non devono doppiarsi)
const queue = [];
let handlers = { openIntervento: null };
let uid = null;
let lastTs = null;
let unsubscribe = null;
let pollTimer = null;
let queueTimer = null;
let changeTimer = null;
let wired = false;

/** Una sola volta all'avvio dell'app: pulsante campanella e ascolto degli eventi */
export function initSocial({ openIntervento } = {}) {
  handlers = { openIntervento };
  if (wired) return;
  wired = true;
  initInbox({ select: (n) => openSocialTarget(n.target_type, n.target_id, { tab: n.kind === 'comment' ? 'comments' : 'reactions' }) });
  document.addEventListener('social-unread-changed', refreshUnread);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && uid && pollNow());
  window.addEventListener('online', () => uid && pollNow());
}

/** Apre la scheda reazioni/commenti di un elemento (da avviso, notifica push o indirizzo ?social=tipo:id) */
export function openSocialTarget(type, id, { tab = 'comments' } = {}) {
  if (!type || !id) return;
  return openSocialSheet({
    type,
    id,
    tab,
    onOpenTarget: type === 'intervento' && handlers.openIntervento ? () => handlers.openIntervento(id) : null,
    openTargetLabel: 'Apri l\'intervento',
  });
}

/** Il service worker ha ricevuto una push con l'app aperta: si controlla subito (senza aspettare i 30 secondi) */
export function onPushMessage() {
  if (uid) pollNow();
}

/** Dopo l'accesso */
export async function startSocial(profile) {
  if (!profile?.id) return;
  if (uid === profile.id && unsubscribe) return; // già avviato per questo utente (rinfresco del profilo)
  stopSocial();
  uid = profile.id;
  // Base di partenza: poco prima di adesso (l'orologio del telefono può essere indietro rispetto al server).
  // Gli avvisi di questi ultimi secondi si segnano come già visti: all'accesso non si annuncia nulla di vecchio.
  lastTs = new Date(Date.now() - 20000).toISOString();
  try {
    (await socialNotificationsSince(lastTs)).forEach((n) => seen.add(n.id));
  } catch (err) {
    /* offline o funzione non ancora creata: si prosegue */
  }
  await refreshUnread();
  unsubscribe = socialSubscribe({
    uid,
    onNotification: (n) => receive([n]),
    onChange: () => {
      clearTimeout(changeTimer);
      changeTimer = setTimeout(() => {
        refreshWatched();
        refreshOpenSheet();
      }, 700);
    },
  });
  pollTimer = setInterval(() => document.visibilityState === 'visible' && pollNow(), POLL_MS);
}

/** All'uscita: nulla resta attivo per il prossimo utente */
export function stopSocial() {
  uid = null;
  lastTs = null;
  unsubscribe?.();
  unsubscribe = null;
  clearInterval(pollTimer);
  clearTimeout(queueTimer);
  clearTimeout(changeTimer);
  pollTimer = queueTimer = changeTimer = null;
  queue.length = 0;
  seen.clear();
  resetSocialStore();
  setBadge(0);
}

async function refreshUnread() {
  try {
    setBadge(await socialUnreadCount());
  } catch (err) {
    console.warn('Avvisi non leggibili (migrazione social non eseguita?).', err);
  }
}

/** Controllo di riserva: avvisi arrivati dopo l'ultimo visto + conteggio vero dei non letti */
async function pollNow() {
  const since = lastTs;
  if (!uid || !since) return;
  try {
    const fresh = await socialNotificationsSince(since);
    if (uid && fresh.length) receive(fresh);
    refreshWatched();
    refreshOpenSheet();
    if (!fresh.length) await refreshUnread();
  } catch (err) {
    /* offline: si riprova al prossimo giro */
  }
}

/** Avvisi nuovi (da tempo reale o controllo periodico): si raggruppano per non fare un'animazione per ognuno */
function receive(list) {
  for (const n of list) {
    if (!n?.id || seen.has(n.id)) continue;
    seen.add(n.id);
    if (!lastTs || new Date(n.created_at) > new Date(lastTs)) lastTs = new Date(n.created_at).toISOString();
    queue.push(n);
  }
  clearTimeout(queueTimer);
  queueTimer = setTimeout(flushQueue, 350);
}

function flushQueue() {
  const batch = queue.splice(0);
  if (!batch.length) return;
  // Quelli su ciò che si sta già guardando: si leggono lì, nessun avviso
  const quiet = batch.filter((n) => isSheetOpenFor(n.target_type, n.target_id));
  const loud = batch.filter((n) => !quiet.includes(n));
  if (quiet.length) {
    socialMarkRead({ ids: quiet.map((n) => n.id) }).catch(() => {});
    refreshOpenSheet();
    feedback.commentReceive();
  }
  for (const n of loud) pushIntoInbox(n);
  if (loud.length) {
    setBadge(getBadge() + loud.length, { ring: true });
    refreshWatched(); // i contatori nelle liste si aggiornano da soli
    if (document.visibilityState === 'visible') {
      const n = loud[loud.length - 1]; // si annuncia l'ultimo; gli altri sono nell'inbox
      if (n.kind === 'reaction') feedback.reactionReceive(n.reaction);
      else feedback.commentReceive();
      playReceiveFx(n, { onTap: () => openSocialTarget(n.target_type, n.target_id, { tab: n.kind === 'comment' ? 'comments' : 'reactions' }) });
    }
  }
}
