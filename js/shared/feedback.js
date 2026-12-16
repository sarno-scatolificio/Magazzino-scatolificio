// =============================================================
// feedback.js — Feedback aptico (vibrazione) e sonoro (Web Audio API)
// differenziato per tipo di interazione: scansione riuscita/fallita,
// deposito/prelievo, allarme scorta minima, navigazione, conferme,
// eliminazioni, undo/redo.
//
// Nessun file audio esterno: tutti i suoni sono generati al volo con
// oscillatori, cosí funzionano anche offline (l'app è una PWA) e non
// pesano sulla cache del service worker.
//
// La vibrazione (Vibration API) funziona solo su Android/Chrome:
// iOS Safari e le PWA installate su iOS non la supportano ancora,
// quindi su iPhone/iPad il feedback sarà solo sonoro — il codice
// verifica la disponibilità dell'API e non genera errori se assente.
// =============================================================

const STORAGE_KEY = 'magazzino-feedback-settings';

let settings = loadSettings();
let audioCtx = null;
let lastHapticAt = -1000; // istante dell'ultima vibrazione (serve a non doppiare i feedback)
const SOFT_WINDOW_MS = 120;

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return { sound: true, haptics: true, ...JSON.parse(raw) };
  } catch (err) {
    console.warn('Impossibile leggere le preferenze di feedback.', err);
  }
  return { sound: true, haptics: true };
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch (err) {
    console.warn('Impossibile salvare le preferenze di feedback.', err);
  }
}

export function isSoundEnabled() {
  return settings.sound;
}
export function isHapticsEnabled() {
  return settings.haptics;
}
export function setSoundEnabled(value) {
  settings.sound = !!value;
  saveSettings();
}
export function setHapticsEnabled(value) {
  settings.haptics = !!value;
  saveSettings();
}

/** Crea (o riprende) l'AudioContext. Va richiamato dopo un gesto utente per rispettare le policy autoplay dei browser. */
function ensureAudioCtx() {
  if (!audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  return audioCtx;
}

/**
 * Suona una singola nota.
 * @param {number} freq Hz
 * @param {number} durationMs
 * @param {{type?: OscillatorType, delayMs?: number, gain?: number}} [opts]
 */
function tone(freq, durationMs, { type = 'sine', delayMs = 0, gain = 0.16 } = {}) {
  if (!settings.sound) return;
  const ctx = ensureAudioCtx();
  if (!ctx) return;

  const startAt = ctx.currentTime + delayMs / 1000;
  const stopAt = startAt + durationMs / 1000;

  const osc = ctx.createOscillator();
  const gainNode = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, startAt);
  osc.connect(gainNode);
  gainNode.connect(ctx.destination);

  // Inviluppo breve per evitare click secchi a inizio/fine nota
  gainNode.gain.setValueAtTime(0, startAt);
  gainNode.gain.linearRampToValueAtTime(gain, startAt + 0.008);
  gainNode.gain.linearRampToValueAtTime(0, stopAt);

  osc.start(startAt);
  osc.stop(stopAt + 0.02);
}

/** Suona una sequenza di note: [[freq, durationMs, delayMs, opts], ...] */
function sequence(notes) {
  for (const [freq, durationMs, delayMs, opts] of notes) {
    tone(freq, durationMs, { ...opts, delayMs });
  }
}

/**
 * Vibra secondo un pattern (ms). Un solo numero = singolo impulso;
 * un array = impulso/pausa alternati. No-op silenzioso se non supportato
 * (iOS) o disattivato nelle impostazioni.
 */
function vibrate(pattern) {
  if (!settings.haptics) return;
  if (typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(normalizePattern(pattern));
    lastHapticAt = performance.now();
  } catch (err) {
    // alcuni browser lanciano se chiamato fuori da un gesto utente: ignorabile
  }
}

/** Impulsi sotto ~15 ms su molti telefoni Android non si sentono affatto (il motorino
 *  non fa in tempo a partire): ogni impulso viene portato almeno a MIN_PULSE_MS. */
