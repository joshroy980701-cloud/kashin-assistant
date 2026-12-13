/* =========================================================================
   【Google Maps 地圖連結、GPS 定位與國際／國內完整路線規劃】
   ========================================================================= */
function getMapsConfig(accountKey) {
  const vault = getAccountVault(accountKey);
  return vault.mapsConfig && typeof vault.mapsConfig === 'object'
    ? vault.mapsConfig
    : { linked: false, defaultOrigin: '', profileUrl: '', gpsEnabled: false, lastCoords: null };
}

function saveMapsConfigToVault(accountKey, patch) {
  const cur = getMapsConfig(accountKey);
  const next = { ...cur, ...patch, linked: true };
  saveAccountVault(accountKey, { mapsConfig: next });
  return next;
}

function saveGoogleMapsConfig() {
  const homeVal = document.getElementById('input-gmaps-home').value.trim();
  const profileRaw = document.getElementById('input-gmaps-profile').value.trim();
  const cur = getMapsConfig(currentUser.email);

  const next = saveMapsConfigToVault(currentUser.email, {
    defaultOrigin: homeVal || cur.defaultOrigin || '',
    profileUrl: profileRaw ? normalizeProfileUrl('maps', profileRaw) : (cur.profileUrl || '')
  });

  document.getElementById('input-gmaps-home').value = '';
  document.getElementById('input-gmaps-profile').value = '';
  refreshProfileBadges();
  showToast('Google Maps 地圖設定已連結並同步至帳號');
  return next;
}

function disconnectGoogleMaps() {
  saveAccountVault(currentUser.email, {
    mapsConfig: { linked: false, defaultOrigin: '', profileUrl: '', gpsEnabled: false, lastCoords: null }
  });
  refreshProfileBadges();
  showToast('已解除 Google Maps 連結');
}

function getCurrentGpsPosition(timeoutMs = 5500) {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);
    navigator.geolocation.getCurrentPosition(
      pos => {
        const coords = {
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          updatedAt: Date.now()
        };
        resolve(coords);
      },
      () => resolve(null),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 60000 }
    );
  });
}

async function requestMapsGpsLocation() {
  showToast('正在取得即時 GPS 定位...');
  const coords = await getCurrentGpsPosition(7000);
  if (!coords) {
    showToast('無法取得定位，請確認瀏覽器或 App 已開啟位置權限');
    return;
  }
  saveMapsConfigToVault(currentUser.email, {
    gpsEnabled: true,
    lastCoords: coords
  });
  refreshProfileBadges();
  showToast(`已連結即時 GPS 定位（${coords.lat}, ${coords.lng}）`);
}

function buildGoogleMapsDirectionUrl(origin, destination, travelmode) {
  const url = new URL('https://www.google.com/maps/dir/');
  url.searchParams.set('api', '1');
  if (origin) url.searchParams.set('origin', origin);
  url.searchParams.set('destination', destination);
  url.searchParams.set('travelmode', travelmode || 'transit');
  url.searchParams.set('dir_action', 'navigate');
  return url.toString();
}

async function fetchOsrmQuickEstimate(originCoords, destText) {
  if (!originCoords || !destText) return null;
  try {
    const geoRes = await fetch(
      `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(destText)}&format=json&limit=1`,
      { headers: { 'Accept-Language': 'zh-TW,en' } }
    );
    if (!geoRes.ok) return null;
    const geoList = await geoRes.json();
    const target = geoList?.[0];
    if (!target) return null;

    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${originCoords.lng},${originCoords.lat};${target.lon},${target.lat}?overview=false`;
    const rRes = await fetch(osrmUrl);
    if (!rRes.ok) return null;
    const rData = await rRes.json();
    const route = rData.routes?.[0];
    if (!route) return null;

    const km = (route.distance / 1000).toFixed(1);
    const mins = Math.round(route.duration / 60);
    return {
      destinationResolved: target.display_name,
      drivingDistanceKm: `${km} 公里`,
      drivingDurationMin: `約 ${mins} 分鐘`
    };
  } catch (e) {
    return null;
  }
}

async function handlePlanCompleteRoute(args, accountKey) {
  const destination = String(args.destination || '').trim();
  if (!destination) {
    return { status: 'missing_destination', message: '請提供明確的目的地名稱或地址。' };
  }

  const mapsCfg = getMapsConfig(accountKey);
  let origin = String(args.origin || '').trim();
  let originSource = '使用者指定出發地';
  let activeCoords = mapsCfg.lastCoords || null;

  if (!origin) {
    if (mapsCfg.gpsEnabled) {
      const freshCoords = await getCurrentGpsPosition(4000);
      if (freshCoords) {
        activeCoords = freshCoords;
        saveMapsConfigToVault(accountKey, { lastCoords: freshCoords });
        origin = `${freshCoords.lat},${freshCoords.lng}`;
        originSource = '即時 GPS 定位座標';
      } else if (mapsCfg.lastCoords) {
        origin = `${mapsCfg.lastCoords.lat},${mapsCfg.lastCoords.lng}`;
        originSource = '最近一次 GPS 定位座標';
      }
    }
    if (!origin && mapsCfg.defaultOrigin) {
      origin = mapsCfg.defaultOrigin;
      originSource = '已綁定 Google Maps 預設出發地';
    }
    if (!origin) {
      originSource = '開啟導航時自動採用裝置目前位置';
    }
  }

  const transitUrl = buildGoogleMapsDirectionUrl(origin, destination, 'transit');
  const drivingUrl = buildGoogleMapsDirectionUrl(origin, destination, 'driving');
  const walkingUrl = buildGoogleMapsDirectionUrl(origin, destination, 'walking');

  const routePackage = {
    originDisplay: origin || '目前所在位置',
    destination,
    transitUrl,
    drivingUrl,
    walkingUrl
  };
  lastGeneratedRouteData = routePackage;

  const osrmEstimate = activeCoords ? await fetchOsrmQuickEstimate(activeCoords, destination) : null;
  const nowUtc = new Date().toISOString();
  const nowLocal = new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });

  return {
    status: 'route_ready',
    origin: origin || '目前所在位置（開啟 Google Maps 時自動定位）',
    originSource,
    destination,
    preferredMode: args.travelMode || 'transit',
    osrmEstimate: osrmEstimate || undefined,
    googleMapsLinks: {
      transit: transitUrl,
      driving: drivingUrl,
      walking: walkingUrl
    },
    needsSearchFallback: true,
    instructionForAI: `請立即透過 Google Search 查詢目前時間（台灣時間 ${nowLocal} / UTC ${nowUtc}）從「${origin || '目前位置'}」前往「${destination}」的最新完整路線與國內／國際即時交通工具動態（包含最新列車／新幹線／地鐵／公車／航班時刻表、即時誤點或停駛狀況、轉乘站點、月台或航廈資訊與預估車程時間），並條列完整步驟。互動導航按鈕已自動附加於訊息下方，無需重複貼上冗長網址。`
  };
}

function runHubRoutePlan() {
  const origin = document.getElementById('hub-route-origin').value.trim();
  const dest = document.getElementById('hub-route-dest').value.trim();
  if (!dest) return showToast('請輸入目的地名稱或地址');

  document.getElementById('hub-route-origin').value = '';
  document.getElementById('hub-route-dest').value = '';
  closeAllFeaturesModal();

  input.value = origin
    ? `我要從「${origin}」去「${dest}」，請提供完整路線與即時交通班次動態`
    : `我要去「${dest}」，請提供完整路線與即時交通班次動態`;
  send();
}

/* =========================================================================
   【Spotify 背景跳轉播放】
   ========================================================================= */
function triggerSpotifyBackgroundPlay(query) {
  const q = String(query || '').trim();
  const profiles = getProfileLinks(currentUser.email);
  let targetUrl = '';
  if (!q && profiles.spotify) {
    targetUrl = profiles.spotify;
  } else {
    targetUrl = `https://open.spotify.com/search/${encodeURIComponent(q || 'Top Hits')}`;
  }
  window.open(targetUrl, '_blank', 'noopener');
  return { status: 'launched', query: q || '已綁定歌單', url: targetUrl };
}

