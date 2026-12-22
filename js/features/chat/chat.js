// =============================================================
// chat.js — Chat istantanea privata e di gruppo (tutti gli utenti registrati)
// =============================================================
// Si apre dal pulsante accanto alla campanella, in testata. Tre pagine nello stesso pannello, con scorrimento
// morbido: l'elenco delle conversazioni (il gruppo «Tutti» e le chat private), la scelta di un collega con cui
// iniziare una chat, e la conversazione. I messaggi arrivano in tempo reale (data/supabase-chat.js) con un
// controllo periodico di riserva. Invio ottimistico (il messaggio compare subito, con orologio → spunta),
// «sta scrivendo…», numero di non letti sull'icona e avviso in alto per i messaggi che arrivano a pannello chiuso.
// Le conversazioni private le vedono solo i due interessati. Dati e regole: database/migrazioni/2026-12-21-chat-istantanea.sql.

import { escapeHtml } from '../../shared/html-utils.js';
import { openOverlay, closeOverlay } from '../../shared/ui-utils.js';
import feedback from '../../shared/feedback.js';
import { confirmDialog } from '../../shared/ui-modal.js';
import { pushKindOn } from '../../core/push.js';
import { pushLayer, releaseLayer } from '../../core/nav-history.js';
import { avatarHtml, initialsOf } from '../social/social-config.js';
import { chatInbox, chatUsers, chatOpenDirect, chatMessagesList, chatSend, chatMarkRead, chatSubscribe, chatTypingChannel, chatClear } from '../../data/supabase.js';

const PAGE = 40; // messaggi caricati per volta
const POLL_MS = 40000; // controllo di riserva se il tempo reale non arriva
const TYPING_MS = 3800;
const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const st = {
  uid: null,
  name: '',
  inbox: [],
  users: [],
  query: '',
  page: 'inbox',
  conv: null, // conversazione aperta
  pageLayer: null,
  unsub: null,
  poll: 0,
  bannerTimer: 0,
  readTimer: 0,
};
let overlay = null;
let banner = null;
const ui = {};

