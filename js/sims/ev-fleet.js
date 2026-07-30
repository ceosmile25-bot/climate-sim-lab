/* =====================================================================
   수송부문 전기차 전환 시뮬레이터 — 차량 스톡-턴오버(stock-turnover) 모델
   사용 라이브러리: Zdog(아이소메트릭 의사3D), Chart.js 4
   핵심 계산식: 폐차(t)=Σ_a 신규(t−a)×[S(a−1)−S(a)] , 신규(t)=등록대수(t)−등록대수(t−1)+폐차(t)
              스톡_차종(t)=Σ_a 신규_차종(t−a)×S(a) , 배출=(주행거리×스톡÷연비)×배출계수
   차는 한 번 팔리면 10~20년 굴러갑니다. 신차 전기차 비중을 100%로 올려도 도로 위 자동차(스톡)가
   바뀌는 데는 시간이 걸립니다. 이 시뮬레이터는 그 전환의 관성을 눈으로 확인하는 도구입니다.
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'ev-fleet',
    title: '수송부문 전기차 전환 시뮬레이터',
    icon: '🚗',
    category: 'path',
    tags: ['전기차', 'EV', '수송', '자동차', '스톡턴오버', '폐차곡선', 'NDC', 'transport'],
    libs: ['Zdog', 'Chart.js 4'],
    needs: ['zdog', 'chart'],
    summary: '신차 전기차 비중을 바꿔 수송부문 배출 감축 경로를 계산합니다.',

    async mount(ctx) {
      const U = ctx.util, D = ctx.data, TR = D.transport, FAC = D.factors;

      /* ───────── 1. 상수 · 기본 파라미터 ───────── */
      const SEC = (D.ghg.sectors || []).filter(function (s) { return s.id === 'transport'; })[0]
                || { e2018: 98.1, t2030: 61.0 };
      const E2018 = SEC.e2018;                        /* 2018년 수송 배출 98.1 MtCO₂ */
      const T2030 = SEC.t2030;                        /* 2030 NDC 수송 목표 61.0 MtCO₂ */
      const Y0 = 2024, Y1 = 2050, NY = Y1 - Y0 + 1;   /* 계산 구간 27년 */
      const AGE = 30, HIST = AGE + 1;                 /* 추적 차령 0~30년 */
      const SURV = TR.survival, LIFE0 = 15;           /* 생존(폐차)곡선과 그 기준 평균수명 */
      const TOT0 = TR.fleet.total;                    /* 2024년 총 등록대수 2,595만대 */
      const S0 = { ev: TR.fleet.ev, hev: TR.fleet.hev };
      S0.ice = TOT0 - S0.ev - S0.hev;                 /* 나머지는 내연기관차 */
      const KML = { gasoline: TR.efficiency.gasoline.kmL, diesel: TR.efficiency.diesel.kmL,
                    lpg: TR.efficiency.lpgCar.kmL };  /* 복합연비 km/L */
      const KML_HEV = TR.efficiency.hybrid.kmL;       /* 하이브리드 18 km/L */
      const KWH_EV = TR.efficiency.ev.kmKwh;          /* 전기차 전비 5.2 km/kWh */
      const CF = { gasoline: FAC.gasoline.v, diesel: FAC.diesel.v, lpg: FAC.lpg.v, elec: FAC.elec.v };
      const MIX = { gasoline: 0.60, diesel: 0.30, lpg: 0.10 };   /* 내연기관 연료 구성 가정 */
      const BAT_KWH = 65;                             /* 전기차 1대 배터리 용량 kWh */
      const EV_2024 = 0.09, HEV_2024 = 0.15;          /* 2024년 신차 판매비중 근사 */
      const NONROAD = 4.9;                            /* 비도로 수송(해운·항공·철도) MtCO₂ */
      const KM_T = TR.annualKm.truck, KM_B = TR.annualKm.bus;
      const N_T = TR.fleet.truck, N_B = TR.fleet.bus;
      const DEMAND_TWH = D.power.demandTWh2023;       /* 2023년 총 전력소비 588 TWh */
      const EV_GOAL30 = TR.evShareTarget.y2030;       /* 2030 무공해차 보급목표 450만대 */

      const DEF = { ev30: 50, ev40: 90, hev: 20, g: 0.5, km: TR.annualKm.car, life: 15, elec: 'mid', loss: 3.5, imp: 0.8, year: 2035 };
      const P = Object.assign({}, DEF);

      /* ───────── 2. 순수 계산부 (DOM·3D를 건드리지 않음) ───────── */

      /* 생존곡선을 평균수명 L에 맞춰 나이축으로 늘림 : S_L(a) = S(a × 15/L) */
      function survCurve(life) {
        const s = [], kk = LIFE0 / life;
        for (let a = 0; a <= HIST; a++) {
          const idx = a * kk;
          if (a === HIST || idx >= SURV.length - 1) { s.push(0); continue; }
          const i = Math.floor(idx);
          s.push(SURV[i] + (SURV[i + 1] - SURV[i]) * (idx - i));
        }
        return s;
      }
      /* 신차 전기차 판매비중 : 2024(9%) → 2030 → 2040 선형, 2040 이후 유지 */
      function evShareAt(y, p) {
        const a = p.ev30 / 100, b = p.ev40 / 100;
        if (y <= Y0) return EV_2024;
        if (y <= 2030) return U.lerp(EV_2024, a, (y - Y0) / (2030 - Y0));
        if (y <= 2040) return U.lerp(a, b, (y - 2030) / 10);
        return b;
      }
      /* 전력 배출계수 경로 kgCO₂/kWh */
      function elecAt(y, mode) {
        if (mode === 'fixed') return CF.elec;
        return U.lerp(CF.elec, mode === 'net0' ? 0.05 : 0.15, U.clamp((y - Y0) / (2050 - Y0), 0, 1));
      }
      /* 화물차·버스가 승용차 평균보다 더 달리는 만큼의 추가 배출(MtCO₂/년, 전환 제외 블록) */
      function hdExtra(km) {
        return (Math.max(0, KM_T - km) * N_T + Math.max(0, KM_B - km) * N_B)
               / KML.diesel * CF.diesel / 1e9;
      }

      let K_REAL = 1;   /* 실주행·중량차 보정계수 (아래에서 역산) */

      /* 스톡-턴오버 본체. mode: 'user' | 'bau'(판매비중 2024년 동결) */
      function runModel(p, mode) {
        const S = survCurve(p.life);
        let SS = 0; for (let a = 0; a <= AGE; a++) SS += S[a];

        /* 2024년 이전 이력 : 초기 스톡을 생존곡선 형태의 연령분포에 균등 배분 */
        const nI = [], nH = [], nE = [];
        const h = { ice: S0.ice / SS, hev: S0.hev / SS, ev: S0.ev / SS };
        for (let i = 0; i < HIST; i++) { nI.push(h.ice); nH.push(h.hev); nE.push(h.ev); }

        const o = { ice: [], hev: [], ev: [], total: [], newEv: [], newSh: [],
                    road: [], twh: [], bat: [], emis: [] };
        let prev = S0.ice + S0.hev + S0.ev;

        for (let k = 0; k < NY; k++) {
          const y = Y0 + k, j = HIST + k;
          /* (1) 폐차 = Σ 신규(t−a) × [S(a−1) − S(a)] */
          let scrap = 0;
          for (let a = 1; a <= HIST; a++) scrap += (nI[j - a] + nH[j - a] + nE[j - a]) * (S[a - 1] - S[a]);
          /* (2) 총 등록대수 목표에서 신규 등록 대수를 역산 */
          const target = TOT0 * Math.pow(1 + p.g / 100, k);
          const nTot = Math.max(0, target - prev + scrap);
          /* (3) 차종별 신규 = 신규 × 판매비중 (EV+HEV ≤ 100%) */
          const sEv = (mode === 'bau') ? EV_2024 : evShareAt(y, p);
          const sHev = Math.min((mode === 'bau') ? HEV_2024 : p.hev / 100, 1 - sEv);
          nE.push(nTot * sEv); nH.push(nTot * sHev); nI.push(nTot * Math.max(0, 1 - sEv - sHev));

          /* (4) 차종별 스톡 + (5) 연료·전력 소비 — 차령(연식)별 효율로 누적 */
          let stI = 0, stH = 0, stE = 0, Lg = 0, Ld = 0, Ll = 0, Lh = 0, kwh = 0;
          for (let a = 0; a <= AGE; a++) {
            const s = S[a];
            if (s <= 0) continue;
            const ef = Math.pow(1 + p.imp / 100, (y - a) - Y0);   /* 그 해 신차의 효율 배수 */
            const vI = nI[j - a] * s, vH = nH[j - a] * s, vE = nE[j - a] * s;
            stI += vI; stH += vH; stE += vE;
            const kmI = vI * p.km;
            Lg += kmI * MIX.gasoline / (KML.gasoline * ef);
            Ld += kmI * MIX.diesel / (KML.diesel * ef);
            Ll += kmI * MIX.lpg / (KML.lpg * ef);
            Lh += vH * p.km / (KML_HEV * ef);
            kwh += vE * p.km / (KWH_EV * ef);
          }
          const chg = kwh * (1 + p.loss / 100);       /* 송배전 손실 반영 충전전력 kWh */
          const eIce = (Lg * CF.gasoline + Ld * CF.diesel + Ll * CF.lpg) / 1e9;
          const eHev = (Lh * CF.gasoline) / 1e9;
          const eEv = (chg * elecAt(y, p.elec)) / 1e9;
          const tot = stI + stH + stE;

          o.ice.push(stI); o.hev.push(stH); o.ev.push(stE); o.total.push(tot);
          o.newEv.push(nE[j]); o.newSh.push(sEv);
          o.road.push(eIce + eHev + eEv + hdExtra(p.km));
          o.twh.push(chg / 1e9); o.bat.push(nE[j] * BAT_KWH / 1e6);
          prev = tot;
        }
        /* 도로수송 모델값에 실주행 보정 + 비도로 배출을 더해 부문 총배출로 */
        for (let k = 0; k < NY; k++) o.emis.push(K_REAL * o.road[k] + NONROAD);
        return o;
      }

      /* 보정계수 역산 : 기본 파라미터에서 2024년 도로수송 배출이
         2018년 도로수송 수준(98.1 − 4.9 = 93.2 MtCO₂)이 되도록 한 번만 계산 */
      K_REAL = (E2018 - NONROAD) / runModel(DEF, 'user').road[0];

      function compute(p) {
        const me = runModel(p, 'user'), bau = runModel(p, 'bau'), i30 = 2030 - Y0;
        let cum = 0;
        for (let k = 0; k < NY; k++) cum += (bau.emis[k] - me.emis[k]);
        return { me: me, bau: bau, i30: i30, ev30: me.ev[i30], e30: me.emis[i30],
                 cut30: (E2018 - me.emis[i30]) / E2018 * 100, cum: cum };
      }

      /* ───────── 3. Zdog 아이소메트릭 장면 (한 번만 생성) ───────── */
      await ctx.load('zdog');
      const Z = window.Zdog, TAU = Z.TAU;
      const VIEW = { x: -0.50, y: -0.62 };
      const N_CARS = 20, ROAD_L = 300, LANE_Z = 17;
      const CAR_C = { ice: '#8b96a8', hev: '#22d3ee', ev: '#3ddc97' };
      const SHADE = [1, 0.80, 0.88, 0.94, 1.20, 0.70];   /* Box 면별 명암 */

      const canvas = document.createElement('canvas');
      canvas.style.display = 'block'; canvas.style.cursor = 'grab';
      canvas.width = ctx.stage.clientWidth || 640; canvas.height = ctx.stage.clientHeight || 380;
      ctx.stage.appendChild(canvas);

      const illo = new Z.Illustration({ element: canvas, zoom: 2, dragRotate: true, resize: false,
        width: canvas.width, height: canvas.height, rotate: { x: VIEW.x, y: VIEW.y } });
      const world = new Z.Anchor({ addTo: illo, translate: { y: 16 } });

      /* Box 면 색 갈아입히기(자식 Rect 를 직접 칠함) / 그룹 보이기·숨기기 */
      function paint(box, color) {
        box.color = color;
        const ch = box.children || [];
        for (let i = 0; i < ch.length; i++) {
          const s = SHADE[i % SHADE.length];
          ch[i].color = (s >= 1) ? U.mix(color, '#ffffff', s - 1) : U.mix(color, '#0b1020', 1 - s);
        }
      }
      function setVis(node, on) {
        node.visible = on;
        (node.children || []).forEach(function (c) { setVis(c, on); });
      }

      /* 2차선 도로 + 중앙선 + 뒤편 도시 실루엣(장식) */
      new Z.Rect({ addTo: world, width: ROAD_L, height: 76, fill: true, color: '#131b2c',
                   stroke: 4, rotate: { x: TAU / 4 }, translate: { y: 1.5 } });
      for (let i = -6; i <= 6; i++) new Z.Rect({ addTo: world, width: 15, height: 1.8, fill: true,
        stroke: 0, color: '#43537a', rotate: { x: TAU / 4 }, translate: { x: i * 23, y: 0.6 } });
      for (let i = 0, bh = 0; i < 5; i++) {
        bh = 16 + (i % 3) * 13;
        new Z.Box({ addTo: world, width: 20, height: bh, depth: 16, stroke: 1, fill: true,
                    color: '#1b2740', topFace: '#27385c', translate: { x: -110 + i * 55, y: -bh / 2, z: 58 } });
      }

      /* 차량 1대 = 차체 Box + 캐빈 Box + 창문 Shape + 바퀴 Cylinder 4개 */
      function makeCar() {
        const g = new Z.Anchor({ addTo: world });
        const body = new Z.Box({ addTo: g, width: 19, height: 6, depth: 9.5, stroke: 1, fill: true,
                                 color: CAR_C.ice, translate: { y: -5.2 } });
        const cabin = new Z.Box({ addTo: g, width: 9.5, height: 5, depth: 8.6, stroke: 1, fill: true,
                                  color: CAR_C.ice, translate: { x: -1.2, y: -10.2 } });
        new Z.Shape({ addTo: g, closed: true, fill: true, stroke: 1, color: '#cbe9ff',
                      path: [{ x: -4.2, y: -1.8 }, { x: 3.8, y: -1.8 }, { x: 3.0, y: 1.8 }, { x: -4.2, y: 1.8 }],
                      translate: { x: -1.2, y: -10.4, z: 4.4 } });
        [[-6, 5], [6, 5], [-6, -5], [6, -5]].forEach(function (w) {
          new Z.Cylinder({ addTo: g, diameter: 5.2, length: 2, stroke: 0.5, fill: true,
                           color: '#161d2c', frontFace: '#28344e', translate: { x: w[0], y: -2.6, z: w[1] } });
        });
        return { g: g, body: body, cabin: cabin };
      }
      const cars = [];
      for (let i = 0; i < N_CARS; i++) {
        const c = makeCar(), up = i < N_CARS / 2;
        c.dir = up ? 1 : -1;
        c.x = -ROAD_L / 2 + 8 + (i % (N_CARS / 2)) * (ROAD_L / (N_CARS / 2));
        c.v = 17 + (i % 5) * 3;                       /* 이동 속도 단위/초 */
        c.g.translate.z = up ? -LANE_Z : LANE_Z;
        c.g.rotate.y = up ? 0 : TAU / 2;
        c.g.translate.x = c.x;
        cars.push(c);
      }

      /* 충전소 = 기둥 Box + 번개 Shape (EV 스톡 비율만큼 켜짐) */
      const stations = [];
      for (let i = 0; i < 10; i++) {
        const g = new Z.Anchor({ addTo: world, translate: { x: -117 + i * 26, z: -48 } });
        new Z.Box({ addTo: g, width: 7, height: 17, depth: 6, stroke: 1, fill: true,
                    color: '#22405f', topFace: '#2f5b85', translate: { y: -8.5 } });
        new Z.Shape({ addTo: g, closed: true, fill: true, stroke: 0.8, color: '#ffd166',
                      path: [{ x: 1.6, y: -5.6 }, { x: -1.6, y: -0.6 }, { x: 0.2, y: -0.6 },
                             { x: -1.6, y: 5.2 }, { x: 1.8, y: -0.2 }, { x: 0.2, y: -0.2 }],
                      translate: { y: -9.5, z: 3.3 } });
        stations.push(g);
      }

      /* 차량 색을 도로 전체에 골고루 흩기 위한 고정 순서(시드 고정 = 재현성) */
      const ORDER = (function () {
        const r = U.rng(11), a = U.range(N_CARS);
        for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)), t = a[i]; a[i] = a[j]; a[j] = t; }
        return a;
      })();
      function fit() {
        const w = ctx.stage.clientWidth || 640, hh = ctx.stage.clientHeight || 380;
        if (typeof illo.setSize === 'function') illo.setSize(w, hh);
        else { canvas.width = w; canvas.height = hh; }
        illo.zoom = Math.max(0.75, Math.min(w / 330, hh / 205));
      }
      fit();
      const ro = window.ResizeObserver ? new ResizeObserver(fit) : null;
      if (ro) ro.observe(ctx.stage); else window.addEventListener('resize', fit);

      /* ───────── 4. KPI · 보조 차트 ───────── */
      const kEv = ctx.ui.kpi(ctx.kpis, { label: '2030년 전기차 등록대수', unit: '만대', tone: 'accent', bar: 0 });
      const kE30 = ctx.ui.kpi(ctx.kpis, { label: '2030년 수송 배출', unit: 'MtCO₂', bar: 0 });
      const kCut = ctx.ui.kpi(ctx.kpis, { label: '2018년 대비 감축률', unit: '%' });
      const kCum = ctx.ui.kpi(ctx.kpis, { label: '누적 감축 2024~2050', unit: 'MtCO₂' });
      const kTwh = ctx.ui.kpi(ctx.kpis, { label: '충전 전력 수요', unit: 'TWh' });
      const kBat = ctx.ui.kpi(ctx.kpis, { label: '배터리 수요', unit: 'GWh' });

      const years = U.range(NY, Y0);
      const auxRow = ctx.auxRow();
      const hostA = ctx.auxBox({ host: auxRow, height: 235, title: '🚙 차종별 등록대수 추이',
        note: '쌓인 높이가 총 등록대수(만대)입니다. 초록(전기차)이 밑에서 밀어 올리는 속도가 곧 전환 속도입니다.' });
      const hostB = ctx.auxBox({ host: auxRow, height: 235, title: '📉 수송부문 배출 경로',
        note: '내 시나리오 vs 동결 기준선(2024년 판매비중 유지). ◆는 2030 NDC 목표 61.0, 회색 파선은 2018년 98.1 MtCO₂.' });

      const line = function (label, color, dash, fill) {
        return { label: label, data: [], borderColor: color, backgroundColor: fill || color,
                 borderWidth: 2, borderDash: dash || [], fill: !!fill, pointRadius: 0, tension: 0.25 };
      };
      const chA = await ctx.chart(hostA, {
        type: 'line',
        data: { labels: years, datasets: [
          line('내연기관차', '#94a3b8', null, 'rgba(148,163,184,.40)'),
          line('하이브리드', '#22d3ee', null, 'rgba(34,211,238,.40)'),
          line('전기차', '#3ddc97', null, 'rgba(61,220,151,.45)')] },
        options: { responsive: true, maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          scales: { y: { stacked: true, title: { display: true, text: '만대' } },
                    x: { ticks: { maxTicksLimit: 8 } } },
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 10 } },
            tooltip: { callbacks: { label: function (c) {
              return c.dataset.label + ' ' + U.fmt(c.parsed.y, 0) + '만대'; } } } } }
      });
      const chB = await ctx.chart(hostB, {
        type: 'line',
        data: { labels: years, datasets: [
          line('내 시나리오', '#3ddc97'),
          line('동결 기준선(BAU)', '#f87171', [6, 4]),
          line('2018년 수준 98.1', '#64748b', [2, 3]),
          { label: '2030 NDC 목표 61.0', data: [], borderColor: '#fbbf24', backgroundColor: '#fbbf24',
            showLine: false, pointRadius: 7, pointStyle: 'rectRot', pointBorderWidth: 0 }] },
        options: { responsive: true, maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          scales: { y: { beginAtZero: true, title: { display: true, text: 'MtCO₂' } },
                    x: { ticks: { maxTicksLimit: 8 } } },
          plugins: { legend: { position: 'bottom', labels: { boxWidth: 10 } },
            tooltip: { callbacks: { label: function (c) {
              return c.dataset.label + ' ' + U.fmt(c.parsed.y, 1) + ' MtCO₂'; } } } } }
      });

      /* ───────── 5. 갱신부 — 결과를 KPI·차트·3D 에 반영 ───────── */
      let RES = null, speed = 1;

      /* 연도만 바뀔 때 : 모델을 다시 풀지 않고 3D 색 구성과 연도별 KPI 만 갱신 */
      function renderYear() {
        if (!RES) return;
        const m = RES.me, k = U.clamp(Math.round(P.year) - Y0, 0, NY - 1);
        const tot = m.total[k] || 1, fEv = m.ev[k] / tot, fHev = m.hev[k] / tot;

        let nEv = Math.round(N_CARS * fEv), nHev = Math.round(N_CARS * fHev);
        if (nEv + nHev > N_CARS) nHev = N_CARS - nEv;
        cars.forEach(function (c, i) {
          const rank = ORDER[i], t = (rank < nEv) ? 'ev' : (rank < nEv + nHev ? 'hev' : 'ice');
          paint(c.body, CAR_C[t]); paint(c.cabin, CAR_C[t]);
        });
        const ns = Math.round(U.clamp(fEv, 0, 1) * stations.length);
        stations.forEach(function (s, i) { setVis(s, i < ns); });
        speed = P.km / 13000;

        kTwh.set(m.twh[k], { sub: (Y0 + k) + '년 · 총 전력소비(588 TWh)의 ' + U.pct(m.twh[k] / DEMAND_TWH * 100, 1) });
        kBat.set(m.bat[k], { sub: (Y0 + k) + '년 신규 EV ' + U.fmt(m.newEv[k] / 1e4, 0) + '만대 × 65 kWh' });
        ctx.setStatus((Y0 + k) + '년 · EV 스톡 ' + U.pct(fEv * 100, 0)
          + ' · 수송배출 ' + U.fmt(m.emis[k], 1) + ' MtCO₂');
      }

      function renderAll(r) {
        const m = r.me, b = r.bau;
        kEv.set(r.ev30 / 1e4, {
          tone: r.ev30 >= EV_GOAL30 ? 'ok' : (r.ev30 >= EV_GOAL30 * 0.7 ? 'mid' : 'bad'),
          bar: U.clamp(r.ev30 / EV_GOAL30, 0, 1),
          sub: '보급목표 450만대의 ' + U.pct(r.ev30 / EV_GOAL30 * 100, 0)
             + ' · 스톡비중 ' + U.pct(r.ev30 / m.total[r.i30] * 100, 0) });
        kE30.set(r.e30, {
          tone: r.e30 <= T2030 ? 'ok' : (r.e30 <= T2030 * 1.25 ? 'mid' : 'bad'),
          bar: U.clamp((E2018 - r.e30) / (E2018 - T2030), 0, 1),
          sub: 'NDC 목표 61.0 대비 ' + (r.e30 > T2030 ? '+' : '') + U.fmt(r.e30 - T2030, 1) + ' MtCO₂' });
        kCut.set(r.cut30, { tone: r.cut30 >= 37.8 ? 'ok' : (r.cut30 >= 20 ? 'mid' : 'bad'),
          sub: '2018년 98.1 → 2030년 ' + U.fmt(r.e30, 1) + ' MtCO₂' });
        kCum.set(r.cum, { tone: 'accent',
          sub: '기준선 대비 27년 합계 · 연평균 ' + U.fmt(r.cum / NY, 1) + ' MtCO₂' });

        chA.data.datasets[0].data = m.ice.map(function (v) { return v / 1e4; });
        chA.data.datasets[1].data = m.hev.map(function (v) { return v / 1e4; });
        chA.data.datasets[2].data = m.ev.map(function (v) { return v / 1e4; });
        chA.update('none');
        chB.data.datasets[0].data = m.emis.map(function (v) { return U.round(v, 2); });
        chB.data.datasets[1].data = b.emis.map(function (v) { return U.round(v, 2); });
        chB.data.datasets[2].data = years.map(function () { return E2018; });
        chB.data.datasets[3].data = years.map(function (y) { return y === 2030 ? T2030 : null; });
        chB.update('none');
        renderYear();
      }
      const refresh = U.raf(function () { RES = compute(P); renderAll(RES); });

      /* ───────── 6. 조작 패널 ───────── */
      const g1 = ctx.ui.group(ctx.controls, '🔌 신차 판매비중 목표');
      const sEv30 = ctx.ui.slider(g1, { label: '2030년 전기차 판매비중', min: 0, max: 100, step: 5, value: P.ev30,
        unit: '%', help: '새로 팔리는 차 100대 중 전기차 대수입니다. 2024년은 약 9% 수준.',
        onChange: function (v) { P.ev30 = v; refresh(); } });
      const sEv40 = ctx.ui.slider(g1, { label: '2040년 전기차 판매비중', min: 0, max: 100, step: 5, value: P.ev40,
        unit: '%', help: '2030~2040년은 두 값을 직선으로 잇고, 2040년 이후는 이 값을 유지합니다.',
        onChange: function (v) { P.ev40 = v; refresh(); } });
      const sHev = ctx.ui.slider(g1, { label: '하이브리드 판매비중', min: 0, max: 50, step: 5, value: P.hev,
        unit: '%', help: '전기차 비중이 커지면 자동으로 줄어듭니다(합계 100% 상한).',
        onChange: function (v) { P.hev = v; refresh(); } });

      const g2 = ctx.ui.group(ctx.controls, '🚙 차량 · 주행 조건');
      const sG = ctx.ui.slider(g2, { label: '총 등록대수 연증가율', min: -1, max: 3, step: 0.1, value: P.g,
        unit: '%/년', help: '2024년 2,595만대에서 매년 이 비율로 늘거나 줄어듭니다.',
        onChange: function (v) { P.g = v; refresh(); } });
      const sKm = ctx.ui.slider(g2, { label: '연평균 주행거리', min: 8000, max: 20000, step: 500, value: P.km,
        unit: 'km', fmt: function (v) { return U.fmt(v, 0); },
        help: '1대가 1년간 달리는 거리. 대중교통·재택근무가 늘면 줄어듭니다.',
        onChange: function (v) { P.km = v; refresh(); } });
      const sLife = ctx.ui.slider(g2, { label: '차량 평균 수명', min: 10, max: 20, step: 1, value: P.life,
        unit: '년', help: '길수록 헌 차가 늦게 폐차돼 전환이 느려집니다(폐차곡선을 늘려 적용).',
        onChange: function (v) { P.life = v; refresh(); } });
      const sImp = ctx.ui.slider(g2, { label: '전비 · 연비 개선율', min: 0, max: 2, step: 0.1, value: P.imp,
        unit: '%/년', help: '해마다 나오는 신차가 이만큼 좋아집니다(연식별로 따로 적용).',
        onChange: function (v) { P.imp = v; refresh(); } });

      const g3 = ctx.ui.group(ctx.controls, '⚡ 전력 부문 조건');
      const sElec = ctx.ui.segment(g3, { label: '전력 배출계수 경로', value: P.elec,
        options: [{ v: 'fixed', t: '현재 고정' }, { v: 'mid', t: '중간(→0.15)' }, { v: 'net0', t: '탈탄소(→0.05)' }],
        help: '전기차 배출은 전기를 어떻게 만드는지로 결정됩니다. 현재 0.459 kgCO₂/kWh.',
        onChange: function (v) { P.elec = v; refresh(); } });
      const sLoss = ctx.ui.slider(g3, { label: '송배전 손실률', min: 0, max: 8, step: 0.5, value: P.loss,
        unit: '%', help: '발전소에서 충전기까지 오는 동안 사라지는 전기의 비율입니다.',
        onChange: function (v) { P.loss = v; refresh(); } });

      const g4 = ctx.ui.group(ctx.controls, '🎬 연도 보기');
      const sYear = ctx.ui.slider(g4, { label: '3D 표시 연도', min: Y0, max: Y1, step: 1, value: P.year,
        fmt: function (v) { return v + '년'; },
        help: '도로 위 자동차 20대의 색 구성이 그 해의 실제 차종 비율입니다.',
        onChange: function (v) { P.year = v; renderYear(); } });

      let playing = false, playT = 0;
      const btnBox = ctx.ui.buttonRow(g4, [
        { label: '▶ 연도 재생', variant: 'accent', onClick: function () {
            playing = !playing; playT = 0;
            btnBox.firstChild.textContent = playing ? '⏸ 정지' : '▶ 연도 재생'; } },
        { label: '기본값', onClick: function () {
            Object.assign(P, DEF);
            sEv30.set(P.ev30, true); sEv40.set(P.ev40, true); sHev.set(P.hev, true);
            sG.set(P.g, true); sKm.set(P.km, true); sLife.set(P.life, true); sImp.set(P.imp, true);
            sElec.set(P.elec, true); sLoss.set(P.loss, true); sYear.set(P.year, true);
            refresh(); ctx.notify('기본 설정으로 되돌렸습니다'); } }
      ]);
      ctx.ui.legend(ctx.controls, [{ c: CAR_C.ice, t: '내연기관차' }, { c: CAR_C.hev, t: '하이브리드' },
        { c: CAR_C.ev, t: '전기차' }, { c: '#ffd166', t: '충전소(EV 비율 비례)' }]);
      ctx.ui.note(ctx.controls, '🖱️ 3D 화면을 마우스로 끌면 시점이 돌아갑니다. 「연도 재생」을 누르면 '
        + '2024→2050년 차종 구성이 변해가는 모습을 볼 수 있습니다.');

      /* ───────── 7. 애니메이션 루프 (three.js 가 아니라 onFrame 이 없으므로 자체 rAF) ───────── */
      let rafId = 0, prevT = performance.now();
      function frame(now) {
        rafId = requestAnimationFrame(frame);
        let dt = (now - prevT) / 1000; prevT = now;
        if (dt > 0.05) dt = 0.05;
        for (let i = 0; i < cars.length; i++) {
          const c = cars[i];
          c.x += c.dir * c.v * speed * dt;
          if (c.x > ROAD_L / 2) c.x = -ROAD_L / 2;
          if (c.x < -ROAD_L / 2) c.x = ROAD_L / 2;
          c.g.translate.x = c.x;
        }
        if (playing) {
          playT += dt;
          if (playT > 0.28) { playT = 0; sYear.set(P.year >= Y1 ? Y0 : P.year + 1); }
        }
        illo.updateRenderGraph();
      }
      rafId = requestAnimationFrame(frame);

      ctx.registerSnapshot(function () { return canvas.toDataURL('image/png'); });
      ctx.registerReset(function () {
        illo.rotate.set({ x: VIEW.x, y: VIEW.y, z: 0 });
        ctx.notify('시점을 원위치로 되돌렸습니다');
      });
      ctx.onDispose(function () {
        playing = false;
        cancelAnimationFrame(rafId);
        if (ro) ro.disconnect(); else window.removeEventListener('resize', fit);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      });

      /* ───────── 8. 계산식 탭 ───────── */
      ctx.ui.formula(ctx.info, {
        title: '① 차량 스톡-턴오버 (등록·폐차의 관성)',
        desc: '차는 사면 10~20년 굴러갑니다. 그래서 "신차 판매비중"과 "도로 위 차 구성(스톡)"은 다릅니다.',
        eq: ['등록대수(t) = 25,950,000 × (1 + g)^(t − 2024)',
             '폐차(t) = Σ<sub>a</sub> 신규(t−a) × [ S(a−1) − S(a) ]',
             '신규(t) = 등록대수(t) − 등록대수(t−1) + 폐차(t)',
             '스톡<sub>차종</sub>(t) = Σ<sub>a=0..30</sub> 신규<sub>차종</sub>(t−a) × S(a)'],
        list: ['S(a) : 신규 등록 후 a년 생존율 — data.js <code>transport.survival</code> 폐차곡선',
               '평균수명 L 반영 : S<sub>L</sub>(a) = S(a × 15 / L) — 나이축을 늘려 폐차를 늦춤',
               'g : 총 등록대수 연증가율(슬라이더), 신규 = 대수 증가분 + 폐차 대체분',
               '2024년 이전 이력은 초기 스톡(내연 2,355만·HEV 180만·EV 60만대)을 생존곡선 형태의 연령분포에 균등 배분해 만들었습니다.']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 차종별 배출량',
        desc: '연식별로 그 해 신차의 효율을 적용해 연료·전력 소비를 누적합니다.',
        eq: ['내연기관 = Σ<sub>연료</sub> ( 주행거리 × 스톡 × 비중<sub>연료</sub> ÷ 연비<sub>연료</sub> ) × 배출계수<sub>연료</sub>',
             '하이브리드 = ( 주행거리 × 스톡 ÷ 18 km/L ) × 2.097 kgCO₂/L',
             '전기차 = ( 주행거리 × 스톡 ÷ 5.2 km/kWh ) × (1 + 송배전손실) × 전력계수(t)',
             '효율(연식 y) = 기준효율 × (1 + 개선율)^(y − 2024)'],
        list: ['연료 구성 가정 — 휘발유 : 경유 : LPG = 60 : 30 : 10',
               '연비 12.0 / 14.0 / 9.0 km/L, 배출계수 2.097 / 2.582 / 1.868 kgCO₂/L (data.js)',
               '전력 배출계수 경로 : 고정 0.459 · 중간 0.459→0.15 · 탈탄소 0.459→0.05 (2050년까지 선형)',
               '단위 환산 : kgCO₂ ÷ 10⁹ = MtCO₂ , kWh ÷ 10⁹ = TWh , 신규 EV × 65 kWh ÷ 10⁶ = GWh']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 부문 총배출로 맞추기 (보정 방법)',
        desc: '위 모델은 승용차급 연비·주행거리를 쓰므로 부문 통계보다 작게 나옵니다. 두 항을 더해 맞춥니다.',
        eq: ['수송배출(t) = k × [ 도로수송 모델(t) + 중량차 추가분 ] + 4.9 MtCO₂',
             'k = 93.2 ÷ (기본설정 2024년 모델값) = ' + U.fmt(K_REAL, 2)],
        list: ['중량차 추가분 : 화물차 360만대(24,000 km)·버스 43만대(55,000 km)가 승용차 평균보다 더 달리는 '
             + '거리의 경유 소비 — 전기화 대상에서 제외되는 고정 블록',
               'k = ' + U.fmt(K_REAL, 2) + ' : 실주행 연비 악화(공인연비 대비 통상 +20~35%)와 중량차 구성을 한 번에 '
             + '반영한 보정계수. 기본 설정에서 2024년 도로수송 배출이 2018년 수준(93.2 MtCO₂)이 되도록 역산했습니다.',
               '비도로 수송 4.9 MtCO₂ : 2018년 수송 98.1 중 도로 약 95%를 가정한 잔여(해운·항공·철도)',
               '기준선(BAU) : 판매비중을 2024년 수준(EV 9% · HEV 15%)에 동결한 시나리오. 누적 감축은 이 선과의 면적 차이입니다.']
      });
      ctx.ui.note(ctx.info, '⚠️ 이 모델은 <b>화물차·버스도 승용차와 같은 비율로 전기화된다</b>고 가정하므로 감축량이 '
        + '다소 과대평가될 수 있습니다. 배터리 생산·폐차의 수명주기 배출, 수소차, 모달시프트, 연료가격 효과는 넣지 '
        + '않았습니다. 교육용 근사 계산이며 공식 전망을 대체하지 않습니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>등록대수 2,595만대 · 폐차(생존)곡선 · 연비/전비</b>: data.js <code>transport</code> (국토교통부 자동차등록현황, 에너지경제연구원 통계 근사)',
        '<b>배출계수</b>: 환경부 탄소중립포인트(자동차) — 휘발유 2.097 · 경유 2.582 · LPG 1.868 kgCO₂/L, 전력 0.459 kgCO₂/kWh',
        '<b>2018년 수송 98.1 / 2030 목표 61.0 MtCO₂</b>: 2030 NDC 상향안(2021) 부문별 목표 — data.js <code>ghg.sectors</code>',
        '<b>2030 무공해차 보급목표 450만대</b>: data.js <code>transport.evShareTarget</code>',
        '<b>배터리 65 kWh/대</b>: 국내 보급 승용 전기차 평균 용량 가정값',
        '<b>총 전력소비 588 TWh(2023)</b>: data.js <code>power.demandTWh2023</code>'
      ]);

      /* ───────── 9. CSV 내보내기 · 첫 계산 ───────── */
      ctx.registerExport(function () {
        const rows = [['연도', '총 등록대수(대)', '내연기관(대)', '하이브리드(대)', '전기차(대)', 'EV 스톡비중(%)',
                       '신차 EV비중(%)', '수송배출(MtCO2)', '기준선 배출(MtCO2)', '충전전력(TWh)', '배터리수요(GWh)']];
        const m = RES.me, b = RES.bau;
        for (let k = 0; k < NY; k++) {
          rows.push([Y0 + k, Math.round(m.total[k]), Math.round(m.ice[k]), Math.round(m.hev[k]),
                     Math.round(m.ev[k]), U.round(m.ev[k] / m.total[k] * 100, 2), U.round(m.newSh[k] * 100, 1),
                     U.round(m.emis[k], 2), U.round(b.emis[k], 2), U.round(m.twh[k], 2), U.round(m.bat[k], 1)]);
        }
        return rows;
      });

      /* 첫 화면은 다음 프레임을 기다리지 않고 즉시 그린다(빈 화면 방지) */
      RES = compute(P);
      renderAll(RES);
    }
  });
})(window.ClimateSim);
