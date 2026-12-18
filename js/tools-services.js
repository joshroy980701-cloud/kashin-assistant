/* =========================================================================
   【全域預設 Google Apps Script 雲端同步網址鎖定（對齊 config.js v1263）】
   ========================================================================= */
const RETIRED_GAS_TOKEN = 'AKfycbygVseJgShErbe7BYcp6uTnhKMhBDP6T1oAVd0QwfSznJnnAHNU702E85rd-D3PxRxR';
const FIXED_GAS_CLOUD_URL = (typeof DEFAULT_GAS_CLOUD_URL === 'string' && DEFAULT_GAS_CLOUD_URL.trim())
  ? DEFAULT_GAS_CLOUD_URL.trim()
  : 'https://script.google.com/macros/s/AKfycbyCQLDBwKijl_E_fvIVwjLZLWcSKQGjxX0NtsyhXgOgOsGwi2wmyBrgeZSxm5suEqmO/exec';

function safeJsArg(val) {
  return JSON.stringify(String(val == null ? '' : val))
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function safeHrefUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || '').trim());
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') ? parsed.href : '';
  } catch (e) {
    return '';
  }
}

try {
  localStorage.setItem('kashin_global_cloud_url', FIXED_GAS_CLOUD_URL);
  const prevSyncUrl = (localStorage.getItem('kashin_cloud_sync_url') || '').trim();
  if (!prevSyncUrl || prevSyncUrl.indexOf(RETIRED_GAS_TOKEN) !== -1) {
    localStorage.setItem('kashin_cloud_sync_url', FIXED_GAS_CLOUD_URL);
  }
} catch (e) {}

window.getCloudSyncUrl = function () {
  return FIXED_GAS_CLOUD_URL;
};

(function ensureGasInputPrefilled() {
  const applyUrl = () => {
    const inp = document.getElementById('input-gas-url') || document.getElementById('cloud-sync-url-input');
    if (inp && (!inp.value.trim() || inp.value.indexOf(RETIRED_GAS_TOKEN) !== -1)) {
      inp.value = FIXED_GAS_CLOUD_URL;
    }
  };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyUrl, { once: true });
  } else {
    applyUrl();
  }
})();

/* =========================================================================
   【記憶體快取層：攔截重複 localStorage 讀取與 JSON 解析，降低 CPU 消耗】
   ========================================================================= */
const __vaultMemCache = new Map();
const _origGetAccountVault = typeof window.getAccountVault === 'function' ? window.getAccountVault : null;
const _origSaveAccountVault = typeof window.saveAccountVault === 'function' ? window.saveAccountVault : null;

if (_origGetAccountVault) {
  window.getAccountVault = function (accountKey) {
    if (!accountKey) return {};
    if (__vaultMemCache.has(accountKey)) {
      return __vaultMemCache.get(accountKey);
    }
    const data = _origGetAccountVault(accountKey) || {};
    __vaultMemCache.set(accountKey, data);
    return data;
  };
}

if (_origSaveAccountVault) {
  window.saveAccountVault = function (accountKey, patch) {
    if (!accountKey) return;
    const current = window.getAccountVault(accountKey);
    const updated = { ...current, ...(patch || {}) };
    __vaultMemCache.set(accountKey, updated);
    return _origSaveAccountVault(accountKey, patch);
  };
}

function invalidateVaultCache(accountKey) {
  if (accountKey) __vaultMemCache.delete(accountKey);
  else __vaultMemCache.clear();
}

window.addEventListener('storage', (e) => {
  if (e.key === 'kashin_global_cloud_url' && e.newValue !== FIXED_GAS_CLOUD_URL) {
    try { localStorage.setItem('kashin_global_cloud_url', FIXED_GAS_CLOUD_URL); } catch (err) {}
  }
  if (e.key && e.key.startsWith('kashin_')) {
    __vaultMemCache.clear();
  }
});

window.addEventListener('beforeunload', () => {
  if (typeof weatherNotifyTimer !== 'undefined' && weatherNotifyTimer) {
    clearInterval(weatherNotifyTimer);
  }
  __vaultMemCache.clear();
  if (typeof APP_RUNTIME_CACHE !== 'undefined' && APP_RUNTIME_CACHE && typeof APP_RUNTIME_CACHE.clear === 'function') {
    APP_RUNTIME_CACHE.clear();
  }
});

/* =========================================================================
   【其他應用程式連結（同一程式支援多組連結網址）與自動化提示詞生成】
   ========================================================================= */
