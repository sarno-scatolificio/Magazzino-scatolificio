// =============================================================
// interventi-detail.js — Dettaglio intervento ed esito (stato, orario, operatori, foto)
// =============================================================
// Parte di quello che prima era un unico interventi.js (vedi interventi.js).

import { $, STATO_CHIP, authorName, els, state } from './interventi-shared.js';
import { STATI, dayKey, deleteIntervento, lineaLabel, operatoriDi, ricambiDi, ricambiPrevistiDi, signedUrls, updateEsito, updateRicambi } from './interventi-data.js';
import { disponibilita, dispClass, loadStock } from './interventi-previsti.js';
import { escapeHtml } from '../magazzino/products-shared.js';
import { applyRicambi, askRicambi, pickRicambi } from './interventi-ricambi.js';
import { createOperatoriPicker, operatoriLabelHtml } from './interventi-operatori-pick.js';
import { authState, isAdmin } from '../../core/auth.js';
import { closeOverlay, enableSheetDrag, openOverlay, setButtonBusy, syncSegIndicator } from '../../shared/ui-utils.js';
import { confirmDialog } from '../../shared/ui-modal.js';
import { dayLabel, ensureOperatori, fmtDateTime, refreshDays, renderList } from './interventi-list.js';
import feedback from '../../shared/feedback.js';
import { openPhotoViewer, wirePhoto } from './interventi-photo.js';
import { markSeen } from './interventi-unseen.js';
import { pickDateRange } from '../../shared/date-range-modal.js';
import { pickTime } from '../../shared/time-picker.js';
import { createSocialBar } from '../social/social-bar.js';
import { toastError, toastInfo, toastSuccess, toastWarning } from '../../shared/toast.js';
import { infinitoAPassato } from './verbi-passato.js';

let detail = null; // intervento aperto nel foglio dell'esito: { row, stato, foto, fotoUrl, rimuovi }

/** Chiude lo stato del foglio dell'esito (usata quando si esce dalla sezione) */
export function resetDetail() {
  detail = null;
}

// ---------------------------------------------------------------
// DETTAGLIO + ESITO
// ---------------------------------------------------------------
export function initDetailSheet() {
  els.detModal = $('int-detail-modal');
  els.detSeg = $('int-esito-seg');
  els.detNote = $('int-esito-note');
  els.detSave = $('int-detail-save');
  // Titolo (testo) dell'intervento: la matita lo trasforma in un campo da modificare
  $('int-detail-desc-edit').addEventListener('click', () => {
    if (!detail) return;
    feedback.tap();
    setDescEditing(true);
    $('int-detail-desc-input').focus();
  });

  const close = () => closeOverlay(els.detModal);
  $('int-detail-close').addEventListener('click', close);
  els.detModal.addEventListener('click', (e) => e.target === els.detModal && close());
  enableSheetDrag(els.detModal.querySelector('.modal-panel'), close);

  els.detSeg.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-stato]');
    if (!btn || !detail) return;
    const prevStato = detail.stato;
    detail.stato = btn.dataset.stato;
    // Appena si sceglie "Effettuato" il giorno e l'ora partono da adesso (modificabili)
    if (detail.stato === 'effettuato' && !detail.esitoAt) detail.esitoAt = new Date();
    if (detail.stato !== prevStato) adattaTitoloAlloStato(prevStato);
    feedback.modeSelect();
    paintDetail();
  });

  wirePhotoDetail = wirePhoto('int-esito', (blob, url) => {
    if (!detail) return;
    if (detail.fotoUrl?.startsWith('blob:')) URL.revokeObjectURL(detail.fotoUrl);
    detail.foto = blob;
    detail.fotoUrl = url;
    detail.rimuovi = !blob; // tolta la foto: va rimossa anche dal database
    paintDetail();
  });

  $('int-detail-photo').addEventListener('click', () => detail?.promemoriaUrl && openPhotoViewer(detail.promemoriaUrl));
  // Giorno (calendario con i pallini blu) e ora (ruote) in cui l'intervento è stato effettuato
  $('int-quando-day').addEventListener('click', async () => {
    if (!detail?.esitoAt) return;
    feedback.tap();
    const range = await pickDateRange({ from: detail.esitoAt, single: true, marks: state.doneDays, title: 'Giorno di esecuzione' });
    if (!range || !detail) return;
    const d = new Date(detail.esitoAt);
    d.setFullYear(range.from.getFullYear(), range.from.getMonth(), range.from.getDate());
    detail.esitoAt = d;
    paintQuando();
  });
  $('int-quando-time').addEventListener('click', async () => {
    if (!detail?.esitoAt) return;
    feedback.tap();
    const t = detail.esitoAt;
    const picked = await pickTime({ value: `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}` });
    if (!picked || !detail) return;
    const d = new Date(detail.esitoAt);
    d.setHours(Number(picked.slice(0, 2)), Number(picked.slice(3, 5)), 0, 0);
    detail.esitoAt = d;
    paintQuando();
  });

  // Tendina degli operatori (da elenco o scritti a mano): si apre e si chiude dal campo
  opPicker = createOperatoriPicker('int-operatore', {
    get: () => detail?.operatori || [],
    set: (v) => {
      if (detail) detail.operatori = v;
    },
  });
  $('int-detail-ricambi-btn').addEventListener('click', indicaRicambi);
  els.detSave.addEventListener('click', saveDetail);
  $('int-detail-delete').addEventListener('click', removeDetail);
}
let wirePhotoDetail = null;
let opPicker = null;
let socialBar = null; // micro social: reazioni e commenti sull'intervento (una sola barra, riusata a ogni apertura)

