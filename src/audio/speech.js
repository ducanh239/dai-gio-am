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

    const utterance = new SpeechSynthesisUtterance(formatReadableChannel(station));
    utterance.lang = 'vi-VN';
    utterance.rate = 0.96;

    const voices = synth.getVoices ? synth.getVoices() : [];
    const viVoice = voices.find((v) => v.lang && v.lang.toLowerCase().startsWith('vi'));
    if (viVoice) {
      utterance.voice = viVoice;
    }

    synth.speak(utterance);
  } catch {
    // Never interrupt playback if TTS fails
  }
}
