use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha512};
use walkdir::WalkDir;
use zip::ZipArchive;

use crate::manifest::{LoaderInfo, LoaderKind, ManifestV2, ModEntry};

const MAX_ENTRIES: usize = 10_000;
const MAX_FILE: u64 = 512 * 1024 * 1024;
const MAX_TOTAL: u64 = 1024 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
pub struct ImportedPack {
    pub name: String,
    pub format: String,
    pub manifest: ManifestV2,
    pub warnings: Vec<String>,
    pub manual: Vec<ModEntry>,
    pub staging_id: Option<String>,
}

#[derive(Default)]
struct ArchiveData {
    manifest: Option<(String, Value)>,
    instance_name: Option<String>,
    files: Vec<(PathBuf, Vec<u8>)>,
}

fn components(path: &str) -> Option<Vec<String>> {
    let path = path.trim().trim_start_matches("./").replace('\\', "/");
    if path.starts_with('/') || path.contains(':') || path.contains('\0') { return None; }
    let mut parts = Vec::new();
    for part in path.split('/') {
        if part.is_empty() || part == "." { continue; }
        if part == ".." { return None; }
        if part.ends_with([' ', '.']) || part.chars().any(char::is_control) { return None; }
        let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
        if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9" | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9") { return None; }
        parts.push(part.to_string());
    }
    if parts.is_empty() { None } else { Some(parts) }
}

fn safe_path(path: &str) -> Option<PathBuf> {
    let parts = components(path)?;
    Some(parts.iter().collect())
}

fn client_path(path: &str, prefix: Option<&str>) -> Option<PathBuf> {
    let mut parts = components(path)?;
    if let Some(prefix) = prefix {
        let prefix = components(prefix)?;
        if !parts.starts_with(&prefix) { return None; }
        parts.drain(..prefix.len());
    }
    if parts.first().is_some_and(|p| p == ".minecraft" || p == "minecraft") { parts.remove(0); }
    if parts.is_empty() { return None; }
    let top = parts[0].to_ascii_lowercase();
    if parts[0].starts_with('.') || top == "__macosx" { return None; }
    if matches!(top.as_str(), "versions" | "libraries" | "assets" | "runtime" | "logs" | "crash-reports" | "launcher_profiles.json" | "launcher_profiles_microsoft_store.json" | "modlinker-profile.json" | "mmc-pack.json" | "instance.cfg" | "manifest.json" | "modrinth.index.json") { return None; }
    Some(parts.iter().collect())
}

fn archive_manifest(path: &str) -> Option<(String, Option<String>)> {
    let parts = components(path)?;
    if parts.len() == 1 { return match parts[0].as_str() { "manifest.json" => Some(("curseforge".into(), None)), "mmc-pack.json" => Some(("prism".into(), None)), "modrinth.index.json" => Some(("modrinth".into(), None)), _ => None }; }
    if parts.len() == 2 { return match parts[1].as_str() { "manifest.json" => Some(("curseforge".into(), Some(parts[0].clone()))), "mmc-pack.json" => Some(("prism".into(), Some(parts[0].clone()))), "modrinth.index.json" => Some(("modrinth".into(), Some(parts[0].clone()))), _ => None }; }
    None
}

