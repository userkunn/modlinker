/**
 * フルウィンドウ拡大対応 2ペイン UI オフスクリーン Canvas レンダラー。
 *
 * - カード領域を画面全体いっぱい (93.6% x 91.0%) へ大幅拡大しつつ、
 *   左ペイン (38%)・右ペイン (62%) の黄金比と UI デモのタイポグラフィ・配置美学をそのまま維持
 * - ウィンドウのアスペクト比が変わっても文字や正円ボタンが楕円に歪まないよう、
 *   resize(logicalW, logicalH) に応じて動的に高解像度レンダリング＆ヒット領域を自動同期
 */

import { createQueueThumbnail } from './zen-garden-bg.js';

export const REF_WIDTH = 1440;
export const REF_HEIGHT = 900;

// 画面いっぱいまで拡大した 2ペインカード矩形（左右余白 3.2%, 上下余白 4.5%）
export const CARD_LAYOUT = {
  left: 0.032,
  top: 0.045,
  width: 0.936,
  height: 0.910,
  paneSplitX: 0.385,
};

const FONT_STACK = "'Inter', 'SF Pro Display', 'ModLinker Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif";

export function createDefaultPlayerState() {
  return {
    isPlaying: false,
    elapsedSec: 48,
    durationSec: 232,
    progress: 0.21,
    volume: 0.58,
    volumeSublabel: 'Rainy mini-lakes on the glass',
    nowListeningLabel: 'NOW LISTENING',
    trackTitle: 'Raked Light',
    trackArtist: 'Kiri & Moss · Garden Hours',
    deviceLabel: 'Den speakers',
    qualityLabel: 'Hi-res · 24-bit / 96 kHz',
    upNextHeading: 'Up next',
    rightPaneTone: 'dark-text', // ライト背景ではくっきりしたダークテキスト、ダーク背景では白テキスト
    activeQueueIndex: -1,
    hoveredId: null,
    queue: [
      { id: 'queue_row_1', title: 'Stone, Then Water', artist: 'Kiri & Moss · Garden Hours', duration: '4:06', durationSec: 246, thumbKind: 'stone-water' },
      { id: 'queue_row_2', title: 'Moss Hours', artist: 'Kiri & Moss · Garden Hours', duration: '3:18', durationSec: 198, thumbKind: 'moss' },
      { id: 'queue_row_3', title: 'Late Koi', artist: 'Kiri & Moss · Garden Hours', duration: '2:47', durationSec: 167, thumbKind: 'koi' },
    ],
  };
}

export function formatTime(sec) {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function roundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w * 0.5, h * 0.5);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function drawTrackedText(ctx, text, x, y, trackingEm = 0, align = 'left') {
  const fontSizeMatch = ctx.font.match(/([\d.]+)px/);
  const fontSize = fontSizeMatch ? parseFloat(fontSizeMatch[1]) : 14;
  const trackingPx = trackingEm * fontSize;

  if (Math.abs(trackingPx) < 0.05) {
    ctx.textAlign = align;
    ctx.fillText(text, x, y);
    return;
  }

  const chars = Array.from(text);
  let totalWidth = 0;
  const widths = chars.map((ch) => {
    const w = ctx.measureText(ch).width;
    totalWidth += w;
    return w;
  });
  totalWidth += trackingPx * Math.max(0, chars.length - 1);

  let cursorX = x;
  if (align === 'right') cursorX = x - totalWidth;
  else if (align === 'center') cursorX = x - totalWidth * 0.5;

  const prevAlign = ctx.textAlign;
  ctx.textAlign = 'left';
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cursorX, y);
    cursorX += widths[i] + trackingPx;
  }
  ctx.textAlign = prevAlign;
}

function drawSpeakerIcon(ctx, x, y, size, color) {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 16;
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.45;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(2.2, 6.2);
  ctx.lineTo(5.2, 6.2);
  ctx.lineTo(8.8, 3.2);
  ctx.lineTo(8.8, 12.8);
  ctx.lineTo(5.2, 9.8);
  ctx.lineTo(2.2, 9.8);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.arc(9.4, 8.0, 2.4, -0.72, 0.72);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(9.4, 8.0, 4.7, -0.78, 0.78);
  ctx.stroke();

  ctx.restore();
}

function drawQualityIcon(ctx, x, y, size, color) {
  ctx.save();
  ctx.translate(x, y);
  const s = size / 16;
  ctx.scale(s, s);
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.4;
  ctx.lineCap = 'round';

  const bars = [
    [2.5, 6.0, 10.0],
    [5.3, 3.6, 12.4],
    [8.0, 2.2, 13.8],
    [10.7, 4.4, 11.6],
    [13.5, 6.2, 9.8],
  ];
  for (const [bx, y0, y1] of bars) {
    ctx.beginPath();
    ctx.moveTo(bx, y0);
    ctx.lineTo(bx, y1);
    ctx.stroke();
  }
  ctx.restore();
}

