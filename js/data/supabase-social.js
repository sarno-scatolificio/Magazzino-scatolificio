// =============================================================
// supabase-social.js — Micro social: reazioni, commenti e avvisi (inbox)
// =============================================================
// Reazioni e commenti si scrivono solo tramite le funzioni del database (social_react, social_comment):
// le tabelle sono in sola lettura per l'app. Migrazione: database/migrazioni/2026-12-15-social-reaction-commenti.sql

import { supabase } from './supabase-client.js';
import { demoAddComment, demoDeleteComment, demoLabel, demoListComments, demoListReactions, demoReact, demoSummaryRows, isDemoId } from './social-demo.js';
// Gli elementi del tour guidato (id «tour-…») sono dati di prova in memoria: mai sul database, mai avvisi ai colleghi.

/** Riepilogo (conteggi per reazione, la mia, n. commenti) di più elementi dello stesso tipo. Solo quelli con attività. */
export async function socialSummary(type, ids) {
  if (!ids?.length) return [];
  const demoRows = demoSummaryRows(ids);
  const realIds = ids.filter((id) => !isDemoId(id));
  if (!realIds.length) return demoRows;
  const { data, error } = await supabase.rpc('social_summary', { p_type: type, p_ids: realIds });
  if (error) throw error;
  return [...(data || []), ...demoRows];
}

/** Imposta (o toglie, con null) la mia reazione. Ritorna il riepilogo aggiornato dell'elemento. */
export async function socialReact(type, id, reaction) {
  if (isDemoId(id)) return demoReact(id, reaction || null);
  const { data, error } = await supabase.rpc('social_react', { p_type: type, p_id: id, p_reaction: reaction || null });
  if (error) throw error;
  return data || null;
}

/** Chi ha reagito (dal più recente) */
export async function socialListReactions(type, id) {
  if (isDemoId(id)) return demoListReactions(id);
  const { data, error } = await supabase
    .from('social_reactions')
    .select('id, user_id, user_name, reaction, created_at, updated_at')
    .eq('target_type', type)
    .eq('target_id', id)
    .order('updated_at', { ascending: false });
  if (error) throw error;
  return data || [];
}

/** Commenti (dal più vecchio al più recente) */
export async function socialListComments(type, id) {
  if (isDemoId(id)) return demoListComments(id);
  const { data, error } = await supabase
    .from('social_comments')
    .select('id, user_id, user_name, body, created_at')
    .eq('target_type', type)
    .eq('target_id', id)
    .order('created_at', { ascending: true })
    .limit(300);
  if (error) throw error;
  return data || [];
}

export async function socialAddComment(type, id, body) {
  if (isDemoId(id)) return demoAddComment(id, body);
  const { data, error } = await supabase.rpc('social_comment', { p_type: type, p_id: id, p_body: body });
  if (error) throw error;
  return data;
}

/** Elimina un commento (l'autore o un Admin: lo impone il database) */
export async function socialDeleteComment(id) {
  if (isDemoId(id)) return demoDeleteComment(id);
  const { error } = await supabase.from('social_comments').delete().eq('id', id);
  if (error) throw error;
}

/** Etichetta dell'elemento (es. «Prelievo · 6204»). Ritorna null se non esiste più. */
export async function socialTargetLabel(type, id) {
  if (isDemoId(id)) return demoLabel(id);
  const { data, error } = await supabase.rpc('social_target_info', { p_type: type, p_id: id });
  if (error) throw error;
  return data?.[0]?.label || null;
}

const NOTIF_COLS = 'id, actor_id, actor_name, kind, target_type, target_id, target_label, reaction, snippet, created_at, read_at';

/** Ultimi avvisi per me (inbox) */
export async function socialListNotifications({ limit = 50 } = {}) {
  const { data, error } = await supabase.from('social_notifications').select(NOTIF_COLS).order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return data || [];
}

/** Avvisi arrivati dopo un certo istante (controllo periodico di riserva al tempo reale) */
export async function socialNotificationsSince(iso) {
  const { data, error } = await supabase.from('social_notifications').select(NOTIF_COLS).gt('created_at', iso).order('created_at', { ascending: true }).limit(30);
  if (error) throw error;
  return data || [];
}

export async function socialUnreadCount() {
  const { count, error } = await supabase.from('social_notifications').select('id', { count: 'exact', head: true }).is('read_at', null);
  if (error) throw error;
  return count || 0;
}

/** Segna come letti: ids = solo quelli indicati; { type, target } = tutti quelli di un elemento; nessun argomento = tutti */
export async function socialMarkRead({ ids = null, type = null, target = null } = {}) {
  if (isDemoId(target)) return;
  const { error } = await supabase.rpc('social_mark_read', { p_ids: ids, p_type: type, p_target: target });
  if (error) throw error;
}

/**
 * Tempo reale: avvisi nuovi per me e qualunque cambiamento a reazioni/commenti.
 * Ritorna la funzione che chiude i canali. Se il realtime non è disponibile (CSP, publication) non succede nulla:
 * il controllo periodico di social.js copre comunque.
 */
export function socialSubscribe({ uid, onNotification, onChange }) {
  const channels = [];
  try {
    const mine = supabase
      .channel(`social-notif-${uid}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'social_notifications', filter: `user_id=eq.${uid}` }, (payload) => onNotification?.(payload.new))
      .subscribe();
    channels.push(mine);
    const feed = supabase
      .channel(`social-feed-${uid}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'social_reactions' }, () => onChange?.())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'social_comments' }, () => onChange?.())
      .subscribe();
    channels.push(feed);
  } catch (err) {
    console.warn('Tempo reale non disponibile: le novità arrivano con il controllo periodico.', err);
  }
  return () => {
    for (const ch of channels) {
      try {
        supabase.removeChannel(ch);
      } catch (err) {
        /* canale già chiuso */
      }
    }
  };
}
