/* 도로 3D 뷰 — 폰 카메라 1대로 차·사람·차선을 인식해서 내 차 중심 3D 화면으로 다시 그림.
   좌표: 카메라 기준 X 오른쪽(+), Z 전방(+), m.  three.js 좌표로는 (X, 높이, -Z). */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

const $ = s => document.querySelector(s);
const DEG = Math.PI / 180;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

/* ---------- 설정 ---------- */
const DEF = { camH: 1.2, pitch: 2, autoPitch: true, fov: 72, hood: 1.6, laneW: 3.5, score: 0.45, cls: 'road', gyro: true, view: 0, pip: true };
const S = Object.assign({}, DEF);
try { const j = JSON.parse(localStorage.getItem('roadView.v1') || '{}'); for (const k in DEF) if (k in j && typeof j[k] === typeof DEF[k]) S[k] = j[k]; } catch (e) {}
const save = () => { try { localStorage.setItem('roadView.v1', JSON.stringify(S)); } catch (e) {} };

const SLIDERS = [
  ['camH', 'sCamH', 'oCamH', v => v.toFixed(2) + ' m'], ['pitch', 'sPitch', 'oPitch', v => v.toFixed(1) + '°'],
  ['fov', 'sFov', 'oFov', v => v.toFixed(0) + '°'], ['hood', 'sHood', 'oHood', v => v.toFixed(1) + ' m'],
  ['laneW', 'sLaneW', 'oLaneW', v => v.toFixed(2) + ' m'], ['score', 'sScore', 'oScore', v => v.toFixed(2)]
];
function syncUI(){
  for (const [k, id, oid, fmt] of SLIDERS){ $('#' + id).value = S[k]; $('#' + oid).textContent = fmt(S[k]); }
  $('#cAuto').checked = S.autoPitch; $('#cGyro').checked = S.gyro; $('#sCls').value = S.cls;
  $('#btnPip').classList.toggle('on', S.pip); $('#pip').hidden = !S.pip;
  $('#btnView').textContent = '시점: ' + VIEWS[S.view].name;
}
for (const [k, id, oid, fmt] of SLIDERS){
  $('#' + id).addEventListener('input', e => { S[k] = parseFloat(e.target.value); $('#' + oid).textContent = fmt(S[k]); save(); });
}
$('#cAuto').addEventListener('change', e => { S.autoPitch = e.target.checked; save(); });
$('#cGyro').addEventListener('change', e => { S.gyro = e.target.checked; save(); if (S.gyro) startGyro(); });
$('#sCls').addEventListener('change', e => { S.cls = e.target.value; save(); });
$('#btnReset').addEventListener('click', () => { Object.assign(S, DEF); save(); syncUI(); });
$('#btnSet').addEventListener('click', () => { $('#sheet').hidden = !$('#sheet').hidden; });
$('#btnClose').addEventListener('click', () => { $('#sheet').hidden = true; });
$('#btnPip').addEventListener('click', () => { S.pip = !S.pip; save(); syncUI(); });
$('#pip').addEventListener('click', () => $('#pip').classList.toggle('big'));

function showMsg(t){ const m = $('#msg'); m.textContent = t || ''; m.hidden = !t; if (t) { clearTimeout(showMsg.t); showMsg.t = setTimeout(() => { m.hidden = true; }, 9000); } }
function status(id, text, cls){ $('#t' + id).textContent = text; $('#d' + id).className = 'dot' + (cls ? ' ' + cls : ''); }

/* ---------- 카메라 기하 (핀홀 + 숙임각 + 평평한 지면) ---------- */
function mkCam(W, H, fov, pitch, h){
  const f = (Math.max(W, H) / 2) / Math.tan(fov * DEG / 2);
  return { W, H, f, cx: W / 2, cy: H / 2, th: pitch * DEG, h };
}
const camModel = (W, H) => mkCam(W, H, S.fov, S.pitch, S.camH);
function unprojectGround(c, u, v){
  const dx = (u - c.cx) / c.f, dy = (v - c.cy) / c.f;
  const Yw = dy * Math.cos(c.th) + Math.sin(c.th);
  const Zw = -dy * Math.sin(c.th) + Math.cos(c.th);
  if (Yw <= 1e-4) return null;
  const t = c.h / Yw;
  return { X: t * dx, Z: t * Zw };
}
// 월드 (X, 카메라 기준 아래쪽 Yw, 전방 Zw) → 픽셀
function project(c, X, Yw, Zw){
  const dy = Yw * Math.cos(c.th) - Zw * Math.sin(c.th);
  const dz = Yw * Math.sin(c.th) + Zw * Math.cos(c.th);
  if (dz <= 0.05) return null;
  return { u: c.cx + c.f * X / dz, v: c.cy + c.f * dy / dz };
}
const horizonV = c => c.cy - c.f * Math.tan(c.th);
function lateralAt(c, u, v, Z){
  const dx = (u - c.cx) / c.f, dy = (v - c.cy) / c.f;
  const Zw = -dy * Math.sin(c.th) + Math.cos(c.th);
  return Z * dx / Math.max(Zw, 0.05);
}

const KNOWN_H = { person: 1.7, bicycle: 1.1, car: 1.5, motorcycle: 1.3, bus: 3.2, truck: 3.0, train: 3.8, dog: 0.6, cat: 0.3, horse: 1.6,
  sheep: 0.9, cow: 1.4, bear: 1.2, 'fire hydrant': 0.8, bench: 0.8, chair: 0.9, 'potted plant': 0.6, suitcase: 0.6, backpack: 0.5,
  bottle: 0.25, cup: 0.1, 'traffic light': 0.9, 'stop sign': 0.75, umbrella: 1.0, 'sports ball': 0.22, couch: 0.85, 'dining table': 0.75,
  tv: 0.6, laptop: 0.25, refrigerator: 1.8, skateboard: 0.12, bird: 0.25, 'parking meter': 1.3 };
const ROAD = new Set(['person', 'bicycle', 'car', 'motorcycle', 'bus', 'truck', 'train', 'dog', 'cat', 'horse', 'sheep', 'cow', 'bear',
  'fire hydrant', 'stop sign', 'bench', 'parking meter', 'traffic light', 'skateboard', 'suitcase', 'bird']);
const ELEVATED = new Set(['traffic light', 'stop sign']);   // 땅에 닿아 있지 않음 → 크기로만 거리 추정
const KO = { person: '사람', bicycle: '자전거', car: '승용차', motorcycle: '오토바이', bus: '버스', truck: '트럭', train: '열차', dog: '개', cat: '고양이',
  'traffic light': '신호등', 'stop sign': '정지표지', 'fire hydrant': '소화전' };
const ko = c => KO[c] || c;

function toObstacle(c, d){
  const [x, y, w, h] = d.bbox;
  const vb = y + h, cut = vb > c.H * 0.985;
  let Zg = null, Zs = null;
  if (!ELEVATED.has(d.class)){ const g = unprojectGround(c, x + w / 2, Math.min(vb, c.H)); if (g && g.Z > 0.2) Zg = g.Z; }
  if (KNOWN_H[d.class] && h > 4){
    const a = Math.atan((y + h / 2 - c.cy) / c.f);
    Zs = (c.f * KNOWN_H[d.class] / h) * Math.cos(a + c.th) / Math.cos(a);
  }
  let Z;
  if (cut || Zg == null) Z = Zs != null ? Zs : Zg;
  else Z = Zs == null ? Zg : 0.6 * Zg + 0.4 * Zs;
  if (Z == null || !isFinite(Z)) return null;
  Z = clamp(Z, 0.5, 120);
  const Xl = lateralAt(c, x, vb, Z), Xr = lateralAt(c, x + w, vb, Z);
  return { cls: d.class, score: d.score, bbox: d.bbox, Z, X: (Xl + Xr) / 2, hw: Math.abs(Xr - Xl) / 2, cut: cut || x < 2 || x + w > c.W - 2 };
}

