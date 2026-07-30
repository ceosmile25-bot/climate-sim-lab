/* =====================================================================
   태양광 발전량 시뮬레이터 — 태양의 실제 궤적으로 발전량·사업성을 계산
   사용 라이브러리: Three.js r160(실제 그림자), Chart.js 4(보조 차트)
   핵심 계산식 (자세한 내용은 화면 오른쪽 「🧮 계산식」 탭)
     ① sinα = sinφ·sinδ + cosφ·cosδ·cosω                       (태양 고도)
     ② cosθ = sinα·cosβ + cosα·sinβ·cos(γs − γp)               (경사면 입사각)
     ③ G_tilt = Gb·cosθ/sinα + Gd·(1+cosβ)/2 + Gh·ρ·(1−cosβ)/2 (등방 확산 모델)
     ④ P = P_dc × (G_tilt/1000) × PR × [1 + γ(T_cell − 25)/100] (발전 출력)
===================================================================== */
(function (CS) {
  'use strict';

  /* ── 각도 변환·클램프 도우미 ─────────────────────────────────── */
  const D2R = Math.PI / 180, R2D = 180 / Math.PI;
  const rad = function (d) { return d * D2R; };
  const cl  = function (v, a, b) { return v < a ? a : (v > b ? b : v); };

  /* ── 상수 (계산의 전제) ─────────────────────────────────────── */
  const MDAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  /* 각 월 15일의 연중 일수 n — 일적위 δ 계산의 대표일 */
  const MN    = [15, 46, 74, 105, 135, 166, 196, 227, 258, 288, 319, 349];
  const MLAB  = ['1월','2월','3월','4월','5월','6월','7월','8월','9월','10월','11월','12월'];
  /* 서울 월평균 기온(℃). 다른 지역은 위도차 × 0.8℃/° 로 보정 */
  const TAMB0 = [-1, 2, 7, 13, 18, 22, 25, 26, 21, 15, 8, 1];
  /* 월별 "상대" 청천지수 — 장마(7월)에 일사가 줄어드는 형태만 담당.
     연평균이 지역 GHI 와 같아지도록 뒤에서 다시 정규화한다.              */
  const CLEAR = [1.06, 1.06, 1.00, 1.02, 1.01, 0.90, 0.78, 0.88, 0.96, 1.06, 1.02, 1.05];
  const GSC_DAY = 10.442;      /* (24/π)×1367 W/m² → kWh/m²·일 환산 상수 */
  const RHO     = 0.20;        /* 지면 반사율(알베도) */
  const T_FROM  = 5.5, T_STEP = 14;  /* 발전량 적분: 05:30~18:30, 1시간 × 14스텝 */
  const MIN_ALT = rad(3);      /* 태양고도 3° 미만은 발전 없음으로 처리 */
  const MAXP    = 144;         /* 3D 모듈(패널군) 인스턴스 최대 개수 */
  const PX = 3.6, PZ = 4.6;    /* 3D 배치 간격 */
  const OPEX_RATE = 0.015;     /* 연 운영유지비 = 투자비의 1.5% */

  /* =================================================================
     순수 계산 함수 (DOM·3D 를 전혀 건드리지 않는다)
  ================================================================= */

  /* 태양 위치: 고도 α, 방위 γs (정남 0, 서쪽 +, 동쪽 −) */
  function sunPos(phi, decR, tSolar) {
    const w = rad(15 * (tSolar - 12));                        /* 시간각 ω */
    const sinA = cl(Math.sin(phi) * Math.sin(decR) + Math.cos(phi) * Math.cos(decR) * Math.cos(w), -1, 1);
    const alt  = Math.asin(sinA);
    const cosA = Math.cos(alt);
    const den  = cosA * Math.cos(phi);
    let cg = den > 1e-6 ? (sinA * Math.sin(phi) - Math.sin(decR)) / den : 1;
    cg = cl(cg, -1, 1);
    let gs = Math.acos(cg);
    if (w < 0) gs = -gs;                                      /* 오전은 동쪽(음수) */
    return { alt: alt, sinA: sinA, cosA: cosA, gs: gs, cosGs: cg, sinGs: Math.sin(gs) };
  }

  /* Erbs 일적산 확산비 상관식: 청천지수 kt → 확산 비율 Kd */
  function erbsKd(kt, wsDeg) {
    const k2 = kt * kt, k3 = k2 * kt;
    const kd = (wsDeg <= 81.4)
      ? 1.391 - 3.560 * kt + 4.189 * k2 - 2.137 * k3
      : 1.311 - 3.022 * kt + 3.427 * k2 - 1.821 * k3;
    return cl(kd, 0.12, 0.95);
  }

  /* 추적방식에 따른 실제 모듈 경사각 β·방위각 γp (라디안) */
  function orient(mode, sp, betaFix, gammaFix) {
    if (mode === 'dual') {                                    /* 양축: 태양을 항상 정면으로 */
      return { beta: cl(Math.PI / 2 - sp.alt, 0, rad(70)), gamma: sp.gs };
    }
    if (mode === 'single') {                                  /* 단축: 수평축 + 동→서 회전 */
      const zen = Math.min(Math.PI / 2 - sp.alt, rad(88));
      const b = cl(Math.atan(Math.tan(zen) * Math.abs(sp.sinGs)), 0, rad(60));
      return { beta: b, gamma: sp.gs >= 0 ? Math.PI / 2 : -Math.PI / 2 };
    }
    return { beta: betaFix, gamma: gammaFix };                 /* 고정형 */
  }

  /* 경사면 전일사 G_tilt(W/m²) 와 입사각 cosθ */
  function poa(sp, cb, sb, cg, sg, gh, kd) {
    let cosT = sp.sinA * cb + sp.cosA * sb * (sp.cosGs * cg + sp.sinGs * sg);
    if (cosT < 0) cosT = 0;                                   /* 뒷면 입사는 0 으로 클램프 */
    const gb = gh * (1 - kd), gd = gh * kd;
    const rb = sp.sinA > 0.05 ? Math.min(cosT / sp.sinA, 6) : 0;   /* 저고도 발산 방지 */
    const gt = gb * rb + gd * (1 + cb) / 2 + gh * RHO * (1 - cb) / 2;
    return { cosT: cosT, gt: gt > 0 ? gt : 0 };
  }

  /* 지역별 태양 궤적·일사량 표를 미리 계산 (경사각을 바꿔도 재사용) */
  function buildTable(site) {
    const phi = rad(site.lat), tab = [];
    for (let m = 0; m < 12; m++) {
      const n = MN[m];
      const decR = rad(23.45 * Math.sin(rad(360 * (284 + n) / 365)));      /* 일적위 δ */
      const wsDeg = Math.acos(cl(-Math.tan(phi) * Math.tan(decR), -1, 1)) * R2D;  /* 일몰 시간각 */
      const ws = rad(wsDeg);
      /* 대기권외 일적산 일사량 H0 (kWh/m²·일) — Duffie & Beckman 표준식 */
      const h0 = Math.max(0.3, GSC_DAY * (1 + 0.033 * Math.cos(rad(360 * n / 365))) *
        (Math.cos(phi) * Math.cos(decR) * Math.sin(ws) + ws * Math.sin(phi) * Math.sin(decR)));
      tab.push({ decR: decR, days: MDAYS[m], wsDeg: wsDeg, h0: h0, raw: h0 * CLEAR[m] });
    }
    /* 연평균이 지역 GHI(kWh/m²·일) 와 일치하도록 전체 스케일 보정 */
    let acc = 0, dsum = 0;
    tab.forEach(function (t) { acc += t.raw * t.days; dsum += t.days; });
    const k = acc > 0 ? site.ghi * dsum / acc : 1;

    tab.forEach(function (t, m) {
      t.hDay = t.raw * k;                                     /* 월 대표 수평면 일사량 */
      t.kt   = cl(t.hDay / t.h0, 0.05, 0.90);                 /* 청천지수 */
      t.kd   = erbsKd(t.kt, t.wsDeg);                         /* 확산비 */
      t.tamb = TAMB0[m] + (37.57 - site.lat) * 0.8;           /* 위도 보정 기온 */
      t.hours = [];
      let wsum = 0;
      for (let i = 0; i < T_STEP; i++) {
        const sp = sunPos(phi, t.decR, T_FROM + i);
        sp.t = T_FROM + i;
        t.hours.push(sp);
        if (sp.sinA > 0) wsum += sp.sinA;
      }
      t.wsum = wsum || 1;
      /* 일적산을 sinα 비율로 시간별 배분 (맑은 날 형태) → W/m² */
      t.hours.forEach(function (sp) { sp.gh = sp.sinA > 0 ? t.hDay * 1000 * sp.sinA / t.wsum : 0; });
    });
    return tab;
  }

  /* 연간 발전량. detail=true 면 월별 상세도 함께 돌려준다 */
  function annual(tab, mode, betaFix, gammaFix, kw, prv, tempOn, tcoef, noct, detail) {
    const cbF = Math.cos(betaFix), sbF = Math.sin(betaFix);
    const cgF = Math.cos(gammaFix), sgF = Math.sin(gammaFix);
    const months = detail ? [] : null;
    let eYear = 0;
    for (let m = 0; m < 12; m++) {
      const t = tab[m];
      let eDay = 0, gPk = 0, tcPk = -99, gDay = 0;
      for (let i = 0; i < t.hours.length; i++) {
        const sp = t.hours[i];
        if (sp.alt <= MIN_ALT) continue;
        let cb = cbF, sb = sbF, cg = cgF, sg = sgF;
        if (mode !== 'fixed') {
          const o = orient(mode, sp, betaFix, gammaFix);
          cb = Math.cos(o.beta); sb = Math.sin(o.beta);
          cg = Math.cos(o.gamma); sg = Math.sin(o.gamma);
        }
        const r  = poa(sp, cb, sb, cg, sg, sp.gh, t.kd);
        const tc = t.tamb + (noct - 20) / 800 * r.gt;          /* 셀 온도 */
        const f  = tempOn ? (1 + tcoef * (tc - 25) / 100) : 1;
        const p  = kw * (r.gt / 1000) * prv * f;
        if (p > 0) eDay += p;                                  /* 1시간 스텝 → kWh */
        if (detail) { if (r.gt > gPk) gPk = r.gt; if (tc > tcPk) tcPk = tc; gDay += r.gt / 1000; }
      }
      eYear += eDay * t.days;
      if (detail) months.push({ e: eDay * t.days, eDay: eDay, gPk: gPk, tcPk: tcPk,
                                gTilt: gDay, gh: t.hDay, tamb: t.tamb, kd: t.kd });
    }
    return { eYear: eYear, months: months };
  }

  /* 설치용량 → 3D 배치(행×열) */
  function layout(kw) {
    const want = cl(Math.round(6 + Math.sqrt(kw) * 2.6), 6, MAXP);
    const cols = cl(Math.round(Math.sqrt(want * 1.15)), 3, 14);
    const rows = cl(Math.ceil(want / cols), 1, Math.floor(MAXP / cols));
    return { rows: rows, cols: cols };
  }

  function hhmm(v) {
    const h = Math.floor(v), m = Math.round((v - h) * 60);
    return h + ':' + (m < 10 ? '0' + m : '' + m);
  }

  /* =================================================================
     모듈 등록
  ================================================================= */
  CS.register({
    id: 'solar-pv',
    title: '태양광 발전량 시뮬레이터',
    icon: '☀️',
    category: 'energy',
    tags: ['태양광', '발전량', '일사량', '경사각', '추적식', 'PV', 'solar', '재생에너지'],
    libs: ['Three.js r160', 'Chart.js 4'],
    needs: ['three', 'chart'],
    summary: '태양 궤적을 계산해 경사각·방위각별 발전량과 수익을 봅니다.',

    async mount(ctx) {
      const U = ctx.util, SD = ctx.data.solar, EF = ctx.data.factors.elec;
      if (!SD || !SD.sites || !SD.sites.length) { ctx.stageError('태양광 자원 데이터를 찾을 수 없습니다.'); return; }
      const NOCT = SD.noct, TCOEF = SD.tempCoef;

      /* ── 1) 파라미터 (슬라이더가 바꾸는 값) ───────────────────── */
      const P = {
        site: SD.sites[0].name,
        kw: 200,                     /* 설치용량 kW(DC) */
        tilt: SD.sites[0].tilt,      /* 경사각 ° */
        azim: 0,                     /* 방위각 ° (−정동 / +정서, 0=정남) */
        mode: 'fixed',
        hour: 12.5,                  /* 표시 시각(진태양시) */
        month: 5,                    /* 표시 월 */
        pr: SD.pr,                   /* 종합설계계수 */
        temp: true,                  /* 온도보정 사용 */
        auto: true                   /* 태양 자동 이동 */
      };
      const getSite = function () {
        return SD.sites.find(function (s) { return s.name === P.site; }) || SD.sites[0];
      };
      let table = buildTable(getSite());
      let lay = layout(P.kw);
      let last = null;                /* 마지막 계산 결과 (CSV 에서 사용) */

      /* ── 2) 3D 씬 만들기 ─────────────────────────────────────── */
      const S = await ctx.scene3d({
        camera: [26, 20, 30], shadow: true, fog: { near: 60, far: 220 }, bg: 0x070a14
      });
      S.controls.set(48, Math.PI * 0.27, Math.PI * 0.35);
      S.controls.saveHome();
      S.scene.add(ctx.three.ground(60, 24));

      /* 그림자 품질 — 모듈이 얇아서 해상도·bias 를 조정해 준다 */
      const DL = S.lights.dir;
      if (DL.shadow.map) { DL.shadow.map.dispose(); DL.shadow.map = null; }
      DL.shadow.mapSize.set(2048, 2048);
      Object.assign(DL.shadow.camera, { left: -32, right: 32, top: 32, bottom: -32, near: 1, far: 170 });
      DL.shadow.camera.updateProjectionMatrix();
      DL.shadow.bias = -0.0012;
      DL.shadow.normalBias = 0.03;
      DL.castShadow = true;

      /* 모듈 어레이 + 지지대 (InstancedMesh — 재계산 시 행렬만 갱신) */
      const panelGeo = new THREE.BoxGeometry(3.2, 0.08, 1.6);
      const panelMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.32, metalness: 0.25 });
      const panels = new THREE.InstancedMesh(panelGeo, panelMat, MAXP);
      panels.castShadow = true; panels.receiveShadow = true;
      panels.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      panels.count = 0;
      S.scene.add(panels);

      const postGeo = new THREE.BoxGeometry(0.16, 1, 0.16);
      const postMat = new THREE.MeshStandardMaterial({ color: 0x5b6a86, roughness: 0.8, metalness: 0.2 });
      const posts = new THREE.InstancedMesh(postGeo, postMat, MAXP);
      posts.castShadow = true; posts.receiveShadow = true;
      posts.count = 0;
      S.scene.add(posts);

      /* 태양 (구 + 옅은 후광) — 태양광 조명과 같은 방향에 놓는다 */
      const sunGrp = new THREE.Group();
      const sunBall = new THREE.Mesh(new THREE.SphereGeometry(1.7, 24, 16),
        new THREE.MeshBasicMaterial({ color: 0xffd873, fog: false }));
      const sunGlow = new THREE.Mesh(new THREE.SphereGeometry(3.6, 20, 14),
        new THREE.MeshBasicMaterial({ color: 0xffb347, transparent: true, opacity: 0.16, fog: false, depthWrite: false }));
      sunGrp.add(sunBall, sunGlow);
      S.scene.add(sunGrp);

      /* 태양 궤적 (해당 월의 일출~일몰 30점) */
      const ARC_N = 30;
      const arcPos = new Float32Array(ARC_N * 3);
      const arcGeo = new THREE.BufferGeometry();
      arcGeo.setAttribute('position', new THREE.BufferAttribute(arcPos, 3));
      const arc = new THREE.Line(arcGeo, new THREE.LineBasicMaterial({
        color: 0xffc861, transparent: true, opacity: 0.7, fog: false }));
      arc.frustumCulled = false;
      S.scene.add(arc);

      /* 현재 시각의 태양 방향선 */
      const rayPos = new Float32Array(6);
      const rayGeo = new THREE.BufferGeometry();
      rayGeo.setAttribute('position', new THREE.BufferAttribute(rayPos, 3));
      const ray = new THREE.Line(rayGeo, new THREE.LineBasicMaterial({
        color: 0xfff0b0, transparent: true, opacity: 0.32, fog: false }));
      ray.frustumCulled = false;
      S.scene.add(ray);

      /* 방위 라벨 (지면에 배치) */
      [['남', 0, -30], ['북', 0, 30], ['동', -30, 0], ['서', 30, 0]].forEach(function (d) {
        const sp = ctx.three.label(d[0], { scale: 3.4, color: '#9fb3d9' });
        sp.position.set(d[1], 1.4, d[2]);
        sp.material.fog = false;
        S.scene.add(sp);
      });

      /* 매 프레임 new 하지 않기 위한 임시 객체들 */
      const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q0 = new THREE.Quaternion();
      const _e = new THREE.Euler(0, 0, 0, 'YXZ'), _v = new THREE.Vector3();
      const _p = new THREE.Vector3(), _s1 = new THREE.Vector3(1, 1, 1), _s2 = new THREE.Vector3(1, 1, 1);
      const _c = new THREE.Color();
      const heat = U.scale(['#0e1a30', '#1b3a6b', '#3f7fbf', '#f0b429', '#fff2c0']);
      /* 첫 프레임부터 인스턴스 색이 살아 있도록 미리 한 번 채운다 */
      _c.set('#0e1a30');
      for (let i = 0; i < MAXP; i++) panels.setColorAt(i, _c);
      if (panels.instanceColor) panels.instanceColor.needsUpdate = true;

      /* ── 3) 3D 갱신 함수 ─────────────────────────────────────── */
      /* 태양 궤적 arc — 월·지역이 바뀔 때만 position attribute 갱신 */
      function updateArc() {
        const phi = rad(getSite().lat);
        const t = table[cl(Math.round(P.month), 1, 12) - 1];
        const ws = t.wsDeg / 15;                        /* 정오 기준 일출~일몰 폭(시간) */
        for (let i = 0; i < ARC_N; i++) {
          const sp = sunPos(phi, t.decR, 12 - ws + 2 * ws * i / (ARC_N - 1));
          const a = Math.max(sp.alt, 0);
          arcPos[i * 3]     = Math.cos(a) * sp.sinGs * 58;
          arcPos[i * 3 + 1] = Math.sin(a) * 58 + 0.3;
          arcPos[i * 3 + 2] = -Math.cos(a) * sp.cosGs * 58;
        }
        arcGeo.attributes.position.needsUpdate = true;
      }

      /* 태양 위치·조명·모듈 자세·상태줄 — 시각/월/조작이 바뀔 때마다 */
      function updateSun() {
        const phi = rad(getSite().lat);
        const t = table[cl(Math.round(P.month), 1, 12) - 1];
        const sp = sunPos(phi, t.decR, P.hour);
        const o  = orient(P.mode, sp, rad(P.tilt), rad(P.azim));
        const cb = Math.cos(o.beta), sb = Math.sin(o.beta);
        const ghNow = sp.sinA > 0 ? t.hDay * 1000 * sp.sinA / t.wsum : 0;
        const r  = poa(sp, cb, sb, Math.cos(o.gamma), Math.sin(o.gamma), ghNow, t.kd);
        const tc = t.tamb + (NOCT - 20) / 800 * r.gt;
        const f  = P.temp ? (1 + TCOEF * (tc - 25) / 100) : 1;
        const day = sp.alt > MIN_ALT;
        const pNow = day ? Math.max(0, P.kw * (r.gt / 1000) * P.pr * f) : 0;

        /* 태양 방향벡터 = (cosα·sinγs, sinα, −cosα·cosγs) × 60  (−Z 가 남쪽) */
        _v.set(sp.cosA * sp.sinGs, sp.sinA, -sp.cosA * sp.cosGs).multiplyScalar(60);
        DL.position.copy(_v);
        DL.intensity = day ? 0.35 + 2.3 * sp.sinA : 0;         /* 야간은 조명 0 */
        S.lights.ambient.intensity = day ? 0.30 + 0.25 * sp.sinA : 0.10;
        S.lights.hemi.intensity    = day ? 0.35 + 0.30 * sp.sinA : 0.12;
        sunGrp.position.copy(_v);
        const warm = cl(sp.alt * R2D / 45, 0, 1);
        sunBall.material.color.set(U.mix('#ff6a2a', '#fff4c8', warm));
        sunGlow.material.color.set(U.mix('#ff5a1a', '#ffd479', warm));
        sunGlow.visible = day;

        /* 야간에는 배경·안개를 더 어둡게 */
        const bg = U.mix('#04060d', '#0d1a2e', cl((sp.alt * R2D + 6) / 24, 0, 1));
        if (S.scene.background) S.scene.background.set(bg);
        if (S.scene.fog) S.scene.fog.color.set(bg);

        rayPos[1] = 0.4;
        rayPos[3] = _v.x; rayPos[4] = _v.y; rayPos[5] = _v.z;
        rayGeo.attributes.position.needsUpdate = true;
        ray.visible = day;

        /* 모듈 자세·색: 지오메트리는 그대로 두고 행렬/색만 다시 쓴다.
           Euler(β, π−γp, 0, 'YXZ') 를 쓰면 모듈 법선이 (sinβ·sinγp, cosβ, −sinβ·cosγp) 가 된다 */
        _e.set(o.beta, Math.PI - o.gamma, 0);
        _q.setFromEuler(_e);
        const yc = 0.55 + sb * 0.85;
        const lvl = cl(r.gt / 1050, 0, 1);
        _s2.set(1, yc, 1);
        let i = 0;
        for (let rr = 0; rr < lay.rows; rr++) {
          for (let cc = 0; cc < lay.cols; cc++) {
            _p.set((cc - (lay.cols - 1) / 2) * PX, yc, (rr - (lay.rows - 1) / 2) * PZ);
            _m.compose(_p, _q, _s1);
            panels.setMatrixAt(i, _m);
            _c.set(heat(cl(lvl * (0.86 + 0.14 * ((i * 37) % 11) / 10), 0, 1)));
            panels.setColorAt(i, _c);
            _p.y = yc / 2;
            _m.compose(_p, _q0, _s2);
            posts.setMatrixAt(i, _m);
            i++;
          }
        }
        panels.count = i; posts.count = i;
        panels.instanceMatrix.needsUpdate = true;
        posts.instanceMatrix.needsUpdate = true;
        if (panels.instanceColor) panels.instanceColor.needsUpdate = true;

        if (day) {
          ctx.setStatus('태양고도 ' + U.fmt(sp.alt * R2D, 1) + '° · 방위 ' + U.fmt(180 + sp.gs * R2D, 0) +
            '° · 입사각 ' + U.fmt(Math.acos(cl(r.cosT, 0, 1)) * R2D, 1) + '° · 경사면 일사 ' +
            U.fmt(r.gt, 0) + ' W/m² · 셀온도 ' + U.fmt(tc, 1) + '℃ · 순간출력 ' + U.fmt(pNow, 0) + ' kW');
        } else {
          ctx.setStatus(MLAB[cl(Math.round(P.month), 1, 12) - 1] + ' ' + hhmm(P.hour) +
            ' · 야간(태양고도 ' + U.fmt(sp.alt * R2D, 1) + '°) · 발전 없음');
        }
      }

      /* ── 4) KPI 카드 6개 ─────────────────────────────────────── */
      const kGen = ctx.ui.kpi(ctx.kpis, { label: '연간 발전량', unit: 'MWh', tone: 'accent', bar: 0 });
      const kCf  = ctx.ui.kpi(ctx.kpis, { label: '이용률(설비이용률)', unit: '%', bar: 0 });
      const kOpt = ctx.ui.kpi(ctx.kpis, { label: '최적 경사각', unit: '°' });
      const kRev = ctx.ui.kpi(ctx.kpis, { label: '연간 수익', unit: '원' });
      const kPay = ctx.ui.kpi(ctx.kpis, { label: '투자 회수기간', unit: '년' });
      const kCo2 = ctx.ui.kpi(ctx.kpis, { label: 'CO₂ 감축', unit: 'tCO₂/년', tone: 'ok' });

      /* ── 5) 보조 차트 2개 ────────────────────────────────────── */
      const hostM = ctx.auxBox({ title: '📅 월별 발전량',
        note: '여름이 항상 최고는 아닙니다 — 장마(7월) 일사 감소와 고온에 따른 출력 저하가 함께 반영됩니다.' });
      const chMon = await ctx.chart(hostM, {
        type: 'bar',
        data: { labels: MLAB, datasets: [{ label: '발전량(MWh)', data: new Array(12).fill(0),
          backgroundColor: '#fbbf24', borderRadius: 4, maxBarThickness: 34 }] },
        options: { responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { y: { beginAtZero: true, title: { display: true, text: 'MWh' } } } }
      });

      const hostT = ctx.auxBox({ title: '📈 경사각별 연간 발전량',
        note: '현재 방위각을 유지한 채 경사각만 0~70° 로 바꿔 본 결과입니다(고정형 기준). 분홍 ● 현재값, 초록 ● 최적값.' });
      const chTilt = await ctx.chart(hostT, {
        type: 'line',
        data: { labels: U.range(71), datasets: [{
          label: '연간 발전량(MWh)', data: new Array(71).fill(0),
          borderColor: '#22d3ee', backgroundColor: 'rgba(34,211,238,.12)',
          borderWidth: 2, fill: true, tension: 0.25,
          pointRadius: new Array(71).fill(0), pointBackgroundColor: new Array(71).fill('#22d3ee'),
          pointBorderWidth: 0 }] },
        options: { responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false } },
          scales: { x: { title: { display: true, text: '경사각(°)' }, ticks: { maxTicksLimit: 8 } },
                    y: { title: { display: true, text: 'MWh' } } } }
      });

      /* ── 6) 계산 → 화면 반영 ─────────────────────────────────── */
      function compute() {
        const site = getSite();
        const bF = rad(P.tilt), gF = rad(P.azim);
        const main = annual(table, P.mode, bF, gF, P.kw, P.pr, P.temp, TCOEF, NOCT, true);

        /* 경사각 0~70° 스윕 (고정형 기준, 방위각은 현재값 유지) */
        const sweep = [];
        let optTilt = 0, optE = -1;
        for (let t = 0; t <= 70; t++) {
          const e = annual(table, 'fixed', rad(t), gF, P.kw, P.pr, P.temp, TCOEF, NOCT, false).eYear;
          sweep.push(e / 1000);
          if (e > optE) { optE = e; optTilt = t; }
        }

        const eY = main.eYear;                                 /* kWh/년 */
        const cf = P.kw > 0 ? eY / (P.kw * 8760) : 0;          /* 이용률 */
        const rev = eY * (SD.smpWon + SD.recWon);              /* 원/년 */
        const capex = P.kw * SD.capexPerKw;
        const opex = capex * OPEX_RATE;
        const net = rev - opex;
        return { site: site, months: main.months, eYear: eY, cf: cf, rev: rev,
                 capex: capex, opex: opex, pay: net > 0 ? capex / net : Infinity,
                 co2: eY * EF.v / 1000, area: P.kw * SD.areaPerKw,
                 sweep: sweep, optTilt: optTilt, optE: optE };
      }

      function render(res) {
        last = res;
        kGen.set(res.eYear / 1000, { sub: '설치면적 약 ' + U.fmt(res.area, 0) + ' m² · 용량 ' + U.fmt(P.kw, 0) + ' kW',
          bar: cl(res.cf / 0.25, 0, 1) });
        kCf.set(res.cf * 100, { sub: '등가 이용시간 ' + U.fmt(res.cf * 8760, 0) + ' h/년',
          tone: res.cf >= 0.16 ? 'ok' : (res.cf >= 0.13 ? 'mid' : 'bad'), bar: cl(res.cf / 0.25, 0, 1) });
        const ratio = res.optE > 0 ? res.eYear / res.optE : 1;
        kOpt.set(res.optTilt, { sub: '현재 ' + U.fmt(P.tilt, 0) + '° → 최적 대비 ' + U.pct(ratio * 100, 1),
          tone: ratio >= 0.995 ? 'ok' : (ratio >= 0.97 ? 'mid' : 'bad') });
        kRev.set(U.fmtKR(res.rev), { sub: 'SMP+REC ' + (SD.smpWon + SD.recWon) + '원/kWh 가정' });
        kPay.set(isFinite(res.pay) ? U.fmt(res.pay, 1) : '회수 불가',
          { sub: '투자비 ' + U.won(res.capex) + ' · 운영비 ' + U.won(res.opex) + '/년',
            tone: res.pay <= 9 ? 'ok' : (res.pay <= 14 ? 'mid' : 'bad') });
        const trees = res.co2 * 1000 / (ctx.data.forest.oneTreeKg || 6.6);
        kCo2.set(res.co2, { sub: '30년생 소나무 약 ' + U.fmtKR(trees) + ' 주의 연간 흡수량' });

        chMon.data.datasets[0].data = res.months.map(function (m) { return +(m.e / 1000).toFixed(3); });
        chMon.update('none');

        const ds = chTilt.data.datasets[0];
        ds.data = res.sweep.map(function (v) { return +v.toFixed(3); });
        const rr = new Array(71).fill(0), cc = new Array(71).fill('#22d3ee');
        const now = cl(Math.round(P.tilt), 0, 70);
        rr[res.optTilt] = 5; cc[res.optTilt] = '#3ddc97';
        rr[now] = 6; cc[now] = '#f472b6';
        ds.pointRadius = rr; ds.pointBackgroundColor = cc;
        chTilt.update('none');
      }

      const refresh = U.raf(function () { render(compute()); updateArc(); updateSun(); });

      /* ── 7) 조작 패널 ────────────────────────────────────────── */
      const g1 = ctx.ui.group(ctx.controls, '📍 설치 조건');
      const sSite = ctx.ui.select(g1, {
        label: '지역', value: P.site,
        options: SD.sites.map(function (s) { return { v: s.name, t: s.name + ' — 일사 ' + s.ghi + ' kWh/m²·일' }; }),
        help: '지역마다 위도와 수평면 일사량(GHI)이 달라 태양 궤적과 발전량이 함께 바뀝니다.',
        onChange: function (v) {
          P.site = v; table = buildTable(getSite());
          P.tilt = getSite().tilt; sTilt.set(P.tilt, true);
          refresh();
        }
      });
      const sKw = ctx.ui.slider(g1, {
        label: '설치용량', min: 10, max: 2000, step: 10, value: P.kw, unit: 'kW',
        help: '모듈 정격출력의 합(DC 기준). 1 kW 당 약 ' + SD.areaPerKw + ' m² 의 면적이 필요합니다.',
        onChange: function (v) { P.kw = v; lay = layout(v); refresh(); }
      });
      const sTilt = ctx.ui.slider(g1, {
        label: '경사각 β', min: 0, max: 70, step: 1, value: P.tilt, unit: '°',
        help: '0° 는 완전히 눕힌 상태. 우리나라 고정형 최적값은 보통 30° 안팎입니다.',
        onChange: function (v) { P.tilt = v; refresh(); }
      });
      const sAzim = ctx.ui.slider(g1, {
        label: '방위각 γp', min: -90, max: 90, step: 5, value: P.azim,
        fmt: function (v) { return v === 0 ? '정남 0°' : (v < 0 ? '동쪽 ' + (-v) + '°' : '서쪽 ' + v + '°'); },
        help: '0° 가 정남향입니다. 음수는 동쪽(오전에 유리), 양수는 서쪽(오후에 유리)으로 돌린 것입니다.',
        onChange: function (v) { P.azim = v; refresh(); }
      });
      const segMode = ctx.ui.segment(g1, {
        label: '추적방식', value: P.mode,
        options: [{ v: 'fixed', t: '고정형' }, { v: 'single', t: '단축추적' }, { v: 'dual', t: '양축추적' }],
        help: '단축추적은 수평축을 두고 동→서로 회전(경사각 최대 60°), 양축추적은 태양을 항상 정면으로 봅니다. ' +
              '추적형에서는 경사각·방위각 슬라이더 대신 계산된 각도가 3D 에 적용됩니다.',
        onChange: function (v) { P.mode = v; refresh(); }
      });

      const g2 = ctx.ui.group(ctx.controls, '🕒 태양 위치 (3D)');
      const sHour = ctx.ui.slider(g2, {
        label: '시각(진태양시)', min: 5, max: 19, step: 0.25, value: P.hour, fmt: hhmm,
        help: '움직이면 3D 태양과 그림자가 즉시 이동합니다. 발전량은 05:30~18:30 을 1시간 간격으로 적분합니다.',
        onChange: function (v) { P.hour = v; updateSun(); }
      });
      const sMon = ctx.ui.slider(g2, {
        label: '월', min: 1, max: 12, step: 1, value: P.month,
        fmt: function (v) { return MLAB[cl(Math.round(v), 1, 12) - 1]; },
        help: '월이 바뀌면 일적위 δ 가 바뀌어 노란 태양 궤적 전체가 위아래로 이동합니다.',
        onChange: function (v) { P.month = v; updateArc(); updateSun(); }
      });
      const tAuto = ctx.ui.toggle(g2, {
        label: '태양 자동 이동', value: P.auto,
        help: '켜면 시각이 스스로 흘러가며 그림자가 움직입니다(초당 약 1.6시간).',
        onChange: function (v) { P.auto = v; }
      });

      const g3 = ctx.ui.group(ctx.controls, '⚙️ 설비 성능 · 최적화');
      const sPr = ctx.ui.slider(g3, {
        label: 'PR (종합설계계수)', min: 0.70, max: 0.90, step: 0.01, value: P.pr,
        fmt: function (v) { return U.fmt(v, 2); },
        help: '인버터 손실·배선 손실·오염·음영을 하나로 뭉친 계수. 통상 0.75~0.85 입니다.',
        onChange: function (v) { P.pr = v; refresh(); }
      });
      const tTemp = ctx.ui.toggle(g3, {
        label: '온도보정 적용', value: P.temp,
        help: '켜면 셀 온도가 25℃ 를 넘을 때 출력이 ' + TCOEF + ' %/℃ 만큼 떨어지는 효과를 반영합니다.',
        onChange: function (v) { P.temp = v; refresh(); }
      });
      ctx.ui.buttonRow(g3, [
        { label: '기본값', onClick: function () {
            const s = SD.sites[0];
            P.site = s.name; P.kw = 200; P.tilt = s.tilt; P.azim = 0; P.mode = 'fixed';
            P.pr = SD.pr; P.temp = true; P.month = 5; P.hour = 12.5; P.auto = true;
            table = buildTable(s); lay = layout(P.kw);
            sSite.set(P.site, true); sKw.set(P.kw, true); sTilt.set(P.tilt, true);
            sAzim.set(P.azim, true); sHour.set(P.hour, true); sMon.set(P.month, true);
            sPr.set(P.pr, true); segMode.set(P.mode, true); tTemp.set(true, true); tAuto.set(true, true);
            refresh(); ctx.notify('기본값으로 되돌렸습니다');
          } },
        { label: '☀️ 최적화', variant: 'accent', onClick: function () {
            /* 경사각 0~70° × 방위각 −60~60° 격자탐색 → 연간 발전량 최대 조합 */
            let best = { e: -1, tilt: P.tilt, azim: P.azim };
            for (let t = 0; t <= 70; t++) {
              for (let a = -60; a <= 60; a += 3) {
                const e = annual(table, 'fixed', rad(t), rad(a), P.kw, P.pr, P.temp, TCOEF, NOCT, false).eYear;
                if (e > best.e) best = { e: e, tilt: t, azim: a };
              }
            }
            P.tilt = best.tilt; P.azim = best.azim;
            sTilt.set(best.tilt, true); sAzim.set(best.azim, true);
            refresh();
            ctx.notify('최적 조건: 경사각 ' + best.tilt + '° · 방위각 ' + best.azim +
              '° → 연간 ' + U.fmt(best.e / 1000, 1) + ' MWh' + (P.mode !== 'fixed' ? ' (고정형 기준)' : ''));
          } }
      ]);

      /* ── 8) 계산식 · 가정 · 출처 ─────────────────────────────── */
      ctx.ui.formula(ctx.info, {
        title: '① 태양의 위치 (실제 천문 계산)',
        desc: '월·시각·지역 위도만으로 하늘의 태양 위치를 구합니다. 3D 태양과 그림자가 바로 이 값으로 움직입니다.',
        eq: ['δ = 23.45° × sin( 360° × (284 + n) / 365 )',
             'ω = 15° × ( t_진태양시 − 12 )',
             'sin α = sinφ·sinδ + cosφ·cosδ·cosω',
             'cos γs = ( sinα·sinφ − sinδ ) / ( cosα·cosφ )   ← 오전에는 부호 반전'],
        list: ['n : 연중 일수(각 월 15일을 대표일로 사용)', 'δ : 일적위 — 태양의 남북 위치(°)',
               'ω : 시간각 — 정오 0°, 1시간마다 15°', 'φ : 지역 위도(°)',
               'α : 태양 고도(°)', 'γs : 태양 방위(정남 0°, 서쪽 +, 동쪽 −)']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 경사면 일사량 (등방 확산 모델)',
        desc: '수평면 일사량 Gh 를 직달·확산으로 나눈 뒤, 기울어진 모듈면이 실제로 받는 양으로 바꿉니다.',
        eq: ['cos θ = sinα·cosβ + cosα·sinβ·cos( γs − γp )',
             'Kd = Erbs(kt) ,  Gb = Gh·(1 − Kd) ,  Gd = Gh·Kd',
             'G_tilt = Gb·(cosθ / sinα) + Gd·(1 + cosβ)/2 + Gh·ρ·(1 − cosβ)/2'],
        list: ['β : 모듈 경사각, γp : 모듈 방위각', 'θ : 입사각 — 0° 면 정면. 음수(뒷면)는 0 으로 클램프',
               'kt : 청천지수 = 실제 일사 ÷ 대기권외 일사(H0)',
               'Kd : 확산비. 국내 조건(kt ≈ 0.43~0.50)에서 <b>약 0.50</b> 이 됩니다',
               'ρ : 지면 반사율 0.20', 'cosθ/sinα 는 태양이 아주 낮을 때 6 배로 상한 처리']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 셀 온도와 발전 출력',
        desc: '모듈은 뜨거워지면 출력이 떨어집니다. 한여름 발전량이 기대만큼 크지 않은 이유입니다.',
        eq: ['T_cell = T_amb + (NOCT − 20) / 800 × G_tilt',
             'P = P_dc × (G_tilt / 1000) × PR × [ 1 + γ·(T_cell − 25) / 100 ]'],
        list: ['NOCT = ' + NOCT + ' ℃ — 공칭작동전지온도', 'γ = ' + TCOEF + ' %/℃ — 최대출력 온도계수',
               'T_amb : 월평균 기온(서울 기준값을 위도차 0.8℃/° 로 보정)',
               'P_dc : 설치용량(kW), PR : 종합설계계수', 'G_tilt = 1000 W/m² 가 표준시험조건(STC)']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 연간 발전량 · 이용률',
        desc: '05:30~18:30 을 1시간 간격으로 더해 하루 발전량을 만들고, 월 일수를 곱해 12개월을 합칩니다.',
        eq: ['E_월 = Σ(05:30~18:30) P(t) × 1h × (그 달의 일수)',
             'E_연 = Σ(1~12월) E_월',
             '이용률 = E_연 / ( P_dc × 8760 h )'],
        list: ['시간별 수평면 일사량은 월 일적산을 sinα 비율로 배분했습니다',
               '태양고도 3° 미만은 발전 없음으로 처리', '국내 태양광 평균 이용률은 약 15% 입니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '⑤ 사업성 · CO₂ 감축',
        eq: ['연수익 = E_연 × ( SMP + REC )',
             '투자비 = P_dc × 설치단가 ,  연운영비 = 투자비 × 1.5%',
             '단순 회수기간 = 투자비 / ( 연수익 − 연운영비 )',
             'CO₂ 감축 = E_연 × ' + EF.v + ' kgCO₂/kWh'],
        list: ['SMP ' + SD.smpWon + '원/kWh + REC ' + SD.recWon + '원/kWh (가정값)',
               '설치단가 ' + U.fmtKR(SD.capexPerKw) + '원/kW (가정값)',
               '할인율·출력저하(연 ' + SD.degrade + '%)·세금·금융비용은 넣지 않은 <b>단순</b> 회수기간입니다']
      });
      ctx.ui.note(ctx.info,
        '⚠️ 교육용으로 단순화한 모델입니다. ① 주변 건물·나무의 <b>음영</b>과 앞뒤 열 사이 <b>자기음영</b>, ' +
        '② 인버터 용량 초과 시 <b>출력 제한(클리핑)</b>, ③ 구름의 시간별 변동, ④ 계통 접속 제약과 출력제어를 ' +
        '반영하지 않았습니다. 실제 사업 검토에는 기상 실측 자료와 전용 해석 도구가 필요합니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>지역 일사량(GHI)·기본 경사각</b>: 한국에너지공단 신재생에너지 자원지도에서 인용되는 근사 범위(3.3~3.9 kWh/m²·일)',
        '<b>일적위 근사식</b>: Cooper(1969)',
        '<b>태양고도·방위·경사면 입사각</b>: Duffie &amp; Beckman, 「Solar Engineering of Thermal Processes」 표준식',
        '<b>확산비 상관식</b>: Erbs et al.(1982) 일적산 확산비',
        '<b>등방 확산 경사면 모델</b>: Liu &amp; Jordan(1963)',
        '<b>PR ' + SD.pr + ' · 온도계수 ' + TCOEF + '%/℃ · NOCT ' + NOCT + '℃</b>: 결정질 실리콘 모듈 일반값',
        '<b>SMP·REC·설치단가</b>: 학습용 가정값 — 시장 상황에 따라 크게 변동합니다',
        '<b>전력 배출계수 ' + EF.v + ' kgCO₂/kWh</b>: ' + EF.note
      ]);

      /* ── 9) CSV 내보내기 ─────────────────────────────────────── */
      ctx.registerExport(function () {
        const r = last || compute(), rows = [];
        const modeName = P.mode === 'fixed' ? '고정형' : (P.mode === 'single' ? '단축추적' : '양축추적');
        rows.push(['태양광 발전량 시뮬레이터 결과']);
        rows.push(['지역', r.site.name, '위도(°)', r.site.lat, 'GHI(kWh/m2/일)', r.site.ghi]);
        rows.push(['설치용량(kW)', P.kw, '경사각(°)', P.tilt, '방위각(°)', P.azim,
                   '추적방식', modeName, 'PR', P.pr, '온도보정', P.temp ? '적용' : '미적용']);
        rows.push([]);
        rows.push(['월', '수평면일사(kWh/m2/일)', '경사면일사(kWh/m2/일)', '확산비Kd',
                   '평균기온(℃)', '최고셀온도(℃)', '최대경사면일사(W/m2)', '발전량(kWh)', '발전량(MWh)']);
        r.months.forEach(function (m, i) {
          rows.push([MLAB[i], m.gh.toFixed(2), m.gTilt.toFixed(2), m.kd.toFixed(3),
                     m.tamb.toFixed(1), m.tcPk.toFixed(1), m.gPk.toFixed(0),
                     m.e.toFixed(0), (m.e / 1000).toFixed(3)]);
        });
        rows.push([]);
        rows.push(['연간 발전량(kWh)', r.eYear.toFixed(0)]);
        rows.push(['연간 발전량(MWh)', (r.eYear / 1000).toFixed(2)]);
        rows.push(['이용률(%)', (r.cf * 100).toFixed(2)]);
        rows.push(['최적 경사각(°)', r.optTilt]);
        rows.push(['연간 수익(원)', Math.round(r.rev)]);
        rows.push(['투자비(원)', Math.round(r.capex)]);
        rows.push(['연 운영비(원)', Math.round(r.opex)]);
        rows.push(['단순 회수기간(년)', isFinite(r.pay) ? r.pay.toFixed(2) : '회수불가']);
        rows.push(['CO2 감축(tCO2/년)', r.co2.toFixed(1)]);
        rows.push(['소요면적(m2)', Math.round(r.area)]);
        rows.push([]);
        rows.push(['※ 교육용 단순화 계산입니다. 음영·클리핑·계통제약 미반영.']);
        return rows;
      });

      /* ── 10) 애니메이션 (자체 rAF 루프 금지 — onFrame 사용) ───── */
      S.onFrame(function (dt) {
        if (!P.auto) return;
        P.hour += dt * 1.6;                       /* 1초에 약 1.6시간 진행 */
        if (P.hour > 19) P.hour = 5;
        sHour.set(P.hour, true);                  /* 슬라이더 표시만 갱신(onChange 미호출) */
        updateSun();
      });

      /* ── 11) 정리 ────────────────────────────────────────────── */
      ctx.onDispose(function () {
        P.auto = false;
        panelGeo.dispose(); panelMat.dispose();
        postGeo.dispose(); postMat.dispose();
        arcGeo.dispose(); rayGeo.dispose();
        if (DL.shadow.map) { DL.shadow.map.dispose(); DL.shadow.map = null; }
        table = null; last = null;
      });

      /* ── 12) 첫 화면 (빈 화면이 보이지 않도록 즉시 그린다) ────── */
      render(compute());
      updateArc();
      updateSun();
    }
  });
})(window.ClimateSim);
