/* Kashin Assistant - Spotify 點歌、音訊試聽、GPS 路網導航與快捷指令（v1263） */
(function () {
  'use strict';

  var app = window.KashinApp;
  var state = app.state;
  var fetchWithTimeout = app.fetchWithTimeout;
  var normalizeUrl = app.normalizeUrl;
  var resolveActiveEmail = app.resolveActiveEmail;
  var SPOTIFY_PLAY_STORE_URL = app.SPOTIFY_PLAY_STORE_URL;

  function isHttpUrl(rawUrl) {
    var clean = String(rawUrl || '').trim();
    return /^https?:\/\//i.test(clean);
  }

  function safePushCloudVault(showFeedback) {
    if (typeof window.pushCloudVault === 'function') {
      window.pushCloudVault(Boolean(showFeedback));
    }
  }

  function safeCloseOverlays() {
    if (typeof window.closeFeaturesModal === 'function') window.closeFeaturesModal();
    if (typeof window.closeToolsDrawer === 'function') window.closeToolsDrawer();
  }

  /* =====================================================================
     Spotify 22 碼曲目 ID 平行反查與直接播放引擎
     ===================================================================== */
  function extractSpotifyEntity(rawUrl) {
    var clean = String(rawUrl || '').trim();
    var webMatch = clean.match(/open\.spotify\.com\/(?:intl-[a-z-]+\/)?(track|album|playlist|artist|show|episode)\/([a-zA-Z0-9]{10,})/i);
    if (webMatch) {
      return {
        type: webMatch[1].toLowerCase(),
        id: webMatch[2]
      };
    }
    var uriMatch = clean.match(/^spotify:(track|album|playlist|artist|show|episode):([a-zA-Z0-9]{10,})(?::play)?$/i);
    if (uriMatch) {
      return {
        type: uriMatch[1].toLowerCase(),
        id: uriMatch[2]
      };
    }
    return null;
  }

  function extractSpotifyIdFromOdesli(oData) {
    if (!oData || typeof oData !== 'object') return null;
    var spNode = oData.linksByPlatform && oData.linksByPlatform.spotify;
    if (spNode) {
      var ent = extractSpotifyEntity(spNode.url || spNode.nativeAppUriMobile || spNode.nativeAppUriDesktop || '');
      if (ent) return ent;
    }
    if (oData.entitiesByUniqueId && typeof oData.entitiesByUniqueId === 'object') {
      var keys = Object.keys(oData.entitiesByUniqueId);
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        if (/^SPOTIFY_(SONG|ALBUM|PLAYLIST)::/i.test(k)) {
          var rawId = k.split('::')[1] || '';
          if (/^[a-zA-Z0-9]{10,}$/.test(rawId)) {
            var t = /ALBUM/i.test(k) ? 'album' : (/PLAYLIST/i.test(k) ? 'playlist' : 'track');
            return { type: t, id: rawId };
          }
        }
      }
    }
    return null;
  }

  async function resolveSpotifyShortLink(rawUrl) {
    var clean = String(rawUrl || '').trim();
    if (!/spotify\.link\//i.test(clean)) return extractSpotifyEntity(clean);
    try {
      var api = 'https://api.song.link/v1-alpha.1/links?url=' + encodeURIComponent(clean);
      var resp = await fetchWithTimeout(api, {}, 3000);
      if (resp && resp.ok) {
        var data = await resp.json();
        return extractSpotifyIdFromOdesli(data);
      }
    } catch (e) {}
    return null;
  }

  async function resolveSpotifyTrackId(trackObj, timeoutMs) {
    if (!trackObj) return '';
    if (trackObj.spotifyTrackId) return trackObj.spotifyTrackId;

    var existingEntity = extractSpotifyEntity(trackObj.spotifyUrl);
    if (existingEntity && existingEntity.type === 'track') {
      trackObj.spotifyTrackId = existingEntity.id;
      return existingEntity.id;
    }

    if (!state.spotifyIdCache || typeof state.spotifyIdCache !== 'object') {
      state.spotifyIdCache = {};
    }
    var cacheKey = (String(trackObj.trackName || '') + '|' + String(trackObj.artistName || '')).toLowerCase();
    if (state.spotifyIdCache[cacheKey]) {
      trackObj.spotifyTrackId = state.spotifyIdCache[cacheKey];
      trackObj.spotifyUrl = 'https://open.spotify.com/track/' + trackObj.spotifyTrackId;
      return trackObj.spotifyTrackId;
    }

    var waitMs = timeoutMs || 2800;

    if (trackObj.itunesTrackId) {
      try {
        var idApiUrl = 'https://api.song.link/v1-alpha.1/links?platform=itunes&type=song&id=' + encodeURIComponent(String(trackObj.itunesTrackId));
        var resp1 = await fetchWithTimeout(idApiUrl, {}, waitMs);
        if (resp1 && resp1.ok) {
          var data1 = await resp1.json();
          var ent1 = extractSpotifyIdFromOdesli(data1);
          if (ent1 && ent1.type === 'track') {
            trackObj.spotifyTrackId = ent1.id;
            trackObj.spotifyUrl = 'https://open.spotify.com/track/' + ent1.id;
            state.spotifyIdCache[cacheKey] = ent1.id;
            return ent1.id;
          }
        }
      } catch (e) {}
    }

    if (trackObj.appleTrackUrl) {
      try {
        var cleanAppleUrl = String(trackObj.appleTrackUrl).split('&')[0];
        var urlApi = 'https://api.song.link/v1-alpha.1/links?url=' + encodeURIComponent(cleanAppleUrl);
        var resp2 = await fetchWithTimeout(urlApi, {}, waitMs);
        if (resp2 && resp2.ok) {
          var data2 = await resp2.json();
          var ent2 = extractSpotifyIdFromOdesli(data2);
          if (ent2 && ent2.type === 'track') {
            trackObj.spotifyTrackId = ent2.id;
            trackObj.spotifyUrl = 'https://open.spotify.com/track/' + ent2.id;
            state.spotifyIdCache[cacheKey] = ent2.id;
            return ent2.id;
          }
        }
      } catch (e) {}
    }

    return '';
  }

  function buildSpotifyDirectPlayPayloads(rawUrl, fallbackQuery, resolvedEntity) {
    var entity = resolvedEntity || extractSpotifyEntity(rawUrl);

    var primaryUri = '';
    var androidIntentUri = '';
    var webFallbackUrl = '';

    if (entity && (entity.type === 'track' || entity.type === 'playlist' || entity.type === 'album' || entity.type === 'episode')) {
      primaryUri = 'spotify:' + entity.type + ':' + entity.id + ':play';
      androidIntentUri = 'intent://' + entity.type + '/' + entity.id
        + '#Intent;scheme=spotify;package=com.spotify.music;'
        + 'S.browser_fallback_url=' + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end';
      webFallbackUrl = 'https://open.spotify.com/' + entity.type + '/' + entity.id;
    } else if (entity) {
      primaryUri = 'spotify:' + entity.type + ':' + entity.id;
      androidIntentUri = 'intent://' + entity.type + '/' + entity.id
        + '#Intent;scheme=spotify;package=com.spotify.music;'
        + 'S.browser_fallback_url=' + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end';
      webFallbackUrl = 'https://open.spotify.com/' + entity.type + '/' + entity.id;
    } else {
      var qText = String(fallbackQuery || '').trim();
      var encodedQ = encodeURIComponent(qText);
      primaryUri = 'spotify:search:' + encodedQ;
      androidIntentUri = 'intent://search/' + encodedQ
        + '#Intent;scheme=spotify;package=com.spotify.music;'
        + 'S.browser_fallback_url=' + encodeURIComponent(SPOTIFY_PLAY_STORE_URL) + ';end';
      webFallbackUrl = 'https://open.spotify.com/search/' + encodedQ;
    }

    return {
      entity: entity,
      primaryUri: primaryUri,
      androidIntentUri: androidIntentUri,
      webFallbackUrl: webFallbackUrl
    };
  }

  window.launchSpotifyAppOrPlayStore = async function (rawUrl, fallbackQuery, resolvedTrackId) {
    var resolvedEntity = resolvedTrackId
      ? { type: 'track', id: resolvedTrackId }
      : extractSpotifyEntity(rawUrl);

    if (!resolvedEntity && /spotify\.link\//i.test(String(rawUrl || ''))) {
      resolvedEntity = await resolveSpotifyShortLink(rawUrl);
    }

    var payloads = buildSpotifyDirectPlayPayloads(rawUrl, fallbackQuery, resolvedEntity);
    var ua = navigator.userAgent || '';
    var isAndroid = /Android/i.test(ua);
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
          window.showToast('未偵測到 Spotify App，正在前往 Google Play 下載...');
          window.location.href = SPOTIFY_PLAY_STORE_URL;
        }
      }, 2400);
    } else {
      window.location.href = payloads.primaryUri;

      storeTimer = setTimeout(function () {
        cleanupListeners();
        if (!appOpened && !document.hidden && payloads.webFallbackUrl) {
          window.showToast('未偵測到 Spotify 桌面/行動 App，已開啟網頁版...');
          window.open(payloads.webFallbackUrl, '_blank', 'noopener');
        }
      }, 1500);
    }
  };

  /* =====================================================================
     音訊試聽播放器狀態
     ===================================================================== */
  var previewAudio = null;
  var activePreviewKey = '';

  function stopActivePreview(shouldRender) {
    if (previewAudio) {
      try {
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
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    var msg = state.messages[msgIdx];
    var track = msg && Array.isArray(msg.tracks) ? msg.tracks[trackIdx] : null;
    if (!track || !track.previewUrl) {
      window.showToast('此首歌曲暫無試聽音檔，請直接點擊「播放」');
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

      previewAudio.onended = function () {
        activePreviewKey = '';
        previewAudio = null;
        window.renderChatMessages();
      };
      previewAudio.onerror = function () {
        activePreviewKey = '';
        previewAudio = null;
        window.renderChatMessages();
        window.showToast('試聽音檔載入失敗，請改點「播放」');
      };

      var playPromise = previewAudio.play();
      if (playPromise && typeof playPromise.then === 'function') {
        playPromise.then(function () {
          window.showToast('正在試聽：' + track.trackName + ' — ' + track.artistName);
        }).catch(function () {
          activePreviewKey = '';
          previewAudio = null;
          window.renderChatMessages();
          window.showToast('瀏覽器阻擋自動播放，請再點一次試聽');
        });
      }
    } catch (err) {
      activePreviewKey = '';
      window.showToast('無法播放試聽音檔');
    }
  };

  window.playSpotifyTrackDirect = async function (msgIdx, trackIdx, e) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    stopActivePreview(true);
    var msg = state.messages[msgIdx];
    var track = msg && Array.isArray(msg.tracks) ? msg.tracks[trackIdx] : null;
    if (!track) return;

    if (track.isPlaylist) {
      window.showToast('正在開啟 Spotify App 並直接播放歌單：' + track.trackName);
      window.launchSpotifyAppOrPlayStore(track.spotifyUrl, '', '');
      return;
    }

    var trackId = track.spotifyTrackId || '';
    if (!trackId) {
      window.showToast('正在取得 Spotify 曲目直撥連結...');
      trackId = await resolveSpotifyTrackId(track, 2800);
      if (trackId) window.renderChatMessages();
    }

    window.showToast('正在啟動 Spotify 直接播放：' + track.trackName + ' — ' + track.artistName);
    window.launchSpotifyAppOrPlayStore(track.spotifyUrl, track.trackName + ' ' + track.artistName, trackId);
  };

  /* =====================================================================
     真實 GPS 定位、收藏地點（「住家」）解析與防繞路真實路網演算引擎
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

  function findSavedPlaceByName(queryName) {
    var clean = String(queryName || '').trim().toLowerCase();
    if (!clean || !Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0) return null;
    for (var i = 0; i < state.savedPlaces.length; i++) {
      var p = state.savedPlaces[i];
      var pName = String(p.name || '').trim().toLowerCase();
      if (pName && (pName === clean || clean.indexOf(pName) !== -1 || pName.indexOf(clean) !== -1)) {
        return p;
      }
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
        function () {
          resolve(null);
        },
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
          query: savedMatch.address || (sLat + ',' + sLon)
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
          var url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1' + cc + '&q=' + encodeURIComponent(candidates[i]);
          var resp = await fetchWithTimeout(url, {
            headers: { 'Accept-Language': 'zh-TW,zh;q=0.9' }
          }, 6000);
          if (resp && resp.ok) {
            var arr = await resp.json();
            if (Array.isArray(arr) && arr.length > 0) {
              return {
                lat: parseFloat(arr[0].lat),
                lon: parseFloat(arr[0].lon),
                displayName: displayName,
                query: searchQuery
              };
            }
          }
        } catch (e) {}
      }
    }

    return {
      lat: null,
      lon: null,
      displayName: displayName,
      query: searchQuery
    };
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
    if (originQuery) {
      url += '&origin=' + encodeURIComponent(originQuery);
    }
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
    var picks = [
      Math.floor(coords.length * 0.25),
      Math.floor(coords.length * 0.5),
      Math.floor(coords.length * 0.75)
    ];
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
      window.showToast('請指定要前往的目的地');
      return;
    }

    state.lastRouteContext = {
      originText: cleanOrigin,
      destText: cleanDest,
      mode: travelMode
    };

    state.messages.push({
      role: 'user',
      content: userPromptLabel || ('我要去「' + cleanDest + '」'),
      timestamp: Date.now()
    });

    var replyIdx = state.messages.length;
    state.messages.push({
      role: 'assistant',
      content: '正在取得 GPS 定位與真實路網資料（目的地：' + cleanDest + '）...',
      timestamp: Date.now()
    });
    window.renderChatMessages();

    try {
      var originPoint = null;
      var originSourceType = '';
      var originSourceNote = '';

      if (!cleanOrigin || /^(?:目前位置|現在位置|gps|定位)$/i.test(cleanOrigin)) {
        var gps = await getAccurateCurrentCoords();
        if (gps) {
          originPoint = {
            lat: gps.lat,
            lon: gps.lon,
            displayName: gps.label,
            query: gps.query
          };
          originSourceType = 'gps';
          originSourceNote = '（已即時取得手機 GPS 座標）';
        } else {
          var homePlace = findSavedPlaceByName('住家') || (Array.isArray(state.savedPlaces) && state.savedPlaces.length > 0 ? state.savedPlaces[0] : null);
          if (homePlace) {
            originPoint = await geocodePlaceSmart(homePlace.name);
            originSourceType = 'saved_home_fallback';
            originSourceNote = '（尚未取得即時 GPS 定位，暫以已儲存「' + homePlace.name + '」估算）';
          } else {
            originPoint = {
              lat: 23.0206,
              lon: 120.2575,
              displayName: '臺南市永康區（預設基準點）',
              query: '臺南市永康區'
            };
            originSourceType = 'default_fallback';
            originSourceNote = '（尚未取得 GPS 定位且未設定「住家」，暫以臺南市永康區基準點估算）';
          }
        }
      } else {
        originPoint = await geocodePlaceSmart(cleanOrigin);
        originSourceType = 'explicit';
      }

      var destPoint = await geocodePlaceSmart(cleanDest);
      var gmapsMode = travelMode === 'walking' ? 'walking' : (travelMode === 'transit' ? 'transit' : 'driving');
      var useOriginInPrimaryUrl = (originSourceType === 'explicit' || originSourceType === 'gps');

      var straightKm = null;
      if (originPoint && destPoint && originPoint.lat !== null && originPoint.lon !== null && destPoint.lat !== null && destPoint.lon !== null) {
        straightKm = Number(haversineDistanceKm(originPoint.lat, originPoint.lon, destPoint.lat, destPoint.lon).toFixed(2));
      }

      var isSamePlace = (straightKm !== null && straightKm < 0.05) ||
        Boolean(originPoint && destPoint && originPoint.query && originPoint.query === destPoint.query);

      if (isSamePlace) {
        var gpsOnlyDirUrl = buildGoogleMapsDirectionUrl('', destPoint.query, gmapsMode, '');
        var sameMsg = '【尚未取得目前 GPS 定位（出發地與目的地相同）】\n'
          + '• 偵測狀況：目前出發地「' + originPoint.displayName + '」與目的地「' + destPoint.displayName + '」距離小於 50 公尺。\n'
          + '• 處理建議：尚未取得目前 GPS 定位（或出發地與目的地同為住家），請開啟手機／瀏覽器定位權限，或明確說出「從 ○○ 出發去 ' + cleanDest + '」。\n'
          + '• 下方按鈕未鎖定起點，點擊後將交由 Google Maps 使用手機原生 GPS 直接導航。';

        state.messages[replyIdx] = {
          role: 'assistant',
          content: sameMsg,
          routeActions: [
            { label: '🧭 開啟 Google Maps（手機 GPS 導航）', url: gpsOnlyDirUrl, isPrimary: true },
            { label: '🚆 大眾運輸／火車路線', url: buildGoogleMapsDirectionUrl('', destPoint.query, 'transit', ''), isPrimary: false }
          ],
          timestamp: Date.now()
        };
        window.renderChatMessages();
        safePushCloudVault(false);
        return;
      }

      var baseDirUrl = buildGoogleMapsDirectionUrl(
        useOriginInPrimaryUrl ? originPoint.query : '',
        destPoint.query,
        gmapsMode,
        ''
      );
      var navButtonLabel = useOriginInPrimaryUrl
        ? '🧭 開啟 Google Maps 導航'
        : '🧭 開啟 Google Maps（手機 GPS 導航）';

      if (travelMode === 'transit') {
        var transitMsg = '【大眾運輸／台鐵轉乘路線資訊】\n'
          + '• 出發位置：' + originPoint.displayName + originSourceNote + '\n'
          + '• 目的地：' + destPoint.displayName + '\n'
          + '• 建議搭乘方式：請點擊下方按鈕開啟 Google Maps 即時大眾運輸／台鐵班次與轉乘月台資訊（支援最近車站步行接駁與即時時刻表）。';

        state.messages[replyIdx] = {
          role: 'assistant',
          content: transitMsg,
          routeActions: [
            { label: '🚆 開啟 Google Maps 查火車/大眾運輸', url: baseDirUrl, isPrimary: true },
            { label: '🚗 改看開車最短路線', url: buildGoogleMapsDirectionUrl(useOriginInPrimaryUrl ? originPoint.query : '', destPoint.query, 'driving', ''), isPrimary: false }
          ],
          timestamp: Date.now()
        };
        window.renderChatMessages();
        safePushCloudVault(false);
        return;
      }

      var routeLines = [];
      var primaryNavUrl = baseDirUrl;

      if (originPoint.lat !== null && originPoint.lon !== null && destPoint.lat !== null && destPoint.lon !== null) {
        var osrmProfile = travelMode === 'walking' ? 'foot' : 'driving';
        var osrmUrl = 'https://router.project-osrm.org/route/v1/' + osrmProfile + '/'
          + originPoint.lon + ',' + originPoint.lat + ';'
          + destPoint.lon + ',' + destPoint.lat
          + '?overview=false&steps=true&alternatives=true';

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
              if (useOriginInPrimaryUrl && travelMode !== 'fastest') {
                var shortestWaypoints = extractWaypointsFromRoute(shortest);
                if (shortestWaypoints) {
                  primaryNavUrl = buildGoogleMapsDirectionUrl(originPoint.query, destPoint.query, gmapsMode, shortestWaypoints);
                }
              }
            }

            var selectedRoute = (travelMode === 'fastest') ? fastest : shortest;
            var steps = (selectedRoute.legs && selectedRoute.legs[0] && Array.isArray(selectedRoute.legs[0].steps))
              ? selectedRoute.legs[0].steps
              : [];
            var namedSteps = [];
            var lastRoad = '';
            for (var s = 0; s < steps.length; s++) {
              var st = steps[s];
              var roadName = String(st.name || '').trim();
              if (!roadName || roadName === lastRoad) continue;
              lastRoad = roadName;
              var turnText = formatManeuverTurn(st.maneuver);
              var stepKm = st.distance >= 1000 ? ((st.distance / 1000).toFixed(1) + ' 公里') : (Math.round(st.distance) + ' 公尺');
              namedSteps.push((namedSteps.length + 1) + '. ' + turnText + '進入「' + roadName + '」（約 ' + stepKm + '）');
              if (namedSteps.length >= 6) break;
            }

            if (namedSteps.length > 0) {
              routeLines.push('\n主要實際轉彎路名步驟：\n' + namedSteps.join('\n'));
            }
          }
        }
      }

      if (routeLines.length === 0) {
        routeLines.push('• 尚未取得即時路網距離與具體轉彎步驟（可能因座標未精準匹配或路網服務逾時），請點擊下方按鈕直接由 Google Maps 進行即時規劃。');
      }

      var modeTitle = travelMode === 'walking'
        ? '步行最短距離路線'
        : (travelMode === 'fastest' ? '開車最快抵達路線' : '開車最短距離路線');
      var finalRouteText = '【' + modeTitle + '規劃結果】\n'
        + '• 出發位置：' + originPoint.displayName + originSourceNote + '\n'
        + '• 目的地：' + destPoint.displayName + '\n'
        + routeLines.join('\n');

      state.messages[replyIdx] = {
        role: 'assistant',
        content: finalRouteText,
        routeActions: [
          { label: navButtonLabel, url: primaryNavUrl, isPrimary: true },
          { label: '🚆 改看搭火車/大眾運輸', url: buildGoogleMapsDirectionUrl(useOriginInPrimaryUrl ? originPoint.query : '', destPoint.query, 'transit', ''), isPrimary: false }
        ],
        timestamp: Date.now()
      };
    } catch (err) {
      state.messages[replyIdx] = {
        role: 'assistant',
        content: '路線演算發生連線異常：' + String(err && err.message ? err.message : err),
        timestamp: Date.now()
      };
    }

    window.renderChatMessages();
    safePushCloudVault(false);
  };

  /* =====================================================================
     Spotify 選歌點歌、已儲存歌單檢索與項目代號點播
     ===================================================================== */
  function isGenericPlaylistListQuery(kw) {
    var clean = String(kw || '').trim().toLowerCase();
    return !clean || /^(?:spotify\s*)?(?:我的)?(?:全部|所有)?(?:歌單|播放清單|playlists?)$/i.test(clean);
  }

  function getSavedSpotifyPlaylists(keyword) {
    var allSpotifyApps = (Array.isArray(state.boundApps) ? state.boundApps : []).filter(function (appItem) {
      if (!appItem || !appItem.url) return false;
      var combined = (String(appItem.name || '') + ' ' + String(appItem.label || '') + ' ' + String(appItem.url || '')).toLowerCase();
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
      var displayTitle = String(appItem.label || '').trim() || String(appItem.name || 'Spotify 歌單').trim();
      var appCategory = String(appItem.name || 'Spotify').trim();
      return {
        isPlaylist: true,
        trackName: displayTitle,
        artistName: appCategory + '（連結應用程式已儲存）',
        albumName: '',
        previewUrl: '',
        itunesTrackId: '',
        spotifyTrackId: '',
        spotifyUrl: normalizeUrl(appItem.url)
      };
    });
  }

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
      modal.style.display = 'none';
    }
  };

  window.submitSpotifyModalSearch = function () {
    var input = document.getElementById('spotify-query-input');
    var kw = input ? String(input.value || '').trim() : '';
    if (!kw) {
      window.showToast('請輸入歌名、藝人、專輯或歌單名稱');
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
    if (!cleanKw) {
      window.openSpotifySearchModal();
      return;
    }

    stopActivePreview(false);
    state.isSending = false;

    var playlistOnly = isGenericPlaylistListQuery(cleanKw);

    state.messages.push({
      role: 'user',
      content: playlistOnly ? '列出已儲存的 Spotify 歌單' : ('Spotify 點歌搜尋：' + cleanKw),
      timestamp: Date.now()
    });

    var replyIdx = state.messages.length;
    state.messages.push({
      role: 'assistant',
      content: playlistOnly
        ? '正在讀取「連結應用程式」儲存的 Spotify 歌單...'
        : ('正在搜尋「' + cleanKw + '」並解析 Spotify 22 碼曲目直撥連結...'),
      timestamp: Date.now()
    });
    window.renderChatMessages();

    if ((!Array.isArray(state.boundApps) || state.boundApps.length === 0) && resolveActiveEmail() && typeof window.pullCloudVaultAndRender === 'function') {
      try { await window.pullCloudVaultAndRender(false); } catch (e) {}
    }

    var savedPlaylists = getSavedSpotifyPlaylists(cleanKw);

    if (playlistOnly) {
      if (savedPlaylists.length === 0) {
        state.pendingSpotifyResults = [];
        state.messages[replyIdx] = {
          role: 'assistant',
          content: '【已儲存 Spotify 歌單清單】\n'
            + '目前在「連結應用程式」中尚未儲存任何 Spotify 歌單連結。\n\n'
            + '請點擊上方「連結應用程式」，輸入名稱「Spotify」、貼上歌單網址（https://open.spotify.com/playlist/...）並填寫備註標籤（例如：跑步歌單），儲存後即可在此直接搜尋並一鍵播放！',
          timestamp: Date.now()
        };
      } else {
        var indexedPlaylists = savedPlaylists.map(function (pl, idx) {
          pl.code = idx + 1;
          return pl;
        });
        state.pendingSpotifyResults = indexedPlaylists;
        state.messages[replyIdx] = {
          role: 'assistant',
          content: '【已儲存 Spotify 歌單（共 ' + indexedPlaylists.length + ' 組）】\n'
            + '點擊「▶ 播放歌單」或輸入項目代號（1 ~ ' + indexedPlaylists.length + '）開啟 Spotify App 並直接播放：',
          tracks: indexedPlaylists,
          timestamp: Date.now()
        };
        var inputEl = document.getElementById('input');
        if (inputEl) {
          inputEl.placeholder = '請輸入項目代號（1 ~ ' + indexedPlaylists.length + '）直接播放歌單...';
        }
      }
      window.renderChatMessages();
      safePushCloudVault(false);
      return;
    }

    try {
      var rawTracks = [];
      var twUrl = 'https://itunes.apple.com/search?term=' + encodeURIComponent(cleanKw) + '&media=music&entity=song&limit=12&country=TW';
      var twResp = await fetchWithTimeout(twUrl, {}, 10000);
      var twData = await twResp.json();
      if (twResp.ok && twData && Array.isArray(twData.results)) {
        rawTracks = rawTracks.concat(twData.results);
      }

      if (rawTracks.length < 4) {
        var usUrl = 'https://itunes.apple.com/search?term=' + encodeURIComponent(cleanKw) + '&media=music&entity=song&limit=8&country=US';
        var usResp = await fetchWithTimeout(usUrl, {}, 8000).catch(function () { return null; });
        if (usResp && usResp.ok) {
          var usData = await usResp.json();
          if (usData && Array.isArray(usData.results)) {
            rawTracks = rawTracks.concat(usData.results);
          }
        }
      }

      var seen = {};
      var uniqueSongs = [];
      var kwLower = cleanKw.toLowerCase();

      for (var i = 0; i < rawTracks.length; i++) {
        var item = rawTracks[i];
        if (!item || !item.trackName || !item.artistName) continue;
        var tName = String(item.trackName).trim();
        var aName = String(item.artistName).trim();
        var cName = String(item.collectionName || '').trim();
        var dedupKey = tName.toLowerCase() + '|' + aName.toLowerCase();
        if (seen[dedupKey]) continue;
        seen[dedupKey] = true;

        var score = 0;
        if (tName.toLowerCase() === kwLower) score += 100;
        else if (tName.toLowerCase().indexOf(kwLower) !== -1) score += 60;
        if (aName.toLowerCase().indexOf(kwLower) !== -1) score += 40;
        if (cName.toLowerCase().indexOf(kwLower) !== -1) score += 20;

        uniqueSongs.push({
          isPlaylist: false,
          trackName: tName,
          artistName: aName,
          albumName: cName,
          previewUrl: String(item.previewUrl || '').trim(),
          itunesTrackId: item.trackId ? String(item.trackId) : '',
          appleTrackUrl: String(item.trackViewUrl || '').trim(),
          spotifyTrackId: '',
          score: score,
          spotifyUrl: 'https://open.spotify.com/search/' + encodeURIComponent(tName + ' ' + aName)
        });
      }

      uniqueSongs.sort(function (a, b) { return b.score - a.score; });

      var combined = savedPlaylists.concat(uniqueSongs.slice(0, 8));
      var topResults = combined.slice(0, 10).map(function (entry, idx) {
        entry.code = idx + 1;
        return entry;
      });

      if (topResults.length === 0) {
        state.pendingSpotifyResults = [];
        state.messages[replyIdx] = {
          role: 'assistant',
          content: '【Spotify 搜尋結果：「' + cleanKw + '」】\n'
            + '未找到完全相符的歌單或曲目，已嘗試直接啟動 Spotify。',
          timestamp: Date.now()
        };
        window.launchSpotifyAppOrPlayStore('', cleanKw, '');
      } else {
        var resolveTasks = topResults.map(function (trItem) {
          if (trItem.isPlaylist) return Promise.resolve('');
          return resolveSpotifyTrackId(trItem, 3000);
        });
        await Promise.race([
          Promise.allSettled(resolveTasks),
          new Promise(function (resolve) { setTimeout(resolve, 3200); })
        ]);

        state.pendingSpotifyResults = topResults;
        var headerNote = savedPlaylists.length > 0
          ? '【Spotify 搜尋結果：「' + cleanKw + '」（含 ' + savedPlaylists.length + ' 組已儲存歌單）】\n'
          : '【Spotify 搜尋結果：「' + cleanKw + '」】\n';

        state.messages[replyIdx] = {
          role: 'assistant',
          content: headerNote
            + '點擊「播放」或輸入項目代號（1 ~ ' + topResults.length + '）即開啟 Spotify App 並直接開始播放：',
          tracks: topResults,
          timestamp: Date.now()
        };

        var mainInput = document.getElementById('input');
        if (mainInput) {
          mainInput.placeholder = '請輸入項目代號（1 ~ ' + topResults.length + '）直接播放...';
        }
      }
    } catch (err) {
      if (savedPlaylists.length > 0) {
        var fallbackPlaylists = savedPlaylists.map(function (pl, idx) {
          pl.code = idx + 1;
          return pl;
        });
        state.pendingSpotifyResults = fallbackPlaylists;
        state.messages[replyIdx] = {
          role: 'assistant',
          content: '【已為您找到符合「' + cleanKw + '」的已儲存歌單】\n'
            + '點擊「▶ 播放歌單」或輸入項目代號（1 ~ ' + fallbackPlaylists.length + '）開啟 Spotify App 並直接播放：',
          tracks: fallbackPlaylists,
          timestamp: Date.now()
        };
      } else {
        state.pendingSpotifyResults = [];
        state.messages[replyIdx] = {
          role: 'assistant',
          content: '搜尋歌曲時發生連線異常：' + String(err && err.message ? err.message : err)
            + '\n已為您直接啟動 Spotify。',
          timestamp: Date.now()
        };
        window.launchSpotifyAppOrPlayStore('', cleanKw, '');
      }
    }

    window.renderChatMessages();
    safePushCloudVault(false);
  };

  async function handleSpotifyCodeSelection(chosenNum, rawText) {
    stopActivePreview(false);
    var list = state.pendingSpotifyResults || [];
    state.messages.push({
      role: 'user',
      content: rawText,
      timestamp: Date.now()
    });

    var selected = null;
    for (var i = 0; i < list.length; i++) {
      if (list[i].code === chosenNum) {
        selected = list[i];
        break;
      }
    }

    if (!selected) {
      state.messages.push({
        role: 'assistant',
        content: '找不到項目代號「' + chosenNum + '」，請輸入 1 到 ' + list.length + ' 之間的代號。',
        timestamp: Date.now()
      });
      window.renderChatMessages();
      return;
    }

    var inputEl = document.getElementById('input');
    if (inputEl) {
      inputEl.placeholder = '輸入指令、歌名或「我的歌單」...';
    }

    if (selected.isPlaylist) {
      state.messages.push({
        role: 'assistant',
        content: '【已選擇項目代號 ' + selected.code + '，正在開啟 Spotify App 並直接播放歌單】\n'
          + '• 歌單名稱：' + selected.trackName + '\n'
          + '• 來源分類：' + selected.artistName + '\n'
          + '• 若為 Android 且未安裝 Spotify App，將自動前往 Google Play 下載頁面。',
        timestamp: Date.now()
      });
      window.renderChatMessages();
      safePushCloudVault(false);
      window.launchSpotifyAppOrPlayStore(selected.spotifyUrl, '', '');
    } else {
      var trackId = selected.spotifyTrackId || '';
      if (!trackId) {
        trackId = await resolveSpotifyTrackId(selected, 2800);
      }
      var albumLine = selected.albumName ? '\n• 收錄專輯：' + selected.albumName : '';
      state.messages.push({
        role: 'assistant',
        content: '【已選擇項目代號 ' + selected.code + '，正在啟動 Spotify App 直接播放】\n'
          + '• 歌曲名稱：' + selected.trackName + '\n'
          + '• 演唱藝人：' + selected.artistName
          + albumLine + '\n'
          + '• 若為 Android 且未安裝 Spotify App，將自動前往 Google Play 下載頁面。',
        timestamp: Date.now()
      });
      window.renderChatMessages();
      safePushCloudVault(false);
      window.launchSpotifyAppOrPlayStore(selected.spotifyUrl, selected.trackName + ' ' + selected.artistName, trackId);
    }
  }

  /* =====================================================================
     全功能中心「一鍵快捷指令」與「讀取地圖資料」原生執行引擎
     ===================================================================== */
  function weatherCodeToText(code) {
    var map = {
      0: '晴朗無雲', 1: '大致晴朗', 2: '局部多雲', 3: '陰天',
      45: '有霧', 48: '濃霧', 51: '毛毛雨', 53: '中度毛毛雨', 55: '密集毛毛雨',
      61: '小雨', 63: '中雨', 65: '大雨', 80: '短暫陣雨', 81: '陣雨', 82: '強陣雨',
      95: '雷陣雨', 96: '雷陣雨伴隨冰雹'
    };
    return map[code] || '多雲時晴';
  }

  async function runWeatherQuickCmd() {
    var gps = await getAccurateCurrentCoords();
    var coords = gps
      ? { lat: gps.lat, lon: gps.lon, label: gps.label }
      : { lat: 23.0206, lon: 120.2575, label: '臺南市永康區（預設座標）' };
    var url = 'https://api.open-meteo.com/v1/forecast?latitude=' + coords.lat
      + '&longitude=' + coords.lon
      + '&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation_probability,weather_code,wind_speed_10m'
      + '&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max'
      + '&timezone=auto';
    var resp = await fetchWithTimeout(url, {}, 10000);
    var data = await resp.json();
    if (!resp.ok || !data || !data.current) {
      throw new Error('氣象伺服器暫時無回應');
    }
    var c = data.current;
    var d = data.daily || {};
    var maxT = (Array.isArray(d.temperature_2m_max) && d.temperature_2m_max[0] != null) ? d.temperature_2m_max[0] : '-';
    var minT = (Array.isArray(d.temperature_2m_min) && d.temperature_2m_min[0] != null) ? d.temperature_2m_min[0] : '-';
    var maxRain = (Array.isArray(d.precipitation_probability_max) && d.precipitation_probability_max[0] != null)
      ? d.precipitation_probability_max[0]
      : (c.precipitation_probability != null ? c.precipitation_probability : 0);

    return '【即時天氣與降雨預報】\n'
      + '• 查詢位置：' + coords.label + '\n'
      + '• 目前天氣：' + weatherCodeToText(c.weather_code) + '\n'
      + '• 目前氣溫：' + c.temperature_2m + '°C（體感 ' + c.apparent_temperature + '°C）\n'
      + '• 今日高低溫：' + minT + '°C ～ ' + maxT + '°C\n'
      + '• 降雨機率：' + maxRain + '%\n'
      + '• 相對濕度：' + c.relative_humidity_2m + '%｜風速：' + c.wind_speed_10m + ' km/h';
  }

  async function runCalendarQuickCmd() {
    if ((!Array.isArray(state.boundApps) || state.boundApps.length === 0) && resolveActiveEmail() && typeof window.pullCloudVaultAndRender === 'function') {
      try { await window.pullCloudVaultAndRender(false); } catch (e) {}
    }

    var calendars = (Array.isArray(state.boundApps) ? state.boundApps : []).filter(function (a) {
      if (!a) return false;
      var str = (String(a.name || '') + ' ' + String(a.label || '') + ' ' + String(a.url || '')).toLowerCase();
      return str.indexOf('calendar') !== -1 || str.indexOf('日曆') !== -1 || str.indexOf('行事曆') !== -1 || str.indexOf('.ics') !== -1;
    });

    if (calendars.length === 0) {
      return {
        text: '【已綁定 Google 日曆清單】\n'
          + '目前尚未綁定任何 Google 日曆連結。\n\n'
          + '請點擊上方「連結應用程式」，將您的 Google 日曆網址（https://calendar.google.com/...）新增儲存後，即可在此一鍵開啟與讀取。',
        actions: [
          { label: '📅 開啟 Google 日曆', url: 'https://calendar.google.com', isPrimary: true }
        ]
      };
    }

    var lines = [];
    var actions = [];
    calendars.forEach(function (c, i) {
      var safeUrl = normalizeUrl(c.url);
      var displayName = (c.name || 'Google 日曆') + (c.label ? '（' + c.label + '）' : '');
      lines.push((i + 1) + '. ' + displayName + '\n   連結：' + safeUrl);
      if (actions.length < 4 && isHttpUrl(safeUrl)) {
        actions.push({
          label: '📅 開啟「' + (c.label || c.name || ('日曆 #' + (i + 1))) + '」',
          url: safeUrl,
          isPrimary: actions.length === 0
        });
      }
    });

    return {
      text: '【已綁定 Google 日曆清單（共 ' + calendars.length + ' 組）】\n'
        + lines.join('\n')
        + '\n\n點擊下方按鈕即可直接開啟對應日曆。',
      actions: actions
    };
  }

  async function runPlacesQuickCmd() {
    if ((!Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0) && resolveActiveEmail() && typeof window.pullCloudVaultAndRender === 'function') {
      try { await window.pullCloudVaultAndRender(false); } catch (e) {}
    }

    if (!Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0) {
      return {
        text: '【地圖資料與收藏清單】\n'
          + '目前帳號中尚未儲存任何地圖地點。\n\n'
          + '您可以直接輸入「把 住家 設為 臺南市永康區...」儲存常用地址，或點擊下方按鈕開啟 Google 地圖。',
        actions: [
          { label: '🗺 開啟 Google 地圖', url: 'https://www.google.com/maps', isPrimary: true }
        ]
      };
    }

    var grouped = {};
    var actions = [];
    state.savedPlaces.forEach(function (p) {
      var cat = String(p.category || p.tag || '常用地點').trim();
      if (!grouped[cat]) grouped[cat] = [];
      grouped[cat].push(p);
      if (actions.length < 4) {
        var destQ = encodeURIComponent(p.address || p.name || '');
        actions.push({
          label: '🧭 導航至「' + (p.name || '地點') + '」',
          url: 'https://www.google.com/maps/dir/?api=1&destination=' + destQ + '&travelmode=driving',
          isPrimary: actions.length === 0
        });
      }
    });

    var out = ['【已讀取地圖收藏資料（共 ' + state.savedPlaces.length + ' 筆）】'];
    Object.keys(grouped).forEach(function (cat) {
      out.push('\n分類：' + cat);
      grouped[cat].forEach(function (p, i) {
        out.push((i + 1) + '. ' + (p.name || '未命名地點') + (p.address ? '：' + p.address : ''));
      });
    });

    return {
      text: out.join('\n'),
      actions: actions
    };
  }

  var lastQuickCmdStamp = 0;

  window.executeQuickCommand = async function (cmdType) {
    var now = Date.now();
    if (now - lastQuickCmdStamp < 350) return;
    lastQuickCmdStamp = now;

    safeCloseOverlays();
    state.isSending = false;

    if (cmdType === 'spotify') {
      window.openSpotifySearchModal();
      return;
    }

    var labelMap = {
      weather: '查詢目前所在地的即時天氣與降雨機率',
      calendar: '讀取我所有已綁定 Google 日曆的近期行程',
      places: '讀取地圖資料與已收藏地點清單'
    };
    var userLabel = labelMap[cmdType] || String(cmdType || '');

    state.messages.push({
      role: 'user',
      content: userLabel,
      timestamp: Date.now()
    });

    var replyIdx = state.messages.length;
    state.messages.push({
      role: 'assistant',
      content: '正在讀取與執行中...',
      timestamp: Date.now()
    });
    window.renderChatMessages();

    try {
      if (cmdType === 'weather') {
        var wText = await runWeatherQuickCmd();
        state.messages[replyIdx] = { role: 'assistant', content: wText, timestamp: Date.now() };
      } else if (cmdType === 'calendar') {
        var cRes = await runCalendarQuickCmd();
        state.messages[replyIdx] = {
          role: 'assistant',
          content: cRes.text,
          routeActions: cRes.actions,
          timestamp: Date.now()
        };
      } else if (cmdType === 'places') {
        var pRes = await runPlacesQuickCmd();
        state.messages[replyIdx] = {
          role: 'assistant',
          content: pRes.text,
          routeActions: pRes.actions,
          timestamp: Date.now()
        };
      } else {
        var aiText = await app.callAiModel(userLabel, []);
        state.messages[replyIdx] = { role: 'assistant', content: aiText, timestamp: Date.now() };
      }
    } catch (err) {
      state.messages[replyIdx] = {
        role: 'assistant',
        content: '快捷指令執行失敗：' + String(err && err.message ? err.message : err),
        timestamp: Date.now()
      };
    }

    window.renderChatMessages();
    safePushCloudVault(false);
  };

  /* 掛載給其他模組呼叫的服務介面 */
  app.getActivePreviewKey = function () { return activePreviewKey; };
  app.stopActivePreview = stopActivePreview;
  app.findSavedPlaceByName = findSavedPlaceByName;
  app.handleSpotifyCodeSelection = handleSpotifyCodeSelection;
})();
