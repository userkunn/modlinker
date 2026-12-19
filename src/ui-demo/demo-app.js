/**
 * リキッドグラス 2ペイン UI コントローラ（Pearl Mint ライトモード壁紙デフォルト + オーロラ切替版）。
 *
 * - デフォルト背景: macOS インスパイアのパールホワイト＆ミントエメラルド／グレイシャースカイブルーのシルクリボン壁紙
 * - 任意のウィンドウサイズへ cover フィット描画して縦横比歪みゼロを保証
 * - 背景の明暗（light / dark）に応じて右ペインのテキスト色（ダークテキスト / 白テキスト）とガラス光学を自動最適化
 * - B キーまたは下端ホバーメニューで背景プリセット切替可能
 */

import { AURORA_PRESETS, createAuroraGradientCanvas } from './aurora-bg.js';
import { LiquidGlassEngine } from './fluid-engine.js';
import { PlayerUiRenderer, createDefaultPlayerState, CARD_LAYOUT } from './player-ui-renderer.js';

export const BACKGROUND_PRESETS = [
  {
    id: 'pearl-mint',
    label: 'BG: Pearl Mint (Light)',
    type: 'image',
    url: 'assets/backgrounds/pearl-mint-ribbon.jpg',
    isLight: true,
  },
  ...AURORA_PRESETS.map((p) => ({ id: p.id, label: p.label, type: 'gradient', isLight: false })),
  { id: 'transparent', label: 'BG: Transparent', type: 'transparent', isLight: false },
];

/**
 * 任意の画像を目標解像度へ object-fit: cover 相当で歪みゼロ描画する。
 */
function renderImageCoverCanvas(img, width, height) {
  const w = Math.max(640, Math.min(1920, Math.round(width)));
  const h = Math.max(400, Math.min(1200, Math.round(height)));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');

  const srcW = img.naturalWidth || img.width;
  const srcH = img.naturalHeight || img.height;
  const scale = Math.max(w / srcW, h / srcH);
  const drawW = srcW * scale;
  const drawH = srcH * scale;
  const dx = (w - drawW) * 0.5;
  const dy = (h - drawH) * 0.5;

  ctx.fillStyle = '#f4f8f7';
  ctx.fillRect(0, 0, w, h);
  ctx.drawImage(img, dx, dy, drawW, drawH);
  return canvas;
}

/**
 * 画像読み込み中の初期フレーム用パールホワイト背景。
 */
function createPearlPlaceholderCanvas(width = 1440, height = 900) {
  const w = Math.max(640, Math.min(1920, Math.round(width)));
  const h = Math.max(400, Math.min(1200, Math.round(height)));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#f7faf9');
  g.addColorStop(0.55, '#eef6f6');
  g.addColorStop(1, '#eaf3f7');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  return canvas;
}

