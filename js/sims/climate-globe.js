/* =====================================================================
   지구 기후 시나리오 뷰어 — 국가별 배출 · SSP 경로 · 탄소예산 소진
   사용 라이브러리: Globe.gl(three.js 내장), Chart.js 4
   핵심 계산식
     Cum(t) = Σ_{2020}^{t} E(τ)                      … 누적 CO₂ (GtCO₂)
     ΔT(t)  = 1.1 + Cum(t) × TCRE / 1000             … 기온 상승 (℃)
     소진연도 = min{ t : Cum(t) ≥ 잔여 탄소예산 }
===================================================================== */
(function (CS) {
  'use strict';

  /* ── 0. 모듈 상수 ─────────────────────────────────────────────── */
  const Y0 = 2020, Y1 = 2100;                 /* 계산 구간(년) */
  const NY = Y1 - Y0 + 1;                     /* 81개 연도 */
  const TEX = 'https://cdn.jsdelivr.net/npm/three-globe/example/img/earth-dark.jpg';
  /* 산업화 이후(1850~2019) 전지구 누적 CO₂ 배출량 근사값 (GtCO₂) */
  const HIST = 2400;

  /* SSP 시나리오별 전지구 CO₂ 배출 앵커점 (10년 간격, GtCO₂/년)
     — 네 경로 모두 2020년 41 GtCO₂ 에서 출발합니다. */
  const ANCHOR = {
    'SSP1-2.6': [41, 33, 18,  0, -2.0, -3.5, -4.3, -4.8, -5.0],
    'SSP2-4.5': [41, 42, 40, 35, 31,   28,   25,   22,   20  ],
    'SSP3-7.0': [41, 45, 50, 54, 58,   61,   63,   64,   65  ],
    'SSP5-8.5': [41, 48, 56, 64, 71,   76,   80,   83,   85  ]
  };
  const AX = [2020, 2030, 2040, 2050, 2060, 2070, 2080, 2090, 2100];

  /* 단조 3차 에르미트 보간(Fritsch–Carlson).
     앵커점 사이를 부드럽게 이으면서 위아래로 튀지 않는(overshoot 없는) 보간법입니다. */
  function monotone(xs, ys) {
    const n = xs.length, dx = [], m = [], t = [];
    for (let i = 0; i < n - 1; i++) { dx[i] = xs[i + 1] - xs[i]; m[i] = (ys[i + 1] - ys[i]) / dx[i]; }
    t[0] = m[0];
    for (let i = 1; i < n - 1; i++) {
      if (m[i - 1] * m[i] <= 0) t[i] = 0;
      else {
        const w1 = 2 * dx[i] + dx[i - 1], w2 = dx[i] + 2 * dx[i - 1];
        t[i] = (w1 + w2) / (w1 / m[i - 1] + w2 / m[i]);      /* 가중 조화평균 */
      }
    }
    t[n - 1] = m[n - 2];
    return function (x) {
      if (x <= xs[0]) return ys[0];
      if (x >= xs[n - 1]) return ys[n - 1];
      let i = 0; while (x > xs[i + 1]) i++;
      const h = dx[i], s = (x - xs[i]) / h, s2 = s * s, s3 = s2 * s;
      return (2 * s3 - 3 * s2 + 1) * ys[i] + (s3 - 2 * s2 + s) * h * t[i] +
             (-2 * s3 + 3 * s2) * ys[i + 1] + (s3 - s2) * h * t[i + 1];
    };
  }

  CS.register({
    id: 'climate-globe',
    title: '지구 기후 시나리오 뷰어',
    icon: '🌏',
    category: 'sink',
    tags: ['지구', '기후시나리오', 'SSP', '탄소예산', '국가별배출', 'globe', 'carbon budget', 'TCRE'],
    libs: ['Globe.gl', 'Chart.js 4'],
    needs: ['globe', 'chart'],
    summary: '3D 지구에서 국가별 배출과 SSP 시나리오별 기온·탄소예산을 봅니다.',

    async mount(ctx) {
      const U = ctx.util, D = ctx.data, C = D.climate;
      const EM = C.topEmitters, SSPS = C.ssp, BUD = C.budget;
      const TCRE = C.tcre.v;                 /* 0.45 ℃ / 1000 GtCO₂ */
      const E0 = C.globalEmitGt;             /* 2020년 전지구 배출 41 GtCO₂ */
      const PARIS_PC = D.life.paris15PerCapita;  /* 1.5℃ 정합 1인당 2.1 tCO₂ */
      const KR = EM.find(function (c) { return c.code === 'KR'; });
      const YEARS = U.range(NY, Y0);

      /* ── 1. 기본 파라미터 (슬라이더·세그먼트가 바꾸는 값) ─────────── */
      const P = { metric: 'annual', ssp: 'SSP2-4.5', year: 2050, topN: 12, rotate: true, koreaHi: true };

      /* 지표 정의: 막대 높이 지수(pow)·색상표·단위가 지표마다 완전히 다릅니다 */
      const mx = function (k) { return Math.max.apply(null, EM.map(function (c) { return c[k]; })); };
      const METRIC = {
        annual: { label: '연간 배출량', unit: 'MtCO₂/년', pow: 0.5, dec: 0, ref: mx('mt'),
                  cols: ['#3ddc97', '#a3e635', '#fbbf24', '#fb923c', '#f87171'] },
        pc:     { label: '1인당 배출', unit: 'tCO₂/인·년', pow: 1.0, dec: 1, ref: mx('pc'),
                  cols: ['#22d3ee', '#38bdf8', '#7c6cff', '#c084fc', '#f472b6'] },
        cum:    { label: '누적 배출 책임', unit: '%', pow: 0.6, dec: 1, ref: mx('cum'),
                  cols: ['#a3e635', '#fbbf24', '#fb923c', '#f87171', '#7f1d1d'] }
      };

      /* ── 2. 순수 계산 ─────────────────────────────────────────── */
      /* 2-1. SSP별 연도별 배출·누적·기온을 한 번만 미리 계산 */
      const PATH = {};
      SSPS.forEach(function (s) {
        const f = monotone(AX, ANCHOR[s.id]);
        const E = [], cum = [], dT = [], rsum = [];
        let acc = 0, rs = 0;
        for (let i = 0; i < NY; i++) {
          const e = f(Y0 + i);
          acc += e;                       /* Cum(t) = Σ E(τ) (2020년 포함) */
          rs += e / E0;                   /* 국가 배출 스케일 비율의 누적 */
          E.push(e); cum.push(acc); rsum.push(rs);
          dT.push(1.1 + acc * TCRE / 1000);   /* 2020년 관측 상승 1.1℃ 기준 */
        }
        /* 탄소예산 소진 연도: Cum ≥ 예산 인 첫 연도 */
        const hit = function (b) { for (let i = 0; i < NY; i++) if (cum[i] >= b) return Y0 + i; return null; };
        PATH[s.id] = { E: E, cum: cum, dT: dT, rsum: rsum, color: s.color,
                       y15: hit(BUD.t15), y17: hit(BUD.t17), y20: hit(BUD.t20) };
      });

      /* 2-2. 선택 상태 → 결과 객체 (DOM·3D 를 만지지 않는 순수 함수) */
      function compute(p) {
        const pa = PATH[p.ssp], i = U.clamp(p.year - Y0, 0, NY - 1);
        const E = pa.E[i], cumW = pa.cum[i], r = E / E0, rs = pa.rsum[i];
        const M = METRIC[p.metric];

        /* 국가별 지표값 — 연간·1인당은 전지구 경로 비율 r(t)로 스케일 */
        const all = EM.map(function (c) {
          let v;
          if (p.metric === 'annual') v = c.mt * r;
          else if (p.metric === 'pc') v = c.pc * r;
          else {
            const hist = c.cum / 100 * HIST;          /* 2020년까지 누적(GtCO₂) */
            const fut = c.mt / 1000 * rs;             /* 2020년 이후 추가 누적 */
            v = (hist + fut) / (HIST + cumW) * 100;   /* 전세계 누적 대비 비중(%) */
          }
          return { name: c.name, code: c.code, lat: c.lat, lng: c.lon, v: v, base: c };
        });
        all.sort(function (a, b) { return Math.abs(b.v) - Math.abs(a.v); });
        all.forEach(function (d, k) { d.rank = k + 1; });

        const rows = all.slice(0, p.topN).map(function (d) {
          const t = U.clamp(Math.pow(Math.abs(d.v) / M.ref, M.pow), 0, 1.35);
          return Object.assign({}, d, {
            alt: Math.max(0.012, t * 0.55),
            col: d.v < 0 ? '#22d3ee' : U.scale(M.cols)(t / 1.1)
          });
        });
        const kr = all.find(function (d) { return d.code === 'KR'; });

        return {
          i: i, E: E, cum: cumW, dT: pa.dT[i], r: r,
          y15: pa.y15, y17: pa.y17, y20: pa.y20,
          rows: rows, all: all, kr: kr,
          krPc: KR.pc * r, krRatio: KR.pc * r / PARIS_PC,
          left15: BUD.t15 - cumW, ar6: D.getSsp(p.ssp).dTglobal, M: M
        };
      }

      /* ── 3. 3D 지구 만들기 (한 번만) ───────────────────────────── */
      await ctx.load('globe');
      const world = Globe()(ctx.stage);
      world.width(ctx.stage.clientWidth || 640)
           .height(ctx.stage.clientHeight || 420)
           .backgroundColor('rgba(0,0,0,0)')
           .globeImageUrl(TEX)
           .showAtmosphere(true).atmosphereColor('#3ddc97').atmosphereAltitude(0.18)
           .pointLat('lat').pointLng('lng').pointRadius(0.55)
           .pointAltitude('alt').pointColor('col')
           .pointsTransitionDuration(320)
           .ringColor(function () { return '#3ddc97'; })
           .ringMaxRadius(6).ringPropagationSpeed(2).ringRepeatPeriod(700)
           .pointLabel(function (d) {
             return '<div style="background:rgba(8,12,22,.93);border:1px solid rgba(61,220,151,.55);' +
               'border-radius:9px;padding:8px 11px;font:12px/1.6 \'Malgun Gothic\',sans-serif;color:#e7ecff">' +
               '<b>' + d.name + '</b> <span style="opacity:.7">' + d.rank + '위</span><br>' +
               METRIC[P.metric].label + ' <b>' + U.fmt(d.v, METRIC[P.metric].dec) + '</b> ' + METRIC[P.metric].unit +
               '<br><span style="opacity:.6">' + P.year + '년 · ' + P.ssp + '</span></div>';
           });
      world.pointOfView({ lat: 24, lng: 116, altitude: 2.45 });
      world.controls().autoRotate = P.rotate;
      world.controls().autoRotateSpeed = 0.6;

      /* 텍스처(지구 이미지)를 못 받아오면 단색 구체라도 보이게 대비 */
      const probe = new Image();
      probe.onerror = function () { try { world.globeImageUrl(null); world.globeMaterial().color.set('#16324e'); } catch (e) { } };
      probe.src = TEX;

      /* 창 크기 변화 대응 */
      const ro = (window.ResizeObserver) ? new ResizeObserver(function () {
        const w = ctx.stage.clientWidth, h = ctx.stage.clientHeight;
        if (w && h) world.width(w).height(h);
      }) : null;
      if (ro) ro.observe(ctx.stage);

      ctx.registerReset(function () {
        world.pointOfView({ lat: 24, lng: 116, altitude: 2.45 }, 800);
        ctx.notify('지구를 처음 시점으로 되돌렸습니다');
      });

      /* ── 4. KPI 카드 6개 ──────────────────────────────────────── */
      const kEmit = ctx.ui.kpi(ctx.kpis, { label: '전지구 연간 배출', unit: 'GtCO₂/년', bar: 0 });
      const kCum = ctx.ui.kpi(ctx.kpis, { label: '누적 배출(2020년~)', unit: 'GtCO₂', bar: 0 });
      const kTemp = ctx.ui.kpi(ctx.kpis, { label: '기온 상승(산업화 이후)', unit: '℃', tone: 'mid', bar: 0 });
      const kBud = ctx.ui.kpi(ctx.kpis, { label: '1.5℃ 탄소예산 소진', unit: '' });
      const kRank = ctx.ui.kpi(ctx.kpis, { label: '대한민국 순위', unit: '위' });
      const kKrPc = ctx.ui.kpi(ctx.kpis, { label: '한국 1인당 배출', unit: 'tCO₂', tone: 'bad', bar: 0 });

      /* ── 5. 보조 차트 3개 ─────────────────────────────────────── */
      const row = ctx.auxRow();
      const hPath = ctx.auxBox({ host: row, title: '📈 SSP 시나리오별 전지구 배출 경로',
        note: '점선은 지금 보고 있는 연도입니다. 굵은 선이 선택한 시나리오.' });
      const hTemp = ctx.auxBox({ host: row, title: '🌡️ 기온 상승과 탄소예산',
        note: '누적 배출 × TCRE 로 계산한 기온. 가로 기준선은 파리협정 1.5℃ · 2.0℃.' });
      const hBar = ctx.auxBox({ title: '🏭 상위 배출국 (선택한 지표 기준)',
        note: '초록색이 대한민국입니다. 목록에서 빠져도 맨 아래에 함께 표시합니다.', height: 330 });

      const dash = 'rgba(231,236,255,.55)';
      /* 두 꺾은선 차트가 공통으로 쓰는 축·범례 설정 (x축은 연도, 세로 점선은 범례에서 감춤) */
      function lineOpts(yMin, yMax, yText) {
        return {
          maintainAspectRatio: false, animation: { duration: 220 },
          interaction: { mode: 'nearest', intersect: false },
          scales: { x: { type: 'linear', min: Y0, max: Y1, ticks: { stepSize: 20 }, title: { display: true, text: '연도' } },
                    y: { min: yMin, max: yMax, title: { display: true, text: yText } } },
          plugins: { legend: { labels: { boxWidth: 10, filter: function (l) { return l.text !== '현재 연도'; } } } }
        };
      }
      const chPath = await ctx.chart(hPath, {
        type: 'line',
        data: {
          datasets: SSPS.map(function (s) {
            return {
              label: s.id, borderColor: s.color, backgroundColor: s.color,
              data: YEARS.map(function (y, k) { return { x: y, y: PATH[s.id].E[k] }; }),
              borderWidth: 1.6, pointRadius: 0, tension: 0.25
            };
          }).concat([{ label: '현재 연도', borderColor: dash, borderDash: [4, 4], borderWidth: 1.4,
                       pointRadius: 0, data: [{ x: P.year, y: -12 }, { x: P.year, y: 92 }] }])
        },
        options: lineOpts(-12, 92, 'GtCO₂/년')
      });

      const chTemp = await ctx.chart(hTemp, {
        type: 'line',
        data: {
          datasets: [
            { label: '기온 상승', borderColor: '#fbbf24', backgroundColor: 'rgba(251,191,36,.16)',
              fill: true, borderWidth: 2.2, pointRadius: 0, tension: 0.25,
              data: YEARS.map(function (y, k) { return { x: y, y: PATH[P.ssp].dT[k] }; }) },
            { label: '1.5℃', borderColor: '#3ddc97', borderDash: [6, 4], borderWidth: 1.3, pointRadius: 0,
              data: [{ x: Y0, y: 1.5 }, { x: Y1, y: 1.5 }] },
            { label: '2.0℃', borderColor: '#f87171', borderDash: [6, 4], borderWidth: 1.3, pointRadius: 0,
              data: [{ x: Y0, y: 2.0 }, { x: Y1, y: 2.0 }] },
            { label: '현재 연도', borderColor: dash, borderDash: [4, 4], borderWidth: 1.4, pointRadius: 0,
              data: [{ x: P.year, y: 0.8 }, { x: P.year, y: 4.3 }] }
          ]
        },
        options: lineOpts(0.8, 4.3, '℃ (산업화 이전 대비)')
      });

      const chBar = await ctx.chart(hBar, {
        type: 'bar',
        data: { labels: [], datasets: [{ label: '연간 배출량', data: [], backgroundColor: [], borderWidth: 0 }] },
        options: {
          indexAxis: 'y', maintainAspectRatio: false, animation: { duration: 260 },
          scales: { x: { beginAtZero: true }, y: { ticks: { autoSkip: false, font: { size: 10 } } } },
          plugins: { legend: { display: false } }
        }
      });

      /* ── 6. 갱신 함수 (3D + KPI + 차트를 동시에) ─────────────────── */
      let lastRes = null;

      function render(R) {
        lastRes = R;
        const M = R.M;

        /* 6-1. 3D 지구 */
        world.pointsData(R.rows);
        world.ringsData(P.koreaHi ? [{ lat: KR.lat, lng: KR.lon }] : []);

        /* 6-2. KPI */
        const neg = R.E < 0;
        kEmit.set(U.fmt(R.E, 1), {
          sub: neg ? '순 흡수(음의 배출) 단계' : '2020년 대비 ' + U.pct(R.r * 100, 0),
          tone: neg ? 'ok' : (R.E > E0 ? 'bad' : (R.E > E0 * 0.6 ? 'mid' : 'ok')),
          bar: U.clamp(Math.abs(R.E) / 90, 0, 1)
        });
        kCum.set(U.fmt(R.cum, 0), {
          sub: '1.5℃ 예산(' + BUD.t15 + ') 대비 ' + U.pct(R.cum / BUD.t15 * 100, 0),
          tone: R.cum > BUD.t20 ? 'bad' : (R.cum > BUD.t15 ? 'mid' : 'ok'),
          bar: U.clamp(R.cum / BUD.t20, 0, 1)
        });
        kTemp.set('+' + U.fmt(R.dT, 2), {
          sub: 'IPCC AR6 ' + P.ssp + ' 후반기 참고값 +' + R.ar6 + '℃',
          tone: R.dT < 1.5 ? 'ok' : (R.dT < 2 ? 'mid' : 'bad'),
          bar: U.clamp((R.dT - 1) / 3.5, 0, 1)
        });
        kBud.set(R.y15 ? R.y15 + '년' : '2100년까지 여유', {
          sub: '2.0℃ 예산(' + BUD.t20 + ' Gt): ' + (R.y20 ? R.y20 + '년 소진' : '2100년 내 미소진'),
          tone: (R.y15 && R.y15 <= P.year) ? 'bad' : 'mid'
        });
        kRank.set(R.kr ? String(R.kr.rank) : '—', {
          sub: M.label + ' 기준 · 상위 ' + EM.length + '개국 중',
          tone: (R.kr && R.kr.rank <= 5) ? 'bad' : 'mid'
        });
        kKrPc.set(U.fmt(R.krPc, 1), {
          sub: R.krPc < 0
            ? '순 흡수 단계 — 1.5℃ 정합(' + PARIS_PC + ' tCO₂)을 이미 통과'
            : '1.5℃ 정합(' + PARIS_PC + ' tCO₂)의 ' + U.fmt(R.krRatio, 1) + '배',
          tone: R.krRatio > 3 ? 'bad' : (R.krRatio > 1.5 ? 'mid' : 'ok'),
          bar: U.clamp(R.krRatio / 6, 0, 1)
        });

        /* 6-3. 차트 */
        SSPS.forEach(function (s, k) {
          chPath.data.datasets[k].borderWidth = (s.id === P.ssp) ? 3.2 : 1.2;
        });
        chPath.data.datasets[4].data = [{ x: P.year, y: -12 }, { x: P.year, y: 92 }];
        chPath.update();

        chTemp.data.datasets[0].data = YEARS.map(function (y, k) { return { x: y, y: PATH[P.ssp].dT[k] }; });
        chTemp.data.datasets[0].borderColor = PATH[P.ssp].color;
        chTemp.data.datasets[3].data = [{ x: P.year, y: 0.8 }, { x: P.year, y: 4.3 }];
        chTemp.update();

        const bars = R.rows.slice();
        if (!bars.some(function (d) { return d.code === 'KR'; }) && R.kr) bars.push(R.kr);
        chBar.data.labels = bars.map(function (d) { return d.name; });
        chBar.data.datasets[0].label = M.label + ' (' + M.unit + ')';
        chBar.data.datasets[0].data = bars.map(function (d) { return U.round(d.v, M.dec + 1); });
        chBar.data.datasets[0].backgroundColor = bars.map(function (d) {
          return d.code === 'KR' ? '#3ddc97' : 'rgba(124,108,255,.72)';
        });
        chBar.options.scales.x.title = { display: true, text: M.unit };
        chBar.update();

        /* 6-4. 상태줄 */
        ctx.setStatus(P.year + '년 · ' + P.ssp + ' · 전지구 ' + U.fmt(R.E, 1) + ' Gt · 누적 ' +
          U.fmt(R.cum, 0) + ' Gt · +' + U.fmt(R.dT, 2) + '℃ · ' + M.label);
      }

      const refresh = U.raf(function () { render(compute(P)); });

      /* ── 7. 조작 패널 ─────────────────────────────────────────── */
      const g1 = ctx.ui.group(ctx.controls, '🌏 무엇을 볼까요');
      const segMetric = ctx.ui.segment(g1, {
        label: '표시 지표', value: P.metric,
        options: [{ v: 'annual', t: '연간 배출량' }, { v: 'pc', t: '1인당 배출' }, { v: 'cum', t: '누적 배출 책임' }],
        help: '연간=지금 얼마나 뿜는가, 1인당=국민 한 사람 몫, 누적 책임=1850년부터 쌓은 몫(%). ' +
              '지표를 바꾸면 막대 높이와 색, 순위가 완전히 달라집니다.',
        onChange: function (v) { P.metric = v; refresh(); }
      });
      const segSsp = ctx.ui.segment(g1, {
        label: 'SSP 시나리오', value: P.ssp,
        options: SSPS.map(function (s) { return { v: s.id, t: s.id.replace('SSP', '') }; }),
        help: '1-2.6 저탄소 → 5-8.5 최고탄소. 기상청·IPCC AR6 의 공통 사회경제경로입니다.',
        onChange: function (v) { P.ssp = v; refresh(); }
      });

      const g2 = ctx.ui.group(ctx.controls, '⏱️ 연도');
      const sYear = ctx.ui.slider(g2, {
        label: '보는 연도', min: Y0, max: Y1, step: 1, value: P.year, unit: '년',
        fmt: function (v) { return String(v); },
        help: '2020년(현재)부터 2100년까지. 막대가 자라거나 줄어드는 모습을 보세요.',
        onChange: function (v) { P.year = v; refresh(); }
      });
      let timer = null;
      const tgPlay = ctx.ui.toggle(g2, {
        label: '연도 자동 재생 (▶ 2020→2100)', value: false,
        help: '0.12초마다 1년씩 넘깁니다. 2100년에 닿으면 다시 2020년으로 돌아갑니다.',
        onChange: function (v) {
          if (timer) { clearInterval(timer); timer = null; }
          if (v) timer = setInterval(function () {
            const y = P.year >= Y1 ? Y0 : P.year + 1;
            sYear.set(y);                     /* 슬라이더를 움직여 3D·KPI 동시 갱신 */
          }, 120);
        }
      });

      const g3 = ctx.ui.group(ctx.controls, '🎥 보기 설정');
      const sTop = ctx.ui.slider(g3, {
        label: '표시 국가 수', min: 5, max: 20, step: 1, value: P.topN, unit: '개국',
        help: '선택한 지표 상위 몇 개국을 지구에 세울지 정합니다(전체 20개국 중).',
        onChange: function (v) { P.topN = v; refresh(); }
      });
      ctx.ui.toggle(g3, {
        label: '지구 자동 회전', value: P.rotate,
        help: '끄면 마우스 드래그로만 돌립니다. 휠은 확대/축소.',
        onChange: function (v) { P.rotate = v; world.controls().autoRotate = v; }
      });
      ctx.ui.toggle(g3, {
        label: '대한민국 강조(초록 파동)', value: P.koreaHi,
        help: '한반도 위에 퍼지는 초록 고리를 표시합니다.',
        onChange: function (v) { P.koreaHi = v; refresh(); }
      });
      ctx.ui.buttonRow(g3, [
        { label: '기본값으로', onClick: function () {
            if (timer) { clearInterval(timer); timer = null; }
            tgPlay.set(false, true);
            segMetric.set('annual', true); P.metric = 'annual';
            segSsp.set('SSP2-4.5', true);  P.ssp = 'SSP2-4.5';
            sTop.set(12, true);            P.topN = 12;
            sYear.set(2050, true);         P.year = 2050;
            refresh(); ctx.notify('기본 설정으로 되돌렸습니다');
          } },
        { label: '한국 정면으로', variant: 'accent', onClick: function () {
            world.pointOfView({ lat: KR.lat, lng: KR.lon, altitude: 1.9 }, 900);
          } }
      ]);
      ctx.ui.legend(ctx.controls, [
        { c: '#3ddc97', t: '낮음' }, { c: '#fbbf24', t: '중간' },
        { c: '#f87171', t: '높음' }, { c: '#22d3ee', t: '순 흡수(음의 배출)' }
      ]);

      /* ── 8. 계산식 · 가정 · 출처 ───────────────────────────────── */
      ctx.ui.formula(ctx.info, {
        title: '① SSP별 전지구 CO₂ 배출 경로 E(t)',
        desc: '10년 간격 앵커점을 단조 3차 에르미트 보간(Fritsch–Carlson)으로 매끄럽게 이었습니다. ' +
              '네 경로 모두 2020년 41 GtCO₂ 를 지나갑니다.',
        eq: ['E(t) = Hermite( 앵커점 , t ),  E(2020) = 41 GtCO₂'],
        list: [
          'SSP1-2.6 : 2050년 순배출 0 → 2100년 −5 Gt(음의 배출)',
          'SSP2-4.5 : 2050년 35 Gt → 2100년 20 Gt',
          'SSP3-7.0 : 2100년 65 Gt 까지 증가',
          'SSP5-8.5 : 2100년 85 Gt 까지 증가'
        ]
      });
      ctx.ui.formula(ctx.info, {
        title: '② 누적 배출과 기온 상승',
        desc: '기온 상승은 "누적" 배출에 거의 비례합니다(TCRE, 누적배출 대비 승온). ' +
              '2020년 시점의 관측 상승 1.1℃ 에서 출발합니다.',
        eq: ['Cum(t) = Σ_{τ=2020}^{t} E(τ)',
             'ΔT(t) = 1.1℃ + Cum(t) × ' + TCRE + ' / 1000'],
        list: ['TCRE = ' + TCRE + ' ' + C.tcre.unit + ' (IPCC AR6 근사 중앙값)',
               'ΔT 는 CO₂ 만 고려 → 메탄 등 비(非)CO₂ 를 포함한 AR6 전망보다 낮게 나옵니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 탄소예산 소진 연도',
        desc: 'IPCC AR6 의 2020년 초 기준 잔여 탄소예산(50% 확률)을 누적 배출이 넘어서는 첫 연도입니다.',
        eq: ['소진연도 = min { t : Cum(t) ≥ B }'],
        list: ['B(1.5℃) = ' + BUD.t15 + ' GtCO₂', 'B(1.7℃) = ' + BUD.t17 + ' GtCO₂', 'B(2.0℃) = ' + BUD.t20 + ' GtCO₂']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 국가별 막대 높이',
        desc: '연간·1인당 배출은 전지구 경로 비율 r(t)=E(t)/41 로 함께 줄이거나 늘립니다. ' +
              '누적 책임은 과거 몫과 앞으로 쌓을 몫을 더해 전세계 대비 비중(%)으로 계산합니다.',
        eq: ['연간_i(t) = mt_i × r(t)',
             '1인당_i(t) = pc_i × r(t)',
             '누적_i(t) = [ cum_i%×' + HIST + ' + (mt_i/1000)×Σr(τ) ] ÷ [ ' + HIST + ' + Cum(t) ] × 100',
             '막대높이 = 0.55 × ( 값 / 최댓값 ) ^ p   (p: 연간 0.5 · 1인당 1.0 · 누적 0.6)'],
        list: ['막대 높이에 제곱근형 지수 p 를 쓰는 이유: 1위와 20위의 차이가 300배라 선형으로 그리면 작은 나라가 보이지 않습니다',
               '값이 음수(순 흡수)면 막대는 절댓값 높이 + 청록색으로 표시합니다']
      });
      ctx.ui.note(ctx.info,
        '⚠️ <b>가장 큰 단순화</b>: 국가별 감축 속도 차이를 반영하지 않고, 모든 나라가 <b>전지구 경로와 같은 비율</b>로 ' +
        '줄인다고 가정했습니다. 실제로는 선진국이 먼저·더 많이 줄이는 것이 형평성 원칙(CBDR)이며, ' +
        '이 시뮬레이터의 국가별 값은 "책임 비교용 개략치"입니다. 인구 변화도 고정했습니다.', 'warn');
      ctx.ui.note(ctx.info,
        '📷 3D 지구는 라이브러리 내부 렌더러를 쓰기 때문에 브라우저에 따라 <b>화면저장(PNG)이 빈 이미지</b>로 나올 수 있습니다. ' +
        '그럴 때는 아래 보조 차트를 캡처하거나 ⬇️CSV 로 숫자를 내려받아 쓰세요.');
      ctx.ui.sources(ctx.info, [
        '<b>국가별 배출(mt·pc·cum)</b>: ' + C.emitterNote + ' — Global Carbon Project 인용 근사값',
        '<b>전지구 배출 ' + E0 + ' GtCO₂/년(2020년)</b>: 화석연료+토지이용 합계 근사값(data.js climate.globalEmitGt)',
        '<b>SSP 배출 앵커점</b>: IPCC AR6 SSP 시나리오의 CO₂ 배출 전망 형태를 교육용으로 단순화한 값(모듈 내장)',
        '<b>잔여 탄소예산</b>: ' + BUD.note,
        '<b>TCRE ' + TCRE + '</b>: ' + C.tcre.note,
        '<b>1850~2019 누적 CO₂ ≈ ' + HIST + ' GtCO₂</b>: IPCC AR6 WG1 Chapter 5 인용 근사값(모듈 내장 상수)',
        '<b>1.5℃ 정합 1인당 ' + PARIS_PC + ' tCO₂</b>: 문헌값(data.js life.paris15PerCapita)',
        '<b>SSP 후반기 승온 참고값</b>: 기상청 SSP 시나리오 / IPCC AR6 (data.js climate.ssp)'
      ]);

      /* ── 9. CSV 내보내기 ──────────────────────────────────────── */
      ctx.registerExport(function () {
        const rows = [['■ 시나리오별 전지구 CO₂ 배출 경로 및 선택 시나리오 누적·기온']];
        rows.push(['연도', 'SSP1-2.6(GtCO₂/년)', 'SSP2-4.5', 'SSP3-7.0', 'SSP5-8.5',
                   P.ssp + ' 누적(GtCO₂)', P.ssp + ' 기온상승(℃)']);
        YEARS.forEach(function (y, k) {
          rows.push([y, U.round(PATH['SSP1-2.6'].E[k], 2), U.round(PATH['SSP2-4.5'].E[k], 2),
                     U.round(PATH['SSP3-7.0'].E[k], 2), U.round(PATH['SSP5-8.5'].E[k], 2),
                     U.round(PATH[P.ssp].cum[k], 1), U.round(PATH[P.ssp].dT[k], 3)]);
        });
        rows.push([]);
        rows.push(['■ ' + P.year + '년 · ' + P.ssp + ' · ' + lastRes.M.label + ' (' + lastRes.M.unit + ')']);
        rows.push(['순위', '국가', '값', '단위', '원자료 연간배출(MtCO₂)', '원자료 1인당(tCO₂)', '원자료 누적책임(%)']);
        lastRes.all.forEach(function (d) {
          rows.push([d.rank, d.name, U.round(d.v, 2), lastRes.M.unit, d.base.mt, d.base.pc, d.base.cum]);
        });
        rows.push([]);
        rows.push(['1.5℃ 예산 소진연도', lastRes.y15 || '미소진', '2.0℃ 예산 소진연도', lastRes.y20 || '미소진']);
        return rows;
      });

      /* ── 10. 첫 그림 ──────────────────────────────────────────── */
      render(compute(P));          /* 즉시 1회 그려서 빈 화면을 막습니다 */

      /* ── 11. 화면저장(PNG) 가능 여부를 실제로 시험한 뒤 등록 ─────── */
      let alive = true;
      const snapTimer = setTimeout(function () {
        if (!alive) return;
        try {
          const cv = ctx.stage.querySelector('canvas');
          if (!cv) return;
          world.renderer().render(world.scene(), world.camera());
          /* 축소 복사 후 픽셀을 읽어 "빈 이미지"인지 검사 */
          const t = document.createElement('canvas'); t.width = 24; t.height = 24;
          const c2 = t.getContext('2d');
          c2.drawImage(cv, 0, 0, 24, 24);
          const px = c2.getImageData(0, 0, 24, 24).data;
          let ink = 0;
          for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 8 && (px[i] + px[i + 1] + px[i + 2]) > 12) ink++;
          if (ink < 12) return;                         /* 비었으면 등록하지 않음 */
          ctx.registerSnapshot(function () {
            world.renderer().render(world.scene(), world.camera());
            return ctx.stage.querySelector('canvas').toDataURL('image/png');
          });
        } catch (e) { console.warn('지구 화면저장 지원 확인 실패', e); }
      }, 900);

      /* ── 12. 정리 ─────────────────────────────────────────────── */
      ctx.onDispose(function () {
        alive = false;
        if (timer) clearInterval(timer);
        clearTimeout(snapTimer);
        probe.onerror = null; probe.onload = null;
        if (ro) ro.disconnect();
        try { world.pauseAnimation && world.pauseAnimation(); } catch (e) { }
        try { if (world._destructor) world._destructor(); } catch (e) { }
        ctx.stage.innerHTML = '';
      });
    }
  });
})(window.ClimateSim);
