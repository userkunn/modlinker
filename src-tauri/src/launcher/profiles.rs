// ═══════════════════════════════════════════════════════════
//  ModLinker v2 – launcher_profiles.json 安全追記
//
//  【絶対の安全装置】 (要件 1-C)
//   1. 書き込み実行前に MinecraftLauncher.exe が起動中かプロセスチェックし、
//      起動中は警告を出してブロック (保存中止)。
//   2. 書き換え直前に同一ディレクトリへタイムスタンプ付き .bak を自動生成。
//
//   さらに:
//   - 追記は既存キーを破壊しない (Append のみ、JSON解析失敗時は書き込み中止)
//   - JVM引数は JvmPlan (型安全ビルダー) の生成結果のみを許可
// ═══════════════════════════════════════════════════════════

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

/// プロセスチェック結果
#[derive(Serialize, Debug)]
pub struct LauncherProcCheck {
    pub running: bool,
    pub matched_name: Option<String>,
}

/// Minecraft 公式ランチャーのプロセスが起動中かチェックする。
/// Windows: MinecraftLauncher.exe / minecraft.exe / Minecraft.exe
/// macOS:   "Minecraft" (Minecraft.app) / minecraft-launcher
/// Linux:   minecraft-launcher / minecraft
pub fn check_launcher_running() -> LauncherProcCheck {
    use sysinfo::System;

    const TARGETS: &[&str] = &[
        "MinecraftLauncher.exe",
        "Minecraft.exe",
        "minecraft.exe",
        "minecraft-launcher",
        "Minecraft Launcher",
        "Minecraft",
    ];

    let mut sys = System::new();
    sys.refresh_processes(sysinfo::ProcessesToUpdate::All, true);

    let mut matched: Option<String> = None;
    for (pid, proc_) in sys.processes() {
        let _ = pid;
        let name = proc_.name().to_string_lossy().to_string();
        let name_lower = name.to_ascii_lowercase();
        for t in TARGETS {
            if name_lower == t.to_ascii_lowercase() {
                matched = Some(name.clone());
                break;
            }
        }
        if matched.is_some() {
            break;
        }
    }

    LauncherProcCheck {
        running: matched.is_some(),
        matched_name: matched,
    }
}

/// プロファイルに書き込むデータ (型安全)
#[derive(Clone, Serialize, Debug)]
pub struct ProfileEntry {
    pub profile_key: String,
    pub name: String,
    pub game_dir: String,
    pub last_version_id: String,
    /// Java 実行ファイルの絶対パス (Noneならランチャーの既定)
    pub java_dir: Option<String>,
    /// JvmPlan が生成した型安全引数 (スペース結合)
    pub java_args: String,
}

#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct ManagedProfile {
    pub key: String,
    pub name: String,
    pub game_root: String,
    pub game_dir: String,
    pub version_id: String,
    pub loader: Option<crate::manifest::LoaderInfo>,
    pub tuning: Option<crate::manifest::JvmTuning>,
    pub zgc_enabled: bool,
    pub source: String,
    #[serde(default)]
    pub java_executable: Option<String>,
    #[serde(default)]
    pub java_args: String,
    #[serde(default)]
    pub official_registered: bool,
}

pub fn managed_profile_path(game_dir: &Path) -> PathBuf { game_dir.join("modlinker-profile.json") }

pub fn save_managed_profile(profile: &ManagedProfile) -> Result<(), String> {
    let dir = Path::new(&profile.game_dir);
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = managed_profile_path(dir);
    let tmp = dir.join(format!(".modlinker-profile-{}.tmp", uuid::Uuid::new_v4()));
    let json = serde_json::to_vec_pretty(profile).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, &json).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&tmp, &path) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(())
}

pub fn read_managed_profile(game_dir: &Path) -> Result<ManagedProfile, String> {
    let path = managed_profile_path(game_dir);
    let data = std::fs::read(&path).map_err(|e| format!("起動構成が見つかりません: {}", e))?;
    serde_json::from_slice(&data).map_err(|e| format!("起動構成を読み込めません: {}", e))
}