const MIN_PULSE_MS = 15;
function normalizePattern(pattern) {
  if (Array.isArray(pattern)) return pattern.map((ms, i) => (i % 2 === 0 && ms > 0 ? Math.max(ms, MIN_PULSE_MS) : ms));
  return Math.max(pattern, MIN_PULSE_MS);
}

/** Come vibrate(), ma solo se nell'ultimo istante non c'è già stato un altro feedback:
 *  per gli eventi "di contorno" (apertura/chiusura di una modale, tasto indietro) che
 *  spesso seguono subito un tocco già accompagnato dal suo feedback. */
function vibrateSoft(pattern) {
  if (performance.now() - lastHapticAt < SOFT_WINDOW_MS) return;
  vibrate(pattern);
}

// -----------------------------------------------------------------
// Suoni «materici» della barra di navigazione: rumore filtrato + piccole risonanze metalliche,
// sempre generati al volo (nessun file audio). Servono a dare a ogni sezione un suono pertinente.
// -----------------------------------------------------------------

let noiseBuffer = null;
/** Un secondo di rumore bianco, creato una volta sola e riusato da tutti i suoni */
function getNoise(ctx) {
  if (!noiseBuffer || noiseBuffer.sampleRate !== ctx.sampleRate) {
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
  }
  return noiseBuffer;
}

/**
 * Soffio/fruscio/scatto di rumore filtrato.
 * @param {{ delayMs?: number, durMs: number, type?: BiquadFilterType, f0: number, f1?: number, q?: number, gain?: number, attackMs?: number }} o
 *   f0 → f1 = frequenza del filtro all'inizio e alla fine (un passaggio di frequenza dà il «fruscio» che sale o scende).
 */
function noiseBurst({ delayMs = 0, durMs, type = 'bandpass', f0, f1 = f0, q = 1, gain = 0.1, attackMs = 4 }) {
  if (!settings.sound) return;
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const at = ctx.currentTime + delayMs / 1000;
  const end = at + durMs / 1000;
  const src = ctx.createBufferSource();
  src.buffer = getNoise(ctx);
  src.loop = true;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.Q.value = q;
  filter.frequency.setValueAtTime(f0, at);
  if (f1 !== f0) filter.frequency.exponentialRampToValueAtTime(f1, end);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(gain, at + attackMs / 1000);
  g.gain.exponentialRampToValueAtTime(0.0001, end);
  src.connect(filter);
  filter.connect(g);
  g.connect(ctx.destination);
  src.start(at, Math.random() * 0.7);
  src.stop(end + 0.03);
}

/** Risonanza che si spegne (metallo, legno): sinusoide con decadimento esponenziale */
function ping(freq, durMs, { delayMs = 0, gain = 0.1 } = {}) {
  if (!settings.sound) return;
  const ctx = ensureAudioCtx();
  if (!ctx) return;
  const at = ctx.currentTime + delayMs / 1000;
  const end = at + durMs / 1000;
  const osc = ctx.createOscillator();
  const g = ctx.createGain();
  osc.type = 'sine';
  osc.frequency.setValueAtTime(freq, at);
  g.gain.setValueAtTime(0.0001, at);
  g.gain.linearRampToValueAtTime(gain, at + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, end);
  osc.connect(g);
  g.connect(ctx.destination);
  osc.start(at);
  osc.stop(end + 0.02);
}

// ---- Suoni registrati (opzionali) ----
// Se in assets/sounds/ ci sono i file delle sezioni (movimenti, magazzino, manuali, interventi, in .mp3 / .ogg / .wav) si usano quelli:
// sono registrazioni vere, molto più realistiche dei suoni generati qui sotto, che restano come ripiego se un file manca.
const SAMPLE_NAMES = { scanner: 'movimenti', products: 'magazzino', manuals: 'manuali', interventi: 'interventi' };
const SAMPLE_EXTENSIONS = ['mp3', 'ogg', 'wav'];
const SAMPLE_GAIN = 0.9;
const samples = new Map(); // sezione -> AudioBuffer | null (null = nessun file: si usa il suono generato)
let samplesRequested = false;

