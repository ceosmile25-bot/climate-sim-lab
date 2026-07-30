/* =====================================================================
   배출권거래제(K-ETS)·한계감축비용 시뮬레이터
   ---------------------------------------------------------------------
   사용 라이브러리: D3.js 7 (MACC 계단곡선), ECharts-GL 3D (사회비용 지형)
   핵심 계산식
     · MACC 계단함수 : Q(P) = Σ_{cost_j ≤ P} pot_j
     · 기업의 선택   : k_i·cost_j ≤ P 인 옵션만 채택 (한계비용 = 가격)
     · 시장균형      : ED(P) = E_base·r − Q(P) − Off(P) = 0  (이분법 40회)
     · 사회적 총비용 = 감축비용 합계 (배출권 거래는 이전지출이라 제외)
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'carbon-market',
    title: '배출권거래제(K-ETS)·한계감축비용 시뮬레이터',
    icon: '💱',
    category: 'path',
    tags: ['배출권거래제', 'K-ETS', '탄소가격', '한계감축비용', 'MACC', '탄소세', 'carbon market', 'emissions trading'],
    libs: ['D3.js 7', 'ECharts-GL 3D'],
    needs: ['d3', 'echarts', 'echartsgl'],
    summary: '탄소가격에 따라 기업이 감축과 배출권 구매를 스스로 고릅니다.',

    async mount(ctx) {
      const U = ctx.util, D = ctx.data;

      /* ============================================================
         1. 상수 · 기본 파라미터
      ============================================================ */
      const BASE = D.ghg.base2018;                                 /* 기준 배출량 727.6 MtCO₂ */
      const SCC  = D.econ.socialCostUsd * D.econ.fxWonUsd;         /* 탄소의 사회적 비용 190USD×1,380원 ≈ 262,200원/tCO₂ */
      const MACC = D.econ.macc.slice().sort(function (a, b) { return a.cost - b.cost; });
      const POT  = U.sum(MACC.map(function (m) { return m.pot; })); /* 총 감축잠재량 159 MtCO₂ */
      let acc = 0;
      const CUM = MACC.map(function (m) {                          /* 누적 잠재량 구간 [x0, x1] */
        const x0 = acc; acc += m.pot;
        return { name: m.name, pot: m.pot, cost: m.cost, x0: x0, x1: acc, note: m.note || '' };
      });
      const TGTS = [5, 10, 15, 20, 25, 30, 35, 40];                /* 3D 격자: 감축목표(%) */
      const PRCS = [0, 20, 40, 60, 80, 100, 120, 140];             /* 3D 격자: 배출권 가격(천원/tCO₂) */
      const OFFSET_CAP_RATIO = 0.05;                               /* 국외감축(상쇄) 사용 한도 = 할당량의 5% */
      const C_GREEN = '#3ddc97', C_GRAY = '#4b587d', C_CYAN = '#22d3ee', C_PURPLE = '#7c6cff', C_DIM = '#93a0c8';

      const P = {
        price: D.econ.etsWonPerT,   /* 배출권 가격 (원/tCO₂) */
        target: 12,                 /* 국가 감축목표 (기준배출량 대비 %) */
        free: 90,                   /* 무상할당 비율 (%) */
        firms: 60,                  /* 기업 수 (개) */
        seed: 7,                    /* 기업 구성 난수 시드 */
        intl: false,                /* 국외감축 허용 */
        intlPrice: 20000,           /* 국외감축 단가 (원/tCO₂) */
        banking: true,              /* 이월·차입 허용 */
        tax: false,                 /* 탄소세 비교 표시 */
        autoEq: false               /* 균형가격 자동 추종 */
      };

      /* ============================================================
         2-1. 기업 생성 — 시드 고정 난수로 재현 가능하게
              배출량 e_i : 로그정규분포(소수 대기업이 대부분을 배출하는 실제 구조)
              비용계수 k_i: 국가 MACC 대비 개별 기업의 감축 난이도 배율(0.5~2.0)
      ============================================================ */
      let F = null;
      function buildFirms() {
        const rng = U.rng(P.seed * 7919 + P.firms * 131 + 17);
        const n = P.firms, raw = [], k = [];
        for (let i = 0; i < n; i++) {
          raw.push(Math.exp(1.25 * U.gauss(rng)));                 /* 로그정규 */
          k.push(U.clamp(Math.exp(0.32 * U.gauss(rng)), 0.5, 2.0));
        }
        const tot = U.sum(raw);
        const e = raw.map(function (r) { return BASE * r / tot; });  /* 합계를 기준배출량에 맞춤 */
        const s = e.map(function (v) { return v / BASE; });          /* 배출량 비중 */
        /* 모든 (기업 × 감축옵션) 을 한계비용 오름차순 블록으로 합쳐 시장 전체 MACC 를 만든다 */
        const blocks = [];
        for (let i = 0; i < n; i++) {
          for (let j = 0; j < MACC.length; j++) blocks.push([k[i] * MACC[j].cost, MACC[j].pot * s[i]]);
        }
        blocks.sort(function (a, b) { return a[0] - b[0]; });
        const L = blocks.length;
        const bm = new Float64Array(L), pq = new Float64Array(L + 1), pc = new Float64Array(L + 1);
        for (let t = 0; t < L; t++) {
          bm[t] = blocks[t][0];
          pq[t + 1] = pq[t] + blocks[t][1];                        /* 누적 감축량(Mt) */
          pc[t + 1] = pc[t] + blocks[t][1] * blocks[t][0];         /* 누적 감축비용(Mt·원/t) */
        }
        F = { n: n, e: e, k: k, s: s, bm: bm, pq: pq, pc: pc };
      }
      function idxOf(p) {                                          /* 한계비용 ≤ p 인 블록 개수 (이분탐색) */
        const bm = F.bm; let lo = 0, hi = bm.length;
        while (lo < hi) { const m = (lo + hi) >> 1; if (bm[m] <= p) lo = m + 1; else hi = m; }
        return lo;
      }
      function Qof(p) { return F.pq[idxOf(p)]; }                    /* 가격 p 에서 총 감축량 (MtCO₂) */
      function Cof(p) { return F.pc[idxOf(p)]; }                    /* 가격 p 에서 총 감축비용 (Mt·원/t) */
      buildFirms();

      /* ============================================================
         2-2. 순수 계산 함수 — DOM/3D 를 만지지 않는다
      ============================================================ */
      function socialAt(tgtPct, priceWon) {
        /* 총 사회비용 = 국내 감축비용 + (목표 미달량 × 탄소의 사회적 비용) [단위: 조원] */
        const need = BASE * tgtPct / 100;
        const miss = Math.max(0, need - Qof(priceWon));
        return (Cof(priceWon) * 1e6 + miss * 1e6 * SCC) / 1e12;
      }
      function demSup(pr, A) {                                     /* 가격 pr 에서 배출권 수요·공급 (MtCO₂) */
        let dem = 0, sup = 0;
        for (let i = 0; i < F.n; i++) {
          let qi = 0;
          for (let j = 0; j < MACC.length; j++) if (F.k[i] * MACC[j].cost <= pr) qi += MACC[j].pot * F.s[i];
          const net = F.e[i] - qi - A * F.s[i];
          if (net > 0) dem += net; else sup += -net;
        }
        return { dem: dem, sup: sup };
      }

      function compute() {
        const r = P.target / 100;
        const A = BASE * (1 - r);                                  /* 총 할당량 (MtCO₂) */
        const freeR = P.free / 100;
        const need = BASE * r;                                     /* 목표 감축량 (MtCO₂) */
        const offCap = P.intl ? OFFSET_CAP_RATIO * A : 0;
        /* 국외감축 공급: 단가보다 국내 가격이 높아지면 한도까지 들어온다(조달 마찰 8% 구간 가정) */
        const offSup = function (p) {
          if (offCap <= 0) return 0;
          return offCap * U.clamp((p - P.intlPrice) / Math.max(1, P.intlPrice * 0.08), 0, 1);
        };
        /* 초과수요 ED(P) = 목표감축량 − 국내감축량 − 국외감축량  (Σ(e−q−할당) 을 정리한 식) */
        const ed = function (p) { return need - Qof(p) - offSup(p); };

        /* --- 시장 균형가격 이분법 탐색 (0 ~ 300,000원, 40회) --- */
        let eq = 0, capped = false;
        if (ed(0) > 0) {
          let lo = 0, hi = 300000;
          if (ed(hi) > 0) { eq = hi; capped = true; }
          else { for (let t = 0; t < 40; t++) { const m = (lo + hi) / 2; if (ed(m) > 0) lo = m; else hi = m; } eq = (lo + hi) / 2; }
        }
        const pr = P.autoEq ? eq : P.price;

        /* --- 기업별 의사결정 --- */
        const rows = []; let dem = 0, sup = 0, Qsum = 0, Csum = 0;
        for (let i = 0; i < F.n; i++) {
          let qi = 0, ci = 0;
          for (let j = 0; j < MACC.length; j++) {
            const mc = F.k[i] * MACC[j].cost;
            if (mc <= pr) { const q = MACC[j].pot * F.s[i]; qi += q; ci += q * mc; }
          }
          const al = A * F.s[i];                                   /* 할당량 (무상 freeR + 유상 1−freeR) */
          const net = F.e[i] - qi - al;                            /* + 구매, − 판매 */
          if (net > 0) dem += net; else sup += -net;
          Qsum += qi; Csum += ci;
          rows.push({
            i: i + 1, e: F.e[i], k: F.k[i], al: al, q: qi, net: net,
            cost: ci * 1e6,
            burden: ci * 1e6 + net * 1e6 * pr + (1 - freeR) * al * 1e6 * pr
          });
        }
        /* --- 국외감축 실제 사용량 (국내 가격보다 쌀 때만, 한도 5%) --- */
        const offUse = (P.intl && P.intlPrice <= pr) ? Math.min(offCap, Math.max(0, dem - sup)) : 0;
        const short  = Math.max(0, dem - sup - offUse);            /* 목표 미달분 */
        const surplus = Math.max(0, sup - dem);
        const Qtot = Qsum + offUse;
        const achieve = need > 0 ? Qtot / need * 100 : 100;

        /* --- 비용 계정 --- */
        const abateWon  = Csum * 1e6;                              /* 실물 감축비용 (사회적 비용) */
        const offWon    = offUse * 1e6 * P.intlPrice;              /* 국외감축 구입비 */
        const socialWon = abateWon + offWon;
        const auctionWon = A * (1 - freeR) * 1e6 * pr;             /* 정부 유상할당 수입 */
        const penUnit = P.banking ? pr : Math.min(3 * pr, 100000); /* 이월·차입 불허 시 과징금(시장가 3배, 10만원/t 상한) */
        const penaltyWon = P.banking ? 0 : short * 1e6 * (penUnit - pr);
        /* 기업 총부담 = Σ기업부담 + 국외감축 대체분 조정 + 과징금 조정 */
        const burdenWon = abateWon + (need - Qsum) * 1e6 * pr + auctionWon
                        + offUse * 1e6 * (P.intlPrice - pr) + penaltyWon;
        const taxRevWon = (BASE - Qtot) * 1e6 * pr;                /* 동일 세율 탄소세의 정부 수입 */

        /* --- 3D 격자: 감축목표 × 가격 → 총 사회비용 지형 --- */
        const gd = []; let gmin = Infinity, gmax = -Infinity;
        for (let a = 0; a < TGTS.length; a++) {
          for (let b = 0; b < PRCS.length; b++) {
            const v = socialAt(TGTS[a], PRCS[b] * 1000);
            gd.push([a, b, U.round(v, 2)]);
            if (v < gmin) gmin = v; if (v > gmax) gmax = v;
          }
        }
        const cur = [U.clamp((P.target - TGTS[0]) / 5, 0, TGTS.length - 1),
                     U.clamp(pr / 1000 / 20, 0, PRCS.length - 1),
                     U.round(socialAt(P.target, pr), 2)];

        /* --- 수요·공급 곡선 (보조차트용) --- */
        const curve = [];
        for (let p = 0; p <= 200000; p += 10000) {
          const ds = demSup(p, A);
          curve.push([p / 1000, U.round(ds.dem, 2), U.round(ds.sup, 2)]);
        }

        return {
          pr: pr, eq: eq, capped: capped, A: A, need: need,
          Qsum: Qsum, Qtot: Qtot, offUse: offUse, short: short, surplus: surplus,
          dem: dem, sup: sup, achieve: achieve,
          abateWon: abateWon, offWon: offWon, socialWon: socialWon,
          auctionWon: auctionWon, penaltyWon: penaltyWon, burdenWon: burdenWon, taxRevWon: taxRevWon,
          rows: rows, grid: { data: gd, min: gmin, max: gmax, cur: cur }, curve: curve
        };
      }

      /* ============================================================
         3. 화면 구축 — stage 를 위(3D 60%)/아래(D3 40%)로 나눈다
      ============================================================ */
      ctx.stage.style.position = 'relative';
      const topBox = ctx.ui.el('div'), botBox = ctx.ui.el('div');
      topBox.style.width = botBox.style.width = '100%';
      botBox.style.position = 'relative';
      ctx.stage.appendChild(topBox); ctx.stage.appendChild(botBox);
      function layout() {
        const H = ctx.stage.clientHeight || 420;
        const th = Math.max(170, Math.round(H * 0.6));
        topBox.style.height = th + 'px';
        botBox.style.height = Math.max(120, H - th) + 'px';
      }
      layout();

      const ec3 = await ctx.echartsInit(topBox, { gl: true });      /* 3D 사회비용 지형 */

      /* --- D3 MACC 계단곡선 (아래쪽) --- */
      const svg = d3.select(botBox).append('svg').style('display', 'block');
      const gGrid = svg.append('g'), gArea = svg.append('g'), gStep = svg.append('g'),
            gMark = svg.append('g'), gLab = svg.append('g'), gAxX = svg.append('g'), gAxY = svg.append('g'),
            gHit  = svg.append('g');
      const pOn  = gArea.append('path').attr('fill', C_GREEN).attr('fill-opacity', 0.30).attr('stroke', 'none');
      const pOff = gArea.append('path').attr('fill', C_GRAY).attr('fill-opacity', 0.26).attr('stroke', 'none');
      const pLine = gStep.append('path').attr('fill', 'none').attr('stroke', '#cfe0ff').attr('stroke-width', 1.4).attr('stroke-opacity', 0.85);
      const lPrice = gMark.append('line').attr('stroke', '#fbbf24').attr('stroke-width', 1.4).attr('stroke-dasharray', '5 4');
      const tPrice = gMark.append('text').attr('fill', '#fbbf24').attr('font-size', 10.5).attr('font-weight', 700).attr('text-anchor', 'end');
      const lScc = gMark.append('line').attr('stroke', C_PURPLE).attr('stroke-width', 1.2).attr('stroke-dasharray', '2 5');
      const tScc = gMark.append('text').attr('fill', C_PURPLE).attr('font-size', 10).attr('text-anchor', 'end');
      const lQ = gMark.append('line').attr('stroke', C_CYAN).attr('stroke-width', 1.4).attr('stroke-dasharray', '4 3');
      const tQ = gMark.append('text').attr('fill', C_CYAN).attr('font-size', 10).attr('text-anchor', 'middle');
      const tip = ctx.ui.el('div');
      tip.style.cssText = 'position:absolute;pointer-events:none;opacity:0;transition:opacity .12s;z-index:14;' +
        'background:rgba(15,20,36,.95);border:1px solid #253052;border-radius:8px;padding:6px 9px;' +
        'font-size:11.5px;line-height:1.5;color:#e7ecff;white-space:nowrap;box-shadow:0 6px 18px rgba(0,0,0,.4)';
      botBox.appendChild(tip);

      let lastRes = null;
      function drawD3() {
        const res = lastRes; if (!res) return;
        const W = botBox.clientWidth || 600, H = botBox.clientHeight || 170;
        svg.attr('width', W).attr('height', H);
        const m = { t: 12, r: 16, b: 22, l: 54 };
        const x = d3.scaleLinear().domain([0, POT]).range([m.l, W - m.r]);
        const y = d3.scaleLinear().domain([-110000, 460000]).range([H - m.b, m.t]);
        const pr = res.pr;

        /* 격자선 */
        gGrid.selectAll('line').data(y.ticks(5)).join('line')
          .attr('x1', m.l).attr('x2', W - m.r).attr('y1', y).attr('y2', y)
          .attr('stroke', '#1c2540').attr('stroke-width', 1);

        /* 계단 좌표: 점 i 의 값이 다음 x 까지 유지되는 curveStepAfter 형태 */
        const pts = CUM.map(function (o) { return { x: o.x0, c: o.cost }; });
        pts.push({ x: POT, c: CUM[CUM.length - 1].cost });
        let nAd = 0; while (nAd < CUM.length && CUM[nAd].cost <= pr) nAd++;
        const qNat = nAd > 0 ? CUM[nAd - 1].x1 : 0;                /* 국가 MACC 기준 채택 감축량 */
        const area = d3.area().x(function (d) { return x(d.x); }).y0(y(0))
          .y1(function (d) { return y(d.c); }).curve(d3.curveStepAfter);
        const onPts = nAd > 0 ? pts.slice(0, nAd).concat([{ x: qNat, c: CUM[nAd - 1].cost }]) : [];
        const offPts = pts.slice(nAd);
        pOn.datum(onPts).transition().duration(200).attr('d', onPts.length ? area : null);
        pOff.datum(offPts).transition().duration(200).attr('d', offPts.length > 1 ? area : null);
        pLine.datum(pts).transition().duration(200)
          .attr('d', d3.line().x(function (d) { return x(d.x); }).y(function (d) { return y(d.c); }).curve(d3.curveStepAfter));

        /* 현재 가격 · 사회적 비용 · 실제 감축량 표시선 */
        lPrice.transition().duration(200).attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(pr)).attr('y2', y(pr));
        tPrice.transition().duration(200).attr('x', W - m.r - 3).attr('y', y(pr) - 5)
          .text('배출권 가격 ' + U.fmt(pr, 0) + '원/tCO₂');
        lScc.attr('x1', m.l).attr('x2', W - m.r).attr('y1', y(SCC)).attr('y2', y(SCC));
        tScc.attr('x', W - m.r - 3).attr('y', y(SCC) - 4).text('탄소의 사회적 비용 ' + U.fmt(SCC, 0) + '원/tCO₂');
        const qx = x(Math.min(res.Qsum, POT));
        lQ.transition().duration(200).attr('x1', qx).attr('x2', qx).attr('y1', m.t).attr('y2', H - m.b);
        tQ.transition().duration(200).attr('x', U.clamp(qx, m.l + 42, W - m.r - 42)).attr('y', m.t + 10)
          .text('실제 감축 ' + U.fmt(res.Qsum, 1) + ' Mt');

        /* 축 */
        gAxX.attr('transform', 'translate(0,' + (H - m.b) + ')')
          .call(d3.axisBottom(x).ticks(7).tickFormat(function (v) { return v + ' Mt'; }));
        gAxY.attr('transform', 'translate(' + m.l + ',0)')
          .call(d3.axisLeft(y).ticks(5).tickFormat(function (v) { return U.fmt(v / 10000, 0) + '만'; }));
        [gAxX, gAxY].forEach(function (g) {
          g.selectAll('text').attr('fill', C_DIM).attr('font-size', 9.5);
          g.selectAll('path,line').attr('stroke', '#253052');
        });

        /* 옵션 이름 (칸이 좁으면 생략) */
        gLab.selectAll('text').data(CUM.filter(function (d) { return x(d.x1) - x(d.x0) >= 13; })).join('text')
          .attr('transform', function (d) {
            return 'translate(' + ((x(d.x0) + x(d.x1)) / 2 - 3) + ',' + (y(Math.max(d.cost, 0)) - 5) + ') rotate(-62)';
          })
          .attr('fill', function (d) { return d.cost <= pr ? '#bdf0d6' : '#7c8ab0'; })
          .attr('font-size', 8.6).attr('text-anchor', 'start').text(function (d) { return d.name; });

        /* 마우스 hover 영역 */
        gHit.selectAll('rect').data(CUM).join('rect')
          .attr('x', function (d) { return x(d.x0); })
          .attr('width', function (d) { return Math.max(1, x(d.x1) - x(d.x0)); })
          .attr('y', m.t).attr('height', Math.max(1, H - m.b - m.t))
          .attr('fill', 'transparent').style('cursor', 'crosshair')
          .on('mousemove', function (ev, d) {
            const sign = d.cost < 0 ? '비용 절감형(투자비보다 절감액이 큼)' : '추가비용 발생';
            tip.innerHTML = '<b>' + d.name + '</b><br>감축 잠재량 ' + U.fmt(d.pot, 1) + ' MtCO₂<br>' +
              '한계비용 ' + U.fmt(d.cost, 0) + ' 원/tCO₂<br><span style="color:' +
              (d.cost <= res.pr ? C_GREEN : '#f87171') + '">' + (d.cost <= res.pr ? '✔ 현재 가격에서 채택' : '✖ 아직 미채택') +
              '</span> · ' + sign;
            const bw = botBox.clientWidth;
            tip.style.left = U.clamp(ev.offsetX + 12, 4, Math.max(4, bw - 250)) + 'px';
            tip.style.top = Math.max(4, ev.offsetY - 60) + 'px';
            tip.style.opacity = 1;
          })
          .on('mouseleave', function () { tip.style.opacity = 0; });
      }

      /* --- 3D 초기 옵션 --- */
      ec3.setOption({
        backgroundColor: 'transparent',
        tooltip: {
          formatter: function (p) {
            const v = p.value || [];
            if (p.seriesIndex === 1) return '<b>현재 설정</b><br>총 사회비용 ' + U.fmt(v[2], 2) + ' 조원';
            return '감축목표 ' + TGTS[v[0]] + '%<br>배출권 가격 ' + PRCS[v[1]] + '천원/tCO₂<br><b>총 사회비용 ' + U.fmt(v[2], 2) + ' 조원</b>';
          }
        },
        visualMap: {
          show: true, dimension: 2, min: 0, max: 1, calculable: false, right: 6, top: 'middle',
          itemHeight: 90, textStyle: { color: C_DIM, fontSize: 10 }, precision: 0,
          text: ['비쌈', '저렴'], inRange: { color: ['#22d3ee', C_GREEN, '#fbbf24', '#f87171'] }
        },
        xAxis3D: { type: 'category', name: '감축목표', data: TGTS.map(function (t) { return t + '%'; }),
          nameTextStyle: { color: C_DIM, fontSize: 11 }, axisLabel: { color: C_DIM, fontSize: 10 } },
        yAxis3D: { type: 'category', name: '배출권가격(천원/t)', data: PRCS.map(function (p) { return p; }),
          nameTextStyle: { color: C_DIM, fontSize: 11 }, axisLabel: { color: C_DIM, fontSize: 10 } },
        zAxis3D: { type: 'value', name: '총사회비용(조원)',
          nameTextStyle: { color: C_DIM, fontSize: 11 }, axisLabel: { color: C_DIM, fontSize: 10 } },
        grid3D: {
          boxWidth: 100, boxDepth: 82, boxHeight: 58,
          viewControl: { alpha: 24, beta: 38, distance: 205, autoRotate: false, rotateSensitivity: 1.2 },
          axisLine: { lineStyle: { color: '#2b3757' } },
          splitLine: { lineStyle: { color: '#1c2540' } },
          axisPointer: { lineStyle: { color: C_CYAN } },
          light: { main: { intensity: 1.25, shadow: false, alpha: 40, beta: 30 }, ambient: { intensity: 0.42 } }
        },
        series: [
          { type: 'bar3D', name: '총 사회비용', data: [], shading: 'lambert', barSize: 9,
            itemStyle: { opacity: 0.94 }, emphasis: { itemStyle: { color: '#ffffff' } } },
          { type: 'scatter3D', name: '현재 설정', data: [], symbolSize: 20,
            itemStyle: { color: C_CYAN, borderWidth: 2, borderColor: '#ffffff', opacity: 1 },
            label: { show: true, formatter: '현재', distance: 4,
              textStyle: { color: '#e7ecff', fontSize: 10.5, backgroundColor: 'rgba(20,26,46,.82)', borderRadius: 4, padding: [2, 5] } } }
        ]
      });

      /* ============================================================
         4. KPI · 보조 시각화
      ============================================================ */
      const kEq   = ctx.ui.kpi(ctx.kpis, { label: '시장 균형가격', unit: '원/tCO₂', tone: 'accent' });
      const kQ    = ctx.ui.kpi(ctx.kpis, { label: '총 감축량', unit: 'MtCO₂' });
      const kAch  = ctx.ui.kpi(ctx.kpis, { label: '목표 달성률', unit: '%', bar: 0 });
      const kSoc  = ctx.ui.kpi(ctx.kpis, { label: '사회적 총비용' });
      const kGov  = ctx.ui.kpi(ctx.kpis, { label: '정부 유상할당 수입' });
      const kScc  = ctx.ui.kpi(ctx.kpis, { label: '사회적 비용 대비 가격', unit: '%', bar: 0 });

      const rowA = ctx.auxRow();
      const hDS = ctx.auxBox({ host: rowA, title: '① 가격별 배출권 수요·공급',
        note: '두 곡선이 만나는 가격이 시장 균형가격입니다. 가격이 오르면 스스로 감축하는 기업이 늘어 수요가 줄어듭니다.' });
      const hFirm = ctx.auxBox({ host: rowA, title: '② 기업별 선택 (점 1개 = 기업 1개)',
        note: '가로=배출량(MtCO₂), 세로=감축률(%), 색=순부담(억원). 감축비용이 싼 기업이 더 많이 감축하고 배출권을 팝니다.' });
      const hTab = ctx.auxBox({ title: '③ 정책수단 비교 — 배출권거래제 vs 탄소세',
        note: '같은 탄소가격을 세율로 부과했을 때와 비교합니다. 감축량은 같고 돈의 흐름만 달라집니다.', height: 'auto' });
      const ecDS = await ctx.echartsInit(hDS);
      const ecFirm = await ctx.echartsInit(hFirm);
      const tab = ctx.ui.table(hTab, { head: ['항목', '배출권거래제(ETS)', '탄소세'], rows: [] });

      const AX = { axisLine: { lineStyle: { color: '#2b3757' } }, axisLabel: { color: C_DIM, fontSize: 10 },
                   splitLine: { lineStyle: { color: '#1c2540' } }, nameTextStyle: { color: C_DIM, fontSize: 10 } };
      ecDS.setOption({
        backgroundColor: 'transparent', grid: { left: 46, right: 14, top: 26, bottom: 34 },
        tooltip: { trigger: 'axis', valueFormatter: function (v) { return U.fmt(v, 1) + ' MtCO₂'; } },
        legend: { top: 0, textStyle: { color: C_DIM, fontSize: 10 }, itemHeight: 8 },
        xAxis: Object.assign({ type: 'value', name: '가격(천원/tCO₂)' }, AX),
        yAxis: Object.assign({ type: 'value', name: 'MtCO₂' }, AX),
        series: [
          { name: '수요(구매)', type: 'line', smooth: true, symbol: 'none', data: [], lineStyle: { width: 2.2, color: '#f87171' }, areaStyle: { color: 'rgba(248,113,113,.12)' } },
          { name: '공급(판매)', type: 'line', smooth: true, symbol: 'none', data: [], lineStyle: { width: 2.2, color: C_GREEN }, areaStyle: { color: 'rgba(61,220,151,.12)' } },
          { name: '현재 가격', type: 'line', symbol: 'circle', symbolSize: 9, data: [], lineStyle: { width: 1.2, type: 'dashed', color: '#fbbf24' }, itemStyle: { color: '#fbbf24' } }
        ]
      });
      ecFirm.setOption({
        backgroundColor: 'transparent', grid: { left: 46, right: 58, top: 18, bottom: 34 },
        tooltip: {
          formatter: function (p) {
            return '<b>기업 #' + p.value[3] + '</b><br>배출량 ' + U.fmt(p.value[0], 2) + ' MtCO₂<br>감축률 ' +
              U.fmt(p.value[1], 1) + '%<br>비용계수 k=' + U.fmt(p.value[4], 2) + '<br>순부담 ' + U.fmt(p.value[2], 0) + ' 억원';
          }
        },
        visualMap: { dimension: 2, min: 0, max: 1, calculable: false, right: 4, top: 'middle', itemHeight: 70,
          textStyle: { color: C_DIM, fontSize: 9.5 }, precision: 0, inRange: { color: [C_CYAN, C_GREEN, '#fbbf24', '#f87171'] } },
        xAxis: Object.assign({ type: 'value', name: '배출량(MtCO₂)' }, AX),
        yAxis: Object.assign({ type: 'value', name: '감축률(%)', max: 100 }, AX),
        series: [{ type: 'scatter', data: [], symbolSize: function (v) { return U.clamp(5 + Math.sqrt(v[0]) * 22, 5, 26); },
          itemStyle: { opacity: 0.82, borderColor: 'rgba(255,255,255,.35)', borderWidth: 0.6 } }]
      });

      /* ============================================================
         5. 갱신 함수
      ============================================================ */
      function render(res) {
        lastRes = res;
        const pr = res.pr;
        /* KPI */
        kEq.set(U.fmt(res.eq, 0), {
          tone: 'accent',
          sub: res.capped ? '⚠ 30만원에서도 목표 미달 (국내 잠재량 한계)'
                          : '현재 설정 ' + U.fmt(pr, 0) + '원 · K-ETS 실제 ' + U.fmt(D.econ.etsWonPerT, 0) + '원'
        });
        kQ.set(U.fmt(res.Qtot, 1), { sub: '잠재량 ' + U.fmt(POT, 0) + ' Mt 중 ' + U.pct(res.Qtot / POT * 100, 0) +
          (res.offUse > 0 ? ' · 국외 ' + U.fmt(res.offUse, 1) + ' Mt 포함' : '') });
        kAch.set(U.fmt(res.achieve, 1), {
          tone: res.achieve >= 99.5 ? 'ok' : (res.achieve >= 70 ? 'mid' : 'bad'), bar: res.achieve / 100,
          sub: '목표 ' + U.fmt(res.need, 1) + ' Mt · ' + (res.short > 0.05 ? '부족 ' + U.fmt(res.short, 1) + ' Mt' : '잉여 ' + U.fmt(res.surplus, 1) + ' Mt')
        });
        kSoc.set(U.won(res.socialWon), { sub: '기업 총부담 ' + U.won(res.burdenWon) + ' (거래·세금 포함)' });
        kGov.set(U.won(res.auctionWon), { sub: '유상할당 ' + U.pct(100 - P.free, 0) + ' · 탄소세라면 ' + U.won(res.taxRevWon) });
        const ratio = pr / SCC * 100;
        kScc.set(U.fmt(ratio, 1), {
          tone: ratio >= 80 ? 'ok' : (ratio >= 40 ? 'mid' : 'bad'), bar: ratio / 100,
          sub: '사회적 비용 ' + U.fmt(SCC, 0) + '원/tCO₂ 대비'
        });

        /* 3D */
        ec3.setOption({
          visualMap: { min: U.round(res.grid.min, 1), max: U.round(res.grid.max, 1) },
          series: [{ data: res.grid.data }, { data: [res.grid.cur] }]
        });
        /* D3 */
        drawD3();
        /* 보조차트 */
        ecDS.setOption({ series: [
          { data: res.curve.map(function (c) { return [c[0], c[1]]; }) },
          { data: res.curve.map(function (c) { return [c[0], c[2]]; }) },
          { data: [[pr / 1000, 0], [pr / 1000, Math.max(res.dem, res.sup)]] }
        ] });
        const fd = res.rows.map(function (f) {
          return [U.round(f.e, 3), U.round(f.e > 0 ? f.q / f.e * 100 : 0, 1), U.round(f.burden / 1e8, 0), f.i, U.round(f.k, 2)];
        });
        const bs = fd.map(function (d) { return d[2]; });
        ecFirm.setOption({
          visualMap: { min: Math.min.apply(null, bs.concat([0])), max: Math.max.apply(null, bs.concat([1])) },
          series: [{ data: fd }]
        });
        tab.set([
          ['총 감축량', U.fmt(res.Qtot, 1) + ' MtCO₂', P.tax ? U.fmt(res.Qtot, 1) + ' MtCO₂ (동일)' : '—'],
          ['정부 수입', U.won(res.auctionWon), P.tax ? U.won(res.taxRevWon) : '—'],
          ['기업 총부담', U.won(res.burdenWon), P.tax ? U.won(res.abateWon + res.taxRevWon) : '—'],
          ['사회적 총비용', U.won(res.socialWon), P.tax ? U.won(res.abateWon) : '—'],
          ['감축량 상한', '할당량으로 목표 고정', P.tax ? '가격만 고정(감축량 불확실)' : '—']
        ], ['평균 감축단가', U.won(res.Qtot > 0 ? res.socialWon / (res.Qtot * 1e6) : 0) + '/tCO₂', P.tax ? '세율 ' + U.fmt(pr, 0) + '원/tCO₂' : '—']);

        ctx.setStatus('가격 ' + U.fmt(pr, 0) + '원/tCO₂ · 균형 ' + U.fmt(res.eq, 0) + '원 · 감축 ' + U.fmt(res.Qtot, 1) +
          '/' + U.fmt(res.need, 1) + ' MtCO₂ (달성률 ' + U.fmt(res.achieve, 0) + '%) · 기업 ' + P.firms + '개' +
          (res.penaltyWon > 0 ? ' · 과징금 ' + U.won(res.penaltyWon) : ''));
      }

      const refresh = U.raf(function () { render(compute()); });

      const ro = new ResizeObserver(U.debounce(function () { layout(); drawD3(); }, 70));
      ro.observe(ctx.stage);

      /* ============================================================
         6. 조작 패널
      ============================================================ */
      let sPrice, sTarget, sFree, sFirms, sSeed, tIntl, sIntlP, tBank, tTax, tAuto;

      function reset() {
        sPrice.set(D.econ.etsWonPerT, true); P.price = D.econ.etsWonPerT;
        sTarget.set(12, true); P.target = 12;
        sFree.set(90, true); P.free = 90;
        sFirms.set(60, true); P.firms = 60;
        sSeed.set(7, true); P.seed = 7;
        tIntl.set(false, true); P.intl = false;
        sIntlP.set(20000, true); P.intlPrice = 20000;
        tBank.set(true, true); P.banking = true;
        tTax.set(false, true); P.tax = false;
        tAuto.set(false, true); P.autoEq = false;
        buildFirms(); refresh(); ctx.notify('기본값으로 되돌렸습니다');
      }

      const g1 = ctx.ui.group(ctx.controls, '💰 탄소가격');
      sPrice = ctx.ui.slider(g1, {
        label: '배출권 가격', min: 0, max: 200000, step: 1000, value: P.price, unit: '원/tCO₂',
        fmt: function (v) { return U.fmt(v, 0); },
        help: '기업이 1톤을 배출할 권리를 사는 값입니다. 실제 K-ETS(KAU)는 9,000원 안팎, 탄소의 사회적 비용은 약 262,000원/tCO₂로 추정됩니다.',
        onChange: function (v) { P.price = v; if (P.autoEq) { P.autoEq = false; tAuto.set(false, true); } refresh(); }
      });
      ctx.ui.buttonRow(g1, [
        { label: '🔍 시장 균형가격 찾기', variant: 'accent', onClick: function () {
            const eq = Math.round(compute().eq / 1000) * 1000;
            P.autoEq = false; tAuto.set(false, true);
            P.price = eq; sPrice.set(eq, true); refresh();
            ctx.notify('균형가격 ' + U.fmt(eq, 0) + '원/tCO₂ 로 맞췄습니다');
          } },
        { label: '기본값', onClick: reset }
      ]);
      tAuto = ctx.ui.toggle(g1, { label: '균형가격 자동 추종', value: P.autoEq,
        help: '켜면 슬라이더 값 대신 매번 계산한 균형가격을 그대로 사용합니다.',
        onChange: function (v) { P.autoEq = v; refresh(); } });

      const g2 = ctx.ui.group(ctx.controls, '🎯 할당 설계');
      sTarget = ctx.ui.slider(g2, { label: '국가 감축목표', min: 0, max: 40, step: 1, value: P.target, unit: '%',
        help: '2018년 배출량 727.6 MtCO₂ 대비 감축률입니다. 2030 NDC는 40%입니다(국외감축·CCUS 포함).',
        onChange: function (v) { P.target = v; refresh(); } });
      sFree = ctx.ui.slider(g2, { label: '무상할당 비율', min: 0, max: 100, step: 5, value: P.free, unit: '%',
        help: '공짜로 나눠주는 배출권 비율입니다. 나머지는 정부가 경매로 팝니다(유상할당). K-ETS 3차 기간은 대체로 90% 안팎이 무상입니다.',
        onChange: function (v) { P.free = v; refresh(); } });

      const g3 = ctx.ui.group(ctx.controls, '🏭 기업 구성');
      sFirms = ctx.ui.slider(g3, { label: '기업 수', min: 10, max: 200, step: 10, value: P.firms, unit: '개',
        help: '배출량은 로그정규분포로 만듭니다. 소수 대기업이 대부분을 배출하는 실제 구조를 닮습니다.',
        onChange: function (v) { P.firms = v; buildFirms(); refresh(); } });
      sSeed = ctx.ui.slider(g3, { label: '기업 구성 바꾸기(시드)', min: 1, max: 50, step: 1, value: P.seed, unit: '번',
        help: '같은 시드는 항상 같은 기업 집단을 만듭니다(재현 가능). 숫자를 바꾸면 다른 기업 구성으로 다시 실험합니다.',
        onChange: function (v) { P.seed = v; buildFirms(); refresh(); } });

      const g4 = ctx.ui.group(ctx.controls, '🌐 유연성 수단');
      tIntl = ctx.ui.toggle(g4, { label: '국외감축(상쇄) 허용', value: P.intl,
        help: '파리협정 6조 국제감축 실적을 국내 목표에 쓰는 것입니다. 할당량의 5%까지만 허용한다고 가정했습니다.',
        onChange: function (v) { P.intl = v; refresh(); } });
      sIntlP = ctx.ui.slider(g4, { label: '국외감축 단가', min: 5000, max: 50000, step: 1000, value: P.intlPrice, unit: '원/tCO₂',
        fmt: function (v) { return U.fmt(v, 0); },
        help: '국외 단가가 국내 배출권보다 싸면 기업은 국외감축을 먼저 씁니다. 결과적으로 가격 상한 역할을 합니다.',
        onChange: function (v) { P.intlPrice = v; refresh(); } });
      tBank = ctx.ui.toggle(g4, { label: '이월·차입 허용', value: P.banking,
        help: '끄면 부족분에 과징금이 붙습니다(시장가격의 3배, 1톤당 10만원 상한 — 실제 K-ETS 규정).',
        onChange: function (v) { P.banking = v; refresh(); } });
      tTax = ctx.ui.toggle(g4, { label: '탄소세 비교 표시', value: P.tax,
        help: '같은 가격을 세율로 부과했을 때의 정부 수입·기업 부담을 아래 비교표에 함께 보여줍니다.',
        onChange: function (v) { P.tax = v; refresh(); } });

      /* ============================================================
         7. 계산식 · 가정 · 출처
      ============================================================ */
      ctx.ui.formula(ctx.info, {
        title: '① 한계감축비용(MACC) 계단함수',
        desc: '감축 수단을 값싼 것부터 줄 세운 뒤 누적하면 계단 모양 곡선이 됩니다. 탄소가격 P보다 싼 수단만 실행됩니다.',
        eq: ['Q(P) = Σ_{cost_j ≤ P} pot_j', 'C(P) = Σ_{cost_j ≤ P} pot_j × cost_j'],
        list: ['pot_j : 수단 j 의 감축 잠재량(MtCO₂/년)', 'cost_j : 수단 j 의 한계감축비용(원/tCO₂)',
               'cost_j &lt; 0 인 수단(LED·단열 등)은 <b>비용 절감형</b> — 돈을 벌면서 줄이는 구간입니다',
               '총 잠재량 Σpot = ' + U.fmt(POT, 0) + ' MtCO₂ = 기준배출량의 ' + U.pct(POT / BASE * 100, 1)]
      });
      ctx.ui.formula(ctx.info, {
        title: '② 기업의 선택 — 감축할까, 사올까',
        desc: '기업은 한계감축비용이 배출권 가격과 같아지는 지점까지 감축하고, 나머지 부족분은 배출권을 삽니다. 이것이 배출권거래제가 “같은 감축량을 가장 싸게” 달성하는 원리입니다.',
        eq: ['c_i(q) = k_i × MACC(q / s_i)', 'q_i*(P) = Σ_{ k_i·cost_j ≤ P } pot_j · s_i',
             '순포지션 net_i = e_i − q_i* − 할당_i   ( + 구매 / − 판매 )'],
        list: ['e_i : 기업 i 의 배출량(로그정규분포, Σe_i = ' + U.fmt(BASE, 1) + ' MtCO₂)',
               's_i = e_i / Σe : 배출량 비중 (국가 잠재량을 기업 규모로 배분)',
               'k_i : 기업별 감축 난이도 배율 0.5~2.0 (설비·업종 차이)',
               '할당_i = 총할당량 × s_i (과거 배출 기준 그랜드파더링)']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 시장 균형가격 (이분법 40회)',
        desc: '수요와 공급이 같아지는 가격을 0~300,000원 구간에서 이분법으로 찾습니다. Σ(e−q−할당) 을 정리하면 “목표 감축량 − 실제 감축량”이 되므로, 균형가격은 곧 목표를 정확히 달성시키는 가격입니다.',
        eq: ['총할당량 A = E_base × (1 − r)', '수요 = Σ max(0, e_i − q_i* − 할당_i)', '공급 = Σ max(0, 할당_i + q_i* − e_i)',
             'ED(P) = 수요 − 공급 = E_base·r − Q(P) − Off(P) = 0'],
        list: ['r : 국가 감축목표(%)', 'Off(P) : 국외감축 공급(할당량의 5% 한도, 단가 이상에서 유입)',
               '이분법: ED(중간값) &gt; 0 이면 하한을 올리고, 아니면 상한을 내립니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 사회적 총비용 ≠ 기업 부담',
        desc: '배출권을 사고파는 돈은 기업 A에서 기업 B로 옮겨갈 뿐, 나라 전체로 보면 사라지지도 생기지도 않습니다(이전지출, transfer payment). 그래서 사회적 총비용에는 <b>실제로 설비를 바꾸는 데 든 돈(감축비용)만</b> 넣습니다.',
        eq: ['사회적 총비용 = Σ 감축비용 ( + 국외감축 구입비 )',
             '기업 총부담 = 감축비용 + 배출권 순구매액 + 유상할당 매입액 ( + 과징금 )',
             '정부 유상할당 수입 = A × (1 − 무상비율) × P'],
        list: ['과징금(이월·차입 불허 시) = 부족분 × min(3P, 100,000원/tCO₂)',
               '무상할당은 배출권을 공짜로 주는 것이므로 감축 유인(가격)은 그대로 남고, 정부 수입만 줄어듭니다']
      });
      ctx.ui.formula(ctx.info, {
        title: '⑤ 탄소세 비교 · 사회적 비용(SCC)',
        desc: '같은 가격을 세금으로 매기면 기업의 감축 판단은 똑같아 감축량도 같습니다. 다만 배출권거래제는 <b>총량(감축량)</b>을 확정하고 가격이 흔들리며, 탄소세는 <b>가격</b>을 확정하고 감축량이 흔들립니다.',
        eq: ['탄소세 정부 수입 = (E_base − Q) × P', 'SCC = 190 USD/tCO₂ × 1,380 원/USD ≈ ' + U.fmt(SCC, 0) + ' 원/tCO₂',
             '가격 적정성 = P / SCC × 100 (%)'],
        list: ['SCC(탄소의 사회적 비용): 1톤을 더 배출할 때 미래에 발생하는 피해의 현재가치',
               '현재 K-ETS 가격 9,000원은 SCC의 약 ' + U.pct(D.econ.etsWonPerT / SCC * 100, 1) + ' 수준 — 배출의 실제 피해가 값에 거의 반영되지 않았다는 뜻입니다',
               '3D 지형의 높이 = 감축비용 + (목표 미달량 × SCC). 목표별로 “가장 싼 가격”이 골짜기로 나타납니다']
      });
      ctx.ui.note(ctx.info,
        '⚠️ 교육용 단순화입니다. ① MACC 13개 수단은 <b>학습용 가정값</b>이며 실제 감축비용은 업종·시점별로 크게 다릅니다. ' +
        '② 실제 K-ETS는 국가 배출량의 약 73%만 대상으로 하지만, 여기서는 기준배출량 전체를 대상으로 단순화했습니다. ' +
        '③ 기업 수·배출 분포·비용계수는 난수로 만든 가상 기업입니다. ' +
        '④ 국내 감축잠재량 합계가 ' + U.fmt(POT, 0) + ' MtCO₂(기준배출량의 ' + U.pct(POT / BASE * 100, 1) + ')뿐이므로, ' +
        '목표를 22% 이상으로 올리면 어떤 가격에서도 국내 수단만으로는 달성할 수 없습니다 — 실제 NDC 40%가 국외감축·CCUS를 포함하는 이유입니다.', 'warn');
      ctx.ui.sources(ctx.info, [
        '<b>기준 배출량 727.6 MtCO₂eq (2018)</b>: 온실가스종합정보센터(GIR) 국가 인벤토리 근사값',
        '<b>배출권 가격 9,000원/tCO₂ · 범위 ' + U.fmt(D.econ.etsRange[0], 0) + '~' + U.fmt(D.econ.etsRange[1], 0) + '원</b>: 최근 KAU 시장가 근사(data.js econ.etsWonPerT)',
        '<b>MACC 13개 수단</b>: data.js econ.macc — 부문별 한계감축비용 학습용 가정값',
        '<b>탄소의 사회적 비용 190 USD/tCO₂</b>: 문헌 범위(수십~수백 USD)의 중앙값 근사, 환율 1,380원/USD 적용',
        '<b>과징금 = 시장가격 3배(10만원/t 상한)</b>: 「온실가스 배출권의 할당 및 거래에 관한 법률」 규정',
        '<b>국외감축 한도 5%</b>: K-ETS 상쇄배출권(KOC) 제출 한도 규정을 단순 반영',
        '<b>무상할당 90%</b>: K-ETS 3차 계획기간 유상할당 비율(10% 내외)을 반영한 기본값'
      ]);

      /* ============================================================
         8. 내보내기 · 정리
      ============================================================ */
      ctx.registerExport(function () {
        const r = lastRes || compute();
        const out = [
          ['# 배출권거래제(K-ETS)·한계감축비용 시뮬레이션'],
          ['배출권 가격(원/tCO2)', Math.round(r.pr)],
          ['시장 균형가격(원/tCO2)', Math.round(r.eq)],
          ['국가 감축목표(%)', P.target],
          ['무상할당 비율(%)', P.free],
          ['기업 수', P.firms], ['시드', P.seed],
          ['국외감축 허용', P.intl ? '예' : '아니오'], ['국외감축 단가(원/tCO2)', P.intlPrice],
          ['이월·차입 허용', P.banking ? '예' : '아니오'],
          ['목표 감축량(MtCO2)', U.round(r.need, 2)],
          ['총 감축량(MtCO2)', U.round(r.Qtot, 2)],
          ['목표 달성률(%)', U.round(r.achieve, 1)],
          ['사회적 총비용(원)', Math.round(r.socialWon)],
          ['기업 총부담(원)', Math.round(r.burdenWon)],
          ['정부 유상할당 수입(원)', Math.round(r.auctionWon)],
          ['탄소세 정부 수입(원)', Math.round(r.taxRevWon)],
          ['사회적 비용 대비 가격(%)', U.round(r.pr / SCC * 100, 2)],
          [],
          ['# 감축수단(MACC)'],
          ['수단', '잠재량(MtCO2)', '한계비용(원/tCO2)', '누적잠재량(MtCO2)', '현재가격에서 채택']
        ];
        CUM.forEach(function (o) {
          out.push([o.name, U.round(o.pot, 2), o.cost, U.round(o.x1, 2), o.cost <= r.pr ? '채택' : '미채택']);
        });
        out.push([]);
        out.push(['# 기업별 결과']);
        out.push(['기업번호', '배출량(MtCO2)', '비용계수k', '할당량(MtCO2)', '감축량(MtCO2)', '감축률(%)', '순매매(MtCO2,+구매)', '감축비용(원)', '순부담(원)']);
        r.rows.forEach(function (f) {
          out.push([f.i, U.round(f.e, 4), U.round(f.k, 3), U.round(f.al, 4), U.round(f.q, 4),
            U.round(f.e > 0 ? f.q / f.e * 100 : 0, 1), U.round(f.net, 4), Math.round(f.cost), Math.round(f.burden)]);
        });
        return out;
      });

      ctx.onDispose(function () {
        ro.disconnect();
        try { gHit.selectAll('rect').on('mousemove', null).on('mouseleave', null); } catch (e) { console.warn('D3 이벤트 해제 실패', e); }
        try { svg.remove(); } catch (e) { console.warn('D3 SVG 제거 실패', e); }
        if (tip.parentNode) tip.parentNode.removeChild(tip);
        F = null; lastRes = null;
      });

      refresh();
    }
  });
})(window.ClimateSim);
