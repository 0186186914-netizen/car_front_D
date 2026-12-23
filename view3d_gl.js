// =====================================================================
//  3D 화면 (three.js, 그래픽 카드 사용) - 엔진 결과를 그대로 그림
//  모양: 사각으로 보이면 상자, 길게 이어지면 긴 상자(벽), 나무는 구 조각
//  빛: 화면 속 광원 (하늘 밝은 쪽 + 직사광 세기) / 면 밝기는 화면 밝기에 맞춤
//  보기: overlay(카메라 위에 같은 시점으로 겹침) · small · big(뒤 위에서 본 장면)
// =====================================================================
import * as THREE from './lib/three.module.js';

const P = (x, y, z) => new THREE.Vector3(x, y, -z);
const lin = v => Math.pow(Math.max(0, v), 2.2), srgb = v => Math.pow(Math.min(1, Math.max(0, v)), 1 / 2.2);
const GC = 0.45;

export class View3D {
  constructor(canvas) {
    this.cv = canvas;
    this.r = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
    this.r.outputColorSpace = THREE.SRGBColorSpace; this.r.setPixelRatio(Math.min(2, devicePixelRatio || 1));
    this.r.shadowMap.enabled = true; this.r.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene = new THREE.Scene();
    this.hemi = new THREE.HemisphereLight(0xffffff, new THREE.Color(GC, GC, GC), Math.PI); this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffffff, 0); this.sun.castShadow = true; this.sun.shadow.mapSize.set(1024, 1024); this.sun.shadow.radius = 5;
    Object.assign(this.sun.shadow.camera, { left: -30, right: 30, top: 30, bottom: -30, near: 1, far: 400 }); this.scene.add(this.sun, this.sun.target);
    this.dyn = new THREE.Group(); this.scene.add(this.dyn);
    this.camM = new THREE.PerspectiveCamera(50, 16 / 9, 0.2, 300);
    this.camC = new THREE.PerspectiveCamera(42, 16 / 9, 0.5, 400);
    // 상자 묶음(다시 씀)
    this.boxGeo = new THREE.BoxGeometry(1, 1, 1);
    this.boxes = [];
    // 나무 구 조각 (한 번에 많이)
    const cg = new THREE.SphereGeometry(1, 12, 6, 0, Math.PI * 2, 0, Math.PI * 0.62);
    this.caps = new THREE.InstancedMesh(cg, new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1 }), 900);
    this.caps.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(900 * 3), 3); this.caps.count = 0; this.caps.castShadow = true; this.scene.add(this.caps);
    // 물체 밑 부드러운 그림자
    const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d'); const rg = g.createRadialGradient(32, 32, 4, 32, 32, 32);
    rg.addColorStop(0, 'rgba(0,0,0,1)'); rg.addColorStop(0.6, 'rgba(0,0,0,.7)'); rg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = rg; g.fillRect(0, 0, 64, 64);
    this.blob = new THREE.CanvasTexture(c);
    this.mats = {}; this.mx = new THREE.Matrix4(); this.q0 = new THREE.Quaternion(); this.col = new THREE.Color();
  }
  mat(g, op = 1) { const k = g.toFixed(2) + op; return this.mats[k] ||= new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(g, g, g, THREE.SRGBColorSpace), roughness: 0.95, side: THREE.DoubleSide, transparent: op < 1, opacity: op }); }
  quad(a, b, c, d, m) {
    const geo = new THREE.BufferGeometry(); geo.setAttribute('position', new THREE.Float32BufferAttribute([a, b, c, a, c, d].flatMap(p => [p.x, p.y, p.z]), 3)); geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, m); mesh.receiveShadow = true; mesh.castShadow = true; this.dyn.add(mesh); return mesh;
  }
  shadeF(nx, ny, nz) { return this.hs * (GC + (1 - GC) * (0.5 + 0.5 * ny)) + this.ds * Math.max(0, nx * this.s.x + ny * this.s.y + nz * this.s.z); }
  albedo(obs, nx, ny, nz) { return Math.round(srgb(lin(obs) / this.shadeF(nx, ny, nz)) * 50) / 50; }

  render(res, mode, opt) {
    const W = this.cv.clientWidth, H = this.cv.clientHeight; if (!W || !H) return;
    const dpr = this.r.getPixelRatio();
    if (this.cv.width !== Math.round(W * dpr) || this.cv.height !== Math.round(H * dpr)) this.r.setSize(W, H, false);
    const G = res.G, ZM = opt.mode === 'car' ? 50 : 15, overlay = mode === 'overlay';
    // ---- 빛 (화면 속 광원) ----
    const L = res.light, az = L.az * Math.PI / 180, el = L.el * Math.PI / 180;
    this.hs = 1; this.ds = 1.6 * L.direct; this.s = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el));
    this.hemi.intensity = Math.PI; this.sun.intensity = Math.PI * this.ds; this.sun.castShadow = L.direct > 0.05;
    this.sun.position.copy(P(this.s.x * 150, this.s.y * 150, 20 + this.s.z * 150)); this.sun.target.position.copy(P(0, 0, 20));
    // ---- 장면 다시 쌓기 ----
    this.dyn.traverse(m => { if (m.geometry && m.geometry !== this.boxGeo) m.geometry.dispose(); }); this.dyn.clear();
    const roadA = this.albedo(res.gray.road, 0, 1, 0);
    if (!overlay) {
      const wl = res.walls.L.length ? res.walls.L.reduce((a, p) => a + p[0], 0) / res.walls.L.length : res.myL - 5;
      const wr = res.walls.R.length ? res.walls.R.reduce((a, p) => a + p[0], 0) / res.walls.R.length : res.myR + 5;
      this.quad(P(wl, 0, 0.5), P(wr, 0, 0.5), P(wr, 0, ZM), P(wl, 0, ZM), this.mat(roadA));
      this.quad(P(wl - 40, -0.02, 0.5), P(wl, -0.02, 0.5), P(wl, -0.02, ZM), P(wl - 40, -0.02, ZM), this.mat(roadA * 0.8));
      this.quad(P(wr, -0.02, 0.5), P(wr + 40, -0.02, 0.5), P(wr + 40, -0.02, ZM), P(wr, -0.02, ZM), this.mat(roadA * 0.8));
      res.lanes.forEach((x, k) => { const solid = k === 0 || k === res.lanes.length - 1;
        if (solid) this.quad(P(x - 0.09, 0.01, 0.5), P(x + 0.09, 0.01, 0.5), P(x + 0.09, 0.01, ZM), P(x - 0.09, 0.01, ZM), this.mat(0.9));
        else for (let z = -(res.S % 20); z < ZM; z += 20) { const a = Math.max(0.5, z), b = Math.min(ZM, z + 8); if (b > a) this.quad(P(x - 0.075, 0.01, a), P(x + 0.075, 0.01, a), P(x + 0.075, 0.01, b), P(x - 0.075, 0.01, b), this.mat(0.9)); } });
      // 벽·가드레일: 긴 상자 (잰 위치·높이, 두께 0.3 m)
      for (const [line, sx] of [[res.walls.L, -1], [res.walls.R, 1]]) {
        const m = this.mat(this.albedo(sx < 0 ? res.gray.L : res.gray.R, -sx, 0, 0));
        for (let k = 0; k < line.length - 1; k++) { const a = line[k], b = line[k + 1]; if (b[1] - a[1] > 4.5) continue; const o = sx * 0.3;
          this.quad(P(a[0], 0, a[1]), P(b[0], 0, b[1]), P(b[0], b[2], b[1]), P(a[0], a[2], a[1]), m);
          this.quad(P(a[0], a[2], a[1]), P(b[0], b[2], b[1]), P(b[0] + o, b[2], b[1]), P(a[0] + o, a[2], a[1]), m); }
      }
      // 나무 구 조각 (땅에 고정, 내가 간 만큼 뒤로)
      let n = 0;
      for (const [x, y, zw, r, g] of res.caps) { const z = zw - res.S; if (z < 0.5 || z > ZM || n >= 900) continue;
        this.mx.compose(P(x, y, z), this.q0, new THREE.Vector3(r, r * 0.85, r)); this.caps.setMatrixAt(n, this.mx); const a = this.albedo(g, 0, 0.5, -0.5); this.caps.setColorAt(n, this.col.setRGB(a, a, a, THREE.SRGBColorSpace)); n++; }
      this.caps.count = n; this.caps.instanceMatrix.needsUpdate = true; this.caps.instanceColor.needsUpdate = true; this.caps.visible = true;
    } else this.caps.visible = false;
    // 물체: 사각 상자 (잰 폭·높이, 깊이 1.5 m만 더함), 방향 = 움직이는 방향
    const SC = [[0.6, 0.6, 0.62], [0.95, 0.78, 0.15], [0.9, 0.18, 0.15]];
    for (const o of res.objs) {
      const mk = 'o' + o.st + overlay; const om = this.mats[mk] ||= new THREE.MeshStandardMaterial({ color: new THREE.Color().setRGB(...SC[o.st], THREE.SRGBColorSpace), roughness: 0.8, transparent: overlay, opacity: overlay ? 0.55 : 1 });
      const m = new THREE.Mesh(this.boxGeo, om);
      m.scale.set(o.W, o.H, 1.5); m.position.copy(P(o.X, o.H / 2, o.Z + 0.75)); m.rotation.y = -o.yaw * Math.PI / 180; m.castShadow = m.receiveShadow = true; this.dyn.add(m);
      if (!overlay) { const bm = this.blobMat ||= new THREE.MeshBasicMaterial({ map: this.blob, transparent: true, depthWrite: false }); bm.opacity = 1 - L.under; const sh = new THREE.Mesh(new THREE.PlaneGeometry(o.W * 1.25, 1.8), bm);
        sh.rotation.x = -Math.PI / 2; sh.position.copy(P(o.X, 0.02, o.Z + 0.75)); this.dyn.add(sh); }
    }
    // 경고선 (속도 × 경고 시간)
    if (res.warnD > 0.5 && res.warnD < ZM) { const w = res.myR - res.myL; const wk = 'w' + (res.warn != null) + overlay; const wm = this.mats[wk] ||= new THREE.MeshBasicMaterial({ color: res.warn != null ? 0xff2a2a : 0xffd400, transparent: overlay, opacity: overlay ? 0.8 : 1 }); const m = new THREE.Mesh(new THREE.PlaneGeometry(w, 0.3), wm);
      m.rotation.x = -Math.PI / 2; m.position.copy(P((res.myL + res.myR) / 2, 0.04, res.warnD)); this.dyn.add(m); }
    // ---- 카메라 ----
    if (overlay) {                                                                   // 휴대폰 카메라와 같은 시점
      const w = v => new THREE.Vector3(v[0] * G.rg[0] + v[1] * G.rg[1] + v[2] * G.rg[2], v[0] * G.up[0] + v[1] * G.up[1] + v[2] * G.up[2], -(v[0] * G.fw[0] + v[1] * G.fw[1] + v[2] * G.fw[2]));
      const m4 = new THREE.Matrix4().makeBasis(w(G.R), w(G.D).negate(), w(G.C).negate());
      this.camM.quaternion.setFromRotationMatrix(m4); this.camM.position.set(0, G.h, 0);
      this.camM.fov = 2 * Math.atan(G.vh / 2 / G.f) * 180 / Math.PI; this.camM.aspect = W / H; this.camM.updateProjectionMatrix();
      this.r.setClearColor(0x000000, 0); this.r.render(this.scene, this.camM);
    } else {
      const car = opt.mode === 'car';
      this.camC.position.copy(car ? P(-3, 13, -12) : P(-1.5, 5, -5)); this.camC.lookAt(car ? P(0.5, 0, 20) : P(0, 0, 6));
      this.camC.aspect = W / H; this.camC.updateProjectionMatrix();
      this.r.setClearColor(new THREE.Color().setRGB(0.8, 0.82, 0.85, THREE.SRGBColorSpace), 1); this.r.render(this.scene, this.camC);
    }
  }
}