/** Barra reazioni/commenti in fondo alla scheda dell'intervento, riferita all'intervento aperto */
function paintSocial(row) {
  if (!socialBar) {
    socialBar = createSocialBar({ type: 'intervento', id: row.id });
    socialBar.el.classList.add('soc-bar--card');
    $('int-detail-photo').insertAdjacentElement('afterend', socialBar.el);
  }
  socialBar.setTarget('intervento', row.id, () => ({
    title: `Intervento · ${row.macchina}`,
    subtitle: `Annotato ${fmtDateTime(row.created_at)}${row.created_by_name ? ` da ${row.created_by_name}` : ''}`,
  }));
}

export async function openDetail(row) {
  markSeen(row); // aperto da qualunque percorso: non è più «nuovo»
  detail = { row, stato: row.stato, operatori: operatoriDi(row), esitoAt: row.stato === 'effettuato' && row.esito_at ? new Date(row.esito_at) : null, foto: null, fotoUrl: '', rimuovi: false, promemoriaUrl: '' };
  opPicker?.close(); // tendina chiusa e campo del nome a mano vuoto a ogni apertura
  ensureOperatori().then(() => detail?.row === row && paintDetail());
  els.detNote.value = row.note_esito || '';
  $('int-detail-dettagli').value = row.dettagli || '';
  $('int-detail-title').textContent = row.macchina;
  $('int-detail-linea').textContent = lineaLabel(row.linea);
  $('int-detail-desc').textContent = row.descrizione;
  $('int-detail-desc-input').value = row.descrizione;
  setDescEditing(false);
  $('int-detail-meta').textContent = `Annotato ${fmtDateTime(row.created_at)}${row.created_by_name ? ` da ${row.created_by_name}` : ''}`;
  $('int-detail-photo').classList.add('hidden');
  paintSocial(row);
  // L'eliminazione è di chi l'ha creato o dell'Admin (stessa regola del database)
  $('int-detail-delete').classList.toggle('hidden', !(isAdmin() || row.created_by === authState.profile?.id));
  paintDetail();
  openOverlay(els.detModal);

  // Foto (promemoria ed esito) con URL firmati
  const paths = [row.foto_promemoria_path, row.foto_esito_path].filter(Boolean);
  if (paths.length) {
    try {
      const urls = await signedUrls(paths);
      if (detail?.row !== row) return;
      if (row.foto_promemoria_path && urls[row.foto_promemoria_path]) {
        detail.promemoriaUrl = urls[row.foto_promemoria_path];
        $('int-detail-photo-img').src = detail.promemoriaUrl;
        $('int-detail-photo').classList.remove('hidden');
      }
      if (row.foto_esito_path && urls[row.foto_esito_path]) {
        detail.fotoUrl = urls[row.foto_esito_path];
        paintDetail();
      }
    } catch (err) {
      console.warn('Foto non disponibili.', err);
    }
  }
}