/// 公式ランチャーの実際のデータルート (.minecraft) を解決する。
/// 隔離プロファイル用フォルダ等ではなく、常に公式ランチャーが読み込む .minecraft を優先する。
pub fn resolve_official_game_root(requested: Option<&str>, official_root: &Path) -> PathBuf {
    let official_is_real = official_root.join("launcher_profiles.json").exists()
        || official_root.join("launcher_profiles_microsoft_store.json").exists()
        || official_root.join("launcher_settings.json").exists()
        || official_root.join("versions").is_dir();
    if official_is_real {
        return official_root.to_path_buf();
    }
    if let Some(req) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(req);
        if !managed_profile_path(&p).exists() {
            return p;
        }
    }
    official_root.to_path_buf()
}

fn same_dir_path(a: &str, b: &str) -> bool {
    if cfg!(windows) {
        if a.eq_ignore_ascii_case(b) {
            return true;
        }
    } else if a == b {
        return true;
    }
    std::fs::canonicalize(a)
        .ok()
        .zip(std::fs::canonicalize(b).ok())
        .is_some_and(|(ca, cb)| ca == cb)
}

/// 公式ランチャーの launcher_profiles.json に実際にこの起動構成が登録されているか検証する
pub fn is_registered_in_official(game_root: &Path, profile: &ManagedProfile) -> bool {
    let path = profiles_path(game_root);
    let Ok(raw) = std::fs::read(&path) else { return false; };
    let Ok(value) = serde_json::from_slice::<Value>(&raw) else { return false; };
    let Some(entries) = value.get("profiles").and_then(Value::as_object) else { return false; };
    let Some(p) = entries.get(&profile.key) else { return false; };
    let ver_ok = p.get("lastVersionId").and_then(Value::as_str) == Some(profile.version_id.as_str());
    let dir_ok = p
        .get("gameDir")
        .and_then(Value::as_str)
        .is_some_and(|d| same_dir_path(d, &profile.game_dir));
    ver_ok && dir_ok
}

