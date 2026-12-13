/* =========================================================================
   Kashin Assistant 帳號驗證、權限管理與跨裝置金鑰／資料雙向同步引擎
   ========================================================================= */

const STORAGE_KEYS = {
  SESSION: 'kashin_active_session_v2',
  SHARED_KEYS: 'kashin_shared_keys_pool_v2',
  APPROVED_USERS: 'kashin_approved_users_v2',
  PENDING_USERS: 'kashin_pending_users_v2',
  GLOBAL_CLOUD_URL: 'kashin_global_cloud_url',
  VAULT_PREFIX: 'kashin_vault_',
  CHAT_PREFIX: 'kashin_chat_'
};

let isSyncInProgress = false;
let autoSyncDebounceTimer = null;

/* -------------------------------------------------------------------------
   1. 帳號資料保險庫（Account Vault）讀寫與即時快取連動
   ------------------------------------------------------------------------- */
function getAccountVault(accountKey) {
  if (!accountKey) return {};
  const cleanKey = String(accountKey).trim().toLowerCase();
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.VAULT_PREFIX + cleanKey);
    return raw ? JSON.parse(raw) : {};
  } catch (e) {
    return {};
  }
}

function saveAccountVault(accountKey, patch) {
  if (!accountKey) return;
  const cleanKey = String(accountKey).trim().toLowerCase();
  const current = getAccountVault(cleanKey);
  const next = {
    ...current,
    ...(patch || {}),
    updatedAt: Date.now()
  };
  try {
    localStorage.setItem(STORAGE_KEYS.VAULT_PREFIX + cleanKey, JSON.stringify(next));
  } catch (e) {}

  if (typeof invalidateVaultCache === 'function') {
    invalidateVaultCache(cleanKey);
    invalidateVaultCache(accountKey);
  }
  scheduleAutoCloudSync();
  return next;
}

/* -------------------------------------------------------------------------
   2. 金鑰池管理（合併 config.js 預設、共享金鑰池、個人帳戶金鑰與舊版儲存）
   ------------------------------------------------------------------------- */
function normalizeKeyList(list) {
  if (!Array.isArray(list)) return [];
  const seen = new Set();
  const out = [];
  list.forEach(item => {
    const k = String(item || '').trim();
    if (k && !k.includes('在這裡貼上') && !seen.has(k)) {
      seen.add(k);
      out.push(k);
    }
  });
  return out;
}

function getSharedKeysPool() {
  let stored = { gemini: [], groq: [] };
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SHARED_KEYS);
    if (raw) stored = JSON.parse(raw);
  } catch (e) {}

  return {
    gemini: normalizeKeyList([
      ...(Array.isArray(SHARED_GEMINI_KEYS) ? SHARED_GEMINI_KEYS : []),
      ...(Array.isArray(cloudSyncedKeys?.gemini) ? cloudSyncedKeys.gemini : []),
      ...(Array.isArray(stored.gemini) ? stored.gemini : [])
    ]),
    groq: normalizeKeyList([
      ...(Array.isArray(SHARED_GROQ_KEYS) ? SHARED_GROQ_KEYS : []),
      ...(Array.isArray(cloudSyncedKeys?.groq) ? cloudSyncedKeys.groq : []),
      ...(Array.isArray(stored.groq) ? stored.groq : [])
    ])
  };
}

function saveSharedKeysPool(pool, skipCloudPush = false) {
  const normalized = {
    gemini: normalizeKeyList(pool?.gemini || []),
    groq: normalizeKeyList(pool?.groq || []),
    updatedAt: Date.now()
  };
  cloudSyncedKeys = { gemini: normalized.gemini, groq: normalized.groq };
  try {
    localStorage.setItem(STORAGE_KEYS.SHARED_KEYS, JSON.stringify(normalized));
  } catch (e) {}

  refreshSharedKeysUI();
  if (!skipCloudPush) scheduleAutoCloudSync();
  return normalized;
}