/** Scarica e decodifica i file (una volta sola). Si decodifica con un contesto «offline», così non serve alcun gesto dell'utente. */
export function preloadSounds() {
  if (samplesRequested) return;
  samplesRequested = true;
  const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
  if (!Offline || typeof fetch !== 'function') return;
  Object.entries(SAMPLE_NAMES).forEach(async ([section, name]) => {
    samples.set(section, null);
    for (const ext of SAMPLE_EXTENSIONS) {
      try {
        const res = await fetch(`./assets/sounds/${name}.${ext}`);
        if (!res.ok) continue;
        const type = res.headers.get('content-type') || '';
        if (type.includes('text/html')) continue; // alcuni server rispondono con la pagina iniziale invece di un 404
        const data = await res.arrayBuffer();
        const buffer = await new Offline(1, 1, 44100).decodeAudioData(data);
        samples.set(section, buffer);
        return;
      } catch (err) {
        /* file assente o non decodificabile: si prova il formato successivo */
      }
    }
  });
}

/** Suona il file della sezione, se c'è. Vero = fatto; falso = ripiego sul suono generato. */
function playSample(section) {
  if (!settings.sound) return true; // suoni spenti: niente da suonare, e niente ripiego
  const buffer = samples.get(section);
  if (!buffer) return false;
  const ctx = ensureAudioCtx();
  if (!ctx) return false;
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const g = ctx.createGain();
  g.gain.value = SAMPLE_GAIN;
  src.connect(g);
  g.connect(ctx.destination);
  src.start();
  return true;
}

/** Movimenti: le due frecce che scorrono (un fruscio che sale e uno che scende) e il colpo morbido di uno scatolo appoggiato */
function soundMovimenti() {
  noiseBurst({ durMs: 120, f0: 700, f1: 2600, q: 0.9, gain: 0.247, attackMs: 14 });
  noiseBurst({ delayMs: 70, durMs: 120, f0: 2800, f1: 650, q: 0.9, gain: 0.247, attackMs: 14 });
  ping(150, 90, { delayMs: 165, gain: 0.228 });
  noiseBurst({ delayMs: 165, durMs: 40, f0: 320, q: 0.8, gain: 0.171 });
}

/** Magazzino: serratura che scatta: «tic» secco della chiavetta e poi il «clac» più pieno del chiavistello */
function soundMagazzino() {
  noiseBurst({ durMs: 14, type: 'highpass', f0: 2600, gain: 0.15, attackMs: 1 });
  ping(3150, 55, { gain: 0.035 });
  ping(5200, 35, { gain: 0.018 });
  noiseBurst({ delayMs: 80, durMs: 38, f0: 1300, q: 1.1, gain: 0.21, attackMs: 1 });
  ping(820, 110, { delayMs: 80, gain: 0.065 });
  ping(2250, 70, { delayMs: 80, gain: 0.025 });
}

/** Manuali: tre pagine sfogliate di seguito (bordo della pagina + fruscio d'aria che scende) */
function soundManuali() {
  [0, 105, 215].forEach((d, i) => {
    noiseBurst({ delayMs: d, durMs: 9, type: 'highpass', f0: 3200, gain: 0.168, attackMs: 1 });
    noiseBurst({ delayMs: d + 4, durMs: 150, f0: 5200 - i * 400, f1: 1500, q: 0.7, gain: 0.158, attackMs: 8 });
  });
}

/** Interventi: pennino che scrive su carta: tratti ruvidi avanti e indietro e un puntino finale */
function soundInterventi() {
  const strokes = [
    [0, 85, 3600, 5600],
    [95, 70, 5400, 3900],
    [180, 95, 3800, 6000],
    [285, 75, 5600, 4100],
  ];
  strokes.forEach(([d, dur, a, b]) => {
    noiseBurst({ delayMs: d, durMs: dur, f0: a, f1: b, q: 1.4, gain: 0.204, attackMs: 18 });
    noiseBurst({ delayMs: d, durMs: dur, type: 'highpass', f0: 7000, gain: 0.06, attackMs: 18 });
  });
  ping(520, 45, { delayMs: 375, gain: 0.144 });
  noiseBurst({ delayMs: 375, durMs: 14, f0: 1800, q: 1, gain: 0.24, attackMs: 1 });
}


