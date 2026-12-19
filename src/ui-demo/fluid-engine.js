/**
 * リキッドグラス WebGL2 光学屈折エンジン（UI仕様書 §5 & リファレンス画像準拠・メニスカス彫刻ガラス版）。
 *
 * 特徴:
 * - 水しぶきのアニメーションは排し、1枚のシームレス角丸ガラス板 (sdRoundedBox) の表面に
 *   「厚肉クリスタルガラスの滑らかなメニスカス曲面・有機的うねり・外周ベベル」を常設
 * - 円形クレーター/ドーナツ状のアーティファクトを完全に排し、滑らかな単調段差（メニスカス高原）と
 *   緩やかな凸レンズ曲面により、透明度の高い本物の溶融リキッドグラス屈折を実現
 * - 仕様書 §5 準拠の光学モデル:
 *   - 動的ぼかし: 平坦部は上品なすりガラス (3.8px)、屈折の強いレンズ曲面 (|N_xy| > 0.30) は鮮明 (0.35px) へ補間
 *   - スネルの法則ベースの強い背景屈折 + RGB 3波長プリズム色収差
 *   - 光源 L = normalize(-0.45, 0.65, 0.80) による極細・高輝度の鏡面稜線とフレネル縁取り
 *   - 左ペイン漆黒ガラス上には黒曜石のように艶やかな極細の白ハイライト弧を再現
 *   - つなぎ目のくぼみ・縦線ゼロのシームレスな左右遷移
 */

const FULLSCREEN_VERT = `#version 300 es
precision highp float;
out vec2 vUv;
void main() {
  vec2 pos = vec2((gl_VertexID == 1) ? 3.0 : -1.0, (gl_VertexID == 2) ? 3.0 : -1.0);
  gl_Position = vec4(pos, 0.0, 1.0);
  vec2 ndcUv = pos * 0.5 + 0.5;
  vUv = vec2(ndcUv.x, 1.0 - ndcUv.y);
}
`;

