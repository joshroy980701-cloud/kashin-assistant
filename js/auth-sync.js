/* =========================================================================
   【使用者註冊審核與權限資料庫管理】
   ========================================================================= */
function getUserRegistryDB() {
  try {
    const raw = JSON.parse(localStorage.getItem('kashin_user_registry_db') || 'null');
    if (raw && Array.isArray(raw.approved) && Array.isArray(raw.pending)) {
      return raw;
    }
  } catch (e) {}
  const initialApproved = PRESET_ADMIN_EMAILS.map(email => ({
    email: email.toLowerCase(),
    name: email.split('@')[0],
    role: 'admin',
    approvedAt: new Date().toISOString(),
    isPreset: true
  }));
  const db = { approved: initialApproved, pending: [] };
  localStorage.setItem('kashin_user_registry_db', JSON.stringify(db));
  return db;
}

function saveUserRegistryDB(db) {
  localStorage.setItem('kashin_user_registry_db', JSON.stringify(db));
  updateAdminBadges();
}

function evaluateUserAccess(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean) return { allowed: false, status: 'none' };

  const db = getUserRegistryDB();
  const isPresetAdmin = PRESET_ADMIN_EMAILS.map(e => e.toLowerCase()).includes(clean);
  const approvedRecord = db.approved.find(u => u.email.toLowerCase() === clean);

  if (approvedRecord) {
    return {
      allowed: true,
      isAdmin: approvedRecord.role === 'admin' || isPresetAdmin,
      record: approvedRecord
    };
  }

  if (isPresetAdmin) {
    db.approved.push({
      email: clean,
      name: clean.split('@')[0],
      role: 'admin',
      approvedAt: new Date().toISOString(),
      isPreset: true
    });
    saveUserRegistryDB(db);
    return { allowed: true, isAdmin: true };
  }

  const pendingRecord = db.pending.find(p => p.email.toLowerCase() === clean);
  if (pendingRecord) {
    return { allowed: false, status: 'pending', pendingRecord };
  }

  return { allowed: false, status: 'unregistered' };
}

function showRegistrationScreen(profile) {
  authScreen.classList.add('hidden');
  appScreen.classList.add('hidden');
  registerScreen.classList.remove('hidden');

  document.getElementById('reg-user-email').textContent = `Google 帳號：${profile.email}`;
  document.getElementById('reg-name-input').value = profile.name || profile.email.split('@')[0];

  const access = evaluateUserAccess(profile.email);
  const banner = document.getElementById('reg-status-banner');
  const formArea = document.getElementById('reg-form-area');

  if (access.status === 'pending') {
    banner.classList.remove('hidden');
    banner.innerHTML = `<strong>審核狀態：等待管理員同意中</strong><br>申請權限：${access.pendingRecord.requestedRole === 'admin' ? '管理員權限' : '一般使用者權限'}<br>管理員於「使用者管理清單」同意後即可進入系統。`;
    formArea.classList.add('hidden');
  } else {
    banner.classList.remove('hidden');
    banner.innerHTML = `<strong>尚未開通使用權限</strong><br>本系統僅限管理員及已授權使用者存取。請填寫下方資料送出註冊請求（若先前權限遭管理員關閉，須重新送出申請）。`;
    formArea.classList.remove('hidden');
  }
}

async function submitRegistrationRequest() {
  const saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
  if (!saved || !saved.email) return showToast('請先登入 Google 帳號');

  const name = document.getElementById('reg-name-input').value.trim() || saved.name || saved.email.split('@')[0];
  const requestedRole = document.getElementById('reg-role-select').value;
  const note = document.getElementById('reg-note-input').value.trim();

  const db = getUserRegistryDB();
  db.pending = db.pending.filter(p => p.email.toLowerCase() !== saved.email.toLowerCase());
  db.pending.unshift({
    email: saved.email.toLowerCase(),
    name,
    requestedRole,
    note,
    requestedAt: new Date().toLocaleString('zh-TW', { hour12: false })
  });
  saveUserRegistryDB(db);
  await pushCloudSyncPayload({ type: 'registry_update', registry: db });
  showToast('已傳送註冊請求給管理員！');
  showRegistrationScreen(saved);
}

