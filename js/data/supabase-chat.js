// =============================================================
// supabase-chat.js — Chat istantanea (privata e di gruppo): accesso ai dati
// =============================================================
// Tutto passa dalle funzioni del database (chat_*): controllano che si faccia parte della conversazione.
// I messaggi nuovi arrivano in tempo reale; «sta scrivendo…» viaggia su un canale broadcast per conversazione
// (non passa dal database).

import { supabase } from './supabase-client.js';

async function rpc(name, args) {
  const { data, error } = await supabase.rpc(name, args);
  if (error) throw error;
  return data;
}

/** Le mie conversazioni (gruppo «Tutti» + private con messaggi), con ultimo messaggio e non letti */
export async function chatInbox() {
  return (await rpc('chat_inbox')) || [];
}

/** Tutti gli utenti registrati: { id, name, role } */
export async function chatUsers() {
  return (await rpc('chat_users')) || [];
}

/** Apre (o crea) la chat privata con un utente: id della conversazione */
export async function chatOpenDirect(otherId) {
  return rpc('chat_open_direct', { p_other: otherId });
}

/** Messaggi dal più recente; `before` = solo quelli precedenti a quell'istante (ISO) */
export async function chatMessagesList(conversationId, { before = null, limit = 40 } = {}) {
  return (await rpc('chat_messages_list', { p_conv: conversationId, p_before: before, p_limit: limit })) || [];
}

/** Invia un messaggio; `clientId` evita i doppioni se l'invio viene ripetuto */
export async function chatSend(conversationId, body, clientId) {
  return rpc('chat_send', { p_conv: conversationId, p_body: body, p_client_id: clientId || null });
}

/** Elimina la chat solo per me (i messaggi restano agli altri) */
export async function chatClear(conversationId) {
  await rpc('chat_clear', { p_conv: conversationId });
}

export async function chatMarkRead(conversationId) {
  await rpc('chat_mark_read', { p_conv: conversationId });
}

/**
 * Tempo reale: ogni messaggio nuovo delle conversazioni di cui faccio parte. Ritorna la funzione che chiude il canale.
 * Se il realtime non è disponibile non succede nulla: chat.js ricontrolla periodicamente.
 */
export function chatSubscribe({ uid, onMessage }) {
  let channel = null;
  try {
    channel = supabase
      .channel(`chat-messages-${uid}`)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'chat_messages' }, (payload) => onMessage?.(payload.new))
      .subscribe();
  } catch (err) {
    console.warn('Chat in tempo reale non disponibile: i messaggi arrivano con il controllo periodico.', err);
  }
  return () => {
    try {
      if (channel) supabase.removeChannel(channel);
    } catch (err) {
      /* canale già chiuso */
    }
  };
}

/** Canale «sta scrivendo…» di una conversazione: { send(name), close() } */
export function chatTypingChannel(conversationId, uid, onTyping) {
  let channel = null;
  try {
    channel = supabase
      .channel(`chat-typing-${conversationId}`, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'typing' }, ({ payload }) => {
        if (payload?.uid && payload.uid !== uid) onTyping?.(payload);
      })
      .subscribe();
  } catch (err) {
    channel = null;
  }
  return {
    send(name) {
      try {
        channel?.send({ type: 'broadcast', event: 'typing', payload: { uid, name } });
      } catch (err) {
        /* non è essenziale */
      }
    },
    close() {
      try {
        if (channel) supabase.removeChannel(channel);
      } catch (err) {
        /* già chiuso */
      }
    },
  };
}
