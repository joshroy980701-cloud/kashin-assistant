/* Kashin Assistant - 免 API Spotify 帳號連結、多郵箱連結發訊、Hello KA 喚醒捷徑、GPS 導航與快捷指令（v1265） */
(function () {
  'use strict';

  var app = window.KashinApp;
  var state = app.state;
  var fetchWithTimeout = app.fetchWithTimeout;
  var normalizeUrl = app.normalizeUrl;
  var resolveActiveEmail = app.resolveActiveEmail;
  var SPOTIFY_PLAY_STORE_URL = app.SPOTIFY_PLAY_STORE_URL || 'https://play.google.com/store/apps/details?id=com.spotify.music';
  var escapeHtml = typeof app.escapeHtml === 'function'
    ? app.escapeHtml
    : function (s) {
        return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
      };

  var HOME_ALIASES = ['住家', '家', '我家', '回家', '家裡', '家里', 'home'];
  var SPOTIFY_LIKED_URL = 'https://open.spotify.com/collection/tracks';
  var WAKE_SESSION_KEY = 'kashin_pending_wake_v1';
  var lastVaultCheckedEmail = '';
  var mailReminderTimer = null;

  function escapeAttr(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isHttpUrl(rawUrl) {
    var clean = String(rawUrl || '').trim();
    return /^https?:\/\//i.test(clean);
  }

  function decodeSafe(str) {
    try { return decodeURIComponent(str); } catch (e) { return str; }
  }

  function makeMsgId() {
    return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function ensureExtraVault() {
    if (!state.extraVaultFields || typeof state.extraVaultFields !== 'object') {
      state.extraVaultFields = {};
    }
    return state.extraVaultFields;
  }

  function ensureMailAccountsArray() {
    if (!Array.isArray(state.mailAccounts)) {
      state.mailAccounts = [];
    }
    return state.mailAccounts;
  }

  function replacePlaceholder(placeholderObj, nextMsgObj) {
    if (!placeholderObj || !Array.isArray(state.messages)) return false;
    var idx = state.messages.indexOf(placeholderObj);
    if (idx === -1) return false;
    var merged = Object.assign({}, nextMsgObj, {
      id: placeholderObj.id || nextMsgObj.id || makeMsgId(),
      timestamp: nextMsgObj.timestamp || Date.now()
    });
    state.messages[idx] = merged;
    return true;
  }

  function safePersistLocal() {
    if (typeof app.persistStateToLocalVault === 'function') {
      try { app.persistStateToLocalVault(); } catch (e) {}
    }
  }

  function safePushCloudVault(showFeedback, opts) {
    safePersistLocal();
    if (typeof window.pushCloudVault === 'function') {
      if (opts) window.pushCloudVault(Boolean(showFeedback), opts);
      else window.pushCloudVault(Boolean(showFeedback));
    }
  }

  function safeCloseOverlays() {
    if (typeof window.closeFeaturesModal === 'function') window.closeFeaturesModal();
    if (typeof window.closeToolsDrawer === 'function') window.closeToolsDrawer();
    if (typeof window.closeMailAccountsModal === 'function') window.closeMailAccountsModal();
    if (typeof window.closeWakeShortcutModal === 'function') window.closeWakeShortcutModal();
  }

  function openModalById(id) {
    var modal = document.getElementById(id);
    if (!modal) return null;
    modal.classList.remove('hidden');
    modal.classList.add('open');
    modal.style.display = 'flex';
    return modal;
  }

  function closeModalById(id, e) {
    if (e && e.target && e.target.id !== id) return;
    var modal = document.getElementById(id);
    if (!modal) return;
    modal.classList.remove('open');
    modal.style.display = 'none';
  }

  function copyTextToClipboard(text, okMsg) {
    var val = String(text || '');
    if (!val) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(function () {
        window.showToast(okMsg || '已複製至剪貼簿');
      }).catch(function () {
        fallbackCopyText(val, okMsg);
      });
    } else {
      fallbackCopyText(val, okMsg);
    }
  }

  function fallbackCopyText(val, okMsg) {
    try {
      var ta = document.createElement('textarea');
      ta.value = val;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      window.showToast(okMsg || '已複製至剪貼簿');
    } catch (e) {
      window.showToast('複製失敗，請手動長按選取網址');
    }
  }

  async function ensureVaultLoadedOnce(isEmpty) {
    if (!isEmpty) return;
    var email = String(resolveActiveEmail() || '').trim().toLowerCase();
    if (!email || lastVaultCheckedEmail === email) return;
    lastVaultCheckedEmail = email;
    if (typeof window.pullCloudVaultAndRender === 'function') {
      try { await window.pullCloudVaultAndRender(false); } catch (e) {}
    }
  }

  /* =====================================================================
     第 4 部分・第 1 點：Spotify 免 API 帳號連結解析與背景 App 跳轉播放
     ===================================================================== */
  function extractSpotifyEntity(rawUrl) {
    var clean = String(rawUrl || '').trim();
    if (/open\.spotify\.com\/(?:intl-[a-z-]+\/)?collection\/tracks(?:[/?#]|$)/i.test(clean) || /^spotify:collection:tracks$/i.test(clean)) {
      return { type: 'collection', id: 'tracks' };
    }
    var webMatch = clean.match(/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist|show|episode|user)\/([a-zA-Z0-9._-]+)/i);
    if (webMatch) {
      return { type: webMatch[1].toLowerCase(), id: webMatch[2] };
    }
    var uriMatch = clean.match(/^spotify:(track|album|playlist|artist|show|episode|user):([a-zA-Z0-9._-]+)(?::play)?$/i);
    if (uriMatch) {
      return { type: uriMatch[1].toLowerCase(), id: uriMatch[2] };
    }
    return null;
  }

  function normalizeSpotifyLink(rawUrl) {
    var s = String(rawUrl || '').trim();
    if (!s) return '';
    if (/^spotify:collection:tracks$/i.test(s)) return SPOTIFY_LIKED_URL;
    var uriSearch = s.match(/^spotify:search:(.+)$/i);
    if (uriSearch && uriSearch[1]) {
      return 'https://open.spotify.com/search/' + encodeURIComponent(decodeSafe(uriSearch[1]));
    }
    var uriEnt = s.match(/^spotify:(track|album|playlist|artist|show|episode|user):([a-zA-Z0-9._-]+)(?::play)?$/i);
    if (uriEnt) {
      return 'https://open.spotify.com/' + uriEnt[1].toLowerCase() + '/' + encodeURIComponent(uriEnt[2]);
    }
    if (isHttpUrl(s) && /^https?:\/\/(?:open\.spotify\.com|spotify\.link)\//i.test(s)) {
      return s;
    }
    return '';
  }

  function buildSpotifyDirectPlayPayloads(rawUrl, fallbackQuery) {
    var cleanRawUrl = String(rawUrl || '').trim();
    var entity = extractSpotifyEntity(cleanRawUrl);

    if (entity && entity.type === 'collection' && entity.id === 'tracks') {
      return {
        isDirectWebLink: false,
        primaryUri: 'spotify:collection:tracks',
        androidIntentUri: 'intent://collection/tracks#Intent;scheme=spotify;package=com.spotify.music;S.browser_fallback_url='
          + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end',
        webFallbackUrl: SPOTIFY_LIKED_URL
      };
    }

    if (entity && (entity.type === 'track' || entity.type === 'playlist' || entity.type === 'album' || entity.type === 'episode')) {
      return {
        isDirectWebLink: false,
        primaryUri: 'spotify:' + entity.type + ':' + entity.id + ':play',
        androidIntentUri: 'intent://' + entity.type + '/' + entity.id
          + '#Intent;scheme=spotify;package=com.spotify.music;S.browser_fallback_url='
          + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end',
        webFallbackUrl: 'https://open.spotify.com/' + entity.type + '/' + entity.id
      };
    }

    if (entity) {
      return {
        isDirectWebLink: false,
        primaryUri: 'spotify:' + entity.type + ':' + entity.id,
        androidIntentUri: 'intent://' + entity.type + '/' + entity.id
          + '#Intent;scheme=spotify;package=com.spotify.music;S.browser_fallback_url='
          + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end',
        webFallbackUrl: 'https://open.spotify.com/' + entity.type + '/' + entity.id
      };
    }

    var searchMatch = cleanRawUrl.match(/^https?:\/\/open\.spotify\.com\/(?:intl-[a-z-]+\/)?search\/([^?#]+)/i);
    var qText = String(fallbackQuery || '').trim() || (searchMatch ? decodeSafe(searchMatch[1]) : '');
    if (qText) {
      var encodedQ = encodeURIComponent(qText);
      return {
        isDirectWebLink: false,
        primaryUri: 'spotify:search:' + encodedQ,
        androidIntentUri: 'intent://search/' + encodedQ
          + '#Intent;scheme=spotify;package=com.spotify.music;S.browser_fallback_url='
          + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end',
        webFallbackUrl: 'https://open.spotify.com/search/' + encodedQ
      };
    }

    if (isHttpUrl(cleanRawUrl) && /^https?:\/\/(?:open\.spotify\.com|spotify\.link)\//i.test(cleanRawUrl)) {
      return {
        isDirectWebLink: true,
        primaryUri: cleanRawUrl,
        androidIntentUri: '',
        webFallbackUrl: cleanRawUrl
      };
    }

    return {
      isDirectWebLink: true,
      primaryUri: SPOTIFY_PLAY_STORE_URL,
      androidIntentUri: '',
      webFallbackUrl: SPOTIFY_PLAY_STORE_URL
    };
  }

  /* 保持同步函式，確保不中斷瀏覽器使用者手勢（User Activation） */
  window.launchSpotifyAppOrPlayStore = function (rawUrl, fallbackQuery) {
    var payloads = buildSpotifyDirectPlayPayloads(rawUrl, fallbackQuery);
    var ua = navigator.userAgent || '';
    var isAndroid = /Android/i.test(ua);

    if (payloads.isDirectWebLink) {
      if (isAndroid) window.location.href = payloads.webFallbackUrl;
      else window.open(payloads.webFallbackUrl, '_blank', 'noopener,noreferrer');
      return;
    }

    var appOpened = false;
    var backupTimer = null;
    var storeTimer = null;

    function cleanupListeners() {
      if (backupTimer) { clearTimeout(backupTimer); backupTimer = null; }
      if (storeTimer) { clearTimeout(storeTimer); storeTimer = null; }
      document.removeEventListener('visibilitychange', onAppSwitched);
      window.removeEventListener('pagehide', onAppSwitched);
      window.removeEventListener('blur', onAppSwitched);
    }

    function onAppSwitched() {
      if (document.hidden || document.webkitHidden) {
        appOpened = true;
        cleanupListeners();
      }
    }

    document.addEventListener('visibilitychange', onAppSwitched);
    window.addEventListener('pagehide', onAppSwitched);
    window.addEventListener('blur', onAppSwitched);

    if (isAndroid) {
      window.location.href = payloads.primaryUri;
      backupTimer = setTimeout(function () {
        if (!appOpened && !document.hidden && payloads.androidIntentUri) {
          window.location.href = payloads.androidIntentUri;
        }
      }, 650);
      storeTimer = setTimeout(function () {
        cleanupListeners();
        if (!appOpened && !document.hidden) {
          window.showToast('未偵測到 Spotify App，已前往 Google Play 下載頁面...');
          window.location.href = SPOTIFY_PLAY_STORE_URL;
        }
      }, 2400);
    } else {
      window.location.href = payloads.primaryUri;
      storeTimer = setTimeout(function () {
        cleanupListeners();
        if (!appOpened && !document.hidden && payloads.webFallbackUrl) {
          window.showToast('未偵測到 Spotify App，已改開網頁版...');
          window.open(payloads.webFallbackUrl, '_blank', 'noopener,noreferrer');
        }
      }, 1500);
    }
  };

  /* 保留輕量音訊試聽播放相容舊紀錄（不呼叫任何外部 API） */
  var previewAudio = null;
  var activePreviewKey = '';

  function stopActivePreview(shouldRender) {
    if (previewAudio) {
      try {
        previewAudio.onended = null;
        previewAudio.onerror = null;
        previewAudio.pause();
        previewAudio.src = '';
      } catch (e) {}
      previewAudio = null;
    }
    if (activePreviewKey) {
      activePreviewKey = '';
      if (shouldRender && typeof window.renderChatMessages === 'function') {
        window.renderChatMessages();
      }
    }
  }

  window.toggleTrackPreview = function (msgIdx, trackIdx, e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    var msg = state.messages[msgIdx];
    var track = msg && Array.isArray(msg.tracks) ? msg.tracks[trackIdx] : null;
    if (!track || !isHttpUrl(track.previewUrl)) {
      window.showToast('免 API 模式不抓外部試聽檔，請直接點擊「開啟／播放」跳轉 Spotify App');
      return;
    }
    var key = msgIdx + ':' + trackIdx;
    if (activePreviewKey === key && previewAudio) {
      stopActivePreview(true);
      window.showToast('已停止試聽');
      return;
    }
    stopActivePreview(false);
    try {
      previewAudio = new Audio(track.previewUrl);
      activePreviewKey = key;
      window.renderChatMessages();
      previewAudio.onended = function () { activePreviewKey = ''; previewAudio = null; window.renderChatMessages(); };
      previewAudio.onerror = function () { activePreviewKey = ''; previewAudio = null; window.renderChatMessages(); window.showToast('試聽音檔載入失敗'); };
      var p = previewAudio.play();
      if (p && typeof p.then === 'function') {
        p.catch(function () { activePreviewKey = ''; previewAudio = null; window.renderChatMessages(); });
      }
    } catch (err) {
      activePreviewKey = '';
    }
  };

  window.playSpotifyTrackDirect = function (msgIdx, trackIdx, e) {
    if (e) { e.preventDefault(); e.stopPropagation(); }
    stopActivePreview(true);
    var msg = state.messages[msgIdx];
    var track = msg && Array.isArray(msg.tracks) ? msg.tracks[trackIdx] : null;
    if (!track) return;
    if (track.isSearchLink) {
      window.showToast('正在跳轉 Spotify App 搜尋：' + (track.searchQuery || track.trackName) + '（請於 App 內按播放即可背景續播）');
      window.launchSpotifyAppOrPlayStore(track.spotifyUrl, track.searchQuery || '');
      return;
    }
    window.showToast('正在啟動 Spotify App：' + track.trackName + '（若未自動播，請於 App 內按一次播放）');
    window.launchSpotifyAppOrPlayStore(track.spotifyUrl, track.isPlaylist ? '' : (track.trackName + ' ' + track.artistName));
  };

  /* =====================================================================
     真實 GPS 定位、收藏地點精準解析與真實路網演算引擎（保留原版）
     ===================================================================== */
  function haversineDistanceKm(lat1, lon1, lat2, lon2) {
    var toRad = function (d) { return (d * Math.PI) / 180; };
    var R = 6371;
    var dLat = toRad(lat2 - lat1);
    var dLon = toRad(lon2 - lon1);
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2)
      + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function stripLeadingNavPrefix(text) {
    return String(text || '').trim().toLowerCase().replace(/^(?:我的|回|去|到)/, '').trim();
  }

  function findSavedPlaceByName(queryName) {
    var clean = String(queryName || '').trim().toLowerCase();
    if (!clean || !Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0) return null;
    var strippedQuery = stripLeadingNavPrefix(clean);
    for (var i = 0; i < state.savedPlaces.length; i++) {
      var p = state.savedPlaces[i];
      if (!p) continue;
      var pName = String(p.name || '').trim().toLowerCase();
      if (!pName) continue;
      if (pName === clean || (strippedQuery && pName === strippedQuery)) return p;
      if (Array.isArray(p.aliases)) {
        for (var a = 0; a < p.aliases.length; a++) {
          var al = String(p.aliases[a] || '').trim().toLowerCase();
          if (al && (al === clean || (strippedQuery && al === strippedQuery))) return p;
        }
      }
    }
    if (HOME_ALIASES.indexOf(clean) !== -1 || (strippedQuery && HOME_ALIASES.indexOf(strippedQuery) !== -1)) {
      for (var h = 0; h < state.savedPlaces.length; h++) {
        var hp = state.savedPlaces[h];
        if (!hp) continue;
        var hName = String(hp.name || '').trim().toLowerCase();
        if (HOME_ALIASES.indexOf(hName) !== -1) return hp;
      }
    }
    var qForSub = strippedQuery || clean;
    for (var j = 0; j < state.savedPlaces.length; j++) {
      var sp = state.savedPlaces[j];
      if (!sp) continue;
      var sName = String(sp.name || '').trim().toLowerCase();
      if (!sName) continue;
      if (sName.length >= 3 && qForSub.indexOf(sName) !== -1) return sp;
      if (qForSub.length >= 3 && sName.indexOf(qForSub) !== -1) return sp;
    }
    return null;
  }

  function getAccurateCurrentCoords() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          resolve({
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            accuracy: Math.round(pos.coords.accuracy || 0),
            label: '目前 GPS 定位（' + pos.coords.latitude.toFixed(5) + ', ' + pos.coords.longitude.toFixed(5) + '）',
            query: pos.coords.latitude.toFixed(6) + ',' + pos.coords.longitude.toFixed(6)
          });
        },
        function () { resolve(null); },
        { enableHighAccuracy: true, timeout: 6500, maximumAge: 60000 }
      );
    });
  }

  function parseNumericCoord(val) {
    if (val === null || val === undefined || val === '') return null;
    var n = parseFloat(val);
    return isFinite(n) ? n : null;
  }

  async function geocodePlaceSmart(placeInput) {
    var raw = String(placeInput || '').trim();
    if (!raw) return null;
    var savedMatch = findSavedPlaceByName(raw);
    var displayName = savedMatch ? (savedMatch.name + (savedMatch.address ? '（' + savedMatch.address + '）' : '')) : raw;
    var searchQuery = savedMatch && savedMatch.address ? savedMatch.address : raw;
    if (savedMatch) {
      var sLat = parseNumericCoord(savedMatch.lat);
      var sLon = parseNumericCoord(savedMatch.lng !== undefined ? savedMatch.lng : savedMatch.lon);
      if (sLat !== null && sLon !== null) {
        return { lat: sLat, lon: sLon, displayName: displayName, query: savedMatch.address || (sLat + ',' + sLon) };
      }
    }
    var simplifiedQuery = searchQuery.replace(/\d+巷.*$/, '').trim() || searchQuery;
    var candidates = [searchQuery];
    if (simplifiedQuery !== searchQuery) candidates.push(simplifiedQuery);
    var isLikelyForeign = /日本|東京|大阪|京都|福岡|沖繩|韓國|首爾|釜山|泰國|曼谷|新加坡|香港|澳門|美國|紐約|洛杉磯|舊金山|英國|倫敦|法國|巴黎|德國|澳洲|雪梨|Tokyo|Osaka|Kyoto|Seoul|London|Paris|New York/i.test(searchQuery);
    for (var i = 0; i < candidates.length; i++) {
      var scopes = isLikelyForeign ? [''] : ['tw', ''];
      for (var s = 0; s < scopes.length; s++) {
        try {
          var cc = scopes[s] ? ('&countrycodes=' + scopes[s]) : '';
          var url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1' + cc + '&q=' + encodeURIComponent(candidates[i]);
          var resp = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' } }, 6000);
          if (resp && resp.ok) {
            var arr = await resp.json();
            if (Array.isArray(arr) && arr.length > 0) {
              return { lat: parseFloat(arr[0].lat), lon: parseFloat(arr[0].lon), displayName: displayName, query: searchQuery };
            }
          }
        } catch (e) {}
      }
    }
    return { lat: null, lon: null, displayName: displayName, query: searchQuery };
  }

  function formatManeuverTurn(maneuver) {
    if (!maneuver) return '直行';
    var mod = String(maneuver.modifier || '').toLowerCase();
    var type = String(maneuver.type || '').toLowerCase();
    if (type === 'arrive') return '抵達目的地';
    if (type === 'depart') return '出發';
    if (mod.indexOf('sharp left') !== -1) return '急左轉';
    if (mod.indexOf('slight left') !== -1) return '靠左微轉';
    if (mod.indexOf('left') !== -1) return '左轉';
    if (mod.indexOf('sharp right') !== -1) return '急右轉';
    if (mod.indexOf('slight right') !== -1) return '靠右微轉';
    if (mod.indexOf('right') !== -1) return '右轉';
    if (mod.indexOf('uturn') !== -1) return '迴轉';
    return '直行';
  }

  function buildGoogleMapsDirectionUrl(originQuery, destQuery, travelMode, waypointsParam) {
    var url = 'https://www.google.com/maps/dir/?api=1';
    if (originQuery) url += '&origin=' + encodeURIComponent(originQuery);
    url += '&destination=' + encodeURIComponent(destQuery);
    url += '&travelmode=' + encodeURIComponent(travelMode || 'driving');
    if (waypointsParam && travelMode !== 'transit') url += '&waypoints=' + encodeURIComponent(waypointsParam);
    return url;
  }

  function extractWaypointsFromRoute(route) {
    var legs = route && Array.isArray(route.legs) ? route.legs : [];
    var coords = [];
    for (var l = 0; l < legs.length; l++) {
      var steps = Array.isArray(legs[l].steps) ? legs[l].steps : [];
      for (var s = 1; s < steps.length - 1; s++) {
        var loc = steps[s] && steps[s].maneuver && steps[s].maneuver.location;
        if (Array.isArray(loc) && loc.length === 2) coords.push(loc[1].toFixed(5) + ',' + loc[0].toFixed(5));
      }
    }
    if (!coords.length) return '';
    var picks = [Math.floor(coords.length * 0.25), Math.floor(coords.length * 0.5), Math.floor(coords.length * 0.75)];
    var seen = {};
    var out = [];
    for (var i = 0; i < picks.length; i++) {
      var c = coords[picks[i]];
      if (c && !seen[c]) { seen[c] = true; out.push(c); }
    }
    return out.join('|');
  }

  window.executeRealRouteFlow = async function (rawOrigin, rawDest, mode, userPromptLabel) {
    var cleanDest = String(rawDest || '').trim();
    var cleanOrigin = String(rawOrigin || '').trim();
    var travelMode = mode || 'driving';
    if (!cleanDest) { window.showToast('請指定要前往的目的地'); return; }
    state.lastRouteContext = { originText: cleanOrigin, destText: cleanDest, mode: travelMode };
    state.messages.push({ id: makeMsgId(), role: 'user', content: userPromptLabel || ('我要去「' + cleanDest + '」'), timestamp: Date.now() });
    var placeholderMsg = { id: makeMsgId(), role: 'assistant', content: '正在取得 GPS 定位與真實路網資料（目的地：' + cleanDest + '）...', timestamp: Date.now() };
    state.messages.push(placeholderMsg);
    window.renderChatMessages();

    try {
      var originPoint = null;
      var originSourceType = '';
      var originSourceNote = '';
      if (!cleanOrigin || /^(?:目前位置|現在位置|gps|定位)$/i.test(cleanOrigin)) {
        var gps = await getAccurateCurrentCoords();
        if (gps) {
          originPoint = { lat: gps.lat, lon: gps.lon, displayName: gps.label, query: gps.query };
          originSourceType = 'gps';
          originSourceNote = '（已即時取得手機 GPS 座標）';
        } else {
          var homePlace = findSavedPlaceByName('住家');
          if (homePlace) {
            originPoint = await geocodePlaceSmart(homePlace.name);
            originSourceType = 'saved_home_fallback';
            originSourceNote = '（尚未取得即時 GPS 定位，暫以已儲存「' + homePlace.name + '」估算）';
          } else {
            originSourceType = 'missing';
            originSourceNote = '（尚未取得即時 GPS 定位，且未設定「住家」地點）';
          }
        }
      } else {
        originPoint = await geocodePlaceSmart(cleanOrigin);
        originSourceType = 'explicit';
      }

      var destPoint = await geocodePlaceSmart(cleanDest);
      var gmapsMode = travelMode === 'walking' ? 'walking' : (travelMode === 'transit' ? 'transit' : 'driving');
      if (!originPoint) {
        var noOriginUrl = buildGoogleMapsDirectionUrl('', destPoint.query, gmapsMode, '');
        if (replacePlaceholder(placeholderMsg, {
          role: 'assistant',
          content: '【尚未取得出發地定位】\n• 目的地：' + destPoint.displayName + '\n• 狀態：' + originSourceNote + '\n• 建議：請開啟定位權限、說出「從 ○○ 出發去 ' + cleanDest + '」，或輸入「把 住家 設為 ○○」。',
          routeActions: [
            { label: '🧭 開啟 Google Maps（手機 GPS 導航）', url: noOriginUrl, isPrimary: true },
            { label: '🚆 大眾運輸／火車路線', url: buildGoogleMapsDirectionUrl('', destPoint.query, 'transit', ''), isPrimary: false }
          ]
        })) { window.renderChatMessages(); safePushCloudVault(false); }
        return;
      }

      var useOriginInPrimaryUrl = (originSourceType === 'explicit' || originSourceType === 'gps');
      var straightKm = (originPoint.lat !== null && originPoint.lon !== null && destPoint && destPoint.lat !== null && destPoint.lon !== null)
        ? Number(haversineDistanceKm(originPoint.lat, originPoint.lon, destPoint.lat, destPoint.lon).toFixed(2))
        : null;
      var isSamePlace = (straightKm !== null && straightKm < 0.05) || Boolean(destPoint && originPoint.query && originPoint.query === destPoint.query);
      if (isSamePlace) {
        if (replacePlaceholder(placeholderMsg, {
          role: 'assistant',
          content: '【尚未取得目前 GPS 定位（出發地與目的地相同）】\n• 出發地「' + originPoint.displayName + '」與目的地「' + destPoint.displayName + '」距離小於 50 公尺。\n• 請開啟定位權限，或說出「從 ○○ 出發去 ' + cleanDest + '」。',
          routeActions: [
            { label: '🧭 開啟 Google Maps（手機 GPS 導航）', url: buildGoogleMapsDirectionUrl('', destPoint.query, gmapsMode, ''), isPrimary: true },
            { label: '🚆 大眾運輸／火車路線', url: buildGoogleMapsDirectionUrl('', destPoint.query, 'transit', ''), isPrimary: false }
          ]
        })) { window.renderChatMessages(); safePushCloudVault(false); }
        return;
      }

      var baseDirUrl = buildGoogleMapsDirectionUrl(useOriginInPrimaryUrl ? originPoint.query : '', destPoint.query, gmapsMode, '');
      var navButtonLabel = useOriginInPrimaryUrl ? '🧭 開啟 Google Maps 導航' : '🧭 開啟 Google Maps（手機 GPS 導航）';
      if (travelMode === 'transit') {
        if (replacePlaceholder(placeholderMsg, {
          role: 'assistant',
          content: '【大眾運輸／台鐵轉乘路線資訊】\n• 出發位置：' + originPoint.displayName + originSourceNote + '\n• 目的地：' + destPoint.displayName + '\n• 請點擊下方按鈕開啟 Google Maps 即時時刻表與轉乘月台資訊。',
          routeActions: [
            { label: '🚆 開啟 Google Maps 查火車/大眾運輸', url: baseDirUrl, isPrimary: true },
            { label: '🚗 改看開車最短路線', url: buildGoogleMapsDirectionUrl(useOriginInPrimaryUrl ? originPoint.query : '', destPoint.query, 'driving', ''), isPrimary: false }
          ]
        })) { window.renderChatMessages(); safePushCloudVault(false); }
        return;
      }

      var routeLines = [];
      var primaryNavUrl = baseDirUrl;
      if (originPoint.lat !== null && originPoint.lon !== null && destPoint.lat !== null && destPoint.lon !== null) {
        var osrmUrl = travelMode === 'walking'
          ? ('https://routing.openstreetmap.de/routed-foot/route/v1/driving/' + originPoint.lon + ',' + originPoint.lat + ';' + destPoint.lon + ',' + destPoint.lat + '?overview=false&steps=true&alternatives=true')
          : ('https://router.project-osrm.org/route/v1/driving/' + originPoint.lon + ',' + originPoint.lat + ';' + destPoint.lon + ',' + destPoint.lat + '?overview=false&steps=true&alternatives=true');
        var rResp = await fetchWithTimeout(osrmUrl, {}, 7500).catch(function () { return null; });
        if (rResp && rResp.ok) {
          var rData = await rResp.json();
          if (rData && Array.isArray(rData.routes) && rData.routes.length > 0) {
            var routesByDist = rData.routes.slice().sort(function (a, b) { return a.distance - b.distance; });
            var routesByTime = rData.routes.slice().sort(function (a, b) { return a.duration - b.duration; });
            var shortest = routesByDist[0];
            var fastest = routesByTime[0];
            var shortestKm = Number((shortest.distance / 1000).toFixed(1));
            var shortestMin = Math.max(1, Math.round(shortest.duration / 60));
            var fastestKm = Number((fastest.distance / 1000).toFixed(1));
            var fastestMin = Math.max(1, Math.round(fastest.duration / 60));
            var extraKm = Number((fastestKm - shortestKm).toFixed(1));
            var savedMin = shortestMin - fastestMin;
            routeLines.push('• 總距離（最短路線）：約 ' + shortestKm.toFixed(1) + ' 公里（預估時間約 ' + shortestMin + ' 分鐘）');
            if (extraKm >= 0.4) {
              var detourNote = savedMin > 0 ? ('比最短路線多繞 ' + extraKm.toFixed(1) + ' 公里，約省 ' + savedMin + ' 分鐘') : ('比最短路線多繞 ' + extraKm.toFixed(1) + ' 公里且並未更快，建議走最短路線');
              routeLines.push('• 最快時間備選：約 ' + fastestKm.toFixed(1) + ' 公里（預估約 ' + fastestMin + ' 分鐘，' + detourNote + '）');
              if (useOriginInPrimaryUrl && travelMode !== 'fastest' && shortestKm <= 10) {
                var shortestWaypoints = extractWaypointsFromRoute(shortest);
                if (shortestWaypoints) primaryNavUrl = buildGoogleMapsDirectionUrl(originPoint.query, destPoint.query, gmapsMode, shortestWaypoints);
              }
            }
            var selectedRoute = (travelMode === 'fastest') ? fastest : shortest;
            var steps = (selectedRoute.legs && selectedRoute.legs[0] && Array.isArray(selectedRoute.legs[0].steps)) ? selectedRoute.legs[0].steps : [];
            var namedSteps = [];
            var lastRoad = '';
            for (var s = 0; s < steps.length; s++) {
              var st = steps[s];
              var roadName = String(st.name || '').trim();
              if (!roadName || roadName === lastRoad) continue;
              lastRoad = roadName;
              var stepKm = st.distance >= 1000 ? ((st.distance / 1000).toFixed(1) + ' 公里') : (Math.round(st.distance) + ' 公尺');
              namedSteps.push((namedSteps.length + 1) + '. ' + formatManeuverTurn(st.maneuver) + '進入「' + roadName + '」（約 ' + stepKm + '）');
              if (namedSteps.length >= 6) break;
            }
            if (namedSteps.length > 0) routeLines.push('\n主要實際轉彎路名步驟：\n' + namedSteps.join('\n'));
          }
        }
      }
      if (routeLines.length === 0) {
        routeLines.push('• 尚未取得即時路網距離與具體轉彎步驟，請點擊下方按鈕由 Google Maps 即時規劃。');
      }
      var modeTitle = travelMode === 'walking' ? '步行最短距離路線' : (travelMode === 'fastest' ? '開車最快抵達路線' : '開車最短距離路線');
      if (replacePlaceholder(placeholderMsg, {
        role: 'assistant',
        content: '【' + modeTitle + '規劃結果】\n• 出發位置：' + originPoint.displayName + originSourceNote + '\n• 目的地：' + destPoint.displayName + '\n' + routeLines.join('\n'),
        routeActions: [
          { label: navButtonLabel, url: primaryNavUrl, isPrimary: true },
          { label: '🚆 改看搭火車/大眾運輸', url: buildGoogleMapsDirectionUrl(useOriginInPrimaryUrl ? originPoint.query : '', destPoint.query, 'transit', ''), isPrimary: false }
        ]
      })) { window.renderChatMessages(); safePushCloudVault(false); }
    } catch (err) {
      if (replacePlaceholder(placeholderMsg, { role: 'assistant', content: '路線演算發生連線異常：' + String(err && err.message ? err.message : err) })) {
        window.renderChatMessages();
        safePushCloudVault(false);
      }
    }
  };

  /* =====================================================================
     Spotify 免 API 帳號連結管理與檢索（無 Odesli / 無 iTunes API）
     ===================================================================== */
  function isGenericPlaylistListQuery(kw) {
    var clean = String(kw || '').trim().toLowerCase();
    return !clean || /^(?:spotify\s*)?(?:我的)?(?:全部|所有)?(?:歌單|播放清單|帳號連結|連結|playlists?)$/i.test(clean);
  }

  function getSavedSpotifyEntries(keyword) {
    var allBound = Array.isArray(state.boundApps) ? state.boundApps : [];
    var rawSpotify = [];
    for (var i = 0; i < allBound.length; i++) {
      var item = allBound[i];
      if (!item || !item.url) continue;
      var safeUrl = normalizeSpotifyLink(normalizeUrl(item.url));
      if (!safeUrl) continue;
      rawSpotify.push({ origIdx: i, item: item, url: safeUrl });
    }
    var listAll = isGenericPlaylistListQuery(keyword);
    var kwLower = String(keyword || '').trim().toLowerCase();
    var kwNoWord = kwLower.replace(/(?:歌單|播放清單|playlist)/g, '').trim();
    return rawSpotify.filter(function (rec) {
      if (listAll) return true;
      var titleStr = (String(rec.item.label || '') + ' ' + String(rec.item.name || '') + ' ' + rec.url).toLowerCase();
      if (titleStr.indexOf(kwLower) !== -1) return true;
      if (kwNoWord && titleStr.indexOf(kwNoWord) !== -1) return true;
      return false;
    });
  }

  function getSavedSpotifyPlaylists(keyword) {
    return getSavedSpotifyEntries(keyword).map(function (rec) {
      var displayTitle = String(rec.item.label || '').trim() || String(rec.item.name || 'Spotify 帳號連結').trim();
      var appCategory = String(rec.item.name || 'Spotify').trim();
      return {
        isPlaylist: true,
        trackName: displayTitle,
        artistName: appCategory + '（免 API 帳號連結）',
        albumName: '',
        previewUrl: '',
        spotifyTrackId: '',
        spotifyUrl: rec.url
      };
    });
  }

  function renderSpotifySavedLinksList() {
    var listEl = document.getElementById('spotify-saved-links-list');
    if (!listEl) return;
    if (!listEl.__kashinSpotifyBound) {
      listEl.__kashinSpotifyBound = true;
      listEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-sp-action]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-sp-action');
        var idx = parseInt(btn.getAttribute('data-sp-orig-idx'), 10);
        if (isNaN(idx)) return;
        if (act === 'open') window.openSpotifySavedLink(idx);
        else if (act === 'remove') window.removeSpotifyAccountLink(idx);
      });
    }
    var entries = getSavedSpotifyEntries('');
    if (entries.length === 0) {
      listEl.innerHTML = '<div class="empty-hint">尚未綁定任何 Spotify 帳號或歌單連結（可貼上 open.spotify.com/... 或點上方帶入「按讚的歌曲」）。</div>';
      return;
    }
    listEl.innerHTML = entries.map(function (rec) {
      var title = String(rec.item.label || rec.item.name || 'Spotify 連結').trim();
      var sub = rec.url;
      return '<div class="list-item-row">'
        + '<div class="list-item-info">'
        + '<div class="list-item-title">' + escapeHtml(title) + '</div>'
        + '<div class="list-item-sub">' + escapeHtml(sub) + '</div>'
        + '</div>'
        + '<div class="inline-btn-group">'
        + '<button type="button" class="pill-btn compact-pill primary-btn" data-sp-action="open" data-sp-orig-idx="' + rec.origIdx + '">▶ 開啟</button>'
        + '<button type="button" class="pill-btn compact-pill danger-btn" data-sp-action="remove" data-sp-orig-idx="' + rec.origIdx + '">移除</button>'
        + '</div></div>';
    }).join('');
  }

  window.openSpotifySearchModal = function () {
    safeCloseOverlays();
    openModalById('spotify-search-modal');
    renderSpotifySavedLinksList();
    var input = document.getElementById('spotify-query-input');
    if (input) {
      input.value = '';
      setTimeout(function () { input.focus(); }, 80);
    }
  };

  window.closeSpotifySearchModal = function (e) {
    closeModalById('spotify-search-modal', e);
  };

  window.fillSpotifyLikedTracksUrl = function () {
    var lbl = document.getElementById('spotify-link-label');
    var urlEl = document.getElementById('spotify-link-url');
    if (lbl && !lbl.value.trim()) lbl.value = '我的按讚歌曲';
    if (urlEl) {
      urlEl.value = SPOTIFY_LIKED_URL;
      urlEl.focus();
    }
    window.showToast('已帶入 Spotify「按讚的歌曲」帳號連結');
  };

  window.saveSpotifyAccountLinkFromModal = function () {
    var lblEl = document.getElementById('spotify-link-label');
    var urlEl = document.getElementById('spotify-link-url');
    var rawUrl = urlEl ? String(urlEl.value || '').trim() : '';
    var label = lblEl ? String(lblEl.value || '').trim() : '';
    var cleanUrl = normalizeSpotifyLink(rawUrl);
    if (!cleanUrl) {
      window.showToast('請貼上有效的 open.spotify.com、spotify.link 或 spotify: 連結');
      if (urlEl) urlEl.focus();
      return;
    }
    if (!Array.isArray(state.boundApps)) state.boundApps = [];
    var dup = state.boundApps.some(function (a) {
      return a && normalizeSpotifyLink(a.url) === cleanUrl;
    });
    if (dup) {
      window.showToast('此 Spotify 連結已存在清單中');
      return;
    }
    state.boundApps.push({
      name: 'Spotify',
      url: cleanUrl,
      label: label || 'Spotify 我的歌單'
    });
    if (lblEl) lblEl.value = '';
    if (urlEl) urlEl.value = '';
    if (typeof app.renderAllListsAndChat === 'function') app.renderAllListsAndChat();
    renderSpotifySavedLinksList();
    safePushCloudVault(false, { replaceCollections: ['boundApps'] });
    window.showToast('已綁定 Spotify 帳號連結並同步至雲端');
  };

  window.openSpotifySavedLink = function (origIdx) {
    var item = Array.isArray(state.boundApps) ? state.boundApps[origIdx] : null;
    if (!item || !item.url) return;
    var safeUrl = normalizeSpotifyLink(item.url);
    if (!safeUrl) { window.showToast('該連結格式無效'); return; }
    window.showToast('正在跳轉 Spotify App：' + (item.label || item.name || '帳號連結') + '（請於 App 內按播放即可背景續播）');
    window.launchSpotifyAppOrPlayStore(safeUrl, '');
  };

  window.removeSpotifyAccountLink = function (origIdx) {
    if (!Array.isArray(state.boundApps) || origIdx < 0 || origIdx >= state.boundApps.length) return;
    state.boundApps.splice(origIdx, 1);
    if (typeof app.renderAllListsAndChat === 'function') app.renderAllListsAndChat();
    renderSpotifySavedLinksList();
    safePushCloudVault(false, { replaceCollections: ['boundApps'] });
    window.showToast('已移除該組 Spotify 帳號連結');
  };

  window.submitSpotifyModalSearch = function () {
    var input = document.getElementById('spotify-query-input');
    var kw = input ? String(input.value || '').trim() : '';
    if (!kw) {
      window.showToast('請輸入歌名、歌單關鍵字或直接貼上 Spotify 連結');
      if (input) input.focus();
      return;
    }
    window.closeSpotifySearchModal();
    window.executeSpotifySongSearch(kw);
  };

  window.listSavedSpotifyPlaylistsFromModal = function () {
    window.closeSpotifySearchModal();
    window.executeSpotifySongSearch('我的歌單');
  };

  window.executeSpotifySongSearch = async function (keyword) {
    var cleanKw = String(keyword || '').trim();
    if (!cleanKw) { window.openSpotifySearchModal(); return; }
    stopActivePreview(false);

    // 若直接貼上 Spotify 帳號/歌單/曲目連結，免 API 直接喚起 Spotify App
    var directSpotifyUrl = normalizeSpotifyLink(cleanKw);
    if (directSpotifyUrl) {
      var directItem = {
        code: 1,
        isPlaylist: true,
        trackName: 'Spotify 直達連結',
        artistName: directSpotifyUrl,
        albumName: '',
        previewUrl: '',
        spotifyTrackId: '',
        spotifyUrl: directSpotifyUrl
      };
      state.pendingSpotifyResults = [directItem];
      state.messages.push({ id: makeMsgId(), role: 'user', content: '開啟 Spotify 連結：' + cleanKw, timestamp: Date.now() });
      state.messages.push({
        id: makeMsgId(),
        role: 'assistant',
        content: '【Spotify 帳號連結直跳（免 API）】\n已嘗試喚起 Spotify App；若未自動開始，請點擊下方按鈕或於 App 內按下播放即可背景續播。',
        tracks: [directItem],
        timestamp: Date.now()
      });
      window.renderChatMessages();
      safePushCloudVault(false);
      window.launchSpotifyAppOrPlayStore(directSpotifyUrl, '');
      return;
    }

    var playlistOnly = isGenericPlaylistListQuery(cleanKw);
    state.messages.push({
      id: makeMsgId(),
      role: 'user',
      content: playlistOnly ? '列出已綁定的 Spotify 帳號與歌單連結' : ('Spotify 連結檢索／直跳搜尋：' + cleanKw),
      timestamp: Date.now()
    });
    var placeholderMsg = { id: makeMsgId(), role: 'assistant', content: '正在讀取已綁定的 Spotify 帳號連結...', timestamp: Date.now() };
    state.messages.push(placeholderMsg);
    window.renderChatMessages();

    await ensureVaultLoadedOnce(!Array.isArray(state.boundApps) || state.boundApps.length === 0);
    var savedPlaylists = getSavedSpotifyPlaylists(cleanKw);

    if (playlistOnly) {
      if (savedPlaylists.length === 0) {
        state.pendingSpotifyResults = [];
        replacePlaceholder(placeholderMsg, {
          role: 'assistant',
          content: '【已綁定 Spotify 帳號連結清單（免 API）】\n目前尚未儲存任何 Spotify 歌單或帳號連結。\n\n請點擊下方「管理 Spotify 連結」，貼上歌單分享網址（https://open.spotify.com/playlist/...）或點「帶入按讚歌曲連結」，儲存後即可一鍵喚起背景播放！',
          routeActions: [
            { label: '🎵 管理 Spotify 帳號連結', callbackAction: 'open-spotify-modal', isPrimary: true },
            { label: '↗ 直接開啟 Spotify 按讚歌曲', url: SPOTIFY_LIKED_URL, isPrimary: false }
          ]
        });
      } else {
        var indexed = savedPlaylists.map(function (pl, idx) { pl.code = idx + 1; return pl; });
        state.pendingSpotifyResults = indexed;
        replacePlaceholder(placeholderMsg, {
          role: 'assistant',
          content: '【已綁定 Spotify 帳號連結（共 ' + indexed.length + ' 組・免 API）】\n點擊「▶ 開啟歌單」或輸入代號（1 ~ ' + indexed.length + '）跳轉 Spotify App 播放：',
          tracks: indexed,
          routeActions: [
            { label: '🎵 新增／管理 Spotify 連結', callbackAction: 'open-spotify-modal', isPrimary: false }
          ]
        });
        var inputEl = document.getElementById('input');
        if (inputEl) inputEl.placeholder = '輸入項目代號（1 ~ ' + indexed.length + '）開啟 Spotify 連結...';
      }
      window.renderChatMessages();
      safePushCloudVault(false);
      return;
    }

    // 非 API 搜尋模式：優先列出符合的已綁定歌單連結 + 產生一條直跳 Spotify App 搜尋連結
    var searchLinkItem = {
      isPlaylist: false,
      isSearchLink: true,
      searchQuery: cleanKw,
      trackName: '在 Spotify App 搜尋「' + cleanKw + '」',
      artistName: '免 API 帳號連結直跳（開啟後按播放即可背景續播）',
      albumName: '',
      previewUrl: '',
      spotifyTrackId: '',
      spotifyUrl: 'https://open.spotify.com/search/' + encodeURIComponent(cleanKw)
    };
    var combined = savedPlaylists.concat([searchLinkItem]).map(function (entry, idx) {
      entry.code = idx + 1;
      return entry;
    });
    state.pendingSpotifyResults = combined;

    var note = savedPlaylists.length > 0
      ? '【Spotify 免 API 檢索：「' + cleanKw + '」（命中 ' + savedPlaylists.length + ' 組已綁定連結）】\n'
      : '【Spotify 免 API 搜尋：「' + cleanKw + '」】\n已停用 Odesli／iTunes API，直接以帳號連結跳轉 Spotify App 搜尋：';
    replacePlaceholder(placeholderMsg, {
      role: 'assistant',
      content: note + '點擊下方按鈕或輸入代號（1 ~ ' + combined.length + '）開啟 Spotify App：',
      tracks: combined,
      routeActions: [
        { label: '🎵 新增／管理 Spotify 連結', callbackAction: 'open-spotify-modal', isPrimary: false }
      ]
    });
    var mainInput = document.getElementById('input');
    if (mainInput) mainInput.placeholder = '輸入項目代號（1 ~ ' + combined.length + '）跳轉 Spotify...';
    window.renderChatMessages();
    safePushCloudVault(false);
  };

  function handleSpotifyCodeSelection(chosenNum, rawText) {
    stopActivePreview(false);
    var list = state.pendingSpotifyResults || [];
    state.messages.push({ id: makeMsgId(), role: 'user', content: rawText, timestamp: Date.now() });
    var selected = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].code === chosenNum) { selected = list[i]; break; }
    }
    if (!selected) {
      state.messages.push({ id: makeMsgId(), role: 'assistant', content: '找不到項目代號「' + chosenNum + '」，請輸入 1 到 ' + list.length + ' 之間的代號。', timestamp: Date.now() });
      window.renderChatMessages();
      return;
    }
    var inputEl = document.getElementById('input');
    if (inputEl) inputEl.placeholder = '輸入指令、歌名或「我的歌單」...';
    state.messages.push({
      id: makeMsgId(),
      role: 'assistant',
      content: '【已選擇代號 ' + selected.code + '，正在跳轉 Spotify App】\n• 項目：' + selected.trackName + '\n• 提醒：已改用免 API 帳號連結，進入 Spotify App 後按下播放即可背景續播。',
      timestamp: Date.now()
    });
    window.renderChatMessages();
    safePushCloudVault(false);
    window.launchSpotifyAppOrPlayStore(selected.spotifyUrl, selected.isSearchLink ? (selected.searchQuery || '') : '');
  }

  /* =====================================================================
     第 4 部分・第 2 點：多郵箱帳號連結切換、跳轉發訊與本機巡信提醒（免 API）
     ===================================================================== */
  var PROVIDER_LABELS = {
    gmail: 'Gmail',
    outlook: 'Outlook',
    yahoo: 'Yahoo',
    icloud: 'iCloud',
    custom: '自訂網頁信箱'
  };

  function detectMailProvider(email, explicitProvider) {
    var p = String(explicitProvider || '').trim().toLowerCase();
    if (p === 'gmail' || p === 'outlook' || p === 'yahoo' || p === 'icloud' || p === 'custom') return p;
    var domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
    if (domain === 'gmail.com' || domain === 'googlemail.com') return 'gmail';
    if (/^(?:outlook|hotmail|live|msn)\./i.test(domain)) return 'outlook';
    if (/^(?:yahoo|ymail)\./i.test(domain)) return 'yahoo';
    if (/^(?:icloud|me|mac)\.com$/i.test(domain)) return 'icloud';
    return 'custom';
  }

  function sanitizeMailtoAddr(raw) {
    return String(raw || '')
      .replace(/[\r\n]/g, '')
      .split(/[,;]+/)
      .map(function (s) { return s.trim(); })
      .filter(function (s) { return s && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(s); })
      .join(',');
  }

  function buildSafeMailtoUrl(draft) {
    var d = draft || {};
    var toClean = sanitizeMailtoAddr(d.to);
    var qs = [];
    if (d.subject) qs.push('subject=' + encodeURIComponent(String(d.subject).replace(/[\r\n]+/g, ' ')));
    if (d.body) qs.push('body=' + encodeURIComponent(String(d.body)));
    return 'mailto:' + toClean + (qs.length ? '?' + qs.join('&') : '');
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
    if (provider === 'icloud') return 'https://www.icloud.com/mail/';
    return isHttpUrl(acc.url) ? String(acc.url).trim() : '';
  }

  function buildMailComposeUrl(account, draft, forceMailto) {
    var acc = account || {};
    var d = draft || {};
    var email = String(acc.email || '').trim().toLowerCase();
    var provider = detectMailProvider(email, acc.provider);
    var toClean = sanitizeMailtoAddr(d.to);
    var subject = String(d.subject || '').replace(/[\r\n]+/g, ' ');
    var body = String(d.body || '');

    if (forceMailto || provider === 'yahoo' || provider === 'icloud' || provider === 'custom') {
      return buildSafeMailtoUrl({ to: toClean, subject: subject, body: body });
    }
    if (provider === 'gmail') {
      var gp = ['view=cm', 'fs=1'];
      if (email) gp.push('authuser=' + encodeURIComponent(email));
      if (toClean) gp.push('to=' + encodeURIComponent(toClean));
      if (subject) gp.push('su=' + encodeURIComponent(subject));
      if (body) gp.push('body=' + encodeURIComponent(body));
      return 'https://mail.google.com/mail/?' + gp.join('&');
    }
    var op = [];
    if (toClean) op.push('to=' + encodeURIComponent(toClean));
    if (subject) op.push('subject=' + encodeURIComponent(subject));
    if (body) op.push('body=' + encodeURIComponent(body));
    return 'https://outlook.live.com/mail/0/deeplink/compose' + (op.length ? '?' + op.join('&') : '');
  }

  function renderMailAccountsModalState() {
    var listEl = document.getElementById('mail-accounts-list');
    var selectEl = document.getElementById('mail-compose-account-select');
    var accounts = ensureMailAccountsArray();

    if (listEl && !listEl.__kashinMailBound) {
      listEl.__kashinMailBound = true;
      listEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-mail-action]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-mail-action');
        var idx = parseInt(btn.getAttribute('data-mail-idx'), 10);
        if (isNaN(idx)) return;
        if (act === 'inbox') window.openLinkedMailInbox(idx);
        else if (act === 'compose') window.fillMailComposeFromAccount(idx);
        else if (act === 'remove') window.removeLinkedMailAccount(idx);
      });
    }

    if (listEl) {
      if (accounts.length === 0) {
        listEl.innerHTML = '<div class="empty-hint">尚未綁定任何郵箱帳號連結。新增 Gmail、Outlook、Yahoo、iCloud 或自訂網址即可快速切換收件匣與寫信。</div>';
      } else {
        listEl.innerHTML = accounts.map(function (acc, idx) {
          var pKey = detectMailProvider(acc.email, acc.provider);
          var pLabel = PROVIDER_LABELS[pKey] || '自訂網頁信箱';
          var title = String(acc.label || acc.email || pLabel).trim();
          var sub = String(acc.email || acc.url || '').trim();
          return '<div class="list-item-row">'
            + '<div class="list-item-info">'
            + '<div class="list-item-title">' + escapeHtml(title) + ' <span class="mail-provider-badge">' + escapeHtml(pLabel) + '</span></div>'
            + '<div class="list-item-sub">' + escapeHtml(sub) + '</div>'
            + '</div>'
            + '<div class="inline-btn-group">'
            + '<button type="button" class="pill-btn compact-pill primary-btn" data-mail-action="inbox" data-mail-idx="' + idx + '">開收件匣</button>'
            + '<button type="button" class="pill-btn compact-pill" data-mail-action="compose" data-mail-idx="' + idx + '">寫信</button>'
            + '<button type="button" class="pill-btn compact-pill danger-btn" data-mail-action="remove" data-mail-idx="' + idx + '">移除</button>'
            + '</div></div>';
        }).join('');
      }
    }

    if (selectEl) {
      var prevVal = selectEl.value;
      var optsHtml = '<option value="-1">使用裝置預設／不指定帳號</option>';
      for (var i = 0; i < accounts.length; i++) {
        var m = accounts[i];
        var mLabel = (m.label || m.email || PROVIDER_LABELS[detectMailProvider(m.email, m.provider)] || '郵箱')
          + (m.email && m.label ? '（' + m.email + '）' : '');
        optsHtml += '<option value="' + i + '">' + escapeHtml(mLabel) + '</option>';
      }
      selectEl.innerHTML = optsHtml;
      if (prevVal && Number(prevVal) < accounts.length) selectEl.value = prevVal;
      else if (accounts.length > 0) selectEl.value = '0';
    }

    renderMailReminderStatus();
  }

  function renderMailReminderStatus() {
    var statusEl = document.getElementById('mail-reminder-status');
    var timeEl = document.getElementById('mail-reminder-time');
    var lblEl = document.getElementById('mail-reminder-label');
    var rem = ensureExtraVault().mailCheckReminder;
    if (timeEl && rem && rem.time) timeEl.value = rem.time;
    if (lblEl && rem && rem.label) lblEl.value = rem.label;
    if (!statusEl) return;
    if (rem && rem.enabled && rem.time) {
      var permText = ('Notification' in window) ? Notification.permission : 'unsupported';
      var permNote = permText === 'granted' ? '（已獲瀏覽器通知權限）' : '（將以頁內 Toast 提醒；關頁後無法推播）';
      statusEl.textContent = '目前狀態：已啟用每日 ' + rem.time + ' 提醒「' + (rem.label || '巡檢綁定信箱') + '」' + permNote;
    } else {
      statusEl.textContent = '目前狀態：尚未啟用本機定時巡信提醒（此提醒僅在網頁開啟期間有效，不讀取信件內容）';
    }
  }

  window.onMailProviderSelectChange = function () {
    var pSel = document.getElementById('mail-provider-select');
    var urlEl = document.getElementById('mail-custom-url-input');
    if (!pSel || !urlEl) return;
    urlEl.placeholder = pSel.value === 'custom'
      ? '自訂網頁信箱登入網址（必填，https://...）'
      : '自訂網頁信箱網址（選填，留空將依服務商自動產生）';
  };

  window.openMailAccountsModal = function () {
    safeCloseOverlays();
    openModalById('mail-accounts-modal');
    renderMailAccountsModalState();
  };

  window.closeMailAccountsModal = function (e) {
    closeModalById('mail-accounts-modal', e);
  };

  window.addLinkedMailAccountFromModal = function () {
    var pSel = document.getElementById('mail-provider-select');
    var emailEl = document.getElementById('mail-email-input');
    var lblEl = document.getElementById('mail-label-input');
    var urlEl = document.getElementById('mail-custom-url-input');
    var email = emailEl ? String(emailEl.value || '').trim().toLowerCase() : '';
    var explicitProvider = pSel ? String(pSel.value || 'auto').trim().toLowerCase() : 'auto';
    var provider = detectMailProvider(email, explicitProvider === 'auto' ? '' : explicitProvider);
    var customUrl = urlEl ? String(urlEl.value || '').trim() : '';
    var label = lblEl ? String(lblEl.value || '').trim() : '';

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      window.showToast('Email 格式不正確，請重新確認');
      if (emailEl) emailEl.focus();
      return;
    }
    if (!email && !isHttpUrl(customUrl)) {
      window.showToast('請填寫 Email 或完整的 https:// 網頁信箱網址');
      return;
    }
    if (provider === 'custom' && !isHttpUrl(customUrl)) {
      window.showToast('自訂郵箱請填入完整的 https:// 網頁信箱登入網址');
      if (urlEl) urlEl.focus();
      return;
    }

    var finalUrl = isHttpUrl(customUrl) ? customUrl : buildMailInboxUrl({ email: email, provider: provider });
    var accounts = ensureMailAccountsArray();
    var dupKey = (email || finalUrl.toLowerCase()) + '|' + provider;
    var exists = accounts.some(function (m) {
      return (String(m.email || m.url || '').trim().toLowerCase() + '|' + String(m.provider || '').toLowerCase()) === dupKey;
    });
    if (exists) {
      window.showToast('此郵箱帳號連結已存在清單中');
      return;
    }

    accounts.push({
      email: email,
      provider: provider,
      url: finalUrl,
      label: label || email || (PROVIDER_LABELS[provider] || '郵箱')
    });
    if (emailEl) emailEl.value = '';
    if (lblEl) lblEl.value = '';
    if (urlEl) urlEl.value = '';
    renderMailAccountsModalState();
    safePushCloudVault(false, { replaceCollections: ['mailAccounts'] });
    window.showToast('已加入郵箱帳號連結（免 API・不讀取信件內容）');
  };

  window.removeLinkedMailAccount = function (idx) {
    var accounts = ensureMailAccountsArray();
    if (idx < 0 || idx >= accounts.length) return;
    accounts.splice(idx, 1);
    renderMailAccountsModalState();
    safePushCloudVault(false, { replaceCollections: ['mailAccounts'] });
    window.showToast('已移除該郵箱帳號連結');
  };

  window.openLinkedMailInbox = function (idx) {
    var acc = ensureMailAccountsArray()[idx];
    if (!acc) return;
    var url = buildMailInboxUrl(acc);
    if (!isHttpUrl(url)) { window.showToast('該郵箱未設定有效網頁連結'); return; }
    window.open(url, '_blank', 'noopener,noreferrer');
    window.showToast('已切換開啟收件匣：' + (acc.label || acc.email || acc.provider));
  };

  window.fillMailComposeFromAccount = function (idx) {
    var selectEl = document.getElementById('mail-compose-account-select');
    var toEl = document.getElementById('mail-compose-to');
    if (selectEl) selectEl.value = String(idx);
    if (toEl) toEl.focus();
    window.showToast('已選取寄件帳號，填妥後點「網頁寫信跳轉」或「mailto:」即可發訊');
  };

  window.submitLinkedMailCompose = function (mode) {
    var selectEl = document.getElementById('mail-compose-account-select');
    var toEl = document.getElementById('mail-compose-to');
    var subEl = document.getElementById('mail-compose-subject');
    var bodyEl = document.getElementById('mail-compose-body');
    var idx = selectEl ? parseInt(selectEl.value, 10) : -1;
    var acc = (idx >= 0) ? ensureMailAccountsArray()[idx] : null;
    var draft = {
      to: toEl ? String(toEl.value || '').trim() : '',
      subject: subEl ? String(subEl.value || '') : '',
      body: bodyEl ? String(bodyEl.value || '') : ''
    };
    var forceMailto = (mode === 'mailto') || !acc;
    var url = buildMailComposeUrl(acc || {}, draft, forceMailto);
    if (/^mailto:/i.test(url)) {
      window.location.href = url;
      window.showToast('已交給裝置預設郵件 App 撰寫');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
    window.showToast('已開啟網頁寫信：' + (acc ? (acc.label || acc.email || acc.provider) : '預設'));
  };

  function runMailReminderCheckTick() {
    var rem = ensureExtraVault().mailCheckReminder;
    if (!rem || !rem.enabled || !rem.time) return;
    var now = new Date();
    var hh = String(now.getHours()).padStart(2, '0');
    var mm = String(now.getMinutes()).padStart(2, '0');
    var todayKey = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    if ((hh + ':' + mm) === rem.time && rem.lastFiredDate !== todayKey) {
      rem.lastFiredDate = todayKey;
      safePersistLocal();
      var bodyText = rem.label || '時間到了，點擊「多郵箱」查看綁定的收件匣連結。';
      window.showToast('📬 巡信提醒：' + bodyText);
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification('Kashin 巡信提醒', { body: bodyText }); } catch (e) {}
      }
    }
  }

  window.saveMailCheckReminder = function () {
    var timeEl = document.getElementById('mail-reminder-time');
    var lblEl = document.getElementById('mail-reminder-label');
    var tVal = timeEl ? String(timeEl.value || '').trim() : '';
    if (!/^\d{2}:\d{2}$/.test(tVal)) {
      window.showToast('請選擇有效的提醒時間（HH:MM）');
      return;
    }
    ensureExtraVault().mailCheckReminder = {
      enabled: true,
      time: tVal,
      label: lblEl ? String(lblEl.value || '').trim() : '巡檢綁定信箱',
      lastFiredDate: ''
    };
    if ('Notification' in window && Notification.permission === 'default') {
      try { Notification.requestPermission().finally(renderMailReminderStatus); } catch (e) {}
    }
    renderMailReminderStatus();
    safePushCloudVault(false);
    window.showToast('已啟用每日 ' + tVal + ' 本機巡信提醒（網頁開啟期間有效）');
  };

  window.clearMailCheckReminder = function () {
    ensureExtraVault().mailCheckReminder = { enabled: false, time: '', label: '', lastFiredDate: '' };
    renderMailReminderStatus();
    safePushCloudVault(false);
    window.showToast('已停用本機巡信提醒');
  };

  /* =====================================================================
     第 4 部分・第 5 點：「Hello KA」免 API 語音喚醒（OS 捷徑 / 帳號連結入口）
     ===================================================================== */
  function getWakeShortcutBaseUrl() {
    if (window.location.origin && window.location.origin !== 'null') {
      return window.location.origin + window.location.pathname;
    }
    return String(window.location.href || '').split('#')[0].split('?')[0];
  }

  function getBuiltinWakeShortcuts() {
    var base = getWakeShortcutBaseUrl();
    return [
      { title: '語音輸入入口（Hello KA）', desc: '拉起畫面並顯示一鍵開始收音列', url: base + '?wake=ka&voice=1' },
      { title: '開啟 Spotify 帳號連結', desc: '喚起頁面並直接打開 Spotify 連結管理', url: base + '?wake=ka&action=spotify' },
      { title: '開啟多郵箱與寫信', desc: '喚起頁面並打開多郵箱連結面板', url: base + '?wake=ka&action=mail' },
      { title: '預填「我要回家」指令', desc: '僅預填於輸入框，確認後再送出', url: base + '?wake=ka&cmd=' + encodeURIComponent('我要回家') }
    ];
  }

  function ensureWakeShortcutsArray() {
    var extra = ensureExtraVault();
    if (!Array.isArray(extra.wakeShortcuts)) extra.wakeShortcuts = [];
    return extra.wakeShortcuts;
  }

  function renderWakeShortcutsModalState() {
    var builtinEl = document.getElementById('wake-builtin-links-list');
    var savedEl = document.getElementById('wake-saved-shortcuts-list');

    if (builtinEl && !builtinEl.__kashinWakeBound) {
      builtinEl.__kashinWakeBound = true;
      builtinEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-wake-copy]') : null;
        if (!btn) return;
        window.copyWakeShortcutUrl(btn.getAttribute('data-wake-copy') || '');
      });
    }
    if (savedEl && !savedEl.__kashinWakeSavedBound) {
      savedEl.__kashinWakeSavedBound = true;
      savedEl.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('button[data-wake-saved-act]') : null;
        if (!btn) return;
        var act = btn.getAttribute('data-wake-saved-act');
        var idx = parseInt(btn.getAttribute('data-wake-idx'), 10);
        if (isNaN(idx)) return;
        var list = ensureWakeShortcutsArray();
        if (act === 'copy' && list[idx]) {
          var url = getWakeShortcutBaseUrl() + '?wake=ka&cmd=' + encodeURIComponent(list[idx].cmd || '');
          window.copyWakeShortcutUrl(url);
        } else if (act === 'remove') {
          window.removeCustomWakeShortcut(idx);
        }
      });
    }

    if (builtinEl) {
      builtinEl.innerHTML = getBuiltinWakeShortcuts().map(function (sc) {
        return '<div class="list-item-row">'
          + '<div class="list-item-info">'
          + '<div class="list-item-title">' + escapeHtml(sc.title) + '</div>'
          + '<div class="list-item-sub">' + escapeHtml(sc.desc) + '</div>'
          + '<div class="shortcut-url-preview">' + escapeHtml(sc.url) + '</div>'
          + '</div>'
          + '<div class="inline-btn-group">'
          + '<button type="button" class="pill-btn compact-pill primary-btn" data-wake-copy="' + escapeAttr(sc.url) + '">複製連結</button>'
          + '</div></div>';
      }).join('');
    }

    if (savedEl) {
      var list = ensureWakeShortcutsArray();
      if (list.length === 0) {
        savedEl.innerHTML = '<div class="empty-hint">尚未建立自訂喚醒捷徑，可在上方輸入名稱與預填指令後產生並同步雲端。</div>';
      } else {
        savedEl.innerHTML = list.map(function (sc, idx) {
          var url = getWakeShortcutBaseUrl() + '?wake=ka&cmd=' + encodeURIComponent(sc.cmd || '');
          return '<div class="list-item-row">'
            + '<div class="list-item-info">'
            + '<div class="list-item-title">' + escapeHtml(sc.label || '自訂捷徑') + '</div>'
            + '<div class="list-item-sub">預填指令：' + escapeHtml(sc.cmd || '') + '</div>'
            + '<div class="shortcut-url-preview">' + escapeHtml(url) + '</div>'
            + '</div>'
            + '<div class="inline-btn-group">'
            + '<button type="button" class="pill-btn compact-pill primary-btn" data-wake-saved-act="copy" data-wake-idx="' + idx + '">複製</button>'
            + '<button type="button" class="pill-btn compact-pill danger-btn" data-wake-saved-act="remove" data-wake-idx="' + idx + '">刪除</button>'
            + '</div></div>';
        }).join('');
      }
    }
  }

  window.openWakeShortcutModal = function () {
    safeCloseOverlays();
    openModalById('wake-shortcut-modal');
    renderWakeShortcutsModalState();
  };

  window.closeWakeShortcutModal = function (e) {
    closeModalById('wake-shortcut-modal', e);
  };

  window.copyWakeShortcutUrl = function (rawUrl) {
    copyTextToClipboard(rawUrl, '已複製「Hello KA」喚醒捷徑連結，請貼到手機捷徑或助理');
  };

  window.generateAndSaveCustomWakeShortcut = function () {
    var lblEl = document.getElementById('wake-custom-label');
    var cmdEl = document.getElementById('wake-custom-cmd');
    var label = lblEl ? String(lblEl.value || '').trim() : '';
    var cmd = cmdEl ? String(cmdEl.value || '').trim().slice(0, 200) : '';
    if (!cmd) {
      window.showToast('請輸入要透過捷徑預填的指令文字');
      if (cmdEl) cmdEl.focus();
      return;
    }
    var list = ensureWakeShortcutsArray();
    list.push({ label: label || cmd.slice(0, 14), cmd: cmd, createdAt: Date.now() });
    if (lblEl) lblEl.value = '';
    if (cmdEl) cmdEl.value = '';
    renderWakeShortcutsModalState();
    safePushCloudVault(false);
    var generatedUrl = getWakeShortcutBaseUrl() + '?wake=ka&cmd=' + encodeURIComponent(cmd);
    copyTextToClipboard(generatedUrl, '已儲存捷徑並複製連結（安全設計：僅預填不自動送出）');
  };

  window.removeCustomWakeShortcut = function (idx) {
    var list = ensureWakeShortcutsArray();
    if (idx < 0 || idx >= list.length) return;
    list.splice(idx, 1);
    renderWakeShortcutsModalState();
    safePushCloudVault(false);
    window.showToast('已移除自訂喚醒捷徑');
  };

  window.dismissWakeBanner = function () {
    var banner = document.getElementById('wake-voice-banner');
    if (banner) banner.style.display = 'none';
  };

  window.triggerVoiceFromWakeBanner = function () {
    window.dismissWakeBanner();
    if (typeof window.toggleVoiceInput === 'function') {
      window.toggleVoiceInput();
    } else {
      window.showToast('目前語音辨識模組尚未載入，請點擊麥克風圖示');
    }
  };

  function captureWakeParamsFromUrl() {
    var params;
    try { params = new URLSearchParams(window.location.search || ''); } catch (e) { return null; }
    var wake = String(params.get('wake') || '').trim().toLowerCase();
    var wantVoice = /^(?:1|true)$/i.test(String(params.get('voice') || ''));
    var action = String(params.get('action') || '').trim().toLowerCase();
    var cmd = String(params.get('cmd') || '').trim().slice(0, 200);
    if (!wake && !wantVoice && !action && !cmd) return null;

    // 立即清除網址參數，防止重新整理重複觸發
    try { window.history.replaceState(null, '', window.location.pathname + window.location.hash); } catch (e) {}
    var payload = { wake: wake, wantVoice: wantVoice, action: action, cmd: cmd };
    try { sessionStorage.setItem(WAKE_SESSION_KEY, JSON.stringify(payload)); } catch (e) {}
    return payload;
  }

  function applyPendingWakeWhenReady() {
    var raw = null;
    try { raw = sessionStorage.getItem(WAKE_SESSION_KEY); } catch (e) {}
    var payload = null;
    if (raw) {
      try { payload = JSON.parse(raw); } catch (e) {}
    }
    if (!payload) return;

    var ticks = 0;
    var poll = function () {
      var appEl = document.getElementById('app-screen');
      var ready = appEl && !appEl.classList.contains('hidden') && appEl.style.display !== 'none';
      if (!ready) {
        if (ticks++ < 30) setTimeout(poll, 400);
        return;
      }
      try { sessionStorage.removeItem(WAKE_SESSION_KEY); } catch (e) {}
      var inputEl = document.getElementById('input');
      if (payload.cmd && inputEl) {
        inputEl.value = String(payload.cmd).slice(0, 200);
        if (typeof window.autoResizeComposerInput === 'function') window.autoResizeComposerInput();
        inputEl.focus();
        window.showToast('已由「Hello KA」捷徑預填指令，確認後按送出即可');
        return;
      }
      if (payload.action === 'spotify') {
        window.openSpotifySearchModal();
        window.showToast('已由「Hello KA」捷徑開啟 Spotify 帳號連結');
        return;
      }
      if (payload.action === 'mail') {
        window.openMailAccountsModal();
        window.showToast('已由「Hello KA」捷徑開啟多郵箱帳號連結');
        return;
      }
      if (payload.action === 'wake') {
        window.openWakeShortcutModal();
        return;
      }
      if (payload.wantVoice) {
        var banner = document.getElementById('wake-voice-banner');
        var bannerText = document.getElementById('wake-voice-banner-text');
        if (bannerText) bannerText.textContent = '已由「Hello KA」捷徑喚起，點一下開始語音輸入';
        if (banner) banner.style.display = 'flex';
        if (inputEl) inputEl.focus();
        window.showToast('受瀏覽器權限限制，請點一下上方按鈕或麥克風開始收音');
      }
    };
    setTimeout(poll, 260);
  }

  /* =====================================================================
     全功能中心「一鍵快捷指令」原生執行引擎
     ===================================================================== */
  function weatherCodeToText(code) {
    var map = {
      0: '晴朗無雲', 1: '大致晴朗', 2: '局部多雲', 3: '陰天',
      45: '有霧', 48: '濃霧', 51: '毛毛雨', 53: '中度毛毛雨', 55: '密集毛毛雨',
      56: '輕微凍毛毛雨', 57: '密集凍毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨',
      66: '輕微凍雨', 67: '強凍雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
      80: '短暫陣雨', 81: '陣雨', 82: '強陣雨', 85: '短暫小雪陣', 86: '短暫大雪陣',
      95: '雷陣雨', 96: '雷陣雨伴隨冰雹', 99: '雷陣雨伴隨強冰雹'
    };
    return map[code] || ('未知天氣（代碼 ' + code + '）');
  }

  async function runWeatherQuickCmd() {
    var coords = null;
    var gps = await getAccurateCurrentCoords();
    if (gps) {
      coords = { lat: gps.lat, lon: gps.lon, label: gps.label };
    } else {
      await ensureVaultLoadedOnce(!Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0);
      var homePlace = findSavedPlaceByName('住家');
      if (homePlace) {
        var homeGeo = await geocodePlaceSmart(homePlace.name);
        if (homeGeo && homeGeo.lat !== null && homeGeo.lon !== null) {
          coords = { lat: homeGeo.lat, lon: homeGeo.lon, label: homeGeo.displayName + '（未取得 GPS，暫用「住家」座標）' };
        }
      }
    }
    if (!coords) {
      return '【無法查詢即時天氣】\n目前尚未取得裝置 GPS 定位，且帳號中也未設定「住家」地點。\n請開啟定位權限，或輸入「把 住家 設為 ○○」後再試。';
    }
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + coords.lat
      + '&longitude=' + coords.lon
      + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation_probability,weather_code,wind_speed_10m'
      + '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto';
    var resp = await fetchWithTimeout(url, {}, 10000);
    var data = await resp.json();
    if (!resp.ok || !data || !data.current) throw new Error('氣象伺服器暫時無回應');
    var c = data.current;
    var d = data.daily || {};
    var maxT = (Array.isArray(d.temperature_2m_max) && d.temperature_2m_max[0] != null) ? d.temperature_2m_max[0] : '-';
    var minT = (Array.isArray(d.temperature_2m_min) && d.temperature_2m_min[0] != null) ? d.temperature_2m_min[0] : '-';
    var maxRain = (Array.isArray(d.precipitation_probability_max) && d.precipitation_probability_max[0] != null)
      ? d.precipitation_probability_max[0]
      : (c.precipitation_probability != null ? c.precipitation_probability : 0);
    return '【即時天氣與降雨預報】\n• 查詢位置：' + coords.label
      + '\n• 目前天氣：' + weatherCodeToText(c.weather_code)
      + '\n• 目前氣溫：' + c.temperature_2m + '°C（體感 ' + c.apparent_temperature + '°C）'
      + '\n• 今日高低溫：' + minT + '°C ～ ' + maxT + '°C'
      + '\n• 降雨機率：' + maxRain + '%\n• 相對濕度：' + c.relative_humidity_2m + '%｜風速：' + c.wind_speed_10m + ' km/h';
  }

  async function runCalendarQuickCmd() {
    await ensureVaultLoadedOnce(!Array.isArray(state.boundApps) || state.boundApps.length === 0);
    var calendars = (Array.isArray(state.boundApps) ? state.boundApps : []).filter(function (a) {
      if (!a) return false;
      var safeUrl = normalizeUrl(a.url);
      if (!isHttpUrl(safeUrl)) return false;
      var str = (String(a.name || '') + ' ' + String(a.label || '') + ' ' + safeUrl).toLowerCase();
      return str.indexOf('calendar') !== -1 || str.indexOf('日曆') !== -1 || str.indexOf('行事曆') !== -1 || str.indexOf('.ics') !== -1;
    });
    if (calendars.length === 0) {
      return {
        text: '【已綁定 Google 日曆清單】\n目前尚未綁定任何 Google 日曆連結。請點擊「連結應用程式」新增 https://calendar.google.com/... 後再讀取。',
        actions: [{ label: '📅 開啟 Google 日曆', url: 'https://calendar.google.com', isPrimary: true }]
      };
    }
    var lines = [];
    var actions = [];
    calendars.forEach(function (c, i) {
      var safeUrl = normalizeUrl(c.url);
      lines.push((i + 1) + '. ' + (c.name || 'Google 日曆') + (c.label ? '（' + c.label + '）' : '') + '\n   連結：' + safeUrl);
      if (actions.length < 4 && isHttpUrl(safeUrl)) {
        actions.push({ label: '📅 開啟「' + (c.label || c.name || ('日曆 #' + (i + 1))) + '」', url: safeUrl, isPrimary: actions.length === 0 });
      }
    });
    return { text: '【已綁定 Google 日曆清單（共 ' + calendars.length + ' 組）】\n' + lines.join('\n'), actions: actions };
  }

  async function runPlacesQuickCmd() {
    await ensureVaultLoadedOnce(!Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0);
    if (!Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0) {
      return {
        text: '【地圖資料與收藏清單】\n目前帳號中尚未儲存任何地圖地點。可輸入「把 住家 設為 臺南市永康區...」。',
        actions: [{ label: '🗺 開啟 Google 地圖', url: 'https://www.google.com/maps', isPrimary: true }]
      };
    }
    var grouped = {};
    var actions = [];
    state.savedPlaces.forEach(function (p) {
      var cat = String(p.category || p.tag || '常用地點').trim();
      if (!grouped[cat]) grouped[cat] = [];
      grouped[cat].push(p);
      if (actions.length < 4) {
        actions.push({
          label: '🧭 導航至「' + (p.name || '地點') + '」',
          url: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(p.address || p.name || '') + '&travelmode=driving',
          isPrimary: actions.length === 0
        });
      }
    });
    var out = ['【已讀取地圖收藏資料（共 ' + state.savedPlaces.length + ' 筆）】'];
    Object.keys(grouped).forEach(function (cat) {
      out.push('\n分類：' + cat);
      grouped[cat].forEach(function (p, i) { out.push((i + 1) + '. ' + (p.name || '未命名地點') + (p.address ? '：' + p.address : '')); });
    });
    return { text: out.join('\n'), actions: actions };
  }

  async function runMailQuickCmd() {
    await ensureVaultLoadedOnce(ensureMailAccountsArray().length === 0);
    var accounts = ensureMailAccountsArray();
    var rem = ensureExtraVault().mailCheckReminder;
    var remLine = (rem && rem.enabled && rem.time)
      ? ('• 本機巡信提醒：每日 ' + rem.time + '（' + (rem.label || '巡檢綁定信箱') + '，僅開頁期間有效）')
      : '• 本機巡信提醒：尚未啟用';
    if (accounts.length === 0) {
      return {
        text: '【多郵箱帳號連結與跳轉發訊（免 API）】\n目前尚未綁定任何郵箱帳號連結。\n' + remLine
          + '\n\n說明：免 API 模式無法讀取未讀信件數或推播新信，即時通知請使用手機原生 Gmail／Outlook App；點擊下方按鈕即可新增帳號連結與使用寫信跳轉。',
        actions: [
          { label: '📬 管理多郵箱與寫信', callbackAction: 'open-mail-modal', isPrimary: true },
          { label: '✉ 用裝置郵件 App 寫信', url: 'mailto:', isPrimary: false }
        ]
      };
    }
    var lines = ['【已綁定多郵箱帳號連結（共 ' + accounts.length + ' 組・免 API）】'];
    var actions = [];
    accounts.forEach(function (acc, i) {
      var pKey = detectMailProvider(acc.email, acc.provider);
      var lbl = acc.label || acc.email || PROVIDER_LABELS[pKey] || '郵箱';
      lines.push((i + 1) + '. ' + lbl + '（' + (PROVIDER_LABELS[pKey] || pKey) + '）' + (acc.email ? '：' + acc.email : ''));
      var inboxUrl = buildMailInboxUrl(acc);
      if (actions.length < 3 && isHttpUrl(inboxUrl)) {
        actions.push({ label: '📥 開啟「' + lbl + '」', url: inboxUrl, isPrimary: actions.length === 0 });
      }
    });
    lines.push('\n' + remLine);
    lines.push('• 也可直接輸入「寫信給 xxx@gmail.com 主旨 問候 內容 你好」產生網頁寫信與 mailto: 按鈕。');
    actions.push({ label: '⚙ 管理多郵箱／寫信', callbackAction: 'open-mail-modal', isPrimary: false });
    return { text: lines.join('\n'), actions: actions };
  }

  function runWakeQuickCmd() {
    var base = getWakeShortcutBaseUrl();
    var savedCount = ensureWakeShortcutsArray().length;
    return {
      text: '【「Hello KA」語音喚醒捷徑（免 API）】\n'
        + '不依賴第三方喚醒詞 API，改由手機系統捷徑開啟專屬帳號連結：\n'
        + '• 語音入口：' + base + '?wake=ka&voice=1\n'
        + '• Spotify 連結：' + base + '?wake=ka&action=spotify\n'
        + '• 多郵箱連結：' + base + '?wake=ka&action=mail\n'
        + '• 自訂捷徑數：' + savedCount + ' 組\n\n'
        + 'Android 可透過 MacroDroid／Tasker 搭配 Google 助理；iOS 可用「捷徑」設定「嘿 Siri，KA」。點擊下方按鈕即可一鍵複製連結。',
      actions: [
        { label: '🎙 開啟喚醒捷徑設定', callbackAction: 'open-wake-modal', isPrimary: true }
      ]
    };
  }

  var lastQuickCmdStamp = 0;

  window.executeQuickCommand = async function (cmdType) {
    var now = Date.now();
    if (now - lastQuickCmdStamp < 350) return;
    lastQuickCmdStamp = now;
    safeCloseOverlays();

    if (cmdType === 'spotify') { window.openSpotifySearchModal(); return; }
    if (cmdType === 'mail' || cmdType === 'wake') {
      // 由對話按鈕或快捷列執行：先顯示總覽卡片並附開啟視窗按鈕
    }

    var labelMap = {
      weather: '查詢目前所在地的即時天氣與降雨機率',
      calendar: '讀取我所有已綁定 Google 日曆的近期行程',
      places: '讀取地圖資料與已收藏地點清單',
      mail: '查看多郵箱帳號連結與通知提醒設定',
      wake: '查看「Hello KA」語音喚醒捷徑連結設定'
    };
    var userLabel = labelMap[cmdType] || String(cmdType || '');
    state.messages.push({ id: makeMsgId(), role: 'user', content: userLabel, timestamp: Date.now() });
    var placeholderMsg = { id: makeMsgId(), role: 'assistant', content: '正在讀取與執行中...', timestamp: Date.now() };
    state.messages.push(placeholderMsg);
    window.renderChatMessages();

    try {
      var replaced = false;
      if (cmdType === 'weather') {
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: await runWeatherQuickCmd() });
      } else if (cmdType === 'calendar') {
        var cRes = await runCalendarQuickCmd();
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: cRes.text, routeActions: cRes.actions });
      } else if (cmdType === 'places') {
        var pRes = await runPlacesQuickCmd();
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: pRes.text, routeActions: pRes.actions });
      } else if (cmdType === 'mail') {
        var mRes = await runMailQuickCmd();
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: mRes.text, routeActions: mRes.actions });
      } else if (cmdType === 'wake') {
        var wRes = runWakeQuickCmd();
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: wRes.text, routeActions: wRes.actions });
      } else {
        var aiText = await app.callAiModel(userLabel, []);
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: aiText });
      }
      if (replaced) { window.renderChatMessages(); safePushCloudVault(false); }
    } catch (err) {
      if (replacePlaceholder(placeholderMsg, { role: 'assistant', content: '快捷指令執行失敗：' + String(err && err.message ? err.message : err) })) {
        window.renderChatMessages();
        safePushCloudVault(false);
      }
    }
  };

  /* 啟動巡信提醒定時檢查與「Hello KA」網址喚醒參數解析 */
  captureWakeParamsFromUrl();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyPendingWakeWhenReady, { once: true });
  } else {
    applyPendingWakeWhenReady();
  }
  if (!mailReminderTimer) {
    mailReminderTimer = setInterval(runMailReminderCheckTick, 30000);
  }

  /* 掛載給其他模組呼叫的服務介面 */
  app.makeMsgId = makeMsgId;
  app.getActivePreviewKey = function () { return activePreviewKey; };
  app.stopActivePreview = stopActivePreview;
  app.findSavedPlaceByName = findSavedPlaceByName;
  app.handleSpotifyCodeSelection = handleSpotifyCodeSelection;
  app.normalizeSpotifyLink = normalizeSpotifyLink;
  app.detectMailProvider = detectMailProvider;
  app.buildMailInboxUrl = buildMailInboxUrl;
  app.buildMailComposeUrl = buildMailComposeUrl;
  app.buildSafeMailtoUrl = buildSafeMailtoUrl;
  app.sanitizeMailtoAddr = sanitizeMailtoAddr;
  app.getWakeShortcutBaseUrl = getWakeShortcutBaseUrl;
})();
