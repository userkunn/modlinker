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
  assert.match(read('src/index.html'), /href="fonts\.css(?:\?[^"]*)?"/);
  assert.match(read('src/index.html'), /src="assets\/glass-wallpaper\.jpg(?:\?[^"]*)?"/);
  assert.ok(readFileSync(new URL('../src/assets/glass-wallpaper.jpg', import.meta.url)).length > 10000);
  assert.match(read('src/assets/glass-wallpaper.svg'), /<svg/);
  for (const name of ['latin', 'jp', 'sc', 'tc', 'kr', 'thai']) assert.ok(readFileSync(new URL(`../src/assets/fonts/modlinker-${name}.woff2`, import.meta.url)).length > 1000, name);
});

test('the workspace has one transparent glass treatment, not a light/dark preference', () => {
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
  assert.match(css, /\.hero-primary, \.hero-secondary \{[^}]*color: #fff/);
  for (const file of readdirSync(new URL('../src/i18n', import.meta.url))) {
    if (!file.endsWith('.json')) continue;
    const locale = JSON.parse(read(`src/i18n/${file}`));
    assert.equal(Object.keys(locale).some(key => key.startsWith('nav.theme')), false, file);
  }
});

test('cards use a single quiet rim, transparent faces and restrained text', () => {
  const css = read('src/styles.css');
  const native = css.match(/:root\[data-runtime="tauri"\] \{([^}]+)\}/)[1];
  const browser = css.match(/--glass-face: rgba\([^,]+,[^,]+,[^,]+,\s*([.\d]+)\)/)[1];
  const nativeFace = native.match(/--glass-face: rgba\([^,]+,[^,]+,[^,]+,\s*([.\d]+)\)/)[1];
  assert.ok(Number(browser) > 0 && Number(browser) <= 0.07, `browser face is clear: ${browser}`);
  assert.ok(Number(nativeFace) > 0 && Number(nativeFace) <= Number(browser), `native face stays clear: ${nativeFace}`);
  assert.match(native, /--glass-rim|--glass-shell/);
  assert.match(css, /--glass-workspace: transparent/);
  assert.match(css, /--bg-darkest: transparent/);
  assert.match(css, /--glass-input: rgba\(255, 255, 255, \.04\)/);
  assert.doesNotMatch(css, /#(?:101724|182133|263246)|rgba\(10, 16, 26, \.18\)|rgba\(8, 12, 20, \.16\)|rgba\(5, 5, 15, 0\.7\)/i);
  assert.doesNotMatch(css, /--glass-face-gradient|--glass-shell-gradient|--glass-highlight|\.hero-art|\.hero-cube|\.hero-orbit|box-shadow: 0 0 12px/);
  assert.match(css, /:root\[data-runtime="browser"\] body \{ background: transparent !important; \}/);
  assert.match(css, /--glass-text-shadow: 0 1px 2px rgba\(0, 0, 0, \.38\)/);
  assert.match(css, /\.hero-copy h2 \{ font-weight: 600; \}/);
  assert.match(css, /\.header-title h2 \{ font-weight: 550; \}/);
  assert.match(css, /\[data-glass-host\] > canvas \{ z-index: -2 !important; \}/);
  assert.match(css, /\.glass-card\[data-glass-host\]::after, \.liquid-hero-card\[data-glass-host\]::after[^{}]*\{ background: var\(--glass-face\); box-shadow: inset 0 0 0 1px var\(--glass-rim\), 0 6px 18px var\(--glass-depth\); \}/);
  assert.match(css, /:root\[data-runtime="browser"\] \.sidebar\[data-glass-host\] > canvas[^{}]*\{\s*opacity: \.10;\s*-webkit-mask-image: radial-gradient\(ellipse at center, transparent 86%, #000 100%\)/);
  assert.match(css, /:root\[data-runtime="browser"\] \.glass-card\[data-glass-host\] > canvas[^{}]*\{\s*opacity: \.12;\s*-webkit-mask-image: radial-gradient\(ellipse at center, transparent 86%, #000 100%\)/);
  assert.match(css, /:root\[data-runtime="browser"\] \.btn-primary\[data-glass-host\] > canvas[^{}]*\{\s*opacity: \.12;\s*-webkit-mask-image: radial-gradient\(ellipse at center, transparent 78%, #000 100%\)/);
  assert.match(css, /\.watch-modal-card\[data-glass-host\]::after, \.custom-select-options\[data-glass-host\]::after \{ background: rgba\(255, 255, 255, \.10\); \}/);
  assert.match(css, /\.glass-card\[data-glass-host\] > canvas[^{}]*\{\s*opacity: \.10;\s*-webkit-mask-image: radial-gradient\(ellipse at center, transparent 86%, #000 100%\)/);
  assert.match(css, /:root\[data-runtime="tauri"\] \[data-glass-host\] > canvas \{\s*opacity: \.10;\s*-webkit-mask-image: radial-gradient\(ellipse at center, transparent 70%, #000 100%\)/);
  assert.match(css, /:root\[data-runtime="tauri"\] \.main-content \{ background: var\(--glass-workspace\); \}/);
  assert.match(css, /:root\[data-runtime="tauri"\] \[data-glass-host\]:not\(\[data-glass-ready\]\)/);
  assert.match(css, /:root\[data-runtime="browser"\] \[data-glass-host\]:not\(\[data-glass-ready\]\)/);
});

test('bezel optics are restrained and the hero contains only functional controls', () => {
  const workspace = read('src/glass-workspace.tsx');
  const hero = read('src/liquid-ui.tsx');
  const api = read('src/liquid-glass/glass-layer.tsx');
  for (const field of ['bendMode', 'refraction', 'bendDepth', 'rimShine', 'dispersion', 'fresnel']) assert.match(api, new RegExp(`\\b${field}\\?`), field);
  assert.match(workspace, /tintColor: '#edf3fa', bendMode: 'bezel', refraction: 0\.65, bendDepth: 0\.12, rimShine: 0/);
  assert.match(workspace, /borderAlpha: 0, outlineAlpha: 0, rim: 0/);
  assert.match(workspace, /dispersion: 0/);
  assert.match(workspace, /light: 0\.08, reflection: 0, fresnel: 0/);
  assert.match(workspace, /tint=\{modal \|\| dropdown \? 0\.08 : shell \? 0\.02 : panel \? 0\.03 : navigation \? 0\.02 : 0\.04\}/);
  assert.match(workspace, /blur=\{modal \|\| dropdown \? 1 : 0\}/);
  assert.match(workspace, /swell=\{false\}/);
  assert.match(workspace, /pull=\{false\}/);
  assert.match(workspace, /attributeFilter: \['lang'\]/);
  assert.match(hero, /tint=\{0\.03\} blur=\{0\}/);
  assert.match(hero, /tintColor: '#edf3fa', bendMode: 'bezel', bendDepth: 0\.12, rimShine: 0/);
  assert.match(hero, /refraction: 0\.65, dispersion: 0/);
  assert.match(hero, /className="hero-primary" onClick=\{\(\) => action\('open-official'\)\}/);
  assert.match(hero, /className="hero-secondary" onClick=\{\(\) => action\('import-pack'\)\}/);
  assert.doesNotMatch(hero, /GlassButton|hero-art|hero-cube|hero-orbit/);
  assert.doesNotMatch(read('src/index.html'), /hero-art|hero-cube|hero-orbit/);
});

test('startup errors never replace the workspace title and navigation tolerates missing cached elements', () => {
  const js = read('src/main.js');
  const html = read('src/index.html');
  assert.match(html, /id="header-title-text" data-i18n="header\.sync"/);
  assert.match(js, /window\.addEventListener\("error", \(e\) => \{\s*console\.error\('\[ModLinker\] Window error:', e\.error \|\| e\.message\);/);
  assert.match(js, /window\.addEventListener\("unhandledrejection", \(e\) => \{\s*console\.error\('\[ModLinker\] Unhandled rejection:', e\.reason\);/);
  assert.doesNotMatch(js, /title\.textContent = ["'](?:Error|Rejection):/);
  assert.match(js, /const title = headerTitleText \|\| document\.getElementById\('header-title-text'\);\s*if \(title\) \{/);
  assert.match(js, /navModeSync \|\| document\.getElementById\('nav-mode-sync'\)/);
  assert.match(js, /if \(!maximize \|\| !win\.isMaximized\) return/);
});

test('workspace CSS, scripts and wallpaper have matching cache-busting URLs', () => {
  const html = read('src/index.html');
  const css = read('src/styles.css');
  for (const asset of ['fonts.css', 'liquid.generated.css', 'styles.css', 'i18n.js', 'main.js', 'liquid-ui.js', 'assets/glass-wallpaper.jpg']) assert.ok(html.includes(`${asset}?v=2.0.0-card`), asset);
  assert.match(css, /assets\/glass-wallpaper\.svg\?v=2\.0\.0-card/);
});
