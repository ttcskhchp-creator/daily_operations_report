/**
 * ============================================================================
 * chp-unified-auth-bridge.js (v2.3.0)
 * CẦU NỐI SSO TẬP TRUNG · ĐỒNG BỘ APP 1 · APP 2 · YARD APP 3 · APP NỘI BỘ · CHP COMMAND HUB
 * ============================================================================
 * Nhúng 1 dòng trước thẻ </body> trên các phân hệ:
 *   - App 1 (Lịch tàu & Cầu bến):       <script src="/chp-unified-auth-bridge.js" data-app="BERTH_DAILY"></script>
 *   - App 2 (Điều độ Hàng Xuất):        <script src="/chp-unified-auth-bridge.js" data-app="VESSEL_EXPORT"></script>
 *   - App 3 (Yard Monitoring):          <script src="/chp-unified-auth-bridge.js" data-app="YARD_3D"></script>
 *   - Nội bộ 1 (Báo cáo CSKH 24/7):     <script src="/chp-unified-auth-bridge.js" data-app="CSKH_PORTAL"></script>
 *   - Nội bộ 2 (Báo cáo Tháng):         <script src="/chp-unified-auth-bridge.js" data-app="MONTHLY_REPORT"></script>
 *
 * Nâng cấp v2.3.0 (vá 6 điểm từ v2.2.1):
 *   1. Chặt Origin (chống giả mạo postMessage): Chặn origin === 'null' khi chạy trên HTTP/HTTPS
 *      (chỉ cho phép khi mở file:// nội bộ); khóa targetOrigin khi phản hồi về Hub.
 *   2. Xác thực PIN an toàn (KHÔNG dùng window.prompt lộ chữ thường):
 *      - Đang nhúng trong iframe Hub -> ủy quyền CHP_PIN_VERIFY_REQ để dùng modal PIN ẩn của Hub.
 *      - Mở độc lập -> bật modal nhập PIN ẩn (type="password", inputmode="numeric") tích hợp sẵn.
 *      - Thao tác Bot của tài khoản có quyền RUN_BOT vẫn bypass PIN trực tiếp theo phiên Hub.
 *   3. Siết chặt phân quyền VIEWER: bổ sung data-chp-can-detail / data-chp-can-export & CSS khóa
 *      nhóm nút Xuất Excel / Chi tiết khi chế độ Tham quan PIN 6868 đang bật.
 *   4. Hỗ trợ phân hệ Nội bộ (CSKH_PORTAL · MONTHLY_REPORT): tự nhận diện hostname, ẩn & chặn
 *      tuyệt đối chế độ Tham quan (PIN 6868 / VIEWER).
 *   5. Chống nháy màn hình khóa & race condition: gửi CHP_APP_READY nhiều nhịp (0/500/1400/2600ms),
 *      nâng ngưỡng chờ iframe lên 4200ms, tự bọc lại CHPAuthBridge sau DOMContentLoaded/load,
 *      và tự kiểm tra hết hạn phiên (exp_ms) định kỳ mỗi 60s.
 *   6. Dọn sạch toàn bộ tham chiếu ePort cũ đã gỡ khỏi hệ thống Vessel & Bot Suite v5.29.
 * ============================================================================
 */
