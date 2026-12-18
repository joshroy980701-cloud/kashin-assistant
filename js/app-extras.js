/* Kashin Assistant - 免 API 擴充四大功能模組（鬧鐘 / 新增日曆 / 天氣通知 / 地圖依洲國家縣市分類）（v1266・第 2 段） */
(function () {
  'use strict';

  var app = window.KashinApp = window.KashinApp || {};
  var state = app.state || {};

  /* 綁定第 1 段（js/app-services.js）匯出的共用底層 */
  var ensureVaultLoadedOnce = app.ensureVaultLoadedOnce || async function () {};
  var safePersistLocal = app.safePersistLocal || function () {
    if (typeof app.persistStateToLocalVault === 'function') {
      try { app.persistStateToLocalVault(); } catch (e) {}
    }
  };
  var safePushCloudVault = app.safePushCloudVault || function (showFeedback, opts) {
    safePersistLocal();
    if (typeof window.pushCloudVault === 'function') {
      if (opts && typeof opts === 'object') window.pushCloudVault(Boolean(showFeedback), opts);
      else window.pushCloudVault(Boolean(showFeedback));
    }
  };
  var safeCloseOverlays = app.safeCloseOverlays || function () {};
  var toast = app.toast || function (msg) {
    if (typeof window.showToast === 'function') window.showToast(msg);
  };
  var makeMsgId = app.makeMsgId || function () {
    return 'm_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  };
  var escapeHtml = app.escapeHtml || function (str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };
  var escapeAttr = app.escapeAttr || function (str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  };
  var geocodePlaceSmart = app.geocodePlaceSmart || async function () { return null; };
  var reverseGeocodeCoord = app.reverseGeocodeCoord || async function () { return null; };
  var fetchWeatherSummary = app.fetchWeatherSummary || async function () {
    return { ok: false, text: '尚未載入天氣查詢底層（請確認 js/app-services.js 為第 1 段對接版）。' };
  };

  /* 執行期狀態 */
  var weatherCheckedKeys = {};
  var weatherInFlightKeys = {};
  var activeAlarmAudioCtx = null;
  var activeAlarmStopTimer = null;
  var placesClassifyBusy = false;
  var placesTreeCache = [];

  /* =====================================================================
     共用小工具與資料結構遷移（對齊 app-core.js 頂層同步欄位）
     ===================================================================== */
  function pad2(n) {
    var num = parseInt(n, 10) || 0;
    return (num < 10 ? '0' : '') + num;
  }

  function isHttpUrl(rawUrl) {
    return /^https?:\/\//i.test(String(rawUrl || '').trim());
  }

  function getTodayDateStr(nowOpt) {
    var d = nowOpt || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function getNowHHMM(nowOpt) {
    var d = nowOpt || new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function addDaysToDateStr(dateStr, days) {
    var m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return getTodayDateStr();
    var dt = new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10) + (days || 0));
    return getTodayDateStr(dt);
  }

  function sleepMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function normalizeTimeHHMM(raw) {
    var m = String(raw || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return '';
    var hh = parseInt(m[1], 10);
    var mm = parseInt(m[2], 10);
    if (hh < 0 || hh > 23 || mm < 0 || mm > 59) return '';
    return pad2(hh) + ':' + pad2(mm);
  }

  function extractTimeFromNaturalText(rawText) {
    var text = String(rawText || '').trim();
    /* 1. 優先匹配 HH:MM */
    var mColon = text.match(/(上午|早上|凌晨|下午|晚上|晚間|傍晚)?\s*(\d{1,2})[:：](\d{2})/);
    if (mColon) {
      var h1 = parseInt(mColon[2], 10);
      var min1 = parseInt(mColon[3], 10);
      var mer1 = mColon[1] || '';
      if (/下午|晚上|晚間|傍晚/.test(mer1) && h1 >= 1 && h1 <= 11) h1 += 12;
      if (/凌晨|早上|上午/.test(mer1) && h1 === 12) h1 = 0;
      if (h1 >= 0 && h1 <= 23 && min1 >= 0 && min1 <= 59) {
        return { time: pad2(h1) + ':' + pad2(min1), matched: mColon[0] };
      }
    }
    /* 2. 匹配中文「點 / 時 / 半」 */
    var mZh = text.match(/(上午|早上|凌晨|下午|晚上|晚間|傍晚)?\s*(\d{1,2})\s*[點時](?:(半)|(\d{1,2})\s*分?)?/);
    if (mZh) {
      var h2 = parseInt(mZh[2], 10);
      var min2 = mZh[3] ? 30 : (mZh[4] ? parseInt(mZh[4], 10) : 0);
      var mer2 = mZh[1] || '';
      if (/下午|晚上|晚間|傍晚/.test(mer2) && h2 >= 1 && h2 <= 11) h2 += 12;
      if (/凌晨|早上|上午/.test(mer2) && h2 === 12) h2 = 0;
      if (h2 >= 0 && h2 <= 23 && min2 >= 0 && min2 <= 59) {
        return { time: pad2(h2) + ':' + pad2(min2), matched: mZh[0] };
      }
    }
    return null;
  }

  function ensureExtrasState() {
    if (!Array.isArray(state.alarms)) state.alarms = [];
    if (!Array.isArray(state.localCalendarEvents)) state.localCalendarEvents = [];
    if (!Array.isArray(state.savedPlaces)) state.savedPlaces = [];
    if (!Array.isArray(state.boundApps)) state.boundApps = [];
    if (!state.extraVaultFields || typeof state.extraVaultFields !== 'object') {
      state.extraVaultFields = {};
    }
    if (!Array.isArray(state.extraVaultFields.weatherAlerts)) {
      state.extraVaultFields.weatherAlerts = [];
    }

    /* 若先前暫存在 extraVaultFields.alarms 的資料存在，自動遷入頂層 state.alarms（app-core 實際同步欄位） */
    if (Array.isArray(state.extraVaultFields.alarms) && state.extraVaultFields.alarms.length > 0) {
      var existingAlarmKeys = {};
      state.alarms.forEach(function (a) {
        if (a) existingAlarmKeys[String(a.id || (a.time + '|' + (a.label || '')))] = true;
      });
      state.extraVaultFields.alarms.forEach(function (oldA) {
        if (!oldA || !oldA.time) return;
        var k = String(oldA.id || (oldA.time + '|' + (oldA.label || '')));
        if (!existingAlarmKeys[k]) {
          existingAlarmKeys[k] = true;
          state.alarms.push(Object.assign({
            id: 'al_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
            repeat: 'daily',
            days: [],
            enabled: true,
            lastFiredDate: ''
          }, oldA));
        }
      });
      delete state.extraVaultFields.alarms;
    }

    /* 若舊版單筆 state.weatherSchedule 有設定時間，自動遷入 weatherAlerts 一次 */
    if (state.weatherSchedule && typeof state.weatherSchedule === 'object' && state.weatherSchedule.time) {
      var legacyTime = normalizeTimeHHMM(state.weatherSchedule.time);
      var hasLegacy = state.extraVaultFields.weatherAlerts.some(function (w) {
        return w && w.id === 'wa_legacy_ws';
      });
      if (legacyTime && !hasLegacy) {
        state.extraVaultFields.weatherAlerts.push({
          id: 'wa_legacy_ws',
          time: legacyTime,
          location: String(state.weatherSchedule.location || '').trim(),
          rainThreshold: parseInt(state.weatherSchedule.rainThreshold, 10) || 0,
          label: String(state.weatherSchedule.label || '每日天氣預報').trim(),
          enabled: state.weatherSchedule.enabled !== false,
          lastFiredDate: String(state.weatherSchedule.lastFiredDate || '')
        });
      }
    }
  }

  function openModalEl(id) {
    safeCloseOverlays();
    var modal = document.getElementById(id);
    if (!modal) {
      toast('尚未找到彈窗元件 #' + id + '（請確認已套用第 3 段 index.html）');
      return null;
    }
    modal.classList.remove('hidden');
    modal.classList.add('open');
    modal.style.display = 'flex';
    return modal;
  }

  function closeModalEl(id, e) {
    if (e && e.target && e.target.id !== id) return;
    var modal = document.getElementById(id);
    if (modal) {
      modal.classList.remove('open');
      modal.classList.add('hidden');
      modal.style.display = 'none';
    }
  }

  function getNotificationStatusText() {
    var status = ('Notification' in window) ? Notification.permission : 'unsupported';
    if (status === 'granted') return '網頁通知：已允許（僅頁面開啟期間生效；鎖屏響鈴請一併寫入系統鬧鐘 App）';
    if (status === 'denied') return '網頁通知：已封鎖（改用站內氣泡與頁面提示音提醒）';
    if (status === 'unsupported') return '網頁通知：此瀏覽器不支援（仍會使用站內提示音與氣泡提醒）';
    return '網頁通知：尚未授權（點擊「開啟通知權限」即可啟用）';
  }

  /* =====================================================================
     功能一：鬧鐘設定（網頁站內排程 + Web Audio 提示音 + Android 系統鬧鐘喚起）
     ===================================================================== */
  var REPEAT_LABELS = {
    once: '單次（響後停用）',
    daily: '每天',
    weekdays: '平日（週一～週五）',
    weekends: '週末（週六、日）'
  };

  function alarmMatchesDay(alarm, dayOfWeek) {
    var rep = alarm.repeat || 'daily';
    if (rep === 'once') return true;
    if (rep === 'weekdays') return dayOfWeek >= 1 && dayOfWeek <= 5;
    if (rep === 'weekends') return dayOfWeek === 0 || dayOfWeek === 6;
    if (rep === 'custom' && Array.isArray(alarm.days)) return alarm.days.indexOf(dayOfWeek) !== -1;
    return true;
  }

  function stopAlarmChime() {
    if (activeAlarmStopTimer) {
      clearTimeout(activeAlarmStopTimer);
      activeAlarmStopTimer = null;
    }
    if (activeAlarmAudioCtx) {
      try { activeAlarmAudioCtx.close(); } catch (e) {}
      activeAlarmAudioCtx = null;
    }
  }

  function playAlarmChime(durationSec) {
    stopAlarmChime();
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return false;
    try {
      var ctx = new AudioCtx();
      activeAlarmAudioCtx = ctx;
      var totalCycles = Math.max(1, Math.min(8, Math.round((durationSec || 4) / 0.75)));
      var now = ctx.currentTime;
      for (var c = 0; c < totalCycles; c++) {
        var base = now + c * 0.75;
        var freqs = [880, 1174.66];
        for (var f = 0; f < freqs.length; f++) {
          var osc = ctx.createOscillator();
          var gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freqs[f], base + f * 0.2);
          gain.gain.setValueAtTime(0.0001, base + f * 0.2);
          gain.gain.exponentialRampToValueAtTime(0.18, base + f * 0.2 + 0.03);
          gain.gain.exponentialRampToValueAtTime(0.0001, base + f * 0.2 + 0.18);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(base + f * 0.2);
          osc.stop(base + f * 0.2 + 0.2);
        }
      }
      activeAlarmStopTimer = setTimeout(stopAlarmChime, totalCycles * 750 + 400);
      return true;
    } catch (e) {
      return false;
    }
  }

  function buildAndroidAlarmIntentUrl(timeStr, label) {
    var cleanTime = normalizeTimeHHMM(timeStr);
    if (!cleanTime) return '';
    var parts = cleanTime.split(':');
    var hh = parseInt(parts[0], 10);
    var mm = parseInt(parts[1], 10);
    var msg = String(label || 'Kashin 鬧鐘').trim().slice(0, 80);
    return 'intent:#Intent;action=android.intent.action.SET_ALARM;'
      + 'i.android.intent.extra.alarm.HOUR=' + hh + ';'
      + 'i.android.intent.extra.alarm.MINUTES=' + mm + ';'
      + 'S.android.intent.extra.alarm.MESSAGE=' + encodeURIComponent(msg) + ';'
      + 'B.android.intent.extra.alarm.SKIP_UI=false;'
      + 'end';
  }

  window.launchAndroidSystemAlarm = function (timeStr, label) {
    var cleanTime = normalizeTimeHHMM(timeStr);
    if (!cleanTime) {
      toast('請先輸入有效鬧鐘時間（HH:MM）');
      return false;
    }
    var isAndroid = /Android/i.test(navigator.userAgent || '');
    if (!isAndroid) {
      toast('直接喚起系統鬧鐘僅支援 Android 裝置；目前裝置請使用站內提醒或手動加入系統時鐘 App。');
      return false;
    }
    var intentUrl = buildAndroidAlarmIntentUrl(cleanTime, label);
    toast('正在喚起 Android 時鐘 App 設定 ' + cleanTime + ' 鬧鐘...');
    window.location.href = intentUrl;
    return true;
  };

  window.addAlarmItem = function (timeStr, label, repeatMode) {
    ensureExtrasState();
    var cleanTime = normalizeTimeHHMM(timeStr);
    if (!cleanTime) {
      toast('請輸入有效鬧鐘時間（HH:MM，例如 07:00）');
      return null;
    }
    var rep = (repeatMode === 'once' || repeatMode === 'weekdays' || repeatMode === 'weekends' || repeatMode === 'daily')
      ? repeatMode
      : 'daily';
    var cleanLabel = String(label || '鬧鐘提醒').trim().slice(0, 60) || '鬧鐘提醒';

    var existing = state.alarms.find(function (a) {
      return a && a.time === cleanTime && String(a.label || '') === cleanLabel && (a.repeat || 'daily') === rep;
    });
    if (existing) {
      existing.enabled = true;
      existing.lastFiredDate = '';
      safePushCloudVault(false, { replaceCollections: ['alarms'] });
      window.renderAlarmsList();
      toast('此鬧鐘已存在，已重新啟用：' + cleanTime);
      return existing;
    }

    var item = {
      id: 'al_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      time: cleanTime,
      label: cleanLabel,
      repeat: rep,
      days: [],
      enabled: true,
      lastFiredDate: '',
      createdAt: new Date().toISOString()
    };
    state.alarms.push(item);
    state.alarms.sort(function (a, b) {
      return String(a.time || '').localeCompare(String(b.time || ''));
    });
    safePushCloudVault(false, { replaceCollections: ['alarms'] });
    window.renderAlarmsList();
    toast('已設定鬧鐘 ' + cleanTime + '（' + (REPEAT_LABELS[rep] || rep) + '）');
    return item;
  };

  window.addAlarmFromModal = function (alsoLaunchAndroid) {
    var tEl = document.getElementById('alarm-time-input');
    var lEl = document.getElementById('alarm-label-input');
    var rEl = document.getElementById('alarm-repeat-select');
    var timeVal = tEl ? tEl.value : '';
    var labelVal = lEl ? lEl.value : '';
    var repVal = rEl ? rEl.value : 'daily';
    var added = window.addAlarmItem(timeVal, labelVal, repVal);
    if (!added) return;
    if (lEl) lEl.value = '';
    if (alsoLaunchAndroid) {
      window.launchAndroidSystemAlarm(added.time, added.label);
    }
  };

  window.toggleAlarmByIdx = function (idx) {
    ensureExtrasState();
    var item = state.alarms[idx];
    if (!item) return;
    item.enabled = !item.enabled;
    if (item.enabled) item.lastFiredDate = '';
    safePushCloudVault(false, { replaceCollections: ['alarms'] });
    window.renderAlarmsList();
    toast((item.enabled ? '已啟用' : '已停用') + '鬧鐘：' + item.time);
  };

  window.removeAlarmByIdx = function (idx) {
    ensureExtrasState();
    if (idx < 0 || idx >= state.alarms.length) return;
    var removed = state.alarms.splice(idx, 1)[0];
    safePushCloudVault(false, { replaceCollections: ['alarms'] });
    window.renderAlarmsList();
    toast('已刪除鬧鐘：' + (removed ? removed.time : ''));
  };

  window.testAlarmSound = function () {
    var ok = playAlarmChime(2.5);
    toast(ok ? '已播放站內鬧鐘測試提示音' : '此環境無法播放提示音，將以通知與氣泡提醒');
  };

  function ensureAlarmModalDelegation() {
    var modal = document.getElementById('alarm-modal');
    if (!modal || modal.__kashinAlarmBound) return;
    modal.__kashinAlarmBound = true;
    modal.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-alarm-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-alarm-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      if (action === 'toggle' && !isNaN(idx)) window.toggleAlarmByIdx(idx);
      else if (action === 'remove' && !isNaN(idx)) window.removeAlarmByIdx(idx);
      else if (action === 'launch-android' && !isNaN(idx)) {
        var al = state.alarms[idx];
        if (al) window.launchAndroidSystemAlarm(al.time, al.label);
      } else if (action === 'test-sound') {
        window.testAlarmSound();
      }
    });
  }

  window.renderAlarmsList = function () {
    ensureExtrasState();
    ensureAlarmModalDelegation();
    var notifEl = document.getElementById('alarm-notif-status');
    if (notifEl) notifEl.textContent = getNotificationStatusText();

    var listEl = document.getElementById('alarm-list');
    if (!listEl) return;

    if (state.alarms.length === 0) {
      listEl.innerHTML = '<div class="section-desc">尚未設定任何鬧鐘。新增後可在網頁開啟期間自動響鈴提醒，Android 裝置亦可一鍵喚起系統時鐘 App 寫入。</div>';
      return;
    }

    listEl.innerHTML = state.alarms.map(function (a, i) {
      var repText = REPEAT_LABELS[a.repeat || 'daily'] || '每天';
      var statusText = a.enabled ? '啟用中' : '已停用';
      return '<div class="list-item-row">'
        + '<div class="list-item-info">'
        + '<div class="list-item-title">' + escapeHtml(a.time || '--:--') + ' — ' + escapeHtml(a.label || '鬧鐘提醒') + '</div>'
        + '<div class="list-item-sub">' + escapeHtml(repText + '・' + statusText) + '</div>'
        + '</div>'
        + '<div class="inline-btn-group">'
        + '<button type="button" class="pill-btn compact-pill' + (a.enabled ? ' primary-btn' : '') + '" data-alarm-action="toggle" data-idx="' + i + '">' + (a.enabled ? '停用' : '啟用') + '</button>'
        + '<button type="button" class="pill-btn compact-pill" data-alarm-action="launch-android" data-idx="' + i + '">系統鬧鐘</button>'
        + '<button type="button" class="pill-btn compact-pill danger-btn" data-alarm-action="remove" data-idx="' + i + '">刪除</button>'
        + '</div></div>';
    }).join('');
  };

  window.openAlarmModal = function (payload) {
    ensureExtrasState();
    var modal = openModalEl('alarm-modal');
    if (!modal) return;
    var p = (payload && typeof payload === 'object') ? payload : {};
    var tEl = document.getElementById('alarm-time-input');
    var lEl = document.getElementById('alarm-label-input');
    var rEl = document.getElementById('alarm-repeat-select');
    if (tEl && p.time) tEl.value = normalizeTimeHHMM(p.time) || '07:00';
    else if (tEl && !tEl.value) tEl.value = '07:00';
    if (lEl && p.label) lEl.value = String(p.label);
    if (rEl && p.repeat) rEl.value = p.repeat;
    window.renderAlarmsList();
  };

  window.closeAlarmModal = function (e) {
    closeModalEl('alarm-modal', e);
  };

  async function runAlarmQuickCmd(opts) {
    await ensureVaultLoadedOnce(!Array.isArray(state.alarms) || state.alarms.length === 0);
    ensureExtrasState();
    var options = (opts && typeof opts === 'object') ? opts : {};
    var raw = String(options.rawText || options.userLabel || '').trim();

    if (/刪除|移除|清除/.test(raw) && !options.time) {
      var delTime = extractTimeFromNaturalText(raw);
      if (delTime) {
        var idx = state.alarms.findIndex(function (a) { return a && a.time === delTime.time; });
        if (idx !== -1) {
          var rm = state.alarms.splice(idx, 1)[0];
          safePushCloudVault(false, { replaceCollections: ['alarms'] });
          window.renderAlarmsList();
          return { text: '【已刪除鬧鐘】\n• 時間：' + rm.time + '（' + (rm.label || '鬧鐘提醒') + '）', routeActions: [] };
        }
        return { text: '找不到時間為 ' + delTime.time + ' 的鬧鐘，目前共 ' + state.alarms.length + ' 組鬧鐘。', routeActions: [] };
      }
    }

    var parsedTime = options.time ? { time: normalizeTimeHHMM(options.time), matched: '' } : extractTimeFromNaturalText(raw);
    if (parsedTime && parsedTime.time) {
      var repeat = options.repeat || 'daily';
      if (!options.repeat) {
        if (/平日|工作日|週一到週五|周一到周五/.test(raw)) repeat = 'weekdays';
        else if (/週末|周末|假日/.test(raw)) repeat = 'weekends';
        else if (/單次|一次|明天|今天/.test(raw)) repeat = 'once';
      }
      var cleanLabel = options.label
        ? String(options.label).trim()
        : raw
            .replace(/^(?:幫我)?(?:設|設定|新增|建立)?鬧鐘[:：\s]*/i, '')
            .replace(parsedTime.matched || '', '')
            .replace(/每天|每日|平日|工作日|週一到週五|周一到周五|週末|周末|假日|單次|一次|明天|今天/g, '')
            .trim() || '鬧鐘提醒';

      var added = window.addAlarmItem(parsedTime.time, cleanLabel, repeat);
      if (added) {
        return {
          text: '【已儲存站內鬧鐘】\n'
            + '• 時間：' + added.time + '\n'
            + '• 標籤：' + added.label + '\n'
            + '• 週期：' + (REPEAT_LABELS[added.repeat] || added.repeat) + '\n'
            + '• 備註：網頁開啟期間將響鈴提醒；若需鎖屏保證響鈴，請開啟「鬧鐘管理」彈窗並點「系統鬧鐘」喚起 Android 時鐘 App。',
          routeActions: []
        };
      }
    }

    if (state.alarms.length === 0) {
      return {
        text: '【鬧鐘清單（目前 0 組）】\n可輸入「設定鬧鐘 07:00 起床」或打開「鬧鐘管理」視窗新增，Android 裝置並支援一鍵喚起系統時鐘 App。',
        routeActions: []
      };
    }

    var lines = ['【已設定鬧鐘清單（共 ' + state.alarms.length + ' 組）】'];
    state.alarms.forEach(function (a, i) {
      lines.push((i + 1) + '. ' + a.time + '｜' + (a.label || '鬧鐘提醒') + '（' + (REPEAT_LABELS[a.repeat || 'daily'] || '每天') + '・' + (a.enabled ? '啟用中' : '已停用') + '）');
    });
    lines.push('\n提示：網頁關閉或背景休眠時瀏覽器可能無法響鈴，重要鬧鐘建議到「鬧鐘管理」點「系統鬧鐘」同步寫入 Android 時鐘 App。');
    return { text: lines.join('\n'), routeActions: [] };
  }

  /* =====================================================================
     功能二：新增日曆行程（Google 日曆範本連結 + .ics 匯出 + 本機雲端同步清單）
     ===================================================================== */
  function toCompactDate(dateStr) {
    return String(dateStr || '').replace(/-/g, '');
  }

  function toCompactDateTime(dateStr, timeStr) {
    return toCompactDate(dateStr) + 'T' + String(timeStr || '00:00').replace(':', '') + '00';
  }

  function buildGoogleCalendarTemplateUrl(ev) {
    var title = String(ev.title || '新行程').trim();
    var datesParam = '';
    if (ev.allDay) {
      var endAllDay = ev.endDate && ev.endDate >= ev.startDate ? addDaysToDateStr(ev.endDate, 1) : addDaysToDateStr(ev.startDate, 1);
      datesParam = toCompactDate(ev.startDate) + '/' + toCompactDate(endAllDay);
    } else {
      var startDT = toCompactDateTime(ev.startDate, ev.startTime || '09:00');
      var endDT = toCompactDateTime(ev.endDate || ev.startDate, ev.endTime || '10:00');
      if (endDT <= startDT) {
        var sParts = String(ev.startTime || '09:00').split(':');
        var sHour = (parseInt(sParts[0], 10) + 1) % 24;
        var nextDate = (parseInt(sParts[0], 10) + 1 >= 24) ? addDaysToDateStr(ev.startDate, 1) : ev.startDate;
        endDT = toCompactDateTime(nextDate, pad2(sHour) + ':' + (sParts[1] || '00'));
      }
      datesParam = startDT + '/' + endDT;
    }

    var params = [
      'action=TEMPLATE',
      'text=' + encodeURIComponent(title),
      'dates=' + encodeURIComponent(datesParam)
    ];
    if (ev.location) params.push('location=' + encodeURIComponent(String(ev.location).trim()));
    if (ev.description) params.push('details=' + encodeURIComponent(String(ev.description).trim()));
    return 'https://calendar.google.com/calendar/render?' + params.join('&');
  }

  function escapeIcsText(str) {
    return String(str || '')
      .replace(/\\/g, '\\\\')
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r?\n/g, '\\n');
  }

  function formatUtcStamp(dateObj) {
    var d = dateObj || new Date();
    return d.getUTCFullYear()
      + pad2(d.getUTCMonth() + 1)
      + pad2(d.getUTCDate())
      + 'T'
      + pad2(d.getUTCHours())
      + pad2(d.getUTCMinutes())
      + pad2(d.getUTCSeconds())
      + 'Z';
  }

  function buildIcsContent(ev) {
    var lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//Kashin Assistant//Calendar Export//ZH-TW',
      'CALSCALE:GREGORIAN',
      'BEGIN:VEVENT',
      'UID:' + (ev.id || ('ev_' + Date.now())) + '@kashin-assistant',
      'DTSTAMP:' + formatUtcStamp(new Date())
    ];
    if (ev.allDay) {
      var endExclusive = ev.endDate && ev.endDate >= ev.startDate ? addDaysToDateStr(ev.endDate, 1) : addDaysToDateStr(ev.startDate, 1);
      lines.push('DTSTART;VALUE=DATE:' + toCompactDate(ev.startDate));
      lines.push('DTEND;VALUE=DATE:' + toCompactDate(endExclusive));
    } else {
      lines.push('DTSTART:' + toCompactDateTime(ev.startDate, ev.startTime || '09:00'));
      lines.push('DTEND:' + toCompactDateTime(ev.endDate || ev.startDate, ev.endTime || '10:00'));
    }
    lines.push('SUMMARY:' + escapeIcsText(ev.title || '新行程'));
    if (ev.location) lines.push('LOCATION:' + escapeIcsText(ev.location));
    if (ev.description) lines.push('DESCRIPTION:' + escapeIcsText(ev.description));
    lines.push('END:VEVENT');
    lines.push('END:VCALENDAR');
    return lines.join('\r\n') + '\r\n';
  }

  window.downloadCalendarEventIcs = function (ev) {
    if (!ev) return;
    try {
      var content = buildIcsContent(ev);
      var blob = new Blob([content], { type: 'text/calendar;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      var safeName = String(ev.title || 'event').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40) || 'event';
      a.href = url;
      a.download = safeName + '.ics';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      toast('已匯出 ' + safeName + '.ics（可匯入 Apple / Outlook / Google 日曆）');
    } catch (e) {
      toast('匯出 .ics 失敗：' + String(e && e.message ? e.message : e));
    }
  };

  function normalizeCalendarEventInput(raw) {
    var src = raw || {};
    var title = String(src.title || '').trim();
    if (!title) return { error: '請輸入行程標題' };
    var allDay = Boolean(src.allDay);
    var startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(src.startDate || '')) ? src.startDate : getTodayDateStr();
    var endDate = /^\d{4}-\d{2}-\d{2}$/.test(String(src.endDate || '')) ? src.endDate : startDate;
    if (endDate < startDate) endDate = startDate;
    var startTime = normalizeTimeHHMM(src.startTime) || '09:00';
    var endTime = normalizeTimeHHMM(src.endTime);
    if (!endTime) {
      var sp = startTime.split(':');
      var eh = parseInt(sp[0], 10) + 1;
      if (eh >= 24) {
        endDate = addDaysToDateStr(startDate, 1);
        endTime = pad2(eh - 24) + ':' + sp[1];
      } else {
        endTime = pad2(eh) + ':' + sp[1];
      }
    }
    var ev = {
      id: 'ev_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      title: title.slice(0, 100),
      allDay: allDay,
      startDate: startDate,
      startTime: allDay ? '' : startTime,
      endDate: endDate,
      endTime: allDay ? '' : endTime,
      start: allDay ? startDate : (startDate + 'T' + startTime),
      end: allDay ? endDate : (endDate + 'T' + endTime),
      location: String(src.location || '').trim().slice(0, 120),
      description: String(src.description || '').trim().slice(0, 400),
      createdAt: new Date().toISOString()
    };
    ev.gcalUrl = buildGoogleCalendarTemplateUrl(ev);
    return { event: ev };
  }

  window.addLocalCalendarEvent = function (rawInput, openGcalNow) {
    ensureExtrasState();
    var res = normalizeCalendarEventInput(rawInput);
    if (res.error) {
      toast(res.error);
      return null;
    }
    var ev = res.event;
    state.localCalendarEvents.push(ev);
    state.localCalendarEvents.sort(function (a, b) {
      return String(a.start || '').localeCompare(String(b.start || ''));
    });
    safePushCloudVault(false, { replaceCollections: ['localCalendarEvents'] });
    window.renderCalendarEventsList();
    toast('已儲存行程草稿並產生 Google 日曆連結');
    if (openGcalNow && isHttpUrl(ev.gcalUrl)) {
      window.open(ev.gcalUrl, '_blank', 'noopener,noreferrer');
    }
    return ev;
  };

  window.submitCalendarEventFromModal = function (mode) {
    var titleEl = document.getElementById('cal-event-title');
    var allDayEl = document.getElementById('cal-event-allday');
    var sDateEl = document.getElementById('cal-event-date');
    var sTimeEl = document.getElementById('cal-event-start-time');
    var eDateEl = document.getElementById('cal-event-end-date');
    var eTimeEl = document.getElementById('cal-event-end-time');
    var locEl = document.getElementById('cal-event-location');
    var descEl = document.getElementById('cal-event-desc');

    var ev = window.addLocalCalendarEvent({
      title: titleEl ? titleEl.value : '',
      allDay: allDayEl ? allDayEl.checked : false,
      startDate: sDateEl ? sDateEl.value : getTodayDateStr(),
      startTime: sTimeEl ? sTimeEl.value : '09:00',
      endDate: eDateEl ? eDateEl.value : '',
      endTime: eTimeEl ? eTimeEl.value : '',
      location: locEl ? locEl.value : '',
      description: descEl ? descEl.value : ''
    }, mode === 'gcal');

    if (!ev) return;
    if (mode === 'ics') {
      window.downloadCalendarEventIcs(ev);
    }
    if (titleEl) titleEl.value = '';
    if (locEl) locEl.value = '';
    if (descEl) descEl.value = '';
  };

  window.removeLocalCalendarEventByIdx = function (idx) {
    ensureExtrasState();
    if (idx < 0 || idx >= state.localCalendarEvents.length) return;
    state.localCalendarEvents.splice(idx, 1);
    safePushCloudVault(false, { replaceCollections: ['localCalendarEvents'] });
    window.renderCalendarEventsList();
    toast('已移除此本機行程紀錄');
  };

  function ensureCalendarModalDelegation() {
    var modal = document.getElementById('calendar-add-modal');
    if (!modal || modal.__kashinCalBound) return;
    modal.__kashinCalBound = true;
    modal.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-cal-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-cal-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      var item = state.localCalendarEvents[idx];
      if (!item) return;
      if (action === 'open-gcal') {
        var url = item.gcalUrl || buildGoogleCalendarTemplateUrl(item);
        if (isHttpUrl(url)) window.open(url, '_blank', 'noopener,noreferrer');
      } else if (action === 'ics') {
        window.downloadCalendarEventIcs(item);
      } else if (action === 'remove') {
        window.removeLocalCalendarEventByIdx(idx);
      }
    });

    var allDayEl = document.getElementById('cal-event-allday');
    if (allDayEl) {
      allDayEl.addEventListener('change', function () {
        var st = document.getElementById('cal-event-start-time');
        var et = document.getElementById('cal-event-end-time');
        if (st) st.disabled = allDayEl.checked;
        if (et) et.disabled = allDayEl.checked;
      });
    }
  }

  window.renderCalendarEventsList = function () {
    ensureExtrasState();
    ensureCalendarModalDelegation();

    var hintEl = document.getElementById('cal-event-gcal-account-hint');
    if (hintEl) {
      var calCount = state.boundApps.filter(function (a) {
        if (!a || !a.url) return false;
        var s = (String(a.name || '') + ' ' + String(a.label || '') + ' ' + String(a.url || '')).toLowerCase();
        return s.indexOf('calendar') !== -1 || s.indexOf('日曆') !== -1 || s.indexOf('行事曆') !== -1 || s.indexOf('.ics') !== -1;
      }).length;
      hintEl.textContent = calCount > 0
        ? ('目前已綁定 ' + calCount + ' 組日曆連結；免 API 模式將開啟 Google 日曆官方預填新增頁，確認後直接寫入你的帳號。')
        : '免 API 模式無須 OAuth 授權：送出後可一鍵開啟 Google 日曆預填新增頁，或匯出 .ics 檔案。';
    }

    var listEl = document.getElementById('cal-local-events-list');
    if (!listEl) return;
    if (state.localCalendarEvents.length === 0) {
      listEl.innerHTML = '<div class="section-desc">尚未建立任何行程紀錄。</div>';
      return;
    }

    listEl.innerHTML = state.localCalendarEvents.map(function (ev, i) {
      var whenText = ev.allDay
        ? (ev.startDate + (ev.endDate && ev.endDate !== ev.startDate ? ' ～ ' + ev.endDate : '') + '（整天）')
        : (ev.startDate + ' ' + (ev.startTime || '') + ' ～ ' + ((ev.endDate && ev.endDate !== ev.startDate) ? (ev.endDate + ' ') : '') + (ev.endTime || ''));
      return '<div class="list-item-row">'
        + '<div class="list-item-info">'
        + '<div class="list-item-title">' + escapeHtml(ev.title || '未命名行程') + '</div>'
        + '<div class="list-item-sub">' + escapeHtml(whenText + (ev.location ? '・' + ev.location : '')) + '</div>'
        + '</div>'
        + '<div class="inline-btn-group">'
        + '<button type="button" class="pill-btn compact-pill primary-btn" data-cal-action="open-gcal" data-idx="' + i + '">寫入 Google</button>'
        + '<button type="button" class="pill-btn compact-pill" data-cal-action="ics" data-idx="' + i + '">.ics</button>'
        + '<button type="button" class="pill-btn compact-pill danger-btn" data-cal-action="remove" data-idx="' + i + '">刪除</button>'
        + '</div></div>';
    }).join('');
  };

  window.openCalendarAddModal = function (payload) {
    ensureExtrasState();
    var modal = openModalEl('calendar-add-modal');
    if (!modal) return;
    var p = (payload && typeof payload === 'object') ? payload : {};
    var today = getTodayDateStr();
    var now = new Date();
    var nextHour = pad2((now.getHours() + 1) % 24) + ':00';
    var nextHour2 = pad2((now.getHours() + 2) % 24) + ':00';

    var tEl = document.getElementById('cal-event-title');
    var sDateEl = document.getElementById('cal-event-date');
    var eDateEl = document.getElementById('cal-event-end-date');
    var sTimeEl = document.getElementById('cal-event-start-time');
    var eTimeEl = document.getElementById('cal-event-end-time');
    var locEl = document.getElementById('cal-event-location');

    if (tEl && p.title) tEl.value = String(p.title);
    if (sDateEl) sDateEl.value = p.startDate || sDateEl.value || today;
    if (eDateEl) eDateEl.value = p.endDate || eDateEl.value || (sDateEl ? sDateEl.value : today);
    if (sTimeEl && !sTimeEl.value) sTimeEl.value = p.startTime || nextHour;
    if (eTimeEl && !eTimeEl.value) eTimeEl.value = p.endTime || nextHour2;
    if (locEl && p.location) locEl.value = String(p.location);

    window.renderCalendarEventsList();
  };

  window.closeCalendarAddModal = function (e) {
    closeModalEl('calendar-add-modal', e);
  };

  function parseNaturalCalendarEvent(rawText) {
    var body = String(rawText || '')
      .replace(/^(?:幫我)?(?:新增|建立|加入|寫入)(?:Google\s*)?(?:日曆|行事曆)(?:行程)?[:：\s]*/i, '')
      .trim();
    if (!body) return null;

    var startDate = '';
    var today = new Date();
    var matchedDate = '';

    var mYmd = body.match(/(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?/);
    var mMd = !mYmd ? body.match(/(\d{1,2})[月/](\d{1,2})日?/) : null;
    if (mYmd) {
      startDate = mYmd[1] + '-' + pad2(mYmd[2]) + '-' + pad2(mYmd[3]);
      matchedDate = mYmd[0];
    } else if (mMd) {
      var yr = today.getFullYear();
      var mo = parseInt(mMd[1], 10);
      var dy = parseInt(mMd[2], 10);
      if (mo >= 1 && mo <= 12 && dy >= 1 && dy <= 31) {
        var candidate = yr + '-' + pad2(mo) + '-' + pad2(dy);
        if (candidate < getTodayDateStr(today)) candidate = (yr + 1) + '-' + pad2(mo) + '-' + pad2(dy);
        startDate = candidate;
        matchedDate = mMd[0];
      }
    } else if (/後天/.test(body)) {
      startDate = addDaysToDateStr(getTodayDateStr(today), 2);
      matchedDate = '後天';
    } else if (/明天|明日/.test(body)) {
      startDate = addDaysToDateStr(getTodayDateStr(today), 1);
      matchedDate = body.match(/明天|明日/)[0];
    } else if (/今天|今日/.test(body)) {
      startDate = getTodayDateStr(today);
      matchedDate = body.match(/今天|今日/)[0];
    }

    var startTime = '';
    var endTime = '';
    var matchedTime = '';
    var mRange = body.match(/(上午|早上|凌晨|下午|晚上|晚間)?\s*(\d{1,2})(?:[:：](\d{2})|[點時](半|\d{1,2}分?)?)\s*(?:~|～|-|－|至|到)\s*(上午|早上|凌晨|下午|晚上|晚間)?\s*(\d{1,2})(?:[:：](\d{2})|[點時](半|\d{1,2}分?)?)/);
    if (mRange) {
      var sh = parseInt(mRange[2], 10);
      var sm = mRange[3] ? parseInt(mRange[3], 10) : (mRange[4] === '半' ? 30 : (mRange[4] ? parseInt(mRange[4], 10) : 0));
      if (/下午|晚上|晚間/.test(mRange[1] || '') && sh >= 1 && sh <= 11) sh += 12;
      var eh = parseInt(mRange[6], 10);
      var em = mRange[7] ? parseInt(mRange[7], 10) : (mRange[8] === '半' ? 30 : (mRange[8] ? parseInt(mRange[8], 10) : 0));
      if ((/下午|晚上|晚間/.test(mRange[5] || '') || (!mRange[5] && /下午|晚上|晚間/.test(mRange[1] || ''))) && eh >= 1 && eh <= 11) eh += 12;
      if (sh <= 23 && sm <= 59 && eh <= 23 && em <= 59) {
        startTime = pad2(sh) + ':' + pad2(sm);
        endTime = pad2(eh) + ':' + pad2(em);
        matchedTime = mRange[0];
      }
    } else {
      var singleT = extractTimeFromNaturalText(body);
      if (singleT) {
        startTime = singleT.time;
        matchedTime = singleT.matched;
      }
    }

    var title = body;
    if (matchedDate) title = title.replace(matchedDate, ' ');
    if (matchedTime) title = title.replace(matchedTime, ' ');
    title = title.replace(/\s+/g, ' ').replace(/^[，,、\s]+|[，,、\s]+$/g, '').trim();
    if (!title) return null;

    return {
      title: title,
      allDay: Boolean(startDate && !startTime),
      startDate: startDate || getTodayDateStr(today),
      startTime: startTime,
      endTime: endTime
    };
  }

  async function runCalendarAddQuickCmd(opts) {
    await ensureVaultLoadedOnce(!Array.isArray(state.localCalendarEvents) || state.localCalendarEvents.length === 0);
    ensureExtrasState();
    var options = (opts && typeof opts === 'object') ? opts : {};
    var parsed = options.title ? options : parseNaturalCalendarEvent(options.rawText || options.userLabel || '');

    if (parsed && parsed.title) {
      var ev = window.addLocalCalendarEvent(parsed, false);
      if (ev) {
        var whenDesc = ev.allDay
          ? (ev.startDate + '（整天）')
          : (ev.startDate + ' ' + ev.startTime + ' ～ ' + ev.endTime);
        return {
          text: '【已建立行程草稿與 Google 日曆寫入連結】\n'
            + '• 標題：' + ev.title + '\n'
            + '• 時間：' + whenDesc + '\n'
            + '• 點擊下方按鈕即可直接開啟 Google 日曆預填視窗並儲存至你的帳號；若要匯出 .ics 請開啟「新增日曆」視窗。',
          routeActions: [
            { label: '📅 寫入 Google 日曆', url: ev.gcalUrl, isPrimary: true }
          ]
        };
      }
    }

    var calInfo = typeof app.runCalendarQuickCmd === 'function' ? await app.runCalendarQuickCmd() : null;
    var lines = ['【新增日曆行程（免 API 模式）】'];
    lines.push('可以直接輸入「新增日曆行程 明天 14:00 產品會議」，或點擊「新增日曆」按鈕填寫完整時間、地點與備註（支援一鍵寫入 Google 日曆與匯出 .ics）。');
    lines.push('• 目前已儲存本機行程草稿：' + state.localCalendarEvents.length + ' 筆');
    var actions = [{ label: '📅 開啟 Google 日曆', url: 'https://calendar.google.com/calendar/render', isPrimary: true }];
    if (calInfo && Array.isArray(calInfo.actions) && calInfo.actions.length > 0) {
      calInfo.actions.slice(0, 2).forEach(function (act) {
        actions.push({ label: act.label, url: act.url, isPrimary: false });
      });
    }
    return { text: lines.join('\n'), routeActions: actions };
  }

  /* =====================================================================
     功能三：定時天氣通知（共用第 1 段 Open-Meteo fetchWeatherSummary）
     ===================================================================== */
  window.addWeatherAlertItem = function (timeStr, locationStr, rainThreshold, labelStr) {
    ensureExtrasState();
    var cleanTime = normalizeTimeHHMM(timeStr);
    if (!cleanTime) {
      toast('請輸入有效通知時間（HH:MM，例如 08:00）');
      return null;
    }
    var loc = String(locationStr || '').trim().slice(0, 80);
    var threshold = parseInt(rainThreshold, 10);
    if (isNaN(threshold) || threshold < 0) threshold = 0;
    if (threshold > 100) threshold = 100;
    var label = String(labelStr || (loc ? (loc + ' 天氣通知') : '每日天氣預報')).trim().slice(0, 60);

    var item = {
      id: 'wa_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      time: cleanTime,
      location: loc,
      rainThreshold: threshold,
      label: label,
      enabled: true,
      lastFiredDate: ''
    };
    state.extraVaultFields.weatherAlerts.push(item);
    state.extraVaultFields.weatherAlerts.sort(function (a, b) {
      return String(a.time || '').localeCompare(String(b.time || ''));
    });
    safePushCloudVault(false);
    window.renderWeatherAlertsList();
    toast('已設定每日 ' + cleanTime + ' 天氣通知（' + (loc || 'GPS／住家') + '）');
    return item;
  };

  window.addWeatherAlertFromModal = function () {
    var tEl = document.getElementById('weather-alert-time');
    var locEl = document.getElementById('weather-alert-location');
    var rainEl = document.getElementById('weather-alert-rain-threshold');
    var lblEl = document.getElementById('weather-alert-label');
    var added = window.addWeatherAlertItem(
      tEl ? tEl.value : '',
      locEl ? locEl.value : '',
      rainEl ? rainEl.value : 0,
      lblEl ? lblEl.value : ''
    );
    if (added && lblEl) lblEl.value = '';
  };

  window.toggleWeatherAlertByIdx = function (idx) {
    ensureExtrasState();
    var item = state.extraVaultFields.weatherAlerts[idx];
    if (!item) return;
    item.enabled = !item.enabled;
    if (item.enabled) item.lastFiredDate = '';
    safePushCloudVault(false);
    window.renderWeatherAlertsList();
    toast((item.enabled ? '已啟用' : '已停用') + '天氣通知：' + item.time);
  };

  window.removeWeatherAlertByIdx = function (idx) {
    ensureExtrasState();
    var arr = state.extraVaultFields.weatherAlerts;
    if (idx < 0 || idx >= arr.length) return;
    arr.splice(idx, 1);
    safePushCloudVault(false);
    window.renderWeatherAlertsList();
    toast('已刪除天氣通知排程');
  };

  window.previewWeatherAlertByIdx = async function (idx) {
    ensureExtrasState();
    var item = state.extraVaultFields.weatherAlerts[idx];
    if (!item) return;
    toast('正在查詢「' + (item.location || '目前位置／住家') + '」即時天氣...');
    try {
      var res = await fetchWeatherSummary(item.location || '');
      if (res && res.ok) {
        var msg = (item.location || '目前位置') + '：' + res.weatherText + ' ' + res.temp + '°C・降雨 ' + res.rainProb + '%';
        toast(msg);
        if ('Notification' in window && Notification.permission === 'granted') {
          try { new Notification('Kashin 天氣通知預覽', { body: msg }); } catch (e) {}
        }
      } else {
        toast('無法取得天氣：' + (res && res.label ? res.label : '請確認定位或地點名稱'));
      }
    } catch (e) {
      toast('天氣查詢失敗：' + String(e && e.message ? e.message : e));
    }
  };

  function ensureWeatherAlertModalDelegation() {
    var modal = document.getElementById('weather-alert-modal');
    if (!modal || modal.__kashinWaBound) return;
    modal.__kashinWaBound = true;
    modal.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-wa-action]') : null;
      if (!btn) return;
      var action = btn.getAttribute('data-wa-action');
      var idx = parseInt(btn.getAttribute('data-idx'), 10);
      if (action === 'toggle' && !isNaN(idx)) window.toggleWeatherAlertByIdx(idx);
      else if (action === 'preview' && !isNaN(idx)) window.previewWeatherAlertByIdx(idx);
      else if (action === 'remove' && !isNaN(idx)) window.removeWeatherAlertByIdx(idx);
    });
  }

  window.renderWeatherAlertsList = function () {
    ensureExtrasState();
    ensureWeatherAlertModalDelegation();
    var notifEl = document.getElementById('weather-alert-notif-status');
    if (notifEl) notifEl.textContent = getNotificationStatusText();

    var listEl = document.getElementById('weather-alert-list');
    if (!listEl) return;
    var arr = state.extraVaultFields.weatherAlerts;
    if (arr.length === 0) {
      listEl.innerHTML = '<div class="section-desc">尚未設定每日天氣通知。地點留空會自動使用裝置 GPS 或已儲存的「住家」。</div>';
      return;
    }

    listEl.innerHTML = arr.map(function (w, i) {
      var locText = w.location ? w.location : 'GPS → 住家';
      var condText = (w.rainThreshold > 0) ? ('降雨 ≥ ' + w.rainThreshold + '% 才通知') : '每日定時通知';
      return '<div class="list-item-row">'
        + '<div class="list-item-info">'
        + '<div class="list-item-title">每日 ' + escapeHtml(w.time) + ' — ' + escapeHtml(w.label || '天氣通知') + '</div>'
        + '<div class="list-item-sub">' + escapeHtml(locText + '・' + condText + '・' + (w.enabled ? '啟用中' : '已停用')) + '</div>'
        + '</div>'
        + '<div class="inline-btn-group">'
        + '<button type="button" class="pill-btn compact-pill" data-wa-action="preview" data-idx="' + i + '">立即測試</button>'
        + '<button type="button" class="pill-btn compact-pill' + (w.enabled ? ' primary-btn' : '') + '" data-wa-action="toggle" data-idx="' + i + '">' + (w.enabled ? '停用' : '啟用') + '</button>'
        + '<button type="button" class="pill-btn compact-pill danger-btn" data-wa-action="remove" data-idx="' + i + '">刪除</button>'
        + '</div></div>';
    }).join('');
  };

  window.openWeatherAlertModal = function (payload) {
    ensureExtrasState();
    var modal = openModalEl('weather-alert-modal');
    if (!modal) return;
    var p = (payload && typeof payload === 'object') ? payload : {};
    var tEl = document.getElementById('weather-alert-time');
    var locEl = document.getElementById('weather-alert-location');
    if (tEl && p.time) tEl.value = normalizeTimeHHMM(p.time) || '08:00';
    else if (tEl && !tEl.value) tEl.value = '08:00';
    if (locEl && p.location !== undefined) locEl.value = String(p.location || '');
    window.renderWeatherAlertsList();
  };

  window.closeWeatherAlertModal = function (e) {
    closeModalEl('weather-alert-modal', e);
  };

  async function runWeatherAlertQuickCmd(opts) {
    await ensureVaultLoadedOnce(!state.extraVaultFields || !Array.isArray(state.extraVaultFields.weatherAlerts) || state.extraVaultFields.weatherAlerts.length === 0);
    ensureExtrasState();
    var options = (opts && typeof opts === 'object') ? opts : {};
    var raw = String(options.rawText || options.userLabel || '').trim();

    var parsedTime = options.time ? { time: normalizeTimeHHMM(options.time), matched: '' } : extractTimeFromNaturalText(raw);
    if (parsedTime && parsedTime.time) {
      var threshold = options.rainThreshold || 0;
      var matchedRain = '';
      var mRain = raw.match(/(?:降雨|下雨)?(?:機率)?\s*(?:超過|大於|高於|>=|≥|達到)?\s*(\d{1,3})\s*%/);
      if (!options.rainThreshold && mRain) {
        threshold = Math.min(100, parseInt(mRain[1], 10) || 0);
        matchedRain = mRain[0];
      }
      var loc = options.location !== undefined
        ? String(options.location || '').trim()
        : raw
            .replace(/^(?:幫我)?(?:設|設定|新增|建立)?(?:每日)?天氣通知[:：\s]*/i, '')
            .replace(parsedTime.matched || '', '')
            .replace(matchedRain, '')
            .replace(/每天|每日/g, '')
            .trim();

      var added = window.addWeatherAlertItem(parsedTime.time, loc, threshold, '');
      if (added) {
        var previewText = '';
        try {
          var pv = await fetchWeatherSummary(added.location || '');
          if (pv && pv.ok) {
            previewText = '\n\n【目前天氣預覽】\n• ' + pv.label + '：' + pv.weatherText + '｜' + pv.temp + '°C（降雨 ' + pv.rainProb + '%）';
          }
        } catch (e) {}
        return {
          text: '【已設定定時天氣通知】\n'
            + '• 時間：每日 ' + added.time + '\n'
            + '• 地點：' + (added.location || '目前 GPS（若未授權則改用「住家」）') + '\n'
            + '• 條件：' + (added.rainThreshold > 0 ? ('降雨機率 ≥ ' + added.rainThreshold + '% 才通知') : '每日定時通知')
            + '\n• 備註：使用 Open-Meteo 免金鑰即時資料（頁面開啟期間自動檢查）。'
            + previewText,
          routeActions: []
        };
      }
    }

    var arr = state.extraVaultFields.weatherAlerts;
    if (arr.length === 0) {
      return {
        text: '【天氣通知排程（目前 0 組）】\n可輸入「設定天氣通知 08:00」或「設定天氣通知 07:30 東京 降雨超過 50%」，亦可開啟「天氣通知」視窗管理。',
        routeActions: []
      };
    }

    var lines = ['【已設定天氣通知排程（共 ' + arr.length + ' 組）】'];
    arr.forEach(function (w, i) {
      lines.push((i + 1) + '. 每日 ' + w.time + '｜' + (w.location || 'GPS／住家') + '（' + (w.rainThreshold > 0 ? ('降雨≥' + w.rainThreshold + '%') : '每日播報') + '・' + (w.enabled ? '啟用中' : '已停用') + '）');
    });
    return { text: lines.join('\n'), routeActions: [] };
  }

  /* =====================================================================
     背景排程檢查（掛載於 app-services.js 既有 30 秒計時器內）
     ===================================================================== */
  function checkExtraSchedulesTick() {
    ensureExtrasState();
    var now = new Date();
    var curTime = getNowHHMM(now);
    var curDate = getTodayDateStr(now);
    var curDay = now.getDay();

    /* 1. 檢查站內鬧鐘 */
    try {
      var alarmDirty = false;
      for (var i = 0; i < state.alarms.length; i++) {
        var al = state.alarms[i];
        if (!al || !al.enabled) continue;
        if (al.time !== curTime || al.lastFiredDate === curDate) continue;
        if (!alarmMatchesDay(al, curDay)) continue;

        al.lastFiredDate = curDate;
        if ((al.repeat || 'daily') === 'once') al.enabled = false;
        alarmDirty = true;

        var alMsg = '【鬧鐘響鈴】' + al.time + ' — ' + (al.label || '鬧鐘提醒');
        playAlarmChime(4.5);
        toast(alMsg);
        if ('Notification' in window && Notification.permission === 'granted') {
          try { new Notification('Kashin 鬧鐘 ' + al.time, { body: al.label || '時間到了' }); } catch (e) {}
        }
      }
      if (alarmDirty) {
        safePersistLocal();
        window.renderAlarmsList();
      }
    } catch (e) {}

    /* 2. 檢查每日天氣通知（每分鐘最多查詢一次，避免重複呼叫 API） */
    try {
      state.extraVaultFields.weatherAlerts.forEach(function (wa) {
        if (!wa || !wa.enabled) return;
        if (wa.time !== curTime || wa.lastFiredDate === curDate) return;
        var checkKey = wa.id + '|' + curDate + '|' + curTime;
        if (weatherCheckedKeys[checkKey] || weatherInFlightKeys[checkKey]) return;
        weatherInFlightKeys[checkKey] = true;

        fetchWeatherSummary(wa.location || '').then(function (res) {
          delete weatherInFlightKeys[checkKey];
          weatherCheckedKeys[checkKey] = true;
          if (!res || !res.ok) return;
          if (wa.rainThreshold > 0 && Number(res.rainProb || 0) < wa.rainThreshold) {
            return;
          }
          wa.lastFiredDate = curDate;
          safePersistLocal();
          var body = (wa.location || res.label || '目前位置') + '：' + res.weatherText
            + ' ' + res.temp + '°C（高低 ' + res.minTemp + '~' + res.maxTemp + '°C・降雨 ' + res.rainProb + '%）';
          toast('【天氣通知】' + body);
          if ('Notification' in window && Notification.permission === 'granted') {
            try { new Notification('Kashin 天氣通知・' + wa.time, { body: body }); } catch (e) {}
          }
        }).catch(function () {
          delete weatherInFlightKeys[checkKey];
        });
      });
    } catch (e) {}
  }

  /* =====================================================================
     功能四：地圖收藏依「洲 → 國家 → 縣市」階層分類（共用 Nominatim 座標解析）
     ===================================================================== */
  var COUNTRY_INFO = {
    TW: { c: '亞洲', n: '臺灣' }, JP: { c: '亞洲', n: '日本' }, KR: { c: '亞洲', n: '韓國' },
    CN: { c: '亞洲', n: '中國' }, HK: { c: '亞洲', n: '香港' }, MO: { c: '亞洲', n: '澳門' },
    SG: { c: '亞洲', n: '新加坡' }, TH: { c: '亞洲', n: '泰國' }, VN: { c: '亞洲', n: '越南' },
    MY: { c: '亞洲', n: '馬來西亞' }, ID: { c: '亞洲', n: '印尼' }, PH: { c: '亞洲', n: '菲律賓' },
    IN: { c: '亞洲', n: '印度' }, KH: { c: '亞洲', n: '柬埔寨' }, LA: { c: '亞洲', n: '寮國' },
    MM: { c: '亞洲', n: '緬甸' }, AE: { c: '亞洲', n: '阿拉伯聯合大公國' }, IL: { c: '亞洲', n: '以色列' },
    TR: { c: '亞洲', n: '土耳其' }, SA: { c: '亞洲', n: '沙烏地阿拉伯' },
    GB: { c: '歐洲', n: '英國' }, FR: { c: '歐洲', n: '法國' }, DE: { c: '歐洲', n: '德國' },
    IT: { c: '歐洲', n: '義大利' }, ES: { c: '歐洲', n: '西班牙' }, PT: { c: '歐洲', n: '葡萄牙' },
    NL: { c: '歐洲', n: '荷蘭' }, BE: { c: '歐洲', n: '比利時' }, CH: { c: '歐洲', n: '瑞士' },
    AT: { c: '歐洲', n: '奧地利' }, CZ: { c: '歐洲', n: '捷克' }, PL: { c: '歐洲', n: '波蘭' },
    HU: { c: '歐洲', n: '匈牙利' }, GR: { c: '歐洲', n: '希臘' }, SE: { c: '歐洲', n: '瑞典' },
    NO: { c: '歐洲', n: '挪威' }, DK: { c: '歐洲', n: '丹麥' }, FI: { c: '歐洲', n: '芬蘭' },
    IS: { c: '歐洲', n: '冰島' }, IE: { c: '歐洲', n: '愛爾蘭' }, HR: { c: '歐洲', n: '克羅埃西亞' },
    US: { c: '北美洲', n: '美國' }, CA: { c: '北美洲', n: '加拿大' }, MX: { c: '北美洲', n: '墨西哥' },
    BR: { c: '南美洲', n: '巴西' }, AR: { c: '南美洲', n: '阿根廷' }, CL: { c: '南美洲', n: '智利' },
    PE: { c: '南美洲', n: '秘魯' }, CO: { c: '南美洲', n: '哥倫比亞' },
    AU: { c: '大洋洲', n: '澳洲' }, NZ: { c: '大洋洲', n: '紐西蘭' }, GU: { c: '大洋洲', n: '關島' },
    EG: { c: '非洲', n: '埃及' }, MA: { c: '非洲', n: '摩洛哥' }, ZA: { c: '非洲', n: '南非' },
    KE: { c: '非洲', n: '肯亞' }
  };

  var TW_CITIES = [
    '臺北市', '新北市', '桃園市', '臺中市', '臺南市', '高雄市',
    '基隆市', '新竹市', '嘉義市', '新竹縣', '苗栗縣', '彰化縣',
    '南投縣', '雲林縣', '嘉義縣', '屏東縣', '宜蘭縣', '花蓮縣',
    '臺東縣', '澎湖縣', '金門縣', '連江縣'
  ];

  var JP_HINTS = [
    { re: /北海道|札幌|小樽|函館|旭川/, city: '北海道' },
    { re: /東京|新宿|澀谷|渋谷|秋葉原|上野|淺草|浅草|銀座|Tokyo/i, city: '東京都' },
    { re: /大阪|難波|梅田|心齋橋|心斎橋|Osaka/i, city: '大阪府' },
    { re: /京都|嵐山|祇園|Kyoto/i, city: '京都府' },
    { re: /福岡|博多|天神|Fukuoka/i, city: '福岡縣' },
    { re: /沖繩|沖縄|那霸|那覇|Okinawa/i, city: '沖繩縣' },
    { re: /橫濱|横浜|箱根|鎌倉|神奈川|Yokohama/i, city: '神奈川縣' },
    { re: /名古屋|愛知|Nagoya/i, city: '愛知縣' },
    { re: /神戶|神戸|姬路|姫路|兵庫|Kobe/i, city: '兵庫縣' },
    { re: /奈良|Nara/i, city: '奈良縣' },
    { re: /廣島|広島|Hiroshima/i, city: '廣島縣' },
    { re: /熊本|Kumamoto/i, city: '熊本縣' },
    { re: /仙台|宮城|Sendai/i, city: '宮城縣' }
  ];

  function normalizeTwName(str) {
    return String(str || '').replace(/^台(北|中|南|東|灣)/, '臺$1').trim();
  }

  function extractAdminFromAddressObj(addr, ccUpper) {
    var a = addr || {};
    var cc = String(ccUpper || a.country_code || '').toUpperCase();
    var info = COUNTRY_INFO[cc] || null;
    var continent = info ? info.c : '其他地區';
    var country = info ? info.n : String(a.country || cc || '未辨識國家').trim();
    var rawCity = '';

    if (cc === 'TW') {
      rawCity = a.city || a.county || a.state || a.municipality || a.town || '';
      rawCity = normalizeTwName(rawCity.replace(/台灣省|臺灣省/g, '').trim());
    } else if (cc === 'JP') {
      rawCity = a.province || a.state || a.region || a.city || a.county || '';
    } else if (cc === 'HK' || cc === 'MO' || cc === 'SG') {
      rawCity = a.city_district || a.suburb || a.borough || a.city || country;
    } else {
      rawCity = a.state || a.province || a.city || a.county || a.region || a.town || a.village || '';
    }

    var adminCity = String(rawCity || '').trim() || '其他城市';
    return { continent: continent, country: country, adminCity: adminCity, countryCode: cc };
  }

  function fallbackClassifyByText(place) {
    var combined = normalizeTwName((String(place.address || '') + ' ' + String(place.name || '')).trim());

    for (var i = 0; i < TW_CITIES.length; i++) {
      if (combined.indexOf(TW_CITIES[i]) !== -1) {
        return { continent: '亞洲', country: '臺灣', adminCity: TW_CITIES[i], countryCode: 'TW' };
      }
    }
    if (/臺灣/.test(combined)) {
      return { continent: '亞洲', country: '臺灣', adminCity: '未辨識縣市', countryCode: 'TW' };
    }

    for (var j = 0; j < JP_HINTS.length; j++) {
      if (JP_HINTS[j].re.test(combined)) {
        return { continent: '亞洲', country: '日本', adminCity: JP_HINTS[j].city, countryCode: 'JP' };
      }
    }
    if (/日本|Japan/i.test(combined)) {
      return { continent: '亞洲', country: '日本', adminCity: '其他城市', countryCode: 'JP' };
    }

    var hints = [
      { re: /首爾|Seoul/i, c: '亞洲', n: '韓國', city: '首爾', cc: 'KR' },
      { re: /釜山|Busan/i, c: '亞洲', n: '韓國', city: '釜山', cc: 'KR' },
      { re: /濟州|Jeju/i, c: '亞洲', n: '韓國', city: '濟州', cc: 'KR' },
      { re: /韓國|南韓|Korea/i, c: '亞洲', n: '韓國', city: '其他城市', cc: 'KR' },
      { re: /香港|Hong Kong/i, c: '亞洲', n: '香港', city: '香港', cc: 'HK' },
      { re: /澳門|Macau|Macao/i, c: '亞洲', n: '澳門', city: '澳門', cc: 'MO' },
      { re: /新加坡|Singapore/i, c: '亞洲', n: '新加坡', city: '新加坡', cc: 'SG' },
      { re: /曼谷|Bangkok/i, c: '亞洲', n: '泰國', city: '曼谷', cc: 'TH' },
      { re: /泰國|Thailand/i, c: '亞洲', n: '泰國', city: '其他城市', cc: 'TH' },
      { re: /紐約|New York/i, c: '北美洲', n: '美國', city: '紐約州', cc: 'US' },
      { re: /洛杉磯|舊金山|加州|California|Los Angeles|San Francisco/i, c: '北美洲', n: '美國', city: '加州', cc: 'US' },
      { re: /美國|USA|United States/i, c: '北美洲', n: '美國', city: '其他城市', cc: 'US' },
      { re: /倫敦|London/i, c: '歐洲', n: '英國', city: '倫敦', cc: 'GB' },
      { re: /英國|United Kingdom|UK\b/i, c: '歐洲', n: '英國', city: '其他城市', cc: 'GB' },
      { re: /巴黎|Paris/i, c: '歐洲', n: '法國', city: '巴黎', cc: 'FR' },
      { re: /法國|France/i, c: '歐洲', n: '法國', city: '其他城市', cc: 'FR' },
      { re: /雪梨|Sydney/i, c: '大洋洲', n: '澳洲', city: '新南威爾斯州', cc: 'AU' },
      { re: /澳洲|Australia/i, c: '大洋洲', n: '澳洲', city: '其他城市', cc: 'AU' }
    ];
    for (var h = 0; h < hints.length; h++) {
      if (hints[h].re.test(combined)) {
        return { continent: hints[h].c, country: hints[h].n, adminCity: hints[h].city, countryCode: hints[h].cc };
      }
    }

    return { continent: '未分類', country: '未辨識國家', adminCity: '未辨識縣市', countryCode: '' };
  }

  function applyGeoToPlace(place, geo) {
    if (!geo || !geo.address) return false;
    var ext = extractAdminFromAddressObj(geo.address, geo.countryCode);
    place.geoAddress = geo.address;
    if (ext.countryCode) place.countryCode = ext.countryCode;
    place.continent = ext.continent;
    place.country = ext.country;
    place.adminCity = ext.adminCity;
    if (place.lat == null && geo.lat != null && isFinite(geo.lat)) place.lat = geo.lat;
    if (place.lng == null && geo.lon != null && isFinite(geo.lon)) place.lng = geo.lon;
    return true;
  }

  function buildPlacesTree(places) {
    var root = {};
    (places || []).forEach(function (p) {
      if (!p) return;
      var cls = (p.continent && p.country && p.adminCity)
        ? { continent: p.continent, country: p.country, adminCity: p.adminCity }
        : (p.geoAddress ? extractAdminFromAddressObj(p.geoAddress, p.countryCode) : fallbackClassifyByText(p));
      var cont = cls.continent || '未分類';
      var ctry = cls.country || '未辨識國家';
      var city = cls.adminCity || '未辨識縣市';
      if (!root[cont]) root[cont] = {};
      if (!root[cont][ctry]) root[cont][ctry] = {};
      if (!root[cont][ctry][city]) root[cont][ctry][city] = [];
      root[cont][ctry][city].push(p);
    });

    var contOrder = { '亞洲': 1, '歐洲': 2, '北美洲': 3, '南美洲': 4, '大洋洲': 5, '非洲': 6, '其他地區': 7, '未分類': 9 };
    return Object.keys(root).sort(function (a, b) {
      return (contOrder[a] || 8) - (contOrder[b] || 8) || a.localeCompare(b, 'zh-Hant');
    }).map(function (cont) {
      var countries = Object.keys(root[cont]).sort(function (a, b) {
        return a.localeCompare(b, 'zh-Hant');
      }).map(function (ctry) {
        var cities = Object.keys(root[cont][ctry]).sort(function (a, b) {
          return a.localeCompare(b, 'zh-Hant');
        }).map(function (city) {
          return { city: city, items: root[cont][ctry][city] };
        });
        var ctryCount = cities.reduce(function (sum, x) { return sum + x.items.length; }, 0);
        return { country: ctry, count: ctryCount, cities: cities };
      });
      var contCount = countries.reduce(function (sum, x) { return sum + x.count; }, 0);
      return { continent: cont, count: contCount, countries: countries };
    });
  }

  async function resolveMissingPlaceAdmins(forceRefresh, maxBatch) {
    ensureExtrasState();
    var cap = Math.max(1, parseInt(maxBatch, 10) || 8);
    var updatedCount = 0;
    var resolvedTries = 0;
    var remainingCount = 0;

    for (var i = 0; i < state.savedPlaces.length; i++) {
      var p = state.savedPlaces[i];
      if (!p) continue;
      var hasCached = Boolean(!forceRefresh && p.continent && p.country && p.adminCity);
      if (hasCached) continue;

      if (resolvedTries >= cap) {
        remainingCount++;
        continue;
      }

      if (resolvedTries > 0) await sleepMs(1100); /* 遵守 Nominatim 每秒 1 次友善請求限制 */
      resolvedTries++;

      var geo = null;
      var pLat = parseFloat(p.lat);
      var pLon = parseFloat(p.lng !== undefined ? p.lng : p.lon);
      if (isFinite(pLat) && isFinite(pLon)) {
        geo = await reverseGeocodeCoord(pLat, pLon);
      } else if (p.address || p.name) {
        geo = await geocodePlaceSmart(p.address || p.name);
      }

      if (geo && applyGeoToPlace(p, geo)) {
        updatedCount++;
      } else {
        var fb = fallbackClassifyByText(p);
        p.continent = fb.continent;
        p.country = fb.country;
        p.adminCity = fb.adminCity;
        if (fb.countryCode && !p.countryCode) p.countryCode = fb.countryCode;
        updatedCount++;
      }
    }

    if (updatedCount > 0) {
      safePushCloudVault(false, { replaceCollections: ['savedPlaces'] });
    }
    return { updatedCount: updatedCount, remainingCount: remainingCount };
  }

  function renderPlacesTreeHtml(tree, filterKw) {
    var kw = String(filterKw || '').trim().toLowerCase();
    var matchedTotal = 0;
    var parts = [];

    tree.forEach(function (contNode) {
      var ctryHtml = [];
      contNode.countries.forEach(function (ctryNode) {
        var cityHtml = [];
        ctryNode.cities.forEach(function (cityNode) {
          var rows = [];
          cityNode.items.forEach(function (p) {
            var haystack = (contNode.continent + ' ' + ctryNode.country + ' ' + cityNode.city + ' ' + (p.name || '') + ' ' + (p.address || '')).toLowerCase();
            if (kw && haystack.indexOf(kw) === -1) return;
            matchedTotal++;
            var destParam = encodeURIComponent(p.address || p.name || '');
            rows.push(
              '<div class="list-item-row" style="margin-top:6px;">'
              + '<div class="list-item-info">'
              + '<div class="list-item-title">' + escapeHtml(p.name || '未命名地點') + '</div>'
              + (p.address ? '<div class="list-item-sub">' + escapeHtml(p.address) + '</div>' : '')
              + '</div>'
              + '<div class="inline-btn-group">'
              + '<button type="button" class="pill-btn compact-pill primary-btn" data-place-action="nav" data-dest="' + escapeAttr(destParam) + '">導航</button>'
              + '</div></div>'
            );
          });
          if (rows.length > 0) {
            cityHtml.push(
              '<div style="margin:6px 0 8px 10px;">'
              + '<div class="list-item-sub" style="font-weight:600;color:#e2e8f0;">📍 ' + escapeHtml(cityNode.city) + '（' + rows.length + '）</div>'
              + rows.join('')
              + '</div>'
            );
          }
        });
        if (cityHtml.length > 0) {
          ctryHtml.push(
            '<div style="margin:8px 0 10px 6px;">'
            + '<div class="list-item-title" style="font-size:13px;">🏳 ' + escapeHtml(ctryNode.country) + '</div>'
            + cityHtml.join('')
            + '</div>'
          );
        }
      });
      if (ctryHtml.length > 0) {
        parts.push(
          '<div class="modal-section-card" style="margin-bottom:10px;">'
          + '<div class="section-title" style="margin-bottom:4px;">🌍 ' + escapeHtml(contNode.continent) + '</div>'
          + ctryHtml.join('')
          + '</div>'
        );
      }
    });

    if (matchedTotal === 0) {
      return '<div class="section-desc">' + (kw ? ('找不到符合「' + escapeHtml(filterKw) + '」的收藏地點。') : '目前帳號中尚未儲存任何地圖地點。') + '</div>';
    }
    return parts.join('');
  }

  function ensurePlacesTreeModalDelegation() {
    var modal = document.getElementById('places-tree-modal');
    if (!modal || modal.__kashinPtBound) return;
    modal.__kashinPtBound = true;
    modal.addEventListener('click', function (ev) {
      var btn = ev.target && ev.target.closest ? ev.target.closest('[data-place-action]') : null;
      if (!btn) return;
      if (btn.getAttribute('data-place-action') === 'nav') {
        var encoded = btn.getAttribute('data-dest') || '';
        if (encoded) {
          window.open('https://www.google.com/maps/dir/?api=1&destination=' + encoded + '&travelmode=driving', '_blank', 'noopener,noreferrer');
        }
      }
    });
    var filterEl = document.getElementById('places-tree-filter');
    if (filterEl) {
      filterEl.addEventListener('input', function () {
        var container = document.getElementById('places-tree-container');
        if (container) container.innerHTML = renderPlacesTreeHtml(placesTreeCache, filterEl.value);
      });
    }
  }

  window.classifyAndRenderPlacesTree = async function (forceRefresh) {
    if (placesClassifyBusy) {
      toast('正在分類解析中，請稍候...');
      return;
    }
    ensureExtrasState();
    ensurePlacesTreeModalDelegation();
    var statusEl = document.getElementById('places-tree-status');
    var containerEl = document.getElementById('places-tree-container');
    var filterEl = document.getElementById('places-tree-filter');

    if (state.savedPlaces.length === 0) {
      placesTreeCache = [];
      if (statusEl) statusEl.textContent = '目前尚未儲存任何地點。可輸入「把 住家 設為 臺南市永康區...」新增收藏。';
      if (containerEl) containerEl.innerHTML = renderPlacesTreeHtml([], '');
      return;
    }

    /* 先用現有快取與地址規則立即繪製 */
    placesTreeCache = buildPlacesTree(state.savedPlaces);
    if (containerEl) containerEl.innerHTML = renderPlacesTreeHtml(placesTreeCache, filterEl ? filterEl.value : '');

    placesClassifyBusy = true;
    if (statusEl) statusEl.textContent = '正在透過 Nominatim 補齊缺少的「洲 → 國家 → 縣市」座標行政區（每秒 1 筆避免限流）...';
    try {
      var stats = await resolveMissingPlaceAdmins(Boolean(forceRefresh), 10);
      placesTreeCache = buildPlacesTree(state.savedPlaces);
      if (containerEl) containerEl.innerHTML = renderPlacesTreeHtml(placesTreeCache, filterEl ? filterEl.value : '');
      if (statusEl) {
        statusEl.textContent = '共 ' + state.savedPlaces.length + ' 筆收藏（本次更新 ' + stats.updatedCount + ' 筆'
          + (stats.remainingCount > 0 ? ('，尚有 ' + stats.remainingCount + ' 筆可再點「重新解析」）') : '，已全數分類完成）');
      }
    } catch (e) {
      if (statusEl) statusEl.textContent = '部分地點解析失敗，已先顯示離線辨識結果。';
    } finally {
      placesClassifyBusy = false;
    }
  };

  window.openPlacesTreeModal = function () {
    ensureExtrasState();
    var modal = openModalEl('places-tree-modal');
    if (!modal) return;
    window.classifyAndRenderPlacesTree(false);
  };

  window.closePlacesTreeModal = function (e) {
    closeModalEl('places-tree-modal', e);
  };

  async function runPlacesTreeQuickCmd(opts) {
    await ensureVaultLoadedOnce(!Array.isArray(state.savedPlaces) || state.savedPlaces.length === 0);
    ensureExtrasState();
    var options = (opts && typeof opts === 'object') ? opts : {};

    if (state.savedPlaces.length === 0) {
      return {
        text: '【地圖依洲 → 國家 → 縣市分類】\n目前帳號中尚未儲存任何地圖地點。\n可輸入「把 住家 設為 臺南市永康區...」新增地點，或匯入收藏後再分類。',
        routeActions: [{ label: '🗺 開啟 Google 地圖', url: 'https://www.google.com/maps', isPrimary: true }]
      };
    }

    var stats = await resolveMissingPlaceAdmins(Boolean(options.forceRefresh), 8);
    var tree = buildPlacesTree(state.savedPlaces);
    placesTreeCache = tree;

    var lines = ['【地圖收藏階層分類：洲 → 國家 → 縣市（共 ' + state.savedPlaces.length + ' 筆）】'];
    var actions = [];

    tree.forEach(function (contNode) {
      lines.push('\n🌍 ' + contNode.continent + '（' + contNode.count + '）');
      contNode.countries.forEach(function (ctryNode) {
        lines.push('  • ' + ctryNode.country + '（' + ctryNode.count + '）');
        ctryNode.cities.forEach(function (cityNode) {
          var names = cityNode.items.map(function (p) {
            if (actions.length < 4) {
              actions.push({
                label: '🧭 導航至「' + (p.name || '地點') + '」',
                url: 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(p.address || p.name || '') + '&travelmode=driving',
                isPrimary: actions.length === 0
              });
            }
            return p.name || p.address || '未命名';
          });
          lines.push('     - ' + cityNode.city + '：' + names.join('、'));
        });
      });
    });

    if (stats.remainingCount > 0) {
      lines.push('\n（為避免 Nominatim 限流，本次最多解析 8 筆，尚有 ' + stats.remainingCount + ' 筆可開啟「地圖分類」彈窗繼續補齊）');
    }

    return { text: lines.join('\n'), routeActions: actions };
  }

  /* =====================================================================
     掛載介面至 window.KashinApp（供第 1 段 app-services.js 與第 4 段 app-chat-ai.js 呼叫）
     ===================================================================== */
  ensureExtrasState();

  app.checkExtraSchedulesTick = checkExtraSchedulesTick;
  app.runAlarmQuickCmd = runAlarmQuickCmd;
  app.runCalendarAddQuickCmd = runCalendarAddQuickCmd;
  app.runWeatherAlertQuickCmd = runWeatherAlertQuickCmd;
  app.runPlacesTreeQuickCmd = runPlacesTreeQuickCmd;
  app.buildGoogleCalendarTemplateUrl = buildGoogleCalendarTemplateUrl;
  app.buildAndroidAlarmIntentUrl = buildAndroidAlarmIntentUrl;
  app.stopAlarmChime = stopAlarmChime;
  app.buildPlacesTree = buildPlacesTree;
})();
