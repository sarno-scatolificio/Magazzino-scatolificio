-- =============================================================
-- Micro social: destinatari degli avvisi = TUTTI (admin e operatori)
--   Prima (2026-12-18): chi ha fatto l'elemento + gli Admin.
--   Ora: chi ha fatto l'elemento + tutti i profili (admin e operatori), escluso chi reagisce o commenta.
--   Ogni operatore riceve quindi l'avviso in campanella e, se ha attivo «Reazioni e commenti» nelle Impostazioni,
--   anche la notifica push (l'edge function notify-social e il trigger notify_social non cambiano).
-- Sostituisce social_react() e social_comment() della migrazione 2026-12-18 (il testo è identico a quello in uso
-- nel database: cambia solo la selezione dei destinatari, tolto il filtro «role = admin»).
-- DA ESEGUIRE nel SQL Editor di Supabase (non ancora applicata al database). Per tornare a «solo Admin»: rimettere
--   where pr.role::text = 'admin'   nelle due selezioni dei destinatari.
-- =============================================================

create or replace function public.social_react(p_type text, p_id uuid, p_reaction text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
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
      -- destinatari: chi ha fatto l'elemento + tutti gli utenti, admin e operatori (senza duplicati e senza chi reagisce)
      for v_owner in
        select distinct d from (
          select unnest(coalesce(v_owners, '{}'::uuid[])) as d
          union
          select pr.id from public.profiles pr
        ) q
        where d is not null and d <> v_uid
      loop
        v_push := not exists (
          select 1 from public.social_notifications n
          where n.kind = 'reaction' and n.actor_id = v_uid and n.user_id = v_owner
            and n.target_type = p_type and n.target_id = p_id and n.created_at > now() - interval '1 minute' and n.push_wanted
        );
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
$function$;
revoke all on function public.social_react(text, uuid, text) from public, anon;
grant execute on function public.social_react(text, uuid, text) to authenticated;

create or replace function public.social_comment(p_type text, p_id uuid, p_body text)
returns public.social_comments
language plpgsql
security definer
set search_path = ''
as $function$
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

  -- destinatari: chi ha fatto l'elemento + tutti gli utenti, admin e operatori (senza duplicati e senza chi commenta)
  for v_dest in
    select distinct d from (
      select unnest(coalesce(v_owners, '{}'::uuid[])) as d
      union
      select pr.id from public.profiles pr
    ) q
    where d is not null and d <> v_uid
  loop
    insert into public.social_notifications (user_id, actor_id, actor_name, kind, target_type, target_id, target_label, snippet)
    values (v_dest, v_uid, v_name, 'comment', p_type, p_id, v_label, left(regexp_replace(v_body, '\s+', ' ', 'g'), 140));
  end loop;

  return v_row;
end;
$function$;
revoke all on function public.social_comment(text, uuid, text) from public, anon;
grant execute on function public.social_comment(text, uuid, text) to authenticated;
