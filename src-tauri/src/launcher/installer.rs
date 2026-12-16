// ModLinker – official Minecraft loader installers (Fabric / Forge / NeoForge / Quilt).
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::Emitter;

use crate::manifest::{LoaderInfo, LoaderKind, ManifestV2};
use super::{detection, java};

#[derive(Clone, Serialize)]
pub struct InstallerEvent {
    pub stage: String,
    pub message: String,
}

fn emit(app: &tauri::AppHandle, stage: &str, msg: &str) {
    let _ = app.emit("installer-progress", InstallerEvent { stage: stage.to_string(), message: msg.to_string() });
}

const USER_AGENT: &str = "modlinker/2.0.0 (github.com/userkunn/modlinker)";
const FABRIC_META: &str = "https://meta.fabricmc.net/v2/versions";
const QUILT_META: &str = "https://meta.quiltmc.org/v3/versions";
const FORGE_MAVEN: &str = "https://maven.minecraftforge.net/net/minecraftforge/forge";
const NEO_MAVEN: &str = "https://maven.neoforged.net";
const QUILT_MAVEN: &str = "https://maven.quiltmc.org/repository/release/org/quiltmc/quilt-installer";

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder().user_agent(USER_AGENT).timeout(Duration::from_secs(120)).build().map_err(|e| e.to_string())
}

async fn get_text(client: &reqwest::Client, url: &str) -> Result<String, String> {
    let response = client.get(url).send().await.map_err(|e| format!("{}: {}", url, e))?;
    if !response.status().is_success() { return Err(format!("HTTP {}: {}", response.status(), url)); }
    response.text().await.map_err(|e| format!("{}: {}", url, e))
}

fn xml_values(text: &str) -> Vec<String> {
    let mut values = Vec::new();
    let mut rest = text;
    while let Some(start) = rest.find("<version>") {
        let after = &rest[start + 9..];
        let Some(end) = after.find("</version>") else { break; };
        values.push(after[..end].trim().to_string());
        rest = &after[end + 10..];
    }
    values
}

fn prerelease(version: &str) -> bool {
    version.to_ascii_lowercase().split('-').skip(1).any(|s| s.starts_with("alpha") || s.starts_with("beta") || s.starts_with("rc") || s.starts_with("snapshot") || s.starts_with("pre"))
}

fn numeric_key(version: &str) -> Vec<u64> {
    let core = version.split(['-', '+']).next().unwrap_or(version);
    core.split('.').filter_map(|p| p.parse::<u64>().ok()).collect()
}

fn version_cmp(a: &str, b: &str) -> std::cmp::Ordering {
    let a_parts = numeric_key(a);
    let b_parts = numeric_key(b);
    for i in 0..a_parts.len().max(b_parts.len()) {
        let order = a_parts.get(i).copied().unwrap_or(0).cmp(&b_parts.get(i).copied().unwrap_or(0));
        if !order.is_eq() { return order; }
    }
    a.cmp(b)
}

fn latest<'a>(versions: impl IntoIterator<Item = &'a str>) -> Option<String> {
    let mut versions = versions.into_iter().filter(|v| ManifestV2::validate_version(v)).collect::<Vec<_>>();
    versions.sort_by(|a, b| version_cmp(a, b));
    versions.iter().rev().find(|v| !prerelease(v)).or_else(|| versions.last()).map(|v| v.to_string())
}

#[derive(Deserialize)]
struct InstallerMeta {
    version: String,
    #[serde(default)]
    stable: Option<bool>,
}

#[derive(Deserialize)]
struct LoaderMeta {
    version: String,
    #[serde(default)]
    stable: Option<bool>,
}

#[derive(Deserialize)]
struct LoaderEntry { loader: LoaderMeta }

fn installer_version(entries: Vec<InstallerMeta>) -> Option<String> {
    entries.iter().find(|e| e.stable == Some(true) && ManifestV2::validate_version(&e.version))
        .or_else(|| entries.iter().find(|e| e.stable != Some(false) && ManifestV2::validate_version(&e.version)))
        .or_else(|| entries.iter().find(|e| ManifestV2::validate_version(&e.version)))
        .map(|e| e.version.clone())
}