// ---------------------------------------------------------------
// Icone e piccole utilità
// ---------------------------------------------------------------
const PATHS = {
  back: '<path d="m15 18-6-6 6-6"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  plus: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6"/><path d="M9 10h6"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  down: '<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>',
  alert: '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
  chat: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>',
};
const svg = (name, size = 20, stroke = 2) =>
  `<svg class="chat-ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;

const HUES = [214, 160, 28, 340, 262, 190, 8, 96];
const hueOf = (name) => {
  let h = 0;
  for (const ch of String(name || '?')) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return HUES[h % HUES.length];
};
const firstName = (name) => String(name || '').replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean)[0] || '—';
const groupAvatar = (size = 'lg') => `<span class="chat-gav chat-gav--${size}" aria-hidden="true">${svg('users', size === 'lg' ? 24 : 16, 2)}</span>`;
const roleLabel = (role) => (role === 'admin' ? 'Admin' : 'Operatore');

const pad = (n) => String(n).padStart(2, '0');
const fmtTime = (iso) => {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const dayKey = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
};
const daysAgo = (iso) => {
  const a = new Date(iso);
  const b = new Date();
  return Math.round((new Date(b.getFullYear(), b.getMonth(), b.getDate()) - new Date(a.getFullYear(), a.getMonth(), a.getDate())) / 86400000);
};
const WD = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];
const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];
function dayLabel(iso) {
  const n = daysAgo(iso);
  if (n <= 0) return 'Oggi';
  if (n === 1) return 'Ieri';
  const d = new Date(iso);
  return `${WD[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`;
}
function listTime(iso) {
  if (!iso) return '';
  const n = daysAgo(iso);
  if (n <= 0) return fmtTime(iso);
  if (n === 1) return 'Ieri';
  const d = new Date(iso);
  if (n < 7) return WD[d.getDay()];
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}`;
}
const uuid = () => globalThis.crypto?.randomUUID?.() || `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const overlayOpen = () => !!overlay?.dataset.modalOpen;

// ---------------------------------------------------------------
// Ciclo di vita
// ---------------------------------------------------------------
/** Una volta sola, all'avvio: collega il pulsante in testata */
export function initChat() {
  document.getElementById('chat-btn')?.addEventListener('click', () => openChat());
}

/** Dopo l'accesso: carica le conversazioni, apre il tempo reale e il controllo periodico */
export async function startChat(profile) {
  const uid = profile?.id;
  if (!uid || st.uid === uid) return;
  stopChat();
  st.uid = uid;
  st.name = profile.full_name || profile.email || 'Tu';
  st.unsub = chatSubscribe({ uid, onMessage: (row) => onIncoming(row) });
  st.poll = setInterval(() => document.visibilityState === 'visible' && syncNow(), POLL_MS);
  document.addEventListener('visibilitychange', onVisible);
  await refreshInbox();
  chatUsers().then((u) => (st.users = u)).catch(() => {});
}

/** Uscita dall'account: niente dati, canali o pannelli dell'utente precedente */
export function stopChat() {
  st.unsub?.();
  st.unsub = null;
  clearInterval(st.poll);
  clearTimeout(st.bannerTimer);
  clearTimeout(st.readTimer);
  document.removeEventListener('visibilitychange', onVisible);
  if (overlay && overlayOpen()) closeOverlay(overlay);
  leaveConversation({ silent: true });
  banner?.remove();
  banner = null;
  Object.assign(st, { uid: null, name: '', inbox: [], users: [], query: '', page: 'inbox' });
  paintBadge();
}

const onVisible = () => document.visibilityState === 'visible' && st.uid && syncNow();

async function syncNow() {
  await refreshInbox();
  if (st.conv && overlayOpen()) await syncLatest();
}

async function refreshInbox() {
  try {
    st.inbox = await chatInbox();
  } catch (err) {
    console.warn('Chat: elenco non aggiornato', err);
    return;
  }
  paintBadge();
  if (overlay) paintInbox();
}

const totalUnread = () => st.inbox.reduce((n, c) => n + (c.unread || 0), 0);

/** Numerino sull'icona in testata: compare con un «pop», e l'icona oscilla quando cresce */
function paintBadge({ bump = false } = {}) {
  const badge = document.getElementById('chat-badge');
  const btn = document.getElementById('chat-btn');
  if (!badge) return;
  const n = totalUnread();
  badge.textContent = n > 99 ? '99+' : n ? String(n) : '';
  badge.classList.toggle('is-on', n > 0);
  btn?.setAttribute('aria-label', n ? `Chat, ${n} non ${n === 1 ? 'letto' : 'letti'}` : 'Chat');
  if (bump && n > 0 && !reduced()) {
    btn?.classList.remove('chat-ring');
    void btn?.offsetWidth;
    btn?.classList.add('chat-ring');
    badge.classList.remove('chat-pop');
    void badge.offsetWidth;
    badge.classList.add('chat-pop');
  }
}

// ---------------------------------------------------------------
// Pannello
// ---------------------------------------------------------------
function build() {
  overlay = document.createElement('div');
  overlay.id = 'chat-panel';
  overlay.className = 'modal-overlay hidden fixed inset-0 z-[96] flex items-stretch sm:items-center justify-center bg-black/60 backdrop-blur-sm sm:px-4';
  overlay.innerHTML = `
    <div class="modal-panel chat-panel" role="dialog" aria-modal="true" aria-label="Chat">
      <section class="chat-page is-active" data-page="inbox">
        <div class="chat-head">
          <div class="chat-head-row">
            <div class="chat-head-txt"><h2 class="chat-h-title">Chat</h2><p class="chat-h-sub" data-inbox-sub>Parla con i colleghi</p></div>
            <button type="button" class="chat-hbtn" data-new aria-label="Nuova chat privata">${svg('plus', 22, 2.1)}</button>
            <button type="button" class="chat-hbtn" data-close aria-label="Chiudi la chat">${svg('close', 22, 2.3)}</button>
          </div>
          <label class="chat-search">${svg('search', 17, 2.2)}<input type="search" data-search placeholder="Cerca una conversazione…" autocomplete="off" aria-label="Cerca una conversazione" /></label>
        </div>
        <div class="chat-list" data-list></div>
      </section>

      <section class="chat-page is-right" data-page="new" aria-hidden="true">
        <div class="chat-head">
          <div class="chat-head-row">
            <button type="button" class="chat-hbtn" data-back-new aria-label="Indietro">${svg('back', 22, 2.3)}</button>
            <div class="chat-head-txt"><h2 class="chat-h-title">Nuova chat</h2><p class="chat-h-sub">Scegli un collega</p></div>
            <button type="button" class="chat-hbtn" data-close aria-label="Chiudi la chat">${svg('close', 22, 2.3)}</button>
          </div>
          <label class="chat-search">${svg('search', 17, 2.2)}<input type="search" data-user-search placeholder="Cerca un collega…" autocomplete="off" aria-label="Cerca un collega" /></label>
        </div>
        <div class="chat-list" data-users></div>
      </section>

      <section class="chat-page is-right" data-page="conv" aria-hidden="true">
        <div class="chat-head chat-head--conv">
          <div class="chat-head-row">
            <button type="button" class="chat-hbtn" data-back aria-label="Torna alle conversazioni">${svg('back', 22, 2.3)}</button>
            <span class="chat-c-av" data-c-av></span>
            <div class="chat-head-txt"><h2 class="chat-h-title chat-h-title--conv" data-c-title>—</h2><p class="chat-h-sub" data-c-sub></p></div>
            <button type="button" class="chat-hbtn" data-delete aria-label="Elimina la chat">${svg('trash', 20, 2.1)}</button>
            <button type="button" class="chat-hbtn" data-close aria-label="Chiudi la chat">${svg('close', 22, 2.3)}</button>
          </div>
        </div>
        <div class="chat-body">
          <div class="chat-msgs" data-msgs>
            <div class="chat-older" data-older><i></i><i></i><i></i></div>
            <div class="chat-stream" data-stream></div>
            <div class="chat-typing" data-typing aria-hidden="true"><span class="chat-typing-av" data-typing-av></span><span class="chat-typing-b"><i></i><i></i><i></i></span></div>
          </div>
          <button type="button" class="chat-fab" data-fab aria-label="Vai ai messaggi più recenti">${svg('down', 20, 2.4)}<span class="chat-fab-n" data-fab-n></span></button>
        </div>
        <div class="chat-composer">
          <textarea data-input rows="1" maxlength="2000" enterkeyhint="send" placeholder="Scrivi un messaggio…" aria-label="Scrivi un messaggio" class="chat-input"></textarea>
          <button type="button" data-send class="chat-send" aria-label="Invia il messaggio" disabled>${svg('send', 20, 2.2)}</button>
        </div>
      </section>
    </div>`;
  document.body.appendChild(overlay);
  const q = (s) => overlay.querySelector(s);
  Object.assign(ui, {
    pages: { inbox: q('[data-page="inbox"]'), new: q('[data-page="new"]'), conv: q('[data-page="conv"]') },
    list: q('[data-list]'),
    users: q('[data-users]'),
    inboxSub: q('[data-inbox-sub]'),
    search: q('[data-search]'),
    userSearch: q('[data-user-search]'),
    cAv: q('[data-c-av]'),
    cTitle: q('[data-c-title]'),
    cSub: q('[data-c-sub]'),
    msgs: q('[data-msgs]'),
    older: q('[data-older]'),
    stream: q('[data-stream]'),
    typing: q('[data-typing]'),
    typingAv: q('[data-typing-av]'),
    fab: q('[data-fab]'),
    fabN: q('[data-fab-n]'),
    input: q('[data-input]'),
    send: q('[data-send]'),
  });

  overlay.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeOverlay(overlay)));
  overlay.addEventListener('click', (e) => e.target === overlay && closeOverlay(overlay));
  q('[data-delete]').addEventListener('click', deleteConversation);
  q('[data-new]').addEventListener('click', openNewChat);
  q('[data-back-new]').addEventListener('click', () => goBack());
  q('[data-back]').addEventListener('click', () => goBack());
  // A pannello chiuso (anche col tasto indietro del telefono) si lascia la conversazione
  new MutationObserver(() => {
    if (!overlay.dataset.modalOpen) {
      popPageLayer();
      leaveConversation({ silent: true });
      show('inbox', { instant: true });
      st.query = '';
      ui.search.value = '';
    }
  }).observe(overlay, { attributes: true, attributeFilter: ['data-modal-open'] });

  ui.search.addEventListener('input', () => {
    st.query = ui.search.value.trim().toLowerCase();
    paintInbox();
  });
  ui.userSearch.addEventListener('input', paintUsers);
  ui.list.addEventListener('click', (e) => {
    const row = e.target.closest('[data-conv]');
    if (row) openConversation(st.inbox.find((c) => c.conversation_id === row.dataset.conv));
  });
  ui.users.addEventListener('click', (e) => {
    const row = e.target.closest('[data-user]');
    if (row) startDirect(st.users.find((u) => u.id === row.dataset.user));
  });
  ui.stream.addEventListener('click', (e) => {
    const retry = e.target.closest('[data-retry]');
    if (retry) retryMessage(retry.dataset.retry);
  });
  ui.msgs.addEventListener('scroll', onScroll, { passive: true });
  ui.fab.addEventListener('click', () => {
    scrollBottom(true);
    if (st.conv) st.conv.away = 0;
    paintFab();
  });
  ui.input.addEventListener('input', onInput);
  ui.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      sendMessage();
    }
  });
  ui.send.addEventListener('click', sendMessage);
}

/** Pagine: quella attiva scorre al centro, le altre restano a sinistra o a destra */
function show(page, { instant = false } = {}) {
  const order = { inbox: 0, new: 1, conv: 2 };
  if (instant) overlay.classList.add('chat-instant');
  for (const [name, el] of Object.entries(ui.pages)) {
    el.classList.remove('is-active', 'is-left', 'is-right');
    el.classList.add(name === page ? 'is-active' : order[name] < order[page] ? 'is-left' : 'is-right');
    el.setAttribute('aria-hidden', name === page ? 'false' : 'true');
  }
  st.page = page;
  if (instant) {
    void overlay.offsetWidth;
    overlay.classList.remove('chat-instant');
  }
}

/** Il tasto indietro del telefono torna alla pagina precedente prima di chiudere il pannello */
function pushPageLayer() {
  popPageLayer();
  st.pageLayer = pushLayer(() => {
    st.pageLayer = null;
    goBack({ fromHistory: true });
  });
}
function popPageLayer() {
  if (!st.pageLayer) return;
  releaseLayer(st.pageLayer);
  st.pageLayer = null;
}

function goBack({ fromHistory = false } = {}) {
  if (!fromHistory) popPageLayer();
  feedback.back?.();
  if (st.page === 'conv') leaveConversation();
  show('inbox');
  paintInbox();
}

/** Le righe entrano a cascata solo all'apertura della pagina, non a ogni aggiornamento dell'elenco */
function freshList(el) {
  el.classList.add('is-fresh');
  clearTimeout(el._freshTimer);
  el._freshTimer = setTimeout(() => el.classList.remove('is-fresh'), 1000);
}

/** Apre il pannello (opzionalmente direttamente su una conversazione) */
export async function openChat({ conversationId = null } = {}) {
  if (!st.uid) return;
  if (!overlay) build();
  if (!overlayOpen()) {
    show('inbox', { instant: true });
    freshList(ui.list);
    paintInbox();
    openOverlay(overlay);
  }
  hideBanner();
  refreshInbox().then(() => {
    if (conversationId && st.conv?.id !== conversationId) {
      const c = st.inbox.find((x) => x.conversation_id === conversationId);
      if (!c) return;
      if (st.conv) goBack();
      openConversation(c);
    }
  });
}

// ---------------------------------------------------------------
// Elenco conversazioni
// ---------------------------------------------------------------
function sortedInbox() {
  return [...st.inbox].sort((a, b) => {
    if ((a.kind === 'group') !== (b.kind === 'group')) return a.kind === 'group' ? -1 : 1;
    return String(b.last_message_at || '').localeCompare(String(a.last_message_at || ''));
  });
}
const convName = (c) => (c.kind === 'group' ? c.title || 'Tutti' : c.other_name || '—');

function previewOf(c) {
  if (!c.last_preview) return c.kind === 'group' ? 'Nessun messaggio: scrivi per primo' : 'Nessun messaggio';
  const mine = c.last_sender_id === st.uid;
  const who = mine ? 'Tu: ' : c.kind === 'group' ? `${firstName(c.last_sender_name)}: ` : '';
  return who + c.last_preview;
}

function paintInbox({ bumpId = null } = {}) {
  if (!ui.list) return;
  const n = totalUnread();
  ui.inboxSub.textContent = n ? `${n} ${n === 1 ? 'messaggio non letto' : 'messaggi non letti'}` : 'Parla con i colleghi';
  const rows = sortedInbox().filter((c) => !st.query || convName(c).toLowerCase().includes(st.query));
  if (!rows.length) {
    ui.list.innerHTML = `<div class="chat-empty">${svg('chat', 34, 1.6)}<b>Nessun risultato</b><span>Prova con un altro nome.</span></div>`;
    return;
  }
  let html = rows
    .map((c, i) => {
      const unread = c.unread || 0;
      const group = c.kind === 'group';
      return `<button type="button" class="chat-row${unread ? ' is-unread' : ''}${c.conversation_id === bumpId ? ' is-bump' : ''}" data-conv="${escapeHtml(c.conversation_id)}" style="--i:${Math.min(i, 12)}">
        <span class="chat-row-av">${group ? groupAvatar('lg') : avatarHtml(c.other_name, 'lg')}</span>
        <span class="chat-row-main">
          <span class="chat-row-top"><b class="chat-row-name">${escapeHtml(convName(c))}</b><time class="chat-row-time">${escapeHtml(listTime(c.last_message_at))}</time></span>
          <span class="chat-row-bot"><span class="chat-row-prev">${escapeHtml(previewOf(c))}</span>${unread ? `<span class="chat-unread">${unread > 99 ? '99+' : unread}</span>` : ''}</span>
        </span>
      </button>`;
    })
    .join('');
  if (!st.query && !st.inbox.some((c) => c.kind === 'direct')) {
    html += `<div class="chat-tip">${svg('plus', 18, 2)}<span>Per scrivere in privato a un collega tocca <b>＋</b> in alto e sceglilo dall'elenco.</span></div>`;
  }
  ui.list.innerHTML = html;
}

