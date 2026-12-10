-- 國聚之境 區權會報到系統：Supabase 資料表與函式
-- 用法：Supabase 後台 → SQL Editor → 貼上全部 → Run（可重複執行）
-- 設計：所有資料表開啟 RLS 且不給任何 policy，網頁一律透過下面的函式存取，
--       函式內驗證「管理密碼」或「報到站 PIN」。雲端不存姓名。

create extension if not exists pgcrypto with schema extensions;

create table if not exists qj_settings(
  id int primary key default 1 check (id = 1),
  admin_hash text,
  staff_hash text,
  conf jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now()
);
insert into qj_settings(id) values (1) on conflict do nothing;

create table if not exists qj_units(
  id text primary key,            -- 棟別-戶別，例如 A-3F-1
  bldg text not null,
  unit text not null,
  share numeric not null,
  token text unique not null,     -- QR 用亂數碼
  owner_key text,                 -- 已停用（一人多戶改在本機判斷）
  intent text default '',         -- 意願調查：self / proxy / no / ''
  pre_proxy jsonb,                -- 預先登記的委託 {rel, key, label}
  sort int default 0
);

create table if not exists qj_checkins(
  unit_id text primary key references qj_units(id) on delete cascade,
  in_at timestamptz,
  in_st text,
  out_at timestamptz,
  out_st text,
  proxy boolean default false,
  proxy_rel text,
  proxy_key text,
  proxy_label text,
  excess boolean default false,   -- 第27條：受託超過 1/5 的部分不計入
  updated_at timestamptz default now()
);

create table if not exists qj_motions(
  id text primary key,            -- M1, M2…（議案）、T1, T2…（臨時動議）
  seq int default 0,
  title text default '',
  kind text default 'motion'
);

create table if not exists qj_serials(  -- 無記名選票的流水號：只對應議案與持分，不對應戶別
  serial text primary key,
  motion text not null,
  share numeric not null
);

create table if not exists qj_votes(
  motion_id text not null,
  bkey text not null,             -- U:<token> 記名 或 S:<serial> 無記名
  choice text not null,           -- Y 同意 / N 反對 / A 棄權 / X 無效
  share numeric not null,
  unit_id text,
  st text,
  at timestamptz default now(),
  primary key (motion_id, bkey)
);

create table if not exists qj_cands(
  id text primary key,
  bldg text not null,
  label text not null,            -- 建議填「編號＋戶別」
  seq int default 0
);

create table if not exists qj_tally(
  cand_id text primary key references qj_cands(id) on delete cascade,
  n int not null default 0
);

create table if not exists qj_heartbeat(
  id bigserial primary key,
  at timestamptz default now(),
  src text
);

create table if not exists qj_fail(   -- 密碼錯誤紀錄（防止猜密碼）
  id bigserial primary key,
  ip text,
  at timestamptz default now()
);
create index if not exists qj_fail_ip_at on qj_fail(ip, at);

create table if not exists qj_audit(  -- 操作紀錄：取消、刪除、清除、匯入
  id bigserial primary key,
  at timestamptz default now(),
  role text,
  st text,
  action text,
  target text,
  detail jsonb
);

alter table qj_fail      enable row level security;
alter table qj_audit     enable row level security;
alter table qj_settings  enable row level security;
alter table qj_units     enable row level security;
alter table qj_checkins  enable row level security;
alter table qj_motions   enable row level security;
alter table qj_serials   enable row level security;
alter table qj_votes     enable row level security;
alter table qj_cands     enable row level security;
alter table qj_tally     enable row level security;
alter table qj_heartbeat enable row level security;

-- ── 權限 ────────────────────────────────────────────────
drop function if exists qj_need(text, boolean);
drop function if exists qj_uncheck(text, text, text);
drop function if exists qj_vote_del(text, text, text);

create or replace function qj_ip() returns text
language plpgsql stable as $$
declare h json;
begin
  begin h := current_setting('request.headers', true)::json; exception when others then h := null; end;
  return coalesce(h->>'cf-connecting-ip', nullif(trim(split_part(coalesce(h->>'x-forwarded-for',''), ',', 1)), ''), 'local');
