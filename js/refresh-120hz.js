/* =========================================================================
   Kashin Assistant 120Hz 高更新率與彈窗結構自動修復引擎
   ========================================================================= */
(function initHighRefreshEngine() {
  'use strict';

  /* 1. VSync 讀寫分離排程器 */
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

  /* 2. 即時螢幕更新率偵測（60Hz / 90Hz / 120Hz+） */
  window.DISPLAY_REFRESH_HZ = 60;
  window.FRAME_BUDGET_MS = 16.67;

  function updateHzBadge(hz) {
    const badge = document.getElementById('hz-badge');
    if (!badge) return;
    badge.textContent = `${hz}Hz`;
    badge.classList.toggle('high-hz', hz >= 90);
    badge.title = hz >= 110
      ? `已鎖定 ${hz}Hz 高更新率模式（單幀預算 ${window.FRAME_BUDGET_MS}ms）`
      : `目前螢幕更新率 ${hz}Hz（由顯示器與瀏覽器更新率決定）`;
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

  /* 3. 120Hz dt 物理阻尼串流捲動器 */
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

  /* 4. 自動修復誤嵌套的彈窗 DOM 結構，並強制單一視窗互斥開啟 */
  function repairOverlayDomTree() {
    if (!document.body) return;
    const overlayIds = [
      'all-features-modal',
      'apps-modal',
      'users-modal',
      'bottom-drawer',
      'drawer-backdrop',
      'context-menu',
      'wake-tap-overlay',
      'toast-container'
    ];
    overlayIds.forEach(id => {
      const el = document.getElementById(id);
      if (el && el.parentElement !== document.body) {
        document.body.appendChild(el);
      }
    });
  }

  function closeOtherOverlays(exceptIds = []) {
    repairOverlayDomTree();
    const keep = new Set(exceptIds);
    const modalIds = ['all-features-modal', 'apps-modal', 'users-modal'];
    modalIds.forEach(id => {
      if (keep.has(id)) return;
      const el = document.getElementById(id);
      if (el) el.classList.remove('open');
    });

    if (!keep.has('bottom-drawer')) {
      const drawer = document.getElementById('bottom-drawer');
      const backdrop = document.getElementById('drawer-backdrop');
      if (drawer) drawer.classList.remove('open');
      if (backdrop) backdrop.classList.remove('open');
    }
  }

  function revealOverlayImmediately(id) {
    const el = document.getElementById(id);
    if (!el) return;
    if (el.parentElement !== document.body) {
      document.body.appendChild(el);
    }
    el.classList.remove('hidden');
    el.classList.add('open');
    void el.offsetHeight;
  }

  function setupModalAndDrawerGuard() {
    repairOverlayDomTree();
    if (window.__kashinOverlayGuardInstalled) return;
    window.__kashinOverlayGuardInstalled = true;

    const wrapOpenFn = (fnName, targetIds) => {
      const orig = typeof window[fnName] === 'function' ? window[fnName] : null;
      window[fnName] = function (...args) {
        closeOtherOverlays(targetIds);
        if (orig) orig.apply(this, args);
        targetIds.forEach(revealOverlayImmediately);
      };
    };

    const wrapCloseFn = (fnName, targetIds) => {
      const orig = typeof window[fnName] === 'function' ? window[fnName] : null;
      window[fnName] = function (...args) {
        if (orig) orig.apply(this, args);
        targetIds.forEach(id => {
          const el = document.getElementById(id);
          if (el) el.classList.remove('open');
        });
      };
    };

    wrapOpenFn('openAllFeaturesModal', ['all-features-modal']);
    wrapCloseFn('closeAllFeaturesModal', ['all-features-modal']);

    wrapOpenFn('openAppsModal', ['apps-modal']);
    wrapCloseFn('closeAppsModal', ['apps-modal']);

    wrapOpenFn('openUsersModal', ['users-modal']);
    wrapCloseFn('closeUsersModal', ['users-modal']);

    wrapOpenFn('openDrawer', ['bottom-drawer', 'drawer-backdrop']);
    wrapCloseFn('closeDrawer', ['bottom-drawer', 'drawer-backdrop']);
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) {
      setTimeout(() => measureDisplayRefreshRate(20), 120);
    }
  });

  function boot120HzModules() {
    repairOverlayDomTree();
    measureDisplayRefreshRate(24);
    setup120HzChatScroller();
    setupModalAndDrawerGuard();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot120HzModules);
  } else {
    boot120HzModules();
  }
  window.addEventListener('load', setupModalAndDrawerGuard);
})();