function runHubSpotify() {
  const q = document.getElementById('hub-spotify-query').value.trim();
  const res = triggerSpotifyBackgroundPlay(q);
  closeAllFeaturesModal();
  showToast(`已於背景跳轉 Spotify 播放：${res.query}`);
}

/* =========================================================================
   【直接新增鬧鐘於系統鬧鐘應用程式】
   ========================================================================= */
function triggerSystemAlarm(hour, minute, label) {
  const h = Math.min(Math.max(parseInt(hour, 10) || 7, 0), 23);
  const m = Math.min(Math.max(parseInt(minute, 10) || 0, 0), 59);
  const msg = String(label || 'Kashin 鬧鐘').trim();
  const timeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

  const isAndroid = /Android/i.test(navigator.userAgent);
  if (isAndroid) {
    const intentUrl = `intent:#Intent;action=android.intent.action.SET_ALARM;i.android.intent.extra.alarm.HOUR=${h};i.android.intent.extra.alarm.MINUTES=${m};S.android.intent.extra.alarm.MESSAGE=${encodeURIComponent(msg)};b.android.intent.extra.alarm.SKIP_UI=false;end`;
    window.location.href = intentUrl;
  }

  const vault = getAccountVault(currentUser.email);
  const alarms = Array.isArray(vault.alarms) ? vault.alarms : [];
  alarms.push({ time: timeStr, label: msg, createdAt: Date.now() });
  saveAccountVault(currentUser.email, { alarms });

  return {
    status: 'alarm_triggered',
    time: timeStr,
    label: msg,
    platformNote: isAndroid ? '已呼叫 Android 系統鬧鐘應用程式寫入鬧鐘' : '已記錄鬧鐘時間（Android 手機可直接喚起系統鬧鐘 App）'
  };
}

function runHubAlarm() {
  const timeVal = document.getElementById('hub-alarm-time').value || '07:30';
  const label = document.getElementById('hub-alarm-label').value.trim() || 'Kashin 鬧鐘';
  const [h, m] = timeVal.split(':');
  const res = triggerSystemAlarm(h, m, label);
  closeAllFeaturesModal();
  showToast(`已新增系統鬧鐘 ${res.time}（${res.label}）`);
}

/* =========================================================================
   【國際城市與台灣縣市天氣查詢 + 指定時間系統通知】
   ========================================================================= */
