/* =====================================================================
   core.js — 기후·에너지 시뮬레이션 랩 코어
   ---------------------------------------------------------------------
   이 파일이 하는 일 (초보자용 요약)
     1) 라이브러리 지연 로더 : 무거운 3D 라이브러리를 "필요할 때만" CDN에서 가져옴
     2) 모듈 레지스트리      : js/sims/*.js 가 자기 자신을 등록하는 창구
     3) 3D 공통 래퍼         : three.js 장면/카메라/궤도컨트롤/렌더루프/정리 자동화
     4) UI 위젯 공장         : 슬라이더·셀렉트·토글·KPI·계산식 박스를 함수 한 번으로
     5) 라우터/셸            : 해시(#/sim/id)로 화면 전환, 목록·검색·테마·인쇄
   ---------------------------------------------------------------------
   설계 원칙
     · ES 모듈(import)을 쓰지 않는다  → 파일을 더블클릭(file://)해도 그냥 열린다
     · 모든 외부 라이브러리는 UMD(전역변수) 빌드만 사용한다
     · 시뮬레이터는 mount()에서만 무거운 일을 하고, dispose()에서 반드시 정리한다
===================================================================== */
(function (global) {
  'use strict';

  /* ===================================================================
     0. 외부 라이브러리 목록 (지연 로딩 대상)
     key    : 모듈이 needs:[...] 에 적는 이름
     js/css : CDN 주소 (모두 UMD/전역 빌드로 검증됨)
     global : 로딩 성공 판별용 전역 변수명
     deps   : 먼저 로드돼야 하는 다른 key
  =================================================================== */
  const LIBS = {
    three:    { label:'Three.js r160',  global:'THREE',      js:['https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.min.js'] },
    lilgui:   { label:'lil-gui',        global:'lil',        js:['https://cdn.jsdelivr.net/npm/lil-gui@0.19.2/dist/lil-gui.umd.min.js'] },
    chart:    { label:'Chart.js 4',     global:'Chart',      js:['https://cdn.jsdelivr.net/npm/chart.js@4.4.1/dist/chart.umd.min.js'] },
    echarts:  { label:'Apache ECharts', global:'echarts',    js:['https://cdn.jsdelivr.net/npm/echarts@5.4.3/dist/echarts.min.js'] },
    echartsgl:{ label:'ECharts-GL(3D)', global:null,         js:['https://cdn.jsdelivr.net/npm/echarts-gl@2.0.9/dist/echarts-gl.min.js'], deps:['echarts'] },
    plotly:   { label:'Plotly.js 3D',   global:'Plotly',     js:['https://cdn.jsdelivr.net/npm/plotly.js-dist-min@2.29.1/plotly.min.js'] },
    deck:     { label:'deck.gl 8',      global:'deck',       js:['https://cdn.jsdelivr.net/npm/deck.gl@8.9.35/dist.min.js'] },
    /* ⚠️ cdn.babylonjs.com/babylon.js 는 "항상 최신"을 주므로 버전이 예고 없이 바뀝니다.
       동작을 검증한 9.18.2 로 고정했습니다. 올릴 때는 building-energy 모듈을 다시 확인하세요. */
    babylon:  { label:'Babylon.js 9',   global:'BABYLON',    js:['https://cdn.jsdelivr.net/npm/babylonjs@9.18.2/babylon.js'] },
    p5:       { label:'p5.js WEBGL',    global:'p5',         js:['https://cdn.jsdelivr.net/npm/p5@1.9.0/lib/p5.min.js'] },
    zdog:     { label:'Zdog',           global:'Zdog',       js:['https://cdn.jsdelivr.net/npm/zdog@1.1.3/dist/zdog.dist.min.js'] },
    globe:    { label:'Globe.gl',       global:'Globe',      js:['https://cdn.jsdelivr.net/npm/globe.gl@2.32.0/dist/globe.gl.min.js'] },
    d3:       { label:'D3.js 7',        global:'d3',         js:['https://cdn.jsdelivr.net/npm/d3@7.8.5/dist/d3.min.js'] },
    pixi:     { label:'PixiJS 7',       global:'PIXI',       js:['https://cdn.jsdelivr.net/npm/pixi.js@7.4.0/dist/pixi.min.js'] },
    simplex:  { label:'simplex-noise',  global:'SimplexNoise',js:['https://cdn.jsdelivr.net/npm/simplex-noise@2.4.0/simplex-noise.js'] },
    matter:   { label:'Matter.js',      global:'Matter',     js:['https://cdn.jsdelivr.net/npm/matter-js@0.19.0/build/matter.min.js'] },
    gsap:     { label:'GSAP',           global:'gsap',       js:['https://cdn.jsdelivr.net/npm/gsap@3.12.5/dist/gsap.min.js'] }
  };

  const _pending = {};                 // key -> Promise (중복 로딩 방지)
  const _loadedKeys = new Set();

  function injectJS(src) {
    return new Promise(function (res, rej) {
      const s = document.createElement('script');
      s.src = src; s.async = false;
      s.onload = function(){ res(); };
      s.onerror = function(){ rej(new Error('스크립트 로드 실패: ' + src)); };
      document.head.appendChild(s);
    });
  }
  function injectCSS(href) {
    return new Promise(function (res) {
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.href = href;
      l.onload = l.onerror = function(){ res(); };
      document.head.appendChild(l);
    });
  }

  function loadOne(key) {
    if (_pending[key]) return _pending[key];
    const spec = LIBS[key];
    if (!spec) return Promise.reject(new Error('알 수 없는 라이브러리 key: ' + key));
    if (spec.global && global[spec.global]) { _loadedKeys.add(key); return Promise.resolve(); }

    _pending[key] = (async function () {
      if (spec.deps) for (const d of spec.deps) await loadOne(d);
      if (spec.css)  for (const c of spec.css) await injectCSS(c);
      for (const j of spec.js) await injectJS(j);
      if (spec.global && !global[spec.global]) throw new Error(spec.label + ' 전역 객체를 찾을 수 없습니다');
      _loadedKeys.add(key);
    })();
    return _pending[key];
  }

  /* 여러 라이브러리를 병렬로 로드. 진행상황을 onProgress(label)로 알려줌 */
  function load() {
    const keys = Array.prototype.slice.call(arguments).flat().filter(Boolean);
    return Promise.all(keys.map(loadOne));
  }

  /* ===================================================================
     1. 유틸리티
  =================================================================== */
  const util = {
    clamp: function (v, a, b) { return Math.min(b, Math.max(a, v)); },
    lerp:  function (a, b, t) { return a + (b - a) * t; },
    invLerp: function (a, b, v) { return b === a ? 0 : (v - a) / (b - a); },
    round: function (v, d) { const p = Math.pow(10, d || 0); return Math.round(v * p) / p; },
    range: function (n, from) { from = from || 0; return Array.from({ length: n }, function (_, i) { return i + from; }); },
    sum:   function (a) { return a.reduce(function (s, v) { return s + (+v || 0); }, 0); },
    mean:  function (a) { return a.length ? util.sum(a) / a.length : 0; },
    ease:  function (t) { return t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; },

    /* 숫자 → 사람이 읽는 문자열. 천단위 콤마 + 소수 자리 자동 */
    fmt: function (v, d) {
      if (v === null || v === undefined || isNaN(v)) return '—';
      if (d === undefined) d = Math.abs(v) >= 100 ? 0 : (Math.abs(v) >= 10 ? 1 : 2);
      return Number(v).toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
    },
    /* 큰 수를 조/억/만 단위 한국어로 */
    fmtKR: function (v) {
      const a = Math.abs(v), s = v < 0 ? '-' : '';
      if (a >= 1e12) return s + util.fmt(a / 1e12, 2) + '조';
      if (a >= 1e8)  return s + util.fmt(a / 1e8, 2) + '억';
      if (a >= 1e4)  return s + util.fmt(a / 1e4, 1) + '만';
      return s + util.fmt(a, 0);
    },
    won: function (v) { return util.fmtKR(v) + '원'; },
    pct: function (v, d) { return util.fmt(v, d === undefined ? 1 : d) + '%'; },

    /* 색 보간: '#rrggbb' 두 개 사이 */
    mix: function (c1, c2, t) {
      const p = function (c) { c = c.replace('#',''); return [parseInt(c.slice(0,2),16), parseInt(c.slice(2,4),16), parseInt(c.slice(4,6),16)]; };
      const a = p(c1), b = p(c2);
      const h = function (n) { return ('0' + Math.round(n).toString(16)).slice(-2); };
      return '#' + h(util.lerp(a[0],b[0],t)) + h(util.lerp(a[1],b[1],t)) + h(util.lerp(a[2],b[2],t));
    },
    /* 여러 색 stop 을 가진 색상 스케일. scale(['#000','#f00','#ff0'])(0.5) */
    scale: function (colors) {
      return function (t) {
        t = util.clamp(t, 0, 1);
        const n = colors.length - 1, i = Math.min(Math.floor(t * n), n - 1);
        return util.mix(colors[i], colors[i + 1], t * n - i);
      };
    },
    palette: ['#3ddc97','#22d3ee','#7c6cff','#f472b6','#fbbf24','#f87171','#a3e635','#38bdf8','#c084fc','#fb923c'],

    /* 정규분포 난수 (박스-뮬러) — 시드 고정용 rng 주입 가능 */
    gauss: function (rng) { rng = rng || Math.random;
      let u = 0, v = 0; while (!u) u = rng(); while (!v) v = rng();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    },
    /* 시드 고정 난수 (mulberry32) — 시뮬레이션 재현성 확보용 */
    rng: function (seed) {
      let a = seed >>> 0;
      return function () {
        a += 0x6D2B79F5; let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    },

    download: function (filename, text, mime) {
      const blob = new Blob(['﻿' + text], { type: (mime || 'text/plain') + ';charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function(){ URL.revokeObjectURL(a.href); }, 1500);
    },
    csv: function (rows) {
      return rows.map(function (r) {
        return r.map(function (c) {
          c = (c === null || c === undefined) ? '' : String(c);
          return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c;
        }).join(',');
      }).join('\r\n');
    },
    dataURLDownload: function (url, filename) {
      const a = document.createElement('a'); a.href = url; a.download = filename;
      document.body.appendChild(a); a.click(); a.remove();
    },
    debounce: function (fn, ms) {
      let t; return function () { const args = arguments, self = this;
        clearTimeout(t); t = setTimeout(function(){ fn.apply(self, args); }, ms || 120); };
    },
    /* 애니메이션 프레임 단위로 묶어 실행 (슬라이더 연속 입력 최적화)
       ⚠️ 브라우저는 숨겨진 탭에서 requestAnimationFrame 을 멈춘다.
          그대로 두면 백그라운드 탭에서 열었을 때 최초 계산이 실행되지 않아
          KPI 가 '—' 인 채로 남는다. 숨겨진 상태에서는 setTimeout 으로 대체한다. */
    raf: function (fn) {
      let q = false;
      return function () {
        const args = arguments, self = this;
        if (q) return; q = true;
        const run = function () { q = false; fn.apply(self, args); };
        if (typeof document !== 'undefined' && document.hidden) setTimeout(run, 0);
        else requestAnimationFrame(run);
      };
    }
  };

  /* ===================================================================
     2. UI 위젯 공장
     모든 위젯은 { el, get(), set(v) } 형태를 돌려준다.
  =================================================================== */
  function h(tag, cls, html) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }

  const ui = {
    el: h,

    /* 소제목이 있는 묶음. host 에 자동 추가되고, 자기 자신(body)을 반환 */
    group: function (host, title) {
      const g = h('div', 'ui-group');
      if (title) g.appendChild(h('div', 'ui-group-t', title));
      const body = h('div', 'ui-group-b');
      g.appendChild(body);
      if (host) host.appendChild(g);
      return body;
    },

    /* 슬라이더
       {label, min, max, step, value, unit, help, fmt(v), onChange(v)} */
    slider: function (host, o) {
      const row = h('div', 'ui-row');
      const head = h('div', 'ui-head');
      const lab = h('span', 'ui-label', o.label);
      const val = h('span', 'ui-val');
      head.appendChild(lab); head.appendChild(val);
      const inp = h('input'); inp.type = 'range';
      inp.min = o.min; inp.max = o.max; inp.step = (o.step === undefined ? 1 : o.step);
      inp.value = o.value;
      row.appendChild(head); row.appendChild(inp);
      if (o.help) row.appendChild(h('div', 'ui-help', o.help));
      const show = function () {
        const v = +inp.value;
        val.textContent = (o.fmt ? o.fmt(v) : util.fmt(v)) + (o.unit ? ' ' + o.unit : '');
      };
      const fire = util.raf(function () { o.onChange && o.onChange(+inp.value); });
      inp.addEventListener('input', function () { show(); fire(); });
      show();
      if (host) host.appendChild(row);
      return { el: row, input: inp, get: function(){ return +inp.value; },
               set: function (v, silent) { inp.value = v; show(); if(!silent) o.onChange && o.onChange(+inp.value); } };
    },

    /* 드롭다운 {label, options:[{v,t}] | [v], value, help, onChange(v)} */
    select: function (host, o) {
      const row = h('div', 'ui-row');
      if (o.label) row.appendChild(h('div', 'ui-head', '<span class="ui-label">' + o.label + '</span>'));
      const sel = h('select', 'ui-select');
      (o.options || []).forEach(function (op) {
        const v = (op && op.v !== undefined) ? op.v : op;
        const t = (op && op.t !== undefined) ? op.t : op;
        const e = h('option'); e.value = v; e.textContent = t; sel.appendChild(e);
      });
      if (o.value !== undefined) sel.value = o.value;
      sel.addEventListener('change', function () { o.onChange && o.onChange(sel.value); });
      row.appendChild(sel);
      if (o.help) row.appendChild(h('div', 'ui-help', o.help));
      if (host) host.appendChild(row);
      return { el: row, input: sel, get: function(){ return sel.value; },
               set: function (v, silent) { sel.value = v; if(!silent) o.onChange && o.onChange(v); } };
    },

    /* 분절 버튼(라디오 대체) {label, options:[{v,t}], value, onChange} */
    segment: function (host, o) {
      const row = h('div', 'ui-row');
      if (o.label) row.appendChild(h('div', 'ui-head', '<span class="ui-label">' + o.label + '</span>'));
      const box = h('div', 'ui-seg');
      let cur = o.value;
      const btns = (o.options || []).map(function (op) {
        const v = op.v !== undefined ? op.v : op, t = op.t !== undefined ? op.t : op;
        const b = h('button', v === cur ? 'on' : '', t);
        b.addEventListener('click', function () {
          cur = v; btns.forEach(function (x) { x.b.classList.toggle('on', x.v === cur); });
          o.onChange && o.onChange(cur);
        });
        box.appendChild(b); return { b: b, v: v };
      });
      row.appendChild(box);
      if (o.help) row.appendChild(h('div', 'ui-help', o.help));
      if (host) host.appendChild(row);
      return { el: row, get: function(){ return cur; },
               set: function (v, silent) { cur = v; btns.forEach(function(x){ x.b.classList.toggle('on', x.v === cur); }); if(!silent) o.onChange && o.onChange(v); } };
    },

    /* 켜기/끄기 {label, value, help, onChange(bool)} */
    toggle: function (host, o) {
      const row = h('div', 'ui-row');
      const t = h('div', 'ui-toggle' + (o.value ? ' on' : ''));
      t.appendChild(h('span', 'ui-label', o.label));
      t.appendChild(h('span', 'ui-switch'));
      let v = !!o.value;
      t.addEventListener('click', function () {
        v = !v; t.classList.toggle('on', v); o.onChange && o.onChange(v);
      });
      row.appendChild(t);
      if (o.help) row.appendChild(h('div', 'ui-help', o.help));
      if (host) host.appendChild(row);
      return { el: row, get: function(){ return v; },
               set: function (nv, silent) { v = !!nv; t.classList.toggle('on', v); if(!silent) o.onChange && o.onChange(v); } };
    },

    /* 숫자 입력 {label, value, min, max, step, unit, onChange} */
    number: function (host, o) {
      const row = h('div', 'ui-row');
      row.appendChild(h('div', 'ui-head',
        '<span class="ui-label">' + o.label + '</span>' + (o.unit ? '<span class="ui-val">' + o.unit + '</span>' : '')));
      const inp = h('input', 'ui-number'); inp.type = 'number';
      if (o.min !== undefined) inp.min = o.min;
      if (o.max !== undefined) inp.max = o.max;
      inp.step = o.step === undefined ? 'any' : o.step;
      inp.value = o.value;
      inp.addEventListener('input', util.debounce(function () { o.onChange && o.onChange(+inp.value); }, 220));
      row.appendChild(inp);
      if (o.help) row.appendChild(h('div', 'ui-help', o.help));
      if (host) host.appendChild(row);
      return { el: row, input: inp, get: function(){ return +inp.value; },
               set: function (v, silent) { inp.value = v; if(!silent) o.onChange && o.onChange(+inp.value); } };
    },

    button: function (host, o) {
      const b = h('button', 'ui-btn' + (o.variant === 'accent' ? ' accent' : ''), o.label);
      b.addEventListener('click', function(){ o.onClick && o.onClick(); });
      if (host) host.appendChild(b);
      return { el: b };
    },
    buttonRow: function (host, list) {
      const box = h('div', 'ui-btns');
      list.forEach(function (o) { ui.button(box, o); });
      if (host) host.appendChild(box);
      return box;
    },
    note: function (host, html, kind) {
      const n = h('div', 'ui-note' + (kind ? ' ' + kind : ''), html);
      if (host) host.appendChild(n); return n;
    },
    legend: function (host, items) {
      const b = h('div', 'ui-legend');
      items.forEach(function (it) {
        b.appendChild(h('span', '', '<i style="background:' + it.c + '"></i>' + it.t));
      });
      if (host) host.appendChild(b); return b;
    },

    /* KPI 카드 {label, value, unit, sub, tone:'ok|mid|bad|accent', bar:0~1} */
    kpi: function (host, o) {
      const k = h('div', 'kpi' + (o.tone ? ' ' + o.tone : ''));
      const lab = h('div', 'kpi-label', o.label);
      const val = h('div', 'kpi-val');
      const sub = h('div', 'kpi-sub', o.sub || '');
      k.appendChild(lab); k.appendChild(val); k.appendChild(sub);
      let bar = null;
      if (o.bar !== undefined) { bar = h('div','kpi-bar','<i></i>'); k.appendChild(bar); }
      const render = function (v, unit) {
        val.innerHTML = (typeof v === 'number' ? util.fmt(v) : v) +
          (unit || o.unit ? '<span class="kpi-unit">' + (unit || o.unit) + '</span>' : '');
      };
      render(o.value !== undefined ? o.value : '—');
      if (host) host.appendChild(k);
      return {
        el: k,
        set: function (v, opt) {
          opt = opt || {};
          render(v, opt.unit);
          if (opt.sub !== undefined) sub.textContent = opt.sub;
          if (opt.tone !== undefined) { k.classList.remove('ok','mid','bad','accent'); if (opt.tone) k.classList.add(opt.tone); }
          if (opt.bar !== undefined && bar) bar.firstChild.style.width = (util.clamp(opt.bar,0,1) * 100) + '%';
        }
      };
    },

    /* 표 {head:[], rows:[[]], total:[] } */
    table: function (host, o) {
      const t = h('table', 'ui-table');
      if (o.head) {
        const tr = h('tr'); o.head.forEach(function (x) { tr.appendChild(h('th','',x)); });
        const th = h('thead'); th.appendChild(tr); t.appendChild(th);
      }
      const tb = h('tbody'); t.appendChild(tb);
      const fill = function (rows, total) {
        tb.innerHTML = '';
        (rows || []).forEach(function (r) {
          const tr = h('tr'); r.forEach(function (c) { tr.appendChild(h('td','',c)); }); tb.appendChild(tr);
        });
        if (total) { const tr = h('tr','total'); total.forEach(function(c){ tr.appendChild(h('td','',c)); }); tb.appendChild(tr); }
      };
      fill(o.rows, o.total);
      if (host) host.appendChild(t);
      return { el: t, set: fill };
    },

    /* 계산식 박스 {title, eq:[...], desc, list:[...]} */
    formula: function (host, o) {
      const f = h('div', 'formula');
      if (o.title) f.appendChild(h('h5', '', o.title));
      if (o.desc) f.appendChild(h('p', '', o.desc));
      (o.eq || []).forEach(function (e) { f.appendChild(h('div', 'eq', e)); });
      if (o.list && o.list.length) {
        f.appendChild(h('ul', '', o.list.map(function (x) { return '<li>' + x + '</li>'; }).join('')));
      }
      if (host) host.appendChild(f);
      return f;
    },
    sources: function (host, list) {
      const box = h('div', 'formula');
      box.appendChild(h('h5', '', '📚 기본값 출처 · 가정'));
      box.appendChild(h('div', 'src-list', list.map(function (s) { return '· ' + s; }).join('<br>')));
      if (host) host.appendChild(box);
      return box;
    }
  };

  /* ===================================================================
     3. three.js 공통 래퍼
  =================================================================== */
  /* --- 3-1. 자체 제작 궤도 컨트롤 (OrbitControls UMD 빌드가 없어서 직접 구현) --- */
  function makeOrbit(camera, dom, o) {
    o = o || {};
    const T  = new THREE.Vector3(); if (o.target) T.copy(o.target);
    const Tg = T.clone();
    const sph  = new THREE.Spherical().setFromVector3(camera.position.clone().sub(T));
    const goal = sph.clone();
    const cfg = {
      minD: o.minDistance !== undefined ? o.minDistance : 0.5,
      maxD: o.maxDistance !== undefined ? o.maxDistance : 5000,
      minP: o.minPolar !== undefined ? o.minPolar : 0.03,
      maxP: o.maxPolar !== undefined ? o.maxPolar : Math.PI - 0.03,
      rotate: o.rotate !== false, zoom: o.zoom !== false, pan: o.pan !== false,
      auto: o.autoRotate || 0, damp: o.damping !== undefined ? o.damping : 0.14,
      panSpeed: o.panSpeed || 1
    };
    const home = { sph: sph.clone(), T: T.clone() };
    const ptr = new Map();
    let mode = 0, last = { x: 0, y: 0 }, pinch = 0, enabled = true;

    dom.style.touchAction = 'none';

    function down(e) {
      if (!enabled) return;
      ptr.set(e.pointerId, { x: e.clientX, y: e.clientY });
      dom.setPointerCapture && dom.setPointerCapture(e.pointerId);
      if (ptr.size === 1) {
        mode = (e.button === 2 || e.shiftKey || e.ctrlKey) ? 2 : 1;
        last = { x: e.clientX, y: e.clientY };
      } else if (ptr.size === 2) {
        mode = 3; pinch = pinchDist();
      }
    }
    function pinchDist() {
      const a = Array.from(ptr.values());
      return Math.hypot(a[0].x - a[1].x, a[0].y - a[1].y);
    }
    function move(e) {
      if (!enabled || !ptr.has(e.pointerId)) return;
      ptr.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (mode === 3 && ptr.size === 2) {
        const d = pinchDist();
        if (pinch) goal.radius = util.clamp(goal.radius * (pinch / d), cfg.minD, cfg.maxD);
        pinch = d; return;
      }
      const dx = e.clientX - last.x, dy = e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY };
      if (mode === 1 && cfg.rotate) {
        goal.theta -= dx * 0.0055;
        goal.phi = util.clamp(goal.phi - dy * 0.0055, cfg.minP, cfg.maxP);
      } else if (mode === 2 && cfg.pan) {
        const k = goal.radius * 0.0016 * cfg.panSpeed;
        const right = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 0);
        const up    = new THREE.Vector3().setFromMatrixColumn(camera.matrix, 1);
        Tg.addScaledVector(right, -dx * k).addScaledVector(up, dy * k);
      }
    }
    function up(e) {
      ptr.delete(e.pointerId);
      if (ptr.size === 0) mode = 0;
      else if (ptr.size === 1) { mode = 1; last = Array.from(ptr.values())[0]; }
    }
    function wheel(e) {
      if (!enabled || !cfg.zoom) return;
      e.preventDefault();
      goal.radius = util.clamp(goal.radius * (1 + Math.sign(e.deltaY) * 0.12), cfg.minD, cfg.maxD);
    }
    function ctx(e) { e.preventDefault(); }

    dom.addEventListener('pointerdown', down);
    dom.addEventListener('pointermove', move);
    dom.addEventListener('pointerup', up);
    dom.addEventListener('pointercancel', up);
    dom.addEventListener('wheel', wheel, { passive: false });
    dom.addEventListener('contextmenu', ctx);

    return {
      target: Tg,
      get enabled(){ return enabled; }, set enabled(v){ enabled = v; },
      setAutoRotate: function (v) { cfg.auto = v; },
      setTarget: function (v) { Tg.copy(v); },
      /* 카메라를 (반지름, 방위각, 고도각) 으로 즉시 이동 */
      set: function (radius, theta, phi) {
        if (radius !== undefined) goal.radius = radius;
        if (theta !== undefined) goal.theta = theta;
        if (phi !== undefined) goal.phi = util.clamp(phi, cfg.minP, cfg.maxP);
      },
      reset: function () { goal.copy(home.sph); Tg.copy(home.T); },
      saveHome: function () { home.sph.copy(goal); home.T.copy(Tg); },
      update: function (dt) {
        if (cfg.auto && mode === 0) goal.theta -= cfg.auto * (dt || 0.016);
        const k = cfg.damp <= 0 ? 1 : util.clamp(cfg.damp * (dt ? dt * 60 : 1), 0, 1);
        sph.radius += (goal.radius - sph.radius) * k;
        sph.theta  += (goal.theta  - sph.theta)  * k;
        sph.phi    += (goal.phi    - sph.phi)    * k;
        T.lerp(Tg, k);
        sph.makeSafe();
        camera.position.copy(T).add(new THREE.Vector3().setFromSpherical(sph));
        camera.lookAt(T);
      },
      dispose: function () {
        dom.removeEventListener('pointerdown', down);
        dom.removeEventListener('pointermove', move);
        dom.removeEventListener('pointerup', up);
        dom.removeEventListener('pointercancel', up);
        dom.removeEventListener('wheel', wheel);
        dom.removeEventListener('contextmenu', ctx);
      }
    };
  }

  /* --- 3-2. 장면 전체를 깨끗하게 해제 --- */
  function disposeObject3D(root) {
    root.traverse(function (o) {
      if (o.geometry) o.geometry.dispose();
      const m = o.material;
      if (m) {
        (Array.isArray(m) ? m : [m]).forEach(function (mm) {
          for (const k in mm) {
            const v = mm[k];
            if (v && v.isTexture) v.dispose();
          }
          mm.dispose();
        });
      }
    });
  }

  const three = {
    orbit: makeOrbit,
    dispose: disposeObject3D,

    /* 텍스트를 3D 공간에 띄우는 스프라이트 라벨 */
    label: function (text, o) {
      o = o || {};
      const fs = o.fontSize || 44, pad = o.pad === undefined ? 12 : o.pad;
      const cv = document.createElement('canvas');
      const cx = cv.getContext('2d');
      cx.font = '700 ' + fs + 'px "Segoe UI", "Malgun Gothic", sans-serif';
      const w = Math.ceil(cx.measureText(text).width) + pad * 2;
      cv.width = w; cv.height = fs + pad * 2;
      const c2 = cv.getContext('2d');
      if (o.bg) { c2.fillStyle = o.bg; c2.fillRect(0, 0, cv.width, cv.height); }
      c2.font = '700 ' + fs + 'px "Segoe UI", "Malgun Gothic", sans-serif';
      c2.fillStyle = o.color || '#e7ecff';
      c2.textBaseline = 'middle';
      c2.fillText(text, pad, cv.height / 2);
      const tex = new THREE.CanvasTexture(cv);
      tex.colorSpace = THREE.SRGBColorSpace;
      const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
      const scale = o.scale || 1;
      sp.scale.set((cv.width / cv.height) * scale, scale, 1);
      sp.userData.setText = function (t) {
        /* 라벨 텍스트 갱신이 필요하면 스프라이트를 새로 만드는 편이 안전합니다 */
      };
      return sp;
    },

    /* 바닥 그리드 + 옅은 원판 */
    ground: function (size, div, o) {
      o = o || {};
      const g = new THREE.Group();
      const grid = new THREE.GridHelper(size, div || 20, o.c1 || 0x2b3757, o.c2 || 0x1b2440);
      grid.material.transparent = true; grid.material.opacity = o.opacity || 0.55;
      g.add(grid);
      if (o.plane !== false) {
        const p = new THREE.Mesh(
          new THREE.PlaneGeometry(size, size),
          new THREE.MeshStandardMaterial({ color: o.planeColor || 0x0d1424, roughness: 0.95, metalness: 0 })
        );
        p.rotation.x = -Math.PI / 2; p.position.y = -0.02; p.receiveShadow = true;
        g.add(p);
      }
      return g;
    },

    /* 표준 조명 세트 */
    lights: function (scene, o) {
      o = o || {};
      const amb = new THREE.AmbientLight(0xffffff, o.ambient === undefined ? 0.55 : o.ambient);
      const hemi = new THREE.HemisphereLight(0x9fc4ff, 0x24304d, o.hemi === undefined ? 0.5 : o.hemi);
      const dir = new THREE.DirectionalLight(0xffffff, o.dir === undefined ? 1.5 : o.dir);
      dir.position.set.apply(dir.position, o.dirPos || [24, 34, 18]);
      if (o.shadow) {
        dir.castShadow = true;
        dir.shadow.mapSize.set(1024, 1024);
        const s = o.shadowSize || 40;
        Object.assign(dir.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 0.5, far: 200 });
        dir.shadow.bias = -0.0008;
      }
      scene.add(amb, hemi, dir);
      return { ambient: amb, hemi: hemi, dir: dir };
    },

    /* 장면 만들기 — 카메라/렌더러/컨트롤/리사이즈/렌더루프/해제를 한 번에 */
    scene: function (container, o) {
      o = o || {};
      const scene = new THREE.Scene();
      if (o.bg !== null && o.bg !== 'transparent') scene.background = new THREE.Color(o.bg === undefined ? 0x070a14 : o.bg);
      if (o.fog) scene.fog = new THREE.Fog(o.fog.color === undefined ? 0x070a14 : o.fog.color, o.fog.near || 30, o.fog.far || 220);

      const W = function(){ return container.clientWidth  || 640; };
      const H = function(){ return container.clientHeight || 420; };

      const camera = new THREE.PerspectiveCamera(o.fov || 48, W() / H(), o.near || 0.1, o.far || 8000);
      camera.position.set.apply(camera.position, o.camera || [18, 14, 22]);

      const renderer = new THREE.WebGLRenderer({
        antialias: o.antialias !== false,
        alpha: o.bg === null || o.bg === 'transparent',
        preserveDrawingBuffer: true          /* 📷 화면저장(toDataURL) 을 위해 필요 */
      });
      renderer.setPixelRatio(Math.min(global.devicePixelRatio || 1, 2));
      renderer.setSize(W(), H());
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      if (o.shadow) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; }
      renderer.domElement.style.display = 'block';
      container.appendChild(renderer.domElement);

      const controls = makeOrbit(camera, renderer.domElement, Object.assign({ target: new THREE.Vector3(0, 0, 0) }, o.orbit || {}));
      const lights = o.lights === false ? null : three.lights(scene, Object.assign({ shadow: !!o.shadow }, o.lights || {}));

      const frameCbs = [], resizeCbs = [];
      let raf = null, running = true, paused = false;
      const clock = new THREE.Clock();

      function resize() {
        const w = W(), hh = H();
        if (!w || !hh) return;
        camera.aspect = w / hh; camera.updateProjectionMatrix();
        renderer.setSize(w, hh);
        resizeCbs.forEach(function (f) { f(w, hh); });
      }
      const ro = (global.ResizeObserver) ? new ResizeObserver(resize) : null;
      if (ro) ro.observe(container); else global.addEventListener('resize', resize);

      function tick() {
        if (!running) return;
        raf = requestAnimationFrame(tick);
        const dt = Math.min(clock.getDelta(), 0.05);
        controls.update(dt);
        if (!paused) frameCbs.forEach(function (f) { f(dt, clock.elapsedTime); });
        renderer.render(scene, camera);
      }
      tick();

      return {
        scene: scene, camera: camera, renderer: renderer, controls: controls, lights: lights,
        onFrame: function (f) { frameCbs.push(f); return f; },
        onResize: function (f) { resizeCbs.push(f); f(W(), H()); return f; },
        pause: function (v) { paused = (v === undefined ? true : !!v); },
        resize: resize,
        snapshot: function () { renderer.render(scene, camera); return renderer.domElement.toDataURL('image/png'); },
        dispose: function () {
          running = false;
          if (raf) cancelAnimationFrame(raf);
          if (ro) ro.disconnect(); else global.removeEventListener('resize', resize);
          controls.dispose();
          disposeObject3D(scene);
          renderer.dispose();
          if (renderer.forceContextLoss) renderer.forceContextLoss();
          if (renderer.domElement && renderer.domElement.parentNode) renderer.domElement.parentNode.removeChild(renderer.domElement);
        }
      };
    }
  };

  /* ===================================================================
     4. 모듈 레지스트리 & 라우터
  =================================================================== */
  const CATS = [
    { id: 'path',  name: '탄소중립 경로',  icon: '🎯' },
    { id: 'energy',name: '에너지 전환',    icon: '⚡' },
    { id: 'adapt', name: '기후적응 · 재난', icon: '🌊' },
    { id: 'sink',  name: '흡수원 · 생활',  icon: '🌳' }
  ];

  const registry = [];
  function register(def) {
    if (!def || !def.id || typeof def.mount !== 'function') {
      console.error('[ClimateSim] 잘못된 모듈 등록', def); return;
    }
    if (registry.some(function (r) { return r.id === def.id; })) {
      console.warn('[ClimateSim] 중복 id: ' + def.id); return;
    }
    registry.push(def);
  }

  /* ---- 화면 상태 ---- */
  /* seq: 모듈 전환 경합 방지용 토큰.
     무거운 라이브러리를 불러오는 동안 사용자가 다른 모듈로 넘어가면
     먼저 시작한 mount 가 나중에 끝나 이미 정리된 화면에 그림을 붙이는 사고가 난다.
     openSim 진입 시 seq 를 올리고, await 이후 토큰이 바뀌었으면 조용히 중단한다. */
  const S = { current: null, disposers: [], snapshotFn: null, exportFn: null, cat: 'all', q: '', seq: 0 };
  const $ = function (id) { return document.getElementById(id); };

  function notify(msg, kind) {
    let host = $('toastHost');
    if (!host) { host = h('div'); host.id = 'toastHost'; document.body.appendChild(host); }
    const t = h('div', 'toast' + (kind ? ' ' + kind : ''), msg);
    host.appendChild(t);
    setTimeout(function () { t.style.opacity = 0; t.style.transform = 'translateY(8px)'; t.style.transition = '.3s'; }, 2400);
    setTimeout(function () { t.remove(); }, 2750);
  }

  /* ---- 목록/사이드바 렌더링 ---- */
  function renderNav() {
    const nav = $('navList'); nav.innerHTML = '';
    CATS.forEach(function (c) {
      const items = registry.filter(function (r) { return r.category === c.id && matchQ(r); });
      if (!items.length) return;
      nav.appendChild(h('div', 'nav-cat', c.icon + ' ' + c.name));
      items.forEach(function (r) {
        const b = h('button', 'nav-item' + (S.current && S.current.id === r.id ? ' active' : ''),
          '<span class="ico">' + (r.icon || '▪') + '</span><span>' + r.title + '</span>');
        b.addEventListener('click', function () { location.hash = '#/sim/' + r.id; });
        nav.appendChild(b);
      });
    });
    if (!nav.children.length) nav.appendChild(h('div', 'ui-help', '검색 결과가 없습니다.'));
  }
  function matchQ(r) {
    if (!S.q) return true;
    const s = (r.title + ' ' + (r.summary || '') + ' ' + (r.tags || []).join(' ') + ' ' + (r.libs || []).join(' ')).toLowerCase();
    return s.indexOf(S.q.toLowerCase()) >= 0;
  }

  function renderCards() {
    const bar = $('catBar'); bar.innerHTML = '';
    const chips = [{ id: 'all', name: '전체 ' + registry.length, icon: '📚' }].concat(CATS.map(function (c) {
      return { id: c.id, name: c.name + ' ' + registry.filter(function (r) { return r.category === c.id; }).length, icon: c.icon };
    }));
    chips.forEach(function (c) {
      const b = h('button', 'cat-chip' + (S.cat === c.id ? ' active' : ''), c.icon + ' ' + c.name);
      b.addEventListener('click', function () { S.cat = c.id; renderCards(); });
      bar.appendChild(b);
    });

    const grid = $('cardGrid'); grid.innerHTML = '';
    registry.filter(function (r) { return (S.cat === 'all' || r.category === S.cat) && matchQ(r); })
      .forEach(function (r) {
        const cat = CATS.find(function (c) { return c.id === r.category; }) || { name: '' };
        const card = h('button', 'sim-card');
        card.innerHTML =
          '<div class="sc-top"><span class="sc-ico">' + (r.icon || '▪') + '</span>' +
          '<div><div class="sc-cat">' + cat.name + '</div><h3>' + r.title + '</h3></div></div>' +
          '<div class="sc-desc">' + (r.summary || '') + '</div>' +
          '<div class="lib-chips">' + (r.libs || []).map(function (l, i) {
            return '<span class="lib-chip' + (i === 0 ? ' hi' : '') + '">' + l + '</span>';
          }).join('') + '</div>';
        card.addEventListener('click', function () { location.hash = '#/sim/' + r.id; });
        grid.appendChild(card);
      });
    if (!grid.children.length) grid.appendChild(h('div', 'ui-help', '조건에 맞는 모듈이 없습니다.'));
  }

  /* ---- 시뮬레이터 열기 / 닫기 ---- */
  function teardown() {
    S.disposers.slice().reverse().forEach(function (f) {
      try { f(); } catch (e) { console.warn('dispose 오류', e); }
    });
    S.disposers = []; S.snapshotFn = null; S.exportFn = null; S.resetFn = null;
    ['simStage', 'simKpis', 'simAux', 'simControls', 'simInfo'].forEach(function (id) {
      const e = $(id); if (e) e.innerHTML = '';
    });
    const st = $('simStatus'); if (st) st.textContent = '';
    const wrap = document.querySelector('.stage-wrap'); if (wrap) wrap.classList.remove('full');
  }

  function showLoading(on, text) {
    const l = $('simLoading');
    if (!l) return;
    l.classList.toggle('hidden', !on);
    if (text) $('simLoadingText').textContent = text;
  }

  async function openSim(id) {
    const def = registry.find(function (r) { return r.id === id; });
    if (!def) { location.hash = '#/'; return; }
    teardown();
    const myTurn = ++S.seq;
    S.current = def;

    $('viewHome').classList.add('hidden');
    $('viewSim').classList.remove('hidden');
    $('simTitle').textContent = (def.icon || '') + ' ' + def.title;
    $('simSummary').textContent = def.summary || '';
    $('simLibs').innerHTML = (def.libs || []).map(function (l, i) {
      return '<span class="lib-chip' + (i === 0 ? ' hi' : '') + '">' + l + '</span>';
    }).join('');
    renderNav();
    switchTab('controls');
    global.scrollTo({ top: 0, behavior: 'smooth' });

    const stage = $('simStage');
    const ctx = {
      sim: def,
      stage: stage,
      kpis: $('simKpis'),
      aux: $('simAux'),
      controls: $('simControls'),
      info: $('simInfo'),
      ui: ui, util: util, data: CS.data, three: three, load: load,
      notify: notify,
      onDispose: function (f) { S.disposers.push(f); },
      setStatus: function (t) { const e = $('simStatus'); if (e) e.textContent = t; },
      registerSnapshot: function (f) { S.snapshotFn = f; },
      registerExport:  function (f) { S.exportFn = f; },
      registerReset:   function (f) { S.resetFn = f; },

      /* --- 보조 시각화 박스 만들기 --- */
      auxBox: function (o) {
        o = o || {};
        const box = h('div', 'aux-box');
        if (o.title) box.appendChild(h('h4', '', o.title));
        if (o.note)  box.appendChild(h('div', 'aux-note', o.note));
        const inner = h('div', 'aux-canvas');
        if (o.height) inner.style.height = (typeof o.height === 'number' ? o.height + 'px' : o.height);
        box.appendChild(inner);
        (o.host || ctx.aux).appendChild(box);
        return inner;
      },
      auxRow: function () {
        const r = h('div', 'aux-grid-2'); ctx.aux.appendChild(r); return r;
      },

      /* --- three.js 장면 (자동 해제) --- */
      scene3d: async function (opts) {
        await load('three');
        const s = three.scene(stage, opts);
        S.disposers.push(function () { s.dispose(); });
        if (!S.snapshotFn) S.snapshotFn = s.snapshot;
        if (!S.resetFn) S.resetFn = function () { s.controls.reset(); notify('카메라를 원위치로 되돌렸습니다'); };
        return s;
      },
      /* --- Chart.js (자동 해제) --- */
      chart: async function (host, config) {
        await load('chart');
        Chart.defaults.color = getVar('--text-dim');
        Chart.defaults.borderColor = getVar('--line-soft');
        Chart.defaults.font.family = '"Segoe UI","Malgun Gothic",sans-serif';
        Chart.defaults.font.size = 11;
        Chart.defaults.animation.duration = 400;
        const cv = (host.tagName === 'CANVAS') ? host : (function () { const c = h('canvas'); host.appendChild(c); return c; })();
        const inst = new Chart(cv, config);
        S.disposers.push(function () { inst.destroy(); });
        return inst;
      },
      /* --- ECharts (+3D) (자동 해제/리사이즈) --- */
      echartsInit: async function (host, opts) {
        opts = opts || {};
        await load(opts.gl ? ['echarts', 'echartsgl'] : ['echarts']);
        const inst = echarts.init(host, null, { renderer: 'canvas' });
        const ro = (global.ResizeObserver) ? new ResizeObserver(function () { inst.resize(); }) : null;
        if (ro) ro.observe(host);
        S.disposers.push(function () { if (ro) ro.disconnect(); inst.dispose(); });
        if (!S.snapshotFn) S.snapshotFn = function () { return inst.getDataURL({ pixelRatio: 2, backgroundColor: '#0a0e1a' }); };
        return inst;
      },
      /* --- Plotly (자동 해제) --- */
      plot: async function (host, traces, layout, config) {
        await load('plotly');
        const base = {
          paper_bgcolor: 'rgba(0,0,0,0)', plot_bgcolor: 'rgba(0,0,0,0)',
          font: { color: getVar('--text-dim'), family: 'Segoe UI, Malgun Gothic, sans-serif', size: 11 },
          margin: { l: 44, r: 16, t: 26, b: 40 }, showlegend: true,
          legend: { orientation: 'h', y: -0.18 }
        };
        await Plotly.newPlot(host, traces, Object.assign(base, layout || {}),
          Object.assign({ responsive: true, displaylogo: false, displayModeBar: false }, config || {}));
        S.disposers.push(function () { try { Plotly.purge(host); } catch (e) {} });
        if (!S.snapshotFn) S.snapshotFn = function () { return Plotly.toImage(host, { format: 'png', width: 1200, height: 700 }); };
        return host;
      },
      /* 3D 화면 위에 얹는 오류/안내 메시지 */
      stageError: function (msg) {
        const e = h('div', 'stage-error', '<b>표시할 수 없습니다</b><span>' + msg + '</span>');
        stage.appendChild(e);
      }
    };

    try {
      if (def.needs && def.needs.length) {
        showLoading(true, (def.libs || []).join(' · ') + ' 불러오는 중…');
        await load(def.needs);
      }
      /* 로딩 중에 사용자가 다른 모듈로 이동했으면 여기서 조용히 그만둔다 */
      if (S.seq !== myTurn) return;
      showLoading(true, '시뮬레이션 초기화 중…');
      await def.mount(ctx);
      if (S.seq !== myTurn) { teardown(); return; }
      showLoading(false);
    } catch (err) {
      if (S.seq !== myTurn) return;
      console.error('[ClimateSim] 모듈 실행 오류: ' + id, err);
      showLoading(false);
      ctx.stageError('모듈을 불러오지 못했습니다.<br><small style="opacity:.7">' + (err && err.message ? err.message : err) +
        '</small><br><br>인터넷 연결을 확인하고 새로고침(F5) 해보세요.');
    }
  }

  function showHome() {
    teardown();
    S.current = null;
    $('viewSim').classList.add('hidden');
    $('viewHome').classList.remove('hidden');
    renderNav(); renderCards();
  }

  function route() {
    const m = (location.hash || '').match(/^#\/sim\/([\w-]+)$/);
    if (m) openSim(m[1]); else showHome();
  }

  /* ---- 탭 ---- */
  function switchTab(which) {
    document.querySelectorAll('.side-tab').forEach(function (t) {
      t.classList.toggle('active', t.dataset.tab === which);
    });
    $('simControls').classList.toggle('hidden', which !== 'controls');
    $('simInfo').classList.toggle('hidden', which !== 'info');
  }

  function getVar(name) {
    return getComputedStyle(document.body).getPropertyValue(name).trim() || '#888';
  }

  /* ---- 홈 히어로 3D 배경 (three.js 지구 와이어프레임) ---- */
  async function heroViz() {
    const cv = $('heroCanvas');
    if (!cv) return;
    try {
      await load('three');
      const box = cv.parentElement;
      const w = box.clientWidth || 400, hh = box.clientHeight || 240;
      const rd = new THREE.WebGLRenderer({ canvas: cv, antialias: true, alpha: true });
      rd.setPixelRatio(Math.min(devicePixelRatio || 1, 2)); rd.setSize(w, hh);
      const sc = new THREE.Scene();
      const cam = new THREE.PerspectiveCamera(42, w / hh, .1, 100); cam.position.set(0, 1.1, 6.2);
      const g = new THREE.Group(); sc.add(g);
      g.add(new THREE.Mesh(new THREE.IcosahedronGeometry(2, 3),
        new THREE.MeshBasicMaterial({ color: 0x1d5f52, wireframe: true, transparent: true, opacity: .55 })));
      g.add(new THREE.Mesh(new THREE.SphereGeometry(1.97, 40, 28),
        new THREE.MeshBasicMaterial({ color: 0x081422 })));
      /* 국가별 배출량을 흉내낸 막대 — 위도/경도 좌표에 세움 */
      const spots = [[37.5,127,1],[39.9,116.4,1],[38.9,-77,.9],[28.6,77.2,.8],[55.7,37.6,.6],
                     [35.7,139.7,.5],[52.5,13.4,.4],[-15.8,-47.9,.35],[-33.9,151.2,.3],[6.5,3.4,.3],
                     [30,31.2,.3],[19.4,-99.1,.3],[-1.3,36.8,.25],[48.9,2.35,.35],[41.9,12.5,.3]];
      const bars = [];
      spots.forEach(function (s) {
        const phi = (90 - s[0]) * Math.PI / 180, th = (s[1] + 180) * Math.PI / 180;
        const dir = new THREE.Vector3(-Math.sin(phi) * Math.cos(th), Math.cos(phi), Math.sin(phi) * Math.sin(th));
        const len = .35 + s[2] * 1.15;
        const m = new THREE.Mesh(new THREE.BoxGeometry(.075, len, .075),
          new THREE.MeshBasicMaterial({ color: new THREE.Color().setHSL(.42 - s[2] * .38, .85, .58) }));
        m.position.copy(dir.clone().multiplyScalar(2 + len / 2));
        m.lookAt(0, 0, 0); m.rotateX(Math.PI / 2);
        m.userData.base = len;
        g.add(m); bars.push(m);
      });
      const t0 = performance.now();
      const home = $('viewHome');
      (function loop() {
        if (!document.body.contains(cv)) { rd.dispose(); return; }
        requestAnimationFrame(loop);
        /* 시뮬레이터 화면을 보고 있을 때는 히어로 애니메이션을 멈춰 GPU를 아낀다 */
        if (home.classList.contains('hidden')) return;
        const t = (performance.now() - t0) / 1000;
        g.rotation.y = t * .13; g.rotation.x = Math.sin(t * .2) * .12;
        bars.forEach(function (b, i) { b.scale.y = 1 + Math.sin(t * 1.4 + i) * .16; });
        rd.render(sc, cam);
      })();
      const ro = new ResizeObserver(function () {
        const W = box.clientWidth, H = box.clientHeight;
        if (!W || !H) return;
        cam.aspect = W / H; cam.updateProjectionMatrix(); rd.setSize(W, H);
      });
      ro.observe(box);
    } catch (e) { console.warn('히어로 3D 생략', e); }
  }

  /* ---- 부팅 ---- */
  function boot() {
    /* 통계 */
    $('statSims').textContent = registry.length;
    const libSet = new Set();
    registry.forEach(function (r) { (r.libs || []).forEach(function (l) { libSet.add(l); }); });
    $('statLibs').textContent = libSet.size;

    renderNav(); renderCards();

    /* 검색 */
    $('navSearch').addEventListener('input', util.debounce(function (e) {
      S.q = e.target.value.trim(); renderNav(); if (!S.current) renderCards();
    }, 140));

    /* 상단 버튼 */
    $('btnTheme').addEventListener('click', function () {
      const cur = document.body.dataset.theme === 'light' ? 'dark' : 'light';
      document.body.dataset.theme = cur;
      try { localStorage.setItem('cs-theme', cur); } catch (e) {}
      notify(cur === 'light' ? '밝은 화면으로 바꿨습니다' : '어두운 화면으로 바꿨습니다');
    });
    try { const t = localStorage.getItem('cs-theme'); if (t) document.body.dataset.theme = t; } catch (e) {}

    $('btnPrint').addEventListener('click', function () { global.print(); });

    /* 좁은 화면용 목록 열기/닫기 */
    const sidebar = $('sidebar');
    let backdrop = null;
    function closeNav() {
      sidebar.classList.remove('open');
      if (backdrop) { backdrop.remove(); backdrop = null; }
    }
    $('btnNav').addEventListener('click', function () {
      if (sidebar.classList.contains('open')) { closeNav(); return; }
      sidebar.classList.add('open');
      backdrop = h('div', 'nav-backdrop');
      backdrop.addEventListener('click', closeNav);
      document.body.appendChild(backdrop);
    });
    /* 모듈을 고르면 목록을 자동으로 닫는다 */
    $('navList').addEventListener('click', function (e) {
      if (e.target.closest('.nav-item')) closeNav();
    });
    const openGuide = function () { $('guideModal').classList.remove('hidden'); };
    $('btnGuide').addEventListener('click', openGuide);
    $('btnGuide2').addEventListener('click', openGuide);
    $('guideClose').addEventListener('click', function () { $('guideModal').classList.add('hidden'); });
    $('guideModal').addEventListener('click', function (e) { if (e.target.id === 'guideModal') e.currentTarget.classList.add('hidden'); });
    $('btnStart').addEventListener('click', function () { if (registry[0]) location.hash = '#/sim/' + registry[0].id; });
    $('btnBack').addEventListener('click', function () { location.hash = '#/'; });

    document.querySelectorAll('.side-tab').forEach(function (t) {
      t.addEventListener('click', function () { switchTab(t.dataset.tab); });
    });

    $('btnReset').addEventListener('click', function () {
      /* 각 모듈이 등록한 카메라 리셋이 없으면 무시 */
      if (S.resetFn) S.resetFn();
      else {
        const ev = new CustomEvent('cs-reset'); global.dispatchEvent(ev);
        notify('카메라를 원위치로 되돌렸습니다');
      }
    });
    $('btnFull').addEventListener('click', function () {
      const wrap = document.querySelector('.stage-wrap');
      wrap.classList.toggle('full');
      global.dispatchEvent(new Event('resize'));
      setTimeout(function () { global.dispatchEvent(new Event('resize')); }, 60);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        const w = document.querySelector('.stage-wrap.full'); if (w) { w.classList.remove('full'); global.dispatchEvent(new Event('resize')); }
        $('guideModal').classList.add('hidden');
      }
    });

    $('btnSnap').addEventListener('click', async function () {
      if (!S.snapshotFn) { notify('이 모듈은 화면 저장을 지원하지 않습니다', 'warn'); return; }
      try {
        const url = await S.snapshotFn();
        util.dataURLDownload(url, (S.current ? S.current.id : 'sim') + '.png');
        notify('PNG 파일로 저장했습니다');
      } catch (e) { notify('화면 저장 실패: ' + e.message, 'err'); }
    });
    $('btnCsv').addEventListener('click', function () {
      if (!S.exportFn) { notify('이 모듈은 CSV 내보내기를 지원하지 않습니다', 'warn'); return; }
      try {
        const rows = S.exportFn();
        util.download((S.current ? S.current.id : 'sim') + '.csv', util.csv(rows), 'text/csv');
        notify('CSV 파일로 저장했습니다');
      } catch (e) { notify('CSV 저장 실패: ' + e.message, 'err'); }
    });

    global.addEventListener('hashchange', route);
    route();
    heroViz();
    console.log('%c🌏 기후·에너지 시뮬레이션 랩 — 모듈 ' + registry.length + '개, 라이브러리 ' + libSet.size + '종',
      'color:#3ddc97;font-weight:700');
  }

  /* ===================================================================
     5. 공개 API
  =================================================================== */
  const CS = {
    version: '1.0.0',
    LIBS: LIBS, CATS: CATS, registry: registry,
    register: register, load: load, boot: boot,
    util: util, ui: ui, three: three, notify: notify,
    data: {},                 /* data.js 가 채웁니다 */
    /* 모듈이 카메라 리셋 동작을 등록할 수 있게 */
    setResetHandler: function (f) { S.resetFn = f; }
  };
  global.ClimateSim = CS;
})(window);
