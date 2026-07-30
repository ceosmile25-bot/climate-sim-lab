/* =====================================================================
   도시 침수·빗물 유출 시뮬레이터 — 확률강우 · 합리식 · SCS-CN · LID
   사용 라이브러리: three.js r160, Matter.js, Chart.js 4
   ---------------------------------------------------------------------
   핵심 계산식
     C   = Σ(면적비 × C_i)                                  … 유출계수 가중평균
     I   = IDF(재현빈도) × (60/t)^0.5                        … 지속시간 보정 강우강도
     Q_p = 0.2778 · C · I · A                               … 합리식 첨두유출 (m³/s)
     Q   = (P−Ia)²/(P−Ia+S),  S = 25400/CN − 254            … SCS-CN 총유출고 (mm)
     Tc  = 0.0195 · L^0.77 · S^(−0.385)                     … Kirpich 도달시간 (분)
     V   = ∫ max(0, Q(t) − Q_관로) dt − 저류조               … 지표 침수량 (m³)
     수위 = 낮은 격자부터 V 를 채워 배분(hypsometric fill)
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'flood-runoff',
    title: '도시 침수·빗물 유출 시뮬레이터',
    icon: '🌧️',
    category: 'adapt',
    tags: ['홍수', '도시침수', '강우강도', '확률강우량', '유출계수', '불투수면', 'LID', '저영향개발',
           '투수포장', '옥상녹화', '빗물저류조', '하수관로', '합리식', 'SCS-CN', 'flood', 'runoff'],
    libs: ['Three.js r160', 'Matter.js', 'Chart.js 4'],
    needs: ['three', 'matter', 'chart'],
    summary: '확률강우량·토지피복·LID·하수관로 용량을 바꾸며 첨두유출량과 도시 침수심을 계산합니다.',

    async mount(ctx) {
      const U = ctx.util, D = ctx.data, WD = D.water;
      const RC = WD.runoffC, IDF = WD.idf;

      /* ===============================================================
         1. 상수 · 기본 파라미터
      =============================================================== */
      /* 토지피복별 유출계수 C — data.js water.runoffC 사용.
         LID 적용분은 그 면적의 C 가 낮은 값으로 대체된다. */
      const C_ROOF = RC.roof;               /* 건물지붕 0.90 */
      const C_ROOF_GR = 0.45;               /* 옥상녹화 지붕 (가정값) */
      const C_ROAD = RC.asphalt;            /* 도로·포장 0.88 */
      const C_ROAD_PP = RC.pavedPermeable;  /* 투수포장 0.55 */
      const C_GREEN = RC.lawn;              /* 녹지 0.20 */
      const C_BARE = RC.bareSoil;           /* 나지 0.35 */
      /* SCS 유출곡선지수 CN (토양군 C 기준 도시 토지이용 대표값) */
      const CNV = { roof: 98, road: 98, perm: 85, green: 61, bare: 79 };
      const SLOPE = 0.01;                   /* 유역 평균경사 1% 가정 (Kirpich) */

      /* 3D 미지형 격자 — 침수량을 낮은 곳부터 배분하는 데 그대로 쓴다 */
      const N = 48, NN = N * N, WORLD = 30, VS = 2.2, RELIEF = 3.0;
      const elev = new Float32Array(NN);          /* 상대표고 (m, 최저점 0) */
      let sortedElev = new Float32Array(NN);      /* 오름차순 정렬 사본 */

      const FREQS = [{ v: 'y5', t: '5년' }, { v: 'y10', t: '10년' }, { v: 'y30', t: '30년' },
                     { v: 'y50', t: '50년' }, { v: 'y100', t: '100년' }, { v: 'y200', t: '200년' }];
      const DEF = { freq: 'y30', dur: 30, areaHa: 100, roof: 35, road: 40, green: 20, bare: 5,
                    perm: 0, groof: 0, tank: 0, sewer: WD.seoulSewerCapacity };
      const P = Object.assign({}, DEF);

      /* ===============================================================
         2. 순수 계산 (DOM/3D 를 만지지 않는다)
      =============================================================== */
      /* 2-1. 미지형 생성 — 도심 저지대(하천 합류부)를 가정한 완만한 접시 모양.
              같은 시드를 쓰므로 화면을 다시 열어도 항상 같은 지형이 나온다. */
      function buildTerrain() {
        const rnd = U.rng(20240730);
        const cx = 0.44, cy = 0.56;                /* 저지대 중심 (격자 정규좌표) */
        let mn = Infinity;
        for (let r = 0; r < N; r++) {
          for (let c = 0; c < N; c++) {
            const u = c / (N - 1), v = r / (N - 1);
            const d = U.clamp(Math.hypot(u - cx, v - cy) / 0.78, 0, 1);
            let h = RELIEF * Math.pow(d, 1.6);
            /* 간선도로를 따라 물이 모이는 얕은 골 2개 + 미세 기복 */
            h -= 0.30 * Math.exp(-Math.pow((u - 0.50) / 0.055, 2));
            h -= 0.24 * Math.exp(-Math.pow((v - 0.35) / 0.055, 2));
            h += (rnd() - 0.5) * 0.18;
            elev[r * N + c] = h;
            if (h < mn) mn = h;
          }
        }
        for (let i = 0; i < NN; i++) elev[i] -= mn;   /* 최저점을 0 m 로 맞춘다 */
        sortedElev = Float32Array.from(elev).sort();  /* TypedArray.sort 는 수치 정렬 */
      }

      /* 2-2. 토지피복 비율 정규화 (합 100%). 네 값이 모두 0 이면 균등 25% 로 되돌린다. */
      function cover() {
        const a = [Math.max(0, P.roof), Math.max(0, P.road), Math.max(0, P.green), Math.max(0, P.bare)];
        let s = a[0] + a[1] + a[2] + a[3];
        const eq = !(s > 0);
        if (eq) { a[0] = a[1] = a[2] = a[3] = 25; s = 100; }
        return { roof: a[0] / s, road: a[1] / s, green: a[2] / s, bare: a[3] / s, eq: eq };
      }

      /* 2-3. 유출계수 C 와 유출곡선지수 CN 의 면적 가중평균.
              lid=false 면 LID 미적용 상태(비교용). 옥상녹화 면적은 CN 상 녹지(61)로 본다. */
      function coefs(f, lid) {
        const gr = lid ? U.clamp(P.groof / 100, 0, 1) : 0;
        const pp = lid ? U.clamp(P.perm / 100, 0, 1) : 0;
        const C = f.roof * (C_ROOF * (1 - gr) + C_ROOF_GR * gr)
                + f.road * (C_ROAD * (1 - pp) + C_ROAD_PP * pp)
                + f.green * C_GREEN + f.bare * C_BARE;
        const cn = f.roof * (CNV.roof * (1 - gr) + CNV.green * gr)
                 + f.road * (CNV.road * (1 - pp) + CNV.perm * pp)
                 + f.green * CNV.green + f.bare * CNV.bare;
        return { C: C, cn: U.clamp(cn, 30, 98) };   /* CN 제한 → S 가 0 이하로 떨어지지 않음 */
      }

      /* 2-4. SCS-CN 총유출량 */
      function scs(cn, I, t, aM2) {
        const S = 25400 / cn - 254;                       /* 최대잠재보유수량 (mm) */
        const Ia = 0.2 * S;                               /* 초기손실 (mm) */
        const Pmm = I * t / 60;                           /* 총 강우량 (mm) */
        const q = Pmm > Ia ? Math.pow(Pmm - Ia, 2) / (Pmm - Ia + S) : 0;   /* 유출고 (mm) */
        return { S: S, Ia: Ia, P: Pmm, q: q, m3: q / 1000 * aM2 };
      }

      /* 2-5. 삼각형 수문곡선 순간유량 */
      function tri(qp, tp, tb, x) {
        if (!(x > 0) || x >= tb || !(tp > 0)) return 0;
        return x < tp ? qp * x / tp : qp * (tb - x) / (tb - tp);
      }

      /* 2-6. 침수량 배분 — 낮은 격자부터 물을 채워 수위를 찾는다(hypsometric fill).
              e 는 오름차순이므로 e[k] 높이까지 채우는 데 필요한 체적을 누적해 가며
              목표 체적을 넘는 구간에서 선형으로 수위를 결정한다. */
      function fillWater(volM3, cellA) {
        const e = sortedElev;
        if (!(volM3 > 0) || !(cellA > 0)) return { level: 0, depth: 0, area: 0, ratio: 0 };
        let acc = 0, k = 1;
        for (; k < NN; k++) {
          const add = k * (e[k] - e[k - 1]) * cellA;
          if (acc + add >= volM3) break;
          acc += add;
        }
        const n = Math.min(k, NN);
        const level = e[n - 1] + (volM3 - acc) / (n * cellA);
        let cnt = 0;
        while (cnt < NN && e[cnt] < level) cnt++;
        return { level: level, depth: Math.max(0, level - e[0]),
                 area: cnt * cellA, ratio: cnt / NN };
      }

      /* 2-7. 전체 계산 */
      function compute() {
        const f = cover();
        const t = U.clamp(P.dur, 1, 1440);                        /* 지속시간 (분) */
        const i60 = IDF[P.freq] || IDF.y30;                       /* 지속 60분 확률강우강도 */
        const I = i60 * Math.sqrt(60 / t);                        /* 강우강도 (mm/hr) */
        const aHa = Math.max(P.areaHa, 0.01);
        const aKm2 = aHa / 100, aM2 = aHa * 10000;

        const A = coefs(f, true), A0 = coefs(f, false);
        const C = A.C, C0 = A0.C, cn = A.cn, cn0 = A0.cn;
        const Qp = 0.2778 * C * I * aKm2;                         /* 합리식 첨두유출 (m³/s) */
        const Qp0 = 0.2778 * C0 * I * aKm2;                       /* LID 미적용 첨두 */
        const Qs = 0.2778 * 1.0 * U.clamp(P.sewer, 0, 400) * aKm2;/* 관로 통수능 (C=1.0) */
        const V = scs(cn, I, t, aM2), V0 = scs(cn0, I, t, aM2);

        /* Kirpich 도달시간 → 삼각형 수문곡선 */
        const L = Math.sqrt(aM2) * 1.4;                           /* 유로연장 (m) */
        const Tc = 0.0195 * Math.pow(Math.max(L, 1), 0.77) * Math.pow(SLOPE, -0.385);
        const Tp = Math.max(0.6 * Tc + t / 2, 1);                 /* 첨두시간 (분) */
        const Tb = 2.67 * Tp;                                     /* 기저시간 (분) */

        /* 관로 통수능 초과 → 지표 침수량.
           삼각형 수문곡선이므로 ∫max(0,Q−Qs)dt = ½ × 초과유량 × 초과지속시간 이 정확히 성립한다. */
        const ex = Math.max(0, Qp - Qs);
        let Tex = 0;
        if (ex > 0 && Qp > 0) {
          const t1 = Tp * Qs / Qp;                                /* 상승부 교차시각 */
          const t2 = Tp + (Tb - Tp) * (1 - Qs / Qp);              /* 감수부 교차시각 */
          Tex = Math.max(0, t2 - t1);
        }
        const exVol = 0.5 * ex * Tex * 60;                        /* 초과 유출체적 (m³) */
        const tank = U.clamp(P.tank, 0, 200000);
        const surf = Math.max(0, exVol - tank);                   /* 저류조 차감 후 지표 침수량 */

        const fw = fillWater(surf, aM2 / NN);
        const red = Qp0 > 1e-9 ? U.clamp(1 - Qp / Qp0, 0, 1) : 0; /* LID 첨두 저감률 */

        return { f: f, t: t, i60: i60, I: I, aHa: aHa, aKm2: aKm2, aM2: aM2,
                 C: C, C0: C0, Qp: Qp, Qp0: Qp0, Qs: Qs, cn: cn, cn0: cn0, V: V, V0: V0,
                 L: L, Tc: Tc, Tp: Tp, Tb: Tb, ex: ex, Tex: Tex, exVol: exVol,
                 tank: tank, surf: surf, fw: fw, red: red };
      }

      /* 2-8. 수문곡선 시계열 (차트 · CSV 공용) */
      function series(R, n) {
        const step = R.Tb / (n - 1), out = [];
        for (let k = 0; k < n; k++) {
          const x = step * k;
          out.push({ t: x, q: tri(R.Qp, R.Tp, R.Tb, x), q0: tri(R.Qp0, R.Tp, R.Tb, x) });
        }
        return out;
      }

      buildTerrain();

      /* ===============================================================
         3. 3D 씬 — 미지형 + 도시블록 + 강우 + 침수 수면
      =============================================================== */
      const S3 = await ctx.scene3d({
        camera: [26, 22, 32], bg: 0x070b16, shadow: true,
        fog: { color: 0x070b16, near: 55, far: 190 },
        lights: { ambient: 0.5, hemi: 0.5, dir: 1.35, dirPos: [26, 40, 20], shadowSize: 26 }
      });
      S3.controls.set(52, 0.75, 0.86); S3.controls.saveHome();

      /* 3-1. 지형 — PlaneGeometry 를 -90° 회전(→ local z 가 표고축), 정점색으로 표고 표현 */
      const terCol = U.scale(['#26364b', '#3d5468', '#6c7c8d', '#a8b3bf', '#d7dde3']);
      const _c = new THREE.Color();
      const terGeo = new THREE.PlaneGeometry(WORLD, WORLD, N - 1, N - 1);
      terGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(NN * 3), 3));
      const terMesh = new THREE.Mesh(terGeo, new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.94, metalness: 0.02 }));
      terMesh.rotation.x = -Math.PI / 2; terMesh.receiveShadow = true;
      S3.scene.add(terMesh);
      (function () {
        const pos = terGeo.attributes.position, col = terGeo.attributes.color;
        for (let i = 0; i < NN; i++) {
          pos.setZ(i, elev[i] * VS);
          _c.set(terCol(U.clamp(elev[i] / RELIEF, 0, 1)));
          col.setXYZ(i, _c.r, _c.g, _c.b);
        }
        pos.needsUpdate = true; col.needsUpdate = true;
        terGeo.computeVertexNormals(); terGeo.computeBoundingSphere();
      })();
      function elevAt(x, z) {
        const c = Math.round(U.clamp((x + WORLD / 2) / WORLD, 0, 1) * (N - 1));
        const r = Math.round(U.clamp((z + WORLD / 2) / WORLD, 0, 1) * (N - 1));
        return elev[r * N + c];
      }

      /* 3-2. 도시 블록 — 십자 간선도로를 비우고 건물을 지형 높이에 앉힌다.
              지오메트리는 단위 정육면체 하나만 만들고 scale 로 변형한다(메모리 절약). */
      const boxGeo = new THREE.BoxGeometry(1, 1, 1);
      const wallMat = new THREE.MeshStandardMaterial({ color: 0x8ea0b8, roughness: 0.55 });
      const roofMat = new THREE.MeshStandardMaterial({ color: 0x64748b, roughness: 0.7 });
      const grMat = new THREE.MeshStandardMaterial({ color: 0x3f9d54, roughness: 0.85 });
      const roadMat = new THREE.MeshStandardMaterial({ color: 0x3f3f46, roughness: 0.9 });
      const roofs = [];
      function block(mat, sx, sy, sz, x, y, z, shadow) {
        const m = new THREE.Mesh(boxGeo, mat);
        m.scale.set(sx, sy, sz); m.position.set(x, y, z);
        if (shadow) m.castShadow = true;
        S3.scene.add(m); return m;
      }
      (function buildCity() {
        const rnd = U.rng(915);
        for (let x = -12; x <= 12; x += 4) {
          for (let z = -12; z <= 12; z += 4) {
            if (x === 0 || z === 0) continue;                    /* 간선도로 자리 */
            const hh = 2.6 + rnd() * 6.2, y0 = elevAt(x, z) * VS;
            block(wallMat, 2.8, hh, 2.8, x, y0 + hh / 2, z, true);
            roofs.push(block(roofMat, 3.0, 0.22, 3.0, x, y0 + hh + 0.11, z));
          }
        }
        /* 간선도로는 조각으로 깔아 기복을 따라가게 한다(평판이면 고지대에 묻힌다) */
        const seg = 24, sl = WORLD / seg;
        for (let k = 0; k < seg; k++) {
          const p = -WORLD / 2 + sl * (k + 0.5);
          block(roadMat, sl + 0.06, 0.5, 3.2, p, elevAt(p, 0) * VS - 0.05, 0);
          block(roadMat, 3.2, 0.5, sl + 0.06, 0, elevAt(0, p) * VS - 0.05, p);
        }
      })();

      /* 3-3. 침수 수면 — 평평한 판이 접시형 지형을 자르며 침수구역만 드러낸다 */
      const watGeo = new THREE.PlaneGeometry(WORLD, WORLD, 28, 28);
      const watMat = new THREE.MeshStandardMaterial({
        color: 0x2a7fc4, transparent: true, opacity: 0.66, roughness: 0.18,
        metalness: 0.35, emissive: 0x07203a, depthWrite: false, side: THREE.DoubleSide });
      const water = new THREE.Mesh(watGeo, watMat);
      water.rotation.x = -Math.PI / 2; water.renderOrder = 3;
      S3.scene.add(water);

      /* 3-4. 강우 입자 (THREE.Points) — 강우강도에 따라 개수·속도·굵기가 변한다 */
      const RAIN = 1400, RAIN_H = 26;
      const rainGeo = new THREE.BufferGeometry();
      const rainArr = new Float32Array(RAIN * 3);
      for (let i = 0; i < RAIN; i++) {
        rainArr[i * 3] = (Math.random() - 0.5) * WORLD * 1.05;
        rainArr[i * 3 + 1] = Math.random() * RAIN_H;
        rainArr[i * 3 + 2] = (Math.random() - 0.5) * WORLD * 1.05;
      }
      rainGeo.setAttribute('position', new THREE.BufferAttribute(rainArr, 3));
      const rainMat = new THREE.PointsMaterial({ color: 0x8ec5ff, size: 0.2, transparent: true, opacity: 0.55 });
      S3.scene.add(new THREE.Points(rainGeo, rainMat));

      let waterY = 0, rainSpeed = 16, waveAmp = 0.12;
      const wpos = watGeo.attributes.position;
      S3.onFrame(function (dt, tm) {
        const pa = rainArr, drop = rainSpeed * dt;
        for (let i = 1; i < RAIN * 3; i += 3) { pa[i] -= drop; if (pa[i] < 0) pa[i] += RAIN_H; }
        rainGeo.attributes.position.needsUpdate = true;
        water.position.y += (waterY - water.position.y) * Math.min(1, dt * 5);
        for (let i = 0; i < wpos.count; i++) {
          const x = wpos.getX(i), y = wpos.getY(i);
          wpos.setZ(i, Math.sin(x * 0.5 + tm * 2.1) * waveAmp + Math.sin(y * 0.7 - tm * 1.5) * waveAmp * 0.6);
        }
        wpos.needsUpdate = true;
      });

      /* ===============================================================
         4. KPI 6개
      =============================================================== */
      const kQp = ctx.ui.kpi(ctx.kpis, { label: '첨두 유출량 (합리식)', unit: 'm³/s', tone: 'accent', bar: 0 });
      const kVol = ctx.ui.kpi(ctx.kpis, { label: '총 유출량 (SCS-CN)', unit: 'm³', bar: 0 });
      const kC = ctx.ui.kpi(ctx.kpis, { label: '유출계수 C', unit: '', bar: 0 });
      const kEx = ctx.ui.kpi(ctx.kpis, { label: '하수관로 초과유량', unit: 'm³/s', bar: 0 });
      const kDep = ctx.ui.kpi(ctx.kpis, { label: '최대 침수심', unit: 'm', bar: 0 });
      const kRed = ctx.ui.kpi(ctx.kpis, { label: 'LID 첨두 저감률', unit: '%', bar: 0 });

      /* ===============================================================
         5. 보조 패널 ① 유출 수문곡선
      =============================================================== */
      const box1 = ctx.auxBox({
        title: '📈 유출 수문곡선 (삼각형 단위도)',
        note: 'Kirpich 도달시간으로 첨두시간을 정하고 첨두를 합리식 값으로 맞춘 삼각형 수문곡선입니다. ' +
              '주황 점선(하수관로 통수능)보다 위로 솟은 부분의 면적이 곧 지표로 넘치는 침수량입니다.',
        height: 250 });
      const chart1 = await ctx.chart(box1, {
        type: 'line',
        data: { datasets: [
          { label: '현재 설정 (LID 적용)', borderColor: '#22d3ee', backgroundColor: 'rgba(34,211,238,.16)',
            borderWidth: 2.2, pointRadius: 0, fill: true, tension: 0.05, data: [] },
          { label: 'LID 미적용', borderColor: '#f472b6', borderWidth: 1.8, borderDash: [6, 4],
            pointRadius: 0, tension: 0.05, data: [] },
          { label: '하수관로 통수능', borderColor: '#fbbf24', borderWidth: 1.6, borderDash: [3, 3],
            pointRadius: 0, data: [] }
        ] },
        options: {
          responsive: true, maintainAspectRatio: false, animation: { duration: 250 },
          interaction: { mode: 'nearest', intersect: false },
          scales: { x: { type: 'linear', min: 0, title: { display: true, text: '강우 시작 후 경과시간 (분)' } },
                    y: { beginAtZero: true, title: { display: true, text: '유량 (m³/s)' } } },
          plugins: { legend: { labels: { boxWidth: 10, font: { size: 10 } } } }
        }
      });

      /* ===============================================================
         6. 보조 패널 ② Matter.js 침투 실험
      =============================================================== */
      const M = Matter;
      const box2 = ctx.auxBox({
        title: '🧪 빗물 침투 실험 (Matter.js 물리)',
        note: '왼쪽은 바닥이 막힌 불투수 포장, 오른쪽은 바닥에 틈이 있는 투수 포장입니다. ' +
              '떨어지는 물방울 수는 위에서 계산한 강우강도에 비례합니다. 왼쪽에만 물이 고이는 것이 도시 침수의 출발점입니다.',
        height: 200 });
      const MW = U.clamp(box2.clientWidth || 480, 300, 760), MH = 200, FL = MH - 46;
      const mEngine = M.Engine.create();
      mEngine.gravity.y = 1;
      const mRender = M.Render.create({ element: box2, engine: mEngine,
        options: { width: MW, height: MH, wireframes: false, background: 'transparent' } });
      M.Render.run(mRender);
      const mRunner = M.Runner.create();
      M.Runner.run(mRunner, mEngine);
      mRender.canvas.style.cssText = 'display:block;margin:0 auto;max-width:100%;border-radius:8px';

      (function buildRig() {
        /* 좌우 외벽 + 가운데 칸막이 + 왼쪽의 막힌 바닥 */
        const stat = { isStatic: true, render: { fillStyle: '#3a475c' } };
        const parts = [M.Bodies.rectangle(4, MH / 2, 8, MH, stat),
          M.Bodies.rectangle(MW - 4, MH / 2, 8, MH, stat),
          M.Bodies.rectangle(MW / 2, MH / 2, 8, MH, stat),
          M.Bodies.rectangle(MW / 4, FL + 8, MW / 2 - 12, 16,
            { isStatic: true, render: { fillStyle: '#5b5b66' } })];
        /* 오른쪽: 슬래브 5개 + 틈 4개 → 물방울이 아래로 빠져나간다 */
        const ns = 5, gap = 9, sw = (MW / 2 - 16 - gap * (ns - 1)) / ns;
        for (let k = 0; k < ns; k++) {
          parts.push(M.Bodies.rectangle(MW / 2 + 6 + sw / 2 + k * (sw + gap), FL + 8, sw, 16,
            { isStatic: true, render: { fillStyle: '#4d7c0f' } }));
        }
        M.Composite.add(mEngine.world, parts);
        /* Matter 렌더러는 글자를 못 그리므로 HTML 라벨을 겹쳐 올린다 */
        [['불투수 포장 — 물이 고임', 'left:12px', '#fca5a5'],
         ['투수 포장 — 물이 빠짐', 'right:12px', '#86efac']].forEach(function (a) {
          const d = ctx.ui.el('div', '', a[0]);
          d.style.cssText = 'position:absolute;top:8px;' + a[1] + ';font-size:11px;font-weight:800;color:' +
            a[2] + ';pointer-events:none;text-shadow:0 1px 3px #000';
          box2.appendChild(d);
        });
      })();

      const drops = [], DROP_MAX = 120, LEFT_MAX = 46;
      let dropRate = 6, spawnAcc = 0;
      const onTick = function () {
        spawnAcc = Math.min(spawnAcc + dropRate / 60, 4);
        while (spawnAcc >= 1 && drops.length < DROP_MAX) {
          spawnAcc -= 1;
          const left = Math.random() < 0.5;
          const x = (left ? 14 : MW / 2 + 14) + Math.random() * (MW / 2 - 28);
          const b = M.Bodies.circle(x, 6, 3.4, { restitution: 0.16, friction: 0.02,
            frictionAir: 0.004, density: 0.002, render: { fillStyle: left ? '#60a5fa' : '#22d3ee' } });
          b.csLeft = left;
          drops.push(b); M.Composite.add(mEngine.world, b);
        }
        /* 화면 밖으로 나간 물방울은 즉시 제거한다 (성능) */
        for (let k = drops.length - 1; k >= 0; k--) {
          const q = drops[k].position;
          if (q.y > MH + 40 || q.x < -30 || q.x > MW + 30) {
            M.Composite.remove(mEngine.world, drops[k]); drops.splice(k, 1);
          }
        }
        /* 왼쪽 칸은 물이 빠지지 않으므로 일정 수를 넘으면 오래된 것부터 비운다(느린 배수 가정) */
        let ln = 0;
        for (let k = 0; k < drops.length; k++) if (drops[k].csLeft) ln++;
        for (let k = 0; k < drops.length && ln > LEFT_MAX; k++) {
          if (drops[k].csLeft) { M.Composite.remove(mEngine.world, drops[k]); drops.splice(k, 1); k--; ln--; }
        }
        while (drops.length > DROP_MAX) { M.Composite.remove(mEngine.world, drops[0]); drops.shift(); }
      };
      M.Events.on(mEngine, 'afterUpdate', onTick);

      /* ===============================================================
         7. 갱신 — KPI · 3D · 차트 · 물리 실험을 함께 바꾼다
      =============================================================== */
      let last = null, lcNote = null;
      function render(R) {
        last = R;
        /* --- KPI 6개 --- */
        kQp.set(U.fmt(R.Qp, 2), { sub: '강우강도 ' + U.fmt(R.I, 1) + ' mm/hr · 유역 ' + U.fmt(R.aHa, 0) + ' ha',
          bar: U.clamp(R.Qp / Math.max(R.Qs * 2, 1), 0, 1), tone: 'accent' });
        kVol.set(U.fmtKR(R.V.m3), { tone: 'mid', bar: U.clamp(R.V.q / Math.max(R.V.P, 1), 0, 1),
          sub: 'CN ' + U.fmt(R.cn, 0) + ' · 총강우 ' + U.fmt(R.V.P, 0) + ' mm → 유출고 ' + U.fmt(R.V.q, 1) + ' mm' });
        kC.set(U.fmt(R.C, 3), { bar: U.clamp(R.C, 0, 1),
          sub: 'LID 미적용 ' + U.fmt(R.C0, 3) + (R.f.eq ? ' · 피복 합 0 → 균등 25% 가정' : ''),
          tone: R.C > 0.75 ? 'bad' : (R.C > 0.55 ? 'mid' : 'ok') });
        kEx.set(U.fmt(R.ex, 2), { bar: U.clamp(R.Qp / Math.max(R.Qs, 0.001) - 1, 0, 1),
          sub: R.ex > 0
            ? '통수능 ' + U.fmt(R.Qs, 2) + ' m³/s 초과 · ' + U.fmt(R.Tex, 0) + '분 지속 → ' + U.fmtKR(R.surf) + ' m³ 범람'
            : '통수능 ' + U.fmt(R.Qs, 2) + ' m³/s 이내 (여유 ' + U.fmt(R.Qs - R.Qp, 2) + ' m³/s)',
          tone: R.ex <= 0 ? 'ok' : (R.Qp > R.Qs * 1.3 ? 'bad' : 'mid') });
        kDep.set(U.fmt(R.fw.depth, 2), { bar: U.clamp(R.fw.depth / 1.5, 0, 1),
          sub: R.fw.depth > 0 ? '침수면적 ' + U.fmtKR(R.fw.area) + ' m² (유역의 ' +
               U.pct(R.fw.ratio * 100, 1) + ')' : '지표 침수 없음',
          tone: R.fw.depth >= 0.5 ? 'bad' : (R.fw.depth >= 0.15 ? 'mid' : 'ok') });
        kRed.set(U.fmt(R.red * 100, 1), { bar: U.clamp(R.red / 0.5, 0, 1),
          sub: '저류조 ' + U.fmtKR(R.tank) + ' m³ 로 침수량 ' + U.fmtKR(Math.max(0, R.exVol - R.surf)) + ' m³ 저감',
          tone: R.red >= 0.2 ? 'ok' : (R.red > 0.05 ? 'mid' : 'accent') });

        /* --- 3D: 수면 높이 · 강우 세기 · LID 적용 규모 --- */
        waterY = R.fw.level * VS + 0.04;
        water.visible = R.fw.depth > 0.004;
        watMat.opacity = U.clamp(0.42 + R.fw.depth * 0.45, 0.42, 0.85);
        waveAmp = 0.06 + U.clamp(R.fw.depth, 0, 1.2) * 0.14;
        const wet = U.clamp(R.I / 150, 0, 1);
        rainGeo.setDrawRange(0, Math.max(60, Math.round(RAIN * Math.max(wet, 0.08))));
        rainSpeed = 12 + U.clamp(R.I, 0, 260) * 0.14;
        rainMat.size = 0.15 + wet * 0.16;
        rainMat.opacity = 0.35 + wet * 0.4;
        /* 옥상녹화율만큼 지붕을 초록으로, 투수포장률만큼 도로를 밝게 바꿔 적용 규모를 보여준다 */
        const ng = Math.round(roofs.length * U.clamp(P.groof / 100, 0, 1));
        roofs.forEach(function (rf, i) { rf.material = i < ng ? grMat : roofMat; });
        roadMat.color.set(U.mix('#3f3f46', '#6f8a4a', U.clamp(P.perm / 100, 0, 1)));
        ctx.setStatus('첨두유출 ' + U.fmt(R.Qp, 1) + ' m³/s · 관로용량 ' + U.fmt(R.Qs, 1) +
          ' m³/s · 최대 침수심 ' + U.fmt(R.fw.depth, 2) + ' m · 3D 수직과장 ×' + U.fmt(VS, 1));

        /* --- 수문곡선 차트 · 물리 실험 낙하량 --- */
        const sr = series(R, 90);
        chart1.data.datasets[0].data = sr.map(function (p) { return { x: U.round(p.t, 2), y: U.round(p.q, 3) }; });
        chart1.data.datasets[1].data = sr.map(function (p) { return { x: U.round(p.t, 2), y: U.round(p.q0, 3) }; });
        chart1.data.datasets[2].data = [{ x: 0, y: U.round(R.Qs, 3) }, { x: U.round(R.Tb, 2), y: U.round(R.Qs, 3) }];
        chart1.options.scales.x.max = U.round(R.Tb, 1);
        chart1.update('none');
        dropRate = U.clamp(R.I / 5, 2, 30);

        if (lcNote) lcNote.innerHTML = '정규화된 피복 비율 → 지붕 <b>' + U.pct(R.f.roof * 100, 0) +
          '</b> · 도로·포장 <b>' + U.pct(R.f.road * 100, 0) + '</b> · 녹지 <b>' + U.pct(R.f.green * 100, 0) +
          '</b> · 나지 <b>' + U.pct(R.f.bare * 100, 0) + '</b>' +
          (R.f.eq ? '<br>네 값이 모두 0 이어서 균등 25% 로 계산했습니다.' : '');
      }
      const refresh = U.raf(function () { render(compute()); });

      /* ===============================================================
         8. 조작 패널
      =============================================================== */
      const g1 = ctx.ui.group(ctx.controls, '🌧️ 설계 강우');
      const wFreq = ctx.ui.segment(g1, { label: '강우 재현빈도', value: P.freq, options: FREQS,
        help: '"평균 몇 년에 한 번 올 정도의 큰 비"인지를 뜻합니다. 100년 빈도는 매년 1% 확률로 발생하는 호우입니다. ' +
              '숫자가 커질수록 같은 지속시간의 강우강도가 세집니다.',
        onChange: function (v) { P.freq = v; refresh(); } });
      const sDur = ctx.ui.slider(g1, { label: '강우 지속시간', min: 30, max: 360, step: 10, value: P.dur, unit: '분',
        help: '비가 이어지는 시간입니다. 짧으면 강우강도(mm/hr)가 세지고, 길면 강도는 약해지지만 총 강우량은 늘어납니다.',
        onChange: function (v) { P.dur = v; refresh(); } });

      const g2 = ctx.ui.group(ctx.controls, '🏙️ 유역 · 토지피복');
      const sArea = ctx.ui.slider(g2, { label: '유역 면적', min: 10, max: 2000, step: 10, value: P.areaHa, unit: 'ha',
        help: '비가 모여 한 지점으로 흐르는 땅의 넓이입니다. 100 ha = 1 km². 넓을수록 유출량과 도달시간이 함께 커집니다.',
        onChange: function (v) { P.areaHa = v; refresh(); } });
      /* 토지피복 4개는 같은 형태라 표로 만든다. 입력값의 합으로 나누어 항상 100% 로 정규화된다. */
      const COV = [['roof', '건물지붕', '지붕은 비를 거의 그대로 흘려보냅니다(유출계수 0.90).'],
        ['road', '도로 · 포장', '아스팔트·콘크리트 포장면입니다(0.88). 도시 침수의 최대 원인이자 투수포장 대상입니다.'],
        ['green', '녹지', '잔디·공원처럼 빗물이 땅으로 스며드는 면입니다(0.20). 늘리면 유출계수가 크게 떨어집니다.'],
        ['bare', '나지 (흙 · 공사장)', '다져진 맨땅입니다(0.35). 녹지보다는 물을 덜 받아들입니다.']];
      const wCov = {};
      COV.forEach(function (a) {
        wCov[a[0]] = ctx.ui.slider(g2, { label: a[1], min: 0, max: 100, step: 5, value: P[a[0]], unit: '%',
          help: a[2] + ' 네 슬라이더의 합이 100% 가 되도록 자동 정규화됩니다.',
          onChange: function (v) { P[a[0]] = v; refresh(); } });
      });
      lcNote = ctx.ui.note(g2, '');

      const g3 = ctx.ui.group(ctx.controls, '🌿 LID (저영향개발)');
      const sPerm = ctx.ui.slider(g3, { label: '투수포장 적용률', min: 0, max: 100, step: 5, value: P.perm, unit: '%',
        help: '도로·포장 면적 중 물이 스며드는 포장으로 바꾼 비율입니다. 그만큼 유출계수가 0.88 → 0.55 로 낮아집니다.',
        onChange: function (v) { P.perm = v; refresh(); } });
      const sGroof = ctx.ui.slider(g3, { label: '옥상녹화율', min: 0, max: 100, step: 5, value: P.groof, unit: '%',
        help: '건물지붕 중 흙과 식물을 올린 비율입니다. 유출계수가 0.90 → 0.45 로 낮아지고 3D 지붕도 초록으로 바뀝니다.',
        onChange: function (v) { P.groof = v; refresh(); } });
      const sTank = ctx.ui.slider(g3, { label: '빗물저류조 용량', min: 0, max: 50000, step: 500, value: P.tank, unit: 'm³',
        help: '넘치는 빗물을 임시로 담아두는 지하 저류조입니다. 첨두유량 자체는 줄이지 않고, 지표로 넘칠 물의 부피를 그만큼 덜어냅니다.',
        onChange: function (v) { P.tank = v; refresh(); } });

      const g4 = ctx.ui.group(ctx.controls, '🚧 하수관로');
      const sSewer = ctx.ui.slider(g4, { label: '하수관로 용량', min: 30, max: 150, step: 5, value: P.sewer, unit: 'mm/hr',
        help: '관로가 감당할 수 있는 설계 강우강도입니다. 서울 기준 약 75 mm/hr(10~30년 빈도). ' +
              '이 값을 넘는 유량은 맨홀로 역류해 길 위로 흐릅니다.',
        onChange: function (v) { P.sewer = v; refresh(); } });
      ctx.ui.legend(g4, [{ c: '#26364b', t: '저지대(침수 위험)' }, { c: '#6c7c8d', t: '중간' },
        { c: '#d7dde3', t: '고지대' }, { c: '#2a7fc4', t: '침수 수면' }, { c: '#3f9d54', t: '옥상녹화' }]);

      /* 프리셋 — set(v, true) 는 onChange 를 부르지 않으므로 값만 반영하고 한 번만 다시 계산한다 */
      function applyPreset(o, msg) {
        Object.assign(P, o);
        wFreq.set(P.freq, true); sDur.set(P.dur, true); sArea.set(P.areaHa, true);
        Object.keys(wCov).forEach(function (k) { wCov[k].set(P[k], true); });
        sPerm.set(P.perm, true); sGroof.set(P.groof, true); sTank.set(P.tank, true); sSewer.set(P.sewer, true);
        render(compute()); ctx.notify(msg);
      }
      ctx.ui.buttonRow(g4, [
        { label: '기본값', onClick: function () { applyPreset(DEF, '기본 설정으로 되돌렸습니다'); } },
        { label: '적극 LID', variant: 'accent', onClick: function () {
            applyPreset(Object.assign({}, DEF, { perm: 80, groof: 60, tank: 20000, green: 30, road: 32 }),
              '투수포장 80% · 옥상녹화 60% · 저류조 2만 m³ 를 적용했습니다');
          } }
      ]);

      render(compute());

      /* ===============================================================
         9. 계산식 · 가정 · 출처
      =============================================================== */
      ctx.ui.formula(ctx.info, {
        title: '① 강우 조건과 유출계수 C',
        desc: '같은 재현빈도라도 지속시간이 짧으면 강우강도가 세집니다(간이 IDF). 유출계수는 내린 비 중 땅에 ' +
              '스며들지 않고 흘러가는 비율이며, 토지피복별 값을 면적비로 가중평균합니다. LID 적용분은 낮은 값으로 대체됩니다.',
        eq: ['I = I₆₀(재현빈도) × ( 60 / t )^0.5 ,   P = I × t / 60   [mm]',
             'C = Σ ( 면적비ᵢ × Cᵢ )',
             'C_지붕 = 0.90·(1−옥상녹화율) + 0.45·옥상녹화율',
             'C_도로 = 0.88·(1−투수포장률) + 0.55·투수포장률',
             'LID 첨두 저감률 = 1 − Q_p(LID 적용) / Q_p(LID 없음)'],
        list: ['I₆₀ (서울, mm/hr) : 5년 62 · 10년 72 · 30년 88 · 50년 96 · 100년 110 · 200년 124 — data.js water.idf',
               '지수 −0.5 는 국내 IDF 곡선의 지속시간 감쇠(대략 −0.4 ~ −0.6)를 대표한 값입니다',
               'C : 지붕 0.90 · 아스팔트 0.88 · 투수포장 0.55 · 나지 0.35 · 녹지 0.20 — data.js water.runoffC',
               '옥상녹화 지붕 0.45 : 토심 10~20 cm 저관리 녹화의 문헌 범위 중앙값 가정',
               '네 피복 슬라이더는 입력값의 합으로 나누어 항상 100% 가 되도록 정규화합니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 합리식 첨두유출량 (Rational Method)',
        desc: '도시 하수관로 설계에 가장 널리 쓰이는 식입니다. 단위를 mm/hr · km² · m³/s 로 맞추면 계수가 0.2778 이 됩니다.',
        eq: ['Q_p = 0.2778 × C × I × A   [m³/s]', 'Q_관로 = 0.2778 × 1.0 × I_관로 × A   [m³/s]',
             '초과유량 = max( 0 , Q_p − Q_관로 )'],
        list: ['0.2778 = 1 / 3.6 — mm/hr × km² → m³/s 환산 (예: C 0.7, I 70 mm/hr, A 1 km² → 13.6 m³/s)',
               'A : 유역면적(km²) = 슬라이더 ha ÷ 100',
               '관로 통수능은 설계 강우강도가 전량 관로로 들어온다고 보아 C = 1.0 로 환산했습니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ SCS-CN 총유출량',
        desc: '합리식은 "가장 센 순간"만 알려주므로, 강우 전체에서 나오는 물의 양은 미국 SCS(현 NRCS)의 유출곡선지수법으로 계산합니다.',
        eq: ['S = 25400 / CN − 254   [mm] ,   Ia = 0.2 S   (초기손실)',
             'Q = (P − Ia)² / (P − Ia + S)   (P > Ia, 아니면 0)', '총유출량 = Q / 1000 × A_m²   [m³]'],
        list: ['CN (토양군 C 기준) : 지붕 98 · 도로 98 · 투수포장 85 · 나지 79 · 녹지 61 — 면적비로 가중평균',
               '옥상녹화 지붕은 녹지(CN 61)로 간주했습니다',
               'CN 이 클수록 S 가 작아 초기손실이 줄고 유출이 늘어납니다. CN 은 30~98 로 제한했습니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ Kirpich 도달시간과 삼각형 수문곡선',
        desc: '유역 가장 먼 곳의 비가 출구까지 오는 시간(도달시간)으로 첨두 시각을 정하고, 첨두를 합리식 값으로 맞춘 삼각형 수문곡선을 만듭니다.',
        eq: ['L = √A_m² × 1.4   [m] ,   T_c = 0.0195 × L^0.77 × S^(−0.385)   [분]',
             'T_p = 0.6·T_c + t/2 ,   T_b = 2.67·T_p',
             'Q(τ) = Q_p·τ/T_p  (τ<T_p) ,   Q_p·(T_b−τ)/(T_b−T_p)  (τ≥T_p)'],
        list: ['S = 0.01 : 유역 평균경사 1% 가정 (도시 소유역 대표값)',
               'L 의 계수 1.4 : 정사각형 유역에서 대각선에 가까운 최장 유로를 근사한 값',
               'T_b = 2.67·T_p : SCS 무차원 단위도의 표준 기저시간 비율']
      });
      ctx.ui.formula(ctx.info, {
        title: '⑤ 관로 초과 → 침수량 배분',
        desc: '수문곡선이 관로 통수능 위로 솟은 부분이 지표로 넘치는 물입니다. 저류조 용량을 덜어낸 뒤, ' +
              '3D 지형의 낮은 격자부터 차례로 채워(hypsometric fill) 침수심과 침수면적을 구합니다.',
        eq: ['T_초과 = τ₂ − τ₁      (Q(τ) = Q_관로 인 두 시각)',
             'V = ∫ max(0, Q(τ) − Q_관로) dτ = ½ × 초과유량 × T_초과 × 60   [m³]',
             '지표 침수량 = max( 0 , V − 저류조 용량 )',
             'Σ_(hᵢ<수위) (수위 − hᵢ) × 셀면적 = 지표 침수량   →   수위'],
        list: ['삼각형 수문곡선이므로 적분값이 "½ × 초과유량 × 초과지속시간" 과 정확히 같습니다',
               '격자 48×48 = 2,304 셀, 셀면적 = 유역면적 ÷ 2,304',
               '지형은 최저점 0 m ~ 약 3 m 기복의 가상 도심 저지대이며, 최대 침수심 = 수위 − 최저표고 입니다',
               '3D 지형은 기복을 알아보기 쉽게 수직으로 ×2.2 과장해 그렸습니다(수면에도 동일 적용)']
      });
      ctx.ui.note(ctx.info,
        '⚠️ <b>교육용 간이 모형입니다.</b> 합리식은 원래 도달시간과 강우 지속시간이 같을 때 쓰는 식이고, ' +
        '실제 도시 침수는 관로망의 배수 지체·맨홀 역류·펌프장 가동·하천 수위에 의한 배수불량이 함께 작용해 ' +
        'SWMM 같은 관로-지표 연계 수리 모형으로 풀어야 합니다. 지형은 실제 수치표고모델(DEM)이 아닌 가상 격자이며, ' +
        '침수량을 저지대에 정적으로 배분한 결과이므로 물이 흘러 퍼지는 시간 지연은 반영되지 않았습니다. ' +
        '저류조는 용량만큼 부피를 덜어내는 단순 처리로, 실제로는 유입·방류 스케줄에 따라 효과가 달라집니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>유출계수 0.12~1.00</b>: ' + RC.note + ' (data.js water.runoffC)',
        '<b>확률강우강도 62~142 mm/hr</b>: ' + IDF.note + ' (data.js water.idf)',
        '<b>하수관로 75 mm/hr</b>: 서울 하수관로 설계 강우강도 근사값 (data.js water.seoulSewerCapacity). ' +
          '환경부 「하수도시설기준」은 간선 10~30년, 지선 5~10년 빈도를 권고합니다',
        '<b>LID</b>: ' + WD.lidNote,
        '<b>합리식 Q = 0.2778·C·I·A</b>: Kuichling(1889) 이래 표준화된 소유역 첨두유량 산정식. 국내 하수도·우수유출저감시설 설계에서 통용',
        '<b>SCS-CN 법</b>: USDA NRCS 「National Engineering Handbook」 Part 630 Ch.10 (S = 25400/CN − 254, Ia = 0.2S)',
        '<b>Kirpich 공식(1940)</b>: T_c = 0.0195·L^0.77·S^−0.385 (L: m, T_c: 분). 소유역 도달시간 경험식',
        '<b>SCS 삼각형 단위도</b>: T_b = 2.67·T_p 무차원 단위도 표준 비율',
        '<b>옥상녹화 C 0.45 · 경사 1% · 유로계수 1.4 · 미지형 기복 3 m</b>: 이 시뮬레이터의 학습용 가정값입니다'
      ]);

      /* ===============================================================
         10. CSV 내보내기 · 리소스 정리
      =============================================================== */
      ctx.registerExport(function () {
        const R = last || compute();
        const fn = FREQS.filter(function (o) { return o.v === P.freq; })[0];
        const r3 = function (x) { return U.round(x, 3); };
        const rows = [['도시 침수·빗물 유출 시뮬레이터 결과'], ['── 입력 조건 ──'],
          ['강우 재현빈도', fn ? fn.t : P.freq], ['지속 60분 확률강우강도(mm/hr)', R.i60],
          ['강우 지속시간(분)', R.t], ['강우강도(mm/hr)', U.round(R.I, 2)], ['총 강우량(mm)', U.round(R.V.P, 2)],
          ['유역 면적(ha)', U.round(R.aHa, 1)], ['지붕/도로/녹지/나지(%)', [R.f.roof, R.f.road, R.f.green, R.f.bare]
            .map(function (x) { return U.round(x * 100, 1); }).join(' / ')],
          ['투수포장 적용률(%)', P.perm], ['옥상녹화율(%)', P.groof], ['빗물저류조(m³)', R.tank],
          ['하수관로 용량(mm/hr)', P.sewer], [], ['── 계산 결과 (LID 적용 / 미적용) ──'],
          ['유출계수 C', r3(R.C) + ' / ' + r3(R.C0)], ['CN', U.round(R.cn, 1) + ' / ' + U.round(R.cn0, 1)],
          ['첨두유출 Q_p(m³/s)', r3(R.Qp) + ' / ' + r3(R.Qp0)],
          ['총 유출량(m³)', Math.round(R.V.m3) + ' / ' + Math.round(R.V0.m3)],
          ['LID 첨두 저감률(%)', U.round(R.red * 100, 2)], [],
          ['관로 통수능(m³/s)', r3(R.Qs)], ['초과유량(m³/s)', r3(R.ex)], ['초과 지속시간(분)', U.round(R.Tex, 1)],
          ['초과 유출체적(m³)', Math.round(R.exVol)], ['지표 침수량(m³)', Math.round(R.surf)],
          ['최대 침수심(m)', r3(R.fw.depth)], ['침수면적(m²)', Math.round(R.fw.area)],
          ['도달시간 Tc / 첨두 Tp / 기저 Tb(분)',
            [R.Tc, R.Tp, R.Tb].map(function (x) { return U.round(x, 1); }).join(' / ')], [],
          ['경과시간(분)', 'LID적용 유량(m³/s)', 'LID없음 유량(m³/s)', '관로 통수능(m³/s)', '초과유량(m³/s)']];
        series(R, 60).forEach(function (p) {
          rows.push([U.round(p.t, 1), U.round(p.q, 3), U.round(p.q0, 3),
                     U.round(R.Qs, 3), U.round(Math.max(0, p.q - R.Qs), 3)]);
        });
        return rows;
      });

      ctx.onDispose(function () {
        /* Matter.js 는 자체 렌더러·러너를 돌리므로 반드시 직접 멈추고 캔버스를 떼어낸다 */
        try {
          M.Events.off(mEngine, 'afterUpdate', onTick);
          M.Render.stop(mRender);
          M.Runner.stop(mRunner);
          M.Composite.clear(mEngine.world, false);
          M.Engine.clear(mEngine);
          if (mRender.canvas && mRender.canvas.parentNode) mRender.canvas.parentNode.removeChild(mRender.canvas);
          mRender.canvas = null; mRender.context = null; mRender.textures = {};
        } catch (e) { ctx.notify('물리 실험 정리 중 오류가 발생했습니다', 'warn'); }
        drops.length = 0;
        last = null; lcNote = null;
      });
    }
  });
})(window.ClimateSim);
