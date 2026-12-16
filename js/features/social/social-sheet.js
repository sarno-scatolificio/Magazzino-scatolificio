// =============================================================
// social-sheet.js — Scheda di un movimento o di un intervento: reazioni, chi ha reagito, commenti
// =============================================================
// Un unico cassetto riusato ovunque (Movimenti, Interventi, avvisi). Si costruisce la prima volta che serve.
//   • riga delle reazioni: toccare un'emoji reagisce (o toglie la propria);
//   • scheda «Commenti»: conversazione + campo per scrivere;
//   • scheda «Reazioni»: chi ha reagito e con cosa, con filtro per emoji.

import { authState, isAdmin } from '../../core/auth.js';
import { closeOverlay, enableSheetDrag, openOverlay, syncSegIndicator } from '../../shared/ui-utils.js';
import { confirmDialog } from '../../shared/ui-modal.js';
import { escapeHtml } from '../../shared/html-utils.js';
import feedback from '../../shared/feedback.js';
import { toastError, toastWarning } from '../../shared/toast.js';
import {
  socialAddComment,
  socialDeleteComment,
  socialListComments,
  socialListReactions,
  socialMarkRead,
  socialTargetLabel,
} from '../../data/supabase.js';
import { REACTIONS, avatarHtml, emojiOf, labelOf, reactionOf, svgIcon, timeAgo } from './social-config.js';
import { getSummary, putSummary, setCommentCount, watchSummary } from './social-store.js';
import { sendReaction } from './social-actions.js';

const MAX_LEN = 500;
let overlay = null;
let panel = null;
const ui = {};
let unwatch = null;
const st = {
  open: false,
  type: null,
  id: null,
  tab: 'comments',
  filter: 'all',
  comments: [],
  reactions: [],
  loaded: false,
  sending: false,
  onOpenTarget: null,
};

const me = () => authState.profile?.id || null;

/** True se la scheda è aperta proprio su questo elemento (serve a non disturbare con un avviso su ciò che si sta già guardando) */
export function isSheetOpenFor(type, id) {
  return st.open && st.type === type && st.id === id;
}

/** Ricarica in silenzio i dati della scheda aperta (arriva una novità dal tempo reale) */
export function refreshOpenSheet() {
  if (st.open) loadAll({ silent: true });
}

