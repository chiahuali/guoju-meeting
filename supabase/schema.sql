-- 國聚之境 區權會報到系統：Supabase 資料表與函式（v2）
-- 用法：Supabase 後台 → SQL Editor → 貼上全部 → Run（可重複執行；既有資料會保留）
-- 設計：
--   1. 所有資料表開啟 RLS 且不給任何 policy，也不給 anon 任何資料表權限；網頁一律透過下面的函式存取。
--   2. 密碼只在登入時驗證一次，之後使用伺服器發的登入憑證（session token）。資料庫只存憑證的雜湊。
--      管理密碼一組；工作人員的密碼可以有很多組，每組決定能用哪些功能，由伺服器檢查。
--   3. 雲端不存姓名。

create extension if not exists pgcrypto with schema extensions;

-- ── 資料表 ──────────────────────────────────────────────
create table if not exists qj_settings(
  id int primary key default 1 check (id = 1),
  admin_hash text,
  staff_hash text,
  conf jsonb not null default '{}'::jsonb,
  updated_at timestamptz default now()
);
insert into qj_settings(id) values (1) on conflict do nothing;
alter table qj_settings add column if not exists xkey text;     -- 交換碼簽章金鑰（只給已登入的裝置）
alter table qj_settings add column if not exists hb_hash text;  -- 心跳金鑰的雜湊（金鑰本身放在 GitHub Secret）
update qj_settings set xkey = encode(extensions.gen_random_bytes(24), 'hex') where id = 1 and xkey is null;

create table if not exists qj_units(
  id text primary key,            -- 棟別-戶別，例如 A-3F-1
  bldg text not null,
  unit text not null,
  share numeric not null,
  token text unique not null,     -- 資料袋標籤 QR 用亂數碼
  owner_key text,                 -- 已停用（一人多戶改在本機判斷）
  intent text default '',         -- 意願調查：self / proxy / no / ''
  pre_proxy jsonb,                -- 預先登記的委託 {rel, key, label}
  sort int default 0
);
alter table qj_units add column if not exists btoken text;      -- 記名選票 QR 用亂數碼（跟標籤不同，看到標籤也做不出選票）
update qj_units set btoken = encode(extensions.gen_random_bytes(6), 'hex') where btoken is null;
create unique index if not exists qj_units_btoken on qj_units(btoken);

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
alter table qj_motions add column if not exists cat text default 'n';  -- s 重大事項（規約第7條第2項第1–5款）／n 一般事項

create table if not exists qj_serials(  -- 無記名選票的流水號：只對應議案與持分，不對應戶別
  serial text primary key,
  motion text not null,
  share numeric not null
);

create table if not exists qj_votes(
  motion_id text not null,
  bkey text not null,             -- U:<戶別> 記名 或 S:<serial> 無記名
  choice text not null,           -- Y 同意 / N 反對 / A 棄權 / X 無效
  share numeric not null,
  unit_id text,
  st text,
  at timestamptz default now(),
  primary key (motion_id, bkey)
);
alter table qj_votes add column if not exists sid bigint;       -- 哪一個登入（裝置）掃的

create table if not exists qj_manual(  -- 手動輸入的票數（不掃描、人工點票時用）；會加在掃描的張數上
  motion_id text primary key,
  y int not null default 0,
  n int not null default 0,
  a int not null default 0,
  x int not null default 0,
  sid bigint,
  at timestamptz default now()
);

create table if not exists qj_cands(
  id text primary key,
  bldg text not null,
  label text not null,            -- 建議填「編號＋戶別」
  seq int default 0
);

alter table qj_cands add column if not exists lot int not null default 0;   -- 同票抽籤：1 是抽中（同票時排前面）

create table if not exists qj_tally(
  cand_id text primary key references qj_cands(id) on delete cascade,
  n int not null default 0
);

create table if not exists qj_tally_log(  -- 唱票逐筆紀錄（每按一次 +1 / −1 一筆）
  id bigserial primary key,
  cand_id text,
  delta int not null,
  sid bigint,
  st text,
  at timestamptz default now()
);

alter table qj_tally_log add column if not exists role text;   -- 當時登入的身分（管理員或那組密碼的名稱）
alter table qj_tally_log add column if not exists dev text;    -- 當時的裝置代碼

create table if not exists qj_heartbeat(
  id bigserial primary key,
  at timestamptz default now(),
  src text
);
alter table qj_heartbeat add column if not exists ok boolean default false;  -- 是否帶了正確的心跳金鑰

create table if not exists qj_fail(   -- 密碼錯誤紀錄（防止猜密碼）
  id bigserial primary key,
  ip text,
  at timestamptz default now()
);
create index if not exists qj_fail_ip_at on qj_fail(ip, at);

create table if not exists qj_sessions(  -- 登入憑證（只存雜湊）
  id bigserial primary key,
  token_hash text unique not null,
  role text not null,
  dev text,                       -- 裝置代碼（畫面浮水印上的 4 碼）
  ip text,
  created_at timestamptz default now()
);

alter table qj_sessions add column if not exists acct bigint;    -- 用哪一組密碼登入的（管理密碼為 null）
alter table qj_sessions add column if not exists label text;     -- 那組密碼的名稱
alter table qj_sessions add column if not exists perms jsonb;    -- 可以用的功能

-- 工作人員的密碼：可以有很多組，每組有名稱和可以用的功能
-- 功能代碼：desk 報到與簽退／vote 議案計票／elect 選舉唱票／board 看總覽／report 看報表
create table if not exists qj_accounts(
  id bigserial primary key,
  label text not null,
  hash text not null,
  perms jsonb not null default '[]'::jsonb,
  disabled boolean not null default false,
  created_at timestamptz default now()
);
-- 舊版只有一組報到 PIN：轉成一組名為「工作人員」、所有功能都能用的密碼，原本的 PIN 照樣可以登入
insert into qj_accounts(label, hash, perms)
  select '工作人員', staff_hash, '["desk","vote","elect","board","report"]'::jsonb from qj_settings
   where id = 1 and staff_hash is not null and not exists (select 1 from qj_accounts);
update qj_settings set staff_hash = null where id = 1 and staff_hash is not null;
update qj_sessions set perms = '["desk","vote","elect","board","report"]'::jsonb, label = '工作人員', acct = (select min(id) from qj_accounts)
 where role = 'staff' and perms is null;

create table if not exists qj_audit(  -- 操作紀錄
  id bigserial primary key,
  at timestamptz default now(),
  role text,
  st text,
  action text,
  target text,
  detail jsonb
);
alter table qj_audit add column if not exists sid bigint;
alter table qj_audit add column if not exists dev text;
alter table qj_audit add column if not exists ip text;

