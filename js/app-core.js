/* Kashin Assistant - 核心狀態、雲端全資料同步、多供應商金鑰池 CRUD、認證與彈窗控制（v1262） */
(function () {
  'use strict';

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.getRegistrations().then(function (regs) {
      for (var i = 0; i < regs.length; i++) { regs[i].unregister(); }
    }).catch(function () {});
  }

  var SPOTIFY_PLAY_STORE_URL = 'https://play.google.com/store/apps/details?id=com.spotify.music';
  var LATEST_GAS_ENDPOINT = 'https://script.google.com/macros/s/AKfycbyCQLDBwKijl_E_fvIVwjLZLWcSKQGjxX0NtsyhXgOgOsGwi2wmyBrgeZSxm5suEqmO/exec';
  var RETIRED_GAS_TOKENS = [
    'AKfycbxvcoBGIL4-qsd4VlHWg6ocMCoNH-fcpGCGaS_ChaEO1bn6M2NmpFcIQ8cch3Ynj-r1',
    'AKfycbzNUS4eN_wNzolnBvu8trlbANKxuwdyRfbXS94Rdp1E4FGp4F9yjzupxQ7fepUVCjtT'
  ];

  var MAX_SYNC_MESSAGES = 500;

  var OUTLINE_MIC_SVG = '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="2" width="6" height="11" rx="3"></rect><path d="M5 10a7 7 0 0 0 14 0"></path><path d="M12 17v4M8 21h8"></path></svg>';
  var OUTLINE_STOP_SVG = '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg>';

  /* 多供應商統一註冊表（決定列表順序與自動備援優先權） */
  var PROVIDERS = [
    { type: 'Gemini', label: 'Gemini', stateKey: 'geminiKeys', windowKey: 'geminiKeys' },
    { type: 'Groq', label: 'Groq', stateKey: 'groqKeys', windowKey: 'groqKeys' },
    { type: 'OpenRouter', label: 'OpenRouter', stateKey: 'openrouterKeys', windowKey: 'openrouterKeys' },
    { type: 'HuggingFace', label: 'Hugging Face', stateKey: 'hfKeys', windowKey: 'hfKeys' },
    { type: 'Mistral', label: 'Mistral AI', stateKey: 'mistralKeys', windowKey: 'mistralKeys' }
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

  function getTotalKeyCount() {
    var total = 0;
    for (var i = 0; i < PROVIDERS.length; i++) {
      total += (state[PROVIDERS[i].stateKey] || []).length;
    }
    return total;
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

  function pruneRemovedKeysFromState() {
    if (!Array.isArray(state.removedKeys) || state.removedKeys.length === 0) return;
    PROVIDERS.forEach(function (p) {
      state[p.stateKey] = (state[p.stateKey] || []).filter(function (k) {
        return state.removedKeys.indexOf(k) === -1;
      });
    });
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
    var fromStorage = normalizeUrl(localStorage.getItem('kashin_cloud_sync_url') || '');
    if (fromStorage && isRetiredGasUrl(fromStorage)) {
      try { localStorage.setItem('kashin_cloud_sync_url', LATEST_GAS_ENDPOINT); } catch (e) {}
      return LATEST_GAS_ENDPOINT;
    }
    var fromCfg = (typeof DEFAULT_GAS_CLOUD_URL !== 'undefined' && DEFAULT_GAS_CLOUD_URL)
      ? normalizeUrl(DEFAULT_GAS_CLOUD_URL)
      : '';
    if (fromCfg && isRetiredGasUrl(fromCfg)) {
      fromCfg = LATEST_GAS_ENDPOINT;
    }
    var resolved = fromStorage || fromCfg || LATEST_GAS_ENDPOINT;
    if (!fromStorage) {
      try { localStorage.setItem('kashin_cloud_sync_url', resolved); } catch (e) {}
    }
    return resolved;
  }

  function resolveActiveEmail() {
    if (window.currentUser && window.currentUser.email) {
      return String(window.currentUser.email).trim().toLowerCase();
    }
    try {
      var saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
      if (saved && saved.email) return String(saved.email).trim().toLowerCase();
    } catch (e) {}
    return '';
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
    if (!clean || clean.length < 16 || clean.indexOf('YOUR_') !== -1) return '';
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

    try {
      for (var idx = 0; idx < localStorage.length; idx++) {
        var storageKey = localStorage.key(idx);
        if (!storageKey || storageKey === 'kashin_removed_keys') continue;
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

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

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

  /* 雲端全資料同步與本機 Vault（第 15 點補強） */
  function mergeVaultIntoState(v, extraUsers) {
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
      if (state.uiPrefs.lowPowerMode !== false) {
        try { localStorage.setItem('kashin_low_power_mode', '1'); } catch (e) {}
        if (document.body) document.body.classList.add('low-power-static');
      }
    }

    var incomingMsgs = v.messages || v.chatHistory || v.chats || v.history;
    if (Array.isArray(incomingMsgs) && incomingMsgs.length > 0) {
      state.messages = mergeUniqueItems(state.messages, incomingMsgs, function (m) {
        return String(m.role || '') + '|' + String(m.timestamp || '') + '|' + String(m.content || '').slice(0, 80);
      });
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

    registerKeyPool(v.keys, '');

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

    var usersPool = Array.isArray(extraUsers) ? extraUsers : (Array.isArray(v.approvedUsers) ? v.approvedUsers : []);
    if (usersPool.length > 0) {
      state.approvedUsers = mergeUniqueItems(state.approvedUsers, usersPool, function (u) {
        return String(u.email || '').trim().toLowerCase();
      });
    }

    var reserved = {
      messages: 1, chatHistory: 1, chats: 1, history: 1,
      geminiKeys: 1, gemini_keys: 1, geminiApiKeys: 1, geminiKey: 1,
      groqKeys: 1, groq_keys: 1, groqApiKeys: 1, groqKey: 1,
      openrouterKeys: 1, openrouter_keys: 1, openRouterKeys: 1, openrouterApiKeys: 1, openrouterKey: 1, openRouterKey: 1,
      hfKeys: 1, hf_keys: 1, huggingfaceKeys: 1, huggingface_keys: 1, hfApiKeys: 1, huggingfaceApiKeys: 1, hfKey: 1, huggingfaceKey: 1,
      mistralKeys: 1, mistral_keys: 1, mistralApiKeys: 1, mistralKey: 1,
      keys: 1, removedKeys: 1, cloudSyncUrl: 1, uiPrefs: 1,
      boundApps: 1, apps: 1, links: 1, bound_apps: 1,
      savedPlaces: 1, places: 1, locations: 1, favorites: 1,
      alarms: 1, weatherSchedule: 1, mailAccounts: 1, localCalendarEvents: 1,
      approvedUsers: 1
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
        mergeVaultIntoState(JSON.parse(raw), null);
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

    var payload = Object.assign({}, state.extraVaultFields, {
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
      approvedUsers: state.approvedUsers,
      updatedAt: new Date().toISOString()
    });
    try {
      localStorage.setItem('kashin_vault_' + email, JSON.stringify(payload));
      localStorage.setItem('kashin_saved_places', JSON.stringify(state.savedPlaces));
    } catch (e) {}
  }

  window.pullCloudVaultAndRender = async function (notifyUser) {
    var email = resolveActiveEmail();
    var gasUrl = getGasUrl();
    var badge = document.getElementById('sync-status-badge');
    if (!email || !gasUrl) return;
    if (badge) badge.textContent = '狀態：正在從最新雲端網址拉取資料...';

    try {
      var res = await fetchWithTimeout(gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ action: 'pull', email: email })
      }, 12000);
      var data = await res.json();
      if (data && data.ok) {
        var v = data.vault || data.data || {};
        mergeVaultIntoState(v, data.approvedUsers);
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
          window.pushCloudVault(false);
        }

        var totalKeys = getTotalKeyCount();
        var summary = '對話 ' + state.messages.length + ' 則・金鑰 ' + totalKeys + ' 組・已刪黑名單 ' + state.removedKeys.length + ' 筆・連結 ' + state.boundApps.length + ' 筆・地點 ' + state.savedPlaces.length + ' 筆';
        if (badge) badge.textContent = '狀態：已完整同步（' + summary + '）';
        if (notifyUser) window.showToast('拉取完成：' + summary);
      } else {
        if (badge) badge.textContent = '狀態：雲端已連線（' + (data && data.error ? data.error : '尚無資料') + '）';
        if (notifyUser) window.showToast('雲端連線正常，目前尚無舊備份紀錄');
      }
    } catch (err) {
      if (badge) badge.textContent = '狀態：雲端連線逾時或異常';
      if (notifyUser) window.showToast('雲端拉取逾時，請稍後再試');
    }
  };

  window.pushCloudVault = async function (notifyUser, extraFlags) {
    var email = resolveActiveEmail();
    var gasUrl = getGasUrl();
    persistStateToLocalVault();
    if (!email || !gasUrl) return;

    var cloudSafeMessages = state.messages.slice(-MAX_SYNC_MESSAGES).map(function (m) {
      var cleanMsg = Object.assign({}, m);
      if (Array.isArray(cleanMsg.images) && cleanMsg.images.length > 0) {
        cleanMsg.imageCount = cleanMsg.images.length;
        delete cleanMsg.images;
      }
      return cleanMsg;
    });

    var vaultToUpload = Object.assign({}, state.extraVaultFields, {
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
      var bodyObj = Object.assign({
        action: 'push',
        email: email,
        vault: vaultToUpload,
        approvedUsers: state.approvedUsers
      }, extraFlags || {});

      var res = await fetchWithTimeout(gasUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(bodyObj)
      }, 12000);
      var data = await res.json();
      if (data && data.ok) {
        if (badge) badge.textContent = '狀態：已完整上傳備份（' + new Date().toLocaleTimeString('zh-TW', { hour12: false }) + '）';
        if (notifyUser) window.showToast('所有資料已完整備份至最新雲端');
      }
    } catch (err) {
      if (badge) badge.textContent = '狀態：上傳失敗';
    }
  };
  window.syncAccountWithCloud = window.pullCloudVaultAndRender;
  window.saveAccountVault = function () { return window.pushCloudVault(false); };

  /* 清單渲染與連結／多供應商金鑰 CRUD */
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
        appsListEl.innerHTML = state.boundApps.map(function (app, idx) {
          var safeName = escapeHtml(app.name || '未命名連結');
          var safeLabel = escapeHtml(app.label || '');
          var safeUrl = escapeHtml(app.url || '');
          var isSpotifyApp = /spotify/i.test((app.name || '') + ' ' + (app.url || ''));
          var openBtnHtml = isSpotifyApp
            ? '<button type="button" class="pill-btn compact-pill primary-btn" onclick="launchSpotifyAppOrPlayStore(\'' + safeUrl.replace(/'/g, '') + '\',\'\',\'\')">直接播放</button>'
            : '<a href="' + safeUrl + '" target="_blank" rel="noopener noreferrer" class="pill-btn compact-pill primary-btn" style="text-decoration:none;">開啟</a>';
          return '<div class="list-item-row">'
            + '<div class="list-item-info"><div class="list-item-title">' + safeName + (safeLabel ? '（' + safeLabel + '）' : '') + '</div>'
            + '<div class="list-item-sub">' + safeUrl + '</div></div>'
            + '<div class="inline-btn-group">'
            + openBtnHtml
            + '<button type="button" class="pill-btn compact-pill danger-btn" onclick="removeBoundApp(' + idx + ')">刪除</button>'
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
            + '<button type="button" class="pill-btn compact-pill" onclick="testSingleApiKey(\'' + item.type + '\',' + item.idx + ')">測試</button>'
            + '<button type="button" class="pill-btn compact-pill danger-btn" onclick="removeAdminApiKey(\'' + item.type + '\',' + item.idx + ')">移除</button>'
            + '</div></div>';
        }).join('');
      }
    }

    var usersListEl = document.getElementById('admin-users-list');
    if (usersListEl) {
      if (state.approvedUsers.length === 0) {
        usersListEl.innerHTML = '<div class="section-desc">目前顯示預設管理員權限（可透過雲端同步管理多名成員）。</div>';
      } else {
        usersListEl.innerHTML = state.approvedUsers.map(function (u) {
          return '<div class="list-item-row">'
            + '<div class="list-item-info"><div class="list-item-title">' + escapeHtml(u.name || u.email) + '</div>'
            + '<div class="list-item-sub">' + escapeHtml(u.email) + '（' + escapeHtml(u.role || 'user') + '）</div></div>'
            + '</div>';
        }).join('');
      }
    }
  }

  window.saveCloudSyncUrl = function () {
    var input = document.getElementById('cloud-sync-url-input');
    var val = input ? normalizeUrl(input.value) : '';
    if (!val) {
      window.showToast('請輸入有效的 /exec 網址');
      return;
    }
    input.value = val;
    localStorage.setItem('kashin_cloud_sync_url', val);
    persistStateToLocalVault();
    window.showToast('已儲存最新雲端同步網址');
    window.pullCloudVaultAndRender(true);
  };

  window.addCustomBoundApp = function () {
    var name = (document.getElementById('custom-app-name') || {}).value || '';
    var url = (document.getElementById('custom-app-url') || {}).value || '';
    var label = (document.getElementById('custom-app-label') || {}).value || '';
    if (!name.trim() || !url.trim()) {
      window.showToast('請輸入應用程式名稱與網址');
      return;
    }
    if (!/^https?:\/\//i.test(url.trim())) {
      window.showToast('網址必須以 http:// 或 https:// 開頭');
      return;
    }
    state.boundApps.push({ name: name.trim(), url: url.trim(), label: label.trim() });
    document.getElementById('custom-app-name').value = '';
    document.getElementById('custom-app-url').value = '';
    document.getElementById('custom-app-label').value = '';
    renderAllListsAndChat();
    window.pushCloudVault(false);
    window.showToast('已新增並同步連結');
  };

  window.removeBoundApp = function (idx) {
    state.boundApps.splice(idx, 1);
    renderAllListsAndChat();
    window.pushCloudVault(false);
    window.showToast('已移除該筆連結');
  };

  window.addAdminApiKey = async function () {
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
      }
    });

    if (removedChanged) saveRemovedKeys();

    if (addedList.length === 0) {
      window.showToast('未識別到有效的新金鑰（請確認前綴或於下拉選單指定供應商）');
      return;
    }
    input.value = '';
    renderAllListsAndChat();
    window.pushCloudVault(false);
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
    var meta = getProviderMeta(type);
    if (!meta) return;
    var list = state[meta.stateKey];
    var removedKey = list[idx] || '';
    list.splice(idx, 1);

    if (removedKey && state.removedKeys.indexOf(removedKey) === -1) {
      state.removedKeys.push(removedKey);
      saveRemovedKeys();
    }
    renderAllListsAndChat();
    window.pushCloudVault(false);
    window.showToast('已永久移除該組 ' + meta.label + ' 金鑰（已同步至雲端）');
  };

  /* 話題切換、登入認證與工作區切換 */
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
    if (userObj && userObj.email) {
      window.currentUser = userObj;
      try { localStorage.setItem('kashin_google_session', JSON.stringify(userObj)); } catch (e) {}
    }
    var authEl = document.getElementById('auth-screen');
    var regEl = document.getElementById('register-screen');
    var appEl = document.getElementById('app-screen');
    if (authEl) { authEl.classList.add('hidden'); authEl.style.display = 'none'; }
    if (regEl) { regEl.classList.add('hidden'); regEl.style.display = 'none'; }
    if (appEl) { appEl.classList.remove('hidden'); appEl.style.display = 'flex'; }

    var nameEl = document.getElementById('user-name');
    var picEl = document.getElementById('user-avatar');
    if (nameEl && userObj && userObj.name) nameEl.textContent = userObj.name;
    if (picEl && userObj && userObj.picture) picEl.src = userObj.picture;

    loadLocalVaultIntoState();
    window.pullCloudVaultAndRender(false);
  };

  function decodeJwtPayload(token) {
    try {
      var base64Url = token.split('.')[1];
      var base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
      var jsonPayload = decodeURIComponent(atob(base64).split('').map(function (c) {
        return '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2);
      }).join(''));
      return JSON.parse(jsonPayload);
    } catch (e) { return null; }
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
            var profile = decodeJwtPayload(resp && resp.credential);
            if (profile && profile.email) {
              window.enterMainWorkspace({
                email: String(profile.email).toLowerCase(),
                name: profile.name || profile.email.split('@')[0],
                picture: profile.picture || '4893.png',
                role: 'admin',
                isAdmin: true,
                status: 'approved'
              });
            }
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

  window.handleFallbackEmailLogin = function () {
    var input = document.getElementById('fallback-email-input');
    var email = input ? String(input.value || '').trim().toLowerCase() : '';
    if (!email || email.indexOf('@') === -1) {
      window.showToast('請輸入有效的 Google 信箱');
      return;
    }
    window.enterMainWorkspace({
      email: email,
      name: email.split('@')[0],
      picture: '4893.png',
      role: 'admin',
      isAdmin: true,
      status: 'approved'
    });
    window.showToast('已登入並從最新雲端拉取完整資料：' + email);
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
    window.messagesState = state.messages;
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
    renderAllListsAndChat();
    var modal = document.getElementById('admin-users-modal');
    if (modal) { modal.classList.remove('hidden'); modal.classList.add('open'); modal.style.display = 'flex'; }
  };

  window.closeAdminUsersModal = function (e) {
    if (e && e.target && e.target.id !== 'admin-users-modal') return;
    var modal = document.getElementById('admin-users-modal');
    if (modal) { modal.classList.remove('open'); modal.style.display = 'none'; }
  };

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
    var info = 'Kashin Assistant v1262 | 帳號: ' + (resolveActiveEmail() || 'guest')
      + ' | 對話: ' + state.messages.length
      + ' | 金鑰: ' + totalKeys + ' (' + breakdown + ')'
      + ' | 已刪黑名單: ' + state.removedKeys.length
      + ' | 連結: ' + state.boundApps.length
      + ' | 地點: ' + state.savedPlaces.length;
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(info).catch(function () {});
    window.showToast('已複製完整同步統計與狀態資訊');
    window.closeAvatarMenu();
  };
  window.menuActionLogout = function () {
    window.closeAvatarMenu();
    if (window.KashinApp.stopActivePreview) window.KashinApp.stopActivePreview(false);
    localStorage.removeItem('kashin_google_session');
    location.reload();
  };
  window.logoutUser = window.menuActionLogout;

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
        await fetchWithTimeout(gasUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify({ action: 'delete_account', email: email })
        }, 8000);
      } catch (err) {}
    }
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
    saveRemovedKeys: saveRemovedKeys,
    pruneRemovedKeysFromState: pruneRemovedKeysFromState,
    harvestAllAvailableKeys: harvestAllAvailableKeys,
    escapeHtml: escapeHtml,
    persistStateToLocalVault: persistStateToLocalVault,
    renderAllListsAndChat: renderAllListsAndChat
  };

  /* 啟動初始化 */
  document.addEventListener('DOMContentLoaded', function () {
    document.body.classList.add('low-power-static');
    getGasUrl();
    harvestAllAvailableKeys();
    window.autoResizeComposerInput();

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

    try {
      var saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
      if (saved && saved.email) {
        window.enterMainWorkspace(saved);
      }
    } catch (e) {}

    setTimeout(ensureGoogleSignInButtonRendered, 500);
    setTimeout(ensureGoogleSignInButtonRendered, 1500);
  }, { once: true });
})();