/* ---------- 추적 ---------- */
let tracks = [], nextId = 1;
function iou(a, b){
  const x1 = Math.max(a[0], b[0]), y1 = Math.max(a[1], b[1]), x2 = Math.min(a[0] + a[2], b[0] + b[2]), y2 = Math.min(a[1] + a[3], b[1] + b[3]);
  const i = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  return i / (a[2] * a[3] + b[2] * b[3] - i + 1e-6);
}
function updateTracks(obs, t){
  const used = new Set(), out = [];
  for (const o of obs){
    let best = null, bi = 0.2;
    for (const tr of tracks){ if (used.has(tr) || tr.cls !== o.cls) continue; const v = iou(tr.bbox, o.bbox); if (v > bi){ bi = v; best = tr; } }
    if (best){
      used.add(best);
      const dt = t - best.t, Zf = best.Z + 0.45 * (o.Z - best.Z), Xf = best.X + 0.5 * (o.X - best.X);
      if (dt > 0.01 && dt < 1.0){ best.v += 0.3 * ((best.Z - Zf) / dt - best.v); best.vx += 0.3 * ((Xf - best.X) / dt - best.vx); }
      Object.assign(best, o, { Z: Zf, X: Xf, hw: best.hw + 0.4 * (o.hw - best.hw), t, seen: best.seen + 1, stale: false });
      out.push(best);
    } else out.push(Object.assign({ id: nextId++, v: 0, vx: 0, t, seen: 1, stale: false }, o));
  }
  for (const tr of tracks) if (!used.has(tr) && t - tr.t < 0.7){ tr.stale = true; out.push(tr); }
  tracks = out;
  for (const tr of tracks) tr.ttc = (tr.v > 0.3 && tr.seen > 2) ? tr.Z / tr.v : Infinity;
}

/* ---------- 차선 인식: 지면을 위에서 본 격자(BEV)로 펴서 밝은 줄 찾기 ---------- */
const LN = { W: 320, cv: document.createElement('canvas'), key: '', lut: null, NX: 141, NZ: 113, X0: -7, DX: 0.1, Z0: 3, DZ: 0.25,
  L: null, R: null, width: null, last: null };
LN.ctx = LN.cv.getContext('2d', { willReadFrequently: true });
function buildLUT(c){
  const { NX, NZ, X0, DX, Z0, DZ } = LN, lut = new Int32Array(NX * NZ).fill(-1);
  for (let iz = 0; iz < NZ; iz++) for (let ix = 0; ix < NX; ix++){
    const p = project(c, X0 + ix * DX, c.h, Z0 + iz * DZ);
    if (p && p.u >= 0 && p.u < c.W - 0.5 && p.v >= 0 && p.v < c.H - 0.5) lut[iz * NX + ix] = (Math.round(p.v) * c.W + Math.round(p.u)) * 4;
  }
  LN.lut = lut;
}
function fitPoly(pts, quad){
  // 가중 최소제곱 X = a + bZ (+ cZ²)
  const n = quad ? 3 : 2, A = Array.from({ length: n }, () => new Float64Array(n + 1));
  for (const [X, Z, w] of pts){ const r = [1, Z, Z * Z]; for (let i = 0; i < n; i++){ for (let j = 0; j < n; j++) A[i][j] += w * r[i] * r[j]; A[i][n] += w * r[i] * X; } }
  for (let i = 0; i < n; i++){
    let p = i; for (let k = i + 1; k < n; k++) if (Math.abs(A[k][i]) > Math.abs(A[p][i])) p = k;
    [A[i], A[p]] = [A[p], A[i]];
    if (Math.abs(A[i][i]) < 1e-9) return null;
    for (let k = 0; k < n; k++) if (k !== i){ const f = A[k][i] / A[i][i]; for (let j = i; j <= n; j++) A[k][j] -= f * A[i][j]; }
  }
  const s = A.map((r, i) => r[n] / r[i]);
  return { a: s[0], b: s[1], c: quad ? s[2] : 0 };
}
const polyX = (p, Z) => p.a + p.b * Z + p.c * Z * Z;
function laneDetect(srcEl, sw, sh){
  const W = LN.W, H = Math.max(2, Math.round(W * sh / sw));
  if (LN.cv.width !== W || LN.cv.height !== H){ LN.cv.width = W; LN.cv.height = H; }
  LN.ctx.drawImage(srcEl, 0, 0, W, H);
  const img = LN.ctx.getImageData(0, 0, W, H).data;
  const c = camModel(W, H), key = [W, H, S.camH.toFixed(2), S.pitch.toFixed(2), S.fov].join();
  if (key !== LN.key){ LN.key = key; buildLUT(c); }
  const { NX, NZ, X0, DX, Z0, DZ, lut } = LN;
  const I = new Float32Array(NX), ps = new Float64Array(NX + 1), okp = new Int32Array(NX + 1);
  const hits = [];       // [ix, iz, yellow]
  const visRows = new Uint8Array(NZ);
  const K1 = 6, K2 = 2;  // 옆 비교 구간 0.2~0.6 m
  for (let iz = 0; iz < NZ; iz++){
    let nvis = 0;
    for (let ix = 0; ix < NX; ix++){
      const o = lut[iz * NX + ix];
      if (o < 0){ I[ix] = -1; continue; }
      I[ix] = 0.299 * img[o] + 0.587 * img[o + 1] + 0.114 * img[o + 2]; nvis++;
    }
    if (nvis < NX * 0.3) continue;
    visRows[iz] = 1;
    ps[0] = 0; okp[0] = 0;
    for (let ix = 0; ix < NX; ix++){ ps[ix + 1] = ps[ix] + (I[ix] >= 0 ? I[ix] : 0); okp[ix + 1] = okp[ix] + (I[ix] >= 0 ? 1 : 0); }
    for (let ix = K1; ix < NX - K1; ix++){
      if (I[ix] < 0) continue;
      const nl = okp[ix - K2 + 1] - okp[ix - K1], nr = okp[ix + K1 + 1] - okp[ix + K2];
      if (nl < 3 || nr < 3) continue;
      const ml = (ps[ix - K2 + 1] - ps[ix - K1]) / nl, mr = (ps[ix + K1 + 1] - ps[ix + K2]) / nr;
      const side = Math.max(ml, mr), r = I[ix] - side;
      if (r > Math.max(16, 0.22 * side) && I[ix] >= I[ix - 1] && I[ix] >= I[ix + 1]){
        const o = lut[iz * NX + ix], yel = (img[o] + img[o + 1]) / 2 - img[o + 2];
        hits.push([ix, iz, yel > 28 && img[o] > 100 ? 1 : 0]);
      }
    }
  }
  // 가까운 구간(시작부터 14 m) 열 히스토그램
  const hist = new Float32Array(NX), nearZ = Z0 + 14;
  for (const [ix, iz] of hits) if (Z0 + iz * DZ < nearZ) hist[ix] += 1;
  const sm = new Float32Array(NX);
  for (let i = 2; i < NX - 2; i++) sm[i] = (hist[i - 2] + 2 * hist[i - 1] + 3 * hist[i] + 2 * hist[i + 1] + hist[i + 2]) / 9;
  const grid = new Map(); for (const h of hits){ const k = h[1]; if (!grid.has(k)) grid.set(k, []); grid.get(k).push(h); }
  const lw = LN.width || S.laneW;
  function peak(x0, x1){
    let best = -1, bv = 0.8;
    for (let i = Math.max(2, Math.round((x0 - X0) / DX)); i <= Math.min(NX - 3, Math.round((x1 - X0) / DX)); i++) if (sm[i] > bv){ bv = sm[i]; best = i; }
    return best < 0 ? null : X0 + best * DX;
  }
  function track(prev, side){
    const zRef = Z0 + 5;
    let xs;
    if (prev && prev.conf > 0.35){ const px = polyX(prev, zRef); xs = peak(px - 0.6, px + 0.6); }
    else xs = side < 0 ? peak(-lw * 0.95, -0.35) : peak(0.35, lw * 0.95);
    if (xs == null) return null;
    const pts = [], BAND = 6; let xc = xs, slope = prev && prev.conf > 0.35 ? prev.b + 2 * prev.c * zRef : 0;
    let bandsHit = 0, bandsVis = 0, yel = 0, lastZ = null, zmin = Infinity, zmax = -Infinity;
    for (let b0 = 0; b0 < NZ; b0 += BAND){
      let vis = false; for (let iz = b0; iz < Math.min(NZ, b0 + BAND); iz++) if (visRows[iz]) vis = true;
      if (!vis) continue;
      bandsVis++;
      const zc = Z0 + (b0 + BAND / 2) * DZ, win = 0.45 + 0.01 * zc;
      if (lastZ != null) xc += slope * (zc - lastZ);
      lastZ = zc;
      let sx = 0, n = 0, ny = 0;
      for (let iz = b0; iz < Math.min(NZ, b0 + BAND); iz++){
        const row = grid.get(iz); if (!row) continue;
        for (const [ix, , y] of row){ const X = X0 + ix * DX; if (Math.abs(X - xc) <= win){ pts.push([X, Z0 + iz * DZ, 1]); sx += X; n++; ny += y; } }
      }
      if (n >= 2){
        const nx = sx / n;
        if (bandsHit > 0) slope = lerp(slope, slope + (nx - xc) / Math.max(zc - Z0, 2), 0.5);
        xc = nx; bandsHit++; yel += ny / n; zmin = Math.min(zmin, zc); zmax = Math.max(zmax, zc);
      }
    }
    if (bandsHit < 3 || zmax - zmin < 4) return null;
    const fit = fitPoly(pts, zmax - zmin > 10);
    if (!fit) return null;
    fit.c = clamp(fit.c, -0.02, 0.02);
    return Object.assign(fit, { n: pts.length, zmin, zmax, fill: bandsHit / Math.max(bandsVis, 1), yellow: yel / bandsHit > 0.45 });
  }
  let l = track(LN.L, -1), r = track(LN.R, 1);
  if (l && r){
    const zr = Z0 + 5, w = polyX(r, zr) - polyX(l, zr);
    if (w < 2.3 || w > 4.9){ if (l.n >= r.n) r = null; else l = null; }
  }
  for (const [k, m] of [['L', l], ['R', r]]){
    const st = LN[k];
    if (m){
      const dashed = m.fill < 0.62;
      if (!st || st.conf < 0.2) LN[k] = { a: m.a, b: m.b, c: m.c, conf: 0.5, dashed, yellow: m.yellow, zmax: m.zmax };
      else { st.a = lerp(st.a, m.a, 0.4); st.b = lerp(st.b, m.b, 0.35); st.c = lerp(st.c, m.c, 0.3); st.conf = Math.min(1, st.conf + 0.2);
        st.dashedV = lerp(st.dashedV ?? (dashed ? 1 : 0), dashed ? 1 : 0, 0.2); st.dashed = st.dashedV > 0.5;
        st.yellowV = lerp(st.yellowV ?? (m.yellow ? 1 : 0), m.yellow ? 1 : 0, 0.2); st.yellow = st.yellowV > 0.5; st.zmax = lerp(st.zmax, m.zmax, 0.3); }
    } else if (st){ st.conf *= 0.85; if (st.conf < 0.12) LN[k] = null; }
  }
  // 양쪽이 다 보이면 차로 폭과 숙임각 보정
  if (l && r && LN.L && LN.R){
        const w0 = polyX(r, Z0 + 5) - polyX(l, Z0 + 5);
    LN.width = LN.width ? lerp(LN.width, w0, 0.05) : w0;
    // 커브에서는 2차식 오차가 숙임각으로 새어 들어가므로 거의 직선일 때만 보정
    if (S.autoPitch && Math.min(l.zmax, r.zmax) - Math.max(l.zmin, r.zmin) > 8 && Math.abs(l.c + r.c) / 2 < 0.0007){
      const z1 = Math.max(l.zmin, r.zmin), z2 = Math.min(l.zmax, r.zmax);
      const wd = Z => polyX(r, Z) - polyX(l, Z);
      const slope = (wd(z2) - wd(z1)) / (z2 - z1);   // 폭이 멀수록 넓어지면 + → 실제로 더 숙여져 있음
      const dDeg = slope * S.camH / Math.max(w0, 2) / DEG;
      S.pitch = clamp(S.pitch + clamp(0.15 * dDeg, -0.15, 0.15), -10, 20);
      pitchDirty = true;
    }
  }
  LN.last = { l, r, hits: hits.length };
}
let pitchDirty = false;
// 현재 차선 다항식 (카메라 기준). 없으면 null
function laneFns(){
  const L = LN.L && LN.L.conf > 0.3 ? LN.L : null, R = LN.R && LN.R.conf > 0.3 ? LN.R : null;
  const lw = LN.width || S.laneW;
  return { L, R, lw };
}

