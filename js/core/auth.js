// =============================================================
// auth.js — Login, logout, sessione e ruolo utente corrente
// =============================================================

import { supabase, signIn, signOut, getSession, getMyProfile, logActivity } from '../data/supabase.js';
import { lastPasskeyHint, loginWithPasskey, passkeyPlatformReady, warmPasskey } from './passkey.js';
import { pausePush } from './push.js';
import { toastWarning } from '../shared/toast.js';
import { isNetworkError } from './offline-queue.js';

/** Stato applicativo dell'utente corrente, popolato dopo il login */
export const authState = {
  session: null,
  profile: null, // { id, full_name, role, email }
};

const CACHED_PROFILE_KEY = 'magazzino-cached-profile';

// --- TENTATIVI DI CONNESSIONE ------------------------------------------
// Se al momento dell'accesso manca la linea (anche solo per un istante),
// l'app non si arrende al primo errore né passa subito in modalità
// offline: riprova fino a 5 volte, con pause crescenti, e ripartendo
// subito se la rete torna prima della fine della pausa.
const MAX_CONNECT_ATTEMPTS = 5;
const RETRY_DELAYS_MS = [1000, 2000, 3000, 4000]; // pausa dopo il 1°, 2°, 3°, 4° tentativo fallito

/** Tutti i tentativi sono falliti per mancanza di connessione (non per credenziali/permessi) */
class ConnectionError extends Error {
  constructor(cause) {
    super('Connessione assente');
    this.name = 'ConnectionError';
    this.cause = cause;
  }
}

/** Blocco interno della sessione rimasto occupato da una pagina chiusa di colpo (es. app scartata dal telefono mentre si apre la fotocamera) */
function isLockError(err) {
  return /lock/i.test(`${err?.name || ''} ${err?.message || ''}`);
}

/** Sessione salvata in locale da Supabase, letta direttamente: non passa dal blocco di cui sopra, quindi è disponibile subito */
function readStoredSession() {
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && /^sb-.+-auth-token$/.test(key)) {
        const s = JSON.parse(localStorage.getItem(key));
        if (s?.access_token && s?.user?.id) return s;
      }
    }
  } catch (err) {
    /* storage non disponibile: si procede senza */
  }
  return null;
}

/** Errore dovuto a rete assente o servizio momentaneamente irraggiungibile: vale la pena riprovare */
function isRetryableConnectionError(err) {
  if (isNetworkError(err) || isLockError(err)) return true;
  return err?.name === 'AuthRetryableFetchError' || err?.status === 0 || err?.status >= 500;
}

/** Attende ms millisecondi, ma si sblocca subito se il dispositivo torna online */
function waitOrOnline(ms) {
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      window.removeEventListener('online', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    window.addEventListener('online', finish, { once: true });
  });
}

/**
 * Esegue task() fino a MAX_CONNECT_ATTEMPTS volte finché fallisce per motivi
 * di connessione. Altri errori (es. password errata) vengono rilanciati subito.
 * Dopo l'ultimo tentativo fallito lancia ConnectionError.
 * @param {() => Promise<any>} task
 * @param {(attempt: number, max: number) => void} [onAttempt] chiamata prima di ogni tentativo
 */
async function withConnectionRetries(task, onAttempt) {
  let lastErr;
  for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS; attempt += 1) {
    onAttempt?.(attempt, MAX_CONNECT_ATTEMPTS);
    try {
      return await task();
    } catch (err) {
      if (!isRetryableConnectionError(err)) throw err;
      lastErr = err;
      if (attempt < MAX_CONNECT_ATTEMPTS) await waitOrOnline(RETRY_DELAYS_MS[attempt - 1]);
    }
  }
  throw new ConnectionError(lastErr);
}

// --- LOGOUT AUTOMATICO PER INATTIVITÀ --------------------------------
// Su dispositivi condivisi (tablet/PC in reparto) una sessione rimasta
// aperta resta autenticata a tempo indeterminato. Dopo il periodo di
// inattività sotto, l'utente viene disconnesso automaticamente; un
// avviso compare 60s prima per dargli il tempo di reagire con un tocco.
const IDLE_TIMEOUT_MS = 60 * 60 * 1000; // 60 minuti senza interazione
const IDLE_WARNING_MS = 60 * 1000; // avviso 60s prima della disconnessione
const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'touchstart', 'wheel'];
const LAST_ACTIVITY_KEY = 'magazzino_last_activity_at';

