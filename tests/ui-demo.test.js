import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TIMELINE_DURATION, FIXED_DT, createCubicBezier, evaluateCursorAt, computeTimelineImpulses } from '../src/ui-demo/timeline.js';
import { CARD_LAYOUT, createDefaultPlayerState, formatTime } from '../src/ui-demo/player-ui-renderer.js';

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('timeline follows UI spec duration, fixed timestep, cursor path and fluid impulses', () => {
  assert.equal(TIMELINE_DURATION, 12.5);
  assert.ok(Math.abs(FIXED_DT - 1 / 60) < 1e-9);

  // cubic-bezier 端点
  const ease = createCubicBezier(0.25, 0.1, 0.25, 1.0);
  assert.equal(ease(0), 0);
  assert.equal(ease(1), 1);
  assert.ok(ease(0.5) > 0.5 && ease(0.5) < 1);

  // 0.00s: opacity 0, (64%, 84%)
  const c0 = evaluateCursorAt(0);
  assert.equal(c0.opacity, 0);
  assert.ok(Math.abs(c0.x - 0.64) < 1e-6);
  assert.ok(Math.abs(c0.y - 0.84) < 1e-6);

  // 0.80s: (62%, 78%), opacity 1
  const c08 = evaluateCursorAt(0.8);
  assert.equal(c08.opacity, 1);
  assert.ok(Math.abs(c08.x - 0.62) < 1e-6);
  assert.ok(Math.abs(c08.y - 0.78) < 1e-6);

  // 4.00s - 8.00s: カード外 (90%, 24%) 固定・流体入力なし
  for (const t of [4.0, 6.0, 7.99]) {
    const c = evaluateCursorAt(t);
    assert.ok(Math.abs(c.x - 0.90) < 1e-6);
    assert.ok(Math.abs(c.y - 0.24) < 1e-6);
    assert.equal(c.injectFluid, false);
  }

  // 12.50s 終了位置: (72%, 27%)
  const cEnd = evaluateCursorAt(12.5);
  assert.ok(Math.abs(cEnd.x - 0.72) < 1e-6);
  assert.ok(Math.abs(cEnd.y - 0.27) < 1e-6);

  // 0.00s 初期インパルス2点: (0.48, 0.25) r=0.18 A=0.42 & (0.70, 0.65) r=0.22 A=0.50
  const toCardUv = (x, y) => ({
    u: (x - CARD_LAYOUT.left) / CARD_LAYOUT.width,
    v: (y - CARD_LAYOUT.top) / CARD_LAYOUT.height,
  });
  const initImp = computeTimelineImpulses(-0.01, 0, toCardUv);
  assert.equal(initImp.length, 2);
  assert.deepEqual(initImp[0], { u: 0.48, v: 0.25, radius: 0.18, strength: 0.42 });
  assert.deepEqual(initImp[1], { u: 0.70, v: 0.65, radius: 0.22, strength: 0.50 });

  // 8.40s - 9.00s の再侵入励起2点
  const impLeft = computeTimelineImpulses(8.44, 8.46, toCardUv);
  assert.ok(impLeft.some((i) => Math.abs(i.u - 0.34) < 1e-6 && Math.abs(i.v - 0.81) < 1e-6 && i.strength === 0.45));
  const impRight = computeTimelineImpulses(8.67, 8.69, toCardUv);
  assert.ok(impRight.some((i) => Math.abs(i.u - 0.72) < 1e-6 && Math.abs(i.v - 0.68) < 1e-6 && i.strength === 0.45));
});

test('player state and expanded full-window layout match design tokens', () => {
  assert.ok(CARD_LAYOUT.width > 0.90);
  assert.ok(CARD_LAYOUT.height > 0.88);
  assert.ok(CARD_LAYOUT.paneSplitX > 0.35 && CARD_LAYOUT.paneSplitX < 0.42);

  const state = createDefaultPlayerState();
  assert.equal(formatTime(state.elapsedSec), '0:48');
  assert.equal(formatTime(state.durationSec - state.elapsedSec), '3:04');
  assert.equal(state.progress, 0.21);
  assert.equal(state.volume, 0.58);
  assert.equal(state.trackTitle, 'Raked Light');
  assert.equal(state.trackArtist, 'Kiri & Moss · Garden Hours');
  assert.equal(state.deviceLabel, 'Den speakers');
  assert.equal(state.qualityLabel, 'Hi-res · 24-bit / 96 kHz');
  assert.deepEqual(
    state.queue.map((q) => [q.title, q.duration]),
    [
      ['Stone, Then Water', '4:06'],
      ['Moss Hours', '3:18'],
      ['Late Koi', '2:47'],
    ]
  );
});

test('WebGL glass engine keeps seamless rounded-box Snell refraction without seam notch or water ripple motion', () => {
  const engineSrc = read('src/ui-demo/fluid-engine.js');
  assert.match(engineSrc, /sdRoundedBox/);
  assert.match(engineSrc, /evalLiquidGlassHeight/);
  assert.match(engineSrc, /sampleSnellRefractedBg/);
  assert.match(engineSrc, /sampleEnvironment/);
  assert.match(engineSrc, /56\.0/);
  assert.match(engineSrc, /3\.2/);
  // つなぎ目のくぼみ・縦線・水波モーションが完全に外れていること
  assert.doesNotMatch(engineSrc, /sdDualGlassCard|seamLine|uBlobs|uHeightTex|addWake|spawnLiquidBlob|stepSimulation/);

  const demoAppSrc = read('src/ui-demo/demo-app.js');
  assert.doesNotMatch(demoAppSrc, /lg-demo-cursor|addWake|spawnLiquidBlob|stepSimulation|addImpulse/);

  const demoHtml = read('src/ui-demo.html');
  assert.match(demoHtml, /mountLiquidGlassDemo/);
  const indexHtml = read('src/index.html');
  assert.match(indexHtml, /ui-demo\/crystal-shell\.js/);
  assert.match(indexHtml, /ui-demo\/modlinker-crystal\.css/);
  assert.match(indexHtml, /id="crystal-card"/);
  assert.ok(readFileSync(new URL('../src/assets/backgrounds/pearl-mint-ribbon.jpg', import.meta.url)).length > 50_000);
});