// ---------------------------------------------------------------
// Nuova chat privata
// ---------------------------------------------------------------
async function openNewChat() {
  feedback.tap?.();
  ui.userSearch.value = '';
  show('new');
  pushPageLayer();
  freshList(ui.users);
  paintUsers();
  try {
    st.users = await chatUsers();
    if (st.page === 'new') paintUsers();
  } catch (err) {
    console.warn('Chat: elenco utenti non aggiornato', err);
  }
}

function paintUsers() {
  const q = ui.userSearch.value.trim().toLowerCase();
  const list = st.users.filter((u) => u.id !== st.uid && (!q || u.name.toLowerCase().includes(q)));
  if (!list.length) {
    ui.users.innerHTML = `<div class="chat-empty">${svg('users', 34, 1.6)}<b>${st.users.length ? 'Nessun collega trovato' : 'Carico i colleghi…'}</b><span>${st.users.length ? 'Prova con un altro nome.' : ''}</span></div>`;
    return;
  }
  ui.users.innerHTML = list
    .map(
      (u, i) => `<button type="button" class="chat-row chat-row--user" data-user="${escapeHtml(u.id)}" style="--i:${Math.min(i, 12)}">
        <span class="chat-row-av">${avatarHtml(u.name, 'lg')}</span>
        <span class="chat-row-main"><span class="chat-row-top"><b class="chat-row-name">${escapeHtml(u.name)}</b></span><span class="chat-row-bot"><span class="chat-row-prev">${roleLabel(u.role)}</span></span></span>
      </button>`
    )
    .join('');
}

