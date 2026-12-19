// =============================================================
// social-tour.js — Tour guidato e interattivo: come si reagisce e si commenta
// =============================================================
// Parte da solo al primo avvio dell'app dopo l'accesso, per ogni utente, e si ripete finché non è completato
// (uscendo a metà si rivede al prossimo avvio). Due scene, Movimenti e Interventi: in ciascuna si prova DAVVERO
// a reagire e a commentare con gli stessi componenti dell'app (barra delle reazioni, selettore, scheda dei commenti),
// ma su elementi di prova (id «tour-…», dati in memoria: js/data/social-demo.js). Nulla va sul database e nessun
// collega riceve avvisi; reazioni e commenti di prova vengono rimossi alla fine del tour (e il tour lo dice).
// Il completamento si ricorda su questo dispositivo (localStorage, per utente).

import { authState } from '../../core/auth.js';
import { closeOverlay } from '../../shared/ui-utils.js';
import { clearDemo, demoHasMyComment, startDemo } from '../../data/social-demo.js';
import { createSocialBar } from './social-bar.js';
import { svgIcon } from './social-config.js';
import { isSheetOpenFor } from './social-sheet.js';
import { getSummary, putSummary } from './social-store.js';

const KEY = 'magazzino-social-tour-v1'; // + ':' + id utente
const TARGET = { movimento: 'tour-movimento', intervento: 'tour-intervento' };
const TITLE = { movimento: 'Prelievo · Cinghia 5M-1250 (esempio)', intervento: 'Intervento · Forno (esempio)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const isDone = (uid) => {
  try {
    return localStorage.getItem(`${KEY}:${uid}`) === '1';
  } catch (err) {
    return false;
  }
};
const markDone = (uid) => {
  try {
    localStorage.setItem(`${KEY}:${uid}`, '1');
  } catch (err) {
    /* senza storage il tour può ripresentarsi: pazienza */
  }
};

let running = false;
let T = null; // stato del tour in corso: { uid, root, parts…, cur, raf, poll }

// ---------------------------------------------------------------
// Avvio
// ---------------------------------------------------------------
/** Da chiamare dopo l'accesso. Non fa nulla se il tour è già stato completato da questo utente su questo dispositivo. */
export async function maybeStartSocialTour(profile) {
  const uid = profile?.id;
  if (!uid || running || isDone(uid)) return;
  running = true;
  try {
    // Aspetta che l'app sia visibile e libera da schede aperte (es. aperta da una notifica)
    for (let i = 0; ; i += 1) {
      await sleep(i === 0 ? 1400 : 2000);
      if (authState.profile?.id !== uid) return;
      if (document.visibilityState === 'visible' && !document.querySelector('.modal-overlay.modal-visible')) break;
      if (i >= 30) return; // si riproverà al prossimo avvio
    }
    await runTour(uid);
  } catch (err) {
    console.error('Tour non riuscito', err);
    cleanup();
  } finally {
    running = false;
  }
}

async function runTour(uid) {
  build();
  const name = authState.profile?.full_name || authState.profile?.email || 'Tu';
  startDemo({ id: uid, name });
  document.documentElement.classList.add('soc-tour-on');
  const steps = [introStep(), ...sceneSteps('movimento'), ...sceneSteps('intervento'), bellStep(), outroStep()];
  T.total = steps.length;
  let i = 0;
  while (i < steps.length) {
    const res = await runStep(steps[i], i);
    if (res === 'exit') return cleanup();
    await steps[i].after?.();
    i = Math.max(0, i + (res === 'back' ? -1 : 1));
  }
  markDone(uid);
  cleanup();
}

// ---------------------------------------------------------------
// Passi
// ---------------------------------------------------------------
const stageQ = (sel) => () => document.querySelector(`#soc-tour-stage ${sel}`);
const sheetOpen = (type) => isSheetOpenFor(type, TARGET[type]);

function introStep() {
  return {
    title: 'Reazioni e commenti',
    text: 'Ora provi come si reagisce e come si commenta, prima nei Movimenti e poi negli Interventi: bastano un paio di minuti.',
    note: 'Importante: la reazione e il commento che inserisci nel tour sono solo di prova. Non vengono inviati a nessuno e vengono rimossi appena completi il tour.',
    cta: 'Iniziamo',
  };
}

