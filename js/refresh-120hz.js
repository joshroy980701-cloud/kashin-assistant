/* =========================================================================
   Kashin Assistant 120Hz 高更新率驅動引擎
   - Passive Touch/Wheel 強制解鎖合成器原生 120Hz 捲動
   - VSync 讀寫分離排程器（保護 8.33ms 單幀渲染預算）
   - 120Hz dt 物理阻尼串流捲動（不搶奪手動上滑手勢）
   - Web Animations API (WAAPI) 合成器層級 120Hz 彈性回饋
   - 底部工具匣開關狀態保護
   ========================================================================= */
(function initHighRefreshEngine() {
  'use strict';

  /* -----------------------------------------------------------------------
     1. 全域 Passive Event Listener：防止觸控/滾輪等待主執行緒造成掉幀
     ----------------------------------------------------------------------- */
  const PASSIVE_EVENTS = new Set(['touchstart', 'touchmove', 'wheel', 'mousewheel']);
  const origAddEventListener = EventTarget.prototype.addEventListener;

  EventTarget.prototype.addEventListener = function (type, listener, options) {
    if (PASSIVE_EVENTS.has(type)) {
      if (options === undefined || options === false) {
        return origAddEventListener.call(this, type, listener, { passive: true });
      }
      if (typeof options === 'object' && options !== null && options.passive === undefined) {
        return origAddEventListener.call(this, type, listener, { ...options, passive: true });
      }
    }
    return origAddEventListener.call(this, type, listener, options);
  };

  /* -----------------------------------------------------------------------
     2. VSync 讀寫分離排程器（防止 Layout Thrashing 突破 8.33ms 幀預算）
     ----------------------------------------------------------------------- */
  const readQueue = [];
  const writeQueue = [];
  let vsyncScheduled = false;

  function flushVSyncQueues() {
    vsyncScheduled = false;
    let task;
    while ((task = readQueue.shift())) {
      try { task(); } catch (e) {}
    }
    while ((task = writeQueue.shift())) {
      try { task(); } catch (e) {}
    }
  }

  function scheduleVSync() {
    if (!vsyncScheduled) {
      vsyncScheduled = true;
      requestAnimationFrame(flushVSyncQueues);
    }
  }

  window.VSyncScheduler = {
    read(fn) {
      readQueue.push(fn);
      scheduleVSync();
    },
    write(fn) {
      writeQueue.push(fn);
      scheduleVSync();
    }
  };

  /* -----------------------------------------------------------------------
     3. 即時螢幕更新率偵測（60Hz / 90Hz / 120Hz+）
     ----------------------------------------------------------------------- */
  window.DISPLAY_REFRESH_HZ = 120;
  window.FRAME_BUDGET_MS = 8.33;

  function updateHzBadge(hz) {
    const badge = document.getElementById('hz-badge');
    if (!badge) return;
    badge.textContent = `${hz}Hz`;
    badge.classList.toggle('high-hz', hz >= 90);
    badge.title = hz >= 110
      ? `已鎖定 ${hz}Hz 高更新率模式（單幀預算 ${window.FRAME_BUDGET_MS}ms）`
      : `目前螢幕更新率 ${hz}Hz（若支援 120Hz 請確認裝置未開啟省電降頻）`;
  }

  function measureDisplayRefreshRate(sampleFrames = 24) {
    if (document.hidden) return;
    const deltas = [];
    let lastTs = 0;
    let count = 0;

    function step(ts) {
      if (document.hidden) return;
      if (lastTs > 0) {
        const dt = ts - lastTs;
        if (dt >= 3.5 && dt <= 25) deltas.push(dt);
      }
      lastTs = ts;
      count++;
      if (count < sampleFrames) {
        requestAnimationFrame(step);
      } else if (deltas.length >= 6) {
        deltas.sort((a, b) => a - b);
        const medianDelta = deltas[Math.floor(deltas.length / 2)];
        const rawHz = Math.round(1000 / medianDelta);
        let snappedHz = 60;
        if (rawHz >= 135) snappedHz = 144;
        else if (rawHz >= 110) snappedHz = 120;
        else if (rawHz >= 82) snappedHz = 90;

        window.DISPLAY_REFRESH_HZ = snappedHz;
        window.FRAME_BUDGET_MS = Number((1000 / snappedHz).toFixed(2));
        updateHzBadge(snappedHz);
      }
    }
    requestAnimationFrame(step);
  }

  /* -----------------------------------------------------------------------
     4. 120Hz dt 物理阻尼串流捲動器（對齊 VSync 絲滑推進）
     ----------------------------------------------------------------------- */
  function setup120HzChatScroller() {
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;

    let userPinnedAway = false;
    let scrollAnimRunning = false;
    let lastFrameTs = 0;

    function checkPinnedState() {
      const distanceFromBottom = chatEl.scrollHeight - chatEl.scrollTop - chatEl.clientHeight;
      if (distanceFromBottom > 110) {
        userPinnedAway = true;
      } else if (distanceFromBottom < 36) {
        userPinnedAway = false;
      }
    }

    chatEl.addEventListener('touchstart', () => {
      scrollAnimRunning = false;
    }, { passive: true });

    chatEl.addEventListener('wheel', () => {
      scrollAnimRunning = false;
      window.VSyncScheduler.read(checkPinnedState);
    }, { passive: true });

    chatEl.addEventListener('scroll', () => {
      if (!scrollAnimRunning) {
        window.VSyncScheduler.read(checkPinnedState);
      }
    }, { passive: true });

    function animateScrollToBottom(ts) {
      if (document.hidden || userPinnedAway) {
        scrollAnimRunning = false;
        return;
      }
      if (!lastFrameTs) lastFrameTs = ts;
      const dt = Math.min((ts - lastFrameTs) / 1000, 0.05);
      lastFrameTs = ts;

      const targetTop = chatEl.scrollHeight - chatEl.clientHeight;
      const diff = targetTop - chatEl.scrollTop;

      if (diff <= 0.75) {
        chatEl.scrollTop = targetTop;
        scrollAnimRunning = false;
        lastFrameTs = 0;
        return;
      }

      const factor = 1 - Math.exp(-22 * dt);
      chatEl.scrollTop += diff * factor;
      requestAnimationFrame(animateScrollToBottom);
    }

    window.smoothScrollChat120Hz = function (force = false) {
      if (force) userPinnedAway = false;
      if (userPinnedAway || scrollAnimRunning) return;
      scrollAnimRunning = true;
      lastFrameTs = 0;
      requestAnimationFrame(animateScrollToBottom);
    };

    const observer = new MutationObserver(() => {
      if (!userPinnedAway) {
        window.smoothScrollChat120Hz(false);
      }
    });

    observer.observe(chatEl, {
      childList: true,
      subtree: true,
      characterData: true
    });

    const sendButton = document.getElementById('sendBtn');
    const composerInput = document.getElementById('input');
    if (sendButton) {
      sendButton.addEventListener('click', () => window.smoothScrollChat120Hz(true));
    }
    if (composerInput) {
      composerInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') window.smoothScrollChat120Hz(true);
      });
    }
  }

  /* -----------------------------------------------------------------------
     5. 合成器層級 120Hz 彈性按鈕回饋（WAAPI 直接運行於 GPU Compositor）
     ----------------------------------------------------------------------- */
  function setupCompositorSpringFeedback() {
    document.addEventListener('pointerdown', (e) => {
      const btn = e.target.closest('.spring-btn, .circle-icon-btn, .send-icon-btn');
      if (!btn || typeof btn.animate !== 'function') return;
      btn.animate(
        [
          { transform: 'translate3d(0,0,0) scale3d(1,1,1)' },
          { transform: 'translate3d(0,0,0) scale3d(0.955,0.955,1)' }
        ],
        { duration: 90, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)', fill: 'forwards' }
      );
    }, { passive: true });

    const releaseSpring = (e) => {
      const btn = e.target.closest?.('.spring-btn, .circle-icon-btn, .send-icon-btn');
      if (!btn || typeof btn.animate !== 'function') return;
      btn.animate(
        [
          { transform: 'translate3d(0,0,0) scale3d(0.955,0.955,1)' },
          { transform: 'translate3d(0,0,0) scale3d(1.015,1.015,1)', offset: 0.65 },
          { transform: 'translate3d(0,0,0) scale3d(1,1,1)' }
        ],
        { duration: 210, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' }
      );
    };

    document.addEventListener('pointerup', releaseSpring, { passive: true });
    document.addEventListener('pointercancel', releaseSpring, { passive: true });
  }

  /* -----------------------------------------------------------------------
     6. 底部工具匣開關狀態保護（確保「關閉」按鈕與背景遮罩在觸控裝置即時回應）
     ----------------------------------------------------------------------- */
  function setupDrawerStateGuard() {
    const drawer = document.getElementById('bottom-drawer');
    const backdrop = document.getElementById('drawer-backdrop');
    if (!drawer) return;

    const origOpenDrawer = typeof window.openDrawer === 'function' ? window.openDrawer : null;
    const origCloseDrawer = typeof window.closeDrawer === 'function' ? window.closeDrawer : null;

    window.openDrawer = function (...args) {
      if (origOpenDrawer) origOpenDrawer.apply(this, args);
      drawer.classList.remove('hidden');
      drawer.classList.add('open');
      if (backdrop) {
        backdrop.classList.remove('hidden');
        backdrop.classList.add('open');
      }
    };

    window.closeDrawer = function (...args) {
      if (origCloseDrawer) origCloseDrawer.apply(this, args);
      drawer.classList.remove('open');
      if (backdrop) {
        backdrop.classList.remove('open');
      }
    };
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      setTimeout(() => measureDisplayRefreshRate(20), 120);
    }
  });

  function boot120HzModules() {
    measureDisplayRefreshRate(24);
    setup120HzChatScroller();
    setupCompositorSpringFeedback();
    setupDrawerStateGuard();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot120HzModules);
  } else {
    boot120HzModules();
  }
})();
