/**
 * Deterministic virtual-clock runtime injected into every sandboxed motion scene
 * before author scripts run. Syncs `onFrame`, GSAP timelines, Web Animations API,
 * `requestAnimationFrame`, and `Date.now`/`performance.now` to frame stepping.
 */

function deepFreezeSnippet() {
  return `function freezeDeep(obj) {
    if (!obj || typeof obj !== 'object') return obj;
    Object.freeze(obj);
    for (const k of Object.keys(obj)) freezeDeep(obj[k]);
    return obj;
  }`
}

export function safeInlineJson(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029')
}

/**
 * Build the self-contained runtime JavaScript served at `/<token>/runtime.js`.
 */
export function buildMotionRuntimeScript({ width, height, fps, durationSec, totalFrames, params }) {
  const payload = safeInlineJson({ width, height, fps, durationSec, totalFrames, params: params ?? {} })
  return `(() => {
  ${deepFreezeSnippet()}
  const config = freezeDeep(${payload});
  const nativeRAF = typeof window.requestAnimationFrame === 'function'
    ? window.requestAnimationFrame.bind(window)
    : (cb) => window.setTimeout(() => cb(virtualMs), 0);

  let virtualMs = 0;
  let nextRafId = 1;
  let rafQueue = [];
  const frameListeners = [];
  const gsapTimelines = [];
  const errors = [];

  window.__OMNIMUX_MOTION_ERRORS__ = errors;
  const onWindowError = (event) => {
    const msg = event?.error?.stack || event?.message || 'Uncaught scene error';
    errors.push(String(msg).slice(0, 600));
  };
  const onUnhandledRejection = (event) => {
    const reason = event?.reason?.stack || event?.reason?.message || event?.reason || 'Unhandled promise rejection';
    errors.push(String(reason).slice(0, 600));
  };
  window.addEventListener('error', onWindowError);
  window.addEventListener('unhandledrejection', onUnhandledRejection);

  Date.now = () => Math.floor(virtualMs);
  if (typeof window.performance === 'object' && window.performance) {
    try {
      Object.defineProperty(window.performance, 'now', {
        configurable: true,
        value: () => virtualMs,
      });
    } catch {
      window.performance.now = () => virtualMs;
    }
  }
  window.requestAnimationFrame = (cb) => {
    if (typeof cb === 'function') rafQueue.push(cb);
    return nextRafId++;
  };
  window.cancelAnimationFrame = () => {};

  function flushPaint() {
    return new Promise((resolve) => {
      nativeRAF(() => nativeRAF(resolve));
    });
  }

  function scrubDocumentAnimations(ms) {
    if (typeof document.getAnimations !== 'function') return;
    const animations = document.getAnimations({ subtree: true });
    for (const anim of animations) {
      try {
        anim.pause();
        anim.currentTime = ms;
      } catch {
        // Ignore finished or non-seekable CSS transitions.
      }
    }
  }

  function scrubGsap(timeSec) {
    for (const tl of gsapTimelines) {
      if (tl && typeof tl.pause === 'function' && typeof tl.time === 'function') {
        tl.pause();
        tl.time(timeSec, false);
      }
    }
    if (gsapTimelines.length === 0 && window.gsap && window.gsap.globalTimeline) {
      const globalTl = window.gsap.globalTimeline;
      if (typeof globalTl.pause === 'function' && typeof globalTl.time === 'function') {
        globalTl.pause();
        globalTl.time(timeSec, false);
      }
    }
  }

  const api = {
    width: config.width,
    height: config.height,
    fps: config.fps,
    durationSec: config.durationSec,
    totalFrames: config.totalFrames,
    params: config.params,
    onFrame(fn) {
      if (typeof fn !== 'function') throw new TypeError('onFrame requires a callback function');
      frameListeners.push(fn);
    },
    bindGsap(tl) {
      if (!tl || typeof tl.time !== 'function') throw new TypeError('bindGsap requires a GSAP timeline or tween');
      if (typeof tl.pause === 'function') tl.pause(0);
      gsapTimelines.push(tl);
      return tl;
    },
    async __step(frameIndex) {
      if (errors.length > 0) throw new Error(errors[0]);
      const frame = Math.max(0, Math.min(config.totalFrames - 1, Math.trunc(Number(frameIndex) || 0)));
      const timeSec = frame / config.fps;
      virtualMs = timeSec * 1000;
      const progress = config.totalFrames > 1 ? frame / (config.totalFrames - 1) : 1;

      scrubGsap(timeSec);
      scrubDocumentAnimations(virtualMs);

      const pendingRaf = rafQueue.splice(0, rafQueue.length);
      for (const cb of pendingRaf) {
        cb(virtualMs);
      }

      const ctx = {
        frame,
        totalFrames: config.totalFrames,
        fps: config.fps,
        durationSec: config.durationSec,
        progress,
        params: config.params,
      };
      for (const listener of frameListeners) {
        await listener(timeSec, ctx);
      }

      await flushPaint();
      if (errors.length > 0) throw new Error(errors[0]);
      return { frame, timeSec };
    },
    __dispose() {
      window.removeEventListener('error', onWindowError);
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
    },
  };

  Object.defineProperty(window, '__OMNIMUX_MOTION__', {
    value: Object.freeze(api),
    writable: false,
    configurable: false,
  });
})();
`
}