// -----------------------------------------------------------------
// Micro social: suoni e vibrazioni delle reazioni (usati da feedback.reactionSend / reactionReceive)
// -----------------------------------------------------------------

/** Vibrazione di ogni reazione: il cuore batte due volte, gli applausi sono tre colpi, il fuoco sale... */
const REACTION_HAPTICS = {
  like: [12, 24, 16],
  fuoco: [8, 14, 12, 14, 18, 14, 30],
  bravo: [14, 40, 14, 40, 14],
  chiave: [18, 30, 10],
  cuore: [22, 60, 22],
  ride: [10, 20, 10, 20, 10, 20, 10],
  wow: [30, 40, 12],
};

/** Suono di una reazione. `vol` = volume relativo (1 = invio, meno per la ricezione), `at` = ritardo in ms */
function reactionSound(key, vol = 1, at = 0) {
  const g = (x) => x * vol;
  switch (key) {
    case 'fuoco':
      noiseBurst({ delayMs: at, durMs: 260, f0: 500, f1: 2400, q: 0.7, gain: g(0.1), attackMs: 30 });
      ping(660, 160, { delayMs: at + 90, gain: g(0.07) });
      ping(990, 140, { delayMs: at + 150, gain: g(0.05) });
      break;
    case 'bravo':
      for (const d of [0, 95, 190]) {
        noiseBurst({ delayMs: at + d, durMs: 38, type: 'bandpass', f0: 1700, q: 0.9, gain: g(0.2), attackMs: 1 });
        noiseBurst({ delayMs: at + d + 12, durMs: 55, type: 'highpass', f0: 3200, gain: g(0.08), attackMs: 1 });
      }
      break;
    case 'chiave':
      ping(1480, 120, { delayMs: at, gain: g(0.1) });
      ping(2210, 90, { delayMs: at, gain: g(0.05) });
      noiseBurst({ delayMs: at + 70, durMs: 30, f0: 1200, q: 1.2, gain: g(0.16), attackMs: 1 });
      ping(880, 160, { delayMs: at + 70, gain: g(0.07) });
      break;
    case 'cuore':
      ping(196, 130, { delayMs: at, gain: g(0.2) });
      ping(262, 160, { delayMs: at + 150, gain: g(0.2) });
      ping(523, 220, { delayMs: at + 160, gain: g(0.05) });
      break;
    case 'ride':
      for (let i = 0; i < 5; i++) tone(i % 2 ? 880 : 660, 55, { type: 'triangle', delayMs: at + i * 70, gain: g(0.09) });
      break;
    case 'wow':
      for (let i = 0; i < 6; i++) tone(380 + i * 95, 45, { type: 'sine', delayMs: at + i * 38, gain: g(0.09) });
      ping(1046, 220, { delayMs: at + 240, gain: g(0.08) });
      break;
    default: // like
      sequence([
        [660, 70, at, { type: 'triangle', gain: g(0.1) }],
        [988, 130, at + 65, { type: 'triangle', gain: g(0.1) }],
      ]);
  }
}

// -----------------------------------------------------------------
// Eventi di interazione — un nome per ciascuna azione dell'app
// -----------------------------------------------------------------