async function startDirect(user) {
  if (!user) return;
  feedback.tap?.();
  try {
    const id = await chatOpenDirect(user.id);
    let c = st.inbox.find((x) => x.conversation_id === id);
    if (!c) {
      c = { conversation_id: id, kind: 'direct', title: null, other_id: user.id, other_name: user.name, last_message_at: null, last_preview: null, last_sender_id: null, last_sender_name: null, unread: 0 };
    }
    popPageLayer();
    openConversation(c, { fromNew: true });
  } catch (err) {
    console.error(err);
    feedback.cancelAction?.();
  }
}

// ---------------------------------------------------------------
// Conversazione
// ---------------------------------------------------------------
async function openConversation(c, { fromNew = false } = {}) {
  if (!c) return;
  feedback.tap?.();
  const group = c.kind === 'group';
  const conv = {
    id: c.conversation_id,
    kind: c.kind,
    title: convName(c),
    otherId: c.other_id || null,
    messages: [],
    hasMore: true,
    loading: false,
    unreadAtOpen: c.unread || 0,
    dividerId: null,
    typing: new Map(),
    typingCh: null,
    lastTypingSent: 0,
    away: 0,
    token: uuid(),
  };
  st.conv = conv;
  ui.cAv.innerHTML = group ? groupAvatar('lg') : avatarHtml(c.other_name, 'lg');
  ui.cTitle.textContent = conv.title;
  ui.stream.innerHTML = '<div class="chat-loading"><i></i><i></i><i></i></div>';
  ui.older.classList.remove('is-on');
  ui.input.value = '';
  autosize();
  paintSend();
  paintFab();
  paintSub();
  show('conv');
  if (fromNew) {
    /* la pagina «Nuova chat» resta a sinistra: il tasto indietro torna all'elenco */
  }
  pushPageLayer();
  conv.typingCh = chatTypingChannel(conv.id, st.uid, (p) => onTyping(conv, p));
  await loadLatest(conv);
  if (window.matchMedia?.('(hover: hover)').matches) setTimeout(() => ui.input.focus({ preventScroll: true }), 380);
}

