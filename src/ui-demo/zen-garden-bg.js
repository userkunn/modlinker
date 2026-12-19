/**
 * 動画リファレンス (00:00-00:12) 準拠のフォトリアル枯山水（白川砂＋自然石）背景ジェネレーター。
 *
 * - 緻密で繊細な白川砂の熊手筋（34本程度の緩やかな遠近曲線）＋リアルな砂粒マイクログレイン
 * - マットな自然石の質感を持つ2つの暗い楕円石（プラスチック的な過度な艶・人工的段差を排除）
 * - 左上方からの柔らかく暖かな自然光と自然な被写界深度ボケ
 */

const clamp = (v, min, max) => (v < min ? min : v > max ? max : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (e0, e1, x) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

function hash2(ix, iy) {
  let n = Math.imul(ix, 374761393) + Math.imul(iy, 668265263);
  n = (n ^ (n >>> 13)) >>> 0;
  n = Math.imul(n, 1274126177) >>> 0;
  return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
}

function valueNoise2D(x, y) {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
  return lerp(lerp(a, b, ux), lerp(c, d, ux), uy);
}

function fbm2D(x, y, octaves = 4) {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * valueNoise2D(x * freq, y * freq);
    freq *= 2.03;
    amp *= 0.5;
  }
  return value;
}

function naturalStoneField(u, v, stone) {
  const cosA = Math.cos(stone.rot);
  const sinA = Math.sin(stone.rot);
  const du = u - stone.cx;
  const dv = v - stone.cy;
  const ru = du * cosA + dv * sinA;
  const rv = -du * sinA + dv * cosA;
  const nx = ru / stone.rx;
  const ny = rv / stone.ry;
  const ang = Math.atan2(ny, nx);
  // 自然石らしい緩やかな非対称輪郭
  const contour =
    0.042 * Math.sin(ang * 2.0 + stone.seed) +
    0.028 * Math.cos(ang * 3.0 - stone.seed * 1.3) +
    0.015 * Math.sin(ang * 5.0 + stone.seed * 0.5) +
    (valueNoise2D(u * 10.0 + stone.seed, v * 10.0) - 0.5) * 0.035;
  const dist = Math.hypot(nx, ny) + contour;
  return { dist, dx: nx, dy: ny };
}

