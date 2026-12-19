// =============================================================
// interventi-desktop.js — Interventi su desktop (≥1024px)
//   Da fare:    elenco + pannello di riepilogo a destra (schermata A)
//   Effettuati: calendario del mese + elenco del giorno scelto (schermata D)
//   Gli elenchi sono raggruppati come su smartphone: prima per linea (sezione che si chiude con un clic),
//   poi per macchina nell'ordine scelto dall'admin.
// Disegna solo: i dati, i filtri e i flussi (scheda/modale, giorno scelto) sono quelli di sempre.
// Tastiera: ↑ ↓ scorrono · Invio apre la scheda · ← → giorno prima/dopo (Effettuati)
// =============================================================

import { els, state } from './interventi-shared.js';
import { LINEE, dayKey, formatOperatore, keyToDate, lineaLabel, operatoriDi, ricambiDi, ricambiPrevistiDi, ricambiLabel, signedUrls, sortOperatori } from './interventi-data.js';
import { escapeHtml } from '../magazzino/products-shared.js';
import { openDetail } from './interventi-detail.js';
import { isUnseen, markSeen } from './interventi-unseen.js';
import feedback from '../../shared/feedback.js';
import { staggerIndex } from '../../shared/ui-utils.js';

const MQ = window.matchMedia('(min-width: 1024px)');
export const isDesktopInterventi = () => MQ.matches;
/** `cb` viene chiamata quando si attraversa la soglia desktop (finestra ridimensionata) */
export const bindDesktopChange = (cb) => MQ.addEventListener('change', cb);

let ctx = null;
let rows = []; // interventi nell'ordine in cui compaiono (serve alla tastiera ↑ ↓)
let groups = [];
const closed = new Set(); // linee chiuse con un clic (chiave «scheda|linea»); di default sono tutte aperte
let sel = null;
let calMonth = null;
let lastDay = '';
let wired = false;

const STATO = { da_effettuare: ['da', 'Da effettuare'], sospeso: ['co', 'Da completare'], effettuato: ['ok', 'Effettuato'] };
const tag = (r) => `<span class="id-tag id-tag--${STATO[r.stato]?.[0] || 'da'}">${STATO[r.stato]?.[1] || ''}</span>`;
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const lineaIdx = (v) => LINEE.findIndex((l) => l.value === v) + 1 || 99;

/** Come su smartphone: prima per linea, poi per macchina (ordine scelto dall'admin); dentro la macchina per data */
function groupRows(list) {
  const order = new Map(state.machineOrder.map((n, i) => [n.toLowerCase(), i]));
  const mIdx = (m) => (order.has(m.toLowerCase()) ? order.get(m.toLowerCase()) : 9999);
  const byTime = state.tab === 'done'
    ? (a, b) => new Date(a.esito_at) - new Date(b.esito_at)
    : (a, b) => new Date(b.created_at) - new Date(a.created_at);
  const byLinea = new Map();
  list.forEach((r) => {
    if (!byLinea.has(r.linea)) byLinea.set(r.linea, new Map());
    const ms = byLinea.get(r.linea);
    if (!ms.has(r.macchina)) ms.set(r.macchina, []);
    ms.get(r.macchina).push(r);
  });
  return [...byLinea.keys()].sort((a, b) => lineaIdx(a) - lineaIdx(b)).map((linea) => {
    const ms = byLinea.get(linea);
    const machines = [...ms.keys()]
      .sort((a, b) => mIdx(a) - mIdx(b) || a.localeCompare(b, 'it'))
      .map((name) => ({ name, items: ms.get(name).sort(byTime) }));
    return { linea, machines, count: machines.reduce((n, m) => n + m.items.length, 0) };
  });
}

