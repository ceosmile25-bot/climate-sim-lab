/* =====================================================================
   우리집 탄소발자국 계산기 — 고지서 숫자를 넣으면 1년 배출량이 나옵니다
   사용 라이브러리: three.js r160(배출 구름 · 상쇄 숲), Chart.js 4(비중 · 비교 그래프)
   ---------------------------------------------------------------------
   핵심 계산식 (아주 단순합니다. "쓴 양 × 배출계수" 의 합입니다)
     1) 항목별 배출   E_i = 활동량_i × 배출계수_i            [kgCO₂/년]
     2) 총 배출       E   = Σ E_i → tCO₂/년,  1인당 = E ÷ 가구원수
     3) 상쇄 나무     N   = E(kg) ÷ 6.6 kgCO₂  (30년생 소나무 1그루 연간 흡수량)
     4) 개선 효과     ΔE  = E(지금) − E(개선 시나리오를 켰을 때)
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'my-footprint',
    title: '우리집 탄소발자국 계산기',
    icon: '🌱',
    category: 'sink',
    tags: ['탄소발자국', '고지서', '전기요금', '도시가스', '자동차', '식단', '항공',
           '개인감축', 'footprint', 'lifestyle', 'carbon'],
    libs: ['Three.js r160', 'Chart.js 4'],
    needs: ['three', 'chart'],
    summary: '전기·가스·수도·자동차·항공·식단 숫자를 넣어 우리집 1년 탄소발자국과 상쇄에 필요한 나무 수를 계산합니다.',

    async mount(ctx) {
      const U   = ctx.util;
      const F   = ctx.data.factors;                /* 배출계수 (전기 0.459 등) */
      const L   = ctx.data.life;                   /* 생활 기준값 (식단·1인당 배출) */
      const FR  = ctx.data.forest;                 /* 산림 (나무 1그루 흡수량) */
      const EFF = ctx.data.transport.efficiency;   /* 차종별 연비·전비 */
      const FP  = ctx.data.econ.fuelPrice;         /* 연료·전기·가스 단가(원) */
      const AVG = L.avgHouse;                      /* 우리나라 평균 가구 사용량 */

      /* 대중교통 평균 배출계수 — 시내버스 약 0.08, 지하철 약 0.03 kgCO₂/인·km 의 중간값 */
      const TRANSIT_KG_KM = 0.05;

      /* 자동차 연료별 (배출계수 f, 소비자가격 p, 이름 n) */
      const FUEL = {
        gasoline: { f: F.gasoline.v, p: FP.gasoline, n: '휘발유' },
        diesel:   { f: F.diesel.v,   p: FP.diesel,   n: '경유' },
        lpg:      { f: F.lpg.v,      p: FP.lpg,      n: 'LPG' }
      };

      /* 자동차 종류 — data.js 의 transport.efficiency 키를 그대로 씁니다 */
      const CAR_NAME = { none: '없음 (자동차를 안 씁니다)', gasoline: '휘발유차', diesel: '경유차',
                         lpgCar: 'LPG차', hybrid: '하이브리드차', ev: '전기차' };
      const CAR_OPTS = ['none', 'gasoline', 'diesel', 'lpgCar', 'hybrid', 'ev'].map(function (id) {
        const e = EFF[id];
        if (!e) return { v: id, t: CAR_NAME[id] };
        return { v: id, t: CAR_NAME[id] + ' (' + (e.kmKwh ? e.kmKwh + ' km/kWh' : e.kmL + ' km/L') + ')' };
      });

      /* 식단 6종 — 1인 1일 배출량(kgCO₂)을 라벨에 함께 보여줍니다 */
      const DIET_NAME = { meatHeavy: '고기 많이 (거의 매 끼)', average: '보통 한국 식단',
                          lowMeat: '고기 조금 (주 2~3회)', pescatarian: '생선·해산물 위주',
                          vegetarian: '채식 (달걀·우유 포함)', vegan: '완전 채식 (비건)' };
      const DIET_OPTS = ['meatHeavy', 'average', 'lowMeat', 'pescatarian', 'vegetarian', 'vegan']
        .map(function (id) { return { v: id, t: DIET_NAME[id] + ' · ' + L.dietKgPerDay[id] + ' kg/일' }; });

      /* 배출 항목 7가지 (도넛 차트 · CSV 순서와 같습니다) */
      const ITEMS = [
        { key: 'elec',    t: '⚡ 전기',        c: '#fbbf24' },
        { key: 'gas',     t: '🔥 도시가스',    c: '#fb923c' },
        { key: 'ww',      t: '🚰 수도·폐기물', c: '#22d3ee' },
        { key: 'car',     t: '🚗 자동차',      c: '#f87171' },
        { key: 'transit', t: '🚌 대중교통',    c: '#a3e635' },
        { key: 'fly',     t: '✈️ 항공',        c: '#c084fc' },
        { key: 'diet',    t: '🍽️ 식단',        c: '#3ddc97' }
      ];

      /* ── 1) 파라미터 — 조작 패널이 바꾸는 값 (월 단위 입력, 항공만 연 단위) ─────────── */
      const DEF = {
        persons: 3,
        elecKwh: 350, gasM3: 60, waterM3: 15, wasteKg: 8,
        car: 'gasoline', carKm: 1100, transitKm: 200, flightKm: 900,
        diet: 'average',
        sLed: false, sTransit: false, sVeg: false
      };
      const P = Object.assign({}, DEF);

      /* ── 2) 순수 계산 (DOM·3D 를 만지지 않습니다) ──────────────────────── */

      /* 자동차 1년 주행거리 → 연료 사용량·배출량·연료비
         내연차: km ÷ 연비(km/L) = L,  전기차: km ÷ 전비(km/kWh) = kWh */
      function carUse(km) {
        const e = EFF[P.car];
        if (P.car === 'none' || !e || !(km > 0)) return { kg: 0, cost: 0, use: 0, unit: '', fuel: '' };
        if (e.kmKwh) {
          const kwh = km / Math.max(e.kmKwh, 0.1);
          return { kg: kwh * F.elec.v, cost: kwh * FP.elecKwh, use: kwh, unit: 'kWh', fuel: '전기' };
        }
        const fu = FUEL[e.fuel] || FUEL.gasoline;
        const lit = km / Math.max(e.kmL, 0.1);
        return { kg: lit * fu.f, cost: lit * fu.p, use: lit, unit: 'L', fuel: fu.n };
      }

      /* 한 가지 설정에 대한 1년 배출량·에너지비용 한 묶음.
         cut = {elec, car, diet} : 각 항목의 감축률(0~1). 개선 시나리오에서 씁니다. */
      function bundle(cut) {
        const persons = U.clamp(Math.round(P.persons) || 1, 1, 7);      /* 0으로 나누기 방어 */
        const elecKwh = Math.max(0, P.elecKwh)   * 12 * (1 - cut.elec); /* 월 → 년 */
        const gasM3   = Math.max(0, P.gasM3)     * 12;
        const waterM3 = Math.max(0, P.waterM3)   * 12;
        const wasteKg = Math.max(0, P.wasteKg)   * 52;                  /* 주 → 년 */

        const hasCar   = (P.car !== 'none') && !!EFF[P.car];
        const carKmAll = hasCar ? Math.max(0, P.carKm) * 12 : 0;
        const carKm    = carKmAll * (1 - cut.car);
        const moved    = carKmAll * cut.car;                            /* 대중교통으로 옮긴 거리 */
        const transitKm = Math.max(0, P.transitKm) * 12 + moved;
        const flyKm     = Math.max(0, P.flightKm);
        const car = carUse(carKm);
        const dietDay = L.dietKgPerDay[P.diet] || L.dietKgPerDay.average;

        const kg = {
          elec:    elecKwh * F.elec.v,
          gas:     gasM3   * F.cityGas.v,
          ww:      waterM3 * F.water.v + wasteKg * F.waste.v,
          car:     car.kg,
          transit: transitKm * TRANSIT_KG_KM,
          fly:     flyKm * L.flightKgPerKm,
          diet:    dietDay * 365 * persons * (1 - cut.diet)
        };
        let total = 0;
        ITEMS.forEach(function (it) { total += (kg[it.key] || 0); });

        /* 연간 에너지비용 = 전기 + 도시가스 + 자동차 연료비 */
        const cost = elecKwh * FP.elecKwh + gasM3 * FP.cityGasM3 + car.cost;

        return { persons: persons, kg: kg, total: total, cost: cost, dietDay: dietDay,
                 elecKwh: elecKwh, gasM3: gasM3, waterM3: waterM3, wasteKg: wasteKg,
                 carKm: carKm, transitKm: transitKm, flyKm: flyKm, car: car };
      }

      function compute() {
        const base = bundle({ elec: 0, car: 0, diet: 0 });               /* 지금 상태 */
        const imp  = bundle({ elec: P.sLed ? 0.12 : 0,                   /* 개선 시나리오 */
                              car:  P.sTransit ? 0.30 : 0,
                              diet: P.sVeg ? 0.08 : 0 });
        const totalT = base.total / 1000;                                /* kg → t */
        const perCap = totalT / base.persons;
        const trees  = base.total / FR.oneTreeKg;                        /* 상쇄 나무 그루수 */
        return {
          b: base, i: imp,
          totalT: totalT, perCap: perCap,
          vsNat: L.nationalPerCapita > 0 ? perCap / L.nationalPerCapita * 100 : 0,
          trees: trees, ha: trees / FR.treePerHa,
          saveT:   (base.total - imp.total) / 1000,
          saveWon: base.cost - imp.cost,
          anyPlan: !!(P.sLed || P.sTransit || P.sVeg)
        };
      }

      /* ── 3) 3D — 위에는 배출량 구름, 아래에는 상쇄에 필요한 숲 ───────────────── */
      const S = await ctx.scene3d({ camera: [17, 13, 21], shadow: true, fog: { near: 48, far: 170 } });
      S.controls.set(34, Math.PI * 0.28, Math.PI * 0.36);
      S.controls.saveHome();

      const rnd = U.rng(20260730);        /* 시드 고정 → 새로고침해도 같은 숲 배치 */

      /* 초지 섬 */
      const island = new THREE.Mesh(new THREE.CylinderGeometry(15, 15.6, 0.9, 56),
        new THREE.MeshStandardMaterial({ color: 0x24503a, roughness: 0.95, metalness: 0 }));
      island.position.y = -0.45;
      island.receiveShadow = true;
      S.scene.add(island);

      /* --- 상쇄 숲: InstancedMesh 2개(줄기 Cylinder + 수관 Cone)로 최대 600그루 --- */
      const MAX_TREE = 600;
      const trunkGeo = new THREE.CylinderGeometry(0.10, 0.16, 1, 6);
      trunkGeo.translate(0, 0.5, 0);                       /* 밑면을 y=0 에 맞춤 */
      const crownGeo = new THREE.ConeGeometry(0.5, 1, 7);
      crownGeo.translate(0, 0.5, 0);
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4423, roughness: 0.9 });
      const crownMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62 });
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, MAX_TREE);
      const crowns = new THREE.InstancedMesh(crownGeo, crownMat, MAX_TREE);
      [trunks, crowns].forEach(function (m) {
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.castShadow = true; m.receiveShadow = true; m.frustumCulled = false;
        S.scene.add(m);
      });

      /* 나무 자리 — 황금각(2.39996 rad) 배치로 고르게 퍼뜨리고 약간 흔들어 자연스럽게.
         ⚠️ instanceColor 는 setColorAt 을 한 번도 부르지 않으면 null 이므로 여기서 미리 채웁니다. */
      const SPOT = [], _col = new THREE.Color();
      for (let i = 0; i < MAX_TREE; i++) {
        const a = i * 2.399963, rr = 2.2 + 11.3 * Math.sqrt((i + 0.5) / MAX_TREE);
        SPOT.push({ x: Math.cos(a) * rr + (rnd() - 0.5) * 0.8, z: Math.sin(a) * rr + (rnd() - 0.5) * 0.8,
                    s: 0.55 + rnd() * 0.45, rot: rnd() * Math.PI * 2 });
        _col.set(U.mix('#166534', '#5ed77f', rnd()));
        crowns.setColorAt(i, _col);
      }
      if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;

      /* 인스턴스 행렬 갱신용 임시 객체 (매 프레임 new 하지 않기) */
      const _m = new THREE.Matrix4(), _p = new THREE.Vector3();
      const _q = new THREE.Quaternion(), _sc = new THREE.Vector3();
      const _UP = new THREE.Vector3(0, 1, 0);

      /* shownF = 보여줄 나무 수(소수). 마지막 한 그루는 소수부만큼 자라는 중입니다. */
      function applyTrees(shownF) {
        for (let i = 0; i < MAX_TREE; i++) {
          const sp = SPOT[i];
          const g = U.clamp(shownF - i, 0, 1);            /* 0 이면 scale 0 = 안 보임 */
          const s = sp.s * g;
          _q.setFromAxisAngle(_UP, sp.rot);
          _p.set(sp.x, 0, sp.z);            _sc.set(s, s * 1.15, s);
          _m.compose(_p, _q, _sc); trunks.setMatrixAt(i, _m);
          _p.set(sp.x, s * 1.05, sp.z);     _sc.set(s * 1.35, s * 2.0, s * 1.35);
          _m.compose(_p, _q, _sc); crowns.setMatrixAt(i, _m);
        }
        trunks.instanceMatrix.needsUpdate = true;
        crowns.instanceMatrix.needsUpdate = true;
      }

      /* --- 배출량 구름: 총 배출량이 크면 커지고 짙어지고 검게 변합니다 --- */
      const CLOUD_COL = U.scale(['#bfe4ff', '#d7e3ee', '#93a0ae', '#4d545c', '#1b1e23']);
      const cloudMat = new THREE.MeshStandardMaterial({ color: 0xbfe4ff, roughness: 1, metalness: 0,
        transparent: true, opacity: 0.45 });
      const puffGeo = new THREE.SphereGeometry(1, 16, 12);
      const cloud = new THREE.Group();
      cloud.position.set(0, 9.4, 0);
      for (let i = 0; i < 12; i++) {
        const pf = new THREE.Mesh(puffGeo, cloudMat);
        const a = rnd() * Math.PI * 2, rr = rnd() * 2.7;
        pf.position.set(Math.cos(a) * rr, (rnd() - 0.5) * 1.0, Math.sin(a) * rr * 0.75);
        pf.scale.setScalar(0.85 + rnd() * 0.95);
        cloud.add(pf);
      }
      S.scene.add(cloud);

      /* V = 목표값(계산 결과), C = 화면에 실제로 그려지는 현재값 → onFrame 에서 부드럽게 따라갑니다 */
      const V = { cloud: 1, dark: 0, trees: 0 };
      const C = { cloud: 1, dark: 0, trees: 0 };
      let treeApplied = -1;
      applyTrees(0);

      S.onFrame(function (dt, el) {
        const k = U.clamp(dt * 3.2, 0, 1);                /* 지수 감쇠 보간(lerp) */
        C.cloud += (V.cloud - C.cloud) * k;
        C.dark  += (V.dark  - C.dark)  * k;
        C.trees += (V.trees - C.trees) * k;

        cloud.scale.setScalar(C.cloud);
        cloud.rotation.y = el * 0.055;
        cloud.position.y = 9.4 + Math.sin(el * 0.6) * 0.3;
        cloudMat.color.set(CLOUD_COL(C.dark));
        cloudMat.opacity = U.lerp(0.32, 0.92, C.dark);

        if (Math.abs(C.trees - treeApplied) > 0.02) { treeApplied = C.trees; applyTrees(C.trees); }
      });

      /* ── 4) KPI 6개 (그릇을 먼저 만들고 render 가 채웁니다) ─────────────────── */
      const kTot   = ctx.ui.kpi(ctx.kpis, { label: '연간 총 배출',   unit: 'tCO₂/년', tone: 'accent' });
      const kPer   = ctx.ui.kpi(ctx.kpis, { label: '1인당 배출',     unit: 'tCO₂/년', bar: 0 });
      const kNat   = ctx.ui.kpi(ctx.kpis, { label: '국가평균 대비',  unit: '%',       bar: 0 });
      const kTree  = ctx.ui.kpi(ctx.kpis, { label: '상쇄 필요 나무', unit: '그루',    tone: 'ok' });
      const kCost  = ctx.ui.kpi(ctx.kpis, { label: '연간 에너지비용', unit: '원' });
      const kSave  = ctx.ui.kpi(ctx.kpis, { label: '개선 시 절감량', unit: 'tCO₂/년' });

      /* ── 5) 보조 패널 2개 ──────────────────────────────────── */
      const auxrow = ctx.auxRow();
      const hostMix = ctx.auxBox({ host: auxrow, title: '🍩 항목별 배출 비중',
        note: '어디를 줄이면 효과가 큰지 한눈에 보입니다. 조각이 클수록 배출이 많은 항목입니다.' });
      const hostCmp = ctx.auxBox({ host: auxrow, title: '📏 나는 어디쯤일까?',
        note: '내 1인당 배출을 국가·세계 평균, 2030 목표, 1.5℃ 정합 수준과 나란히 비교합니다.' });

      const cMix = await ctx.chart(hostMix, {
        type: 'doughnut',
        data: { labels: ITEMS.map(function (i) { return i.t; }),
                datasets: [{ data: ITEMS.map(function () { return 0; }),
                             backgroundColor: ITEMS.map(function (i) { return i.c; }), borderWidth: 0 }] },
        options: {
          responsive: true, maintainAspectRatio: false, cutout: '52%',
          plugins: {
            legend: { position: 'right', labels: { boxWidth: 10, padding: 7 } },
            tooltip: { callbacks: { label: function (c) {
              const tot = c.dataset.data.reduce(function (s, v) { return s + (+v || 0); }, 0);
              return c.label + ' : ' + U.fmt(c.raw, 0) + ' kgCO₂/년 (' + U.fmt(tot > 0 ? c.raw / tot * 100 : 0, 1) + '%)';
            } } }
          }
        }
      });

      const cCmp = await ctx.chart(hostCmp, {
        type: 'bar',
        data: { labels: ['내 1인당', '국가 평균', '세계 평균', '2030 목표', '1.5℃ 정합'],
                datasets: [{ data: [0, L.nationalPerCapita, L.worldPerCapita, L.target2030PerCapita, L.paris15PerCapita],
                             backgroundColor: ['#3ddc97', '#64748b', '#7c6cff', '#38bdf8', '#22d3ee'],
                             borderWidth: 0, barPercentage: 0.74 }] },
        options: {
          indexAxis: 'y', responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false },
                     tooltip: { callbacks: { label: function (c) { return U.fmt(c.raw, 2) + ' tCO₂/년'; } } } },
          scales: { x: { beginAtZero: true, title: { display: true, text: '1인당 배출 (tCO₂/년)' } },
                    y: { grid: { display: false } } }
        }
      });

      /* ── 6) 갱신 — KPI · 차트 · 3D · 상태줄을 한 번에 ────────────────────── */
      let R = null;
      function render(r) {
        R = r;
        const b = r.b;
        const perTone = r.perCap <= L.paris15PerCapita ? 'ok'
                      : (r.perCap <= L.target2030PerCapita ? 'mid' : 'bad');

        kTot.set(U.fmt(r.totalT, 2), { tone: 'accent',
          sub: '월평균 ' + U.fmt(b.total / 12, 0) + ' kgCO₂ · 가구원 ' + b.persons + '명' });
        kPer.set(U.fmt(r.perCap, 2), { tone: perTone, bar: U.clamp(r.perCap / L.nationalPerCapita, 0, 1),
          sub: perTone === 'ok' ? '1.5℃ 정합 수준(2.1) 이내입니다 👏'
             : (perTone === 'mid' ? '2030 목표(8.4) 이내 · 1.5℃ 정합은 2.1' : '2030 목표(8.4)를 넘었습니다') });
        kNat.set(U.fmt(r.vsNat, 0), { tone: r.vsNat <= 100 ? 'ok' : 'bad', bar: U.clamp(r.vsNat / 200, 0, 1),
          sub: '국가평균 ' + L.nationalPerCapita + ' · 세계평균 ' + L.worldPerCapita + ' tCO₂/년 대비' });
        kTree.set(U.fmtKR(Math.round(r.trees)), { tone: 'ok',
          sub: '소나무 1그루 ' + FR.oneTreeKg + ' kgCO₂/년 기준 · 숲 ' + U.fmt(r.ha, 2) + ' ha 필요' });
        kCost.set(U.fmtKR(Math.round(b.cost)), {
          sub: '전기 ' + U.fmt(b.elecKwh, 0) + ' kWh + 가스 ' + U.fmt(b.gasM3, 0) + ' m³' +
               (b.car.use > 0 ? ' + ' + b.car.fuel + ' ' + U.fmt(b.car.use, 0) + ' ' + b.car.unit : '') });
        kSave.set(U.fmt(r.saveT, 2), { tone: r.saveT > 0 ? 'ok' : '',
          sub: r.anyPlan ? '연 ' + U.won(Math.round(r.saveWon)) + ' 절약 · 총배출 −' +
                           U.fmt(b.total > 0 ? r.saveT * 1000 / b.total * 100 : 0, 1) + '%'
                         : '아래 「개선 시나리오」를 켜 보세요' });

        /* 도넛 — 항목별 배출 비중 */
        cMix.data.datasets[0].data = ITEMS.map(function (it) { return Math.round(b.kg[it.key]); });
        cMix.update('none');

        /* 가로 막대 — 내 값 막대 색을 목표 달성 여부에 따라 초록/노랑/빨강으로 */
        cCmp.data.datasets[0].data[0] = U.round(r.perCap, 2);
        cCmp.data.datasets[0].backgroundColor[0] =
          perTone === 'ok' ? '#3ddc97' : (perTone === 'mid' ? '#fbbf24' : '#f87171');
        cCmp.update('none');

        /* 3D 목표값 — 구름 크기·색, 숲 그루수 */
        V.cloud = 0.55 + U.clamp(r.totalT / 25, 0, 1) * 1.75;
        V.dark  = U.clamp(U.invLerp(L.paris15PerCapita, L.nationalPerCapita, r.perCap), 0, 1);
        const shown = Math.min(MAX_TREE, Math.round(r.trees));
        V.trees = shown;
        const ratio = shown > 0 ? r.trees / shown : 1;

        ctx.setStatus('연간 ' + U.fmt(r.totalT, 1) + ' tCO₂ · 1인당 ' + U.fmt(r.perCap, 1) +
          ' tCO₂ · 나무 ' + U.fmt(Math.round(r.trees), 0) + '그루 필요 · 화면의 나무 1그루 = 실제 ' +
          U.fmt(ratio, ratio < 10 ? 1 : 0) + '그루');
      }
      const refresh = U.raf(function () { render(compute()); });

      /* ── 7) 조작 패널 — 고지서를 보고 숫자를 그대로 넣습니다 ────────────────── */
      const g0 = ctx.ui.group(ctx.controls, '👨‍👩‍👧 우리 가족');
      ctx.ui.note(g0, '💡 전기·가스·수도 <b>고지서</b>를 옆에 두고 사용량 숫자를 그대로 넣어 보세요. ' +
                      '모르면 기본값(우리나라 평균)을 그대로 두면 됩니다.', '');
      const wPer = ctx.ui.slider(g0, {
        label: '가구원 수', min: 1, max: 7, step: 1, value: DEF.persons, unit: '명',
        help: '함께 사는 사람 수입니다. 총 배출을 이 수로 나눠 「1인당 배출」을 구합니다. (우리나라 평균 2.3명)',
        onChange: function (v) { P.persons = v; refresh(); } });

      const g1 = ctx.ui.group(ctx.controls, '🏠 집에서 쓰는 에너지 (월 사용량)');
      const wElec = ctx.ui.slider(g1, {
        label: '월 전기 사용량', min: 50, max: 1200, step: 10, value: DEF.elecKwh, unit: 'kWh',
        help: '전기 고지서의 kWh 숫자를 넣으세요',
        onChange: function (v) { P.elecKwh = v; refresh(); } });
      const wGas = ctx.ui.slider(g1, {
        label: '월 도시가스', min: 0, max: 250, step: 5, value: DEF.gasM3, unit: 'm³',
        help: '가스 고지서의 m³(세제곱미터). 겨울에는 여름보다 3~5배 많으니 1년 평균이 좋습니다.',
        onChange: function (v) { P.gasM3 = v; refresh(); } });
      const wWater = ctx.ui.slider(g1, {
        label: '월 수도', min: 0, max: 50, step: 1, value: DEF.waterM3, unit: 'm³',
        help: '수도 고지서의 m³. 1 m³ = 1,000 L 입니다. (4인 가구 보통 15~25 m³)',
        onChange: function (v) { P.waterM3 = v; refresh(); } });
      const wWaste = ctx.ui.slider(g1, {
        label: '주 폐기물', min: 0, max: 30, step: 0.5, value: DEF.wasteKg, unit: 'kg',
        help: '한 주에 내놓는 종량제 봉투 무게입니다. 20 L 봉투 하나가 대략 4~5 kg 입니다.',
        onChange: function (v) { P.wasteKg = v; refresh(); } });

      const g2 = ctx.ui.group(ctx.controls, '🚗 이동');
      const wCar = ctx.ui.select(g2, {
        label: '자동차 종류', value: DEF.car, options: CAR_OPTS,
        help: '차가 없으면 「없음」을 고르세요(자동차 배출 0). 괄호 안은 이 계산에 쓰는 연비·전비입니다.',
        onChange: function (v) { P.car = v; refresh(); } });
      const wCarKm = ctx.ui.slider(g2, {
        label: '월 주행거리', min: 0, max: 3000, step: 25, value: DEF.carKm, unit: 'km',
        help: '한 달에 자동차로 달리는 거리입니다. 우리나라 승용차 평균은 연 13,000 km(월 약 1,100 km)입니다.',
        onChange: function (v) { P.carKm = v; refresh(); } });
      const wTran = ctx.ui.slider(g2, {
        label: '대중교통 월 이용거리', min: 0, max: 1500, step: 25, value: DEF.transitKm, unit: 'km',
        help: '버스·지하철로 이동하는 거리입니다. 편도 10 km 를 주 5일 왕복하면 월 약 440 km 입니다.',
        onChange: function (v) { P.transitKm = v; refresh(); } });
      const wFly = ctx.ui.slider(g2, {
        label: '연간 항공 이동거리', min: 0, max: 40000, step: 500, value: DEF.flightKm, unit: 'km',
        help: '인천–제주 왕복 약 900km, 인천–파리 왕복 약 18,000km',
        onChange: function (v) { P.flightKm = v; refresh(); } });

      const g3 = ctx.ui.group(ctx.controls, '🍽️ 식단');
      const wDiet = ctx.ui.select(g3, {
        label: '평소 식단', value: DEF.diet, options: DIET_OPTS,
        help: '식단 배출은 1인 기준이라 가구원 수만큼 곱해집니다. 소고기가 배출이 가장 큽니다.',
        onChange: function (v) { P.diet = v; refresh(); } });

      const g4 = ctx.ui.group(ctx.controls, '💡 개선 시나리오 (켜면 절감량이 계산됩니다)');
      const wLed = ctx.ui.toggle(g4, {
        label: 'LED·대기전력 차단(전기 −12%)', value: DEF.sLed,
        help: '조명을 LED로 바꾸고 안 쓰는 플러그를 뽑으면 가정 전기의 10~15%를 줄일 수 있습니다.',
        onChange: function (v) { P.sLed = v; refresh(); } });
      const wTr = ctx.ui.toggle(g4, {
        label: '가까운 거리는 대중교통(주행 −30%)', value: DEF.sTransit,
        help: '자동차 주행의 30%를 대중교통으로 옮깁니다. 옮긴 거리는 대중교통 배출로 다시 더해 계산합니다.',
        onChange: function (v) { P.sTransit = v; refresh(); } });
      const wVeg = ctx.ui.toggle(g4, {
        label: '주 2회 채식(식단 −8%)', value: DEF.sVeg,
        help: '일주일 21끼 중 고기 요리 2회를 채식으로 바꾸면 식단 배출이 약 8% 줄어듭니다.',
        onChange: function (v) { P.sVeg = v; refresh(); } });

      const g5 = ctx.ui.group(ctx.controls, '📋 프리셋');
      function applyPreset(o, msg) {
        Object.assign(P, o);
        wPer.set(P.persons, true);   wElec.set(P.elecKwh, true);   wGas.set(P.gasM3, true);
        wWater.set(P.waterM3, true); wWaste.set(P.wasteKg, true);  wCar.set(P.car, true);
        wCarKm.set(P.carKm, true);   wTran.set(P.transitKm, true); wFly.set(P.flightKm, true);
        wDiet.set(P.diet, true);     wLed.set(P.sLed, true);       wTr.set(P.sTransit, true);
        wVeg.set(P.sVeg, true);
        refresh();
        ctx.notify(msg);
      }
      /* 평균 가구 = data.js life.avgHouse (2.3명 · 전기 300 kWh/월 · 가스 60 m³/월 · 수도 15 m³/월
         · 폐기물 30 kg/월 ≈ 7 kg/주 · 승용차 1,100 km/월) */
      ctx.ui.buttonRow(g5, [
        { label: '우리나라 평균 가구', variant: 'accent', onClick: function () {
            applyPreset({ persons: Math.round(AVG.persons), elecKwh: AVG.elecKwh, gasM3: AVG.gasM3,
              waterM3: AVG.waterM3, wasteKg: Math.round(AVG.wasteKg / 4.33 * 2) / 2,
              car: 'gasoline', carKm: AVG.carKm, transitKm: 250, flightKm: 900,
              diet: 'average', sLed: false, sTransit: false, sVeg: false }, '우리나라 평균 가구 값을 넣었습니다');
          } },
        { label: '초기화', onClick: function () { applyPreset(Object.assign({}, DEF), '처음 값으로 되돌렸습니다'); } }
      ]);
      ctx.registerReset(function () { applyPreset(Object.assign({}, DEF), '처음 값으로 되돌렸습니다'); });

      ctx.ui.legend(ctx.controls, [
        { c: '#bfe4ff', t: '구름 = 배출량 (맑을수록 적음)' },
        { c: '#1b1e23', t: '구름이 검을수록 배출 많음' },
        { c: '#3ddc97', t: '숲 = 상쇄에 필요한 나무' }
      ]);

      /* ── 8) 계산식 · 가정 · 출처 ──────────────────────────────── */
      ctx.ui.formula(ctx.info, {
        title: '① 항목별 배출량 = 쓴 양 × 배출계수',
        desc: '탄소발자국 계산은 어렵지 않습니다. "얼마나 썼는지(활동량)"에 "그것 1단위가 만드는 CO₂(배출계수)"를 ' +
              '곱해서 모두 더하면 됩니다. 월 사용량은 ×12, 주 사용량은 ×52 로 1년치로 바꿉니다.',
        eq: ['E_전기  = kWh/월 × 12 × ' + F.elec.v + ' kgCO₂/kWh',
             'E_가스  = m³/월 × 12 × ' + F.cityGas.v + ' kgCO₂/m³',
             'E_수도  = m³/월 × 12 × ' + F.water.v + '   ·   E_폐기물 = kg/주 × 52 × ' + F.waste.v,
             'E_자동차 = (km/월 × 12 ÷ 연비[km/L]) × 연료계수[kgCO₂/L]',
             '  └ 전기차 : (km ÷ 전비[km/kWh]) × ' + F.elec.v + ' kgCO₂/kWh',
             'E_대중교통 = km/월 × 12 × ' + TRANSIT_KG_KM + '   ·   E_항공 = km/년 × ' + L.flightKgPerKm,
             'E_식단  = 식단계수[kgCO₂/인·일] × 365 × 가구원수'],
        list: ['연비·전비: ' + ['gasoline', 'diesel', 'lpgCar', 'hybrid'].map(function (k) {
                 return CAR_NAME[k] + ' ' + EFF[k].kmL; }).join(' · ') + ' km/L, 전기차 ' + EFF.ev.kmKwh + ' km/kWh',
               '연료계수: 휘발유 ' + F.gasoline.v + ' · 경유 ' + F.diesel.v + ' · LPG ' + F.lpg.v + ' kgCO₂/L',
               '식단계수: 고기 많이 ' + L.dietKgPerDay.meatHeavy + ' → 비건 ' + L.dietKgPerDay.vegan + ' kgCO₂/인·일',
               '자동차 종류를 「없음」으로 두면 자동차 배출은 0 입니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 1인당 환산과 비교 기준',
        desc: '가구 총 배출은 사람이 많으면 당연히 큽니다. 그래서 국제 비교에는 가구원 수로 나눈 ' +
              '「1인당 배출」을 씁니다. 아래 4개 기준선과 견주어 보세요.',
        eq: ['E_총(tCO₂/년) = Σ E_i ÷ 1,000',
             '1인당 = E_총 ÷ 가구원수',
             '국가평균 대비(%) = 1인당 ÷ ' + L.nationalPerCapita + ' × 100'],
        list: ['국가평균 ' + L.nationalPerCapita + ' tCO₂/인·년 (에너지·산업 등 국가 전체를 인구로 나눈 값)',
               '세계평균 ' + L.worldPerCapita + ' tCO₂/인·년',
               '2030 감축목표 수준 ' + L.target2030PerCapita + ' tCO₂/인·년',
               '1.5℃ 정합 수준 ' + L.paris15PerCapita + ' tCO₂/인·년 → 이 아래면 KPI가 초록색이 됩니다',
               '주의: 이 계산기는 가정에서 직접 쓰는 몫만 담고 있어 국가평균보다 작게 나오는 것이 정상입니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 나무 상쇄 환산 · 연간 에너지비용 · 개선 효과',
        desc: '내 배출을 나무로 지우려면 몇 그루가 필요한지 계산합니다. 3D 화면의 숲이 바로 이 그루수입니다.',
        eq: ['나무 그루수 N = E_총(kg) ÷ ' + FR.oneTreeKg + ' kgCO₂  (30년생 소나무 1그루 연간 흡수량)',
             '숲 면적(ha) = N ÷ ' + FR.treePerHa + ' 그루/ha',
             '에너지비용 = kWh × ' + FP.elecKwh + '원 + m³ × ' + FP.cityGasM3 + '원 + (연료 L × 연료단가)',
             '절감량 ΔE = E(지금) − E(개선 시나리오 적용)'],
        list: ['개선 ①: 전기 −12% (LED·대기전력 차단)',
               '개선 ②: 자동차 주행 −30% → 줄인 거리는 대중교통 ' + TRANSIT_KG_KM + ' kgCO₂/km 로 다시 더합니다',
               '개선 ③: 식단 −8% (주 2회 채식)',
               '연료단가: 휘발유 ' + FP.gasoline + ' · 경유 ' + FP.diesel + ' · LPG ' + FP.lpg + '원/L, 전기 ' +
               FP.elecKwh + '원/kWh, 도시가스 ' + FP.cityGasM3 + '원/m³']
      });
      ctx.ui.note(ctx.info,
        '⚠️ 배출계수는 산정범위(직접 연소만 보는지, 생산·수송까지 보는지)에 따라 달라지며 ' +
        '개인 발자국은 <b>참고용</b>입니다. 같은 사람도 계산기마다 결과가 ±30% 이상 다를 수 있습니다.', 'warn');
      ctx.ui.note(ctx.info,
        '💡 3D 화면 읽는 법 — 위쪽 구름은 우리집 배출량입니다. 1인당 ' + L.paris15PerCapita +
        ' tCO₂ 이하면 맑은 하늘색, 국가평균에 가까워지면 검게 변합니다. ' +
        '아래 숲은 상쇄에 필요한 나무이며 최대 600그루까지 그리므로, 그루수가 많으면 ' +
        '화면의 나무 1그루가 실제 여러 그루를 대표합니다(상태줄에 배수 표시).', '');
      ctx.ui.sources(ctx.info, [
        '<b>배출계수(전기 ' + F.elec.v + ' · 도시가스 ' + F.cityGas.v + ' · 상수도 ' + F.water.v +
        ' · 폐기물 ' + F.waste.v + ')</b>: ' + F.note,
        '<b>식단·항공·1인당 비교기준</b>: ' + L.note + ' (문헌 범위 중앙값)',
        '<b>나무 1그루 ' + FR.oneTreeKg + ' kgCO₂/년 · 1,200그루/ha</b>: 산림청 「산림탄소흡수량 산정 지침」 ' +
        '30년생 소나무 기준값 — ' + FR.note,
        '<b>연비·전비</b>: 국토교통부·에너지경제연구원 차종별 대표 복합연비 근사값(data.js transport.efficiency)',
        '<b>대중교통 ' + TRANSIT_KG_KM + ' kgCO₂/인·km</b>: 시내버스 약 0.08, 도시철도 약 0.03 의 중간값 — 이 모듈의 가정값',
        '<b>연료·전기·가스 단가</b>: ' + ctx.data.econ.note + ' (data.js econ.fuelPrice)'
      ]);

      /* ── 9) CSV 내보내기 (항목별 배출량 표) ─────────────────────────── */
      ctx.registerExport(function () {
        const r = R || compute(), b = r.b, im = r.i;
        const out = [
          ['우리집 탄소발자국 계산기 결과'],
          ['가구원수(명)', b.persons, '식단', DIET_NAME[P.diet], '식단계수(kgCO₂/인·일)', b.dietDay],
          ['전기(kWh/월)', P.elecKwh, '도시가스(m³/월)', P.gasM3, '수도(m³/월)', P.waterM3, '폐기물(kg/주)', P.wasteKg],
          ['자동차', CAR_NAME[P.car], '주행(km/월)', P.car === 'none' ? 0 : P.carKm,
           '대중교통(km/월)', P.transitKm, '항공(km/년)', P.flightKm],
          ['개선 시나리오', 'LED·대기전력 ' + (P.sLed ? 'ON' : 'OFF'),
           '대중교통 전환 ' + (P.sTransit ? 'ON' : 'OFF'), '주2회 채식 ' + (P.sVeg ? 'ON' : 'OFF')],
          [],
          ['항목', '연간 배출(kgCO₂)', '비중(%)', '개선 후(kgCO₂)', '절감(kgCO₂)']
        ];
        ITEMS.forEach(function (it) {
          const v = b.kg[it.key], w = im.kg[it.key];
          out.push([it.t.replace(/^\S+\s/, ''), Math.round(v),
                    U.fmt(b.total > 0 ? v / b.total * 100 : 0, 1), Math.round(w), Math.round(v - w)]);
        });
        out.push(['합계', Math.round(b.total), '100.0', Math.round(im.total), Math.round(b.total - im.total)], [],
          ['연간 총 배출(tCO₂)', U.fmt(r.totalT, 3), '1인당(tCO₂)', U.fmt(r.perCap, 3), '국가평균 대비(%)', U.fmt(r.vsNat, 1)],
          ['상쇄 필요 나무(그루)', Math.round(r.trees), '숲 면적(ha)', U.fmt(r.ha, 3), '연간 에너지비용(원)', Math.round(b.cost)],
          ['개선 시 절감량(tCO₂/년)', U.fmt(r.saveT, 3), '절감액(원/년)', Math.round(r.saveWon)]);
        return out;
      });

      /* 첫 화면 즉시 그리기 */
      render(compute());
    }
  });
})(window.ClimateSim);