do $$ declare t text; begin
  foreach t in array array['qj_fail','qj_audit','qj_settings','qj_units','qj_checkins','qj_motions','qj_serials','qj_votes','qj_cands','qj_tally','qj_tally_log','qj_heartbeat','qj_sessions','qj_accounts','qj_manual'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on table %I from anon, authenticated', t);
  end loop;
end $$;
revoke all on all sequences in schema public from anon, authenticated;

-- ── 先移除所有舊版函式（參數有變，避免新舊並存）─────────────
do $$ declare r record; begin
  for r in select p.oid::regprocedure as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname like 'qj\_%' loop
    execute 'drop function ' || r.sig;
  end loop;
end $$;

-- ── 內部函式（不開放給網頁）───────────────────────────────
create function qj_ip() returns text
language plpgsql stable set search_path = public, extensions, pg_temp as $$
declare h json; ip text;
begin
  begin h := current_setting('request.headers', true)::json; exception when others then h := null; end;
  ip := coalesce(nullif(trim(h->>'cf-connecting-ip'), ''), nullif(trim(split_part(coalesce(h->>'x-forwarded-for',''), ',', 1)), ''), 'local');
  -- IPv6 以 /64 為單位計算，避免同一條線路輪換位址
  if position(':' in ip) > 0 then ip := array_to_string((string_to_array(ip, ':'))[1:4], ':') || '::/64'; end if;
  return left(ip, 60);
end $$;

-- 只接受 POST：GET 是唯讀交易，寫不進失敗紀錄，會讓防猜密碼失效
create function qj_post_only() returns void
language plpgsql set search_path = public, extensions, pg_temp as $$
begin
  if current_setting('transaction_read_only', true) = 'on' then
    raise exception 'POST only' using errcode = '25006';
  end if;
end $$;

create function qj_who(p_pin text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_settings; a qj_accounts;
begin
  if p_pin is null or p_pin = '' then return null; end if;
  select * into s from qj_settings where id = 1;
  if s.admin_hash is not null and crypt(p_pin, s.admin_hash) = s.admin_hash then
    return jsonb_build_object('role', 'admin', 'label', '管理員');
  end if;
  for a in select * from qj_accounts where not disabled order by id loop
    if crypt(p_pin, a.hash) = a.hash then
      return jsonb_build_object('role', 'staff', 'acct', a.id, 'label', a.label, 'perms', a.perms);
    end if;
  end loop;
  return null;
end $$;

create function qj_role(p_pin text) returns text
language sql security definer set search_path = public, extensions, pg_temp as $$
  select qj_who(p_pin)->>'role'
$$;

-- 這個登入能不能用某項功能（管理員全部都能用）
create function qj_can(s qj_sessions, p text) returns boolean
language sql immutable set search_path = public, extensions, pg_temp as $$
  select s.role = 'admin' or coalesce(s.perms, '[]'::jsonb) ? p
$$;

-- 整理功能清單：只留認得的代碼
create function qj_perms(j jsonb) returns jsonb
language sql immutable set search_path = public, extensions, pg_temp as $$
  select coalesce(jsonb_agg(k order by array_position(array['desk','vote','elect','board','report'], k)), '[]'::jsonb)
    from (select distinct e #>> '{}' as k from jsonb_array_elements(case when jsonb_typeof(j) = 'array' then j else '[]'::jsonb end) e) x
   where k in ('desk', 'vote', 'elect', 'board', 'report')
$$;

create function qj_locked() returns boolean
language sql security definer set search_path = public, extensions, pg_temp as $$
  select count(*) >= 10 from qj_fail where ip = qj_ip() and at > now() - interval '15 minutes'
$$;

create function qj_fail_add() returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  insert into qj_fail(ip) values (qj_ip());
  delete from qj_fail where at < now() - interval '1 day';
end $$;

-- 驗證登入憑證；無效、過期或權限不足時回傳空白列（id 為 null）
create function qj_auth(p_tok text, p_admin boolean) returns qj_sessions
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions;
begin
  if p_tok is null or length(p_tok) < 32 then return null; end if;
  select * into s from qj_sessions
   where token_hash = encode(digest(p_tok, 'sha256'), 'hex') and created_at > now() - interval '30 days';
  if not found then return null; end if;
  if p_admin and s.role <> 'admin' then return null; end if;
  return s;
end $$;

create function qj_closed() returns boolean
language sql security definer set search_path = public, extensions, pg_temp as $$
  select coalesce((conf->>'closed')::boolean, false) from qj_settings where id = 1
$$;

create function qj_log(s qj_sessions, p_st text, p_action text, p_target text, p_detail jsonb) returns void
language sql security definer set search_path = public, extensions, pg_temp as $$
  insert into qj_audit(role, st, action, target, detail, sid, dev, ip)
  values (coalesce(s.label, s.role), left(p_st, 20), p_action, left(p_target, 80), p_detail, s.id, s.dev, qj_ip())
$$;

create function qj_num(j jsonb, k text, d numeric) returns numeric
language sql immutable set search_path = public, extensions, pg_temp as $$
  select case when jsonb_typeof(j->k) = 'number' then (j->>k)::numeric else d end
$$;

-- 用戶端時間只在合理範圍內採用（離線補傳需要），否則用伺服器時間
create function qj_at(p_at timestamptz) returns timestamptz
language sql stable set search_path = public, extensions, pg_temp as $$
  select case when p_at is null or p_at > now() + interval '5 minutes' or p_at < now() - interval '18 hours' then now() else p_at end
$$;

-- 重算同一位代理人的 1/5 上限：依報到先後，超過的部分標示不計入
create function qj_px_recalc(p_key text) returns void
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare tot_n int; tot_s numeric; n int := 0; sh numeric := 0; r record; ex boolean;
begin
  if coalesce(p_key, '') = '' then return; end if;
  select count(*), coalesce(sum(share), 0) into tot_n, tot_s from qj_units;
  for r in select k.unit_id, u.share from qj_checkins k join qj_units u on u.id = k.unit_id
            where k.proxy and k.proxy_key = p_key and k.in_at is not null order by k.in_at, k.unit_id loop
    ex := (n + 1) > tot_n / 5.0 or (sh + r.share) > tot_s / 5.0;
    if not ex then n := n + 1; sh := sh + r.share; end if;
    update qj_checkins set excess = ex where unit_id = r.unit_id and excess is distinct from ex;
  end loop;
end $$;

-- ── 登入、密碼 ───────────────────────────────────────────
create function qj_status() returns jsonb
language sql security definer set search_path = public, extensions, pg_temp as $$
  select jsonb_build_object('ready', admin_hash is not null) from qj_settings where id = 1
$$;

-- 第一次設定密碼；之後要改密碼需提供目前的管理密碼。改密碼後所有裝置都要重新登入。
create function qj_setup(p_admin text, p_staff text default null, p_old text default null) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_settings; first boolean; aid bigint;
begin
  perform qj_post_only();
  select * into s from qj_settings where id = 1;
  first := s.admin_hash is null;
  if not first then
    if qj_locked() then return 'locked'; end if;
    if coalesce(qj_role(p_old), '') <> 'admin' then perform qj_fail_add(); return 'denied'; end if;
  end if;
  if length(coalesce(p_admin,'')) < 10 or p_admin !~ '[A-Za-z]' or p_admin !~ '[0-9]' then
    raise exception '管理密碼至少 10 碼，而且要同時有英文字母和數字';
  end if;
  if coalesce(p_staff, '') <> '' then
    if length(p_staff) < 8 or p_staff !~ '[A-Za-z]' or p_staff !~ '[0-9]' then
      raise exception '工作人員密碼至少 8 碼，而且要同時有英文字母和數字';
    end if;
    if p_admin = p_staff then raise exception '兩組密碼不能相同'; end if;
  end if;
  if exists (select 1 from qj_accounts a where crypt(p_admin, a.hash) = a.hash) then raise exception '這組密碼已經被工作人員的密碼用過了'; end if;
  update qj_settings set admin_hash = crypt(p_admin, gen_salt('bf', 10)), updated_at = now() where id = 1;
  delete from qj_sessions where role = 'admin';   -- 管理密碼換了，所有用管理密碼登入的裝置都要重新登入
  if coalesce(p_staff, '') <> '' then
    select min(id) into aid from qj_accounts where label = '工作人員';
    if aid is null then
      insert into qj_accounts(label, hash, perms) values ('工作人員', crypt(p_staff, gen_salt('bf', 10)), '["desk","vote","elect","board","report"]'::jsonb);
    else
      update qj_accounts set hash = crypt(p_staff, gen_salt('bf', 10)) where id = aid;
      delete from qj_sessions where acct = aid;
    end if;
  end if;
  insert into qj_audit(role, action, ip) values ('管理員', case when first then '初次設定密碼' else '變更管理密碼' end, qj_ip());
  return 'ok';
end $$;

-- 登入：回傳 {r:'ok', role, token}、{r:'locked'} 或 {r:'bad'}
create function qj_login(p_pin text, p_dev text default null) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare w jsonb; tok text; s qj_sessions;
begin
  perform qj_post_only();
  if qj_locked() then return jsonb_build_object('r', 'locked'); end if;
  -- 全系統短時間內失敗太多次時放慢速度
  if (select count(*) from qj_fail where at > now() - interval '15 minutes') > 200 then perform pg_sleep(0.5); end if;
  w := qj_who(p_pin);
  if w is null then perform qj_fail_add(); return jsonb_build_object('r', 'bad'); end if;
  tok := encode(gen_random_bytes(24), 'hex');
  insert into qj_sessions(token_hash, role, dev, ip, acct, label, perms)
  values (encode(digest(tok, 'sha256'), 'hex'), w->>'role', left(regexp_replace(coalesce(p_dev, ''), '[^A-Za-z0-9]', '', 'g'), 8), qj_ip(),
          (w->>'acct')::bigint, w->>'label', w->'perms')
  returning * into s;
  delete from qj_sessions where created_at < now() - interval '30 days';
  perform qj_log(s, null, '登入', null, null);
  return jsonb_build_object('r', 'ok', 'role', w->>'role', 'token', tok);
end $$;

create function qj_logout(p_tok text) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
begin
  delete from qj_sessions where token_hash = encode(digest(coalesce(p_tok, ''), 'sha256'), 'hex');
  return 'ok';
end $$;

-- ── 讀取全部狀態（報到站每幾秒輪詢一次）────────────────
-- 工作人員只拿得到各議案的彙總和自己這支裝置掃的票；逐票明細只給管理員。
create function qj_state(p_tok text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); cfg qj_settings;
begin
  if s.id is null then return null; end if;
  select * into cfg from qj_settings where id = 1;
  return jsonb_build_object(
    'role', s.role, 'sid', s.id, 'label', coalesce(s.label, s.role),
    'perms', case when s.role = 'admin' then '["desk","vote","elect","board","report"]'::jsonb else coalesce(s.perms, '[]'::jsonb) end,
    'now', now(),
    'conf', cfg.conf,
    'xkey', cfg.xkey,
    'units', coalesce((select jsonb_agg(jsonb_build_object('id',id,'b',bldg,'u',unit,'s',share,'t',token,'bt',btoken,'i',intent,'pp',pre_proxy) order by sort, id) from qj_units), '[]'),
    'ck', coalesce((select jsonb_agg(to_jsonb(c) - 'updated_at') from qj_checkins c), '[]'),
    'motions', coalesce((select jsonb_agg(to_jsonb(m) order by m.kind, m.seq) from qj_motions m), '[]'),
    'votes', coalesce((select jsonb_agg(jsonb_build_object('m',motion_id,'k',bkey,'c',choice,'s',share,'u',unit_id,'st',st,'at',at,'mine',sid = s.id))
                         from qj_votes where s.role = 'admin' or (sid = s.id and qj_can(s, 'vote'))), '[]'),
    'agg', case when not (qj_can(s, 'vote') or qj_can(s, 'report')) then '{}'::jsonb else coalesce((select jsonb_object_agg(m.id, jsonb_build_object(
          'Y', jsonb_build_object('n', coalesce(v.yn, 0) + coalesce(h.y, 0), 's', coalesce(v.ys, 0)),
          'N', jsonb_build_object('n', coalesce(v.nn, 0) + coalesce(h.n, 0), 's', coalesce(v.ns, 0)),
          'A', jsonb_build_object('n', coalesce(v.an, 0) + coalesce(h.a, 0), 's', coalesce(v.as_, 0)),
          'X', jsonb_build_object('n', coalesce(v.xn, 0) + coalesce(h.x, 0), 's', coalesce(v.xs, 0)),
          'tot', coalesce(v.tot, 0) + coalesce(h.y + h.n + h.a + h.x, 0), 'excl', coalesce(v.excl, 0),
          'man', case when h.motion_id is null then null else jsonb_build_object('Y', h.y, 'N', h.n, 'A', h.a, 'X', h.x) end))
        from qj_motions m
        left join (select z.motion_id,
            count(*) filter (where z.ok and z.choice = 'Y') yn, coalesce(sum(z.share) filter (where z.ok and z.choice = 'Y'), 0) ys,
            count(*) filter (where z.ok and z.choice = 'N') nn, coalesce(sum(z.share) filter (where z.ok and z.choice = 'N'), 0) ns,
            count(*) filter (where z.ok and z.choice = 'A') an, coalesce(sum(z.share) filter (where z.ok and z.choice = 'A'), 0) as_,
            count(*) filter (where z.ok and z.choice = 'X') xn, coalesce(sum(z.share) filter (where z.ok and z.choice = 'X'), 0) xs,
            count(*) filter (where z.ok) tot, count(*) filter (where not z.ok) excl
          from (select q.*, (q.unit_id is null or exists (select 1 from qj_checkins k where k.unit_id = q.unit_id and k.in_at is not null and not k.excess)) as ok
                  from qj_votes q) z group by z.motion_id) v on v.motion_id = m.id
        left join qj_manual h on h.motion_id = m.id
        where v.motion_id is not null or h.motion_id is not null), '{}') end,
    'cands', coalesce((select jsonb_agg(jsonb_build_object('id',c.id,'b',c.bldg,'l',c.label,'q',c.seq,'lot',c.lot,'n',case when qj_can(s, 'elect') or qj_can(s, 'report') then coalesce(t.n,0) else 0 end) order by c.bldg, c.seq) from qj_cands c left join qj_tally t on t.cand_id = c.id), '[]'),
    'serials', (select count(*) from qj_serials),
    'hb', (select max(at) from qj_heartbeat where ok),
    'hbany', (select max(at) from qj_heartbeat),
    'audit', case when s.role = 'admin' then coalesce((select jsonb_agg(jsonb_build_object('at',at,'role',role,'st',st,'a',action,'t',target,'d',detail,'dev',dev) order by at desc, id desc) from (select * from qj_audit order by at desc, id desc limit 300) x), '[]') else '[]'::jsonb end
  );
end $$;

-- 完整操作紀錄（管理員下載用）
create function qj_audit_all(p_tok text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true);
begin
  if s.id is null then return null; end if;
  -- 操作紀錄，加上唱票每一次「＋1」（−1 和手動設定本來就在操作紀錄裡，不重複列）
  return coalesce((select jsonb_agg(x order by at, k, id) from (
    select at, 0 as k, id, jsonb_build_object('at',at,'role',role,'st',st,'a',action,'t',target,'d',detail,'dev',dev,'ip',ip) as x from qj_audit
    union all
    select l.at, 1, l.id, jsonb_build_object('at',l.at,'role',coalesce(l.role, se.label, se.role),'st',l.st,'a','唱票加一','t',l.cand_id,'d',null,'dev',coalesce(l.dev, se.dev),'ip',null)
      from qj_tally_log l left join qj_sessions se on se.id = l.sid
     where l.delta = 1
       and not exists (select 1 from qj_audit a where a.at = l.at and a.target = l.cand_id and a.action = '手動設定票數')
  ) q), '[]');
end $$;

-- ── 管理：設定、封存、名冊、意願、議案、候選人 ─────────────
create function qj_conf_save(p_tok text, p_conf jsonb) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); old jsonb; nc jsonb; seats jsonb;
begin
  if s.id is null then return null; end if;
  if qj_closed() then raise exception '會議已封存，要修改請先解除封存'; end if;
  if jsonb_typeof(p_conf) is distinct from 'object' then raise exception '設定格式不正確'; end if;
  select conf into old from qj_settings where id = 1;
  select coalesce(jsonb_object_agg(left(e.key, 10), greatest(0, least(99, (e.value #>> '{}')::numeric::int))), '{}') into seats
    from jsonb_each(case when jsonb_typeof(p_conf->'seats') = 'object' then p_conf->'seats' else '{}'::jsonb end) e
   where jsonb_typeof(e.value) = 'number';
  nc := jsonb_build_object(
    'salt', coalesce(nullif(old->>'salt', ''), left(regexp_replace(coalesce(p_conf->>'salt', ''), '[^A-Za-z0-9]', '', 'g'), 40)),
    'title', left(coalesce(nullif(trim(p_conf->>'title'), ''), '區分所有權人會議'), 80),
    'rule', case when p_conf->>'rule' in ('g', 'g8', '31', '32', 'c') then p_conf->>'rule' else 'g' end,   -- g／g8：本社區規約第7條／第8條
    'cp', greatest(0, least(100, qj_num(p_conf, 'cp', 66.67))), 'cs', greatest(0, least(100, qj_num(p_conf, 'cs', 66.67))),
    'vp', greatest(0, least(100, qj_num(p_conf, 'vp', 75))), 'vs', greatest(0, least(100, qj_num(p_conf, 'vs', 75))),
    'gq', case when p_conf->>'gq' = 'n' then 'n' else 's' end,   -- 用規約第7條時的成會門檻：s 是 2/3 以上，n 是過半數
    'mode', case when p_conf->>'mode' in ('named', 'anon') then p_conf->>'mode' else 'named' end,
    'feeSelf', greatest(0, qj_num(p_conf, 'feeSelf', 0)), 'feeProxy', greatest(0, qj_num(p_conf, 'feeProxy', 0)),
    'tempN', greatest(0, least(20, qj_num(p_conf, 'tempN', 3)::int)),
    'wmd', greatest(1, least(5, qj_num(p_conf, 'wmd', 3)::int)), 'wmo', greatest(1, least(5, qj_num(p_conf, 'wmo', 3)::int)),   -- 浮水印疏密與清楚程度，各 1 到 5 級
    'seats', seats, 'closed', false);
  if (nc->>'mode') is distinct from coalesce(old->>'mode', 'named') and (exists (select 1 from qj_votes) or exists (select 1 from qj_manual)) then
    raise exception '已經開始計票，不能更改記名／無記名';
  end if;
  update qj_settings set conf = nc, updated_at = now() where id = 1;
  perform qj_log(s, null, '修改會議設定', null, jsonb_build_object('前', old - 'salt', '後', nc - 'salt'));
  return 'ok';
end $$;

-- 封存／解除封存：封存後不能再報到、計票、唱票或修改資料
create function qj_close(p_tok text, p_closed boolean) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); d jsonb;
begin
  if s.id is null then return null; end if;
  d := jsonb_build_object(
    '報到', (select count(*) from qj_checkins where in_at is not null),
    '票', (select count(*) from qj_votes) + (select coalesce(sum(y + n + a + x), 0) from qj_manual),
    '唱票', (select coalesce(sum(n), 0) from qj_tally),
    'sha256', encode(digest(
      coalesce((select string_agg((to_jsonb(c) - 'updated_at')::text, '' order by c.unit_id) from qj_checkins c), '') || '|' ||
      coalesce((select string_agg(to_jsonb(v)::text, '' order by v.motion_id, v.bkey) from qj_votes v), '') || '|' ||
      coalesce((select string_agg(to_jsonb(t)::text, '' order by t.cand_id) from qj_tally t), '') || '|' ||
      coalesce((select string_agg((to_jsonb(h) - 'at' - 'sid')::text, '' order by h.motion_id) from qj_manual h), ''), 'sha256'), 'hex'));
  update qj_settings set conf = conf || jsonb_build_object('closed', coalesce(p_closed, true)), updated_at = now() where id = 1;
  perform qj_log(s, null, case when coalesce(p_closed, true) then '封存會議' else '解除封存' end, null, d);
  return d;
end $$;

-- p_rows: [{id,b,u,s,sort}]；已存在的戶保留原本的 QR 亂數碼，不在名單內的戶會被刪除
-- p_regen = true：全部重產 QR（新一屆會議用；已印的標籤和選票全部作廢）
create function qj_units_import(p_tok text, p_rows jsonb, p_regen boolean default false) returns int
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); x jsonb; n int := 0;
begin
  if s.id is null then return null; end if;
  if qj_closed() then raise exception '會議已封存，要修改請先解除封存'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception '名冊格式不正確'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) e where coalesce(e->>'id', '') = '' or coalesce(e->>'b', '') = '' or jsonb_typeof(e->'s') <> 'number' or (e->>'s')::numeric <= 0) then
    raise exception '名冊有空白的戶別或不正確的持分';
  end if;
  if coalesce(p_regen, false) and (exists (select 1 from qj_checkins) or exists (select 1 from qj_votes)) then
    raise exception '已有報到或計票紀錄，不能重產 QR；請先清除';
  end if;
  perform qj_log(s, null, '匯入名冊', null,
    jsonb_build_object('戶數', jsonb_array_length(p_rows), '重產QR', coalesce(p_regen, false),
      '刪除', (select count(*) from qj_units where id not in (select e->>'id' from jsonb_array_elements(p_rows) e))));
  delete from qj_units where id not in (select e->>'id' from jsonb_array_elements(p_rows) e);
  for x in select * from jsonb_array_elements(p_rows) loop
    insert into qj_units(id, bldg, unit, share, token, btoken, owner_key, sort)
    values (left(x->>'id', 40), left(x->>'b', 10), left(x->>'u', 30), (x->>'s')::numeric,
            encode(gen_random_bytes(6),'hex'), encode(gen_random_bytes(6),'hex'), null, coalesce((x->>'sort')::int,0))
    on conflict (id) do update set bldg = excluded.bldg, unit = excluded.unit, share = excluded.share,
      owner_key = null, sort = excluded.sort;
    n := n + 1;
  end loop;
  if coalesce(p_regen, false) then
    update qj_units set token = encode(gen_random_bytes(6),'hex'), btoken = encode(gen_random_bytes(6),'hex') where true;
  end if;
  return n;
end $$;

create function qj_intent(p_tok text, p_unit text, p_intent text, p_pre jsonb) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true);
begin
  if s.id is null then return null; end if;
  if qj_closed() then raise exception '會議已封存，要修改請先解除封存'; end if;
  if coalesce(p_intent, '') not in ('', 'self', 'proxy', 'no') then raise exception '意願格式不正確'; end if;
  update qj_units set intent = coalesce(p_intent,''),
    pre_proxy = case when p_pre is null then null else jsonb_build_object('rel', left(p_pre->>'rel', 30), 'key', left(p_pre->>'key', 80), 'label', left(p_pre->>'label', 40)) end
   where id = p_unit;
  perform qj_log(s, null, '意願登記', p_unit, jsonb_build_object('意願', coalesce(p_intent, ''), '委託關係', p_pre->>'rel'));
  return 'ok';
end $$;

create function qj_motions_save(p_tok text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); x jsonb; n int := 0; old jsonb;
begin
  if s.id is null then return null; end if;
  if qj_closed() then raise exception '會議已封存，要修改請先解除封存'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception '議案格式不正確'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) e where (e->>'id') !~ '^[MT][0-9]{1,2}$' or (e->>'kind') not in ('motion', 'temp')) then
    raise exception '議案編號格式不正確';
  end if;
  if exists (select 1 from qj_votes v where v.motion_id not in (select e->>'id' from jsonb_array_elements(p_rows) e))
     or exists (select 1 from qj_manual h where h.motion_id not in (select e->>'id' from jsonb_array_elements(p_rows) e)) then
    raise exception '已經有票的議案不能刪除';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'cat', cat) order by kind, seq), '[]') into old from qj_motions;
  delete from qj_motions where id not in (select e->>'id' from jsonb_array_elements(p_rows) e);
  for x in select * from jsonb_array_elements(p_rows) loop
    insert into qj_motions(id, seq, title, kind, cat)
    values (x->>'id', (x->>'seq')::int, left(coalesce(x->>'title', ''), 300), x->>'kind', case when x->>'cat' = 's' and x->>'kind' = 'motion' then 's' else 'n' end)
    on conflict (id) do update set seq = excluded.seq, title = excluded.title, kind = excluded.kind, cat = excluded.cat;
    n := n + 1;
  end loop;
  perform qj_log(s, null, '修改議案', null, jsonb_build_object('前', old,
    '後', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'title', title, 'cat', cat) order by kind, seq), '[]') from qj_motions)));
  return n;