fn loader_version(entries: Vec<LoaderEntry>) -> Option<String> {
    entries.iter().find(|e| e.loader.stable == Some(true) && ManifestV2::validate_version(&e.loader.version))
        .or_else(|| entries.iter().find(|e| e.loader.stable != Some(false) && !prerelease(&e.loader.version) && ManifestV2::validate_version(&e.loader.version)))
        .or_else(|| entries.iter().find(|e| ManifestV2::validate_version(&e.loader.version)))
        .map(|e| e.loader.version.clone())
}

async fn fabric_installer(client: &reqwest::Client) -> Result<String, String> {
    let text = get_text(client, &format!("{}/installer", FABRIC_META)).await?;
    let entries = serde_json::from_str::<Vec<InstallerMeta>>(&text).map_err(|e| e.to_string())?;
    installer_version(entries).ok_or_else(|| "Fabric installer version not found".into())
}

async fn fabric_loader(client: &reqwest::Client, mc: &str) -> Result<String, String> {
    let text = get_text(client, &format!("{}/loader/{}", FABRIC_META, mc)).await?;
    let entries = serde_json::from_str::<Vec<LoaderEntry>>(&text).map_err(|e| e.to_string())?;
    loader_version(entries).ok_or_else(|| format!("Fabric loader not available for MC {}", mc))
}

async fn quilt_installer(client: &reqwest::Client) -> Result<String, String> {
    if let Ok(text) = get_text(client, &format!("{}/installer", QUILT_META)).await {
        if let Ok(entries) = serde_json::from_str::<Vec<InstallerMeta>>(&text) {
            if let Some(version) = installer_version(entries) { return Ok(version); }
        }
    }
    let text = get_text(client, &format!("{}/maven-metadata.xml", QUILT_MAVEN)).await?;
    latest(xml_values(&text).iter().map(String::as_str)).ok_or_else(|| "Quilt installer version not found".into())
}

async fn quilt_loader(client: &reqwest::Client, mc: &str) -> Result<String, String> {
    let text = get_text(client, &format!("{}/loader/{}", QUILT_META, mc)).await?;
    let entries = serde_json::from_str::<Vec<LoaderEntry>>(&text).map_err(|e| e.to_string())?;
    loader_version(entries).ok_or_else(|| format!("Quilt loader not available for MC {}", mc))
}

fn strip_mc<'a>(version: &'a str, mc: &str) -> &'a str {
    let prefix = format!("{}-", mc);
    version.strip_prefix(&prefix).unwrap_or(version)
}

async fn forge_loader(client: &reqwest::Client, mc: &str) -> Result<String, String> {
    #[derive(Deserialize)]
    struct Promos { promos: std::collections::HashMap<String, String> }
    if let Ok(text) = get_text(client, "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json").await {
        if let Ok(promos) = serde_json::from_str::<Promos>(&text) {
            for key in [format!("{}-recommended", mc), format!("{}-latest", mc)] {
                if let Some(version) = promos.promos.get(&key) {
                    let version = strip_mc(version, mc);
                    if ManifestV2::validate_version(version) { return Ok(version.to_string()); }
                }
            }
        }
    }
    let text = get_text(client, &format!("{}/maven-metadata.xml", FORGE_MAVEN)).await?;
    let prefix = format!("{}-", mc);
    let values = xml_values(&text);
    let versions = values.iter().filter_map(|v| v.strip_prefix(&prefix));
    latest(versions).ok_or_else(|| format!("Forge not available for MC {}", mc))
}

fn neoforge_prefix(mc: &str) -> Option<String> {
    let release = mc.split('-').next().unwrap_or(mc);
    let parts = release.split('.').collect::<Vec<_>>();
    let major = parts.first()?.parse::<u32>().ok()?;
    let minor = parts.get(1)?.parse::<u32>().ok()?;
    if major == 1 {
        if (minor, parts.get(2).and_then(|p| p.parse::<u32>().ok())) == (20, Some(1)) { return Some(format!("{}-", release)); }
        if minor < 20 { return None; }
        if minor == 20 && parts.get(2).is_none() { return None; }
        let patch = parts.get(2).and_then(|p| p.parse::<u32>().ok()).unwrap_or(0);
        Some(format!("{}.{}.", minor, patch))
    } else if major >= 26 { Some(format!("{}.{}.", major, minor)) } else { None }
}

fn neoforge_legacy(mc: &str) -> bool { mc.split('-').next() == Some("1.20.1") }

