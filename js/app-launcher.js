/* =========================================================================
   【Kashin Assistant 應用程式優先啟動引擎】
   規範：凡功能需使用外部或已綁定應用程式（播音樂、導航、行事曆、信箱、自訂工具），
         一律「先開啟該應用程式主畫面 → 確認開啟後再執行指定動作」。
   ========================================================================= */

(function () {
  'use strict';

  const APP_LAUNCH_REGISTRY = {
    spotify: {
      name: 'Spotify 音樂',
      profileKey: 'spotify',
      aliases: ['spotify', '音樂', '歌曲', '放歌', '聽歌'],
      webHome: 'https://open.spotify.com/',
      buildAction: function (query) {
        const q = String(query || '').trim();
        return {
          native: q ? 'spotify:search:' + encodeURIComponent(q) : 'spotify://',
          web: q ? 'https://open.spotify.com/search/' + encodeURIComponent(q) : 'https://open.spotify.com/'
        };
      }
    },
    ytmusic: {
      name: 'YouTube Music',
      profileKey: 'youtube',
      aliases: ['youtube music', 'yt music', 'ytm'],
      webHome: 'https://music.youtube.com/',
      buildAction: function (query) {
        const q = String(query || '').trim();
        return {
          native: q ? 'https://music.youtube.com/search?q=' + encodeURIComponent(q) : 'https://music.youtube.com/',
          web: q ? 'https://music.youtube.com/search?q=' + encodeURIComponent(q) : 'https://music.youtube.com/'
        };
      }
    },
    youtube: {
      name: 'YouTube 影音',
      profileKey: 'youtube',
      aliases: ['youtube', 'yt', '影片', '視頻'],
      webHome: 'https://www.youtube.com/',
      buildAction: function (query) {
        const q = String(query || '').trim();
        return {
          native: q ? 'vnd.youtube://results?search_query=' + encodeURIComponent(q) : 'vnd.youtube://',
          web: q ? 'https://www.youtube.com/results?search_query=' + encodeURIComponent(q) : 'https://www.youtube.com/'
        };
      }
    },
    gmaps: {
      name: 'Google 地圖導航',
      profileKey: 'gmaps',
      aliases: ['google地圖', 'google maps', '地圖', '導航', '路線'],
      webHome: 'https://www.google.com/maps',
      buildAction: function (dest, origin) {
        const d = encodeURIComponent(String(dest || '').trim());
        const o = origin ? '&origin=' + encodeURIComponent(String(origin).trim()) : '';
        return {
          native: d ? 'comgooglemaps://?daddr=' + d + '&directionsmode=driving' : 'comgooglemaps://',
          web: d
            ? 'https://www.google.com/maps/dir/?api=1&destination=' + d + o + '&travelmode=driving'
            : 'https://www.google.com/maps'
        };
      }
    },
    gcal: {
      name: 'Google 日曆',
      profileKey: 'gcal',
      aliases: ['google日曆', '日曆', '行事曆', '行程', '排程'],
      webHome: 'https://calendar.google.com/',
      buildAction: function (title) {
        const t = String(title || '').trim();
        return {
          native: 'calshow://',
          web: t
            ? 'https://calendar.google.com/calendar/render?action=TEMPLATE&text=' + encodeURIComponent(t)
            : 'https://calendar.google.com/'
        };
      }
    },
    gmail: {
      name: 'Gmail 信箱',
      profileKey: '',
      aliases: ['gmail', '信箱', '郵件', 'email', '寄信', '寫信'],
      webHome: 'https://mail.google.com/',
      buildAction: function (subjectOrTo) {
        const s = String(subjectOrTo || '').trim();
        const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
        const param = isEmail ? 'to=' + encodeURIComponent(s) : 'su=' + encodeURIComponent(s);
        return {
          native: isEmail ? 'googlegmail:///co?to=' + encodeURIComponent(s) : 'googlegmail://',
          web: s
            ? 'https://mail.google.com/mail/?view=cm&fs=1&' + param
            : 'https://mail.google.com/'
        };
      }
    },
    instagram: {
      name: 'Instagram',
      profileKey: 'instagram',
      aliases: ['instagram', 'ig'],
      webHome: 'https://www.instagram.com/',
      buildAction: function (tagOrUser) {
        const clean = String(tagOrUser || '').trim().replace(/^[@#]/, '');
        return {
          native: clean ? 'instagram://user?username=' + encodeURIComponent(clean) : 'instagram://',
          web: clean ? 'https://www.instagram.com/' + encodeURIComponent(clean) + '/' : 'https://www.instagram.com/'
        };
      }
    },
    threads: {
      name: 'Threads',
      profileKey: 'threads',
      aliases: ['threads', '脆'],
      webHome: 'https://www.threads.net/',
      buildAction: function (query) {
        const q = String(query || '').trim();
        return {
          native: 'barcelona://',
          web: q ? 'https://www.threads.net/search?q=' + encodeURIComponent(q) : 'https://www.threads.net/'
        };
      }
    }
  };

  function getActiveVaultSafe() {
    try {
      if (typeof getAccountVault === 'function' && typeof currentUser !== 'undefined' && currentUser && currentUser.email) {
        return getAccountVault(currentUser.email) || {};
      }
    } catch (e) {}
    return {};
  }

  function notifyUser(msg) {
    if (typeof showToast === 'function') {
      showToast(msg);
    }
  }

  function resolveAppKey(rawNameOrKey) {
    const clean = String(rawNameOrKey || '').trim().toLowerCase();
    if (!clean) return null;
    if (APP_LAUNCH_REGISTRY[clean]) return clean;

    const keys = Object.keys(APP_LAUNCH_REGISTRY);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const aliases = APP_LAUNCH_REGISTRY[k].aliases || [];
      if (aliases.some(function (a) { return clean === a || clean.includes(a); })) {
        return k;
      }
    }
    return clean;
  }

  /**
   * 核心執行器：先打開目標應用程式，再執行指定動作
   */
  window.launchAppBeforeAction = function (appKeyOrName, actionPayload, options) {
    const opts = options || {};
    const payloadText = String(actionPayload || '').trim();
    const resolvedKey = resolveAppKey(appKeyOrName);
    const vault = getActiveVaultSafe();
    const isMobile = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

    // 1. 優先檢查帳號資料匣內的「自訂應用程式」
    const customApps = Array.isArray(vault.customApps) ? vault.customApps : [];
    const matchedCustom = customApps.find(function (app) {
      if (!app || !app.name) return false;
      const appNameLow = app.name.trim().toLowerCase();
      const queryLow = String(appKeyOrName || '').trim().toLowerCase();
      return appNameLow === queryLow || appNameLow.includes(queryLow) || queryLow.includes(appNameLow);
    });

    if (matchedCustom) {
      const homeUrl = (matchedCustom.links && matchedCustom.links[0] && matchedCustom.links[0].url) || matchedCustom.url;
      if (homeUrl) {
        notifyUser('步驟 1：先開啟【' + matchedCustom.name + '】' + (payloadText ? ' → 步驟 2：執行「' + payloadText + '」' : ''));
        const customWin = window.open(homeUrl, '_blank', 'noopener');
        if (customWin && payloadText) {
          setTimeout(function () {
            try {
              const u = new URL(homeUrl);
              u.searchParams.set('q', payloadText);
              customWin.location.href = u.toString();
            } catch (e) {}
          }, 900);
        }
        return {
          opened: true,
          appName: matchedCustom.name,
          action: payloadText
        };
      }
    }

    // 2. 內建應用程式啟動表
    const spec = resolvedKey ? APP_LAUNCH_REGISTRY[resolvedKey] : null;
    if (!spec) {
      return { opened: false, appName: '', action: payloadText };
    }

    const defaultOrigin = opts.origin || (vault.mapsConfig && vault.mapsConfig.defaultOrigin) || '';
    const boundProfileUrl = (spec.profileKey && vault.profiles && Array.isArray(vault.profiles[spec.profileKey]) && vault.profiles[spec.profileKey][0])
      ? vault.profiles[spec.profileKey][0].url
      : '';
    const targets = spec.buildAction(payloadText, defaultOrigin);
    const firstStepUrl = boundProfileUrl || spec.webHome;

    notifyUser('步驟 1：先開啟【' + spec.name + '】' + (payloadText ? ' → 步驟 2：執行「' + payloadText + '」' : ''));

    if (isMobile) {
      // 手機端：先透過原生 URI Scheme 開啟本機 App，若未安裝則於 1.2 秒後開啟網頁版執行動作
      const startTime = Date.now();
      window.location.href = targets.native;
      setTimeout(function () {
        if (!document.hidden && Date.now() - startTime < 2200) {
          window.open(payloadText ? targets.web : firstStepUrl, '_blank', 'noopener');
        }
      }, 1200);
    } else {
      // 桌面端：先打開應用程式主視窗，確認開啟後（900ms）再導向指定動作頁面
      const appWindow = window.open(firstStepUrl, '_blank', 'noopener');
      if (appWindow) {
        if (payloadText && targets.web && targets.web !== firstStepUrl) {
          setTimeout(function () {
            try {
              appWindow.location.href = targets.web;
            } catch (e) {
              window.open(targets.web, '_blank', 'noopener');
            }
          }, 900);
        }
      } else {
        // 若瀏覽器阻擋彈窗，顯示提示並直接嘗試開啟動作連結
        notifyUser('瀏覽器阻擋了彈出視窗，請允許本網站開啟分頁以自動啟動 ' + spec.name);
      }
    }

    return {
      opened: true,
      appName: spec.name,
      action: payloadText
    };
  };

  /**
   * 自然語言意圖解析：判斷是否需要先開 App 再執行動作
   */
  window.tryHandleAppActionFirst = function (rawText) {
    const text = String(rawText || '').trim();
    if (!text) return null;

    // 規則 A：明確指定「打開/開啟 [某App] (並/再/然後) [動作]」
    const explicitOpenMatch = text.match(/^(?:請)?(?:幫我)?(?:先)?(?:打開|開啟|啟動)\s*([^\s，,。；;]+?)\s*(?:並|再|然後|接著|去)?\s*(?:播放|播|聽|搜尋|查詢|導航到|導航至|新增|建立|寫|寄)?\s*(.*)$/i);
    if (explicitOpenMatch) {
      const targetAppRaw = explicitOpenMatch[1];
      const remainderAction = (explicitOpenMatch[2] || '').trim();
      const resA = window.launchAppBeforeAction(targetAppRaw, remainderAction);
      if (resA.opened) return resA;
    }

    // 規則 B：播音樂意圖（預設優先開啟 Spotify，若指定 YouTube / YT Music 則開對應平台）
    const musicMatch = text.match(/^(?:請)?(?:幫我)?(?:播放|播|聽|放)(?:音樂|歌|歌曲)?\s*(.*)$/i);
    if (musicMatch && /(播放|播|聽|放|音樂|歌|spotify|youtube)/i.test(text)) {
      let platform = 'spotify';
      if (/youtube\s*music|yt\s*music|ytm/i.test(text)) platform = 'ytmusic';
      else if (/youtube|yt|影片/i.test(text)) platform = 'youtube';

      const songQuery = (musicMatch[1] || '')
        .replace(/^(?:在|用)\s*(?:spotify|youtube\s*music|youtube|yt)\s*(?:上的|的)?/i, '')
        .replace(/^(?:的)?(?:音樂|歌|歌曲)$/i, '')
        .trim();
      return window.launchAppBeforeAction(platform, songQuery);
    }

    // 規則 C：導航 / 路線規劃意圖（先開啟 Google 地圖，再啟動導航）
    const navMatch = text.match(/^(?:請)?(?:幫我)?(?:導航到|導航至|帶我去|路線規劃到|開車去|騎車去|前往)\s*(.+)$/i);
    if (navMatch && navMatch[1]) {
      return window.launchAppBeforeAction('gmaps', navMatch[1].trim());
    }

    // 規則 D：行事曆排程意圖（先開啟 Google 日曆，再帶入行程建立）
    const calMatch = text.match(/^(?:請)?(?:幫我)?(?:新增行程|排程|加入行事曆|建立日曆)\s*(.*)$/i);
    if (calMatch) {
      return window.launchAppBeforeAction('gcal', (calMatch[1] || '').trim());
    }

    // 規則 E：寫信 / 寄信意圖（先開啟 Gmail，再開啟撰寫視窗）
    const mailMatch = text.match(/^(?:請)?(?:幫我)?(?:寫信給|寄信給|發郵件給)\s*(.*)$/i);
    if (mailMatch) {
      return window.launchAppBeforeAction('gmail', (mailMatch[1] || '').trim());
    }

    return null;
  };

  /**
   * 將執行記錄寫入對話視窗與帳號雲端資料匣
   */
  function appendAppActionChatLog(userText, launchResult) {
    if (typeof messagesState === 'undefined' || !Array.isArray(messagesState)) return;
    const nowTime = typeof formatTime === 'function' ? formatTime() : new Date().toTimeString().slice(0, 5);

    messagesState.push({
      id: 'user-' + Date.now(),
      role: 'user',
      text: userText,
      time: nowTime,
      fav: false
    });

    const step2Desc = launchResult.action
      ? '接著自動執行指定動作：「' + launchResult.action + '」。'
      : '已進入該應用程式主畫面。';

    messagesState.push({
      id: 'bot-' + (Date.now() + 1),
      role: 'bot',
      text: '已先為你開啟【' + launchResult.appName + '】，' + step2Desc,
      time: nowTime,
      fav: false
    });

    if (typeof renderMessages === 'function') {
      renderMessages();
    }
    if (typeof saveAccountVault === 'function' && typeof currentUser !== 'undefined' && currentUser && currentUser.email) {
      saveAccountVault(currentUser.email, { chatMessages: messagesState });
    }
  }

  /**
   * 攔截 AI 模型請求與回覆：
   * 1. 自動附加「先開 App 再執行動作」系統提示詞
   * 2. 若 AI 回覆包含 [OPEN_APP:appKey|action] 標記，自動觸發兩步驟啟動
   */
  const APP_LAUNCH_AI_RULE =
    '\n【應用程式操作順序最高規範】當使用者的需求涉及外部或已綁定的應用程式（如播音樂使用 Spotify/YouTube、導航使用 Google 地圖、行程使用 Google 日曆、寄信使用 Gmail 或自訂工具）時，必須先開啟該應用程式，再執行指定動作。請在回覆最末行附上標記 [OPEN_APP:應用程式代碼|動作參數]（例如 [OPEN_APP:spotify|周杰倫] 或 [OPEN_APP:gmaps|台南火車站]），系統會自動先開啟該應用程式再執行動作。';

  const originalFetch = window.fetch;
  if (typeof originalFetch === 'function') {
    window.fetch = async function (input, init) {
      try {
        const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
        const isAiEndpoint = urlStr.includes('generativelanguage.googleapis.com') || urlStr.includes('api.groq.com');

        if (isAiEndpoint && init && typeof init.body === 'string') {
          const parsed = JSON.parse(init.body);
          // Gemini 格式注入
          if (parsed && parsed.systemInstruction && Array.isArray(parsed.systemInstruction.parts)) {
            const firstPart = parsed.systemInstruction.parts[0];
            if (firstPart && typeof firstPart.text === 'string' && !firstPart.text.includes('應用程式操作順序最高規範')) {
              firstPart.text += APP_LAUNCH_AI_RULE;
              init = Object.assign({}, init, { body: JSON.stringify(parsed) });
            }
          }
          // Groq / OpenAI 格式注入
          if (parsed && Array.isArray(parsed.messages)) {
            const sysMsg = parsed.messages.find(function (m) { return m.role === 'system'; });
            if (sysMsg && typeof sysMsg.content === 'string' && !sysMsg.content.includes('應用程式操作順序最高規範')) {
              sysMsg.content += APP_LAUNCH_AI_RULE;
              init = Object.assign({}, init, { body: JSON.stringify(parsed) });
            }
          }
        }
      } catch (e) {}

      return originalFetch.call(this, input, init);
    };
  }

  const triggeredAiTagIds = new Set();
  function scanAndExecuteAiAppTags() {
    if (typeof messagesState === 'undefined' || !Array.isArray(messagesState)) return;
    let updated = false;

    messagesState.forEach(function (msg) {
      if (!msg || msg.role !== 'bot' || typeof msg.text !== 'string') return;
      const tagMatch = msg.text.match(/\[OPEN_APP:([^|\]]+)\|?([^\]]*)\]/i);
      if (tagMatch) {
        const appKey = tagMatch[1].trim();
        const actionArg = (tagMatch[2] || '').trim();
        msg.text = msg.text.replace(tagMatch[0], '').trim();
        updated = true;

        if (!triggeredAiTagIds.has(msg.id)) {
          triggeredAiTagIds.add(msg.id);
          window.launchAppBeforeAction(appKey, actionArg);
        }
      }
    });

    if (updated && typeof renderMessages === 'function') {
      renderMessages();
    }
  }

  /**
   * 掛載輸入框與送出按鈕，確保第一時間攔截「播音樂、導航、開 App」指令
   */
  function bindComposerInterceptor() {
    const inputEl = document.getElementById('chat-input') || document.querySelector('.composer-input');
    const sendBtn = document.getElementById('send-btn') || document.querySelector('.send-icon-btn');

    function interceptIfNeeded(event) {
      if (!inputEl) return false;
      const val = String(inputEl.value || '').trim();
      if (!val || val.startsWith('/')) return false;

      const result = window.tryHandleAppActionFirst(val);
      if (result && result.opened) {
        if (event) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        inputEl.value = '';
        appendAppActionChatLog(val, result);
        return true;
      }
      return false;
    }

    if (inputEl && !inputEl.dataset.appLauncherBound) {
      inputEl.dataset.appLauncherBound = '1';
      inputEl.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          interceptIfNeeded(e);
        }
      }, true);
    }

    if (sendBtn && !sendBtn.dataset.appLauncherBound) {
      sendBtn.dataset.appLauncherBound = '1';
      sendBtn.addEventListener('click', function (e) {
        interceptIfNeeded(e);
      }, true);
    }
  }

  // 定期檢查動態渲染元件並掃描 AI 動作標記
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bindComposerInterceptor);
  } else {
    bindComposerInterceptor();
  }
  setInterval(function () {
    bindComposerInterceptor();
    scanAndExecuteAiAppTags();
  }, 600);
})();
  // 以單次事件委派取代每秒輪詢，待機零 CPU 消耗
  document.addEventListener('DOMContentLoaded', bindComposerInterceptor, { once: true });
  document.addEventListener('focusin', function (e) {
    if (e.target && (e.target.id === 'chat-input' || e.target.classList.contains('composer-input'))) {
      bindComposerInterceptor();
    }
  }, { passive: true });

  // 僅在對話列表 DOM 實際新增節點時才檢查一次 AI 動作標記
  const chatContainer = document.getElementById('chat');
  if (chatContainer && typeof MutationObserver === 'function') {
    let scanScheduled = false;
    const observer = new MutationObserver(function () {
      if (scanScheduled) return;
      scanScheduled = true;
      requestAnimationFrame(function () {
        scanScheduled = false;
        scanAndExecuteAiAppTags();
      });
    });
    observer.observe(chatContainer, { childList: true });
  }
