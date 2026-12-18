// 天气：取数、插值，以及对骑行时段的判断——能不能出发、怎么穿、风向、天色、环线怎么绕。
import { RAD, clamp, hav, bearing, beaufort, dirName, angDiff, distText, hm, wall, zoned } from './util.js';
import { sunAltitude, sunTimes, moonAltitude, moonIllumination, moonPhaseName } from './astro.js';

const MIN = 60000, HOUR = 36e5;
const VARS = ['temperature_2m', 'apparent_temperature', 'dew_point_2m', 'precipitation_probability',
  'precipitation', 'weather_code', 'cloud_cover', 'visibility', 'wind_speed_10m', 'wind_direction_10m', 'wind_gusts_10m'];
const KEYS = ['temp', 'app', 'dew', 'pp', 'pr', 'code', 'cloud', 'vis', 'ws', 'wd', 'wg'];

async function get(url, ms) {
  const c = new AbortController(), timer = setTimeout(() => c.abort(), ms);
  try { return await fetch(url, { signal: c.signal }); }
  catch (e) { throw new Error(e.name === 'AbortError' ? '网络超时' : '连不上网络'); }
  finally { clearTimeout(timer); }
}

// Open-Meteo 逐小时预报：昨天到后天，风速单位米/秒，时间是 UTC 秒
export async function fetchWeather(lat, lon) {
  const q = new URLSearchParams({
    latitude: lat.toFixed(4), longitude: lon.toFixed(4), hourly: VARS.join(','),
    wind_speed_unit: 'ms', timeformat: 'unixtime', timezone: 'auto', past_days: '1', forecast_days: '3',
  });
  const r = await get('https://api.open-meteo.com/v1/forecast?' + q, 15000);
  if (!r.ok) throw new Error(`天气服务返回 ${r.status}`);
  const j = await r.json();
  if (!j.hourly || !Array.isArray(j.hourly.time)) throw new Error('天气数据格式不对');
  const w = { t: j.hourly.time.map(s => s * 1000), lat, lon, tz: j.timezone || '', fetched: Date.now() };
  VARS.forEach((k, i) => { w[KEYS[i]] = j.hourly[k] || w.t.map(() => null); });
  return prep(w);
}

// 风拆成东西、南北两个分量，插值时风向才不会在 350° 和 10° 之间乱跳
export function prep(w) {
  w.u = w.ws.map((s, i) => s == null || w.wd[i] == null ? null : s * Math.sin(w.wd[i] * RAD));
  w.v = w.ws.map((s, i) => s == null || w.wd[i] == null ? null : s * Math.cos(w.wd[i] * RAD));
  return w;
}

export async function searchPlace(name) {
  const q = new URLSearchParams({ name, count: '8', language: 'zh', format: 'json' });
  const r = await get('https://geocoding-api.open-meteo.com/v1/search?' + q, 12000);
  if (!r.ok) throw new Error(`搜索服务返回 ${r.status}`);
  const j = await r.json();
  return (j.results || []).map(x => ({
    name: x.name,
    area: [...new Set([x.admin2, x.admin1, x.country])].filter(v => v && v !== x.name).join(' · '),
    lat: x.latitude, lon: x.longitude, tz: x.timezone || '',
  }));
}

export const covers = (w, t0, t1) => !!w && w.t.length > 1 && t0 >= w.t[0] && t1 <= w.t[w.t.length - 1];

function idx(w, t) {
  const a = w.t;
  if (t <= a[0]) return 0;
  if (t >= a[a.length - 1]) return a.length - 2;
  let lo = 0, hi = a.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (a[m] <= t) lo = m; else hi = m; }
  return lo;
}
function lerp(arr, i, f) {
  const a = arr[i], b = arr[i + 1];
  if (a == null) return b ?? null;
  if (b == null) return a;
  return a + (b - a) * f;
}