fn read_archive(path: &Path) -> Result<ArchiveData, String> {
    let file = File::open(path).map_err(|e| format!("パックを開けません: {}", e))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("パック ZIP を読み込めません: {}", e))?;
    if archive.len() > MAX_ENTRIES { return Err("パック内のファイル数が多すぎます。".into()); }
    let mut data = ArchiveData::default();
    let mut total = 0u64;
    let mut manifest_candidates: Vec<(String, Option<String>, Value)> = Vec::new();
    let mut raw: Vec<(usize, String)> = Vec::new();
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
        if entry.is_dir() { continue; }
        if entry.unix_mode().is_some_and(|mode| mode & 0o170000 == 0o120000) { return Err("パック内のシンボリックリンクは許可されません。".into()); }
        let name = entry.name().to_string();
        let Some(_) = safe_path(&name) else { return Err(format!("不正なパック内パス: {}", name)); };
        total = total.saturating_add(entry.size());
        if entry.size() > MAX_FILE || total > MAX_TOTAL { return Err("パックが大きすぎます。".into()); }
        if let Some((format, prefix)) = archive_manifest(&name) {
            if entry.size() > 8 * 1024 * 1024 { return Err("パックのマニフェストが大きすぎます。".into()); }
            let mut text = String::new(); entry.read_to_string(&mut text).map_err(|e| e.to_string())?;
            let value: Value = serde_json::from_str(&text).map_err(|e| format!("{} の解析に失敗: {}", name, e))?;
            manifest_candidates.push((format, prefix, value));
            continue;
        }
        if name.split(['/', '\\']).last() == Some("instance.cfg") {
            if entry.size() > 1024 * 1024 { return Err("instance.cfg が大きすぎます。".into()); }
            let mut text = String::new(); entry.read_to_string(&mut text).map_err(|e| e.to_string())?;
            data.instance_name = instance_name(&text);
            continue;
        }
        raw.push((index, name));
    }
    let mut manifest = manifest_candidates.iter().find(|(f, p, _)| f == "prism" && p.is_none()).cloned()
        .or_else(|| manifest_candidates.iter().find(|(f, _, _)| f == "prism").cloned())
        .or_else(|| manifest_candidates.iter().find(|(f, p, _)| f == "curseforge" && p.is_none()).cloned())
        .or_else(|| manifest_candidates.iter().find(|(f, _, _)| f == "curseforge").cloned())
        .or_else(|| manifest_candidates.iter().find(|(f, p, _)| f == "modrinth" && p.is_none()).cloned())
        .or_else(|| manifest_candidates.iter().find(|(f, _, _)| f == "modrinth").cloned())
        .ok_or_else(|| "対応するパックが見つかりません (Prism: mmc-pack.json / CurseForge: manifest.json)。".to_string())?;
    if manifest.0 == "curseforge" && manifest.2.get("minecraft").is_none() { return Err("CurseForge の manifest.json に minecraft 情報がありません。".into()); }
    if manifest.0 == "prism" && manifest.2.get("components").is_none() { return Err("Prism の mmc-pack.json に components がありません。".into()); }
    let prefix = manifest.1.take();
    let overrides = manifest.2.get("overrides").and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or("overrides");
    for (index, name) in raw {
        let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
        let mut relative = components(&name).unwrap_or_default();
        if let Some(prefix) = &prefix { let p = components(prefix).unwrap_or_default(); if relative.starts_with(&p) { relative.drain(..p.len()); } else { continue; } }
        if relative.is_empty() { continue; }
        let rel = relative.join("/");
        let target = if manifest.0 == "curseforge" {
            let override_parts = components(overrides).unwrap_or_default();
            if relative.starts_with(&override_parts) { client_path(&rel, Some(overrides)) } else { None }
        } else if manifest.0 == "modrinth" {
            if relative.first().is_some_and(|p| p == "overrides") { client_path(&rel, Some("overrides")) } else { None }
        } else {
            if relative.first().is_some_and(|p| p == ".minecraft" || p == "minecraft") { client_path(&rel, None) }
            else if relative.first().is_some_and(|p| matches!(p.as_str(), "mods" | "config" | "resourcepacks" | "shaderpacks" | "tacz" | "scripts" | "kubejs" | "defaultconfigs" | "saves" | "datapacks")) { client_path(&rel, None) }
            else { None }
        };
        if let Some(target) = target {
            let mut bytes = Vec::new(); entry.read_to_end(&mut bytes).map_err(|e| e.to_string())?;
            data.files.push((target, bytes));
        }
    }
    data.manifest = Some((manifest.0, manifest.2));
    Ok(data)
}

fn instance_name(content: &str) -> Option<String> {
    content.lines().find_map(|line| {
        let (key, value) = line.split_once('=')?;
        if key.trim() == "name" { let value = value.trim(); if !value.is_empty() { return Some(value.to_string()); } }
        None
    })
}

fn loader_from_id(id: &str) -> Option<LoaderInfo> {
    let (kind, version) = if let Some(v) = id.strip_prefix("fabric-") { (LoaderKind::Fabric, v) }
    else if let Some(v) = id.strip_prefix("forge-") { (LoaderKind::Forge, v) }
    else if let Some(v) = id.strip_prefix("neoforge-") { (LoaderKind::NeoForge, v) }
    else if let Some(v) = id.strip_prefix("quilt-") { (LoaderKind::Quilt, v) }
    else { return None; };
    let version = version.strip_prefix("loader-").unwrap_or(version);
    Some(LoaderInfo { kind, mc_version: String::new(), loader_version: (!version.is_empty()).then(|| version.to_string()) })
}

