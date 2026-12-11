// 國聚之境 區權會報到系統：主程式（由 index.html 載入）
{
// ═══ 基本工具 ═══════════════════════════════════════
const CFG = window.QJ_CONFIG || {};
const $ = s => document.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const LS = {
  get(k, d) { try { const v = localStorage.getItem('qj.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('qj.' + k, JSON.stringify(v)); } catch (e) {} }
};
const fmt = (x, d = 2) => (Math.round((+x || 0) * 10 ** d) / 10 ** d).toLocaleString('zh-TW', {maximumFractionDigits: d});
const pct = x => fmt(x * 100, 2) + '%';
const tm = t => t ? new Date(t).toLocaleTimeString('zh-TW', {hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false}) : '';
const nowIso = () => new Date().toISOString();
const rid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
const hash = s => { let h1 = 0xdeadbeef, h2 = 0x41c6ce57; for (const ch of String(s)) { const c = ch.codePointAt(0); h1 = Math.imul(h1 ^ c, 2654435761); h2 = Math.imul(h2 ^ c, 1597334677); }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909); h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36); };
const normName = s => String(s || '').replace(/\s+/g, '').replace(/[（(].*?[)）]/g, '');
const REL = ['配偶', '有行為能力之直系血親', '本社區其他區分所有權人', '本戶承租人'];   // 規約第6條第4項
const DEF = {title: '第五屆區分所有權人會議', rule: 'g', cp: 66.67, cs: 66.67, vp: 75, vs: 75, mode: 'named', seats: {}, tempN: 3, feeSelf: 1000, feeProxy: 300};

// ═══ 狀態 ═══════════════════════════════════════════
let S = LS.get('snap', null);          // 伺服器最後一次的狀態
let Q = LS.get('queue', []);           // 尚未上傳的操作
let TOK = LS.get('tok', ''), ROLE = LS.get('role', ''), ST = LS.get('st', '');   // TOK：伺服器發的登入憑證，密碼不存在手機裡
try { localStorage.removeItem('qj.pin'); } catch (e) {}                          // 舊版存過的密碼一律清掉
// 裝置代碼：畫面浮水印和操作紀錄用，清除本機資料時會保留
const DEV = (() => { let d = LS.get('dev', ''); if (!/^[A-Z2-9]{4}$/.test(d)) { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; d = [...crypto.getRandomValues(new Uint8Array(4))].map(x => a[x % 32]).join(''); LS.set('dev', d); } return d; })();
let NAMES = LS.get('names', {});       // 戶 → 所有權人姓名（只存本機）
let PXN = LS.get('pxnames', {});       // 戶 → 受託人姓名（只存本機）
let changed = false, lastSig = '';
let tab = location.hash.slice(1) || 'board', online = false, lastSync = LS.get('lastSync', 0), syncing = false, ready = null;
let UI = LS.get('ui', {bf: '', df: 'no', dm: 'in', mo: '', ch: 'Y', eb: ''});
const saveUI = () => LS.set('ui', UI);
const conf = () => Object.assign({}, DEF, S?.conf || {});

// ═══ 連線 ═══════════════════════════════════════════
class NetErr extends Error {}
const OPEN_FN = new Set(['qj_status', 'qj_login', 'qj_setup', 'qj_heartbeat', 'qj_logout']);
async function rpc(fn, args = {}) {
  if (!CFG.url || !CFG.key) throw new NetErr('尚未設定 Supabase');
  let r;
  try {
    r = await fetch(CFG.url.replace(/\/$/, '') + '/rest/v1/rpc/' + fn, {method: 'POST', headers: Object.assign({apikey: CFG.key, 'Content-Type': 'application/json'}, /^eyJ/.test(CFG.key) ? {Authorization: 'Bearer ' + CFG.key} : {}), body: JSON.stringify(OPEN_FN.has(fn) ? args : Object.assign({}, args, {p_tok: TOK}))});
  } catch (e) { throw new NetErr('網路無法連線'); }
  const t = await r.text(); let j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {}
  if (!r.ok) { if (r.status >= 500 && !j?.message) throw new NetErr('伺服器忙碌'); const e = new Error(j?.message || ('錯誤 ' + r.status)); e.code = j?.code; throw e; }
  if (j === null && !OPEN_FN.has(fn)) { const e = new Error('登入已失效或權限不足'); e.code = '28000'; throw e; }
  return j;
}
function enqueue(fn, a, meta = {}) { Q.push({id: rid(), fn, a, ...meta}); LS.set('queue', Q); render(); sync(); }
async function sync(poll = false) {
  if (syncing || !TOK) return; syncing = true;
  try {
    while (Q.length) {
      const o = Q[0]; delete o.a.p_pin;
      try {
        const r = await rpc(o.fn, o.a);
        if (r === 'closed' || r === -1 || r?.r === 'closed') toast('會議已封存，這筆沒有記錄', 'bad');
        else if (r === 'noperm' || r === -2 || r?.r === 'noperm') toast('這組密碼沒有這個功能的權限，這筆沒有記錄', 'bad');
        else if (r === -3 && o.fn === 'qj_tally') toast('這位候選人已經不在名單裡，這筆唱票沒有記錄', 'bad');
        else if (r === 'denied') toast('只能刪除自己這支手機掃的票', 'bad');
        else if (r && typeof r === 'object' && ['dup', 'noin', 'bad', 'excess'].includes(r.r) && o.fn !== 'qj_checkout') note(o, r);
      } catch (e) {
        if (e instanceof NetErr) throw e;
        if (e.code === '28000') { logout('登入已失效，請重新登入。還沒上傳的紀錄會保留'); return; }
        toast('一筆操作被拒絕：' + e.message, 'bad');
      }
      Q.shift(); LS.set('queue', Q); changed = true;
    }
    const ns = await rpc('qj_state'); const sig = JSON.stringify(Object.assign({}, ns, {now: 0}));
    changed = changed || sig !== lastSig; lastSig = sig;
    S = ns; LS.set('snap', S); ROLE = S.role; LS.set('role', ROLE);
    online = true; lastSync = Date.now(); LS.set('lastSync', lastSync);
  } catch (e) {
    online = false;
    if (!(e instanceof NetErr) && e.code === '28000') { logout('登入已失效，請重新登入'); return; }
  } finally {
    syncing = false; netbar();
    // 輪詢時：資料沒變、管理頁、或正在輸入時不重畫，避免洗掉輸入中的內容
    const typing = document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName) && $('#main').contains(document.activeElement);
    if (!sheetOpen() && (!poll || (changed && tab !== 'admin' && !typing))) { changed = false; render(); }
  }
}
function note(o, r) {
  const u = o.a.p_unit || r.u || '';
  if (o.fn === 'qj_checkin' && r.r === 'dup') toast(`${u} 已在 ${r.st || '其他站'} ${tm(r.at)} 報到過`, 'bad');
  if (o.fn === 'qj_vote' && r.r === 'dup') toast('重複的票，已在 ' + (r.st || '其他站') + ' 計過', 'bad');
  if (o.fn === 'qj_vote' && r.r === 'noin') toast(`${r.u} 沒有報到，這張票不計`, 'bad');
  if (o.fn === 'qj_vote' && r.r === 'excess') toast(`${r.u} 受託超過 1/5，這張票不計`, 'bad');
  if (o.fn === 'qj_checkin' && r.r === 'bad') toast(`名冊裡沒有 ${u}，這筆報到沒有記錄`, 'bad');
  if (o.fn === 'qj_vote' && r.r === 'bad') toast('無效的票（不屬於這個議案）', 'bad');
}
function netbar() {
  const n = $('#net'), x = $('#netx');
  const age = lastSync ? Math.round((Date.now() - lastSync) / 1000) : null;
  n.classList.toggle('off', !online);
  x.textContent = !TOK ? (online ? '已連線，尚未登入' : '尚未連線') + (Q.length ? `・待上傳 ${Q.length} 筆` : '')
    : (online ? '已同步' : (lastSync ? '離線中，最後同步 ' + tm(lastSync) : '尚未連線')) + (Q.length ? `・待上傳 ${Q.length} 筆` : '') + (ST ? `・本機：${ST === '總站' ? '總站' : ST + ' 棟站'}` : '') + (S?.conf?.closed ? '・已封存' : '') + (online && age > 15 ? `（${age} 秒前）` : '');
  watermark();
}
setInterval(() => { if (TOK && document.visibilityState === 'visible') sync(true); else netbar(); }, 4000);
addEventListener('online', () => sync(true));

// ═══ 衍生資料：伺服器狀態＋本機待上傳 ══════════════════
function view() {
  const units = S?.units || [];
  const byId = new Map(units.map(u => [u.id, u])), byTok = new Map(units.map(u => [u.t, u])), byBt = new Map(units.map(u => [u.bt, u]));
  const gone = [];   // 本機待上傳的刪票（伺服器彙總裡還算著）
  const ck = new Map((S?.ck || []).map(c => [c.unit_id, Object.assign({}, c)]));
  const votes = new Map((S?.votes || []).map(v => [v.m + '|' + v.k, Object.assign({}, v)]));
  const tally = new Map((S?.cands || []).map(c => [c.id, c.n]));
  for (const o of Q) {
    const a = o.a;
    if (o.fn === 'qj_checkin' && !ck.get(a.p_unit)?.in_at) ck.set(a.p_unit, {unit_id: a.p_unit, in_at: a.p_at, in_st: a.p_st, proxy: !!a.p_proxy, proxy_rel: a.p_proxy?.rel, proxy_key: a.p_proxy?.key, proxy_label: a.p_proxy?.label, excess: !!o.ex, pend: 1});
    else if (o.fn === 'qj_checkout') { const c = ck.get(a.p_unit); if (c && !c.out_at) Object.assign(c, {out_at: a.p_at, out_st: a.p_st, pend: 1}); }
    else if (o.fn === 'qj_uncheck') { if (a.p_what === 'out') { const c = ck.get(a.p_unit); if (c) c.out_at = null; } else ck.delete(a.p_unit); }
    else if (o.fn === 'qj_vote') { const kk = o.u ? 'U:' + o.u : a.p_key, k = a.p_motion + '|' + kk; if (!votes.has(k)) votes.set(k, {m: a.p_motion, k: kk, c: a.p_choice, s: o.s, u: o.u, st: a.p_st, at: a.p_at, pend: 1, mine: true}); }
    else if (o.fn === 'qj_vote_del') { const k = a.p_motion + '|' + a.p_key, x = votes.get(k); if (x && !x.pend) gone.push(x); votes.delete(k); }
    else if (o.fn === 'qj_tally') tally.set(a.p_cand, Math.max(0, (tally.get(a.p_cand) || 0) + a.p_delta));
  }
  const N = units.length, TS = units.reduce((s, u) => s + +u.s, 0);
  const bldgs = [...new Set(units.map(u => u.b))];
  return {units, byId, byTok, byBt, ck, votes, gone, tally, N, TS, bldgs};
}
const isIn = (v, id) => !!v.ck.get(id)?.in_at;
const counted = (v, id) => { const c = v.ck.get(id); return !!(c && c.in_at && !c.excess); };
// 門檻。cat：'s' 重大事項（規約第7條第2項第1–5款）、'n' 一般事項。
// q 是出席門檻（gt 為 true 表示要「過半數」，不含剛好一半）；v 是同意門檻，v.s 為 null 表示只計出席人數、不計持分
function rules(cat) {
  const c = conf();
  if (c.rule === 'g') return cat === 's'
    ? {q: {n: 2 / 3, s: 2 / 3, min: 0, lab: '2/3 以上出席（規約第7條）'}, v: {n: 3 / 4, s: null, gt: false, lab: '出席人數 3/4 以上同意'}}
    : {q: {n: 1 / 2, s: 1 / 2, min: 0, gt: true, lab: '過半數出席（規約第7條）'}, v: {n: 1 / 2, s: null, gt: true, lab: '出席人數過半數同意'}};
  if (c.rule === 'g8') return {q: {n: 1 / 5, s: 1 / 5, min: 3, lab: '規約第8條 重新召集：3 人並 1/5 以上出席'}, v: {n: 1 / 2, s: null, gt: true, lab: '出席人數過半數同意'}};
  if (c.rule === '32') return {q: {n: 1 / 5, s: 1 / 5, min: 3, lab: '條例第32條 重新召集：3 人並 1/5 以上'}, v: {n: 1 / 2, s: 1 / 2, gt: true, lab: '出席人數及持分過半數同意'}};
  if (c.rule === 'c') return {q: {n: c.cp / 100, s: c.cs / 100, min: 0, lab: `自訂：人數 ${c.cp}%、持分 ${c.cs}% 以上`}, v: {n: c.vp / 100, s: c.vs / 100, gt: false, lab: `出席人數 ${c.vp}%、持分 ${c.vs}% 以上同意`}};
  return {q: {n: 2 / 3, s: 2 / 3, min: 0, lab: '條例第31條：2/3 以上出席'}, v: {n: 3 / 4, s: 3 / 4, gt: false, lab: '出席人數及持分 3/4 以上同意'}};
}
const needShare = () => !['g', 'g8'].includes(conf().rule);            // 同意門檻要不要算持分
const catOf = mo => (S?.motions || []).find(m => m.id === mo)?.cat === 's' ? 's' : 'n';
const mainCat = () => conf().rule === 'g' && conf().gq !== 'n' ? 's' : 'n';   // 整場的成會門檻：用規約第7條時由會議設定決定（2/3 或過半數）
const EPS = 1e-9;
const meets = (x, tot, p, gt) => gt ? x > tot * p + EPS : x >= tot * p - EPS;
function quorum(v, cat) {
  const R = rules(cat).q;
  const att = v.units.filter(u => counted(v, u.id));
  const n = att.length, s = att.reduce((a, u) => a + +u.s, 0);
  const needN = Math.max(R.min, R.gt ? Math.floor(v.N * R.n + EPS) + 1 : Math.ceil(v.N * R.n - EPS));
  const okN = v.N > 0 && n >= needN, okS = v.TS > 0 && meets(s, v.TS, R.s, R.gt);
  // 達標時間
  let hit = null;
  if (okN && okS) { const arr = att.map(u => ({t: v.ck.get(u.id).in_at, s: +u.s})).sort((a, b) => a.t < b.t ? -1 : 1); let cn = 0, cs = 0; for (const x of arr) { cn++; cs += x.s; if (cn >= needN && meets(cs, v.TS, R.s, R.gt)) { hit = x.t; break; } } }
  return {R, n, s, needN, okN, okS, ok: okN && okS, hit, gapN: Math.max(0, needN - n), gapS: Math.max(0, v.TS * R.s - s)};
}

// ═══ 共用 UI ════════════════════════════════════════
let toastT;
function toast(msg, kind = '', act) {
  const t = $('#toast'); t.className = 'on ' + kind; t.innerHTML = `<span>${esc(msg)}</span>` + (act ? `<button>${esc(act[0])}</button>` : '');
  if (act) t.querySelector('button').onclick = () => { t.className = ''; act[1](); };
  clearTimeout(toastT); toastT = setTimeout(() => { t.className = ''; }, act ? 6000 : 3200);
  if (navigator.vibrate) try { navigator.vibrate(kind === 'bad' ? [80, 60, 80] : 40); } catch (e) {}
}
const sheetOpen = () => $('#sheetbg').classList.contains('on');
function sheet(html, bind) { $('#sheet').innerHTML = html; $('#sheetbg').classList.add('on'); if (bind) bind($('#sheet')); }
function closeSheet() { $('#sheetbg').classList.remove('on'); render(); }
$('#sheetbg').addEventListener('click', e => { if (e.target.id === 'sheetbg') closeSheet(); });
// 需要按兩次的動作：第一次按下後按鈕變色、換字，並跳出提示；8 秒內再按一次才會執行
function confirm2(btn, fn, label = '再按一次確認') {
  const off = () => { clearTimeout(btn._t); delete btn.dataset.arm; btn.classList.remove('arm'); if (btn._o != null) btn.textContent = btn._o; };
  if (btn.dataset.arm) { off(); fn(); return; }
  btn._o = btn.textContent; btn.dataset.arm = 1; btn.textContent = label; btn.classList.add('arm');
  toast('還沒完成：請再按一次同一個按鈕確認');
  btn._t = setTimeout(off, 8000);
}
function qrSvg(text) { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag(2, 0).replace(/width="\d+px" height="\d+px"/, ''); }
function download(name, rows) {
  const csv = '﻿' + rows.map(r => r.map(x => { const s0 = String(x ?? ''), s = typeof x === 'string' && /^[=+\-@\t\r]/.test(s0) ? "'" + s0 : s0; return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], {type: 'text/csv;charset=utf-8'})); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
async function copyText(t) { try { await navigator.clipboard.writeText(t); toast('已複製', 'ok'); } catch (e) { toast('無法複製，請手動選取', 'bad'); } }

async function hmacHex(key, msg) {
  if (!key || !crypto.subtle) return '';
  const enc = new TextEncoder(), k = await crypto.subtle.importKey('raw', enc.encode(key), {name: 'HMAC', hash: 'SHA-256'}, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(msg)))].map(b => b.toString(16).padStart(2, '0')).join('');
}
// 浮水印：站別、裝置代碼、時間鋪滿畫面。擋不了截圖，但截圖和翻拍都會帶著來源。投影模式和列印不顯示。
let wmT = '';
// 浮水印的疏密（wmd）與清楚程度（wmo）各分 5 級，管理員在「管理 → 1」設定，所有裝置同步；沒設定時用第 3 級
const WMD = [[440, 276], [360, 226], [300, 188], [250, 157], [200, 126]], WMO = [[.05, 9], [.07, 9], [.1, 10], [.14, 10], [.2, 11]];
const wmLv = (x, pv) => { const n = Math.round(+(pv ?? x)); return n >= 1 && n <= 5 ? n : 3; };
let wmPv = null;   // 管理頁調整時的即時預覽（還沒儲存）
function watermark() {
  const d = new Date(), p = n => String(n).padStart(2, '0'), c = conf();
  const t = `${ST ? (ST === '總站' ? '總站' : ST + ' 棟站') + '・' : ''}${DEV}・${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  const ld = wmLv(c.wmd, wmPv?.d), lo = wmLv(c.wmo, wmPv?.o), key = t + '|' + ld + '|' + lo;
  if (key === wmT) return; wmT = key;
  const [w, h] = WMD[ld - 1], [op, fs] = WMO[lo - 1];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><text x="${w / 2}" y="${h / 2}" text-anchor="middle" transform="rotate(-24 ${w / 2} ${h / 2})" font-family="-apple-system,'PingFang TC','Noto Sans TC',sans-serif" font-size="${fs}" font-weight="600" fill="#808080" fill-opacity="${op}">${esc(t)}</text></svg>`;
  $('#wm').style.backgroundImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

// ═══ 掃描器 ═════════════════════════════════════════
let stream = null, scanCb = null, lastCode = '', lastAt = 0, scanN = 0, det = null;
async function openScan(title, cb) {
  beepInit(); scanCb = cb; scanN = 0; scanTick = 0; $('#scantitle').textContent = title; $('#scantitle').style.cssText = ''; $('#scanmsg').textContent = '對準 QR Code'; $('#scancount').textContent = ''; $('#frame').className = 'frame';
  $('#scanbox').classList.add('on');
  try {
    stream = await navigator.mediaDevices.getUserMedia({video: {facingMode: {ideal: 'environment'}, width: {ideal: 1920}, height: {ideal: 1080}}, audio: false});
    const v = $('#vid'); v.srcObject = stream; await v.play();
    try { await stream.getVideoTracks()[0].applyConstraints({advanced: [{focusMode: 'continuous'}]}); } catch (e) {}   // 支援的手機會持續自動對焦
    if ('BarcodeDetector' in window) { try { const f = await BarcodeDetector.getSupportedFormats(); if (f.includes('qr_code')) det = new BarcodeDetector({formats: ['qr_code']}); } catch (e) {} }
    loop();
  } catch (e) {
    $('#scanmsg').textContent = '無法開啟相機：請允許相機權限，或改用輸入戶別';
  }
}
function closeScan() { $('#scanbox').classList.remove('on'); if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; scanCb = null; render(); }
$('#scanclose').onclick = closeScan;
const cv = document.createElement('canvas'), cx = cv.getContext('2d', {willReadFrequently: true});
// 辨識一張畫面。三次裡有兩次只看取景框（畫面中央）那一塊，保留原本的解析度，小的 QR 才看得清楚；另一次看整個畫面，QR 沒對準中央也掃得到
let scanTick = 0;
function scanFrame(src, vw, vh, tick) {
  if (!vw || !vh) return null;
  if (tick % 3 !== 2) { const side = Math.round(Math.min(vw, vh) * 0.72), out = Math.min(720, side); cv.width = cv.height = out; cx.drawImage(src, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, out, out); return jsQR(cx.getImageData(0, 0, out, out).data, out, out, {inversionAttempts: 'dontInvert'}); }
  const w = Math.min(960, vw), h = Math.round(w * vh / vw); cv.width = w; cv.height = h; cx.drawImage(src, 0, 0, w, h); return jsQR(cx.getImageData(0, 0, w, h).data, w, h, {inversionAttempts: 'dontInvert'});
}
// 提示音：成功是兩聲上揚的短音，失敗是兩聲低音。要在使用者按了按鈕之後才能啟用
let AC = null;
function beepInit() { try { AC = AC || new (window.AudioContext || window.webkitAudioContext)(); if (AC.state === 'suspended') AC.resume(); if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) {} }
function beep(ok) {
  if (!AC) return;
  try { const t = AC.currentTime, tone = (f, at, d) => { const o = AC.createOscillator(), g = AC.createGain(); o.type = 'sine'; o.frequency.value = f; g.gain.setValueAtTime(0.0001, t + at); g.gain.exponentialRampToValueAtTime(0.6, t + at + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + at + d); o.connect(g); g.connect(AC.destination); o.start(t + at); o.stop(t + at + d + 0.03); };
    if (ok) { tone(1319, 0, 0.11); tone(1760, 0.1, 0.17); } else { tone(233, 0, 0.2); tone(196, 0.22, 0.28); } } catch (e) {}
}
async function loop() {
  if (!stream) return;
  const v = $('#vid'); let text = null;
  if (v.readyState >= 2) {
    try {
      if (det) { const r = await det.detect(v); if (r[0]) text = r[0].rawValue; }
      else { const r = scanFrame(v, v.videoWidth, v.videoHeight, scanTick++); if (r) text = r.data; }
    } catch (e) {}
  }
  if (text && !(text === lastCode && Date.now() - lastAt < 2500)) {
    lastCode = text; lastAt = Date.now();
    const r = scanCb ? scanCb(text) : {ok: false, msg: ''};
    const f = $('#frame'); f.className = 'frame ' + (r.ok ? 'ok' : 'bad'); $('#scanmsg').textContent = r.msg;
    beep(r.ok); if (r.ok) scanN++; $('#scancount').textContent = scanN ? `本次已掃 ${scanN} 張` : '';
    if (navigator.vibrate) try { navigator.vibrate(r.ok ? 60 : [90, 60, 90]); } catch (e) {}
    setTimeout(() => { f.className = 'frame'; }, 700);
    if (r.close) { setTimeout(closeScan, 500); return; }
  }
  setTimeout(loop, 110);
}
// QR 格式：QJ-U-<token> 資料袋／QJ-M<n>-<token> 記名議案票／QJ-T<n>-<token> 臨時動議票／QJ-S-<議案>-<流水號>-<持分> 無記名票
function parseQR(t) {
  t = String(t).trim(); let m;
  if ((m = t.match(/^QJ-U-([0-9a-f]+)$/i))) return {k: 'U', tok: m[1].toLowerCase()};
  if ((m = t.match(/^QJ-([MT]\d+)-([0-9a-f]+)$/i))) return {k: 'B', mo: m[1].toUpperCase(), tok: m[2].toLowerCase()};
  if ((m = t.match(/^QJ-S-([MT]\d+)-([0-9a-f]+)-([\d.]+)$/i))) return {k: 'S', mo: m[1].toUpperCase(), ser: m[2].toLowerCase(), s: +m[3]};
  return null;
}

// ═══ 動作 ═══════════════════════════════════════════
function proxyExcess(v, unitId, key) {
  if (!key) return false; const u = v.byId.get(unitId); let n = 0, s = 0;
  for (const c of v.ck.values()) if (c.in_at && c.proxy && !c.excess && c.proxy_key === key) { n++; s += +(v.byId.get(c.unit_id)?.s || 0); }
  return (n + 1) > v.N / 5 + EPS || (s + +u.s) > v.TS / 5 + EPS;
}
function doCheckin(id, proxy) {
  const v = view(); if (isIn(v, id)) { const c = v.ck.get(id); toast(`${id} 已在 ${c.in_st || ''} ${tm(c.in_at)} 報到過`, 'bad'); return {ok: false, msg: `${id} 已報到過`}; }
  const ex = proxy ? proxyExcess(v, id, proxy.key) : false;
  enqueue('qj_checkin', {p_unit: id, p_at: nowIso(), p_st: ST || '總站', p_proxy: proxy || null}, {ex});
  const msg = `${id} 報到完成（${proxy ? '委託：' + proxy.rel : '本人'}）` + (ex ? '・受託超過 1/5，此戶不計入出席' : '');
  toast(msg, ex ? 'bad' : 'ok', proxy ? null : ['改為委託', () => { enqueue('qj_uncheck', {p_unit: id, p_what: 'in', p_st: ST || '總站'}); proxySheet(id); }]);
  return {ok: true, msg};
}
function doCheckout(id) {
  const v = view(), c = v.ck.get(id);
  if (!c?.in_at) { toast(`${id} 沒有簽到紀錄`, 'bad'); return {ok: false, msg: `${id} 沒有簽到`}; }
  if (c.out_at) { toast(`${id} 已於 ${tm(c.out_at)} 簽退`, 'bad'); return {ok: false, msg: `${id} 已簽退過`}; }
  enqueue('qj_checkout', {p_unit: id, p_at: nowIso(), p_st: ST || '總站'}); toast(`${id} 簽退完成`, 'ok'); return {ok: true, msg: `${id} 簽退完成`};
}
function deskScan(text) {
  const p = parseQR(text); const v = view();
  if (!p || p.k !== 'U') return {ok: false, msg: p ? '這是選票，請掃資料袋上的 QR' : '不是本系統的 QR'};
  const u = v.byTok.get(p.tok); if (!u) return {ok: false, msg: '名冊裡找不到這戶，請確認名冊是否更新'};
  if (UI.dm === 'out') return doCheckout(u.id);
  if (u.pp?.rel) return doCheckin(u.id, u.pp);
  return doCheckin(u.id, null);
}
function voteScan(text) {
  const p = parseQR(text), v = view(), mo = UI.mo;
  if (!mo) return {ok: false, msg: '請先選擇議案'};
  if (!p || p.k === 'U') return {ok: false, msg: p ? '這是資料袋 QR，請掃選票' : '不是本系統的選票'};
  if (p.mo !== mo) return {ok: false, msg: `這張是 ${p.mo} 的票，目前在計 ${mo}`};
  let key, send, s, uid = null; const md = conf().mode;
  if (p.k === 'B') { if (md !== 'named') return {ok: false, msg: '目前設定為無記名，這是記名選票'}; const u = v.byBt.get(p.tok); if (!u) return {ok: false, msg: '名冊裡找不到這張票的戶別'}; if (!isIn(v, u.id)) return {ok: false, msg: `${u.id} 沒有報到，此票不計`}; if (!counted(v, u.id)) return {ok: false, msg: `${u.id} 受託超過 1/5，此票不計`}; key = 'U:' + u.id; send = 'B:' + p.tok; s = +u.s; uid = u.id; }
  else { if (md !== 'anon') return {ok: false, msg: '目前設定為記名，這是無記名選票'}; key = send = 'S:' + p.ser; s = p.s; }
  const old = v.votes.get(mo + '|' + key); if (old) return {ok: false, msg: `重複：已計為「${CH[old.c]}」`};
  enqueue('qj_vote', {p_motion: mo, p_key: send, p_choice: UI.ch, p_st: ST || '總站', p_at: nowIso()}, {s, u: uid});
  return {ok: true, msg: `${uid || (s ? '持分 ' + fmt(s, 4) : '無記名票')}：${CH[UI.ch]}`};
}
const CH = {Y: '同意', N: '反對', A: '棄權', X: '無效'};
const CHC = {Y: 'var(--accent)', N: 'var(--warn)', A: '#8a8378', X: 'var(--ink)'};   // 各類別的顏色：類別按鈕、掃描按鈕、掃描畫面的標題都用同一組
// 登出：登入憑證和從伺服器抓下來的資料會清掉；還沒上傳的紀錄、本機姓名對照、站別會留著
function logout(msg) { const t = TOK; TOK = ''; ROLE = ''; S = null; LS.set('tok', ''); LS.set('role', ''); LS.set('snap', null); if (t) rpc('qj_logout', {p_tok: t}).catch(() => {}); if (msg) toast(msg, 'bad'); render(); }

// ═══ 畫面：登入／初次設定 ════════════════════════════
async function loginView() {
  const m = $('#main'); $('#tabs').hidden = true;
  if (!CFG.url || !CFG.key) {
    m.innerHTML = `<section class="c s4"><div class="cap"><span>尚未設定</span></div><div class="verdict">還沒有連到 Supabase</div><p class="note">請依照資料夾裡的 README.md（操作手冊）第一部分：建立 Supabase 專案、執行 supabase/schema.sql，再把網址和金鑰填進 config.js。</p></section>`; return;
  }
  if (ready === null) { try { ready = (await rpc('qj_status')).ready; online = true; } catch (e) { online = false; netbar(); m.innerHTML = `<section class="c s4"><div class="verdict">連不上伺服器</div><p class="note">${esc(e.message)}。請確認網路，或 Supabase 專案是否被暫停。</p><button class="go" id="re">重試</button></section>`; $('#re').onclick = () => { ready = null; render(); }; return; } }
  const doLogin = async pw => { const r = await rpc('qj_login', {p_pin: pw, p_dev: DEV}); if (r?.r === 'locked') { toast('這個網路輸錯太多次，請 15 分鐘後再試', 'bad'); return false; } if (r?.r !== 'ok') { toast('密碼錯誤', 'bad'); return false; } TOK = r.token; ROLE = r.role; LS.set('tok', TOK); LS.set('role', ROLE); tab = ''; history.replaceState(null, '', location.pathname + location.search); await sync(); return true; };   // 登入後回到第一個可用的分頁
  if (!ready) {
    m.innerHTML = `<section class="c s2"><div class="cap"><span>第一次使用</span></div><div class="verdict">設定兩組密碼</div>
      <label class="f">管理密碼（10 碼以上，英文加數字，只給你或管委會）<input id="pa" type="password" autocomplete="new-password"></label>
      <label class="f">第一組工作人員密碼（8 碼以上，英文加數字；之後可以在管理頁新增更多組、分別設定權限）<input id="ps" type="text" autocomplete="off"></label>
      <button class="go big" id="go">儲存並登入</button><p class="note">設定後要修改，需要輸入目前的管理密碼。</p></section>`;
    $('#go').onclick = async () => { try { const r = await rpc('qj_setup', {p_admin: $('#pa').value, p_staff: $('#ps').value, p_old: null}); ready = true; if (r !== 'ok') { toast('密碼已經有人設定過了', 'bad'); render(); return; } await doLogin($('#pa').value); } catch (e) { toast(e.message, 'bad'); } };
    return;
  }
  m.innerHTML = `<section class="c s2"><div class="cap"><span>${esc(conf().title)}</span></div><div class="verdict">輸入密碼</div>
    <label class="f">密碼<input id="pin" type="password" inputmode="text" autocomplete="current-password"></label>
    <button class="go big" id="go">登入</button><p class="note">登入後這支裝置會保持登入，不會儲存密碼。</p></section>`;
  const go = async () => { try { await doLogin($('#pin').value); } catch (e) { toast(e.message, 'bad'); } };
  $('#go').onclick = go; $('#pin').onkeydown = e => { if (e.key === 'Enter') go(); };
}

// ═══ 分頁 ═══════════════════════════════════════════
// 功能代碼（跟伺服器一致）。管理員全部都能用；其他人看登入的那組密碼勾了哪些
const PERMS = {desk: '報到與簽退', vote: '議案計票', elect: '下屆委員唱票', board: '看總覽（出席統計）', report: '看報表（結果與下載）'};
const can = p => ROLE === 'admin' || (S?.perms || []).includes(p);
const TABS = () => [['board', '總覽'], ['desk', '報到'], ['vote', '計票'], ['elect', '下屆委員'], ['report', '報表']].filter(x => can(x[0])).concat(ROLE === 'admin' ? [['admin', '管理']] : []).concat([['me', '本機']]);
function tabsBar() {
  const t = TABS(); if (!t.find(x => x[0] === tab)) tab = t[0][0];
  const seg = $('#seg'); seg.innerHTML = '<i class="pill"></i>' + t.map(([k, l]) => `<b data-t="${k}" class="${k === tab ? 'on' : ''}">${l}</b>`).join('');
  $('#tabs').hidden = false;
  const on = seg.querySelector('b.on'), pill = seg.querySelector('.pill');
  requestAnimationFrame(() => { pill.style.width = on.offsetWidth + 'px'; pill.style.transform = `translateX(${on.offsetLeft}px)`; });
  seg.onclick = e => { const b = e.target.closest('b[data-t]'); if (!b) return; tab = b.dataset.t; history.replaceState(null, '', '#' + tab); render(); };
}
function render() {
  netbar();
  if (!TOK || !S) { loginView(); return; }
  if (!ST) { stationPick(); return; }
  tabsBar(); $('#sub').textContent = '國聚之境社區・' + conf().title + (conf().closed ? '（已封存）' : '');
  ({board: boardView, desk: deskView, vote: voteView, elect: electView, report: reportView, admin: adminView, me: meView}[tab] || meView)();
}
function stationPick() {
  const v = view(); $('#tabs').hidden = true;
  $('#main').innerHTML = `<section class="c s2"><div class="cap"><span>這支手機是</span></div><div class="verdict">選擇報到站</div>
    <div class="chips">${v.bldgs.map(b => `<b class="chip" data-s="${esc(b)}">${esc(b)} 棟站</b>`).join('')}<b class="chip" data-s="總站">總站（投影）</b></div>
    <p class="note">${v.bldgs.length ? '選了棟站，報到畫面會預設只看那一棟。之後可以在「本機」分頁切換。' : '名冊還沒匯入；請用管理密碼登入，到「管理」分頁匯入名冊。先選總站即可。'}</p></section>`;
  $('#main').onclick = e => { const c = e.target.closest('[data-s]'); if (!c) return; ST = c.dataset.s; LS.set('st', ST); if (ST !== '總站') { UI.full = 0; UI.df = 'in'; UI.dq = ''; saveUI(); } $('#main').onclick = null; render(); };
}

// ── 總覽 ──
function boardView() {
  const v = view(), mc = mainCat(), q = quorum(v, mc), c = conf(), r = rules(mc);
  const gap = x => `尚差 ${x.gapN} 戶${x.okS ? '' : `、持分 ${pct(x.gapS / (v.TS || 1))}`}`;
  const proxyN = [...v.ck.values()].filter(x => x.in_at && x.proxy).length, exN = [...v.ck.values()].filter(x => x.in_at && x.excess).length;
  const outN = [...v.ck.values()].filter(x => x.out_at).length;
  const bar = (val, tot, p, ok, lab) => `<div class="gauge"><i class="${ok ? 'ok' : ''}" style="width:${Math.min(100, tot ? val / tot * 100 : 0)}%"></i><div class="mk ${p > .7 ? 'rt' : ''}" style="left:${p * 100}%"><span>${esc(lab)}</span></div></div>`;
  const it = v.units.reduce((a, u) => { a[u.i || ''] = (a[u.i || ''] || 0) + 1; return a; }, {});
  const pre = v.units.filter(u => u.i === 'self' || u.i === 'proxy'), preS = pre.reduce((a, u) => a + +u.s, 0);
  const preOk = pre.length >= q.needN && meets(preS, v.TS, r.q.s, r.q.gt);
  $('#main').innerHTML = `
  <section class="c ${q.ok ? 'acc' : 'dark'} s4" style="--i:0"><div class="cap"><span>成會門檻：${esc(r.q.lab)}</span><span class="hideproj"><button class="go ghost" id="proj" style="min-height:34px;padding:0 14px;background:rgba(255,255,255,.15);color:inherit">投影模式</button></span></div>
    <div class="verdict">${!v.N ? '尚未匯入名冊' : q.ok ? '已達成會門檻，可以開會' : gap(q)}</div>
    <div class="note">${q.hit ? `於 ${tm(q.hit)} 達到門檻・` : ''}全社區 ${v.N} 戶・委託出席 ${proxyN} 戶${exN ? `（其中 ${exN} 戶受託超過 1/5，不計入）` : ''}${outN ? `・已簽退 ${outN} 戶` : ''}</div></section>
  <section class="c s2" style="--i:1"><div class="cap"><span>出席戶數</span><span>${q.okN ? '✓ 人數達標' : '未達'}</span></div>
    <div class="num">${q.n}<small>/ ${v.N} 戶</small></div>
    ${bar(q.n, v.N, q.needN / (v.N || 1), q.okN, `需 ${q.needN} 戶`)}<div class="note">${q.okN ? '人數已達門檻' : `還差 ${q.gapN} 戶`}</div></section>
  <section class="c s2" style="--i:2"><div class="cap"><span>出席持分</span><span>${q.okS ? '✓ 持分達標' : '未達'}</span></div>
    <div class="num">${pct(q.s / (v.TS || 1))}<small>/ 100%</small></div>
    ${bar(q.s, v.TS, r.q.s, q.okS, '門檻 ' + pct(r.q.s))}<div class="note">${q.okS ? '持分已達門檻' : `還差 ${pct(q.gapS / (v.TS || 1))}`}</div></section>
  <section class="c s2" style="--i:3"><div class="cap"><span>各棟報到</span><span>已到／總戶</span></div>
    <div class="bl">${v.bldgs.map(b => { const us = v.units.filter(u => u.b === b), n = us.filter(u => counted(v, u.id)).length; return `<b>${esc(b)} 棟</b><div class="bar2"><i style="width:${us.length ? n / us.length * 100 : 0}%"></i></div><span class="v">${n} / ${us.length}</span>`; }).join('') || '<span class="note">尚未匯入名冊</span>'}</div></section>
  <section class="c s2 hideproj" style="--i:4"><div class="cap"><span>會前預估（意願調查）</span><span>${preOk ? '可望成會' : '可能不足'}</span></div>
    <div class="gk"><div class="k"><span>親自出席</span><b>${it.self || 0}</b></div><div class="k"><span>委託出席</span><b>${it.proxy || 0}</b></div><div class="k"><span>不克出席</span><b>${it.no || 0}</b></div><div class="k"><span>未回覆</span><b>${it[''] || 0}</b></div></div>
    <div class="note">預估出席 ${pre.length} 戶、持分 ${pct(preS / (v.TS || 1))}；門檻需 ${q.needN} 戶、持分 ${pct(r.q.s)}。</div></section>`;
  $('#proj').onclick = async () => { document.body.classList.toggle('proj'); try { if (document.body.classList.contains('proj')) await document.documentElement.requestFullscreen(); else if (document.fullscreenElement) await document.exitFullscreen(); } catch (e) {} };
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) document.body.classList.remove('proj'); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && document.body.classList.contains('proj')) document.body.classList.remove('proj'); });