function getCustomApps(accountKey) {
  if (!accountKey) return [];
  const vault = getAccountVault(accountKey);
  const rawList = Array.isArray(vault.customApps) ? vault.customApps : [];

  let migrated = false;
  const normalized = rawList.map(app => {
    if (Array.isArray(app.links)) return app;
    migrated = true;
    return {
      id: app.id || ('app-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5)),
      name: app.name || '自訂應用程式',
      links: app.url ? [{
        id: 'lnk-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
        label: '主連結',
        url: app.url,
        lastScannedAt: app.lastScannedAt || '',
        summarySnippet: app.summarySnippet || ''
      }] : []
    };
  });

  if (migrated) saveAccountVault(accountKey, { customApps: normalized });
  return normalized;
}

function saveCustomApps(accountKey, list) {
  saveAccountVault(accountKey, { customApps: list });
}

function getAutoPrompts(accountKey) {
  if (!accountKey) return [];
  const vault = getAccountVault(accountKey);
  return Array.isArray(vault.autoPrompts) ? vault.autoPrompts : [];
}

function saveAutoPrompts(accountKey, list) {
  saveAccountVault(accountKey, { autoPrompts: list });
}

async function generatePromptsFromContent(appName, linkLabel, url, rawContent) {
  const cleanText = String(rawContent || '').slice(0, 4200);
  const targetTitle = linkLabel ? `${appName}（${linkLabel}）` : appName;
  const promptInstruction = `你是一個自動化工作流生成器。使用者剛剛連結了應用程式「${targetTitle}」（網址：${url}），以下是自動進入該連結讀取到的頁面內容：\n\n${cleanText}\n\n請根據讀取到的實際資料內容，為使用者產生 2 個最實用的「自動化提示詞指令」（讓使用者點擊後可直接向 AI 助理下達分析、整理、追蹤或執行任務）。\n請嚴格只回傳純 JSON 陣列格式，不要任何 Markdown 標記或額外文字，格式如下：\n[{"title":"簡短指令標題(12字內)","desc":"說明這個指令會讀取哪部分資料(22字內)","prompt":"完整可直接傳送給助理的提示詞（請包含該網址 ${url} 與具體任務）"}]`;

  let rawJson = null;

  const gKeys = getKeysByType("gemini");
  if (gKeys.length) {
    const res = await fetchGemini(gKeys, {
      contents: [{ role: "user", parts: [{ text: promptInstruction }] }]
    });
    if (res.ok) {
      rawJson = res.data?.candidates?.[0]?.content?.parts?.map(p => p.text).join("\n") || null;
    }
  }

  if (!rawJson) {
    const qKeys = getKeysByType("groq");
    if (qKeys.length) {
      const res = await fetchGroq(qKeys, [{ role: "user", content: promptInstruction }], undefined);
      if (res.ok) {
        rawJson = res.data?.choices?.[0]?.message?.content || null;
      }
    }
  }

  if (rawJson) {
    try {
      const cleaned = rawJson.replace(/```json|```/gi, '').trim();
      const match = cleaned.match(/\[[\s\S]*\]/);
      const parsed = JSON.parse(match ? match[0] : cleaned);
      if (Array.isArray(parsed) && parsed.length > 0) {
        return parsed.slice(0, 2).map(item => ({
          title: String(item.title || `${targetTitle} 分析`).slice(0, 24),
          desc: String(item.desc || `自動讀取 ${targetTitle} 最新資料`).slice(0, 40),
          prompt: String(item.prompt || `請幫我讀取並整理「${targetTitle}」(${url}) 的最新重點與待辦事項`)
        }));
      }
    } catch (e) {}
  }

  const titleMatch = cleanText.match(/(?:Title|標題)[：:]\s*([^\n]+)/i);
  const pageTitle = titleMatch ? titleMatch[1].trim().slice(0, 18) : targetTitle;
  return [
    {
      title: `讀取 ${pageTitle} 重點摘要`,
      desc: `自動進入 ${targetTitle} 擷取最新內容`,
      prompt: `請自動進入「${targetTitle}」（${url}）讀取最新資料，並為我整理條列式核心重點摘要。`
    },
    {
      title: `提取 ${pageTitle} 待辦行動`,
      desc: `分析頁面資料並轉化為下一步行動建議`,
      prompt: `請讀取「${targetTitle}」（${url}）的內容，提取其中需要跟進的事項、時程或關鍵數據。`
    }
  ];
}

async function scanSingleAppLinkAndGeneratePrompts(appGroup, linkItem, accountKey = currentUser.email) {
  let combinedData = '';
  if (appGroup.platformKey === 'gcal') {
    const calRes = await parseSingleGoogleCalendarLink(linkItem, 7);
    combinedData = calRes.events.length
      ? `日曆「${linkItem.label}」未來 7 天行程：\n` + calRes.events.map(e => `${e.start} ${e.summary}`).join('\n')
      : `日曆「${linkItem.label}」連結已建立，目前 7 天內無公開行程或等待更新。`;
  } else {
    const fetched = await fetchDirectUrlContent(linkItem.url);
    combinedData = [fetched.oembed || '', fetched.content || ''].filter(Boolean).join('\n');
  }

  const generatedList = await generatePromptsFromContent(appGroup.name, linkItem.label, linkItem.url, combinedData);

  const existingPrompts = getAutoPrompts(accountKey).filter(p => p.linkId !== linkItem.id);
  const taggedPrompts = generatedList.map((p, idx) => ({
    id: `ap-${linkItem.id}-${Date.now()}-${idx}`,
    appId: appGroup.id,
    linkId: linkItem.id,
    appName: appGroup.name,
    title: `⚡ ${p.title}`,
    desc: p.desc,
    prompt: p.prompt,
    isAutoGenerated: true
  }));

  saveAutoPrompts(accountKey, [...taggedPrompts, ...existingPrompts].slice(0, 24));

  if (!appGroup.platformKey) {
    const apps = getCustomApps(accountKey);
    const gIdx = apps.findIndex(a => a.id === appGroup.id);
    if (gIdx !== -1) {
      const lIdx = apps[gIdx].links.findIndex(l => l.id === linkItem.id);
      if (lIdx !== -1) {
        apps[gIdx].links[lIdx].lastScannedAt = formatTime();
        apps[gIdx].links[lIdx].summarySnippet = combinedData.replace(/\s+/g, ' ').slice(0, 80);
      }
      saveCustomApps(accountKey, apps);
    }
  }

  renderQuickCommands();
  scheduleRefreshProfileBadges();
  return { generatedPrompts: taggedPrompts };
}

async function addAndScanCustomApp(presetAppName = '', presetUrl = '', presetLabel = '') {
  const nameInp = document.getElementById('input-custom-app-name');
  const labelInp = document.getElementById('input-custom-app-label');
  const urlInp = document.getElementById('input-custom-app-url');

  const rawUrl = (presetUrl || urlInp.value).trim();
  if (!rawUrl) return showToast('請貼上應用程式或網頁連結');

  const normalizedUrl = normalizeProfileUrl('custom', rawUrl);
  let appName = (presetAppName || nameInp.value).trim();
  if (!appName) {
    try {
      appName = new URL(normalizedUrl).hostname.replace(/^www\./, '');
    } catch (e) {
      appName = '自訂應用程式';
    }
  }
  const linkLabel = (presetLabel || (labelInp ? labelInp.value : '')).trim();

  const apps = getCustomApps(currentUser.email);
  let targetGroup = apps.find(a => a.name.toLowerCase() === appName.toLowerCase());
  if (!targetGroup) {
    targetGroup = {
      id: 'app-' + Date.now(),
      name: appName,
      links: []
    };
    apps.unshift(targetGroup);
  }

  const newLink = {
    id: 'lnk-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
    label: linkLabel || `連結 #${targetGroup.links.length + 1}`,
    url: normalizedUrl,
    lastScannedAt: '讀取中...',
    summarySnippet: ''
  };
  targetGroup.links.push(newLink);
  saveCustomApps(currentUser.email, apps);

  if (!presetUrl) {
    nameInp.value = '';
    if (labelInp) labelInp.value = '';
    urlInp.value = '';
  }
  scheduleRefreshProfileBadges();
  showToast(`已將連結加入「${appName}」（共 ${targetGroup.links.length} 組），自動讀取中...`);

  const result = await scanSingleAppLinkAndGeneratePrompts(targetGroup, newLink, currentUser.email);
  showToast(`已為「${appName} - ${newLink.label}」產生 ${result.generatedPrompts.length} 組指令！`);

  const summaryMsg = {
    id: 'b-' + Date.now(),
    role: 'bot',
    text: `已將新連結加入「${appName}」（${newLink.label}：${normalizedUrl}，目前該程式共綁定 ${targetGroup.links.length} 組連結），並自動產生以下提示詞指令：\n` +
      result.generatedPrompts.map((p, i) => `${i + 1}. ${p.title.replace(/^⚡\s*/, '')}：${p.prompt}`).join('\n'),
    time: formatTime(),
    fav: false
  };
  messagesState.push(summaryMsg);
  appendSingleMessage(summaryMsg);
}

function promptAddLinkToCustomApp(appId) {
  const apps = getCustomApps(currentUser.email);
  const group = apps.find(a => a.id === appId);
  if (!group) return;
  const newUrl = window.prompt(`請貼上要新增至「${group.name}」的連結網址（https://...）：`);
  if (!newUrl || !newUrl.trim()) return;
  const newLabel = window.prompt(`請輸入此連結的標籤名稱（可留空，預設為「連結 #${group.links.length + 1}」）：`) || '';
  addAndScanCustomApp(group.name, newUrl.trim(), newLabel.trim());
}

async function reScanCustomAppLink(appId, linkId) {
  const apps = getCustomApps(currentUser.email);
  const group = apps.find(a => a.id === appId);
  const linkItem = group?.links.find(l => l.id === linkId);
  if (!group || !linkItem) return;
  showToast(`正在讀取「${group.name} - ${linkItem.label}」...`);
  const result = await scanSingleAppLinkAndGeneratePrompts(group, linkItem, currentUser.email);
  showToast(`已更新 ${result.generatedPrompts.length} 組自動化指令`);
}

async function reScanCustomAppGroup(appId) {
  const apps = getCustomApps(currentUser.email);
  const group = apps.find(a => a.id === appId);
  if (!group || !group.links.length) return;
  showToast(`正在並發讀取「${group.name}」全部 ${group.links.length} 組連結...`);
  await Promise.all(
    group.links.map(linkItem => scanSingleAppLinkAndGeneratePrompts(group, linkItem, currentUser.email))
  );
  showToast(`已完成「${group.name}」全部連結讀取與指令更新`);
}

function removeCustomAppLink(appId, linkId) {
  const apps = getCustomApps(currentUser.email);
  const gIdx = apps.findIndex(a => a.id === appId);
  if (gIdx === -1) return;
  apps[gIdx].links = apps[gIdx].links.filter(l => l.id !== linkId);
  const cleanedApps = apps.filter(a => a.links.length > 0);
  saveCustomApps(currentUser.email, cleanedApps);

  const prompts = getAutoPrompts(currentUser.email).filter(p => p.linkId !== linkId);
  saveAutoPrompts(currentUser.email, prompts);
  renderQuickCommands();
  scheduleRefreshProfileBadges();
  showToast('已移除該組連結與對應指令');
}

function removeCustomAppGroup(appId) {
  const apps = getCustomApps(currentUser.email).filter(a => a.id !== appId);
  saveCustomApps(currentUser.email, apps);
  const prompts = getAutoPrompts(currentUser.email).filter(p => p.appId !== appId);
  saveAutoPrompts(currentUser.email, prompts);
  renderQuickCommands();
  scheduleRefreshProfileBadges();
  showToast('已移除整個應用程式群組與指令');
}

function removeAutoPrompt(promptId) {
  const prompts = getAutoPrompts(currentUser.email).filter(p => p.id !== promptId);
  saveAutoPrompts(currentUser.email, prompts);
  renderQuickCommands();
  scheduleRefreshProfileBadges();
  showToast('已移除該自動化提示詞');
}

function triggerAutoPromptFromModal(promptText) {
  closeAppsModal();
  input.value = promptText;
  send();
}

/* =========================================================================
   【內建應用程式多連結儲存結構（支援同一程式綁定多組網址）】
   ========================================================================= */
function getProfileLinks(accountKey) {
  const vault = getAccountVault(accountKey);
  let raw = vault.profiles;
  if (!raw || typeof raw !== 'object') {
    try { raw = JSON.parse(localStorage.getItem('kashin_profiles_' + accountKey) || '{}'); } catch (e) { raw = {}; }
  }

  const keys = ['gcal', 'gmaps', 'spotify', 'youtube', 'instagram', 'threads'];
  const normalized = {};
  let migrated = false;

  keys.forEach(k => {
    const val = raw[k];
    if (Array.isArray(val)) {
      normalized[k] = val;
    } else if (typeof val === 'string' && val.trim()) {
      migrated = true;
      normalized[k] = [{
        id: `lnk-${k}-legacy`,
        label: '已綁定連結 #1',
        url: val.trim()
      }];
    } else {
      normalized[k] = [];
    }
  });

  const mapsCfg = vault.mapsConfig;
  if (mapsCfg && typeof mapsCfg.profileUrl === 'string' && mapsCfg.profileUrl.trim()) {
    if (!normalized.gmaps.some(item => item.url === mapsCfg.profileUrl.trim())) {
      normalized.gmaps.push({
        id: 'lnk-gmaps-legacy',
        label: '地圖清單 #1',
        url: mapsCfg.profileUrl.trim()
      });
      migrated = true;
    }
  }

  if (migrated && accountKey) {
    localStorage.setItem('kashin_profiles_' + accountKey, JSON.stringify(normalized));
    saveAccountVault(accountKey, { profiles: normalized });
  }
  return normalized;
}

function saveProfileLinks(accountKey, data) {
  localStorage.setItem('kashin_profiles_' + accountKey, JSON.stringify(data));
  saveAccountVault(accountKey, { profiles: data });
}

function normalizeGoogleCalendarUrl(rawInput) {
  let val = String(rawInput || '').trim();
  if (!val) return '';
  if (/^webcal:\/\//i.test(val)) val = val.replace(/^webcal:\/\//i, 'https://');

  if (/\.ics(\?.*)?$/i.test(val) || /calendar\.google\.com\/calendar\/ical\//i.test(val)) {
    return val;
  }

  if (/calendar\.google\.com/i.test(val)) {
    try {
      const u = new URL(val);
      const srcParam = u.searchParams.get('src');
      if (srcParam) {
        return `https://calendar.google.com/calendar/ical/${encodeURIComponent(srcParam)}/public/basic.ics`;
      }
      const cidParam = u.searchParams.get('cid');
      if (cidParam) {
        try {
          const decodedCid = atob(cidParam);
          if (decodedCid.includes('@')) {
            return `https://calendar.google.com/calendar/ical/${encodeURIComponent(decodedCid)}/public/basic.ics`;
          }
        } catch (e) {}
      }
    } catch (e) {}
    return val;
  }

  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val)) {
    return `https://calendar.google.com/calendar/ical/${encodeURIComponent(val)}/public/basic.ics`;
  }

  return /^https?:\/\//i.test(val) ? val : 'https://' + val;
}

function normalizeProfileUrl(appId, rawInput) {
  const val = String(rawInput || '').trim();
  if (!val) return '';
  if (appId === 'gcal') return normalizeGoogleCalendarUrl(val);
  if (/^https?:\/\//i.test(val)) return val;

  const handle = val.replace(/^@/, '').replace(/\/+$/, '');
  if (appId === 'youtube') return `https://www.youtube.com/@${handle}`;
  if (appId === 'spotify') return `https://open.spotify.com/user/${encodeURIComponent(handle)}`;
  if (appId === 'instagram') return `https://www.instagram.com/${handle}/`;
  if (appId === 'threads') return `https://www.threads.net/@${handle}`;
  if (appId === 'maps' || appId === 'gmaps') return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(val)}`;
  return 'https://' + val;
}

/* =========================================================================
   【Google 日曆：競速並發讀取（Promise.any + AbortController）與 TTL 快取】
   ========================================================================= */
function raceFirstValid(promises) {
  if (typeof Promise.any === 'function') return Promise.any(promises);
  return new Promise((resolve, reject) => {
    let rejectedCount = 0;
    const total = promises.length;
    if (!total) return reject(new Error('empty'));
    promises.forEach(p => {
      Promise.resolve(p).then(resolve).catch(err => {
        rejectedCount++;
        if (rejectedCount >= total) reject(err);
      });
    });
  });
}

async function fetchIcsRawText(url) {
  const cacheKey = `ics:${url}`;
  const cached = APP_RUNTIME_CACHE.get(cacheKey);
  if (cached) return cached;

  const endpoints = [
    url,
    `https://api.allorigins.win/raw?url=${encodeURIComponent(url)}`,
    `https://corsproxy.io/?${encodeURIComponent(url)}`,
    `https://r.jina.ai/${url}`
  ];

  const controllers = endpoints.map(() => new AbortController());
  const tasks = endpoints.map(async (endpoint, idx) => {
    const timer = setTimeout(() => controllers[idx].abort(), 6500);
    try {
      const res = await fetch(endpoint, { signal: controllers[idx].signal });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const txt = await res.text();
      if (!txt || !txt.includes('BEGIN:VCALENDAR')) throw new Error('Invalid ICS');
      return txt;
    } finally {
      clearTimeout(timer);
    }
  });

  try {
    const validIcs = await raceFirstValid(tasks);
    controllers.forEach(c => { try { c.abort(); } catch (e) {} });
    const result = { ok: true, icsText: validIcs };
    APP_RUNTIME_CACHE.set(cacheKey, result, 180000);
    return result;
  } catch (e) {
    return { ok: false, icsText: '' };
  }
}

