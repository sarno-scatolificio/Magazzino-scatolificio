-- =============================================================
-- Micro social del reparto: REAZIONI e COMMENTI su depositi/prelievi e interventi,
-- con inbox delle attività e notifiche push.
-- DA ESEGUIRE una sola volta dal SQL Editor di Supabase (prima provarla su un progetto di prova).
-- =============================================================
--
-- COME FUNZIONA
--  1. Ogni utente può lasciare UNA reazione per elemento (👍 🔥 👏 🔧 ❤️ 😂 😮): toccare di nuovo la stessa la toglie,
--     toccarne un'altra la sostituisce. I commenti sono testo semplice (1-500 caratteri).
--  2. «Elemento» = un movimento (transactions.id, target_type 'movimento') oppure un intervento
--     (manutenzioni_soste.id, target_type 'intervento'). Non c'è una chiave esterna (due tabelle diverse):
--     due trigger tolgono reazioni, commenti e avvisi quando il movimento o l'intervento viene eliminato.
--  3. Reazioni e commenti si scrivono SOLO tramite le funzioni social_react() e social_comment()
--     (security definer): le tabelle sono in sola lettura per l'app (i commenti si possono eliminare:
--     l'autore o l'Admin). Il nome dell'autore viene copiato nella riga (come created_by_name degli interventi),
--     perché un operatore non può leggere i profili dei colleghi.
--  4. Chi riceve un avviso: per una reazione i «proprietari» dell'elemento (chi ha fatto il movimento; chi ha
--     annotato / chiuso l'intervento); per un commento i proprietari e chi ha già commentato lo stesso elemento.
--     L'autore dell'azione non riceve mai l'avviso. Gli avvisi stanno in social_notifications (inbox dell'app).
--  5. Push: se il destinatario ha un abbonamento con social = true, il trigger notify_social() chiama la edge function
--     «notify-social». Dalle 22 alle 7 (ora italiana) la push NON parte (l'avviso resta comunque nell'inbox).
--     Più reazioni dello stesso utente allo stesso elemento in meno di un minuto generano una sola push.
--  6. Aggiornamento in tempo reale: le tre tabelle sono nella publication supabase_realtime (l'app si aggiorna da sola;
--     se il realtime non fosse attivo l'app ricontrolla ogni 30 secondi).
--
-- DOPO L'ESECUZIONE
--  * pubblicare la edge function: supabase/functions/notify-social (verify_jwt = false, come le altre due);
--  * l'indirizzo della funzione è già inserito qui sotto in push_config ('function_url_social').

-- ---------- Preferenza «social» sugli abbonamenti push ----------
alter table public.push_subscriptions add column if not exists social boolean not null default true;

drop function if exists public.save_push_subscription(text, text, text, text, boolean, boolean);
create or replace function public.save_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null,
  p_interventi boolean default true, p_scorta boolean default false, p_social boolean default true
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
  insert into public.push_subscriptions (endpoint, user_id, p256dh, auth, user_agent, interventi, scorta, social)
  values (p_endpoint, auth.uid(), p_p256dh, p_auth, left(p_user_agent, 200), coalesce(p_interventi, true), coalesce(p_scorta, false), coalesce(p_social, true))
  on conflict (endpoint) do update
    set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, interventi = excluded.interventi, scorta = excluded.scorta,
        social = excluded.social, updated_at = now();
end;
$$;
revoke all on function public.save_push_subscription(text, text, text, text, boolean, boolean, boolean) from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text, boolean, boolean, boolean) to authenticated;

insert into public.push_config (key, value)
values ('function_url_social', 'https://ffbwazuikbqkikuybcyp.supabase.co/functions/v1/notify-social')
on conflict (key) do update set value = excluded.value;