export function mountLiquidGlassDemo(container, options = {}) {
  const { initialBg = 'pearl-mint', onExitToWorkspace = null } = options;

  container.innerHTML = '';
  container.classList.add('lg-demo-host');

  const stage = document.createElement('div');
  stage.className = 'lg-demo-stage';
  stage.setAttribute('role', 'region');
  stage.setAttribute('aria-label', 'Liquid Glass UI');

  const canvas = document.createElement('canvas');
  canvas.className = 'lg-demo-canvas';
  stage.appendChild(canvas);

  // 控えめな操作ドック（通常は非表示、画面下端ホバーまたは H キーで表示）
  const hud = document.createElement('div');
  hud.className = 'lg-demo-hud';
  hud.innerHTML = `
    <div class="lg-demo-hud-pill">
      <button type="button" class="lg-hud-btn" data-action="cycle-bg" title="背景切替 (B)">BG: Pearl Mint (Light)</button>
      ${onExitToWorkspace ? '<button type="button" class="lg-hud-btn lg-hud-accent" data-action="exit-workspace">戻る (Esc)</button>' : ''}
    </div>
  `;
  stage.appendChild(hud);
  container.appendChild(stage);

  const uiRenderer = new PlayerUiRenderer(2);
  const playerState = createDefaultPlayerState();

  const initialPreset = BACKGROUND_PRESETS.find((p) => p.id === initialBg) || BACKGROUND_PRESETS[0];
  playerState.rightPaneTone = initialPreset.isLight ? 'dark-text' : 'light-text';

  const engine = new LiquidGlassEngine(canvas, {
    cardRect: {
      left: CARD_LAYOUT.left,
      top: CARD_LAYOUT.top,
      width: CARD_LAYOUT.width,
      height: CARD_LAYOUT.height,
    },
    paneSplitX: CARD_LAYOUT.paneSplitX,
    cornerRadiusPx: 28,
    refractionGain: 1.08,
    transparentBg: initialPreset.type === 'transparent',
    lightMode: initialPreset.isLight,
  });

  const imageCache = new Map();
  let bgMode = initialPreset.id;
  let uiDirty = true;
  let bgDirty = true;
  let renderPending = false;
  let hudPinned = false;
  let draggingSlider = null;
  let playbackTimerId = 0;
  let destroyed = false;
  let stageWidth = window.innerWidth || 1440;
  let stageHeight = window.innerHeight || 900;

  const bgBtn = hud.querySelector('[data-action="cycle-bg"]');

  function loadBackgroundImage(url) {
    if (imageCache.has(url)) return imageCache.get(url);
    const promise = new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = (err) => reject(err);
      img.src = url;
    });
    imageCache.set(url, promise);
    return promise;
  }

  function scheduleRender({ markUi = false, markBg = false } = {}) {
    if (destroyed) return;
    if (markUi) uiDirty = true;
    if (markBg) bgDirty = true;
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      if (destroyed) return;

      const preset = BACKGROUND_PRESETS.find((p) => p.id === bgMode) || BACKGROUND_PRESETS[0];

      if (bgDirty) {
        bgDirty = false;
        if (preset.type === 'gradient') {
          engine.setBackgroundSource(createAuroraGradientCanvas(stageWidth, stageHeight, preset.id));
        } else if (preset.type === 'image' && preset.url) {
          const targetId = preset.id;
          // 初回は一瞬の黒フラッシュを避けるためパールプレースホルダを描画
          if (!imageCache.has(preset.url)) {
            engine.setBackgroundSource(createPearlPlaceholderCanvas(stageWidth, stageHeight));
          }
          loadBackgroundImage(preset.url)
            .then((img) => {
              if (destroyed || bgMode !== targetId) return;
              engine.setBackgroundSource(renderImageCoverCanvas(img, stageWidth, stageHeight));
              engine.render();
            })
            .catch(() => {});
        }
      }

      if (uiDirty) {
        engine.setUiSource(uiRenderer.render(playerState));
        uiDirty = false;
      }

      engine.render();
    });
  }

  function syncPlaybackTimer() {
    if (playerState.isPlaying && !playbackTimerId) {
      playbackTimerId = window.setInterval(() => {
        if (playerState.durationSec > 0) {
          playerState.elapsedSec = (playerState.elapsedSec + 1) % playerState.durationSec;
          playerState.progress = playerState.elapsedSec / playerState.durationSec;
          scheduleRender({ markUi: true });
        }
      }, 1000);
    } else if (!playerState.isPlaying && playbackTimerId) {
      window.clearInterval(playbackTimerId);
      playbackTimerId = 0;
    }
  }

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => scheduleRender({ markUi: true }));
  }

  function applyBgMode(nextId) {
    const preset = BACKGROUND_PRESETS.find((p) => p.id === nextId) || BACKGROUND_PRESETS[0];
    bgMode = preset.id;
    const isTransparent = preset.type === 'transparent';

    engine.setTransparentBg(isTransparent);
    engine.setLightMode(preset.isLight);

    const nextTone = preset.isLight ? 'dark-text' : 'light-text';
    const toneChanged = playerState.rightPaneTone !== nextTone;
    playerState.rightPaneTone = nextTone;

    container.classList.toggle('is-transparent', isTransparent);
    stage.classList.toggle('is-transparent', isTransparent);
    document.body.classList.toggle('lg-transparent-mode', isTransparent);
    document.body.classList.toggle('lg-light-bg', preset.isLight);
    bgBtn.textContent = preset.label;

    scheduleRender({ markUi: toneChanged || uiDirty, markBg: !isTransparent });
  }

  function cycleBgMode() {
    const idx = BACKGROUND_PRESETS.findIndex((p) => p.id === bgMode);
    const next = BACKGROUND_PRESETS[(idx + 1) % BACKGROUND_PRESETS.length];
    applyBgMode(next.id);
  }

  function handleResize() {
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    stageWidth = rect.width;
    stageHeight = rect.height;
    const dpr = window.devicePixelRatio || 1;
    engine.resize(rect.width, rect.height, dpr);

    const cardW = rect.width * CARD_LAYOUT.width;
    const cardH = rect.height * CARD_LAYOUT.height;
    const uiResized = uiRenderer.resize(cardW, cardH, dpr);
    scheduleRender({ markUi: uiResized || uiDirty, markBg: true });
  }

  const resizeObserver = new ResizeObserver(handleResize);
  resizeObserver.observe(stage);
  applyBgMode(bgMode);
  handleResize();

  hud.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const act = btn.dataset.action;
    if (act === 'cycle-bg') {
      cycleBgMode();
    } else if (act === 'exit-workspace' && onExitToWorkspace) {
      onExitToWorkspace();
    }
  });

  function getNormalizedPointer(clientX, clientY) {
    const rect = stage.getBoundingClientRect();
    return {
      nx: (clientX - rect.left) / rect.width,
      ny: (clientY - rect.top) / rect.height,
    };
  }

  function applySliderValue(sliderId, ratio) {
    const v = Math.min(1, Math.max(0, ratio));
    if (sliderId === 'progress_bar') {
      playerState.progress = v;
      playerState.elapsedSec = Math.round(playerState.durationSec * v);
      scheduleRender({ markUi: true });
    } else if (sliderId === 'volume_bar') {
      playerState.volume = v;
      scheduleRender({ markUi: true });
    }
  }

  function onPointerMove(e) {
    const { nx, ny } = getNormalizedPointer(e.clientX, e.clientY);

    const nearBottom = ny > 0.92;
    hud.classList.toggle('is-visible', hudPinned || nearBottom);

    if (draggingSlider) {
      const cu = (nx - CARD_LAYOUT.left) / CARD_LAYOUT.width;
      const bar = draggingSlider === 'progress_bar' ? uiRenderer.hitRegions.progressBar : uiRenderer.hitRegions.volumeBar;
      applySliderValue(draggingSlider, (cu - bar.left) / bar.width);
      return;
    }

    const hit = uiRenderer.hitTest(nx, ny);
    const nextHover = hit ? hit.id : null;
    if (playerState.hoveredId !== nextHover) {
      playerState.hoveredId = nextHover;
      scheduleRender({ markUi: true });
    }
    stage.style.cursor = hit ? 'pointer' : 'default';
  }

  function onPointerDown(e) {
    if (e.target.closest('.lg-demo-hud')) return;
    const { nx, ny } = getNormalizedPointer(e.clientX, e.clientY);
    const hit = uiRenderer.hitTest(nx, ny);
    if (!hit) return;

    if (hit.type === 'slider') {
      draggingSlider = hit.id;
      applySliderValue(hit.id, hit.value);
    } else if (hit.id === 'btn_play') {
      playerState.isPlaying = !playerState.isPlaying;
      syncPlaybackTimer();
      scheduleRender({ markUi: true });
    } else if (hit.id === 'btn_prev') {
      playerState.elapsedSec = 0;
      playerState.progress = 0;
      scheduleRender({ markUi: true });
    } else if (hit.id === 'btn_next') {
      const nextIdx = (playerState.activeQueueIndex + 1) % playerState.queue.length;
      const track = playerState.queue[nextIdx];
      playerState.activeQueueIndex = nextIdx;
      playerState.trackTitle = track.title;
      playerState.trackArtist = track.artist;
      playerState.durationSec = track.durationSec;
      playerState.elapsedSec = 0;
      playerState.progress = 0;
      scheduleRender({ markUi: true });
    } else if (hit.type === 'queue') {
      const track = playerState.queue[hit.index];
      playerState.activeQueueIndex = hit.index;
      playerState.trackTitle = track.title;
      playerState.trackArtist = track.artist;
      playerState.durationSec = track.durationSec;
      playerState.elapsedSec = 0;
      playerState.progress = 0;
      playerState.isPlaying = true;
      syncPlaybackTimer();
      scheduleRender({ markUi: true });
    }
  }

  function onPointerUp() {
    draggingSlider = null;
  }

  function onPointerLeave() {
    draggingSlider = null;
    if (playerState.hoveredId !== null) {
      playerState.hoveredId = null;
      scheduleRender({ markUi: true });
    }
    if (!hudPinned) hud.classList.remove('is-visible');
  }

  function onKeyDown(e) {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) return;
    if (e.key === 'b' || e.key === 'B') {
      cycleBgMode();
    } else if (e.key === 'h' || e.key === 'H') {
      hudPinned = !hudPinned;
      hud.classList.toggle('is-visible', hudPinned);
    } else if (e.key === 'Escape' && onExitToWorkspace) {
      onExitToWorkspace();
    }
  }

  stage.addEventListener('pointermove', onPointerMove);
  stage.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointerup', onPointerUp);
  stage.addEventListener('pointerleave', onPointerLeave);
  window.addEventListener('keydown', onKeyDown);

  return {
    engine,
    uiRenderer,
    playerState,
    setBgMode: applyBgMode,
    destroy() {
      destroyed = true;
      if (playbackTimerId) window.clearInterval(playbackTimerId);
      resizeObserver.disconnect();
      stage.removeEventListener('pointermove', onPointerMove);
      stage.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      stage.removeEventListener('pointerleave', onPointerLeave);
      window.removeEventListener('keydown', onKeyDown);
      document.body.classList.remove('lg-transparent-mode', 'lg-light-bg');
      engine.dispose();
      container.innerHTML = '';
    },
  };
}