fn parse_prism(value: &Value) -> Result<(Option<LoaderInfo>, String), String> {
    let components = value.get("components").and_then(Value::as_array).ok_or("Prism の components が不正です。")?;
    let mut minecraft = None;
    let mut loader = None;
    for c in components {
        let uid = c.get("uid").and_then(Value::as_str).unwrap_or("");
        let version = c.get("version").and_then(Value::as_str).unwrap_or("");
        if uid == "net.minecraft" && ManifestV2::validate_mc_version(version) { minecraft = Some(version.to_string()); }
        let kind = match uid { "net.fabricmc.fabric-loader" => Some(LoaderKind::Fabric), "net.minecraftforge" => Some(LoaderKind::Forge), "net.neoforged" | "net.neoforged.neoforge" | "net.neoforged.forge" => Some(LoaderKind::NeoForge), "org.quiltmc.quilt-loader" => Some(LoaderKind::Quilt), _ => None };
        if let Some(kind) = kind { loader = Some((kind, version.to_string())); }
    }
    let mc = minecraft.ok_or("Prism パックに Minecraft バージョンがありません。")?;
    let loader = loader.map(|(kind, v)| LoaderInfo { kind, mc_version: mc.clone(), loader_version: (!v.is_empty()).then_some(v) }).or_else(|| Some(LoaderInfo { kind: LoaderKind::Vanilla, mc_version: mc.clone(), loader_version: None }));
    if let Some(l) = &loader { l.validate()?; }
    Ok((loader, mc))
}

fn parse_curseforge(value: &Value) -> Result<Option<LoaderInfo>, String> {
    let mc = value.pointer("/minecraft/version").and_then(Value::as_str).ok_or("CurseForge パックに Minecraft バージョンがありません。")?;
    if !ManifestV2::validate_mc_version(mc) { return Err(format!("不正な Minecraft バージョン: {}", mc)); }
    let list = value.pointer("/minecraft/modLoaders").and_then(Value::as_array).cloned().unwrap_or_default();
    let entry = list.iter().find(|v| v.get("primary").and_then(Value::as_bool) == Some(true)).or_else(|| list.first());
    let mut loader = entry.and_then(|v| v.get("id").and_then(Value::as_str)).and_then(loader_from_id).or_else(|| Some(LoaderInfo { kind: LoaderKind::Vanilla, mc_version: mc.to_string(), loader_version: None }));
    if let Some(l) = &mut loader {
        l.mc_version = mc.to_string();
        let prefix = format!("{}-", mc);
        if let Some(version) = l.loader_version.as_ref().and_then(|v| v.strip_prefix(&prefix)).map(str::to_string) { l.loader_version = Some(version); }
        l.validate()?;
    }
    Ok(loader)
}

fn mod_entry(file_name: &str, target: &str, hash: String, source: &str) -> ModEntry {
    ModEntry { file_name: file_name.to_string(), target_dir: target.to_string(), sha512: hash, sha1: None, download_url: None, project_name: None, version_number: None, source: source.to_string(), page_url: None, matched: source == "local" }
}

fn add_local(mods: &mut Vec<ModEntry>, path: &Path, data: &[u8]) {
    let parts = path.components().map(|p| p.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>();
    if parts.len() < 2 || !matches!(parts[0].as_str(), "mods" | "tacz" | "shaderpacks" | "resourcepacks" | "datapacks") { return; }
    if !path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("jar") || e.eq_ignore_ascii_case("zip")) { return; }
    let file_name = parts.last().unwrap().clone();
    let target = parts[..parts.len()-1].join("/");
    let hash = format!("{:x}", Sha512::digest(data));
    if !mods.iter().any(|m| m.file_name == file_name && m.target_dir == target) { mods.push(mod_entry(&file_name, &target, hash, "local")); }
}

fn stage_root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let root = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("packs");
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    Ok(root)
}

