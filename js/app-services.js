/* Kashin Assistant - 免 API 帳號連結引擎（Spotify / 多郵箱 / Hello KA 喚醒）、GPS 路網導航與快捷指令（v1266・第 1 段對接版） */
(function () {
  'use strict';

  var app = window.KashinApp = window.KashinApp || {};
  var state = app.state || {};
  var fetchWithTimeout = app.fetchWithTimeout;
  var normalizeUrl = app.normalizeUrl || function (u) { return String(u || '').trim(); };
  var resolveActiveEmail = app.resolveActiveEmail || function () { return ''; };
  var SPOTIFY_PLAY_STORE_URL = app.SPOTIFY_PLAY_STORE_URL || 'https://play.google.com/store/apps/details?id=com.spotify.music';

  var HOME_ALIASES = ['住家', '家', '我家', '回家', '家裡', '家里', 'home'];
  var lastVaultCheckedEmail = '';
  var mailReminderTimer = null;

  /* 確保資料欄位存在（相容舊版快取狀態） */
  if (!Array.isArray(state.boundApps)) state.boundApps = [];
  if (!Array.isArray(state.savedPlaces)) state.savedPlaces = [];
  if (!Array.isArray(state.messages)) state.messages = [];
  if (!Array.isArray(state.mailAccounts)) state.mailAccounts = [];
  if (!state.extraVaultFields || typeof state.extraVaultFields !== 'object') {
    state.extraVaultFields = {};
  }
  if (!Array.isArray(state.extraVaultFields.mailReminders)) {
    state.extraVaultFields.mailReminders = [];
  }
  if (state.extraVaultFields.mailComposeMode !== 'mailto' && state.extraVaultFields.mailComposeMode !== 'web') {
    state.extraVaultFields.mailComposeMode = 'web';
  }
  if (!Array.isArray(state.extraVaultFields.alarms)) {
    state.extraVaultFields.alarms = [];
  }
  if (!Array.isArray(state.extraVaultFields.weatherAlerts)) {
    state.extraVaultFields.weatherAlerts = [];
  }

  function isHttpUrl(rawUrl) {
    var clean = String(rawUrl || '').trim();
    return /^https?:\/\//i.test(clean);
  }

  function escapeHtml(str) {
    if (typeof app.escapeHtml === 'function') return app.escapeHtml(str);
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeAttr(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  function makeMsgId() {
    return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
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

  function safePushCloudVault(showFeedback, options) {
    safePersistLocal();
    if (typeof window.pushCloudVault === 'function') {
      if (options && typeof options === 'object') {
        window.pushCloudVault(Boolean(showFeedback), options);
      } else {
        window.pushCloudVault(Boolean(showFeedback));
      }
    }
  }

  function safeCloseOverlays() {
    if (typeof window.closeFeaturesModal === 'function') window.closeFeaturesModal();
    if (typeof window.closeToolsDrawer === 'function') window.closeToolsDrawer();
    if (typeof window.closeSpotifySearchModal === 'function') window.closeSpotifySearchModal();
    if (typeof window.closeMailAccountsModal === 'function') window.closeMailAccountsModal();
    if (typeof window.closeWakeShortcutModal === 'function') window.closeWakeShortcutModal();
    if (typeof window.closeAlarmModal === 'function') window.closeAlarmModal();
    if (typeof window.closeCalendarAddModal === 'function') window.closeCalendarAddModal();
    if (typeof window.closeWeatherAlertModal === 'function') window.closeWeatherAlertModal();
    if (typeof window.closePlacesTreeModal === 'function') window.closePlacesTreeModal();
  }

  function copyTextSafe(text, okMsg) {
    var val = String(text || '');
    if (!val) return;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(val).then(function () {
        toast(okMsg || '已複製到剪貼簿');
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
      ta.setAttribute('readonly', 'readonly');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      toast(okMsg || '已複製到剪貼簿');
    } catch (e) {
      toast('複製失敗，請手動選取網址');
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
     第 4 部分・第 1 點：Spotify 背景跳轉播放（免 API・純帳號／通用連結）
     ===================================================================== */
  function extractSpotifyEntity(rawUrl) {
    var clean = String(rawUrl || '').trim();
    if (!clean) return null;

    var colWeb = clean.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?collection\/(tracks|albums|artists|episodes|podcasts)/i);
    if (colWeb) {
      return { type: 'collection', id: colWeb[1].toLowerCase() };
    }

    var userWeb = clean.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?user\/([a-zA-Z0-9._-]+)/i);
    if (userWeb) {
      return { type: 'user', id: userWeb[1] };
    }

    var webMatch = clean.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist|show|episode)\/([a-zA-Z0-9]{10,})/i);
    if (webMatch) {
      return { type: webMatch[1].toLowerCase(), id: webMatch[2] };
    }

    var colUri = clean.match(/^spotify:collection:(tracks|albums|artists|episodes|podcasts)$/i);
    if (colUri) {
      return { type: 'collection', id: colUri[1].toLowerCase() };
    }

    var userUri = clean.match(/^spotify:user:([a-zA-Z0-9._-]+)$/i);
    if (userUri) {
      return { type: 'user', id: userUri[1] };
    }

    var uriMatch = clean.match(/^spotify:(track|album|playlist|artist|show|episode):([a-zA-Z0-9]{10,})(?::play)?$/i);
    if (uriMatch) {
      return { type: uriMatch[1].toLowerCase(), id: uriMatch[2] };
    }

    return null;
  }

  function normalizeSpotifyHttpsUrl(rawUrl, fallbackQuery) {
    var clean = String(rawUrl || '').trim();
    if (/^https?:\/\/spotify\.link\//i.test(clean)) return clean;

    var entity = extractSpotifyEntity(clean);
    if (entity) {
      return 'https://open.spotify.com/' + entity.type + '/' + entity.id;
    }

    var searchUri = clean.match(/^spotify:search:(.+)$/i);
    if (searchUri && searchUri[1]) {
      return 'https://open.spotify.com/search/' + encodeURIComponent(decodeURIComponent(searchUri[1]));
    }

    if (clean && isHttpUrl(clean) && /open\.spotify\.com/i.test(clean)) {
      return clean;
    }

    var q = String(fallbackQuery || '').trim();
    if (q) {
      return 'https://open.spotify.com/search/' + encodeURIComponent(q);
    }
    return '';
  }

  function buildSpotifyDirectPlayPayloads(rawUrl, fallbackQuery, resolvedEntity) {
    var cleanRawUrl = String(rawUrl || '').trim();

    /* spotify.link 短網址直接走 HTTPS 交由系統 App Links 轉開 Spotify */
    if (/^https?:\/\/spotify\.link\//i.test(cleanRawUrl)) {
      return {
        entity: null,
        isDirectWebLink: true,
        primaryUri: cleanRawUrl,
        androidIntentUri: '',
        webFallbackUrl: cleanRawUrl
      };
    }

    var entity = resolvedEntity || extractSpotifyEntity(cleanRawUrl);

    if (entity && (entity.type === 'track' || entity.type === 'playlist' || entity.type === 'album' || entity.type === 'episode')) {
      var webUrl = 'https://open.spotify.com/' + entity.type + '/' + entity.id;
      return {
        entity: entity,
        isDirectWebLink: false,
        primaryUri: 'spotify:' + entity.type + ':' + entity.id + ':play',
        androidIntentUri: 'intent://' + entity.type + '/' + entity.id
          + '#Intent;scheme=spotify;package=com.spotify.music;'
          + 'S.browser_fallback_url=' + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end',
        webFallbackUrl: webUrl
      };
    }

    if (entity) {
      var specialWeb = 'https://open.spotify.com/' + entity.type + '/' + entity.id;
      var specialFallback = (entity.type === 'collection' || entity.type === 'user')
        ? specialWeb
        : SPOTIFY_PLAY_STORE_URL;
      return {
        entity: entity,
        isDirectWebLink: false,
        primaryUri: 'spotify:' + entity.type + ':' + entity.id,
        androidIntentUri: 'intent://' + entity.type + '/' + entity.id
          + '#Intent;scheme=spotify;package=com.spotify.music;'
          + 'S.browser_fallback_url=' + encodeURIComponent(specialFallback) + ';end',
        webFallbackUrl: specialWeb
      };
    }

    var qText = String(fallbackQuery || '').trim();
    if (qText) {
      var encodedQ = encodeURIComponent(qText);
      return {
        entity: null,
        isDirectWebLink: false,
        primaryUri: 'spotify:search:' + encodedQ,
        androidIntentUri: 'intent://search/' + encodedQ
          + '#Intent;scheme=spotify;package=com.spotify.music;'
          + 'S.browser_fallback_url=' + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end',
        webFallbackUrl: 'https://open.spotify.com/search/' + encodedQ
      };
    }

    if (isHttpUrl(cleanRawUrl)) {
      return {
        entity: null,
        isDirectWebLink: true,
        primaryUri: cleanRawUrl,
        androidIntentUri: '',
        webFallbackUrl: cleanRawUrl
      };
    }

    return {
      entity: null,
      isDirectWebLink: true,
      primaryUri: SPOTIFY_PLAY_STORE_URL,
      androidIntentUri: '',
      webFallbackUrl: SPOTIFY_PLAY_STORE_URL
    };
  }

  /* 保持同步函式，確保瀏覽器不阻斷使用者手勢（User Activation） */
  window.launchSpotifyAppOrPlayStore = function (rawUrl, fallbackQuery, resolvedTrackId) {
    var resolvedEntity = resolvedTrackId && /^[a-zA-Z0-9]{10,}$/.test(String(resolvedTrackId))
      ? { type: 'track', id: String(resolvedTrackId) }
      : extractSpotifyEntity(rawUrl);

    var payloads = buildSpotifyDirectPlayPayloads(rawUrl, fallbackQuery, resolvedEntity);
    var isAndroid = /Android/i.test(navigator.userAgent || '');

    if (payloads.isDirectWebLink) {
      if (isAndroid) {
        window.location.href = payloads.webFallbackUrl;
      } else {
        window.open(payloads.webFallbackUrl, '_blank', 'noopener,noreferrer');
      }
      return true;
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
      window.location.href = payloads.androidIntentUri || payloads.primaryUri;

      backupTimer = setTimeout(function () {
        if (!appOpened && !document.hidden) {
          window.location.href = payloads.primaryUri;
        }
      }, 700);

      storeTimer = setTimeout(function () {
        cleanupListeners();
        if (!appOpened && !document.hidden) {
          toast('若尚未安裝 Spotify App，已開啟備援連結');
          window.location.href = (payloads.entity && (payloads.entity.type === 'collection' || payloads.entity.type === 'user'))
            ? payloads.webFallbackUrl
            : SPOTIFY_PLAY_STORE_URL;
        }
      }, 2400);
    } else {
      window.location.href = payloads.primaryUri;

      storeTimer = setTimeout(function () {
        cleanupListeners();
        if (!appOpened && !document.hidden && payloads.webFallbackUrl) {
          toast('未偵測到 Spotify App，已開啟網頁版');
          window.open(payloads.webFallbackUrl, '_blank', 'noopener,noreferrer');
        }
      }, 1500);
    }
    return true;
  };

  /* 已移除 iTunes 試聽 API，保留介面相容避免 app-chat-ai.js 報錯 */
  var activePreviewKey = '';
  function stopActivePreview() {
    activePreviewKey = '';
  }

  window.toggleTrackPreview = function (msgIdx, trackIdx, e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    toast('已改為免 API 帳號連結模式，請直接點「播放」跳轉 Spotify App 播放');
  };

  window.playSpotifyTrackDirect = function (msgIdx, trackIdx, e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    var msg = state.messages[msgIdx];
    var track = msg && Array.isArray(msg.tracks) ? msg.tracks[trackIdx] : null;
    if (!track) return;

    if (track.isSearchLink) {
      toast('正在開啟 Spotify App 搜尋：' + track.searchQuery);
      window.launchSpotifyAppOrPlayStore('', track.searchQuery, '');
      return;
    }

    toast('正在跳轉 Spotify App' + (track.trackName ? '：' + track.trackName : '') + '（進入 App 按播放即可背景續播）');
    window.launchSpotifyAppOrPlayStore(track.spotifyUrl, '', '');
  };

  function isGenericPlaylistListQuery(kw) {
    var clean = String(kw || '').trim().toLowerCase();
    return !clean || /^(?:spotify\s*)?(?:我的)?(?:全部|所有)?(?:歌單|播放清單|playlists?|帳號連結)$/i.test(clean);
  }

  function getSavedSpotifyPlaylists(keyword) {
    var allSpotifyApps = (Array.isArray(state.boundApps) ? state.boundApps : []).filter(function (appItem) {
      if (!appItem || !appItem.url) return false;
      var safeUrl = normalizeUrl(appItem.url);
      if (!isHttpUrl(safeUrl) && !/^spotify:/i.test(safeUrl)) return false;
      var combined = (String(appItem.name || '') + ' ' + String(appItem.label || '') + ' ' + safeUrl).toLowerCase();
      return combined.indexOf('spotify') !== -1 || combined.indexOf('open.spotify.com') !== -1 || combined.indexOf('spotify.link') !== -1;
    });

    var listAll = isGenericPlaylistListQuery(keyword);
    var kwLower = String(keyword || '').trim().toLowerCase();
    var kwNoPlaylistWord = kwLower.replace(/(?:歌單|播放清單|playlist)/g, '').trim();

    var matched = allSpotifyApps.filter(function (appItem) {
      if (listAll) return true;
      var titleStr = (String(appItem.label || '') + ' ' + String(appItem.name || '') + ' ' + String(appItem.url || '')).toLowerCase();
      if (titleStr.indexOf(kwLower) !== -1) return true;
      if (kwNoPlaylistWord && titleStr.indexOf(kwNoPlaylistWord) !== -1) return true;
      return false;
    });

    return matched.map(function (appItem) {
      var displayTitle = String(appItem.label || '').trim() || String(appItem.name || 'Spotify 連結').trim();
      var appCategory = String(appItem.name || 'Spotify').trim();
      return {
        isPlaylist: true,
        isSearchLink: false,
        trackName: displayTitle,
        artistName: appCategory + '（免 API 帳號連結）',
        albumName: '',
        previewUrl: '',
        itunesTrackId: '',
        spotifyTrackId: '',
        spotifyUrl: normalizeSpotifyHttpsUrl(appItem.url, '') || normalizeUrl(appItem.url)
      };
    });
  }

  window.addSpotifyAccountLink = function (label, rawUrl) {
    var cleanUrl = normalizeSpotifyHttpsUrl(rawUrl, '');
    if (!cleanUrl || !isHttpUrl(cleanUrl)) {
      toast('請貼上有效的 open.spotify.com、spotify.link 或 spotify: 連結');
      return false;
    }
    var cleanLabel = String(label || '').trim() || 'Spotify 我的歌單';
    var exists = state.boundApps.some(function (a) {
      return a && String(a.url || '').trim() === cleanUrl;
    });
    if (exists) {
      toast('此 Spotify 連結已在「連結應用程式」中');
      return false;
    }
    state.boundApps.push({
      name: 'Spotify',
      url: cleanUrl,
      label: cleanLabel
    });
    if (typeof app.renderAllListsAndChat === 'function') app.renderAllListsAndChat();
    safePushCloudVault(false, { replaceCollections: ['boundApps'] });
    toast('已綁定 Spotify 帳號連結：' + cleanLabel);
    return true;
  };

  window.addSpotifyAccountLinkFromModal = function () {
    var labelEl = document.getElementById('spotify-bind-label');
    var urlEl = document.getElementById('spotify-bind-url');
    var label = labelEl ? labelEl.value : '';
    var url = urlEl ? urlEl.value : '';
    if (window.addSpotifyAccountLink(label, url)) {
      if (labelEl) labelEl.value = '';
      if (urlEl) urlEl.value = '';
    }
  };

  window.openSpotifySearchModal = function () {
    safeCloseOverlays();
    var modal = document.getElementById('spotify-search-modal');
    var input = document.getElementById('spotify-query-input');
    if (modal) {
      modal.classList.remove('hidden');
      modal.classList.add('open');
      modal.style.display = 'flex';
    }
    if (input) {
      input.value = '';
      setTimeout(function () { input.focus(); }, 80);
    }
  };

  window.closeSpotifySearchModal = function (e) {
    if (e && e.target && e.target.id !== 'spotify-search-modal') return;
    var modal = document.getElementById('spotify-search-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  };

  window.submitSpotifyModalSearch = function () {
    var input = document.getElementById('spotify-query-input');
    var kw = input ? String(input.value || '').trim() : '';
    if (!kw) {
      toast('請輸入歌名、歌單名稱，或貼上 Spotify 連結');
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

  window.openSpotifyLikedSongsShortcut = function () {
    window.closeSpotifySearchModal();
    toast('正在跳轉 Spotify「按讚的歌曲」（需已登入 Spotify App）');
    window.launchSpotifyAppOrPlayStore('https://open.spotify.com/collection/tracks', '', '');
  };

  window.executeSpotifySongSearch = async function (keyword) {
    var cleanKw = String(keyword || '').trim();
    if (!cleanKw) {
      window.openSpotifySearchModal();
      return;
    }

    stopActivePreview();

    /* 直接貼上 Spotify 連結時，零 API 立即喚起 Spotify App */
    if (/^(?:https?:\/\/(?:open\.spotify\.com|spotify\.link)\/|spotify:)/i.test(cleanKw)) {
      var normalizedLink = normalizeSpotifyHttpsUrl(cleanKw, '');
      state.messages.push({ id: makeMsgId(), role: 'user', content: '開啟 Spotify 連結：' + cleanKw, timestamp: Date.now() });
      state.messages.push({
        id: makeMsgId(),
        role: 'assistant',
        content: '【Spotify 帳號連結直跳】\n已為您喚起 Spotify App（免 API 模式，進入 App 後按播放即可背景續播）。',
        tracks: [{
          code: 1,
          isPlaylist: true,
          isSearchLink: false,
          trackName: '直接開啟此 Spotify 連結',
          artistName: normalizedLink || cleanKw,
          albumName: '',
          previewUrl: '',
          spotifyTrackId: '',
          spotifyUrl: normalizedLink || cleanKw
        }],
        timestamp: Date.now()
      });
      if (typeof window.renderChatMessages === 'function') window.renderChatMessages();
      safePushCloudVault(false);
      window.launchSpotifyAppOrPlayStore(normalizedLink || cleanKw, '', '');
      return;
    }

    var playlistOnly = isGenericPlaylistListQuery(cleanKw);
    state.messages.push({
      id: makeMsgId(),
      role: 'user',
      content: playlistOnly ? '列出已儲存的 Spotify 歌單' : ('Spotify 跳轉搜尋：' + cleanKw),
      timestamp: Date.now()
    });

    await ensureVaultLoadedOnce(!Array.isArray(state.boundApps) || state.boundApps.length === 0);

    var savedPlaylists = getSavedSpotifyPlaylists(cleanKw);

    if (playlistOnly) {
      if (savedPlaylists.length === 0) {
        state.pendingSpotifyResults = [];
        state.messages.push({
          id: makeMsgId(),
          role: 'assistant',
          content: '【已儲存 Spotify 帳號／歌單連結（目前 0 組）】\n'
            + '本功能已改為「免 API 帳號連結」模式。\n'
            + '• 可在 Spotify 點擊「分享 → 複製連結」，到「Spotify 選歌視窗」或「連結應用程式」貼上儲存。\n'
            + '• 下方提供「按讚的歌曲」直達連結（開啟已登入的 Spotify App）：',
          tracks: [{
            code: 1,
            isPlaylist: true,
            isSearchLink: false,
            trackName: 'Spotify 按讚的歌曲（官方帳號連結）',
            artistName: '免 API・需已登入 Spotify App',
            albumName: '',
            previewUrl: '',
            spotifyTrackId: '',
            spotifyUrl: 'https://open.spotify.com/collection/tracks'
          }],
          timestamp: Date.now()
        });
      } else {
        var indexed = savedPlaylists.map(function (pl, i) {
          pl.code = i + 1;
          return pl;
        });
        indexed.push({
          code: indexed.length + 1,
          isPlaylist: true,
          isSearchLink: false,
          trackName: 'Spotify 按讚的歌曲（個人收藏直達）',
          artistName: '免 API・開啟已登入的 Spotify App',
          albumName: '',
          previewUrl: '',
          spotifyTrackId: '',
          spotifyUrl: 'https://open.spotify.com/collection/tracks'
        });
        state.pendingSpotifyResults = indexed;
        state.messages.push({
          id: makeMsgId(),
          role: 'assistant',
          content: '【已儲存 Spotify 帳號連結（共 ' + savedPlaylists.length + ' 組）】\n'
            + '點擊「▶ 播放歌單」或輸入項目代號（1 ~ ' + indexed.length + '）跳轉 Spotify App：',
          tracks: indexed,
          timestamp: Date.now()
        });
        var inputEl = document.getElementById('input');
        if (inputEl) inputEl.placeholder = '請輸入項目代號（1 ~ ' + indexed.length + '）跳轉 Spotify...';
      }
      if (typeof window.renderChatMessages === 'function') window.renderChatMessages();
      safePushCloudVault(false);
      return;
    }

    /* 免 API 關鍵字模式：比對已儲存歌單 + 一鍵帶開 Spotify App 內搜尋 */
    var results = savedPlaylists.slice();
    results.push({
      isPlaylist: false,
      isSearchLink: true,
      searchQuery: cleanKw,
      trackName: '在 Spotify App 搜尋「' + cleanKw + '」',
      artistName: '免 API・透過系統連結直接喚起已登入帳號播放',
      albumName: '',
      previewUrl: '',
      spotifyTrackId: '',
      spotifyUrl: 'https://open.spotify.com/search/' + encodeURIComponent(cleanKw)
    });

    var topResults = results.map(function (entry, idx) {
      entry.code = idx + 1;
      return entry;
    });
    state.pendingSpotifyResults = topResults;

    state.messages.push({
      id: makeMsgId(),
      role: 'assistant',
      content: (savedPlaylists.length > 0
        ? '【Spotify 免 API 帳號連結（符合「' + cleanKw + '」共 ' + savedPlaylists.length + ' 組已存歌單）】\n'
        : '【Spotify 免 API 跳轉搜尋：「' + cleanKw + '」】\n')
        + '點擊下方按鈕或輸入項目代號（1 ~ ' + topResults.length + '）開啟 Spotify App，進入後按下播放即可背景續播：',
      tracks: topResults,
      timestamp: Date.now()
    });

    var mainInput = document.getElementById('input');
    if (mainInput) mainInput.placeholder = '請輸入項目代號（1 ~ ' + topResults.length + '）跳轉 Spotify...';
    if (typeof window.renderChatMessages === 'function') window.renderChatMessages();
    safePushCloudVault(false);
  };

  function handleSpotifyCodeSelection(chosenNum, rawText) {
    var list = state.pendingSpotifyResults || [];
    state.messages.push({ id: makeMsgId(), role: 'user', content: rawText, timestamp: Date.now() });

    var selected = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].code === chosenNum) {
        selected = list[i];
        break;
      }
    }

    if (!selected) {
      state.messages.push({
        id: makeMsgId(),
        role: 'assistant',
        content: '找不到項目代號「' + chosenNum + '」，請輸入 1 到 ' + list.length + ' 之間的代號。',
        timestamp: Date.now()
      });
      if (typeof window.renderChatMessages === 'function') window.renderChatMessages();
      return;
    }

    var inputEl = document.getElementById('input');
    if (inputEl) inputEl.placeholder = '輸入指令、歌名或「我的歌單」...';

    state.messages.push({
      id: makeMsgId(),
      role: 'assistant',
      content: '【已選擇項目代號 ' + selected.code + '，正在跳轉 Spotify App】\n'
        + '• 項目：' + selected.trackName + '\n'
        + '• 說明：免 API 帳號連結模式，進入 App 按下播放即可背景續播。',
      timestamp: Date.now()
    });
    if (typeof window.renderChatMessages === 'function') window.renderChatMessages();
    safePushCloudVault(false);

    if (selected.isSearchLink) {
      window.launchSpotifyAppOrPlayStore('', selected.searchQuery, '');
    } else {
      window.launchSpotifyAppOrPlayStore(selected.spotifyUrl, '', '');
    }
  }

  /* =====================================================================
     第 4 部分・第 2 點：多郵箱帳號連結切換、跳轉發訊與巡信提醒（免 API）
     ===================================================================== */
  function detectMailProvider(email, explicitProvider) {
    var p = String(explicitProvider || '').trim().toLowerCase();
    if (p === 'gmail' || p === 'outlook' || p === 'yahoo' || p === 'icloud' || p === 'custom') return p;
    var domain = String(email || '').trim().toLowerCase().split('@')[1] || '';
    if (domain === 'gmail.com' || domain === 'googlemail.com') return 'gmail';
    if (/^(outlook|hotmail|live|msn)\./i.test(domain)) return 'outlook';
    if (/^(yahoo|ymail)\./i.test(domain)) return 'yahoo';
    if (/^(icloud|me|mac)\.com$/i.test(domain)) return 'icloud';
    return 'custom';
  }

  function providerDisplayName(provider) {
    var map = { gmail: 'Gmail', outlook: 'Outlook', yahoo: 'Yahoo Mail', icloud: 'iCloud Mail', custom: '自訂網頁信箱' };
    return map[provider] || provider;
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

  function buildMailComposeUrl(account, draft, forceMode) {
    var acc = account || {};
    var d = draft || {};
    var email = String(acc.email || '').trim().toLowerCase();
    var provider = detectMailProvider(email, acc.provider);
    var to = String(d.to || '').trim();
    var subject = String(d.subject || '');
    var body = String(d.body || '');
    var mode = forceMode || state.extraVaultFields.mailComposeMode || 'web';

    if (mode === 'mailto' || provider === 'yahoo' || provider === 'icloud' || provider === 'custom' || !acc.email) {
      if (mode !== 'mailto' && provider === 'gmail') {
        /* 沒填 email 仍可走 Gmail 網頁寫信 */
      } else if (mode !== 'mailto' && provider === 'outlook') {
        /* 沒填 email 仍可走 Outlook 網頁寫信 */
      } else {
        var mParams = [];
        if (subject) mParams.push('subject=' + encodeURIComponent(subject));
        if (body) mParams.push('body=' + encodeURIComponent(body));
        var safeTo = encodeURIComponent(to).replace(/%40/g, '@').replace(/%2C/gi, ',');
        return 'mailto:' + safeTo + (mParams.length ? '?' + mParams.join('&') : '');
      }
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

  window.setMailComposeMode = function (mode) {
    var next = (mode === 'mailto') ? 'mailto' : 'web';
    state.extraVaultFields.mailComposeMode = next;
    safePushCloudVault(false);
    window.renderMailAccountsList();
    toast(next === 'mailto' ? '寫信預設已切換為：裝置郵件 App（mailto:）' : '寫信預設已切換為：Gmail／Outlook 網頁寫信');
  };

  window.addLinkedMailAccount = function (entry) {
    if (!Array.isArray(state.mailAccounts)) state.mailAccounts = [];
    var e = entry || {};
    var email = String(e.email || '').trim().toLowerCase();
    var provider = detectMailProvider(email, e.provider === 'auto' ? '' : e.provider);
    var customUrl = String(e.url || '').trim();
    var label = String(e.label || '').trim();

    if (!email && !isHttpUrl(customUrl)) {
      toast('請輸入信箱帳號，或填寫 https:// 網頁信箱網址');
      return false;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast('信箱格式不正確，請重新確認');
      return false;
    }
    if (provider === 'custom' && !isHttpUrl(customUrl)) {
      toast('自訂郵箱請填寫完整的 https:// 網頁信箱網址');
      return false;
    }

    var finalUrl = isHttpUrl(customUrl) ? customUrl : buildMailInboxUrl({ email: email, provider: provider });
    var dupKey = (email || finalUrl.toLowerCase()) + '|' + provider;
    var exists = state.mailAccounts.some(function (m) {
      return m && (String(m.email || m.url || '').trim().toLowerCase() + '|' + String(m.provider || '').toLowerCase()) === dupKey;
    });
    if (exists) {
      toast('此郵箱帳號連結已存在');
      return false;
    }

    state.mailAccounts.push({
      email: email,
      provider: provider,
      url: finalUrl,
      label: label || email || providerDisplayName(provider)
    });
    safePushCloudVault(false, { replaceCollections: ['mailAccounts'] });
    window.renderMailAccountsList();
    toast('已加入郵箱帳號連結（免 API／無須授權信件讀取）');
    return true;
  };

  window.addMailAccountFromModal = function () {
    var providerEl = document.getElementById('mail-provider-select');
    var emailEl = document.getElementById('mail-account-email');
    var labelEl = document.getElementById('mail-account-label');
    var urlEl = document.getElementById('mail-account-url');
    var ok = window.addLinkedMailAccount({
      provider: providerEl ? providerEl.value : 'auto',
      email: emailEl ? emailEl.value : '',
      label: labelEl ? labelEl.value : '',
      url: urlEl ? urlEl.value : ''
    });
    if (ok) {
      if (emailEl) emailEl.value = '';
      if (labelEl) labelEl.value = '';
      if (urlEl) urlEl.value = '';
    }
  };

  window.removeLinkedMailAccount = function (idx) {
    if (!Array.isArray(state.mailAccounts) || idx < 0 || idx >= state.mailAccounts.length) return;
    state.mailAccounts.splice(idx, 1);
    safePushCloudVault(false, { replaceCollections: ['mailAccounts'] });
    window.renderMailAccountsList();
    toast('已移除此郵箱帳號連結');
  };

  window.openLinkedMailInbox = function (idx) {
    var acc = (state.mailAccounts || [])[idx];
    if (!acc) return;
    var url = buildMailInboxUrl(acc);
    if (!isHttpUrl(url)) {
      toast('此郵箱沒有有效的收件匣網址');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
    toast('已切換開啟：' + (acc.label || acc.email || providerDisplayName(acc.provider)));
  };

  window.openLinkedMailCompose = function (idx, draft, forceMode) {
    var acc = (idx >= 0 && state.mailAccounts[idx]) ? state.mailAccounts[idx] : {};
    var url = buildMailComposeUrl(acc, draft, forceMode);
    if (/^mailto:/i.test(url)) {
      window.location.href = url;
      toast('已交由裝置預設郵件 App 撰寫信件');
      return;
    }
    if (!isHttpUrl(url)) {
      toast('無法建立寫信連結，請檢查郵箱設定');
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
    toast('已開啟寫信頁：' + (acc.label || acc.email || providerDisplayName(acc.provider)));
  };

  window.submitMailComposeFromModal = function (forceMode) {
    var sel = document.getElementById('mail-compose-account-select');
    var toEl = document.getElementById('mail-compose-to');
    var subEl = document.getElementById('mail-compose-subject');
    var bodyEl = document.getElementById('mail-compose-body');
    var idx = sel ? parseInt(sel.value, 10) : -1;
    var draft = {
      to: toEl ? String(toEl.value || '').trim() : '',
      subject: subEl ? String(subEl.value || '') : '',
      body: bodyEl ? String(bodyEl.value || '') : ''
    };
    window.openLinkedMailCompose(isNaN(idx) ? -1 : idx, draft, forceMode || '');
  };

  window.addMailCheckReminder = function (timeStr, label) {
    var m = String(timeStr || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) {
      toast('請輸入有效時間（HH:MM，例如 09:00）');
      return false;
    }
    var hh = parseInt(m[1], 10);
    var mm = parseInt(m[2], 10);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
      toast('時間範圍須為 00:00 ～ 23:59');
      return false;
    }
    var formatted = (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm;
    state.extraVaultFields.mailReminders.push({
      id: 'mr_' + Date.now().toString(36),
      time: formatted,
      label: String(label || '定時檢查信箱').trim(),
      enabled: true,
      lastFiredDate: ''
    });
    safePushCloudVault(false);
    window.renderMailAccountsList();
    toast('已設定每日 ' + formatted + ' 巡信提醒（網頁開啟時生效）');
    return true;
  };

  window.addMailReminderFromModal = function () {
    var tEl = document.getElementById('mail-reminder-time');
    var lEl = document.getElementById('mail-reminder-label');
    if (window.addMailCheckReminder(tEl ? tEl.value : '', lEl ? lEl.value : '')) {
      if (lEl) lEl.value = '';
    }
  };

  window.removeMailCheckReminder = function (idx) {
    var arr = state.extraVaultFields.mailReminders;
    if (!Array.isArray(arr) || idx < 0 || idx >= arr.length) return;
    arr.splice(idx, 1);
    safePushCloudVault(false);
    window.renderMailAccountsList();
    toast('已移除巡信提醒');
  };

  window.requestInPageNotificationPermission = function () {
    if (!('Notification' in window)) {
      toast('目前瀏覽器不支援桌面／網頁通知，仍會使用站內氣泡提醒');
      return;
    }
    Notification.requestPermission().then(function (perm) {
      toast(perm === 'granted' ? '已開啟網頁通知權限（頁面開啟期間有效）' : '未允許網頁通知，將改以站內氣泡提醒');
      window.renderMailAccountsList();
    }).catch(function () {
      toast('無法請求通知權限');
    });
  };

  function checkMailRemindersTick() {
    if (typeof app.checkExtraSchedulesTick === 'function') {
      try { app.checkExtraSchedulesTick(); } catch (e) {}
    }
    var arr = state.extraVaultFields && Array.isArray(state.extraVaultFields.mailReminders)
      ? state.extraVaultFields.mailReminders
      : [];
    if (arr.length === 0) return;
    var now = new Date();
    var hh = (now.getHours() < 10 ? '0' : '') + now.getHours();
    var mm = (now.getMinutes() < 10 ? '0' : '') + now.getMinutes();
    var curTime = hh + ':' + mm;
    var curDate = now.getFullYear() + '-' + (now.getMonth() + 1) + '-' + now.getDate();

    var fired = false;
    for (var i = 0; i < arr.length; i++) {
      var r = arr[i];
      if (!r || !r.enabled) continue;
      if (r.time === curTime && r.lastFiredDate !== curDate) {
        r.lastFiredDate = curDate;
        fired = true;
        var msgText = '【定時巡信提醒】' + (r.label || '該檢查信箱了');
        toast(msgText);
        if ('Notification' in window && Notification.permission === 'granted') {
          try { new Notification('Kashin 巡信提醒', { body: r.label || '點擊切換已連結的信箱帳號' }); } catch (e) {}
        }
      }
    }
    if (fired) safePersistLocal();
  }

  function ensureMailModalDelegation() {
    var modal = document.getElementById('mail-accounts-modal');
    if (!modal || modal.__kashinMailBound) return;
    modal.__kashinMailBound = true;
    modal.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-mail-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-mail-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      if (action === 'inbox' && !isNaN(idx)) window.openLinkedMailInbox(idx);
      else if (action === 'compose' && !isNaN(idx)) window.openLinkedMailCompose(idx, {}, '');
      else if (action === 'remove' && !isNaN(idx)) window.removeLinkedMailAccount(idx);
      else if (action === 'remove-reminder' && !isNaN(idx)) window.removeMailCheckReminder(idx);
    });
  }

  window.renderMailAccountsList = function () {
    ensureMailModalDelegation();
    var mode = state.extraVaultFields.mailComposeMode || 'web';
    var webBtn = document.getElementById('mail-mode-web-btn');
    var mailtoBtn = document.getElementById('mail-mode-mailto-btn');
    if (webBtn) webBtn.classList.toggle('primary-btn', mode === 'web');
    if (mailtoBtn) mailtoBtn.classList.toggle('primary-btn', mode === 'mailto');

    var notifHint = document.getElementById('mail-notif-status');
    if (notifHint) {
      var status = ('Notification' in window) ? Notification.permission : 'unsupported';
      notifHint.textContent = status === 'granted'
        ? '網頁通知：已允許（僅頁面開啟期間生效；鎖屏推播請交給手機郵箱 App）'
        : (status === 'denied' ? '網頁通知：已封鎖（改用站內氣泡提醒）' : '網頁通知：尚未授權（點擊下方按鈕開啟）');
    }

    var listEl = document.getElementById('mail-accounts-list');
    var selEl = document.getElementById('mail-compose-account-select');
    var accounts = Array.isArray(state.mailAccounts) ? state.mailAccounts : [];

    if (selEl) {
      if (accounts.length === 0) {
        selEl.innerHTML = '<option value="-1">未綁定帳號（預設使用裝置 mailto:）</option>';
      } else {
        selEl.innerHTML = accounts.map(function (a, i) {
          return '<option value="' + i + '">' + escapeHtml((a.label || a.email || providerDisplayName(a.provider)) + '（' + providerDisplayName(a.provider) + '）') + '</option>';
        }).join('');
      }
    }

    if (listEl) {
      if (accounts.length === 0) {
        listEl.innerHTML = '<div class="section-desc">尚未加入任何郵箱帳號連結。新增後即可一鍵切換收件匣與寫信（不讀取信件內容、無須 OAuth）。</div>';
      } else {
        listEl.innerHTML = accounts.map(function (a, i) {
          return '<div class="list-item-row">'
            + '<div class="list-item-info">'
            + '<div class="list-item-title">' + escapeHtml(a.label || a.email || providerDisplayName(a.provider)) + '</div>'
            + '<div class="list-item-sub">' + escapeHtml(providerDisplayName(a.provider) + (a.email ? '・' + a.email : '')) + '</div>'
            + '</div>'
            + '<div class="inline-btn-group">'
            + '<button type="button" class="pill-btn compact-pill primary-btn" data-mail-action="inbox" data-idx="' + i + '">收件匣</button>'
            + '<button type="button" class="pill-btn compact-pill" data-mail-action="compose" data-idx="' + i + '">寫信</button>'
            + '<button type="button" class="pill-btn compact-pill danger-btn" data-mail-action="remove" data-idx="' + i + '">移除</button>'
            + '</div></div>';
        }).join('');
      }
    }

    var remEl = document.getElementById('mail-reminders-list');
    if (remEl) {
      var rems = state.extraVaultFields.mailReminders || [];
      if (rems.length === 0) {
        remEl.innerHTML = '<div class="section-desc">尚未設定每日巡信提醒。</div>';
      } else {
        remEl.innerHTML = rems.map(function (r, i) {
          return '<div class="list-item-row">'
            + '<div class="list-item-info">'
            + '<div class="list-item-title">每日 ' + escapeHtml(r.time) + ' — ' + escapeHtml(r.label) + '</div>'
            + '</div>'
            + '<button type="button" class="pill-btn compact-pill danger-btn" data-mail-action="remove-reminder" data-idx="' + i + '">刪除</button>'
            + '</div>';
        }).join('');
      }
    }
  };

  window.openMailAccountsModal = function () {
    safeCloseOverlays();
    var modal = document.getElementById('mail-accounts-modal');
    if (modal) {
      modal.classList.remove('hidden');
      modal.classList.add('open');
      modal.style.display = 'flex';
    }
    window.renderMailAccountsList();
  };

  window.closeMailAccountsModal = function (e) {
    if (e && e.target && e.target.id !== 'mail-accounts-modal') return;
    var modal = document.getElementById('mail-accounts-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  };

  async function runMailQuickCmd() {
    await ensureVaultLoadedOnce(!Array.isArray(state.mailAccounts) || state.mailAccounts.length === 0);
    var accounts = Array.isArray(state.mailAccounts) ? state.mailAccounts : [];
    var mode = state.extraVaultFields.mailComposeMode || 'web';
    var rems = state.extraVaultFields.mailReminders || [];

    if (accounts.length === 0) {
      return {
        text: '【多郵箱帳號連結設定（免 API）】\n'
          + '目前尚未加入任何郵箱帳號連結。\n'
          + '• 寫信預設模式：' + (mode === 'mailto' ? '裝置預設郵件 App（mailto:）' : 'Gmail／Outlook 網頁寫信') + '\n'
          + '• 已設巡信提醒：' + rems.length + ' 組\n'
          + '• 提醒：免 API 模式不讀取未讀數與信件內容，即時新信推播請交由手機原生信箱 App。\n\n'
          + '請打開「郵箱帳號連結」視窗新增 Gmail／Outlook／Yahoo／iCloud 或自訂網址，即可一鍵切換收件匣與寫信。',
        actions: [
          { label: '📧 開啟 Gmail', url: 'https://mail.google.com/mail/', isPrimary: true },
          { label: '📨 開啟 Outlook', url: 'https://outlook.live.com/mail/0/', isPrimary: false }
        ]
      };
    }

    var lines = ['【已連結郵箱帳號（共 ' + accounts.length + ' 組・免 API 模式）】'];
    var actions = [];
    accounts.forEach(function (a, i) {
      var title = (a.label || a.email || providerDisplayName(a.provider)) + '（' + providerDisplayName(a.provider) + '）';
      lines.push((i + 1) + '. ' + title);
      var inboxUrl = buildMailInboxUrl(a);
      if (actions.length < 4 && isHttpUrl(inboxUrl)) {
        actions.push({
          label: '📧 開啟「' + (a.label || a.email || providerDisplayName(a.provider)) + '」',
          url: inboxUrl,
          isPrimary: actions.length === 0
        });
      }
    });
    lines.push('\n• 寫信預設：' + (mode === 'mailto' ? '裝置郵件 App（mailto:）' : '網頁寫信'));
    lines.push('• 定時巡信提醒：' + rems.length + ' 組（網頁開啟期間有效）');
    lines.push('• 可輸入「寫信給 xxx@example.com」或點擊「郵箱帳號連結」直接帶入收件人跳轉寫信。');

    return { text: lines.join('\n'), actions: actions };
  }

  /* =====================================================================
     第 4 部分・第 5 點：「Hello KA」免 API 喚醒（系統捷徑／帳號連結入口）
     ===================================================================== */
  function getWakeBaseUrl() {
    return window.location.origin + window.location.pathname;
  }

  window.getWakeShortcutUrls = function (sampleCmd) {
    var base = getWakeBaseUrl();
    return {
      voiceEntry: base + '?wake=ka&voice=1',
      mailShortcut: base + '?wake=ka&cmd=' + encodeURIComponent(sampleCmd || '查看郵箱通知設定'),
      spotifyShortcut: base + '?wake=ka&cmd=' + encodeURIComponent('我的歌單'),
      homeNavShortcut: base + '?wake=ka&cmd=' + encodeURIComponent('我要回家')
    };
  };

  window.buildCustomWakeUrl = function (cmdText) {
    var clean = String(cmdText || '').trim().slice(0, 200);
    if (!clean) return getWakeBaseUrl() + '?wake=ka&voice=1';
    return getWakeBaseUrl() + '?wake=ka&cmd=' + encodeURIComponent(clean);
  };

  window.copyWakeShortcutUrl = function (urlKeyOrRaw, label) {
    var urls = window.getWakeShortcutUrls();
    var target = urls[urlKeyOrRaw] || String(urlKeyOrRaw || '');
    copyTextSafe(target, '已複製「' + (label || '喚醒捷徑') + '」網址');
  };

  window.previewCustomWakeUrl = function () {
    var cmdInput = document.getElementById('wake-custom-cmd-input');
    var outEl = document.getElementById('wake-custom-url-output');
    if (outEl) {
      outEl.value = window.buildCustomWakeUrl(cmdInput ? cmdInput.value : '');
    }
  };

  window.copyCustomWakeUrl = function () {
    var cmdInput = document.getElementById('wake-custom-cmd-input');
    var url = window.buildCustomWakeUrl(cmdInput ? cmdInput.value : '');
    var outEl = document.getElementById('wake-custom-url-output');
    if (outEl) outEl.value = url;
    copyTextSafe(url, '已複製自訂「Hello KA」指令捷徑網址');
  };

  function applyWakePayload(wantVoice, cmdText) {
    var inputEl = document.getElementById('input');
    var voiceBtn = document.getElementById('voice-btn');
    if (cmdText && inputEl) {
      inputEl.value = String(cmdText).slice(0, 200);
      if (typeof window.autoResizeComposerInput === 'function') window.autoResizeComposerInput();
      inputEl.focus();
      toast('已透過「Hello KA」捷徑預填指令，確認後按送出即可');
    } else if (wantVoice) {
      if (voiceBtn) {
        voiceBtn.classList.add('wake-ready');
        setTimeout(function () { voiceBtn.classList.remove('wake-ready'); }, 8000);
      }
      if (inputEl) inputEl.focus();
      toast('已從「Hello KA」捷徑開啟：瀏覽器安全限制需點一下麥克風開始收音');
    }
  }

  window.simulateWakeFromModal = function () {
    var cmdInput = document.getElementById('wake-custom-cmd-input');
    var val = cmdInput ? String(cmdInput.value || '').trim() : '';
    window.closeWakeShortcutModal();
    applyWakePayload(!val, val);
  };

  window.renderWakeShortcutModal = function () {
    var urls = window.getWakeShortcutUrls();
    var vEl = document.getElementById('wake-url-voice');
    var mEl = document.getElementById('wake-url-mail');
    var sEl = document.getElementById('wake-url-spotify');
    var hEl = document.getElementById('wake-url-home');
    if (vEl) vEl.value = urls.voiceEntry;
    if (mEl) mEl.value = urls.mailShortcut;
    if (sEl) sEl.value = urls.spotifyShortcut;
    if (hEl) hEl.value = urls.homeNavShortcut;
    window.previewCustomWakeUrl();
  };

  window.openWakeShortcutModal = function () {
    safeCloseOverlays();
    var modal = document.getElementById('wake-shortcut-modal');
    if (modal) {
      modal.classList.remove('hidden');
      modal.classList.add('open');
      modal.style.display = 'flex';
    }
    window.renderWakeShortcutModal();
  };

  window.closeWakeShortcutModal = function (e) {
    if (e && e.target && e.target.id !== 'wake-shortcut-modal') return;
    var modal = document.getElementById('wake-shortcut-modal');
    if (modal) {
      modal.classList.remove('open');
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  };

  window.consumeWakeUrlParams = function () {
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

    /* 讀取後立即清除網址參數，防止重新整理重複觸發 */
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    } catch (e) {}

    var waitTicks = 0;
    var applyWhenReady = function () {
      var appEl = document.getElementById('app-screen');
      var isReady = appEl && !appEl.classList.contains('hidden') && appEl.style.display !== 'none';
      if (!isReady) {
        if (waitTicks++ < 25) setTimeout(applyWhenReady, 400);
        return;
      }
      applyWakePayload(wantVoice || (wake === 'ka' && !cmd), cmd);
    };
    setTimeout(applyWhenReady, 250);
  };

  /* =====================================================================
     真實 GPS 定位、收藏地點精準解析與真實路網演算引擎（擴充結構化行政區回傳）
     ===================================================================== */
  function haversineDistanceKm(lat1, lon1, lat2, lon2) {
    var toRad = function (d) { return (d * Math.PI) / 180; };
    var R = 6371;
    var dLat = toRad(lat2 - lat1);
    var dLon = toRad(lon2 - lon1);
    var a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) * Math.sin(dLon / 2);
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
      if (!navigator.geolocation) {
        resolve(null);
        return;
      }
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
        return {
          lat: sLat,
          lon: sLon,
          displayName: displayName,
          query: savedMatch.address || (sLat + ',' + sLon),
          address: savedMatch.geoAddress || null,
          countryCode: savedMatch.countryCode || ''
        };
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
          var url = 'https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1' + cc + '&q=' + encodeURIComponent(candidates[i]);
          var resp = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' } }, 6000);
          if (resp && resp.ok) {
            var arr = await resp.json();
            if (Array.isArray(arr) && arr.length > 0) {
              var addr = arr[0].address || null;
              return {
                lat: parseFloat(arr[0].lat),
                lon: parseFloat(arr[0].lon),
                displayName: displayName,
                query: searchQuery,
                address: addr,
                countryCode: addr && addr.country_code ? String(addr.country_code).toUpperCase() : ''
              };
            }
          }
        } catch (e) {}
      }
    }

    return { lat: null, lon: null, displayName: displayName, query: searchQuery, address: null, countryCode: '' };
  }

  async function reverseGeocodeCoord(lat, lon) {
    var nLat = parseNumericCoord(lat);
    var nLon = parseNumericCoord(lon);
    if (nLat === null || nLon === null) return null;
    try {
      var url = 'https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&accept-language=zh-TW,zh;q=0.9&lat='
        + encodeURIComponent(nLat) + '&lon=' + encodeURIComponent(nLon);
      var resp = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' } }, 6500);
      if (!resp || !resp.ok) return null;
      var data = await resp.json();
      if (!data) return null;
      var addr = data.address || null;
      return {
        lat: nLat,
        lon: nLon,
        displayName: data.display_name || (nLat.toFixed(5) + ', ' + nLon.toFixed(5)),
        address: addr,
        countryCode: addr && addr.country_code ? String(addr.country_code).toUpperCase() : ''
      };
    } catch (e) {
      return null;
    }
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
    if (waypointsParam && travelMode !== 'transit') {
      url += '&waypoints=' + encodeURIComponent(waypointsParam);
    }
    return url;
  }

  function extractWaypointsFromRoute(route) {
    var legs = route && Array.isArray(route.legs) ? route.legs : [];
    var coords = [];
    for (var l = 0; l < legs.length; l++) {
      var steps = Array.isArray(legs[l].steps) ? legs[l].steps : [];
      for (var s = 1; s < steps.length - 1; s++) {
        var loc = steps[s] && steps[s].maneuver && steps[s].maneuver.location;
        if (Array.isArray(loc) && loc.length === 2) {
          coords.push(loc[1].toFixed(5) + ',' + loc[0].toFixed(5));
        }
      }
    }
    if (!coords.length) return '';
    var picks = [Math.floor(coords.length * 0.25), Math.floor(coords.length * 0.5), Math.floor(coords.length * 0.75)];
    var seen = {};
    var out = [];
    for (var i = 0; i < picks.length; i++) {
      var c = coords[picks[i]];
      if (c && !seen[c]) {
        seen[c] = true;
        out.push(c);
      }
    }
    return out.join('|');
  }

  window.executeRealRouteFlow = async function (rawOrigin, rawDest, mode, userPromptLabel) {
    var cleanDest = String(rawDest || '').trim();
    var cleanOrigin = String(rawOrigin || '').trim();
    var travelMode = mode || 'driving';

    if (!cleanDest) {
      toast('請指定要前往的目的地');
      return;
    }

    state.lastRouteContext = { originText: cleanOrigin, destText: cleanDest, mode: travelMode };
    state.messages.push({ id: makeMsgId(), role: 'user', content: userPromptLabel || ('我要去「' + cleanDest + '」'), timestamp: Date.now() });

    var placeholderMsg = {
      id: makeMsgId(),
      role: 'assistant',
      content: '正在取得 GPS 定位與真實路網資料（目的地：' + cleanDest + '）...',
      timestamp: Date.now()
    };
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
        })) {
          window.renderChatMessages();
          safePushCloudVault(false);
        }
        return;
      }

      var useOriginInPrimaryUrl = (originSourceType === 'explicit' || originSourceType === 'gps');
      var straightKm = null;
      if (originPoint.lat !== null && originPoint.lon !== null && destPoint && destPoint.lat !== null && destPoint.lon !== null) {
        straightKm = Number(haversineDistanceKm(originPoint.lat, originPoint.lon, destPoint.lat, destPoint.lon).toFixed(2));
      }

      var isSamePlace = (straightKm !== null && straightKm < 0.05) || Boolean(destPoint && originPoint.query && originPoint.query === destPoint.query);
      if (isSamePlace) {
        if (replacePlaceholder(placeholderMsg, {
          role: 'assistant',
          content: '【尚未取得目前 GPS 定位（出發地與目的地相同）】\n• 偵測狀況：目前出發地「' + originPoint.displayName + '」與目的地「' + destPoint.displayName + '」距離小於 50 公尺。',
          routeActions: [
            { label: '🧭 開啟 Google Maps（手機 GPS 導航）', url: buildGoogleMapsDirectionUrl('', destPoint.query, gmapsMode, ''), isPrimary: true },
            { label: '🚆 大眾運輸／火車路線', url: buildGoogleMapsDirectionUrl('', destPoint.query, 'transit', ''), isPrimary: false }
          ]
        })) {
          window.renderChatMessages();
          safePushCloudVault(false);
        }
        return;
      }

      var baseDirUrl = buildGoogleMapsDirectionUrl(useOriginInPrimaryUrl ? originPoint.query : '', destPoint.query, gmapsMode, '');
      var navButtonLabel = useOriginInPrimaryUrl ? '🧭 開啟 Google Maps 導航' : '🧭 開啟 Google Maps（手機 GPS 導航）';

      if (travelMode === 'transit') {
        if (replacePlaceholder(placeholderMsg, {
          role: 'assistant',
          content: '【大眾運輸／台鐵轉乘路線資訊】\n• 出發位置：' + originPoint.displayName + originSourceNote + '\n• 目的地：' + destPoint.displayName + '\n• 請點擊下方按鈕開啟 Google Maps 即時班次與轉乘月台。',
          routeActions: [
            { label: '🚆 開啟 Google Maps 查火車/大眾運輸', url: baseDirUrl, isPrimary: true },
            { label: '🚗 改看開車最短路線', url: buildGoogleMapsDirectionUrl(useOriginInPrimaryUrl ? originPoint.query : '', destPoint.query, 'driving', ''), isPrimary: false }
          ]
        })) {
          window.renderChatMessages();
          safePushCloudVault(false);
        }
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
              var detourNote = savedMin > 0
                ? ('比最短路線多繞 ' + extraKm.toFixed(1) + ' 公里，約省 ' + savedMin + ' 分鐘')
                : ('比最短路線多繞 ' + extraKm.toFixed(1) + ' 公里且並未更快，建議走最短路線');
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
      })) {
        window.renderChatMessages();
        safePushCloudVault(false);
      }
    } catch (err) {
      if (replacePlaceholder(placeholderMsg, { role: 'assistant', content: '路線演算發生連線異常：' + String(err && err.message ? err.message : err) })) {
        window.renderChatMessages();
        safePushCloudVault(false);
      }
    }
  };

  /* =====================================================================
     全功能中心「一鍵快捷指令」引擎（已擴充 alarm / calendar_add / weather_alert / places_tree）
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

  async function fetchWeatherSummary(targetLocation) {
    var target = String(targetLocation || '').trim();
    var coords = null;

    if (target) {
      var targetGeo = await geocodePlaceSmart(target);
      if (targetGeo && targetGeo.lat !== null && targetGeo.lon !== null) {
        coords = { lat: targetGeo.lat, lon: targetGeo.lon, label: targetGeo.displayName };
      } else {
        return {
          ok: false,
          label: target,
          text: '【無法解析天氣地點】\n找不到「' + target + '」的座標，請確認城市名稱或改用完整地址後再試。'
        };
      }
    } else {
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
    }

    if (!coords) {
      return {
        ok: false,
        label: '',
        text: '【無法查詢即時天氣】\n目前尚未取得裝置 GPS 定位，且帳號中也未設定「住家」地點。\n請開啟定位權限，或輸入「把 住家 設為 ○○」後再試。'
      };
    }

    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + coords.lat + '&longitude=' + coords.lon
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
      ? d.precipitation_probability_max[0] : (c.precipitation_probability != null ? c.precipitation_probability : 0);
    var weatherText = weatherCodeToText(c.weather_code);

    var text = '【即時天氣與降雨預報】\n• 查詢位置：' + coords.label
      + '\n• 目前天氣：' + weatherText
      + '\n• 目前氣溫：' + c.temperature_2m + '°C（體感 ' + c.apparent_temperature + '°C）'
      + '\n• 今日高低溫：' + minT + '°C ～ ' + maxT + '°C'
      + '\n• 降雨機率：' + maxRain + '%'
      + '\n• 相對濕度：' + c.relative_humidity_2m + '%｜風速：' + c.wind_speed_10m + ' km/h';

    return {
      ok: true,
      label: coords.label,
      weatherText: weatherText,
      temp: c.temperature_2m,
      apparentTemp: c.apparent_temperature,
      minTemp: minT,
      maxTemp: maxT,
      rainProb: maxRain,
      humidity: c.relative_humidity_2m,
      windSpeed: c.wind_speed_10m,
      text: text
    };
  }

  async function runWeatherQuickCmd(targetLocation) {
    var summary = await fetchWeatherSummary(targetLocation);
    return summary.text;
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
        text: '【已綁定 Google 日曆清單】\n目前尚未綁定任何 Google 日曆連結。',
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
        text: '【地圖資料與收藏清單】\n目前帳號中尚未儲存任何地圖地點。\n您可以輸入「把 住家 設為 臺南市永康區...」儲存常用地址。',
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

  var lastQuickCmdStamp = 0;
  window.executeQuickCommand = async function (cmdType, payload) {
    var now = Date.now();
    if (now - lastQuickCmdStamp < 350) return;
    lastQuickCmdStamp = now;

    safeCloseOverlays();

    if (cmdType === 'spotify') { window.openSpotifySearchModal(); return; }
    if (cmdType === 'mail_modal') { window.openMailAccountsModal(); return; }
    if (cmdType === 'wake') { window.openWakeShortcutModal(); return; }
    if (cmdType === 'alarm_modal' && typeof window.openAlarmModal === 'function') { window.openAlarmModal(payload); return; }
    if (cmdType === 'calendar_add_modal' && typeof window.openCalendarAddModal === 'function') { window.openCalendarAddModal(payload); return; }
    if (cmdType === 'weather_alert_modal' && typeof window.openWeatherAlertModal === 'function') { window.openWeatherAlertModal(payload); return; }
    if (cmdType === 'places_tree_modal' && typeof window.openPlacesTreeModal === 'function') { window.openPlacesTreeModal(payload); return; }

    var opts = (payload && typeof payload === 'object') ? payload : {};
    var labelMap = {
      weather: opts.location ? ('查詢「' + opts.location + '」的即時天氣與降雨機率') : '查詢目前所在地的即時天氣與降雨機率',
      calendar: '讀取我所有已綁定 Google 日曆的近期行程',
      places: '讀取地圖資料與已收藏地點清單',
      mail: '查看已連結的郵箱帳號與通知提醒設定',
      alarm: '查看或設定鬧鐘提醒',
      calendar_add: '新增日曆行程',
      weather_alert: '查看或設定天氣通知排程',
      places_tree: '依「洲 → 國家 → 縣市」分類已儲存的地圖地點'
    };
    var userLabel = opts.userLabel || labelMap[cmdType] || String(cmdType || '');

    state.messages.push({ id: makeMsgId(), role: 'user', content: userLabel, timestamp: Date.now() });
    var placeholderMsg = { id: makeMsgId(), role: 'assistant', content: '正在讀取與執行中...', timestamp: Date.now() };
    state.messages.push(placeholderMsg);
    window.renderChatMessages();

    try {
      var replaced = false;
      var result = null;
      if (cmdType === 'weather') {
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: await runWeatherQuickCmd(opts.location || '') });
      } else if (cmdType === 'calendar') {
        result = await runCalendarQuickCmd();
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: result.text, routeActions: result.actions });
      } else if (cmdType === 'places') {
        result = await runPlacesQuickCmd();
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: result.text, routeActions: result.actions });
      } else if (cmdType === 'mail') {
        result = await runMailQuickCmd();
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: result.text, routeActions: result.actions });
      } else if (cmdType === 'alarm' && typeof app.runAlarmQuickCmd === 'function') {
        result = await app.runAlarmQuickCmd(opts);
      } else if (cmdType === 'calendar_add' && typeof app.runCalendarAddQuickCmd === 'function') {
        result = await app.runCalendarAddQuickCmd(opts);
      } else if (cmdType === 'weather_alert' && typeof app.runWeatherAlertQuickCmd === 'function') {
        result = await app.runWeatherAlertQuickCmd(opts);
      } else if (cmdType === 'places_tree' && typeof app.runPlacesTreeQuickCmd === 'function') {
        result = await app.runPlacesTreeQuickCmd(opts);
      } else {
        replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: await app.callAiModel(userLabel, []) });
      }

      if (!replaced && result) {
        if (typeof result === 'string') {
          replaced = replacePlaceholder(placeholderMsg, { role: 'assistant', content: result });
        } else {
          replaced = replacePlaceholder(placeholderMsg, {
            role: 'assistant',
            content: result.text || '',
            routeActions: result.routeActions || result.actions || []
          });
        }
      }

      if (replaced) {
        window.renderChatMessages();
        safePushCloudVault(false);
      }
    } catch (err) {
      if (replacePlaceholder(placeholderMsg, { role: 'assistant', content: '快捷指令執行失敗：' + String(err && err.message ? err.message : err) })) {
        window.renderChatMessages();
        safePushCloudVault(false);
      }
    }
  };

  /* 啟動巡信提醒檢查與 URL 喚醒參數讀取 */
  if (!mailReminderTimer) {
    mailReminderTimer = setInterval(checkMailRemindersTick, 30000);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', window.consumeWakeUrlParams, { once: true });
  } else {
    window.consumeWakeUrlParams();
  }

  /* 掛載給其他模組呼叫的服務介面 */
  app.makeMsgId = makeMsgId;
  app.getActivePreviewKey = function () { return activePreviewKey; };
  app.stopActivePreview = stopActivePreview;
  app.findSavedPlaceByName = findSavedPlaceByName;
  app.handleSpotifyCodeSelection = handleSpotifyCodeSelection;
  app.runMailQuickCmd = runMailQuickCmd;

  /* 對接給 js/app-extras.js 的共用底層 */
  app.ensureVaultLoadedOnce = ensureVaultLoadedOnce;
  app.safePersistLocal = safePersistLocal;
  app.safePushCloudVault = safePushCloudVault;
  app.safeCloseOverlays = safeCloseOverlays;
  app.replacePlaceholder = replacePlaceholder;
  app.copyTextSafe = copyTextSafe;
  app.escapeAttr = escapeAttr;
  app.toast = toast;
  app.escapeHtml = (typeof app.escapeHtml === 'function')
    ? app.escapeHtml
    : function (str) {
        return String(str || '')
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#39;');
      };
  app.getAccurateCurrentCoords = getAccurateCurrentCoords;
  app.geocodePlaceSmart = geocodePlaceSmart;
  app.reverseGeocodeCoord = reverseGeocodeCoord;
  app.weatherCodeToText = weatherCodeToText;
  app.fetchWeatherSummary = fetchWeatherSummary;
  app.runWeatherQuickCmd = runWeatherQuickCmd;
  app.runCalendarQuickCmd = runCalendarQuickCmd;
  app.runPlacesQuickCmd = runPlacesQuickCmd;

  window.KashinAccountLinks = {
    normalizeSpotifyHttpsUrl: normalizeSpotifyHttpsUrl,
    detectMailProvider: detectMailProvider,
    buildMailInboxUrl: buildMailInboxUrl,
    buildMailComposeUrl: buildMailComposeUrl,
    getWakeShortcutUrls: window.getWakeShortcutUrls,
    buildCustomWakeUrl: window.buildCustomWakeUrl
  };
})();
