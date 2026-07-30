/* =====================================================================
   대기오염 확산(가우시안 플룸) 시뮬레이터 — air-plume.js
   ---------------------------------------------------------------------
   사용 라이브러리: three.js r160 (플룸 파티클·지표 농도 히트맵), Plotly.js (등고선·단면)
   핵심 계산식
     · 부력플럭스   F  = g·v_s·(d/2)²·(T_s−T_a)/T_s                    [m⁴/s³]
     · 플룸상승     Δh = 1.6·F^(1/3)·x^(2/3)/u   (A~D, x_f 에서 정지)
                    Δh = 2.6·(F/(u·s))^(1/3)     (E·F, s = (g/T_a)·dθ/dz)
     · 확산폭       σy = ay·x^by ,  σz = az·x^bz  (Pasquill-Gifford)
     · 가우시안플룸 C = Q/(2π·u·σy·σz)·exp(−y²/2σy²)·[exp(−(z−H)²/2σz²)+exp(−(z+H)²/2σz²)]
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'air-plume',
    title: '대기오염 확산(가우시안 플룸) 시뮬레이터',
    icon: '💨',
    category: 'adapt',
    tags: ['대기오염', '확산', '플룸', '굴뚝', '미세먼지', '대기안정도', 'plume', 'dispersion'],
    libs: ['Three.js r160', 'Plotly.js 3D'],
    needs: ['three', 'plotly'],
    summary: '굴뚝·바람·대기안정도를 바꿔 지표 최대농도와 기준 초과를 계산합니다.',

    async mount(ctx) {
      const U = ctx.util;
      const AIR = ctx.data.air;                 /* 대기질 데이터(PG계수·안정도·환경기준) */
      const PG = AIR.pg, STAB = AIR.stability, STD = AIR.standards;

      /* ============ 0. 상수 · 기본 파라미터 ============ */
      const G = 9.81;                           /* 중력가속도 m/s² */
      const TA = 20 + 273.15;                   /* 주변 대기온도 가정 293.15 K (=20 ℃) */
      const DTHDZ = { E: 0.020, F: 0.035 };     /* 안정도별 온위경사 dθ/dz (K/m) */
      const PPB = { no2: 1.88, so2: 2.62 };     /* 25℃·1기압에서 1 ppb → μg/m³ */
      const XCALC = 20000;                      /* 계산 최대 풍하거리 m */
      const XVIEW = 6000;                       /* 3D 화면에 그리는 풍하거리 m */
      const YVIEW = 1500;                       /* 3D 화면 횡방향 반폭 m */
      const TIME_X = 100;                       /* 3D 재생 속도 = 실제의 100배 */
      const NP = 6000;                          /* 플룸 파티클 개수 */

      /* 오염물질별 비교기준(모두 μg/m³ 로 환산). NO₂ 24시간 기준(0.06 ppm)은 연간기준(0.03 ppm)의 2배 */
      const POL = [
        { id:'pm25', t:'PM2.5 (초미세먼지)', day:STD.pm25.koreaDay, who:STD.pm25.whoDay, bg:AIR.seoulPm25Year },
        { id:'pm10', t:'PM10 (미세먼지)',    day:STD.pm10.koreaDay, who:STD.pm10.whoDay, bg:35 },
        { id:'no2',  t:'NO₂ (이산화질소)',   day:STD.no2.koreaYear * 2 * PPB.no2, who:25, bg:25 },
        { id:'so2',  t:'SO₂ (아황산가스)',   day:50 * PPB.so2,                    who:40, bg:8 }
      ];
      const polOf = function (id) { return POL.find(function (p) { return p.id === id; }) || POL[0]; };

      /* 슬라이더가 바꾸는 값 */
      const P = {
        pol:'pm25',  /* 비교 오염물질 */  Q:50,    /* 배출률 g/s */    hs:80,  /* 굴뚝 실제높이 m */
        d:3,         /* 굴뚝 내경 m */    ts:130,  /* 배출가스 온도 ℃ */ vs:12, /* 배출가스 속도 m/s */
        u:5,         /* 풍속 m/s */       stab:'D',/* 대기안정도 A~F */
        bg:AIR.seoulPm25Year,             /* 배경농도 μg/m³ */          refl:true /* 지표 완전반사 */
      };

      /* ============ 1. 순수 계산 함수 (DOM·3D 를 만지지 않는다) ============ */
      function compute(p) {
        const co = PG[p.stab] || PG.D, pol = polOf(p.pol), Ts = p.ts + 273.15;

        /* (1) 부력플럭스 F = g·v_s·(d/2)²·(T_s−T_a)/T_s → Briggs 플룸상승 Δh */
        const F = G * p.vs * Math.pow(p.d / 2, 2) * (Ts - TA) / Ts;
        const stable = (p.stab === 'E' || p.stab === 'F');
        let dh = 0, xf = 1, sPar = 0;
        if (F > 0 && stable) {
          /* 안정 : 부력이 온위경사에 눌려 일정 높이에서 멈춘다 */
          sPar = G / TA * DTHDZ[p.stab];
          dh = 2.6 * Math.pow(F / (p.u * sPar), 1 / 3);
          /* 같은 상승량에 도달하는 거리 x_f 를 역산(3D 상승곡선용) */
          xf = Math.pow(dh * p.u / (1.6 * Math.pow(F, 1 / 3)), 1.5);
        } else if (F > 0) {
          /* 불안정·중립 : x_f 까지 2/3 제곱으로 상승한 뒤 정지 */
          xf = (F < 55) ? 49 * Math.pow(F, 5 / 8) : 119 * Math.pow(F, 2 / 5);
          dh = 1.6 * Math.pow(F, 1 / 3) * Math.pow(xf, 2 / 3) / p.u;
        }
        xf = Math.max(xf, 1);
        const H = p.hs + dh;                          /* 유효 굴뚝높이 */
        const refl = p.refl ? 1 : 0;
        const K = 1e6 * p.Q / (2 * Math.PI * p.u);     /* g/m³ → μg/m³ 환산까지 반영한 계수 */

        /* (2) 확산폭 σy·σz (Pasquill-Gifford 멱함수) */
        const sy = function (x) { return co.ay * Math.pow(Math.max(x, 1), co.by); };
        const sz = function (x) { return co.az * Math.pow(Math.max(x, 1), co.bz); };
        /* (3) 농도 — 지표 중심선(y=0,z=0)은 반사항까지 합쳐 2·exp(−H²/2σz²) */
        const ground = function (x) {
          if (x <= 0) return 0;
          const a = sy(x), b = sz(x);
          return K / (a * b) * (1 + refl) * Math.exp(-(H * H) / (2 * b * b));
        };
        const conc = function (x, y, z) {          /* 임의 지점 농도 μg/m³ */
          if (x <= 0) return 0;
          const a = sy(x), b = sz(x);
          const d1 = Math.exp(-Math.pow(z - H, 2) / (2 * b * b));
          const d2 = refl ? Math.exp(-Math.pow(z + H, 2) / (2 * b * b)) : 0;
          return K / (a * b) * Math.exp(-(y * y) / (2 * a * a)) * (d1 + d2);
        };
        /* 3D 플룸 중심고 : x_f 까지 상승하고 그 뒤 일정 */
        const riseAt = function (x) { return x >= xf ? dh : dh * Math.pow(Math.max(x, 0) / xf, 2 / 3); };

        /* (4) 로그격자 300점 → 최대 지표농도·발생거리를 삼분탐색으로 정밀화 */
        const N = 300, l0 = Math.log(10), l1 = Math.log(XCALC), prof = [];
        let bi = 0;
        for (let i = 0; i < N; i++) {
          const x = Math.exp(l0 + (l1 - l0) * i / (N - 1)), c = ground(x);
          prof.push({ x: x, c: c, sy: sy(x), sz: sz(x), h: p.hs + riseAt(x) });
          if (c > prof[bi].c) bi = i;
        }
        let lo = prof[Math.max(bi - 1, 0)].x, hi = prof[Math.min(bi + 1, N - 1)].x;
        for (let k = 0; k < 50; k++) {
          const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
          if (ground(m1) < ground(m2)) lo = m1; else hi = m2;
        }
        const xMax = (lo + hi) / 2, cMax = ground(xMax);

        /* (5) 기준초과 영향면적 — 횡방향은 정규분포이므로 폭을 해석적으로 구한다
               C_c(x)·exp(−y²/2σy²) > thr  ⇔  |y| < σy·√(2·ln(C_c/thr)) */
        const thr = Math.max(pol.day - p.bg, 0.5), M = 500, dx = (XCALC - 10) / M;
        let area = 0;
        for (let i = 0; i < M; i++) {
          const x = 10 + dx * (i + 0.5), cc = ground(x);
          if (cc > thr) area += 2 * sy(x) * Math.sqrt(2 * Math.log(cc / thr)) * dx;
        }
        area /= 1e6;                                  /* m² → km² */

        /* (6) Plotly 등고선 격자 (풍하 0~10 km × 횡방향 ±2 km) */
        const cx = [], cy = [], cz = [];
        for (let i = 0; i <= 60; i++) cx.push(i * 10000 / 60);
        for (let j = 0; j <= 40; j++) cy.push(-2000 + j * 100);
        for (let j = 0; j <= 40; j++) {
          const row = [];
          for (let i = 0; i <= 60; i++) row.push(conc(cx[i], cy[j], 0) + p.bg);
          cz.push(row);
        }
        return {
          p: p, pol: pol, co: co, F: F, dh: dh, xf: xf, H: H, K: K, sPar: sPar, stable: stable,
          sy: sy, sz: sz, ground: ground, conc: conc, riseAt: riseAt, prof: prof,
          xMax: xMax, cMax: cMax, total: cMax + p.bg, area: area, thrOver: (pol.day - p.bg) <= 0,
          rKorea: (cMax + p.bg) / pol.day * 100, rWho: (cMax + p.bg) / pol.who * 100,
          cx: cx.map(function (v) { return v / 1000; }), cy: cy.map(function (v) { return v / 1000; }), cz: cz
        };
      }

      /* ============ 2. 3D 씬 구축 (mesh 는 한 번만 만들고 참조를 보관) ============ */
      const S = await ctx.scene3d({
        camera: [-380, 180, 320], far: 6000, bg: 0x070c18,
        fog: { color: 0x070c18, near: 800, far: 4000 },
        orbit: { minDistance: 120, maxDistance: 5200 },
        lights: { ambient: 0.5, hemi: 0.45, dir: 1.2, dirPos: [-600, 900, 700] }
      });
      const TH = THREE;

      const grid = ctx.three.ground(XVIEW, 30, { plane: false, opacity: 0.35 });  /* 200 m 격자 */
      grid.position.set(XVIEW / 2, 0, 0);
      S.scene.add(grid);

      /* 지표 농도 히트맵 — 128×128 CanvasTexture (파라미터가 바뀔 때만 다시 그린다) */
      const HN = 128;
      const hmCv = document.createElement('canvas'); hmCv.width = HN; hmCv.height = HN;
      const hm2d = hmCv.getContext('2d');
      const hmImg = hm2d.createImageData(HN, HN);
      const hmTex = new TH.CanvasTexture(hmCv);
      hmTex.colorSpace = TH.SRGBColorSpace;
      const hmMesh = new TH.Mesh(new TH.PlaneGeometry(XVIEW, YVIEW * 2),
        new TH.MeshBasicMaterial({ map: hmTex, transparent: true, depthWrite: false }));
      hmMesh.rotation.x = -Math.PI / 2;
      hmMesh.position.set(XVIEW / 2, 0.8, 0);
      S.scene.add(hmMesh);

      /* 굴뚝(원기둥, 반지름 1 로 만들고 scale 로만 조절) + 기초 건물 */
      const stack = new TH.Mesh(new TH.CylinderGeometry(1, 1.28, 1, 22),
        new TH.MeshStandardMaterial({ color: 0xc3ccdf, roughness: 0.65, metalness: 0.15 }));
      S.scene.add(stack);
      const plant = new TH.Mesh(new TH.BoxGeometry(150, 30, 90),
        new TH.MeshStandardMaterial({ color: 0x35405e, roughness: 0.9 }));
      plant.position.set(-60, 15, 0);
      S.scene.add(plant);

      /* 유효높이 표시 막대 + 최대농도 지점 링 */
      const hBar = new TH.Mesh(new TH.BoxGeometry(1, 1, 1),
        new TH.MeshBasicMaterial({ color: 0x7cf0ff, transparent: true, opacity: 0.3, depthWrite: false }));
      hBar.scale.set(XVIEW, 3, 3);
      S.scene.add(hBar);
      const ring = new TH.Mesh(new TH.RingGeometry(0.8, 1, 44), new TH.MeshBasicMaterial(
        { color: 0xff5a4d, transparent: true, opacity: 0.85, side: TH.DoubleSide, depthWrite: false }));
      ring.rotation.x = -Math.PI / 2; ring.scale.set(80, 80, 80);
      S.scene.add(ring);

      /* 풍향·풍속 화살표(길이가 풍속에 비례) */
      const windMat = new TH.MeshBasicMaterial({ color: 0x9fd8ff, transparent: true, opacity: 0.5 });
      const coneGeo = new TH.ConeGeometry(1, 1, 14), cones = [];
      for (let i = 0; i < 3; i++) {
        const c = new TH.Mesh(coneGeo, windMat);
        c.rotation.z = -Math.PI / 2;                  /* 원뿔 축(+y) → +x(풍하) 방향 */
        S.scene.add(c); cones.push(c);
      }
      const windLab = ctx.three.label('바람 →', { fontSize: 40, scale: 70, color: '#9fd8ff' });
      windLab.position.set(-430, 290, 0);
      S.scene.add(windLab);

      /* 플룸 파티클 — 지오메트리는 한 번만 만들고 배열만 갱신한다 */
      const dotCv = document.createElement('canvas'); dotCv.width = dotCv.height = 64;
      const d2d = dotCv.getContext('2d');
      const gr = d2d.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.45, 'rgba(255,255,255,0.35)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      d2d.fillStyle = gr; d2d.fillRect(0, 0, 64, 64);
      const dotTex = new TH.CanvasTexture(dotCv);
      const pos = new Float32Array(NP * 3), col = new Float32Array(NP * 3);
      const px = new Float32Array(NP), g1 = new Float32Array(NP), g2 = new Float32Array(NP);
      const rnd = U.rng(20240711);                    /* 시드 고정 → 매번 같은 모양 */
      for (let i = 0; i < NP; i++) {
        px[i] = rnd() * XVIEW;                        /* 처음부터 플룸이 채워져 보이도록 */
        g1[i] = U.gauss(rnd); g2[i] = U.gauss(rnd);   /* 횡·수직 정규분포 난수(유지) */
      }
      const pGeo = new TH.BufferGeometry();
      pGeo.setAttribute('position', new TH.BufferAttribute(pos, 3));
      pGeo.setAttribute('color', new TH.BufferAttribute(col, 3));
      const pts = new TH.Points(pGeo, new TH.PointsMaterial({
        size: 34, map: dotTex, vertexColors: true, transparent: true, opacity: 0.9,
        depthWrite: false, blending: TH.AdditiveBlending, sizeAttenuation: true
      }));
      pts.frustumCulled = false;
      S.scene.add(pts);

      /* 색상 LUT — 매 프레임 색 문자열을 파싱하지 않도록 64단계로 미리 계산 */
      function makeLUT(colors) {
        const f = U.scale(colors), a = new Float32Array(64 * 3);
        for (let i = 0; i < 64; i++) {
          const c = new TH.Color(f(i / 63));
          a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b;
        }
        return a;
      }
      const LUT_P = makeLUT(['#0a1024', '#1d3a63', '#f6c445', '#ff8a3d', '#ff2222']);
      const LUT_G = makeLUT(['#ffffb2', '#fed976', '#feb24c', '#fd8d3c', '#f03b20', '#a10023']);

      /* 초기 구도 — 플룸 근거리(약 3 km)가 화면에 들어오게 */
      S.controls.setTarget(new TH.Vector3(1400, 250, 0));
      S.controls.set(1900);
      S.controls.saveHome();

      /* ============ 3. 3D 갱신 도우미 ============ */
      let R = null;                                   /* 최신 계산 결과 */
      let hLabel = null, lastH = -1, stabNote = null;

      function setHLabel(H) {                         /* 라벨은 값이 바뀔 때만 다시 만든다 */
        if (Math.round(H) === lastH) return;
        lastH = Math.round(H);
        if (hLabel) {
          S.scene.remove(hLabel);
          if (hLabel.material.map) hLabel.material.map.dispose();
          hLabel.material.dispose();
        }
        hLabel = ctx.three.label('유효 굴뚝높이 H = ' + U.fmt(H, 0) + ' m',
          { fontSize: 42, scale: 92, color: '#cdf3ff', bg: 'rgba(7,12,24,.55)' });
        hLabel.position.set(520, H + 78, 0);
        S.scene.add(hLabel);
      }

      function drawHeat(r) {                          /* 지표 농도 → 기준치 대비 로그 색상 */
        const std = r.pol.day, dat = hmImg.data;
        for (let j = 0; j < HN; j++) {
          const yc = ((j + 0.5) / HN - 0.5) * 2 * YVIEW;
          for (let i = 0; i < HN; i++) {
            const c = r.conc((i + 0.5) / HN * XVIEW, yc, 0);
            const t = U.clamp((Math.log10(Math.max(c, 1e-4) / std) + 1.5) / 2, 0, 1);
            const k = Math.min(63, Math.floor(t * 63)) * 3, o = (j * HN + i) * 4;
            dat[o] = LUT_G[k] * 255; dat[o + 1] = LUT_G[k + 1] * 255; dat[o + 2] = LUT_G[k + 2] * 255;
            dat[o + 3] = t < 0.04 ? 0 : U.clamp(t * 1.85, 0, 0.9) * 255;
          }
        }
        hm2d.putImageData(hmImg, 0, 0);
        hmTex.needsUpdate = true;
      }

      /* 매 프레임 : 파티클을 풍하로 옮기고 그 지점의 σy·σz 로 흩뿌린다 */
      S.onFrame(function (dt) {
        if (!R) return;
        const co = R.co, std = R.pol.day, adv = R.p.u * dt * TIME_X;
        const pa = pGeo.attributes.position.array, ca = pGeo.attributes.color.array;
        for (let i = 0; i < NP; i++) {
          px[i] += adv;
          if (px[i] > XVIEW) px[i] -= XVIEW;          /* 최대거리를 넘으면 굴뚝으로 순환 */
          const x = Math.max(px[i], 3);
          const a = co.ay * Math.pow(x, co.by), b = co.az * Math.pow(x, co.bz);
          let h = R.p.hs + R.riseAt(x) + g2[i] * b;
          if (h < 0) h = -h;                          /* 지표 반사 */
          pa[i * 3] = x; pa[i * 3 + 1] = h; pa[i * 3 + 2] = g1[i] * a;
          /* 국지농도 근사 = 축상농도 × 그 파티클 위치의 가우시안 감쇠 */
          const c = R.K / (a * b) * Math.exp(-0.5 * (g1[i] * g1[i] + g2[i] * g2[i]));
          let t = U.clamp((Math.log10(Math.max(c, 1e-4) / std) + 1) / 3, 0, 1);
          if (h < 80 && t > 0.3) t = Math.min(1, t * 1.18);   /* 지면 근처 고농도를 더 붉게 */
          const k = Math.min(63, Math.floor(t * 63)) * 3;
          ca[i * 3] = LUT_P[k]; ca[i * 3 + 1] = LUT_P[k + 1]; ca[i * 3 + 2] = LUT_P[k + 2];
        }
        pGeo.attributes.position.needsUpdate = true;
        pGeo.attributes.color.needsUpdate = true;
      });

      /* ============ 4. KPI · 보조 시각화(Plotly) ============ */
      const kMax = ctx.ui.kpi(ctx.kpis, { label: '최대 지표농도', unit: 'μg/m³', tone: 'accent', bar: 0 });
      const kDist = ctx.ui.kpi(ctx.kpis, { label: '최대농도 발생거리', unit: 'm' });
      const kH = ctx.ui.kpi(ctx.kpis, { label: '유효 굴뚝높이', unit: 'm' });
      const kKor = ctx.ui.kpi(ctx.kpis, { label: '국내 24시간기준 대비', unit: '%', bar: 0 });
      const kWho = ctx.ui.kpi(ctx.kpis, { label: 'WHO 24시간권고 대비', unit: '%', bar: 0 });
      const kArea = ctx.ui.kpi(ctx.kpis, { label: '기준초과 영향면적', unit: 'km²' });

      const boxC = ctx.auxBox({ title: '🗺️ 지표 농도 등고선 (배경농도 포함)', height: 330,
        note: '가로=풍하거리 0~10 km, 세로=횡방향 ±2 km. 색이 진할수록 지표 농도(μg/m³)가 높습니다.' });
      const boxL = ctx.auxBox({ title: '📉 풍하거리별 지표 중심선 농도', height: 290,
        note: '가로축은 로그 눈금(10 m~20 km). 점선은 국내 24시간 기준, 파선은 WHO 24시간 권고입니다.' });
      let plotReady = false;

      const cTrace = function (r) {
        return [{ type: 'contour', x: r.cx, y: r.cy, z: r.cz, colorscale: 'YlOrRd',
          contours: { showlabels: true, labelfont: { size: 9, color: '#1b1b1b' } },
          line: { width: 0.6, color: 'rgba(0,0,0,.22)' },
          colorbar: { title: { text: 'μg/m³', side: 'right' }, thickness: 10, len: 0.92 } }];
      };
      const cLayout = function () {
        return { margin: { l: 52, r: 10, t: 10, b: 44 }, showlegend: false,
          xaxis: { title: { text: '풍하거리 (km)' }, zeroline: false },
          yaxis: { title: { text: '횡방향 거리 (km)' }, zeroline: false } };
      };
      const lTrace = function (r) {
        const xs = r.prof.map(function (q) { return q.x; });
        return [
          { x: xs, y: r.prof.map(function (q) { return q.c + r.p.bg; }), type: 'scatter', mode: 'lines',
            name: '지표 농도(배경 포함)', line: { color: '#f87171', width: 2.4 } },
          { x: xs, y: r.prof.map(function (q) { return q.c; }), type: 'scatter', mode: 'lines',
            name: '굴뚝 기여분만', line: { color: '#fbbf24', width: 1.4 } },
          { x: [10, XCALC], y: [r.pol.day, r.pol.day], type: 'scatter', mode: 'lines',
            name: '국내 24시간 기준', line: { color: '#22d3ee', width: 1.6, dash: 'dot' } },
          { x: [10, XCALC], y: [r.pol.who, r.pol.who], type: 'scatter', mode: 'lines',
            name: 'WHO 24시간 권고', line: { color: '#a3e635', width: 1.6, dash: 'dash' } }
        ];
      };
      const lLayout = function () {
        return { margin: { l: 54, r: 12, t: 10, b: 40 },
          legend: { orientation: 'h', y: -0.26, font: { size: 10 } },
          xaxis: { type: 'log', title: { text: '풍하거리 (m)' } },
          yaxis: { title: { text: 'μg/m³' }, rangemode: 'tozero' } };
      };
      /* 차트는 살짝 늦춰(디바운스) 갱신 — 슬라이더 조작감을 지키기 위함 */
      const syncPlots = U.debounce(function () {
        if (!plotReady || !R) return;
        try {
          Plotly.react(boxC, cTrace(R), cLayout());
          Plotly.react(boxL, lTrace(R), lLayout());
        } catch (e) { console.warn('[air-plume] 차트 갱신 실패', e); }
      }, 130);

      /* ============ 5. 화면 반영 (KPI + 3D 동시) ============ */
      function render(r) {
        const pol = r.pol, over = r.total / pol.day;
        kMax.set(U.fmt(r.cMax, r.cMax < 10 ? 2 : 1), {
          tone: over >= 1 ? 'bad' : (over >= 0.7 ? 'mid' : 'ok'), bar: U.clamp(over, 0, 1),
          sub: '배경 포함 ' + U.fmt(r.total, 1) + ' μg/m³ (기준 ' + U.fmt(pol.day, 0) + ')' });
        kDist.set(U.fmt(r.xMax, 0), { tone: 'accent',
          sub: r.xMax > XVIEW ? '3D 표시범위(6 km) 밖' : '굴뚝에서 ' + U.fmt(r.xMax / 1000, 2) + ' km 지점' });
        kH.set(U.fmt(r.H, 0), { sub: '실제 ' + U.fmt(r.p.hs, 0) + ' m + 상승 ' + U.fmt(r.dh, 0) + ' m' });
        kKor.set(U.fmt(r.rKorea, 0), { bar: U.clamp(r.rKorea / 100, 0, 1),
          tone: r.rKorea >= 100 ? 'bad' : (r.rKorea >= 70 ? 'mid' : 'ok'),
          sub: pol.t.split(' ')[0] + ' 24시간 ' + U.fmt(pol.day, 0) + ' μg/m³ 기준' });
        kWho.set(U.fmt(r.rWho, 0), { bar: U.clamp(r.rWho / 100, 0, 1),
          tone: r.rWho >= 100 ? 'bad' : (r.rWho >= 70 ? 'mid' : 'ok'),
          sub: 'WHO 권고 ' + U.fmt(pol.who, 0) + ' μg/m³ 기준' });
        kArea.set(U.fmt(r.area, r.area < 10 ? 2 : 1), {
          tone: r.area > 5 ? 'bad' : (r.area > 0.5 ? 'mid' : 'ok'),
          sub: r.thrOver ? '⚠️ 배경농도만으로 이미 기준 초과' : '국내기준을 넘는 지표 면적' });

        /* 3D : 굴뚝 높이·굵기 / 유효높이 막대 / 최대농도 링 / 바람 화살표 / 지표 히트맵 */
        const rv = Math.max(7, r.p.d / 2 * 5);        /* 굴뚝 굵기는 보이도록 5배 강조 */
        stack.scale.set(rv, r.p.hs, rv);
        stack.position.set(0, r.p.hs / 2, 0);
        hBar.position.set(XVIEW / 2, r.H, 0);
        setHLabel(r.H);
        ring.visible = r.xMax <= XVIEW && r.cMax > 0.01;
        ring.position.set(Math.min(r.xMax, XVIEW), 1.6, 0);
        const len = 40 + r.p.u * 9;                   /* 화살표 길이 ∝ 풍속 */
        cones.forEach(function (c, i) { c.scale.set(13, len, 13); c.position.set(-330 - len / 2, 60 + i * 80, 0); });
        drawHeat(r);
        if (stabNote) {
          const st = STAB.find(function (s) { return s.id === r.p.stab; }) || STAB[3];
          stabNote.innerHTML = '<b>' + st.name + '</b> — ' + st.desc + '<br>σy = ' + r.co.ay +
            '·x<sup>' + r.co.by + '</sup>, σz = ' + r.co.az + '·x<sup>' + r.co.bz + '</sup>';
        }
        ctx.setStatus('유효높이 ' + U.fmt(r.H, 0) + ' m · 최대 지표농도 ' + U.fmt(r.cMax, 1) + ' μg/m³ @ ' +
          U.fmt(r.xMax, 0) + ' m · ' + (over >= 1 ? '⚠️ 국내기준 초과' : '기준 이내'));
        syncPlots();
      }

      /* ============ 6. 조작 패널 ============ */
      const W = {};                                   /* 위젯 핸들(프리셋에서 화면 값까지 바꾸려고 보관) */
      const refresh = U.raf(function () { R = compute(P); render(R); });
      function setPreset(o) {
        Object.keys(o).forEach(function (k) { P[k] = o[k]; if (W[k]) W[k].set(o[k], true); });
        refresh();
        ctx.notify('설정을 바꿔 다시 계산했습니다');
      }

      const gSrc = ctx.ui.group(ctx.controls, '🏭 배출원 조건');
      W.pol = ctx.ui.select(gSrc, { label: '오염물질(기준 비교용)', value: P.pol,
        options: POL.map(function (p) { return { v: p.id, t: p.t }; }),
        help: '배출량은 그대로 두고 비교기준만 바뀝니다. 바꾸면 배경농도 기본값도 함께 조정됩니다.',
        onChange: function (v) { P.pol = v; P.bg = polOf(v).bg; if (W.bg) W.bg.set(P.bg, true); refresh(); } });
      W.Q = ctx.ui.slider(gSrc, { label: '배출률 Q', min: 1, max: 500, step: 1, value: P.Q, unit: 'g/s',
        help: '굴뚝에서 1초에 나오는 오염물질 질량입니다. 대형 사업장 굴뚝 1기는 대략 10~100 g/s 규모입니다.',
        onChange: function (v) { P.Q = v; refresh(); } });
      W.hs = ctx.ui.slider(gSrc, { label: '굴뚝 실제높이 h_s', min: 10, max: 250, step: 5, value: P.hs, unit: 'm',
        help: '굴뚝이 높을수록 지표 최대농도는 대략 유효높이의 제곱에 반비례해 낮아집니다.',
        onChange: function (v) { P.hs = v; refresh(); } });

      const gGas = ctx.ui.group(ctx.controls, '🔥 배출가스 상태 (플룸 상승)');
      W.d = ctx.ui.slider(gGas, { label: '굴뚝 내경 d', min: 0.5, max: 8, step: 0.1, value: P.d, unit: 'm',
        help: '내경이 크면 부력플럭스 F 가 커져 연기가 더 높이 올라갑니다 (F ∝ d²).',
        onChange: function (v) { P.d = v; refresh(); } });
      W.ts = ctx.ui.slider(gGas, { label: '배출가스 온도 T_s', min: 40, max: 250, step: 1, value: P.ts, unit: '℃',
        help: '주변 대기(20 ℃)보다 뜨거울수록 부력이 커집니다. 방지시설을 거치면 보통 50~150 ℃입니다.',
        onChange: function (v) { P.ts = v; refresh(); } });
      W.vs = ctx.ui.slider(gGas, { label: '배출가스 속도 v_s', min: 2, max: 30, step: 0.5, value: P.vs, unit: 'm/s',
        help: '굴뚝 출구 유속입니다. 여기서는 부력 상승만 계산하고 운동량 상승은 무시합니다.',
        onChange: function (v) { P.vs = v; refresh(); } });

      const gMet = ctx.ui.group(ctx.controls, '🌬️ 기상 조건');
      W.u = ctx.ui.slider(gMet, { label: '풍속 u', min: 0.5, max: 15, step: 0.1, value: P.u, unit: 'm/s',
        help: '바람이 약하면 희석은 덜 되지만(1/u) 연기는 더 높이 올라갑니다. 두 효과가 경쟁합니다.',
        onChange: function (v) { P.u = v; refresh(); } });
      W.stab = ctx.ui.select(gMet, { label: '대기안정도 (Pasquill)', value: P.stab,
        options: STAB.map(function (s) { return { v: s.id, t: s.name }; }),
        help: 'A는 햇볕 강한 낮(잘 퍼짐), D는 가장 흔한 중립, F는 맑은 밤(거의 안 퍼짐)입니다.',
        onChange: function (v) { P.stab = v; refresh(); } });
      stabNote = ctx.ui.note(gMet, '—');
      W.bg = ctx.ui.slider(gMet, { label: '배경농도', min: 0, max: 40, step: 1, value: P.bg, unit: 'μg/m³',
        help: '굴뚝과 무관하게 이미 대기에 깔려 있는 농도입니다. 기본값은 서울 최근 연평균 PM2.5(' +
          AIR.seoulPm25Year + ' μg/m³)입니다.',
        onChange: function (v) { P.bg = v; refresh(); } });

      const gOpt = ctx.ui.group(ctx.controls, '⚙️ 계산 옵션 · 색상 범례');
      W.refl = ctx.ui.toggle(gOpt, { label: '지표 완전반사 가정', value: P.refl,
        help: '켜면 오염물질이 지면에 흡수되지 않고 되튄다고 봅니다(보수적·안전측). 끄면 지표 농도가 정확히 절반이 됩니다.',
        onChange: function (v) { P.refl = v; refresh(); } });
      ctx.ui.note(gOpt, '🟧 <b>바닥 색 = 지표(사람이 숨쉬는 높이) 농도</b> — 선택한 오염물질의 국내 24시간 기준 대비');
      ctx.ui.legend(gOpt, [{ c: '#feb24c', t: '기준의 0.2배' }, { c: '#fd8d3c', t: '기준의 0.5배' },
        { c: '#f03b20', t: '기준 초과' }, { c: '#a10023', t: '기준의 3배 이상' }]);
      ctx.ui.note(gOpt, '☁️ <b>공중의 점 색 = 플룸 내부 농도</b> — 굴뚝 바로 위는 아직 희석되지 않아 매우 진합니다');
      ctx.ui.legend(gOpt, [{ c: '#1d3a63', t: '기준의 0.5배' }, { c: '#f6c445', t: '기준의 3배' },
        { c: '#ff8a3d', t: '기준의 20배' }, { c: '#ff2222', t: '기준의 100배 이상' }]);
      ctx.ui.note(gOpt, '3D는 풍하 <b>6 km</b>까지만 그리며, 연기 흐름은 실제보다 약 <b>100배 빠르게</b> 재생합니다. ' +
        '휠로 축소하면 플룸 전체를, 드래그하면 위·아래에서 볼 수 있습니다.');
      ctx.ui.buttonRow(gOpt, [
        { label: '기본값', onClick: function () {
          setPreset({ Q: 50, hs: 80, d: 3, ts: 130, vs: 12, u: 5, stab: 'D', bg: polOf(P.pol).bg }); } },
        { label: '고농도 조건', variant: 'accent',
          onClick: function () { setPreset({ hs: 40, u: 1.5, stab: 'B', ts: 60, vs: 5, d: 3 }); } },
        { label: '굴뚝 200 m 대책', onClick: function () { setPreset({ hs: 200 }); } }
      ]);

      /* ============ 7. 계산식 · 가정 · 출처 ============ */
      ctx.ui.formula(ctx.info, {
        title: '① 부력에 의한 플룸 상승 (Briggs)',
        desc: '뜨거운 연기는 굴뚝보다 더 높이 올라갑니다. 이 상승분 Δh 를 더한 값이 유효 굴뚝높이 H 입니다.',
        eq: ['F = g · v_s · (d/2)² · (T_s − T_a) / T_s',
             'A~D(불안정·중립) : Δh = 1.6 · F^(1/3) · x^(2/3) / u  → x_f 에서 정지',
             'x_f = 49·F^(5/8)  (F &lt; 55) ,   x_f = 119·F^(2/5)  (F ≥ 55)',
             'E·F(안정) : Δh = 2.6 · (F / (u·s))^(1/3) ,  s = (g / T_a) · dθ/dz',
             'H = h_s + Δh'],
        list: ['F : 부력플럭스(m⁴/s³), g = 9.81 m/s², v_s : 배출가스 속도(m/s), d : 굴뚝 내경(m)',
               'T_s : 배출가스 온도(K), T_a : 주변 대기온도 293.15 K(=20 ℃) 로 가정',
               'dθ/dz : 온위경사 — E 등급 0.020, F 등급 0.035 K/m',
               '운동량(관성) 상승은 무시하고 부력 상승만 계산합니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 확산폭 σy · σz (Pasquill-Gifford)',
        desc: '연기 단면은 정규분포(가우시안) 모양이고, 그 폭이 거리 x 에 따라 커집니다.',
        eq: ['σy = a_y · x^b_y ,   σz = a_z · x^b_z    (x 단위 : m)'],
        list: ['계수는 data.air.pg 의 시골(rural) 조건 근사값 — 현재 등급 계수는 조작 패널에 표시됩니다',
               'A(매우 불안정)일수록 계수가 커서 빨리 퍼지고, F(안정)는 거의 퍼지지 않습니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 연속 점원 가우시안 플룸 농도식',
        desc: '지면에서 오염물질이 되튄다고 보고(완전반사) 거울상 가상점원 항을 하나 더 더합니다.',
        eq: ['C(x,y,z) = Q / (2π·u·σy·σz) · exp(−y²/2σy²) · [ exp(−(z−H)²/2σz²) + exp(−(z+H)²/2σz²) ]',
             '지표 중심선(y=0, z=0) : C = Q / (π·u·σy·σz) · exp(−H²/2σz²)',
             '단위 : Q(g/s) → C(g/m³) → ×10⁶ → μg/m³'],
        list: ['C_max·x_max : x = 10 m~20 km 로그격자 300점 계산 후 삼분탐색 50회로 정밀화',
               '검산 : 안정도 D · u = 5 m/s · H = 100 m 조건에서 Q = 1 g/s 당 약 3 μg/m³ (x ≈ 3 km)',
               '농도 계산에는 최종 유효높이 H 를 쓰고, 3D 의 상승 곡선은 Δh(x) 를 씁니다',
               '반사 토글을 끄면 대괄호의 둘째 항이 사라져 지표 농도가 정확히 절반이 됩니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 기준 초과 영향면적',
        desc: '횡방향이 정규분포이므로 초과 폭을 수치적분 없이 바로 구할 수 있습니다.',
        eq: ['C_c(x)·exp(−y²/2σy²) &gt; C_기준 − C_배경  ⇔  |y| &lt; σy(x)·√( 2·ln( C_c/(C_기준−C_배경) ) )',
             '면적 = Σ 2·|y|_한계 · Δx    (Δx = 40 m, x = 10 m~20 km) → km²'],
        list: ['C_c : 지표 중심선 농도, C_기준 : 오염물질별 국내 24시간 기준',
               '배경농도가 이미 기준을 넘으면 임계값을 0.5 μg/m³ 로 두고 경고를 표시합니다']
      });
      ctx.ui.note(ctx.info, '⚠️ <b>교육용으로 단순화한 모델입니다.</b> 지형·건물 하향세류(downwash)·화학반응·' +
        '침착(deposition)·혼합고 상부 차단·시간평균 보정을 모두 무시한 정상상태 계산입니다. ' +
        '여기서 나오는 농도는 <b>수십 분 평균</b>에 가까우므로 24시간 기준과의 비교는 참고용이며, ' +
        '실제 배출영향 평가는 AERMOD·CALPUFF 등 공인 모델과 실측으로 해야 합니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>Pasquill-Gifford 확산계수</b>: data.air.pg (시골 조건 근사값)',
        '<b>대기안정도 등급 설명</b>: data.air.stability',
        '<b>PM2.5·PM10 기준</b>: 환경부 대기환경기준 / WHO Global Air Quality Guidelines(2021) — data.air.standards',
        '<b>NO₂ 기준</b>: 국내 24시간 0.06 ppm(연간 0.03 ppm의 2배) × 1.88 μg/m³·ppb⁻¹ ≈ 113, WHO 24시간 25 μg/m³',
        '<b>SO₂ 기준</b>: 국내 24시간 0.05 ppm × 2.62 μg/m³·ppb⁻¹ ≈ 131, WHO 24시간 40 μg/m³',
        '<b>배경농도 기본값</b>: 서울 최근 PM2.5 연평균 ' + AIR.seoulPm25Year + ' μg/m³ (data.air.seoulPm25Year)',
        '<b>Briggs 플룸상승식</b>: G.A. Briggs, Plume Rise(1969) 및 EPA 대기확산 교재에 널리 인용되는 형태'
      ]);

      /* ============ 8. CSV 내보내기 · 자원 해제 ============ */
      ctx.registerExport(function () {
        const r = R || compute(P);
        const meta = [['오염물질', r.pol.t], ['배출률 Q (g/s)', r.p.Q], ['굴뚝 실제높이 (m)', r.p.hs],
          ['굴뚝 내경 (m)', r.p.d], ['배출가스 온도 (℃)', r.p.ts], ['배출가스 속도 (m/s)', r.p.vs],
          ['풍속 (m/s)', r.p.u], ['대기안정도', r.p.stab], ['배경농도 (μg/m³)', r.p.bg],
          ['지표 완전반사', r.p.refl ? '적용' : '미적용'], ['부력플럭스 F (m^4/s^3)', U.round(r.F, 2)],
          ['플룸상승 dh (m)', U.round(r.dh, 1)], ['유효 굴뚝높이 H (m)', U.round(r.H, 1)],
          ['최대 지표농도 (μg/m³)', U.round(r.cMax, 3)], ['최대농도 발생거리 (m)', U.round(r.xMax, 0)],
          ['국내기준 대비 (%)', U.round(r.rKorea, 1)], ['WHO기준 대비 (%)', U.round(r.rWho, 1)],
          ['기준초과 영향면적 (km²)', U.round(r.area, 3)]];
        const rows = [['# 대기오염 확산(가우시안 플룸) 계산 결과']].concat(meta, [[]],
          [['풍하거리(m)', 'σy(m)', 'σz(m)', '플룸중심고(m)', '지표중심선농도(μg/m³)', '배경포함(μg/m³)']]);
        r.prof.forEach(function (q) {
          rows.push([U.round(q.x, 0), U.round(q.sy, 2), U.round(q.sz, 2), U.round(q.h, 1),
                     U.round(q.c, 4), U.round(q.c + r.p.bg, 4)]);
        });
        return rows;
      });

      ctx.onDispose(function () {                     /* 씬·차트는 코어가 해제하고, 직접 만든 것만 정리 */
        if (hLabel && hLabel.material) {
          if (hLabel.material.map) hLabel.material.map.dispose();
          hLabel.material.dispose();
        }
        dotTex.dispose(); hmTex.dispose(); coneGeo.dispose();
        R = null; hLabel = null; stabNote = null;
      });

      /* ============ 9. 최초 계산 → 즉시 그림 → 차트 생성 ============ */
      R = compute(P);
      render(R);
      await ctx.plot(boxC, cTrace(R), cLayout());
      await ctx.plot(boxL, lTrace(R), lLayout());
      plotReady = true;
    }
  });
})(window.ClimateSim);