const feedback = {
  /** Modalità Deposito/Prelievo selezionata */
  modeSelect() {
    tone(700, 55, { type: 'sine', gain: 0.1 });
    vibrate(12);
  },

  /** Barcode letto e articolo trovato a magazzino */
  scanFound() {
    sequence([
      [880, 70, 0, { type: 'sine' }],
      [1318, 90, 60, { type: 'sine' }],
    ]);
    vibrate(25);
  },

  /** Barcode letto ma nessun articolo corrispondente */
  scanNotFound() {
    sequence([
      [220, 130, 0, { type: 'square', gain: 0.09 }],
      [180, 160, 110, { type: 'square', gain: 0.09 }],
    ]);
    vibrate([40, 60, 40]);
  },

  /** Tentativo di scansione senza aver scelto Deposito/Prelievo */
  scanNoMode() {
    tone(320, 140, { type: 'triangle', gain: 0.1 });
    vibrate(20);
  },

  /** Transazione di deposito confermata (tono caldo, ascendente) */
  transactionDeposito() {
    sequence([
      [523, 90, 0, { type: 'sine' }],
      [659, 110, 90, { type: 'sine' }],
      [784, 140, 200, { type: 'sine' }],
    ]);
    vibrate([0, 30, 30, 30]);
  },

  /** Transazione di prelievo confermata (timbro diverso, discendente) */
  transactionPrelievo() {
    sequence([
      [659, 90, 0, { type: 'triangle' }],
      [554, 110, 90, { type: 'triangle' }],
      [440, 140, 200, { type: 'triangle' }],
    ]);
    vibrate([0, 30, 30, 30]);
  },

  /** Scorta minima raggiunta dopo una transazione: allarme più marcato */
  lowStockAlert() {
    sequence([
      [988, 90, 0, { type: 'square', gain: 0.11 }],
      [988, 90, 150, { type: 'square', gain: 0.11 }],
      [988, 140, 300, { type: 'square', gain: 0.11 }],
    ]);
    vibrate([60, 80, 60, 80, 60]);
  },

  /** Cambio fotocamera nello scanner */
  cameraSwitch() {
    tone(500, 45, { type: 'sine', gain: 0.09 });
    vibrate(10);
  },

  /** Tap-to-focus sull'anteprima camera: tocco leggerissimo */
  focusTap() {
    tone(950, 25, { type: 'sine', gain: 0.05 });
    vibrate(8);
  },

  /** Svuotamento di un campo di testo con la X: "cancellino" breve, discendente */
  clearInput() {
    sequence([
      [620, 35, 0, { type: 'sine', gain: 0.08 }],
      [410, 55, 30, { type: 'sine', gain: 0.08 }],
    ]);
    vibrate(12);
  },

  /** Scatto del selettore quantità tenuto premuto: tick sonoro + vibrazione a ogni
   *  incremento. tier 0 = passo da 1 (tick leggero), tier 1 = passo da 5 (più acuto
   *  e con vibrazione più lunga, per distinguerlo al tatto). */
  qtyTick(tier = 0) {
    vibrate(tier ? 30 : 20); // prima della nota: un problema audio non deve mai fermare la vibrazione
    tone(tier ? 1000 : 780, 22, { type: 'sine', gain: 0.06 });
  },

  /** Tocco generico su pulsanti, voci, schede (solo vibrazione, nessun suono) */
  tap() {
    vibrate(15);
  },

  /** Interruttore/casella: acceso = impulso pieno, spento = più leggero */
  toggle(on) {
    vibrate(on ? 25 : 15);
  },

  /** Apertura di una modale/cassetto (solo se non c'è già stato un feedback per il tocco) */
  overlayOpen() {
    vibrateSoft(20);
  },

  /** Chiusura di una modale/cassetto */
  overlayClose() {
    vibrateSoft(15);
  },

  /** Tasto indietro del telefono */
  back() {
    vibrateSoft(15);
  },

  /** Pressione prolungata riconosciuta (es. ingresso in modalità modifica) */
  longPress() {
    vibrate(35);
  },

  /** Elemento "sollevato" per essere trascinato */
  dragStart() {
    vibrate(25);
  },

  /** Durante il trascinamento: l'elemento ha cambiato posizione */
  dragSwap() {
    vibrate(15);
  },

  /** Elemento rilasciato al suo posto */
  dragDrop() {
    vibrate([20]);
  },

  /** Cassetto trascinato oltre la soglia: rilasciando si chiude */
  dragThreshold() {
    vibrate(20);
  },

  /** Cambio sezione nella barra di navigazione inferiore: ogni sezione ha il suo suono
   *  (scanner = frecce che scorrono, products = serratura, manuals = pagine sfogliate, interventi = penna su carta) */
  navTap(section) {
    preloadSounds(); // la prima volta avvia il caricamento dei file (dal tocco successivo sono pronti)
    if (section === 'scanner') {
      if (!playSample(section)) soundMovimenti();
      vibrate(8);
    } else if (section === 'products') {
      if (!playSample(section)) soundMagazzino();
      vibrate([10, 55, 16]);
    } else if (section === 'manuals') {
      if (!playSample(section)) soundManuali();
      vibrate([6, 90, 6, 90, 6]);
    } else if (section === 'interventi') {
      if (!playSample(section)) soundInterventi();
      vibrate([8, 60, 8, 60, 8, 60, 8]);
    } else {
      tone(600, 30, { type: 'sine', gain: 0.06 });
      vibrate(8);
    }
  },

  /** Conferma generica (es. pulsante "Conferma" in un dialog, salvataggio form) */
  confirmAction() {
    sequence([
      [740, 60, 0, { type: 'sine', gain: 0.11 }],
      [988, 80, 55, { type: 'sine', gain: 0.11 }],
    ]);
    vibrate(20);
  },

  /** Annullamento / chiusura senza salvare */
  cancelAction() {
    tone(340, 70, { type: 'sine', gain: 0.08 });
    vibrate(10);
  },

  /** Azione distruttiva confermata (elimina articolo) */
  deleteAction() {
    sequence([
      [180, 90, 0, { type: 'square', gain: 0.13 }],
      [140, 150, 80, { type: 'square', gain: 0.13 }],
    ]);
    vibrate([70, 50, 70]);
  },

  /** Operazione annullata (undo) — blip più grave */
  undo() {
    tone(494, 70, { type: 'triangle', gain: 0.1 });
    vibrate(15);
  },

  /** Operazione ripetuta (redo) — blip più acuto */
  redo() {
    tone(740, 70, { type: 'triangle', gain: 0.1 });
    vibrate(15);
  },

  /** Errore generico (import fallito, salvataggio fallito, ecc.) */
  errorAction() {
    sequence([
      [200, 100, 0, { type: 'sawtooth', gain: 0.08 }],
      [160, 140, 90, { type: 'sawtooth', gain: 0.08 }],
    ]);
    vibrate([50, 40, 50]);
  },

  /** Transazione salvata in coda offline (né successo pieno né errore: "in attesa") */
  offlineQueued() {
    sequence([
      [523, 80, 0, { type: 'sine', gain: 0.09 }],
      [392, 120, 90, { type: 'sine', gain: 0.09 }],
    ]);
    vibrate([20, 40, 20]);
  },

  /** Transazioni in coda sincronizzate con successo alla riconnessione */
  syncComplete() {
    sequence([
      [659, 70, 0, { type: 'sine', gain: 0.1 }],
      [880, 90, 60, { type: 'sine', gain: 0.1 }],
      [1046, 110, 150, { type: 'sine', gain: 0.1 }],
    ]);
    vibrate([0, 20, 20, 20]);
  },

  // ---- Blocco Note Interventi ----

  /** Passo del modulo completato (es. macchina scelta): tick breve, più acuto del cambio modalità */
  stepDone() {
    tone(820, 45, { type: 'sine', gain: 0.07 });
    vibrate(12);
  },

  /** Scelta rapida (intervento preimpostato) toccata */
  presetPick() {
    tone(960, 35, { type: 'sine', gain: 0.07 });
    vibrate(10);
  },

  /** Foto acquisita/selezionata: due clic secchi, come un otturatore */
  photoShutter() {
    sequence([
      [2400, 16, 0, { type: 'square', gain: 0.04 }],
      [1700, 26, 38, { type: 'square', gain: 0.04 }],
    ]);
    vibrate([18, 25, 12]);
  },

  /** Nuovo intervento annotato nel blocco note: tre note veloci verso l'alto */
  noteSaved() {
    sequence([
      [660, 50, 0, { type: 'sine', gain: 0.1 }],
      [880, 60, 45, { type: 'sine', gain: 0.1 }],
      [1175, 90, 95, { type: 'sine', gain: 0.1 }],
    ]);
    vibrate([15, 30, 25]);
  },

  /** Intervento segnato "Effettuato": accordo ascendente che si risolve, più pieno di una conferma */
  interventoDone() {
    sequence([
      [523, 70, 0, { type: 'sine', gain: 0.11 }],
      [659, 70, 70, { type: 'sine', gain: 0.11 }],
      [784, 70, 140, { type: 'sine', gain: 0.11 }],
      [1046, 140, 210, { type: 'sine', gain: 0.11 }],
    ]);
    vibrate([20, 30, 20, 30, 45]);
  },

  /** Intervento rimesso "Da effettuare" / "Da completare": due note discendenti, morbide */
  interventoReopen() {
    sequence([
      [494, 70, 0, { type: 'triangle', gain: 0.1 }],
      [392, 110, 75, { type: 'triangle', gain: 0.1 }],
    ]);
    vibrate([15, 40, 15]);
  },

  /** Filtro Linea/Macchina applicato o tolto */
  filterChange() {
    tone(560, 40, { type: 'sine', gain: 0.06 });
    vibrate(12);
  },

  // ---- Micro social: reazioni e commenti ----

  /** Si apre il selettore delle reazioni: un «pop» morbido che sale */
  reactionOpen() {
    sequence([
      [520, 45, 0, { type: 'sine', gain: 0.07 }],
      [780, 60, 40, { type: 'sine', gain: 0.07 }],
    ]);
    vibrate(10);
  },

  /** Reazione inviata: ogni emoji ha il suo suono (sempre breve e gentile) */
  reactionSend(key) {
    reactionSound(key, 1);
    vibrate(REACTION_HAPTICS[key] || [12, 24, 14]);
  },

  /** Reazione tolta: due note che scendono */
  reactionRemove() {
    sequence([
      [520, 50, 0, { type: 'triangle', gain: 0.07 }],
      [390, 80, 50, { type: 'triangle', gain: 0.07 }],
    ]);
    vibrate(10);
  },

  /** Reazione ricevuta: un «din» di avviso e poi il suono della reazione, più piano */
  reactionReceive(key) {
    ping(1568, 160, { gain: 0.07 });
    ping(2093, 110, { delayMs: 70, gain: 0.04 });
    reactionSound(key, 0.75, 150);
    vibrate([0, 26, 50, 26, 50, 40]);
  },

  /** Commento inviato: «swish» in salita e tocco finale */
  commentSend() {
    noiseBurst({ durMs: 110, f0: 900, f1: 3200, q: 0.8, gain: 0.07, attackMs: 12 });
    sequence([
      [784, 55, 70, { type: 'sine', gain: 0.09 }],
      [1175, 90, 120, { type: 'sine', gain: 0.09 }],
    ]);
    vibrate([14, 30, 22]);
  },

  /** Commento ricevuto: due note piene, come un messaggio che arriva */
  commentReceive() {
    sequence([
      [988, 90, 0, { type: 'sine', gain: 0.1 }],
      [1319, 150, 100, { type: 'sine', gain: 0.1 }],
    ]);
    vibrate([0, 30, 60, 30]);
  },

  /** Commento eliminato */
  commentDelete() {
    noiseBurst({ durMs: 90, f0: 2600, f1: 500, q: 0.9, gain: 0.07, attackMs: 6 });
    vibrate(14);
  },

  /** Avvisi segnati come letti: tre note che salgono, pulite */
  inboxCleared() {
    sequence([
      [659, 60, 0, { type: 'sine', gain: 0.08 }],
      [880, 60, 60, { type: 'sine', gain: 0.08 }],
      [1175, 110, 120, { type: 'sine', gain: 0.08 }],
    ]);
    vibrate([12, 25, 12, 25, 24]);
  },
};