fn copy_dir_recursive_sync(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    for entry in std::fs::read_dir(src).map_err(|e| e.to_string())?.flatten() {
        let s = entry.path();
        let d = dst.join(entry.file_name());
        if s.is_dir() {
            copy_dir_recursive_sync(&s, &d)?;
        } else if !d.exists() {
            std::fs::copy(&s, &d).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

pub fn register_managed_profile(profile: &mut ManagedProfile) -> Result<String, String> {
    let check = check_launcher_running();
    if check.running { return Err(format!("公式ランチャーが起動中です ({}). 終了してから登録してください。", check.matched_name.unwrap_or_default())); }
    // 常に公式ランチャーの .minecraft をターゲットにする (過去の誤った game_root も自動修復)
    let official_root = match super::paths::official_game_root() {
        Ok(official) => resolve_official_game_root(Some(&profile.game_root), &official),
        Err(_) => PathBuf::from(&profile.game_root),
    };
    profile.game_root = official_root.to_string_lossy().to_string();

    // 過去の誤ルートで隔離フォルダ側にだけインストールされていたバージョン定義があれば .minecraft/versions へ補完
    if !profile.version_id.is_empty() && profile.version_id != "latest-release" {
        let target_ver_dir = official_root.join("versions").join(&profile.version_id);
        let fallback_ver_dir = Path::new(&profile.game_dir).join("versions").join(&profile.version_id);
        if !target_ver_dir.join(format!("{}.json", profile.version_id)).is_file()
            && fallback_ver_dir.join(format!("{}.json", profile.version_id)).is_file()
        {
            let _ = copy_dir_recursive_sync(&fallback_ver_dir, &target_ver_dir);
        }
    }

    let entry = ProfileEntry {
        profile_key: profile.key.clone(), name: profile.name.clone(), game_dir: profile.game_dir.clone(),
        last_version_id: profile.version_id.clone(), java_dir: profile.java_executable.as_deref().map(|p| profile_java_path(Path::new(p))), java_args: profile.java_args.clone(),
    };
    let key = upsert_profile(&official_root, &entry, &super::pipeline::iso_now())?;
    profile.key = key.clone();
    profile.official_registered = true;
    save_managed_profile(profile)?;
    Ok(key)
}

pub fn list_managed_profiles(root: &Path) -> Vec<ManagedProfile> {
    let mut dirs = Vec::new();
    if let Ok(entries) = std::fs::read_dir(root) {
        for entry in entries.flatten() {
            if !entry.path().is_symlink() && entry.path().is_dir() { dirs.push(entry.path()); }
        }
    }
    let legacy = root.join("profiles");
    if legacy.is_dir() {
        if let Ok(entries) = std::fs::read_dir(&legacy) { for entry in entries.flatten() { if !entry.path().is_symlink() && entry.path().is_dir() { dirs.push(entry.path()); } } }
    }
    let official_root = super::paths::official_game_root().ok();
    let mut profiles = dirs.into_iter().filter_map(|dir| {
        let data = std::fs::read(managed_profile_path(&dir)).ok()?;
        let mut p = serde_json::from_slice::<ManagedProfile>(&data).ok()?;
        if let Some(ref official) = official_root {
            let resolved = resolve_official_game_root(Some(&p.game_root), official);
            p.game_root = resolved.to_string_lossy().to_string();
            p.official_registered = is_registered_in_official(&resolved, &p);
        }
        Some(p)
    }).collect::<Vec<_>>();
    if let Some(game_root) = official_root {
        if let Ok(raw) = std::fs::read(profiles_path(&game_root)) {
            if let Ok(value) = serde_json::from_slice::<Value>(&raw) {
                if let Some(entries) = value.get("profiles").and_then(Value::as_object) {
                    for (key, p) in entries {
                        if p.get("modlinkerManaged").and_then(Value::as_bool) != Some(true) { continue; }
                        let Some(game_dir) = p.get("gameDir").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) else { continue; };
                        let dir = Path::new(game_dir);
                        if dir.is_symlink() { continue; }
                        let legacy_root = game_root.join("profiles");
                        if !dir.starts_with(&legacy_root) && !std::fs::canonicalize(dir).ok().zip(std::fs::canonicalize(&legacy_root).ok()).is_some_and(|(a,b)| a.starts_with(b)) { continue; }
                        if profiles.iter().any(|p| Path::new(&p.game_dir) == dir || std::fs::canonicalize(&p.game_dir).ok().zip(std::fs::canonicalize(dir).ok()).is_some_and(|(a,b)| a == b)) { continue; }
                        let Some(version_id) = p.get("lastVersionId").and_then(Value::as_str).filter(|s| !s.is_empty()) else { continue; };
                        let java_args = p.get("javaArgs").and_then(Value::as_str).unwrap_or_default().to_string();
                        profiles.push(ManagedProfile {
                            key: key.clone(), name: p.get("name").and_then(Value::as_str).unwrap_or(key).to_string(),
                            game_root: game_root.to_string_lossy().to_string(), game_dir: game_dir.to_string(), version_id: version_id.to_string(),
                            loader: super::detection::parse_version_id(version_id), tuning: None, zgc_enabled: java_args.contains("UseZGC"), source: "legacy".into(),
                            java_executable: p.get("javaDir").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string), java_args, official_registered: true,
                        });
                    }
                }
            }
        }
    }
    profiles.sort_by(|a, b| a.name.cmp(&b.name));
    profiles
}

/// 公式ランチャーの javaDir は実行ファイルのパス。Windows では隣接する javaw.exe を優先。
pub fn profile_java_path(executable: &Path) -> String {
    if cfg!(windows) && executable.file_name().and_then(|n| n.to_str()).is_some_and(|n| n.eq_ignore_ascii_case("java.exe")) {
        if let Some(parent) = executable.parent() {
            let javaw = parent.join("javaw.exe");
            if javaw.is_file() { return javaw.to_string_lossy().to_string(); }
        }
    }
    executable.to_string_lossy().to_string()
}

/// launcher_profiles.json のパスを決定。
/// `game_root` は .minecraft ルートを想定。Microsoft Store 版のみ存在する場合はそちらを使用。
pub fn profiles_path(game_root: &Path) -> PathBuf {
    let standard = game_root.join("launcher_profiles.json");
    let store = game_root.join("launcher_profiles_microsoft_store.json");
    if !standard.exists() && store.exists() { store } else { standard }
}

/// プロファイルキーを名前から生成 (ModLinker 由来と分かる安全なASCIIキー)
pub fn profile_key_for(name: &str) -> String {
    // 名前をASCII小文字に畳んでサニタイズし、固定長ハッシュを付ける
    let base: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(24)
        .collect::<String>()
        .to_ascii_lowercase();
    let base = if base.is_empty() { "profile".to_string() } else { base };
    let hash = simple_hash(name);
    format!("modlinker-{}-{}", base, hash)
}

fn simple_hash(s: &str) -> String {
    // FNV-1a 8桁 (外部クレート不要・衝突耐性は用途十分)
    let mut h: u64 = 0xcbf29ce484222325;
    for b in s.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("{:08x}", (h >> 32) as u32)
}

/// プロファイルを launcher_profiles.json に安全に追記 (Append) する。
///
/// 戻り値: 書き込んだプロファイルキー
pub fn upsert_profile(
    game_root: &Path,
    entry: &ProfileEntry,
    created_iso: &str,
) -> Result<String, String> {
    let path = profiles_path(game_root);
    let parent = path.parent().ok_or("profiles path has no parent")?;

    // ── 既存 JSON を読む ──
    let raw = if path.exists() {
        std::fs::read_to_string(&path).map_err(|e| format!("launcher_profiles.json 読み込み失敗: {}", e))?
    } else {
        String::new()
    };

    let mut root: Value = if raw.trim().is_empty() {
        serde_json::json!({
            "profiles": {},
            "settings": {},
            "version": 3
        })
    } else {
        serde_json::from_str(&raw)
            .map_err(|e| format!("launcher_profiles.json が不正です (書き込みを中止): {}", e))?
    };

    let profiles = root
        .get_mut("profiles")
        .ok_or("launcher_profiles.json に profiles キーがありません (書き込みを中止)")?
        .as_object_mut()
        .ok_or("profiles がオブジェクトではありません (書き込みを中止)")?;

    // ── 既存 ModLinker プロファイルの同nameを更新 or 追加 ──
    let key = profile_key_for(&entry.name);

    let mut profile_map = serde_json::Map::new();
    profile_map.insert("name".into(), Value::String(entry.name.clone()));
    profile_map.insert("type".into(), Value::String("custom".into()));
    profile_map.insert("created".into(), Value::String(created_iso.to_string()));
    profile_map.insert("lastUsed".into(), Value::String(created_iso.to_string()));
    profile_map.insert("lastVersionId".into(), Value::String(entry.last_version_id.clone()));
    profile_map.insert("gameDir".into(), Value::String(entry.game_dir.clone()));
    profile_map.insert("icon".into(), Value::String("Grass".into()));
    if let Some(java_dir) = entry.java_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        profile_map.insert("javaDir".into(), Value::String(java_dir.to_string()));
    }
    profile_map.insert("javaArgs".into(), Value::String(entry.java_args.clone()));
    profile_map.insert("modlinkerManaged".into(), Value::Bool(true));
    let profile_obj = Value::Object(profile_map);

    if let Some(existing) = profiles.get_mut(&key).and_then(Value::as_object_mut) {
        if let Some(object) = profile_obj.as_object() {
            for (k, v) in object {
                if matches!(k.as_str(), "created" | "lastUsed" | "icon") && existing.get(k).is_some() { continue; }
                existing.insert(k.clone(), v.clone());
            }
        }
    } else { profiles.insert(key.clone(), profile_obj); }

    // ── タイムスタンプ付きバックアップ (書き換え直前) ──
    if path.exists() {
        let bak = backup_path(&path);
        std::fs::copy(&path, &bak)
            .map_err(|e| format!("バックアップ作成失敗 (書き込みを中止): {}", e))?;
    }

    // ── 原子的書き込み: tmp → rename ──
    let tmp = parent.join(format!(
        ".launcher_profiles.json.tmp-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0)
    ));
    let pretty = serde_json::to_string_pretty(&root).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, &pretty).map_err(|e| format!("一時ファイル書き込み失敗: {}", e))?;
    std::fs::rename(&tmp, &path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("launcher_profiles.json の置換に失敗: {}", e)
    })?;

    Ok(key)
}