/* ---------- 자이로 + GPS ---------- */
const MOT = { yaw: 0, ok: false, speed: null, gpsOn: false, last: null, watch: null, odo: 0 };
function startGyro(){
  if (startGyro.done) return; startGyro.done = true;
  const on = () => window.addEventListener('devicemotion', e => {
    const g = e.accelerationIncludingGravity, r = e.rotationRate;
    if (!g || !r || g.x == null || r.alpha == null) return;
    const n = Math.hypot(g.x, g.y, g.z); if (n < 5) return;
    // 위쪽 방향(중력 반대) 축으로의 회전 속도 [deg/s], +면 위에서 볼 때 반시계 = 왼쪽으로 돎
    const w = (r.alpha * g.z + r.beta * g.x + r.gamma * g.y) / n;
    MOT.yaw += 0.15 * (w - MOT.yaw); MOT.ok = true;
  });
  if (typeof DeviceMotionEvent !== 'undefined' && typeof DeviceMotionEvent.requestPermission === 'function')
    DeviceMotionEvent.requestPermission().then(s => { if (s === 'granted') on(); }).catch(() => {});
  else on();
}
$('#btnGps').addEventListener('click', () => {
  if (MOT.gpsOn){ navigator.geolocation.clearWatch(MOT.watch); MOT.gpsOn = false; MOT.speed = null; $('#btnGps').textContent = 'GPS 속도 켜기'; return; }
  if (!navigator.geolocation){ showMsg('이 브라우저는 위치(GPS)를 지원하지 않습니다.'); return; }
  MOT.watch = navigator.geolocation.watchPosition(p => {
    const t = p.timestamp / 1000, { latitude: la, longitude: lo, speed } = p.coords;
    let v = speed;
    if ((v == null || isNaN(v)) && MOT.last){
      const dt = t - MOT.last.t, R = 6371000, dla = (la - MOT.last.la) * DEG, dlo = (lo - MOT.last.lo) * DEG * Math.cos(la * DEG);
      if (dt > 0.3) v = R * Math.hypot(dla, dlo) / dt;
    }
    MOT.last = { t, la, lo };
    if (v != null && isFinite(v)) MOT.speed = MOT.speed == null ? v : lerp(MOT.speed, v, 0.5);
  }, e => { showMsg(e.code === 1 ? '위치 권한이 막혔습니다. 주소창 왼쪽 아이콘 → 권한 → 위치 → 허용 후 다시 누르세요.' : '위치를 받지 못했습니다: ' + e.message); MOT.gpsOn = false; $('#btnGps').textContent = 'GPS 속도 켜기'; },
  { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
  MOT.gpsOn = true; $('#btnGps').textContent = 'GPS 끄기';
});

/* ---------- 데모: 가상 도로를 '진짜' 카메라 값으로 그린 영상 (차선 인식은 실제로 돌림) ---------- */
const DEMO = { cv: document.createElement('canvas'), t: 0, v: 13, cam: { fov: 72, pitch: 3.0, h: 1.25 }, objs: [], patches: [] };
DEMO.cv.width = 1280; DEMO.cv.height = 720; DEMO.ctx = DEMO.cv.getContext('2d');
function demoReset(){
  DEMO.t = 0; DEMO.s = 0;
  DEMO.objs = [
    { cls: 'car', d: 0, Z: 18, w: 1.85, h: 1.45, l: 4.6, rel: 0, color: '#8a9bb0', lead: true },
    { cls: 'car', d: -3.5, Z: 42, w: 1.85, h: 1.5, l: 4.6, rel: -4, color: '#b0a48a' },
    { cls: 'truck', d: 3.5, Z: 30, w: 2.5, h: 3.0, l: 8, rel: 0, color: '#c8c8c8', sway: true },
    { cls: 'car', d: -7.0, Z: 60, w: 1.85, h: 1.5, l: 4.6, rel: -25, color: '#9a8fbf' },
    { cls: 'person', d: 6.8, Z: 34, w: 0.5, h: 1.7, l: 0.4, rel: -13, color: '#d8b48c' },
    { cls: 'bicycle', d: 5.9, Z: 52, w: 0.6, h: 1.6, l: 1.7, rel: -9, color: '#7fb38a' }
  ];
  DEMO.patches = Array.from({ length: 26 }, () => ({ d: (Math.random() - 0.5) * 11, s: Math.random() * 90, w: 0.6 + Math.random() * 2.5, l: 1 + Math.random() * 6, k: Math.random() }));
}
demoReset();
function demoRoad(){ const t = DEMO.t; return { c: 0.0032 * Math.sin(t * 0.13), e: 0.3 * Math.sin(t * 0.37) }; }
const dX = (r, d, Z) => d + r.c * Z * Z - r.e;
function demoStep(dt){
  DEMO.t += dt; DEMO.s += DEMO.v * dt;
  for (const o of DEMO.objs){
    if (o.lead) o.Z = 17 + 5 * Math.sin(DEMO.t * 0.25);
    else if (o.sway) o.Z = 30 + 7 * Math.sin(DEMO.t * 0.18);
    else { o.Z += o.rel * dt; if (o.Z < -6) o.Z = 45 + Math.random() * 25; }
  }
  for (const p of DEMO.patches){ p.s -= DEMO.v * dt; if (p.s < -5){ p.s = 85 + Math.random() * 10; p.d = (Math.random() - 0.5) * 11; } }
}
function demoDraw(){
  const g = DEMO.ctx, W = 1280, H = 720, c = mkCam(W, H, DEMO.cam.fov, DEMO.cam.pitch, DEMO.cam.h), r = demoRoad();
  const hv = horizonV(c);
  const sky = g.createLinearGradient(0, 0, 0, hv); sky.addColorStop(0, '#5f7d99'); sky.addColorStop(1, '#b8c6cf');
  g.fillStyle = sky; g.fillRect(0, 0, W, hv + 1);
  g.fillStyle = '#4a5f45'; g.fillRect(0, hv, W, H - hv);
  const P = (d, Z) => project(c, dX(r, d, Z), c.h, Z);
  const strip = (d0, d1, z0, z1, fill, step = 2) => {
    g.fillStyle = fill;
    for (let z = Math.max(z0, 1.2); z < z1; z += step){
      const za = z, zb = Math.min(z + step, z1), a = P(d0, za), b = P(d1, za), cc = P(d1, zb), dd = P(d0, zb);
      if (!a || !b || !cc || !dd) continue;
      g.beginPath(); g.moveTo(a.u, a.v); g.lineTo(b.u, b.v); g.lineTo(cc.u, cc.v); g.lineTo(dd.u, dd.v); g.closePath(); g.fill();
    }
  };
  strip(-9, 9.5, 1, 160, '#53575c', 4);           // 아스팔트
  strip(6.0, 9.5, 1, 160, '#8d8f8c', 4);          // 오른쪽 보도
  strip(5.85, 6.0, 1, 160, '#b9bbb6', 2);         // 연석
  for (const p of DEMO.patches) strip(p.d, p.d + p.w, p.s, p.s + p.l, p.k > 0.5 ? '#4b4f54' : '#5c6065', 1);
  // 차선 (도색 폭 0.15 m)
  const mark = (d, dashed, col) => {
    if (!dashed){ strip(d - 0.075, d + 0.075, 1, 120, col, 1); return; }
    const ph = DEMO.s % 8;
    for (let z = -ph; z < 120; z += 8) strip(d - 0.075, d + 0.075, Math.max(z, 1), z + 3, col, 1);
  };
  mark(-5.25, false, '#e3c23a'); mark(-5.0, false, '#e3c23a');
  mark(-1.75, true, '#e9e9e4'); mark(1.75, true, '#e9e9e4'); mark(5.4, false, '#e9e9e4');
  // 물체 (먼 것부터)
  const dets = [];
  const objs = DEMO.objs.slice().sort((a, b) => b.Z - a.Z);
  for (const o of objs){
    if (o.Z < 1.5) continue;
    const X = dX(r, o.d, o.Z), pts = [];
    for (const dz of [0, o.l]) for (const dxs of [-o.w / 2, o.w / 2]) for (const yy of [0, o.h]){ const p = project(c, X + dxs, c.h - yy, o.Z + dz); if (p) pts.push(p); }
    if (pts.length < 8) continue;
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const p of pts){ u0 = Math.min(u0, p.u); u1 = Math.max(u1, p.u); v0 = Math.min(v0, p.v); v1 = Math.max(v1, p.v); }
    const fb = project(c, X - o.w / 2, c.h, o.Z), fr = project(c, X + o.w / 2, c.h, o.Z), ft = project(c, X, c.h - o.h, o.Z);
    g.fillStyle = 'rgba(0,0,0,.35)'; g.beginPath(); g.ellipse((u0 + u1) / 2, v1, (u1 - u0) * 0.6, (u1 - u0) * 0.06, 0, 0, 7); g.fill();
    g.fillStyle = o.color;
    if (o.cls === 'person' || o.cls === 'bicycle'){
      const bw = u1 - u0, bh = v1 - v0;
      g.beginPath(); g.arc((u0 + u1) / 2, v0 + bh * 0.08, bw * 0.25, 0, 7); g.fill();
      g.fillRect(u0 + bw * 0.25, v0 + bh * 0.16, bw * 0.5, bh * 0.84);
    } else {
      g.fillRect(u0, v0 + (v1 - v0) * 0.35, u1 - u0, (v1 - v0) * 0.6);
      g.fillRect(u0 + (u1 - u0) * 0.12, v0, (u1 - u0) * 0.76, (v1 - v0) * 0.4);
      g.fillStyle = '#2b3036'; g.fillRect(fb.u + (fr.u - fb.u) * 0.15, ft.v + (fb.v - ft.v) * 0.08, (fr.u - fb.u) * 0.7, (fb.v - ft.v) * 0.25);
      g.fillStyle = '#c0312f'; g.fillRect(fb.u, ft.v + (fb.v - ft.v) * 0.5, (fr.u - fb.u) * 0.14, (fb.v - ft.v) * 0.08); g.fillRect(fr.u - (fr.u - fb.u) * 0.14, ft.v + (fb.v - ft.v) * 0.5, (fr.u - fb.u) * 0.14, (fb.v - ft.v) * 0.08);
    }
    const x0 = clamp(u0, 0, W), x1 = clamp(u1, 0, W), y0 = clamp(v0, 0, H), y1 = clamp(v1, 0, H);
    if (x1 - x0 > 3 && y1 - y0 > 3 && x1 > 0 && x0 < W) dets.push({ class: o.cls, score: 0.97, bbox: [x0, y0, x1 - x0, y1 - y0] });
  }
  return dets;
}

/* ---------- 소스: 데모 / 카메라 / 영상 ---------- */
const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.setAttribute('playsinline', '');
let src = { kind: 'demo' }, stream = null, objURL = null, wakeLock = null;
function stopSource(){
  if (stream){ stream.getTracks().forEach(t => t.stop()); stream = null; }
  video.pause(); video.removeAttribute('src'); video.srcObject = null;
  if (objURL){ URL.revokeObjectURL(objURL); objURL = null; }
  tracks = []; lastDet = []; LN.L = LN.R = null; LN.width = null;
}
async function keepAwake(){ try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch (e) {} }
function setSrc(kind, label){ src = { kind, ...(kind === 'cam' ? { live: true } : {}) }; status('Src', label, kind === 'demo' ? '' : 'ok'); }
$('#btnDemo').addEventListener('click', () => { stopSource(); demoReset(); setSrc('demo', '데모 (가상 도로)'); showMsg(''); });
$('#btnCam').addEventListener('click', async () => {
  showMsg('');
  if (!window.isSecureContext){ showMsg('카메라는 https:// 주소에서만 켜집니다. GitHub Pages 링크로 여세요.'); return; }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia){ showMsg('이 브라우저는 카메라를 지원하지 않습니다. 크롬 최신 버전으로 여세요.'); return; }
  stopSource();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } } });
  } catch (e){
    stream = null; const n = e && e.name;
    if (n === 'NotAllowedError' || n === 'SecurityError') showMsg('카메라 권한이 막혔습니다. 주소창 왼쪽 아이콘 → 권한 → 카메라 → 허용 후 다시 누르세요.');
    else if (n === 'NotReadableError') showMsg('다른 앱이 카메라를 쓰고 있습니다. 카메라 앱을 닫고 다시 누르세요.');
    else showMsg('카메라를 열지 못했습니다: ' + (n || '') + ' ' + (e && e.message || ''));
    setSrc('demo', '데모 (가상 도로)'); return;
  }
  video.srcObject = stream; try { await video.play(); } catch (e) {}
  setSrc('cam', '후면 카메라'); keepAwake(); if (S.gyro) startGyro();
});
$('#fileOpen').addEventListener('change', e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  stopSource(); objURL = URL.createObjectURL(f); video.src = objURL; video.loop = true;
  video.play().then(() => { setSrc('file', '영상 파일'); keepAwake(); }).catch(err => showMsg('영상을 재생하지 못했습니다: ' + (err && err.message || '')));
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && src.kind !== 'demo') keepAwake(); });

