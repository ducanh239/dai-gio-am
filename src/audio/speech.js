let cachedViVoice = null;

function refreshVoices() {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    const voices = window.speechSynthesis.getVoices ? window.speechSynthesis.getVoices() : [];
    cachedViVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('vi')) || null;
  } catch {
    cachedViVoice = null;
  }
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  refreshVoices();
  try {
    if (typeof window.speechSynthesis.addEventListener === 'function') {
      window.speechSynthesis.addEventListener('voiceschanged', refreshVoices);
    } else {
      window.speechSynthesis.onvoiceschanged = refreshVoices;
    }
  } catch {
    // Ignore on browsers without voiceschanged listener support
  }
}

export function tapFeedback() {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(25);
    }
  } catch {
    // Ignore on unsupported browsers (iOS Safari)
  }
}

function formatReadableChannel(station) {
  return String(station.name || '')
    .replace(/\s*\((AM|FM)\)\s*/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function speakStation(station, enabled) {
  if (!enabled || !station) return;
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;

  try {
    const synth = window.speechSynthesis;
    synth.cancel();

    if (!cachedViVoice) {
      refreshVoices();
    }

    const utterance = new SpeechSynthesisUtterance(formatReadableChannel(station));
    utterance.lang = 'vi-VN';
    utterance.rate = 0.96;

    if (cachedViVoice) {
      utterance.voice = cachedViVoice;
    }

    synth.speak(utterance);
  } catch {
    // Never interrupt playback if TTS fails
  }
}