async function recheckRegistrationStatus() {
  await syncCloudKeysFromServer();
  const saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
  if (!saved || !saved.email) return;
  const access = evaluateUserAccess(saved.email);
  if (access.allowed) {
    registerScreen.classList.add('hidden');
    enterApp(saved.email, saved.name, saved.picture, access.isAdmin);
  } else {
    showToast('管理員尚未審核通過，請稍後再試');
    showRegistrationScreen(saved);
  }
}

function updateAdminBadges() {
  if (!currentUser.isAdmin) return;
  const db = getUserRegistryDB();
  const count = db.pending.length;
  ['desktop-pending-badge', 'mobile-pending-badge'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = String(count);
    el.classList.toggle('hidden', count === 0);
  });
}

function openUserAdminModal() {
  if (!currentUser.isAdmin) return showToast('僅管理員可開啟使用者管理清單');
  document.getElementById('user-admin-modal').classList.add('open');
  renderUserAdminLists();
}

function closeUserAdminModal() {
  document.getElementById('user-admin-modal').classList.remove('open');
}

function renderUserAdminLists() {
  const db = getUserRegistryDB();
  document.getElementById('admin-pending-count-tag').textContent = `${db.pending.length} 筆待審`;
  document.getElementById('admin-approved-count-tag').textContent = `${db.approved.length} 位成員`;

  const pendingEl = document.getElementById('admin-pending-list');
  if (!db.pending.length) {
    pendingEl.innerHTML = `<div style="font-size:12px;color:var(--text-secondary);">目前沒有待審核的使用者註冊請求。</div>`;
  } else {
    pendingEl.innerHTML = db.pending.map(p => `
      <div class="key-chip-item" style="flex-direction:column;align-items:stretch;gap:6px;padding:9px 11px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
          <strong style="font-size:12.5px;color:#fff;">${escapeHtml(p.name)}（${escapeHtml(p.email)}）</strong>
          <span class="key-tag-source">申請：${p.requestedRole === 'admin' ? '管理員' : '一般使用者'}</span>
        </div>
        <div style="font-size:11px;color:var(--text-secondary);">備註：${escapeHtml(p.note || '無')}・時間：${escapeHtml(p.requestedAt || '')}</div>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <button class="pill-btn active spring-btn" style="font-size:11px;padding:4px 10px;" onclick="approveUserRequest('${escapeHtml(p.email)}','user')">同意（一般使用者）</button>
          <button class="pill-btn spring-btn" style="font-size:11px;padding:4px 10px;border-color:rgba(244,114,182,0.5);color:#fbcfe8;" onclick="approveUserRequest('${escapeHtml(p.email)}','admin')">同意（授予管理員）</button>
          <button class="pill-btn danger spring-btn" style="font-size:11px;padding:4px 10px;" onclick="rejectUserRequest('${escapeHtml(p.email)}')">不同意</button>
        </div>
      </div>
    `).join('');
  }

  const approvedEl = document.getElementById('admin-approved-list');
  approvedEl.innerHTML = db.approved.map(u => {
    const isPreset = PRESET_ADMIN_EMAILS.map(e => e.toLowerCase()).includes(u.email.toLowerCase());
    const roleLabel = u.role === 'admin' ? '管理員' : '一般使用者';
    const controls = isPreset
      ? `<span class="key-tag-source">核心管理員</span>`
      : `
        <button class="pill-btn spring-btn" style="font-size:10px;padding:3px 8px;" onclick="toggleApprovedUserRole('${escapeHtml(u.email)}')">切換為${u.role === 'admin' ? '一般使用者' : '管理員'}</button>
        <button class="pill-btn danger spring-btn" style="font-size:10px;padding:3px 8px;" onclick="revokeApprovedUser('${escapeHtml(u.email)}')">關閉權限</button>
      `;
    return `
      <div class="key-chip-item" style="padding:8px 10px;">
        <div style="min-width:0;">
          <div style="font-size:12px;font-weight:600;color:#fff;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(u.name)}（${escapeHtml(u.email)}）</div>
          <div style="font-size:10px;color:#d8b4fe;">目前權限：${roleLabel}</div>
        </div>
        <div style="display:flex;align-items:center;gap:5px;flex-shrink:0;">
          ${controls}
        </div>
      </div>
    `;
  }).join('');
}

