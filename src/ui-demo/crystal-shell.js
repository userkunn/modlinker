/**
 * ModLinker 全面クリア・クリスタルリキッドグラス背面シェル & Linear/Apple モーションエンジン。
 *
 * - 1枚シームレス・全面クリアガラス（unifiedGlass: true、左の黒塗り半面なし）
 * - 純CSS / プロシージャル・メッシュグラデーション背景 5種 + Tauri透過モード（Bキー / サイドバーボタンで切替）
 * - Linear/Apple 品質の GPU 合成モーション:
 *   1. スライディング・アクティブタブピル（transform: translate3d による割り込み可能 FLIP 滑走）
 *   2. モード切替時のキレのある 180–200ms ease-out ヘッダー＆パネル遷移 + 35ms Stagger
 *   3. トリガー要素起点 (transform-origin) のモーダル開閉座標トラッキング
 *   4. prefers-reduced-motion 完全準拠
 */

import { LiquidGlassEngine } from './fluid-engine.js';
import { AURORA_PRESETS, createAuroraGradientCanvas } from './aurora-bg.js';

const BG_PRESETS = [
  ...AURORA_PRESETS.map((p) => ({
    id: p.id,
    label: p.label.replace(/^BG:\s*/, ''),
    type: 'gradient',
    isLight: Boolean(p.isLight),
    css: p.css,
    dot: p.dot || 'linear-gradient(135deg, #818cf8, #38bdf8)',
  })),
  {
    id: 'transparent',
    label: 'Transparent',
    type: 'transparent',
    isLight: false,
    css: 'transparent',
    dot: 'linear-gradient(135deg, #94a3b8, #334155)',
  },
];

const MODE_META = {
  sync: {
    subtitle: 'Official Minecraft Launcher · Manifest Sync & Auto-Recovery',
    icon: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  },
  generate: {
    subtitle: 'Modrinth & CurseForge Hash Match · Manifest Export',
    icon: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="16" y1="13" x2="8" y2="13"/><line x1="16" y1="17" x2="8" y2="17"/></svg>`,
  },
  launcher: {
    subtitle: 'Prism & CurseForge Packs · One-Click Profile Setup',
    icon: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>`,
  },
  settings: {
    subtitle: 'CurseForge BYOK · Cloudflare R2 · Multi-Locale',
    icon: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 010 2.83 2 2 0 01-2.83 0l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-2 2 2 2 0 01-2-2v-.09A1.65 1.65 0 009 19.4a1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83 0 2 2 0 010-2.83l.06-.06A1.65 1.65 0 004.68 15a1.65 1.65 0 00-1.51-1H3a2 2 0 01-2-2 2 2 0 012-2h.09A1.65 1.65 0 004.6 9a1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 010-2.83 2 2 0 012.83 0l.06.06A1.65 1.65 0 009 4.68a1.65 1.65 0 001-1.51V3a2 2 0 012-2 2 2 0 012 2v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 0 2 2 0 010 2.83l-.06.06A1.65 1.65 0 0019.4 9a1.65 1.65 0 001.51 1H21a2 2 0 012 2 2 2 0 01-2 2h-.09a1.65 1.65 0 00-1.51 1z"/></svg>`,
  },
};

const EASE_OUT_EXPO = 'cubic-bezier(0.22, 1, 0.36, 1)';
const reducedMotionQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
const prefersReducedMotion = () => reducedMotionQuery.matches;

const runningAnims = new WeakMap();

/** 割り込み可能な GPU-only WAAPI ヘルパー（連続クリック時も引っかからない） */
function playInterruptible(el, keyframes, options) {
  if (!el || prefersReducedMotion() || typeof el.animate !== 'function') return null;
  const prev = runningAnims.get(el);
  if (prev) {
    try {
      prev.cancel();
    } catch {}
  }
  const anim = el.animate(keyframes, { fill: 'both', ...options });
  runningAnims.set(el, anim);
  anim.onfinish = () => {
    if (runningAnims.get(el) === anim) runningAnims.delete(el);
  };
  return anim;
}

