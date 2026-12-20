use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;
use walkdir::WalkDir;

use aws_config::Region;
use aws_sdk_s3::{Client, config::Credentials, config::Builder as S3ConfigBuilder};
use aws_sdk_s3::primitives::ByteStream;
use uuid::Uuid;

// ── v2.0.0 モジュール ────────────────────────────────────
mod browser_paths;
mod launcher;
mod manifest;
mod watcher;

use launcher::jvm::{self, JvmPlan};
use launcher::pipeline::LauncherSyncOptions;
use manifest::{GcPolicy, JvmTuning, LoaderInfo, LoaderKind, ManifestV2, ModEntry};
use watcher::WatchTarget;

// ── 型定義 ──────────────────────────────────────────────

#[derive(Clone, Serialize)]
struct ProgressPayload {
    stage: String,
    message: String,
    progress: f64,
}

#[derive(Clone, Serialize, Deserialize)]
struct DiffEntry {
    file_name: String,
    target_dir: String,
    action: String,
    url: Option<String>,
    page_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    search_url: Option<String>,
    source: String,
    #[serde(default)]
    sha512: Option<String>, // v2.0: 手動MOD自動回収のハッシュ照合に使用
    #[serde(default)]
    sha1: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    project_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mc_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    loader_kind: Option<String>,
}

#[derive(Clone, Serialize, Deserialize)]
struct DownloadTarget {
    file_name: String,
    target_dir: String,
    url: String,
}

// ── Modrinth API 型 ─────────────────────────────────────

#[derive(Serialize)]
struct ModrinthHashRequest {
    hashes: Vec<String>,
    algorithm: String,
}

#[derive(Deserialize, Debug)]
struct ModrinthVersion {
    name: Option<String>,
    version_number: Option<String>,
    files: Vec<ModrinthFile>,
}

#[derive(Deserialize, Debug)]
struct ModrinthFile {
    url: String,
    hashes: ModrinthFileHashes,
}

#[derive(Deserialize, Debug)]
struct ModrinthFileHashes {
    sha512: Option<String>,
}

// ── CurseForge API 型 ───────────────────────────────────

#[derive(Serialize)]
struct CfFingerprintRequest {
    fingerprints: Vec<u32>,
}

#[derive(Deserialize, Debug)]
struct CfFingerprintResponse {
    data: CfFingerprintData,
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
struct CfFingerprintData {
    exact_matches: Vec<CfFingerprintMatch>,
}

#[derive(Deserialize, Debug)]
struct CfFingerprintMatch {
    file: CfFile,
}

#[derive(Deserialize, Debug, Clone)]
#[serde(rename_all = "camelCase")]
struct CfFile {
    id: Option<u64>,
    display_name: Option<String>,
    download_url: Option<String>,
    file_fingerprint: u32,
    // mod ページ用
    mod_id: Option<u64>,
}

// ── CurseForge フィンガープリント (Murmur2 変種) ────────

fn cf_is_whitespace(b: u8) -> bool {
    matches!(b, b'\t' | b'\n' | b'\r' | b' ')
}

fn compute_cf_fingerprint(data: &[u8]) -> u32 {
    let multiplex: u32 = 1540483477;
    let normalized_len = data.iter().filter(|&&b| !cf_is_whitespace(b)).count() as u32;

    let mut num2: u32 = 1u32 ^ normalized_len;
    let mut num3: u32 = 0;
    let mut num4: u32 = 0;

    for &b in data {
        if !cf_is_whitespace(b) {
            num3 |= (b as u32) << num4;
            num4 += 8;

            if num4 == 32 {
                let num6 = num3.wrapping_mul(multiplex);
                let num7 = (num6 ^ (num6 >> 24)).wrapping_mul(multiplex);
                num2 = num2.wrapping_mul(multiplex) ^ num7;
                num3 = 0;
                num4 = 0;
            }
        }
    }

    if num4 > 0 {
        num2 = (num2 ^ num3).wrapping_mul(multiplex);
    }

    let num6 = (num2 ^ (num2 >> 13)).wrapping_mul(multiplex);
    num6 ^ (num6 >> 15)
}

// ── ヘルパー関数 ─────────────────────────────────────────

fn url_encode_query(s: &str) -> String {
    let mut encoded = String::new();
    for byte in s.bytes() {
        match byte {
            b' ' => encoded.push('+'),
            b'a'..=b'z' | b'A'..=b'Z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => encoded.push(byte as char),
            _ => encoded.push_str(&format!("%{:02X}", byte)),
        }
    }
    encoded
}

fn url_decode_query(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        match bytes[i] {
            b'+' => { out.push(b' '); i += 1; }
            b'%' if i + 2 < bytes.len() => {
                if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                    if let Ok(v) = u8::from_str_radix(hex, 16) {
                        out.push(v);
                        i += 3;
                        continue;
                    }
                }
                out.push(bytes[i]);
                i += 1;
            }
            b => { out.push(b); i += 1; }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// CurseForge 公式のローダー種別ID (gameVersionTypeId)
fn curseforge_loader_type_id(kind: LoaderKind) -> Option<u32> {
    match kind {
        LoaderKind::Forge => Some(1),
        LoaderKind::Fabric => Some(4),
        LoaderKind::Quilt => Some(5),
        LoaderKind::NeoForge => Some(6),
        LoaderKind::Vanilla => None,
    }
}

fn is_valid_cf_slug(slug: &str) -> bool {
    !slug.is_empty()
        && !slug.bytes().all(|b| b.is_ascii_digit())
        && slug.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

/// CurseForge のファイル絞り込みURL (/files/all?page=1&pageSize=20&version=...&gameVersionTypeId=...&showAlphaFiles=hide)
fn curseforge_files_filtered_url(slug: &str, kind: Option<LoaderKind>, mc_version: Option<&str>) -> String {
    let mut url = format!("https://www.curseforge.com/minecraft/mc-mods/{}/files/all?page=1&pageSize=20", slug);
    if let Some(mc) = mc_version.map(str::trim).filter(|s| !s.is_empty()) {
        url.push_str("&version=");
        url.push_str(&url_encode_query(mc));
    }
    if let Some(type_id) = kind.and_then(curseforge_loader_type_id) {
        url.push_str(&format!("&gameVersionTypeId={}", type_id));
    }
    url.push_str("&showAlphaFiles=hide");
    url
}

/// CurseForge の直接DLページ (/download/{fileId}) を優先生成し、情報不足時はファイル絞り込みへフォールバック
fn curseforge_manual_url(slug: Option<&str>, mod_id: u64, file_id: Option<u64>, loader: Option<&LoaderInfo>) -> String {
    let clean_slug = slug.map(str::trim).filter(|s| is_valid_cf_slug(s));
    match (clean_slug, file_id.filter(|&id| id > 0)) {
        (Some(s), Some(fid)) => format!("https://www.curseforge.com/minecraft/mc-mods/{}/download/{}", s, fid),
        (None, Some(fid)) => format!("https://www.curseforge.com/projects/{}/files/{}", mod_id, fid),
        (Some(s), None) => curseforge_files_filtered_url(s, loader.map(|l| l.kind), loader.map(|l| l.mc_version.as_str())),
        (None, None) => format!("https://www.curseforge.com/projects/{}/files", mod_id),
    }
}

/// 未知MOD用の CurseForge バージョン＆ローダー絞り込み済み検索 URL (フォールバック用)
fn manual_search_url_with_filter(name: &str, kind: Option<LoaderKind>, mc_version: Option<&str>) -> String {
    let mut url = format!(
        "https://www.curseforge.com/minecraft/search?page=1&pageSize=20&sortBy=relevancy&class=mc-mods&search={}",
        url_encode_query(name)
    );
    if let Some(mc) = mc_version.map(str::trim).filter(|s| !s.is_empty()) {
        url.push_str("&version=");
        url.push_str(&url_encode_query(mc));
    }
    if let Some(type_id) = kind.and_then(curseforge_loader_type_id) {
        url.push_str(&format!("&gameVersionTypeId={}", type_id));
    }
    url
}

/// 旧 Google 検索 URL や CurseForge 検索 URL から MOD 名を抽出
fn extract_query_name_from_url(url: &str) -> Option<String> {
    let trimmed = url.trim();
    if let Some(rest) = trimmed.strip_prefix("https://www.google.com/search?q=site:curseforge.com/minecraft/mc-mods+") {
        let decoded = url_decode_query(rest);
        let name = decoded.trim().trim_matches('"').trim();
        if !name.is_empty() {
            return Some(name.to_string());
        }
    }
    if trimmed.starts_with("https://www.curseforge.com/minecraft/search?") {
        if let Some((_, query)) = trimmed.split_once('?') {
            for pair in query.split('&') {
                if let Some(val) = pair.strip_prefix("search=") {
                    let dec = url_decode_query(val);
                    let name = dec.trim();
                    if !name.is_empty() {
                        return Some(name.to_string());
                    }
                }
            }
        }
    }
    None
}

/// CurseForge プロジェクト URL から slug を抽出 (/minecraft/mc-mods/{slug}...)
fn extract_cf_slug_from_url(url: &str) -> Option<String> {
    let rest = url.trim().strip_prefix("https://www.curseforge.com/minecraft/mc-mods/")?;
    let slug = rest.split(['/', '?']).next()?.trim();
    if is_valid_cf_slug(slug) {
        Some(slug.to_ascii_lowercase())
    } else {
        None
    }
}

fn is_version_or_loader_token(tok: &str, has_prefix: bool) -> bool {
    let lower = tok.to_ascii_lowercase();
    if lower.is_empty() {
        return true;
    }
    // 先頭が数字、または mc1.21 / v1.2 などのバージョン表記
    if lower.as_bytes()[0].is_ascii_digit() {
        return true;
    }
    if (lower.starts_with("mc") || lower.starts_with('v'))
        && lower.len() > 2
        && lower.as_bytes().iter().skip(1).any(|b| b.is_ascii_digit())
    {
        return true;
    }
    if has_prefix
        && matches!(
            lower.as_str(),
            "fabric"
                | "forge"
                | "neoforge"
                | "quilt"
                | "mc"
                | "minecraft"
                | "universal"
                | "common"
                | "client"
                | "server"
                | "release"
                | "beta"
                | "alpha"
                | "snapshot"
                | "rc"
                | "all"
        )
    {
        return true;
    }
    false
}

/// JAR ファイル名から MOD のクリーンな slug を推定 (例: "journeymap-fabric-1.21.8-6.0.0-beta.52.jar" -> "journeymap")
fn derive_slug_from_file_name(file_name: &str) -> Option<String> {
    let stem = Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name)
        .trim();
    if stem.is_empty() {
        return None;
    }
    // 先頭の [1.21.8] や (fabric) 等の角括弧・丸括弧プレフィックスを除去
    let mut cleaned = stem;
    while cleaned.starts_with('[') || cleaned.starts_with('(') {
        let close = if cleaned.starts_with('[') { ']' } else { ')' };
        if let Some(idx) = cleaned.find(close) {
            cleaned = cleaned[idx + 1..].trim_start_matches(['-', '_', ' ', '+']);
        } else {
            break;
        }
    }

    let mut kept = Vec::new();
    for raw in cleaned.split(['-', '_', '+', ' ']) {
        let tok: String = raw
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase();
        if tok.is_empty() {
            continue;
        }
        if is_version_or_loader_token(&tok, !kept.is_empty()) {
            if !kept.is_empty() {
                break;
            }
            continue;
        }
        kept.push(tok);
        if kept.len() >= 4 {
            break;
        }
    }
    if kept.is_empty() {
        return None;
    }
    let slug = kept.join("-");
    if slug.len() >= 2 && is_valid_cf_slug(&slug) {
        Some(slug)
    } else {
        None
    }
}

fn slugify_display_name(name: &str) -> Option<String> {
    let mut parts = Vec::new();
    let mut cur = String::new();
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            cur.push(ch.to_ascii_lowercase());
        } else if ch == '\'' {
            // "Xaero's Minimap" -> "xaeros-minimap"
        } else if !cur.is_empty() {
            parts.push(std::mem::take(&mut cur));
        }
    }
    if !cur.is_empty() {
        parts.push(cur);
    }
    if parts.is_empty() {
        return None;
    }
    let slug = parts.join("-");
    if slug.len() >= 2 && is_valid_cf_slug(&slug) {
        Some(slug)
    } else {
        None
    }
}

