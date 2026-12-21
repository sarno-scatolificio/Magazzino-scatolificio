-- =============================================================
-- Chat istantanea: private (1 a 1) e di gruppo («Tutti»: tutti gli utenti registrati)
-- =============================================================
--   • chat_conversations: una chat di gruppo «Tutti» (creata qui sotto) + una conversazione privata per ogni coppia di utenti.
--   • chat_messages: i messaggi (testo, 1–2000 caratteri). Arrivano in tempo reale (Supabase Realtime, RLS applicata).
--   • chat_reads: fino a quando ognuno ha letto ogni conversazione (serve ai numerini dei non letti).
--   Le tabelle si leggono solo se si fa parte della conversazione (le private le vedono SOLO i due interessati, nessun admin);
--   si scrive soltanto con le funzioni qui sotto (nessun inserimento diretto).
-- Idempotente: si può rieseguire senza danni.
-- =============================================================

create table if not exists public.chat_conversations (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('group', 'direct')),
  title text,
  user_a uuid references public.profiles (id) on delete cascade,
  user_b uuid references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  last_message_at timestamptz,
  last_message_preview text,
  last_sender_id uuid,
  last_sender_name text,
  constraint chat_conv_shape check (
    (kind = 'group' and user_a is null and user_b is null)
    or (kind = 'direct' and user_a is not null and user_b is not null and user_a < user_b)
  )
);
create unique index if not exists chat_conv_pair_uq on public.chat_conversations (user_a, user_b) where kind = 'direct';
create unique index if not exists chat_conv_one_group_uq on public.chat_conversations (kind) where kind = 'group';

create table if not exists public.chat_messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.chat_conversations (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  sender_name text,
  body text not null check (char_length(btrim(body)) between 1 and 2000),
  client_id text,
  created_at timestamptz not null default now()
);
create index if not exists chat_messages_conv_created_idx on public.chat_messages (conversation_id, created_at desc);
create unique index if not exists chat_messages_client_uq on public.chat_messages (sender_id, client_id) where client_id is not null;