function leaveConversation({ silent = false } = {}) {
  const conv = st.conv;
  if (!conv) return;
  conv.typingCh?.close();
  clearTimeout(conv.typingTimer);
  st.conv = null;
  if (!silent) paintInbox();
}

async function deleteConversation() {
  const conv = st.conv;
  if (!conv) return;
  const ok = await confirmDialog({
    title: conv.kind === 'group' ? 'Svuotare la chat?' : 'Eliminare la chat?',
    message: 'I messaggi spariscono solo per te: gli altri continuano a vederli. Non si può annullare.',
    confirmLabel: conv.kind === 'group' ? 'Svuota' : 'Elimina',
    danger: true,
  });
  if (!ok || st.conv !== conv) return;
  try {
    await chatClear(conv.id);
  } catch (err) {
    console.error(err);
    await confirmDialog({ title: 'Chat non eliminata', message: 'Controlla la connessione e riprova.', confirmLabel: 'Ok' });
    return;
  }
  if (conv.kind !== 'group') st.inbox = st.inbox.filter((c) => c.conversation_id !== conv.id);
  if (st.conv === conv) goBack();
  await refreshInbox();
}

function paintSub() {
  const conv = st.conv;
  if (!conv) return;
  const typing = [...conv.typing.values()].filter((t) => t.until > Date.now());
  let text;
  let isTyping = false;
  if (typing.length) {
    isTyping = true;
    text = conv.kind === 'group' ? `${typing.length > 1 ? `${firstName(typing[0].name)} e altri` : firstName(typing[0].name)} sta scrivendo` : 'sta scrivendo';
  } else if (conv.kind === 'group') {
    const n = st.users.length;
    text = n ? `${n} persone · tutti gli utenti` : 'Tutti gli utenti registrati';
  } else {
    const u = st.users.find((x) => x.id === conv.otherId);
    text = u ? roleLabel(u.role) : 'Chat privata';
  }
  ui.cSub.innerHTML = isTyping ? `${escapeHtml(text)}<span class="chat-dots"><i></i><i></i><i></i></span>` : escapeHtml(text);
  ui.cSub.classList.toggle('is-typing', isTyping);
}

async function loadLatest(conv) {
  try {
    const rows = (await chatMessagesList(conv.id, { limit: PAGE })).reverse();
    if (st.conv !== conv) return;
    conv.messages = rows;
    conv.hasMore = rows.length >= PAGE;
    if (conv.unreadAtOpen > 0) {
      const others = rows.filter((m) => m.sender_id !== st.uid);
      const first = others[Math.max(0, others.length - conv.unreadAtOpen)];
      conv.dividerId = first?.id || null;
    }
  } catch (err) {
    console.error(err);
    if (st.conv === conv) ui.stream.innerHTML = `<div class="chat-empty">${svg('alert', 34, 1.6)}<b>Non riesco a caricare i messaggi</b><span>Controlla la connessione e riapri la chat.</span></div>`;
    return;
  }
  paintMessages();
  const divider = ui.stream.querySelector('[data-divider]');
  if (divider) ui.msgs.scrollTop = Math.max(0, divider.offsetTop - 64);
  else scrollBottom(false);
  paintFab();
  markReadSoon();
}

/** Riprende dal database i messaggi più recenti (controllo di riserva se il tempo reale non è arrivato) */
async function syncLatest() {
  const conv = st.conv;
  if (!conv) return;
  try {
    const rows = (await chatMessagesList(conv.id, { limit: 30 })).reverse();
    if (st.conv !== conv) return;
    const fresh = rows.filter((r) => !conv.messages.some((m) => m.id === r.id || (r.client_id && m.client_id === r.client_id)));
    if (!fresh.length) return;
    const stick = atBottom();
    for (const r of fresh) mergeMessage(conv, r);
    paintMessages({ newKeys: new Set(fresh.map(keyOf)) });
    if (stick) scrollBottom(true);
    markReadSoon();
  } catch (err) {
    /* al prossimo giro */
  }
}