function sceneSteps(type) {
  const id = TARGET[type];
  const mov = type === 'movimento';
  const steps = [
    {
      title: mov ? 'Reagire a un movimento' : 'Reagire a un intervento',
      text: mov
        ? 'Questo è un movimento di esempio. Tocca «Reagisci» e scegli una reazione.'
        : 'Negli interventi è uguale: la barra sta nella scheda dell\'intervento. Tocca «Reagisci» e scegli una reazione.',
      note: 'Prova vera, ma solo di esempio: non viene inviata a nessuno e sparisce a fine tour.',
      before: () => showStage(type),
      target: stageQ('.soc-btn--react'),
      until: () => !!getSummary(type, id).mine,
      settle: 1300,
    },
  ];
  if (mov) {
    steps.push({
      title: 'La tua reazione',
      text: 'Vedi la tua reazione e il totale. Tocca di nuovo la stessa per toglierla, oppure scegline un\'altra per cambiarla. Chi ha fatto il movimento e i colleghi ricevono un avviso.',
      target: stageQ('.soc-bar'),
    });
  }
  steps.push(
    {
      title: mov ? 'Commentare' : 'Commentare un intervento',
      text: 'Ora i commenti: tocca il fumetto per aprire la conversazione.',
      target: stageQ('.soc-btn--comm'),
      until: () => sheetOpen(type),
      settle: 700,
    },
    {
      title: 'Scrivi un commento',
      text: 'Scrivi due parole, per esempio «Grazie!», e tocca l\'aeroplanino per inviare.',
      note: 'Anche questo è solo di prova: resta qui e non lo riceve nessuno.',
      target: () => document.querySelector('#social-sheet [data-composer]'),
      requires: () => sheetOpen(type),
      until: () => demoHasMyComment(id),
      settle: 900,
    },
    {
      title: 'Commento inviato',
      text: mov
        ? 'Il commento compare nella conversazione, insieme a quelli dei colleghi. Puoi eliminare i tuoi con il cestino. In un vero commento, i colleghi ricevono l\'avviso.'
        : 'Ecco il commento nella conversazione. Con le reazioni e i commenti veri, i colleghi ricevono l\'avviso.',
      cta: 'Chiudi e continua',
      target: () => document.querySelector('#social-sheet [data-body]'),
      requires: () => sheetOpen(type),
      after: async () => {
        closeOverlay(document.getElementById('social-sheet'));
        await sleep(450);
      },
    }
  );
  return steps;
}

function bellStep() {
  return {
    title: 'Dove arrivano gli avvisi',
    text: 'Quando un collega reagisce o commenta, sulla campanella compare il numero degli avvisi nuovi: toccandola li leggi e apri l\'elemento. Se hai attivato le notifiche, ti arriva anche un avviso sul telefono.',
    target: () => document.getElementById('social-bell-btn'),
    noStage: true,
  };
}

function outroStep() {
  return {
    title: 'Tour completato',
    text: 'Ho rimosso la reazione e i commenti di prova: erano solo un esempio e non sono mai stati inviati a nessuno. Da ora reagisci e commenti davvero da Movimenti e da Interventi.',
    cta: 'Fine',
    busyText: 'Rimuovo reazione e commenti di prova…',
    async before() {
      await sleep(600);
      clearDemo();
      for (const type of Object.keys(TARGET)) putSummary(type, TARGET[type], { r: {}, mine: null, c: 0 }); // le barre si svuotano
      await sleep(1100);
      T?.stage.classList.add('is-gone');
    },
  };
}