// 任意时刻的天气：逐小时数据线性插值
export function at(w, t) {
  const i = idx(w, t), f = clamp((t - w.t[i]) / (w.t[i + 1] - w.t[i]), 0, 1), n = f < 0.5 ? i : i + 1;
  const u = lerp(w.u, i, f) ?? 0, v = lerp(w.v, i, f) ?? 0;
  const ws = lerp(w.ws, i, f) ?? Math.hypot(u, v);
  return {
    t, ws, wd: (Math.atan2(u, v) / RAD + 360) % 360,
    temp: lerp(w.temp, i, f), app: lerp(w.app, i, f), dew: lerp(w.dew, i, f),
    vis: lerp(w.vis, i, f), cloud: lerp(w.cloud, i, f), wg: lerp(w.wg, i, f) ?? ws,
    code: w.code[n], pp: w.pp[n],
  };
}

export const WX = {
  0: '晴', 1: '晴间少云', 2: '多云', 3: '阴', 45: '雾', 48: '冻雾',
  51: '小毛毛雨', 53: '毛毛雨', 55: '较强毛毛雨', 56: '冻毛毛雨', 57: '强冻毛毛雨',
  61: '小雨', 63: '中雨', 65: '大雨', 66: '冻雨', 67: '强冻雨',
  71: '小雪', 73: '中雪', 75: '大雪', 77: '米雪', 80: '小阵雨', 81: '阵雨', 82: '强阵雨',
  85: '阵雪', 86: '强阵雪', 95: '雷阵雨', 96: '雷阵雨伴冰雹', 99: '强雷阵雨伴冰雹',
};
const SEV = { 45: 2, 48: 2, 51: 1, 53: 1, 55: 2, 56: 5, 57: 5, 61: 2, 63: 3, 65: 4, 66: 5, 67: 5,
  71: 3, 73: 4, 75: 5, 77: 3, 80: 2, 81: 3, 82: 4, 85: 3, 86: 5, 95: 6, 96: 6, 99: 6 };
const sev = c => SEV[c] ?? 0;
const SNOW = [71, 73, 75, 77, 85, 86];
const avg = xs => xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0;
const sum = xs => xs.reduce((s, x) => s + x, 0);
const cross = (t0, t1, v0, v1) => v0 === v1 ? t0 : t0 + (t1 - t0) * (v0 / (v0 - v1));

// 把骑行时段（每 10 分钟一个点）汇总成一组数
export function analyze(w, start, durMin, lat, lon) {
  const end = start + durMin * MIN, S = [];
  for (let t = start; t < end; t += 10 * MIN) S.push(at(w, t));
  S.push(at(w, end));
  const num = k => S.map(s => s[k]).filter(x => x != null && !Number.isNaN(x));
  const last = S[S.length - 1], temps = num('temp');
  const a = { start, end, durMin, S, lat, lon };
  a.tStart = S[0].temp; a.tEnd = last.temp;
  a.tMin = Math.min(...temps); a.tMax = Math.max(...temps);
  a.appMin = Math.min(...S.map(s => s.app ?? s.temp));
  a.wsMax = Math.max(...num('ws')); a.wgMax = Math.max(...num('wg')); a.wsMean = avg(num('ws'));
  const mu = avg(S.map(s => s.ws * Math.sin(s.wd * RAD))), mv = avg(S.map(s => s.ws * Math.cos(s.wd * RAD)));
  a.wdMean = (Math.atan2(mu, mv) / RAD + 360) % 360;
  a.wdStart = S[0].wd; a.wdEnd = last.wd; a.wsStart = S[0].ws; a.wsEnd = last.ws;
  const vis = num('vis'); a.visMin = vis.length ? Math.min(...vis) : null;
  a.spreadMin = Math.min(...S.map(s => s.dew == null || s.temp == null ? 99 : s.temp - s.dew));
  const cl = num('cloud'); a.cloud = cl.length ? avg(cl) : null;
  a.codeStart = S[0].code;
  // 逐小时字段。降水量记的是前一小时的累计
  const hours = (lo, hi) => w.t.map((t, i) => [t, i]).filter(([t]) => t > lo && t <= hi).map(([, i]) => i);
  a.prWin = sum(hours(start, end + HOUR - 1).map(i => w.pr[i] || 0));
  a.prPast = sum(hours(start - 12 * HOUR, start).map(i => w.pr[i] || 0));
  const near = hours(start - HOUR / 2 - 1, end + HOUR / 2);
  a.ppMax = Math.max(0, ...near.map(i => w.pp[i] ?? 0));
  a.codes = near.map(i => w.code[i]).filter(c => c != null);
  a.codeWorst = a.codes.reduce((m, c) => sev(c) >= sev(m) ? c : m, a.codeStart ?? 0);
  sky(a, lat, lon);
  return a;
}

