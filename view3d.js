// ================= 실시간 3D 보기 =================
// 매 프레임: 바닥·내 길·경고선·차량 상자·장애물/벽 판
// 5프레임마다: 하늘 경계선 → 구 조각(산·언덕·건물 덩어리)
// 외부 라이브러리 없이 Canvas 2D로 면을 먼 것부터 칠함(화가 알고리즘) → 오프라인·저사양에서도 빠름
(function () {
  'use strict';
  const V = (x, y, z) => [x, y, z];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = a => { const n = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
  const SUN = norm([-0.45, 0.8, -0.4]);              // 빛 방향(왼쪽 뒤 위)
  const AMB = 0.42, DIF = 0.58;

  // 물체 종류별 길이(m, 앞뒤 깊이)
  const DEPTH = { person: 0.4, bicycle: 1.7, motorcycle: 2.0, car: 4.5, bus: 11, truck: 7.5 };

  // 반구 면(경도 10 × 위도 4)
  const HEMI = (() => {
    const out = [], NL = 10, NA = 4;
    for (let i = 0; i < NL; i++) for (let j = 0; j < NA; j++) {
      const a0 = i / NL * 2 * Math.PI, a1 = (i + 1) / NL * 2 * Math.PI, e0 = j / NA * Math.PI / 2, e1 = (j + 1) / NA * Math.PI / 2;
      const P = (a, e) => [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)];
      const q = j === NA - 1 ? [P(a0, e0), P(a1, e0), P(a0, e1)] : [P(a0, e0), P(a1, e0), P(a1, e1), P(a0, e1)];
      const am = (a0 + a1) / 2, em = (e0 + e1) / 2;
      out.push({ q, n: P(am, em) });
    }
    return out;
  })();

  // y < 0(땅 밑) 부분 잘라내기
  function clipY(poly) {
    const out = [];
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k], b = poly[(k + 1) % poly.length];
      if (a[1] >= 0) out.push(a);
      if ((a[1] >= 0) !== (b[1] >= 0)) { const t = -a[1] / (b[1] - a[1]); out.push([a[0] + t * (b[0] - a[0]), 0, a[2] + t * (b[2] - a[2])]); }
    }
    return out.length >= 3 ? out : null;
  }
  // 볼록 껍질(그림자용)
  function hull(pts) {
    const p = pts.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [], hi = [];
    for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (const q of p.reverse()) { while (hi.length >= 2 && cr(hi[hi.length - 2], hi[hi.length - 1], q) <= 0) hi.pop(); hi.push(q); }
    return lo.slice(0, -1).concat(hi.slice(0, -1));
  }

  // ----- 하늘 경계선 → 구 조각 -----
  const sky = document.createElement('canvas'), sctx = sky.getContext('2d', { willReadFrequently: true });
  let caps = [], capFrame = 0;
  function updateCaps(S) {
    const { video, vw, vh, ray, mode } = S;
    if (mode !== 'car' || !ray) { caps = []; return; }
    const SW = 96, SH = Math.max(32, Math.round(SW * vh / vw));
    if (sky.width !== SW || sky.height !== SH) { sky.width = SW; sky.height = SH; }
    sctx.drawImage(video, 0, 0, SW, SH);
    const px = sctx.getImageData(0, 0, SW, SH).data;
    const L = i => 0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2];
    // 하늘 기준 밝기: 위쪽 3줄의 중앙값
    const top = []; for (let v = 0; v < 3; v++) for (let u = 0; u < SW; u++) top.push(L((v * SW + u) * 4));
    top.sort((a, b) => a - b); const skyL = top[top.length >> 1];
    if (skyL < 110) { caps = []; return; }                   // 터널·밤: 하늘이 없으면 만들지 않음
    const line = new Float32Array(SW);
    for (let u = 0; u < SW; u++) {
      let v = 0; for (; v < SH; v++) { if (L((v * SW + u) * 4) < skyL - 38) break; }
      line[u] = v;
    }
    // 가로 중앙값 거르기(전봇대·가로등 같은 가는 선 제거)
    const sm = new Float32Array(SW);
    for (let u = 0; u < SW; u++) { const w = []; for (let k = -3; k <= 3; k++) w.push(line[Math.min(SW - 1, Math.max(0, u + k))]); w.sort((a, b) => a - b); sm[u] = w[3]; }
    const N = 32, out = [];
    for (let k = 0; k < N; k++) {
      const u = (k + 0.5) / N * SW, v = sm[Math.floor(u)];
      if (v >= SH - 1) continue;
      const r = ray((u / SW) * vw, (v / SH) * vh); if (!r) continue;
      if (r.el < 0.4 * Math.PI / 180) continue;               // 지평선 근처·아래는 건너뜀
      const xn = Math.abs(u / SW - 0.5) * 2;                   // 0=가운데, 1=끝
      const D = 120 + 700 * Math.pow(1 - xn, 1.6);             // 가운데는 멀리, 양 끝은 가까이 (도로 옆 산)
      const X = D * Math.sin(r.az), Z = D * Math.cos(r.az);
      const edge = Math.abs(X) - 9;                             // 도로를 덮지 않게
      const rad = Math.max(3, Math.min(0.28 * D, edge));
      const ytop = S.h + D * Math.tan(r.el);
      out.push([X, ytop - rad, Z, rad]);
    }
    // 앞 결과와 섞어 덜 흔들리게
    caps = (caps.length === out.length) ? out.map((c, i) => c.map((v, j) => caps[i][j] * 0.7 + v * 0.3)) : out;
  }

  // ----- 카메라 -----
  function makeCam(pos, target, W, H, fovDeg) {
    const f3 = norm(sub(target, pos)), r = norm(cross([0, 1, 0], f3)), u = cross(f3, r);
    return { pos, f3, r, u, W, H, f: (W / 2) / Math.tan(fovDeg * Math.PI / 360) };
  }
  const toCam = (c, p) => { const d = sub(p, c.pos); return [dot(d, c.r), dot(d, c.u), dot(d, c.f3)]; };
  function clipNear(poly, zn) {
    const out = [];
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k], b = poly[(k + 1) % poly.length];
      if (a[2] >= zn) out.push(a);
      if ((a[2] >= zn) !== (b[2] >= zn)) { const t = (zn - a[2]) / (b[2] - a[2]); out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), zn]); }
    }
    return out;
  }

  // ----- 면 모으기 -----
  function shade(rgb, n) { const k = AMB + DIF * Math.max(0, dot(n, SUN)); return `rgb(${rgb[0] * k | 0},${rgb[1] * k | 0},${rgb[2] * k | 0})`; }
  function boxFaces(F, x0, x1, z0, z1, hgt, rgb, tag) {
    const p = (x, y, z) => [x, y, z];
    F.push({ q: [p(x0, hgt, z0), p(x1, hgt, z0), p(x1, hgt, z1), p(x0, hgt, z1)], n: [0, 1, 0], rgb, tag });
    F.push({ q: [p(x0, 0, z0), p(x1, 0, z0), p(x1, hgt, z0), p(x0, hgt, z0)], n: [0, 0, -1], rgb, tag });
    F.push({ q: [p(x1, 0, z1), p(x0, 0, z1), p(x0, hgt, z1), p(x1, hgt, z1)], n: [0, 0, 1], rgb, tag });
    F.push({ q: [p(x0, 0, z1), p(x0, 0, z0), p(x0, hgt, z0), p(x0, hgt, z1)], n: [-1, 0, 0], rgb, tag });
    F.push({ q: [p(x1, 0, z0), p(x1, 0, z1), p(x1, hgt, z1), p(x1, hgt, z0)], n: [1, 0, 0], rgb, tag });
  }
  function shadow(G, x0, x1, z0, z1, hgt) {
    const dx = -SUN[0] / SUN[1] * hgt, dz = -SUN[2] / SUN[1] * hgt;
    const pts = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    const h = hull(pts.concat(pts.map(q => [q[0] + dx, q[1] + dz])));
    G.push({ q: h.map(q => [q[0], 0.01, q[1]]), fill: 'rgba(0,0,0,.28)' });
  }

  let travel = 0, lastT = 0;
  function render(cv, S) {
    const ctx = cv.getContext('2d');
    const W = cv.width, H = cv.height;
    const now = performance.now(); const dt = lastT ? Math.min(0.3, (now - lastT) / 1000) : 0; lastT = now;
    travel += (S.vMe || 0) * dt;
    if (++capFrame % 5 === 1) updateCaps(S);

    const car = S.mode === 'car';
    const cam = car ? makeCam(V(0.3, 7.5, -13), V(0.3, 0, 22), W, H, 58)
                    : makeCam(V(0, 3.2, -4.5), V(0, 0, 6), W, H, 62);
    const half = S.half, farZ = car ? 160 : 40;

    // 하늘
    const gr = ctx.createLinearGradient(0, 0, 0, H * 0.45);
    gr.addColorStop(0, '#c9cfd6'); gr.addColorStop(1, '#e4e7ea');
    ctx.fillStyle = gr; ctx.fillRect(0, 0, W, H);

    // 바닥 층(순서대로 칠함, 정렬 안 함)
    const G = [];
    G.push({ q: [[-200, 0, -30], [200, 0, -30], [200, 0, farZ * 2], [-200, 0, farZ * 2]], fill: '#7d8288' });
    G.push({ q: [[-half - 0.15, 0.005, -30], [half + 0.15, 0.005, -30], [half + 0.15, 0.005, farZ], [-half - 0.15, 0.005, farZ]], fill: '#9a9fa5' });
    // 내 길 경계: 진행 속도만큼 움직이는 점선
    const dash = car ? 3 : 0.6, gap = car ? 6 : 0.6, per = dash + gap, off = travel % per;
    for (const X of [-half, half]) for (let z = -off - per; z < farZ; z += per) {
      const z0 = Math.max(z, -30), z1 = z + dash; if (z1 < -30) continue;
      G.push({ q: [[X - 0.08, 0.01, z0], [X + 0.08, 0.01, z0], [X + 0.08, 0.01, z1], [X - 0.08, 0.01, z1]], fill: '#f2f2f2' });
    }
    // 거리 눈금
    const ticks = car ? [10, 20, 40, 80] : [2, 5, 10, 20];
    for (const Z of ticks) G.push({ q: [[-half * 1.6, 0.012, Z - 0.05], [half * 1.6, 0.012, Z - 0.05], [half * 1.6, 0.012, Z + 0.05], [-half * 1.6, 0.012, Z + 0.05]], fill: 'rgba(255,255,255,.55)', label: `${Z} m`, at: [half * 1.6 + 0.3, 0, Z] });
    // 경고 거리(속도 × 경고 시간) - 노란 띠
    const wd = Math.max(S.warnDist, S.minDist);
    G.push({ q: [[-half * 2, 0.015, wd - 0.12], [half * 2, 0.015, wd - 0.12], [half * 2, 0.015, wd + 0.12], [-half * 2, 0.015, wd + 0.12]], fill: '#ffd400', label: `경고 ${wd.toFixed(1)} m`, at: [-half * 2 - 0.3, 0, wd], left: true });

    // 세운 면들(정렬해서 칠함)
    const F = [];
    for (const c of caps) for (const h of HEMI) {
      const q = clipY(h.q.map(p => [p[0] * c[3] + c[0], p[1] * c[3] + c[1], p[2] * c[3] + c[2]]));
      if (q) F.push({ q, n: h.n, rgb: [96, 104, 98], tag: 'cap' });
    }
    // 내 차 / 나
    if (car) { boxFaces(F, -0.6, 1.3, -3.0, 1.6, 1.45, [70, 130, 230], 'me'); shadow(G, -0.6, 1.3, -3.0, 1.6, 1.45); }
    else { boxFaces(F, -0.25, 0.25, -0.15, 0.15, 1.7, [70, 130, 230], 'me'); shadow(G, -0.25, 0.25, -0.15, 0.15, 1.7); }
    // 차량·사람 상자
    const labels = [];
    for (const t of S.objs) {
      const sz = S.SIZE[t.cls]; if (!sz) continue;
      const X = t.X, d = t.dist, dep = DEPTH[t.cls] || 2;
      const rgb = t.lvl > 0 ? [235, 55, 50] : (t.ahead ? [240, 200, 40] : [150, 160, 170]);
      boxFaces(F, X - sz.w / 2, X + sz.w / 2, d, d + dep, sz.h, rgb, 'obj');
      shadow(G, X - sz.w / 2, X + sz.w / 2, d, d + dep, sz.h);
      labels.push({ at: [X, sz.h + 0.3, d], text: `${sz.name} ${d.toFixed(1)}m`, col: t.lvl > 0 ? '#ff3b3b' : (t.ahead ? '#ffd400' : '#fff') });
    }
    // 장애물·벽 판 (열마다 찾은 바닥 경계를 이어 세움)
    const wallH = car ? 1.0 : 0.8;
    for (const s of S.segs) {
      const pts = s.pts; if (pts.length < 2) continue;
      const rgb = s.kind === 'obstacle' ? (s.lvl > 0 ? [235, 55, 50] : [240, 200, 40]) : (s.kind === 'wall' ? [255, 150, 40] : [80, 190, 240]);
      for (let k = 0; k < pts.length - 1; k++) {
        const a = pts[k], b = pts[k + 1];
        if (Math.hypot(a[0] - b[0], a[1] - b[1]) > Math.max(2, 0.25 * a[1])) continue;
        const n = norm([-(b[1] - a[1]), 0, b[0] - a[0]]);
        F.push({ q: [[a[0], 0, a[1]], [b[0], 0, b[1]], [b[0], wallH, b[1]], [a[0], wallH, a[1]]], n, rgb, tag: 'seg', two: true });
      }
      if (s.kind === 'obstacle') { const m = pts[pts.length >> 1]; labels.push({ at: [m[0], wallH + 0.3, m[1]], text: `장애물 ${s.Zmin.toFixed(1)}m`, col: s.lvl > 0 ? '#ff3b3b' : '#ffd400' }); }
    }

    // ----- 그리기 -----
    const P = q => { const out = []; for (const p of q) out.push(toCam(cam, p)); return out; };
    const scr = c => [W / 2 + cam.f * c[0] / c[2], H / 2 - cam.f * c[1] / c[2]];
    const fillPoly = (cq, style) => {
      const q = clipNear(cq, 0.3); if (q.length < 3) return;
      ctx.beginPath(); q.forEach((c, i) => { const s = scr(c); i ? ctx.lineTo(s[0], s[1]) : ctx.moveTo(s[0], s[1]); }); ctx.closePath();
      ctx.fillStyle = style; ctx.fill();
    };
    for (const g of G) fillPoly(P(g.q), g.fill);
    const list = [];
    for (const f of F) {
      const cq = P(f.q);
      const cen = f.q.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]).map(v => v / f.q.length);
      let n = f.n;
      const toEye = sub(cam.pos, cen);
      if (dot(n, toEye) < 0) { if (!f.two) continue; n = n.map(v => -v); }   // 뒷면은 버림(판은 양면)
      const depth = Math.hypot(...toEye);
      list.push({ cq, depth, style: shade(f.rgb, n), edge: f.tag !== 'cap' });
    }
    list.sort((a, b) => b.depth - a.depth);
    ctx.lineJoin = 'round';
    for (const it of list) {
      fillPoly(it.cq, it.style);
      if (it.edge) { ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 1; ctx.stroke(); }
      else { ctx.strokeStyle = it.style; ctx.lineWidth = 1; ctx.stroke(); }   // 구 조각 틈 메우기
    }
    // 글자
    const fs = Math.max(11, Math.round(W / 38));
    ctx.font = `bold ${fs}px system-ui, sans-serif`; ctx.textBaseline = 'bottom';
    const text = (at, s, col, left) => {
      const c = toCam(cam, at); if (c[2] < 0.5) return; const p = scr(c);
      const tw = ctx.measureText(s).width, x = left ? p[0] - tw - 6 : p[0] - tw / 2;
      ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(x - 3, p[1] - fs - 3, tw + 6, fs + 4);
      ctx.fillStyle = col; ctx.fillText(s, x, p[1]);
    };
    for (const g of G) if (g.label) text(g.at, g.label, g.fill.startsWith('#ffd') ? '#ffd400' : '#fff', g.left);
    for (const l of labels) text(l.at, l.text, l.col);
    // 테두리 정보
    ctx.font = `${Math.max(10, Math.round(W / 46))}px system-ui, sans-serif`; ctx.textBaseline = 'top';
    const info = `3D · ${car ? '구 조각 ' + caps.length + '개 · ' : ''}물체 ${S.objs.length} · 장애물/벽 ${S.segs.length}`;
    ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillRect(4, 4, ctx.measureText(info).width + 10, fs + 4);
    ctx.fillStyle = '#fff'; ctx.fillText(info, 9, 6);
  }

  window.View3D = { render };
})();
