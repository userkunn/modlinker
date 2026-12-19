/**
 * 仕様書 §4 に基づく 0.00s 〜 12.50s の厳密なタイムライン & イージング評価器。
 *
 * - cubic-bezier(x1, y1, x2, y2) のニュートン法＋二分法ソルバー
 * - 各区間の cursor_pointer 座標・opacity 算出
 * - 初期インパルス (0.00s)、カーソル速度連動外力、再侵入波紋励起 (8.40s - 9.00s) のイベント生成
 */

export const TIMELINE_DURATION = 12.5;
export const FIXED_DT = 1 / 60;

/**
 * CSS cubic-bezier(x1, y1, x2, y2) と同等のイージング関数を生成する。
 */
export function createCubicBezier(x1, y1, x2, y2) {
  const sampleCurveX = (t) => ((1 - 3 * x2 + 3 * x1) * t + (3 * x2 - 6 * x1)) * t * t + 3 * x1 * t;
  const sampleCurveY = (t) => ((1 - 3 * y2 + 3 * y1) * t + (3 * y2 - 6 * y1)) * t * t + 3 * y1 * t;
  const sampleDerivX = (t) => (3 * (1 - 3 * x2 + 3 * x1) * t + 2 * (3 * x2 - 6 * x1)) * t + 3 * x1;

  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;

    let t = x;
    for (let i = 0; i < 6; i++) {
      const err = sampleCurveX(t) - x;
      if (Math.abs(err) < 1e-6) return sampleCurveY(t);
      const d = sampleDerivX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }

    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 16; i++) {
      const cx = sampleCurveX(t);
      if (Math.abs(cx - x) < 1e-6) break;
      if (cx < x) lo = t;
      else hi = t;
      t = (lo + hi) * 0.5;
    }
    return sampleCurveY(t);
  };
}

const EASE_ENTER = createCubicBezier(0.25, 0.1, 0.25, 1.0);
const EASE_SEG1 = createCubicBezier(0.42, 0.0, 0.58, 1.0);
const EASE_SEG2 = createCubicBezier(0.35, 0.0, 0.25, 1.0);
const EASE_EXIT = createCubicBezier(0.22, 1.0, 0.36, 1.0);
const EASE_REENTER = createCubicBezier(0.45, 0.0, 0.20, 1.0);
const EASE_DIAGONAL = createCubicBezier(0.33, 0.0, 0.25, 1.0);
const EASE_STIR = createCubicBezier(0.40, 0.0, 0.20, 1.0);
const EASE_SETTLE = createCubicBezier(0.22, 1.0, 0.36, 1.0);

const lerp = (a, b, t) => a + (b - a) * t;

/**
 * 時刻 t (0.00 〜 12.50s) における cursor_pointer の状態 (正規化ビューポート座標 0..1) を返す。
 * @param {number} t
 */
