/**
 * リキッドグラス UI 向けのおしゃれなマルチレイヤー・メッシュグラデーション背景ジェネレーター。
 *
 * 画像ファイルを一切使用せず、ウィンドウサイズに合わせて解像度劣化ゼロで描画。
 * ガラス外周の厚肉3波長RGBスネル屈折ベベルと左右ペインのコントラストが最も美しく映える
 * 4種類の洗練されたグラデーションプリセットを提供する。
 */

export const AURORA_PRESETS = [
  {
    id: 'silk-prism',
    label: 'BG: Silk Prism',
    isLight: true,
    dot: 'linear-gradient(135deg, #818cf8, #38bdf8, #f0abfc)',
    css: 'radial-gradient(ellipse 76% 68% at 80% 16%, rgba(124, 138, 255, 0.34), transparent 62%), radial-gradient(ellipse 72% 66% at 14% 82%, rgba(56, 208, 236, 0.30), transparent 60%), radial-gradient(ellipse 64% 58% at 88% 84%, rgba(232, 152, 240, 0.24), transparent 60%), radial-gradient(ellipse 56% 52% at 24% 20%, rgba(110, 232, 202, 0.22), transparent 58%), linear-gradient(142deg, #edf2fb 0%, #f6f3fd 48%, #ebf6fb 100%)',
    base: ['#edf2fb', '#f6f3fd', '#ebf6fb'],
    orbs: [
      { x: 0.80, y: 0.16, r: 0.56, color: 'rgba(118, 132, 255, 0.42)', mid: 'rgba(136, 158, 255, 0.16)' },
      { x: 0.14, y: 0.82, r: 0.54, color: 'rgba(52, 204, 236, 0.38)', mid: 'rgba(92, 212, 244, 0.14)' },
      { x: 0.88, y: 0.84, r: 0.48, color: 'rgba(228, 146, 238, 0.32)', mid: 'rgba(218, 166, 248, 0.11)' },
      { x: 0.22, y: 0.22, r: 0.44, color: 'rgba(82, 224, 194, 0.28)', mid: 'rgba(128, 236, 214, 0.09)' },
    ],
    ribbons: [
      { y: 0.24, amp: 0.085, freq: 1.35, phase: 0.4, color: 'rgba(114, 134, 255, 0.22)', width: 112 },
      { y: 0.58, amp: 0.072, freq: 1.65, phase: 2.1, color: 'rgba(56, 202, 236, 0.22)', width: 96 },
      { y: 0.80, amp: 0.058, freq: 1.80, phase: 3.7, color: 'rgba(224, 142, 238, 0.18)', width: 88 },
    ],
    silkColor: 'rgba(88, 112, 184, 0.11)',
  },
  {
    id: 'alpine-mist',
    label: 'BG: Alpine Mist',
    isLight: true,
    dot: 'linear-gradient(135deg, #34d399, #60a5fa)',
    css: 'radial-gradient(ellipse 78% 68% at 78% 18%, rgba(56, 189, 248, 0.30), transparent 62%), radial-gradient(ellipse 70% 62% at 18% 78%, rgba(52, 211, 153, 0.28), transparent 60%), radial-gradient(ellipse 62% 54% at 84% 86%, rgba(167, 139, 250, 0.20), transparent 60%), linear-gradient(146deg, #edf7f5 0%, #f1f6fc 50%, #ebf4fa 100%)',
    base: ['#edf7f5', '#f1f6fc', '#ebf4fa'],
    orbs: [
      { x: 0.78, y: 0.18, r: 0.56, color: 'rgba(56, 189, 248, 0.36)', mid: 'rgba(125, 211, 252, 0.14)' },
      { x: 0.18, y: 0.78, r: 0.54, color: 'rgba(52, 211, 153, 0.34)', mid: 'rgba(110, 231, 183, 0.12)' },
      { x: 0.84, y: 0.86, r: 0.46, color: 'rgba(167, 139, 250, 0.24)', mid: 'rgba(196, 181, 253, 0.08)' },
    ],
    ribbons: [
      { y: 0.26, amp: 0.08, freq: 1.4, phase: 0.8, color: 'rgba(52, 211, 153, 0.22)', width: 110 },
      { y: 0.66, amp: 0.068, freq: 1.7, phase: 2.6, color: 'rgba(56, 189, 248, 0.22)', width: 98 },
    ],
    silkColor: 'rgba(40, 122, 146, 0.10)',
  },
  {
    id: 'velvet',
    label: 'BG: Obsidian Iris',
    isLight: false,
    dot: 'linear-gradient(135deg, #6366f1, #38bdf8)',
    css: 'radial-gradient(ellipse 80% 72% at 76% 18%, rgba(99, 102, 241, 0.42), transparent 62%), radial-gradient(ellipse 68% 62% at 16% 84%, rgba(56, 189, 248, 0.28), transparent 58%), radial-gradient(ellipse 66% 58% at 86% 84%, rgba(168, 85, 247, 0.26), transparent 60%), linear-gradient(148deg, #060812 0%, #0f172e 48%, #060a16 100%)',
    base: ['#050711', '#0e162e', '#050814'],
    orbs: [
      { x: 0.76, y: 0.18, r: 0.58, color: 'rgba(99, 102, 241, 0.52)', mid: 'rgba(67, 56, 202, 0.20)' },
      { x: 0.54, y: 0.48, r: 0.42, color: 'rgba(139, 92, 246, 0.26)', mid: 'rgba(76, 29, 149, 0.08)' },
      { x: 0.15, y: 0.84, r: 0.50, color: 'rgba(56, 189, 248, 0.36)', mid: 'rgba(14, 116, 144, 0.12)' },
      { x: 0.86, y: 0.82, r: 0.48, color: 'rgba(192, 132, 252, 0.30)', mid: 'rgba(107, 33, 168, 0.10)' },
    ],
    ribbons: [
      { y: 0.20, amp: 0.075, freq: 1.45, phase: 0.35, color: 'rgba(147, 197, 253, 0.18)', width: 84 },
      { y: 0.58, amp: 0.060, freq: 1.75, phase: 2.0, color: 'rgba(129, 140, 248, 0.16)', width: 72 },
      { y: 0.82, amp: 0.048, freq: 1.95, phase: 3.6, color: 'rgba(56, 189, 248, 0.16)', width: 64 },
    ],
    silkColor: 'rgba(216, 232, 255, 0.12)',
  },
  {
    id: 'emerald',
    label: 'BG: Nordic Aurora',
    isLight: false,
    dot: 'linear-gradient(135deg, #34d399, #38bdf8)',
    css: 'radial-gradient(ellipse 80% 70% at 74% 20%, rgba(56, 224, 178, 0.40), transparent 60%), radial-gradient(ellipse 72% 62% at 20% 80%, rgba(56, 182, 248, 0.34), transparent 60%), radial-gradient(ellipse 64% 56% at 86% 84%, rgba(232, 184, 130, 0.22), transparent 60%), linear-gradient(150deg, #051012 0%, #0d262b 48%, #061015 100%)',
    base: ['#051012', '#0e282d', '#061015'],
    orbs: [
      { x: 0.74, y: 0.20, r: 0.60, color: 'rgba(66, 232, 184, 0.46)', mid: 'rgba(26, 142, 122, 0.18)' },
      { x: 0.20, y: 0.80, r: 0.56, color: 'rgba(66, 188, 252, 0.38)', mid: 'rgba(28, 110, 174, 0.14)' },
      { x: 0.84, y: 0.82, r: 0.48, color: 'rgba(236, 190, 138, 0.26)', mid: 'rgba(176, 128, 78, 0.10)' },
    ],
    ribbons: [
      { y: 0.21, amp: 0.07, freq: 1.5, phase: 0.9, color: 'rgba(164, 248, 224, 0.22)', width: 120 },
      { y: 0.76, amp: 0.055, freq: 1.9, phase: 3.1, color: 'rgba(148, 218, 255, 0.18)', width: 92 },
    ],
    silkColor: 'rgba(198, 248, 234, 0.085)',
  },
  {
    id: 'dusk',
    label: 'BG: Amber Dusk',
    isLight: false,
    dot: 'linear-gradient(135deg, #e8b882, #a78bfa)',
    css: 'radial-gradient(ellipse 78% 68% at 74% 20%, rgba(242, 186, 128, 0.44), transparent 60%), radial-gradient(ellipse 72% 64% at 18% 78%, rgba(146, 98, 246, 0.34), transparent 60%), radial-gradient(ellipse 64% 54% at 84% 82%, rgba(236, 114, 156, 0.28), transparent 60%), linear-gradient(150deg, #0d0914 0%, #22152e 48%, #0f0a16 100%)',
    base: ['#0d0914', '#231630', '#0e0a15'],
    orbs: [
      { x: 0.74, y: 0.20, r: 0.60, color: 'rgba(246, 194, 138, 0.50)', mid: 'rgba(202, 126, 86, 0.20)' },
      { x: 0.20, y: 0.78, r: 0.56, color: 'rgba(154, 108, 255, 0.38)', mid: 'rgba(96, 62, 196, 0.14)' },
      { x: 0.84, y: 0.82, r: 0.50, color: 'rgba(244, 118, 166, 0.30)', mid: 'rgba(168, 66, 118, 0.10)' },
    ],
    ribbons: [
      { y: 0.22, amp: 0.07, freq: 1.5, phase: 0.6, color: 'rgba(255, 224, 184, 0.22)', width: 125 },
      { y: 0.76, amp: 0.055, freq: 1.85, phase: 2.7, color: 'rgba(206, 174, 255, 0.18)', width: 96 },
    ],
    silkColor: 'rgba(255, 232, 206, 0.085)',
  },
];

