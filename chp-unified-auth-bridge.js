/**
 * ============================================================================
 * chp-unified-auth-bridge.js (v2.2.0)
 * CẦU NỐI SSO TẬP TRUNG · ĐỒNG BỘ APP 1 · APP 2 · YARD APP 3 · CHP COMMAND HUB v19.22
 * ============================================================================
 * Nhúng 1 dòng trước thẻ </body> trên:
 *   - App 1 (Lịch tàu & Cầu bến):       <script src="/chp-unified-auth-bridge.js" data-app="BERTH_DAILY"></script>
 *   - App 2 (Điều độ Hàng Xuất v2.63):  <script src="/chp-unified-auth-bridge.js" data-app="VESSEL_EXPORT"></script>
 *   - App 3 (Yard Monitoring v15.19):   (đã tích hợp sẵn PORTAL_AUTH_SYNC, tương thích 100%)
 *
 * Nâng cấp v2.2.0:
 *   1. Điều khiển Bot theo phiên Hub KHÔNG CẦN NHẬP PIN: mọi tài khoản có quyền
 *      RUN_BOT (SUPER_ADMIN / OPS_ADMIN / SHIFT_DISPATCHER) đang đăng nhập Hub đều
 *      thao tác Bot trực tiếp trên Hub & App 1 / App 2 / Yard App 3 mà không bị hỏi PIN.
 *   2. Bổ sung đầy đủ hàm mà App 1 (index-v4) & App 2 gọi: isViewer(), isAdmin(),
 *      canViewDetail(), canExportExcel(), getYardBotToken(), syncHostBridge().
 *   3. Đồng bộ chuẩn chế độ Tham quan công khai (PIN 6868 -> VIEWER, khóa chi tiết & Excel)
 *      và chế độ đăng nhập lẻ bằng TK/MK Hub hoặc PIN cá nhân.
 *   4. Tự động bọc CHPAuthBridge.verifyActionPin để lệnh Bot từ App 1/2 không bị hỏi lại PIN.
 * ============================================================================
 */