export function evaluateCursorAt(t) {
  const time = Math.max(0, Math.min(TIMELINE_DURATION, t));

  // 0.00s - 0.80s: opacity 0 -> 1, (64%, 84%) -> (62%, 78%)
  if (time < 0.80) {
    const k = EASE_ENTER(time / 0.80);
    return {
      x: lerp(0.64, 0.62, k),
      y: lerp(0.84, 0.78, k),
      opacity: k,
      injectFluid: false,
    };
  }

  // 0.80s - 2.00s: (62%, 78%) -> (52%, 73%)
  if (time < 2.00) {
    const k = EASE_SEG1((time - 0.80) / 1.20);
    return {
      x: lerp(0.62, 0.52, k),
      y: lerp(0.78, 0.73, k),
      opacity: 1,
      injectFluid: true,
    };
  }

  // 2.00s - 3.00s: (52%, 73%) -> (71%, 66%)
  if (time < 3.00) {
    const k = EASE_SEG2((time - 2.00) / 1.00);
    return {
      x: lerp(0.52, 0.71, k),
      y: lerp(0.73, 0.66, k),
      opacity: 1,
      injectFluid: true,
    };
  }

  // 3.00s - 4.00s: (71%, 66%) -> (90%, 24%) (カード右上外へ退出)
  if (time < 4.00) {
    const k = EASE_EXIT((time - 3.00) / 1.00);
    return {
      x: lerp(0.71, 0.90, k),
      y: lerp(0.66, 0.24, k),
      opacity: 1,
      injectFluid: true,
    };
  }

  // 4.00s - 8.00s: (90%, 24%) 固定 (カード外静止、流体入力 0)
  if (time < 8.00) {
    return {
      x: 0.90,
      y: 0.24,
      opacity: 1,
      injectFluid: false,
    };
  }

  // 8.00s - 9.00s: (90%, 24%) -> (41%, 76%) (左ペイン下部へ再侵入)
  if (time < 9.00) {
    const k = EASE_REENTER((time - 8.00) / 1.00);
    return {
      x: lerp(0.90, 0.41, k),
      y: lerp(0.24, 0.76, k),
      opacity: 1,
      injectFluid: true,
    };
  }

  // 9.00s - 10.00s: (41%, 76%) -> (61%, 31%) (左下から右上へ対角スワイプ)
  if (time < 10.00) {
    const k = EASE_DIAGONAL((time - 9.00) / 1.00);
    return {
      x: lerp(0.41, 0.61, k),
      y: lerp(0.76, 0.31, k),
      opacity: 1,
      injectFluid: true,
    };
  }

  // 10.00s - 11.20s: (61%, 31%) -> (55%, 45%) -> (68%, 35%) (カード中央で攪拌)
  if (time < 11.20) {
    const local = (time - 10.00) / 1.20;
    if (local < 0.5) {
      const k = EASE_STIR(local * 2.0);
      return {
        x: lerp(0.61, 0.55, k),
        y: lerp(0.31, 0.45, k),
        opacity: 1,
        injectFluid: true,
      };
    }
    const k = EASE_STIR((local - 0.5) * 2.0);
    return {
      x: lerp(0.55, 0.68, k),
      y: lerp(0.45, 0.35, k),
      opacity: 1,
      injectFluid: true,
    };
  }

  // 11.20s - 12.50s: (68%, 35%) -> (72%, 27%) (タイトル右横へ到達)
  const k = EASE_SETTLE((time - 11.20) / 1.30);
  return {
    x: lerp(0.68, 0.72, k),
    y: lerp(0.35, 0.27, k),
    opacity: 1,
    injectFluid: true,
  };
}

/**
 * 1固定ステップ (prevT -> nextT) で流体エンジンへ注入すべきインパルス群を計算する。
 * @param {number} prevT
 * @param {number} nextT
 * @param {(x: number, y: number) => { u: number, v: number }} screenToCardUv
 * @returns {Array<{ u: number, v: number, radius: number, strength: number }>}
 */
export function computeTimelineImpulses(prevT, nextT, screenToCardUv) {
  const impulses = [];

  // 0.00s 初期インパルス注入:
  // UV (0.48, 0.25) 半径 0.18・強度 0.42 / UV (0.70, 0.65) 半径 0.22・強度 0.50
  if (prevT <= 0 && nextT >= 0) {
    impulses.push({ u: 0.48, v: 0.25, radius: 0.18, strength: 0.42 });
    impulses.push({ u: 0.70, v: 0.65, radius: 0.22, strength: 0.50 });
    return impulses;
  }

  const prevCursor = evaluateCursorAt(prevT);
  const currCursor = evaluateCursorAt(nextT);

  // カーソル速度連動外力 (カードUV内かつ |v| > 0.001)
  if (currCursor.injectFluid) {
    const p0 = screenToCardUv(prevCursor.x, prevCursor.y);
    const p1 = screenToCardUv(currCursor.x, currCursor.y);
    const insideCard = p1.u >= 0 && p1.u <= 1 && p1.v >= 0 && p1.v <= 1;
    const speed = Math.hypot(p1.u - p0.u, p1.v - p0.v);

    if (insideCard && speed > 0.001) {
      // 仕様書 §5: F(u) = clamp(|v| * 2.2, 0.08, 0.45) * exp(-||u - p_c||^2 / (2 * 0.055^2))
      const strength = Math.min(0.45, Math.max(0.08, speed * 2.2));
      impulses.push({ u: p1.u, v: p1.v, radius: 0.055, strength });
    } else if (prevT < 3.45 && nextT >= 3.45) {
      // 退出点 (1.0, 0.28) 付近の余波
      impulses.push({ u: 0.96, v: 0.28, radius: 0.075, strength: 0.26 });
    }
  }

  // 8.40s - 9.00s: UV (0.34, 0.81) および (0.72, 0.68) へ波紋励起 (A = 0.45)
  if (prevT < 8.45 && nextT >= 8.45) {
    impulses.push({ u: 0.34, v: 0.81, radius: 0.11, strength: 0.45 });
  }
  if (prevT < 8.68 && nextT >= 8.68) {
    impulses.push({ u: 0.72, v: 0.68, radius: 0.12, strength: 0.45 });
  }

  return impulses;
}
