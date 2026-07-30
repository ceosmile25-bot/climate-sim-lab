/* =====================================================================
   data.js — 공용 데이터셋 (국내 기후·에너지 대표값)
   ---------------------------------------------------------------------
   ⚠️ 매우 중요 — 이 값들의 성격
     · 모두 "공개된 통계·문헌에서 널리 인용되는 대표값을 반올림한 근사치"입니다.
     · 시뮬레이션 학습용 기본값이며, 공식 통계를 대체하지 않습니다.
     · 각 항목의 note 에 근거와 불확실성을 적어두었습니다.
     · 최신 확정치는 아래 sources 의 기관 사이트에서 확인하세요.
   ---------------------------------------------------------------------
   사용법:  const d = ClimateSim.data;   d.factors.elec  → 0.459
===================================================================== */
(function (CS) {
  'use strict';

  const D = {

    /* ================================================================
       1. 국가 온실가스 배출량
    ================================================================ */
    ghg: {
      note: '온실가스종합정보센터(GIR) 국가 인벤토리에서 널리 인용되는 총배출량(LULUCF 제외) 근사값. 단위 MtCO₂eq.',
      unit: 'MtCO₂eq',
      series: [
        { y: 1990, v: 292 }, { y: 1995, v: 439 }, { y: 2000, v: 503 },
        { y: 2005, v: 561 }, { y: 2010, v: 656 }, { y: 2015, v: 693 },
        { y: 2017, v: 709 }, { y: 2018, v: 727.6 }, { y: 2019, v: 701 },
        { y: 2020, v: 656 }, { y: 2021, v: 677 }, { y: 2022, v: 654 },
        { y: 2023, v: 625 }
      ],
      peakYear: 2018,
      peak: 727.6,
      base2018: 727.6,
      target2030: 436.6,      /* 2018 대비 40% 감축 */
      target2050: 0,          /* 탄소중립(순배출 0) */

      /* 2018년 부문별 배출량 + 2030 NDC(2021.10 상향안) 부문별 목표 */
      sectors: [
        { id:'power',    name:'전환(발전)',   icon:'⚡', e2018:269.6, t2030:149.9, color:'#f87171',
          note:'발전·열 생산. 석탄 감축과 재생에너지 확대가 핵심.' },
        { id:'industry', name:'산업',         icon:'🏭', e2018:260.5, t2030:222.6, color:'#fb923c',
          note:'철강·석유화학·시멘트 등. 공정배출 비중이 커 감축이 가장 어려움.' },
        { id:'transport',name:'수송',         icon:'🚗', e2018:98.1,  t2030:61.0,  color:'#fbbf24',
          note:'도로수송이 약 95%. 전기·수소차 전환이 주요 수단.' },
        { id:'building', name:'건물',         icon:'🏢', e2018:52.1,  t2030:35.0,  color:'#a3e635',
          note:'냉난방·조명 등. 그린리모델링과 전기화가 주요 수단.' },
        { id:'agri',     name:'농축수산',     icon:'🌾', e2018:24.7,  t2030:18.0,  color:'#3ddc97',
          note:'벼 재배 CH₄, 가축 장내발효, 비료 N₂O.' },
        { id:'waste',    name:'폐기물',       icon:'🗑️', e2018:17.1,  t2030:9.1,   color:'#22d3ee',
          note:'매립 CH₄, 소각. 감량·재활용이 핵심.' },
        { id:'fugitive', name:'탈루 등',      icon:'💨', e2018:5.6,   t2030:3.9,   color:'#38bdf8',
          note:'연료 생산·수송 과정의 누출.' },
        { id:'hydrogen', name:'수소',         icon:'💧', e2018:0,     t2030:7.6,   color:'#7c6cff',
          note:'2030에 새로 생기는 배출원(추출·부생수소 등).' }
      ],
      /* 흡수·제거 수단 (음수) */
      removals: [
        { id:'sink',  name:'산림 등 흡수원', icon:'🌳', e2018:-41.3, t2030:-26.7, color:'#3ddc97',
          note:'산림 노령화로 흡수량이 점차 감소하는 추세.' },
        { id:'ccus',  name:'CCUS',          icon:'🧪', e2018:0,     t2030:-11.2, color:'#22d3ee',
          note:'탄소 포집·활용·저장. 2030 목표에 신규 반영.' },
        { id:'intl',  name:'국외감축',       icon:'🌐', e2018:0,     t2030:-33.5, color:'#7c6cff',
          note:'파리협정 6조 국제감축 실적.' }
      ],
      ndcNote: '2030 국가온실가스감축목표(NDC): 2018년 727.6 → 2030년 436.6 MtCO₂eq (40% 감축).'
    },

    /* ================================================================
       2. 배출계수
    ================================================================ */
    factors: {
      note: '국내에서 널리 쓰이는 대표 배출계수 근사값. 기준연도·산정범위에 따라 ±10% 이상 달라질 수 있음.',
      elec:      { v: 0.459, unit: 'kgCO₂/kWh', name: '전력(간접)',   note: '국가 전력배출계수 약 0.46. 재생에너지 확대 시 감소.' },
      cityGas:   { v: 2.176, unit: 'kgCO₂/m³',  name: '도시가스(LNG)', note: '주택용 도시가스 1m³ 연소 시.' },
      gasoline:  { v: 2.097, unit: 'kgCO₂/L',   name: '휘발유',        note: '탄소중립포인트(자동차) 계수 기준.' },
      diesel:    { v: 2.582, unit: 'kgCO₂/L',   name: '경유',          note: '동일.' },
      lpg:       { v: 1.868, unit: 'kgCO₂/L',   name: 'LPG(부탄)',     note: '동일.' },
      kerosene:  { v: 2.492, unit: 'kgCO₂/L',   name: '등유',          note: '보일러 등유.' },
      heatDist:  { v: 0.060, unit: 'kgCO₂/MJ',  name: '지역난방',      note: '열병합 배분방식에 따라 변동 큼(가정값).' },
      water:     { v: 0.332, unit: 'kgCO₂/m³',  name: '상수도',        note: '취수·정수·공급 전력 기준(가정값).' },
      waste:     { v: 0.556, unit: 'kgCO₂/kg',  name: '종량제 폐기물',  note: '소각·매립 혼합 가정값.' },
      /* 발전원 수명주기 배출계수 (IPCC AR5 Annex III 중앙값, gCO₂eq/kWh) */
      lifecycle: { coal:820, lng:490, oil:650, nuclear:12, solar:48, windOn:11, windOff:12, hydro:24, bio:230, h2:100,
                   note:'IPCC 제5차 평가보고서 부속서 III 수명주기 중앙값.' }
    },

    /* ================================================================
       3. 전력·발전
    ================================================================ */
    power: {
      note: '설비용량·발전량은 전력통계정보시스템(EPSIS) 공표값 근사. LCOE는 문헌 범위 중앙값을 쓴 가정값이며 실제 사업여건에 따라 크게 다름.',
      demandTWh2023: 588,          /* 총 전력소비 근사 (TWh) */
      peakGW2023: 97.8,            /* 여름 최대전력 근사 */
      sources: [
        { id:'nuclear', name:'원자력',   icon:'⚛️', color:'#7c6cff', capGW:24.7, cf:0.83, lcoe:65,  co2:12,  flexible:false,
          note:'이용률 높고 배출 적으나 출력조절이 어려움.' },
        { id:'coal',    name:'석탄',     icon:'🪨', color:'#64748b', capGW:38.1, cf:0.55, lcoe:95,  co2:820, flexible:true,
          note:'배출계수 최대. 2050 탄소중립 경로에서 조기 폐지 대상.' },
        { id:'lng',     name:'LNG',      icon:'🔥', color:'#fb923c', capGW:44.3, cf:0.40, lcoe:160, co2:490, flexible:true,
          note:'유연성 자원. 연료비가 원가를 좌우.' },
        { id:'solar',   name:'태양광',   icon:'☀️', color:'#fbbf24', capGW:27.0, cf:0.155,lcoe:140, co2:48,  flexible:false,
          note:'낮에만 발전. 이용률 약 15%.' },
        { id:'windOn',  name:'육상풍력', icon:'🌬️', color:'#3ddc97', capGW:2.0,  cf:0.22, lcoe:145, co2:11,  flexible:false,
          note:'입지 제약이 큼.' },
        { id:'windOff', name:'해상풍력', icon:'🌊', color:'#22d3ee', capGW:0.15, cf:0.30, lcoe:250, co2:12,  flexible:false,
          note:'이용률 높지만 초기투자비 큼. 서남해·제주 중심 확대 계획.' },
        { id:'hydro',   name:'수력',     icon:'💧', color:'#38bdf8', capGW:6.5,  cf:0.20, lcoe:120, co2:24,  flexible:true,
          note:'양수 포함. 규모 확대 여지 제한적.' },
        { id:'bio',     name:'바이오',   icon:'🌿', color:'#a3e635', capGW:2.2,  cf:0.45, lcoe:170, co2:230, flexible:true,
          note:'연료 조달·지속가능성 논쟁 있음.' },
        { id:'h2',      name:'수소·암모니아', icon:'💠', color:'#c084fc', capGW:0.0, cf:0.35, lcoe:230, co2:100, flexible:true,
          note:'혼소 실증 단계. 2030년 이후 본격화 가정.' }
      ],
      /* 제10차 전력수급기본계획 발전량 비중 목표(%) */
      mixTarget: {
        note:'제10차 전력수급기본계획(2023) 발전량 비중 목표.',
        y2030: { nuclear:32.4, coal:19.7, lng:22.9, renew:21.6, h2:2.1, etc:1.3 },
        y2036: { nuclear:34.6, coal:14.4, lng:9.3,  renew:30.6, h2:7.1, etc:4.0 }
      },
      /* 24시간 표준 부하곡선(최대수요 대비 비율) — 여름/겨울/봄가을 */
      loadShape: {
        note:'전력수요 일일 패턴을 단순화한 형태(최대 1.0 기준).',
        summer: [.72,.69,.67,.66,.67,.70,.74,.79,.86,.92,.96,.98,.97,1.00,.99,.97,.94,.90,.87,.86,.85,.82,.79,.75],
        winter: [.78,.75,.73,.72,.73,.77,.83,.89,.94,.96,.97,.96,.94,.95,.96,.97,1.00,.99,.95,.92,.90,.87,.84,.81],
        mid:    [.68,.65,.63,.62,.63,.66,.71,.77,.84,.89,.92,.93,.91,.92,.92,.91,.89,.87,.86,.87,.86,.82,.77,.72]
      },
      /* 태양광 시간대별 발전 형태(정규화) */
      solarShape: [0,0,0,0,0,.02,.10,.25,.45,.65,.82,.94,1.0,.96,.86,.70,.50,.28,.10,.02,0,0,0,0],
      tariff: { note:'2024년 평균 판매단가 근사(원/kWh)', house:150, industry:130, general:145 }
    },

    /* ================================================================
       4. 태양광 자원 (지역별)
    ================================================================ */
    solar: {
      note: '수평면 전일사량(GHI) 일평균 근사값. 기상청·한국에너지공단 신재생에너지 자원지도에서 인용되는 범위(3.3~3.9 kWh/m²/일).',
      sites: [
        { name:'서울',   lat:37.57, lon:126.98, ghi:3.40, tilt:31 },
        { name:'인천',   lat:37.46, lon:126.71, ghi:3.50, tilt:31 },
        { name:'대전',   lat:36.35, lon:127.38, ghi:3.60, tilt:31 },
        { name:'대구',   lat:35.87, lon:128.60, ghi:3.72, tilt:30 },
        { name:'광주',   lat:35.16, lon:126.85, ghi:3.62, tilt:30 },
        { name:'부산',   lat:35.18, lon:129.08, ghi:3.75, tilt:30 },
        { name:'강릉',   lat:37.75, lon:128.90, ghi:3.62, tilt:31 },
        { name:'진주',   lat:35.19, lon:128.08, ghi:3.82, tilt:30 },
        { name:'제주',   lat:33.51, lon:126.53, ghi:3.55, tilt:28 },
        { name:'목포',   lat:34.79, lon:126.39, ghi:3.70, tilt:30 }
      ],
      pr: 0.80,                 /* 종합설계계수(Performance Ratio) 통상 0.75~0.85 */
      tempCoef: -0.40,          /* 최대출력 온도계수 %/℃ (결정질 실리콘) */
      noct: 45,                 /* 공칭작동전지온도 ℃ */
      degrade: 0.55,            /* 연간 출력 저하율 % */
      capexPerKw: 1350000,      /* 설치단가 원/kW (가정값, 규모에 따라 큰 차이) */
      smpWon: 130,              /* 계통한계가격 근사 원/kWh (가정값) */
      recWon: 70,               /* REC 가중치 반영 수익 근사 원/kWh (가정값) */
      areaPerKw: 9              /* 모듈 설치 소요면적 m²/kW (경사·이격 포함 근사) */
    },

    /* ================================================================
       5. 풍력 자원
    ================================================================ */
    wind: {
      note: '지상 80m 기준 연평균 풍속 근사값(한국에너지기술연구원 풍력자원지도 인용 범위).',
      sites: [
        { name:'대관령(강원)',  v80:7.0, k:2.0, type:'onshore' },
        { name:'태백(강원)',    v80:6.8, k:2.0, type:'onshore' },
        { name:'영덕(경북)',    v80:6.5, k:2.1, type:'onshore' },
        { name:'제주 동부',     v80:7.5, k:2.2, type:'onshore' },
        { name:'내륙 평균',     v80:5.5, k:1.9, type:'onshore' },
        { name:'서남해 해상',   v80:7.6, k:2.2, type:'offshore' },
        { name:'제주 한림 해상',v80:8.0, k:2.3, type:'offshore' },
        { name:'울산 부유식',   v80:8.2, k:2.3, type:'offshore' }
      ],
      /* 예시 터빈 출력곡선 (풍속 m/s → 정격출력 비율) */
      turbines: [
        { name:'3.0 MW (육상)',  rated:3.0,  rotor:112, hub:90,  cutIn:3, rateAt:12, cutOut:25 },
        { name:'4.2 MW (육상)',  rated:4.2,  rotor:136, hub:110, cutIn:3, rateAt:12, cutOut:25 },
        { name:'8.0 MW (해상)',  rated:8.0,  rotor:167, hub:110, cutIn:3.5, rateAt:13, cutOut:25 },
        { name:'15 MW (해상)',   rated:15.0, rotor:236, hub:135, cutIn:3, rateAt:11, cutOut:27 }
      ],
      wakeK:   { onshore:0.075, offshore:0.05 },   /* Jensen 후류 확산계수 */
      shear:   0.14,                                /* 대수·멱법칙 전단지수(육상) */
      airDens: 1.225,                               /* kg/m³ */
      betz:    0.5926,
      capexPerKw: { onshore: 2600000, offshore: 5200000 }  /* 원/kW 가정값 */
    },

    /* ================================================================
       6. 기후 관측 · 시나리오
    ================================================================ */
    climate: {
      note: '기상청 「한국 기후변화 평가보고서」·「기후변화 시나리오 SSP」 및 IPCC AR6에서 인용되는 대표값.',
      obsKorea: {
        tempNormal: 12.5,          /* 1991~2020 전국 연평균기온 ℃ */
        rainNormal: 1306,          /* 연강수량 mm */
        trendPer100y: 1.6,         /* 1912~2020 기온 상승 ℃/100년 */
        seaRiseMmYr: 3.03,         /* 1989~2021 한반도 연안 해수면 상승률 mm/년 */
        seaRiseMmYrRecent: 4.27,   /* 최근 10년 상승률(가속) */
        heatDays: 11               /* 연간 열대야·폭염일수 수준(근사) */
      },
      /* 21세기 후반(2081~2100) 변화 — 1995~2014 대비 */
      ssp: [
        { id:'SSP1-2.6', name:'저탄소(SSP1-2.6)',  color:'#3ddc97', dTkorea:2.6, dTglobal:1.8, seaGlobal:0.44, rainKorea:3.0,
          note:'재생에너지 중심 지속가능 발전. 파리협정 목표에 가장 가까움.' },
        { id:'SSP2-4.5', name:'중간(SSP2-4.5)',    color:'#fbbf24', dTkorea:3.7, dTglobal:2.7, seaGlobal:0.56, rainKorea:8.0,
          note:'현재 정책이 완만히 강화되는 중간 경로.' },
        { id:'SSP3-7.0', name:'고탄소(SSP3-7.0)',  color:'#fb923c', dTkorea:5.5, dTglobal:3.6, seaGlobal:0.68, rainKorea:10.0,
          note:'지역 갈등·각자도생, 기술협력 부진.' },
        { id:'SSP5-8.5', name:'최고탄소(SSP5-8.5)',color:'#f87171', dTkorea:7.0, dTglobal:4.4, seaGlobal:0.77, rainKorea:14.0,
          note:'화석연료 기반 고성장. 최악 시나리오.' }
      ],
      /* IPCC AR6 잔여 탄소예산 (2020년 초 기준, GtCO₂, 50% 확률) */
      budget: { note:'IPCC AR6 WG1 Table SPM.2 (50% 확률 기준).', t15:500, t17:850, t20:1350, from:2020 },
      tcre: { v:0.45, unit:'℃ / 1000 GtCO₂', note:'누적 CO₂ 배출량 대비 기온 상승(TCRE) 근사 중앙값.' },
      globalEmitGt: 41,          /* 전지구 연간 CO₂ 배출(화석+토지이용) 근사 GtCO₂ */
      /* 주요 배출국 (2022~2023 근사, MtCO₂ 화석연료 기준) */
      topEmitters: [
        { name:'중국',      code:'CN', lat:35.9,  lon:104.2, mt:11400, pc:8.0,  cum:12 },
        { name:'미국',      code:'US', lat:39.8,  lon:-98.6, mt:4900,  pc:14.4, cum:24 },
        { name:'인도',      code:'IN', lat:22.4,  lon:79.0,  mt:2800,  pc:2.0,  cum:3 },
        { name:'러시아',    code:'RU', lat:61.5,  lon:105.3, mt:1700,  pc:11.6, cum:7 },
        { name:'일본',      code:'JP', lat:36.2,  lon:138.3, mt:1050,  pc:8.5,  cum:4 },
        { name:'이란',      code:'IR', lat:32.4,  lon:53.7,  mt:730,   pc:8.2,  cum:1 },
        { name:'독일',      code:'DE', lat:51.2,  lon:10.4,  mt:670,   pc:8.0,  cum:5 },
        { name:'대한민국',  code:'KR', lat:36.5,  lon:127.9, mt:620,   pc:11.9, cum:1 },
        { name:'인도네시아',code:'ID', lat:-2.5,  lon:118.0, mt:730,   pc:2.6,  cum:1 },
        { name:'사우디',    code:'SA', lat:23.9,  lon:45.1,  mt:640,   pc:18.0, cum:1 },
        { name:'캐나다',    code:'CA', lat:56.1,  lon:-106.3,mt:580,   pc:14.9, cum:2 },
        { name:'브라질',    code:'BR', lat:-14.2, lon:-51.9, mt:490,   pc:2.3,  cum:1 },
        { name:'멕시코',    code:'MX', lat:23.6,  lon:-102.6,mt:490,   pc:3.8,  cum:1 },
        { name:'남아공',    code:'ZA', lat:-30.6, lon:22.9,  mt:440,   pc:7.3,  cum:1 },
        { name:'호주',      code:'AU', lat:-25.3, lon:133.8, mt:400,   pc:15.1, cum:1 },
        { name:'영국',      code:'GB', lat:55.4,  lon:-3.4,  mt:330,   pc:4.9,  cum:4 },
        { name:'프랑스',    code:'FR', lat:46.2,  lon:2.2,   mt:300,   pc:4.6,  cum:2 },
        { name:'튀르키예',  code:'TR', lat:39.0,  lon:35.2,  mt:420,   pc:5.0,  cum:1 },
        { name:'베트남',    code:'VN', lat:14.1,  lon:108.3, mt:340,   pc:3.5,  cum:0.3 },
        { name:'나이지리아',code:'NG', lat:9.1,   lon:8.7,   mt:130,   pc:0.6,  cum:0.2 }
      ],
      emitterNote: 'mt: 연간 화석연료 CO₂(MtCO₂) 근사, pc: 1인당 tCO₂, cum: 산업화 이후 누적배출 비중(%) 근사.'
    },

    /* ================================================================
       7. 도시 · 인구 · 침수 취약
    ================================================================ */
    cities: {
      note: '행정안전부 주민등록인구·국토교통 통계 근사값. 평균표고는 도심부 대표값 가정.',
      list: [
        { name:'서울', lat:37.5665, lon:126.9780, pop:9380000, areaKm2:605,  elevM:38, coastal:false, greenPct:28, imperv:54 },
        { name:'부산', lat:35.1796, lon:129.0756, pop:3290000, areaKm2:770,  elevM:15, coastal:true,  greenPct:34, imperv:46 },
        { name:'인천', lat:37.4563, lon:126.7052, pop:2990000, areaKm2:1063, elevM:12, coastal:true,  greenPct:31, imperv:44 },
        { name:'대구', lat:35.8714, lon:128.6014, pop:2370000, areaKm2:884,  elevM:49, coastal:false, greenPct:30, imperv:47 },
        { name:'대전', lat:36.3504, lon:127.3845, pop:1440000, areaKm2:540,  elevM:62, coastal:false, greenPct:36, imperv:41 },
        { name:'광주', lat:35.1595, lon:126.8526, pop:1410000, areaKm2:501,  elevM:35, coastal:false, greenPct:33, imperv:43 },
        { name:'울산', lat:35.5384, lon:129.3114, pop:1100000, areaKm2:1062, elevM:18, coastal:true,  greenPct:38, imperv:39 },
        { name:'세종', lat:36.4801, lon:127.2890, pop:390000,  areaKm2:465,  elevM:47, coastal:false, greenPct:44, imperv:30 },
        { name:'수원', lat:37.2636, lon:127.0286, pop:1190000, areaKm2:121,  elevM:38, coastal:false, greenPct:26, imperv:56 },
        { name:'목포', lat:34.8118, lon:126.3922, pop:210000,  areaKm2:52,   elevM:9,  coastal:true,  greenPct:29, imperv:48 },
        { name:'제주', lat:33.4996, lon:126.5312, pop:490000,  areaKm2:978,  elevM:22, coastal:true,  greenPct:52, imperv:24 },
        { name:'강릉', lat:37.7519, lon:128.8761, pop:210000,  areaKm2:1040, elevM:26, coastal:true,  greenPct:60, imperv:20 }
      ],
      /* 냉난방 도일 (근사, ℃·일) */
      degreeDays: {
        note:'기상청 평년값 기반 근사값(±10%). HDD 기준 18℃, CDD 기준 24℃.',
        서울:{hdd:2600, cdd:340}, 부산:{hdd:1900, cdd:400}, 인천:{hdd:2650, cdd:300},
        대구:{hdd:2300, cdd:470}, 대전:{hdd:2500, cdd:380}, 광주:{hdd:2250, cdd:400},
        강릉:{hdd:2500, cdd:290}, 제주:{hdd:1450, cdd:430}
      },
      /* 도시 열섬 관련 표면 특성 */
      surfaces: {
        note:'표면 알베도·증발산 특성 근사값(문헌 범위 중앙값).',
        asphalt:{ name:'아스팔트', albedo:0.10, et:0.02, color:'#3f3f46' },
        concrete:{ name:'콘크리트', albedo:0.30, et:0.03, color:'#a1a1aa' },
        coolRoof:{ name:'차열도장', albedo:0.65, et:0.03, color:'#e2e8f0' },
        grass:{ name:'초지',      albedo:0.23, et:0.45, color:'#65a30d' },
        tree:{ name:'수목',       albedo:0.18, et:0.70, color:'#166534' },
        water:{ name:'수면',      albedo:0.07, et:0.90, color:'#0ea5e9' }
      }
    },

    /* ================================================================
       8. 대기질
    ================================================================ */
    air: {
      note: '대기환경기준(환경부)·WHO 권고기준(2021) 및 Pasquill-Gifford 확산계수.',
      standards: {
        pm25: { koreaYear:15, koreaDay:35, whoYear:5,  whoDay:15, unit:'μg/m³' },
        pm10: { koreaYear:50, koreaDay:100, whoYear:15, whoDay:45, unit:'μg/m³' },
        no2:  { koreaYear:30, unit:'ppb' },
        o3:   { korea8h:60,  unit:'ppb' }
      },
      seoulPm25Year: 19,     /* 최근 연평균 근사 μg/m³ */
      /* 대기안정도 등급 (Pasquill) */
      stability: [
        { id:'A', name:'A — 매우 불안정', desc:'맑은 낮·약한 바람. 연기가 빠르게 흩어짐', color:'#3ddc97' },
        { id:'B', name:'B — 불안정',     desc:'맑은 낮·보통 바람', color:'#a3e635' },
        { id:'C', name:'C — 약간 불안정', desc:'구름 낀 낮 또는 강한 바람', color:'#fbbf24' },
        { id:'D', name:'D — 중립',       desc:'흐림 또는 강풍. 가장 흔한 조건', color:'#fb923c' },
        { id:'E', name:'E — 약간 안정',   desc:'밤·약한 바람. 확산이 느림', color:'#f87171' },
        { id:'F', name:'F — 안정',       desc:'맑은 밤·무풍에 가까움. 고농도 위험', color:'#c084fc' }
      ],
      /* σy = a·x^b, σz = c·x^d  (x: m, 시골 조건 근사계수) */
      pg: {
        A:{ ay:0.22, by:0.894, az:0.20, bz:1.00 },
        B:{ ay:0.16, by:0.894, az:0.12, bz:1.00 },
        C:{ ay:0.11, by:0.894, az:0.08, bz:0.92 },
        D:{ ay:0.08, by:0.894, az:0.06, bz:0.88 },
        E:{ ay:0.06, by:0.894, az:0.03, bz:0.82 },
        F:{ ay:0.04, by:0.894, az:0.016,bz:0.76 }
      }
    },

    /* ================================================================
       9. 물 · 홍수
    ================================================================ */
    water: {
      note: '합리식(Rational Method) 유출계수 및 국내 확률강우량 근사값.',
      runoffC: {
        note:'토지피복별 유출계수 C (문헌 범위 중앙값).',
        roof:0.90, asphalt:0.88, concrete:0.85, pavedPermeable:0.55,
        bareSoil:0.35, lawn:0.20, forest:0.12, park:0.22, water:1.00
      },
      /* 서울 기준 확률강우강도 근사 (mm/hr, 지속 60분) */
      idf: {
        note:'서울 지점 확률강우량 근사값(지속시간 60분). 실제 설계는 지역별 IDF 곡선 사용.',
        y5:62, y10:72, y20:82, y30:88, y50:96, y80:105, y100:110, y200:124, y500:142
      },
      lidNote: 'LID(저영향개발): 투수포장·식생수로·옥상녹화 등으로 첨두유출을 저감하는 기법.',
      seoulSewerCapacity: 75   /* 하수관로 설계 강우강도 근사 mm/hr (10~30년 빈도) */
    },

    /* ================================================================
       10. 산림 · 흡수원
    ================================================================ */
    forest: {
      note: '산림청 「산림탄소흡수량 산정」에서 인용되는 수종별 연간 흡수량 근사값. 임령에 따라 크게 변동.',
      areaHa: 6290000,          /* 국내 산림면적 약 629만 ha */
      sinkMt: 41.3,             /* 2018년 순흡수량 MtCO₂ */
      species: [
        { id:'pine',   name:'소나무',   absorb:7.4,  maxAge:80, peakAge:25, color:'#166534', wood:0.47 },
        { id:'korpine',name:'잣나무',   absorb:6.2,  maxAge:80, peakAge:28, color:'#15803d', wood:0.42 },
        { id:'larch',  name:'낙엽송',   absorb:10.7, maxAge:60, peakAge:20, color:'#4d7c0f', wood:0.46 },
        { id:'oak',    name:'상수리나무',absorb:10.9, maxAge:70, peakAge:22, color:'#65a30d', wood:0.72 },
        { id:'cypress',name:'편백',     absorb:12.0, maxAge:70, peakAge:25, color:'#047857', wood:0.41 },
        { id:'poplar', name:'포플러',   absorb:14.0, maxAge:35, peakAge:12, color:'#84cc16', wood:0.35 }
      ],
      absorbUnit: 'tCO₂/ha/년 (임령 정점 기준)',
      treePerHa: 1200,
      oneTreeKg: 6.6,           /* 30년생 소나무 1주 연간 흡수량 kgCO₂ */
      hwpNote: '수확된 목재제품(HWP)에 저장된 탄소도 일정 기간 흡수원으로 인정됩니다.'
    },

    /* ================================================================
       11. 수송
    ================================================================ */
    transport: {
      note: '국토교통부 자동차등록현황·에너지경제연구원 통계 근사값.',
      fleet: { total:25950000, car:21000000, ev:600000, hev:1800000, truck:3600000, bus:430000 },
      annualKm: { car:13000, truck:24000, bus:55000 },
      efficiency: {
        note:'차종별 대표 연비/전비 (복합, 근사값)',
        gasoline:{ name:'휘발유차', kmL:12.0,  fuel:'gasoline' },
        diesel:{   name:'경유차',   kmL:14.0,  fuel:'diesel' },
        lpgCar:{   name:'LPG차',    kmL:9.0,   fuel:'lpg' },
        hybrid:{   name:'하이브리드',kmL:18.0,  fuel:'gasoline' },
        ev:{       name:'전기차',   kmKwh:5.2, fuel:'elec' },
        fcev:{     name:'수소차',   kmKg:96,   fuel:'h2' }
      },
      evShareTarget: { note:'2030 무공해차 보급목표(누적)', y2030: 4500000 },
      /* 차량 폐차(생존) 곡선: 신규 등록 후 n년 생존율 */
      survival: [1,.99,.98,.97,.95,.93,.90,.86,.81,.75,.68,.60,.51,.42,.33,.25,.18,.12,.08,.05,.03,.02,.01,0]
    },

    /* ================================================================
       12. 건물
    ================================================================ */
    building: {
      note: '「건축물의 에너지절약설계기준」 열관류율 기준 및 문헌 대표값.',
      uTarget: { note:'중부1지역 열관류율 기준 (W/m²·K)', wall:0.170, roof:0.150, floor:0.170, window:0.900, door:1.400 },
      uOld:    { note:'1980~90년대 노후 건축물 근사값', wall:1.30, roof:1.00, floor:0.90, window:3.40, door:3.00 },
      infiltration: { old:1.5, normal:0.8, passive:0.3, unit:'ACH(회/시간)' },
      hrvEff: 0.75,                 /* 열회수환기 효율 */
      cop: { heatPump:3.5, boiler:0.88, ac:3.2 },
      intGain: 4.5,                 /* 내부발열 W/m² */
      types: [
        { id:'apt',    name:'아파트',   eui:130, note:'단위면적 1차에너지 소요량 근사 kWh/m²·년' },
        { id:'house',  name:'단독주택', eui:170 },
        { id:'office', name:'업무시설', eui:210 },
        { id:'school', name:'학교',     eui:110 },
        { id:'retail', name:'판매시설', eui:290 },
        { id:'hosp',   name:'병원',     eui:340 }
      ],
      retrofitCost: {
        note:'그린리모델링 공사비 근사 단가(원/m², 가정값)',
        wallInsul:120000, windowUpgrade:450000, roofInsul:90000, hrv:160000, heatPump:210000, solar:1350000
      }
    },

    /* ================================================================
       13. 경제 · 정책
    ================================================================ */
    econ: {
      note: '가정값. 실제 가격은 시장에서 매일 변동합니다.',
      etsWonPerT: 9000,          /* K-ETS 배출권(KAU) 가격 근사 원/tCO₂ */
      etsRange: [7000, 40000],
      euEtsEurPerT: 70,
      socialCostUsd: 190,        /* 탄소의 사회적 비용 문헌값(USD/tCO₂, 광범위) */
      fxWonUsd: 1380,
      discountRate: 0.045,
      fuelPrice: { note:'소비자가격 근사(원)', gasoline:1700, diesel:1560, lpg:1050, cityGasM3:1100, elecKwh:150 },
      /* 부문별 한계감축비용(MACC) 예시 — 가정값 */
      macc: [
        { name:'조명 LED 교체',      pot:4.5,  cost:-90000, note:'전기요금 절감이 투자비를 초과(음의 비용)' },
        { name:'건물 단열 개선',      pot:8.0,  cost:-25000 },
        { name:'고효율 전동기',       pot:5.5,  cost:-15000 },
        { name:'폐열 회수',          pot:6.0,  cost:5000 },
        { name:'태양광 확대',         pot:22.0, cost:18000 },
        { name:'풍력 확대',          pot:14.0, cost:24000 },
        { name:'석탄→LNG 전환',      pot:26.0, cost:32000 },
        { name:'전기차 전환',         pot:18.0, cost:45000 },
        { name:'산업 연료 전기화',    pot:12.0, cost:68000 },
        { name:'수소환원제철',        pot:20.0, cost:110000 },
        { name:'CCUS',              pot:11.0, cost:135000 },
        { name:'그린수소 연료전환',   pot:9.0,  cost:180000 },
        { name:'DAC(직접공기포집)',   pot:3.0,  cost:420000 }
      ],
      maccNote: 'pot: 감축 잠재량(MtCO₂/년), cost: 한계감축비용(원/tCO₂). 모두 학습용 가정값입니다.'
    },

    /* ================================================================
       14. 생활 탄소발자국 기준값
    ================================================================ */
    life: {
      note: '가정 부문 평균 사용량 근사값(에너지경제연구원 가구에너지 조사 등).',
      avgHouse: { persons:2.3, elecKwh:300, gasM3:60, waterM3:15, wasteKg:30, carKm:1100 },
      dietKgPerDay: {
        note:'식단별 1인 1일 온실가스 배출 근사값(kgCO₂eq) — 문헌 범위 중앙값',
        meatHeavy:7.2, average:5.6, lowMeat:4.7, pescatarian:3.9, vegetarian:3.8, vegan:2.9
      },
      flightKgPerKm: 0.15,
      nationalPerCapita: 11.9,   /* 1인당 배출 tCO₂/년 근사 */
      worldPerCapita: 4.7,
      target2030PerCapita: 8.4,
      paris15PerCapita: 2.1      /* 1.5℃ 정합 1인당 배출 수준(문헌값) */
    },

    /* ================================================================
       15. 출처
    ================================================================ */
    sources: [
      '온실가스종합정보센터(GIR) — 국가 온실가스 인벤토리 보고서',
      '2050 탄소중립녹색성장위원회 — 국가 탄소중립·녹색성장 기본계획',
      '산업통상자원부 — 제10차 전력수급기본계획',
      '전력통계정보시스템(EPSIS) — 발전설비·발전량 통계',
      '기상청 — 한국 기후변화 평가보고서, SSP 기후변화 시나리오',
      'IPCC AR6 WG1 (2021) — 잔여 탄소예산, 해수면 상승 전망',
      'IPCC AR5 Annex III — 발전원 수명주기 온실가스 배출계수',
      '국립해양조사원 — 연안 해수면 상승률 관측',
      '한국에너지공단 / 한국에너지기술연구원 — 신재생에너지 자원지도',
      '산림청 — 산림탄소흡수량 산정 지침',
      '환경부 — 대기환경기준, 탄소중립포인트 배출계수',
      'WHO Global Air Quality Guidelines (2021)',
      'Global Carbon Project — 국가별 CO₂ 배출 통계'
    ],

    /* ================================================================
       공용 도우미 함수
    ================================================================ */
    /* SSP 시나리오 객체 찾기 */
    getSsp: function (id) { return D.climate.ssp.find(function (s) { return s.id === id; }) || D.climate.ssp[1]; },
    /* 도시 찾기 */
    getCity: function (name) { return D.cities.list.find(function (c) { return c.name === name; }) || D.cities.list[0]; },
    /* 발전원 찾기 */
    getPower: function (id) { return D.power.sources.find(function (s) { return s.id === id; }); },

    /* 누적 CO₂ → 기온 상승 (TCRE 선형 근사) */
    tempFromCumulative: function (gtCO2) { return gtCO2 * D.climate.tcre.v / 1000; },

    /* 두 지점 사이 거리 (km, 하버사인) */
    haversine: function (lat1, lon1, lat2, lon2) {
      const R = 6371, r = Math.PI / 180;
      const dLat = (lat2 - lat1) * r, dLon = (lon2 - lon1) * r;
      const a = Math.sin(dLat/2)**2 + Math.cos(lat1*r)*Math.cos(lat2*r)*Math.sin(dLon/2)**2;
      return 2 * R * Math.asin(Math.sqrt(a));
    },

    /* 위도·경도 → 3D 구면 좌표 (반지름 R) */
    latLonToVec: function (lat, lon, R) {
      const phi = (90 - lat) * Math.PI / 180, th = (lon + 180) * Math.PI / 180;
      return { x: -R * Math.sin(phi) * Math.cos(th), y: R * Math.cos(phi), z: R * Math.sin(phi) * Math.sin(th) };
    }
  };

  CS.data = D;
})(window.ClimateSim);