function cardHtml(r, i) {
  const ops = operatoriDi(r);
  const names = sortOperatori(ops).map(formatOperatore).join(', ');
  const foot = r.stato === 'effettuato' ? `Fatto ${ctx.fmtDateTime(r.esito_at)}${names ? ` · ${names}` : r.esito_by_name ? ` · ${r.esito_by_name}` : ''}` : names ? `Assegnato a ${names}` : `Creato ${ctx.fmtDateTime(r.created_at)}${r.created_by_name ? ` · ${r.created_by_name}` : ''}`;
  const chips = `${r.rapido_id && r.stato !== 'effettuato' ? '<span class="id-tag id-tag--prog">Programmato</span>' : ''}${r.ricambi_mancanti ? '<span class="id-tag id-tag--warn">Ricambi da indicare</span>' : ''}${r.stato !== 'effettuato' && ricambiPrevistiDi(r).length ? `<span data-prev-chip="${escapeHtml(r.id)}" style="display:none" class="id-tag id-tag--miss"></span>` : ''}`;
  return `<div class="id-card id-card--g list-item-in${r.id === sel ? ' id-sel' : ''}" data-id="${escapeHtml(r.id)}"${r.id === sel ? ' aria-current="true"' : ''} style="--i:${staggerIndex(Math.min(i, 12))}">
    <div class="id-card-top"><span class="id-card-m"><span class="id-line">${escapeHtml(lineaLabel(r.linea))}</span><b>${escapeHtml(r.macchina)}</b></span><span class="id-chips">${chips}${tag(r)}</span></div>
    <p class="id-card-d">${escapeHtml(r.descrizione)}</p>
    <p class="id-card-f">${isUnseen(r) ? '<i class="id-new" title="Nuovo"></i>' : ''}${escapeHtml(foot)}</p></div>`;
}

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** Le linee (sezioni che si chiudono) con dentro le macchine e i loro interventi */
function groupsHtml() {
  let i = 0;
  return groups.map((g) => {
    const key = `${state.tab}|${g.linea}`;
    const isClosed = closed.has(key);
    const nNew = g.machines.reduce((n, m) => n + m.items.filter(isUnseen).length, 0);
    const machines = g.machines.map((m) => `<div class="id-mg"><p class="id-mg-head"><b>${escapeHtml(m.name)}</b><span>${m.items.length}</span></p>
        <div class="id-stack">${m.items.map((r) => cardHtml(r, i++)).join('')}</div></div>`).join('');
    return `<section class="id-lg id-lg--${escapeHtml(g.linea)}${isClosed ? ' id-lg--closed' : ''}" data-lg="${escapeHtml(key)}">
      <button type="button" class="id-lg-head" aria-expanded="${!isClosed}">
        <span class="id-lg-ico"><i data-lucide="${g.linea === 'REP' ? 'warehouse' : 'factory'}" class="w-5 h-5" stroke-width="2"></i></span>
        <span class="id-lg-txt"><b>${escapeHtml(lineaLabel(g.linea))}</b><span>${plural(g.count, 'intervento', 'interventi')} · ${plural(g.machines.length, 'macchina', 'macchine')}</span></span>
        ${nNew ? `<span class="id-lg-new">${nNew} ${nNew === 1 ? 'nuovo' : 'nuovi'}</span>` : ''}
        <i data-lucide="chevron-down" class="id-lg-chev w-5 h-5" stroke-width="2.25"></i>
      </button>
      <div class="id-lg-body"><div class="id-lg-inner">${machines}</div></div></section>`;
  }).join('');
}

function openHtml() {
  if (!rows.length) {
    const e = ctx.empty;
    return `<div class="id-empty"><b>${escapeHtml(e.title)}</b><span>${escapeHtml(e.sub)}</span></div>`;
  }
  return `<div class="id-wrap id-wrap--open"><div class="id-col"><div data-banner></div>${groupsHtml()}
    <p class="id-hint"><kbd>↑</kbd><kbd>↓</kbd> scorri &nbsp; <kbd>Invio</kbd> apri la scheda &nbsp; <kbd>N</kbd> nuovo intervento</p></div><aside class="id-panel" id="id-panel" aria-live="polite"></aside></div>`;
}

