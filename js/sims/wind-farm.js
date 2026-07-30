/* =====================================================================
   풍력단지 발전량·후류 시뮬레이터 — Weibull 풍속분포 + Jensen 후류모델
   사용 라이브러리: three.js r160, Chart.js 4
   핵심 계산식
     · 고도보정 : v_h = v80 · (h/80)^α                    (멱법칙, α=0.14)
     · Weibull  : f(v) = (k/c)(v/c)^(k−1)·exp(−(v/c)^k),  c = v̄ / Γ(1+1/k)
     · Jensen   : δ = (1−√(1−Ct)) / (1 + 2k·x/D)² · (중첩면적비)
     · 다중후류 : δ_total = √(Σ δ_i²)     (Katic 제곱합 중첩)
     · AEP_i    = 8760 · Σ f(v; c·(1−δ_i), k) · P(v) · Δv
     · LCOE     = (CAPEX·CRF + OPEX) / AEP,  CRF = r(1+r)ⁿ/((1+r)ⁿ−1)
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'wind-farm',
    title: '풍력단지 발전량·후류 시뮬레이터',
    icon: '🌬️',
    category: 'energy',
    tags: ['풍력', '후류', '이용률', '발전량', 'Weibull', 'Jensen', 'wind farm', 'wake'],
    libs: ['Three.js r160', 'Chart.js 4'],
    needs: ['three', 'chart'],
    summary: '풍속분포와 후류 간섭을 함께 풀어 단지 발전량·LCOE를 계산합니다.',

    async mount(ctx) {
      const U = ctx.util;
      const W = ctx.data.wind;                 /* 풍력 자원·터빈 데이터 */
      const ELEC = ctx.data.factors.elec;      /* 전력 배출계수 0.459 kgCO₂/kWh */
      const DR = ctx.data.econ.discountRate;   /* 할인율 0.045 */
      const MAXT = 36;                         /* 미리 만들어 둘 최대 터빈 수 */
      const S2M = 12;                          /* 3D 축척: 1 scene unit = 12 m */
      const u = function (m) { return m / S2M; };   /* 미터 → scene unit */
      const HOUSE_KWH = 3600;                  /* 가구당 연 전력사용량 kWh */
      const LIFE = 20;                         /* 사업기간 년 */
      const OPEX_R = 0.025;                    /* 연간 운영비 = CAPEX의 2.5% */
      const TSR = 8;                           /* 주속비(λ) — 블레이드 회전속도 계산용 */

      /* ================================================================
         1. 조작 파라미터 (슬라이더가 바꾸는 값)
      ================================================================ */
      const P = {
        site: 0, turb: 0, n: 12, layout: 'grid',
        colD: 5, rowD: 7,        /* 열 간격 / 행 간격 (로터직경 D 배수) */
        wdir: 270,               /* 바람이 불어오는 방위 (0=북, 90=동) */
        hub: 90, k: 2.0, ang: 0, /* 허브고도 m, Weibull k, 배치각 ° */
        wake: true, spin: true
      };

      /* ================================================================
         2. 순수 계산부 — DOM·3D를 만지지 않는다
      ================================================================ */
      /* Γ(z) : Lanczos 근사 (g=7, 9계수). Weibull 척도 c 를 구할 때 필요 */
      const LZ = [0.99999999999980993, 676.5203681218851, -1259.1392167224028,
        771.32342877765313, -176.61502916214059, 12.507343278686905,
        -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7];
      function gammaFn(z) {
        if (z < 0.5) return Math.PI / (Math.sin(Math.PI * z) * gammaFn(1 - z));
        z -= 1;
        let x = LZ[0];
        for (let i = 1; i < 9; i++) x += LZ[i] / (z + i);
        const t = z + 7.5;
        return Math.sqrt(2 * Math.PI) * Math.pow(t, z + 0.5) * Math.exp(-t) * x;
      }
      /* Weibull 확률밀도 (단위 1/(m/s)) */
      function pdf(v, c, k) {
        if (v <= 0 || c <= 0) return 0;
        return (k / c) * Math.pow(v / c, k - 1) * Math.exp(-Math.pow(v / c, k));
      }
      /* 터빈 출력곡선 P(v) — 정격 이하는 v³ 보간(운동에너지 ∝ v³) */
      function powerAt(t, v) {
        if (v < t.cutIn) return 0;
        if (v < t.rateAt) {
          const a = t.cutIn * t.cutIn * t.cutIn, b = t.rateAt * t.rateAt * t.rateAt;
          return t.rated * (v * v * v - a) / (b - a);
        }
        return (v < t.cutOut) ? t.rated : 0;
      }
      /* 분포 × 출력곡선 적분 → 연평균 출력(MW) */
      function meanPower(t, c, k) {
        let s = 0; const dv = 0.25;
        for (let v = dv / 2; v < 32; v += dv) s += pdf(v, c, k) * powerAt(t, v) * dv;
        return s;
      }
      /* 두 원(로터면 R / 후류원 Rw, 중심간 거리 d)의 겹치는 면적 */
      function overlapArea(R, Rw, d) {
        if (d >= R + Rw) return 0;
        const mn = Math.min(R, Rw);
        if (d <= Math.abs(Rw - R)) return Math.PI * mn * mn;
        const a1 = Math.acos(U.clamp((d * d + R * R - Rw * Rw) / (2 * d * R), -1, 1));
        const a2 = Math.acos(U.clamp((d * d + Rw * Rw - R * R) / (2 * d * Rw), -1, 1));
        const s = Math.sqrt(Math.max(0, (-d + R + Rw) * (d + R - Rw) * (d - R + Rw) * (d + R + Rw)));
        return R * R * a1 + Rw * Rw * a2 - 0.5 * s;
      }
      /* 대수 → 격자 열·행 수 */
      function dims(n, mode) {
        if (mode === 'row') return { nc: n, nr: 1 };
        const nc = Math.max(1, Math.ceil(Math.sqrt(n)));
        return { nc: nc, nr: Math.ceil(n / nc) };
      }
      /* 배치 좌표(m) — E:동쪽(+), N:북쪽(+). ang 만큼 단지 전체를 회전 */
      function layoutOf(p, D) {
        const d = dims(p.n, p.layout);
        const Sa = p.colD * D, Sb = p.rowD * D;
        const ph = p.ang * Math.PI / 180, ca = Math.cos(ph), sa = Math.sin(ph);
        const out = [];
        for (let i = 0; i < p.n; i++) {
          const ir = Math.floor(i / d.nc), ic = i - ir * d.nc;
          let a = (ic - (d.nc - 1) / 2) * Sa;
          if (p.layout === 'stagger' && (ir % 2)) a += Sa / 2;
          const b = (ir - (d.nr - 1) / 2) * Sb;
          out.push({ i: i, ic: ic, ir: ir, E: a * ca - b * sa, N: a * sa + b * ca });
        }
        return out;
      }
      /* 터빈별 속도결손 δ (Jensen + 제곱합 중첩) */
      function deltasOf(pos, wdir, D, kw) {
        const th = wdir * Math.PI / 180, uE = -Math.sin(th), uN = -Math.cos(th);
        const R = D / 2, Ct = 0.8, base = 1 - Math.sqrt(1 - Ct);
        const out = [];
        for (let j = 0; j < pos.length; j++) {
          let ss = 0, near = 0;
          for (let i = 0; i < pos.length; i++) {
            if (i === j) continue;
            const rE = pos[j].E - pos[i].E, rN = pos[j].N - pos[i].N;
            const x = rE * uE + rN * uN;                /* 하류거리(+면 j가 하류) */
            if (x <= 1) continue;
            const lat = Math.abs(rE * uN - rN * uE);    /* 후류축과의 횡방향 거리 */
            const Rw = R + kw * x;
            if (lat >= Rw + R) continue;
            const ov = overlapArea(R, Rw, lat) / (Math.PI * R * R);
            const dv = base / Math.pow(1 + 2 * kw * x / D, 2) * ov;
            ss += dv * dv;
            if (!near || x < near) near = x;
          }
          out.push({ d: Math.min(0.95, Math.sqrt(ss)), x: near });
        }
        return out;
      }

      /* 전체 계산 — 결과 객체를 돌려준다 */
      function compute(p) {
        const site = W.sites[p.site], t = W.turbines[p.turb];
        const kw = W.wakeK[site.type];                       /* 후류 확산계수 */
        const capexKw = W.capexPerKw[site.type];
        const D = t.rotor;
        /* ① 허브고도 풍속(멱법칙) */
        const vHub = site.v80 * Math.pow(p.hub / 80, W.shear);
        /* ② Weibull 척도 c */
        const c = vHub / gammaFn(1 + 1 / p.k);
        /* ③④⑤ 배치 → 후류 → 유효풍속 */
        const pos = layoutOf(p, D);
        const dl = deltasOf(pos, p.wdir, D, kw);
        /* ⑥ 터빈별 AEP */
        const solo = meanPower(t, c, p.k) * 8760;            /* MWh — 후류 없는 1기 */
        const rows = pos.map(function (o, i) {
          const dd = dl[i].d, ratio = 1 - dd;
          const aep = meanPower(t, c * ratio, p.k) * 8760;
          return { i: i, ic: o.ic, ir: o.ir, E: o.E, N: o.N, x: dl[i].x,
                   delta: dd, v: vHub * ratio, aep: aep };
        });
        const aep = U.sum(rows.map(function (r) { return r.aep; }));   /* MWh/년 */
        /* ⑦⑧ 지표 */
        const loss = solo > 0 ? U.clamp(1 - aep / (p.n * solo), 0, 1) : 0;
        const cf = aep / (p.n * t.rated * 8760);
        const capex = p.n * t.rated * 1000 * capexKw;         /* 원 */
        const crf = DR * Math.pow(1 + DR, LIFE) / (Math.pow(1 + DR, LIFE) - 1);
        const lcoe = aep > 0 ? (capex * crf + capex * OPEX_R) / (aep * 1000) : 0;
        /* ⑨ 파급효과 */
        const homes = aep * 1000 / HOUSE_KWH;
        const co2 = aep * ELEC.v;                             /* MWh×kg/kWh = tCO₂ */
        /* 차트용 분포·출력곡선 */
        const dist = [];
        for (let v = 0; v <= 28; v++) dist.push({ v: v, f: pdf(v, c, p.k) * 100, p: powerAt(t, v) });
        return { site: site, t: t, kw: kw, D: D, vHub: vHub, c: c, rows: rows,
                 solo: solo, aep: aep, loss: loss, cf: cf, lcoe: lcoe,
                 capex: capex, homes: homes, co2: co2, dist: dist };
      }

      /* 배치 최적화 — 배치각을 3° 간격으로 훑어 유효풍속 3승합이 최대인 각 선택
         (출력 ∝ v³ 이므로 Σ(1−δ)³ 최대 = 후류손실 최소) */
      function bestAngle(p) {
        const t = W.turbines[p.turb], kw = W.wakeK[W.sites[p.site].type];
        const cand = [];
        for (let a = 0; a < 180; a += 3) cand.push(a);
        cand.push((360 - p.wdir + 360) % 180);      /* 풍향에 수직인 각(이론 해) */
        let bestA = p.ang, bestV = -1;
        cand.forEach(function (a) {
          const q = Object.assign({}, p, { ang: a });
          const dl = deltasOf(layoutOf(q, t.rotor), p.wdir, t.rotor, kw);
          const v = U.sum(dl.map(function (o) { return Math.pow(1 - o.d, 3); }));
          if (v > bestV + 1e-9) { bestV = v; bestA = a; }
        });
        return bestA;
      }

      /* ================================================================
         3. 3D 씬 구축 — mesh 는 여기서 한 번만 만든다
      ================================================================ */
      const S = await ctx.scene3d({
        camera: [120, 70, 140], shadow: false, far: 3000,
        fog: { near: 200, far: 900 }, orbit: { minDistance: 40, maxDistance: 2600 }
      });
      const T3 = THREE;

      /* 공용 지오메트리(단위 크기) — 실제 크기는 scale 로만 바꾼다 */
      const gTower = new T3.CylinderGeometry(0.5, 1, 1, 14, 1).translate(0, 0.5, 0);
      const gNac = new T3.BoxGeometry(1, 0.9, 2);
      const gBlade = new T3.BoxGeometry(0.07, 1, 0.02).translate(0, 0.5, 0);
      const gHubc = new T3.SphereGeometry(0.09, 10, 8);
      /* 후류 원뿔(속 빈 절두원뿔). 위쪽 반지름 1 = 로터반경, 아래 2.2 = D/2+k·x
         → x = 0.6D/k (육상 8D · 해상 12D) 까지의 Jensen 후류 형상과 정확히 일치 */
      const gWake = new T3.CylinderGeometry(1, 2.2, 1, 22, 1, true);

      const mBody = new T3.MeshStandardMaterial({ color: 0xe6ecf7, roughness: 0.55, metalness: 0.1 });
      const mBlade = new T3.MeshStandardMaterial({ color: 0xf4f7fd, roughness: 0.4 });

      /* 지면(바다/초지) — 잔물결을 주기 위해 분할면으로 만든다 */
      const gGround = new T3.PlaneGeometry(2600, 2600, 36, 36);
      const mGround = new T3.MeshStandardMaterial({ color: 0x1d5f52, roughness: 0.9, metalness: 0 });
      const ground = new T3.Mesh(gGround, mGround);
      ground.rotation.x = -Math.PI / 2; ground.position.y = -0.06;
      S.scene.add(ground);

      /* 500 m 격자(축척 감각용) */
      const grid = new T3.GridHelper(u(6000), 12, 0x2b3757, 0x1b2440);
      grid.material.transparent = true; grid.material.opacity = 0.28;
      grid.position.y = 0.02; S.scene.add(grid);

      /* 터빈 36기 + 후류 36개를 미리 생성 */
      const turbines = [], wakes = [];
      for (let i = 0; i < MAXT; i++) {
        const g = new T3.Group();
        const tw = new T3.Mesh(gTower, mBody);
        const nac = new T3.Mesh(gNac, mBody);
        const rot = new T3.Group();
        rot.add(new T3.Mesh(gHubc, mBody));
        for (let b = 0; b < 3; b++) {
          const bl = new T3.Mesh(gBlade, mBlade);
          bl.rotation.z = b * Math.PI * 2 / 3;
          rot.add(bl);
        }
        g.add(tw, nac, rot); g.visible = false;
        S.scene.add(g);
        turbines.push({ g: g, tw: tw, nac: nac, rot: rot, w: 0 });

        const wm = new T3.Mesh(gWake, new T3.MeshBasicMaterial({
          color: 0x22d3ee, transparent: true, opacity: 0.18,
          depthWrite: false, side: T3.DoubleSide
        }));
        wm.visible = false; S.scene.add(wm); wakes.push(wm);
      }

      /* 풍향 화살표 (국지 +Z 방향을 가리키도록 조립) */
      const arrow = new T3.Group();
      const mArrow = new T3.MeshBasicMaterial({ color: 0x7cc8ff, transparent: true, opacity: 0.85 });
      const shaft = new T3.Mesh(new T3.CylinderGeometry(0.5, 0.5, 16, 10), mArrow);
      shaft.rotation.x = Math.PI / 2; shaft.position.z = -2;
      const head = new T3.Mesh(new T3.ConeGeometry(1.6, 5, 16), mArrow);
      head.rotation.x = Math.PI / 2; head.position.z = 8.5;
      arrow.add(shaft, head); arrow.position.set(0, 34, 0);
      S.scene.add(arrow);

      /* 방위·축척 라벨 */
      const labN = ctx.three.label('북 ↑', { scale: 11, color: '#9fb3d9' });
      const labE = ctx.three.label('동 →', { scale: 11, color: '#9fb3d9' });
      const labS = ctx.three.label('격자 1칸 = 500 m', { scale: 9, color: '#7b8db3' });
      S.scene.add(labN, labE, labS);

      /* ================================================================
         4. 화면 갱신 — KPI · 3D · 차트를 한 번에
      ================================================================ */
      const kAep = ctx.ui.kpi(ctx.kpis, { label: '단지 연간 발전량', unit: 'GWh/년', tone: 'accent', bar: 0 });
      const kCf = ctx.ui.kpi(ctx.kpis, { label: '이용률(설비이용률)', unit: '%', bar: 0 });
      const kLoss = ctx.ui.kpi(ctx.kpis, { label: '후류 손실', unit: '%', bar: 0 });
      const kLcoe = ctx.ui.kpi(ctx.kpis, { label: '균등화발전원가 LCOE', unit: '원/kWh', bar: 0 });
      const kHome = ctx.ui.kpi(ctx.kpis, { label: '공급 가구수', unit: '가구' });
      const kCo2 = ctx.ui.kpi(ctx.kpis, { label: 'CO₂ 감축', unit: 'tCO₂/년' });

      const wakeCol = U.scale(['#22d3ee', '#fbbf24', '#f87171']);
      const upV = new T3.Vector3(0, 1, 0), dirV = new T3.Vector3();
      let last = null, fitR = 0, seaOn = false;

      function render(r) {
        const D = r.D, Ru = u(D / 2), hubU = u(P.hub);
        const th = P.wdir * Math.PI / 180;
        const uE = -Math.sin(th), uN = -Math.cos(th);   /* 바람이 진행하는 방향 */
        const yaw = Math.atan2(-uE, -uN);              /* 로터가 바람을 마주보는 각 */
        const wakeLen = u(0.6 * D / r.kw);             /* 후류 표시 길이 */
        dirV.set(-uE, 0, -uN).normalize();

        /* --- 터빈 --- */
        let half = 0;
        for (let i = 0; i < MAXT; i++) {
          const T = turbines[i], on = i < r.rows.length;
          T.g.visible = on;
          wakes[i].visible = on && P.wake;
          if (!on) { T.w = 0; continue; }
          const o = r.rows[i], x = u(o.E), z = u(o.N);
          T.g.position.set(x, 0, z);
          T.g.rotation.y = yaw;
          T.tw.scale.set(Math.max(0.34, Ru * 0.09), hubU, Math.max(0.34, Ru * 0.09));
          T.nac.scale.setScalar(Ru * 0.17);
          T.nac.position.set(0, hubU, 0);
          T.rot.position.set(0, hubU, Ru * 0.2);
          T.rot.scale.setScalar(Ru);
          /* 회전 각속도 ω = λ·v/R (정격 이상은 정격풍속으로 고정, 가시성 2배) */
          const vv = U.clamp(o.v, 0, r.t.rateAt);
          T.w = (o.v < r.t.cutIn || o.v >= r.t.cutOut) ? 0 : 2 * TSR * vv / (D / 2);
          half = Math.max(half, Math.abs(x), Math.abs(z));
          /* --- 후류 원뿔 --- */
          const wm = wakes[i];
          wm.scale.set(Ru, wakeLen, Ru);
          wm.position.set(x + dirV.x * -wakeLen / 2, hubU, z + dirV.z * -wakeLen / 2);
          wm.quaternion.setFromUnitVectors(upV, dirV);
          wm.material.color.set(wakeCol(U.clamp(o.delta * 3, 0, 1)));
          wm.material.opacity = 0.1 + U.clamp(o.delta * 2.4, 0, 0.42);
        }

        /* --- 지면: 해상은 바다색+잔물결, 육상은 초지색 --- */
        seaOn = r.site.type === 'offshore';
        mGround.color.set(seaOn ? 0x0b3a5c : 0x1f5a3a);
        if (!seaOn) flattenSea();

        /* --- 풍향 화살표·라벨 --- */
        arrow.rotation.y = Math.atan2(uE, uN);
        arrow.position.y = hubU + u(D) * 0.7 + 8;
        const m = half + 26;
        labN.position.set(0, 6, m); labE.position.set(m, 6, 0);
        labS.position.set(0, 2, -m);

        /* --- 카메라 자동 맞춤(급격히 달라질 때만) --- */
        const want = U.clamp(half * 2.5 + 95, 140, 2400);
        if (!fitR || Math.abs(want - fitR) / fitR > 0.16) { S.controls.set(want); fitR = want; }

        /* --- KPI --- */
        const gwh = r.aep / 1000;
        kAep.set(U.fmt(gwh, 1), { sub: r.rows.length + '기 · 설비 ' + U.fmt(r.rows.length * r.t.rated, 1) + ' MW',
          bar: U.clamp(gwh / 900, 0, 1) });
        kCf.set(U.fmt(r.cf * 100, 1), { sub: '허브풍속 ' + U.fmt(r.vHub, 2) + ' m/s',
          tone: r.cf > 0.32 ? 'ok' : (r.cf > 0.24 ? 'mid' : 'bad'), bar: U.clamp(r.cf / 0.5, 0, 1) });
        kLoss.set(U.fmt(r.loss * 100, 1), { sub: '단독 1기 ' + U.fmt(r.solo / 1000, 1) + ' GWh 기준',
          tone: r.loss < 0.06 ? 'ok' : (r.loss < 0.13 ? 'mid' : 'bad'), bar: U.clamp(r.loss / 0.35, 0, 1) });
        kLcoe.set(U.fmt(r.lcoe, 0), { sub: '총사업비 ' + U.won(r.capex),
          tone: r.lcoe < 110 ? 'ok' : (r.lcoe < 160 ? 'mid' : 'bad'), bar: U.clamp(r.lcoe / 300, 0, 1) });
        kHome.set(U.fmtKR(r.homes), { sub: '가구당 연 3,600 kWh 가정' });
        kCo2.set(U.fmtKR(r.co2), { sub: '전력 대체 ' + ELEC.v + ' kgCO₂/kWh' });

        ctx.setStatus('허브풍속 ' + U.fmt(r.vHub, 1) + ' m/s · 후류손실 ' + U.fmt(r.loss * 100, 1) +
          '% · 이용률 ' + U.fmt(r.cf * 100, 1) + '%');

        /* --- 차트 --- */
        ch1.data.labels = r.dist.map(function (d) { return d.v; });
        ch1.data.datasets[0].data = r.dist.map(function (d) { return d.f; });
        ch1.data.datasets[1].data = r.dist.map(function (d) { return d.p; });
        ch1.update('none');
        ch2.data.labels = r.rows.map(function (o) { return (o.i + 1) + '호'; });
        ch2.data.datasets[0].data = r.rows.map(function (o) { return o.aep / 1000; });
        ch2.data.datasets[0].backgroundColor = r.rows.map(function (o) { return wakeCol(U.clamp(o.delta * 3, 0, 1)); });
        ch2.update('none');
        last = r;
      }

      function flattenSea() {
        const pa = gGround.attributes.position;
        for (let i = 0; i < pa.count; i++) pa.setZ(i, 0);
        pa.needsUpdate = true;
      }

      /* ================================================================
         5. 보조 차트
      ================================================================ */
      const h1 = ctx.auxBox({ title: '① Weibull 풍속분포와 터빈 출력곡선',
        note: '막대=허브고도 풍속의 발생확률(%), 선=해당 풍속에서의 터빈 출력(MW). 두 곡선이 겹치는 구간이 발전량을 만듭니다.',
        height: 210 });
      const h2 = ctx.auxBox({ title: '② 터빈별 연간 발전량',
        note: '앞줄 터빈의 후류에 들어간 터빈은 막대가 낮고 색이 붉어집니다(속도결손 큼).',
        height: 200 });

      const ch1 = await ctx.chart(h1, {
        type: 'bar',
        data: { labels: [], datasets: [
          { label: '발생확률 (%/1m·s⁻¹)', data: [], backgroundColor: 'rgba(34,211,238,.42)',
            borderColor: '#22d3ee', borderWidth: 1, yAxisID: 'y', order: 2 },
          { type: 'line', label: '터빈 출력 (MW)', data: [], borderColor: '#fbbf24',
            borderWidth: 2, pointRadius: 0, tension: 0.15, fill: false, yAxisID: 'y1', order: 1 }
        ] },
        options: { maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          scales: {
            x: { title: { display: true, text: '풍속 (m/s)' }, grid: { display: false } },
            y: { position: 'left', beginAtZero: true, title: { display: true, text: '발생확률 (%)' } },
            y1: { position: 'right', beginAtZero: true, title: { display: true, text: '출력 (MW)' },
                  grid: { drawOnChartArea: false } }
          },
          plugins: { legend: { labels: { boxWidth: 10 } } } }
      });
      const ch2 = await ctx.chart(h2, {
        type: 'bar',
        data: { labels: [], datasets: [{ label: '연간 발전량 (GWh)', data: [], backgroundColor: '#22d3ee', borderWidth: 0 }] },
        options: { maintainAspectRatio: false,
          scales: { x: { grid: { display: false }, ticks: { maxRotation: 0, autoSkip: true } },
                    y: { beginAtZero: true, title: { display: true, text: 'GWh/년' } } },
          plugins: { legend: { display: false } } }
      });

      /* ================================================================
         6. 조작 패널
      ================================================================ */
      const refresh = U.raf(function () { render(compute(P)); });
      const f0 = function (v) { return U.fmt(v, 0); };      /* 정수 표시 */
      const f1 = function (v) { return U.fmt(v, 1); };      /* 소수 1자리 */

      const g1 = ctx.ui.group(ctx.controls, '📍 입지와 터빈');
      const wSite = ctx.ui.select(g1, { label: '풍력 자원 지점',
        options: W.sites.map(function (s, i) {
          return { v: i, t: s.name + ' — 80 m 풍속 ' + s.v80 + ' m/s (' + (s.type === 'offshore' ? '해상' : '육상') + ')' };
        }), value: 0,
        help: '지상 80 m 기준 연평균 풍속입니다. 해상은 난류가 약해 후류가 더 멀리 뻗습니다(확산계수 0.05).',
        onChange: function (v) { P.site = +v; P.k = W.sites[P.site].k; wK.set(P.k, true); refresh(); } });
      const wTurb = ctx.ui.select(g1, { label: '터빈 모델',
        options: W.turbines.map(function (t, i) {
          return { v: i, t: t.name + ' · 로터 ' + t.rotor + ' m' };
        }), value: 0,
        help: '정격출력(MW)과 로터직경 D(m)이 함께 커집니다. 터빈 간격은 모두 D의 배수로 계산됩니다.',
        onChange: function (v) { P.turb = +v; P.hub = W.turbines[P.turb].hub; wHub.set(P.hub, true); refresh(); } });

      const g2 = ctx.ui.group(ctx.controls, '🗺️ 배치');
      const wN = ctx.ui.slider(g2, { label: '터빈 대수', min: 1, max: MAXT, step: 1, value: P.n, unit: '기', fmt: f0,
        help: '많이 세우면 총발전량은 늘지만 서로 바람을 가려 1기당 발전량은 줄어듭니다.',
        onChange: function (v) { P.n = v; refresh(); } });
      const wLay = ctx.ui.segment(g2, { label: '배치 형태', value: 'grid',
        options: [{ v: 'grid', t: '격자' }, { v: 'row', t: '일렬' }, { v: 'stagger', t: '엇배치' }],
        help: '엇배치는 뒷줄을 반 칸 옆으로 밀어 앞줄 후류를 비켜 갑니다.',
        onChange: function (v) { P.layout = v; refresh(); } });
      const wCol = ctx.ui.slider(g2, { label: '열 간격(좌우)', min: 2, max: 12, step: 0.5, value: P.colD, unit: 'D', fmt: f1,
        help: 'D는 로터직경(m). 한 줄 안에서 옆 터빈까지의 거리입니다. 통상 3~5 D.',
        onChange: function (v) { P.colD = v; refresh(); } });
      const wRow = ctx.ui.slider(g2, { label: '행 간격(앞뒤)', min: 2, max: 12, step: 0.5, value: P.rowD, unit: 'D', fmt: f1,
        help: '줄과 줄 사이 거리. 후류가 충분히 회복되려면 보통 7 D 이상이 필요합니다.',
        onChange: function (v) { P.rowD = v; refresh(); } });
      const wAng = ctx.ui.slider(g2, { label: '배치 각도', min: 0, max: 179, step: 1, value: P.ang, unit: '°', fmt: f0,
        help: '단지 전체를 회전시킵니다. 아래 「배치 최적화」가 후류손실이 가장 작은 각을 찾아 줍니다.',
        onChange: function (v) { P.ang = v; refresh(); } });

      const g3 = ctx.ui.group(ctx.controls, '🌬️ 바람 조건');
      const wDir = ctx.ui.slider(g3, { label: '풍향(불어오는 방위)', min: 0, max: 360, step: 5, value: P.wdir, unit: '°', fmt: f0,
        help: '0°=북풍, 90°=동풍, 270°=서풍. 바람이 줄과 나란해지면 후류손실이 급증합니다.',
        onChange: function (v) { P.wdir = v; refresh(); } });
      const wHub = ctx.ui.slider(g3, { label: '허브 고도', min: 60, max: 180, step: 5, value: P.hub, unit: 'm', fmt: f0,
        help: '높을수록 바람이 셉니다: v = v₈₀×(h/80)^0.14. 120 m면 80 m보다 약 6% 빨라집니다.',
        onChange: function (v) { P.hub = v; refresh(); } });
      const wK = ctx.ui.slider(g3, { label: 'Weibull 형상계수 k', min: 1.5, max: 3, step: 0.05, value: P.k,
        help: 'k가 크면 풍속이 평균 근처에 몰리고, 작으면 강풍·약풍이 뒤섞입니다(평균 풍속은 그대로).',
        onChange: function (v) { P.k = v; refresh(); } });

      const g4 = ctx.ui.group(ctx.controls, '👁️ 표시와 도구');
      const wWake = ctx.ui.toggle(g4, { label: '후류 시각화', value: true,
        help: '터빈 뒤로 뻗는 반투명 원뿔이 후류입니다. 파랑→노랑→빨강 순으로 속도결손이 큽니다.',
        onChange: function (v) { P.wake = v; refresh(); } });
      const wSpin = ctx.ui.toggle(g4, { label: '블레이드 회전', value: true,
        help: '회전 속도는 각 터빈이 실제로 받는 풍속(후류 반영)에 비례합니다.',
        onChange: function (v) { P.spin = v; } });
      ctx.ui.buttonRow(g4, [
        { label: '배치 최적화', variant: 'accent', onClick: function () {
            P.ang = bestAngle(P); wAng.set(P.ang, true);
            render(compute(P));
            ctx.notify('배치각 ' + P.ang + '° 로 정렬 — 후류손실 ' + U.pct(last.loss * 100, 1));
          } },
        { label: '기본값', onClick: function () {
            P.site = 0; P.turb = 0; P.n = 12; P.layout = 'grid';
            P.colD = 5; P.rowD = 7; P.wdir = 270; P.hub = 90; P.k = 2.0; P.ang = 0;
            P.wake = true; P.spin = true;
            wSite.set(0, true); wTurb.set(0, true); wN.set(12, true); wLay.set('grid', true);
            wCol.set(5, true); wRow.set(7, true); wDir.set(270, true); wHub.set(90, true);
            wK.set(2.0, true); wAng.set(0, true); wWake.set(true, true); wSpin.set(true, true);
            render(compute(P));
            ctx.notify('설정을 기본값으로 되돌렸습니다');
          } }
      ]);
      ctx.ui.note(g4, '💡 3D 조작: 왼쪽 드래그=회전 · 휠=확대/축소 · 오른쪽 드래그=이동');

      /* ================================================================
         7. 애니메이션 (자체 rAF 금지 — onFrame 안에서만)
      ================================================================ */
      S.onFrame(function (dt, t) {
        if (P.spin) {
          for (let i = 0; i < MAXT; i++) {
            const T = turbines[i];
            if (T.g.visible && T.w) T.rot.rotation.z += T.w * dt;
          }
        }
        if (seaOn) {                                   /* 바다 잔물결 */
          const pa = gGround.attributes.position;
          for (let i = 0; i < pa.count; i++) {
            const x = pa.getX(i), y = pa.getY(i);
            pa.setZ(i, Math.sin(x * 0.055 + t * 1.1) * 0.28 + Math.sin(y * 0.041 - t * 0.85) * 0.22);
          }
          pa.needsUpdate = true;
        }
      });

      /* ================================================================
         8. 계산식 탭 (필수)
      ================================================================ */
      ctx.ui.formula(ctx.info, {
        title: '① 허브고도 풍속 — 멱법칙',
        desc: '자원지도의 80 m 풍속을 실제 허브 높이로 끌어올립니다.',
        eq: ['v_hub = v₈₀ × ( h / 80 )^α ,  α = ' + W.shear],
        list: ['v₈₀ : 지상 80 m 연평균 풍속(m/s)', 'h : 허브 고도(m)',
          'α : 풍속전단지수. 육상 거칠기 기준 0.14 (해상은 실제로 0.10 안팎으로 더 작습니다)']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 풍속분포와 발전량',
        desc: '연평균 풍속만으로는 발전량을 알 수 없습니다. 풍속의 확률분포(Weibull)에 출력곡선을 곱해 적분합니다.',
        eq: ['c = v̄ / Γ(1 + 1/k)',
          'f(v) = (k/c)·(v/c)^(k−1)·exp( −(v/c)^k )',
          'P(v) = P_r · (v³ − v_in³) / (v_r³ − v_in³)   (v_in ≤ v < v_r)',
          'AEP = 8760 h × Σ f(v)·P(v)·Δv        (Δv = 0.25 m/s)'],
        list: ['Γ : 감마함수(Lanczos 9계수 근사를 코드에 직접 구현)',
          'k : 형상계수. 지점별 1.9~2.3', 'P_r : 정격출력, v_in : 시동, v_r : 정격, v_out : 종단 풍속',
          '정격 이하 구간을 v³ 로 보간하는 것은 바람의 운동에너지가 v³에 비례하기 때문입니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ Jensen(Park) 후류모델',
        desc: '앞 터빈이 바람에서 에너지를 빼앗아 뒤쪽 풍속이 느려집니다. 후류는 하류로 갈수록 원뿔처럼 퍼지며 회복됩니다.',
        eq: ['δ = ( 1 − √(1 − C_t) ) / ( 1 + 2k·x/D )² × (A_겹침 / A_로터)',
          'R_w = D/2 + k·x',
          'δ_total = √( Σ δᵢ² )   →   v_i = v_hub · ( 1 − δ_total )',
          '후류손실 = 1 − AEP_단지 / ( N × AEP_단독1기 )'],
        list: ['C_t = 0.8 : 추력계수(정격 이하 운전 대표값)',
          'k : 후류 확산계수 — 육상 ' + W.wakeK.onshore + ' / 해상 ' + W.wakeK.offshore,
          'x : 하류거리(m), D : 로터직경(m)',
          'A_겹침 : 후류원과 하류 로터면이 겹치는 면적(두 원의 렌즈면적 공식)',
          'δ 를 제곱합으로 합치는 방식은 Katic(1986) 중첩모델입니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 경제성과 파급효과',
        eq: ['CRF = r(1+r)ⁿ / ((1+r)ⁿ − 1) ,  r = ' + DR + ', n = ' + LIFE + '년',
          'LCOE = ( CAPEX·CRF + CAPEX×2.5% ) / AEP',
          '이용률 = AEP / ( N × P_r × 8760 )',
          '공급 가구수 = AEP / 3,600 kWh ,  감축량 = AEP × ' + ELEC.v + ' kgCO₂/kWh'],
        list: ['CAPEX : 육상 ' + U.fmtKR(W.capexPerKw.onshore) + '원/kW · 해상 ' + U.fmtKR(W.capexPerKw.offshore) + '원/kW',
          '계통연계·보상비용·금융조건은 제외한 단순 비교용 값입니다']
      });
      ctx.ui.note(ctx.info,
        '⚠️ <b>한 방향 바람만 계산합니다.</b> 실제 후류손실은 1년치 풍향빈도(바람장미)로 가중평균하므로 ' +
        '여기 값보다 완만해집니다. 지형·난류강도·후류 회복 지연, 계통제약, 이용가능률(약 97%)도 반영하지 않았습니다. ' +
        '3D의 타워 두께와 파도 높이는 보기 쉽도록 과장했고 블레이드 회전속도는 λ=8 기준값의 2배입니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>지점 풍속·형상계수 k</b>: ' + W.note,
        '<b>후류 확산계수 k</b>: Jensen(1983)·Katic(1986) 이후 통용되는 육상 0.075 / 해상 0.05',
        '<b>추력계수 C_t = 0.8</b>: 정격 이하 정상운전 구간의 대표값(문헌 범위 0.7~0.9)',
        '<b>주속비 λ = 8</b>: 3엽 수평축 풍력터빈의 통상 설계 범위 7~9',
        '<b>배출계수 ' + ELEC.v + ' kgCO₂/kWh</b>: ' + ELEC.note,
        '<b>설치단가</b>: data.js 가정값(원/kW). 실제 사업비는 입지·계통연계 조건에 따라 크게 달라집니다',
        '<b>할인율 ' + (DR * 100) + '% · 사업기간 ' + LIFE + '년 · 운영비 CAPEX의 2.5%/년</b>: 재생에너지 LCOE 산정에 통용되는 가정 범위',
        '<b>가구당 3,600 kWh</b>: 월 300 kWh × 12개월 기준'
      ]);

      /* ================================================================
         9. CSV 내보내기 · 정리
      ================================================================ */
      ctx.registerExport(function () {
        const r = last || compute(P);
        const rows = [
          ['풍력단지 발전량·후류 시뮬레이터 결과'],
          ['지점', r.site.name, '유형', r.site.type === 'offshore' ? '해상' : '육상'],
          ['터빈', r.t.name, '로터직경(m)', r.D, '허브고도(m)', P.hub],
          ['풍향(°)', P.wdir, '배치', P.layout, '배치각(°)', P.ang,
            '열간격(D)', P.colD, '행간격(D)', P.rowD],
          ['허브풍속(m/s)', U.round(r.vHub, 3), 'Weibull c', U.round(r.c, 3), 'k', P.k],
          ['단지 AEP(GWh/년)', U.round(r.aep / 1000, 2), '이용률(%)', U.round(r.cf * 100, 2),
            '후류손실(%)', U.round(r.loss * 100, 2), 'LCOE(원/kWh)', U.round(r.lcoe, 1)],
          ['공급가구수', Math.round(r.homes), 'CO2감축(tCO2/년)', Math.round(r.co2)],
          [],
          ['터빈번호', '열', '행', '동서좌표(m)', '남북좌표(m)', '최근접 상류거리(m)',
            '속도결손δ', '유효풍속(m/s)', 'AEP(GWh/년)']
        ];
        r.rows.forEach(function (o) {
          rows.push([o.i + 1, o.ic + 1, o.ir + 1, U.round(o.E, 1), U.round(o.N, 1),
            o.x ? U.round(o.x, 1) : '', U.round(o.delta, 4), U.round(o.v, 3), U.round(o.aep / 1000, 4)]);
        });
        return rows;
      });

      ctx.onDispose(function () {
        /* scene3d 가 씬 안의 지오메트리·재질을 해제하므로 참조만 끊는다 */
        turbines.length = 0; wakes.length = 0; last = null;
      });

      /* ================================================================
         10. 첫 렌더
      ================================================================ */
      refresh();
    }
  });
})(window.ClimateSim);
