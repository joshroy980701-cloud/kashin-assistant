/* Kashin Assistant - 權限資料庫、墓碑合併、Google ID Token 管理與舊版函式相容層（v1264） */
(function () {
  'use strict';

  var APP_VERSION = 'v1264';
  var REGISTRY_STORAGE_KEY = 'kashin_user_registry_db';
  var GLOBAL_KEYS_STORAGE_KEY = 'kashin_global_shared_keys';
  var ID_TOKEN_STORAGE_KEY = 'kashin_google_id_token';

  var GOOGLE_ISSUERS = {
    'accounts.google.com': true,
    'https://accounts.google.com': true
  };

  /* 記憶體備援（防止無痕模式／WebView／localStorage 配額滿時遺失 ID Token） */
  var memoryIdToken = '';
  var idTokenStorageFailed = false;
  var lastTokenInvalidReason = '';

  function getPresetAdminEmails() {
    var src = [];
    if (typeof PRESET_ADMIN_EMAILS !== 'undefined' && Array.isArray(PRESET_ADMIN_EMAILS)) {
      src = PRESET_ADMIN_EMAILS;
    } else if (Array.isArray(window.PRESET_ADMIN_EMAILS)) {
      src = window.PRESET_ADMIN_EMAILS;
    } else if (typeof DEFAULT_ADMIN_EMAILS !== 'undefined' && Array.isArray(DEFAULT_ADMIN_EMAILS)) {
      src = DEFAULT_ADMIN_EMAILS;
    } else if (Array.isArray(window.DEFAULT_ADMIN_EMAILS)) {
      src = window.DEFAULT_ADMIN_EMAILS;
    }
    var seen = {};
    var out = [];
    for (var i = 0; i < src.length; i++) {
      var clean = String(src[i] || '').trim().toLowerCase();
      if (clean && !seen[clean]) {
        seen[clean] = true;
        out.push(clean);
      }
    }
    return out;
  }

  function isPresetAdminEmail(email) {
    var clean = String(email || '').trim().toLowerCase();
    if (!clean) return false;
    return getPresetAdminEmails().indexOf(clean) !== -1;
  }

  function parseTs(tsVal, strVal) {
    var n = Number(tsVal);
    if (isFinite(n) && n > 0) return n;
    if (strVal) {
      var parsed = Date.parse(String(strVal));
      if (isFinite(parsed) && parsed > 0) return parsed;
    }
    return 0;
  }

  function cleanEmail(raw) {
    return String(raw || '').trim().toLowerCase();
  }

  /* =====================================================================
     Google Identity Services ID Token 解析、驗證、暫存與過期檢查
     ===================================================================== */
  function normalizeRawToken(raw) {
    if (raw && typeof raw === 'object' && typeof raw.credential === 'string') {
      raw = raw.credential;
    }
    if (typeof raw !== 'string') return '';
    var s = raw.trim();
    if (!s || s === 'null' || s === 'undefined') return '';
    s = s.replace(/^Bearer\s+/i, '').trim();
    return s;
  }

  function decodeJwtPayload(token) {
    try {
      var clean = normalizeRawToken(token);
      if (!clean) return null;
      var parts = clean.split('.');
      if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
      var base64Url = parts[1];
      var base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
      var pad = base64.length % 4;
      if (pad === 1) return null;
      if (pad) base64 += new Array(5 - pad).join('=');

      var binary = atob(base64);
      var jsonPayload = '';
      if (typeof TextDecoder === 'function') {
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i++) {
          bytes[i] = binary.charCodeAt(i);
        }
        jsonPayload = new TextDecoder('utf-8').decode(bytes);
      } else {
        jsonPayload = decodeURIComponent(binary.split('').map(function (c) {
          return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
        }).join(''));
      }

      var parsed = JSON.parse(jsonPayload);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function getExpSeconds(payload) {
    if (!payload) return 0;
    var exp = Number(payload.exp);
    if (!isFinite(exp) || exp <= 0) return 0;
    if (exp > 1e12) exp = Math.floor(exp / 1000);
    return exp;
  }

  function resolveSkewSec(skewSec) {
    if (skewSec === undefined || skewSec === null || skewSec === '') return 30;
    var n = Number(skewSec);
    if (!isFinite(n) || n < 0) return 30;
    return n;
  }

  function isIdTokenExpired(token, skewSec) {
    var payload = decodeJwtPayload(token);
    var exp = getExpSeconds(payload);
    if (!exp) return true;
    var nowSec = Math.floor(Date.now() / 1000);
    return exp <= (nowSec + resolveSkewSec(skewSec));
  }

  function inspectIdToken(token, opts) {
    var options = (opts && typeof opts === 'object') ? opts : {};
    var clean = normalizeRawToken(token);
    if (!clean) {
      return { valid: false, reason: 'missing', token: '', payload: null, email: '', exp: 0, remainingSec: 0 };
    }

    var payload = decodeJwtPayload(clean);
    if (!payload) {
      return { valid: false, reason: 'malformed', token: '', payload: null, email: '', exp: 0, remainingSec: 0 };
    }

    if (payload.iss && !GOOGLE_ISSUERS[String(payload.iss).trim()]) {
      return { valid: false, reason: 'wrong_issuer', token: '', payload: payload, email: cleanEmail(payload.email), exp: 0, remainingSec: 0 };
    }

    if (payload.email_verified === false || String(payload.email_verified).toLowerCase() === 'false') {
      return { valid: false, reason: 'unverified_email', token: '', payload: payload, email: cleanEmail(payload.email), exp: 0, remainingSec: 0 };
    }

    var expectedClientId = String(options.expectedClientId || '').trim();
    if (expectedClientId && String(payload.aud || '').trim() !== expectedClientId) {
      return { valid: false, reason: 'aud_mismatch', token: '', payload: payload, email: cleanEmail(payload.email), exp: 0, remainingSec: 0 };
    }

    var expectedEmail = cleanEmail(options.expectedEmail);
    if (expectedEmail && cleanEmail(payload.email) !== expectedEmail) {
      return { valid: false, reason: 'email_mismatch', token: '', payload: payload, email: cleanEmail(payload.email), exp: 0, remainingSec: 0 };
    }

    var exp = getExpSeconds(payload);
    if (!exp) {
      return { valid: false, reason: 'missing_exp', token: '', payload: payload, email: cleanEmail(payload.email), exp: 0, remainingSec: 0 };
    }

    var nowSec = Math.floor(Date.now() / 1000);
    var remainingSec = Math.max(0, exp - nowSec);
    var skew = resolveSkewSec(options.skewSec);

    if (!options.allowExpired && exp <= (nowSec + skew)) {
      return { valid: false, reason: 'expired', token: '', payload: payload, email: cleanEmail(payload.email), exp: exp, remainingSec: 0 };
    }

    return {
      valid: true,
      reason: 'ok',
      token: clean,
      payload: payload,
      email: cleanEmail(payload.email),
      exp: exp,
      remainingSec: remainingSec
    };
  }

  function isIdTokenValid(token, opts) {
    return inspectIdToken(token, opts).valid;
  }

  function readStoredRawToken() {
    if (idTokenStorageFailed) return memoryIdToken;
    try {
      var val = localStorage.getItem(ID_TOKEN_STORAGE_KEY);
      if (val === null || val === undefined) {
        memoryIdToken = '';
        return '';
      }
      var trimmed = normalizeRawToken(val);
      memoryIdToken = trimmed;
      return trimmed;
    } catch (e) {
      idTokenStorageFailed = true;
      return memoryIdToken;
    }
  }

  function getRawIdToken() {
    return readStoredRawToken();
  }

  function getIdToken(opts) {
    var options = (opts && typeof opts === 'object') ? opts : {};
    var raw = readStoredRawToken();
    if (!raw) return '';

    var check = inspectIdToken(raw, {
      skewSec: options.skewSec,
      allowExpired: Boolean(options.allowExpired),
      expectedEmail: options.expectedEmail,
      expectedClientId: options.expectedClientId
    });

    if (!check.valid) {
      if (
        check.reason === 'malformed' ||
        check.reason === 'wrong_issuer' ||
        check.reason === 'unverified_email' ||
        check.reason === 'missing_exp' ||
        check.reason === 'expired'
      ) {
        clearIdToken(check.reason);
      }
      return '';
    }

    lastTokenInvalidReason = '';
    return check.token;
  }

  function getIdTokenEmail() {
    var raw = readStoredRawToken();
    if (!raw) return '';
    var payload = decodeJwtPayload(raw);
    return payload ? cleanEmail(payload.email) : '';
  }

  function getIdTokenStatus(opts) {
    var options = (opts && typeof opts === 'object') ? opts : {};
    var raw = readStoredRawToken();
    if (!raw) {
      return {
        valid: false,
        reason: lastTokenInvalidReason || 'missing',
        email: '',
        exp: 0,
        remainingSec: 0
      };
    }
    var check = inspectIdToken(raw, options);
    return {
      valid: check.valid,
      reason: check.reason,
      email: check.email,
      exp: check.exp,
      remainingSec: check.remainingSec
    };
  }

  function setIdToken(token, opts) {
    var options = (opts && typeof opts === 'object') ? opts : {};
    var clean = normalizeRawToken(token);
    if (!clean) {
      clearIdToken('missing');
      return false;
    }

    var check = inspectIdToken(clean, {
      skewSec: options.skewSec !== undefined ? options.skewSec : 0,
      allowExpired: Boolean(options.allowExpired),
      expectedEmail: options.expectedEmail,
      expectedClientId: options.expectedClientId
    });

    if (!check.valid) {
      if (check.reason === 'expired') {
        console.warn('[KashinAuth] 拒絕寫入已過期的 Google ID Token（請檢查裝置系統時間是否正確）');
      } else {
        console.warn('[KashinAuth] 拒絕寫入無效的 Google ID Token，原因：' + check.reason);
      }
      clearIdToken(check.reason);
      return false;
    }

    lastTokenInvalidReason = '';
    memoryIdToken = check.token;
    try {
      localStorage.setItem(ID_TOKEN_STORAGE_KEY, check.token);
      idTokenStorageFailed = false;
    } catch (e) {
      idTokenStorageFailed = true;
      try { localStorage.removeItem(ID_TOKEN_STORAGE_KEY); } catch (e2) {}
      console.warn('[KashinAuth] localStorage 無法寫入 ID Token，改用本次工作階段記憶體保存');
    }
    return true;
  }

  function clearIdToken(reason) {
    memoryIdToken = '';
    idTokenStorageFailed = false;
    lastTokenInvalidReason = (typeof reason === 'string') ? reason : '';
    try {
      localStorage.removeItem(ID_TOKEN_STORAGE_KEY);
    } catch (e) {}
  }

  /* 跨分頁同步 ID Token 異動（例如他頁登出或更新憑證） */
  try {
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('storage', function (ev) {
        if (!ev || ev.key !== ID_TOKEN_STORAGE_KEY) return;
        var nextVal = normalizeRawToken(ev.newValue || '');
        memoryIdToken = nextVal;
        idTokenStorageFailed = false;
        lastTokenInvalidReason = nextVal ? '' : 'cleared_other_tab';
      });
    }
  } catch (e) {}

  /* =====================================================================
     權限註冊表正規化與事件時間墓碑合併
     ===================================================================== */
  function normalizeRegistry(raw) {
    var src = (raw && typeof raw === 'object') ? raw : {};
    var presets = getPresetAdminEmails();
    var presetSet = {};
    presets.forEach(function (e) { presetSet[e] = true; });

    var db = {
      approved: Array.isArray(src.approved) ? src.approved.slice() : [],
      pending: Array.isArray(src.pending) ? src.pending.slice() : [],
      rejected: Array.isArray(src.rejected) ? src.rejected.slice() : [],
      revoked: Array.isArray(src.revoked) ? src.revoked.slice() : [],
      updatedAt: Number(src.updatedAt || 0)
    };

    var approvedMap = {};
    db.approved.forEach(function (u) {
      var em = cleanEmail(u && u.email);
      if (!em) return;
      var ts = parseTs(u.approvedAtTs, u.approvedAt);
      var prev = approvedMap[em];
      if (!prev || ts >= parseTs(prev.approvedAtTs, prev.approvedAt)) {
        approvedMap[em] = {
          email: em,
          name: String(u.name || em.split('@')[0]).trim(),
          role: (u.role === 'admin' || presetSet[em]) ? 'admin' : 'user',
          approvedAt: ts > 0 ? new Date(ts).toISOString() : new Date(0).toISOString(),
          approvedAtTs: ts,
          isPreset: Boolean(u.isPreset || presetSet[em]),
          notifyAdminOpen: Boolean(u.notifyAdminOpen)
        };
      }
    });

    presets.forEach(function (em) {
      if (!approvedMap[em]) {
        approvedMap[em] = {
          email: em,
          name: em.split('@')[0],
          role: 'admin',
          approvedAt: new Date(0).toISOString(),
          approvedAtTs: 0,
          isPreset: true,
          notifyAdminOpen: false
        };
      } else {
        approvedMap[em].role = 'admin';
        approvedMap[em].isPreset = true;
        approvedMap[em].notifyAdminOpen = false;
      }
    });

    var pendingMap = {};
    db.pending.forEach(function (p) {
      var em = cleanEmail(p && p.email);
      if (!em || presetSet[em]) return;
      var ts = parseTs(p.requestedAtTs, p.requestedAt);
      var prev = pendingMap[em];
      if (!prev || ts >= parseTs(prev.requestedAtTs, prev.requestedAt)) {
        pendingMap[em] = {
          email: em,
          name: String(p.name || em.split('@')[0]).trim(),
          requestedRole: p.requestedRole === 'admin' ? 'admin' : 'user',
          note: String(p.note || '').trim(),
          requestedAt: ts > 0 ? new Date(ts).toISOString() : new Date(0).toISOString(),
          requestedAtTs: ts
        };
      }
    });

    var rejectedMap = {};
    db.rejected.forEach(function (rj) {
      var em = cleanEmail(rj && rj.email);
      if (!em || presetSet[em]) return;
      var ts = parseTs(rj.rejectedAtTs, rj.rejectedAt);
      var prev = rejectedMap[em];
      if (!prev || ts >= parseTs(prev.rejectedAtTs, prev.rejectedAt)) {
        rejectedMap[em] = {
          email: em,
          name: String(rj.name || em.split('@')[0]).trim(),
          requestedRole: rj.requestedRole === 'admin' ? 'admin' : 'user',
          rejectedAt: ts > 0 ? new Date(ts).toISOString() : new Date(0).toISOString(),
          rejectedAtTs: ts
        };
      }
    });

    var revokedMap = {};
    db.revoked.forEach(function (rv) {
      var em = cleanEmail(rv && rv.email);
      if (!em || presetSet[em]) return;
      var ts = parseTs(rv.revokedAtTs, rv.revokedAt);
      var prev = revokedMap[em];
      if (!prev || ts >= parseTs(prev.revokedAtTs, prev.revokedAt)) {
        revokedMap[em] = {
          email: em,
          revokedAt: ts > 0 ? new Date(ts).toISOString() : new Date(0).toISOString(),
          revokedAtTs: ts
        };
      }
    });

    /* 依最新事件時間決定每位使用者的唯一狀態（同毫秒採 fail-closed） */
    var allEmails = {};
    Object.keys(approvedMap).forEach(function (k) { allEmails[k] = true; });
    Object.keys(pendingMap).forEach(function (k) { allEmails[k] = true; });
    Object.keys(rejectedMap).forEach(function (k) { allEmails[k] = true; });
    Object.keys(revokedMap).forEach(function (k) { allEmails[k] = true; });

    var finalApproved = [];
    var finalPending = [];
    var finalRejected = [];
    var finalRevoked = [];

    Object.keys(allEmails).forEach(function (em) {
      if (presetSet[em]) {
        finalApproved.push(approvedMap[em]);
        return;
      }
      var a = approvedMap[em];
      var p = pendingMap[em];
      var rj = rejectedMap[em];
      var rv = revokedMap[em];

      var candidates = [];
      if (rv) candidates.push({ kind: 'revoked', ts: parseTs(rv.revokedAtTs, rv.revokedAt), prio: 4, rec: rv });
      if (rj) candidates.push({ kind: 'rejected', ts: parseTs(rj.rejectedAtTs, rj.rejectedAt), prio: 3, rec: rj });
      if (a) candidates.push({ kind: 'approved', ts: parseTs(a.approvedAtTs, a.approvedAt), prio: 2, rec: a });
      if (p) candidates.push({ kind: 'pending', ts: parseTs(p.requestedAtTs, p.requestedAt), prio: 1, rec: p });

      candidates.sort(function (x, y) {
        if (y.ts !== x.ts) return y.ts - x.ts;
        return y.prio - x.prio;
      });

      var win = candidates[0];
      if (!win) return;
      if (win.kind === 'approved') finalApproved.push(win.rec);
      else if (win.kind === 'pending') finalPending.push(win.rec);
      else if (win.kind === 'rejected') finalRejected.push(win.rec);
      else if (win.kind === 'revoked') finalRevoked.push(win.rec);
    });

    finalApproved.sort(function (a, b) {
      if (a.isPreset !== b.isPreset) return a.isPreset ? -1 : 1;
      return (b.approvedAtTs || 0) - (a.approvedAtTs || 0);
    });
    finalPending.sort(function (a, b) { return (b.requestedAtTs || 0) - (a.requestedAtTs || 0); });

    return {
      approved: finalApproved,
      pending: finalPending,
      rejected: finalRejected,
      revoked: finalRevoked,
      updatedAt: db.updatedAt
    };
  }

  function mergeRegistry(localRaw, remoteRaw) {
    var l = localRaw && typeof localRaw === 'object' ? localRaw : {};
    var r = remoteRaw && typeof remoteRaw === 'object' ? remoteRaw : {};
    return normalizeRegistry({
      approved: [].concat(Array.isArray(r.approved) ? r.approved : [], Array.isArray(l.approved) ? l.approved : []),
      pending: [].concat(Array.isArray(r.pending) ? r.pending : [], Array.isArray(l.pending) ? l.pending : []),
      rejected: [].concat(Array.isArray(r.rejected) ? r.rejected : [], Array.isArray(l.rejected) ? l.rejected : []),
      revoked: [].concat(Array.isArray(r.revoked) ? r.revoked : [], Array.isArray(l.revoked) ? l.revoked : []),
      updatedAt: Math.max(Number(l.updatedAt || 0), Number(r.updatedAt || 0))
    });
  }

  function getUserRegistryDB() {
    var parsed = null;
    try {
      parsed = JSON.parse(localStorage.getItem(REGISTRY_STORAGE_KEY) || 'null');
    } catch (e) {}
    var normalized = normalizeRegistry(parsed);
    if (!parsed) {
      try { localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(normalized)); } catch (e) {}
    }
    return normalized;
  }

  function saveUserRegistryDB(db) {
    var normalized = normalizeRegistry(db);
    try {
      localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(normalized));
    } catch (e) {}
    if (typeof window.updateAdminBadges === 'function') {
      window.updateAdminBadges();
    }
    return normalized;
  }

  function evaluateUserAccess(email) {
    var em = cleanEmail(email);
    if (!em) return { allowed: false, status: 'none', isAdmin: false, isPresetAdmin: false };

    var db = getUserRegistryDB();
    var preset = isPresetAdminEmail(em);
    var approvedRec = null;
    for (var i = 0; i < db.approved.length; i++) {
      if (cleanEmail(db.approved[i].email) === em) { approvedRec = db.approved[i]; break; }
    }

    if (preset) {
      return {
        allowed: true,
        status: 'approved',
        isAdmin: true,
        isPresetAdmin: true,
        record: approvedRec || {
          email: em,
          name: em.split('@')[0],
          role: 'admin',
          approvedAtTs: 0,
          isPreset: true,
          notifyAdminOpen: false
        }
      };
    }

    if (approvedRec) {
      return {
        allowed: true,
        status: 'approved',
        isAdmin: approvedRec.role === 'admin',
        isPresetAdmin: false,
        record: approvedRec
      };
    }

    for (var j = 0; j < db.revoked.length; j++) {
      if (cleanEmail(db.revoked[j].email) === em) {
        return { allowed: false, status: 'revoked', isAdmin: false, isPresetAdmin: false, revokedRecord: db.revoked[j] };
      }
    }

    for (var k = 0; k < db.rejected.length; k++) {
      if (cleanEmail(db.rejected[k].email) === em) {
        return { allowed: false, status: 'rejected', isAdmin: false, isPresetAdmin: false, rejectedRecord: db.rejected[k] };
      }
    }

    for (var m = 0; m < db.pending.length; m++) {
      if (cleanEmail(db.pending[m].email) === em) {
        return { allowed: false, status: 'pending', isAdmin: false, isPresetAdmin: false, pendingRecord: db.pending[m] };
      }
    }

    return { allowed: false, status: 'unregistered', isAdmin: false, isPresetAdmin: false };
  }

  function extractRemoteRegistry(data) {
    if (!data || typeof data !== 'object') return null;
    var approved = data.approvedUsers;
    var pending = data.pendingUsers;
    var rejected = data.rejectedUsers;
    var revoked = data.revokedUsers;
    var updatedAt = data.registryUpdatedAt || 0;

    if (typeof approved === 'string') { try { approved = JSON.parse(approved); } catch (e) { approved = null; } }
    if (typeof pending === 'string') { try { pending = JSON.parse(pending); } catch (e) { pending = null; } }
    if (typeof rejected === 'string') { try { rejected = JSON.parse(rejected); } catch (e) { rejected = null; } }
    if (typeof revoked === 'string') { try { revoked = JSON.parse(revoked); } catch (e) { revoked = null; } }

    if (data.registry && typeof data.registry === 'object') {
      if (!Array.isArray(approved) && Array.isArray(data.registry.approved)) approved = data.registry.approved;
      if (!Array.isArray(pending) && Array.isArray(data.registry.pending)) pending = data.registry.pending;
      if (!Array.isArray(rejected) && Array.isArray(data.registry.rejected)) rejected = data.registry.rejected;
      if (!Array.isArray(revoked) && Array.isArray(data.registry.revoked)) revoked = data.registry.revoked;
      if (!updatedAt && data.registry.updatedAt) updatedAt = Number(data.registry.updatedAt || 0);
    }

    if (!Array.isArray(approved) && !Array.isArray(pending) && !Array.isArray(rejected) && !Array.isArray(revoked)) {
      return null;
    }

    return {
      approved: Array.isArray(approved) ? approved : [],
      pending: Array.isArray(pending) ? pending : [],
      rejected: Array.isArray(rejected) ? rejected : [],
      revoked: Array.isArray(revoked) ? revoked : [],
      updatedAt: Number(updatedAt || 0)
    };
  }

  function consumeAdminAutoOpenFlag(email, record) {
    var em = cleanEmail(email);
    if (!em || !record || record.role !== 'admin' || record.isPreset || isPresetAdminEmail(em)) {
      return false;
    }
    if (!record.notifyAdminOpen) {
      return false;
    }
    var markerTs = parseTs(record.approvedAtTs, record.approvedAt);
    var storageKey = 'kashin_admin_opened_' + em + '_' + markerTs;
    try {
      if (localStorage.getItem(storageKey) === '1') return false;
      localStorage.setItem(storageKey, '1');
      return true;
    } catch (e) {
      return true;
    }
  }

  function deleteUserLocalVault(email) {
    var em = cleanEmail(email);
    if (!em) return;
    try {
      localStorage.removeItem('kashin_vault_' + em);
      localStorage.removeItem('kashin_profiles_' + em);
    } catch (e) {}
    var raw = readStoredRawToken();
    var payload = raw ? decodeJwtPayload(raw) : null;
    if (payload && cleanEmail(payload.email) === em) {
      clearIdToken('vault_deleted');
    }
  }

  /* 舊版模組相容層（供未更動之其他腳本呼叫） */
  function getCloudSyncUrl() {
    var localA = String(localStorage.getItem('kashin_cloud_sync_url') || '').trim();
    var localB = String(localStorage.getItem('kashin_global_cloud_url') || '').trim();
    var preset = '';
    if (typeof SHARED_CLOUD_SYNC_URL === 'string' && SHARED_CLOUD_SYNC_URL.trim()) {
      preset = SHARED_CLOUD_SYNC_URL.trim();
    } else if (typeof DEFAULT_GAS_CLOUD_URL === 'string' && DEFAULT_GAS_CLOUD_URL.trim()) {
      preset = DEFAULT_GAS_CLOUD_URL.trim();
    }
    return localA || localB || preset;
  }

  function getAccountVault(email) {
    var em = cleanEmail(email);
    if (!em) return {};
    try { return JSON.parse(localStorage.getItem('kashin_vault_' + em) || '{}'); } catch (e) { return {}; }
  }

  function getLocalGlobalKeys() {
    try {
      var data = JSON.parse(localStorage.getItem(GLOBAL_KEYS_STORAGE_KEY) || '{"gemini":[],"groq":[]}');
      return {
        gemini: Array.isArray(data.gemini) ? data.gemini : [],
        groq: Array.isArray(data.groq) ? data.groq : [],
        openrouter: Array.isArray(data.openrouter) ? data.openrouter : [],
        hf: Array.isArray(data.hf) ? data.hf : [],
        mistral: Array.isArray(data.mistral) ? data.mistral : []
      };
    } catch (e) {
      return { gemini: [], groq: [], openrouter: [], hf: [], mistral: [] };
    }
  }

  function saveLocalGlobalKeys(obj) {
    try { localStorage.setItem(GLOBAL_KEYS_STORAGE_KEY, JSON.stringify(obj || {})); } catch (e) {}
  }

  function removeKeyFromLocalGlobalStore(targetKey) {
    var clean = String(targetKey || '').trim();
    if (!clean) return;
    var store = getLocalGlobalKeys();
    var changed = false;
    ['gemini', 'groq', 'openrouter', 'hf', 'mistral'].forEach(function (field) {
      if (Array.isArray(store[field])) {
        var next = store[field].filter(function (k) { return String(k || '').trim() !== clean; });
        if (next.length !== store[field].length) {
          store[field] = next;
          changed = true;
        }
      }
    });
    if (changed) saveLocalGlobalKeys(store);
  }

  function getKeysByType(type) {
    var k = String(type || '').toLowerCase();
    var appState = window.KashinApp && window.KashinApp.state ? window.KashinApp.state : null;
    if (appState) {
      if (k === 'gemini') return (appState.geminiKeys || []).slice();
      if (k === 'groq') return (appState.groqKeys || []).slice();
      if (k === 'openrouter') return (appState.openrouterKeys || []).slice();
      if (k === 'hf' || k === 'huggingface') return (appState.hfKeys || []).slice();
      if (k === 'mistral') return (appState.mistralKeys || []).slice();
    }
    var local = getLocalGlobalKeys();
    return Array.isArray(local[k]) ? local[k].slice() : [];
  }

  function maskKey(key) {
    var s = String(key || '');
    if (s.length <= 12) return s.slice(0, 4) + '***';
    return s.slice(0, 8) + '...' + s.slice(-4);
  }

  /* 匯出統一 Auth API */
  window.KashinAuth = {
    APP_VERSION: APP_VERSION,
    REGISTRY_STORAGE_KEY: REGISTRY_STORAGE_KEY,
    GLOBAL_KEYS_STORAGE_KEY: GLOBAL_KEYS_STORAGE_KEY,
    ID_TOKEN_STORAGE_KEY: ID_TOKEN_STORAGE_KEY,
    getPresetAdminEmails: getPresetAdminEmails,
    isPresetAdminEmail: isPresetAdminEmail,
    parseTs: parseTs,
    cleanEmail: cleanEmail,
    decodeJwtPayload: decodeJwtPayload,
    isIdTokenExpired: isIdTokenExpired,
    inspectIdToken: inspectIdToken,
    isIdTokenValid: isIdTokenValid,
    getRawIdToken: getRawIdToken,
    getIdToken: getIdToken,
    getIdTokenEmail: getIdTokenEmail,
    getIdTokenStatus: getIdTokenStatus,
    setIdToken: setIdToken,
    clearIdToken: clearIdToken,
    normalizeRegistry: normalizeRegistry,
    mergeRegistry: mergeRegistry,
    extractRemoteRegistry: extractRemoteRegistry,
    getUserRegistryDB: getUserRegistryDB,
    saveUserRegistryDB: saveUserRegistryDB,
    evaluateUserAccess: evaluateUserAccess,
    consumeAdminAutoOpenFlag: consumeAdminAutoOpenFlag,
    deleteUserLocalVault: deleteUserLocalVault,
    getLocalGlobalKeys: getLocalGlobalKeys,
    saveLocalGlobalKeys: saveLocalGlobalKeys,
    removeKeyFromLocalGlobalStore: removeKeyFromLocalGlobalStore
  };

  /* 向後相容全域函式名稱（實際流程由 app-core.js v1264 接管） */
  window.getUserRegistryDB = getUserRegistryDB;
  window.saveUserRegistryDB = saveUserRegistryDB;
  window.evaluateUserAccess = evaluateUserAccess;
  window.getCloudSyncUrl = getCloudSyncUrl;
  window.getAccountVault = getAccountVault;
  window.getLocalGlobalKeys = getLocalGlobalKeys;
  window.saveLocalGlobalKeys = saveLocalGlobalKeys;
  window.getKeysByType = getKeysByType;
  window.maskKey = maskKey;
  window.pushFullStateToCloud = function () {
    return typeof window.pushCloudVault === 'function' ? window.pushCloudVault(false) : Promise.resolve(false);
  };
  window.syncCloudKeysFromServer = function () {
    return typeof window.pullCloudVaultAndRender === 'function' ? window.pullCloudVaultAndRender(false) : Promise.resolve(false);
  };
  window.exportAccountBackup = function () {
    var em = (window.currentUser && window.currentUser.email) ? cleanEmail(window.currentUser.email) : 'guest';
    var backup = {
      version: APP_VERSION,
      email: em,
      exportedAt: new Date().toISOString(),
      vault: getAccountVault(em),
      keys: getLocalGlobalKeys(),
      registry: (window.currentUser && window.currentUser.isAdmin) ? getUserRegistryDB() : undefined
    };
    var blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = 'kashin-account-' + em.split('@')[0] + '.json';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
    if (typeof window.showToast === 'function') window.showToast('已匯出帳號完整備份檔');
  };
})();
