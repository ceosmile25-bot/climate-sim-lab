/* =====================================================================
   나의 탄소발자국 & 감축 실천 시뮬레이터 — 수송·에너지·식생활·소비
   사용 라이브러리: three.js r160, Chart.js 4
   ---------------------------------------------------------------------
   핵심 계산식
     1. 총 탄소 배출량 E_total = E_transport + E_home + E_food + E_waste
     2. 수송: E_trans = 거리(km) × 계수(휘발유 0.21, 경유 0.25, 전기 0.09, 대중교통 0.03 kg/km)
     3. 주거: E_home = (전기kWh × 0.459) + (가스m³ × 2.176)
     4. 감축 실천 시: ΔE = E_base × (1 - 실천감축율)
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'my-footprint',
    title: '나의 탄소발자국 & 감축 실천 계산기',
    icon: '🌱',
    category: 'sink',
    tags: ['탄소발자국', '개인감축', '탄소중립포인트', '전기절약', '대중교통', 'footprint', 'lifestyle'],
    libs: ['Three.js r160', 'Chart.js 4'],
    needs: ['three', 'chart'],
    summary: '일상생활(교통·주거·식습관)에서의 탄소 배출량을 계산하고 감축 실천 효과를 3D 나무 숲으로 시각화합니다.',

    async mount(ctx) {
      const U = ctx.util, D = ctx.data;

      const P = {
        carKm: 30,          // 일일 자가용 운행 거리 (km)
        carType: 'gasoline', // gasoline, diesel, ev, transit
        elecKwh: 320,       // 월간 전기 사용량 (kWh)
        gasM3: 45,          // 월간 도시가스 사용량 (m³)
        meatDays: 4,        // 주당 육류 위주 식단 횟수 (일)
        recycle: true       // 분리배출 및 일회용품 줄이기 실천 여부
      };

      // 1. 3D 씬 (내가 심는 나무 숲 & 지구 환경)
      const S = await ctx.scene3d({ camera: [12, 10, 15], shadow: true });
      const scene = S.scene;

      const group = new THREE.Group();
      scene.add(group);

      // 초원 잔디밭 (지구)
      const islandGeo = new THREE.CylinderGeometry(8, 8.5, 1, 32);
      const islandMat = new THREE.MeshStandardMaterial({ color: 0x4ade80, roughness: 0.8 });
      const island = new THREE.Mesh(islandGeo, islandMat);
      island.position.y = -0.5;
      group.add(island);

      // 나무 그룹
      const treesGroup = new THREE.Group();
      group.add(treesGroup);

      function createTree(x, z, scale = 1) {
        const t = new THREE.Group();
        const trunkGeo = new THREE.CylinderGeometry(0.15 * scale, 0.25 * scale, 1.2 * scale, 8);
        const trunkMat = new THREE.MeshStandardMaterial({ color: 0x78350f });
        const trunk = new THREE.Mesh(trunkGeo, trunkMat);
        trunk.position.y = (1.2 * scale) / 2;
        t.add(trunk);

        const leavesGeo = new THREE.ConeGeometry(0.9 * scale, 2 * scale, 8);
        const leavesMat = new THREE.MeshStandardMaterial({ color: 0x15803d, roughness: 0.5 });
        const leaves = new THREE.Mesh(leavesGeo, leavesMat);
        leaves.position.y = 1.2 * scale + (1 * scale);
        t.add(leaves);

        t.position.set(x, 0, z);
        return t;
      }

      // 초기 나무 배치
      function updateForest(treeCount) {
        while (treesGroup.children.length > 0) {
          treesGroup.remove(treesGroup.children[0]);
        }

        const count = Math.min(60, Math.max(1, treeCount));
        for (let i = 0; i < count; i++) {
          const angle = (i / count) * Math.PI * 2 + (Math.random() * 0.2);
          const radius = 1.5 + Math.random() * 5.5;
          const x = Math.cos(angle) * radius;
          const z = Math.sin(angle) * radius;
          treesGroup.add(createTree(x, z, 0.7 + Math.random() * 0.5));
        }
      }

      // 2. KPI 설정
      const kTotal = ctx.ui.kpi(ctx.kpis, { label: '연간 탄소 배출량', unit: 'ton CO₂', tone: 'accent' });
      const kTrees = ctx.ui.kpi(ctx.kpis, { label: '필요한 소나무 흡수량', unit: '그루/년', tone: 'ok' });
      const kRank = ctx.ui.kpi(ctx.kpis, { label: '국민 평균 대비', unit: '%', tone: 'mid' });
      const kPoint = ctx.ui.kpi(ctx.kpis, { label: '탄소중립포인트 예상 환급', unit: '원/년', tone: 'ok' });

      // 3. 차트
      const auxBox = ctx.auxBox({ title: '📊 생활 분야별 온실가스 배출 비중 (kg CO₂/월)' });
      const chart = await ctx.chart(auxBox, {
        type: 'doughnut',
        data: {
          labels: ['🚗 수송(자가용/대중교통)', '⚡ 주거 전력', '🔥 주거 난방(가스)', '🍖 식생활(육류)', '🗑️ 폐기물·소비'],
          datasets: [{
            data: [0, 0, 0, 0, 0],
            backgroundColor: ['#ef4444', '#f59e0b', '#3b82f6', '#10b981', '#8b5cf6']
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          plugins: { legend: { position: 'right' } }
        }
      });

      // 4. 계산 함수
      function recalc() {
        // 교통 배출량 (kg CO2 / 월)
        let carFactor = 0.2097; // gasoline
        if (P.carType === 'diesel') carFactor = 0.2582;
        if (P.carType === 'ev') carFactor = 0.09; // 전력 배출계수 반영
        if (P.carType === 'transit') carFactor = 0.03;

        const mTrans = P.carKm * 30 * carFactor;
        const mElec = P.elecKwh * D.factors.elec.v; // 0.459
        const mGas = P.gasM3 * D.factors.cityGas.v; // 2.176
        const mFood = P.meatDays * 4 * 8.5; // 육류 1회당 약 8.5kg 배출 가정
        const mWaste = P.recycle ? 12 : 35; // 분리수거 실천 유무

        const monthlyTotalKg = mTrans + mElec + mGas + mFood + mWaste;
        const annualTotalTon = (monthlyTotalKg * 12) / 1000;

        // 소나무 1그루 연간 흡수량 = 6.6kg CO2 가정 (30년생 소나무 기준)
        const treesNeeded = Math.round((annualTotalTon * 1000) / 6.6);

        // 한국인 1인당 평균 연간 생활 배출량 약 4.8톤 가정
        const avgKorea = 4.8;
        const comparePct = Math.round((annualTotalTon / avgKorea) * 100);

        // 탄소중립포인트 (에너지 감축 + 자동차 절감 + 고효율)
        let rewardPoints = 0;
        if (P.carType === 'ev' || P.carType === 'transit') rewardPoints += 70000;
        if (P.elecKwh < 300) rewardPoints += 30000;
        if (P.recycle) rewardPoints += 10000;

        kTotal.set(annualTotalTon.toFixed(2), { sub: `월간 ${monthlyTotalKg.toFixed(1)} kgCO₂`, tone: annualTotalTon > avgKorea ? 'bad' : 'ok' });
        kTrees.set(treesNeeded.toLocaleString(), { sub: '소나무 30년생 기준', tone: 'ok' });
        kRank.set(`${comparePct}%`, { sub: comparePct > 100 ? '평균보다 많음' : '평균보다 알뜰함', tone: comparePct > 100 ? 'bad' : 'ok' });
        kPoint.set(rewardPoints.toLocaleString(), { sub: '연간 인센티브 추정' });

        // 3D 숲 업데이트
        const displayTrees = Math.round(treesNeeded / 15);
        updateForest(displayTrees);

        // 차트 업데이트
        chart.data.datasets[0].data = [
          Math.round(mTrans),
          Math.round(mElec),
          Math.round(mGas),
          Math.round(mFood),
          Math.round(mWaste)
        ];
        chart.update();

        ctx.setStatus(`나의 연간 탄소발자국: ${annualTotalTon.toFixed(2)} 톤 | 소나무 ${treesNeeded}그루 상쇄 필요`);
      }

      // 회전 효과
      S.onFrame((dt) => {
        group.rotation.y += dt * 0.15;
      });

      // 5. 조작 패널 UI
      const g1 = ctx.ui.group(ctx.controls, '🚗 수송 & 이동 습관');
      ctx.ui.select(g1, {
        label: '주요 주행 주동력', value: P.carType,
        options: [
          { v: 'gasoline', t: '휘발유 승용차' },
          { v: 'diesel', t: '경유 승용차' },
          { v: 'ev', t: '전기자동차 (EV)' },
          { v: 'transit', t: '대중교통 / 도보' }
        ],
        onChange: v => { P.carType = v; recalc(); }
      });
      ctx.ui.slider(g1, {
        label: '일평균 이동 거리', min: 0, max: 120, step: 5, value: P.carKm, unit: 'km',
        help: '하루 자가용 이용 주행거리입니다.',
        onChange: v => { P.carKm = v; recalc(); }
      });

      const g2 = ctx.ui.group(ctx.controls, '🏠 가정 에너진 & 소비');
      ctx.ui.slider(g2, {
        label: '월간 전기 사용량', min: 100, max: 700, step: 20, value: P.elecKwh, unit: 'kWh',
        help: '가구 월간 전기요금 고지서 사용량입니다.',
        onChange: v => { P.elecKwh = v; recalc(); }
      });
      ctx.ui.slider(g2, {
        label: '월간 난방 가스 사용량', min: 10, max: 150, step: 5, value: P.gasM3, unit: 'm³',
        help: '주택 도시가스 월간 사용량입니다.',
        onChange: v => { P.gasM3 = v; recalc(); }
      });
      ctx.ui.slider(g2, {
        label: '주당 육류 소비 횟수', min: 0, max: 7, step: 1, value: P.meatDays, unit: '일',
        help: '소고기·돼지고기 중심 식단 주당 횟수입니다.',
        onChange: v => { P.meatDays = v; recalc(); }
      });
      ctx.ui.toggle(g2, {
        label: '다회용기·분리배출 100% 실천', value: P.recycle,
        onChange: v => { P.recycle = v; recalc(); }
      });

      // 6. 계산식
      ctx.ui.formula(ctx.info, {
        title: '① 개인 탄소발자국 산정 기본식',
        desc: '환경부 탄소중립포인트 및 국가 온실가스 배출계수 기준입니다.',
        eq: ['E = ∑ (활동량_i × 배출계수_i)'],
        list: ['전력: 0.459 kgCO₂/kWh', '도시가스: 2.176 kgCO₂/m³', '휘발유: 2.097 kgCO₂/L']
      });
      ctx.ui.sources(ctx.info, [
        '<b>환경부</b>: 탄소중립포인트(에너지/자동차) 운영지침',
        '<b>산림청</b>: 주요 수종별 표준 탄소흡수량 산정표 (30년생 소나무 6.6kg/년)'
      ]);

      recalc();
    }
  });
})(window.ClimateSim);