const keyOf = (m) => m.client_id || m.id;

/** Aggiunge (o aggiorna, se è la conferma di un messaggio mio in invio) e tiene l'ordine per data */
function mergeMessage(conv, row) {
  const i = conv.messages.findIndex((m) => m.id === row.id || (row.client_id && m.client_id === row.client_id));
  if (i >= 0) conv.messages[i] = { ...conv.messages[i], ...row, _status: 'sent' };
  else conv.messages.push(row);
  conv.messages.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
}

function messagesHtml(conv, newKeys, okKeys) {
  const msgs = conv.messages;
  const group = conv.kind === 'group';
  const near = (a, b) => a && b && a.sender_id === b.sender_id && dayKey(a.created_at) === dayKey(b.created_at) && Math.abs(new Date(b.created_at) - new Date(a.created_at)) < 4 * 60000;
  let html = '';
  let lastDay = '';
  msgs.forEach((m, i) => {
    const prev = msgs[i - 1];
    const next = msgs[i + 1];
    const day = dayKey(m.created_at);
    if (day !== lastDay) {
      html += `<div class="chat-day"><span>${escapeHtml(dayLabel(m.created_at))}</span></div>`;
      lastDay = day;
    }
    const dividerHere = conv.dividerId && conv.dividerId === m.id;
    if (dividerHere) {
      const n = conv.unreadAtOpen;
      html += `<div class="chat-unread-div" data-divider><span>${n} ${n === 1 ? 'nuovo messaggio' : 'nuovi messaggi'}</span></div>`;
    }
    const mine = m.sender_id === st.uid;
    const first = !prev || !near(prev, m) || dividerHere || dayKey(prev.created_at) !== day;
    const last = !next || !near(m, next) || (conv.dividerId && conv.dividerId === next.id);
    const key = keyOf(m);
    const status = m._status || 'sent';
    const cls = ['chat-m', mine ? 'is-mine' : 'is-theirs', first ? 'is-first' : '', last ? 'is-last' : '', newKeys?.has(key) ? 'is-new' : '', okKeys?.has(key) ? 'is-ok' : '', status === 'sending' ? 'is-sending' : '', status === 'failed' ? 'is-failed' : '']
      .filter(Boolean)
      .join(' ');
    const tick = !mine ? '' : status === 'sending' ? `<span class="chat-st chat-st--wait">${svg('clock', 13, 2.2)}</span>` : status === 'failed' ? '' : `<span class="chat-st chat-st--ok">${svg('check', 14, 2.6)}</span>`;
    const av = group && !mine ? `<span class="chat-m-av">${last ? avatarHtml(m.sender_name, 'sm') : ''}</span>` : '';
    const sn = group && !mine && first ? `<span class="chat-sn" style="--h:${hueOf(m.sender_name)}">${escapeHtml(firstName(m.sender_name))}</span>` : '';
    html += `<div class="${cls}" data-k="${escapeHtml(key)}">${av}<div class="chat-col"><div class="chat-b">${sn}<span class="chat-txt">${escapeHtml(m.body)}</span><span class="chat-meta"><time>${fmtTime(m.created_at)}</time>${tick}</span></div>${
      status === 'failed' ? `<button type="button" class="chat-retry" data-retry="${escapeHtml(key)}">${svg('alert', 14, 2.3)}Non inviato · tocca per riprovare</button>` : ''
    }</div></div>`;
  });
  if (!msgs.length) {
    html = `<div class="chat-empty chat-empty--conv">${svg('chat', 40, 1.5)}<b>${conv.kind === 'group' ? 'Nessun messaggio nel gruppo' : 'Nessun messaggio'}</b><span>${conv.kind === 'group' ? 'Scrivi per primo a tutti i colleghi.' : `Scrivi qualcosa a ${escapeHtml(firstName(conv.title))}.`}</span></div>`;
  }
  return html;
}

function paintMessages({ newKeys = null, okKeys = null } = {}) {
  const conv = st.conv;
  if (!conv) return;
  ui.stream.innerHTML = messagesHtml(conv, newKeys, okKeys);
  ui.older.classList.toggle('is-on', conv.loading);
}

// ---------------------------------------------------------------
// Scorrimento
// ---------------------------------------------------------------
const distFromBottom = () => ui.msgs.scrollHeight - ui.msgs.scrollTop - ui.msgs.clientHeight;
const atBottom = () => distFromBottom() < 120;
function scrollBottom(smooth) {
  ui.msgs.scrollTo({ top: ui.msgs.scrollHeight, behavior: smooth && !reduced() ? 'smooth' : 'auto' });
}

function paintFab() {
  const conv = st.conv;
  const show = !!conv && distFromBottom() > 260;
  ui.fab.classList.toggle('is-on', show);
  const n = conv?.away || 0;
  ui.fabN.textContent = n ? String(n > 99 ? '99+' : n) : '';
  ui.fabN.classList.toggle('is-on', n > 0);
}