export default feedback;

// -----------------------------------------------------------------
// Vibrazione su OGNI tocco dell'interfaccia
//
// Un solo ascoltatore sul documento (in fase di cattura, così non lo fermano gli
// stopPropagation dei singoli pulsanti) dà un tocco di vibrazione a qualunque
// elemento interattivo: pulsanti, link, voci di elenco, schede, interruttori...
// Gli eventi con un feedback proprio (conferme, errori, cambio sezione, ecc.) non
// vengono doppiati: il controllo gira un attimo dopo che i gestori del click hanno
// finito e salta il tocco generico se nel frattempo c'è già stata una vibrazione.
// Esclusioni: elementi con data-no-haptic e click marcati con event.noHaptic = true.
// -----------------------------------------------------------------

const TAP_SELECTOR = [
  'button',
  'a[href]',
  'summary',
  'select',
  'label',
  'input[type="checkbox"]',
  'input[type="radio"]',
  'input[type="range"]',
  '[role="button"]',
  '[role="tab"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="switch"]',
  '.shelf-header',
  '[data-tap-haptic]',
].join(',');

function findTapTarget(start) {
  if (!(start instanceof Element)) return null;
  const el = start.closest(TAP_SELECTOR);
  if (el) return el;
  // Elementi cliccabili non standard (div/riga con cursor pointer, es. righe dello storico)
  let node = start;
  for (let i = 0; node && node !== document.body && i < 6; i += 1, node = node.parentElement) {
    if (getComputedStyle(node).cursor === 'pointer') return node;
  }
  return null;
}

