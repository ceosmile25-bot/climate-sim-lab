/* =====================================================================
   2050 탄소중립 경로 시뮬레이터 — 부문별 감축률로 2018~2050 배출 경로 만들기
   사용 라이브러리: ECharts-GL(3D bar3D), Chart.js 4
   핵심 계산식
     f(t)   = ((t−2018)/(T−2018))^s                  … S곡선 감축 진행률(0~1)
     E_s(t) = E_s,2018 × (1 − r_s × f(t))            … 부문별 배출
     R_j(t) = R_j,2050 × f(t)                        … 제거량(흡수원은 2018 실적에서 출발)
     Net(t) = Σ E_s(t) − Σ R_j(t)
     Cum    = Σ Net(t) / 1000  (MtCO₂ → GtCO₂)
     ΔT     = Cum(GtCO₂) × TCRE(0.45℃/1000GtCO₂) / 1000
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'pathway-2050',
    title: '2050 탄소중립 경로 시뮬레이터',
    icon: '🎯',
    category: 'path',
    tags: ['탄소중립', '감축경로', 'NDC', '탄소예산', '누적배출', 'pathway', 'net-zero', '2050'],
    libs: ['ECharts-GL 3D', 'Chart.js 4'],
    needs: ['echarts', 'echartsgl', 'chart'],
    summary: '부문별 감축 강도를 조절해 2050 탄소중립 경로와 누적배출을 계산합니다.',

    async mount(ctx) {
      const U = ctx.util;
      const D = ctx.data;
      const G = D.ghg;

      /* ── 0. 상수 · 기본 파라미터 ──────────────────────────────*/
      const Y0 = 2018;                 /* 기준연도(국가 배출 정점) */
      const YEND = 2060;               /* 그래프 표시 마지막 연도 */
      const YCUM = 2050;               /* 누적배출 합산 마지막 연도 */
      const SEC = G.sectors;           /* 8개 부문 */
      const REM = G.removals;          /* 흡수원 / CCUS / 국외감축 */
      const BASE = G.base2018;         /* 727.6 MtCO₂eq */
      const T2030 = G.target2030;      /* 436.6 MtCO₂eq (2018 대비 40% 감축) */
      const SINK18 = Math.abs(REM[0].e2018);   /* 2018년 산림 등 순흡수 41.3 */
      const H2BASE = SEC.find(function (s) { return s.id === 'hydrogen'; }).t2030;  /* 수소 부문 신규 배출 7.6 */

      /* 한국 몫 탄소예산 = 전지구 1.5℃ 예산 × 인구비중(1인당 균등배분 가정) */
      const POP_SHARE = 0.0065;                                  /* 5,170만 / 79.5억 ≈ 0.65% */
      const BUDGET_KR = D.climate.budget.t15 * POP_SHARE;        /* 500 Gt × 0.65% ≈ 3.25 GtCO₂ */
      const TCRE = D.climate.tcre.v;                             /* 0.45 ℃ / 1000 GtCO₂ */

      /* --- NDC 프리셋용 감축률 역산 ---------------------------------
         2030 부문별 NDC 목표를 "정확히 통과"하도록 S곡선을 거꾸로 풀어
         2050 감축률 r_s 를 구한다.  r_s = r_2030 / f(2030) (0~1로 절단)   */
      const NDC_S = 0.8, NDC_T = 2050;
      const fNdc2030 = Math.pow((2030 - Y0) / (NDC_T - Y0), NDC_S);   /* ≈ 0.456 */
      const R_NDC = {};
      SEC.forEach(function (s) {
        if (s.e2018 <= 0) { R_NDC[s.id] = 90; return; }              /* 수소: 2018 배출 0 → 별도 처리 */
        const r2030 = (s.e2018 - s.t2030) / s.e2018;
        R_NDC[s.id] = Math.round(U.clamp(r2030 / fNdc2030, 0, 1) * 100);
      });

      /* 프리셋 3종 */
      const PRESETS = {
        bau:    { r: null, sink: 20, ccus: 0,  intl: 0,  s: 1.0,  T: 2060 },   /* r=null → 전부 0% */
        ndc:    { r: R_NDC, sink: 25, ccus: 55, intl: 34, s: NDC_S, T: NDC_T },
        strong: { r: { power: 100, industry: 80, transport: 96, building: 92,
                       agri: 60, waste: 92, fugitive: 85, hydrogen: 90 },
                  sink: 28, ccus: 65, intl: 25, s: 0.7, T: 2045 }
      };

      /* 슬라이더가 바꾸는 값 (초기값 = NDC 프리셋) */
      const P = { r: {}, sink: 25, ccus: 55, intl: 34, s: NDC_S, T: NDC_T };
      SEC.forEach(function (s) { P.r[s.id] = R_NDC[s.id]; });

      const YEARS = U.range(YEND - Y0 + 1, Y0);              /* 2018 … 2060 */
      const X3D = YEARS.filter(function (y) { return y <= 2050 && (y - Y0) % 2 === 0; });  /* 3D x축 2년 간격 */

      /* ── 1. 순수 계산 함수 — DOM/3D를 만지지 않는다 ──*/
      /* S곡선 진행률: 0(2018) → 1(목표연도 T 이후) */
      function prog(y, T, s) { return Math.pow(U.clamp((y - Y0) / (T - Y0), 0, 1), s); }

      /* 현행유지(BAU) 기준선 — 파라미터와 무관한 고정 참조경로
         · 부문 배출: 2018 수준 유지(수소는 2030까지 등장)
         · 흡수원: 산림 노령화로 41.3 → 2050년 20 MtCO₂ 선형 감소, CCUS·국외감축 없음 */
      const BAU = YEARS.map(function (y) {
        const ramp = U.clamp((y - Y0) / (2030 - Y0), 0, 1);
        const emit = U.sum(SEC.map(function (s) { return s.e2018 > 0 ? s.e2018 : H2BASE * ramp; }));
        const sink = SINK18 + (20 - SINK18) * U.clamp((y - Y0) / (2050 - Y0), 0, 1);
        return emit - sink;
      });

      function compute(p) {
        const secPath = SEC.map(function (s) {
          const vals = YEARS.map(function (y) {
            const f = prog(y, p.T, p.s);
            const r = (p.r[s.id] || 0) / 100;
            if (s.e2018 > 0) return s.e2018 * (1 - r * f);
            /* 수소: 2018년 배출이 0이므로 2030 NDC 값을 기준 배출로 삼고 선형 등장 후 감축 */
            const ramp = U.clamp((y - Y0) / (2030 - Y0), 0, 1);
            return H2BASE * ramp * (1 - r * f);
          });
          return { id: s.id, name: s.name, icon: s.icon, color: s.color, vals: vals };
        });

        const remPath = REM.map(function (j) {
          const goal = (j.id === 'sink') ? p.sink : (j.id === 'ccus' ? p.ccus : p.intl);
          const vals = YEARS.map(function (y) {
            const f = prog(y, p.T, p.s);
            if (j.id === 'sink') {
              /* 흡수원은 2018 실적(41.3)에서 출발 → 선형과 S곡선을 반반 섞어 목표치로 수렴 */
              const u = U.clamp((y - Y0) / (p.T - Y0), 0, 1);
              const w = 0.5 * u + 0.5 * f;
              return SINK18 + (goal - SINK18) * w;
            }
            return goal * f;      /* CCUS·국외감축은 신규 수단이므로 0에서 출발 */
          });
          return { id: j.id, name: j.name, icon: j.icon, color: j.color, vals: vals };
        });

        const emit = YEARS.map(function (_, i) { return U.sum(secPath.map(function (s) { return s.vals[i]; })); });
        const rem  = YEARS.map(function (_, i) { return U.sum(remPath.map(function (j) { return j.vals[i]; })); });
        const net  = YEARS.map(function (_, i) { return emit[i] - rem[i]; });

        const iy = function (y) { return y - Y0; };
        const cum = U.sum(net.slice(iy(Y0), iy(YCUM) + 1)) / 1000;          /* 2018~2050 GtCO₂ */
        const cumB = U.sum(net.slice(iy(2020), iy(YCUM) + 1)) / 1000;       /* 탄소예산 기준연도(2020)부터 */

        /* 탄소중립(순배출 ≤ 0) 도달 연도 탐색 */
        let zeroYear = null;
        for (let i = 0; i < net.length; i++) { if (net[i] <= 0) { zeroYear = YEARS[i]; break; } }

        return {
          secPath: secPath, remPath: remPath, emit: emit, rem: rem, net: net,
          net2030: net[iy(2030)], net2050: net[iy(2050)], zeroYear: zeroYear,
          cut2030: (BASE - net[iy(2030)]) / BASE * 100,      /* 2018 총배출 대비 감축률 */
          cut2050: (BASE - net[iy(2050)]) / BASE * 100,
          cum: cum, cumB: cumB, burn: cumB / BUDGET_KR * 100, dT: cum * TCRE / 1000,
          ok2030: net[iy(2030)] <= T2030, rem2050: rem[iy(2050)],
          sec2030: secPath.map(function (s) { return s.vals[iy(2030)]; })
        };
      }

      /* ── 2. 3D 씬 — ECharts-GL bar3D (부문 × 연도 × 배출량) ──*/
      const Y_NAMES = SEC.map(function (s) { return s.icon + ' ' + s.name; }).concat(['🌳 흡수·제거']);
      const AX = '#93a0c8';
      const ec = await ctx.echartsInit(ctx.stage, { gl: true });
      ec.resize();                                  /* 컨테이너 높이 확정 후 한 번 더 */

      ec.setOption({
        tooltip: {
          backgroundColor: 'rgba(10,14,26,.92)', borderColor: '#2b3757',
          textStyle: { color: '#e7ecff', fontSize: 12 },
          formatter: function (pm) {
            return X3D[pm.value[0]] + '년 · ' + Y_NAMES[pm.value[1]] +
                   '<br/><b>' + U.fmt(pm.value[2], 1) + '</b> MtCO₂eq';
          }
        },
        visualMap: {
          type: 'continuous', seriesIndex: 0, dimension: 2,
          min: 0, max: 280, calculable: false, precision: 0,
          left: 8, bottom: 12, itemHeight: 110, text: ['많음', '적음'],
          textStyle: { color: AX, fontSize: 11 },
          inRange: { color: ['#3ddc97', '#a3e635', '#fbbf24', '#fb923c', '#f87171'] }
        },
        xAxis3D: { type: 'category', data: X3D.map(String), name: '연도',
                   nameTextStyle: { color: AX }, axisLabel: { color: AX, textStyle: { color: AX } } },
        yAxis3D: { type: 'category', data: Y_NAMES, name: '부문',
                   nameTextStyle: { color: AX }, axisLabel: { color: AX, textStyle: { color: AX, fontSize: 11 } } },
        zAxis3D: { type: 'value', name: 'MtCO₂eq', min: 0, max: 280,
                   nameTextStyle: { color: AX }, axisLabel: { color: AX, textStyle: { color: AX } } },
        grid3D: {
          boxWidth: 190, boxDepth: 105, boxHeight: 72,
          environment: 'none',
          viewControl: { autoRotate: false, distance: 170, alpha: 22, beta: 35,
                         minDistance: 80, maxDistance: 320 },
          light: { main: { intensity: 1.25, shadow: true, alpha: 40, beta: 40 },
                   ambient: { intensity: 0.42 } },
          axisLine: { lineStyle: { color: '#2b3757' } },
          axisLabel: { color: AX, textStyle: { color: AX, fontSize: 11 } },
          splitLine: { lineStyle: { color: '#18213a' } },
          axisPointer: { lineStyle: { color: '#7c6cff' } }
        },
        series: [
          { type: 'bar3D', name: '부문 배출', shading: 'lambert', data: [],
            itemStyle: { opacity: 0.95 }, label: { show: false },
            emphasis: { label: { show: false }, itemStyle: { color: '#ffffff' } } },
          { type: 'bar3D', name: '흡수·제거', shading: 'lambert', data: [],
            itemStyle: { color: '#22d3ee', opacity: 0.9 }, label: { show: false },
            emphasis: { label: { show: false } } }
        ]
      });

      /* 창 크기 변경 대비(전체화면 버튼이 window resize 를 발생시킨다) */
      const onWinResize = U.debounce(function () { ec.resize(); }, 120);
      window.addEventListener('resize', onWinResize);
      const tKick = setTimeout(function () { ec.resize(); }, 260);
      ctx.onDispose(function () {
        window.removeEventListener('resize', onWinResize);
        clearTimeout(tKick);
      });

      /* ── 3. 보조 차트 (Chart.js) ──────────────────────*/
      const hostLine = ctx.auxBox({ title: '📉 총 순배출 경로 (2018~2060)', height: 250,
        note: '내 시나리오와 현행유지(BAU)를 비교합니다. 노란 마름모는 NDC 목표점(2030년 436.6 · 2050년 0)입니다.' });
      const hostBar = ctx.auxBox({ title: '🎯 2030년 부문별 목표 대비', height: 280,
        note: '내 경로의 2030년 배출량이 부문별 NDC 목표(2021년 상향안)보다 많으면 목표 초과입니다.' });
      const ndcPts = YEARS.map(function (y) { return y === 2030 ? T2030 : (y === 2050 ? 0 : null); });

      const lineChart = await ctx.chart(hostLine, {
        type: 'line',
        data: {
          labels: YEARS.map(String),
          datasets: [
            { label: '내 시나리오 순배출', data: [], borderColor: '#3ddc97',
              backgroundColor: 'rgba(61,220,151,.13)', borderWidth: 2.4, tension: 0.32,
              pointRadius: 0, fill: true },
            { label: '현행유지(BAU)', data: BAU, borderColor: '#f87171',
              borderWidth: 1.6, borderDash: [6, 4], pointRadius: 0, fill: false, tension: 0.2 },
            { label: 'NDC 목표점', data: ndcPts, borderColor: '#fbbf24',
              backgroundColor: '#fbbf24', showLine: false, pointRadius: 6, pointStyle: 'rectRot' }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { labels: { boxWidth: 10, boxHeight: 10 } },
            tooltip: { callbacks: { label: function (c) {
              return c.dataset.label + ': ' + U.fmt(c.parsed.y, 1) + ' MtCO₂eq';
            } } }
          },
          scales: {
            y: { title: { display: true, text: '순배출 MtCO₂eq/년' },
                 grid: { color: 'rgba(148,163,184,.15)' } },
            x: { grid: { display: false }, ticks: { maxTicksLimit: 10 } }
          }
        }
      });

      const barChart = await ctx.chart(hostBar, {
        type: 'bar',
        data: {
          labels: SEC.map(function (s) { return s.icon + ' ' + s.name; }),
          datasets: [
            { label: '내 경로 2030', data: [], backgroundColor: '#22d3ee', borderRadius: 3 },
            { label: 'NDC 2030 목표', data: SEC.map(function (s) { return s.t2030; }),
              backgroundColor: 'rgba(251,191,36,.72)', borderRadius: 3 }
          ]
        },
        options: {
          indexAxis: 'y', responsive: true, maintainAspectRatio: false,
          plugins: {
            legend: { labels: { boxWidth: 10, boxHeight: 10 } },
            tooltip: { callbacks: { label: function (c) {
              return c.dataset.label + ': ' + U.fmt(c.parsed.x, 1) + ' MtCO₂eq';
            } } }
          },
          scales: {
            x: { title: { display: true, text: 'MtCO₂eq (2030년)' },
                 grid: { color: 'rgba(148,163,184,.15)' } },
            y: { grid: { display: false } }
          }
        }
      });

      /* ── 4. KPI 카드 ──────────────────────────────────────────*/
      const kNet30 = ctx.ui.kpi(ctx.kpis, { label: '2030년 순배출', unit: 'MtCO₂eq', tone: 'accent' });
      const kCut30 = ctx.ui.kpi(ctx.kpis, { label: '2030년 감축률(2018 대비)', unit: '%', bar: 0 });
      const kNet50 = ctx.ui.kpi(ctx.kpis, { label: '2050년 순배출', unit: 'MtCO₂eq' });
      const kCum   = ctx.ui.kpi(ctx.kpis, { label: '누적배출 2018~2050', unit: 'GtCO₂' });
      const kBurn  = ctx.ui.kpi(ctx.kpis, { label: '탄소예산 소진율', unit: '%', bar: 0 });
      const kTemp  = ctx.ui.kpi(ctx.kpis, { label: '전지구 기온 기여', unit: '℃' });

      /* ── 5. 갱신 함수 — 3D · 차트 · KPI · 상태줄을 한 번에 ──*/
      let last = null;

      function render(res) {
        last = res;

        /* --- 3D: series.data 만 교체 --- */
        const d0 = [], d1 = [];
        X3D.forEach(function (y, xi) {
          const i = y - Y0;
          res.secPath.forEach(function (s, yi) { d0.push([xi, yi, U.round(s.vals[i], 2)]); });
          d1.push([xi, SEC.length, U.round(res.rem[i], 2)]);
        });
        ec.setOption({ series: [{ data: d0 }, { data: d1 }] }, false);

        /* --- 보조 차트 --- */
        lineChart.data.datasets[0].data = res.net.map(function (v) { return U.round(v, 1); });
        lineChart.update('none');
        barChart.data.datasets[0].data = res.sec2030.map(function (v) { return U.round(v, 1); });
        barChart.update('none');

        /* --- KPI --- */
        const gap = res.net2030 - T2030;
        kNet30.set(U.fmt(res.net2030, 1), {
          tone: res.ok2030 ? 'ok' : 'bad',
          sub: 'NDC 목표 436.6 대비 ' + (gap <= 0 ? U.fmt(gap, 1) + ' (달성 ✓)' : '+' + U.fmt(gap, 1) + ' (초과 ✗)')
        });
        kCut30.set(U.fmt(res.cut2030, 1), {
          tone: res.cut2030 >= 40 ? 'ok' : (res.cut2030 >= 30 ? 'mid' : 'bad'),
          bar: U.clamp(res.cut2030 / 40, 0, 1),
          sub: '막대는 40% 목표 달성도 · 2050년 ' + U.fmt(res.cut2050, 1) + '%'
        });
        kNet50.set(U.fmt(res.net2050, 1), {
          tone: res.net2050 <= 0 ? 'ok' : (res.net2050 <= 50 ? 'mid' : 'bad'),
          sub: res.net2050 <= 0 ? '순배출 0 이하 — 탄소중립 달성' : '아직 ' + U.fmt(res.net2050, 1) + ' MtCO₂ 남음'
        });
        kCum.set(U.fmt(res.cum, 2), {
          tone: res.cum <= 8 ? 'ok' : (res.cum <= 12 ? 'mid' : 'bad'),
          sub: '연평균 ' + U.fmt(res.cum * 1000 / (YCUM - Y0 + 1), 0) + ' MtCO₂/년'
        });
        kBurn.set(U.fmt(res.burn, 0), {
          tone: res.burn <= 100 ? 'ok' : (res.burn <= 200 ? 'mid' : 'bad'),
          bar: U.clamp(res.burn / 100, 0, 1),
          sub: '한국 몫 예산 ' + U.fmt(BUDGET_KR, 2) + ' GtCO₂ 중 ' + U.fmt(res.cumB, 2) + ' GtCO₂ 사용(2020~2050)'
        });
        kTemp.set(U.fmt(res.dT, 4), {
          tone: 'accent',
          sub: '누적 ' + U.fmt(res.cum, 2) + ' GtCO₂ × TCRE 0.45℃/1000GtCO₂'
        });

        /* --- 상태줄 --- */
        ctx.setStatus(
          '2030년 ' + U.fmt(res.net2030, 0) + ' MtCO₂ (' + (res.ok2030 ? '목표 달성' : '목표 초과') + ')' +
          ' · 2050년 ' + U.fmt(res.net2050, 0) + ' MtCO₂' +
          ' · 탄소중립 도달 ' + (res.zeroYear ? res.zeroYear + '년' : '미도달') +
          ' · 누적 ' + U.fmt(res.cum, 2) + ' GtCO₂ (예산의 ' + U.fmt(res.burn, 0) + '%)'
        );
      }

      const refresh = U.raf(function () { render(compute(P)); });

      /* ── 6. 조작 패널 ────────────────────────────────────────────*/
      const gPre = ctx.ui.group(ctx.controls, '🧭 시나리오 프리셋');
      const secSliders = {};
      let sSink, sCcus, sIntl, sShape, sTarget;

      const seg = ctx.ui.segment(gPre, {
        label: '한 번에 설정하기', value: 'ndc',
        options: [{ v: 'bau', t: '현행유지(BAU)' }, { v: 'ndc', t: 'NDC 달성' }, { v: 'strong', t: '강화(1.5℃)' }],
        help: '버튼을 누르면 아래 슬라이더 12개가 한꺼번에 바뀝니다. 이후 슬라이더를 직접 조절해 나만의 경로를 만들어 보세요.',
        onChange: function (v) { applyPreset(v); }
      });

      function applyPreset(key) {
        const pr = PRESETS[key];
        if (!pr) return;
        SEC.forEach(function (s) {
          const v = pr.r ? (pr.r[s.id] || 0) : 0;
          P.r[s.id] = v;
          secSliders[s.id].set(v, true);
        });
        P.sink = pr.sink; sSink.set(pr.sink, true);
        P.ccus = pr.ccus; sCcus.set(pr.ccus, true);
        P.intl = pr.intl; sIntl.set(pr.intl, true);
        P.s = pr.s;       sShape.set(pr.s, true);
        P.T = pr.T;       sTarget.set(pr.T, true);
        refresh();
      }

      /* --- 부문별 2050 감축률 8개 --- */
      const gSec = ctx.ui.group(ctx.controls, '🏭 부문별 감축률 (2050년, 2018 대비)');
      ctx.ui.note(gSec, '0% = 2018년 수준 그대로, 100% = 그 부문 배출을 완전히 없앰. 초기값은 2030 NDC 부문 목표를 통과하는 곡선을 2050까지 연장한 값입니다.');
      SEC.forEach(function (s) {
        secSliders[s.id] = ctx.ui.slider(gSec, {
          label: s.icon + ' ' + s.name, min: 0, max: 100, step: 1, value: P.r[s.id], unit: '%',
          help: s.note + (s.e2018 > 0
            ? ' (2018년 ' + U.fmt(s.e2018, 1) + ' MtCO₂eq)'
            : ' (2018년 배출 0 → 2030년 ' + U.fmt(H2BASE, 1) + ' MtCO₂eq를 기준 배출로 사용)'),
          onChange: function (v) { P.r[s.id] = v; refresh(); }
        });
      });

      /* --- 흡수·제거 3개 --- */
      const gRem = ctx.ui.group(ctx.controls, '🌳 흡수원 · CCUS · 국외감축 (목표연도 기준)');
      sSink = ctx.ui.slider(gRem, {
        label: '🌳 산림 등 흡수원', min: 0, max: 60, step: 0.5, value: P.sink, unit: 'MtCO₂',
        help: '2018년 실적은 41.3 MtCO₂. 산림 노령화로 그냥 두면 줄어듭니다. 숲가꾸기·신규조림으로 얼마나 유지할지 정해 보세요.',
        onChange: function (v) { P.sink = v; refresh(); }
      });
      sCcus = ctx.ui.slider(gRem, {
        label: '🧪 CCUS(탄소 포집·저장)', min: 0, max: 120, step: 1, value: P.ccus, unit: 'MtCO₂',
        help: '2030 NDC에 11.2 MtCO₂ 반영. 2050 시나리오에서는 55~85 MtCO₂ 수준을 가정합니다(기술·저장소 확보 불확실).',
        onChange: function (v) { P.ccus = v; refresh(); }
      });
      sIntl = ctx.ui.slider(gRem, {
        label: '🌐 국외감축', min: 0, max: 80, step: 1, value: P.intl, unit: 'MtCO₂',
        help: '파리협정 6조에 따라 해외에서 확보하는 감축 실적. 국내 감축 노력을 대체한다는 비판이 있습니다.',
        onChange: function (v) { P.intl = v; refresh(); }
      });

      /* --- 곡선 형태 · 목표연도 --- */
      const gCur = ctx.ui.group(ctx.controls, '📐 감축 곡선 · 목표연도');
      sShape = ctx.ui.slider(gCur, {
        label: '곡선 형태 (조기 ↔ 후기 감축)', min: 0.3, max: 3.0, step: 0.05, value: P.s, unit: '',
        fmt: function (v) { return U.fmt(v, 2) + (v < 0.9 ? ' 조기' : (v > 1.15 ? ' 후기' : ' 직선')); },
        help: 's < 1 이면 앞당겨 감축(누적배출 감소), s > 1 이면 뒤로 미룸(누적배출 증가). 최종 도착점이 같아도 누적배출은 크게 달라집니다.',
        onChange: function (v) { P.s = v; refresh(); }
      });
      sTarget = ctx.ui.slider(gCur, {
        label: '목표연도 (탄소중립 시점)', min: 2040, max: 2060, step: 1, value: P.T, unit: '년',
        fmt: function (v) { return String(Math.round(v)); },
        help: '감축률 100%가 완성되는 해입니다. 2050년보다 늦추면 2050년에 순배출이 남습니다.',
        onChange: function (v) { P.T = v; refresh(); }
      });

      ctx.ui.buttonRow(gCur, [
        { label: 'NDC 기본값으로', onClick: function () { seg.set('ndc'); } },
        { label: '1.5℃ 정합 경로', variant: 'accent', onClick: function () { seg.set('strong'); } }
      ]);

      ctx.ui.legend(ctx.controls, [
        { c: '#3ddc97', t: '내 시나리오' }, { c: '#f87171', t: 'BAU' },
        { c: '#fbbf24', t: 'NDC 목표점' }, { c: '#22d3ee', t: '흡수·제거' }
      ]);

      /* ── 7. 「🧮 계산식」 탭 ────────────────────────────────────*/
      ctx.ui.formula(ctx.info, {
        title: '① 감축 진행률 (S곡선)',
        desc: '2018년(진행률 0)에서 목표연도 T(진행률 1)까지 감축이 얼마나 진행됐는지를 0~1로 나타냅니다.',
        eq: ['f(t) = [ (t − 2018) / (T − 2018) ]^s   ,  0 ≤ f ≤ 1'],
        list: [
          't : 연도, T : 목표연도(2040~2060 슬라이더)',
          's : 곡선 형태 (s &lt; 1 조기감축, s = 1 직선, s &gt; 1 후기감축)',
          '목표연도 이후에는 f = 1 로 고정(감축 완료 상태 유지)'
        ]
      });
      ctx.ui.formula(ctx.info, {
        title: '② 부문 배출 · 제거량 · 순배출',
        desc: '부문별 최종 감축률 r_s 를 진행률 f(t)로 나눠 연도별 배출을 만듭니다.',
        eq: [
          'E_s(t) = E_s,2018 × ( 1 − r_s × f(t) )',
          'R_ccus(t) = R_ccus,목표 × f(t)',
          'R_sink(t) = 41.3 + ( R_sink,목표 − 41.3 ) × [ 0.5·u + 0.5·f(t) ]',
          'Net(t) = Σ_s E_s(t) − Σ_j R_j(t)'
        ],
        list: [
          'E_s,2018 : 2018년 부문 배출(전환 269.6 · 산업 260.5 · 수송 98.1 …) MtCO₂eq',
          'r_s : 부문별 2050 감축률(슬라이더 0~100%)',
          'u = (t−2018)/(T−2018) : 정규화 시간. 흡수원은 실적에서 출발하므로 선형과 S곡선을 반반 혼합',
          '수소 부문은 2018년 배출이 0이므로 2030년 NDC 값 7.6 MtCO₂eq를 기준 배출로 두고 2018→2030 선형 등장 후 감축률을 적용'
        ]
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 누적배출 → 기온 기여',
        desc: '기온 상승은 "매년 배출량"이 아니라 "누적 배출량"에 거의 비례합니다(TCRE 관계).',
        eq: [
          'Cum = Σ_{t=2018}^{2050} Net(t) ÷ 1000   [GtCO₂]',
          'ΔT = Cum × TCRE / 1000 ,  TCRE = 0.45 ℃ / 1000 GtCO₂'
        ],
        list: [
          '연간값(MtCO₂)을 그대로 더한 뒤 1000으로 나눠 GtCO₂로 환산합니다',
          'ΔT 는 한국 배출이 전지구 평균기온에 더하는 몫이며, 한국의 기온 상승폭이 아닙니다'
        ]
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 한국 몫 탄소예산',
        desc: '1.5℃를 지키려면 전 세계가 쓸 수 있는 배출량이 정해져 있습니다. 이를 인구수로 균등 배분한 값이 기준선입니다.',
        eq: [
          '예산(한국) = 500 GtCO₂ × 0.65% ≈ 3.25 GtCO₂',
          '소진율 = Σ_{t=2020}^{2050} Net(t) ÷ 1000 ÷ 3.25 × 100 [%]'
        ],
        list: [
          '500 GtCO₂ : IPCC AR6 기준 2020년 초 잔여 탄소예산(1.5℃, 50% 확률)',
          '0.65% : 한국 인구 약 5,170만 ÷ 세계 약 79.5억',
          '예산 기준연도가 2020년이므로 소진율은 2020년부터 합산합니다'
        ]
      });
      ctx.ui.note(ctx.info,
        '⚠️ <b>1인당 균등 배분 가정입니다.</b> 형평성 기준을 무엇으로 잡느냐(누적 책임, 지불 능력, GDP 대비 등)에 따라 한국 몫 예산은 2~3배까지 달라질 수 있습니다. 이 시뮬레이터의 소진율은 여러 관점 중 하나일 뿐입니다.', 'warn');
      ctx.ui.note(ctx.info,
        '⚠️ 부문 간 상호작용(전력 배출계수가 떨어지면 건물·수송 배출도 함께 줄어드는 효과), 감축 비용, 계통 제약, 국제 규범은 반영하지 않은 <b>교육용 단순 모형</b>입니다. 실제 정책 수립에는 상향식 부문 모형이 사용됩니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>2018년 부문별 배출 · 2030 부문 목표</b>: 온실가스종합정보센터(GIR) 국가 인벤토리 및 2021년 NDC 상향안 근사값 (총 727.6 → 436.6 MtCO₂eq, 40% 감축)',
        '<b>2050 흡수·제거 기본값</b>: 2050 탄소중립 시나리오에서 인용되는 범위(흡수원 25 안팎, CCUS 55~85, 국외감축 33 안팎)를 슬라이더 기본값으로 사용',
        '<b>잔여 탄소예산 500 GtCO₂</b>: IPCC AR6 WG1 Table SPM.2 (1.5℃, 50% 확률, 2020년 초 기준)',
        '<b>TCRE 0.45℃/1000GtCO₂</b>: IPCC AR6 누적배출–기온 선형관계 중앙값 근사',
        '<b>BAU 기준선</b>: 부문 배출을 2018년 수준으로 고정하고 산림 흡수량만 노령화로 2050년 20 MtCO₂까지 감소시킨 가정값(공식 전망 아님)',
        '<b>수소 부문</b>: 2018년에는 없던 배출원으로, 2030 NDC 값 7.6 MtCO₂eq을 기준으로 모형화'
      ]);

      /* ── 8. 내보내기 · 리셋 · 첫 렌더 ──────────────────────*/
      ctx.registerExport(function () {
        if (!last) last = compute(P);
        const head = ['연도'].concat(SEC.map(function (s) { return s.name + '(MtCO2eq)'; }))
          .concat(REM.map(function (j) { return j.name + '(제거,MtCO2eq)'; }))
          .concat(['총배출', '총제거', '순배출', 'BAU 순배출']);
        const rows = [head];
        YEARS.forEach(function (y, i) {
          const r = [y];
          last.secPath.forEach(function (s) { r.push(U.round(s.vals[i], 2)); });
          last.remPath.forEach(function (j) { r.push(U.round(j.vals[i], 2)); });
          r.push(U.round(last.emit[i], 2), U.round(last.rem[i], 2),
                 U.round(last.net[i], 2), U.round(BAU[i], 2));
          rows.push(r);
        });
        rows.push([]);
        rows.push(['누적배출 2018~2050(GtCO2)', U.round(last.cum, 3)]);
        rows.push(['탄소예산 소진율(%)', U.round(last.burn, 1)]);
        rows.push(['기온 기여(C)', U.round(last.dT, 5)]);
        return rows;
      });

      ctx.registerReset(function () {
        ec.setOption({ grid3D: { viewControl: { distance: 170, alpha: 22, beta: 35 } } }, false);
        seg.set('ndc');
        ctx.notify('시야와 슬라이더를 NDC 기본값으로 되돌렸습니다');
      });

      /* 첫 화면은 지연 없이 바로 그린다(빈 화면 방지) */
      render(compute(P));
    }
  });
})(window.ClimateSim);