const GLASS_FRAG = `#version 300 es
precision highp float;

in vec2 vUv; // (0,0)=左上, (1,1)=右下
out vec4 outColor;

uniform sampler2D uBgTex;
uniform sampler2D uUiTex;

uniform vec2 uResolution;
uniform vec4 uCardRect;       // (left, top, width, height) in normalized [0,1]
uniform float uCornerRadius;
uniform float uPaneSplitX;
uniform float uRefractionGain;
uniform float uTransparentBg;
uniform float uLightMode;
uniform float uUnifiedGlass;
uniform float uWindowRadius;

float sdRoundedBox(vec2 p, vec2 b, float r) {
  vec2 q = abs(p) - b + vec2(r);
  return min(max(q.x, q.y), 0.0) + length(max(q, 0.0)) - r;
}

float smin(float a, float b, float k) {
  float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
  return mix(b, a, h) - k * h * (1.0 - h);
}

/**
 * リファレンス画像準拠の「厚肉クリスタル・メニスカス（液体レンズ段差）」高さ場 H(cardUv)。
 *
 * 構造:
 * 1. 主メニスカス曲面: 左下黒ガラス (0.25, 0.76) へ優雅に食い込む三日月カーブから、
 *    中央下 (0.48, 0.68) を経て右中段 (0.76, 0.44) 〜 右端 (1.02, 0.34) へ斜めに駆け上がる
 *    単調な液体メニスカス高原 (tanh 段差 + 緩やかな凸ドーム)。
 *    → 境界線に沿った狭い帯だけに鋭い勾配が生じ、極細の艶やかな白ハイライト線と強い屈折が発生。
 *    → 中心に凹みやリングを作らないため、目玉/金属ドーナツ状の不自然な反射はゼロ。
 * 2. 左ペイン下部の2重リップル（リファレンス画像左下・黒曜石ガラス上の艶弧）
 * 3. 上端中央 (0.50, -0.02) の控えめなガラスレンズ（タイトルに被らない上縁のみ）
 */
float evalLiquidGlassHeight(vec2 uv, float aspect) {
  // ① 単一の美しいS字メニスカス境界（左下の漆黒ガラスから中央下を経て右中段へ駆け上がる1本の液体ガラス前線）
  float diagCurveY = 0.74
    - 0.43 * smoothstep(0.24, 0.96, uv.x)
    + 0.045 * sin((uv.x - 0.32) * 7.0);

  // 境界からの符号付き距離（曲線より右下側が負 = 厚肉クリスタルレンズ領域）
  float dDiag = diagCurveY - uv.y;

  // 左ペイン下部へ優雅に巻き込む滑らかな湾曲
  vec2 pLeftLobe = vec2((uv.x - 0.36) * aspect, (uv.y - 0.78) * 1.04);
  float dLeftLobe = length(pLeftLobe) - 0.23;

  // 単一メニスカス境界として滑らかに統合
  float dMainPool = smin(dDiag, dLeftLobe, 0.18);

  // メニスカス断面（最大勾配が Blinn-Phong ハーフベクトル角度 ≈ 0.48 に一致する単一ピーク設計 → 二重線ゼロ！）
  float meniscusStep = 0.5 - 0.5 * tanh(dMainPool / 0.062);
  float innerDome = 0.24 * (1.0 - exp(-max(-dMainPool, 0.0) / 0.22));
  float leftFade = smoothstep(0.06, 0.24, uv.x);
  float mainGlass = (meniscusStep * 0.78 + innerDome) * leftFade;

  // ② 左下黒曜石ペインの開いた三日月波紋（両側が 0 へ減衰する純ガウス稜線のため矩形エッジが一切出ない）
  float arcX = 0.24 + 0.75 * pow(uv.y - 0.76, 2.0);
  float dOpenArc = (uv.x - arcX) / 0.052;
  float arcSpan = smoothstep(0.56, 0.70, uv.y) * (1.0 - smoothstep(0.84, 0.95, uv.y));
  float obsidianRipple = exp(-dOpenArc * dOpenArc) * arcSpan * 0.24;

  // ③ 上端中央の控えめなエッジレンズ（上縁 y=0.00..0.08 のみ）
  vec2 pTopEdge = vec2((uv.x - 0.49) * aspect * 0.76, (uv.y + 0.038) * 1.65);
  float dTopEdge = length(pTopEdge) - 0.13;
  float topEdgeLens = (0.5 - 0.5 * tanh(dTopEdge / 0.055)) * 0.34;

  // ④ 全体のごく微細な手吹きクリスタルガラスの揺らぎ
  float subtleWave = 0.018 * sin(uv.x * 5.0 + uv.y * 3.2) * cos(uv.y * 3.9 - uv.x * 2.5);

  return mainGlass + obsidianRipple + topEdgeLens + subtleWave;
}

// 動的ぼかし半径に応じた13タップ円盤ガウシアン背景サンプリング
vec3 sampleBlurredBg(vec2 uv, float radiusPx) {
  vec2 cUv = clamp(uv, 0.001, 0.999);
  if (radiusPx < 0.55) {
    return texture(uBgTex, cUv).rgb;
  }
  vec2 px = radiusPx / uResolution;
  vec3 acc = texture(uBgTex, cUv).rgb * 0.16;

  const vec2 inner[4] = vec2[4](
    vec2( 0.45,  0.00), vec2(-0.45,  0.00),
    vec2( 0.00,  0.45), vec2( 0.00, -0.45)
  );
  for (int i = 0; i < 4; i++) {
    acc += texture(uBgTex, clamp(cUv + inner[i] * px, 0.001, 0.999)).rgb * 0.11;
  }

  const vec2 outer[8] = vec2[8](
    vec2( 1.000,  0.000), vec2( 0.707,  0.707),
    vec2( 0.000,  1.000), vec2(-0.707,  0.707),
    vec2(-1.000,  0.000), vec2(-0.707, -0.707),
    vec2( 0.000, -1.000), vec2( 0.707, -0.707)
  );
  for (int i = 0; i < 8; i++) {
    acc += texture(uBgTex, clamp(cUv + outer[i] * px, 0.001, 0.999)).rgb * 0.05;
  }
  return acc;
}

// 3波長 RGB スネルの法則による厚肉リキッドグラス屈折（繊細なプリズム色収差付き）
vec3 sampleSnellRefractedBg(vec2 screenUv, vec3 N, float thickness, float blurRadius) {
  vec3 I = vec3(0.0, 0.0, -1.0);

  vec3 tR = refract(I, N, 1.0 / 1.38);
  vec3 tG = refract(I, N, 1.0 / 1.43);
  vec3 tB = refract(I, N, 1.0 / 1.48);

  if (length(tR) < 0.001) tR = vec3(N.xy, -0.28);
  if (length(tG) < 0.001) tG = vec3(N.xy, -0.28);
  if (length(tB) < 0.001) tB = vec3(N.xy, -0.28);

  vec2 offR = clamp(vec2(tR.x, -tR.y) / max(-tR.z, 0.28) * thickness * uRefractionGain, vec2(-0.18), vec2(0.18));
  vec2 offG = clamp(vec2(tG.x, -tG.y) / max(-tG.z, 0.28) * thickness * uRefractionGain, vec2(-0.18), vec2(0.18));
  vec2 offB = clamp(vec2(tB.x, -tB.y) / max(-tB.z, 0.28) * thickness * uRefractionGain, vec2(-0.18), vec2(0.18));

  float r = sampleBlurredBg(screenUv + offR, blurRadius).r;
  float g = sampleBlurredBg(screenUv + offG, blurRadius).g;
  float b = sampleBlurredBg(screenUv + offB, blurRadius).b;
  return vec3(r, g, b);
}

// 急峻なガラスメニスカス稜線だけに極細のスタジオ環境反射を与える
vec3 sampleEnvironment(vec3 R) {
  vec3 keyDir = normalize(vec3(-0.45, 0.65, 0.61));
  float keyGlint = pow(max(dot(R, keyDir), 0.0), 80.0);
  vec3 rimDir = normalize(vec3(0.40, -0.58, 0.70));
  float rimGlint = pow(max(dot(R, rimDir), 0.0), 64.0) * 0.35;
  return vec3(1.0, 0.995, 0.985) * keyGlint * 0.85
       + vec3(0.90, 0.97, 1.0) * rimGlint;
}

void main() {
  float scaleY = uResolution.y / 900.0;
  vec3 bgColor = texture(uBgTex, vUv).rgb;

  vec2 pixelPos = vUv * uResolution;
  vec2 cardCenter = (uCardRect.xy + uCardRect.zw * 0.5) * uResolution;
  vec2 cardHalfSize = (uCardRect.zw * 0.5) * uResolution;
  float radiusPx = uCornerRadius;

  vec2 relPos = pixelPos - cardCenter;
  // 1枚の完全な角丸長方形（つなぎ目のくぼみなし）
  float dist = sdRoundedBox(relPos, cardHalfSize, radiusPx);

  // 外周ドロップシャドウ（浮遊感のある柔らかい影）
  float shadowDist = sdRoundedBox(relPos - vec2(0.0, 22.0 * scaleY), cardHalfSize, radiusPx);
  float shadowSpread = 60.0 * scaleY;
  float shadowOpacity = mix(0.42, 0.18, uLightMode);
  vec3 shadowColor = mix(vec3(0.0), vec3(0.05, 0.13, 0.20), uLightMode);
  float shadowAlpha = shadowOpacity * exp(-max(shadowDist, 0.0) / (shadowSpread * 0.42)) * smoothstep(shadowSpread * 1.4, -4.0, shadowDist);

  // ウィンドウ外周のアンチエイリアス角丸マスク（Tauri 透明ウィンドウの四隅を美しく丸める）
  float windowAlpha = 1.0;
  if (uWindowRadius > 0.5) {
    float winDist = sdRoundedBox(pixelPos - uResolution * 0.5, uResolution * 0.5, uWindowRadius);
    windowAlpha = 1.0 - smoothstep(-0.85, 0.85, winDist);
    if (windowAlpha <= 0.001) {
      outColor = vec4(0.0);
      return;
    }
  }

  if (dist > 1.5) {
    if (uTransparentBg > 0.5) {
      outColor = vec4(shadowColor, shadowAlpha * 0.85 * windowAlpha);
    } else {
      outColor = vec4(mix(bgColor, shadowColor, shadowAlpha), windowAlpha);
    }
    return;
  }

  vec2 cardUv = (vUv - uCardRect.xy) / uCardRect.zw;
  float cardAspect = (uCardRect.z * uResolution.x) / max(uCardRect.w * uResolution.y, 1.0);

  // ① メニスカス高さ場 H から法線を算出（最大勾配をハーフベクトル角 0.46〜0.52 に整合させて単一稜線ハイライトを実現）
  float eps = 0.004;
  float hC = evalLiquidGlassHeight(cardUv, cardAspect);
  float hL = evalLiquidGlassHeight(cardUv - vec2(eps, 0.0), cardAspect);
  float hR = evalLiquidGlassHeight(cardUv + vec2(eps, 0.0), cardAspect);
  float hU = evalLiquidGlassHeight(cardUv - vec2(0.0, eps), cardAspect);
  float hD = evalLiquidGlassHeight(cardUv + vec2(0.0, eps), cardAspect);

  vec2 liquidSlope = vec2((hL - hR) / (2.0 * eps), (hD - hU) / (2.0 * eps)) * 0.088;

  // ② カード外周の厚肉ガラスベベル屈折（外周18pxに美しい光学レンズ屈折）
  vec2 epsGrad = vec2(1.4, 0.0);
  vec2 sdfGrad = normalize(vec2(
    sdRoundedBox(relPos + epsGrad.xy, cardHalfSize, radiusPx) -
    sdRoundedBox(relPos - epsGrad.xy, cardHalfSize, radiusPx),
    sdRoundedBox(relPos + epsGrad.yx, cardHalfSize, radiusPx) -
    sdRoundedBox(relPos - epsGrad.yx, cardHalfSize, radiusPx)
  ) + vec2(1e-5));

  float edgeDepth = max(-dist, 0.0);
  float bevelBand = exp(-edgeDepth / (17.0 * scaleY));
  float outerLip = exp(-edgeDepth / (4.0 * scaleY));
  vec2 bevelSlope = vec2(sdfGrad.x, -sdfGrad.y) * (bevelBand * 0.52 + outerLip * 0.46);

  vec3 Nliquid = normalize(vec3(liquidSlope, 1.0));
  vec3 N = normalize(vec3(liquidSlope + bevelSlope, 1.0));
  float liquidMag = length(Nliquid.xy);

  // ③ 左ペイン→右ペインの遷移（uUnifiedGlass=1 のときは全面1枚の完全クリアガラスパネル！）
  float seamSoft = 0.052;
  float paneRightMask = smoothstep(uPaneSplitX - seamSoft, uPaneSplitX + seamSoft * 0.72, cardUv.x);
  float rightMask = mix(paneRightMask, 1.0, uUnifiedGlass);

  // ④ 仕様書 §5 の動的ぼかし:
  // 平坦部は上品なすりガラス (3.8px)、メニスカスレンズ内部＆強屈折帯は鮮明 (0.35px) へ補間
  float lensClarity = clamp(max(liquidMag / 0.24, smoothstep(0.32, 0.74, hC) * 0.85), 0.0, 1.0);
  float dynamicBlur = mix(3.8, 0.35, lensClarity) * scaleY;
  float blurRadius = mix(dynamicBlur * 1.15, dynamicBlur, rightMask);

  // ⑤ 3波長 RGB スネルの法則による厚肉リキッドグラス屈折（単一稜線のまま十分な光学屈折を確保）
  float glassThickness = 0.085 + max(hC, 0.0) * 0.165;
  vec3 refractedBg = (uTransparentBg > 0.5)
    ? mix(vec3(0.03, 0.04, 0.06), vec3(0.16, 0.19, 0.24), rightMask)
    : sampleSnellRefractedBg(vUv, N, glassThickness, blurRadius);

  // ⑥ 光学コントラスト: メニスカス急斜面の影側に繊細な屈折陰影を乗せてガラスの立体感を際立たせる
  vec3 V = vec3(0.0, 0.0, 1.0);
  vec3 L = normalize(vec3(-0.45, 0.65, 0.80));
  vec3 H = normalize(L + V);
  vec3 R = reflect(-V, N);

  float ridgeCrease = smoothstep(0.18, 0.48, liquidMag) * clamp(0.42 - dot(Nliquid.xy, L.xy) * 0.90, 0.0, 1.0);
  vec3 creaseTint = mix(vec3(0.62, 0.68, 0.76), vec3(0.76, 0.87, 0.91), uLightMode);
  refractedBg = mix(refractedBg, refractedBg * creaseTint, ridgeCrease * mix(0.46, 0.34, uLightMode));

  // ⑦ 左右ペイン背景ティント（全面クリアガラス時は左サイドバーも黒くせず、極薄の繊細なフロスト層のみ）
  vec3 leftTintColor = vec3(5.0, 7.0, 11.0) / 255.0;
  float leftTintAlpha = mix(0.92, 0.94, uLightMode);

  vec3 rightTintColor = mix(vec3(0.94, 0.97, 1.0), vec3(0.985, 0.996, 0.998), uLightMode);
  float rightTintAlpha = mix(0.045, 0.13, uLightMode);

  vec3 tintedLeft = mix(refractedBg, leftTintColor, leftTintAlpha);
  vec3 tintedRight = mix(refractedBg, rightTintColor, rightTintAlpha);
  vec3 glassColor = mix(tintedLeft, tintedRight, rightMask);

  // 全面クリアガラス時、サイドバー領域にだけ上品な +4% の極薄フロスト層で自然な領域感を作る
  float unifiedSidebarMask = uUnifiedGlass * (1.0 - smoothstep(uPaneSplitX - 0.004, uPaneSplitX + 0.004, cardUv.x));
  vec3 sidebarVeil = mix(vec3(0.08, 0.11, 0.18), vec3(1.0, 1.0, 1.0), uLightMode);
  glassColor = mix(glassColor, sidebarVeil, unifiedSidebarMask * mix(0.10, 0.16, uLightMode));

  // ⑧ 仕様書 §5 準拠の単一・極細スペキュラー (^56.0) + フレネル (^3.2) + 環境光反射
  float NdotV = max(dot(N, V), 0.0);
  float fresnel = pow(1.0 - NdotV, 3.2);
  vec3 envRefl = sampleEnvironment(R);

  // 急勾配のメニスカス縁またはカード外周ベベルのみに厳格にゲート
  float liquidEdgeGate = smoothstep(0.18, 0.44, liquidMag);
  float bevelEdgeGate = clamp(outerLip * 0.92 + bevelBand * 0.28, 0.0, 1.0);
  float sharpGate = max(liquidEdgeGate, bevelEdgeGate);

  // 仕様書 §5 の鏡面スペキュラー (^56.0 * 0.78) + 高光沢芯 (^112.0) による単一の一本ハイライト線
  float I_spec = (pow(max(dot(N, H), 0.0), 56.0) * 0.78 + pow(max(dot(N, H), 0.0), 112.0) * 0.52) * sharpGate;
  float I_fresnel = fresnel * 0.42 * sharpGate * smoothstep(0.24, 0.50, max(liquidMag, outerLip));

  float baseSpecGain = mix(0.86, mix(0.56, 0.68, uLightMode), rightMask);
  // 全面クリアガラス時は UI テキストの視認性を最優先し、中央メニスカスの白飛びを抑えつつ繊細なガラス光沢を残す
  float unifiedInteriorDamp = mix(1.0, mix(0.26, 0.28, 1.0 - uLightMode), uUnifiedGlass * (1.0 - bevelEdgeGate));
  float paneSpecGain = baseSpecGain * unifiedInteriorDamp;
  vec3 specLight = vec3(1.0, 0.995, 0.985) * I_spec
                 + vec3(0.96, 0.99, 1.0) * I_fresnel
                 + envRefl * (0.25 + 0.55 * fresnel) * sharpGate;

  vec3 glossAdd = min(specLight * paneSpecGain, vec3(0.58));
  glassColor += glossAdd * 0.80;

  // ⑨ オフスクリーン UI テクスチャ合成（微細屈折 0.012 付き・単体デモ用、ModLinker本体時は空テクスチャ）
  vec2 uiRefractUv = cardUv + vec2(Nliquid.x, -Nliquid.y) * 0.012 * uRefractionGain;
  if (uiRefractUv.x >= 0.0 && uiRefractUv.x <= 1.0 && uiRefractUv.y >= 0.0 && uiRefractUv.y <= 1.0) {
    vec4 uiSample = texture(uUiTex, uiRefractUv);
    glassColor = glassColor * (1.0 - uiSample.a) + uiSample.rgb;
  }

  // 最前面の極細スペキュラー反射（UIの上をかすめる繊細なガラス表層光沢）
  glassColor += glossAdd * 0.20;

  // ⑩ カード外枠のクリスタルリム（1px内光沢ボーダー + ライト背景時の極細ガラス外輪郭）
  float borderWidth = 1.25 * scaleY;
  float borderMask = smoothstep(-borderWidth - 0.65, -borderWidth * 0.25, dist) * (1.0 - smoothstep(-0.25, 0.65, dist));
  float topLeftRim = clamp(0.94 + (-sdfGrad.x * 0.30 - sdfGrad.y * 0.42), 0.50, 1.55);
  glassColor = mix(glassColor, vec3(1.0), borderMask * mix(0.38, 0.88, uLightMode) * topLeftRim);

  float outerHairline = smoothstep(-0.95 * scaleY, 0.0, dist) * (1.0 - smoothstep(0.0, 0.95 * scaleY, dist));
  glassColor = mix(glassColor, vec3(0.08, 0.20, 0.28), outerHairline * 0.20 * uLightMode);

  // 最終出力（Tauri 外周角丸マスク適用）
  float cardAlpha = 1.0 - smoothstep(-0.75, 0.75, dist);
  if (uTransparentBg > 0.5) {
    float glassAlpha = mix(0.91, 0.34, rightMask);
    vec3 premulCard = clamp(glassColor, 0.0, 1.0);
    float outA = max(cardAlpha * glassAlpha, shadowAlpha * (1.0 - cardAlpha)) * windowAlpha;
    vec3 outRgb = mix(shadowColor, premulCard, cardAlpha);
    outColor = vec4(outRgb, outA);
  } else {
    vec3 outside = mix(bgColor, shadowColor, shadowAlpha);
    outColor = vec4(mix(outside, clamp(glassColor, 0.0, 1.0), cardAlpha), windowAlpha);
  }
}
`;

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader);
    gl.deleteShader(shader);
    throw new Error(`WebGL shader compile error: ${info}`);
  }
  return shader;
}