async function fetchGlobalWeatherData(locationName) {
  const loc = String(locationName || '台南市').trim();
  const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(loc)}&count=1&language=zh&format=json`;
  const geoRes = await fetch(geoUrl);
  if (!geoRes.ok) throw new Error('地理編碼查詢失敗');
  const geoData = await geoRes.json();
  const place = geoData.results?.[0];
  if (!place) {
    return { status: 'not_found', message: `找不到「${loc}」的氣象站座標，請嘗試輸入標準城市或縣市名稱（如：台南市、台北市、Tokyo、London）。` };
  }

  const weatherUrl = `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max&timezone=auto`;
  const wRes = await fetch(weatherUrl);
  const wData = await wRes.json();
  const cur = wData.current || {};
  const daily = wData.daily || {};

  return {
    status: 'ok',
    location: `${place.name}${place.admin1 ? '・' + place.admin1 : ''}（${place.country || ''}）`,
    temperature: `${cur.temperature_2m}°C`,
    apparentTemperature: `${cur.apparent_temperature}°C`,
    humidity: `${cur.relative_humidity_2m}%`,
    windSpeed: `${cur.wind_speed_10m} km/h`,
    todayHighLow: `${daily.temperature_2m_min?.[0] ?? ''}°C ~ ${daily.temperature_2m_max?.[0] ?? ''}°C`,
    rainProbability: `${daily.precipitation_probability_max?.[0] ?? 0}%`
  };
}

function runHubWeatherQuery() {
  const city = document.getElementById('hub-weather-city').value.trim() || '台南市';
  closeAllFeaturesModal();
  input.value = `查詢 ${city} 的即時天氣與今日高低溫降雨機率`;
  send();
}

async function saveWeatherNotifySchedule() {
  const city = document.getElementById('hub-weather-city').value.trim() || '台南市';
  const notifyTime = document.getElementById('hub-weather-notify-time').value || '08:00';

  if ('Notification' in window && Notification.permission !== 'granted') {
    await Notification.requestPermission();
  }

  saveAccountVault(currentUser.email, {
    weatherSchedule: { city, time: notifyTime, enabled: true, lastNotifiedDate: '' }
  });

  startWeatherNotificationLoop();
  showToast(`已設定每日 ${notifyTime} 自動播送「${city}」天氣系統通知`);

  try {
    const w = await fetchGlobalWeatherData(city);
    if (w.status === 'ok' && 'Notification' in window && Notification.permission === 'granted') {
      new Notification(`Kashin 天氣定時通知（${w.location}）`, {
        body: `目前氣溫 ${w.temperature}（體感 ${w.apparentTemperature}），今日 ${w.todayHighLow}，降雨機率 ${w.rainProbability}`
      });
    }
  } catch (e) {}
}

function startWeatherNotificationLoop() {
  if (weatherNotifyTimer) clearInterval(weatherNotifyTimer);
  weatherNotifyTimer = setInterval(async () => {
    if (!currentUser.email) return;
    const vault = getAccountVault(currentUser.email);
    const sched = vault.weatherSchedule;
    if (!sched || !sched.enabled || !sched.time) return;

    const now = new Date();
    const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    const todayStr = now.toISOString().slice(0, 10);

    if (hhmm === sched.time && sched.lastNotifiedDate !== todayStr) {
      sched.lastNotifiedDate = todayStr;
      saveAccountVault(currentUser.email, { weatherSchedule: sched });
      try {
        const w = await fetchGlobalWeatherData(sched.city);
        if (w.status === 'ok' && 'Notification' in window && Notification.permission === 'granted') {
          new Notification(`每日天氣播報：${w.location}`, {
            body: `目前 ${w.temperature}，今日 ${w.todayHighLow}，降雨機率 ${w.rainProbability}`
          });
        }
      } catch (e) {}
    }
  }, 20000);
}

/* =========================================================================
   【Google Maps 帳戶收藏地點分類（洲 → 國家 → 縣市）】
   ========================================================================= */
function inferLocationHierarchy(placeRaw) {
  const s = String(placeRaw || '').trim();
  const rules = [
    { keys: ['台南', '臺南'], continent: '亞洲', country: '台灣', city: '台南市' },
    { keys: ['台北', '臺北'], continent: '亞洲', country: '台灣', city: '台北市' },
    { keys: ['新北'], continent: '亞洲', country: '台灣', city: '新北市' },
    { keys: ['桃園'], continent: '亞洲', country: '台灣', city: '桃園市' },
    { keys: ['台中', '臺中'], continent: '亞洲', country: '台灣', city: '台中市' },
    { keys: ['高雄'], continent: '亞洲', country: '台灣', city: '高雄市' },
    { keys: ['花蓮'], continent: '亞洲', country: '台灣', city: '花蓮縣' },
    { keys: ['宜蘭'], continent: '亞洲', country: '台灣', city: '宜蘭縣' },
    { keys: ['嘉義'], continent: '亞洲', country: '台灣', city: '嘉義縣市' },
    { keys: ['屏東', '墾丁'], continent: '亞洲', country: '台灣', city: '屏東縣' },
    { keys: ['東京', '澀谷', '新宿', '淺草'], continent: '亞洲', country: '日本', city: '東京都' },
    { keys: ['大阪', '梅田', '難波'], continent: '亞洲', country: '日本', city: '大阪府' },
    { keys: ['京都', '嵐山'], continent: '亞洲', country: '日本', city: '京都府' },
    { keys: ['首爾', '弘大', '明洞'], continent: '亞洲', country: '韓國', city: '首爾特別市' },
    { keys: ['曼谷'], continent: '亞洲', country: '泰國', city: '曼谷' },
    { keys: ['新加坡'], continent: '亞洲', country: '新加坡', city: '新加坡' },
    { keys: ['巴黎', '羅浮宮', '鐵塔'], continent: '歐洲', country: '法國', city: '巴黎' },
    { keys: ['倫敦'], continent: '歐洲', country: '英國', city: '倫敦' },
    { keys: ['羅馬', '米蘭'], continent: '歐洲', country: '義大利', city: '羅馬/米蘭' },
    { keys: ['紐約', '曼哈頓'], continent: '美洲', country: '美國', city: '紐約市' },
    { keys: ['洛杉磯', '舊金山'], continent: '美洲', country: '美國', city: '加州' },
    { keys: ['雪梨', '墨爾本'], continent: '大洋洲', country: '澳洲', city: '雪梨/墨爾本' }
  ];
  for (const r of rules) {
    if (r.keys.some(k => s.includes(k))) {
      return { continent: r.continent, country: r.country, city: r.city, name: s };
    }
  }
  return { continent: '亞洲', country: '台灣', city: '未分類縣市', name: s };
}

function addAndClassifyMapPlace() {
  const inp = document.getElementById('hub-map-input');
  const raw = inp.value.trim();
  if (!raw) return showToast('請輸入 Google Maps 地點名稱或收藏清單');

  const items = raw.split(/[\n,、]+/).map(x => x.trim()).filter(Boolean);
  const vault = getAccountVault(currentUser.email);
  const savedPlaces = Array.isArray(vault.mapPlaces) ? vault.mapPlaces : [];

  items.forEach(item => {
    savedPlaces.push(inferLocationHierarchy(item));
  });

  saveAccountVault(currentUser.email, { mapPlaces: savedPlaces });
  inp.value = '';
  renderMapTree();
  showToast('已依「洲 → 國家 → 縣市」分類並存入帳號');
}

function renderMapTree() {
  const box = document.getElementById('hub-map-tree');
  if (!box) return;
  const vault = getAccountVault(currentUser.email);
  const list = Array.isArray(vault.mapPlaces) ? vault.mapPlaces : [];
  if (!list.length) {
    box.innerHTML = `<span style="color:var(--text-secondary);">尚未匯入地點。請在上方輸入收藏地點（例如：台南奇美博物館、東京晴空塔、巴黎羅浮宮），系統會自動依洲、國家、縣市分層整理。</span>`;
    return;
  }

  const tree = {};
  list.forEach(p => {
    tree[p.continent] = tree[p.continent] || {};
    tree[p.continent][p.country] = tree[p.continent][p.country] || {};
    tree[p.continent][p.country][p.city] = tree[p.continent][p.country][p.city] || [];
    tree[p.continent][p.country][p.city].push(p.name);
  });

  let html = '';
  for (const [continent, countries] of Object.entries(tree)) {
    html += `<div style="margin-bottom:6px;"><strong style="color:#f472b6;">🌍 ${escapeHtml(continent)}</strong>`;
    for (const [country, cities] of Object.entries(countries)) {
      html += `<div style="padding-left:14px;"><strong style="color:#c084fc;">🏳️ ${escapeHtml(country)}</strong>`;
      for (const [city, places] of Object.entries(cities)) {
        html += `<div style="padding-left:14px;color:#e9d5ff;">📍 ${escapeHtml(city)}：${places.map(escapeHtml).join('、')}</div>`;
      }
      html += `</div>`;
    }
    html += `</div>`;
  }
  box.innerHTML = html;
}

/* =========================================================================
   【多郵箱帳號（Gmail / Outlook）通知與直接前往發信】
   ========================================================================= */
function getBoundEmails() {
  const vault = getAccountVault(currentUser.email);
  return Array.isArray(vault.boundEmails) ? vault.boundEmails : [];
}

function addBoundEmailAccount() {
  const provider = document.getElementById('input-email-provider').value;
  const addr = document.getElementById('input-email-addr').value.trim();
  if (!addr || !addr.includes('@')) return showToast('請輸入有效的 Email 信箱地址');

  const list = getBoundEmails();
  if (!list.some(e => e.email.toLowerCase() === addr.toLowerCase())) {
    list.push({ provider, email: addr });
    saveAccountVault(currentUser.email, { boundEmails: list });
  }
  document.getElementById('input-email-addr').value = '';
  refreshProfileBadges();
  renderHubEmails();
  showToast('已綁定郵箱並同步至帳號');
}

function removeBoundEmailAccount(addr) {
  const list = getBoundEmails().filter(e => e.email !== addr);
  saveAccountVault(currentUser.email, { boundEmails: list });
  refreshProfileBadges();
  renderHubEmails();
  showToast('已移除郵箱帳號');
}

function openEmailComposeWindow(provider, emailAddr, toAddr, subject, body) {
  const p = String(provider || '').toLowerCase();
  let url = '';
  if (p === 'gmail' || emailAddr.endsWith('@gmail.com')) {
    url = `https://mail.google.com/mail/?view=cm&fs=1&authuser=${encodeURIComponent(emailAddr)}&to=${encodeURIComponent(toAddr || '')}&su=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(body || '')}`;
  } else if (p === 'outlook' || /(outlook|hotmail|live)\./i.test(emailAddr)) {
    url = `https://outlook.live.com/mail/0/deeplink/compose?to=${encodeURIComponent(toAddr || '')}&subject=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(body || '')}`;
  } else {
    url = `mailto:${encodeURIComponent(toAddr || '')}?subject=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(body || '')}`;
  }
  window.open(url, '_blank', 'noopener');
}

