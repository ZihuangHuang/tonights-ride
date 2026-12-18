// 今晚骑行：界面和状态。所有数据只存在这台手机的浏览器里（localStorage）。
import { RAD, pad, clamp, hm, md, dayWord, localDate, fmtDur, clock, esc, hav, beaufort, wall, zoned, setZone } from './util.js';
import { sunAltitude } from './astro.js';
import { fetchWeather, prep, searchPlace, covers, at, analyze, assess, clothing, windInfo, skyInfo,
  parseTrack, thin, pathLength, loopWind } from './wx.js';
import { HAS_BT, parseHR, parseCSC, parseCP, RevRate, BtSensor, SimSensor, simGPS } from './ble.js';

const $ = id => document.getElementById(id);
const MIN = 60000;
const KEY = 'tonightsRide.v1', WXKEY = 'tonightsRide.wx', ACTIVE = 'tonightsRide.active', LAST = 'tonightsRide.last';

// ---------- 存储 ----------
const DEF = {
  v: 1,
  loc: null,
  plan: { time: '', dur: 90, loop: '' },
  me: { age: null, max: null, alarm: null, cadLo: 75, cadHi: 95, wheel: 2105 },
  lights: [{ id: 'front', name: '前灯', hours: 2.5, used: 0 }, { id: 'rear', name: '尾灯', hours: 5, used: 0 }],
  sample: true, // 车灯续航还是示例值
  loops: [],
  rides: [],
  check: { date: '', done: [] },
  voice: { on: true, every: 10, alarm: true },
  red: false,
  demo: false,
};
const store = {
  get(k, d) { try { const s = localStorage.getItem(k); return s ? JSON.parse(s) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 无痕模式 */ } },
};
function loadState() {
  const s = store.get(KEY, {}) || {};
  return {
    ...DEF, ...s,
    plan: { ...DEF.plan, ...s.plan }, me: { ...DEF.me, ...s.me },
    voice: { ...DEF.voice, ...s.voice }, check: { ...DEF.check, ...s.check },
    lights: Array.isArray(s.lights) ? s.lights : DEF.lights.map(l => ({ ...l })),
    loops: Array.isArray(s.loops) ? s.loops : [],
    rides: Array.isArray(s.rides) ? s.rides : [],
  };
}
let S = loadState();
function save() { if (!store.set(KEY, S)) toast('手机存储满了，刚才的改动没存上'); }

let W = store.get(WXKEY, null);
if (W && Array.isArray(W.t)) prep(W); else W = null;
let wxErr = null, wxBusy = false, A = null, view = 'tonight';

