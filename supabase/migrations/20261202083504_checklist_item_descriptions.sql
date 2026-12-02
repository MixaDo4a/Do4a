alter table public.store_checklist_item_settings
  add column custom_description text;

alter table public.checklist_submission_items
  add column description_snapshot text;

drop function public.add_store_checklist_item(uuid, uuid, text, numeric, numeric);

create function public.add_store_checklist_item(
  p_store_id uuid,
  p_template_id uuid,
  p_title text,
  p_description text,
  p_weight_padawan numeric,
  p_weight_experienced numeric
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_item_id uuid;
  v_sort_order integer;
begin
  if (select auth.uid()) is null
    or not (
      (select app_private.current_user_has_role('store_manager'))
      or (select app_private.current_user_has_role('super_admin'))
      or (select app_private.current_user_has_role('developer'))
    )
    or not (select app_private.current_user_can_access_store(p_store_id))
  then
    raise exception 'Not authorized to edit this store checklist';
  end if;

  if not exists (
    select 1 from public.checklist_templates
    where id = p_template_id and is_active
  ) then
    raise exception 'Active checklist template not found';
  end if;

  if nullif(btrim(p_title), '') is null or length(btrim(p_title)) > 200
    or length(coalesce(p_description, '')) > 2000
    or p_weight_padawan is null or p_weight_experienced is null
    or p_weight_padawan < 0 or p_weight_experienced < 0
    or p_weight_padawan > 999999999999.99
    or p_weight_experienced > 999999999999.99
  then
    raise exception 'Invalid checklist item';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_store_id::text, 0));
  select coalesce(max(sort_order), -1) + 1 into v_sort_order
  from public.checklist_items
  where template_id = p_template_id
    and (store_id is null or store_id = p_store_id);

  insert into public.checklist_items (template_id, store_id, title, sort_order)
  values (p_template_id, p_store_id, btrim(p_title), v_sort_order)
  returning id into v_item_id;

  insert into public.store_checklist_item_settings (
    store_id, item_id, is_enabled, custom_title, custom_description,
    weight_padawan, weight_experienced, created_by, updated_by
  ) values (
    p_store_id, v_item_id, true, null, nullif(btrim(coalesce(p_description, '')), ''),
    round(p_weight_padawan, 2), round(p_weight_experienced, 2),
    (select auth.uid()), (select auth.uid())
  );

  return v_item_id;
end;
$$;

revoke all on function public.add_store_checklist_item(uuid, uuid, text, text, numeric, numeric) from public, anon;
grant execute on function public.add_store_checklist_item(uuid, uuid, text, text, numeric, numeric) to authenticated;
