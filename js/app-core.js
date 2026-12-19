/* Kashin Assistant - 核心狀態、權限閘道與審核流程、雲端全資料同步、多供應商金鑰池 CRUD（v1267） */
(function () {
  'use strict';

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(function (regs) {
      for (var i = 0; i < regs.length; i++) { regs[i].unregister(); }
    }).catch(function () {});
  }

  var Auth = window.KashinAuth;

  var SPOTIFY_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.spotify.music';
  var LATEST_GAS_ENDPOINT = 'https://script.google.com/macros/s/AKfycbyCQLDBwKijl_E_fvIVwjLZLWcSKQGjxX0NtsyhXgOgOsGwi2wmyBrgeZSxm5suEqmO/exec';
  var RETIRED_GAS_TOKENS = [
    'AKfycbxvcoBGIL4-qsd4VlHWg6ocMCoNH-fcpGCGaS_ChaEO1bn6M2NmpFcIQ8cch3Ynj-r1',
    'AKfycbzNUS4eN_wNzolnBvu8trlbANKxuwdyRfbXS94Rdp1E4FGp4F9yjzupxQ7fepUVCjtT'
  ];

  var MAX_SYNC_MESSAGES = 500;
  var MAX_TOMBSTONE_KEYS = 250;
  var lastVisibilityCheckTs = 0;
  var armedRevokeEmail = '';
  var armedRevokeTimer = null;
  var memorySession = null;
  var gsiInitializedClientId = '';
  var gsiPollTimer = null;
  var gsiPollAttempts = 0;
  var lastReauthPromptTs = 0;
  var lastAuthToastTs = 0;

  var OUTLINE_MIC_SVG = '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="11" rx="3"></rect><path d="M5 10a7 7 0 0 0 14 0"></path><path d="M12 17v4M8 21h8"></path></svg>';
  var OUTLINE_STOP_SVG = '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>';

  /* 多供應商統一註冊表（決定列表順序與自動備援優先權） */
  var PROVIDERS = [
    { type: 'Gemini', label: 'Gemini', stateKey: 'geminiKeys', windowKey: 'geminiKeys', sharedField: 'gemini' },
    { type: 'Groq', label: 'Groq', stateKey: 'groqKeys', windowKey: 'groqKeys', sharedField: 'groq' },
    { type: 'OpenRouter', label: 'OpenRouter', stateKey: 'openrouterKeys', windowKey: 'openrouterKeys', sharedField: 'openrouter' },
    { type: 'HuggingFace', label: 'Hugging Face', stateKey: 'hfKeys', windowKey: 'hfKeys', sharedField: 'hf' },
    { type: 'Mistral', label: 'Mistral AI', stateKey: 'mistralKeys', windowKey: 'mistralKeys', sharedField: 'mistral' }
  ];

  function getProviderMeta(type) {
    var norm = normalizeProviderType(type);
    for (var i = 0; i < PROVIDERS.length; i++) {
      if (PROVIDERS[i].type === norm) return PROVIDERS[i];
    }
    return null;
  }

  function normalizeProviderType(raw) {
    var s = String(raw || '').trim().toLowerCase().replace(/[\s_\-]+/g, '');
    if (!s || s === 'auto') return '';
    if (s === 'gemini' || s === 'google' || s === 'googlegemini') return 'Gemini';
    if (s === 'groq') return 'Groq';
    if (s === 'openrouter' || s === 'or') return 'OpenRouter';
    if (s === 'huggingface' || s === 'hf') return 'HuggingFace';
    if (s === 'mistral' || s === 'mistralai') return 'Mistral';
    return '';
  }

  var state = {
    messages: [],
    geminiKeys: [],
    groqKeys: [],
    openrouterKeys: [],
    hfKeys: [],
    mistralKeys: [],
    removedKeys: [],
    keyStatuses: {},
    discoveredGeminiModels: null,
    discoveredGroqModels: null,
    discoveredOpenRouterModels: null,
    discoveredHfModels: null,
    discoveredMistralModels: null,
    boundApps: [],
    savedPlaces: [],
    approvedUsers: [],
    alarms: [],
    weatherSchedule: null,
    mailAccounts: [],
    localCalendarEvents: [],
    uiPrefs: { lowPowerMode: true },
    extraVaultFields: {},
    pendingAttachments: [],
    pendingSpotifyResults: [],
    spotifyIdCache: {},
    lastRouteContext: null,
    activeFilter: 'all',
    searchQuery: '',
    isSending: false,
    contextMsgIndex: -1
  };

  /* 基礎安全與識別輔助函式 */
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escapeAttr(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isSafeHttpUrl(rawUrl) {
    var clean = String(rawUrl || '').trim();
    return /^https?:\/\//i.test(clean);
  }

  function makeMsgId() {
    return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function buildLegacyMessageKey(m) {
    if (!m || typeof m !== 'object') return '';
    return String(m.role || '') + '|' + String(m.timestamp || '') + '|' + String(m.content || '').slice(0, 80);
  }

  function buildMessageKey(m) {
    if (!m || typeof m !== 'object') return '';
    if (m.id) return 'id:' + String(m.id);
    return buildLegacyMessageKey(m);
  }

  function ensureExtraVaultObject() {
    if (!state.extraVaultFields || typeof state.extraVaultFields !== 'object') {
      state.extraVaultFields = {};
    }
    return state.extraVaultFields;
  }

  function mergeTombstoneMap(localMap, remoteMap, maxCount) {
    var out = {};
    var limit = maxCount || MAX_TOMBSTONE_KEYS;
    var applyMap = function (src) {
      if (!src || typeof src !== 'object' || Array.isArray(src)) return;
      var keys = Object.keys(src);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        var ts = Number(src[k] || 0);
        if (!k || !isFinite(ts) || ts <= 0) continue;
        if (!out[k] || ts > out[k]) out[k] = ts;
      }
    };
    applyMap(localMap);
    applyMap(remoteMap);

    var entries = Object.keys(out)
      .map(function (k) { return [k, out[k]]; })
      .sort(function (a, b) { return a[1] - b[1]; })
      .slice(-limit);
    var trimmed = {};
    for (var j = 0; j < entries.length; j++) {
      trimmed[entries[j][0]] = entries[j][1];
    }
    return trimmed;
  }

  function recordTombstoneKey(fieldName, key, ts) {
    if (!key) return;
    var extra = ensureExtraVaultObject();
    var map = (extra[fieldName] && typeof extra[fieldName] === 'object') ? extra[fieldName] : {};
    var patch = {};
    patch[key] = Number(ts || Date.now());
    extra[fieldName] = mergeTombstoneMap(map, patch, MAX_TOMBSTONE_KEYS);
  }

  function getTotalKeyCount() {
    var total = 0;
    for (var i = 0; i < PROVIDERS.length; i++) {
      total += (state[PROVIDERS[i].stateKey] || []).length;
    }
    return total;
  }

  function isCurrentUserAdmin() {
    return Boolean(window.currentUser && window.currentUser.isAdmin === true);
  }

  function clearInMemoryPersonalState() {
    state.messages = [];
    state.boundApps = [];
    state.savedPlaces = [];
    state.alarms = [];
    state.weatherSchedule = null;
    state.mailAccounts = [];
    state.localCalendarEvents = [];
    state.extraVaultFields = {};
    state.pendingAttachments = [];
    state.pendingSpotifyResults = [];
    state.lastRouteContext = null;
    window.messagesState = state.messages;
  }

  /* 基礎工具函式 */
  window.autoResizeComposerInput = function () {
    var el = document.getElementById('input');
    if (!el) return;
    el.style.height = '38px';
    if (el.value) {
      var nextH = Math.min(el.scrollHeight, 120);
      el.style.height = Math.max(38, nextH) + 'px';
    }
  };

  window.handleComposerInputChange = function () {
    window.autoResizeComposerInput();
  };

  async function fetchWithTimeout(url, options, timeoutMs) {
    var ms = timeoutMs || 12000;
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timerId = null;
    if (controller) {
      options = Object.assign({}, options, { signal: controller.signal });
      timerId = setTimeout(function () {
        try { controller.abort(); } catch (e) {}
      }, ms);
    }
    try {
      return await fetch(url, options);
    } catch (err) {
      if (err && err.name === 'AbortError') {
        throw new Error('連線逾時（超過 ' + (ms / 1000) + ' 秒）');
      }
      throw err;
    } finally {
      if (timerId) clearTimeout(timerId);
    }
  }

  function loadRemovedKeys() {
    try {
      var raw = JSON.parse(localStorage.getItem('kashin_removed_keys') || '[]');
      if (Array.isArray(raw)) {
        for (var i = 0; i < raw.length; i++) {
          var k = String(raw[i] || '').trim();
          if (k && state.removedKeys.indexOf(k) === -1) state.removedKeys.push(k);
        }
      }
    } catch (e) {}
  }

  function saveRemovedKeys() {
    try {
      localStorage.setItem('kashin_removed_keys', JSON.stringify(state.removedKeys));
    } catch (e) {}
  }

  function registerRemovedKeys(keysArr) {
    if (!Array.isArray(keysArr) || keysArr.length === 0) return false;
    var changed = false;
    for (var i = 0; i < keysArr.length; i++) {
      var cleanRm = String(keysArr[i] || '').trim();
      if (cleanRm && state.removedKeys.indexOf(cleanRm) === -1) {
        state.removedKeys.push(cleanRm);
        changed = true;
      }
      if (cleanRm && Auth && typeof Auth.removeKeyFromLocalGlobalStore === 'function') {
        Auth.removeKeyFromLocalGlobalStore(cleanRm);
      }
    }
    if (changed) {
      saveRemovedKeys();
    }
    pruneRemovedKeysFromState();
    return changed;
  }

  function pruneRemovedKeysFromState() {
    if (!Array.isArray(state.removedKeys) || state.removedKeys.length === 0) return;
    PROVIDERS.forEach(function (p) {
      state[p.stateKey] = (state[p.stateKey] || []).filter(function (k) {
        return state.removedKeys.indexOf(k) === -1;
      });
    });
  }

  function getSharedKeysSnapshot() {
    var snap = {};
    PROVIDERS.forEach(function (p) {
      snap[p.sharedField] = (state[p.stateKey] || []).slice();
    });
    return snap;
  }

  function normalizeUrl(raw) {
    return String(raw || '').trim().replace(/^http:\/\//i, 'https://').replace(/^Https:\/\//, 'https://');
  }

  function isRetiredGasUrl(url) {
    for (var i = 0; i < RETIRED_GAS_TOKENS.length; i++) {
      if (url.indexOf(RETIRED_GAS_TOKENS[i]) !== -1) return true;
    }
    return false;
  }

  function getGasUrl() {
    var fromStorageA = normalizeUrl(localStorage.getItem('kashin_cloud_sync_url') || '');
    var fromStorageB = normalizeUrl(localStorage.getItem('kashin_global_cloud_url') || '');
    var fromStorage = fromStorageA || fromStorageB;
    if (fromStorage && isRetiredGasUrl(fromStorage)) {
      try {
        localStorage.setItem('kashin_cloud_sync_url', LATEST_GAS_ENDPOINT);
        localStorage.removeItem('kashin_global_cloud_url');
      } catch (e) {}
      return LATEST_GAS_ENDPOINT;
    }
    var fromCfg = (typeof DEFAULT_GAS_CLOUD_URL !== 'undefined' && DEFAULT_GAS_CLOUD_URL)
      ? normalizeUrl(DEFAULT_GAS_CLOUD_URL)
      : ((typeof SHARED_CLOUD_SYNC_URL !== 'undefined' && SHARED_CLOUD_SYNC_URL)
        ? normalizeUrl(SHARED_CLOUD_SYNC_URL)
        : '');
    if (fromCfg && isRetiredGasUrl(fromCfg)) {
      fromCfg = LATEST_GAS_ENDPOINT;
    }
    var resolved = fromStorage || fromCfg || LATEST_GAS_ENDPOINT;
    if (!fromStorageA) {
      try { localStorage.setItem('kashin_cloud_sync_url', resolved); } catch (e) {}
    }
    return resolved;
  }

  /* JWT 與工作階段管理（嚴格校驗 idToken、保留記憶體備援與失效清除機制） */
  function getGoogleClientId() {
    var cid = '';
    if (typeof DEFAULT_GOOGLE_CLIENT_ID !== 'undefined' && DEFAULT_GOOGLE_CLIENT_ID) {
      cid = String(DEFAULT_GOOGLE_CLIENT_ID).trim();
    } else if (typeof window.DEFAULT_GOOGLE_CLIENT_ID === 'string' && window.DEFAULT_GOOGLE_CLIENT_ID.trim()) {
      cid = window.DEFAULT_GOOGLE_CLIENT_ID.trim();
    } else if (typeof GOOGLE_CLIENT_ID !== 'undefined' && GOOGLE_CLIENT_ID) {
      cid = String(GOOGLE_CLIENT_ID).trim();
    } else if (typeof window.GOOGLE_CLIENT_ID === 'string' && window.GOOGLE_CLIENT_ID.trim()) {
      cid = window.GOOGLE_CLIENT_ID.trim();
    }
    if (!cid || cid.indexOf('YOUR_GOOGLE_CLIENT_ID') !== -1) return '';
    return cid;
  }

  function normalizeRawToken(raw) {
    if (!raw) return '';
    if (typeof raw === 'object' && typeof raw.credential === 'string') {
      raw = raw.credential;
    }
    if (typeof raw !== 'string') return '';
    var s = raw.trim().replace(/^Bearer\s+/i, '').trim();
    if (!s || s === 'null' || s === 'undefined') return '';
    return s;
  }

  function decodeJwtPayload(token) {
    var clean = normalizeRawToken(token);
    if (!clean) return null;
    if (Auth && typeof Auth.decodeJwtPayload === 'function') {
      var authDecoded = Auth.decodeJwtPayload(clean);
      if (authDecoded && typeof authDecoded === 'object' && !Array.isArray(authDecoded)) {
        return authDecoded;
      }
      return null;
    }
    try {
      var parts = clean.split('.');
      if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return null;
      var base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      var pad = base64.length % 4;
      if (pad === 1) return null;
      if (pad > 0) base64 += new Array(5 - pad).join('=');
      var bin = atob(base64);
      var jsonPayload = '';
      if (typeof TextDecoder !== 'undefined') {
        var bytes = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        jsonPayload = new TextDecoder('utf-8').decode(bytes);
      } else {
        jsonPayload = decodeURIComponent(bin.split('').map(function (c) {
          return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
        }).join(''));
      }
      var obj = JSON.parse(jsonPayload);
      return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : null;
    } catch (e) {
      return null;
    }
  }

  function isJwtUnexpired(token, skewSec) {
    var clean = normalizeRawToken(token);
    if (!clean) return false;
    var skew = (typeof skewSec === 'number' && isFinite(skewSec)) ? skewSec : 30;
    var payload = decodeJwtPayload(clean);
    if (!payload) return false;
    if (payload.exp === undefined || payload.exp === null || payload.exp === '') return false;
    var expNum = Number(payload.exp);
    if (!isFinite(expNum) || expNum <= 0) return false;
    var expMs = expNum > 1e12 ? expNum : (expNum * 1000);
    return expMs > (Date.now() + skew * 1000);
  }

  function inspectTokenForEmail(token, expectedEmail) {
    var clean = normalizeRawToken(token);
    var targetEmail = String(expectedEmail || '').trim().toLowerCase();
    var clientId = getGoogleClientId();
    if (!clean) return { ok: false, reason: 'missing', payload: null };

    if (Auth && typeof Auth.inspectIdToken === 'function') {
      return Auth.inspectIdToken(clean, {
        expectedEmail: targetEmail,
        expectedClientId: clientId,
        skewSec: 30
      });
    }

    var payload = decodeJwtPayload(clean);
    if (!payload) return { ok: false, reason: 'malformed', payload: null };
    if (payload.iss && payload.iss !== 'accounts.google.com' && payload.iss !== 'https://accounts.google.com') {
      return { ok: false, reason: 'invalid_issuer', payload: payload };
    }
    if (payload.email_verified === false || payload.email_verified === 'false') {
      return { ok: false, reason: 'unverified_email', payload: payload };
    }
    if (clientId && payload.aud && String(payload.aud).trim() !== clientId) {
      return { ok: false, reason: 'aud_mismatch', payload: payload };
    }
    if (!isJwtUnexpired(clean, 30)) {
      return { ok: false, reason: 'expired', payload: payload };
    }
    if (targetEmail) {
      if (!payload.email || String(payload.email).trim().toLowerCase() !== targetEmail) {
        return { ok: false, reason: 'email_mismatch', payload: payload };
      }
    }
    return { ok: true, reason: 'ok', payload: payload };
  }

  function isValidTokenForEmail(token, expectedEmail) {
    return inspectTokenForEmail(token, expectedEmail).ok;
  }

  function formatAuthReasonZh(reason) {
    if (reason === 'expired') return '憑證已過期（若剛登入即失效，請確認裝置日期與時間是否自動校時）';
    if (reason === 'aud_mismatch') return 'Google Client ID 與憑證不符（aud mismatch）';
    if (reason === 'unverified_email') return '此 Google 帳號信箱尚未驗證';
    if (reason === 'invalid_issuer') return '憑證發行來源異常';
    if (reason === 'email_mismatch') return '憑證帳號與目前登入信箱不一致';
    if (reason === 'malformed') return '憑證格式損毀或無效';
    return '尚未取得有效的 Google 登入憑證';
  }

  function isMissingAuthError(msg, rawResp) {
    var code = rawResp && rawResp.code ? String(rawResp.code).toUpperCase() : '';
    if (code === 'AUTH_REQUIRED' || code === 'INVALID_ID_TOKEN' || code === 'TOKEN_EXPIRED' || code === 'MISSING_TOKEN') {
      return true;
    }
    return /Google\s*登入憑證|id[_\s]?Token|憑證已過期|憑證無效|尚未提供.*憑證|invalid\s*token|token\s*expired|missing.*token|aud\s*mismatch|tokeninfo|未登入|需重新登入/i.test(String(msg || ''));
  }

  function readRawStoredTokenForEmail(email) {
    if (!Auth || typeof Auth.getIdToken !== 'function') return '';
    var raw = normalizeRawToken(Auth.getIdToken({
      expectedEmail: email || '',
      expectedClientId: getGoogleClientId(),
      skewSec: 30
    }));
    if (raw && isValidTokenForEmail(raw, email)) return raw;
    return '';
  }

  function resolveActiveEmail() {
    if (window.currentUser && window.currentUser.email) {
      return String(window.currentUser.email).trim().toLowerCase();
    }
    if (memorySession && memorySession.email) {
      return String(memorySession.email).trim().toLowerCase();
    }
    try {
      var saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
      if (saved && saved.email) return String(saved.email).trim().toLowerCase();
    } catch (e) {}
    return '';
  }

  function getSavedSession() {
    var saved = null;
    try {
      saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
    } catch (e) {}
    if ((!saved || !saved.email) && memorySession && memorySession.email) {
      saved = memorySession;
    }
    if (!saved || !saved.email) return null;

    var cleanEmail = String(saved.email).trim().toLowerCase();
    var out = {
      email: cleanEmail,
      name: saved.name || cleanEmail.split('@')[0],
      picture: saved.picture || '4893.png'
    };
    if (saved.idToken && isValidTokenForEmail(saved.idToken, cleanEmail)) {
      out.idToken = normalizeRawToken(saved.idToken);
    } else if (!saved.clearToken) {
      var authToken = readRawStoredTokenForEmail(cleanEmail);
      if (authToken) out.idToken = authToken;
    }
    return out;
  }

  function getActiveIdToken(expectedEmail) {
    var targetEmail = String(expectedEmail || resolveActiveEmail() || '').trim().toLowerCase();
    if (window.currentUser && window.currentUser.clearToken && String(window.currentUser.email || '').trim().toLowerCase() === targetEmail) {
      return '';
    }
    if (window.currentUser && window.currentUser.idToken && isValidTokenForEmail(window.currentUser.idToken, targetEmail)) {
      return normalizeRawToken(window.currentUser.idToken);
    }
    var authStored = readRawStoredTokenForEmail(targetEmail);
    if (authStored) {
      if (window.currentUser && String(window.currentUser.email || '').trim().toLowerCase() === targetEmail && !window.currentUser.clearToken) {
        window.currentUser.idToken = authStored;
      }
      return authStored;
    }
    var saved = getSavedSession();
    if (saved && saved.idToken && isValidTokenForEmail(saved.idToken, targetEmail)) {
      if (window.currentUser && String(window.currentUser.email || '').trim().toLowerCase() === targetEmail && !window.currentUser.clearToken) {
        window.currentUser.idToken = saved.idToken;
      }
      return saved.idToken;
    }
    return '';
  }

  function attachAuthFields(payloadObj) {
    var targetEmail = (payloadObj && (payloadObj.requestedBy || payloadObj.email))
      ? (payloadObj.requestedBy || payloadObj.email)
      : resolveActiveEmail();
    var token = getActiveIdToken(targetEmail);
    if (token && payloadObj && typeof payloadObj === 'object') {
      payloadObj.idToken = token;
    }
    return payloadObj;
  }

  function saveMinimalSession(profile) {
    if (!profile || !profile.email) return;
    var cleanEmail = String(profile.email).trim().toLowerCase();
    var clean = {
      email: cleanEmail,
      name: profile.name || cleanEmail.split('@')[0],
      picture: profile.picture || '4893.png'
    };
    var isSameCurrentUser = Boolean(
      window.currentUser && String(window.currentUser.email || '').trim().toLowerCase() === cleanEmail
    );

    if (profile.clearToken) {
      if (isSameCurrentUser) {
        delete window.currentUser.idToken;
        window.currentUser.clearToken = true;
      }
      if (Auth && typeof Auth.clearIdToken === 'function') Auth.clearIdToken('fallback_login');
      memorySession = Object.assign({}, clean, { clearToken: true });
      try { localStorage.setItem('kashin_google_session', JSON.stringify(clean)); } catch (e) {}
      return;
    }

    var candidateToken = normalizeRawToken(profile.idToken);
    if (!candidateToken && isSameCurrentUser && !window.currentUser.clearToken) {
      candidateToken = normalizeRawToken(window.currentUser.idToken);
    }
    if (!candidateToken) {
      var prev = getSavedSession();
      if (prev && prev.email === cleanEmail && prev.idToken) {
        candidateToken = normalizeRawToken(prev.idToken);
      }
    }
    if (!candidateToken) {
      candidateToken = readRawStoredTokenForEmail(cleanEmail);
    }

    if (candidateToken && isValidTokenForEmail(candidateToken, cleanEmail)) {
      clean.idToken = candidateToken;
      if (isSameCurrentUser) {
        delete window.currentUser.clearToken;
        window.currentUser.idToken = candidateToken;
      }
      if (Auth && typeof Auth.setIdToken === 'function') {
        Auth.setIdToken(candidateToken, {
          expectedEmail: cleanEmail,
          expectedClientId: getGoogleClientId()
        });
      }
      memorySession = Object.assign({}, clean);
    } else {
      if (isSameCurrentUser) {
        delete window.currentUser.idToken;
      }
      if (Auth && typeof Auth.clearIdToken === 'function') {
        Auth.clearIdToken('invalid_or_missing');
      }
      memorySession = Object.assign({}, clean);
    }
    try { localStorage.setItem('kashin_google_session', JSON.stringify(clean)); } catch (e) {}
  }

  function clearRejectedToken(targetEmail, sentToken, reason) {
    var cleanEmail = String(targetEmail || resolveActiveEmail() || '').trim().toLowerCase();
    var sent = normalizeRawToken(sentToken);
    if (!sent) return;

    if (window.currentUser && String(window.currentUser.email || '').trim().toLowerCase() === cleanEmail) {
      if (normalizeRawToken(window.currentUser.idToken) === sent) {
        delete window.currentUser.idToken;
      }
    }
    if (memorySession && memorySession.email === cleanEmail && normalizeRawToken(memorySession.idToken) === sent) {
      delete memorySession.idToken;
    }
    try {
      var rawSaved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
      if (rawSaved && String(rawSaved.email || '').trim().toLowerCase() === cleanEmail && normalizeRawToken(rawSaved.idToken) === sent) {
        delete rawSaved.idToken;
        localStorage.setItem('kashin_google_session', JSON.stringify(rawSaved));
      }
    } catch (e) {}
    if (Auth && typeof Auth.clearIdToken === 'function') {
      var currentStored = normalizeRawToken(Auth.getIdToken && Auth.getIdToken());
      if (!currentStored || currentStored === sent) {
        Auth.clearIdToken(reason || 'server_rejected');
      }
    }
  }

  function updateRegisterReauthHint(email) {
    var regEl = document.getElementById('register-screen');
    var banner = document.getElementById('reg-status-banner');
    if (!regEl || !banner || !banner.parentNode) return;

    var wrap = document.getElementById('reg-reauth-wrap');
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.id = 'reg-reauth-wrap';
      wrap.style.cssText = 'display:none;margin:10px 0 6px;text-align:center;';
      var note = document.createElement('div');
      note.style.cssText = 'font-size:12px;color:#fcd34d;margin-bottom:6px;';
      note.textContent = 'Google 登入憑證已過期或缺失，請重新驗證後再送出申請或檢查狀態';
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pill-btn compact-pill primary-btn';
      btn.textContent = '重新驗證 Google 登入';
      btn.addEventListener('click', function () {
        if (typeof window.refreshGoogleIdToken === 'function') {
          window.refreshGoogleIdToken();
        }
      });
      wrap.appendChild(note);
      wrap.appendChild(btn);
      banner.parentNode.insertBefore(wrap, banner.nextSibling);
    }

    var activeEmail = String(email || resolveActiveEmail() || '').trim().toLowerCase();
    var hasValidToken = Boolean(activeEmail && getActiveIdToken(activeEmail));
    wrap.style.display = (activeEmail && !hasValidToken) ? 'block' : 'none';
  }

  function handleAuthErrorFromServer(errMsg, targetEmail, sentToken, opts) {
    var options = opts || {};
    if (sentToken) {
      clearRejectedToken(targetEmail, sentToken, 'server_rejected');
    }
    var badge = document.getElementById('sync-status-badge');
    if (badge && !options.skipBadge) {
      badge.textContent = '狀態：請重新以 Google 登入（憑證缺失或已過期）';
    }
    updateRegisterReauthHint(targetEmail);
    if (!options.silent) {
      var now = Date.now();
      if (now - lastAuthToastTs > 8000) {
        lastAuthToastTs = now;
        window.showToast('Google 登入憑證無效或已過期，請重新以 Google 登入以恢復雲端同步');
      }
      if (!(window.currentUser && window.currentUser.clearToken) && typeof window.promptGoogleReauth === 'function') {
        window.promptGoogleReauth({ silent: true });
      }
    }
  }

  /* 金鑰解析與多供應商池管理 */
  function extractKeyEntry(entry, forcedProvider) {
    if (!entry) return { key: '', provider: '' };
    var rawKey = '';
    var entryProvider = typeof forcedProvider === 'string' ? normalizeProviderType(forcedProvider) : '';

    if (typeof entry === 'string') {
      rawKey = entry.trim();
    } else if (typeof entry === 'object') {
      rawKey = String(entry.key || entry.apiKey || entry.api_key || entry.token || entry.value || '').trim();
      if (!entryProvider) {
        entryProvider = normalizeProviderType(entry.provider || entry.type || entry.vendor || '');
      }
    }

    var tagMatch = rawKey.match(/^(gemini|google|groq|openrouter|or|huggingface|hf|mistral|mistralai)\s*:\s*(.+)$/i);
    if (tagMatch) {
      if (!entryProvider) entryProvider = normalizeProviderType(tagMatch[1]);
      rawKey = tagMatch[2].trim();
    }

    return { key: rawKey, provider: entryProvider };
  }

  function detectKeyProvider(cleanKey, explicitProvider, allowUnprefixedMistral) {
    var norm = normalizeProviderType(explicitProvider);
    if (norm) return norm;
    if (cleanKey.indexOf('AIza') === 0) return 'Gemini';
    if (cleanKey.indexOf('gsk_') === 0) return 'Groq';
    if (/^sk-or-/i.test(cleanKey)) return 'OpenRouter';
    if (/^hf_/i.test(cleanKey)) return 'HuggingFace';
    if (allowUnprefixedMistral && /^[A-Za-z0-9]{32}$/.test(cleanKey)) return 'Mistral';
    return '';
  }

  function registerRawKey(rawEntry, forcedProvider, options) {
    var opts = options || {};
    var parsed = extractKeyEntry(rawEntry, forcedProvider);
    var clean = parsed.key;
    if (!clean || clean.length < 16 || clean.indexOf('YOUR_') !== -1 || clean.indexOf('在這裡貼上') !== -1) return '';
    if (!opts.allowRemoved && state.removedKeys.indexOf(clean) !== -1) return '';

    var providerType = detectKeyProvider(clean, parsed.provider, Boolean(opts.allowUnprefixedMistral));
    var meta = getProviderMeta(providerType);
    if (!meta) return '';

    var list = state[meta.stateKey];
    if (list.indexOf(clean) === -1) {
      list.push(clean);
      return meta.type;
    }
    return '';
  }

  function registerKeyPool(pool, forcedProvider) {
    if (Array.isArray(pool)) {
      pool.forEach(function (item) { registerRawKey(item, forcedProvider); });
    } else if (typeof pool === 'string') {
      pool.split(/[\s,;]+/).forEach(function (item) { registerRawKey(item, forcedProvider); });
    }
  }

  function registerSharedKeysObject(sharedKeysObj) {
    var obj = sharedKeysObj;
    if (typeof obj === 'string') {
      try { obj = JSON.parse(obj); } catch (e) { obj = null; }
    }
    if (!obj || typeof obj !== 'object') return;
    registerKeyPool(obj.gemini, 'Gemini');
    registerKeyPool(obj.groq, 'Groq');
    registerKeyPool(obj.openrouter, 'OpenRouter');
    registerKeyPool(obj.hf || obj.huggingface, 'HuggingFace');
    registerKeyPool(obj.mistral, 'Mistral');
  }

  function harvestAllAvailableKeys() {
    loadRemovedKeys();
    var prevSnapshot = {};
    PROVIDERS.forEach(function (p) {
      prevSnapshot[p.stateKey] = (state[p.stateKey] || []).slice();
      state[p.stateKey] = [];
    });
    PROVIDERS.forEach(function (p) {
      prevSnapshot[p.stateKey].forEach(function (k) {
        registerRawKey(k, p.type);
      });
    });

    registerKeyPool(window.SHARED_GEMINI_KEYS, 'Gemini');
    registerKeyPool(window.GEMINI_KEYS, 'Gemini');
    registerKeyPool(window.GEMINI_API_KEYS, 'Gemini');
    registerKeyPool(window.DEFAULT_GEMINI_KEYS, 'Gemini');
    registerKeyPool(window.geminiKeys, 'Gemini');
    registerRawKey(window.GEMINI_API_KEY, 'Gemini');
    registerRawKey(window.DEFAULT_GEMINI_KEY, 'Gemini');

    registerKeyPool(window.SHARED_GROQ_KEYS, 'Groq');
    registerKeyPool(window.GROQ_KEYS, 'Groq');
    registerKeyPool(window.GROQ_API_KEYS, 'Groq');
    registerKeyPool(window.DEFAULT_GROQ_KEYS, 'Groq');
    registerKeyPool(window.groqKeys, 'Groq');
    registerRawKey(window.GROQ_API_KEY, 'Groq');
    registerRawKey(window.DEFAULT_GROQ_KEY, 'Groq');

    registerKeyPool(window.SHARED_OPENROUTER_KEYS, 'OpenRouter');
    registerKeyPool(window.OPENROUTER_KEYS, 'OpenRouter');
    registerKeyPool(window.OPENROUTER_API_KEYS, 'OpenRouter');
    registerKeyPool(window.DEFAULT_OPENROUTER_KEYS, 'OpenRouter');
    registerKeyPool(window.openrouterKeys, 'OpenRouter');
    registerRawKey(window.OPENROUTER_API_KEY, 'OpenRouter');
    registerRawKey(window.DEFAULT_OPENROUTER_KEY, 'OpenRouter');

    registerKeyPool(window.SHARED_HF_KEYS, 'HuggingFace');
    registerKeyPool(window.HF_KEYS, 'HuggingFace');
    registerKeyPool(window.HUGGINGFACE_KEYS, 'HuggingFace');
    registerKeyPool(window.HUGGINGFACE_API_KEYS, 'HuggingFace');
    registerKeyPool(window.DEFAULT_HF_KEYS, 'HuggingFace');
    registerKeyPool(window.hfKeys, 'HuggingFace');
    registerRawKey(window.HF_API_KEY, 'HuggingFace');
    registerRawKey(window.HUGGINGFACE_API_KEY, 'HuggingFace');
    registerRawKey(window.DEFAULT_HF_KEY, 'HuggingFace');

    registerKeyPool(window.SHARED_MISTRAL_KEYS, 'Mistral');
    registerKeyPool(window.MISTRAL_KEYS, 'Mistral');
    registerKeyPool(window.MISTRAL_API_KEYS, 'Mistral');
    registerKeyPool(window.DEFAULT_MISTRAL_KEYS, 'Mistral');
    registerKeyPool(window.mistralKeys, 'Mistral');
    registerRawKey(window.MISTRAL_API_KEY, 'Mistral');
    registerRawKey(window.DEFAULT_MISTRAL_KEY, 'Mistral');

    registerKeyPool(window.API_KEYS, '');
    registerKeyPool(window.apiKeys, '');

    if (Auth && typeof Auth.getLocalGlobalKeys === 'function') {
      registerSharedKeysObject(Auth.getLocalGlobalKeys());
    }

    // 排除帳號 vault、工作階段與系統資料庫，避免跨帳號誤撈或從對話內容復活廢棄金鑰
    try {
      for (var idx = 0; idx < localStorage.length; idx++) {
        var storageKey = localStorage.key(idx);
        if (!storageKey
          || storageKey === 'kashin_removed_keys'
          || storageKey === 'kashin_user_registry_db'
          || storageKey === 'kashin_google_session'
          || storageKey === 'kashin_google_id_token'
          || storageKey === 'kashin_saved_places'
          || storageKey.indexOf('kashin_vault_') === 0) {
          continue;
        }
        var rawVal = localStorage.getItem(storageKey) || '';
        var geminiMatches = rawVal.match(/AIza[0-9A-Za-z\-_]{25,}/g);
        if (geminiMatches) geminiMatches.forEach(function (m) { registerRawKey(m, 'Gemini'); });
        var groqMatches = rawVal.match(/gsk_[0-9A-Za-z\-_]{25,}/g);
        if (groqMatches) groqMatches.forEach(function (m) { registerRawKey(m, 'Groq'); });
        var orMatches = rawVal.match(/sk-or-(?:v1-)?[0-9A-Za-z\-_]{20,}/g);
        if (orMatches) orMatches.forEach(function (m) { registerRawKey(m, 'OpenRouter'); });
        var hfMatches = rawVal.match(/hf_[0-9A-Za-z]{20,}/g);
        if (hfMatches) hfMatches.forEach(function (m) { registerRawKey(m, 'HuggingFace'); });
      }
    } catch (e) {}

    pruneRemovedKeysFromState();

    PROVIDERS.forEach(function (p) {
      window[p.windowKey] = state[p.stateKey];
    });
  }

  window.showToast = function (msg) {
    var el = document.getElementById('toast-banner');
    if (!el) return;
    el.textContent = String(msg || '');
    el.classList.add('show');
    clearTimeout(window.__toastTimer);
    window.__toastTimer = setTimeout(function () {
      el.classList.remove('show');
    }, 3200);
  };

  function mergeUniqueItems(baseArr, addArr, keyFn) {
    var map = {};
    var out = [];
    var i, item, k;
    for (i = 0; i < baseArr.length; i++) {
      item = baseArr[i];
      if (!item) continue;
      k = keyFn(item);
      map[k] = out.length;
      out.push(item);
    }
    for (i = 0; i < addArr.length; i++) {
      item = addArr[i];
      if (!item) continue;
      k = keyFn(item);
      if (map[k] === undefined) {
        map[k] = out.length;
        out.push(item);
      }
    }
    return out;
  }

  function mergeMessages(baseArr, addArr) {
    var extra = ensureExtraVaultObject();
    var deletedMap = (extra.deletedMessageKeys && typeof extra.deletedMessageKeys === 'object') ? extra.deletedMessageKeys : {};
    var unstarMap = (extra.unstarredMessageKeys && typeof extra.unstarredMessageKeys === 'object') ? extra.unstarredMessageKeys : {};

    var out = [];
    var byPrimary = {};
    var byLegacy = {};

    var isDeleted = function (m) {
      var pk = buildMessageKey(m);
      var lk = buildLegacyMessageKey(m);
      return Boolean((pk && deletedMap[pk]) || (lk && deletedMap[lk]));
    };

    var getUnstarTs = function (m) {
      var pk = buildMessageKey(m);
      var lk = buildLegacyMessageKey(m);
      return Math.max(Number((pk && unstarMap[pk]) || 0), Number((lk && unstarMap[lk]) || 0));
    };

    var indexMsg = function (idx, m) {
      var pk = buildMessageKey(m);
      var lk = buildLegacyMessageKey(m);
      if (pk) byPrimary[pk] = idx;
      if (lk && byLegacy[lk] === undefined) byLegacy[lk] = idx;
    };

    var findIdx = function (m) {
      var pk = buildMessageKey(m);
      if (pk && byPrimary[pk] !== undefined) return byPrimary[pk];
      var lk = buildLegacyMessageKey(m);
      if (lk && byLegacy[lk] !== undefined) return byLegacy[lk];
      return -1;
    };

    var i, item, copy, hitIdx;
    for (i = 0; i < baseArr.length; i++) {
      item = baseArr[i];
      if (!item || isDeleted(item)) continue;
      hitIdx = findIdx(item);
      if (hitIdx !== -1) continue;
      copy = Object.assign({}, item);
      var bUnstarTs = getUnstarTs(copy);
      if (bUnstarTs > 0 && bUnstarTs >= Number(copy.starredUpdatedAt || 0)) {
        copy.starred = false;
      }
      indexMsg(out.length, copy);
      out.push(copy);
    }

    for (i = 0; i < addArr.length; i++) {
      item = addArr[i];
      if (!item || isDeleted(item)) continue;
      hitIdx = findIdx(item);
      if (hitIdx !== -1) {
        var existing = out[hitIdx];
        if (!existing.id && item.id) {
          existing.id = item.id;
          indexMsg(hitIdx, existing);
        }
        var exStarTs = Number(existing.starredUpdatedAt || 0);
        var inStarTs = Number(item.starredUpdatedAt || 0);
        var tTs = Math.max(getUnstarTs(existing), getUnstarTs(item));

        if (inStarTs > exStarTs) {
          existing.starred = (tTs >= inStarTs) ? false : Boolean(item.starred);
          existing.starredUpdatedAt = inStarTs;
        } else if (tTs > 0 && tTs >= exStarTs && tTs >= inStarTs) {
          existing.starred = false;
        } else if (item.starred && exStarTs === 0) {
          existing.starred = true;
        }

        if ((!existing.images || existing.images.length === 0) && Array.isArray(item.images) && item.images.length > 0) {
          existing.images = item.images;
        }
      } else {
        copy = Object.assign({}, item);
        var aUnstarTs = getUnstarTs(copy);
        if (aUnstarTs > 0 && aUnstarTs >= Number(copy.starredUpdatedAt || 0)) {
          copy.starred = false;
        }
        indexMsg(out.length, copy);
        out.push(copy);
      }
    }

    return out.slice(-MAX_SYNC_MESSAGES);
  }

  /* 雲端全資料同步與本機 Vault */
  function mergeVaultIntoState(v, rootData) {
    if (!v || typeof v !== 'object') return;
    var root = (rootData && typeof rootData === 'object') ? rootData : {};

    var combinedRemoved = []
      .concat(Array.isArray(root.removedKeys) ? root.removedKeys : [])
      .concat(Array.isArray(root.sharedRemovedKeys) ? root.sharedRemovedKeys : [])
      .concat(Array.isArray(v.removedKeys) ? v.removedKeys : []);
    if (combinedRemoved.length > 0) {
      registerRemovedKeys(combinedRemoved);
    }

    var extra = ensureExtraVaultObject();
    if (v.deletedMessageKeys && typeof v.deletedMessageKeys === 'object') {
      extra.deletedMessageKeys = mergeTombstoneMap(extra.deletedMessageKeys, v.deletedMessageKeys, MAX_TOMBSTONE_KEYS);
    }
    if (root.deletedMessageKeys && typeof root.deletedMessageKeys === 'object') {
      extra.deletedMessageKeys = mergeTombstoneMap(extra.deletedMessageKeys, root.deletedMessageKeys, MAX_TOMBSTONE_KEYS);
    }
    if (v.unstarredMessageKeys && typeof v.unstarredMessageKeys === 'object') {
      extra.unstarredMessageKeys = mergeTombstoneMap(extra.unstarredMessageKeys, v.unstarredMessageKeys, MAX_TOMBSTONE_KEYS);
    }

    if (v.cloudSyncUrl && typeof v.cloudSyncUrl === 'string') {
      var incomingUrl = normalizeUrl(v.cloudSyncUrl);
      if (/^https:\/\//i.test(incomingUrl) && !isRetiredGasUrl(incomingUrl)) {
        try {
          if (!localStorage.getItem('kashin_cloud_sync_url')) {
            localStorage.setItem('kashin_cloud_sync_url', incomingUrl);
          }
        } catch (e) {}
      }
    }

    if (v.uiPrefs && typeof v.uiPrefs === 'object') {
      state.uiPrefs = Object.assign({}, state.uiPrefs, v.uiPrefs);
      if (state.uiPrefs.lowPowerMode !== false) {
        try { localStorage.setItem('kashin_low_power_mode', '1'); } catch (e) {}
        if (document.body) document.body.classList.add('low-power-static');
      }
    }

    var incomingMsgs = v.messages || v.chatHistory || v.chats || v.history;
    if (Array.isArray(incomingMsgs) && incomingMsgs.length > 0) {
      state.messages = mergeMessages(state.messages, incomingMsgs);
    } else if (Object.keys(extra.deletedMessageKeys || {}).length > 0 || Object.keys(extra.unstarredMessageKeys || {}).length > 0) {
      state.messages = mergeMessages(state.messages, []);
    }

    registerKeyPool(v.geminiKeys || v.gemini_keys || v.geminiApiKeys, 'Gemini');
    registerRawKey(v.geminiKey, 'Gemini');

    registerKeyPool(v.groqKeys || v.groq_keys || v.groqApiKeys, 'Groq');
    registerRawKey(v.groqKey, 'Groq');

    registerKeyPool(v.openrouterKeys || v.openrouter_keys || v.openRouterKeys || v.openrouterApiKeys, 'OpenRouter');
    registerRawKey(v.openrouterKey || v.openRouterKey, 'OpenRouter');

    registerKeyPool(v.hfKeys || v.hf_keys || v.huggingfaceKeys || v.huggingface_keys || v.hfApiKeys || v.huggingfaceApiKeys, 'HuggingFace');
    registerRawKey(v.hfKey || v.huggingfaceKey, 'HuggingFace');

    registerKeyPool(v.mistralKeys || v.mistral_keys || v.mistralApiKeys, 'Mistral');
    registerRawKey(v.mistralKey, 'Mistral');

    registerSharedKeysObject(v.keys);

    var incomingApps = v.boundApps || v.apps || v.links || v.bound_apps;
    if (Array.isArray(incomingApps) && incomingApps.length > 0) {
      state.boundApps = mergeUniqueItems(state.boundApps, incomingApps, function (a) {
        return String(a.url || '').trim() + '|' + String(a.label || a.name || '').trim();
      });
    }

    var incomingPlaces = v.savedPlaces || v.places || v.locations || v.favorites;
    if (Array.isArray(incomingPlaces) && incomingPlaces.length > 0) {
      state.savedPlaces = mergeUniqueItems(state.savedPlaces, incomingPlaces, function (p) {
        return String(p.name || '').trim() + '|' + String(p.address || '').trim();
      });
    }

    if (Array.isArray(v.alarms) && v.alarms.length > 0) {
      state.alarms = mergeUniqueItems(state.alarms, v.alarms, function (a) {
        return String(a.id || (a.time + '|' + (a.label || '')));
      });
    }

    if (v.weatherSchedule && typeof v.weatherSchedule === 'object') {
      state.weatherSchedule = Object.assign({}, state.weatherSchedule || {}, v.weatherSchedule);
    }

    if (Array.isArray(v.mailAccounts) && v.mailAccounts.length > 0) {
      state.mailAccounts = mergeUniqueItems(state.mailAccounts, v.mailAccounts, function (m) {
        return String(m.email || m.url || '').trim().toLowerCase() + '|' + String(m.provider || '');
      });
    }

    if (Array.isArray(v.localCalendarEvents) && v.localCalendarEvents.length > 0) {
      state.localCalendarEvents = mergeUniqueItems(state.localCalendarEvents, v.localCalendarEvents, function (ev) {
        return String(ev.id || (ev.title + '|' + ev.start));
      });
    }

    var reserved = {
      messages: 1, chatHistory: 1, chats: 1, history: 1,
      deletedMessageKeys: 1, unstarredMessageKeys: 1,
      geminiKeys: 1, gemini_keys: 1, geminiApiKeys: 1, geminiKey: 1,
      groqKeys: 1, groq_keys: 1, groqApiKeys: 1, groqKey: 1,
      openrouterKeys: 1, openrouter_keys: 1, openRouterKeys: 1, openrouterApiKeys: 1, openrouterKey: 1, openRouterKey: 1,
      hfKeys: 1, hf_keys: 1, huggingfaceKeys: 1, huggingface_keys: 1, hfApiKeys: 1, huggingfaceApiKeys: 1, hfKey: 1, huggingfaceKey: 1,
      mistralKeys: 1, mistral_keys: 1, mistralApiKeys: 1, mistralKey: 1,
      keys: 1, removedKeys: 1, sharedRemovedKeys: 1, cloudSyncUrl: 1, uiPrefs: 1,
      boundApps: 1, apps: 1, links: 1, bound_apps: 1,
      savedPlaces: 1, places: 1, locations: 1, favorites: 1,
      alarms: 1, weatherSchedule: 1, mailAccounts: 1, localCalendarEvents: 1,
      approvedUsers: 1, pendingUsers: 1, rejectedUsers: 1, revokedUsers: 1
    };
    for (var key in v) {
      if (Object.prototype.hasOwnProperty.call(v, key) && !reserved[key]) {
        extra[key] = v[key];
      }
    }
    harvestAllAvailableKeys();
  }

  function harvestPresetSavedPlaces() {
    var placePools = [window.DEFAULT_SAVED_PLACES, window.SAVED_PLACES, window.PRESET_PLACES];
    for (var i = 0; i < placePools.length; i++) {
      if (Array.isArray(placePools[i]) && placePools[i].length > 0) {
        state.savedPlaces = mergeUniqueItems(state.savedPlaces, placePools[i], function (p) {
          return String(p.name || '').trim() + '|' + String(p.address || '').trim();
        });
      }
    }
  }

  function loadLocalVaultIntoState() {
    loadRemovedKeys();
    var email = resolveActiveEmail();
    var raw = email ? localStorage.getItem('kashin_vault_' + email) : null;
    if (raw) {
      try {
        mergeVaultIntoState(JSON.parse(raw));
      } catch (e) {}
    }
    try {
      var legacyPlaces = JSON.parse(localStorage.getItem('kashin_saved_places') || '[]');
      if (Array.isArray(legacyPlaces) && legacyPlaces.length > 0) {
        state.savedPlaces = mergeUniqueItems(state.savedPlaces, legacyPlaces, function (p) {
          return String(p.name || '').trim() + '|' + String(p.address || '').trim();
        });
      }
    } catch (e) {}
    harvestPresetSavedPlaces();
    if (window.KashinApp && typeof window.KashinApp.repairSwappedSavedPlaces === 'function') {
      window.KashinApp.repairSwappedSavedPlaces(true);
    }
    harvestAllAvailableKeys();
    state.approvedUsers = Auth.getUserRegistryDB().approved;
    window.messagesState = state.messages;
    renderAllListsAndChat();
  }

  function persistStateToLocalVault() {
    var email = resolveActiveEmail();
    if (!email) return;
    harvestAllAvailableKeys();
    var imgCount = 0;
    var localMsgs = state.messages.slice(-MAX_SYNC_MESSAGES).reverse().map(function (m) {
      var copy = Object.assign({}, m);
      if (Array.isArray(copy.images) && copy.images.length > 0) {
        imgCount++;
        if (imgCount > 15) {
          copy.images = [];
        }
      }
      return copy;
    }).reverse();

    var payload = Object.assign({}, ensureExtraVaultObject(), {
      messages: localMsgs,
      geminiKeys: state.geminiKeys,
      groqKeys: state.groqKeys,
      openrouterKeys: state.openrouterKeys,
      hfKeys: state.hfKeys,
      mistralKeys: state.mistralKeys,
      removedKeys: state.removedKeys,
      cloudSyncUrl: getGasUrl(),
      uiPrefs: state.uiPrefs,
      boundApps: state.boundApps,
      savedPlaces: state.savedPlaces,
      alarms: state.alarms,
      weatherSchedule: state.weatherSchedule,
      mailAccounts: state.mailAccounts,
      localCalendarEvents: state.localCalendarEvents,
      updatedAt: new Date().toISOString()
    });
    try {
      localStorage.setItem('kashin_vault_' + email, JSON.stringify(payload));
      localStorage.setItem('kashin_saved_places', JSON.stringify(state.savedPlaces));
    } catch (e) {}
  }

  function applyRemoteRegistryPayload(data) {
    var remoteReg = Auth.extractRemoteRegistry(data);
    if (!remoteReg) return false;
    var localDb = Auth.getUserRegistryDB();
    var merged = Auth.mergeRegistry(localDb, remoteReg);
    Auth.saveUserRegistryDB(merged);
    state.approvedUsers = merged.approved;
    return true;
  }

  async function pullRemoteRegistryAndKeys(targetEmail, options) {
    var opts = options || {};
    var gasUrl = getGasUrl();
    if (!gasUrl) return { ok: false, error: '未設定 GAS 網址' };
    try {
      var reqBody = attachAuthFields({ action: 'pull', email: targetEmail || '' });
      var sentToken = reqBody.idToken || '';
      var res = await fetchWithTimeout(gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(reqBody)
      }, 12000);
      var raw = await res.json();
      if (raw && raw.ok) {
        var payload = (raw.data && typeof raw.data === 'object') ? raw.data : raw;
        applyRemoteRegistryPayload(payload);

        var topRemoved = []
          .concat(Array.isArray(payload.removedKeys) ? payload.removedKeys : [])
          .concat(Array.isArray(raw.removedKeys) ? raw.removedKeys : [])
          .concat(Array.isArray(payload.sharedRemovedKeys) ? payload.sharedRemovedKeys : [])
          .concat(Array.isArray(raw.sharedRemovedKeys) ? raw.sharedRemovedKeys : []);
        if (topRemoved.length > 0) {
          registerRemovedKeys(topRemoved);
        }

        if (payload.sharedKeys) registerSharedKeysObject(payload.sharedKeys);
        if (raw.sharedKeys) registerSharedKeysObject(raw.sharedKeys);
        return { ok: true, raw: raw, payload: payload };
      }
      var errMsg = (raw && raw.error) ? raw.error : '雲端回傳空資料';
      var needReauth = isMissingAuthError(errMsg, raw);
      if (needReauth) {
        handleAuthErrorFromServer(errMsg, targetEmail, sentToken, {
          silent: Boolean(opts.silentAuthError),
          skipBadge: Boolean(opts.registryOnly)
        });
      }
      return { ok: false, error: errMsg, needReauth: needReauth };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  /* 依目前身分更新畫面所有管理員／一般使用者控制項 */
  function applyRoleUI() {
    var isAdmin = isCurrentUserAdmin();
    var isPreset = Boolean(window.currentUser && window.currentUser.isPresetAdmin);

    var roleText = isAdmin ? (isPreset ? '● 核心管理員' : '● 管理員') : '● 一般使用者';
    var badgeEl = document.getElementById('role-badge');
    if (badgeEl) {
      badgeEl.textContent = roleText;
      badgeEl.classList.toggle('admin-badge', isAdmin);
    }

    var menuRoleEl = document.getElementById('menu-user-role');
    if (menuRoleEl) {
      menuRoleEl.textContent = isAdmin ? (isPreset ? '核心管理員' : '管理員') : '一般使用者';
    }

    var adminBtn = document.getElementById('admin-users-btn');
    if (adminBtn) {
      adminBtn.classList.toggle('hidden', !isAdmin);
    }

    if (!isAdmin) {
      window.closeAdminUsersModal();
    }
    window.updateAdminBadges();
  }

  function enforceCurrentAccessAfterSync() {
    var active = getSavedSession();
    var email = (window.currentUser && window.currentUser.email) || (active && active.email) || '';
    if (!email) return true;

    var access = Auth.evaluateUserAccess(email);
    if (!access.allowed) {
      if (access.status === 'revoked') {
        Auth.deleteUserLocalVault(email);
      }
      clearInMemoryPersonalState();
      window.currentUser = null;
      window.closeAdminUsersModal();
      window.closeAppsModal();
      window.closeFeaturesModal();
      window.closeToolsDrawer();
      window.closeAvatarMenu();
      showRegistrationScreen(active || { email: email, name: email.split('@')[0], picture: '4893.png' });
      window.showToast(
        access.status === 'revoked'
          ? '您的使用權限已被管理員關閉，帳號資料已從內部資料庫刪除'
          : '帳號目前尚未取得使用權限'
      );
      return false;
    }

    if (window.currentUser) {
      var prevAdmin = Boolean(window.currentUser.isAdmin);
      window.currentUser.isAdmin = access.isAdmin;
      window.currentUser.isPresetAdmin = access.isPresetAdmin;
      window.currentUser.role = access.isAdmin ? 'admin' : 'user';
      applyRoleUI();

      if (!prevAdmin && access.isAdmin && Auth.consumeAdminAutoOpenFlag(email, access.record)) {
        setTimeout(function () { window.openAdminUsersModal(); }, 120);
        window.showToast('已獲授予管理員權限，為您開啟使用者管理介面');
      } else if (prevAdmin && !access.isAdmin) {
        window.showToast('您的權限已調整為一般使用者');
      }
    }
    return true;
  }

  window.pullCloudVaultAndRender = async function (notifyUser, options) {
    var opts = options || {};
    var email = resolveActiveEmail();
    var gasUrl = getGasUrl();
    var badge = document.getElementById('sync-status-badge');
    if (!gasUrl) return;
    if (!opts.registryOnly && badge) badge.textContent = '狀態：正在從最新雲端網址拉取資料...';

    var pullRes = await pullRemoteRegistryAndKeys(email, {
      registryOnly: Boolean(opts.registryOnly),
      silentAuthError: Boolean(opts.silentAuthError)
    });
    if (!pullRes.ok) {
      var isAuthErr = Boolean(pullRes.needReauth || isMissingAuthError(pullRes.error));
      if (!opts.registryOnly && badge) {
        badge.textContent = isAuthErr
          ? '狀態：請重新以 Google 登入（憑證缺失或已過期）'
          : ('狀態：' + (pullRes.error || '雲端連線逾時或異常'));
      }
      if (notifyUser) window.showToast('雲端拉取失敗：' + pullRes.error);
      return;
    }

    var stillAllowed = enforceCurrentAccessAfterSync();
    if (!stillAllowed) return;

    if (opts.registryOnly) {
      renderUserAdminLists();
      if (notifyUser) window.showToast('已更新待審核請求與成員清單');
      return;
    }

    var v = (pullRes.raw && (pullRes.raw.vault || (pullRes.payload && pullRes.payload.vault))) || {};
    mergeVaultIntoState(v, Object.assign({}, pullRes.payload || {}, pullRes.raw || {}));
    harvestPresetSavedPlaces();
    var repairedPlaces = false;
    if (window.KashinApp && typeof window.KashinApp.repairSwappedSavedPlaces === 'function') {
      repairedPlaces = window.KashinApp.repairSwappedSavedPlaces(true);
    }
    harvestAllAvailableKeys();

    window.messagesState = state.messages;
    persistStateToLocalVault();
    renderAllListsAndChat();

    if (repairedPlaces) {
      window.pushCloudVault(false, { replaceCollections: ['savedPlaces'] });
    }

    var totalKeys = getTotalKeyCount();
    var summary = '對話 ' + state.messages.length + ' 則・金鑰 ' + totalKeys + ' 組・已刪黑名單 ' + state.removedKeys.length + ' 筆・連結 ' + state.boundApps.length + ' 筆・地點 ' + state.savedPlaces.length + ' 筆';
    if (badge) badge.textContent = '狀態：已完整同步（' + summary + '）';
    if (notifyUser) window.showToast('拉取完成：' + summary);
  };

  window.pushCloudVault = async function (notifyUser, extraFlags) {
    var email = resolveActiveEmail();
    var gasUrl = getGasUrl();
    var flags = (extraFlags && typeof extraFlags === 'object') ? Object.assign({}, extraFlags) : {};
    var extra = ensureExtraVaultObject();
    var nowTs = Date.now();

    // 同步處理前端傳入的墓碑旗標
    if (Array.isArray(flags.removeSharedKeys) && flags.removeSharedKeys.length > 0) {
      registerRemovedKeys(flags.removeSharedKeys);
    }
    if (Array.isArray(flags.deletedMessageKeys) && flags.deletedMessageKeys.length > 0) {
      for (var d = 0; d < flags.deletedMessageKeys.length; d++) {
        recordTombstoneKey('deletedMessageKeys', String(flags.deletedMessageKeys[d] || ''), nowTs);
      }
    }
    if (flags.unstarMessageKey) {
      var uKey = String(flags.unstarMessageKey);
      recordTombstoneKey('unstarredMessageKeys', uKey, nowTs);
      for (var ui = 0; ui < state.messages.length; ui++) {
        if (buildMessageKey(state.messages[ui]) === uKey || buildLegacyMessageKey(state.messages[ui]) === uKey) {
          state.messages[ui].starred = false;
          state.messages[ui].starredUpdatedAt = nowTs;
        }
      }
    }

    // 偵測重新收藏：清除舊的取消收藏墓碑並更新時間戳
    var unstarMap = (extra.unstarredMessageKeys && typeof extra.unstarredMessageKeys === 'object')
      ? extra.unstarredMessageKeys
      : {};
    var restarredKeys = [];
    for (var mi = 0; mi < state.messages.length; mi++) {
      var msg = state.messages[mi];
      if (msg && msg.starred) {
        var pk = buildMessageKey(msg);
        var lk = buildLegacyMessageKey(msg);
        var cleared = false;
        if (pk && unstarMap[pk]) { delete unstarMap[pk]; restarredKeys.push(pk); cleared = true; }
        if (lk && unstarMap[lk]) { delete unstarMap[lk]; restarredKeys.push(lk); cleared = true; }
        if (cleared) {
          msg.starredUpdatedAt = Math.max(nowTs, Number(msg.starredUpdatedAt || 0) + 1);
        }
      }
    }
    if (restarredKeys.length > 0 && !flags.restarMessageKeys) {
      flags.restarMessageKeys = restarredKeys;
    }

    persistStateToLocalVault();
    if (!email || !gasUrl) return false;

    var cloudSafeMessages = state.messages.slice(-MAX_SYNC_MESSAGES).map(function (m) {
      var cleanMsg = Object.assign({}, m);
      if (Array.isArray(cleanMsg.images) && cleanMsg.images.length > 0) {
        cleanMsg.imageCount = cleanMsg.images.length;
        delete cleanMsg.images;
      }
      return cleanMsg;
    });

    var vaultToUpload = Object.assign({}, extra, {
      messages: cloudSafeMessages,
      geminiKeys: state.geminiKeys,
      groqKeys: state.groqKeys,
      openrouterKeys: state.openrouterKeys,
      hfKeys: state.hfKeys,
      mistralKeys: state.mistralKeys,
      removedKeys: state.removedKeys,
      cloudSyncUrl: gasUrl,
      uiPrefs: state.uiPrefs,
      boundApps: state.boundApps,
      savedPlaces: state.savedPlaces,
      alarms: state.alarms,
      weatherSchedule: state.weatherSchedule,
      mailAccounts: state.mailAccounts,
      localCalendarEvents: state.localCalendarEvents
    });

    var badge = document.getElementById('sync-status-badge');
    if (badge) badge.textContent = '狀態：正在上傳備份至最新雲端...';
    try {
      var bodyObj = Object.assign({}, flags, {
        action: 'push',
        email: email,
        vault: vaultToUpload
      });
      attachAuthFields(bodyObj);
      var sentPushToken = bodyObj.idToken || '';

      /* 僅管理員可同步共享金鑰與權限註冊表 */
      if (isCurrentUserAdmin()) {
        var db = Auth.getUserRegistryDB();
        bodyObj.sharedKeys = getSharedKeysSnapshot();
        bodyObj.approvedUsers = db.approved;
        bodyObj.pendingUsers = db.pending;
        bodyObj.rejectedUsers = db.rejected;
        bodyObj.revokedUsers = db.revoked;
        bodyObj.registryUpdatedAt = db.updatedAt;
      }

      var res = await fetchWithTimeout(gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(bodyObj)
      }, 12000);
      var data = await res.json();
      if (data && data.ok) {
        if (badge) badge.textContent = '狀態：已完整上傳備份（' + new Date().toLocaleTimeString('zh-TW', { hour12: false }) + '）';
        if (notifyUser) window.showToast('所有資料已完整備份至最新雲端');
        return true;
      }
      var errMsg = (data && data.error) ? data.error : '上傳失敗';
      var isAuthErr = isMissingAuthError(errMsg, data);
      if (isAuthErr) {
        handleAuthErrorFromServer(errMsg, email, sentPushToken, { silent: !notifyUser });
      }
      if (badge) {
        badge.textContent = isAuthErr
          ? '狀態：僅存本機（請重新以 Google 登入以同步雲端）'
          : ('狀態：' + errMsg);
      }
      if (notifyUser) window.showToast('雲端上傳失敗：' + errMsg);
      return false;
    } catch (err) {
      var catchMsg = String(err && err.message ? err.message : '上傳失敗');
      if (badge) badge.textContent = '狀態：上傳失敗（' + catchMsg + '）';
      if (notifyUser) window.showToast('雲端上傳失敗：' + catchMsg);
      return false;
    }
  };
  window.syncAccountWithCloud = window.pullCloudVaultAndRender;
  window.saveAccountVault = function (email, patch) {
    if (email && patch && typeof patch === 'object') {
      try {
        var clean = String(email).trim().toLowerCase();
        var cur = JSON.parse(localStorage.getItem('kashin_vault_' + clean) || '{}');
        localStorage.setItem('kashin_vault_' + clean, JSON.stringify(Object.assign({}, cur, patch, { updatedAt: Date.now() })));
      } catch (e) {}
    }
    return window.pushCloudVault(false);
  };

  async function pushRegistryOnlyToCloud(extraActionPayload, opts) {
    var gasUrl = getGasUrl();
    if (!gasUrl) return false;
    var options = opts || {};
    var allowSharedKeys = isCurrentUserAdmin() && options.includeSharedKeys !== false;
    var db = Auth.getUserRegistryDB();
    var payload = Object.assign({
      action: 'push',
      email: resolveActiveEmail(),
      approvedUsers: db.approved,
      pendingUsers: db.pending,
      rejectedUsers: db.rejected,
      revokedUsers: db.revoked,
      registryUpdatedAt: db.updatedAt
    }, extraActionPayload || {});
    if (allowSharedKeys) {
      payload.sharedKeys = getSharedKeysSnapshot();
    }
    attachAuthFields(payload);
    var sentRegToken = payload.idToken || '';

    try {
      var res = await fetchWithTimeout(gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      }, 12000);
      var data = await res.json();
      if (data && data.ok) return true;
      var errMsg = (data && data.error) ? data.error : '';
      if (isMissingAuthError(errMsg, data)) {
        handleAuthErrorFromServer(errMsg, payload.email, sentRegToken, { silent: false });
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  /* =====================================================================
     註冊頁、管理員收發使用權與使用者管理清單
     ===================================================================== */
  function showAuthScreen() {
    var authEl = document.getElementById('auth-screen');
    var regEl = document.getElementById('register-screen');
    var appEl = document.getElementById('app-screen');
    if (appEl) { appEl.classList.add('hidden'); appEl.style.display = 'none'; }
    if (regEl) { regEl.classList.add('hidden'); regEl.style.display = 'none'; }
    if (authEl) { authEl.classList.remove('hidden'); authEl.style.display = 'flex'; }
    waitAndRenderGoogleSignIn();
  }
  window.showAuth = showAuthScreen;

  function showRegistrationScreen(profile) {
    var authEl = document.getElementById('auth-screen');
    var regEl = document.getElementById('register-screen');
    var appEl = document.getElementById('app-screen');
    if (authEl) { authEl.classList.add('hidden'); authEl.style.display = 'none'; }
    if (appEl) { appEl.classList.add('hidden'); appEl.style.display = 'none'; }
    if (regEl) { regEl.classList.remove('hidden'); regEl.style.display = 'flex'; }

    var email = (profile && profile.email) ? String(profile.email).trim().toLowerCase() : '';
    var infoEl = document.getElementById('register-user-info');
    if (infoEl) infoEl.textContent = email ? ('目前帳號：' + email) : '尚未登入 Google 帳號';

    var nameInput = document.getElementById('reg-name-input');
    if (nameInput && !nameInput.value) {
      nameInput.value = (profile && profile.name) || (email ? email.split('@')[0] : '');
    }

    var access = Auth.evaluateUserAccess(email);
    var banner = document.getElementById('reg-status-banner');
    var formArea = document.getElementById('reg-form-area');

    if (banner) {
      banner.classList.remove('is-pending', 'is-danger');
      if (access.status === 'pending') {
        banner.classList.add('is-pending');
        var reqRoleText = (access.pendingRecord && access.pendingRecord.requestedRole === 'admin') ? '管理員權限' : '一般使用者權限';
        banner.innerHTML = '<strong>審核狀態：等待管理員同意中</strong><br>'
          + '申請權限：' + escapeHtml(reqRoleText) + '<br>'
          + '管理員於「使用者管理清單」同意後，請點「重新檢查審核狀態」進入系統。';
        if (formArea) formArea.classList.add('hidden');
      } else if (access.status === 'rejected') {
        banner.classList.add('is-danger');
        banner.innerHTML = '<strong>審核結果：管理員不同意（無法註冊）</strong><br>'
          + '您的前次註冊請求未通過。如需重新申請，請於下方重新填寫資料並再次送出請求。';
        if (formArea) formArea.classList.remove('hidden');
      } else if (access.status === 'revoked') {
        banner.classList.add('is-danger');
        banner.innerHTML = '<strong>使用權限已被管理員關閉</strong><br>'
          + '此註冊帳號已從應用程式內部資料庫中刪除。如需恢復使用，請重新填寫下方資料送出註冊請求並等待管理員同意。';
        if (formArea) formArea.classList.remove('hidden');
      } else {
        banner.innerHTML = '<strong>尚未開通使用權限</strong><br>'
          + '本系統僅限管理員及已授權帳號使用。請填寫下方資料傳送註冊請求給管理員審核。';
        if (formArea) formArea.classList.remove('hidden');
      }
    }
    updateRegisterReauthHint(email);

    if (Auth.getPresetAdminEmails().length === 0) {
      var authMsg = document.getElementById('auth-status-msg');
      if (authMsg) authMsg.textContent = '提醒：尚未在 js/config.js 設定 PRESET_ADMIN_EMAILS 核心管理員名單';
    }
  }
  window.showRegistrationScreen = showRegistrationScreen;

  window.submitAccessRequest = async function () {
    var saved = getSavedSession();
    if (!saved || !saved.email) {
      window.showToast('請先登入 Google 帳號或輸入信箱');
      return;
    }

    var nameEl = document.getElementById('reg-name-input');
    var roleEl = document.getElementById('reg-role-select');
    var reasonEl = document.getElementById('register-reason-input') || document.getElementById('reg-note-input');

    var name = (nameEl && nameEl.value.trim()) || saved.name || saved.email.split('@')[0];
    var requestedRole = (roleEl && roleEl.value === 'admin') ? 'admin' : 'user';
    var note = reasonEl ? reasonEl.value.trim() : '';
    var now = Date.now();

    /* 先拉取最新雲端名單以免覆蓋其他管理員的設定 */
    await pullRemoteRegistryAndKeys(saved.email);

    var accessCheck = Auth.evaluateUserAccess(saved.email);
    if (accessCheck.allowed) {
      await completeSignInWithGate(saved, { skipPull: true });
      return;
    }

    var db = Auth.getUserRegistryDB();
    var reqRecord = {
      email: saved.email,
      name: name,
      requestedRole: requestedRole,
      note: note,
      requestedAt: new Date(now).toLocaleString('zh-TW', { hour12: false }),
      requestedAtTs: now
    };
    db.pending = db.pending.filter(function (p) { return Auth.cleanEmail(p.email) !== saved.email; });
    db.rejected = db.rejected.filter(function (rj) { return Auth.cleanEmail(rj.email) !== saved.email; });
    db.pending.unshift(reqRecord);
    db.updatedAt = now;
    db = Auth.saveUserRegistryDB(db);

    var gasUrl = getGasUrl();
    var synced = false;
    var authFailed = false;
    if (gasUrl) {
      /* 優先送專用 action: request_access；若憑證失效立即中止，否則回退 push（不送 sharedKeys） */
      try {
        var r1Body = attachAuthFields({
          action: 'request_access',
          email: saved.email,
          request: reqRecord,
          pendingUsers: db.pending,
          approvedUsers: db.approved,
          rejectedUsers: db.rejected,
          revokedUsers: db.revoked,
          registryUpdatedAt: db.updatedAt
        });
        var sentReqToken = r1Body.idToken || '';
        var r1 = await fetchWithTimeout(gasUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(r1Body)
        }, 12000);
        var j1 = await r1.json().catch(function () { return null; });
        if (j1 && j1.ok) {
          synced = true;
        } else if (j1 && isMissingAuthError(j1.error, j1)) {
          authFailed = true;
          handleAuthErrorFromServer(j1.error, saved.email, sentReqToken, { silent: false });
        }
      } catch (e) {}

      if (!synced && !authFailed) {
        synced = await pushRegistryOnlyToCloud({ action: 'push', email: saved.email }, { includeSharedKeys: false });
      }
    }

    showRegistrationScreen(saved);
    if (authFailed) {
      window.showToast('Google 登入憑證已過期或缺失，請先點「重新驗證 Google 登入」後再送出');
    } else {
      window.showToast(synced ? '已傳送註冊請求給管理員！' : '已於本機建立申請（雲端同步失敗，請稍後重試）');
    }
  };
  window.submitRegistrationRequest = window.submitAccessRequest;

  window.recheckAccessRequestStatus = async function () {
    var saved = getSavedSession();
    if (!saved || !saved.email) {
      window.showToast('請先登入帳號');
      showAuthScreen();
      return;
    }
    window.showToast('正在向雲端確認審核狀態...');
    var res = await pullRemoteRegistryAndKeys(saved.email);
    var access = Auth.evaluateUserAccess(saved.email);
    if (access.allowed) {
      await completeSignInWithGate(saved, { skipPull: true });
      return;
    }
    showRegistrationScreen(saved);
    if (!res.ok) {
      if (res.needReauth) {
        updateRegisterReauthHint(saved.email);
        window.showToast('Google 登入憑證已過期或缺失，請先點「重新驗證 Google 登入」');
      } else {
        window.showToast('雲端連線失敗：' + res.error);
      }
    } else if (access.status === 'rejected') {
      window.showToast('管理員不同意此註冊請求（無法註冊）');
    } else if (access.status === 'revoked') {
      window.showToast('權限已被關閉，請重新註冊送出申請');
    } else {
      window.showToast('管理員尚未審核，請稍後再試');
    }
  };
  window.recheckRegistrationStatus = window.recheckAccessRequestStatus;

  window.updateAdminBadges = function () {
    var badgeEl = document.getElementById('admin-pending-badge');
    if (!badgeEl) return;
    if (!isCurrentUserAdmin()) {
      badgeEl.classList.add('hidden');
      badgeEl.textContent = '0';
      return;
    }
    var count = Auth.getUserRegistryDB().pending.length;
    badgeEl.textContent = String(count);
    badgeEl.classList.toggle('hidden', count === 0);
  };

  window.refreshAdminUserRequests = async function () {
    if (!isCurrentUserAdmin()) {
      window.showToast('僅管理員可操作');
      return;
    }
    await window.pullCloudVaultAndRender(true, { registryOnly: true });
  };

  function renderUserAdminLists() {
    var pendingEl = document.getElementById('admin-pending-list');
    var approvedEl = document.getElementById('admin-users-list');
    var pendingCountTag = document.getElementById('admin-pending-count-tag');
    var approvedCountTag = document.getElementById('admin-approved-count-tag');
    var metaEl = document.getElementById('admin-registry-meta');

    if (!isCurrentUserAdmin()) {
      if (pendingEl) pendingEl.innerHTML = '';
      if (approvedEl) approvedEl.innerHTML = '';
      return;
    }

    var db = Auth.getUserRegistryDB();
    state.approvedUsers = db.approved;

    if (pendingCountTag) pendingCountTag.textContent = db.pending.length + ' 筆待審';
    if (approvedCountTag) approvedCountTag.textContent = db.approved.length + ' 位成員';

    if (pendingEl) {
      if (db.pending.length === 0) {
        pendingEl.innerHTML = '<div class="section-desc">目前沒有待審核的使用者註冊請求。</div>';
      } else {
        pendingEl.innerHTML = db.pending.map(function (p) {
          var reqLabel = p.requestedRole === 'admin' ? '申請：管理員權限' : '申請：一般使用者權限';
          var emailAttr = escapeAttr(p.email);
          return '<div class="list-item-row">'
            + '<div class="list-item-info">'
            + '<div class="list-item-title">' + escapeHtml(p.name || p.email) + '（' + escapeHtml(p.email) + '）</div>'
            + '<div class="list-item-sub">備註：' + escapeHtml(p.note || '無') + '・時間：' + escapeHtml(p.requestedAt || '') + '</div>'
            + '<span class="role-tag-pill' + (p.requestedRole === 'admin' ? ' is-admin' : '') + '">' + reqLabel + '</span>'
            + '</div>'
            + '<div class="inline-btn-group">'
            + '<button type="button" class="pill-btn compact-pill primary-btn" data-reg-action="approve-user" data-email="' + emailAttr + '">同意（使用者）</button>'
            + '<button type="button" class="pill-btn compact-pill" style="border-color:rgba(244,114,182,0.55);color:#fbcfe8;" data-reg-action="approve-admin" data-email="' + emailAttr + '">同意（管理員）</button>'
            + '<button type="button" class="pill-btn compact-pill danger-btn" data-reg-action="reject" data-email="' + emailAttr + '">不同意</button>'
            + '</div></div>';
        }).join('');
      }
    }

    if (approvedEl) {
      if (db.approved.length === 0) {
        approvedEl.innerHTML = '<div class="section-desc">尚無已授權成員，請先於 js/config.js 設定 PRESET_ADMIN_EMAILS。</div>';
      } else {
        approvedEl.innerHTML = db.approved.map(function (u) {
          var isPreset = Auth.isPresetAdminEmail(u.email);
          var isAdminRole = u.role === 'admin' || isPreset;
          var isArmed = armedRevokeEmail === Auth.cleanEmail(u.email);
          var emailAttr = escapeAttr(u.email);
          var controls = isPreset
            ? '<span class="count-chip">核心管理員</span>'
            : '<button type="button" class="pill-btn compact-pill" data-reg-action="toggle-role" data-email="' + emailAttr + '">改為' + (isAdminRole ? '使用者' : '管理員') + '</button>'
              + '<button type="button" class="pill-btn compact-pill danger-btn' + (isArmed ? ' armed' : '') + '" data-reg-action="revoke" data-email="' + emailAttr + '">' + (isArmed ? '確認關閉？' : '關閉權限') + '</button>';
          return '<div class="list-item-row">'
            + '<div class="list-item-info">'
            + '<div class="list-item-title">' + escapeHtml(u.name || u.email) + '（' + escapeHtml(u.email) + '）</div>'
            + '<span class="role-tag-pill' + (isAdminRole ? ' is-admin' : '') + '">' + (isPreset ? '核心管理員' : (isAdminRole ? '管理員' : '一般使用者')) + '</span>'
            + '</div>'
            + '<div class="inline-btn-group">' + controls + '</div>'
            + '</div>';
        }).join('');
      }
    }

    if (metaEl) {
      metaEl.textContent = '狀態紀錄同步：已不同意 ' + db.rejected.length + ' 筆・已關閉撤權 ' + db.revoked.length + ' 筆（跨裝置自動防止舊帳號復活）';
    }
    window.updateAdminBadges();
  }
  window.renderUserAdminLists = renderUserAdminLists;

  window.approveUserRequest = async function (email, grantedRole) {
    if (!isCurrentUserAdmin()) return window.showToast('僅管理員可授予權限');
    var target = Auth.cleanEmail(email);
    var role = grantedRole === 'admin' ? 'admin' : 'user';
    var db = Auth.getUserRegistryDB();
    var req = null;
    for (var i = 0; i < db.pending.length; i++) {
      if (Auth.cleanEmail(db.pending[i].email) === target) { req = db.pending[i]; break; }
    }
    if (!req) return;

    var now = Date.now();
    db.pending = db.pending.filter(function (p) { return Auth.cleanEmail(p.email) !== target; });
    db.rejected = db.rejected.filter(function (rj) { return Auth.cleanEmail(rj.email) !== target; });
    db.revoked = db.revoked.filter(function (rv) { return Auth.cleanEmail(rv.email) !== target; });
    db.approved = db.approved.filter(function (u) { return Auth.cleanEmail(u.email) !== target; });
    db.approved.push({
      email: target,
      name: req.name || target.split('@')[0],
      role: role,
      approvedAt: new Date(now).toISOString(),
      approvedAtTs: now,
      isPreset: Auth.isPresetAdminEmail(target),
      notifyAdminOpen: (role === 'admin')
    });
    db.updatedAt = now;
    Auth.saveUserRegistryDB(db);
    renderUserAdminLists();
    var synced = await pushRegistryOnlyToCloud();
    window.showToast(
      synced
        ? '已同意 ' + (req.name || target) + ' 並授予' + (role === 'admin' ? '管理員' : '一般使用者') + '權限'
        : '已於本機更新授權，但雲端同步失敗，請稍後重新整理重試'
    );
  };

  window.rejectUserRequest = async function (email) {
    if (!isCurrentUserAdmin()) return window.showToast('僅管理員可操作');
    var target = Auth.cleanEmail(email);
    var db = Auth.getUserRegistryDB();
    var req = null;
    for (var i = 0; i < db.pending.length; i++) {
      if (Auth.cleanEmail(db.pending[i].email) === target) { req = db.pending[i]; break; }
    }
    var now = Date.now();
    db.pending = db.pending.filter(function (p) { return Auth.cleanEmail(p.email) !== target; });
    db.rejected = db.rejected.filter(function (rj) { return Auth.cleanEmail(rj.email) !== target; });
    db.rejected.push({
      email: target,
      name: (req && req.name) || target.split('@')[0],
      requestedRole: (req && req.requestedRole) || 'user',
      rejectedAt: new Date(now).toISOString(),
      rejectedAtTs: now
    });
    db.updatedAt = now;
    Auth.saveUserRegistryDB(db);
    renderUserAdminLists();
    var synced = await pushRegistryOnlyToCloud();
    window.showToast(
      synced ? '已不同意該註冊請求（無法註冊）' : '已於本機標記不同意，但雲端同步失敗'
    );
  };

  window.toggleApprovedUserRole = async function (email) {
    if (!isCurrentUserAdmin()) return window.showToast('僅管理員可調整權限');
    var target = Auth.cleanEmail(email);
    if (Auth.isPresetAdminEmail(target)) return window.showToast('核心管理員無法降級');
    var db = Auth.getUserRegistryDB();
    var found = null;
    for (var i = 0; i < db.approved.length; i++) {
      if (Auth.cleanEmail(db.approved[i].email) === target) { found = db.approved[i]; break; }
    }
    if (!found) return;
    var now = Date.now();
    found.role = found.role === 'admin' ? 'user' : 'admin';
    found.approvedAtTs = now;
    found.approvedAt = new Date(now).toISOString();
    found.notifyAdminOpen = (found.role === 'admin');
    db.updatedAt = now;
    Auth.saveUserRegistryDB(db);
    renderUserAdminLists();
    var synced = await pushRegistryOnlyToCloud();
    window.showToast(
      synced
        ? '已將 ' + (found.name || target) + ' 調整為' + (found.role === 'admin' ? '管理員' : '一般使用者')
        : '已於本機調整身分，但雲端同步失敗'
    );
  };

  window.revokeApprovedUser = async function (email) {
    if (!isCurrentUserAdmin()) return window.showToast('僅管理員可關閉權限');
    var target = Auth.cleanEmail(email);
    if (Auth.isPresetAdminEmail(target)) return window.showToast('核心管理員不可關閉權限');

    /* 2 段式確認防止手機誤觸 */
    if (armedRevokeEmail !== target) {
      armedRevokeEmail = target;
      clearTimeout(armedRevokeTimer);
      armedRevokeTimer = setTimeout(function () {
        armedRevokeEmail = '';
        renderUserAdminLists();
      }, 3500);
      renderUserAdminLists();
      return;
    }
    armedRevokeEmail = '';
    clearTimeout(armedRevokeTimer);

    var db = Auth.getUserRegistryDB();
    var now = Date.now();
    db.approved = db.approved.filter(function (u) { return Auth.cleanEmail(u.email) !== target; });
    db.pending = db.pending.filter(function (p) { return Auth.cleanEmail(p.email) !== target; });
    db.rejected = db.rejected.filter(function (rj) { return Auth.cleanEmail(rj.email) !== target; });
    db.revoked = db.revoked.filter(function (rv) { return Auth.cleanEmail(rv.email) !== target; });
    db.revoked.push({
      email: target,
      revokedAt: new Date(now).toISOString(),
      revokedAtTs: now
    });
    db.updatedAt = now;
    Auth.saveUserRegistryDB(db);

    /* 優先以單次 revoke_user 原子移除帳號與更新名單；僅在失敗時回退舊版流程 */
    Auth.deleteUserLocalVault(target);
    var gasUrl = getGasUrl();
    var cloudRevoked = false;
    var authFailed = false;
    if (gasUrl) {
      try {
        var revokeBody = attachAuthFields({
          action: 'revoke_user',
          email: resolveActiveEmail(),
          targetEmail: target,
          approvedUsers: db.approved,
          pendingUsers: db.pending,
          rejectedUsers: db.rejected,
          revokedUsers: db.revoked,
          registryUpdatedAt: db.updatedAt
        });
        var sentRevokeToken = revokeBody.idToken || '';
        var rvResp = await fetchWithTimeout(gasUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(revokeBody)
        }, 12000);
        var rvJson = await rvResp.json().catch(function () { return null; });
        if (rvJson && rvJson.ok) {
          cloudRevoked = true;
        } else if (rvJson && isMissingAuthError(rvJson.error, rvJson)) {
          authFailed = true;
          handleAuthErrorFromServer(rvJson.error, resolveActiveEmail(), sentRevokeToken, { silent: false });
        }
      } catch (e) {}

      if (!cloudRevoked && !authFailed) {
        try {
          var delBody = attachAuthFields({
            action: 'delete_account',
            email: target,
            requestedBy: resolveActiveEmail()
          });
          await fetchWithTimeout(gasUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(delBody)
          }, 8000);
        } catch (e) {}
        cloudRevoked = await pushRegistryOnlyToCloud();
      }
    }

    renderUserAdminLists();
    if (target === resolveActiveEmail()) {
      enforceCurrentAccessAfterSync();
      return;
    }
    window.showToast(
      cloudRevoked
        ? '已關閉 ' + target + ' 的權限並從資料庫移除，對方須重新註冊申請'
        : '已於本機撤銷 ' + target + '，但雲端同步失敗，請稍後重試'
    );
  };

  /* 委派事件監聽（移除內聯 onclick 字串拼接） */
  function ensureCoreDelegatedListeners() {
    var appsListEl = document.getElementById('bound-apps-list');
    if (appsListEl && !appsListEl.__kashinAppsBound) {
      appsListEl.__kashinAppsBound = true;
      appsListEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-app-action]') : null;
        if (!btn) return;
        var action = btn.getAttribute('data-app-action');
        if (action === 'spotify') {
          ev.preventDefault();
          var url = btn.getAttribute('data-app-url') || '';
          if (isSafeHttpUrl(url) && typeof window.launchSpotifyAppOrPlayStore === 'function') {
            window.launchSpotifyAppOrPlayStore(url, '', '');
          }
        } else if (action === 'remove') {
          ev.preventDefault();
          var idx = parseInt(btn.getAttribute('data-app-idx'), 10);
          if (!isNaN(idx)) window.removeBoundApp(idx);
        }
      });
    }

    var keysListEl = document.getElementById('admin-keys-list');
    if (keysListEl && !keysListEl.__kashinKeysBound) {
      keysListEl.__kashinKeysBound = true;
      keysListEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-key-action]') : null;
        if (!btn) return;
        ev.preventDefault();
        var action = btn.getAttribute('data-key-action');
        var type = btn.getAttribute('data-key-type') || '';
        var idx = parseInt(btn.getAttribute('data-key-idx'), 10);
        if (isNaN(idx)) return;
        if (action === 'test' && typeof window.testSingleApiKey === 'function') {
          window.testSingleApiKey(type, idx);
        } else if (action === 'remove') {
          window.removeAdminApiKey(type, idx);
        }
      });
    }
  }

  /* 清單渲染與連結／多供應商金鑰 CRUD */
  function renderAllListsAndChat() {
    ensureCoreDelegatedListeners();
    harvestAllAvailableKeys();
    if (typeof window.renderChatMessages === 'function') {
      window.renderChatMessages();
    }

    var appsListEl = document.getElementById('bound-apps-list');
    if (appsListEl) {
      if (state.boundApps.length === 0) {
        appsListEl.innerHTML = '<div class="section-desc">目前尚未新增任何連結，可於上方新增或點「立即從雲端拉取」。</div>';
      } else {
        appsListEl.innerHTML = state.boundApps.map(function (appItem, idx) {
          var safeName = escapeHtml(appItem.name || '未命名連結');
          var safeLabel = escapeHtml(appItem.label || '');
          var rawUrl = String(appItem.url || '').trim();
          var safeUrlText = escapeHtml(rawUrl);
          var safeUrlAttr = escapeAttr(rawUrl);
          var isValidUrl = isSafeHttpUrl(rawUrl);
          var isSpotifyApp = /spotify/i.test((appItem.name || '') + ' ' + rawUrl);
          var openBtnHtml = !isValidUrl
            ? '<span class="count-chip">網址無效</span>'
            : (isSpotifyApp
              ? '<button type="button" class="pill-btn compact-pill primary-btn" data-app-action="spotify" data-app-url="' + safeUrlAttr + '">直接播放</button>'
              : '<a href="' + safeUrlAttr + '" target="_blank" rel="noopener noreferrer" class="pill-btn compact-pill primary-btn" style="text-decoration:none;">開啟</a>');
          return '<div class="list-item-row">'
            + '<div class="list-item-info"><div class="list-item-title">' + safeName + (safeLabel ? '（' + safeLabel + '）' : '') + '</div>'
            + '<div class="list-item-sub">' + safeUrlText + '</div></div>'
            + '<div class="inline-btn-group">'
            + openBtnHtml
            + '<button type="button" class="pill-btn compact-pill danger-btn" data-app-action="remove" data-app-idx="' + idx + '">刪除</button>'
            + '</div></div>';
        }).join('');
      }
    }

    var keysListEl = document.getElementById('admin-keys-list');
    if (keysListEl) {
      var isAdmin = isCurrentUserAdmin();
      var allKeys = [];
      PROVIDERS.forEach(function (p) {
        var arr = state[p.stateKey] || [];
        for (var i = 0; i < arr.length; i++) {
          allKeys.push({ type: p.type, label: p.label, key: arr[i], idx: i });
        }
      });

      if (allKeys.length === 0) {
        keysListEl.innerHTML = '<div class="section-desc">目前共有 0 組金鑰。支援 Gemini、Groq、OpenRouter、Hugging Face、Mistral AI。</div>';
      } else {
        keysListEl.innerHTML = allKeys.map(function (item) {
          var masked = item.key.slice(0, 6) + '••••••' + item.key.slice(-4);
          var st = state.keyStatuses[item.key];
          var statusHtml = '';
          if (st) {
            var cls = st.rateLimited ? 'key-status-warn' : (st.ok ? 'key-status-ok' : 'key-status-err');
            statusHtml = '<div class="' + cls + '">' + escapeHtml(st.msg) + '</div>';
          }
          var typeAttr = escapeAttr(item.type);
          var removeBtnHtml = isAdmin
            ? '<button type="button" class="pill-btn compact-pill danger-btn" data-key-action="remove" data-key-type="' + typeAttr + '" data-key-idx="' + item.idx + '">移除</button>'
            : '';
          return '<div class="list-item-row">'
            + '<div class="list-item-info"><div class="list-item-title">' + escapeHtml(item.label) + ' API 金鑰</div>'
            + '<div class="list-item-sub">' + escapeHtml(masked) + '</div>' + statusHtml + '</div>'
            + '<div class="inline-btn-group">'
            + '<button type="button" class="pill-btn compact-pill" data-key-action="test" data-key-type="' + typeAttr + '" data-key-idx="' + item.idx + '">測試</button>'
            + removeBtnHtml
            + '</div></div>';
        }).join('');
      }
    }

    renderUserAdminLists();
  }

  window.saveCloudSyncUrl = function () {
    var input = document.getElementById('cloud-sync-url-input');
    var val = input ? normalizeUrl(input.value) : '';
    if (!val || !/^https:\/\//i.test(val)) {
      window.showToast('請輸入有效的 https:// /exec 網址');
      return;
    }
    if (isRetiredGasUrl(val)) {
      window.showToast('此網址為已停用的舊版部署，請改填最新版 /exec 網址');
      return;
    }
    input.value = val;
    localStorage.setItem('kashin_cloud_sync_url', val);
    persistStateToLocalVault();
    window.showToast('已儲存最新雲端同步網址');
    window.pullCloudVaultAndRender(true);
  };

  window.addCustomBoundApp = function () {
    var nameEl = document.getElementById('custom-app-name');
    var urlEl = document.getElementById('custom-app-url');
    var labelEl = document.getElementById('custom-app-label');
    var name = nameEl ? nameEl.value : '';
    var url = urlEl ? urlEl.value : '';
    var label = labelEl ? labelEl.value : '';
    if (!name.trim() || !url.trim()) {
      window.showToast('請輸入應用程式名稱與網址');
      return;
    }
    if (!isSafeHttpUrl(url)) {
      window.showToast('網址必須以 http:// 或 https:// 開頭');
      return;
    }
    state.boundApps.push({ name: name.trim(), url: url.trim(), label: label.trim() });
    if (nameEl) nameEl.value = '';
    if (urlEl) urlEl.value = '';
    if (labelEl) labelEl.value = '';
    renderAllListsAndChat();
    window.pushCloudVault(false, { replaceCollections: ['boundApps'] });
    window.showToast('已新增並同步連結');
  };

  window.removeBoundApp = function (idx) {
    if (idx < 0 || idx >= state.boundApps.length) return;
    state.boundApps.splice(idx, 1);
    renderAllListsAndChat();
    window.pushCloudVault(false, { replaceCollections: ['boundApps'] });
    window.showToast('已移除該筆連結');
  };

  window.addAdminApiKey = async function () {
    if (!isCurrentUserAdmin()) {
      window.showToast('僅管理員可管理共享 API 金鑰');
      return;
    }
    var input = document.getElementById('admin-key-input');
    var providerSelect = document.getElementById('admin-key-provider');
    var selectedProvider = providerSelect ? normalizeProviderType(providerSelect.value) : '';
    var rawVal = input ? String(input.value || '').trim() : '';
    if (!rawVal) {
      window.showToast('請貼上 API 金鑰');
      return;
    }

    var parts = rawVal.split(/[\s,;]+/);
    var addedList = [];
    var restoredList = [];

    parts.forEach(function (entry) {
      var parsed = extractKeyEntry(entry, selectedProvider);
      var clean = parsed.key;
      if (!clean || clean.length < 16) return;

      var detectedType = detectKeyProvider(clean, parsed.provider, true);
      var meta = getProviderMeta(detectedType);
      if (!meta) return;

      var rmIdx = state.removedKeys.indexOf(clean);
      if (rmIdx !== -1) {
        state.removedKeys.splice(rmIdx, 1);
        restoredList.push(clean);
      }

      var list = state[meta.stateKey];
      if (list.indexOf(clean) === -1) {
        list.push(clean);
        addedList.push({ type: meta.type, label: meta.label, key: clean });
      }
    });

    if (restoredList.length > 0) saveRemovedKeys();

    if (addedList.length === 0) {
      window.showToast('未識別到有效的新金鑰（請確認前綴或於下拉選單指定供應商）');
      return;
    }
    if (input) input.value = '';
    renderAllListsAndChat();
    window.pushCloudVault(false, restoredList.length > 0 ? { restoreSharedKeys: restoredList } : undefined);
    window.showToast('已新增 ' + addedList.length + ' 組金鑰，正在自動驗證...');
    if (window.KashinApp && typeof window.KashinApp.probeSingleKey === 'function') {
      for (var i = 0; i < addedList.length; i++) {
        var item = addedList[i];
        state.keyStatuses[item.key] = { testing: true, msg: '⏳ 自動驗證中...' };
        renderAllListsAndChat();
        state.keyStatuses[item.key] = await window.KashinApp.probeSingleKey(item.type, item.key);
        renderAllListsAndChat();
      }
    }
  };

  window.removeAdminApiKey = function (type, idx) {
    if (!isCurrentUserAdmin()) {
      window.showToast('僅管理員可移除共享 API 金鑰');
      return;
    }
    var meta = getProviderMeta(type);
    if (!meta) return;
    var list = state[meta.stateKey];
    if (idx < 0 || idx >= list.length) return;
    var removedKey = list[idx] || '';
    list.splice(idx, 1);

    if (removedKey) {
      registerRemovedKeys([removedKey]);
    }
    renderAllListsAndChat();
    window.pushCloudVault(false, removedKey ? { removeSharedKeys: [removedKey] } : undefined);
    window.showToast('已永久移除該組 ' + meta.label + ' 金鑰（已同步至雲端）');
  };

  /* 話題切換、登入認證閘道與工作區切換 */
  window.startNewTopic = function () {
    if (window.KashinApp.stopActivePreview) window.KashinApp.stopActivePreview(true);
    state.isSending = false;
    state.pendingSpotifyResults = [];
    state.lastRouteContext = null;
    if (typeof window.hideComposerSuggestions === 'function') window.hideComposerSuggestions();
    var inputEl = document.getElementById('input');
    if (inputEl) {
      inputEl.value = '';
      inputEl.placeholder = '輸入指令、歌名或「我的歌單」...';
      window.autoResizeComposerInput();
      inputEl.focus();
    }
    window.showToast('已開啟新話題輸入');
  };

  window.enterMainWorkspace = function (userObj) {
    if (!userObj || !userObj.email) {
      showAuthScreen();
      return;
    }
    var cleanEmail = String(userObj.email).trim().toLowerCase();
    var access = Auth.evaluateUserAccess(cleanEmail);
    if (!access.allowed) {
      saveMinimalSession(userObj);
      showRegistrationScreen(userObj);
      return;
    }

    var sessionObj = {
      email: cleanEmail,
      name: userObj.name || (access.record && access.record.name) || cleanEmail.split('@')[0],
      picture: userObj.picture || '4893.png',
      role: access.isAdmin ? 'admin' : 'user',
      isAdmin: access.isAdmin,
      isPresetAdmin: access.isPresetAdmin,
      status: 'approved'
    };
    var activeToken = userObj.clearToken
      ? ''
      : (isValidTokenForEmail(userObj.idToken, cleanEmail) ? normalizeRawToken(userObj.idToken) : getActiveIdToken(cleanEmail));
    if (activeToken) sessionObj.idToken = activeToken;
    if (userObj.clearToken) sessionObj.clearToken = true;

    window.currentUser = sessionObj;
    saveMinimalSession(sessionObj);

    var authEl = document.getElementById('auth-screen');
    var regEl = document.getElementById('register-screen');
    var appEl = document.getElementById('app-screen');
    if (authEl) { authEl.classList.add('hidden'); authEl.style.display = 'none'; }
    if (regEl) { regEl.classList.add('hidden'); regEl.style.display = 'none'; }
    if (appEl) { appEl.classList.remove('hidden'); appEl.style.display = 'flex'; }

    var nameEl = document.getElementById('user-name');
    var picEl = document.getElementById('user-avatar');
    if (nameEl) nameEl.textContent = sessionObj.name;
    if (picEl) picEl.src = sessionObj.picture;

    applyRoleUI();
    loadLocalVaultIntoState();

    if (!activeToken) {
      var badge = document.getElementById('sync-status-badge');
      if (badge) badge.textContent = '狀態：缺少有效 Google 憑證（請重新登入以同步雲端）';
      window.showToast('缺少有效 Google 登入憑證，僅能檢視本機資料；請重新以 Google 登入');
      if (!userObj.clearToken) {
        setTimeout(function () { window.promptGoogleReauth({ silent: true }); }, 600);
      }
    }

    if (Auth.consumeAdminAutoOpenFlag(cleanEmail, access.record)) {
      setTimeout(function () { window.openAdminUsersModal(); }, 180);
      window.showToast('歡迎管理員！已為您直接開啟使用者管理介面');
    }

    window.pullCloudVaultAndRender(false, { silentAuthError: !activeToken });
  };
  window.enterApp = function (email, name, picture) {
    window.enterMainWorkspace({ email: email, name: name, picture: picture });
  };

  async function completeSignInWithGate(profile, options) {
    var opts = options || {};
    var cleanEmail = String((profile && profile.email) || '').trim().toLowerCase();
    if (!cleanEmail) return;
    var userObj = {
      email: cleanEmail,
      name: (profile && profile.name) || cleanEmail.split('@')[0],
      picture: (profile && profile.picture) || '4893.png'
    };
    if (profile && profile.clearToken) {
      userObj.clearToken = true;
    } else if (profile && profile.idToken) {
      var check = inspectTokenForEmail(profile.idToken, cleanEmail);
      if (check.ok) {
        userObj.idToken = normalizeRawToken(profile.idToken);
      } else {
        var authMsgErr = document.getElementById('auth-status-msg');
        var msg = 'Google 登入憑證驗證失敗：' + formatAuthReasonZh(check.reason);
        if (authMsgErr) authMsgErr.textContent = msg;
        window.showToast(msg);
        return;
      }
    }
    saveMinimalSession(userObj);

    if (!opts.skipPull) {
      var authMsg = document.getElementById('auth-status-msg');
      if (authMsg) authMsg.textContent = '正在驗證帳號使用權限...';
      await pullRemoteRegistryAndKeys(cleanEmail);
    }

    var access = Auth.evaluateUserAccess(cleanEmail);
    if (!access.allowed) {
      if (access.status === 'revoked') Auth.deleteUserLocalVault(cleanEmail);
      showRegistrationScreen(userObj);
      return;
    }

    window.enterMainWorkspace(userObj);
    window.showToast((access.isAdmin ? '管理員' : '已授權使用者') + '已登入：' + cleanEmail);
  }

  function handleGoogleCredentialResponse(resp) {
    var credential = normalizeRawToken(resp && resp.credential);
    var check = inspectTokenForEmail(credential, '');
    if (!check.ok || !check.payload || !check.payload.email) {
      var errText = 'Google 登入憑證驗證失敗：' + formatAuthReasonZh(check.reason);
      var authMsg = document.getElementById('auth-status-msg');
      if (authMsg) authMsg.textContent = errText;
      window.showToast(errText);
      return;
    }

    var tokenEmail = String(check.payload.email).trim().toLowerCase();
    var profile = {
      email: tokenEmail,
      name: check.payload.name || tokenEmail.split('@')[0],
      picture: check.payload.picture || '4893.png',
      idToken: credential
    };

    /* 若使用者已在主畫面且同帳號續期成功，直接更新憑證並重新同步，不中斷操作 */
    var appEl = document.getElementById('app-screen');
    var inApp = Boolean(appEl && !appEl.classList.contains('hidden') && appEl.style.display !== 'none');
    var currentEmail = resolveActiveEmail();
    if (inApp && currentEmail && currentEmail === tokenEmail) {
      saveMinimalSession(profile);
      if (window.currentUser) {
        delete window.currentUser.clearToken;
        window.currentUser.idToken = credential;
      }
      updateRegisterReauthHint(tokenEmail);
      window.showToast('已更新 Google 登入憑證，正在恢復雲端同步...');
      window.pullCloudVaultAndRender(false);
      return;
    }

    /* 若使用者在註冊頁同帳號續期成功，直接刷新提示並留原地操作 */
    var regEl = document.getElementById('register-screen');
    var inReg = Boolean(regEl && !regEl.classList.contains('hidden') && regEl.style.display !== 'none');
    if (inReg && currentEmail && currentEmail === tokenEmail) {
      saveMinimalSession(profile);
      updateRegisterReauthHint(tokenEmail);
      window.showToast('已更新 Google 登入憑證，您現在可以送出申請或檢查狀態');
      return;
    }

    completeSignInWithGate(profile);
  }

  function ensureGoogleGsiInitialized() {
    var clientId = getGoogleClientId();
    if (!clientId) return false;
    if (!(window.google && google.accounts && google.accounts.id)) return false;
    if (gsiInitializedClientId === clientId) return true;
    try {
      google.accounts.id.initialize({
        client_id: clientId,
        callback: handleGoogleCredentialResponse,
        auto_select: false
      });
      gsiInitializedClientId = clientId;
      return true;
    } catch (err) {
      if (window.console && console.warn) console.warn('[KashinAuth] GSI initialize failed:', err);
      return false;
    }
  }

  function ensureGoogleSignInButtonRendered() {
    var btnContainer = document.getElementById('google-signin-btn');
    if (!ensureGoogleGsiInitialized()) return false;
    if (!btnContainer || btnContainer.children.length > 0) return true;
    try {
      google.accounts.id.renderButton(btnContainer, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        width: 280
      });
      return true;
    } catch (err) {
      if (window.console && console.warn) console.warn('[KashinAuth] GSI renderButton failed:', err);
      return false;
    }
  }

  function waitAndRenderGoogleSignIn() {
    if (ensureGoogleSignInButtonRendered()) return;
    if (gsiPollTimer) return;
    gsiPollAttempts = 0;
    gsiPollTimer = setInterval(function () {
      gsiPollAttempts++;
      if (ensureGoogleSignInButtonRendered() || gsiPollAttempts >= 60) {
        clearInterval(gsiPollTimer);
        gsiPollTimer = null;
      }
    }, 250);
  }

  window.promptGoogleReauth = function (options) {
    var opts = options || {};
    var now = Date.now();
    if (opts.silent && now - lastReauthPromptTs < 60000) return false;
    lastReauthPromptTs = now;
    if (!ensureGoogleGsiInitialized()) {
      if (!opts.silent) {
        window.showToast('Google 登入元件尚未載入完成，請由頭像登出後重試');
      }
      return false;
    }
    try {
      google.accounts.id.prompt(function (notification) {
        var skipped = notification && (
          (typeof notification.isNotDisplayed === 'function' && notification.isNotDisplayed()) ||
          (typeof notification.isSkippedMoment === 'function' && notification.isSkippedMoment())
        );
        if (skipped && !opts.silent) {
          window.showToast('瀏覽器阻擋快速重新驗證，請由頭像登出並重新點擊 Google 登入按鈕');
        }
      });
      return true;
    } catch (err) {
      if (window.console && console.warn) console.warn('[KashinAuth] GSI prompt failed:', err);
      if (!opts.silent) window.showToast('無法開啟 Google 重新驗證，請登出後重新登入');
      return false;
    }
  };
  window.refreshGoogleIdToken = function () {
    return window.promptGoogleReauth({ silent: false });
  };

  window.handleFallbackEmailLogin = function () {
    var input = document.getElementById('fallback-email-input');
    var email = input ? String(input.value || '').trim().toLowerCase() : '';
    if (!email || email.indexOf('@') === -1) {
      window.showToast('請輸入有效的 Google 信箱');
      return;
    }
    window.showToast('提醒：備援信箱登入不含 Google 憑證，無法進行雲端同步');
    completeSignInWithGate({
      email: email,
      name: email.split('@')[0],
      picture: '4893.png',
      clearToken: true
    });
  };

  /* 彈窗、抽屜、頭像選單與帳號管理 */
  var clearArmTimer = null;
  var isClearArmed = false;

  function resetClearChatBtn() {
    isClearArmed = false;
    if (clearArmTimer) { clearTimeout(clearArmTimer); clearArmTimer = null; }
    var btn = document.getElementById('clear-chat-only-btn');
    if (btn) { btn.textContent = '刪對話'; btn.classList.remove('armed'); }
  }

  window.handleClearChatOnly = function (e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    var btn = document.getElementById('clear-chat-only-btn');
    if (!isClearArmed) {
      isClearArmed = true;
      if (btn) { btn.textContent = '確定刪對話？'; btn.classList.add('armed'); }
      clearArmTimer = setTimeout(resetClearChatBtn, 3500);
      return;
    }
    resetClearChatBtn();
    if (window.KashinApp.stopActivePreview) window.KashinApp.stopActivePreview(false);
    state.messages = [];
    state.pendingSpotifyResults = [];
    state.lastRouteContext = null;
    var extra = ensureExtraVaultObject();
    extra.deletedMessageKeys = {};
    extra.unstarredMessageKeys = {};
    window.messagesState = state.messages;
    persistStateToLocalVault();
    if (typeof window.renderChatMessages === 'function') window.renderChatMessages();
    window.pushCloudVault(false, { clearMessages: true });
    window.showToast('已清空所有對話（帳號、金鑰、黑名單與連結設定已保留）');
  };

  window.forceOpenAppsModal = function (e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    var urlInput = document.getElementById('cloud-sync-url-input');
    if (urlInput) urlInput.value = getGasUrl();
    renderAllListsAndChat();
    var modal = document.getElementById('apps-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    modal.classList.add('open');
    modal.style.display = 'flex';
  };
  window.openAppsModal = window.forceOpenAppsModal;

  window.closeAppsModal = function (e) {
    if (e && e.target && e.target.id !== 'apps-modal') return;
    var modal = document.getElementById('apps-modal');
    if (modal) { modal.classList.remove('open'); modal.style.display = 'none'; }
  };

  window.openFeaturesModal = function (e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    var modal = document.getElementById('features-modal');
    if (modal) { modal.classList.remove('hidden'); modal.classList.add('open'); modal.style.display = 'flex'; }
  };

  window.closeFeaturesModal = function (e) {
    if (e && e.target && e.target.id !== 'features-modal') return;
    var modal = document.getElementById('features-modal');
    if (modal) { modal.classList.remove('open'); modal.style.display = 'none'; }
  };

  window.openAdminUsersModal = function () {
    if (!isCurrentUserAdmin()) {
      window.showToast('僅管理員可檢視使用者管理清單');
      return;
    }
    renderAllListsAndChat();
    var modal = document.getElementById('admin-users-modal');
    if (modal) { modal.classList.remove('hidden'); modal.classList.add('open'); modal.style.display = 'flex'; }
    window.pullCloudVaultAndRender(false, { registryOnly: true });
  };
  window.openUserAdminModal = window.openAdminUsersModal;

  window.closeAdminUsersModal = function (e) {
    if (e && e.target && e.target.id !== 'admin-users-modal') return;
    var modal = document.getElementById('admin-users-modal');
    if (modal) { modal.classList.remove('open'); modal.style.display = 'none'; }
  };
  window.closeUserAdminModal = window.closeAdminUsersModal;

  window.openToolsDrawer = function () {
    var drawer = document.getElementById('tools-drawer');
    var backdrop = document.getElementById('drawer-backdrop');
    if (backdrop) { backdrop.classList.add('open'); backdrop.style.display = 'block'; }
    if (drawer) { drawer.classList.remove('hidden'); drawer.classList.add('open'); drawer.setAttribute('aria-hidden', 'false'); }
  };

  window.closeToolsDrawer = function () {
    var drawer = document.getElementById('tools-drawer');
    var backdrop = document.getElementById('drawer-backdrop');
    if (drawer) { drawer.classList.remove('open', 'active'); drawer.setAttribute('aria-hidden', 'true'); }
    if (backdrop) { backdrop.classList.remove('open', 'active'); backdrop.style.display = 'none'; }
  };

  window.triggerPresetPrompt = function (promptText) {
    state.isSending = false;
    var inputEl = document.getElementById('input');
    if (!inputEl) return;
    inputEl.value = promptText;
    window.handleUnifiedSendMessage();
  };

  window.runQuickRouteFromModal = function (mode) {
    var origin = (document.getElementById('route-origin-input') || {}).value || '';
    var dest = (document.getElementById('route-dest-input') || {}).value || '';
    if (!dest.trim()) {
      window.showToast('請輸入目的地名稱或地址');
      return;
    }
    window.closeFeaturesModal();
    var modeLabel = mode === 'walking' ? '步行' : (mode === 'transit' ? '大眾運輸' : '開車最短距離');
    var prompt = origin.trim()
      ? '請規劃從「' + origin.trim() + '」到「' + dest.trim() + '」的' + modeLabel + '路線'
      : '我要去「' + dest.trim() + '」，請規劃' + modeLabel + '路線';
    window.executeRealRouteFlow(origin.trim(), dest.trim(), mode, prompt);
  };

  window.openAvatarMenu = function (e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    var userObj = window.currentUser || {};
    var nameEl = document.getElementById('menu-user-name');
    var emailEl = document.getElementById('menu-user-email');
    var picEl = document.getElementById('menu-user-avatar');
    var hzEl = document.getElementById('menu-hz-hint');
    if (nameEl) nameEl.textContent = userObj.name || '使用者';
    if (emailEl) emailEl.textContent = userObj.email || '本地模式';
    if (picEl && userObj.picture) picEl.src = userObj.picture;
    if (hzEl) hzEl.textContent = (window.__KASHIN_REFRESH_HZ__ || 120) + 'Hz';
    applyRoleUI();

    backToAvatarMain();
    var overlay = document.getElementById('avatar-menu-overlay');
    if (overlay) { overlay.classList.add('open'); overlay.style.display = 'flex'; }
  };

  window.closeAvatarMenu = function (e) {
    if (e && e.target && e.target.id !== 'avatar-menu-overlay') return;
    var overlay = document.getElementById('avatar-menu-overlay');
    if (overlay) { overlay.classList.remove('open'); overlay.style.display = 'none'; }
    window.hideDeleteAccountConfirm();
  };

  window.openAvatarSettingsView = function () {
    var mainEl = document.getElementById('avatar-menu-main');
    var settingsEl = document.getElementById('avatar-menu-settings');
    if (mainEl) mainEl.style.display = 'none';
    if (settingsEl) settingsEl.style.display = 'flex';
  };

  window.backToAvatarMain = function () {
    var mainEl = document.getElementById('avatar-menu-main');
    var settingsEl = document.getElementById('avatar-menu-settings');
    if (settingsEl) settingsEl.style.display = 'none';
    if (mainEl) mainEl.style.display = 'flex';
    window.hideDeleteAccountConfirm();
  };

  window.toggleLowPowerMode = function () {
    state.uiPrefs.lowPowerMode = true;
    localStorage.setItem('kashin_low_power_mode', '1');
    document.body.classList.add('low-power-static');
    var btn = document.getElementById('toggle-low-power-btn');
    if (btn) btn.textContent = '已開啟';
    window.pushCloudVault(false);
    window.showToast('已全域封鎖重複瀑布動畫並同步偏好設定');
  };

  window.menuActionApps = function () { window.closeAvatarMenu(); window.forceOpenAppsModal(); };
  window.menuActionFeatures = function () { window.closeAvatarMenu(); window.openFeaturesModal(); };
  window.menuActionSyncNow = async function () {
    var hint = document.getElementById('menu-sync-hint');
    if (hint) hint.textContent = '拉取中...';
    await window.pullCloudVaultAndRender(true);
    if (hint) hint.textContent = '已完成同步';
  };
  window.menuActionCopyDiag = function () {
    harvestAllAvailableKeys();
    var totalKeys = getTotalKeyCount();
    var breakdown = PROVIDERS.map(function (p) {
      return p.label + ':' + (state[p.stateKey] || []).length;
    }).join(', ');
    var roleTag = isCurrentUserAdmin() ? 'admin' : 'user';
    var activeEmail = resolveActiveEmail();
    var tokenInfo = 'no-token';
    if (Auth && typeof Auth.getIdTokenStatus === 'function') {
      var st = Auth.getIdTokenStatus({ expectedEmail: activeEmail, expectedClientId: getGoogleClientId() });
      tokenInfo = st.hasToken
        ? ('idToken(剩' + Math.max(0, Math.round((st.remainingSec || 0) / 60)) + '分)')
        : ('no-token:' + (st.reason || 'missing'));
    } else {
      var diagTok = getActiveIdToken(activeEmail);
      if (diagTok) {
        var diagPayload = decodeJwtPayload(diagTok);
        var expVal = diagPayload && Number(diagPayload.exp);
        if (isFinite(expVal) && expVal > 0) {
          var expMs = expVal > 1e12 ? expVal : (expVal * 1000);
          var remMin = Math.max(0, Math.round((expMs - Date.now()) / 60000));
          tokenInfo = 'idToken(剩' + remMin + '分)';
        } else {
          tokenInfo = 'idToken';
        }
      }
    }
    var info = 'Kashin Assistant v1267 | 帳號: ' + (activeEmail || 'guest')
      + ' | 身分: ' + roleTag
      + ' | 憑證: ' + tokenInfo
      + ' | 對話: ' + state.messages.length
      + ' | 金鑰: ' + totalKeys + ' (' + breakdown + ')'
      + ' | 已刪黑名單: ' + state.removedKeys.length
      + ' | 連結: ' + state.boundApps.length
      + ' | 地點: ' + state.savedPlaces.length;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(info).then(function () {
        window.showToast('已複製完整同步統計與狀態資訊');
      }).catch(function () {
        window.showToast('複製失敗，請確認剪貼簿權限');
      });
    } else {
      window.showToast('目前瀏覽器不支援自動複製');
    }
    window.closeAvatarMenu();
  };
  window.menuActionLogout = function () {
    window.closeAvatarMenu();
    if (window.KashinApp.stopActivePreview) window.KashinApp.stopActivePreview(false);
    if (window.google && google.accounts && google.accounts.id) {
      try { google.accounts.id.disableAutoSelect(); } catch (e) {}
    }
    localStorage.removeItem('kashin_google_session');
    if (Auth && typeof Auth.clearIdToken === 'function') Auth.clearIdToken('logout');
    memorySession = null;
    window.currentUser = null;
    clearInMemoryPersonalState();
    location.reload();
  };
  window.logoutUser = window.menuActionLogout;
  window.logout = window.menuActionLogout;

  window.revealDeleteAccountConfirm = function () {
    var box = document.getElementById('delete-account-confirm-box');
    var input = document.getElementById('delete-account-input');
    if (box) box.style.display = 'flex';
    if (input) { input.value = ''; input.focus(); }
  };

  window.hideDeleteAccountConfirm = function () {
    var box = document.getElementById('delete-account-confirm-box');
    var input = document.getElementById('delete-account-input');
    if (box) box.style.display = 'none';
    if (input) { input.value = ''; }
  };

  window.executeDeleteAccount = async function () {
    var input = document.getElementById('delete-account-input');
    var typed = input ? String(input.value || '').trim() : '';
    if (typed !== '刪除帳號') {
      window.showToast('請完整輸入「刪除帳號」四個字以確認');
      if (input) input.focus();
      return;
    }
    var email = resolveActiveEmail();
    var gasUrl = getGasUrl();
    if (gasUrl && email) {
      try {
        var delBody = attachAuthFields({ action: 'delete_account', email: email });
        await fetchWithTimeout(gasUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(delBody)
        }, 8000);
      } catch (err) {}
    }
    if (window.google && google.accounts && google.accounts.id) {
      try { google.accounts.id.disableAutoSelect(); } catch (e) {}
    }
    if (Auth && typeof Auth.clearIdToken === 'function') Auth.clearIdToken('account_deleted');
    memorySession = null;
    window.currentUser = null;
    try {
      if (email) localStorage.removeItem('kashin_vault_' + email);
      var allKeys = [];
      for (var i = 0; i < localStorage.length; i++) {
        var k = localStorage.key(i);
        if (k && /kashin/i.test(k)) allKeys.push(k);
      }
      for (var j = 0; j < allKeys.length; j++) localStorage.removeItem(allKeys[j]);
    } catch (err) {}
    window.closeAvatarMenu();
    window.showToast('帳號與所有資料已永久刪除');
    setTimeout(function () { location.reload(); }, 600);
  };

  /* 匯出共用核心介面供 app-services.js 與 app-chat-ai.js 使用 */
  window.KashinApp = {
    SPOTIFY_PLAY_STORE_URL: SPOTIFY_PLAY_STORE_URL,
    LATEST_GAS_ENDPOINT: LATEST_GAS_ENDPOINT,
    RETIRED_GAS_TOKENS: RETIRED_GAS_TOKENS,
    OUTLINE_MIC_SVG: OUTLINE_MIC_SVG,
    OUTLINE_STOP_SVG: OUTLINE_STOP_SVG,
    PROVIDERS: PROVIDERS,
    getProviderMeta: getProviderMeta,
    getTotalKeyCount: getTotalKeyCount,
    state: state,
    fetchWithTimeout: fetchWithTimeout,
    normalizeUrl: normalizeUrl,
    getGasUrl: getGasUrl,
    resolveActiveEmail: resolveActiveEmail,
    getGoogleClientId: getGoogleClientId,
    decodeJwtPayload: decodeJwtPayload,
    isJwtUnexpired: isJwtUnexpired,
    isValidTokenForEmail: isValidTokenForEmail,
    getActiveIdToken: getActiveIdToken,
    promptGoogleReauth: window.promptGoogleReauth,
    saveRemovedKeys: saveRemovedKeys,
    pruneRemovedKeysFromState: pruneRemovedKeysFromState,
    harvestAllAvailableKeys: harvestAllAvailableKeys,
    escapeHtml: escapeHtml,
    escapeAttr: escapeAttr,
    isSafeHttpUrl: isSafeHttpUrl,
    makeMsgId: makeMsgId,
    buildMessageKey: buildMessageKey,
    persistStateToLocalVault: persistStateToLocalVault,
    renderAllListsAndChat: renderAllListsAndChat,
    isCurrentUserAdmin: isCurrentUserAdmin
  };

  /* 啟動初始化 */
  document.addEventListener('DOMContentLoaded', function () {
    document.body.classList.add('low-power-static');
    getGasUrl();
    harvestAllAvailableKeys();
    window.autoResizeComposerInput();
    ensureCoreDelegatedListeners();

    /* 使用者管理清單按鈕事件委派（避免信箱內含引號問題） */
    var adminModal = document.getElementById('admin-users-modal');
    if (adminModal) {
      adminModal.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-reg-action]') : null;
        if (!btn) return;
        ev.preventDefault();
        ev.stopPropagation();
        var action = btn.getAttribute('data-reg-action');
        var email = btn.getAttribute('data-email') || '';
        if (action === 'approve-user') window.approveUserRequest(email, 'user');
        else if (action === 'approve-admin') window.approveUserRequest(email, 'admin');
        else if (action === 'reject') window.rejectUserRequest(email);
        else if (action === 'toggle-role') window.toggleApprovedUserRole(email);
        else if (action === 'revoke') window.revokeApprovedUser(email);
      });
    }

    var featuresModal = document.getElementById('features-modal');
    if (featuresModal) {
      featuresModal.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-quick-cmd]') : null;
        if (btn) {
          ev.preventDefault();
          ev.stopPropagation();
          window.executeQuickCommand(btn.getAttribute('data-quick-cmd'));
        }
      });
    }

    var spotifyInput = document.getElementById('spotify-query-input');
    if (spotifyInput) {
      spotifyInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          window.submitSpotifyModalSearch();
        }
      });
    }

    var adminKeyInput = document.getElementById('admin-key-input');
    if (adminKeyInput) {
      adminKeyInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') {
          e.preventDefault();
          window.addAdminApiKey();
        }
      });
    }

    var inputEl = document.getElementById('input');
    if (inputEl) {
      inputEl.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && typeof window.hideComposerSuggestions === 'function') {
          window.hideComposerSuggestions();
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          window.handleUnifiedSendMessage();
        }
      });
    }

    /* 跨分頁即時監聽權限與 idToken 變更 */
    window.addEventListener('storage', function (ev) {
      if (ev.key === Auth.REGISTRY_STORAGE_KEY && window.currentUser) {
        enforceCurrentAccessAfterSync();
        renderUserAdminLists();
      }
      if ((ev.key === 'kashin_google_id_token' || ev.key === 'kashin_google_session') && window.currentUser) {
        var curEmail = resolveActiveEmail();
        var fresh = readRawStoredTokenForEmail(curEmail);
        if (!fresh) {
          var latestSaved = getSavedSession();
          if (latestSaved && latestSaved.email === curEmail && latestSaved.idToken) {
            fresh = latestSaved.idToken;
          }
        }
        if (fresh) {
          delete window.currentUser.clearToken;
          window.currentUser.idToken = fresh;
          updateRegisterReauthHint(curEmail);
        } else if (ev.key === 'kashin_google_id_token' && !ev.newValue) {
          delete window.currentUser.idToken;
          updateRegisterReauthHint(curEmail);
        }
      }
    });

    /* 切回分頁／App 時檢查權限（節流 15 秒，靜默處理認證錯誤避免洗版） */
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && window.currentUser) {
        var now = Date.now();
        if (now - lastVisibilityCheckTs > 15000) {
          lastVisibilityCheckTs = now;
          window.pullCloudVaultAndRender(false, { registryOnly: true, silentAuthError: true });
        }
      }
    });

    /* 啟動檢查登入與權限閘道 */
    var saved = getSavedSession();
    if (saved && saved.email) {
      var localAccess = Auth.evaluateUserAccess(saved.email);
      if (localAccess.allowed) {
        window.enterMainWorkspace(saved);
      } else {
        showRegistrationScreen(saved);
        pullRemoteRegistryAndKeys(saved.email, { silentAuthError: true }).then(function (res) {
          if (!res.ok) return;
          var remoteAccess = Auth.evaluateUserAccess(saved.email);
          if (remoteAccess.allowed) {
            window.enterMainWorkspace(saved);
          } else {
            showRegistrationScreen(saved);
          }
        });
      }
    } else {
      showAuthScreen();
      if (Auth.getPresetAdminEmails().length === 0) {
        var authMsg = document.getElementById('auth-status-msg');
        if (authMsg) authMsg.textContent = '提醒：請先在 js/config.js 設定 PRESET_ADMIN_EMAILS 核心管理員名單';
      }
    }

    waitAndRenderGoogleSignIn();
  }, { once: true });
})();
/* Kashin Assistant - 免 API 帳號連結橋接模組（Spotify / 多郵箱 / 語音喚醒捷徑） */
(function () {
  'use strict';

  var app = window.KashinApp;
  if (!app || !app.state) return;

  var state = app.state;
  var PLAY_STORE_URL = app.SPOTIFY_PLAY_STORE_URL || 'https://play.google.com/store/apps/details?id=com.spotify.music';
  var isAndroid = /Android/i.test(navigator.userAgent || '');

  function isSafeHttp(rawUrl) {
    if (typeof app.isSafeHttpUrl === 'function') return app.isSafeHttpUrl(rawUrl);
    return /^https?:\/\//i.test(String(rawUrl || '').trim());
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  function pushCollections(cols) {
    if (typeof window.pushCloudVault === 'function') {
      window.pushCloudVault(false, { replaceCollections: cols });
    } else if (typeof app.persistStateToLocalVault === 'function') {
      app.persistStateToLocalVault();
    }
  }

  /* =====================================================================
     第 1 點：Spotify 背景跳轉播放（免 API，帳號／通用連結 + Android Intent）
     ===================================================================== */
  function normalizeSpotifyHttpsUrl(rawUrl, fallbackQuery) {
    var s = String(rawUrl || '').trim();
    if (s && /^spotify:/i.test(s)) {
      var parts = s.replace(/^spotify:/i, '').split(':');
      if (parts[0] === 'search' && parts[1]) {
        return 'https://open.spotify.com/search/' + encodeURIComponent(parts.slice(1).join(' '));
      }
      if (parts.length >= 2 && /^(track|album|playlist|artist|show|episode|user)$/i.test(parts[0])) {
        return 'https://open.spotify.com/' + parts[0].toLowerCase() + '/' + encodeURIComponent(parts[1]);
      }
    }
    if (s && isSafeHttp(s) && /open\.spotify\.com/i.test(s)) {
      return s;
    }
    var q = String(fallbackQuery || '').trim();
    if (q) {
      return 'https://open.spotify.com/search/' + encodeURIComponent(q);
    }
    return '';
  }

  function buildSpotifyAndroidIntent(httpsUrl, usePlayStoreFallback) {
    var fallback = usePlayStoreFallback ? PLAY_STORE_URL : httpsUrl;
    var encodedFallback = encodeURIComponent(fallback);

    var searchMatch = httpsUrl.match(/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?search\/([^?#]+)/i);
    if (searchMatch) {
      return 'intent://search/' + searchMatch[1]
        + '#Intent;scheme=spotify;package=com.spotify.music;S.browser_fallback_url='
        + encodedFallback + ';end';
    }

    var entityMatch = httpsUrl.match(/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist|show|episode|user)\/([A-Za-z0-9._-]+)/i);
    if (entityMatch) {
      return 'intent://' + entityMatch[1].toLowerCase() + '/' + entityMatch[2]
        + '#Intent;scheme=spotify;package=com.spotify.music;S.browser_fallback_url='
        + encodedFallback + ';end';
    }

    return '';
  }

  window.launchSpotifyAppOrPlayStore = function (rawUrl, fallbackQuery, accountTag) {
    var httpsUrl = normalizeSpotifyHttpsUrl(rawUrl, fallbackQuery);
    if (!httpsUrl) {
      window.open(PLAY_STORE_URL, '_blank', 'noopener,noreferrer');
      toast('尚未綁定有效 Spotify 連結，已開啟下載／安裝頁面');
      return false;
    }

    if (isAndroid) {
      var intentUrl = buildSpotifyAndroidIntent(httpsUrl, false);
      if (intentUrl) {
        toast('正在跳轉 Spotify App' + (accountTag ? '（' + accountTag + '）' : '') + '，請於 App 內按下播放即可背景續播');
        window.location.href = intentUrl;
        return true;
      }
    }

    window.open(httpsUrl, '_blank', 'noopener,noreferrer');
    toast('已開啟 Spotify 帳號連結' + (accountTag ? '（' + accountTag + '）' : ''));
    return true;
  };

  window.submitSpotifyModalSearch = function () {
    var input = document.getElementById('spotify-query-input');
    var q = input ? String(input.value || '').trim() : '';
    if (!q) {
      toast('請輸入歌名、歌手或貼上 Spotify 歌單連結');
      return;
    }
    if (/^(https?:\/\/open\.spotify\.com\/|spotify:)/i.test(q)) {
      window.launchSpotifyAppOrPlayStore(q, '', '');
    } else {
      window.launchSpotifyAppOrPlayStore('', q, '');
    }
  };

  window.linkSpotifyPersonalUrl = function (label, spotifyUrl) {
    var cleanUrl = normalizeSpotifyHttpsUrl(spotifyUrl, '');
    if (!cleanUrl) {
      toast('請貼上有效的 open.spotify.com 帳號、歌單或按讚歌曲連結');
      return false;
    }
    state.boundApps.push({
      name: String(label || 'Spotify 我的歌單').trim(),
      url: cleanUrl,
      label: 'Spotify 帳號連結'
    });
    if (typeof app.renderAllListsAndChat === 'function') app.renderAllListsAndChat();
    pushCollections(['boundApps']);
    toast('已綁定 Spotify 連結並同步');
    return true;
  };

  /* =====================================================================
     第 2 點：多郵箱帳號連結切換、跳轉發訊與巡信提醒（免 API）
     ===================================================================== */
  function detectMailProvider(email, explicitProvider) {
    var p = String(explicitProvider || '').trim().toLowerCase();
    if (p === 'gmail' || p === 'outlook' || p === 'yahoo' || p === 'custom') return p;
    var domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
    if (domain === 'gmail.com' || domain === 'googlemail.com') return 'gmail';
    if (/^(outlook|hotmail|live|msn)\./i.test(domain)) return 'outlook';
    if (/^(yahoo|ymail)\./i.test(domain)) return 'yahoo';
    return 'custom';
  }

  function buildMailInboxUrl(account) {
    var acc = account || {};
    var email = String(acc.email || '').trim().toLowerCase();
    var provider = detectMailProvider(email, acc.provider);
    if (provider === 'gmail') {
      return email
        ? 'https://accounts.google.com/AccountChooser?Email=' + encodeURIComponent(email) + '&continue=' + encodeURIComponent('https://mail.google.com/mail/')
        : 'https://mail.google.com/mail/';
    }
    if (provider === 'outlook') {
      return email
        ? 'https://outlook.live.com/mail/?login_hint=' + encodeURIComponent(email)
        : 'https://outlook.live.com/mail/0/';
    }
    if (provider === 'yahoo') return 'https://mail.yahoo.com/';
    return isSafeHttp(acc.url) ? String(acc.url).trim() : '';
  }

  function buildMailComposeUrl(account, draft, forceMailto) {
    var acc = account || {};
    var d = draft || {};
    var email = String(acc.email || '').trim().toLowerCase();
    var provider = detectMailProvider(email, acc.provider);
    var to = String(d.to || '').trim();
    var subject = String(d.subject || '');
    var body = String(d.body || '');

    if (forceMailto || provider === 'yahoo' || provider === 'custom') {
      var qs = [];
      if (subject) qs.push('subject=' + encodeURIComponent(subject));
      if (body) qs.push('body=' + encodeURIComponent(body));
      return 'mailto:' + encodeURIComponent(to).replace(/%40/g, '@').replace(/%2C/gi, ',') + (qs.length ? '?' + qs.join('&') : '');
    }
    if (provider === 'gmail') {
      var gParams = ['view=cm', 'fs=1'];
      if (email) gParams.push('authuser=' + encodeURIComponent(email));
      if (to) gParams.push('to=' + encodeURIComponent(to));
      if (subject) gParams.push('su=' + encodeURIComponent(subject));
      if (body) gParams.push('body=' + encodeURIComponent(body));
      return 'https://mail.google.com/mail/?' + gParams.join('&');
    }
    var oParams = [];
    if (to) oParams.push('to=' + encodeURIComponent(to));
    if (subject) oParams.push('subject=' + encodeURIComponent(subject));
    if (body) oParams.push('body=' + encodeURIComponent(body));
    return 'https://outlook.live.com/mail/0/deeplink/compose' + (oParams.length ? '?' + oParams.join('&') : '');
  }

  window.addLinkedMailAccount = function (entry) {
    var e = entry || {};
    var email = String(e.email || '').trim().toLowerCase();
    var provider = detectMailProvider(email, e.provider);
    var customUrl = String(e.url || '').trim();
    var label = String(e.label || '').trim();

    if (!email && !isSafeHttp(customUrl)) {
      toast('請輸入有效信箱或 http/https 網頁信箱網址');
      return false;
    }
    if (provider === 'custom' && !isSafeHttp(customUrl)) {
      toast('自訂郵箱請填寫完整的 https:// 網頁信箱登入網址');
      return false;
    }

    var finalUrl = isSafeHttp(customUrl) ? customUrl : buildMailInboxUrl({ email: email, provider: provider });
    var dupKey = (email || finalUrl.toLowerCase()) + '|' + provider;
    var exists = state.mailAccounts.some(function (m) {
      return (String(m.email || m.url || '').trim().toLowerCase() + '|' + String(m.provider || '').toLowerCase()) === dupKey;
    });
    if (exists) {
      toast('此郵箱帳號連結已存在');
      return false;
    }

    state.mailAccounts.push({
      email: email,
      provider: provider,
      url: finalUrl,
      label: label || (email || provider.toUpperCase())
    });
    pushCollections(['mailAccounts']);
    toast('已加入郵箱帳號連結（免 API／無須授權信件讀取）');
    return true;
  };

  window.removeLinkedMailAccount = function (idx) {
    if (idx < 0 || idx >= state.mailAccounts.length) return;
    state.mailAccounts.splice(idx, 1);
    pushCollections(['mailAccounts']);
    toast('已移除該郵箱帳號連結');
  };

  window.openLinkedMailInbox = function (idx) {
    var acc = state.mailAccounts[idx];
    if (!acc) return;
    var url = buildMailInboxUrl(acc);
    if (!isSafeHttp(url)) {
      toast('該郵箱未設定有效連結');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
    toast('已切換開啟：' + (acc.label || acc.email || acc.provider));
  };

  window.openLinkedMailCompose = function (idx, draft, forceMailto) {
    var acc = state.mailAccounts[idx] || {};
    var url = buildMailComposeUrl(acc, draft, Boolean(forceMailto));
    if (/^mailto:/i.test(url)) {
      window.location.href = url;
      toast('已交給裝置預設郵件 App 撰寫');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
    toast('已開啟寫信頁面：' + (acc.label || acc.email || acc.provider));
  };

  /* =====================================================================
     第 5 點：「Hello KA」免 API 喚醒（OS 捷徑 / 助理帳號連結入口）
     ===================================================================== */
  window.getWakeShortcutUrls = function (sampleCmd) {
    var base = window.location.origin + window.location.pathname;
    var out = {
      voiceEntry: base + '?wake=ka&voice=1',
      mailShortcut: base + '?wake=ka&cmd=' + encodeURIComponent(sampleCmd || '查看我的信箱連結'),
      spotifyShortcut: base + '?wake=ka&cmd=' + encodeURIComponent('打開我的 Spotify 歌單')
    };
    return out;
  };

  function consumeWakeUrlParams() {
    var params;
    try {
      params = new URLSearchParams(window.location.search || '');
    } catch (e) {
      return;
    }
    var wake = String(params.get('wake') || '').toLowerCase();
    var wantVoice = params.get('voice') === '1';
    var cmd = String(params.get('cmd') || '').trim();
    if (!wake && !wantVoice && !cmd) return;

    // 讀取後立即移除網址參數，避免重新整理重複觸發
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    } catch (e) {}

    var waitTicks = 0;
    var applyWhenReady = function () {
      var appEl = document.getElementById('app-screen');
      var isReady = appEl && !appEl.classList.contains('hidden') && appEl.style.display !== 'none';
      if (!isReady) {
        if (waitTicks++ < 20) setTimeout(applyWhenReady, 400);
        return;
      }

      var inputEl = document.getElementById('input');
      if (cmd && inputEl) {
        inputEl.value = cmd.slice(0, 200);
        if (typeof window.autoResizeComposerInput === 'function') window.autoResizeComposerInput();
        inputEl.focus();
        toast('已透過捷徑預填指令，確認後按下傳送即可');
      } else if (wantVoice) {
        if (inputEl) inputEl.focus();
        toast('已從「Hello KA」捷徑開啟：瀏覽器安全限制需點一下麥克風開始收音');
      }
    };
    setTimeout(applyWhenReady, 250);
  }

  document.addEventListener('DOMContentLoaded', consumeWakeUrlParams, { once: true });

  window.KashinAccountLinks = {
    normalizeSpotifyHttpsUrl: normalizeSpotifyHttpsUrl,
    buildSpotifyAndroidIntent: buildSpotifyAndroidIntent,
    detectMailProvider: detectMailProvider,
    buildMailInboxUrl: buildMailInboxUrl,
    buildMailComposeUrl: buildMailComposeUrl,
    getWakeShortcutUrls: window.getWakeShortcutUrls
  };
})();
