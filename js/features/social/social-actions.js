// =============================================================
// social-actions.js — Invio di una reazione (suono, vibrazione, animazione, aggiornamento)
// =============================================================
// Un solo punto per tutte le schermate: barra delle reazioni, scheda dell'elemento. Toccare la reazione
// già data la toglie; toccarne un'altra la sostituisce.

import feedback from '../../shared/feedback.js';
import { toastError, toastWarning } from '../../shared/toast.js';
import { getSummary, setReaction } from './social-store.js';
import { playSendFx } from './social-fx.js';

/**
 * @param {'movimento'|'intervento'} type
 * @param {string} id
 * @param {string} key reazione scelta (chiave)
 * @param {HTMLElement|null} anchor pulsante dove la reazione «atterra» (barra o riga della scheda)
 * @param {DOMRect|null} fromRect posizione dell'emoji toccata nel selettore (da lì parte l'animazione)
 * @returns {Promise<boolean>} true se il server ha accettato
 */
export async function sendReaction(type, id, key, anchor, fromRect = null) {
  if (navigator.onLine === false) {
    feedback.errorAction();
    toastWarning('Sei offline: le reazioni si inviano solo con la connessione.');
    return false;
  }
  const next = getSummary(type, id).mine === key ? null : key;
  if (next) {
    feedback.reactionSend(next);
    playSendFx(next, anchor, fromRect);
  } else {
    feedback.reactionRemove();
  }
  try {
    await setReaction(type, id, next);
    return true;
  } catch (err) {
    console.error(err);
    feedback.errorAction();
    toastError('Reazione non inviata. Riprova.');
    return false;
  }
}
