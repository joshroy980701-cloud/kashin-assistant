/* =========================================================================
   【快捷指令、提示詞建議與彈窗控制】
   ========================================================================= */
function renderQuickCommands() {
  const desktopList = document.getElementById('desktop-quick-list');
  const mobileList = document.getElementById('mobile-quick-list');
  desktopList.innerHTML = '';
  mobileList.innerHTML = '';

  QUICK_COMMANDS.forEach((cmd, idx) => {
    const makeBtn = () => {
      const btn = document.createElement('button');
      btn.className = 'quick-item spring-btn stagger-item';
      btn.style.setProperty('--stagger-idx', idx);
      btn.innerHTML = `<span class="quick-item-title">${cmd.title}</span><span class="quick-item-desc">${cmd.desc}</span>`;
      btn.onclick = () => {
        closeDrawer();
        if (cmd.openHub) {
          openAllFeaturesModal();
          return;
        }
        if (cmd.openApps) {
          openAppsModal();
          return;
        }
        input.value = cmd.prompt;
        if (cmd.fillOnly) {
          input.focus();
          handleComposerInput();
          showToast('請繼續輸入內容或點選上方提示詞');
        } else {
          send();
        }
      };
      return btn;
    };
    desktopList.appendChild(makeBtn());
    mobileList.appendChild(makeBtn());
  });
}

function handleComposerInput() {
  const val = input.value.trim().toLowerCase();
  if (!val) {
    promptSuggestBox.classList.add('hidden');
    promptSuggestBox.innerHTML = '';
    return;
  }

  const matched = PROMPT_SUGGESTIONS.filter(item =>
    item.keywords.some(kw => val.includes(kw)) || item.text.toLowerCase().includes(val)
  ).slice(0, 4);

  if (!matched.length) {
    promptSuggestBox.classList.add('hidden');
    return;
  }

  promptSuggestBox.classList.remove('hidden');
  promptSuggestBox.innerHTML = matched.map(item => `
    <button class="suggest-item spring-btn" onclick="selectPromptSuggestion('${escapeHtml(item.text)}')">
      <span>${escapeHtml(item.text)}</span>
      <span class="suggest-tag">${escapeHtml(item.tag)}・點擊直接傳送</span>
    </button>
  `).join('');
}

function selectPromptSuggestion(promptText) {
  promptSuggestBox.classList.add('hidden');
  input.value = promptText;
  send();
}

