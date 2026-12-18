/* Kashin Assistant - 多供應商模型探索、輸入即時提示詞、長按選單、對話渲染、附件/語音與免 API 帳號連結分流（v1266） */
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

  var MODEL_CACHE_TTL_MS = 10 * 60 * 1000;
  var MAX_DELETED_MSG_KEYS = 250;
  var modelCacheMeta = {};

  function escapeAttr(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function isSafeHttpUrl(rawUrl) {
    var clean = String(rawUrl || '').trim();
    return /^https?:\/\//i.test(clean);
  }

  function isSafeImageSrc(rawSrc) {
    var clean = String(rawSrc || '').trim();
    if (/^data:image\/(?:jpeg|jpg|png|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i.test(clean)) return true;
    return /^https?:\/\//i.test(clean);
  }

  function makeMsgId() {
    if (typeof app.makeMsgId === 'function') return app.makeMsgId();
    return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function buildMessageKey(m) {
    if (!m || typeof m !== 'object') return '';
    if (m.id) return 'id:' + String(m.id);
    return String(m.role || '') + '|' + String(m.timestamp || '') + '|' + String(m.content || '').slice(0, 80);
  }

  function stripControlTags(rawText) {
    return String(rawText || '')
      .replace(/\[(?:OPEN_APP|TOOL_CALL):[^\]]*\]/gi, '')
      .trim();
  }

  function recordDeletedMessageKey(msgKey) {
    if (!msgKey) return;
    if (!state.extraVaultFields || typeof state.extraVaultFields !== 'object') {
      state.extraVaultFields = {};
    }
    var map = (state.extraVaultFields.deletedMessageKeys && typeof state.extraVaultFields.deletedMessageKeys === 'object')
      ? state.extraVaultFields.deletedMessageKeys
      : {};
    map[msgKey] = Date.now();
    var entries = Object.keys(map)
      .map(function (k) { return [k, Number(map[k] || 0)]; })
      .sort(function (a, b) { return a[1] - b[1]; })
      .slice(-MAX_DELETED_MSG_KEYS);
    var trimmed = {};
    for (var i = 0; i < entries.length; i++) {
      trimmed[entries[i][0]] = entries[i][1];
    }
    state.extraVaultFields.deletedMessageKeys = trimmed;
  }

  function isCurrentAdmin() {
    if (typeof app.isCurrentUserAdmin === 'function') return Boolean(app.isCurrentUserAdmin());
    return Boolean(window.currentUser && window.currentUser.isAdmin === true);
  }

  function mailProviderLabel(provider) {
    var map = { gmail: 'Gmail', outlook: 'Outlook', yahoo: 'Yahoo Mail', icloud: 'iCloud Mail', custom: '自訂網頁信箱' };
    return map[String(provider || '').toLowerCase()] || String(provider || '郵箱');
  }

  function clearComposerInput(inputEl) {
    if (!inputEl) return;
    inputEl.value = '';
    if (typeof window.autoResizeComposerInput === 'function') {
      window.autoResizeComposerInput();
    }
  }

  /* =====================================================================
     動態模型自動探索引擎（附 TTL 快取）與 OpenAI 相容呼叫共用函式
     ===================================================================== */
  function getCachedModels(cacheKey, stateField) {
    var meta = modelCacheMeta[cacheKey];
    var list = state[stateField];
    if (meta && Array.isArray(list) && list.length > 0 && (Date.now() - meta.ts) < MODEL_CACHE_TTL_MS) {
      return list;
    }
    return null;
  }

  function setCachedModels(cacheKey, stateField, models) {
    state[stateField] = models;
    modelCacheMeta[cacheKey] = { ts: Date.now() };
  }

  function invalidateModelCache(cacheKey, stateField) {
    delete modelCacheMeta[cacheKey];
    state[stateField] = null;
  }

  function isGeminiKeyFatalError(code, errJson, errMsg) {
    if (code === 401 || code === 403) return true;
    var msgStr = String(errMsg || '');
    var details = (errJson && errJson.error && Array.isArray(errJson.error.details)) ? errJson.error.details : [];
    for (var i = 0; i < details.length; i++) {
      var reason = String((details[i] && details[i].reason) || '').toUpperCase();
      if (/^(?:API_KEY_INVALID|API_KEY_SERVICE_BLOCKED|API_KEY_IP_ADDRESS_BLOCKED|API_KEY_HTTP_REFERRER_BLOCKED|API_KEY_ANDROID_APP_BLOCKED|SERVICE_DISABLED|CONSUMER_INVALID|BILLING_DISABLED)$/.test(reason)) {
        return true;
      }
    }
    if (/api[_\s]?key not valid|api_key_invalid|invalid api[_\s]?key|expired api[_\s]?key|api key expired|key has been suspended/i.test(msgStr)) {
      return true;
    }
    return false;
  }

  async function getGeminiCandidateModels(apiKey) {
    var priorityDefaults = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview'];
    var cached = getCachedModels('gemini', 'discoveredGeminiModels');
    if (cached) return cached;

    try {
      var resp = await fetchWithTimeout('https://generativelanguage.googleapis.com/v1beta/models', {
        headers: { 'x-goog-api-key': apiKey }
      }, 8000);
      var data = await resp.json();
      if (resp.ok && data && Array.isArray(data.models)) {
        var preferredPool = [];
        var backupPool = [];
        for (var i = 0; i < data.models.length; i++) {
          var m = data.models[i];
          var methods = m.supportedGenerationMethods || [];
          if (methods.indexOf('generateContent') === -1) continue;
          var id = String(m.name || '').replace(/^models\//, '');
          if (!id || /embedding|imagen|veo|tts|robotics|aqa|bison|audio|live|image|computer-use|deep-research|learnlm|banana|lyria|transcribe|whisper/i.test(id)) continue;
          if (/^gemini-(?:1\.|2\.0|2\.5-flash$)/i.test(id)) continue;
          if (/flash|hydrogen|gemini-3|gemini-4/i.test(id)) preferredPool.push(id);
          else backupPool.push(id);
        }
        var validIds = preferredPool.concat(backupPool);
        var merged = [];
        priorityDefaults.forEach(function (p) {
          if (validIds.indexOf(p) !== -1 && merged.indexOf(p) === -1) merged.push(p);
        });
        preferredPool.forEach(function (v) {
          if (merged.indexOf(v) === -1) merged.push(v);
        });
        if (merged.length === 0) {
          backupPool.forEach(function (b) {
            if (merged.indexOf(b) === -1) merged.push(b);
          });
        }
        if (merged.length > 0) {
          var selected = merged.slice(0, 4);
          setCachedModels('gemini', 'discoveredGeminiModels', selected);
          return selected;
        }
      }
    } catch (e) {}
    return priorityDefaults;
  }

  async function getGroqCandidateModels(apiKey) {
    var priorityDefaults = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'];
    var cached = getCachedModels('groq', 'discoveredGroqModels');
    if (cached) return cached;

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
          var selected = merged.slice(0, 4);
          setCachedModels('groq', 'discoveredGroqModels', selected);
          return selected;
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
    var cached = getCachedModels('openrouter', 'discoveredOpenRouterModels');
    if (cached) return cached;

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
          var selected = merged.slice(0, 6);
          setCachedModels('openrouter', 'discoveredOpenRouterModels', selected);
          return selected;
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
    var cached = getCachedModels('hf', 'discoveredHfModels');
    if (cached) return cached;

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
          var selected = merged.slice(0, 4);
          setCachedModels('hf', 'discoveredHfModels', selected);
          return selected;
        }
      }
    } catch (e) {}
    return priorityDefaults;
  }

  async function getMistralCandidateModels(apiKey) {
    var priorityDefaults = [
      'mistral-small-latest',
      'ministral-8b-latest',
      'mistral-large-latest'
    ];
    var cached = getCachedModels('mistral', 'discoveredMistralModels');
    if (cached) return cached;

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
          if (!id || /embed|ocr|moderation|voxtral|audio|transcribe|open-mistral-nemo/i.test(id)) continue;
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
          var selected = merged.slice(0, 4);
          setCachedModels('mistral', 'discoveredMistralModels', selected);
          return selected;
        }
      }
    } catch (e) {}
    return priorityDefaults;
  }

  function getOpenAiProviderConfig(type) {
    if (type === 'Groq') {
      return {
        label: 'Groq',
        cacheKey: 'groq',
        stateField: 'discoveredGroqModels',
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
        cacheKey: 'openrouter',
        stateField: 'discoveredOpenRouterModels',
        endpoint: 'https://openrouter.ai/api/v1/chat/completions',
        getModels: getOpenRouterCandidateModels,
        extraHeaders: orHeaders
      };
    }
    if (type === 'HuggingFace') {
      return {
        label: 'Hugging Face',
        cacheKey: 'hf',
        stateField: 'discoveredHfModels',
        endpoint: 'https://router.huggingface.co/v1/chat/completions',
        getModels: getHuggingFaceCandidateModels,
        extraHeaders: {}
      };
    }
    if (type === 'Mistral') {
      return {
        label: 'Mistral AI',
        cacheKey: 'mistral',
        stateField: 'discoveredMistralModels',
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
          var url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(models[i]) + ':generateContent';
          var resp = await fetchWithTimeout(url, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': keyStr
            },
            body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] })
          }, 12000);
          var json = await resp.json().catch(function () { return {}; });
          if (resp.ok && json && json.candidates && json.candidates.length > 0) {
            return { ok: true, model: models[i], msg: '✅ 有效可用（' + models[i] + '）' };
          }
          var code = (json && json.error && json.error.code) ? json.error.code : resp.status;
          var msg = (json && json.error && json.error.message) ? json.error.message : 'HTTP ' + resp.status;
          lastErr = '[' + code + '] ' + msg;
          if (code === 404) invalidateModelCache('gemini', 'discoveredGeminiModels');
          if (isGeminiKeyFatalError(code, json, msg)) break;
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
        if (res.status === 404) invalidateModelCache(cfg.cacheKey, cfg.stateField);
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
    if (!isCurrentAdmin()) {
      window.showToast('僅管理員可清除失效金鑰');
      return;
    }
    var removedList = [];
    PROVIDERS.forEach(function (p) {
      state[p.stateKey] = (state[p.stateKey] || []).filter(function (k) {
        var st = state.keyStatuses[k];
        if (st && st.ok === false) {
          if (state.removedKeys.indexOf(k) === -1) state.removedKeys.push(k);
          removedList.push(k);
          if (window.KashinAuth && typeof window.KashinAuth.removeKeyFromLocalGlobalStore === 'function') {
            window.KashinAuth.removeKeyFromLocalGlobalStore(k);
          }
          return false;
        }
        return true;
      });
    });

    if (removedList.length === 0) {
      window.showToast('目前沒有標記為失效的金鑰');
      return;
    }
    saveRemovedKeys();
    persistStateToLocalVault();
    renderAllListsAndChat();
    window.pushCloudVault(false, { removeSharedKeys: removedList });
    window.showToast('已永久清除 ' + removedList.length + ' 組失效金鑰（已同步至雲端）');
  };

  /* =====================================================================
     輸入框即時提示詞引擎（點擊即直接送出）與全功能標籤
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
    { text: 'Spotify 按讚的歌曲', category: 'Spotify', keywords: 'spotify 按讚 歌曲 喜歡 收藏 音樂' },
    { text: '查看郵箱通知設定', category: '郵箱', keywords: '查 郵箱 通知 提醒 巡信 gmail outlook yahoo icloud 信箱', quickCmd: 'mail' },
    { text: '開啟郵箱帳號連結', category: '郵箱', keywords: '開 開啟 郵箱 信箱 帳號 連結 管理 新增 gmail outlook yahoo icloud 巡信', quickCmd: 'mail_modal' },
    { text: '寫信給 ', category: '郵箱', keywords: '寫 寫信 寄信 發信 郵件 email mail mailto gmail outlook', insertOnly: true },
    { text: 'Hello KA 喚醒捷徑', category: '喚醒', keywords: 'hello ka 喚醒 語音 捷徑 入口 網址 shortcut', quickCmd: 'wake' },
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

    if (Array.isArray(state.mailAccounts)) {
      for (var m = 0; m < state.mailAccounts.length; m++) {
        var ma = state.mailAccounts[m];
        if (!ma) continue;
        var mailName = String(ma.label || ma.email || mailProviderLabel(ma.provider)).trim();
        pool.push({
          text: '開啟信箱 ' + mailName,
          category: '已連郵箱',
          keywords: '開 開啟 切換 信箱 郵箱 mail ' + mailName + ' ' + (ma.email || '') + ' ' + (ma.provider || ''),
          mailInboxIdx: m
        });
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
    ensureDelegatedListeners();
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
      var hint = s.insertOnly ? '填入續寫' : '點擊執行';
      return '<button type="button" class="suggestion-item-btn" role="option" data-suggest-idx="' + idx + '">'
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
    if (typeof item.mailInboxIdx === 'number' && typeof window.openLinkedMailInbox === 'function') {
      clearComposerInput(inputEl);
      window.openLinkedMailInbox(item.mailInboxIdx);
      return;
    }
    if (item.quickCmd && typeof window.executeQuickCommand === 'function') {
      clearComposerInput(inputEl);
      window.executeQuickCommand(item.quickCmd);
      return;
    }

    if (inputEl) {
      inputEl.value = item.text;
      if (typeof window.autoResizeComposerInput === 'function') window.autoResizeComposerInput();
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
    if (typeof window.autoResizeComposerInput === 'function') window.autoResizeComposerInput();
    window.updateComposerSuggestions();
  };

  window.runFeatureTagAction = function (cmdText, insertOnly) {
    if (typeof window.closeFeaturesModal === 'function') window.closeFeaturesModal();
    window.hideComposerSuggestions();
    var inputEl = document.getElementById('input');
    if (!inputEl) return;
    inputEl.value = String(cmdText || '');
    if (typeof window.autoResizeComposerInput === 'function') window.autoResizeComposerInput();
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
      previewEl.textContent = stripControlTags(msg.content).replace(/\s+/g, ' ').slice(0, 60) || '訊息操作';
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
    var text = stripControlTags(msg.content);
    if (Array.isArray(msg.tracks) && msg.tracks.length > 0) {
      text += '\n' + msg.tracks.map(function (t) {
        var prefix = t.isSearchLink ? '【Spotify 搜尋】' : (t.isPlaylist ? '【帳號連結】' : '');
        return t.code + '. ' + prefix + t.trackName + ' — ' + t.artistName;
      }).join('\n');
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        window.showToast('已複製訊息內容');
      }).catch(function () {
        window.showToast('複製失敗，請手動選取文字');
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
    var speakText = stripControlTags(msg.content);
    if (!speakText) return;
    if ('speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        var utter = new SpeechSynthesisUtterance(speakText);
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
    var delKey = buildMessageKey(state.messages[idx]);
    recordDeletedMessageKey(delKey);
    state.messages.splice(idx, 1);
    window.messagesState = state.messages;
    persistStateToLocalVault();
    window.renderChatMessages();
    window.pushCloudVault(false, delKey ? { deletedMessageKeys: [delKey] } : undefined);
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
    var msg = state.messages[index];
    if (!msg) return;
    msg.starred = !msg.starred;
    var extra = msg.starred ? undefined : { unstarMessageKey: buildMessageKey(msg) };
    persistStateToLocalVault();
    window.renderChatMessages();
    window.pushCloudVault(false, extra);
    window.showToast(msg.starred ? '已加入收藏並同步' : '已取消收藏');
  };

  /* =====================================================================
     安全網址切分與事件委派渲染引擎（防 XSS / HTML 實體截斷）
     ===================================================================== */
  function linkifySafeText(rawText) {
    var text = String(rawText || '');
    var urlRegex = /(https?:\/\/[^\s<>）)」』】]+)/g;
    var out = '';
    var lastIdx = 0;
    var match;

    while ((match = urlRegex.exec(text)) !== null) {
      if (match.index > lastIdx) {
        out += escapeHtml(text.slice(lastIdx, match.index));
      }
      var rawUrl = match[0];
      var trailing = '';
      var trailMatch = rawUrl.match(/[.,;!?]+$/);
      if (trailMatch) {
        trailing = trailMatch[0];
        rawUrl = rawUrl.slice(0, -trailing.length);
      }
      if (isSafeHttpUrl(rawUrl)) {
        var safeAttrUrl = escapeAttr(rawUrl);
        var safeLabel = escapeHtml(rawUrl);
        if (/(?:open\.spotify\.com|spotify\.link)/i.test(rawUrl)) {
          out += '<a href="' + safeAttrUrl + '" class="spotify-inline-link" data-spotify-url="' + safeAttrUrl
            + '" style="color:#4ade80;text-decoration:underline;word-break:break-all;">' + safeLabel + '</a>';
        } else {
          out += '<a href="' + safeAttrUrl + '" target="_blank" rel="noopener noreferrer"'
            + ' style="color:#60a5fa;text-decoration:underline;word-break:break-all;">' + safeLabel + '</a>';
        }
      } else {
        out += escapeHtml(rawUrl);
      }
      if (trailing) out += escapeHtml(trailing);
      lastIdx = urlRegex.lastIndex;
    }

    if (lastIdx < text.length) {
      out += escapeHtml(text.slice(lastIdx));
    }
    return out.replace(/\n/g, '<br>');
  }

  function ensureDelegatedListeners() {
    var chatEl = document.getElementById('chat');
    if (chatEl && !chatEl.__kashinChatBound) {
      chatEl.__kashinChatBound = true;

      chatEl.addEventListener('click', function (ev) {
        var target = ev.target;
        if (!target || !target.closest) return;

        var spLink = target.closest('a.spotify-inline-link[data-spotify-url]');
        if (spLink) {
          ev.preventDefault();
          ev.stopPropagation();
          var spUrl = spLink.getAttribute('data-spotify-url') || '';
          if (isSafeHttpUrl(spUrl) && typeof window.launchSpotifyAppOrPlayStore === 'function') {
            window.launchSpotifyAppOrPlayStore(spUrl, '', '');
          }
          return;
        }

        var routeLink = target.closest('a[data-route-action="1"]');
        if (routeLink) {
          ev.stopPropagation();
          return;
        }

        var trBtn = target.closest('button[data-track-action]');
        if (trBtn) {
          var action = trBtn.getAttribute('data-track-action');
          var msgIdx = parseInt(trBtn.getAttribute('data-msg-idx'), 10);
          var trackIdx = parseInt(trBtn.getAttribute('data-track-idx'), 10);
          if (!isNaN(msgIdx) && !isNaN(trackIdx)) {
            if (action === 'preview' && typeof window.toggleTrackPreview === 'function') {
              window.toggleTrackPreview(msgIdx, trackIdx, ev);
            } else if (action === 'play' && typeof window.playSpotifyTrackDirect === 'function') {
              window.playSpotifyTrackDirect(msgIdx, trackIdx, ev);
            }
          }
        }
      });

      chatEl.addEventListener('dblclick', function (ev) {
        var bubble = ev.target && ev.target.closest ? ev.target.closest('.msg-bubble[data-msg-idx]') : null;
        if (!bubble) return;
        var idx = parseInt(bubble.getAttribute('data-msg-idx'), 10);
        if (!isNaN(idx)) window.toggleMessageStar(idx, ev);
      });

      chatEl.addEventListener('contextmenu', function (ev) {
        var bubble = ev.target && ev.target.closest ? ev.target.closest('.msg-bubble[data-msg-idx]') : null;
        if (!bubble) return;
        var idx = parseInt(bubble.getAttribute('data-msg-idx'), 10);
        if (!isNaN(idx)) window.openMsgContextMenu(ev, idx);
      });

      chatEl.addEventListener('touchstart', function (ev) {
        var bubble = ev.target && ev.target.closest ? ev.target.closest('.msg-bubble[data-msg-idx]') : null;
        if (!bubble) return;
        var idx = parseInt(bubble.getAttribute('data-msg-idx'), 10);
        if (!isNaN(idx)) {
          window.handleMsgTouchStart({
            target: ev.target,
            touches: ev.touches,
            currentTarget: bubble
          }, idx);
        }
      }, { passive: true });

      chatEl.addEventListener('touchmove', function (ev) {
        window.handleMsgTouchMove(ev);
      }, { passive: true });

      chatEl.addEventListener('touchend', function () {
        window.handleMsgTouchEnd();
      }, { passive: true });
    }

    var suggestBox = document.getElementById('composer-suggestions');
    if (suggestBox && !suggestBox.__kashinSuggestBound) {
      suggestBox.__kashinSuggestBound = true;
      suggestBox.addEventListener('mousedown', function (ev) {
        if (ev.target && ev.target.closest && ev.target.closest('[data-suggest-idx]')) {
          ev.preventDefault();
        }
      });
      suggestBox.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-suggest-idx]') : null;
        if (!btn) return;
        var idx = parseInt(btn.getAttribute('data-suggest-idx'), 10);
        if (!isNaN(idx)) window.selectComposerSuggestion(idx);
      });
    }

    var strip = document.getElementById('attachment-preview-strip');
    if (strip && !strip.__kashinAttBound) {
      strip.__kashinAttBound = true;
      strip.addEventListener('click', function (ev) {
        var btn = ev.target && ev.target.closest ? ev.target.closest('[data-att-remove-idx]') : null;
        if (!btn) return;
        var idx = parseInt(btn.getAttribute('data-att-remove-idx'), 10);
        if (!isNaN(idx)) window.removePendingAttachment(idx);
      });
    }
  }

  window.renderChatMessages = function () {
    ensureDelegatedListeners();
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
        : '輸入問題、「設 / 郵 / 歌」檢視提示詞、貼上 Spotify 連結、「查看郵箱通知設定」、「寫信給 name@example.com」、「讀取地圖資料」或「我要回家」';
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
          if (!isSafeImageSrc(item.images[k])) continue;
          imgsHtml += '<img src="' + escapeAttr(item.images[k]) + '" alt="附件圖片" class="msg-attached-img">';
        }
        imgsHtml += '</div>';
      } else if (item.imageCount && item.imageCount > 0) {
        imgsHtml += '<div class="star-tag">[雲端同步紀錄：附帶 ' + escapeHtml(String(item.imageCount)) + ' 張圖片]</div>';
      }

      var cleanedDisplay = stripControlTags(item.content);
      var safeText = linkifySafeText(cleanedDisplay);

      var routeActionsHtml = '';
      if (Array.isArray(item.routeActions) && item.routeActions.length > 0) {
        routeActionsHtml += '<div class="route-action-bar">';
        for (var rIdx = 0; rIdx < item.routeActions.length; rIdx++) {
          var act = item.routeActions[rIdx];
          if (!act || !isSafeHttpUrl(act.url)) continue;
          var btnClass = act.isPrimary ? 'pill-btn compact-pill track-mini-btn maps-open' : 'pill-btn compact-pill track-mini-btn';
          routeActionsHtml += '<a href="' + escapeAttr(act.url) + '" target="_blank" rel="noopener noreferrer" class="' + btnClass + '" data-route-action="1">'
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
          var isSearchLink = Boolean(tr.isSearchLink);
          var isThisPlaying = (currentPreviewKey === (idx + ':' + tIdx));
          var previewBtnHtml = (!isPlaylistItem && !isSearchLink && tr.previewUrl && isSafeHttpUrl(tr.previewUrl))
            ? '<button type="button" class="pill-btn compact-pill track-mini-btn' + (isThisPlaying ? ' previewing' : '') + '"'
              + ' data-track-action="preview" data-msg-idx="' + idx + '" data-track-idx="' + tIdx + '">'
              + (isThisPlaying ? '⏹ 停止' : '▶ 試聽') + '</button>'
            : '';
          var playBtnLabel = isSearchLink ? '開啟搜尋' : (isPlaylistItem ? '▶ 開啟 Spotify' : '播放');
          var playBtnHtml = '<button type="button" class="pill-btn compact-pill track-mini-btn spotify-open"'
            + ' data-track-action="play" data-msg-idx="' + idx + '" data-track-idx="' + tIdx + '">' + playBtnLabel + '</button>';
          var badgeHtml = isSearchLink
            ? '<span class="spotify-ready-badge">App 搜尋</span>'
            : (isPlaylistItem
              ? '<span class="spotify-playlist-badge">帳號連結</span>'
              : (tr.spotifyTrackId ? '<span class="spotify-ready-badge">直撥就緒</span>' : ''));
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
        + '<div class="msg-bubble" data-msg-idx="' + idx + '">'
        + starBadge + imgsHtml + '<div>' + safeText + '</div>' + routeActionsHtml + tracksHtml + '</div>'
        + '</div>';
    }

    chatEl.innerHTML = html;
    chatEl.scrollTop = chatEl.scrollHeight;
  };

  /* =====================================================================
     附件上傳壓縮（含白底與文字白名單）與語音辨識輸入
     ===================================================================== */
  var ALLOWED_TEXT_EXT_RE = /\.(?:txt|md|csv|json|xml|html|htm|css|js|ts|py|java|gs|log|ini|cfg|yaml|yml|sql|tsv|srt|vtt)$/i;
  var ALLOWED_TEXT_MIME_RE = /^(?:text\/|application\/(?:json|xml|javascript|x-javascript))/i;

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
          // 預填白底，避免透明 PNG 轉 JPEG 後背景變黑
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, w, h);
          ctx.drawImage(img, 0, 0, w, h);
          resolve(canvas.toDataURL('image/jpeg', 0.82));
        };
        img.onerror = function () { resolve(null); };
        img.src = ev.target.result;
      };
      reader.onerror = function () { resolve(null); };
      reader.onabort = function () { resolve(null); };
      try {
        reader.readAsDataURL(file);
      } catch (e) {
        resolve(null);
      }
    });
  }

  window.handleFilesSelected = async function (e) {
    var files = e && e.target && e.target.files ? Array.from(e.target.files) : [];
    if (files.length === 0) return;

    var addedCount = 0;
    var skippedNames = [];

    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var fType = String(f.type || '');
      var fName = String(f.name || '');

      if (fType.indexOf('image/') === 0) {
        var dataUrl = await compressImageFileToDataUrl(f);
        if (dataUrl) {
          state.pendingAttachments.push({
            name: fName,
            mimeType: 'image/jpeg',
            dataUrl: dataUrl,
            isImage: true
          });
          addedCount++;
        } else {
          skippedNames.push(fName);
        }
      } else if (ALLOWED_TEXT_MIME_RE.test(fType) || ALLOWED_TEXT_EXT_RE.test(fName)) {
        var textContent = await f.text().catch(function () { return ''; });
        if (textContent) {
          state.pendingAttachments.push({
            name: fName,
            mimeType: fType || 'text/plain',
            textContent: textContent.slice(0, 12000),
            isImage: false
          });
          addedCount++;
        } else {
          skippedNames.push(fName);
        }
      } else {
        skippedNames.push(fName);
      }
    }

    renderAttachmentPreviewStrip();
    if (addedCount > 0 && skippedNames.length === 0) {
      window.showToast('已加入 ' + addedCount + ' 個附件');
    } else if (addedCount > 0 && skippedNames.length > 0) {
      window.showToast('已加入 ' + addedCount + ' 個附件（已略過不支援格式：' + skippedNames.join(', ') + '）');
    } else {
      window.showToast('僅支援圖片或純文字／程式檔案格式（.txt, .md, .csv, .json, .js 等）');
    }
  };

  window.removePendingAttachment = function (idx) {
    state.pendingAttachments.splice(idx, 1);
    renderAttachmentPreviewStrip();
  };

  function renderAttachmentPreviewStrip() {
    ensureDelegatedListeners();
    var strip = document.getElementById('attachment-preview-strip');
    if (!strip) return;
    if (!Array.isArray(state.pendingAttachments) || state.pendingAttachments.length === 0) {
      strip.style.display = 'none';
      strip.innerHTML = '';
      return;
    }
    strip.style.display = 'flex';
    strip.innerHTML = state.pendingAttachments.map(function (att, idx) {
      if (att.isImage && isSafeImageSrc(att.dataUrl)) {
        return '<div class="preview-thumb-card">'
          + '<img src="' + escapeAttr(att.dataUrl) + '" alt="' + escapeAttr(att.name) + '">'
          + '<button type="button" class="preview-remove-btn" data-att-remove-idx="' + idx + '" aria-label="移除">×</button>'
          + '</div>';
      }
      return '<div class="preview-file-chip">'
        + '<span>' + escapeHtml(att.name) + '</span>'
        + '<button type="button" class="preview-remove-btn" data-att-remove-idx="' + idx + '" aria-label="移除">×</button>'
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
      // 從 index 0 全量累加，避免 Android WebView / Chrome 推進 resultIndex 後遺失前段詞句
      var transcript = '';
      for (var i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      if (inputEl) {
        inputEl.value = baseText
          ? (transcript ? (baseText + ' ' + transcript) : baseText)
          : transcript;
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
     多輪對話上下文組裝（確保角色交替）與多供應商 AI 備援呼叫引擎
     ===================================================================== */
  function buildRecentConversationHistory(excludeOpts) {
    var opts = (excludeOpts && typeof excludeOpts === 'object') ? excludeOpts : { excludeLastCount: Number(excludeOpts) || 0 };
    var excludeLastCount = Number(opts.excludeLastCount || 0);
    var excludeSet = [];
    if (Array.isArray(opts.excludeMsgs)) excludeSet = opts.excludeMsgs;

    var limitIdx = Math.max(0, state.messages.length - excludeLastCount);
    var slice = state.messages.slice(Math.max(0, limitIdx - 16), limitIdx);
    var rawTurns = [];

    for (var i = 0; i < slice.length; i++) {
      var m = slice[i];
      if (!m || !m.content) continue;
      if (excludeSet.length > 0 && excludeSet.indexOf(m) !== -1) continue;
      var cleanTxt = stripControlTags(m.content);
      if (!cleanTxt || cleanTxt === '正在處理與分析中...' || cleanTxt === '正在讀取與執行中...') continue;
      var role = m.role === 'assistant' ? 'assistant' : 'user';
      var text = cleanTxt.slice(0, 1200);
      if (rawTurns.length > 0 && rawTurns[rawTurns.length - 1].role === role) {
        rawTurns[rawTurns.length - 1].text += '\n\n' + text;
      } else {
        rawTurns.push({ role: role, text: text });
      }
    }

    // 確保對話開頭為 user，符合 Gemini 與多數嚴格 API 的輪替規範
    while (rawTurns.length > 0 && rawTurns[0].role !== 'user') {
      rawTurns.shift();
    }
    return rawTurns.slice(-12);
  }

  function sanitizeAiTextOutput(rawReply) {
    return stripControlTags(rawReply)
      .replace(/\*\*/g, '')
      .replace(/^\* /gm, '• ')
      .trim();
  }

  async function callAiModel(userText, attachments, onProgress, options) {
    harvestAllAvailableKeys();

    var totalKeys = getTotalKeyCount();
    if (totalKeys === 0) {
      return '目前有效金鑰為 0 組。請點擊上方「使用者管理」新增 Gemini、Groq、OpenRouter、Hugging Face 或 Mistral AI 金鑰。';
    }

    var sysPrompt = '你是 Kashin Assistant，請用繁體中文簡潔精準回答，禁止使用星號標記（**），也禁止輸出任何 [OPEN_APP:...] 或 [TOOL_CALL:...] 原始指令標籤。必須結合先前的多輪對話上下文直接回答，不可忽略使用者上一句提供的地點或條件。目前 Spotify 與多郵箱皆採「免 API 帳號連結模式」，切勿宣稱你可以直接讀取使用者的信件內容、未讀數或背景常駐聽取「Hello KA」。';

    if (Array.isArray(state.boundApps) && state.boundApps.length > 0) {
      var appSummary = state.boundApps.map(function (a) {
        return a.name + (a.label ? '(' + a.label + ')' : '') + ': ' + a.url;
      }).join('；');
      sysPrompt += '\n使用者已綁定的應用程式清單：' + appSummary;
    }

    if (Array.isArray(state.mailAccounts) && state.mailAccounts.length > 0) {
      var mailSummary = state.mailAccounts.map(function (a) {
        return (a.label || a.email || mailProviderLabel(a.provider)) + '(' + mailProviderLabel(a.provider) + ')';
      }).join('；');
      var modeLabel = (state.extraVaultFields && state.extraVaultFields.mailComposeMode === 'mailto')
        ? '裝置郵件 App（mailto:）'
        : 'Gmail／Outlook 網頁寫信';
      sysPrompt += '\n使用者已連結的郵箱帳號：' + mailSummary + '；預設寫信模式：' + modeLabel;
    }

    if (Array.isArray(state.savedPlaces) && state.savedPlaces.length > 0) {
      var placeSummary = state.savedPlaces.map(function (p) {
        return (p.name || '') + '(' + (p.address || '') + ')';
      }).join('；');
      sysPrompt += '\n使用者已收藏的地點清單：' + placeSummary;
    }

    if (state.lastRouteContext && state.lastRouteContext.destText) {
      sysPrompt += '\n目前對話正在討論的導航目的地為：「' + state.lastRouteContext.destText + '」，出發地為：「' + (state.lastRouteContext.originText || '目前位置/住家') + '」。';
    }

    var historyTurns = buildRecentConversationHistory(options || { excludeLastCount: 0 });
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

      // 避免連續兩個 user 訊息觸發 Gemini 400
      if (geminiContents.length > 0 && geminiContents[geminiContents.length - 1].role === 'user') {
        geminiContents[geminiContents.length - 1].parts = geminiContents[geminiContents.length - 1].parts.concat(currentParts);
      } else {
        geminiContents.push({ role: 'user', parts: currentParts });
      }

      for (var k = 0; k < state.geminiKeys.length; k++) {
        var apiKey = state.geminiKeys[k];
        var keyTag = 'Gemini #' + (k +