-- ---------- Tabelle ----------
create table if not exists public.social_reactions (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (target_type in ('movimento', 'intervento')),
  target_id uuid not null,
  user_id uuid not null default auth.uid(),
  user_name text,
  reaction text not null check (reaction in ('like', 'fuoco', 'bravo', 'chiave', 'cuore', 'ride', 'wow')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (target_type, target_id, user_id)
);
create index if not exists social_reactions_target_idx on public.social_reactions (target_type, target_id);

create table if not exists public.social_comments (
  id uuid primary key default gen_random_uuid(),
  target_type text not null check (target_type in ('movimento', 'intervento')),
  target_id uuid not null,
  user_id uuid not null default auth.uid(),
  user_name text,
  body text not null check (char_length(btrim(body)) between 1 and 500),
  created_at timestamptz not null default now()
);
create index if not exists social_comments_target_idx on public.social_comments (target_type, target_id, created_at);

create table if not exists public.social_notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null,                       -- destinatario
  actor_id uuid not null,                      -- chi ha reagito / commentato
  actor_name text,
  kind text not null check (kind in ('reaction', 'comment')),
  target_type text not null check (target_type in ('movimento', 'intervento')),
  target_id uuid not null,
  target_label text,                           -- es. «Prelievo · 6204» oppure «Intervento · Saldatrice 2 — cambio rullo»
  reaction text,                               -- solo per kind = 'reaction'
  snippet text,                                -- solo per kind = 'comment' (primi 140 caratteri)
  push_wanted boolean not null default true,   -- false: avviso solo nell'inbox (reazione ripetuta in meno di un minuto)
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists social_notifications_user_idx on public.social_notifications (user_id, created_at desc);
create index if not exists social_notifications_unread_idx on public.social_notifications (user_id) where read_at is null;
create index if not exists social_notifications_target_idx on public.social_notifications (target_type, target_id);

-- ---------- Sicurezza (RLS) ----------
alter table public.social_reactions enable row level security;
alter table public.social_comments enable row level security;
alter table public.social_notifications enable row level security;

revoke all on table public.social_reactions from anon, authenticated;
revoke all on table public.social_comments from anon, authenticated;
revoke all on table public.social_notifications from anon, authenticated;
grant select on table public.social_reactions to authenticated;
grant select, delete on table public.social_comments to authenticated;
grant select on table public.social_notifications to authenticated;

drop policy if exists social_reactions_select on public.social_reactions;
create policy social_reactions_select on public.social_reactions as permissive for select to authenticated using (true);

drop policy if exists social_comments_select on public.social_comments;
create policy social_comments_select on public.social_comments as permissive for select to authenticated using (true);

-- un commento lo elimina chi l'ha scritto oppure un Admin
drop policy if exists social_comments_delete on public.social_comments;
create policy social_comments_delete on public.social_comments as permissive for delete to authenticated
  using (user_id = auth.uid() or public.current_user_role() = 'admin');

-- ognuno vede solo i propri avvisi
drop policy if exists social_notifications_select on public.social_notifications;
create policy social_notifications_select on public.social_notifications as permissive for select to authenticated
  using (user_id = auth.uid());

-- ---------- Informazioni sull'elemento (proprietari + etichetta) ----------
-- Ritorna zero righe se l'elemento non esiste.
create or replace function public.social_target_info(p_type text, p_id uuid)
returns table (owners uuid[], label text)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if p_type = 'movimento' then
    return query
      select array[t.user_id]::uuid[],
             (case t.tipo when 'deposito' then 'Deposito' else 'Prelievo' end) || ' · ' ||
             coalesce(nullif(btrim(case when p.categoria = 'pezzi_ricambio' then coalesce(p.punto_utilizzo_standard, p.descrizione) end), ''), p.codice_articolo, '—')
      from public.transactions t
      left join public.products p on p.id = t.product_id
      where t.id = p_id;
  elsif p_type = 'intervento' then
    return query
      select array_remove(array[m.created_by, m.esito_by], null)::uuid[],
             'Intervento · ' || coalesce(nullif(btrim(m.macchina), ''), 'Macchina') || ' — ' || left(regexp_replace(m.descrizione, '\s+', ' ', 'g'), 60)
      from public.manutenzioni_soste m
      where m.id = p_id;
  end if;
end;
$$;
revoke all on function public.social_target_info(text, uuid) from public, anon;
grant execute on function public.social_target_info(text, uuid) to authenticated;

-- ---------- Riepilogo per più elementi (liste) ----------
-- Ritorna solo gli elementi con almeno una reazione o un commento.
create or replace function public.social_summary(p_type text, p_ids uuid[])
returns table (target_id uuid, reactions jsonb, mine text, comments integer)
language sql
stable
set search_path = ''
as $$
  with ids as (select distinct unnest(p_ids[1:500]) as id),
  r as (
    select x.target_id, x.reaction, count(*)::int as n
    from public.social_reactions x
    where x.target_type = p_type and x.target_id in (select id from ids)
    group by x.target_id, x.reaction
  ),
  rj as (select r.target_id, jsonb_object_agg(r.reaction, r.n) as reactions from r group by r.target_id),
  m as (
    select x.target_id, x.reaction
    from public.social_reactions x
    where x.target_type = p_type and x.target_id in (select id from ids) and x.user_id = auth.uid()
  ),
  c as (
    select x.target_id, count(*)::int as n
    from public.social_comments x
    where x.target_type = p_type and x.target_id in (select id from ids)
    group by x.target_id
  )
  select ids.id, coalesce(rj.reactions, '{}'::jsonb), m.reaction, coalesce(c.n, 0)
  from ids
  left join rj on rj.target_id = ids.id
  left join m on m.target_id = ids.id
  left join c on c.target_id = ids.id
  where rj.target_id is not null or c.target_id is not null;
$$;
revoke all on function public.social_summary(text, uuid[]) from public, anon;
grant execute on function public.social_summary(text, uuid[]) to authenticated;

-- ---------- Reagire (p_reaction null = togliere la propria reazione) ----------
create or replace function public.social_react(p_type text, p_id uuid, p_reaction text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_owners uuid[];
  v_label text;
  v_prev text;
  v_owner uuid;
  v_push boolean;
  v_summary jsonb;
begin
  if v_uid is null then
    raise exception 'Utente non autenticato';
  end if;
  if p_type not in ('movimento', 'intervento') then
    raise exception 'Elemento non valido';
  end if;
  select i.owners, i.label into v_owners, v_label from public.social_target_info(p_type, p_id) i;
  if v_label is null then
    raise exception 'Elemento non trovato';
  end if;

  if coalesce(p_reaction, '') = '' then
    delete from public.social_reactions where target_type = p_type and target_id = p_id and user_id = v_uid;
    -- la reazione tolta non deve restare come avviso non letto
    delete from public.social_notifications
      where kind = 'reaction' and actor_id = v_uid and target_type = p_type and target_id = p_id and read_at is null;
  else
    select coalesce(nullif(btrim(full_name), ''), email) into v_name from public.profiles where id = v_uid;
    select reaction into v_prev from public.social_reactions where target_type = p_type and target_id = p_id and user_id = v_uid;
    insert into public.social_reactions (target_type, target_id, user_id, user_name, reaction)
    values (p_type, p_id, v_uid, v_name, p_reaction)
    on conflict (target_type, target_id, user_id) do update
      set reaction = excluded.reaction, user_name = excluded.user_name, updated_at = now();

    if v_prev is distinct from p_reaction then
      foreach v_owner in array coalesce(v_owners, '{}'::uuid[]) loop
        continue when v_owner = v_uid;
        -- una sola push al minuto per la stessa persona sullo stesso elemento
        v_push := not exists (
          select 1 from public.social_notifications n
          where n.kind = 'reaction' and n.actor_id = v_uid and n.user_id = v_owner
            and n.target_type = p_type and n.target_id = p_id and n.created_at > now() - interval '1 minute' and n.push_wanted
        );
        -- una sola riga non letta per autore ed elemento: la nuova sostituisce la precedente
        delete from public.social_notifications n
          where n.kind = 'reaction' and n.actor_id = v_uid and n.user_id = v_owner
            and n.target_type = p_type and n.target_id = p_id and n.read_at is null;
        insert into public.social_notifications (user_id, actor_id, actor_name, kind, target_type, target_id, target_label, reaction, push_wanted)
        values (v_owner, v_uid, v_name, 'reaction', p_type, p_id, v_label, p_reaction, v_push);
      end loop;
    end if;
  end if;

  select to_jsonb(s) into v_summary from public.social_summary(p_type, array[p_id]) s;
  return coalesce(v_summary, jsonb_build_object('target_id', p_id, 'reactions', '{}'::jsonb, 'mine', null, 'comments', 0));
end;
$$;
revoke all on function public.social_react(text, uuid, text) from public, anon;
grant execute on function public.social_react(text, uuid, text) to authenticated;

-- ---------- Commentare ----------
create or replace function public.social_comment(p_type text, p_id uuid, p_body text)
returns public.social_comments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
  v_name text;
  v_owners uuid[];
  v_label text;
  v_body text := btrim(coalesce(p_body, ''));
  v_row public.social_comments;
  v_dest uuid;
begin
  if v_uid is null then
    raise exception 'Utente non autenticato';
  end if;
  if p_type not in ('movimento', 'intervento') then
    raise exception 'Elemento non valido';
  end if;
  if char_length(v_body) < 1 or char_length(v_body) > 500 then
    raise exception 'Il commento deve avere da 1 a 500 caratteri';
  end if;
  select i.owners, i.label into v_owners, v_label from public.social_target_info(p_type, p_id) i;
  if v_label is null then
    raise exception 'Elemento non trovato';
  end if;
  select coalesce(nullif(btrim(full_name), ''), email) into v_name from public.profiles where id = v_uid;

  insert into public.social_comments (target_type, target_id, user_id, user_name, body)
  values (p_type, p_id, v_uid, v_name, v_body)
  returning * into v_row;

  -- destinatari: proprietari dell'elemento + chi ha già commentato (senza duplicati, senza l'autore)
  for v_dest in
    select distinct d from (
      select unnest(coalesce(v_owners, '{}'::uuid[])) as d
      union
      select c.user_id from public.social_comments c where c.target_type = p_type and c.target_id = p_id
    ) q
    where d is not null and d <> v_uid
  loop
    insert into public.social_notifications (user_id, actor_id, actor_name, kind, target_type, target_id, target_label, snippet)
    values (v_dest, v_uid, v_name, 'comment', p_type, p_id, v_label, left(regexp_replace(v_body, '\s+', ' ', 'g'), 140));
  end loop;

  return v_row;
end;
$$;
revoke all on function public.social_comment(text, uuid, text) from public, anon;
grant execute on function public.social_comment(text, uuid, text) to authenticated;

-- ---------- Segnare gli avvisi come letti ----------
--  * p_ids        : solo quelli indicati
--  * p_type+p_target : tutti quelli di un elemento (si apre la sua scheda)
--  * nessun parametro : tutti
create or replace function public.social_mark_read(p_ids uuid[] default null, p_type text default null, p_target uuid default null)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_n integer;
begin
  if auth.uid() is null then
    return 0;
  end if;
  update public.social_notifications n
     set read_at = now()
   where n.user_id = auth.uid() and n.read_at is null
     and (p_ids is null or n.id = any (p_ids))
     and (p_type is null or (n.target_type = p_type and n.target_id = p_target));
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.social_mark_read(uuid[], text, uuid) from public, anon;
grant execute on function public.social_mark_read(uuid[], text, uuid) to authenticated;

-- ---------- Pulizia quando un movimento o un intervento viene eliminato ----------
create or replace function public.social_cleanup_target()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_type text := case tg_table_name when 'transactions' then 'movimento' else 'intervento' end;
begin
  delete from public.social_reactions where target_type = v_type and target_id = old.id;
  delete from public.social_comments where target_type = v_type and target_id = old.id;
  delete from public.social_notifications where target_type = v_type and target_id = old.id;
  return null;
exception when others then
  return null; -- la pulizia non deve mai bloccare l'eliminazione
end;
$$;
revoke all on function public.social_cleanup_target() from public, anon, authenticated;

drop trigger if exists social_cleanup on public.transactions;
create trigger social_cleanup after delete on public.transactions
  for each row execute function public.social_cleanup_target();
drop trigger if exists social_cleanup on public.manutenzioni_soste;
create trigger social_cleanup after delete on public.manutenzioni_soste
  for each row execute function public.social_cleanup_target();

-- ---------- Push (edge function «notify-social») ----------
create or replace function public.notify_social()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_url text;
  v_secret text;
begin
  if not new.push_wanted or public.push_in_silenzio() then
    return null; -- solo inbox (di notte l'avviso resta in attesa nell'inbox)
  end if;
  if not exists (select 1 from public.push_subscriptions s where s.user_id = new.user_id and s.social) then
    return null;
  end if;
  select c.value into v_url from public.push_config c where c.key = 'function_url_social';
  select c.value into v_secret from public.push_config c where c.key = 'webhook_secret';
  if v_url is null or v_secret is null then
    return null;
  end if;
  perform net.http_post(
    url := v_url,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    body := jsonb_build_object('notification_ids', jsonb_build_array(new.id)),
    timeout_milliseconds := 5000
  );
  return null;
exception when others then
  return null; -- una notifica mancata non deve mai bloccare una reazione o un commento
end;
$$;
revoke all on function public.notify_social() from public, anon, authenticated;

drop trigger if exists notify_social on public.social_notifications;
create trigger notify_social after insert on public.social_notifications
  for each row execute function public.notify_social();

-- ---------- Tempo reale ----------
do $$
declare
  t text;
begin
  foreach t in array array['social_reactions', 'social_comments', 'social_notifications'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', t);
    exception when duplicate_object then
      null; -- già nella publication
    when undefined_object then
      raise notice 'Publication supabase_realtime non trovata: attivare il Realtime dal pannello Supabase (Database → Replication).';
    end;
  end loop;
end;
$$;
