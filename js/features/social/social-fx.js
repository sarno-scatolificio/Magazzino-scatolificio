// =============================================================
// social-fx.js — Animazioni a schermo intero di reazioni e avvisi (discrete, mai bloccanti)
// =============================================================
// Il livello sta sopra a tutto ma non intercetta i tocchi (pointer-events: none): l'app resta usabile durante
// l'animazione, che dura circa un secondo e mezzo. Con «riduci animazioni» attivo restano solo la pillola
// dell'avviso e un'emoji che compare e sparisce con una dissolvenza.

import { reactionOf } from './social-config.js';
import { escapeHtml } from '../../shared/html-utils.js';

let layer = null;
let active = 0; // animazioni in corso: se ce ne sono troppe insieme le nuove si limitano all'essenziale
let pill = null;
let pillTimer = null;

const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const rand = (a, b) => a + Math.random() * (b - a);

function getLayer() {
  if (!layer || !layer.isConnected) {
    layer = document.createElement('div');
    layer.className = 'soc-fx-layer';
    layer.setAttribute('aria-hidden', 'true');
    document.body.appendChild(layer);
  }
  return layer;
}

function track(node, ms) {
  active += 1;
  setTimeout(() => {
    node.remove();
    active = Math.max(0, active - 1);
  }, ms);
}

/** Centro dell'elemento da cui parte l'animazione (se manca, il basso dello schermo) */
function originOf(anchor) {
  const r = anchor?.getBoundingClientRect?.();
  if (r && r.width) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  return { x: window.innerWidth / 2, y: window.innerHeight * 0.82 };
}

/**
 * Invio di una reazione, in tre tempi:
 *  1. l'emoji scelta parte dal punto in cui è stata toccata (nel selettore) e si ingrandisce in alto sullo schermo,
 *     con un alone del suo colore e uno scoppio di emoji;
 *  2. resta un istante;
 *  3. si rimpicciolisce e vola fino al punto della barra dove compare la reazione (in basso a sinistra sotto l'elemento).
 * L'emoji è disegnata grande (120 px) e non viene mai ingrandita oltre la sua dimensione: resta nitida.
 * @param {string} key reazione
 * @param {HTMLElement|null} anchor pulsante della barra (o riga della scheda) dove la reazione "atterra"
 * @param {DOMRect|null} fromRect posizione dell'emoji toccata (se manca, parte dal pulsante)
 */
export function playSendFx(key, anchor, fromRect = null) {
  const def = reactionOf(key);
  if (!def) return;
  const host = getLayer();
  const light = reduced() || active > 2;
  const targetEl = anchor?.querySelector?.('.soc-btn-ico, .soc-q-emoji') || anchor || null;
  const target = originOf(targetEl);
  const tSize = Math.max(targetEl?.getBoundingClientRect?.().height || 0, 18);
  const start = fromRect?.width ? { x: fromRect.left + fromRect.width / 2, y: fromRect.top + fromRect.height / 2 } : target;
  const sSize = Math.max(fromRect?.height || 0, 22);
  // L'emoji si ingrandisce appena sopra il punto in cui è stata toccata (nel selettore, a ridosso della barra) e da lì scende
  const peak = { x: Math.max(44, Math.min(start.x, window.innerWidth - 44)), y: Math.max(start.y - 34, 70) };
  const BASE = 120; // dimensione di disegno: le scale restano sempre sotto 1
  const peakScale = 0.42; // zoom contenuto

  // La reazione nella barra compare solo quando l'emoji è atterrata
  anchor?.classList.add('soc-await');
  let landed = false;
  const land = () => {
    if (landed) return;
    landed = true;
    anchor?.classList.remove('soc-await');
    if (targetEl) {
      targetEl.classList.remove('soc-bump');
      void targetEl.offsetWidth;
      targetEl.classList.add('soc-bump');
    }
  };

  const wrap = document.createElement('div');
  wrap.className = 'soc-fx soc-fx--send';
  wrap.style.setProperty('--rgb', def.rgb);
  // nessun alone a schermo intero: allargandosi mostrava i bordi di un rettangolo colorato
  let html = '';
  if (!light) {
    const n = 12;
    for (let i = 0; i < n; i++) {
      // scoppio a ventaglio dal punto in alto, mentre l'emoji è ingrandita
      const ang = ((i / (n - 1)) * 300 - 150 + rand(-10, 10)) * (Math.PI / 180);
      const dist = rand(55, 150);
      html += `<span class="soc-fx-p" style="left:${peak.x}px;top:${peak.y}px;--dx:${(Math.sin(ang) * dist).toFixed(0)}px;--dy:${(-Math.cos(ang) * dist).toFixed(0)}px;--rot:${rand(-70, 70).toFixed(0)}deg;--s:${rand(0.5, 1).toFixed(2)};--dur:${rand(550, 800).toFixed(0)}ms;--del:${(130 + rand(0, 90)).toFixed(0)}ms">${def.emoji}</span>`;
    }
  }
  wrap.innerHTML = html;
  const fly = document.createElement('span');
  fly.className = 'soc-fx-fly';
  fly.textContent = def.emoji;
  fly.style.fontSize = `${BASE}px`;
  wrap.appendChild(fly);
  host.appendChild(wrap);

  const T = (p, s, r = 0) => `translate(${p.x}px, ${p.y}px) translate(-50%, -50%) scale(${s}) rotate(${r}deg)`;
  let anim;
  if (reduced()) {
    anim = fly.animate(
      [
        { opacity: 0, transform: T(peak, 0.7) },
        { opacity: 1, transform: T(peak, 0.7), offset: 0.25 },
        { opacity: 1, transform: T(peak, 0.7), offset: 0.75 },
        { opacity: 0, transform: T(peak, 0.7) },
      ],
      { duration: 800, fill: 'forwards' }
    );
  } else {
    anim = fly.animate(
      [
        { opacity: 0, transform: T(start, sSize / BASE, 0), easing: 'cubic-bezier(0.2, 0.9, 0.3, 1.15)' },
        { opacity: 1, transform: T(peak, peakScale, -10), offset: 0.3, easing: 'ease-in-out' },
        { opacity: 1, transform: T(peak, peakScale * 0.97, 8), offset: 0.5, easing: 'ease-in-out' },
        { opacity: 1, transform: T(peak, peakScale, 0), offset: 0.58, easing: 'cubic-bezier(0.5, 0, 0.25, 1)' },
        { opacity: 1, transform: T(target, tSize / BASE, 0), offset: 0.97 },
        { opacity: 0, transform: T(target, tSize / BASE, 0) },
      ],
      { duration: 1050, fill: 'forwards' }
    );
  }
  anim.addEventListener('finish', () => {
    land();
    wrap.remove();
  });
  // la reazione compare nella barra appena prima della dissolvenza dell'emoji in volo
  setTimeout(land, reduced() ? 300 : 1000);
  // sicurezza: la reazione nella barra non resta mai nascosta e il livello non resta mai a schermo
  setTimeout(() => {
    land();
    wrap.remove();
  }, 1600);
  active += 1;
  setTimeout(() => (active = Math.max(0, active - 1)), 1200);
}