function drawSkipIcon(ctx, centerX, centerY, w, h, dir, color) {
  ctx.save();
  ctx.translate(centerX, centerY);
  if (dir < 0) ctx.scale(-1, 1);
  ctx.fillStyle = color;

  const halfH = h * 0.44;
  const triW = w * 0.48;
  ctx.beginPath();
  ctx.moveTo(-triW, -halfH);
  ctx.lineTo(0, 0);
  ctx.lineTo(-triW, halfH);
  ctx.closePath();
  ctx.fill();

  ctx.beginPath();
  ctx.moveTo(0, -halfH);
  ctx.lineTo(triW, 0);
  ctx.lineTo(0, halfH);
  ctx.closePath();
  ctx.fill();

  ctx.restore();
}

export class PlayerUiRenderer {
  constructor(scale = 2) {
    this.scale = scale;
    this.logicalWidth = Math.round(CARD_LAYOUT.width * REF_WIDTH);
    this.logicalHeight = Math.round(CARD_LAYOUT.height * REF_HEIGHT);

    this.canvas = document.createElement('canvas');
    this.canvas.width = Math.round(this.logicalWidth * scale);
    this.canvas.height = Math.round(this.logicalHeight * scale);
    this.ctx = this.canvas.getContext('2d');

    this.thumbnails = {
      'stone-water': createQueueThumbnail('stone-water', 128),
      moss: createQueueThumbnail('moss', 128),
      koi: createQueueThumbnail('koi', 128),
    };

    // 動的レイアウトから自動更新されるヒット領域（カード内正規化座標 0..1）
    this.hitRegions = {
      progressBar: { left: 0.06, top: 0.28, width: 0.26, height: 0.04 },
      btnPrev: { cx: 0.11, cy: 0.44, r: 0.03 },
      btnPlay: { cx: 0.19, cy: 0.44, r: 0.04 },
      btnNext: { cx: 0.27, cy: 0.44, r: 0.03 },
      volumeBar: { left: 0.06, top: 0.67, width: 0.26, height: 0.04 },
      queueRows: [],
    };
  }

  /**
   * 実際のカード表示サイズ（CSS px）に合わせてオフスクリーン Canvas を同期リサイズする。
   * ウィンドウが横長・縦長に変わっても文字や正円ボタンが一切歪まない。
   */
  resize(cardCssWidth, cardCssHeight, dpr = window.devicePixelRatio || 1) {
    const scale = Math.min(dpr, 2);
    const lw = Math.max(320, Math.round(cardCssWidth));
    const lh = Math.max(240, Math.round(cardCssHeight));
    const pw = Math.round(lw * scale);
    const ph = Math.round(lh * scale);
    if (this.canvas.width !== pw || this.canvas.height !== ph || this.scale !== scale) {
      this.scale = scale;
      this.logicalWidth = lw;
      this.logicalHeight = lh;
      this.canvas.width = pw;
      this.canvas.height = ph;
      return true;
    }
    return false;
  }

