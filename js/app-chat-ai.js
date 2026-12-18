/* Kashin Assistant - 多供應商模型探索、輸入即時提示詞、長按選單、對話渲染、附件/語音與 AI 意圖分流（v1262） */
(function () {
  'use strict';

  var app = window.KashinApp;
  var state = app.state;
  var PROVIDERS = app.PROVIDERS;
  var getProviderMeta = app.getProviderMeta;
  var getTotalKeyCount = app.getTotalKeyCount;
  var fetchWithTimeout = app.fetchWithTimeout;
  var harvestAllAvailableKeys = app.harvestAllAvailableKeys;
  var saveRemovedKeys = app.saveRemovedKeys;
  var escapeHtml = app.escapeHtml;
  var persistStateToLocalVault = app.persistStateToLocalVault;
  var renderAllListsAndChat = app.renderAllListsAndChat;
  var OUTLINE_MIC_SVG = app.OUTLINE_MIC_SVG;
  var OUTLINE_STOP_SVG = app.OUTLINE_STOP_SVG;

  /* =====================================================================
     動態模型自動探索引擎與 OpenAI 相容呼叫共用函式
     ===================================================================== */
  async function getGeminiCandidateModels(apiKey) {
    var priorityDefaults = ['gemini-3.8-flash', 'gemini-3.0-flash', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'];
    if (Array.isArray(state.discoveredGeminiModels) && state.discoveredGeminiModels.length > 0) {
      return state.discoveredGeminiModels;
    }
    try {
      var resp = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models?key=' + encodeURIComponent(apiKey), {}, 8000);
      var data = await resp.json();
      if (resp.ok && data && Array.isArray(data.models)) {
        var validFlash = [];
        for (var i = 0; i < data.models.length; i++) {
          var m = data.models[i];
          var methods = m.supportedGenerationMethods || [];
          if (methods.indexOf('generateContent') === -1) continue;
          var id = String(m.name || '').replace(/^models\//, '');
          if (!id || /embedding|imagen|veo|tts|robotics|aqa|bison|audio|live|image|computer-use|deep-research|learnlm/i.test(id)) continue;
          if (/flash/i.test(id)) validFlash.push(id);
        }
        var merged = [];
        priorityDefaults.forEach(function (p) {
          if (validFlash.indexOf(p) !== -1 && merged.indexOf(p) === -1) merged.push(p);
        });
        validFlash.forEach(function (v) {
          if (merged.indexOf(v) === -1) merged.push(v);
        });
        if (merged.length > 0) {
          state.discoveredGeminiModels = merged.slice(0, 4);
          return state.discoveredGeminiModels;
        }
      }
    } catch (e) {}
    return priorityDefaults;
  }

  async function getGroqCandidateModels(apiKey) {
    var priorityDefaults = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
    if (Array.isArray(state.discoveredGroqModels) && state.discoveredGroqModels.length > 0) {
      return state.discoveredGroqModels;
    }
    try {
      var resp = await fetchWithTimeout('https://api.groq.com/openai/v1/models', {
        headers: { 'Authorization': 'Bearer ' + apiKey }
      }, 8000);
      var data = await resp.json();
      if (resp.ok && data && Array.isArray(data.data)) {
        var activeIds = [];
        for (var i = 0; i < data.data.length; i++) {
          var id = String(data.data[i].id || '');
          if (!id || /whisper|orpheus|guard|tts|audio|safeguard/i.test(id)) continue;
          activeIds.push(id);
        }
        var merged = [];
        priorityDefaults.forEach(function (p) {
          if (activeIds.indexOf(p) !== -1 && merged.indexOf(p) === -1) merged.push(p);
        });
        activeIds.forEach(function (a) {
          if (merged.indexOf(a) === -1) merged.push(a);
        });
        if (merged.length > 0) {
          state.discoveredGroqModels = merged.slice(0, 4);
          return state.discoveredGroqModels;
        }
      }
    } catch (e) {}
    return priorityDefaults;
  }

  async function getOpenRouterCandidateModels(apiKey) {
    var priorityDefaults = [
      'openrouter/free',
      'nvidia/nemotron-3.5-lightning:free',
      'nvidia/nemotron-3-ultra-550b-a55b:free',
      'meta/muse-ember-1.1:free',
      'recursive/flint-v1.1:free',
      'liquid/lfm-3-1.7b:free',
      'google/gemma-4-26b-a4b-it:free',
      'google/gemma-4-31b-it:free'
    ];
    if (Array.isArray(state.discoveredOpenRouterModels) && state.discoveredOpenRouterModels.length > 0) {
      return state.discoveredOpenRouterModels;
    }
    try {
      var headers = apiKey ? { 'Authorization': 'Bearer ' + apiKey } : {};
      var resp = await fetchWithTimeout('https://openrouter.ai/api/v1/models', { headers: headers }, 8000);
      var data = await resp.json();
      if (resp.ok && data && Array.isArray(data.data)) {
        var freeIds = [];
        var paidIds = [];
        for (var i = 0; i < data.data.length; i++) {
          var m = data.data[i];
          var id = String(m.id || '');
          if (!id || /embedding|embed|whisper|tts|audio|image|moderation|guard|rerank|diffusion|lyria|content-safety|toolcall|decider|decision|voice|transcribe/i.test(id)) continue;
          var isFree = id === 'openrouter/free'
            || /:free$/i.test(id)
            || (m.pricing && String(m.pricing.prompt) === '0' && String(m.pricing.completion) === '0');
          if (isFree) freeIds.push(id);
          else paidIds.push(id);
        }
        var merged = [];
        priorityDefaults.forEach(function (p) {
          if ((p === 'openrouter/free' || freeIds.indexOf(p) !== -1 || paidIds.indexOf(p) !== -1) && merged.indexOf(p) === -1) {
            merged.push(p);
          }
        });
        freeIds.forEach(function (f) {
          if (!/reasoning|thinking/i.test(f) && merged.indexOf(f) === -1) merged.push(f);
        });
        if (merged.length === 0) {
          freeIds.forEach(function (f) {
            if (merged.indexOf(f) === -1) merged.push(f);
          });
        }
        if (merged.length === 0) {
          paidIds.forEach(function (p) {
            if (merged.indexOf(p) === -1) merged.push(p);
          });
        }
        if (merged.length > 0) {
          state.discoveredOpenRouterModels = merged.slice(0, 6);
          return state.discoveredOpenRouterModels;
        }
      }
    } catch (e) {}
    return priorityDefaults;
  }

  async function getHuggingFaceCandidateModels(apiKey) {
    var priorityDefaults = [
      'meta-llama/Llama-3.3-70B-Instruct',
      'Qwen/Qwen2.5-72B-Instruct',
      'mistralai/Mistral-7B-Instruct-v0.3'
    ];
    if (Array.isArray(state.discoveredHfModels) && state.discoveredHfModels.length > 0) {
      return state.discoveredHfModels;
    }
    try {
      var resp = await fetchWithTimeout('https://router.huggingface.co/v1/models', {
        headers: { 'Authorization': 'Bearer ' + apiKey }
      }, 8000);
      var data = await resp.json();
      if (resp.ok && data && Array.isArray(data.data)) {
        var chatIds = [];
        for (var i = 0; i < data.data.length; i++) {
          var id = String(data.data[i].id || '');
          if (!id || /embed|whisper|tts|audio|flux|sdxl|diffusion|image|vision|guard|rerank|ocr|video/i.test(id)) continue;
          chatIds.push(id);
        }
        var merged = [];
        priorityDefaults.forEach(function (p) {
          if (chatIds.indexOf(p) !== -1 && merged.indexOf(p) === -1) merged.push(p);
        });
        chatIds.filter(function (c) { return /instruct|chat|qwen|llama|mistral|gemma/i.test(c); }).forEach(function (c) {
          if (merged.indexOf(c) === -1) merged.push(c);
        });
        chatIds.forEach(function (c) {
          if (merged.indexOf(c) === -1) merged.push(c);
        });
        if (merged.length > 0) {
          state.discoveredHfModels = merged.slice(0, 4);
          return state.discoveredHfModels;
        }
      }
    } catch (e) {}
    return priorityDefaults;
  }

  async function getMistralCandidateModels(apiKey) {
    var priorityDefaults = [
      'mistral-small-latest',
      'open-mistral-nemo',
      'mistral-medium-latest',
      'mistral-large-latest'
    ];
    if (Array.isArray(state.discoveredMistralModels) && state.discoveredMistralModels.length > 0) {
      return state.discoveredMistralModels;
    }
    try {
      var resp = await fetchWithTimeout('https://api.mistral.ai/v1/models', {
        headers: { 'Authorization': 'Bearer ' + apiKey }
      }, 8000);
      var data = await resp.json();
      if (resp.ok && data && Array.isArray(data.data)) {
        var activeIds = [];
        for (var i = 0; i < data.data.length; i++) {
          var m = data.data[i];
          var id = String(m.id || '');
          if (!id || /embed|ocr|moderation|voxtral|audio|transcribe/i.test(id)) continue;
          if (m.capabilities && m.capabilities.completion_chat === false) continue;
          activeIds.push(id);
        }
        var merged = [];
        priorityDefaults.forEach(function (p) {
          if (activeIds.indexOf(p) !== -1 && merged.indexOf(p) === -1) merged.push(p);
        });
        activeIds.forEach(function (a) {
          if (merged.indexOf(a) === -1) merged.push(a);
        });
        if (merged.length > 0) {
          state.discoveredMistralModels = merged.slice(0, 4);
          return state.discoveredMistralModels;
        }
      }
    } catch (e) {}
    return priorityDefaults;
  }

  function getOpenAiProviderConfig(type) {
    if (type === 'Groq') {
      return {
        label: 'Groq',
        endpoint: 'https://api.groq.com/openai/v1/chat/completions',
        getModels: getGroqCandidateModels,
        extraHeaders: {}
      };
    }
    if (type === 'OpenRouter') {
      var orHeaders = { 'X-Title': 'Kashin Assistant' };
      if (typeof location !== 'undefined' && /^https?:\/\//i.test(location.origin || '')) {
        orHeaders['HTTP-Referer'] = location.origin;
      }
      return {
        label: 'OpenRouter',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        getModels: getOpenRouterCandidateModels,
        extraHeaders: orHeaders
      };
    }
    if (type === 'HuggingFace') {
      return {
        label: 'Hugging Face',
        endpoint: 'https://router.huggingface.co/v1/chat/completions',
        getModels: getHuggingFaceCandidateModels,
        extraHeaders: {}
      };
    }
    if (type === 'Mistral') {
      return {
        label: 'Mistral AI',
        endpoint: 'https://api.mistral.ai/v1/chat/completions',
        getModels: getMistralCandidateModels,
        extraHeaders: {}
      };
    }
    return null;
  }

  function extractOpenAiReplyText(json) {
    var msgContent = json && json.choices && json.choices[0] && json.choices[0].message
      ? json.choices[0].message.content
      : '';
    if (typeof msgContent === 'string') return msgContent;
    if (Array.isArray(msgContent)) {
      return msgContent.map(function (part) {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        return '';
      }).join('');
    }
    return '';
  }

  async function callOpenAiCompatibleChat(opts) {
    var headers = Object.assign({
      'Content-Type': 'application/json',
      'Authorization': 'Bearer ' + opts.apiKey
    }, opts.extraHeaders || {});

    var bodyPayload = {
      model: opts.model,
      messages: opts.messages
    };
    if (opts.maxTokens) bodyPayload.max_tokens = opts.maxTokens;

    var resp = await fetchWithTimeout(opts.endpoint, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(bodyPayload)
    }, opts.timeoutMs || 15000);

    var json = await resp.json().catch(function () { return {}; });
    if (!resp.ok || (json && json.error)) {
      var errObj = (json && json.error) ? json.error : {};
      var errMeta = errObj.metadata || {};
      var errMsg = (errObj.message || errObj.error)
        ? String(errObj.message || errObj.error)
        : (json && json.message ? String(json.message) : ('HTTP ' + resp.status));
      var detailParts = [];
      if (errMeta.raw) detailParts.push(String(errMeta.raw));
      if (errMeta.limit_source) detailParts.push('source:' + String(errMeta.limit_source));
      if (errMeta.provider_name) detailParts.push('provider:' + String(errMeta.provider_name));
      if (detailParts.length > 0 && errMsg.indexOf(detailParts[0]) === -1) {
        errMsg += ' | ' + detailParts.join(' / ');
      }
      return {
        ok: false,
        status: resp.status,
        error: errMsg,
        limitSource: String(errMeta.limit_source || ''),
        rawError: String(errMeta.raw || '')
      };
    }

    var choice = json && json.choices && json.choices[0] ? json.choices[0] : null;
    if (choice && (choice.error || choice.finish_reason === 'error')) {
      var choiceErr = (choice.error && choice.error.message)
        ? String(choice.error.message)
        : '上游供應商失敗（finish_reason: error）';
      return { ok: false, status: resp.status, error: choiceErr };
    }

    var reply = extractOpenAiReplyText(json);
    if (reply && reply.trim()) {
      return {
        ok: true,
        status: resp.status,
        reply: reply,
        actualModel: (json && json.model) ? String(json.model) : opts.model
      };
    }

    var msgObj = choice && choice.message ? choice.message : {};
    var reasoningTokens = (json && json.usage && json.usage.completion_tokens_details)
      ? json.usage.completion_tokens_details.reasoning_tokens
      : 0;
    if (choice && choice.finish_reason === 'length' && (reasoningTokens > 0 || msgObj.reasoning || msgObj.reasoning_content)) {
      return {
        ok: false,
        status: resp.status,
        error: '推理 token 用盡 max_tokens（' + (json.model || opts.model) + '）'
      };
    }
    return {
      ok: false,
      status: resp.status,
      error: '回傳內容為空（finish_reason: ' + ((choice && choice.finish_reason) || 'unknown') + '）'
    };
  }

  async function probeSingleKey(type, keyStr) {
    if (type === 'Gemini') {
      var models = await getGeminiCandidateModels(keyStr);
      var lastErr = '';
      for (var i = 0; i < models.length; i++) {
        try {
          var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + models[i] + ':generateContent?key=' + encodeURIComponent(keyStr);
          var resp = await fetchWithTimeout(url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })
          }, 12000);
          var json = await resp.json().catch(function () { return {}; });
          if (resp.ok && json && json.candidates && json.candidates.length > 0) {
            return { ok: true, model: models[i], msg: '✅ 有效可用（' + models[i] + '）' };
          }
          var code = (json && json.error && json.error.code) ? json.error.code : resp.status;
          var msg = (json && json.error && json.error.message) ? json.error.message : 'HTTP ' + resp.status;
          lastErr = '[' + code + '] ' + msg;
          if (code === 400 || code === 403) break;
        } catch (e) {
          lastErr = String(e && e.message ? e.message : e);
        }
      }
      return { ok: false, msg: '❌ 失效：' + lastErr };
    }

    var cfg = getOpenAiProviderConfig(type);
    if (!cfg) {
      return { ok: false, msg: '❌ 不支援的供應商類型：' + type };
    }

    var openRouterKeyValid = false;
    if (type === 'OpenRouter') {
      try {
        var keyResp = await fetchWithTimeout('https://openrouter.ai/api/v1/key', {
          headers: { 'Authorization': 'Bearer ' + keyStr }
        }, 8000);
        if (keyResp.status === 401 || keyResp.status === 403) {
          var keyErrJson = await keyResp.json().catch(function () { return {}; });
          var keyErrMsg = (keyErrJson && keyErrJson.error && keyErrJson.error.message)
            ? keyErrJson.error.message
            : ('HTTP ' + keyResp.status);
          return { ok: false, msg: '❌ 失效：[' + keyResp.status + '] ' + keyErrMsg };
        }
        if (keyResp.ok) openRouterKeyValid = true;
      } catch (e) {}
    }

    var candidateModels = await cfg.getModels(keyStr);
    var maxAttempts = (type === 'OpenRouter') ? Math.min(candidateModels.length, 4) : candidateModels.length;
    var pLastErr = '';
    var pLastStatus = 0;
    for (var j = 0; j < maxAttempts; j++) {
      try {
        var res = await callOpenAiCompatibleChat({
          endpoint: cfg.endpoint,
          apiKey: keyStr,
          model: candidateModels[j],
          messages: [{ role: 'user', content: '請回覆 ok' }],
          maxTokens: 256,
          extraHeaders: cfg.extraHeaders,
          timeoutMs: 15000
        });
        if (res.ok) {
          var usedModel = res.actualModel || candidateModels[j];
          return { ok: true, model: usedModel, msg: '✅ 有效可用（' + usedModel + '）' };
        }
        pLastStatus = res.status;
        pLastErr = '[' + res.status + '] ' + res.error;
        if (res.status === 401 || res.status === 402 || res.status === 403) break;
        if (type === 'OpenRouter' && (res.limitSource === 'openrouter_free_tier_per_minute' || /free-models-per-day/i.test(res.rawError || res.error))) {
          break;
        }
      } catch (e) {
        pLastErr = String(e && e.message ? e.message : e);
      }
    }
    if (type === 'OpenRouter' && openRouterKeyValid && pLastStatus === 429) {
      return { ok: null, rateLimited: true, msg: '⚠️ 金鑰有效（暫時限流）：' + pLastErr };
    }
    return { ok: false, msg: '❌ 失效：' + pLastErr };
  }

  window.testSingleApiKey = async function (type, idx) {
    var meta = getProviderMeta(type);
    if (!meta) return;
    var keyStr = (state[meta.stateKey] || [])[idx];
    if (!keyStr) return;
    state.keyStatuses[keyStr] = { testing: true, msg: '⏳ 正在自動匹配最新模型並驗證金鑰...' };
    renderAllListsAndChat();
    var result = await probeSingleKey(meta.type, keyStr);
    state.keyStatuses[keyStr] = result;
    renderAllListsAndChat();
    window.showToast(
      result.ok
        ? '該組 ' + meta.label + ' 金鑰驗證通過！'
        : (result.rateLimited ? '該組 ' + meta.label + ' 金鑰有效，但目前暫時限流' : '該組 ' + meta.label + ' 金鑰驗證失敗')
    );
  };

  window.testAllApiKeys = async function () {
    harvestAllAvailableKeys();
    var total = getTotalKeyCount();
    if (total === 0) {
      window.showToast('目前沒有可檢測的金鑰');
      return;
    }
    window.showToast('正在自動匹配可用模型並檢測 ' + total + ' 組金鑰...');
    for (var pIdx = 0; pIdx < PROVIDERS.length; pIdx++) {
      var p = PROVIDERS[pIdx];
      var list = state[p.stateKey] || [];
      for (var i = 0; i < list.length; i++) {
        var k = list[i];
        state.keyStatuses[k] = { testing: true, msg: '⏳ 檢測中...' };
        renderAllListsAndChat();
        state.keyStatuses[k] = await probeSingleKey(p.type, k);
        renderAllListsAndChat();
      }
    }
    window.showToast('全部金鑰檢測完成');
  };

  window.purgeInvalidApiKeys = function () {
    var removedCount = 0;
    PROVIDERS.forEach(function (p) {
      state[p.stateKey] = (state[p.stateKey] || []).filter(function (k) {
        var st = state.keyStatuses[k];
        if (st && st.ok === false) {
          if (state.removedKeys.indexOf(k) === -1) state.removedKeys.push(k);
          removedCount++;
          return false;
        }
        return true;
      });
    });

    if (removedCount === 0) {
      window.showToast('目前沒有標記為失效的金鑰');
      return;
    }
    saveRemovedKeys();
    renderAllListsAndChat();
    window.pushCloudVault(false);
    window.showToast('已永久清除 ' + removedCount + ' 組失效金鑰（已同步至雲端）');
  };

  /* =====================================================================
     第 13 點：輸入框即時提示詞引擎（點擊即直接送出）與全功能標籤
     ===================================================================== */
  var BASE_PROMPT_SUGGESTIONS = [
    { text: '設定鬧鐘 07:00', category: '鬧鐘', keywords: '設 設定 鬧鐘 起床 提醒 時間' },
    { text: '設定天氣通知 08:00', category: '通知', keywords: '設 設定 天氣 通知 播送 定時 提醒' },
    { text: '新增日曆行程', category: '日曆', keywords: '設 設定 新增 日曆 行程 排程 活動 時間' },
    { text: '讀取綁定日曆', category: '日曆', keywords: '讀 讀取 綁定 日曆 行程 今天', quickCmd: 'calendar' },
    { text: '即時天氣查詢', category: '天氣', keywords: '查 查詢 天氣 氣溫 降雨 即時 今天', quickCmd: 'weather' },
    { text: '查詢東京天氣', category: '國際天氣', keywords: '查 查詢 東京 日本 國際 國外 天氣 城市' },
    { text: '查詢台北天氣', category: '天氣', keywords: '查 查詢 台北 臺灣 台灣 天氣' },
    { text: '我要回家', category: '導航', keywords: '我 要 回家 家 住家 導航 路線 開車' },
    { text: '我要去住家', category: '導航', keywords: '我 要去 住家 家 導航 路線' },
    { text: '讀取地圖資料', category: '地圖', keywords: '讀 讀取 地圖 資料 收藏 最愛 地點', quickCmd: 'places' },
    { text: '地圖依洲國家分類', category: '地圖', keywords: '地 地圖 分類 洲 國家 縣市 歐洲 亞洲 美洲' },
    { text: '我的歌單', category: 'Spotify', keywords: '我 我的 歌單 spotify 音樂 播放 清單' },
    { text: '點歌 周杰倫 晴天', category: 'Spotify', keywords: '點 點歌 歌 音樂 播歌 聽歌 spotify' },
    { text: '查看郵箱通知設定', category: '郵箱', keywords: '查 郵箱 通知 gmail outlook 信箱 寄信' },
    { text: '把「住家」設為 ', category: '設定', keywords: '設 設定 把 住家 地址 地點 設為', insertOnly: true }
  ];

  var activeSuggestions = [];
  var hideSuggestTimer = null;

  function buildPromptSuggestionsPool() {
    var pool = BASE_PROMPT_SUGGESTIONS.slice();

    if (Array.isArray(state.savedPlaces)) {
      for (var i = 0; i < state.savedPlaces.length; i++) {
        var p = state.savedPlaces[i];
        var nm = p && p.name ? String(p.name).trim() : '';
        if (!nm) continue;
        pool.push({
          text: '我要去「' + nm + '」',
          category: '已存地點',
          keywords: '我 要去 導航 路線 ' + nm + ' ' + (p.address || '')
        });
        pool.push({
          text: '從「' + nm + '」到 ',
          category: '已存地點',
          keywords: '從 到 規劃 路線 ' + nm,
          insertOnly: true
        });
      }
    }

    if (Array.isArray(state.boundApps)) {
      for (var j = 0; j < state.boundApps.length; j++) {
        var a = state.boundApps[j];
        if (!a) continue;
        var label = String(a.label || a.name || '').trim();
        if (label && /spotify/i.test((a.name || '') + ' ' + (a.url || ''))) {
          pool.push({
            text: '點歌 ' + label,
            category: '已存歌單',
            keywords: '點 點歌 歌單 spotify 播放 ' + label
          });
        }
      }
    }

    return pool;
  }

  window.hideComposerSuggestions = function () {
    clearTimeout(hideSuggestTimer);
    var box = document.getElementById('composer-suggestions');
    if (box) {
      box.style.display = 'none';
      box.innerHTML = '';
    }
    activeSuggestions = [];
  };

  window.hideComposerSuggestionsDelayed = function () {
    clearTimeout(hideSuggestTimer);
    hideSuggestTimer = setTimeout(function () {
      window.hideComposerSuggestions();
    }, 180);
  };

  window.updateComposerSuggestions = function () {
    var inputEl = document.getElementById('input');
    var box = document.getElementById('composer-suggestions');
    if (!inputEl || !box) return;
    if (state.isSending) {
      window.hideComposerSuggestions();
      return;
    }

    var raw = String(inputEl.value || '').trim().toLowerCase();
    if (!raw) {
      window.hideComposerSuggestions();
      return;
    }

    var pool = buildPromptSuggestionsPool();
    var seen = {};
    var prefixHits = [];
    var textHits = [];
    var kwHits = [];

    for (var i = 0; i < pool.length; i++) {
      var item = pool[i];
      if (!item || !item.text) continue;
      if (seen[item.text]) continue;
      var tLower = item.text.toLowerCase();
      var kLower = String(item.keywords || '').toLowerCase();

      if (tLower === raw && !item.insertOnly) continue;

      if (tLower.indexOf(raw) === 0) {
        seen[item.text] = true;
        prefixHits.push(item);
      } else if (tLower.indexOf(raw) !== -1) {
        seen[item.text] = true;
        textHits.push(item);
      } else if (kLower.indexOf(raw) !== -1) {
        seen[item.text] = true;
        kwHits.push(item);
      }
    }

    activeSuggestions = prefixHits.concat(textHits, kwHits).slice(0, 6);
    if (activeSuggestions.length === 0) {
      window.hideComposerSuggestions();
      return;
    }

    box.innerHTML = activeSuggestions.map(function (s, idx) {
      var hint = s.insertOnly ? '填入續寫' : '點擊送出';
      return '<button type="button" class="suggestion-item-btn" role="option"'
        + ' onmousedown="event.preventDefault()"'
        + ' onclick="selectComposerSuggestion(' + idx + ')">'
        + '<span class="suggestion-text">' + escapeHtml(s.text) + '</span>'
        + '<span class="suggestion-meta">'
        + '<span class="suggestion-cat">' + escapeHtml(s.category || '指令') + '</span>'
        + '<span class="suggestion-action-hint">' + hint + '</span>'
        + '</span></button>';
    }).join('');
    box.style.display = 'flex';
  };

  window.selectComposerSuggestion = function (idx) {
    var item = activeSuggestions[idx];
    window.hideComposerSuggestions();
    if (!item) return;

    var inputEl = document.getElementById('input');
    if (item.quickCmd && typeof window.executeQuickCommand === 'function') {
      if (inputEl) {
        inputEl.value = '';
        window.autoResizeComposerInput();
      }
      window.executeQuickCommand(item.quickCmd);
      return;
    }

    if (inputEl) {
      inputEl.value = item.text;
      window.autoResizeComposerInput();
      if (item.insertOnly) {
        inputEl.focus();
        try {
          var len = inputEl.value.length;
          inputEl.setSelectionRange(len, len);
        } catch (e) {}
        return;
      }
    }
    window.handleUnifiedSendMessage();
  };

  window.handleComposerInputChange = function () {
    window.autoResizeComposerInput();
    window.updateComposerSuggestions();
  };

  window.runFeatureTagAction = function (cmdText, insertOnly) {
    if (typeof window.closeFeaturesModal === 'function') window.closeFeaturesModal();
    window.hideComposerSuggestions();
    var inputEl = document.getElementById('input');
    if (!inputEl) return;
    inputEl.value = String(cmdText || '');
    window.autoResizeComposerInput();
    if (insertOnly) {
      inputEl.focus();
      try {
        var len = inputEl.value.length;
        inputEl.setSelectionRange(len, len);
      } catch (e) {}
      return;
    }
    window.handleUnifiedSendMessage();
  };

  /* =====================================================================
     對話氣泡長按（Touch / ContextMenu）、篩選與收藏操作選單
     ===================================================================== */
  var longPressTimer = null;
  var touchStartX = 0;
  var touchStartY = 0;
  var pressingEl = null;

  window.handleMsgTouchStart = function (e, idx) {
    if (e.target && e.target.closest && e.target.closest('button, a')) return;
    if (!e.touches || e.touches.length !== 1) return;
    touchStartX = e.touches[0].clientX;
    touchStartY = e.touches[0].clientY;
    pressingEl = e.currentTarget;
    if (pressingEl) pressingEl.classList.add('pressing');
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(function () {
      if (pressingEl) pressingEl.classList.remove('pressing');
      window.openMsgContextMenu(null, idx);
    }, 420);
  };

  window.handleMsgTouchMove = function (e) {
    if (!longPressTimer || !e.touches || e.touches.length !== 1) return;
    var dx = Math.abs(e.touches[0].clientX - touchStartX);
    var dy = Math.abs(e.touches[0].clientY - touchStartY);
    if (dx > 10 || dy > 10) {
      clearTimeout(longPressTimer);
      longPressTimer = null;
      if (pressingEl) pressingEl.classList.remove('pressing');
    }
  };

  window.handleMsgTouchEnd = function () {
    clearTimeout(longPressTimer);
    longPressTimer = null;
    if (pressingEl) {
      pressingEl.classList.remove('pressing');
      pressingEl = null;
    }
  };

  window.openMsgContextMenu = function (e, idx) {
    if (e && e.target && e.target.closest && e.target.closest('button, a')) return;
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    var msg = state.messages[idx];
    if (!msg) return;
    state.contextMsgIndex = idx;

    var previewEl = document.getElementById('msg-context-preview');
    var starBtn = document.getElementById('msg-ctx-star-btn');
    if (previewEl) {
      previewEl.textContent = String(msg.content || '').replace(/\s+/g, ' ').slice(0, 60) || '訊息操作';
    }
    if (starBtn) {
      starBtn.innerHTML = msg.starred
        ? '<span>☆ 取消收藏此訊息</span><span class="menu-arrow">›</span>'
        : '<span>★ 加入收藏</span><span class="menu-arrow">›</span>';
    }
    var overlay = document.getElementById('msg-context-overlay');
    if (overlay) overlay.classList.add('open');
  };

  window.closeMsgContextMenu = function (e) {
    if (e && e.target && e.target.id !== 'msg-context-overlay') return;
    var overlay = document.getElementById('msg-context-overlay');
    if (overlay) overlay.classList.remove('open');
  };

  window.ctxActionStar = function () {
    var idx = state.contextMsgIndex;
    window.closeMsgContextMenu();
    if (idx >= 0) window.toggleMessageStar(idx);
  };

  window.ctxActionCopy = function () {
    var idx = state.contextMsgIndex;
    window.closeMsgContextMenu();
    var msg = state.messages[idx];
    if (!msg) return;
    var text = String(msg.content || '');
    if (Array.isArray(msg.tracks) && msg.tracks.length > 0) {
      text += '\n' + msg.tracks.map(function (t) {
        return t.code + '. ' + (t.isPlaylist ? '【已儲存歌單】' : '') + t.trackName + ' — ' + t.artistName;
      }).join('\n');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        window.showToast('已複製訊息內容');
      }).catch(function () {
        window.showToast('複製完成');
      });
    } else {
      var ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } catch (e) {}
      document.body.removeChild(ta);
      window.showToast('已複製訊息內容');
    }
  };

  window.ctxActionSpeak = function () {
    var idx = state.contextMsgIndex;
    window.closeMsgContextMenu();
    var msg = state.messages[idx];
    if (!msg || !msg.content) return;
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        var utter = new SpeechSynthesisUtterance(String(msg.content));
        utter.lang = 'zh-TW';
        window.speechSynthesis.speak(utter);
        window.showToast('正在語音朗讀...');
      } catch (e) {
        window.showToast('目前裝置不支援語音朗讀');
      }
    } else {
      window.showToast('目前瀏覽器不支援語音朗讀');
    }
  };

  window.ctxActionDelete = function () {
    var idx = state.contextMsgIndex;
    window.closeMsgContextMenu();
    if (idx < 0 || !state.messages[idx]) return;
    if (app.stopActivePreview) app.stopActivePreview(false);
    state.messages.splice(idx, 1);
    window.messagesState = state.messages;
    persistStateToLocalVault();
    window.renderChatMessages();
    window.pushCloudVault(false);
    window.showToast('已刪除此則訊息');
  };

  window.setChatFilter = function (filterMode, btnEl) {
    state.activeFilter = filterMode || 'all';
    var btns = document.querySelectorAll('.filter-row .pill-btn');
    for (var i = 0; i < btns.length; i++) {
      btns[i].classList.remove('active');
    }
    if (btnEl) btnEl.classList.add('active');
    window.renderChatMessages();
  };

  window.filterChatMessages = function (keyword) {
    state.searchQuery = String(keyword || '').trim().toLowerCase();
    window.renderChatMessages();
  };

  window.toggleMessageStar = function (index, e) {
    if (e && e.target && e.target.closest && e.target.closest('button, a')) return;
    if (!state.messages[index]) return;
    state.messages[index].starred = !state.messages[index].starred;
    persistStateToLocalVault();
    window.renderChatMessages();
    window.pushCloudVault(false);
    window.showToast(state.messages[index].starred ? '已加入收藏並同步' : '已取消收藏');
  };

  /* =====================================================================
     對話訊息渲染引擎
     ===================================================================== */
  window.renderChatMessages = function () {
    var chatEl = document.getElementById('chat');
    if (!chatEl) return;

    var filtered = [];
    for (var i = 0; i < state.messages.length; i++) {
      var m = state.messages[i];
      if (!m) continue;
      if (state.activeFilter === 'assistant' && m.role !== 'assistant') continue;
      if (state.activeFilter === 'starred' && !m.starred) continue;
      if (state.searchQuery) {
        var contentLower = String(m.content || '').toLowerCase();
        var tracksLower = Array.isArray(m.tracks)
          ? m.tracks.map(function (t) { return (t.trackName + ' ' + t.artistName + ' ' + (t.albumName || '')).toLowerCase(); }).join(' ')
          : '';
        if (contentLower.indexOf(state.searchQuery) === -1 && tracksLower.indexOf(state.searchQuery) === -1) continue;
      }
      filtered.push({ msg: m, origIndex: i });
    }

    if (filtered.length === 0) {
      var emptyHint = state.activeFilter === 'starred'
        ? '尚無收藏訊息（長按或雙擊任一對話氣泡即可收藏）'
        : '輸入問題、輸入「設」檢視提示詞、輸入「點歌 + 歌名」、「讀取地圖資料」或「我要回家 / 我要去 + 目的地」';
      chatEl.innerHTML = '<div class="empty-chat-hint">' + emptyHint + '</div>';
      return;
    }

    var currentPreviewKey = app.getActivePreviewKey ? app.getActivePreviewKey() : '';
    var html = '';
    for (var j = 0; j < filtered.length; j++) {
      var item = filtered[j].msg;
      var idx = filtered[j].origIndex;
      var roleClass = item.role === 'user' ? 'user' : 'assistant';
      var starBadge = item.starred ? '<span class="star-tag">★ 已收藏</span>' : '';
      var imgsHtml = '';
      if (Array.isArray(item.images) && item.images.length > 0) {
        imgsHtml += '<div class="msg-images-grid">';
        for (var k = 0; k < item.images.length; k++) {
          imgsHtml += '<img src="' + item.images[k] + '" alt="附件圖片" class="msg-attached-img">';
        }
        imgsHtml += '</div>';
      } else if (item.imageCount && item.imageCount > 0) {
        imgsHtml += '<div class="star-tag">[雲端同步紀錄：附帶 ' + item.imageCount + ' 張圖片]</div>';
      }

      var cleanedDisplay = String(item.content || '')
        .replace(/\[(?:OPEN_APP|TOOL_CALL):[^\]]*\]/gi, '')
        .trim();

      var safeText = escapeHtml(cleanedDisplay)
        .replace(/(https?:\/\/[^\s<）)」』】]+)/g, function (urlMatch) {
          if (/spotify\.com|spotify\.link/i.test(urlMatch)) {
            return '<a href="' + urlMatch + '" onclick="event.preventDefault();event.stopPropagation();launchSpotifyAppOrPlayStore(\'' + urlMatch.replace(/'/g, '') + '\',\'\',\'\')" style="color:#4ade80;text-decoration:underline;word-break:break-all;">' + urlMatch + '</a>';
          }
          return '<a href="' + urlMatch + '" target="_blank" rel="noopener noreferrer" style="color:#60a5fa;text-decoration:underline;word-break:break-all;">' + urlMatch + '</a>';
        })
        .replace(/\n/g, '<br>');

      var routeActionsHtml = '';
      if (Array.isArray(item.routeActions) && item.routeActions.length > 0) {
        routeActionsHtml += '<div class="route-action-bar">';
        for (var rIdx = 0; rIdx < item.routeActions.length; rIdx++) {
          var act = item.routeActions[rIdx];
          var btnClass = act.isPrimary ? 'pill-btn compact-pill track-mini-btn maps-open' : 'pill-btn compact-pill track-mini-btn';
          routeActionsHtml += '<a href="' + escapeHtml(act.url) + '" target="_blank" rel="noopener noreferrer" class="' + btnClass + '" onclick="event.stopPropagation()">'
            + escapeHtml(act.label) + '</a>';
        }
        routeActionsHtml += '</div>';
      }

      var tracksHtml = '';
      if (Array.isArray(item.tracks) && item.tracks.length > 0) {
        tracksHtml += '<div class="spotify-track-list">';
        for (var tIdx = 0; tIdx < item.tracks.length; tIdx++) {
          var tr = item.tracks[tIdx];
          var isPlaylistItem = Boolean(tr.isPlaylist);
          var isThisPlaying = (currentPreviewKey === (idx + ':' + tIdx));
          var previewBtnHtml = (!isPlaylistItem && tr.previewUrl)
            ? '<button type="button" class="pill-btn compact-pill track-mini-btn' + (isThisPlaying ? ' previewing' : '') + '" onclick="toggleTrackPreview(' + idx + ',' + tIdx + ',event)">'
              + (isThisPlaying ? '⏹ 停止' : '▶ 試聽') + '</button>'
            : '';
          var playBtnLabel = isPlaylistItem ? '▶ 播放歌單' : '播放';
          var playBtnHtml = '<button type="button" class="pill-btn compact-pill track-mini-btn spotify-open" onclick="playSpotifyTrackDirect(' + idx + ',' + tIdx + ',event)">' + playBtnLabel + '</button>';
          var badgeHtml = isPlaylistItem
            ? '<span class="spotify-playlist-badge">已儲存歌單</span>'
            : (tr.spotifyTrackId ? '<span class="spotify-ready-badge">直撥就緒</span>' : '');
          var subLabel = escapeHtml(tr.artistName || '') + (tr.albumName ? ' · ' + escapeHtml(tr.albumName) : '');

          tracksHtml += '<div class="spotify-track-item' + (isPlaylistItem ? ' is-playlist' : '') + '">'
            + '<div class="spotify-track-info">'
            + '<div class="spotify-track-title">' + escapeHtml(String(tr.code) + '. ') + escapeHtml(tr.trackName) + badgeHtml + '</div>'
            + '<div class="spotify-track-artist">' + subLabel + '</div>'
            + '</div>'
            + '<div class="spotify-track-actions">' + previewBtnHtml + playBtnHtml + '</div>'
            + '</div>';
        }
        tracksHtml += '</div>';
      }

      html += '<div class="msg-row ' + roleClass + '">'
        + '<div class="msg-bubble"'
        + ' ontouchstart="handleMsgTouchStart(event,' + idx + ')"'
        + ' ontouchmove="handleMsgTouchMove(event)"'
        + ' ontouchend="handleMsgTouchEnd()"'
        + ' oncontextmenu="openMsgContextMenu(event,' + idx + ')"'
        + ' ondblclick="toggleMessageStar(' + idx + ',event)">'
        + starBadge + imgsHtml + '<div>' + safeText + '</div>' + routeActionsHtml + tracksHtml + '</div>'
        + '</div>';
    }

    chatEl.innerHTML = html;
    chatEl.scrollTop = chatEl.scrollHeight;
  };

  /* =====================================================================
     附件上傳壓縮與語音辨識輸入
     ===================================================================== */
  window.triggerAttachmentUpload = function () {
    var fileInput = document.getElementById('file-upload-input');
    if (fileInput) {
      fileInput.value = '';
      fileInput.click();
    }
  };

  function compressImageFileToDataUrl(file) {
    return new Promise(function (resolve) {
      var reader = new FileReader();
      reader.onload = function (ev) {
        var img = new Image();
        img.onload = function () {
          var maxDim = 1280;
          var w = img.width;
          var h = img.height;
          if (w > maxDim || h > maxDim) {
            if (w > h) { h = Math.round(h * maxDim / w); w = maxDim; }
            else { w = Math.round(w * maxDim / h); h = maxDim; }
          }
          var canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        img.onerror = function () { resolve(ev.target.result); };
        img.src = ev.target.result;
      };
      reader.readAsDataURL(file);
    });
  }

  window.handleFilesSelected = async function (e) {
    var files = e && e.target && e.target.files ? Array.from(e.target.files) : [];
    if (files.length === 0) return;

    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (f.type && f.type.indexOf('image/') === 0) {
        var dataUrl = await compressImageFileToDataUrl(f);
        state.pendingAttachments.push({
          name: f.name,
          mimeType: 'image/jpeg',
          dataUrl: dataUrl,
          isImage: true
        });
      } else {
        var textContent = await f.text().catch(function () { return ''; });
        state.pendingAttachments.push({
          name: f.name,
          mimeType: f.type || 'text/plain',
          textContent: textContent.slice(0, 12000),
          isImage: false
        });
      }
    }
    renderAttachmentPreviewStrip();
    window.showToast('已加入 ' + files.length + ' 個附件');
  };

  window.removePendingAttachment = function (idx) {
    state.pendingAttachments.splice(idx, 1);
    renderAttachmentPreviewStrip();
  };

  function renderAttachmentPreviewStrip() {
    var strip = document.getElementById('attachment-preview-strip');
    if (!strip) return;
    if (state.pendingAttachments.length === 0) {
      strip.style.display = 'none';
      strip.innerHTML = '';
      return;
    }
    strip.style.display = 'flex';
    strip.innerHTML = state.pendingAttachments.map(function (att, idx) {
      if (att.isImage) {
        return '<div class="preview-thumb-card">'
          + '<img src="' + att.dataUrl + '" alt="' + escapeHtml(att.name) + '">'
          + '<button type="button" class="preview-remove-btn" onclick="removePendingAttachment(' + idx + ')" aria-label="移除">×</button>'
          + '</div>';
      }
      return '<div class="preview-file-chip">'
        + '<span>' + escapeHtml(att.name) + '</span>'
        + '<button type="button" class="preview-remove-btn" onclick="removePendingAttachment(' + idx + ')" aria-label="移除">×</button>'
        + '</div>';
    }).join('');
  }

  var speechRec = null;
  var isRecordingVoice = false;

  window.toggleVoiceInput = function () {
    var voiceBtn = document.getElementById('voice-btn');
    var inputEl = document.getElementById('input');
    var SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      window.showToast('目前瀏覽器不支援網頁語音辨識，請改用鍵盤語音輸入');
      if (inputEl) inputEl.focus();
      return;
    }

    if (isRecordingVoice && speechRec) {
      try { speechRec.stop(); } catch (e) {}
      return;
    }

    speechRec = new SpeechRecognition();
    speechRec.lang = 'zh-TW';
    speechRec.interimResults = true;
    speechRec.continuous = false;

    var baseText = inputEl ? inputEl.value : '';

    speechRec.onstart = function () {
      isRecordingVoice = true;
      if (voiceBtn) {
        voiceBtn.classList.add('recording');
        voiceBtn.innerHTML = OUTLINE_STOP_SVG;
      }
      window.showToast('正在聆聽語音，請說話...');
    };

    speechRec.onresult = function (event) {
      var transcript = '';
      for (var i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      if (inputEl) {
        inputEl.value = (baseText ? baseText + ' ' : '') + transcript;
        window.handleComposerInputChange();
      }
    };

    speechRec.onerror = function (ev) {
      window.showToast('語音辨識中斷（' + (ev.error || '請確認麥克風權限') + '）');
    };

    speechRec.onend = function () {
      isRecordingVoice = false;
      if (voiceBtn) {
        voiceBtn.classList.remove('recording');
        voiceBtn.innerHTML = OUTLINE_MIC_SVG;
      }
    };

    try {
      speechRec.start();
    } catch (err) {
      window.showToast('無法啟動麥克風，請允許麥克風權限');
    }
  };

  /* =====================================================================
     多輪對話上下文組裝與多供應商 AI 備援呼叫引擎
     ===================================================================== */
  function buildRecentConversationHistory(excludeLastCount) {
    var limitIdx = Math.max(0, state.messages.length - (excludeLastCount || 0));
    var slice = state.messages.slice(Math.max(0, limitIdx - 14), limitIdx);
    var history = [];
    for (var i = 0; i < slice.length; i++) {
      var m = slice[i];
      if (!m || !m.content) continue;
      var cleanTxt = String(m.content).replace(/\[(?:OPEN_APP|TOOL_CALL):[^\]]*\]/gi, '').trim();
      if (!cleanTxt || cleanTxt === '正在處理與分析中...' || cleanTxt === '正在讀取與執行中...') continue;
      history.push({
        role: m.role === 'assistant' ? 'assistant' : 'user',
        text: cleanTxt.slice(0, 1200)
      });
    }
    return history.slice(-12);
  }

  function sanitizeAiTextOutput(rawReply) {
    return String(rawReply || '')
      .replace(/\[(?:OPEN_APP|TOOL_CALL):[^\]]*\]/gi, '')
      .replace(/\*\*/g, '')
      .replace(/^\* /gm, '• ')
      .trim();
  }

  async function callAiModel(userText, attachments, onProgress) {
    harvestAllAvailableKeys();

    var totalKeys = getTotalKeyCount();
    if (totalKeys === 0) {
      return '目前有效金鑰為 0 組。請點擊上方「使用者管理」新增 Gemini、Groq、OpenRouter、Hugging Face 或 Mistral AI 金鑰。';
    }

    var sysPrompt = '你是 Kashin Assistant，請用繁體中文簡潔精準回答，禁止使用星號標記（**），也禁止輸出任何 [OPEN_APP:...] 或 [TOOL_CALL:...] 原始指令標籤。必須結合先前的多輪對話上下文直接回答，不可忽略使用者上一句提供的地點或條件。';

    if (state.boundApps.length > 0) {
      var appSummary = state.boundApps.map(function (a) {
        return a.name + (a.label ? '(' + a.label + ')' : '') + ': ' + a.url;
      }).join('；');
      sysPrompt += '\n使用者已綁定的應用程式清單：' + appSummary;
    }

    if (state.savedPlaces.length > 0) {
      var placeSummary = state.savedPlaces.map(function (p) {
        return (p.name || '') + '(' + (p.address || '') + ')';
      }).join('；');
      sysPrompt += '\n使用者已收藏的地點清單：' + placeSummary;
    }

    if (state.lastRouteContext && state.lastRouteContext.destText) {
      sysPrompt += '\n目前對話正在討論的導航目的地為：「' + state.lastRouteContext.destText + '」，出發地為：「' + (state.lastRouteContext.originText || '目前位置/住家') + '」。';
    }

    var historyTurns = buildRecentConversationHistory(2);
    var safeAtts = Array.isArray(attachments) ? attachments : [];
    var errorLogs = [];

    if (state.geminiKeys.length > 0) {
      var geminiContents = [];
      for (var h = 0; h < historyTurns.length; h++) {
        geminiContents.push({
          role: historyTurns[h].role === 'assistant' ? 'model' : 'user',
          parts: [{ text: historyTurns[h].text }]
        });
      }

      var currentParts = [{ text: userText || '請解析這些圖片內容' }];
      for (var i = 0; i < safeAtts.length; i++) {
        var att = safeAtts[i];
        if (att.isImage && att.dataUrl) {
          var base64Data = att.dataUrl.split(',')[1] || '';
          currentParts.push({
            inline_data: {
              mime_type: att.mimeType || 'image/jpeg',
              data: base64Data
            }
          });
        } else if (att.textContent) {
          currentParts.push({ text: '【附件檔案：' + att.name + '】\n' + att.textContent });
        }
      }
      geminiContents.push({ role: 'user', parts: currentParts });

      for (var k = 0; k < state.geminiKeys.length; k++) {
        var apiKey = state.geminiKeys[k];
        var keyTag = 'Gemini #' + (k + 1) + ' (' + apiKey.slice(0, 6) + '..' + apiKey.slice(-4) + ')';
        var geminiModels = await getGeminiCandidateModels(apiKey);
        for (var m = 0; m < geminiModels.length; m++) {
          var modelName = geminiModels[m];
          if (onProgress) onProgress('正在連線 Gemini（' + modelName + '）...');
          try {
            var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + modelName + ':generateContent?key=' + encodeURIComponent(apiKey);
            var resp = await fetchWithTimeout(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                systemInstruction: { parts: [{ text: sysPrompt }] },
                contents: geminiContents
              })
            }, 12000);
            var json = await resp.json().catch(function () { return {}; });
            if (!resp.ok || (json && json.error)) {
              var errCode = (json && json.error && json.error.code) ? json.error.code : resp.status;
              var errMsg = (json && json.error && json.error.message) ? json.error.message : 'HTTP ' + resp.status;
              errorLogs.push(keyTag + ' [' + modelName + '][' + errCode + ']: ' + errMsg);
              if (errCode === 400 || errCode === 403) {
                state.keyStatuses[apiKey] = { ok: false, msg: '❌ 失效：[' + errCode + '] ' + errMsg };
                break;
              }
              continue;
            }
            var reply = json && json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts
              ? json.candidates[0].content.parts.map(function (p) { return p.text || ''; }).join('')
              : '';
            if (reply) {
              state.keyStatuses[apiKey] = { ok: true, model: modelName, msg: '✅ 有效可用（' + modelName + '）' };
              return sanitizeAiTextOutput(reply);
            }
          } catch (e) {
            errorLogs.push(keyTag + ' [' + modelName + ']: ' + String(e && e.message ? e.message : e));
          }
        }
      }
    }

    var textChunks = [userText || '你好'];
    var imgFallbackCount = 0;
    for (var ta = 0; ta < safeAtts.length; ta++) {
      if (safeAtts[ta].isImage) {
        imgFallbackCount++;
      } else if (safeAtts[ta].textContent) {
        textChunks.push('【附件檔案：' + safeAtts[ta].name + '】\n' + safeAtts[ta].textContent);
      }
    }
    if (imgFallbackCount > 0) {
      textChunks.push('（系統提示：使用者另附 ' + imgFallbackCount + ' 張圖片，目前備援通道僅解析文字內容。）');
    }
    var oaiUserText = textChunks.join('\n\n');

    var oaiMessages = [{ role: 'system', content: sysPrompt }];
    for (var oh = 0; oh < historyTurns.length; oh++) {
      oaiMessages.push({
        role: historyTurns[oh].role === 'assistant' ? 'assistant' : 'user',
        content: historyTurns[oh].text
      });
    }
    oaiMessages.push({ role: 'user', content: oaiUserText });

    for (var pIdx = 0; pIdx < PROVIDERS.length; pIdx++) {
      var prov = PROVIDERS[pIdx];
      if (prov.type === 'Gemini') continue;
      var keysArr = state[prov.stateKey] || [];
      if (keysArr.length === 0) continue;
      var cfg = getOpenAiProviderConfig(prov.type);
      if (!cfg) continue;

      for (var kIdx = 0; kIdx < keysArr.length; kIdx++) {
        var curKey = keysArr[kIdx];
        var tag = cfg.label + ' #' + (kIdx + 1) + ' (' + curKey.slice(0, 6) + '..' + curKey.slice(-4) + ')';
        var modelList = await cfg.getModels(curKey);
        for (var mIdx = 0; mIdx < modelList.length; mIdx++) {
          var curModel = modelList[mIdx];
          if (onProgress) onProgress('正在切換 ' + cfg.label + ' 備援（' + curModel + '）...');
          try {
            var res = await callOpenAiCompatibleChat({
              endpoint: cfg.endpoint,
              apiKey: curKey,
              model: curModel,
              messages: oaiMessages,
              extraHeaders: cfg.extraHeaders,
              timeoutMs: 15000
            });
            if (res.ok) {
              var usedModel = res.actualModel || curModel;
              state.keyStatuses[curKey] = { ok: true, model: usedModel, msg: '✅ 有效可用（' + usedModel + '）' };
              return sanitizeAiTextOutput(res.reply);
            }
            errorLogs.push(tag + ' [' + curModel + '][' + res.status + ']: ' + res.error);
            if (res.status === 401 || res.status === 402 || res.status === 403) {
              state.keyStatuses[curKey] = { ok: false, msg: '❌ 失效：[' + res.status + '] ' + res.error };
              break;
            }
            if (prov.type === 'OpenRouter' && (res.limitSource === 'openrouter_free_tier_per_minute' || /free-models-per-day/i.test(res.rawError || res.error))) {
              state.keyStatuses[curKey] = { ok: null, rateLimited: true, msg: '⚠️ 金鑰有效（暫時限流）：[' + res.status + '] ' + res.error };
              break;
            }
          } catch (e) {
            errorLogs.push(tag + ' [' + curModel + ']: ' + String(e && e.message ? e.message : e));
          }
        }
      }
    }

    return '已嘗試 ' + totalKeys + ' 組 API 金鑰，但未能取得回覆：\n' + errorLogs.join('\n');
  }

  /* =====================================================================
     地點別名正規化、反轉紀錄自動修復與導航入口防呆
     ===================================================================== */
  function looksLikeAddress(str) {
    var s = String(str || '').trim();
    if (!s) return false;
    if (/\d+\s*(?:號|樓|巷|弄|段)/.test(s)) return true;
    if (/(?:路|街|大道).{0,6}\d/.test(s)) return true;
    if (/(?:市|縣).{1,5}(?:區|鄉|鎮)/.test(s)) return true;
    return false;
  }

  function normalizeAliasName(raw) {
    var s = String(raw || '').trim();
    if (/^(?:家|家裡|家裏|我家|住家|我住家)$/.test(s)) return '住家';
    if (/^(?:公司|辦公室|上班地方)$/.test(s)) return '公司';
    return s;
  }

  function isProtectedAlias(name) {
    return /^(?:住家|家|家裡|家裏|我家|公司|辦公室|學校|宿舍|老家)$/.test(String(name || '').trim());
  }

  function repairSwappedSavedPlaces(skipPush) {
    if (!Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0) return false;
    var changed = false;
    var seen = {};
    var fixed = [];
    for (var i = 0; i < state.savedPlaces.length; i++) {
      var p = state.savedPlaces[i];
      if (!p) continue;
      var nm = String(p.name || '').trim();
      var ad = String(p.address || '').trim();
      if (!nm && !ad) {
        changed = true;
        continue;
      }
      if (looksLikeAddress(nm) && !looksLikeAddress(ad) && ad.length <= 16) {
        var tmp = nm;
        nm = normalizeAliasName(ad);
        ad = tmp;
        changed = true;
      }
      if (isProtectedAlias(nm) && (!ad || isProtectedAlias(ad)) && !(p.lat != null && p.lng != null)) {
        changed = true;
        continue;
      }
      var dedupKey = nm + '|' + ad;
      if (seen[dedupKey]) {
        changed = true;
        continue;
      }
      seen[dedupKey] = true;
      fixed.push(Object.assign({}, p, { name: nm, address: ad }));
    }
    if (changed) {
      state.savedPlaces = fixed;
      persistStateToLocalVault();
      if (!skipPush && typeof window.pushCloudVault === 'function') {
        window.pushCloudVault(false);
      }
    }
    return changed;
  }

  var origFindSavedPlaceByName = app.findSavedPlaceByName;
  if (typeof origFindSavedPlaceByName === 'function' && !origFindSavedPlaceByName.__kashinAliasPatched) {
    app.findSavedPlaceByName = function (name) {
      repairSwappedSavedPlaces(false);
      var raw = String(name || '').trim();
      var norm = normalizeAliasName(raw);
      for (var i = state.savedPlaces.length - 1; i >= 0; i--) {
        var p = state.savedPlaces[i];
        if (!p) continue;
        var pn = String(p.name || '').trim();
        var pa = String(p.address || '').trim();
        if (pn === raw || pn === norm || normalizeAliasName(pn) === norm) {
          if ((pa && !isProtectedAlias(pa)) || (p.lat != null && p.lng != null)) {
            return p;
          }
        }
      }
      return origFindSavedPlaceByName(norm) || origFindSavedPlaceByName(raw);
    };
    app.findSavedPlaceByName.__kashinAliasPatched = true;
  }

  function resolveSavedPlaceInput(rawTarget) {
    var raw = String(rawTarget || '').trim();
    if (!raw) return { resolved: '', label: '', missingAlias: '' };
    repairSwappedSavedPlaces(false);

    var norm = normalizeAliasName(raw);
    for (var i = state.savedPlaces.length - 1; i >= 0; i--) {
      var p = state.savedPlaces[i];
      if (!p) continue;
      var pn = String(p.name || '').trim();
      var pa = String(p.address || '').trim();
      if (pn === raw || pn === norm || normalizeAliasName(pn) === norm) {
        if (pa && !isProtectedAlias(pa)) {
          return { resolved: pa, label: pn, missingAlias: '' };
        }
        if (p.lat != null && p.lng != null) {
          return { resolved: String(p.lat) + ',' + String(p.lng), label: pn, missingAlias: '' };
        }
      }
    }
    if (typeof origFindSavedPlaceByName === 'function') {
      var found = origFindSavedPlaceByName(norm) || origFindSavedPlaceByName(raw);
      if (found && found.address && !isProtectedAlias(found.address)) {
        return { resolved: String(found.address).trim(), label: String(found.name || norm).trim(), missingAlias: '' };
      }
    }
    if (isProtectedAlias(norm) && !looksLikeAddress(raw)) {
      return { resolved: '', label: norm, missingAlias: norm };
    }
    return { resolved: raw, label: raw, missingAlias: '' };
  }

  var origExecuteRealRouteFlow = window.executeRealRouteFlow;
  if (typeof origExecuteRealRouteFlow === 'function' && !origExecuteRealRouteFlow.__kashinAliasPatched) {
    window.executeRealRouteFlow = function (origin, dest, mode, rawPrompt) {
      var oRes = resolveSavedPlaceInput(origin);
      var dRes = resolveSavedPlaceInput(dest);
      if (dRes.missingAlias || oRes.missingAlias) {
        var miss = dRes.missingAlias || oRes.missingAlias;
        if (rawPrompt) state.messages.push({ role: 'user', content: rawPrompt, timestamp: Date.now() });
        state.messages.push({
          role: 'assistant',
          content: '尚未設定「' + miss + '」的有效地址，已避免誤導航到其他縣市。\n請先輸入：把「' + miss + '」設為 你的完整縣市區路名門牌',
          timestamp: Date.now()
        });
        window.renderChatMessages();
        window.pushCloudVault(false);
        return;
      }
      state.lastRouteContext = {
        originText: oRes.resolved || origin || '',
        destText: dRes.resolved || dest || '',
        mode: mode || 'driving'
      };
      return origExecuteRealRouteFlow(oRes.resolved, dRes.resolved, mode, rawPrompt);
    };
    window.executeRealRouteFlow.__kashinAliasPatched = true;
  }

  /* =====================================================================
     自然語言意圖分流（待實作項目防幻覺 / 點歌 / 讀取地圖 / 路線導航 / 對話）
     ===================================================================== */
  function matchPendingFeatureNotice(rawText) {
    var clean = String(rawText || '').trim();
    if (/^設定鬧鐘(?:\s|$)/.test(clean)) {
      return '「直接寫入系統鬧鐘 App」排定於第 3 部分實作（目前尚未串接系統鬧鐘介面）。\n提示詞選單與全功能標籤點擊送出功能已可正常運作；後續完成第 3 部分時將接上鬧鐘儲存與 Android 系統鬧鐘喚起。';
    }
    if (/^設定天氣通知(?:\s|$)/.test(clean)) {
      return '「定時天氣系統推播通知」排定於第 3 部分實作（需啟用排程通知機制並確認天氣 API）。';
    }
    if (/^新增日曆行程$/.test(clean)) {
      return '「直接選擇時間並寫入 Google 日曆」排定於第 3 部分實作（目前可先使用「讀取綁定日曆」查看現有連結行程）。';
    }
    if (/^地圖依洲國家分類$/.test(clean)) {
      return '「Google Maps 帳戶收藏讀取與 洲 → 國家 → 縣市 分類」排定於第 3 部分實作（目前可先使用「讀取地圖資料」檢視已儲存地點）。';
    }
    if (/^查看郵箱通知設定$/.test(clean)) {
      return '「多郵箱（Gmail／Outlook）通知整合與跳轉發訊」排定於第 4 部分實作（需搭配帳號 OAuth 授權與原生通知服務）。';
    }
    return '';
  }

  function parseNaturalRouteIntent(rawText) {
    var clean = String(rawText || '').trim();
    var detectMode = function (s) {
      if (/火車|高鐵|捷運|公車|大眾運輸|客運/.test(s)) return 'transit';
      if (/步行|走路/.test(s)) return 'walking';
      return 'driving';
    };

    var fromToMatch = clean.match(/^(?:請規劃|幫我查|查詢)?\s*(?:從|由)\s*[「『]?([^」』，,。？?]+?)[」』]?\s*(?:到|往|去|回)\s*[「『]?([^」』，,。？?]+?)[」』]?(?:的.*)?$/);
    if (fromToMatch && fromToMatch[1] && fromToMatch[2]) {
      return {
        origin: normalizeAliasName(fromToMatch[1].trim()),
        dest: normalizeAliasName(fromToMatch[2].trim()),
        mode: detectMode(clean)
      };
    }

    var goHomeMatch = clean.match(/^(?:搭火車|坐火車|開車|騎車|走路|步行)?\s*(?:我要|我想|幫我|帶我|請帶我)?\s*(?:導航)?\s*(?:回|去)\s*[「『]?((?:住家|家裡|家裏|我家|家|公司|辦公室|學校|宿舍|老家))[」』]?(?:[，,。？?].*)?$/);
    if (goHomeMatch && goHomeMatch[1]) {
      return {
        origin: '',
        dest: normalizeAliasName(goHomeMatch[1]),
        mode: detectMode(clean)
      };
    }

    var goToMatch = clean.match(/^(?:我要去|帶我去|導航到|導航至|前往|往)\s*[「『]?([^」』，,。？?]+?)[」』]?(?:[，,。].*)?$/);
    if (goToMatch && goToMatch[1]) {
      return {
        origin: '',
        dest: normalizeAliasName(goToMatch[1].trim()),
        mode: detectMode(clean)
      };
    }

    if (state.lastRouteContext && state.lastRouteContext.destText) {
      if (/^(?:搭火車|坐火車|火車|高鐵|大眾運輸|公車|捷運)呢?[？?]?$/.test(clean)) {
        return { origin: state.lastRouteContext.originText || '', dest: state.lastRouteContext.destText, mode: 'transit' };
      }
      if (/^(?:步行|走路)呢?[？?]?$/.test(clean)) {
        return { origin: state.lastRouteContext.originText || '', dest: state.lastRouteContext.destText, mode: 'walking' };
      }
      if (/^(?:開車|騎車)呢?[？?]?$/.test(clean)) {
        return { origin: state.lastRouteContext.originText || '', dest: state.lastRouteContext.destText, mode: 'driving' };
      }
      if (/^(?:定位已開|已開定位|定位好了|重新定位)$/.test(clean)) {
        return { origin: '', dest: state.lastRouteContext.destText, mode: state.lastRouteContext.mode || 'driving' };
      }
      var savedDestMatch = app.findSavedPlaceByName(clean);
      if (savedDestMatch || /(?:車站|機場|大學|醫院|百貨|公園|市場|夜市|老街|交流道|路|街|號)$/.test(clean)) {
        return { origin: state.lastRouteContext.originText || '', dest: clean, mode: state.lastRouteContext.mode || 'driving' };
      }
    }

    return null;
  }

  window.handleUnifiedSendMessage = async function () {
    window.hideComposerSuggestions();
    if (state.isSending) return;
    var inputEl = document.getElementById('input');
    var rawText = inputEl ? String(inputEl.value || '').trim() : '';
    var currentAtts = state.pendingAttachments.slice();

    if (!rawText && currentAtts.length === 0) {
      window.showToast('請輸入訊息或選擇圖片');
      return;
    }

    // 0. 尚未實作之第 3 / 4 部分快捷詞，給予明確進度回覆避免 AI 誤答
    if (currentAtts.length === 0) {
      var pendingReply = matchPendingFeatureNotice(rawText);
      if (pendingReply) {
        if (inputEl) {
          inputEl.value = '';
          window.autoResizeComposerInput();
        }
        state.messages.push({ role: 'user', content: rawText, timestamp: Date.now() });
        state.messages.push({ role: 'assistant', content: pendingReply, timestamp: Date.now() });
        window.renderChatMessages();
        window.pushCloudVault(false);
        return;
      }
    }

    // 1. Spotify 項目代號選擇
    if (currentAtts.length === 0 && state.pendingSpotifyResults.length > 0) {
      var codeMatch = rawText.match(/^(?:選|選擇|播放|點播|代號|第)?\s*#?\s*(\d{1,2})\s*(?:號|首|項|組)?$/i);
      if (codeMatch) {
        if (inputEl) {
          inputEl.value = '';
          window.autoResizeComposerInput();
        }
        app.handleSpotifyCodeSelection(parseInt(codeMatch[1], 10), rawText);
        return;
      }
    }

    // 2. 點歌／歌單指令
    if (currentAtts.length === 0) {
      if (/^(?:spotify|點歌|選歌|點播)$/i.test(rawText)) {
        if (inputEl) {
          inputEl.value = '';
          window.autoResizeComposerInput();
        }
        window.openSpotifySearchModal();
        return;
      }
      if (/^(?:spotify\s*)?(?:我的)?(?:全部|所有)?(?:歌單|播放清單)$/i.test(rawText)) {
        if (inputEl) {
          inputEl.value = '';
          window.autoResizeComposerInput();
        }
        window.executeSpotifySongSearch('我的歌單');
        return;
      }
      var songCmdMatch = rawText.match(/^(?:spotify\s*(?:點歌|選歌|搜尋|播放|歌單)?|點歌|點播歌單|播放歌單|選歌單|點播|選歌|播歌|想聽)\s*[:：]?\s*(.+)$/i);
      if (songCmdMatch && songCmdMatch[1] && songCmdMatch[1].trim()) {
        if (inputEl) {
          inputEl.value = '';
          window.autoResizeComposerInput();
        }
        window.executeSpotifySongSearch(songCmdMatch[1].trim());
        return;
      }

      // 3. 讀取地圖資料／儲存地點（支援雙向辨識名稱與地址）
      if (/^(?:讀取地圖資料|地圖資料|讀取地圖|我的地圖|收藏地點|地圖收藏|查看地圖資料)$/.test(rawText)) {
        if (inputEl) {
          inputEl.value = '';
          window.autoResizeComposerInput();
        }
        repairSwappedSavedPlaces(false);
        window.executeQuickCommand('places');
        return;
      }

      var savePlaceMatch = rawText.match(/^(?:幫我)?(?:把|將)\s*[「『"“]?([^」』"”]+?)[」』"”]?\s*(?:設為|設定為|儲存為|存為)\s*[「『"“]?([^」』"”]+?)[」』"”]?[。！!]?$/);
      if (savePlaceMatch && savePlaceMatch[1] && savePlaceMatch[2]) {
        if (inputEl) {
          inputEl.value = '';
          window.autoResizeComposerInput();
        }
        var sideA = savePlaceMatch[1].trim();
        var sideB = savePlaceMatch[2].trim();
        var pName, pAddr;
        if (looksLikeAddress(sideA) && !looksLikeAddress(sideB) && sideB.length <= 16) {
          pName = normalizeAliasName(sideB);
          pAddr = sideA;
        } else {
          pName = normalizeAliasName(sideA);
          pAddr = sideB;
        }
        state.savedPlaces = state.savedPlaces.filter(function (p) {
          var pn = String(p.name || '').trim();
          var pa = String(p.address || '').trim();
          if (pn === pName) return false;
          if (pn === pAddr && pa === pName) return false;
          if ((pName === '住家' || pName === '公司') && normalizeAliasName(pn) === pName) return false;
          return true;
        });
        state.savedPlaces.push({ name: pName, address: pAddr, category: '常用地點' });
        persistStateToLocalVault();
        state.messages.push({ role: 'user', content: rawText, timestamp: Date.now() });
        state.messages.push({
          role: 'assistant',
          content: '已儲存地點「' + pName + '」：' + pAddr + '（已同步至雲端，之後可直接說「我要回家」、「我要去' + pName + '」或「從' + pName + '到...」）。',
          timestamp: Date.now()
        });
        window.renderChatMessages();
        window.pushCloudVault(false);
        return;
      }

      // 4. 真實路線規劃／導航指令
      var routeIntent = parseNaturalRouteIntent(rawText);
      if (routeIntent) {
        if (inputEl) {
          inputEl.value = '';
          window.autoResizeComposerInput();
        }
        window.executeRealRouteFlow(routeIntent.origin, routeIntent.dest, routeIntent.mode, rawText);
        return;
      }
    }

    // 5. 一般多輪對話送出
    if (inputEl && state.pendingSpotifyResults.length > 0) {
      inputEl.placeholder = '輸入指令、歌名或「我的歌單」...';
    }

    state.isSending = true;
    if (inputEl) {
      inputEl.value = '';
      window.autoResizeComposerInput();
    }
    state.pendingAttachments = [];
    renderAttachmentPreviewStrip();

    var imageUrls = currentAtts.filter(function (a) { return a.isImage; }).map(function (a) { return a.dataUrl; });
    state.messages.push({
      role: 'user',
      content: rawText || ('已傳送 ' + imageUrls.length + ' 張圖片'),
      images: imageUrls,
      timestamp: Date.now()
    });

    var thinkingIdx = state.messages.length;
    state.messages.push({
      role: 'assistant',
      content: '正在處理與分析中...',
      timestamp: Date.now()
    });
    window.renderChatMessages();

    try {
      var replyText = await callAiModel(rawText, currentAtts, function (statusLine) {
        if (state.messages[thinkingIdx]) {
          state.messages[thinkingIdx].content = statusLine;
          window.renderChatMessages();
        }
      });
      state.messages[thinkingIdx] = {
        role: 'assistant',
        content: replyText,
        timestamp: Date.now()
      };
    } catch (err) {
      state.messages[thinkingIdx] = {
        role: 'assistant',
        content: '執行發生錯誤：' + String(err && err.message ? err.message : err),
        timestamp: Date.now()
      };
    } finally {
      state.isSending = false;
      window.renderChatMessages();
      window.pushCloudVault(false);
    }
  };
  window.sendMessage = window.handleUnifiedSendMessage;

  /* 掛載給其他模組呼叫的 AI 與地點修復介面 */
  app.probeSingleKey = probeSingleKey;
  app.callAiModel = callAiModel;
  app.repairSwappedSavedPlaces = repairSwappedSavedPlaces;
})();