// ---------------------------------------------------------------
// Esecuzione di un passo
// ---------------------------------------------------------------
function runStep(step, index) {
  return new Promise((resolve) => {
    const cur = { step, index, done: false, armed: false, resolve };
    T.cur = cur;
    const finish = (res) => {
      if (cur.done) return;
      cur.done = true;
      clearInterval(cur.poll);
      resolve(res);
    };
    cur.finish = finish;
    paintTip(false);
    const busy = Promise.resolve(step.before?.()).then(() => {
      if (!cur.done) paintTip(true);
    });
    cur.busy = busy;
    cur.poll = setInterval(() => {
      if (authState.profile?.id !== T?.uid) return finish('exit'); // uscito dall'account: il tour si chiude senza completarsi
      if (step.requires && !step.requires()) return finish('back'); // es. scheda chiusa col tasto indietro: si torna al passo prima
      if (step.until && !cur.armed && step.until()) {
        cur.armed = true;
        setTimeout(() => finish('next'), step.settle ?? 500);
      }
    }, 120);
  });
}

function tipHtml(ready) {
  const { step, index } = T.cur;
  const action = step.until
    ? '<span class="tour-hint">Prova tu: il tour prosegue da solo</span>'
    : `<button type="button" class="tour-next" data-next ${ready ? '' : 'disabled'}>${ready ? step.cta || 'Avanti' : step.busyText || '…'}</button>`;
  return `
    <div class="tour-tip-top"><span class="tour-step">Passo ${index + 1} di ${T.total}</span><button type="button" class="tour-exit" data-exit>Esci</button></div>
    <h3 class="tour-title">${step.title}</h3>
    <p class="tour-text">${step.text}</p>
    ${step.note ? `<p class="tour-note">${step.note}</p>` : ''}
    <div class="tour-actions">${action}</div>`;
}

function paintTip(ready) {
  if (!T?.cur) return;
  T.tip.innerHTML = tipHtml(ready);
  T.tip.classList.remove('is-confirm');
}

// ---------------------------------------------------------------
// Interfaccia
// ---------------------------------------------------------------
function build() {
  const root = document.createElement('div');
  root.id = 'soc-tour';
  root.innerHTML = `
    <div class="tour-dim" data-d="t"></div><div class="tour-dim" data-d="b"></div><div class="tour-dim" data-d="l"></div><div class="tour-dim" data-d="r"></div>
    <div class="tour-ring" hidden></div>
    <div class="tour-shield" hidden></div>
    <div class="tour-tip" role="dialog" aria-live="polite" aria-label="Tour guidato"></div>`;
  const stage = document.createElement('div');
  stage.id = 'soc-tour-stage';
  document.body.append(stage, root);
  const q = (s) => root.querySelector(s);
  T = {
    uid: authState.profile?.id,
    root,
    stage,
    tip: q('.tour-tip'),
    ring: q('.tour-ring'),
    shield: q('.tour-shield'),
    dim: { t: q('[data-d="t"]'), b: q('[data-d="b"]'), l: q('[data-d="l"]'), r: q('[data-d="r"]') },
    cur: null,
    total: 0,
    last: '',
    raf: 0,
  };
  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-next]')) {
      if (!e.target.closest('[data-next]').disabled) T.cur?.finish('next');
    } else if (e.target.closest('[data-exit]')) {
      T.tip.classList.add('is-confirm');
      T.tip.innerHTML = `
        <h3 class="tour-title">Uscire dal tour?</h3>
        <p class="tour-text">Lo rivedrai al prossimo avvio dell'app: devi completarlo almeno una volta. Quello che hai provato finora viene rimosso.</p>
        <div class="tour-actions tour-actions--two"><button type="button" class="tour-back" data-resume>Continua</button><button type="button" class="tour-next tour-next--out" data-quit>Esci dal tour</button></div>`;
    } else if (e.target.closest('[data-resume]')) {
      paintTip(true);
    } else if (e.target.closest('[data-quit]')) {
      T.cur?.finish('exit');
    }
  });
  frame();
}

