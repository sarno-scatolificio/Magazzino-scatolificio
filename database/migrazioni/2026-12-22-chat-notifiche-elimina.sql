-- Chat: notifiche push ed eliminazione (solo per chi elimina). Eseguire DOPO 2026-12-21. Idempotente.
-- Serve anche pubblicare la edge function «notify-chat» (verify_jwt = false).
alter table public.push_subscriptions add column if not exists chat boolean not null default true;
alter table public.chat_reads add column if not exists cleared_at timestamptz;

drop function if exists public.save_push_subscription(text, text, text, text, boolean, boolean, boolean);
create or replace function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null,
  p_interventi boolean default true, p_scorta boolean default false, p_social boolean default true, p_chat boolean default true
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Utente non autenticato';
  end if;
  if coalesce(p_endpoint, '') = '' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'Abbonamento non valido';
  end if;
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, user_agent, interventi, scorta, social, chat)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, left(p_user_agent, 200), coalesce(p_interventi, true), coalesce(p_scorta, false), coalesce(p_social, true), coalesce(p_chat, true))
  on conflict (endpoint) do update
    set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, interventi = excluded.interventi, scorta = excluded.scorta,
        social = excluded.social, chat = excluded.chat, updated_at = now();
end;
$$;
revoke all on function public.save_push_subscription(text, text, text, text, boolean, boolean, boolean, boolean) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text, boolean, boolean, boolean, boolean) to authenticated;

create or replace function public.chat_inbox()
returns table (
  conversation_id uuid, kind text, title text, other_id uuid, other_name text,
  last_message_at timestamptz, last_preview text, last_sender_id uuid, last_sender_name text, unread integer
)
language sql
stable
security definer
set search_path = ''
as $function$
  select
    c.id,
    c.kind,
    case when c.kind = 'group' then coalesce(c.title, 'Tutti') end,
    o.id,
    coalesce(nullif(btrim(o.full_name), ''), o.email),
    case when (c.last_message_at <= coalesce((select r.cleared_at from public.chat_reads r where r.conversation_id = c.id and r.user_id = me.id), '-infinity'::timestamptz)) then null else c.last_message_at end,
    case when (c.last_message_at <= coalesce((select r.cleared_at from public.chat_reads r where r.conversation_id = c.id and r.user_id = me.id), '-infinity'::timestamptz)) then null else c.last_message_preview end,
    case when (c.last_message_at <= coalesce((select r.cleared_at from public.chat_reads r where r.conversation_id = c.id and r.user_id = me.id), '-infinity'::timestamptz)) then null else c.last_sender_id end,
    case when (c.last_message_at <= coalesce((select r.cleared_at from public.chat_reads r where r.conversation_id = c.id and r.user_id = me.id), '-infinity'::timestamptz)) then null else c.last_sender_name end,
    (
      select count(*)::int from public.chat_messages m
      where m.conversation_id = c.id
        and m.sender_id <> me.id
        and m.created_at > greatest(
          me.created_at,
          coalesce((select r.last_read_at from public.chat_reads r where r.conversation_id = c.id and r.user_id = me.id), '-infinity'::timestamptz)
        )
    )
  from public.profiles me
  join public.chat_conversations c on (c.kind = 'group' or me.id in (c.user_a, c.user_b))
  left join public.profiles o on (c.kind = 'direct' and o.id = case when c.user_a = me.id then c.user_b else c.user_a end)
  where me.id = auth.uid()
    and (c.kind = 'group' or c.last_message_at > coalesce((select r.cleared_at from public.chat_reads r where r.conversation_id = c.id and r.user_id = me.id), '-infinity'::timestamptz))
  order by coalesce(c.last_message_at, c.created_at) desc;
$function$;

create or replace function public.chat_messages_list(p_conv uuid, p_before timestamptz default null, p_limit integer default 40)
returns setof public.chat_messages
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if not public.chat_is_member(p_conv) then
    raise exception 'Chat non trovata';
  end if;
  return query
    select m.* from public.chat_messages m
    where m.conversation_id = p_conv and (p_before is null or m.created_at < p_before)
      and m.created_at > coalesce((select r.cleared_at from public.chat_reads r where r.conversation_id = p_conv and r.user_id = auth.uid()), '-infinity'::timestamptz)
    order by m.created_at desc
    limit least(greatest(coalesce(p_limit, 40), 1), 100);
end;
$function$;

create or replace function public.chat_clear(p_conv uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not public.chat_is_member(p_conv) then raise exception 'Chat non trovata'; end if;
  insert into public.chat_reads (conversation_id, user_id, last_read_at, cleared_at)
  values (p_conv, auth.uid(), now(), now())
  on conflict (conversation_id, user_id) do update set last_read_at = now(), cleared_at = now();
end;
$$;
revoke all on function public.chat_clear(uuid) from public, anon;
grant execute on function public.chat_clear(uuid) to authenticated;

insert into public.push_config (key, value)
values ('function_url_chat', 'https://ffbwazuikbqkikuybcyp.supabase.co/functions/v1/notify-chat')
on conflict (key) do update set value = excluded.value;

create or replace function public.notify_chat()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_url text;
  v_secret text;
begin
  if public.push_in_silenzio() then return null; end if;
  select value into v_url from public.push_config where key = 'function_url_chat';
  select value into v_secret from public.push_config where key = 'webhook_secret';
  if v_url is null or v_secret is null then return null; end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    body := jsonb_build_object('message_id', new.id),
    timeout_milliseconds := 5000
  );
  return null;
exception when others then
  return null; -- una notifica mancata non blocca mai il messaggio
end;
$$;
revoke all on function public.notify_chat() from public, anon, authenticated;
drop trigger if exists notify_chat on public.chat_messages;
create trigger notify_chat after insert on public.chat_messages
  for each row execute function public.notify_chat();