// ── 報到 ──
const floorsOf = us => { const g = new Map(); us.forEach(u => { const m = String(u.u).match(/^(\d+)/), k = m ? +m[1] : null; if (!g.has(k)) g.set(k, []); g.get(k).push(u); });
    return [...g.entries()].sort((a, z) => (a[0] ?? 1e9) - (z[0] ?? 1e9)).map(([k, arr]) => [k, arr.sort((a, z) => a.u < z.u ? -1 : a.u > z.u ? 1 : 0)]); };
// 多選：手動操作時一次勾很多戶，再一起簽到或簽退
let MS = false; const SEL = new Set();
function deskView() {
  const v = view(), sm = !!ST && ST !== '總站';   // 棟站：報到畫面只看自己那一棟
  if (!UI.bf && ST && ST !== '總站' && UI.bfSet !== 1) { UI.bf = ST; UI.bfSet = 1; saveUI(); }
  const bf = sm ? ST : UI.bf, pool = v.units.filter(u => !bf || u.b === bf);
  const st = u => { const c = v.ck.get(u.id); return !c?.in_at ? 'no' : (c.out_at ? 'out' : 'in'); };
  const cnt = {no: 0, in: 0, out: 0}; pool.forEach(u => cnt[st(u)]++);
  const qv = (UI.dq || '').trim().toLowerCase();
  const list = pool.filter(u => (UI.df === 'all' || st(u) === UI.df || (UI.df === 'in' && st(u) === 'out')) && (!qv || u.id.toLowerCase().includes(qv) || u.u.toLowerCase().includes(qv) || (NAMES[u.id] || '').includes(qv)));
  // 多選時能勾的戶：簽到模式勾「未到」、簽退模式勾「已到未簽退」；預登記委託的戶要單獨處理（需要代理人資料）
  const want = UI.dm === 'out' ? 'in' : 'no', elig = u => st(u) === want && (want === 'in' || !u.pp?.rel);
  if (!MS) SEL.clear(); else { const ok = new Set(list.filter(elig).map(u => u.id)); for (const id of [...SEL]) if (!ok.has(id)) SEL.delete(id); }
  // 清單跟意願調查同一種排法：依棟別分欄、依樓層分組，一戶一格
  const bl = v.bldgs.filter(b => !bf || b === bf), one = bl.length < 2;
  const dcell = u => { const c = v.ck.get(u.id), s = st(u);
    return `<button class="icell ${s === 'in' ? 'self' : s === 'out' ? 'proxy' : ''}${MS ? (elig(u) ? (SEL.has(u.id) ? ' sel' : '') : ' dim') : ''}" data-u="${esc(u.id)}"${MS && elig(u) ? ' data-ok="1"' : ''} title="${esc(u.id)}${NAMES[u.id] ? ' ' + esc(NAMES[u.id]) : ''}"><b>${esc(u.u)}</b><small>${s === 'no' ? (u.pp?.rel ? '未到・預登記委託' : '未到') : `${s === 'out' ? '已簽退' : c.proxy ? '委託' : '本人'} ${tm(s === 'out' ? c.out_at : c.in_at)}${c.excess ? '・超過1/5不計' : ''}${c.pend ? '・待上傳' : ''}`}</small>${qv && NAMES[u.id] ? `<small>${esc(NAMES[u.id])}</small>` : ''}</button>`; };
  $('#main').innerHTML = `
  <section class="c s4" style="--i:0">
    <div class="chips">${sm ? `<b style="font-size:20px;align-self:center">${esc(ST)} 棟報到站</b><span class="note" style="align-self:center">已到 ${cnt.in + cnt.out} / ${pool.length} 戶</span>` : `<b class="chip ${!UI.bf ? 'on' : ''}" data-b="">全部</b>${v.bldgs.map(x => `<b class="chip ${UI.bf === x ? 'on' : ''}" data-b="${esc(x)}">${esc(x)} 棟</b>`).join('')}`}
      <span style="flex:1"></span><b class="chip ghost" id="stc">${sm ? '切換站別' : '本機：' + esc(ST === '總站' ? '總站' : ST + ' 棟站')}</b></div>
    <div class="seg" id="dm"><b data-m="in" class="${UI.dm !== 'out' ? 'on' : ''}" style="${UI.dm !== 'out' ? 'background:var(--ink);border-radius:12px' : ''}">簽到</b><b data-m="out" class="${UI.dm === 'out' ? 'on' : ''}" style="${UI.dm === 'out' ? 'background:var(--ink);border-radius:12px' : ''}">簽退</b></div>
    <button class="go big acc" id="sc"><svg class="i"><use href="#scan"/></svg>掃描資料袋 QR ${UI.dm === 'out' ? '簽退' : '報到'}</button>
    <div class="scanbtn"><input type="search" id="dq" placeholder="或輸入戶別／姓名，按 Enter" value="${esc(UI.dq || '')}" autocomplete="off" enterkeyhint="go"></div>
    <div class="chips"><b class="chip ${UI.df === 'no' ? 'on' : ''}" data-f="no">未到<small>${cnt.no}</small></b><b class="chip ${UI.df === 'in' ? 'on' : ''}" data-f="in">已到<small>${cnt.in + cnt.out}</small></b><b class="chip ${UI.df === 'all' ? 'on' : ''}" data-f="all">全部<small>${pool.length}</small></b><span style="flex:1"></span><b class="chip ${MS ? 'on' : ''}" id="msb">${MS ? '結束多選' : '多選'}</b></div>
    <div class="igrid">${bl.map(b => { const us = list.filter(u => u.b === b); if (!us.length) return '';
      return `<div class="icol"><div class="ihd"><b>${esc(b)} 棟</b><small>${UI.df === 'no' ? '未到' : UI.df === 'in' ? '已到' : '顯示'} ${us.length} 戶</small>${MS ? '<button class="go ghost msel" data-allb="1">全選這一棟</button>' : ''}</div>
        ${floorsOf(us).map(([f, arr]) => `<div class="ifl">${f == null ? '其他' : f + ' 樓'}${MS ? '<button class="msel" data-allf="1">全選這層</button>' : ''}</div><div class="icells"${one ? ' style="grid-template-columns:repeat(auto-fill,minmax(104px,1fr))"' : ''}>${arr.map(dcell).join('')}</div>`).join('')}</div>`; }).join('') || '<p class="empty">沒有符合的戶</p>'}</div>
    <p class="note">${MS ? (want === 'no' ? '多選中：點「未到」的戶來勾選，再按下面的按鈕一次簽到，全部記為本人出席。委託出席和預登記委託的戶要結束多選後單獨點。' : '多選中：點「已到」的戶來勾選，再按下面的按鈕一次簽退。') : '綠色是已到、橘色是已簽退、灰色是未到。點任一戶可以報到、簽退或看明細；要一次處理很多戶請按右上的「多選」。'}</p>
    ${MS ? '<div style="height:120px"></div>' : ''}
  </section>
  ${MS ? `<div class="mbar"><b id="mn"></b><span style="flex:1"></span><button class="go ghost" id="mclr">清除勾選</button><button class="go" id="mgo">${want === 'no' ? '全部簽到（本人）' : '全部簽退'}</button></div>` : ''}
  <details class="c s4 hideproj" style="--i:1"><summary style="cursor:pointer;font-weight:600">本機姓名對照（選用，不會上傳）</summary>
    <p class="note">每行「棟別, 戶別, 持分, 所有權人」，跟管理員匯入的名冊同格式。只存在這支手機，方便核對證件。</p>
    <textarea id="nm" placeholder="A,2F,0.412,王小明"></textarea><button class="go" id="nmgo">存到本機</button></details>`;
  const m = $('#main');
  m.querySelectorAll('[data-b]').forEach(x => x.onclick = () => { UI.bf = x.dataset.b; saveUI(); render(); });
  m.querySelectorAll('[data-f]').forEach(x => x.onclick = () => { UI.df = x.dataset.f; saveUI(); render(); });
  m.querySelectorAll('#dm b').forEach(x => x.onclick = () => { UI.dm = x.dataset.m; saveUI(); render(); });
  $('#stc').onclick = () => { ST = ''; LS.set('st', ''); UI.bfSet = 0; saveUI(); render(); };
  $('#sc').onclick = () => openScan(UI.dm === 'out' ? '掃描簽退' : '掃描報到', deskScan);
  const dq = $('#dq'); dq.oninput = () => { UI.dq = dq.value; saveUI(); clearTimeout(dq._t); dq._t = setTimeout(() => { render(); const n = $('#dq'); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); };
  dq.onkeydown = e => { if (e.key !== 'Enter') return; const q = dq.value.trim().toLowerCase(); if (!q) return; const pq = parseQR(dq.value); if (pq) { const r = deskScan(dq.value); toast(r.msg, r.ok ? 'ok' : 'bad'); UI.dq = ''; saveUI(); render(); return; }
    const ex = pool.find(u => u.id.toLowerCase() === q || u.u.toLowerCase() === q) || v.units.find(u => u.id.toLowerCase() === q); const hits = ex ? [ex] : list; if (hits.length === 1) { UI.dq = ''; saveUI(); unitSheet(hits[0].id); } else toast(hits.length ? `有 ${hits.length} 戶符合，請點選` : '找不到', 'bad'); };
  const mcount = () => { const n = $('#mn'); if (n) n.textContent = `已勾 ${SEL.size} 戶`; const g = $('#mgo'); if (g) { if (g.dataset.arm) { clearTimeout(g._t); delete g.dataset.arm; g.classList.remove('arm'); g.textContent = g._o; } g.disabled = !SEL.size; } };
  const mset = (x, on) => { const id = x.dataset.u; if (on) SEL.add(id); else SEL.delete(id); x.classList.toggle('sel', on); };
  const mall = cells => { const cs = [...cells]; if (!cs.length) { toast(want === 'no' ? '這裡沒有可以勾的未到戶' : '這裡沒有可以勾的已到戶', 'bad'); return; } const on = !cs.every(x => SEL.has(x.dataset.u)); cs.forEach(x => mset(x, on)); mcount(); };
  m.querySelectorAll('[data-u]').forEach(x => x.onclick = () => { if (!MS) { unitSheet(x.dataset.u); return; } if (!x.dataset.ok) { toast(x.dataset.u + (want === 'no' ? ' 不是未到，或有預登記委託，請結束多選後單獨點' : ' 目前不能簽退'), 'bad'); return; } mset(x, !SEL.has(x.dataset.u)); mcount(); });
  $('#msb').onclick = () => { MS = !MS; SEL.clear(); render(); };
  if (MS) { mcount();
    m.querySelectorAll('[data-allf]').forEach(x => x.onclick = () => mall(x.parentElement.nextElementSibling.querySelectorAll('[data-ok]')));
    m.querySelectorAll('[data-allb]').forEach(x => x.onclick = () => mall(x.closest('.icol').querySelectorAll('[data-ok]')));
    $('#mclr').onclick = () => { SEL.clear(); m.querySelectorAll('.icell.sel').forEach(x => x.classList.remove('sel')); mcount(); };
    $('#mgo').onclick = e => { const n = SEL.size; if (!n) return; confirm2(e.target, () => { const ids = [...SEL], at = nowIso(), stn = ST || '總站';
      ids.forEach(id => Q.push(want === 'no' ? {id: rid(), fn: 'qj_checkin', a: {p_unit: id, p_at: at, p_st: stn, p_proxy: null}, ex: false} : {id: rid(), fn: 'qj_checkout', a: {p_unit: id, p_at: at, p_st: stn}}));
      LS.set('queue', Q); SEL.clear(); toast(`${ids.length} 戶${want === 'no' ? '簽到（本人）' : '簽退'}完成`, 'ok'); render(); sync(); }, `再按一次：${n} 戶${want === 'no' ? '簽到' : '簽退'}`); };
  }
  $('#nmgo').onclick = () => { const n = parseRoster($('#nm').value); n.rows.forEach(r => { if (r.name) NAMES[r.id] = r.name; }); LS.set('names', NAMES); toast(`已存 ${n.rows.length} 戶姓名到本機`, 'ok'); render(); };
}
function unitSheet(id) {
  const v = view(), u = v.byId.get(id), c = v.ck.get(id);
  if (!u) return;
  const info = c?.in_at ? `${c.proxy ? '委託出席（' + esc(c.proxy_rel || '') + (PXN[id] ? '：' + esc(PXN[id]) : c.proxy_label ? '：' + esc(c.proxy_label) : '') + '）' : '本人出席'}・${tm(c.in_at)} 於 ${esc(c.in_st || '')}${c.out_at ? `<br>已簽退 ${tm(c.out_at)}` : ''}${c.excess ? '<br><b style="color:var(--warn)">受託超過 1/5，此戶不計入出席</b>' : ''}` : '尚未報到';
  sheet(`<h3>${esc(id)}</h3><div class="note">${esc(NAMES[id] || '')} 持分 ${pct(u.s / (v.TS || 1))}${u.pp?.rel ? `・預登記委託：${esc(u.pp.rel)}${u.pp.label ? '（' + esc(u.pp.label) + '）' : ''}` : ''}</div><div>${info}</div>
    ${!c?.in_at ? `<button class="go big acc" id="a1">本人報到</button><button class="go big ghost" id="a2">委託出席報到…</button>` :
      `${!c.out_at ? '<button class="go big acc" id="a3">簽退</button>' : '<button class="go ghost" id="a4">取消簽退</button>'}<button class="go ghost" id="a5">取消報到</button>`}
    <button class="go ghost" id="ax">關閉</button>`, s => {
    const on = (k, f) => { const b = s.querySelector(k); if (b) b.onclick = f; };
    on('#a1', () => { closeSheet(); doCheckin(id, null); });
    on('#a2', () => proxySheet(id));
    on('#a3', () => { closeSheet(); doCheckout(id); });
    on('#a4', () => { enqueue('qj_uncheck', {p_unit: id, p_what: 'out', p_st: ST || '總站'}); closeSheet(); });
    on('#a5', e => confirm2(e.target, () => { enqueue('qj_uncheck', {p_unit: id, p_what: 'in', p_st: ST || '總站'}); closeSheet(); toast(`${id} 已取消報到`); }));
    on('#ax', closeSheet);
  });
}
function proxySheet(id) {
  const v = view(), u = v.byId.get(id), pp = u?.pp || {};
  sheet(`<h3>${esc(id)} 委託出席</h3><p class="note">請核對委託書：委託人簽章、代理人簽章、關係勾選。依第27條，代理人只能是以下關係。</p>
    <label class="f">與委託人的關係<select id="rel">${REL.map(r => `<option ${pp.rel === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <label class="f" id="ownw">代理人的戶別（代理人是本社區區分所有權人時）<input id="pu" type="text" placeholder="例如 B-5F-2" value="${esc(pp.label || '')}" autocomplete="off"></label>
    <label class="f">代理人姓名（只存在這支手機，用來判斷同一人代理幾戶）<input id="pn" type="text" value="${esc(PXN[id] || '')}" autocomplete="off"></label>
    <div class="note" id="pxinfo"></div>
    <button class="go big acc" id="okb">確認委託報到</button><button class="go ghost" id="ax">取消</button>`, s => {
    const upd = () => { const key = pkey(); let n = 0; for (const c of v.ck.values()) if (c.in_at && c.proxy && c.proxy_key === key) n++;
      s.querySelector('#pxinfo').textContent = key ? `此代理人目前已代理 ${n} 戶；上限為總戶數 1/5（${fmt(v.N / 5, 1)} 戶）且持分 1/5，超過的部分不計入出席。` : ''; };
    const pkey = () => { const pu = s.querySelector('#pu').value.trim().toUpperCase(), pn = normName(s.querySelector('#pn').value); return pu ? 'U:' + pu : (pn ? 'N:' + hash((conf().salt || '') + pn) : ''); };
    s.querySelector('#pu').oninput = upd; s.querySelector('#pn').oninput = upd; upd();
    s.querySelector("#okb").onclick = () => { const rel = s.querySelector('#rel').value, pu = s.querySelector('#pu').value.trim().toUpperCase(), pn = s.querySelector('#pn').value.trim();
      if (!pu && !pn) { toast('請填代理人戶別或姓名', 'bad'); return; }
      if (pn) { PXN[id] = pn; LS.set('pxnames', PXN); }
      closeSheet(); doCheckin(id, {rel, key: pkey(), label: pu || ''}); };
    s.querySelector('#ax').onclick = closeSheet;
  });
}

// ── 計票 ──
function motionsList() { const ms = (S?.motions || []).slice(); return ms.sort((a, b) => (a.kind === b.kind ? a.seq - b.seq : a.kind === 'motion' ? -1 : 1)); }
function tallyMotion(v, mo) {
  const cat = catOf(mo), qm = quorum(v, mainCat()), q = quorum(v, cat), R = rules(cat).v,   // qm：整場有沒有成會；q：這一類議案要的出席（重大事項要 2/3）
    g = S?.agg?.[mo] || {}, headOnly = R.s == null;
  const by = {}; for (const k of ['Y', 'N', 'A', 'X']) by[k] = {n: +(g[k]?.n || 0), s: +(g[k]?.s || 0)};
  let tot = +(g.tot || 0), excl = +(g.excl || 0);
  const ok = x => !x.u || counted(v, x.u);   // 記名票：該戶要已報到且未超過委託上限才計入
  for (const x of v.votes.values()) if (x.m === mo && x.pend && by[x.c]) { if (ok(x)) { by[x.c].n++; by[x.c].s += +x.s; tot++; } else excl++; }
  for (const x of v.gone) if (x.m === mo && by[x.c]) { if (ok(x)) { by[x.c].n = Math.max(0, by[x.c].n - 1); by[x.c].s = Math.max(0, by[x.c].s - +x.s); tot = Math.max(0, tot - 1); } else excl = Math.max(0, excl - 1); }
  const okN = q.n > 0 && meets(by.Y.n, q.n, R.n, R.gt), okS = headOnly || (q.s > 0 && meets(by.Y.s, q.s, R.s, R.gt));
  const needN = R.gt ? Math.floor(q.n * R.n + EPS) + 1 : Math.ceil(q.n * R.n - EPS);
  return {by, okN, okS, qok: qm.ok && q.ok, why: !qm.ok ? '還沒成會' : !q.ok ? '出席未達 2/3，重大事項不能表決' : '', pass: qm.ok && q.ok && okN && okS, cat, headOnly, qlab: rules(cat).q.lab, needN, att: q.n, attS: q.s, none: Math.max(0, q.n - tot), over: Math.max(0, tot - q.n), tot, excl, R};
}
const used = (v, m) => m.kind !== 'temp' || !!m.title || [...v.votes.values()].some(x => x.m === m.id) || !!(S?.agg?.[m.id]?.tot || S?.agg?.[m.id]?.excl);
function voteView() {
  const v = view(), ms = motionsList();
  if (!ms.find(m => m.id === UI.mo)) UI.mo = ms[0]?.id || '';
  const m = ms.find(x => x.id === UI.mo), t = m ? tallyMotion(v, m.id) : null;
  const man = m ? S?.agg?.[m.id]?.man : null, manN = man ? ['Y', 'N', 'A', 'X'].reduce((a, k) => a + (+man[k] || 0), 0) : 0;   // 手動輸入的張數
  // 臨時動議：選票是事先印好的（有預留的案數），但畫面上用到才顯示；按「＋ 臨時動議」啟用下一案
  const shown = ms.filter(x => used(v, x) || x.id === UI.mo), nextT = ms.find(x => x.kind === 'temp' && !used(v, x) && x.id !== UI.mo);
  const tempAll = ms.filter(x => x.kind === 'temp').length, tempLeft = ms.filter(x => x.kind === 'temp' && !used(v, x) && x.id !== UI.mo).length;
  const recent = m ? [...v.votes.values()].filter(x => x.m === m.id && (x.mine || x.pend)).sort((a, b) => a.at < b.at ? 1 : -1).slice(0, 12) : [];
  $('#main').innerHTML = !ms.length ? `<section class="c s4"><p class="empty">還沒有設定議案。請用管理密碼到「管理」分頁新增議案。</p></section>` : `
  <section class="c s4" style="--i:0"><div class="chips">${shown.map(x => `<b class="chip ${x.id === UI.mo ? 'on' : ''}" data-m="${esc(x.id)}">${x.kind === 'temp' ? '臨時動議 ' + x.seq : '議案 ' + x.seq}</b>`).join('')}${tempAll ? `<b class="chip" id="addt" style="border-style:dashed">＋ 臨時動議<small>還可以加 ${tempLeft} 案</small></b>` : ''}</div>
    <div class="verdict" style="font-size:20px">${esc(m.title || (m.kind === 'temp' ? '（案由未填）' : ''))}${conf().rule === 'g' ? ` <span class="tag ${t.cat === 's' ? 'd' : 'ok'}" style="vertical-align:middle;font-size:15px;padding:5px 14px;margin-left:6px">${t.cat === 's' ? '重大事項：3/4 同意' : '一般事項：過半同意'}</span>` : ''}</div>
    ${m.kind === 'temp' ? `<div class="scanbtn"><input type="text" id="tt" placeholder="輸入臨時動議案由" value="${esc(m.title || '')}"><button class="go ghost" id="ttgo">儲存</button></div>` : ''}
    <div class="note">先把選票分成同意、反對、棄權、無效四疊；選好下面的類別，再掃那一疊。</div>
    <div class="choice">${['Y', 'N', 'A', 'X'].map(k => `<b class="${k} ${UI.ch === k ? 'on' : ''}" data-c="${k}">${CH[k]}</b>`).join('')}</div>
    <button class="go big" id="sc" style="background:${CHC[UI.ch] || 'var(--accent)'}"><svg class="i"><use href="#scan"/></svg>掃描「${CH[UI.ch]}」選票</button>
    ${conf().mode === 'named' ? `<div class="scanbtn"><input type="search" id="vq" placeholder="QR 掃不到時：輸入戶別，按 Enter" autocomplete="off"></div>` : ''}
    ${!needShare() && can('vote') ? `<details id="mnd" ${UI.mn ? 'open' : ''}><summary style="cursor:pointer;font-weight:600">手動輸入票數（人工點票時用）${man ? ` <span class="tag g">已手動輸入 ${manN} 張</span>` : ''}</summary>
      <p class="note" style="margin:8px 0">輸入人工點出來的張數。這些張數會<b>加在掃描的張數上</b>，同一疊票不要又掃描又輸入。全部填 0 就是取消手動輸入。每次儲存都會留下操作紀錄。</p>
      <div class="choice">${['Y', 'N', 'A', 'X'].map(k => `<label class="f">${CH[k]}<input type="number" min="0" max="9999" inputmode="numeric" data-mn="${k}" value="${+man?.[k] || 0}"></label>`).join('')}</div>
      <button class="go" id="mngo" style="margin-top:10px">儲存手動票數</button></details>` : ''}
  </section>
  <section class="c ${t.pass ? 'acc' : 'dark'} s2" style="--i:1"><div class="cap"><span>${esc(t.R.lab)}</span><span>目前結果</span></div>
    <div class="verdict">${!t.qok ? esc(t.why) : t.pass ? '通過' : '未通過'}</div>
    <div class="gk" style="grid-template-columns:repeat(2,minmax(0,1fr))"><div class="k"><span>同意戶數</span><b>${t.by.Y.n} / ${t.att}</b><small>需 ${t.needN} 戶 ${t.okN ? '✓' : ''}</small></div>
      ${t.headOnly ? `<div class="k"><span>出席</span><b>${t.qok ? '已達門檻' : '未達門檻'}</b><small>${esc(t.qlab)}</small></div>` : `<div class="k"><span>同意持分（占出席）</span><b>${pct(t.attS ? t.by.Y.s / t.attS : 0)}</b><small>門檻 ${t.R.gt ? '超過' : ''}${pct(t.R.s)} ${t.okS ? '✓' : ''}</small></div>`}</div>
    <div class="note">出席以「已報到且未超過委託上限」計，共 ${t.att} 戶。${t.headOnly ? '依規約，同意只計出席人數，不計持分。' : ''}${t.qok ? '' : `<b>${esc(t.why)}，目前不能作成決議。</b>`}</div></section>
  <section class="c s2" style="--i:2"><div class="cap"><span>開票明細</span><span>${man ? `共 ${t.tot} 張（其中手動輸入 ${manN} 張）` : `已掃 ${t.tot} 張`}</span></div>
    <div class="tw"><table><tr><th>類別</th><th class="r">張數</th><th class="r">${t.headOnly ? '' : '持分'}</th></tr>
      ${['Y', 'N', 'A', 'X'].map(k => `<tr><td>${CH[k]}</td><td class="r">${t.by[k].n}</td><td class="r">${t.headOnly ? '' : pct(t.by[k].s / (v.TS || 1))}</td></tr>`).join('')}
      <tr><td>出席未投（推算）</td><td class="r">${t.none}</td><td class="r"></td></tr></table></div>
    <div class="note">「出席未投」要等反對、棄權、無效都掃完才準。</div>
    ${t.excl ? `<div class="note" style="color:var(--warn)">另有 ${t.excl} 張不計入（該戶已取消報到，或受託超過 1/5）。</div>` : ''}
    ${t.over ? `<div class="note" style="color:var(--warn)"><b>票數比出席戶數多 ${t.over} 張，請清點紙本選票。</b></div>` : ''}
    ${recent.length ? `<div class="cap"><span>本機最近掃描</span></div><div class="ulist">${recent.map(x => `<div class="urow" style="cursor:default"><span class="u" style="font-size:14px">${esc(x.u || (+x.s ? '持分 ' + fmt(x.s, 4) : '無記名票'))}</span><span class="w"><small>${CH[x.c]}・${tm(x.at)}${x.pend ? '・待上傳' : ''}</small></span><button class="go ghost" style="min-height:36px" data-del="${esc(x.k)}">刪除</button></div>`).join('')}</div>` : ''}
  </section>`;
  if (!ms.length) return;
  const mm = $('#main');
  mm.querySelectorAll('[data-m]').forEach(x => x.onclick = () => { UI.mo = x.dataset.m; saveUI(); render(); });
  const mnd = $('#mnd'); if (mnd) { mnd.ontoggle = () => { UI.mn = mnd.open ? 1 : 0; saveUI(); };
    $('#mngo').onclick = async () => { const g = k => Math.max(0, Math.min(9999, Math.floor(+mm.querySelector(`[data-mn="${k}"]`).value || 0)));
      try { const r = await rpc('qj_manual_set', {p_motion: m.id, p_y: g('Y'), p_n: g('N'), p_a: g('A'), p_x: g('X'), p_st: ST || '總站'});
        if (r === 'ok') toast('手動票數已儲存', 'ok'); else toast({noperm: '這組密碼沒有計票的權限', closed: '會議已封存', needshare: '目前的門檻要計算持分，不能用手動輸入'}[r] || '輸入的數字不正確', 'bad');
        if (document.activeElement) document.activeElement.blur(); await sync(); } catch (e) { toast(e.message, 'bad'); } }; }
  const addt = $('#addt'); if (addt) addt.onclick = () => { if (!nextT) { toast('預留的臨時動議選票已經用完。要再加，請到「管理 → 1」增加預留案數並加印選票', 'bad'); return; }
    UI.mo = nextT.id; saveUI(); render(); setTimeout(() => { const i = $('#tt'); if (i) i.focus(); }, 60); toast(`臨時動議 ${nextT.seq}：請輸入案由後按儲存`); };
  mm.querySelectorAll('[data-c]').forEach(x => x.onclick = () => { UI.ch = x.dataset.c; saveUI(); render(); });
  $('#sc').onclick = () => { openScan(`${m.kind === 'temp' ? '臨時動議' : '議案'} ${m.seq}：掃「${CH[UI.ch]}」`, voteScan); $('#scantitle').style.cssText = `background:${CHC[UI.ch]};padding:6px 14px;border-radius:999px`; };
  mm.querySelectorAll('[data-del]').forEach(x => x.onclick = () => confirm2(x, () => { enqueue('qj_vote_del', {p_motion: m.id, p_key: x.dataset.del, p_st: ST || '總站'}); }, '確認刪除'));
  const tt = $('#ttgo'); if (tt) tt.onclick = async () => { try { const r = await rpc('qj_motion_title', {p_id: m.id, p_title: $('#tt').value.trim()}); if (r === 'locked') toast('已經開始計票，案由只能由管理員修改', 'bad'); else if (r === 'closed') toast('會議已封存', 'bad'); else toast('已儲存', 'ok'); sync(); } catch (e) { toast(e.message, 'bad'); } };
  const vq = $('#vq'); if (vq) vq.onkeydown = e => { if (e.key !== 'Enter') return; const q = vq.value.trim().toUpperCase(); const u = v.units.find(x => x.id.toUpperCase() === q) || v.units.filter(x => x.u.toUpperCase() === q).length === 1 && v.units.find(x => x.u.toUpperCase() === q);
    if (!u) { toast('找不到這個戶別', 'bad'); return; } const r = voteScan(`QJ-${m.id}-${u.bt}`); toast(r.msg, r.ok ? 'ok' : 'bad'); vq.value = ''; };
}

// ── 選舉 ──
// 選舉結果（規約第11條）：各棟依票數取前幾名；不分區是各棟名額選完後，剩下的人不分棟比票數；每棟另取候補 1 名
function electResult(v) {
  const c = conf(), cands = (S?.cands || []).map(x => ({...x, n: v.tally.get(x.id) || 0}));
  const won = new Set(), atl = new Set(), alts = new Set(), ties = new Set(), byB = {};
  const ord = (a, z) => z.n - a.n || (+z.lot || 0) - (+a.lot || 0) || a.q - z.q, same = (a, z) => a.n === z.n && (+a.lot || 0) === (+z.lot || 0);   // 同票時，登記抽籤抽中的排前面
  for (const b of [...new Set(cands.map(x => x.b))]) {
    const arr = cands.filter(x => x.b === b).sort(ord), seats = +(c.seats?.[b] || 0); byB[b] = arr;
    arr.slice(0, seats).forEach(x => { if (x.n > 0) won.add(x.id); });
    if (seats && arr[seats] && same(arr[seats], arr[seats - 1]) && arr[seats].n > 0) arr.filter(x => same(x, arr[seats - 1])).forEach(x => ties.add(x.id));
  }
  const AL = +(c.seats?.['不分區'] || 0), rest = cands.filter(x => !won.has(x.id) && x.n > 0).sort(ord);
  rest.slice(0, AL).forEach(x => atl.add(x.id));
  if (AL && rest[AL] && same(rest[AL], rest[AL - 1])) rest.filter(x => same(x, rest[AL - 1])).forEach(x => ties.add(x.id));
  for (const b of Object.keys(byB)) {
    const r2 = byB[b].filter(x => !won.has(x.id) && !atl.has(x.id) && x.n > 0); if (!r2[0]) continue;
    alts.add(r2[0].id); if (r2[1] && same(r2[1], r2[0])) r2.filter(x => same(x, r2[0])).forEach(x => ties.add(x.id));
  }
  const nm = set => cands.filter(x => set.has(x.id)).sort(ord);
  return {cands, won, atl, alts, ties, byB, AL, atlList: nm(atl), altList: nm(alts)};
}
function electView() {
  const v = view(), c = conf(), E = electResult(v), bs = Object.keys(E.byB), q = quorum(v);
  if (!bs.includes(UI.eb)) UI.eb = bs[0] || '';
  const arr = E.byB[UI.eb] || [];
  $('#main').innerHTML = !bs.length ? `<section class="c s4"><p class="empty">還沒有設定候選人。請用管理密碼到「管理」分頁新增。</p></section>` : `
  <section class="c s4" style="--i:0"><div class="chips">${bs.map(b => `<b class="chip ${b === UI.eb ? 'on' : ''}" data-b="${esc(b)}">${esc(b)} 棟<small>${+c.seats?.[b] || 0} 席</small></b>`).join('')}</div>
    <div class="note">唱票時每唱一張就按一次「＋1」；按錯用「−1」修正。無效票不用按。人工點完票要直接填總票數，或要登記同票抽籤的結果，按候選人那一列的「手動」。每一次都會留下紀錄。</div>
    ${arr.some(x => x.n > q.n) ? '<div class="note" style="color:var(--warn)"><b>有候選人的票數超過出席戶數，請核對。</b></div>' : ''}
    ${arr.map(x => `<div class="cand ${E.won.has(x.id) || E.atl.has(x.id) ? 'won' : ''}"><div><b style="font-size:17px">${esc(x.l).split(' ').map(t => `<span style="white-space:nowrap">${t}</span>`).join(' ')}</b>${E.won.has(x.id) ? ' <span class="tag ok">當選</span>' : ''}${E.atl.has(x.id) ? ' <span class="tag ok">不分區當選</span>' : ''}${E.ties.has(x.id) ? ' <span class="tag d">同票，需抽籤</span>' : ''}${E.alts.has(x.id) ? ' <span class="tag g">候補</span>' : ''}${+x.lot ? ' <span class="tag g">抽籤抽中</span>' : ''}</div>
      <button class="go ghost" data-me="${esc(x.id)}" style="min-height:48px">手動</button><span class="n">${x.n}</span><button class="go ghost" data-d="${esc(x.id)}" style="min-height:48px">−1</button><button class="go acc plus" data-p="${esc(x.id)}">＋1</button></div>`).join('')}
  </section>
  <section class="c s4" style="--i:1"><div class="cap"><span>目前結果</span><span>${bs.map(b => `${esc(b)} 棟 ${+c.seats?.[b] || 0} 席`).join('・')}・不分區 ${E.AL} 席</span></div>
    <div class="note" style="color:var(--ink)">${bs.map(b => `${esc(b)} 棟當選：${E.byB[b].filter(x => E.won.has(x.id)).map(x => esc(x.l) + ' ' + x.n + ' 票').join('、') || '—'}`).join('<br>')}
      <br>不分區當選：${E.atlList.map(x => esc(x.l) + ' ' + x.n + ' 票').join('、') || '—'}
      <br>候補：${bs.map(b => `${esc(b)} 棟 ${E.byB[b].filter(x => E.alts.has(x.id)).map(x => esc(x.l) + ' ' + x.n + ' 票').join('、') || '—'}`).join('；')}</div>
    <div class="note">不分區是各棟名額選完後，從剩下的人裡不分棟取最高票；候補是每棟從還沒當選的人裡取最高票。同票時請現場抽籤，再按那位候選人的「手動」登記抽中的人，系統會把他排在同票的人前面。</div></section>`;
  const m = $('#main');
  m.querySelectorAll('[data-b]').forEach(x => x.onclick = () => { UI.eb = x.dataset.b; saveUI(); render(); });
  m.querySelectorAll('[data-me]').forEach(x => x.onclick = () => tallySheet(E.cands.find(k => k.id === x.dataset.me), E.ties.has(x.dataset.me)));
  m.querySelectorAll('[data-p]').forEach(x => x.onclick = () => enqueue('qj_tally', {p_cand: x.dataset.p, p_delta: 1, p_st: ST || '總站'}));
  m.querySelectorAll('[data-d]').forEach(x => x.onclick = () => enqueue('qj_tally', {p_cand: x.dataset.d, p_delta: -1, p_st: ST || '總站'}));
}

// 手動更新一位候選人：直接填總票數、登記同票抽籤結果（需要網路，不走離線佇列）
function tallySheet(x, tied) {
  if (!x) return;
  if (Q.some(o => o.fn === 'qj_tally')) { toast('還有唱票紀錄沒上傳，等同步完再手動修改', 'bad'); return; }
  sheet(`<h3>手動更新：${esc(x.l)}</h3>
    <label class="f">總票數（目前 ${x.n} 票）<input id="tn" type="number" inputmode="numeric" min="0" max="9999" value="${x.n}"></label>
    <label class="note" style="display:flex;gap:10px;align-items:center;cursor:pointer;color:var(--ink);font-size:15px"><input type="checkbox" id="tl" style="width:22px;height:22px;flex:none" ${+x.lot ? 'checked' : ''}> 同票抽籤時抽中（排在同票的人前面）</label>
    <p class="note">${tied ? '這位候選人目前與別人同票。現場抽籤後，在抽中的那一位勾選上面這一項。' : '只有在同票時，抽籤的勾選才會影響結果。'}修改會記在操作紀錄裡。</p>
    <button class="go big acc" id="okb">儲存</button><button class="go ghost" id="ax">取消</button>`, s => {
    s.querySelector('#okb').onclick = async () => { const n = Math.round(+s.querySelector('#tn').value), lot = s.querySelector('#tl').checked ? 1 : 0;
      if (!(n >= 0 && n <= 9999)) { toast('票數請填 0 到 9999', 'bad'); return; }
      try { const r = await rpc('qj_tally_set', {p_cand: x.id, p_n: n, p_lot: lot, p_st: ST || '總站'});
        if (r !== 'ok') { toast(r === 'noperm' ? '這組密碼沒有唱票的權限' : r === 'closed' ? '會議已封存，不能修改' : '沒有儲存，請再試一次', 'bad'); return; }
        closeSheet(); toast(`${x.l}：${n} 票${lot ? '・抽籤抽中' : ''}`, 'ok'); await sync(true); render(); } catch (e) { toast(e.message, 'bad'); } };
    s.querySelector('#ax').onclick = closeSheet; });
}

// ── 報表 ──
function reportView() {
  const v = view(), mc = mainCat(), q = quorum(v, mc), c = conf(), E = electResult(v), ms = motionsList();
  const ins = v.units.filter(u => isIn(v, u.id)), fee = ins.filter(u => v.ck.get(u.id).out_at);
  const feeSum = fee.reduce((a, u) => a + (v.ck.get(u.id).proxy ? +c.feeProxy : +c.feeSelf), 0);
  const sum = [`國聚之境社區 ${c.title} 出席與表決摘要`, `全社區 ${v.N} 戶；出席 ${q.n} 戶（${pct(q.n / (v.N || 1))}），出席持分 ${pct(q.s / (v.TS || 1))}。${q.ok ? `於 ${tm(q.hit)} 達到成會門檻（${rules(mc).q.lab}）。` : `未達成會門檻（${rules(mc).q.lab}）。`}`]
    .concat(ms.filter(m => used(v, m)).map(m => { const t = tallyMotion(v, m.id), nm = `${m.kind === 'temp' ? '臨時動議' : '議案'}${m.seq}「${m.title || ''}」${c.rule === 'g' ? (t.cat === 's' ? '（重大事項）' : '（一般事項）') : ''}`; return !t.tot ? `${nm}：尚未計票。` : `${nm}：出席 ${t.att} 戶，同意 ${t.by.Y.n} 戶${t.headOnly ? `（需 ${t.needN} 戶）` : `（占出席持分 ${pct(t.attS ? t.by.Y.s / t.attS : 0)}）`}、反對 ${t.by.N.n}、棄權 ${t.by.A.n}、無效 ${t.by.X.n}，${!t.qok ? t.why + '，未能決議' : t.pass ? '通過' : '未通過'}。`; }))
    .concat(Object.keys(E.byB).length ? [`管理委員選舉當選：${Object.keys(E.byB).map(b => b + '棟 ' + (E.byB[b].filter(x => E.won.has(x.id)).map(x => x.l + '（' + x.n + '票）').join('、') || '無')).join('；')}；不分區 ${E.atlList.map(x => x.l + '（' + x.n + '票）').join('、') || '無'}；候補：${E.altList.map(x => x.b + '棟 ' + x.l + '（' + x.n + '票）').join('、') || '無'}。`] : []).join('\n');
  $('#main').innerHTML = `
  <section class="c s2" style="--i:0"><div class="cap"><span>會議摘要</span></div><div class="note" style="white-space:pre-wrap;color:var(--ink)">${esc(sum)}</div><button class="go" id="cp">複製摘要</button></section>
  <section class="c s2" style="--i:1"><div class="cap"><span>下載（Excel 可直接開）</span></div>
    <button class="go ghost" id="d1"><svg class="i"><use href="#dl"/></svg>出席明細</button>
    <button class="go ghost" id="d2"><svg class="i"><use href="#dl"/></svg>出席費名單（${fee.length} 戶，共 ${feeSum.toLocaleString()} 元）</button>
    <button class="go ghost" id="d3"><svg class="i"><use href="#dl"/></svg>未到名單</button>
    <button class="go ghost" id="d4"><svg class="i"><use href="#dl"/></svg>表決結果</button>
    <button class="go ghost" id="d5"><svg class="i"><use href="#dl"/></svg>選舉結果</button>
    <p class="note">出席費：簽到＋簽退都完成者，本人 ${+c.feeSelf || 0} 元、委託 ${+c.feeProxy || 0} 元。姓名只會出現在有匯入本機姓名的手機上。</p></section>
  ${ROLE === 'admin' ? `<section class="c s4 hideproj" style="--i:3"><div class="cap"><span>操作紀錄（登入、設定、取消、刪除、清除、匯入、封存）</span><span>只列最近 ${Math.min(30, (S?.audit || []).length)} 筆，完整的請按最下面的下載</span></div>
    <div class="tw"><table class="aud"><tr><th>時間</th><th>站</th><th>裝置</th><th>動作</th><th>對象</th></tr>${(S?.audit || []).slice(0, 30).map(a => `<tr><td>${new Date(a.at).toLocaleString('zh-TW', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false})}</td><td>${esc(a.st || a.role || '')}</td><td>${esc(a.dev || '')}</td><td>${esc(a.a)}</td><td>${esc(a.t || '')}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">沒有紀錄</td></tr>'}</table></div>
    <button class="go ghost" id="d6"><svg class="i"><use href="#dl"/></svg>下載完整操作紀錄（含唱票每一筆）</button></section>` : ''}`;
  const nm = id => NAMES[id] || '';
  $('#cp').onclick = () => copyText(sum);
  $('#d1').onclick = () => download('出席明細.csv', [['棟別', '戶別', '持分(%)', '所有權人', '簽到時間', '報到站', '方式', '委託關係', '代理人', '超過1/5不計', '簽退時間']].concat(v.units.map(u => { const k = v.ck.get(u.id) || {}; return [u.b, u.id, fmt(u.s / v.TS * 100, 4), nm(u.id), tm(k.in_at), k.in_st || '', k.in_at ? (k.proxy ? '委託' : '本人') : '未到', k.proxy_rel || '', PXN[u.id] || k.proxy_label || '', k.excess ? '是' : '', tm(k.out_at)]; })));
  $('#d2').onclick = () => download('出席費名單.csv', [['棟別', '戶別', '所有權人', '方式', '代理人', '簽到', '簽退', '金額']].concat(fee.map(u => { const k = v.ck.get(u.id); return [u.b, u.id, nm(u.id), k.proxy ? '委託' : '本人', PXN[u.id] || k.proxy_label || '', tm(k.in_at), tm(k.out_at), k.proxy ? c.feeProxy : c.feeSelf]; })).concat([['', '', '', '', '', '', '合計', feeSum]]));
  $('#d3').onclick = () => download('未到名單.csv', [['棟別', '戶別', '所有權人', '持分(%)', '意願調查']].concat(v.units.filter(u => !isIn(v, u.id)).map(u => [u.b, u.id, nm(u.id), fmt(u.s / v.TS * 100, 4), {self: '親自', proxy: '委託', no: '不克'}[u.i] || '未回'])));
  $('#d4').onclick = () => download('表決結果.csv', [['議案', '類別', '案由', '出席戶數', '出席持分(%)', '同意戶', '需同意戶數', '同意持分占出席(%)', '反對', '棄權', '無效', '出席未投', '結果']].concat(ms.filter(m => used(v, m)).map(m => { const t = tallyMotion(v, m.id); return [m.id, c.rule === 'g' ? (t.cat === 's' ? '重大事項' : '一般事項') : '', m.title, t.att, fmt(t.attS / v.TS * 100, 4), t.by.Y.n, t.needN, t.headOnly ? '' : fmt(t.attS ? t.by.Y.s / t.attS * 100 : 0, 4), t.by.N.n, t.by.A.n, t.by.X.n, t.none, !t.tot ? '尚未計票' : !t.qok ? t.why : t.pass ? '通過' : '未通過']; })));
  $('#d5').onclick = () => download('選舉結果.csv', [['棟別', '候選人', '得票', '結果']].concat(E.cands.sort((a, z) => a.b < z.b ? -1 : a.b > z.b ? 1 : z.n - a.n).map(x => [x.b, x.l, x.n, E.won.has(x.id) ? '當選' : E.atl.has(x.id) ? '不分區當選' : E.alts.has(x.id) ? '候補' : ''])));
  const d6 = $('#d6'); if (d6) d6.onclick = async () => { try { const all = await rpc('qj_audit_all'); download('操作紀錄.csv', [['時間', '角色', '站', '裝置', '來源IP', '動作', '對象', '內容']].concat(all.map(a => [new Date(a.at).toLocaleString('zh-TW', {hour12: false}), a.role || '', a.st || '', a.dev || '', a.ip || '', a.a, a.t || '', a.d ? JSON.stringify(a.d) : '']))); } catch (e) { toast(e.message, 'bad'); } };
}
// ── 本機 ──（每個登入的人都有：登入身分、交換碼、登出）
function meView() {
  $('#main').innerHTML = `
  <section class="c s4" style="--i:0"><div class="cap"><span>這支裝置</span><span>裝置代碼：${DEV}</span></div>
    <div style="font-size:15px">登入身分：<b>${esc(ROLE === 'admin' ? '管理員' : (S?.label || '工作人員'))}</b>・站別：<b>${esc(ST === '總站' ? '總站' : ST + ' 棟站')}</b></div>
    <div class="note">可以用的功能：${ROLE === 'admin' ? '全部' : ((S?.perms || []).map(k => PERMS[k]).filter(Boolean).join('、') || '沒有')}</div>
    <div class="chips"><button class="go ghost" id="stc2">切換站別</button></div></section>
  <section class="c s4 hideproj" style="--i:1"><div class="cap"><span>沒有網路時：交換碼</span><span>本機待上傳 ${Q.filter(o => o.fn !== 'qj_tally').length} 筆</span></div>
    <p class="note">分站手機按「顯示交換碼」，總站手機按「掃描交換碼」，就能把報到和計票紀錄合併到總站。之後任何一台有網路，都會自動上傳，重複的會被系統擋下。（唱票不在交換範圍，請在總站唱票。）</p>
    <div class="chips"><button class="go ghost" id="x1">顯示交換碼</button><button class="go ghost" id="x2">掃描交換碼</button></div></section>
  <section class="c s4 hideproj" style="--i:2"><div class="cap"><span>登出</span><span>本機裝置代碼：${DEV}</span></div>
    <p class="note">裝置代碼會顯示在畫面的浮水印上，也會記在操作紀錄裡。發密碼給工作人員時，請登記每支手機的代碼。</p>
    <p class="note"><b>登出</b>：換另一組密碼登入時用（例如從工作人員密碼換成管理密碼）。還沒上傳的紀錄和本機姓名對照會留著。<br><b>登出並清除本機資料</b>：會議結束、報表都下載後，每支工作人員手機都要按這個，清掉留在手機裡的名冊和報到資料。${Q.length ? `<b style="color:var(--warn)">本機還有 ${Q.length} 筆沒上傳，清除後會遺失。</b>` : ''}</p>
    <div class="chips"><button class="go ghost" id="lo">登出</button><button class="go bad" id="wipe">登出並清除本機資料</button></div></section>`;
  $('#stc2').onclick = () => { ST = ''; LS.set('st', ''); UI.bfSet = 0; saveUI(); render(); };
  $('#x1').onclick = showExchange; $('#x2').onclick = scanExchange;
  $('#lo').onclick = () => { logout(); toast('已登出', 'ok'); };
  $('#wipe').onclick = e => confirm2(e.target, () => { try { Object.keys(localStorage).filter(k => k.startsWith('qj.') && k !== 'qj.dev').forEach(k => localStorage.removeItem(k)); } catch (er) {}
    const t0 = TOK; if (t0) rpc('qj_logout', {p_tok: t0}).catch(() => {});
    S = null; Q = []; TOK = ''; ROLE = ''; ST = ''; NAMES = {}; PXN = {}; toast('已登出並清除本機資料', 'ok'); render(); }, Q.length ? '有資料沒上傳！再按一次仍要清除' : '再按一次確認清除');
}
// 交換碼：把本機待上傳的報到、計票操作切成數個 QR。內容用登入後才拿得到的金鑰簽章，別人做不出來。
async function showExchange() {
  const ops = Q.filter(o => o.fn !== 'qj_tally').map(o => { const a = Object.assign({}, o.a); delete a.p_pin; delete a.p_tok; return [o.id, o.fn, a, o.s ?? null, o.u ?? null, o.ex ? 1 : 0]; });
  if (!ops.length) { toast('本機沒有待上傳的紀錄'); return; }
  let mac = ''; try { mac = await hmacHex(S?.xkey || '', JSON.stringify(ops)); } catch (e) {}
  if (!S?.xkey || !mac) { toast('這支手機要先連線同步過一次，才能產生交換碼', 'bad'); return; }
  const txt = JSON.stringify({o: ops, st: ST || '', dev: DEV, mac}), size = 900, parts = []; for (let i = 0; i < txt.length; i += size) parts.push(txt.slice(i, i + size));
  const id = rid().slice(0, 4); let k = 0;
  const show = () => sheet(`<h3>交換碼 ${k + 1} / ${parts.length}</h3><div style="background:#fff;padding:14px;border-radius:20px">${qrSvg(`QJX:${id}:${k + 1}/${parts.length}:${parts[k]}`).replace('<svg', '<svg style="width:100%;height:auto"')}</div>
    <div class="row2"><button class="go ghost" id="pv" ${k ? '' : 'disabled'}>上一張</button><button class="go" id="nx" ${k < parts.length - 1 ? '' : 'disabled'}>下一張</button></div><button class="go ghost" id="ax">關閉</button>`, s => {
    s.querySelector('#pv').onclick = () => { k--; show(); }; s.querySelector('#nx').onclick = () => { k++; show(); }; s.querySelector('#ax').onclick = closeSheet; });
  show();
}
function scanExchange() {
  const got = {}; let total = 0, gid = '';
  openScan('掃描交換碼', text => {
    const m = String(text).match(/^QJX:(\w+):(\d+)\/(\d+):([\s\S]*)$/); if (!m) return {ok: false, msg: '這不是交換碼'};
    if (gid && gid !== m[1]) return {ok: false, msg: '這是另一組交換碼，請重新開始'}; gid = m[1]; total = +m[3];
    if (!(total >= 1 && total <= 60) || !(+m[2] >= 1 && +m[2] <= total)) return {ok: false, msg: '交換碼內容有誤'}; got[m[2]] = m[4];
    const n = Object.keys(got).length; if (n < total) return {ok: true, msg: `已收到 ${n} / ${total}，請掃下一張`};
    const raw = Array.from({length: total}, (_, i) => got[i + 1]).join(''); setTimeout(() => mergeExchange(raw), 700);
    return {ok: true, msg: '已收齊，檢查中…', close: true};
  });
}
// 只接受格式完全正確的紀錄，欄位一個一個重建，不照單全收
function cleanOp(r) {
  if (!Array.isArray(r)) return null; const [oid, fn, a, s, u, ex] = r;
  const isS = (x, n) => typeof x === 'string' && x.length <= n, isT = x => isS(x, 40) && !isNaN(Date.parse(x)), isM = x => isS(x, 4) && /^[MT]\d{1,2}$/.test(x);
  if (!isS(oid, 24) || !/^\w+$/.test(oid) || !a || typeof a !== 'object') return null;
  if (a.p_st != null && !isS(a.p_st, 20)) return null; const p_st = a.p_st ?? null;
  let b = null;
  if (fn === 'qj_checkin') { if (!isS(a.p_unit, 40) || !isT(a.p_at)) return null; let px = null; const p = a.p_proxy;
    if (p != null) { if (typeof p !== 'object' || !isS(p.rel, 30) || !isS(p.key ?? '', 80) || !isS(p.label ?? '', 40)) return null; px = {rel: p.rel, key: p.key || '', label: p.label || ''}; }
    b = {p_unit: a.p_unit, p_at: a.p_at, p_st, p_proxy: px}; }
  else if (fn === 'qj_checkout') { if (!isS(a.p_unit, 40) || !isT(a.p_at)) return null; b = {p_unit: a.p_unit, p_at: a.p_at, p_st}; }
  else if (fn === 'qj_uncheck') { if (!isS(a.p_unit, 40) || !['in', 'out'].includes(a.p_what)) return null; b = {p_unit: a.p_unit, p_what: a.p_what, p_st}; }
  else if (fn === 'qj_vote') { if (!isM(a.p_motion) || !isS(a.p_key, 40) || !/^[BS]:[0-9a-f]+$/.test(a.p_key) || !['Y', 'N', 'A', 'X'].includes(a.p_choice) || !isT(a.p_at)) return null; b = {p_motion: a.p_motion, p_key: a.p_key, p_choice: a.p_choice, p_st, p_at: a.p_at}; }
  else if (fn === 'qj_vote_del') { if (!isM(a.p_motion) || !isS(a.p_key, 60) || !/^[US]:/.test(a.p_key)) return null; b = {p_motion: a.p_motion, p_key: a.p_key, p_st}; }
  else return null;
  return {id: oid, fn, a: b, s: typeof s === 'number' && isFinite(s) ? s : null, u: isS(u, 40) ? u : null, ex: !!ex};
}
async function mergeExchange(raw) {
  let p = null; try { p = JSON.parse(raw); } catch (e) {}
  if (!p || !Array.isArray(p.o) || typeof p.mac !== 'string') { toast('交換碼內容有誤，請重新掃', 'bad'); return; }
  let mac = ''; try { mac = await hmacHex(S?.xkey || '', JSON.stringify(p.o)); } catch (e) {}
  if (!S?.xkey || !mac) { toast('這支手機要先連線同步過一次，才能合併交換碼', 'bad'); return; }
  if (mac !== p.mac) { toast('交換碼驗證失敗：不是本系統已登入的裝置產生的，沒有合併', 'bad'); return; }
  const ops = p.o.map(cleanOp); if (ops.some(o => !o)) { toast('交換碼裡有格式不正確的紀錄，沒有合併', 'bad'); return; }
  const v = view(), have = new Set(Q.map(o => o.id)), add = ops.filter(o => !have.has(o.id)), cnt = f => add.filter(o => o.fn === f).length;
  const unk = add.filter(o => o.a.p_unit && !v.byId.has(o.a.p_unit)).length;
  sheet(`<h3>合併交換碼</h3><div class="note">來源：${esc(String(p.st || '') || '未選站')}・裝置 ${esc(String(p.dev || ''))}</div>
    <div>報到 ${cnt('qj_checkin')} 筆・簽退 ${cnt('qj_checkout')} 筆・取消 ${cnt('qj_uncheck')} 筆<br>計票 ${cnt('qj_vote')} 張・刪票 ${cnt('qj_vote_del')} 張</div>
    ${unk ? `<div class="note" style="color:var(--warn)">其中 ${unk} 筆的戶別不在名冊裡，上傳時會被拒絕。</div>` : ''}
    ${add.length ? '<div class="note">請跟對方核對來源和筆數，沒問題再合併。</div>' : '<div class="note">這些紀錄先前都合併過了。</div>'}
    <button class="go big acc" id="okb" ${add.length ? '' : 'disabled'}>確認合併 ${add.length} 筆</button><button class="go ghost" id="ax">取消</button>`, s => {
    s.querySelector('#okb').onclick = () => { Q.push(...add); LS.set('queue', Q); closeSheet(); toast(`合併完成：新增 ${add.length} 筆`, 'ok'); sync(); };
    s.querySelector('#ax').onclick = closeSheet; });
}

// ── 管理 ──
function parseRoster(text) {
  const rows = [], errs = [], seen = new Set();
  String(text).split(/\r?\n/).forEach((line, i) => {
    const t = line.trim(); if (!t) return; const c = t.split(/\t|,|，/).map(x => x.trim());
    if (i === 0 && isNaN(parseFloat(c[2]))) return; // 表頭
    const b = c[0], u = c[1], s = parseFloat(String(c[2]).replace('%', '')), name = c.slice(3).join(' ');
    if (!b || !u || !(s > 0)) { errs.push(`第 ${i + 1} 行格式不對：${t}`); return; }
    const id = `${b}-${u}`.toUpperCase(); if (seen.has(id)) { errs.push(`第 ${i + 1} 行戶別重複：${id}`); return; } seen.add(id);
    rows.push({id, b: b.toUpperCase(), u: u.toUpperCase(), s, name, k: name ? hash(normName(name)) : null, sort: rows.length});
  });
  return {rows, errs};
}
function adminView() {
  const v = view(), c = conf(), ms = motionsList();
  const owners = {}; v.units.forEach(u => { const n = normName(NAMES[u.id]); if (n) (owners[n] = owners[n] || []).push(u.id); }); const multi = Object.values(owners).filter(a => a.length > 1);
  const rsel = c.rule === 'g' ? 'g:' + (c.gq === 'n' ? 'n' : 's') : c.rule;
  const mrow = (i, t, cat) => `<div class="scanbtn mrow" data-cat="${cat === 's' ? 's' : 'n'}" style="margin-bottom:8px"><b style="align-self:center;min-width:3.6em">議案 ${i}</b><input type="text" class="mt" value="${esc(t || '')}" placeholder="案由">${c.rule === 'g' ? `<select class="mc"><option value="n">一般事項：出席人數過半數同意</option><option value="s" ${cat === 's' ? 'selected' : ''}>重大事項：出席人數 3/4 以上同意</option></select>` : ''}</div>`;
  const mrows = () => [...document.querySelectorAll('#ml .mrow')].map(r => ({t: r.querySelector('.mt').value.trim(), cat: r.querySelector('.mc')?.value || r.dataset.cat || 'n'})).filter(x => x.t);
  const kg = {}; v.units.forEach(u => { const k = fmt(u.s / (v.TS || 1) * 100, 4); kg[k] = (kg[k] || 0) + 1; }); const rare = Object.values(kg).filter(n => n < 5).length;
  const hbAge = S?.hb ? Math.round((Date.now() - new Date(S.hb)) / 86400000) : null;
  $('#main').innerHTML = `
  <section class="c s2" style="--i:0"><div class="cap"><span>1. 會議設定</span></div>
    <label class="f">會議名稱<input type="text" id="c_t" value="${esc(c.title)}"></label>
    <label class="f">成會門檻（整場會議固定）<select id="c_r">${[['g:s', '出席 2/3 以上（議程裡有重大事項時選這個）'], ['g:n', '出席過半數（議程都是一般事項）'], ['g8', '重新召集的會議：出席 3 人並 1/5 以上'], ['31', '條例第31條：出席 2/3；同意要人數及持分都 3/4'], ['32', '條例第32條 重新召集：出席 3 人並 1/5；同意要人數及持分都過半'], ['c', '自訂百分比']].map(([k, l]) => `<option value="${k}" ${rsel === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <p class="note">人數和持分都要達到才算成會。每個議案要多少人同意，在「4. 議案」裡各自設定。</p>
    <div class="row2" id="c_cu" ${c.rule === 'c' ? '' : 'hidden'}><label class="f">出席人數 %<input type="number" id="c_cp" value="${+c.cp || 0}"></label><label class="f">出席持分 %<input type="number" id="c_cs" value="${+c.cs || 0}"></label><label class="f">同意人數 %<input type="number" id="c_vp" value="${+c.vp || 0}"></label><label class="f">同意持分 %<input type="number" id="c_vs" value="${+c.vs || 0}"></label></div>
    <label class="f">議案選票<select id="c_m"><option value="named" ${c.mode === 'named' ? 'selected' : ''}>記名：選票印戶別＋QR</option><option value="anon" ${c.mode === 'anon' ? 'selected' : ''}>${needShare() ? '無記名：選票印持分＋流水號 QR' : '無記名：選票只印流水號 QR'}</option></select></label>
    <div class="row2"><label class="f">出席費：本人<input type="number" id="c_f1" value="${+c.feeSelf || 0}"></label><label class="f">出席費：委託<input type="number" id="c_f2" value="${+c.feeProxy || 0}"></label></div>
    <label class="f">臨時動議預留案數（最多 20 案）<input type="number" id="c_tn" min="0" max="20" value="${+c.tempN || 0}"></label>
    <div class="row2"><label class="f">浮水印疏密<select id="c_wd">${['很疏', '疏', '標準', '密', '很密'].map((l, i) => `<option value="${i + 1}" ${wmLv(c.wmd) === i + 1 ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
    <label class="f">浮水印清楚程度<select id="c_wo">${['很淡', '淡', '標準', '清楚', '很清楚'].map((l, i) => `<option value="${i + 1}" ${wmLv(c.wmo) === i + 1 ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
    <p class="note">浮水印是鋪在整個畫面上的站別、裝置代碼和時間，被截圖外流時可以追來源。選了馬上會在這個畫面預覽，按下面的「儲存」後所有裝置才會一起改。</p>
    <div class="cap"><span>選舉席次</span></div><div class="row2">${v.bldgs.map(b => `<label class="f">${esc(b)} 棟<input type="number" min="0" data-seat="${esc(b)}" value="${esc(c.seats?.[b] ?? '')}"></label>`).join('') }<label class="f">不分區<input type="number" min="0" data-seat="不分區" value="${esc(c.seats?.['不分區'] ?? '')}"></label></div>
    <p class="note">${v.bldgs.length ? '' : '各棟的席次欄位要匯入名冊後才會出現。'}規約第11條：A、B、C 棟各 2 名、不分區 1 名，每棟另有候補 1 名。不分區是各棟名額選完後，從剩下的人裡不分棟取最高票。</p>
    <button class="go" id="c_go">儲存設定</button></section>

  <section class="c s2" style="--i:1"><div class="cap"><span>2. 名冊</span><span>目前 ${v.N} 戶・持分合計 ${fmt(v.TS, 4)}</span></div>
    <p class="note">從 Excel 複製四欄貼上：<b>棟別、戶別、持分、所有權人</b>。持分填百分比或權狀比例都可以，系統以合計換算。<b>姓名不會上傳</b>，只存在這台裝置並轉成代碼判斷一人多戶。重新匯入時，同一戶的 QR 不會變。</p>
    <textarea id="ro" placeholder="A,2F,0.412,王小明&#10;A,2F-1,0.389,陳大同"></textarea>
    <div id="ropv" class="note"></div>
    <label class="note" style="display:flex;gap:8px;align-items:center;cursor:pointer"><input type="checkbox" id="rg" style="width:20px;height:20px;flex:none"> 重產全部 QR（新一屆會議請勾選。已經印好的標籤和選票會全部作廢）</label>
    <button class="go" id="rogo">檢查並匯入</button>
    ${multi.length ? `<p class="note">一人持有多戶：${multi.length} 位（${multi.slice(0, 5).map(a => esc(a.join('、'))).join('；')}${multi.length > 5 ? '…' : ''}）</p>` : ''}</section>

  <section class="c s2" style="--i:2"><div class="cap"><span>3. 意願調查與委託書預登記</span></div>
    <input type="search" id="iq" placeholder="輸入戶別篩選（例如 05、B2、15C7）" autocomplete="off" value="${esc(UI.iq || '')}">
    <div class="note" id="icnt"></div>
    <div class="igrid" id="il"></div></section>

  <section class="c s2" style="--i:3"><div class="cap"><span>4. 議案</span><span>臨時動議另預留 ${+c.tempN || 0} 案</span></div>
    <div id="ml">${ms.filter(m => m.kind === 'motion').map((m, i) => mrow(i + 1, m.title, m.cat)).join('')}</div>
    <div class="chips"><button class="go ghost" id="madd">＋ 新增議案</button><button class="go" id="mgo">儲存議案</button></div>
    <p class="note">議案選票要事先印好，儲存後就不要再調整順序；已開始計票的議案不能刪除。</p>
    ${c.rule === 'g' ? '<p class="note"><b>重大事項</b>是規約第7條第2項第1到5款：規約的訂定或變更、重大修繕或改良、重建、住戶強制遷離或區分所有權強制出讓、約定專用或約定共用。其餘都是一般事項。臨時動議一律以一般事項計算。<br>重大事項要出席 2/3 以上才能表決，所以議程裡有重大事項時，成會門檻請選「出席 2/3 以上」。</p>' : ''}</section>

  <section class="c s2" style="--i:4"><div class="cap"><span>5. 候選人（分棟）</span></div>
    <p class="note">每行「棟別, 編號或戶別」，例如「A, 1號 A-5F-2」。建議不要放姓名。</p>
    <textarea id="cd" style="min-height:120px">${esc((S?.cands || []).map(x => x.b + ', ' + x.l).join('\n'))}</textarea><button class="go" id="cdgo">儲存候選人</button></section>

  <section class="c s2" style="--i:5"><div class="cap"><span>6. 列印</span></div>
    <label class="f">棟別<select id="pb"><option value="">全部</option>${v.bldgs.map(b => `<option>${esc(b)}</option>`).join('')}</select></label>
    <button class="go" id="p1">資料袋標籤與 QR（每戶一張，顯示在畫面上）</button>
    <button class="go ghost" id="p2">議案選票（${c.mode === 'named' ? '記名' : '無記名'}，每頁 4 張，顯示在畫面上）</button>
    <button class="go ghost" id="p3">臨時動議選票（顯示在畫面上）</button>
    <p class="note">三個按鈕都只會先顯示在畫面上，不會直接送印表機；要印的時候再按畫面右上角的「列印」。列印請用電腦的 Chrome，選 A4、邊界「無」或「最小」。</p>
    ${c.mode === 'anon' && needShare() && rare ? `<p class="note" style="color:var(--warn)">提醒：有 ${rare} 種持分各自少於 5 戶。無記名選票上印有持分，這些戶的票有可能被對回戶別。</p>` : ''}
    ${c.mode === 'anon' && S?.serials ? '<p class="note" style="color:var(--warn)">無記名選票已經產生過流水號。再打開一次（即使只是看、沒有印）就會重新產生，先前印好的選票全部作廢。</p>' : ''}</section>

  <section class="c s2" style="--i:6"><div class="cap"><span>7. 工作人員的密碼與權限</span><span id="acn"></span></div>
    <p class="note">可以設很多組密碼，每一組決定登入後能用哪些功能。沒勾的功能，用那組密碼登入的人看不到分頁，伺服器也會拒絕。管理密碼在下面的「8. 系統」更換。</p>
    <div class="ulist" id="acl"><p class="empty">讀取中…</p></div>
    <div class="chips"><button class="go" id="acadd">＋ 新增一組密碼</button></div></section>

  <section class="c s4" style="--i:7"><div class="cap"><span>8. 系統</span><span>${S?.hb ? `排程心跳：${hbAge === 0 ? '今天' : hbAge + ' 天前'}${hbAge > 2 ? '（請檢查 GitHub Actions）' : ''}` : (S?.hbany ? '只收到未驗證的心跳（請檢查 GitHub 的 HEARTBEAT_KEY）' : '尚未收到排程心跳')}</span></div>
    <label class="f">新管理密碼（10 碼以上，英文加數字）<input type="password" id="na" autocomplete="new-password"></label>
    <label class="f">目前的管理密碼<input type="password" id="oa" autocomplete="current-password"></label>
    <div class="chips"><button class="go ghost" id="pw">變更管理密碼</button></div>
    <p class="note">變更後，用管理密碼登入的其他裝置都要用新密碼重新登入。工作人員的密碼不受影響，要換請到上面的「7」。</p>
    <div class="chips"><button class="go ghost" id="ul">解除登入鎖定</button></div>
    <p class="note">同一個網路（例如社區 Wi-Fi）15 分鐘內輸錯密碼 10 次，那個網路就暫時不能登入。有工作人員被擋時按這個，馬上就能再登入。</p>
    <div class="chips"><button class="go ${c.closed ? 'ghost' : 'bad'}" id="cl">${c.closed ? '解除封存' : '封存會議（會議結束後按）'}</button></div>
    <p class="note">封存後不能再報到、計票、唱票或修改資料。封存時會產生一組資料指紋，可以抄進會議紀錄，日後用來證明資料沒被改過。</p>
    <div class="chips"><button class="go bad" id="r1">清除全部報到</button><button class="go bad" id="r2">清除全部計票</button><button class="go bad" id="r3">清除唱票</button></div>
    <p class="note">清除前請先到「報表」下載資料。演練完記得清除再正式使用。</p></section>`;
  const m = $('#main'); const val = id => $(id).value;
  // 版面：由上到下單欄；每一區的標題放大，點標題可以收合，開合狀態會記住
  UI.ad = UI.ad || {};
  [...m.children].forEach((sec, i) => {
    const cap = sec.querySelector(':scope > .cap'); if (!cap) return;
    const d = document.createElement('details'), sm = document.createElement('summary'), body = document.createElement('div');
    d.className = 'c s4 adm'; d.style.setProperty('--i', i); d.open = UI.ad[i] !== 0; body.className = 'admb';
    sm.innerHTML = cap.innerHTML; cap.remove(); while (sec.firstChild) body.appendChild(sec.firstChild);
    d.append(sm, body); sec.replaceWith(d);
    d.addEventListener('toggle', () => { UI.ad[i] = d.open ? 1 : 0; saveUI(); });
  });
  m.insertAdjacentHTML('afterbegin', '<div class="s4 chips hideproj" style="justify-content:flex-start"><button class="go ghost" id="adx" style="min-height:38px">全部展開</button><button class="go ghost" id="adc" style="min-height:38px">全部收合</button></div>');
  const setAll = on => { m.querySelectorAll('details.adm').forEach(d => { d.open = on; }); };
  $('#adx').onclick = () => setAll(true); $('#adc').onclick = () => setAll(false);
  $('#c_r').onchange = () => { $('#c_cu').hidden = val('#c_r') !== 'c'; };
  const wpv = () => { wmPv = {d: +val('#c_wd'), o: +val('#c_wo')}; watermark(); }; $('#c_wd').onchange = wpv; $('#c_wo').onchange = wpv;
  $('#c_go').onclick = async () => { const seats = {}; m.querySelectorAll('[data-seat]').forEach(x => { if (x.value !== '') seats[x.dataset.seat] = +x.value; });
    const nc = {salt: c.salt || (rid() + rid()), title: val('#c_t').trim() || DEF.title, rule: val('#c_r').split(':')[0], gq: val('#c_r').split(':')[1] || 's', cp: +val('#c_cp'), cs: +val('#c_cs'), vp: +val('#c_vp'), vs: +val('#c_vs'), mode: val('#c_m'), wmd: +val('#c_wd'), wmo: +val('#c_wo'), feeSelf: +val('#c_f1'), feeProxy: +val('#c_f2'), tempN: Math.max(0, Math.min(20, +val('#c_tn') || 0)), seats};
    try { await rpc('qj_conf_save', {p_conf: nc}); await saveMotions(mrows(), nc.tempN); wmPv = null; toast('設定已儲存', 'ok'); sync(true); } catch (e) { toast(e.message, 'bad'); } };
  const ro = $('#ro'); ro.oninput = () => { const r = parseRoster(ro.value), tot = r.rows.reduce((a, x) => a + x.s, 0); $('#ropv').innerHTML = r.rows.length ? `可匯入 ${r.rows.length} 戶，持分合計 ${fmt(tot, 4)}${Math.abs(tot - 100) < .01 || Math.abs(tot - 1) < .0001 ? ' ✓' : '（不是 100，系統會以合計換算比例，請確認名冊是否完整）'}${r.errs.length ? '<br><b style="color:var(--warn)">' + r.errs.slice(0, 5).map(esc).join('<br>') + '</b>' : ''}` : ''; };
  $('#rogo').onclick = e => { const r = parseRoster(ro.value); if (!r.rows.length) { toast('沒有可匯入的資料', 'bad'); return; } if (r.errs.length) { toast('請先修正格式錯誤的行', 'bad'); return; }
    const gone = v.units.filter(u => !r.rows.find(x => x.id === u.id)).length;
    confirm2(e.target, async () => { try { await rpc('qj_units_import', {p_rows: r.rows.map(({name, k, ...x}) => x), p_regen: $('#rg').checked}); r.rows.forEach(x => { if (x.name) NAMES[x.id] = x.name; }); LS.set('names', NAMES); toast(`已匯入 ${r.rows.length} 戶`, 'ok'); ro.value = ''; sync(); } catch (er) { toast(er.message, 'bad'); } }, gone ? `會刪除 ${gone} 戶，再按一次確認` : '再按一次確認匯入'); };
  // 意願調查：依棟別分欄，每棟每列三戶；底色代表狀態，點一戶可以改
  // 樓層取戶別開頭的數字（例如 02A1 是 2 樓）；由低到高排，同一層再依戶別排
  const cell = u => `<button class="icell ${INTENT[u.i || '']?.[1] || ''}" data-i="${esc(u.id)}" title="${esc(u.id)}${NAMES[u.id] ? ' ' + esc(NAMES[u.id]) : ''}"><b>${esc(u.u)}</b><small>${INTENT[u.i || '']?.[0] || '未回覆'}${u.pp?.rel ? '・已登記' : ''}</small></button>`;
  const drawI = () => { const vv = view(), q = (UI.iq || '').trim().toUpperCase(), list = vv.units.filter(u => !q || u.id.includes(q));
    $('#il').innerHTML = vv.bldgs.map(b => { const us = list.filter(u => u.b === b), all = vv.units.filter(u => u.b === b), n = k => all.filter(u => (u.i || '') === k).length; if (!us.length) return '';
      return `<div class="icol"><div class="ihd"><b>${esc(b)} 棟</b><small>${all.length} 戶：親自 ${n('self')}・委託 ${n('proxy')}・不克 ${n('no')}・未回覆 ${n('')}</small></div>
        ${floorsOf(us).map(([f, arr]) => `<div class="ifl">${f == null ? '其他' : f + ' 樓'}</div><div class="icells">${arr.map(cell).join('')}</div>`).join('')}</div>`; }).join('') || '<p class="empty">沒有符合的戶</p>';
    $('#icnt').textContent = q ? `符合 ${list.length} 戶／共 ${vv.units.length} 戶` : `共 ${vv.units.length} 戶。點任一戶可以登記意願。`;
    $('#il').querySelectorAll('[data-i]').forEach(x => x.onclick = () => intentSheet(x.dataset.i)); };
  redrawIntent = drawI;
  $('#iq').oninput = () => { UI.iq = $('#iq').value; drawI(); }; drawI();
  $('#madd').onclick = () => { $('#ml').insertAdjacentHTML('beforeend', mrow($('#ml').children.length + 1, '', 'n')); };
  $('#mgo').onclick = async () => { try { await saveMotions(mrows(), c.tempN); toast('議案已儲存', 'ok'); sync(true); } catch (e) { toast(e.message, 'bad'); } };
  $('#cdgo').onclick = async () => { const rows = val('#cd').split(/\r?\n/).map(l => l.split(/,|，|\t/).map(x => x.trim())).filter(x => x[0] && x[1]).map((x, i) => ({id: 'c' + hash(x[0].toUpperCase() + '|' + x.slice(1).join(' ')), b: x[0].toUpperCase(), l: x.slice(1).join(' '), q: i}));
    try { await rpc('qj_cands_save', {p_rows: rows}); toast(`已儲存 ${rows.length} 位候選人`, 'ok'); sync(true); } catch (e) { toast(e.message, 'bad'); } };
  $('#p1').onclick = () => showLabels(val('#pb'));
  const pb2 = k => e => (c.mode === 'anon' && S?.serials ? confirm2(e.target, () => printBallots(val('#pb'), k), '會重新產生流水號、作廢先前印的選票，再按一次') : printBallots(val('#pb'), k));
  $('#p2').onclick = pb2('motion');
  $('#p3').onclick = pb2('temp');
  const drawAc = async () => { let list; try { list = await rpc('qj_accounts_list'); } catch (e) { if ($('#acl')) $('#acl').innerHTML = `<p class="empty">${esc(e.message)}</p>`; return; }
    if (!$('#acl') || !Array.isArray(list)) return; $('#acn').textContent = `共 ${list.length} 組`;
    $('#acl').innerHTML = list.map(a => `<div class="urow" style="cursor:default"><span class="u" style="font-size:16px;min-width:6.5em">${esc(a.label)}</span><span class="w"><span style="display:flex;flex-wrap:wrap;gap:4px">${(a.perms || []).map(k => `<span class="tag ok">${esc(PERMS[k] || k)}</span>`).join('') || '<span class="tag r">沒有勾任何功能</span>'}</span><small>${a.disabled ? '已停用' : `目前 ${+a.on || 0} 支裝置登入中`}</small></span><button class="go ghost" style="min-height:38px" data-ae="${+a.id}">修改</button></div>`).join('') || '<p class="empty">還沒有任何一組，工作人員目前無法登入</p>';
    $('#acl').querySelectorAll('[data-ae]').forEach(x => x.onclick = () => acctSheet(list.find(a => String(a.id) === x.dataset.ae), drawAc)); };
  drawAc(); $('#acadd').onclick = () => acctSheet(null, drawAc);
  $('#pw').onclick = async () => { try { const na = val('#na'), rr = await rpc('qj_setup', {p_admin: na, p_staff: null, p_old: val('#oa')}); if (rr !== 'ok') { toast(rr === 'locked' ? '輸錯太多次，請稍後再試' : '目前的管理密碼不正確', 'bad'); return; } const r = await rpc('qj_login', {p_pin: na, p_dev: DEV}); if (r?.r === 'ok') { TOK = r.token; ROLE = r.role; LS.set('tok', TOK); LS.set('role', ROLE); } toast('管理密碼已變更', 'ok'); sync(); } catch (e) { toast(e.message, 'bad'); } };
  $('#cl').onclick = e => confirm2(e.target, async () => { try { const was = !!c.closed, d = await rpc('qj_close', {p_closed: !was}); await sync(); sheet(`<h3>${was ? '已解除封存' : '會議已封存'}</h3><div>報到 ${+d['報到'] || 0} 戶・選票 ${+d['票'] || 0} 張・唱票 ${+d['唱票'] || 0} 票</div><div class="note" style="word-break:break-all;color:var(--ink)">資料指紋（SHA-256）：<br>${esc(d.sha256)}</div><div class="note">這組指紋也記在操作紀錄裡。</div><button class="go ghost" id="ax">關閉</button>`, s => { s.querySelector('#ax').onclick = closeSheet; }); } catch (er) { toast(er.message, 'bad'); } }, c.closed ? '再按一次解除封存' : '再按一次封存');
  const reset = (w, l) => e => confirm2(e.target, async () => { try { await rpc('qj_reset', {p_what: w}); Q = Q.filter(o => !(w === 'checkins' ? /check/.test(o.fn) : w === 'votes' ? /vote/.test(o.fn) : o.fn === 'qj_tally')); LS.set('queue', Q); toast(l + '已清除', 'ok'); sync(); } catch (er) { toast(er.message, 'bad'); } }, '再按一次清除');
  $('#ul').onclick = async () => { try { const n = await rpc('qj_unlock', {}); toast(n == null ? '登入已失效，請重新登入' : `已解除鎖定（清掉 ${n} 筆輸錯紀錄）`, n == null ? 'bad' : 'ok'); } catch (er) { toast(er.message, 'bad'); } };
  $('#r1').onclick = reset('checkins', '報到'); $('#r2').onclick = reset('votes', '計票'); $('#r3').onclick = reset('tally', '唱票');
}
async function saveMotions(list, tempN) {
  const rows = list.map((x, i) => ({id: 'M' + (i + 1), seq: i + 1, title: x.t, kind: 'motion', cat: x.cat === 's' ? 's' : 'n'}));
  const old = new Map((S?.motions || []).map(m => [m.id, m]));
  for (let i = 1; i <= tempN; i++) rows.push({id: 'T' + i, seq: i, title: old.get('T' + i)?.title || '', kind: 'temp'});
  await rpc('qj_motions_save', {p_rows: rows});
}
// 新增或修改一組工作人員的密碼（a 為 null 是新增）
function acctSheet(a, done) {
  const chk = (attr, on, text) => `<label class="note" style="display:flex;gap:10px;align-items:center;cursor:pointer;color:var(--ink);font-size:15px"><input type="checkbox" ${attr} style="width:22px;height:22px;flex:none" ${on ? 'checked' : ''}> ${text}</label>`;
  sheet(`<h3>${a ? '修改：' + esc(a.label) : '新增一組密碼'}</h3>
    <label class="f">名稱（例如「A 棟報到」「計票組」）<input id="al" type="text" maxlength="20" value="${esc(a?.label || '')}" autocomplete="off"></label>
    <label class="f">${a ? '新密碼（不換就留空）' : '密碼'}：8 碼以上，英文加數字<input id="ap" type="text" autocomplete="off"></label>
    <div class="cap"><span>用這組密碼登入後可以用的功能</span></div>
    ${Object.keys(PERMS).map(k => chk(`data-pm="${k}"`, a?.perms?.includes(k), PERMS[k])).join('')}
    ${a ? chk('id="adis"', a.disabled, '停用這組密碼（已登入的裝置會被登出）') : ''}
    <button class="go big acc" id="okb">儲存</button>${a ? '<button class="go bad" id="adel">刪除這組密碼</button>' : ''}<button class="go ghost" id="ax">取消</button>`, s => {
    const fin = msg => { $('#sheetbg').classList.remove('on'); toast(msg, 'ok'); done(); };
    s.querySelector('#okb').onclick = async () => { try {
      const r = await rpc('qj_account_save', {p_id: a ? a.id : null, p_label: s.querySelector('#al').value.trim(), p_pin: s.querySelector('#ap').value || null, p_perms: [...s.querySelectorAll('[data-pm]:checked')].map(x => x.dataset.pm), p_disabled: !!s.querySelector('#adis')?.checked});
      if (r === 'ok') fin(a ? '已儲存' : '已新增；請把密碼交給使用的人'); } catch (e) { toast(e.message, 'bad'); } };
    const del = s.querySelector('#adel'); if (del) del.onclick = e => confirm2(e.target, async () => { try { await rpc('qj_account_del', {p_id: a.id}); fin('已刪除'); } catch (er) { toast(er.message, 'bad'); } }, '再按一次刪除');
    s.querySelector('#ax').onclick = () => { $('#sheetbg').classList.remove('on'); };
  });
}
const INTENT = {'': ['未回覆', ''], self: ['親自', 'self'], proxy: ['委託', 'proxy'], no: ['不克', 'no']};
let redrawIntent = null;
function intentSheet(id) {
  const v = view(), u = v.byId.get(id); if (!u) return;
  const set = async val => { try { await rpc('qj_intent', {p_unit: id, p_intent: val, p_pre: null}); await sync(true); $('#sheetbg').classList.remove('on'); if (tab === 'admin' && redrawIntent && $('#il')) redrawIntent(); else render(); } catch (e) { toast(e.message, 'bad'); } };
  const bt = (k, l) => `<button class="go big ${(u.i || '') === k ? 'acc' : 'ghost'}" data-v="${k}">${l}</button>`;
  sheet(`<h3>${esc(id)}</h3><div class="note">${esc(NAMES[id] || '')} 持分 ${pct(u.s / (v.TS || 1))}${u.pp?.rel ? `・已登記委託：${esc(u.pp.rel)}${u.pp.label ? '（' + esc(u.pp.label) + '）' : ''}` : ''}</div>
    ${bt('self', '親自出席')}${bt('proxy', '委託出席…')}${bt('no', '不克出席')}${bt('', '未回覆')}<button class="go ghost" id="ax">關閉</button>`, s => {
    s.querySelectorAll('[data-v]').forEach(x => x.onclick = () => x.dataset.v === 'proxy' ? preProxy(id) : set(x.dataset.v));
    s.querySelector('#ax').onclick = closeSheet; });
}
function preProxy(id) {
  const v = view(), u = v.byId.get(id), pp = u?.pp || {};
  sheet(`<h3>${esc(id)} 預登記委託</h3><label class="f">關係<select id="rel">${REL.map(r => `<option ${pp.rel === r ? 'selected' : ''}>${r}</option>`).join('')}</select></label>
    <label class="f">代理人戶別（代理人是本社區區分所有權人時）<input id="pu" type="text" value="${esc(pp.label || '')}"></label>
    <label class="f">代理人姓名（只存本機）<input id="pn" type="text" value="${esc(PXN[id] || '')}"></label>
    <button class="go big acc" id="okb">儲存</button><button class="go ghost" id="ax">取消</button>`, s => {
    s.querySelector("#okb").onclick = async () => { const rel = s.querySelector('#rel').value, pu = s.querySelector('#pu').value.trim().toUpperCase(), pn = s.querySelector('#pn').value.trim();
      const key = pu ? 'U:' + pu : (pn ? 'N:' + hash((conf().salt || '') + normName(pn)) : ''); if (pn) { PXN[id] = pn; LS.set('pxnames', PXN); }
      try { await rpc('qj_intent', {p_unit: id, p_intent: 'proxy', p_pre: {rel, key, label: pu}}); closeSheet(); sync(); } catch (e) { toast(e.message, 'bad'); } };
    s.querySelector('#ax').onclick = closeSheet; });
}

// ── 列印 ──
function doPrint(html) { $('#print').innerHTML = html; document.body.classList.add('printing'); setTimeout(() => { window.print(); }, 300); }
addEventListener('afterprint', () => { document.body.classList.remove('printing'); $('#print').innerHTML = ''; });
// 資料袋標籤：先顯示在畫面上（跟印出來的是同一個 QR）；要印的時候再按右上角的「列印」
function showLabels(b) {
  const v = view(), us = v.units.filter(u => !b || u.b === b);
  if (!us.length) { toast('還沒有名冊，請先匯入', 'bad'); return; }
  let el = $('#viewer'); if (!el) { el = document.createElement('div'); el.id = 'viewer'; document.body.appendChild(el); }
  el.innerHTML = `<div class="vbar"><b>資料袋標籤${b ? '：' + esc(b) + ' 棟' : ''}（${us.length} 戶）</b><input type="search" id="vq" placeholder="輸入戶別篩選" autocomplete="off"><button class="go ghost" id="vp">列印（A4 24 格）</button><button class="go" id="vx">關閉</button></div>
    <p class="note" style="margin-bottom:12px">這是貼在資料袋上的 QR，報到和簽退時掃它。同一戶的 QR 不會變，可以隨時再打開來看。</p><div class="vgrid" id="vl"></div>`;
  const draw = () => { const q = $('#vq').value.trim().toUpperCase(), list = us.filter(u => !q || u.id.includes(q));
    $('#vl').innerHTML = list.map(u => `<div class="vcard">${qrSvg('QJ-U-' + u.t)}<div><b>${esc(u.id)}</b><small>持分 ${fmt(u.s / v.TS * 100, 4)}%</small></div></div>`).join('') || '<p class="empty">沒有符合的戶</p>'; };
  $('#vq').oninput = draw; draw(); el.classList.add('on'); el.scrollTop = 0;
  $('#vx').onclick = () => { el.classList.remove('on'); el.innerHTML = ''; };
  $('#vp').onclick = () => printLabels(b);
}
function printLabels(b) {
  const v = view(), c = conf(), us = v.units.filter(u => !b || u.b === b);
  if (!us.length) { toast('沒有可列印的戶', 'bad'); return; }
  const pages = []; for (let i = 0; i < us.length; i += 24) pages.push(us.slice(i, i + 24));
  doPrint(pages.map(p => `<div class="lbls pgb">${p.map(u => `<div class="lbl">${qrSvg('QJ-U-' + u.t)}<div><b>${esc(u.id)}</b><small>持分 ${fmt(u.s / v.TS * 100, 4)}%</small><small>${esc(c.title)}</small><small>報到・簽退請出示此 QR</small></div></div>`).join('')}</div>`).join(''));
}
async function printBallots(b, kind) {
  const v = view(), c = conf(), us = v.units.filter(u => !b || u.b === b);
  const ms = motionsList().filter(m => m.kind === kind);
  if (!ms.length) { toast(kind === 'temp' ? '臨時動議預留案數為 0' : '還沒有議案', 'bad'); return; }
  if (!us.length) { toast('沒有可列印的戶', 'bad'); return; }
  const cards = [];
  const body = (m, ft) => `<div class="bal"><div class="h">國聚之境社區 ${esc(c.title)}・表決票</div>
    <div class="t">${m.kind === 'temp' ? `臨時動議 第 ${m.seq} 案` : `議案 ${m.seq}`}</div><div class="mt">${m.kind === 'temp' ? '案由：' + '＿'.repeat(18) : esc(m.title)}</div>
    <div class="op"><span><i></i>同意</span><span><i></i>反對</span><span><i></i>棄權</span></div>
    <div class="note" style="font-size:8.5pt;color:#555">請在一個方框內打 ✓；勾選兩個以上、塗改或空白視為無效。請勿摺到右下角 QR。</div>${ft}</div>`;
  if (c.mode === 'anon') {
    if (b) { toast('無記名選票請選「全部」棟一次印出（流水號要一起產生）', 'bad'); return; }
    if (!online) { toast('產生無記名流水號需要網路', 'bad'); return; }
    try {
      for (const m of ms) {
        const shares = needShare() ? us.map(u => +fmt(u.s / v.TS * 100, 4)).sort((a, z) => a - z) : us.map(() => 0);
        const ser = await rpc('qj_serials_make', {p_motion: m.id, p_shares: shares});
        ser.forEach(([sn, s]) => cards.push(body(m, `<div class="ft">${needShare() ? `<div>持分<br><b>${fmt(s, 4)}%</b></div>` : '<div>無記名選票</div>'}${qrSvg(`QJ-S-${m.id}-${sn}-${s}`)}</div>`)));
      }
    } catch (e) { toast(e.message, 'bad'); return; }
  } else {
    for (const u of us) for (const m of ms) cards.push(body(m, `<div class="ft"><div>戶別<br><b>${esc(u.id)}</b></div>${qrSvg(`QJ-${m.id}-${u.bt}`)}</div>`));
  }
  const pages = []; for (let i = 0; i < cards.length; i += 4) pages.push(`<div class="bals pgb">${cards.slice(i, i + 4).join('')}</div>`);
  const sumP = c.mode === 'anon' && needShare() ? `<div class="psum pgb"><h3>無記名選票裝袋對照</h3><p>依持分由小到大排列。裝資料袋時，依資料袋標籤上的持分放入相同持分的選票。</p>${(() => { const g = {}; us.forEach(u => { const s = fmt(u.s / v.TS * 100, 4); g[s] = (g[s] || 0) + 1; }); return '<table>' + Object.keys(g).sort((a, z) => a - z).map(s => `<tr><td>持分 ${s}%</td><td>${g[s]} 戶 × ${ms.length} 案</td></tr>`).join('') + '</table>'; })()}</div>` : '';
  showSheets(`${kind === 'temp' ? '臨時動議選票' : '議案選票'}（${c.mode === 'named' ? '記名' : '無記名'}）：${cards.length} 張・${pages.length} 頁`, sumP + pages.join(''),
    c.mode === 'anon' ? '這批選票的流水號是剛剛產生的。要印請直接按右上角的「列印」；關閉後再打開會重新產生流水號，先前印好的無記名選票就會作廢。' : '這是印出來的樣子，每頁 4 張。同一戶的 QR 不會變，可以隨時再打開來看。');
}
// 選票：先把要印的版面顯示在畫面上；要印的時候再按右上角的「列印」
function showSheets(title, html, note) {
  let el = $('#viewer'); if (!el) { el = document.createElement('div'); el.id = 'viewer'; document.body.appendChild(el); }
  el.innerHTML = `<div class="vbar"><b>${esc(title)}</b><button class="go ghost" id="vp">列印（A4）</button><button class="go" id="vx">關閉</button></div>
    <p class="note" style="margin-bottom:12px">${esc(note)}</p><div class="vpages" id="vl">${html}</div>`;
  const fit = () => { const w = $('#vl'); if (w) w.style.zoom = Math.min(1, (el.clientWidth - 48) / 794).toFixed(3); };
  el.classList.add('on'); el.scrollTop = 0; fit(); el._fit = fit;
  $('#vx').onclick = () => { el.classList.remove('on'); el.innerHTML = ''; el._fit = null; };
  $('#vp').onclick = () => doPrint(html);
}
addEventListener('resize', () => { const el = $('#viewer'); if (el && el._fit) el._fit(); });

// ═══ 啟動 ═══════════════════════════════════════════
if (location.protocol === 'file:') $('#nav').hidden = false;
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
addEventListener('hashchange', () => { const vw = $('#viewer'); if (vw) { vw.classList.remove('on'); vw.innerHTML = ''; vw._fit = null; } const t = location.hash.slice(1); if (t && t !== tab) { tab = t; render(); } });
render(); if (TOK) sync();
}