end $$;

-- 臨時動議的案由可由報到站現場輸入；開始計票後只有管理員能改
create function qj_motion_title(p_tok text, p_id text, p_title text) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); old text;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'vote') then return 'noperm'; end if;
  if qj_closed() then return 'closed'; end if;
  select title into old from qj_motions where id = p_id and kind = 'temp';
  if not found then return 'bad'; end if;
  if s.role <> 'admin' and (exists (select 1 from qj_votes where motion_id = p_id) or exists (select 1 from qj_manual where motion_id = p_id)) then return 'locked'; end if;
  update qj_motions set title = left(coalesce(p_title, ''), 300) where id = p_id and kind = 'temp';
  perform qj_log(s, null, '修改臨時動議案由', p_id, jsonb_build_object('前', old, '後', left(coalesce(p_title, ''), 300)));
  return 'ok';
end $$;

-- 產生無記名選票流水號：p_shares 是每張票的持分。重新產生會讓先前印好的選票作廢。
create function qj_serials_make(p_tok text, p_motion text, p_shares numeric[]) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); v numeric; out jsonb := '[]'::jsonb; sn text; had int;
begin
  if s.id is null then return null; end if;
  if qj_closed() then raise exception '會議已封存，要修改請先解除封存'; end if;
  if not exists (select 1 from qj_motions where id = p_motion) then raise exception '沒有這個議案'; end if;
  if exists (select 1 from qj_votes where motion_id = p_motion) then
    raise exception '此案已開始計票，不能重印無記名選票';
  end if;
  select count(*) into had from qj_serials where motion = p_motion;
  delete from qj_serials where motion = p_motion;
  foreach v in array p_shares loop
    sn := encode(gen_random_bytes(5),'hex');
    insert into qj_serials(serial, motion, share) values (sn, p_motion, v);
    out := out || jsonb_build_array(jsonb_build_array(sn, v));
  end loop;
  perform qj_log(s, null, '產生無記名流水號', p_motion, jsonb_build_object('張數', coalesce(array_length(p_shares, 1), 0), '作廢舊流水號', had));
  return out;