async function approveUserRequest(email, grantedRole) {
  const db = getUserRegistryDB();
  const idx = db.pending.findIndex(p => p.email.toLowerCase() === email.toLowerCase());
  if (idx === -1) return;
  const req = db.pending[idx];
  db.pending.splice(idx, 1);

  db.approved = db.approved.filter(u => u.email.toLowerCase() !== email.toLowerCase());
  db.approved.push({
    email: req.email.toLowerCase(),
    name: req.name,
    role: grantedRole,
    approvedAt: new Date().toISOString()
  });
  saveUserRegistryDB(db);
  renderUserAdminLists();
  await pushCloudSyncPayload({ type: 'registry_update', registry: db });
  showToast(`已同意 ${req.name} 註冊並授予${grantedRole === 'admin' ? '管理員' : '一般使用者'}權限`);
}

async function rejectUserRequest(email) {
  const db = getUserRegistryDB();
  db.pending = db.pending.filter(p => p.email.toLowerCase() !== email.toLowerCase());
  saveUserRegistryDB(db);
  renderUserAdminLists();
  await pushCloudSyncPayload({ type: 'registry_update', registry: db });
  showToast('已拒絕該註冊請求（無法註冊）');
}

async function toggleApprovedUserRole(email) {
  const db = getUserRegistryDB();
  const user = db.approved.find(u => u.email.toLowerCase() === email.toLowerCase());
  if (!user) return;
  user.role = user.role === 'admin' ? 'user' : 'admin';
  saveUserRegistryDB(db);
  renderUserAdminLists();
  await pushCloudSyncPayload({ type: 'registry_update', registry: db });
  showToast(`已將 ${user.name} 調整為${user.role === 'admin' ? '管理員' : '一般使用者'}`);
}

async function revokeApprovedUser(email) {
  const db = getUserRegistryDB();
  db.approved = db.approved.filter(u => u.email.toLowerCase() !== email.toLowerCase());
  saveUserRegistryDB(db);
  renderUserAdminLists();
  await pushCloudSyncPayload({ type: 'registry_update', registry: db });
  showToast('已關閉該帳號使用權限並從內部資料庫移除，對方須重新申請');
}

/* =========================================================================
   【金鑰與全帳號資料自動儲存與雲端同步】
   ========================================================================= */
function getAccountVault(email) {
  try {
    return JSON.parse(localStorage.getItem('kashin_vault_' + email) || '{}');
  } catch (e) {
    return {};
  }
}

function saveAccountVault(email, patch) {
  const current = getAccountVault(email);
  const updated = { ...current, ...patch, updatedAt: Date.now() };
  localStorage.setItem('kashin_vault_' + email, JSON.stringify(updated));
  scheduleAutoCloudSync();
}

let syncDebounceTimer = null;
function scheduleAutoCloudSync() {
  if (!currentUser.email || !getCloudSyncUrl()) return;
  clearTimeout(syncDebounceTimer);
  syncDebounceTimer = setTimeout(() => {
    syncFullAccountNow(true);
  }, 1500);
}

async function syncFullAccountNow(silent) {
  const url = getCloudSyncUrl();
  if (!url) {
    if (!silent) showToast('目前使用本機帳號儲存（填入 GAS 網址可開啟雲端同步）');
    return;
  }
  try {
    const vault = getAccountVault(currentUser.email);
    const payload = {
      type: 'account_sync',
      email: currentUser.email,
      vault,
      keys: getLocalGlobalKeys(),
      registry: getUserRegistryDB()
    };
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
    if (!silent) showToast('帳號資料、金鑰與對話記錄已同步至雲端');
  } catch (e) {
    if (!silent) showToast('雲端同步連線失敗，資料已安全保留於本機帳戶');
  }
}