function renderHubEmails() {
  const container = document.getElementById('hub-email-list');
  if (!container) return;
  const list = getBoundEmails();
  if (!list.length) {
    container.innerHTML = `<span style="font-size:11px;color:var(--text-secondary);">尚未綁定額外信箱（預設使用 ${escapeHtml(currentUser.email)}）。</span>
      <button class="pill-btn active spring-btn" style="font-size:11px;padding:4px 10px;" onclick="openEmailComposeWindow('gmail','${escapeHtml(currentUser.email)}','','','')">開啟 Gmail 發信</button>`;
    return;
  }
  container.innerHTML = list.map(item => `
    <button class="pill-btn active spring-btn" style="font-size:11px;padding:5px 10px;" onclick="openEmailComposeWindow('${escapeHtml(item.provider)}','${escapeHtml(item.email)}','','','')">
      ✉️ ${escapeHtml(item.email)}（前往發信）
    </button>
  `).join('');
}

/* =========================================================================
   【Google 日曆 OAuth 2.0 授權與時間選擇器新增行程】
   ========================================================================= */
function getValidGcalToken(accountKey) {
  try {
    const saved = JSON.parse(localStorage.getItem('kashin_gcal_token_' + accountKey) || 'null');
    if (!saved || !saved.accessToken) return '';
    if (saved.expiresAt && Date.now() > saved.expiresAt - 60000) return '';
    return saved.accessToken;
  } catch (e) {
    return '';
  }
}

function saveGcalToken(accountKey, accessToken, expiresInSec) {
  const expiresAt = Date.now() + (Number(expiresInSec) || 3500) * 1000;
  localStorage.setItem('kashin_gcal_token_' + accountKey, JSON.stringify({
    accessToken,
    expiresAt,
    email: accountKey
  }));
}

function disconnectGoogleCalendar() {
  const token = getValidGcalToken(currentUser.email);
  localStorage.removeItem('kashin_gcal_token_' + currentUser.email);
  if (token && window.google && google.accounts && google.accounts.oauth2) {
    try { google.accounts.oauth2.revoke(token, () => {}); } catch (e) {}
  }
  refreshProfileBadges();
  showToast('已解除 Google 日曆連結');
}