/**
 * Passando a "Effettuato" i verbi all'infinito del titolo e dei dettagli diventano participi ("Sostituire cuscinetto" →
 * "Sostituito cuscinetto"). Il nuovo testo si vede subito (il titolo si corregge con la matita, i dettagli direttamente)
 * prima di salvare; tornando a "Da fare" senza averli toccati, si ripristinano quelli di prima.
 */
function adattaTitoloAlloStato(prevStato) {
  const input = $('int-detail-desc-input');
  const det = $('int-detail-dettagli');
  if (detail.stato === 'effettuato' && prevStato !== 'effettuato') {
    const t = infinitoAPassato(input.value);
    const d = infinitoAPassato(det.value);
    if (t.cambiato) {
      detail.titoloPrima = input.value;
      detail.titoloConvertito = t.testo;
      input.value = t.testo;
      $('int-detail-desc').textContent = t.testo;
    }
    if (d.cambiato) {
      detail.dettagliPrima = det.value;
      detail.dettagliConvertiti = d.testo;
      det.value = d.testo;
    }
    if (t.cambiato && d.cambiato) toastInfo('Titolo e dettagli scritti al passato. Per correggere il titolo tocca la matita.', 3500);
    else if (t.cambiato) toastInfo('Titolo scritto al passato. Per correggerlo tocca la matita.', 3500);
    else if (d.cambiato) toastInfo('Dettagli scritti al passato.', 3000);
  } else if (prevStato === 'effettuato' && detail.stato !== 'effettuato') {
    if (detail.titoloConvertito && input.value === detail.titoloConvertito) {
      input.value = detail.titoloPrima;
      $('int-detail-desc').textContent = detail.titoloPrima;
    }
    if (detail.dettagliConvertiti && det.value === detail.dettagliConvertiti) det.value = detail.dettagliPrima;
    detail.titoloPrima = detail.titoloConvertito = detail.dettagliPrima = detail.dettagliConvertiti = null;
  }
}

/** Mostra il titolo come testo oppure come campo modificabile */
function setDescEditing(on) {
  $('int-detail-desc').classList.toggle('hidden', on);
  $('int-detail-desc-input').classList.toggle('hidden', !on);
  $('int-detail-desc-edit').classList.toggle('hidden', on);
}

function paintDetail() {
  if (!detail) return;
  els.detSeg.querySelectorAll('[data-stato]').forEach((b) => b.classList.toggle('category-tab-active', b.dataset.stato === detail.stato));
  requestAnimationFrame(() => syncSegIndicator(els.detSeg));
  syncSegIndicator(els.detSeg);
  const chip = $('int-detail-stato');
  chip.textContent = STATI[detail.row.stato];
  chip.className = `ui-label font-display font-bold uppercase tracking-wider px-2 py-0.5 rounded-full ${STATO_CHIP[detail.row.stato]}`;
  wirePhotoDetail?.show(detail.fotoUrl);
  paintQuando();
  paintOperatore();
  paintRicambi();
  paintNotaPost();
}

/** Casella dei dettagli post intervento: compare con "Effettuato" (e con "Da completare", per scrivere cosa manca) */
function paintNotaPost() {
  const done = detail.stato === 'effettuato';
  $('int-esito-note-step').classList.toggle('hidden', !done && detail.stato !== 'sospeso');
  $('int-esito-note-label').firstChild.textContent = done ? 'Dettagli post intervento ' : 'Cosa manca da fare ';
  els.detNote.placeholder = done ? 'Cosa è stato fatto, cosa è stato trovato…' : 'Cosa resta da completare…';
}