// ---------- 小工具 ----------
let toastTimer;
function toast(msg, action) {
  const el = $('toast'), span = document.createElement('span');
  span.textContent = msg;
  el.replaceChildren(span);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = action.label;
    b.onclick = () => { el.hidden = true; action.run(); };
    el.append(b);
  }
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, action ? 6000 : 3500);
}

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function say(text) {
  if (!S.voice.on || !window.speechSynthesis) return;
  try {
    const u = new SpeechSynthesisUtterance(text), vs = speechSynthesis.getVoices();
    u.lang = 'zh-CN';
    const v = vs.find(x => /^(zh[-_]CN|cmn)/i.test(x.lang)) || vs.find(x => /^zh/i.test(x.lang));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch { /* 没有语音也不影响记录 */ }
}

let wake = null;
async function keepAwake(on) {
  try {
    if (on && !wake && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wake = await navigator.wakeLock.request('screen');
      wake.addEventListener('release', () => { wake = null; });
    } else if (!on && wake) {
      const w = wake;
      wake = null;
      await w.release();
    }
  } catch { wake = null; }
}

const num = (v, lo, hi) => { const n = parseFloat(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };

// ---------- 页面切换 ----------
const renderHeader = () => { $('loc-btn').textContent = S.loc ? S.loc.name : '设置位置'; };
const VIEWS = { tonight: 'v-tonight', ride: 'v-ride', log: 'v-log', settings: 'v-set' };
function show(name) {
  if (!VIEWS[name]) name = 'tonight';
  view = name;
  renderHeader();
  for (const [k, id] of Object.entries(VIEWS)) $(id).hidden = k !== name;
  document.querySelectorAll('.tabs a').forEach(a => a.setAttribute('aria-current', a.dataset.v === name ? 'page' : 'false'));
  if (location.hash !== '#' + name) history.replaceState(null, '', '#' + name);
  if (name === 'ride') enterRide(); else leaveRide();
  if (name === 'tonight') renderTonight();
  if (name === 'log') renderLog();
  if (name === 'settings') renderSettings();
  scrollTo(0, 0);
}

// ---------- 位置 ----------
// 时间按骑行地点的时区显示：搜索结果自带时区；定位的话等天气数据回来再补上
const applyZone = () => setZone(S.loc?.tz);
function setLoc(lat, lon, name, tz = '') {
  S.loc = { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round(lon * 1e4) / 1e4, name, tz };
  applyZone();
  save();
  wxErr = null;
  refreshWeather(true);
  if (view === 'tonight') renderTonight();
  if (view === 'settings') renderSettings();
}
function locate() {
  if (!navigator.geolocation) { toast('这个浏览器不能定位，请搜索城市'); return; }
  toast('正在定位…');
  navigator.geolocation.getCurrentPosition(
    p => { setLoc(p.coords.latitude, p.coords.longitude, '我的位置'); toast('定位好了'); },
    e => toast(e.code === 1 ? '没有定位权限。请在浏览器设置里允许，或者搜索城市' : '定位失败，请搜索城市'),
    { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * MIN });
}
async function search(q, ul) {
  q = q.trim();
  if (!q) return;
  ul.innerHTML = '<li class="dim">搜索中…</li>';
  try {
    const rs = await searchPlace(q);
    ul.innerHTML = rs.length
      ? rs.map((r, i) => `<li><button type="button" data-i="${i}"><b>${esc(r.name)}</b><span>${esc(r.area)}</span></button></li>`).join('')
      : '<li class="dim">没找到。换个写法试试，比如“杭州”或“西湖区”。</li>';
    ul.onclick = e => {
      const b = e.target.closest('button[data-i]');
      if (!b) return;
      const r = rs[+b.dataset.i];
      ul.innerHTML = '';
      setLoc(r.lat, r.lon, r.name, r.tz);
      if (view === 'settings') toast(`位置改成了${r.name}`);
    };
  } catch (e) { ul.innerHTML = `<li class="dim">${esc(e.message)}，请稍后再试。</li>`; }
}

// ---------- 天气 ----------
const wxMatches = () => !!(W && S.loc && W.lat === S.loc.lat && W.lon === S.loc.lon);
async function refreshWeather(force = false) {
  if (!S.loc || wxBusy) return;
  if (!force && wxMatches() && Date.now() - W.fetched < 30 * MIN && 'tz' in W) return;
  const loc = S.loc;
  wxBusy = true;
  $('refresh').classList.add('spin');
  if (view === 'tonight' && wxMatches()) $('wx-time').textContent = '正在更新天气…';
  try {
    const w = await fetchWeather(loc.lat, loc.lon);
    if (loc === S.loc) {
      W = w;
      wxErr = null;
      if (w.tz && S.loc.tz !== w.tz) { S.loc.tz = w.tz; applyZone(); save(); }
      const { u, v, ...raw } = w; // 风的分量每次加载时重算，不占存储
      store.set(WXKEY, raw);
    }
  } catch (e) {
    wxErr = e;
    if (force && wxMatches()) toast('天气没更新成功：' + e.message);
  } finally {
    wxBusy = false;
    $('refresh').classList.remove('spin');
  }
  if (view === 'tonight') renderTonight();
}
function wxStamp() {
  if (!W || !wxMatches()) return '';
  const when = Date.now() - W.fetched < 20 * 36e5 ? `${hm(W.fetched)} 更新` : `${md(W.fetched)} 更新`;
  return wxErr ? `${when}（刚才更新失败：${wxErr.message}）` : when;
}

// ---------- 今晚 ----------
// 第一次用时的出发时间：白天打开默认晚上 7 点半，晚上打开就是下一个半点
function defaultTime() {
  const w = wall(Date.now());
  if (w.h >= 4 && w.h < 18) return '19:30';
  const n = (Math.floor((w.h * 60 + w.mi) / 30) + 1) * 30;
  return `${pad(Math.floor(n / 60) % 24)}:${pad(n % 60)}`;
}
// 出发时刻：选的时间比现在早一个多小时，就当成明天
function planStart() {
  const [h, m] = (S.plan.time || defaultTime()).split(':').map(Number), w = wall(Date.now());
  const t = zoned(w.y, w.mo, w.d, h || 0, m || 0);
  return t < Date.now() - 60 * MIN ? zoned(w.y, w.mo, w.d + 1, h || 0, m || 0) : t;
}
function fillPlan() {
  const dur = $('p-dur');
  if (!dur.options.length) for (let m = 30; m <= 300; m += 15) dur.add(new Option(fmtDur(m), m));
  if (![...dur.options].some(o => +o.value === +S.plan.dur)) S.plan.dur = 90;
  dur.value = S.plan.dur;
  $('p-time').value = S.plan.time || defaultTime();
  if (!S.loops.some(l => l.id === S.plan.loop)) S.plan.loop = '';
  $('p-loop').innerHTML = '<option value="">不指定</option>' +
    S.loops.map(l => `<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('');
  $('p-loop').value = S.plan.loop;
}

function renderTonight() {
  renderHeader();
  $('first-run').hidden = !!S.loc;
  $('tonight-main').hidden = !S.loc;
  if (!S.loc) return;
  fillPlan();
  const start = planStart(), dur = +S.plan.dur, end = start + dur * MIN;
  $('v-when').textContent = `${dayWord(start)} ${hm(start)} 出发 · ${dayWord(end) !== dayWord(start) ? dayWord(end) + ' ' : ''}${hm(end)} 到家`;
  renderLights();
  renderCheck();
  A = null;
  let head, why = '';
  if (!wxMatches()) {
    head = wxErr ? '天气没拿到' : '正在看天气…';
    if (wxErr) why = `${wxErr.message}。检查网络后点右上角刷新。`;
  } else if (!covers(W, start, end)) {
    const old = Date.now() - W.fetched > 6 * 36e5;
    head = old ? '天气数据过期了' : '超出预报范围';
    why = old ? '联网后点右上角刷新。' : '只能看今明两天，换个出发时间试试。';
  } else {
    A = analyze(W, start, dur, S.loc.lat, S.loc.lon);
  }
  const vd = $('verdict');
  if (A) {
    const v = assess(A);
    vd.dataset.lvl = v.lvl;
    head = v.head;
    why = v.why;
    renderRoad(v.risks);
  } else vd.dataset.lvl = '';
  $('v-head').textContent = head;
  $('v-why').textContent = why;
  for (const id of ['c-wind', 'c-wear', 'c-sky', 'c-road', 'sky-fig']) $(id).hidden = !A;
  if (A) { drawSky(); renderWind(); renderWear(); renderSkyCard(); }
  $('wx-time').textContent = wxStamp();
}

// 天色条：底色是太阳高度（越黑越深），上面一排是每小时的风，中间是气温线
const SKY = [[-18, '#06080c'], [-12, '#0a1222'], [-6, '#172848'], [0, '#2d4b7d'], [8, '#4d72a8']];
const SKY_RED = [[-18, '#000000'], [-12, '#070000'], [-6, '#160200'], [0, '#280500'], [8, '#3a0800']];
function mix(a, b, f) {
  const p = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  const x = p(a), y = p(b);
  return '#' + x.map((v, i) => Math.round(v + (y[i] - v) * f).toString(16).padStart(2, '0')).join('');
}
function skyColor(alt, red) {
  const C = red ? SKY_RED : SKY;
  if (alt <= C[0][0]) return C[0][1];
  for (let i = 1; i < C.length; i++) {
    if (alt <= C[i][0]) return mix(C[i - 1][1], C[i][1], (alt - C[i - 1][0]) / (C[i][0] - C[i - 1][0]));
  }
  return C[C.length - 1][1];
}
function drawSky() {
  const svg = $('sky');
  if (!A || $('sky-fig').hidden) return;
  const w = Math.max(280, Math.round(svg.getBoundingClientRect().width) || 340), h = 200;
  const red = document.documentElement.classList.contains('red');
  const { lat, lon } = A, t0 = A.start - 30 * MIN, t1 = A.end + 30 * MIN, pl = 14, pr = 14;
  const X = t => pl + (t - t0) / (t1 - t0) * (w - pl - pr);
  const f1 = v => v.toFixed(1);
  let stops = '';
  for (let i = 0; i <= 32; i++) {
    stops += `<stop offset="${(i / 32).toFixed(3)}" stop-color="${skyColor(sunAltitude(new Date(t0 + (t1 - t0) * i / 32), lat, lon), red)}"/>`;
  }
  let stars = '';
  if ((A.cloud ?? 100) < 60) {
    let seed = 11;
    const rnd = () => (seed = seed * 16807 % 2147483647) / 2147483647;
    for (let i = 0; i < 30; i++) {
      const x = rnd() * w, y = 4 + rnd() * 150, r = 0.5 + rnd();
      const t = t0 + (x - pl) / (w - pl - pr) * (t1 - t0);
      if (sunAltitude(new Date(t), lat, lon) < -10) stars += `<circle class="star" cx="${f1(x)}" cy="${f1(y)}" r="${r.toFixed(2)}"/>`;
    }
  }
  const pts = [];
  for (let t = t0; t <= t1 + 1; t += 10 * MIN) { const s = at(W, t); if (s.temp != null) pts.push([t, s.temp]); }
  const lo = Math.min(...pts.map(p => p[1])) - 1.5, hi = Math.max(...pts.map(p => p[1])) + 1.5;
  const yT = 92, yB = h - 54, Y = v => yT + (hi - v) / (hi - lo) * (yB - yT);
  const line = pts.map(([t, v], i) => `${i ? 'L' : 'M'}${f1(X(t))},${f1(Y(v))}`).join('');
  const area = `${line}L${f1(X(pts[pts.length - 1][0]))},${h - 34}L${f1(X(pts[0][0]))},${h - 34}Z`;
  const x0 = X(A.start), x1 = X(A.end);
  const ends = [[A.start, A.tStart], [A.end, A.tEnd]].map(([t, v]) =>
    `<circle class="dot" cx="${f1(X(t))}" cy="${f1(Y(v))}" r="4.5"/><text class="tl" x="${f1(clamp(X(t), 20, w - 20))}" y="${f1(Y(v) - 12)}">${Math.round(v)}°</text>`).join('');
  // 当地的整点
  const w0 = wall(t0), hours = [];
  for (let t = zoned(w0.y, w0.mo, w0.d, w0.h + 1); t <= t1; t += 36e5) hours.push(t);
  let wind = '', axis = '';
  for (const t of hours) {
    const x = X(t);
    if (x < pl + 8 || x > w - pr - 8) continue;
    const s = at(W, t), bf = beaufort(s.ws), cls = bf >= 6 ? 'w2' : bf >= 4 ? 'w1' : 'w0';
    wind += bf === 0 ? `<circle class="${cls}" cx="${f1(x)}" cy="40" r="3"/>`
      : `<g transform="translate(${f1(x)} 40) rotate(${((s.wd + 180) % 360).toFixed(0)})"><path class="${cls}" d="M0,-12L6,-2H2V12H-2V-2H-6Z"/></g>`;
    wind += `<text class="lv" x="${f1(x)}" y="70">${bf}级</text>`;
    if (Math.abs(x - x0) > 44 && Math.abs(x - x1) > 44 && x > 18 && x < w - 18) axis += `<text class="ax" x="${f1(x)}" y="${h - 9}">${hm(t)}</text>`;
  }
  const ex = x => f1(clamp(x, 26, w - 26));
  axis += `<text class="lbl" x="${ex(x0)}" y="${h - 28}" text-anchor="middle">出发</text><text class="axb" x="${ex(x0)}" y="${h - 9}">${hm(A.start)}</text>`;
  axis += `<text class="lbl" x="${ex(x1)}" y="${h - 28}" text-anchor="middle">到家</text><text class="axb" x="${ex(x1)}" y="${h - 9}">${hm(A.end)}</text>`;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('height', h);
  svg.innerHTML = `<defs><linearGradient id="skyg" x1="0" x2="1" y1="0" y2="0">${stops}</linearGradient>
<linearGradient id="tg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" style="stop-color:var(--moon);stop-opacity:.22"/><stop offset="1" style="stop-color:var(--moon);stop-opacity:0"/></linearGradient></defs>
<rect width="${w}" height="${h}" fill="url(#skyg)"/>${stars}
<rect class="win" x="${f1(x0)}" y="0" width="${f1(x1 - x0)}" height="${h - 38}"/>
<line class="edge" x1="${f1(x0)}" x2="${f1(x0)}" y1="0" y2="${h - 38}"/><line class="edge" x1="${f1(x1)}" x2="${f1(x1)}" y1="0" y2="${h - 38}"/>
<text class="lbl" x="${pl}" y="16">风</text>${wind}
<path d="${area}" fill="url(#tg)"/><path class="temp" d="${line}"/>
<text class="lbl" x="${pl}" y="${f1(Math.min(h - 40, Y(pts[0][1]) + 22))}">气温</text>${ends}${axis}`;
}

function compass(wd, calm) {
  const arrow = calm ? '<circle class="calm" r="3"/>'
    : `<g transform="rotate(${((wd + 180) % 360).toFixed(0)})"><path class="wa" d="M0,-12L6,-2H2V12H-2V-2H-6Z"/></g>`;
  return `<svg class="compass" viewBox="-26 -26 52 52" width="52" height="52" role="img" aria-label="风吹去的方向"><circle class="ring" r="23"/><text class="n" y="-14">北</text>${arrow}</svg>`;
}

function renderWind() {
  const wi = windInfo(A), loop = S.loops.find(l => l.id === S.plan.loop);
  let html = `<div class="wind-top">${compass(wi.wd, wi.calm)}<div><p class="big">${esc(wi.head)}</p><p class="dim small">${esc(wi.detail)}</p></div></div>`;
  if (loop) {
    const lw = loopWind(loop.pts, W, A.start, A.durMin);
    html += lw ? loopHtml(loop, lw, wi.calm) : `<p class="tip">「${esc(loop.name)}」太短，算不出来。</p>`;
  } else {
    html += `<p class="tip">${esc(wi.tip)}</p><p class="hint">${S.loops.length
      ? '在上面的「路线」里选一条环线，就能算顺时针还是逆时针骑更顺。'
      : '到设置里导入常骑的环线，就能算出顺时针还是逆时针骑更顺。'}</p>`;
  }
  $('c-wind').querySelector('.body').innerHTML = html;
}

// 风对这一格是顶风（红）还是顺风（蓝），越大颜色越深
function cell(v) {
  const p = Math.round(clamp(Math.abs(v) / 6, 0.08, 1) * 100);
  return `color-mix(in srgb,var(${v >= 0 ? '--red' : '--cool'}) ${p}%,transparent)`;
}
const windWord = v => v > 0.3 ? `顶风 ${v.toFixed(1)} 米/秒` : v < -0.3 ? `顺风 ${(-v).toFixed(1)} 米/秒` : '侧风为主';
const shortWord = v => Math.abs(v) <= 0.3 ? '侧风' : `${v > 0 ? '顶' : '顺'} ${Math.abs(v).toFixed(1)}`;

function loopHtml(loop, lw, calm) {
  const name = esc(loop.name), k = lw.best || 'fwd', other = k === 'fwd' ? 'rev' : 'fwd';
  const third = (lw.km / 3).toFixed(1), both = !!lw.rev && !lw.narrow;
  let rec, detail;
  if (!lw.closed) {
    rec = `「${name}」起点和终点不在一起，只按记录的方向算。`;
    detail = `最后 ${third} 公里${windWord(lw.fwd.last)}。`;
  } else if (calm) {
    rec = `风很小，「${name}」怎么绕都一样。`;
    detail = `${lw.km.toFixed(1)} 公里。`;
  } else if (lw.narrow) {
    rec = `「${name}」基本是原路往返，方向没得选。`;
    detail = `回家前最后 ${third} 公里${windWord(lw.fwd.last)}。`;
  } else if (!lw.best) {
    rec = `「${name}」两个方向差不多，按习惯骑。`;
    detail = Math.abs(lw.fwd.last) <= 0.3 ? `回家前最后 ${third} 公里都是侧风为主。` : `回家前最后 ${third} 公里都是${windWord(lw.fwd.last)}左右。`;
  } else {
    rec = `建议<b>${lw.labels[k]}</b>骑「${name}」`;
    detail = `这样回家前最后 ${third} 公里${windWord(lw[k].last)}；${lw.labels[other]}骑是${windWord(lw[other].last)}。`;
  }
  const keys = both ? [k, other] : ['fwd'];
  const strip = key => `<div class="srow${both && lw.best === key ? ' on' : ''}"><span>${both ? lw.labels[key] : '全程'}</span>
<div class="strip">${lw[key].prof.map(v => `<i style="background:${cell(v)}"></i>`).join('')}</div><span class="sv">${shortWord(lw[key].last)}</span></div>`;
  return `<div class="loop">${loopShape(loop.pts, k === 'rev')}<div><p class="rec">${rec}</p><p class="dim small">${detail}</p></div></div>
<div class="strips"><div class="srow"><span></span><span>出发 → 到家</span><span class="sv">最后⅓</span></div>${keys.map(strip).join('')}</div>
<p class="key"><i class="kh"></i><span>顶风</span><i class="kt"></i><span>顺风</span>颜色越深风越大，数字单位米/秒</p>`;
}

// 环线的形状，北在上；箭头是建议的骑行方向，红点是起点
function loopShape(pts, rev) {
  const size = 92, pad = 10, c0 = Math.cos(pts[0][0] * RAD);
  const xy = pts.map(([la, lo]) => [lo * c0, -la]);
  const xs = xy.map(p => p[0]), ys = xy.map(p => p[1]);
  const minX = Math.min(...xs), minY = Math.min(...ys), dx = Math.max(...xs) - minX, dy = Math.max(...ys) - minY;
  const k = (size - 2 * pad) / (Math.max(dx, dy) || 1e-9), ox = (size - dx * k) / 2, oy = (size - dy * k) / 2;
  const q = xy.map(([x, y]) => [ox + (x - minX) * k, oy + (y - minY) * k]);
  const d = q.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
  const seq = rev ? [...q].reverse() : q, cum = [0];
  for (let i = 1; i < seq.length; i++) cum.push(cum[i - 1] + Math.hypot(seq[i][0] - seq[i - 1][0], seq[i][1] - seq[i - 1][1]));
  let arrows = '';
  for (const f of [0.18, 0.45, 0.72]) {
    let i = cum.findIndex(c => c >= f * cum[cum.length - 1]);
    if (i < 1) i = 1;
    const [x1, y1] = seq[i - 1], [x2, y2] = seq[i], a = Math.atan2(y2 - y1, x2 - x1);
    const x = (x1 + x2) / 2, y = (y1 + y2) / 2, c = Math.cos(a), s = Math.sin(a);
    arrows += `<path class="arr" d="M${(x + 5 * c).toFixed(1)},${(y + 5 * s).toFixed(1)}L${(x - 4 * c - 4 * s).toFixed(1)},${(y - 4 * s + 4 * c).toFixed(1)}L${(x - 4 * c + 4 * s).toFixed(1)},${(y - 4 * s - 4 * c).toFixed(1)}Z"/>`;
  }
  return `<svg class="shape" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="环线形状，箭头是建议方向"><path class="route" d="${d}"/>${arrows}<circle class="home" cx="${q[0][0].toFixed(1)}" cy="${q[0][1].toFixed(1)}" r="4.5"/></svg>`;
}

function renderWear() {
  const c = clothing(A);
  $('c-wear').querySelector('.body').innerHTML = `<p class="big">按 ${c.t}° 穿 <span class="dim small">体感最低 ${c.feel}°</span></p>
<dl class="wear">${c.rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
<ul class="notes">${c.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>`;
}

// 月相图：亮面按被照亮比例画，北半球上弦亮在右边
function moonIcon(m, lat) {
  const r = 20, f = m.fraction, rx = (r * Math.abs(1 - 2 * f)).toFixed(2);
  const right = (m.phase < 0.5) !== (lat < 0);
  const d = right
    ? `M0,${-r}A${r},${r} 0 0 1 0,${r}A${rx},${r} 0 0 ${f < 0.5 ? 0 : 1} 0,${-r}Z`
    : `M0,${-r}A${r},${r} 0 0 0 0,${r}A${rx},${r} 0 0 ${f < 0.5 ? 1 : 0} 0,${-r}Z`;
  return `<svg class="moon" viewBox="-24 -24 48 48" width="52" height="52" role="img" aria-label="月相"><circle class="dk" r="${r}"/><path class="lit" d="${d}"/></svg>`;
}
function renderSkyCard() {
  const s = skyInfo(A);
  $('c-sky').querySelector('.body').innerHTML = `<div class="moonrow">${moonIcon(A.moon, A.lat)}<div><p class="big">${s.moonName} · ${s.pct}% 亮</p><p class="dim small">${esc(s.moonWhen)}</p></div></div>
<p>${esc(s.light)}</p><p>${esc(s.dark)}</p><p class="dim small">${esc(s.times)}</p>`;
}

function renderRoad(risks) {
  $('c-road').querySelector('.body').innerHTML = `<ul class="risks">${risks.map(r =>
    `<li data-lvl="${r.lvl}"><b>${esc(r.title)}</b>${r.text ? `<span>${esc(r.text)}</span>` : ''}</li>`).join('')}</ul>`;
}

function renderLights() {
  const need = +S.plan.dur, body = $('c-lights').querySelector('.body');
  if (!S.lights.length) { body.innerHTML = '<p class="dim">还没添加车灯。到设置里添加后，这里会提醒出门前充电。</p>'; return; }
  body.innerHTML = `<ul class="lights">${S.lights.map(l => {
    const total = l.hours * 60, left = Math.max(0, total - l.used), st = left >= need + 15 ? 0 : left >= need ? 1 : 2;
    return `<li data-st="${st}"><div class="lt"><b>${esc(l.name)}</b><span>剩约 ${fmtDur(left)}</span></div>
<div class="bar"><i style="width:${total ? Math.round(left / total * 100) : 0}%"></i></div>
<div class="lt"><span class="msg">${['够这次用', '刚好够，最好充一下', '不够，出门前充电'][st]}</span><button type="button" class="link" data-charge="${esc(l.id)}">已充满</button></div></li>`;
  }).join('')}</ul><button type="button" class="link" id="lights-log">没开记录也骑了？补记一次 ${fmtDur(need)}</button>${S.sample ? '<p class="hint">续航是示例数值，请到设置里按你车灯的说明书改。</p>' : ''}`;
}

const CHECKS = ['前灯、尾灯充好电', '头盔、反光背心或反光条', '心率带电极沾湿再戴上', '手机电量过半', '水壶和补给', '证件和紧急联系人卡片', '补胎工具和打气筒'];
function renderCheck() {
  const today = localDate();
  if (S.check.date !== today) S.check = { date: today, done: [] };
  const done = new Set(S.check.done);
  $('c-check').querySelector('.body').innerHTML = `<ul class="checks">${CHECKS.map((c, i) =>
    `<li><label><input type="checkbox" id="ck${i}" data-ck="${i}"${done.has(i) ? ' checked' : ''}><span>${c}</span></label></li>`).join('')}</ul>
<p class="hint">${done.size === CHECKS.length ? '都准备好了。路上注意安全。' : '每天零点自动清空。'}</p>`;
}

// ---------- 骑行 ----------
const ZONES = ['Z1 恢复', 'Z2 有氧', 'Z3 节奏', 'Z4 阈值', 'Z5 极限'];
const maxHr = () => S.me.max || (S.me.age ? Math.round(208 - 0.7 * S.me.age) : null);
function zoneOf(hr) {
  const m = maxHr();
  if (!m || !hr) return -1;
  const p = hr / m;
  return p < 0.5 ? -1 : p < 0.6 ? 0 : p < 0.7 ? 1 : p < 0.8 ? 2 : p < 0.9 ? 3 : 4;
}

// 传感器和 GPS 的最新读数
const rd = { hr: null, hrAt: 0, contact: null, cad: 0, cadAt: 0, pwr: null, pwrAt: 0, wspd: 0, wspdAt: 0, gspd: null, gpsAt: 0, lat: null, lon: null, posT: 0 };
const crank = new RevRate(16, 220), wheel = new RevRate(32, 1500);
const sensors = { hr: null, cad: null };
let ride = null, tickTimer = null, gpsStop = null, hrHigh = 0, lastAlarm = 0;

// 超过 5 秒没有新数据就不显示；车轮速度比 GPS 准，优先用
function val(k) {
  const now = Date.now();
  if (k === 'hr') return now - rd.hrAt < 5000 ? rd.hr : null;
  if (k === 'cad') return now - rd.cadAt < 5000 ? Math.round(rd.cad) : sensors.cad?.state === 'on' && rd.cadAt ? 0 : null;
  if (k === 'pwr') return now - rd.pwrAt < 5000 ? rd.pwr : null;
  return now - rd.wspdAt < 5000 ? rd.wspd : now - rd.gpsAt < 8000 ? rd.gspd : null;
}

function sensor(kind) {
  const type = S.demo ? 'sim' : 'bt';
  let s = sensors[kind];
  if (s && s.type !== type) { s.disconnect(); s = null; }
  if (!s) {
    s = new (S.demo ? SimSensor : BtSensor)(kind, onData, onSensorState);
    s.type = type;
    sensors[kind] = s;
  }
  return s;
}
function onData(s, dv) {
  const now = Date.now();
  try {
    if (s.proto === 'hr') {
      const x = parseHR(dv);
      rd.contact = x.contact;
      if (x.hr > 0) { rd.hr = x.hr; rd.hrAt = now; }
      return;
    }
    const x = s.proto === 'cp' ? parseCP(dv) : parseCSC(dv);
    if (x.power != null) { rd.pwr = Math.max(0, x.power); rd.pwrAt = now; }
    if (x.crankRevs != null) { rd.cad = crank.push(x.crankRevs, x.crankTime, 1024, now); rd.cadAt = now; }
    if (x.wheelRevs != null) {
      rd.wspd = wheel.push(x.wheelRevs, x.wheelTime, x.wheelRes, now) * S.me.wheel / 60000;
      rd.wspdAt = now;
      if (ride?.state === 'run' && wheel.dc > 0 && wheel.dc < 60) ride.dist += wheel.dc * S.me.wheel / 1000;
    }
  } catch { /* 数据包不完整，跳过这一个 */ }
}
const STATE_TEXT = { off: '未连接，点一下连接', connecting: '正在连接…', lost: '信号断了，正在重连…' };
function onSensorState(s) {
  const btn = $(s.kind === 'hr' ? 's-hr' : 's-cad');
  btn.dataset.state = s.state;
  btn.querySelector('.s-state').textContent = s.state === 'on'
    ? `${s.name || '已连接'}${s.battery != null ? ` · 电量 ${s.battery}%` : ''}` : STATE_TEXT[s.state];
  if (s.kind === 'cad') {
    btn.querySelector('.s-name').textContent = s.state !== 'on' ? '踏频器 / 功率计' : s.proto === 'cp' ? '功率计' : '踏频器';
    $('d-pwr-box').hidden = !(s.state === 'on' && s.proto === 'cp');
  }
  const name = s.kind === 'hr' ? '心率带' : '踏频器';
  if (ride?.state === 'run' && s.state === 'lost' && s.prev === 'on') say(`${name}断开了`);
  if (ride?.state === 'run' && s.state === 'on' && s.prev === 'lost') say(`${name}重新连上了`);
  if (s.state === 'off') {
    if (s.kind === 'hr') Object.assign(rd, { hr: null, hrAt: 0, contact: null });
    else { Object.assign(rd, { cad: 0, cadAt: 0, pwr: null, pwrAt: 0, wspdAt: 0 }); crank.reset(); wheel.reset(); }
  }
}
async function connectSensor(kind, showAll = false) {
  const s = sensor(kind);
  if (s.state !== 'off') {
    toast(`${s.name || '传感器'}${s.state === 'on' ? '已连接' : '正在连接'}`, { label: '断开', run: () => s.disconnect() });
    return;
  }
  if (!S.demo && !HAS_BT) { renderBtNote(); toast('这个浏览器不能连蓝牙，看下面的说明'); return; }
  try { await s.connect(showAll); }
  catch (e) {
    if (e?.name === 'NotFoundError' && /cancel/i.test(e.message)) return; // 关掉了设备列表
    toast(btError(e, kind));
  }
}
function btError(e, kind) {
  const m = String(e?.message || e || '');
  if (/globally disabled|adapter|not available|unavailable/i.test(m)) return '手机蓝牙没打开（安卓手机还要打开定位）';
  if (/permission|denied/i.test(m) || e?.name === 'SecurityError' || e?.name === 'NotAllowedError') return '没有蓝牙权限，请在浏览器设置里允许';
  if (/service/i.test(m) || e?.name === 'NotFoundError') return kind === 'hr' ? '这个设备没有心率数据' : '这个设备没有踏频或功率数据';
  return '连接失败：' + m;
}
function renderBtNote() {
  let t = '';
  if (S.demo) t = '演示模式：心率、踏频和 GPS 都是模拟的，到设置里可以关掉。';
  else if (!HAS_BT) {
    t = /iPhone|iPad|iPod/.test(navigator.userAgent)
      ? '苹果手机的浏览器不能连蓝牙传感器。可以在 App Store 装 Bluefy 浏览器，用它打开这个网页。'
      : '这个浏览器不能连蓝牙传感器。安卓手机请用 Chrome 打开这个网页。';
  }
  $('bt-note').textContent = t;
  $('bt-note').hidden = !t;
}

function gpsMsg(t) { $('o-gps').textContent = t; }
function startGPS() {
  if (gpsStop) return;
  if (S.demo) {
    gpsStop = simGPS(S.loc ? [S.loc.lat, S.loc.lon] : [31.2304, 121.4737], onPos);
    gpsMsg('GPS：模拟');
    return;
  }
  if (!navigator.geolocation) { gpsMsg('这个浏览器不能定位'); return; }
  const id = navigator.geolocation.watchPosition(onPos,
    e => gpsMsg(e.code === 1 ? 'GPS：没有定位权限' : 'GPS：正在找信号…'),
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
  gpsStop = () => navigator.geolocation.clearWatch(id);
  gpsMsg('GPS：正在找信号…');
}
function stopGPS() { if (gpsStop) { gpsStop(); gpsStop = null; } }
function onPos(p) {
  const { latitude: lat, longitude: lon, accuracy: acc, speed } = p.coords, now = Date.now();
  if (acc > 35) { gpsMsg(`GPS：信号弱（误差 ${Math.round(acc)} 米）`); return; }
  gpsMsg(`GPS：误差 ${Math.round(acc)} 米`);
  rd.gpsAt = now;
  const sp = speed != null && speed >= 0 ? speed : null;
  if (rd.lat == null) { Object.assign(rd, { lat, lon, posT: now, gspd: sp ?? 0 }); return; }
  const d = hav([rd.lat, rd.lon], [lat, lon]);
  if (d < Math.max(5, acc * 0.6)) { if (sp != null) rd.gspd = sp; return; } // 原地漂移不算距离
  const dt = (now - rd.posT) / 1000;
  rd.gspd = sp ?? (dt > 0 ? d / dt : 0);
  // 有车轮速度传感器时距离按车轮算，GPS 只补没有车轮数据的时候
  if (ride?.state === 'run' && now - rd.wspdAt >= 5000) ride.dist += d;
  Object.assign(rd, { lat, lon, posT: now });
}

const dist = r => r?.dist || 0;
const spoken = ms => { const m = Math.round(ms / MIN); return m >= 60 ? `${Math.floor(m / 60)}小时${m % 60 ? `${m % 60}分` : ''}` : `${m}分钟`; };
const round6 = x => x == null ? null : Math.round(x * 1e6) / 1e6;

function startRide() {
  if (ride && ride.state !== 'done') return;
  const now = Date.now();
  ride = { v: 1, id: 'r' + now, start: now, state: 'run', last: now, moving: 0, extra: 0, pausedAt: 0,
    dist: 0, hrSum: 0, hrN: 0, hrMax: 0, cadSum: 0, cadN: 0, pwrSum: 0, pwrN: 0,
    zones: [0, 0, 0, 0, 0], s: [], said: 0, savedAt: 0, loop: S.plan.loop || '' };
  hrHigh = 0;
  $('summary').hidden = true;
  $('resume').hidden = true;
  setControls();
  keepAwake(true);
  startGPS();
  if (!tickTimer) tickTimer = setInterval(onTick, 1000);
  say('开始记录，注意安全');
  persist();
  onTick();
}
function pauseResume() {
  if (!ride || ride.state === 'done') return;
  const now = Date.now();
  if (ride.state === 'run') {
    tickRide(now);
    ride.state = 'pause';
    ride.pausedAt = now;
    say('暂停');
  } else {
    ride.extra += Math.min(now - ride.pausedAt, 10 * MIN); // 停车时车灯多半还亮着，最多算 10 分钟
    ride.state = 'run';
    ride.last = now;
    $('resume').hidden = true;
    keepAwake(true);
    startGPS();
    say('继续');
  }
  setControls();
  persist();
  onTick();
}
function finishRide() {
  if (!ride || ride.state === 'done') return;
  const now = Date.now();
  if (ride.state === 'run') tickRide(now); else ride.extra += Math.min(now - ride.pausedAt, 10 * MIN);
  ride.state = 'done';
  const keep = ride.moving >= MIN, sum = summarize(ride), lightMin = Math.round((ride.moving + ride.extra) / MIN);
  if (keep) {
    S.rides.unshift(sum);
    S.lights.forEach(l => { l.used += lightMin; });
    save();
    store.set(LAST, { start: ride.start, s: ride.s });
  }
  store.del(ACTIVE);
  $('resume').hidden = true;
  keepAwake(false);
  say(keep ? `骑行结束，用时${spoken(ride.moving)}，${(dist(ride) / 1000).toFixed(1)}公里` : '骑行结束');
  setControls();
  showSummary(keep ? sum : null, lightMin);
  onTick();
}
function summarize(r) {
  const d = dist(r);
  return { id: r.id, at: r.start, moving: r.moving, dist: Math.round(d), spd: r.moving ? d / (r.moving / 1000) * 3.6 : 0,
    hr: r.hrN ? Math.round(r.hrSum / r.hrN) : null, hrMax: r.hrMax || null,
    cad: r.cadN ? Math.round(r.cadSum / r.cadN) : null, pwr: r.pwrN ? Math.round(r.pwrSum / r.pwrN) : null,
    zones: r.zones.map(z => Math.round(z)), loop: r.loop };
}
function persist() {
  if (!ride || ride.state === 'done') return;
  ride.savedAt = Date.now();
  store.set(ACTIVE, ride);
}

// 每秒一次：累计时间、心率区间、踏频，记一个点；顺便检查心率上限和定时播报
function tickRide(now) {
  if (!ride || ride.state !== 'run') return;
  const dt = Math.max(0, now - ride.last), w = Math.min(dt, 5000) / 1000;
  ride.last = now;
  ride.moving += dt;
  const hr = val('hr'), cad = val('cad'), pwr = val('pwr');
  if (hr) {
    ride.hrSum += hr * w; ride.hrN += w; ride.hrMax = Math.max(ride.hrMax, hr);
    const z = zoneOf(hr);
    if (z >= 0) ride.zones[z] += w;
  }
  if (cad > 0) { ride.cadSum += cad * w; ride.cadN += w; }
  if (pwr != null) { ride.pwrSum += pwr * w; ride.pwrN += w; }
  ride.s.push([Math.round((now - ride.start) / 1000), round6(rd.lat), round6(rd.lon), hr, cad, pwr]);
  const alarm = S.me.alarm;
  if (alarm && hr && hr > alarm) {
    hrHigh += w;
    if (hrHigh >= 5 && now - lastAlarm > MIN) {
      lastAlarm = now;
      if (S.voice.alarm) say(`心率${hr}，超过上限了，放慢一点`);
      const m = $('m-hr');
      m.classList.remove('flash');
      void m.offsetWidth;
      m.classList.add('flash');
    }
  } else hrHigh = 0;
  const every = +S.voice.every * MIN;
  if (every && ride.moving >= (ride.said + 1) * every) {
    ride.said = Math.floor(ride.moving / every);
    say([`已骑${spoken(ride.moving)}`, `${(dist(ride) / 1000).toFixed(1)}公里`, hr && `心率${hr}`, cad && `踏频${cad}`].filter(Boolean).join('，'));
  }
  if (now - ride.savedAt > 15000) persist();
}
function onTick() {
  tickRide(Date.now());
  if (view === 'ride') renderDash();
}

function renderDash() {
  const hr = val('hr'), cad = val('cad'), pwr = val('pwr'), spd = val('spd'), mx = maxHr(), z = zoneOf(hr);
  $('d-hr').textContent = hr ?? '--';
  $('m-hr').dataset.z = z >= 0 ? z + 1 : '';
  let zt = '';
  if (hr && rd.contact === false) zt = '心率带没贴紧，把电极沾湿';
  else if (!mx) zt = sensors.hr?.state === 'on' ? '到设置里填年龄，才能显示心率区间' : '';
  else if (hr) zt = z >= 0 ? `${ZONES[z]} · 最大心率的 ${Math.round(hr / mx * 100)}%` : `低于区间 · ${Math.round(hr / mx * 100)}%`;
  $('d-zone').textContent = zt;
  const mk = $('d-zmark');
  mk.hidden = !(hr && mx);
  if (hr && mx) mk.style.left = `${clamp((hr / mx - 0.5) / 0.5, 0, 1) * 100}%`;
  const lo = S.me.cadLo, hi = S.me.cadHi;
  $('d-cad').textContent = cad ?? '--';
  $('m-cad').dataset.st = cad == null ? '' : cad === 0 ? 'zero' : cad < lo ? 'low' : cad > hi ? 'high' : 'ok';
  $('d-cadhint').textContent = cad == null ? `目标 ${lo}–${hi}`
    : cad === 0 ? '在滑行' : cad < lo ? `偏低，换轻一点的挡（目标 ${lo}–${hi}）` : cad > hi ? `偏高（目标 ${lo}–${hi}）` : `正好（目标 ${lo}–${hi}）`;
  $('d-time').textContent = clock(ride ? ride.moving : 0);
  const km = dist(ride) / 1000;
  $('d-dist').textContent = km.toFixed(km >= 100 ? 1 : 2);
  $('d-spd').textContent = spd != null ? (spd * 3.6).toFixed(1) : '--';
  $('d-pwr').textContent = pwr ?? '--';
}

function setControls() {
  const st = ride?.state || 'idle', active = st === 'run' || st === 'pause';
  $('b-start').hidden = active;
  $('b-start').textContent = st === 'done' ? '再骑一次' : '开始骑行';
  $('b-pause').hidden = !active;
  $('b-pause').textContent = st === 'pause' ? '继续' : '暂停';
  $('b-pause').classList.toggle('primary', st === 'pause');
  $('b-stop').hidden = !active;
}

function enterRide() {
  renderBtNote();
  setControls();
  $('o-red').setAttribute('aria-pressed', !!S.red);
  $('o-voice').setAttribute('aria-pressed', !!S.voice.on);
  if (!tickTimer) tickTimer = setInterval(onTick, 1000);
  startGPS();
  if (ride && ride.state !== 'done') keepAwake(true);
  onTick();
}
function leaveRide() {
  if (ride && ride.state !== 'done') return; // 骑行中切到别的页面，照样记录
  clearInterval(tickTimer);
  tickTimer = null;
  stopGPS();
  keepAwake(false);
}

function zoneTime(sec) { return sec >= 60 ? fmtDur(sec / 60) : `${Math.round(sec)}秒`; }
function showSummary(sum, lightMin) {
  const el = $('summary');
  el.hidden = false;
  if (!sum) { el.innerHTML = '<h2>骑行太短</h2><p class="dim">不到 1 分钟，没有保存。</p>'; return; }
  const zt = sum.zones.reduce((a, b) => a + b, 0);
  const stat = (k, v, u = '') => `<div class="stat"><b>${v}</b><span>${k}${u ? ' · ' + u : ''}</span></div>`;
  el.innerHTML = `<h2>本次骑行</h2><p class="dim">${md(sum.at)} ${hm(sum.at)} 出发</p>
<div class="stats">${stat('用时', clock(sum.moving))}${stat('距离', (sum.dist / 1000).toFixed(2), '公里')}${stat('均速', sum.spd ? sum.spd.toFixed(1) : '--', '公里/时')}${stat('平均心率', sum.hr ?? '--')}${stat('最高心率', sum.hrMax ?? '--')}${stat('平均踏频', sum.cad ?? '--')}${sum.pwr != null ? stat('平均功率', sum.pwr, '瓦') : ''}</div>
${zt ? `<h3>心率区间</h3><div class="zones">${sum.zones.map((s, i) => `<div class="zrow" data-z="${i + 1}"><span>${ZONES[i]}</span><div class="zb"><i style="width:${(s / zt * 100).toFixed(1)}%"></i></div><span>${zoneTime(s)}</span></div>`).join('')}</div>` : ''}
<p class="hint">车灯电量已扣掉 ${fmtDur(lightMin)}。</p>
<div class="row"><button type="button" class="btn" id="sum-gpx">导出 GPX</button><button type="button" class="btn" id="sum-loop">存为常骑路线</button></div>`;
}

// GPX 带心率、踏频（Garmin 扩展）和功率，Strava、行者、佳明都能导入
function gpx(tr) {
  const pts = tr.s.filter(p => p[1] != null);
  if (!pts.length) return null;
  const iso = t => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
  const body = pts.map(([sec, la, lo, hr, cad, pw]) => {
    const tpx = (hr ? `<gpxtpx:hr>${hr}</gpxtpx:hr>` : '') + (cad != null ? `<gpxtpx:cad>${cad}</gpxtpx:cad>` : '');
    const ext = (pw != null ? `<power>${pw}</power>` : '') + (tpx ? `<gpxtpx:TrackPointExtension>${tpx}</gpxtpx:TrackPointExtension>` : '');
    return `<trkpt lat="${la}" lon="${lo}"><time>${iso(tr.start + sec * 1000)}</time>${ext ? `<extensions>${ext}</extensions>` : ''}</trkpt>`;
  }).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="今晚骑行" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1">
<metadata><time>${iso(tr.start)}</time></metadata>
<trk><name>夜骑 ${localDate(tr.start)}</name><type>cycling</type><trkseg>
${body}
</trkseg></trk>
</gpx>
`;
}
const lastTrack = () => store.get(LAST, null);
function exportGpx() {
  const tr = lastTrack(), xml = tr && gpx(tr);
  if (!xml) { toast('这次没有 GPS 轨迹，导不出 GPX'); return; }
  download(`夜骑-${localDate(tr.start)}.gpx`, xml, 'application/gpx+xml');
}
function saveLoop() {
  const tr = lastTrack();
  const pts = tr ? thin(tr.s.filter(p => p[1] != null).map(p => [p[1], p[2]])) : [];
  const len = pathLength(pts);
  if (len < 1000) { toast('这次的轨迹不到 1 公里，存不了'); return; }
  const id = 'p' + Date.now();
  S.loops.push({ id, name: `${md(tr.start).split(' ')[0]}的路线`, pts, km: Math.round(len / 100) / 10 });
  S.plan.loop = id;
  save();
  toast(`存好了，${(len / 1000).toFixed(1)} 公里。可以到设置里改名`);
}

// ---------- 记录 ----------
function renderLog() {
  const rides = S.rides, w = wall(Date.now());
  const mon = zoned(w.y, w.mo, w.d - (w.wd + 6) % 7), first = zoned(w.y, w.mo, 1);
  const tot = from => {
    const r = rides.filter(x => x.at >= from);
    return { n: r.length, km: r.reduce((s, x) => s + x.dist, 0) / 1000, ms: r.reduce((s, x) => s + x.moving, 0) };
  };
  $('totals').innerHTML = [['本周', tot(mon)], ['本月', tot(first)]].map(([k, t]) =>
    `<div class="tot"><span>${k}</span><b>${t.km.toFixed(1)}</b><span>公里 · ${t.n} 次 · ${fmtDur(t.ms / MIN)}</span></div>`).join('');
  $('rides-empty').hidden = rides.length > 0;
  $('rides').innerHTML = rides.map((r, i) => `<li><div class="rh"><b>${md(r.at)} ${hm(r.at)}</b><button type="button" class="link" data-del="${i}">删除</button></div>
<div class="rs"><span>${clock(r.moving)}</span><span>${(r.dist / 1000).toFixed(1)} 公里</span>${r.spd ? `<span>${r.spd.toFixed(1)} 公里/时</span>` : ''}${r.hr ? `<span>心率 ${r.hr}</span>` : ''}${r.cad ? `<span>踏频 ${r.cad}</span>` : ''}${r.pwr != null ? `<span>${r.pwr} 瓦</span>` : ''}</div></li>`).join('');
  $('last-gpx').hidden = !lastTrack();
}

// ---------- 设置 ----------
function renderSettings() {
  renderHeader();
  $('set-loc').textContent = S.loc ? `现在：${S.loc.name}（${S.loc.lat.toFixed(2)}, ${S.loc.lon.toFixed(2)}）` : '还没设置位置';
  $('me-age').value = S.me.age ?? '';
  $('me-max').value = S.me.max ?? '';
  $('me-max').placeholder = S.me.age ? `估算 ${Math.round(208 - 0.7 * S.me.age)}` : '按年龄估算';
  $('me-alarm').value = S.me.alarm ?? '';
  $('me-clo').value = S.me.cadLo;
  $('me-chi').value = S.me.cadHi;
  $('me-wheel').value = S.me.wheel;
  $('vc-every').value = S.voice.every;
  $('vc-alarm').checked = !!S.voice.alarm;
  $('demo').checked = !!S.demo;
  $('lights-list').innerHTML = S.lights.map(l => `<div class="lrow" data-id="${esc(l.id)}">
<input id="ln-${esc(l.id)}" data-f="name" value="${esc(l.name)}" aria-label="车灯名称" maxlength="12">
<label class="mini"><input id="lh-${esc(l.id)}" data-f="hours" type="number" inputmode="decimal" step="0.5" min="0.5" max="50" value="${l.hours}" aria-label="${esc(l.name)}续航">小时</label>
<button type="button" class="link" data-rm="${esc(l.id)}">删除</button></div>`).join('') || '<p class="dim">还没有车灯。</p>';
  $('loops-list').innerHTML = S.loops.map(l => `<div class="lrow" data-id="${esc(l.id)}">
<input id="lp-${esc(l.id)}" data-f="lname" value="${esc(l.name)}" aria-label="路线名称" maxlength="20">
<span class="km">${l.km} 公里</span><button type="button" class="link" data-rml="${esc(l.id)}">删除</button></div>`).join('') || '<p class="dim">还没有路线。</p>';
}

function bindSettings() {
  const meField = (id, key, lo, hi, empty) => $(id).addEventListener('change', e => {
    const raw = e.target.value.trim(), n = num(raw, lo, hi);
    if (raw && n == null) { toast(`请填 ${lo} 到 ${hi} 之间的数`); renderSettings(); return; }
    S.me[key] = raw ? Math.round(n) : empty;
    if (S.me.cadLo > S.me.cadHi) [S.me.cadLo, S.me.cadHi] = [S.me.cadHi, S.me.cadLo];
    save();
    renderSettings();
  });
  meField('me-age', 'age', 10, 100, null);
  meField('me-max', 'max', 100, 230, null);
  meField('me-alarm', 'alarm', 80, 230, null);
  meField('me-clo', 'cadLo', 40, 130, 75);
  meField('me-chi', 'cadHi', 50, 150, 95);
  meField('me-wheel', 'wheel', 1000, 2500, 2105);
  $('vc-every').onchange = e => { S.voice.every = +e.target.value; save(); };
  $('vc-alarm').onchange = e => { S.voice.alarm = e.target.checked; save(); };
  $('demo').onchange = e => {
    S.demo = e.target.checked;
    save();
    for (const k of ['hr', 'cad']) if (sensors[k]) { sensors[k].disconnect(); sensors[k] = null; }
    stopGPS();
    Object.assign(rd, { lat: null, lon: null });
    toast(S.demo ? '演示模式开了，到「骑行」页连接模拟传感器' : '演示模式关了');
  };

  $('lights-list').addEventListener('change', e => {
    const row = e.target.closest('[data-id]'), l = row && S.lights.find(x => x.id === row.dataset.id);
    if (!l) return;
    if (e.target.dataset.f === 'name') l.name = e.target.value.trim() || l.name;
    if (e.target.dataset.f === 'hours') {
      const n = num(e.target.value, 0.5, 50);
      if (n) l.hours = n; else toast('续航请填 0.5 到 50 小时');
    }
    S.sample = false;
    save();
    renderSettings();
  });
  $('lights-list').addEventListener('click', e => {
    const b = e.target.closest('[data-rm]');
    if (!b) return;
    const i = S.lights.findIndex(x => x.id === b.dataset.rm);
    if (i < 0) return;
    const [l] = S.lights.splice(i, 1);
    save();
    renderSettings();
    toast(`删掉了${l.name}`, { label: '撤销', run: () => { S.lights.splice(i, 0, l); save(); renderSettings(); } });
  });
  $('light-add').onclick = () => {
    const l = { id: 'lt' + Date.now(), name: '车灯', hours: 3, used: 0 };
    S.lights.push(l);
    S.sample = false;
    save();
    renderSettings();
    $('ln-' + l.id)?.select();
  };

  $('loops-list').addEventListener('change', e => {
    const row = e.target.closest('[data-id]'), l = row && S.loops.find(x => x.id === row.dataset.id);
    if (!l || e.target.dataset.f !== 'lname') return;
    l.name = e.target.value.trim() || l.name;
    save();
    renderSettings();
  });
  $('loops-list').addEventListener('click', e => {
    const b = e.target.closest('[data-rml]');
    if (!b) return;
    const i = S.loops.findIndex(x => x.id === b.dataset.rml);
    if (i < 0) return;
    const [l] = S.loops.splice(i, 1);
    save();
    renderSettings();
    toast(`删掉了「${l.name}」`, { label: '撤销', run: () => { S.loops.splice(i, 0, l); save(); renderSettings(); } });
  });
  $('loop-file').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const { pts, name } = parseTrack(await f.text());
      const p = thin(pts), len = pathLength(p);
      if (p.length < 5 || len < 1000) throw new Error('文件里没有轨迹，或者路线不到 1 公里');
      const l = { id: 'p' + Date.now(), name: (name || f.name.replace(/\.[^.]+$/, '')).slice(0, 20) || '我的环线', pts: p, km: Math.round(len / 100) / 10 };
      S.loops.push(l);
      S.plan.loop = l.id;
      save();
      renderSettings();
      toast(`导入了「${l.name}」，${l.km} 公里`);
    } catch (err) { toast(err.message || '导入失败'); }
  };

  $('bk-out').onclick = () => download(`今晚骑行备份-${localDate()}.json`, JSON.stringify(S), 'application/json');
  $('bk-in').onchange = async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      if (!d || d.v !== 1) throw new Error();
      if (!confirm('导入备份会替换这台手机上现在的设置和骑行记录。继续吗？')) return;
      store.set(KEY, d);
      S = loadState();
      save();
      applyZone();
      applyRed();
      renderSettings();
      refreshWeather();
      toast('备份导入好了');
    } catch { toast('这不是今晚骑行的备份文件'); }
  };
}

function applyRed() {
  document.documentElement.classList.toggle('red', !!S.red);
  $('o-red').setAttribute('aria-pressed', !!S.red);
  document.querySelector('meta[name=theme-color]').content = S.red ? '#000000' : '#07090d';
  if (A) drawSky();
}

// 长按 1.2 秒才结束，防止颠簸时误触；键盘回车直接结束
function bindHold(btn, done) {
  let t = null, fired = false;
  const stop = () => { clearTimeout(t); t = null; btn.classList.remove('holding'); };
  btn.addEventListener('pointerdown', () => {
    fired = false;
    btn.classList.add('holding');
    t = setTimeout(() => { fired = true; stop(); done(); }, 1200);
  });
  for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) btn.addEventListener(ev, stop);
  btn.addEventListener('contextmenu', e => e.preventDefault());
  btn.addEventListener('click', e => {
    if (fired) { fired = false; return; }
    if (e.detail === 0) done(); else toast('按住 1 秒才会结束');
  });
}

