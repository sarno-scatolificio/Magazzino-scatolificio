// =============================================================
// social-config.js — Reazioni, icone e piccoli helper del micro social
// =============================================================
// Le chiavi delle reazioni sono le stesse del database (check su social_reactions.reaction) e della edge function
// notify-social: aggiungerne una significa aggiornare tutti e tre i punti.

import { escapeHtml } from '../../shared/html-utils.js';

/** Le reazioni disponibili, nell'ordine in cui compaiono. `rgb` = tinta dell'animazione a schermo intero. */
export const REACTIONS = [
  { key: 'like', emoji: '👍', label: 'Mi piace', rgb: '47, 79, 146' },
  { key: 'fuoco', emoji: '🔥', label: 'Fuoco', rgb: '232, 89, 12' },
  { key: 'bravo', emoji: '👏', label: 'Bravo', rgb: '217, 164, 6' },
  { key: 'chiave', emoji: '🔧', label: 'Ottimo lavoro', rgb: '91, 101, 117' },
  { key: 'cuore', emoji: '❤️', label: 'Cuore', rgb: '214, 51, 108' },
  { key: 'ride', emoji: '😂', label: 'Mi fa ridere', rgb: '240, 140, 0' },
  { key: 'wow', emoji: '😮', label: 'Wow', rgb: '112, 72, 232' },
];
const BY_KEY = new Map(REACTIONS.map((r) => [r.key, r]));

export const reactionOf = (key) => BY_KEY.get(key) || null;
export const emojiOf = (key) => BY_KEY.get(key)?.emoji || '';
export const labelOf = (key) => BY_KEY.get(key)?.label || '';

/** Icone (stesso stile delle Lucide dell'app: tratto 2, angoli arrotondati). Il contenuto va dentro <svg viewBox="0 0 24 24"> */
const PATHS = {
  smilePlus:
    '<path d="M22 11v1a10 10 0 1 1-9-10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><line x1="9" x2="9.01" y1="9" y2="9"/><line x1="15" x2="15.01" y1="9" y2="9"/><path d="M16 5h6"/><path d="M19 2v6"/>',
  message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  checks: '<path d="M18 6 7 17l-5-5"/><path d="m22 10-7.5 7.5L13 16"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  boxIn: '<path d="M21 8 12 3 3 8v8l9 5 9-5Z"/><path d="M12 12v9"/><path d="m3 8 9 5 9-5"/><path d="M12 3v5"/>',
  boxOut: '<path d="M21 8 12 3 3 8v8l9 5 9-5Z"/><path d="m3 8 9 5 9-5"/><path d="M12 13v8"/>',
  clipboard: '<rect width="8" height="4" x="8" y="2" rx="1" ry="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
};
export function svgIcon(name, size = 18, stroke = 2) {
  return `<svg class="soc-ico" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${stroke}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${PATHS[name] || ''}</svg>`;
}

/** Iniziali per l'avatar (max 2 lettere) */
export function initialsOf(name) {
  const parts = String(name || '?')
    .replace(/@.*/, '')
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (!parts.length) return '?';
  const first = parts[0][0] || '?';
  const second = parts.length > 1 ? parts[parts.length - 1][0] : parts[0][1] || '';
  return (first + second).toUpperCase();
}

/** Colore stabile per persona (stessa persona = stesso colore), tinte scure leggibili con testo bianco */
const AVATAR_HUES = [214, 160, 28, 340, 262, 190, 8, 96];
export function avatarHtml(name, size = 'md') {
  const s = String(name || '?');
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  const hue = AVATAR_HUES[h % AVATAR_HUES.length];
  return `<span class="soc-avatar soc-avatar--${size}" style="--h:${hue}" aria-hidden="true">${escapeHtml(initialsOf(s))}</span>`;
}

/** «adesso», «5 min fa», «ieri 14:30», «12/11 09:05» */
export function timeAgo(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const diff = Date.now() - d.getTime();
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'adesso';
  if (min < 60) return `${min} min fa`;
  const hm = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  const today = new Date();
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return `${Math.floor(min / 60)} h fa`;
  if (d.toDateString() === yesterday.toDateString()) return `ieri ${hm}`;
  return `${d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit' })} ${hm}`;
}

export const typeLabel = (type) => (type === 'intervento' ? 'intervento' : 'movimento');
