// ═══════════════════════════════════════════════════════════
//  ModLinker – Frontend Logic (Vanilla JS, Tauri v2 API)
// ═══════════════════════════════════════════════════════════
import { manifestMods, hasManifest, loaderLabel, manualLoaderOverride } from "./manifest-utils.js";

window.addEventListener("error", (e) => {
  const title = document.getElementById("header-title-text");
  if (title) title.textContent = "Error: " + e.message;
  console.error(e.error || e.message);
});
window.addEventListener("unhandledrejection", (e) => {
  const title = document.getElementById("header-title-text");
  if (title) title.textContent = "Rejection: " + e.reason;
  console.error(e.reason);
});
const invoke = window.__TAURI__?.core?.invoke || (async () => { throw new Error("この機能は ModLinker デスクトップアプリで利用できます。"); });
const listen = window.__TAURI__?.event?.listen || (async () => () => {});
const open = window.__TAURI__?.dialog?.open || (async () => { throw new Error("ファイル選択は ModLinker デスクトップアプリで利用できます。"); });
const readTextFile = window.__TAURI__?.fs?.readTextFile;

// ── DOM要素 ──
let gamePathInput, browseBtn;
let scanGamePathInput, browseScanBtn;

// モード切替
let navModeSync, navModeGenerate, navSettingsBtn;
let panelSync, panelGenerate, panelSettings;
let headerTitleText;

// テーマ
let themeToggleBtn, themeIcon, themeText;

// 設定
let cfApiKeyInput, cfKeySaveBtn, cfKeyClearBtn;
let r2AccountIdInput, r2BucketInput, r2AccessKeyInput, r2SecretKeyInput, r2PublicUrlInput;
let r2SaveBtn, r2ClearBtn;

// ダウンロード用
let manifestInput, skipR2Checkbox, startDiffBtn, browseManifestBtn;
let diffSection, diffTbody, diffStats, executeDownloadBtn;
let manualDlSection, manualDlList;
let currentDiffTargets = [];
let currentManualTargets = [];

// 生成用
let startGenerateBtn, saveManifestBtn;

// 共通
let progressBar, progressLabel, progressPercent;
let logConsoleSync, logConsoleGenerate, logConsoleLauncher, clearLogBtnSync, clearLogBtnGenerate;
let resultsTbody, resultsSection, resultsStats, modCountBadge;
let statusIndicator, exportManifestBtn;

// ── 状態 ──
let isProcessing = false;
let currentMode = 'sync'; // 'sync' | 'generate' | 'launcher' | 'settings'
let lastManifest = null;
let loadedManifestContent = "";
let defaultGameRoot = "";
let defaultProfilesRoot = "";
let managedProfiles = [];
let importedPack = null;
let packStagingId = null;
let packSource = null;
let packImportSequence = 0;

// ── 初期化 ──
window.addEventListener("DOMContentLoaded", async () => {
  setupWindowControls();
  gamePathInput = document.getElementById("game-path-input");
  browseBtn = document.getElementById("browse-btn");
  scanGamePathInput = document.getElementById("scan-game-path-input");
  browseScanBtn = document.getElementById("browse-scan-btn");

  navModeSync = document.getElementById("nav-mode-sync");
  navModeGenerate = document.getElementById("nav-mode-generate");
  navSettingsBtn = document.getElementById("nav-settings-btn");
  panelSync = document.getElementById("panel-sync");
  panelGenerate = document.getElementById("panel-generate");
  panelSettings = document.getElementById("panel-settings");
  headerTitleText = document.getElementById("header-title-text");

  cfApiKeyInput = document.getElementById("cf-api-key-input");
  cfKeySaveBtn = document.getElementById("cf-key-save-btn");
  cfKeyClearBtn = document.getElementById("cf-key-clear-btn");

  r2AccountIdInput = document.getElementById("r2-account-id");
  r2BucketInput = document.getElementById("r2-bucket");
  r2AccessKeyInput = document.getElementById("r2-access-key");
  r2SecretKeyInput = document.getElementById("r2-secret-key");
  r2PublicUrlInput = document.getElementById("r2-public-url");
  r2SaveBtn = document.getElementById("r2-save-btn");
  r2ClearBtn = document.getElementById("r2-clear-btn");

  manifestInput = document.getElementById("manifest-input");
  skipR2Checkbox = document.getElementById("skip-r2-checkbox");
  browseManifestBtn = document.getElementById("browse-manifest-btn");
  startDiffBtn = document.getElementById("start-diff-btn");
  diffSection = document.getElementById("diff-section");
  diffTbody = document.getElementById("diff-tbody");
  diffStats = document.getElementById("diff-stats");
  executeDownloadBtn = document.getElementById("execute-download-btn");
  manualDlSection = document.getElementById("manual-dl-section");
  manualDlList = document.getElementById("manual-dl-list");

  startGenerateBtn = document.getElementById("start-generate-btn");
  saveManifestBtn = document.getElementById("save-manifest-btn");

  progressBar = document.getElementById("progress-bar");
  progressLabel = document.getElementById("progress-label");
  progressPercent = document.getElementById("progress-percent");
  logConsoleSync = document.getElementById("log-console-sync");
  logConsoleGenerate = document.getElementById("log-console-generate");
  logConsoleLauncher = document.getElementById("log-console-launcher");
  clearLogBtnSync = document.getElementById("clear-log-btn-sync");
  clearLogBtnGenerate = document.getElementById("clear-log-btn-generate");

  resultsTbody = document.getElementById("results-tbody");
  resultsSection = document.getElementById("results-section");
  resultsStats = document.getElementById("results-stats");
  modCountBadge = document.getElementById("mod-count-badge");
  statusIndicator = document.getElementById("status-indicator");
  exportManifestBtn = document.getElementById("export-manifest-btn");

  themeToggleBtn = document.getElementById("theme-toggle-btn");
  themeIcon = document.getElementById("theme-icon");
  themeText = document.getElementById("theme-text");

    // i18n & Custom Select Init (PC言語に自動同期。ユーザーが手動で別言語を選んだら以後は自動同期しない)
  if (window.i18n) {
    const fetchOsLocale = async () => {
      if (!window.__TAURI__) return null;
      try { return await invoke("get_system_locale"); } catch (_) { return null; }
    };
    const initialOsLocale = await fetchOsLocale();
    const initialLocale = window.i18n.detectLocale(initialOsLocale);
    const container = document.getElementById("locale-custom-select-container");

    let refreshLocaleDropdownUI = () => {};

    if (container) {
      // Build custom select DOM
      container.innerHTML = `
        <div class="custom-select-wrapper">
          <div class="custom-select-trigger" id="custom-locale-trigger">
            <span id="custom-locale-selected-text"></span>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#a1a1aa" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
          </div>
          <div class="custom-select-options" id="custom-locale-options"></div>
        </div>
      `;

      const trigger = document.getElementById("custom-locale-trigger");
      const optionsContainer = document.getElementById("custom-locale-options");
      const selectedText = document.getElementById("custom-locale-selected-text");

      refreshLocaleDropdownUI = (activeCode) => {
        const manual = window.i18n.isManualLocale();
        const loc = window.i18n.SUPPORTED_LOCALES.find(l => l.code === activeCode) || window.i18n.SUPPORTED_LOCALES[0];
        selectedText.textContent = manual
          ? `${loc.flag} ${loc.name}`
          : `🌐 自動 (PC: ${loc.flag} ${loc.name})`;
        optionsContainer.querySelectorAll(".custom-option").forEach(el => {
          const isSelected = manual ? el.dataset.value === activeCode : el.dataset.value === "auto";
          el.classList.toggle("selected", isSelected);
        });
      };

      // 先頭に「PCの言語に自動同期」オプションを追加
      const autoDiv = document.createElement("div");
      autoDiv.className = "custom-option";
      autoDiv.textContent = "🌐 自動 (PCの言語に合わせる)";
      autoDiv.dataset.value = "auto";
      autoDiv.addEventListener("click", async () => {
        optionsContainer.classList.remove("open");
        trigger.classList.remove("open");
        const osLoc = await fetchOsLocale();
        const sysCode = await window.i18n.setAutoLocale(osLoc);
        refreshLocaleDropdownUI(sysCode);
        updateDynamicTexts();
      });
      optionsContainer.appendChild(autoDiv);

      // 各言語オプション（手動選択した時点でPC言語との自動同期を停止）
      window.i18n.SUPPORTED_LOCALES.forEach(loc => {
        const optDiv = document.createElement("div");
        optDiv.className = "custom-option";
        optDiv.textContent = `${loc.flag} ${loc.name}`;
        optDiv.dataset.value = loc.code;

        optDiv.addEventListener("click", async () => {
          optionsContainer.classList.remove("open");
          trigger.classList.remove("open");
          await window.i18n.setLocale(loc.code, { manual: true });
          refreshLocaleDropdownUI(loc.code);
          updateDynamicTexts();
        });

        optionsContainer.appendChild(optDiv);
      });

      refreshLocaleDropdownUI(initialLocale);

      // Toggle dropdown
      trigger.addEventListener("click", (e) => {
        e.stopPropagation();
        optionsContainer.classList.toggle("open");
        trigger.classList.toggle("open");
      });

      // Close when clicking outside
      document.addEventListener("click", () => {
        optionsContainer.classList.remove("open");
        trigger.classList.remove("open");
      });
    }

    // 初期適用は manual: false（既に手動固定済みならそのまま維持、未固定なら自動モード維持）
    await window.i18n.setLocale(initialLocale, { manual: false });
    refreshLocaleDropdownUI(window.i18n.getCurrentLocale());

    // PCの言語が変更されたときに自動で追従（ユーザーが手動で別言語を選んでいたら何もしない）
    let localeSyncInFlight = false;
    const syncWithPcLanguageIfAuto = async () => {
      if (localeSyncInFlight || window.i18n.isManualLocale()) return;
      localeSyncInFlight = true;
      try {
        const osLoc = await fetchOsLocale();
        const sysCode = window.i18n.detectSystemLocale(osLoc);
        if (sysCode && sysCode !== window.i18n.getCurrentLocale()) {
          await window.i18n.setLocale(sysCode, { manual: false });
          refreshLocaleDropdownUI(sysCode);
          updateDynamicTexts();
        }
      } finally {
        localeSyncInFlight = false;
      }
    };
    window.addEventListener("languagechange", syncWithPcLanguageIfAuto);
    window.addEventListener("focus", syncWithPcLanguageIfAuto);
  }

  // 動的テキストの更新用（モード切替時などに再適用する場合）
  function updateDynamicTexts() {
    updateThemeUI(document.documentElement.classList.contains("theme-light"));
    if (loadedManifestContent.trim()) refreshSyncLoaderHint();
    if (managedProfiles.length) renderManagedProfiles();
    const generatedLoader = document.getElementById("generated-loader-value");
    if (generatedLoader && lastManifest) generatedLoader.textContent = lastManifest.loader ? loaderLabel(lastManifest.loader) : (window.i18n?.t("generate.loader_not_detected") || "ローダー未検出");
    if (executeDownloadBtn) {
      const dlCount = currentDiffTargets ? currentDiffTargets.filter(d => d.action === "download").length : 0;
      const manualCount = typeof currentManualTargets !== 'undefined' ? currentManualTargets.length : 0;
      
      if (dlCount > 0) {
        setButtonText(executeDownloadBtn, window.i18n ? window.i18n.t("sync.download_start", [dlCount]) : `ダウンロード開始 (${dlCount} 個)`);
      } else if (manualCount > 0) {
        setButtonText(executeDownloadBtn, window.i18n ? window.i18n.t("sync.manual_open", [manualCount]) || `手動DLページを開く (${manualCount} 個)` : `手動DLページを開く (${manualCount} 個)`);
      } else {
        setButtonText(executeDownloadBtn, window.i18n ? window.i18n.t("sync.no_download") : "ダウンロード不要");
      }
    }
  }

  // ── テーマ初期化（最優先） ──
  const savedTheme = localStorage.getItem("theme");
  const isLight = savedTheme ? (savedTheme === "light") : false;
  if (isLight) {
    document.documentElement.classList.add("theme-light");
  } else {
    document.documentElement.classList.remove("theme-light");
  }
  document.documentElement.classList.toggle("dark", !isLight);
  updateThemeUI(isLight);
  initializeWorkspacePaths();

  // ── イベントリスナー登録（nullガード付き） ──
  if (navModeSync) navModeSync.addEventListener("click", () => switchMode("sync"));
  if (navModeGenerate) navModeGenerate.addEventListener("click", () => switchMode("generate"));
  if (navSettingsBtn) navSettingsBtn.addEventListener("click", () => switchMode("settings"));
  if (browseBtn) browseBtn.addEventListener("click", handleBrowse);
  if (gamePathInput) gamePathInput.addEventListener("change", () => localStorage.setItem("game_path", gamePathInput.value.trim()));
  if (browseScanBtn) browseScanBtn.addEventListener("click", handleBrowseScan);
  if (scanGamePathInput) scanGamePathInput.addEventListener("change", () => localStorage.setItem("scan_game_path", scanGamePathInput.value.trim()));
  window.addEventListener("modlinker:action", (e) => { if (e.detail === "open-official") openOfficialLauncher(); if (e.detail === "import-pack") { switchMode("sync"); handlePackBrowse(); } });
  document.addEventListener("click", (e) => { const btn = e.target.closest("[data-action]"); if (btn) { if (btn.dataset.action === "open-official") openOfficialLauncher(); if (btn.dataset.action === "import-pack") { switchMode("sync"); handlePackBrowse(); } } });
  if (browseManifestBtn) browseManifestBtn.addEventListener("click", handleBrowseManifest);
  if (manifestInput) manifestInput.addEventListener("click", handleBrowseManifest);
  const syncLauncherBtn = document.getElementById("sync-launcher-btn");
  if (syncLauncherBtn) syncLauncherBtn.addEventListener("click", openLauncherFromSync);
  if (clearLogBtnSync) clearLogBtnSync.addEventListener("click", () => clearLog("sync"));
  if (clearLogBtnGenerate) clearLogBtnGenerate.addEventListener("click", () => clearLog("generate"));
  const clearLogBtnLauncher = document.getElementById("clear-log-btn-launcher");
  if (clearLogBtnLauncher) clearLogBtnLauncher.addEventListener("click", () => clearLog("launcher"));
  if (exportManifestBtn) exportManifestBtn.addEventListener("click", handleExportManifest);
  if (saveManifestBtn) saveManifestBtn.addEventListener("click", handleSaveManifest);

  if (startGenerateBtn) startGenerateBtn.addEventListener("click", handleGenerateManifest);
  const generateLoaderKind = document.getElementById("generate-loader-kind");
  if (generateLoaderKind) generateLoaderKind.addEventListener("change", updateGenerateLoaderControls);
  updateGenerateLoaderControls();
  if (startDiffBtn) startDiffBtn.addEventListener("click", handleCheckDiff);
  if (executeDownloadBtn) executeDownloadBtn.addEventListener("click", handleExecuteDownload);
  if (themeToggleBtn) themeToggleBtn.addEventListener("click", toggleTheme);
  if (cfKeySaveBtn) cfKeySaveBtn.addEventListener("click", saveCfApiKey);
  if (cfKeyClearBtn) cfKeyClearBtn.addEventListener("click", clearCfApiKey);

  if (r2SaveBtn) r2SaveBtn.addEventListener("click", saveR2Config);
  if (r2ClearBtn) r2ClearBtn.addEventListener("click", clearR2Config);

  // ブラウザの開き方設定（既定: 新しいウィンドウ）
  const browserOpenModeSelect = document.getElementById("browser-open-mode-select");
  if (browserOpenModeSelect) {
    browserOpenModeSelect.value = localStorage.getItem("browser_open_mode") === "default" ? "default" : "new_window";
    browserOpenModeSelect.addEventListener("change", () => {
      const mode = browserOpenModeSelect.value === "default" ? "default" : "new_window";
      localStorage.setItem("browser_open_mode", mode);
      addLog(
        mode === "new_window"
          ? "✔ 外部リンク・手動DLを新しいブラウザウィンドウで開く設定にしました。"
          : "✔ 外部リンク・手動DLを通常のタブで開く設定にしました。",
        "info"
      );
    });
  }

  // Tauri実行時: 外部リンク (<a class="url-link" target="_blank">) も設定に従って新ウィンドウで開く
  if (window.__TAURI__) {
    document.addEventListener("click", (e) => {
      const a = e.target.closest("a.url-link[href]");
      if (!a) return;
      const href = a.getAttribute("href");
      if (href && /^https?:\/\//i.test(href)) {
        e.preventDefault();
        openExternalUrls([href]).catch(err => addLog(`ブラウザを開けませんでした: ${err}`, "warning"));
      }
    });
  }

  // GSAP 初期アニメーションは一旦無効化

  setupProgressListener();

  // CF APIキーの読み込み
  const savedKey = localStorage.getItem("cf_api_key");
  if (savedKey && cfApiKeyInput) cfApiKeyInput.value = savedKey;

  // R2設定の読み込み（Rust側から安全に読む）
  try {
    const r2Config = await invoke("load_r2_config");
    if (r2Config) {
      if (r2AccountIdInput) r2AccountIdInput.value = r2Config.account_id || "";
      if (r2BucketInput) r2BucketInput.value = r2Config.bucket || "";
      if (r2AccessKeyInput) r2AccessKeyInput.value = r2Config.access_key || "";
      if (r2SecretKeyInput) r2SecretKeyInput.value = r2Config.secret_key || "";
      if (r2PublicUrlInput) r2PublicUrlInput.value = r2Config.public_url || "";
    }
  } catch (e) {
    console.warn("R2設定の読み込みスキップ:", e);
  }
});