fn derive_curseforge_slug(
    mod_id: Option<&str>,
    project_name: Option<&str>,
    page_url: Option<&str>,
    file_name: &str,
) -> Option<String> {
    if let Some(slug) = page_url.and_then(extract_cf_slug_from_url) {
        return Some(slug);
    }
    if let Some(id) = mod_id.map(str::trim).filter(|s| !s.is_empty()) {
        let normalized = id.to_ascii_lowercase().replace('_', "-");
        if normalized.len() >= 2 && is_valid_cf_slug(&normalized) {
            return Some(normalized);
        }
    }
    if let Some(slug) = derive_slug_from_file_name(file_name) {
        return Some(slug);
    }
    let name_src = project_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| page_url.and_then(extract_query_name_from_url));
    name_src.as_deref().and_then(slugify_display_name)
}

fn derive_display_name(
    mod_id: Option<&str>,
    project_name: Option<&str>,
    page_url: Option<&str>,
    file_name: &str,
) -> String {
    if let Some(name) = project_name.map(str::trim).filter(|s| !s.is_empty()) {
        return name.to_string();
    }
    if let Some(name) = page_url.and_then(extract_query_name_from_url) {
        return name;
    }
    if let Some(id) = mod_id.map(str::trim).filter(|s| !s.is_empty()) {
        return id.to_string();
    }
    if let Some(slug) = derive_slug_from_file_name(file_name) {
        return slug;
    }
    Path::new(file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or(file_name)
        .to_string()
}

/// 手動DLエントリに最適な URL (直接DL / 絞り込み済み /files/all) とフォールバック検索 URL を構築
pub(crate) fn resolve_manual_urls(
    page_url: Option<&str>,
    mod_id: Option<&str>,
    project_name: Option<&str>,
    file_name: &str,
    loader: Option<&LoaderInfo>,
) -> (Option<String>, Option<String>) {
    let kind = loader.map(|l| l.kind);
    let mc = loader.map(|l| l.mc_version.as_str());
    let display_name = derive_display_name(mod_id, project_name, page_url, file_name);
    let fallback_search = (!display_name.trim().is_empty())
        .then(|| manual_search_url_with_filter(&display_name, kind, mc));

    if let Some(raw) = page_url.map(str::trim).filter(|s| !s.is_empty()) {
        // 既に直接ダウンロードURL (/download/{id}, /projects/{id}/files/{id}, modrinth.com 等) ならそのまま保持
        if raw.contains("/download/")
            || raw.starts_with("https://modrinth.com/")
            || (raw.starts_with("https://www.curseforge.com/projects/") && raw.contains("/files/"))
        {
            return (Some(raw.to_string()), fallback_search);
        }
        // CurseForge MOD ページ (/minecraft/mc-mods/{slug} や /files や /files/all) → 完全絞り込み済みURLへ正規化
        if let Some(rest) = raw.strip_prefix("https://www.curseforge.com/minecraft/mc-mods/") {
            let first = rest.split(['/', '?']).next().unwrap_or("").trim();
            if !first.is_empty() && first.bytes().all(|b| b.is_ascii_digit()) {
                return (Some(format!("https://www.curseforge.com/projects/{}/files", first)), fallback_search);
            }
            if is_valid_cf_slug(first) {
                return (Some(curseforge_files_filtered_url(&first.to_ascii_lowercase(), kind, mc)), fallback_search);
            }
        }
    }

    // slug が推定できれば /minecraft/mc-mods/{slug}/files/all?page=1&pageSize=20&version=...&gameVersionTypeId=...&showAlphaFiles=hide
    if let Some(slug) = derive_curseforge_slug(mod_id, project_name, page_url, file_name) {
        return (Some(curseforge_files_filtered_url(&slug, kind, mc)), fallback_search);
    }

    // slug すら推定不可のときのみ検索URLへ
    (fallback_search.clone(), fallback_search)
}

pub(crate) fn build_manual_target_info(
    entry: &ModEntry,
    loader: Option<&LoaderInfo>,
) -> launcher::pipeline::ManualTargetInfo {
    let (page_url, search_url) = resolve_manual_urls(
        entry.page_url.as_deref(),
        None,
        entry.project_name.as_deref(),
        &entry.file_name,
        loader,
    );
    launcher::pipeline::ManualTargetInfo {
        file_name: entry.file_name.clone(),
        target_dir: entry.target_dir.clone(),
        sha512: entry.sha512.clone(),
        sha1: entry.sha1.clone(),
        page_url,
        search_url,
        project_name: entry.project_name.clone(),
        mc_version: loader.map(|l| l.mc_version.clone()),
        loader_kind: loader.map(|l| l.kind.as_str().to_string()),
    }
}

/// Modrinth 公開検索API (APIキー不要) で、同一MOD・同一MCバージョン・同一ローダーの公式ファイルを解決する
/// 戻り値: (download_url, sha512, version_page_url, project_title, version_number, file_name)
async fn lookup_modrinth_by_name_and_env(
    client: &reqwest::Client,
    mod_id: Option<&str>,
    display_name: &str,
    file_name: Option<&str>,
    kind: Option<LoaderKind>,
    mc_version: Option<&str>,
) -> Option<(String, String, String, String, String, String)> {
    let mc = mc_version.map(str::trim).filter(|s| !s.is_empty())?;
    let loader_str = kind.filter(|k| *k != LoaderKind::Vanilla)?.as_str();

    let norm = |s: &str| -> String {
        s.chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect::<String>()
            .to_ascii_lowercase()
    };
    let derived_slug = file_name.and_then(derive_slug_from_file_name);

    let mut expected_keys = Vec::new();
    for cand in [
        Some(display_name),
        mod_id,
        derived_slug.as_deref(),
    ]
    .into_iter()
    .flatten()
    {
        let k = norm(cand);
        if k.len() >= 3 && !expected_keys.contains(&k) {
            expected_keys.push(k);
        }
    }
    if expected_keys.is_empty() {
        return None;
    }

    let facets = serde_json::json!([
        ["project_type:mod"],
        [format!("versions:{}", mc)],
        [format!("categories:{}", loader_str)]
    ])
    .to_string();

    // 1. 検索クエリ候補 (display_name → derived_slug) で厳密一致 (slug または title) を探す
    let mut query_candidates: Vec<String> = Vec::new();
    let dn = display_name.trim();
    if !dn.is_empty() {
        query_candidates.push(dn.to_string());
    }
    if let Some(slug) = &derived_slug {
        if !query_candidates.iter().any(|q| q.eq_ignore_ascii_case(slug)) {
            query_candidates.push(slug.clone());
        }
    }

    let mut resolved_project: Option<(String, String)> = None;
    for q in &query_candidates {
        let search_url = format!(
            "https://api.modrinth.com/v2/search?query={}&facets={}&limit=8",
            url_encode_query(q),
            url_encode_query(&facets)
        );
        let Ok(resp) = client.get(&search_url).send().await else { continue };
        if !resp.status().is_success() {
            continue;
        }
        let Ok(body) = resp.json::<serde_json::Value>().await else { continue };
        let Some(hits) = body.get("hits").and_then(|v| v.as_array()) else { continue };

        if let Some(hit) = hits.iter().find(|h| {
            let slug = h.get("slug").and_then(|v| v.as_str()).map(&norm).unwrap_or_default();
            let title = h.get("title").and_then(|v| v.as_str()).map(&norm).unwrap_or_default();
            expected_keys.iter().any(|k| !k.is_empty() && (slug == *k || title == *k))
        }) {
            if let Some(slug) = hit.get("slug").and_then(|v| v.as_str()) {
                let title = hit.get("title").and_then(|v| v.as_str()).unwrap_or(display_name).to_string();
                resolved_project = Some((slug.to_string(), title));
                break;
            }
        }
    }

    // 2. 検索で見つからなかった場合、候補 slug で /v2/project/{slug} を直接照会 (ランキング漏れ対策)
    if resolved_project.is_none() {
        let mut slug_candidates = Vec::new();
        if let Some(id) = mod_id.map(str::trim).filter(|s| !s.is_empty()) {
            slug_candidates.push(id.to_ascii_lowercase().replace('_', "-"));
        }
        if let Some(slug) = &derived_slug {
            if !slug_candidates.contains(slug) {
                slug_candidates.push(slug.clone());
            }
        }
        if let Some(slug) = slugify_display_name(display_name) {
            if !slug_candidates.contains(&slug) {
                slug_candidates.push(slug);
            }
        }
        for cand_slug in slug_candidates {
            if !is_valid_cf_slug(&cand_slug) {
                continue;
            }
            let proj_url = format!("https://api.modrinth.com/v2/project/{}", url_encode_query(&cand_slug));
            let Ok(resp) = client.get(&proj_url).send().await else { continue };
            if !resp.status().is_success() {
                continue;
            }
            let Ok(proj) = resp.json::<serde_json::Value>().await else { continue };
            if proj.get("project_type").and_then(|v| v.as_str()) != Some("mod") {
                continue;
            }
            let slug = proj.get("slug").and_then(|v| v.as_str()).unwrap_or(&cand_slug).to_string();
            let title = proj.get("title").and_then(|v| v.as_str()).unwrap_or(display_name).to_string();
            resolved_project = Some((slug, title));
            break;
        }
    }

    let (slug, title) = resolved_project?;

    let versions_url = format!(
        "https://api.modrinth.com/v2/project/{}/version?game_versions={}&loaders={}",
        url_encode_query(&slug),
        url_encode_query(&serde_json::json!([mc]).to_string()),
        url_encode_query(&serde_json::json!([loader_str]).to_string())
    );
    let vresp = client.get(&versions_url).send().await.ok()?;
    if !vresp.status().is_success() {
        return None;
    }
    let versions: serde_json::Value = vresp.json().await.ok()?;
    let ver_list = versions.as_array()?;
    if ver_list.is_empty() {
        return None;
    }

    // 優先順位: 1) 元ファイル名と完全一致する版  2) 最新の release 版  3) 最新の互換版 (beta 等)
    let chosen_ver = file_name
        .and_then(|wanted| {
            ver_list.iter().find(|v| {
                v.get("files")
                    .and_then(|f| f.as_array())
                    .is_some_and(|arr| {
                        arr.iter().any(|f| {
                            f.get("filename")
                                .and_then(|s| s.as_str())
                                .is_some_and(|n| n.eq_ignore_ascii_case(wanted))
                        })
                    })
            })
        })
        .or_else(|| {
            ver_list
                .iter()
                .find(|v| v.get("version_type").and_then(|s| s.as_str()) == Some("release"))
        })
        .or_else(|| ver_list.first())?;

    let ver_id = chosen_ver.get("id")?.as_str()?;
    let ver_num = chosen_ver.get("version_number").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let files = chosen_ver.get("files")?.as_array()?;
    let file = file_name
        .and_then(|wanted| {
            files.iter().find(|f| {
                f.get("filename")
                    .and_then(|s| s.as_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case(wanted))
            })
        })
        .or_else(|| files.iter().find(|f| f.get("primary").and_then(|v| v.as_bool()) == Some(true)))
        .or_else(|| files.first())?;

    let dl_url = file.get("url")?.as_str()?.to_string();
    if !manifest::is_official_mod_url(&dl_url) {
        return None;
    }
    let sha512 = file.pointer("/hashes/sha512").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let fname = file.get("filename").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let page_url = format!("https://modrinth.com/mod/{}/version/{}", slug, ver_id);
    Some((dl_url, sha512, page_url, title, ver_num, fname))
}

/// マニフェスト内の未解決 (download_url=None) MOD を Modrinth 公開APIで並列自動救済し、
/// 残った手動DL対象の page_url も CurseForge 絞り込み済み /files/all へ自動引き上げする
pub(crate) async fn rescue_manifest_mods_via_modrinth(
    manifest: &mut ManifestV2,
    loader_override: Option<&LoaderInfo>,
) -> Vec<(String, String)> {
    let loader = manifest.loader.clone().or_else(|| loader_override.cloned());
    let mut rescued_logs: Vec<(String, String)> = Vec::new();

    let candidate_indices: Vec<usize> = manifest
        .mods
        .iter()
        .enumerate()
        .filter(|(_, e)| e.download_url.is_none() && e.source != "local")
        .map(|(i, _)| i)
        .collect();

    if candidate_indices.is_empty() {
        return rescued_logs;
    }

    let can_query_modrinth = loader
        .as_ref()
        .is_some_and(|l| l.kind != LoaderKind::Vanilla && !l.mc_version.trim().is_empty());

    if can_query_modrinth {
        if let (Ok(client), Some(l)) = (
            reqwest::Client::builder()
                .user_agent("modlinker/2.0.0")
                .timeout(std::time::Duration::from_secs(8))
                .build(),
            loader.as_ref(),
        ) {
            let mut handles = Vec::with_capacity(candidate_indices.len());
            for &idx in &candidate_indices {
                let entry = &manifest.mods[idx];
                let display_name = derive_display_name(
                    None,
                    entry.project_name.as_deref(),
                    entry.page_url.as_deref(),
                    &entry.file_name,
                );
                let fname = entry.file_name.clone();
                let kind = Some(l.kind);
                let mc = l.mc_version.clone();
                let client_c = client.clone();
                handles.push(tokio::spawn(async move {
                    let found = lookup_modrinth_by_name_and_env(
                        &client_c,
                        None,
                        &display_name,
                        Some(&fname),
                        kind,
                        Some(&mc),
                    )
                    .await;
                    (idx, found)
                }));
            }

            for h in handles {
                if let Ok((idx, Some((dl_url, mr_sha512, mr_page, mr_title, mr_ver, mr_fname)))) = h.await {
                    let entry = &mut manifest.mods[idx];
                    if !mr_fname.is_empty() {
                        entry.file_name = mr_fname.clone();
                    }
                    if !mr_sha512.is_empty() {
                        entry.sha512 = mr_sha512;
                    }
                    entry.download_url = Some(dl_url);
                    entry.source = "modrinth".to_string();
                    entry.page_url = Some(mr_page);
                    entry.project_name = Some(mr_title.clone());
                    if !mr_ver.is_empty() {
                        entry.version_number = Some(mr_ver);
                    }
                    entry.matched = true;
                    rescued_logs.push((mr_title, entry.file_name.clone()));
                }
            }
        }
    }

    // 救済されなかった手動DL対象の page_url を /files/all?...&showAlphaFiles=hide へ自動引き上げ
    for &idx in &candidate_indices {
        let entry = &mut manifest.mods[idx];
        if entry.download_url.is_none() {
            let (upgraded, _) = resolve_manual_urls(
                entry.page_url.as_deref(),
                None,
                entry.project_name.as_deref(),
                &entry.file_name,
                loader.as_ref(),
            );
            if upgraded.is_some() {
                entry.page_url = upgraded;
            }
        }
    }

    rescued_logs
}

/// 既存・旧マニフェストの未絞り込みURL (MODトップやGoogle検索) を自動でファイル絞り込み済みURLへ引き上げる
#[allow(dead_code)]
fn upgrade_manual_page_url(url: &str, loader: Option<&LoaderInfo>) -> String {
    resolve_manual_urls(Some(url), None, None, "", loader)
        .0
        .unwrap_or_else(|| url.trim().to_string())
}

async fn save_generated_manifest(app: &AppHandle, game_dir: &Path, manifest: &ManifestV2) {
    let path = game_dir.join("modlinker-manifest.json");
    match serde_json::to_string_pretty(manifest) {
        Ok(json) => match tokio::fs::write(&path, json).await {
            Ok(()) => emit_progress(app, "building", &format!("📄 マニフェスト自動保存: {}", path.display()), 0.95),
            Err(e) => emit_progress(app, "warning", &format!("⚠ 自動保存失敗: {}", e), 0.95),
        },
        Err(e) => emit_progress(app, "warning", &format!("⚠ マニフェストJSON生成失敗: {}", e), 0.95),
    }
}

async fn compute_sha512(path: &Path) -> Result<String, String> {
    let data = tokio::fs::read(path)
        .await
        .map_err(|e| format!("ファイル読み取りエラー: {}: {}", path.display(), e))?;
    let hash = Sha512::digest(&data);
    Ok(format!("{:x}", hash))
}

/// ファイルを読み取って SHA-512 と CF fingerprint を同時に返す
async fn compute_hashes(path: &Path) -> Result<(String, u32), String> {
    let data = tokio::fs::read(path)
        .await
        .map_err(|e| format!("ファイル読み取りエラー: {}: {}", path.display(), e))?;
    let sha512 = format!("{:x}", Sha512::digest(&data));
    let fingerprint = compute_cf_fingerprint(&data);
    Ok((sha512, fingerprint))
}

fn emit_progress(app: &AppHandle, stage: &str, message: &str, progress: f64) {
    let _ = app.emit(
        "sync-progress",
        ProgressPayload {
            stage: stage.to_string(),
            message: message.to_string(),
            progress,
        },
    );
}

// ── コマンド: マニフェスト生成 ─────────────────────────────

#[tauri::command]
async fn sync_mods(app: AppHandle, game_path: String, cf_api_key: Option<String>, loader_override: Option<LoaderInfo>) -> Result<ManifestV2, String> {
    let game_dir = Path::new(&game_path);
    if !game_dir.exists() || !game_dir.is_dir() {
        return Err(format!("指定されたゲームディレクトリが無効です: {}", game_path));
    }
    if let Some(loader) = &loader_override { loader.validate()?; }
    let detection_dir = game_dir.to_path_buf();
    let loader = if let Some(loader) = loader_override { Some(loader) } else {
        tokio::task::spawn_blocking(move || launcher::detection::detect_loader(&detection_dir)).await.map_err(|e| e.to_string())?
    };
    if let Some(loader) = &loader {
        emit_progress(&app, "scanning", &format!("ローダー検出: {} / Minecraft {}{}", loader.kind.as_str(), loader.mc_version, loader.loader_version.as_ref().map(|v| format!(" / {}", v)).unwrap_or_default()), 0.05);
    } else {
        emit_progress(&app, "scanning", "ローダーを特定できませんでした (必要なら手動指定できます)。", 0.05);
    }
    let tuning = loader.as_ref().map(|l| JvmTuning {
        recommended_java: launcher::installer::recommended_java_for_mc(&l.mc_version),
        gc: GcPolicy::Zgc,
        memory_mb: 8192,
        always_pre_touch: false,
    });
    let mut manifest = ManifestV2 { format_version: 2, created_by: Some("ModLinker 2.0.0".into()), loader, tuning, mods: Vec::new() };

    emit_progress(&app, "scanning", "対象フォルダをスキャン中...", 0.05);

    let target_dirs = vec!["mods", "tacz", "shaderpacks"];
    let mut scan_targets: Vec<(PathBuf, String)> = Vec::new();

    for dir_name in target_dirs {
        let dir_path = game_dir.join(dir_name);
        if !dir_path.exists() { continue; }
        let files: Vec<_> = WalkDir::new(&dir_path)
            .min_depth(1).max_depth(1)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.path().extension().and_then(|ext| ext.to_str()).is_some_and(|ext| {
                    ext.eq_ignore_ascii_case("jar") || ext.eq_ignore_ascii_case("zip")
                })
            })
            .map(|e| (e.into_path(), dir_name.to_string()))
            .collect();
        scan_targets.extend(files);
    }

    let total_files = scan_targets.len();
    if total_files == 0 {
        save_generated_manifest(&app, game_dir, &manifest).await;
        emit_progress(&app, "done", "対象ファイルが見つかりませんでした。", 1.0);
        return Ok(manifest);
    }

    emit_progress(&app, "scanning", &format!("{} 個のファイルを検出。", total_files), 0.1);
    emit_progress(&app, "hashing", "ハッシュを計算中...", 0.15);

    // SHA-512 と CF fingerprint を直列で計算して進捗を送信（並列によるメモリ不足とフリーズを防止）
    let mut file_hashes: Vec<(String, String, String, u32)> = Vec::new();
    let mut processed = 0;
    
    for (path, target_dir) in scan_targets {
        let file_name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
        emit_progress(&app, "hashing", &format!("ハッシュを計算中... {} ({}/{})", file_name, processed + 1, total_files), 0.15 + (0.20 * (processed as f64 / total_files as f64)));
        
        match compute_hashes(&path).await {
            Ok((sha512, fp)) => {
                file_hashes.push((file_name, target_dir, sha512, fp));
            }
            Err(e) => {
                emit_progress(&app, "warning", &format!("⚠ {}", e), 0.15);
            }
        }
        processed += 1;
    }

    emit_progress(&app, "hashing", &format!("{}/{} ハッシュ完了。", file_hashes.len(), total_files), 0.35);

    if file_hashes.is_empty() {
        save_generated_manifest(&app, game_dir, &manifest).await;
        emit_progress(&app, "done", "読み取れる対象ファイルがありませんでした。", 1.0);
        return Ok(manifest);
    }

    let client = reqwest::Client::builder()
        .user_agent("modlinker/0.3.0")
        .build()
        .map_err(|e| format!("HTTPクライアント初期化エラー: {}", e))?;

    // ═══ ステップ1: Modrinth API 照合 ═══
    emit_progress(&app, "querying", "Modrinth API に照合中...", 0.4);

    let hashes: Vec<String> = file_hashes.iter().map(|(_, _, h, _)| h.clone()).collect();
    let request_body = ModrinthHashRequest {
        hashes,
        algorithm: "sha512".to_string(),
    };

    let mut modrinth_result: HashMap<String, ModrinthVersion> = HashMap::new();
    match client.post("https://api.modrinth.com/v2/version_files")
        .json(&request_body).send().await
    {
        Ok(response) if response.status().is_success() => {
            modrinth_result = response.json().await.unwrap_or_default();
        }
        Ok(_) => {
            emit_progress(&app, "warning", "⚠ Modrinth API: 一部照合失敗", 0.5);
        }
        Err(e) => {
            emit_progress(&app, "warning", &format!("⚠ Modrinth API エラー: {}", e), 0.5);
        }
    }

    let modrinth_matched: usize = modrinth_result.len();
    emit_progress(&app, "querying", &format!("Modrinth: {} 件一致", modrinth_matched), 0.55);

    // ═══ ステップ2: CurseForge API 照合 (キーがある場合のみ) ═══
    let has_cf_key = cf_api_key.as_ref().map_or(false, |k| !k.trim().is_empty());
    let mut cf_result: HashMap<u32, CfFile> = HashMap::new();
    let mut cf_slugs: HashMap<u64, String> = HashMap::new();

    if has_cf_key {
        let cf_key = cf_api_key.as_ref().unwrap().trim().to_string();
        // Modrinth で見つからなかったファイルの fingerprint だけを抽出
        let unmatched_fps: Vec<u32> = file_hashes.iter()
            .filter(|(_, _, sha512, _)| !modrinth_result.contains_key(sha512))
            .map(|(_, _, _, fp)| *fp)
            .collect();

        if !unmatched_fps.is_empty() {
            emit_progress(&app, "querying", &format!("CurseForge API に {} 件照合中...", unmatched_fps.len()), 0.6);

            let cf_body = CfFingerprintRequest { fingerprints: unmatched_fps };
            match client.post("https://api.curseforge.com/v1/fingerprints")
                .header("x-api-key", &cf_key)
                .header("Accept", "application/json")
                .json(&cf_body)
                .send().await
            {
                Ok(response) if response.status().is_success() => {
                    if let Ok(cf_resp) = response.json::<CfFingerprintResponse>().await {
                        for m in cf_resp.data.exact_matches {
                            cf_result.insert(m.file.file_fingerprint, m.file);
                        }
                    }
                    emit_progress(&app, "querying", &format!("CurseForge: {} 件一致", cf_result.len()), 0.7);
                }
                Ok(resp) => {
                    let status = resp.status();
                    emit_progress(&app, "warning", &format!("⚠ CurseForge API: HTTP {} (キーを確認してください)", status), 0.7);
                }
                Err(e) => {
                    emit_progress(&app, "warning", &format!("⚠ CurseForge API エラー: {}", e), 0.7);
                }
            }

            // ヒットした MOD の slug をバッチ取得し、直リンク (/minecraft/mc-mods/{slug}/download/{fileId}) を構築可能にする
            let mut mod_ids: Vec<u64> = cf_result.values().filter_map(|f| f.mod_id).collect();
            mod_ids.sort_unstable();
            mod_ids.dedup();
            for chunk in mod_ids.chunks(100) {
                if let Ok(resp) = client.post("https://api.curseforge.com/v1/mods")
                    .header("x-api-key", &cf_key)
                    .header("Accept", "application/json")
                    .json(&serde_json::json!({ "modIds": chunk }))
                    .send().await
                {
                    if resp.status().is_success() {
                        if let Ok(val) = resp.json::<serde_json::Value>().await {
                            if let Some(data) = val.get("data").and_then(|v| v.as_array()) {
                                for item in data {
                                    if let (Some(id), Some(slug)) = (item.get("id").and_then(|v| v.as_u64()), item.get("slug").and_then(|v| v.as_str())) {
                                        cf_slugs.insert(id, slug.to_string());
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    } else {
        emit_progress(&app, "querying", "CurseForge: APIキー未設定 (スキップ)", 0.6);
    }

    // ═══ マニフェスト構築 ═══
    emit_progress(&app, "building", "マニフェストを生成中...", 0.8);

    for (file_name, target_dir, sha512, fingerprint) in &file_hashes {
        // 1. Modrinth でヒット?
        if let Some(version) = modrinth_result.get(sha512) {
            let download_url = version.files.iter()
                .find(|f| f.hashes.sha512.as_deref() == Some(sha512.as_str()))
                .map(|f| f.url.clone())
                .or_else(|| version.files.first().map(|f| f.url.clone()));

            manifest.mods.push(ModEntry {
                file_name: file_name.clone(),
                target_dir: target_dir.clone(),
                sha512: sha512.clone(),
                sha1: None,
                download_url,
                project_name: version.name.clone(),
                version_number: version.version_number.clone(),
                source: "modrinth".to_string(),
                page_url: None,
                matched: true,
            });
            continue;
        }

        // 2. CurseForge でヒット? → slug + fileId があれば直接DLページ (/download/{fileId}) を生成
        if let Some(cf_file) = cf_result.get(fingerprint) {
            let page_url = cf_file.mod_id.map(|id| {
                curseforge_manual_url(
                    cf_slugs.get(&id).map(String::as_str),
                    id,
                    cf_file.id,
                    manifest.loader.as_ref(),
                )
            });

            manifest.mods.push(ModEntry {
                file_name: file_name.clone(),
                target_dir: target_dir.clone(),
                sha512: sha512.clone(),
                sha1: None,
                download_url: cf_file.download_url.clone(),
                project_name: cf_file.display_name.clone(),
                version_number: None,
                source: if cf_file.download_url.is_some() { "curseforge".to_string() } else { "manual".to_string() },
                page_url,
                matched: true,
            });
            continue;
        }

        // 3. ハッシュ一致しなかった場合:
        //    3-A) まず Modrinth 公開検索API (APIキー不要) で同一MOD・同MC版・同ローダーの公式ファイルを探す
        //    3-B) Modrinth に無い場合のみ CurseForge のバージョン＆ローダー絞り込み済み検索URLを付与
        let file_path_clone = game_dir.join(target_dir).join(file_name);
        let mod_meta = tokio::task::spawn_blocking(move || {
            launcher::detection::inspect_mod(&file_path_clone)
        }).await.unwrap_or_default();

        let display_name = mod_meta.name.clone().or_else(|| mod_meta.mod_id.clone()).unwrap_or_else(|| {
            Path::new(&file_name).file_stem().and_then(|s| s.to_str()).unwrap_or(&file_name).to_string()
        });
        let filter_kind = mod_meta.kind.or_else(|| manifest.loader.as_ref().map(|l| l.kind));
        let filter_mc = mod_meta.mc_version.as_deref()
            .or_else(|| manifest.loader.as_ref().map(|l| l.mc_version.as_str()));

        if let Some((dl_url, mr_sha512, mr_page, mr_title, mr_ver, mr_fname)) =
            lookup_modrinth_by_name_and_env(&client, mod_meta.mod_id.as_deref(), &display_name, Some(file_name), filter_kind, filter_mc).await
        {
            manifest.mods.push(ModEntry {
                file_name: if !mr_fname.is_empty() { mr_fname } else { file_name.clone() },
                target_dir: target_dir.clone(),
                sha512: if !mr_sha512.is_empty() { mr_sha512 } else { sha512.clone() },
                sha1: None,
                download_url: Some(dl_url),
                project_name: Some(mr_title),
                version_number: (!mr_ver.is_empty()).then_some(mr_ver),
                source: "modrinth".to_string(),
                page_url: Some(mr_page),
                matched: true,
            });
            continue;
        }

        let effective_loader = match (filter_kind, filter_mc) {
            (Some(k), Some(m)) => Some(LoaderInfo { kind: k, mc_version: m.to_string(), loader_version: None }),
            _ => manifest.loader.clone(),
        };
        let (filtered_url, _) = resolve_manual_urls(
            None,
            mod_meta.mod_id.as_deref(),
            mod_meta.name.as_deref(),
            file_name,
            effective_loader.as_ref(),
        );

        manifest.mods.push(ModEntry {
            file_name: file_name.clone(),
            target_dir: target_dir.clone(),
            sha512: sha512.clone(),
            sha1: None,
            download_url: None,
            project_name: mod_meta.name,
            version_number: None,
            source: "unknown".to_string(),
            page_url: filtered_url,
            matched: false,
        });
    }

    // ═══ 自動保存: ゲームディレクトリに manifest を書き出す ═══
    save_generated_manifest(&app, game_dir, &manifest).await;

    emit_progress(&app, "done", "マニフェスト生成完了", 1.0);
    Ok(manifest)
}


// ── コマンド: 同期差分のチェック ──────────────────────────

#[tauri::command]
async fn check_sync_diff(app: AppHandle, game_path: String, manifest_json: String, skip_r2: bool) -> Result<Vec<DiffEntry>, String> {
    let game_dir = Path::new(&game_path);
    if !game_dir.exists() || !game_dir.is_dir() {
        return Err(format!("指定されたゲームディレクトリが無効です: {}", game_path));
    }

    let mut manifest_v2: ManifestV2 = ManifestV2::parse(&manifest_json)?;
    if manifest_v2.mods.is_empty() {
        if manifest_v2.loader.is_some() { emit_progress(&app, "done", "MODなし (ローダーはワンクリック同期で導入できます)。", 1.0); return Ok(Vec::new()); }
        return Err("マニフェストが空です。".into());
    }

    let missing_url_count = manifest_v2.mods.iter().filter(|e| e.download_url.is_none() && e.source != "local").count();
    if missing_url_count > 0 {
        emit_progress(&app, "querying", &format!("🔍 手動DL対象 {} 件を Modrinth 公式API で自動DL検索中...", missing_url_count), 0.08);
        let rescued = rescue_manifest_mods_via_modrinth(&mut manifest_v2, None).await;
        for (title, fname) in &rescued {
            emit_progress(&app, "querying", &format!("✨ 自動DLへ昇格 (Modrinth): {} ({})", title, fname), 0.12);
        }
    }

    let manifest = &manifest_v2.mods;
    emit_progress(&app, "scanning", "ローカル差分をチェック中...", 0.15);
    let mut diff_results = Vec::new();
    let total = manifest.len();

    for (i, entry) in manifest.iter().enumerate() {
        emit_progress(&app, "scanning", &format!("検証: {} ({}/{})", entry.file_name, i+1, total), 0.15 + (0.85 * (i as f64 / total as f64)));

        let Some(target_path) = launcher::pipeline::target_path(game_dir, &entry.target_dir, &entry.file_name) else {
            emit_progress(&app, "warning", &format!("不正な配置先をスキップ: {}", entry.file_name), 0.15 + (0.85 * (i as f64 / total as f64)));
            diff_results.push(DiffEntry { file_name: entry.file_name.clone(), target_dir: entry.target_dir.clone(), action: "skip".into(), url: None, page_url: None, search_url: None, source: entry.source.clone(), sha512: Some(entry.sha512.clone()), sha1: entry.sha1.clone(), project_name: entry.project_name.clone(), mc_version: None, loader_kind: None });
            continue;
        };
        let mut needs_download = true;
        if target_path.exists() {
            if launcher::pipeline::entry_hash_matches(&target_path, entry).await { needs_download = false; }
        }

        let resolved_url = entry.download_url.clone();
        let (resolved_page, resolved_search) = if resolved_url.is_none() {
            resolve_manual_urls(
                entry.page_url.as_deref(),
                None,
                entry.project_name.as_deref(),
                &entry.file_name,
                manifest_v2.loader.as_ref(),
            )
        } else {
            (entry.page_url.clone(), None)
        };

        let action;
        if !needs_download {
            action = "up_to_date".to_string();
        } else if let Some(url) = &resolved_url {
            let is_official = manifest::is_official_mod_url(url);
            if skip_r2 && !is_official {
                action = "skip".to_string();
            } else {
                action = "download".to_string();
            }
        } else if resolved_page.is_some() {
            action = "manual".to_string();
        } else {
            action = "skip".to_string();
        }

        diff_results.push(DiffEntry {
            file_name: entry.file_name.clone(),
            target_dir: entry.target_dir.clone(),
            action,
            url: resolved_url,
            page_url: resolved_page,
            search_url: resolved_search,
            source: entry.source.clone(),
            sha512: Some(entry.sha512.clone()),
            sha1: entry.sha1.clone(),
            project_name: entry.project_name.clone(),
            mc_version: manifest_v2.loader.as_ref().map(|l| l.mc_version.clone()),
            loader_kind: manifest_v2.loader.as_ref().map(|l| l.kind.as_str().to_string()),
        });
    }

    emit_progress(&app, "done", "差分チェック完了", 1.0);
    Ok(diff_results)
}


// ── コマンド: ダウンロード実行 ──────────────────────────

#[tauri::command]
async fn execute_download(app: AppHandle, game_path: String, targets_json: String) -> Result<(), String> {
    let game_dir = Path::new(&game_path);
    let targets: Vec<DownloadTarget> = serde_json::from_str(&targets_json)
        .map_err(|e| format!("ダウンロードリスト解析失敗: {}", e))?;

    let dl_count = targets.len();
    if dl_count == 0 {
        emit_progress(&app, "done", "ダウンロード対象なし。", 1.0);
        return Ok(());
    }

    let client = reqwest::Client::builder().user_agent("modlinker/0.3.0").build().unwrap();

    for (i, target) in targets.iter().enumerate() {
        let progress = i as f64 / dl_count as f64;
        emit_progress(&app, "running", &format!("DL ({}/{}): {}", i+1, dl_count, target.file_name), progress);

        let target_path = launcher::pipeline::target_path(game_dir, &target.target_dir, &target.file_name)
            .ok_or_else(|| format!("不正な配置先: {}/{}", target.target_dir, target.file_name))?;
        if let Some(parent) = target_path.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(|e| format!("フォルダ作成失敗: {}", e))?;
        }

        let mut res = client.get(&target.url).send().await.map_err(|e| e.to_string())?;
        if !res.status().is_success() {
            emit_progress(&app, "error", &format!("✘ DL失敗 (HTTP {}): {}", res.status(), target.file_name), progress);
            continue;
        }

        let mut file = tokio::fs::File::create(target_path).await.map_err(|e| e.to_string())?;
        while let Some(chunk) = res.chunk().await.map_err(|e| e.to_string())? {
            file.write_all(&chunk).await.map_err(|e| e.to_string())?;
        }
    }

    emit_progress(&app, "done", &format!("完了! {} 個ダウンロード。", dl_count), 1.0);
    Ok(())
}

// ── コマンド: ファイル保存 ────────────────────────────────

#[tauri::command]
async fn save_manifest_to_file(path: String, content: String) -> Result<(), String> {
    tokio::fs::write(&path, content)
        .await
        .map_err(|e| format!("保存失敗: {}", e))
}

// ── コマンド: R2 自動アップロード ────────────────────────

#[tauri::command]
async fn upload_to_r2(
    app: AppHandle,
    file_path: String,
) -> Result<String, String> {
    emit_progress(&app, "upload", &format!("R2にアップロード準備中..."), 0.0);

    let path = Path::new(&file_path);
    if !path.exists() {
        return Err("ファイルが存在しません".into());
    }

    use tauri::Manager;
    let config_dir = app.path().app_config_dir()
        .map_err(|e| format!("設定ディレクトリ取得エラー: {}", e))?;
    let r2_config_path = config_dir.join("r2_config.json");
    if !r2_config_path.exists() {
        return Err("R2設定が見つかりません。設定画面からR2情報を保存してください。".into());
    }
    let r2_data = tokio::fs::read_to_string(&r2_config_path).await
        .map_err(|e| format!("R2設定読み込みエラー: {}", e))?;
    let r2_config: R2Config = serde_json::from_str(&r2_data)
        .map_err(|e| format!("R2設定パースエラー: {}", e))?;

    let file_ext = path.extension().and_then(|e| e.to_str()).unwrap_or("jar");
    let original_name = path.file_stem().and_then(|s| s.to_str()).unwrap_or("mod");
    let object_key = format!("{}-{}.{}", original_name, Uuid::new_v4(), file_ext);

    let endpoint_url = format!("https://{}.r2.cloudflarestorage.com", r2_config.account_id);
    
    let credentials = Credentials::new(
        r2_config.access_key,
        r2_config.secret_key,
        None,
        None,
        "modlinker",
    );

    let config = S3ConfigBuilder::new()
        .credentials_provider(credentials)
        .region(Region::new("auto"))
        .endpoint_url(endpoint_url)
        .build();

    let client = Client::from_conf(config);

    emit_progress(&app, "upload", &format!("{} をアップロード中...", original_name), 0.5);

    let body = ByteStream::from_path(&path).await.map_err(|e| format!("ファイル読み込みエラー: {}", e))?;

    client
        .put_object()
        .bucket(&r2_config.bucket)
        .key(&object_key)
        .body(body)
        .send()
        .await
        .map_err(|e| format!("R2アップロードエラー: {:?}", e))?;

    let base = r2_config.public_url.trim_end_matches('/');
    let public_url = format!("{}/{}", base, object_key);

    emit_progress(&app, "upload", &format!("アップロード完了"), 1.0);
    Ok(public_url)
}

// ── コマンド: R2 設定管理 (セキュア保存) ─────────────────

#[derive(Clone, Serialize, Deserialize)]
struct R2Config {
    account_id: String,
    bucket: String,
    access_key: String,
    secret_key: String,
    public_url: String,
}

fn get_r2_config_path(app: &AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let config_dir = app.path().app_config_dir()
        .map_err(|e| format!("設定ディレクトリ取得エラー: {}", e))?;
    std::fs::create_dir_all(&config_dir)
        .map_err(|e| format!("ディレクトリ作成エラー: {}", e))?;
    Ok(config_dir.join("r2_config.json"))
}

#[tauri::command]
async fn save_r2_config(app: AppHandle, config: R2Config) -> Result<(), String> {
    let path = get_r2_config_path(&app)?;
    let json = serde_json::to_string_pretty(&config)
        .map_err(|e| format!("JSON変換エラー: {}", e))?;
    tokio::fs::write(&path, json).await
        .map_err(|e| format!("設定保存エラー: {}", e))
}

#[tauri::command]
async fn load_r2_config(app: AppHandle) -> Result<Option<R2Config>, String> {
    let path = get_r2_config_path(&app)?;
    if !path.exists() {
        return Ok(None);
    }
    let data = tokio::fs::read_to_string(&path).await
        .map_err(|e| format!("設定読み込みエラー: {}", e))?;
    let config: R2Config = serde_json::from_str(&data)
        .map_err(|e| format!("JSON解析エラー: {}", e))?;
    Ok(Some(config))
}

#[tauri::command]
async fn clear_r2_config(app: AppHandle) -> Result<(), String> {
    let path = get_r2_config_path(&app)?;
    if path.exists() {
        tokio::fs::remove_file(&path).await
            .map_err(|e| format!("設定削除エラー: {}", e))?;
    }
    Ok(())
}

#[tauri::command]
async fn read_file_content(path: String) -> Result<String, String> {
    tokio::fs::read_to_string(&path)
        .await
        .map_err(|e| format!("ファイル読み込みエラー: {}", e))
}

#[tauri::command]
fn open_browser(app: AppHandle, url: String, new_window: Option<bool>) -> Result<(), String> {
    open_browser_urls(app, vec![url], new_window)
}

#[tauri::command]
fn open_browser_urls(app: AppHandle, urls: Vec<String>, new_window: Option<bool>) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let valid_urls: Vec<String> = urls
        .into_iter()
        .filter(|u| !u.trim().is_empty())
        .map(|u| browser_paths::validate_http_url(&u))
        .collect::<Result<Vec<_>, _>>()?;
    if valid_urls.is_empty() {
        return Ok(());
    }
    if new_window.unwrap_or(true) && browser_paths::try_open_in_new_window(&valid_urls) {
        return Ok(());
    }
    for u in valid_urls {
        app.opener().open_url(u, None::<&str>).map_err(|e| e.to_string())?;
    }
    Ok(())
}

// ═══════════════════════════════════════════════════════════
//  v2.0.0 – 公式ランチャー完全連携 & スマート自動回収 コマンド群
// ═══════════════════════════════════════════════════════════

/// マニフェストからローダー情報 + チューニング + 手動DLターゲットを抽出 (UI表示用)
#[tauri::command]
fn detect_manifest_info(manifest_json: String) -> Result<serde_json::Value, String> {
    let m = ManifestV2::parse(&manifest_json)?;
    let manual_targets: Vec<launcher::pipeline::ManualTargetInfo> = m
        .mods
        .iter()
        .filter(|e| e.download_url.is_none() && e.source != "local")
        .map(|e| build_manual_target_info(e, m.loader.as_ref()))
        .collect();
    let recommended_java = m.loader.as_ref().map(|l| launcher::installer::recommended_java_for_mc(&l.mc_version));
    Ok(serde_json::json!({
        "format_version": m.format_version,
        "loader": m.loader,
        "tuning": m.tuning.as_ref().map(JvmTuning::sanitized),
        "recommended_java": recommended_java,
        "mod_count": m.mods.len(),
        "manual_targets": manual_targets,
    }))
}

/// MinecraftLauncher 起動チェック (UIで事前警告を表示するため)
#[tauri::command]
fn check_launcher_running_cmd() -> launcher::profiles::LauncherProcCheck {
    launcher::profiles::check_launcher_running()
}

/// Java ランタイム探索 (内蔵ランタイム優先)
#[tauri::command]
async fn resolve_java(required_major: Option<u8>) -> Result<Option<launcher::java::JavaRuntime>, String> {
    let major = required_major.unwrap_or(21);
    Ok(match launcher::installer::find_java_runtime(major).await {
        Some(rt) => Some(rt),
        None => launcher::installer::find_best_java().await,
    })
}

/// 型安全 JVM プラン生成 (UIの即時プレビュー用)
/// ※ 生のJVM引数文字列は受け取らない — JvmTuning 構造体のみ
#[tauri::command]
fn plan_jvm_args(
    tuning_json: Option<serde_json::Value>,
    zgc_enabled: bool,
    java_major: Option<u8>,
) -> Result<JvmPlan, String> {
    let tuning: crate::manifest::JvmTuning = match tuning_json {
        Some(v) => serde_json::from_value(v).map_err(|e| format!("tuning の解析失敗: {}", e))?,
        None => Default::default(),
    };
    let tuning = tuning.sanitized();
    let major = java_major.unwrap_or(tuning.recommended_java);
    Ok(jvm::build_jvm_plan(&tuning, major, zgc_enabled, jvm::physical_ram_mb()))
}

/// 起動失敗時の自動フォールバック: G1GC 版プランを再生成 (公式 Java 遷移導線)
#[tauri::command]
fn plan_jvm_fallback(
    tuning_json: Option<serde_json::Value>,
    java_major: Option<u8>,
) -> Result<JvmPlan, String> {
    let tuning: crate::manifest::JvmTuning = match tuning_json {
        Some(v) => serde_json::from_value(v).map_err(|e| format!("tuning の解析失敗: {}", e))?,
        None => Default::default(),
    };
    let tuning = tuning.sanitized();
    let major = java_major.unwrap_or(tuning.recommended_java);
    Ok(jvm::fallback_g1_plan(&tuning, major, jvm::physical_ram_mb()))
}

#[tauri::command]
fn recommended_java_for_mc_cmd(mc_version: String) -> Result<u8, String> {
    if !ManifestV2::validate_mc_version(&mc_version) { return Err(format!("不正な Minecraft バージョン形式: {}", mc_version)); }
    Ok(launcher::installer::recommended_java_for_mc(&mc_version))
}

/// ローダーバージョン事前解決 (UI表示用)
#[tauri::command]
async fn resolve_loader_version(
    loader: LoaderInfo,
) -> Result<String, String> {
    launcher::installer::resolve_loader_versions(&loader).await
}

/// 【ワンクリック同期】並行パイプライン実行 (ローダー導入 ∥ MODダウンロード → 原子的合体 → プロファイル追記)
#[tauri::command]
async fn run_launcher_sync(
    app: AppHandle,
    game_path: String,
    manifest_json: String,
    options: LauncherSyncOptions,
) -> Result<launcher::pipeline::SyncSummary, String> {
    // ローダー導入と launcher_profiles.json 追記は常に公式ランチャーの .minecraft を使用する
    // (隔離プロファイルフォルダが誤って渡されても公式ランチャー側へ正しく登録する)
    let official_root = launcher::paths::official_game_root()?;
    let game_root = launcher::profiles::resolve_official_game_root(Some(&game_path), &official_root);
    if game_root.exists() && !game_root.is_dir() { return Err(format!("指定されたゲームディレクトリが無効です: {}", game_root.display())); }
    launcher::paths::ensure_game_root(&game_root)?;
    let mut manifest = if manifest_json.trim().is_empty() && options.loader_override.is_some() { ManifestV2 { format_version: 2, ..Default::default() } } else { ManifestV2::parse(&manifest_json)? };
    let missing_count = manifest.mods.iter().filter(|e| e.download_url.is_none() && e.source != "local").count();
    let mut rescued_count = 0usize;
    if missing_count > 0 {
        let _ = app.emit("launcher-sync-progress", launcher::pipeline::PipelineEvent {
            phase: "mods".into(),
            message: format!("🔍 手動DL対象 {} 件を Modrinth 公式API で自動DL検索中...", missing_count),
            progress: 0.04,
        });
        let rescued = rescue_manifest_mods_via_modrinth(&mut manifest, options.loader_override.as_ref()).await;
        rescued_count = rescued.len();
        for (title, fname) in &rescued {
            let _ = app.emit("launcher-sync-progress", launcher::pipeline::PipelineEvent {
                phase: "mods".into(),
                message: format!("✨ 自動DLへ昇格 (Modrinth): {} ({})", title, fname),
                progress: 0.06,
            });
        }
    }
    let mut summary = launcher::pipeline::run_launcher_sync(app, game_root, manifest, options).await?;
    summary.rescued_modrinth = rescued_count;
    Ok(summary)
}

/// OS (PC) の表示言語・ロケールタグを取得する (例: "ja-JP", "en-US")
#[cfg(target_os = "windows")]
pub(crate) fn system_locale_tag() -> Option<String> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetUserPreferredUILanguages(
            dw_flags: u32,
            pul_num_languages: *mut u32,
            pwsz_languages_buffer: *mut u16,
            pcch_languages_buffer: *mut u32,
        ) -> i32;
        fn GetUserDefaultLocaleName(lp_locale_name: *mut u16, cch_locale_name: i32) -> i32;
    }

    const MUI_LANGUAGE_NAME: u32 = 0x8;
    let mut num_langs: u32 = 0;
    let mut buf_len: u32 = 0;
    unsafe {
        if GetUserPreferredUILanguages(
            MUI_LANGUAGE_NAME,
            &mut num_langs,
            std::ptr::null_mut(),
            &mut buf_len,
        ) != 0
            && buf_len > 1
        {
            let mut buf = vec![0u16; buf_len as usize];
            if GetUserPreferredUILanguages(
                MUI_LANGUAGE_NAME,
                &mut num_langs,
                buf.as_mut_ptr(),
                &mut buf_len,
            ) != 0
            {
                let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
                let tag = String::from_utf16_lossy(&buf[..end]).trim().to_string();
                if !tag.is_empty() {
                    return Some(tag);
                }
            }
        }
        let mut locale_buf = [0u16; 85];
        let written = GetUserDefaultLocaleName(locale_buf.as_mut_ptr(), locale_buf.len() as i32);
        if written > 1 {
            let tag = String::from_utf16_lossy(&locale_buf[..(written as usize - 1)])
                .trim()
                .to_string();
            if !tag.is_empty() {
                return Some(tag);
            }
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
pub(crate) fn system_locale_tag() -> Option<String> {
    for key in ["LC_ALL", "LC_MESSAGES", "LANG"] {
        if let Ok(val) = std::env::var(key) {
            let cleaned = val
                .split('.')
                .next()
                .unwrap_or("")
                .split('@')
                .next()
                .unwrap_or("")
                .trim()
                .replace('_', "-");
            if !cleaned.is_empty() && !cleaned.eq_ignore_ascii_case("C") && !cleaned.eq_ignore_ascii_case("POSIX") {
                return Some(cleaned);
            }
        }
    }
    None
}

#[tauri::command]
fn get_system_locale() -> Option<String> {
    system_locale_tag()
}

/// UI が使う既定パス。公式ランチャーのデータと ModLinker 管理の起動構成は分離する。
#[tauri::command]
fn launcher_paths() -> Result<serde_json::Value, String> {
    let game = launcher::paths::official_game_root()?;
    let profiles = launcher::paths::ensure_default_profiles_root()?;
    Ok(serde_json::json!({"game_root": game.to_string_lossy(), "profiles_root": profiles.to_string_lossy(), "official_exists": game.is_dir()}))
}

#[tauri::command]
fn list_managed_profiles(profiles_root: Option<String>) -> Result<Vec<launcher::profiles::ManagedProfile>, String> {
    let root = profiles_root.filter(|s| !s.trim().is_empty()).map(PathBuf::from).unwrap_or(launcher::paths::ensure_default_profiles_root()?);
    Ok(launcher::profiles::list_managed_profiles(&root))
}

fn find_managed_profile(game_dir: &str, profiles_root: Option<String>) -> Result<launcher::profiles::ManagedProfile, String> {
    let root = profiles_root.filter(|s| !s.trim().is_empty()).map(PathBuf::from).unwrap_or(launcher::paths::ensure_default_profiles_root()?);
    let target = Path::new(game_dir);
    launcher::profiles::list_managed_profiles(&root).into_iter().find(|p| Path::new(&p.game_dir) == target || std::fs::canonicalize(&p.game_dir).ok().zip(std::fs::canonicalize(target).ok()).is_some_and(|(a,b)| a == b)).ok_or_else(|| "管理対象の起動構成が見つかりません。".to_string())
}

#[tauri::command]
fn register_profile_cmd(game_dir: String, profiles_root: Option<String>) -> Result<String, String> {
    let mut profile = find_managed_profile(&game_dir, profiles_root)?;
    launcher::profiles::register_managed_profile(&mut profile)
}

/// 作成済みの起動構成のメモリ割当・ZGC設定を型安全に再計算して即反映
#[tauri::command]
fn update_profile_jvm_cmd(
    game_dir: String,
    profiles_root: Option<String>,
    memory_mb: u32,
    zgc_enabled: bool,
) -> Result<serde_json::Value, String> {
    let mut profile = find_managed_profile(&game_dir, profiles_root)?;
    let rec_java = profile
        .tuning
        .as_ref()
        .map(|t| t.recommended_java)
        .or_else(|| profile.loader.as_ref().map(|l| launcher::installer::recommended_java_for_mc(&l.mc_version)))
        .unwrap_or(21);
    let mut tuning = profile.tuning.clone().unwrap_or_default();
    tuning.recommended_java = rec_java;
    tuning.memory_mb = memory_mb;
    let tuning = tuning.sanitized();

    let plan = jvm::build_jvm_plan(&tuning, tuning.recommended_java, zgc_enabled, jvm::physical_ram_mb());
    profile.tuning = Some(tuning);
    profile.zgc_enabled = zgc_enabled;
    profile.java_args = plan.args.join(" ");

    let mut pending = false;
    if launcher::profiles::check_launcher_running().running {
        profile.official_registered = false;
        launcher::profiles::save_managed_profile(&profile)?;
        pending = true;
    } else {
        match launcher::profiles::register_managed_profile(&mut profile) {
            Ok(_) => {}
            Err(_) => {
                profile.official_registered = false;
                launcher::profiles::save_managed_profile(&profile)?;
                pending = true;
            }
        }
    }

    Ok(serde_json::json!({
        "name": profile.name,
        "memory_mb": plan.memory_mb,
        "gc_applied": plan.gc_applied,
        "java_args": profile.java_args,
        "pending": pending
    }))
}

#[tauri::command]
fn open_official_launcher_cmd(game_path: Option<String>) -> Result<(), String> {
    launcher::paths::open_official_launcher(game_path.filter(|s| !s.trim().is_empty()).as_deref().map(Path::new))
}

#[tauri::command]
fn launch_profile_cmd(game_dir: String, profiles_root: Option<String>) -> Result<serde_json::Value, String> {
    let mut profile = find_managed_profile(&game_dir, profiles_root)?;
    let mut pending = !profile.official_registered;
    if pending && !launcher::profiles::check_launcher_running().running {
        if launcher::profiles::register_managed_profile(&mut profile).is_ok() { pending = false; }
    }
    if !launcher::profiles::check_launcher_running().running && !pending {
        let _ = launcher::profiles::mark_profile_used(Path::new(&profile.game_root), &profile.key);
    }
    launcher::paths::open_official_launcher(Some(Path::new(&profile.game_root)))?;
    Ok(serde_json::json!({"name": profile.name, "pending": pending}))
}

#[tauri::command]
fn open_profile_folder_cmd(game_dir: String, profiles_root: Option<String>) -> Result<(), String> {
    let profile = find_managed_profile(&game_dir, profiles_root)?;
    launcher::paths::open_folder(Path::new(&profile.game_dir))
}

#[tauri::command]
async fn import_pack_file(app: AppHandle, path: String, cf_api_key: Option<String>) -> Result<launcher::packs::ImportedPack, String> {
    launcher::packs::import_pack(&app, Path::new(&path), cf_api_key.as_deref()).await
}

/// ダウンロードフォルダ解決 (設定 > ブラウザPreferences > OS標準)
#[tauri::command]
fn resolve_download_dir_cmd(preferred: Option<String>) -> browser_paths::ResolvedDownloadDir {
    browser_paths::resolve_download_dir(preferred)
}

/// 【自動回収】監視開始 (待機モーダルが開いている間のみ)
#[tauri::command]
fn start_download_watcher(
    app: AppHandle,
    targets_json: String,
    watch_dir: Option<String>,
    dest_root: String,
    manager: tauri::State<'_, watcher::WatcherManager>,
) -> Result<serde_json::Value, String> {
    let targets: Vec<WatchTarget> = serde_json::from_str(&targets_json)
        .map_err(|e| format!("監視対象の解析失敗: {}", e))?;
    if targets.is_empty() {
        return Err("監視対象MODがありません。".into());
    }

    let dir = match watch_dir.filter(|s| !s.trim().is_empty()) {
        Some(d) => PathBuf::from(d),
        None => {
            // ブラウザ Preferences → OS標準 Downloads の順で自動特定
            let resolved = browser_paths::resolve_download_dir(None);
            PathBuf::from(resolved.path)
        }
    };

    let session_id = format!("watch-{}", uuid::Uuid::new_v4().simple());
    let dir_str = dir.to_string_lossy().to_string();
    watcher::start_watcher(app, session_id.clone(), targets, dir, PathBuf::from(dest_root), manager.inner())?;

    Ok(serde_json::json!({
        "session_id": session_id,
        "watch_dir": dir_str,
    }))
}

/// 【自動回収】監視停止・破棄 (キャンセル時。常時監視は絶対禁止)
#[tauri::command]
fn stop_download_watcher(
    session_id: String,
    manager: tauri::State<'_, watcher::WatcherManager>,
) -> Result<(), String> {
    watcher::stop_watcher(&session_id, manager.inner())
}

/// 【フォールバック】ワンショット一括ハッシュ照合スキャン
#[tauri::command]
async fn scan_download_dir_once(
    targets_json: String,
    watch_dir: Option<String>,
    dest_root: String,
) -> Result<watcher::ScanResult, String> {
    let targets: Vec<WatchTarget> = serde_json::from_str(&targets_json)
        .map_err(|e| format!("監視対象の解析失敗: {}", e))?;
    let dir = match watch_dir.filter(|s| !s.trim().is_empty()) {
        Some(d) => PathBuf::from(d),
        None => {
            let resolved = browser_paths::resolve_download_dir(None);
            PathBuf::from(resolved.path)
        }
    };
    watcher::scan_once(dir, PathBuf::from(dest_root), targets).await
}

/// 【フォールバック】ファイル直接選択 / ドラッグ&ドロップで配置 (複数一括)
#[tauri::command]
async fn place_files_from_paths(
    paths: Vec<String>,
    targets_json: String,
    dest_root: String,
) -> Result<watcher::PlaceResult, String> {
    let targets: Vec<WatchTarget> = serde_json::from_str(&targets_json)
        .map_err(|e| format!("監視対象の解析失敗: {}", e))?;
    let path_bufs: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    watcher::place_files(path_bufs, targets, PathBuf::from(dest_root)).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn manual_search_is_curseforge_filtered_and_url_encoded() {
        assert_eq!(
            manual_search_url_with_filter("JourneyMap", Some(LoaderKind::Fabric), Some("1.21.1")),
            "https://www.curseforge.com/minecraft/search?page=1&pageSize=20&sortBy=relevancy&class=mc-mods&search=JourneyMap&version=1.21.1&gameVersionTypeId=4"
        );
        assert_eq!(
            manual_search_url_with_filter("A&B", Some(LoaderKind::NeoForge), Some("1.21.4")),
            "https://www.curseforge.com/minecraft/search?page=1&pageSize=20&sortBy=relevancy&class=mc-mods&search=A%26B&version=1.21.4&gameVersionTypeId=6"
        );
    }

    #[test]
    fn curseforge_manual_url_prefers_direct_download_then_filtered_files() {
        let loader = LoaderInfo { kind: LoaderKind::Forge, mc_version: "1.20.1".into(), loader_version: None };
        assert_eq!(
            curseforge_manual_url(Some("journeymap"), 32274, Some(10397294), Some(&loader)),
            "https://www.curseforge.com/minecraft/mc-mods/journeymap/download/10397294"
        );
        assert_eq!(
            curseforge_manual_url(None, 32274, Some(10397294), Some(&loader)),
            "https://www.curseforge.com/projects/32274/files/10397294"
        );
        assert_eq!(
            curseforge_manual_url(Some("journeymap"), 32274, None, Some(&loader)),
            "https://www.curseforge.com/minecraft/mc-mods/journeymap/files/all?page=1&pageSize=20&version=1.20.1&gameVersionTypeId=1&showAlphaFiles=hide"
        );
    }

    #[test]
    fn derive_slug_and_resolve_manual_urls_produce_exact_filtered_files_url() {
        let loader = LoaderInfo { kind: LoaderKind::Fabric, mc_version: "1.21.8".into(), loader_version: None };
        assert_eq!(derive_slug_from_file_name("journeymap-fabric-1.21.8-6.0.0-beta.52.jar").as_deref(), Some("journeymap"));
        assert_eq!(derive_slug_from_file_name("shulkerboxtooltip-fabric-5.2.12+1.21.8.jar").as_deref(), Some("shulkerboxtooltip"));
        assert_eq!(derive_slug_from_file_name("cloth-config-15.0.140-fabric.jar").as_deref(), Some("cloth-config"));
        assert_eq!(derive_slug_from_file_name("Xaeros_Minimap_24.6.1_Fabric_1.21.jar").as_deref(), Some("xaeros-minimap"));
        assert_eq!(derive_slug_from_file_name("fabric-api-0.130.0+1.21.8.jar").as_deref(), Some("fabric-api"));

        let (page, search) = resolve_manual_urls(
            Some("https://www.google.com/search?q=site:curseforge.com/minecraft/mc-mods+%22Journeymap%22"),
            None,
            None,
            "journeymap-fabric-1.21.8-6.0.0-beta.52.jar",
            Some(&loader),
        );
        assert_eq!(
            page.as_deref(),
            Some("https://www.curseforge.com/minecraft/mc-mods/journeymap/files/all?page=1&pageSize=20&version=1.21.8&gameVersionTypeId=4&showAlphaFiles=hide")
        );
        assert_eq!(
            search.as_deref(),
            Some("https://www.curseforge.com/minecraft/search?page=1&pageSize=20&sortBy=relevancy&class=mc-mods&search=Journeymap&version=1.21.8&gameVersionTypeId=4")
        );
    }

    #[test]
    fn upgrade_manual_page_url_upgrades_legacy_google_and_root_links() {
        let loader = LoaderInfo { kind: LoaderKind::Fabric, mc_version: "1.21.1".into(), loader_version: None };
        assert_eq!(
            upgrade_manual_page_url("https://www.google.com/search?q=site:curseforge.com/minecraft/mc-mods+%22JourneyMap%22", Some(&loader)),
            "https://www.curseforge.com/minecraft/mc-mods/journeymap/files/all?page=1&pageSize=20&version=1.21.1&gameVersionTypeId=4&showAlphaFiles=hide"
        );
        assert_eq!(
            upgrade_manual_page_url("https://www.curseforge.com/minecraft/mc-mods/journeymap", Some(&loader)),
            "https://www.curseforge.com/minecraft/mc-mods/journeymap/files/all?page=1&pageSize=20&version=1.21.1&gameVersionTypeId=4&showAlphaFiles=hide"
        );
        assert_eq!(
            upgrade_manual_page_url("https://www.curseforge.com/minecraft/mc-mods/journeymap/download/10397294", Some(&loader)),
            "https://www.curseforge.com/minecraft/mc-mods/journeymap/download/10397294"
        );
    }

    #[tokio::test]
    #[ignore]
    async fn live_rescue_modrinth_resolves_journeymap_and_shulkerboxtooltip() {
        let mut manifest = ManifestV2 {
            format_version: 2,
            loader: Some(LoaderInfo {
                kind: LoaderKind::Fabric,
                mc_version: "1.21.8".into(),
                loader_version: Some("0.19.3".into()),
            }),
            mods: vec![
                ModEntry {
                    file_name: "journeymap-fabric-1.21.8-6.0.0-beta.52.jar".into(),
                    target_dir: "mods".into(),
                    sha512: String::new(),
                    sha1: None,
                    download_url: None,
                    project_name: None,
                    version_number: None,
                    source: "unknown".into(),
                    page_url: Some("https://www.google.com/search?q=site:curseforge.com/minecraft/mc-mods+%22Journeymap%22".into()),
                    matched: false,
                },
                ModEntry {
                    file_name: "shulkerboxtooltip-fabric-5.2.12+1.21.8.jar".into(),
                    target_dir: "mods".into(),
                    sha512: String::new(),
                    sha1: None,
                    download_url: None,
                    project_name: None,
                    version_number: None,
                    source: "unknown".into(),
                    page_url: Some("https://www.google.com/search?q=site:curseforge.com/minecraft/mc-mods+%22Shulker+Box+Tooltip%22".into()),
                    matched: false,
                },
            ],
            ..Default::default()
        };
        let rescued = rescue_manifest_mods_via_modrinth(&mut manifest, None).await;
        println!("RESCUED: {:?}", rescued);
        for m in &manifest.mods {
            println!("MOD: {} -> source={} url={:?}", m.file_name, m.source, m.download_url);
        }
        assert_eq!(rescued.len(), 2);
        assert!(manifest.mods.iter().all(|m| m.source == "modrinth" && m.download_url.as_deref().is_some_and(|u| u.starts_with("https://cdn.modrinth.com/"))));
    }
}

// ── エントリポイント ─────────────────────────────────────

#[cfg(target_os = "windows")]
fn apply_windows_rounded_corners(app: &tauri::App) {
    use std::ffi::c_void;
    use tauri::Manager;

    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: *mut c_void,
            dw_attribute: u32,
            pv_attribute: *const c_void,
            cb_attribute: u32,
        ) -> i32;
    }

    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_ROUND: u32 = 2;

    if let Some(win) = app.get_webview_window("main") {
        if let Ok(hwnd) = win.hwnd() {
            let pref = DWMWCP_ROUND;
            unsafe {
                let _ = DwmSetWindowAttribute(
                    hwnd.0 as *mut c_void,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    (&pref as *const u32).cast::<c_void>(),
                    std::mem::size_of::<u32>() as u32,
                );
            }
        }
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            use tauri::Manager;
            if let Some(win) = app.get_webview_window("main") {
                if let Some(icon) = app.default_window_icon() {
                    let _ = win.set_icon(icon.clone());
                }
            }
            #[cfg(target_os = "windows")]
            apply_windows_rounded_corners(app);
            Ok(())
        })
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(watcher::WatcherManager::new())
        .invoke_handler(tauri::generate_handler![
            sync_mods,
            check_sync_diff,
            execute_download,
            save_manifest_to_file,
            upload_to_r2,
            save_r2_config,
            load_r2_config,
            clear_r2_config,
            read_file_content,
            open_browser,
            open_browser_urls,
            // ── v2.0.0 ──
            get_system_locale,
            detect_manifest_info,
            check_launcher_running_cmd,
            resolve_java,
            plan_jvm_args,
            plan_jvm_fallback,
            recommended_java_for_mc_cmd,
            resolve_loader_version,
            run_launcher_sync,
            launcher_paths,
            list_managed_profiles,
            register_profile_cmd,
            update_profile_jvm_cmd,
            open_official_launcher_cmd,
            launch_profile_cmd,
            open_profile_folder_cmd,
            import_pack_file,
            resolve_download_dir_cmd,
            start_download_watcher,
            stop_download_watcher,
            scan_download_dir_once,
            place_files_from_paths
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
