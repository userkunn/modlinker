// ═══════════════════════════════════════════════════════════
//  ModLinker v2 – 主要ブラウザのカスタムダウンロード先解決 (要件 2-B)
//
//  監視対象フォルダは、以下の優先順位で自動特定する:
//   1. アプリ内設定 (ユーザーが手動で変更・記憶させたパスがあれば最優先)
//   2. 主要 Chromium 系ブラウザの Preferences JSON (download.default_directory)
//      - Chrome / Edge / Brave / Arc / Opera / Opera GX
//   3. OS 標準の Downloads ディレクトリ
// ═══════════════════════════════════════════════════════════

use std::path::PathBuf;

use serde::Serialize;

/// 解決結果
#[derive(Serialize, Debug)]
pub struct ResolvedDownloadDir {
    pub path: String,
    /// "user_setting" | "browser_preference" | "os_default" | "fallback_home"
    pub source: String,
    /// 検出したブラウザ名 (例: "Chrome", "Edge")
    pub browser: Option<String>,
}

struct BrowserPref {
    name: &'static str,
    paths: fn() -> Vec<PathBuf>,
}

fn chromium_paths(
    base_candidates: Vec<PathBuf>,
    profile_dirs: &[&str],
) -> Vec<PathBuf> {
    let mut out = Vec::new();
    for base in base_candidates {
        for pd in profile_dirs {
            out.push(base.join(pd).join("Preferences"));
        }
    }
    out
}

/// 各ブラウザの User Data ディレクトリ候補 (OS別)
fn chrome_base() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut v = Vec::new();
        if let Some(lad) = std::env::var_os("LOCALAPPDATA") {
            v.push(PathBuf::from(lad).join("Google").join("Chrome").join("User Data"));
        }
        v
    }
    #[cfg(target_os = "macos")]
    {
        vec![dirs::home_dir().map_or_else(
            || PathBuf::from("Library/Application Support/Google/Chrome"),
            |h| h.join("Library/Application Support/Google/Chrome"),
        )]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        vec![dirs::config_dir().map_or_else(
            || PathBuf::from(".config/google-chrome"),
            |c| c.join("google-chrome"),
        )]
    }
}

fn edge_base() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut v = Vec::new();
        if let Some(lad) = std::env::var_os("LOCALAPPDATA") {
            v.push(PathBuf::from(lad).join("Microsoft").join("Edge").join("User Data"));
        }
        v
    }
    #[cfg(target_os = "macos")]
    {
        vec![dirs::home_dir().map_or_else(
            || PathBuf::from("Library/Application Support/Microsoft Edge"),
            |h| h.join("Library/Application Support/Microsoft Edge"),
        )]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        vec![dirs::config_dir().map_or_else(
            || PathBuf::from(".config/microsoft-edge"),
            |c| c.join("microsoft-edge"),
        )]
    }
}

fn brave_base() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut v = Vec::new();
        if let Some(lad) = std::env::var_os("LOCALAPPDATA") {
            v.push(PathBuf::from(lad).join("BraveSoftware").join("Brave-Browser").join("User Data"));
        }
        v
    }
    #[cfg(target_os = "macos")]
    {
        vec![dirs::home_dir().map_or_else(
            || PathBuf::from("Library/Application Support/BraveSoftware/Brave-Browser"),
            |h| h.join("Library/Application Support/BraveSoftware/Brave-Browser"),
        )]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        vec![dirs::config_dir().map_or_else(
            || PathBuf::from(".config/BraveSoftware/Brave-Browser"),
            |c| c.join("BraveSoftware/Brave-Browser"),
        )]
    }
}