// Ricorda che l'ultima disconnessione è avvenuta per inattività: solo in quel caso l'impronta compare da sola
// (dopo un logout voluto, o senza una disconnessione per inattività, c'è solo il pulsante). Si azzera a ogni accesso.
const IDLE_LOGOUT_KEY = 'magazzino_logged_out_by_idle';
const markIdleLogout = () => {
  try {
    localStorage.setItem(IDLE_LOGOUT_KEY, '1');
  } catch (err) {
    /* senza storage l'impronta si apre comunque in questa sessione */
  }
};
const clearIdleLogout = () => {
  try {
    localStorage.removeItem(IDLE_LOGOUT_KEY);
  } catch (err) {
    /* nulla da fare */
  }
};
const wasIdleLogout = () => {
  try {
    return localStorage.getItem(IDLE_LOGOUT_KEY) === '1';
  } catch (err) {
    return false;
  }
};

let idleTimer = null;
let idleWarningTimer = null;
let activityListenersAttached = false;

/** Ultimo istante di attività, in localStorage: a differenza di un contatore in
 *  memoria, sopravvive allo schermo bloccato o all'app messa in background, che
 *  mettono in pausa i normali setTimeout — è per questo che il logout automatico
 *  prima non scattava mai su un dispositivo condiviso lasciato acceso: ogni
 *  riaccensione dello schermo faceva ripartire il conto da zero invece di
 *  controllare quanto tempo REALE fosse davvero trascorso. */
function recordActivityNow() {
  try {
    localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));
  } catch (err) {
    /* storage pieno o non disponibile: il timer resta comunque valido finché la pagina non viene messa in pausa */
  }
}

function msSinceLastActivity() {
  try {
    const raw = localStorage.getItem(LAST_ACTIVITY_KEY);
    if (!raw) return 0;
    const last = Number(raw);
    return Number.isFinite(last) ? Date.now() - last : 0;
  } catch (err) {
    return 0;
  }
}

/** Il tempo reale trascorso dall'ultima attività ha già superato il limite di inattività */
function isIdleExpired() {
  return msSinceLastActivity() >= IDLE_TIMEOUT_MS;
}

/**
 * Avvia (o riavvia) il conto alla rovescia di inattività, calcolandolo sul tempo
 * REALE trascorso dall'ultima attività registrata: se il dispositivo è stato
 * bloccato/in background più a lungo del timeout, disconnette subito invece di
 * ripartire da capo. Va richiamato ad ogni interazione dell'utente mentre è
 * autenticato, e al ritorno in primo piano.
 * @param {() => void} onTimeout callback da eseguire allo scadere del tempo
 */
function resetIdleTimer(onTimeout) {
  const elapsed = msSinceLastActivity();
  recordActivityNow();
  clearTimeout(idleTimer);
  clearTimeout(idleWarningTimer);
  if (elapsed >= IDLE_TIMEOUT_MS) {
    onTimeout();
    return;
  }
  const remaining = IDLE_TIMEOUT_MS - elapsed;
  if (remaining > IDLE_WARNING_MS) {
    idleWarningTimer = setTimeout(() => {
      toastWarning('Disconnessione automatica tra 60s per inattività — tocca lo schermo per restare collegato.', 6000);
    }, remaining - IDLE_WARNING_MS);
  }
  idleTimer = setTimeout(onTimeout, remaining);
}

function stopIdleTimer() {
  clearTimeout(idleTimer);
  clearTimeout(idleWarningTimer);
  idleTimer = null;
  idleWarningTimer = null;
  try {
    localStorage.removeItem(LAST_ACTIVITY_KEY);
  } catch (err) {
    /* non blocca il logout se lo storage non è disponibile */
  }
}

/**
 * Collega gli ascoltatori di attività globali una sola volta per tutta la
 * vita della pagina. Il callback riceve sempre l'ultimo onTimeout valido
 * tramite il riferimento mutabile passato da initAuth, cosí funziona
 * identicamente su login/logout ripetuti nella stessa sessione di pagina.
 */
function attachActivityListeners(getIsAuthed, onTimeout) {
  if (activityListenersAttached) return;
  activityListenersAttached = true;
  for (const evt of ACTIVITY_EVENTS) {
    document.addEventListener(
      evt,
      () => {
        if (getIsAuthed()) resetIdleTimer(onTimeout);
      },
      { passive: true }
    );
  }
  // Se l'app torna in primo piano dopo essere stata in background a
  // lungo (schermo bloccato, altra app), è essa stessa "un'interazione":
  // riparte il conteggio invece di scattare subito al resume.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getIsAuthed()) resetIdleTimer(onTimeout);
  });
}