function isNewWindowBrowserMode() {
  return localStorage.getItem("browser_open_mode") !== "default";
}

async function openExternalUrls(urls) {
  const list = (Array.isArray(urls) ? urls : [urls]).filter(u => typeof u === "string" && u.trim().length > 0);
  if (list.length === 0) return;
  await invoke("open_browser_urls", { urls: list, newWindow: isNewWindowBrowserMode() });
}

// ── CF APIキー保存 ──
function saveCfApiKey() {
  const key = cfApiKeyInput.value.trim();
  if (key) {
    localStorage.setItem("cf_api_key", key);
    addLog("✔ CurseForge APIキーを保存しました。", "success");
  } else {
    localStorage.removeItem("cf_api_key");
    addLog("CurseForge APIキーをクリアしました。", "info");
  }
}

function getCfApiKey() {
  return localStorage.getItem("cf_api_key") || "";
}

function clearCfApiKey() {
  cfApiKeyInput.value = "";
  localStorage.removeItem("cf_api_key");
  addLog("CurseForge APIキーをクリアしました。", "info");
}

// ── R2 設定保存 (Rust側に安全に保存) ──
async function saveR2Config() {
  const config = {
    account_id: r2AccountIdInput.value.trim(),
    bucket: r2BucketInput.value.trim(),
    access_key: r2AccessKeyInput.value.trim(),
    secret_key: r2SecretKeyInput.value.trim(),
    public_url: r2PublicUrlInput.value.trim()
  };
  try {
    await invoke("save_r2_config", { config });
    addLog("✔ Cloudflare R2 の設定を保存しました。", "success");
  } catch (e) {
    addLog(`✘ R2設定の保存に失敗: ${e}`, "error");
  }
}

async function clearR2Config() {
  if (r2AccountIdInput) r2AccountIdInput.value = "";
  if (r2BucketInput) r2BucketInput.value = "";
  if (r2AccessKeyInput) r2AccessKeyInput.value = "";
  if (r2SecretKeyInput) r2SecretKeyInput.value = "";
  if (r2PublicUrlInput) r2PublicUrlInput.value = "";
  try {
    await invoke("clear_r2_config");
    addLog("Cloudflare R2 の設定をクリアしました。", "info");
  } catch (e) {
    addLog(`✘ R2設定のクリアに失敗: ${e}`, "error");
  }
}

async function getR2Config() {
  try {
    return await invoke("load_r2_config");
  } catch (e) {
    return null;
  }
}

function syncNativeTheme(isLight) {
  const win = window.__TAURI__?.window?.getCurrentWindow?.();
  if (!win?.setTheme) return;
  Promise.resolve().then(() => win.setTheme(isLight ? 'light' : 'dark')).catch(error => console.warn('Window theme:', error));
}

function setupWindowControls() {
  const api = window.__TAURI__?.window;
  const win = api?.getCurrentWindow?.();
  if (!win) return;
  syncNativeTheme(document.documentElement.classList.contains('theme-light'));
  const titlebar = document.getElementById('window-titlebar');
  const maximize = document.getElementById('window-maximize');
  const minimize = document.getElementById('window-minimize');
  const close = document.getElementById('window-close');
  const report = error => console.warn('Window control:', error);
  const syncMaximized = async () => {
    if (!maximize || !win.isMaximized) return;
    try {
      const active = await win.isMaximized();
      const key = active ? 'window.restore' : 'window.maximize';
      const label = window.i18n?.t(key) || (active ? '元に戻す' : '最大化');
      maximize.dataset.i18n = key;
      maximize.title = label;
      maximize.setAttribute('aria-label', label);
      maximize.classList.toggle('is-maximized', active);
    } catch (error) { report(error); }
  };
  const run = action => Promise.resolve().then(action).catch(report);
  minimize?.addEventListener('click', () => run(() => win.minimize?.()));
  maximize?.addEventListener('click', () => run(() => win.toggleMaximize?.()).then(syncMaximized));
  close?.addEventListener('click', () => run(() => win.close?.()));
  if (!window.__TAURI_INTERNALS__) titlebar?.addEventListener('dblclick', event => {
    if (event.target.closest('button')) return;
    run(() => win.toggleMaximize?.()).then(syncMaximized);
  });
  document.querySelectorAll('[data-resize]').forEach(edge => edge.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    run(() => win.startResizeDragging?.(edge.dataset.resize));
  }));
  syncMaximized();
  Promise.resolve(win.onResized?.(syncMaximized)).catch(report);
  window.addEventListener('modlinker:locale', syncMaximized);
}

// ── モード切替 ──
function switchMode(mode) {
  const panels = { sync: 'panel-sync', generate: 'panel-generate', launcher: 'panel-launcher', settings: 'panel-settings' };
  if (!panels[mode] || currentMode === mode) return;
  const targetPanel = document.getElementById(panels[mode]);
  if (!targetPanel) return;

  document.querySelectorAll('.mode-panel.active').forEach(panel => {
    panel.classList.remove('active');
    panel.style.display = 'none';
  });
  currentMode = mode;
  document.body.dataset.mode = mode;
  targetPanel.classList.add('active');
  targetPanel.style.display = 'block';

  const nav = { sync: navModeSync, generate: navModeGenerate, launcher: navLauncherBtn, settings: navSettingsBtn };
  Object.entries(nav).forEach(([name, button]) => {
    if (!button) return;
    button.classList.toggle('active', name === mode);
    if (name === mode) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });

  const titles = { sync: ['header.sync_title', 'MODダウンロード同期'], generate: ['header.generate_title', 'マニフェスト生成 (リスト抽出)'], launcher: ['header.launcher_title', '起動構成'], settings: ['nav.settings', '設定'] };
  const [key, fallback] = titles[mode];
  headerTitleText.setAttribute('data-i18n', key);
  headerTitleText.textContent = window.i18n?.t(key) || fallback;

  const progressSection = document.getElementById('progress-section');
  const headerImportPackBtn = document.getElementById('header-import-pack-btn');
  if (headerImportPackBtn) headerImportPackBtn.style.display = mode === 'sync' ? 'none' : '';
  if (progressSection) progressSection.style.display = 'block';
  if (resultsSection) resultsSection.style.display = 'none';
  if (diffSection) diffSection.style.display = 'none';
  if (manualDlSection) manualDlSection.style.display = 'none';
  const syncDoneBanner = document.getElementById('sync-done-banner');
  if (syncDoneBanner && mode !== 'sync') syncDoneBanner.style.display = 'none';
  if (mode === 'launcher') refreshManagedProfiles();
  const main = document.getElementById('main-content');
  if (main) main.scrollTop = 0;
}

// ── テーマ切替 ──
function toggleTheme() {
  const isLight = document.documentElement.classList.toggle("theme-light");
  localStorage.setItem("theme", isLight ? "light" : "dark");
  document.documentElement.classList.toggle("dark", !isLight);
  updateThemeUI(isLight);
  syncNativeTheme(isLight);
}
function updateThemeUI(isLight) {
  if (isLight) {
    themeText.setAttribute("data-i18n", "nav.theme.dark"); if (window.i18n) { themeText.textContent = window.i18n.t("nav.theme.dark"); } else { themeText.textContent = "ダークモード"; }
    themeToggleBtn?.setAttribute('aria-label', themeText.textContent);
    themeIcon.innerHTML = `<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>`;
  } else {
    themeText.setAttribute("data-i18n", "nav.theme.light"); if (window.i18n) { themeText.textContent = window.i18n.t("nav.theme.light"); } else { themeText.textContent = "ライトモード"; }
    themeToggleBtn?.setAttribute('aria-label', themeText.textContent);
    themeIcon.innerHTML = `
      <circle cx="12" cy="12" r="5"/>
      <line x1="12" y1="1" x2="12" y2="3"/>
      <line x1="12" y1="21" x2="12" y2="23"/>
      <line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/>
      <line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/>
      <line x1="1" y1="12" x2="3" y2="12"/>
      <line x1="21" y1="12" x2="23" y2="12"/>
      <line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/>
      <line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>
    `;
  }
}

// ── 進捗リスナー ──
async function setupProgressListener() {
  await listen("sync-progress", (event) => {
    const { stage, message, progress } = event.payload;
    updateProgress(progress, message);
    addLog(message, stageToLogLevel(stage));
    updateStatusDot(stage);
  });
}

// ── フォルダ選択 ──
async function handleBrowse() {
  try {
    const selected = await open({
      directory: true, multiple: false,
      title: "同期先ゲームディレクトリ (.minecraft 等) を選択",
    });
    if (selected) { gamePathInput.value = selected; localStorage.setItem("game_path", selected); }
  } catch (err) {
    addLog(`フォルダ選択エラー: ${err}`, "error");
  }
}

