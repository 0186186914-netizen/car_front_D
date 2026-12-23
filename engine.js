// =====================================================================
//  AI 없는 정밀 분석 엔진 (영상 시험과 같은 규칙)
//  · 밝기·바닥 거리로 '노면이 아닌 곳' 찾기 (흰 차선은 시작점에서만 제외)
//  · 도로와 같은 면(0.4 m도 안 솟음: 그림자·보수 자국·노면 표시)은 계산에서 뺌
//  · 붙은 그림자 지우기, 쪼개진 조각 합치기
//  · 움직이지 않는 덧그림(HUD 글자) 화소만 빼기
//  · 시간 판정: 스스로 움직임 / 지평선 위로 솟음 / 윗선·밑선 비교 → 서 있는 것만
//  · 방향 = 움직이는 방향, 벽 = 땅에 고정해 여러 프레임 합침
//  · 화면 속 광원(하늘 밝은 쪽·차 옆/밑 그림자), 면 밝기
//  · 분석 해상도는 처리 시간에 맞춰 자동 조절 (최대 640칸)
// =====================================================================
(function () {
  'use strict';
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const MODEP = {
    car:  { start: 3.0, objStart: 6.0, zmax: 50, minTall: 0.4, overlap: 0.6, myHalf: 1.75, age: 9 },
    walk: { start: 0.8, objStart: 1.0, zmax: 15, minTall: 0.25, overlap: 0.3, myHalf: 0.9, age: 6 },
  };
  const LEVELS = [320, 400, 480, 560, 640];

  function Engine() {
    this.level = 4; this.SW = LEVELS[4]; this.cv = document.createElement('canvas');
    this.cx = this.cv.getContext('2d', { willReadFrequently: true });
    this.refMem = null; this.B = null;   /* 고정 격자(320칸) 기록: 덧그림·보닛 선 (해상도가 바뀌어도 유지) */ this.laneHist = new Float32Array(200);
    this.tracks = []; this.nextId = 1; this.S = 0; this.wallHist = []; this.frame = 0;
    this.caps = []; this.light = { az: 0, el: 40, direct: 0.1, under: 0.8 }; this.gray = { road: 0.55, L: 0.6, R: 0.5 };
    this.ms = 0; this.msAvg = 40; this.ema = {};
  }
  Engine.prototype.reset = function () { this.tracks = []; this.wallHist = []; this.refMem = null; this.caps = []; this.laneHist.fill(0); };
  Engine.prototype.sm = function (k, v, a) { if (v == null || !isFinite(v)) return this.ema[k]; this.ema[k] = this.ema[k] == null ? v : this.ema[k] * a + v * (1 - a); return this.ema[k]; };

  // ---------------- 카메라 기하 ----------------
  function camera(c) {
    const hor = v => { const k = dot(v, c.up); const w = v.map((x, i) => x - k * c.up[i]); const n = Math.hypot(...w) || 1; return w.map(x => x / n); };
    const fw0 = hor(c.C), rg0 = hor(c.R), ya = (c.yaw || 0) * Math.PI / 180, cy_ = Math.cos(ya), sy_ = Math.sin(ya);
    const fw = fw0.map((x, i) => x * cy_ + rg0[i] * sy_), rg = rg0.map((x, i) => x * cy_ - fw0[i] * sy_);   // 휴대폰이 차 진행 방향에서 돌아간 각 보정
    const cu = dot(c.C, c.up), ru = dot(c.R, c.up), du = dot(c.D, c.up);
    const cf = dot(c.C, fw), rf = dot(c.R, fw), df = dot(c.D, fw), cr = dot(c.C, rg), rr = dot(c.R, rg), dr = dot(c.D, rg);
    const G = { fw, rg, vw: c.vw, vh: c.vh, f: c.f, h: c.h, up: c.up, R: c.R, D: c.D, C: c.C };
    G.ground = (u, v) => { const x = (u - c.vw / 2) / c.f, y = (v - c.vh / 2) / c.f, k = cu + x * ru + y * du; if (k > -0.012) return null; const t = -c.h / k; return [t * (cr + x * rr + y * dr), t * (cf + x * rf + y * df)]; };
    G.height = (u, v, Z) => { const x = (u - c.vw / 2) / c.f, y = (v - c.vh / 2) / c.f, k = cu + x * ru + y * du, ff = cf + x * rf + y * df; return ff > 0.01 ? c.h + Z * k / ff : 99; };
    G.horizonV = u => { const x = (u - c.vw / 2) / c.f; return Math.abs(du) > 1e-4 ? c.vh / 2 - c.f * (cu + x * ru) / du : -1e9; };
    G.proj = (X, Y, Z) => { const P = [0, 1, 2].map(i => Z * fw[i] + X * rg[i] + (Y - c.h) * c.up[i]); const zc = dot(P, c.C); if (zc < 0.2) return null; return [c.vw / 2 + c.f * dot(P, c.R) / zc, c.vh / 2 + c.f * dot(P, c.D) / zc]; };
    G.rayElAz = (u, v) => { const x = (u - c.vw / 2) / c.f, y = (v - c.vh / 2) / c.f; const r = [0, 1, 2].map(i => c.C[i] + x * c.R[i] + y * c.D[i]); const n = Math.hypot(...r); return { el: Math.asin(dot(r, c.up) / n), az: Math.atan2(dot(r, rg), dot(r, fw)) }; };
    return G;
  }

  // 상자 흐림(적분 영상) - 덧그림 찾기용
  function boxBlur(src, W, H, r) {
    const I = new Float64Array((W + 1) * (H + 1));
    for (let y = 0; y < H; y++) { let s = 0; for (let x = 0; x < W; x++) { s += src[y * W + x]; I[(y + 1) * (W + 1) + x + 1] = I[y * (W + 1) + x + 1] + s; } }
    const out = new Float32Array(W * H);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(W, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(H, y + r + 1);
      out[y * W + x] = (I[y1 * (W + 1) + x1] - I[y0 * (W + 1) + x1] - I[y1 * (W + 1) + x0] + I[y0 * (W + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    }
    return out;
  }
  const median = a => { if (!a.length) return NaN; const b = Float64Array.from(a).sort(); return b[b.length >> 1]; };

  // =========================== 한 프레임 분석 ===========================
  Engine.prototype.analyze = function (video, cam, opt) {
    const t0 = performance.now(), P = MODEP[opt.mode], E = this;
    cam.yaw = this.yaw || 0; const G = camera(cam), vw = cam.vw, vh = cam.vh;
    const SW = this.SW, SH = Math.max(60, Math.round(SW * vh / vw)), s = SW / vw;
    if (this.cv.width !== SW || this.cv.height !== SH) { this.cv.width = SW; this.cv.height = SH; }
    this.cx.drawImage(video, 0, 0, SW, SH);
    const px = this.cx.getImageData(0, 0, SW, SH).data, N = SW * SH;
    const L = new Float32Array(N), Rr = new Float32Array(N), Gr = new Float32Array(N), Sat = new Float32Array(N);
    for (let i = 0, j = 0; i < N; i++, j += 4) {
      const r = px[j], g = px[j + 1], b = px[j + 2], sm = r + g + b + 1, mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      L[i] = (0.299 * r + 0.587 * g + 0.114 * b) / 2.55; Rr[i] = r / sm; Gr[i] = g / sm; Sat[i] = mx ? (mx - mn) / mx : 0;
    }
    // 해상도가 높을수록 화소 잡음이 커지므로 320칸과 같은 정도로만 살짝 흐림 (위치 정밀도는 그대로)
    const rs = Math.round(SW / 320) - 1;
    if (rs > 0) { const Lb2 = boxBlur(L, SW, SH, rs), Rb = boxBlur(Rr, SW, SH, rs), Gb = boxBlur(Gr, SW, SH, rs); L.set(Lb2); Rr.set(Rb); Gr.set(Gb); }
    this.S += opt.vMe * opt.dt; this.frame++;
    // --- 지면 표 ---
    const Zt = new Float32Array(N).fill(NaN), Xt = new Float32Array(N).fill(NaN), hzRow = new Float32Array(SW);
    for (let u = 0; u < SW; u++) hzRow[u] = G.horizonV((u + .5) / s) * s;
    const vTop = Math.max(0, Math.floor(Math.min(...hzRow)) + 1);
    for (let v = vTop; v < SH; v++) for (let u = 0; u < SW; u++) {
      if (v <= hzRow[u]) continue; const g = G.ground((u + .5) / s, (v + .5) / s); if (g) { Xt[v * SW + u] = g[0]; Zt[v * SW + u] = g[1]; }
    }
    // --- 고정 격자(320칸) 기록 ---
    const BW = 320, BH = Math.round(BW * vh / vw), BN = BW * BH, kb = SW / BW;
    if (!this.B || this.B.W !== BW || this.B.H !== BH) {
      this.B = { W: BW, H: BH, hud: new Float32Array(BN), mean: new Float32Array(BN), hood: new Float32Array(BW).fill(BH - 1), n: 0, hoodSet: false };
      if (opt.mode === 'car') for (let u = 0; u < BW; u++) { let v = BH - 1; for (; v > 0; v--) { const g = G.ground((u + .5) * vw / BW, (v + .5) * vh / BH); if (g && g[1] > 4.5) break; } this.B.hood[u] = v; }   // 처음엔 대략(땅 4.5 m 줄)
    }
    const B = this.B, Lb = new Float32Array(BN);
    for (let v = 0; v < BH; v++) for (let u = 0; u < BW; u++) Lb[v * BW + u] = L[Math.min(SH - 1, Math.floor((v + .5) * SH / BH)) * SW + Math.min(SW - 1, Math.floor((u + .5) * kb))];
    const blurB = boxBlur(Lb, BW, BH, 6);
    for (let i = 0; i < BN; i++) { B.hud[i] = B.hud[i] * 0.97 + (Lb[i] - blurB[i]) * 0.03; B.mean[i] = B.n ? B.mean[i] * 0.97 + Lb[i] * 0.03 : Lb[i]; }
    B.n++;
    // 움직이지 않는 덧그림(HUD 글자) = 늘 주변보다 밝게 남는 칸
    const hud = new Uint8Array(N);
    if (B.n > 40) for (let v = 0; v < SH; v++) { const vb = Math.min(BH - 1, Math.floor(v * BH / SH)); for (let u = 0; u < SW; u++) {
      const ub = Math.min(BW - 1, Math.floor(u / kb)); let m = 0; for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) { const k = (vb + a) * BW + ub + c; if (k >= 0 && k < BN && B.hud[k] > m) m = B.hud[k]; } if (m > 7) hud[v * SW + u] = 1; } }
    // 보닛·대시보드 선 = 6 m 안쪽 띠에서 '시간이 지나도 그대로인 가로 경계' 중 가장 위 (노면 선은 움직여서 흐려짐)
    if (opt.mode === 'car' && opt.vMe > 2 && B.n > 15 && B.n % 5 === 0) {
      const raw = new Float32Array(BW);
      for (let u = 0; u < BW; u++) {
        let best = BH - 1;
        for (let v = BH - 3; v > 2; v--) {
          const g = G.ground((u + .5) * vw / BW, (v + .5) * vh / BH); if (g && g[1] > 6) break;
          if (Math.abs(B.mean[v * BW + u] - B.mean[(v + 2) * BW + u]) > 5) best = v;
        }
        raw[u] = best;
      }
      for (let u = 0; u < BW; u++) { const w = []; for (let k = -6; k <= 6; k++) w.push(raw[Math.min(BW - 1, Math.max(0, u + k))]); w.sort((a, b) => a - b); B.hood[u] = !B.hoodSet ? w[6] : B.hood[u] * 0.7 + w[6] * 0.3; } B.hoodSet = true;
    }
    const hoodV = u => Math.min(SH - 1, Math.floor(B.hood[Math.min(BW - 1, Math.floor(u / kb))] * SH / BH) - 2);
    const blur = boxBlur(L, SW, SH, Math.max(4, Math.round(SW / 40)));
    // --- 차선: 흰 선 화소를 땅에 투영 → 좌우 분포 봉우리 ---
    const prevBox = this.tracks.filter(t => t.kind === 'stand').map(t => [t.box[0] * s - 4, t.box[1] * s, t.box[2] * s + 4, t.box[3] * s + 4]);
    const inBox = (u, v) => prevBox.some(b => u > b[0] && u < b[2] && v > b[1] && v < b[3]);
    const hist = new Float32Array(200);
    for (let v = vTop; v < SH; v += 2) for (let u = 2; u < SW - 2; u += 1) {
      const i = v * SW + u; if (hud[i] || isNaN(Zt[i]) || Zt[i] < 5 || Zt[i] > 30 || inBox(u, v)) continue;
      if (L[i] - blur[i] > 12 && Sat[i] < 0.2 && L[i] > 40) { const k = Math.floor((Xt[i] + 8) / 0.1); if (k >= 0 && k < 200) hist[k]++; }
    }
    // 휴대폰이 돌아간 각: 흰 선 점들의 '좌우 위치 - 앞거리×tan(각)' 분포가 가장 뾰족해지는 각 (10프레임마다)
    if (opt.mode === 'car' && this.frame % 10 === 0) {
      const pts = [];
      for (let v = vTop; v < SH; v += 2) for (let u = 2; u < SW - 2; u += 2) { const i = v * SW + u; if (hud[i] || isNaN(Zt[i]) || Zt[i] < 6 || Zt[i] > 30 || inBox(u, v)) continue; if (L[i] - blur[i] > 12 && Sat[i] < 0.2 && L[i] > 40) pts.push([Xt[i], Zt[i]]); }
      if (pts.length > 60) {
        let bestA = 0, bestS = -1;
        for (let a = -5; a <= 5.001; a += 0.25) { const ta = Math.tan(a * Math.PI / 180), h2 = new Float32Array(240); for (const [x, z] of pts) { const k = Math.floor((x - z * ta + 12) / 0.1); if (k >= 0 && k < 240) h2[k]++; }
          const top = Array.from(h2).sort((p, q) => q - p); const sc = top[0] + top[1] + top[2] + top[3]; if (sc > bestS) { bestS = sc; bestA = a; } }
        this.yaw = (this.yaw || 0) * 0.7 + ((this.yaw || 0) + bestA) * 0.3;          // 지금 보정에 더해 조금씩
      }
    }
    for (let k = 0; k < 200; k++) this.laneHist[k] = this.laneHist[k] * 0.93 + hist[k];   // 차선은 오래 기억 (덜 흔들림)
    const lanes = []; let hmax = 0; for (let k = 0; k < 200; k++) hmax = Math.max(hmax, this.laneHist[k]);
    for (let k = 3; k < 197; k++) {
      let ok = true; for (let d = -3; d <= 3; d++) if (this.laneHist[k + d] > this.laneHist[k]) ok = false;
      if (ok && this.laneHist[k] > 0.25 * hmax && hmax > 20) { const x = k * 0.1 - 8 + 0.05; if (!lanes.length || x - lanes[lanes.length - 1] > 1.2) lanes.push(+x.toFixed(2)); }
    }
    let myL = -P.myHalf, myR = P.myHalf;
    if (opt.mode === 'car') { const l = lanes.filter(x => x < 0.35), r = lanes.filter(x => x > 0.35); if (l.length) myL = Math.max(...l); if (r.length) myR = Math.min(...r); if (myR - myL > 5 || myR - myL < 2.4) { myL = -P.myHalf; myR = P.myHalf; } }
    const eL = lanes.length ? Math.min(...lanes, myL) : myL - 3.5, eR = lanes.length ? Math.max(...lanes, myR) : myR + 3.5;
    // --- 기준 노면: 세 곳 중 지난 노면 색과 가장 비슷한 곳 (장애물이 가려도) ---
    const zA = P.start * 2.5, zB = P.start * 5.3, cands = [];
    for (const xc of [(myL + myR) / 2, myL - 1.8, myR + 1.8]) {
      const Ls = [], Rs = [], Gs = [];
      for (let v = vTop; v < SH; v++) for (let u = 0; u < SW; u++) { const i = v * SW + u, z = Zt[i]; if (isNaN(z) || hud[i] || z < zA || z > zB || Math.abs(Xt[i] - xc) > 1.0) continue; Ls.push(L[i]); Rs.push(Rr[i]); Gs.push(Gr[i]); }
      if (Ls.length < 12) continue; const lm = median(Ls); cands.push([lm, median(Rs), median(Gs), median(Ls.map(x => Math.abs(x - lm))) * 1.48]);
    }
    if (!cands.length) { this.finish(t0); return null; }
    const best = this.refMem ? cands.reduce((a, b) => (Math.abs(b[0] - E.refMem[0]) / 10 + b[3] / 10 < Math.abs(a[0] - E.refMem[0]) / 10 + a[3] / 10 ? b : a)) : cands.reduce((a, b) => b[3] < a[3] ? b : a);
    if (this.refMem && Math.abs(best[0] - this.refMem[0]) > 12) this.refMem = this.refMem.map((m, k) => m * 0.97 + best[k] * 0.03);
    else this.refMem = this.refMem ? this.refMem.map((m, k) => m * 0.8 + best[k] * 0.2) : best.slice();
    const [refL, refR, refG, mad] = this.refMem, TH = Math.max(9 * opt.sens, 3 * mad), TC = 0.03 * opt.sens;
    const dAny = new Uint8Array(N), dStart = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const d = Math.abs(L[i] - refL) > TH || Math.hypot(Rr[i] - refR, Gr[i] - refG) > TC;
      dAny[i] = d; dStart[i] = d && !(L[i] > refL + TH && Sat[i] < 0.15);       // 흰 차선은 시작점에서만 제외
    }
    // --- 세로줄: 아래→위로 첫 '노면 아닌 곳' + 그 구간이 솟은 높이 ---
    const kr = Math.max(1, Math.round(SW / 320)), RUN = 3 * kr, GAP = kr;       // 320칸 기준 규칙을 해상도에 맞춤
    const cols = [];
    for (let u = 0; u < SW; u++) {
      let run = 0;
      for (let v = hoodV(u); v > hzRow[u]; v--) {
        const i = v * SW + u, z = Zt[i]; if (isNaN(z)) break; if (z < P.start) continue; if (z > P.zmax) break;
        if (hud[i]) continue;
        run = dStart[i] ? run + 1 : 0;
        if (run >= RUN) {
          const vb = Math.min(SH - 1, v + RUN), ib = vb * SW + u; if (isNaN(Zt[ib])) break;
          const Z = Zt[ib], X = Xt[ib]; let vr = v + RUN - 1, gap = 0;
          for (let w = v + 1; w > 1; w--) { if (dAny[w * SW + u]) { vr = w; gap = 0; } else if (++gap > GAP) break; if (G.height((u + .5) / s, w / s, Z) > 4.5) break; }
          const hr = G.height((u + .5) / s, vr / s, Z);
          if (hr < P.minTall) { v = vr; run = 0; continue; }                     // 도로와 같은 면(그림자·자국·HUD) → 건너뛰고 위로 계속
          cols.push({ u, X, Z, vb, vr, hr }); break;
        }
      }
    }
    // --- ① 도로와 같은 면(거의 솟지 않음) → 버림 / 벽 / 물체 후보 ---
    const tall = cols.filter(c => c.hr >= P.minTall);
    const wallPts = tall.filter(c => c.X < eL - 0.2 || c.X > eR + 0.2);
    const objCols = tall.filter(c => c.X >= eL - 0.2 && c.X <= eR + 0.2 && c.Z >= P.objStart);
    // --- 묶기 ---
    const gapU = Math.max(2, Math.round(2 * SW / 320)), minC = Math.max(3, Math.round(4 * SW / 320));
    const groups = []; let cur = [];
    for (const c of objCols) {
      if (cur.length && c.u - cur[cur.length - 1].u <= gapU && Math.abs(c.Z - cur[cur.length - 1].Z) < Math.max(1.5, 0.15 * c.Z)) cur.push(c);
      else { if (cur.length >= minC) groups.push(cur); cur = [c]; }
    }
    if (cur.length >= minC) groups.push(cur);
    let dets = groups.map(g => {
      const Zs = g.map(c => c.Z).sort((a, b) => a - b), Z = Zs[Math.floor(Zs.length / 5)];
      const X0 = Math.min(...g.map(c => c.X)), X1 = Math.max(...g.map(c => c.X)), H = Math.min(4, Math.max(0.3, median(g.map(c => c.hr))));
      const u0 = g[0].u / s, u1 = (g[g.length - 1].u + 1) / s, vb = Math.max(...g.map(c => c.vb)) / s, vt = median(g.map(c => c.vr)) / s;
      const uc = (g[0].u + g[g.length - 1].u) / 2, above = median(g.map(c => c.vr)) < hzRow[Math.round(uc)] - 1;
      const gt = above ? null : G.ground((u0 + u1) / 2, vt);
      return { Z, X0, X1, H, box: [u0, vt, u1, vb], above, Zt: gt ? gt[1] : null };
    });
    // --- ② 붙은 그림자 지우기 + 조각 합치기 ---
    dets = dets.filter(a => !dets.some(b => b !== a && Math.max(b.box[0] - a.box[2], a.box[0] - b.box[2]) < 0.03 * vw && Math.abs(a.Z - b.Z) < 2.5 && (a.box[3] - a.box[1]) < 0.35 * (b.box[3] - b.box[1])));
    const merged = [];
    for (const d of dets.sort((a, b) => a.box[0] - b.box[0])) {
      const p = merged[merged.length - 1];
      if (p && d.box[0] - p.box[2] < 0.03 * vw && (Math.abs(d.Z - p.Z) < 2.5 || (d.above && p.above && Math.abs(d.Z - p.Z) < 0.3 * Math.min(d.Z, p.Z)))) {
        p.X0 = Math.min(p.X0, d.X0); p.X1 = Math.max(p.X1, d.X1); p.Z = Math.min(p.Z, d.Z); p.H = Math.max(p.H, d.H); p.above = p.above || d.above;
        p.box = [Math.min(p.box[0], d.box[0]), Math.min(p.box[1], d.box[1]), Math.max(p.box[2], d.box[2]), Math.max(p.box[3], d.box[3])];
      } else merged.push(d);
    }
    // --- 추적 + 시간 판정 ---
    for (const t of this.tracks) t.miss++;
    for (const d of merged) {
      const xc = (d.X0 + d.X1) / 2;
      let m = null, bd = 1e9;
      for (const t of this.tracks) { if (t.miss === 0) continue; const dz = Math.abs(t.Z - d.Z), dx = Math.abs((t.X0 + t.X1) / 2 - xc); if (dz < Math.max(3, 0.15 * d.Z) && dx < 1.2 && dz < bd) { bd = dz; m = t; } }
      if (m) { for (const k of ['Z', 'X0', 'X1', 'H']) m[k] = m[k] * 0.6 + d[k] * 0.4; m.box = d.box; m.above = d.above; m.age++; m.miss = 0; m.hist.push([this.S, d.Z, d.Zt, xc]); if (m.hist.length > 15) m.hist.shift(); }
      else this.tracks.push(Object.assign(d, { id: this.nextId++, age: 1, miss: 0, hist: [[this.S, d.Z, d.Zt, xc]], kind: '?', yaw: 0, ab: 0 }));
    }
    this.tracks = this.tracks.filter(t => t.miss <= 3);
    const fit = (xs, ys) => { const n = xs.length, mx = xs.reduce((a, b) => a + b) / n, my = ys.reduce((a, b) => a + b) / n; let nu = 0, de = 0; for (let k = 0; k < n; k++) { nu += (xs[k] - mx) * (ys[k] - my); de += (xs[k] - mx) ** 2; } return de > 1e-9 ? nu / de : 0; };
    for (const t of this.tracks) {
      if (t.miss) continue;
      t.ab = t.ab * 0.7 + (t.above ? 0.3 : 0);
      const Hh = t.hist, Sx = Hh.map(q => q[0]), span = Sx.length ? Sx[Sx.length - 1] - Sx[0] : 0;
      if (t.ab > 0.6) { t.kind = 'stand'; }
      if (Hh.length >= 5 && span > 2.0) {
        const sb = fit(Sx, Hh.map(q => q[1]));                                  // 내가 1 m 갈 때 다가오는 양 (도로에 고정이면 -1)
        if (Math.abs(sb + 1) > 0.35) t.kind = 'stand';                           // 스스로 움직임
        else {
          const T = Hh.filter(q => q[2] != null);
          if (T.length >= 5) { const r = fit(T.map(q => q[0]), T.map(q => q[2])) / sb; if (r > 1.45) t.kind = 'stand'; else if (r < 1.2) t.kind = 'flat'; }
        }
      } else if (opt.vMe < 0.5 && t.age > 6 && t.H >= 0.5) t.kind = 'stand';       // 멈춰 있을 때는 높이로
      // 방향: 땅 기준으로 3 m 넘게 움직였으면 움직이는 방향
      if (Hh.length >= 8) { const zw = Hh.map(q => q[0] + q[1]); if (zw[zw.length - 1] - zw[0] > 3) t.yaw = Math.max(-45, Math.min(45, Math.atan(fit(zw, Hh.map(q => q[3]))) * 180 / Math.PI)); else t.yaw = 0; }
    }
    // --- 경고: 서 있고, 내 차로와 겹치고, 속도×경고시간 안 ---
    const warnD = opt.vMe * opt.sec; let warn = null;
    const objs = [];
    for (const t of this.tracks) {
      if (t.miss || t.kind !== 'stand' || t.Z > P.zmax) continue;                 // 도로와 같은 면·판정 중은 표시도 안 함
      const inlane = Math.min(t.X1, myR) - Math.max(t.X0, myL) >= P.overlap;
      const st = inlane && t.H >= 0.3 && t.age >= P.age && warnD > 0.5 && t.Z < warnD ? 2 : (inlane ? 1 : 0);
      if (st === 2 && (warn == null || t.Z < warn)) warn = t.Z;
      objs.push({ id: t.id, X: (t.X0 + t.X1) / 2, Z: t.Z, W: Math.max(0.3, t.X1 - t.X0), H: t.H, yaw: t.yaw, st, box: t.box });
    }
    // --- 벽: 땅에 고정해 최근 8프레임 합침 → 1.5 m 칸 중앙값 ---
    this.wallHist = this.wallHist.filter(q => q[3] > this.frame - 8).concat(wallPts.map(c => [c.X, c.Z + this.S, c.hr, this.frame]));
    const walls = { L: [], R: [] };
    for (const [side, key] of [[-1, 'L'], [1, 'R']]) {
      const pts = this.wallHist.filter(q => Math.sign(q[0]) === side).map(q => [q[0], q[1] - this.S, q[2]]).filter(q => q[1] > P.start && q[1] <= P.zmax);
      let line = [];
      for (let z0 = P.start; z0 < P.zmax; z0 += 1.5) { const q = pts.filter(p => p[1] >= z0 && p[1] < z0 + 1.5); if (q.length >= 3) line.push([median(q.map(p => p[0])), z0 + 0.75, median(q.map(p => p[2]))]); }
      if (line.length >= 3) {
        const xs = line.map(p => p[0]); line = line.filter((p, k) => Math.abs(p[0] - median(xs.slice(Math.max(0, k - 2), k + 3))) < 1 + 0.02 * p[1]);
        const hm = median(line.map(p => p[2])); line = line.map(p => [p[0], p[1], Math.max(0.7 * hm, Math.min(1.3 * hm, Math.min(4, p[2])))]);
      }
      walls[key] = line;
    }
    // --- 화면 속 광원·면 밝기 (10프레임마다) / 나무 구 조각 ---
    if (this.frame % 10 === 1) { this.measureLight(L, SW, SH, s, G, objs, myL, myR, vTop, hzRow, Zt); if (opt.mode === 'car') this.makeCaps(L, Sat, SW, SH, s, G, hzRow, walls, objs); }
    this.finish(t0);
    this.lastCols = cols; this.diag = { yaw: +(this.yaw || 0).toFixed(2), cols: cols.length, tall: tall.length, objCols: objCols.length, groups: groups.length, dets: merged.length, tracks: this.tracks.length, TH };
    return { objs, walls, lanes, myL, myR, warn, warnD, S: this.S, caps: this.caps, light: this.light, gray: this.gray, SW, G };
  };

  Engine.prototype.measureLight = function (L, SW, SH, s, G, objs, myL, myR, vTop, hzRow, Zt) {
    // 하늘: 위쪽 띠에서 가장 밝은 방향
    const top = Math.max(4, Math.floor(Math.min(...hzRow)) - Math.round(SH * 0.15));
    if (top > 6) {
      let bu = 0, bv = -1; const nb = 10, bw = SW / nb;
      for (let k = 0; k < nb; k++) { const a = []; for (let v = 2; v < top; v += 2) for (let u = Math.floor(k * bw); u < (k + 1) * bw; u += 2) a.push(L[v * SW + u]); a.sort((x, y) => x - y); const p = a[Math.floor(a.length * 0.9)] || 0; if (p > bv) { bv = p; bu = (k + 0.5) * bw; } }
      const r = G.rayElAz(bu / s, top / 2 / s); this.light.az = this.sm('az', r.az * 180 / Math.PI, 0.9);
    }
    // 노면 밝기, 차 밑·옆 어두움
    const road = [], roadM = [];
    for (let v = vTop; v < SH; v += 2) for (let u = 0; u < SW; u += 2) { const z = Zt[v * SW + u]; if (z > 6 && z < 20) road.push(L[v * SW + u]); }
    if (road.length < 20) return;
    road.sort((a, b) => a - b); const rP = road[Math.floor(road.length * 0.7)], rM = road[road.length >> 1];
    const sides = [], unders = [];
    for (const o of objs) {
      const u0 = Math.floor(o.box[0] * s), u1 = Math.floor(o.box[2] * s), vb = Math.min(SH - 2, Math.floor(o.box[3] * s)), w = u1 - u0; if (w < 4) continue;
      const g = Math.max(2, w >> 2), area = (a, b) => { const q = []; for (let v = vb - 3; v <= vb + 1; v++) for (let u = Math.max(0, a); u < Math.min(SW, b); u++) q.push(L[v * SW + u]); return q.length ? median(q) : null; };
      const near = (a, b) => objs.some(p => p !== o && b > p.box[0] * s - w && a < p.box[2] * s + w);
      const vals = [[u0 - g - (w >> 1), u0 - g], [u1 + g, u1 + g + (w >> 1)]].filter(r => !near(...r)).map(r => area(...r)).filter(x => x != null);
      if (vals.length) sides.push(Math.min(...vals) / rM);
      const un = area(u0, u1); if (un != null) unders.push(un / rM);
    }
    const side = this.sm('side', sides.length ? median(sides) : null, 0.85) ?? 1, under = this.sm('under', unders.length ? median(unders) : null, 0.85) ?? 0.8;
    this.light.direct = Math.max(0, Math.min(1, (1 - side) / 0.45)); this.light.under = under;
    this.gray.road = this.sm('road', rP / 100, 0.85);
  };

  Engine.prototype.makeCaps = function (L, Sat, SW, SH, s, G, hzRow, walls, objs) {
    // 하늘이 아닌 곳마다 구 조각 (길 바깥으로 2~5 m 간격의 나무 줄 중 처음 닿는 곳), 땅에 고정
    const topL = []; for (let u = 0; u < SW; u += 2) topL.push(L[2 * SW + u]); topL.sort((a, b) => a - b); const skyL = topL[topL.length >> 1];
    if (skyL < 45) { this.caps = []; return; }                                     // 터널·밤: 하늘 없음
    const sky = new Uint8Array(SW * SH);
    for (let u = 0; u < SW; u++) for (let v = 0; v < SH; v++) { const i = v * SW + u; if (L[i] > skyL - 16 && Sat[i] < 0.25) sky[i] = 1; else break; }
    const wl = walls.L.length ? median(walls.L.map(p => p[0])) : -6, wr = walls.R.length ? median(walls.R.map(p => p[0])) : 7, tn = Math.tan(30 * Math.PI / 180);
    const caps = [], step = Math.max(6, Math.round(SW / 60));
    for (let v = 2; v < SH; v += step) for (let u = 0; u < SW; u += step) {
      const uu = Math.min(SW - 1, u + ((Math.random() * step) | 0) - (step >> 1)), vv = Math.min(SH - 1, v + ((Math.random() * step) | 0) - (step >> 1));
      if (uu < 0 || vv < 0 || sky[vv * SW + uu] || vv > hzRow[uu] + 2) continue;
      if (objs.some(o => uu / s > o.box[0] && uu / s < o.box[2] && vv / s > o.box[1] - 20 && vv / s < o.box[3])) continue;
      const r = G.rayElAz(uu / s, vv / s), x = Math.sin(r.az) * Math.cos(r.el), y = Math.sin(r.el), z = Math.cos(r.az) * Math.cos(r.el);
      const side = x < 0 ? -1 : 1, x0 = side < 0 ? wl - 0.5 : wr + 1.0; if (side * x < 1e-3) continue;
      let d = 1 + 2.5 * Math.random(), P = null;
      while (d < 45) { const X = x0 + side * d, t = X / x, Y = G.h + t * y, Z = t * z, gy = d * tn; if (Z > 50) break; if (Y < gy) { P = [X, gy, Z]; break; } if (Y <= gy + 12 * (0.75 + 0.25 * Math.random())) { P = [X, Y, Z]; break; } d += 2 + 3 * Math.random(); }
      if (!P || P[2] < 2) continue;
      const rad = Math.max(0.5, 0.85 * step / s * P[2] / G.f * (0.85 + 0.4 * Math.random()));
      caps.push([P[0], P[1] - rad * 0.3, P[2] + this.S, rad, L[vv * SW + uu] / 100]);
    }
    this.caps = caps;
  };

  // 처리 시간에 맞춰 분석 해상도 조절 (목표 한 장 55 ms 안)
  Engine.prototype.finish = function (t0) {
    this.ms = performance.now() - t0; this.msAvg = this.msAvg * 0.9 + this.ms * 0.1;
    if (this.frame % 90 === 0) {                                                   // 3초에 한 번까지만 바꿈
      if (this.msAvg > 60 && this.level > 0) { this.level--; this.SW = LEVELS[this.level]; }
      else if (this.msAvg < 30 && this.level < LEVELS.length - 1) { this.level++; this.SW = LEVELS[this.level]; }
    }
  };
  window.FwEngine = Engine;
})();