pub fn pack_staging(app: &tauri::AppHandle, id: &str) -> Result<PathBuf, String> {
    let uuid = uuid::Uuid::parse_str(id).map_err(|_| "不正なパックIDです。".to_string())?;
    let path = stage_root(app)?.join(uuid.to_string());
    if path.is_symlink() || !path.is_dir() { return Err("読み込んだパックが見つかりません。再度読み込んでください。".into()); }
    Ok(path)
}

fn stage_files(app: &tauri::AppHandle, files: Vec<(PathBuf, Vec<u8>)>) -> Result<Option<String>, String> {
    if files.is_empty() { return Ok(None); }
    let id = uuid::Uuid::new_v4().to_string();
    let root = stage_root(app)?.join(&id);
    fs::create_dir_all(&root).map_err(|e| e.to_string())?;
    for (relative, data) in files {
        let path = root.join(relative);
        if let Some(parent) = path.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
        let mut file = File::create(path).map_err(|e| e.to_string())?;
        file.write_all(&data).map_err(|e| e.to_string())?;
    }
    Ok(Some(id))
}

fn manual_page(project: u64, file: u64) -> String { format!("https://www.curseforge.com/projects/{}/files/{}", project, file) }

fn curseforge_download_page(slug: Option<&str>, project: u64, file: u64) -> String {
    if let Some(slug) = slug.map(str::trim).filter(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))) {
        format!("https://www.curseforge.com/minecraft/mc-mods/{}/download/{}", slug, file)
    } else {
        manual_page(project, file)
    }
}