function showStage(type) {
  const id = TARGET[type];
  const mov = type === 'movimento';
  const card = document.createElement('div');
  card.className = 'tour-card';
  card.innerHTML = `
    <span class="tour-ex">Esempio</span>
    <div class="tour-row">
      <span class="tour-ico ${mov ? 'tour-ico--mov' : 'tour-ico--int'}">${svgIcon(mov ? 'boxOut' : 'clipboard', 22)}</span>
      <div class="tour-txt">
        ${
          mov
            ? '<p class="tour-t">Prelievo · Cinghia 5M-1250</p><p class="tour-s">Un collega · oggi, 08:12</p>'
            : '<p class="tour-t">Tensionare cinghie primo e secondo tratto</p><p class="tour-s"><span class="tour-chip">Linea 1</span> Forno · creato oggi, 10:06</p>'
        }
      </div>
      ${mov ? '<span class="tour-qty">−2</span>' : '<span class="tour-tag">Da effettuare</span>'}
    </div>
    <div data-bar></div>`;
  const bar = createSocialBar({ type, id, ctx: { title: TITLE[type], subtitle: 'Esempio del tour' } });
  bar.el.classList.add('soc-bar--card');
  card.querySelector('[data-bar]').replaceWith(bar.el);
  T.stage.replaceChildren(card);
}

/** A ogni fotogramma: riporta riflettore, schermo oscurato e fumetto sul bersaglio del passo (si sposta con le animazioni, la tastiera, ecc.) */
function frame() {
  if (!T) return;
  const cur = T.cur;
  const step = cur?.step;
  const sheetShown = !!document.querySelector('#social-sheet.modal-visible');
  T.stage.classList.toggle('is-hidden', !!step?.noStage || sheetShown);

  let rect = null;
  const el = step?.target?.();
  if (el?.isConnected) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0) rect = { x: r.left - 6, y: r.top - 6, w: r.width + 12, h: r.height + 12 };
  }
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const tipH = T.tip.offsetHeight;
  const tipW = Math.min(vw - 24, 380);
  let tipTop;
  if (!rect) tipTop = Math.max(12, (vh - tipH) / 2);
  else if (rect.y + rect.h / 2 < vh / 2) tipTop = Math.min(vh - tipH - 12, rect.y + rect.h + 14); // bersaglio in alto: fumetto sotto
  else tipTop = Math.max(12, rect.y - tipH - 14); // bersaglio in basso: fumetto sopra
  const sig = `${rect ? [rect.x, rect.y, rect.w, rect.h].map(Math.round).join(',') : 'x'}|${Math.round(tipTop)}|${vw}x${vh}|${!!step?.until}|${tipH}`;
  if (sig !== T.last) {
    T.last = sig;
    const set = (node, x, y, w, h) => Object.assign(node.style, { left: `${x}px`, top: `${y}px`, width: `${Math.max(0, w)}px`, height: `${Math.max(0, h)}px` });
    if (rect) {
      set(T.dim.t, 0, 0, vw, rect.y);
      set(T.dim.b, 0, rect.y + rect.h, vw, vh - rect.y - rect.h);
      set(T.dim.l, 0, rect.y, rect.x, rect.h);
      set(T.dim.r, rect.x + rect.w, rect.y, vw - rect.x - rect.w, rect.h);
      set(T.ring, rect.x, rect.y, rect.w, rect.h);
      set(T.shield, rect.x, rect.y, rect.w, rect.h);
    } else {
      set(T.dim.t, 0, 0, vw, vh);
      for (const k of ['b', 'l', 'r']) set(T.dim[k], 0, 0, 0, 0);
    }
    T.ring.hidden = !rect;
    T.shield.hidden = !rect || !!step?.until; // nei passi «prova tu» il bersaglio si tocca davvero
    Object.assign(T.tip.style, { left: `${(vw - tipW) / 2}px`, top: `${tipTop}px`, width: `${tipW}px` });
  }
  T.raf = requestAnimationFrame(frame);
}

function cleanup() {
  if (!T) return;
  cancelAnimationFrame(T.raf);
  clearInterval(T.cur?.poll);
  const sheet = document.getElementById('social-sheet');
  if (sheet?.dataset.modalOpen) closeOverlay(sheet);
  T.root.remove();
  T.stage.remove();
  document.documentElement.classList.remove('soc-tour-on');
  clearDemo();
  for (const type of Object.keys(TARGET)) putSummary(type, TARGET[type], { r: {}, mine: null, c: 0 });
  T = null;
}