function parseIcsDateValue(rawVal) {
  const clean = String(rawVal || '').trim();
  const dateOnly = clean.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (dateOnly) {
    const dt = new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 0, 0, 0);
    return {
      dateObj: dt,
      isAllDay: true,
      display: `${dateOnly[1]}/${dateOnly[2]}/${dateOnly[3]}（全天）`
    };
  }

  const dtMatch = clean.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (dtMatch) {
    const [, y, m, d, hh, mm, ss, isUtc] = dtMatch;
    const dt = isUtc
      ? new Date(Date.UTC(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss)))
      : new Date(Number(y), Number(m) - 1, Number(d), Number(hh), Number(mm), Number(ss));

    const taipeiStr = dt.toLocaleString('zh-TW', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    });
    return { dateObj: dt, isAllDay: false, display: taipeiStr };
  }
  return null;
}

function unescapeIcsText(str) {
  return String(str || '')
    .replace(/\\n/gi, ' ')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\')
    .trim();
}

function parseIcsEvents(icsText, calendarLabel, daysAhead = 7) {
  const unfolded = String(icsText || '').replace(/\r?\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
  const cutoff = new Date(startOfToday.getTime() + daysAhead * 24 * 60 * 60 * 1000);

  const events = [];
  let cur = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line === 'BEGIN:VEVENT') {
      cur = {};
      continue;
    }
    if (line === 'END:VEVENT' && cur) {
      if (cur.status !== 'CANCELLED' && cur.dtstartObj) {
        if (cur.dtstartObj >= startOfToday && cur.dtstartObj <= cutoff) {
          events.push({
            calendar: calendarLabel,
            summary: cur.summary || '(無標題行程)',
            start: cur.startDisplay,
            end: cur.endDisplay || '',
            location: cur.location || '',
            description: cur.description ? cur.description.slice(0, 120) : '',
            sortTs: cur.dtstartObj.getTime()
          });
        }
      }
      cur = null;
      continue;
    }
    if (!cur) continue;

    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const propPart = line.slice(0, colonIdx).toUpperCase();
    const valPart = line.slice(colonIdx + 1);
    const propName = propPart.split(';')[0];

    if (propName === 'SUMMARY') cur.summary = unescapeIcsText(valPart);
    else if (propName === 'LOCATION') cur.location = unescapeIcsText(valPart);
    else if (propName === 'DESCRIPTION') cur.description = unescapeIcsText(valPart);
    else if (propName === 'STATUS') cur.status = valPart.trim().toUpperCase();
    else if (propName === 'DTSTART') {
      const parsed = parseIcsDateValue(valPart);
      if (parsed) {
        cur.dtstartObj = parsed.dateObj;
        cur.startDisplay = parsed.display;
      }
    } else if (propName === 'DTEND') {
      const parsed = parseIcsDateValue(valPart);
      if (parsed) cur.endDisplay = parsed.display;
    }
  }

  return events;
}

async function parseSingleGoogleCalendarLink(linkItem, daysAhead = 7) {
  const icsFetch = await fetchIcsRawText(linkItem.url);
  if (icsFetch.ok) {
    const events = parseIcsEvents(icsFetch.icsText, linkItem.label || 'Google 日曆', daysAhead);
    return { status: 'ok', label: linkItem.label, url: linkItem.url, events };
  }

  const webRes = await fetchDirectUrlContent(linkItem.url);
  return {
    status: 'web_fallback',
    label: linkItem.label,
    url: linkItem.url,
    events: [],
    rawContent: webRes.content || ''
  };
}

async function readBoundGoogleCalendars(accountKey, daysAhead = 7) {
  const profiles = getProfileLinks(accountKey);
  const calLinks = profiles.gcal || [];
  if (!calLinks.length) {
    return {
      status: 'not_bound',
      message: '尚未綁定任何 Google 日曆連結。請點擊「連結應用程式」→ 在「Google 日曆」貼上 iCal (.ics) 秘密網址、公開網址或日曆 ID（可綁定多組日曆）。'
    };
  }

  const results = await Promise.all(
    calLinks.map(item => parseSingleGoogleCalendarLink(item, daysAhead))
  );

  let allEvents = [];
  const fallbackNotes = [];
  const linkSummaries = [];

  for (const res of results) {
    linkSummaries.push({ label: res.label, url: res.url, status: res.status, eventCount: res.events.length });
    if (res.events.length) {
      allEvents = allEvents.concat(res.events);
    } else if (res.rawContent) {
      fallbackNotes.push(`【${res.label}】\n${res.rawContent.slice(0, 2000)}`);
    }
  }

  allEvents.sort((a, b) => a.sortTs - b.sortTs);
  const cleanEvents = allEvents.map(({ sortTs, ...rest }) => rest);

  return {
    status: 'ok',
    boundCalendarCount: calLinks.length,
    daysAhead,
    calendarsChecked: linkSummaries,
    totalEventsCount: cleanEvents.length,
    events: cleanEvents.length ? cleanEvents : `已讀取 ${calLinks.length} 組綁定日曆連結，未來 ${daysAhead} 天內無排定行程（若為私人日曆請確認貼上的是「iCal 格式的秘密網址」而非一般公開網址）。`,
    webFallbackText: fallbackNotes.length ? fallbackNotes.join('\n\n') : undefined
  };
}

function buildGoogleCalendarCreateUrl(summary, startTimeStr, endTimeStr, location, description) {
  const url = new URL('https://calendar.google.com/calendar/render');
  url.searchParams.set('action', 'TEMPLATE');
  url.searchParams.set('text', summary || '新行程');

  const toGcalStamp = (iso) => {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  };

  const sStamp = toGcalStamp(startTimeStr);
  let eStamp = endTimeStr ? toGcalStamp(endTimeStr) : '';
  if (sStamp && !eStamp) {
    const dStart = new Date(startTimeStr);
    eStamp = toGcalStamp(new Date(dStart.getTime() + 60 * 60 * 1000).toISOString());
  }
  if (sStamp && eStamp) {
    url.searchParams.set('dates', `${sStamp}/${eStamp}`);
  }
  if (location) url.searchParams.set('location', location);
  if (description) url.searchParams.set('details', description);
  return url.toString();
}

function runHubCalendarCreate() {
  const title = document.getElementById('hub-cal-title').value.trim();
  const dtVal = document.getElementById('hub-cal-datetime').value;
  if (!title || !dtVal) return showToast('請輸入行程名稱並選擇日期時間');

  const createUrl = buildGoogleCalendarCreateUrl(title, new Date(dtVal).toISOString(), '', '', '由 Kashin Assistant 建立');
  document.getElementById('hub-cal-title').value = '';
  closeAllFeaturesModal();
  window.open(createUrl, '_blank', 'noopener');
  showToast(`已開啟 Google 日曆新增行程視窗：${title}`);
}

async function handleGoogleCalendarTool(args, accountKey) {
  const action = String(args.action || 'list').toLowerCase();
  if (action === 'create') {
    const summary = String(args.summary || '').trim() || '新行程';
    const startTime = String(args.startTime || '').trim();
    const endTime = String(args.endTime || '').trim();
    const createUrl = buildGoogleCalendarCreateUrl(summary, startTime, endTime, args.location || '', args.description || '由 Kashin Assistant 建立');
    window.open(createUrl, '_blank', 'noopener');
    return {
      status: 'opened_create_link',
      summary,
      startTime,
      createUrl,
      message: `已為你開啟 Google 日曆新增行程視窗（${summary}），點擊儲存即可完成寫入。`
    };
  }

  const daysAhead = action === 'today' ? 1 : Math.min(Math.max(Number(args.daysAhead) || 7, 1), 30);
  return await readBoundGoogleCalendars(accountKey, daysAhead);
}

/* =========================================================================
   【精準導航與多路線規劃引擎：高精度地理編碼＋最短距離 vs 最快時間真演算】
   ========================================================================= */
function getMapsConfig(accountKey) {
  const vault = getAccountVault(accountKey);
  return vault.mapsConfig && typeof vault.mapsConfig === 'object'
    ? vault.mapsConfig
    : { linked: false, defaultOrigin: '', gpsEnabled: false, lastCoords: null };
}

function saveMapsConfigToVault(accountKey, patch) {
  const cur = getMapsConfig(accountKey);
  const next = { ...cur, ...patch, linked: true };
  saveAccountVault(accountKey, { mapsConfig: next });
  return next;
}

function saveGoogleMapsConfig() {
  const homeVal = document.getElementById('input-gmaps-home').value.trim();
  const labelVal = document.getElementById('input-gmaps-label')?.value.trim() || '';
  const profileRaw = document.getElementById('input-gmaps-profile').value.trim();
  const cur = getMapsConfig(currentUser.email);

  if (homeVal) {
    saveMapsConfigToVault(currentUser.email, { defaultOrigin: homeVal });
    document.getElementById('input-gmaps-home').value = '';
  }

  if (profileRaw) {
    const profiles = getProfileLinks(currentUser.email);
    const list = profiles.gmaps || [];
    const normalizedUrl = normalizeProfileUrl('gmaps', profileRaw);
    list.push({
      id: 'lnk-gmaps-' + Date.now(),
      label: labelVal || `地圖清單 #${list.length + 1}`,
      url: normalizedUrl
    });
    profiles.gmaps = list;
    saveProfileLinks(currentUser.email, profiles);
    saveMapsConfigToVault(currentUser.email, { defaultOrigin: cur.defaultOrigin || '' });
    if (document.getElementById('input-gmaps-label')) document.getElementById('input-gmaps-label').value = '';
    document.getElementById('input-gmaps-profile').value = '';
  }

  scheduleRefreshProfileBadges();
  showToast('Google Maps 設定與連結已儲存並同步');
}

function disconnectGoogleMapsOrigin() {
  saveAccountVault(currentUser.email, {
    mapsConfig: { linked: false, defaultOrigin: '', gpsEnabled: false, lastCoords: null }
  });
  scheduleRefreshProfileBadges();
  showToast('已清除預設出發地與 GPS 設定');
}

function getCurrentGpsPosition(timeoutMs = 6500) {
  return new Promise(resolve => {
    if (!navigator.geolocation) return resolve(null);

    const onSuccess = (pos) => {
      resolve({
        lat: Number(pos.coords.latitude.toFixed(6)),
        lng: Number(pos.coords.longitude.toFixed(6)),
        accuracy: Math.round(pos.coords.accuracy || 0),
        updatedAt: Date.now()
      });
    };

    navigator.geolocation.getCurrentPosition(
      onSuccess,
      () => {
        navigator.geolocation.getCurrentPosition(
          onSuccess,
          () => resolve(null),
          { enableHighAccuracy: false, timeout: 3000, maximumAge: 60000 }
        );
      },
      { enableHighAccuracy: true, timeout: Math.max(3500, timeoutMs - 2500), maximumAge: 15000 }
    );
  });
}

async function requestMapsGpsLocation() {
  showToast('正在取得高精度 GPS 定位...');
  const coords = await getCurrentGpsPosition(7500);
  if (!coords) {
    showToast('無法取得定位，請確認瀏覽器或 App 已開啟位置權限');
    return;
  }
  saveMapsConfigToVault(currentUser.email, {
    gpsEnabled: true,
    lastCoords: coords
  });
  scheduleRefreshProfileBadges();
  showToast(`已連結精準定位（${coords.lat}, ${coords.lng}，誤差約 ${coords.accuracy}m）`);
}

