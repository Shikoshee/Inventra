-- =====================================================================
-- Inventra 09: changes made without internet
--
-- When a device is offline, product, stock and payment changes are kept on
-- the device and sent later. Each change carries its own id, and this
-- function remembers the ids it has already done, so a change is never
-- applied twice, even if the connection drops just as it is being sent.
-- (Sales already have this through their client_id.)
-- Safe to run more than once.
-- =====================================================================

create table if not exists public.client_ops (
  id          uuid primary key,
  business_id bigint,
  user_id     uuid not null,
  fn          text not null,
  result      jsonb,
  created_at  timestamptz not null default now()
);
alter table public.client_ops enable row level security;      -- no policies: only reachable through run_client_op
revoke all on public.client_ops from anon, authenticated;
create index if not exists client_ops_created_idx on public.client_ops (created_at);

create or replace function public.run_client_op(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_id   uuid  := (p->>'id')::uuid;
  v_fn   text  := p->>'fn';
  a      jsonb := coalesce(p->'args', '{}'::jsonb);
  v_res  jsonb;
  v_done record;
begin
  if auth.uid() is null then raise exception 'Not signed in'; end if;
  if v_id is null then raise exception 'Missing change id'; end if;

  insert into public.client_ops (id, business_id, user_id, fn)
  values (v_id, public.inv_business(), auth.uid(), v_fn)
  on conflict (id) do nothing;
  if not found then
    -- already done: hand back what it returned the first time
    select * into v_done from public.client_ops where id = v_id;
    if v_done.user_id <> auth.uid() then raise exception 'Change id already used'; end if;
    return coalesce(v_done.result, '{}'::jsonb) || jsonb_build_object('replayed', true);
  end if;

  case v_fn
    when 'save_product'  then v_res := public.save_product(a->'p');
    when 'receive_stock' then v_res := public.receive_stock(a->'p');
    when 'adjust_stock'  then v_res := public.adjust_stock((a->>'p_branch')::bigint, (a->>'p_product')::bigint,
                                                          (a->>'p_new_qty')::numeric, a->>'p_reason');
    when 'archive_product' then perform public.archive_product((a->>'p_product')::bigint); v_res := '{}'::jsonb;
    when 'record_payment' then v_res := public.record_payment((a->>'p_sale')::bigint, (a->>'p_amount')::numeric,
                                                             a->>'p_method', a->>'p_reference', (a->>'p_batch')::uuid);
    when 'record_debtor_payment' then v_res := public.record_debtor_payment(a->>'p_debtor', (a->>'p_amount')::numeric,
                                                             a->>'p_method', a->>'p_reference', (a->>'p_batch')::uuid);
    else raise exception 'This change can''t be made offline: %', v_fn;
  end case;

  update public.client_ops set result = coalesce(v_res, '{}'::jsonb) where id = v_id;
  return v_res;
end $$;

revoke all on function public.run_client_op(jsonb) from public, anon;
grant execute on function public.run_client_op(jsonb) to authenticated;

-- keep the list short: ids older than 90 days are no longer needed
create or replace function public.inv_trim_client_ops() returns void
language sql security definer set search_path = public as $$
  delete from public.client_ops where created_at < now() - interval '90 days';
$$;
revoke all on function public.inv_trim_client_ops() from public, anon, authenticated;