/// Mark a ModLinker-owned profile as recently used. Only called on an explicit launch action.
pub fn mark_profile_used(game_root: &Path, key: &str) -> Result<(), String> {
    if check_launcher_running().running { return Ok(()); }
    let path = profiles_path(game_root);
    if !path.exists() { return Ok(()); }
    let raw = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let mut root: Value = serde_json::from_str(&raw).map_err(|e| e.to_string())?;
    let profile = root.get_mut("profiles").and_then(Value::as_object_mut).and_then(|p| p.get_mut(key)).ok_or("公式ランチャーのプロファイルが見つかりません。")?;
    if profile.get("modlinkerManaged").and_then(Value::as_bool) != Some(true) { return Ok(()); }
    profile["lastUsed"] = Value::String(super::pipeline::iso_now());
    root["selectedProfile"] = Value::String(key.to_string());
    let backup = backup_path(&path);
    std::fs::copy(&path, &backup).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("modlinker-{}.tmp", uuid::Uuid::new_v4()));
    std::fs::write(&tmp, serde_json::to_vec_pretty(&root).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&tmp, &path) { let _ = std::fs::remove_file(&tmp); return Err(e.to_string()); }
    Ok(())
}

/// タイムスタンプ付きバックアップパス: launcher_profiles.json.bak-20261120-071530
pub fn backup_path(path: &Path) -> PathBuf {
    let ts = chrono_like_timestamp();
    let mut bak = path.as_os_str().to_owned();
    bak.push(format!(".bak-{}", ts));
    let mut path = PathBuf::from(bak);
    if path.exists() { let mut unique = path.as_os_str().to_owned(); unique.push(format!("-{}", uuid::Uuid::new_v4())); path = PathBuf::from(unique); }
    path
}