(function () {
  'use strict';
  if (window.__CHP_UNIFIED_AUTH_LOADED) return;
  window.__CHP_UNIFIED_AUTH_LOADED = true;

  const VERSION = '2.4.0';
  const HUB_ORIGIN = 'https://man-hinh-hien-thi-hieu-suat.vercel.app';
  const CENTRAL_URL = 'https://tncacmmosygygbplwobr.supabase.co';
  const CENTRAL_KEY = 'sb_publishable_sIaJPsZCE_1GNMZJF7DfLQ_7Vbg3gsL';
  const SESSION_KEY = 'chp_central_auth_session_v1';
  const PUBLIC_VIEWER_PIN = '6868';
  const INTERNAL_APPS = new Set(['CSKH_PORTAL', 'MONTHLY_REPORT']);

  const curScript = document.currentScript;
  function detectAppCode() {
    const attr = curScript && curScript.getAttribute('data-app');
    if (attr && attr.trim()) return attr.trim().toUpperCase();
    const h = String(location.hostname || '').toLowerCase();
    if (/vesselcalldaily/.test(h)) return 'BERTH_DAILY';
    if (/dailyoperationsreport/.test(h)) return 'VESSEL_EXPORT';
    if (/cskh247/.test(h)) return 'CSKH_PORTAL';
    if (/reportofmonth/.test(h)) return 'MONTHLY_REPORT';
    return 'YARD_3D';
  }

  const APP_CODE = detectAppCode();
  const IS_INTERNAL_APP = INTERNAL_APPS.has(APP_CODE);
  const IS_IN_IFRAME = Boolean(window.parent && window.parent !== window);

  const ROLE_ICON = {
    SUPER_ADMIN: '👑',
    OPS_ADMIN: '🛡️',
    SHIFT_DISPATCHER: '🎯',
    FIELD_OPERATOR: '🔧',
    VIEWER: '👁️'
  };

  let currentSession = null;
  let centralSb = null;
  let trustedHubOrigin = '';
  const pendingHubPinReqs = new Map();

  function isAllowedOrigin(origin) {
    if (!origin || origin === 'null') {
      // Chỉ cho phép origin 'null' khi chạy trực tiếp từ tệp cục bộ file://; chặn tuyệt đối trên HTTP/HTTPS
      return location.protocol === 'file:';
    }
    if (origin === HUB_ORIGIN) return true;
    if (location.origin && location.origin !== 'null' && origin === location.origin) return true;
    if (/^https:\/\/man-hinh-hien-thi-hieu-suat(-[a-z0-9-]+)?\.vercel\.app$/i.test(origin)) return true;
    if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
    return false;
  }

  function getPostTargetOrigin(evOrigin) {
    if (evOrigin && evOrigin !== 'null' && isAllowedOrigin(evOrigin)) return evOrigin;
    if (trustedHubOrigin && trustedHubOrigin !== 'null') return trustedHubOrigin;
    if (location.protocol === 'file:') return '*';
    return HUB_ORIGIN;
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
    if (viewerLocked && IS_INTERNAL_APP) {
      return {
        can_view: false,
        can_view_detail: false,
        can_export_excel: false,
        can_use_bot: false,
        can_edit_data: false,
        can_delete_data: false,
        can_app3_settings: false
      };
    }
    const perms = Array.isArray(s.permissions) ? s.permissions : (Array.isArray(s.effective_perms) ? s.effective_perms : []);
    const role = String(s.role_code || s.role || 'VIEWER').toUpperCase();
    const all = !viewerLocked && (perms.includes('*') || role === 'SUPER_ADMIN');
    const isOpsAdminUp = !viewerLocked && (all || ['OPS_ADMIN', 'ADMIN'].includes(role));
    const hasAssignedBot = all || !Array.isArray(s.allowed_bots) || s.allowed_bots.length > 0;
    const isBotAdmin = !viewerLocked && (all || (['OPS_ADMIN', 'ADMIN'].includes(role) && hasAssignedBot));
    if (s.capabilities && typeof s.capabilities === 'object') {
      const c = s.capabilities;
      const canEdit = !viewerLocked && Boolean(c.can_edit_data);
      const canDel = !viewerLocked && (c.can_delete_data !== undefined ? Boolean(c.can_delete_data) : (all || (perms.length ? (perms.includes('DELETE_DATA') || perms.includes('DELETE_SESSION') || perms.includes('DELETE_ARCHIVE')) : isOpsAdminUp)));
      const canSet = !viewerLocked && (c.can_app3_settings !== undefined ? Boolean(c.can_app3_settings) : (isOpsAdminUp || perms.includes('APP3_SETTINGS')));
      return {
        can_view: Boolean(c.can_view),
        can_view_detail: !viewerLocked && (c.can_view_detail !== false),
        can_export_excel: !viewerLocked && (c.can_export_excel !== false),
        can_use_bot: isBotAdmin && Boolean(c.can_use_bot),
        can_edit_data: canEdit,
        can_delete_data: canDel,
        can_app3_settings: canSet
      };
    }
    if (perms.length) {
      return {
        can_view: all || perms.includes('VIEW_OPS'),
        can_view_detail: !viewerLocked,
        can_export_excel: !viewerLocked && (all || perms.includes('EXPORT_EXCEL')),
        can_use_bot: isBotAdmin && (all || perms.includes('RUN_BOT')),
        can_edit_data: !viewerLocked && (all || perms.includes('EDIT_DATA') || perms.includes('EDIT_VESSEL') || perms.includes('EDIT_BERTH') || perms.includes('EDIT_BENCHMARKS')),
        can_delete_data: !viewerLocked && (all || perms.includes('DELETE_DATA') || perms.includes('DELETE_SESSION') || perms.includes('DELETE_ARCHIVE')),
        can_app3_settings: !viewerLocked && (all || isOpsAdminUp || perms.includes('APP3_SETTINGS'))
      };
    }
    return {
      can_view: Boolean(s.username),
      can_view_detail: !viewerLocked && Boolean(s.username),
      can_export_excel: !viewerLocked && Boolean(s.username),
      can_use_bot: isBotAdmin,
      can_edit_data: isOpsAdminUp,
      can_delete_data: isOpsAdminUp,
      can_app3_settings: isOpsAdminUp
    };
  }

  function getYardBotToken(sess = currentSession) {
    if (!sess || isViewerSession(sess) || !isAdminSession(sess)) return '';
    const caps = getCaps(sess);
    if (!caps.can_use_bot) return '';
    if (sess.sso_hmac_token && String(sess.sso_hmac_token).startsWith('SSO_V2:')) {
      return String(sess.sso_hmac_token).trim();
    }
    if (sess.session_token && String(sess.session_token).length >= 20) {
      return String(sess.session_token).trim();
    }
    return '';
  }

  function isBotOperation(actionCode, requiredPerm) {
    const p = String(requiredPerm || '').trim().toUpperCase();
    if (p === 'RUN_BOT') return true;
    const a = String(actionCode || '').trim().toUpperCase();
    const bare = a.includes(':') ? a.split(':').pop() : a;
    return /^(RUN_BOT|BOT_|QUEUE_START|QUEUE_STOPPED|START_BOT|STOP_BOT|RESTART_OM|RESTART_BOT|RESTART_BOTH|KILL_OM|UNLOCK_LOGIN_GUARD|UPDATE_CONFIG|RUN_ONCE|PAUSE|RESUME|ARCHIVE_NOW|STOP_OM|START_LOGIN|RUN_CANGVU|RUN_TIDE|RUN_CSKH|RUN_CSKH_DATE|RUN_CSKH_YESTERDAY|BACKFILL_CANGVU|SYNC_HISTORY|SYNC_BERTH|RECONCILE_ARCHIVE|FLEET_)/.test(bare);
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
      html[data-chp-can-bot="0"] button[onclick*="botControlModal"] {
        opacity: 0.35 !important; pointer-events: none !important; filter: grayscale(0.8);
      }
      html[data-chp-can-export="0"] [data-perm="EXPORT_EXCEL"],
      html[data-chp-can-export="0"] [data-chp-cap="export"],
      html[data-chp-can-export="0"] button[onclick*="exportExcel"],
      html[data-chp-can-export="0"] button[onclick*="ExportExcel"] {
        opacity: 0.35 !important; pointer-events: none !important; filter: grayscale(0.8);
      }
      html[data-chp-can-detail="0"] [data-perm="VIEW_DETAIL"],
      html[data-chp-can-detail="0"] [data-chp-cap="detail"] {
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
      html[data-chp-can-delete="0"] [data-perm="DELETE_DATA"],
      html[data-chp-can-delete="0"] [data-perm="DELETE_SESSION"],
      html[data-chp-can-delete="0"] [data-perm="DELETE_ARCHIVE"],
      html[data-chp-can-delete="0"] button[onclick*="bulkDelete"],
      html[data-chp-can-delete="0"] button[onclick*="deleteCurrentVesselSession"],
      html[data-chp-can-delete="0"] button[onclick*="clearExportDataOnly"],
      html[data-chp-can-delete="0"] button[onclick*="deleteArchive"] {
        opacity: 0.35 !important; pointer-events: none !important; filter: grayscale(0.8);
      }
      #chpStandaloneGate,
      #chpPinPromptModal {
        position: fixed; inset: 0; z-index: 99999;
        background: radial-gradient(circle at 25% 20%, rgba(2,132,199,0.28), rgba(6,15,30,0.96) 68%);
        display: flex; align-items: center; justify-content: center; padding: 14px;
        font-family: Inter, system-ui, -apple-system, sans-serif; color: #e2ecf8;
      }
      #chpStandaloneGate.hidden,
      #chpPinPromptModal.hidden { display: none; }
      #chpPinPromptModal { z-index: 100000; background: rgba(4, 12, 24, 0.78); backdrop-filter: blur(4px); }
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
      .chp-gate-btn.cancel {
        background: rgba(148,163,184,0.16); color: #cbd5e1;
      }
      .chp-gate-btn.cancel:hover { background: rgba(148,163,184,0.28); }
      .chp-pin-row { display: flex; gap: 8px; margin-top: 4px; }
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
    (document.head || document.documentElement).appendChild(st);
  }

  function renderUnifiedBadge() {
    let el = document.getElementById('chpUnifiedBadge');
    if (!currentSession || IS_IN_IFRAME || !document.body) {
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
    el.innerHTML = '';
    const sp = document.createElement('span');
    sp.textContent = `${ROLE_ICON[role] || '👤'} ${currentSession.username} • ${role} [${tags}]`;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.id = 'chpUnifiedLogoutBtn';
    btn.textContent = 'Thoát';
    btn.onclick = () => clearSession();
    el.appendChild(sp);
    el.appendChild(btn);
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
            if (['DELETE_DATA', 'DELETE_SESSION', 'DELETE_ARCHIVE'].includes(p)) return c.can_delete_data;
            if (p === 'APP3_SETTINGS') return c.can_app3_settings;
            if (['EDIT_DATA', 'EDIT_VESSEL', 'EDIT_BERTH', 'EDIT_BENCHMARKS'].includes(p)) return c.can_edit_data;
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
            if (['DELETE_DATA', 'DELETE_SESSION', 'DELETE_ARCHIVE'].includes(p)) return c.can_delete_data;
            if (p === 'APP3_SETTINGS') return c.can_app3_settings;
            if (['EDIT_DATA', 'EDIT_VESSEL', 'EDIT_BERTH', 'EDIT_BENCHMARKS'].includes(p)) return c.can_edit_data;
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

  function setDatasetFlags(role, caps) {
    const ds = document.documentElement.dataset;
    ds.chpRole = role;
    ds.chpCanView = caps.can_view ? '1' : '0';
    ds.chpCanDetail = caps.can_view_detail ? '1' : '0';
    ds.chpCanExport = caps.can_export_excel ? '1' : '0';
    ds.chpCanBot = caps.can_use_bot ? '1' : '0';
    ds.chpCanEdit = caps.can_edit_data ? '1' : '0';
    ds.chpCanDelete = caps.can_delete_data ? '1' : '0';
    ds.chpCanSetting = caps.can_app3_settings ? '1' : '0';
  }

  function getNextShiftBoundaryMs(nowMs = Date.now()) {
    const VN_OFF = 7 * 3600000;
    const SHIFT_MS = 6 * 3600000;
    return (Math.floor((nowMs + VN_OFF) / SHIFT_MS) + 1) * SHIFT_MS - VN_OFF;
  }

  function applySession(sess) {
    if (!sess || !sess.username) return false;
    if (sess.exp_ms && Number(sess.exp_ms) <= Date.now()) {
      try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
      return false;
    }
    const viewer = isViewerSession(sess);

    // Chặn tuyệt đối chế độ Tham quan (PIN 6868 / VIEWER) trên các phân hệ Nội bộ (CSKH_PORTAL, MONTHLY_REPORT)
    if (viewer && IS_INTERNAL_APP) {
      currentSession = null;
      setDatasetFlags('VIEWER', { can_view: false, can_view_detail: false, can_export_excel: false, can_use_bot: false, can_edit_data: false });
      showGate(`⛔ Phân hệ nội bộ ${APP_CODE} không hỗ trợ chế độ Tham quan (VIEWER). Vui lòng đăng nhập bằng tài khoản nhân sự chính thức.`);
      return false;
    }

    const allowedApps = Array.isArray(sess.allowed_apps) ? sess.allowed_apps : [];
    const isSuper = !viewer && (sess.role_code === 'SUPER_ADMIN' || (Array.isArray(sess.permissions) && sess.permissions.includes('*')));
    if (!viewer && !isSuper && allowedApps.length && !allowedApps.includes(APP_CODE)) {
      showGate(`⛔ Tài khoản ${sess.username} chưa được cấp quyền mở phân hệ ${APP_CODE}.`);
      return false;
    }

    const caps = getCaps(sess);
    const nextShiftMs = getNextShiftBoundaryMs(Date.now());
    const rawExp = Number(sess.exp_ms || 0);
    const shiftExpMs = (rawExp > Date.now() && rawExp <= nextShiftMs) ? rawExp : nextShiftMs;
    currentSession = {
      ...sess,
      exp_ms: shiftExpMs,
      shift_end_ms: shiftExpMs,
      capabilities: caps
    };
    try { localStorage.setItem(SESSION_KEY, JSON.stringify(currentSession)); } catch (_) {}

    setDatasetFlags(viewer ? 'VIEWER' : (currentSession.role_code || 'VIEWER'), caps);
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
      exp_ms: getNextShiftBoundaryMs(Date.now())
    };
  }

  function clearSession(reasonMsg) {
    currentSession = null;
    try { localStorage.removeItem(SESSION_KEY); } catch (_) {}
    setDatasetFlags('VIEWER', {
      can_view: false,
      can_view_detail: false,
      can_export_excel: false,
      can_use_bot: false,
      can_edit_data: false
    });
    if (document.body) document.body.classList.remove('role-viewer');
    if (window.CHPAuthBridge) {
      try {
        if (typeof window.CHPAuthBridge.clearSession === 'function') window.CHPAuthBridge.clearSession();
        if (typeof window.CHPAuthBridge.lockNow === 'function') window.CHPAuthBridge.lockNow(reasonMsg || 'Đã đăng xuất phiên tập trung.');
      } catch (_) {}
    }
    renderUnifiedBadge();
    const defaultMsg = IS_INTERNAL_APP
      ? 'Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại bằng Tài khoản & Mật khẩu nhân sự CHP Hub.'
      : 'Phiên đăng nhập đã kết thúc. Vui lòng đăng nhập lại bằng Tài khoản & Mật khẩu CHP Hub (hoặc PIN 6868 để tham quan).';
    showGate(reasonMsg || defaultMsg);
  }

  function checkSessionExpiry() {
    if (!currentSession) return;
    if (currentSession.exp_ms && Number(currentSession.exp_ms) <= Date.now()) {
      clearSession('⏱ Đã hết ca làm việc (mốc 00h / 06h / 12h / 18h). Toàn bộ tài khoản tự động đăng xuất — vui lòng đăng nhập ca mới.');
    }
  }

  function ensureGate() {
    let g = document.getElementById('chpStandaloneGate');
    if (g) return g;
    g = document.createElement('div');
    g.id = 'chpStandaloneGate';
    g.className = 'hidden';

    const subtitleHtml = IS_INTERNAL_APP
      ? 'Phân hệ <b>Nội bộ Trung tâm</b> · Yêu cầu Tài khoản + Mật khẩu / PIN cá nhân Hub'
      : 'Dùng Tài khoản + Mật khẩu Hub (hoặc để trống Tài khoản &amp; gõ <b>6868</b> để tham quan)';
    const userPlaceholder = IS_INTERNAL_APP
      ? 'Tài khoản nhân sự CHP Hub'
      : 'Tài khoản Hub (trống = tham quan PIN 6868)';
    const secretPlaceholder = IS_INTERNAL_APP
      ? 'Mật khẩu Hub hoặc Mã PIN cá nhân'
      : 'Mật khẩu Hub / Mã PIN cá nhân / 6868';
    const tourBtnHtml = IS_INTERNAL_APP
      ? ''
      : '<button type="button" id="chpGateTourBtn" class="chp-gate-btn ghost">👁️ Vào tham quan công khai (PIN 6868)</button>';

    g.innerHTML = `
      <div class="chp-gate-card">
        <div style="text-align:center;margin-bottom:14px;">
          <div style="font-size:10px;font-weight:900;letter-spacing:1.1px;color:#38bdf8;">PHẦN MỀM GIÁM SÁT &amp; QUẢN LÝ KHAI THÁC CẢNG CHP · SSO</div>
          <h3 style="margin:5px 0 3px;font-size:17px;color:#fff;">Xác thực Phân quyền (${APP_CODE})</h3>
          <div style="font-size:11.5px;color:#94a3b8;">${subtitleHtml}</div>
        </div>
        <div style="display:flex;flex-direction:column;gap:9px;">
          <input id="chpGateUser" class="chp-gate-inp" type="text" placeholder="${userPlaceholder}" autocomplete="username" />
          <input id="chpGateSecret" class="chp-gate-inp" type="password" placeholder="${secretPlaceholder}" autocomplete="current-password" />
          <div id="chpGateMsg" style="font-size:11.5px;color:#fca5a5;min-height:16px;text-align:center;font-weight:700;"></div>
          <button type="button" id="chpGateBtn" class="chp-gate-btn">🔐 Đăng nhập theo cấp quyền</button>
          ${tourBtnHtml}
          <a href="${HUB_ORIGIN}" target="_top" style="text-align:center;font-size:11.5px;color:#7dd3fc;text-decoration:none;margin-top:2px;">🧭 Hoặc mở qua Cổng Điều hành Trung tâm CHP (SSO 1 lần) →</a>
        </div>
      </div>
    `;
    (document.body || document.documentElement).appendChild(g);

    const doLogin = () => {
      const u = (document.getElementById('chpGateUser').value || '').trim();
      const secret = (document.getElementById('chpGateSecret').value || '').trim();
      const msg = document.getElementById('chpGateMsg');
      const btn = document.getElementById('chpGateBtn');

      const isViewerPinInput = (!u || u.toLowerCase() === 'viewer') && /^[0-9]{4,12}$/.test(secret);
      if (isViewerPinInput && IS_INTERNAL_APP) {
        msg.textContent = `⛔ Phân hệ nội bộ ${APP_CODE} không hỗ trợ mã PIN tham quan.`;
        return;
      }
      if ((!u && !isViewerPinInput) || !secret) {
        msg.textContent = IS_INTERNAL_APP
          ? 'Vui lòng nhập đầy đủ Tài khoản nhân sự và Mật khẩu / PIN cá nhân Hub.'
          : 'Nhập Tài khoản + Mật khẩu Hub (hoặc để trống Tài khoản & nhập 6868 để tham quan).';
        return;
      }
      btn.disabled = true; btn.textContent = '⏳ Đang xác thực...'; msg.textContent = '';

      ensureSupabase(async (sb) => {
        try {
          if (!sb) throw new Error('Không tải được thư viện Supabase.');
          let res;
          if (isViewerPinInput) {
            res = await sb.rpc('auth_login_viewer_pin', { p_pin: secret, p_app_code: APP_CODE });
            if (res && res.error && secret === PUBLIC_VIEWER_PIN) {
              res = { error: null, data: { ok: true, session: createPublicViewerSession() } };
            }
          } else {
            res = await sb.rpc('auth_login_user', {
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
          }
          if (res.error || !res.data || !res.data.ok || !res.data.session) {
            throw new Error(res.data?.message || res.error?.message || 'Sai tài khoản hoặc mật khẩu/PIN.');
          }
          document.getElementById('chpGateSecret').value = '';
          applySession(res.data.session);
        } catch (e) {
          if (isViewerPinInput && secret === PUBLIC_VIEWER_PIN && /thu vien|network|fetch|timeout/i.test(String(e && e.message || ''))) {
            document.getElementById('chpGateSecret').value = '';
            applySession(createPublicViewerSession());
            return;
          }
          msg.textContent = '❌ ' + e.message;
        } finally {
          btn.disabled = false; btn.textContent = '🔐 Đăng nhập theo cấp quyền';
        }
      });
    };
    document.getElementById('chpGateBtn').onclick = doLogin;
    const tourBtn = document.getElementById('chpGateTourBtn');
    if (tourBtn) tourBtn.onclick = () => applySession(createPublicViewerSession());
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
    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => showGate(msg), { once: true });
      return;
    }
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

  // Modal nhập mã PIN ẩn (****) dùng khi mở app độc lập (thay thế hoàn toàn window.prompt lộ PIN!)
  function askMaskedPinModal(titleText, descText) {
    return new Promise((resolve) => {
      let modal = document.getElementById('chpPinPromptModal');
      if (!modal) {
        modal = document.createElement('div');
        modal.id = 'chpPinPromptModal';
        modal.className = 'hidden';
        modal.innerHTML = `
          <div class="chp-gate-card" style="width:min(380px,94vw);">
            <div style="text-align:center;margin-bottom:12px;">
              <div style="font-size:10px;font-weight:900;letter-spacing:1px;color:#38bdf8;">PHẦN MỀM KHAI THÁC CẢNG CHP · XÁC THỰC PIN</div>
              <h3 id="chpPinModalTitle" style="margin:5px 0 4px;font-size:16px;color:#fff;"></h3>
              <div id="chpPinModalDesc" style="font-size:11.5px;color:#94a3b8;line-height:1.45;"></div>
            </div>
            <div style="display:flex;flex-direction:column;gap:9px;">
              <input id="chpPinModalInput" class="chp-gate-inp" type="password" inputmode="numeric" placeholder="Nhập mã PIN cá nhân..." autocomplete="one-time-code" style="text-align:center;letter-spacing:4px;font-size:16px;font-weight:700;" />
              <div id="chpPinModalErr" style="font-size:11.5px;color:#fca5a5;min-height:14px;text-align:center;font-weight:700;"></div>
              <div class="chp-pin-row">
                <button type="button" id="chpPinModalCancel" class="chp-gate-btn cancel" style="flex:1;">Hủy</button>
                <button type="button" id="chpPinModalOk" class="chp-gate-btn" style="flex:1.4;">🔓 Xác nhận PIN</button>
              </div>
            </div>
          </div>
        `;
        (document.body || document.documentElement).appendChild(modal);
      }

      const titleEl = document.getElementById('chpPinModalTitle');
      const descEl = document.getElementById('chpPinModalDesc');
      const inpEl = document.getElementById('chpPinModalInput');
      const errEl = document.getElementById('chpPinModalErr');
      const okBtn = document.getElementById('chpPinModalOk');
      const cancelBtn = document.getElementById('chpPinModalCancel');

      titleEl.textContent = titleText || 'Xác thực Mã PIN cá nhân';
      descEl.textContent = descText || '';
      inpEl.value = '';
      errEl.textContent = '';
      modal.classList.remove('hidden');

      let settled = false;
      const finish = (val) => {
        if (settled) return;
        settled = true;
        inpEl.value = '';
        modal.classList.add('hidden');
        okBtn.onclick = null;
        cancelBtn.onclick = null;
        inpEl.onkeydown = null;
        resolve(val);
      };

      const submit = () => {
        const v = String(inpEl.value || '').trim();
        if (!v) {
          errEl.textContent = 'Vui lòng nhập mã PIN cá nhân.';
          inpEl.focus();
          return;
        }
        finish(v);
      };

      okBtn.onclick = submit;
      cancelBtn.onclick = () => finish(null);
      inpEl.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); submit(); }
        else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
      };
      setTimeout(() => { try { inpEl.focus(); } catch (_) {} }, 30);
    });
  }

  function requestHubPinVerify(actionCode, requiredPerm, labelText) {
    return new Promise((resolve) => {
      const reqId = `pin_${APP_CODE}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const timer = setTimeout(() => {
        if (!pendingHubPinReqs.has(reqId)) return;
        pendingHubPinReqs.delete(reqId);
        resolve({ ok: false, timeout: true, message: 'Quá thời gian chờ xác thực PIN từ Hub.' });
      }, 90000);

      pendingHubPinReqs.set(reqId, (res) => {
        clearTimeout(timer);
        pendingHubPinReqs.delete(reqId);
        resolve(res);
      });

      try {
        window.parent.postMessage({
          type: 'CHP_PIN_VERIFY_REQ',
          request_id: reqId,
          app: APP_CODE,
          action: `${APP_CODE}:${actionCode}`,
          required_perm: requiredPerm || null,
          label: labelText || actionCode
        }, getPostTargetOrigin());
      } catch (e) {
        clearTimeout(timer);
        pendingHubPinReqs.delete(reqId);
        resolve({ ok: false, fallbackLocal: true, message: e.message });
      }
    });
  }

  async function verifyPin(actionCode, requiredPerm, rawPin, labelText) {
    checkSessionExpiry();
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
    if (['EDIT_DATA', 'EDIT_VESSEL', 'EDIT_BERTH', 'EDIT_BENCHMARKS', 'DELETE_SESSION'].includes(String(requiredPerm || '').toUpperCase()) && !caps.can_edit_data) {
      return { ok: false, message: '⛔ Tài khoản không có quyền Can thiệp dữ liệu.' };
    }

    // Ưu tiên 1: Nếu đang nhúng trong iframe CHP Command Hub và chưa truyền rawPin -> dùng modal PIN ẩn tập trung của Hub
    if (!rawPin && IS_IN_IFRAME && trustedHubOrigin) {
      const hubRes = await requestHubPinVerify(actionCode, requiredPerm, labelText);
      if (hubRes && !hubRes.fallbackLocal) {
        if (hubRes.ok) {
          return {
            ok: true,
            bypassPin: Boolean(hubRes.bypassPin),
            role: currentSession.role_code,
            actor: `${currentSession.username}(${currentSession.role_code})`,
            message: hubRes.message || 'OK'
          };
        }
        return {
          ok: false,
          cancelled: Boolean(hubRes.cancelled),
          message: hubRes.message || 'Xác thực PIN không thành công.'
        };
      }
    }

    // Ưu tiên 2: Mở độc lập (hoặc Hub không phản hồi) -> Mở modal nhập PIN ẩn tích hợp sẵn
    const pin = rawPin || await askMaskedPinModal(
      `🔒 Xác thực 1 Mã PIN · ${APP_CODE}`,
      `Nhập mã PIN cá nhân của [${currentSession.username}] cho thao tác: ${labelText || actionCode}`
    );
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
          if (res.error && /Could not find the function|does not exist/i.test(res.error.message || '')) {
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

  function announceReadyToHub() {
    if (!IS_IN_IFRAME) return;
    try {
      // Nhịp bắt tay READY không chứa dữ liệu nhạy cảm -> dùng '*' nếu chưa nhận origin chính thức (hỗ trợ cả Vercel preview & localhost)
      const target = (trustedHubOrigin && trustedHubOrigin !== 'null') ? trustedHubOrigin : '*';
      window.parent.postMessage({ type: 'CHP_APP_READY', app: APP_CODE, version: VERSION }, target);
      if (APP_CODE === 'BERTH_DAILY') window.parent.postMessage({ type: 'VESSEL_DAILY_READY', version: '4.7.0' }, target);
      if (APP_CODE === 'YARD_3D') window.parent.postMessage({ type: 'YARD_APP_READY', version: '15.19' }, target);
    } catch (_) {}
  }

  window.addEventListener('message', (ev) => {
    const d = ev && ev.data;
    if (!d || typeof d !== 'object' || !isAllowedOrigin(ev.origin)) return;

    if (d.type === 'CHP_AUTH_SYNC' || d.type === 'PORTAL_AUTH_SYNC') {
      if (ev.origin && ev.origin !== 'null') trustedHubOrigin = ev.origin;
      const s = d.session || d.user || null;
      if (s && d.capabilities) s.capabilities = d.capabilities;
      const ok = applySession(s);
      if (ev.source && typeof ev.source.postMessage === 'function') {
        const ackTarget = getPostTargetOrigin(ev.origin);
        const role = currentSession?.role_code || 'VIEWER';
        ev.source.postMessage({ type: 'CHP_AUTH_ACK', app: APP_CODE, ok, role, version: VERSION }, ackTarget);
        if (APP_CODE === 'BERTH_DAILY') {
          ev.source.postMessage({ type: 'VESSEL_DAILY_AUTH_ACK', ok, role }, ackTarget);
        } else if (APP_CODE === 'YARD_3D') {
          ev.source.postMessage({ type: 'YARD_AUTH_ACK', ok, role }, ackTarget);
        }
      }
    } else if (d.type === 'CHP_PIN_VERIFY_RES' && d.request_id) {
      const cb = pendingHubPinReqs.get(d.request_id);
      if (cb) cb(d);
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

  // Đảm bảo bọc lại CHPAuthBridge & badge nếu script bridge chạy trước khi trang dựng xong DOM / legacy bridge
  function resyncLateHostBridge() {
    if (currentSession) {
      syncToLegacyBridge(currentSession);
      renderUnifiedBadge();
      if (document.body) document.body.classList.toggle('role-viewer', isViewerSession(currentSession));
    }
  }
  document.addEventListener('DOMContentLoaded', resyncLateHostBridge);
  window.addEventListener('load', resyncLateHostBridge);
  setTimeout(resyncLateHostBridge, 400);
  setTimeout(resyncLateHostBridge, 1200);

  // v13.66.5: Giữ đăng nhập xuyên suốt 1 ca làm việc (00h / 06h / 12h / 18h giờ VN), KHÔNG khóa giữa ca khi không thao tác;
  // đúng mốc giao ca (00:00 · 06:00 · 12:00 · 18:00) tự đăng xuất toàn bộ tài khoản (kể cả Admin & Viewer)!
  setInterval(checkSessionExpiry, 15000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) checkSessionExpiry();
  });

  injectStyles();
  let booted = false;
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) booted = applySession(JSON.parse(raw));
  } catch (_) {}

  if (IS_IN_IFRAME) {
    // Gửi nhiều nhịp bắt tay nhẹ để không bị nhỡ trên mạng chậm 4G/VPN
    announceReadyToHub();
    [500, 1400, 2600].forEach((delay) => {
      setTimeout(() => { if (!currentSession) announceReadyToHub(); }, delay);
    });
    setTimeout(() => { if (!currentSession) showGate(); }, 4200);
  } else if (!booted) {
    showGate();
  }

  window.CHPUnifiedAuth = {
    VERSION,
    APP_CODE,
    IS_INTERNAL_APP,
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
    logout: () => clearSession()
  };
})();