fn arc_base() -> Vec<PathBuf> {
    #[cfg(target_os = "windows")]
    {
        let mut v = Vec::new();
        if let Some(lad) = std::env::var_os("LOCALAPPDATA") {
            v.push(PathBuf::from(lad).join("TheBrowserCompany").join("Arc").join("User Data"));
        }
        v
    }
    #[cfg(target_os = "macos")]
    {
        vec![dirs::home_dir().map_or_else(
            || PathBuf::from("Library/Application Support/Arc/User Data"),
            |h| h.join("Library/Application Support/Arc/User Data"),
        )]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        // Arc Linux 版は Arc Browser を使用
        vec![dirs::config_dir().map_or_else(
            || PathBuf::from(".config/ArcBrowser"),
            |c| c.join("ArcBrowser"),
        )]
    }
}

fn opera_base(gx: bool) -> Vec<PathBuf> {
    let dir_name = if gx { "Opera GX Stable" } else { "Opera Stable" };
    #[cfg(target_os = "windows")]
    {
        let mut v = Vec::new();
        if let Some(ad) = std::env::var_os("APPDATA") {
            v.push(PathBuf::from(ad).join("Opera Software").join(dir_name));
        }
        v
    }
    #[cfg(target_os = "macos")]
    {
        vec![dirs::home_dir().map_or_else(
            || PathBuf::from(format!("Library/Application Support/com.operasoftware.Opera")),
            |h| h.join(format!("Library/Application Support/com.operasoftware.{}", if gx { "OperaGX" } else { "Opera" })),
        )]
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        vec![dirs::config_dir().map_or_else(
            || PathBuf::from(format!(".config/{}", dir_name.to_lowercase().replace(' ', "-"))),
            |c| c.join(dir_name.to_lowercase().replace(' ', "-")),
        )]
    }
}

fn browser_list() -> Vec<BrowserPref> {
    vec![
        BrowserPref { name: "Chrome", paths: || chromium_paths(chrome_base(), &["Default", "Profile 1", "Profile 2"]) },
        BrowserPref { name: "Edge", paths: || chromium_paths(edge_base(), &["Default", "Profile 1", "Profile 2"]) },
        BrowserPref { name: "Brave", paths: || chromium_paths(brave_base(), &["Default", "Profile 1", "Profile 2"]) },
        BrowserPref { name: "Arc", paths: || chromium_paths(arc_base(), &["Default", "Profile 1", "Profile 2"]) },
        BrowserPref { name: "Opera", paths: || chromium_paths(opera_base(false), &["Default"]) },
        BrowserPref { name: "Opera GX", paths: || chromium_paths(opera_base(true), &["Default"]) },
    ]
}

/// Preferences JSON から download.default_directory を読む (壊れたJSON・無権限は無視)
fn read_download_pref(pref_path: &PathBuf) -> Option<String> {
    let content = std::fs::read_to_string(pref_path).ok()?;
    let v: serde_json::Value = serde_json::from_str(&content).ok()?;
    let dir = v
        .get("download")
        .and_then(|d| d.get("default_directory"))
        .and_then(|s| s.as_str())?;
    if dir.trim().is_empty() {
        None
    } else {
        Some(dir.to_string())
    }
}

/// ダウンロードディレクトリを解決する。
///
/// `preferred`: アプリ内設定のパス (最優先・None可)
/// `browser_order`: 空なら既定順 (Chrome→Edge→Brave→Arc→Opera→Opera GX)
pub fn resolve_download_dir(preferred: Option<String>) -> ResolvedDownloadDir {
    // 1. アプリ内設定が最優先
    if let Some(p) = preferred.filter(|p| !p.trim().is_empty()) {
        let pb = PathBuf::from(&p);
        if pb.exists() {
            return ResolvedDownloadDir {
                path: pb.to_string_lossy().to_string(),
                source: "user_setting".into(),
                browser: None,
            };
        }
        // 存在しなくても作成可能ならそれを使う (後で mkdir するため)
        return ResolvedDownloadDir {
            path: pb.to_string_lossy().to_string(),
            source: "user_setting".into(),
            browser: None,
        };
    }

    // 2. Chromium 系 Preferences
    for b in browser_list() {
        for pref in (b.paths)() {
            if let Some(dir) = read_download_pref(&pref) {
                return ResolvedDownloadDir {
                    path: dir,
                    source: "browser_preference".into(),
                    browser: Some(b.name.to_string()),
                };
            }
        }
    }

    // 3. OS 標準 Downloads
    if let Some(dl) = dirs::download_dir() {
        return ResolvedDownloadDir {
            path: dl.to_string_lossy().to_string(),
            source: "os_default".into(),
            browser: None,
        };
    }

    // 4. 最終フォールバック
    let home = dirs::home_dir().unwrap_or_else(|| PathBuf::from("."));
    ResolvedDownloadDir {
        path: home.join("Downloads").to_string_lossy().to_string(),
        source: "fallback_home".into(),
        browser: None,
    }
}

