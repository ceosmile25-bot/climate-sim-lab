/* =====================================================================
   산림 탄소흡수원 시뮬레이터 — 수종·임령·벌기령으로 흡수량과 저장량을 본다
   사용 라이브러리: p5.js WEBGL(3D 숲), Chart.js 4(보조 그래프)
   핵심 계산식: A(age) = A_max × (age/peak) × exp(1 − age/peak)   [tCO₂/ha/년]
                (단봉형 생장곡선 = 어린 나무·늙은 나무는 적게, 정점에서 최대)
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'forest-sink',
    title: '산림 탄소흡수원 시뮬레이터',
    icon: '🌳',
    category: 'sink',
    tags: ['산림', '탄소흡수원', '임령', '벌기령', '조림', 'forest', 'carbon sink', 'HWP'],
    libs: ['p5.js WEBGL', 'Chart.js 4'],
    needs: ['p5', 'chart'],
    summary: '수종·임령·벌기령을 바꿔 연간 흡수량과 탄소저장량을 계산합니다.',

    async mount(ctx) {
      const U = ctx.util;
      const F = ctx.data.forest;                 /* 산림 기초자료 */
      const SPS = F.species;                     /* 수종 6종 */
      const SINK = ctx.data.ghg.removals.find(function (r) { return r.id === 'sink'; });
      const NAT_SINK_T = F.sinkMt * 1e6;         /* 국가 산림흡수량 41.3 MtCO₂ → tCO₂ */
      const NAT_2030_T = Math.abs(SINK ? SINK.t2030 : 26.7) * 1e6;

      /* 환산 기준 (교육용 고정 가정값) */
      const CAR_T = 2.0;        /* 승용차 1대 연간 배출 tCO₂ (연 1.3만km·연비 12km/L 가정) */
      const HOME_T = 3.2;       /* 가구 1곳 연간 전기·가스 배출 tCO₂ */
      const HWP_DECAY = 0.02;   /* 목재제품(HWP) 연간 탄소 손실률 2% */
      const OLD_FLOOR = 0.15;   /* 노령림 흡수량 수렴값 = A_max의 15% */

      /* ---------------------------------------------------------------
         1) 파라미터 (슬라이더가 바꾸는 값)
      --------------------------------------------------------------- */
      const DEF = {
        sp: 'pine', area: 100, age: 25, years: 50,
        rot: 40, harvest: true, replant: true,
        hwp: 40, loss: 0.5, density: 1200
      };
      const P = Object.assign({}, DEF);
      const spec = function () {
        return SPS.find(function (s) { return s.id === P.sp; }) || SPS[0];
      };

      /* ---------------------------------------------------------------
         2) 순수 계산 (DOM·3D 를 만지지 않는다)
      --------------------------------------------------------------- */

      /* 임령별 ha당 연간 흡수량 [tCO₂/ha/년]
         age=peak 에서 A_max, 그 전후로 작아지는 단봉(單峰)형.
         maxAge 를 넘으면 A_max×0.15 로 완만히 수렴(노령림 정체) */
      function perHa(sp, age) {
        if (age <= 0) return 0;
        const f = function (a) { return (a / sp.peakAge) * Math.exp(1 - a / sp.peakAge); };
        if (age <= sp.maxAge) return sp.absorb * f(age);
        const tail = OLD_FLOOR + (f(sp.maxAge) - OLD_FLOOR) * Math.exp(-(age - sp.maxAge) / 15);
        return sp.absorb * Math.max(OLD_FLOOR, tail);
      }

      /* 밀도 보정: 표준 1,200그루/ha 대비 (밀도비)^0.6
         — 그루수를 2배로 심어도 햇빛·양분 경쟁 때문에 흡수는 2배가 되지 않는다 */
      function densFactor(d) { return Math.pow(d / F.treePerHa, 0.6); }

      function compute() {
        const sp = spec();
        const dens = densFactor(P.density);
        const loss = P.loss / 100;
        const hwpF = P.hwp / 100;
        const area = P.area;

        /* (a) 지금까지 자란 생체 탄소저장량 = 1년~현재임령 흡수 누적(손실 반영) */
        let live = 0;
        for (let a = 1; a <= P.age; a++) {
          live += perHa(sp, a) * area * (1 - loss) * dens - loss * live;
        }
        const live0 = live;

        /* (b) 현재 시점 값 */
        const gross = perHa(sp, P.age) * area * (1 - loss) * dens;   /* 총 연간 흡수 tCO₂/년 */
        const fire0 = loss * live0;                                   /* 산불·병해충 배출 tCO₂/년 */
        const trees = area * P.density;
        const kgTree = trees > 0 ? gross * 1000 / trees : 0;

        /* (c) 시뮬레이션 기간 연차별 추적 (벌채·재조림·HWP) */
        let age = P.age, hwp = 0, cum = 0, bare = false;
        let cutCnt = 0, cutEmit = 0, fireSum = 0, grossSum = 0;
        const rows = [];
        for (let t = 1; t <= P.years; t++) {
          const ageNow = bare ? 0 : age;
          const g = bare ? 0 : perHa(sp, age) * area * (1 - loss) * dens;
          const fire = loss * live;
          live = live + g - fire;

          const dec = hwp * HWP_DECAY;       /* 목재제품 분해 배출 */
          hwp -= dec;

          let hEmit = 0, cut = 0;
          if (P.harvest && !bare && age >= P.rot) {
            hwp += live * hwpF;              /* 목재제품으로 이동(저장 계속) */
            hEmit = live * (1 - hwpF);        /* 나머지는 분해·연소로 배출 */
            live = 0; cut = 1; cutCnt++; cutEmit += hEmit;
            if (P.replant) age = 0; else bare = true;
          }
          const net = g - fire - hEmit - dec;
          cum += net; grossSum += g; fireSum += fire;
          rows.push({ t: t, age: ageNow, g: g, fire: fire, cut: cut, hEmit: hEmit,
                      live: live, hwp: hwp, total: live + hwp, cum: cum });
          if (!bare) age++;
        }
        const last = rows[rows.length - 1] || { total: 0, cum: 0, live: 0, hwp: 0 };

        /* (d) 임령별 흡수곡선 (0~80년, ha당) */
        const curve = [];
        for (let a = 0; a <= 80; a++) curve.push(perHa(sp, a));

        return {
          sp: sp, dens: dens, trees: trees, gross: gross, net0: gross - fire0,
          live0: live0, fire0: fire0, perHaNow: gross / Math.max(area, 1e-9),
          kgTree: kgTree, peak: sp.absorb * dens,
          share: gross / NAT_SINK_T * 100, share30: gross / NAT_2030_T * 100,
          cars: gross / CAR_T, homes: gross / HOME_T,
          rows: rows, endTotal: last.total, endLive: last.live, endHwp: last.hwp,
          cumNet: last.cum, cutCnt: cutCnt, cutEmit: cutEmit,
          fireSum: fireSum, grossSum: grossSum, curve: curve
        };
      }

      /* ---------------------------------------------------------------
         3) 3D 숲 (p5.js WEBGL · 인스턴스 모드)
      --------------------------------------------------------------- */
      await ctx.load('p5');

      const MAX_TREE = 400;
      const rnd = U.rng(20240501);  /* 시드 고정 → 새로고침해도 같은 숲 배치 */
      const spots = [];             /* 위치는 −1~1 정규화. 실제 폭은 표본면적에서 계산 */
      for (let i = 0; i < MAX_TREE; i++) {
        spots.push({
          nx: rnd() * 2 - 1, nz: rnd() * 2 - 1,
          s: 0.78 + rnd() * 0.44,          /* 개체별 크기 편차 */
          r: rnd() * Math.PI * 2, tone: 0.82 + rnd() * 0.36
        });
      }
      const dust = [];              /* 상승 파티클(흡수되는 CO₂ 표현) */
      for (let i = 0; i < 90; i++) {
        dust.push({ nx: rnd() * 2 - 1, nz: rnd() * 2 - 1, y: rnd() * 46, v: 3 + rnd() * 5 });
      }

      function hex2rgb(hx) {
        hx = String(hx).replace('#', '');
        return [parseInt(hx.slice(0, 2), 16), parseInt(hx.slice(2, 4), 16), parseInt(hx.slice(4, 6), 16)];
      }
      const CL = function (v) { return v < 0 ? 0 : (v > 255 ? 255 : v); };   /* 색 0~255 로 자르기 */
      const CROWN_STEP = [1, 0.82, 0.64];                                    /* 수관 3단 밝기 */

      /* 3D가 읽는 상태 — render()가 갱신한다 */
      const V = {
        age: DEF.age, hMax: 30, crown: [22, 101, 52], count: 300,
        vigor: 1, hwpLogs: 0, playing: false, rot: DEF.rot,
        harvest: true, replant: true, speed: 5, absorbPerHa: 6, half: 25
      };
      let inst = null, lastIntAge = DEF.age;

      const sketch = function (p) {
        function sizeCam() {
          p.perspective(p.PI / 3.4, p.width / Math.max(p.height, 1), 1, 4000);
        }
        p.setup = function () {
          const w = ctx.stage.clientWidth || 720, h = ctx.stage.clientHeight || 420;
          p.createCanvas(w, h, p.WEBGL);
          p.noStroke();
          /* 카메라 초기 위치(숲을 비스듬히 내려다보는 각도) */
          p.camera(0, -44, 82, 0, -13, 0, 0, 1, 0);
          sizeCam();
        };
        /* 바깥(ResizeObserver)에서 부르는 크기 변경 함수 */
        p.csResize = function (w, h) { p.resizeCanvas(w, h); sizeCam(); };

        let fcnt = 0;
        p.draw = function () {
          const dt = Math.min(p.deltaTime / 1000, 0.05);

          /* 첫 프레임·레이아웃 변경 대비: 스테이지 크기와 캔버스 크기를 맞춘다 */
          if (fcnt++ % 20 === 0) {
            const sw = ctx.stage.clientWidth, sh = ctx.stage.clientHeight;
            if (sw > 40 && sh > 40 && (Math.abs(sw - p.width) > 2 || Math.abs(sh - p.height) > 2)) {
              p.csResize(sw, sh);
            }
          }

          /* --- 시간 재생: 임령을 흐르게 하고 벌기령에서 벌채 --- */
          if (V.playing) {
            V.age += V.speed * dt;
            if (V.harvest && V.age >= V.rot) {
              if (V.replant) V.age = 0.6;            /* 재조림 → 다시 자란다 */
              else { V.age = V.rot; V.playing = false; }
            } else if (V.age > 80) V.age = 1;
            const ia = Math.max(1, Math.min(80, Math.round(V.age)));
            if (ia !== lastIntAge) { lastIntAge = ia; onPlayAge(ia); }
          }

          p.background(7, 10, 20);
          p.orbitControl(2, 2, 0.1);                 /* 드래그 회전·휠 확대 */
          p.ambientLight(68);
          p.directionalLight(255, 248, 232, -0.4, 0.92, -0.35);   /* 위에서 내리쬐는 햇빛 */
          p.directionalLight(58, 78, 112, 0.45, -1, 0.5);         /* 아래·뒤쪽 보조광 */

          /* 지면(흙) — 표본 구역만 그린다 */
          const HF = V.half;
          p.push();
          p.fill(48, 40, 30);
          p.rotateX(p.HALF_PI);
          p.plane(HF * 2.15, HF * 2.15);
          p.pop();

          /* 나무 — 높이 h(age) = h_max × (1 − e^(−0.045·age)) */
          const grow = 1 - Math.exp(-0.045 * Math.max(V.age, 0));
          const hBase = V.hMax * grow;
          const c = V.crown;
          for (let i = 0; i < V.count; i++) {
            const s = spots[i];
            const h = Math.max(hBase * s.s, 0.25);
            p.push();
            p.translate(s.nx * HF, 0, s.nz * HF);
            p.rotateY(s.r);
            /* 줄기 */
            p.fill(86, 62, 42);
            p.push();
            p.translate(0, -h * 0.3, 0);
            p.scale(Math.max(h * 0.022, 0.04), h * 0.62, Math.max(h * 0.022, 0.04));
            p.cylinder(1, 1, 6, 1, true, false);
            p.pop();
            /* 수관 3단 (아래가 넓고 어두운 톤) */
            const t = s.tone * V.vigor;
            for (let k = 0; k < 3; k++) {
              const f = CROWN_STEP[k] * t;
              p.fill(CL(c[0] * f), CL(c[1] * f), CL(c[2] * f));
              p.push();
              p.translate(0, -h * (0.46 + k * 0.2), 0);
              const rr = h * (0.17 - k * 0.042), hh = h * (0.36 - k * 0.05);
              p.scale(Math.max(rr, 0.04), Math.max(hh, 0.05), Math.max(rr, 0.04));
              p.cone(1, 1, 7, 1, true);
              p.pop();
            }
            p.pop();
          }

          /* 목재제품(HWP) 더미 — 벌채한 나무가 제품으로 저장된 몫 */
          for (let i = 0; i < V.hwpLogs; i++) {
            const row = Math.floor(i / 3), col = i % 3;
            p.push();
            p.fill(146, 108, 66);
            p.translate(-HF * 0.80 + col * 3.4, -1.4 - row * 2.6, HF * 0.86);
            p.rotateZ(p.HALF_PI);
            p.scale(1.3, 9, 1.3);
            p.cylinder(1, 1, 8, 1, true, true);
            p.pop();
          }

          /* 흡수량 파티클 — 흡수가 클수록 빠르고 크게 올라간다 */
          const inten = U.clamp(V.absorbPerHa / 12, 0.05, 1.4);
          p.fill(120, 240, 190);
          for (let i = 0; i < dust.length; i++) {
            const d = dust[i];
            d.y += d.v * inten * dt * 6;
            if (d.y > 54) { d.y = 0; d.nx = rnd() * 2 - 1; d.nz = rnd() * 2 - 1; }
            p.push();
            p.translate(d.nx * HF, -d.y - hBase * 0.35, d.nz * HF);
            p.scale(0.28 + inten * 0.4);
            p.sphere(1, 6, 4);
            p.pop();
          }
        };
      };
      inst = new p5(sketch, ctx.stage);
      ctx.onDispose(function () { try { inst.remove(); } catch (e) { console.warn('p5 해제', e); } });

      /* 스테이지 크기 변화 감지 (p.windowResized 대신 ResizeObserver) */
      let ro = null;
      if (window.ResizeObserver) {
        ro = new ResizeObserver(function () {
          const w = ctx.stage.clientWidth, h = ctx.stage.clientHeight;
          if (w && h && inst && inst.csResize) inst.csResize(w, h);
        });
        ro.observe(ctx.stage);
        ctx.onDispose(function () { ro.disconnect(); });
      }
      ctx.registerSnapshot(function () {
        return inst && inst.canvas ? inst.canvas.toDataURL('image/png') : '';
      });

      /* ---------------------------------------------------------------
         4) KPI · 보조 차트 (그릇 먼저 만들고 render 가 채운다)
      --------------------------------------------------------------- */
      const kAbs = ctx.ui.kpi(ctx.kpis, { label: '연간 흡수량', unit: 'tCO₂/년', tone: 'accent', bar: 0 });
      const kStock = ctx.ui.kpi(ctx.kpis, { label: '누적 탄소저장량', unit: 'tCO₂' });
      const kHa = ctx.ui.kpi(ctx.kpis, { label: 'ha당 흡수', unit: 'tCO₂/ha', bar: 0 });
      const kTree = ctx.ui.kpi(ctx.kpis, { label: '나무 그루수', unit: '주' });
      const kNat = ctx.ui.kpi(ctx.kpis, { label: '국가 흡수원 대비', unit: '%', bar: 0 });
      const kCar = ctx.ui.kpi(ctx.kpis, { label: '상쇄 가능 승용차', unit: '대' });

      const row = ctx.auxRow();
      const hostCurve = ctx.auxBox({
        host: row, title: '🌱 임령별 연간 흡수량 곡선 (ha당)',
        note: '나무도 사람처럼 한창 자랄 때 가장 많이 흡수합니다. 빨간 점이 지금 임령입니다.'
      });
      const hostCum = ctx.auxBox({
        host: row, title: '📦 누적 탄소 저장량',
        note: '벌채하면 저장량이 뚝 떨어지고(톱니), 그 일부는 목재제품(HWP)으로 남습니다.'
      });

      const cCurve = await ctx.chart(hostCurve, {
        type: 'line',
        data: {
          labels: U.range(81),
          datasets: [
            { label: '연간 흡수량', data: [], borderColor: '#3ddc97', backgroundColor: 'rgba(61,220,151,.14)',
              borderWidth: 2, pointRadius: 0, fill: true, tension: 0.25 },
            { label: '현재 임령', data: [], borderColor: '#f87171', backgroundColor: '#f87171',
              pointRadius: 6, pointHoverRadius: 7, showLine: false }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: { callbacks: { title: function (i) { return i[0].label + '년생'; } } } },
          scales: {
            x: { title: { display: true, text: '임령(년)' }, ticks: { maxTicksLimit: 9 } },
            y: { title: { display: true, text: 'tCO₂/ha/년' }, beginAtZero: true }
          }
        }
      });

      const cCum = await ctx.chart(hostCum, {
        type: 'line',
        data: {
          labels: [],
          datasets: [
            { label: '총 저장량(생체+제품)', data: [], borderColor: '#22d3ee', borderWidth: 2, pointRadius: 0, tension: 0 },
            { label: 'HWP(목재제품) 저장', data: [], borderColor: '#fbbf24', borderWidth: 2, pointRadius: 0,
              borderDash: [5, 3], tension: 0 },
            { label: '누적 순흡수', data: [], borderColor: '#7c6cff', borderWidth: 1.6, pointRadius: 0, tension: 0.1 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: true, labels: { boxWidth: 10 } } },
          scales: {
            x: { title: { display: true, text: '시뮬레이션 연차(년)' }, ticks: { maxTicksLimit: 10 } },
            y: { title: { display: true, text: 'tCO₂' } }
          }
        }
      });

      /* ---------------------------------------------------------------
         5) 갱신 — KPI·차트·3D·상태줄을 한 번에
      --------------------------------------------------------------- */
      let R = null;
      function render(r) {
        R = r;
        const sp = r.sp;

        kAbs.set(U.fmt(r.gross, 0), {
          sub: '순흡수 ' + U.fmt(r.net0, 0) + ' tCO₂/년 (산불·병해충 차감)',
          tone: 'accent', bar: r.peak > 0 ? r.perHaNow / r.peak : 0
        });
        kStock.set(U.fmt(r.endTotal, 0), {
          sub: P.years + '년 뒤 · 생체 ' + U.fmt(r.endLive, 0) + ' + 목재제품 ' + U.fmt(r.endHwp, 0) +
               ' · 누적순흡수 ' + U.fmt(r.cumNet, 0),
          tone: r.cumNet >= 0 ? 'ok' : 'bad'
        });
        kHa.set(U.fmt(r.perHaNow, 2), {
          sub: sp.name + ' 정점 ' + U.fmt(r.peak, 1) + ' tCO₂/ha (' + sp.peakAge + '년생)',
          bar: r.peak > 0 ? r.perHaNow / r.peak : 0
        });
        kTree.set(U.fmtKR(r.trees), {
          sub: '1주당 ' + U.fmt(r.kgTree, 1) + ' kgCO₂/년 (기준 30년생 소나무 ' + F.oneTreeKg + ')'
        });
        kNat.set(U.fmt(r.share, 3), {
          sub: '국가 산림흡수 ' + F.sinkMt + ' MtCO₂ 대비 · 2030목표 대비 ' + U.fmt(r.share30, 3) + '%',
          bar: U.clamp(r.share / 0.15, 0, 1)
        });
        kCar.set(U.fmtKR(r.cars), {
          sub: '또는 ' + U.fmtKR(r.homes) + '가구의 연간 배출 상쇄',
          tone: 'ok'
        });

        /* 차트 1 — 임령 곡선 + 현재 지점 */
        cCurve.data.datasets[0].data = r.curve;
        cCurve.data.datasets[0].borderColor = sp.color;
        const pt = new Array(81).fill(null);
        pt[U.clamp(P.age, 0, 80)] = r.curve[U.clamp(P.age, 0, 80)];
        cCurve.data.datasets[1].data = pt;
        cCurve.update('none');

        /* 차트 2 — 누적 저장량(톱니) */
        cCum.data.labels = r.rows.map(function (x) { return x.t; });
        cCum.data.datasets[0].data = r.rows.map(function (x) { return Math.round(x.total); });
        cCum.data.datasets[1].data = r.rows.map(function (x) { return Math.round(x.hwp); });
        cCum.data.datasets[2].data = r.rows.map(function (x) { return Math.round(x.cum); });
        cCum.update('none');

        /* 3D 상태 반영 */
        V.hMax = 17 + sp.maxAge * 0.16;                 /* 수종별 최대 수고(m) 근사 */
        V.crown = hex2rgb(U.mix(sp.color, '#8a6a3a', U.clamp(P.loss / 4, 0, 0.6)));
        V.count = Math.round(U.clamp(P.density * 0.25, 200, MAX_TREE));
        V.vigor = 0.82 + 0.5 * U.clamp(r.perHaNow / Math.max(r.peak, 1e-6), 0, 1);
        V.absorbPerHa = r.perHaNow;
        V.rot = P.rot; V.harvest = P.harvest; V.replant = P.replant;
        if (!V.playing) V.age = P.age;
        V.hwpLogs = Math.round(U.clamp(r.endHwp / Math.max(r.endTotal, 1) * 12, 0, 9));

        /* 화면 표본 구역: 그루수 ÷ 밀도 = 실제 면적(ha) → 정사각형 한 변(m) */
        const plotHa = V.count / P.density;
        V.half = Math.sqrt(plotHa * 10000) / 2;
        ctx.setStatus('임령 ' + Math.round(P.age) + '년 · 그루당 ' + U.fmt(r.kgTree, 1) +
          ' kgCO₂/년 · 화면은 ' + V.count + '그루(≈' + U.fmt(plotHa, 2) + ' ha) 표본 표현' +
          (P.harvest ? ' · 벌기령 ' + P.rot + '년' : ' · 벌채 없음(보전)'));
      }

      const refresh = U.raf(function () { render(compute()); });

      /* 재생 중 임령이 바뀔 때: 슬라이더 표시만 조용히 맞추고 다시 계산 */
      function onPlayAge(a) { P.age = a; sAge.set(a, true); refresh(); }

      /* 재생 정지 (버튼 라벨까지 되돌린다) */
      const PLAY_TXT = '▶ 임령 시간 재생 (벌채·재조림 보기)';
      let btnPlay = null;
      function stopPlay() {
        V.playing = false;
        if (btnPlay) btnPlay.el.textContent = PLAY_TXT;
      }

      /* ---------------------------------------------------------------
         6) 조작 패널
      --------------------------------------------------------------- */
      const g1 = ctx.ui.group(ctx.controls, '🌲 숲 만들기');
      const sSp = ctx.ui.select(g1, {
        label: '수종', value: DEF.sp,
        options: SPS.map(function (s) { return { v: s.id, t: s.name + ' (정점 ' + s.absorb + ' tCO₂/ha)' }; }),
        help: '수종마다 흡수 정점 시기와 최대 수명이 다릅니다. 포플러는 빨리 크고 빨리 늙습니다.',
        onChange: function (v) { P.sp = v; refresh(); }
      });
      const sArea = ctx.ui.slider(g1, {
        label: '조림 면적', min: 1, max: 5000, step: 1, value: DEF.area, unit: 'ha',
        help: '1 ha = 10,000 m²(축구장 약 1.4개). 우리나라 산림 전체는 629만 ha입니다.',
        onChange: function (v) { P.area = v; refresh(); }
      });
      const sDen = ctx.ui.slider(g1, {
        label: '식재밀도', min: 600, max: 3000, step: 50, value: DEF.density, unit: '그루/ha',
        help: '표준은 1,200그루/ha. 빽빽할수록 총 흡수는 늘지만 그루당 흡수는 줄어듭니다.',
        onChange: function (v) { P.density = v; refresh(); }
      });
      const sAge = ctx.ui.slider(g1, {
        label: '현재 임령', min: 1, max: 80, step: 1, value: DEF.age, unit: '년',
        help: '나무 나이입니다. 움직이면 3D 숲의 나무 키가 바로 자랍니다.',
        onChange: function (v) { stopPlay(); P.age = v; lastIntAge = v; refresh(); }
      });

      const g2 = ctx.ui.group(ctx.controls, '🪓 경영 · 수확');
      const sYears = ctx.ui.slider(g2, {
        label: '시뮬레이션 기간', min: 10, max: 100, step: 1, value: DEF.years, unit: '년',
        help: '앞으로 몇 년을 계산할지 정합니다. 오른쪽 아래 「누적 탄소 저장량」 그래프의 가로축입니다.',
        onChange: function (v) { P.years = v; refresh(); }
      });
      const tCut = ctx.ui.toggle(g2, {
        label: '벌채(수확) 실시', value: DEF.harvest,
        help: '끄면 자연림 보전(벌채 없음)입니다. 켜면 벌기령마다 나무를 베어냅니다.',
        onChange: function (v) { P.harvest = v; refresh(); }
      });
      const sRot = ctx.ui.slider(g2, {
        label: '벌기령(수확 나이)', min: 20, max: 80, step: 1, value: DEF.rot, unit: '년',
        help: '이 나이가 되면 벌채합니다. 흡수 정점보다 훨씬 이르게 베면 누적 저장량이 줄어듭니다.',
        onChange: function (v) { P.rot = v; refresh(); }
      });
      const tRe = ctx.ui.toggle(g2, {
        label: '벌채 후 재조림', value: DEF.replant,
        help: '켜면 벤 자리에 다시 심어 임령 1년부터 다시 자랍니다(톱니 모양 반복).',
        onChange: function (v) { P.replant = v; refresh(); }
      });
      const sHwp = ctx.ui.slider(g2, {
        label: '목재이용(HWP) 비율', min: 0, max: 80, step: 1, value: DEF.hwp, unit: '%',
        help: '벤 나무 중 가구·건축재로 오래 쓰이는 비율. 나머지는 곧 분해·연소되어 배출됩니다.',
        onChange: function (v) { P.hwp = v; refresh(); }
      });
      const sLoss = ctx.ui.slider(g2, {
        label: '산불·병해충 손실률', min: 0, max: 3, step: 0.1, value: DEF.loss, unit: '%/년',
        help: '해마다 사라지는 산림 비율입니다. 커지면 3D 수관 색이 갈색으로 바랩니다.',
        onChange: function (v) { P.loss = v; refresh(); }
      });

      const g3 = ctx.ui.group(ctx.controls, '▶️ 시간 재생 · 프리셋');
      btnPlay = ctx.ui.button(g3, {
        label: PLAY_TXT, variant: 'accent',
        onClick: function () {
          if (V.playing) { stopPlay(); ctx.notify('재생을 멈췄습니다'); return; }
          V.playing = true;
          V.age = Math.max(P.age, 1);
          btnPlay.el.textContent = '⏸ 재생 멈춤';
          ctx.notify('시간이 흐릅니다. 벌기령에서 나무가 베이고 다시 자랍니다.');
        }
      });
      ctx.ui.note(g3, '재생 중에는 임령이 1년에 약 5년/초 속도로 흐릅니다.', '');

      function applyPreset(o, msg) {
        Object.assign(P, o);
        stopPlay();
        sSp.set(P.sp, true); sArea.set(P.area, true); sDen.set(P.density, true);
        sAge.set(P.age, true); sYears.set(P.years, true); tCut.set(P.harvest, true);
        sRot.set(P.rot, true); tRe.set(P.replant, true); sHwp.set(P.hwp, true); sLoss.set(P.loss, true);
        lastIntAge = P.age;
        refresh();
        ctx.notify(msg);
      }
      ctx.ui.buttonRow(g3, [
        { label: '천연림 보전', onClick: function () {
            applyPreset({ sp: 'oak', area: 300, density: 900, age: 55, years: 60,
              harvest: false, replant: false, rot: 80, hwp: 0, loss: 0.3 }, '천연림 보전: 베지 않고 오래 두는 경우');
          } },
        { label: '경제림 순환', onClick: function () {
            applyPreset({ sp: 'larch', area: 300, density: 1500, age: 15, years: 60,
              harvest: true, replant: true, rot: 30, hwp: 60, loss: 0.7 }, '경제림 순환: 30년마다 수확하고 다시 심기');
          } },
        { label: '탄소흡수 최대화', variant: 'accent', onClick: function () {
            applyPreset({ sp: 'cypress', area: 300, density: 2200, age: 25, years: 80,
              harvest: true, replant: true, rot: 40, hwp: 80, loss: 0.2 }, '탄소흡수 최대화: 흡수 정점 유지 + 목재 장기이용');
          } }
      ]);
      ctx.ui.buttonRow(g3, [{ label: '기본값으로', onClick: function () { applyPreset(Object.assign({}, DEF), '기본값으로 되돌렸습니다'); } }]);
      ctx.registerReset(function () { applyPreset(Object.assign({}, DEF), '기본값으로 되돌렸습니다'); });

      ctx.ui.legend(ctx.controls, [
        { c: '#22d3ee', t: '총 저장량' }, { c: '#fbbf24', t: 'HWP 저장' }, { c: '#7c6cff', t: '누적 순흡수' }
      ]);

      /* ---------------------------------------------------------------
         7) 계산식 · 가정 · 출처
      --------------------------------------------------------------- */
      ctx.ui.formula(ctx.info, {
        title: '① 임령별 연간 흡수량 (단봉형 생장곡선)',
        desc: '나무는 한창 자랄 때(정점 임령) 가장 많이 흡수하고, 어릴 때와 늙을 때는 적게 흡수합니다. ' +
              'age = peak 에서 정확히 A_max 가 되는 함수를 씁니다.',
        eq: ['A(age) = A_max × (age / peak) × e^(1 − age / peak)',
             'age > maxAge : A → A_max × 0.15 로 수렴 (노령림 정체)'],
        list: ['A_max : 수종별 정점 흡수량 (tCO₂/ha/년, 산림청 값)',
               'peak : 흡수 정점 임령 (소나무 25년, 포플러 12년 등)',
               'maxAge : 수종 최대 임령(년)']
      });
      ctx.ui.formula(ctx.info, {
        title: '② 총 연간 흡수량 (면적·밀도·손실 반영)',
        desc: '밀도를 2배로 심어도 햇빛·양분 경쟁 때문에 흡수는 2배가 되지 않습니다(0.6승 체감 보정).',
        eq: ['E_abs = A(age) × Area × (1 − L) × (D / 1200)^0.6',
             '1주당 흡수 = E_abs × 1000 / (Area × D)   [kgCO₂/주·년]'],
        list: ['Area : 조림 면적(ha)', 'L : 산불·병해충 연간 손실률(0~3%)',
               'D : 식재밀도(그루/ha), 표준 1,200']
      });
      ctx.ui.formula(ctx.info, {
        title: '③ 벌채 · 목재제품(HWP) · 순흡수',
        desc: '벌채 순간 생체탄소는 두 갈래로 갈립니다. 오래 쓰는 목재제품은 저장이 이어지고, ' +
              '나머지는 분해·연소로 배출됩니다. 제품도 해마다 2%씩 잃습니다.',
        eq: ['벌기령 도달: HWP += S_live × h,  배출 = S_live × (1 − h),  S_live = 0',
             'HWP(t+1) = HWP(t) × (1 − 0.02)',
             '순흡수 = 흡수 − 산불배출(L × S_live) − 벌채배출 − HWP분해'],
        list: ['S_live : 생체(줄기·뿌리) 탄소저장량(tCO₂)', 'h : 목재이용 비율(0~80%)',
               '재조림 ON → 임령 1년으로 리셋되어 다시 자람(톱니 곡선)']
      });
      ctx.ui.formula(ctx.info, {
        title: '④ 국가 흡수원 대비 · 상쇄 환산',
        eq: ['비중(%) = E_abs / 41.3 MtCO₂ × 100',
             '승용차 = E_abs / 2.0,   가구 = E_abs / 3.2'],
        list: ['41.3 MtCO₂ : 2018년 국가 산림 등 순흡수량 (2030 목표는 26.7)',
               '승용차 2.0 tCO₂/대·년 : 연 1.3만 km · 연비 12 km/L · 휘발유 2.097 kgCO₂/L',
               '가구 3.2 tCO₂/가구·년 : 전기 300 kWh/월 + 도시가스 60 m³/월 근사']
      });
      ctx.ui.note(ctx.info,
        '⚠️ 실제 산림탄소는 토양탄소·낙엽층·지역 기후·토질까지 함께 봐야 합니다. ' +
        '여기서는 지상·지하 생체와 목재제품만 다루는 <b>교육용 단순 모형</b>이며, ' +
        '3D 숲은 면적 전체가 아니라 일부 표본을 그린 그림입니다.', 'warn');
      ctx.ui.note(ctx.info,
        '💡 슬라이더를 움직여 확인해 보세요 — 벌기령을 흡수 정점보다 훨씬 짧게 잡으면 ' +
        '목재는 자주 얻지만 누적 저장량은 오히려 줄어듭니다.', '');
      ctx.ui.sources(ctx.info, [
        '<b>수종별 흡수량·정점임령</b>: 산림청 「산림탄소흡수량 산정 지침」에서 인용되는 대표값(data.js forest.species)',
        '<b>국가 산림 순흡수 41.3 MtCO₂</b>: 온실가스종합정보센터 2018년 인벤토리(LULUCF)',
        '<b>2030 흡수원 목표 −26.7 MtCO₂</b>: 2030 NDC 상향안 (산림 노령화로 흡수 감소 반영)',
        '<b>표준 밀도 1,200그루/ha · 1주 6.6 kgCO₂</b>: 산림청 30년생 소나무 기준값',
        '<b>HWP 연 2% 손실</b>: 목재제품 반감기 약 35년(IPCC 1차 감쇠 근사)의 단순화',
        '<b>밀도 0.6승 보정 · 노령림 15% 수렴</b>: 경쟁·성장정체를 반영한 이 모듈의 가정값'
      ]);

      /* ---------------------------------------------------------------
         8) CSV 내보내기
      --------------------------------------------------------------- */
      ctx.registerExport(function () {
        const r = R || compute();
        const out = [
          ['산림 탄소흡수원 시뮬레이터 결과'],
          ['수종', r.sp.name, '정점흡수(tCO₂/ha/년)', r.sp.absorb, '정점임령(년)', r.sp.peakAge],
          ['조림면적(ha)', P.area, '식재밀도(그루/ha)', P.density, '나무 그루수(주)', Math.round(r.trees)],
          ['현재임령(년)', P.age, '벌기령(년)', P.harvest ? P.rot : '벌채없음', '재조림', P.replant ? 'O' : 'X'],
          ['목재이용률(%)', P.hwp, '손실률(%/년)', P.loss, '기간(년)', P.years],
          ['연간흡수(tCO₂/년)', Math.round(r.gross), '국가흡수원대비(%)', U.fmt(r.share, 4),
           '상쇄승용차(대)', Math.round(r.cars)],
          [],
          ['연차', '임령(년)', '연간흡수(tCO₂)', '산불배출(tCO₂)', '벌채배출(tCO₂)',
           '생체저장(tCO₂)', 'HWP저장(tCO₂)', '총저장(tCO₂)', '누적순흡수(tCO₂)']
        ];
        r.rows.forEach(function (x) {
          out.push([x.t, x.age, Math.round(x.g), Math.round(x.fire), Math.round(x.hEmit),
                    Math.round(x.live), Math.round(x.hwp), Math.round(x.total), Math.round(x.cum)]);
        });
        return out;
      });

      /* 첫 화면 즉시 그리기 (rAF 를 기다리지 않고 바로 한 번 계산) */
      render(compute());
    }
  });
})(window.ClimateSim);