end $$;

create function qj_cands_save(p_tok text, p_rows jsonb) returns int
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); x jsonb; n int := 0; old jsonb;
begin
  if s.id is null then return null; end if;
  if qj_closed() then raise exception '會議已封存，要修改請先解除封存'; end if;
  if jsonb_typeof(p_rows) is distinct from 'array' then raise exception '候選人格式不正確'; end if;
  if exists (select 1 from jsonb_array_elements(p_rows) e where (e->>'id') !~ '^[A-Za-z0-9]{1,24}$' or coalesce(e->>'b', '') = '') then
    raise exception '候選人格式不正確';
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('b', c.bldg, 'l', c.label, '票', coalesce(t.n, 0)) order by c.bldg, c.seq), '[]') into old
    from qj_cands c left join qj_tally t on t.cand_id = c.id;
  delete from qj_cands where id not in (select e->>'id' from jsonb_array_elements(p_rows) e);
  for x in select * from jsonb_array_elements(p_rows) loop
    insert into qj_cands(id, bldg, label, seq) values (x->>'id', left(x->>'b', 10), left(coalesce(x->>'l', ''), 60), coalesce((x->>'q')::int, 0))
    on conflict (id) do update set bldg = excluded.bldg, label = excluded.label, seq = excluded.seq;
    n := n + 1;
  end loop;
  perform qj_log(s, null, '修改候選人', null, jsonb_build_object('前', old, '後人數', n));
  return n;
