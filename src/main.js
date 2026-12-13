import { loadPreferences, savePreferences } from './storage.js';
import { createRadioPlayer } from './audio/player.js';
import { bindMediaSessionHandlers } from './audio/mediaSession.js';
import { createSleepTimer } from './audio/sleepTimer.js';
import { speakStation, tapFeedback } from './audio/speech.js';
import { detectInAppBrowser, initPwaInstall } from './pwa/install.js';

const BANDS = [
  { id: 'fm', label: 'FM' },
  { id: 'am', label: 'AM' },
  { id: 'ent', label: 'Giải trí' }
];

const ICONS = {
  playLg: `<svg width="30" height="30" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>`,
  stopLg: `<svg width="28" height="28" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2.5"/></svg>`,
  prevLg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 6h2.2v12H6zm3.5 6 8.5 6V6z"/></svg>`,
  nextLg: `<svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M6 18l8.5-6L6 6v12zM15.8 6v12H18V6h-2.2z"/></svg>`,
  starOn: `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>`,
  starOff: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2z"/></svg>`,
  warn: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>`,
  shareIos: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/></svg>`,
  plusSquare: `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="3"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>`,
  radio: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="13" rx="3"/><path d="M7 8l10-5"/><circle cx="8.5" cy="14.5" r="1.5"/><path d="M13 13h4M13 16.5h4"/></svg>`
};

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatTimerShort(seconds) {
  if (seconds <= 0) return 'Hẹn giờ';
  if (seconds < 60) return `Tắt ${seconds}g`;
  return `Tắt ${Math.ceil(seconds / 60)}p`;
}

async function init() {
  const appEl = document.getElementById('app');
  const audioEl = document.getElementById('radio-audio');
  const videoEl = document.getElementById('radio-video');
  const themeMeta = document.getElementById('meta-theme-color');

  let catalog;
  try {
    const res = await fetch('./stations.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    catalog = await res.json();
  } catch {
    appEl.innerHTML = `
      <div class="boot-loading">
        <p class="boot-title">Không tải được danh sách đài</p>
        <p class="boot-sub">Vui lòng kiểm tra kết nối mạng rồi tải lại trang.</p>
        <button type="button" id="retry-boot" class="tap-btn band-btn is-active" style="margin-top:16px;padding:12px 24px;">
          Thử tải lại
        </button>
      </div>
    `;
    document.getElementById('retry-boot')?.addEventListener('click', () => window.location.reload());
    return;
  }

  const stations = Array.isArray(catalog.stations) ? catalog.stations : [];
  if (!stations.length) return;

  const prefs = loadPreferences();
  const initialFavs = Array.isArray(prefs.favorites)
    ? new Set(prefs.favorites)
    : new Set(stations.filter((s) => s.defaultFavorite).map((s) => s.id));

  const savedStation = stations.find((s) => s.id === prefs.lastStationId) || stations[0];
  const inAppInfo = detectInAppBrowser();

  const appState = {
    stations,
    band: BANDS.some((b) => b.id === prefs.lastBand) ? prefs.lastBand : savedStation.band,
    stationId: savedStation.id,
    favorites: initialFavs,
    night: Boolean(prefs.night),
    fontSize: prefs.fontSize === 'xl' ? 'xl' : 'lg',
    voice: prefs.voice !== false,
    controlsLayout: prefs.controlsLayout === 'stacked' ? 'stacked' : 'row',
    playerStatus: 'paused',
    playerStatusText: 'Bấm NGHE để mở đài',
    loadPercent: 0,
    isLoading: false,
    playing: false,
    trackTitle: '',
    sleepRemainingSec: 0,
    timerModalOpen: false,
    iosGuideOpen: false,
    zaloDismissed: false,
    installMode: 'none',
    toastText: '',
    toastTimer: null,
    lastDialPos: getDialConfig(savedStation).needlePos
  };

  let sleepTimer = null;

  const player = createRadioPlayer({
    audio: audioEl,
    video: videoEl,
    proxyBaseUrl: catalog.proxyBaseUrl || '',
    onStateChange: (info) => {
      appState.playerStatus = info.status;
      appState.playerStatusText = info.statusText;
      appState.loadPercent = typeof info.loadPercent === 'number' ? info.loadPercent : 0;
      appState.isLoading = Boolean(info.isLoading);
      appState.playing = info.playing;
      appState.trackTitle = info.trackTitle || '';
      updateDynamicRegions();
    },
    onTimeUpdate: () => {
      if (sleepTimer) sleepTimer.checkExpiration();
    }
  });

  sleepTimer = createSleepTimer({
    onTick: (sec) => {
      appState.sleepRemainingSec = sec;
      updateTimerPill();
    },
    onExpire: () => {
      appState.sleepRemainingSec = 0;
      if (appState.playing) {
        player.pause();
        showToast('Đã hết giờ hẹn — đài tự động tắt');
      }
      updateDynamicRegions();
    }
  });

  const pwa = initPwaInstall({
    onAvailabilityChange: (mode) => {
      appState.installMode = mode;
      renderApp();
    },
    canAutoReload: () => !appState.playing
  });
  appState.installMode = pwa.getInstallMode();

  function getCurrentStation() {
    return appState.stations.find((s) => s.id === appState.stationId) || appState.stations[0];
  }

  function getVisibleStations(bandId = appState.band) {
    const inBand = appState.stations.filter((s) => s.band === bandId);
    return [
      ...inBand.filter((s) => appState.favorites.has(s.id)),
      ...inBand.filter((s) => !appState.favorites.has(s.id))
    ];
  }

  function applyBodyTheme() {
    document.body.className = `${appState.night ? 'm2-night' : 'm2-day'}${appState.fontSize === 'xl' ? ' scale-xl' : ''}`;
    if (themeMeta) {
      themeMeta.setAttribute('content', appState.night ? '#15110F' : '#2C221E');
    }
  }

  function showToast(message) {
    if (appState.toastTimer) window.clearTimeout(appState.toastTimer);
    appState.toastText = message;
    const toastEl = document.getElementById('toast-container');
    if (toastEl) {
      toastEl.innerHTML = `<div class="toast-pill">${escapeHtml(message)}</div>`;
      toastEl.classList.remove('hidden');
    }
    appState.toastTimer = window.setTimeout(() => {
      appState.toastText = '';
      const el = document.getElementById('toast-container');
      if (el) {
        el.innerHTML = '';
        el.classList.add('hidden');
      }
    }, 2600);
  }

  function selectStation(stationId, shouldPlay = true) {
    const station = appState.stations.find((s) => s.id === stationId);
    if (!station) return;

    appState.stationId = station.id;
    appState.band = station.band;
    savePreferences({ lastStationId: station.id, lastBand: station.band });

    player.loadStation(station, shouldPlay);
    if (shouldPlay) {
      speakStation(station, appState.voice);
    }
    renderApp();
  }

  function stepStation(delta, preferPlayingBand = false) {
    const current = getCurrentStation();
    const targetBand = preferPlayingBand && current ? current.band : appState.band;
    const list = getVisibleStations(targetBand);
    if (!list.length) return;
    const idx = list.findIndex((s) => s.id === appState.stationId);
    const nextIdx = idx === -1 ? 0 : (idx + delta + list.length) % list.length;
    selectStation(list[nextIdx].id, true);
  }

  function togglePlayback() {
    const st = getCurrentStation();
    const wasPlaying = appState.playing;
    player.togglePlay();
    if (!wasPlaying && st) {
      speakStation(st, appState.voice);
    }
  }

  bindMediaSessionHandlers({
    onPlay: () => {
      player.resume();
    },
    onPause: () => {
      player.pause();
    },
    onStop: () => {
      player.pause();
    },
    onPrev: () => {
      stepStation(-1, true);
    },
    onNext: () => {
      stepStation(1, true);
    }
  });

  function getDialConfig(station) {
    const pad = 6;
    const span = 100 - pad * 2;
    const freqText = String((station && station.frequency) || '');

    if (station && station.band === 'ent') {
      const entPad = 11;
      return {
        pad: entPad,
        ticksCount: 17,
        majorEvery: 4,
        labels: [
          { text: 'Bolero', pos: 11 },
          { text: 'Trữ tình', pos: 30.5 },
          { text: 'Cải lương', pos: 50 },
          { text: 'Truyện', pos: 69.5 },
          { text: 'Kinh Phật', pos: 89 }
        ],
        needlePos: Math.min(89, Math.max(11, Number(station.dialPos || 50)))
      };
    }

    const amMatch = freqText.match(/AM\s*(\d+(?:\.\d+)?)/i);
    if (amMatch) {
      const val = Number(amMatch[1]);
      const min = 500;
      const max = 1700;
      const rawPos = pad + ((val - min) / (max - min)) * span;
      return {
        pad,
        ticksCount: 25,
        majorEvery: 6,
        labels: [
          { text: '500', pos: 6 },
          { text: '800', pos: 28 },
          { text: '1100', pos: 50 },
          { text: '1400', pos: 72 },
          { text: '1700', pos: 94 }
        ],
        needlePos: Math.min(94, Math.max(6, Number(rawPos.toFixed(2))))
      };
    }

    const fmMatch = freqText.match(/FM\s*(\d+(?:\.\d+)?)/i);
    if (fmMatch || (station && station.band === 'fm')) {
      const val = fmMatch ? Number(fmMatch[1]) : 98;
      const min = 88;
      const max = 108;
      const rawPos = pad + ((val - min) / (max - min)) * span;
      return {
        pad,
        ticksCount: 21,
        majorEvery: 5,
        labels: [
          { text: '88', pos: 6 },
          { text: '93', pos: 28 },
          { text: '98', pos: 50 },
          { text: '103', pos: 72 },
          { text: '108', pos: 94 }
        ],
        needlePos: Math.min(94, Math.max(6, Number(rawPos.toFixed(2))))
      };
    }

    // Shortwave / International stations under AM tab
    const swPad = 8;
    return {
      pad: swPad,
      ticksCount: 17,
      majorEvery: 4,
      labels: [
        { text: 'SW 6', pos: 8 },
        { text: '9', pos: 29 },
        { text: '12', pos: 50 },
        { text: '15', pos: 71 },
        { text: '18 MHz', pos: 92 }
      ],
      needlePos: Math.min(92, Math.max(8, Number((station && station.dialPos) || 50)))
    };
  }

  function statusDotColor() {
    if (appState.playerStatus === 'playing') return 'var(--status-ok)';
    if (appState.isLoading || appState.playerStatus === 'reconnecting' || appState.playerStatus === 'tapToPlay') {
      return 'var(--status-warn)';
    }
    if (appState.playerStatus === 'error') return 'var(--status-err)';
    return 'var(--status-idle)';
  }

  function renderStatusPillContent() {
    if (appState.isLoading) {
      const pct = Math.min(100, Math.max(0, Number(appState.loadPercent || 0)));
      const circumference = 43.98;
      const offset = (circumference * (1 - pct / 100)).toFixed(2);
      return `
        <svg class="load-ring" viewBox="0 0 18 18" aria-hidden="true">
          <circle class="load-ring-bg" cx="9" cy="9" r="7" fill="none" stroke-width="2.4"></circle>
          <circle class="load-ring-fg" cx="9" cy="9" r="7" fill="none" stroke-width="2.4"
            stroke-dasharray="${circumference}" stroke-dashoffset="${offset}" stroke-linecap="round"></circle>
        </svg>
        <span>${escapeHtml(appState.playerStatusText)}</span>
      `;
    }
    const animating = appState.playerStatus === 'playing';
    return `
      <span class="eq-bars ${animating ? '' : 'eq-paused'}" aria-hidden="true">
        <span class="eq-bar"></span>
        <span class="eq-bar"></span>
        <span class="eq-bar"></span>
      </span>
      <span>${escapeHtml(appState.playerStatusText)}</span>
    `;
  }

  function renderTransportHtml() {
    const isPlaying = appState.playing;
    const stateClass = isPlaying ? 'is-stop' : 'is-play';

    if (appState.controlsLayout === 'stacked') {
      return `
        <div class="transport-stacked">
          <button type="button" id="btn-play-main" data-action="toggle-play"
            data-btn-state="${isPlaying ? 'stop' : 'play'}"
            class="tap-btn hw-power btn-power-wide ${stateClass}"
            aria-label="${isPlaying ? 'Dừng phát đài' : 'Bấm để nghe đài'}">
            ${isPlaying ? ICONS.stopLg : ICONS.playLg}
            <span>${isPlaying ? 'DỪNG PHÁT ĐÀI' : 'BẤM ĐỂ NGHE ĐÀI'}</span>
          </button>
          <div class="transport-stacked-sub">
            <button type="button" data-action="prev" class="tap-btn hw-key btn-side-wide" aria-label="Đài trước">
              ${ICONS.prevLg}
              <span>Đài trước</span>
            </button>
            <button type="button" data-action="next" class="tap-btn hw-key btn-side-wide" aria-label="Đài sau">
              <span>Đài sau</span>
              ${ICONS.nextLg}
            </button>
          </div>
        </div>
      `;
    }

    return `
      <div class="transport-row">
        <button type="button" data-action="prev" class="tap-btn hw-key btn-side" aria-label="Đài trước">
          ${ICONS.prevLg}
          <span class="btn-side-label">Trước</span>
        </button>
        <button type="button" id="btn-play-main" data-action="toggle-play"
          data-btn-state="${isPlaying ? 'stop' : 'play'}"
          class="tap-btn hw-power btn-power-circle ${stateClass}"
          aria-label="${isPlaying ? 'Dừng phát đài' : 'Bấm để nghe đài'}">
          ${isPlaying ? ICONS.stopLg : ICONS.playLg}
          <span class="btn-power-label">${isPlaying ? 'DỪNG' : 'NGHE'}</span>
        </button>
        <button type="button" data-action="next" class="tap-btn hw-key btn-side" aria-label="Đài sau">
          ${ICONS.nextLg}
          <span class="btn-side-label">Sau</span>
        </button>
      </div>
    `;
  }

  function updateTimerPill() {
    const pill = document.getElementById('util-timer-pill');
    if (!pill) return;
    pill.textContent = formatTimerShort(appState.sleepRemainingSec);
    pill.classList.toggle('is-active', appState.sleepRemainingSec > 0);
  }

  function updateDynamicRegions() {
    const st = getCurrentStation();
    const statusEl = document.getElementById('dial-status-pill');
    const progressWrap = document.getElementById('dial-progress-wrap');
    const progressFill = document.getElementById('dial-progress-fill');
    const subEl = document.getElementById('dial-sub-text');
    const playBtn = document.getElementById('btn-play-main');

    if (statusEl) {
      statusEl.style.color = statusDotColor();
      statusEl.innerHTML = renderStatusPillContent();
    }

    if (progressWrap && progressFill) {
      progressWrap.classList.toggle('is-visible', appState.isLoading);
      progressFill.style.width = `${Math.min(100, Math.max(0, Number(appState.loadPercent || 0)))}%`;
    }

    if (subEl) {
      subEl.textContent = appState.trackTitle || st.region || '';
    }

    if (playBtn) {
      const isPlaying = appState.playing;
      const nextBtnState = isPlaying ? 'stop' : 'play';
      playBtn.classList.toggle('is-stop', isPlaying);
      playBtn.classList.toggle('is-play', !isPlaying);
      playBtn.setAttribute('aria-label', isPlaying ? 'Dừng phát đài' : 'Bấm để nghe đài');
      if (playBtn.dataset.btnState !== nextBtnState) {
        playBtn.dataset.btnState = nextBtnState;
        if (appState.controlsLayout === 'stacked') {
          playBtn.innerHTML = `${isPlaying ? ICONS.stopLg : ICONS.playLg}<span>${isPlaying ? 'DỪNG PHÁT ĐÀI' : 'BẤM ĐỂ NGHE ĐÀI'}</span>`;
        } else {
          playBtn.innerHTML = `${isPlaying ? ICONS.stopLg : ICONS.playLg}<span class="btn-power-label">${isPlaying ? 'DỪNG' : 'NGHE'}</span>`;
        }
      }
    }

    updateTimerPill();
  }

  function renderStationCardsHtml(list) {
    return list.map((item, idx) => {
      const active = item.id === appState.stationId;
      const isFav = appState.favorites.has(item.id);
      const num = String(idx + 1).padStart(2, '0');
      return `
        <div class="station-card ${active ? 'is-active' : ''}">
          <button type="button" data-action="select-station" data-station="${escapeHtml(item.id)}"
            class="tap-btn station-select"
            aria-current="${active ? 'true' : 'false'}">
            <span class="preset-num">${num}</span>
            <span class="station-info">
              <span class="station-card-name" style="display:block;">${escapeHtml(item.name)}</span>
              <span class="station-card-meta">
                <span>${escapeHtml(item.frequency)}</span>
                ${item.mode === 'playlist' ? '<span class="mode-tag">Liên tục 24/7</span>' : ''}
                ${isFav ? '<span class="pin-tag">• Đã ghim</span>' : ''}
              </span>
            </span>
          </button>
          <button type="button" data-action="toggle-fav" data-station="${escapeHtml(item.id)}"
            class="tap-btn station-fav-btn ${isFav ? 'is-fav' : ''}"
            aria-label="${isFav ? 'Bỏ ghim' : 'Ghim'} đài ${escapeHtml(item.name)}"
            aria-pressed="${isFav}">
            ${isFav ? ICONS.starOn : ICONS.starOff}
          </button>
        </div>
      `;
    }).join('');
  }

  function updateBandAndListUi({ resetScroll = false } = {}) {
    appEl.querySelectorAll('.band-btn').forEach((btn) => {
      const active = btn.dataset.band === appState.band;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const listEl = appEl.querySelector('.station-list');
    if (!listEl) {
      renderApp();
      return;
    }
    const prevScrollTop = listEl.scrollTop;
    const list = getVisibleStations();
    listEl.innerHTML = `
      ${renderStationCardsHtml(list)}
      ${pwa.isIos() ? '<p class="ios-volume-hint">Chỉnh âm lượng to nhỏ bằng 2 nút bên sườn máy iPhone.</p>' : ''}
    `;
    listEl.scrollTop = resetScroll ? 0 : prevScrollTop;
  }

  function renderApp() {
    applyBodyTheme();

    const prevList = appEl.querySelector('.station-list');
    const prevScrollTop = prevList ? prevList.scrollTop : 0;

    const st = getCurrentStation();
    const list = getVisibleStations();
    const dial = getDialConfig(st);
    const showZalo = inAppInfo.isInApp && !appState.zaloDismissed;
    const dialSubtitle = appState.trackTitle || st.region || '';

    const installBtnHtml =
      appState.installMode === 'android-prompt'
        ? `<button type="button" data-action="install-pwa" class="tap-btn mini-chip mini-chip--accent">Cài đặt App</button>`
        : appState.installMode === 'ios-guide'
        ? `<button type="button" data-action="open-ios-guide" class="tap-btn mini-chip mini-chip--accent">Ghim iPhone</button>`
        : '';

    const layoutChipLabel = appState.controlsLayout === 'stacked' ? 'Nút: 2 tầng' : 'Nút: Hàng ngang';

    appEl.innerHTML = `
      <header class="radio-chassis">
        <div class="chassis-topbar">
          <div class="brand-mark">
            ${ICONS.radio}
            <h1 class="brand-title">Đài Gió Ấm</h1>
          </div>
          <div class="topbar-actions">
            ${installBtnHtml}
            <button type="button" data-action="toggle-layout" class="tap-btn mini-chip" aria-label="Đổi kiểu bố trí 3 nút điều khiển">
              ${layoutChipLabel}
            </button>
          </div>
        </div>

        ${showZalo ? `
          <div class="zalo-banner" role="alert">
            <span class="zalo-icon">${ICONS.warn}</span>
            <div class="zalo-copy">
              <p><strong>Đang mở trong ${escapeHtml(inAppInfo.appName)} — khóa màn hình sẽ tắt tiếng.</strong></p>
              <p>Bấm dấu <strong>⋮</strong> góc trên → chọn <strong>Mở bằng Safari / Chrome</strong> để nghe nền mượt.</p>
            </div>
            <button type="button" data-action="close-zalo" class="tap-btn zalo-close">Đóng</button>
          </div>
        ` : ''}

        <!-- Illuminated Retro LCD Dial -->
        <div class="dial-screen">
          <div class="dial-header">
            <span id="dial-status-pill" class="status-pill" style="color:${statusDotColor()};">
              ${renderStatusPillContent()}
            </span>
            <span class="freq-badge">${escapeHtml(st.frequency)}</span>
          </div>

          <h2 class="station-title">${escapeHtml(st.name)}</h2>
          <p id="dial-sub-text" class="station-sub">${escapeHtml(dialSubtitle)}</p>

          <div id="dial-progress-wrap" class="dial-progress-track ${appState.isLoading ? 'is-visible' : ''}" aria-hidden="true">
            <div id="dial-progress-fill" class="dial-progress-fill" style="width:${Math.min(100, Math.max(0, Number(appState.loadPercent || 0)))}%;"></div>
          </div>

          <div class="dial-scale" aria-hidden="true">
            ${dial.labels.map((lbl) => `<span class="dial-tick-label" style="left:${lbl.pos}%;">${escapeHtml(lbl.text)}</span>`).join('')}
            <div class="dial-ticks-stripe" style="left:${dial.pad}%; right:${dial.pad}%;">
              ${Array.from({ length: dial.ticksCount }).map((_, idx) => `<span class="${idx % dial.majorEvery === 0 ? 'is-major' : ''}"></span>`).join('')}
            </div>
            <div id="dial-needle" class="dial-needle" style="left: calc(${Number(appState.lastDialPos)}% - 1.5px);"></div>
          </div>
        </div>

        <!-- Enlarged, Widely Spaced 3 Multimedia Controls -->
        ${renderTransportHtml()}

        <!-- Recessed Groove Divider + 4 Core Utilities -->
        <div class="utility-groove">
          <button type="button" id="util-timer-pill" data-action="open-timer"
            class="tap-btn util-pill ${appState.sleepRemainingSec > 0 ? 'is-active' : ''}">
            ${formatTimerShort(appState.sleepRemainingSec)}
          </button>
          <button type="button" data-action="toggle-font"
            class="tap-btn util-pill ${appState.fontSize === 'xl' ? 'is-active' : ''}">
            ${appState.fontSize === 'xl' ? 'Rất to' : 'Chữ to'}
          </button>
          <button type="button" data-action="toggle-night"
            class="tap-btn util-pill ${appState.night ? 'is-active' : ''}">
            ${appState.night ? 'Ban ngày' : 'Ban đêm'}
          </button>
          <button type="button" data-action="toggle-voice"
            class="tap-btn util-pill ${appState.voice ? 'is-active' : ''}">
            Đọc tên
          </button>
        </div>
      </header>

      <!-- Band Selector -->
      <nav class="band-row" aria-label="Chọn băng tần">
        ${BANDS.map((b) => {
          const active = appState.band === b.id;
          return `
            <button type="button" data-action="band" data-band="${b.id}"
              class="tap-btn band-btn ${active ? 'is-active' : ''}"
              aria-pressed="${active}">
              <span class="band-led" aria-hidden="true"></span>
              <span>${b.label}</span>
            </button>
          `;
        }).join('')}
      </nav>

      <!-- Station List -->
      <main class="station-list" aria-label="Danh sách kênh radio">
        ${renderStationCardsHtml(list)}

        ${pwa.isIos() ? '<p class="ios-volume-hint">Chỉnh âm lượng to nhỏ bằng 2 nút bên sườn máy iPhone.</p>' : ''}
      </main>

      ${appState.timerModalOpen ? `
        <div class="modal-backdrop" data-action="backdrop-close">
          <div class="modal-sheet" role="dialog" aria-modal="true" aria-label="Hẹn giờ tự tắt khi ngủ">
            <div class="modal-header">
              <h3 class="modal-title">Hẹn giờ tự tắt khi ngủ</h3>
              <button type="button" data-action="close-timer" class="tap-btn modal-close">Đóng</button>
            </div>
            <div class="timer-grid">
              ${[15, 30, 60].map((min) => {
                const isSelected = sleepTimer.getActiveMinutes() === min && appState.sleepRemainingSec > 0;
                return `
                  <button type="button" data-action="set-timer" data-min="${min}"
                    class="tap-btn timer-opt ${isSelected ? 'is-active' : ''}">
                    ${min} phút
                  </button>
                `;
              }).join('')}
              <button type="button" data-action="set-timer" data-min="0" class="tap-btn timer-opt is-cancel">
                Tắt hẹn giờ
              </button>
            </div>
          </div>
        </div>
      ` : ''}

      ${appState.iosGuideOpen ? `
        <div class="modal-backdrop" data-action="backdrop-close">
          <div class="modal-sheet" role="dialog" aria-modal="true" aria-label="Đưa Radio ra Màn hình chính iPhone">
            <div class="modal-header">
              <h3 class="modal-title">Đưa ra Màn hình chính iPhone</h3>
              <button type="button" data-action="close-ios-guide" class="tap-btn modal-close">Đóng</button>
            </div>
            <div class="ios-steps">
              <div class="ios-step">
                <span class="ios-step-badge" style="background:#1D4ED8;">${ICONS.shareIos}</span>
                <div>
                  <p class="ios-step-title">Bước 1: Bấm nút Chia sẻ</p>
                  <p class="ios-step-desc">Biểu tượng ô vuông có mũi tên hướng lên ở mép dưới Safari.</p>
                </div>
              </div>
              <div class="ios-step">
                <span class="ios-step-badge" style="background:#15803D;">${ICONS.plusSquare}</span>
                <div>
                  <p class="ios-step-title">Bước 2: Chọn "Thêm vào MH chính"</p>
                  <p class="ios-step-desc">Sau đó bấm Thêm ở góc phải. Lần sau mở 1 chạm như ứng dụng thật.</p>
                </div>
              </div>
            </div>
          </div>
        </div>
      ` : ''}

      <div id="toast-container" class="toast-banner ${appState.toastText ? '' : 'hidden'}" aria-live="polite">
        ${appState.toastText ? `<div class="toast-pill">${escapeHtml(appState.toastText)}</div>` : ''}
      </div>
    `;

    const nextList = appEl.querySelector('.station-list');
    if (nextList && prevScrollTop > 0) {
      nextList.scrollTop = prevScrollTop;
    }

    const targetDialPos = dial.needlePos;
    if (targetDialPos !== appState.lastDialPos) {
      window.requestAnimationFrame(() => {
        const needle = document.getElementById('dial-needle');
        if (needle) {
          needle.style.left = `calc(${targetDialPos}% - 1.5px)`;
        }
        appState.lastDialPos = targetDialPos;
      });
    }
  }

  // Unified click handler
  appEl.addEventListener('click', async (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;

    const action = target.dataset.action;

    if (action === 'backdrop-close') {
      if (event.target === target) {
        appState.timerModalOpen = false;
        appState.iosGuideOpen = false;
        renderApp();
      }
      return;
    }

    tapFeedback();

    switch (action) {
      case 'band':
        appState.band = target.dataset.band;
        savePreferences({ lastBand: appState.band });
        updateBandAndListUi({ resetScroll: true });
        break;

      case 'select-station':
        selectStation(target.dataset.station, true);
        break;

      case 'toggle-play':
        togglePlayback();
        break;

      case 'prev':
        stepStation(-1);
        break;

      case 'next':
        stepStation(1);
        break;

      case 'toggle-fav': {
        const sid = target.dataset.station;
        if (appState.favorites.has(sid)) {
          appState.favorites.delete(sid);
          showToast('Đã bỏ ghim kênh');
        } else {
          appState.favorites.add(sid);
          showToast('Đã ghim lên đầu danh sách');
        }
        savePreferences({ favorites: Array.from(appState.favorites) });
        updateBandAndListUi({ resetScroll: false });
        break;
      }

      case 'open-timer':
        appState.timerModalOpen = true;
        renderApp();
        break;

      case 'close-timer':
        appState.timerModalOpen = false;
        renderApp();
        break;

      case 'set-timer': {
        const min = Number(target.dataset.min || 0);
        sleepTimer.setMinutes(min);
        appState.sleepRemainingSec = sleepTimer.getRemainingSeconds();
        appState.timerModalOpen = false;
        showToast(min > 0 ? `Sẽ tự tắt đài sau ${min} phút` : 'Đã tắt hẹn giờ ngủ');
        renderApp();
        break;
      }

      case 'toggle-font':
        appState.fontSize = appState.fontSize === 'xl' ? 'lg' : 'xl';
        savePreferences({ fontSize: appState.fontSize });
        showToast(appState.fontSize === 'xl' ? 'Cỡ chữ: Rất to' : 'Cỡ chữ: To');
        renderApp();
        break;

      case 'toggle-night':
        appState.night = !appState.night;
        savePreferences({ night: appState.night });
        renderApp();
        break;

      case 'toggle-voice':
        appState.voice = !appState.voice;
        savePreferences({ voice: appState.voice });
        showToast(appState.voice ? 'Đã bật đọc tên kênh' : 'Đã tắt đọc tên kênh');
        if (appState.voice) {
          speakStation(getCurrentStation(), true);
        }
        renderApp();
        break;

      case 'toggle-layout':
        appState.controlsLayout = appState.controlsLayout === 'stacked' ? 'row' : 'stacked';
        savePreferences({ controlsLayout: appState.controlsLayout });
        showToast(
          appState.controlsLayout === 'stacked'
            ? 'Đã chuyển kiểu 2 tầng siêu rộng'
            : 'Đã chuyển kiểu 3 nút hàng ngang'
        );
        renderApp();
        break;

      case 'install-pwa':
        await pwa.promptAndroidInstall();
        break;

      case 'open-ios-guide':
        appState.iosGuideOpen = true;
        renderApp();
        break;

      case 'close-ios-guide':
        appState.iosGuideOpen = false;
        renderApp();
        break;

      case 'close-zalo':
        appState.zaloDismissed = true;
        renderApp();
        break;

      default:
        break;
    }
  });

  // Load initial station metadata without autoplaying (respects iOS/Android autoplay policy)
  player.loadStation(savedStation, false);
  renderApp();
}

init();