/* ---------- 인식 모델 (COCO-SSD, 같은 폴더 vendor/) ---------- */
let model = null, busy = false, lastDet = [], lastDetT = 0, detCount = 0, procCount = -1, infMs = 0;
const det = document.createElement('canvas'), dctx = det.getContext('2d');
function loadScript(u){ return new Promise((ok, no) => { const s = document.createElement('script'); s.src = u; s.onload = ok; s.onerror = () => no(new Error(u + ' 불러오기 실패')); document.head.appendChild(s); }); }
async function loadModel(){
  try {
    status('Model', '인식 모델 내려받는 중 (약 8MB)', 'warn');
    await loadScript('vendor/tf.min.js'); await loadScript('vendor/coco-ssd.min.js'); await loadScript('vendor/ssd_model.js');
    const tf = window.tf;
    try { await tf.setBackend('webgl'); } catch (e) {}
    await tf.ready();
    const M = window.SSD_MODEL, bin = atob(M.b64), u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    M.b64 = null;
    model = await window.cocoSsd.load({ modelUrl: tf.io.fromMemory({ modelTopology: M.topology, weightSpecs: M.specs, weightData: u8.buffer, format: 'graph-model' }) });
    const be = tf.getBackend();
    status('Model', '인식 모델 준비됨 · ' + (be === 'webgl' ? 'GPU' : be.toUpperCase()), be === 'webgl' ? 'ok' : 'warn');
  } catch (e){ status('Model', '인식 모델 오류', 'bad'); showMsg('인식 모델을 불러오지 못했습니다: ' + (e && e.message || e)); }
}
const srcTime = () => src.kind === 'file' ? video.currentTime : performance.now() / 1000;
function runDetect(W, H){
  if (!model || busy) return;
  busy = true;
  const sc = Math.min(1, 480 / Math.max(W, H));
  det.width = Math.round(W * sc); det.height = Math.round(H * sc);
  dctx.drawImage(video, 0, 0, det.width, det.height);
  const t0 = performance.now();
  model.detect(det, 20, S.score).then(ds => {
    infMs = performance.now() - t0;
    lastDet = ds.map(d => ({ class: d.class, score: d.score, bbox: d.bbox.map(v => v / sc) }));
    lastDetT = srcTime(); detCount++;
  }).catch(e => showMsg('인식 중 오류: ' + (e && e.message || e))).finally(() => { busy = false; });
}