end $$;

create function qj_reset(p_tok text, p_what text) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true);
begin
  if s.id is null then return null; end if;
  if qj_closed() then raise exception '會議已封存，要修改請先解除封存'; end if;
  if p_what not in ('checkins', 'votes', 'tally', 'all') then raise exception '不支援的清除項目'; end if;
  perform qj_log(s, null, '清除', p_what,
    jsonb_build_object('報到', (select count(*) from qj_checkins), '票', (select count(*) from qj_votes), '唱票', (select coalesce(sum(n), 0) from qj_tally)));
  if p_what in ('checkins','all') then delete from qj_checkins where true; end if;
  if p_what in ('votes','all') then delete from qj_votes where true; delete from qj_manual where true; end if;
  if p_what in ('tally','all') then delete from qj_tally where true; delete from qj_tally_log where true; update qj_cands set lot = 0 where true; end if;
  return 'ok';
end $$;

-- ── 管理：工作人員的密碼與權限 ───────────────────────────
create function qj_accounts_list(p_tok text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true);
begin
  if s.id is null then return null; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', a.id, 'label', a.label, 'perms', a.perms, 'disabled', a.disabled,
      'on', (select count(*) from qj_sessions x where x.acct = a.id)) order by a.id) from qj_accounts a), '[]'::jsonb);