/** Ricambi prelevati dal magazzino: elenco (interventi effettuati) e, se non indicati, avviso + pulsante per indicarli ora */
function paintRicambi() {
  const row = detail.row;
  const list = ricambiDi(row);
  const missing = !!row.ricambi_mancanti;
  const show = row.stato === 'effettuato' && (list.length > 0 || missing);
  $('int-detail-ricambi').classList.toggle('hidden', !show);
  $('int-detail-ricambi-warn').classList.toggle('hidden', !missing);
  $('int-detail-ricambi-btn').classList.toggle('hidden', !missing);
  const ul = $('int-detail-ricambi-list');
  ul.innerHTML = '';
  list.forEach((x) => {
    const li = document.createElement('li');
    li.className = 'text-sm leading-snug';
    li.innerHTML = '<span class="font-mono font-semibold text-graphite-100 break-all" data-code></span> <span class="font-mono text-graphite-300" data-qty></span><span class="block ui-note text-graphite-500" data-more></span>';
    li.querySelector('[data-code]').textContent = x.codice;
    li.querySelector('[data-qty]').textContent = `×${x.quantita}`;
    li.querySelector('[data-more]').textContent = [x.descrizione, x.locazione ? `Scaffale ${x.locazione}` : ''].filter(Boolean).join(' · ');
    li.querySelector('[data-more]').classList.toggle('hidden', !li.querySelector('[data-more]').textContent);
    ul.appendChild(li);
  });
  window.lucide?.createIcons();
  paintPrevisti();
}

/** Ricambi previsti (intervento non ancora effettuato) con la giacenza di adesso: si rilegge ogni volta che si apre la scheda */
function paintPrevisti() {
  const wrap = $('int-detail-previsti');
  const ul = $('int-detail-previsti-list');
  const row = detail?.row;
  const list = row ? ricambiPrevistiDi(row) : [];
  const show = list.length > 0 && row.stato !== 'effettuato';
  wrap.classList.toggle('hidden', !show);
  if (!show) {
    ul.innerHTML = '';
    return;
  }
  const draw = () => {
    ul.innerHTML = list
      .map((p) => {
        const d = disponibilita(p);
        return `<li class="text-sm leading-snug"><span class="font-mono font-semibold text-graphite-100 break-all">${escapeHtml(p.codice)}</span> <span class="font-mono text-graphite-300">×${p.quantita}</span><span class="block ui-note ${dispClass(d)}">${escapeHtml(d.text)}${p.descrizione ? ` · ${escapeHtml(p.descrizione)}` : ''}</span></li>`;
      })
      .join('');
  };
  draw();
  loadStock(list.map((p) => p.product_id), { force: true }).then(() => {
    if (detail?.row === row) draw();
  });
}

/** Sostituisce l'intervento aggiornato in tutti gli elenchi in memoria */
function replaceRow(updated) {
  const swap = (arr) => arr.map((r) => (r.id === updated.id ? updated : r));
  state.open = swap(state.open);
  state.done = swap(state.done);
  state.doneRecent = swap(state.doneRecent);
}

/** "Indica ricambi": sceglie ora i ricambi di un intervento rimasto senza, li scala dal magazzino e toglie l'avviso */
async function indicaRicambi() {
  if (!detail) return;
  const row = detail.row;
  feedback.tap();
  const picked = await pickRicambi({
    context: `${lineaLabel(row.linea)} · ${row.macchina}`,
    linea: row.linea,
    macchina: row.macchina,
    titolo: row.descrizione,
    emptyLabel: 'Nessun ricambio è stato usato',
    emptyNote: 'Toccando il pulsante l\'avviso "Ricambi da indicare" viene tolto.',
  });
  if (!picked || detail?.row !== row) return;
  const btn = $('int-detail-ricambi-btn');
  setButtonBusy(btn, true, 'Salvataggio…');
  try {
    const applied = picked.length ? await applyRicambi(picked, { linea: row.linea, macchina: row.macchina, descrizione: row.descrizione }) : { done: [], failed: [] };
    const updated = await updateRicambi(row, { ricambi: [...ricambiDi(row), ...applied.done], ricambiMancanti: picked.length ? applied.failed.length > 0 : false });
    replaceRow(updated);
    detail.row = updated;
    paintDetail();
    renderList();
    if (applied.failed.length) {
      feedback.errorAction();
      toastError(`Ricambi NON scalati: ${applied.failed.map((f) => `${f.sel.product.codice_articolo} (${f.message})`).join(', ')}. Riprova.`, 8000);
    } else {
      feedback.confirmAction();
      toastSuccess(picked.length ? 'Ricambi registrati e scalati dal magazzino.' : 'Avviso tolto: nessun ricambio usato.', 3000);
    }
  } catch (err) {
    console.error(err);
    feedback.errorAction();
    toastError('Aggiornamento non riuscito. Se i ricambi risultano già scalati, controlla in Movimenti prima di riprovare.', 8000);
  } finally {
    setButtonBusy(btn, false);
  }
}

