/* =====================================================================
   도시 열섬 저감 시뮬레이터 — 녹지·차열포장·옥상녹화로 도심 기온을 낮춘다
   사용 라이브러리: deck.gl 8 (3D 격자 지도), Chart.js 4 (보조 차트)
   핵심 계산식:
     α_eff = Σ(면적비 × 알베도)          … 유효 알베도
     R_n   = S↓ × (1 − α_eff)            … 순복사 흡수 (W/m²)
     LE    = ET_eff × R_n                … 증발산 잠열속 (W/m²)
     UHI   = (c1·R_n + c2·Q_F − c3·LE·λ) / (ρ·cp·U·c4) + c5·ln(1 + FAR/100)
   ⚠️ UHI 식은 지표 에너지수지를 크게 단순화한 "경험식"이며,
      계수 c1~c5 와 ρ·cp 는 서울 기본 조건에서 관측 열섬강도 약 2.5℃가
      재현되도록 맞춘 캘리브레이션 값입니다(물리 상수가 아닙니다).
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'urban-heat',
    title: '도시 열섬 저감 시뮬레이터',
    icon: '🏙️',
    category: 'adapt',
    tags: ['열섬', '도시열섬', 'UHI', '알베도', '차열포장', '옥상녹화', '냉방에너지', 'heat island'],
    libs: ['deck.gl 8', 'Chart.js 4'],
    needs: ['deck', 'chart'],
    summary: '녹지·차열포장·옥상녹화로 도심 기온과 냉방에너지를 낮춰봅니다.',

    async mount(ctx) {
      const U = ctx.util;
      const D = ctx.data;
      const SF = D.cities.surfaces;          /* 표면별 알베도·증발산 */
      const CITIES = D.cities.list;

      /* ================================================================
         1. 상수 · 기본 파라미터
      ================================================================ */
      const K = {
        S_DOWN: 850,        /* 여름 정오 수평면 하향 단파복사 S↓ (W/m²) */
        C1: 0.0022,         /* 순복사 → 기온 기여 계수 (℃ per W/m² 스케일) */
        C2: 0.0085,         /* 인공열 Q_F 기여 계수 */
        C3: 0.0016,         /* 증발산 잠열 냉각 계수 */
        C4: 1.0,            /* 환기(수평이류) 보정계수 */
        C5: 0.28,           /* 도시협곡(용적률) 기여 계수 */
        LAMBDA: 1.0,        /* 잠열 환산계수 λ — 정규화하여 1 */
        RHO_CP: 0.5584,     /* ρ·cp·h/Δt 를 하나로 흡수한 정규화 열용량 (캘리브레이션) */

        ROAD_SHARE: 0.55,   /* 불투수면 중 도로·주차장 등 포장면 비율 */
        ROOF_SHARE: 0.45,   /* 불투수면 중 건물 지붕 비율 */
        GR_ET: 0.70,        /* 옥상녹화는 얕은 토심 → 초지 증발산의 70% 로 가정 */

        COOL_DAYS: 90,      /* 여름 냉방 가동일수 (일) */
        EUI_COOL: 0.010,    /* 냉방 원단위 kWh/m²·(℃·일) — 아래 출처 참고 */
        FLOOR_RATE: 0.35,   /* 행정구역 중 시가화(건축) 대상 면적 비율 */
        UHI_REF: 2.5,       /* 서울 관측 열섬강도 기준값 (℃) */
        MORT: 0.13,         /* 폭염 1일당 초과사망 0.13명 / 10만명 (문헌 근사) */

        TREE_WON: 300000,   /* 교목 1주 식재비 (원) */
        TREE_PER_HA: 400,   /* 1 ha 당 식재 주수 (그루) */
        PAVE_WON: 12000,    /* 차열(고반사) 포장 단가 (원/m²) */
        ROOF_WON: 180000,   /* 옥상녹화 단가 (원/m²) */

        GRID: 24,           /* 3D 격자 한 변의 셀 수 */
        DLAT: 0.004         /* 격자 간격(위도, °) ≈ 444 m */
      };

      /* 열섬강도의 24시간 분포(정규화) — 야간에 최대, 오후에 최소 */
      const DIURNAL_RAW = [1.30,1.36,1.40,1.42,1.40,1.32,1.12,0.86,0.62,0.48,0.40,0.35,
                           0.33,0.32,0.34,0.41,0.54,0.70,0.87,1.01,1.11,1.18,1.23,1.28];
      const DIURNAL = (function () {
        const m = U.mean(DIURNAL_RAW);
        return DIURNAL_RAW.map(function (v) { return v / m; });
      })();

      /* 도시별 "대책 이전" 기본값 — 데이터의 녹지율·인구밀도에서 유도 */
      function baseOf(name) {
        const c = D.getCity(name);
        const dens = c.pop / c.areaKm2;                       /* 인구밀도 (명/km²) */
        return {
          city: c,
          tree:  U.clamp(Math.round(c.greenPct * 0.55), 0, 50),   /* 녹지 중 수목 55% */
          grass: U.clamp(Math.round(c.greenPct * 0.45), 0, 40),   /* 녹지 중 초지 45% */
          water: c.coastal ? 4 : 1,                                /* 수변공간 비율 */
          far:   U.clamp(Math.round(dens / 52), 100, 1200),        /* 용적률 대리지표 */
          qf:    U.clamp(Math.round(18 + c.imperv * 0.95), 10, 120)/* 인공열 W/m² */
        };
      }

      /* 조작 패널이 바꾸는 값 */
      const P = Object.assign({ name: '서울', coolPave: 0, greenRoof: 0, wind: 1.6 }, baseOf('서울'));

      /* ================================================================
         2. 순수 계산 (DOM·3D 를 만지지 않음)
      ================================================================ */
      /* 2-1. 표면 구성 → [면적비, 알베도, 증발산효율] 7종
         불투수면 = 100 − 수목 − 초지 − 수변. 그중 도로 55% / 지붕 45% 로 나눈 뒤
         도로의 일부는 차열포장, 지붕의 일부는 옥상녹화로 대체한다. */
      function surfaceMix(p) {
        const tree = p.tree / 100, grass = p.grass / 100, water = p.water / 100;
        const imperv = Math.max(0, 1 - tree - grass - water);
        const road = imperv * K.ROAD_SHARE, roof = imperv * K.ROOF_SHARE;
        const cool = road * (p.coolPave / 100), gr = roof * (p.greenRoof / 100);
        return [
          [tree,        SF.tree.albedo,     SF.tree.et],
          [grass,       SF.grass.albedo,    SF.grass.et],
          [water,       SF.water.albedo,    SF.water.et],
          [cool,        SF.coolRoof.albedo, SF.coolRoof.et],
          [road - cool, SF.asphalt.albedo,  SF.asphalt.et],
          [gr,          SF.grass.albedo,    SF.grass.et * K.GR_ET],
          [roof - gr,   SF.concrete.albedo, SF.concrete.et]
        ];
      }

      /* 2-2. 열섬강도 계산 (경험식) */
      function uhiOf(p) {
        let alpha = 0, et = 0;
        surfaceMix(p).forEach(function (s) { alpha += s[0] * s[1]; et += s[0] * s[2]; });
        const Rn = K.S_DOWN * (1 - alpha);                     /* 순복사 흡수 W/m² */
        const LE = et * Rn;                                    /* 증발산 잠열속 W/m² */
        const num = K.C1 * Rn + K.C2 * p.qf - K.C3 * LE * K.LAMBDA;
        const den = K.RHO_CP * Math.max(0.3, p.wind) * K.C4;   /* 환기에 의한 희석 */
        const canyon = K.C5 * Math.log(1 + p.far / 100);       /* 도시협곡 축열 */
        return { alpha: alpha, et: et, Rn: Rn, LE: LE, uhi: num / den + canyon };
      }

      /* 2-3. 전체 지표 */
      function compute(p) {
        const b = baseOf(p.name), city = b.city;
        const cur  = uhiOf(p);
        /* 대책을 모두 되돌린 "기준(대책 이전)" 상태 — 바람·용적률은 사용자가 고른 값 그대로 */
        const zero = Object.assign({}, p, {
          tree: b.tree, grass: b.grass, water: b.water, coolPave: 0, greenRoof: 0, qf: b.qf
        });
        const base = uhiOf(zero);

        /* ⑤ 대책별 기여도 = 그 대책만 되돌렸을 때의 UHI − 현재 UHI */
        const cfList = [
          { n:'수목 피복',  key:'tree',      v:b.tree,  c:'#166534' },
          { n:'초지·공원',  key:'grass',     v:b.grass, c:'#65a30d' },
          { n:'차열포장',   key:'coolPave',  v:0,       c:'#94a3b8' },
          { n:'옥상녹화',   key:'greenRoof', v:0,       c:'#4d7c0f' },
          { n:'수변공간',   key:'water',     v:b.water, c:'#0ea5e9' },
          { n:'인공열 저감', key:'qf',       v:b.qf,    c:'#fb923c' }
        ];
        const contrib = cfList.map(function (it) {
          const q = Object.assign({}, p); q[it.key] = it.v;
          return { n: it.n, c: it.c, d: uhiOf(q).uhi - cur.uhi };
        });

        /* 냉방에너지 : 유효 CDD = 기준 CDD + UHI × 냉방일수. 미수록 도시는 380 ℃·일 가정 */
        const dd = D.cities.degreeDays[city.name] || { cdd: 380, hdd: 2500 };
        const floorM2 = city.areaKm2 * 1e6 * K.FLOOR_RATE * (p.far / 100);   /* 총 연면적 m² */
        const cddNow  = dd.cdd + cur.uhi  * K.COOL_DAYS;
        const cddBase = dd.cdd + base.uhi * K.COOL_DAYS;
        const kwhNow  = floorM2 * K.EUI_COOL * cddNow;          /* 연간 냉방전력 kWh */
        const kwhBase = floorM2 * K.EUI_COOL * cddBase;
        const co2Now  = kwhNow * D.factors.elec.v / 1000;       /* ⑦ tCO₂/년 */

        /* ⑧ 폭염일수 · 열관련 초과사망 */
        /* 지수식이라 무풍 같은 극단 조건에서 발산 → 여름철 길이(90일)로 상한을 둔다 */
        const hd0  = D.climate.obsKorea.heatDays;               /* 관측 폭염일수 11일 */
        const hdOf = function (u) { return Math.min(K.COOL_DAYS, hd0 * Math.exp(0.42 * (u - K.UHI_REF))); };
        const hdNow = hdOf(cur.uhi), hdBase = hdOf(base.uhi);
        const death  = city.pop * hdNow * K.MORT / 1e5;

        /* 대책 사업비 (신규 수목 식재 + 차열포장 + 옥상녹화) */
        const areaM2 = city.areaKm2 * 1e6;
        const impF   = Math.max(0, 1 - (p.tree + p.grass + p.water) / 100);
        const newTreeHa = Math.max(0, p.tree - b.tree) / 100 * city.areaKm2 * 100;
        const cost = newTreeHa * K.TREE_PER_HA * K.TREE_WON
                   + areaM2 * impF * K.ROAD_SHARE * (p.coolPave / 100) * K.PAVE_WON
                   + areaM2 * impF * K.ROOF_SHARE * (p.greenRoof / 100) * K.ROOF_WON;

        /* 전력절감액 → 단순 회수기간 */
        const saveWon = Math.max(0, kwhBase - kwhNow) * D.econ.fuelPrice.elecKwh;
        const payback = saveWon > 0 ? cost / saveWon : Infinity;

        return {
          city: city, cur: cur, base: base, contrib: contrib, cut: base.uhi - cur.uhi,
          floorM2: floorM2, cddNow: cddNow, kwhNow: kwhNow, kwhBase: kwhBase, co2Now: co2Now,
          hdNow: hdNow, hdBase: hdBase, death: death, cost: cost, saveWon: saveWon, payback: payback
        };
      }

      /* ================================================================
         3. 3D 구축 — deck.gl 격자 도시 (배경지도 없음)
      ================================================================ */
      const TEMP_SCALE = U.scale(['#1d4ed8', '#22d3ee', '#a3e635', '#fbbf24', '#f97316', '#dc2626']);
      function rgb(hex) {
        const c = hex.replace('#', '');
        return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
      }

      let deckInst = null, cells = [], pool = [], canvas = null;

      /* 도시 중심 주변 24×24 격자 — 시드 고정 난수라 매번 같은 모양 */
      function buildCells(city) {
        const rnd = U.rng(Math.round(city.lat * 1000 + city.lon * 10));
        const dLon = K.DLAT / Math.cos(city.lat * Math.PI / 180);   /* 정사각형 셀 보정 */
        const half = (K.GRID - 1) / 2;
        cells = []; pool = [];
        for (let i = 0; i < K.GRID; i++) {
          for (let j = 0; j < K.GRID; j++) {
            const dx = (i - half) / half, dy = (j - half) / half;
            const dist = Math.hypot(dx, dy);
            const cell = {
              lon: city.lon + dx * dLon * half,          /* 격자 중심 경도 */
              lat: city.lat + dy * K.DLAT * half,        /* 격자 중심 위도 */
              core: U.clamp(1 - dist / 1.25, 0, 1),      /* 도심 근접도 0~1 */
              g: 0,                                      /* 국지 녹지율(갱신 시 채움) */
              j1: 0.8 + rnd() * 0.45,                    /* 건물밀도 변이 */
              j2: 0.6 + rnd() * 0.8                      /* 녹지 변이 */
            };
            cells.push(cell);
            for (let k = 0; k < 3; k++) {                /* 수목 후보점(등수로 필터) */
              pool.push({ lon: cell.lon + (rnd() - .5) * dLon * .8,
                          lat: cell.lat + (rnd() - .5) * K.DLAT * .8,
                          cell: cell, rank: (k + rnd()) / 3 });
            }
          }
        }
      }

      /* 셀별 국지값 계산 → deck 레이어 생성 (레이어는 매번 새로 만든다) */
      function makeLayers(res) {
        const p = P, gFrac = (p.tree + p.grass) / 100;
        const anchor = Math.max(1.5, res.base.uhi * 1.3);   /* 색상 스케일 상한 */
        const cols = cells.map(function (c) {
          const localFar   = p.far * (0.35 + 1.15 * c.core) * c.j1;
          const localGreen = U.clamp(gFrac * (0.5 + 1.3 * (1 - c.core)) * c.j2, 0, 1);
          const localUhi   = Math.max(0, res.cur.uhi * (0.45 + 0.9 * c.core) * (1 - 0.55 * (localGreen - gFrac)));
          c.g = localGreen;
          return {
            p: [c.lon, c.lat],
            h: localFar * 0.066,                            /* 건물높이 m = 층수×3.3 (건폐율 50%) */
            t: localUhi,
            col: rgb(TEMP_SCALE(localUhi / anchor)).concat([225])
          };
        });
        const trees = pool.filter(function (q) { return q.rank < q.cell.g; })
                          .map(function (q) { return { p: [q.lon, q.lat] }; });

        const L = [];
        L.push(new deck.ColumnLayer({
          id: 'uh-cols', data: cols, diskResolution: 4, radius: 195, extruded: true,
          elevationScale: 9, getPosition: function (d) { return d.p; },
          getElevation: function (d) { return d.h; },
          getFillColor: function (d) { return d.col; },
          pickable: false, material: { ambient: 0.45, diffuse: 0.7, shininess: 24 }
        }));
        L.push(new deck.ScatterplotLayer({
          id: 'uh-trees', data: trees, radiusUnits: 'meters', radiusMinPixels: 1.5,
          getPosition: function (d) { return d.p; },
          getRadius: 34, getFillColor: [46, 160, 86, 205], stroked: false
        }));
        return L;
      }

      async function build3D() {
        await ctx.load('deck');
        if (typeof deck === 'undefined' || !deck.Deck || !deck.ColumnLayer || !deck.ScatterplotLayer) {
          throw new Error('deck.gl 8 의 Deck/ColumnLayer 를 찾을 수 없습니다');
        }
        canvas = document.createElement('canvas');
        canvas.style.cssText = 'position:absolute;left:0;top:0;width:100%;height:100%;display:block';
        ctx.stage.appendChild(canvas);
        deckInst = new deck.Deck({
          canvas: canvas, width: '100%', height: '100%',
          initialViewState: viewOf(D.getCity(P.name)),
          controller: true, layers: [],
          glOptions: { preserveDrawingBuffer: true },
          parameters: { clearColor: [0.027, 0.039, 0.078, 1] }
        });
        ctx.registerSnapshot(function () {
          try { deckInst.redraw('snapshot'); } catch (e) { console.warn('deck 재렌더 실패', e); }
          return canvas.toDataURL('image/png');
        });
        ctx.onDispose(function () {
          try { if (deckInst) deckInst.finalize(); } catch (e) { console.warn('deck 해제 실패', e); }
          deckInst = null;
        });
      }
      function viewOf(city) {
        return { longitude: city.lon, latitude: city.lat, zoom: 13, pitch: 52, bearing: 20 };
      }

      /* ================================================================
         4. KPI · 차트 · 갱신
      ================================================================ */
      const kUhi   = ctx.ui.kpi(ctx.kpis, { label: '열섬 강도', unit: '℃', tone: 'bad', bar: 0 });
      const kCut   = ctx.ui.kpi(ctx.kpis, { label: '저감 효과', unit: '℃', tone: 'ok', bar: 0 });
      const kElec  = ctx.ui.kpi(ctx.kpis, { label: '냉방 전력', unit: 'GWh/년', tone: 'accent', bar: 0 });
      const kCo2   = ctx.ui.kpi(ctx.kpis, { label: '냉방 CO₂', unit: 'tCO₂/년', tone: 'mid', bar: 0 });
      const kHeat  = ctx.ui.kpi(ctx.kpis, { label: '폭염일수', unit: '일/년', tone: 'bad', bar: 0 });
      const kCost  = ctx.ui.kpi(ctx.kpis, { label: '대책 사업비', unit: '', tone: '', bar: 0 });

      const boxBar  = ctx.auxBox({ title: '🌡️ 대책별 기온 저감 기여',
        note: '각 대책만 "대책 이전" 값으로 되돌렸을 때 열섬강도가 얼마나 되돌아가는지(℃)입니다. 상호작용 때문에 합계는 총 저감량과 조금 다릅니다.' });
      const boxDay  = ctx.auxBox({ title: '🕒 도심−교외 일중 기온차 (24시간)',
        note: '열섬은 낮보다 새벽에 가장 커집니다. 낮에 데워진 아스팔트·콘크리트가 밤에 열을 내놓기 때문입니다.' });

      const GRIDC = 'rgba(255,255,255,.07)';
      const barChart = await ctx.chart(boxBar, {
        type: 'bar',
        data: { labels: [], datasets: [{ label: '기온 저감 (℃)', data: [], backgroundColor: [], borderRadius: 4 }] },
        options: { indexAxis: 'y', maintainAspectRatio: false, plugins: { legend: { display: false } },
          scales: { x: { title: { display: true, text: '℃ 저감' }, grid: { color: GRIDC } },
                    y: { grid: { display: false } } } }
      });
      const dayChart = await ctx.chart(boxDay, {
        type: 'line',
        data: { labels: U.range(24).map(function (h) { return h + '시'; }), datasets: [
          { label: '대책 이전', data: [], borderColor: '#f87171', borderDash: [5, 4],
            tension: .35, pointRadius: 0, fill: false },
          { label: '대책 이후', data: [], borderColor: '#3ddc97', backgroundColor: 'rgba(61,220,151,.18)',
            tension: .35, pointRadius: 0, fill: true } ] },
        options: { maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } },
          scales: { y: { title: { display: true, text: '기온차 ℃' }, beginAtZero: true, grid: { color: GRIDC } },
                    x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } } } }
      });

      let last = null;
      function render(res) {
        last = res;
        const uhi = res.cur.uhi, cut = res.cut;

        kUhi.set(U.fmt(uhi, 2), { sub: '기준 ' + U.fmt(res.base.uhi, 2) + '℃ · 야간 최대 ' +
          U.fmt(uhi * Math.max.apply(null, DIURNAL), 2) + '℃',
          tone: uhi < 1.2 ? 'ok' : (uhi < 2.0 ? 'mid' : 'bad'), bar: U.clamp(uhi / 4, 0, 1) });
        kCut.set(U.fmt(cut, 2), { sub: '유효 알베도 ' + U.fmt(res.cur.alpha, 3) + ' · 증발산 ' + U.fmt(res.cur.et, 2),
          tone: cut > 0.5 ? 'ok' : (cut > 0.15 ? 'mid' : ''), bar: U.clamp(cut / 1.5, 0, 1) });
        kElec.set(U.fmt(res.kwhNow / 1e6, 0), { sub: '연면적 ' + U.fmtKR(res.floorM2) + ' m² · 유효CDD ' +
          U.fmt(res.cddNow, 0) + '℃·일', tone: 'accent', bar: U.clamp(res.kwhNow / res.kwhBase, 0, 1) });
        kCo2.set(U.fmt(res.co2Now, 0), { sub: '절감 ' + U.fmt((res.kwhBase - res.kwhNow) * D.factors.elec.v / 1000, 0) +
          ' tCO₂ (전력계수 ' + D.factors.elec.v + ')', tone: 'mid', bar: U.clamp(res.co2Now / 2e6, 0, 1) });
        kHeat.set(U.fmt(res.hdNow, 1), { sub: '열관련 초과사망 약 ' + U.fmt(res.death, 0) + '명/년 (기준 ' +
          U.fmt(res.hdBase, 1) + '일)', tone: res.hdNow < 10 ? 'ok' : (res.hdNow < 18 ? 'mid' : 'bad'),
          bar: U.clamp(res.hdNow / 40, 0, 1) });
        kCost.set(U.won(res.cost), { sub: res.saveWon > 0
            ? '전기요금 절감 ' + U.won(res.saveWon) + '/년 · 회수 ' + (isFinite(res.payback) ? U.fmt(res.payback, 0) + '년' : '—')
            : '대책을 올리면 사업비가 계산됩니다',
          tone: '', bar: U.clamp(res.cost / 2e13, 0, 1) });

        /* 보조 차트 */
        barChart.data.labels = res.contrib.map(function (c) { return c.n; });
        barChart.data.datasets[0].data = res.contrib.map(function (c) { return +c.d.toFixed(3); });
        barChart.data.datasets[0].backgroundColor = res.contrib.map(function (c) { return c.c; });
        barChart.update('none');

        dayChart.data.datasets[0].data = DIURNAL.map(function (k) { return +(res.base.uhi * k).toFixed(2); });
        dayChart.data.datasets[1].data = DIURNAL.map(function (k) { return +(res.cur.uhi * k).toFixed(2); });
        dayChart.update('none');

        /* 3D 갱신 — 슬라이더를 움직이면 기둥 높이·색이 함께 바뀝니다 */
        if (deckInst) { try { deckInst.setProps({ layers: makeLayers(res) }); } catch (e) { console.warn('deck 갱신 실패', e); } }

        ctx.setStatus('열섬강도 ' + U.fmt(uhi, 2) + '℃ (기준 ' + U.fmt(res.base.uhi, 2) + '℃ 대비 ' +
          (cut >= 0 ? '−' : '+') + U.fmt(Math.abs(cut), 2) + '℃) · 유효 알베도 ' + U.fmt(res.cur.alpha, 2) +
          ' · 풍속 ' + U.fmt(P.wind, 1) + ' m/s');
      }

      const refresh = U.raf(function () { render(compute(P)); });

      /* ================================================================
         5. 조작 패널
      ================================================================ */
      const gCity = ctx.ui.group(ctx.controls, '📍 대상 도시');
      const selCity = ctx.ui.select(gCity, {
        label: '도시', value: P.name,
        options: CITIES.map(function (c) { return { v: c.name, t: c.name + ' (녹지 ' + c.greenPct + '%)' }; }),
        help: '도시를 바꾸면 녹지율·인구밀도에 맞춘 기본값으로 되돌아갑니다.',
        onChange: function (v) { P.name = v; applyPreset('now', true); }
      });

      const gGreen = ctx.ui.group(ctx.controls, '🌳 녹지 대책');
      const sTree = ctx.ui.slider(gGreen, { label: '수목 피복률', min: 0, max: 50, step: 1, value: P.tree, unit: '%',
        help: '가로수·도시숲이 덮는 면적 비율(%). 그늘과 증발산(잎에서 수분이 날아가며 열을 흡수)으로 식힙니다.',
        onChange: function (v) { P.tree = v; refresh(); } });
      const sGrass = ctx.ui.slider(gGreen, { label: '초지·공원 비율', min: 0, max: 40, step: 1, value: P.grass, unit: '%',
        help: '잔디·공원 면적 비율(%). 수목보다 증발산은 작지만 알베도(반사율)가 높습니다.',
        onChange: function (v) { P.grass = v; refresh(); } });
      const sWater = ctx.ui.slider(gGreen, { label: '수변공간 비율', min: 0, max: 10, step: 0.5, value: P.water, unit: '%',
        help: '하천·연못 면적 비율(%). 증발산 효과가 가장 큽니다(예: 청계천).',
        onChange: function (v) { P.water = v; refresh(); } });

      const gSurf = ctx.ui.group(ctx.controls, '🏗️ 표면 대책');
      const sPave = ctx.ui.slider(gSurf, { label: '차열(고반사) 포장 비율', min: 0, max: 100, step: 5, value: P.coolPave, unit: '%',
        help: '도로·주차장 포장면 중 밝은 차열도장으로 바꾼 비율(%). 알베도 0.10 → 0.65.',
        onChange: function (v) { P.coolPave = v; refresh(); } });
      const sRoof = ctx.ui.slider(gSurf, { label: '옥상녹화율', min: 0, max: 100, step: 5, value: P.greenRoof, unit: '%',
        help: '건물 지붕 중 녹화한 비율(%). 토심이 얕아 증발산은 초지의 70%로 가정합니다.',
        onChange: function (v) { P.greenRoof = v; refresh(); } });

      const gCityForm = ctx.ui.group(ctx.controls, '🌆 도시 형태 · 기상');
      const sFar = ctx.ui.slider(gCityForm, { label: '건물 밀도(용적률)', min: 100, max: 1200, step: 25, value: P.far, unit: '%',
        help: '대지면적 대비 건물 연면적 비율(%). 높으면 3D 기둥이 높아지고, 도시협곡이 열을 가둡니다.',
        onChange: function (v) { P.far = v; refresh(); } });
      const sQf = ctx.ui.slider(gCityForm, { label: '인공열 배출', min: 10, max: 120, step: 2, value: P.qf, unit: 'W/m²',
        help: '자동차·에어컨 실외기·공장이 내뿜는 열(W/m²). 도심은 60~100 수준입니다.',
        onChange: function (v) { P.qf = v; refresh(); } });
      const sWind = ctx.ui.slider(gCityForm, { label: '풍속', min: 0.5, max: 5, step: 0.1, value: P.wind, unit: 'm/s',
        fmt: function (v) { return U.fmt(v, 1); },
        help: '도심 지표 풍속(m/s). 바람이 약할수록 열이 씻겨나가지 않아 열섬이 커집니다.',
        onChange: function (v) { P.wind = v; refresh(); } });

      /* 프리셋 — 'now'(현재) / 'mid'(중간 대책) / 'max'(적극 대책) */
      function applyPreset(kind, rebuild) {
        const b = baseOf(P.name);
        P.tree = b.tree; P.grass = b.grass; P.water = b.water; P.far = b.far; P.qf = b.qf;
        P.coolPave = 0; P.greenRoof = 0;
        if (kind === 'mid') {
          P.tree = U.clamp(b.tree + 8, 0, 50); P.grass = U.clamp(b.grass + 5, 0, 40);
          P.water = U.clamp(b.water + 2, 0, 10); P.coolPave = 35; P.greenRoof = 25;
          P.qf = U.clamp(Math.round(b.qf * 0.85), 10, 120);
        } else if (kind === 'max') {
          P.tree = U.clamp(b.tree + 22, 0, 50); P.grass = U.clamp(b.grass + 14, 0, 40);
          P.water = U.clamp(b.water + 5, 0, 10); P.coolPave = 80; P.greenRoof = 70;
          P.qf = U.clamp(Math.round(b.qf * 0.65), 10, 120);
        }
        sTree.set(P.tree, true); sGrass.set(P.grass, true); sWater.set(P.water, true);
        sPave.set(P.coolPave, true); sRoof.set(P.greenRoof, true);
        sFar.set(P.far, true); sQf.set(P.qf, true); sWind.set(P.wind, true);
        if (rebuild) {
          buildCells(D.getCity(P.name));
          if (deckInst) { try { deckInst.setProps({ initialViewState: viewOf(D.getCity(P.name)) }); } catch (e) { console.warn('시점 이동 실패', e); } }
        }
        refresh();
      }

      ctx.ui.buttonRow(ctx.ui.group(ctx.controls, '🎯 프리셋'), [
        { label: '현재',      onClick: function () { applyPreset('now'); ctx.notify('대책 이전 상태로 되돌렸습니다'); } },
        { label: '중간 대책', onClick: function () { applyPreset('mid'); ctx.notify('중간 수준 대책을 적용했습니다'); } },
        { label: '적극 대책', variant: 'accent', onClick: function () { applyPreset('max'); ctx.notify('적극 대책을 적용했습니다'); } }
      ]);
      ctx.ui.legend(ctx.controls, [
        { c: '#1d4ed8', t: '시원함' }, { c: '#a3e635', t: '보통' },
        { c: '#f97316', t: '더움' }, { c: '#dc2626', t: '매우 더움' }, { c: '#2ea056', t: '수목' }
      ]);

      /* ================================================================
         6. 계산식 탭
      ================================================================ */
      ctx.ui.formula(ctx.info, {
        title: '① 표면 구성 → 알베도 · 증발산 · 순복사',
        desc: '도시 표면을 7가지로 나누고 면적비로 가중평균합니다. 불투수면 = 100 − 수목 − 초지 − 수변이며, 그중 55%는 도로(차열포장 대상), 45%는 지붕(옥상녹화 대상)으로 봅니다. 여름 정오 하향 단파복사 S↓ = 850 W/m² 중 반사되지 않은 몫이 지표를 데우고, 그 일부는 증발산 잠열로 빠져나갑니다.',
        eq: ['α_eff = Σ ( 면적비ᵢ × albedoᵢ )', 'ET_eff = Σ ( 면적비ᵢ × etᵢ )',
             'R_n = S↓ × ( 1 − α_eff )', 'LE = ET_eff × R_n'],
        list: ['알베도 = 표면이 태양빛을 되쏘는 비율(0~1). 클수록 덜 데워집니다',
               'et = 증발산 효율(0~1). 물이 증발하며 열을 가져갑니다',
               '아스팔트 0.10 · 콘크리트 0.30 · 차열도장 0.65 · 초지 0.23 · 수목 0.18 · 수면 0.07',
               'R_n : 지표가 흡수하는 순복사 (W/m²) · LE : 잠열속 (W/m²) — 기온을 올리지 않고 빠져나가는 열']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 열섬 강도 (경험식)',
        desc: '흡수 복사와 인공열이 기온을 올리고, 증발산과 바람이 내립니다. 마지막 항은 건물이 빽빽할 때 열이 갇히는 "도시협곡" 효과입니다.',
        eq: ['UHI = ( c₁·R_n + c₂·Q_F − c₃·LE·λ ) / ( ρ·cp·U·c₄ ) + c₅·ln( 1 + 용적률/100 )',
             'c₁=0.0022  c₂=0.0085  c₃=0.0016  c₄=1.0  c₅=0.28  λ=1  ρ·cp=0.5584'],
        list: ['Q_F : 인공열 배출 (W/m²)', 'U : 지표 풍속 (m/s) — 분모에 있어 바람이 강하면 열섬이 작아집니다',
               'ρ·cp : 혼합층 열용량 ρ·cp·h/Δt 를 하나로 흡수한 <b>정규화 값</b>',
               '⚠️ c₁~c₅ 와 ρ·cp 는 물리 상수가 아니라 <b>서울 기본 조건에서 관측 열섬강도 약 2.5℃가 재현되도록 맞춘 캘리브레이션 값</b>입니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 대책별 기여도 (반사실 분해)',
        desc: '대책 하나만 원래 값으로 되돌려 다시 계산하고, 현재 값과의 차이를 그 대책의 몫으로 봅니다. 기준(대책 이전) 상태는 그 도시의 녹지·수변 기본값 + 차열포장 0% + 옥상녹화 0% + 인공열 기본값이며, 풍속·용적률은 사용자가 고른 값을 그대로 씁니다.',
        eq: ['기여도ᵏ = UHI( 대책 k 를 되돌린 상태 ) − UHI( 현재 )',
             '총 저감 효과 = UHI( 기준 ) − UHI( 현재 )'],
        list: ['대책 6개(수목·초지·차열포장·옥상녹화·수변·인공열 저감)를 각각 분해합니다',
               '대책들이 서로 영향을 주므로(예: 녹지가 늘면 포장면이 줄어듦) 기여도 합계는 총 저감량과 정확히 같지 않습니다',
               '풍속·용적률은 "대책"이 아니라 조건이므로 기준과 현재에 똑같이 적용됩니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 냉방에너지 · CO₂',
        desc: '열섬은 냉방도일(CDD)을 늘려 전기 사용을 키웁니다. 연면적은 행정구역 면적의 35%(시가화 대상)에 용적률을 곱해 추정합니다.',
        eq: ['유효 CDD = CDD_기준 + UHI × 90일',
             'A_floor = 면적(m²) × 0.35 × 용적률/100',
             'E_cool = A_floor × 0.010 kWh/m²·(℃·일) × 유효CDD',
             'CO₂ = E_cool × 0.459 kgCO₂/kWh'],
        list: ['CDD : 냉방도일(기준 24℃). 기상청 평년값 근사',
               '냉방 원단위 0.010 : 서울(연면적 약 6.3억 m², 유효CDD 약 565℃·일)에서 연 3,500~3,700 GWh 가 나오도록 맞춘 값']
      });
      ctx.ui.formula(ctx.info, {
        title: '⑤ 폭염일수 · 건강 · 사업비',
        desc: '폭염일수는 기온 상승에 지수적으로 반응합니다. 관측 폭염일수 11일에는 이미 현재 열섬(약 2.5℃)이 반영돼 있으므로 <b>기준 대비 변화분</b>에 지수식을 적용합니다.',
        eq: ['폭염일수 = min( 90일 , 11일 × exp( 0.42 × ( UHI − 2.5 ) ) )',
             '초과사망 = 인구 × 폭염일수 × 0.13 / 100,000',
             '사업비 = 신규수목(ha)×400주×30만원 + 차열포장 m²×12,000원 + 옥상녹화 m²×180,000원',
             '회수기간 = 사업비 ÷ ( 절감 kWh × 150원/kWh )'],
        list: ['지수식이라 무풍(0.5 m/s)처럼 극단적인 조건에서는 값이 발산하므로 여름철 길이 90일로 상한을 두었습니다',
               '0.13명/10만명·일 : 폭염 1일당 초과사망 문헌 근사값',
               '초지·수변 조성비는 단가 변동이 커서 사업비에서 제외했습니다',
               '회수기간은 전기요금 절감만 본 값입니다. 건강피해 감소·쾌적성 향상 편익은 빠져 있어 실제보다 길게 나옵니다']
      });
      ctx.ui.note(ctx.info,
        '⚠️ 이 시뮬레이터는 <b>교육용 단순화 모델</b>입니다. 실제 열섬은 바람길·건물 배치·토양 수분·구름에 따라 크게 달라지며, ' +
        '정확한 평가는 중규모 기상모델(WRF-UCM 등)이나 CFD 해석이 필요합니다. 사업비·회수기간은 모두 가정 단가에 기반한 개략값입니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>도시 녹지율·불투수면율·인구·면적</b>: data.js <code>cities.list</code> (행정안전부·국토교통 통계 근사값)',
        '<b>표면 알베도·증발산</b>: data.js <code>cities.surfaces</code> (문헌 범위 중앙값)',
        '<b>냉방도일 CDD</b>: data.js <code>cities.degreeDays</code> (기상청 평년값 근사, 기준 24℃). 미수록 도시는 380℃·일 가정',
        '<b>전력 배출계수 0.459 kgCO₂/kWh</b>: data.js <code>factors.elec</code> (국가 전력배출계수 근사)',
        '<b>전기요금 150원/kWh</b>: data.js <code>econ.fuelPrice.elecKwh</code>',
        '<b>폭염일수 11일</b>: data.js <code>climate.obsKorea.heatDays</code> (기상청 평년 근사)',
        '<b>S↓ 850 W/m²</b>: 한여름 정오 맑은 날 수평면 전일사 대표값',
        '<b>UHI 식·계수</b>: 지표 에너지수지를 단순화한 자체 경험식 — 서울 관측 열섬강도 약 2.5℃ 기준 캘리브레이션'
      ]);

      /* ================================================================
         7. CSV 내보내기
      ================================================================ */
      ctx.registerExport(function () {
        const r = last || compute(P);
        const rows = [['구분', '항목', '값', '단위']];
        [['도시', r.city.name, ''], ['수목 피복률', P.tree, '%'], ['초지·공원 비율', P.grass, '%'],
         ['수변공간 비율', P.water, '%'], ['차열포장 비율', P.coolPave, '%'], ['옥상녹화율', P.greenRoof, '%'],
         ['용적률', P.far, '%'], ['인공열', P.qf, 'W/m²'], ['풍속', P.wind, 'm/s']
        ].forEach(function (x) { rows.push(['설정', x[0], x[1], x[2]]); });
        [['유효 알베도', r.cur.alpha.toFixed(4), '-'], ['유효 증발산', r.cur.et.toFixed(4), '-'],
         ['순복사 R_n', r.cur.Rn.toFixed(1), 'W/m²'], ['잠열속 LE', r.cur.LE.toFixed(1), 'W/m²'],
         ['열섬강도(대책 이전)', r.base.uhi.toFixed(3), '℃'], ['열섬강도(대책 이후)', r.cur.uhi.toFixed(3), '℃'],
         ['저감 효과', r.cut.toFixed(3), '℃'], ['유효 CDD', r.cddNow.toFixed(0), '℃·일'],
         ['냉방 전력', (r.kwhNow / 1e6).toFixed(1), 'GWh/년'], ['냉방 CO2', r.co2Now.toFixed(0), 'tCO2/년'],
         ['폭염일수', r.hdNow.toFixed(1), '일/년'], ['열관련 초과사망', r.death.toFixed(0), '명/년'],
         ['대책 사업비', Math.round(r.cost), '원'], ['연간 전기요금 절감', Math.round(r.saveWon), '원/년'],
         ['단순 회수기간', isFinite(r.payback) ? r.payback.toFixed(1) : '', '년']
        ].forEach(function (x) { rows.push(['결과', x[0], x[1], x[2]]); });
        r.contrib.forEach(function (c) { rows.push(['기여도', c.n, c.d.toFixed(3), '℃']); });
        rows.push([]);
        rows.push(['일중 프로파일', '시각', '대책 이전(℃)', '대책 이후(℃)']);
        DIURNAL.forEach(function (k, h) {
          rows.push(['일중 프로파일', h + '시', (r.base.uhi * k).toFixed(2), (r.cur.uhi * k).toFixed(2)]);
        });
        return rows;
      });

      /* ================================================================
         8. 시작
      ================================================================ */
      buildCells(D.getCity(P.name));
      try {
        await build3D();
      } catch (e) {
        console.warn('deck.gl 초기화 실패', e);
        ctx.stageError('3D 도시 격자를 표시할 수 없습니다.<br><small style="opacity:.7">' +
          (e && e.message ? e.message : e) + '</small><br>계산 결과와 보조 차트는 정상 동작합니다.');
      }
      render(compute(P));   /* 첫 화면은 즉시 그린다(빈 화면 방지) */
    }
  });
})(window.ClimateSim);
