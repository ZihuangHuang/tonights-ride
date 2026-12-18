// 蓝牙传感器：心率带（Heart Rate）、踏频 / 速度传感器（CSC）、功率计（Cycling Power）。
// 都是蓝牙标准协议，主流心率带、踏频器、功率计都支持。另有模拟传感器，供演示模式使用。

export const HAS_BT = typeof navigator !== 'undefined' && !!navigator.bluetooth?.requestDevice;

// 心率测量值（0x2A37）
export function parseHR(dv) {
  const f = dv.getUint8(0);
  let i = 1;
  const hr = f & 1 ? dv.getUint16(i, true) : dv.getUint8(i);
  i += f & 1 ? 2 : 1;
  if (f & 8) i += 2; // 能量消耗
  const rr = [];
  if (f & 16) for (; i + 1 < dv.byteLength; i += 2) rr.push(dv.getUint16(i, true) / 1024);
  return { hr, contact: f & 4 ? !!(f & 2) : null, rr };
}

// 速度和踏频测量值（0x2A5B）：累计圈数 + 最后一圈的时间（1/1024 秒）
export function parseCSC(dv) {
  const f = dv.getUint8(0), o = {};
  let i = 1;
  if (f & 1) { o.wheelRevs = dv.getUint32(i, true); o.wheelTime = dv.getUint16(i + 4, true); o.wheelRes = 1024; i += 6; }
  if (f & 2) { o.crankRevs = dv.getUint16(i, true); o.crankTime = dv.getUint16(i + 2, true); }
  return o;
}

// 功率测量值（0x2A63）：瞬时功率，可能带车轮（1/2048 秒）和曲柄（1/1024 秒）数据
export function parseCP(dv) {
  const f = dv.getUint16(0, true), o = { power: dv.getInt16(2, true) };
  let i = 4;
  if (f & 0x01) i += 1; // 左右平衡
  if (f & 0x04) i += 2; // 累计扭矩
  if (f & 0x10) { o.wheelRevs = dv.getUint32(i, true); o.wheelTime = dv.getUint16(i + 4, true); o.wheelRes = 2048; i += 6; }
  if (f & 0x20) { o.crankRevs = dv.getUint16(i, true); o.crankTime = dv.getUint16(i + 2, true); }
  return o;
}

// 从“累计圈数 + 事件时间”算每分钟转速，处理计数器溢出和停转
export class RevRate {
  constructor(bits, maxRpm) { this.bits = bits; this.max = maxRpm; this.reset(); }
  reset() { this.prev = null; this.rpm = 0; this.lastEvt = 0; this.dc = 0; }
  push(count, time, res, now) {
    const p = this.prev;
    this.prev = { count, time };
    this.dc = 0;
    if (!p) { this.lastEvt = now; return this.rpm; }
    const dc = this.bits === 16 ? (count - p.count) & 0xffff : (count - p.count) >>> 0;
    const dt = (time - p.time) & 0xffff;
    if (dc === 0 || dt === 0) {
      if (now - this.lastEvt > 3000) this.rpm = 0; // 3 秒没转就是停了
      return this.rpm;
    }
    this.dc = dc;
    const idle = now - this.lastEvt;
    this.lastEvt = now;
    if (this.rpm === 0 && idle > 4000) return 0; // 停了一阵后的第一圈，时间差不可靠
    const r = dc * 60 * res / dt;
    if (r <= this.max) this.rpm = this.rpm ? this.rpm * 0.3 + r * 0.7 : r;
    return this.rpm;
  }
}

