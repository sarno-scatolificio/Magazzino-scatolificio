// =============================================================
// social-bar.js — Barra delle reazioni e selettore emoji (sotto movimenti e interventi)
// =============================================================
//   createSocialBar()   barra completa: «Reagisci» · riepilogo delle reazioni · commenti
//   attachSocialMini()  indicatore piccolo (solo lettura) per le righe degli elenchi
//   openReactionPicker() il selettore a comparsa con le 7 emoji

import feedback from '../../shared/feedback.js';
import { REACTIONS, emojiOf, reactionOf, svgIcon } from './social-config.js';
import { getSummary, topReactions, totalReactions, watchSummary } from './social-store.js';
import { sendReaction } from './social-actions.js';
import { openSocialSheet } from './social-sheet.js';

// ---------------------------------------------------------------
// Selettore a comparsa
// ---------------------------------------------------------------
let picker = null;

export function closeReactionPicker() {
  if (!picker) return;
  const p = picker;
  picker = null;
  p.cleanup();
  p.el.classList.add('is-out');
  setTimeout(() => p.el.remove(), 150);
}

/**
 * Apre il selettore sopra (o sotto, se manca lo spazio) l'elemento indicato.
 * @param {HTMLElement} anchor
 * @param {{ current?: string|null, onPick: (key: string, fromRect: DOMRect) => void }} opts
 */