function connectGoogleCalendar() {
  if (!window.google || !google.accounts || !google.accounts.oauth2) {
    return showToast('Google 授權模組載入中，請稍後再試');
  }
  try {
    gcalTokenClient = google.accounts.oauth2.initTokenClient({
      client_id: DEFAULT_GOOGLE_CLIENT_ID,
      scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly',
      hint: currentUser.email,
      callback: (tokenResponse) => {
        if (tokenResponse && tokenResponse.access_token) {
          saveGcalToken(currentUser.email, tokenResponse.access_token, tokenResponse.expires_in);
          refreshProfileBadges();
          showToast('Google 日曆已成功授權連結！');
        } else if (tokenResponse && tokenResponse.error) {
          showToast('Google 日曆授權未完成：' + tokenResponse.error);
        }
      }
    });
    gcalTokenClient.requestAccessToken({ prompt: 'consent' });
  } catch (err) {
    showToast('無法啟動 Google 日曆授權視窗：' + err.message);
  }
}

function triggerCalendarRead() {
  const token = getValidGcalToken(currentUser.email);
  if (!token) {
    showToast('請先點擊「授權連結 Google 日曆」');
    connectGoogleCalendar();
    return;
  }
  closeAppsModal();
  input.value = '幫我查詢接下來 7 天的 Google 日曆行程';
  send();
}

async function runHubCalendarCreate() {
  const title = document.getElementById('hub-cal-title').value.trim();
  const dtVal = document.getElementById('hub-cal-datetime').value;
  if (!title || !dtVal) return showToast('請輸入行程名稱並選擇日期時間');

  const token = getValidGcalToken(currentUser.email);
  if (!token) {
    showToast('請先授權連結 Google 日曆');
    connectGoogleCalendar();
    return;
  }

  const startIso = new Date(dtVal).toISOString();
  const res = await handleGoogleCalendarTool({
    action: 'create',
    summary: title,
    startTime: startIso
  }, currentUser.email);

  if (res.status === 'created') {
    document.getElementById('hub-cal-title').value = '';
    closeAllFeaturesModal();
    showToast(`已成功新增至 Google 日曆：${res.summary}`);
  } else {
    showToast(res.message || '新增行程失敗');
  }
}

async function handleGoogleCalendarTool(args, accountKey) {
  const token = getValidGcalToken(accountKey);
  if (!token) {
    return {
      status: 'not_connected',
      message: '尚未授權連結 Google 日曆。請點擊「連結應用程式」→「授權連結 Google 日曆」完成一鍵授權。'
    };
  }

  const action = String(args.action || 'list').toLowerCase();
  const baseUrl = 'https://www.googleapis.com/calendar/v3/calendars/primary/events';

  if (action === 'create') {
    const summary = String(args.summary || '').trim();
    const startTime = String(args.startTime || '').trim();
    if (!summary || !startTime) {
      return { status: 'missing_fields', message: '建立行程需要活動名稱（summary）與開始時間（startTime）。' };
    }
    let endTime = String(args.endTime || '').trim();
    if (!endTime) {
      const parsedStart = new Date(startTime);
      endTime = !isNaN(parsedStart.getTime())
        ? new Date(parsedStart.getTime() + 60 * 60 * 1000).toISOString()
        : startTime;
    }

    const eventBody = {
      summary,
      location: args.location || '',
      description: args.description || '由 Kashin Assistant 建立',
      start: { dateTime: startTime, timeZone: 'Asia/Taipei' },
      end: { dateTime: endTime, timeZone: 'Asia/Taipei' }
    };

    const res = await fetch(baseUrl, {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(eventBody)
    });

    if (res.status === 401) {
      localStorage.removeItem('kashin_gcal_token_' + accountKey);
      return { status: 'token_expired', message: 'Google 日曆授權已過期，請重新授權。' };
    }
    if (!res.ok) {
      return { status: 'error', message: `建立日曆行程失敗（${res.status}）` };
    }
    const created = await res.json();
    return {
      status: 'created',
      summary: created.summary,
      start: created.start?.dateTime || created.start?.date,
      end: created.end?.dateTime || created.end?.date
    };
  }

  const now = new Date();
  const daysAhead = action === 'today' ? 1 : Math.min(Math.max(Number(args.daysAhead) || 7, 1), 30);
  const timeMin = now.toISOString();
  const timeMax = new Date(now.getTime() + daysAhead * 24 * 60 * 60 * 1000).toISOString();

  const queryUrl = `${baseUrl}?timeMin=${encodeURIComponent(timeMin)}&timeMax=${encodeURIComponent(timeMax)}&singleEvents=true&orderBy=startTime&maxResults=20`;
  const res = await fetch(queryUrl, {
    headers: { 'Authorization': 'Bearer ' + token }
  });

  if (res.status === 401) {
    localStorage.removeItem('kashin_gcal_token_' + accountKey);
    return { status: 'token_expired', message: 'Google 日曆授權已過期，請重新授權。' };
  }
  if (!res.ok) {
    return { status: 'error', message: `讀取 Google 日曆失敗（${res.status}）` };
  }

  const data = await res.json();
  const items = (data.items || []).map(ev => ({
    summary: ev.summary || '(無標題行程)',
    start: ev.start?.dateTime || ev.start?.date || '',
    end: ev.end?.dateTime || ev.end?.date || '',
    location: ev.location || ''
  }));

  return {
    status: 'ok',
    daysAhead,
    count: items.length,
    events: items.length ? items : '這段期間內沒有已排定的 Google 日曆行程。'
  };
}

/* =========================================================================
   【連結個人檔案網址與帳號同步管理】
   ========================================================================= */
function getProfileLinks(accountKey) {
  const vault = getAccountVault(accountKey);
  if (vault.profiles && typeof vault.profiles === 'object') return vault.profiles;
  try {
    return JSON.parse(localStorage.getItem('kashin_profiles_' + accountKey) || '{}');
  } catch (e) {
    return {};
  }
}