async function handleBrowseScan() {
  try {
    const selected = await open({
      directory: true, multiple: false,
      title: "スキャン対象ゲームディレクトリ (.minecraft 等) を選択",
    });
    if (selected && scanGamePathInput) {
      scanGamePathInput.value = selected;
      localStorage.setItem("scan_game_path", selected);
    }
  } catch (err) {
    addLog(`フォルダ選択エラー: ${err}`, "error");
  }
}

async function handleBrowseManifest() {
  try {
    const selected = await open({
      directory: false,
      multiple: false,
      filters: [{ name: "JSON", extensions: ["json"] }],
      title: "マニフェストファイル (JSON) を選択"
    });
    if (selected) {
      const content = await invoke("read_file_content", { path: selected });
      resetImportedPack();
      loadedManifestContent = content;
      launcherManifestContent = content;
      launcherDetected = null;
      manifestInput.value = selected;
      // ファイル名からデフォルトのプロファイル名を補完（未入力時）
      const stem = selected.split(/[\\/]/).pop()?.replace(/\.json$/i, "") || "";
      if (profileNameInput && !profileNameInput.value.trim() && stem && stem !== "modlinker-manifest") {
        profileNameInput.value = stem;
      }
      addLog(`マニフェストファイルを読み込みました: ${selected}`, "info");
      revealCreateProfileSection("MANIFEST");
      await Promise.all([refreshSyncLoaderHint(), detectManifest()]);
    }
  } catch (err) {
    addLog(`ファイル読み込みエラー: ${err}`, "error");
  }
}

function revealCreateProfileSection(tag = "MANIFEST") {
  const sec = document.getElementById("create-profile-section");
  const badge = document.getElementById("create-profile-source-tag");
  const toggleBtn = document.getElementById("toggle-manual-profile-btn");
  if (badge) badge.textContent = tag;
  if (sec && sec.style.display === "none") {
    sec.style.display = "flex";
  }
  if (toggleBtn && tag !== "LOADER") {
    toggleBtn.style.display = "none";
  }
}

function setSyncTargetProfile(profile) {
  const bar = document.getElementById("sync-target-bar");
  const nameEl = document.getElementById("sync-target-name");
  const pathEl = document.getElementById("sync-target-path");
  if (profile && profile.game_dir) {
    if (gamePathInput) gamePathInput.value = profile.game_dir;
    localStorage.setItem("game_path", profile.game_dir);
    if (nameEl) nameEl.textContent = profile.name || "起動構成";
    if (pathEl) pathEl.textContent = profile.game_dir;
    if (bar) bar.style.display = "flex";
    if (profileNameInput) profileNameInput.value = profile.name || "";
  } else {
    if (gamePathInput) gamePathInput.value = defaultGameRoot || "";
    if (bar) bar.style.display = "none";
  }
}

async function refreshSyncLoaderHint() {
  const hint = document.getElementById("sync-loader-hint");
  const text = document.getElementById("sync-loader-hint-text");
  if (!hint || !text) return;
  hint.style.display = "none";
  const content = loadedManifestContent.trim();
  if (!content) return;
  try {
    const info = await invoke("detect_manifest_info", { manifestJson: content });
    if (loadedManifestContent.trim() !== content) return;
    if (info.loader) {
      text.textContent = window.i18n?.t("sync.loader_hint", [loaderLabel(info.loader)]) || `ローダー: ${loaderLabel(info.loader)}`;
      hint.style.display = "flex";
    }
  } catch (_) { /* 差分チェック側でエラーを表示 */ }
}

function openLauncherFromSync() {
  if (!loadedManifestContent.trim()) return;
  resetImportedPack();
  launcherManifestContent = loadedManifestContent;
  launcherDetected = null;
  if (launcherDetectBox) launcherDetectBox.style.display = "none";
  const status = document.getElementById("pack-status");
  if (status && manifestInput?.value) {
    status.classList.remove("error");
    status.textContent = `マニフェスト連携中 · ${manifestInput.value}`;
  }
  if (currentMode !== "sync") switchMode("sync");
  revealCreateProfileSection("MANIFEST");
  detectManifest();
  document.getElementById("create-profile-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function updateGenerateLoaderControls() {
  const kind = document.getElementById("generate-loader-kind")?.value || "auto";
  const mc = document.getElementById("generate-loader-mc");
  const version = document.getElementById("generate-loader-version");
  if (mc) mc.disabled = kind === "auto";
  if (version) version.disabled = kind === "auto" || kind === "vanilla";
}

// ── マニフェスト生成 (スキャン) ──
async function handleGenerateManifest() {
  const gamePath = (scanGamePathInput?.value || "").trim();
  if (!gamePath) {
    addLog("⚠ スキャン用ゲームディレクトリを入力してください。", "warning");
    scanGamePathInput?.focus();
    return;
  }

  const loaderKind = document.getElementById("generate-loader-kind");
  const loaderMc = document.getElementById("generate-loader-mc");
  const loaderVersion = document.getElementById("generate-loader-version");
  const loaderOverride = manualLoaderOverride(loaderKind?.value, loaderMc?.value, loaderVersion?.value);
  if (loaderOverride && !loaderOverride.mc_version) {
    addLog("⚠ MCバージョンを入力してください (例: 1.21.1)。", "warning");
    loaderMc?.focus();
    return;
  }

  if (isProcessing) return;
  setProcessingState(startGenerateBtn, true, "スキャン中...");
  resultsSection.style.display = "none";
  addLog(`マニフェスト生成開始: ${gamePath}`, "info");

  const cfKey = getCfApiKey();
  if (cfKey) addLog("CurseForge APIキーあり → CF照合を実行します。", "info");
  else addLog("CurseForge APIキーなし → Modrinth のみで照合します。", "info");

  try {
    const manifest = await invoke("sync_mods", {
      gamePath: gamePath,
      cfApiKey: cfKey || null,
      loaderOverride,
    });

    // R2設定があれば、API未登録(unknown)なMODをR2へ自動アップロード
    const r2Config = await getR2Config();
    let uploaded = false;
    if (r2Config && r2Config.account_id && r2Config.bucket && r2Config.access_key && r2Config.secret_key) {
      const mods = manifestMods(manifest);
      for (const mod of mods) {
        if (mod.source === "unknown" && !mod.download_url) {
          const separator = gamePath.includes("\\") ? "\\" : "/";
          let dir = mod.target_dir.replace(/^[\/\\]+/, "");
          const filePath = `${gamePath.replace(/[\\/]+$/, "")}${separator}${dir}${separator}${mod.file_name}`;
          
          addLog(`API未登録MODをR2へ自動アップロードします: ${mod.file_name}`, "info");
          try {
            const publicUrl = await invoke("upload_to_r2", {
              filePath: filePath
            });
            mod.download_url = publicUrl;
            mod.source = "manual"; // R2からのダウンロード(manual)扱いに変更
            uploaded = true;
            addLog(`✔ R2アップロード完了: ${publicUrl}`, "success");
          } catch (r2Err) {
            addLog(`✘ R2アップロード失敗 (${mod.file_name}): ${r2Err}`, "error");
          }
        }
      }
    }

    lastManifest = manifest;
    renderResults(manifest);
    loadedManifestContent = JSON.stringify(manifest, null, 2);
    manifestInput.value = "(自動生成されたマニフェスト)";
    await refreshSyncLoaderHint();
    if (uploaded) {
      const separator = gamePath.includes("\\") ? "\\" : "/";
      const path = `${gamePath.replace(/[\\/]+$/, "")}${separator}modlinker-manifest.json`;
      await invoke("save_manifest_to_file", { path, content: loadedManifestContent });
    }

    // ブラウザを開くプロンプトはダウンロード時のみ表示するため、ここでは何もしない
  } catch (err) {
    addLog(`✘ エラー: ${err}`, "error");
    updateProgress(0, "エラーが発生しました");
    updateStatusDot("error");
  } finally {
    setProcessingState(startGenerateBtn, false, "スキャン開始");
  }
}

// ── 差分チェック ──
async function handleCheckDiff() {
  const gamePath = (gamePathInput?.value || defaultGameRoot || "").trim();
  if (!gamePath) {
    addLog("⚠ 同期先が見つかりません。「起動構成」から同期先を選ぶか、公式ランチャーを一度起動してください。", "warning");
    return;
  }

  const manifestText = loadedManifestContent.trim();
  if (!manifestText) {
    addLog("⚠ マニフェスト(JSON)が選択されていません。", "warning");
    return;
  }

  const skipR2 = skipR2Checkbox.checked;

  if (isProcessing) return;
  setProcessingState(startDiffBtn, true, "チェック中...");
  diffSection.style.display = "none";
  manualDlSection.style.display = "none";
  const syncDoneBanner = document.getElementById("sync-done-banner");
  if (syncDoneBanner) syncDoneBanner.style.display = "none";
  addLog(`差分チェック開始: ${gamePath}`, "info");

  try {
    const diffResults = await invoke("check_sync_diff", {
      gamePath: gamePath,
      manifestJson: manifestText,
      skipR2: skipR2
    });
    renderDiffResults(diffResults);
  } catch (err) {
    addLog(`✘ 差分チェックエラー: ${err}`, "error");
    updateProgress(0, "エラーが発生しました");
    updateStatusDot("error");
  } finally {
    setProcessingState(startDiffBtn, false, "差分をチェック");
  }
}

function renderDiffResults(diffResults) {
  diffSection.style.display = "block";
  diffTbody.innerHTML = "";
  currentDiffTargets = [];
  currentManualTargets = [];

  let dlCount = 0, skipCount = 0, upToDateCount = 0, manualCount = 0;

  for (const entry of diffResults) {
    const tr = document.createElement("tr");
    let statusBadge = "";
    let sourceBadge = makeSourceBadge(entry.source);

    if (entry.action === "download") {
      statusBadge = `<span class="status-badge unmatched">↓ DL対象</span>`;
      dlCount++;
      currentDiffTargets.push({
        file_name: entry.file_name,
        target_dir: entry.target_dir,
        url: entry.url
      });
    } else if (entry.action === "manual") {
      statusBadge = `<span class="status-badge" style="background: rgba(255, 165, 0, 0.12); color: orange;">🔗 手動DL</span>`;
      manualCount++;
      currentManualTargets.push(entry);
    } else if (entry.action === "skip") {
      statusBadge = `<span class="status-badge" style="background: rgba(255, 165, 0, 0.12); color: orange;">⚠ スキップ</span>`;
      skipCount++;
    } else if (entry.action === "up_to_date") {
      statusBadge = `<span class="status-badge matched">✔ 最新</span>`;
      upToDateCount++;
    }

    const urlCell = entry.url
      ? `<a class="url-link" href="${escapeHtml(entry.url)}" target="_blank">Link</a>`
      : entry.page_url
        ? `<a class="url-link" href="${escapeHtml(entry.page_url)}" target="_blank">手動DL</a>`
        : `<span style="color: var(--text-muted);">—</span>`;

    tr.innerHTML = `
      <td><span class="dir-badge">${escapeHtml(entry.target_dir)}/</span></td>
      <td>${statusBadge}</td>
      <td class="file-name-cell">${escapeHtml(entry.file_name)}</td>
      <td>${sourceBadge}</td>
      <td>${urlCell}</td>
    `;
    diffTbody.appendChild(tr);
  }

  diffStats.innerHTML = `
    <div class="stat-item">
      <span class="stat-label">DL対象:</span>
      <span class="stat-value" style="color: var(--accent-error);">${dlCount}</span>
    </div>
    <div class="stat-item">
      <span class="stat-label">最新:</span>
      <span class="stat-value" style="color: var(--accent-success);">${upToDateCount}</span>
    </div>
    <div class="stat-item">
      <span class="stat-label">手動DL:</span>
      <span class="stat-value" style="color: orange;">${manualCount}</span>
    </div>
    <div class="stat-item">
      <span class="stat-label">スキップ:</span>
      <span class="stat-value" style="color: var(--text-muted);">${skipCount}</span>
    </div>
  `;

  executeDownloadBtn.disabled = (dlCount === 0 && manualCount === 0);
  if (dlCount > 0) {
    setButtonText(executeDownloadBtn, `ダウンロード開始 (${dlCount} 個)`);
  } else if (manualCount > 0) {
    setButtonText(executeDownloadBtn, `手動DLページを開く (${manualCount} 個)`);
  } else {
    setButtonText(executeDownloadBtn, "ダウンロード不要");
  }

  // gsap アニメーション削除

  // 手動DLリンク一覧（目立つアンバー警告カードで表示）
  renderManualDlSection(currentManualTargets);
}

// ── 実際のダウンロード ──

function renderManualDlSection(targets, targetGameDir = null) {
  if (!manualDlSection || !manualDlList) return;
  if (!targets || targets.length === 0) {
    manualDlSection.style.display = "none";
    return;
  }
  manualDlSection.style.display = "block";
  const heading = document.getElementById("manual-dl-heading");
  if (heading) heading.textContent = `手動ダウンロードが必要なMODがあります（${targets.length} 件）`;
  const openBtn = document.getElementById("open-manual-watch-btn");
  if (openBtn) {
    openBtn.textContent = `手動DLを開始して自動回収 (${targets.length} 件) →`;
    openBtn.onclick = () => {
      currentManualTargets = targets;
      openWatchModal(targetGameDir);
    };
  }
  manualDlList.innerHTML = targets.map(item => {
    const hasAltSearch = item.search_url && item.search_url !== item.page_url;
    return `
    <div class="manual-dl-row">
      <span class="dir-badge">${escapeHtml(item.target_dir)}/</span>
      <span class="file-name-cell manual-dl-name">${escapeHtml(item.file_name)}</span>
      ${item.page_url
        ? `<button type="button" class="btn-ghost btn-xs manual-open-single" data-manual-url="${escapeHtml(item.page_url)}">DLページを開く ↗</button>`
        : `<span class="hint-text" style="margin: 0;">リンクなし</span>`}
      ${hasAltSearch
        ? `<button type="button" class="btn-ghost btn-xs manual-open-single" data-manual-url="${escapeHtml(item.search_url)}" title="ページが見つからない場合は検索から探せます">検索 ↗</button>`
        : ""}
    </div>
  `;
  }).join("");
  manualDlList.querySelectorAll(".manual-open-single").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.dataset.manualUrl) openExternalUrls([btn.dataset.manualUrl]).catch(e => addLog(String(e), "warning"));
    });
  });
}
async function handleExecuteDownload() {
  const gamePath = gamePathInput.value.trim();
  if (currentDiffTargets.length === 0 && currentManualTargets.length === 0) return;

  if (isProcessing) return;
  setProcessingState(executeDownloadBtn, true, "処理中...");

  let hasError = false;

  if (currentDiffTargets.length > 0) {
    addLog(`ダウンロードを開始します（${currentDiffTargets.length} 個）`, "info");
    try {
      await invoke("execute_download", {
        gamePath: gamePath,
        targetsJson: JSON.stringify(currentDiffTargets)
      });
    } catch (err) {
      addLog(`✘ ダウンロードエラー: ${err}`, "error");
      updateProgress(0, "エラーが発生しました");
      updateStatusDot("error");
      hasError = true;
    }
  }

  if (!hasError && currentManualTargets.length > 0) {
    setProcessingState(executeDownloadBtn, false, "完了");
    // v2.0.0: 📥 スマート手動MOD自動回収モーダルを起動
    openWatchModal();
    return;
  }

  setProcessingState(executeDownloadBtn, false, "完了");
  if (!hasError) {
    showSyncDoneAndFocusProfiles();
  }
}

