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
/* =====================================================================
   Kashin Assistant - v1267 第 3 部分完整擴充模組（免 API）
   涵蓋：鬧鐘管理 / 新增日曆行程 / 天氣通知排程 / 地圖階層分類與匯入
   ===================================================================== */
(function () {
  'use strict';

  var app = window.KashinApp = window.KashinApp || {};
  var state = app.state = app.state || {};
  var fetchWithTimeout = app.fetchWithTimeout || function (url, opts, timeoutMs) {
    var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 10000) : null;
    var merged = Object.assign({}, opts || {}, ctrl ? { signal: ctrl.signal } : {});
    return fetch(url, merged).finally(function () { if (timer) clearTimeout(timer); });
  };
  var normalizeUrl = app.normalizeUrl || function (u) { return String(u || '').trim(); };

  var MAX_CALENDAR_DRAFTS = 15;
  var placesTreeFilterKw = '';

  function ensurePart3State() {
    if (!Array.isArray(state.savedPlaces)) state.savedPlaces = [];
    if (!Array.isArray(state.messages)) state.messages = [];
    if (!state.extraVaultFields || typeof state.extraVaultFields !== 'object') {
      state.extraVaultFields = {};
    }
    if (!Array.isArray(state.extraVaultFields.alarms)) {
      state.extraVaultFields.alarms = [];
    }
    if (!Array.isArray(state.extraVaultFields.calendarDrafts)) {
      state.extraVaultFields.calendarDrafts = [];
    }
    if (!Array.isArray(state.extraVaultFields.weatherAlerts)) {
      state.extraVaultFields.weatherAlerts = [];
    }
  }
  ensurePart3State();

  function toast(msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  }

  function makeMsgId() {
    if (typeof app.makeMsgId === 'function') return app.makeMsgId();
    return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function escapeHtml(str) {
    if (typeof app.escapeHtml === 'function') return app.escapeHtml(str);
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function escapeAttr(str) {
    return escapeHtml(str);
  }

  function isHttpUrl(rawUrl) {
    return /^https?:\/\//i.test(String(rawUrl || '').trim());
  }

  function safePersistLocal() {
    if (typeof app.persistStateToLocalVault === 'function') {
      try { app.persistStateToLocalVault(); } catch (e) {}
    }
  }

  function safePushCloudVault(showFeedback) {
    safePersistLocal();
    if (typeof window.pushCloudVault === 'function') {
      try { window.pushCloudVault(Boolean(showFeedback)); } catch (e) {}
    }
  }

  function pad2(n) {
    return (n < 10 ? '0' : '') + n;
  }

  function todayDateStr() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function formatTimeHHMM(raw) {
    var m = String(raw || '').trim().match(/^(\d{1,2}):(\d{1,2})$/);
    if (!m) return '';
    var h = parseInt(m[1], 10);
    var min = parseInt(m[2], 10);
    if (h < 0 || h > 23 || min < 0 || min > 59) return '';
    return pad2(h) + ':' + pad2(min);
  }

  function parseNumericCoord(val) {
    if (val === null || val === undefined || String(val).trim() === '') return null;
    var n = parseFloat(val);
    return isFinite(n) ? n : null;
  }

  function icsEscape(str) {
    return String(str || '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  function formatIcsUtcStamp(dateObj) {
    var d = dateObj || new Date();
    return d.getUTCFullYear()
      + pad2(d.getUTCMonth() + 1)
      + pad2(d.getUTCDate())
      + 'T'
      + pad2(d.getUTCHours())
      + pad2(d.getUTCMinutes())
      + pad2(d.getUTCSeconds())
      + 'Z';
  }

  function downloadTextFile(filename, content, mimeType) {
    try {
      var blob = new Blob([content], { type: mimeType || 'text/calendar;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      return true;
    } catch (e) {
      toast('檔案下載失敗：' + String(e && e.message ? e.message : e));
      return false;
    }
  }

  function notifStatusMessage() {
    if (!('Notification' in window)) {
      return '網頁通知：此瀏覽器不支援桌面通知（改用站內氣泡與響鈴提醒）';
    }
    var perm = Notification.permission;
    if (perm === 'granted') return '網頁通知：已允許（網頁開啟期間有效；關閉分頁後建議搭配 .ics 系統提醒）';
    if (perm === 'denied') return '網頁通知：已封鎖（請至瀏覽器網站設定開啟，目前改用站內氣泡提醒）';
    return '網頁通知：尚未授權（點擊下方按鈕開啟）';
  }

  function refreshAllNotifHints() {
    var text = notifStatusMessage();
    var el1 = document.getElementById('alarm-notif-status');
    var el2 = document.getElementById('weather-alert-notif-status');
    if (el1) el1.textContent = text;
    if (el2) el2.textContent = text;
  }

  function setModalVisible(modalId, open) {
    var el = document.getElementById(modalId);
    if (!el) return;
    if (open) {
      el.classList.remove('hidden');
      el.classList.add('open');
      el.style.display = 'flex';
    } else {
      el.classList.remove('open');
      el.classList.add('hidden');
      el.style.display = 'none';
    }
  }

  function closePart3Modals() {
    setModalVisible('alarm-modal', false);
    setModalVisible('calendar-add-modal', false);
    setModalVisible('weather-alert-modal', false);
    setModalVisible('places-tree-modal', false);
  }

  function closeOtherAppModals() {
    if (typeof window.closeFeaturesModal === 'function') window.closeFeaturesModal();
    if (typeof window.closeToolsDrawer === 'function') window.closeToolsDrawer();
    if (typeof window.closeSpotifySearchModal === 'function') window.closeSpotifySearchModal();
    if (typeof window.closeMailAccountsModal === 'function') window.closeMailAccountsModal();
    if (typeof window.closeWakeShortcutModal === 'function') window.closeWakeShortcutModal();
    closePart3Modals();
  }

  function safeAddChatMessage(userText, replyText, routeActions) {
    ensurePart3State();
    if (userText) {
      state.messages.push({ id: makeMsgId(), role: 'user', content: userText, timestamp: Date.now() });
    }
    var msg = { id: makeMsgId(), role: 'assistant', content: replyText, timestamp: Date.now() };
    if (Array.isArray(routeActions) && routeActions.length > 0) msg.routeActions = routeActions;
    state.messages.push(msg);
    safePersistLocal();
    if (typeof window.renderChatMessages === 'function') window.renderChatMessages();
    safePushCloudVault(false);
  }

  /* 包裝通知權限按鈕：授權後同步更新郵箱、鬧鐘、天氣通知狀態列 */
  window.requestInPageNotificationPermission = function () {
    if (!('Notification' in window)) {
      toast('目前瀏覽器不支援桌面／網頁通知，仍會使用站內氣泡提醒');
      refreshAllNotifHints();
      return;
    }
    Notification.requestPermission().then(function (perm) {
      toast(perm === 'granted' ? '已開啟網頁通知權限（頁面開啟期間有效）' : '未允許網頁通知，將改以站內氣泡提醒');
      if (typeof window.renderMailAccountsList === 'function') window.renderMailAccountsList();
      refreshAllNotifHints();
    }).catch(function () {
      toast('無法請求通知權限');
    });
  };

  /* 包裝開啟其他彈窗函式，避免與第 3 部分彈窗重疊 */
  ['openFeaturesModal', 'openSpotifySearchModal', 'openMailAccountsModal', 'openWakeShortcutModal'].forEach(function (fnName) {
    var orig = window[fnName];
    if (typeof orig === 'function' && !orig.__kashinP3Wrapped) {
      var wrapped = function () {
        closePart3Modals();
        return orig.apply(this, arguments);
      };
      wrapped.__kashinP3Wrapped = true;
      window[fnName] = wrapped;
    }
  });

  /* 包裝 executeQuickCommand：直接接通 4 個新快捷鍵 */
  var origExecQuick = window.executeQuickCommand;
  window.executeQuickCommand = async function (cmdType) {
    if (cmdType === 'alarm') { closeOtherAppModals(); window.openAlarmModal(); return; }
    if (cmdType === 'calendar_add') { closeOtherAppModals(); window.openCalendarAddModal(); return; }
    if (cmdType === 'weather_alert') { closeOtherAppModals(); window.openWeatherAlertModal(); return; }
    if (cmdType === 'places_tree') { closeOtherAppModals(); window.openPlacesTreeModal(); return; }
    closePart3Modals();
    if (typeof origExecQuick === 'function') return origExecQuick.apply(this, arguments);
  };

  /* =====================================================================
     1. 鬧鐘設定與管理（#alarm-modal）
     ===================================================================== */
  var REPEAT_LABEL_MAP = {
    daily: '每天',
    weekdays: '平日（週一～五）',
    weekends: '週末（週六、日）',
    once: '單次提醒'
  };

  function isAndroidDevice() {
    return /Android/i.test(navigator.userAgent || '');
  }

  function buildAlarmIcsContent(alarm) {
    var time = formatTimeHHMM(alarm.time) || '07:00';
    var parts = time.split(':');
    var hh = parseInt(parts[0], 10);
    var mm = parseInt(parts[1], 10);
    var now = new Date();
    var target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0);
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
    var end = new Date(target.getTime() + 5 * 60000);

    var dtStart = target.getFullYear() + pad2(target.getMonth() + 1) + pad2(target.getDate())
      + 'T' + pad2(target.getHours()) + pad2(target.getMinutes()) + '00';
    var dtEnd = end.getFullYear() + pad2(end.getMonth() + 1) + pad2(end.getDate())
      + 'T' + pad2(end.getHours()) + pad2(end.getMinutes()) + '00';

    var summary = alarm.label ? ('鬧鐘：' + alarm.label) : ('Kashin 鬧鐘 ' + time);
    var lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Kashin Assistant//v1267//ZH',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      'UID:kashin-alarm-' + (alarm.id || Date.now()) + '@kashin.local',
      'DTSTAMP:' + formatIcsUtcStamp(now),
      'DTSTART:' + dtStart,
      'DTEND:' + dtEnd,
      'SUMMARY:' + icsEscape(summary)
    ];
    if (alarm.repeat === 'daily') lines.push('RRULE:FREQ=DAILY');
    else if (alarm.repeat === 'weekdays') lines.push('RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR');
    else if (alarm.repeat === 'weekends') lines.push('RRULE:FREQ=WEEKLY;BYDAY=SA,SU');
    lines.push(
      'BEGIN:VALARM',
      'TRIGGER:PT0S',
      'ACTION:DISPLAY',
      'DESCRIPTION:' + icsEscape(summary),
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    );
    return lines.join('\r\n') + '\r\n';
  }

  function launchSystemAlarmIntent(timeStr, label) {
    var time = formatTimeHHMM(timeStr) || '07:00';
    var parts = time.split(':');
    var h = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10);
    var msg = String(label || 'Kashin 鬧鐘').trim();

    if (isAndroidDevice()) {
      var intentUrl = 'intent:#Intent;action=android.intent.action.SET_ALARM'
        + ';i.android.intent.extra.alarm.HOUR=' + h
        + ';i.android.intent.extra.alarm.MINUTES=' + m
        + ';S.android.intent.extra.alarm.MESSAGE=' + encodeURIComponent(msg)
        + ';B.android.intent.extra.alarm.SKIP_UI=false;end;';
      window.location.href = intentUrl;
      toast('正在喚起 Android 系統時鐘預填 ' + time + '...');
      return;
    }
    var downloaded = downloadTextFile('kashin-alarm-' + time.replace(':', '') + '.ics', buildAlarmIcsContent({
      id: Date.now(), time: time, label: msg, repeat: 'daily'
    }), 'text/calendar;charset=utf-8');
    if (downloaded) {
      toast('此裝置不支援 Android 時鐘 intent，已改為下載 ' + time + ' 鬧鐘 .ics 檔');
    }
  }

  window.testAlarmChime = function () {
    try {
      var AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        toast('此瀏覽器不支援 Web Audio 提示音');
        return;
      }
      var ctx = new AudioCtx();
      if (ctx.state === 'suspended') ctx.resume();
      var notes = [880, 1175, 880, 1175, 1318];
      var now = ctx.currentTime;
      notes.forEach(function (freq, idx) {
        var osc = ctx.createOscillator();
        var gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + idx * 0.2);
        gain.gain.setValueAtTime(0.0001, now + idx * 0.2);
        gain.gain.exponentialRampToValueAtTime(0.22, now + idx * 0.2 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.2 + 0.17);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + idx * 0.2);
        osc.stop(now + idx * 0.2 + 0.19);
      });
      setTimeout(function () { if (ctx && ctx.close) ctx.close().catch(function () {}); }, 1600);
      toast('已播放鬧鐘測試提示音');
    } catch (e) {
      toast('無法播放提示音：請先點擊畫面互動後再試');
    }
  };

  function ensureAlarmModalDelegation() {
    var modal = document.getElementById('alarm-modal');
    if (!modal || modal.__kashinAlarmBound) return;
    modal.__kashinAlarmBound = true;
    modal.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-alarm-action]') : null;
      if (!btn) return;
      ensurePart3State();
      var action = btn.getAttribute('data-alarm-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      var alarms = state.extraVaultFields.alarms;
      if (isNaN(idx) || idx < 0 || idx >= alarms.length) return;
      var item = alarms[idx];
      if (action === 'toggle') {
        item.enabled = !item.enabled;
        safePushCloudVault(false);
        renderAlarmList();
        toast(item.enabled ? ('已啟用 ' + item.time + ' 鬧鐘') : ('已停用 ' + item.time + ' 鬧鐘'));
      } else if (action === 'intent') {
        launchSystemAlarmIntent(item.time, item.label);
      } else if (action === 'ics') {
        if (downloadTextFile('kashin-alarm-' + item.time.replace(':', '') + '.ics', buildAlarmIcsContent(item), 'text/calendar;charset=utf-8')) {
          toast('已下載鬧鐘 .ics 檔，可匯入系統行事曆提醒');
        }
      } else if (action === 'remove') {
        alarms.splice(idx, 1);
        safePushCloudVault(false);
        renderAlarmList();
        toast('已刪除鬧鐘');
      }
    });
  }

  function renderAlarmList() {
    ensurePart3State();
    ensureAlarmModalDelegation();
    refreshAllNotifHints();
    var listEl = document.getElementById('alarm-list');
    if (!listEl) return;
    var alarms = state.extraVaultFields.alarms;
    if (alarms.length === 0) {
      listEl.innerHTML = '<div class="section-desc">尚未設定任何鬧鐘。新增後可在網頁開啟期間提醒，或一鍵喚起手機時鐘／下載 .ics。</div>';
      return;
    }
    listEl.innerHTML = alarms.map(function (a, i) {
      var chipCls = a.enabled ? 'is-on' : 'is-off';
      var chipText = a.enabled ? '啟用中' : '已停用';
      var repLabel = REPEAT_LABEL_MAP[a.repeat] || '每天';
      return '<div class="list-item-row">'
        + '<div class="list-item-info">'
        + '<div class="list-item-title">' + escapeHtml(a.time || '07:00') + ' — ' + escapeHtml(a.label || '鬧鐘提醒')
        + '<span class="p3-status-chip ' + chipCls + '">' + chipText + '</span></div>'
        + '<div class="list-item-sub">週期：' + escapeHtml(repLabel) + '</div>'
        + '</div>'
        + '<div class="inline-btn-group">'
        + '<button type="button" class="pill-btn compact-pill" data-alarm-action="toggle" data-idx="' + i + '">' + (a.enabled ? '停用' : '啟用') + '</button>'
        + '<button type="button" class="pill-btn compact-pill primary-btn" data-alarm-action="intent" data-idx="' + i + '">手機時鐘</button>'
        + '<button type="button" class="pill-btn compact-pill" data-alarm-action="ics" data-idx="' + i + '">.ics</button>'
        + '<button type="button" class="pill-btn compact-pill danger-btn" data-alarm-action="remove" data-idx="' + i + '">刪除</button>'
        + '</div></div>';
    }).join('');
  }

  window.openAlarmModal = function () {
    closeOtherAppModals();
    setModalVisible('alarm-modal', true);
    renderAlarmList();
  };

  window.closeAlarmModal = function (e) {
    if (e && e.target && e.target.id !== 'alarm-modal') return;
    setModalVisible('alarm-modal', false);
  };

  window.addAlarmFromModal = function () {
    ensurePart3State();
    var tEl = document.getElementById('alarm-time-input');
    var rEl = document.getElementById('alarm-repeat-select');
    var lEl = document.getElementById('alarm-label-input');
    var time = formatTimeHHMM(tEl ? tEl.value : '');
    if (!time) {
      toast('請輸入正確的鬧鐘時間（HH:MM）');
      return;
    }
    var repeat = (rEl && REPEAT_LABEL_MAP[rEl.value]) ? rEl.value : 'daily';
    var label = String(lEl ? lEl.value : '').trim().slice(0, 60) || '鬧鐘提醒';
    state.extraVaultFields.alarms.push({
      id: 'al_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      time: time,
      repeat: repeat,
      label: label,
      enabled: true,
      lastFiredKey: ''
    });
    state.extraVaultFields.alarms.sort(function (a, b) {
      return String(a.time || '').localeCompare(String(b.time || ''));
    });
    if (lEl) lEl.value = '';
    safePushCloudVault(false);
    renderAlarmList();
    toast('已儲存鬧鐘：' + time + '（' + REPEAT_LABEL_MAP[repeat] + '）');
  };

  window.launchAlarmIntentFromModal = function () {
    var tEl = document.getElementById('alarm-time-input');
    var lEl = document.getElementById('alarm-label-input');
    launchSystemAlarmIntent(tEl ? tEl.value : '07:00', lEl ? lEl.value : '鬧鐘提醒');
  };

  /* 供聊天室快捷指令「設定鬧鐘 07:30 起床」呼叫 */
  app.quickAddAlarmFromChat = function (timeStr, label, repeat) {
    ensurePart3State();
    var time = formatTimeHHMM(timeStr);
    if (!time) return false;
    var rep = REPEAT_LABEL_MAP[repeat] ? repeat : 'daily';
    var cleanLabel = String(label || '鬧鐘提醒').trim().slice(0, 60) || '鬧鐘提醒';
    state.extraVaultFields.alarms.push({
      id: 'al_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      time: time,
      repeat: rep,
      label: cleanLabel,
      enabled: true,
      lastFiredKey: ''
    });
    safePushCloudVault(false);
    renderAlarmList();
    return { time: time, label: cleanLabel, repeatLabel: REPEAT_LABEL_MAP[rep] };
  };

  /* =====================================================================
     2. 新增日曆行程（#calendar-add-modal）
     ===================================================================== */
  var CAL_REPEAT_LABELS = { none: '不重複', DAILY: '每天', WEEKLY: '每週', MONTHLY: '每月' };

  function readCalendarForm(requireTitle) {
    var titleEl = document.getElementById('cal-title-input');
    var dateEl = document.getElementById('cal-date-input');
    var repEl = document.getElementById('cal-repeat-select');
    var allDayEl = document.getElementById('cal-allday-check');
    var startEl = document.getElementById('cal-start-time');
    var endEl = document.getElementById('cal-end-time');
    var locEl = document.getElementById('cal-location-input');
    var descEl = document.getElementById('cal-desc-input');

    var title = String(titleEl ? titleEl.value : '').trim();
    if (requireTitle && !title) {
      toast('請先輸入行程標題');
      if (titleEl) titleEl.focus();
      return null;
    }
    var dateStr = String(dateEl ? dateEl.value : '').trim() || todayDateStr();
    var allDay = Boolean(allDayEl && allDayEl.checked);
    var startTime = formatTimeHHMM(startEl ? startEl.value : '') || '10:00';
    var endTime = formatTimeHHMM(endEl ? endEl.value : '') || '11:00';
    var repeat = (repEl && CAL_REPEAT_LABELS[repEl.value]) ? repEl.value : 'none';

    return {
      id: 'ev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      title: title || '未命名行程',
      date: dateStr,
      allDay: allDay,
      startTime: startTime,
      endTime: endTime,
      repeat: repeat,
      location: String(locEl ? locEl.value : '').trim(),
      desc: String(descEl ? descEl.value : '').trim(),
      createdAt: Date.now()
    };
  }

  function addDaysToYmd(dateStr, days) {
    var m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return todayDateStr();
    var d = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
    d.setDate(d.getDate() + days);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function buildGoogleCalendarUrl(ev) {
    var startYmd = ev.date.replace(/-/g, '');
    var datesParam = '';
    if (ev.allDay) {
      datesParam = startYmd + '/' + addDaysToYmd(ev.date, 1).replace(/-/g, '');
    } else {
      var sCompact = ev.startTime.replace(':', '') + '00';
      var endDate = (ev.endTime <= ev.startTime) ? addDaysToYmd(ev.date, 1) : ev.date;
      var eCompact = ev.endTime.replace(':', '') + '00';
      datesParam = startYmd + 'T' + sCompact + '/' + endDate.replace(/-/g, '') + 'T' + eCompact;
    }
    var url = 'https://calendar.google.com/calendar/render?action=TEMPLATE'
      + '&text=' + encodeURIComponent(ev.title)
      + '&dates=' + encodeURIComponent(datesParam);
    if (ev.location) url += '&location=' + encodeURIComponent(ev.location);
    if (ev.desc) url += '&details=' + encodeURIComponent(ev.desc);
    if (ev.repeat && ev.repeat !== 'none') url += '&recur=' + encodeURIComponent('RRULE:FREQ=' + ev.repeat);
    return url;
  }

  function buildCalendarEventIcs(ev) {
    var startYmd = ev.date.replace(/-/g, '');
    var lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Kashin Assistant//v1267//ZH',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      'UID:' + (ev.id || Date.now()) + '@kashin.local',
      'DTSTAMP:' + formatIcsUtcStamp(new Date())
    ];
    if (ev.allDay) {
      lines.push('DTSTART;VALUE=DATE:' + startYmd);
      lines.push('DTEND;VALUE=DATE:' + addDaysToYmd(ev.date, 1).replace(/-/g, ''));
    } else {
      var endDate = (ev.endTime <= ev.startTime) ? addDaysToYmd(ev.date, 1) : ev.date;
      lines.push('DTSTART:' + startYmd + 'T' + ev.startTime.replace(':', '') + '00');
      lines.push('DTEND:' + endDate.replace(/-/g, '') + 'T' + ev.endTime.replace(':', '') + '00');
    }
    lines.push('SUMMARY:' + icsEscape(ev.title));
    if (ev.location) lines.push('LOCATION:' + icsEscape(ev.location));
    if (ev.desc) lines.push('DESCRIPTION:' + icsEscape(ev.desc));
    if (ev.repeat && ev.repeat !== 'none') lines.push('RRULE:FREQ=' + ev.repeat);
    lines.push('END:VEVENT', 'END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  function upsertCalendarDraft(ev) {
    ensurePart3State();
    var arr = state.extraVaultFields.calendarDrafts;
    arr.unshift(ev);
    if (arr.length > MAX_CALENDAR_DRAFTS) arr.length = MAX_CALENDAR_DRAFTS;
    safePushCloudVault(false);
    renderCalendarDrafts();
  }

  function ensureCalendarModalDelegation() {
    var modal = document.getElementById('calendar-add-modal');
    if (!modal || modal.__kashinCalBound) return;
    modal.__kashinCalBound = true;
    modal.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cal-action]') : null;
      if (!btn) return;
      ensurePart3State();
      var action = btn.getAttribute('data-cal-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      var arr = state.extraVaultFields.calendarDrafts;
      if (isNaN(idx) || idx < 0 || idx >= arr.length) return;
      var item = arr[idx];
      if (action === 'gcal') {
        window.open(buildGoogleCalendarUrl(item), '_blank', 'noopener,noreferrer');
      } else if (action === 'ics') {
        var fname = ('kashin-event-' + (item.date || 'event') + '.ics');
        if (downloadTextFile(fname, buildCalendarEventIcs(item), 'text/calendar;charset=utf-8')) {
          toast('已下載 .ics 行事曆檔');
        }
      } else if (action === 'load') {
        var tEl = document.getElementById('cal-title-input');
        var dEl = document.getElementById('cal-date-input');
        var rEl = document.getElementById('cal-repeat-select');
        var aEl = document.getElementById('cal-allday-check');
        var sEl = document.getElementById('cal-start-time');
        var eEl = document.getElementById('cal-end-time');
        var lEl = document.getElementById('cal-location-input');
        var dsEl = document.getElementById('cal-desc-input');
        if (tEl) tEl.value = item.title || '';
        if (dEl) dEl.value = item.date || todayDateStr();
        if (rEl) rEl.value = item.repeat || 'none';
        if (aEl) aEl.checked = Boolean(item.allDay);
        if (sEl) sEl.value = item.startTime || '10:00';
        if (eEl) eEl.value = item.endTime || '11:00';
        if (lEl) lEl.value = item.location || '';
        if (dsEl) dsEl.value = item.desc || '';
        window.toggleCalendarAllDay();
        toast('已將草稿載回表單');
      } else if (action === 'remove') {
        arr.splice(idx, 1);
        safePushCloudVault(false);
        renderCalendarDrafts();
        toast('已刪除行程草稿');
      }
    });
  }

  function renderCalendarDrafts() {
    ensurePart3State();
    ensureCalendarModalDelegation();
    var listEl = document.getElementById('cal-drafts-list');
    if (!listEl) return;
    var arr = state.extraVaultFields.calendarDrafts;
    if (arr.length === 0) {
      listEl.innerHTML = '<div class="section-desc">尚無已儲存的行程草稿。</div>';
      return;
    }
    listEl.innerHTML = arr.map(function (ev, i) {
      var timeInfo = ev.allDay ? '全天' : (ev.startTime + '–' + ev.endTime);
      var repText = (ev.repeat && ev.repeat !== 'none') ? ('・' + (CAL_REPEAT_LABELS[ev.repeat] || ev.repeat)) : '';
      return '<div class="list-item-row">'
        + '<div class="list-item-info">'
        + '<div class="list-item-title">' + escapeHtml(ev.title) + '</div>'
        + '<div class="list-item-sub">' + escapeHtml(ev.date + ' ' + timeInfo + repText + (ev.location ? '・' + ev.location : '')) + '</div>'
        + '</div>'
        + '<div class="inline-btn-group">'
        + '<button type="button" class="pill-btn compact-pill primary-btn" data-cal-action="gcal" data-idx="' + i + '">Google 日曆</button>'
        + '<button type="button" class="pill-btn compact-pill" data-cal-action="ics" data-idx="' + i + '">.ics</button>'
        + '<button type="button" class="pill-btn compact-pill" data-cal-action="load" data-idx="' + i + '">載入</button>'
        + '<button type="button" class="pill-btn compact-pill danger-btn" data-cal-action="remove" data-idx="' + i + '">刪除</button>'
        + '</div></div>';
    }).join('');
  }

  window.toggleCalendarAllDay = function () {
    var chk = document.getElementById('cal-allday-check');
    var row = document.getElementById('cal-time-row');
    if (!row) return;
    row.style.display = (chk && chk.checked) ? 'none' : '';
  };

  window.openCalendarAddModal = function () {
    closeOtherAppModals();
    var dateEl = document.getElementById('cal-date-input');
    if (dateEl && !dateEl.value) dateEl.value = todayDateStr();
    window.toggleCalendarAllDay();
    setModalVisible('calendar-add-modal', true);
    renderCalendarDrafts();
  };

  window.closeCalendarAddModal = function (e) {
    if (e && e.target && e.target.id !== 'calendar-add-modal') return;
    setModalVisible('calendar-add-modal', false);
  };

  window.openGoogleCalendarFromModal = function () {
    var ev = readCalendarForm(true);
    if (!ev) return;
    upsertCalendarDraft(ev);
    var url = buildGoogleCalendarUrl(ev);
    window.open(url, '_blank', 'noopener,noreferrer');
    toast('已開啟 Google 日曆新增頁面（確認內容後按儲存即可）');
  };

  window.downloadCalendarIcsFromModal = function () {
    var ev = readCalendarForm(true);
    if (!ev) return;
    upsertCalendarDraft(ev);
    var safeDate = ev.date || 'event';
    if (downloadTextFile('kashin-event-' + safeDate + '.ics', buildCalendarEventIcs(ev), 'text/calendar;charset=utf-8')) {
      toast('已儲存草稿並下載 .ics 檔');
    }
  };

  window.saveCalendarDraftAndLog = function () {
    var ev = readCalendarForm(true);
    if (!ev) return;
    upsertCalendarDraft(ev);
    var gcalUrl = buildGoogleCalendarUrl(ev);
    var timeInfo = ev.allDay ? '全天行程' : (ev.startTime + ' ～ ' + ev.endTime);
    var summary = '【已建立行程草稿】\n'
      + '• 標題：' + ev.title + '\n'
      + '• 日期：' + ev.date + '（' + timeInfo + '）'
      + (ev.repeat !== 'none' ? ('\n• 重複：' + (CAL_REPEAT_LABELS[ev.repeat] || ev.repeat)) : '')
      + (ev.location ? ('\n• 地點：' + ev.location) : '')
      + (ev.desc ? ('\n• 備註：' + ev.desc) : '');
    safeAddChatMessage('新增日曆行程：' + ev.title, summary, [
      { label: '📅 開啟 Google 日曆確認新增', url: gcalUrl, isPrimary: true }
    ]);
    setModalVisible('calendar-add-modal', false);
    toast('已儲存行程草稿並記錄到對話');
  };

  /* =====================================================================
     3. 天氣通知排程（#weather-alert-modal）
     ===================================================================== */
  function weatherCodeToTextP3(code) {
    var map = {
      0: '晴朗無雲', 1: '大致晴朗', 2: '局部多雲', 3: '陰天',
      45: '有霧', 48: '濃霧', 51: '毛毛雨', 53: '中度毛毛雨', 55: '密集毛毛雨',
      56: '輕微凍毛毛雨', 57: '密集凍毛毛雨', 61: '小雨', 63: '中雨', 65: '大雨',
      66: '輕微凍雨', 67: '強凍雨', 71: '小雪', 73: '中雪', 75: '大雪', 77: '雪粒',
      80: '短暫陣雨', 81: '陣雨', 82: '強陣雨', 85: '短暫小雪陣', 86: '短暫大雪陣',
      95: '雷陣雨', 96: '雷陣雨伴隨冰雹', 99: '雷陣雨伴隨強冰雹'
    };
    return map[code] || ('天氣代碼 ' + code);
  }

  function getBrowserGpsCoords() {
    return new Promise(function (resolve) {
      if (!navigator.geolocation) { resolve(null); return; }
      navigator.geolocation.getCurrentPosition(
        function (pos) {
          resolve({
            lat: pos.coords.latitude,
            lon: pos.coords.longitude,
            label: '目前裝置 GPS 位置'
          });
        },
        function () { resolve(null); },
        { enableHighAccuracy: false, timeout: 6000, maximumAge: 180000 }
      );
    });
  }

  async function resolveCoordsForWeather(cityQuery) {
    var q = String(cityQuery || '').trim();
    if (q) {
      if (typeof app.findSavedPlaceByName === 'function') {
        var sp = app.findSavedPlaceByName(q);
        if (sp) {
          var sLat = parseNumericCoord(sp.lat);
          var sLon = parseNumericCoord(sp.lng !== undefined ? sp.lng : sp.lon);
          if (sLat !== null && sLon !== null) {
            return { lat: sLat, lon: sLon, label: sp.name + (sp.address ? '（' + sp.address + '）' : '') };
          }
          if (sp.address) q = sp.address;
        }
      }
      try {
        var geoUrl = 'https://geocoding-api.open-meteo.com/v1/search?count=1&language=zh&format=json&name=' + encodeURIComponent(q);
        var gResp = await fetchWithTimeout(geoUrl, {}, 7000);
        if (gResp && gResp.ok) {
          var gJson = await gResp.json();
          if (gJson && Array.isArray(gJson.results) && gJson.results.length > 0) {
            var r0 = gJson.results[0];
            return {
              lat: r0.latitude,
              lon: r0.longitude,
              label: [r0.name, r0.admin1, r0.country].filter(Boolean).join(' ')
            };
          }
        }
      } catch (e) {}
      try {
        var nUrl = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(q);
        var nResp = await fetchWithTimeout(nUrl, { headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' } }, 7000);
        if (nResp && nResp.ok) {
          var nArr = await nResp.json();
          if (Array.isArray(nArr) && nArr.length > 0) {
            return { lat: parseFloat(nArr[0].lat), lon: parseFloat(nArr[0].lon), label: q };
          }
        }
      } catch (e) {}
      return null;
    }

    var gps = await getBrowserGpsCoords();
    if (gps) return gps;
    if (typeof app.findSavedPlaceByName === 'function') {
      var home = app.findSavedPlaceByName('住家');
      if (home) {
        var hLat = parseNumericCoord(home.lat);
        var hLon = parseNumericCoord(home.lng !== undefined ? home.lng : home.lon);
        if (hLat !== null && hLon !== null) {
          return { lat: hLat, lon: hLon, label: '住家（未取得 GPS，改用住家座標）' };
        }
        if (home.address) return resolveCoordsForWeather(home.address);
      }
    }
    return null;
  }

  async function fetchWeatherSnapshot(cityQuery) {
    var coords = await resolveCoordsForWeather(cityQuery);
    if (!coords) throw new Error('無法定位查詢地點（請輸入城市名稱、開啟 GPS 或先設定「住家」）');
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + coords.lat + '&longitude=' + coords.lon
      + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation_probability,weather_code,wind_speed_10m'
      + '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto';
    var resp = await fetchWithTimeout(url, {}, 9000);
    if (!resp || !resp.ok) throw new Error('氣象 API 暫時無法連線');
    var data = await resp.json();
    if (!data || !data.current) throw new Error('氣象回傳格式異常');
    var c = data.current;
    var d = data.daily || {};
    var maxT = (Array.isArray(d.temperature_2m_max) && d.temperature_2m_max[0] != null) ? d.temperature_2m_max[0] : '-';
    var minT = (Array.isArray(d.temperature_2m_min) && d.temperature_2m_min[0] != null) ? d.temperature_2m_min[0] : '-';
    var rainProb = (Array.isArray(d.precipitation_probability_max) && d.precipitation_probability_max[0] != null)
      ? d.precipitation_probability_max[0] : (c.precipitation_probability != null ? c.precipitation_probability : 0);
    var desc = weatherCodeToTextP3(c.weather_code);
    return {
      label: coords.label,
      desc: desc,
      temp: c.temperature_2m,
      apparent: c.apparent_temperature,
      minT: minT,
      maxT: maxT,
      rainProb: Number(rainProb || 0),
      humidity: c.relative_humidity_2m,
      wind: c.wind_speed_10m,
      shortText: coords.label + '：' + desc + '，' + c.temperature_2m + '°C（高低 ' + minT + '~' + maxT + '°C），降雨機率 ' + rainProb + '%',
      fullText: '【天氣通知查詢結果】\n'
        + '• 查詢地點：' + coords.label
        + '\n• 目前天氣：' + desc
        + '\n• 目前氣溫：' + c.temperature_2m + '°C（體感 ' + c.apparent_temperature + '°C）'
        + '\n• 今日高低溫：' + minT + '°C ～ ' + maxT + '°C'
        + '\n• 降雨機率：' + rainProb + '%'
        + '\n• 濕度：' + c.relative_humidity_2m + '%｜風速：' + c.wind_speed_10m + ' km/h'
    };
  }

  function buildWeatherAlertIcs(wa) {
    var time = formatTimeHHMM(wa.time) || '08:00';
    var parts = time.split(':');
    var now = new Date();
    var target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), parseInt(parts[0], 10), parseInt(parts[1], 10), 0);
    if (target.getTime() <= now.getTime()) target.setDate(target.getDate() + 1);
    var end = new Date(target.getTime() + 5 * 60000);
    var summary = '查看天氣：' + (wa.city || '目前位置') + (wa.minRain > 0 ? ('（降雨門檻≥' + wa.minRain + '%）') : '');
    var dtS = target.getFullYear() + pad2(target.getMonth() + 1) + pad2(target.getDate()) + 'T' + pad2(target.getHours()) + pad2(target.getMinutes()) + '00';
    var dtE = end.getFullYear() + pad2(end.getMonth() + 1) + pad2(end.getDate()) + 'T' + pad2(end.getHours()) + pad2(end.getMinutes()) + '00';
    return [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Kashin Assistant//v1267//ZH',
      'BEGIN:VEVENT',
      'UID:kashin-wa-' + (wa.id || Date.now()) + '@kashin.local',
      'DTSTAMP:' + formatIcsUtcStamp(now),
      'DTSTART:' + dtS,
      'DTEND:' + dtE,
      'RRULE:FREQ=DAILY',
      'SUMMARY:' + icsEscape(summary),
      'BEGIN:VALARM',
      'TRIGGER:PT0S',
      'ACTION:DISPLAY',
      'DESCRIPTION:' + icsEscape(summary),
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ].join('\r\n') + '\r\n';
  }

  function ensureWeatherModalDelegation() {
    var modal = document.getElementById('weather-alert-modal');
    if (!modal || modal.__kashinWaBound) return;
    modal.__kashinWaBound = true;
    modal.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-wa-action]') : null;
      if (!btn) return;
      ensurePart3State();
      var action = btn.getAttribute('data-wa-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      var arr = state.extraVaultFields.weatherAlerts;
      if (isNaN(idx) || idx < 0 || idx >= arr.length) return;
      var item = arr[idx];
      if (action === 'toggle') {
        item.enabled = !item.enabled;
        safePushCloudVault(false);
        renderWeatherAlertsList();
        toast(item.enabled ? '已啟用天氣通知排程' : '已停用天氣通知排程');
      } else if (action === 'test') {
        toast('正在查詢 ' + (item.city || '目前位置') + ' 天氣...');
        fetchWeatherSnapshot(item.city).then(function (snap) {
          toast('【天氣】' + snap.shortText);
          safeAddChatMessage('', snap.fullText);
        }).catch(function (err) {
          toast(err && err.message ? err.message : '查詢失敗');
        });
      } else if (action === 'ics') {
        if (downloadTextFile('kashin-weather-' + item.time.replace(':', '') + '.ics', buildWeatherAlertIcs(item), 'text/calendar;charset=utf-8')) {
          toast('已下載每日天氣提醒 .ics 檔');
        }
      } else if (action === 'remove') {
        arr.splice(idx, 1);
        safePushCloudVault(false);
        renderWeatherAlertsList();
        toast('已刪除天氣通知排程');
      }
    });
  }

  function renderWeatherAlertsList() {
    ensurePart3State();
    ensureWeatherModalDelegation();
    refreshAllNotifHints();
    var listEl = document.getElementById('weather-alert-list');
    if (!listEl) return;
    var arr = state.extraVaultFields.weatherAlerts;
    if (arr.length === 0) {
      listEl.innerHTML = '<div class="section-desc">尚未設定每日天氣通知排程。</div>';
      return;
    }
    listEl.innerHTML = arr.map(function (w, i) {
      var chipCls = w.enabled ? 'is-on' : 'is-off';
      var thresholdText = Number(w.minRain || 0) > 0 ? ('僅降雨 ≥ ' + w.minRain + '% 時通知') : '每次皆提醒';
      return '<div class="list-item-row">'
        + '<div class="list-item-info">'
        + '<div class="list-item-title">每日 ' + escapeHtml(w.time || '08:00') + ' — ' + escapeHtml(w.city || 'GPS／住家')
        + '<span class="p3-status-chip ' + chipCls + '">' + (w.enabled ? '啟用中' : '已停用') + '</span></div>'
        + '<div class="list-item-sub">' + escapeHtml(thresholdText) + '</div>'
        + '</div>'
        + '<div class="inline-btn-group">'
        + '<button type="button" class="pill-btn compact-pill" data-wa-action="toggle" data-idx="' + i + '">' + (w.enabled ? '停用' : '啟用') + '</button>'
        + '<button type="button" class="pill-btn compact-pill primary-btn" data-wa-action="test" data-idx="' + i + '">立即測</button>'
        + '<button type="button" class="pill-btn compact-pill" data-wa-action="ics" data-idx="' + i + '">.ics</button>'
        + '<button type="button" class="pill-btn compact-pill danger-btn" data-wa-action="remove" data-idx="' + i + '">刪除</button>'
        + '</div></div>';
    }).join('');
  }

  window.openWeatherAlertModal = function () {
    closeOtherAppModals();
    setModalVisible('weather-alert-modal', true);
    renderWeatherAlertsList();
  };

  window.closeWeatherAlertModal = function (e) {
    if (e && e.target && e.target.id !== 'weather-alert-modal') return;
    setModalVisible('weather-alert-modal', false);
  };

  window.addWeatherAlertFromModal = function () {
    ensurePart3State();
    var tEl = document.getElementById('weather-alert-time');
    var rEl = document.getElementById('weather-alert-rain-select');
    var cEl = document.getElementById('weather-alert-city');
    var time = formatTimeHHMM(tEl ? tEl.value : '');
    if (!time) {
      toast('請輸入正確的提醒時間（HH:MM）');
      return;
    }
    var minRain = parseInt(rEl ? rEl.value : '0', 10) || 0;
    var city = String(cEl ? cEl.value : '').trim().slice(0, 80);
    state.extraVaultFields.weatherAlerts.push({
      id: 'wa_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      time: time,
      minRain: minRain,
      city: city,
      enabled: true,
      lastFiredDate: ''
    });
    if (cEl) cEl.value = '';
    safePushCloudVault(false);
    renderWeatherAlertsList();
    toast('已新增每日 ' + time + ' 天氣通知排程（' + (city || 'GPS／住家') + '）');
  };

  window.testWeatherAlertNow = async function () {
    var cEl = document.getElementById('weather-alert-city');
    var city = String(cEl ? cEl.value : '').trim();
    toast('正在透過 Open-Meteo 查詢天氣...');
    try {
      var snap = await fetchWeatherSnapshot(city);
      toast('【即時天氣】' + snap.shortText);
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification('Kashin 天氣提醒', { body: snap.shortText }); } catch (e) {}
      }
      safeAddChatMessage('查詢天氣通知：' + (city || '目前位置'), snap.fullText);
    } catch (err) {
      toast(err && err.message ? err.message : '查詢天氣失敗');
    }
  };

  /* 供聊天室快捷指令「設定天氣通知 08:00 台北」呼叫 */
  app.quickAddWeatherAlertFromChat = function (timeStr, cityStr, minRain) {
    ensurePart3State();
    var time = formatTimeHHMM(timeStr);
    if (!time) return false;
    var city = String(cityStr || '').trim().slice(0, 80);
    var threshold = parseInt(minRain, 10) || 0;
    state.extraVaultFields.weatherAlerts.push({
      id: 'wa_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      time: time,
      minRain: threshold,
      city: city,
      enabled: true,
      lastFiredDate: ''
    });
    safePushCloudVault(false);
    renderWeatherAlertsList();
    return { time: time, city: city || 'GPS／住家', minRain: threshold };
  };

  /* 統一 30 秒排程檢查（鬧鐘 + 天氣通知） */
  function checkPart3SchedulesTick() {
    ensurePart3State();
    var now = new Date();
    var curTime = pad2(now.getHours()) + ':' + pad2(now.getMinutes());
    var curDate = todayDateStr();
    var day = now.getDay(); // 0=Sun, 6=Sat
    var fireKey = curDate + ' ' + curTime;
    var needPersist = false;

    /* 鬧鐘檢查 */
    var alarms = state.extraVaultFields.alarms;
    for (var i = 0; i < alarms.length; i++) {
      var a = alarms[i];
      if (!a || !a.enabled || a.time !== curTime || a.lastFiredKey === fireKey) continue;
      var dayMatch = (a.repeat === 'daily')
        || (a.repeat === 'once')
        || (a.repeat === 'weekdays' && day >= 1 && day <= 5)
        || (a.repeat === 'weekends' && (day === 0 || day === 6));
      if (!dayMatch) continue;
      a.lastFiredKey = fireKey;
      if (a.repeat === 'once') a.enabled = false;
      needPersist = true;
      var alMsg = '【鬧鐘】' + a.time + ' ' + (a.label || '時間到了');
      toast(alMsg);
      window.testAlarmChime();
      if ('Notification' in window && Notification.permission === 'granted') {
        try { new Notification('Kashin 鬧鐘提醒', { body: a.time + ' — ' + (a.label || '時間到了') }); } catch (e) {}
      }
      if (document.getElementById('alarm-modal') && !document.getElementById('alarm-modal').classList.contains('hidden')) {
        renderAlarmList();
      }
    }

    /* 天氣通知檢查 */
    var wAlerts = state.extraVaultFields.weatherAlerts;
    for (var j = 0; j < wAlerts.length; j++) {
      var w = wAlerts[j];
      if (!w || !w.enabled || w.time !== curTime || w.lastFiredDate === curDate) continue;
      w.lastFiredDate = curDate;
      needPersist = true;
      (function (waObj) {
        fetchWeatherSnapshot(waObj.city).then(function (snap) {
          if (snap.rainProb >= Number(waObj.minRain || 0)) {
            toast('【天氣通知】' + snap.shortText);
            if ('Notification' in window && Notification.permission === 'granted') {
              try { new Notification('Kashin 每日天氣通知', { body: snap.shortText }); } catch (e) {}
            }
          }
        }).catch(function () {});
      })(w);
    }

    if (needPersist) safePushCloudVault(false);
  }

  if (!window.__kashinPart3Timer) {
    window.__kashinPart3Timer = setInterval(checkPart3SchedulesTick, 30000);
  }

  /* =====================================================================
     4. 地圖收藏階層分類（洲 → 國家 → 縣市）與 Takeout 匯入（#places-tree-modal）
     ===================================================================== */
  var TW_CITIES = [
    '臺北市', '新北市', '桃園市', '臺中市', '臺南市', '高雄市',
    '基隆市', '新竹市', '新竹縣', '苗栗縣', '彰化縣', '南投縣',
    '雲林縣', '嘉義市', '嘉義縣', '屏東縣', '宜蘭縣', '花蓮縣',
    '臺東縣', '澎湖縣', '金門縣', '連江縣'
  ];

  var COUNTRY_CONTINENT_RULES = [
    { re: /台灣|臺灣|\bTW\b|\bTaiwan\b/i, continent: '亞洲', country: '台灣' },
    { re: /日本|\bJP\b|\bJapan\b|東京|大阪|京都|福岡|札幌|沖繩|名古屋|神戶|橫濱|Tokyo|Osaka|Kyoto|Fukuoka|Sapporo|Okinawa/i, continent: '亞洲', country: '日本' },
    { re: /韓國|南韓|\bKR\b|\bKorea\b|首爾|釜山|濟州|Seoul|Busan|Jeju/i, continent: '亞洲', country: '韓國' },
    { re: /香港|\bHK\b|Hong Kong/i, continent: '亞洲', country: '香港' },
    { re: /澳門|\bMO\b|Macau|Macao/i, continent: '亞洲', country: '澳門' },
    { re: /中國|大陸|\bCN\b|\bChina\b|上海|北京|廣州|深圳|成都|杭州|廈門|Shanghai|Beijing/i, continent: '亞洲', country: '中國' },
    { re: /泰國|\bTH\b|Thailand|曼谷|清邁|普吉|Bangkok|Chiang Mai/i, continent: '亞洲', country: '泰國' },
    { re: /新加坡|\bSG\b|Singapore/i, continent: '亞洲', country: '新加坡' },
    { re: /馬來西亞|\bMY\b|Malaysia|吉隆坡|檳城|Kuala Lumpur/i, continent: '亞洲', country: '馬來西亞' },
    { re: /越南|\bVN\b|Vietnam|河內|胡志明|峴港|Hanoi|Ho Chi Minh/i, continent: '亞洲', country: '越南' },
    { re: /菲律賓|\bPH\b|Philippines|馬尼拉|宿霧|Manila|Cebu/i, continent: '亞洲', country: '菲律賓' },
    { re: /印尼|印度尼西亞|\bID\b|Indonesia|峇里島|雅加達|Bali|Jakarta/i, continent: '亞洲', country: '印尼' },
    { re: /美國|\bUS\b|\bUSA\b|United States|紐約|洛杉磯|舊金山|西雅圖|芝加哥|波士頓|New York|Los Angeles|San Francisco|Seattle/i, continent: '北美洲', country: '美國' },
    { re: /加拿大|\bCA\b|Canada|溫哥華|多倫多|Vancouver|Toronto/i, continent: '北美洲', country: '加拿大' },
    { re: /英國|\bGB\b|\bUK\b|United Kingdom|倫敦|愛丁堡|London|Edinburgh/i, continent: '歐洲', country: '英國' },
    { re: /法國|\bFR\b|France|巴黎|里昂|Paris|Lyon/i, continent: '歐洲', country: '法國' },
    { re: /德國|\bDE\b|Germany|柏林|慕尼黑|法蘭克福|Berlin|Munich|Frankfurt/i, continent: '歐洲', country: '德國' },
    { re: /義大利|意大利|\bIT\b|Italy|羅馬|米蘭|威尼斯|佛羅倫斯|Rome|Milan|Venice|Florence/i, continent: '歐洲', country: '義大利' },
    { re: /西班牙|\bES\b|Spain|馬德里|巴塞隆納|Madrid|Barcelona/i, continent: '歐洲', country: '西班牙' },
    { re: /荷蘭|\bNL\b|Netherlands|阿姆斯特丹|Amsterdam/i, continent: '歐洲', country: '荷蘭' },
    { re: /瑞士|\bCH\b|Switzerland|蘇黎世|日內瓦|Zurich|Geneva/i, continent: '歐洲', country: '瑞士' },
    { re: /奧地利|\bAT\b|Austria|維也納|Vienna/i, continent: '歐洲', country: '奧地利' },
    { re: /澳洲|澳大利亞|\bAU\b|Australia|雪梨|墨爾本|布里斯本|Sydney|Melbourne|Brisbane/i, continent: '大洋洲', country: '澳洲' },
    { re: /紐西蘭|\bNZ\b|New Zealand|奧克蘭|皇后鎮|Auckland|Queenstown/i, continent: '大洋洲', country: '紐西蘭' },
    { re: /巴西|\bBR\b|Brazil|里約|聖保羅/i, continent: '南美洲', country: '巴西' },
    { re: /阿根廷|\bAR\b|Argentina|布宜諾斯艾利斯/i, continent: '南美洲', country: '阿根廷' },
    { re: /埃及|\bEG\b|Egypt|開羅|Cairo/i, continent: '非洲', country: '埃及' },
    { re: /南非|\bZA\b|South Africa|開普敦|Cape Town/i, continent: '非洲', country: '南非' }
  ];

  var ISO_TO_CONTINENT = {
    TW: ['亞洲', '台灣'], JP: ['亞洲', '日本'], KR: ['亞洲', '韓國'],
    CN: ['亞洲', '中國'], HK: ['亞洲', '香港'], MO: ['亞洲', '澳門'],
    TH: ['亞洲', '泰國'], SG: ['亞洲', '新加坡'], MY: ['亞洲', '馬來西亞'],
    VN: ['亞洲', '越南'], PH: ['亞洲', '菲律賓'], ID: ['亞洲', '印尼'],
    IN: ['亞洲', '印度'], AE: ['亞洲', '阿聯酋'], TR: ['亞洲', '土耳其'],
    US: ['北美洲', '美國'], CA: ['北美洲', '加拿大'], MX: ['北美洲', '墨西哥'],
    GB: ['歐洲', '英國'], UK: ['歐洲', '英國'], FR: ['歐洲', '法國'],
    DE: ['歐洲', '德國'], IT: ['歐洲', '義大利'], ES: ['歐洲', '西班牙'],
    PT: ['歐洲', '葡萄牙'], NL: ['歐洲', '荷蘭'], BE: ['歐洲', '比利時'],
    CH: ['歐洲', '瑞士'], AT: ['歐洲', '奧地利'], CZ: ['歐洲', '捷克'],
    NO: ['歐洲', '挪威'], SE: ['歐洲', '瑞典'], FI: ['歐洲', '芬蘭'],
    DK: ['歐洲', '丹麥'], IS: ['歐洲', '冰島'], GR: ['歐洲', '希臘'],
    AU: ['大洋洲', '澳洲'], NZ: ['大洋洲', '紐西蘭'],
    BR: ['南美洲', '巴西'], AR: ['南美洲', '阿根廷'], CL: ['南美洲', '智利'],
    PE: ['南美洲', '秘魯'], EG: ['非洲', '埃及'], ZA: ['非洲', '南非'],
    MA: ['非洲', '摩洛哥'], KE: ['非洲', '肯亞']
  };

  function normalizeTwCity(raw) {
    return String(raw || '').replace(/台([北中南東])/g, '臺$1');
  }

  function classifyPlaceOffline(place) {
    var text = normalizeTwCity([place.address || '', place.name || '', place.category || ''].join(' '));
    var continent = String(place.continent || '').trim();
    var country = String(place.country || '').trim();
    var city = normalizeTwCity(String(place.city || '').trim());

    /* 先檢查台灣 22 縣市 */
    if (!city) {
      for (var i = 0; i < TW_CITIES.length; i++) {
        if (text.indexOf(TW_CITIES[i]) !== -1) {
          city = TW_CITIES[i];
          if (!country) country = '台灣';
          if (!continent) continent = '亞洲';
          break;
        }
      }
    }

    /* 比對 ISO 國家代碼 */
    if (place.countryCode && ISO_TO_CONTINENT[String(place.countryCode).toUpperCase()]) {
      var iso = ISO_TO_CONTINENT[String(place.countryCode).toUpperCase()];
      if (!continent) continent = iso[0];
      if (!country) country = iso[1];
    }

    /* 比對國家／知名城市關鍵字 */
    if (!continent || !country) {
      for (var r = 0; r < COUNTRY_CONTINENT_RULES.length; r++) {
        if (COUNTRY_CONTINENT_RULES[r].re.test(text)) {
          if (!continent) continent = COUNTRY_CONTINENT_RULES[r].continent;
          if (!country) country = COUNTRY_CONTINENT_RULES[r].country;
          break;
        }
      }
    }

    /* 台灣常見座標範圍判斷 */
    var lat = parseNumericCoord(place.lat);
    var lng = parseNumericCoord(place.lng !== undefined ? place.lng : place.lon);
    if ((!continent || !country) && lat !== null && lng !== null) {
      if (lat >= 21.8 && lat <= 25.4 && lng >= 119.3 && lng <= 122.1) {
        if (!continent) continent = '亞洲';
        if (!country) country = '台灣';
      }
    }

    /* 嘗試從日本/美國/海外文字抓城市 */
    if (!city && country === '日本') {
      var jpMatch = text.match(/(東京都?|大阪府|京都府|北海道|福岡縣|福岡市|沖繩縣|那霸市|名古屋市|神戶市|橫濱市|札幌市|Tokyo|Osaka|Kyoto|Fukuoka|Sapporo|Okinawa)/i);
      if (jpMatch) city = jpMatch[1];
    }
    if (!city && country === '韓國') {
      var krMatch = text.match(/(首爾|釜山|濟州|仁川|大邱|Seoul|Busan|Jeju)/i);
      if (krMatch) city = krMatch[1];
    }

    return {
      continent: continent || '未分類',
      country: country || '未分類',
      city: city || '未分類'
    };
  }

  function extractLatLngFromMapsUrl(rawUrl) {
    var s = String(rawUrl || '');
    var mAt = s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/);
    if (mAt) return { lat: parseFloat(mAt[1]), lng: parseFloat(mAt[2]) };
    var mQ = s.match(/[?&](?:q|query|ll)=(-?\d+\.\d+)(?:%2C|,)(-?\d+\.\d+)/i);
    if (mQ) return { lat: parseFloat(mQ[1]), lng: parseFloat(mQ[2]) };
    return { lat: null, lng: null };
  }

  function parseCsvRows(text) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var s = String(text || '').replace(/^\uFEFF/, '');
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (inQuotes) {
        if (ch === '"' && s[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') inQuotes = false;
        else field += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ',') { row.push(field.trim()); field = ''; }
        else if (ch === '\n' || ch === '\r') {
          if (ch === '\r' && s[i + 1] === '\n') i++;
          row.push(field.trim());
          if (row.some(function (c) { return c !== ''; })) rows.push(row);
          row = [];
          field = '';
        } else field += ch;
      }
    }
    row.push(field.trim());
    if (row.some(function (c) { return c !== ''; })) rows.push(row);
    return rows;
  }

  function parseImportedPlacesFile(filename, content) {
    var lower = String(filename || '').toLowerCase();
    var out = [];

    if (lower.endsWith('.json') || lower.endsWith('.geojson')) {
      var parsed = JSON.parse(content);
      var features = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.features) ? parsed.features : []);
      features.forEach(function (f) {
        if (!f) return;
        var props = f.properties || f;
        var loc = props.Location || props.location || {};
        var name = String(props.Title || props.title || props.name || loc['Business Name'] || '').trim();
        var address = String(loc.Address || loc.address || props.address || props.formatted_address || '').trim();
        var url = String(props['Google Maps URL'] || props.url || '').trim();
        var lat = null, lng = null;
        if (f.geometry && Array.isArray(f.geometry.coordinates) && f.geometry.coordinates.length >= 2) {
          var c0 = parseNumericCoord(f.geometry.coordinates[0]);
          var c1 = parseNumericCoord(f.geometry.coordinates[1]);
          if (c0 !== null && c1 !== null && (c0 !== 0 || c1 !== 0)) { lng = c0; lat = c1; }
        }
        if ((lat === null || lng === null) && loc['Geo Coordinates']) {
          lat = parseNumericCoord(loc['Geo Coordinates'].Latitude);
          lng = parseNumericCoord(loc['Geo Coordinates'].Longitude);
        }
        if (lat === null || lng === null) {
          var ul = extractLatLngFromMapsUrl(url);
          lat = ul.lat; lng = ul.lng;
        }
        var cc = loc['Country Code'] || props.countryCode || '';
        if (name || address || (lat !== null && lng !== null)) {
          out.push({
            name: name || address || '未命名地點',
            address: address,
            lat: lat,
            lng: lng,
            countryCode: cc
          });
        }
      });
    } else if (lower.endsWith('.csv')) {
      var rows = parseCsvRows(content);
      if (rows.length >= 2) {
        var headers = rows[0].map(function (h) { return String(h || '').toLowerCase(); });
        var findCol = function (re) {
          for (var c = 0; c < headers.length; c++) if (re.test(headers[c])) return c;
          return -1;
        };
        var iName = findCol(/^(title|name|標題|名稱|地點)/);
        var iAddr = findCol(/^(address|地址)/);
        var iUrl = findCol(/^(url|link|連結|網址)/);
        var iLat = findCol(/^(lat|latitude|緯度)/);
        var iLng = findCol(/^(lng|lon|longitude|經度)/);
        var iNote = findCol(/^(note|comment|備註)/);
        for (var r = 1; r < rows.length; r++) {
          var cols = rows[r];
          var rName = iName >= 0 ? String(cols[iName] || '').trim() : String(cols[0] || '').trim();
          var rAddr = iAddr >= 0 ? String(cols[iAddr] || '').trim() : '';
          var rUrl = iUrl >= 0 ? String(cols[iUrl] || '').trim() : '';
          var rLat = iLat >= 0 ? parseNumericCoord(cols[iLat]) : null;
          var rLng = iLng >= 0 ? parseNumericCoord(cols[iLng]) : null;
          if (rLat === null || rLng === null) {
            var uCoord = extractLatLngFromMapsUrl(rUrl);
            rLat = uCoord.lat; rLng = uCoord.lng;
          }
          if (!rAddr && iNote >= 0 && cols[iNote]) rAddr = String(cols[iNote]).trim();
          if (rName || rAddr) {
            out.push({ name: rName || rAddr, address: rAddr, lat: rLat, lng: rLng });
          }
        }
      }
    } else if (lower.endsWith('.kml')) {
      var parser = new DOMParser();
      var doc = parser.parseFromString(content, 'text/xml');
      var placemarks = doc.getElementsByTagName('Placemark');
      for (var p = 0; p < placemarks.length; p++) {
        var pm = placemarks[p];
        var nEl = pm.getElementsByTagName('name')[0];
        var aEl = pm.getElementsByTagName('address')[0];
        var cEl = pm.getElementsByTagName('coordinates')[0];
        var pName = nEl ? String(nEl.textContent || '').trim() : '';
        var pAddr = aEl ? String(aEl.textContent || '').trim() : '';
        var pLat = null, pLng = null;
        if (cEl && cEl.textContent) {
          var cParts = cEl.textContent.trim().split(/[\s,]+/);
          if (cParts.length >= 2) {
            pLng = parseNumericCoord(cParts[0]);
            pLat = parseNumericCoord(cParts[1]);
          }
        }
        if (pName || pAddr || (pLat !== null && pLng !== null)) {
          out.push({ name: pName || pAddr || 'KML 地點', address: pAddr, lat: pLat, lng: pLng });
        }
      }
    }
    return out;
  }

  function buildPlaceDedupKey(p) {
    var nm = String(p.name || '').trim().toLowerCase();
    var addr = String(p.address || '').trim().toLowerCase();
    var lat = parseNumericCoord(p.lat);
    var lng = parseNumericCoord(p.lng !== undefined ? p.lng : p.lon);
    if (nm && addr) return 'na:' + nm + '|' + addr;
    if (lat !== null && lng !== null) return 'll:' + lat.toFixed(4) + ',' + lng.toFixed(4);
    return 'nm:' + nm;
  }

  function ensurePlacesModalDelegation() {
    var container = document.getElementById('places-tree-container');
    if (!container || container.__kashinPlacesBound) return;
    container.__kashinPlacesBound = true;
    container.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-place-action]') : null;
      if (!btn) return;
      ensurePart3State();
      var action = btn.getAttribute('data-place-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      if (isNaN(idx) || idx < 0 || idx >= state.savedPlaces.length) return;
      var p = state.savedPlaces[idx];
      if (action === 'edit') {
        openPlaceEditFormWithIndex(idx);
      } else if (action === 'delete') {
        if (window.confirm('確定刪除地點「' + (p.name || '未命名地點') + '」？')) {
          state.savedPlaces.splice(idx, 1);
          safePushCloudVault(false);
          renderPlacesTree(placesTreeFilterKw);
          toast('已刪除地點');
        }
      }
    });
  }

  function openPlaceEditFormWithIndex(idx) {
    ensurePart3State();
    var p = state.savedPlaces[idx] || {};
    var box = document.getElementById('places-edit-box');
    var titleEl = document.getElementById('places-edit-title');
    document.getElementById('place-edit-idx').value = String(idx);
    document.getElementById('place-edit-name').value = p.name || '';
    document.getElementById('place-edit-address').value = p.address || '';
    document.getElementById('place-edit-continent').value = p.continent || '';
    document.getElementById('place-edit-country').value = p.country || '';
    document.getElementById('place-edit-city').value = p.city || '';
    document.getElementById('place-edit-lat').value = (p.lat !== undefined && p.lat !== null) ? String(p.lat) : '';
    document.getElementById('place-edit-lng').value = (p.lng !== undefined && p.lng !== null) ? String(p.lng) : (p.lon !== undefined && p.lon !== null ? String(p.lon) : '');
    if (titleEl) titleEl.textContent = '編輯地點與分類：' + (p.name || '未命名');
    if (box) {
      box.classList.remove('hidden');
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function renderPlacesTree(filterKw) {
    ensurePart3State();
    ensurePlacesModalDelegation();
    placesTreeFilterKw = String(filterKw || '').trim();
    var kwLower = placesTreeFilterKw.toLowerCase();
    var container = document.getElementById('places-tree-container');
    var summaryEl = document.getElementById('places-summary-text');
    if (!container) return;

    var total = state.savedPlaces.length;
    var unclassified = 0;
    var tree = {};
    var matchedCount = 0;

    state.savedPlaces.forEach(function (p, origIdx) {
      if (!p) return;
      var cont = String(p.continent || '').trim() || '未分類';
      var ctry = String(p.country || '').trim() || '未分類';
      var city = normalizeTwCity(String(p.city || '').trim()) || '未分類';
      if (cont === '未分類' || ctry === '未分類' || city === '未分類') unclassified++;

      if (kwLower) {
        var hay = [p.name, p.address, cont, ctry, city, p.category].join(' ').toLowerCase();
        if (hay.indexOf(kwLower) === -1) return;
      }
      matchedCount++;
      if (!tree[cont]) tree[cont] = { count: 0, countries: {} };
      tree[cont].count++;
      if (!tree[cont].countries[ctry]) tree[cont].countries[ctry] = { count: 0, cities: {} };
      tree[cont].countries[ctry].count++;
      if (!tree[cont].countries[ctry].cities[city]) tree[cont].countries[ctry].cities[city] = [];
      tree[cont].countries[ctry].cities[city].push({ place: p, origIdx: origIdx });
    });

    if (summaryEl) {
      summaryEl.textContent = '共 ' + total + ' 筆收藏地點'
        + (unclassified > 0 ? ('（其中 ' + unclassified + ' 筆待分類，可按「離線自動分類」或「座標線上補齊」）') : '（已全部分類完成）')
        + (kwLower ? ('・篩選顯示 ' + matchedCount + ' 筆') : '');
    }

    if (matchedCount === 0) {
      container.innerHTML = '<div class="section-desc" style="margin-top:8px;">'
        + (total === 0 ? '目前尚無地圖收藏。可點「新增地點」或「匯入 Takeout 檔」。' : '找不到符合關鍵字的地點。')
        + '</div>';
      return;
    }

    var shouldOpen = Boolean(kwLower) || matchedCount <= 25;
    var contKeys = Object.keys(tree).sort(function (a, b) {
      if (a === '未分類') return 1;
      if (b === '未分類') return -1;
      return a.localeCompare(b, 'zh-Hant');
    });

    var html = '';
    contKeys.forEach(function (cont) {
      var contObj = tree[cont];
      html += '<details class="p3-tree-details"' + (shouldOpen ? ' open' : '') + '>'
        + '<summary class="p3-tree-summary"><span class="p3-tree-title-wrap">' + escapeHtml(cont) + '</span>'
        + '<span class="count-chip">' + contObj.count + '</span></summary>';

      var ctryKeys = Object.keys(contObj.countries).sort(function (a, b) {
        if (a === '未分類') return 1;
        if (b === '未分類') return -1;
        return a.localeCompare(b, 'zh-Hant');
      });

      ctryKeys.forEach(function (ctry) {
        var ctryObj = contObj.countries[ctry];
        html += '<details class="p3-tree-details"' + (shouldOpen ? ' open' : '') + '>'
          + '<summary class="p3-tree-summary"><span class="p3-tree-title-wrap">' + escapeHtml(ctry) + '</span>'
          + '<span class="count-chip">' + ctryObj.count + '</span></summary>';

        var cityKeys = Object.keys(ctryObj.cities).sort(function (a, b) {
          if (a === '未分類') return 1;
          if (b === '未分類') return -1;
          return a.localeCompare(b, 'zh-Hant');
        });

        cityKeys.forEach(function (city) {
          var items = ctryObj.cities[city];
          html += '<details class="p3-tree-details"' + (shouldOpen ? ' open' : '') + '>'
            + '<summary class="p3-tree-summary"><span class="p3-tree-title-wrap">' + escapeHtml(city) + '</span>'
            + '<span class="count-chip">' + items.length + '</span></summary>';

          items.forEach(function (entry) {
            var p = entry.place;
            var destQuery = p.address || ((p.lat != null && p.lng != null) ? (p.lat + ',' + p.lng) : (p.name || ''));
            var mapsUrl = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(destQuery) + '&travelmode=driving';
            html += '<div class="p3-place-row">'
              + '<div class="p3-place-info">'
              + '<div class="p3-place-name">' + escapeHtml(p.name || '未命名地點') + '</div>'
              + (p.address ? '<div class="p3-place-addr">' + escapeHtml(p.address) + '</div>' : '')
              + '</div>'
              + '<div class="inline-btn-group">'
              + '<a class="pill-btn compact-pill primary-btn" href="' + escapeAttr(mapsUrl) + '" target="_blank" rel="noopener noreferrer">導航</a>'
              + '<button type="button" class="pill-btn compact-pill" data-place-action="edit" data-idx="' + entry.origIdx + '">編輯</button>'
              + '<button type="button" class="pill-btn compact-pill danger-btn" data-place-action="delete" data-idx="' + entry.origIdx + '">刪</button>'
              + '</div></div>';
          });
          html += '</details>';
        });
        html += '</details>';
      });
      html += '</details>';
    });
    container.innerHTML = html;
  }

  window.openPlacesTreeModal = function () {
    closeOtherAppModals();
    setModalVisible('places-tree-modal', true);
    var searchEl = document.getElementById('places-tree-search');
    renderPlacesTree(searchEl ? searchEl.value : '');
  };

  window.closePlacesTreeModal = function (e) {
    if (e && e.target && e.target.id !== 'places-tree-modal') return;
    setModalVisible('places-tree-modal', false);
  };

  window.filterPlacesTree = function (val) {
    renderPlacesTree(val);
  };

  window.autoClassifySavedPlaces = function () {
    ensurePart3State();
    var updated = 0;
    state.savedPlaces.forEach(function (p) {
      if (!p) return;
      var cls = classifyPlaceOffline(p);
      var changed = false;
      if ((!p.continent || p.continent === '未分類') && cls.continent !== '未分類') { p.continent = cls.continent; changed = true; }
      if ((!p.country || p.country === '未分類') && cls.country !== '未分類') { p.country = cls.country; changed = true; }
      if ((!p.city || p.city === '未分類') && cls.city !== '未分類') { p.city = cls.city; changed = true; }
      if (changed) updated++;
    });
    if (updated > 0) safePushCloudVault(false);
    renderPlacesTree(placesTreeFilterKw);
    toast(updated > 0 ? ('已離線自動補齊 ' + updated + ' 筆地點分類') : '目前沒有可由文字自動辨識的新分類（有座標者可點「座標線上補齊」）');
  };

  window.onlineReverseGeocodeUnclassified = async function () {
    ensurePart3State();
    var targets = [];
    for (var i = 0; i < state.savedPlaces.length; i++) {
      var p = state.savedPlaces[i];
      if (!p) continue;
      var missing = (!p.continent || p.continent === '未分類' || !p.country || p.country === '未分類' || !p.city || p.city === '未分類');
      var lat = parseNumericCoord(p.lat);
      var lng = parseNumericCoord(p.lng !== undefined ? p.lng : p.lon);
      if (missing && lat !== null && lng !== null) {
        targets.push({ place: p, lat: lat, lng: lng });
      }
    }
    if (targets.length === 0) {
      toast('沒有具備經緯度且待補齊分類的地點');
      return;
    }
    var batch = targets.slice(0, 10);
    var summaryEl = document.getElementById('places-summary-text');
    var done = 0;

    for (var b = 0; b < batch.length; b++) {
      var t = batch[b];
      if (summaryEl) summaryEl.textContent = '正在透過 Nominatim 補齊座標分類（' + (b + 1) + '/' + batch.length + '）...';
      try {
        var url = 'https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=10&accept-language=zh-TW&lat=' + t.lat + '&lon=' + t.lng;
        var resp = await fetchWithTimeout(url, { headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' } }, 8000);
        if (resp && resp.ok) {
          var json = await resp.json();
          var addr = json && json.address ? json.address : {};
          var cc = String(addr.country_code || '').toUpperCase();
          var iso = ISO_TO_CONTINENT[cc];
          var resolvedCountry = addr.country || (iso ? iso[1] : '');
          var resolvedContinent = iso ? iso[0] : '';
          var resolvedCity = normalizeTwCity(addr.city || addr.county || addr.state || addr.town || '');
          if (resolvedContinent) t.place.continent = resolvedContinent;
          if (resolvedCountry) t.place.country = resolvedCountry;
          if (resolvedCity) t.place.city = resolvedCity;
          if (!t.place.address && json.display_name) t.place.address = json.display_name;
          done++;
        }
      } catch (e) {}
      if (b < batch.length - 1) {
        await new Promise(function (r) { setTimeout(r, 1100); });
      }
    }
    if (done > 0) safePushCloudVault(false);
    renderPlacesTree(placesTreeFilterKw);
    toast('已線上補齊 ' + done + ' / ' + batch.length + ' 筆' + (targets.length > 10 ? '（單批上限 10 筆，可再點一次繼續）' : ''));
  };

  window.triggerPlacesImport = function () {
    var input = document.getElementById('places-import-input');
    if (input) {
      input.value = '';
      input.click();
    }
  };

  window.handlePlacesImportFile = function (event) {
    var file = event && event.target && event.target.files ? event.target.files[0] : null;
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        ensurePart3State();
        var imported = parseImportedPlacesFile(file.name, String(reader.result || ''));
        if (imported.length === 0) {
          toast('檔案中沒有解析到有效的地點資料');
          return;
        }
        var existingKeys = {};
        state.savedPlaces.forEach(function (ep) {
          if (ep) existingKeys[buildPlaceDedupKey(ep)] = true;
        });
        var added = 0;
        imported.forEach(function (np) {
          var key = buildPlaceDedupKey(np);
          if (existingKeys[key]) return;
          existingKeys[key] = true;
          var cls = classifyPlaceOffline(np);
          state.savedPlaces.push({
            name: np.name,
            address: np.address || '',
            lat: np.lat,
            lng: np.lng,
            continent: cls.continent,
            country: cls.country,
            city: cls.city,
            category: 'Takeout 匯入'
          });
          added++;
        });
        safePushCloudVault(false);
        renderPlacesTree(placesTreeFilterKw);
        toast('已匯入 ' + added + ' 筆新地點（略過 ' + (imported.length - added) + ' 筆重複資料）');
      } catch (e) {
        toast('解析檔案失敗：' + String(e && e.message ? e.message : e));
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  window.openNewPlaceEditForm = function () {
    document.getElementById('place-edit-idx').value = '-1';
    document.getElementById('place-edit-name').value = '';
    document.getElementById('place-edit-address').value = '';
    document.getElementById('place-edit-continent').value = '';
    document.getElementById('place-edit-country').value = '';
    document.getElementById('place-edit-city').value = '';
    document.getElementById('place-edit-lat').value = '';
    document.getElementById('place-edit-lng').value = '';
    var titleEl = document.getElementById('places-edit-title');
    if (titleEl) titleEl.textContent = '新增地點與分類';
    var box = document.getElementById('places-edit-box');
    if (box) {
      box.classList.remove('hidden');
      box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  window.cancelEditPlace = function () {
    var box = document.getElementById('places-edit-box');
    if (box) box.classList.add('hidden');
  };

  window.savePlaceFromModal = function () {
    ensurePart3State();
    var idx = parseInt(document.getElementById('place-edit-idx').value, 10);
    var name = String(document.getElementById('place-edit-name').value || '').trim();
    if (!name) {
      toast('請輸入地點名稱');
      return;
    }
    var address = String(document.getElementById('place-edit-address').value || '').trim();
    var continent = String(document.getElementById('place-edit-continent').value || '').trim();
    var country = String(document.getElementById('place-edit-country').value || '').trim();
    var city = normalizeTwCity(String(document.getElementById('place-edit-city').value || '').trim());
    var latRaw = String(document.getElementById('place-edit-lat').value || '').trim();
    var lngRaw = String(document.getElementById('place-edit-lng').value || '').trim();
    var lat = latRaw ? parseNumericCoord(latRaw) : null;
    var lng = lngRaw ? parseNumericCoord(lngRaw) : null;
    if ((latRaw && (lat === null || lat < -90 || lat > 90)) || (lngRaw && (lng === null || lng < -180 || lng > 180))) {
      toast('經緯度格式錯誤（緯度 -90~90、經度 -180~180）');
      return;
    }
    var draft = { name: name, address: address, continent: continent, country: country, city: city, lat: lat, lng: lng };
    if (!continent || !country || !city) {
      var auto = classifyPlaceOffline(draft);
      if (!continent) continent = auto.continent;
      if (!country) country = auto.country;
      if (!city) city = auto.city;
    }

    if (!isNaN(idx) && idx >= 0 && idx < state.savedPlaces.length) {
      var target = state.savedPlaces[idx];
      target.name = name;
      target.address = address;
      target.continent = continent;
      target.country = country;
      target.city = city;
      target.lat = lat;
      target.lng = lng;
      toast('已更新地點「' + name + '」');
    } else {
      state.savedPlaces.push({
        name: name, address: address, continent: continent, country: country, city: city, lat: lat, lng: lng, category: '手動新增'
      });
      toast('已新增地點「' + name + '」');
    }
    safePushCloudVault(false);
    window.cancelEditPlace();
    renderPlacesTree(placesTreeFilterKw);
  };

  window.postPlacesTreeToChat = function () {
    ensurePart3State();
    if (state.savedPlaces.length === 0) {
      toast('目前尚無地圖收藏可輸出');
      return;
    }
    var grouped = {};
    var actions = [];
    state.savedPlaces.forEach(function (p) {
      if (!p) return;
      var path = (p.continent || '未分類') + ' ＞ ' + (p.country || '未分類') + ' ＞ ' + (normalizeTwCity(p.city || '') || '未分類');
      if (!grouped[path]) grouped[path] = [];
      grouped[path].push(p);
      if (actions.length < 4) {
        var dest = p.address || ((p.lat != null && p.lng != null) ? (p.lat + ',' + p.lng) : (p.name || ''));
        actions.push({
          label: '🧭 導航「' + (p.name || '地點') + '」',
          url: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(dest) + '&travelmode=driving',
          isPrimary: actions.length === 0
        });
      }
    });
    var lines = ['【地圖收藏階層分類（共 ' + state.savedPlaces.length + ' 筆）】'];
    Object.keys(grouped).sort().forEach(function (path) {
      lines.push('\n' + path + '（' + grouped[path].length + '）');
      grouped[path].forEach(function (p, i) {
        lines.push((i + 1) + '. ' + (p.name || '未命名地點') + (p.address ? '：' + p.address : ''));
      });
    });
    safeAddChatMessage('地圖依洲國家分類', lines.join('\n'), actions);
    setModalVisible('places-tree-modal', false);
  };
})();
