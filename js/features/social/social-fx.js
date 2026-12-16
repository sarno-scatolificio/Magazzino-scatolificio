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
 * Invio di una reazione: l'emoji esplode a ventaglio dal pulsante, compare grande al centro e un alone
 * del colore della reazione attraversa lo schermo.
 */
export function playSendFx(key, anchor) {
  const def = reactionOf(key);
  if (!def) return;
  const host = getLayer();
  const { x, y } = originOf(anchor);
  const wrap = document.createElement('div');
  wrap.className = 'soc-fx soc-fx--send';
  wrap.style.setProperty('--rgb', def.rgb);
  const light = reduced() || active > 2;

  let html = `<span class="soc-fx-glow" style="--ox:${x}px;--oy:${y}px"></span><span class="soc-fx-big" data-key="${def.key}">${def.emoji}</span>`;
  if (!light) {
    const n = 13;
    for (let i = 0; i < n; i++) {
      // ventaglio verso l'alto: angoli da -75° a +75° rispetto alla verticale, con un po' di disordine
      const ang = ((i / (n - 1)) * 150 - 75 + rand(-9, 9)) * (Math.PI / 180);
      const dist = rand(150, 380);
      const dx = Math.sin(ang) * dist;
      const dy = -Math.cos(ang) * dist - rand(0, 60);
      html += `<span class="soc-fx-p" style="left:${x}px;top:${y}px;--dx:${dx.toFixed(0)}px;--dy:${dy.toFixed(0)}px;--rot:${rand(-70, 70).toFixed(0)}deg;--s:${rand(0.7, 1.45).toFixed(2)};--dur:${rand(900, 1500).toFixed(0)}ms;--del:${rand(0, 170).toFixed(0)}ms">${def.emoji}</span>`;
    }
  }
  wrap.innerHTML = html;
  host.appendChild(wrap);
  track(wrap, 1900);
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
      html += `<span class="soc-fx-p soc-fx-p--fall" style="left:${rand(6, w - 30).toFixed(0)}px;top:-40px;--sway:${rand(-34, 34).toFixed(0)}px;--rot:${rand(-50, 50).toFixed(0)}deg;--s:${rand(0.75, 1.3).toFixed(2)};--dur:${rand(1200, 1900).toFixed(0)}ms;--del:${rand(0, 520).toFixed(0)}ms;--fall:${(window.innerHeight * rand(0.45, 0.8)).toFixed(0)}px">${def.emoji}</span>`;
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