end $$;

-- 新增（p_id 為 null）或修改一組密碼。p_pin 留空表示不改密碼。
-- 改了密碼或停用，用這組密碼登入的裝置會被登出；只改名稱或功能，下次同步就生效，不用重新登入。
create function qj_account_save(p_tok text, p_id bigint, p_label text, p_pin text, p_perms jsonb, p_disabled boolean default false) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); a qj_accounts; pm jsonb := qj_perms(p_perms); lb text := left(trim(coalesce(p_label, '')), 20); st qj_settings;
begin
  if s.id is null then return null; end if;
  perform qj_post_only();
  if lb = '' then raise exception '請填這組密碼的名稱'; end if;
  if exists (select 1 from qj_accounts where label = lb and id is distinct from p_id) then raise exception '已經有同名的密碼了'; end if;
  if p_id is null and coalesce(p_pin, '') = '' then raise exception '請設定密碼'; end if;
  if coalesce(p_pin, '') <> '' then
    if length(p_pin) < 8 or p_pin !~ '[A-Za-z]' or p_pin !~ '[0-9]' then raise exception '密碼至少 8 碼，而且要同時有英文字母和數字'; end if;
    select * into st from qj_settings where id = 1;
    if st.admin_hash is not null and crypt(p_pin, st.admin_hash) = st.admin_hash then raise exception '這組密碼不能跟管理密碼一樣'; end if;
    if exists (select 1 from qj_accounts x where x.id is distinct from p_id and crypt(p_pin, x.hash) = x.hash) then raise exception '這組密碼已經被另一組用過了'; end if;
  end if;
  if p_id is null then
    if (select count(*) from qj_accounts) >= 30 then raise exception '最多 30 組密碼'; end if;
    insert into qj_accounts(label, hash, perms, disabled) values (lb, crypt(p_pin, gen_salt('bf', 10)), pm, coalesce(p_disabled, false)) returning * into a;
    perform qj_log(s, null, '新增密碼', lb, jsonb_build_object('功能', pm));
  else
    select * into a from qj_accounts where id = p_id;
    if not found then raise exception '找不到這組密碼'; end if;
    update qj_accounts set label = lb, perms = pm, disabled = coalesce(p_disabled, false),
           hash = case when coalesce(p_pin, '') <> '' then crypt(p_pin, gen_salt('bf', 10)) else hash end where id = p_id;
    if coalesce(p_pin, '') <> '' or coalesce(p_disabled, false) then delete from qj_sessions where acct = p_id;
    else update qj_sessions set perms = pm, label = lb where acct = p_id; end if;
    perform qj_log(s, null, '修改密碼設定', lb, jsonb_build_object('原名稱', a.label, '原功能', a.perms, '功能', pm, '換密碼', coalesce(p_pin, '') <> '', '停用', coalesce(p_disabled, false)));
  end if;
  return 'ok';
end $$;

create function qj_account_del(p_tok text, p_id bigint) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); a qj_accounts;
begin
  if s.id is null then return null; end if;
  select * into a from qj_accounts where id = p_id;
  if not found then return 'ok'; end if;
  delete from qj_sessions where acct = p_id;
  delete from qj_accounts where id = p_id;
  perform qj_log(s, null, '刪除密碼', a.label, jsonb_build_object('功能', a.perms));
  return 'ok';
end $$;