/* ---------- 3D 장면 ---------- */
const canvas = $('#gl');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.toneMapping = THREE.ACESFilmicToneMapping; renderer.toneMappingExposure = 1.05;
const scene = new THREE.Scene();
const BG = new THREE.Color('#0a0d11');
scene.background = BG; scene.fog = new THREE.Fog(BG, 45, 105);
const cam3 = new THREE.PerspectiveCamera(52, 1, 0.1, 300);
scene.add(new THREE.HemisphereLight(0xcfd8e6, 0x0c0f13, 1.4));
const sun = new THREE.DirectionalLight(0xffffff, 1.7); sun.position.set(-6, 14, 8); scene.add(sun);
const rim = new THREE.DirectionalLight(0x9fb8ff, 0.5); rim.position.set(8, 5, -20); scene.add(rim);

function radialTex(stops, size = 128){
  const cv = document.createElement('canvas'); cv.width = cv.height = size;
  const g = cv.getContext('2d'), gr = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, c] of stops) gr.addColorStop(o, c);
  g.fillStyle = gr; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; return t;
}
// 바닥: 내 차 주변이 살짝 밝은 원형
const ground = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), new THREE.MeshBasicMaterial({ map: radialTex([[0, '#232a33'], [0.4, '#161b22'], [1, '#0a0d11']]), fog: true }));
ground.rotation.x = -Math.PI / 2; ground.position.set(0, -0.01, -30); scene.add(ground);
const SHADOW = radialTex([[0, 'rgba(0,0,0,0.75)'], [0.55, 'rgba(0,0,0,0.35)'], [1, 'rgba(0,0,0,0)']], 64);
function shadowBlob(w, l){
  const m = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ map: SHADOW, transparent: true, depthWrite: false }));
  m.rotation.x = -Math.PI / 2; m.position.y = 0.012; m.scale.set(w * 1.35, l * 1.2, 1); m.renderOrder = 1; return m;
}

