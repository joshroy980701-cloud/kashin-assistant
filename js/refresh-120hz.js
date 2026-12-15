/* =========================================================================
   【Kashin Assistant 120Hz 滿幀捲動保護與觸控零延遲引擎】
   ========================================================================= */
(function () {
  'use strict';

  // 1. 強制將全域 touchstart / touchmove / wheel 升級為 passive: true，消除觸控跟手延遲
  const origAddEventListener = EventTarget.prototype.addEventListener;
  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (type === 'touchstart' || type === 'touchmove' || type === 'wheel') {
      if (typeof options === 'boolean') {
        options = { capture: options, passive: true };
      } else if (typeof options === 'object' && options !== null) {
        if (options.passive === undefined) {
          options = Object.assign({}, options, { passive: true });
        }
      } else {
        options = { passive: true };
      }
    }
    return origAddEventListener.call(this, type, listener, options);
  };

  // 2. 偵測手指滑動狀態：捲動期間暫停非必要背景排程，避免主執行緒掉幀
  let scrollIdleTimer = null;
  function markScrollingActive() {
    if (!window.__KASHIN_IS_SCROLLING__) {
      window.__KASHIN_IS_SCROLLING__ = true;
      document.body.classList.add('is-scrolling');
    }
    clearTimeout(scrollIdleTimer);
    scrollIdleTimer = setTimeout(function () {
      window.__KASHIN_IS_SCROLLING__ = false;
      document.body.classList.remove('is-scrolling');
    }, 180);
  }

  window.addEventListener('touchmove', markScrollingActive, { passive: true, capture: true });
  window.addEventListener('scroll', markScrollingActive, { passive: true, capture: true });

  // 3. 實際量測螢幕更新率並顯示於頂部徽章
  let detectedHz = 120;
  function measureScreenRefreshRate() {
    let frames = 0;
    let startTime = 0;

    function tick(now) {
      if (!startTime) startTime = now;
      frames++;
      const elapsed = now - startTime;

      if (elapsed >= 500) {
        const rawFps = Math.round((frames * 1000) / elapsed);
        if (rawFps >= 110) detectedHz = 120;
        else if (rawFps >= 80) detectedHz = 90;
        else detectedHz = 60;

        window.__KASHIN_REFRESH_HZ__ = detectedHz;
        const badge = document.getElementById('hz-badge');
        if (badge) {
          badge.textContent = detectedHz + 'Hz';
          badge.classList.toggle('high-hz', detectedHz >= 90);
        }
        return;
      }
      requestAnimationFrame(tick);
    }
    requestAnimationFrame(tick);
  }

  // 4. 時間增量平滑捲動（確保 60Hz 與 120Hz 阻尼一致）
  let scrollRafId = null;
  window.smoothScrollChat120Hz = function (instant) {
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    if (instant) {
      if (scrollRafId) cancelAnimationFrame(scrollRafId);
      chatEl.scrollTop = chatEl.scrollHeight;
      return;
    }
    if (scrollRafId) cancelAnimationFrame(scrollRafId);
    let lastTs = performance.now();

    function step(now) {
      const dt = Math.min(now - lastTs, 32);
      lastTs = now;
      const target = chatEl.scrollHeight - chatEl.clientHeight;
      const diff = target - chatEl.scrollTop;
      if (diff <= 1) {
        chatEl.scrollTop = target;
        scrollRafId = null;
        return;
      }
      const factor = 1 - Math.pow(0.82, dt / 8.33);
      chatEl.scrollTop += diff * factor;
      scrollRafId = requestAnimationFrame(step);
    }
    scrollRafId = requestAnimationFrame(step);
  };

  document.addEventListener('visibilitychange', function () {
    document.body.classList.toggle('page-hidden', document.hidden);
    if (!document.hidden) measureScreenRefreshRate();
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', measureScreenRefreshRate, { once: true });
  } else {
    measureScreenRefreshRate();
  }
})();
  // 為動態新增的對話氣泡與清單項目自動指派由下往上的瀑布錯開延遲
  window.applyWaterfallCascade = function (container) {
    if (!container || window.__KASHIN_IS_SCROLLING__) return;
    const items = container.querySelectorAll('.pill-btn, .app-card, .tool-item');
    const maxCount = Math.min(items.length, 8);
    for (let i = 0; i < maxCount; i++) {
      items[i].style.animationDelay = (i * 28) + 'ms';
    }
  };