function showSyncDoneAndFocusProfiles() {
  const banner = document.getElementById("sync-done-banner");
  if (banner) {
    banner.style.display = "flex";
    requestAnimationFrame(() => banner.scrollIntoView({ behavior: "smooth", block: "center" }));
  }
  refreshManagedProfiles();
}

function focusManagedProfiles() {
  if (currentMode !== "launcher") switchMode("launcher");
  refreshManagedProfiles();
  const sec = document.getElementById("managed-profiles-section");
  if (!sec) return;
  requestAnimationFrame(() => {
    sec.classList.remove("is-highlighted");
    void sec.offsetWidth;
    sec.classList.add("is-highlighted");
    setTimeout(() => sec.classList.remove("is-highlighted"), 1200);
  });
}

// ── ソースバッジ生成 ──
function makeSourceBadge(source) {
  switch (source) {
    case "modrinth":
      return `<span class="status-badge" style="background: rgba(30, 200, 120, 0.12); color: #1ec878;">Modrinth</span>`;
    case "curseforge":
      return `<span class="status-badge" style="background: rgba(240, 100, 40, 0.12); color: #f06428;">CurseForge</span>`;
    case "manual":
      return `<span class="status-badge" style="background: rgba(255, 165, 0, 0.12); color: orange;">手動DL</span>`;
    case "unknown":
      return `<span class="status-badge" style="background: rgba(128, 128, 128, 0.12); color: var(--text-muted);">アシスト検索</span>`;
    default:
      return `<span class="status-badge" style="background: rgba(128, 128, 128, 0.12); color: var(--text-muted);">不明</span>`;
  }
}

// ── UI状態管理 ──
function setButtonText(btn, text) {
  if (!btn) return;
  const label = btn.querySelector(':scope > span');
  if (label) { label.textContent = text; return; }
  for (const node of [...btn.childNodes]) if (node.nodeType === Node.TEXT_NODE) node.remove();
  btn.append(document.createTextNode(text));
}

function setProcessingState(btn, processing, text) {
  isProcessing = processing;
  btn.disabled = processing;
  if (processing) {
    btn.classList.add("running");
    updateProgress(0, "準備中...");
    updateStatusDot("running");
  } else {
    btn.classList.remove("running");
  }
  setButtonText(btn, text);
}

function updateProgress(ratio, label) {
  const clamped = Math.max(0, Math.min(1, Number(ratio) || 0));
  const pct = Math.round(clamped * 100);
  if (progressBar) {
    progressBar.style.transform = `scaleX(${clamped})`;
    progressBar.dataset.progress = String(pct);
  }
  if (progressPercent) progressPercent.textContent = `${pct}%`;
  if (label && progressLabel) progressLabel.textContent = label;
}

function updateStatusDot(stage) {
  const dot = statusIndicator.querySelector(".status-dot");
  const text = statusIndicator.querySelector("span");
  dot.className = "status-dot";
  switch (stage) {
    case "scanning": case "hashing": case "querying": case "building": case "running":
      dot.classList.add("running"); text.textContent = "処理中"; break;
    case "done":
      dot.classList.add("done"); text.textContent = "完了"; break;
    case "error":
      dot.classList.add("error"); text.textContent = "エラー"; break;
    default:
      dot.classList.add("idle"); text.textContent = "待機中";
  }
}

// ── ログ関連 ──
function getActiveLogConsole() {
  if (currentMode === "generate") return logConsoleGenerate;
  if (currentMode === "launcher") return logConsoleLauncher;
  return logConsoleSync;
}

function addLog(message, level = "info") {
  const console = getActiveLogConsole();
  if (!console) return;
  const entry = document.createElement("div");
  entry.className = `log-entry ${level}`;
  const now = new Date();
  const timeStr = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map(n => n.toString().padStart(2, "0")).join(":");
  entry.innerHTML = `<span class="log-time">${timeStr}</span><span class="log-msg">${escapeHtml(message)}</span>`;
  console.appendChild(entry);
  console.scrollTop = console.scrollHeight;
}

function clearLog(target) {
  const console = target === "generate" ? logConsoleGenerate : target === "launcher" ? logConsoleLauncher : logConsoleSync;
  if (!console) return;
  console.innerHTML = "";
  const entry = document.createElement("div");
  entry.className = "log-entry info";
  const msg = window.i18n ? window.i18n.t("log.cleared") : "ログをクリアしました。";
  entry.innerHTML = `<span class="log-time">--:--:--</span><span class="log-msg">${msg}</span>`;
  console.appendChild(entry);
}

function stageToLogLevel(stage) {
  switch (stage) {
    case "done": return "success";
    case "warning": return "warning";
    case "error": return "error";
    default: return "progress";
  }
}

// ── 結果テーブル描画 ──
function renderResults(manifest) {
  const mods = manifestMods(manifest);
  if (!hasManifest(manifest)) {
    resultsSection.style.display = "none";
    modCountBadge.textContent = "0 Files";
    return;
  }

  resultsSection.style.display = "block";
  resultsTbody.innerHTML = "";
  const generatedLoader = document.getElementById("generated-loader-value");
  if (generatedLoader) {
    generatedLoader.textContent = manifest.loader ? loaderLabel(manifest.loader) : (window.i18n?.t("generate.loader_not_detected") || "ローダー未検出");
  }

  const modrinthCount = mods.filter(m => m.source === "modrinth").length;
  const cfCount = mods.filter(m => m.source === "curseforge").length;
  const manualCount = mods.filter(m => m.source === "manual").length;
  const unknownCount = mods.filter(m => m.source === "unknown").length;
  modCountBadge.textContent = `${mods.length} Files`;

  resultsStats.innerHTML = `
    <div class="stat-item">
      <span class="stat-dot" style="background: #1ec878;"></span>
      <span class="stat-label">Modrinth:</span>
      <span class="stat-value">${modrinthCount}</span>
    </div>
    <div class="stat-item">
      <span class="stat-dot" style="background: #f06428;"></span>
      <span class="stat-label">CurseForge:</span>
      <span class="stat-value">${cfCount}</span>
    </div>
    <div class="stat-item">
      <span class="stat-dot" style="background: orange;"></span>
      <span class="stat-label">手動DL:</span>
      <span class="stat-value">${manualCount}</span>
    </div>
    <div class="stat-item">
      <span class="stat-dot unmatched"></span>
      <span class="stat-label">アシスト検索:</span>
      <span class="stat-value">${unknownCount}</span>
    </div>
  `;

  mods.forEach((mod, idx) => {
    const tr = document.createElement("tr");
    tr.style.setProperty("--row-delay", `${Math.min(idx * 30, 180)}ms`);
    const sourceBadge = makeSourceBadge(mod.source);

    const urlCell = mod.download_url
      ? `<a class="url-link" href="${escapeHtml(mod.download_url)}" target="_blank">CDN Link</a>`
      : mod.page_url
        ? `<a class="url-link" href="${escapeHtml(mod.page_url)}" target="_blank">手動DL</a>`
        : `<span style="color: var(--text-muted);">—</span>`;

    tr.innerHTML = `
      <td><span class="dir-badge">${escapeHtml(mod.target_dir)}/</span></td>
      <td>${sourceBadge}</td>
      <td class="file-name-cell">${escapeHtml(mod.file_name)}</td>
      <td>${mod.project_name ? escapeHtml(mod.project_name) : '<span style="color: var(--text-muted);">—</span>'}</td>
      <td>${urlCell}</td>
    `;
    resultsTbody.appendChild(tr);
  });

  // ── R2 アップロード提案 ──
  const r2Prompt = document.getElementById("r2-upload-prompt");
  const r2Desc = document.getElementById("r2-upload-desc");
  const r2Actions = document.getElementById("r2-upload-actions");
  
  if (unknownCount > 0 && r2Prompt) {
    r2Prompt.style.display = "block";
    r2Desc.textContent = window.i18n ? window.i18n.t("r2_upload.desc", [unknownCount]) : `${unknownCount} 個のMODが不明です...`;
    
    r2Actions.innerHTML = "";
    const uploadBtn = document.createElement("button");
    uploadBtn.className = "btn-primary";
    setButtonText(uploadBtn, window.i18n ? window.i18n.t("r2_upload.btn", [unknownCount]) : `R2にアップロード (${unknownCount})`);
    uploadBtn.addEventListener("click", handleR2UploadUnknowns);
    r2Actions.appendChild(uploadBtn);
  } else if (r2Prompt) {
    r2Prompt.style.display = "none";
  }
}

async function handleR2UploadUnknowns() {
  const gamePath = (scanGamePathInput?.value || "").trim();
  if (!gamePath) {
    addLog("⚠ スキャン用ゲームディレクトリを入力してください。", "warning");
    scanGamePathInput?.focus();
    return;
  }

  const r2Config = await invoke("load_r2_config");
  if (!r2Config) {
    alert(window.i18n ? window.i18n.t("r2_upload.no_config_desc") : "R2の設定が必要です");
    switchMode("settings");
    return;
  }

  const unknowns = manifestMods(lastManifest).filter(m => m.source === "unknown" && !m.download_url);
  if (unknowns.length === 0) return;

  const btn = document.querySelector("#r2-upload-actions button");
  if (btn) btn.disabled = true;

  try {
    let successCount = 0;
    for (let i = 0; i < unknowns.length; i++) {
      const mod = unknowns[i];
      if (btn) setButtonText(btn, window.i18n ? window.i18n.t("r2_upload.uploading", [i + 1, unknowns.length]) : `アップロード中... (${i+1}/${unknowns.length})`);
      
      const separator = gamePath.includes("\\") ? "\\" : "/";
      const filePath = `${gamePath.replace(/[\\/]+$/, "")}${separator}${mod.target_dir}${separator}${mod.file_name}`;
      try {
        const publicUrl = await invoke("upload_to_r2", { filePath });
        mod.download_url = publicUrl;
        mod.source = "manual";
        successCount++;
      } catch (e) {
        addLog(`✘ ${mod.file_name}: ${e}`, "error");
      }
    }
    
    // マニフェスト再保存
    const separator = gamePath.includes("\\") ? "\\" : "/";
    const autoSavePath = `${gamePath.replace(/[\\/]+$/, "")}${separator}modlinker-manifest.json`;
    loadedManifestContent = JSON.stringify(lastManifest, null, 2);
    await invoke("save_manifest_to_file", { path: autoSavePath, content: loadedManifestContent });
    
    addLog(window.i18n ? window.i18n.t("r2_upload.done", [successCount]) : `✔ ${successCount} 個のMODをR2にアップロードしました。`, "success");
    
    // 再描画
    renderResults(lastManifest);
  } catch (err) {
    addLog(window.i18n ? window.i18n.t("r2_upload.error", [err]) : `✘ エラー: ${err}`, "error");
  } finally {
    if (btn) btn.disabled = false;
  }
}