function calHtml() {
  const y = calMonth.getFullYear();
  const m = calMonth.getMonth();
  const offset = (new Date(y, m, 1).getDay() + 6) % 7;
  const today = dayKey(new Date());
  let cells = '<i></i>'.repeat(offset);
  for (let d = 1; d <= new Date(y, m + 1, 0).getDate(); d += 1) {
    const key = dayKey(new Date(y, m, d));
    const has = state.doneDays.has(key);
    cells += `<button type="button" class="id-day${key === state.doneDay ? ' id-day--sel' : ''}${key === today ? ' id-day--today' : ''}${has ? ' id-day--has' : ''}" data-day="${key}"${has ? '' : ' disabled'} aria-label="${d}"><span>${d}</span></button>`;
  }
  const title = cap(calMonth.toLocaleDateString('it-IT', { month: 'long', year: 'numeric' }));
  return `<div class="id-cal"><div class="id-cal-head"><b>${title}</b><span><button type="button" data-cal="-1" aria-label="Mese precedente">‹</button><button type="button" data-cal="1" aria-label="Mese successivo">›</button></span></div>
    <div class="id-cal-wd"><span>L</span><span>M</span><span>M</span><span>G</span><span>V</span><span>S</span><span>D</span></div><div class="id-cal-grid">${cells}</div>
    <p class="id-cal-note">Il pallino blu indica i giorni con interventi effettuati.</p></div>`;
}

function doneHtml() {
  const head = state.doneDay ? `${ctx.dayLabel(state.doneDay)} · ${rows.length} ${rows.length === 1 ? 'effettuato' : 'effettuati'}` : 'Scegli un giorno';
  const list = rows.length ? groupsHtml() : `<div class="id-empty"><b>${escapeHtml(ctx.empty.title)}</b><span>${escapeHtml(ctx.empty.sub)}</span></div>`;
  return `<div class="id-wrap id-wrap--done">${calHtml()}<div class="id-col"><div data-banner></div><p class="id-kicker">${escapeHtml(head)}</p>${list}
    <p class="id-hint"><kbd>←</kbd><kbd>→</kbd> giorno prima / dopo &nbsp; <kbd>↑</kbd><kbd>↓</kbd> scorri &nbsp; <kbd>Invio</kbd> apri la scheda</p></div></div>`;
}

function paintPanel() {
  const panel = document.getElementById('id-panel');
  const r = rows.find((x) => x.id === sel);
  if (!panel) return;
  if (!r) {
    panel.innerHTML = '';
    return;
  }
  const names = sortOperatori(operatoriDi(r)).map(formatOperatore).join(', ');
  const row = (k, v) => (v ? `<p class="id-prow"><span>${k}</span>${escapeHtml(v)}</p>` : '');
  panel.classList.remove('id-panel-in');
  void panel.offsetWidth; // rilancia la piccola animazione d'ingresso
  panel.classList.add('id-panel-in');
  panel.innerHTML = `<p class="id-kicker">Riepilogo</p><h3 class="id-ptitle">${escapeHtml(r.macchina)} <span class="id-line">${escapeHtml(lineaLabel(r.linea))}</span></h3>
    <p class="id-pdesc">${escapeHtml(r.descrizione)}</p><div class="id-chips">${tag(r)}${r.rapido_id ? '<span class="id-tag id-tag--prog">Programmato</span>' : ''}</div>
    <div class="id-prows">${row('Operatori', names)}${row('Dettagli', r.dettagli)}${row(r.stato === 'sospeso' ? 'Da completare' : 'Note', r.note_esito)}${row('Ricambi', ricambiDi(r).map(ricambiLabel).join(', '))}${r.stato !== 'effettuato' ? row('Ricambi previsti', ricambiPrevistiDi(r).map((p) => `${p.codice} ×${p.quantita}`).join(', ')) : ''}${row('Creato', `${ctx.fmtDateTime(r.created_at)}${r.created_by_name ? ` · ${r.created_by_name}` : ''}`)}</div>
    <img class="id-photo hidden" alt="" data-photo><button type="button" class="id-open" data-act="open">Apri scheda <kbd>Invio</kbd></button>`;
  const path = r.foto_promemoria_path || r.foto_esito_path;
  if (path) {
    signedUrls([path]).then((u) => {
      const img = panel.querySelector('[data-photo]');
      if (img && u[path] && sel === r.id) {
        img.src = u[path];
        img.classList.remove('hidden');
      }
    }).catch(() => {});
  }
}