export function openReactionPicker(anchor, { current = null, onPick } = {}) {
  if (picker && picker.anchor === anchor) {
    closeReactionPicker(); // secondo tocco sullo stesso pulsante: si chiude
    return;
  }
  closeReactionPicker();
  const el = document.createElement('div');
  el.className = 'soc-picker';
  el.setAttribute('role', 'menu');
  el.setAttribute('aria-label', 'Scegli una reazione');
  el.innerHTML = REACTIONS.map(
    (r, i) =>
      `<button type="button" role="menuitem" class="soc-pick${current === r.key ? ' is-current' : ''}" data-key="${r.key}" style="--i:${i};--rgb:${r.rgb}" aria-label="${r.label}" title="${r.label}"><span>${r.emoji}</span></button>`
  ).join('');
  document.body.appendChild(el);

  // Posizione: allineato a sinistra del pulsante, dentro lo schermo
  const a = anchor.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const left = Math.max(8, Math.min(a.left, window.innerWidth - w - 8));
  let top = a.top - h - 8;
  const below = top < 8 + (parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sat')) || 0);
  if (below) top = Math.min(a.bottom + 8, window.innerHeight - h - 8);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.setProperty('--ox', `${Math.max(16, Math.min(a.left + a.width / 2 - left, w - 16))}px`);
  el.classList.toggle('is-below', below);

  const onDoc = (e) => {
    if (!el.contains(e.target) && !anchor.contains(e.target)) closeReactionPicker();
  };
  const onKey = (e) => e.key === 'Escape' && closeReactionPicker();
  const onMove = () => closeReactionPicker();
  document.addEventListener('pointerdown', onDoc, true);
  document.addEventListener('keydown', onKey);
  window.addEventListener('scroll', onMove, true);
  window.addEventListener('resize', onMove);
  const cleanup = () => {
    document.removeEventListener('pointerdown', onDoc, true);
    document.removeEventListener('keydown', onKey);
    window.removeEventListener('scroll', onMove, true);
    window.removeEventListener('resize', onMove);
  };
  picker = { el, anchor, cleanup };

  el.addEventListener('click', (e) => {
    const btn = e.target.closest('.soc-pick');
    if (!btn) return;
    e.stopPropagation();
    const rect = btn.querySelector('span')?.getBoundingClientRect() || btn.getBoundingClientRect(); // da qui parte l'animazione
    closeReactionPicker();
    onPick?.(btn.dataset.key, rect);
  });
  feedback.reactionOpen();
  el.querySelector('.soc-pick.is-current, .soc-pick')?.focus({ preventScroll: true });
}

// ---------------------------------------------------------------
// Barra completa
// ---------------------------------------------------------------
const stackHtml = (keys) => keys.map((k, i) => `<span class="soc-stack-i" style="--z:${keys.length - i}">${emojiOf(k)}</span>`).join('');

/**
 * @param {{ type: 'movimento'|'intervento', id: string, ctx?: object|(() => object), compact?: boolean }} opts
 *   ctx = { title, subtitle, onOpenTarget } per l'intestazione della scheda che si apre da qui
 * @returns {{ el: HTMLElement, setTarget: (type: string, id: string, ctx?: object|(() => object)) => void }}
 */
export function createSocialBar({ type, id, ctx = null, compact = false } = {}) {
  const el = document.createElement('div');
  el.className = `soc-bar${compact ? ' soc-bar--compact' : ''}`;
  el.innerHTML = `
    <button type="button" class="soc-btn soc-btn--react" data-act="react" aria-haspopup="menu">
      <span class="soc-btn-ico" data-ico>${svgIcon('smilePlus', 18)}</span><span class="soc-btn-label" data-label>Reagisci</span>
    </button>
    <button type="button" class="soc-btn soc-btn--sum" data-act="reactions" hidden>
      <span class="soc-stack" data-stack></span><span class="soc-n" data-total></span>
    </button>
    <span class="soc-spacer"></span>
    <button type="button" class="soc-btn soc-btn--comm" data-act="comments" aria-label="Commenti">
      <span class="soc-btn-ico">${svgIcon('message', 18)}</span><span class="soc-n" data-comments></span>
    </button>`;
  const q = (s) => el.querySelector(s);
  const reactBtn = q('[data-act="react"]');
  const sumBtn = q('[data-act="reactions"]');
  const commBtn = q('[data-act="comments"]');

  let cur = { type, id, ctx };
  let unwatch = null;
  let last = { total: -1, comments: -1, mine: undefined };

  const bump = (node) => {
    node.classList.remove('soc-bump');
    void node.offsetWidth;
    node.classList.add('soc-bump');
  };

  function paint(s) {
    const total = totalReactions(s);
    const mine = reactionOf(s.mine);
    reactBtn.classList.toggle('is-mine', !!mine);
    if (mine) reactBtn.style.setProperty('--rgb', mine.rgb);
    q('[data-ico]').innerHTML = mine ? `<span class="soc-mine-emoji">${mine.emoji}</span>` : svgIcon('smilePlus', 18);
    q('[data-label]').textContent = mine ? mine.label : 'Reagisci';
    reactBtn.setAttribute('aria-label', mine ? `La tua reazione: ${mine.label}. Tocca per cambiarla` : 'Reagisci');
    if (mine && last.mine !== s.mine && last.mine !== undefined) bump(q('[data-ico]'));

    sumBtn.hidden = total === 0;
    q('[data-stack]').innerHTML = stackHtml(topReactions(s, 3));
    q('[data-total]').textContent = total ? String(total) : '';
    sumBtn.setAttribute('aria-label', `${total} reazioni: vedi chi ha reagito`);
    if (last.total >= 0 && total !== last.total) bump(sumBtn);

    q('[data-comments]').textContent = s.c ? String(s.c) : '';
    commBtn.classList.toggle('has-n', s.c > 0);
    commBtn.setAttribute('aria-label', s.c ? `Commenti (${s.c})` : 'Commenti');
    if (last.comments >= 0 && s.c !== last.comments) bump(commBtn);
    last = { total, comments: s.c, mine: s.mine };
  }

  function follow() {
    unwatch?.();
    last = { total: -1, comments: -1, mine: undefined };
    paint(getSummary(cur.type, cur.id));
    unwatch = watchSummary(cur.type, cur.id, paint, el);
  }

  const context = () => (typeof cur.ctx === 'function' ? cur.ctx() : cur.ctx) || {};
  const openSheet = (tab) => openSocialSheet({ type: cur.type, id: cur.id, tab, ...context() });

  reactBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openReactionPicker(reactBtn, {
      current: getSummary(cur.type, cur.id).mine,
      onPick: (key, rect) => sendReaction(cur.type, cur.id, key, reactBtn, rect),
    });
  });
  sumBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openSheet('reactions');
  });
  commBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    openSheet('comments');
  });

  if (cur.id) follow();
  return {
    el,
    setTarget(newType, newId, newCtx = null) {
      cur = { type: newType, id: newId, ctx: newCtx };
      follow();
    },
  };
}

// ---------------------------------------------------------------
// Indicatore piccolo per gli elenchi (solo lettura)
// ---------------------------------------------------------------
/** Aggiunge in coda a `host` «🔥👏 3 · 💬 2», visibile solo se c'è almeno una reazione o un commento */
export function attachSocialMini(host, type, id) {
  if (!host || !id) return;
  const el = document.createElement('div');
  el.className = 'soc-mini';
  el.hidden = true;
  host.appendChild(el);
  watchSummary(
    type,
    id,
    (s) => {
      const total = totalReactions(s);
      el.hidden = total === 0 && s.c === 0;
      el.innerHTML =
        (total ? `<span class="soc-stack soc-stack--sm">${stackHtml(topReactions(s, 3))}</span><span class="soc-n">${total}</span>` : '') +
        (s.c ? `<span class="soc-mini-comm">${svgIcon('message', 13)}<span class="soc-n">${s.c}</span></span>` : '');
      el.setAttribute('aria-label', `${total} reazioni, ${s.c} commenti`);
    },
    el
  );
}