function haversineDistanceKm(lat1, lon1, lat2, lon2) {
  const toRad = d => (d * Math.PI) / 180;
  const R = 6371;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function parseLatLngString(text) {
  const m = String(text || '').trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

async function geocodePlaceSmart(query, biasCoords = null) {
  const raw = String(query || '').trim();
  if (!raw) return null;

  const directCoords = parseLatLngString(raw);
  if (directCoords) {
    return {
      lat: directCoords.lat,
      lng: directCoords.lng,
      shortName: `${directCoords.lat}, ${directCoords.lng}`,
      displayName: `GPS 座標 (${directCoords.lat}, ${directCoords.lng})`,
      source: 'gps_coords'
    };
  }

  const biasKey = biasCoords ? `${biasCoords.lat.toFixed(2)},${biasCoords.lng.toFixed(2)}` : 'none';
  const cacheKey = `geo2:${raw.toLowerCase()}@${biasKey}`;
  const cached = APP_RUNTIME_CACHE.get(cacheKey);
  if (cached) return cached;

  const isTaiwanBias = biasCoords
    ? (biasCoords.lat >= 21.5 && biasCoords.lat <= 25.5 && biasCoords.lng >= 119.5 && biasCoords.lng <= 122.5)
    : /台灣|臺灣|台北|臺北|新北|桃園|台中|臺中|台南|臺南|高雄|新竹|苗栗|彰化|南投|雲林|嘉義|屏東|宜蘭|花蓮|台東|臺東|澎湖|金門|馬祖/.test(raw);

  const nominatimTask = (async () => {
    try {
      const url = new URL('https://nominatim.openstreetmap.org/search');
      url.searchParams.set('q', raw);
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('addressdetails', '1');
      url.searchParams.set('limit', '6');
      if (isTaiwanBias && !/日本|東京|大阪|京都|韓國|首爾|美國|英國|法國|泰國|新加坡/.test(raw)) {
        url.searchParams.set('countrycodes', 'tw');
      }
      if (biasCoords) {
        const delta = 0.6;
        url.searchParams.set(
          'viewbox',
          `${biasCoords.lng - delta},${biasCoords.lat + delta},${biasCoords.lng + delta},${biasCoords.lat - delta}`
        );
      }
      const res = await fetch(url.toString(), { headers: { 'Accept-Language': 'zh-TW,zh,en' } });
      if (!res.ok) return [];
      const arr = await res.json();
      return Array.isArray(arr)
        ? arr.map(item => ({
            lat: Number(item.lat),
            lng: Number(item.lon),
            shortName: item.name || raw,
            displayName: item.display_name || raw,
            importance: Number(item.importance || 0.3),
            source: 'nominatim'
          }))
        : [];
    } catch (e) {
      return [];
    }
  })();

  const photonTask = (async () => {
    try {
      const url = new URL('https://photon.komoot.io/api/');
      url.searchParams.set('q', raw);
      url.searchParams.set('limit', '6');
      if (biasCoords) {
        url.searchParams.set('lat', String(biasCoords.lat));
        url.searchParams.set('lon', String(biasCoords.lng));
      }
      const res = await fetch(url.toString());
      if (!res.ok) return [];
      const data = await res.json();
      const features = Array.isArray(data?.features) ? data.features : [];
      return features.map(f => {
        const p = f.properties || {};
        const [lng, lat] = f.geometry?.coordinates || [0, 0];
        const parts = [p.country, p.state, p.city || p.county, p.district, p.street, p.name].filter(Boolean);
        return {
          lat: Number(lat),
          lng: Number(lng),
          shortName: p.name || raw,
          displayName: parts.join(' ') || raw,
          importance: 0.45,
          source: 'photon'
        };
      });
    } catch (e) {
      return [];
    }
  })();

  const [nomList, phoList] = await Promise.all([nominatimTask, photonTask]);
  const candidates = [...nomList, ...phoList].filter(c => Number.isFinite(c.lat) && Number.isFinite(c.lng) && (c.lat !== 0 || c.lng !== 0));

  if (!candidates.length) return null;

  let best = candidates[0];
  let bestScore = -Infinity;

  for (const c of candidates) {
    let score = c.importance * 10;
    const inTw = c.lat >= 21.5 && c.lat <= 25.5 && c.lng >= 119.5 && c.lng <= 122.5;
    if (isTaiwanBias && inTw) score += 25;

    if (biasCoords) {
      const distKm = haversineDistanceKm(biasCoords.lat, biasCoords.lng, c.lat, c.lng);
      score += 40 / (1 + distKm / 8);
    }

    if (c.displayName.includes(raw) || c.shortName.includes(raw)) {
      score += 8;
    }

    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }

  APP_RUNTIME_CACHE.set(cacheKey, best, 600000);
  return best;
}

function translateOsrmStep(step) {
  const m = step.maneuver || {};
  const type = m.type || '';
  const mod = m.modifier || '';
  const roadName = (step.name || '').trim();
  const distM = Math.round(step.distance || 0);
  const distLabel = distM >= 1000 ? `${(distM / 1000).toFixed(1)} 公里` : `${distM} 公尺`;

  const modMap = {
    'left': '左轉',
    'slight left': '靠左微轉',
    'sharp left': '向左急轉',
    'right': '右轉',
    'slight right': '靠右微轉',
    'sharp right': '向右急轉',
    'uturn': '迴轉',
    'straight': '直行'
  };

  if (type === 'arrive') {
    return `抵達目的地${roadName ? `（${roadName}）` : ''}`;
  }
  if (type === 'depart') {
    return roadName ? `從「${roadName}」出發前進（${distLabel}）` : `出發直行（${distLabel}）`;
  }
  if (type === 'roundabout' || type === 'rotary') {
    const exitNo = m.exit ? `第 ${m.exit} 出口` : '';
    return `進入圓環並從${exitNo}駛出${roadName ? `進入「${roadName}」` : ''}（${distLabel}）`;
  }

  const action = modMap[mod] || '沿道路前進';
  if (roadName) {
    return `${action}進入「${roadName}」（${distLabel}）`;
  }
  return `${action}（${distLabel}）`;
}

function summarizeOsrmRoute(route, modeLabel) {
  const distanceKm = Number((route.distance / 1000).toFixed(2));
  const durationMin = Math.max(1, Math.round(route.duration / 60));
  const legs = Array.isArray(route.legs) ? route.legs : [];
  const rawSteps = legs.flatMap(l => Array.isArray(l.steps) ? l.steps : []);

  const stepTexts = [];
  const roadSet = new Set();
  const waypointCoords = [];

  rawSteps.forEach((st, idx) => {
    const rName = (st.name || '').trim();
    if (rName && !/^無名/.test(rName)) roadSet.add(rName);

    if (idx === 0 || idx === rawSteps.length - 1 || (st.distance || 0) >= 20) {
      stepTexts.push(translateOsrmStep(st));
    }

    const loc = st.maneuver?.location;
    if (Array.isArray(loc) && loc.length === 2 && idx > 0 && idx < rawSteps.length - 1) {
      waypointCoords.push(`${loc[1].toFixed(5)},${loc[0].toFixed(5)}`);
    }
  });

  const sampledWaypoints = [];
  if (waypointCoords.length > 0) {
    const picks = [
      Math.floor(waypointCoords.length * 0.25),
      Math.floor(waypointCoords.length * 0.5),
      Math.floor(waypointCoords.length * 0.75)
    ];
    Array.from(new Set(picks)).forEach(i => {
      if (waypointCoords[i]) sampledWaypoints.push(waypointCoords[i]);
    });
  }

  return {
    modeLabel,
    distanceKm,
    distanceText: `${distanceKm.toFixed(1)} 公里`,
    durationMin,
    durationText: durationMin >= 60
      ? `${Math.floor(durationMin / 60)} 小時 ${durationMin % 60} 分鐘`
      : `約 ${durationMin} 分鐘`,
    mainRoads: Array.from(roadSet).slice(0, 5),
    steps: stepTexts.slice(0, 14),
    waypointsParam: sampledWaypoints.join('|')
  };
}

async function fetchOsrmRoutesByProfile(profile, originPoint, destPoint) {
  const cacheKey = `osrm3:${profile}:${originPoint.lat.toFixed(5)},${originPoint.lng.toFixed(5)}->${destPoint.lat.toFixed(5)},${destPoint.lng.toFixed(5)}`;
  const cached = APP_RUNTIME_CACHE.get(cacheKey);
  if (cached) return cached;

  try {
    const url = `https://router.project-osrm.org/route/v1/${profile}/${originPoint.lng},${originPoint.lat};${destPoint.lng},${destPoint.lat}?alternatives=3&steps=true&overview=false`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7000);
    const res = await fetch(url, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json();
    if (!Array.isArray(data.routes) || !data.routes.length) return null;

    APP_RUNTIME_CACHE.set(cacheKey, data.routes, 600000);
    return data.routes;
  } catch (e) {
    return null;
  }
}

function buildGoogleMapsDirectionUrl(origin, destination, travelmode, waypoints = '') {
  const url = new URL('https://www.google.com/maps/dir/');
  url.searchParams.set('api', '1');
  if (origin) url.searchParams.set('origin', origin);
  url.searchParams.set('destination', destination);
  url.searchParams.set('travelmode', travelmode || 'driving');
  if (waypoints && travelmode !== 'transit') {
    url.searchParams.set('waypoints', waypoints);
  }
  url.searchParams.set('dir_action', 'navigate');
  return url.toString();
}

function renderRouteComparisonCard(routeBundle) {
  const chatEl = document.getElementById('chat');
  if (!chatEl || !routeBundle) return;

  const {
    originTitle,
    destTitle,
    shortestDriving,
    fastestDriving,
    walkingRoute,
    detourWarning,
    urls
  } = routeBundle;

  const safeShortestUrl = safeHrefUrl(urls?.shortestDriving);
  const safeFastestUrl = safeHrefUrl(urls?.fastestDriving);
  const safeTransitUrl = safeHrefUrl(urls?.transit);
  const safeWalkingUrl = safeHrefUrl(urls?.walking);

  const card = document.createElement('div');
  card.className = 'route-compare-card obsidian-panel';

  const shortRoads = shortestDriving?.mainRoads?.length
    ? `行經：${shortestDriving.mainRoads.map(escapeHtml).join(' → ')}`
    : '直接路徑';

  const fastRoads = fastestDriving?.mainRoads?.length
    ? `行經：${fastestDriving.mainRoads.map(escapeHtml).join(' → ')}`
    : '高速/主幹道優先';

  const stepsHtml = (shortestDriving?.steps || [])
    .map((s, i) => `<li>${i + 1}. ${escapeHtml(s)}</li>`)
    .join('');

  card.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;">
      <strong style="font-size:13px;color:#dbeafe;">🧭 精準路線演算比對（已校準座標）</strong>
      <span class="app-badge connected" style="font-size:10px;">防繞路鎖定</span>
    </div>
    <div style="font-size:11.5px;color:#93c5fd;line-height:1.45;margin-bottom:8px;">
      <div><strong>起點：</strong>${escapeHtml(originTitle)}</div>
      <div><strong>終點：</strong>${escapeHtml(destTitle)}</div>
    </div>

    ${shortestDriving ? `
      <div class="route-option-row">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span class="route-badge-shortest">📏 真正最短距離</span>
          <strong style="font-size:12.5px;color:#6ee7b7;">${escapeHtml(shortestDriving.distanceText)} ｜ ${escapeHtml(shortestDriving.durationText)}</strong>
        </div>
        <div style="font-size:11px;color:var(--text-secondary);margin-top:3px;">${shortRoads}</div>
      </div>
    ` : ''}

    ${fastestDriving && detourWarning ? `
      <div class="route-option-row" style="border-color:rgba(56,189,248,0.4);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span class="route-badge-fastest">⚡ 最快抵達（略繞遠路）</span>
          <strong style="font-size:12.5px;color:#dbeafe;">${escapeHtml(fastestDriving.distanceText)} ｜ ${escapeHtml(fastestDriving.durationText)}</strong>
        </div>
        <div style="font-size:11px;color:#7dd3fc;margin-top:3px;">${escapeHtml(detourWarning)}（${fastRoads}）</div>
      </div>
    ` : ''}

    ${walkingRoute ? `
      <div class="route-option-row">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <span style="font-size:11px;font-weight:700;color:#60a5fa;">🚶 步行直達</span>
          <strong style="font-size:12px;color:#dbeafe;">${escapeHtml(walkingRoute.distanceText)} ｜ ${escapeHtml(walkingRoute.durationText)}</strong>
        </div>
      </div>
    ` : ''}

    ${stepsHtml ? `
      <details class="route-steps-details">
        <summary style="font-size:11.5px;color:#dbeafe;cursor:pointer;font-weight:600;">查看最短路線逐段真實路名指引（共 ${shortestDriving.steps.length} 步）</summary>
        <ol style="margin:6px 0 0 16px;padding:0;font-size:11px;color:var(--text-secondary);line-height:1.55;">
          ${stepsHtml}
        </ol>
      </details>
    ` : ''}

    <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:9px;">
      ${safeShortestUrl ? `<a href="${escapeHtml(safeShortestUrl)}" target="_blank" rel="noopener" class="pill-btn active spring-btn" style="font-size:11px;padding:5px 10px;text-decoration:none;">導航最短路線</a>` : ''}
      ${safeFastestUrl && safeFastestUrl !== safeShortestUrl ? `<a href="${escapeHtml(safeFastestUrl)}" target="_blank" rel="noopener" class="pill-btn spring-btn" style="font-size:11px;padding:5px 10px;text-decoration:none;">導航最快路線</a>` : ''}
      ${safeTransitUrl ? `<a href="${escapeHtml(safeTransitUrl)}" target="_blank" rel="noopener" class="pill-btn spring-btn" style="font-size:11px;padding:5px 10px;text-decoration:none;">大眾運輸</a>` : ''}
      ${safeWalkingUrl ? `<a href="${escapeHtml(safeWalkingUrl)}" target="_blank" rel="noopener" class="pill-btn spring-btn" style="font-size:11px;padding:5px 10px;text-decoration:none;">步行導航</a>` : ''}
    </div>
  `;

  chatEl.appendChild(card);
  if (typeof window.smoothScrollChat120Hz === 'function') {
    window.smoothScrollChat120Hz(false);
  }
}

async function handlePlanCompleteRoute(args, accountKey) {
  const destinationRaw = String(args.destination || '').trim();
  const mapsCfg = getMapsConfig(accountKey);
  const explicitOriginRaw = String(args.origin || '').trim();
  let originPoint = null;
  let originSource = '';
  let originSourceType = '';

  if (explicitOriginRaw) {
    originPoint = await geocodePlaceSmart(explicitOriginRaw, mapsCfg.lastCoords || null);
    originSource = '使用者指定出發地';
    originSourceType = 'explicit';
  } else {
    const freshCoords = await getCurrentGpsPosition(5500);
    if (freshCoords) {
      saveMapsConfigToVault(accountKey, { gpsEnabled: true, lastCoords: freshCoords });
      originPoint = {
        lat: freshCoords.lat,
        lng: freshCoords.lng,
        shortName: '目前高精度 GPS 位置',
        displayName: `目前所在位置 (${freshCoords.lat}, ${freshCoords.lng})`
      };
      originSource = `高精度 GPS 定位（誤差約 ${freshCoords.accuracy}m）`;
      originSourceType = 'gps';
    } else if (mapsCfg.defaultOrigin) {
      originPoint = await geocodePlaceSmart(mapsCfg.defaultOrigin, mapsCfg.lastCoords || null);
      originSource = '已綁定 Google Maps 預設出發地';
      originSourceType = 'default_origin';
    } else if (mapsCfg.lastCoords) {
      originPoint = {
        lat: mapsCfg.lastCoords.lat,
        lng: mapsCfg.lastCoords.lng,
        shortName: '最近一次定位位置',
        displayName: `最近一次定位 (${mapsCfg.lastCoords.lat}, ${mapsCfg.lastCoords.lng})`
      };
      originSource = '最近一次 GPS 定位';
      originSourceType = 'last_coords';
    }
  }

  const destPoint = await geocodePlaceSmart(destinationRaw, originPoint);

  let shortestDriving = null;
  let fastestDriving = null;
  let walkingRoute = null;
  let detourWarning = '';
  let straightKm = null;

  if (originPoint && destPoint) {
    straightKm = Number(haversineDistanceKm(originPoint.lat, originPoint.lng, destPoint.lat, destPoint.lng).toFixed(2));

    // 防呆：出發地與目的地直線距離小於 50 公尺（例如未取得 GPS 而預設起終點皆為住家）
    if (straightKm < 0.05) {
      return {
        status: 'same_origin_destination',
        verifiedOrigin: originPoint.displayName,
        verifiedDestination: destPoint.displayName,
        straightLineDistanceKm: straightKm,
        instructionForAI: '尚未取得目前 GPS 定位（或出發地與目的地同為住家），距離小於 50 公尺。嚴禁編造「無繞路」或「請依循周邊道路指示」，請直接告知使用者開啟定位權限或指定目前所在位置（例如「從○○出發去住家」）。'
      };
    }

    const [drivingRoutes, footRoutes] = await Promise.all([
      fetchOsrmRoutesByProfile('driving', originPoint, destPoint),
      straightKm <= 8 ? fetchOsrmRoutesByProfile('foot', originPoint, destPoint) : Promise.resolve(null)
    ]);

    if (drivingRoutes && drivingRoutes.length > 0) {
      const byDistance = [...drivingRoutes].sort((a, b) => a.distance - b.distance);
      const byDuration = [...drivingRoutes].sort((a, b) => a.duration - b.duration);

      shortestDriving = summarizeOsrmRoute(byDistance[0], '最短距離路線');
      fastestDriving = summarizeOsrmRoute(byDuration[0], '最快時間路線');

      const extraKm = Number((fastestDriving.distanceKm - shortestDriving.distanceKm).toFixed(1));
      const savedMin = shortestDriving.durationMin - fastestDriving.durationMin;
      if (extraKm >= 0.4) {
        detourWarning = savedMin > 0
          ? `比最短路線多繞 ${extraKm} 公里，可省約 ${savedMin} 分鐘`
          : `比最短路線多繞 ${extraKm} 公里，且時間並未更快（建議直接走最短路線）`;
      }
    }

    if (footRoutes && footRoutes.length > 0) {
      const shortestFoot = [...footRoutes].sort((a, b) => a.distance - b.distance)[0];
      walkingRoute = summarizeOsrmRoute(shortestFoot, '步行直達路線');
    }
  }

  const useOriginInUrl = (originSourceType === 'explicit' || originSourceType === 'gps');
  const originCoordParam = (useOriginInUrl && originPoint)
    ? `${originPoint.lat},${originPoint.lng}`
    : (originSourceType === 'explicit' ? explicitOriginRaw : '');
  const destCoordParam = destPoint ? `${destPoint.lat},${destPoint.lng}` : destinationRaw;

  const shortestDrivingUrl = buildGoogleMapsDirectionUrl(
    originCoordParam,
    destCoordParam,
    'driving',
    useOriginInUrl ? (shortestDriving?.waypointsParam || '') : ''
  );
  const fastestDrivingUrl = buildGoogleMapsDirectionUrl(
    originCoordParam,
    destCoordParam,
    'driving',
    useOriginInUrl ? (fastestDriving?.waypointsParam || '') : ''
  );
  const transitUrl = buildGoogleMapsDirectionUrl(originCoordParam, destCoordParam, 'transit');
  const walkingUrl = buildGoogleMapsDirectionUrl(
    originCoordParam,
    destCoordParam,
    'walking',
    useOriginInUrl ? (walkingRoute?.waypointsParam || '') : ''
  );

  const originTitle = originPoint
    ? `${explicitOriginRaw || originPoint.shortName}（${originPoint.displayName}）`
    : (explicitOriginRaw || '目前所在位置');
  const destTitle = destPoint
    ? `${destinationRaw}（${destPoint.displayName}）`
    : destinationRaw;

  lastGeneratedRouteData = {
    originDisplay: explicitOriginRaw || originPoint?.shortName || '目前所在位置',
    destination: destPoint?.shortName || destinationRaw,
    transitUrl,
    drivingUrl: shortestDrivingUrl,
    walkingUrl
  };

  renderRouteComparisonCard({
    originTitle,
    destTitle,
    shortestDriving,
    fastestDriving,
    walkingRoute,
    detourWarning,
    urls: {
      shortestDriving: shortestDrivingUrl,
      fastestDriving: fastestDrivingUrl,
      transit: transitUrl,
      walking: walkingUrl
    }
  });

  const isLongDistance = straightKm !== null && straightKm > 35;
  const nowLocal = new Date().toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false });

  if (!shortestDriving) {
    return {
      status: 'no_distance_data',
      verifiedOrigin: originTitle,
      originSource,
      verifiedDestination: destTitle,
      straightLineDistanceKm: straightKm,
      instructionForAI: '目前尚未取得真實道路距離與轉彎步驟資料。嚴禁編造「經系統比對無繞路」或不存在的轉彎路名，請誠實告知缺少即時路網距離並提醒可直接點擊導航卡按鈕開啟 Google Maps。'
    };
  }

  return {
    status: 'route_verified',
    verifiedOrigin: originTitle,
    originSource,
    verifiedDestination: destTitle,
    straightLineDistanceKm: straightKm,
    preferredMode: args.travelMode || 'shortest',
    shortestDistanceRoute: shortestDriving,
    fastestTimeRoute: fastestDriving || undefined,
    detourComparison: detourWarning || '最短距離路線同時也是最快路線，無繞路問題',
    walkingOption: walkingRoute || undefined,
    needsSearchFallback: isLongDistance,
    instructionForAI: isLongDistance
      ? `這是一趟超過 35 公里的跨區域／長途行程（目前時間 ${nowLocal}）。請結合上方 verifiedOrigin、verifiedDestination 與真實距離數據，並透過 Google Search 查詢最新的高鐵／台鐵／新幹線／客運或航班即時班次與運行狀態（註明以官方即時時刻為準），不可編造未查證班次。`
      : `這是市區／短中程導航（直線距離 ${straightKm ?? '未知'} 公里）。請嚴格根據上方 shortestDistanceRoute 與 fastestTimeRoute 的真實公里數、預估時間與 steps 轉彎路名進行說明：1. 明確列出總公里數、預估時間與前 3 個以上具體轉彎路名；2. 若 detourComparison 顯示最快路線會多繞路，請誠實提醒多繞幾公里；3. 嚴禁編造公車班次時刻或不存在的站牌；4. 頁面下方已自動渲染「精準路線演算比對卡」與導航按鈕，無需貼上冗長網址。`
  };
}

function swapHubRouteInputs() {
  const oInp = document.getElementById('hub-route-origin');
  const dInp = document.getElementById('hub-route-dest');
  if (!oInp || !dInp) return;
  const tmp = oInp.value;
  oInp.value = dInp.value;
  dInp.value = tmp;
  showToast('已互換出發地與目的地');
}

function runHubRoutePlan() {
  const origin = document.getElementById('hub-route-origin').value.trim();
  const dest = document.getElementById('hub-route-dest').value.trim();
  const mode = document.getElementById('hub-route-mode')?.value || 'shortest';
  if (!dest) return showToast('請輸入目的地名稱或地址');

  const modeHintMap = {
    shortest: '優先比對最短距離路線（不繞遠路）',
    fastest: '優先比對最快抵達路線',
    transit: '大眾運輸轉乘規劃',
    walking: '步行直達路線'
  };

  document.getElementById('hub-route-origin').value = '';
  document.getElementById('hub-route-dest').value = '';
  closeAllFeaturesModal();

  input.value = origin
    ? `我要從「${origin}」去「${dest}」，請${modeHintMap[mode] || '規劃精準路線'}`
    : `我要去「${dest}」，請${modeHintMap[mode] || '規劃精準路線'}`;
  send();
}

/* =========================================================================
   【Spotify 背景跳轉播放】
   ========================================================================= */
function triggerSpotifyBackgroundPlay(query) {
  const q = String(query || '').trim();
  const profiles = getProfileLinks(currentUser.email);
  let targetUrl = '';
  if (!q && profiles.spotify && profiles.spotify.length > 0) {
    targetUrl = safeHrefUrl(profiles.spotify[0].url);
  }
  if (!targetUrl) {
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
   【國際城市與台灣縣市天氣查詢 + 低功耗排程系統通知】
   ========================================================================= */
async function fetchGlobalWeatherData(locationName) {
  const loc = String(locationName || '台南市').trim();
  const cacheKey = `weather:${loc.toLowerCase()}`;
  const cached = APP_RUNTIME_CACHE.get(cacheKey);
  if (cached) return cached;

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

  const result = {
    status: 'ok',
    location: `${place.name}${place.admin1 ? '・' + place.admin1 : ''}（${place.country || ''}）`,
    temperature: `${cur.temperature_2m}°C`,
    apparentTemperature: `${cur.apparent_temperature}°C`,
    humidity: `${cur.relative_humidity_2m}%`,
    windSpeed: `${cur.wind_speed_10m} km/h`,
    todayHighLow: `${daily.temperature_2m_min?.[0] ?? ''}°C ~ ${daily.temperature_2m_max?.[0] ?? ''}°C`,
    rainProbability: `${daily.precipitation_probability_max?.[0] ?? 0}%`
  };
  APP_RUNTIME_CACHE.set(cacheKey, result, 300000);
  return result;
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
  if (typeof weatherNotifyTimer !== 'undefined' && weatherNotifyTimer) {
    clearInterval(weatherNotifyTimer);
    weatherNotifyTimer = null;
  }
  if (!currentUser.email) return;

  const initialVault = getAccountVault(currentUser.email);
  if (!initialVault.weatherSchedule || !initialVault.weatherSchedule.enabled) return;

  weatherNotifyTimer = setInterval(async () => {
    if (!currentUser.email) return;
    const vault = getAccountVault(currentUser.email);
    const sched = vault.weatherSchedule;
    if (!sched || !sched.enabled || !sched.time) {
      clearInterval(weatherNotifyTimer);
      weatherNotifyTimer = null;
      return;
    }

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
  }, 60000);
}

/* =========================================================================
   【Google Maps 帳戶收藏地點分類（洲 → 國家 → 縣市）】
   ========================================================================= */
const LOCATION_CLASSIFY_RULES = [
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

function inferLocationHierarchy(placeRaw) {
  const s = String(placeRaw || '').trim();
  for (let i = 0; i < LOCATION_CLASSIFY_RULES.length; i++) {
    const r = LOCATION_CLASSIFY_RULES[i];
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

  const chunks = [];
  for (const [continent, countries] of Object.entries(tree)) {
    chunks.push(`<div style="margin-bottom:6px;"><strong style="color:#38bdf8;">🌍 ${escapeHtml(continent)}</strong>`);
    for (const [country, cities] of Object.entries(countries)) {
      chunks.push(`<div style="padding-left:14px;"><strong style="color:#60a5fa;">🏳️ ${escapeHtml(country)}</strong>`);
      for (const [city, places] of Object.entries(cities)) {
        chunks.push(`<div style="padding-left:14px;color:#dbeafe;">📍 ${escapeHtml(city)}：${places.map(escapeHtml).join('、')}</div>`);
      }
      chunks.push(`</div>`);
    }
    chunks.push(`</div>`);
  }
  box.innerHTML = chunks.join('');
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
  scheduleRefreshProfileBadges();
  renderHubEmails();
  showToast('已綁定郵箱並同步至帳號');
}

function removeBoundEmailAccount(addr) {
  const list = getBoundEmails().filter(e => e.email !== addr);
  saveAccountVault(currentUser.email, { boundEmails: list });
  scheduleRefreshProfileBadges();
  renderHubEmails();
  showToast('已移除郵箱帳號');
}

function openEmailComposeWindow(provider, emailAddr, toAddr, subject, body) {
  const p = String(provider || '').toLowerCase();
  const safeAddr = String(emailAddr || '');
  let url = '';
  if (p === 'gmail' || safeAddr.endsWith('@gmail.com')) {
    url = `https://mail.google.com/mail/?view=cm&fs=1&authuser=${encodeURIComponent(safeAddr)}&to=${encodeURIComponent(toAddr || '')}&su=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(body || '')}`;
  } else if (p === 'outlook' || /(outlook|hotmail|live)\./i.test(safeAddr)) {
    url = `https://outlook.live.com/mail/0/deeplink/compose?to=${encodeURIComponent(toAddr || '')}&subject=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(body || '')}`;
  } else {
    url = `mailto:${encodeURIComponent(toAddr || '')}?subject=${encodeURIComponent(subject || '')}&body=${encodeURIComponent(body || '')}`;
  }
  if (/^(https?:|mailto:)/i.test(url)) {
    window.open(url, '_blank', 'noopener');
  }
}

function renderHubEmails() {
  const container = document.getElementById('hub-email-list');
  if (!container) return;
  const list = getBoundEmails();
  if (!list.length) {
    container.innerHTML = `<span style="font-size:11px;color:var(--text-secondary);">尚未綁定額外信箱（預設使用 ${escapeHtml(currentUser.email)}）。</span>
      <button class="pill-btn active spring-btn" style="font-size:11px;padding:4px 10px;" onclick="openEmailComposeWindow('gmail',${safeJsArg(currentUser.email)},'','','')">開啟 Gmail 發信</button>`;
    return;
  }
  container.innerHTML = list.map(item => `
    <button class="pill-btn active spring-btn" style="font-size:11px;padding:5px 10px;" onclick="openEmailComposeWindow(${safeJsArg(item.provider)},${safeJsArg(item.email)},'','','')">
      ✉️ ${escapeHtml(item.email)}（前往發信）
    </button>
  `).join('');
}

/* =========================================================================
   【全功能中心與連結應用程式彈窗控制及界面渲染】
   ========================================================================= */
let __badgeRefreshRaf = null;
function scheduleRefreshProfileBadges() {
  if (__badgeRefreshRaf) return;
  __badgeRefreshRaf = requestAnimationFrame(() => {
    __badgeRefreshRaf = null;
    refreshProfileBadges();
  });
}

function openAllFeaturesModal() {
  const modal = document.getElementById('all-features-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  modal.classList.add('open');
  void modal.offsetHeight;

  const dtInput = document.getElementById('hub-cal-datetime');
  if (dtInput && !dtInput.value) {
    const nextHour = new Date(Date.now() + 60 * 60 * 1000);
    const localIso = new Date(nextHour.getTime() - nextHour.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
    dtInput.value = localIso;
  }

  if (currentUser?.email && typeof getAccountVault === 'function') {
    const vault = getAccountVault(currentUser.email);
    if (vault.weatherSchedule?.city) {
      const cityInput = document.getElementById('hub-weather-city');
      if (cityInput && !cityInput.value) cityInput.value = vault.weatherSchedule.city;
    }
    if (vault.weatherSchedule?.time) {
      const timeInput = document.getElementById('hub-weather-notify-time');
      if (timeInput) timeInput.value = vault.weatherSchedule.time;
    }
  }

  if (typeof renderHubEmails === 'function') renderHubEmails();
  if (typeof renderMapTree === 'function') renderMapTree();
}

function closeAllFeaturesModal() {
  const modal = document.getElementById('all-features-modal');
  if (modal) modal.classList.remove('open');
}

function openAppsModal() {
  const modal = document.getElementById('apps-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  modal.classList.add('open');
  void modal.offsetHeight;
  refreshProfileBadges();
}

function closeAppsModal() {
  const modal = document.getElementById('apps-modal');
  if (modal) modal.classList.remove('open');
}

function renderMultiLinkListHtml(appId, list) {
  if (!Array.isArray(list) || !list.length) return '';
  return list.map(item => `
    <div class="bound-link-preview">
      <div style="min-width:0;flex:1;">
        <div style="font-weight:600;color:#dbeafe;font-size:11.5px;">${escapeHtml(item.label || '已綁定連結')}</div>
        <div style="font-size:10.5px;color:#93c5fd;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(item.url)}</div>
      </div>
      <div style="display:flex;gap:4px;flex-shrink:0;">
        <button class="pill-btn active spring-btn" style="padding:2px 8px;font-size:10px;" onclick="triggerSingleLinkRead(${safeJsArg(appId)},${safeJsArg(item.id)})">讀取</button>
        <button class="pill-btn danger spring-btn" style="padding:2px 8px;font-size:10px;" onclick="removeProfileLink(${safeJsArg(appId)},${safeJsArg(item.id)})">解除</button>
      </div>
    </div>
  `).join('');
}

function refreshProfileBadges() {
  const modal = document.getElementById('apps-modal');
  if (modal && !modal.classList.contains('open')) return;

  const customApps = getCustomApps(currentUser.email);
  const totalCustomLinks = customApps.reduce((sum, g) => sum + (g.links?.length || 0), 0);
  const customBadge = document.getElementById('badge-custom-apps');
  const customPreview = document.getElementById('preview-custom-apps');
  if (customBadge && customPreview) {
    customBadge.textContent = `${customApps.length} 程式 / ${totalCustomLinks} 連結`;
    customBadge.classList.toggle('connected', totalCustomLinks > 0);
    customPreview.innerHTML = customApps.map(group => `
      <div class="bound-link-preview" style="flex-direction:column;align-items:stretch;gap:6px;background:rgba(29,78,216,0.18);">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;">
          <strong style="color:#dbeafe;font-size:12.5px;">📱 ${escapeHtml(group.name)}（${group.links.length} 組連結）</strong>
          <div style="display:flex;gap:4px;flex-wrap:wrap;">
            <button class="pill-btn active spring-btn" style="padding:2px 8px;font-size:10px;" onclick="promptAddLinkToCustomApp(${safeJsArg(group.id)})">＋ 新增連結</button>
            <button class="pill-btn spring-btn" style="padding:2px 8px;font-size:10px;" onclick="reScanCustomAppGroup(${safeJsArg(group.id)})">全部讀取</button>
            <button class="pill-btn danger spring-btn" style="padding:2px 8px;font-size:10px;" onclick="removeCustomAppGroup(${safeJsArg(group.id)})">移除程式</button>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;gap:4px;">
          ${group.links.map(lnk => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:5px 8px;border-radius:10px;background:rgba(7,14,30,0.72);border:1px solid rgba(148,163,184,0.14);">
              <div style="min-width:0;flex:1;">
                <div style="font-size:11px;font-weight:600;color:#ffffff;">${escapeHtml(lnk.label)}</div>
                <div style="font-size:10px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(lnk.url)}</div>
              </div>
              <div style="display:flex;gap:4px;flex-shrink:0;">
                <button class="pill-btn active spring-btn" style="padding:2px 7px;font-size:10px;" onclick="reScanCustomAppLink(${safeJsArg(group.id)},${safeJsArg(lnk.id)})">讀取</button>
                <button class="pill-btn spring-btn" style="padding:2px 7px;font-size:10px;" onclick="openExternalAppSafe(${safeJsArg(lnk.url)})">開啟</button>
                <button class="pill-btn danger spring-btn" style="padding:2px 7px;font-size:10px;" onclick="removeCustomAppLink(${safeJsArg(group.id)},${safeJsArg(lnk.id)})">×</button>
              </div>
            </div>
          `).join('')}
        </div>
      </div>
    `).join('');
  }

  const autoPrompts = getAutoPrompts(currentUser.email);
  const autoWrap = document.getElementById('preview-auto-prompts-wrap');
  const autoList = document.getElementById('preview-auto-prompts');
  if (autoWrap && autoList) {
    if (autoPrompts.length > 0) {
      autoWrap.classList.remove('hidden');
      autoList.innerHTML = autoPrompts.map(ap => `
        <div class="bound-link-preview" style="background:rgba(14,165,233,0.14);border-color:rgba(56,189,248,0.38);">
          <div style="min-width:0;flex:1;">
            <div style="font-weight:600;color:#ffffff;">${escapeHtml(ap.title)}</div>
            <div style="font-size:10px;color:var(--text-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(ap.prompt)}</div>
          </div>
          <div style="display:flex;gap:4px;flex-shrink:0;">
            <button class="pill-btn active spring-btn" style="padding:2px 8px;font-size:10px;" onclick="triggerAutoPromptFromModal(${safeJsArg(ap.prompt)})">執行</button>
            <button class="pill-btn danger spring-btn" style="padding:2px 7px;font-size:10px;" onclick="removeAutoPrompt(${safeJsArg(ap.id)})">×</button>
          </div>
        </div>
      `).join('');
    } else {
      autoWrap.classList.add('hidden');
    }
  }

  const profiles = getProfileLinks(currentUser.email);

  const gcalLinks = profiles.gcal || [];
  const gcalBadge = document.getElementById('badge-gcal');
  const gcalPreview = document.getElementById('preview-gcal');
  if (gcalBadge && gcalPreview) {
    gcalBadge.textContent = `${gcalLinks.length} 組連結`;
    gcalBadge.classList.toggle('connected', gcalLinks.length > 0);
    gcalPreview.innerHTML = renderMultiLinkListHtml('gcal', gcalLinks);
  }

  const mapsCfg = getMapsConfig(currentUser.email);
  const gmapsLinks = profiles.gmaps || [];
  const gmapsBadge = document.getElementById('badge-gmaps');
  const gmapsStatus = document.getElementById('preview-gmaps-status');
  const gmapsPreview = document.getElementById('preview-gmaps');
  if (gmapsBadge && gmapsStatus && gmapsPreview) {
    const hasOrigin = Boolean(mapsCfg.defaultOrigin || (mapsCfg.gpsEnabled && mapsCfg.lastCoords));
    const isLinked = hasOrigin || gmapsLinks.length > 0;
    gmapsBadge.textContent = isLinked ? `已連結（${gmapsLinks.length} 組地圖）` : '未連結';
    gmapsBadge.classList.toggle('connected', isLinked);

    if (hasOrigin) {
      const parts = [];
      if (mapsCfg.defaultOrigin) parts.push(`預設起點：${mapsCfg.defaultOrigin}`);
      if (mapsCfg.gpsEnabled && mapsCfg.lastCoords) parts.push(`GPS：${mapsCfg.lastCoords.lat}, ${mapsCfg.lastCoords.lng}`);
      gmapsStatus.classList.remove('hidden');
      gmapsStatus.innerHTML = `
        <span>${escapeHtml(parts.join(' ｜ '))}</span>
        <button class="pill-btn danger spring-btn" style="padding:2px 8px;font-size:10px;" onclick="disconnectGoogleMapsOrigin()">清除起點</button>
      `;
    } else {
      gmapsStatus.classList.add('hidden');
    }
    gmapsPreview.innerHTML = renderMultiLinkListHtml('gmaps', gmapsLinks);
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
          <button class="pill-btn active spring-btn" style="padding:2px 8px;font-size:10px;" onclick="openEmailComposeWindow(${safeJsArg(e.provider)},${safeJsArg(e.email)},'','','')">發信</button>
          <button class="pill-btn danger spring-btn" style="padding:2px 8px;font-size:10px;" onclick="removeBoundEmailAccount(${safeJsArg(e.email)})">移除</button>
        </div>
      </div>
    `).join('');
  }

  const multiApps = [
    { key: 'spotify', badgeId: 'badge-spotify', previewId: 'preview-spotify' },
    { key: 'youtube', badgeId: 'badge-youtube', previewId: 'preview-youtube' },
    { key: 'instagram', badgeId: 'badge-ig', previewId: 'preview-ig' },
    { key: 'threads', badgeId: 'badge-threads', previewId: 'preview-threads' }
  ];

  multiApps.forEach(item => {
    const list = profiles[item.key] || [];
    const badge = document.getElementById(item.badgeId);
    const preview = document.getElementById(item.previewId);
    if (!badge || !preview) return;

    badge.textContent = `${list.length} 組連結`;
    badge.classList.toggle('connected', list.length > 0);
    preview.innerHTML = renderMultiLinkListHtml(item.key, list);
  });

  const gasInput = document.getElementById('input-gas-url') || document.getElementById('cloud-sync-url-input');
  if (gasInput && (!gasInput.value.trim() || gasInput.value.indexOf(RETIRED_GAS_TOKEN) !== -1)) {
    gasInput.value = FIXED_GAS_CLOUD_URL;
  }

  const cloudBadge = document.getElementById('badge-cloud');
  if (cloudBadge) {
    cloudBadge.textContent = '雲端同步中';
    cloudBadge.classList.add('connected');
  }
}

async function saveProfileLink(appId) {
  const urlEl = document.getElementById(`input-${appId}-profile`);
  const labelEl = document.getElementById(`input-${appId}-label`);
  if (!urlEl) return;

  const normalized = normalizeProfileUrl(appId, urlEl.value);
  if (!normalized) return showToast('請貼上連結網址或輸入帳號／日曆 ID');

  const labelMap = {
    gcal: 'Google 日曆',
    gmaps: 'Google Maps',
    youtube: 'YouTube',
    spotify: 'Spotify',
    instagram: 'Instagram',
    threads: 'Threads'
  };

  const profiles = getProfileLinks(currentUser.email);
  const list = profiles[appId] || [];
  const customLabel = labelEl ? labelEl.value.trim() : '';
  const newItem = {
    id: `lnk-${appId}-${Date.now()}`,
    label: customLabel || `${labelMap[appId] || appId} #${list.length + 1}`,
    url: normalized
  };
  list.push(newItem);
  profiles[appId] = list;
  saveProfileLinks(currentUser.email, profiles);

  urlEl.value = '';
  if (labelEl) labelEl.value = '';
  scheduleRefreshProfileBadges();
  showToast(`已新增 ${labelMap[appId]} 連結（共 ${list.length} 組），自動讀取中...`);

  await scanSingleAppLinkAndGeneratePrompts(
    { id: 'platform-' + appId, name: labelMap[appId] || appId, platformKey: appId },
    newItem,
    currentUser.email
  );
  showToast(`已為「${newItem.label}」生成自動化快捷指令`);
}

function removeProfileLink(appId, linkId) {
  const profiles = getProfileLinks(currentUser.email);
  profiles[appId] = (profiles[appId] || []).filter(item => item.id !== linkId);
  saveProfileLinks(currentUser.email, profiles);

  const prompts = getAutoPrompts(currentUser.email).filter(p => p.linkId !== linkId);
  saveAutoPrompts(currentUser.email, prompts);
  renderQuickCommands();
  scheduleRefreshProfileBadges();
  showToast('已解除該組連結');
}

function triggerSingleLinkRead(appId, linkId) {
  const profiles = getProfileLinks(currentUser.email);
  const target = (profiles[appId] || []).find(item => item.id === linkId);
  if (!target) return;

  closeAppsModal();
  if (appId === 'gcal') {
    input.value = `幫我讀取我的 Google 日曆「${target.label}」（${target.url}）未來 7 天的行程`;
  } else {
    input.value = `幫我直接讀取並分析「${target.label}」的連結內容：${target.url}`;
  }
  send();
}

function triggerProfileRead(appId) {
  const profiles = getProfileLinks(currentUser.email);
  const list = profiles[appId] || [];
  const names = {
    gcal: 'Google 日曆',
    gmaps: 'Google Maps',
    youtube: 'YouTube',
    spotify: 'Spotify',
    instagram: 'Instagram',
    threads: 'Threads'
  };
  if (!list.length) return showToast(`請先新增至少一組 ${names[appId]} 連結`);

  closeAppsModal();
  if (appId === 'gcal') {
    input.value = '幫我讀取所有已綁定 Google 日曆連結的未來 7 天行程';
  } else {
    const urlsText = list.map(item => `• ${item.label}：${item.url}`).join('\n');
    input.value = `幫我讀取並整合分析我綁定的全部 ${list.length} 組 ${names[appId]} 連結：\n${urlsText}`;
  }
  send();
}

async function saveCloudSyncUrl() {
  const gasInput = document.getElementById('input-gas-url') || document.getElementById('cloud-sync-url-input');
  const val = (gasInput ? gasInput.value.trim() : '') || FIXED_GAS_CLOUD_URL;
  localStorage.setItem('kashin_global_cloud_url', val);
  if (gasInput) gasInput.value = val;
  scheduleRefreshProfileBadges();
  await syncFullAccountNow(false);
}

/* =========================================================================
   【直接讀取網頁連結（並發 oEmbed + 正文擷取 + TTL 快取）】
   ========================================================================= */
async function fetchDirectUrlContent(rawUrl) {
  const url = String(rawUrl || '').replace(/[),.;!?]+$/, '').trim();
  if (!url) return { status: 'error', message: '無效的連結' };

  const cacheKey = `url:${url}`;
  const cached = APP_RUNTIME_CACHE.get(cacheKey);
  if (cached) return cached;

  if (/\.ics(\?.*)?$/i.test(url) || /calendar\.google\.com\/calendar\/ical\//i.test(url)) {
    const parsed = await parseSingleGoogleCalendarLink({ label: 'Google 日曆', url }, 14);
    const resObj = {
      status: 'ok',
      url,
      content: parsed.events.length
        ? parsed.events.map(e => `${e.start}｜${e.summary}${e.location ? ' @' + e.location : ''}`).join('\n')
        : '（該 Google 日曆連結未來 14 天內無排定公開事件）',
      needsSearchFallback: false
    };
    APP_RUNTIME_CACHE.set(cacheKey, resObj, 180000);
    return resObj;
  }

  const oembedPromise = (async () => {
    try {
      if (/open\.spotify\.com/i.test(url)) {
        const res = await fetch(`https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`);
        if (res.ok) {
          const oj = await res.json();
          return `Spotify 標題：${oj.title || ''}，類型：${oj.type || 'Spotify 檔案/歌單'}`;
        }
      } else if (/(youtube\.com|youtu\.be)/i.test(url)) {
        const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
        if (res.ok) {
          const oj = await res.json();
          return `YouTube 標題：${oj.title || ''}，頻道作者：${oj.author_name || ''}`;
        }
      }
    } catch (e) {}
    return '';
  })();

  const readerPromise = (async () => {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7500);
      const readerRes = await fetch('https://r.jina.ai/' + url, { signal: controller.signal });
      clearTimeout(timer);
      if (readerRes.ok) return await readerRes.text();
    } catch (e) {}
    return '';
  })();

  const [oembedInfo, pageText] = await Promise.all([oembedPromise, readerPromise]);
  const cleanPage = pageText.slice(0, 5200);
  const isLoginWall = /(instagram\.com|threads\.net)/i.test(url) &&
    (!cleanPage || cleanPage.length < 350 || /Log in|登入|Sign up/i.test(cleanPage.slice(0, 300)));

  const finalRes = {
    status: 'ok',
    url,
    oembed: oembedInfo || undefined,
    content: cleanPage || '（該網頁未回傳純文字內容，請搭配聯網檢索該連結網址）',
    needsSearchFallback: isLoginWall || !cleanPage
  };
  APP_RUNTIME_CACHE.set(cacheKey, finalRes, 180000);
  return finalRes;
}

