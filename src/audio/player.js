import { getPlaylistPosition, savePlaylistPosition } from '../storage.js';
import { setMediaPlaybackState, updateMediaMetadata } from './mediaSession.js';

const BACKOFF_MS = [2000, 4000, 8000, 15000];
const STALL_FREEZE_MS = 8000;
const MAX_LOAD_WAIT_MS = 18000;
const STALL_CHECK_INTERVAL_MS = 500;

const STATUS_LABELS = {
  idle: 'Sẵn sàng — bấm NGHE',
  connecting: 'Đang nạp 0%',
  buffering: 'Đang nạp 0%',
  reloading: 'Đang tải lại 0%',
  playing: 'Đang phát',
  reconnecting: 'Mất mạng — đang tự nối lại...',
  tapToPlay: 'Bấm NGHE thêm 1 lần',
  paused: 'Đã dừng',
  error: 'Đài tạm gián đoạn — mời chọn đài khác'
};

function isLoadingStatus(st) {
  return st === 'connecting' || st === 'buffering' || st === 'reloading';
}

function getBufferedPercent(el) {
  if (!el) return 15;
  let aheadSec = 0;
  try {
    const t = el.currentTime || 0;
    const b = el.buffered;
    for (let i = 0; i < b.length; i += 1) {
      if (t >= b.start(i) - 0.5 && t <= b.end(i)) {
        aheadSec = Math.max(aheadSec, b.end(i) - t);
      }
    }
    if (aheadSec === 0 && b.length > 0) {
      aheadSec = Math.max(0, b.end(b.length - 1) - t);
    }
  } catch {
    aheadSec = 0;
  }
  const targetSec = 3.0;
  let pct = 35 + Math.round(Math.min(1, aheadSec / targetSec) * 53);
  if (el.readyState >= 3) pct = Math.max(pct, 90);
  else if (el.readyState >= 2) pct = Math.max(pct, 75);
  return Math.min(94, Math.max(15, pct));
}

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
  let usingFallbackPlaylist = false;
  let currentTrackIndex = 0;
  let currentTrackTitle = '';
  let streamIndex = 0;
  let trackErrorCount = 0;
  let pendingResumeTime = 0;
  let lastSavedSec = -1;
  let lastMediaTime = -1;
  let wantPlaying = false;
  let status = 'idle';
  let loadPercent = 0;
  let lastProgressAt = 0;
  let loadStartedAt = 0;
  let stallMonitorId = null;
  let sameStreamReloaded = false;
  let loadGeneration = 0;
  let reconnectTimer = null;
  let reconnectAttempt = 0;
  let hlsNetworkRetryUsed = false;
  let hlsMediaRetryUsed = false;
  let forceVideoFallback = false;
  let suppressPauseUntil = 0;

  function suppressPauseFor(ms = 450) {
    suppressPauseUntil = Math.max(suppressPauseUntil, Date.now() + ms);
  }

  function getActiveTracks() {
    if (!currentStation) return [];
    const list = usingFallbackPlaylist ? currentStation.fallbackTracks : currentStation.tracks;
    return Array.isArray(list) ? list : [];
  }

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

  function stopStallMonitor() {
    if (stallMonitorId !== null) {
      window.clearInterval(stallMonitorId);
      stallMonitorId = null;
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
    suppressPauseFor(450);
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
    deactivateElement(activeMedia);
    activeMedia = target;
    lastMediaTime = -1;
  }

  function formatStatusText(st) {
    if (st === 'connecting' || st === 'buffering') {
      return `Đang nạp ${loadPercent}%`;
    }
    if (st === 'reloading') {
      return `Đang tải lại ${loadPercent}%`;
    }
    return STATUS_LABELS[st] || STATUS_LABELS.idle;
  }

  function emit(nextStatus) {
    if (nextStatus) status = nextStatus;
    if (typeof onStateChange === 'function') {
      onStateChange({
        status,
        statusText: formatStatusText(status),
        loadPercent,
        isLoading: isLoadingStatus(status),
        playing: wantPlaying && (isLoadingStatus(status) || status === 'playing' || status === 'reconnecting'),
        isActuallyPlaying: status === 'playing',
        station: currentStation,
        trackTitle: currentTrackTitle
      });
    }
  }

  function setLoadProgress(pct, nextStatus = null) {
    const clamped = Math.min(99, Math.max(0, Math.round(pct)));
    const targetStatus = nextStatus || status;
    const statusChanged = targetStatus !== status;
    const grew = clamped > loadPercent;
    if (grew) {
      loadPercent = clamped;
      lastProgressAt = Date.now();
    }
    if (statusChanged || grew) {
      emit(targetStatus);
    }
  }

  function persistCurrentPlaylistTime() {
    if (currentStation && currentMode === 'playlist') {
      savePlaylistPosition(currentStation.id, currentTrackIndex, activeMedia.currentTime || 0);
    }
  }

  function startStallMonitor(gen) {
    stopStallMonitor();
    if (!wantPlaying || gen !== loadGeneration) return;
    stallMonitorId = window.setInterval(() => {
      if (!wantPlaying || gen !== loadGeneration) {
        stopStallMonitor();
        return;
      }
      const now = Date.now();
      if (now - lastProgressAt >= STALL_FREEZE_MS || now - loadStartedAt >= MAX_LOAD_WAIT_MS) {
        stopStallMonitor();
        if (!sameStreamReloaded) {
          sameStreamReloaded = true;
          destroyHls();
          deactivateElement(activeMedia);
          startCurrentSource(gen, { isReload: true });
          return;
        }
        sameStreamReloaded = false;
        destroyHls();
        handleFailure(gen);
      }
    }, STALL_CHECK_INTERVAL_MS);
  }

  function attemptMediaPlay(gen) {
    if (gen !== loadGeneration || !wantPlaying) return;
    try {
      const promise = activeMedia.play();
      if (promise && typeof promise.catch === 'function') {
        promise.catch((err) => {
          if (gen !== loadGeneration) return;
          if (err && err.name === 'NotAllowedError') {
            stopStallMonitor();
            loadPercent = 0;
            wantPlaying = false;
            setMediaPlaybackState('paused');
            emit('tapToPlay');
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
    stopStallMonitor();
    if (!wantPlaying || gen !== loadGeneration) return;
    const delay = BACKOFF_MS[Math.min(reconnectAttempt, BACKOFF_MS.length - 1)];
    reconnectAttempt += 1;
    loadPercent = 0;
    emit('reconnecting');
    setMediaPlaybackState('paused');

    reconnectTimer = window.setTimeout(() => {
      if (!wantPlaying || gen !== loadGeneration) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        scheduleReconnect(gen);
        return;
      }
      currentMode = currentStation && currentStation.mode === 'playlist' ? 'playlist' : 'live';
      usingFallbackPlaylist = false;
      streamIndex = 0;
      trackErrorCount = 0;
      sameStreamReloaded = false;
      forceVideoFallback = false;
      startCurrentSource(gen);
    }, delay);
  }

  function handleFailure(gen) {
    stopStallMonitor();
    if (!wantPlaying || gen !== loadGeneration || !currentStation) return;

    if (currentMode === 'live') {
      const streams = currentStation.streams || [];
      if (streamIndex + 1 < streams.length) {
        streamIndex += 1;
        sameStreamReloaded = false;
        forceVideoFallback = false;
        startCurrentSource(gen);
        return;
      }
      const fallback = currentStation.fallbackTracks;
      if (Array.isArray(fallback) && fallback.length > 0 && !usingFallbackPlaylist) {
        usingFallbackPlaylist = true;
        currentMode = 'playlist';
        const saved = getPlaylistPosition(currentStation.id);
        currentTrackIndex = saved.trackIndex % fallback.length;
        pendingResumeTime = saved.currentTime || 0;
        trackErrorCount = 0;
        sameStreamReloaded = false;
        startCurrentSource(gen);
        return;
      }
      scheduleReconnect(gen);
      return;
    }

    // Playlist mode (or fallbackTracks): skip to next track before entering backoff
    const tracks = getActiveTracks();
    trackErrorCount += 1;
    if (tracks.length > 1 && trackErrorCount < tracks.length) {
      currentTrackIndex = (currentTrackIndex + 1) % tracks.length;
      pendingResumeTime = 0;
      sameStreamReloaded = false;
      savePlaylistPosition(currentStation.id, currentTrackIndex, 0);
      startCurrentSource(gen);
      return;
    }

    scheduleReconnect(gen);
  }

  async function startCurrentSource(gen, { isReload = false } = {}) {
    if (!currentStation || gen !== loadGeneration) return;
    clearReconnectTimer();
    stopStallMonitor();
    lastMediaTime = -1;
    loadPercent = 10;
    lastProgressAt = Date.now();
    loadStartedAt = Date.now();
    if (!isReload) {
      sameStreamReloaded = false;
    }

    const loadingState = isReload ? 'reloading' : 'connecting';
    emit(loadingState);
    startStallMonitor(gen);

    if (currentMode === 'playlist') {
      destroyHls();
      switchActiveMedia(audio);
      const tracks = getActiveTracks();
      if (!tracks.length) {
        stopStallMonitor();
        wantPlaying = false;
        emit('error');
        return;
      }
      currentTrackIndex = ((currentTrackIndex % tracks.length) + tracks.length) % tracks.length;
      const track = tracks[currentTrackIndex];
      currentTrackTitle = track.title || '';
      updateMediaMetadata(currentStation, currentTrackTitle);
      setLoadProgress(15);

      suppressPauseFor(450);
      activeMedia.src = track.url;
      activeMedia.load();
      attemptMediaPlay(gen);
      return;
    }

    // Live radio mode — always start on <audio> so Android Chrome keeps playing when screen locks;
    // falls back to hidden <video> automatically only if BUFFER_ADD_CODEC_ERROR occurs.
    currentTrackTitle = '';
    updateMediaMetadata(currentStation, '');
    const streams = currentStation.streams || [];
    const stream = streams[streamIndex];
    if (!stream) {
      stopStallMonitor();
      wantPlaying = false;
      emit('error');
      return;
    }

    const url = resolveUrl(stream);
    const useHlsJs = stream.format === 'hls' && !preferNativeHls;
    const targetEl = useHlsJs && forceVideoFallback && video ? video : audio;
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

          hls.on(Hls.Events.MANIFEST_LOADING, () => {
            if (gen === loadGeneration && wantPlaying && isLoadingStatus(status)) {
              setLoadProgress(15);
            }
          });

          hls.on(Hls.Events.MANIFEST_PARSED, () => {
            if (gen !== loadGeneration || !wantPlaying) return;
            if (isLoadingStatus(status)) setLoadProgress(32);
            attemptMediaPlay(gen);
          });

          hls.on(Hls.Events.LEVEL_LOADED, () => {
            if (gen === loadGeneration && wantPlaying && isLoadingStatus(status)) {
              setLoadProgress(48);
            }
          });

          hls.on(Hls.Events.FRAG_LOADING, () => {
            if (gen === loadGeneration && wantPlaying && isLoadingStatus(status)) {
              setLoadProgress(56);
            }
          });

          hls.on(Hls.Events.FRAG_LOAD_PROGRESS, (_, data) => {
            if (gen !== loadGeneration || !wantPlaying || !isLoadingStatus(status)) return;
            const stats = data && data.stats;
            if (stats && stats.total > 0) {
              const ratio = Math.min(1, stats.loaded / stats.total);
              setLoadProgress(56 + Math.round(ratio * 26));
            } else if (stats && stats.loaded > 0) {
              setLoadProgress(Math.min(80, Math.max(loadPercent + 2, 60)));
            }
          });

          hls.on(Hls.Events.FRAG_LOADED, () => {
            if (gen === loadGeneration && wantPlaying && isLoadingStatus(status)) {
              setLoadProgress(85);
            }
          });

          hls.on(Hls.Events.FRAG_BUFFERED, () => {
            if (gen === loadGeneration && wantPlaying && isLoadingStatus(status)) {
              setLoadProgress(94);
            }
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
              loadPercent = 10;
              lastProgressAt = Date.now();
              loadStartedAt = Date.now();
              emit('reloading');
              startStallMonitor(gen);
              try {
                hls.startLoad();
                return;
              } catch {
                // Fall through to failover
              }
            }
            if (data.type === Hls.ErrorTypes.MEDIA_ERROR && !hlsMediaRetryUsed) {
              hlsMediaRetryUsed = true;
              lastProgressAt = Date.now();
              startStallMonitor(gen);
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
    setLoadProgress(15);
    suppressPauseFor(450);
    activeMedia.src = url;
    activeMedia.load();
    attemptMediaPlay(gen);
  }

  function loadStation(station, autoPlay = true) {
    if (!station) return;
    persistCurrentPlaylistTime();
    clearReconnectTimer();
    stopStallMonitor();
    destroyHls();

    loadGeneration += 1;
    const gen = loadGeneration;

    currentStation = station;
    currentMode = station.mode === 'playlist' ? 'playlist' : 'live';
    usingFallbackPlaylist = false;
    streamIndex = 0;
    trackErrorCount = 0;
    reconnectAttempt = 0;
    lastSavedSec = -1;
    lastMediaTime = -1;
    loadPercent = 0;
    sameStreamReloaded = false;
    forceVideoFallback = false;

    if (currentMode === 'playlist') {
      const saved = getPlaylistPosition(station.id);
      const tracks = getActiveTracks();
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
      deactivateElement(audio);
      deactivateElement(video);
      activeMedia = audio;
      setMediaPlaybackState('paused');
      emit('idle');
      return;
    }

    wantPlaying = true;
    startCurrentSource(gen);
  }

  function resume() {
    if (!currentStation) return;
    if (wantPlaying && (status === 'playing' || isLoadingStatus(status))) return;

    loadGeneration += 1;
    const gen = loadGeneration;
    wantPlaying = true;
    reconnectAttempt = 0;
    streamIndex = 0;
    trackErrorCount = 0;
    sameStreamReloaded = false;
    forceVideoFallback = false;
    usingFallbackPlaylist = false;
    currentMode = currentStation.mode === 'playlist' ? 'playlist' : 'live';

    if (currentMode === 'playlist' && activeMedia.src) {
      loadPercent = getBufferedPercent(activeMedia);
      lastProgressAt = Date.now();
      loadStartedAt = Date.now();
      emit('connecting');
      startStallMonitor(gen);
      attemptMediaPlay(gen);
      return;
    }

    startCurrentSource(gen);
  }

  function pause() {
    persistCurrentPlaylistTime();
    clearReconnectTimer();
    stopStallMonitor();
    loadGeneration += 1;
    wantPlaying = false;
    lastMediaTime = -1;
    loadPercent = 0;
    sameStreamReloaded = false;
    suppressPauseFor(450);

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

    el.addEventListener('loadstart', () => {
      if (el !== activeMedia || !wantPlaying || !isLoadingStatus(status)) return;
      setLoadProgress(15);
    });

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
      if (wantPlaying && isLoadingStatus(status)) {
        setLoadProgress(42);
      }
    });

    el.addEventListener('loadeddata', () => {
      if (el !== activeMedia || !wantPlaying || !isLoadingStatus(status)) return;
      setLoadProgress(72);
    });

    el.addEventListener('progress', () => {
      if (el !== activeMedia || !wantPlaying || !isLoadingStatus(status)) return;
      setLoadProgress(getBufferedPercent(el));
    });

    el.addEventListener('canplay', () => {
      if (el !== activeMedia || !wantPlaying || !isLoadingStatus(status)) return;
      setLoadProgress(92);
    });

    el.addEventListener('canplaythrough', () => {
      if (el !== activeMedia || !wantPlaying || !isLoadingStatus(status)) return;
      setLoadProgress(96);
    });

    el.addEventListener('playing', () => {
      if (el !== activeMedia || !wantPlaying) return;
      stopStallMonitor();
      loadPercent = 100;
      sameStreamReloaded = false;
      reconnectAttempt = 0;
      trackErrorCount = 0;
      setMediaPlaybackState('playing');
      emit('playing');
    });

    el.addEventListener('waiting', () => {
      if (el !== activeMedia || !wantPlaying) return;
      if (el.readyState < 3) {
        loadPercent = Math.min(getBufferedPercent(el), 55);
        lastProgressAt = Date.now();
        loadStartedAt = Date.now();
        emit(status === 'reloading' ? 'reloading' : 'buffering');
        startStallMonitor(loadGeneration);
      }
    });

    el.addEventListener('pause', () => {
      if (el !== activeMedia) return;
      if (Date.now() < suppressPauseUntil) return;
      if (wantPlaying && !el.ended) {
        if (el.readyState >= 2 && (el.currentSrc || hlsInstance)) {
          stopStallMonitor();
          wantPlaying = false;
          loadPercent = 0;
          persistCurrentPlaylistTime();
          setMediaPlaybackState('paused');
          emit('paused');
        }
      }
    });

    el.addEventListener('ended', () => {
      if (el !== activeMedia) return;
      if (currentMode === 'playlist' && currentStation && wantPlaying) {
        const tracks = getActiveTracks();
        if (!tracks.length) return;
        currentTrackIndex = (currentTrackIndex + 1) % tracks.length;
        pendingResumeTime = 0;
        sameStreamReloaded = false;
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
        stopStallMonitor();
        sameStreamReloaded = false;
        reconnectAttempt = 0;
        trackErrorCount = 0;
        if (status !== 'playing') {
          loadPercent = 100;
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
    if (wantPlaying) {
      stopStallMonitor();
      emit('reconnecting');
    }
  });

  window.addEventListener('online', () => {
    if (wantPlaying && (status === 'reconnecting' || status === 'error' || isLoadingStatus(status))) {
      clearReconnectTimer();
      stopStallMonitor();
      reconnectAttempt = 0;
      streamIndex = 0;
      trackErrorCount = 0;
      sameStreamReloaded = false;
      forceVideoFallback = false;
      usingFallbackPlaylist = false;
      currentMode = currentStation && currentStation.mode === 'playlist' ? 'playlist' : 'live';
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
      statusText: formatStatusText(status),
      loadPercent,
      isLoading: isLoadingStatus(status),
      playing: wantPlaying,
      station: currentStation,
      trackTitle: currentTrackTitle
    })
  };
}
