/* =====================================================================
   전력수급·발전믹스 시뮬레이터 — 12개월 대표일 × 24시간 급전(給電) 모사
   사용 라이브러리: Plotly.js 3D(surface), Chart.js 4
   핵심 계산식
     · 수요        D(m,h) = P_peak·(1+g)·L_s(h)·k_m·(1 − DR·[피크시간])
     · 잔여부하    NetLoad(m,h) = D(m,h) − (P_pv + P_wind)          ← 덕커브
     · 급전순위    원자력(경직) → 석탄 → LNG → 수소 → ESS 방전 → 공급부족(ENS)
     · 배출계수    EF = Σ(E_i·co2_i) / ΣE_i   [gCO₂/kWh]
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'power-mix',
    title: '전력수급·발전믹스 시뮬레이터',
    icon: '⚡',
    category: 'energy',
    tags: ['발전믹스', '전력수급', '급전', '덕커브', '출력제약', '재생에너지', 'power mix', 'dispatch'],
    libs: ['Plotly.js 3D', 'Chart.js 4'],
    needs: ['plotly', 'chart'],
    summary: '설비용량을 바꿔 재생에너지 비중·출력제약·배출계수를 계산합니다.',

    async mount(ctx) {
      const U = ctx.util;
      const D = ctx.data.power;               /* 전력 데이터 묶음 */
      const S = {};                           /* 발전원 id → 속성 */
      D.sources.forEach(function (s) { S[s.id] = s; });

      /* =================================================================
         0. 상수 · 계절 계수
         ----------------------------------------------------------------
         MK_LOAD : 월별 최대수요 계수(연간 최대수요 = 1.0 기준).
                   1·2·7·8·12월이 높고 4·5·10월이 낮은 국내 패턴.
         MK_PV   : 태양광 월계수(여름 1.10 / 겨울 0.75)
         MK_W    : 풍력 월계수(겨울 1.20 / 여름 0.85)
      ================================================================= */
      const MDAY    = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
      const MK_LOAD = [0.97, 0.93, 0.88, 0.80, 0.78, 0.88, 0.96, 1.00, 0.88, 0.80, 0.86, 0.96];
      const MK_PV   = [0.75, 0.75, 1.00, 1.00, 1.00, 1.10, 1.10, 1.10, 1.00, 1.00, 1.00, 0.75];
      const MK_W    = [1.20, 1.20, 1.00, 1.00, 1.00, 0.85, 0.85, 0.85, 1.00, 1.00, 1.00, 1.20];
      const AVAIL   = 0.95;                    /* 정비·고장 반영 가용률 */
      const ETA1    = Math.sqrt(0.88);         /* ESS 편도 효율(왕복 0.88) */
      const HOURS   = U.range(24);             /* 0…23 */
      const MONTHS  = U.range(12, 1);          /* 1…12 */

      function seasonOf(m) {                   /* m: 0(1월)…11(12월) */
        if (m >= 5 && m <= 7) return 'summer'; /* 6·7·8월 */
        if (m >= 11 || m <= 1) return 'winter';/* 12·1·2월 */
        return 'mid';
      }
      function windDiurnal(h) {                /* 약한 일변동(오후에 강함) */
        return 1 + 0.25 * Math.sin(2 * Math.PI * (h - 3) / 24);
      }

      /* --- 정규화 계수: 일중 형상을 유지하면서 "연간 이용률"을 데이터값에 맞춘다 ---
         solarShape 는 맑은 날 형상이라 그대로 쓰면 이용률이 32%가 되어 실적(15.5%)의
         두 배가 된다. 따라서 8760시간 가중평균이 cf 와 같아지도록 k 를 구해 곱한다. */
      let pvAcc = 0, wAcc = 0;
      for (let m = 0; m < 12; m++) {
        for (let h = 0; h < 24; h++) {
          pvAcc += D.solarShape[h] * MK_PV[m] * MDAY[m];
          wAcc  += windDiurnal(h) * MK_W[m] * MDAY[m];
        }
      }
      const K_PV = S.solar.cf / (pvAcc / 8760);   /* ≈ 0.50 */
      const K_W  = 1 / (wAcc / 8760);             /* ≈ 0.99 */

      /* =================================================================
         1. 파라미터 (슬라이더가 바꾸는 값)
      ================================================================= */
      const P = {
        nuclear: S.nuclear.capGW, coal: S.coal.capGW, lng: S.lng.capGW,
        solar: S.solar.capGW, windOn: S.windOn.capGW, windOff: S.windOff.capGW, h2: 0,
        growth: 0, essGWh: 0, essGW: 0, dr: 0, month: 8
      };
      const PRESETS = {
        now:   { nuclear: 24.7, coal: 38.1, lng: 44.3, solar: 27,  windOn: 2,  windOff: 0.15, h2: 0,  growth: 0,  essGWh: 0,  essGW: 0,  dr: 0 },
        p2030: { nuclear: 28.9, coal: 31.7, lng: 60.6, solar: 46.5, windOn: 8,  windOff: 11.3, h2: 2,  growth: 0, essGWh: 8,  essGW: 4,  dr: 2 },
        p2036: { nuclear: 31.7, coal: 21.3, lng: 64.6, solar: 65.7, windOn: 14, windOff: 20,   h2: 10, growth: 5, essGWh: 24, essGW: 12, dr: 4 },
        re80:  { nuclear: 8,    coal: 0,    lng: 22,   solar: 120, windOn: 50, windOff: 115,  h2: 14, growth: -5, essGWh: 60, essGW: 30, dr: 10 }
      };

      /* =================================================================
         2. 순수 계산 함수 — DOM·3D 를 만지지 않는다
      ================================================================= */
      function zeros() {
        return Array.from({ length: 12 }, function () { return new Array(24).fill(0); });
      }

      function compute(p) {
        const H = {};
        ['D', 'pv', 'wOn', 'wOff', 'nuc', 'hyd', 'bio', 'coal', 'lng', 'h2',
         'essC', 'essD', 'curt', 'ens', 'net', 'soc'].forEach(function (k) { H[k] = zeros(); });

        /* ---- ② 시간별 수요: 먼저 보정 없는 값으로 연간 최대수요를 찾고, 피크시간에만 DR ---- */
        const peak = D.peakGW2023 * (1 + p.growth / 100);
        const raw = zeros();
        let rawMax = 0;
        for (let m = 0; m < 12; m++) {
          const L = D.loadShape[seasonOf(m)];
          for (let h = 0; h < 24; h++) {
            raw[m][h] = peak * L[h] * MK_LOAD[m];
            if (raw[m][h] > rawMax) rawMax = raw[m][h];
          }
        }
        const drTh = rawMax * 0.95;            /* 연간 최대수요의 95% 이상을 '피크시간'으로 본다 */
        let peakD = 0, mp = 0, hp = 0;
        for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) {
          H.D[m][h] = raw[m][h] * (raw[m][h] >= drTh ? (1 - p.dr / 100) : 1);
          if (H.D[m][h] > peakD) { peakD = H.D[m][h]; mp = m; hp = h; }
        }

        /* ---- ③ 변동재생 + 상시 재생(수력·바이오) ---- */
        const hyd = S.hydro.capGW * S.hydro.cf;   /* 유입식 상시출력 근사 (GW) */
        const bio = S.bio.capGW * S.bio.cf;
        let potPv = 0, potW = 0;                  /* 잠재발전량(감발 전, GWh/년) */
        for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) {
          H.pv[m][h]   = p.solar * K_PV * D.solarShape[h] * MK_PV[m];
          const wd = windDiurnal(h) * MK_W[m] * K_W;
          H.wOn[m][h]  = p.windOn * S.windOn.cf * wd;
          H.wOff[m][h] = p.windOff * S.windOff.cf * wd;
          H.hyd[m][h]  = hyd; H.bio[m][h] = bio;
          /* ---- ④ 잔여부하(덕커브) : 변동재생만 뺀 값 ---- */
          H.net[m][h]  = H.D[m][h] - (H.pv[m][h] + H.wOn[m][h] + H.wOff[m][h]);
          potPv += H.pv[m][h] * MDAY[m];
          potW  += (H.wOn[m][h] + H.wOff[m][h]) * MDAY[m];
        }

        /* ---- ⑤~⑦ 급전순위 + ESS + 출력제약 (288시간 순차) ---- */
        const aNuc = p.nuclear * AVAIL, aCoal = p.coal * AVAIL,
              aLng = p.lng * AVAIL,     aH2 = p.h2 * AVAIL;
        const mustRun = aNuc + hyd + bio;      /* 경직성 전원 최소출력 (GW) */
        let soc = p.essGWh * 0.5;              /* 초기 충전량 50% */
        let curtNuc = 0, curtPv = 0, curtW = 0;
        let minMarg = Infinity, mrM = 0, mrH = 0;   /* 연중 가장 빡빡한 시각 */

        for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) {
          /* --- 공급예비율은 "가장 빡빡한 시각" 기준. 감발 전 값으로 먼저 계산 --- */
          H.soc[m][h] = soc;                   /* 시간 시작 시점 충전량 */
          const capH = aNuc + aCoal + aLng + aH2 + hyd + bio
                     + H.pv[m][h] + H.wOn[m][h] + H.wOff[m][h]
                     + Math.min(p.essGW, soc * ETA1);
          const marg = H.D[m][h] > 0 ? (capH - H.D[m][h]) / H.D[m][h] : 0;
          if (marg < minMarg) { minMarg = marg; mrM = m; mrH = h; }

          let nuc = aNuc;
          let res = H.net[m][h] - hyd - bio - nuc;

          if (res < 0) {                        /* --- 잉여: 충전 → 감발 --- */
            let sur = -res;
            const room = (p.essGWh - soc) / ETA1;
            const chg = Math.max(0, Math.min(sur, p.essGW, room));
            soc += chg * ETA1; sur -= chg; H.essC[m][h] = chg;
            if (sur > 1e-9) {
              const vre = H.pv[m][h] + H.wOn[m][h] + H.wOff[m][h];
              const cut = Math.min(sur, vre);
              if (vre > 1e-9) {
                const fp = H.pv[m][h] / vre, wT = H.wOn[m][h] + H.wOff[m][h];
                H.pv[m][h] -= cut * fp;
                if (wT > 1e-9) {
                  const cw = cut * (1 - fp);
                  H.wOn[m][h]  -= cw * H.wOn[m][h] / wT;
                  H.wOff[m][h] -= cw * H.wOff[m][h] / wT;
                }
                curtPv += cut * fp * MDAY[m];
                curtW  += cut * (1 - fp) * MDAY[m];
              }
              H.curt[m][h] = cut; sur -= cut;
              /* 그래도 남으면 원자력을 감발(실제 계통에서 마지막 수단) */
              if (sur > 1e-9) { nuc = Math.max(0, nuc - sur); curtNuc += sur * MDAY[m]; }
            }
          } else {                              /* --- 부족: 석탄 → LNG → 수소 → ESS --- */
            const c = Math.min(res, aCoal); H.coal[m][h] = c; res -= c;
            const l = Math.min(res, aLng);  H.lng[m][h]  = l; res -= l;
            const g = Math.min(res, aH2);   H.h2[m][h]   = g; res -= g;
            if (res > 1e-9) {
              const dis = Math.max(0, Math.min(res, p.essGW, soc * ETA1));
              soc -= dis / ETA1; H.essD[m][h] = dis; res -= dis;
            }
            H.ens[m][h] = Math.max(0, res);
          }
          H.nuc[m][h] = nuc;
        }

        /* ---- ⑧ 연간 환산 (대표일 1시간 = 1 GWh, 월 일수 곱) ---- */
        const gen = { nuclear: 0, coal: 0, lng: 0, h2: 0, hydro: 0, bio: 0, solar: 0, windOn: 0, windOff: 0 };
        let served = 0, essD = 0, essC = 0, curt = 0, ens = 0;
        for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) {
          const d = MDAY[m];
          gen.nuclear += H.nuc[m][h] * d;  gen.coal += H.coal[m][h] * d;
          gen.lng     += H.lng[m][h] * d;  gen.h2   += H.h2[m][h] * d;
          gen.hydro   += H.hyd[m][h] * d;  gen.bio  += H.bio[m][h] * d;
          gen.solar   += H.pv[m][h] * d;
          gen.windOn  += H.wOn[m][h] * d;  gen.windOff += H.wOff[m][h] * d;
          served += H.D[m][h] * d; essD += H.essD[m][h] * d;
          essC   += H.essC[m][h] * d; curt += H.curt[m][h] * d; ens += H.ens[m][h] * d;
        }
        let tot = 0, co2Acc = 0, costAcc = 0;
        Object.keys(gen).forEach(function (k) {
          tot += gen[k]; co2Acc += gen[k] * S[k].co2; costAcc += gen[k] * S[k].lcoe;
        });
        const renew = gen.solar + gen.windOn + gen.windOff + gen.hydro + gen.bio;

        return {
          H: H, gen: gen, mustRun: mustRun,
          totGWh: tot, servedGWh: served, renewGWh: renew,
          renewShare: tot > 0 ? renew / tot * 100 : 0,
          curtGWh: curt, curtPv: curtPv, curtW: curtW, curtNuc: curtNuc,
          curtRate: (potPv + potW) > 0 ? curt / (potPv + potW) * 100 : 0,
          ef: tot > 0 ? co2Acc / tot : 0,                    /* gCO₂/kWh */
          cost: tot > 0 ? costAcc / tot : 0,                 /* 원/kWh */
          emitMt: co2Acc / 1e6,                              /* GWh·g/kWh → MtCO₂ */
          reserve: isFinite(minMarg) ? minMarg * 100 : 0,
          margM: mrM + 1, margH: mrH,
          peakD: peakD, peakM: mp + 1, peakH: hp,
          essD: essD, essC: essC, ensGWh: ens
        };
      }

      /* =================================================================
         3. 3D (Plotly surface) — 잔여부하 지형 + 최소출력 평면
      ================================================================= */
      const CSCALE = [[0, '#1d4ed8'], [0.3, '#22d3ee'], [0.55, '#3ddc97'], [0.8, '#fbbf24'], [1, '#f87171']];

      function traces(r) {
        const plane = Array.from({ length: 12 }, function () { return new Array(24).fill(r.mustRun); });
        let lo = Infinity, hi = -Infinity;
        for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) {
          if (r.H.net[m][h] < lo) lo = r.H.net[m][h];
          if (r.H.net[m][h] > hi) hi = r.H.net[m][h];
        }
        return [
          { type: 'surface', name: '잔여부하', x: HOURS, y: MONTHS, z: r.H.net,
            colorscale: CSCALE, cmin: Math.min(lo, 0), cmax: Math.max(hi, r.mustRun),
            colorbar: { title: 'GW', len: 0.62, thickness: 10, x: 0.99 },
            contours: { z: { show: true, usecolormap: true, width: 1 } },
            hovertemplate: '%{y}월 %{x}시<br>잔여부하 %{z:.1f} GW<extra></extra>' },
          { type: 'surface', name: '최소출력', x: HOURS, y: MONTHS, z: plane,
            opacity: 0.26, showscale: false,
            colorscale: [[0, '#f472b6'], [1, '#f472b6']],
            hovertemplate: '경직성 전원 최소출력 %{z:.1f} GW<extra></extra>' }
        ];
      }
      function layoutOf() {
        /* 갱신(react) 때 카메라를 다시 지정하면 각도가 리셋되므로,
           현재 보고 있는 각도를 그대로 읽어서 되돌려 넣는다. */
        const L = ctx.stage.layout;
        const cam = (L && L.scene && L.scene.camera) ? L.scene.camera
                  : { eye: { x: 1.75, y: -1.55, z: 0.95 } };
        return {
          uirevision: 'keep', showlegend: false,
          paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)',
          margin: { l: 0, r: 0, t: 6, b: 0 },
          scene: {
            xaxis: { title: '시각 (시)', dtick: 3, gridcolor: '#26355a' },
            yaxis: { title: '월', dtick: 1, gridcolor: '#26355a' },
            zaxis: { title: '잔여부하 (GW)', gridcolor: '#26355a' },
            aspectmode: 'manual', aspectratio: { x: 1.5, y: 1.15, z: 0.72 },
            camera: cam
          }
        };
      }

      /* =================================================================
         4. KPI · 보조 차트 준비
      ================================================================= */
      const kRen  = ctx.ui.kpi(ctx.kpis, { label: '재생에너지 발전비중', unit: '%', bar: 0 });
      const kCur  = ctx.ui.kpi(ctx.kpis, { label: '출력제약률', unit: '%', bar: 0 });
      const kEf   = ctx.ui.kpi(ctx.kpis, { label: '계통 배출계수', unit: 'gCO₂/kWh', bar: 0 });
      const kCost = ctx.ui.kpi(ctx.kpis, { label: '평균 발전원가', unit: '원/kWh', bar: 0 });
      const kRes  = ctx.ui.kpi(ctx.kpis, { label: '공급예비율 (연중 최저)', unit: '%', bar: 0 });
      const kEmit = ctx.ui.kpi(ctx.kpis, { label: '연간 배출량', unit: 'MtCO₂', bar: 0, tone: 'accent' });

      const row = ctx.auxRow();
      const box1 = ctx.auxBox({ host: row, height: 260,
        title: '📊 대표일 급전 구성 (선택한 월)',
        note: '아래에서 위로 쌓은 면적이 발전원별 출력, 붉은 점선이 전력수요입니다. 수요선이 면적보다 높으면 공급부족입니다.' });
      const box2 = ctx.auxBox({ host: row, height: 260,
        title: '🥯 연간 발전량 비중',
        note: '출력제약(감발) 후 실제 급전된 발전량 기준입니다.' });

      const STACK = [
        { k: 'nuc',  t: '원자력',        c: S.nuclear.color },
        { k: 'hyd',  t: '수력',          c: S.hydro.color },
        { k: 'bio',  t: '바이오',        c: S.bio.color },
        { k: 'pv',   t: '태양광',        c: S.solar.color },
        { k: 'wind', t: '풍력',          c: S.windOff.color },
        { k: 'coal', t: '석탄',          c: S.coal.color },
        { k: 'lng',  t: 'LNG',           c: S.lng.color },
        { k: 'h2',   t: '수소·암모니아', c: S.h2.color },
        { k: 'essD', t: 'ESS 방전',      c: '#e879f9' }
      ];
      const DKEYS = ['nuclear', 'hydro', 'bio', 'solar', 'windOn', 'windOff', 'coal', 'lng', 'h2'];

      function rgba(hex, a) {
        const c = hex.replace('#', '');
        return 'rgba(' + parseInt(c.slice(0, 2), 16) + ',' + parseInt(c.slice(2, 4), 16) + ',' +
               parseInt(c.slice(4, 6), 16) + ',' + a + ')';
      }
      function valOf(r, k, m, h) {
        return k === 'wind' ? (r.H.wOn[m][h] + r.H.wOff[m][h]) : r.H[k][m][h];
      }
      /* 누적값 + fill:'-1' 로 stacked area 를 만든다 (수요선은 쌓이지 않도록 별도 dataset) */
      function stacked(r, mi) {
        const cum = new Array(24).fill(0);
        return STACK.map(function (s) {
          for (let h = 0; h < 24; h++) cum[h] += valOf(r, s.k, mi, h);
          return cum.slice();
        });
      }

      let ch1 = null, ch2 = null, plotReady = false, last = null;

      /* =================================================================
         5. 화면 갱신
      ================================================================= */
      function render(r) {
        const tone = function (v, good, mid, inv) {
          const ok = inv ? v <= good : v >= good, md = inv ? v <= mid : v >= mid;
          return ok ? 'ok' : (md ? 'mid' : 'bad');
        };
        kRen.set(U.fmt(r.renewShare, 1), { tone: tone(r.renewShare, 30, 20), bar: r.renewShare / 100,
          sub: '재생발전 ' + U.fmt(r.renewGWh / 1000, 1) + ' TWh' });
        kCur.set(U.fmt(r.curtRate, 2), { tone: tone(r.curtRate, 2, 6, true), bar: r.curtRate / 20,
          sub: '버린 전력 ' + U.fmt(r.curtGWh / 1000, 2) + ' TWh/년' });
        kEf.set(U.fmt(r.ef, 0), { tone: tone(r.ef, 250, 400, true), bar: 1 - r.ef / 700,
          sub: '2023 실적 약 440' });
        kCost.set(U.fmt(r.cost, 1), { tone: tone(r.cost, 115, 150, true), bar: r.cost / 250,
          sub: '평균 판매단가 약 ' + D.tariff.general + '원' });
        kRes.set(U.fmt(r.reserve, 1), { tone: tone(r.reserve, 15, 8), bar: (r.reserve + 20) / 80,
          sub: r.ensGWh > 1 ? '⚠ 공급부족 ' + U.fmt(r.ensGWh, 0) + ' GWh/년'
                            : '가장 빡빡한 시각 ' + r.margM + '월 ' + r.margH + '시' });
        kEmit.set(U.fmt(r.emitMt, 1), { tone: tone(r.emitMt, 100, 180, true), bar: r.emitMt / 300,
          sub: '2018 전환부문 269.6' });

        ctx.setStatus('총발전 ' + U.fmt(r.totGWh / 1000, 0) + ' TWh · 최대수요 ' + U.fmt(r.peakD, 1) +
          ' GW(' + r.peakM + '월 ' + r.peakH + '시) · 경직성 최소출력 ' + U.fmt(r.mustRun, 1) +
          ' GW · ESS 방전 ' + U.fmt(r.essD, 0) + ' GWh' + (r.ensGWh > 1 ? ' · ⚠공급부족 발생' : ''));

        /* --- 보조차트 1: 선택 월의 24시간 급전 구성 --- */
        if (ch1) {
          const mi = P.month - 1, sd = stacked(r, mi);
          sd.forEach(function (arr, i) { ch1.data.datasets[i].data = arr; });
          ch1.data.datasets[STACK.length].data = r.H.D[mi].slice();
          let mx = 0;
          for (let h = 0; h < 24; h++) mx = Math.max(mx, r.H.D[mi][h], sd[sd.length - 1][h]);
          ch1.options.scales.y.max = Math.ceil(mx * 1.12 / 10) * 10;
          ch1.options.plugins.title.text = P.month + '월 대표일 (단위: GW)';
          ch1.update('none');
        }
        /* --- 보조차트 2: 연간 발전량 비중 --- */
        if (ch2) {
          const keys = DKEYS.filter(function (k) { return r.gen[k] > 1; });
          ch2.data.labels = keys.map(function (k) { return S[k].name; });
          ch2.data.datasets[0].data = keys.map(function (k) { return +(r.gen[k] / 1000).toFixed(1); });
          ch2.data.datasets[0].backgroundColor = keys.map(function (k) { return S[k].color; });
          ch2.update('none');
        }
        /* --- 3D 갱신: newPlot 재호출 대신 react (카메라 유지) --- */
        if (plotReady && window.Plotly) {
          try { window.Plotly.react(ctx.stage, traces(r), layoutOf()); }
          catch (e) { console.warn('[power-mix] 3D 갱신 실패', e); }
        }
      }

      const refresh = U.raf(function () { last = compute(P); render(last); });

      /* =================================================================
         6. 조작 패널
      ================================================================= */
      const gPre = ctx.ui.group(ctx.controls, '🗂️ 시나리오 프리셋');
      const segPreset = ctx.ui.segment(gPre, {
        label: '설비구성 불러오기', value: 'now',
        options: [{ v: 'now', t: '2023 현재' }, { v: 'p2030', t: '2030 계획' },
                  { v: 'p2036', t: '2036 계획' }, { v: 're80', t: '재생 80%' }],
        help: '「계획」 프리셋은 제10차 전력수급기본계획의 발전량 비중 목표에 가까워지도록 맞춘 <b>예시 설비구성</b>입니다(공식 설비계획값이 아닙니다). ' +
              '「재생 80%」는 재생 비중 80% 를 겨냥한 구성으로, 출력조절이 어려운 원자력을 줄이고 수요를 5% 낮춘 뒤 태양광·풍력을 최대로 넣습니다. ' +
              '실제 달성되는 비중이 몇 %인지 KPI 로 확인해 보세요.',
        onChange: applyPreset
      });

      const gCap = ctx.ui.group(ctx.controls, '⚡ 발전설비 용량 (GW)');
      const mk = function (key, label, max, help) {
        const s = ctx.ui.slider(gCap, {
          label: label, min: 0, max: max, step: 0.1,
          value: P[key], unit: 'GW', help: help,
          onChange: function (v) { P[key] = v; refresh(); }
        });
        P[key] = s.get();     /* 슬라이더가 step 에 맞춰 반올림한 값과 계산값을 일치시킴 */
        return s;
      };
      const sl = {};
      sl.nuclear = mk('nuclear', '⚛️ 원자력', 120, '출력조절이 어려워 항상 최대로 돌립니다(경직성 전원). 잉여가 크면 마지막 수단으로 감발합니다.');
      sl.coal    = mk('coal',    '🪨 석탄',   120, '배출계수 820 gCO₂/kWh 로 가장 높습니다. 0 으로 내려 탈석탄 효과를 보세요.');
      sl.lng     = mk('lng',     '🔥 LNG',    120, '기동이 빨라 부족분을 메우는 유연성 자원입니다. 원가가 높습니다.');
      sl.solar   = mk('solar',   '☀️ 태양광', 120, '낮에만 발전합니다. 크게 늘리면 낮 잔여부하가 최소출력 아래로 내려가 출력제약이 생깁니다.');
      sl.windOn  = mk('windOn',  '🌬️ 육상풍력', 120, '이용률 22% 가정. 겨울에 강하고 여름에 약합니다.');
      sl.windOff = mk('windOff', '🌊 해상풍력', 120, '이용률 30% 로 육상보다 높지만 원가(250원/kWh)가 큽니다.');
      sl.h2      = mk('h2',      '💠 수소·암모니아', 30, '급전순위 마지막의 무탄소 유연성 자원입니다(원가 230원/kWh).');
      ctx.ui.note(gCap, '수력 ' + S.hydro.capGW + ' GW, 바이오 ' + S.bio.capGW +
        ' GW 는 상시 운전으로 고정했습니다(각각 이용률 ' + U.pct(S.hydro.cf * 100, 0) + ', ' +
        U.pct(S.bio.cf * 100, 0) + ').');

      const gDem = ctx.ui.group(ctx.controls, '📈 전력수요');
      sl.growth = ctx.ui.slider(gDem, {
        label: '수요 증가율', min: -10, max: 40, step: 1, value: P.growth, unit: '%',
        help: '2023년(소비 ' + D.demandTWh2023 + ' TWh, 최대전력 ' + D.peakGW2023 + ' GW) 대비 증감입니다. 데이터센터·전기화로 늘어날 수 있습니다.',
        onChange: function (v) { P.growth = v; refresh(); }
      });
      sl.dr = ctx.ui.slider(gDem, {
        label: '수요반응(DR) 피크 감축', min: 0, max: 10, step: 0.5, value: P.dr, unit: '%',
        help: '최대수요의 95% 이상인 시간대만 수요를 깎습니다. 발전소를 짓지 않고 예비력을 확보하는 수단입니다.',
        onChange: function (v) { P.dr = v; refresh(); }
      });

      const gEss = ctx.ui.group(ctx.controls, '🔋 에너지저장장치(ESS)');
      sl.essGWh = ctx.ui.slider(gEss, {
        label: '저장 용량', min: 0, max: 60, step: 1, value: P.essGWh, unit: 'GWh',
        help: '몇 시간 분량을 담을 수 있는지(에너지). 왕복효율 88% 를 적용합니다.',
        onChange: function (v) { P.essGWh = v; refresh(); }
      });
      sl.essGW = ctx.ui.slider(gEss, {
        label: '충·방전 출력', min: 0, max: 30, step: 0.5, value: P.essGW, unit: 'GW',
        help: '한 시간에 넣고 뺄 수 있는 최대 전력. 용량이 커도 출력이 작으면 잉여를 못 담습니다.',
        onChange: function (v) { P.essGW = v; refresh(); }
      });

      const gView = ctx.ui.group(ctx.controls, '👁️ 표시 설정');
      sl.month = ctx.ui.slider(gView, {
        label: '급전 구성 표시 월', min: 1, max: 12, step: 1, value: P.month, unit: '월',
        help: '아래 「대표일 급전 구성」 차트에 보여줄 달을 고릅니다.',
        onChange: function (v) { P.month = v; refresh(); }
      });
      ctx.ui.buttonRow(gView, [
        { label: '2023 현재로 초기화', onClick: function () { segPreset.set('now'); } },
        { label: '탈석탄(석탄 0)', variant: 'accent',
          onClick: function () { sl.coal.set(0); ctx.notify('석탄 설비를 0 GW 로 두었습니다'); } }
      ]);

      function applyPreset(key) {
        const q = PRESETS[key]; if (!q) return;
        Object.keys(q).forEach(function (k) {
          P[k] = q[k];
          if (sl[k]) { sl[k].set(q[k], true); P[k] = sl[k].get(); }  /* silent: onChange 재호출 방지 */
        });
        refresh();
      }

      /* =================================================================
         7. 계산식 탭 (필수)
      ================================================================= */
      ctx.ui.formula(ctx.info, {
        title: '① 시간별 전력수요 D(m,h)',
        desc: '12개월 대표일 × 24시간 = 288시간을 만듭니다.',
        eq: ['D(m,h) = P_peak · (1+g) · L_s(h) · k_m · (1 − DR·[D_raw ≥ 0.95·max])'],
        list: ['P_peak = ' + D.peakGW2023 + ' GW (2023 최대전력)',
               'L_s(h) : 계절별 표준 부하곡선 — 6~8월 summer, 12~2월 winter, 그 외 mid',
               'k_m : 월별 최대수요 계수 (8월 1.00 … 5월 0.78) — 봄·가을 수요가 낮은 국내 패턴',
               'g : 수요 증가율, DR : 피크 감축률',
               '기본값에서 연간 발전량 약 635 TWh — 2023년 소비 ' + D.demandTWh2023 +
               ' TWh + 송배전손실·발전소 자체소비(약 5%)와 정합']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 변동재생에너지 출력',
        desc: '일중 형상은 표준곡선을 쓰고, 연간 이용률이 통계값과 같아지도록 계수 k 로 정규화합니다.',
        eq: ['P_pv(m,h) = C_pv · k_pv · s(h) · m_pv(m),  k_pv = cf_pv / ⟨s·m_pv⟩ ≈ ' + U.fmt(K_PV, 3),
             'P_w(m,h) = C_w · cf_w · k_w · [1 + 0.25·sin(2π(h−3)/24)] · m_w(m)'],
        list: ['s(h) : 태양광 시간대 형상(정오 1.0). 맑은 날 형상이라 그대로 쓰면 이용률이 32%가 되므로 실적 ' +
               U.pct(S.solar.cf * 100, 1) + '에 맞춰 정규화',
               'm_pv : 여름 1.10 / 겨울 0.75, m_w : 겨울 1.20 / 여름 0.85',
               'sin 항 : 오후에 강해지는 약한 일변동(24시간 평균은 1.0 이라 이용률 불변)']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 잔여부하와 급전순위(merit order)',
        desc: '변동재생을 뺀 나머지를 값싼 순서대로 채웁니다. 3D 지형이 바로 이 잔여부하입니다.',
        eq: ['NetLoad(m,h) = D(m,h) − (P_pv + P_won + P_woff)',
             'Residual = NetLoad − P_수력 − P_바이오 − P_원자력',
             '원자력 → 석탄 → LNG → 수소 → ESS 방전 → 공급부족(ENS)'],
        list: ['각 발전원 가용량 = 설비용량 × ' + AVAIL + ' (정비·고장 반영)',
               '원자력은 출력조절이 어려워 가용량 100% 로 항상 급전(must-run). 따라서 원자력 이용률이 95% 로 계산되어 실적(' +
               U.pct(S.nuclear.cf * 100, 0) + ')보다 높습니다 — 원자력 발전량은 다소 과대평가됩니다',
               '급전순위상 석탄이 LNG 보다 먼저 최대출력까지 올라가므로, 봄철 석탄상한제·환경규제가 없는 이 모델의 석탄 발전량은 실적보다 큽니다',
               '분홍 반투명 평면 = 경직성 전원 최소출력(원자력+수력+바이오). 지형이 이 평면 아래로 내려간 만큼이 잉여입니다.']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 잉여 처리 — ESS 충전과 출력제약',
        desc: '잉여는 먼저 배터리에 담고, 담을 수 없으면 재생에너지를 강제로 줄입니다(출력제약).',
        eq: ['충전 = min(잉여, P_ess, (E_ess − SOC)/η),  SOC ← SOC + 충전·η',
             '방전 = min(부족, P_ess, SOC·η),  η = √0.88 ≈ ' + U.fmt(ETA1, 3),
             '출력제약률 = Σ감발량 / Σ(태양광+풍력 잠재발전량)'],
        list: ['왕복효율 88% 를 충전·방전에 각각 √0.88 씩 나누어 적용',
               '감발은 태양광·풍력에 순시 출력 비율대로 배분하고, 그래도 남으면 원자력을 감발',
               'SOC 는 288시간을 순차로 이어서 계산합니다(월 경계에서 그대로 이어짐)',
               '⚠ 급전순위상 ESS 는 <b>LNG·수소를 모두 쓴 뒤</b> 방전합니다. 그래서 LNG 여유가 크면 ESS 가 한 번 충전된 채 방전하지 못해 출력제약을 줄이는 효과가 작아집니다. ' +
               '실제 계통에서는 230원/kWh 인 수소보다 저장전력을 먼저 방전하므로, 이 모델은 ESS 의 경제적 가치를 과소평가합니다.']
      });
      ctx.ui.formula(ctx.info, {
        title: '⑤ 성과지표',
        eq: ['EF = Σ(E_i · co2_i) / Σ E_i   [gCO₂/kWh]',
             'LCOE_avg = Σ(E_i · lcoe_i) / Σ E_i   [원/kWh]',
             '연간배출 = Σ(E_i[GWh] · co2_i[g/kWh]) / 10⁶   [MtCO₂]',
             '공급예비율 = min over 288h [ (공급능력(m,h) − D(m,h)) / D(m,h) ]'],
        list: ['E_i : 감발 후 실제 급전량(GWh/년). 대표일 1시간 = 1 GWh 에 월 일수를 곱해 연간 환산',
               '공급능력 = 0.95×(원자력+석탄+LNG+수소 설비) + 수력 + 바이오 + 그 시각 태양광·풍력 출력 + 쓸 수 있는 ESS 출력',
               '예비율은 최대수요 시각이 아니라 <b>연중 가장 빡빡한 시각</b>으로 잡습니다. 태양광이 많아지면 최대수요(한낮)보다 해가 진 저녁이 더 위험해지기 때문입니다. 이 값이 음수면 반드시 공급부족(ENS)이 발생합니다.',
               '가용률 95% 가정이라 실적(2023년 여름 약 10%)보다 낙관적으로 나옵니다',
               '재생에너지 비중 = (태양광+풍력+수력+바이오) / 총발전량']
      });
      ctx.ui.note(ctx.info,
        '⚠️ 교육용 단순화 모델입니다. ① 12개월 대표일 288시간만 계산하므로 한파·무풍 같은 극한 상황과 실제 8,760시간 변동을 담지 못합니다. ' +
        '② 송전망 혼잡·지역별 제약, 발전기 최소출력·기동정지 비용, 예비력 시장을 반영하지 않았습니다. ' +
        '③ 석탄·LNG 에 최소출력 제약을 두지 않아 유연성이 실제보다 낙관적입니다. ' +
        '④ LCOE 는 문헌 범위 중앙값 가정치로 실제 정산단가와 다릅니다. 정책 판단에 그대로 쓰지 마세요.', 'warn');
      ctx.ui.note(ctx.info,
        '💡 이렇게 해보세요 — ①「재생 80%」 프리셋을 누르면 3D 지형이 분홍 평면(경직성 전원 최소출력) 아래로 깊이 잠기고, ' +
        '그만큼이 버려지는 전기(출력제약 약 20%)입니다. ② 이어서 ESS 저장용량을 60 → 0 GWh 로 내려보세요. ' +
        '공급예비율이 30% 에서 음수로 떨어지며 공급부족(ENS)이 발생합니다 — 재생에너지가 많아질수록 저장장치가 “있으면 좋은 것”이 아니라 필수 설비가 되는 이유입니다. ' +
        '③ 반대로 「2023 현재」에서 석탄만 0 으로 내려보면, 배출계수는 크게 줄지만 예비율이 무너집니다.', 'ok');
      ctx.ui.sources(ctx.info, [
        '<b>설비용량·최대전력·소비량</b>: 전력통계정보시스템(EPSIS) 공표값 근사 — ' + D.note,
        '<b>이용률(cf)·LCOE</b>: data.js <code>power.sources</code>. LCOE 는 문헌 범위 중앙값 <b>가정값</b>',
        '<b>발전원 배출계수</b>: IPCC AR5 Annex III 수명주기 중앙값 (석탄 820 · LNG 490 · 태양광 48 · 풍력 11~12 · 원자력 12 gCO₂eq/kWh)',
        '<b>부하곡선·태양광 형상</b>: data.js <code>power.loadShape</code> / <code>power.solarShape</code> 표준화 곡선',
        '<b>발전량 비중 목표</b>: 제10차 전력수급기본계획 — 2030 재생 ' + D.mixTarget.y2030.renew +
          '% · 2036 재생 ' + D.mixTarget.y2036.renew + '% (' + D.mixTarget.note + ')',
        '<b>ESS 왕복효율 88%</b>: 리튬이온 계통용 ESS 통상 범위 85~92% 의 중앙값 가정',
        '<b>가용률 95%</b>: 계획예방정비·고장정지를 반영한 단순 가정값'
      ]);

      /* =================================================================
         8. 초기 렌더 — 3D 는 ctx.plot 으로 한 번만, 이후 Plotly.react
      ================================================================= */
      last = compute(P);

      await ctx.plot(ctx.stage, traces(last), layoutOf());
      plotReady = true;

      ch1 = await ctx.chart(box1, {
        type: 'line',
        data: {
          labels: HOURS.map(function (h) { return h + '시'; }),
          datasets: STACK.map(function (s, i) {
            return { label: s.t, data: new Array(24).fill(0), borderColor: s.c,
                     backgroundColor: rgba(s.c, 0.55), borderWidth: 1, pointRadius: 0,
                     tension: 0.25, fill: i === 0 ? 'origin' : '-1' };
          }).concat([{ label: '전력수요', data: new Array(24).fill(0), borderColor: '#f87171',
                       borderWidth: 2.2, borderDash: [5, 4], pointRadius: 0, tension: 0.25, fill: false }])
        },
        options: {
          maintainAspectRatio: false, animation: { duration: 0 },
          interaction: { mode: 'index', intersect: false },
          plugins: {
            title: { display: true, text: '' },
            legend: { position: 'bottom', labels: { boxWidth: 9, boxHeight: 9, padding: 6, font: { size: 10 } } },
            tooltip: { callbacks: { label: function (c) { return c.dataset.label + ' 누적 ' + U.fmt(c.parsed.y, 1) + ' GW'; } } }
          },
          scales: {
            x: { grid: { display: false }, ticks: { maxTicksLimit: 9 } },
            y: { beginAtZero: true, title: { display: true, text: '출력 (GW)' } }
          }
        }
      });

      ch2 = await ctx.chart(box2, {
        type: 'doughnut',
        data: { labels: [], datasets: [{ data: [], backgroundColor: [], borderWidth: 0 }] },
        options: {
          maintainAspectRatio: false, cutout: '52%',
          plugins: {
            legend: { position: 'right', labels: { boxWidth: 9, boxHeight: 9, padding: 6, font: { size: 10 } } },
            tooltip: { callbacks: { label: function (c) {
              const tot = c.dataset.data.reduce(function (a, b) { return a + b; }, 0);
              return c.label + ' ' + U.fmt(c.parsed, 1) + ' TWh (' + U.pct(tot ? c.parsed / tot * 100 : 0, 1) + ')';
            } } }
          }
        }
      });

      render(last);

      /* =================================================================
         9. 부가 — 리사이즈 / CSV / 리셋 / 정리
      ================================================================= */
      let ro = null;
      if (window.ResizeObserver) {
        ro = new ResizeObserver(U.debounce(function () {
          if (plotReady && window.Plotly) {
            try { window.Plotly.Plots.resize(ctx.stage); } catch (e) { /* 화면 전환 중 무시 */ }
          }
        }, 160));
        ro.observe(ctx.stage);
      }
      ctx.onDispose(function () { if (ro) ro.disconnect(); ro = null; });
      ctx.onDispose(function () { ch1 = null; ch2 = null; last = null; plotReady = false; });

      ctx.registerReset(function () { segPreset.set('now'); ctx.notify('2023 현재 설비구성으로 되돌렸습니다'); });

      ctx.registerExport(function () {
        const r = last || compute(P);
        const rows = [['구분', '값', '단위']];
        rows.push(['재생에너지 발전비중', U.fmt(r.renewShare, 2), '%']);
        rows.push(['출력제약률', U.fmt(r.curtRate, 3), '%']);
        rows.push(['계통 배출계수', U.fmt(r.ef, 1), 'gCO2/kWh']);
        rows.push(['평균 발전원가', U.fmt(r.cost, 2), '원/kWh']);
        rows.push(['공급예비율', U.fmt(r.reserve, 2), '%']);
        rows.push(['연간 배출량', U.fmt(r.emitMt, 2), 'MtCO2']);
        rows.push(['총 발전량', U.fmt(r.totGWh / 1000, 1), 'TWh']);
        rows.push(['최대수요', U.fmt(r.peakD, 2), 'GW (' + r.peakM + '월 ' + r.peakH + '시)']);
        rows.push(['공급부족(ENS)', U.fmt(r.ensGWh, 1), 'GWh/년']);
        rows.push([]);
        rows.push(['발전원', '설비용량(GW)', '연간발전량(TWh)', '배출계수(gCO2/kWh)', 'LCOE(원/kWh)']);
        DKEYS.forEach(function (k) {
          const cap = (k === 'hydro' || k === 'bio') ? S[k].capGW :
            (k === 'windOn' ? P.windOn : k === 'windOff' ? P.windOff : k === 'solar' ? P.solar : P[k]);
          rows.push([S[k].name, U.fmt(cap, 2), U.fmt(r.gen[k] / 1000, 2), S[k].co2, S[k].lcoe]);
        });
        rows.push([]);
        rows.push(['월', '시각', '수요(GW)', '잔여부하(GW)', '원자력', '석탄', 'LNG', '수소',
                   '태양광', '육상풍력', '해상풍력', '수력', '바이오',
                   'ESS충전', 'ESS방전', '출력제약', '공급부족']);
        for (let m = 0; m < 12; m++) for (let h = 0; h < 24; h++) {
          rows.push([m + 1, h, U.fmt(r.H.D[m][h], 2), U.fmt(r.H.net[m][h], 2),
            U.fmt(r.H.nuc[m][h], 2), U.fmt(r.H.coal[m][h], 2), U.fmt(r.H.lng[m][h], 2), U.fmt(r.H.h2[m][h], 2),
            U.fmt(r.H.pv[m][h], 2), U.fmt(r.H.wOn[m][h], 2), U.fmt(r.H.wOff[m][h], 2),
            U.fmt(r.H.hyd[m][h], 2), U.fmt(r.H.bio[m][h], 2),
            U.fmt(r.H.essC[m][h], 2), U.fmt(r.H.essD[m][h], 2), U.fmt(r.H.curt[m][h], 2), U.fmt(r.H.ens[m][h], 2)]);
        }
        return rows;
      });
    }
  });
})(window.ClimateSim);
