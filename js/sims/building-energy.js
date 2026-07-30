/* =====================================================================
   건물 에너지·그린리모델링 시뮬레이터 — 도일법(Degree-Day Method)
   사용 라이브러리: Babylon.js 9(9.18.2 고정), Chart.js 4
   핵심 계산식: UA = ΣU·A,  H_v = 0.34·ACH·V·(1−η_HRV)  [W/K]
               Q_h = (UA+H_v)·HDD·24/1000 − η_util·(Q_int+Q_sol)  [kWh/년]
               단위면적 1차에너지 = Σ(최종에너지×환산계수) ÷ 연면적
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'building-energy',
    title: '건물 에너지·그린리모델링 시뮬레이터',
    icon: '🏢',
    category: 'energy',
    tags: ['건물', '단열', '그린리모델링', '열관류율', '도일법', 'retrofit', 'U-value', 'degree-day'],
    libs: ['Babylon.js 9', 'Chart.js 4'],
    needs: ['babylon', 'chart'],
    summary: '단열·창호·설비를 바꿔 건물 에너지와 투자 회수기간을 계산합니다.',

    async mount(ctx) {
      const U = ctx.util, D = ctx.data, B = D.building;

      /* ─── 0. 상수·가정값 (근거는 「🧮 계산식」 탭에 명시) ─── */
      const H_FL = 3.3, RHO_C = 0.34;     /* 층고 m · 공기 용적비열 Wh/m³·K */
      const SHGC = 0.55, SOUTH_R = 0.30;  /* 창 태양열취득률 · 남향 창 비율 */
      const G_WIN = 350, G_SUM = 420;     /* 겨울/여름 창면 일사 kWh/m² (가정) */
      const ETA_UTIL = 0.90;              /* 무상열 이용률 */
      const H_HEAT = 2900, H_COOL = 1200; /* 난방·냉방 기간 h/년 */
      const KWH_M3 = 10.55;               /* 도시가스 열량 kWh/m³ */
      const PF = { elec: 2.75, gas: 1.1, dh: 0.728 };   /* 1차에너지 환산계수 */
      const PV_YIELD = 1300;              /* 태양광 연발전량 kWh/kW·년 */
      const DH_PRICE = 95, DH_DIST = 0.95;/* 지역난방 요금 원/kWh · 배관효율 */
      const YEARS = 20;                   /* 경제성 분석기간 */
      const R_DISC = D.econ.discountRate;           /* 할인율 4.5% */
      const P_ELEC = D.econ.fuelPrice.elecKwh;      /* 전기 원/kWh */
      const P_GAS = D.econ.fuelPrice.cityGasM3;     /* 도시가스 원/m³ */
      const A_PER_KW = D.solar.areaPerKw;           /* 태양광 9 m²/kW */
      /* 용도별 조명·기기 전력 / 급탕 열 원단위 kWh/m²·년 (문헌 범위 가정값) */
      const USE = {
        apt: { light: 18, dhw: 26 }, house: { light: 20, dhw: 28 },
        office: { light: 42, dhw: 6 }, school: { light: 22, dhw: 8 },
        retail: { light: 60, dhw: 8 }, hosp: { light: 55, dhw: 45 }
      };
      const LIGHT_REF = 18;    /* 내부발열 용도보정 기준(아파트) */
      const GRADES = [[60, '1+++'], [90, '1++'], [120, '1+'], [150, '1등급'],
                      [190, '2등급'], [240, '3등급'], [1e9, '4등급 이하']];
      const heatScale = U.scale(['#2563eb', '#22d3ee', '#a3e635', '#fbbf24', '#f87171']);
      const cityNames = D.cities.list.map(c => c.name)
        .filter(n => D.cities.degreeDays[n] && typeof D.cities.degreeDays[n].hdd === 'number');

      /* ─── 0-1. 색 안전장치 ───
         U.mix()/U.scale() 는 '#rrggbb' 만 파싱하고 BABYLON.Color3.FromHexString() 은 7자리 hex 만 받는다.
         t 가 NaN 이면 scale 내부에서 colors[NaN] → undefined 가 되므로 여기서 반드시 정규화한다. */
      const HEX6 = /^#[0-9a-fA-F]{6}$/, HEX3 = /^#[0-9a-fA-F]{3}$/;
      function hex6(c, fb) {
        if (typeof c === 'string') {
          const s = c.trim();
          if (HEX6.test(s)) return s.toLowerCase();
          if (HEX3.test(s)) return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toLowerCase();
        }
        return fb || '#9aa7bd';                       /* 최후 폴백: 외벽 기본색 */
      }
      /* 0~1 값 → 열 스케일 색(Babylon Color3). 숫자가 아니면 0(파랑)으로 본다 */
      function heatCol(t, fb) {
        const v = Number(t);
        return BABYLON.Color3.FromHexString(hex6(heatScale(isFinite(v) ? U.clamp(v, 0, 1) : 0), fb));
      }

      /* ─── 0-2. 데이터 안전장치 ───
         degreeDays 에는 한글 도시명 8개(서울/부산/인천/대구/대전/광주/강릉/제주)만 있다.
         도시 목록이 바뀌어도 undefined.hdd 로 터지지 않게 폴백을 둔다. */
      const DD_FB = (function () {
        const d = D.cities.degreeDays['서울'];
        return (d && typeof d.hdd === 'number') ? d : { hdd: 2500, cdd: 350 };
      })();
      function ddOf(city) {
        const d = D.cities.degreeDays[city];
        return (d && typeof d.hdd === 'number' && typeof d.cdd === 'number') ? d : DD_FB;
      }
      /* 등급 — eui 가 NaN·Infinity 라도 find() 가 undefined 를 돌려주지 않게 감싼다 */
      function gradeOf(eui) {
        const v = isFinite(eui) ? eui : Infinity;
        const g = GRADES.find(x => v < x[0]);
        return g ? g[1] : GRADES[GRADES.length - 1][1];
      }

      /* ─── 1. 조작 파라미터 ─── */
      const P = {
        type: 'office', city: cityNames.indexOf('서울') >= 0 ? '서울' : (cityNames[0] || '서울'),
        area: 5000, floors: 5, aspect: 1.4, wwr: 40,
        uWall: B.uTarget.wall, uWin: B.uTarget.window, uRoof: B.uTarget.roof,
        uFloor: B.uTarget.floor, ach: B.infiltration.normal, hrv: false,
        heat: 'hp', pv: 30, showBefore: false
      };

      /* ─── 2. 순수 계산 (DOM·3D 를 만지지 않음) ─── */
      /* 2-1. 형상: 연면적·층수·종횡비 → 부위별 외피면적 */
      function geometry(p) {
        const af = p.area / p.floors;                              /* 기준층 바닥면적 m² */
        const b = Math.sqrt(af / p.aspect), a = p.aspect * b;      /* 세로·가로 m */
        const wall = 2 * (a + b) * H_FL * p.floors, win = wall * (p.wwr / 100);
        return { af: af, a: a, b: b, height: H_FL * p.floors, wallGross: wall,
                 win: win, wallOpaque: wall - win, roof: af, floor: af,
                 volume: af * H_FL * p.floors };
      }

      /* 2-2. 성능조합(cfg) 하나에 대한 연간 에너지·비용·배출 */
      function evalCase(p, g, cfg) {
        const dd = ddOf(p.city), use = USE[p.type] || USE.office;
        /* ① 관류 열손실계수 — 바닥은 지반접촉 보정 0.5 */
        const UA = cfg.uWall * g.wallOpaque + cfg.uWin * g.win
                 + cfg.uRoof * g.roof + cfg.uFloor * g.floor * 0.5;
        /* ② 환기 열손실계수 */
        const Hv = RHO_C * cfg.ach * g.volume * (1 - (cfg.hrv ? B.hrvEff : 0));
        /* ③ 무상열 — 내부발열은 용도별 조명·기기 밀도로 보정 */
        const gInt = B.intGain * (use.light / LIGHT_REF);           /* W/m² */
        const qInt = gInt * p.area * H_HEAT / 1000;                 /* kWh */
        const qSol = g.win * SHGC * SOUTH_R * G_WIN * 0.6;          /* kWh */
        /* ④ 난방 부하(도일법) → 무상열 차감 후 0 으로 클램프 */
        const qHg = (UA + Hv) * dd.hdd * 24 / 1000;
        const qH = Math.max(0, qHg - ETA_UTIL * (qInt + qSol));
        /* ⑤ 냉방 부하 → 전력 */
        const eCool = ((UA + Hv) * dd.cdd * 24 / 1000 + gInt * p.area * H_COOL / 1000
                     + g.win * SHGC * G_SUM * 0.5) / B.cop.ac;
        /* ⑥ 급탕 열 · 조명기기 전력 */
        const qDhw = use.dhw * p.area, eLight = use.light * p.area;
        /* ⑦ 열원별 최종에너지 */
        let eH = 0, eD = 0, gH = 0, gD = 0, dH = 0, dD = 0;
        if (cfg.heat === 'boiler') { gH = qH / B.cop.boiler; gD = qDhw / B.cop.boiler; }
        else if (cfg.heat === 'hp') { eH = qH / B.cop.heatPump; eD = qDhw / B.cop.heatPump; }
        else { dH = qH / DH_DIST; dD = qDhw / DH_DIST; }
        /* ⑧ 옥상 태양광 — 건물 전기 사용량 범위에서만 상계 */
        const pvKw = g.roof * (cfg.pv / 100) / A_PER_KW, pvGen = pvKw * PV_YIELD;
        const elecUse = eH + eD + eCool + eLight;
        const pvUsed = Math.min(pvGen, elecUse), elecNet = elecUse - pvUsed;
        const cr = elecUse > 0 ? 1 - pvUsed / elecUse : 1;   /* 상계 후 남은 비율 */
        const gasM3 = (gH + gD) / KWH_M3, dhKwh = dH + dD;
        /* ⑨ 용도별 1차에너지 */
        const pe = { heat: eH * cr * PF.elec + gH * PF.gas + dH * PF.dh, cool: eCool * cr * PF.elec,
                     dhw: eD * cr * PF.elec + gD * PF.gas + dD * PF.dh, light: eLight * cr * PF.elec };
        const primary = pe.heat + pe.cool + pe.dhw + pe.light, eui = primary / p.area;
        /* ⑩ 배출량 — 지역난방 계수는 kgCO₂/MJ 이므로 ×3.6 */
        const co2 = (elecNet * D.factors.elec.v + gasM3 * D.factors.cityGas.v
                   + dhKwh * 3.6 * D.factors.heatDist.v) / 1000;    /* tCO₂ */
        /* ⑪ 연간 에너지비용 */
        const cost = elecNet * P_ELEC + gasM3 * P_GAS + dhKwh * DH_PRICE;
        return { cfg: cfg, UA: UA, Hv: Hv, hSpec: (UA + Hv) / p.area, qHg: qHg, qH: qH,
                 eCool: eCool, qDhw: qDhw, eLight: eLight, elecNet: elecNet, gasM3: gasM3,
                 dhKwh: dhKwh, pvKw: pvKw, pvGen: pvGen, pe: pe, primary: primary, eui: eui,
                 grade: gradeOf(eui), co2: co2, cost: cost };
      }

      /* 2-3. 전체 계산 — 투자비·회수기간·NPV 포함 */
      function compute(p) {
        const g = geometry(p);
        /* 개선 후 = 현재 조작값(P 의 키 이름이 cfg 와 같으므로 그대로 넘긴다) */
        const after = evalCase(p, g, p);
        const before = evalCase(p, g, { uWall: B.uOld.wall, uWin: B.uOld.window, uRoof: B.uOld.roof,
          uFloor: B.uOld.floor, ach: B.infiltration.old, hrv: false, heat: 'boiler', pv: 0 });
        /* 공사 항목별 투자비 — 노후 대비 10% 이상 개선된 항목만 계상 */
        const C = B.retrofitCost, inv = [];
        if (p.uWall < B.uOld.wall * 0.9) inv.push(['외벽 단열 보강', C.wallInsul * g.wallOpaque]);
        if (p.uWin < B.uOld.window * 0.9) inv.push(['창호 교체', C.windowUpgrade * g.win]);
        if (p.uRoof < B.uOld.roof * 0.9) inv.push(['지붕 단열 보강', C.roofInsul * g.roof]);
        if (p.hrv) inv.push(['열회수환기 설치', C.hrv * p.area]);
        if (p.heat === 'hp') inv.push(['전기 히트펌프 교체', C.heatPump * p.area]);
        if (after.pvKw > 0) inv.push(['옥상 태양광', C.solar * after.pvKw]);
        const invest = U.sum(inv.map(x => x[1]));
        const saving = before.cost - after.cost;
        const cs = [-invest], cn = [-invest];
        for (let t = 1; t <= YEARS; t++) {
          cs.push(cs[t - 1] + saving); cn.push(cn[t - 1] + saving / Math.pow(1 + R_DISC, t));
        }
        return { g: g, after: after, before: before, invItems: inv, invest: invest,
                 saving: saving, payback: saving > 0 ? invest / saving : Infinity,
                 npv: cn[YEARS], cashSimple: cs, cashNpv: cn,
                 cut: before.primary > 0 ? (1 - after.primary / before.primary) * 100 : 0 };
      }

      /* ─── 3. 3D 씬 (Babylon.js) ─── */
      await ctx.load('babylon');
      const canvas = document.createElement('canvas');
      canvas.style.cssText = 'width:100%;height:100%;display:block;outline:none';
      ctx.stage.appendChild(canvas);
      const engine = new BABYLON.Engine(canvas, true, { preserveDrawingBuffer: true, stencil: true });
      const scene = new BABYLON.Scene(engine);
      scene.clearColor = new BABYLON.Color4(0.027, 0.04, 0.08, 1);
      const cam = new BABYLON.ArcRotateCamera('카메라', -Math.PI / 2.6, Math.PI / 3.2, 90,
        BABYLON.Vector3.Zero(), scene);
      cam.attachControl(canvas, true);
      cam.wheelPrecision = 8; cam.lowerRadiusLimit = 8; cam.upperRadiusLimit = 3000;
      cam.lowerBetaLimit = 0.15; cam.upperBetaLimit = Math.PI / 2.02;
      new BABYLON.HemisphericLight('환경광', new BABYLON.Vector3(0, 1, 0), scene).intensity = 0.8;
      const dl = new BABYLON.DirectionalLight('태양광원', new BABYLON.Vector3(-0.55, -1, -0.35), scene);
      dl.position = new BABYLON.Vector3(80, 140, 60); dl.intensity = 1.1;

      /* 재질은 한 번만 만들고 색만 갱신한다 (지오메트리 재생성 최소화) */
      function mat(name, hex, alpha) {
        const m = new BABYLON.StandardMaterial(name, scene);
        m.diffuseColor = BABYLON.Color3.FromHexString(hex6(hex));
        m.specularColor = new BABYLON.Color3(0.05, 0.05, 0.05);
        if (alpha !== undefined) m.alpha = alpha;
        return m;
      }
      const wallMat = mat('외벽', '#9aa7bd'), glassMat = mat('창유리', '#7fd4ff', 0.86),
            roofMat = mat('지붕', '#4b5566'), pvMat = mat('태양광패널', '#12244a'),
            arrowMat = mat('열손실', '#f87171', 0.7), groundMat = mat('지면', '#0c1424');
      pvMat.emissiveColor = BABYLON.Color3.FromHexString(hex6('#0d2b5e'));
      /* 창틀 무늬 — 외부 이미지 없이 DynamicTexture 로 그린다 */
      const glassTex = new BABYLON.DynamicTexture('창틀무늬', { width: 128, height: 128 }, scene, false);
      const gc = glassTex.getContext();
      gc.fillStyle = '#ffffff'; gc.fillRect(0, 0, 128, 128); gc.fillStyle = '#31405c';
      for (let i = 0; i < 128; i += 32) gc.fillRect(i, 0, 6, 128);
      gc.fillRect(0, 0, 128, 7); gc.fillRect(0, 121, 128, 7);
      /* DynamicTexture 는 기본이 CLAMP 라 uScale 이 먹지 않는다 → 반복(WRAP)으로 바꾼다 */
      glassTex.wrapU = BABYLON.Texture.WRAP_ADDRESSMODE;
      glassTex.wrapV = BABYLON.Texture.WRAP_ADDRESSMODE;
      glassTex.update(); glassMat.diffuseTexture = glassTex;

      const parts = { slabs: [], bands: [], panels: [], arrows: [], roof: null, ground: null };
      let arrowTravel = 6, arrowBase = 1, arrowSpeed = 0.3, firstBuild = true;
      /* 해제 여부 — raf 로 미뤄둔 갱신이 이미 정리된 씬/차트를 건드리지 못하게 막는 문지기 */
      let alive = true;
      /* 화살표가 향하는 4개 벽면: 바깥 방향(dx,dz)과 원뿔 회전 */
      const FACES = [{ dx: 0, dz: 1, rx: Math.PI / 2, rz: 0 }, { dx: 0, dz: -1, rx: -Math.PI / 2, rz: 0 },
                     { dx: 1, dz: 0, rx: 0, rz: -Math.PI / 2 }, { dx: -1, dz: 0, rx: 0, rz: Math.PI / 2 }];

      function clearParts() {
        ['slabs', 'bands', 'panels', 'arrows'].forEach(k => {
          parts[k].forEach(m => { if (m && !m.isDisposed()) m.dispose(); }); parts[k] = [];
        });
        ['roof', 'ground'].forEach(k => {
          if (parts[k]) { if (!parts[k].isDisposed()) parts[k].dispose(); parts[k] = null; }
        });
      }
      const box = (name, w, h, d) => BABYLON.MeshBuilder.CreateBox(name, { width: w, height: h, depth: d }, scene);

      /* 형상(연면적·층수·종횡비)이 바뀔 때만 다시 만든다 */
      function build3D(g) {
        if (!alive || !g) return;
        clearParts();
        const a = g.a, b = g.b, gs = Math.max(a, b) * 2.6 + 40;
        parts.ground = BABYLON.MeshBuilder.CreateGround('지면', { width: gs, height: gs }, scene);
        parts.ground.material = groundMat; parts.ground.position.y = -0.05;
        /* 층별 슬래브 + 4면 창 띠 (띠 높이는 WWR 로 scaling.y 만 조절) */
        for (let i = 0; i < P.floors; i++) {
          const y = (i + 0.5) * H_FL;
          const s = box('층' + (i + 1), a, H_FL * 0.9, b);
          s.position.y = y; s.material = wallMat; parts.slabs.push(s);
          [[0, b / 2 + 0.07, a, 0.14], [0, -b / 2 - 0.07, a, 0.14],
           [a / 2 + 0.07, 0, 0.14, b], [-a / 2 - 0.07, 0, 0.14, b]].forEach((f, k) => {
            const w = box('창' + (i + 1) + '-' + k, f[2], 1, f[3]);
            w.position.set(f[0], y, f[1]); w.material = glassMat; parts.bands.push(w);
          });
        }
        glassTex.uScale = Math.max(3, Math.round(Math.max(a, b) / 3.2));
        parts.roof = box('지붕', a * 1.02, 0.5, b * 1.02);
        parts.roof.position.y = g.height + 0.25; parts.roof.material = roofMat;
        /* 옥상 태양광 — 100% 기준으로 미리 만들고 비율만큼 isVisible 로 표시 */
        const pw = 2.0, pd = 1.0, gap = 1.35;
        const cols = Math.max(1, Math.floor(a * 0.9 / (pw * gap)));
        const rows = Math.max(1, Math.floor(b * 0.9 / (pd * gap)));
        for (let i = 0, n = Math.min(cols * rows, 220); i < n; i++) {
          const pn = box('패널' + i, pw, 0.12, pd);
          pn.position.set(-a * 0.45 + (i % cols + 0.5) * pw * gap, g.height + 0.75,
                          -b * 0.45 + (Math.floor(i / cols) + 0.5) * pd * gap);
          pn.rotation.x = -0.3; pn.material = pvMat; pn.isVisible = false;
          parts.panels.push(pn);
        }
        /* 열손실 화살표 — 벽 밖으로 빠져나가는 열. 개수·속도·색이 U값에 반응 */
        arrowBase = U.clamp(Math.min(a, b) / 22, 0.45, 2.6);
        arrowTravel = 5 * arrowBase + 2;
        const rnd = U.rng(20260730);
        for (let i = 0; i < 36; i++) {
          const f = FACES[i % 4], t = 0.15 + rnd() * 0.7;
          const x = f.dx ? f.dx * a / 2 : -a / 2 + a * t;
          const z = f.dz ? f.dz * b / 2 : -b / 2 + b * t;
          const y = 0.6 + rnd() * Math.max(1, g.height - 1.2);
          const ar = BABYLON.MeshBuilder.CreateCylinder('열손실' + i,
            { diameterTop: 0, diameterBottom: 1.1, height: 2.2, tessellation: 8 }, scene);
          ar.material = arrowMat; ar.rotation.x = f.rx; ar.rotation.z = f.rz;
          ar.metadata = { x: x, y: y, z: z, dx: f.dx, dz: f.dz, t: rnd() };
          ar.position.set(x, y, z); ar.scaling.setAll(arrowBase);
          parts.arrows.push(ar);
        }
        cam.setTarget(new BABYLON.Vector3(0, g.height * 0.45, 0));
        if (firstBuild) { cam.radius = Math.max(a, b, g.height) * 1.9 + 24; firstBuild = false; }
      }

      /* 화살표 애니메이션 — Babylon 자체 렌더루프 안에서 처리 */
      const animObs = scene.onBeforeRenderObservable.add(() => {
        if (!alive) return;
        const dt = Math.min(engine.getDeltaTime() / 1000, 0.06);
        for (let i = 0; i < parts.arrows.length; i++) {
          const ar = parts.arrows[i];
          if (!ar || ar.isDisposed() || !ar.isVisible) continue;
          const m = ar.metadata; if (!m) continue;
          m.t += dt * arrowSpeed; if (m.t > 1) m.t -= 1;
          const d = m.t * arrowTravel;
          ar.position.set(m.x + m.dx * d, m.y, m.z + m.dz * d);
          ar.scaling.setAll(arrowBase * (1 - m.t * 0.75));
        }
      });
      engine.runRenderLoop(() => scene.render());
      const onResize = () => engine.resize();
      window.addEventListener('resize', onResize);
      const ro = window.ResizeObserver ? new ResizeObserver(onResize) : null;
      if (ro) ro.observe(ctx.stage);
      ctx.onDispose(() => {
        alive = false;
        window.removeEventListener('resize', onResize);
        if (ro) ro.disconnect();
        scene.onBeforeRenderObservable.remove(animObs);
        engine.stopRenderLoop(); clearParts(); glassTex.dispose();
        scene.dispose(); engine.dispose();
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      });
      ctx.registerSnapshot(() => { scene.render(); return canvas.toDataURL('image/png'); });
      ctx.registerReset(() => {
        const g = geometry(P);
        cam.alpha = -Math.PI / 2.6; cam.beta = Math.PI / 3.2;
        cam.radius = Math.max(g.a, g.b, g.height) * 1.9 + 24;
        cam.setTarget(new BABYLON.Vector3(0, g.height * 0.45, 0));
        ctx.notify('카메라를 원위치로 되돌렸습니다');
      });

      /* ─── 4. KPI · 보조 차트 ─── */
      const kEui = ctx.ui.kpi(ctx.kpis, { label: '단위면적 1차에너지', unit: 'kWh/m²·년', tone: 'accent', bar: 0 });
      const kGrade = ctx.ui.kpi(ctx.kpis, { label: '에너지효율등급' });
      const kCost = ctx.ui.kpi(ctx.kpis, { label: '연간 에너지비용', unit: '원' });
      const kCo2 = ctx.ui.kpi(ctx.kpis, { label: '연간 온실가스', unit: 'tCO₂' });
      const kCut = ctx.ui.kpi(ctx.kpis, { label: '1차에너지 절감률', unit: '%', bar: 0 });
      const kPay = ctx.ui.kpi(ctx.kpis, { label: '투자 회수기간', unit: '년' });

      const auxRow = ctx.auxRow();
      const hostBar = ctx.auxBox({ host: auxRow, height: 240,
        title: '개선 전 / 개선 후 용도별 에너지 소요',
        note: '단위면적 1차에너지(kWh/m²·년)를 용도별로 쌓아 비교합니다.' });
      const hostCash = ctx.auxBox({ host: auxRow, height: 240,
        title: '그린리모델링 투자 회수 누적 현금흐름',
        note: '0원 선을 지나는 해가 회수 시점입니다. 실선=단순 합계, 점선=현재가치 할인(4.5%).' });

      const barChart = await ctx.chart(hostBar, {
        type: 'bar',
        data: { labels: ['개선 전(노후)', '개선 후(현재 설정)'], datasets:
          [['난방', '#f87171'], ['냉방', '#38bdf8'], ['급탕', '#fbbf24'], ['조명·기기', '#a3e635']]
            .map(d => ({ label: d[0], data: [0, 0], backgroundColor: d[1] })) },
        options: { responsive: true, maintainAspectRatio: false,
          scales: { x: { stacked: true },
                    y: { stacked: true, title: { display: true, text: 'kWh/m²·년' } } },
          plugins: { legend: { position: 'bottom' } } }
      });
      const cashChart = await ctx.chart(hostCash, {
        type: 'line',
        data: { labels: U.range(YEARS + 1), datasets: [
          { label: '누적 절감액(단순)', data: [], borderColor: '#3ddc97', borderWidth: 2,
            backgroundColor: 'rgba(61,220,151,.12)', fill: true, tension: 0.15, pointRadius: 0 },
          { label: '누적 현재가치(NPV)', data: [], borderColor: '#22d3ee', borderDash: [5, 4],
            borderWidth: 2, fill: false, tension: 0.15, pointRadius: 0 },
          { label: '0원 기준선', data: [], borderColor: '#94a3b8', borderDash: [2, 3],
            borderWidth: 1, fill: false, pointRadius: 0 }] },
        options: { responsive: true, maintainAspectRatio: false,
          scales: { x: { title: { display: true, text: '경과 연수(년)' } },
                    y: { ticks: { callback: v => U.fmtKR(v) },
                         title: { display: true, text: '누적 현금흐름(원)' } } },
          plugins: { legend: { position: 'bottom' },
            tooltip: { callbacks: { label: c => c.dataset.label + ' ' + U.won(c.parsed.y) } } } }
      });

      /* ─── 5. 갱신 — KPI·3D·차트를 동시에 반영 ─── */
      let last = null;
      function render(r) {
        if (!alive || !r || !r.after || !r.before) return;
        last = r;
        const s = (P.showBefore ? r.before : r.after) || r.after;
        const cfg = s.cfg || P;                    /* 성능조합 폴백 — 색 계산이 undefined 를 만지지 않게 */
        /* 5-1. KPI */
        const tone = s.eui < 120 ? 'ok' : (s.eui < 190 ? 'mid' : 'bad');
        kEui.set(U.fmt(s.eui, 0), { unit: 'kWh/m²·년', tone: tone,
          sub: (P.showBefore ? '개선 전 상태' : '개선 후') + ' · 총 ' + U.fmtKR(s.primary) + ' kWh/년',
          bar: U.clamp(1 - s.eui / 400, 0, 1) });
        kGrade.set(s.grade, { tone: tone, sub: '예시 기준(1+++ <60 … 3등급 <240)' });
        kCost.set(U.fmtKR(s.cost), { unit: '원', tone: 'accent',
          sub: '전기 ' + U.fmtKR(s.elecNet) + ' kWh · 가스 ' + U.fmtKR(s.gasM3) + ' m³' });
        kCo2.set(U.fmt(s.co2, 1), { unit: 'tCO₂',
          sub: '단위면적 ' + U.fmt(s.co2 * 1000 / P.area, 1) + ' kgCO₂/m²' });
        kCut.set(U.fmt(r.cut, 1), { unit: '%', tone: r.cut > 40 ? 'ok' : (r.cut > 15 ? 'mid' : 'bad'),
          sub: '비용 절감 ' + U.won(r.saving) + '/년', bar: U.clamp(r.cut / 100, 0, 1) });
        kPay.set(isFinite(r.payback) ? U.fmt(r.payback, 1) : '회수 불가',
          { unit: isFinite(r.payback) ? '년' : '',
            tone: r.payback < 10 ? 'ok' : (r.payback < 20 ? 'mid' : 'bad'),
            sub: '투자비 ' + U.won(r.invest) + ' · NPV ' + U.won(r.npv) });
        /* 5-2. 3D — 벽·창 색(U값), 창 띠 높이(WWR), 열손실 화살표, 태양광 패널 */
        wallMat.diffuseColor = heatCol(U.invLerp(0.10, 1.30, cfg.uWall));
        wallMat.emissiveColor = wallMat.diffuseColor.scale(0.22);
        glassMat.diffuseColor = heatCol(U.invLerp(0.80, 3.40, cfg.uWin));
        glassMat.emissiveColor = glassMat.diffuseColor.scale(0.3);
        const bh = Math.max(0.15, H_FL * (P.wwr / 100));   /* 창 띠 높이 = 층고×WWR */
        parts.bands.forEach(w => { w.scaling.y = bh; });
        const ti = U.clamp(U.invLerp(0.35, 3.2, s.hSpec), 0, 1);   /* 단위면적 열손실계수 */
        arrowMat.diffuseColor = heatCol(ti + 0.25);
        arrowMat.emissiveColor = arrowMat.diffuseColor.scale(0.8);
        arrowSpeed = U.lerp(0.18, 0.75, ti);
        const nVis = Math.round(U.lerp(2, parts.arrows.length, ti));
        parts.arrows.forEach((ar, i) => { ar.isVisible = i < nVis; });
        const nPv = P.showBefore ? 0 : Math.round(parts.panels.length * (P.pv / 100));
        parts.panels.forEach((pn, i) => { pn.isVisible = i < nPv; });
        /* 5-3. 차트 — 용도별 단위면적 1차에너지 / 누적 현금흐름 */
        const pm = c => [c.pe.heat / P.area, c.pe.cool / P.area, c.pe.dhw / P.area, c.pe.light / P.area];
        const bm = pm(r.before), am = pm(r.after);
        /* destroy() 된 Chart 인스턴스는 ctx 가 null 이므로 그때는 건드리지 않는다 */
        if (barChart && barChart.ctx) {
          barChart.data.datasets.forEach((ds, i) => { ds.data = [bm[i], am[i]]; });
          barChart.update('none');
        }
        if (cashChart && cashChart.ctx) {
          cashChart.data.datasets[0].data = r.cashSimple;
          cashChart.data.datasets[1].data = r.cashNpv;
          cashChart.data.datasets[2].data = r.cashSimple.map(() => 0);
          cashChart.update('none');
        }
        /* 5-4. 상태줄 */
        ctx.setStatus('단위면적 1차에너지 ' + U.fmt(s.eui, 0) + ' kWh/m²·년 · ' + s.grade +
          ' · 열손실계수 ' + U.fmt(s.hSpec, 2) + ' W/m²K · 태양광 ' + U.fmt(s.pvKw, 0) + ' kW' +
          (P.showBefore ? ' · [개선 전 상태]' : ''));
      }
      const refresh = U.raf(() => { if (alive) render(compute(P)); });
      const rebuild = U.raf(() => { if (!alive) return; build3D(geometry(P)); render(compute(P)); });

      /* ─── 6. 조작 패널 ─── */
      const g1 = ctx.ui.group(ctx.controls, '🏢 건물 개요');
      ctx.ui.select(g1, { label: '건물 용도', value: P.type,
        options: B.types.map(t => ({ v: t.id, t: t.name + ' (참고 EUI ' + t.eui + ')' })),
        help: '용도에 따라 조명·기기 전력과 급탕 사용량, 내부발열이 달라집니다.',
        onChange: v => { P.type = v; refresh(); } });
      ctx.ui.select(g1, { label: '지역(도시)', value: P.city,
        options: cityNames.map(n => ({ v: n,
          t: n + ' · HDD ' + ddOf(n).hdd + ' / CDD ' + ddOf(n).cdd })),
        help: 'HDD(난방도일)·CDD(냉방도일)가 클수록 냉난방 에너지가 많이 듭니다.',
        onChange: v => { P.city = v; refresh(); } });
      ctx.ui.slider(g1, { label: '연면적', min: 200, max: 50000, step: 100, value: P.area, unit: 'm²',
        help: '건물 전체 바닥면적의 합입니다.', onChange: v => { P.area = v; rebuild(); } });
      ctx.ui.slider(g1, { label: '지상 층수', min: 1, max: 30, step: 1, value: P.floors, unit: '층',
        help: '층고 3.3 m 가정. 같은 연면적이면 층수가 많을수록 외벽이 늘고 지붕·바닥은 줄어듭니다.',
        onChange: v => { P.floors = v; rebuild(); } });
      ctx.ui.slider(g1, { label: '평면 종횡비(가로÷세로)', min: 0.5, max: 2.5, step: 0.1, value: P.aspect,
        fmt: v => U.fmt(v, 1),
        help: '1에 가까울수록 정사각형이라 외피면적이 작아 열손실에 유리합니다.',
        onChange: v => { P.aspect = v; rebuild(); } });
      ctx.ui.slider(g1, { label: '창면적비 WWR', min: 10, max: 80, step: 1, value: P.wwr, unit: '%',
        help: '외벽 중 창이 차지하는 비율. 크면 겨울 일사취득은 늘지만 열손실도 커집니다.',
        onChange: v => { P.wwr = v; refresh(); } });

      const g2 = ctx.ui.group(ctx.controls, '🧱 외피 성능(열관류율 U)');
      const uSl = {}; let tHrv;
      const PRESET = {   /* w:외벽 i:창 r:지붕 f:바닥 U값, a:침기율, h:열회수환기 */
        old: { w: B.uOld.wall, i: B.uOld.window, r: B.uOld.roof, f: B.uOld.floor, a: B.infiltration.old, h: false },
        current: { w: B.uTarget.wall, i: B.uTarget.window, r: B.uTarget.roof, f: B.uTarget.floor, a: B.infiltration.normal, h: false },
        passive: { w: 0.10, i: 0.80, r: 0.08, f: 0.12, a: B.infiltration.passive, h: true }
      };
      function applyPreset(k) {
        const s = PRESET[k] || PRESET.current;
        /* 프리셋 위젯이 U값 슬라이더보다 먼저 만들어지므로 준비 여부를 확인한다 */
        if (uSl.uWall) {
          uSl.uWall.set(s.w, true); uSl.uWin.set(s.i, true);
          uSl.uRoof.set(s.r, true); uSl.ach.set(s.a, true);
        }
        if (tHrv) tHrv.set(s.h, true);
        P.uWall = s.w; P.uWin = s.i; P.uRoof = s.r; P.uFloor = s.f; P.ach = s.a; P.hrv = s.h;
        refresh();
      }
      ctx.ui.segment(g2, { label: '성능 프리셋', value: 'current',
        options: [{ v: 'old', t: '노후(1990년대)' }, { v: 'current', t: '현행 기준' }, { v: 'passive', t: '패시브' }],
        help: '아래 U값·침기율·열회수환기를 한 번에 바꿉니다(바닥 U값도 함께 바뀝니다).',
        onChange: applyPreset });
      /* U값·침기율 슬라이더는 표로 만들어 중복을 줄인다 */
      [['uWall', '외벽 U값', 0.10, 1.50, 0.01, 'W/m²·K', '작을수록 단열이 좋습니다. 중부1지역 기준은 0.17 이하.'],
       ['uWin', '창 U값', 0.8, 3.5, 0.05, 'W/m²·K', '알루미늄 단창 3.4 / 일반 복층 2.4 / 로이 삼중창 0.9 수준입니다.'],
       ['uRoof', '지붕 U값', 0.08, 1.20, 0.01, 'W/m²·K', '지붕은 하늘로 열을 많이 잃어 기준이 가장 엄격합니다(0.15 이하).'],
       ['ach', '침기율 ACH', 0.2, 2.0, 0.05, '회/시간', '틈새로 새는 공기량. 1시간에 실내 공기가 몇 번 바뀌는지를 뜻합니다.']
      ].forEach(k => {
        uSl[k[0]] = ctx.ui.slider(g2, { label: k[1], min: k[2], max: k[3], step: k[4], value: P[k[0]],
          unit: k[5], fmt: v => U.fmt(v, 2), help: k[6],
          onChange: v => { P[k[0]] = v; refresh(); } });
      });
      tHrv = ctx.ui.toggle(g2, { label: '열회수환기(HRV) 설치', value: P.hrv,
        help: '배기의 열을 회수해 환기 열손실을 ' + Math.round(B.hrvEff * 100) + '% 줄입니다.',
        onChange: v => { P.hrv = v; refresh(); } });

      const g3 = ctx.ui.group(ctx.controls, '🔥 설비 · 신재생 · 비교');
      ctx.ui.segment(g3, { label: '난방·급탕 열원', value: P.heat,
        options: [{ v: 'boiler', t: '가스보일러' }, { v: 'hp', t: '전기 히트펌프' }, { v: 'dh', t: '지역난방' }],
        help: '보일러 효율 ' + B.cop.boiler + ' / 히트펌프 COP ' + B.cop.heatPump + ' / 지역난방 1차계수 ' + PF.dh + '.',
        onChange: v => { P.heat = v; refresh(); } });
      ctx.ui.slider(g3, { label: '옥상 태양광 설치비율', min: 0, max: 100, step: 1, value: P.pv, unit: '% 지붕면적',
        help: '지붕면적 ' + A_PER_KW + ' m² 당 1 kW, 연 ' + PV_YIELD + ' kWh/kW 발전 가정.',
        onChange: v => { P.pv = v; refresh(); } });
      ctx.ui.toggle(g3, { label: '개선 전(노후) 상태로 보기', value: false,
        help: '켜면 3D와 KPI가 노후 상태 기준으로 바뀝니다. 차트는 항상 전·후를 함께 보여줍니다.',
        onChange: v => { P.showBefore = v; refresh(); } });
      ctx.ui.buttonRow(g3, [
        { label: '현행 기준으로',
          onClick: () => { applyPreset('current'); ctx.notify('외피 성능을 현행 기준으로 되돌렸습니다'); } },
        { label: '패시브로 최적화', variant: 'accent',
          onClick: () => { applyPreset('passive'); ctx.notify('패시브 수준으로 설정했습니다'); } }
      ]);
      ctx.ui.note(ctx.controls,
        '💡 <b>보는 법</b> — 벽·창 색이 <span style="color:#2563eb">파랑</span>이면 단열이 좋고, ' +
        '<span style="color:#f87171">빨강</span>이면 열손실이 큽니다. 벽에서 빠져나가는 화살표의 개수·속도는 ' +
        '단위면적 열손실계수(W/m²·K)에 비례합니다.');

      /* ─── 7. 계산식 · 가정 · 출처 ─── */
      ctx.ui.formula(ctx.info, {
        title: '① 외피 형상과 열손실계수 (UA, H_v)',
        desc: '연면적·층수·종횡비로 직육면체 건물을 만들고 부위별 면적에 열관류율을 곱해 더합니다. 환기 손실은 따로 계산합니다.',
        eq: ['A_f = 연면적 ÷ 층수,   a·b = A_f,   a ÷ b = 종횡비',
             'A_wall = 2(a+b) × 3.3 m × 층수,   A_win = A_wall × WWR',
             'UA = U_wall·A_wall,불투명 + U_win·A_win + U_roof·A_roof + 0.5·U_floor·A_floor',
             'H_v = 0.34 × ACH × V × (1 − η_HRV),   V = A_f × 3.3 m × 층수'],
        list: ['U : 열관류율 W/m²·K — 작을수록 단열이 좋음 · 0.5 : 바닥은 지반과 접해 온도차가 작아 절반 보정',
               '0.34 Wh/m³·K : 공기의 용적비열(밀도 1.2 kg/m³ × 비열 1.0 kJ/kg·K)',
               'η_HRV : 열회수환기 효율 ' + B.hrvEff + ' (미설치 시 0)']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 난방 부하 — 도일법(Degree-Day Method)',
        desc: '실내 18℃보다 부족한 온도를 1년간 합친 값(HDD)에 열손실계수를 곱합니다. 사람·기기·일사로 저절로 얻는 열(무상열)은 뺍니다.',
        eq: ['Q_h = (UA + H_v) × HDD × 24 ÷ 1000   [kWh/년]',
             'Q_int = g_int × 연면적 × 2,900 h ÷ 1000',
             'Q_sol = A_win × 0.55 × 0.3(남향) × 350 kWh/m² × 0.6',
             'Q_h,net = max(0, Q_h − 0.9 × (Q_int + Q_sol))'],
        list: ['HDD : 난방도일(18℃ 기준), CDD : 냉방도일(24℃ 기준) — 도시별 데이터 사용',
               'g_int : 내부발열 ' + B.intGain + ' W/m² 에 용도별 조명·기기 밀도를 곱해 보정',
               '0.9 : 무상열 이용률 η_util · ×24 : 도일(℃·일)을 ℃·시간으로 바꾸는 환산']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 냉방 · 최종에너지 · 1차에너지 · 등급 · 경제성',
        desc: '기기 효율로 나누면 실제로 사서 쓰는 최종에너지, 여기에 연료를 캐서 건물까지 오는 손실까지 더하면 1차에너지입니다. 전기는 발전·송전 손실 때문에 계수가 가장 큽니다.',
        eq: ['Q_c,전기 = [ (UA+H_v)·CDD·24/1000 + Q_int,여름 + A_win·0.55·420·0.5 ] ÷ ' + B.cop.ac,
             '가스보일러: 가스 = Q_h,net ÷ ' + B.cop.boiler + ' ,  가스 m³ = 가스 kWh ÷ ' + KWH_M3,
             '히트펌프: 전기 = Q_h,net ÷ ' + B.cop.heatPump + ' ,  지역난방: 열 = Q_h,net ÷ ' + DH_DIST,
             '태양광 kW = 지붕면적 × 설치비율 ÷ ' + A_PER_KW + ' ,  발전량 = kW × ' + PV_YIELD + ' kWh',
             '1차에너지 = 전기×' + PF.elec + ' + 가스×' + PF.gas + ' + 지역난방×' + PF.dh + '  →  ÷ 연면적 = kWh/m²·년',
             'CO₂ = 전기×' + D.factors.elec.v + ' + 가스m³×' + D.factors.cityGas.v + ' + 지역난방kWh×3.6×' + D.factors.heatDist.v,
             '단순회수기간 = 투자비 ÷ 연간 절감액,   NPV = Σ(t=1..20) 절감액 ÷ 1.045^t − 투자비'],
        list: ['COP : 투입 에너지 1 대비 얻는 열(냉기)의 비 — 히트펌프가 보일러보다 효율이 높은 이유',
               '태양광 발전은 건물 전기 사용량 범위에서만 상계(잉여 판매는 제외)',
               '등급(<b>예시 기준</b>): 1+++ &lt;60 · 1++ &lt;90 · 1+ &lt;120 · 1등급 &lt;150 · 2등급 &lt;190 · 3등급 &lt;240 kWh/m²·년 — 실제 「건축물 에너지효율등급 인증」은 용도별 기준이 다르고 전용 프로그램(ECO2)으로 산정합니다',
               '투자비는 노후 대비 10% 이상 개선된 공사 항목에만 단가를 적용 · NPV > 0 이면 20년 기준 경제성 있음']
      });
      ctx.ui.note(ctx.info,
        '⚠️ 도일법은 <b>월별 기온분포·시간대별 일사·부분부하·존별 제어·열교(선형 열관류율)·환기 요구량</b>을 단순화한 ' +
        '<b>연간 개략 계산</b>입니다. 실제 설계·인증에는 동적 시뮬레이션(EnergyPlus·ECO2 등)을 써야 하며, 여기 결과는 ' +
        '<b>교육용 근사값</b>입니다. 공사 단가·에너지 가격은 시장 상황에 따라 크게 달라집니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>열관류율 기준·노후값·침기율·COP·내부발열·공사단가</b>: data.js <code>building</code> — 「건축물의 에너지절약설계기준」 중부1지역 기준 및 문헌 대표값',
        '<b>난방·냉방도일(HDD/CDD)</b>: data.js <code>cities.degreeDays</code> — 기상청 평년값 기반 근사(±10%), HDD 18℃ / CDD 24℃ 기준',
        '<b>배출계수</b>: data.js <code>factors</code> — 전력 ' + D.factors.elec.v + ' kgCO₂/kWh, 도시가스 ' + D.factors.cityGas.v + ' kgCO₂/m³, 지역난방 ' + D.factors.heatDist.v + ' kgCO₂/MJ',
        '<b>에너지 가격</b>: data.js <code>econ.fuelPrice</code> — 전기 ' + P_ELEC + '원/kWh, 도시가스 ' + P_GAS + '원/m³ · 할인율 ' + (R_DISC * 100).toFixed(1) + '%',
        '<b>1차에너지 환산계수</b> 전기 2.75 · 가스 1.1 · 지역난방 0.728: 국내 인증제도에서 널리 인용되는 값',
        '<b>가정값</b>: 층고 3.3 m · SHGC 0.55 · 남향 창 비율 30% · 겨울 350 / 여름 420 kWh/m² 일사 · 난방기간 2,900 h · 냉방기간 1,200 h · 도시가스 ' + KWH_M3 + ' kWh/m³ · 지역난방 요금 ' + DH_PRICE + '원/kWh',
        '<b>용도별 조명·기기 / 급탕 원단위</b>: 문헌 범위 중앙값을 쓴 가정값(아파트 18 / 업무 42 · 급탕 아파트 26 / 업무 6 kWh/m²·년 등)'
      ]);

      /* ─── 8. CSV 내보내기 ─── */
      ctx.registerExport(() => {
        const r = last || compute(P), dd = ddOf(P.city);
        const rows = [['건물 에너지·그린리모델링 시뮬레이터 결과'], [],
          ['[입력]', '용도', (B.types.find(t => t.id === P.type) || {}).name || P.type,
           '도시', P.city, 'HDD', dd.hdd, 'CDD', dd.cdd],
          ['', '연면적(m²)', P.area, '층수', P.floors, '종횡비', P.aspect, 'WWR(%)', P.wwr],
          ['', '외벽U', P.uWall, '창U', P.uWin, '지붕U', P.uRoof, '바닥U', P.uFloor],
          ['', '침기율ACH', P.ach, '열회수환기', P.hrv ? '설치' : '없음', '열원', P.heat, '태양광(%)', P.pv],
          [], ['[외피면적 m²]', '외벽(불투명)', U.round(r.g.wallOpaque, 1), '창', U.round(r.g.win, 1),
               '지붕', U.round(r.g.roof, 1), '체적(m³)', U.round(r.g.volume, 1)],
          [], ['[결과]', '항목', '개선 전(노후)', '개선 후']];
        [['열손실계수 UA(W/K)', 'UA'], ['환기손실 H_v(W/K)', 'Hv'], ['단위면적 열손실(W/m²K)', 'hSpec'],
         ['난방 순부하(kWh/년)', 'qH'], ['냉방 전력(kWh/년)', 'eCool'], ['급탕 열(kWh/년)', 'qDhw'],
         ['조명·기기 전력(kWh/년)', 'eLight'], ['전기 사용(kWh/년)', 'elecNet'], ['도시가스(m³/년)', 'gasM3'],
         ['지역난방(kWh/년)', 'dhKwh'], ['태양광(kW)', 'pvKw'], ['1차에너지(kWh/년)', 'primary'],
         ['단위면적 1차에너지(kWh/m²yr)', 'eui'], ['연간 에너지비용(원)', 'cost'], ['연간 배출량(tCO₂)', 'co2']
        ].forEach(k => rows.push(['', k[0], U.round(r.before[k[1]], 2), U.round(r.after[k[1]], 2)]));
        rows.push(['', '에너지효율등급', r.before.grade, r.after.grade], [], ['[투자]', '항목', '금액(원)']);
        r.invItems.forEach(it => rows.push(['', it[0], Math.round(it[1])]));
        rows.push(['', '투자비 합계', Math.round(r.invest)], ['', '연간 절감액', Math.round(r.saving)],
                  ['', '1차에너지 절감률(%)', U.round(r.cut, 2)], ['', 'NPV 20년(원)', Math.round(r.npv)],
                  ['', '단순회수기간(년)', isFinite(r.payback) ? U.round(r.payback, 2) : '회수 불가'],
                  [], ['[누적 현금흐름]', '경과연수', '단순(원)', '현재가치(원)']);
        r.cashSimple.forEach((v, i) => rows.push(['', i, Math.round(v), Math.round(r.cashNpv[i])]));
        return rows;
      });

      /* ─── 9. 최초 1회 — 3D 생성 + 계산 + 표시 ─── */
      build3D(geometry(P));
      render(compute(P));
    }
  });
})(window.ClimateSim);
