/* =====================================================================
   auth-ui.js — 로그인/회원가입 모달 배선
   ---------------------------------------------------------------------
   이 파일이 하는 일
     · index.html 의 #authModal 을 #btnAuth 버튼과 연결
     · js/supabase-client.js (ClimateSim.supabase) 의 signIn/signUp/signOut 호출
     · Supabase 영문 오류 메시지를 한국어로 바꿔 보여줌
   ---------------------------------------------------------------------
   설계 원칙 — "로그인은 없어도 되는 기능"
     Supabase 라이브러리 로드가 실패하거나(사내망 차단 등) 설정이 없어도
     시뮬레이터 14종은 그대로 동작해야 한다. 따라서 이 파일의 모든 실패는
     조용히 안내 문구로만 처리하고, 예외를 페이지 밖으로 던지지 않는다.
   ⚠️ 순서: core.js 가 window.ClimateSim 을 재할당하므로 이 파일은
      core.js → supabase-client.js → auth-ui.js 순서로 로드돼야 한다.
===================================================================== */
(function () {
  'use strict';

  const CS = window.ClimateSim;
  if (!CS) return;                       /* core.js 가 없으면 아무것도 하지 않는다 */

  const $ = function (id) { return document.getElementById(id); };
  const btnAuth  = $('btnAuth');
  const modal    = $('authModal');
  const closeBtn = $('authClose');
  const tabs     = $('authTabs');
  const inpEmail = $('authEmail');
  const inpPw    = $('authPw');
  const pwHelp   = $('authPwHelp');
  const msgBox   = $('authMsg');
  const submit   = $('authSubmit');

  /* 모달 마크업이 없으면(구버전 index.html) 조용히 종료 */
  if (!btnAuth || !modal || !submit) return;

  const SB = CS.supabase || null;
  let mode = 'in';                       /* 'in' = 로그인, 'up' = 회원가입 */
  let busy = false;

  /* ------------------------------------------------------------------
     1. Supabase 준비 상태 확인
        · window.supabase  : CDN 라이브러리
        · CS.supabase      : js/supabase-client.js
  ------------------------------------------------------------------ */
  const libReady = !!window.supabase;
  const ready = !!(SB && libReady);

  if (ready) {
    try { SB.init(); } catch (e) { /* 초기화 실패해도 페이지는 계속 동작 */ }
  }

  /* ------------------------------------------------------------------
     2. 안내 메시지
  ------------------------------------------------------------------ */
  function say(text, kind) {
    if (!msgBox) return;
    msgBox.textContent = text;
    msgBox.classList.remove('hidden', 'warn');
    if (kind === 'warn') msgBox.classList.add('warn');
  }
  function clearSay() {
    if (msgBox) { msgBox.textContent = ''; msgBox.classList.add('hidden'); }
  }

  /* Supabase 가 돌려주는 영문 오류를 한국어로 */
  function ko(raw) {
    const m = String(raw || '').toLowerCase();
    if (m.indexOf('invalid login credentials') >= 0)
      return '이메일 또는 비밀번호가 올바르지 않습니다.';
    if (m.indexOf('already registered') >= 0 || m.indexOf('already exists') >= 0)
      return '이미 가입된 이메일입니다. "로그인" 탭에서 시도해 주세요.';
    if (m.indexOf('password should be at least') >= 0 || m.indexOf('password should contain') >= 0)
      return '비밀번호가 너무 짧거나 조건에 맞지 않습니다. 6자 이상으로 입력해 주세요.';
    if (m.indexOf('email not confirmed') >= 0)
      return '이메일 인증이 아직 안 됐습니다. 받은 메일의 확인 링크를 눌러주세요.';
    if (m.indexOf('unable to validate email') >= 0 || m.indexOf('invalid email') >= 0)
      return '이메일 형식이 올바르지 않습니다.';
    if (m.indexOf('rate limit') >= 0 || m.indexOf('too many') >= 0)
      return '시도가 너무 잦습니다. 잠시 후 다시 해주세요.';
    if (m.indexOf('failed to fetch') >= 0 || m.indexOf('networkerror') >= 0)
      return '서버에 연결할 수 없습니다. 인터넷 연결을 확인해 주세요.';
    if (m.indexOf('초기화') >= 0) return raw;       /* 이미 한국어 */
    return '처리 중 문제가 생겼습니다: ' + raw;
  }

  /* ------------------------------------------------------------------
     3. 모달 열기/닫기
  ------------------------------------------------------------------ */
  function openModal() {
    clearSay();
    modal.classList.remove('hidden');
    if (!ready) {
      say(libReady
        ? '로그인 모듈(js/supabase-client.js)을 불러오지 못했습니다. 시뮬레이터는 그대로 사용할 수 있습니다.'
        : '로그인 서버 라이브러리를 불러오지 못했습니다(네트워크 차단일 수 있습니다). 시뮬레이터는 그대로 사용할 수 있습니다.',
        'warn');
      submit.disabled = true;
      submit.style.opacity = .5;
      submit.style.cursor = 'not-allowed';
      return;
    }
    setTimeout(function () { if (inpEmail) inpEmail.focus(); }, 60);
  }
  function closeModal() {
    modal.classList.add('hidden');
    if (inpPw) inpPw.value = '';         /* 비밀번호는 화면에 남기지 않는다 */
    clearSay();
  }

  /* ------------------------------------------------------------------
     4. 탭 전환 (로그인 ↔ 회원가입)
  ------------------------------------------------------------------ */
  function setMode(next) {
    mode = next;
    if (tabs) {
      Array.prototype.forEach.call(tabs.querySelectorAll('button'), function (b) {
        b.classList.toggle('on', b.dataset.mode === mode);
      });
    }
    submit.textContent = (mode === 'in') ? '로그인' : '가입하기';
    if (inpPw) inpPw.setAttribute('autocomplete', mode === 'in' ? 'current-password' : 'new-password');
    if (pwHelp) {
      pwHelp.textContent = (mode === 'in')
        ? '가입한 비밀번호를 입력하세요.'
        : '6자 이상으로 정하세요. 가입 후 확인 메일이 갈 수 있습니다.';
    }
    clearSay();
  }

  if (tabs) {
    tabs.addEventListener('click', function (e) {
      const b = e.target.closest('button[data-mode]');
      if (b) setMode(b.dataset.mode);
    });
  }

  /* ------------------------------------------------------------------
     5. 제출 (로그인 / 가입)
  ------------------------------------------------------------------ */
  async function doSubmit() {
    if (busy || !ready) return;
    const email = (inpEmail && inpEmail.value || '').trim();
    const pw    = (inpPw && inpPw.value || '');

    if (!email || email.indexOf('@') < 0 || email.indexOf('.') < 0) {
      say('이메일을 올바르게 입력해 주세요.', 'warn'); return;
    }
    if (pw.length < 6) {
      say('비밀번호는 6자 이상이어야 합니다.', 'warn'); return;
    }

    busy = true;
    submit.disabled = true;
    const label = submit.textContent;
    submit.textContent = (mode === 'in') ? '로그인 중…' : '가입 중…';
    say(' ');

    try {
      const res = (mode === 'in') ? await SB.signIn(email, pw) : await SB.signUp(email, pw);

      if (res && res.error) {
        say(ko(res.error.message || res.error), 'warn');
      } else if (mode === 'up') {
        /* Supabase 기본 설정에서는 이메일 확인이 필요해 session 이 null 로 온다 */
        const hasSession = !!(res && res.data && res.data.session);
        if (hasSession) {
          CS.notify && CS.notify('가입과 로그인이 완료되었습니다');
          closeModal();
        } else {
          say('가입 요청을 보냈습니다. ' + email + ' 로 보낸 확인 메일의 링크를 눌러 인증을 완료해 주세요.');
          if (inpPw) inpPw.value = '';
        }
      } else {
        CS.notify && CS.notify('로그인되었습니다');
        closeModal();
      }
    } catch (err) {
      say(ko(err && err.message ? err.message : err), 'warn');
    } finally {
      busy = false;
      submit.disabled = false;
      submit.textContent = label;
    }
  }

  submit.addEventListener('click', doSubmit);

  /* 엔터로 제출 */
  [inpEmail, inpPw].forEach(function (el) {
    if (!el) return;
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); doSubmit(); }
    });
  });

  /* ------------------------------------------------------------------
     6. 상단 버튼 — 로그인 상태면 로그아웃, 아니면 모달 열기
  ------------------------------------------------------------------ */
  btnAuth.addEventListener('click', async function () {
    const user = (ready && SB.getUser) ? SB.getUser() : null;
    if (user) {
      try {
        await SB.signOut();
        CS.notify && CS.notify('로그아웃되었습니다');
      } catch (e) {
        CS.notify && CS.notify('로그아웃 중 문제가 생겼습니다', 'err');
      }
      return;
    }
    openModal();
  });

  /* ------------------------------------------------------------------
     7. 닫기 동작
  ------------------------------------------------------------------ */
  if (closeBtn) closeBtn.addEventListener('click', closeModal);
  modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !modal.classList.contains('hidden')) closeModal();
  });

  setMode('in');
})();