(function () {
  'use strict';
  if (window.__CHP_UNIFIED_AUTH_LOADED) return;
  window.__CHP_UNIFIED_AUTH_LOADED = true;

  const VERSION     = '2.2.0';
  const HUB_ORIGIN  = 'https://man-hinh-hien-thi-hieu-suat.vercel.app';
  const CENTRAL_URL = 'https://tncacmmosygygbplwobr.supabase.co';
  const CENTRAL_KEY = 'sb_publishable_sIaJPsZCE_1GNMZJF7DfLQ_7Vbg3gsL';
  const SESSION_KEY = 'chp_central_auth_session_v1';
  const PUBLIC_VIEWER_PIN = '6868';

  const curScript = document.currentScript;
  const APP_CODE = (
    (curScript && curScript.getAttribute('data-app')) ||
    (/vesselcalldaily/i.test(location.hostname) ? 'BERTH_DAILY' :
      (/dailyoperationsreport/i.test(location.hostname) ? 'VESSEL_EXPORT' : 'YARD_3D'))
  ).toUpperCase();

  const ROLE_ICON = {
    SUPER_ADMIN: '👑',
    OPS_ADMIN: '🛡️',
    SHIFT_DISPATCHER: '🎯',
    FIELD_OPERATOR: '🔧',
    VIEWER: '👁️'
  };

  let currentSession = null;
  let centralSb = null;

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

  function isViewerSession(sess = currentSession) {
    if (!sess || typeof sess !== 'object') return false;
    const role = String(sess.role_code || sess.role || 'VIEWER').toUpperCase();
    const mode = String(sess.auth_mode || '').toUpperCase();
    const uname = String(sess.username || '').toLowerCase();
    return role === 'VIEWER' || mode === 'PIN_VIEWER' || uname === 'pin_viewer';
  }

  function isAdminSession(sess = currentSession) {
    if (!sess || typeof sess !== 'object' || isViewerSession(sess)) return false;
    const role = String(sess.role_code || sess.role || '').toUpperCase();
    const perms = Array.isArray(sess.permissions) ? sess.permissions : [];
    return perms.includes('*') || ['SUPER_ADMIN', 'OPS_ADMIN', 'ADMIN'].includes(role);
  }

  function getCaps(sess = currentSession) {
    const s = sess || {};
    const viewerLocked = isViewerSession(s);
    if (s.capabilities && typeof s.capabilities === 'object') {
      return {
        can_view: Boolean(s.capabilities.can_view),
        can_view_detail: !viewerLocked && (s.capabilities.can_view_detail !== false),
        can_export_excel: !viewerLocked && (s.capabilities.can_export_excel !== false),
        can_use_bot: !viewerLocked && Boolean(s.capabilities.can_use_bot),
        can_edit_data: !viewerLocked && Boolean(s.capabilities.can_edit_data)
      };
    }
    const perms = Array.isArray(s.permissions) ? s.permissions : [];
    const role = String(s.role_code || s.role || 'VIEWER').toUpperCase();
    const all = !viewerLocked && (perms.includes('*') || role === 'SUPER_ADMIN');
    if (perms.length) {
      return {
        can_view: all || perms.includes('VIEW_OPS'),
        can_view_detail: !viewerLocked,
        can_export_excel: !viewerLocked && (all || perms.includes('EXPORT_EXCEL')),
        can_use_bot: !viewerLocked && (all || perms.includes('RUN_BOT')),
        can_edit_data: !viewerLocked && (all || perms.includes('EDIT_DATA') || perms.includes('EDIT_VESSEL') ||
          perms.includes('EDIT_BERTH') || perms.includes('EDIT_BENCHMARKS') || perms.includes('DELETE_SESSION'))
      };
    }
    const isOps = !viewerLocked && ['SUPER_ADMIN', 'OPS_ADMIN', 'SHIFT_DISPATCHER', 'ADMIN', 'MANAGER', 'OPERATOR'].includes(role);
    return {
      can_view: true,
      can_view_detail: !viewerLocked,
      can_export_excel: !viewerLocked,
      can_use_bot: isOps,
      can_edit_data: isOps
    };
  }

  function getYardBotToken(sess = currentSession) {
    if (!sess || isViewerSession(sess)) return '';
    const caps = getCaps(sess);
    if (!caps.can_use_bot) return '';
    const uname = String(sess.username || '').trim();
    if (!uname) return '';
    const role = String(sess.role_code || sess.role || '').toUpperCase();
    if (['SUPER_ADMIN', 'OPS_ADMIN', 'SHIFT_DISPATCHER', 'ADMIN', 'MANAGER', 'OPERATOR'].includes(role) || isAdminSession(sess)) {
      return `ADMIN_SSO:${role || 'SUPER_ADMIN'}:${uname}`;
    }
    return '';
  }

  function isBotOperation(actionCode, requiredPerm) {
    const p = String(requiredPerm || '').trim().toUpperCase();
    if (p === 'RUN_BOT') return true;
    const a = String(actionCode || '').trim().toUpperCase();
    return /^(RUN_BOT|BOT_|START_BOT|STOP_BOT|RESTART_OM|RESTART_BOT|RESTART_BOTH|KILL_OM|UNLOCK_LOGIN_GUARD|UNLOCK_EPORT_GUARD|RUN_ONCE|PAUSE|RESUME|ARCHIVE_NOW|STOP_OM|START_LOGIN|RUN_EPORT|RUN_CANGVU|RUN_TIDE|RUN_CSKH|BACKFILL_CANGVU|SYNC_HISTORY|FLEET_)/.test(a);
  }

  function injectStyles() {
    if (document.getElementById('chpUnifiedAuthCss')) return;
    const st = document.createElement('style');
    st.id = 'chpUnifiedAuthCss';
    st.textContent = `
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
      #chpStandaloneGate {
        position: fixed; inset: 0; z-index: 99999;
        background: radial-gradient(circle at 25% 20%, rgba(2,132,199,0.28), rgba(6,15,30,0.97) 68%);
        display: flex; align-items: center; justify-content: center; padding: 14px;
        font-family: Inter, system-ui, -apple-system, sans-serif; color: #e2ecf8;
      }
      #chpStandaloneGate.hidden { display: none; }
      .chp-gate-card {
        width: min(420px, 95vw); background: #0e1e33; border: 1.5px solid #38bdf8;
        border-radius: 16px; padding: 22px 20px; box-shadow: 0 28px 70px rgba(0,0,0,0.65);
      }
      .chp-gate-inp {
        width: 100%; padding: 9px 11px; border-radius: 9px; border: 1px solid #2b4c77;
        background: #07111e; color: #f1f5f9; font-size: 13.5px; outline: none; box-sizing: border-box;
      }
      .chp-gate-inp:focus { border-color: #38bdf8; }
      .chp-gate-btn {
        width: 100%; padding: 10px 14px; border-radius: 9px; border: 0; cursor: pointer;
        background: #0284c7; color: #fff; font-weight: 800; font-size: 13px;
      }
      .chp-gate-btn:hover { background: #0369a1; }
      .chp-gate-btn.ghost {
        background: transparent; border: 1px dashed #38bdf8; color: #7dd3fc; font-size: 12px; padding: 8px 12px;
      }
      #chpUnifiedBadge {
        position: fixed; right: 12px; bottom: 12px; z-index: 9998;
        display: inline-flex; align-items: center; gap: 6px;
        padding: 4px 10px; border-radius: 99px; font: 700 11px/1.2 Inter, system-ui, sans-serif;
        background: rgba(11, 25, 48, 0.9); color: #e0f2fe;
        border: 1px solid rgba(56, 189, 248, 0.55); box-shadow: 0 6px 18px rgba(0,0,0,0.35);
      }
      #chpUnifiedBadge button {
        border: 0; background: rgba(239,68,68,0.22); color: #fca5a5;
        border-radius: 99px; padding: 2px 7px; font-size: 10px; font-weight: 800; cursor: pointer;
      }
    `;
    document.head.appendChild(st);
  }

  function renderUnifiedBadge() {
    let el = document.getElementById('chpUnifiedBadge');
    if (!currentSession || (window.parent && window.parent !== window)) {
      if (el) el.remove();
      return;
    }
    if (!el) {
      el = document.createElement('div');
      el.id = 'chpUnifiedBadge';
      document.body.appendChild(el);
    }
    const caps = getCaps(currentSession);
    const role = currentSession.role_code || 'VIEWER';
    const tags = [caps.can_use_bot ? '🤖' : '', caps.can_edit_data ? '✏️' : ''].filter(Boolean).join('') || '👁️';
    el.innerHTML = `<span>${ROLE_ICON[role] || '👤'} ${currentSession.username} • ${role} [${tags}]</span><button type="button" id="chpUnifiedLogoutBtn">Thoát</button>`;
    const outBtn = document.getElementById('chpUnifiedLogoutBtn');
    if (outBtn) outBtn.onclick = () => clearSession();
  }

  function syncToLegacyBridge(sess) {
    const bridge = window.CHPAuthBridge;
    if (!bridge || typeof bridge !== 'object') return;
    try {
      if (APP_CODE === 'BERTH_DAILY' && typeof bridge.applyExternalSession === 'function') {
        bridge.applyExternalSession(sess);
      } else if (APP_CODE === 'VESSEL_EXPORT' && typeof bridge.applyCentralSession === 'function') {
        bridge.applyCentralSession(sess);
      } else if (typeof bridge.applyCentralSession === 'function') {
        bridge.applyCentralSession(sess);
      } else if (typeof bridge.applyExternalSession === 'function') {
        bridge.applyExternalSession(sess);
      } else if (typeof bridge.applySession === 'function') {
        bridge.applySession(sess);
      }
      if (typeof bridge.applyRoleUI === 'function') bridge.applyRoleUI();

      if (!bridge.__unifiedCapWrapped) {
        if (typeof bridge.can === 'function') {
          const _origCan = bridge.can.bind(bridge);
          bridge.can = function (perm) {
            const p = String(perm || '').toUpperCase();
            const c = getCaps(currentSession);
            if (p === 'RUN_BOT') return c.can_use_bot;
            if (p === 'EXPORT_EXCEL') return c.can_export_excel;
            if (p === 'VIEW_DETAIL') return c.can_view_detail;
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
            if (p === 'EXPORT_EXCEL') return c.can_export_excel;
            if (p === 'VIEW_DETAIL') return c.can_view_detail;
            if (['EDIT_DATA', 'EDIT_VESSEL', 'EDIT_BERTH', 'EDIT_BENCHMARKS', 'DELETE_SESSION', 'MANAGE_EPORT'].includes(p)) {
              return c.can_edit_data;
            }
            return _origHas(perm);
          };
        }
        // Tự động bỏ hỏi PIN cho thao tác Bot khi phiên Hub đã có quyền RUN_BOT
        if (typeof bridge.verifyActionPin === 'function') {
          const _origVerify = bridge.verifyActionPin.bind(bridge);
          bridge.verifyActionPin = async function (pin, actionCode) {
            if (currentSession && !isViewerSession(currentSession) && getCaps(currentSession).can_use_bot && isBotOperation(actionCode, actionCode)) {
              return { ok: true, bypassPin: true, role: currentSession.role_code, actor: `${currentSession.username}(${currentSession.role_code})` };
            }
            return await _origVerify(pin, actionCode);
          };
        }
        bridge.__unifiedCapWrapped = true;
      }

      if (window.HPSettingsAdminGate && typeof window.HPSettingsAdminGate.sync === 'function') {
        window.HPSettingsAdminGate.sync();
      }
    } catch (_) {}
  }

  function applySession(sess) {
    if (!sess || !sess.username) return false;
    if (sess.exp_ms && Number(sess.exp_ms) < Date.now()) return false;
    const viewer = isViewerSession(sess);
    const allowedApps = Array.isArray(sess.allowed_apps) ? sess.allowed_apps : [];
    const isSuper = !viewer && (sess.role_code === 'SUPER_ADMIN' || (Array.isArray(sess.permissions) && sess.permissions.includes('*')));
    if (!viewer && !isSuper && allowedApps.length && !allowedApps.includes(APP_CODE)) {
      showGate(`⛔ Tài khoản ${sess.username} chưa được cấp quyền mở phân hệ ${APP_CODE}.`);
      return false;
    }

    const caps = getCaps(sess);
    currentSession = {
      ...sess,
      exp_ms: Number(sess.exp_ms || (Date.now() + 8 * 3600000)),
      capabilities: caps
    };
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(currentSession)); } catch (_) {}

    document.documentElement.dataset.chpRole    = viewer ? 'VIEWER' : (currentSession.role_code || 'VIEWER');
    document.documentElement.dataset.chpCanView = caps.can_view ? '1' : '0';
    document.documentElement.dataset.chpCanBot  = caps.can_use_bot ? '1' : '0';
    document.documentElement.dataset.chpCanEdit = caps.can_edit_data ? '1' : '0';
    if (document.body) {
      document.body.classList.toggle('role-viewer', viewer);
    }

    hideGate();
    const oldGate2 = document.getElementById('appPinGateOverlay');
    if (oldGate2) {
      oldGate2.classList.remove('open');
      if (document.body) document.body.classList.remove('app-locked-blur');
    }

    syncToLegacyBridge(currentSession);
    renderUnifiedBadge();
    window.dispatchEvent(new CustomEvent('chp:auth-ready', { detail: currentSession }));
    return true;
  }

  function createPublicViewerSession() {
    return {
      username: 'pin_viewer',
      full_name: 'Khách tham quan (Chỉ xem)',
      department: 'Chế độ Tham quan Công khai',
      role_code: 'VIEWER',
      auth_mode: 'PIN_VIEWER',
      permissions: ['VIEW_OPS'],
      allowed_apps: ['BERTH_DAILY', 'VESSEL_EXPORT', 'YARD_3D'],
      allowed_bots: [],
      capabilities: {
        can_view: true,
        can_view_detail: false,
        can_export_excel: false,
        can_use_bot: false,
        can_edit_data: false
      },
      exp_ms: Date.now() + 8 * 3600000
    };
  }

  function clearSession() {
    currentSession = null;
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
    document.documentElement.dataset.chpRole = 'VIEWER';
    document.documentElement.dataset.chpCanView = '0';
    document.documentElement.dataset.chpCanBot = '0';
    document.documentElement.dataset.chpCanEdit = '0';
    if (document.body) document.body.classList.remove('role-viewer');
    if (window.CHPAuthBridge) {
      try {
        if (typeof window.CHPAuthBridge.clearSession === 'function') window.CHPAuthBridge.clearSession();
        if (typeof window.CHPAuthBridge.lockNow === 'function') window.CHPAuthBridge.lockNow('Đã đăng xuất phiên tập trung.');
      } catch (_) {}
    }
    renderUnifiedBadge();
    showGate('Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại bằng Tài khoản & Mật khẩu CHP Hub (hoặc PIN 6868 để tham quan).');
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
          <div style="font-size:10px;font-weight:900;letter-spacing:1.1px;color:#38bdf8;">CHP COMMAND HUB · ĐĂNG NHẬP CHUNG SSO</div>
          <h3 style="margin:5px 0 3px;font-size:17px;color:#fff;">Xác thực Phân quyền (${APP_CODE})</h3>
          <div style="font-size:11.5px;color:#94a3b8;">Dùng Tài khoản + Mật khẩu Hub (hoặc để trống Tài khoản &amp; gõ <b>6868</b> để tham quan)</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:9px;">
          <input id="chpGateUser" class="chp-gate-inp" type="text" placeholder="Tài khoản Hub (trống = tham quan PIN 6868)" autocomplete="username" />
          <input id="chpGateSecret" class="chp-gate-inp" type="password" placeholder="Mật khẩu Hub / Mã PIN cá nhân / 6868" autocomplete="current-password" />
          <div id="chpGateMsg" style="font-size:11.5px;color:#fca5a5;min-height:16px;text-align:center;font-weight:700;"></div>
          <button type="button" id="chpGateBtn" class="chp-gate-btn">🔐 Đăng nhập theo cấp quyền</button>
          <button type="button" id="chpGateTourBtn" class="chp-gate-btn ghost">👁️ Vào tham quan công khai (PIN 6868)</button>
          <a href="${HUB_ORIGIN}" target="_top" style="text-align:center;font-size:11.5px;color:#7dd3fc;text-decoration:none;margin-top:2px;">🧭 Hoặc mở qua CHP Command Hub (SSO 1 lần) →</a>
        </div>
      </div>
    `;
    document.body.appendChild(g);

    const doLogin = () => {
      const u = (document.getElementById('chpGateUser').value || '').trim();
      const secret = (document.getElementById('chpGateSecret').value || '').trim();
      const msg = document.getElementById('chpGateMsg');
      const btn = document.getElementById('chpGateBtn');

      if (!u && secret === PUBLIC_VIEWER_PIN) {
        document.getElementById('chpGateSecret').value = '';
        applySession(createPublicViewerSession());
        return;
      }
      if (!u || !secret) {
        msg.textContent = 'Nhập Tài khoản + Mật khẩu Hub (hoặc để trống Tài khoản & nhập 6868 để tham quan).';
        return;
      }
      btn.disabled = true; btn.textContent = '⏳ Đang xác thực...'; msg.textContent = '';

      ensureSupabase(async (sb) => {
        try {
          if (!sb) throw new Error('Không tải được thư viện Supabase.');
          let res = await sb.rpc('auth_login_user', {
            p_username: u, p_password: secret, p_app_code: APP_CODE
          });
          if ((res.error || !res.data || !res.data.ok) && /^[0-9]{4,12}$/.test(secret)) {
            const resPin = await sb.rpc('auth_login_with_pin', {
              p_username: u, p_pin: secret, p_app_code: APP_CODE
            });
            if (!resPin.error && resPin.data && resPin.data.ok && resPin.data.session) {
              res = resPin;
            }
          }
          if (res.error || !res.data || !res.data.ok || !res.data.session) {
            throw new Error(res.data?.message || res.error?.message || 'Sai tài khoản hoặc mật khẩu/PIN.');
          }
          document.getElementById('chpGateSecret').value = '';
          applySession(res.data.session);
        } catch (e) {
          msg.textContent = '❌ ' + e.message;
        } finally {
          btn.disabled = false; btn.textContent = '🔐 Đăng nhập theo cấp quyền';
        }
      });
    };
    document.getElementById('chpGateBtn').onclick = doLogin;
    document.getElementById('chpGateTourBtn').onclick = () => applySession(createPublicViewerSession());
    document.getElementById('chpGateUser').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const sEl = document.getElementById('chpGateSecret');
        if (sEl && !sEl.value.trim()) sEl.focus();
        else doLogin();
      }
    });
    document.getElementById('chpGateSecret').addEventListener('keydown', (e) => { if (e.key === 'Enter') doLogin(); });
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
    if (isViewerSession(currentSession)) {
      return { ok: false, message: '⛔ Chế độ Tham quan (VIEWER) không có quyền thực hiện thao tác này.' };
    }
    const caps = getCaps(currentSession);
    const botOp = isBotOperation(actionCode, requiredPerm);
    if (botOp) {
      if (!caps.can_use_bot) {
        return { ok: false, message: '⛔ Tài khoản không có quyền Dùng Bot.' };
      }
      // Đồng bộ theo phiên CHP Command Hub: tài khoản đã xác thực & có quyền RUN_BOT dùng Bot trực tiếp KHÔNG CẦN PIN
      return {
        ok: true,
        bypassPin: true,
        role: currentSession.role_code,
        actor: `${currentSession.username}(${currentSession.role_code})`
      };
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

  window.addEventListener('message', (ev) => {
    const d = ev && ev.data;
    if (!d || typeof d !== 'object' || !isAllowedOrigin(ev.origin)) return;
    if (d.type === 'CHP_AUTH_SYNC' || d.type === 'PORTAL_AUTH_SYNC') {
      const s = d.session || d.user || null;
      if (s && d.capabilities) s.capabilities = d.capabilities;
      const ok = applySession(s);
      if (ev.source && typeof ev.source.postMessage === 'function') {
        const ackTarget = ev.origin === 'null' ? '*' : ev.origin;
        const role = currentSession?.role_code || 'VIEWER';
        ev.source.postMessage({ type: 'CHP_AUTH_ACK', app: APP_CODE, ok, role }, ackTarget);
        if (APP_CODE === 'BERTH_DAILY') {
          ev.source.postMessage({ type: 'VESSEL_DAILY_AUTH_ACK', ok, role }, ackTarget);
        } else if (APP_CODE === 'YARD_3D') {
          ev.source.postMessage({ type: 'YARD_AUTH_ACK', ok, role }, ackTarget);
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

  injectStyles();
  let booted = false;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) booted = applySession(JSON.parse(raw));
  } catch (_) {}

  if (window.parent && window.parent !== window) {
    try {
      window.parent.postMessage({ type: 'CHP_APP_READY', app: APP_CODE, version: VERSION }, '*');
      if (APP_CODE === 'BERTH_DAILY') window.parent.postMessage({ type: 'VESSEL_DAILY_READY', version: '4.7.0' }, '*');
      if (APP_CODE === 'YARD_3D') window.parent.postMessage({ type: 'YARD_APP_READY', version: '15.19' }, '*');
    } catch (_) {}
    setTimeout(() => { if (!currentSession) showGate(); }, 2600);
  } else if (!booted) {
    showGate();
  }

  window.CHPUnifiedAuth = {
    VERSION,
    APP_CODE,
    getSession: () => currentSession,
    getCapabilities: () => getCaps(currentSession),
    isViewer: () => isViewerSession(currentSession),
    isAdmin: () => isAdminSession(currentSession),
    canView: () => getCaps(currentSession).can_view,
    canViewDetail: () => getCaps(currentSession).can_view_detail,
    canExportExcel: () => getCaps(currentSession).can_export_excel,
    canUseBot: () => getCaps(currentSession).can_use_bot,
    canEditData: () => getCaps(currentSession).can_edit_data,
    getYardBotToken: () => getYardBotToken(currentSession),
    syncHostBridge: () => {
      try {
        const raw = localStorage.getItem(SESSION_KEY);
        if (raw) applySession(JSON.parse(raw));
        else if (currentSession) syncToLegacyBridge(currentSession);
      } catch (_) {}
    },
    verifyPin,
    logout: clearSession
  };
})();
