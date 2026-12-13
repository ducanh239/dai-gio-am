function getArtworkList() {
  try {
    const icon192 = new URL('./icons/icon-192.png', window.location.href).href;
    const icon512 = new URL('./icons/icon-512.png', window.location.href).href;
    return [
      { src: icon192, sizes: '192x192', type: 'image/png' },
      { src: icon512, sizes: '512x512', type: 'image/png' }
    ];
  } catch {
    return [];
  }
}

export function updateMediaMetadata(station, trackTitle = '') {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !station) return;
  if (typeof MediaMetadata === 'undefined') return;

  const artistParts = [station.frequency];
  if (trackTitle) {
    artistParts.push(trackTitle);
  } else if (station.region) {
    artistParts.push(station.region);
  }

  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: station.name,
      artist: artistParts.filter(Boolean).join(' • '),
      album: 'Đài Gió Ấm',
      artwork: getArtworkList()
    });
  } catch {
    // Ignore browsers with partial MediaMetadata support
  }
}

export function setMediaPlaybackState(state) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.playbackState = state;
  } catch {
    // Ignore
  }
}

export function bindMediaSessionHandlers({ onPlay, onPause, onStop, onPrev, onNext }) {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;

  const actions = [
    ['play', onPlay],
    ['pause', onPause],
    ['stop', onStop],
    ['previoustrack', onPrev],
    ['nexttrack', onNext]
  ];

  for (const [action, handler] of actions) {
    if (typeof handler !== 'function') continue;
    try {
      navigator.mediaSession.setActionHandler(action, handler);
    } catch {
      // Action not supported on this platform
    }
  }
}