end $$;

create or replace function qj_role(p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare s qj_settings;
begin
  select * into s from qj_settings where id = 1;
  if p_pin is null or p_pin = '' then return null; end if;
  if s.admin_hash is not null and crypt(p_pin, s.admin_hash) = s.admin_hash then return 'admin'; end if;
  if s.staff_hash is not null and crypt(p_pin, s.staff_hash) = s.staff_hash then return 'staff'; end if;
  return null;
end $$;

create or replace function qj_locked() returns boolean
language sql security definer set search_path = public as $$
  select count(*) >= 10 from qj_fail where ip = qj_ip() and at > now() - interval '15 minutes'
$$;

-- 回傳角色；密碼錯、被鎖住、或權限不足時回傳 null（並記錄失敗）
create or replace function qj_auth(p_pin text, p_admin boolean) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare r text;
begin
  if qj_locked() then return null; end if;
  r := qj_role(p_pin);
  if r is null then
    insert into qj_fail(ip) values (qj_ip());
    delete from qj_fail where at < now() - interval '1 day';
    return null;
  end if;
  if p_admin and r <> 'admin' then return null; end if;
  return r;
end $$;

-- 第一次設定密碼；之後要改密碼需提供舊的管理密碼
create or replace function qj_setup(p_admin text, p_staff text, p_old text default null) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare s qj_settings;
begin
  select * into s from qj_settings where id = 1;
  if s.admin_hash is not null and qj_auth(p_old, true) is null then
    return case when qj_locked() then 'locked' else 'denied' end;
  end if;
  if length(coalesce(p_admin,'')) < 8 or length(coalesce(p_staff,'')) < 6 then
    raise exception '管理密碼至少 8 碼、報到 PIN 至少 6 碼';
  end if;
  if p_admin = p_staff then raise exception '兩組密碼不能相同'; end if;
  update qj_settings set admin_hash = crypt(p_admin, gen_salt('bf')),
                         staff_hash = crypt(p_staff, gen_salt('bf')), updated_at = now() where id = 1;
  return 'ok';
end $$;

create or replace function qj_status() returns jsonb
language sql security definer set search_path = public as $$
  select jsonb_build_object('ready', admin_hash is not null) from qj_settings where id = 1
$$;

create or replace function qj_login(p_pin text) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if qj_locked() then return 'locked'; end if;
  return qj_auth(p_pin, false);
end $$;

-- ── 讀取全部狀態（報到站每幾秒輪詢一次）────────────────
create or replace function qj_state(p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare r text := qj_auth(p_pin, false);
begin
  if r is null then return null; end if;
  return jsonb_build_object(
    'role', r,
    'now', now(),
    'conf', (select conf from qj_settings where id = 1),
    'units', coalesce((select jsonb_agg(jsonb_build_object('id',id,'b',bldg,'u',unit,'s',share,'t',token,'i',intent,'pp',pre_proxy) order by sort, id) from qj_units), '[]'),
    'ck', coalesce((select jsonb_agg(to_jsonb(c) - 'updated_at') from qj_checkins c), '[]'),
    'motions', coalesce((select jsonb_agg(to_jsonb(m) order by m.kind, m.seq) from qj_motions m), '[]'),
    'votes', coalesce((select jsonb_agg(jsonb_build_object('m',motion_id,'k',bkey,'c',choice,'s',share,'u',unit_id,'st',st,'at',at)) from qj_votes), '[]'),
    'cands', coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'b',c.bldg,'l',c.label,'q',c.seq,'n',coalesce(t.n,0)) order by c.bldg, c.seq) from qj_cands c left join qj_tally t on t.cand_id = c.id), '[]'),
    'serials', (select count(*) from qj_serials),
    'hb', (select max(at) from qj_heartbeat),
    'audit', case when r = 'admin' then coalesce((select jsonb_agg(jsonb_build_object('at',at,'role',role,'st',st,'a',action,'t',target,'d',detail) order by at desc) from (select * from qj_audit order by at desc limit 300) x), '[]') else '[]'::jsonb end
  );
end $$;

