// 太阳和月亮：高度角、日落和天黑时间、月相。
// 公式来自 SunCalc，(c) 2011-2015 Vladimir Agafonkin，BSD-2-Clause 许可。
// https://github.com/mourner/suncalc

const PI = Math.PI, sin = Math.sin, cos = Math.cos, tan = Math.tan,
  asin = Math.asin, atan = Math.atan2, acos = Math.acos, rad = PI / 180;
const dayMs = 864e5, J1970 = 2440588, J2000 = 2451545;
const toJulian = d => d.valueOf() / dayMs - 0.5 + J1970;
const fromJulian = j => new Date((j + 0.5 - J1970) * dayMs);
const toDays = d => toJulian(d) - J2000;

const e = rad * 23.4397; // 黄赤交角
const rightAscension = (l, b) => atan(sin(l) * cos(e) - tan(b) * sin(e), cos(l));
const declination = (l, b) => asin(sin(b) * cos(e) + cos(b) * sin(e) * sin(l));
const altitude = (H, phi, dec) => asin(sin(phi) * sin(dec) + cos(phi) * cos(dec) * cos(H));
const siderealTime = (d, lw) => rad * (280.16 + 360.9856235 * d) - lw;
function refraction(h) {
  if (h < 0) h = 0;
  return 0.0002967 / tan(h + 0.00312536 / (h + 0.08901179));
}

const solarMeanAnomaly = d => rad * (357.5291 + 0.98560028 * d);
function eclipticLongitude(M) {
  const C = rad * (1.9148 * sin(M) + 0.02 * sin(2 * M) + 0.0003 * sin(3 * M));
  return M + C + rad * 102.9372 + PI;
}
function sunCoords(d) {
  const L = eclipticLongitude(solarMeanAnomaly(d));
  return { dec: declination(L, 0), ra: rightAscension(L, 0) };
}

// 太阳高度角（度）
export function sunAltitude(date, lat, lng) {
  const lw = rad * -lng, phi = rad * lat, d = toDays(date), c = sunCoords(d);
  return altitude(siderealTime(d, lw) - c.ra, phi, c.dec) / rad;
}

const J0 = 0.0009;
const julianCycle = (d, lw) => Math.round(d - J0 - lw / (2 * PI));
const approxTransit = (Ht, lw, n) => J0 + (Ht + lw) / (2 * PI) + n;
const solarTransitJ = (ds, M, L) => J2000 + ds + 0.0053 * sin(M) - 0.0069 * sin(2 * L);
const hourAngle = (h, phi, d) => acos((sin(h) - sin(phi) * sin(d)) / (cos(phi) * cos(d)));

// 某天的日出、日落、天亮、天黑（民用晨昏蒙影，太阳在地平线下 6°）
// date 取当天中午；极昼极夜时对应字段为 null
export function sunTimes(date, lat, lng) {
  const lw = rad * -lng, phi = rad * lat, d = toDays(date), n = julianCycle(d, lw),
    ds = approxTransit(0, lw, n), M = solarMeanAnomaly(ds), L = eclipticLongitude(M),
    dec = declination(L, 0), Jnoon = solarTransitJ(ds, M, L);
  const out = { noon: fromJulian(Jnoon) };
  for (const [h, rise, set] of [[-0.833, 'sunrise', 'sunset'], [-6, 'dawn', 'dusk']]) {
    const w = hourAngle(h * rad, phi, dec);
    if (Number.isNaN(w)) { out[rise] = out[set] = null; continue; }
    const Jset = solarTransitJ(approxTransit(w, lw, n), M, L);
    out[rise] = fromJulian(Jnoon - (Jset - Jnoon));
    out[set] = fromJulian(Jset);
  }
  return out;
}

function moonCoords(d) {
  const L = rad * (218.316 + 13.176396 * d), M = rad * (134.963 + 13.064993 * d),
    F = rad * (93.272 + 13.229350 * d),
    l = L + rad * 6.289 * sin(M), b = rad * 5.128 * sin(F), dist = 385001 - 20905 * cos(M);
  return { ra: rightAscension(l, b), dec: declination(l, b), dist };
}

// 月亮高度角（度，含大气折射）
export function moonAltitude(date, lat, lng) {
  const lw = rad * -lng, phi = rad * lat, d = toDays(date), c = moonCoords(d);
  const h = altitude(siderealTime(d, lw) - c.ra, phi, c.dec);
  return (h + refraction(h)) / rad;
}

// fraction：被照亮的比例 0–1；phase：0 新月，0.25 上弦，0.5 满月，0.75 下弦
export function moonIllumination(date) {
  const d = toDays(date), s = sunCoords(d), m = moonCoords(d), sdist = 149598000;
  const phi = acos(sin(s.dec) * sin(m.dec) + cos(s.dec) * cos(m.dec) * cos(s.ra - m.ra));
  const inc = atan(sdist * sin(phi), m.dist - sdist * cos(phi));
  const angle = atan(cos(s.dec) * sin(s.ra - m.ra),
    sin(s.dec) * cos(m.dec) - cos(s.dec) * sin(m.dec) * cos(s.ra - m.ra));
  return { fraction: (1 + cos(inc)) / 2, phase: 0.5 + 0.5 * inc * (angle < 0 ? -1 : 1) / PI };
}

export function moonPhaseName(p) {
  if (p < 0.03 || p > 0.97) return '新月';
  if (p < 0.22) return '蛾眉月';
  if (p < 0.28) return '上弦月';
  if (p < 0.47) return '盈凸月';
  if (p < 0.53) return '满月';
  if (p < 0.72) return '亏凸月';
  if (p < 0.78) return '下弦月';
  return '残月';
}