function initCrystalShell() {
  const canvas = document.getElementById('crystal-bg-canvas');
  const card = document.getElementById('crystal-card');
  const sidebar = document.getElementById('sidebar');
  if (!canvas || !card || !sidebar) return;

  // ── 1. WebGL2 全面クリア・リキッドグラスエンジン初期化 ──
  let engine = null;
  try {
    engine = new LiquidGlassEngine(canvas, {
      cornerRadiusPx: 28,
      refractionGain: 1.12,
      transparentBg: false,
      lightMode: true,
      unifiedGlass: true,
    });
    engine.setEmptyUiSource();
  } catch (err) {
    console.warn('Crystal WebGL engine unavailable:', err);
  }

  const queryBg = new URLSearchParams(window.location.search).get('bg');
  let bgId = queryBg || localStorage.getItem('ml_crystal_bg') || 'silk-prism';
  if (!BG_PRESETS.some((p) => p.id === bgId)) bgId = 'silk-prism';
  let renderPending = false;
  let lastBgKey = '';

  const bgBtn = document.getElementById('crystal-bg-cycle');
  const bgLabel = document.getElementById('crystal-bg-label');
  const bgDot = document.getElementById('crystal-bg-dot');

  function syncAndRender(forceBg = false) {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (w <= 0 || h <= 0) return;

    const preset = BG_PRESETS.find((p) => p.id === bgId) || BG_PRESETS[0];
    const isTransparent = preset.type === 'transparent';

    document.documentElement.style.setProperty('--bg-mesh', preset.css);
    document.body.classList.toggle('bg-dark-mode', !preset.isLight);
    document.body.classList.toggle('bg-transparent-mode', isTransparent);
    if (bgLabel) bgLabel.textContent = preset.label;
    if (bgDot) bgDot.style.background = preset.dot;

    if (!engine) return;

    // CSS transform アニメーション(crystalCardEnter等)の影響を受けない確定レイアウト座標を使用
    // （getBoundingClientRect だとアニメ途中の縮小・ズレ座標で WebGL 枠が固定され、スクロール時に枠外へはみ出す）
    const cardLeft = card.offsetLeft;
    const cardTop = card.offsetTop;
    const cardW = Math.max(1, card.offsetWidth);
    const cardH = Math.max(1, card.offsetHeight);
    const splitX = Math.min(0.32, Math.max(0.16, sidebar.offsetWidth / cardW));

    const isTauriRuntime = document.documentElement.dataset.runtime === 'tauri';
    engine.resize(w, h, window.devicePixelRatio || 1);
    engine.setLightMode(preset.isLight);
    engine.setTransparentBg(isTransparent);
    engine.setUnifiedGlass(true);
    engine.setLayout({
      cardRect: {
        left: cardLeft / w,
        top: cardTop / h,
        width: cardW / w,
        height: cardH / h,
      },
      paneSplitX: splitX,
      cornerRadiusPx: 28,
      windowRadiusPx: isTauriRuntime ? 26 : 0,
    });

    const bgKey = `${preset.id}:${Math.round(w / 60)}x${Math.round(h / 60)}`;
    if (forceBg || bgKey !== lastBgKey) {
      lastBgKey = bgKey;
      if (preset.type === 'gradient') {
        engine.setBackgroundSource(createAuroraGradientCanvas(w, h, preset.id));
      }
      engine.render();
    } else {
      engine.render();
    }
  }

  function scheduleRender(forceBg = false) {
    if (forceBg) lastBgKey = '';
    if (renderPending) return;
    renderPending = true;
    requestAnimationFrame(() => {
      renderPending = false;
      syncAndRender(false);
    });
  }

  function cycleBg() {
    const idx = BG_PRESETS.findIndex((p) => p.id === bgId);
    bgId = BG_PRESETS[(idx + 1) % BG_PRESETS.length].id;
    try {
      localStorage.setItem('ml_crystal_bg', bgId);
    } catch {}
    scheduleRender(true);
  }

  if (bgBtn) bgBtn.addEventListener('click', cycleBg);

  window.addEventListener('keydown', (e) => {
    if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;
    if (e.key === 'b' || e.key === 'B') cycleBg();
  });

  // ── 2. スライディング・アクティブタブピル（GPU transform FLIP） ──
  const navContainer = document.getElementById('sidebar-nav');
  const activePill = document.getElementById('nav-active-pill');
  let pillInitialized = false;

  function moveActivePill(instant = false) {
    if (!navContainer || !activePill) return;
    const activeBtn = navContainer.querySelector('.nav-item.active');
    if (!activeBtn) return;

    const y = activeBtn.offsetTop;
    const baseH = activePill.offsetHeight || 42;
    const h = activeBtn.offsetHeight || baseH;
    const scaleY = h / baseH;

    if (instant || !pillInitialized || prefersReducedMotion()) {
      activePill.style.transition = 'none';
      activePill.style.transform = `translate3d(0, ${y}px, 0) scaleY(${scaleY})`;
      // 強制リフローして即座に初期位置を確定させてからトランジションを有効化
      void activePill.offsetHeight;
      activePill.style.transition = '';
      activePill.classList.add('ready');
      pillInitialized = true;
    } else {
      activePill.style.transform = `translate3d(0, ${y}px, 0) scaleY(${scaleY})`;
      activePill.classList.add('ready');
    }
  }

  // ── 3. モード切替のキレのある 180–200ms 遷移 + 35ms Stagger ──
  const headerModeIcon = document.getElementById('header-mode-icon');
  const headerTitle = document.getElementById('header-title-text');
  const headerSub = document.getElementById('header-subtitle');
  let lastAnimatedMode = null;

  function animateStaggerSections(rootEl, baseDelay = 0) {
    if (!rootEl || prefersReducedMotion()) return;
    const sections = Array.from(rootEl.querySelectorAll(':scope > .pane-section')).filter(
      (sec) => sec.style.display !== 'none'
    );
    sections.forEach((sec, idx) => {
      const delay = Math.min(baseDelay + idx * 35, 140);
      playInterruptible(
        sec,
        [
          { opacity: 0, transform: 'translate3d(0, 7px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 200, delay, easing: EASE_OUT_EXPO }
      );
    });
  }

  function onModeChange(isInitial = false) {
    const mode = document.body.dataset.mode || 'sync';
    const meta = MODE_META[mode] || MODE_META.sync;

    if (headerSub) headerSub.textContent = meta.subtitle;
    if (headerModeIcon) headerModeIcon.innerHTML = meta.icon;

    moveActivePill(isInitial);

    if (isInitial) {
      // 初回表示の控えめな 35ms stagger
      const commonDir = document.getElementById('common-game-dir');
      const activePanel = document.querySelector('.mode-panel.active');
      if (commonDir && !prefersReducedMotion()) {
        playInterruptible(
          commonDir,
          [
            { opacity: 0, transform: 'translate3d(0, 6px, 0)' },
            { opacity: 1, transform: 'translate3d(0, 0, 0)' },
          ],
          { duration: 200, delay: 40, easing: EASE_OUT_EXPO }
        );
      }
      animateStaggerSections(activePanel, 75);
      lastAnimatedMode = mode;
      return;
    }

    if (lastAnimatedMode === mode) return;
    lastAnimatedMode = mode;

    // タイトル・モードアイコンの割り込み可能クロスフェード
    if (headerModeIcon) {
      playInterruptible(
        headerModeIcon,
        [
          { opacity: 0, transform: 'scale(0.92) translate3d(0, 4px, 0)' },
          { opacity: 1, transform: 'scale(1) translate3d(0, 0, 0)' },
        ],
        { duration: 190, easing: EASE_OUT_EXPO }
      );
    }
    if (headerTitle) {
      playInterruptible(
        headerTitle,
        [
          { opacity: 0, transform: 'translate3d(0, 5px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 190, easing: EASE_OUT_EXPO }
      );
    }
    if (headerSub) {
      playInterruptible(
        headerSub,
        [
          { opacity: 0, transform: 'translate3d(0, 4px, 0)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0)' },
        ],
        { duration: 190, delay: 25, easing: EASE_OUT_EXPO }
      );
    }

    const activePanel = document.querySelector('.mode-panel.active');
    if (activePanel) {
      animateStaggerSections(activePanel, 15);
    }
  }

  new MutationObserver(() => onModeChange(false)).observe(document.body, {
    attributes: true,
    attributeFilter: ['data-mode'],
  });

  // ── 4. トリガー要素起点 (transform-origin) モーダル座標トラッキング ──
  document.addEventListener(
    'pointerdown',
    (e) => {
      const btn = e.target?.closest?.('button, [role="button"], .nav-item');
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const cx = ((rect.left + rect.width * 0.5) / Math.max(1, window.innerWidth)) * 100;
      const cy = ((rect.top + rect.height * 0.5) / Math.max(1, window.innerHeight)) * 100;
      const modalCard = document.querySelector('.watch-modal-card');
      if (modalCard) {
        modalCard.style.setProperty('--modal-origin-x', `${Math.max(15, Math.min(85, cx)).toFixed(1)}%`);
        modalCard.style.setProperty('--modal-origin-y', `${Math.max(15, Math.min(85, cy)).toFixed(1)}%`);
      }
    },
    { passive: true }
  );

  // リサイズ追従（ガラス描画 + スライディングピル再同期）
  const ro = new ResizeObserver(() => {
    scheduleRender(false);
    moveActivePill(true);
  });
  ro.observe(document.body);
  ro.observe(card);
  ro.observe(sidebar);
  window.addEventListener('resize', () => {
    scheduleRender(false);
    moveActivePill(true);
  });
  card.addEventListener('animationend', () => scheduleRender(false));

  // 初回描画
  syncAndRender(true);
  requestAnimationFrame(() => {
    syncAndRender(false);
    onModeChange(true);
  });

  window.__modlinkerCrystal = { engine, cycleBg, moveActivePill, refresh: () => scheduleRender(true) };
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initCrystalShell, { once: true });
} else {
  initCrystalShell();
}
