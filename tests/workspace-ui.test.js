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
  assert.equal(window.windowEffects, undefined, 'do not blur or tint the entire native window');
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
  assert.doesNotMatch(read('src/index.html'), /ambient-background|glass-wallpaper/);
  assert.doesNotMatch(css, /glass-wallpaper|ambient-background/);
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
  assert.match(css, /--text-primary: #25343b/);
  assert.match(css, /--text-secondary: #334a53/);
  assert.match(css, /--glass-tint: #fff9e9/);
  assert.equal((css.match(/--glass-tint:/g) || []).length, 1);
  assert.match(css, /\.liquid-hero-card\[data-glass-tone\] \{ color: var\(--text-primary\); \}/);
  assert.match(css, /\.hero-primary, \.hero-secondary \{[^}]*color: var\(--text-primary\)/);
  for (const file of readdirSync(new URL('../src/i18n', import.meta.url))) {
    if (!file.endsWith('.json')) continue;
    const locale = JSON.parse(read(`src/i18n/${file}`));
    assert.equal(Object.keys(locale).some(key => key.startsWith('nav.theme')), false, file);
  }
});

test('glass cards preserve transparency while showing a fine rim and soft reflection', () => {
  const css = read('src/styles.css');
  const native = css.match(/:root\[data-runtime="tauri"\] \{([^}]+)\}/)[1];
  const browser = css.match(/--glass-face: rgba\([^,]+,[^,]+,[^,]+,\s*([.\d]+)\)/)[1];
  const nativeFace = native.match(/--glass-face: rgba\([^,]+,[^,]+,[^,]+,\s*([.\d]+)\)/)[1];
  assert.ok(Number(browser) > 0 && Number(browser) <= 0.06);
  assert.ok(Number(nativeFace) > 0 && Number(nativeFace) <= Number(browser));
  assert.match(css, /--glass-workspace: transparent/);
  assert.match(css, /:root\[data-runtime="browser"\] \{ background: #e5eae7 !important; \}/);
  assert.match(css, /html, body \{ background: transparent !important; \}/);
  assert.match(css, /--glass-surface: radial-gradient/);
  assert.match(css, /:root\[data-runtime="tauri"\] body \{ background: transparent !important; \}/);
  assert.doesNotMatch(css, /rgba\(247, 246, 237, \.72\)/);
  assert.match(native, /--text-primary: #ffffff/);
  assert.match(css, /--glass-edge-light: inset 0 1px 0/);
  assert.match(css, /--glass-rim-light: linear-gradient/);
  assert.match(css, /background: var\(--glass-rim-light\)/);
  assert.match(css, /mask-composite: exclude/);
  assert.match(css, /--surface-fill, var\(--glass-face\)/);
  assert.match(css, /backdrop-filter: blur\(1px\)/);
  assert.match(css, /:root\[data-runtime="tauri"\] \[data-glass-host\] > canvas \{ opacity: 0; \}/);
  assert.match(css, /\.hero-fallback:not\(\[data-glass-host\]\) \{ background: var\(--glass-surface\), var\(--glass-face\)/);
  assert.match(css, /:root\[data-runtime="tauri"\] \.main-content \{ background: var\(--glass-workspace\); \}/);
  assert.doesNotMatch(css, /\.hero-art|\.hero-cube|\.hero-orbit|box-shadow: 0 0 12px/);
});

test('glass optics and hero keep the restrained material and functional controls', () => {
  const workspace = read('src/glass-workspace.tsx');
  const hero = read('src/liquid-ui.tsx');
  assert.match(workspace, /bendMode: 'bezel', refraction: 1\.3, bendDepth: 0\.22, rimShine: 0\.18/);
  assert.match(workspace, /reflection: 0\.12, fresnel: 0\.12/);
  assert.match(workspace, /swell=\{false\}/);
  assert.match(workspace, /pull=\{false\}/);
  assert.match(workspace, /attributeFilter: \['lang'\]/);
  assert.match(hero, /optics=\{panelOptics\}/);
  assert.match(hero, /className="hero-primary" onClick=\{\(\) => action\('open-official'\)\}/);
  assert.match(hero, /className="hero-secondary" onClick=\{\(\) => action\('import-pack'\)\}/);
  assert.doesNotMatch(hero + read('src/index.html'), /GlassButton|hero-art|hero-cube|hero-orbit/);
});

test('sidebar has four accessible navigation actions in a compact list', () => {
  const html = read('src/index.html');
  const css = read('src/styles.css');
  const nav = html.match(/<nav class="sidebar-nav">([\s\S]*?)<\/nav>/)[1];
  for (const id of ['nav-mode-sync', 'nav-mode-generate', 'nav-launcher-btn', 'nav-settings-btn']) {
    assert.match(nav, new RegExp(`id="${id}"[^>]*aria-label=`), id);
  }
  assert.equal((nav.match(/class="nav-item(?: active)?"/g) || []).length, 4);
  assert.doesNotMatch(nav, /nav-section-label|style="margin-top/);
  assert.match(css, /\.sidebar-nav \{ display: flex; flex-direction: column; gap: 4px/);
  assert.match(css, /\.sidebar-nav \.nav-item span \{[^}]*white-space: normal/);
  assert.match(css, /\.sidebar-nav \.nav-item\.active::before/);
});

test('the page heading scrolls with its content rather than sticking above cards', () => {
  const css = read('src/styles.css');
  const header = css.match(/\.content-header \{([^}]+)\}/)[1];
  assert.match(header, /position: relative/);
  assert.doesNotMatch(header, /position: sticky|position: fixed/);
  assert.match(read('src/index.html'), /<header class="content-header">/);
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

test('workspace CSS and scripts have matching cache-busting URLs', () => {
  const html = read('src/index.html');
  for (const asset of ['fonts.css', 'liquid.generated.css', 'styles.css', 'i18n.js', 'main.js', 'liquid-ui.js']) assert.ok(html.includes(`${asset}?v=2.0.0-workspace-icons`), asset);
  assert.doesNotMatch(html, /glass-wallpaper|ambient-background/);
});


test('workspace heading presents a mode-specific illustrated icon and scrolls normally', () => {
  const html = read('src/index.html');
  const css = read('src/styles.css');
  assert.match(html, /class="header-emblem" aria-hidden="true"/);
  assert.match(html, /class="header-eyebrow" data-i18n="header.workspace"/);
  for (const mode of ['sync', 'generate', 'launcher', 'settings']) {
    assert.ok(html.includes(`header-symbol-${mode}`), mode);
    assert.ok(css.includes(`body[data-mode="${mode}"] .header-symbol-${mode}`), mode);
  }
  assert.match(css, /body\[data-mode="settings"\] \.header-badge \{ display: none; \}/);
});