function onScroll() {
  const conv = st.conv;
  if (!conv) return;
  if (atBottom() && conv.away) conv.away = 0;
  paintFab();
  if (ui.msgs.scrollTop < 70 && conv.hasMore && !conv.loading && conv.messages.length) loadOlder(conv);
}

async function loadOlder(conv) {
  conv.loading = true;
  ui.older.classList.add('is-on');
  const prevH = ui.msgs.scrollHeight;
  const prevTop = ui.msgs.scrollTop;
  try {
    const rows = (await chatMessagesList(conv.id, { before: conv.messages[0].created_at, limit: PAGE })).reverse();
    if (st.conv !== conv) return;
    conv.hasMore = rows.length >= PAGE;
    conv.messages = [...rows, ...conv.messages];
    paintMessages();
    ui.msgs.scrollTop = prevTop + (ui.msgs.scrollHeight - prevH); // la vista resta ferma sul messaggio che si stava leggendo
  } catch (err) {
    console.warn(err);
  } finally {
    conv.loading = false;
    ui.older.classList.remove('is-on');
  }
}

// ---------------------------------------------------------------
// Scrittura e invio
// ---------------------------------------------------------------
function autosize() {
  ui.input.style.height = 'auto';
  ui.input.style.height = `${Math.min(ui.input.scrollHeight, 120)}px`;
}
function paintSend() {
  const has = !!ui.input.value.trim();
  ui.send.disabled = !has;
  ui.send.classList.toggle('is-ready', has);
}
function onInput() {
  autosize();
  paintSend();
  const conv = st.conv;
  if (conv && ui.input.value.trim() && Date.now() - conv.lastTypingSent > 2500) {
    conv.lastTypingSent = Date.now();
    conv.typingCh?.send(st.name);
  }
}

async function sendMessage() {
  const conv = st.conv;
  const body = ui.input.value.trim();
  if (!conv || !body) return;
  const cid = uuid();
  const msg = { id: `tmp-${cid}`, client_id: cid, conversation_id: conv.id, sender_id: st.uid, sender_name: st.name, body, created_at: new Date().toISOString(), _status: 'sending' };
  conv.messages.push(msg);
  ui.input.value = '';
  autosize();
  paintSend();
  ui.input.focus({ preventScroll: true });
  feedback.commentSend?.();
  if (!reduced()) {
    ui.send.classList.add('is-flying');
    setTimeout(() => ui.send.classList.remove('is-flying'), 460);
  }
  paintMessages({ newKeys: new Set([cid]) });
  scrollBottom(true);
  touchInbox(conv, msg);
  await deliver(conv, msg);
}

async function deliver(conv, msg) {
  try {
    const row = await chatSend(msg.conversation_id, msg.body, msg.client_id);
    const live = st.conv === conv;
    const i = conv.messages.findIndex((m) => m.client_id === msg.client_id);
    if (i >= 0) conv.messages[i] = { ...row, _status: 'sent' };
    conv.messages.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)) || String(a.id).localeCompare(String(b.id)));
    if (live) {
      const stick = atBottom();
      paintMessages({ okKeys: new Set([msg.client_id]) });
      if (stick) scrollBottom(false);
    }
  } catch (err) {
    console.error(err);
    msg._status = 'failed';
    if (st.conv === conv) paintMessages();
    feedback.cancelAction?.();
  }
}

async function retryMessage(key) {
  const conv = st.conv;
  const msg = conv?.messages.find((m) => keyOf(m) === key);
  if (!msg || msg._status !== 'failed') return;
  msg._status = 'sending';
  paintMessages();
  await deliver(conv, msg);
}

/** L'elenco riflette subito il messaggio inviato (anche per una chat privata appena iniziata) */
function touchInbox(conv, msg) {
  let c = st.inbox.find((x) => x.conversation_id === conv.id);
  if (!c) {
    c = { conversation_id: conv.id, kind: conv.kind, title: conv.title, other_id: conv.otherId, other_name: conv.title, unread: 0 };
    st.inbox.push(c);
  }
  Object.assign(c, { last_message_at: msg.created_at, last_preview: msg.body.replace(/\s+/g, ' ').slice(0, 120), last_sender_id: msg.sender_id, last_sender_name: msg.sender_name, unread: 0 });
}