const SERVICES = { hr: ['heart_rate'], cad: ['cycling_speed_and_cadence', 'cycling_power'] };
const OPTIONAL = ['battery_service', 'heart_rate', 'cycling_speed_and_cadence', 'cycling_power'];
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 状态：off 未连接，connecting 连接中，on 已连接，lost 断开后正在重连
export class BtSensor {
  constructor(kind, onData, onState) {
    Object.assign(this, { kind, onData, onState, state: 'off', prev: 'off', name: '', battery: null, proto: null });
    this.onVal = e => this.onData(this, e.target.value);
    this.onDrop = () => this.dropped();
  }
  set(state) { this.prev = this.state; this.state = state; this.onState(this); }
  async connect(showAll = false) {
    const opts = showAll
      ? { acceptAllDevices: true, optionalServices: OPTIONAL }
      : { filters: SERVICES[this.kind].map(s => ({ services: [s] })), optionalServices: OPTIONAL };
    const dev = await navigator.bluetooth.requestDevice(opts);
    if (this.dev) this.disconnect();
    this.manual = false;
    this.dev = dev;
    this.name = dev.name || '';
    dev.addEventListener('gattserverdisconnected', this.onDrop);
    try { await this.open(); }
    catch (e) { this.disconnect(); throw e; }
  }
  async open() {
    this.set('connecting');
    const server = await this.dev.gatt.connect();
    let ch, proto;
    if (this.kind === 'hr') {
      ch = await (await server.getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement');
      proto = 'hr';
    } else {
      // 功率计大多同时带踏频，先试功率；没有功率服务再用踏频 / 速度
      try {
        ch = await (await server.getPrimaryService('cycling_power')).getCharacteristic('cycling_power_measurement');
        proto = 'cp';
      } catch {
        ch = await (await server.getPrimaryService('cycling_speed_and_cadence')).getCharacteristic('csc_measurement');
        proto = 'csc';
      }
    }
    if (this.ch) this.ch.removeEventListener('characteristicvaluechanged', this.onVal);
    this.ch = ch;
    this.proto = proto;
    ch.addEventListener('characteristicvaluechanged', this.onVal);
    await ch.startNotifications();
    try {
      const b = await (await server.getPrimaryService('battery_service')).getCharacteristic('battery_level');
      this.battery = (await b.readValue()).getUint8(0);
    } catch { this.battery = null; }
    this.set('on');
  }
  // 骑行中信号断了：1、2、4……最多 15 秒重试一次，直到连上或手动断开
  async dropped() {
    if (this.manual || !this.dev) return;
    this.set('lost');
    for (let wait = 1000; !this.manual && this.dev && !this.dev.gatt.connected; wait = Math.min(wait * 2, 15000)) {
      await sleep(wait);
      if (this.manual || !this.dev) return;
      try { await this.open(); return; } catch { if (this.state !== 'lost') this.set('lost'); }
    }
  }
  disconnect() {
    this.manual = true;
    const dev = this.dev, ch = this.ch;
    this.dev = this.ch = null;
    if (dev) dev.removeEventListener('gattserverdisconnected', this.onDrop);
    if (ch) ch.removeEventListener('characteristicvaluechanged', this.onVal);
    try { if (dev?.gatt?.connected) dev.gatt.disconnect(); } catch { /* 已经断了 */ }
    if (this.state !== 'off') this.set('off');
  }
}

// 模拟传感器：每秒发一个和真设备格式一样的数据包，走同一套解析代码
export class SimSensor {
  constructor(kind, onData, onState) {
    Object.assign(this, { kind, onData, onState, state: 'off', prev: 'off', battery: 86 });
    this.name = kind === 'hr' ? '模拟心率带' : '模拟踏频器';
    this.proto = kind === 'hr' ? 'hr' : 'csc';
  }
  set(state) { this.prev = this.state; this.state = state; this.onState(this); }
  async connect() {
    this.set('connecting');
    await sleep(500);
    const t0 = Date.now();
    let hr = 112, cF = 0, cLast = 0, wF = 0, wLast = 0, tPrev = 0;
    this.timer = setInterval(() => {
      const s = (Date.now() - t0) / 1000;
      if (this.kind === 'hr') {
        const target = 132 + 20 * Math.sin(s / 80) + (s % 240 > 200 ? 22 : 0);
        hr += (target - hr) * 0.15 + (Math.random() - 0.5) * 3;
        const b = Math.round(hr), dv = new DataView(new ArrayBuffer(4));
        dv.setUint8(0, 0x16); // 有贴合检测、已贴合、带 RR 间期
        dv.setUint8(1, b);
        dv.setUint16(2, Math.round(60 / b * 1024), true);
        this.onData(this, dv);
        return;
      }
      const coast = s % 60 > 54; // 每分钟滑行几秒
      const cad = coast ? 0 : 86 + 7 * Math.sin(s / 25) + (Math.random() - 0.5) * 4;
      const kmh = coast ? 22 : 27 + 3 * Math.sin(s / 40);
      const cr = cad / 60, wr = kmh / 3.6 / 2.105;
      const nc = cF + cr * (s - tPrev), nw = wF + wr * (s - tPrev);
      if (Math.floor(nc) > Math.floor(cF)) cLast = tPrev + (Math.floor(nc) - cF) / cr;
      if (Math.floor(nw) > Math.floor(wF)) wLast = tPrev + (Math.floor(nw) - wF) / wr;
      cF = nc; wF = nw; tPrev = s;
      const dv = new DataView(new ArrayBuffer(11));
      dv.setUint8(0, 3);
      dv.setUint32(1, Math.floor(wF) >>> 0, true);
      dv.setUint16(5, Math.round(wLast * 1024) & 0xffff, true);
      dv.setUint16(7, Math.floor(cF) & 0xffff, true);
      dv.setUint16(9, Math.round(cLast * 1024) & 0xffff, true);
      this.onData(this, dv);
    }, 1000);
    this.set('on');
  }
  disconnect() {
    clearInterval(this.timer);
    if (this.state !== 'off') this.set('off');
  }
}

// 模拟 GPS：从 center 出发，以 26 公里/时绕一个半径 1.5 公里的圆
export function simGPS(center, onPos) {
  const R = 1500, v = 7.2, t0 = Date.now(), c = Math.cos(center[0] * Math.PI / 180);
  const id = setInterval(() => {
    const a = v * (Date.now() - t0) / 1000 / R;
    onPos({ coords: {
      latitude: center[0] + R * (Math.cos(a) - 1) / 110540,
      longitude: center[1] + R * Math.sin(a) / (111320 * c),
      accuracy: 6, speed: v,
    }, timestamp: Date.now() });
  }, 1000);
  return () => clearInterval(id);
}