function getKeysByType(type) {
  const keyType = type === 'groq' ? 'groq' : 'gemini';
  const shared = getSharedKeysPool()[keyType] || [];
  const vault = currentUser?.email ? getAccountVault(currentUser.email) : {};
  const personal = Array.isArray(vault[keyType + 'Keys']) ? vault[keyType + 'Keys'] : [];

  // 相容舊版單獨儲存欄位
  let legacy = [];
  try {
    const rawLegacy = localStorage.getItem(`kashin_${keyType}_keys`);
    if (rawLegacy) legacy = JSON.parse(rawLegacy);
  } catch (e) {}

  return normalizeKeyList([...shared, ...personal, ...legacy]);
}

function registerApiKey(rawKey) {
  const k = String(rawKey || '').trim();
  if (!k) return null;

  let type = null;
  if (k.startsWith('AIza')) type = 'gemini';
  else if (k.startsWith('gsk_')) type = 'groq';
  else return null;

  // 1. 存入當前登入帳號 Vault
  if (currentUser?.email) {
    const vault = getAccountVault(currentUser.email);
    const field = type + 'Keys';
    const nextPersonal = normalizeKeyList([...(vault[field] || []), k]);
    saveAccountVault(currentUser.email, { [field]: nextPersonal });
  }

  // 2. 同步寫入共享金鑰池（確保同瀏覽器/雲端其他授權成員亦可共用）
  const pool = getSharedKeysPool();
  pool[type] = normalizeKeyList([...pool[type], k]);
  saveSharedKeysPool(pool, false);

  return { type, key: k };
}

function removeApiKey(type, targetKey) {
  const keyType = type === 'groq' ? 'groq' : 'gemini';
  const pool = getSharedKeysPool();
  pool[keyType] = pool[keyType].filter(k => k !== targetKey);
  saveSharedKeysPool(pool, false);

  if (currentUser?.email) {
    const vault = getAccountVault(currentUser.email);
    const field = keyType + 'Keys';
    if (Array.isArray(vault[field])) {
      saveAccountVault(currentUser.email, {
        [field]: vault[field].filter(k => k !== targetKey)
      });
    }
  }
  showToast('已移除金鑰並同步更新');
}

function quickAddKey(inputId) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const raw = inp.value.trim();
  if (!raw) return showToast('請輸入 AIzaSy... 或 gsk_... 金鑰');

  const parts = raw.split(/[\s,;\n]+/).map(s => s.trim()).filter(Boolean);
  let addedCount = 0;
  parts.forEach(p => {
    if (registerApiKey(p)) addedCount++;
  });

  if (!addedCount) {
    return showToast('金鑰格式不符（需以 AIza 或 gsk_ 開頭）');
  }
  inp.value = '';
  refreshSharedKeysUI();
  syncFullAccountNow(true);
  showToast(`已成功加入 ${addedCount} 組金鑰並同步至帳號`);
}

function maskKey(k) {
  if (!k || k.length < 12) return '****';
  return `${k.slice(0, 6)}...${k.slice(-4)}`;
}

function refreshSharedKeysUI() {
  const gKeys = getKeysByType('gemini');
  const qKeys = getKeysByType('groq');
  const total = gKeys.length + qKeys.length;
  const statusText = total > 0
    ? `已就緒（Gemini ${gKeys.length} / Groq ${qKeys.length}）`
    : '尚未設定金鑰';

  ['desktop-shared-keys-status', 'mobile-shared-keys-status'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.textContent = statusText;
  });

  const chipsHtml = [
    ...gKeys.map(k => `
      <span class="key-chip">
        <span>Gemini: ${escapeHtml(maskKey(k))}</span>
        <button onclick="removeApiKey('gemini','${escapeHtml(k)}')" title="移除">×</button>
      </span>
    `),
    ...qKeys.map(k => `
      <span class="key-chip">
        <span>Groq: ${escapeHtml(maskKey(k))}</span>
        <button onclick="removeApiKey('groq','${escapeHtml(k)}')" title="移除">×</button>
      </span>
    `)
  ].join('');

  ['desktop-shared-keys-list', 'mobile-shared-keys-list'].forEach(id => {
    const box = document.getElementById(id);
    if (box) box.innerHTML = chipsHtml;
  });
}

