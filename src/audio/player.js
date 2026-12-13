import { getPlaylistPosition, savePlaylistPosition } from '../storage.js';
import { setMediaPlaybackState, updateMediaMetadata } from './mediaSession.js';

const BACKOFF_MS = [2000, 4000, 8000, 15000];

const STATUS_LABELS = {
  idle: 'Sẵn sàng — bấm NGHE',
  connecting: 'Đang dò đài...',
  buffering: 'Đang nạp âm thanh...',
  playing: 'Đang phát',
  reconnecting: 'Mất mạng — đang tự nối lại...',
  paused: 'Đã dừng',
  error: 'Đài tạm gián đoạn — mời chọn đài khác'
};

export function createRadioPlayer({ audio, proxyBaseUrl = '', onStateChange, onTimeUpdate }) {
  const supportsNativeHls = Boolean(
    audio && audio.canPlayType && audio.canPlayType('application/vnd.apple.mpegurl')
  );

  let hlsLoadPromise = null;
  let hlsInstance = null;
  let currentStation = null;
  let currentMode = 'live';
  let currentTrackIndex = 0;
  let currentTrackTitle = '';
  let streamIndex = 0;
  let trackErrorCount = 0;
  let pendingResumeTime = 0;
  let lastSavedSec = -1;
  let wantPlaying = false;
  let status = 'idle';
  let loadGeneration = 0;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let hlsNetworkRetryUsed = false;
  let suppressPauseSync = false;

  function ensureHlsLoaded() {
    if (supportsNativeHls) return Promise.resolve(null);
    if (window.Hls) return Promise.resolve(window.Hls);
    if (hlsLoadPromise) return hlsLoadPromise;

    hlsLoadPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-hls-vendor="true"]');
      if (existing) {
        existing.addEventListener('load', () => resolve(window.Hls || null), { once: true });
        existing.addEventListener('error', () => reject(new Error('Failed to load hls.min.js')), { once: true });
        return;
      }

      const script = document.createElement('script');
      script.src = './vendor/hls.min.js';
      script.async = true;
      script.dataset.hlsVendor = 'true';
      script.onload = () => resolve(window.Hls || null);
      script.onerror = () => {
        hlsLoadPromise = null;
        reject(new Error('Failed to load hls.min.js'));
      };
      document.head.appendChild(script);
    });

    return hlsLoadPromise;
  }

  // Preload hls.min.js quietly on non-Safari devices so tap-to-play stays snappy
  if (!supportsNativeHls) {
    ensureHlsLoaded().catch(() => {});
  }

  function resolveUrl(stream) {
    if (!stream || !stream.url) return '';
    if (stream.needsProxy && proxyBaseUrl) {
      return `${proxyBaseUrl.replace(/\/$/, '')}/?url=${encodeURIComponent(stream.url)}`;
    }
    return stream.url;
  }

  function clearReconnectTimer() {
    if (reconnectTimer !== null) {
      window.clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function destroyHls() {
    if (hlsInstance) {
      try {
        hlsInstance.destroy();
      } catch {
        // Ignore cleanup errors
      }
      hlsInstance = null;
    }
  }

  function emit(nextStatus) {
    if (nextStatus) status = nextStatus;
    if (typeof onStateChange === 'function') {
      onStateChange({
        status,
        statusText: STATUS_LABELS[status] || STATUS_LABELS.idle,
        playing: wantPlaying && (status === 'playing' || status === 'connecting' || status === 'buffering' || status === 'reconnecting'),
        isActuallyPlaying: status === 'playing',
        station: currentStation,
        trackTitle: currentTrackTitle
      });
    }
  }

  function persistCurrentPlaylistTime() {
    if (currentStation && currentMode === 'playlist') {
      savePlaylistPosition(currentStation.id, currentTrackIndex, audio.currentTime || 0);
    }
  }

  function attemptAudioPlay(gen) {
    if (gen !== loadGeneration || !wantPlaying) return;
    try {
      const promise = audio.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch((err) => {
          if (gen !== loadGeneration) return;
          if (err && err.name === 'NotAllowedError') {
            wantPlaying = false;
            setMediaPlaybackState('paused');
            emit('paused');
            return;
          }
          if (err && err.name === 'AbortError') return;
          handleFailure(gen);
        });
      }
    } catch {
      if (gen === loadGeneration) handleFailure(gen);
    }
  }

  function scheduleReconnect(gen) {
    clearReconnectTimer();
    if (!wantPlaying || gen !== loadGeneration) return;
    const delay = BACKOFF_MS[Math.min(reconnectAttempt, BACKOFF_MS.length - 1)];
    reconnectAttempt += 1;
    emit('reconnecting');
    setMediaPlaybackState('paused');

    reconnectTimer = window.setTimeout(() => {
      if (!wantPlaying || gen !== loadGeneration) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        scheduleReconnect(gen);
        return;
      }
      streamIndex = 0;
      trackErrorCount = 0;
      startCurrentSource(gen);
    }, delay);
  }

  function handleFailure(gen) {
    if (!wantPlaying || gen !== loadGeneration || !currentStation) return;

    if (currentMode === 'live') {
      const streams = currentStation.streams || [];
      if (streamIndex + 1 < streams.length) {
        streamIndex += 1;
        startCurrentSource(gen);
        return;
      }
      scheduleReconnect(gen);
      return;
    }

    // Playlist mode: skip to next track up to tracks.length before entering backoff
    const tracks = currentStation.tracks || [];
    trackErrorCount += 1;
    if (tracks.length > 1 && trackErrorCount < tracks.length) {
      currentTrackIndex = (currentTrackIndex + 1) % tracks.length;
      pendingResumeTime = 0;
      savePlaylistPosition(currentStation.id, currentTrackIndex, 0);
      startCurrentSource(gen);
      return;
    }

    scheduleReconnect(gen);
  }

  async function startCurrentSource(gen) {
    if (!currentStation || gen !== loadGeneration) return;
    clearReconnectTimer();
    emit('connecting');

    if (currentMode === 'playlist') {
      destroyHls();
      const tracks = currentStation.tracks || [];
      if (!tracks.length) {
        wantPlaying = false;
        emit('error');
        return;
      }
      currentTrackIndex = ((currentTrackIndex % tracks.length) + tracks.length) % tracks.length;
      const track = tracks[currentTrackIndex];
      currentTrackTitle = track.title || '';
      updateMediaMetadata(currentStation, currentTrackTitle);
      emit('connecting');

      audio.src = track.url;
      audio.load();
      attemptAudioPlay(gen);
      return;
    }

    // Live radio mode
    currentTrackTitle = '';
    updateMediaMetadata(currentStation, '');
    const streams = currentStation.streams || [];
    const stream = streams[streamIndex];
    if (!stream) {
      wantPlaying = false;
      emit('error');
      return;
    }

    const url = resolveUrl(stream);
    const useHlsJs = stream.format === 'hls' && !supportsNativeHls;

    if (useHlsJs) {
      try {
        const Hls = await ensureHlsLoaded();
        if (gen !== loadGeneration || !wantPlaying) return;

        if (Hls && Hls.isSupported()) {
          destroyHls();
          hlsNetworkRetryUsed = false;
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 30,
            maxBufferLength: 30
          });
          hlsInstance = hls;

          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (gen !== loadGeneration || !wantPlaying) return;
            attemptAudioPlay(gen);
          });

          hls.on(Hls.Events.ERROR, (_, data) => {
            if (gen !== loadGeneration || !wantPlaying || !data || !data.fatal) return;
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !hlsNetworkRetryUsed) {
              hlsNetworkRetryUsed = true;
              emit('reconnecting');
              try {
                hls.startLoad();
                return;
              } catch {
                // Fall through to failover
              }
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              try {
                hls.recoverMediaError();
                return;
              } catch {
                // Fall through to failover
              }
            }
            destroyHls();
            handleFailure(gen);
          });

          hls.attachMedia(audio);
          hls.loadSource(url);
          return;
        }
      } catch {
        if (gen !== loadGeneration || !wantPlaying) return;
        handleFailure(gen);
        return;
      }
    }

    // Native HLS (iOS Safari) or standard MP3/AAC stream
    destroyHls();
    audio.src = url;
    audio.load();
    attemptAudioPlay(gen);
  }

  function loadStation(station, autoPlay = true) {
    if (!station) return;
    persistCurrentPlaylistTime();
    clearReconnectTimer();
    destroyHls();

    loadGeneration += 1;
    const gen = loadGeneration;

    currentStation = station;
    currentMode = station.mode === 'playlist' ? 'playlist' : 'live';
    streamIndex = 0;
    trackErrorCount = 0;
    reconnectAttempt = 0;
    lastSavedSec = -1;

    if (currentMode === 'playlist') {
      const saved = getPlaylistPosition(station.id);
      const tracks = station.tracks || [];
      currentTrackIndex = tracks.length ? saved.trackIndex % tracks.length : 0;
      pendingResumeTime = saved.currentTime || 0;
      currentTrackTitle = tracks[currentTrackIndex] ? tracks[currentTrackIndex].title : '';
    } else {
      currentTrackIndex = 0;
      pendingResumeTime = 0;
      currentTrackTitle = '';
    }

    updateMediaMetadata(currentStation, currentTrackTitle);

    if (!autoPlay) {
      wantPlaying = false;
      suppressPauseSync = true;
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // Ignore
      } finally {
        window.setTimeout(() => { suppressPauseSync = false; }, 0);
      }
      setMediaPlaybackState('paused');
      emit('idle');
      return;
    }

    wantPlaying = true;
    startCurrentSource(gen);
  }

  function resume() {
    if (!currentStation) return;
    if (wantPlaying && (status === 'playing' || status === 'connecting' || status === 'buffering')) return;

    loadGeneration += 1;
    const gen = loadGeneration;
    wantPlaying = true;
    reconnectAttempt = 0;
    streamIndex = 0;
    trackErrorCount = 0;

    if (currentMode === 'playlist' && audio.src) {
      // Resume already-loaded track cleanly
      emit('connecting');
      attemptAudioPlay(gen);
      return;
    }

    startCurrentSource(gen);
  }

  function pause() {
    persistCurrentPlaylistTime();
    clearReconnectTimer();
    loadGeneration += 1;
    wantPlaying = false;
    suppressPauseSync = true;

    try {
      audio.pause();
    } catch {
      // Ignore
    }

    // For live streams, detach source cleanly so mobile data doesn't keep buffering in background
    if (currentMode === 'live') {
      destroyHls();
      try {
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // Ignore
      }
    }

    window.setTimeout(() => { suppressPauseSync = false; }, 0);
    setMediaPlaybackState('paused');
    emit('paused');
  }

  function togglePlay() {
    if (wantPlaying) {
      pause();
    } else {
      resume();
    }
  }

  // Audio element events
  audio.addEventListener('loadedmetadata', () => {
    if (currentMode === 'playlist' && pendingResumeTime > 5) {
      const dur = audio.duration;
      if (!dur || !Number.isFinite(dur) || pendingResumeTime < dur - 10) {
        try {
          audio.currentTime = pendingResumeTime;
        } catch {
          // Ignore seek errors before ready
        }
      }
      pendingResumeTime = 0;
    }
  });

  audio.addEventListener('playing', () => {
    reconnectAttempt = 0;
    trackErrorCount = 0;
    setMediaPlaybackState('playing');
    emit('playing');
  });

  audio.addEventListener('waiting', () => {
    if (wantPlaying) emit('buffering');
  });

  audio.addEventListener('stalled', () => {
    if (wantPlaying && status === 'playing') {
      emit('buffering');
    }
  });

  audio.addEventListener('pause', () => {
    // External pause (e.g., phone call, unplugging headphones, or OS lockscreen pause)
    if (!suppressPauseSync && wantPlaying && !audio.ended) {
      if (audio.readyState >= 2 && (audio.currentSrc || hlsInstance)) {
        wantPlaying = false;
        persistCurrentPlaylistTime();
        setMediaPlaybackState('paused');
        emit('paused');
      }
    }
  });

  audio.addEventListener('ended', () => {
    if (currentMode === 'playlist' && currentStation && wantPlaying) {
      const tracks = currentStation.tracks || [];
      if (!tracks.length) return;
      currentTrackIndex = (currentTrackIndex + 1) % tracks.length;
      pendingResumeTime = 0;
      savePlaylistPosition(currentStation.id, currentTrackIndex, 0);
      loadGeneration += 1;
      startCurrentSource(loadGeneration);
    } else if (wantPlaying) {
      handleFailure(loadGeneration);
    }
  });

  audio.addEventListener('error', () => {
    if (!wantPlaying) return;
    // Ignore errors triggered intentionally by clearing src on pause
    if (!audio.getAttribute('src')) return;
    handleFailure(loadGeneration);
  });

  audio.addEventListener('timeupdate', () => {
    if (typeof onTimeUpdate === 'function') {
      onTimeUpdate();
    }
    if (currentMode === 'playlist' && currentStation && wantPlaying) {
      const sec = Math.floor(audio.currentTime || 0);
      if (sec > 0 && Math.abs(sec - lastSavedSec) >= 5) {
        lastSavedSec = sec;
        savePlaylistPosition(currentStation.id, currentTrackIndex, sec);
      }
    }
  });

  window.addEventListener('offline', () => {
    if (wantPlaying) emit('reconnecting');
  });

  window.addEventListener('online', () => {
    if (wantPlaying && (status === 'reconnecting' || status === 'error')) {
      clearReconnectTimer();
      reconnectAttempt = 0;
      streamIndex = 0;
      trackErrorCount = 0;
      loadGeneration += 1;
      startCurrentSource(loadGeneration);
    }
  });

  return {
    loadStation,
    resume,
    pause,
    togglePlay,
    getState: () => ({
      status,
      statusText: STATUS_LABELS[status] || STATUS_LABELS.idle,
      playing: wantPlaying,
      station: currentStation,
      trackTitle: currentTrackTitle
    })
  };
}