function saveProfileLinks(accountKey, data) {
  localStorage.setItem('kashin_profiles_' + accountKey, JSON.stringify(data));
  saveAccountVault(accountKey, { profiles: data });
}

function normalizeProfileUrl(appId, rawInput) {
  const val = String(rawInput || '').trim();
  if (!val) return '';
  if (/^https?:\/\//i.test(val)) return val;

  const handle = val.replace(/^@/, '').replace(/\/+$/, '');
  if (appId === 'youtube') return `https://www.youtube.com/@${handle}`;
  if (appId === 'spotify') return `https://open.spotify.com/user/${encodeURIComponent(handle)}`;
  if (appId === 'instagram') return `https://www.instagram.com/${handle}/`;
  if (appId === 'threads') return `https://www.threads.net/@${handle}`;
  if (appId === 'maps') return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(val)}`;
  return 'https://' + val;
}

function openAppsModal() {
  document.getElementById('apps-modal').classList.add('open');
  refreshProfileBadges();
}

function closeAppsModal() {
  document.getElementById('apps-modal').classList.remove('open');
}

function refreshProfileBadges() {
  const mapsCfg = getMapsConfig(currentUser.email);
  const gmapsBadge = document.getElementById('badge-gmaps');
  const gmapsPreview = document.getElementById('preview-gmaps');
  if (gmapsBadge && gmapsPreview) {
    const isLinked = Boolean(mapsCfg.linked || mapsCfg.defaultOrigin || mapsCfg.gpsEnabled || mapsCfg.profileUrl);
    gmapsBadge.textContent = isLinked ? '已連結地圖' : '未連結';
    gmapsBadge.classList.toggle('connected', isLinked);
    if (isLinked) {
      const parts = [];
      if (mapsCfg.defaultOrigin) parts.push(`預設起點：${mapsCfg.defaultOrigin}`);
      if (mapsCfg.gpsEnabled && mapsCfg.lastCoords) parts.push(`GPS：${mapsCfg.lastCoords.lat}, ${mapsCfg.lastCoords.lng}`);
      if (mapsCfg.profileUrl) parts.push(`清單連結已綁定`);
      gmapsPreview.classList.remove('hidden');
      gmapsPreview.innerHTML = `
        <span>${escapeHtml(parts.join(' ｜ ') || '已啟用 Google Maps 路線導航')}</span>
        <button class="pill-btn danger spring-btn" style="padding:2px 8px;font-size:10px;" onclick="disconnectGoogleMaps()">解除</button>
      `;
    } else {
      gmapsPreview.classList.add('hidden');
    }
  }

  const gcalToken = getValidGcalToken(currentUser.email);
  const gcalBadge = document.getElementById('badge-gcal');
  const gcalPreview = document.getElementById('preview-gcal');
  const gcalBtn = document.getElementById('btn-connect-gcal');
  if (gcalBadge && gcalPreview && gcalBtn) {
    gcalBadge.textContent = gcalToken ? '已授權連結' : '未連結';
    gcalBadge.classList.toggle('connected', Boolean(gcalToken));
    gcalBtn.textContent = gcalToken ? '重新授權' : '授權連結 Google 日曆';
    if (gcalToken) {
      gcalPreview.classList.remove('hidden');
      gcalPreview.innerHTML = `
        <span>已連結：${escapeHtml(currentUser.email)}</span>
        <button class="pill-btn danger spring-btn" style="padding:2px 8px;font-size:10px;" onclick="disconnectGoogleCalendar()">解除</button>
      `;
    } else {
      gcalPreview.classList.add('hidden');
    }
  }

  const emails = getBoundEmails();
  const emailBadge = document.getElementById('badge-emails');
  const emailPreview = document.getElementById('preview-emails');
  if (emailBadge && emailPreview) {
    emailBadge.textContent = `${emails.length} 組信箱`;
    emailBadge.classList.toggle('connected', emails.length > 0);
    emailPreview.innerHTML = emails.map(e => `
      <div class="bound-link-preview">
        <span>[${escapeHtml(e.provider.toUpperCase())}] ${escapeHtml(e.email)}</span>
        <div style="display:flex;gap:4px;">
          <button class="pill-btn active spring-btn" style="padding:2px 8px;font-size:10px;" onclick="openEmailComposeWindow('${escapeHtml(e.provider)}','${escapeHtml(e.email)}','','','')">發信</button>
          <button class="pill-btn danger spring-btn" style="padding:2px 8px;font-size:10px;" onclick="removeBoundEmailAccount('${escapeHtml(e.email)}')">移除</button>
        </div>
      </div>
    `).join('');
  }

  const profiles = getProfileLinks(currentUser.email);
  const map = [
    { key: 'youtube', badgeId: 'badge-youtube', previewId: 'preview-youtube' },
    { key: 'spotify', badgeId: 'badge-spotify', previewId: 'preview-spotify' },
    { key: 'instagram', badgeId: 'badge-ig', previewId: 'preview-ig' },
    { key: 'threads', badgeId: 'badge-threads', previewId: 'preview-threads' }
  ];

  map.forEach(item => {
    const url = profiles[item.key] || '';
    const badge = document.getElementById(item.badgeId);
    const preview = document.getElementById(item.previewId);

    badge.textContent = url ? '已綁定並同步' : '未綁定檔案';
    badge.classList.toggle('connected', Boolean(url));

    if (url) {
      preview.classList.remove('hidden');
      preview.innerHTML = `
        <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(url)}</span>
        <button class="pill-btn danger spring-btn" style="padding:2px 8px;font-size:10px;" onclick="removeProfileLink('${item.key}')">解除</button>
      `;
    } else {
      preview.classList.add('hidden');
    }
  });

  const cloudBadge = document.getElementById('badge-cloud');
  if (cloudBadge) {
    const hasCloud = Boolean(getCloudSyncUrl());
    cloudBadge.textContent = hasCloud ? '雲端同步中' : '本機已同步';
    cloudBadge.classList.toggle('connected', hasCloud);
  }
}

function saveProfileLink(appId) {
  const inputMap = {
    youtube: 'input-yt-profile',
    spotify: 'input-spotify-profile',
    instagram: 'input-ig-profile',
    threads: 'input-threads-profile'
  };
  const el = document.getElementById(inputMap[appId]);
  const normalized = normalizeProfileUrl(appId, el.value);
  if (!normalized) return showToast('請貼上個人檔案連結或輸入 @帳號');
  const profiles = getProfileLinks(currentUser.email);
  profiles[appId] = normalized;
  saveProfileLinks(currentUser.email, profiles);
  el.value = '';
  refreshProfileBadges();
  showToast('個人檔案連結已綁定並同步至帳號');
}

function removeProfileLink(appId) {
  const profiles = getProfileLinks(currentUser.email);
  delete profiles[appId];
  saveProfileLinks(currentUser.email, profiles);
  refreshProfileBadges();
  showToast('已解除個人檔案連結');
}

function triggerProfileRead(appId) {
  const profiles = getProfileLinks(currentUser.email);
  const url = profiles[appId];
  const names = { youtube: 'YouTube', spotify: 'Spotify', instagram: 'Instagram', threads: 'Threads' };
  if (!url) return showToast(`請先貼上並綁定你的 ${names[appId]} 個人檔案連結`);
  closeAppsModal();
  input.value = `幫我直接讀取並分析我的 ${names[appId]} 個人檔案：${url}`;
  send();
}

async function saveCloudSyncUrl() {
  const val = document.getElementById('input-gas-url').value.trim();
  if (!val) return showToast('請輸入 Google Apps Script 部署網址');
  localStorage.setItem('kashin_global_cloud_url', val);
  document.getElementById('input-gas-url').value = '';
  refreshProfileBadges();
  await syncFullAccountNow(false);
}

/* =========================================================================
   【直接讀取個人檔案連結與 AI 工具宣告】
   ========================================================================= */
async function fetchDirectUrlContent(rawUrl) {
  const url = String(rawUrl || '').replace(/[),.;!?]+$/, '').trim();
  if (!url) return { status: 'error', message: '無效的連結' };

  let oembedInfo = '';
  try {
    if (/open\.spotify\.com/i.test(url)) {
      const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
      if (res.ok) {
        const oj = await res.json();
        oembedInfo = `Spotify 標題：${oj.title || ''}，類型：${oj.type || 'Spotify 檔案/歌單'}`;
      }
    } else if (/(youtube\.com|youtu\.be)/i.test(url)) {
      const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
      if (res.ok) {
        const oj = await res.json();
        oembedInfo = `YouTube 標題：${oj.title || ''}，頻道作者：${oj.author_name || ''}`;
      }
    }
  } catch (e) {}

  let pageText = '';
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8500);
    const readerRes = await fetch('https://r.jina.ai/' + url, { signal: controller.signal });
    clearTimeout(timer);
    if (readerRes.ok) pageText = await readerRes.text();
  } catch (e) {}

  const cleanPage = pageText.slice(0, 5500);
  const isLoginWall = /(instagram\.com|threads\.net)/i.test(url) &&
    (!cleanPage || cleanPage.length < 350 || /Log in|登入|Sign up/i.test(cleanPage.slice(0, 300)));

  return {
    status: 'ok',
    url,
    oembed: oembedInfo || undefined,
    content: cleanPage || '（該網頁未回傳純文字內容，請搭配聯網檢索該個人檔案網址）',
    needsSearchFallback: isLoginWall || !cleanPage
  };
}

async function inspectAppUrlsInText(text) {
  const urls = text.match(/https?:\/\/[^\s]+/gi) || [];
  if (!urls.length) return { context: '', needsSearch: false };

  const summaries = [];
  let needsSearch = false;

  for (const rawUrl of urls.slice(0, 2)) {
    const result = await fetchDirectUrlContent(rawUrl);
    if (result.needsSearchFallback) needsSearch = true;
    const parts = [`【直讀連結：${result.url}】`];
    if (result.oembed) parts.push(result.oembed);
    if (result.content) parts.push(result.content);
    summaries.push(parts.join('\n'));
  }

  return {
    context: summaries.length ? '\n\n' + summaries.join('\n\n') : '',
    needsSearch
  };
}

function getToolDeclarations() {
  return [
    {
      name: "planCompleteRoute",
      description: "當使用者提出要去哪裡、詢問怎麼去、路線規劃或導航需求時呼叫。自動讀取已連結的 Google Maps 預設出發地或即時 GPS 定位，產生大眾運輸、開車、步行導航連結，並啟動即時國際交通資訊檢索。",
      parameters: {
        type: "OBJECT",
        properties: {
          origin: { type: "STRING", description: "出發地名稱或地址；若使用者未指定請留空，系統將自動使用已連結的定位或預設出發地" },
          destination: { type: "STRING", description: "目的地名稱、車站、機場、景點或地址（必填）" },
          travelMode: { type: "STRING", description: "建議交通模式：transit（大眾運輸，預設）、driving（開車）或 walking（步行）" }
        },
        required: ["destination"]
      }
    },
    {
      name: "playSpotifyMusic",
      description: "於背景跳轉至 Spotify 搜尋並播放指定的歌曲或播放清單名稱。",
      parameters: {
        type: "OBJECT",
        properties: {
          query: { type: "STRING", description: "想播放的歌曲名稱、歌手或播放清單名稱" }
        },
        required: ["query"]
      }
    },
    {
      name: "setSystemAlarm",
      description: "直接於系統鬧鐘應用程式中設定新鬧鐘。",
      parameters: {
        type: "OBJECT",
        properties: {
          hour: { type: "INTEGER", description: "小時（0-23）" },
          minute: { type: "INTEGER", description: "分鐘（0-59）" },
          label: { type: "STRING", description: "鬧鐘標籤名稱" }
        },
        required: ["hour", "minute"]
      }
    },
    {
      name: "getGlobalWeather",
      description: "查詢全球任何國際城市或台灣各縣市即時天氣與高低溫降雨機率。",
      parameters: {
        type: "OBJECT",
        properties: {
          location: { type: "STRING", description: "國際城市或台灣縣市名稱（例如：台南市、東京、巴黎、紐約）" }
        },
        required: ["location"]
      }
    },
    {
      name: "manageEmailAccount",
      description: "檢視已綁定的郵箱帳號（Gmail、Outlook 等）並開啟直接發信視窗。",
      parameters: {
        type: "OBJECT",
        properties: {
          action: { type: "STRING", description: "list（列出已綁定信箱）或 compose（開啟發信視窗）" },
          to: { type: "STRING", description: "收件者 Email（選填）" },
          subject: { type: "STRING", description: "主旨（選填）" },
          body: { type: "STRING", description: "信件內容（選填）" }
        },
        required: ["action"]
      }
    },
    {
      name: "classifyMapPlaces",
      description: "讀取或新增 Google Maps 收藏地點資料，並依「洲 → 國家 → 縣市」三層分類。",
      parameters: {
        type: "OBJECT",
        properties: {
          action: { type: "STRING", description: "list（檢視分類結果）或 add（新增地點並分類）" },
          placesText: { type: "STRING", description: "add 時填入地點名稱（可多個以逗號分隔）" }
        },
        required: ["action"]
      }
    },
    {
      name: "manageGoogleCalendar",
      description: "查詢或新增使用者已授權連結的 Google 日曆行程。",
      parameters: {
        type: "OBJECT",
        properties: {
          action: { type: "STRING", description: "list（查詢未來行程）、today（查詢今日行程）或 create（建立新行程）" },
          summary: { type: "STRING", description: "create 時必填：行程標題" },
          startTime: { type: "STRING", description: "create 時必填：ISO 8601 開始時間（含 +08:00）" },
          endTime: { type: "STRING", description: "create 時選填：ISO 8601 結束時間" },
          daysAhead: { type: "INTEGER", description: "list 時選填：往後查詢幾天（預設 7）" }
        },
        required: ["action"]
      }
    },
    {
      name: "readConnectedProfile",
      description: "直接讀取使用者已綁定的個人檔案連結（youtube、spotify、instagram、threads）。",
      parameters: {
        type: "OBJECT",
        properties: {
          app: { type: "STRING", description: "平台名稱：youtube、spotify、instagram、threads 或 all" }
        },
        required: ["app"]
      }
    },
    {
      name: "manageTasks",
      description: "管理個人待辦事項清單（新增、查詢或標記完成）。",
      parameters: {
        type: "OBJECT",
        properties: {
          action: { type: "STRING", description: "add、list 或 complete" },
          item: { type: "STRING", description: "待辦事項名稱" }
        },
        required: ["action"]
      }
    }
  ];
}

async function executeLocalTool(name, args, accountKey) {
  try {
    if (name === "planCompleteRoute") {
      return await handlePlanCompleteRoute(args, accountKey);
    }
    if (name === "playSpotifyMusic") {
      return triggerSpotifyBackgroundPlay(args.query);
    }
    if (name === "setSystemAlarm") {
      return triggerSystemAlarm(args.hour, args.minute, args.label);
    }
    if (name === "getGlobalWeather") {
      return await fetchGlobalWeatherData(args.location);
    }
    if (name === "manageEmailAccount") {
      const emails = getBoundEmails();
      if (args.action === "compose") {
        const first = emails[0] || { provider: 'gmail', email: accountKey };
        openEmailComposeWindow(first.provider, first.email, args.to || '', args.subject || '', args.body || '');
        return { status: 'compose_opened', usingAccount: first.email };
      }
      return {
        status: 'ok',
        boundEmails: emails.length ? emails : [{ provider: 'gmail', email: accountKey, note: '預設登入信箱' }]
      };
    }
    if (name === "classifyMapPlaces") {
      const vault = getAccountVault(accountKey);
      const list = Array.isArray(vault.mapPlaces) ? vault.mapPlaces : [];
      if (args.action === "add" && args.placesText) {
        const items = String(args.placesText).split(/[\n,、]+/).map(x => x.trim()).filter(Boolean);
        items.forEach(it => list.push(inferLocationHierarchy(it)));
        saveAccountVault(accountKey, { mapPlaces: list });
      }
      return { status: 'ok', totalPlaces: list.length, categorizedPlaces: list };
    }
    if (name === "manageGoogleCalendar") {
      return await handleGoogleCalendarTool(args, accountKey);
    }
    if (name === "readConnectedProfile") {
      const app = String(args.app || "").toLowerCase();
      const profiles = getProfileLinks(accountKey);
      let targetUrl = profiles[app] || profiles.youtube || profiles.spotify || profiles.instagram || profiles.threads || "";
      if (app.includes("youtube")) targetUrl = profiles.youtube || "";
      if (app.includes("spotify")) targetUrl = profiles.spotify || "";
      if (app.includes("instagram") || app === "ig") targetUrl = profiles.instagram || "";
      if (app.includes("threads")) targetUrl = profiles.threads || "";

      if (!targetUrl) {
        return { status: "not_bound", message: "尚未綁定該平台個人檔案連結，請於「連結應用程式」填入網址。" };
      }
      return await fetchDirectUrlContent(targetUrl);
    }
    if (name === "manageTasks") {
      const vault = getAccountVault(accountKey);
      let tasks = Array.isArray(vault.tasks) ? vault.tasks : [];
      if (args.action === "add" && args.item) {
        tasks.push(args.item);
        saveAccountVault(accountKey, { tasks });
        return { status: "added", tasks };
      }
      if (args.action === "complete" && args.item) {
        tasks = tasks.filter(t => !t.includes(args.item));
        saveAccountVault(accountKey, { tasks });
        return { status: "completed", remaining: tasks };
      }
      return { tasks: tasks.length ? tasks : "目前無待辦事項" };
    }
  } catch (err) {
    return { status: "error", message: err.message };
  }
  return { status: "unknown_tool" };
}
