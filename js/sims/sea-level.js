/* =====================================================================
   해수면 상승 침수 시뮬레이터 — SSP 시나리오 · 조위 · 폭풍해일 · 지반침하
   사용 라이브러리: three.js r160, simplex-noise 2.4, Chart.js 4
   ---------------------------------------------------------------------
   핵심 계산식
     S(t)  = S₁₀₀ · ((t−2000)/100)²                          … 전지구 해수면 2차 성장
     ΔS(t) = (1−w)·R_obs·(t−2020) + w·1.15·[S(t)−S(2020)]     … 한반도 보정 + 관측 blend
     H(t)  = ΔS(t) + 조위 + 폭풍해일 + 지반침하·(t−2020)/1000   … 총 수위
     침수   = (표고 < H) AND (해안과 4방향 연결)                … BFS flood-fill
     피해액 = 영향인구 × 1인당 자산노출액 × 손상률(침수심)
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'sea-level',
    title: '해수면 상승 침수 시뮬레이터',
    icon: '🌊',
    category: 'adapt',
    tags: ['해수면', '침수', '폭풍해일', '방조제', '지반침하', 'SSP', 'sea level rise', 'storm surge'],
    libs: ['Three.js r160', 'simplex-noise', 'Chart.js 4'],
    needs: ['three', 'simplex', 'chart'],
    summary: 'SSP 시나리오·조위·폭풍해일을 더해 해안 침수 피해를 계산합니다.',

    async mount(ctx) {
      const U = ctx.util, D = ctx.data;

      /* ===============================================================
         1. 상수 · 기본 파라미터
      =============================================================== */
      const N = 128;                 /* 격자 한 변(셀 수) → 128×128 = 16,384셀 */
      const NN = N * N;
      const WORLD = 140;             /* 지형 한 변 (3D 월드 단위) */
      const REGIONAL = 1.15;         /* 한반도 연안 지역계수 (전지구 평균 대비) */
      const ASSET = 1.2e8;           /* 1인당 자산 노출액 가정 (원/인) */
      const R_OBS = D.climate.obsKorea.seaRiseMmYrRecent;   /* 4.27 mm/년 (최근 가속) */
      const R_LONG = D.climate.obsKorea.seaRiseMmYr;        /* 3.03 mm/년 (장기 평균) */
      const SSPS = D.climate.ssp;
      const COAST = D.cities.list.filter(function (c) { return c.coastal; });

      /* 대조기 만조 높이(평균해면 대비 m) — 조차가 큰 서해(인천·목포)가 특히 높다.
         한글 키는 유니코드 조합 방식이 달라도 찾을 수 있도록 NFC 로 정규화해 둔다. */
      const TIDE = {};
      const TIDE_RAW = { 부산: 0.65, 인천: 4.40, 울산: 0.35, 목포: 2.20, 제주: 1.30, 강릉: 0.18 };
      Object.keys(TIDE_RAW).forEach(function (k) { TIDE[k.normalize('NFC')] = TIDE_RAW[k]; });
      function tideOf(name) {
        const v = TIDE[String(name).normalize('NFC')];
        return v === undefined ? 0.8 : v;
      }

      /* 지형 유형별 기저 경사 slope 와 노이즈 진폭 amp (표고 h = slope·x + amp·noise) */
      const TERRAIN = {
        delta: { name: '완경사 삼각주', slope: 0.030, amp: 2.0, river: 1.4, bay: 0.0 },
        bay:   { name: '급경사 만',    slope: 0.250, amp: 6.0, river: 0.0, bay: 9.0 },
        plain: { name: '저지대 평야',  slope: 0.012, amp: 1.2, river: 0.8, bay: 0.0 }
      };
      /* 침수심-손상률(depth-damage) 곡선 [침수심 m, 손상률] — 사이는 선형보간 */
      const DD = [[0, 0], [0.5, 0.20], [1, 0.35], [2, 0.55], [3, 0.70], [5, 0.80]];

      /* 기본 도시는 데이터에서 직접 가져온다(문자열 리터럴 불일치 위험 제거) */
      const P = { ssp: SSPS[1].id, year: 2100, city: COAST[0].name, tide: 'spring',
                  surge: 1.5, subside: 2.0, wall: 0, seed: 7, terrain: 'delta' };

      /* ===============================================================
         2. 순수 계산 함수 (DOM/3D 를 만지지 않는다)
      =============================================================== */
      /* 2-1. 전지구 해수면 — 2100년 전망값 S₁₀₀ 을 시간의 2제곱으로 보간/외삽 */
      function globalRise(S100, t) { const u = (t - 2000) / 100; return S100 * u * u; }

      /* 2-2. 한반도 연안 상승량(2020년 대비, m).
              가까운 미래(30년)는 국내 관측 가속률 선형과 blend 해 연속성을 맞춘다. */
      function seaRise(S100, t) {
        const scen = REGIONAL * (globalRise(S100, t) - globalRise(S100, 2020));
        const obs = R_OBS * (t - 2020) / 1000;
        const w = U.clamp((t - 2020) / 30, 0, 1);
        return (1 - w) * obs + w * scen;
      }

      /* 2-3. 침수심(m) → 손상률(0~1) */
      function damageRate(d) {
        if (d <= 0) return 0;
        for (let i = 1; i < DD.length; i++) {
          if (d <= DD[i][0]) return U.lerp(DD[i - 1][1], DD[i][1], (d - DD[i - 1][0]) / (DD[i][0] - DD[i - 1][0]));
        }
        return DD[DD.length - 1][1];
      }

      /* 2-4. 지형 격자 — 시드/유형이 바뀔 때만 재생성한다
              idx = r*N + c   (r = 해안선에서 내륙으로의 거리, c = 해안 방향) */
      const elev = new Float32Array(NN);    /* 표고 (m) */
      const wpop = new Float32Array(NN);    /* 인구 가중치 w = 1/(1+표고), 해저는 0 */
      const maskA = new Uint8Array(NN);     /* 침수 마스크 (본 계산용) */
      const maskB = new Uint8Array(NN);     /* 침수 마스크 (곡선·CSV 계산용) */
      const queue = new Int32Array(NN);     /* BFS 큐 */
      let wpopTot = 0, hMin = 0, hMax = 1, VS = 4, terKey = '', terDirty = true;

      function buildTerrain() {
        const T = TERRAIN[P.terrain];
        const noise = new SimplexNoise('sea-level-' + P.seed);
        hMin = Infinity; hMax = -Infinity; wpopTot = 0;
        for (let r = 0; r < N; r++) {
          for (let c = 0; c < N; c++) {
            const fx = c / N, fy = r / N;
            /* 3옥타브 프랙탈 노이즈를 −1~1 로 정규화 */
            let n = noise.noise2D(fx * 3, fy * 3) + noise.noise2D(fx * 6.5, fy * 6.5) * 0.5
                  + noise.noise2D(fx * 13, fy * 13) * 0.25;
            n /= 1.75;
            let h = T.slope * r + T.amp * n;
            /* 하천 유로: 좁은 저지가 내륙까지 이어져 침수 경로가 된다 */
            if (T.river) h -= T.river * Math.exp(-Math.pow((c - N * 0.45) / (N * 0.045), 2));
            /* 만(bay): 해안에서 안쪽으로 파고드는 넓은 저지 */
            if (T.bay) h -= T.bay * Math.exp(-Math.pow((c - N * 0.5) / (N * 0.16), 2)) * Math.max(0, 1 - r / (N * 0.55));
            h = U.clamp(h, -2, 30);              /* 표고 범위 −2 ~ +30 m */
            const i = r * N + c;
            elev[i] = h;
            const w = h >= 0 ? 1 / (1 + h) : 0;  /* 저지대에 인구가 몰린다고 가정 */
            wpop[i] = w; wpopTot += w;
            if (h < hMin) hMin = h;
            if (h > hMax) hMax = h;
          }
        }
        /* 수직 과장 배율: 기복이 작은 평야도 3D 에서 보이도록 (물·제방에 동일 적용) */
        VS = U.clamp(46 / Math.max(hMax - hMin, 1), 1.5, 14);
        terKey = P.terrain + '/' + P.seed; terDirty = true;
      }

      /* 2-5. flood-fill — 해안 첫 행에서 시작해 4방향으로 연결된 저지대만 침수시킨다.
              방조제 마루높이 > 수위 이면 첫 행이 차단되어 확산이 시작되지 않는다. */
      function flood(level, wallH, mask) {
        mask.fill(0);
        if (wallH > level) return 0;
        let qt = 0, qh = 0;
        for (let c = 0; c < N; c++) if (elev[c] < level) { mask[c] = 1; queue[qt++] = c; }
        while (qh < qt) {
          const i = queue[qh++], r = (i / N) | 0, c = i - r * N;
          let j;
          if (c > 0)     { j = i - 1; if (!mask[j] && elev[j] < level) { mask[j] = 1; queue[qt++] = j; } }
          if (c < N - 1) { j = i + 1; if (!mask[j] && elev[j] < level) { mask[j] = 1; queue[qt++] = j; } }
          if (r > 0)     { j = i - N; if (!mask[j] && elev[j] < level) { mask[j] = 1; queue[qt++] = j; } }
          if (r < N - 1) { j = i + N; if (!mask[j] && elev[j] < level) { mask[j] = 1; queue[qt++] = j; } }
        }
        return qt;
      }

      /* 2-6. 전체 계산 */
      function compute() {
        const ssp = D.getSsp(P.ssp), city = D.getCity(P.city);
        if (terKey !== P.terrain + '/' + P.seed) buildTerrain();

        const rise = seaRise(ssp.seaGlobal, P.year);                                      /* m */
        const tideM = P.tide === 'msl' ? 0 : tideOf(city.name);
        const surge = P.tide === 'surge' ? P.surge : 0;
        const sub = P.subside * (P.year - 2020) / 1000;                                   /* 지반침하 m */
        const level = rise + tideM + surge + sub;                                         /* 총 수위 m */

        flood(level, P.wall, maskA);
        const cellKm2 = city.areaKm2 / NN;
        const popPerW = wpopTot > 0 ? city.pop / wpopTot : 0;
        let cells = 0, land = 0, popAff = 0, dmg = 0, dMax = 0, dSum = 0;
        for (let i = 0; i < NN; i++) {
          if (!maskA[i]) continue;
          cells++;
          const d = level - elev[i];
          if (d > dMax) dMax = d;
          if (elev[i] >= 0) {                    /* 원래 바다였던 셀은 피해 산정에서 제외 */
            land++; dSum += d;
            const pc = popPerW * wpop[i];
            popAff += pc;
            dmg += pc * ASSET * damageRate(d);
          }
        }
        return { ssp: ssp, city: city, rise: rise, tideM: tideM, surge: surge, sub: sub, level: level,
                 areaKm2: cells * cellKm2, popAff: popAff, dmg: dmg, dMax: dMax,
                 dMean: land ? dSum / land : 0, freeboard: P.wall - level,
                 blocked: P.wall > level, cellKm2: cellKm2 };
      }

      /* 2-7. 수위별 침수면적 곡선 (셀 수만 캐시 → 연도·해일 슬라이더에는 재계산 없음) */
      const curveLv = [];
      for (let v = 0; v <= 4.0001; v += 0.25) curveLv.push(v);
      let curveKey = '', curveCells = [];
      function floodCurve() {
        const key = terKey + '/' + P.wall;
        if (key !== curveKey) {
          curveCells = curveLv.map(function (v) { return flood(v, P.wall, maskB); });
          curveKey = key;
        }
        return curveCells;
      }

      /* ===============================================================
         3. 3D 씬 구축 (mesh 는 한 번만 만들고 참조를 보관)
      =============================================================== */
      const S = await ctx.scene3d({
        camera: [0, 60, 90], bg: 0x060a16, fog: { color: 0x060a16, near: 120, far: 400 },
        lights: { ambient: 0.5, hemi: 0.55, dir: 1.35, dirPos: [70, 90, 40] }
      });
      S.controls.set(178, 0.05, 0.92); S.controls.saveHome();

      const seaCol = U.scale(['#062246', '#0b3a70', '#1a6aa8']);                            /* 해저 남색 */
      const landCol = U.scale(['#2f7d46', '#6d9440', '#9c8a4a', '#7a6047', '#d5d8d2']);     /* 저지대→고지대 */
      const _c = new THREE.Color();

      /* 3-1. 지형: PlaneGeometry 를 -90° 회전 → local z 가 world y(표고축)가 된다 */
      const terGeo = new THREE.PlaneGeometry(WORLD, WORLD, N - 1, N - 1);
      terGeo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(NN * 3), 3));
      const terMesh = new THREE.Mesh(terGeo, new THREE.MeshStandardMaterial({
        vertexColors: true, flatShading: false, roughness: 0.92, metalness: 0.02 }));
      terMesh.rotation.x = -Math.PI / 2;
      S.scene.add(terMesh);

      /* 3-2. 침수 마스크 오버레이: 지형과 같은 형상에 CanvasTexture 를 덮는다 */
      const ovGeo = new THREE.PlaneGeometry(WORLD, WORLD, N - 1, N - 1);
      const maskCv = document.createElement('canvas');
      maskCv.width = N; maskCv.height = N;
      const mctx = maskCv.getContext('2d');
      const mimg = mctx.createImageData(N, N);
      const maskTex = new THREE.CanvasTexture(maskCv);
      maskTex.colorSpace = THREE.SRGBColorSpace;
      maskTex.generateMipmaps = false; maskTex.minFilter = THREE.LinearFilter;
      const ovMesh = new THREE.Mesh(ovGeo, new THREE.MeshBasicMaterial({
        map: maskTex, transparent: true, depthWrite: false, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
      ovMesh.rotation.x = -Math.PI / 2; ovMesh.renderOrder = 2;
      S.scene.add(ovMesh);

      /* 3-3. 물 평면(반투명) — 해안선 r=0 이 z=−70 이므로 바다는 그 뒤쪽으로 펼쳐진다 */
      const watGeo = new THREE.PlaneGeometry(320, 320, 32, 32);
      const watMesh = new THREE.Mesh(watGeo, new THREE.MeshStandardMaterial({
        color: 0x1d7fd0, transparent: true, opacity: 0.62, roughness: 0.22,
        metalness: 0.15, emissive: 0x061c33, side: THREE.DoubleSide }));
      watMesh.rotation.x = -Math.PI / 2;
      watMesh.position.set(0, 0, -70); watMesh.renderOrder = 3;
      S.scene.add(watMesh);

      /* 3-4. 방조제·호안: 해안선 위에 얇고 긴 Box. 수위가 넘으면 붉게 바뀐다 */
      const wallMat = new THREE.MeshStandardMaterial({
        color: 0x9aa7bd, roughness: 0.7, metalness: 0.05, transparent: true, opacity: 0.82 });
      const wallMesh = new THREE.Mesh(new THREE.BoxGeometry(WORLD + 2, 1, 2), wallMat);
      wallMesh.position.set(0, 0, -69);
      S.scene.add(wallMesh);

      /* 3-5. 방향 라벨 */
      const lbSea = ctx.three.label('🌊 바다', { scale: 9, color: '#9fd0ff' });
      lbSea.position.set(0, 8, -150); S.scene.add(lbSea);
      const lbLand = ctx.three.label('⛰️ 내륙', { scale: 9, color: '#cfe0b8' });
      lbLand.position.set(0, 14, 66); S.scene.add(lbLand);

      /* 지형 정점(표고·색) 갱신 — 지오메트리를 새로 만들지 않고 속성만 덮어쓴다 */
      function pushTerrain() {
        const pos = terGeo.attributes.position, col = terGeo.attributes.color;
        const opos = ovGeo.attributes.position, top = Math.max(hMax, 4);
        for (let i = 0; i < NN; i++) {
          const h = elev[i], y = h * VS;
          pos.setZ(i, y);
          opos.setZ(i, y + 0.35);              /* 오버레이는 지형보다 살짝 위 */
          _c.set(h < 0 ? seaCol(U.clamp((h + 2) / 2, 0, 1)) : landCol(U.clamp(h / top, 0, 1)));
          col.setXYZ(i, _c.r, _c.g, _c.b);
        }
        pos.needsUpdate = true; col.needsUpdate = true; opos.needsUpdate = true;
        terGeo.computeVertexNormals();
        terGeo.computeBoundingSphere(); ovGeo.computeBoundingSphere();
        terDirty = false;
      }

      /* 물 평면: 수위로 부드럽게 이동 + sin 파동으로 파도 표현 */
      let waterY = 0, waveAmp = 0.6;
      const wpos = watGeo.attributes.position, wcnt = wpos.count;
      S.onFrame(function (dt, t) {
        watMesh.position.y += (waterY - watMesh.position.y) * Math.min(1, dt * 4.5);
        for (let i = 0; i < wcnt; i++) {
          const x = wpos.getX(i), y = wpos.getY(i);
          wpos.setZ(i, Math.sin(x * 0.085 + t * 1.25) * waveAmp + Math.sin(y * 0.13 - t * 0.9) * waveAmp * 0.65);
        }
        wpos.needsUpdate = true;
        watGeo.computeVertexNormals();
      });

      /* ===============================================================
         4. KPI · 보조 차트
      =============================================================== */
      const kRise = ctx.ui.kpi(ctx.kpis, { label: '해수면 상승 (2020년 대비)', unit: 'cm', tone: 'accent', bar: 0 });
      const kLevel = ctx.ui.kpi(ctx.kpis, { label: '총 수위 (조위·해일 포함)', unit: 'm', bar: 0 });
      const kArea = ctx.ui.kpi(ctx.kpis, { label: '침수 면적', unit: 'km²', bar: 0 });
      const kPop = ctx.ui.kpi(ctx.kpis, { label: '영향 인구', unit: '명' });
      const kDmg = ctx.ui.kpi(ctx.kpis, { label: '자산 피해', unit: '원' });
      const kFb = ctx.ui.kpi(ctx.kpis, { label: '방조제 여유고', unit: 'm' });

      const yrs = [];
      for (let t = 2020; t <= 2150; t += 5) yrs.push(t);
      /* 세로선 길이를 고정하기 위해 y축 최댓값을 미리 계산 */
      const yTop = Math.ceil(Math.max.apply(null, SSPS.map(function (s) {
        return seaRise(s.seaGlobal, 2150) * 100; })) / 20) * 20;

      const box1 = ctx.auxBox({
        title: '📈 SSP 시나리오별 한반도 연안 해수면 상승',
        note: '2020년을 0 으로 본 상승량(cm). 회색 점선은 관측 장기추세(' + R_LONG + ' mm/년)를 그대로 연장한 값이라, 실제 전망이 관측 연장선보다 얼마나 위에 있는지 비교할 수 있습니다.',
        height: 260 });
      const dsSsp = SSPS.map(function (s) {
        return { label: s.name, borderColor: s.color, backgroundColor: s.color, pointRadius: 0,
                 borderWidth: s.id === P.ssp ? 3 : 1.4, tension: 0.25,
                 data: yrs.map(function (t) { return { x: t, y: seaRise(s.seaGlobal, t) * 100 }; }) };
      });
      const IX_PT = dsSsp.length + 1, IX_LN = IX_PT + 1;
      const chart1 = await ctx.chart(box1, {
        type: 'line',
        data: { datasets: dsSsp.concat([
          { label: '관측 추세 연장', borderColor: '#94a3b8', borderDash: [5, 4], borderWidth: 1.4, pointRadius: 0,
            data: yrs.map(function (t) { return { x: t, y: R_LONG * (t - 2020) / 10 }; }) },
          { label: '현재 설정', borderColor: '#ffffff', backgroundColor: '#ffffff',
            pointRadius: 6, pointStyle: 'rectRot', showLine: false, data: [] },
          { label: '선택 연도', borderColor: 'rgba(255,255,255,.35)', borderDash: [3, 3],
            borderWidth: 1, pointRadius: 0, data: [] }
        ]) },
        options: {
          responsive: true, maintainAspectRatio: false, animation: { duration: 250 },
          interaction: { mode: 'nearest', intersect: false },
          scales: { x: { type: 'linear', min: 2020, max: 2150, ticks: { stepSize: 20 }, title: { display: true, text: '연도' } },
                    y: { beginAtZero: true, max: yTop, title: { display: true, text: '해수면 상승 (cm)' } } },
          plugins: { legend: { labels: { boxWidth: 10, font: { size: 10 } } } }
        }
      });

      const box2 = ctx.auxBox({
        title: '🌊 수위별 침수면적 곡선',
        note: '같은 지형·방조제 조건에서 수위를 0~4 m 로 0.25 m 씩 올려가며 flood-fill 을 다시 돌린 결과입니다. 갑자기 꺾이는 지점이 저지대가 한꺼번에 잠기는 임계수위입니다.',
        height: 240 });
      const chart2 = await ctx.chart(box2, {
        type: 'line',
        data: { datasets: [
          { label: '침수 면적', borderColor: '#22d3ee', backgroundColor: 'rgba(34,211,238,.18)',
            borderWidth: 2, pointRadius: 0, fill: true, tension: 0.2, data: [] },
          { label: '현재 수위', borderColor: '#f87171', backgroundColor: '#f87171',
            pointRadius: 6, pointStyle: 'rectRot', showLine: false, data: [] }
        ] },
        options: {
          responsive: true, maintainAspectRatio: false, animation: { duration: 250 },
          scales: { x: { type: 'linear', min: 0, max: 4, title: { display: true, text: '총 수위 (m)' } },
                    y: { beginAtZero: true, title: { display: true, text: '침수 면적 (km²)' } } },
          plugins: { legend: { labels: { boxWidth: 10, font: { size: 10 } } } }
        }
      });

      /* ===============================================================
         5. 갱신 함수 — KPI · 3D · 차트를 함께 바꾼다
      =============================================================== */
      let last = null;
      function render(R) {
        last = R;
        if (terDirty) pushTerrain();

        /* --- KPI 6개 --- */
        kRise.set(U.fmt(R.rise * 100, 1), { sub: R.ssp.name + ' · ' + P.year + '년',
          bar: U.clamp(R.rise / 2, 0, 1), tone: 'accent' });
        kLevel.set(U.fmt(R.level, 2), {
          sub: '조위 ' + U.fmt(R.tideM, 2) + ' + 해일 ' + U.fmt(R.surge, 2) + ' + 침하 ' + U.fmt(R.sub, 2) + ' m',
          bar: U.clamp(R.level / 6, 0, 1), tone: R.level > 2 ? 'bad' : (R.level > 1 ? 'mid' : 'ok') });
        const aPct = R.areaKm2 / R.city.areaKm2;
        kArea.set(U.fmt(R.areaKm2, 1), {
          sub: R.city.name + ' 면적의 ' + U.pct(aPct * 100, 1) + (R.blocked ? ' · 방조제가 막아냄' : ''),
          bar: U.clamp(aPct, 0, 1), tone: aPct > 0.2 ? 'bad' : (aPct > 0.05 ? 'mid' : 'ok') });
        kPop.set(U.fmtKR(R.popAff), {
          sub: '전체 ' + U.fmtKR(R.city.pop) + '명 중 ' + U.pct(R.popAff / R.city.pop * 100, 1),
          tone: R.popAff / R.city.pop > 0.15 ? 'bad' : 'mid' });
        kDmg.set(U.fmtKR(R.dmg), {
          sub: '평균 침수심 ' + U.fmt(R.dMean, 2) + ' m · 손상률 ' + U.pct(damageRate(R.dMean) * 100, 0),
          tone: R.dmg > 0 ? 'bad' : 'ok' });
        kFb.set(U.fmt(R.freeboard, 2), {
          sub: R.freeboard > 0 ? '월류하지 않음 (여유 있음)' : '⚠️ 수위가 제방 마루를 넘어섬',
          tone: R.freeboard > 0.5 ? 'ok' : (R.freeboard > 0 ? 'mid' : 'bad') });

        /* --- 3D: 물 평면 높이 · 침수 마스크 텍스처 --- */
        waterY = R.level * VS;
        waveAmp = 0.45 + R.surge * 0.35;
        const px = mimg.data;
        for (let i = 0; i < NN; i++) {
          const o = i * 4;
          if (maskA[i]) {                       /* 얕으면 주황, 깊으면 진한 빨강 */
            const k = U.clamp((R.level - elev[i]) / 3, 0, 1);
            px[o] = 255;
            px[o + 1] = Math.round(190 - 150 * k);
            px[o + 2] = Math.round(90 - 50 * k);
            px[o + 3] = Math.round(110 + 120 * k);
          } else px[o + 3] = 0;
        }
        mctx.putImageData(mimg, 0, 0);
        maskTex.needsUpdate = true;

        /* --- 3D: 방조제 --- */
        const wh = Math.max(P.wall, 0);
        wallMesh.visible = wh > 0.01;
        wallMesh.scale.y = Math.max(wh * VS, 0.001);
        wallMesh.position.y = wh * VS / 2;
        wallMat.color.set(R.blocked ? 0x8fd4ff : 0xf05a5a);

        ctx.setStatus('수위 +' + U.fmt(R.level, 2) + ' m · 침수면적 ' + U.fmt(R.areaKm2, 1) +
          ' km² · 영향인구 ' + U.fmtKR(R.popAff) + '명 · 최대 침수심 ' + U.fmt(R.dMax, 1) +
          ' m · 3D 수직과장 ×' + U.fmt(VS, 1));

        /* --- 차트 1: 선택 시나리오 강조 + 현재 위치 표시 --- */
        SSPS.forEach(function (s, i) { chart1.data.datasets[i].borderWidth = (s.id === P.ssp) ? 3 : 1.4; });
        chart1.data.datasets[IX_PT].data = [{ x: P.year, y: R.rise * 100 }];
        chart1.data.datasets[IX_LN].data = [{ x: P.year, y: 0 }, { x: P.year, y: yTop }];
        chart1.update('none');

        /* --- 차트 2: 수위별 침수면적 --- */
        const cc = floodCurve();
        chart2.data.datasets[0].data = curveLv.map(function (v, i) { return { x: v, y: cc[i] * R.cellKm2 }; });
        chart2.data.datasets[1].data = [{ x: U.clamp(R.level, 0, 4), y: R.areaKm2 }];
        chart2.update('none');
      }

      /* ===============================================================
         6. 조작 패널
      =============================================================== */
      const refresh = U.raf(function () { render(compute()); });

      const g1 = ctx.ui.group(ctx.controls, '🌡️ 시나리오 · 연도');
      const wSsp = ctx.ui.segment(g1, { label: 'SSP 배출 시나리오', value: P.ssp,
        options: SSPS.map(function (s) { return { v: s.id, t: s.id.replace('SSP', '') }; }),
        help: '저탄소(SSP1-2.6)부터 최고탄소(SSP5-8.5)까지. 2100년 전지구 해수면 상승 전망이 0.44 m ~ 0.77 m 로 달라집니다.',
        onChange: function (v) { P.ssp = v; refresh(); } });
      ctx.ui.slider(g1, { label: '기준 연도', min: 2020, max: 2150, step: 5, value: P.year, unit: '년',
        fmt: function (v) { return String(v); },
        help: '2100년 이후는 같은 2차 성장식을 연장한 외삽값이라 불확실성이 매우 큽니다.',
        onChange: function (v) { P.year = v; refresh(); } });

      const g2 = ctx.ui.group(ctx.controls, '🏙️ 대상 지역 · 조위');
      ctx.ui.select(g2, { label: '연안 도시', value: P.city,
        options: COAST.map(function (c) { return { v: c.name, t: c.name + ' — 인구 ' + U.fmtKR(c.pop) + '명 · ' + c.areaKm2 + ' km²' }; }),
        help: '선택한 도시의 인구·면적을 격자 전체에 분배합니다. 평균표고가 낮은 도시일수록 피해가 커집니다.',
        onChange: function (v) { P.city = v; refresh(); } });
      const wTide = ctx.ui.segment(g2, { label: '조위 조건', value: P.tide,
        options: [{ v: 'msl', t: '평균해면' }, { v: 'spring', t: '대조기 만조' }, { v: 'surge', t: '태풍 폭풍해일' }],
        help: '대조기 만조는 지역별로 다릅니다(부산 +0.65 m, 인천 +4.40 m). 태풍 폭풍해일은 그 만조에 해일고를 더합니다.',
        onChange: function (v) { P.tide = v; refresh(); } });
      const sSurge = ctx.ui.slider(g2, { label: '폭풍해일 높이', min: 0, max: 4, step: 0.1, value: P.surge, unit: 'm',
        help: '태풍 중심기압이 낮아져 해면이 빨려 올라가고(1 hPa 하강 ≈ 1 cm 상승) 바람이 물을 밀어올려 생기는 이상조위입니다. 2003년 태풍 매미 때 남해안은 2 m 급이었습니다.',
        onChange: function (v) { P.surge = v; refresh(); } });

      const g3 = ctx.ui.group(ctx.controls, '🛠️ 지반 · 방어시설');
      const wSub = ctx.ui.slider(g3, { label: '지반침하 속도', min: 0, max: 8, step: 0.5, value: P.subside, unit: 'mm/년',
        help: '지하수 과잉양수·매립지 압밀로 땅이 내려앉는 속도입니다. 그만큼 상대 해수면이 더 올라갑니다.',
        onChange: function (v) { P.subside = v; refresh(); } });
      ctx.ui.slider(g3, { label: '방조제 · 호안 높이', min: 0, max: 10, step: 0.25, value: P.wall, unit: 'm',
        help: '평균해면 기준 마루높이입니다. 이 값이 총 수위보다 높으면 바닷물이 안쪽으로 들어오지 못합니다(월류 여부만 판정).',
        onChange: function (v) { P.wall = v; refresh(); } });

      const g4 = ctx.ui.group(ctx.controls, '🗺️ 가상 해안 지형');
      ctx.ui.segment(g4, { label: '지형 유형', value: P.terrain,
        options: [{ v: 'delta', t: '완경사 삼각주' }, { v: 'bay', t: '급경사 만' }, { v: 'plain', t: '저지대 평야' }],
        help: '해안에서 내륙으로 갈 때의 기저 경사가 다릅니다(삼각주 0.03 · 급경사 0.25 · 평야 0.012 m/격자).',
        onChange: function (v) { P.terrain = v; buildTerrain(); refresh(); } });
      ctx.ui.slider(g4, { label: '지형 시드', min: 1, max: 60, step: 1, value: P.seed,
        help: '같은 유형 안에서 지형 모양(만·곶·하천 위치)을 바꿉니다. 같은 시드는 항상 같은 지형을 만듭니다.',
        onChange: function (v) { P.seed = v; buildTerrain(); refresh(); } });
      ctx.ui.legend(g4, [{ c: '#0b3a70', t: '해저 −2~0 m' }, { c: '#2f7d46', t: '저지대' },
        { c: '#9c8a4a', t: '중간' }, { c: '#d5d8d2', t: '고지대' }, { c: '#f87171', t: '침수 구역' }]);
      ctx.ui.buttonRow(g4, [
        { label: '최악 조합', variant: 'accent', onClick: function () {
            /* set(v, true) 는 onChange 를 부르지 않으므로 값 반영 후 한 번만 다시 계산한다 */
            P.ssp = SSPS[SSPS.length - 1].id; P.tide = 'surge'; P.surge = 3.0; P.subside = 5.0;
            wSsp.set(P.ssp, true); wTide.set(P.tide, true);
            sSurge.set(P.surge, true); wSub.set(P.subside, true);
            refresh();
            ctx.notify('최고탄소 시나리오 + 폭풍해일 3 m + 지반침하 5 mm/년으로 맞췄습니다');
          } }
      ]);

      /* ===============================================================
         7. 첫 렌더 (빈 화면 방지 — 즉시 그린다)
      =============================================================== */
      buildTerrain();
      render(compute());

      /* ===============================================================
         8. 계산식 · 가정 · 출처
      =============================================================== */
      ctx.ui.formula(ctx.info, {
        title: '① 전지구 해수면 → 한반도 연안 상승량',
        desc: '열팽창과 빙상 융해가 함께 커지므로 상승은 가속됩니다. 2100년 전망값 S₁₀₀ 을 시간의 2제곱으로 보간하고, 국내 관측 상승률이 전지구 평균보다 높은 점을 지역계수 1.15 로 보정합니다. 가까운 30년은 관측 기반 선형과 섞어 현재와 이어지게 했습니다.',
        eq: ['S(t) = S₁₀₀ × ( (t − 2000) / 100 )²',
             'ΔS(t) = (1−w)·R_obs·(t−2020)/1000 + w·1.15·[ S(t) − S(2020) ]',
             'w = clamp( (t − 2020) / 30 , 0 , 1 )'],
        list: ['S₁₀₀ : 2100년 전지구 상승(m) — SSP1-2.6 0.44 / SSP2-4.5 0.56 / SSP3-7.0 0.68 / SSP5-8.5 0.77',
               'R_obs = 4.27 mm/년 — 한반도 연안 최근 10년 상승률(가속분 반영)',
               'w : 2020년 0 → 2050년 1. 30년 안쪽은 관측 추세, 그 뒤는 시나리오가 지배합니다',
               '2020년을 0 으로 잡았으므로 KPI 의 상승량은 모두 "2020년 대비" 값입니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 총 수위 (상대 해수면)',
        desc: '실제 침수는 평균해면이 아니라 만조·폭풍해일·지반침하가 한꺼번에 겹친 순간의 수위로 결정됩니다.',
        eq: ['H(t) = ΔS(t) + 조위 + 폭풍해일 + 지반침하 × (t − 2020) / 1000',
             '방조제 여유고 = 방조제 마루높이 − H(t)'],
        list: ['조위(대조기 만조, 평균해면 대비 m) : 부산 0.65 · 인천 4.40 · 울산 0.35 · 목포 2.20 · 제주 1.30 · 강릉 0.18',
               '폭풍해일 : 기압 강하 1 hPa ≈ 해면 1 cm 상승 + 바람에 의한 취송류. 슬라이더 0~4 m',
               '지반침하 : mm/년 → m 로 환산(÷1000). 매립지·지하수 과잉양수 지역에서 특히 큽니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 지형 생성과 침수 판정 (연결성 검사)',
        desc: '128×128 격자에 simplex 노이즈 3옥타브를 얹고 유형별 기저 경사를 더해 표고를 만듭니다. 표고가 수위보다 낮아도 바다와 이어져 있지 않으면 잠기지 않습니다.',
        eq: ['h(x, y) = slope·x + amp·noise(x, y) ,  −2 ≤ h ≤ 30 m',
             '침수(cell) = ( h < H )  AND  ( 해안 첫 행과 4방향 연결 )'],
        list: ['slope · amp : 완경사 삼각주 0.03 · 2 m / 급경사 만 0.25 · 6 m / 저지대 평야 0.012 · 1.2 m (x = 해안선에서의 격자 거리)',
               '연결성 검사는 BFS flood-fill 입니다. 내륙 저지대는 물길이 닿지 않으면 침수되지 않습니다',
               '방조제 마루높이 > 총 수위 이면 해안 첫 행이 차단되어 flood-fill 이 시작되지 않습니다',
               '3D 표고는 기복을 알아보기 쉽게 수직으로 과장했습니다(상태줄의 "3D 수직과장" 배율, 물·제방에 동일 적용)']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 피해 산정 (면적 · 인구 · 자산)',
        desc: '인구를 표고에 반비례하게 분배한 뒤, 침수된 셀의 인구에 침수심별 손상률을 곱합니다.',
        eq: ['침수면적 = 침수셀수 × ( 도시면적 ÷ 128² )',
             'w(cell) = 1 / (1 + h)  (h ≥ 0 육지만),   인구(cell) = 총인구 × w / Σw',
             '자산피해 = 영향인구 × 1.2억원/인 × 손상률(침수심)'],
        list: ['손상률(depth-damage) : 0.5 m→20% · 1 m→35% · 2 m→55% · 3 m→70% · 5 m 이상 80% (사이는 선형보간)',
               '1인당 자산 노출액 1.2억원 : 주택·가재·상가 등 침수 대상 자산의 1인당 가정값',
               '원래 바다였던 셀(표고 < 0)은 인구·자산 산정에서 제외합니다']
      });
      ctx.ui.note(ctx.info,
        '⚠️ <b>교육용 단순 모형입니다.</b> 지형은 실제 측량자료가 아니라 노이즈로 만든 가상 해안이며, 실제 침수는 ' +
        '배수시설·펌프장 용량, 파랑 처오름(wave run-up), 하천 배수불량, 제방 붕괴에 크게 좌우됩니다. ' +
        '방조제는 "마루높이를 넘느냐"만 판정하므로 누수·세굴·붕괴는 반영되지 않았고, 그래서 수위가 마루높이를 넘는 순간 침수가 급격히 나타납니다. ' +
        '실제 방재 계획에는 국립해양조사원 조위자료와 정밀 수치표고모델(DEM) 기반 침수예상도를 사용하세요.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>SSP 해수면 전망 0.44~0.77 m</b>: IPCC AR6 WG1(2021) 2100년 전지구 평균 해수면 상승 중앙값 (data.js climate.ssp.seaGlobal)',
        '<b>연안 상승률 3.03 mm/년 · 최근 4.27 mm/년</b>: 국립해양조사원 한반도 연안 해수면 관측(1989~2021) 근사값',
        '<b>지역계수 1.15</b>: 국내 관측 상승률이 같은 기간 전지구 평균보다 10~20% 높다는 점을 반영한 가정값',
        '<b>대조기 만조 높이</b>: 국립해양조사원 조위관측소 약최고고조위 근사값. 서해(인천·목포)는 조차가 매우 큽니다',
        '<b>도시 인구·면적·평균표고</b>: 행정안전부 주민등록인구·국토교통 통계 근사값 (data.js cities.list)',
        '<b>depth-damage 곡선</b>: 다차원 홍수피해산정법·HAZUS 등에서 쓰이는 주택 침수심별 손상률 범위의 중앙값 근사',
        '<b>1인당 자산 노출액 1.2억원</b>: 학습용 가정값. 실제 산정에는 건축물대장·자산가치 자료가 필요합니다'
      ]);

      /* ===============================================================
         9. CSV 내보내기 · 리소스 정리
      =============================================================== */
      ctx.registerExport(function () {
        const R = last || compute();
        const tideName = P.tide === 'msl' ? '평균해면' : (P.tide === 'spring' ? '대조기 만조' : '태풍 폭풍해일');
        const rows = [['해수면 상승 침수 시뮬레이터 결과'],
          ['대상 도시', R.city.name], ['도시 면적(km²)', R.city.areaKm2], ['총인구(명)', R.city.pop],
          ['평균표고(m)', R.city.elevM], ['SSP 시나리오', R.ssp.name],
          ['지형 유형', TERRAIN[P.terrain].name], ['지형 시드', P.seed],
          ['조위 조건', tideName], ['조위(m)', U.round(R.tideM, 2)], ['폭풍해일(m)', U.round(R.surge, 2)],
          ['지반침하(mm/년)', P.subside], ['방조제 높이(m)', P.wall], [],
          ['연도', '해수면상승(cm)', '총수위(m)', '침수면적(km²)', '영향인구(명)', '자산피해(원)', '방조제여유고(m)']];
        const cellKm2 = R.city.areaKm2 / NN, popPerW = wpopTot > 0 ? R.city.pop / wpopTot : 0;
        for (let t = 2020; t <= 2150; t += 5) {
          const rise = seaRise(R.ssp.seaGlobal, t);
          const lv = rise + R.tideM + R.surge + P.subside * (t - 2020) / 1000;
          const n = flood(lv, P.wall, maskB);
          let pop = 0, dmg = 0;
          for (let i = 0; i < NN; i++) {
            if (maskB[i] && elev[i] >= 0) {
              const pc = popPerW * wpop[i];
              pop += pc; dmg += pc * ASSET * damageRate(lv - elev[i]);
            }
          }
          rows.push([t, U.round(rise * 100, 1), U.round(lv, 3), U.round(n * cellKm2, 2),
                     Math.round(pop), Math.round(dmg), U.round(P.wall - lv, 2)]);
        }
        curveKey = '';        /* maskB 를 재사용했으므로 곡선 캐시를 무효화한다 */
        return rows;
      });

      ctx.onDispose(function () {
        /* CanvasTexture·캔버스·대용량 버퍼 해제 (scene3d·chart 인스턴스는 코어가 자동 해제) */
        try { maskTex.dispose(); } catch (e) { console.warn('마스크 텍스처 해제 실패', e); }
        maskCv.width = maskCv.height = 1;
        last = null; curveCells = []; curveKey = ''; terKey = '';
      });
    }
  });
})(window.ClimateSim);