export function createZenGardenCanvas(width = 1440, height = 900) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(width, height);
  const data = img.data;

  // 動画フレーム準拠の石配置
  const stoneLeft = { cx: 0.065, cy: 0.445, rx: 0.172, ry: 0.112, rot: -0.06, seed: 1.1 };
  const stoneRight = { cx: 0.825, cy: 0.572, rx: 0.232, ry: 0.152, rot: 0.05, seed: 3.1 };
  const stoneFarRight = { cx: 1.02, cy: 0.21, rx: 0.14, ry: 0.085, rot: -0.08, seed: 4.5 };

  // 本物の白川砂の落ち着いた自然色パレット（過度な黒溝を抑え上品な明暗に）
  const sandValley = [78, 75, 70];
  const sandShadow = [128, 124, 116];
  const sandMid = [168, 164, 155];
  const sandLight = [210, 205, 196];
  const sandPeak = [229, 224, 214];

  const rockCore = [24, 24, 23];
  const rockMid = [48, 47, 45];
  const rockLight = [78, 76, 72];

  // 左上方からの自然な平行光
  const lx = -0.44;
  const ly = -0.76;
  const lz = 0.48;

  function evalSandHeight(u, v) {
    // 遠近パース: 奥ほど細かく、手前ほどわずかに広く
    const perspV = Math.pow(clamp(v * 0.94 + 0.06, 0.01, 1.15), 0.72);
    // 緩やかな斜め曲線フロー（動画の左下→右上の緩やかな砂紋）
    const curve =
      -0.058 * (u - 0.5) +
      0.028 * Math.sin(u * Math.PI * 1.4 - 0.4) +
      0.008 * Math.cos(u * Math.PI * 2.7 + v * 1.8);

    // 繊細な 32〜34 本の熊手筋
    const phase = (perspV * 31.0 + curve * 15.0) * Math.PI * 2.0;
    // わずかに手仕事感のある砂紋のゆらぎ
    const rakeJitter = (fbm2D(u * 6.5, v * 5.0, 2) - 0.5) * 0.45;
    const baseGroove = Math.sin(phase + rakeJitter) * 0.62 - Math.cos((phase + rakeJitter) * 2.0) * 0.08;

    // 石の周囲を滑らかに回り込む砂紋（急な段差を出さない広い遷移）
    const fL = naturalStoneField(u, v, stoneLeft);
    const fR = naturalStoneField(u, v, stoneRight);

    const ringL = Math.sin((fL.dist - 1.0) * 26.0) * 0.60;
    const ringR = Math.sin((fR.dist - 1.0) * 32.0) * 0.62;

    const inflL = (1.0 - smoothstep(1.06, 1.75, fL.dist)) * smoothstep(0.95, 1.12, fL.dist);
    const inflR = (1.0 - smoothstep(1.05, 1.68, fR.dist)) * smoothstep(0.95, 1.10, fR.dist);

    let h = baseGroove;
    h = lerp(h, ringL, inflL * 0.72);
    h = lerp(h, ringR, inflR * 0.76);

    // 細かい砂利・小石粒の自然な起伏（プラスチック感を完全に消す）
    const focus = smoothstep(0.02, 0.34, v);
    const sandBump = (fbm2D(u * 95.0, v * 68.0, 3) - 0.5) * 0.38 * focus;
    return h * (0.48 + 0.52 * focus) + sandBump;
  }

  const epsU = 1.25 / width;
  const epsV = 1.25 / height;

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const topSoft = smoothstep(0.38, 0.0, v);

    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const idx = (y * width + x) * 4;

      const fL = naturalStoneField(u, v, stoneLeft);
      const fR = naturalStoneField(u, v, stoneRight);
      const fFR = naturalStoneField(u, v, stoneFarRight);

      const maskL = 1.0 - smoothstep(0.985, 1.014, fL.dist);
      const maskR = 1.0 - smoothstep(0.988, 1.012, fR.dist);
      const maskFR = (1.0 - smoothstep(0.90, 1.08, fFR.dist)) * 0.65;
      const stoneMask = Math.max(maskL, maskR, maskFR);

      let sr = sandMid[0];
      let sg = sandMid[1];
      let sb = sandMid[2];

      if (stoneMask < 0.996) {
        const hC = evalSandHeight(u, v);
        const hR = evalSandHeight(u + epsU, v);
        const hD = evalSandHeight(u, v + epsV);

        const gx = (hR - hC) * 2.8;
        const gy = (hD - hC) * 4.4;
        const inv = 1.0 / Math.hypot(gx, gy, 1.0);
        const nx = -gx * inv;
        const ny = -gy * inv;
        const nz = inv;

        const ndotl = clamp(nx * lx + ny * ly + nz * lz, 0.0, 1.0);
        const lightGrad = clamp(1.06 - u * 0.13 - v * 0.10 + topSoft * 0.10, 0.76, 1.12);
        let shade = clamp((0.22 + ndotl * 0.88 + hC * 0.10) * lightGrad, 0.0, 1.0);

        // 柔らかい石の落ち影と接地AO
        const shL = naturalStoneField(u - 0.030, v - 0.036, { ...stoneLeft, rx: stoneLeft.rx * 1.04, ry: stoneLeft.ry * 1.08 }).dist;
        const shR = naturalStoneField(u - 0.048, v - 0.056, { ...stoneRight, rx: stoneRight.rx * 1.04, ry: stoneRight.ry * 1.08 }).dist;
        const castL = 1.0 - smoothstep(0.86, 1.24, shL);
        const castR = 1.0 - smoothstep(0.84, 1.28, shR);
        const aoL = 1.0 - smoothstep(0.97, 1.13, fL.dist);
        const aoR = 1.0 - smoothstep(0.97, 1.12, fR.dist);

        const shadowMul = clamp(1.0 - Math.max(castL * 0.54, castR * 0.62) - aoL * 0.26 - aoR * 0.28, 0.14, 1.0);
        shade *= shadowMul;

        // 本物の白川砂らしい粒状ノイズ（細粒＋微粒の2層）
        const fineGrain = (hash2(x * 3 + 7, y * 3 + 19) - 0.5) * 0.095;
        const coarseGrain = (valueNoise2D(x * 0.35, y * 0.35) - 0.5) * 0.07;
        shade = clamp(shade + fineGrain + coarseGrain, 0.0, 1.0);

        if (shade < 0.25) {
          const t = shade / 0.25;
          sr = lerp(sandValley[0], sandShadow[0], t);
          sg = lerp(sandValley[1], sandShadow[1], t);
          sb = lerp(sandValley[2], sandShadow[2], t);
        } else if (shade < 0.54) {
          const t = (shade - 0.25) / 0.29;
          sr = lerp(sandShadow[0], sandMid[0], t);
          sg = lerp(sandShadow[1], sandMid[1], t);
          sb = lerp(sandShadow[2], sandMid[2], t);
        } else if (shade < 0.85) {
          const t = (shade - 0.54) / 0.31;
          sr = lerp(sandMid[0], sandLight[0], t);
          sg = lerp(sandMid[1], sandLight[1], t);
          sb = lerp(sandMid[2], sandLight[2], t);
        } else {
          const t = (shade - 0.85) / 0.15;
          sr = lerp(sandLight[0], sandPeak[0], t);
          sg = lerp(sandLight[1], sandPeak[1], t);
          sb = lerp(sandLight[2], sandPeak[2], t);
        }
      }

      if (stoneMask > 0.004) {
        const active = maskR >= maskL && maskR >= maskFR ? fR : maskL >= maskFR ? fL : fFR;
        const r2 = clamp(active.dist * active.dist, 0.0, 0.996);
        const domeZ = Math.sqrt(Math.max(0.02, 1.0 - r2));

        // マットな自然石の凹凸と石目（プラスチック光沢を抑えリアルな岩肌に）
        const rockMacro = fbm2D(u * 16.0 + 2.3, v * 16.0 + 5.1, 4);
        const rockDetail = fbm2D(u * 64.0 + 9.1, v * 64.0 + 3.7, 3);
        const rockMX = fbm2D((u + 0.004) * 16.0 + 2.3, v * 16.0 + 5.1, 4);
        const rockMY = fbm2D(u * 16.0 + 2.3, (v + 0.004) * 16.0 + 5.1, 4);

        const rnx = active.dx * 0.78 + (rockMacro - rockMX) * 3.8;
        const rny = active.dy * 0.78 + (rockMacro - rockMY) * 3.8;
        const rnz = domeZ * 0.90 + 0.22;
        const rInv = 1.0 / Math.hypot(rnx, rny, rnz);
        const nnx = rnx * rInv;
        const nny = rny * rInv;
        const nnz = rnz * rInv;

        const diffuse = clamp(nnx * lx + nny * ly + nnz * lz, 0.0, 1.0);
        const bottomAO = smoothstep(0.08, 0.96, active.dy) * 0.36;
        const mineral = (rockDetail - 0.5) * 0.22 + (hash2(x * 5 + 11, y * 5 + 23) - 0.5) * 0.065;

        // マットな自然石の明度
        const rockT = clamp(0.10 + diffuse * 0.74 - bottomAO + mineral, 0.0, 1.0);

        let rr, rg, rb;
        if (rockT < 0.48) {
          const t = rockT / 0.48;
          rr = lerp(rockCore[0], rockMid[0], t);
          rg = lerp(rockCore[1], rockMid[1], t);
          rb = lerp(rockCore[2], rockMid[2], t);
        } else {
          const t = (rockT - 0.48) / 0.52;
          rr = lerp(rockMid[0], rockLight[0], t);
          rg = lerp(rockMid[1], rockLight[1], t);
          rb = lerp(rockMid[2], rockLight[2], t);
        }

        sr = lerp(sr, rr, stoneMask);
        sg = lerp(sg, rg, stoneMask);
        sb = lerp(sb, rb, stoneMask);
      }

      data[idx] = sr | 0;
      data[idx + 1] = sg | 0;
      data[idx + 2] = sb | 0;
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(img, 0, 0);

  // 奥（画面上部34%）に自然な被写界深度ボケをグラデーション合成
  const blurCanvas = document.createElement('canvas');
  blurCanvas.width = width;
  blurCanvas.height = height;
  const bctx = blurCanvas.getContext('2d');
  bctx.filter = 'blur(7px)';
  bctx.drawImage(canvas, 0, 0);

  const dofMask = document.createElement('canvas');
  dofMask.width = width;
  dofMask.height = height;
  const mctx = dofMask.getContext('2d');
  mctx.drawImage(blurCanvas, 0, 0);
  mctx.globalCompositeOperation = 'destination-in';
  const gDof = mctx.createLinearGradient(0, 0, 0, height * 0.36);
  gDof.addColorStop(0, 'rgba(0,0,0,0.88)');
  gDof.addColorStop(0.5, 'rgba(0,0,0,0.38)');
  gDof.addColorStop(1, 'rgba(0,0,0,0)');
  mctx.fillStyle = gDof;
  mctx.fillRect(0, 0, width, height);

  ctx.drawImage(dofMask, 0, 0);

  // 左上方からの暖かな自然太陽光
  const sunGlow = ctx.createRadialGradient(width * 0.24, height * 0.04, 0, width * 0.28, height * 0.14, width * 0.78);
  sunGlow.addColorStop(0, 'rgba(255, 246, 230, 0.16)');
  sunGlow.addColorStop(0.5, 'rgba(255, 240, 218, 0.03)');
  sunGlow.addColorStop(1, 'rgba(10, 12, 14, 0.08)');
  ctx.fillStyle = sunGlow;
  ctx.fillRect(0, 0, width, height);

  return canvas;
}

