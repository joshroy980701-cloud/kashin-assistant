function renderMultiLinkListHtml(appId, list) {
  if (!Array.isArray(list) || !list.length) return '';
  return list.map(item => `
    <div class="app-sublink-item">
      <div class="app-sublink-info">
        <div class="app-sublink-label">${escapeHtml(item.label || '已綁定連結')}</div>
        <div class="app-sublink-url" title="${escapeHtml(item.url)}">${escapeHtml(item.url)}</div>
      </div>
      <div class="app-sublink-actions">
        <button class="pill-btn active spring-btn btn-xs" onclick="triggerSingleLinkRead('${escapeHtml(appId)}','${escapeHtml(item.id)}')">讀取</button>
        <button class="pill-btn spring-btn btn-xs" onclick="window.open('${escapeHtml(item.url)}','_blank','noopener')">開啟</button>
        <button class="pill-btn danger spring-btn btn-xs" onclick="removeProfileLink('${escapeHtml(appId)}','${escapeHtml(item.id)}')">解除</button>
      </div>
    </div>
  `).join('');
}

function refreshProfileBadges() {
  // 1. 其他應用程式連結（同一程式可綁定多組連結）與已生成自動化指令
  const customApps = getCustomApps(currentUser.email);
  const totalCustomLinks = customApps.reduce((sum, g) => sum + (g.links?.length || 0), 0);
  const customBadge = document.getElementById('badge-custom-apps');
  const customPreview = document.getElementById('preview-custom-apps');
  if (customBadge && customPreview) {
    customBadge.textContent = `${customApps.length} 程式 / ${totalCustomLinks} 連結`;
    customBadge.classList.toggle('connected', totalCustomLinks > 0);
    customPreview.innerHTML = customApps.map(group => `
      <div class="app-group-card">
        <div class="app-group-header">
          <div class="app-group-title">
            <span>📱 ${escapeHtml(group.name)}</span>
            <span class="app-group-count">${group.links.length} 組連結</span>
          </div>
          <div class="app-sublink-actions">
            <button class="pill-btn active spring-btn btn-xs" onclick="promptAddLinkToCustomApp('${escapeHtml(group.id)}')">＋ 新增連結</button>
            <button class="pill-btn spring-btn btn-xs" onclick="reScanCustomAppGroup('${escapeHtml(group.id)}')">全部讀取</button>
            <button class="pill-btn danger spring-btn btn-xs" onclick="removeCustomAppGroup('${escapeHtml(group.id)}')">移除程式</button>
          </div>
        </div>
        <div class="app-sublink-list">
          ${group.links.map(lnk => `
            <div class="app-sublink-item">
              <div class="app-sublink-info">
                <div class="app-sublink-label">${escapeHtml(lnk.label)}</div>
                <div class="app-sublink-url" title="${escapeHtml(lnk.url)}">${escapeHtml(lnk.url)}</div>
              </div>
              <div class="app-sublink-actions">
                <button class="pill-btn active spring-btn btn-xs" onclick="reScanCustomAppLink('${escapeHtml(group.id)}','${escapeHtml(lnk.id)}')">讀取</button>
                <button class="pill-btn spring-btn btn-xs" onclick="window.open('${escapeHtml(lnk.url)}','_blank','noopener')">開啟</button>
                <button class="pill-btn danger spring-btn btn-xs" onclick="removeCustomAppLink('${escapeHtml(group.id)}','${escapeHtml(lnk.id)}')">解除</button>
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
        <div class="auto-prompt-item">
          <div class="app-sublink-info">
            <div class="app-sublink-label" style="color:#ffffff;">${escapeHtml(ap.title)}</div>
            <div class="app-sublink-url" title="${escapeHtml(ap.prompt)}">${escapeHtml(ap.prompt)}</div>
          </div>
          <div class="app-sublink-actions">
            <button class="pill-btn active spring-btn btn-xs" onclick="triggerAutoPromptFromModal('${escapeHtml(ap.prompt)}')">執行</button>
            <button class="pill-btn danger spring-btn btn-xs" onclick="removeAutoPrompt('${escapeHtml(ap.id)}')">移除</button>
          </div>
        </div>
      `).join('');
    } else {
      autoWrap.classList.add('hidden');
    }
  }

  const profiles = getProfileLinks(currentUser.email);

  // 2. Google 日曆（多連結清單）
  const gcalLinks = profiles.gcal || [];
  const gcalBadge = document.getElementById('badge-gcal');
  const gcalPreview = document.getElementById('preview-gcal');
  if (gcalBadge && gcalPreview) {
    gcalBadge.textContent = `${gcalLinks.length} 組連結`;
    gcalBadge.classList.toggle('connected', gcalLinks.length > 0);
    gcalPreview.innerHTML = renderMultiLinkListHtml('gcal', gcalLinks);
  }

  // 3. Google Maps（預設起點/GPS + 多組地圖連結）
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
        <div class="app-sublink-info">
          <div class="app-sublink-label">${escapeHtml(parts.join(' ｜ '))}</div>
        </div>
        <button class="pill-btn danger spring-btn btn-xs" onclick="disconnectGoogleMapsOrigin()">清除起點</button>
      `;
    } else {
      gmapsStatus.classList.add('hidden');
    }
    gmapsPreview.innerHTML = renderMultiLinkListHtml('gmaps', gmapsLinks);
  }

  // 4. 郵箱帳號
  const emails = getBoundEmails();
  const emailBadge = document.getElementById('badge-emails');
  const emailPreview = document.getElementById('preview-emails');
  if (emailBadge && emailPreview) {
    emailBadge.textContent = `${emails.length} 組信箱`;
    emailBadge.classList.toggle('connected', emails.length > 0);
    emailPreview.innerHTML = emails.map(e => `
      <div class="app-sublink-item">
        <div class="app-sublink-info">
          <div class="app-sublink-label">[${escapeHtml(e.provider.toUpperCase())}] ${escapeHtml(e.email)}</div>
        </div>
        <div class="app-sublink-actions">
          <button class="pill-btn active spring-btn btn-xs" onclick="openEmailComposeWindow('${escapeHtml(e.provider)}','${escapeHtml(e.email)}','','','')">發信</button>
          <button class="pill-btn danger spring-btn btn-xs" onclick="removeBoundEmailAccount('${escapeHtml(e.email)}')">移除</button>
        </div>
      </div>
    `).join('');
  }

  // 5. Spotify / YouTube / Instagram / Threads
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

  const cloudBadge = document.getElementById('badge-cloud');
  if (cloudBadge) {
    const hasCloud = Boolean(getCloudSyncUrl());
    cloudBadge.textContent = hasCloud ? '雲端同步中' : '本機已同步';
    cloudBadge.classList.toggle('connected', hasCloud);
  }
}