// ── マニフェスト保存・エクスポート ──
async function handleSaveManifest() {
  if (!hasManifest(lastManifest)) {
    addLog("⚠ 保存するマニフェストがありません。", "warning");
    return;
  }
  try {
    const filePath = await window.__TAURI__.dialog.save({
      filters: [{ name: 'JSON', extensions: ['json'] }],
      defaultPath: "modlinker-manifest.json",
      title: "マニフェストを保存"
    });
    if (filePath) {
      const json = JSON.stringify(lastManifest, null, 2);
      await invoke("save_manifest_to_file", { path: filePath, content: json });
      addLog(`✔ マニフェストを保存しました: ${filePath}`, "success");
    }
  } catch (err) {
    addLog(`✘ 保存エラー: ${err}`, "error");
  }
}

function handleExportManifest() {
  if (!hasManifest(lastManifest)) {
    addLog("⚠ エクスポートするマニフェストがありません。", "warning");
    return;
  }
  const json = JSON.stringify(lastManifest, null, 2);
  navigator.clipboard.writeText(json)
    .then(() => addLog("✔ マニフェストJSONをクリップボードにコピーしました。", "success"))
    .catch(() => addLog("⚠ クリップボードへのコピーに失敗しました。", "warning"));
}

function escapeHtml(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML.replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}



// ═══════════════════════════════════════════════════════════
//  ModLinker v2.0.0 – 公式ランチャー連携 & スマート自動回収
// ═══════════════════════════════════════════════════════════

// ── v2 DOM要素 ──
let navLauncherBtn;
let launcherManifestInput, launcherBrowseBtn, profileNameInput;
let launcherDetectBox, detectLoaderValue, detectMcValue, detectJavaValue, detectModsValue;
let zgcToggleCheckbox, jvmPlanPreview, jvmPlanArgs;
let startLauncherSyncBtn, launcherSummarySection, launcherSummaryBody;
let selectedMemoryMb = null;

// 待機モーダル
let watchModal, watchPhaseBadge, watchTargetList, watchDirPath, watchChangeDirBtn;
let watchScanNowBtn, watchPickFileBtn, watchDropZone, watchStatusMsg, watchCancelBtn, watchDoneBtn, watchIcon;

// 待機モーダル状態
let watchSession = {
  sessionId: null,
  targets: [],        // [{file_name, target_dir, sha512}]
  gamePath: null,
  watchDir: null,
  isClosed: false,
};

// ランチャー状態
let launcherManifestContent = "";
let launcherDetected = null; // detect_manifest_info の結果
let manualRecommendedJava = null;

// ═══════════════════════════════════════════════════════════
//  ランチャーワンクリック同期
// ═══════════════════════════════════════════════════════════

window.addEventListener("DOMContentLoaded", async () => {
  navLauncherBtn = document.getElementById("nav-launcher-btn");
  launcherManifestInput = document.getElementById("launcher-manifest-input");
  launcherBrowseBtn = document.getElementById("launcher-browse-btn");
  profileNameInput = document.getElementById("profile-name-input");
  launcherDetectBox = document.getElementById("launcher-detect-box");
  detectLoaderValue = document.getElementById("detect-loader-value");
  detectMcValue = document.getElementById("detect-mc-value");
  detectJavaValue = document.getElementById("detect-java-value");
  detectModsValue = document.getElementById("detect-mods-value");
  zgcToggleCheckbox = document.getElementById("zgc-toggle-checkbox");
  jvmPlanPreview = document.getElementById("jvm-plan-preview");
  jvmPlanArgs = document.getElementById("jvm-plan-args");
  startLauncherSyncBtn = document.getElementById("start-launcher-sync-btn");
  launcherSummarySection = document.getElementById("launcher-summary-section");
  launcherSummaryBody = document.getElementById("launcher-summary-body");

  watchModal = document.getElementById("watch-modal");
  watchPhaseBadge = document.getElementById("watch-phase-badge");
  watchTargetList = document.getElementById("watch-target-list");
  watchDirPath = document.getElementById("watch-dir-path");
  watchChangeDirBtn = document.getElementById("watch-change-dir-btn");
  watchScanNowBtn = document.getElementById("watch-scan-now-btn");
  watchPickFileBtn = document.getElementById("watch-pick-file-btn");
  watchDropZone = document.getElementById("watch-drop-zone");
  watchStatusMsg = document.getElementById("watch-status-msg");
  watchCancelBtn = document.getElementById("watch-cancel-btn");
  watchDoneBtn = document.getElementById("watch-done-btn");
  watchIcon = document.getElementById("watch-icon");

  if (navLauncherBtn) navLauncherBtn.addEventListener("click", () => switchMode("launcher"));
  if (launcherBrowseBtn) launcherBrowseBtn.addEventListener("click", handleLauncherBrowseManifest);
  if (launcherManifestInput) launcherManifestInput.addEventListener("click", handleLauncherBrowseManifest);
  if (startLauncherSyncBtn) startLauncherSyncBtn.addEventListener("click", handleLauncherSync);
  document.getElementById("launcher-pack-browse-btn")?.addEventListener("click", handlePackBrowse);
  document.getElementById("launcher-prism-folder-btn")?.addEventListener("click", handlePrismFolder);
  document.getElementById("launcher-open-official-btn")?.addEventListener("click", openOfficialLauncher);
  document.getElementById("refresh-profiles-btn")?.addEventListener("click", refreshManagedProfiles);
  document.getElementById("profiles-go-pack-btn")?.addEventListener("click", () => {
    switchMode("sync");
    revealCreateProfileSection("LOADER");
    requestAnimationFrame(() => document.getElementById("create-profile-section")?.scrollIntoView({ behavior: "smooth", block: "start" }));
  });
  document.getElementById("toggle-manual-profile-btn")?.addEventListener("click", () => {
    const sec = document.getElementById("create-profile-section");
    if (!sec) return;
    if (sec.style.display === "none") {
      revealCreateProfileSection("LOADER");
      sec.scrollIntoView({ behavior: "smooth", block: "start" });
    } else {
      sec.style.display = "none";
    }
  });
  document.getElementById("sync-target-clear-btn")?.addEventListener("click", () => {
    setSyncTargetProfile(null);
    addLog("同期先をリセットしました（新規起動構成として作成されます）。", "info");
  });
  document.getElementById("sync-go-profiles-btn")?.addEventListener("click", focusManagedProfiles);
  document.getElementById("profiles-root-browse-btn")?.addEventListener("click", browseProfilesRoot);
  document.getElementById("profiles-root-reset-btn")?.addEventListener("click", resetProfilesRoot);
  document.getElementById("profiles-root-input")?.addEventListener("change", (e) => { localStorage.setItem("profiles_root", e.target.value.trim()); refreshManagedProfiles(); });
  document.getElementById("managed-profiles-list")?.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-profile-action]");
    if (!btn) return;
    const dir = btn.dataset.dir;
    if (btn.dataset.profileAction === "launch") launchManagedProfile(dir);
    if (btn.dataset.profileAction === "folder") openProfileFolder(dir);
    if (btn.dataset.profileAction === "register") registerManagedProfile(dir);
    if (btn.dataset.profileAction === "sync-here") {
      const target = managedProfiles.find(p => p.game_dir === dir);
      if (target) {
        setSyncTargetProfile(target);
        switchMode("sync");
        addLog(`同期先を起動構成「${target.name}」(${target.game_dir}) に設定しました。`, "info");
      }
    }
    if (btn.dataset.profileAction === "go-pack") {
      switchMode("sync");
      revealCreateProfileSection("LOADER");
      requestAnimationFrame(() => document.getElementById("create-profile-section")?.scrollIntoView({ behavior: "smooth", block: "start" }));
    }
  });
  if (zgcToggleCheckbox) zgcToggleCheckbox.addEventListener("change", () => { updateJvmSummaryBadge(); refreshJvmPreview(); });
  const manualKind = document.getElementById("loader-kind-select");
  const manualMc = document.getElementById("loader-mc-version-input");
  if (manualKind) manualKind.addEventListener("change", () => { updateManualLoaderControls(); refreshManualJava(); });
  if (manualMc) manualMc.addEventListener("change", refreshManualJava);
  updateManualLoaderControls();
  if (watchCancelBtn) watchCancelBtn.addEventListener("click", cancelWatch);
  if (watchDoneBtn) watchDoneBtn.addEventListener("click", closeWatchModal);
  if (watchChangeDirBtn) watchChangeDirBtn.addEventListener("click", changeWatchDir);
  if (watchScanNowBtn) watchScanNowBtn.addEventListener("click", scanNowHandler);
  if (watchPickFileBtn) watchPickFileBtn.addEventListener("click", pickFileHandler);
  if (watchDropZone) {
    watchDropZone.addEventListener("click", pickFileHandler);
    watchDropZone.addEventListener("dragover", (e) => {
      e.preventDefault();
      watchDropZone.classList.add("drag-over");
    });
    watchDropZone.addEventListener("dragleave", () => watchDropZone.classList.remove("drag-over"));
    watchDropZone.addEventListener("drop", (e) => e.preventDefault()); // Tauri drag-drop イベントに委譲
  }

  // メモリチップ
  document.querySelectorAll(".memory-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      document.querySelectorAll(".memory-chip").forEach(c => c.classList.remove("active"));
      chip.classList.add("active");
      selectedMemoryMb = parseInt(chip.dataset.mb, 10);
      updateJvmSummaryBadge();
      refreshJvmPreview();
    });
  });
  // 既定は 8GB をアクティブに
  const defChip = document.querySelector('.memory-chip[data-mb="8192"]');
  if (defChip) defChip.classList.add("active");
  updateJvmSummaryBadge();
  refreshJvmPreview();

  // 進捗リスナー (ランチャー連携)
  if (listen) {
    await listen("launcher-sync-progress", (event) => {
      const { phase, message, progress } = event.payload;
      updateProgress(progress, message);
      addLog(message, phase === "done" ? "success" : phase === "error" ? "error" : "progress");
      updateStatusDot(phase === "done" ? "done" : phase === "error" ? "error" : "running");
    });
    await listen("installer-progress", (event) => {
      const { stage, message } = event.payload;
      addLog(message, stage === "done" ? "success" : stage === "error" ? "error" : "progress");
    });
    await listen("watcher-progress", (event) => {
      handleWatcherProgress(event.payload);
    });
  }

  // Tauri 標準 drag-drop イベント連携 (複数一括対応)
  if (listen) {
    try {
      await listen("tauri://drag-drop", (event) => {
        const paths = event.payload?.paths || [];
        if (watchModal && watchModal.style.display !== "none" && paths.length > 0) {
          placeFromPaths(paths);
        }
      });
    } catch (e) {
      console.warn("drag-drop listen 失敗:", e);
    }
  }
});

function T(key, fallback) { const value = window.i18n?.t(key); return value && value !== key ? value : fallback; }

async function initializeWorkspacePaths() {
  if (gamePathInput && !gamePathInput.value) gamePathInput.value = localStorage.getItem("game_path") || "";
  if (scanGamePathInput && !scanGamePathInput.value) scanGamePathInput.value = localStorage.getItem("scan_game_path") || "";
  const savedProfilesRoot = document.getElementById("profiles-root-input");
  if (savedProfilesRoot && !savedProfilesRoot.value) savedProfilesRoot.value = localStorage.getItem("profiles_root") || "";
  try {
    const paths = await invoke("launcher_paths");
    defaultGameRoot = paths.game_root || "";
    defaultProfilesRoot = paths.profiles_root || "";
    if (gamePathInput && !gamePathInput.value) gamePathInput.value = localStorage.getItem("game_path") || defaultGameRoot;
    if (scanGamePathInput && !scanGamePathInput.value) scanGamePathInput.value = localStorage.getItem("scan_game_path") || defaultGameRoot;
    const root = document.getElementById("profiles-root-input");
    if (root && !root.value) root.value = localStorage.getItem("profiles_root") || defaultProfilesRoot;
    refreshManagedProfiles();
  } catch (_) { /* Browser preview has no native Tauri commands. */ }
}

function profilesRootValue() { return document.getElementById("profiles-root-input")?.value.trim() || null; }

async function browseProfilesRoot() {
  try { const selected = await open({ directory: true, multiple: false, title: T("launcher.profiles_root", "起動構成の保存先") }); if (selected) { const field = document.getElementById("profiles-root-input"); if (field) field.value = selected; localStorage.setItem("profiles_root", selected); refreshManagedProfiles(); } } catch (e) { addLog(String(e), "error"); }
}

function resetProfilesRoot() { const field = document.getElementById("profiles-root-input"); if (field) field.value = defaultProfilesRoot; localStorage.removeItem("profiles_root"); refreshManagedProfiles(); }

async function openOfficialLauncher() {
  try { await invoke("open_official_launcher_cmd", { gamePath: null }); addLog(T("launcher.opened", "公式 Minecraft ランチャーを開きました。ログイン後、ここでパックとMODを管理できます。"), "success"); }
  catch (e) { addLog(`${T("launcher.open_failed", "公式ランチャーを開けませんでした。")}: ${e}`, "warning"); }
}

async function refreshManagedProfiles() {
  if (!window.__TAURI__) return;
  try { managedProfiles = await invoke("list_managed_profiles", { profilesRoot: profilesRootValue() }); renderManagedProfiles(); } catch (e) { if (currentMode === "launcher") addLog(String(e), "warning"); }
}