function initGlobalHaptics() {
  if (window.__globalHapticsBound) return;
  window.__globalHapticsBound = true;
  document.addEventListener(
    'click',
    (e) => {
      if (!e.isTrusted) return; // click sintetici (label → input, .click() da codice)
      const target = findTapTarget(e.target);
      if (!target || target.closest('[data-no-haptic]') || target.disabled) return;
      const startedAt = performance.now();
      setTimeout(() => {
        if (e.noHaptic) return;
        if (lastHapticAt >= startedAt - 100) return; // il gestore ha già dato il suo feedback
        const box = target.matches('input[type="checkbox"], input[type="radio"]') ? target : target.querySelector?.('input[type="checkbox"], input[type="radio"]');
        if (box && target.tagName !== 'BUTTON') feedback.toggle(box.checked);
        else feedback.tap();
      }, 0);
    },
    true
  );
}
initGlobalHaptics();

/**
 * Collega gli switch delle impostazioni (suoni/vibrazione) nella vista
 * Impostazioni, se presenti nel DOM, e li allinea allo stato salvato.
 */
export function initFeedbackSettings() {
  preloadSounds(); // i suoni registrati (assets/sounds/) sono pronti già al primo tocco
  const soundToggle = document.getElementById('feedback-sound-toggle');
  const hapticsToggle = document.getElementById('feedback-haptics-toggle');
  const hapticsRow = document.getElementById('feedback-haptics-row');

  // La Vibration API non esiste su iOS: nasconde il relativo switch invece
  // di mostrare un controllo che non avrebbe mai alcun effetto.
  const hapticsSupported = typeof navigator.vibrate === 'function';
  if (!hapticsSupported) hapticsRow?.classList.add('hidden');

  if (soundToggle) {
    soundToggle.checked = isSoundEnabled();
    soundToggle.addEventListener('change', () => {
      setSoundEnabled(soundToggle.checked);
      if (soundToggle.checked) feedback.confirmAction();
    });
  }
  if (hapticsToggle && hapticsSupported) {
    hapticsToggle.checked = isHapticsEnabled();
    hapticsToggle.addEventListener('change', () => {
      setHapticsEnabled(hapticsToggle.checked);
      if (hapticsToggle.checked) feedback.navTap();
    });
  }
}