function copyPermanentCodeSnippet() {
  const gKeys = getKeysByType('gemini');
  const qKeys = getKeysByType('groq');
  const syncUrl = getCloudSyncUrl();
  const snippet = [
    `const SHARED_GEMINI_KEYS = ${JSON.stringify(gKeys, null, 2)};`,
    `const SHARED_GROQ_KEYS = ${JSON.stringify(qKeys, null, 2)};`,
    `const SHARED_CLOUD_SYNC_URL = ${JSON.stringify(syncUrl)};`
  ].join('\n\n');

  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(snippet)
      .then(() => showToast('已複製永久程式碼，貼回 js/config.js 即可永久生效'))
      .catch(() => window.prompt('請複製以下程式碼貼入 js/config.js：', snippet));
  } else {
    window.prompt('請複製以下程式碼貼入 js/config.js：', snippet);
  }
}

/* -------------------------------------------------------------------------
   3. 雲端同步引擎（CORS 零預檢傳輸 + Pull-Before-Push 聯集合併）
   ------------------------------------------------------------------------- */
function getCloudSyncUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const urlFromQuery = params.get('syncUrl');
    if (urlFromQuery && /^https:\/\/script\.google\.com\//i.test(urlFromQuery.trim())) {
      localStorage.setItem(STORAGE_KEYS.GLOBAL_CLOUD_URL, urlFromQuery.trim());
    }
  } catch (e) {}

  const localUrl = (localStorage.getItem(STORAGE_KEYS.GLOBAL_CLOUD_URL) || '').trim();
  if (localUrl) return localUrl;
  return String(SHARED_CLOUD_SYNC_URL || '').trim();
}

function scheduleAutoCloudSync() {
  if (!getCloudSyncUrl() || !currentUser?.email) return;
  if (autoSyncDebounceTimer) clearTimeout(autoSyncDebounceTimer);
  autoSyncDebounceTimer = setTimeout(() => {
    syncFullAccountNow(true);
  }, 1500);
}

function mergeArrayById(localArr, remoteArr, idField = 'id') {
  const map = new Map();
  (Array.isArray(remoteArr) ? remoteArr : []).forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const key = item[idField] || item.url || item.email || `r-${idx}`;
    map.set(key, item);
  });
  (Array.isArray(localArr) ? localArr : []).forEach((item, idx) => {
    if (!item || typeof item !== 'object') return;
    const key = item[idField] || item.url || item.email || `l-${idx}`;
    map.set(key, item);
  });
  return Array.from(map.values());
}