function sky(a, lat, lon) {
  const { start, end } = a, step = 5 * MIN, MH = 0.133;
  let pt = start, ps = sunAltitude(new Date(start), lat, lon), pm = moonAltitude(new Date(start), lat, lon) - MH;
  let up = 0, n = 0;
  a.sunStart = ps; a.darkAt = a.lightAt = a.moonRise = a.moonSet = null;
  for (let t = Math.min(start + step, end); t > pt; t = Math.min(t + step, end)) {
    const s = sunAltitude(new Date(t), lat, lon), m = moonAltitude(new Date(t), lat, lon) - MH;
    if (ps >= -6 && s < -6 && !a.darkAt) a.darkAt = cross(pt, t, ps + 6, s + 6);
    if (ps < -6 && s >= -6 && !a.lightAt) a.lightAt = cross(pt, t, ps + 6, s + 6);
    if (pm <= 0 && m > 0 && !a.moonRise) a.moonRise = cross(pt, t, pm, m);
    if (pm > 0 && m <= 0 && !a.moonSet) a.moonSet = cross(pt, t, pm, m);
    if (pm + m > 0) up++;
    n++; ps = s; pm = m; pt = t;
  }
  a.sunEnd = ps;
  a.moonUp = n ? up / n : (pm > 0 ? 1 : 0);
  a.moon = moonIllumination(new Date((start + end) / 2));
  a.moonName = moonPhaseName(a.moon.phase);
  const w = wall(start);
  a.sun = sunTimes(new Date(zoned(w.y, w.mo, w.d, 12)), lat, lon);
  a.morning = w.h < 12;
}

