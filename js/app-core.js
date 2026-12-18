/* Kashin Assistant - 核心狀態、權限閘道與審核流程、雲端全資料同步、多供應商金鑰池 CRUD（v1264） */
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
  /* 保留原檔已知的 2 組停用 deployment token；若 config.js / auth-sync.js 有第 3 組舊 token 請補入此陣列 */
  var RETIRED_GAS_TOKENS = [
    'AKfycbxvcoBGIL4-qsd4VlHWg6ocMCoNH-fcpGCGaS_ChaEO1bn6M2NmpFcIQ8cch3Ynj-r1',
    'AKfycbzNUS4eN_wNzolnBvu8trlbANKxuwdyRfbXS94Rdp1E4FGp4F9yjzupxQ7fepUVCjtT'
  ];

  var MAX_SYNC_MESSAGES = 500;
  var MAX_DELETED_MSG_KEYS = 500;
  var lastVisibilityCheckTs = 0;
  var armedRevokeEmail = '';
  var armedRevokeTimer = null;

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

  function makeMsgId() {
    return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function toEpochMs(val) {
    if (typeof val === 'number' && isFinite(val) && val > 0) return Math.floor(val);
    if (typeof val === 'string' && val.trim()) {
      var trimmed = val.trim();
      if (/^\d+$/.test(trimmed)) {
        var n = parseInt(trimmed, 10);
        return isFinite(n) && n > 0 ? n : 0;
      }
      var parsed = Date.parse(trimmed);
      return isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    return 0;
  }

  function getLegacyMessageKey(m) {
    if (!m) return '';
    return String(m.role || '') + '|' + String(m.timestamp || '') + '|' + String(m.content || '').slice(0, 80);
  }

  function getMessageSyncKey(m) {
    if (!m) return '';
    if (m.id) return 'id:' + String(m.id);
    return getLegacyMessageKey(m);
  }

  var state = {
    messages: [],
    messagesClearedAt: 0,
    deletedMessageKeys: [],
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
    state.messagesClearedAt = 0;
    state.deletedMessageKeys = [];
    state.boundApps = [];
    state.savedPlaces = [];
    state.alarms = [];
    state.weatherSchedule = null;
    state.mailAccounts = [];
    state.localCalendarEvents = [];
    state.extraVaultFields = {};
    state.pendingAttachments = [];
    state.pendingSpotifyResults = [];
    state.spotifyIdCache = {};
    state.lastRouteContext = null;
    state.keyStatuses = {};
    state.discoveredGeminiModels = null;
    state.discoveredGroqModels = null;
    state.discoveredOpenRouterModels = null;
    state.discoveredHfModels = null;
    state.discoveredMistralModels = null;
    PROVIDERS.forEach(function (p) {
      state[p.stateKey] = [];
      window[p.windowKey] = state[p.stateKey];
    });
    window.messagesState = state.messages;
  }

  /* 安全 URL 與 HTML 跳脫工具 */
  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isHttpUrl(rawUrl) {
    var clean = String(rawUrl || '').trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(clean);
  }

  function sanitizeHttpUrl(rawUrl) {
    var clean = String(rawUrl || '').trim().replace(/[\u0000-\u001F\u007F]/g, '');
    if (!/^https?:\/\//i.test(clean)) return '';
    return clean;
  }

  function isSafeImgSrc(rawSrc) {
    var clean = String(rawSrc || '').trim();
    if (!clean) return false;
    if (sanitizeHttpUrl(clean)) return true;
    return /^[a-zA-Z0-9._\-\/]+\.(?:png|jpe?g|webp|gif|svg)$/i.test(clean);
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

  function decodeJwtPayload(token) {
    try {
      var parts = String(token || '').split('.');
      if (parts.length < 2) return null;
      var base64Url = parts[1];
      var base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
      var jsonPayload = decodeURIComponent(atob(base64).split('').map(function (c) {
        return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
      }).join(''));
      return JSON.parse(jsonPayload);
    } catch (e) { return null; }
  }

  function isJwtExpired(token) {
    if (!token || typeof token !== 'string') return true;
    var payload = decodeJwtPayload(token);
    if (!payload || typeof payload.exp !== 'number') return true;
    return Date.now() >= (payload.exp * 1000 - 30000);
  }

  function getSavedSession() {
    try {
      var saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
      if (saved && saved.email) {
        return {
          email: String(saved.email).trim().toLowerCase(),
          name: saved.name || String(saved.email).split('@')[0],
          picture: isSafeImgSrc(saved.picture) ? saved.picture : '4893.png',
          idToken: typeof saved.idToken === 'string' ? saved.idToken : ''
        };
      }
    } catch (e) {}
    return null;
  }

  function saveMinimalSession(profile, explicitIdToken) {
    if (!profile || !profile.email) return;
    var cleanEmail = String(profile.email).trim().toLowerCase();
    var prev = getSavedSession();
    var tokenToSave = '';
    if (typeof explicitIdToken === 'string') {
      tokenToSave = explicitIdToken;
    } else if (profile.idToken && typeof profile.idToken === 'string') {
      tokenToSave = profile.idToken;
    } else if (prev && prev.email === cleanEmail && prev.idToken && !isJwtExpired(prev.idToken)) {
      tokenToSave = prev.idToken;
    }

    var clean = {
      email: cleanEmail,
      name: profile.name || cleanEmail.split('@')[0],
      picture: isSafeImgSrc(profile.picture) ? profile.picture : '4893.png',
      idToken: tokenToSave
    };
    try { localStorage.setItem('kashin_google_session', JSON.stringify(clean)); } catch (e) {}
  }

  function getValidIdToken(overrideToken) {
    if (overrideToken && !isJwtExpired(overrideToken)) return overrideToken;
    if (window.currentUser && window.currentUser.idToken && !isJwtExpired(window.currentUser.idToken)) {
      return window.currentUser.idToken;
    }
    var saved = getSavedSession();
    if (saved && saved.idToken && !isJwtExpired(saved.idToken)) {
      return saved.idToken;
    }
    if (Auth && typeof Auth.getIdToken === 'function') {
      var authToken = Auth.getIdToken();
      if (authToken && !isJwtExpired(authToken)) return authToken;
    }
    return '';
  }

  function clearStoredIdTokenOnly() {
    var saved = getSavedSession();
    if (saved && saved.email) {
      saveMinimalSession(saved, '');
    }
    if (window.currentUser) {
      window.currentUser.idToken = '';
    }
  }

  function handleReauthRequired(reason) {
    if (window.KashinApp && window.KashinApp.stopActivePreview) {
      window.KashinApp.stopActivePreview(false);
    }
    clearStoredIdTokenOnly();
    clearInMemoryPersonalState();
    window.currentUser = null;
    if (typeof window.closeAdminUsersModal === 'function') window.closeAdminUsersModal();
    if (typeof window.closeAppsModal === 'function') window.closeAppsModal();
    if (typeof window.closeFeaturesModal === 'function') window.closeFeaturesModal();
    if (typeof window.closeToolsDrawer === 'function') window.closeToolsDrawer();
    if (typeof window.closeAvatarMenu === 'function') window.closeAvatarMenu();
    showAuthScreen();
    var msg = reason || '登入憑證已過期或需要重新驗證，請重新點擊 Google 登入';
    var authMsg = document.getElementById('auth-status-msg');
    if (authMsg) authMsg.textContent = msg;
    window.showToast(msg);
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
    var trimmed = String(raw || '').trim();
    if (/^http:\/\//i.test(trimmed)) {
      return trimmed.replace(/^http:\/\//i, 'https://');
    }
    return trimmed.replace(/^Https:\/\//, 'https://');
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
    if (fromStorage && (!/^https:\/\//i.test(fromStorage) || isRetiredGasUrl(fromStorage))) {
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
    if (fromCfg && (!/^https:\/\//i.test(fromCfg) || isRetiredGasUrl(fromCfg))) {
      fromCfg = LATEST_GAS_ENDPOINT;
    }
    var resolved = fromStorage || fromCfg || LATEST_GAS_ENDPOINT;
    if (!fromStorageA) {
      try { localStorage.setItem('kashin_cloud_sync_url', resolved); } catch (e) {}
    }
    return resolved;
  }

  function resolveActiveEmail() {
    if (window.currentUser && window.currentUser.email) {
      return String(window.currentUser.email).trim().toLowerCase();
    }
    var saved = getSavedSession();
    if (saved && saved.email) return saved.email;
    return '';
  }

  async function postGasJson(bodyObj, timeoutMs, opts) {
    var options = opts || {};
    var gasUrl = getGasUrl();
    if (!gasUrl) return { ok: false, error: '未設定 GAS 網址' };

    var idToken = getValidIdToken(options.idToken);
    if (!idToken) {
      if (!options.silentReauth) {
        handleReauthRequired('登入憑證已過期，請重新點擊 Google 登入');
      }
      return { ok: false, reauthRequired: true, error: '缺少有效的 Google 登入憑證' };
    }

    var payload = Object.assign({}, bodyObj, { idToken: idToken });
    try {
      var res = await fetchWithTimeout(gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(payload)
      }, timeoutMs || 12000);

      var data = await res.json().catch(function () { return null; });
      if (res.status === 401 || (data && data.reauthRequired)) {
        if (!options.silentReauth) {
          handleReauthRequired((data && data.error) || '雲端要求重新驗證 Google 登入');
        }
        return {
          ok: false,
          reauthRequired: true,
          status: res.status,
          error: (data && data.error) ? data.error : '需要重新驗證登入'
        };
      }
      if (data && data.ok) {
        return { ok: true, data: data, status: res.status };
      }
      return {
        ok: false,
        data: data,
        status: res.status,
        error: (data && data.error) ? String(data.error) : ('雲端回應異常（HTTP ' + res.status + '）')
      };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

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
    var activeEmail = resolveActiveEmail();
    var activeVaultKey = activeEmail ? ('kashin_vault_' + activeEmail) : '';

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

    /* 僅從目前登入帳號自身的 Vault 擷取金鑰，防止跨帳號偷取或重複掃描黑名單/憑證 */
    if (activeVaultKey) {
      try {
        var activeVaultRaw = localStorage.getItem(activeVaultKey) || '';
        if (activeVaultRaw) {
          var geminiMatches = activeVaultRaw.match(/AIza[0-9A-Za-z\-_]{25,}/g);
          if (geminiMatches) geminiMatches.forEach(function (m) { registerRawKey(m, 'Gemini'); });
          var groqMatches = activeVaultRaw.match(/gsk_[0-9A-Za-z\-_]{25,}/g);
          if (groqMatches) groqMatches.forEach(function (m) { registerRawKey(m, 'Groq'); });
          var orMatches = activeVaultRaw.match(/sk-or-(?:v1-)?[0-9A-Za-z\-_]{20,}/g);
          if (orMatches) orMatches.forEach(function (m) { registerRawKey(m, 'OpenRouter'); });
          var hfMatches = activeVaultRaw.match(/hf_[0-9A-Za-z]{20,}/g);
          if (hfMatches) hfMatches.forEach(function (m) { registerRawKey(m, 'HuggingFace'); });
        }
      } catch (e) {}
    }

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
      if (map[k] !== undefined) {
        var existing = out[map[k]];
        if (item.starred) existing.starred = true;
        if (!existing.id && item.id) existing.id = item.id;
        if ((!existing.images || existing.images.length === 0) && Array.isArray(item.images)) {
          existing.images = item.images;
        }
      } else {
        map[k] = out.length;
        out.push(item);
      }
    }
    return out;
  }

  function recordDeletedMessageKey(msg) {
    if (!msg) return;
    var key = getMessageSyncKey(msg);
    var legacy = getLegacyMessageKey(msg);
    if (key && state.deletedMessageKeys.indexOf(key) === -1) {
      state.deletedMessageKeys.push(key);
    }
    if (legacy && legacy !== key && state.deletedMessageKeys.indexOf(legacy) === -1) {
      state.deletedMessageKeys.push(legacy);
    }
    if (state.deletedMessageKeys.length > MAX_DELETED_MSG_KEYS) {
      state.deletedMessageKeys = state.deletedMessageKeys.slice(-MAX_DELETED_MSG_KEYS);
    }
  }

  function isMessageTombstoned(msg) {
    if (!msg) return true;
    var ts = toEpochMs(msg.timestamp);
    if (state.messagesClearedAt > 0 && ts > 0 && ts <= state.messagesClearedAt) {
      return true;
    }
    var syncKey = getMessageSyncKey(msg);
    var legacyKey = getLegacyMessageKey(msg);
    if (syncKey && state.deletedMessageKeys.indexOf(syncKey) !== -1) return true;
    if (legacyKey && state.deletedMessageKeys.indexOf(legacyKey) !== -1) return true;
    return false;
  }

  function applyLowPowerModeUI() {
    var enabled = state.uiPrefs.lowPowerMode !== false;
    if (document.body) {
      document.body.classList.toggle('low-power-static', enabled);
    }
    var btn = document.getElementById('toggle-low-power-btn');
    if (btn) {
      btn.textContent = enabled ? '已開啟' : '已關閉';
      btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    }
  }

  /* 雲端全資料同步與本機 Vault */
  function mergeVaultIntoState(v) {
    if (!v || typeof v !== 'object') return;

    if (Array.isArray(v.removedKeys) && v.removedKeys.length > 0) {
      for (var rk = 0; rk < v.removedKeys.length; rk++) {
        var cleanRm = String(v.removedKeys[rk] || '').trim();
        if (cleanRm && state.removedKeys.indexOf(cleanRm) === -1) {
          state.removedKeys.push(cleanRm);
        }
      }
      saveRemovedKeys();
      pruneRemovedKeysFromState();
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
      if (typeof v.uiPrefs.lowPowerMode === 'boolean') {
        try { localStorage.setItem('kashin_low_power_mode', v.uiPrefs.lowPowerMode ? '1' : '0'); } catch (e) {}
        applyLowPowerModeUI();
      }
    }

    var incomingClearedAt = toEpochMs(v.messagesClearedAt);
    if (incomingClearedAt > state.messagesClearedAt) {
      state.messagesClearedAt = incomingClearedAt;
    }

    if (Array.isArray(v.deletedMessageKeys) && v.deletedMessageKeys.length > 0) {
      for (var dm = 0; dm < v.deletedMessageKeys.length; dm++) {
        var dKey = String(v.deletedMessageKeys[dm] || '').trim();
        if (dKey && state.deletedMessageKeys.indexOf(dKey) === -1) {
          state.deletedMessageKeys.push(dKey);
        }
      }
      if (state.deletedMessageKeys.length > MAX_DELETED_MSG_KEYS) {
        state.deletedMessageKeys = state.deletedMessageKeys.slice(-MAX_DELETED_MSG_KEYS);
      }
    }

    var incomingMsgs = v.messages || v.chatHistory || v.chats || v.history;
    if (Array.isArray(incomingMsgs) && incomingMsgs.length > 0) {
      state.messages = mergeUniqueItems(state.messages, incomingMsgs, getMessageSyncKey);
    }
    state.messages = state.messages.filter(function (m) {
      return !isMessageTombstoned(m);
    });
    state.messages.sort(function (a, b) {
      return toEpochMs(a.timestamp) - toEpochMs(b.timestamp);
    });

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
      messagesClearedAt: 1, deletedMessageKeys: 1, updatedAt: 1,
      geminiKeys: 1, gemini_keys: 1, geminiApiKeys: 1, geminiKey: 1,
      groqKeys: 1, groq_keys: 1, groqApiKeys: 1, groqKey: 1,
      openrouterKeys: 1, openrouter_keys: 1, openRouterKeys: 1, openrouterApiKeys: 1, openrouterKey: 1, openRouterKey: 1,
      hfKeys: 1, hf_keys: 1, huggingfaceKeys: 1, huggingface_keys: 1, hfApiKeys: 1, huggingfaceApiKeys: 1, hfKey: 1, huggingfaceKey: 1,
      mistralKeys: 1, mistral_keys: 1, mistralApiKeys: 1, mistralKey: 1,
      keys: 1, removedKeys: 1, cloudSyncUrl: 1, uiPrefs: 1,
      boundApps: 1, apps: 1, links: 1, bound_apps: 1,
      savedPlaces: 1, places: 1, locations: 1, favorites: 1,
      alarms: 1, weatherSchedule: 1, mailAccounts: 1, localCalendarEvents: 1,
      approvedUsers: 1, pendingUsers: 1, rejectedUsers: 1, revokedUsers: 1
    };
    for (var key in v) {
      if (Object.prototype.hasOwnProperty.call(v, key) && !reserved[key]) {
        state.extraVaultFields[key] = v[key];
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

  function isQuotaExceededError(err) {
    if (!err) return false;
    return err.name === 'QuotaExceededError'
      || err.name === 'NS_ERROR_DOM_QUOTA_REACHED'
      || err.code === 22
      || err.code === 1014;
  }

  function buildLocalMessagesSnapshot(maxCount, maxImages) {
    var imgCount = 0;
    return state.messages.slice(-maxCount).reverse().map(function (m) {
      var copy = Object.assign({}, m);
      if (Array.isArray(copy.images) && copy.images.length > 0) {
        imgCount++;
        if (imgCount > maxImages) {
          copy.imageCount = copy.imageCount || copy.images.length;
          delete copy.images;
        }
      }
      return copy;
    }).reverse();
  }

  function buildVaultPayload(messagesArr, nowTs) {
    return Object.assign({}, state.extraVaultFields, {
      messages: messagesArr,
      messagesClearedAt: state.messagesClearedAt,
      deletedMessageKeys: state.deletedMessageKeys,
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
      updatedAt: nowTs
    });
  }

  function persistStateToLocalVault() {
    var email = resolveActiveEmail();
    if (!email) return;
    harvestAllAvailableKeys();
    var nowTs = Date.now();
    var vaultKey = 'kashin_vault_' + email;

    try {
      localStorage.setItem(vaultKey, JSON.stringify(buildVaultPayload(buildLocalMessagesSnapshot(MAX_SYNC_MESSAGES, 15), nowTs)));
    } catch (err) {
      if (isQuotaExceededError(err)) {
        var savedFallback = false;
        var caps = [200, 80];
        for (var i = 0; i < caps.length; i++) {
          try {
            localStorage.setItem(vaultKey, JSON.stringify(buildVaultPayload(buildLocalMessagesSnapshot(caps[i], 0), nowTs)));
            savedFallback = true;
            break;
          } catch (innerErr) {}
        }
        window.showToast(savedFallback
          ? '本機空間已滿，已改用純文字模式備份最近對話'
          : '本機儲存空間已滿，請先清空部分舊對話');
      }
    }

    try {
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

  async function pullRemoteRegistryAndKeys(targetEmail, idTokenOverride) {
    var res = await postGasJson({
      action: 'pull',
      email: targetEmail || ''
    }, 12000, { idToken: idTokenOverride });
    if (!res.ok) {
      return { ok: false, reauthRequired: Boolean(res.reauthRequired), error: res.error || '雲端回傳空資料' };
    }
    var raw = res.data;
    var payload = (raw.data && typeof raw.data === 'object') ? raw.data : raw;
    applyRemoteRegistryPayload(payload);
    if (payload.sharedKeys) registerSharedKeysObject(payload.sharedKeys);
    if (raw.sharedKeys) registerSharedKeysObject(raw.sharedKeys);
    return { ok: true, raw: raw, payload: payload };
  }

  function acknowledgeAdminAutoOpen(email) {
    if (!email) return;
    postGasJson({
      action: 'ack_admin_open',
      email: email
    }, 8000, { silentReauth: true }).catch(function () {});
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
        acknowledgeAdminAutoOpen(email);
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

    var pullRes = await pullRemoteRegistryAndKeys(email);
    if (!pullRes.ok) {
      if (!opts.registryOnly && badge) badge.textContent = pullRes.reauthRequired ? '狀態：需重新登入 Google 帳號' : '狀態：雲端連線逾時或異常';
      if (notifyUser && !pullRes.reauthRequired) window.showToast('雲端拉取失敗：' + pullRes.error);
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
    mergeVaultIntoState(v);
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
      window.pushCloudVault(false, { replaceCollections: true });
    }

    var totalKeys = getTotalKeyCount();
    var summary = '對話 ' + state.messages.length + ' 則・金鑰 ' + totalKeys + ' 組・已刪黑名單 ' + state.removedKeys.length + ' 筆・連結 ' + state.boundApps.length + ' 筆・地點 ' + state.savedPlaces.length + ' 筆';
    if (badge) badge.textContent = '狀態：已完整同步（' + summary + '）';
    if (notifyUser) window.showToast('拉取完成：' + summary);
  };

  window.pushCloudVault = async function (notifyUser, extraFlags) {
    var email = resolveActiveEmail();
    var gasUrl = getGasUrl();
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

    var vaultToUpload = buildVaultPayload(cloudSafeMessages, Date.now());
    var badge = document.getElementById('sync-status-badge');
    if (badge) badge.textContent = '狀態：正在上傳備份至最新雲端...';

    var bodyObj = Object.assign({
      action: 'push',
      email: email,
      vault: vaultToUpload
    }, extraFlags || {});

    /* 僅管理員可同步共享金鑰與權限註冊表 */
    if (isCurrentUserAdmin()) {
      var db = Auth.getUserRegistryDB();
      bodyObj.sharedKeys = getSharedKeysSnapshot();
      bodyObj.approvedUsers = db.approved;
      bodyObj.pendingUsers = db.pending;
      bodyObj.rejectedUsers = db.rejected;
      bodyObj.revokedUsers = db.revoked;
      bodyObj.registryUpdatedAt = toEpochMs(db.updatedAt) || Date.now();
    }

    var res = await postGasJson(bodyObj, 12000);
    if (res.ok) {
      if (badge) badge.textContent = '狀態：已完整上傳備份（' + new Date().toLocaleTimeString('zh-TW', { hour12: false }) + '）';
      if (notifyUser) window.showToast('所有資料已完整備份至最新雲端');
      return true;
    }
    if (badge) badge.textContent = res.reauthRequired ? '狀態：需重新驗證登入' : '狀態：上傳失敗';
    return false;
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

  async function pushRegistryOnlyToCloud(extraActionPayload) {
    var db = Auth.getUserRegistryDB();
    var payload = Object.assign({
      action: 'push',
      email: resolveActiveEmail(),
      sharedKeys: getSharedKeysSnapshot(),
      approvedUsers: db.approved,
      pendingUsers: db.pending,
      rejectedUsers: db.rejected,
      revokedUsers: db.revoked,
      registryUpdatedAt: toEpochMs(db.updatedAt) || Date.now()
    }, extraActionPayload || {});

    var res = await postGasJson(payload, 12000);
    return Boolean(res.ok);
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

    if (Auth.getPresetAdminEmails().length === 0) {
      var authMsg = document.getElementById('auth-status-msg');
      if (authMsg) authMsg.textContent = '提醒：尚未在 js/config.js 設定 PRESET_ADMIN_EMAILS 核心管理員名單';
    }
  }
  window.showRegistrationScreen = showRegistrationScreen;

  window.submitAccessRequest = async function () {
    var saved = getSavedSession();
    var validToken = getValidIdToken();
    if (!saved || !saved.email || !validToken) {
      handleReauthRequired('請先使用 Google 帳號登入後再送出註冊申請');
      return;
    }

    var nameEl = document.getElementById('reg-name-input');
    var roleEl = document.getElementById('reg-role-select');
    var reasonEl = document.getElementById('register-reason-input') || document.getElementById('reg-note-input');

    var name = (nameEl && nameEl.value.trim()) || saved.name || saved.email.split('@')[0];
    var requestedRole = (roleEl && roleEl.value === 'admin') ? 'admin' : 'user';
    var note = reasonEl ? reasonEl.value.trim() : '';
    var now = Date.now();

    var pullRes = await pullRemoteRegistryAndKeys(saved.email, validToken);
    if (pullRes.reauthRequired) return;

    var accessCheck = Auth.evaluateUserAccess(saved.email);
    if (accessCheck.allowed) {
      await completeSignInWithGate(saved, { skipPull: true, idToken: validToken });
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

    var reqRes = await postGasJson({
      action: 'request_access',
      registryAction: 'request',
      email: saved.email,
      request: reqRecord,
      registryUpdatedAt: db.updatedAt
    }, 12000, { idToken: validToken });

    if (reqRes.reauthRequired) return;

    showRegistrationScreen(saved);
    window.showToast(reqRes.ok
      ? '已傳送註冊請求給管理員！'
      : ('雲端註冊請求送出失敗：' + reqRes.error));
  };
  window.submitRegistrationRequest = window.submitAccessRequest;

  window.recheckAccessRequestStatus = async function () {
    var saved = getSavedSession();
    var validToken = getValidIdToken();
    if (!saved || !saved.email || !validToken) {
      handleReauthRequired('登入憑證已過期，請重新登入 Google 帳號');
      return;
    }
    window.showToast('正在向雲端確認審核狀態...');
    var res = await pullRemoteRegistryAndKeys(saved.email, validToken);
    if (res.reauthRequired) return;

    var access = Auth.evaluateUserAccess(saved.email);
    if (access.allowed) {
      await completeSignInWithGate(saved, { skipPull: true, idToken: validToken });
      return;
    }
    showRegistrationScreen(saved);
    if (!res.ok) {
      window.showToast('雲端連線失敗：' + res.error);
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
          return '<div class="list-item-row">'
            + '<div class="list-item-info">'
            + '<div class="list-item-title">' + escapeHtml(p.name || p.email) + '（' + escapeHtml(p.email) + '）</div>'
            + '<div class="list-item-sub">備註：' + escapeHtml(p.note || '無') + '・時間：' + escapeHtml(p.requestedAt || '') + '</div>'
            + '<span class="role-tag-pill' + (p.requestedRole === 'admin' ? ' is-admin' : '') + '">' + reqLabel + '</span>'
            + '</div>'
            + '<div class="inline-btn-group">'
            + '<button type="button" class="pill-btn compact-pill primary-btn" data-reg-action="approve-user" data-email="' + escapeHtml(p.email) + '">同意（使用者）</button>'
            + '<button type="button" class="pill-btn compact-pill" style="border-color:rgba(244,114,182,0.55);color:#fbcfe8;" data-reg-action="approve-admin" data-email="' + escapeHtml(p.email) + '">同意（管理員）</button>'
            + '<button type="button" class="pill-btn compact-pill danger-btn" data-reg-action="reject" data-email="' + escapeHtml(p.email) + '">不同意</button>'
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
          var controls = isPreset
            ? '<span class="count-chip">核心管理員</span>'
            : '<button type="button" class="pill-btn compact-pill" data-reg-action="toggle-role" data-email="' + escapeHtml(u.email) + '">改為' + (isAdminRole ? '使用者' : '管理員') + '</button>'
              + '<button type="button" class="pill-btn compact-pill danger-btn' + (isArmed ? ' armed' : '') + '" data-reg-action="revoke" data-email="' + escapeHtml(u.email) + '">' + (isArmed ? '確認關閉？' : '關閉權限') + '</button>';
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
    var ok = await pushRegistryOnlyToCloud({
      registryAction: 'approve',
      targetEmail: target,
      grantedRole: role
    });
    window.showToast(ok
      ? ('已同意 ' + (req.name || target) + ' 並授予' + (role === 'admin' ? '管理員' : '一般使用者') + '權限')
      : '本機已更新，但雲端同步未完成，請稍後重試');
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
    var ok = await pushRegistryOnlyToCloud({
      registryAction: 'reject',
      targetEmail: target
    });
    window.showToast(ok ? '已不同意該註冊請求（無法註冊）' : '本機已標記不同意，但雲端同步未完成');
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
    var ok = await pushRegistryOnlyToCloud({
      registryAction: 'toggle_role',
      targetEmail: target,
      nextRole: found.role
    });
    window.showToast(ok
      ? ('已將 ' + (found.name || target) + ' 調整為' + (found.role === 'admin' ? '管理員' : '一般使用者'))
      : '本機已切換身分，但雲端同步未完成');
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

    Auth.deleteUserLocalVault(target);

    /* 單次 revoke_user 呼叫：由後端原子性完成撤權、移除該帳號雲端 Vault 與寫入註冊表 */
    var revokeRes = await postGasJson({
      action: 'revoke_user',
      registryAction: 'revoke',
      email: resolveActiveEmail(),
      targetEmail: target,
      approvedUsers: db.approved,
      pendingUsers: db.pending,
      rejectedUsers: db.rejected,
      revokedUsers: db.revoked,
      registryUpdatedAt: db.updatedAt
    }, 12000);

    if (revokeRes.reauthRequired) return;

    renderUserAdminLists();
    if (target === resolveActiveEmail()) {
      enforceCurrentAccessAfterSync();
      return;
    }
    window.showToast(revokeRes.ok
      ? ('已關閉 ' + target + ' 的權限並從資料庫移除，對方須重新註冊申請')
      : ('本機已撤權，但雲端撤權未完成：' + revokeRes.error));
  };

  /* 清單渲染與連結／多供應商金鑰 CRUD（全面改用 data-* 事件委派） */
  function renderAllListsAndChat() {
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
          var safeName = escapeHtml((appItem && appItem.name) || '未命名連結');
          var safeLabel = escapeHtml((appItem && appItem.label) || '');
          var cleanUrl = sanitizeHttpUrl(appItem && appItem.url);
          var safeUrlText = escapeHtml(cleanUrl || (appItem && appItem.url) || '');
          var isSpotifyApp = /spotify/i.test(((appItem && appItem.name) || '') + ' ' + cleanUrl);
          var openBtnHtml = '';
          if (cleanUrl) {
            openBtnHtml = isSpotifyApp
              ? '<button type="button" class="pill-btn compact-pill primary-btn" data-app-action="spotify" data-app-idx="' + idx + '">直接播放</button>'
              : '<a href="' + escapeHtml(cleanUrl) + '" target="_blank" rel="noopener noreferrer" class="pill-btn compact-pill primary-btn" style="text-decoration:none;">開啟</a>';
          } else {
            openBtnHtml = '<span class="count-chip">無效網址</span>';
          }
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
          return '<div class="list-item-row">'
            + '<div class="list-item-info"><div class="list-item-title">' + escapeHtml(item.label) + ' API 金鑰</div>'
            + '<div class="list-item-sub">' + escapeHtml(masked) + '</div>' + statusHtml + '</div>'
            + '<div class="inline-btn-group">'
            + '<button type="button" class="pill-btn compact-pill" data-key-action="test" data-provider="' + escapeHtml(item.type) + '" data-key-idx="' + item.idx + '">測試</button>'
            + '<button type="button" class="pill-btn compact-pill danger-btn" data-key-action="remove" data-provider="' + escapeHtml(item.type) + '" data-key-idx="' + item.idx + '">移除</button>'
            + '</div></div>';
        }).join('');
      }
    }

    renderUserAdminLists();
  }

  window.saveCloudSyncUrl = function () {
    var input = document.getElementById('cloud-sync-url-input');
    var val = input ? normalizeUrl(input.value) : '';
    if (!val || !/^https:\/\/.+/i.test(val)) {
      window.showToast('請輸入有效的 https:// /exec 網址');
      return;
    }
    if (isRetiredGasUrl(val)) {
      window.showToast('此為已停用的舊版部署網址，請改用最新版本');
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
    var name = nameEl ? String(nameEl.value || '').trim() : '';
    var rawUrl = urlEl ? String(urlEl.value || '').trim() : '';
    var label = labelEl ? String(labelEl.value || '').trim() : '';
    if (!name || !rawUrl) {
      window.showToast('請輸入應用程式名稱與網址');
      return;
    }
    var safeUrl = sanitizeHttpUrl(rawUrl);
    if (!safeUrl || !isHttpUrl(safeUrl)) {
      window.showToast('網址必須以 http:// 或 https:// 開頭，且不可包含空白或無效字元');
      return;
    }
    state.boundApps.push({ name: name, url: safeUrl, label: label });
    if (nameEl) nameEl.value = '';
    if (urlEl) urlEl.value = '';
    if (labelEl) labelEl.value = '';
    renderAllListsAndChat();
    window.pushCloudVault(false);
    window.showToast('已新增並同步連結');
  };

  window.removeBoundApp = function (idx) {
    if (typeof idx !== 'number' || idx < 0 || idx >= state.boundApps.length) return;
    state.boundApps.splice(idx, 1);
    renderAllListsAndChat();
    window.pushCloudVault(false, { replaceCollections: true });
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
    var addSharedKeys = {};
    var removedChanged = false;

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
        removedChanged = true;
      }

      var list = state[meta.stateKey];
      if (list.indexOf(clean) === -1) {
        list.push(clean);
        addedList.push({ type: meta.type, label: meta.label, key: clean });
        if (!Array.isArray(addSharedKeys[meta.sharedField])) addSharedKeys[meta.sharedField] = [];
        addSharedKeys[meta.sharedField].push(clean);
      }
    });

    if (removedChanged) saveRemovedKeys();

    if (addedList.length === 0) {
      window.showToast('未識別到有效的新金鑰（請確認前綴或於下拉選單指定供應商）');
      return;
    }
    if (input) input.value = '';
    renderAllListsAndChat();
    window.pushCloudVault(false, { addSharedKeys: addSharedKeys });
    window.showToast('已新增 ' + addedList.length + ' 組金鑰，正在自動驗證...');
    for (var i = 0; i < addedList.length; i++) {
      var item = addedList[i];
      state.keyStatuses[item.key] = { testing: true, msg: '⏳ 自動驗證中...' };
      renderAllListsAndChat();
      state.keyStatuses[item.key] = await window.KashinApp.probeSingleKey(item.type, item.key);
      renderAllListsAndChat();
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
    if (typeof idx !== 'number' || idx < 0 || idx >= list.length) return;
    var removedKey = list[idx] || '';
    list.splice(idx, 1);

    var removeSharedKeys = {};
    if (removedKey) {
      removeSharedKeys[meta.sharedField] = [removedKey];
      if (state.removedKeys.indexOf(removedKey) === -1) {
        state.removedKeys.push(removedKey);
        saveRemovedKeys();
      }
      if (Auth && typeof Auth.removeKeyFromLocalGlobalStore === 'function') {
        Auth.removeKeyFromLocalGlobalStore(removedKey);
      }
    }
    renderAllListsAndChat();
    window.pushCloudVault(false, { removeSharedKeys: removeSharedKeys });
    window.showToast('已永久移除該組 ' + meta.label + ' 金鑰（已同步至雲端）');
  };

  /* 話題切換、登入認證閘道與工作區切換 */
  window.startNewTopic = function () {
    if (window.KashinApp.stopActivePreview) window.KashinApp.stopActivePreview(true);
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
    var validToken = getValidIdToken(userObj.idToken);
    if (!validToken) {
      handleReauthRequired('登入憑證已過期，請重新點擊 Google 登入');
      return;
    }
    var cleanEmail = String(userObj.email).trim().toLowerCase();
    var access = Auth.evaluateUserAccess(cleanEmail);
    if (!access.allowed) {
      saveMinimalSession(userObj, validToken);
      showRegistrationScreen(userObj);
      return;
    }

    var safePic = isSafeImgSrc(userObj.picture) ? userObj.picture : '4893.png';
    var sessionObj = {
      email: cleanEmail,
      name: userObj.name || (access.record && access.record.name) || cleanEmail.split('@')[0],
      picture: safePic,
      idToken: validToken,
      role: access.isAdmin ? 'admin' : 'user',
      isAdmin: access.isAdmin,
      isPresetAdmin: access.isPresetAdmin,
      status: 'approved'
    };
    window.currentUser = sessionObj;
    saveMinimalSession(sessionObj, validToken);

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
    applyLowPowerModeUI();
    loadLocalVaultIntoState();

    if (Auth.consumeAdminAutoOpenFlag(cleanEmail, access.record)) {
      acknowledgeAdminAutoOpen(cleanEmail);
      setTimeout(function () { window.openAdminUsersModal(); }, 180);
      window.showToast('歡迎管理員！已為您直接開啟使用者管理介面');
    }

    window.pullCloudVaultAndRender(false);
  };
  window.enterApp = function (email, name, picture, idToken) {
    window.enterMainWorkspace({ email: email, name: name, picture: picture, idToken: idToken });
  };

  async function completeSignInWithGate(profile, options) {
    var opts = options || {};
    var cleanEmail = String((profile && profile.email) || '').trim().toLowerCase();
    var idToken = getValidIdToken(opts.idToken || (profile && profile.idToken));
    if (!cleanEmail || !idToken) {
      window.showToast('Google 登入憑證無效，請重新登入');
      return;
    }
    var userObj = {
      email: cleanEmail,
      name: (profile && profile.name) || cleanEmail.split('@')[0],
      picture: (profile && isSafeImgSrc(profile.picture)) ? profile.picture : '4893.png',
      idToken: idToken
    };
    saveMinimalSession(userObj, idToken);

    if (!opts.skipPull) {
      var authMsg = document.getElementById('auth-status-msg');
      if (authMsg) authMsg.textContent = '正在驗證帳號使用權限...';
      var pullRes = await pullRemoteRegistryAndKeys(cleanEmail, idToken);
      if (pullRes.reauthRequired) return;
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

  function ensureGoogleSignInButtonRendered() {
    var btnContainer = document.getElementById('google-signin-btn');
    if (!btnContainer || btnContainer.children.length > 0) return;
    var clientId = (typeof DEFAULT_GOOGLE_CLIENT_ID !== 'undefined' && DEFAULT_GOOGLE_CLIENT_ID)
      ? DEFAULT_GOOGLE_CLIENT_ID
      : ((typeof GOOGLE_CLIENT_ID !== 'undefined') ? GOOGLE_CLIENT_ID : '');
    if (!clientId || clientId.indexOf('YOUR_GOOGLE_CLIENT_ID') !== -1) return;

    if (window.google && google.accounts && google.accounts.id) {
      try {
        google.accounts.id.initialize({
          client_id: clientId,
          callback: function (resp) {
            var credential = resp && typeof resp.credential === 'string' ? resp.credential : '';
            if (!credential || isJwtExpired(credential)) {
              window.showToast('Google 登入憑證已過期或無效，請再試一次');
              return;
            }
            var profile = decodeJwtPayload(credential);
            if (!profile || !profile.email || profile.email_verified === false) {
              window.showToast('Google 帳號信箱尚未通過驗證');
              return;
            }
            completeSignInWithGate({
              email: String(profile.email).toLowerCase(),
              name: profile.name || profile.email.split('@')[0],
              picture: profile.picture || '4893.png'
            }, { idToken: credential });
          }
        });
        google.accounts.id.renderButton(btnContainer, {
          theme: 'filled_black',
          size: 'large',
          shape: 'pill',
          width: 280
        });
      } catch (err) {}
    }
  }

  /* 已停用免驗簽信箱備援登入，防止冒用他人信箱 */
  window.handleFallbackEmailLogin = function () {
    var msg = '已停用免驗證信箱登入，請使用 Google 登入按鈕完成安全驗證';
    var authMsg = document.getElementById('auth-status-msg');
    if (authMsg) authMsg.textContent = msg;
    window.showToast(msg);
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
    var clearedAt = Date.now();
    state.messagesClearedAt = clearedAt;
    state.deletedMessageKeys = [];
    state.messages = [];
    state.pendingSpotifyResults = [];
    state.lastRouteContext = null;
    window.messagesState = state.messages;
    if (typeof window.renderChatMessages === 'function') window.renderChatMessages();
    window.pushCloudVault(false, { clearMessages: true, messagesClearedAt: clearedAt });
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
    if (state.isSending) {
      window.showToast('上一則訊息處理中，請稍候');
      return;
    }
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
    if (picEl && isSafeImgSrc(userObj.picture)) picEl.src = userObj.picture;
    if (hzEl) hzEl.textContent = (window.__KASHIN_REFRESH_HZ__ || 120) + 'Hz';
    applyRoleUI();
    applyLowPowerModeUI();

    backToAvatarMain();
    var overlay = document.getElementById('avatar-menu-overlay');
    if (overlay) { overlay.classList.add('open'); overlay.style.display = 'flex'; }
  };

  window.closeAvatarMenu = function (e) {
    if (e && e.target && e.target.id !== 'avatar-menu-overlay') return;
    var overlay = document.getElementById('avatar-menu-overlay');
    if (overlay) { overlay.classList.remove('open'); overlay.style.display = 'none'; }
    hideDeleteAccountConfirm();
  };

  window.openAvatarSettingsView = function () {
    document.getElementById('avatar-menu-main').style.display = 'none';
    document.getElementById('avatar-menu-settings').style.display = 'flex';
  };

  window.backToAvatarMain = function () {
    document.getElementById('avatar-menu-settings').style.display = 'none';
    document.getElementById('avatar-menu-main').style.display = 'flex';
    hideDeleteAccountConfirm();
  };

  window.toggleLowPowerMode = function () {
    var nextState = !(state.uiPrefs.lowPowerMode !== false);
    state.uiPrefs.lowPowerMode = nextState;
    try { localStorage.setItem('kashin_low_power_mode', nextState ? '1' : '0'); } catch (e) {}
    applyLowPowerModeUI();
    window.pushCloudVault(false);
    window.showToast(nextState
      ? '已開啟靜態省電模式（停用重複動畫並同步設定）'
      : '已關閉靜態省電模式（恢復動態效果並同步設定）');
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
    var info = 'Kashin Assistant v1264 | 帳號: ' + (resolveActiveEmail() || 'guest')
      + ' | 身分: ' + roleTag
      + ' | 對話: ' + state.messages.length
      + ' | 金鑰: ' + totalKeys + ' (' + breakdown + ')'
      + ' | 已刪黑名單: ' + state.removedKeys.length
      + ' | 連結: ' + state.boundApps.length
      + ' | 地點: ' + state.savedPlaces.length;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(info).catch(function () {});
    }
    window.showToast('已複製完整同步統計與狀態資訊');
    window.closeAvatarMenu();
  };
  window.menuActionLogout = function () {
    window.closeAvatarMenu();
    if (window.KashinApp.stopActivePreview) window.KashinApp.stopActivePreview(false);
    if (window.google && google.accounts && google.accounts.id) {
      try { google.accounts.id.disableAutoSelect(); } catch (e) {}
    }
    try { localStorage.removeItem('kashin_google_session'); } catch (e) {}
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
    if (!email) {
      window.showToast('找不到目前登入帳號');
      return;
    }
    var delRes = await postGasJson({
      action: 'delete_account',
      email: email
    }, 10000);
    if (delRes.reauthRequired) return;
    if (!delRes.ok) {
      window.showToast('雲端帳號刪除失敗，請稍後再試：' + delRes.error);
      return;
    }

    try {
      localStorage.removeItem('kashin_vault_' + email);
      localStorage.removeItem('kashin_google_session');
    } catch (err) {}
    clearInMemoryPersonalState();
    window.currentUser = null;
    window.closeAvatarMenu();
    window.showToast('帳號與雲端個人資料已永久刪除');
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
    makeMsgId: makeMsgId,
    toEpochMs: toEpochMs,
    getMessageSyncKey: getMessageSyncKey,
    recordDeletedMessageKey: recordDeletedMessageKey,
    fetchWithTimeout: fetchWithTimeout,
    normalizeUrl: normalizeUrl,
    isHttpUrl: isHttpUrl,
    sanitizeHttpUrl: sanitizeHttpUrl,
    isSafeImgSrc: isSafeImgSrc,
    getGasUrl: getGasUrl,
    getValidIdToken: getValidIdToken,
    handleReauthRequired: handleReauthRequired,
    postGasJson: postGasJson,
    resolveActiveEmail: resolveActiveEmail,
    saveRemovedKeys: saveRemovedKeys,
    pruneRemovedKeysFromState: pruneRemovedKeysFromState,
    harvestAllAvailableKeys: harvestAllAvailableKeys,
    escapeHtml: escapeHtml,
    persistStateToLocalVault: persistStateToLocalVault,
    renderAllListsAndChat: renderAllListsAndChat,
    isCurrentUserAdmin: isCurrentUserAdmin,
    applyLowPowerModeUI: applyLowPowerModeUI,
    clearInMemoryPersonalState: clearInMemoryPersonalState
  };

  /* 啟動初始化 */
  document.addEventListener('DOMContentLoaded', function () {
    try {
      var savedLowPower = localStorage.getItem('kashin_low_power_mode');
      state.uiPrefs.lowPowerMode = (savedLowPower !== '0');
    } catch (e) {}
    applyLowPowerModeUI();

    getGasUrl();
    window.autoResizeComposerInput();

    /* 停用免驗簽信箱登入輸入欄 */
    var fallbackEmailInput = document.getElementById('fallback-email-input');
    if (fallbackEmailInput) {
      fallbackEmailInput.disabled = true;
      fallbackEmailInput.placeholder = '已停用免驗證登入，請使用 Google 登入';
    }

    /* 綁定連結清單事件委派（零內嵌 onclick） */
    var appsListEl = document.getElementById('bound-apps-list');
    if (appsListEl) {
      appsListEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-app-action]') : null;
        if (!btn) return;
        var action = btn.getAttribute('data-app-action');
        var idx = parseInt(btn.getAttribute('data-app-idx'), 10);
        if (isNaN(idx)) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (action === 'remove') {
          window.removeBoundApp(idx);
        } else if (action === 'spotify') {
          var appItem = state.boundApps[idx];
          var cleanUrl = sanitizeHttpUrl(appItem && appItem.url);
          if (cleanUrl && typeof window.launchSpotifyAppOrPlayStore === 'function') {
            window.launchSpotifyAppOrPlayStore(cleanUrl, '', '');
          }
        }
      });
    }

    /* API 金鑰清單事件委派（零內嵌 onclick） */
    var keysListEl = document.getElementById('admin-keys-list');
    if (keysListEl) {
      keysListEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-key-action]') : null;
        if (!btn) return;
        var action = btn.getAttribute('data-key-action');
        var provider = btn.getAttribute('data-provider') || '';
        var idx = parseInt(btn.getAttribute('data-key-idx'), 10);
        if (!provider || isNaN(idx)) return;
        ev.preventDefault();
        ev.stopPropagation();
        if (action === 'test' && typeof window.testSingleApiKey === 'function') {
          window.testSingleApiKey(provider, idx);
        } else if (action === 'remove') {
          window.removeAdminApiKey(provider, idx);
        }
      });
    }

    /* 使用者管理清單按鈕事件委派 */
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

    /* 跨分頁即時監聽權限變更 */
    window.addEventListener('storage', function (ev) {
      if (ev.key === Auth.REGISTRY_STORAGE_KEY && window.currentUser) {
        enforceCurrentAccessAfterSync();
        renderUserAdminLists();
      }
    });

    /* 切回分頁／App 時檢查權限（節流 15 秒） */
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && window.currentUser) {
        var now = Date.now();
        if (now - lastVisibilityCheckTs > 15000) {
          lastVisibilityCheckTs = now;
          window.pullCloudVaultAndRender(false, { registryOnly: true });
        }
      }
    });

    /* 啟動檢查登入與有效 idToken */
    var saved = getSavedSession();
    if (saved && saved.email) {
      var validToken = getValidIdToken(saved.idToken);
      if (!validToken) {
        showAuthScreen();
        var expiredMsg = document.getElementById('auth-status-msg');
        if (expiredMsg) expiredMsg.textContent = '登入憑證已過期，請重新點擊 Google 登入（本機資料已保留）';
      } else {
        var localAccess = Auth.evaluateUserAccess(saved.email);
        if (localAccess.allowed) {
          window.enterMainWorkspace(Object.assign({}, saved, { idToken: validToken }));
        } else {
          showRegistrationScreen(saved);
          pullRemoteRegistryAndKeys(saved.email, validToken).then(function (res) {
            if (!res.ok) return;
            var remoteAccess = Auth.evaluateUserAccess(saved.email);
            if (remoteAccess.allowed) {
              window.enterMainWorkspace(Object.assign({}, saved, { idToken: validToken }));
            } else {
              showRegistrationScreen(saved);
            }
          });
        }
      }
    } else {
      showAuthScreen();
      if (Auth.getPresetAdminEmails().length === 0) {
        var authMsg = document.getElementById('auth-status-msg');
        if (authMsg) authMsg.textContent = '提醒：請先在 js/config.js 設定 PRESET_ADMIN_EMAILS 核心管理員名單';
      }
    }

    setTimeout(ensureGoogleSignInButtonRendered, 500);
    setTimeout(ensureGoogleSignInButtonRendered, 1500);
  }, { once: true });
})();