function exportAccountBackup() {
  const backup = {
    email: currentUser.email,
    exportedAt: new Date().toISOString(),
    vault: getAccountVault(currentUser.email),
    keys: getLocalGlobalKeys(),
    registry: currentUser.isAdmin ? getUserRegistryDB() : undefined
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `kashin-account-${currentUser.email.split('@')[0]}.json`;
  a.click();
  showToast('已匯出帳號完整備份檔');
}

function getLocalGlobalKeys() {
  try {
    const data = JSON.parse(localStorage.getItem('kashin_global_shared_keys') || '{"gemini":[],"groq":[]}');
    return {
      gemini: Array.isArray(data.gemini) ? data.gemini : [],
      groq: Array.isArray(data.groq) ? data.groq : []
    };
  } catch (e) {
    return { gemini: [], groq: [] };
  }
}

function saveLocalGlobalKeys(obj) {
  localStorage.setItem('kashin_global_shared_keys', JSON.stringify(obj));
  if (currentUser.email) {
    saveAccountVault(currentUser.email, { keys: obj });
  }
}

function getKeysByType(type) {
  const preset = type === 'gemini' ? SHARED_GEMINI_KEYS : SHARED_GROQ_KEYS;
  const cloud = Array.isArray(cloudSyncedKeys[type]) ? cloudSyncedKeys[type] : [];
  const local = getLocalGlobalKeys()[type] || [];
  const vaultKeys = (currentUser.email && getAccountVault(currentUser.email).keys?.[type]) || [];
  const merged = new Set(
    [...preset, ...cloud, ...local, ...vaultKeys]
      .map(k => String(k || '').trim())
      .filter(k => k && !k.includes('在這裡貼上'))
  );
  return Array.from(merged);
}

function maskKey(key) {
  if (key.length <= 12) return key.slice(0, 4) + '***';
  return key.slice(0, 8) + '...' + key.slice(-4);
}

function renderSharedKeysUI() {
  const gKeys = getKeysByType('gemini');
  const qKeys = getKeysByType('groq');
  const statusText = `Gemini ${gKeys.length} 組・Groq ${qKeys.length} 組`;

  const dStatus = document.getElementById('desktop-shared-keys-status');
  const mStatus = document.getElementById('mobile-shared-keys-status');
  if (dStatus) dStatus.textContent = statusText;
  if (mStatus) mStatus.textContent = statusText;

  const isAdmin = currentUser.isAdmin;
  document.getElementById('desktop-admin-box').classList.toggle('hidden', !isAdmin);
  document.getElementById('mobile-admin-box').classList.toggle('hidden', !isAdmin);
  document.getElementById('desktop-user-mgmt-btn').classList.toggle('hidden', !isAdmin);
  document.getElementById('mobile-user-mgmt-btn').classList.toggle('hidden', !isAdmin);
  if (!isAdmin) return;

  updateAdminBadges();

  const presetSet = new Set([...SHARED_GEMINI_KEYS, ...SHARED_GROQ_KEYS].map(k => String(k).trim()));
  const cloudSet = new Set([...(cloudSyncedKeys.gemini || []), ...(cloudSyncedKeys.groq || [])].map(k => String(k).trim()));

  const items = [
    ...gKeys.map(k => ({ type: 'gemini', label: 'Gemini', key: k })),
    ...qKeys.map(k => ({ type: 'groq', label: 'Groq', key: k }))
  ];

  const html = items.length ? items.map(it => {
    const isBuiltin = presetSet.has(it.key);
    const isCloud = cloudSet.has(it.key);
    const tag = isBuiltin ? '軟體內建' : (isCloud ? '雲端同步' : '帳戶已存');
    const delBtn = isBuiltin
      ? ''
      : `<button class="pill-btn danger spring-btn" style="padding:2px 7px;font-size:10px;" onclick="removeSharedKey('${it.type}','${escapeHtml(it.key)}')">移除</button>`;
    return `
      <div class="key-chip-item">
        <span style="font-family:monospace;color:#e9d5ff;">${it.label}: ${maskKey(it.key)}</span>
        <div style="display:flex;align-items:center;gap:4px;">
          <span class="key-tag-source">${tag}</span>
          ${delBtn}
        </div>
      </div>
    `;
  }).join('') : '<div style="font-size:11px;color:var(--text-secondary);">尚未填入共享金鑰，請在上方貼入。</div>';

  document.getElementById('desktop-shared-keys-list').innerHTML = html;
  document.getElementById('mobile-shared-keys-list').innerHTML = html;
}

async function addKeyToSharedPool(type, newKey) {
  const cleanKey = String(newKey || '').trim();
  const localStore = getLocalGlobalKeys();
  if (!localStore[type].includes(cleanKey)) {
    localStore[type].unshift(cleanKey);
    saveLocalGlobalKeys(localStore);
  }
  renderSharedKeysUI();
  await pushCloudSyncPayload({ action: 'add', type, key: cleanKey, adminEmail: currentUser.email });
}

async function removeSharedKey(type, targetKey) {
  if (!currentUser.isAdmin) return showToast('僅管理員可移除共享金鑰');
  const localStore = getLocalGlobalKeys();
  localStore[type] = localStore[type].filter(k => k !== targetKey);
  saveLocalGlobalKeys(localStore);
  if (Array.isArray(cloudSyncedKeys[type])) {
    cloudSyncedKeys[type] = cloudSyncedKeys[type].filter(k => k !== targetKey);
  }
  renderSharedKeysUI();
  await pushCloudSyncPayload({ action: 'remove', type, key: targetKey, adminEmail: currentUser.email });
  showToast('已從帳號與共享金鑰池移除');
}

function copyPermanentCodeSnippet() {
  const gKeys = getKeysByType('gemini');
  const qKeys = getKeysByType('groq');
  const gLines = gKeys.length ? gKeys.map(k => `      "${k}"`).join(',\n') : '      // "AIzaSy..."';
  const qLines = qKeys.length ? qKeys.map(k => `      "${k}"`).join(',\n') : '      // "gsk_..."';

  const snippet = `    const SHARED_GEMINI_KEYS = [\n${gLines}\n    ];\n\n    const SHARED_GROQ_KEYS = [\n${qLines}\n    ];`;

  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(snippet).then(() => {
      showToast('已複製永久金鑰程式碼！貼回 js/config.js 即可永久生效');
    }).catch(() => fallbackCopyText(snippet));
  } else {
    fallbackCopyText(snippet);
  }
}