// ---------------------------------------------------------------
// Costruzione (una sola volta)
// ---------------------------------------------------------------
function build() {
  overlay = document.createElement('div');
  overlay.id = 'social-sheet';
  overlay.className = 'modal-overlay hidden fixed inset-0 z-[98] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm px-0 sm:px-4';
  overlay.innerHTML = `
    <div class="modal-panel soc-sheet w-full sm:max-w-md bg-graphite-900 border border-graphite-700 rounded-t-2xl sm:rounded-2xl flex flex-col" role="dialog" aria-modal="true" aria-labelledby="social-sheet-title">
      <div data-sheet-drag class="sheet-grabber sm:hidden"><span class="sheet-grabber-pill"></span></div>
      <div data-sheet-drag class="flex items-center justify-between gap-2 px-5 pb-3 pt-1 sm:pt-3 border-b border-graphite-800 shrink-0">
        <div class="min-w-0">
          <h3 id="social-sheet-title" class="soc-title font-display font-bold text-lg uppercase tracking-wide truncate" data-title>—</h3>
          <p class="ui-note text-graphite-500 truncate" data-sub></p>
        </div>
        <button type="button" data-close aria-label="Chiudi" class="modal-close modal-close--on-light shrink-0">${svgIcon('close', 24, 2.5)}</button>
      </div>
      <div class="soc-quick shrink-0" data-quick role="group" aria-label="Reazioni"></div>
      <div class="px-4 pt-2.5 shrink-0">
        <div class="seg flex w-full rounded-lg border border-graphite-700 bg-graphite-800 p-0.5" data-seg role="tablist">
          <span class="seg-indicator" aria-hidden="true"></span>
          <button type="button" role="tab" data-tab="comments" class="category-tab flex-1 min-w-0 rounded-md min-h-[40px] px-1.5 flex items-center justify-center gap-1.5 text-xs font-display font-semibold uppercase tracking-wide">Commenti <span class="soc-tab-n" data-n-comments></span></button>
          <button type="button" role="tab" data-tab="reactions" class="category-tab flex-1 min-w-0 rounded-md min-h-[40px] px-1.5 flex items-center justify-center gap-1.5 text-xs font-display font-semibold uppercase tracking-wide">Reazioni <span class="soc-tab-n" data-n-reactions></span></button>
        </div>
      </div>
      <button type="button" data-open-target class="soc-open-target hidden">${svgIcon('external', 15)}<span data-open-target-label>Apri</span></button>
      <div class="soc-body flex-1 min-h-0 overflow-y-auto px-4 py-3" data-body></div>
      <div class="soc-composer shrink-0" data-composer>
        <div class="soc-composer-row">
          <textarea data-input rows="1" maxlength="${MAX_LEN}" enterkeyhint="send" placeholder="Scrivi un commento…" aria-label="Scrivi un commento" class="soc-input"></textarea>
          <button type="button" data-send class="soc-send press-spring" aria-label="Invia il commento" disabled>${svgIcon('send', 20, 2.2)}</button>
        </div>
        <p class="soc-count" data-count hidden></p>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  panel = overlay.querySelector('.modal-panel');
  const q = (s) => overlay.querySelector(s);
  Object.assign(ui, {
    title: q('[data-title]'),
    sub: q('[data-sub]'),
    quick: q('[data-quick]'),
    seg: q('[data-seg]'),
    body: q('[data-body]'),
    composer: q('[data-composer]'),
    input: q('[data-input]'),
    send: q('[data-send]'),
    count: q('[data-count]'),
    nComments: q('[data-n-comments]'),
    nReactions: q('[data-n-reactions]'),
    openTarget: q('[data-open-target]'),
    openTargetLabel: q('[data-open-target-label]'),
  });

  const close = () => closeOverlay(overlay);
  q('[data-close]').addEventListener('click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  enableSheetDrag(panel, close);
  // Chiusura (anche con il tasto indietro): si smette di seguire l'elemento
  new MutationObserver(() => {
    if (!overlay.dataset.modalOpen && st.open) {
      st.open = false;
      unwatch?.();
      unwatch = null;
    }
  }).observe(overlay, { attributes: true, attributeFilter: ['data-modal-open'] });

  ui.seg.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-tab]');
    if (btn) setTab(btn.dataset.tab);
  });
  ui.quick.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-key]');
    if (!btn) return;
    const ok = await sendReaction(st.type, st.id, btn.dataset.key, btn);
    if (ok) loadReactions();
  });
  ui.openTarget.addEventListener('click', () => {
    const fn = st.onOpenTarget;
    close();
    setTimeout(() => fn?.(), 120);
  });

  // Corpo: filtro delle reazioni ed eliminazione dei commenti (delegati)
  ui.body.addEventListener('click', async (e) => {
    const chip = e.target.closest('[data-filter]');
    if (chip) {
      feedback.filterChange();
      st.filter = chip.dataset.filter;
      renderBody();
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) await removeComment(del.dataset.del, del.closest('.soc-c'));
  });

  // Composer
  ui.input.addEventListener('input', onInput);
  ui.input.addEventListener('keydown', (e) => {
    // Su computer Invio invia (Maiusc+Invio va a capo); su telefono Invio resta «a capo»: si invia col pulsante
    if (e.key === 'Enter' && !e.shiftKey && window.matchMedia?.('(hover: hover) and (pointer: fine)').matches) {
      e.preventDefault();
      submit();
    }
  });
  ui.send.addEventListener('click', submit);
}

function onInput() {
  const el = ui.input;
  el.style.height = 'auto';
  el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  const len = el.value.length;
  ui.send.disabled = st.sending || !el.value.trim();
  ui.count.hidden = len < MAX_LEN - 100;
  ui.count.textContent = `${MAX_LEN - len} caratteri rimasti`;
}

// ---------------------------------------------------------------
// Apertura
// ---------------------------------------------------------------
/**
 * @param {{ type: 'movimento'|'intervento', id: string, title?: string, subtitle?: string, tab?: 'comments'|'reactions', onOpenTarget?: (() => void)|null, openTargetLabel?: string }} opts
 */
export async function openSocialSheet({ type, id, title = '', subtitle = '', tab = 'comments', onOpenTarget = null, openTargetLabel = 'Apri' } = {}) {
  if (!type || !id) return;
  if (!overlay) build();
  Object.assign(st, { open: true, type, id, tab, filter: 'all', comments: [], reactions: [], loaded: false, sending: false, onOpenTarget });
  ui.title.textContent = title || 'Reazioni e commenti';
  ui.sub.textContent = subtitle || '';
  ui.sub.classList.toggle('hidden', !subtitle);
  ui.input.value = '';
  onInput();
  ui.openTarget.classList.toggle('hidden', !onOpenTarget);
  ui.openTargetLabel.textContent = openTargetLabel;

  unwatch?.();
  paintQuick(getSummary(type, id));
  unwatch = watchSummary(type, id, (s) => { paintQuick(s); paintCounts(); }, ui.quick);

  paintTabs();
  renderBody();
  openOverlay(overlay);
  syncSegIndicator(ui.seg);
  requestAnimationFrame(() => syncSegIndicator(ui.seg));

  // Gli avvisi di questo elemento sono presi in visione
  socialMarkRead({ type, target: id })
    .then(() => document.dispatchEvent(new CustomEvent('social-unread-changed')))
    .catch(() => {});

  if (!title) {
    // Aperta da un avviso: il titolo si legge dal database (e se l'elemento non esiste più si avvisa)
    socialTargetLabel(type, id)
      .then((label) => {
        if (!st.open || st.id !== id) return;
        if (!label) {
          toastWarning('Quell\'elemento non esiste più.');
          closeOverlay(overlay);
          return;
        }
        ui.title.textContent = label;
      })
      .catch(() => {});
  }
  await loadAll({});
}

function setTab(tab) {
  if (st.tab === tab) return;
  st.tab = tab;
  feedback.modeSelect();
  paintTabs();
  renderBody({ fade: true });
  if (tab === 'comments') requestAnimationFrame(() => (ui.body.scrollTop = ui.body.scrollHeight));
  else ui.body.scrollTop = 0;
}

function paintTabs() {
  ui.seg.querySelectorAll('[data-tab]').forEach((b) => {
    const on = b.dataset.tab === st.tab;
    b.classList.toggle('category-tab-active', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  syncSegIndicator(ui.seg);
  ui.composer.classList.toggle('hidden', st.tab !== 'comments');
}

function paintCounts() {
  const s = getSummary(st.type, st.id);
  const total = Object.values(s.r).reduce((a, n) => a + n, 0);
  ui.nComments.textContent = s.c ? String(s.c) : '';
  ui.nReactions.textContent = total ? String(total) : '';
}

function paintQuick(s) {
  // La riga si costruisce una volta e poi si aggiorna sul posto (così l'animazione del tocco non si interrompe)
  if (ui.quick.children.length !== REACTIONS.length) {
    ui.quick.innerHTML = REACTIONS.map(
      (r) => `<button type="button" class="soc-q" data-key="${r.key}" style="--rgb:${r.rgb}" title="${r.label}"><span class="soc-q-emoji">${r.emoji}</span><span class="soc-q-n"></span></button>`
    ).join('');
  }
  REACTIONS.forEach((r, i) => {
    const b = ui.quick.children[i];
    const n = s.r[r.key] || 0;
    const mine = s.mine === r.key;
    if (mine && !b.classList.contains('is-mine')) {
      const em = b.querySelector('.soc-q-emoji');
      em.classList.remove('soc-bump');
      void em.offsetWidth;
      em.classList.add('soc-bump');
    }
    b.classList.toggle('is-mine', mine);
    b.setAttribute('aria-pressed', mine ? 'true' : 'false');
    b.setAttribute('aria-label', `${r.label}${n ? `, ${n}` : ''}`);
    b.querySelector('.soc-q-n').textContent = n ? String(n) : '';
  });
}

// ---------------------------------------------------------------
// Dati
// ---------------------------------------------------------------
async function loadAll({ silent = false }) {
  const { type, id } = st;
  if (!silent) renderBody();
  try {
    const [reactions, comments] = await Promise.all([socialListReactions(type, id), socialListComments(type, id)]);
    if (!st.open || st.type !== type || st.id !== id) return;
    const grew = comments.length > st.comments.length;
    st.reactions = reactions;
    st.comments = comments;
    st.loaded = true;
    syncStore();
    renderBody({ keepScroll: silent, stickToEnd: !silent || (grew && nearEnd()) });
  } catch (err) {
    console.error(err);
    if (!silent && st.open) {
      ui.body.innerHTML = `<div class="soc-empty"><p class="soc-empty-t">Impossibile caricare</p><p class="soc-empty-s">Controlla la connessione e riapri la scheda.</p></div>`;
    }
  }
}

async function loadReactions() {
  const { type, id } = st;
  try {
    const reactions = await socialListReactions(type, id);
    if (!st.open || st.id !== id) return;
    st.reactions = reactions;
    syncStore();
    if (st.tab === 'reactions') renderBody({ keepScroll: true });
  } catch (err) {
    console.warn('Elenco reazioni non aggiornato.', err);
  }
}

/** I dati letti per intero allineano i contatori delle barre (anche quelle dietro alla scheda) */
function syncStore() {
  const r = {};
  let mine = null;
  for (const x of st.reactions) {
    r[x.reaction] = (r[x.reaction] || 0) + 1;
    if (x.user_id === me()) mine = x.reaction;
  }
  putSummary(st.type, st.id, { r, mine, c: st.comments.length });
}

const nearEnd = () => ui.body.scrollHeight - ui.body.scrollTop - ui.body.clientHeight < 90;

// ---------------------------------------------------------------
// Disegno del corpo
// ---------------------------------------------------------------
function renderBody({ fade = false, keepScroll = false, stickToEnd = false } = {}) {
  const prevTop = ui.body.scrollTop;
  ui.body.classList.toggle('soc-fade', fade);
  if (!st.loaded) {
    ui.body.innerHTML = `<div class="soc-skels" aria-hidden="true">${'<div class="soc-skel"><span></span><div><i></i><i></i></div></div>'.repeat(3)}</div>`;
    return;
  }
  ui.body.innerHTML = st.tab === 'comments' ? commentsHtml() : reactionsHtml();
  if (fade) {
    ui.body.classList.remove('soc-fade');
    void ui.body.offsetWidth;
    ui.body.classList.add('soc-fade');
  }
  if (st.tab === 'comments' && stickToEnd) ui.body.scrollTop = ui.body.scrollHeight;
  else if (keepScroll) ui.body.scrollTop = prevTop;
}

function commentsHtml() {
  if (!st.comments.length) {
    return `<div class="soc-empty">
      <span class="soc-empty-ico">${svgIcon('message', 30, 1.8)}</span>
      <p class="soc-empty-t">Ancora nessun commento</p>
      <p class="soc-empty-s">Scrivi il primo: un consiglio, una domanda o solo un grazie ai colleghi.</p>
    </div>`;
  }
  const admin = isAdmin();
  return `<ul class="soc-clist">${st.comments
    .map((c, i) => {
      const mine = c.user_id === me();
      return `<li class="soc-c${mine ? ' is-mine' : ''}${c._new ? ' is-new' : ''}" data-id="${escapeHtml(c.id)}" style="--i:${Math.min(i, 8)}">
        ${avatarHtml(c.user_name)}
        <div class="soc-c-main">
          <div class="soc-c-head"><span class="soc-c-name">${escapeHtml(c.user_name || 'Utente')}${mine ? ' <span class="soc-you">tu</span>' : ''}</span><span class="soc-c-time">${escapeHtml(timeAgo(c.created_at))}</span></div>
          <p class="soc-c-body">${escapeHtml(c.body)}</p>
        </div>
        ${mine || admin ? `<button type="button" class="soc-c-del" data-del="${escapeHtml(c.id)}" aria-label="Elimina il commento">${svgIcon('trash', 16)}</button>` : ''}
      </li>`;
    })
    .join('')}</ul>`;
}

function reactionsHtml() {
  if (!st.reactions.length) {
    return `<div class="soc-empty">
      <span class="soc-empty-ico">${svgIcon('smilePlus', 30, 1.8)}</span>
      <p class="soc-empty-t">Ancora nessuna reazione</p>
      <p class="soc-empty-s">Tocca un'emoji qui sopra per essere il primo a reagire.</p>
    </div>`;
  }
  const counts = {};
  for (const r of st.reactions) counts[r.reaction] = (counts[r.reaction] || 0) + 1;
  if (st.filter !== 'all' && !counts[st.filter]) st.filter = 'all';
  const chips = [
    `<button type="button" class="soc-chip${st.filter === 'all' ? ' is-on' : ''}" data-filter="all">Tutte <b>${st.reactions.length}</b></button>`,
    ...REACTIONS.filter((r) => counts[r.key]).map(
      (r) => `<button type="button" class="soc-chip${st.filter === r.key ? ' is-on' : ''}" data-filter="${r.key}" style="--rgb:${r.rgb}"><span>${r.emoji}</span> <b>${counts[r.key]}</b></button>`
    ),
  ].join('');
  const rows = st.reactions
    .filter((r) => st.filter === 'all' || r.reaction === st.filter)
    .map((r, i) => {
      const def = reactionOf(r.reaction);
      const mine = r.user_id === me();
      return `<li class="soc-r${mine ? ' is-mine' : ''}" style="--i:${Math.min(i, 8)};--rgb:${def?.rgb || '47, 79, 146'}">
        ${avatarHtml(r.user_name)}
        <div class="soc-r-main"><span class="soc-c-name">${escapeHtml(r.user_name || 'Utente')}${mine ? ' <span class="soc-you">tu</span>' : ''}</span><span class="soc-c-time">${escapeHtml(labelOf(r.reaction))} · ${escapeHtml(timeAgo(r.updated_at || r.created_at))}</span></div>
        <span class="soc-r-emoji" title="${escapeHtml(labelOf(r.reaction))}">${emojiOf(r.reaction)}</span>
      </li>`;
    })
    .join('');
  return `<div class="soc-chips">${chips}</div><ul class="soc-rlist">${rows}</ul>`;
}

// ---------------------------------------------------------------
// Commenti: invio ed eliminazione
// ---------------------------------------------------------------
async function submit() {
  const body = ui.input.value.trim();
  if (!body || st.sending) return;
  if (navigator.onLine === false) {
    feedback.errorAction();
    toastWarning('Sei offline: i commenti si inviano solo con la connessione.');
    return;
  }
  const { type, id } = st;
  st.sending = true;
  ui.send.disabled = true;
  ui.send.classList.add('is-busy');
  try {
    const row = await socialAddComment(type, id, body);
    if (!st.open || st.id !== id) return;
    ui.input.value = '';
    onInput();
    if (!st.comments.some((c) => c.id === row.id)) st.comments.push({ ...row, _new: true });
    st.loaded = true;
    setCommentCount(type, id, st.comments.length);
    feedback.commentSend();
    renderBody({ stickToEnd: true });
    if (st.tab !== 'comments') setTab('comments');
    ui.body.scrollTo?.({ top: ui.body.scrollHeight, behavior: 'smooth' });
    setTimeout(() => st.comments.forEach((c) => delete c._new), 600);
  } catch (err) {
    console.error(err);
    feedback.errorAction();
    toastError(/non trovato/i.test(err?.message || '') ? 'Quell\'elemento non esiste più.' : 'Commento non inviato. Riprova.');
  } finally {
    st.sending = false;
    ui.send.classList.remove('is-busy');
    ui.send.disabled = !ui.input.value.trim();
  }
}

async function removeComment(commentId, li) {
  const ok = await confirmDialog({ title: 'Eliminare il commento?', message: 'Il commento sparirà per tutti.', confirmLabel: 'Elimina', danger: true });
  if (!ok) return;
  const { type, id } = st;
  try {
    li?.classList.add('is-leaving');
    await socialDeleteComment(commentId);
    st.comments = st.comments.filter((c) => c.id !== commentId);
    setCommentCount(type, id, st.comments.length);
    feedback.commentDelete();
    setTimeout(() => st.open && st.id === id && renderBody({ keepScroll: true }), 220);
  } catch (err) {
    console.error(err);
    li?.classList.remove('is-leaving');
    feedback.errorAction();
    toastError('Commento non eliminato. Riprova.');
  }
}