function openAllFeaturesModal() {
  document.getElementById('all-features-modal').classList.add('open');
  const tomorrow = new Date(Date.now() + 24 * 3600 * 1000);
  const localIso = new Date(tomorrow.getTime() - tomorrow.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const calInput = document.getElementById('hub-cal-datetime');
  if (calInput && !calInput.value) calInput.value = localIso;

  renderHubEmails();
  renderMapTree();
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

function quickAddKey(inputId) {
  const el = document.getElementById(inputId);
  const val = el.value.trim();
  if (!val) return showToast('請先貼上 API 金鑰');
  el.value = '';
  closeDrawer();
  input.value = '/addkey ' + val;
  send();
}

/* =========================================================================
   【對話記憶與雙 AI 引擎（Gemini + Groq）】
   ========================================================================= */
function getHistory(accountKey) {
  const vault = getAccountVault(accountKey);
  if (Array.isArray(vault.aiHistory)) return vault.aiHistory;
  try { return JSON.parse(localStorage.getItem('kashin_hist_' + accountKey) || '[]'); } catch (e) { return []; }
}

function saveHistory(accountKey, hist) {
  const trimmed = hist.slice(-8);
  localStorage.setItem('kashin_hist_' + accountKey, JSON.stringify(trimmed));
  saveAccountVault(accountKey, { aiHistory: trimmed, chatMessages: messagesState.slice(-50) });
}

async function tryGeminiEngine(accountKey, requestContents, isActionTask, isSearchTask) {
  const keys = getKeysByType("gemini");
  if (!keys.length) return null;

  const localHistory = JSON.parse(JSON.stringify(requestContents));
  const payload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: localHistory
  };

  if (isActionTask) {
    payload.tools = [{ functionDeclarations: getToolDeclarations() }];
  } else if (isSearchTask) {
    payload.tools = [{ google_search: {} }];
  }

  let res = await fetchGemini(keys, payload);
  if (!res.ok && isSearchTask) {
    delete payload.tools;
    res = await fetchGemini(keys, payload);
  }
  if (!res.ok) return null;

  let candidate = res.data?.candidates?.[0]?.content;
  let fnPart = candidate?.parts?.find(p => p.functionCall);

  if (fnPart) {
    const fnCall = fnPart.functionCall;
    const toolResult = await executeLocalTool(fnCall.name, fnCall.args || {}, accountKey);
    localHistory.push(candidate);
    localHistory.push({
      role: "user",
      parts: [{ functionResponse: { name: fnCall.name, response: toolResult } }]
    });
    const followupPayload = {
      systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
      contents: localHistory
    };
    if (toolResult && toolResult.needsSearchFallback) {
      followupPayload.tools = [{ google_search: {} }];
    }
    res = await fetchGemini(keys, followupPayload);
    if (!res.ok && followupPayload.tools) {
      delete followupPayload.tools;
      res = await fetchGemini(keys, followupPayload);
    }
    if (!res.ok) return null;
    candidate = res.data?.candidates?.[0]?.content;
  }

  return candidate?.parts?.map(p => p.text).filter(Boolean).join("\n") || null;
}

async function fetchGemini(keys, payload) {
  for (const key of keys) {
    try {
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${encodeURIComponent(key)}`;
      const response = await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload)
      });
      if (response.ok) return { ok: true, data: await response.json() };
    } catch (e) {}
  }
  return { ok: false };
}

async function tryGroqEngine(accountKey, history, files, isActionTask, parsedAppContext) {
  const keys = getKeysByType("groq");
  if (!keys.length) return null;

  const messages = [{ role: "system", content: SYSTEM_PROMPT }];
  for (let i = 0; i < history.length; i++) {
    const item = history[i];
    let txt = item.parts?.map(p => p.text).filter(Boolean).join("\n") || "";
    if (i === history.length - 1) {
      if (parsedAppContext) txt += parsedAppContext;
      if (files && files.length) {
        const textFiles = files.filter(f => !f.isImage && !f.isPdf && !f.isAudio && f.data)
          .map(f => `\n【檔案：${f.name}】\n${String(f.data).slice(0, 6000)}`).join("\n");
        if (textFiles) txt += textFiles;
      }
    }
    if (txt) messages.push({ role: item.role === "model" ? "assistant" : "user", content: txt });
  }

  const tools = isActionTask ? toOpenAITools(getToolDeclarations()) : undefined;
  let res = await fetchGroq(keys, messages, tools);
  if (!res.ok) return null;

  let msg = res.data?.choices?.[0]?.message;
  if (msg && msg.tool_calls && msg.tool_calls.length > 0) {
    messages.push({ role: "assistant", content: msg.content || null, tool_calls: msg.tool_calls });
    for (const tc of msg.tool_calls) {
      let args = {};
      try { args = JSON.parse(tc.function.arguments || "{}"); } catch (e) {}
      const toolResult = await executeLocalTool(tc.function.name, args, accountKey);
      messages.push({ role: "tool", tool_call_id: tc.id, content: JSON.stringify(toolResult) });
    }
    res = await fetchGroq(keys, messages, undefined);
    if (!res.ok) return null;
    msg = res.data?.choices?.[0]?.message;
  }

  return msg?.content ? msg.content.trim() : null;
}

async function fetchGroq(keys, messages, tools) {
  const url = "https://api.groq.com/openai/v1/chat/completions";
  for (const model of GROQ_MODELS) {
    for (const key of keys) {
      try {
        const body = { model, messages, temperature: 0.5 };
        if (tools && tools.length) {
          body.tools = tools;
          body.tool_choice = "auto";
        }
        const response = await fetch(url, {
          method: "POST",
          headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify(body)
        });
        if (response.ok) return { ok: true, data: await response.json() };
      } catch (e) {}
    }
  }
  return { ok: false };
}

function toOpenAITools(geminiTools) {
  return geminiTools.map(t => {
    const props = {};
    const rawProps = t.parameters?.properties || {};
    for (const key in rawProps) {
      props[key] = {
        type: String(rawProps[key].type || "string").toLowerCase(),
        description: rawProps[key].description || ""
      };
    }
    return {
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: { type: "object", properties: props, required: t.parameters?.required || [] }
      }
    };
  });
}

async function processMessageLocal(userText, attachments) {
  const accountKey = currentUser.email;
  const rawText = String(userText || "").trim();
  const files = Array.isArray(attachments) ? attachments : [];
  lastGeneratedRouteData = null;

  if (rawText.startsWith("/addkey ") || /^(AIzaSy|gsk_)[A-Za-z0-9_-]{16,}$/.test(rawText)) {
    const newKey = rawText.replace("/addkey ", "").trim();
    if (newKey.startsWith("AIzaSy")) {
      await addKeyToSharedPool("gemini", newKey);
      return "已將 Gemini 金鑰存入你的帳戶並完成同步。";
    }
    if (newKey.startsWith("gsk_")) {
      await addKeyToSharedPool("groq", newKey);
      return "已將 Groq 金鑰存入你的帳戶並完成同步。";
    }
    return "格式錯誤：Gemini 金鑰須以 AIzaSy 開頭，Groq 金鑰須以 gsk_ 開頭。";
  }

  if (rawText === "/keys") {
    const gKeys = getKeysByType("gemini");
    const qKeys = getKeysByType("groq");
    return `目前帳戶已同步金鑰：\n• Gemini：${gKeys.length} 組\n• Groq：${qKeys.length} 組`;
  }

  const isTransitCmd = /^\/transit(\s|$)/i.test(rawText);
  const text = isTransitCmd ? rawText.replace(/^\/transit\s*/i, "").trim() : rawText;

  let history = getHistory(accountKey);
  const fileLabel = files.length ? `[附件：${files.map(f => f.name).join(", ")}] ` : "";
  const storedUserText = fileLabel + (text || "請分析以上附件內容。");
  history.push({ role: "user", parts: [{ text: storedUserText }] });
  if (history.length > 8) history = history.slice(history.length - 8);

  const urlInspection = await inspectAppUrlsInText(text);
  const parsedAppContext = urlInspection.context;

  const hasAudioOnly = files.length > 0 && files.every(f => f.isAudio);
  const isRouteTask = /(要去|怎麼去|如何前往|規劃路線|路線|導航|帶我去|前往|從.+到.+|directions|navigate|route to)/i.test(text);
  const isTransitTask = isTransitCmd || /(公車|客運|巴士|火車|台鐵|高鐵|捷運|地鐵|地鉄|輕軌|新幹線|山手線|JR|KTX|TGV|Eurostar|ICE|Amtrak|MRT|LRT|列車|飛機|航班|班機|機票|時刻表|首班車|末班車|誤點|停駛|起飛|降落|轉乘|車站|機場|航廈|登機門|渡輪|船班|flight|train|bus|metro|subway|transit|shinkansen)/i.test(text);
  const isActionTask = (!files.length || hasAudioOnly) && !parsedAppContext && (
    isRouteTask ||
    /(播放|音樂|歌單|spotify|鬧鐘|alarm|日曆|行事曆|行程|會議|天氣|氣溫|降雨|郵箱|信箱|gmail|outlook|發信|地圖|map|收藏|洲|國家|縣市|youtube|ig|threads|待辦|任務)/i.test(text)
  );
  const isSearchTask = !files.length && !isActionTask && (urlInspection.needsSearch || isTransitTask || /(查|搜尋|新聞|最新|今天|明天|匯率|股價|比賽|比分)/i.test(text));

  const currentParts = [];
  files.forEach(f => {
    if ((f.isImage || f.isPdf || f.isAudio) && f.data) {
      currentParts.push({ inlineData: { mimeType: f.mimeType, data: f.data } });
    } else if (f.data) {
      currentParts.push({ text: `【檔案：${f.name}】\n${String(f.data).slice(0, 8000)}` });
    }
  });

  const nowTaipei = new Date().toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false });
  const isoTaipei = new Date(Date.now() + 8 * 3600 * 1000).toISOString().replace('Z', '+08:00');
  const mapsCfg = getMapsConfig(accountKey);
  const originHint = mapsCfg.defaultOrigin ? `；使用者已綁定預設出發地為「${mapsCfg.defaultOrigin}」` : "";

  let promptText = isRouteTask
    ? `${text}\n（目前台灣時間 ${nowTaipei}${originHint}。請務必呼叫 planCompleteRoute 產生導航連結，並提供完整的起終點路線、轉乘步驟與國內／國際即時交通工具班次與誤點動態）`
    : isTransitTask
      ? `${text}\n（目前台灣時間 ${nowTaipei}，請透過 Google 搜尋查詢國內及國際最新交通時刻表、即時航班／高鐵／新幹線／地鐵／公車班次、誤點與月台或航廈資訊）`
      : isActionTask
        ? `${text}\n（目前台灣時間 ${nowTaipei}，ISO 參考時間 ${isoTaipei}）`
        : (text || "請直接說明這些圖片、語音或檔案的核心重點。");
  if (parsedAppContext) promptText += parsedAppContext;
  currentParts.push({ text: promptText });

  const requestContents = history.slice(0, -1).concat([{ role: "user", parts: currentParts }]);

  let replyText = await tryGeminiEngine(accountKey, requestContents, isActionTask, isSearchTask);
  if (!replyText) {
    replyText = await tryGroqEngine(accountKey, history, files, isActionTask, parsedAppContext);
  }

  if (!replyText) {
    return "目前帳戶尚未設定可用金鑰，請直接貼上 Gemini（AIzaSy...）或 Groq（gsk_...）金鑰，首次輸入後即自動存入帳戶並同步。";
  }

  history.push({ role: "model", parts: [{ text: replyText }] });
  saveHistory(accountKey, history);
  return replyText;
}

/* =========================================================================
   【多檔案與圖片壓縮上傳】
   ========================================================================= */
async function handleFilesSelected(event) {
  const fileList = Array.from(event.target.files || []);
  event.target.value = '';
  if (!fileList.length) return;

  const slotsLeft = 5 - pendingAttachments.length;
  if (slotsLeft <= 0) return showToast('單次最多可附加 5 個檔案');

  const selected = fileList.slice(0, slotsLeft);
  for (const file of selected) {
    if (file.type.startsWith('image/')) {
      pendingAttachments.push(await compressImageFile(file));
    } else if (file.type === 'application/pdf') {
      if (file.size > 4 * 1024 * 1024) {
        showToast(`${file.name} 超過 4MB 上限`);
        continue;
      }
      pendingAttachments.push({
        id: 'att-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        name: file.name,
        mimeType: 'application/pdf',
        isImage: false,
        isPdf: true,
        data: await readFileAsBase64(file)
      });
    } else {
      pendingAttachments.push({
        id: 'att-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        name: file.name,
        mimeType: file.type || 'text/plain',
        isImage: false,
        isPdf: false,
        data: await readFileAsText(file)
      });
    }
  }
  renderAttachmentStrip();
}

function compressImageFile(file) {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = e => {
      const img = new Image();
      img.onload = () => {
        const maxDim = 1280;
        let w = img.width, h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w > h) { h = Math.round((h * maxDim) / w); w = maxDim; }
          else { w = Math.round((w * maxDim) / h); h = maxDim; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
        resolve({
          id: 'att-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
          name: file.name,
          mimeType: 'image/jpeg',
          isImage: true,
          isPdf: false,
          previewUrl: dataUrl,
          data: dataUrl.split(',')[1]
        });
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function readFileAsBase64(file) {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = e => resolve(String(e.target.result).split(',')[1] || '');
    reader.readAsDataURL(file);
  });
}

function readFileAsText(file) {
  return new Promise(resolve => {
    const reader = new FileReader();
    reader.onload = e => resolve(String(e.target.result || '').slice(0, 12000));
    reader.readAsText(file);
  });
}

function removePendingAttachment(id) {
  pendingAttachments = pendingAttachments.filter(a => a.id !== id);
  renderAttachmentStrip();
}

function renderAttachmentStrip() {
  if (!pendingAttachments.length) {
    attachmentStrip.classList.add('hidden');
    attachmentStrip.innerHTML = '';
    attachBtn.classList.remove('has-files');
    return;
  }
  attachBtn.classList.add('has-files');
  attachmentStrip.classList.remove('hidden');
  attachmentStrip.innerHTML = pendingAttachments.map(att => {
    const mediaHtml = att.isImage
      ? `<img class="att-preview-thumb" src="${att.previewUrl}" alt="">`
      : `<span class="att-preview-icon"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg></span>`;
    return `
      <div class="att-preview-item">
        ${mediaHtml}
        <span class="att-preview-name">${escapeHtml(att.name)}</span>
        <button class="att-remove-btn spring-btn" onclick="removePendingAttachment('${att.id}')" title="移除">×</button>
      </div>
    `;
  }).join('');
}

/* =========================================================================
   【對話訊息列表渲染、手勢收藏與訊息發送】
   ========================================================================= */
function setFilter(filter, btnEl) {
  currentFilter = filter;
  document.querySelectorAll('.filter-group .pill-btn').forEach(b => b.classList.remove('active'));
  btnEl.classList.add('active');
  renderMessages();
}

function buildMessageNode(msg, staggerIdx) {
  const wrapper = document.createElement('div');
  wrapper.className = 'swipe-wrapper stagger-item';
  wrapper.dataset.msgId = msg.id;
  wrapper.style.setProperty('--stagger-idx', Math.min(staggerIdx, 6));

  const actionsBg = document.createElement('div');
  actionsBg.className = 'swipe-actions-bg';
  actionsBg.innerHTML = `
    <button class="swipe-action-pill spring-btn" onclick="copyMsg('${msg.id}')">複製</button>
    <button class="swipe-action-pill fav spring-btn" onclick="toggleFav('${msg.id}')">${msg.fav ? '取消收藏' : '收藏'}</button>
    <button class="swipe-action-pill spring-btn" onclick="deleteMsg('${msg.id}')">移除</button>
  `;

  const row = document.createElement('div');
  row.className = `msg-row ${msg.role === 'user' ? 'user-row' : 'bot-row'}`;

  const card = document.createElement('div');
  card.className = `msg-card spring-card ${msg.role} ${msg.fav ? 'bookmarked' : ''}`;

  let attachmentsHtml = '';
  if (msg.attachments && msg.attachments.length) {
    const itemsHtml = msg.attachments.map(att => {
      if (att.isImage && att.previewUrl) {
        return `<img class="msg-thumb-img" src="${att.previewUrl}" alt="${escapeHtml(att.name)}">`;
      }
      if (att.isAudio) {
        return `<span class="msg-file-chip">🎙️ ${escapeHtml(att.name)}</span>`;
      }
      return `<span class="msg-file-chip">📄 ${escapeHtml(att.name)}</span>`;
    }).join('');
    attachmentsHtml = `<div class="msg-thumbs">${itemsHtml}</div>`;
  }

  let routeHtml = '';
  if (msg.routeData && msg.routeData.destination) {
    const rd = msg.routeData;
    routeHtml = `
      <div class="route-action-strip">
        <div class="route-action-header">🗺️ Google Maps 一鍵導航（${escapeHtml(rd.originDisplay)} → ${escapeHtml(rd.destination)}）</div>
        <div class="route-btn-group">
          <a class="route-nav-btn spring-btn" href="${escapeHtml(rd.transitUrl)}" target="_blank" rel="noopener">🚆 大眾運輸導航</a>
          <a class="route-nav-btn spring-btn" href="${escapeHtml(rd.drivingUrl)}" target="_blank" rel="noopener">🚗 開車導航</a>
          <a class="route-nav-btn spring-btn" href="${escapeHtml(rd.walkingUrl)}" target="_blank" rel="noopener">🚶 步行導航</a>
        </div>
      </div>
    `;
  }

  card.innerHTML = `${attachmentsHtml}<div>${escapeHtml(msg.text)}</div>${routeHtml}<div class="msg-meta"><span>${msg.time}</span>${msg.fav ? '<span class="fav-tag">★ 已收藏</span>' : ''}</div>`;

  let lastTapTime = 0;
  const triggerRippleAndFav = (clientX, clientY) => {
    const rect = card.getBoundingClientRect();
    const ripple = document.createElement('span');
    ripple.className = 'ripple-wave';
    ripple.style.left = (clientX - rect.left) + 'px';
    ripple.style.top = (clientY - rect.top) + 'px';
    card.appendChild(ripple);
    setTimeout(() => ripple.remove(), 520);
    toggleFav(msg.id, true);
  };

  card.addEventListener('dblclick', e => triggerRippleAndFav(e.clientX, e.clientY));

  let startX = 0, startY = 0, deltaX = 0, isSwiping = false;
  card.addEventListener('touchstart', e => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
    deltaX = 0;
    isSwiping = false;
  }, { passive: true });

  card.addEventListener('touchmove', e => {
    if (e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    if (!isSwiping && Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) isSwiping = true;
    if (isSwiping && dx < 0) {
      deltaX = Math.max(dx, -148);
      row.style.transition = 'none';
      row.style.transform = `translate3d(${deltaX}px, 0, 0)`;
    }
  }, { passive: true });

  card.addEventListener('touchend', e => {
    row.style.transition = 'transform 0.28s var(--spring-ease)';
    if (isSwiping) {
      if (deltaX < -56) {
        row.style.transform = 'translate3d(-144px, 0, 0)';
        wrapper.classList.add('swiped');
      } else {
        row.style.transform = 'translate3d(0, 0, 0)';
        wrapper.classList.remove('swiped');
      }
      return;
    }
    const now = Date.now();
    if (now - lastTapTime < 280 && e.changedTouches.length === 1) {
      const t = e.changedTouches[0];
      triggerRippleAndFav(t.clientX, t.clientY);
      lastTapTime = 0;
    } else {
      lastTapTime = now;
    }
  });

  row.appendChild(card);
  wrapper.appendChild(actionsBg);
  wrapper.appendChild(row);
  return wrapper;
}

function appendSingleMessage(msg) {
  if (messagesState.length > 50) {
    messagesState.shift();
    if (chat.firstChild) chat.firstChild.remove();
  }
  if (currentUser.email) {
    saveAccountVault(currentUser.email, { chatMessages: messagesState.slice(-50) });
  }
  const keyword = document.getElementById('search-input').value.trim().toLowerCase();
  if (currentFilter !== 'all' || keyword) {
    renderMessages();
    return;
  }
  const emptyHint = chat.querySelector('.empty-hint');
  if (emptyHint) emptyHint.remove();
  chat.appendChild(buildMessageNode(msg, 0));
  chat.scrollTop = chat.scrollHeight;
}

function renderMessages() {
  const keyword = document.getElementById('search-input').value.trim().toLowerCase();
  chat.innerHTML = '';

  const filtered = messagesState.filter(m => {
    if (currentFilter === 'bot' && m.role !== 'bot') return false;
    if (currentFilter === 'fav' && !m.fav) return false;
    if (keyword && !m.text.toLowerCase().includes(keyword)) return false;
    return true;
  });

  if (!filtered.length) {
    const empty = document.createElement('div');
    empty.className = 'empty-hint';
    empty.style.cssText = 'text-align:center;color:var(--text-secondary);font-size:13px;padding:32px 16px;';
    empty.textContent = '目前篩選條件下無符合的對話內容';
    chat.appendChild(empty);
    return;
  }

  const frag = document.createDocumentFragment();
  filtered.forEach((msg, idx) => frag.appendChild(buildMessageNode(msg, idx)));
  chat.appendChild(frag);
  chat.scrollTop = chat.scrollHeight;
}

function copyMsg(id) {
  const target = messagesState.find(m => m.id === id);
  if (!target) return;
  navigator.clipboard?.writeText(target.text);
  showToast('已複製訊息內容');
  renderMessages();
}

function toggleFav(id, silentRender) {
  const target = messagesState.find(m => m.id === id);
  if (!target) return;
  target.fav = !target.fav;
  saveAccountVault(currentUser.email, { chatMessages: messagesState.slice(-50) });
  showToast(target.fav ? '已加入光波收藏並同步' : '已取消收藏');
  if (silentRender) setTimeout(() => renderMessages(), 220);
  else renderMessages();
}

function deleteMsg(id) {
  messagesState = messagesState.filter(m => m.id !== id);
  saveAccountVault(currentUser.email, { chatMessages: messagesState.slice(-50) });
  const node = chat.querySelector(`[data-msg-id="${id}"]`);
  if (node) node.remove();
  showToast('已從畫面移除該則訊息');
}

function appendSkeletonLoader() {
  const row = document.createElement('div');
  row.className = 'msg-row bot-row stagger-item';
  row.style.setProperty('--stagger-idx', 0);
  row.innerHTML = `
    <div class="skeleton-card" style="width:74%;max-width:400px;">
      <div class="skeleton-line" style="width:36%;"></div>
      <div class="skeleton-line" style="width:90%;"></div>
      <div class="skeleton-line" style="width:64%;"></div>
    </div>
  `;
  chat.appendChild(row);
  chat.scrollTop = chat.scrollHeight;
  return row;
}

async function send() {
  const text = input.value.trim();
  const filesToSend = pendingAttachments.slice();
  if (!text && !filesToSend.length) return;

  input.value = '';
  promptSuggestBox.classList.add('hidden');
  pendingAttachments = [];
  renderAttachmentStrip();

  const userMsg = {
    id: 'u-' + Date.now(),
    role: 'user',
    text: text || (filesToSend.length ? `已傳送 ${filesToSend.length} 個附件` : ''),
    attachments: filesToSend,
    time: formatTime(),
    fav: false
  };
  messagesState.push(userMsg);
  appendSingleMessage(userMsg);

  sendBtn.disabled = true;
  const skeletonEl = appendSkeletonLoader();

  try {
    const replyText = await processMessageLocal(text, filesToSend);
    skeletonEl.remove();
    sendBtn.disabled = false;
    const botMsg = {
      id: 'b-' + Date.now(),
      role: 'bot',
      text: replyText,
      routeData: lastGeneratedRouteData || null,
      time: formatTime(),
      fav: false
    };
    messagesState.push(botMsg);
    appendSingleMessage(botMsg);
  } catch (err) {
    skeletonEl.remove();
    sendBtn.disabled = false;
    const errMsg = {
      id: 'e-' + Date.now(),
      role: 'bot',
      text: '執行失敗：' + err.message,
      time: formatTime(),
      fav: false
    };
    messagesState.push(errMsg);
    appendSingleMessage(errMsg);
  }
}

function resetMemory() {
  localStorage.removeItem('kashin_hist_' + currentUser.email);
  saveAccountVault(currentUser.email, { aiHistory: [], chatMessages: [] });
  const sysMsg = {
    id: 'sys-' + Date.now(),
    role: 'bot',
    text: '已清除你的對話記憶（帳號金鑰、地圖設定、綁定連結與行程設定仍完整保留）。',
    time: formatTime(),
    fav: false
  };
  messagesState.push(sysMsg);
  appendSingleMessage(sysMsg);
  showToast('對話記憶已重置');
}
