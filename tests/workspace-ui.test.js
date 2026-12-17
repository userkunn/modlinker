import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('the in-app manual is removed from markup, behavior, styles and locales', () => {
  const html = read('src/index.html');
  const js = read('src/main.js');
  const css = read('src/styles.css');
  assert.doesNotMatch(html, /nav-about-btn|panel-docs|docs-nav-list|open-r2-guide-btn|r2_step/);
  assert.doesNotMatch(js, /nav-about-btn|panel-docs|docs-nav|copy-btn|open-r2-guide-btn|switchMode\(["']docs/);
  assert.doesNotMatch(css, /\.docs-|#docs-|\[data-mode=["']docs|\.copy-btn|\.code-block|\.tutorial-|\.step-nav-|\.step-pane|\.step-image|\.modal-sidebar|\.modal-main|\.modal-footer/);
  assert.match(html, /id="panel-sync"/);
  assert.match(html, /id="panel-generate"/);
  assert.match(html, /id="panel-launcher"/);
  assert.match(html, /id="panel-settings"/);
  assert.match(html, /id="panel-sync"[\s\S]*id="diff-section"[\s\S]*id="manual-dl-section"[\s\S]*<\/section>\s*<\/section>\s*<!--[^>]*v2\.0\.0/);
  for (const file of readdirSync(new URL('../src/i18n', import.meta.url))) {
    if (!file.endsWith('.json')) continue;
    const locale = JSON.parse(read(`src/i18n/${file}`));
    assert.equal(Object.keys(locale).some(key => key === 'nav.about' || key.startsWith('about.') || key.startsWith('settings.r2.step') || key === 'settings.r2.guide_title'), false, file);
    for (const key of ['window.minimize', 'window.maximize', 'window.restore', 'window.close']) assert.ok(locale[key], `${file}: ${key}`);
  }
});

test('native transparency and window controls are explicitly configured', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  const capability = JSON.parse(read('src-tauri/capabilities/default.json'));
  const window = config.app.windows.find(item => item.label === 'main');
  assert.ok(window);
  assert.equal(window.transparent, true);
  assert.equal(window.decorations, false);
  assert.equal(window.shadow, false);
  assert.equal(window.theme, 'Light');
  assert.deepEqual(window.windowEffects, { effects: ['blur', 'underWindowBackground'], state: 'active' });
  assert.equal(config.app.withGlobalTauri, true);
  assert.equal(config.app.macOSPrivateApi, true);
  assert.match(read('src-tauri/Cargo.toml'), /tauri = \{ version = "2", features = \["macos-private-api"\] \}/);
  for (const permission of ['core:window:allow-minimize', 'core:window:allow-toggle-maximize', 'core:window:allow-close', 'core:window:allow-start-dragging', 'core:window:allow-start-resize-dragging', 'core:window:allow-internal-toggle-maximize']) assert.ok(capability.permissions.includes(permission), permission);
  assert.equal(capability.permissions.includes('core:window:allow-set-theme'), false);
  const html = read('src/index.html');
  assert.match(html, /data-tauri-drag-region="deep"/);
  assert.equal((html.match(/data-resize="(?:North|South|East|West|NorthEast|NorthWest|SouthEast|SouthWest)"/g) || []).length, 8);
});

test('desktop development waits for the freshly built UI on its own server', () => {
  const config = JSON.parse(read('src-tauri/tauri.conf.json'));
  const pkg = JSON.parse(read('package.json'));
  assert.equal(config.build.devUrl, 'http://127.0.0.1:4174');
  assert.equal(config.build.beforeDevCommand, 'npm run dev:tauri');
  assert.equal(pkg.scripts['dev:tauri'], 'npm run build:ui && node scripts/dev-server.mjs --port 4174');
  assert.match(read('scripts/dev-server.mjs'), /process\.argv\.indexOf\('--port'\)/);
  assert.match(read('scripts/dev-server.mjs'), /Cache-Control': 'no-cache'/);
});

test('official glass is mounted throughout the workspace and local fonts are bundled', () => {
  const glass = read('src/glass-workspace.tsx');
  const css = read('src/styles.css');
  for (const selector of ['.sidebar', '.content-header', '.glass-card', '.nav-item', '.btn-primary', '.btn-icon', '.btn-ghost', '.custom-select-options']) assert.ok(glass.includes(selector), selector);
  assert.match(glass, /from '\.\/liquid-glass\/glass-layer'/);
  assert.match(css, /data-runtime="tauri"\] \[data-glass-host\] > canvas/);
  assert.match(css, /html, body \{ background: transparent !important; \}/);
  assert.match(read('src/index.html'), /href="fonts\.css"/);
  assert.match(read('src/index.html'), /src="assets\/glass-wallpaper\.jpg"/);
  assert.ok(readFileSync(new URL('../src/assets/glass-wallpaper.jpg', import.meta.url)).length > 10000);
  assert.match(read('src/assets/glass-wallpaper.svg'), /<svg/);
  for (const name of ['latin', 'jp', 'sc', 'tc', 'kr', 'thai']) assert.ok(readFileSync(new URL(`../src/assets/fonts/modlinker-${name}.woff2`, import.meta.url)).length > 1000, name);
});

test('the workspace has one bright glass treatment, not a light/dark preference', () => {
  const html = read('src/index.html');
  const js = read('src/main.js');
  const css = read('src/styles.css');
  assert.doesNotMatch(html, /theme-toggle|theme-icon|theme-text|nav\.theme|localStorage\.getItem\(['"]theme/);
  assert.doesNotMatch(js, /themeToggle|toggleTheme|syncNativeTheme|savedTheme|setTheme|localStorage\.(?:getItem|setItem)\(['"]theme/);
  assert.doesNotMatch(css, /\.theme-light|\.dark|prefers-color-scheme/);
  assert.match(css, /color-scheme: light/);
  assert.match(css, /--text-primary: #ffffff/);
  assert.match(css, /--text-secondary: #eff4fa/);
  assert.match(css, /--glass-tint: #edf3fa/);
  assert.equal((css.match(/--glass-tint:/g) || []).length, 1);
  assert.match(css, /\.liquid-hero-card\[data-glass-tone\] \{ color: var\(--text-primary\); \}/);
  assert.match(css, /\.hero-primary, \.hero-secondary \{[^}]*color: #fff !important/);
  for (const file of readdirSync(new URL('../src/i18n', import.meta.url))) {
    if (!file.endsWith('.json')) continue;
    const locale = JSON.parse(read(`src/i18n/${file}`));
    assert.equal(Object.keys(locale).some(key => key.startsWith('nav.theme')), false, file);
  }
});

test('glass balances native transparency, readable type and visible rims', () => {
  const css = read('src/styles.css');
  const native = css.match(/:root\[data-runtime="tauri"\] \{([^}]+)\}/)[1];
  const browser = css.match(/--glass-face: rgba\([^,]+,[^,]+,[^,]+,\s*([.\d]+)\)/)[1];
  const nativeFace = native.match(/--glass-face: rgba\([^,]+,[^,]+,[^,]+,\s*([.\d]+)\)/)[1];
  assert.ok(Number(browser) > 0 && Number(browser) <= 0.1, `browser face is clear: ${browser}`);
  assert.ok(Number(nativeFace) > 0 && Number(nativeFace) <= 0.1, `native face is clear: ${nativeFace}`);
  assert.match(native, /--glass-rim/);
  assert.match(css, /--glass-workspace: transparent/);
  assert.match(css, /--glass-face-gradient: linear-gradient\(105deg, rgba\(8, 12, 20, \.16\), rgba\(8, 12, 20, \.06\) 43%/);
  assert.match(css, /--glass-text-shadow: 0 1px 3px rgba\(0, 0, 0, \.72\)/);
  assert.match(css, /\.hero-copy h2 \{ font-weight: 600; \}/);
  assert.match(css, /\.header-title h2 \{ font-weight: 550; \}/);
  assert.match(css, /\[data-glass-host\] > canvas \{ z-index: -2 !important; \}/);
  assert.match(css, /inset 0 1px 0 var\(--glass-highlight\), inset 1px 0 0 var\(--glass-highlight\)/);
  assert.match(css, /\.glass-card\[data-glass-host\] > canvas[^{}]*\{\s*opacity: \.28;\s*-webkit-mask-image: radial-gradient\(ellipse at center, transparent 64%, #000 100%\)/);
  assert.match(css, /:root\[data-runtime="tauri"\] \[data-glass-host\] > canvas \{\s*opacity: \.10;\s*-webkit-mask-image: radial-gradient\(ellipse at center, transparent 48%, #000 100%\)/);
  assert.match(css, /:root\[data-runtime="tauri"\] \.main-content \{ background: var\(--glass-workspace\); \}/);
  assert.match(css, /:root\[data-runtime="tauri"\] \[data-glass-host\]:not\(\[data-glass-ready\]\)/);
  assert.match(css, /:root\[data-runtime="browser"\] \[data-glass-host\]:not\(\[data-glass-ready\]\)/);
});

test('bezel optics and tint stay clear in the workspace and hero', () => {
  const workspace = read('src/glass-workspace.tsx');
  const hero = read('src/liquid-ui.tsx');
  const api = read('src/liquid-glass/glass-layer.tsx');
  for (const field of ['bendMode', 'refraction', 'bendDepth', 'rimShine', 'dispersion', 'fresnel']) assert.match(api, new RegExp(`\\b${field}\\?`), field);
  assert.match(workspace, /tintColor: '#edf3fa', bendMode: 'bezel', refraction: 1\.6, bendDepth: 0\.28, rimShine: 0\.75/);
  assert.match(workspace, /dispersion: 0\.06/);
  assert.match(workspace, /tint=\{modal \|\| dropdown \? 0\.12 : shell \? 0\.03 : panel \? 0\.05 : navigation \? 0\.04 : 0\.08\}/);
  assert.match(workspace, /blur=\{modal \|\| dropdown \? 2 : panel \? 1 : 0\}/);
  assert.match(workspace, /attributeFilter: \['lang'\]/);
  assert.match(hero, /tint=\{0\.05\} blur=\{1\}/);
  assert.match(hero, /tintColor: '#edf3fa', bendMode: 'bezel', bendDepth: 0\.27, rimShine: 0\.7/);
  assert.match(hero, /refraction: 1\.6, dispersion: 0\.06/);
  assert.match(hero, /tint=\{0\.12\}/);
  assert.match(hero, /tint=\{0\.06\}/);
});