function createProgram(gl, vertSrc, fragSrc) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const program = gl.createProgram();
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(program);
    gl.deleteProgram(program);
    throw new Error(`WebGL program link error: ${info}`);
  }
  return program;
}

export class LiquidGlassEngine {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.cardRect = options.cardRect || { left: 0.032, top: 0.045, width: 0.936, height: 0.910 };
    this.paneSplitX = options.paneSplitX ?? 0.385;
    this.cornerRadiusRatio = options.cornerRadiusRatio ?? 0.034;
    this.cornerRadiusPx = options.cornerRadiusPx ?? null;
    this.refractionGain = options.refractionGain ?? 1.0;
    this.transparentBg = Boolean(options.transparentBg);
    this.lightMode = Boolean(options.lightMode);
    this.unifiedGlass = Boolean(options.unifiedGlass);
    this.windowRadiusPx = options.windowRadiusPx ?? 0;

    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      powerPreference: 'high-performance',
    });

    if (!gl) {
      throw new Error('WebGL2 context could not be initialized.');
    }
    this.gl = gl;

    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);

    this.program = createProgram(gl, FULLSCREEN_VERT, GLASS_FRAG);
    this._cacheUniforms();
    this._initSourceTextures();

    this.viewportWidth = 1440;
    this.viewportHeight = 900;
  }

  _cacheUniforms() {
    const gl = this.gl;
    this.loc = {
      uBgTex: gl.getUniformLocation(this.program, 'uBgTex'),
      uUiTex: gl.getUniformLocation(this.program, 'uUiTex'),
      uResolution: gl.getUniformLocation(this.program, 'uResolution'),
      uCardRect: gl.getUniformLocation(this.program, 'uCardRect'),
      uCornerRadius: gl.getUniformLocation(this.program, 'uCornerRadius'),
      uPaneSplitX: gl.getUniformLocation(this.program, 'uPaneSplitX'),
      uRefractionGain: gl.getUniformLocation(this.program, 'uRefractionGain'),
      uTransparentBg: gl.getUniformLocation(this.program, 'uTransparentBg'),
      uLightMode: gl.getUniformLocation(this.program, 'uLightMode'),
      uUnifiedGlass: gl.getUniformLocation(this.program, 'uUnifiedGlass'),
      uWindowRadius: gl.getUniformLocation(this.program, 'uWindowRadius'),
    };
  }

  _initSourceTextures() {
    const gl = this.gl;
    const createTex = () => {
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      return tex;
    };
    this.bgTex = createTex();
    this.uiTex = createTex();
  }

  setBackgroundSource(source) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.bgTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  setUiSource(source) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.uiTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  setEmptyUiSource() {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.uiTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
  }

  setTransparentBg(enabled) {
    this.transparentBg = Boolean(enabled);
  }

  setLightMode(enabled) {
    this.lightMode = Boolean(enabled);
  }

  setUnifiedGlass(enabled) {
    this.unifiedGlass = Boolean(enabled);
  }

  setLayout({ cardRect, paneSplitX, cornerRadiusPx, windowRadiusPx } = {}) {
    if (cardRect) this.cardRect = cardRect;
    if (typeof paneSplitX === 'number') this.paneSplitX = paneSplitX;
    if (cornerRadiusPx !== undefined) this.cornerRadiusPx = cornerRadiusPx;
    if (windowRadiusPx !== undefined) this.windowRadiusPx = windowRadiusPx;
  }

  resize(cssWidth, cssHeight, dpr = window.devicePixelRatio || 1) {
    const scale = Math.min(dpr, 2);
    const w = Math.max(1, Math.round(cssWidth * scale));
    const h = Math.max(1, Math.round(cssHeight * scale));
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    this.viewportWidth = w;
    this.viewportHeight = h;
  }

  render() {
    const gl = this.gl;
    gl.bindVertexArray(this.vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.viewportWidth, this.viewportHeight);
    if (this.transparentBg) {
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
    gl.useProgram(this.program);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.bgTex);
    gl.uniform1i(this.loc.uBgTex, 0);

    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.uiTex);
    gl.uniform1i(this.loc.uUiTex, 1);

    gl.uniform2f(this.loc.uResolution, this.viewportWidth, this.viewportHeight);
    gl.uniform4f(
      this.loc.uCardRect,
      this.cardRect.left,
      this.cardRect.top,
      this.cardRect.width,
      this.cardRect.height
    );
    const resolvedRadius = this.cornerRadiusPx != null
      ? this.cornerRadiusPx * (this.viewportHeight / Math.max(1, this.canvas.clientHeight || this.viewportHeight))
      : this.viewportHeight * this.cornerRadiusRatio;
    gl.uniform1f(this.loc.uCornerRadius, resolvedRadius);
    gl.uniform1f(this.loc.uPaneSplitX, this.paneSplitX);
    gl.uniform1f(this.loc.uRefractionGain, this.refractionGain);
    gl.uniform1f(this.loc.uTransparentBg, this.transparentBg ? 1.0 : 0.0);
    gl.uniform1f(this.loc.uLightMode, this.lightMode ? 1.0 : 0.0);
    gl.uniform1f(this.loc.uUnifiedGlass, this.unifiedGlass ? 1.0 : 0.0);
    const resolvedWinRadius = this.windowRadiusPx > 0
      ? this.windowRadiusPx * (this.viewportHeight / Math.max(1, this.canvas.clientHeight || this.viewportHeight))
      : 0.0;
    gl.uniform1f(this.loc.uWindowRadius, resolvedWinRadius);

    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose() {
    const gl = this.gl;
    gl.deleteTexture(this.bgTex);
    gl.deleteTexture(this.uiTex);
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
  }
}

export { LiquidGlassEngine as LiquidGlassFluidEngine };