  render(state) {
    const ctx = this.ctx;
    const W = this.logicalWidth;
    const H = this.logicalHeight;
    // 基準高さ 819px に対するレスポンシブスケール（小さすぎず大きすぎない上品なスケーリング）
    const s = Math.max(0.72, Math.min(1.45, Math.min(H / 760, W / 1200)));

    ctx.save();
    ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.textBaseline = 'top';

    const splitX = W * CARD_LAYOUT.paneSplitX;

    // 左ペイン内側余白 & コンテンツ幅
    const leftPadX = Math.max(36, splitX * 0.15);
    const leftInnerW = splitX - leftPadX * 2;
    const leftCenterX = leftPadX + leftInnerW * 0.5;
    const topAnchor = H * 0.14;

    // =====================================================
    // 左ペイン要素
    // =====================================================

    // 1. 12連マイクロドット
    {
      const dotR = 1.6 * s;
      const dotStep = 7.4 * s;
      const y = topAnchor;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.36)';
      for (let i = 0; i < 12; i++) {
        ctx.beginPath();
        ctx.arc(leftPadX + dotR + i * dotStep, y, dotR, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 2. 大型暖色アンバー数値 (0:48)
    const elapsedText = formatTime(state.elapsedSec);
    const remainingText = `-${formatTime(Math.max(0, state.durationSec - state.elapsedSec))}`;
    const readoutY = topAnchor + 26 * s;
    {
      const size = Math.round(54 * s);
      ctx.font = `400 ${size}px ${FONT_STACK}`;
      ctx.fillStyle = '#E8B882';
      drawTrackedText(ctx, elapsedText, leftPadX, readoutY, -0.02, 'left');
    }

    // 3. プログレスバー + 時間表示
    const progY = readoutY + 86 * s;
    const progH = Math.max(3.5, 4.2 * s);
    {
      const clampedProg = Math.min(1, Math.max(0, state.progress));
      const fillW = Math.max(progH, leftInnerW * clampedProg);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      roundedRectPath(ctx, leftPadX, progY, leftInnerW, progH, progH * 0.5);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      roundedRectPath(ctx, leftPadX, progY, fillW, progH, progH * 0.5);
      ctx.fill();

      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(leftPadX + leftInnerW * clampedProg, progY + progH * 0.5, progH * 0.95, 0, Math.PI * 2);
      ctx.fill();

      const timeY = progY + 16 * s;
      const subSize = Math.round(12 * s);
      ctx.font = `400 ${subSize}px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
      drawTrackedText(ctx, elapsedText, leftPadX, timeY, 0.01, 'left');

      ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
      drawTrackedText(ctx, remainingText, leftPadX + leftInnerW, timeY, 0.01, 'right');

      this.hitRegions.progressBar = {
        left: leftPadX / W,
        top: (progY - 14 * s) / H,
        width: leftInnerW / W,
        height: (progH + 28 * s) / H,
      };
    }

    // 4. 3連トランスポートボタン (<< [▶] >>)
    const transportY = progY + 106 * s;
    const skipOffset = Math.min(leftInnerW * 0.30, 92 * s);
    const playRadius = 29 * s;
    {
      const skipW = 24 * s;
      const skipH = 18 * s;

      drawSkipIcon(
        ctx,
        leftCenterX - skipOffset,
        transportY,
        skipW,
        skipH,
        -1,
        `rgba(255, 255, 255, ${state.hoveredId === 'btn_prev' ? 1.0 : 0.85})`
      );

      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.28)';
      ctx.shadowBlur = 18 * s;
      ctx.shadowOffsetY = 6 * s;
      ctx.fillStyle = state.hoveredId === 'btn_play' ? 'rgba(255, 255, 255, 1.0)' : 'rgba(255, 255, 255, 0.95)';
      ctx.beginPath();
      ctx.arc(leftCenterX, transportY, playRadius, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      ctx.fillStyle = '#121316';
      if (!state.isPlaying) {
        ctx.beginPath();
        ctx.moveTo(leftCenterX - 6.5 * s, transportY - 9.8 * s);
        ctx.lineTo(leftCenterX + 10.0 * s, transportY);
        ctx.lineTo(leftCenterX - 6.5 * s, transportY + 9.8 * s);
        ctx.closePath();
        ctx.fill();
      } else {
        roundedRectPath(ctx, leftCenterX - 7.4 * s, transportY - 9.4 * s, 5.0 * s, 18.8 * s, 1.5 * s);
        ctx.fill();
        roundedRectPath(ctx, leftCenterX + 2.4 * s, transportY - 9.4 * s, 5.0 * s, 18.8 * s, 1.5 * s);
        ctx.fill();
      }

      drawSkipIcon(
        ctx,
        leftCenterX + skipOffset,
        transportY,
        skipW,
        skipH,
        1,
        `rgba(255, 255, 255, ${state.hoveredId === 'btn_next' ? 1.0 : 0.85})`
      );

      this.hitRegions.btnPrev = { cx: (leftCenterX - skipOffset) / W, cy: transportY / H, rPx: 26 * s };
      this.hitRegions.btnPlay = { cx: leftCenterX / W, cy: transportY / H, rPx: playRadius + 6 * s };
      this.hitRegions.btnNext = { cx: (leftCenterX + skipOffset) / W, cy: transportY / H, rPx: 26 * s };
    }

    // 5. Volume セクション
    const volY = transportY + 96 * s;
    {
      const iconSize = 18 * s;
      drawSpeakerIcon(ctx, leftPadX, volY + 1 * s, iconSize, 'rgba(255, 255, 255, 0.86)');

      ctx.font = `500 ${Math.round(16 * s)}px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      drawTrackedText(ctx, `Volume ${Math.round(state.volume * 100)}%`, leftPadX + 26 * s, volY, 0.0, 'left');

      ctx.font = `400 ${Math.round(12 * s)}px ${FONT_STACK}`;
      ctx.fillStyle = 'rgba(255, 255, 255, 0.55)';
      drawTrackedText(ctx, state.volumeSublabel, leftPadX + 26 * s, volY + 25 * s, 0.01, 'left');

      const sliderY = volY + 58 * s;
      const sliderH = Math.max(4, 4.8 * s);
      const clampedVol = Math.min(1, Math.max(0, state.volume));
      const fillW = Math.max(sliderH, leftInnerW * clampedVol);

      ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
      roundedRectPath(ctx, leftPadX, sliderY, leftInnerW, sliderH, sliderH * 0.5);
      ctx.fill();

      ctx.fillStyle = 'rgba(255, 255, 255, 0.92)';
      roundedRectPath(ctx, leftPadX, sliderY, fillW, sliderH, sliderH * 0.5);
      ctx.fill();

      const thumbX = leftPadX + leftInnerW * clampedVol;
      const thumbY = sliderY + sliderH * 0.5;
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
      ctx.shadowBlur = 8 * s;
      ctx.shadowOffsetY = 2 * s;
      ctx.fillStyle = '#FFFFFF';
      ctx.beginPath();
      ctx.arc(thumbX, thumbY, 7.0 * s, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      this.hitRegions.volumeBar = {
        left: leftPadX / W,
        top: (sliderY - 14 * s) / H,
        width: leftInnerW / W,
        height: (sliderH + 28 * s) / H,
      };
    }

    // =====================================================
    // 右ペイン要素（背景の明暗に応じてダークテキスト / 白テキストを自動適用）
    // =====================================================
    const isDarkText = state.rightPaneTone === 'dark-text';
    const inkStrong = isDarkText ? 'rgba(13, 24, 38, 0.94)' : 'rgba(255, 255, 255, 0.98)';
    const inkPrimary = isDarkText ? 'rgba(15, 28, 44, 0.90)' : 'rgba(255, 255, 255, 0.94)';
    const inkSecondary = isDarkText ? 'rgba(26, 44, 62, 0.78)' : 'rgba(255, 255, 255, 0.82)';
    const inkMeta = isDarkText ? 'rgba(30, 50, 68, 0.72)' : 'rgba(255, 255, 255, 0.76)';
    const inkMuted = isDarkText ? 'rgba(36, 58, 76, 0.58)' : 'rgba(255, 255, 255, 0.62)';
    const rowHoverFill = isDarkText ? 'rgba(15, 32, 52, 0.06)' : 'rgba(255, 255, 255, 0.07)';
    const rowActiveFill = isDarkText ? 'rgba(15, 32, 52, 0.10)' : 'rgba(255, 255, 255, 0.13)';
    const thumbStroke = isDarkText ? 'rgba(15, 32, 52, 0.14)' : 'rgba(255, 255, 255, 0.20)';

    const rightPadX = Math.max(46, (W - splitX) * 0.105);
    const rightX = splitX + rightPadX;
    const rightInnerW = W - rightX - rightPadX;
    const rightTop = H * 0.125;

    // 6. NOW LISTENING
    {
      ctx.font = `600 ${Math.round(12 * s)}px ${FONT_STACK}`;
      ctx.fillStyle = inkMuted;
      drawTrackedText(ctx, state.nowListeningLabel.toUpperCase(), rightX, rightTop, 0.16, 'left');
    }

    // 7. 曲名 (Raked Light)
    const titleY = rightTop + 28 * s;
    {
      ctx.font = `600 ${Math.round(48 * s)}px ${FONT_STACK}`;
      ctx.fillStyle = inkStrong;
      drawTrackedText(ctx, state.trackTitle, rightX, titleY, -0.025, 'left');
    }

    // 8. アーティスト
    const artistY = titleY + 62 * s;
    {
      ctx.font = `400 ${Math.round(18 * s)}px ${FONT_STACK}`;
      ctx.fillStyle = inkSecondary;
      drawTrackedText(ctx, state.trackArtist, rightX, artistY, 0.0, 'left');
    }

    // 9. メタ2行 (Den speakers / Hi-res)
    const meta1Y = artistY + 46 * s;
    const meta2Y = meta1Y + 29 * s;
    {
      const mIcon = 16 * s;
      const mFont = Math.round(14 * s);
      drawSpeakerIcon(ctx, rightX, meta1Y - 1 * s, mIcon, inkMeta);
      ctx.font = `400 ${mFont}px ${FONT_STACK}`;
      ctx.fillStyle = inkMeta;
      drawTrackedText(ctx, state.deviceLabel, rightX + 24 * s, meta1Y, 0.01, 'left');

      drawQualityIcon(ctx, rightX, meta2Y - 1 * s, mIcon, inkMuted);
      ctx.fillStyle = inkMuted;
      drawTrackedText(ctx, state.qualityLabel, rightX + 24 * s, meta2Y, 0.01, 'left');
    }

    // 10. Up next 見出し & キューリスト3行
    const upNextY = meta2Y + 58 * s;
    {
      ctx.font = `400 ${Math.round(14 * s)}px ${FONT_STACK}`;
      ctx.fillStyle = inkMuted;
      drawTrackedText(ctx, state.upNextHeading, rightX, upNextY, 0.01, 'left');
    }

    const listStartY = upNextY + 34 * s;
    const rowH = 54 * s;
    const rowGap = 12 * s;
    const thumbSize = 44 * s;
    this.hitRegions.queueRows = [];

    state.queue.forEach((item, index) => {
      const ry = listStartY + index * (rowH + rowGap);

      if (state.hoveredId === item.id || state.activeQueueIndex === index) {
        ctx.fillStyle = state.activeQueueIndex === index ? rowActiveFill : rowHoverFill;
        roundedRectPath(ctx, rightX - 12 * s, ry - 4 * s, rightInnerW + 24 * s, rowH + 8 * s, 12 * s);
        ctx.fill();
      }

      const thumbCanvas = this.thumbnails[item.thumbKind] || this.thumbnails['stone-water'];
      const ty = ry + (rowH - thumbSize) * 0.5;
      ctx.save();
      roundedRectPath(ctx, rightX, ty, thumbSize, thumbSize, 6 * s);
      ctx.clip();
      ctx.drawImage(thumbCanvas, rightX, ty, thumbSize, thumbSize);
      ctx.restore();

      ctx.strokeStyle = thumbStroke;
      ctx.lineWidth = 1;
      roundedRectPath(ctx, rightX + 0.5, ty + 0.5, thumbSize - 1, thumbSize - 1, 6 * s);
      ctx.stroke();

      const titleSize = Math.round(16 * s);
      ctx.font = `500 ${titleSize}px ${FONT_STACK}`;
      ctx.fillStyle = inkPrimary;
      drawTrackedText(ctx, item.title, rightX + thumbSize + 18 * s, ry + (rowH - titleSize) * 0.5, 0.0, 'left');

      const durSize = Math.round(14 * s);
      ctx.font = `400 ${durSize}px ${FONT_STACK}`;
      ctx.fillStyle = inkMuted;
      drawTrackedText(ctx, item.duration, rightX + rightInnerW, ry + (rowH - durSize) * 0.5, 0.01, 'right');

      this.hitRegions.queueRows.push({
        index,
        left: rightX / W,
        top: ry / H,
        width: rightInnerW / W,
        height: rowH / H,
      });
    });

    ctx.restore();
    return this.canvas;
  }

  /**
   * ビューポート正規化座標 (0..1, 0..1) に対してヒットテストを行う。
   */
  hitTest(nx, ny) {
    const cu = (nx - CARD_LAYOUT.left) / CARD_LAYOUT.width;
    const cv = (ny - CARD_LAYOUT.top) / CARD_LAYOUT.height;
    if (cu < 0 || cu > 1 || cv < 0 || cv > 1) return null;

    const px = cu * this.logicalWidth;
    const py = cv * this.logicalHeight;

    const { progressBar, btnPrev, btnPlay, btnNext, volumeBar, queueRows } = this.hitRegions;
    const inRect = (r) => cu >= r.left && cu <= r.left + r.width && cv >= r.top && cv <= r.top + r.height;
    const inCircle = (c) => Math.hypot(px - c.cx * this.logicalWidth, py - c.cy * this.logicalHeight) <= (c.rPx || 24);

    if (inCircle(btnPlay)) return { id: 'btn_play', type: 'button' };
    if (inCircle(btnPrev)) return { id: 'btn_prev', type: 'button' };
    if (inCircle(btnNext)) return { id: 'btn_next', type: 'button' };

    if (inRect(progressBar)) {
      const ratio = Math.min(1, Math.max(0, (cu - progressBar.left) / progressBar.width));
      return { id: 'progress_bar', type: 'slider', value: ratio };
    }
    if (inRect(volumeBar)) {
      const ratio = Math.min(1, Math.max(0, (cu - volumeBar.left) / volumeBar.width));
      return { id: 'volume_bar', type: 'slider', value: ratio };
    }

    for (const row of queueRows) {
      if (inRect(row)) {
        return { id: `queue_row_${row.index + 1}`, type: 'queue', index: row.index };
      }
    }

    return null;
  }
}