export function getAuroraPreset(presetId) {
  return AURORA_PRESETS.find((p) => p.id === presetId) || AURORA_PRESETS[0];
}

export function createAuroraGradientCanvas(width = 1440, height = 900, presetId = 'velvet') {
  const preset = getAuroraPreset(presetId);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(640, Math.min(1920, Math.round(width)));
  canvas.height = Math.max(400, Math.min(1200, Math.round(height)));
  const w = canvas.width;
  const h = canvas.height;
  const ctx = canvas.getContext('2d');

  // 1. ベース対角グラデーション
  const baseGrad = ctx.createLinearGradient(0, 0, w, h);
  baseGrad.addColorStop(0, preset.base[0]);
  baseGrad.addColorStop(0.48, preset.base[1]);
  baseGrad.addColorStop(1, preset.base[2]);
  ctx.fillStyle = baseGrad;
  ctx.fillRect(0, 0, w, h);

  // 2. マルチレイヤー・メッシュオーブ光彩
  const maxDim = Math.max(w, h);
  for (const orb of preset.orbs) {
    const cx = orb.x * w;
    const cy = orb.y * h;
    const rad = orb.r * maxDim;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, orb.color);
    g.addColorStop(0.46, orb.mid);
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  // 3. 澄んだオーロラ光帯リボン（過度な白ボケを抑えて透明感を強調）
  ctx.save();
  ctx.filter = `blur(${Math.round(Math.max(14, h * 0.022))}px)`;
  for (const rib of preset.ribbons) {
    ctx.beginPath();
    const steps = 48;
    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = t * w;
      const y = (rib.y + Math.sin(t * Math.PI * 2 * rib.freq + rib.phase) * rib.amp) * h;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = rib.color;
    ctx.lineWidth = rib.width * (h / 900);
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  ctx.restore();

  // 4. 繊細なシルク等高線ウェーブ（ガラス縁の厚肉ベベル屈折でプリズム状に曲がり込む）
  ctx.save();
  const count = 14;
  for (let band = 0; band < count; band++) {
    const norm = band / (count - 1);
    const baseY = (0.07 + Math.pow(norm, 1.12) * 0.87) * h;
    ctx.beginPath();
    for (let i = 0; i <= 72; i++) {
      const t = i / 72;
      const x = t * w;
      const y =
        baseY +
        Math.sin(t * Math.PI * 1.85 + band * 0.42) * (h * 0.034) +
        Math.cos(t * Math.PI * 3.1 - band * 0.25) * (h * 0.011);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = preset.silkColor;
    ctx.lineWidth = 1.1 + norm * 0.85;
    ctx.stroke();
  }
  ctx.restore();

  // 5. 四隅の自然な仕上げ（ライトモードは澄んだエアリー光彩、ダークモードは柔らかなビネット）
  const vignette = ctx.createRadialGradient(w * 0.5, h * 0.48, maxDim * 0.24, w * 0.5, h * 0.5, maxDim * 0.78);
  vignette.addColorStop(0, preset.isLight ? 'rgba(255, 255, 255, 0.14)' : 'rgba(0, 0, 0, 0)');
  vignette.addColorStop(1, preset.isLight ? 'rgba(206, 218, 240, 0.14)' : 'rgba(2, 4, 12, 0.34)');
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, w, h);

  return canvas;
}