fn neoforge_versions(mc: &str, versions: &[String]) -> Option<String> {
    let prefix = neoforge_prefix(mc)?;
    if neoforge_legacy(mc) {
        latest(versions.iter().filter_map(|v| v.strip_prefix(&prefix).or_else(|| v.starts_with("47.").then_some(v.as_str()))))
    } else {
        latest(versions.iter().map(String::as_str).filter(|v| v.starts_with(&prefix)))
    }
}

async fn neoforge_loader(client: &reqwest::Client, mc: &str) -> Result<String, String> {
    let prefix = neoforge_prefix(mc).ok_or_else(|| format!("NeoForge not available for MC {}", mc))?;
    let artifact = if neoforge_legacy(mc) { "forge" } else { "neoforge" };
    let api = format!("{}/api/maven/versions/releases/net/neoforged/{}", NEO_MAVEN, artifact);
    let mut error = None;
    if let Ok(text) = get_text(client, &api).await {
        if let Ok(value) = serde_json::from_str::<Value>(&text) {
            if let Some(versions) = value.get("versions").and_then(Value::as_array) {
                let versions = versions.iter().filter_map(Value::as_str).map(str::to_string).collect::<Vec<_>>();
                if let Some(version) = neoforge_versions(mc, &versions) { return Ok(version); }
            }
        }
    } else { error = Some(api); }
    let xml_url = format!("{}/releases/net/neoforged/{}/maven-metadata.xml", NEO_MAVEN, artifact);
    let text = get_text(client, &xml_url).await.map_err(|e| error.map_or(e.clone(), |api| format!("{}; {}", api, e)))?;
    neoforge_versions(mc, &xml_values(&text)).ok_or_else(|| format!("NeoForge not available for MC {} (Maven prefix {})", mc, prefix))
}

fn neoforge_artifact(mc: &str, version: &str) -> (String, String) {
    let version = strip_mc(version, mc);
    if neoforge_legacy(mc) { ("forge".into(), format!("{}-{}", mc, version)) } else { ("neoforge".into(), version.to_string()) }
}

fn jar_url(kind: LoaderKind, mc: &str, version: &str, installer: &str) -> String {
    match kind {
        LoaderKind::Fabric => format!("https://maven.fabricmc.net/net/fabricmc/fabric-installer/{}/fabric-installer-{}.jar", installer, installer),
        LoaderKind::Quilt => format!("{}/{}/quilt-installer-{}.jar", QUILT_MAVEN, installer, installer),
        LoaderKind::Forge => {
            let v = strip_mc(version, mc);
            format!("{}/{}-{}/forge-{}-{}-installer.jar", FORGE_MAVEN, mc, v, mc, v)
        }
        LoaderKind::NeoForge => {
            let (artifact, v) = neoforge_artifact(mc, version);
            format!("{}/releases/net/neoforged/{}/{}/{}-{}-installer.jar", NEO_MAVEN, artifact, v, artifact, v)
        }
        LoaderKind::Vanilla => String::new(),
    }
}

fn expected_ids(loader: &LoaderInfo, version: &str) -> Vec<String> {
    let mc = &loader.mc_version;
    let v = strip_mc(version, mc);
    match loader.kind {
        LoaderKind::Fabric => vec![format!("fabric-loader-{}-{}", v, mc)],
        LoaderKind::Quilt => vec![format!("quilt-loader-{}-{}", v, mc)],
        LoaderKind::Forge => vec![format!("{}-forge-{}", mc, v), format!("forge-{}-{}", mc, v), format!("{}-forge{}-{}", mc, mc, v), format!("{}-Forge{}", mc, v)],
        LoaderKind::NeoForge if neoforge_legacy(mc) => vec![format!("{}-forge-{}", mc, v), format!("forge-{}-{}", mc, v), format!("{}-neoforge-{}", mc, v), format!("neoforge-{}-{}", mc, v)],
        LoaderKind::NeoForge => vec![format!("neoforge-{}", v), format!("{}-neoforge-{}", mc, v), format!("neoforge-{}-{}", mc, v)],
        LoaderKind::Vanilla => vec![mc.clone()],
    }
}

