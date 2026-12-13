export function detectInAppBrowser() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  if (/Zalo/i.test(ua)) return { isInApp: true, appName: 'Zalo' };
  if (/FBAN|FBAV|FB_IAB/i.test(ua)) return { isInApp: true, appName: 'Facebook' };
  if (/Messenger/i.test(ua)) return { isInApp: true, appName: 'Messenger' };
  if (/Instagram/i.test(ua)) return { isInApp: true, appName: 'Instagram' };
  if (/Line\//i.test(ua)) return { isInApp: true, appName: 'LINE' };
  return { isInApp: false, appName: '' };
}

export function isIosDevice() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
}

export function isStandalonePwa() {
  if (typeof window === 'undefined') return false;
  const displayStandalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone = window.navigator && window.navigator.standalone === true;
  return Boolean(displayStandalone || iosStandalone);
}

export function initPwaInstall({ onAvailabilityChange, canAutoReload } = {}) {
  let deferredPrompt = null;

  function notify() {
    if (typeof onAvailabilityChange === 'function') {
      onAvailabilityChange(getInstallMode());
    }
  }

  function getInstallMode() {
    if (isStandalonePwa()) return 'installed';
    if (deferredPrompt) return 'android-prompt';
    if (isIosDevice()) return 'ios-guide';
    return 'none';
  }

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    notify();
  });

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify();
  });

  async function promptAndroidInstall() {
    if (!deferredPrompt) return false;
    try {
      deferredPrompt.prompt();
      const choice = await deferredPrompt.userChoice;
      deferredPrompt = null;
      notify();
      return choice && choice.outcome === 'accepted';
    } catch {
      return false;
    }
  }

  if ('serviceWorker' in navigator) {
    const hadController = Boolean(navigator.serviceWorker.controller);
    let reloadingForUpdate = false;

    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloadingForUpdate) return;
      if (typeof canAutoReload === 'function' && !canAutoReload()) return;
      reloadingForUpdate = true;
      window.location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    });
  }

  return {
    getInstallMode,
    promptAndroidInstall,
    isIos: isIosDevice,
    isStandalone: isStandalonePwa
  };
}
