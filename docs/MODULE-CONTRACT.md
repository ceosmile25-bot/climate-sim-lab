# 시뮬레이터 모듈 작성 규약 (MODULE CONTRACT)

`js/sims/<id>.js` 파일 **하나 = 시뮬레이터 하나**. 이 규약만 지키면 셸이 알아서 목록·라우팅·정리를 해줍니다.

---

## 1. 파일 골격 (이 형태를 반드시 지킬 것)

```js
/* =====================================================================
   <제목> — <한 줄 설명>
   사용 라이브러리: three.js r160, Chart.js 4
   핵심 계산식: (예) P = A·G·η·PR·[1+γ(T−25)]
===================================================================== */
(function (CS) {
  'use strict';

  CS.register({
    id: 'solar-pv',                    // 파일명과 동일, 케밥케이스
    title: '태양광 발전량 시뮬레이터',    // 한글
    icon: '☀️',                        // 이모지 1개
    category: 'energy',                // 'path' | 'energy' | 'adapt' | 'sink' 중 하나
    tags: ['태양광','발전량','일사량','PV','재생에너지'],   // 검색어(한글+영문)
    libs: ['Three.js r160', 'Chart.js 4'],  // 화면에 표시되는 라이브러리 배지. 첫 항목이 대표
    needs: ['three', 'chart'],         // 지연 로더 key (아래 표 참조)
    summary: '경사각·방위각·설치용량을 바꾸며 연간 발전량과 수익을 계산합니다.',

    async mount(ctx) {
      // ... 여기에 전부 작성 ...
    }
  });
})(window.ClimateSim);
```

**금지 사항**