export function createMinimalDarkBgCanvas(width = 1440, height = 900) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(width * 0.38, height * 0.25, 40, width * 0.5, height * 0.5, width * 0.78);
  grad.addColorStop(0, '#2a2d34');
  grad.addColorStop(0.55, '#191b20');
  grad.addColorStop(1, '#0e1014');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);
  return canvas;
}

export function createQueueThumbnail(kind, size = 96) {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (kind === 'stone-water') {
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#c7cdd1');
    grad.addColorStop(0.5, '#8d979c');
    grad.addColorStop(1, '#586268');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
    ctx.lineWidth = Math.max(1, size * 0.02);
    for (let i = 1; i <= 4; i++) {
      ctx.beginPath();
      ctx.ellipse(size * 0.56, size * 0.58, size * 0.14 * i, size * 0.09 * i, -0.2, 0, Math.PI * 2);
      ctx.stroke();
    }

    const rockGrad = ctx.createRadialGradient(size * 0.42, size * 0.40, size * 0.04, size * 0.48, size * 0.52, size * 0.34);
    rockGrad.addColorStop(0, '#f4f2ee');
    rockGrad.addColorStop(0.65, '#c5c1ba');
    rockGrad.addColorStop(1, '#797772');
    ctx.fillStyle = rockGrad;
    ctx.beginPath();
    ctx.ellipse(size * 0.48, size * 0.52, size * 0.28, size * 0.21, -0.25, 0, Math.PI * 2);
    ctx.fill();
  } else if (kind === 'moss') {
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#5a7846');
    grad.addColorStop(0.55, '#3b5630');
    grad.addColorStop(1, '#1e2f19');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    for (let i = 0; i < 42; i++) {
      const px = hash2(i, 11) * size;
      const py = hash2(i, 29) * size;
      const r = size * (0.06 + hash2(i, 47) * 0.14);
      const bright = hash2(i, 61);
      const g = ctx.createRadialGradient(px - r * 0.25, py - r * 0.25, 0, px, py, r);
      if (bright > 0.55) {
        g.addColorStop(0, 'rgba(154, 188, 102, 0.65)');
        g.addColorStop(1, 'rgba(54, 82, 40, 0)');
      } else {
        g.addColorStop(0, 'rgba(32, 54, 24, 0.65)');
        g.addColorStop(1, 'rgba(20, 35, 16, 0)');
      }
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(px, py, r, 0, Math.PI * 2);
      ctx.fill();
    }
  } else {
    const grad = ctx.createLinearGradient(0, 0, size, size);
    grad.addColorStop(0, '#2b2421');
    grad.addColorStop(0.5, '#1d1c1e');
    grad.addColorStop(1, '#131618');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const glow = ctx.createRadialGradient(size * 0.52, size * 0.48, size * 0.04, size * 0.52, size * 0.48, size * 0.46);
    glow.addColorStop(0, 'rgba(242, 140, 74, 0.55)');
    glow.addColorStop(0.5, 'rgba(196, 84, 42, 0.24)');
    glow.addColorStop(1, 'rgba(19, 22, 24, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, size, size);

    ctx.save();
    ctx.translate(size * 0.52, size * 0.52);
    ctx.rotate(-0.55);
    const koiGrad = ctx.createLinearGradient(-size * 0.34, 0, size * 0.34, 0);
    koiGrad.addColorStop(0, '#f3ede4');
    koiGrad.addColorStop(0.32, '#ef7b3c');
    koiGrad.addColorStop(0.72, '#d84f26');
    koiGrad.addColorStop(1, '#f4b572');
    ctx.fillStyle = koiGrad;
    ctx.beginPath();
    ctx.moveTo(-size * 0.34, 0);
    ctx.quadraticCurveTo(-size * 0.05, -size * 0.18, size * 0.26, -size * 0.04);
    ctx.lineTo(size * 0.38, -size * 0.13);
    ctx.lineTo(size * 0.33, 0);
    ctx.lineTo(size * 0.38, size * 0.13);
    ctx.lineTo(size * 0.26, size * 0.04);
    ctx.quadraticCurveTo(-size * 0.05, size * 0.18, -size * 0.34, 0);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }

  return canvas;
}