// 能不能出发：0 适合，1 注意，2 不建议
export function assess(a) {
  const R = [], r = Math.round, add = (lvl, title, text) => R.push({ lvl, title, text });
  const wc = a.codeWorst, snowy = a.codes.some(c => SNOW.includes(c));
  if ([95, 96, 99].includes(wc)) add(2, '有雷雨', '打雷时别在空旷的路上骑车');
  if (a.codes.some(c => [56, 57, 66, 67].includes(c))) add(2, '有冻雨', '雨落地就结冰，路面非常滑');

  const mm = a.prWin >= 0.1 ? `，约 ${a.prWin.toFixed(1)} 毫米` : '';
  if (snowy) add([75, 86].includes(wc) ? 2 : 1, WX[wc] || '下雪', '路面湿滑，刹车距离会变长');
  else if (a.prWin >= 5 || [65, 82].includes(wc)) add(2, '雨比较大', `骑行时段约 ${a.prWin.toFixed(1)} 毫米`);
  else if (a.ppMax >= 90 || a.prWin >= 1) add(1, '会下雨', `降水概率 ${a.ppMax}%${mm}，穿防水外套`);
  else if (a.ppMax >= 60) add(1, '很可能下雨', `降水概率 ${a.ppMax}%${mm}，穿防水外套`);
  else if (a.ppMax >= 30 || a.prWin >= 0.2) add(1, '可能下雨', `降水概率 ${a.ppMax}%${mm}，带件防水外套`);
  else add(0, '不会下雨', `降水概率 ${a.ppMax}%`);

  const foggy = a.codes.some(c => c === 45 || c === 48);
  if (a.visMin != null && a.visMin < 500) add(2, '大雾', `能见度只有 ${distText(a.visMin)}，司机很难看见你`);
  else if ((a.visMin != null && a.visMin < 2000) || foggy) add(1, '有雾', `${a.visMin != null ? `能见度约 ${distText(a.visMin)}，` : ''}尾灯开闪烁`);
  else if (a.spreadMin <= 1 && a.wsMax < 2) add(1, '可能起雾', '湿度很高又没风，河边和低洼处容易起雾');
  else add(0, '能见度好', a.visMin != null ? `能见度 ${distText(a.visMin)}` : '');

  const wetMm = a.prPast + a.prWin, wet = wetMm >= 0.2 || a.spreadMin <= 1 || snowy;
  if (a.tMin <= -1 && (wetMm >= 0.5 || snowy)) add(2, '路面会结冰', '下过雨雪又在零下，桥面和背阴处有暗冰');
  else if (a.tMin <= 0 && wet) add(1, '可能结冰', '零度上下又潮湿，桥面、井盖、斑马线最滑');
  else if (a.tMin <= 2 && wet) add(1, '小心结霜', '接近冰点，桥面可能有霜');
  else if (a.tMin <= 0) add(1, '零下', '有积水的地方会结冰');
  else add(0, '不会结冰', '');

  const bf = beaufort(a.wsMax), gb = beaufort(a.wgMax);
  if (a.wsMax >= 10.8 || a.wgMax >= 17.2) add(2, '大风', `${bf}级风，阵风${gb}级，侧风会把车吹偏`);
  else if (a.wsMax >= 5.5 || a.wgMax >= 10.8) add(1, '风不小', `${bf}级，阵风${gb}级`);

  if (a.tMin <= -10) add(1, '严寒', `最低 ${r(a.tMin)}°，缩短路线，护好手脚和脸`);
  if (a.tMax >= 30) add(1, '闷热', `夜里还有 ${r(a.tMax)}°，多带水`);

  const lvl = Math.max(...R.map(x => x.lvl));
  const temps = `出发 ${r(a.tStart)}°，到家 ${r(a.tEnd)}°`;
  const why = lvl === 0
    ? [WX[a.codeStart], temps].filter(Boolean).join('，')
    : R.filter(x => x.lvl === lvl).map(x => x.title).join('、') + '。' + temps;
  return { lvl, head: ['适合出发', '能骑，但要注意', '不建议出发'][lvl], why, risks: R };
}

// 按骑行中最冷的温度推荐穿什么
const WEAR = [
  ['短袖骑行服', '骑行短裤', '半指手套', '不用'],
  ['短袖骑行服，带一件皮肤风衣', '骑行短裤', '半指手套', '不用'],
  ['长袖骑行服，或短袖加袖套；带薄风衣', '骑行短裤加护膝', '半指手套', '不用'],
  ['长袖骑行服加防风马甲', '长骑行裤或腿套', '薄的全指手套', '薄头巾'],
  ['保暖内衣 + 抓绒长袖 + 防风外套', '抓绒长裤', '全指保暖手套', '魔术头巾'],
  ['排汗内衣 + 抓绒中层 + 防风保暖外套', '加绒长裤', '厚保暖手套', '头巾、护耳、鞋套'],
  ['排汗内衣 + 抓绒 + 防风防水外套', '加绒长裤', '龙虾手套或厚手套', '头套或面罩、保暖鞋套'],
];
export function clothing(a) {
  const t = a.tMin;
  let i = t >= 24 ? 0 : t >= 18 ? 1 : t >= 13 ? 2 : t >= 8 ? 3 : t >= 3 ? 4 : t >= -2 ? 5 : 6;
  const windy = a.wsMax >= 5.5 || a.tMin - a.appMin >= 5;
  if (windy && i < 6) i++;
  const [top, legs, hands, head] = WEAR[i], notes = [], drop = a.tStart - a.tEnd;
  if (drop >= 3) notes.push(`回程比出发时冷 ${Math.round(drop)}°，按回程的温度穿`);
  if (windy) notes.push('风大，体感更冷，已按冷一档推荐');
  if (a.ppMax >= 30 || a.prWin >= 0.2) notes.push('可能下雨：外层换防水的，装上挡泥板');
  notes.push('反光背心或反光条，夜骑必穿');
  return { t: Math.round(t), feel: Math.round(a.appMin), rows: [['上身', top], ['下身', legs], ['手', hands], ['头和脚', head]], notes };
}