// ---------------------------------------------------------------
// Messaggi in arrivo, «sta scrivendo…», lettura
// ---------------------------------------------------------------
async function onIncoming(row) {
  if (!row?.conversation_id || !st.uid) return;
  let c = st.inbox.find((x) => x.conversation_id === row.conversation_id);
  if (!c) {
    await refreshInbox(); // conversazione nuova (es. un collega mi scrive per la prima volta)
    c = st.inbox.find((x) => x.conversation_id === row.conversation_id);
    if (!c) return;
  }
  const mine = row.sender_id === st.uid;
  const conv = st.conv && st.conv.id === row.conversation_id ? st.conv : null;
  Object.assign(c, { last_message_at: row.created_at, last_preview: String(row.body || '').replace(/\s+/g, ' ').slice(0, 120), last_sender_id: row.sender_id, last_sender_name: row.sender_name });

  if (conv) {
    const known = conv.messages.some((m) => m.id === row.id || (row.client_id && m.client_id === row.client_id && m._status !== 'sending'));
    if (!known) {
      const stick = atBottom();
      mergeMessage(conv, row);
      conv.typing.delete(row.sender_id);
      paintSub();
      paintTyping();
      paintMessages({ newKeys: new Set([keyOf(row)]) });
      if (mine || stick) scrollBottom(true);
      else {
        conv.away += 1;
        paintFab();
      }
    }
  }
  if (mine) {
    c.unread = 0;
    paintInbox();
    return;
  }
  const viewing = !!conv && overlayOpen() && st.page === 'conv' && document.visibilityState === 'visible';
  if (viewing) {
    c.unread = 0;
    markReadSoon();
    feedback.commentReceive?.();
  } else {
    c.unread = (c.unread || 0) + 1;
    feedback.commentReceive?.();
    if (!overlayOpen()) showBanner(c, row);
  }
  if (document.hidden) notifyHidden(c, row);
  paintBadge({ bump: !viewing });
  if (overlay) paintInbox({ bumpId: c.conversation_id });
}

/** App ridotta a icona (ma aperta): avviso di sistema, anche senza la push dal server */
async function notifyHidden(c, row) {
  if (!pushKindOn(st.uid, 'chat')) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    const tag = `chat-${c.conversation_id}`;
    // se la push dal server è già arrivata per questa chat non si suona due volte
    const shown = await reg.getNotifications({ tag });
    const who = row.sender_name || 'Un collega';
    await reg.showNotification(c.kind === 'group' ? `${who} · Tutti` : who, {
      body: String(row.body || '').replace(/\s+/g, ' ').slice(0, 140),
      icon: './assets/icons/icon-192.png',
      badge: './assets/icons/badge-chat.png',
      tag,
      renotify: !shown.some((n) => Date.now() - (n.data?.at || 0) < 10000),
      data: { kind: 'chat', id: c.conversation_id, url: `./?chat=${c.conversation_id}`, at: Date.now() },
    });
  } catch (err) {
    console.warn('Chat: avviso di sistema non mostrato', err);
  }
}

function markReadSoon() {
  clearTimeout(st.readTimer);
  st.readTimer = setTimeout(async () => {
    const conv = st.conv;
    if (!conv || !overlayOpen() || st.page !== 'conv' || document.visibilityState !== 'visible') return;
    const c = st.inbox.find((x) => x.conversation_id === conv.id);
    if (c && c.unread) {
      c.unread = 0;
      paintBadge();
      paintInbox();
    }
    try {
      await chatMarkRead(conv.id);
    } catch (err) {
      /* si riprova alla prossima apertura */
    }
  }, 350);
}

function onTyping(conv, payload) {
  if (st.conv !== conv) return;
  conv.typing.set(payload.uid, { name: payload.name, until: Date.now() + TYPING_MS });
  paintSub();
  paintTyping();
  clearTimeout(conv.typingTimer);
  conv.typingTimer = setTimeout(() => {
    for (const [k, v] of conv.typing) if (v.until <= Date.now()) conv.typing.delete(k);
    if (st.conv === conv) {
      paintSub();
      paintTyping();
    }
  }, TYPING_MS + 100);
}

/** Bolla con tre puntini che saltellano, in fondo ai messaggi */
function paintTyping() {
  const conv = st.conv;
  const who = conv ? [...conv.typing.values()].find((t) => t.until > Date.now()) : null;
  const was = ui.typing.classList.contains('is-on');
  if (who) ui.typingAv.innerHTML = conv.kind === 'group' ? avatarHtml(who.name, 'sm') : '';
  ui.typing.classList.toggle('is-on', !!who);
  ui.typing.classList.toggle('chat-typing--group', !!who && conv.kind === 'group');
  if (who && !was && atBottom()) setTimeout(() => scrollBottom(true), 30);
}

// ---------------------------------------------------------------
// Avviso in alto per i messaggi che arrivano a pannello chiuso
// ---------------------------------------------------------------
function showBanner(c, row) {
  if (document.documentElement.classList.contains('soc-tour-on')) return; // non si sovrappone al tour
  if (!banner) {
    banner = document.createElement('button');
    banner.type = 'button';
    banner.id = 'chat-banner';
    banner.addEventListener('click', () => {
      const id = banner.dataset.conv;
      hideBanner();
      openChat({ conversationId: id });
    });
    document.body.appendChild(banner);
  }
  const group = c.kind === 'group';
  banner.dataset.conv = c.conversation_id;
  banner.innerHTML = `<span class="chat-bn-av">${group ? groupAvatar('md') : avatarHtml(row.sender_name, 'md')}</span>
    <span class="chat-bn-txt"><b>${escapeHtml(group ? `Tutti · ${firstName(row.sender_name)}` : firstName(row.sender_name))}</b><span>${escapeHtml(String(row.body || '').replace(/\s+/g, ' ').slice(0, 90))}</span></span>`;
  banner.classList.remove('is-on');
  void banner.offsetWidth;
  banner.classList.add('is-on');
  clearTimeout(st.bannerTimer);
  st.bannerTimer = setTimeout(hideBanner, 4600);
}
function hideBanner() {
  clearTimeout(st.bannerTimer);
  banner?.classList.remove('is-on');
}