fn valid_version_json(dir: &Path) -> Option<(String, Value)> {
    let name = dir.file_name()?.to_str()?;
    let file = dir.join(format!("{}.json", name));
    let value = serde_json::from_slice::<Value>(&std::fs::read(file).ok()?).ok()?;
    let id = value.get("id").and_then(Value::as_str)?;
    if id != name { return None; }
    Some((id.to_string(), value))
}

fn matches_version(loader: &LoaderInfo, version: &str, dir: &Path) -> Option<String> {
    let (id, json) = valid_version_json(dir)?;
    if let Some(mc) = json.get("inheritsFrom").and_then(Value::as_str) {
        if mc != loader.mc_version { return None; }
    }
    if expected_ids(loader, version).iter().any(|expected| expected.eq_ignore_ascii_case(&id)) {
        if loader.kind == LoaderKind::NeoForge && neoforge_legacy(&loader.mc_version) {
            if let Some(libs) = json.get("libraries").and_then(Value::as_array) {
                let has_forge = libs.iter().filter_map(|l| l.get("name").and_then(Value::as_str)).any(|s| s.starts_with("net.minecraftforge:forge:"));
                let has_neo = libs.iter().filter_map(|l| l.get("name").and_then(Value::as_str)).any(|s| s.starts_with("net.neoforged:"));
                if has_forge && !has_neo { return None; }
            }
        }
        return Some(id);
    }
    let parsed = detection::version_info(dir)?;
    if parsed.kind == loader.kind && parsed.mc_version == loader.mc_version
        && parsed.loader_version.as_deref().is_some_and(|v| strip_mc(v, &loader.mc_version) == strip_mc(version, &loader.mc_version)) { return Some(id); }
    None
}

fn find_installed(root: &Path, loader: &LoaderInfo, version: &str) -> Option<String> {
    let versions = root.join("versions");
    for id in expected_ids(loader, version) {
        if let Some(found) = matches_version(loader, version, &versions.join(id)) { return Some(found); }
    }
    let mut found = Vec::new();
    if let Ok(entries) = std::fs::read_dir(versions) {
        for entry in entries.flatten() {
            if entry.path().is_dir() { if let Some(id) = matches_version(loader, version, &entry.path()) { found.push(id); } }
        }
    }
    found.sort();
    found.into_iter().next()
}

async fn download_jar(client: &reqwest::Client, url: &str, dest: &Path) -> Result<(), String> {
    let response = client.get(url).send().await.map_err(|e| format!("ダウンロード失敗 {}: {}", url, e))?;
    if !response.status().is_success() { return Err(format!("HTTP {}: {}", response.status(), url)); }
    if response.content_length().is_some_and(|len| len > 128 * 1024 * 1024) { return Err(format!("インストーラーが大きすぎます: {}", url)); }
    let bytes = response.bytes().await.map_err(|e| format!("ダウンロード失敗 {}: {}", url, e))?;
    if bytes.len() > 128 * 1024 * 1024 || !bytes.starts_with(b"PK\x03\x04") { return Err(format!("公式インストーラーのJARではありません: {}", url)); }
    if let Some(parent) = dest.parent() { tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?; }
    let tmp = dest.with_extension("jar.part");
    if let Err(e) = tokio::fs::write(&tmp, &bytes).await { let _ = tokio::fs::remove_file(&tmp).await; return Err(e.to_string()); }
    if dest.exists() { tokio::fs::remove_file(dest).await.map_err(|e| e.to_string())?; }
    if let Err(e) = tokio::fs::rename(&tmp, dest).await { let _ = tokio::fs::remove_file(&tmp).await; return Err(e.to_string()); }
    Ok(())
}

fn installer_args(loader: &LoaderInfo, version: &str, jar: &Path, dir: &Path) -> Vec<std::ffi::OsString> {
    let mut args = vec![std::ffi::OsString::from("-jar"), jar.as_os_str().to_owned()];
    match loader.kind {
        LoaderKind::Fabric => args.extend(["client".into(), "-mcversion".into(), loader.mc_version.clone().into(), "-loader".into(), version.into(), "-dir".into(), dir.as_os_str().to_owned(), "-noprofile".into()]),
        LoaderKind::Quilt => args.extend(["install".into(), "client".into(), loader.mc_version.clone().into(), version.into(), format!("--install-dir={}", dir.to_string_lossy()).into(), "--no-profile".into()]),
        LoaderKind::Forge | LoaderKind::NeoForge => args.extend(["--installClient".into(), dir.as_os_str().to_owned()]),
        LoaderKind::Vanilla => {},
    }
    args
}