create table if not exists public.chat_reads (
  conversation_id uuid not null references public.chat_conversations (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  last_read_at timestamptz not null default now(),
  primary key (conversation_id, user_id)
);

-- La chat di gruppo «Tutti» (una sola, ne fanno parte tutti gli utenti registrati)
insert into public.chat_conversations (kind, title)
select 'group', 'Tutti'
where not exists (select 1 from public.chat_conversations where kind = 'group');

-- Fa parte della conversazione? (gruppo: ogni utente registrato; privata: i due interessati)
create or replace function public.chat_is_member(p_conv uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select auth.uid() is not null
    and exists (select 1 from public.profiles me where me.id = auth.uid())
    and exists (
      select 1 from public.chat_conversations c
      where c.id = p_conv and (c.kind = 'group' or auth.uid() in (c.user_a, c.user_b))
    );
$function$;
revoke all on function public.chat_is_member(uuid) from public, anon;
grant execute on function public.chat_is_member(uuid) to authenticated;

alter table public.chat_conversations enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_reads enable row level security;

drop policy if exists chat_conversations_select on public.chat_conversations;
create policy chat_conversations_select on public.chat_conversations for select to authenticated using (public.chat_is_member(id));
drop policy if exists chat_messages_select on public.chat_messages;
create policy chat_messages_select on public.chat_messages for select to authenticated using (public.chat_is_member(conversation_id));
drop policy if exists chat_reads_select on public.chat_reads;
create policy chat_reads_select on public.chat_reads for select to authenticated using (user_id = auth.uid());

-- Nessuna scrittura diretta: solo le funzioni qui sotto
revoke all on public.chat_conversations, public.chat_messages, public.chat_reads from anon;
revoke insert, update, delete, truncate on public.chat_conversations, public.chat_messages, public.chat_reads from authenticated;
grant select on public.chat_conversations, public.chat_messages, public.chat_reads to authenticated;

-- Tutti gli utenti registrati (per iniziare una chat privata)
create or replace function public.chat_users()
returns table (id uuid, name text, role text)
language sql
stable
security definer
set search_path = ''
as $function$
  select p.id, coalesce(nullif(btrim(p.full_name), ''), p.email) as name, p.role::text as role
  from public.profiles p
  where exists (select 1 from public.profiles me where me.id = auth.uid())
  order by lower(coalesce(nullif(btrim(p.full_name), ''), p.email));
$function$;
revoke all on function public.chat_users() from public, anon;
grant execute on function public.chat_users() to authenticated;

-- Elenco delle mie conversazioni, con ultimo messaggio e numero di non letti
-- (le private senza messaggi non compaiono; i messaggi precedenti alla mia registrazione non contano come non letti)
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
    c.last_message_at,
    c.last_message_preview,
    c.last_sender_id,
    c.last_sender_name,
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
    and (c.kind = 'group' or c.last_message_at is not null)
  order by coalesce(c.last_message_at, c.created_at) desc;
$function$;
revoke all on function public.chat_inbox() from public, anon;
grant execute on function public.chat_inbox() to authenticated;

-- Messaggi di una conversazione, dal più recente (p_before = solo quelli precedenti a quell'istante, per caricare i più vecchi)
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
    order by m.created_at desc
    limit least(greatest(coalesce(p_limit, 40), 1), 100);
end;
$function$;
revoke all on function public.chat_messages_list(uuid, timestamptz, integer) from public, anon;
grant execute on function public.chat_messages_list(uuid, timestamptz, integer) to authenticated;

-- Invia un messaggio (p_client_id = id generato dal telefono: un invio ripetuto non crea doppioni)
create or replace function public.chat_send(p_conv uuid, p_body text, p_client_id text default null)
returns public.chat_messages
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_body text := btrim(coalesce(p_body, ''));
  v_row public.chat_messages;
begin
  if v_uid is null then
    raise exception 'Utente non autenticato';
  end if;
  if not public.chat_is_member(p_conv) then
    raise exception 'Chat non trovata';
  end if;
  if char_length(v_body) < 1 or char_length(v_body) > 2000 then
    raise exception 'Il messaggio deve avere da 1 a 2000 caratteri';
  end if;
  select coalesce(nullif(btrim(full_name), ''), email) into v_name from public.profiles where id = v_uid;

  insert into public.chat_messages (conversation_id, sender_id, sender_name, body, client_id)
  values (p_conv, v_uid, v_name, v_body, nullif(p_client_id, ''))
  on conflict (sender_id, client_id) where client_id is not null do nothing
  returning * into v_row;

  if v_row.id is null then
    -- invio ripetuto (rete incerta): si restituisce il messaggio già salvato
    select * into v_row from public.chat_messages where sender_id = v_uid and client_id = p_client_id;
    return v_row;
  end if;

  update public.chat_conversations
    set last_message_at = v_row.created_at,
        last_message_preview = left(regexp_replace(v_body, '\s+', ' ', 'g'), 120),
        last_sender_id = v_uid,
        last_sender_name = v_name
    where id = p_conv;

  insert into public.chat_reads (conversation_id, user_id, last_read_at)
  values (p_conv, v_uid, v_row.created_at)
  on conflict (conversation_id, user_id) do update
    set last_read_at = greatest(public.chat_reads.last_read_at, excluded.last_read_at);

  return v_row;
end;
$function$;
revoke all on function public.chat_send(uuid, text, text) from public, anon;
grant execute on function public.chat_send(uuid, text, text) to authenticated;

-- Segna la conversazione come letta (da adesso)
create or replace function public.chat_mark_read(p_conv uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if auth.uid() is null or not public.chat_is_member(p_conv) then
    return;
  end if;
  insert into public.chat_reads (conversation_id, user_id, last_read_at)
  values (p_conv, auth.uid(), now())
  on conflict (conversation_id, user_id) do update
    set last_read_at = greatest(public.chat_reads.last_read_at, now());
end;
$function$;
revoke all on function public.chat_mark_read(uuid) from public, anon;
grant execute on function public.chat_mark_read(uuid) to authenticated;

-- Apre (o crea) la chat privata con un altro utente: restituisce l'id della conversazione
create or replace function public.chat_open_direct(p_other uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_uid uuid := auth.uid();
  v_a uuid;
  v_b uuid;
  v_id uuid;
begin
  if v_uid is null then
    raise exception 'Utente non autenticato';
  end if;
  if p_other is null or p_other = v_uid then
    raise exception 'Destinatario non valido';
  end if;
  if not exists (select 1 from public.profiles where id = p_other) then
    raise exception 'Utente non trovato';
  end if;
  v_a := least(v_uid, p_other);
  v_b := greatest(v_uid, p_other);
  select id into v_id from public.chat_conversations where kind = 'direct' and user_a = v_a and user_b = v_b;
  if v_id is null then
    insert into public.chat_conversations (kind, user_a, user_b) values ('direct', v_a, v_b)
    on conflict (user_a, user_b) where kind = 'direct' do nothing
    returning id into v_id;
    if v_id is null then
      select id into v_id from public.chat_conversations where kind = 'direct' and user_a = v_a and user_b = v_b;
    end if;
  end if;
  return v_id;
end;
$function$;
revoke all on function public.chat_open_direct(uuid) from public, anon;
grant execute on function public.chat_open_direct(uuid) to authenticated;

-- Tempo reale: i messaggi nuovi arrivano ai telefoni (Realtime applica le regole di lettura sopra)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_messages'
     ) then
    alter publication supabase_realtime add table public.chat_messages;
  end if;
end
$$;
