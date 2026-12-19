// =============================================================
// social-demo.js — Dati di PROVA del tour guidato «Reazioni e commenti»
// =============================================================
// Gli elementi del tour hanno id che iniziano con «tour-». Reazioni e commenti su questi elementi vivono solo qui,
// in memoria: non toccano il database, quindi non generano avvisi né notifiche push ai colleghi. Si cancellano
// alla fine del tour (clearDemo) e comunque a ogni ricaricamento dell'app.

const PREFIX = 'tour-';
export const isDemoId = (id) => typeof id === 'string' && id.startsWith(PREFIX);

const COLLEGA = { id: 'tour-collega', name: 'Collega di esempio' };
let me = { id: 'tour-me', name: 'Tu' };
let seq = 0;
const reactions = new Map(); // id elemento -> [{ id, user_id, user_name, reaction, created_at, updated_at }]
const comments = new Map(); // id elemento -> [{ id, user_id, user_name, body, created_at }]
const LABELS = {
  'tour-movimento': 'Prelievo · Cinghia 5M-1250 (esempio)',
  'tour-intervento': 'Intervento · Forno — Tensionare cinghie (esempio)',
};

const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

/** Prepara gli elementi di prova: ognuno parte con una reazione e un commento di un collega «di esempio» */
export function startDemo(user) {
  me = { id: user?.id || 'tour-me', name: user?.name || 'Tu' };
  clearDemo();
  for (const id of Object.keys(LABELS)) {
    reactions.set(id, [{ id: `tour-r${++seq}`, user_id: COLLEGA.id, user_name: COLLEGA.name, reaction: 'fuoco', created_at: ago(20), updated_at: ago(20) }]);
    comments.set(id, [{ id: `tour-c${++seq}`, user_id: COLLEGA.id, user_name: COLLEGA.name, body: 'Bel lavoro, grazie! (commento di esempio)', created_at: ago(15) }]);
  }
}

/** Toglie tutto: reazioni e commenti di prova (anche quelli dell'utente) */
export function clearDemo() {
  reactions.clear();
  comments.clear();
}

export const demoLabel = (id) => LABELS[id] || null;
export const demoHasMyComment = (id) => (comments.get(id) || []).some((c) => c.user_id === me.id);

function summaryRow(id) {
  const counts = {};
  let mine = null;
  for (const r of reactions.get(id) || []) {
    counts[r.reaction] = (counts[r.reaction] || 0) + 1;
    if (r.user_id === me.id) mine = r.reaction;
  }
  return { target_id: id, reactions: counts, mine, comments: (comments.get(id) || []).length };
}

export const demoSummaryRows = (ids) => ids.filter((id) => isDemoId(id) && (reactions.has(id) || comments.has(id))).map(summaryRow);

/** Imposta (o toglie, con null) la reazione dell'utente: stessa risposta della funzione del database */
export function demoReact(id, reaction) {
  const list = (reactions.get(id) || []).filter((r) => r.user_id !== me.id);
  if (reaction) list.push({ id: `tour-r${++seq}`, user_id: me.id, user_name: me.name, reaction, created_at: ago(0), updated_at: ago(0) });
  reactions.set(id, list);
  return summaryRow(id);
}

export const demoListReactions = (id) => [...(reactions.get(id) || [])].sort((a, b) => b.updated_at.localeCompare(a.updated_at));
export const demoListComments = (id) => [...(comments.get(id) || [])];

export function demoAddComment(id, body) {
  const row = { id: `tour-c${++seq}`, user_id: me.id, user_name: me.name, body: String(body || '').trim(), created_at: ago(0) };
  comments.set(id, [...(comments.get(id) || []), row]);
  return row;
}

export function demoDeleteComment(commentId) {
  for (const [id, list] of comments) comments.set(id, list.filter((c) => c.id !== commentId));
}
