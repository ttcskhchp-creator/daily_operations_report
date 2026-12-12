/**
 * ============================================================================
 * chp-unified-auth-bridge.js (v2.1 — Final Audited)
 * CẦU NỐI CHUNG TK/MK/1-PIN · PHÂN QUYỀN 3 TRỤC · TỐI ƯU GIAO DIỆN MOBILE/IFRAME
 * ============================================================================
 * Nhúng 1 dòng trước thẻ </body> trên:
 *   - App 1 (vesselcalldaily):       <script src="/chp-unified-auth-bridge.js" data-app="BERTH_DAILY"></script>
 *   - App 2 (dailyoperationsreport): <script src="/chp-unified-auth-bridge.js" data-app="VESSEL_EXPORT"></script>
 * ============================================================================
 */
(function () {
  'use strict';
  if (window.__CHP_UNIFIED_AUTH_LOADED) return;
  window.__CHP_UNIFIED_AUTH_LOADED = true;

  const HUB_ORIGIN  = 'https://man-hinh-hien-thi-hieu-suat.vercel.app';
  const CENTRAL_URL = 'https://tncacmmosygygbplwobr.supabase.co';
  const CENTRAL_KEY = 'sb_publishable_sIaJPsZCE_1GNMZJF7DfLQ_7Vbg3gsL';
  const SESSION_KEY = 'chp_central_auth_session_v1';

  const curScript = document.currentScript;
  const APP_CODE = (
    (curScript && curScript.getAttribute('data-app')) ||
    (/vesselcalldaily/i.test(location.hostname) ? 'BERTH_DAILY' :
      (/dailyoperationsreport/i.test(location.hostname) ? 'VESSEL_EXPORT' : 'YARD_3D'))
  ).toUpperCase();

  const IS_IN_IFRAME = (() => {
    try { return Boolean(window.parent && window.parent !== window); } catch (_) { return true; }
  })();

  const ROLE_ICON = {
    SUPER_ADMIN: '👑',
    OPS_ADMIN: '🛡️',
    SHIFT_DISPATCHER: '🎯',
    FIELD_OPERATOR: '🔧',
    VIEWER: '👁️'
  };

  let currentSession = null;
  let centralSb = null;
  let bridgeRetryTimer = null;

  function isAllowedOrigin(origin) {
    if (!origin || origin === 'null') return true;
    if (origin === HUB_ORIGIN || origin === location.origin) return true;
    if (/^https:\/\/man-hinh-hien-thi-hieu-suat(-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)) return true;
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
    return false;
  }

  function ensureSupabase(cb) {
    if (centralSb) return cb(centralSb);
    if (window.supabase && typeof window.supabase.createClient === 'function') {
      centralSb = window.supabase.createClient(CENTRAL_URL, CENTRAL_KEY);
      return cb(centralSb);
    }
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
    s.onload = () => {
      if (window.supabase && typeof window.supabase.createClient === 'function') {
        centralSb = window.supabase.createClient(CENTRAL_URL, CENTRAL_KEY);
      }
      cb(centralSb);
    };
    s.onerror = () => cb(null);
    document.head.appendChild(s);
  }

  function getCaps(sess) {
    const s = sess || currentSession || {};
    if (s.capabilities && typeof s.capabilities === 'object') {
      return {
        can_view: Boolean(s.capabilities.can_view),
        can_use_bot: Boolean(s.capabilities.can_use_bot),
        can_edit_data: Boolean(s.capabilities.can_edit_data)
      };
    }
    const perms = Array.isArray(s.permissions) ? s.permissions : [];
    const role = String(s.role_code || s.role || 'VIEWER').toUpperCase();
    const all = perms.includes('*') || role === 'SUPER_ADMIN';
    if (perms.length) {
      return {
        can_view: all || perms.includes('VIEW_OPS'),
        can_use_bot: all || perms.includes('RUN_BOT'),
        can_edit_data: all || perms.includes('EDIT_DATA') || perms.includes('EDIT_VESSEL') ||
          perms.includes('EDIT_BERTH') || perms.includes('EDIT_BENCHMARKS') || perms.includes('DELETE_SESSION')
      };
    }
    const isOps = ['SUPER_ADMIN', 'OPS_ADMIN', 'SHIFT_DISPATCHER', 'ADMIN', 'MANAGER', 'OPERATOR'].includes(role);
    return { can_view: true, can_use_bot: isOps, can_edit_data: isOps };
  }

  function injectStyles() {
    if (document.getElementById('chpUnifiedAuthCss')) return;
    if (IS_IN_IFRAME) document.body?.classList.add('in-hub-iframe');
    const st = document.createElement('style');
    st.id = 'chpUnifiedAuthCss';
    st.textContent = `
      /* ===== 1. KHÓA 3 TRỤC QUYỀN (XEM / BOT / SỬA DỮ LIỆU) ===== */
      html[data-chp-can-bot="0"] [data-perm="RUN_BOT"],
      html[data-chp-can-bot="0"] [data-chp-cap="bot"],
      html[data-chp-can-bot="0"] #btnAutoPoll,
      html[data-chp-can-bot="0"] button[onclick*="startRemoteBot"],
      html[data-chp-can-bot="0"] button[onclick*="stopRemoteBot"],
      html[data-chp-can-bot="0"] button[onclick*="OmRemoteProcessControl"],
      html[data-chp-can-bot="0"] button[onclick*="botControlModal"],
      html[data-chp-can-bot="0"] #eportCredSaveBtn {
        opacity: 0.35 !important; pointer-events: none !important; filter: grayscale(0.8);
      }
      html[data-chp-can-edit="0"] [data-perm="EDIT_DATA"],
      html[data-chp-can-edit="0"] [data-perm="EDIT_VESSEL"],
      html[data-chp-can-edit="0"] [data-perm="EDIT_BERTH"],
      html[data-chp-can-edit="0"] [data-perm="EDIT_BENCHMARKS"],
      html[data-chp-can-edit="0"] [data-perm="DELETE_SESSION"],
      html[data-chp-can-edit="0"] [data-chp-cap="edit"],
      html[data-chp-can-edit="0"] #hpBackupBtn,
      html[data-chp-can-edit="0"] #hpTrimBtn,
      html[data-chp-can-edit="0"] #hpRestoreBtn,
      html[data-chp-can-edit="0"] #page-edit-vessel button.primary,
      html[data-chp-can-edit="0"] #page-edit-vessel button[onclick*="save"],
      html[data-chp-can-edit="0"] #page-draft-setup button.primary,
      html[data-chp-can-edit="0"] button[onclick*="openQuickBerthSwapModal"],
      html[data-chp-can-edit="0"] button[onclick*="cleanAllStuckEport"],
      html[data-chp-can-edit="0"] button[onclick*="bulkDelete"],
      html[data-chp-can-edit="0"] button[onclick*="deleteCurrentVesselSession"],
      html[data-chp-can-edit="0"] button[onclick*="clearExportDataOnly"],
      html[data-chp-can-edit="0"] button[onclick*="OPS_BENCHMARKS.saveFromUI"],
      html[data-chp-can-edit="0"] button[onclick*="saveVesselSessionToCloud"],
      html[data-chp-can-edit="0"] button[onclick*="saveCraneConfigWithPin"],
      html[data-chp-can-edit="0"] button[onclick*="saveHoldConfigToCloud"],
      html[data-chp-can-edit="0"] button[onclick*="saveOffDockAndPeakConfig"] {
        opacity: 0.35 !important; pointer-events: none !important; filter: grayscale(0.8);
      }

      /* ===== 2. TỐI ƯU KẾT CẤU HIỂN THỊ APP 1 & APP 2 (1 DÒNG, CHỐNG TRÀN & CHỒNG LỚP) ===== */
      html, body { max-width: 100vw; overflow-x: hidden; }
      .hp-embed-bar, .hp-embed-title, .hp-embed-actions {
        flex-wrap: nowrap !important;
        white-space: nowrap !important;
      }
      .hp-embed-bar { overflow-x: auto; scrollbar-width: none; }
      .hp-embed-bar::-webkit-scrollbar { display: none; }

      /* Ẩn pill góc dưới khi nhúng trong iframe Hub */
      body.in-hub-iframe #chpUnifiedBadge,
      body.in-hub-iframe .chp-hdr-acct-wrap { display: none !important; }

      /* Nút tài khoản + menu sổ 🚪 Thoát / Logout trên header khi mở lẻ */
      .chp-hdr-acct-wrap {
        position: relative; display: inline-flex; align-items: center; margin-left: 6px; z-index: 950; flex-shrink: 0;
      }
      .chp-hdr-acct-btn {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 4px 10px; border-radius: 99px; cursor: pointer; white-space: nowrap;
        font: 800 11px/1.2 Inter, system-ui, sans-serif;
        background: rgba(2, 132, 199, 0.16); color: #0284c7;
        border: 1px solid rgba(56, 189, 248, 0.55);
      }
      :root[data-theme="dark"] .chp-hdr-acct-btn,
      html[data-theme="dark"] .chp-hdr-acct-btn { color: #7dd3fc; background: rgba(14, 30, 51, 0.85); }
      .chp-hdr-acct-menu {
        position: fixed; right: 10px; top: 44px; min-width: 185px; z-index: 99995;
        display: none; flex-direction: column; gap: 5px; padding: 7px;
        border-radius: 10px; background: #0e1e33; color: #e2ecf8;
        border: 1.5px solid #38bdf8; box-shadow: 0 14px 36px rgba(0,0,0,0.55);
      }
      .chp-hdr-acct-menu.open { display: flex; }
      .chp-hdr-acct-meta {
        font: 700 11px/1.35 Inter, system-ui, sans-serif; color: #94a3b8;
        padding: 2px 4px 6px; border-bottom: 1px solid rgba(56,189,248,0.22);
      }
      .chp-hdr-acct-menu button {
        width: 100%; border: 0; border-radius: 7px; padding: 7px 10px; cursor: pointer;
        text-align: left; font: 800 11.5px/1.2 Inter, system-ui, sans-serif;
        background: #dc2626; color: #fff;
      }
      .chp-hdr-acct-menu button:hover { background: #b91c1c; }

      /* Mobile responsive polish cho Vessel / Export (<= 768px) */
      @media (max-width: 768px) {
        .topbar, .hdr-time-filter, .filterbar, .toolbar { min-width: 0; max-width: 100%; }
        .filterbar input, .toolbar input[type="search"], .toolbar input[type="text"] {
          min-width: 0; flex: 1 1 130px;
        }
        .chp-hdr-acct-btn { max-width: 44vw; overflow: hidden; text-overflow: ellipsis; font-size: 10.5px; padding: 3px 8px; }
      }

      /* ===== 3. CỔNG ĐĂNG NHẬP LẺ (TÀI KHOẢN + MẬT KHẨU HUB / MÃ PIN) ===== */
      #chpStandaloneGate {
        position: fixed; inset: 0; z-index: 99999;
        background: radial-gradient(circle at 25% 20%, rgba(2,132,199,0.28), rgba(6,15,30,0.97) 68%);
        backdrop-filter: blur(10px);
        display: flex; align-items: center; justify-content: center; padding: 14px;
        font-family: Inter, system-ui, -apple-system, sans-serif; color: #e2ecf8;
      }
      #chpStandaloneGate.hidden { display: none; }
      .chp-gate-card {
        width: min(420px, 95vw); background: #0e1e33; border: 1.5px solid #38bdf8;
        border-radius: 16px; padding: 22px 20px; box-shadow: 0 28px 70px rgba(0,0,0,0.65);
      }
      .chp-gate-row { position: relative; display: flex; align-items: center; }
      .chp-gate-inp {
        width: 100%; padding: 9px 11px; border-radius: 9px; border: 1px solid #2b4c77;
        background: #07111e; color: #f1f5f9; font-size: 13.5px; outline: none; box-sizing: border-box;
      }
      .chp-gate-inp:focus { border-color: #38bdf8; box-shadow: 0 0 0 2px rgba(56,189,248,0.2); }
      .chp-gate-eye {
        position: absolute; right: 8px; border: 0; background: transparent; color: #94a3b8;
        cursor: pointer; font-size: 14px; padding: 4px 6px;
      }
      .chp-gate-eye:hover { color: #e2ecf8; }
      .chp-gate-btn {
        width: 100%; padding: 10px 14px; border-radius: 9px; border: 0; cursor: pointer;
        background: #0284c7; color: #fff; font-weight: 800; font-size: 13px;
      }
      .chp-gate-btn:hover { background: #0369a1; }
      .chp-gate-btn:disabled { opacity: 0.65; cursor: wait; }
    `;
    document.head.appendChild(st);
  }

  function findHeaderSlot() {
    return (
      document.querySelector('header.topbar .tb-mini') ||
      document.querySelector('header.topbar .head-tools') ||
      document.querySelector('header.topbar .topbar-header-left') ||
      document.querySelector('header .top-actions') ||
      document.querySelector('header .header-actions') ||
      document.querySelector('header.topbar') ||
      document.querySelector('header') ||
      null
    );
  }

  function renderHeaderAccountMenu() {
    const oldBottom = document.getElementById('chpUnifiedBadge');
    if (oldBottom) oldBottom.remove();

    let wrap = document.getElementById('chpHdrAcctWrap');
    let menu = document.getElementById('chpHdrAcctMenu');
    if (!currentSession || IS_IN_IFRAME) {
      if (wrap) wrap.remove();
      if (menu) menu.remove();
      return;
    }

    const caps = getCaps(currentSession);
    const role = currentSession.role_code || 'VIEWER';
    const tags = [caps.can_use_bot ? '🤖' : '', caps.can_edit_data ? '✏️' : ''].filter(Boolean).join('') || '👁️';

    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'chpHdrAcctWrap';
      wrap.className = 'chp-hdr-acct-wrap';
      const slot = findHeaderSlot();
      if (slot) {
        slot.appendChild(wrap);
      } else {
        wrap.style.cssText = 'position:fixed;top:8px;right:10px;z-index:9990;';
        document.body.appendChild(wrap);
      }
      document.addEventListener('pointerdown', (ev) => {
        const m = document.getElementById('chpHdrAcctMenu');
        if (m && m.classList.contains('open') && !ev.target.closest('#chpHdrAcctWrap') && !ev.target.closest('#chpHdrAcctMenu')) {
          m.classList.remove('open');
        }
      }, { passive: true });
    }

    if (!menu) {
      menu = document.createElement('div');
      menu.id = 'chpHdrAcctMenu';
      menu.className = 'chp-hdr-acct-menu';
      document.body.appendChild(menu);
    }

    wrap.innerHTML = `
      <button type="button" class="chp-hdr-acct-btn" id="chpHdrAcctBtn" title="Bấm mở menu tài khoản / Thoát">
        ${ROLE_ICON[role] || '👤'} ${currentSession.username} · ${role} [${tags}] ▾
      </button>
    `;
    menu.innerHTML = `
      <div class="chp-hdr-acct-meta">
        <b style="color:#fff;">${currentSession.full_name || currentSession.username}</b><br/>
        ${role} · ${tags}
      </div>
      <button type="button" id="chpHdrLogoutBtn">🚪 Thoát / Logout</button>
    `;

    const btn = document.getElementById('chpHdrAcctBtn');
    const out = document.getElementById('chpHdrLogoutBtn');
    if (btn && menu) {
      btn.onclick = (ev) => {
        ev.stopPropagation();
        const r = btn.getBoundingClientRect();
        menu.style.top = `${Math.round(r.bottom + 5)}px`;
        menu.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
        menu.classList.toggle('open');
      };
    }
    if (out) {
      out.onclick = () => { menu?.classList.remove('open'); clearSession(); };
    }
  }

  function syncToLegacyBridge(sess) {
    const bridge = window.CHPAuthBridge;
    if (!bridge || typeof bridge !== 'object') return false;
    let synced = false;
    try {
      if (APP_CODE === 'BERTH_DAILY' && typeof bridge.applyExternalSession === 'function') {
        bridge.applyExternalSession(sess);
        synced = true;
      } else if (APP_CODE === 'VESSEL_EXPORT' && typeof bridge.applyCentralSession === 'function') {
        bridge.applyCentralSession(sess);
        synced = true;
      } else {
        if (typeof bridge.applyExternalSession === 'function') { bridge.applyExternalSession(sess); synced = true; }
        if (typeof bridge.applyCentralSession === 'function') { bridge.applyCentralSession(sess); synced = true; }
      }
      if (!synced && typeof bridge.applySession === 'function') {
        bridge.applySession(sess);
        synced = true;
      }
      if (typeof bridge.applyRoleUI === 'function') bridge.applyRoleUI();

      if (!bridge.__unifiedCapWrapped) {
        if (typeof bridge.can === 'function') {
          const _origCan = bridge.can.bind(bridge);
          bridge.can = function (perm) {
            const p = String(perm || '').toUpperCase();
            const c = getCaps(currentSession);
            if (p === 'RUN_BOT') return c.can_use_bot;
            if (['EDIT_DATA', 'EDIT_VESSEL', 'EDIT_BERTH', 'EDIT_BENCHMARKS', 'DELETE_SESSION', 'MANAGE_EPORT'].includes(p)) {
              return c.can_edit_data;
            }
            return _origCan(perm);
          };
        }
        if (typeof bridge.hasPermission === 'function') {
          const _origHas = bridge.hasPermission.bind(bridge);
          bridge.hasPermission = function (perm) {
            const p = String(perm || '').toUpperCase();
            const c = getCaps(currentSession);
            if (p === 'RUN_BOT') return c.can_use_bot;
            if (['EDIT_DATA', 'EDIT_VESSEL', 'EDIT_BERTH', 'EDIT_BENCHMARKS', 'DELETE_SESSION', 'MANAGE_EPORT'].includes(p)) {
              return c.can_edit_data;
            }
            return _origHas(perm);
          };
        }
        bridge.__unifiedCapWrapped = true;
      }
    } catch (_) {}
    return synced;
  }

  function scheduleBridgeSync(sess) {
    if (bridgeRetryTimer) { clearInterval(bridgeRetryTimer); bridgeRetryTimer = null; }
    if (syncToLegacyBridge(sess)) return;
    let tries = 0;
    bridgeRetryTimer = setInterval(() => {
      tries += 1;
      if (!currentSession || syncToLegacyBridge(currentSession) || tries >= 25) {
        clearInterval(bridgeRetryTimer);
        bridgeRetryTimer = null;
      }
    }, 150);
  }

  function applySession(sess) {
    if (!sess || !sess.username) return false;
    if (sess.exp_ms && Number(sess.exp_ms) < Date.now()) return false;
    const allowedApps = Array.isArray(sess.allowed_apps) ? sess.allowed_apps : [];
    const isSuper = sess.role_code === 'SUPER_ADMIN' || (Array.isArray(sess.permissions) && sess.permissions.includes('*'));
    if (!isSuper && allowedApps.length && !allowedApps.includes(APP_CODE)) {
      showGate(`⛔ Tài khoản ${sess.username} chưa được cấp quyền mở phân hệ ${APP_CODE}.`);
      return false;
    }

    currentSession = {
      ...sess,
      exp_ms: Number(sess.exp_ms || (Date.now() + 8 * 3600000)),
      capabilities: getCaps(sess)
    };
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(currentSession)); } catch (_) {}

    const caps = currentSession.capabilities;
    document.documentElement.dataset.chpRole    = currentSession.role_code || 'VIEWER';
    document.documentElement.dataset.chpCanView = caps.can_view ? '1' : '0';
    document.documentElement.dataset.chpCanBot  = caps.can_use_bot ? '1' : '0';
    document.documentElement.dataset.chpCanEdit = caps.can_edit_data ? '1' : '0';

    hideGate();
    const oldGate2 = document.getElementById('appPinGateOverlay');
    if (oldGate2) {
      oldGate2.classList.remove('open');
      document.body.classList.remove('app-locked-blur');
    }

    scheduleBridgeSync(currentSession);
    renderHeaderAccountMenu();
    window.dispatchEvent(new CustomEvent('chp:auth-ready', { detail: currentSession }));
    return true;
  }

  function clearSession() {
    currentSession = null;
    if (bridgeRetryTimer) { clearInterval(bridgeRetryTimer); bridgeRetryTimer = null; }
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
    document.documentElement.dataset.chpRole    = 'VIEWER';
    document.documentElement.dataset.chpCanView = '0';
    document.documentElement.dataset.chpCanBot  = '0';
    document.documentElement.dataset.chpCanEdit = '0';
    if (window.CHPAuthBridge) {
      try {
        if (typeof window.CHPAuthBridge.clearSession === 'function') window.CHPAuthBridge.clearSession();
        else if (typeof window.CHPAuthBridge.logout === 'function') window.CHPAuthBridge.logout();
        if (typeof window.CHPAuthBridge.lockNow === 'function') window.CHPAuthBridge.lockNow('Đã đăng xuất phiên tập trung.');
        if (typeof window.CHPAuthBridge.applyRoleUI === 'function') window.CHPAuthBridge.applyRoleUI();
      } catch (_) {}
    }
    renderHeaderAccountMenu();
    window.dispatchEvent(new CustomEvent('chp:auth-logout'));
    showGate('Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại bằng Tài khoản & Mật khẩu CHP Hub.');
  }

  function ensureGate() {
    let g = document.getElementById('chpStandaloneGate');
    if (g) return g;
    g = document.createElement('div');
    g.id = 'chpStandaloneGate';
    g.className = 'hidden';
    g.innerHTML = `
      <div class="chp-gate-card">
        <div style="text-align:center;margin-bottom:14px;">
          <div style="font-size:10px;font-weight:900;letter-spacing:1.1px;color:#38bdf8;">CHP COMMAND HUB · ĐĂNG NHẬP TẬP TRUNG</div>
          <h3 style="margin:5px 0 3px;font-size:17px;color:#fff;">Xác thực Phân quyền (${APP_CODE})</h3>
          <div style="font-size:11.5px;color:#94a3b8;">Dùng chung Tài khoản + Mật khẩu (hoặc Mã PIN cá nhân) của CHP Command Hub</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:9px;">
          <input id="chpGateUser" class="chp-gate-inp" type="text" placeholder="Tài khoản Hub (VD: admin)" autocomplete="username" />
          <div class="chp-gate-row">
            <input id="chpGateSecret" class="chp-gate-inp" style="padding-right:36px;" type="password" placeholder="Mật khẩu Hub (VD: Chp@2026) hoặc Mã PIN" autocomplete="current-password" />
            <button type="button" id="chpGateEye" class="chp-gate-eye" title="Hiện / Ẩn mật khẩu">👁</button>
          </div>
          <div id="chpGateMsg" style="font-size:11.5px;color:#fca5a5;min-height:16px;text-align:center;font-weight:700;"></div>
          <button type="button" id="chpGateBtn" class="chp-gate-btn">🔐 Đăng nhập theo cấp quyền</button>
          <a href="${HUB_ORIGIN}" target="_top" style="text-align:center;font-size:11.5px;color:#7dd3fc;text-decoration:none;margin-top:4px;">🧭 Hoặc mở qua CHP Command Hub (SSO 1 lần) →</a>
        </div>
      </div>
    `;
    document.body.appendChild(g);

    const userInp = document.getElementById('chpGateUser');
    const secInp  = document.getElementById('chpGateSecret');
    const eyeBtn  = document.getElementById('chpGateEye');
    eyeBtn.onclick = () => { secInp.type = secInp.type === 'password' ? 'text' : 'password'; secInp.focus(); };

    const doLogin = () => {
      const u = (userInp.value || '').trim();
      const rawSecret = secInp.value || '';
      const trimmed = rawSecret.trim();
      const msg = document.getElementById('chpGateMsg');
      const btn = document.getElementById('chpGateBtn');
      if (!u || !trimmed) { msg.textContent = 'Vui lòng nhập đủ Tài khoản và Mật khẩu (hoặc PIN).'; return; }
      btn.disabled = true; btn.textContent = '⏳ Đang xác thực...'; msg.textContent = '';

      ensureSupabase(async (sb) => {
        try {
          if (!sb) throw new Error('Không tải được thư viện Supabase.');
          let res = await sb.rpc('auth_login_user', {
            p_username: u, p_password: rawSecret, p_app_code: APP_CODE
          });
          if ((res.error || !res.data || !res.data.ok) && /^[0-9]{4,12}$/.test(trimmed)) {
            const resPin = await sb.rpc('auth_login_with_pin', {
              p_username: u, p_pin: trimmed, p_app_code: APP_CODE
            });
            if (!resPin.error && resPin.data && resPin.data.ok && resPin.data.session) {
              res = resPin;
            }
          }
          if (res.error || !res.data || !res.data.ok || !res.data.session) {
            throw new Error(res.data?.message || res.error?.message || 'Sai tài khoản hoặc mật khẩu/PIN.');
          }
          secInp.value = '';
          applySession(res.data.session);
        } catch (e) {
          msg.textContent = '❌ ' + e.message;
        } finally {
          btn.disabled = false; btn.textContent = '🔐 Đăng nhập theo cấp quyền';
        }
      });
    };
    document.getElementById('chpGateBtn').onclick = doLogin;
    userInp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        if (!secInp.value) secInp.focus();
        else doLogin();
      }
    });
    secInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
    return g;
  }

  function showGate(msg) {
    const g = ensureGate();
    g.classList.remove('hidden');
    if (msg) {
      const el = document.getElementById('chpGateMsg');
      if (el) el.textContent = msg;
    }
  }
  function hideGate() {
    const g = document.getElementById('chpStandaloneGate');
    if (g) g.classList.add('hidden');
  }

  async function verifyPin(actionCode, requiredPerm, rawPin) {
    if (!currentSession) return { ok: false, message: 'Chưa đăng nhập.' };
    const caps = getCaps(currentSession);
    if (requiredPerm === 'RUN_BOT' && !caps.can_use_bot) {
      return { ok: false, message: '⛔ Tài khoản không có quyền Dùng Bot.' };
    }
    if (['EDIT_DATA', 'EDIT_VESSEL', 'EDIT_BERTH', 'EDIT_BENCHMARKS', 'DELETE_SESSION'].includes(requiredPerm) && !caps.can_edit_data) {
      return { ok: false, message: '⛔ Tài khoản không có quyền Can thiệp dữ liệu.' };
    }
    const pin = rawPin || prompt(`Nhập mã PIN cá nhân của [${currentSession.username}] cho thao tác [${actionCode}]:`);
    if (!pin) return { ok: false, cancelled: true, message: 'Đã hủy.' };

    return new Promise((resolve) => {
      ensureSupabase(async (sb) => {
        if (!sb) return resolve({ ok: false, message: 'Lỗi kết nối Supabase Auth.' });
        try {
          let res = await sb.rpc('auth_verify_action_pin', {
            p_username: currentSession.username,
            p_pin: String(pin).trim(),
            p_action_code: `${APP_CODE}:${actionCode}`,
            p_app_code: APP_CODE,
            p_required_perm: requiredPerm || null
          });
          if (res.error && /Could not find the function/i.test(res.error.message || '')) {
            res = await sb.rpc('auth_verify_action_pin', {
              p_username: currentSession.username,
              p_pin: String(pin).trim(),
              p_action_code: `${APP_CODE}:${actionCode}`
            });
          }
          if (res.error || !res.data || !res.data.ok) {
            return resolve({ ok: false, message: res.data?.message || res.error?.message || 'Mã PIN không đúng.' });
          }
          resolve({ ok: true, role: currentSession.role_code, actor: `${currentSession.username}(${currentSession.role_code})` });
        } catch (e) {
          resolve({ ok: false, message: e.message });
        }
      });
    });
  }

  // ===== 4. TỐI ƯU MOBILE DRAWER & AUTO-RESIZE CANVAS 2D/3D (CHỐNG TRẮNG KHUNG / CHỒNG LỚP) =====
  function setupResponsiveHelpers() {
    document.addEventListener('click', (ev) => {
      if (window.innerWidth > 900) return;
      const item = ev.target.closest('.side-nav button, .side-nav a, .nav-drawer button, .nav-drawer a, .drawer a, .sidebar button, .sidebar a');
      if (!item) return;
      document.body.classList.remove('mob-open', 'side-open', 'nav-open', 'menu-open', 'mob-nav-open');
      document.querySelectorAll('.side-nav.open, .nav-drawer.open, .drawer.open, .mobile-menu.open, .sidebar.open').forEach((el) => {
        el.classList.remove('open');
      });
      setTimeout(() => window.dispatchEvent(new Event('resize')), 180);
    }, true);

    const triggerCanvasSync = () => {
      window.dispatchEvent(new Event('resize'));
      if (window.Scene3D && typeof window.Scene3D.resize === 'function') {
        try { window.Scene3D.resize(); } catch (_) {}
      }
      if (window.Map2D && typeof window.Map2D.resize === 'function') {
        try { window.Map2D.resize(); } catch (_) {}
      }
    };
    window.addEventListener('orientationchange', () => setTimeout(triggerCanvasSync, 200));
    if (typeof ResizeObserver !== 'undefined') {
      let roTimer = null;
      const ro = new ResizeObserver(() => {
        clearTimeout(roTimer);
        roTimer = setTimeout(triggerCanvasSync, 140);
      });
      const target = document.querySelector('.main-pane') || document.body;
      if (target) ro.observe(target);
    }
  }

  window.addEventListener('message', (ev) => {
    const d = ev && ev.data;
    if (!d || typeof d !== 'object' || !isAllowedOrigin(ev.origin)) return;
    if (d.type === 'CHP_AUTH_SYNC' || d.type === 'PORTAL_AUTH_SYNC') {
      const s = d.session || d.user || null;
      if (s && d.capabilities) s.capabilities = d.capabilities;
      const ok = applySession(s);
      if (ev.source && typeof ev.source.postMessage === 'function') {
        const ackTarget = ev.origin === 'null' ? '*' : ev.origin;
        ev.source.postMessage({ type: 'CHP_AUTH_ACK', app: APP_CODE, ok, role: currentSession?.role_code || 'VIEWER' }, ackTarget);
        if (APP_CODE === 'BERTH_DAILY') {
          ev.source.postMessage({ type: 'VESSEL_DAILY_AUTH_ACK', ok, role: currentSession?.role_code || 'VIEWER' }, ackTarget);
        }
      }
    } else if (d.type === 'CHP_AUTH_LOGOUT' || d.type === 'PORTAL_LOGOUT') {
      clearSession();
    }
  });

  window.addEventListener('storage', (ev) => {
    if (ev.key === SESSION_KEY) {
      if (!ev.newValue) clearSession();
      else { try { applySession(JSON.parse(ev.newValue)); } catch (_) {} }
    }
  });

  // Boot
  injectStyles();
  setupResponsiveHelpers();

  let booted = false;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) booted = applySession(JSON.parse(raw));
  } catch (_) {}

  window.addEventListener('DOMContentLoaded', () => {
    if (IS_IN_IFRAME) document.body?.classList.add('in-hub-iframe');
    if (currentSession) {
      syncToLegacyBridge(currentSession);
      renderHeaderAccountMenu();
    }
  });

  if (IS_IN_IFRAME) {
    try {
      window.parent.postMessage({ type: 'CHP_APP_READY', app: APP_CODE }, '*');
      if (APP_CODE === 'BERTH_DAILY') window.parent.postMessage({ type: 'VESSEL_DAILY_READY', version: '4.7.0' }, '*');
    } catch (_) {}
    setTimeout(() => { if (!currentSession) showGate(); }, 2500);
  } else if (!booted) {
    showGate();
  }

  window.CHPUnifiedAuth = {
    APP_CODE,
    getSession: () => currentSession,
    getCapabilities: () => getCaps(currentSession),
    canView: () => getCaps(currentSession).can_view,
    canUseBot: () => getCaps(currentSession).can_use_bot,
    canEditData: () => getCaps(currentSession).can_edit_data,
    syncHostBridge: () => (currentSession ? syncToLegacyBridge(currentSession) : false),
    verifyPin,
    logout: clearSession
  };
})();