function mergeVaultData(localVault, remoteVault) {
  const loc = localVault && typeof localVault === 'object' ? localVault : {};
  const rem = remoteVault && typeof remoteVault === 'object' ? remoteVault : {};

  // 合併各平台多連結
  const locProfiles = loc.profiles || {};
  const remProfiles = rem.profiles || {};
  const mergedProfiles = {};
  ['gcal', 'gmaps', 'spotify', 'youtube', 'instagram', 'threads'].forEach(k => {
    mergedProfiles[k] = mergeArrayById(locProfiles[k], remProfiles[k], 'url');
  });

  // 合併自訂應用程式與其底下多連結
  const appMap = new Map();
  [...(Array.isArray(rem.customApps) ? rem.customApps : []), ...(Array.isArray(loc.customApps) ? loc.customApps : [])].forEach(app => {
    if (!app || !app.name) return;
    const key = app.name.trim().toLowerCase();
    if (!appMap.has(key)) {
      appMap.set(key, { ...app, links: Array.isArray(app.links) ? [...app.links] : [] });
    } else {
      const existing = appMap.get(key);
      existing.links = mergeArrayById(existing.links, app.links, 'url');
    }
  });

  // 合併地圖收藏地點
  const placeMap = new Map();
  [...(Array.isArray(rem.mapPlaces) ? rem.mapPlaces : []), ...(Array.isArray(loc.mapPlaces) ? loc.mapPlaces : [])].forEach(p => {
    if (p && p.name) placeMap.set(`${p.city || ''}:${p.name}`, p);
  });

  return {
    ...rem,
    ...loc,
    geminiKeys: normalizeKeyList([...(rem.geminiKeys || []), ...(loc.geminiKeys || [])]),
    groqKeys: normalizeKeyList([...(rem.groqKeys || []), ...(loc.groqKeys || [])]),
    profiles: mergedProfiles,
    customApps: Array.from(appMap.values()),
    autoPrompts: mergeArrayById(loc.autoPrompts, rem.autoPrompts, 'prompt'),
    boundEmails: mergeArrayById(loc.boundEmails, rem.boundEmails, 'email'),
    mapPlaces: Array.from(placeMap.values()),
    tasks: Array.from(new Set([...(rem.tasks || []), ...(loc.tasks || [])])),
    mapsConfig: (loc.updatedAt || 0) >= (rem.updatedAt || 0)
      ? (loc.mapsConfig || rem.mapsConfig || {})
      : (rem.mapsConfig || loc.mapsConfig || {}),
    weatherSchedule: (loc.updatedAt || 0) >= (rem.updatedAt || 0)
      ? (loc.weatherSchedule || rem.weatherSchedule)
      : (rem.weatherSchedule || loc.weatherSchedule),
    updatedAt: Math.max(loc.updatedAt || 0, rem.updatedAt || 0, Date.now())
  };
}

async function callGasEndpoint(gasUrl, payloadObj) {
  // 使用 text/plain 避免觸發瀏覽器 CORS OPTIONS 預檢請求
  const res = await fetch(gasUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payloadObj),
    redirect: 'follow'
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const text = await res.text();
  return JSON.parse(text);
}

async function syncFullAccountNow(silent = false) {
  const gasUrl = getCloudSyncUrl();
  if (!gasUrl) {
    if (!silent) showToast('尚未設定 GAS 雲端網址，目前為本機帳號自動同步');
    return false;
  }
  if (!currentUser?.email || isSyncInProgress) return false;

  isSyncInProgress = true;
  const email = currentUser.email.trim().toLowerCase();

  try {
    // 步驟 1：先從雲端拉取最新狀態（防止新裝置空資料覆蓋雲端）
    const pullRes = await callGasEndpoint(gasUrl, {
      action: 'pull',
      email
    });

    const localShared = getSharedKeysPool();
    const remoteShared = pullRes?.sharedKeys || { gemini: [], groq: [] };
    const mergedShared = saveSharedKeysPool({
      gemini: [...remoteShared.gemini, ...localShared.gemini],
      groq: [...remoteShared.groq, ...localShared.groq]
    }, true);

    const localVault = getAccountVault(email);
    const remoteVault = pullRes?.vault || {};
    const mergedVault = mergeVaultData(localVault, remoteVault);

    // 寫入本機並清除記憶體快取
    localStorage.setItem(STORAGE_KEYS.VAULT_PREFIX + email, JSON.stringify(mergedVault));
    if (typeof invalidateVaultCache === 'function') invalidateVaultCache(email);

    // 合併授權使用者與待審核清單
    const mergedApproved = mergeArrayById(getApprovedUsers(), pullRes?.approvedUsers || [], 'email');
    const mergedPending = mergeArrayById(getPendingUsers(), pullRes?.pendingUsers || [], 'email');
    localStorage.setItem(STORAGE_KEYS.APPROVED_USERS, JSON.stringify(mergedApproved));
    localStorage.setItem(STORAGE_KEYS.PENDING_USERS, JSON.stringify(mergedPending));

    // 步驟 2：將合併後的完整狀態推回雲端
    await callGasEndpoint(gasUrl, {
      action: 'push',
      email,
      sharedKeys: mergedShared,
      vault: mergedVault,
      approvedUsers: mergedApproved,
      pendingUsers: mergedPending
    });

    // 步驟 3：即時刷新所有 UI 元件
    refreshSharedKeysUI();
    if (typeof renderQuickCommands === 'function') renderQuickCommands();
    if (typeof scheduleRefreshProfileBadges === 'function') scheduleRefreshProfileBadges();
    if (typeof renderMapTree === 'function') renderMapTree();
    if (typeof renderHubEmails === 'function') renderHubEmails();
    if (typeof startWeatherNotificationLoop === 'function') startWeatherNotificationLoop();
    renderUserAdminLists();

    if (!silent) showToast('已完成雲端雙向同步（金鑰與所有連結資料已更新）');
    return true;
  } catch (err) {
    if (!silent) showToast('雲端同步失敗：請確認 GAS 部署權限為「所有人」');
    return false;
  } finally {
    isSyncInProgress = false;
  }
}