-- ── 報到站：簽到、簽退、取消 ─────────────────────────────
-- p_proxy: null（本人）或 {rel, key, label}
create function qj_checkin(p_tok text, p_unit text, p_at timestamptz, p_st text, p_proxy jsonb) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); c qj_checkins; ex boolean := false; px boolean; k text;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'desk') then return jsonb_build_object('r','noperm'); end if;
  if qj_closed() then return jsonb_build_object('r','closed'); end if;
  perform pg_advisory_xact_lock(hashtext('qj_checkins'));   -- 多站同時報到時排隊處理
  select * into c from qj_checkins where unit_id = p_unit;
  if found and c.in_at is not null then
    return jsonb_build_object('r','dup','st',c.in_st,'at',c.in_at);
  end if;
  if not exists (select 1 from qj_units where id = p_unit) then return jsonb_build_object('r','bad'); end if;
  px := p_proxy is not null and jsonb_typeof(p_proxy) = 'object';
  k := case when px then left(coalesce(p_proxy->>'key', ''), 80) else null end;
  insert into qj_checkins(unit_id, in_at, in_st, proxy, proxy_rel, proxy_key, proxy_label, excess)
  values (p_unit, qj_at(p_at), left(p_st, 20), px, case when px then left(p_proxy->>'rel', 30) end, k, case when px then left(p_proxy->>'label', 40) end, false)
  on conflict (unit_id) do update set in_at = excluded.in_at, in_st = excluded.in_st, out_at = null, out_st = null, proxy = excluded.proxy,
    proxy_rel = excluded.proxy_rel, proxy_key = excluded.proxy_key, proxy_label = excluded.proxy_label,
    excess = false, updated_at = now();
  if coalesce(k, '') <> '' then
    perform qj_px_recalc(k);
    select excess into ex from qj_checkins where unit_id = p_unit;
  end if;
  return jsonb_build_object('r','ok','excess',ex);
end $$;

create function qj_checkout(p_tok text, p_unit text, p_at timestamptz, p_st text) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); c qj_checkins;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'desk') then return jsonb_build_object('r','noperm'); end if;
  if qj_closed() then return jsonb_build_object('r','closed'); end if;
  select * into c from qj_checkins where unit_id = p_unit;
  if not found or c.in_at is null then return jsonb_build_object('r','noin'); end if;
  if c.out_at is not null then return jsonb_build_object('r','dup','at',c.out_at); end if;
  update qj_checkins set out_at = qj_at(p_at), out_st = left(p_st, 20), updated_at = now() where unit_id = p_unit;
  return jsonb_build_object('r','ok');
end $$;

-- 取消報到後，該戶已掃的票會留著但不計入（重新報到就恢復計入）；同一代理人的 1/5 上限會重算
create function qj_uncheck(p_tok text, p_unit text, p_what text, p_st text default null) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); c qj_checkins;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'desk') then return 'noperm'; end if;
  if qj_closed() then return 'closed'; end if;
  perform pg_advisory_xact_lock(hashtext('qj_checkins'));
  select * into c from qj_checkins where unit_id = p_unit;
  if not found then return 'ok'; end if;
  perform qj_log(s, p_st, case when p_what = 'out' then '取消簽退' else '取消報到' end, p_unit,
    (to_jsonb(c) - 'updated_at') || jsonb_build_object('已掃的票', (select count(*) from qj_votes where unit_id = p_unit)));
  if p_what = 'out' then
    update qj_checkins set out_at = null, out_st = null, updated_at = now() where unit_id = p_unit;
  else
    delete from qj_checkins where unit_id = p_unit;
    perform qj_px_recalc(c.proxy_key);
  end if;
  return 'ok';
end $$;

-- ── 計票 ───────────────────────────────────────────────
-- p_key: B:<選票碼>（記名）或 S:<流水號>（無記名）；只接受跟會議設定相符的那一種
create function qj_vote(p_tok text, p_motion text, p_key text, p_choice text, p_st text, p_at timestamptz) returns jsonb
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); v qj_votes; u qj_units; sr qj_serials; c qj_checkins; sh numeric; uid text; k text; md text;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'vote') then return jsonb_build_object('r','noperm'); end if;
  if qj_closed() then return jsonb_build_object('r','closed'); end if;
  if p_choice is null or p_choice not in ('Y','N','A','X') then return jsonb_build_object('r','bad'); end if;
  if not exists (select 1 from qj_motions where id = p_motion) then return jsonb_build_object('r','bad'); end if;
  select coalesce(conf->>'mode', 'named') into md from qj_settings where id = 1;
  if p_key like 'B:%' and md = 'named' then
    select * into u from qj_units where btoken = substr(p_key, 3);
    if not found then return jsonb_build_object('r','bad'); end if;
    select * into c from qj_checkins where unit_id = u.id and in_at is not null;
    if not found then return jsonb_build_object('r','noin','u',u.id); end if;
    if c.excess then return jsonb_build_object('r','excess','u',u.id); end if;
    sh := u.share; uid := u.id; k := 'U:' || u.id;
  elsif p_key like 'S:%' and md = 'anon' then
    select * into sr from qj_serials where serial = substr(p_key, 3);
    if not found or sr.motion <> p_motion then return jsonb_build_object('r','bad'); end if;
    sh := sr.share; k := p_key;
  else
    return jsonb_build_object('r','bad');
  end if;
  insert into qj_votes(motion_id, bkey, choice, share, unit_id, st, at, sid)
  values (p_motion, k, p_choice, sh, uid, left(p_st, 20), qj_at(p_at), s.id)
  on conflict (motion_id, bkey) do nothing;
  if not found then
    select * into v from qj_votes where motion_id = p_motion and bkey = k;
    return jsonb_build_object('r','dup','c',v.choice,'st',v.st,'u',uid);
  end if;
  return jsonb_build_object('r','ok','s',sh,'u',uid);
end $$;

-- 工作人員只能刪自己這支裝置掃的票；管理員可以刪任何一張
create function qj_vote_del(p_tok text, p_motion text, p_key text, p_st text default null) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); v qj_votes;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'vote') then return 'noperm'; end if;
  if qj_closed() then return 'closed'; end if;
  select * into v from qj_votes where motion_id = p_motion and bkey = p_key;
  if not found then return 'ok'; end if;
  if s.role <> 'admin' and v.sid is distinct from s.id then return 'denied'; end if;
  perform qj_log(s, p_st, '刪除選票', p_motion, to_jsonb(v));
  delete from qj_votes where motion_id = p_motion and bkey = p_key;
  return 'ok';
end $$;

-- 手動輸入某一案的票數（人工點票）。輸入的是「手動這部分」的張數，會加在掃描的張數上；全部填 0 等於取消手動輸入。
-- 只計張數、不含持分，所以同意門檻要算持分時不能用。每次都留操作紀錄。
create function qj_manual_set(p_tok text, p_motion text, p_y int, p_n int, p_a int, p_x int, p_st text default null) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); o qj_manual; nw jsonb;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'vote') then return 'noperm'; end if;
  if qj_closed() then return 'closed'; end if;
  if not exists (select 1 from qj_motions where id = p_motion) then return 'bad'; end if;
  if (select coalesce(conf->>'rule', 'g') not in ('g', 'g8') from qj_settings where id = 1) then return 'needshare'; end if;
  if p_y is null or p_n is null or p_a is null or p_x is null or least(p_y, p_n, p_a, p_x) < 0 or greatest(p_y, p_n, p_a, p_x) > 9999 then return 'bad'; end if;
  select * into o from qj_manual where motion_id = p_motion;
  nw := jsonb_build_object('同意', p_y, '反對', p_n, '棄權', p_a, '無效', p_x);
  if p_y + p_n + p_a + p_x = 0 then delete from qj_manual where motion_id = p_motion;
  else
    insert into qj_manual(motion_id, y, n, a, x, sid, at) values (p_motion, p_y, p_n, p_a, p_x, s.id, now())
    on conflict (motion_id) do update set y = excluded.y, n = excluded.n, a = excluded.a, x = excluded.x, sid = excluded.sid, at = now();
  end if;
  perform qj_log(s, p_st, '手動輸入票數', p_motion, jsonb_build_object('前', case when o.motion_id is null then null else jsonb_build_object('同意', o.y, '反對', o.n, '棄權', o.a, '無效', o.x) end, '後', nw));
  return 'ok';