function bind() {
  document.querySelectorAll('.tabs a').forEach(a => a.addEventListener('click', e => { e.preventDefault(); show(a.dataset.v); }));
  addEventListener('hashchange', () => show(location.hash.slice(1)));
  $('refresh').onclick = () => { if (S.loc) refreshWeather(true); else show('tonight'); };
  $('loc-btn').onclick = () => show('settings');
  $('fr-gps').onclick = locate;
  $('set-gps').onclick = locate;
  $('fr-search').onsubmit = e => { e.preventDefault(); search($('fr-q').value, $('fr-results')); };
  $('set-search').onsubmit = e => { e.preventDefault(); search($('set-q').value, $('set-results')); };
  $('plan').onsubmit = e => e.preventDefault();
  $('p-time').onchange = e => { if (e.target.value) { S.plan.time = e.target.value; save(); renderTonight(); } };
  $('p-dur').onchange = e => { S.plan.dur = +e.target.value; save(); renderTonight(); };
  $('p-loop').onchange = e => { S.plan.loop = e.target.value; save(); renderTonight(); };
  $('c-lights').addEventListener('click', e => {
    const c = e.target.closest('[data-charge]');
    if (c) {
      const l = S.lights.find(x => x.id === c.dataset.charge);
      if (!l) return;
      const old = l.used;
      l.used = 0;
      save();
      renderLights();
      toast(`${l.name}记为充满`, { label: '撤销', run: () => { l.used = old; save(); renderLights(); } });
      return;
    }
    if (e.target.closest('#lights-log')) {
      const m = +S.plan.dur, old = S.lights.map(l => l.used);
      S.lights.forEach(l => { l.used += m; });
      save();
      renderLights();
      toast(`每个车灯记入 ${fmtDur(m)}`, { label: '撤销', run: () => { S.lights.forEach((l, i) => { l.used = old[i] ?? l.used; }); save(); renderLights(); } });
    }
  });
  $('c-check').addEventListener('change', e => {
    const i = Number(e.target.dataset.ck);
    if (Number.isNaN(i)) return;
    const set = new Set(S.check.done);
    if (e.target.checked) set.add(i); else set.delete(i);
    S.check.done = [...set];
    save();
    renderCheck();
  });

  $('s-hr').onclick = () => connectSensor('hr');
  $('s-cad').onclick = () => connectSensor('cad');
  $('bt-all-hr').onclick = () => connectSensor('hr', true);
  $('bt-all-cad').onclick = () => connectSensor('cad', true);
  $('b-start').onclick = startRide;
  $('b-pause').onclick = pauseResume;
  bindHold($('b-stop'), finishRide);
  $('o-red').onclick = () => { S.red = !S.red; save(); applyRed(); };
  $('o-voice').onclick = () => {
    S.voice.on = !S.voice.on;
    save();
    $('o-voice').setAttribute('aria-pressed', S.voice.on);
    if (S.voice.on) say('语音播报打开了');
  };
  $('summary').addEventListener('click', e => {
    if (e.target.closest('#sum-gpx')) exportGpx();
    if (e.target.closest('#sum-loop')) saveLoop();
  });

  $('rides').addEventListener('click', e => {
    const b = e.target.closest('[data-del]');
    if (!b) return;
    const i = +b.dataset.del, [r] = S.rides.splice(i, 1);
    save();
    renderLog();
    toast('删掉了一条记录', { label: '撤销', run: () => { S.rides.splice(i, 0, r); save(); renderLog(); } });
  });
  $('last-gpx').onclick = exportGpx;
  bindSettings();

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') { persist(); return; }
    refreshWeather();
    if (ride && ride.state !== 'done') keepAwake(true);
    if (view === 'tonight') renderTonight();
  });
  addEventListener('pagehide', persist);
}

function init() {
  if (S.loc && !S.loc.tz && wxMatches() && W.tz) { S.loc.tz = W.tz; save(); }
  applyZone();
  applyRed();
  bind();
  const saved = store.get(ACTIVE, null);
  if (saved && saved.state !== 'done' && Array.isArray(saved.s)) {
    ride = saved;
    ride.state = 'pause';
    ride.pausedAt = Math.min(Date.now(), ride.savedAt || Date.now());
    $('resume').hidden = false;
  }
  show(ride ? 'ride' : location.hash.slice(1) || 'tonight');
  refreshWeather();
  const skyObserver = new ResizeObserver(() => drawSky());
  skyObserver.observe($('sky-fig'));
  window.speechSynthesis?.getVoices(); // 有的手机要先读一次语音列表
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => { /* 不能离线也能用 */ });
  }
}

init();
