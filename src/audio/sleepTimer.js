export function createSleepTimer({ onTick, onExpire }) {
  let endAt = 0;
  let activeMinutes = 0;
  let intervalId = null;

  function clearTick() {
    if (intervalId !== null) {
      window.clearInterval(intervalId);
      intervalId = null;
    }
  }

  function getRemainingSeconds() {
    if (!endAt) return 0;
    const diffMs = endAt - Date.now();
    return diffMs > 0 ? Math.ceil(diffMs / 1000) : 0;
  }

  function checkExpiration() {
    if (!endAt) return false;
    if (Date.now() >= endAt) {
      endAt = 0;
      activeMinutes = 0;
      clearTick();
      if (typeof onExpire === 'function') onExpire();
      if (typeof onTick === 'function') onTick(0, 0);
      return true;
    }
    return false;
  }

  function setMinutes(minutes) {
    clearTick();
    if (!minutes || minutes <= 0) {
      endAt = 0;
      activeMinutes = 0;
      if (typeof onTick === 'function') onTick(0, 0);
      return;
    }

    activeMinutes = minutes;
    endAt = Date.now() + minutes * 60_000;

    if (typeof onTick === 'function') {
      onTick(getRemainingSeconds(), activeMinutes);
    }

    intervalId = window.setInterval(() => {
      if (!checkExpiration() && typeof onTick === 'function') {
        onTick(getRemainingSeconds(), activeMinutes);
      }
    }, 1000);
  }

  function destroy() {
    clearTick();
    endAt = 0;
    activeMinutes = 0;
  }

  return {
    setMinutes,
    getRemainingSeconds,
    getActiveMinutes: () => activeMinutes,
    checkExpiration,
    destroy
  };
}