end $$;

-- ── 選舉唱票：一次只能 +1 或 −1，每一筆都留紀錄 ─────────────
-- 回傳目前票數；封存回 -1；沒有唱票權限回 -2；參數不對回 null
create function qj_tally(p_tok text, p_cand text, p_delta int, p_st text default null) returns int
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); n int;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'elect') then return -2; end if;
  if qj_closed() then return -1; end if;
  -- 內容有問題回 -3（不是 null）：null 只留給「登入失效」，手機才分得出來，不會把還沒上傳的唱票丟掉
  if p_delta is null or p_delta not in (1, -1) then return -3; end if;
  if not exists (select 1 from qj_cands where id = p_cand) then return -3; end if;
  insert into qj_tally(cand_id, n) values (p_cand, 0) on conflict (cand_id) do nothing;
  select t.n into n from qj_tally t where t.cand_id = p_cand for update;
  if p_delta = -1 and n <= 0 then return 0; end if;
  update qj_tally t set n = t.n + p_delta where t.cand_id = p_cand returning t.n into n;
  insert into qj_tally_log(cand_id, delta, sid, st, role, dev) values (p_cand, p_delta, s.id, left(p_st, 20), coalesce(s.label, s.role), s.dev);
  if p_delta = -1 then perform qj_log(s, p_st, '唱票減一', p_cand, jsonb_build_object('減後票數', n)); end if;
  return n;
end $$;

-- 手動更新：直接設定某位候選人的總票數（人工點票時用），或登記同票抽籤的結果。每次都留紀錄。
create function qj_tally_set(p_tok text, p_cand text, p_n int, p_lot int, p_st text default null) returns text
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, false); o int; ol int;
begin
  if s.id is null then return null; end if;
  if not qj_can(s, 'elect') then return 'noperm'; end if;
  if qj_closed() then return 'closed'; end if;
  select lot into ol from qj_cands where id = p_cand;
  if not found then return 'bad'; end if;
  if (p_n is null and p_lot is null) or p_n < 0 or p_n > 9999 or p_lot not in (0, 1) then return 'bad'; end if;
  if p_n is not null then
    insert into qj_tally(cand_id, n) values (p_cand, 0) on conflict (cand_id) do nothing;
    select t.n into o from qj_tally t where t.cand_id = p_cand for update;
    if o is distinct from p_n then
      update qj_tally t set n = p_n where t.cand_id = p_cand;
      insert into qj_tally_log(cand_id, delta, sid, st) values (p_cand, p_n - o, s.id, left(p_st, 20));
      perform qj_log(s, p_st, '手動設定票數', p_cand, jsonb_build_object('前', o, '後', p_n));
    end if;
  end if;
  if p_lot is not null and p_lot is distinct from ol then
    update qj_cands set lot = p_lot where id = p_cand;
    perform qj_log(s, p_st, case when p_lot = 1 then '登記抽籤抽中' else '取消抽籤抽中' end, p_cand, null);
  end if;
  return 'ok';
end $$;

-- ── 心跳：GitHub Actions 每天呼叫一次，避免免費專案閒置暫停 ──
-- 帶了正確金鑰的才算「已驗證」；管理頁只顯示已驗證的心跳時間
create function qj_heartbeat(p_src text default 'action', p_key text default null) returns timestamptz
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare good boolean;
begin
  select hb_hash is not null and p_key is not null and hb_hash = encode(digest(p_key, 'sha256'), 'hex') into good from qj_settings where id = 1;
  if exists (select 1 from qj_heartbeat where at > now() - interval '30 minutes' and ok = good) then return now(); end if;
  insert into qj_heartbeat(src, ok) values (left(coalesce(p_src,'action'), 40), good);
  delete from qj_heartbeat where at < now() - interval '120 days';
  return now();
end $$;

-- ── 執行權限：先全部收回，只開放 API 函式給網頁使用 ─────────
do $$ declare r record; begin
  for r in select p.oid::regprocedure as sig from pg_proc p
            where p.pronamespace = 'public'::regnamespace and p.proname like 'qj\_%' loop
    execute 'revoke all on function ' || r.sig || ' from public, anon, authenticated';
  end loop;
end $$;
-- 解除登入鎖定：清掉密碼輸錯紀錄（同一個網路 15 分鐘內輸錯 10 次會被鎖），只有管理員能用
create function qj_unlock(p_tok text) returns int
language plpgsql security definer set search_path = public, extensions, pg_temp as $$
declare s qj_sessions := qj_auth(p_tok, true); n int;
begin
  if s.id is null then return null; end if;
  select count(*) into n from qj_fail where at > now() - interval '15 minutes';
  delete from qj_fail where true;
  perform qj_log(s, null, '解除登入鎖定', null, jsonb_build_object('近15分鐘輸錯次數', n));
  return n;
end $$;

grant execute on function
  qj_status(), qj_setup(text, text, text), qj_login(text, text), qj_logout(text), qj_state(text), qj_audit_all(text),
  qj_accounts_list(text), qj_account_save(text, bigint, text, text, jsonb, boolean), qj_account_del(text, bigint),
  qj_conf_save(text, jsonb), qj_close(text, boolean), qj_units_import(text, jsonb, boolean), qj_intent(text, text, text, jsonb),
  qj_motions_save(text, jsonb), qj_motion_title(text, text, text), qj_serials_make(text, text, numeric[]),
  qj_cands_save(text, jsonb), qj_reset(text, text), qj_unlock(text),
  qj_checkin(text, text, timestamptz, text, jsonb), qj_checkout(text, text, timestamptz, text), qj_uncheck(text, text, text, text),
  qj_vote(text, text, text, text, text, timestamptz), qj_vote_del(text, text, text, text), qj_manual_set(text, text, int, int, int, int, text),
  qj_tally(text, text, int, text), qj_tally_set(text, text, int, int, text), qj_heartbeat(text, text)
to anon, authenticated;

-- 讓 API 重新讀取函式清單
notify pgrst, 'reload schema';