function formatMemoryGb(mb) {
  const gb = Math.round((mb || 8192) / 1024);
  return `${gb}GB`;
}

function updateJvmSummaryBadge() {
  const el = document.getElementById("launcher-jvm-summary-text");
  if (!el) return;
  const mb = selectedMemoryMb ?? launcherDetected?.tuning?.memory_mb ?? 8192;
  const zgc = zgcToggleCheckbox?.checked ?? true;
  el.textContent = `${formatMemoryGb(mb)} · ${zgc ? "ZGC最適化 ON" : "G1GC"}`;
}

function renderManagedProfiles() {
  const list = document.getElementById("managed-profiles-list");
  if (!list) return;
  if (!managedProfiles.length) {
    list.innerHTML = `<div class="profiles-empty-box"><p class="profiles-empty">${escapeHtml(T("profiles.empty", "まだ起動構成がありません。「ダウンロード」タブから作成するとここに表示されます。"))}</p><button class="btn-ghost btn-sm" data-profile-action="go-pack">ダウンロードで作成 →</button></div>`;
    return;
  }
  list.innerHTML = managedProfiles.map(p => {
    const memMb = p.tuning?.memory_mb;
    const memTag = memMb ? `${formatMemoryGb(memMb)}${p.zgc_enabled ? " · ZGC" : " · G1GC"}` : (p.zgc_enabled ? "ZGC" : "既定JVM");
    return `<div class="profile-item"><div class="profile-item-info"><div class="profile-title-line"><strong>${escapeHtml(p.name)}</strong><span class="profile-mem-badge">${escapeHtml(memTag)}</span></div><small class="profile-dir-line">同期ディレクトリ: ${escapeHtml(p.game_dir)}</small><small>${escapeHtml(loaderLabel(p.loader) || p.version_id)}</small></div><div class="profile-item-actions"><button class="btn-primary btn-sm profile-play" data-profile-action="launch" data-dir="${escapeHtml(p.game_dir)}">${escapeHtml(T("profiles.launch", "公式ランチャーで開く"))}</button><button class="btn-ghost btn-sm" data-profile-action="sync-here" data-dir="${escapeHtml(p.game_dir)}">MODを同期</button><button class="btn-ghost btn-sm" data-profile-action="folder" data-dir="${escapeHtml(p.game_dir)}">${escapeHtml(T("profiles.folder", "フォルダを開く"))}</button>${!p.official_registered ? `<button class="btn-ghost btn-sm" data-profile-action="register" data-dir="${escapeHtml(p.game_dir)}">${escapeHtml(T("profiles.register", "公式ランチャーに登録"))}</button>` : ""}</div></div>`;
  }).join("");
}

async function applyJvmToManagedProfile(gameDir) {
  const memoryMb = selectedMemoryMb ?? 8192;
  const zgcEnabled = zgcToggleCheckbox?.checked ?? true;
  try {
    const res = await invoke("update_profile_jvm_cmd", {
      gameDir,
      profilesRoot: profilesRootValue(),
      memoryMb,
      zgcEnabled,
    });
    addLog(
      res.pending
        ? `✔ 「${res.name}」のメモリを ${formatMemoryGb(res.memory_mb)} (${res.gc_applied}) に更新しました。公式ランチャー終了後に「公式ランチャーに登録」を押してください。`
        : `✔ 「${res.name}」に ${formatMemoryGb(res.memory_mb)} (${res.gc_applied}) を適用しました。`,
      res.pending ? "warning" : "success"
    );
    refreshManagedProfiles();
  } catch (e) {
    addLog(`✘ メモリ設定の適用に失敗: ${e}`, "error");
  }
}

async function registerManagedProfile(gameDir) {
  try { await invoke("register_profile_cmd", { gameDir, profilesRoot: profilesRootValue() }); addLog(T("profiles.registered", "公式ランチャーに起動構成を登録しました。"), "success"); refreshManagedProfiles(); }
  catch (e) { addLog(`${T("profiles.register_failed", "登録できませんでした。公式ランチャーを終了して再試行してください。")}: ${e}`, "warning"); }
}

async function launchManagedProfile(gameDir) {
  try { const result = await invoke("launch_profile_cmd", { gameDir, profilesRoot: profilesRootValue() }); addLog(result.pending ? T("profiles.launch_pending", "公式ランチャーを開きました。登録が保留中の場合は、終了後に再登録してください。") : T("profiles.launch_hint", "公式ランチャーで起動構成「{0}」を選び、プレイを押してください。").replace("{0}", result.name), result.pending ? "warning" : "success"); refreshManagedProfiles(); }
  catch (e) { addLog(`${T("launcher.open_failed", "公式ランチャーを開けませんでした。")}: ${e}`, "warning"); }
}

async function openProfileFolder(gameDir) { try { await invoke("open_profile_folder_cmd", { gameDir, profilesRoot: profilesRootValue() }); } catch (e) { addLog(String(e), "warning"); } }

function resetImportedPack() {
  packImportSequence++; importedPack = null; packStagingId = null; packSource = null;
  const status = document.getElementById("pack-status"); if (status) { status.textContent = ""; status.classList.remove("error"); }
  const manual = document.getElementById("pack-manual"); if (manual) manual.innerHTML = "";
}

async function handlePackBrowse() {
  try { const selected = await open({ directory: false, multiple: false, filters: [{ name: "Prism / CurseForge / Modrinth / ModLinker", extensions: ["zip", "mrpack", "json"] }], title: T("pack.choose", "パックを選択") }); if (selected) await importPack(selected); } catch (e) { addLog(String(e), "warning"); }
}

async function handlePrismFolder() {
  try { const selected = await open({ directory: true, multiple: false, title: T("pack.prism_folder", "Prism フォルダを選択") }); if (selected) await importPack(selected); } catch (e) { addLog(String(e), "warning"); }
}