- `import` / `export` / `type="module"` — 절대 사용 금지 (file:// 에서 깨짐)
- `fetch()` / `XMLHttpRequest` 로 로컬 파일 읽기 — file:// 에서 CORS 차단됨. 데이터는 코드에 내장하거나 `ctx.data` 사용
- 전역 변수 오염 — 모든 코드는 IIFE 안에. `window.xxx = ...` 금지
- 다른 파일 수정 — 자기 파일 하나만 작성
- `<script>` 태그를 직접 삽입 — 라이브러리는 반드시 `needs` 또는 `ctx.load()` 사용
- 외부 이미지/폰트/API 호출 — 인터넷 없이도 계산은 되어야 함 (라이브러리 CDN만 예외)
- `console.log` 남기기 (디버깅 후 제거)

---

## 2. `ctx` 로 받는 것 (핵심 API)

### 2-1. DOM 컨테이너 (이미 비워져 있음, 여기에 붙이기만)

| 속성 | 위치 | 용도 |
|---|---|---|
| `ctx.stage` | 화면 중앙 큰 영역 | **3D 캔버스**. 높이는 CSS가 관리(`min-height:340px`) |
| `ctx.kpis` | 3D 아래 | KPI 카드 행 (`ctx.ui.kpi` 로 생성) |
| `ctx.aux` | KPI 아래 | 보조 차트 영역 (`ctx.auxBox()` 로 생성) |
| `ctx.controls` | 우측 「🎛️ 조작」 탭 | 슬라이더 등 조작 위젯 |
| `ctx.info` | 우측 「🧮 계산식」 탭 | **계산식·가정·출처 (필수 작성)** |

### 2-2. 시각화 팩토리 (모두 `await`, 자동 해제됨)

```js
const S = await ctx.scene3d({ camera:[18,14,22], shadow:true, fog:{near:40,far:200} });
//  → { scene, camera, renderer, controls, lights, onFrame(fn), onResize(fn), pause(), snapshot() }
//  controls: 자체 제작 궤도 컨트롤. .set(radius,theta,phi) / .setTarget(v3) / .reset() / .setAutoRotate(rad/s)
//  onFrame(fn): 매 프레임 fn(dt, elapsed) 호출

const chart = await ctx.chart(hostDiv, { type:'line', data:{...}, options:{...} });   // Chart.js 인스턴스
const ec    = await ctx.echartsInit(hostDiv, { gl:true });                            // ECharts(+GL) 인스턴스
await ctx.plot(hostDiv, traces, layout);                                              // Plotly.newPlot
```

`ctx.auxBox({title, note, height})` → 차트를 담을 `<div>` 를 만들어 돌려줍니다.
`ctx.auxRow()` → 2열 그리드 컨테이너 (그 안에 `auxBox({host: row})`).

### 2-3. 부가

```js
ctx.setStatus('풍속 7.2 m/s · 이용률 31%');   // 3D 좌하단 상태줄
ctx.notify('설정을 초기화했습니다');
ctx.onDispose(() => { clearInterval(t); });    // 정리 콜백 (타이머·이벤트 반드시 등록!)
ctx.registerExport(() => [['연도','배출량'], [2030, 436.6]]);  // ⬇️CSV 버튼 (권장)
ctx.registerSnapshot(fn);  ctx.registerReset(fn);              // 보통 scene3d가 자동 등록
await ctx.load('gsap');                        // needs 외 추가 라이브러리 지연 로드
ctx.data   // = ClimateSim.data (js/data.js)
ctx.util   // fmt, fmtKR, won, pct, clamp, lerp, scale, mix, palette, rng, range, sum, mean, download, csv, raf, debounce
ctx.ui     // group, slider, select, segment, toggle, number, button, buttonRow, note, legend, kpi, table, formula, sources
```

### 2-4. UI 위젯 사용 예

```js
const g = ctx.ui.group(ctx.controls, '☀️ 설치 조건');
const sTilt = ctx.ui.slider(g, {
  label:'경사각', min:0, max:60, step:1, value:30, unit:'°',
  help:'우리나라 최적 경사각은 보통 30° 안팎입니다.',
  onChange: recalc
});
ctx.ui.segment(g, { label:'설치 방식', value:'fixed',
  options:[{v:'fixed',t:'고정형'},{v:'track',t:'추적형'}], onChange:recalc });
ctx.ui.toggle(g, { label:'그림자 표시', value:true, onChange:v => {...} });
ctx.ui.buttonRow(g, [
  { label:'기본값', onClick:reset },
  { label:'최적화', variant:'accent', onClick:optimize }
]);

const kGen = ctx.ui.kpi(ctx.kpis, { label:'연간 발전량', unit:'MWh', tone:'accent' });
kGen.set(1234, { sub:'이용률 15.4%', tone:'ok', bar:0.62 });   // tone: ok|mid|bad|accent
```

`slider/select/segment/toggle/number` 는 모두 `{ get(), set(v, silent) }` 를 돌려줍니다.
`set(v, true)` 는 onChange 를 호출하지 않습니다(초기화 시 무한루프 방지).

---

## 3. 「🧮 계산식」 탭 — 필수 작성

`ctx.info` 에 **반드시** 다음 3가지를 넣습니다. 이 프로젝트의 핵심 가치입니다.

```js
ctx.ui.formula(ctx.info, {
  title: '① 경사면 일사량',
  desc: '수평면 일사량을 경사면으로 변환합니다(단순 기하 보정).',
  eq: [ 'G_tilt = G_h × [ cos(β − φ_eff) / cos(φ_eff) ]' ],
  list: [ 'β : 모듈 경사각(°)', 'φ_eff : 위도 보정값' ]
});
ctx.ui.formula(ctx.info, { title:'② 발전량', eq:['E = P_dc × H × PR × (1 + γ(T_cell − 25))'] , list:[...] });
ctx.ui.note(ctx.info, '⚠️ 방위·음영·계통제약을 단순화한 교육용 계산입니다.', 'warn');
ctx.ui.sources(ctx.info, [
  '<b>일사량</b>: 한국에너지공단 신재생에너지 자원지도 근사값',
  '<b>PR 0.80</b>: 통상 설계 범위 0.75~0.85의 중앙값',
  '<b>온도계수 −0.4%/℃</b>: 결정질 실리콘 모듈 일반값'
]);
```

---

## 4. 지연 로더 key 표

| key | 라이브러리 | 전역변수 | 비고 |
|---|---|---|---|
| `three` | Three.js r160 | `THREE` | **UMD 빌드. OrbitControls 없음** → `ctx.scene3d` 가 제공하는 컨트롤 사용 |
| `chart` | Chart.js 4 | `Chart` | 2D 차트 |
| `echarts` | ECharts 5 | `echarts` | |
| `echartsgl` | ECharts-GL | — | `needs:['echarts','echartsgl']` 로 함께 |
| `plotly` | Plotly.js | `Plotly` | 3D surface/mesh 강력 |
| `deck` | deck.gl 8 | `deck` | `new deck.Deck({...})` |
| `babylon` | Babylon.js 9 | `BABYLON` | 8MB — 로딩 느림 주의. core.js 에서 9.18.2 로 버전 고정됨 |
| `p5` | p5.js | `p5` | **인스턴스 모드 필수** (`new p5(sketch, container)`) |
| `zdog` | Zdog | `Zdog` | 의사(pseudo) 3D |
| `globe` | Globe.gl | `Globe` | three 내장. 국가 폴리곤은 fetch 필요하므로 **점/막대만 사용** |
| `d3` | D3.js 7 | `d3` | SVG 시각화 |
| `pixi` | PixiJS 7 | `PIXI` | 2D WebGL |
| `simplex` | simplex-noise 2.4 | `SimplexNoise` | `new SimplexNoise('seed')` → `.noise2D(x,y)` |
| `matter` | Matter.js | `Matter` | 2D 물리 |
| `gsap` | GSAP | `gsap` | 애니메이션 |
| `lilgui` | lil-gui | `lil` | 보통 필요 없음(자체 UI 사용) |

---

## 5. Three.js r160 주의사항 (UMD 빌드)

- `THREE.Geometry` **없음** → `BufferGeometry` 계열만 사용
- `OrbitControls`, `GLTFLoader` 등 addon **없음** → 외부 모델 로드 불가. 도형 조합으로 만들 것
- 색공간: `renderer.outputColorSpace` 는 이미 설정됨. 텍스처엔 `tex.colorSpace = THREE.SRGBColorSpace`
- `MeshStandardMaterial` 사용 시 조명 필요 (`ctx.scene3d` 가 기본 조명 3개 추가)
- 많은 객체는 `InstancedMesh` 사용 (`setMatrixAt` + `instanceMatrix.needsUpdate = true`, 색상은 `setColorAt` + `instanceColor.needsUpdate`)
- 정점 색상 쓸 땐 `material.vertexColors = true`
- **재계산 시 매번 지오메트리를 새로 만들지 말고** 기존 mesh 의 `scale`/`position`/`색상`만 갱신 (성능·메모리)
- 부득이 재생성하면 이전 것을 `geometry.dispose()`

---

## 6. p5.js 사용 시 (인스턴스 모드 필수)

```js
await ctx.load('p5');
const sketch = (p) => {
  p.setup = () => { p.createCanvas(ctx.stage.clientWidth, ctx.stage.clientHeight, p.WEBGL); };
  p.draw  = () => { p.background(7,10,20); /* ... */ };
  p.windowResized = () => p.resizeCanvas(ctx.stage.clientWidth, ctx.stage.clientHeight);
};
const inst = new p5(sketch, ctx.stage);
ctx.onDispose(() => inst.remove());
```

---

## 7. 품질 기준 (리뷰에서 확인함)

1. **슬라이더를 움직이면 3D와 KPI가 즉시 함께 변한다** — 3D가 장식이 아니어야 함
2. **계산식이 실제 공학식** — 눈속임 상수 곱셈 금지. 근거를 계산식 탭에 명시
3. **초보자 배려** — 모든 라벨/도움말 한글, 단위 병기, `help` 로 "이 값이 뭔지" 설명
4. **KPI 4~6개**, 보조 차트 1~3개
5. **정리 완결** — 타이머/이벤트/인스턴스는 `ctx.onDispose` 로 반드시 해제
6. **성능** — 초기 렌더 1초 내, 슬라이더 조작 시 60fps 목표. 무거운 계산은 `ctx.util.raf()` 로 묶기
7. **주석은 한글**, 계산식 유도 과정을 코드 주석에 간단히 남길 것
8. `ctx.registerExport` 로 CSV 내보내기 제공
9. 파일 길이 목표 **250~500줄**

---

## 8. 카테고리 값

| value | 의미 |
|---|---|
| `path` | 탄소중립 경로 (배출 시나리오·정책) |
| `energy` | 에너지 전환 (발전·재생에너지) |
| `adapt` | 기후적응·재난 (침수·열섬·대기·홍수) |
| `sink` | 흡수원·생활 (산림·지구·개인) |
