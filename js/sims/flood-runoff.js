/* =====================================================================
   도시 우수 유출 및 홍수 위험 시뮬레이터 — 불투수면·우수관·기후변화 강우량
   사용 라이브러리: three.js r160, Chart.js 4
   ---------------------------------------------------------------------
   핵심 계산식
     1. 합리식 Peak Flow: Q = (C · I · A) / 360  (Q: m³/s, C: 유출계수, I: 강우강도 mm/h, A: 면적 ha)
     2. 유출계수 보정: C = ∑(C_i · A_i) / A_total  (불투수면 0.9, 투수면 0.25)
     3. 침수심 수지: ΔV = max(0, Q_in - Q_drain) · Δt,   Depth = ΔV / (A_lowland)
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'flood-runoff',
    title: '도시 우수 유출 & 홍수 위험 시뮬레이터',
    icon: '🌧️',
    category: 'adapt',
    tags: ['홍수', '도시침수', '강우량', '불투수면', '우수관', '기후변화', 'flood', 'runoff'],
    libs: ['Three.js r160', 'Chart.js 4'],
    needs: ['three', 'chart'],
    summary: '강우강도와 불투수면 비중, 우수관 용량에 따른 도시 침수심과 유도 피해액을 산정합니다.',

    async mount(ctx) {
      const U = ctx.util, D = ctx.data;

      // 파라미터 기본값
      const P = {
        rainIntensity: 80,    // mm/h (시간당 강우량)
        impervious: 75,       // % (불투수면 비율)
        drainCap: 50,         // mm/h 처리용량 (우수관 설계기준)
        greenRoof: 15,        // % (옥상녹화/수공간 침투 보정)
        areaHa: 100           // 대상 유역 면적 (ha)
      };

      // 1. 3D 씬 설정
      const S = await ctx.scene3d({ camera: [25, 20, 30], shadow: true });
      const scene = S.scene;

      // 도시 지형 바닥 (도시 블록 + 도로 + 우수관 + 수면)
      const group = new THREE.Group();
      scene.add(group);

      // 땅 바닥
      const groundGeo = new THREE.BoxGeometry(30, 1, 30);
      const groundMat = new THREE.MeshStandardMaterial({ color: 0x333333, roughness: 0.8 });
      const ground = new THREE.Mesh(groundGeo, groundMat);
      ground.position.y = -0.5;
      group.add(ground);

      // 건물들 렌더링
      const buildingMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.4 });
      const greenRoofMat = new THREE.MeshStandardMaterial({ color: 0x22c55e, roughness: 0.6 });
      const buildings = [];

      for (let x = -10; x <= 10; x += 5) {
        for (let z = -10; z <= 10; z += 5) {
          if (Math.abs(x) === 5 && Math.abs(z) === 5) continue; // 도로용 공간
          const h = 3 + Math.random() * 6;
          const bGeo = new THREE.BoxGeometry(3.5, h, 3.5);
          const bMesh = new THREE.Mesh(bGeo, buildingMat);
          bMesh.position.set(x, h / 2, z);
          group.add(bMesh);

          // 옥상
          const rGeo = new THREE.BoxGeometry(3.5, 0.2, 3.5);
          const rMesh = new THREE.Mesh(rGeo, buildingMat.clone());
          rMesh.position.set(x, h + 0.1, z);
          group.add(rMesh);

          buildings.push({ mesh: bMesh, roof: rMesh, baseH: h });
        }
      }

      // 침수 수면 (Water Layer)
      const waterGeo = new THREE.PlaneGeometry(30, 30);
      const waterMat = new THREE.MeshStandardMaterial({
        color: 0x3b82f6,
        transparent: true,
        opacity: 0.7,
        roughness: 0.1,
        metalness: 0.8
      });
      const water = new THREE.Mesh(waterGeo, waterMat);
      water.rotation.x = -Math.PI / 2;
      water.position.y = 0.05;
      group.add(water);

      // 빗물 입자 파티클 (Rain particles)
      const rainCount = 600;
      const rainGeo = new THREE.BufferGeometry();
      const rainPos = new Float32Array(rainCount * 3);
      for (let i = 0; i < rainCount * 3; i += 3) {
        rainPos[i] = (Math.random() - 0.5) * 32;
        rainPos[i + 1] = Math.random() * 20;
        rainPos[i + 2] = (Math.random() - 0.5) * 32;
      }
      rainGeo.setAttribute('position', new THREE.BufferAttribute(rainPos, 3));
      const rainMat = new THREE.PointsMaterial({ color: 0x60a5fa, size: 0.25, transparent: true, opacity: 0.6 });
      const rainPoints = new THREE.Points(rainGeo, rainMat);
      scene.add(rainPoints);

      // 2. KPI 구성
      const kRunoff = ctx.ui.kpi(ctx.kpis, { label: '총 유출량(Peak Flow)', unit: 'm³/s', tone: 'accent' });
      const kDepth = ctx.ui.kpi(ctx.kpis, { label: '예상 최대 침수심', unit: 'cm', tone: 'bad' });
      const kCoeff = ctx.ui.kpi(ctx.kpis, { label: '유입 유출계수(C)', unit: '', tone: 'mid' });
      const kDamage = ctx.ui.kpi(ctx.kpis, { label: '추정 피해액', unit: '억원', tone: 'bad' });

      // 3. 차트
      const auxBox = ctx.auxBox({ title: '🌧️ 시간당 강우강도 vs 침수 배수 수지 모형' });
      const chart = await ctx.chart(auxBox, {
        type: 'line',
        data: {
          labels: ['0분', '10분', '20분', '30분(피크)', '40분', '50분', '60분'],
          datasets: [
            { label: '강우 유입량 (m³/s)', data: [], borderColor: '#3b82f6', backgroundColor: 'rgba(59,130,246,0.1)', fill: true },
            { label: '우수관 배수용량 (m³/s)', data: [], borderColor: '#10b981', borderDash: [5, 5] },
            { label: '누적 침수량 (천 m³)', data: [], borderColor: '#ef4444', yAxisID: 'y1' }
          ]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          scales: {
            y: { title: { display: true, text: '유량 (m³/s)' } },
            y1: { position: 'right', title: { display: true, text: '침수량 (천m³)' }, grid: { drawOnChartArea: false } }
          }
        }
      });

      // 4. 재계산 로직
      function recalc() {
        // C_eff = C_imp * ratio + C_per * (1-ratio) - GreenRoof_effect
        const C_imp = 0.90;
        const C_per = 0.25;
        const impRatio = P.impervious / 100;
        const greenEffect = (P.greenRoof / 100) * 0.15;
        const C_eff = Math.max(0.1, (C_imp * impRatio + C_per * (1 - impRatio)) - greenEffect);

        // Q = (C * I * A) / 360  (A는 ha)
        const Q_peak = (C_eff * P.rainIntensity * P.areaHa) / 3.6; // m³/s
        const Q_drain = (0.85 * P.drainCap * P.areaHa) / 3.6; // m³/s

        // 1시간 누적 침수량
        const netFlow = Math.max(0, Q_peak - Q_drain);
        const floodVolumeM3 = netFlow * 1800; // 30분 피크 지속 가정 (m³)
        const floodDepthCm = Math.min(150, (floodVolumeM3 / (P.areaHa * 10000 * 0.4)) * 100); // 저지대 40% 집중 가정

        const damageEon = (floodDepthCm * 1.5 * (P.areaHa / 10)).toFixed(1);

        kRunoff.set(Q_peak.toFixed(1), { sub: `배수용량: ${Q_drain.toFixed(1)} m³/s`, tone: Q_peak > Q_drain ? 'bad' : 'ok' });
        kDepth.set(floodDepthCm.toFixed(1), { sub: floodDepthCm > 30 ? '차량·지하침수 위험' : '안전 범주', tone: floodDepthCm > 30 ? 'bad' : 'ok' });
        kCoeff.set(C_eff.toFixed(2), { sub: `불투수율 ${P.impervious}%` });
        kDamage.set(damageEon, { sub: '건축물·침수피해 산정' });

        // 수면 높이 조절
        const wHeight = Math.max(0.05, 0.05 + (floodDepthCm / 100) * 1.8);
        water.position.y = wHeight;
        waterMat.opacity = floodDepthCm > 0 ? 0.75 : 0.2;

        // 옥상 색상
        buildings.forEach(b => {
          b.roof.material.color.setHex(P.greenRoof > 30 ? 0x22c55e : 0x64748b);
        });

        // 차트 업데이트
        const timeSeriesIn = [0.2, 0.5, 0.85, 1.0, 0.8, 0.4, 0.15].map(v => Number((Q_peak * v).toFixed(1)));
        const timeSeriesDrain = new Array(7).fill(Number(Q_drain.toFixed(1)));
        let accum = 0;
        const timeSeriesFlood = timeSeriesIn.map(qin => {
          const diff = Math.max(0, qin - Q_drain);
          accum += (diff * 600) / 1000;
          return Number(accum.toFixed(1));
        });

        chart.data.datasets[0].data = timeSeriesIn;
        chart.data.datasets[1].data = timeSeriesDrain;
        chart.data.datasets[2].data = timeSeriesFlood;
        chart.update();

        ctx.setStatus(`시간당 강우량 ${P.rainIntensity}mm | 초당 유출량 ${Q_peak.toFixed(1)}m³/s`);
      }

      // 애니메이션 루프
      S.onFrame((dt) => {
        const pos = rainPoints.geometry.attributes.position.array;
        const speed = (P.rainIntensity / 20) * 15 * dt;
        for (let i = 1; i < rainCount * 3; i += 3) {
          pos[i] -= speed;
          if (pos[i] < 0) pos[i] = 20;
        }
        rainPoints.geometry.attributes.position.needsUpdate = true;
      });

      // 5. 조작 패널 UI
      const g1 = ctx.ui.group(ctx.controls, '🌧️ 기후변화 강우 조건');
      ctx.ui.slider(g1, {
        label: '시간당 강우강도', min: 20, max: 150, step: 5, value: P.rainIntensity, unit: 'mm/h',
        help: '기후변화로 인한 극한 집중호우 강우량입니다.',
        onChange: v => { P.rainIntensity = v; recalc(); }
      });

      const g2 = ctx.ui.group(ctx.controls, '🏙️ 도시 토지이용 & 방재 인프라');
      ctx.ui.slider(g2, {
        label: '불투수면 비율', min: 20, max: 95, step: 5, value: P.impervious, unit: '%',
        help: '아스팔트·콘크리트 등 빗물이 침투하지 못하는 면적 비율입니다.',
        onChange: v => { P.impervious = v; recalc(); }
      });
      ctx.ui.slider(g2, {
        label: '우수관 방재 용량', min: 30, max: 100, step: 5, value: P.drainCap, unit: 'mm/h',
        help: '도시 지하 하수관거가 처리할 수 있는 시간당 설계 용량입니다.',
        onChange: v => { P.drainCap = v; recalc(); }
      });
      ctx.ui.slider(g2, {
        label: '친환경 저류/옥상녹화 비중', min: 0, max: 50, step: 5, value: P.greenRoof, unit: '%',
        help: 'LID(저영향개발) 및 옥상녹화로 빗물을 훔수·저류하는 비율입니다.',
        onChange: v => { P.greenRoof = v; recalc(); }
      });

      // 6. 계산식 & 출처
      ctx.ui.formula(ctx.info, {
        title: '① 우수 유출량 합리식 (Rational Method)',
        desc: '소유역 도시 하수도 설계 시 가장 널리 쓰이는 표면 유출 계산공식입니다.',
        eq: ['Q = (C · I · A) / 360'],
        list: ['Q: Peak Flow (m³/s)', 'C: 종합 유출계수 (0~1)', 'I: 강우강도 (mm/h)', 'A: 유역면적 (ha)']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 복합 유출계수 산정식',
        desc: '불투수면과 투수면, 침투시설 설치율을 가중 평균하여 산출합니다.',
        eq: ['C = C_imp · α + C_per · (1 - α) - C_green'],
        list: ['C_imp = 0.90 (아스팔트)', 'C_per = 0.25 (녹지/흙)', 'α: 불투수율']
      });
      ctx.ui.sources(ctx.info, [
        '<b>환경부</b>: 하수도 설계기준 (강우목표 및 확률강우량)',
        '<b>행정안전부</b>: 우수유출저감시설 공학 가이드라인'
      ]);

      recalc();
    }
  });
})(window.ClimateSim);
