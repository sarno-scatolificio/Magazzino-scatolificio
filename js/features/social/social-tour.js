// =============================================================
// social-tour.js — Tour guidato e interattivo: come si reagisce e si commenta
// =============================================================
// A chi non l'ha ancora completato, a ogni avvio dell'app dopo l'accesso compare un popup che presenta la novità:
// si può iniziare subito il tour oppure rimandarlo («Più tardi»: il popup tornerà al prossimo avvio). Nel tour si prova
// DAVVERO a reagire e a commentare su un movimento di esempio, con gli stessi componenti dell'app (barra delle reazioni,
// selettore, scheda dei commenti), ma su un elemento di prova (id «tour-…», dati in memoria: js/data/social-demo.js).
// Nulla va sul database e nessun collega riceve avvisi; reazione e commenti di prova vengono rimossi alla fine del
// tour (e il tour lo dice). Alla fine il tour ricorda che lo stesso vale negli Interventi.
// Si può rivedere in ogni momento da Impostazioni → «Rivedi il tour». Per far ripartire il popup a TUTTI dopo un
// aggiornamento basta cambiare la versione in KEY (v2 → v3).
//
// Fluidità: riflettore e fumetto si muovono con un'interpolazione a ogni fotogramma (seguono anche i bersagli che si
// spostano, come la scheda dei commenti che sale); i passi avanzano quando l'animazione dell'app è davvero finita
// (la reazione è «atterrata», la scheda è aperta, il commento è comparso), non dopo attese fisse.

import { authState } from '../../core/auth.js';
import { closeOverlay, modalCloseMs } from '../../shared/ui-utils.js';
import { clearDemo, demoHasMyComment, startDemo } from '../../data/social-demo.js';
import { createSocialBar } from './social-bar.js';
import { svgIcon } from './social-config.js';
import { isSheetOpenFor } from './social-sheet.js';
import { getSummary, putSummary } from './social-store.js';

const KEY = 'magazzino-social-tour-v2'; // + ':' + id utente. Cambiare la versione = il tour riparte per tutti.
const TARGET = { movimento: 'tour-movimento' };
const TITLE = { movimento: 'Prelievo · Cinghia 5M-1250 (esempio)' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reduced = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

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
let T = null; // stato del tour in corso

// ---------------------------------------------------------------
// Avvio e ripetizione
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
    if (!(await askToStart(uid))) return; // «Più tardi»: il popup tornerà al prossimo avvio
    await runTour(uid);
  } catch (err) {
    console.error('Tour non riuscito', err);
    cleanup(true);
  } finally {
    running = false;
  }
}

/** Popup che presenta la novità: risolve true (inizia il tour) o false (più tardi) */
function askToStart(uid) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.id = 'soc-tour-invite';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-label', 'Novità: reazioni e commenti');
    el.innerHTML = `
      <div class="tinv-card">
        <span class="tinv-chip">Novità</span>
        <span class="tinv-ico">${svgIcon('smilePlus', 30, 2)}</span>
        <h3 class="tinv-title">Reazioni e commenti</h3>
        <p class="tinv-text">Ora puoi reagire con un'emoji e commentare movimenti e interventi, e ricevere un avviso quando lo fanno i colleghi. Vuoi vedere come funziona?</p>
        <p class="tinv-note">Il tour dura circa un minuto e usa solo esempi: non invia nulla a nessuno. Puoi rivederlo quando vuoi da Impostazioni → Rivedi il tour.</p>
        <div class="tinv-actions">
          <button type="button" class="tour-next" data-go>Inizia il tour</button>
          <button type="button" class="tour-back" data-later>Più tardi</button>
        </div>
      </div>`;
    document.documentElement.classList.add('soc-tour-on'); // finché c'è il popup, l'invito alle notifiche aspetta
    document.body.appendChild(el);
    requestAnimationFrame(() => el.classList.add('is-on'));
    let guard = 0;
    const close = (go) => {
      clearInterval(guard);
      el.classList.remove('is-on');
      el.classList.add('is-off');
      setTimeout(() => {
        el.remove();
        if (!go) document.documentElement.classList.remove('soc-tour-on');
      }, 260);
      resolve(go);
    };
    el.addEventListener('click', (e) => {
      if (e.target.closest('[data-go]')) close(true);
      else if (e.target.closest('[data-later]')) close(false);
    });
    guard = setInterval(() => {
      if (authState.profile?.id !== uid) close(false); // uscito dall'account mentre il popup era aperto
    }, 1000);
  });
}