async fn resolve_curseforge(mods: &mut Vec<ModEntry>, value: &Value, key: Option<&str>, warnings: &mut Vec<String>) {
    let Some(files) = value.get("files").and_then(Value::as_array) else { return; };
    let mut refs = Vec::new();
    for reference in files {
        let (Some(project), Some(file)) = (reference.get("projectID").and_then(Value::as_u64), reference.get("fileID").and_then(Value::as_u64)) else { warnings.push("CurseForge の projectID / fileID が不正な項目をスキップしました。".into()); continue; };
        if project == 0 || file == 0 { warnings.push("CurseForge の projectID / fileID が 0 の項目をスキップしました。".into()); continue; }
        let required = reference.get("required").and_then(Value::as_bool).unwrap_or(true);
        if !required { warnings.push(format!("任意MOD ({} / {}) は含めています。", project, file)); }
        refs.push((project, file));
    }
    if refs.is_empty() { return; }
    let mut metadata = HashMap::new();
    let mut slugs: HashMap<u64, String> = HashMap::new();
    if let Some(key) = key.filter(|k| !k.trim().is_empty()) {
        if let Ok(client) = reqwest::Client::builder().user_agent("modlinker/2.0.0").timeout(std::time::Duration::from_secs(25)).build() {
            for chunk in refs.chunks(100) {
                let ids = chunk.iter().map(|(_, file)| *file).collect::<Vec<_>>();
                let response = client.post("https://api.curseforge.com/v1/mods/files").header("x-api-key", key.trim()).header("Accept", "application/json").json(&json!({"fileIds": ids})).send().await;
                match response {
                    Ok(resp) if resp.status().is_success() => { if let Ok(value) = resp.json::<Value>().await { if let Some(data) = value.get("data").and_then(Value::as_array) { for item in data { if let Some(id) = item.get("id").and_then(Value::as_u64) { metadata.insert(id, item.clone()); } } } } },
                    Ok(resp) => { warnings.push(format!("CurseForge API: HTTP {}。APIキーを確認してください。配布不可のファイルは手動DLです。", resp.status())); break; },
                    Err(e) => { warnings.push(format!("CurseForge API に接続できません: {}。手動DLリンクを表示します。", e)); break; },
                }
            }
            // 手動DL対象がある場合は /v1/mods から slug を取得して直接ダウンロードページ (/download/{fileId}) を生成
            let mut need_slug_ids: Vec<u64> = refs.iter()
                .filter(|(_, file)| {
                    metadata.get(file).and_then(|m| m.get("downloadUrl").and_then(Value::as_str))
                        .filter(|s| crate::manifest::is_official_mod_url(s))
                        .is_none()
                })
                .map(|(project, _)| *project)
                .collect();
            need_slug_ids.sort_unstable();
            need_slug_ids.dedup();
            for chunk in need_slug_ids.chunks(100) {
                if let Ok(resp) = client.post("https://api.curseforge.com/v1/mods")
                    .header("x-api-key", key.trim())
                    .header("Accept", "application/json")
                    .json(&json!({"modIds": chunk}))
                    .send().await
                {
                    if resp.status().is_success() {
                        if let Ok(val) = resp.json::<Value>().await {
                            if let Some(data) = val.get("data").and_then(Value::as_array) {
                                for item in data {
                                    if let (Some(id), Some(slug)) = (item.get("id").and_then(Value::as_u64), item.get("slug").and_then(Value::as_str)) {
                                        slugs.insert(id, slug.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    } else { warnings.push("CurseForge API キーが未設定です。自動DLの可否を確認できないため、手動DLリンクを表示します。".into()); }
    for (project, file) in refs {
        let page = curseforge_download_page(slugs.get(&project).map(String::as_str), project, file);
        let meta = metadata.get(&file);
        let name = meta.and_then(|v| v.get("fileName").and_then(Value::as_str)).filter(|s| !s.is_empty()).map(str::to_string).unwrap_or_else(|| format!("curseforge-{}-{}.jar", project, file));
        let mut entry = mod_entry(&name, "mods", String::new(), "curseforge");
        entry.project_name = meta.and_then(|v| v.get("displayName").and_then(Value::as_str)).map(str::to_string);
        entry.page_url = Some(page);
        if let Some(meta) = meta {
            let hashes = meta.get("hashes").and_then(Value::as_array);
            entry.sha1 = hashes.and_then(|list| list.iter().find(|h| h.get("algo").and_then(Value::as_u64) == Some(1))).and_then(|h| h.get("value").and_then(Value::as_str)).filter(|h| h.len() == 40 && h.bytes().all(|b| b.is_ascii_hexdigit())).map(str::to_string);
            entry.download_url = meta.get("downloadUrl").and_then(Value::as_str).filter(|s| crate::manifest::is_official_mod_url(s) && meta.get("isAvailable").and_then(Value::as_bool) != Some(false)).map(str::to_string);
            if entry.download_url.is_none() { entry.source = "manual".into(); }
        } else { entry.source = "manual".into(); }
        if !mods.iter().any(|m| m.file_name == name) { mods.push(entry); }
    }
}

fn add_modrinth(mods: &mut Vec<ModEntry>, value: &Value) {
    let Some(files) = value.get("files").and_then(Value::as_array) else { return; };
    for file in files {
        if file.pointer("/env/client").and_then(Value::as_str) == Some("unsupported") { continue; }
        let Some(path) = file.get("path").and_then(Value::as_str) else { continue; };
        let Some(path) = safe_path(path) else { continue; };
        let parts = path.components().map(|p| p.as_os_str().to_string_lossy().to_string()).collect::<Vec<_>>();
        if parts.len() < 2 { continue; }
        let target = parts[..parts.len()-1].join("/");
        if super::pipeline::target_path(Path::new("."), &target, &parts[parts.len()-1]).is_none() { continue; }
        let mut entry = mod_entry(parts.last().unwrap(), &target, file.pointer("/hashes/sha512").and_then(Value::as_str).unwrap_or("").to_string(), "modrinth");
        entry.sha1 = file.pointer("/hashes/sha1").and_then(Value::as_str).map(str::to_string);
        entry.download_url = file.get("downloads").and_then(Value::as_array).and_then(|list| list.iter().filter_map(Value::as_str).find(|url| crate::manifest::is_official_mod_url(url))).map(str::to_string);
        if entry.download_url.is_none() { entry.source = "manual".into(); }
        mods.push(entry);
    }
}

fn prism_directory(path: &Path) -> Result<ArchiveData, String> {
    if path.is_symlink() { return Err("Prism インスタンスのシンボリックリンクは許可されません。".into()); }
    let pack = path.join("mmc-pack.json");
    let value = serde_json::from_slice(&fs::read(&pack).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    let mut data = ArchiveData { manifest: Some(("prism".into(), value)), instance_name: fs::read_to_string(path.join("instance.cfg")).ok().and_then(|s| instance_name(&s)), files: Vec::new() };
    let client = [path.join(".minecraft"), path.join("minecraft"), path.to_path_buf()].into_iter().find(|p| p.is_dir()).unwrap_or_else(|| path.to_path_buf());
    if client.is_symlink() { return Err("Prism インスタンス内のシンボリックリンクは許可されません。".into()); }
    let mut total = 0u64;
    let mut count = 0usize;
    for entry in WalkDir::new(&client).follow_links(false).into_iter().filter_map(Result::ok) {
        if entry.file_type().is_symlink() { return Err("Prism インスタンス内のシンボリックリンクは許可されません。".into()); }
        if !entry.file_type().is_file() { continue; }
        let relative = entry.path().strip_prefix(&client).map_err(|e| e.to_string())?.to_string_lossy();
        if let Some(target) = client_path(&relative, None) {
            if target.components().next().and_then(|c| c.as_os_str().to_str()).is_some_and(|s| !matches!(s, "mods" | "config" | "resourcepacks" | "shaderpacks" | "tacz" | "scripts" | "kubejs" | "defaultconfigs" | "saves" | "datapacks" | "options.txt" | "servers.dat")) { continue; }
            let bytes = fs::read(entry.path()).map_err(|e| e.to_string())?;
            total = total.saturating_add(bytes.len() as u64); count += 1;
            if bytes.len() as u64 > MAX_FILE || total > MAX_TOTAL || count > MAX_ENTRIES { return Err("Prism インスタンスが大きすぎます。".into()); }
            data.files.push((target, bytes));
        }
    }
    Ok(data)
}

pub async fn import_pack(app: &tauri::AppHandle, path: &Path, cf_api_key: Option<&str>) -> Result<ImportedPack, String> {
    let path = path.to_path_buf();
    if path.is_symlink() { return Err("パックのシンボリックリンクは許可されません。".into()); }
    let mut data = if path.is_dir() { prism_directory(&path)? } else if path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("json")) {
        let raw = fs::read(&path).map_err(|e| e.to_string())?;
        let value: Value = serde_json::from_slice(&raw).map_err(|e| format!("JSON の解析に失敗: {}", e))?;
        let format = if value.get("components").is_some() { "prism" } else if value.get("minecraft").is_some() { "curseforge" } else if value.get("formatVersion").is_some() && value.get("dependencies").is_some() { "modrinth" } else if value.is_array() || value.get("mods").is_some() || value.get("format_version").is_some() { "modlinker" } else { return Err("対応するパック形式ではありません。ModLinker のマニフェストは通常の読み込みを使ってください。".into()); };
        ArchiveData { manifest: Some((format.into(), value)), instance_name: path.parent().and_then(|p| fs::read_to_string(p.join("instance.cfg")).ok()).and_then(|s| instance_name(&s)), files: Vec::new() }
    } else { read_archive(&path)? };
    let (format, value) = data.manifest.take().ok_or("パック形式を検出できません。")?;
    let mut manifest = ManifestV2::default();
    let mut warnings = Vec::new();
    match format.as_str() {
        "modlinker" => { manifest = ManifestV2::parse(&serde_json::to_string(&value).map_err(|e| e.to_string())?)?; }
        "prism" => { let (loader, _) = parse_prism(&value)?; manifest.loader = loader; }
        "curseforge" => { manifest.loader = parse_curseforge(&value)?; resolve_curseforge(&mut manifest.mods, &value, cf_api_key, &mut warnings).await; }
        "modrinth" => { let deps = value.get("dependencies"); let mc = deps.and_then(|d| d.get("minecraft")).and_then(Value::as_str).unwrap_or(""); if !ManifestV2::validate_mc_version(mc) { return Err("Modrinth パックの Minecraft バージョンが不正です。".into()); } let kind = [("fabric-loader", LoaderKind::Fabric), ("forge", LoaderKind::Forge), ("neoforge", LoaderKind::NeoForge), ("quilt-loader", LoaderKind::Quilt)].into_iter().find_map(|(key, kind)| deps.and_then(|d| d.get(key)).and_then(Value::as_str).map(|v| (kind, v))); manifest.loader = Some(kind.map(|(kind, v)| LoaderInfo { kind, mc_version: mc.into(), loader_version: (!v.is_empty() && v != "*").then(|| v.to_string()) }).unwrap_or(LoaderInfo { kind: LoaderKind::Vanilla, mc_version: mc.into(), loader_version: None })); if let Some(l) = &manifest.loader { l.validate()?; } add_modrinth(&mut manifest.mods, &value); }
        _ => return Err("未対応のパック形式です。".into()),
    }
    for (target, bytes) in &data.files { add_local(&mut manifest.mods, target, bytes); }
    let name = data.instance_name.or_else(|| value.get("name").and_then(Value::as_str).map(str::to_string)).or_else(|| path.file_stem().and_then(|s| s.to_str()).map(str::to_string)).unwrap_or_else(|| "ModLinker Pack".to_string());
    let manual = manifest.mods.iter().filter(|m| m.download_url.is_none() && m.source != "local").cloned().collect::<Vec<_>>();
    if format == "prism" && data.files.is_empty() { warnings.push("Prism の mmc-pack.json だけでは MOD 本体は含まれません。MOD も取り込むには Prism インスタンスのフォルダか、MOD を含む ZIP を選んでください。".into()); }
    let staging_id = stage_files(app, data.files)?;
    Ok(ImportedPack { name, format, manifest, warnings, manual, staging_id })
}

pub fn copy_staged(app: &tauri::AppHandle, id: &str, dest: &Path) -> Result<(), String> {
    let root = pack_staging(app, id)?;
    for entry in WalkDir::new(&root).follow_links(false).into_iter().filter_map(Result::ok) {
        if entry.file_type().is_symlink() { return Err("パック内のシンボリックリンクは許可されません。".into()); }
        if !entry.file_type().is_file() { continue; }
        let rel = entry.path().strip_prefix(&root).map_err(|e| e.to_string())?;
        let Some(safe) = client_path(&rel.to_string_lossy(), None) else { continue; };
        let target = dest.join(safe);
        if let Some(parent) = target.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
        fs::copy(entry.path(), &target).map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prism_components_are_parsed() {
        let data = json!({"components":[{"uid":"net.minecraft","version":"1.21.1"},{"uid":"net.fabricmc.fabric-loader","version":"0.16.9"}]});
        let (loader, mc) = parse_prism(&data).unwrap();
        assert_eq!(mc, "1.21.1"); assert_eq!(loader.unwrap().kind, LoaderKind::Fabric);
    }

    #[test]
    fn curseforge_primary_loader_and_manual_link() {
        let data = json!({"minecraft":{"version":"1.20.1","modLoaders":[{"id":"forge-47.2.0","primary":true}]}});
        assert_eq!(parse_curseforge(&data).unwrap().unwrap().loader_version.as_deref(), Some("47.2.0"));
        assert_eq!(manual_page(123, 456), "https://www.curseforge.com/projects/123/files/456");
    }

    #[tokio::test]
    async fn curseforge_optional_reference_is_manual_without_an_api_key() {
        let data = json!({"files":[{"projectID":123,"fileID":456,"required":false}]});
        let mut mods = Vec::new();
        let mut warnings = Vec::new();
        resolve_curseforge(&mut mods, &data, None, &mut warnings).await;
        assert_eq!(mods.len(), 1);
        assert_eq!(mods[0].source, "manual");
        assert_eq!(mods[0].page_url.as_deref(), Some("https://www.curseforge.com/projects/123/files/456"));
        assert!(warnings.iter().any(|warning| warning.contains("任意MOD")));
    }

    #[test]
    fn archive_paths_cannot_escape_or_overwrite_launcher() {
        assert!(safe_path("../evil").is_none()); assert!(safe_path("/evil").is_none()); assert!(safe_path("C:\\evil").is_none());
        assert!(safe_path("__MACOSX/._manifest.json").is_some()); assert!(client_path("__MACOSX/._manifest.json", None).is_none());
        assert_eq!(archive_manifest("./wrapper/mmc-pack.json"), Some(("prism".into(), Some("wrapper".into()))));
        assert!(client_path("overrides/launcher_profiles.json", Some("overrides")).is_none());
        assert_eq!(client_path("overrides/config/test.toml", Some("overrides")), Some(PathBuf::from("config/test.toml")));
    }
}