function cacheProfile(profile) {
  try {
    localStorage.setItem(CACHED_PROFILE_KEY, JSON.stringify(profile));
  } catch (err) {
    /* storage pieno o non disponibile: non blocca il login, si ignora */
  }
}

/** Profilo dell'ultimo login riuscito, salvato in locale per poterlo usare
 *  come fallback quando c'è una sessione valida ma la rete non permette
 *  di riverificarla (vedi sotto). Ritorna null se non corrisponde alla
 *  sessione attuale o non è mai stato salvato. */
function getCachedProfile(session) {
  try {
    const raw = localStorage.getItem(CACHED_PROFILE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw);
    return cached?.id === session?.user?.id ? cached : null;
  } catch (err) {
    return null;
  }
}

export function isAdmin() {
  return authState.profile?.role === 'admin';
}

// --- REGISTRO ATTIVITÀ ----------------------------------------------
// Il registro (accessi e azioni di tutti gli utenti) lo può leggere solo questo account. Qui il controllo serve
// solo a mostrare o nascondere la voce nelle Impostazioni: a bloccare davvero la lettura è il database (RLS).
const ACTIVITY_LOG_VIEWER_EMAIL = 'nunziodoria96@gmail.com';
const OPEN_LOGGED_KEY = 'magazzino-open-logged';

export function canViewActivityLog() {
  return authState.profile?.email?.trim().toLowerCase() === ACTIVITY_LOG_VIEWER_EMAIL;
}

/** Dispositivo e browser in forma breve, es. "iPhone · Safari · app installata" */
function describeDevice() {
  const ua = navigator.userAgent || '';
  let device = 'Computer';
  if (/iPhone/i.test(ua)) device = 'iPhone';
  else if (/iPad/i.test(ua)) device = 'iPad';
  else if (/Android/i.test(ua)) device = /Mobile/i.test(ua) ? 'Telefono Android' : 'Tablet Android';
  else if (/Windows/i.test(ua)) device = 'PC Windows';
  else if (/Macintosh|Mac OS X/i.test(ua)) device = 'Mac';
  else if (/Linux|CrOS/i.test(ua)) device = 'Linux';
  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Firefox|FxiOS/i.test(ua)) browser = 'Firefox';
  else if (/Chrome|CriOS/i.test(ua)) browser = 'Chrome';
  else if (/Safari/i.test(ua)) browser = 'Safari';
  const installed = window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
  return [device, browser, installed ? 'app installata' : ''].filter(Boolean).join(' · ');
}

function setOpenLogged(on) {
  try {
    if (on) sessionStorage.setItem(OPEN_LOGGED_KEY, '1');
    else sessionStorage.removeItem(OPEN_LOGGED_KEY);
  } catch (err) {
    /* storage non disponibile: al peggio la riapertura viene registrata più volte */
  }
}

/** Riapertura dell'app con la sessione già attiva: una sola voce per scheda/sessione del browser, non a ogni ricarica */
function logReopenOnce() {
  try {
    if (sessionStorage.getItem(OPEN_LOGGED_KEY)) return;
  } catch (err) {
    /* si procede */
  }
  setOpenLogged(true);
  logActivity('accesso', 'App riaperta (già collegato)', describeDevice());
}

/** Registra l'uscita (e stacca le notifiche) prima di chiudere la sessione (dopo non si potrebbe più), senza far aspettare più di 1,5 s */
async function logExit(text) {
  setOpenLogged(false);
  // anche le notifiche si staccano da chi esce (pausePush): le riceverà chi entra dopo, se le ha attive
  await Promise.race([Promise.all([logActivity('uscita', text), pausePush()]), new Promise((resolve) => setTimeout(resolve, 1500))]);
}

/**
 * Inizializza il modulo auth: collega il form di login, controlla se
 * esiste già una sessione valida e resta in ascolto dei cambi di stato.
 * @param {(profile: object) => void} onAuthed callback chiamata quando l'utente è autenticato+profilato
 * @param {() => void} onSignedOut callback chiamata quando l'utente esce/non è autenticato
 */