/** Impostazioni → «Rivedi il tour»: parte subito, anche se già completato */
async function replaySocialTour() {
  const uid = authState.profile?.id;
  if (!uid || running) return;
  running = true;
  try {
    await runTour(uid);
  } catch (err) {
    console.error('Tour non riuscito', err);
    cleanup(true);
  } finally {
    running = false;
  }
}
document.getElementById('settings-social-tour-btn')?.addEventListener('click', replaySocialTour);

/** Il tour parte sempre dai Movimenti: se si è in un'altra sezione (es. Impostazioni, da «Rivedi il tour») ci si sposta
 *  e si lascia il tempo di capire dove si è, prima che compaia il primo passo. */
async function goToMovimenti(uid) {
  const nav = document.querySelector('[data-nav-target="scanner"]');
  if (!nav) return;
  const already = nav.classList.contains('nav-active');
  if (!already) nav.click(); // stessa navigazione di un tocco sulla barra (con le sue animazioni)
  await sleep(already ? 450 : 1500);
  if (authState.profile?.id !== uid) throw new Error('uscito dall\'account');
}

async function runTour(uid) {
  await goToMovimenti(uid);
  build();
  const name = authState.profile?.full_name || authState.profile?.email || 'Tu';
  startDemo({ id: uid, name });
  document.documentElement.classList.add('soc-tour-on');
  const steps = [introStep(), ...sceneSteps('movimento'), bellStep(), outroStep()];
  T.total = steps.length;
  requestAnimationFrame(() => T?.root.classList.add('is-on'));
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
const sheetShown = () => !!document.querySelector('#social-sheet.modal-visible');
const reactionLanded = () => !document.querySelector('#soc-tour-stage .soc-btn--react.soc-await') && !document.querySelector('.soc-fx--send');

function introStep() {
  return {
    section: 'Introduzione',
    icon: 'smilePlus',
    title: 'Reazioni e commenti',
    text: 'Ora provi come si reagisce e come si commenta su un movimento di esempio: basta un minuto.',
    note: 'Importante: la reazione e il commento che inserisci nel tour sono solo di prova. Non vengono inviati a nessuno e vengono rimossi appena completi il tour.',
    cta: 'Iniziamo',
  };
}

function sceneSteps(type) {
  const id = TARGET[type];
  const mov = type === 'movimento';
  const section = mov ? 'Movimenti' : 'Interventi';
  const steps = [
    {
      section,
      icon: 'smilePlus',
      title: mov ? 'Reagire a un movimento' : 'Reagire a un intervento',
      text: mov
        ? 'Questo è un movimento di esempio. Tocca «Reagisci» e scegli una reazione.'
        : 'Negli interventi è uguale: la barra sta nella scheda dell\'intervento. Tocca «Reagisci» e scegli una reazione.',
      note: 'Prova vera, ma solo di esempio: non viene inviata a nessuno e sparisce a fine tour.',
      before: () => showStage(type),
      target: stageQ('.soc-btn--react'),
      until: () => !!getSummary(type, id).mine,
      landed: reactionLanded, // si prosegue quando l'emoji in volo è atterrata sulla barra
      beat: 110,
      maxWait: 850, // l'emoji è quasi arrivata: non si aspetta oltre
    },
  ];
  if (mov) {
    steps.push({
      section,
      icon: 'smilePlus',
      title: 'La tua reazione',
      text: 'Vedi la tua reazione e il totale. Tocca di nuovo la stessa per toglierla, oppure scegline un\'altra per cambiarla. Chi ha fatto il movimento e i colleghi ricevono un avviso.',
      target: stageQ('.soc-bar'),
    });
  }
  steps.push(
    {
      section,
      icon: 'message',
      title: mov ? 'Commentare' : 'Commentare un intervento',
      text: 'Ora i commenti: tocca il fumetto per aprire la conversazione.',
      target: stageQ('.soc-btn--comm'),
      until: () => sheetOpen(type),
      landed: sheetShown,
      beat: Math.round(modalCloseMs() * 0.8), // il tempo in cui la scheda sale
      maxWait: 900,
    },
    {
      section,
      icon: 'send',
      title: 'Scrivi un commento',
      text: 'Scrivi due parole, per esempio «Grazie!», e tocca l\'aeroplanino per inviare.',
      note: 'Anche questo è solo di prova: resta qui e non lo riceve nessuno.',
      target: () => document.querySelector('#social-sheet [data-composer]'),
      requires: () => sheetOpen(type),
      until: () => demoHasMyComment(id),
      landed: () => document.querySelectorAll('#social-sheet [data-body] .soc-c').length >= 2, // il commento è comparso nell'elenco
      beat: 480,
      maxWait: 1200,
    },
    {
      section,
      icon: 'checks',
      title: 'Commento inviato',
      text: mov
        ? 'Il commento compare nella conversazione, insieme a quelli dei colleghi. Puoi eliminare i tuoi con il cestino. In un vero commento, i colleghi ricevono l\'avviso.'
        : 'Ecco il commento nella conversazione. Con le reazioni e i commenti veri, i colleghi ricevono l\'avviso.',
      cta: 'Chiudi e continua',
      target: () => document.querySelector('#social-sheet [data-body]'),
      requires: () => sheetOpen(type),
      after: async () => {
        closeOverlay(document.getElementById('social-sheet'));
        await sleep(modalCloseMs() + 40); // la scheda scende, poi si prosegue
      },
    }
  );
  return steps;
}

function bellStep() {
  return {
    section: 'Avvisi',
    icon: 'bell',
    title: 'Dove arrivano gli avvisi',
    text: 'Quando un collega reagisce o commenta, sulla campanella compare il numero degli avvisi nuovi: toccandola li leggi e apri l\'elemento. Se hai attivato le notifiche, ti arriva anche un avviso sul telefono.',
    target: () => document.getElementById('social-bell-btn'),
    noStage: true,
  };
}

function outroStep() {
  return {
    section: 'Fine',
    icon: 'checks',
    title: 'Tour completato',
    text: 'Ho rimosso la reazione e i commenti di prova: erano solo un esempio e non sono mai stati inviati a nessuno. Puoi reagire e commentare allo stesso modo anche nella sezione Interventi, dalla scheda di ogni intervento.',
    cta: 'Fine',
    busyText: 'Rimozione in corso…',
    async before() {
      await sleep(420);
      clearDemo();
      for (const type of Object.keys(TARGET)) putSummary(type, TARGET[type], { r: {}, mine: null, c: 0 }); // le barre si svuotano
      await sleep(620);
      await leaveStage();
    },
  };
}

// ---------------------------------------------------------------
// Esecuzione di un passo
// ---------------------------------------------------------------
function runStep(step, index) {
  return new Promise((resolve) => {
    const cur = { step, index, done: false, armed: false, fired: false, t0: performance.now(), resolve };
    cur.finish = (res) => {
      if (cur.done) return;
      cur.done = true;
      resolve(res);
    };
    T.cur = cur;
    T.tipReady = false;
    renderTip(false, true);
    Promise.resolve(step.before?.()).then(() => {
      if (cur.done) return;
      T.tipReady = true;
      const btn = T.body.querySelector('[data-next]');
      if (btn) {
        btn.disabled = false;
        btn.textContent = step.cta || 'Avanti';
      }
    });
  });
}

const iconBox = (name) => `<span class="tour-ib">${svgIcon(name, 20, 2.1)}</span>`;

function bodyHtml(step, ready) {
  const action = step.until
    ? '<span class="tour-hint"><i class="tour-dot"></i>Tocca per provare: il tour prosegue da solo</span>'
    : `<button type="button" class="tour-next" data-next ${ready ? '' : 'disabled'}>${ready ? step.cta || 'Avanti' : step.busyText || '…'}</button>`;
  return `
    <div class="tour-trow">${iconBox(step.icon || 'smilePlus')}<h3 class="tour-title">${step.title}</h3></div>
    <p class="tour-text">${step.text}</p>
    ${step.note ? `<p class="tour-note">${svgIcon('bell', 14, 2.2)}<span>${step.note}</span></p>` : ''}
    <div class="tour-actions" data-actions>${action}</div>`;
}

/** Disegna il contenuto del fumetto; `animate` = il vecchio sfuma e il nuovo entra (cambio passo) */
function renderTip(ready, animate) {
  const cur = T.cur;
  if (!cur) return;
  const { step, index } = cur;
  T.sec.textContent = step.section || '';
  T.prog.style.width = `${Math.round(((index + 1) / Math.max(1, T.total)) * 100)}%`;
  const token = ++T.swap;
  if (!animate || !T.body.innerHTML.trim() || reduced()) {
    T.body.innerHTML = bodyHtml(step, ready);
    return;
  }
  T.body.classList.add('is-out');
  setTimeout(() => {
    if (!T || token !== T.swap) return;
    T.body.innerHTML = bodyHtml(step, T.cur === cur ? T.tipReady : ready); // lo stato «pronto» può cambiare durante la dissolvenza
    T.body.classList.remove('is-out');
    T.body.classList.add('is-in');
    setTimeout(() => T?.body.classList.remove('is-in'), 340);
  }, 120);
}

// ---------------------------------------------------------------
// Interfaccia
// ---------------------------------------------------------------
function build() {
  const root = document.createElement('div');
  root.id = 'soc-tour';
  root.innerHTML = `
    <div class="tour-block"></div>
    <div class="tour-spot is-empty"></div>
    <div class="tour-tip" role="dialog" aria-live="polite" aria-label="Tour guidato">
      <div class="tour-head"><span class="tour-sec"></span><span class="tour-progress"><i></i></span><button type="button" class="tour-exit" data-exit aria-label="Esci dal tour">${svgIcon('close', 15, 2.6)}</button></div>
      <div class="tour-body"></div>
    </div>`;
  const stage = document.createElement('div');
  stage.id = 'soc-tour-stage';
  document.body.append(stage, root);
  const q = (s) => root.querySelector(s);
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  T = {
    uid: authState.profile?.id,
    root,
    stage,
    block: q('.tour-block'),
    spot: q('.tour-spot'),
    tip: q('.tour-tip'),
    body: q('.tour-body'),
    sec: q('.tour-sec'),
    prog: q('.tour-progress i'),
    cur: null,
    total: 0,
    swap: 0,
    rect: { x: vw / 2, y: vh / 2, w: 0, h: 0 }, // il riflettore parte da un punto al centro e si apre
    goal: null,
    held: null,
    heldAt: 0,
    tipY: vh / 2,
    clip: '',
    paint: '',
    t: 0,
    raf: 0,
  };
  T.tip.style.transform = `translate3d(${(vw - Math.min(vw - 24, 380)) / 2}px, ${vh}px, 0)`; // il fumetto sale dal basso al primo passo
  T.tipY = vh;
  root.addEventListener('click', (e) => {
    const next = e.target.closest('[data-next]');
    if (next) {
      if (!next.disabled) T.cur?.finish('next');
    } else if (e.target.closest('[data-exit]')) {
      T.swap += 1;
      T.body.classList.remove('is-out');
      T.body.innerHTML = `
        <div class="tour-trow">${iconBox('close')}<h3 class="tour-title">Uscire dal tour?</h3></div>
        <p class="tour-text">Lo rivedrai al prossimo avvio dell'app: va completato almeno una volta. Quello che hai provato finora viene rimosso.</p>
        <div class="tour-actions tour-actions--two"><button type="button" class="tour-back" data-resume>Continua</button><button type="button" class="tour-next tour-next--out" data-quit>Esci</button></div>`;
      T.body.classList.add('is-in');
    } else if (e.target.closest('[data-resume]')) {
      renderTip(T.tipReady, true);
    } else if (e.target.closest('[data-quit]')) {
      T.cur?.finish('exit');
    }
  });
  T.raf = requestAnimationFrame(tick);
}

/** Scena d'esempio: se ce n'è già una esce da sinistra mentre la nuova entra da destra */
async function showStage(type) {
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
  const stage = T.stage;
  stage.classList.remove('is-gone');
  const old = stage.querySelector('.tour-card');
  if (old && !reduced()) {
    old.classList.add('is-leaving');
    await sleep(230);
    if (!T) return;
  }
  stage.replaceChildren(card);
}

async function leaveStage() {
  const old = T?.stage.querySelector('.tour-card');
  if (old && !reduced()) {
    old.classList.add('is-poof');
    await sleep(280);
  }
  T?.stage.classList.add('is-gone');
}

/** A ogni fotogramma: riflettore e fumetto inseguono il bersaglio con un'interpolazione (anche se si muove), e si controllano le condizioni del passo */
function tick(now) {
  if (!T) return;
  T.raf = requestAnimationFrame(tick);
  const dt = Math.min(0.05, T.t ? (now - T.t) / 1000 : 0.016);
  T.t = now;
  const cur = T.cur;
  const step = cur?.step;
  const vw = window.innerWidth;
  const vh = window.innerHeight;

  // Scena d'esempio: nascosta quando serve la scheda dei commenti (anche mentre scende) o nel passo della campanella
  const sheet = document.getElementById('social-sheet');
  const sheetOn = !!sheet && !sheet.classList.contains('hidden');
  T.stage.classList.toggle('is-hidden', !!step?.noStage || sheetOn);

  // --- Bersaglio ---
  if (cur) {
    let goal = null;
    const el = step.target?.();
    if (el?.isConnected) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) goal = { x: r.left - 7, y: r.top - 7, w: r.width + 14, h: r.height + 14 };
    }
    if (goal) {
      T.held = goal;
      T.heldAt = now;
    } else if (step.target && T.held && now - T.heldAt < 500) {
      goal = T.held; // il bersaglio non c'è per un istante (es. scheda che si apre): si resta dov'era
    }
    T.goal = goal;
  }
  const goal = T.goal;
  const g = goal || { x: vw / 2, y: vh / 2, w: 0, h: 0 };

  // --- Riflettore: interpolazione verso il bersaglio ---
  const k = reduced() ? 1 : 1 - Math.exp(-dt * 12);
  const R = T.rect;
  for (const key of ['x', 'y', 'w', 'h']) R[key] += (g[key] - R[key]) * k;
  const radius = Math.max(0, Math.min(18, R.w / 2, R.h / 2));
  const paint = `${R.x.toFixed(1)}|${R.y.toFixed(1)}|${R.w.toFixed(1)}|${R.h.toFixed(1)}`;
  if (paint !== T.paint) {
    T.paint = paint;
    T.spot.style.transform = `translate3d(${R.x.toFixed(2)}px, ${R.y.toFixed(2)}px, 0)`;
    T.spot.style.width = `${Math.max(0, R.w).toFixed(2)}px`;
    T.spot.style.height = `${Math.max(0, R.h).toFixed(2)}px`;
    T.spot.style.borderRadius = `${radius.toFixed(1)}px`;
  }
  T.spot.classList.toggle('is-empty', !goal || R.w < 6);
  T.spot.classList.toggle('is-tap', !!step?.until && !cur?.armed);

  // --- Tocchi: solo nel passo «prova tu» il bersaglio si tocca davvero (foro nello schermo trasparente che blocca il resto) ---
  let clip = '';
  if (goal && step?.until) {
    const x = Math.round(goal.x);
    const y = Math.round(goal.y);
    clip = `path(evenodd, 'M0 0H${vw}V${vh}H0Z M${x} ${y}H${x + Math.round(goal.w)}V${y + Math.round(goal.h)}H${x}Z')`;
  }
  if (clip !== T.clip) {
    T.clip = clip;
    T.block.style.clipPath = clip || 'none';
  }

  // --- Fumetto: dalla parte opposta al bersaglio, con lo stesso scorrimento morbido ---
  const tipH = T.tip.offsetHeight;
  const tipW = Math.min(vw - 24, 380);
  let wantY;
  if (!goal) wantY = Math.max(12, (vh - tipH) / 2);
  else if (goal.y + goal.h / 2 < vh / 2) wantY = Math.min(vh - tipH - 12, goal.y + goal.h + 14);
  else wantY = Math.max(12, goal.y - tipH - 14);
  T.tipY += (wantY - T.tipY) * (reduced() ? 1 : 1 - Math.exp(-dt * 11));
  T.tip.style.transform = `translate3d(${((vw - tipW) / 2).toFixed(1)}px, ${T.tipY.toFixed(1)}px, 0)`;
  T.tip.style.width = `${tipW}px`;

  // --- Condizioni del passo ---
  if (!cur || cur.done) return;
  if (authState.profile?.id !== T.uid) return cur.finish('exit'); // uscito dall'account: il tour si chiude senza completarsi
  if (step.requires && now - cur.t0 > 700 && !step.requires()) return cur.finish('back'); // es. scheda chiusa col tasto indietro
  if (step.until && !cur.armed && step.until()) {
    cur.armed = true;
    cur.armedAt = now;
    const actions = T.body.querySelector('[data-actions]');
    if (actions) actions.innerHTML = `<span class="tour-ok">${svgIcon('checks', 18, 2.6)}Perfetto</span>`; // conferma subito, mentre l'animazione dell'app finisce
  }
  if (cur.armed && !cur.fired) {
    const settled = !step.landed || step.landed() || now - cur.armedAt > (step.maxWait ?? 1200);
    if (settled) {
      cur.fired = true;
      setTimeout(() => cur.finish('next'), step.beat ?? 250);
    }
  }
}

function cleanup(immediate = false) {
  if (!T) return;
  const t = T;
  T = null;
  cancelAnimationFrame(t.raf);
  const sheet = document.getElementById('social-sheet');
  if (sheet?.dataset.modalOpen) closeOverlay(sheet);
  clearDemo();
  for (const type of Object.keys(TARGET)) putSummary(type, TARGET[type], { r: {}, mine: null, c: 0 });
  document.documentElement.classList.remove('soc-tour-on');
  t.root.classList.remove('is-on');
  t.root.classList.add('is-off');
  t.stage.classList.add('is-gone');
  const remove = () => {
    t.root.remove();
    t.stage.remove();
  };
  if (immediate || reduced()) remove();
  else setTimeout(remove, 320);
}