function fallbackCopyText(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try {
    document.execCommand('copy');
    showToast('已複製永久金鑰程式碼！請貼回 js/config.js');
  } catch (e) {
    showToast('複製失敗，請手動複製');
  }
  ta.remove();
}

function getCloudSyncUrl() {
  const localGas = (localStorage.getItem('kashin_global_cloud_url') || '').trim();
  return SHARED_CLOUD_SYNC_URL.trim() || localGas;
}

async function syncCloudKeysFromServer() {
  const url = getCloudSyncUrl();
  if (!url) return;
  try {
    const res = await fetch(url);
    if (!res.ok) return;
    const data = await res.json();
    if (data && (Array.isArray(data.gemini) || Array.isArray(data.groq))) {
      cloudSyncedKeys = {
        gemini: Array.isArray(data.gemini) ? data.gemini : [],
        groq: Array.isArray(data.groq) ? data.groq : []
      };
    }
    if (data && data.registry && Array.isArray(data.registry.approved)) {
      saveUserRegistryDB(data.registry);
    }
    if (data && data.vaults && currentUser.email && data.vaults[currentUser.email]) {
      const remoteVault = data.vaults[currentUser.email];
      const localVault = getAccountVault(currentUser.email);
      if ((remoteVault.updatedAt || 0) > (localVault.updatedAt || 0)) {
        localStorage.setItem('kashin_vault_' + currentUser.email, JSON.stringify(remoteVault));
      }
    }
    renderSharedKeysUI();
  } catch (e) {}
}

async function pushCloudSyncPayload(payload) {
  const url = getCloudSyncUrl();
  if (!url) return;
  try {
    await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(payload)
    });
  } catch (e) {}
}

/* =========================================================================
   【Google Identity Services (GIS) 登入與權限閘道】
   ========================================================================= */
function decodeJwtPayload(token) {
  const base64Url = token.split('.')[1];
  const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  const jsonPayload = decodeURIComponent(
    atob(base64).split('').map(c => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2)).join('')
  );
  return JSON.parse(jsonPayload);
}

async function handleGoogleCredentialResponse(response) {
  try {
    const profile = decodeJwtPayload(response.credential);
    const email = String(profile.email || '').toLowerCase();
    const name = profile.name || email.split('@')[0];
    const picture = profile.picture || '';

    const sessionData = { email, name, picture, exp: profile.exp || 0 };
    localStorage.setItem('kashin_google_session', JSON.stringify(sessionData));

    await syncCloudKeysFromServer();
    const access = evaluateUserAccess(email);
    if (!access.allowed) {
      showRegistrationScreen(sessionData);
      return;
    }
    enterApp(email, name, picture, access.isAdmin);
  } catch (err) {
    document.getElementById('auth-msg').textContent = 'Google 登入驗證解析失敗，請重試。';
  }
}