/** Pillola dell'avviso (reazione o commento ricevuti): scende dall'alto, si può toccare per aprire l'elemento */
function showPill({ lead, title, sub, onTap, rgb }) {
  pill?.remove();
  clearTimeout(pillTimer);
  const el = document.createElement('button');
  el.type = 'button';
  el.className = 'soc-pill';
  el.style.setProperty('--rgb', rgb || '47, 79, 146');
  el.innerHTML = `<span class="soc-pill-lead">${lead}</span><span class="soc-pill-text"><span class="soc-pill-title">${escapeHtml(title)}</span>${sub ? `<span class="soc-pill-sub">${escapeHtml(sub)}</span>` : ''}</span>`;
  const dismiss = () => {
    if (pill !== el) return;
    el.classList.add('is-out');
    setTimeout(() => {
      el.remove();
      if (pill === el) pill = null;
    }, 320);
  };
  el.addEventListener('click', () => {
    dismiss();
    onTap?.();
  });
  document.body.appendChild(el);
  pill = el;
  pillTimer = setTimeout(dismiss, 4200);
}

const VERBI = {
  like: 'ha messo mi piace',
  fuoco: 'ha reagito con il fuoco',
  bravo: 'ti fa i complimenti',
  chiave: 'ha reagito con la chiave inglese',
  cuore: 'ha messo un cuore',
  ride: 'ha riso',
  wow: 'è rimasto a bocca aperta',
};

/**
 * Reazione o commento ricevuti con l'app aperta: pioggia di emoji dall'alto (solo per le reazioni), alone sul bordo
 * superiore e pillola con chi è stato e a cosa.
 * @param {{ kind: 'reaction'|'comment', reaction?: string, actor_name?: string, target_label?: string, snippet?: string }} n
 */
export function playReceiveFx(n, { onTap } = {}) {
  const who = (n.actor_name || '').trim() || 'Un collega';
  if (n.kind === 'comment') {
    showPill({
      lead: '<span class="soc-pill-ico">💬</span>',
      title: `${who} ha commentato`,
      sub: n.snippet ? `“${n.snippet}”` : n.target_label || '',
      onTap,
    });
    return;
  }
  const def = reactionOf(n.reaction);
  if (!def) return;
  const host = getLayer();
  const light = reduced() || active > 2;
  const wrap = document.createElement('div');
  wrap.className = 'soc-fx soc-fx--recv';
  wrap.style.setProperty('--rgb', def.rgb);
  let html = '<span class="soc-fx-edge"></span>';
  if (!light) {
    const w = window.innerWidth;
    for (let i = 0; i < 11; i++) {
      html += `<span class="soc-fx-p soc-fx-p--fall" style="left:${rand(6, w - 30).toFixed(0)}px;top:-40px;--sway:${rand(-34, 34).toFixed(0)}px;--rot:${rand(-50, 50).toFixed(0)}deg;--s:${rand(0.55, 0.95).toFixed(2)};--dur:${rand(1200, 1900).toFixed(0)}ms;--del:${rand(0, 520).toFixed(0)}ms;--fall:${(window.innerHeight * rand(0.45, 0.8)).toFixed(0)}px">${def.emoji}</span>`;
    }
  }
  wrap.innerHTML = html;
  host.appendChild(wrap);
  track(wrap, 2700);
  showPill({
    lead: `<span class="soc-pill-ico soc-pill-ico--emoji" data-key="${def.key}">${def.emoji}</span>`,
    title: `${who} ${VERBI[def.key] || 'ha reagito'}`,
    sub: n.target_label || '',
    onTap,
    rgb: def.rgb,
  });
}