/// 許可された http/https URL か検証する
pub fn validate_http_url(url: &str) -> Result<String, String> {
    let parsed = reqwest::Url::parse(url.trim())
        .map_err(|e| format!("不正なURLです: {}", e))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("http/https 以外のURLは開けません。".into());
    }
    Ok(parsed.into())
}

/// コマンド文字列 ("C:\...\chrome.exe" -- "%1") から先頭の実行ファイルパスを安全に抽出する
fn extract_exe_from_command(cmd: &str) -> Option<PathBuf> {
    let trimmed = cmd.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path_str = if let Some(rest) = trimmed.strip_prefix('"') {
        rest.split('"').next()?
    } else {
        trimmed.split_whitespace().next()?
    };
    let pb = PathBuf::from(path_str);
    pb.is_file().then_some(pb)
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum BrowserFamily {
    Chromium,
    Firefox,
    Other,
}

fn classify_browser_exe(exe: &std::path::Path) -> BrowserFamily {
    let name = exe
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if matches!(
        name.as_str(),
        "chrome.exe" | "msedge.exe" | "brave.exe" | "vivaldi.exe" | "opera.exe"
            | "launcher.exe" | "arc.exe" | "chromium.exe" | "thorium.exe"
            | "google-chrome" | "microsoft-edge" | "brave-browser" | "chromium"
    ) {
        BrowserFamily::Chromium
    } else if matches!(
        name.as_str(),
        "firefox.exe" | "librewolf.exe" | "waterfox.exe" | "floorp.exe" | "zen.exe"
            | "firefox" | "librewolf" | "waterfox" | "floorp" | "zen"
    ) {
        BrowserFamily::Firefox
    } else {
        BrowserFamily::Other
    }
}

#[cfg(target_os = "windows")]
fn reg_query_value(key: &str, value_arg: &str) -> Option<String> {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;

    let mut cmd = std::process::Command::new("reg");
    cmd.arg("query").arg(key);
    if value_arg == "/ve" {
        cmd.arg("/ve");
    } else {
        cmd.arg("/v").arg(value_arg);
    }
    cmd.creation_flags(CREATE_NO_WINDOW);
    let output = cmd.output().ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout = String::from_utf8_lossy(&output.stdout);
    for line in stdout.lines() {
        if let Some(pos) = line.find("REG_SZ") {
            let val = line[pos + "REG_SZ".len()..].trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
        if let Some(pos) = line.find("REG_EXPAND_SZ") {
            let val = line[pos + "REG_EXPAND_SZ".len()..].trim();
            if !val.is_empty() {
                return Some(val.to_string());
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn detect_default_browser_exe() -> Option<PathBuf> {
    if let Some(prog_id) = reg_query_value(
        r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice",
        "ProgId",
    ) {
        let cmd_key = format!(r"HKCR\{}\shell\open\command", prog_id);
        if let Some(cmd_line) = reg_query_value(&cmd_key, "/ve") {
            if let Some(exe) = extract_exe_from_command(&cmd_line) {
                return Some(exe);
            }
        }
    }
    // フォールバック: 主要ブラウザの既定インストール先を探索
    let mut candidates = Vec::new();
    for env_key in ["PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"] {
        if let Some(base) = std::env::var_os(env_key) {
            let b = PathBuf::from(base);
            candidates.push(b.join(r"Google\Chrome\Application\chrome.exe"));
            candidates.push(b.join(r"Microsoft\Edge\Application\msedge.exe"));
            candidates.push(b.join(r"BraveSoftware\Brave-Browser\Application\brave.exe"));
            candidates.push(b.join(r"Mozilla Firefox\firefox.exe"));
            candidates.push(b.join(r"Vivaldi\Application\vivaldi.exe"));
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

/// 既定ブラウザで URL 群を新しいウィンドウとして開く (失敗時は false を返し呼び出し側で既定オープナーへフォールバック)
pub fn try_open_in_new_window(urls: &[String]) -> bool {
    if urls.is_empty() {
        return true;
    }

    #[cfg(target_os = "windows")]
    {
        let Some(exe) = detect_default_browser_exe() else {
            return false;
        };
        let family = classify_browser_exe(&exe);
        let mut cmd = std::process::Command::new(&exe);
        match family {
            BrowserFamily::Chromium => {
                // Chromium 系は `--new-window url1 url2 ...` で 1つの新ウィンドウ内に全タブをまとめて開く
                cmd.arg("--new-window");
                for u in urls {
                    cmd.arg(u);
                }
            }
            BrowserFamily::Firefox => {
                cmd.arg("-new-window").arg(&urls[0]);
                for u in &urls[1..] {
                    cmd.arg("-new-tab").arg(u);
                }
            }
            BrowserFamily::Other => {
                return false;
            }
        }
        return cmd.spawn().is_ok();
    }

    #[cfg(target_os = "macos")]
    {
        for app_name in ["Google Chrome", "Microsoft Edge", "Brave Browser", "Vivaldi", "Arc"] {
            if PathBuf::from(format!("/Applications/{}.app", app_name)).exists() {
                let mut cmd = std::process::Command::new("open");
                cmd.arg("-na").arg(app_name).arg("--args").arg("--new-window");
                for u in urls {
                    cmd.arg(u);
                }
                if cmd.spawn().is_ok() {
                    return true;
                }
            }
        }
        return false;
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = urls;
        false
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_read_download_pref() {
        let tmp = std::env::temp_dir().join(format!("ml_pref_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let pref = tmp.join("Preferences");
        std::fs::write(&pref, r#"{"download": {"default_directory": "/custom/downloads"}}"#).unwrap();
        assert_eq!(read_download_pref(&pref), Some("/custom/downloads".to_string()));

        // 壊れたJSON → None (フォールバック継続)
        std::fs::write(&pref, "{broken").unwrap();
        assert_eq!(read_download_pref(&pref), None);

        // 空文字 → None
        std::fs::write(&pref, r#"{"download": {"default_directory": ""}}"#).unwrap();
        assert_eq!(read_download_pref(&pref), None);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_resolve_priority_user_setting() {
        // 存在するディレクトリなら最優先で返る
        let tmp = std::env::temp_dir().join(format!("ml_res_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let r = resolve_download_dir(Some(tmp.to_string_lossy().to_string()));
        assert_eq!(r.source, "user_setting");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_resolve_falls_back_to_os_downloads() {
        let r = resolve_download_dir(None);
        // sandbox には Downloads 相当が無い場合もあるが、home フォールバックが必ず返る
        assert!(r.source == "browser_preference" || r.source == "os_default" || r.source == "fallback_home");
        assert!(!r.path.is_empty());
    }

    #[test]
    fn test_validate_http_url_and_browser_classification() {
        assert!(validate_http_url("https://www.curseforge.com/minecraft/mc-mods/journeymap").is_ok());
        assert!(validate_http_url("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(validate_http_url("javascript:alert(1)").is_err());
        assert_eq!(classify_browser_exe(std::path::Path::new(r"C:\Program Files\Google\Chrome\Application\chrome.exe")), BrowserFamily::Chromium);
        assert_eq!(classify_browser_exe(std::path::Path::new(r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe")), BrowserFamily::Chromium);
        assert_eq!(classify_browser_exe(std::path::Path::new(r"C:\Program Files\Mozilla Firefox\firefox.exe")), BrowserFamily::Firefox);
    }
}