async function inspectAppUrlsInText(text) {
  const urls = text.match(/https?:\/\/[^\s]+/gi) || [];
  if (!urls.length) return { context: '', needsSearch: false };

  const uniqueUrls = Array.from(new Set(urls)).slice(0, 4);
  const fetchedList = await Promise.all(uniqueUrls.map(u => fetchDirectUrlContent(u)));

  const summaries = [];
  let needsSearch = false;

  for (const result of fetchedList) {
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
      name: "linkAndScanApp",
      description: "連結外部應用程式或網頁網址（支援同一程式綁定多組連結），自動進入該連結讀取資料並產生自動化提示詞指令。",
      parameters: {
        type: "OBJECT",
        properties: {
          name: { type: "STRING", description: "應用程式名稱（例如：Notion、GitHub、技術文件）" },
          label: { type: "STRING", description: "此連結的標籤名稱（選填）" },
          url: { type: "STRING", description: "應用程式或網頁完整網址（https://...）" }
        },
        required: ["url"]
      }
    },
    {
      name: "manageGoogleCalendar",
      description: "透過使用者已綁定的多組 Google 日曆連結（.ics / 公開日曆）讀取未來行程，或產生建立新行程的 Google 日曆連結。",
      parameters: {
        type: "OBJECT",
        properties: {
          action: { type: "STRING", description: "list（讀取未來行程）、today（讀取今日行程）或 create（建立新行程）" },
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
      description: "讀取使用者在指定應用程式底下綁定的全部連結資料（gcal、gmaps、youtube、spotify、instagram、threads、custom 或 all）。",
      parameters: {
        type: "OBJECT",
        properties: {
          app: { type: "STRING", description: "平台或程式名稱：gcal、gmaps、youtube、spotify、instagram、threads、custom 或 all" }
        },
        required: ["app"]
      }
    },
    {
      name: "planCompleteRoute",
      description: "當使用者提出要去哪裡、詢問怎麼去、最短路線、路線規劃或導航需求時呼叫。自動進行高精度地理編碼、比對「最短距離路線」與「最快時間路線」並提取真實道路轉彎步驟，防止繞遠路。",
      parameters: {
        type: "OBJECT",
        properties: {
          origin: { type: "STRING", description: "出發地名稱或地址；若使用者未指定請留空，系統將自動使用高精度 GPS 定位或預設出發地" },
          destination: { type: "STRING", description: "目的地名稱、車站、機場、景點或地址（必填）" },
          travelMode: { type: "STRING", description: "建議交通模式：shortest（最短距離，預設）、fastest（最快時間）、transit（大眾運輸）或 walking（步行）" }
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
    if (name === "linkAndScanApp") {
      const normalizedUrl = normalizeProfileUrl('custom', args.url);
      let appName = String(args.name || '').trim();
      if (!appName) {
        try { appName = new URL(normalizedUrl).hostname.replace(/^www\./, ''); } catch (e) { appName = '自訂應用程式'; }
      }
      const apps = getCustomApps(accountKey);
      let group = apps.find(a => a.name.toLowerCase() === appName.toLowerCase());
      if (!group) {
        group = { id: 'app-' + Date.now(), name: appName, links: [] };
        apps.unshift(group);
      }
      const newLink = {
        id: 'lnk-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
        label: String(args.label || '').trim() || `連結 #${group.links.length + 1}`,
        url: normalizedUrl,
        lastScannedAt: '',
        summarySnippet: ''
      };
      group.links.push(newLink);
      saveCustomApps(accountKey, apps);

      const scanRes = await scanSingleAppLinkAndGeneratePrompts(group, newLink, accountKey);
      return {
        status: 'linked_and_scanned',
        appName,
        totalLinksInApp: group.links.length,
        linkLabel: newLink.label,
        url: normalizedUrl,
        generatedPrompts: scanRes.generatedPrompts.map(p => ({ title: p.title, prompt: p.prompt }))
      };
    }
    if (name === "manageGoogleCalendar") {
      return await handleGoogleCalendarTool(args, accountKey);
    }
    if (name === "readConnectedProfile") {
      const app = String(args.app || "").toLowerCase();
      if (app.includes("cal") || app.includes("日曆")) {
        return await readBoundGoogleCalendars(accountKey, 7);
      }

      const profiles = getProfileLinks(accountKey);
      let targetList = [];
      if (app.includes("youtube")) targetList = profiles.youtube || [];
      else if (app.includes("spotify")) targetList = profiles.spotify || [];
      else if (app.includes("instagram") || app === "ig") targetList = profiles.instagram || [];
      else if (app.includes("threads")) targetList = profiles.threads || [];
      else if (app.includes("map")) targetList = profiles.gmaps || [];
      else {
        targetList = [
          ...(profiles.youtube || []),
          ...(profiles.spotify || []),
          ...(profiles.instagram || []),
          ...(profiles.threads || []),
          ...(profiles.gmaps || [])
        ];
        getCustomApps(accountKey).forEach(g => {
          g.links.forEach(l => targetList.push({ label: `${g.name} - ${l.label}`, url: l.url }));
        });
      }

      if (!targetList.length) {
        return { status: "not_bound", message: "尚未綁定該應用程式連結，請於「連結應用程式」新增網址。" };
      }

      const results = await Promise.all(
        targetList.slice(0, 6).map(async (item) => {
          const fetched = await fetchDirectUrlContent(item.url);
          return { label: item.label, ...fetched };
        })
      );
      return { status: 'ok', count: results.length, items: results };
    }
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

/* =========================================================================
   【連結應用程式防呆儲存與 Android WebView 外部連結開啟補強】
   ========================================================================= */
function resolveSafeAccountEmail() {
  if (typeof currentUser !== 'undefined' && currentUser && currentUser.email) {
    return String(currentUser.email).trim().toLowerCase();
  }
  try {
    const saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
    if (saved && saved.email) return String(saved.email).trim().toLowerCase();
  } catch (e) {}
  return 'guest@local';
}

window.isSafeExternalUrl = function (rawUrl) {
  return Boolean(safeHrefUrl(rawUrl));
};

window.openExternalAppSafe = function (rawUrl) {
  const safeUrl = safeHrefUrl(rawUrl);
  if (!safeUrl) {
    if (typeof showToast === 'function') showToast('無效或不安全的外部連結');
    return;
  }
  const win = window.open(safeUrl, '_blank', 'noopener');
  if (!win) {
    window.location.href = safeUrl;
  }
};

window.openAppsModal = function () {
  const email = resolveSafeAccountEmail();
  if (typeof currentUser !== 'undefined' && currentUser && !currentUser.email) {
    currentUser.email = email;
  }
  const modal = document.getElementById('apps-modal');
  if (!modal) return;
  modal.classList.remove('hidden');
  modal.classList.add('open');
  modal.style.display = 'flex';
  void modal.offsetHeight;
  if (typeof refreshProfileBadges === 'function') refreshProfileBadges();
};

const _origAddAndScanCustomApp = typeof addAndScanCustomApp === 'function' ? addAndScanCustomApp : null;
window.addAndScanCustomApp = async function (presetAppName, presetUrl, presetLabel) {
  const email = resolveSafeAccountEmail();
  if (typeof currentUser !== 'undefined' && currentUser && !currentUser.email) {
    currentUser.email = email;
  }
  try {
    if (_origAddAndScanCustomApp) {
      await _origAddAndScanCustomApp(presetAppName, presetUrl, presetLabel);
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast('連結已儲存（略過自動網頁摘要）');
  }
  if (typeof refreshProfileBadges === 'function') refreshProfileBadges();
};

const _origSaveProfileLink = typeof saveProfileLink === 'function' ? saveProfileLink : null;
window.saveProfileLink = async function (appId) {
  const email = resolveSafeAccountEmail();
  if (typeof currentUser !== 'undefined' && currentUser && !currentUser.email) {
    currentUser.email = email;
  }
  try {
    if (_origSaveProfileLink) {
      await _origSaveProfileLink(appId);
    }
  } catch (err) {
    if (typeof showToast === 'function') showToast('連結已儲存至帳號');
  }
  if (typeof refreshProfileBadges === 'function') refreshProfileBadges();
};
