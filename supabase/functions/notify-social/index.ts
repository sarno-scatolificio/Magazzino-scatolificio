// =============================================================
// notify-social — Edge Function (Supabase)
// =============================================================
// La chiama il database: il trigger notify_social() subito dopo l'inserimento di un avviso in social_notifications
// (qualcuno ha reagito o ha commentato un tuo movimento / intervento, o una discussione a cui partecipi).
// Invia una notifica push ai dispositivi del DESTINATARIO che hanno attivo «Reazioni e commenti».
// Non è chiamabile dall'app: si autentica con il segreto condiviso (header x-push-secret) salvato in push_config,
// per questo verify_jwt è false (come le altre edge function). Chiavi VAPID e segreto stanno in push_config.
//
// Pubblicazione:  supabase functions deploy notify-social --no-verify-jwt
// (oppure dal pannello Supabase → Edge Functions → Deploy a new function, incollando questo file)

import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const truncate = (text: string, max: number) => {
  const t = (text || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

// Le stesse reazioni dell'app (js/features/social/social-config.js)
const EMOJI: Record<string, string> = {
  like: '👍',
  fuoco: '🔥',
  bravo: '👏',
  chiave: '🔧',
  cuore: '❤️',
  ride: '😂',
  wow: '😮',
};
const VERB: Record<string, string> = {
  like: 'ha messo mi piace',
  fuoco: 'ha reagito con il fuoco',
  bravo: 'ti fa i complimenti',
  chiave: 'ha reagito con la chiave inglese',
  cuore: 'ha messo un cuore',
  ride: 'ha riso',
  wow: 'è rimasto a bocca aperta',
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

  let ids: string[] = [];
  try {
    const body = await req.json();
    ids = Array.isArray(body?.notification_ids) ? body.notification_ids : body?.notification_id ? [body.notification_id] : [];
  } catch {
    return json({ error: 'Richiesta non valida' }, 400);
  }
  ids = [...new Set(ids.filter((id) => typeof id === 'string'))].slice(0, 50);
  if (ids.length === 0) return json({ error: 'notification_ids mancante' }, 400);

  const { data: rows, error: rowsError } = await admin
    .from('social_notifications')
    .select('id, user_id, actor_name, kind, target_type, target_id, target_label, reaction, snippet, created_at')
    .in('id', ids);
  if (rowsError) return json({ error: 'Avvisi non leggibili' }, 500);
  if (!rows || rows.length === 0) return json({ sent: 0, motivo: 'nessun avviso' });

  const userIds = [...new Set(rows.map((r) => r.user_id))];
  const { data: subs, error: subsError } = await admin
    .from('push_subscriptions')
    .select('endpoint, user_id, p256dh, auth')
    .in('user_id', userIds)
    .eq('social', true); // solo chi ha attivo «Reazioni e commenti»
  if (subsError) return json({ error: 'Abbonamenti non leggibili' }, 500);
  if (!subs || subs.length === 0) return json({ sent: 0, motivo: 'nessun abbonato' });

  webpush.setVapidDetails(cfg.vapid_subject, cfg.vapid_public, cfg.vapid_private);

  const jobs: { endpoint: string; promise: Promise<unknown> }[] = [];
  for (const n of rows) {
    const who = (n.actor_name || '').trim() || 'Un collega';
    const label = truncate(n.target_label || '', 80);
    const payload =
      n.kind === 'reaction'
        ? JSON.stringify({
            kind: 'social',
            title: `${EMOJI[n.reaction] || '👍'} ${who} ${VERB[n.reaction] || 'ha reagito'}`,
            body: label,
            tag: `social-${n.target_type}-${n.target_id}`,
            id: n.target_id,
            target: n.target_type,
            reaction: n.reaction,
            url: `./?social=${n.target_type}:${n.target_id}`,
          })
        : JSON.stringify({
            kind: 'social',
            title: `💬 ${who} ha commentato`,
            body: `${label}\n“${truncate(n.snippet || '', 120)}”`,
            tag: `social-${n.target_type}-${n.target_id}`,
            id: n.target_id,
            target: n.target_type,
            reaction: null,
            url: `./?social=${n.target_type}:${n.target_id}`,
          });
    for (const s of subs) {
      if (s.user_id !== n.user_id) continue;
      jobs.push({
        endpoint: s.endpoint,
        // Promise.resolve().then(...): un abbonamento non valido fa fallire solo il suo invio, non tutti gli altri
        promise: Promise.resolve().then(() =>
          webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, {
            TTL: 60 * 60 * 24,
            urgency: 'normal',
          })
        ),
      });
    }
  }
  if (jobs.length === 0) return json({ sent: 0, motivo: 'nessun destinatario' });

  const results = await Promise.allSettled(jobs.map((j) => j.promise));

  // Abbonamenti scaduti o revocati (404/410): si tolgono, non servono più
  const gone = new Set<string>();
  results.forEach((r, i) => {
    if (r.status === 'rejected') {
      const code = (r.reason as { statusCode?: number })?.statusCode;
      if (code === 404 || code === 410) gone.add(jobs[i].endpoint);
    }
  });
  if (gone.size > 0) await admin.from('push_subscriptions').delete().in('endpoint', [...gone]);

  const sent = results.filter((r) => r.status === 'fulfilled').length;
  return json({ avvisi: rows.length, sent, falliti: results.length - sent, rimossi: gone.size });
});