/* 띠(리본) 셰이더: 가장자리 부드럽게, 멀리 갈수록 흐려짐 */
function ribbonMat(color, opacity, opts = {}){
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false,
    uniforms: { uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uEdge: { value: opts.edge ?? 0.35 },
      uFar: { value: new THREE.Vector2(opts.far0 ?? 40, opts.far1 ?? 60) }, uNear: { value: new THREE.Vector2(opts.near0 ?? -99, opts.near1 ?? -98) }, uGlow: { value: opts.glow ?? 0 } },
    vertexShader: 'attribute vec2 aUV; varying vec2 vUV; void main(){ vUV = aUV; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity, uEdge, uGlow; uniform vec2 uFar, uNear; varying vec2 vUV;
      void main(){
        float ax = abs(vUV.x);
        float e = 1.0 - smoothstep(1.0 - uEdge, 1.0, ax);
        float f = (1.0 - smoothstep(uFar.x, uFar.y, vUV.y)) * smoothstep(uNear.x, uNear.y, vUV.y);
        vec3 col = uColor * (1.0 + uGlow * pow(ax, 3.0));
        gl_FragColor = vec4(col, uOpacity * e * f);
      }`
  });
}
class Ribbon {
  constructor(mat, maxQuads = 400, y = 0.02){
    this.max = maxQuads;
    this.pos = new Float32Array(maxQuads * 6 * 3); this.uv = new Float32Array(maxQuads * 6 * 2);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aUV', new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, -40), 200);
    this.mesh = new THREE.Mesh(g, mat); this.mesh.frustumCulled = false; this.y = y; this.n = 0;
    scene.add(this.mesh);
  }
  begin(){ this.n = 0; }
  // 중심선 fx(Z), 반폭 hw, Z 구간 [z0,z1]을 step 간격으로
  seg(fx, hw, z0, z1, step){
    for (let z = z0; z < z1 - 1e-6 && this.n < this.max; z += step){
      const za = z, zb = Math.min(z + step, z1);
      const xa = fx(za), xb = fx(zb), ta = Math.atan((fx(za + 0.05) - fx(za - 0.05)) / 0.1), tb = Math.atan((fx(zb + 0.05) - fx(zb - 0.05)) / 0.1);
      // 옆 방향 벡터 (진행 방향에 수직): (cos t, sin t) in (X, Z)
      const ca = Math.cos(ta), sa = Math.sin(ta), cb = Math.cos(tb), sb = Math.sin(tb);
      const qa = [xa - hw * ca, za + hw * sa], qa2 = [xa + hw * ca, za - hw * sa];
      const qb = [xb - hw * cb, zb + hw * sb], qb2 = [xb + hw * cb, zb - hw * sb];
      const P = this.pos, U = this.uv, i = this.n * 18, j = this.n * 12, y = this.y;
      const vs = [[qa, -1, za], [qa2, 1, za], [qb2, 1, zb], [qa, -1, za], [qb2, 1, zb], [qb, -1, zb]];
      for (let k = 0; k < 6; k++){ const [q, u, zz] = vs[k]; P[i + k * 3] = q[0]; P[i + k * 3 + 1] = y; P[i + k * 3 + 2] = -q[1]; U[j + k * 2] = u; U[j + k * 2 + 1] = zz; }
      this.n++;
    }
  }
  end(){
    const g = this.mesh.geometry; g.setDrawRange(0, this.n * 6);
    g.attributes.position.needsUpdate = true; g.attributes.aUV.needsUpdate = true;
  }
}
const roadRib = new Ribbon(ribbonMat('#2b323c', 0.9, { edge: 0.1, far0: 45, far1: 75 }), 200, 0.004);
const pathRib = new Ribbon(ribbonMat('#2d7bff', 0.62, { edge: 0.22, glow: 1.2, near0: -4, near1: -1.5 }), 200, 0.03);
const laneRibs = Array.from({ length: 6 }, () => new Ribbon(ribbonMat('#ffffff', 0.9, { edge: 0.5, far0: 42, far1: 70 }), 300, 0.02));

/* ---------- 3D 모형 (단순한 다각형 모형) ---------- */
const COL = { ego: '#e8ecf1', car: '#8b939d', glassEgo: '#3d4654', glass: '#40474f', tire: '#1b1e22', person: '#cfd5dd', heavy: '#9aa2ab' };
const stdMat = (color, o = {}) => new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0.15, transparent: true, ...o });
function shapeOf(pts){ const s = new THREE.Shape(); s.moveTo(pts[0][0], pts[0][1]); for (let i = 1; i < pts.length; i++) s.lineTo(pts[i][0], pts[i][1]); s.closePath(); return s; }
function extrudeW(pts, width, bevel){
  const g = new THREE.ExtrudeGeometry(shapeOf(pts), { depth: Math.max(width - 2 * bevel, 0.01), bevelEnabled: true, bevelThickness: bevel, bevelSize: bevel * 0.85, bevelSegments: 4, curveSegments: 4 });
  g.translate(0, 0, -Math.max(width - 2 * bevel, 0.01) / 2); g.computeVertexNormals(); return g;
}
// 옆모습(앞이 +x) 기준 승용차, L=4.7 H=1.45 기준값을 비율로 늘림
const BODY = [[-2.33, 0.3], [-2.38, 0.6], [-2.3, 0.84], [-2.0, 0.93], [1.25, 0.96], [1.95, 0.86], [2.3, 0.72], [2.37, 0.48], [2.3, 0.3], [2.0, 0.22], [-2.0, 0.22]];
const CABIN = [[-1.95, 0.9], [-1.25, 1.32], [-0.55, 1.44], [0.4, 1.44], [0.9, 1.3], [1.5, 0.93]];
function wheel(r, t){ const g = new THREE.CylinderGeometry(r, r, t, 22); g.rotateX(Math.PI / 2); return g; }
function makeCar(L, W, H, bodyC, glassC){
  const grp = new THREE.Group(), sx = L / 4.7, sy = H / 1.45, mats = [];
  const sc = pts => pts.map(([x, y]) => [x * sx, y * sy]);
  const body = stdMat(bodyC), glass = stdMat(glassC, { roughness: 0.2, metalness: 0.4 }), tire = stdMat(COL.tire, { roughness: 0.9 });
  const tail = stdMat('#ff3b3b', { emissive: new THREE.Color('#ff2020'), emissiveIntensity: 0.9 });
  mats.push(body, glass, tire, tail);
  grp.add(new THREE.Mesh(extrudeW(sc(BODY), W, 0.1), body));
  grp.add(new THREE.Mesh(extrudeW(sc(CABIN), W * 0.84, 0.08), glass));
  const roof = new THREE.Mesh(extrudeW(sc([[-1.0, 1.42], [-0.5, 1.47], [0.35, 1.47], [0.7, 1.41]]), W * 0.7, 0.03), body); grp.add(roof);
  for (const x of [-1.45 * sx, 1.45 * sx]) for (const z of [-1, 1]){ const m = new THREE.Mesh(wheel(0.34 * sy, 0.26), tire); m.position.set(x, 0.34 * sy, z * (W / 2 - 0.1)); grp.add(m); }
  const tl = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.09 * sy, W * 0.88), tail); tl.position.set(-2.33 * sx, 0.8 * sy, 0); grp.add(tl);
  grp.rotation.y = Math.PI / 2;   // 앞(+x) → -z(전방)
  const out = new THREE.Group(); out.add(grp); out.userData.mats = mats; out.userData.body = [body];
  return out;
}
function makeBoxVehicle(L, W, H, kind){
  const out = new THREE.Group(), body = stdMat(COL.heavy), dark = stdMat(COL.glass), tire = stdMat(COL.tire, { roughness: 0.9 });
  const tail = stdMat('#ff3b3b', { emissive: new THREE.Color('#ff2020'), emissiveIntensity: 0.9 });
  out.userData.mats = [body, dark, tire, tail]; out.userData.body = [body];
  if (kind === 'truck'){
    const cab = new THREE.Mesh(new RoundedBoxGeometry(W * 0.95, H * 0.8, 2.2, 3, 0.18), body); cab.position.set(0, 0.5 + H * 0.4, -(L / 2 - 1.1)); out.add(cab);
    const ws = new THREE.Mesh(new RoundedBoxGeometry(W * 0.85, H * 0.3, 0.1, 2, 0.04), dark); ws.position.set(0, 0.5 + H * 0.6, -(L / 2) - 0.01); out.add(ws);
    const box = new THREE.Mesh(new RoundedBoxGeometry(W, H, L - 2.5, 3, 0.1), body); box.position.set(0, 0.45 + H / 2, (2.5) / 2 - 0.05); out.add(box);
  } else {
    const b = new THREE.Mesh(new RoundedBoxGeometry(W, H - 0.35, L, 4, 0.3), body); b.position.y = 0.35 + (H - 0.35) / 2; out.add(b);
    const win = new THREE.Mesh(new RoundedBoxGeometry(W + 0.02, 0.8, L - 1.2, 2, 0.1), dark); win.position.y = H * 0.66; out.add(win);
  }
  for (const z of [-(L / 2 - 1.3), L / 2 - 1.6]) for (const x of [-1, 1]){ const m = new THREE.Mesh(wheel(0.5, 0.35), tire); m.rotation.y = Math.PI / 2; m.position.set(x * (W / 2 - 0.12), 0.5, z); out.add(m); }
  const tl = new THREE.Mesh(new THREE.BoxGeometry(W * 0.9, 0.08, 0.05), tail); tl.position.set(0, 0.9, L / 2 + 0.01); out.add(tl);
  return out;
}
function makeTwoWheeler(motor){
  const out = new THREE.Group(), body = stdMat(COL.heavy), rider = stdMat(COL.person), tire = stdMat(COL.tire, { roughness: 0.9 });
  out.userData.mats = [body, rider, tire]; out.userData.body = [body, rider];
  const r = motor ? 0.32 : 0.34, wb = motor ? 1.45 : 1.05;
  for (const z of [-wb / 2, wb / 2]){ const t = new THREE.Mesh(new THREE.TorusGeometry(r, motor ? 0.09 : 0.035, 8, 24), tire); t.rotation.y = Math.PI / 2; t.position.set(0, r, z); out.add(t); }
  const fr = new THREE.Mesh(new RoundedBoxGeometry(motor ? 0.32 : 0.06, motor ? 0.4 : 0.06, wb * 0.95, 2, motor ? 0.1 : 0.02), body); fr.position.set(0, r + (motor ? 0.25 : 0.2), 0); out.add(fr);
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.45, 4, 10), rider); torso.position.set(0, r + 0.75, 0.1); torso.rotation.x = -0.35; out.add(torso);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 14, 10), rider); head.position.set(0, r + 1.2, -0.05); out.add(head);
  return out;
}
function makePerson(){
  const out = new THREE.Group(), m = stdMat(COL.person);
  out.userData.mats = [m]; out.userData.body = [m];
  const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.95, 4, 12), m); body.position.y = 0.19 + 0.48 + 0.08; out.add(body);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.13, 16, 12), m); head.position.y = 1.58; out.add(head);
  return out;
}
function makePole(kind){
  const out = new THREE.Group(), m = stdMat('#7d858e'), acc = stdMat(kind === 'stop sign' ? '#c84a4a' : '#2a2f35');
  out.userData.mats = [m, acc]; out.userData.body = [m];
  const p = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.08, 3.2, 10), m); p.position.y = 1.6; out.add(p);
  let head;
  if (kind === 'stop sign'){ head = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.05, 8), acc); head.rotation.x = Math.PI / 2; head.position.y = 2.6; }
  else { head = new THREE.Mesh(new RoundedBoxGeometry(0.35, 1.0, 0.3, 2, 0.06), acc); head.position.y = 3.4; }
  out.add(head); return out;
}
function makeGeneric(cls){
  const h = clamp(KNOWN_H[cls] || 0.6, 0.2, 2), out = new THREE.Group(), m = stdMat('#8d96a0');
  out.userData.mats = [m]; out.userData.body = [m];
  const b = new THREE.Mesh(new RoundedBoxGeometry(0.6, h, 0.6, 2, 0.08), m); b.position.y = h / 2; out.add(b); return out;
}
const DIMS = { car: [4.6, 1.85, 1.45], truck: [8, 2.5, 3.0], bus: [11, 2.55, 3.2], train: [18, 3, 3.8], motorcycle: [2.1, 0.8, 1.4], bicycle: [1.75, 0.6, 1.6], person: [0.45, 0.5, 1.7] };
function makeObj(cls){
  let o;
  if (cls === 'car') o = makeCar(4.6, 1.85, 1.45, COL.car, COL.glass);
  else if (cls === 'truck' || cls === 'train') o = makeBoxVehicle(DIMS[cls][0], DIMS[cls][1], DIMS[cls][2], 'truck');
  else if (cls === 'bus') o = makeBoxVehicle(11, 2.55, 3.2, 'bus');
  else if (cls === 'motorcycle' || cls === 'bicycle') o = makeTwoWheeler(cls === 'motorcycle');
  else if (cls === 'person') o = makePerson();
  else if (cls === 'traffic light' || cls === 'stop sign') o = makePole(cls);
  else o = makeGeneric(cls);
  const d = DIMS[cls] || [0.7, 0.7, 1];
  o.add(shadowBlob(d[1], d[0])); o.userData.shadow = o.children[o.children.length - 1];
  o.userData.op = 0; setOpacity(o, 0); scene.add(o); return o;
}
function setOpacity(o, a){ for (const m of o.userData.mats) m.opacity = a; o.userData.shadow.material.opacity = a; o.visible = a > 0.01; }

const ego = makeCar(4.7, 1.88, 1.45, COL.ego, COL.glassEgo);
{ const sh = shadowBlob(1.88, 4.7); ego.add(sh); ego.userData.shadow = sh; setOpacity(ego, 1); scene.add(ego); }

/* ---------- 시점 ---------- */
const VIEWS = [
  { name: '뒤', pos: [0, 4.3, 10.5], look: [0, 0, -16] },
  { name: '높이', pos: [0, 10, 9.5], look: [0, 0, -18] },
  { name: '위', pos: [0, 30, 4], look: [0, 0, -13] }
];
const camPos = new THREE.Vector3(...VIEWS[0].pos), camLook = new THREE.Vector3(...VIEWS[0].look);
$('#btnView').addEventListener('click', () => { S.view = (S.view + 1) % VIEWS.length; save(); syncUI(); });
function resize(){
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false); cam3.aspect = w / h; cam3.fov = w / h < 1 ? 64 : 50; cam3.updateProjectionMatrix();
}
window.addEventListener('resize', resize); resize();

/* ---------- 매 프레임 장면 갱신 ---------- */
const objMeshes = new Map();
let pathEnd = 30, leadInfo = null;
function egoSpeed(){ return src.kind === 'demo' ? DEMO.v : MOT.speed; }
function pathFn(){
  const { L, R, lw } = laneFns();
  let center = null;
  if (L && R) center = Z => (polyX(L, Z) + polyX(R, Z)) / 2;
  else if (L) center = Z => polyX(L, Z) + lw / 2;
  else if (R) center = Z => polyX(R, Z) - lw / 2;
  if (center){
    const zc = LN.Z0 + 2;   // 이보다 가까운 곳은 직선으로 이어 붙임
    const c0 = center(zc), d0 = (center(zc + 0.5) - center(zc - 0.5));
    const cf = Z => Z >= zc ? center(Z) : c0 + d0 * (Z - zc);
    return { kind: 'lane', center: cf, f: Z => lerp(0, cf(Z), smooth(-2, 14, Z)) };
  }
  const v = egoSpeed();
  if (S.gyro && MOT.ok && v != null && v > 2.5){
    const k = clamp(MOT.yaw * DEG / v, -0.05, 0.05);   // 곡률 [1/m], + = 왼쪽
    const f = Z => -0.5 * k * Z * Math.abs(Z);
    return { kind: 'gyro', center: f, f };
  }
  return { kind: 'none', center: () => 0, f: () => 0 };
}
function laneLineFn(p){
  const zc = LN.Z0 + 1, x0 = polyX(p, zc), d0 = p.b + 2 * p.c * zc;
  return Z => Z >= zc ? polyX(p, Z) : x0 + d0 * (Z - zc);
}
function updateScene(dt, now){
  const sp = egoSpeed() || 0;
  MOT.odo += sp * dt;
  const path = pathFn(), { L, R, lw } = laneFns(), zBack = -12, hood = S.hood;
  // 도로 바탕
  roadRib.begin(); roadRib.seg(path.center, lw * 1.5 + 0.8, zBack, 80, 2); roadRib.end();
  // 차선: 인식된 선 + 한 칸 바깥 선(추정)
  const lines = [];
  const add = (fx, dashed, yellow, op) => lines.push({ fx, dashed, yellow, op });
  const lf = L ? laneLineFn(L) : Z => path.center(Z) - lw / 2, rf = R ? laneLineFn(R) : Z => path.center(Z) + lw / 2;
  const noLane = !L && !R;
  add(lf, L ? L.dashed : true, L ? L.yellow : false, L ? 0.55 + 0.45 * L.conf : 0.3);
  add(rf, R ? R.dashed : true, R ? R.yellow : false, R ? 0.55 + 0.45 * R.conf : 0.3);
  if (!(L && L.yellow)) add(Z => lf(Z) - lw, true, false, noLane ? 0.14 : 0.3);
  if (!(R && R.yellow)) add(Z => rf(Z) + lw, true, false, noLane ? 0.14 : 0.3);
  laneRibs.forEach((rb, i) => {
    rb.begin();
    const ln = lines[i];
    if (ln){
      const u = rb.mesh.material.uniforms; u.uColor.value.set(ln.yellow ? '#ffc93c' : '#f2f5f8'); u.uOpacity.value = ln.op;
      const hw = ln.yellow ? 0.09 : 0.075;
      if (!ln.dashed) rb.seg(ln.fx, hw, zBack, 75, 1);
      else { const ph = MOT.odo % 9; for (let z = zBack - ph; z < 75; z += 9) rb.seg(ln.fx, hw, Math.max(z, zBack), Math.min(z + 3.5, 75), 0.875); }
    }
    rb.end();
  });
  // 물체
  const live = new Set();
  let lead = null;
  for (const tr of tracks){
    if (S.cls === 'road' && !ROAD.has(tr.cls)) continue;
    live.add(tr.id);
    let o = objMeshes.get(tr.id);
    if (!o){ o = makeObj(tr.cls); objMeshes.set(tr.id, o); o.userData.x = tr.X; o.userData.z = tr.Z; o.userData.yaw = 0; }
    const d = DIMS[tr.cls] || [0.7, 0.7, 1];
    let yaw = 0;
    const wide = 2 * tr.hw;
    // 같은 방향 차도 옆 차로에 있으면 옆면이 보여 박스가 넓어짐: 그 몫(길이×|X|/Z)을 빼고도 넓을 때만 가로로 놓음
    const sideW = (DIMS[tr.cls] ? DIMS[tr.cls][0] : 1) * Math.abs(tr.X) / Math.max(tr.Z, 1);
    const expW = (DIMS[tr.cls] ? DIMS[tr.cls][1] : 1) + sideW;
    if (['car', 'truck', 'bus', 'bicycle', 'motorcycle'].includes(tr.cls) && !tr.cut && wide > expW * 1.6 + 0.4) yaw = Math.PI / 2 * (tr.vx < -0.3 ? -1 : 1);
    if (tr.cls === 'person' && Math.abs(tr.vx) > 0.4) yaw = Math.PI / 2 * Math.sign(tr.vx) * -1;
    const len = yaw ? d[1] : d[0];
    const tz = tr.Z + len / 2, tx = tr.X;
    const k = 1 - Math.exp(-dt * 7);
    o.userData.x += (tx - o.userData.x) * k; o.userData.z += (tz - o.userData.z) * k; o.userData.yaw += (yaw - o.userData.yaw) * (1 - Math.exp(-dt * 4));
    o.position.set(o.userData.x, 0, -o.userData.z); o.rotation.y = o.userData.yaw;
    const target = tr.stale ? 0 : 1;
    o.userData.op += (target - o.userData.op) * (1 - Math.exp(-dt * 8)); setOpacity(o, o.userData.op);
    // 내 경로 안 가장 가까운 것
    const inPath = Math.abs(tr.X - path.f(tr.Z)) < tr.hw + 1.1;
    const danger = inPath && !tr.stale && (tr.Z < 5 || tr.ttc < 2.0) ? 1 : 0;
    o.userData.danger = lerp(o.userData.danger || 0, danger, 1 - Math.exp(-dt * 6));
    for (const m of o.userData.body){ m.emissive.setRGB(0.55 * o.userData.danger, 0.06 * o.userData.danger, 0.05 * o.userData.danger); }
    if (inPath && !tr.stale && tr.cls !== 'traffic light' && tr.cls !== 'stop sign' && (!lead || tr.Z < lead.Z)) lead = tr;
  }
  for (const [id, o] of objMeshes) if (!live.has(id)){
    o.userData.op *= Math.exp(-dt * 8); setOpacity(o, o.userData.op);
    if (o.userData.op < 0.02){ scene.remove(o); o.traverse(n => { if (n.geometry) n.geometry.dispose(); }); for (const m of o.userData.mats) m.dispose(); o.userData.shadow.material.dispose(); objMeshes.delete(id); }
  }
  // 파란 주행 경로: 앞차 바로 뒤까지
  let end = clamp(14 + sp * 2.6, 18, 55);
  if (lead) end = Math.min(end, Math.max(lead.Z - 1.2, 1));
  pathEnd += (end - pathEnd) * (1 - Math.exp(-dt * 5));
  leadInfo = lead;
  const pu = pathRib.mesh.material.uniforms; pu.uFar.value.set(Math.max(pathEnd - 7, -1), pathEnd);
  pathRib.begin(); pathRib.seg(path.f, 0.9, -4, pathEnd, 0.5); pathRib.end();
  // 내 차: 카메라(폰)는 앞범퍼에서 hood 만큼 뒤
  ego.position.set(0, 0, 2.35 - hood);   // 앞범퍼 Z = hood, 차 중심 Z = hood - 2.35, three z = -Z
  // 카메라
  const v = VIEWS[S.view], kk = 1 - Math.exp(-dt * 3), port = cam3.aspect < 1;
  const pv = new THREE.Vector3(v.pos[0], v.pos[1] * (port ? 1.25 : 1), v.pos[2] * (port ? 1.3 : 1)), lv = new THREE.Vector3(...v.look);
  pv.z += ego.position.z; lv.z += ego.position.z;
  camPos.lerp(pv, kk); camLook.lerp(lv, kk);
  cam3.position.copy(camPos); cam3.lookAt(camLook);
  return path;
}

/* ---------- 카메라 창(PiP): 원본 + 박스 + 인식된 차선 + 수평선 ---------- */
const pip = $('#pip'), pctx = pip.getContext('2d');
function drawPip(srcEl, W, H, path){
  const PW = 640, PH = Math.round(PW * H / W);
  if (pip.width !== PW || pip.height !== PH){ pip.width = PW; pip.height = PH; }
  pctx.drawImage(srcEl, 0, 0, PW, PH);
  const c = camModel(PW, PH), s = PW / W;
  const hv = horizonV(c);
  if (hv > 0 && hv < PH){ pctx.setLineDash([8, 6]); pctx.strokeStyle = 'rgba(255,255,255,.8)'; pctx.lineWidth = 1.5; pctx.beginPath(); pctx.moveTo(0, hv); pctx.lineTo(PW, hv); pctx.stroke(); pctx.setLineDash([]); }
  const poly = (fx, col, z0, z1) => {
    pctx.strokeStyle = col; pctx.lineWidth = 3; pctx.beginPath(); let st = false;
    for (let z = z0; z <= z1; z += 0.5){ const p = project(c, fx(z), c.h, z); if (!p) continue; if (!st){ pctx.moveTo(p.u, p.v); st = true; } else pctx.lineTo(p.u, p.v); }
    pctx.stroke();
  };
  const { L, R } = laneFns();
  if (L) poly(Z => polyX(L, Z), 'rgba(80,255,160,.9)', LN.Z0, Math.min(LN.L.zmax || 30, 32));
  if (R) poly(Z => polyX(R, Z), 'rgba(80,255,160,.9)', LN.Z0, Math.min(LN.R.zmax || 30, 32));
  if (path) poly(path.f, 'rgba(61,139,255,.8)', 2, Math.max(pathEnd, 3));
  pctx.font = '600 15px system-ui,sans-serif'; pctx.lineWidth = 2;
  for (const tr of tracks){
    if (tr.stale || (S.cls === 'road' && !ROAD.has(tr.cls))) continue;
    const [x, y, w, h] = tr.bbox.map(v => v * s);
    pctx.strokeStyle = tr === leadInfo ? '#3d8bff' : '#e9eef3'; pctx.strokeRect(x, y, w, h);
    const t = `${ko(tr.cls)} ${tr.Z.toFixed(0)}m`;
    pctx.fillStyle = 'rgba(0,0,0,.6)'; pctx.fillRect(x, Math.max(0, y - 19), pctx.measureText(t).width + 8, 19);
    pctx.fillStyle = '#fff'; pctx.fillText(t, x + 4, Math.max(14, y - 5));
  }
}

/* ---------- 메인 루프 ---------- */
let lastT = performance.now(), fpsN = 0, fpsT = performance.now(), lastLane = 0, lastPip = 0, lastHud = 0, fps = 0;
function frame(now){
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - lastT) / 1000); lastT = now;
  let W = 0, H = 0, srcEl = null, dets = null, t = now / 1000;
  if (src.kind === 'demo'){
    demoStep(dt); dets = demoDraw().filter(d => d.score >= S.score); W = 1280; H = 720; srcEl = DEMO.cv;
  } else if (video.videoWidth){
    W = video.videoWidth; H = video.videoHeight; srcEl = video;
    runDetect(W, H);
    if (detCount !== procCount){ procCount = detCount; dets = lastDet; t = lastDetT; }
  }
  if (srcEl){
    if (now - lastLane > 66){ lastLane = now; try { laneDetect(srcEl, W, H); } catch (e) { console.error(e); } }
    if (dets){
      const c = camModel(W, H);
      updateTracks(dets.map(d => toObstacle(c, d)).filter(Boolean), t);
    }
  }
  const path = updateScene(dt, now);
  renderer.render(scene, cam3);
  if (srcEl && S.pip && now - lastPip > 60){ lastPip = now; drawPip(srcEl, W, H, path); }
  fpsN++;
  if (now - fpsT > 1000){ fps = fpsN * 1000 / (now - fpsT); fpsN = 0; fpsT = now; }
  if (now - lastHud > 250){ lastHud = now; hud(path); }
}
function hud(path){
  const v = egoSpeed();
  $('#spd').textContent = v == null ? '--' : Math.round(v * 3.6);
  $('#spdU').textContent = src.kind === 'demo' ? 'km/h · 데모' : MOT.gpsOn ? (v == null ? 'km/h · GPS 찾는 중' : 'km/h · GPS') : 'km/h · GPS 꺼짐';
  $('#btnGps').hidden = src.kind === 'demo';
  const { L, R } = laneFns();
  const lt = L && R ? '차선 양쪽 인식' : L || R ? '차선 한쪽 인식 (반대쪽은 추정)' : path.kind === 'gyro' ? '차선 미인식 · 자이로로 커브 추정' : '차선 미인식 (직선으로 가정)';
  status('Lane', lt + (S.autoPitch ? ` · 숙임 ${S.pitch.toFixed(1)}°` : ''), L && R ? 'ok' : L || R ? 'warn' : '');
  $('#tPerf').textContent = `${fps.toFixed(0)} fps` + (src.kind === 'demo' ? ' · 데모는 인식 모델 대신 정답 박스 사용' : model ? ` · 인식 ${infMs.toFixed(0)} ms` : '');
  const ld = $('#lead');
  if (leadInfo){
    ld.hidden = false;
    ld.textContent = `앞 ${ko(leadInfo.cls)} 약 ${leadInfo.Z.toFixed(0)} m` + (isFinite(leadInfo.ttc) ? ` · 충돌까지 ${leadInfo.ttc.toFixed(1)} s` : '');
    ld.className = 'lead' + (leadInfo.Z < 5 || leadInfo.ttc < 2 ? ' bad' : leadInfo.ttc < 4 ? ' warn' : '');
  } else ld.hidden = true;
  if (pitchDirty){ pitchDirty = false; $('#sPitch').value = S.pitch; $('#oPitch').textContent = S.pitch.toFixed(1) + '°'; save(); }
}

syncUI();
status('Src', '데모 (가상 도로)');
if (S.gyro) startGyro();
$('#loading').hidden = true;
requestAnimationFrame(frame);
setTimeout(loadModel, 400);

// 자체 점검용
window.__rv = { S, LN, DEMO, demoRoad, camModel, project, get tracks(){ return tracks; }, get model(){ return model; }, pathFn, laneFns, get lead(){ return leadInfo; }, renderer };
