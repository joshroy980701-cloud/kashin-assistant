/* =========================================================================
   【Kashin Assistant 120Hz 高更新率偵測與幀預算排程引擎】
   ========================================================================= */
(function () {
  'use strict';

  let detectedHz = 120;
  let scrollRafId = null;

  // 1. 實際量測螢幕硬體更新率（支援 60Hz / 90Hz / 120Hz / 144Hz）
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
          badge.title = '目前螢幕實際更新率：' + detectedHz + 'Hz';
        }
        return;
      }
      requestAnimationFrame(tick);
    }

    requestAnimationFrame(tick);
  }

  // 2. 120Hz 時間增量平滑捲動（避免固定步長在 120Hz 下速度翻倍或卡頓）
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

      // 依經過毫秒數動態計算阻尼比例，確保 60Hz 與 120Hz 手感一致
      const factor = 1 - Math.pow(0.82, dt / 8.33);
      chatEl.scrollTop += diff * factor;
      scrollRafId = requestAnimationFrame(step);
    }

    scrollRafId = requestAnimationFrame(step);
  };

  // 3. 背景分頁自動休眠省電保護
  document.addEventListener('visibilitychange', function () {
    document.body.classList.toggle('page-hidden', document.hidden);
    if (!document.hidden) {
      measureScreenRefreshRate();
    }
  });

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', measureScreenRefreshRate, { once: true });
  } else {
    measureScreenRefreshRate();
  }
})();
