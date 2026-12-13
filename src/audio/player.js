import { getPlaylistPosition, savePlaylistPosition } from '../storage.js';
import { setMediaPlaybackState, updateMediaMetadata } from './mediaSession.js';

const BACKOFF_MS = [2000, 4000, 8000, 15000];
const INITIAL_LOAD_TIMEOUT_MS = 9000;
const RECOVERY_TIMEOUT_MS = 6000;
const STALL_TIMEOUT_MS = 10000;

const STATUS_LABELS = {
  idle: 'Sẵn sàng — bấm NGHE',
  connecting: 'Đang dò đài...',
  buffering: 'Đang nạp âm thanh...',
  playing: 'Đang phát',
  reconnecting: 'Mất mạng — đang tự nối lại...',
  paused: 'Đã dừng',
  error: 'Đài tạm gián đoạn — mời chọn đài khác'
};

export function createRadioPlayer({ audio, video = null, proxyBaseUrl = '', onStateChange, onTimeUpdate }) {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isIosSafari =
    /iPad|iPhone|iPod/i.test(ua) ||
    (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const preferNativeHls = Boolean(
    isIosSafari && audio && audio.canPlayType && audio.canPlayType('application/vnd.apple.mpegurl')
  );

  let activeMedia = audio;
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
  let lastMediaTime = -1;
  let wantPlaying = false;
  let status = 'idle';
  let loadGeneration = 0;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let loadWatchdog = null;
  let hlsNetworkRetryUsed = false;
  let hlsMediaRetryUsed = false;
  let hlsWatchdogRetryUsed = false;
  let forceVideoFallback = false;
  let suppressPauseSync = false;

  function ensureHlsLoaded() {
    if (preferNativeHls) return Promise.resolve(null);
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
  if (!preferNativeHls) {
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

  function clearWatchdog() {
    if (loadWatchdog !== null) {
      window.clearTimeout(loadWatchdog);
      loadWatchdog = null;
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

  function deactivateElement(el) {
    if (!el) return;
    try {
      el.pause();
      el.removeAttribute('src');
      el.load();
    } catch {
      // Ignore
    }
  }

  function switchActiveMedia(nextEl) {
    const target = nextEl || audio;
    if (target === activeMedia) return;
    suppressPauseSync = true;
    deactivateElement(activeMedia);
    activeMedia = target;
    lastMediaTime = -1;
    window.setTimeout(() => { suppressPauseSync = false; }, 0);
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
      savePlaylistPosition(currentStation.id, currentTrackIndex, activeMedia.currentTime || 0);
    }
  }

  function armWatchdog(gen, ms = INITIAL_LOAD_TIMEOUT_MS) {
    clearWatchdog();
    if (!wantPlaying || gen !== loadGeneration) return;
    loadWatchdog = window.setTimeout(() => {
      if (!wantPlaying || gen !== loadGeneration) return;
      if (hlsInstance && !hlsWatchdogRetryUsed) {
        hlsWatchdogRetryUsed = true;
        emit('reconnecting');
        try {
          hlsInstance.startLoad();
          armWatchdog(gen, RECOVERY_TIMEOUT_MS);
          return;
        } catch {
          // Fall through to failover
        }
      }
      destroyHls();
      handleFailure(gen);
    }, ms);
  }

  function attemptMediaPlay(gen) {
    if (gen !== loadGeneration || !wantPlaying) return;
    try {
      const promise = activeMedia.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch((err) => {
          if (gen !== loadGeneration) return;
          if (err && err.name === 'NotAllowedError') {
            clearWatchdog();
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
    clearWatchdog();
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
      forceVideoFallback = false;
      startCurrentSource(gen);
    }, delay);
  }

  function handleFailure(gen) {
    clearWatchdog();
    if (!wantPlaying || gen !== loadGeneration || !currentStation) return;

    if (currentMode === 'live') {
      const streams = currentStation.streams || [];
      if (streamIndex + 1 < streams.length) {
        streamIndex += 1;
        forceVideoFallback = false;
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
    clearWatchdog();
    lastMediaTime = -1;
    hlsWatchdogRetryUsed = false;
    emit('connecting');

    if (currentMode === 'playlist') {
      destroyHls();
      switchActiveMedia(audio);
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

      armWatchdog(gen, INITIAL_LOAD_TIMEOUT_MS);
      activeMedia.src = track.url;
      activeMedia.load();
      attemptMediaPlay(gen);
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
    const useHlsJs = stream.format === 'hls' && !preferNativeHls;
    const targetEl = useHlsJs && (stream.hasVideoTrack || forceVideoFallback) && video ? video : audio;
    switchActiveMedia(targetEl);

    if (useHlsJs) {
      try {
        const Hls = await ensureHlsLoaded();
        if (gen !== loadGeneration || !wantPlaying) return;

        if (Hls && Hls.isSupported()) {
          destroyHls();
          hlsNetworkRetryUsed = false;
          hlsMediaRetryUsed = false;
          const hls = new Hls({
            enableWorker: true,
            lowLatencyMode: false,
            liveSyncDurationCount: 2,
            liveMaxLatencyDurationCount: 6,
            maxBufferLength: 20,
            backBufferLength: 15,
            manifestLoadingTimeOut: 8000,
            levelLoadingTimeOut: 8000,
            fragLoadingTimeOut: 10000,
            nudgeMaxRetry: 5
          });
          hlsInstance = hls;

          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (gen !== loadGeneration || !wantPlaying) return;
            attemptMediaPlay(gen);
          });

          hls.on(Hls.Events.ERROR, (_, data) => {
            if (gen !== loadGeneration || !wantPlaying || !data) return;

            if (
              data.details === Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR &&
              activeMedia === audio &&
              video &&
              !forceVideoFallback
            ) {
              forceVideoFallback = true;
              destroyHls();
              startCurrentSource(gen);
              return;
            }

            if (!data.fatal) return;

            if (data.type === Hls.ErrorTypes.NETWORK_ERROR && !hlsNetworkRetryUsed) {
              hlsNetworkRetryUsed = true;
              emit('reconnecting');
              armWatchdog(gen, RECOVERY_TIMEOUT_MS);
              try {
                hls.startLoad();
                return;
              } catch {
                // Fall through to failover
              }
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !hlsMediaRetryUsed) {
              hlsMediaRetryUsed = true;
              armWatchdog(gen, RECOVERY_TIMEOUT_MS);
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

          armWatchdog(gen, INITIAL_LOAD_TIMEOUT_MS);
          hls.attachMedia(activeMedia);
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
    armWatchdog(gen, INITIAL_LOAD_TIMEOUT_MS);
    activeMedia.src = url;
    activeMedia.load();
    attemptMediaPlay(gen);
  }

  function loadStation(station, autoPlay = true) {
    if (!station) return;
    persistCurrentPlaylistTime();
    clearReconnectTimer();
    clearWatchdog();
    destroyHls();

    loadGeneration += 1;
    const gen = loadGeneration;

    currentStation = station;
    currentMode = station.mode === 'playlist' ? 'playlist' : 'live';
    streamIndex = 0;
    trackErrorCount = 0;
    reconnectAttempt = 0;
    lastSavedSec = -1;
    lastMediaTime = -1;
    forceVideoFallback = false;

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
      deactivateElement(audio);
      deactivateElement(video);
      activeMedia = audio;
      window.setTimeout(() => { suppressPauseSync = false; }, 0);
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
    forceVideoFallback = false;

    if (currentMode === 'playlist' && activeMedia.src) {
      emit('connecting');
      armWatchdog(gen, INITIAL_LOAD_TIMEOUT_MS);
      attemptMediaPlay(gen);
      return;
    }

    startCurrentSource(gen);
  }

  function pause() {
    persistCurrentPlaylistTime();
    clearReconnectTimer();
    clearWatchdog();
    loadGeneration += 1;
    wantPlaying = false;
    lastMediaTime = -1;
    suppressPauseSync = true;

    try {
      activeMedia.pause();
    } catch {
      // Ignore
    }

    // For live streams, detach source cleanly so mobile data doesn't keep buffering in background
    if (currentMode === 'live') {
      destroyHls();
      deactivateElement(activeMedia);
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

  function bindMediaEvents(el) {
    if (!el) return;

    el.addEventListener('loadedmetadata', () => {
      if (el !== activeMedia) return;
      if (currentMode === 'playlist' && pendingResumeTime > 5) {
        const dur = el.duration;
        if (!dur || !Number.isFinite(dur) || pendingResumeTime < dur - 10) {
          try {
            el.currentTime = pendingResumeTime;
          } catch {
            // Ignore seek errors before ready
          }
        }
        pendingResumeTime = 0;
      }
    });

    el.addEventListener('playing', () => {
      if (el !== activeMedia || !wantPlaying) return;
      clearWatchdog();
      reconnectAttempt = 0;
      trackErrorCount = 0;
      setMediaPlaybackState('playing');
      emit('playing');
    });

    el.addEventListener('waiting', () => {
      if (el !== activeMedia || !wantPlaying) return;
      if (el.readyState < 3) {
        emit('buffering');
        armWatchdog(loadGeneration, STALL_TIMEOUT_MS);
      }
    });

    el.addEventListener('pause', () => {
      if (el !== activeMedia) return;
      if (!suppressPauseSync && wantPlaying && !el.ended) {
        if (el.readyState >= 2 && (el.currentSrc || hlsInstance)) {
          clearWatchdog();
          wantPlaying = false;
          persistCurrentPlaylistTime();
          setMediaPlaybackState('paused');
          emit('paused');
        }
      }
    });

    el.addEventListener('ended', () => {
      if (el !== activeMedia) return;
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

    el.addEventListener('error', () => {
      if (el !== activeMedia || !wantPlaying) return;
      if (!el.getAttribute('src')) return;
      handleFailure(loadGeneration);
    });

    el.addEventListener('timeupdate', () => {
      if (el !== activeMedia) return;
      if (typeof onTimeUpdate === 'function') {
        onTimeUpdate();
      }
      const curTime = el.currentTime || 0;
      if (wantPlaying && !el.paused && curTime > 0 && curTime !== lastMediaTime) {
        lastMediaTime = curTime;
        clearWatchdog();
        reconnectAttempt = 0;
        trackErrorCount = 0;
        if (status !== 'playing') {
          setMediaPlaybackState('playing');
          emit('playing');
        }
      }
      if (currentMode === 'playlist' && currentStation && wantPlaying) {
        const sec = Math.floor(curTime);
        if (sec > 0 && Math.abs(sec - lastSavedSec) >= 5) {
          lastSavedSec = sec;
          savePlaylistPosition(currentStation.id, currentTrackIndex, sec);
        }
      }
    });
  }

  bindMediaEvents(audio);
  bindMediaEvents(video);

  window.addEventListener('offline', () => {
    if (wantPlaying) emit('reconnecting');
  });

  window.addEventListener('online', () => {
    if (wantPlaying && (status === 'reconnecting' || status === 'error' || status === 'buffering')) {
      clearReconnectTimer();
      clearWatchdog();
      reconnectAttempt = 0;
      streamIndex = 0;
      trackErrorCount = 0;
      forceVideoFallback = false;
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
