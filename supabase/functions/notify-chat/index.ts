// notify-chat — push per un nuovo messaggio di chat. La chiama il trigger notify_chat() (header x-push-secret).
// Pubblicazione:  supabase functions deploy notify-chat --no-verify-jwt

import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const truncate = (text: string, max: number) => {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

Deno.serve(async (req: Request) => {
  if (req.method !== 'POST') return json({ error: 'Metodo non consentito' }, 405);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false },
  });

  const { data: cfgRows, error: cfgError } = await admin.from('push_config').select('key, value');
  if (cfgError || !cfgRows) return json({ error: 'Configurazione non disponibile' }, 500);
  const cfg: Record<string, string> = Object.fromEntries(cfgRows.map((r) => [r.key, r.value]));

  if (!cfg.webhook_secret || req.headers.get('x-push-secret') !== cfg.webhook_secret) {
    return json({ error: 'Non autorizzato' }, 401);
  }
  if (!cfg.vapid_public || !cfg.vapid_private || !cfg.vapid_subject) {
    return json({ error: 'Chiavi VAPID mancanti' }, 500);
  }

  const { message_id } = await req.json().catch(() => ({}));
  if (typeof message_id !== 'string') return json({ error: 'message_id mancante' }, 400);

  const { data: m } = await admin.from('chat_messages').select('*').eq('id', message_id).maybeSingle();
  if (!m) return json({ sent: 0 });
  const { data: c } = await admin.from('chat_conversations').select('kind, user_a, user_b').eq('id', m.conversation_id).maybeSingle();
  if (!c) return json({ sent: 0 });

  // Gruppo: tutti tranne chi scrive. Privata: solo l'altra persona.
  let query = admin.from('push_subscriptions').select('endpoint, p256dh, auth').eq('chat', true).neq('user_id', m.sender_id);
  if (c.kind === 'direct') query = query.in('user_id', [c.user_a, c.user_b]);
  const { data: subs, error } = await query;
  if (error) return json({ error: 'Abbonamenti non leggibili' }, 500);
  if (!subs?.length) return json({ sent: 0 });

  const who = (m.sender_name || '').trim() || 'Un collega';
  const payload = JSON.stringify({
    kind: 'chat',
    title: c.kind === 'group' ? `${who} · Tutti` : who,
    body: truncate(m.body, 140),
    tag: `chat-${m.conversation_id}`,
    id: m.conversation_id,
    url: `./?chat=${m.conversation_id}`,
  });
  webpush.setVapidDetails(cfg.vapid_subject, cfg.vapid_public, cfg.vapid_private);
  const results = await Promise.allSettled(
    subs.map(async (s) => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: 'high' }))
  );
  const gone = subs.filter((_, i) => {
    const r = results[i];
    return r.status === 'rejected' && [404, 410].includes(r.reason?.statusCode);
  });
  if (gone.length) await admin.from('push_subscriptions').delete().in('endpoint', gone.map((s) => s.endpoint));
  return json({ sent: results.filter((r) => r.status === 'fulfilled').length });
});
