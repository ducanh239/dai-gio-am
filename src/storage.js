const STORAGE_KEY = 'dai_gio_am_state_v1';

const DEFAULT_STATE = {
  lastStationId: null,
  lastBand: 'fm',
  favorites: null,
  night: false,
  fontSize: 'lg', // 'lg' | 'xl'
  voice: true,
  controlsLayout: 'row', // 'row' | 'stacked'
  playlistProgress: {}
};

export function loadPreferences() {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw);
    return {
      ...DEFAULT_STATE,
      ...parsed,
      playlistProgress: parsed && typeof parsed.playlistProgress === 'object' && parsed.playlistProgress
        ? parsed.playlistProgress
        : {}
    };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function savePreferences(partial) {
  try {
    const current = loadPreferences();
    const next = { ...current, ...partial };
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore quota / Safari private mode errors safely
  }
}

export function getPlaylistPosition(stationId) {
  const prefs = loadPreferences();
  const entry = prefs.playlistProgress[stationId];
  if (!entry || typeof entry !== 'object') {
    return { trackIndex: 0, currentTime: 0 };
  }
  return {
    trackIndex: Number.isInteger(entry.trackIndex) && entry.trackIndex >= 0 ? entry.trackIndex : 0,
    currentTime: typeof entry.currentTime === 'number' && entry.currentTime >= 0 ? entry.currentTime : 0
  };
}

export function savePlaylistPosition(stationId, trackIndex, currentTime) {
  const prefs = loadPreferences();
  const progress = { ...prefs.playlistProgress };
  progress[stationId] = {
    trackIndex: Math.max(0, trackIndex | 0),
    currentTime: Math.max(0, Math.floor(currentTime || 0))
  };
  savePreferences({ playlistProgress: progress });
}
