// =============================================================
// social-inbox.js — Campanella in testata e inbox delle attività (reazioni e commenti ricevuti)
// =============================================================
import { closeOverlay, enableSheetDrag, openOverlay } from '../../shared/ui-utils.js';
import { escapeHtml } from '../../shared/html-utils.js';
import feedback from '../../shared/feedback.js';
import { toastError } from '../../shared/toast.js';
import { socialListNotifications, socialMarkRead } from '../../data/supabase.js';
import { emojiOf, reactionOf, svgIcon, timeAgo } from './social-config.js';

let overlay = null;
let list = null;
let markAllBtn = null;
let items = [];
let onSelect = null;
let unread = 0;

/** Il numero sulla campanella (e un piccolo «squillo» quando aumenta) */
export function setBadge(count, { ring = false } = {}) {
  unread = Math.max(0, count);
  const badge = document.getElementById('social-bell-badge');
  const btn = document.getElementById('social-bell-btn');
  if (badge) {
    badge.textContent = unread > 9 ? '9+' : String(unread);
    badge.classList.toggle('is-on', unread > 0);
  }
  btn?.setAttribute('aria-label', unread ? `Attività: ${unread} da leggere` : 'Attività');
  if (btn && ring) {
    btn.classList.remove('is-ring');
    void btn.offsetWidth;
    btn.classList.add('is-ring');
  }
  if (markAllBtn) markAllBtn.disabled = unread === 0;
}
export const getBadge = () => unread;

export function initInbox({ select }) {
  onSelect = select;
  const btn = document.getElementById('social-bell-btn');
  btn?.addEventListener('click', openInbox);
}

function build() {
  overlay = document.createElement('div');
  overlay.id = 'social-inbox';
  overlay.className = 'modal-overlay hidden fixed inset-0 z-[98] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm px-0 sm:px-4';
  overlay.innerHTML = `
    <div class="modal-panel soc-sheet w-full sm:max-w-md bg-graphite-900 border border-graphite-700 rounded-t-2xl sm:rounded-2xl flex flex-col" role="dialog" aria-modal="true" aria-labelledby="social-inbox-title">
      <div data-sheet-drag class="sheet-grabber sm:hidden"><span class="sheet-grabber-pill"></span></div>
      <div data-sheet-drag class="flex items-center justify-between gap-2 px-5 pb-3 pt-1 sm:pt-3 border-b border-graphite-800 shrink-0">
        <h3 id="social-inbox-title" class="font-display font-bold text-lg uppercase tracking-wide">Attività</h3>
        <button type="button" data-close aria-label="Chiudi" class="modal-close modal-close--on-light shrink-0">${svgIcon('close', 24, 2.5)}</button>
      </div>
      <div class="soc-inbox-bar shrink-0">
        <p class="ui-note text-graphite-500">Reazioni e commenti dei colleghi</p>
        <button type="button" data-all class="soc-link" disabled>${svgIcon('checks', 16)}<span>Segna tutte come lette</span></button>
      </div>
      <div class="soc-body flex-1 min-h-0 overflow-y-auto px-3 pb-3" data-list></div>
    </div>`;
  document.body.appendChild(overlay);
  const panel = overlay.querySelector('.modal-panel');
  list = overlay.querySelector('[data-list]');
  markAllBtn = overlay.querySelector('[data-all]');
  const close = () => closeOverlay(overlay);
  overlay.querySelector('[data-close]').addEventListener('click', close);
  overlay.addEventListener('click', (e) => e.target === overlay && close());
  enableSheetDrag(panel, close);
  markAllBtn.disabled = unread === 0;

  markAllBtn.addEventListener('click', async () => {
    try {
      await socialMarkRead();
      items.forEach((n) => (n.read_at = n.read_at || new Date().toISOString()));
      feedback.inboxCleared();
      setBadge(0);
      render();
    } catch (err) {
      console.error(err);
      toastError('Impossibile segnare gli avvisi come letti.');
    }
  });
  list.addEventListener('click', (e) => {
    const row = e.target.closest('[data-nid]');
    if (!row) return;
    const n = items.find((x) => x.id === row.dataset.nid);
    if (!n) return;
    feedback.tap();
    if (!n.read_at) {
      n.read_at = new Date().toISOString();
      setBadge(unread - 1);
    }
    close();
    onSelect?.(n);
  });
}

export async function openInbox() {
  if (!overlay) build();
  feedback.tap();
  list.innerHTML = `<div class="soc-skels" aria-hidden="true">${'<div class="soc-skel"><span></span><div><i></i><i></i></div></div>'.repeat(4)}</div>`;
  openOverlay(overlay);
  try {
    items = await socialListNotifications({ limit: 60 });
    render();
  } catch (err) {
    console.error(err);
    list.innerHTML = `<div class="soc-empty"><p class="soc-empty-t">Impossibile caricare</p><p class="soc-empty-s">Controlla la connessione e riprova.</p></div>`;
  }
}

/** Se l'inbox è aperta, mostra subito l'avviso appena arrivato in cima */
export function pushIntoInbox(n) {
  if (!overlay?.dataset.modalOpen || items.some((x) => x.id === n.id)) return;
  items.unshift(n);
  render();
}

function render() {
  if (!items.length) {
    list.innerHTML = `<div class="soc-empty">
      <span class="soc-empty-ico">${svgIcon('bell', 30, 1.8)}</span>
      <p class="soc-empty-t">Nessuna attività</p>
      <p class="soc-empty-s">Quando un collega reagisce o commenta un tuo movimento o un tuo intervento, lo trovi qui.</p>
    </div>`;
    return;
  }
  list.innerHTML = `<ul class="soc-nlist">${items
    .map((n, i) => {
      const def = reactionOf(n.reaction);
      const who = escapeHtml(n.actor_name || 'Un collega');
      const isReaction = n.kind === 'reaction';
      const lead = isReaction
        ? `<span class="soc-n-lead" style="--rgb:${def?.rgb || '47, 79, 146'}"><span>${emojiOf(n.reaction)}</span></span>`
        : `<span class="soc-n-lead soc-n-lead--comm">${svgIcon('message', 19)}</span>`;
      const text = isReaction
        ? `<b>${who}</b> ha reagito al tuo elemento`
        : `<b>${who}</b> ha commentato: <span class="soc-n-quote">“${escapeHtml(n.snippet || '')}”</span>`;
      return `<li><button type="button" class="soc-n${n.read_at ? '' : ' is-unread'}" data-nid="${escapeHtml(n.id)}" style="--i:${Math.min(i, 8)}">
        ${lead}
        <span class="soc-n-text"><span class="soc-n-title">${text}</span><span class="soc-n-sub">${escapeHtml(n.target_label || '')} · ${escapeHtml(timeAgo(n.created_at))}</span></span>
        <span class="soc-n-dot" aria-hidden="true"></span>
      </button></li>`;
    })
    .join('')}</ul>`;
}
