/* =====================================================================
   supabase-client.js — Supabase 연동 클라이언트 (인증, 저장, AI 브릿지)
===================================================================== */
(function (CS) {
  'use strict';

  const SUPABASE_URL = 'https://kgaotpnwfngafynttykd.supabase.co';
  const SUPABASE_ANON_KEY = 'sb_publishable_U7TsyWUIfxFfp_Ce03F7tQ_ma8MI83g';

  let client = null;
  let currentUser = null;

  const SupabaseManager = {
    init: function () {
      if (window.supabase) {
        client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
        this.checkSession();
      }
    },

    checkSession: async function () {
      if (!client) return;
      const { data: { session } } = await client.auth.getSession();
      if (session) {
        currentUser = session.user;
        this.updateUserUI();
      }
      client.auth.onAuthStateChange((_event, session) => {
        currentUser = session ? session.user : null;
        this.updateUserUI();
      });
    },

    signUp: async function (email, password) {
      if (!client) return { error: { message: 'Supabase가 초기화되지 않았습니다.' } };
      return await client.auth.signUp({ email, password });
    },

    signIn: async function (email, password) {
      if (!client) return { error: { message: 'Supabase가 초기화되지 않았습니다.' } };
      return await client.auth.signInWithPassword({ email, password });
    },

    signOut: async function () {
      if (!client) return;
      await client.auth.signOut();
      currentUser = null;
      this.updateUserUI();
    },

    getUser: function () {
      return currentUser;
    },

    updateUserUI: function () {
      const btnAuth = document.getElementById('btnAuth');
      const userDisplay = document.getElementById('userDisplay');
      if (!btnAuth) return;

      if (currentUser) {
        btnAuth.textContent = '🚪 로그아웃';
        if (userDisplay) userDisplay.textContent = currentUser.email.split('@')[0] + '님';
      } else {
        btnAuth.textContent = '🔑 로그인/가입';
        if (userDisplay) userDisplay.textContent = '';
      }
    },

    // 내 시뮬레이션 결과 저장
    saveSimulation: async function (simId, simTitle, params, kpiSummary) {
      if (!client) return { error: 'Supabase 연결 필요' };
      if (!currentUser) return { error: '로그인이 필요합니다.' };

      const { data, error } = await client
        .from('sim_records')
        .insert([
          {
            user_id: currentUser.id,
            user_email: currentUser.email,
            sim_id: simId,
            sim_title: simTitle,
            params: params,
            kpi_summary: kpiSummary,
            created_at: new Date().toISOString()
          }
        ]);
      return { data, error };
    },

    // 저장된 시뮬레이션 목록 가져오기
    fetchSimulations: async function () {
      if (!client || !currentUser) return [];
      const { data, error } = await client
        .from('sim_records')
        .select('*')
        .eq('user_id', currentUser.id)
        .order('created_at', { ascending: false });

      if (error) {
        console.error('Fetch error:', error);
        return [];
      }
      return data;
    }
  };

  CS.supabase = SupabaseManager;
})(window.ClimateSim = window.ClimateSim || {});