function initGoogleSignIn() {
  const btnContainer = document.getElementById('google-signin-btn');
  const tryRender = () => {
    if (window.google && google.accounts && google.accounts.id) {
      google.accounts.id.initialize({
        client_id: DEFAULT_GOOGLE_CLIENT_ID,
        callback: handleGoogleCredentialResponse,
        auto_select: false
      });
      btnContainer.innerHTML = '';
      google.accounts.id.renderButton(btnContainer, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        text: 'signin_with',
        locale: 'zh-TW',
        width: 280
      });
    } else {
      setTimeout(tryRender, 150);
    }
  };
  tryRender();
}

window.onload = async function() {
  renderQuickCommands();
  updateVoiceAutoSendUI();
  try {
    const saved = JSON.parse(localStorage.getItem('kashin_google_session') || 'null');
    if (saved && saved.email) {
      await syncCloudKeysFromServer();
      const access = evaluateUserAccess(saved.email);
      if (!access.allowed) {
        showRegistrationScreen(saved);
        return;
      }
      enterApp(saved.email, saved.name, saved.picture, access.isAdmin);
      return;
    }
  } catch (e) {}
  showAuth();
  initGoogleSignIn();
};

function showAuth() {
  appScreen.classList.add('hidden');
  registerScreen.classList.add('hidden');
  authScreen.classList.remove('hidden');
}

async function enterApp(email, name, picture, isAdmin) {
  currentUser = { email, name, picture, isAdmin };
  authScreen.classList.add('hidden');
  registerScreen.classList.add('hidden');
  appScreen.classList.remove('hidden');

  document.getElementById('header-username').textContent = name || email;

  const setAvatar = (imgId, pulseId) => {
    const imgEl = document.getElementById(imgId);
    const pulseEl = document.getElementById(pulseId);
    if (picture) {
      imgEl.src = picture;
      imgEl.classList.remove('hidden');
      pulseEl.classList.add('hidden');
    } else {
      imgEl.classList.add('hidden');
      pulseEl.classList.remove('hidden');
    }
  };
  setAvatar('desktop-avatar', 'desktop-pulse');
  setAvatar('mobile-avatar', 'mobile-pulse');

  const roleText = isAdmin ? '管理員' : '一般使用者';
  ['desktop-role', 'mobile-role'].forEach(id => {
    const badge = document.getElementById(id);
    badge.textContent = roleText;
    badge.classList.toggle('admin-badge', isAdmin);
  });

  renderSharedKeysUI();
  startWeatherNotificationLoop();

  const vault = getAccountVault(email);
  if (Array.isArray(vault.chatMessages) && vault.chatMessages.length > 0) {
    messagesState = vault.chatMessages;
  } else {
    const gKeys = getKeysByType('gemini');
    const qKeys = getKeysByType('groq');
    const hasKey = gKeys.length > 0 || qKeys.length > 0;
    messagesState = [{
      id: 'welcome-' + Date.now(),
      role: 'bot',
      text: hasKey
        ? `已連線（${email}），目前身分：${roleText}。可點擊左下角麥克風圖示進行語音輸入，或開啟「全功能中心」使用各項工具。`
        : `歡迎 ${name}（${email}）！目前尚未設定 AI 金鑰，輸入 /addkey 貼上金鑰後將自動存入你的帳戶並同步。`,
      time: formatTime(),
      fav: false
    }];
  }
  renderMessages();

  if (pendingWakeOnEnter) {
    pendingWakeOnEnter = false;
    try { sessionStorage.removeItem('kashin_pending_wake'); } catch (e) {}
    setTimeout(() => {
      playWakeChime();
      if (!isListening) toggleVoice(true);
    }, 300);
  } else {
    showToast(`${roleText}已登入：${email}`);
  }
}

function logout() {
  localStorage.removeItem('kashin_google_session');
  if (window.google && google.accounts && google.accounts.id) {
    google.accounts.id.disableAutoSelect();
  }
  if (isListening) stopVoiceSession(true);
  currentUser = { email: '', name: '', picture: '', isAdmin: false };
  showAuth();
  initGoogleSignIn();
  showToast('已登出 Google 帳號');
      }