async function importPack(path) {
  const status = document.getElementById("pack-status");
  const previousName = importedPack?.name;
  resetImportedPack();
  const sequence = packImportSequence;
  launcherManifestContent = ""; launcherDetected = null;
  if (launcherManifestInput) launcherManifestInput.value = "";
  if (launcherDetectBox) launcherDetectBox.style.display = "none";
  if (profileNameInput && previousName && profileNameInput.value.trim() === previousName) profileNameInput.value = "";
  try {
    if (status) { status.classList.remove("error"); status.textContent = T("pack.loading", "パックを解析中..."); }
    const pack = await invoke("import_pack_file", { path, cfApiKey: getCfApiKey() || null });
    if (sequence !== packImportSequence) return;
    importedPack = pack; packStagingId = pack.staging_id; packSource = pack.format;
    launcherManifestContent = JSON.stringify(pack.manifest); launcherDetected = null;
    if (launcherManifestInput) launcherManifestInput.value = path;
    if (profileNameInput && !profileNameInput.value.trim()) profileNameInput.value = pack.name;
    if (status) status.textContent = `${pack.name} · ${pack.format} · ${pack.manifest.mods.length} MOD`;
    renderPackManual(pack.manual || []);
    for (const warning of pack.warnings || []) addLog(warning, "warning");
    revealCreateProfileSection("PACK");
    await detectManifest();
    document.getElementById("create-profile-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) { if (sequence !== packImportSequence) return; if (status) { status.classList.add("error"); status.textContent = String(e); } addLog(String(e), "error"); }
}

function renderPackManual(manual) {
  const list = document.getElementById("pack-manual");
  if (!list) return;
  list.innerHTML = manual.map(m => `<button class="btn-ghost btn-sm" data-pack-url="${escapeHtml(m.page_url || "")}" ${m.page_url ? "" : "disabled"}>${escapeHtml(m.file_name)} · ${escapeHtml(T("pack.manual", "手動DL"))} ↗</button>`).join("");
  list.querySelectorAll("[data-pack-url]").forEach(btn => btn.addEventListener("click", () => { if (btn.dataset.packUrl) openExternalUrls([btn.dataset.packUrl]).catch(e => addLog(String(e), "warning")); }));
}

// マニフェスト選択 (ランチャーパネル)
async function handleLauncherBrowseManifest() {
  try {
    const selected = await open({
      directory: false, multiple: false,
      filters: [{ name: "JSON", extensions: ["json"] }],
      title: "マニフェストファイル (JSON) を選択"
    });
    if (selected) {
      const content = await invoke("read_file_content", { path: selected });
      resetImportedPack();
      launcherManifestContent = content;
      launcherDetected = null;
      launcherDetectBox.style.display = "none";
      if (launcherManifestInput) launcherManifestInput.value = selected;
      addLog(`マニフェストを読み込みました: ${selected}`, "info");
      await detectManifest();
    }
  } catch (err) {
    addLog(`ファイル読み込みエラー: ${err}`, "error");
  }
}

// マニフェスト検出 (ローダー/バージョン/MOD数)
async function detectManifest() {
  const content = launcherManifestContent.trim();
  if (!content) return;
  try {
    const info = await invoke("detect_manifest_info", { manifestJson: content });
    if (launcherManifestContent.trim() !== content) return;
    launcherDetected = info;

    launcherDetectBox.style.display = "flex";
    const loader = info.loader;
    detectLoaderValue.textContent = loader ? loaderLabel({ kind: loader.kind }) : (window.i18n?.t("launcher.no_loader") || "指定なし (MOD同期のみ)");
    detectMcValue.textContent = loader ? loader.mc_version : "—";
    const recJava = info.recommended_java ?? info.tuning?.recommended_java ?? (loader ? 21 : 8);
    detectJavaValue.textContent = `Java ${recJava}`;
    detectJavaValue.style.color = "";

    detectModsValue.textContent = `${info.mod_count}`;
    if (profileNameInput && !profileNameInput.value.trim() && loader) {
      profileNameInput.value = loaderLabel(loader);
    }
    const overrideGroup = document.getElementById("loader-override-group");
    if (overrideGroup) overrideGroup.style.display = loader ? "none" : "flex";
    updateMemorySelection();
    refreshJvmPreview();
    addLog(`ローダー検出: ${loader ? loader.kind : "なし"} / MC ${loader ? loader.mc_version : "-"} / MOD ${info.mod_count} 件`, "info");

    // 固定版はネットワーク不要。未固定版とJava探索は並行して表示を更新。
    let loaderTask = Promise.resolve();
    if (loader && loader.kind !== "vanilla" && loader.mc_version) {
      if (loader.loader_version) {
        detectLoaderValue.textContent += ` (${window.i18n?.t("launcher.pinned_version") || "固定"}: ${loader.loader_version})`;
      } else {
        loaderTask = invoke("resolve_loader_version", { loader: { kind: loader.kind, mc_version: loader.mc_version, loader_version: null } })
          .then(ver => { if (launcherDetected === info) detectLoaderValue.textContent += ` (${window.i18n?.t("launcher.latest_version") || "最新"}: ${ver})`; })
          .catch(() => {});
      }
    }
    const javaTask = invoke("resolve_java", { requiredMajor: recJava }).then(rt => {
      if (launcherDetected !== info) return;
      if (rt && rt.major_version >= recJava) {
        detectJavaValue.textContent = `Java ${rt.major_version} (v${rt.version_string}) ✓ 内蔵/システム`;
      } else if (rt) {
        detectJavaValue.textContent = `Java ${rt.major_version} — ${window.i18n?.t("launcher.java_required", [recJava]) || `Java ${recJava} 以上が必要です`}`;
        detectJavaValue.style.color = "var(--accent-warning)";
      } else {
        detectJavaValue.textContent = `Java ${recJava} — ${window.i18n?.t("launcher.java_not_found") || "未検出 (公式ランチャー内蔵Javaを探索)"}`;
        detectJavaValue.style.color = "var(--accent-warning)";
      }
    }).catch(() => {});
    await Promise.all([loaderTask, javaTask]);
  } catch (err) {
    launcherDetected = null;
    launcherDetectBox.style.display = "none";
    const overrideGroup = document.getElementById("loader-override-group");
    if (overrideGroup) overrideGroup.style.display = "flex";
    addLog(`マニフェスト解析エラー: ${err}`, "error");
  }
}

function updateManualLoaderControls() {
  const kind = document.getElementById("loader-kind-select")?.value || "none";
  const mc = document.getElementById("loader-mc-version-input");
  const version = document.getElementById("loader-version-input");
  if (mc) mc.disabled = kind === "none";
  if (version) version.disabled = kind === "none" || kind === "vanilla";
}

async function refreshManualJava() {
  const kind = document.getElementById("loader-kind-select")?.value || "none";
  const mc = document.getElementById("loader-mc-version-input")?.value.trim();
  manualRecommendedJava = null;
  if (kind !== "none" && mc) {
    try { manualRecommendedJava = await invoke("recommended_java_for_mc_cmd", { mcVersion: mc }); } catch (_) { /* 入力途中 */ }
  }
  refreshJvmPreview();
}

function updateMemorySelection() {
  const memory = selectedMemoryMb ?? launcherDetected?.tuning?.memory_mb ?? 8192;
  document.querySelectorAll(".memory-chip").forEach(chip => chip.classList.toggle("active", Number(chip.dataset.mb) === memory));
  updateJvmSummaryBadge();
}

// JVM プランプレビュー更新
function currentTuning() {
  const recJava = Math.max(launcherDetected?.recommended_java ?? 21, launcherDetected?.tuning?.recommended_java ?? 21, launcherDetected?.loader ? 21 : (manualRecommendedJava ?? 21));
  return {
    recommended_java: recJava,
    gc: launcherDetected?.tuning?.gc || "auto",
    memory_mb: selectedMemoryMb ?? launcherDetected?.tuning?.memory_mb ?? 8192,
    always_pre_touch: launcherDetected?.tuning?.always_pre_touch ?? false,
  };
}

async function refreshJvmPreview() {
  if (!jvmPlanPreview) return;
  if (!window.__TAURI__) { jvmPlanPreview.style.display = "none"; return; }
  try {
    const plan = await invoke("plan_jvm_args", {
      tuningJson: currentTuning(),
      zgcEnabled: zgcToggleCheckbox?.checked ?? false,
      javaMajor: null,
    });
    jvmPlanArgs.textContent = plan.args.join(" ");
    jvmPlanPreview.style.display = "block";
  } catch (e) {
    jvmPlanPreview.style.display = "none";
  }
}

// 起動構成を作成 / ワンクリック同期実行 (ダウンロード画面: マニフェスト・パック・ローダー単体すべて対応)
async function handleLauncherSync() {
  // 公式ランチャーの .minecraft ルートを常に使用 (隔離プロファイルフォルダと混同しない)
  const gamePath = (defaultGameRoot || "").trim();
  const kindSel = document.getElementById("loader-kind-select");
  const mcInput = document.getElementById("loader-mc-version-input");
  const versionInput = document.getElementById("loader-version-input");
  const manualLoader = manualLoaderOverride(kindSel?.value, mcInput?.value, versionInput?.value);
  const activeManifest = launcherManifestContent.trim() || loadedManifestContent.trim();

  if (!activeManifest && !manualLoader) {
    addLog("⚠ ローダーとMCバージョンを指定するか、マニフェスト/パックを読み込んでください。", "warning");
    return;
  }
  if (manualLoader && !manualLoader.mc_version && !launcherDetected?.loader) {
    addLog("⚠ MCバージョンを入力してください (例: 1.21.1)。", "warning");
    mcInput?.focus();
    return;
  }
  const profileName = profileNameInput.value.trim() || (manualLoader ? loaderLabel(manualLoader) : "ModLinker Profile");

  if (isProcessing) return;
  setProcessingState(startLauncherSyncBtn, true, "同期中...");
  launcherSummarySection.style.display = "none";
  addLog(`⚡ 起動構成を作成・同期開始: 「${profileName}」`, "info");

  const loaderOverride = launcherDetected?.loader ? null : manualLoader;

  try {
    const summary = await invoke("run_launcher_sync", {
      gamePath: gamePath,
      manifestJson: activeManifest || JSON.stringify({ format_version: 2, mods: [] }),
      options: {
        profileName: profileName,
        zgcEnabled: zgcToggleCheckbox?.checked ?? false,
        loaderOverride: loaderOverride,
        skipUnofficial: skipR2Checkbox?.checked ?? false,
        memoryMb: selectedMemoryMb ?? (launcherDetected?.tuning ? null : 8192),
        profilesRoot: document.getElementById("profiles-root-input")?.value.trim() || null,
        packStagingId,
        source: packSource || (activeManifest ? "manifest" : "standalone"),
        locale: window.i18n?.getCurrentLocale?.() || null,
      }
    });
    renderLauncherSummary(summary);
    refreshManagedProfiles();
    const pendingManuals = Array.isArray(summary.manual_targets)
      ? summary.manual_targets
      : (launcherDetected?.manual_targets || []);
    if (pendingManuals.length > 0) {
      currentManualTargets = pendingManuals;
      renderManualDlSection(pendingManuals, summary.profile_game_dir);
      requestAnimationFrame(() => launcherSummarySection?.scrollIntoView({ behavior: "smooth", block: "start" }));
    } else {
      currentManualTargets = [];
      renderManualDlSection([], summary.profile_game_dir);
      showSyncDoneAndFocusProfiles();
    }
    if (summary.official_profile_pending) addLog(summary.official_profile_error || "公式ランチャー登録は保留中です。", "warning");
    if (summary.failed?.length) {
      addLog(`⚠ プロファイル「${profileName}」を作成しましたが、${summary.failed.length} 個のMODが失敗しました。`, "warning");
    } else {
      addLog(summary.official_profile_pending ? `✅ MOD同期完了。公式ランチャー登録は後で行えます。` : `✅ 完了! 「起動構成」タブまたは公式ランチャーで「${profileName}」を起動できます。`, "success");
    }
  } catch (err) {
    addLog(`✘ 同期エラー: ${err}`, "error");
    updateProgress(0, "エラーが発生しました");
    updateStatusDot("error");
    try {
      const fallback = await invoke("plan_jvm_fallback", { tuningJson: currentTuning(), javaMajor: null });
      addLog(`🛟 フォールバックプラン (G1GC): ${fallback.args.join(" ")}`, "warning");
    } catch (e) { /* noop */ }
  } finally {
    setProcessingState(startLauncherSyncBtn, false, "起動構成を作成 / 同期開始");
    if (startLauncherSyncBtn) {
      const span = startLauncherSyncBtn.querySelector("span");
      if (span) span.textContent = window.i18n?.t("launcher.start") || "起動構成を作成 / 同期開始";
    }
  }
}

function renderLauncherSummary(s) {
  launcherSummarySection.style.display = "block";
  const T = (k, fb) => { const value = window.i18n?.t(k); return value && value !== k ? value : fb; };
  const rows = [
    [T("summary.profile", "プロファイル"), s.profile_name || s.profile_key, true],
    [T("summary.game_dir", "プロファイル用 gameDir"), s.profile_game_dir],
    [T("summary.loader", "ローダー"), s.loader_version_id || "—"],
    [T("summary.loader_installed", "ローダー導入済み"), s.loader_version_id ? (s.loader_already_installed ? T("summary.yes", "はい") : T("summary.no", "いいえ")) : "—"],
    [T("summary.java", "Java"), s.java_executable || "システム既定"],
    [T("summary.jvm_args", "JVM引数 (型安全生成)"), s.jvm_plan.args.join(" ")],
    [T("summary.gc_memory", "GC / メモリ"), `${s.jvm_plan.gc_applied} / ${s.jvm_plan.memory_mb}MB`],
    [T("summary.downloaded", "DL済み MOD"), s.rescued_modrinth > 0 ? `${s.downloaded} (うち Modrinth 自動救済 ${s.rescued_modrinth} 件)` : `${s.downloaded}`],
    [T("summary.up_to_date", "最新 (DL不要)"), `${s.up_to_date ?? 0}`],
    [T("summary.skipped", "スキップ"), `${s.skipped}`],
    [T("summary.failed", "失敗"), s.failed.length > 0 ? s.failed.join(", ") : "—"],
    [T("summary.backup", "profiles バックアップ"), s.backup_path || "—"],
    [T("summary.official", "公式ランチャー登録"), s.official_profile_pending
      ? (s.official_profile_error || T("profiles.pending", "保留中"))
      : `${T("summary.yes", "はい")}${s.official_profiles_path ? ` (${s.official_profiles_path})` : ""}`],
  ];
  const pendingBannerHtml = s.official_profile_pending
    ? `<div class="manual-alert-card manual-alert-inline"><div class="manual-alert-head"><div class="manual-alert-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div><div class="manual-alert-copy"><strong>公式ランチャーへの起動構成登録が保留されています</strong><p class="hint-text" style="margin: 0;">${escapeHtml(s.official_profile_error || "公式ランチャーを閉じてから「公式ランチャーに登録」を押してください。")}</p></div><button type="button" class="btn-amber" id="summary-register-banner-btn">公式ランチャーに登録</button></div></div>`
    : "";
  const manualList = Array.isArray(s.manual_targets) ? s.manual_targets : (launcherDetected?.manual_targets || []);
  const manualBannerHtml = manualList.length > 0
    ? `<div class="manual-alert-card manual-alert-inline"><div class="manual-alert-head"><div class="manual-alert-icon" aria-hidden="true"><svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg></div><div class="manual-alert-copy"><strong>手動ダウンロードが必要なMODが ${manualList.length} 件あります</strong><p class="hint-text" style="margin: 0;">自動DLは完了しました。残り ${manualList.length} 件を手動DLすると自動的にこの起動構成へ配置されます。</p></div><button type="button" class="btn-amber" id="summary-manual-banner-btn">手動DLを開始 (${manualList.length} 件) →</button></div></div>`
    : "";
  launcherSummaryBody.innerHTML = pendingBannerHtml + manualBannerHtml + rows.map(([k, v, ok]) =>
    `<div class="summary-row"><span class="summary-key">${escapeHtml(String(k))}</span><span class="summary-val ${ok ? "summary-ok" : ""}">${escapeHtml(String(v ?? ""))}</span></div>`
  ).join("");
  if (s.jvm_plan.notes?.length) launcherSummaryBody.innerHTML += `<div class="summary-row"><span class="summary-key">${escapeHtml(T("summary.notes", "メモ"))}</span><span class="summary-val">${escapeHtml(s.jvm_plan.notes.join(" / "))}</span></div>`;
  launcherSummaryBody.innerHTML += `<div class="summary-actions"><button class="btn-primary btn-sm" id="summary-launch-btn">${escapeHtml(T("profiles.launch", "公式ランチャーで開く"))}</button><button class="btn-ghost btn-sm" id="summary-folder-btn">${escapeHtml(T("profiles.folder", "フォルダを開く"))}</button>${s.official_profile_pending ? `<button class="btn-ghost btn-sm" id="summary-register-btn">${escapeHtml(T("profiles.register", "公式ランチャーに登録"))}</button>` : ""}${manualList.length ? `<button class="btn-ghost btn-sm" id="summary-manual-btn">${escapeHtml(T("pack.manual", "手動DL一覧"))} (${manualList.length})</button>` : ""}</div>`;
  document.getElementById("summary-launch-btn")?.addEventListener("click", () => launchManagedProfile(s.profile_game_dir));
  document.getElementById("summary-folder-btn")?.addEventListener("click", () => openProfileFolder(s.profile_game_dir));
  document.getElementById("summary-register-btn")?.addEventListener("click", () => registerManagedProfile(s.profile_game_dir));
  document.getElementById("summary-register-banner-btn")?.addEventListener("click", () => registerManagedProfile(s.profile_game_dir));
  const triggerManual = () => { currentManualTargets = manualList; openWatchModal(s.profile_game_dir); };
  document.getElementById("summary-manual-btn")?.addEventListener("click", triggerManual);
  document.getElementById("summary-manual-banner-btn")?.addEventListener("click", triggerManual);
}


// ═══════════════════════════════════════════════════════════
//  📥 スマート手動MOD自動回収 (待機モーダル)
// ═══════════════════════════════════════════════════════════

async function openWatchModal(gameDir = null) {
  const gamePath = gameDir || gamePathInput.value.trim();
  if (!gamePath || currentManualTargets.length === 0) return;

  // 手動DL対象のターゲットを構築 (ハッシュ優先 + 同一MOD/MCバージョン一致のフォールバック情報も付与)
  const fallbackMc = launcherDetected?.loader?.mc_version || null;
  const fallbackLoader = launcherDetected?.loader?.kind || null;
  watchSession.targets = currentManualTargets
    .filter(m => m.sha512 || m.sha1 || m.file_name)
    .map(m => ({
      file_name: m.file_name,
      target_dir: m.target_dir,
      sha512: m.sha512 || "",
      sha1: m.sha1 || null,
      page_url: m.page_url,
      search_url: m.search_url || null,
      project_name: m.project_name || null,
      mc_version: m.mc_version || fallbackMc,
      loader_kind: m.loader_kind || fallbackLoader,
    }));

  if (watchSession.targets.length === 0) {
    // ハッシュなしの古いマニフェスト → 従来動作 (ブラウザを開くだけ)
    addLog("⚠ 自動回収対象が特定できませんでした。ブラウザで手動DLし、起動構成の mods フォルダへ配置してください。", "warning");
    const fallbackUrls = currentManualTargets.map(item => item.page_url).filter(Boolean);
    if (fallbackUrls.length > 0) await openExternalUrls(fallbackUrls).catch(() => {});
    return;
  }

  watchSession.gamePath = gamePath;
  watchSession.isClosed = false;

  // 監視先を自動特定 (設定 > ブラウザPreferences > OS標準)
  let dir;
  try {
    const resolved = await invoke("resolve_download_dir_cmd", { preferred: localStorage.getItem("watch_dir") || null });
    dir = resolved.path;
    watchSession.autoSource = resolved.source;
    if (resolved.browser) addLog(`📁 ${resolved.browser} のダウンロード先を検出: ${dir}`, "info");
  } catch (e) {
    dir = null;
  }

  // 監視開始
  try {
    const res = await invoke("start_download_watcher", {
      targetsJson: JSON.stringify(watchSession.targets),
      watchDir: dir,
      destRoot: gamePath,
    });
    watchSession.sessionId = res.session_id;
    watchSession.watchDir = res.watch_dir;
    watchDirPath.textContent = res.watch_dir;
    addLog(`📥 ダウンロード待機モーダルを表示 (監視先: ${res.watch_dir})`, "info");
  } catch (err) {
    addLog(`✘ 監視開始失敗: ${err}`, "error");
    return;
  }

  // 絞り込み済みDLページを外部ブラウザで開く (既定: 1つの新しいウィンドウに全対象をまとめて開く)
  const urlsToOpen = watchSession.targets.map(t => t.page_url).filter(Boolean);
  if (urlsToOpen.length > 0) {
    addLog(
      isNewWindowBrowserMode()
        ? `新しいブラウザウィンドウでDLページを開きます (${urlsToOpen.length} 個)`
        : `ブラウザでDLページを開きます (${urlsToOpen.length} 個)`,
      "info"
    );
    await openExternalUrls(urlsToOpen).catch(e => addLog(`ブラウザを開けませんでした: ${e}`, "error"));
  }

  // CurseForge検索ページが含まれる時だけ「Filesタブから選んでね」ガイドを表示
  const cfTip = document.getElementById("watch-cf-tip");
  if (cfTip) {
    const hasCfSearch = watchSession.targets.some(t => t.page_url && t.page_url.includes("curseforge.com/minecraft/search"));
    cfTip.style.display = hasCfSearch ? "block" : "none";
  }

  // モーダルを描画（トリガー起点 scale(0.95)->1 + opacity の割り込み可能な出現）
  renderWatchTargets();
  setWatchPhase("waiting");
  watchStatusMsg.textContent = "";
  watchStatusMsg.classList.remove("is-mismatch");
  watchDoneBtn.style.display = "none";
  watchCancelBtn.style.display = "";
  if (watchModal._closeTimer) {
    clearTimeout(watchModal._closeTimer);
    watchModal._closeTimer = null;
  }
  watchModal.style.display = "flex";
  requestAnimationFrame(() => watchModal.classList.add("is-open"));
}

function renderWatchTargets() {
  watchTargetList.innerHTML = watchSession.targets.map((t, i) => {
    const hasAltSearch = t.search_url && t.search_url !== t.page_url;
    return `
    <div class="watch-target-item" id="watch-target-${i}">
      <span class="dir-badge">${escapeHtml(t.target_dir)}/</span>
      <span class="t-name">${escapeHtml(t.file_name)}</span>
      ${t.page_url ? `<button type="button" class="btn-ghost btn-xs watch-open-url-btn" data-watch-url="${escapeHtml(t.page_url)}">DLページ ↗</button>` : ""}
      ${hasAltSearch ? `<button type="button" class="btn-ghost btn-xs watch-open-url-btn" data-watch-url="${escapeHtml(t.search_url)}" title="404等で開けない場合は検索から探せます">検索 ↗</button>` : ""}
      <span class="t-status" data-status="waiting">${window.i18n?.t("watch.item.waiting") || "待機中"}</span>
    </div>
  `;
  }).join("");
  watchTargetList.querySelectorAll(".watch-open-url-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      if (btn.dataset.watchUrl) openExternalUrls([btn.dataset.watchUrl]).catch(e => addLog(String(e), "warning"));
    });
  });
}