export function windInfo(a) {
  const calm = a.wsMax < 2.5;
  const lo = beaufort(a.wsMean), hi = beaufort(a.wsMax), gust = beaufort(a.wgMax);
  const level = lo === hi ? `${hi}级` : `${lo}–${hi}级`;
  const shift = !calm && angDiff(a.wdStart, a.wdEnd) >= 60 && a.wsStart >= 1.6 && a.wsEnd >= 1.6;
  return {
    calm, wd: a.wdMean,
    head: calm ? '几乎没风' : shift ? `${dirName(a.wdStart)}风转${dirName(a.wdEnd)}风 ${level}` : `${dirName(a.wdMean)}风 ${level}`,
    detail: `平均 ${a.wsMean.toFixed(1)} 米/秒，阵风 ${a.wgMax.toFixed(1)} 米/秒（${gust}级）`,
    tip: calm ? '风很小，往哪个方向骑都一样。' : `没有固定路线时：先往${dirName(a.wdMean)}骑，迎着风出发，回程就是顺风。`,
  };
}

export function skyInfo(a) {
  const s = a.sun;
  const times = (a.morning
    ? [s.dawn && `天亮 ${hm(s.dawn)}`, s.sunrise && `日出 ${hm(s.sunrise)}`]
    : [s.sunset && `日落 ${hm(s.sunset)}`, s.dusk && `天黑 ${hm(s.dusk)}`]).filter(Boolean).join(' · ');
  const dark = a.darkAt ? `${hm(a.darkAt)} 天黑，之后全靠车灯`
    : a.lightAt ? `${hm(a.lightAt)} 天亮`
    : a.sunStart < -6 ? '全程天黑，前后灯一直开着' : '全程天亮，尾灯也建议开着';
  const moonWhen = a.moonUp === 0 ? '骑行时月亮不在天上'
    : a.moonUp === 1 ? '月亮全程挂在天上'
    : [a.moonRise && `${hm(a.moonRise)} 月亮升起`, a.moonSet && `${hm(a.moonSet)} 月亮落下`].filter(Boolean).join('，') || '月亮部分时间在天上';
  const f = a.moon.fraction, upMost = a.moonUp >= 0.5, cloud = a.cloud ?? 0;
  const light = upMost && f >= 0.25 && cloud >= 80 ? '云很厚，看不到月光'
    : upMost && f >= 0.5 && cloud < 60 ? '月光明亮，没路灯的路段也看得清轮廓'
    : upMost && f >= 0.25 ? '有些月光'
    : '几乎没有月光，全靠车灯';
  return { times, dark, moonName: a.moonName, pct: Math.round(f * 100), moonWhen, light };
}

// ---- 路线文件 ----