export function renderInterventiDesktop(c) {
  ctx = c;
  const done = state.tab === 'done';
  groups = groupRows(c.rows);
  rows = groups.flatMap((g) => g.machines.flatMap((m) => m.items));
  if (!rows.some((r) => r.id === sel)) sel = rows[0]?.id ?? null;
  if (done && state.doneDay && (state.doneDay !== lastDay || !calMonth)) {
    const d = keyToDate(state.doneDay);
    calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
    lastDay = state.doneDay;
  }
  if (done && !calMonth) calMonth = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  els.list.innerHTML = done ? doneHtml() : openHtml();
  if (c.banner) els.list.querySelector('[data-banner]')?.appendChild(c.banner);
  if (!done) paintPanel();
  wire();
}

const selectedRow = () => rows.find((r) => r.id === sel) || null;

function select(id, { scroll = false } = {}) {
  if (id === sel) return;
  sel = id;
  els.list.querySelectorAll('.id-card').forEach((el) => {
    const on = el.dataset.id === String(id);
    el.classList.toggle('id-sel', on);
    if (on) el.setAttribute('aria-current', 'true'); else el.removeAttribute('aria-current');
  });
  const r = selectedRow();
  if (r && isUnseen(r)) {
    markSeen(r); // presa visione: il pallino «nuovo» sparisce
    els.list.querySelector(`.id-card[data-id="${CSS.escape(String(id))}"] .id-new`)?.remove();
  }
  if (scroll) els.list.querySelector('.id-sel')?.scrollIntoView({ block: 'nearest' });
  if (state.tab === 'open') paintPanel();
}

function openSelected() {
  const r = selectedRow();
  if (!r) return;
  feedback.tap();
  openDetail(r);
}

function wire() {
  if (wired) return;
  wired = true;
  els.list.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="open"]')) return openSelected();
    const cal = e.target.closest('[data-cal]');
    if (cal) {
      feedback.tap();
      calMonth = new Date(calMonth.getFullYear(), calMonth.getMonth() + Number(cal.dataset.cal), 1);
      els.list.querySelector('.id-cal').outerHTML = calHtml();
      return;
    }
    const day = e.target.closest('[data-day]');
    if (day && !day.disabled) return ctx.selectDay(day.dataset.day);
    const head = e.target.closest('.id-lg-head');
    if (head) {
      // Linea: si chiude / si riapre (come il gruppo su smartphone); lo stato resta anche cambiando scheda o filtri
      feedback.tap();
      const sec = head.closest('.id-lg');
      const nowClosed = sec.classList.toggle('id-lg--closed');
      head.setAttribute('aria-expanded', String(!nowClosed));
      if (nowClosed) closed.add(sec.dataset.lg); else closed.delete(sec.dataset.lg);
      return;
    }
    const card = e.target.closest('.id-card');
    if (!card) return;
    select(card.dataset.id);
    if (state.tab === 'done') openSelected(); // negli Effettuati un clic apre subito la scheda
  });
  els.list.addEventListener('dblclick', (e) => e.target.closest('.id-card') && state.tab === 'open' && openSelected());
  document.addEventListener('keydown', (e) => {
    if (!e.key) return; // l'autocompilazione del browser invia keydown senza tasto
    if (!MQ.matches || !ctx || els.list.offsetParent === null || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('.modal-overlay.modal-visible')) return;
    const t = document.activeElement;
    if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
    // Frecce: solo tra gli interventi delle linee aperte
    const vis = rows.filter((r) => {
      const el = els.list.querySelector(`.id-card[data-id="${CSS.escape(String(r.id))}"]`);
      return el && !el.closest('.id-lg--closed');
    });
    const i = vis.findIndex((r) => r.id === sel);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      const next = vis[i + (e.key === 'ArrowDown' ? 1 : -1)];
      e.preventDefault();
      if (next) select(next.id, { scroll: true });
    } else if (e.key === 'Enter' && !t?.closest('button, a')) {
      e.preventDefault();
      openSelected();
    } else if (state.tab === 'done' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      ctx.stepDay(e.key === 'ArrowRight' ? 1 : -1);
    }
  });
}
