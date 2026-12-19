// =============================================================
// push-invite.js — Invito (una sola volta) ad attivare le notifiche
// =============================================================
// Dopo l'accesso, se su questo dispositivo l'utente non ha nessuna notifica attiva, compare un banner con il
// pulsante «Attiva le notifiche»: un solo tocco accende tutte e tre (interventi, sotto scorta, reazioni e commenti).
// Il banner si mostra UNA volta sola per utente e per dispositivo (si ricorda in localStorage), anche se viene chiuso.
// Se le notifiche sono bloccate dal telefono il permesso non si può richiedere: il banner spiega dove abilitarle.
// Su iPhone/iPad senza l'app nella schermata Home spiega come aggiungerla.

import { pushSupported, pushPermission, pushPrefsOn, enableAllPush, PushError } from './push.js';
import { syncPushToggle } from '../features/impostazioni/push-settings.js';
import { toastError, toastSuccess } from '../shared/toast.js';

const SEEN_KEY = 'magazzino-push-invite-seen'; // + ':' + id utente
const BANNER_ID = 'push-invite-banner';

function alreadyInvited(uid) {
  try {
    return localStorage.getItem(`${SEEN_KEY}:${uid}`) === '1';
  } catch (err) {
    return false;
  }
}

function markInvited(uid) {
  try {
    localStorage.setItem(`${SEEN_KEY}:${uid}`, '1');
  } catch (err) {
    /* senza storage l'invito può ricomparire: pazienza */
  }
}

function closeBanner() {
  const el = document.getElementById(BANNER_ID);
  if (!el) return;
  el.classList.add('opacity-0', 'translate-y-4');
  setTimeout(() => el.remove(), 250);
}

function showBanner({ title, text, actionLabel, onAction }) {
  document.getElementById(BANNER_ID)?.remove();
  const el = document.createElement('div');
  el.id = BANNER_ID;
  el.setAttribute('role', 'dialog');
  el.className = 'fixed inset-x-0 bottom-24 z-[90] flex justify-center px-4 transition duration-300 opacity-0 translate-y-4';
  el.innerHTML = `
    <div class="w-full max-w-sm rounded-xl border border-graphite-700 bg-graphite-800 px-4 py-4 shadow-lift">
      <div class="flex items-start gap-3">
        <span class="mt-0.5 text-amber-400"><i data-lucide="bell-ring" class="w-6 h-6" stroke-width="2.25"></i></span>
        <div class="min-w-0">
          <p class="font-display text-lg leading-tight text-graphite-100">${title}</p>
          <p class="mt-1 text-sm text-graphite-400">${text}</p>
        </div>
      </div>
      <div class="mt-3 flex gap-2">
        ${actionLabel ? `<button type="button" data-push-invite="go" class="flex-1 rounded-lg bg-amber-400 px-3 py-2.5 text-sm font-semibold text-white">${actionLabel}</button>` : ''}
        <button type="button" data-push-invite="close" class="${actionLabel ? 'px-4' : 'flex-1'} rounded-lg border border-graphite-700 py-2.5 text-sm font-semibold text-graphite-200">${actionLabel ? 'Non ora' : 'Ho capito'}</button>
      </div>
    </div>`;
  document.body.appendChild(el);
  window.lucide?.createIcons();
  requestAnimationFrame(() => el.classList.remove('opacity-0', 'translate-y-4'));

  el.querySelector('[data-push-invite="close"]').addEventListener('click', closeBanner);
  const go = el.querySelector('[data-push-invite="go"]');
  go?.addEventListener('click', async () => {
    go.disabled = true;
    go.textContent = 'Attivazione…';
    await onAction();
    closeBanner();
  });
}

/** Da chiamare dopo l'accesso: mostra l'invito solo se serve e solo la prima volta */
export function maybeInviteToPush(uid) {
  if (!uid || alreadyInvited(uid)) return;
  // Un attimo dopo l'ingresso, per non sovrapporsi all'animazione iniziale
  let tries = 0;
  const check = () => {
    if (!uid || alreadyInvited(uid) || document.getElementById(BANNER_ID)) return;
    // Con il tour guidato in corso si aspetta che finisca (poi l'invito compare una sola volta, come sempre)
    if (document.documentElement.classList.contains('soc-tour-on') && tries < 150) {
      tries += 1;
      setTimeout(check, 3000);
      return;
    }

    if (!pushSupported()) {
      // iPhone/iPad: le notifiche esistono solo con l'app aggiunta alla schermata Home
      if (!/iPhone|iPad|iPod/i.test(navigator.userAgent)) return;
      markInvited(uid);
      showBanner({
        title: 'Attiva le notifiche',
        text: 'Su iPhone e iPad le notifiche funzionano solo con l\'app aggiunta alla schermata Home: aggiungila da Condividi → «Aggiungi alla schermata Home», poi riaprila da lì.',
      });
      return;
    }

    if (pushPrefsOn(uid) && pushPermission() === 'granted') return; // già attive

    if (pushPermission() === 'denied') {
      markInvited(uid);
      showBanner({
        title: 'Notifiche disattivate',
        text: 'Per ricevere gli avvisi su nuovi interventi, articoli sotto scorta, reazioni e commenti abilita le notifiche per questa app dalle impostazioni del telefono o del browser.',
      });
      return;
    }

    markInvited(uid);
    showBanner({
      title: 'Attiva le notifiche',
      text: 'Ricevi subito gli avvisi su nuovi interventi, articoli sotto scorta, reazioni e commenti, anche con l\'app chiusa. Quando il telefono lo chiede, tocca «Consenti».',
      actionLabel: 'Attiva le notifiche',
      onAction: async () => {
        try {
          await enableAllPush(uid);
          toastSuccess('Notifiche attivate su questo dispositivo');
          syncPushToggle(uid); // allinea gli interruttori in Impostazioni
        } catch (err) {
          console.error(err);
          if (err instanceof PushError && err.code === 'denied') {
            toastError('Notifiche non consentite: puoi attivarle dalle Impostazioni dell\'app.');
          } else {
            toastError('Non è stato possibile attivare le notifiche: riprova da Impostazioni.');
          }
        }
      },
    });
  };
  setTimeout(check, 2500);
}
