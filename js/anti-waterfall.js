(function () {
  'use strict';

  if (typeof Element !== 'undefined' && Element.prototype && typeof Element.prototype.animate === 'function') {
    Element.prototype.animate = function () {
      var noop = function () {};
      return {
        finished: Promise.resolve(),
        ready: Promise.resolve(),
        playState: 'finished',
        currentTime: 0,
        playbackRate: 1,
        play: noop,
        pause: noop,
        finish: noop,
        cancel: noop,
        reverse: noop,
        updatePlaybackRate: noop,
        addEventListener: noop,
        removeEventListener: noop,
        onfinish: null,
        oncancel: null
      };
    };
  }

  if (typeof CSSStyleDeclaration !== 'undefined' && CSSStyleDeclaration.prototype) {
    var lockedProps = ['animation', 'animationName', 'animationDelay', 'animationDuration', 'transitionDelay'];
    lockedProps.forEach(function (prop) {
      try {
        Object.defineProperty(CSSStyleDeclaration.prototype, prop, {
          configurable: true,
          enumerable: true,
          get: function () { return prop.indexOf('Delay') !== -1 || prop.indexOf('Duration') !== -1 ? '0s' : 'none'; },
          set: function () {}
        });
      } catch (e) {}
    });

    var origSetProperty = CSSStyleDeclaration.prototype.setProperty;
    if (typeof origSetProperty === 'function') {
      CSSStyleDeclaration.prototype.setProperty = function (name, val, priority) {
        var lower = String(name || '').toLowerCase();
        if (lower === 'animation' || lower === 'animation-name' || lower === 'animation-delay' || lower === 'animation-duration' || lower === 'transition-delay') {
          return;
        }
        return origSetProperty.call(this, name, val, priority);
      };
    }
  }

  if (typeof DOMTokenList !== 'undefined' && DOMTokenList.prototype && DOMTokenList.prototype.add) {
    var origClassAdd = DOMTokenList.prototype.add;
    var blockedPattern = /(?:waterfall|cascade|stagger|fade-in|slide-up|slide-in|pop-in|reveal-item)/i;
    DOMTokenList.prototype.add = function () {
      var filtered = [];
      for (var i = 0; i < arguments.length; i++) {
        var cls = String(arguments[i] || '');
        if (cls && !blockedPattern.test(cls)) {
          filtered.push(cls);
        }
      }
      if (filtered.length > 0) {
        return origClassAdd.apply(this, filtered);
      }
    };
  }

  window.triggerWaterfall = function () {};
  window.runWaterfallAnimation = function () {};
  window.applyWaterfall = function () {};
  window.animateWaterfall = function () {};
  window.staggerElements = function () {};
})();