-- ── 管理：設定、名冊、意願、議案、候選人 ─────────────────
create or replace function qj_conf_save(p_pin text, p_conf jsonb) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if qj_auth(p_pin, true) is null then return null; end if;
  update qj_settings set conf = coalesce(p_conf,'{}'::jsonb), updated_at = now() where id = 1;
  return 'ok';
end $$;

-- p_rows: [{id,b,u,s,k,sort}]；已存在的戶保留原本的 QR 亂數碼，不在名單內的戶會被刪除
create or replace function qj_units_import(p_pin text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare x jsonb; n int := 0;
begin
  if qj_auth(p_pin, true) is null then return null; end if;
  insert into qj_audit(role, st, action, target, detail) values ('admin', null, '匯入名冊', null,
    jsonb_build_object('戶數', jsonb_array_length(p_rows), '刪除', (select count(*) from qj_units where id not in (select e->>'id' from jsonb_array_elements(p_rows) e))));
  delete from qj_units where id not in (select e->>'id' from jsonb_array_elements(p_rows) e);
  for x in select * from jsonb_array_elements(p_rows) loop
    insert into qj_units(id, bldg, unit, share, token, owner_key, sort)
    values (x->>'id', x->>'b', x->>'u', (x->>'s')::numeric, encode(gen_random_bytes(6),'hex'), null, coalesce((x->>'sort')::int,0))
    on conflict (id) do update set bldg = excluded.bldg, unit = excluded.unit, share = excluded.share,
      owner_key = null, sort = excluded.sort;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function qj_intent(p_pin text, p_unit text, p_intent text, p_pre jsonb) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if qj_auth(p_pin, true) is null then return null; end if;
  update qj_units set intent = coalesce(p_intent,''), pre_proxy = p_pre where id = p_unit;
  return 'ok';
end $$;

create or replace function qj_motions_save(p_pin text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare x jsonb; n int := 0;
begin
  if qj_auth(p_pin, true) is null then return null; end if;
  delete from qj_motions where id not in (select e->>'id' from jsonb_array_elements(p_rows) e);
  for x in select * from jsonb_array_elements(p_rows) loop
    insert into qj_motions(id, seq, title, kind) values (x->>'id', (x->>'seq')::int, x->>'title', x->>'kind')
    on conflict (id) do update set seq = excluded.seq, title = excluded.title, kind = excluded.kind;
    n := n + 1;
  end loop;
  return n;
end $$;

-- 臨時動議的案由可由報到站現場輸入
create or replace function qj_motion_title(p_pin text, p_id text, p_title text) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if qj_auth(p_pin, false) is null then return null; end if;
  update qj_motions set title = p_title where id = p_id and kind = 'temp';
  return 'ok';
end $$;

-- 產生無記名選票流水號：p_shares 是每張票的持分
create or replace function qj_serials_make(p_pin text, p_motion text, p_shares numeric[]) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v numeric; out jsonb := '[]'::jsonb; s text;
begin
  if qj_auth(p_pin, true) is null then return null; end if;
  if exists (select 1 from qj_votes where motion_id = p_motion) then
    raise exception '此案已開始計票，不能重印無記名選票';
  end if;
  delete from qj_serials where motion = p_motion;
  foreach v in array p_shares loop
    s := encode(gen_random_bytes(5),'hex');
    insert into qj_serials(serial, motion, share) values (s, p_motion, v);
    out := out || jsonb_build_array(jsonb_build_array(s, v));
  end loop;
  return out;
end $$;

create or replace function qj_cands_save(p_pin text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare x jsonb; n int := 0;
begin
  if qj_auth(p_pin, true) is null then return null; end if;
  delete from qj_cands where id not in (select e->>'id' from jsonb_array_elements(p_rows) e);
  for x in select * from jsonb_array_elements(p_rows) loop
    insert into qj_cands(id, bldg, label, seq) values (x->>'id', x->>'b', x->>'l', (x->>'q')::int)
    on conflict (id) do update set bldg = excluded.bldg, label = excluded.label, seq = excluded.seq;
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function qj_reset(p_pin text, p_what text) returns text
language plpgsql security definer set search_path = public, extensions as $$
begin
  if qj_auth(p_pin, true) is null then return null; end if;
  insert into qj_audit(role, action, target, detail) values ('admin', '清除', p_what,
    jsonb_build_object('報到', (select count(*) from qj_checkins), '票', (select count(*) from qj_votes)));
  if p_what in ('checkins','all') then delete from qj_checkins; end if;
  if p_what in ('votes','all') then delete from qj_votes; end if;
  if p_what in ('tally','all') then delete from qj_tally; end if;
  return 'ok';
end $$;

-- ── 報到站：簽到、簽退、取消 ─────────────────────────────
-- p_proxy: null（本人）或 {rel, key, label}
create or replace function qj_checkin(p_pin text, p_unit text, p_at timestamptz, p_st text, p_proxy jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c qj_checkins; tot_n int; tot_s numeric; my_s numeric; px_n int; px_s numeric; ex boolean := false;
begin
  if qj_auth(p_pin, false) is null then return null; end if;
  select * into c from qj_checkins where unit_id = p_unit;
  if found and c.in_at is not null then
    return jsonb_build_object('r','dup','st',c.in_st,'at',c.in_at);
  end if;
  select share into my_s from qj_units where id = p_unit;
  if my_s is null then return jsonb_build_object('r','bad'); end if;
  if p_proxy is not null and coalesce(p_proxy->>'key','') <> '' then
    select count(*), coalesce(sum(share),0) into tot_n, tot_s from qj_units;
    select count(*), coalesce(sum(u.share),0) into px_n, px_s
      from qj_checkins k join qj_units u on u.id = k.unit_id
     where k.proxy and not k.excess and k.proxy_key = p_proxy->>'key';
    ex := (px_n + 1) > tot_n / 5.0 or (px_s + my_s) > tot_s / 5.0;
  end if;
  insert into qj_checkins(unit_id, in_at, in_st, proxy, proxy_rel, proxy_key, proxy_label, excess)
  values (p_unit, coalesce(p_at, now()), p_st, p_proxy is not null, p_proxy->>'rel', p_proxy->>'key', p_proxy->>'label', ex)
  on conflict (unit_id) do update set in_at = excluded.in_at, in_st = excluded.in_st, proxy = excluded.proxy,
    proxy_rel = excluded.proxy_rel, proxy_key = excluded.proxy_key, proxy_label = excluded.proxy_label,
    excess = excluded.excess, updated_at = now();
  return jsonb_build_object('r','ok','excess',ex);
end $$;

create or replace function qj_checkout(p_pin text, p_unit text, p_at timestamptz, p_st text) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare c qj_checkins;
begin
  if qj_auth(p_pin, false) is null then return null; end if;
  select * into c from qj_checkins where unit_id = p_unit;
  if not found or c.in_at is null then return jsonb_build_object('r','noin'); end if;
  if c.out_at is not null then return jsonb_build_object('r','dup','at',c.out_at); end if;
  update qj_checkins set out_at = coalesce(p_at, now()), out_st = p_st, updated_at = now() where unit_id = p_unit;
  return jsonb_build_object('r','ok');
end $$;

create or replace function qj_uncheck(p_pin text, p_unit text, p_what text, p_st text default null) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare r text := qj_auth(p_pin, false); c qj_checkins;
begin
  if r is null then return null; end if;
  select * into c from qj_checkins where unit_id = p_unit;
  if not found then return 'ok'; end if;
  insert into qj_audit(role, st, action, target, detail) values (r, p_st,
    case when p_what = 'out' then '取消簽退' else '取消報到' end, p_unit, to_jsonb(c) - 'updated_at');
  if p_what = 'out' then
    update qj_checkins set out_at = null, out_st = null, updated_at = now() where unit_id = p_unit;
  else
    delete from qj_checkins where unit_id = p_unit;
  end if;
  return 'ok';
end $$;

-- ── 計票 ───────────────────────────────────────────────
-- p_key: U:<token>（記名）或 S:<serial>（無記名）
create or replace function qj_vote(p_pin text, p_motion text, p_key text, p_choice text, p_st text, p_at timestamptz) returns jsonb
language plpgsql security definer set search_path = public, extensions as $$
declare v qj_votes; u qj_units; sr qj_serials; sh numeric; uid text;
begin
  if qj_auth(p_pin, false) is null then return null; end if;
  if p_choice not in ('Y','N','A','X') then return jsonb_build_object('r','bad'); end if;
  select * into v from qj_votes where motion_id = p_motion and bkey = p_key;
  if found then return jsonb_build_object('r','dup','c',v.choice,'st',v.st); end if;
  if p_key like 'U:%' then
    select * into u from qj_units where token = substr(p_key, 3);
    if not found then return jsonb_build_object('r','bad'); end if;
    if not exists (select 1 from qj_checkins where unit_id = u.id and in_at is not null) then
      return jsonb_build_object('r','noin','u',u.id);
    end if;
    sh := u.share; uid := u.id;
  elsif p_key like 'S:%' then
    select * into sr from qj_serials where serial = substr(p_key, 3);
    if not found or sr.motion <> p_motion then return jsonb_build_object('r','bad'); end if;
    sh := sr.share;
  else
    return jsonb_build_object('r','bad');
  end if;
  insert into qj_votes(motion_id, bkey, choice, share, unit_id, st, at)
  values (p_motion, p_key, p_choice, sh, uid, p_st, coalesce(p_at, now()));
  return jsonb_build_object('r','ok','s',sh,'u',uid);
end $$;

create or replace function qj_vote_del(p_pin text, p_motion text, p_key text, p_st text default null) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare r text := qj_auth(p_pin, false); v qj_votes;
begin
  if r is null then return null; end if;
  select * into v from qj_votes where motion_id = p_motion and bkey = p_key;
  if not found then return 'ok'; end if;
  insert into qj_audit(role, st, action, target, detail) values (r, p_st, '刪除選票', p_motion, to_jsonb(v));
  delete from qj_votes where motion_id = p_motion and bkey = p_key;
  return 'ok';
end $$;

-- ── 選舉唱票 ───────────────────────────────────────────
create or replace function qj_tally(p_pin text, p_cand text, p_delta int) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare n int;
begin
  if qj_auth(p_pin, false) is null then return null; end if;
  if p_delta < 0 then insert into qj_audit(role, action, target, detail) values ('staff', '唱票減一', p_cand, null); end if;
  insert into qj_tally(cand_id, n) values (p_cand, greatest(0, p_delta))
  on conflict (cand_id) do update set n = greatest(0, qj_tally.n + p_delta)
  returning qj_tally.n into n;
  return n;
end $$;

-- ── 心跳：GitHub Actions 每天呼叫一次，避免免費專案閒置暫停 ──
create or replace function qj_heartbeat(p_src text default 'action') returns timestamptz
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from qj_heartbeat where at > now() - interval '30 minutes') then return now(); end if;
  insert into qj_heartbeat(src) values (left(coalesce(p_src,'action'), 40));
  delete from qj_heartbeat where at < now() - interval '120 days';
  return now();
end $$;

-- ── 執行權限：只開放 API 函式給網頁使用 ───────────────────
revoke all on function qj_role(text) from public, anon, authenticated;
revoke all on function qj_auth(text, boolean) from public, anon, authenticated;
revoke all on function qj_locked() from public, anon, authenticated;
revoke all on function qj_ip() from public, anon, authenticated;
grant execute on function
  qj_setup(text, text, text), qj_status(), qj_login(text), qj_state(text),
  qj_conf_save(text, jsonb), qj_units_import(text, jsonb), qj_intent(text, text, text, jsonb),
  qj_motions_save(text, jsonb), qj_motion_title(text, text, text), qj_serials_make(text, text, numeric[]),
  qj_cands_save(text, jsonb), qj_reset(text, text),
  qj_checkin(text, text, timestamptz, text, jsonb), qj_checkout(text, text, timestamptz, text), qj_uncheck(text, text, text, text),
  qj_vote(text, text, text, text, text, timestamptz), qj_vote_del(text, text, text, text),
  qj_tally(text, text, int), qj_heartbeat(text)
to anon, authenticated;
