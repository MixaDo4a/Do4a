create or replace function public.recalculate_confirmed_shift_hours(
  p_period_month date,
  p_store_id uuid,
  p_reason text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_row record;
  v_updated public.shift_work_times%rowtype;
  v_previous jsonb;
  v_hours numeric;
  v_reason text := trim(coalesce(p_reason, ''));
  v_count integer := 0;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if not (app_private.current_user_has_role('super_admin')
    or app_private.current_user_has_role('developer')) then
    raise exception 'Only a super administrator or developer can recalculate historical work hours';
  end if;
  if p_period_month is null or date_trunc('month', p_period_month)::date <> p_period_month then
    raise exception 'The payroll period must be the first day of a month';
  end if;
  if p_store_id is null or length(v_reason) < 3 or length(v_reason) > 500 then
    raise exception 'A store and a reason are required';
  end if;

  for v_row in
    select wt.participant_id, wt.started_at, wt.ended_at, to_jsonb(wt) as previous_value,
      s.shift_date, st.timezone, st.workday_start_time, st.workday_end_time
    from public.shift_work_times wt
    join public.shift_participants sp on sp.id = wt.participant_id
    join public.shifts s on s.id = sp.shift_id
    join public.stores st on st.id = s.store_id
    where s.store_id = p_store_id
      and s.shift_date >= p_period_month
      and s.shift_date < (p_period_month + interval '1 month')::date
      and s.status in ('closed', 'auto_closed')
      and wt.confirmed_at is not null
      and wt.started_at is not null
      and wt.ended_at is not null
      and st.timezone is not null
      and st.workday_start_time is not null
      and st.workday_end_time is not null
      and (wt.store_timezone is distinct from st.timezone
        or wt.workday_start_time is distinct from st.workday_start_time
        or wt.workday_end_time is distinct from st.workday_end_time)
    order by s.shift_date, wt.participant_id
    for update of wt
  loop
    v_hours := app_private.calculate_shift_work_hours(
      v_row.started_at,
      v_row.ended_at,
      v_row.shift_date,
      v_row.timezone,
      v_row.workday_start_time,
      v_row.workday_end_time
    );

    update public.shift_work_times
    set paid_hours = v_hours,
      store_timezone = v_row.timezone,
      workday_start_time = v_row.workday_start_time,
      workday_end_time = v_row.workday_end_time,
      corrected_at = clock_timestamp(),
      corrected_by = auth.uid(),
      correction_reason = v_reason,
      updated_at = clock_timestamp()
    where participant_id = v_row.participant_id
    returning * into v_updated;

    insert into public.shift_work_time_audit(participant_id, changed_by, previous_value, next_value, reason)
    values (v_row.participant_id, auth.uid(), v_row.previous_value, to_jsonb(v_updated), v_reason);
    v_count := v_count + 1;
  end loop;

  return v_count;
end;
$$;

revoke all on function public.recalculate_confirmed_shift_hours(date, uuid, text) from public, anon;
grant execute on function public.recalculate_confirmed_shift_hours(date, uuid, text) to authenticated;