export function initAuth(onAuthed, onSignedOut) {
  const form = document.getElementById('login-form');
  const emailInput = document.getElementById('login-email');
  const passInput = document.getElementById('login-password');
  const submitBtn = document.getElementById('login-submit');
  const errorBox = document.getElementById('login-error');
  const statusBox = document.getElementById('login-status');
  const submitLabel = submitBtn.querySelector('.btn-label');
  const passkeyBtn = document.getElementById('login-passkey-btn');
  const passkeyWho = document.getElementById('login-passkey-who');
  let passkeyBusy = false;
  let exitInFlight = Promise.resolve(); // uscita per inattività in corso in sottofondo (registrazione + signOut)

  // Riapertura dell'app con una sessione già salvata (anche dopo che il telefono l'ha chiusa mentre era aperta la
  // fotocamera): il login non deve nemmeno comparire mentre si verifica la sessione. Se serve, onSignedOut lo mostra.
  // Se però sono già trascorsi i 60 minuti di inattività, la sessione è scaduta: il login resta visibile
  // e la sessione viene chiusa in sottofondo, senza mai far comparire l'app.
  const startedExpired = !!readStoredSession() && isIdleExpired();
  if (readStoredSession() && !startedExpired) document.getElementById('auth-view')?.classList.add('hidden');

  const showStatus = (text) => {
    if (!statusBox) return;
    statusBox.textContent = text || '';
    statusBox.classList.toggle('hidden', !text);
  };
  const setFormBusy = (busy) => {
    // Il grigiore uniforme arriva dalla regola globale su :disabled (css/style.css); qui resta
    // solo cursor-not-allowed perché il pulsante Accedi, essendo w-full, va oltre le regole
    // pensate per i pulsanti normali.
    submitBtn.disabled = busy;
    submitBtn.classList.toggle('cursor-not-allowed', busy);
  };
  const showLoginError = (text) => {
    errorBox.textContent = text;
    errorBox.classList.remove('hidden');
  };

  const handleIdleTimeout = async () => {
    // Prima si mostra subito il login (nessun istante in cui l'app sembra ancora aperta),
    // poi si registra l'uscita e si chiude la sessione in sottofondo.
    stopIdleTimer();
    markIdleLogout();
    onSignedOut();
    toastWarning('Sessione terminata automaticamente per inattività.');
    // L'uscita si chiude in sottofondo e l'impronta compare subito (la nuova sessione aspetta la fine dell'uscita)
    exitInFlight = (async () => {
      try {
        await logExit('Disconnesso automaticamente per inattività');
        await signOut();
      } catch (err) {
        console.error(err);
      }
      authState.session = null;
      authState.profile = null;
    })();
    autoPasskey();
    await exitInFlight;
  };
  attachActivityListeners(() => !!authState.session, handleIdleTimeout);

  // Parte comune a ogni accesso riuscito (password o impronta)
  const finishLogin = (session, profile, logText) => {
    authState.session = session;
    authState.profile = profile;
    cacheProfile(profile);
    resetIdleTimer(handleIdleTimeout);
    showStatus('');
    onAuthed(profile);
    setOpenLogged(true);
    clearIdleLogout();
    logActivity('accesso', logText, describeDevice());
  };

  // Accesso con impronta: il pulsante compare solo se su questo telefono è stata attivata (Impostazioni → Preferenze)
  const refreshPasskeyBtn = async () => {
    if (!passkeyBtn) return false;
    const hint = lastPasskeyHint();
    const ready = !!hint && (await passkeyPlatformReady());
    passkeyBtn.classList.toggle('hidden', !ready);
    passkeyWho?.classList.toggle('hidden', !ready);
    if (ready && passkeyWho) passkeyWho.textContent = hint.name || hint.email || '';
    return ready;
  };
  const passkeyLogin = async () => {
    if (passkeyBusy || !(await refreshPasskeyBtn())) return;
    passkeyBusy = true;
    errorBox.classList.add('hidden');
    showStatus('');
    setFormBusy(true);
    passkeyBtn.disabled = true;
    try {
      try {
        // schermata dell'impronta + verifica sul server + sessione aperta (che attende la fine dell'uscita in sottofondo: il signOut non deve chiudere la nuova sessione)
        await loginWithPasskey({ beforeSession: () => exitInFlight });
      } catch (err) {
        if (err?.code === 'cancelled') return; // annullato o scaduto: nessun errore, restano email e password
        throw err;
      }
      const { session, profile } = await withConnectionRetries(
        async () => {
          const session = await getSession();
          const profile = await getMyProfile();
          return { session, profile };
        },
        (attempt, max) => showStatus(`Connessione assente: nuovo tentativo ${attempt} di ${max}…`)
      );
      if (!profile) throw new Error('Profilo non trovato');
      finishLogin(session, profile, 'Accesso con impronta');
    } catch (err) {
      console.error(err);
      showStatus('');
      if (err?.code === 'unknown_credential') await refreshPasskeyBtn();
      showLoginError(mapPasskeyError(err));
      form.classList.remove('shake-error');
      void form.offsetWidth;
      form.classList.add('shake-error');
    } finally {
      passkeyBusy = false;
      passkeyBtn.disabled = false;
      setFormBusy(false);
    }
  };
  passkeyBtn?.addEventListener('click', passkeyLogin);
  refreshPasskeyBtn();
  // Se servirà l'impronta (nessuna sessione, o scaduta) la sfida del server si chiede subito, anche per scaldare la funzione a freddo: compare senza attese
  if (!readStoredSession() || startedExpired) warmPasskey();
  // L'impronta si chiede da sola SOLO dopo una disconnessione per inattività (con l'app aperta o riaperta dopo i 60 minuti):
  // negli altri casi (primo accesso, logout voluto, sessione revocata) resta il pulsante. Se il telefono la rifiuta senza un tocco, c'è sempre il pulsante.
  const autoPasskey = () => {
    if (document.visibilityState !== 'visible') return;
    passkeyLogin();
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorBox.classList.add('hidden');
    showStatus('');
    setFormBusy(true);

    try {
      await exitInFlight; // se l'app è stata appena riaperta dopo un timeout, l'uscita in sottofondo deve finire prima
      const { session, profile } = await withConnectionRetries(
        async () => {
          await signIn(emailInput.value.trim(), passInput.value);
          const session = await getSession();
          const profile = await getMyProfile();
          return { session, profile };
        },
        (attempt, max) => {
          if (attempt === 1) {
            submitLabel.textContent = 'Accesso in corso…';
          } else {
            submitLabel.textContent = `Riprovo… (${attempt}/${max})`;
            showStatus(`Connessione assente: nuovo tentativo ${attempt} di ${max}…`);
          }
        }
      );
      if (!profile) throw new Error('Profilo non trovato');
      finishLogin(session, profile, 'Accesso con email e password');
    } catch (err) {
      console.error(err);
      showStatus('');
      showLoginError(mapAuthError(err));
      form.classList.remove('shake-error');
      void form.offsetWidth; // forza il reflow per poter rilanciare l'animazione
      form.classList.add('shake-error');
    } finally {
      setFormBusy(false);
      submitLabel.textContent = 'Accedi';
    }
  });

  document.getElementById('logout-btn')?.addEventListener('click', async () => {
    clearIdleLogout(); // logout voluto: all'apertura successiva niente impronta automatica, solo il pulsante
    try {
      await logExit('Uscita (logout)');
      await signOut();
    } catch (err) {
      console.error(err);
    }
    authState.session = null;
    authState.profile = null;
    stopIdleTimer();
  });

  // Controlla sessione esistente al caricamento.
  // getSession() legge il token in locale, ma se il token è scaduto tenta un
  // rinnovo via rete, e getMyProfile() richiede SEMPRE una verifica col
  // server. Se in quel momento la rete manca, questo NON significa "utente
  // non loggato": prima si riprova fino a 5 volte (la linea spesso torna
  // dopo pochi secondi), e solo se tutti i tentativi falliscono si ripiega
  // sull'ultimo profilo salvato in cache (modalità offline), a patto che la
  // sessione locale sia valida. Un errore diverso dalla connessione (sessione
  // revocata, profilo mancante) porta invece al login: la cache non basta.
  const onAttempt = (attempt, max) => {
    if (attempt === 1) return;
    showStatus(`Connessione assente: nuovo tentativo ${attempt} di ${max}…`);
  };

  (async () => {
    if (startedExpired) {
      stopIdleTimer();
      onSignedOut();
      // Nessun avviso e nessuna attesa: l'impronta si apre subito, l'uscita si registra e la sessione si chiude in sottofondo
      markIdleLogout();
      exitInFlight = (async () => {
        try {
          await logExit('Disconnesso automaticamente per inattività (app riaperta)');
          await signOut();
        } catch (err) {
          console.error(err);
        }
      })();
      autoPasskey();
      return;
    }
    setFormBusy(true); // durante la verifica automatica il form non serve
    try {
      const session = await withConnectionRetries(() => getSession(), onAttempt);
      if (!session) {
        onSignedOut(); // nessuna sessione: qui sí che è un vero logout
        if (wasIdleLogout()) autoPasskey(); // l'impronta da sola solo se l'ultima uscita è stata per inattività
        return;
      }

      // Profilo già salvato per questa sessione: si entra subito e lo si ricontrolla in sottofondo, così una rete
      // lenta alla riapertura non fa vedere il login. Solo un rifiuto vero del server porta davvero fuori.
      const known = getCachedProfile(session);
      if (known) {
        authState.session = session;
        authState.profile = known;
        resetIdleTimer(handleIdleTimeout);
        showStatus('');
        onAuthed(known);
        logReopenOnce();
        try {
          const fresh = await withConnectionRetries(() => getMyProfile(), onAttempt);
          if (!fresh) {
            await signOut().catch(() => {});
            authState.session = null;
            authState.profile = null;
            stopIdleTimer();
            return onSignedOut();
          }
          cacheProfile(fresh);
          authState.profile = fresh;
          if (fresh.role !== known.role || fresh.full_name !== known.full_name) onAuthed(fresh);
        } catch (err) {
          console.error(err);
          if (!(err instanceof ConnectionError)) {
            authState.session = null;
            authState.profile = null;
            stopIdleTimer();
            onSignedOut();
          }
        }
        return;
      }

      let profile;
      try {
        profile = await withConnectionRetries(() => getMyProfile(), onAttempt);
      } catch (err) {
        console.error(err);
        const cached = err instanceof ConnectionError ? getCachedProfile(session) : null;
        if (!cached) {
          // Nessun profilo in cache a cui appoggiarsi, oppure errore non di rete:
          // qui non c'è altra scelta che mostrare il login.
          if (err instanceof ConnectionError) showLoginError(mapAuthError(err));
          return onSignedOut();
        }
        authState.session = session;
        authState.profile = cached;
        resetIdleTimer(handleIdleTimeout);
        showStatus('');
        toastWarning('Connessione assente dopo 5 tentativi: accesso con gli ultimi dati salvati.');
        return onAuthed(cached);
      }

      if (!profile) return onSignedOut();
      authState.session = session;
      authState.profile = profile;
      cacheProfile(profile);
      resetIdleTimer(handleIdleTimeout);
      showStatus('');
      onAuthed(profile);
      logReopenOnce();
    } catch (err) {
      console.error(err);
      // La lettura della sessione è fallita solo per rete o blocco occupato, ma in locale c'è la sessione di questo
      // utente: si entra con l'ultimo profilo salvato invece di rimandarlo al login.
      const stored = err instanceof ConnectionError ? readStoredSession() : null;
      const cached = stored ? getCachedProfile(stored) : null;
      if (cached) {
        authState.session = stored;
        authState.profile = cached;
        resetIdleTimer(handleIdleTimeout);
        showStatus('');
        toastWarning('Sessione ripristinata con gli ultimi dati salvati.');
        return onAuthed(cached);
      }
      if (err instanceof ConnectionError) showLoginError(mapAuthError(err));
      onSignedOut();
    } finally {
      showStatus('');
      setFormBusy(false);
    }
  })();

  supabase.auth.onAuthStateChange((event) => {
    if (event === 'SIGNED_OUT') {
      stopIdleTimer();
      onSignedOut();
    }
  });
}

function mapPasskeyError(err) {
  if (err instanceof ConnectionError || err?.code === 'network') return 'Connessione assente: riprova o accedi con la password.';
  if (err?.code === 'unknown_credential') return 'Questa impronta non è più attiva: accedi con la password e riattivala da Impostazioni.';
  if (err?.code === 'unsupported') return 'Questo telefono non supporta l\'accesso con impronta: usa la password.';
  if (err?.code === 'config') return 'Accesso con impronta non ancora configurato sul server: usa la password.';
  return 'Accesso con impronta non riuscito. Riprova o usa la password.';
}

function mapAuthError(err) {
  if (err instanceof ConnectionError) {
    return `Connessione assente: impossibile accedere dopo ${MAX_CONNECT_ATTEMPTS} tentativi. Controlla la rete e riprova.`;
  }
  const msg = err?.message || '';
  if (msg.includes('Invalid login credentials')) return 'Email o password non corrette.';
  if (msg.includes('Email not confirmed')) return 'Email non ancora confermata. Controlla la posta.';
  return 'Accesso non riuscito. Riprova.';
}