function setWatchPhase(phase) {
  const label = {
    waiting: window.i18n?.t("watch.phase.waiting") || "待機中",
    hashing: window.i18n?.t("watch.phase.hashing") || "ハッシュ検証中",
    placed: window.i18n?.t("watch.phase.placed") || "配置完了",
    completed: window.i18n?.t("watch.phase.completed") || "回収完了",
  }[phase] || phase;
  watchPhaseBadge.textContent = label;
  watchPhaseBadge.className = "watch-phase-badge " + phase;
}

// ステータス確認の控えめな GPU マイクロフィードバック（過度なバウンス・常時揺れなし）
function startPulse() {}
function stopPulse() {}

// watcher イベント処理
function handleWatcherProgress(ev) {
  if (!watchSession.sessionId || ev.session_id !== watchSession.sessionId) return;
  const level = (ev.warning || ev.phase === "mismatch") ? "warning" : (ev.phase === "placed" || ev.phase === "completed" ? "success" : "info");
  addLog(ev.message, level);
  watchStatusMsg.textContent = ev.message;
  watchStatusMsg.classList.toggle("is-mismatch", ev.phase === "mismatch");

  if (ev.phase === "mismatch") {
    setWatchPhase("waiting");
    return;
  }

  if (ev.phase === "detected" || ev.phase === "hashing") {
    setWatchPhase("hashing");
    // 対応するアイテムを検証中に
    if (ev.matched_file) markTarget(ev.matched_file, "hashing");
    else document.querySelectorAll(".watch-target-item:not(.placed)").forEach(el => {
      if (el.querySelector(".t-status")) setItemStatus(el, "hashing");
    });
  }

  if (ev.phase === "placed") {
    setWatchPhase("placed");
    markTarget(ev.matched_file, "placed", ev.warning || null);
    if (watchPhaseBadge && !window.matchMedia("(prefers-reduced-motion: reduce)").matches && typeof watchPhaseBadge.animate === "function") {
      watchPhaseBadge.animate(
        [
          { transform: "scale(0.95)", opacity: 0.7 },
          { transform: "scale(1)", opacity: 1 }
        ],
        { duration: 180, easing: "cubic-bezier(0.22, 1, 0.36, 1)" }
      );
    }
  }

  if (ev.phase === "completed") {
    setWatchPhase("completed");
    stopPulse();
    watchDoneBtn.style.display = "";
    watchCancelBtn.style.display = "none";
    watchSession.sessionId = null; // 自動停止済み
  }
}

function setItemStatus(el, state, warning = null) {
  const st = el.querySelector(".t-status");
  if (!st) return;
  if (state === "placed" && warning) {
    st.textContent = "⚠ 別ver配置OK";
    st.title = warning;
    st.dataset.status = "placed-warn";
    return;
  }
  const label = state === "placed"
    ? (window.i18n?.t("watch.item.placed") || "✔ 配置済み")
    : state === "hashing"
      ? (window.i18n?.t("watch.item.hashing") || "検証中...")
      : (window.i18n?.t("watch.item.waiting") || "待機中");
  st.textContent = label;
  st.title = "";
  st.dataset.status = state;
}

function markTarget(fileName, state, warning = null) {
  watchSession.targets.forEach((t, i) => {
    if (t.file_name === fileName) {
      if (state === "placed") t.placed = true;
      const el = document.getElementById(`watch-target-${i}`);
      if (el) {
        setItemStatus(el, state, warning);
        if (state === "placed") el.classList.add("placed");
        if (warning) el.classList.add("placed-warn");
        if (state === "hashing") el.classList.add("hashing");
      }
    }
  });
}

// 監視先変更
async function changeWatchDir() {
  try {
    const selected = await open({ directory: true, multiple: false, title: "ダウンロードフォルダを選択" });
    if (!selected) return;
    localStorage.setItem("watch_dir", selected);
    await restartWatcher(selected);
  } catch (e) {
    addLog(`フォルダ選択エラー: ${e}`, "error");
  }
}

async function restartWatcher(dir) {
  // 既存セッションを確実に破棄して再開
  if (watchSession.sessionId) {
    await invoke("stop_download_watcher", { sessionId: watchSession.sessionId }).catch(() => {});
    watchSession.sessionId = null;
  }
  if (watchSession.isClosed) return;
  try {
    const res = await invoke("start_download_watcher", {
      targetsJson: JSON.stringify(watchSession.targets.filter(t => !isTargetPlaced(t))),
      watchDir: dir,
      destRoot: watchSession.gamePath,
    });
    watchSession.sessionId = res.session_id;
    watchSession.watchDir = res.watch_dir;
    watchDirPath.textContent = res.watch_dir;
    setWatchPhase("waiting");
    startPulse();
    addLog(`📁 監視先を変更: ${res.watch_dir}`, "info");
  } catch (err) {
    addLog(`✘ 監視再開失敗: ${err}`, "error");
  }
}

function isTargetPlaced(t) {
  return watchSession.targets.find(x => x.file_name === t?.file_name)?.placed === true;
}

// 🔍 ワンショットスキャン (フォールバック)
async function scanNowHandler() {
  if (!watchSession.gamePath) return;
  addLog("🔍 ダウンロードフォルダをスキャン中 (一括ハッシュ照合)...", "info");
  setWatchPhase("hashing");
  try {
    const result = await invoke("scan_download_dir_once", {
      targetsJson: JSON.stringify(watchSession.targets.filter(t => !t.placed)),
      watchDir: watchSession.watchDir,
      destRoot: watchSession.gamePath,
    });
    if (result.matched.length > 0) {
      const warnMap = new Map(result.warnings || []);
      for (const m of result.matched) {
        const w = warnMap.get(m.file_name) || null;
        markTarget(m.file_name, "placed", w);
        addLog(w ? `⚠ ${m.file_name} (${w})` : `✔ 配置完了: ${m.file_name} (ハッシュ一致)`, w ? "warning" : "success");
      }
      setWatchPhase("placed");
      checkAllPlaced();
    } else {
      addLog("一致するファイルは見つかりませんでした。ダウンロードが完了してから再度スキャンしてください。", "warning");
      setWatchPhase("waiting");
    }
  } catch (err) {
    addLog(`✘ スキャン失敗: ${err}`, "error");
    setWatchPhase("waiting");
  }
}

// 📂 ファイル直接選択 (フォールバック)
async function pickFileHandler() {
  try {
    const selected = await open({
      directory: false, multiple: true,
      filters: [{ name: "MODファイル", extensions: ["jar", "zip"] }],
      title: "ダウンロード済みのJARファイルを選択"
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    await placeFromPaths(paths);
  } catch (e) {
    addLog(`ファイル選択エラー: ${e}`, "error");
  }
}

async function placeFromPaths(paths) {
  if (!watchSession.gamePath || paths.length === 0) return;
  addLog(`📂 ${paths.length} 個のファイルをハッシュ照合中...`, "info");
  setWatchPhase("hashing");
  try {
    const result = await invoke("place_files_from_paths", {
      paths: paths,
      targetsJson: JSON.stringify(watchSession.targets.filter(t => !t.placed)),
      destRoot: watchSession.gamePath,
    });
    const warnMap = new Map(result.warnings || []);
    for (const p of result.placed) {
      const w = warnMap.get(p.file_name) || null;
      markTarget(p.file_name, "placed", w);
      addLog(w ? `⚠ ${p.file_name} (${w})` : `✔ 配置完了: ${p.file_name} (ハッシュ一致)`, w ? "warning" : "success");
    }
    for (const [path, reason] of result.failed) {
      addLog(`✘ ${path}: ${reason}`, "error");
    }
    if (result.placed.length > 0) {
      setWatchPhase("placed");
      checkAllPlaced();
    } else {
      setWatchPhase("waiting");
    }
  } catch (err) {
    addLog(`✘ 配置失敗: ${err}`, "error");
    setWatchPhase("waiting");
  }
}

function checkAllPlaced() {
  const remaining = watchSession.targets.filter(t => !t.placed);
  if (remaining.length === 0) {
    setWatchPhase("completed");
    stopPulse();
    watchDoneBtn.style.display = "";
    watchCancelBtn.style.display = "none";
    if (watchSession.sessionId) {
      invoke("stop_download_watcher", { sessionId: watchSession.sessionId }).catch(() => {});
      watchSession.sessionId = null;
    }
  }
}

// キャンセル → ウォッチャー確実に破棄
async function cancelWatch() {
  if (watchSession.sessionId) {
    try {
      await invoke("stop_download_watcher", { sessionId: watchSession.sessionId });
      addLog("監視を停止・破棄しました。", "info");
    } catch (e) { /* 既に停止済み */ }
    watchSession.sessionId = null;
  }
  closeWatchModal();
}

function closeWatchModal() {
  watchSession.isClosed = true;
  // モーダルを閉じたら監視は必ず停止 (常時バックグラウンド監視は絶対禁止)
  if (watchSession.sessionId) {
    invoke("stop_download_watcher", { sessionId: watchSession.sessionId }).catch(() => {});
    watchSession.sessionId = null;
  }
  stopPulse();
  watchModal.classList.remove("is-open");
  if (watchModal._closeTimer) clearTimeout(watchModal._closeTimer);
  const closeDelay = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 220;
  watchModal._closeTimer = setTimeout(() => {
    if (!watchModal.classList.contains("is-open")) {
      watchModal.style.display = "none";
    }
    watchModal._closeTimer = null;
  }, closeDelay);
  // 手動DLリストを更新 (未配置のみ)
  const hadTargets = watchSession.targets.length > 0;
  currentManualTargets = currentManualTargets.filter(m => {
    const t = watchSession.targets.find(x => x.file_name === m.file_name);
    return !(t && t.placed);
  });
  if (manualDlList) {
    if (currentManualTargets.length > 0) {
      renderManualDlSection(currentManualTargets, watchSession.gamePath);
      requestAnimationFrame(() => manualDlSection?.scrollIntoView({ behavior: "smooth", block: "center" }));
    } else {
      manualDlSection.style.display = "none";
      if (hadTargets && currentMode === "sync") {
        showSyncDoneAndFocusProfiles();
      }
    }
  }
  addLog("モーダルを閉じました (監視は自動停止済み)。", "info");
}