/* -------------------------------------------------------------------------
   4. 帳號備份檔案匯出與匯入還原（無需伺服器亦可 100% 跨裝置轉移金鑰與設定）
   ------------------------------------------------------------------------- */
function exportAccountBackup() {
  if (!currentUser?.email) return;
  const email = currentUser.email.trim().toLowerCase();
  const backupData = {
    app: 'Kashin Assistant',
    version: 2,
    exportedAt: new Date().toISOString(),
    email,
    cloudSyncUrl: getCloudSyncUrl(),
    sharedKeys: getSharedKeysPool(),
    vault: getAccountVault(email),
    approvedUsers: getApprovedUsers(),
    pendingUsers: getPendingUsers()
  };

  const blob = new Blob([JSON.stringify(backupData, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `kashin-backup-${email.split('@')[0]}-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast('已匯出完整帳號與金鑰備份檔');
}

function importAccountBackup(event) {
  const file = event?.target?.files?.[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = JSON.parse(String(reader.result || '{}'));
      if (data.cloudSyncUrl) {
        localStorage.setItem(STORAGE_KEYS.GLOBAL_CLOUD_URL, data.cloudSyncUrl);
      }
      if (data.sharedKeys) {
        const curPool = getSharedKeysPool();
        saveSharedKeysPool({
          gemini: [...curPool.gemini, ...(data.sharedKeys.gemini || [])],
          groq: [...curPool.groq, ...(data.sharedKeys.groq || [])]
        }, true);
      }
      if (data.vault && currentUser?.email) {
        const email = currentUser.email.trim().toLowerCase();
        const merged = mergeVaultData(getAccountVault(email), data.vault);
        localStorage.setItem(STORAGE_KEYS.VAULT_PREFIX + email, JSON.stringify(merged));
        if (typeof invalidateVaultCache === 'function') invalidateVaultCache(email);
      }
      refreshSharedKeysUI();
      if (typeof renderQuickCommands === 'function') renderQuickCommands();
      if (typeof scheduleRefreshProfileBadges === 'function') scheduleRefreshProfileBadges();
      syncFullAccountNow(true);
      showToast('已成功還原備份中的金鑰與帳號資料！');
    } catch (e) {
      showToast('備份檔格式錯誤，無法還原');
    }
    event.target.value = '';
  };
  reader.readAsText(file);
}

/* -------------------------------------------------------------------------
   5. 使用者登入、權限審核與工作區初始化
   ------------------------------------------------------------------------- */
function getApprovedUsers() {
  let list = [];
  try {
    list = JSON.parse(localStorage.getItem(STORAGE_KEYS.APPROVED_USERS) || '[]');
  } catch (e) { list = []; }

  const map = new Map();
  PRESET_ADMIN_EMAILS.forEach(em => {
    const clean = em.trim().toLowerCase();
    map.set(clean, { email: clean, name: clean.split('@')[0], role: 'admin', preset: true });
  });
  (Array.isArray(list) ? list : []).forEach(u => {
    if (u && u.email) {
      const clean = u.email.trim().toLowerCase();
      map.set(clean, { ...u, email: clean });
    }
  });
  return Array.from(map.values());
}

function getPendingUsers() {
  try {
    const list = JSON.parse(localStorage.getItem(STORAGE_KEYS.PENDING_USERS) || '[]');
    return Array.isArray(list) ? list : [];
  } catch (e) { return []; }
}

function parseJwtPayload(token) {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')
    );
    return JSON.parse(jsonPayload);
  } catch (e) {
    return null;
  }
}

function handleGoogleCredentialResponse(response) {
  const payload = parseJwtPayload(response.credential);
  if (!payload || !payload.email) {
    const msgEl = document.getElementById('auth-msg');
    if (msgEl) msgEl.textContent = 'Google 登入驗證失敗，請重試。';
    return;
  }

  const userProfile = {
    email: payload.email.trim().toLowerCase(),
    name: payload.name || payload.email.split('@')[0],
    picture: payload.picture || ''
  };
  localStorage.setItem(STORAGE_KEYS.SESSION, JSON.stringify(userProfile));
  evaluateUserAccess(userProfile);
}

async function evaluateUserAccess(userProfile) {
  const email = userProfile.email.trim().toLowerCase();
  currentUser = { ...userProfile, email, isAdmin: false };

  // 先嘗試從雲端同步最新授權名單與金鑰
  if (getCloudSyncUrl()) {
    await syncFullAccountNow(true);
  }

  const approved = getApprovedUsers().find(u => u.email === email);
  if (approved) {
    currentUser.isAdmin = approved.role === 'admin' || PRESET_ADMIN_EMAILS.includes(email);
    enterWorkspace();
    return;
  }

  // 未授權：顯示註冊申請畫面
  authScreen.classList.add('hidden');
  appScreen.classList.add('hidden');
  registerScreen.classList.remove('hidden');

  const regEmail = document.getElementById('reg-user-email');
  const regName = document.getElementById('reg-name-input');
  if (regEmail) regEmail.textContent = `登入帳號：${email}`;
  if (regName && !regName.value) regName.value = userProfile.name || '';

  const pending = getPendingUsers().find(p => p.email === email);
  const banner = document.getElementById('reg-status-banner');
  if (banner) {
    if (pending) {
      banner.classList.remove('hidden');
      banner.textContent = `已送出申請（權限：${pending.role === 'admin' ? '管理員' : '一般使用者'}），目前等待管理員審核中...`;
    } else {
      banner.classList.add('hidden');
    }
  }
}

function submitRegistrationRequest() {
  if (!currentUser?.email) return;
  const name = document.getElementById('reg-name-input').value.trim() || currentUser.name;
  const role = document.getElementById('reg-role-select').value || 'user';
  const note = document.getElementById('reg-note-input').value.trim();

  const pending = getPendingUsers().filter(p => p.email !== currentUser.email);
  pending.push({
    email: currentUser.email,
    name,
    role,
    note,
    requestedAt: new Date().toLocaleString('zh-TW')
  });
  localStorage.setItem(STORAGE_KEYS.PENDING_USERS, JSON.stringify(pending));
  syncFullAccountNow(true);

  const banner = document.getElementById('reg-status-banner');
  if (banner) {
    banner.classList.remove('hidden');
    banner.textContent = '申請已送出！請等待管理員於「使用者管理清單」核准。';
  }
  showToast('已傳送註冊申請給管理員');
}

async function recheckRegistrationStatus() {
  if (!currentUser?.email) return;
  showToast('正在檢查審核狀態...');
  await evaluateUserAccess(currentUser);
}

function enterWorkspace() {
  authScreen.classList.add('hidden');
  registerScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');

  const nameEl = document.getElementById('header-username');
  if (nameEl) nameEl.textContent = currentUser.name || currentUser.email.split('@')[0];

  ['desktop-avatar', 'mobile-avatar'].forEach(id => {
    const img = document.getElementById(id);
    if (img && currentUser.picture) {
      img.src = currentUser.picture;
      img.classList.remove('hidden');
    }
  });

  ['desktop-role', 'mobile-role'].forEach(id => {
    const badge = document.getElementById(id);
    if (badge) {
      badge.textContent = currentUser.isAdmin ? '管理員' : '已授權';
      badge.classList.toggle('admin-badge', currentUser.isAdmin);
    }
  });

  ['desktop-admin-box', 'mobile-admin-box', 'desktop-user-mgmt-btn', 'mobile-user-mgmt-btn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.classList.toggle('hidden', !currentUser.isAdmin);
  });

  refreshSharedKeysUI();
  renderUserAdminLists();
  if (typeof renderQuickCommands === 'function') renderQuickCommands();
  if (typeof loadChatHistory === 'function') loadChatHistory();
  if (typeof startWeatherNotificationLoop === 'function') startWeatherNotificationLoop();

  // 背景執行一次完整雲端雙向同步
  syncFullAccountNow(true);
}

function logout() {
  localStorage.removeItem(STORAGE_KEYS.SESSION);
  currentUser = { email: '', name: '', picture: '', isAdmin: false };
  if (typeof invalidateVaultCache === 'function') invalidateVaultCache();
  appScreen.classList.add('hidden');
  registerScreen.classList.add('hidden');
  authScreen.classList.remove('hidden');
  showToast('已安全登出帳號');
}

/* -------------------------------------------------------------------------
   6. 管理員「使用者管理清單」與 UI 彈窗控制
   ------------------------------------------------------------------------- */
function openUserAdminModal() {
  document.getElementById('user-admin-modal').classList.add('open');
  renderUserAdminLists();
}

function closeUserAdminModal() {
  document.getElementById('user-admin-modal').classList.remove('open');
}

function renderUserAdminLists() {
  const pending = getPendingUsers();
  const approved = getApprovedUsers();

  ['desktop-pending-badge', 'mobile-pending-badge'].forEach(id => {
    const b = document.getElementById(id);
    if (b) {
      b.textContent = String(pending.length);
      b.classList.toggle('hidden', pending.length === 0);
    }
  });

  const pTag = document.getElementById('admin-pending-count-tag');
  const pList = document.getElementById('admin-pending-list');
  if (pTag) pTag.textContent = `${pending.length} 筆待審`;
  if (pList) {
    pList.innerHTML = pending.length
      ? pending.map(u => `
        <div class="bound-link-preview">
          <div>
            <strong style="color:#ffffff;">${escapeHtml(u.name || u.email)}</strong>（${escapeHtml(u.email)}）
            <div style="font-size:10.5px;color:var(--text-secondary);">申請：${u.role === 'admin' ? '管理員' : '一般使用者'}｜${escapeHtml(u.note || '無備註')}</div>
          </div>
          <div style="display:flex;gap:5px;">
            <button class="pill-btn active spring-btn" style="padding:3px 9px;font-size:11px;" onclick="approveUserRequest('${escapeHtml(u.email)}')">同意</button>
            <button class="pill-btn danger spring-btn" style="padding:3px 9px;font-size:11px;" onclick="rejectUserRequest('${escapeHtml(u.email)}')">拒絕</button>
          </div>
        </div>
      `).join('')
      : `<div style="font-size:11px;color:var(--text-secondary);">目前無待審核申請。</div>`;
  }

  const aTag = document.getElementById('admin-approved-count-tag');
  const aList = document.getElementById('admin-approved-list');
  if (aTag) aTag.textContent = `${approved.length} 位成員`;
  if (aList) {
    aList.innerHTML = approved.map(u => `
      <div class="bound-link-preview">
        <div>
          <strong style="color:#e9d5ff;">${escapeHtml(u.name || u.email)}</strong>（${escapeHtml(u.email)}）
          <span class="role-pill ${u.role === 'admin' ? 'admin-badge' : ''}" style="margin-left:6px;font-size:10px;">${u.role === 'admin' ? '管理員' : '一般使用者'}</span>
        </div>
        ${u.preset ? `<span style="font-size:10px;color:var(--text-secondary);">預設管理員</span>` : `
          <button class="pill-btn danger spring-btn" style="padding:3px 9px;font-size:11px;" onclick="revokeApprovedUser('${escapeHtml(u.email)}')">移除權限</button>
        `}
      </div>
    `).join('');
  }
}

function approveUserRequest(email) {
  const pending = getPendingUsers();
  const target = pending.find(p => p.email === email);
  if (!target) return;

  localStorage.setItem(STORAGE_KEYS.PENDING_USERS, JSON.stringify(pending.filter(p => p.email !== email)));
  const approved = getApprovedUsers().filter(a => a.email !== email);
  approved.push({ email: target.email, name: target.name, role: target.role || 'user' });
  localStorage.setItem(STORAGE_KEYS.APPROVED_USERS, JSON.stringify(approved));

  renderUserAdminLists();
  syncFullAccountNow(true);
  showToast(`已核准 ${target.email} 的使用權限`);
}

function rejectUserRequest(email) {
  const pending = getPendingUsers().filter(p => p.email !== email);
  localStorage.setItem(STORAGE_KEYS.PENDING_USERS, JSON.stringify(pending));
  renderUserAdminLists();
  syncFullAccountNow(true);
  showToast(`已拒絕 ${email} 的申請`);
}

function revokeApprovedUser(email) {
  const approved = getApprovedUsers().filter(a => a.email !== email);
  localStorage.setItem(STORAGE_KEYS.APPROVED_USERS, JSON.stringify(approved));
  renderUserAdminLists();
  syncFullAccountNow(true);
  showToast(`已移除 ${email} 的授權`);
}

function openAllFeaturesModal() {
  document.getElementById('all-features-modal').classList.add('open');
  if (typeof renderHubEmails === 'function') renderHubEmails();
  if (typeof renderMapTree === 'function') renderMapTree();
}

function closeAllFeaturesModal() {
  document.getElementById('all-features-modal').classList.remove('open');
}

function openDrawer() {
  document.getElementById('drawer-backdrop').classList.add('open');
  document.getElementById('bottom-drawer').classList.add('open');
}

function closeDrawer() {
  document.getElementById('drawer-backdrop').classList.remove('open');
  document.getElementById('bottom-drawer').classList.remove('open');
}

/* -------------------------------------------------------------------------
   7. Google Identity Services 初始化與自動恢復登入工作階段
   ------------------------------------------------------------------------- */
function initGoogleAuth() {
  const btnContainer = document.getElementById('google-signin-btn');
  if (window.google?.accounts?.id && btnContainer) {
    window.google.accounts.id.initialize({
      client_id: DEFAULT_GOOGLE_CLIENT_ID,
      callback: handleGoogleCredentialResponse
    });
    window.google.accounts.id.renderButton(btnContainer, {
      theme: 'filled_black',
      size: 'large',
      shape: 'pill',
      width: 260
    });
  } else {
    setTimeout(initGoogleAuth, 300);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  initGoogleAuth();
  try {
    const savedSession = JSON.parse(localStorage.getItem(STORAGE_KEYS.SESSION) || 'null');
    if (savedSession && savedSession.email) {
      evaluateUserAccess(savedSession);
    }
  } catch (e) {}
});
