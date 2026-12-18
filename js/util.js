// 通用的小工具：时间格式、方向、风力等级、转义。

export const RAD = Math.PI / 180;
export const pad = n => String(n).padStart(2, '0');
export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
export const round = x => Math.round(x);

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

// 时间一律按骑行地点的时区算和显示（比如人在多伦多帮家里看上海的天气）；没设时区就用手机的
let ZONE;
const fmts = new Map(), WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
export function setZone(z) {
  try { if (z) new Intl.DateTimeFormat('en-US', { timeZone: z }); ZONE = z || undefined; }
  catch { ZONE = undefined; }
}
// 某一时刻在当地是几年几月几日几点几分、星期几
export function wall(t) {
  let f = fmts.get(ZONE);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', { timeZone: ZONE, hourCycle: 'h23', weekday: 'short',
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' });
    fmts.set(ZONE, f);
  }
  const o = {};
  for (const p of f.formatToParts(new Date(t))) o[p.type] = p.value;
  return { y: +o.year, mo: +o.month, d: +o.day, h: +o.hour % 24, mi: +o.minute, wd: WD[o.weekday] };
}
// 当地某年某月某日几点几分对应的时刻；日、时超出范围会自动进位（d + 1 就是第二天）
export function zoned(y, mo, d, h = 0, mi = 0) {
  const want = Date.UTC(y, mo - 1, d, h, mi);
  let t = want;
  for (let i = 0; i < 2; i++) { const w = wall(t); t += want - Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi); }
  return t;
}

// 19:30
export const hm = t => { const w = wall(t); return pad(w.h) + ':' + pad(w.mi); };
// 12月18日 周五
export const md = t => { const w = wall(t); return `${w.mo}月${w.d}日 ${WEEK[w.wd]}`; };
// 2026-12-18
export const localDate = (t = Date.now()) => { const w = wall(t); return `${w.y}-${pad(w.mo)}-${pad(w.d)}`; };
// 今天 / 明天 / 12月20日
const dayNum = t => { const w = wall(t); return Date.UTC(w.y, w.mo - 1, w.d) / 864e5; };
export function dayWord(t) {
  const diff = dayNum(t) - dayNum(Date.now()), w = wall(t);
  return diff === 0 ? '今天' : diff === 1 ? '明天' : diff === -1 ? '昨天' : `${w.mo}月${w.d}日`;
}
// 1小时15分 / 45分钟
export function fmtDur(min) {
  min = Math.round(min);
  const h = Math.floor(min / 60), m = min % 60;
  return h ? (m ? `${h}小时${m}分` : `${h}小时`) : `${m}分钟`;
}
// 1:05:32
export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
}

export const DIRS = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
export const dirName = deg => DIRS[Math.round((((deg % 360) + 360) % 360) / 45) % 8];
// 两个方向的夹角，0–180
export const angDiff = (a, b) => { const d = Math.abs((((a - b) % 360) + 360) % 360); return d > 180 ? 360 - d : d; };

// 米/秒 → 风力等级（蒲福风级）
const BF = [0.3, 1.6, 3.4, 5.5, 8.0, 10.8, 13.9, 17.2, 20.8, 24.5, 28.5, 32.7];
export const beaufort = ms => BF.filter(x => ms >= x).length;

// 能见度
export const distText = m => m >= 10000 ? '10 公里以上' : m >= 1000 ? `${(m / 1000).toFixed(1)} 公里` : `${Math.round(m / 50) * 50} 米`;

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// 两点间距离（米），点为 [纬度, 经度]
export function hav(a, b) {
  const p1 = a[0] * RAD, p2 = b[0] * RAD, dp = p2 - p1, dl = (b[1] - a[1]) * RAD;
  const h = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
}
// 从 a 到 b 的方位角，正北 0°，顺时针
export function bearing(a, b) {
  const p1 = a[0] * RAD, p2 = b[0] * RAD, dl = (b[1] - a[1]) * RAD;
  const y = Math.sin(dl) * Math.cos(p2), x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}