export function parseTrack(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw new Error('文件读不出来，请确认是 GPX 或 TCX 文件');
  const all = tag => [...doc.getElementsByTagName(tag)];
  const ll = n => [+n.getAttribute('lat'), +n.getAttribute('lon')];
  let pts = all('trkpt').map(ll);
  if (!pts.length) pts = all('rtept').map(ll);
  if (!pts.length) pts = all('Position').map(n => [
    +n.getElementsByTagName('LatitudeDegrees')[0]?.textContent,
    +n.getElementsByTagName('LongitudeDegrees')[0]?.textContent]);
  pts = pts.filter(([la, lo]) => Number.isFinite(la) && Number.isFinite(lo) && Math.abs(la) <= 90 && Math.abs(lo) <= 180 && (la || lo));
  return { pts, name: all('name')[0]?.textContent?.trim() || '' };
}

// 每隔 gap 米留一个点，最多 max 个点
export function thin(pts, gap = 25, max = 800) {
  if (pts.length < 2) return pts.slice();
  let out = [pts[0]], last = pts[0];
  for (let i = 1; i < pts.length; i++) if (hav(last, pts[i]) >= gap) { out.push(pts[i]); last = pts[i]; }
  if (out[out.length - 1] !== pts[pts.length - 1]) out.push(pts[pts.length - 1]);
  if (out.length > max) { const k = Math.ceil(out.length / max); out = out.filter((_, i) => i % k === 0 || i === out.length - 1); }
  return out.map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]);
}
export function pathLength(p) { let s = 0; for (let i = 1; i < p.length; i++) s += hav(p[i - 1], p[i]); return s; }

// 环线该顺时针还是逆时针骑。
// 风不变时，环线上任何一段的顶风累计只取决于起点和终点，所以两个方向的前半程顶风总量一样；
// 真正的区别在“回家前最后一段”是顶风还是顺风，以及风在骑行中途变了没有。
// 所以按骑到每一段的时刻取当时的风，比较两个方向最后三分之一路程的平均顶风。
export function loopWind(pts, w, start, durMin) {
  const segs = [];
  let L = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = hav(pts[i - 1], pts[i]);
    if (d < 0.5) continue;
    segs.push({ d, b: bearing(pts[i - 1], pts[i]) });
    L += d;
  }
  if (L < 500) return null;
  const closed = hav(pts[0], pts[pts.length - 1]) <= Math.max(300, 0.05 * L);
  // 鞋带公式算绕向（北在上，面积为正就是逆时针）
  const [la0, lo0] = pts[0], c0 = Math.cos(la0 * RAD);
  let A = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    A += (p[1] - lo0) * c0 * (q[0] - la0) - (q[1] - lo0) * c0 * (p[0] - la0);
  }
  A *= 0.5 * 111320 * 110540;
  const narrow = Math.abs(A) / (L * L) < 0.003; // 基本是原路往返
  const dur = durMin * MIN, BINS = 24;
  const run = rev => {
    const list = rev ? [...segs].reverse() : segs;
    const prof = new Array(BINS).fill(0), wt = new Array(BINS).fill(0);
    let s = 0, lh = 0, ld = 0;
    for (const g of list) {
      const b = rev ? g.b + 180 : g.b, x = (s + g.d / 2) / L, k = at(w, start + dur * x);
      const head = k.ws * Math.cos((k.wd - b) * RAD); // 正数顶风，负数顺风
      const bi = Math.min(BINS - 1, Math.floor(x * BINS));
      prof[bi] += head * g.d; wt[bi] += g.d;
      if (x >= 2 / 3) { lh += head * g.d; ld += g.d; }
      s += g.d;
    }
    return { prof: prof.map((h, i) => wt[i] ? h / wt[i] : 0), last: ld ? lh / ld : 0 };
  };
  const fwd = run(false), rev = closed ? run(true) : null, ccw = A > 0;
  const labels = closed && !narrow
    ? { fwd: ccw ? '逆时针' : '顺时针', rev: ccw ? '顺时针' : '逆时针' }
    : { fwd: '按记录方向', rev: '反方向' };
  const best = rev && Math.abs(fwd.last - rev.last) >= 0.5 ? (fwd.last < rev.last ? 'fwd' : 'rev') : null;
  return { km: L / 1000, closed, narrow, labels, fwd, rev, best };
}