/// 外部クレートなしの ローカルタイムスタンプ (YYYYMMDD-HHMMSS)
fn chrono_like_timestamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 簡易: UNIX秒からUTC日時を算出 (バックアップ名の重複回避が目的なので精度は分単位で十分)
    let days = secs / 86400;
    let rem = secs % 86400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
    // civil date algorithm (days since epoch → y/m/d)
    let z = days as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let mth = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if mth <= 2 { y + 1 } else { y };
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        y, mth, d, h, m, s
    )
}

/// 旧版のプロファイル用 gameDir 物理作成: <root>/profiles/<name>/ (新規はホーム直下 minecraft を使用)
pub fn create_isolated_game_dir(game_root: &Path, profile_name: &str) -> Result<PathBuf, String> {
    let safe = safe_dir_name(profile_name);
    let dir = game_root.join("profiles").join(&safe);
    std::fs::create_dir_all(&dir).map_err(|e| format!("プロファイルフォルダ作成失敗: {}", e))?;
    Ok(dir)
}

/// フォルダ名サニタイズ (パストラバーサル遮断)
/// ASCII 英数/-/_ のみを許可し、全消去の場合はハッシュ付きフォールバック名
pub fn safe_dir_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let cleaned = cleaned.trim().replace(' ', "-");
    let cleaned = cleaned.trim_matches(|c| c == '-' || c == '_').to_string();
    let reserved = matches!(cleaned.to_ascii_uppercase().as_str(), "CON" | "PRN" | "AUX" | "NUL" | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9" | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9");
    if cleaned.is_empty() || reserved {
        // 日本語等の非ASCII名・Windows予約名 → ハッシュ付きフォールバック
        format!("ModLinkerProfile-{}", simple_hash(name))
    } else if cleaned.len() > 48 {
        format!("{}-{}", &cleaned[..48], simple_hash(name))
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_safe_dir_name() {
        assert_eq!(safe_dir_name("My Mod Profile"), "My-Mod-Profile");
        assert_eq!(safe_dir_name("../evil"), "evil");
        assert!(safe_dir_name("").starts_with("ModLinkerProfile-"));
        assert!(safe_dir_name("日本語プロファイル").starts_with("ModLinkerProfile-"));
        // 同一の日本語名 → 同一フォールバック (衝突は同一プロファイル扱い)
        assert_eq!(safe_dir_name("サーバーA"), safe_dir_name("サーバーA"));
    }

    #[test]
    fn test_profile_key() {
        let k = profile_key_for("Test Profile");
        assert!(k.starts_with("modlinker-testprofile-"));
        assert_eq!(k.len(), "modlinker-testprofile-".len() + 8);
    }

    #[test]
    fn test_upsert_creates_and_appends() {
        let tmp = std::env::temp_dir().join(format!("ml_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();

        let entry = ProfileEntry {
            profile_key: String::new(),
            name: "TestProfile".to_string(),
            game_dir: tmp.join("profiles").join("TestProfile").to_string_lossy().to_string(),
            last_version_id: "fabric-loader-0.16.9-1.21.1".to_string(),
            java_dir: None,
            java_args: "-Xmx8192M -XX:+UseG1GC".to_string(),
        };

        let key = upsert_profile(&tmp, &entry, "2026-11-20T00:00:00.000Z").unwrap();
        assert!(key.starts_with("modlinker-testprofile-"));

        // 既存キーが壊れないこと
        let raw = std::fs::read_to_string(tmp.join("launcher_profiles.json")).unwrap();
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert!(v["profiles"][&key].is_object());
        assert_eq!(v["profiles"][&key]["lastVersionId"], "fabric-loader-0.16.9-1.21.1");

        // バックアップが作られていること (2回目の書き込み時)
        let key2 = upsert_profile(&tmp, &entry, "2026-11-20T00:00:01.000Z").unwrap();
        assert_eq!(key2, key);
        let has_bak = std::fs::read_dir(&tmp).unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().contains(".bak-"));
        assert!(has_bak);

        // 不正JSONでは書き込みを中止する
        std::fs::write(tmp.join("launcher_profiles.json"), "{{{ broken").unwrap();
        let err = upsert_profile(&tmp, &entry, "2026-11-20T00:00:02.000Z");
        assert!(err.is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn prefers_existing_microsoft_store_profiles() {
        let root = std::env::temp_dir().join(format!("ml-profiles-store-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        assert_eq!(profiles_path(&root), root.join("launcher_profiles.json"));
        std::fs::write(root.join("launcher_profiles_microsoft_store.json"), "{}").unwrap();
        assert_eq!(profiles_path(&root), root.join("launcher_profiles_microsoft_store.json"));
        std::fs::write(root.join("launcher_profiles.json"), "{}").unwrap();
        assert_eq!(profiles_path(&root), root.join("launcher_profiles.json"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn test_backup_path_format() {
        let p = Path::new("/tmp/launcher_profiles.json");
        let b = backup_path(p);
        let s = b.to_string_lossy();
        assert!(s.contains(".bak-") && s.len() > p.to_string_lossy().len() + 12);
    }

    #[test]
    fn resolve_official_game_root_prefers_real_dot_minecraft_over_profile_dir() {
        let base = std::env::temp_dir().join(format!("ml-official-root-{}", uuid::Uuid::new_v4()));
        let official = base.join(".minecraft");
        let profile_dir = base.join("dekitateserver");
        std::fs::create_dir_all(&official).unwrap();
        std::fs::create_dir_all(&profile_dir).unwrap();
        std::fs::write(official.join("launcher_profiles.json"), r#"{"profiles":{}}"#).unwrap();

        // 誤って隔離プロファイルフォルダが渡されても公式 .minecraft を使うこと
        assert_eq!(
            resolve_official_game_root(Some(profile_dir.to_str().unwrap()), &official),
            official
        );
        std::fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn is_registered_in_official_verifies_actual_launcher_profiles_entry() {
        let base = std::env::temp_dir().join(format!("ml-verify-reg-{}", uuid::Uuid::new_v4()));
        let official = base.join(".minecraft");
        let profile_dir = base.join("profiles").join("dekitateserver");
        std::fs::create_dir_all(&official).unwrap();
        std::fs::create_dir_all(&profile_dir).unwrap();

        let p = ManagedProfile {
            key: profile_key_for("dekitateserver"),
            name: "dekitateserver".into(),
            game_root: official.to_string_lossy().to_string(),
            game_dir: profile_dir.to_string_lossy().to_string(),
            version_id: "fabric-loader-0.19.3-1.21.8".into(),
            loader: None,
            tuning: None,
            zgc_enabled: true,
            source: "manifest".into(),
            java_executable: None,
            java_args: "-Xmx8192M".into(),
            official_registered: true,
        };
        // まだ .minecraft/launcher_profiles.json に無ければ false
        assert!(!is_registered_in_official(&official, &p));

        let entry = ProfileEntry {
            profile_key: p.key.clone(),
            name: p.name.clone(),
            game_dir: p.game_dir.clone(),
            last_version_id: p.version_id.clone(),
            java_dir: None,
            java_args: p.java_args.clone(),
        };
        upsert_profile(&official, &entry, "2026-12-20T00:00:00.000Z").unwrap();
        assert!(is_registered_in_official(&official, &p));

        // javaDir 未指定時に空文字が書き込まれないこと
        let raw = std::fs::read_to_string(official.join("launcher_profiles.json")).unwrap();
        let v: Value = serde_json::from_str(&raw).unwrap();
        assert!(v["profiles"][&p.key].get("javaDir").is_none());

        std::fs::remove_dir_all(&base).unwrap();
    }
}