async fn prepare_profiles(staging: &Path) -> Result<(), String> {
    let path = staging.join("launcher_profiles.json");
    if !path.exists() {
        tokio::fs::write(&path, r#"{"profiles":{},"settings":{},"version":3}"#).await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[derive(Debug, PartialEq, Eq)]
pub struct InstalledLoader {
    pub version_id: String,
    pub already_installed: bool,
}

pub async fn install_loader(app: &tauri::AppHandle, loader: &LoaderInfo, java_exe: Option<&Path>, game_root: &Path, staging: &Path) -> Result<InstalledLoader, String> {
    loader.validate()?;
    if loader.kind == LoaderKind::Vanilla { return Ok(InstalledLoader { version_id: loader.mc_version.clone(), already_installed: find_installed(game_root, loader, &loader.mc_version).is_some() }); }
    emit(app, "resolve", &format!("{}: バージョンを解決中...", loader.kind.as_str()));
    let client = client()?;
    let version = match loader.loader_version.as_deref() {
        Some(v) => strip_mc(v, &loader.mc_version).to_string(),
        None => match loader.kind {
            LoaderKind::Fabric => fabric_loader(&client, &loader.mc_version).await?,
            LoaderKind::Forge => forge_loader(&client, &loader.mc_version).await?,
            LoaderKind::NeoForge => neoforge_loader(&client, &loader.mc_version).await?,
            LoaderKind::Quilt => quilt_loader(&client, &loader.mc_version).await?,
            LoaderKind::Vanilla => unreachable!(),
        },
    };
    if !ManifestV2::validate_version(&version) { return Err(format!("不正なローダーバージョン形式: {}", version)); }
    if let Some(id) = find_installed(game_root, loader, &version) {
        emit(app, "done", &format!("ローダーは導入済みです: {}", id));
        return Ok(InstalledLoader { version_id: id, already_installed: true });
    }
    let java_exe = java_exe.ok_or_else(|| format!("Minecraft {} には Java {} 以上が必要です。公式ランチャーで一度 Minecraft を起動するか、対応する Java をインストールしてください。", loader.mc_version, recommended_java_for_mc(&loader.mc_version)))?;
    let installer = match loader.kind {
        LoaderKind::Fabric => fabric_installer(&client).await?,
        LoaderKind::Quilt => quilt_installer(&client).await?,
        _ => String::new(),
    };
    tokio::fs::create_dir_all(staging).await.map_err(|e| e.to_string())?;
    let staging = if staging.is_absolute() { staging.to_path_buf() } else { std::env::current_dir().map_err(|e| e.to_string())?.join(staging) };
    if matches!(loader.kind, LoaderKind::Forge | LoaderKind::NeoForge) { prepare_profiles(&staging).await?; }
    let jar = staging.join("modlinker-installer.jar");
    let url = jar_url(loader.kind, &loader.mc_version, &version, &installer);
    emit(app, "download", &format!("公式インストーラーを取得中: {}", url));
    if let Err(e) = download_jar(&client, &url, &jar).await { let _ = tokio::fs::remove_file(&jar).await; return Err(e); }

    let mut cmd = tokio::process::Command::new(java_exe);
    cmd.current_dir(&staging).args(installer_args(loader, &version, &jar, &staging))
        .stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::piped())
        .env("JAVA_TOOL_OPTIONS", "-Djava.awt.headless=true").kill_on_drop(true);
    emit(app, "install", "公式インストーラーをサイレント実行中 (バックグラウンド)...");
    let result = tokio::time::timeout(Duration::from_secs(15 * 60), cmd.output()).await;
    let _ = tokio::fs::remove_file(&jar).await;
    let output = result.map_err(|_| "インストーラーがタイムアウトしました (15分)".to_string())?
        .map_err(|e| format!("インストーラー起動失敗: {}", e))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    if !output.status.success() {
        return Err(format!("インストーラーが失敗しました (exit {}):\n{}\n{}", output.status.code().unwrap_or(-1), stdout.chars().take(2000).collect::<String>(), stderr.chars().take(2000).collect::<String>()));
    }
    let version_id = find_installed(&staging, loader, &version).ok_or_else(|| format!("インストール検証に失敗しました (versions/ に {} の有効なJSONが見つかりません)", expected_ids(loader, &version).join(" / ")))?;
    emit(app, "done", &format!("ローダー導入完了: {}", version_id));
    Ok(InstalledLoader { version_id, already_installed: false })
}

pub async fn resolve_loader_versions(loader: &LoaderInfo) -> Result<String, String> {
    loader.validate()?;
    if loader.kind == LoaderKind::Vanilla { return Ok(loader.mc_version.clone()); }
    if let Some(version) = &loader.loader_version { return Ok(strip_mc(version, &loader.mc_version).to_string()); }
    let client = client()?;
    match loader.kind {
        LoaderKind::Fabric => fabric_loader(&client, &loader.mc_version).await,
        LoaderKind::Forge => forge_loader(&client, &loader.mc_version).await,
        LoaderKind::NeoForge => neoforge_loader(&client, &loader.mc_version).await,
        LoaderKind::Quilt => quilt_loader(&client, &loader.mc_version).await,
        LoaderKind::Vanilla => unreachable!(),
    }
}

pub fn recommended_java_for_mc(mc_version: &str) -> u8 {
    let bytes = mc_version.as_bytes();
    if bytes.len() == 6 && bytes[2] == b'w' && bytes[..2].iter().all(u8::is_ascii_digit) && bytes[3..5].iter().all(u8::is_ascii_digit) {
        let year = mc_version[..2].parse::<u8>().unwrap_or(0);
        let week = mc_version[3..5].parse::<u8>().unwrap_or(0);
        return if year >= 26 { 25 } else if year > 24 || (year == 24 && week >= 14) { 21 }
            else if year >= 22 || (year == 21 && week >= 20) { 17 } else if year == 21 && week >= 6 { 16 } else { 8 };
    }
    let mut parts = mc_version.split(['.', '-']);
    let major = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(1);
    let minor = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    let patch = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    match (major, minor, patch) {
        (m, _, _) if m >= 26 => 25,
        (1, m, _) if m >= 21 => 21,
        (1, 20, p) if p >= 5 => 21,
        (1, 20, _) | (1, 18..=19, _) => 17,
        (1, 17, _) => 16,
        _ => 8,
    }
}

pub use java::{find_best_java, find_java_runtime};

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    fn loader(kind: LoaderKind, mc: &str) -> LoaderInfo { LoaderInfo { kind, mc_version: mc.into(), loader_version: None } }

    fn fixture() -> PathBuf { let p = std::env::temp_dir().join(format!("ml-installer-{}", uuid::Uuid::new_v4())); std::fs::create_dir_all(&p).unwrap(); p }

    fn version(root: &Path, id: &str, value: Value) {
        let dir = root.join("versions").join(id); std::fs::create_dir_all(&dir).unwrap(); std::fs::write(dir.join(format!("{}.json", id)), value.to_string()).unwrap();
    }

    #[test]
    fn forge_maven_versions_are_not_prefixed_twice() {
        assert_eq!(strip_mc("1.20.1-47.4.0", "1.20.1"), "47.4.0");
        assert_eq!(jar_url(LoaderKind::Forge, "1.20.1", "1.20.1-47.4.0", ""), "https://maven.minecraftforge.net/net/minecraftforge/forge/1.20.1-47.4.0/forge-1.20.1-47.4.0-installer.jar");
        assert_eq!(latest(["47.4.9", "47.4.10", "47.4.11-beta"]).as_deref(), Some("47.4.10"));
    }

    #[test]
    fn neoforge_maven_mapping_and_numeric_sorting() {
        assert_eq!(neoforge_prefix("1.21"), Some("21.0.".into()));
        assert_eq!(neoforge_prefix("1.21.1"), Some("21.1.".into()));
        assert_eq!(neoforge_prefix("1.20.4"), Some("20.4.".into()));
        assert_eq!(neoforge_prefix("26.1"), Some("26.1.".into()));
        assert_eq!(neoforge_versions("1.21.1", &["21.1.9".into(), "21.1.100".into(), "21.1.101-beta".into(), "21.10.200".into()]).as_deref(), Some("21.1.100"));
        assert_eq!(neoforge_versions("1.20.1", &["1.20.1-47.1.99".into(), "1.20.1-47.1.106".into()]).as_deref(), Some("47.1.106"));
        assert_eq!(jar_url(LoaderKind::NeoForge, "1.20.1", "47.1.106", ""), "https://maven.neoforged.net/releases/net/neoforged/forge/1.20.1-47.1.106/forge-1.20.1-47.1.106-installer.jar");
        assert_eq!(jar_url(LoaderKind::NeoForge, "1.21.1", "21.1.209", ""), "https://maven.neoforged.net/releases/net/neoforged/neoforge/21.1.209/neoforge-21.1.209-installer.jar");
    }

    #[test]
    fn fabric_cli_uses_official_case_sensitive_flags() {
        let args = installer_args(&loader(LoaderKind::Fabric, "1.21.1"), "0.16.9", Path::new("installer.jar"), Path::new("game dir"));
        let args = args.iter().map(|s| s.to_string_lossy().to_string()).collect::<Vec<_>>();
        assert_eq!(args, ["-jar", "installer.jar", "client", "-mcversion", "1.21.1", "-loader", "0.16.9", "-dir", "game dir", "-noprofile"]);
        let args = installer_args(&loader(LoaderKind::Quilt, "1.21.1"), "0.29.1", Path::new("installer.jar"), Path::new("game dir"));
        assert!(args.iter().any(|s| s.to_str() == Some("--install-dir=game dir")));
    }

    #[test]
    fn checks_real_version_json_and_alternative_forge_ids() {
        let root = fixture();
        let id = "1.20.1-forge-47.4.0";
        version(&root, id, serde_json::json!({"id":id,"inheritsFrom":"1.20.1"}));
        assert_eq!(find_installed(&root, &loader(LoaderKind::Forge, "1.20.1"), "47.4.0").as_deref(), Some(id));
        assert!(find_installed(&root, &loader(LoaderKind::Forge, "1.20.1"), "47.3.0").is_none());
        std::fs::write(root.join("versions").join(id).join(format!("{}.json", id)), "not json").unwrap();
        assert!(find_installed(&root, &loader(LoaderKind::Forge, "1.20.1"), "47.4.0").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn legacy_neoforge_does_not_accept_explicit_forge_library() {
        let root = fixture(); let id = "1.20.1-forge-47.1.106";
        version(&root, id, serde_json::json!({"id":id,"inheritsFrom":"1.20.1","libraries":[{"name":"net.minecraftforge:forge:1.20.1-47.1.106"}]}));
        assert!(find_installed(&root, &loader(LoaderKind::NeoForge, "1.20.1"), "47.1.106").is_none());
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn pinned_versions_do_not_require_network() {
        let mut fabric = loader(LoaderKind::Fabric, "1.21.1"); fabric.loader_version = Some("0.16.9".into());
        assert_eq!(resolve_loader_versions(&fabric).await.unwrap(), "0.16.9");
        let mut forge = loader(LoaderKind::Forge, "1.20.1"); forge.loader_version = Some("1.20.1-47.4.0".into());
        assert_eq!(resolve_loader_versions(&forge).await.unwrap(), "47.4.0");
    }

    #[test]
    fn quilt_url_and_stable_metadata_selection() {
        assert_eq!(jar_url(LoaderKind::Quilt, "1.21.1", "0.29.1", "0.11.1"), "https://maven.quiltmc.org/repository/release/org/quiltmc/quilt-installer/0.11.1/quilt-installer-0.11.1.jar");
        let entries = serde_json::from_str::<Vec<InstallerMeta>>(r#"[{"version":"2.0.0-beta","stable":false},{"version":"1.1.0","stable":true}]"#).unwrap();
        assert_eq!(installer_version(entries).as_deref(), Some("1.1.0"));
        let entries = serde_json::from_str::<Vec<LoaderEntry>>(r#"[{"loader":{"version":"0.30.0-beta","stable":false}},{"loader":{"version":"0.29.1","stable":true}}]"#).unwrap();
        assert_eq!(loader_version(entries).as_deref(), Some("0.29.1"));
    }

    #[test]
    fn minecraft_java_requirements() {
        assert_eq!(recommended_java_for_mc("1.16.5"), 8);
        assert_eq!(recommended_java_for_mc("1.17.1"), 16);
        assert_eq!(recommended_java_for_mc("1.20.4"), 17);
        assert_eq!(recommended_java_for_mc("1.20.5"), 21);
        assert_eq!(recommended_java_for_mc("26.1"), 25);
    }
}