/** Giorno e ora di esecuzione: visibili solo con esito "Effettuato" */
function paintQuando() {
  const show = detail.stato === 'effettuato' && !!detail.esitoAt;
  $('int-quando-step').classList.toggle('hidden', !show);
  if (!show) return;
  $('int-quando-day-value').textContent = dayLabel(dayKey(detail.esitoAt));
  $('int-quando-time-value').textContent = detail.esitoAt.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}

/** Operatori: assegnati (da effettuare / da completare) o chi ha eseguito il lavoro (effettuato). Scelti da elenco o scritti a mano. I nomi non finiscono nel PDF degli effettuati. */
function paintOperatore() {
  $('int-operatore-step').classList.remove('hidden');
  $('int-operatore-label').innerHTML = operatoriLabelHtml(detail.stato === 'effettuato');
  opPicker.paint();
}

const sameMinute = (date, iso) => !!date && !!iso && Math.floor(date.getTime() / 60000) === Math.floor(new Date(iso).getTime() / 60000);

async function saveDetail() {
  if (!detail) return;
  const { row } = detail;
  const note = els.detNote.value.trim();
  const dettagli = $('int-detail-dettagli').value.trim();
  const descrizione = $('int-detail-desc-input').value.trim();
  if (!descrizione) {
    feedback.errorAction();
    toastWarning('Il titolo dell\'intervento non può essere vuoto.');
    return;
  }
  const unchanged = descrizione === row.descrizione && detail.stato === row.stato && note === (row.note_esito || '') && dettagli === (row.dettagli || '') && !detail.foto && !detail.rimuovi && [...detail.operatori].sort().join('|') === [...operatoriDi(row)].sort().join('|') && (detail.stato !== 'effettuato' || sameMinute(detail.esitoAt, row.esito_at));
  // Il giorno e l'ora di esecuzione non possono essere nel futuro
  if (detail.stato === 'effettuato' && detail.esitoAt && detail.esitoAt.getTime() > Date.now() + 60000) {
    feedback.errorAction();
    toastWarning('Il giorno e l\'ora di esecuzione non possono essere nel futuro.');
    return;
  }
  if (unchanged) {
    closeOverlay(els.detModal);
    return;
  }
  // Da effettuare / da completare → Effettuato: «Per effettuare questo intervento hai prelevato dei ricambi dal magazzino?»
  // (se l'intervento ha già i suoi ricambi registrati non si chiede di nuovo). Indietro = non si salva nulla.
  const completing = detail.stato === 'effettuato' && row.stato !== 'effettuato' && !ricambiDi(row).length;
  let selections = [];
  let ricambiExtra;
  if (completing) {
    // Con ricambi PREVISTI alla creazione non si chiede «hai prelevato?»: il foglio si apre già con quelli (si tolgono i non usati)
    const previsti = ricambiPrevistiDi(row);
    const answer = previsti.length ? 'si' : await askRicambi();
    if (!answer) return;
    if (answer === 'si') {
      const picked = await pickRicambi({
        initial: previsti.map((p) => ({ product_id: p.product_id, quantita: p.quantita })),
        context: `${lineaLabel(row.linea)} · ${row.macchina}`,
        linea: row.linea,
        macchina: row.macchina,
        titolo: descrizione,
        emptyLabel: 'Salva senza ricambi',
        emptyNote: 'Nessun ricambio selezionato: l\'intervento si salva comunque e resta segnalato come "Ricambi da indicare" tra gli effettuati.',
      });
      if (!picked) return; // foglio chiuso: si torna alla scheda
      selections = picked;
    }
    // «Sì»: finché i ricambi non sono stati scalati (o se non ne è stato scelto nessuno) resta il promemoria «Ricambi da indicare»
    ricambiExtra = { ricambi: [], ricambi_mancanti: answer === 'si' };
  }
  setButtonBusy(els.detSave, true, 'Salvataggio…');
  let applied = { done: [], failed: [] };
  try {
    let updated = await updateEsito(row, { stato: detail.stato, note, dettagli, descrizione, operatori: detail.operatori, esitoAt: detail.stato === 'effettuato' ? detail.esitoAt : null, foto: detail.foto, rimuoviFoto: detail.rimuovi, authorName: authorName(), extra: ricambiExtra });
    // Ricambi scelti: si scalano DOPO aver salvato l'esito (se qualcosa va storto l'intervento resta "Ricambi da indicare", mai prelievi doppi)
    if (selections.length) {
      applied = await applyRicambi(selections, { linea: row.linea, macchina: row.macchina, descrizione });
      try {
        updated = await updateRicambi(updated, { ricambi: applied.done, ricambiMancanti: applied.failed.length > 0 });
      } catch (err) {
        console.error(err);
        toastError('Ricambi scalati dal magazzino, ma non registrati sull\'intervento: controllali in Movimenti e NON ripetere il prelievo.', 9000);
      }
    }
    state.open = state.open.filter((r) => r.id !== updated.id);
    state.done = state.done.filter((r) => r.id !== updated.id);
    state.doneRecent = state.doneRecent.filter((r) => r.id !== updated.id);
    if (updated.stato === 'effettuato') {
      state.doneRecent.unshift(updated);
      state.doneRecent.sort((a, b) => new Date(b.esito_at) - new Date(a.esito_at));
      const k = dayKey(new Date(updated.esito_at));
      state.doneDays.add(k);
      // Se è stato eseguito nel giorno mostrato compare subito lì
      if (k === state.doneDay) state.done.push(updated);
      if (row.stato === 'effettuato') {
        feedback.confirmAction(); // era già effettuato: si è solo modificato qualcosa (titolo, note, orario…)
        toastSuccess('Intervento aggiornato.', 2500);
      } else {
        feedback.interventoDone();
        if (applied.failed.length) {
          toastError(`Intervento effettuato, ma ricambi NON scalati: ${applied.failed.map((f) => `${f.sel.product.codice_articolo} (${f.message})`).join(', ')}. Aprilo e tocca "Indica ricambi".`, 9000);
        } else if (ricambiExtra && !applied.done.length && ricambiExtra.ricambi_mancanti) {
          toastWarning('Intervento effettuato: ricambi da indicare.', 4000);
        } else {
          toastSuccess(applied.done.length ? `Intervento effettuato, ${applied.done.length} ${applied.done.length === 1 ? 'ricambio scalato' : 'ricambi scalati'} dal magazzino.` : 'Intervento effettuato.', 3500);
        }
      }
    } else {
      state.open.push(updated);
      state.open.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      if (row.stato === updated.stato) {
        feedback.confirmAction();
        toastSuccess('Intervento aggiornato.', 2500);
      } else {
        feedback.interventoReopen();
        toastSuccess(updated.stato === 'sospeso' ? 'Segnato da completare.' : 'Rimesso da effettuare.', 2500);
      }
    }
    closeOverlay(els.detModal);
    renderList();
    refreshDays(); // un giorno senza più interventi perde il pallino blu
  } catch (err) {
    console.error(err);
    feedback.errorAction();
    toastError('Aggiornamento non riuscito. Riprova.', 6000);
  } finally {
    setButtonBusy(els.detSave, false);
  }
}

async function removeDetail() {
  if (!detail) return;
  const { row } = detail;
  const ok = await confirmDialog({ title: 'Eliminare l\'intervento?', message: `"${row.descrizione}" su ${row.macchina} verrà cancellato con le sue foto.`, confirmLabel: 'Elimina', danger: true });
  if (!ok) return;
  try {
    await deleteIntervento(row);
    state.open = state.open.filter((r) => r.id !== row.id);
    state.done = state.done.filter((r) => r.id !== row.id);
    state.doneRecent = state.doneRecent.filter((r) => r.id !== row.id);
    closeOverlay(els.detModal);
    renderList();
    refreshDays();
    toastSuccess('Intervento eliminato.', 2500);
  } catch (err) {
    console.error(err);
    feedback.errorAction();
    toastError('Eliminazione non riuscita.');
  }
}
