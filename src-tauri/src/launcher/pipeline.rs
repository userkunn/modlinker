// ═══════════════════════════════════════════════════════════
//  ModLinker v2 – 並行処理パイプライン (Task Parallelism)
//
//  ■ 設計 (要件 1-B)
//   「MODローダーのインストール (CPU負荷)」と「MODのダウンロード (回線負荷)」
//   を tokio で非同期並行実行する。
//   同一ドライブ内のステージングフォルダ (.staging/) に隔離して処理し、
//   両方完了した瞬間に std::fs::rename (0.01秒) で本番ディレクトリへ
//   原子的に合体・配置する。
//
//   同一ドライブ内の rename は OS が atomic に実行するため、
//   完成途中の状態がユーザーの mods/ に露出しない。
// ═══════════════════════════════════════════════════════════

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::Emitter;
use tokio::io::AsyncWriteExt;

use crate::manifest::{LoaderInfo, LoaderKind, ManifestV2};
use super::installer::{self, InstalledLoader};
use super::jvm::{self, JvmPlan};

const USER_AGENT: &str = "modlinker/2.0.0";

/// パイプライン進捗イベント
#[derive(Clone, Serialize)]
pub struct PipelineEvent {
    pub phase: String,      // "loader" | "mods" | "merge" | "profile" | "done" | "error"
    pub message: String,
    pub progress: f64,      // 0.0 - 1.0 (全体)
}

/// ワンクリック同期オプション (フロントから。生のJVM引数は含まない)
#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LauncherSyncOptions {
    /// プロファイル名 (例: "FriendServer")
    #[serde(alias = "profile_name")]
    pub profile_name: String,
    /// ZGC 最適化トグル (参加者側UI「🚀 ZGC最適化を有効にする」)
    #[serde(default, alias = "zgc_enabled")]
    pub zgc_enabled: bool,
    /// ローダー情報なしマニフェストの場合に UI が指定したローダー (None可)
    #[serde(default, alias = "loader_override")]
    pub loader_override: Option<LoaderInfo>,
    /// R2等の非公式URLをスキップ
    #[serde(default, alias = "skip_unofficial")]
    pub skip_unofficial: bool,
    /// 受け取り側で選択したメモリ (Noneならマニフェストの推奨値を使用)
    #[serde(default, alias = "memory_mb")]
    pub memory_mb: Option<u32>,
    /// 起動構成の保存先 (既定: ユーザーホーム/minecraft)
    #[serde(default, alias = "profiles_root")]
    pub profiles_root: Option<String>,
    #[serde(default, alias = "pack_staging_id")]
    pub pack_staging_id: Option<String>,
    #[serde(default)]
    pub source: Option<String>,
    /// ModLinker の表示言語コード (例: "ja", "en", "zh-CN")。新規起動構成の options.txt に初期反映する
    #[serde(default)]
    pub locale: Option<String>,
}

/// 同期後に残った手動DL対象 (Modrinth自動救済後にまだ未解決のものだけ)
#[derive(Clone, Serialize, Deserialize, Debug)]
pub struct ManualTargetInfo {
    pub file_name: String,
    pub target_dir: String,
    pub sha512: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha1: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub search_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mc_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loader_kind: Option<String>,
}

/// 同期結果サマリー
#[derive(Serialize, Debug)]
pub struct SyncSummary {
    pub profile_key: String,
    pub profile_name: String,
    pub official_profile_pending: bool,
    pub official_profile_error: Option<String>,
    pub official_profiles_path: String,
    pub profile_game_dir: String,
    pub loader_version_id: Option<String>,
    pub loader_already_installed: bool,
    pub java_executable: Option<String>,
    pub jvm_plan: JvmPlan,
    pub downloaded: usize,
    pub up_to_date: usize,
    pub skipped: usize,
    pub rescued_modrinth: usize,
    pub manual_targets: Vec<ManualTargetInfo>,
    pub failed: Vec<String>,
    pub backup_path: Option<String>,
    pub staging_merged: bool,
}

fn emit(app: &tauri::AppHandle, phase: &str, msg: &str, p: f64) {
    let _ = app.emit("launcher-sync-progress", PipelineEvent {
        phase: phase.to_string(),
        message: msg.to_string(),
        progress: p.clamp(0.0, 1.0),
    });
}

/// staging ディレクトリパス: <game_root>/.staging/
pub fn staging_dir(game_root: &Path) -> PathBuf {
    game_root.join(".staging")
}

/// ローダーインストールとMODダウンロードを並行実行し、staging で合流して
/// 原子的に本番へ配置、最後に launcher_profiles.json にプロファイルを追記する。
pub async fn run_launcher_sync(
    app: tauri::AppHandle,
    game_root: PathBuf,
    manifest: ManifestV2,
    opts: LauncherSyncOptions,
) -> Result<SyncSummary, String> {
    // 公式ランチャーが開いていても MOD 同期は継続する。公式の設定ファイルへの書き込みだけ後回しにする。
    let proc_check = super::profiles::check_launcher_running();
    if proc_check.running { emit(&app, "profile", "公式ランチャーが起動中です。MOD同期は続行し、公式プロファイルの登録だけ後で行えます。", 0.02); }

    let loader = manifest.loader.clone().or_else(|| opts.loader_override.clone());
    if manifest.mods.is_empty() && loader.is_none() {
        return Err("マニフェストにローダー情報もMODもありません。".into());
    }
    if let Some(loader) = &loader { loader.validate()?; }
    let mut tuning = manifest.tuning.clone().unwrap_or_else(|| {
        let mut tuning = crate::manifest::JvmTuning::default();
        if let Some(loader) = &loader { tuning.recommended_java = installer::recommended_java_for_mc(&loader.mc_version); tuning.memory_mb = 8192; }
        tuning
    });
    if let Some(memory) = opts.memory_mb { tuning.memory_mb = memory; }
    let tuning = tuning.sanitized();

    // ── 1. Java 探索 (内蔵ランタイム優先) ──
    emit(&app, "loader", "Java ランタイムを探索中 (公式内蔵Java優先)...", 0.03);
    let required_java = loader
        .as_ref()
        .map(|l| installer::recommended_java_for_mc(&l.mc_version))
        .unwrap_or(tuning.recommended_java);
    let found_java = match installer::find_java_runtime(required_java.max(tuning.recommended_java)).await {
        Some(rt) => Some(rt),
        None => installer::find_best_java().await,
    };
    let needs_installer = loader.as_ref().is_some_and(|l| l.kind != LoaderKind::Vanilla);
    let java_rt = found_java.filter(|rt| !needs_installer || rt.major_version >= required_java);
    let java_exe = java_rt.as_ref().map(|rt| PathBuf::from(&rt.executable));
    let java_major = java_rt.as_ref().map(|r| r.major_version).unwrap_or(required_java);

    // ── 2. プロファイル用 gameDir を事前物理作成 (既存環境を汚さない) ──
    emit(&app, "profile", "プロファイル用ディレクトリを準備中...", 0.06);
    let profiles_root = match opts.profiles_root.as_deref() {
        Some(path) if !path.trim().is_empty() => PathBuf::from(path),
        _ => super::paths::ensure_default_profiles_root()?,
    };
    let profile_game_dir = super::paths::managed_profile_dir(&profiles_root, &opts.profile_name);
    std::fs::create_dir_all(&profile_game_dir).map_err(|e| format!("起動構成フォルダ作成失敗: {}", e))?;
    let merge_target = profile_game_dir.clone();
    if let Some(id) = opts.pack_staging_id.as_deref() {
        let app_c = app.clone(); let id = id.to_string(); let target = merge_target.clone();
        tokio::task::spawn_blocking(move || super::packs::copy_staged(&app_c, &id, &target)).await.map_err(|e| e.to_string())??;
    }
    // 新規起動構成で「Minecraftへようこそ」と言語選択をスキップし、ModLinker の言語を初期適用
    // (既存の options.txt にあるユーザー変更済みの言語・設定は絶対に上書きしない)
    let effective_locale = opts
        .locale
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(crate::system_locale_tag);
    if let Err(e) = seed_minecraft_options(&merge_target, effective_locale.as_deref()) {
        emit(&app, "profile", &format!("⚠ options.txt 初期設定スキップ: {}", e), 0.07);
    }
    // プロファイル内に target_dir 構造を作るのは merge 後。staging は同一ドライブ (game_root 直下)
    let staging = staging_dir(&game_root);
    tokio::fs::remove_dir_all(&staging).await.or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e.to_string()) })?;
    tokio::fs::create_dir_all(&staging).await.map_err(|e| e.to_string())?;

    // ── 3. 並行パイプライン: ローダー(CPU) ∥ MODダウンロード(回線) ──
    emit(&app, "loader", "🚀 並行パイプライン開始: ローダー導入 ∥ MODダウンロード", 0.08);

    let app_l = app.clone();
    let app_m = app.clone();
    let staging_l = staging.clone();
    let staging_m = staging.clone();
    let loader_clone = loader.clone();
    let manifest_clone = manifest.clone();
    let skip_unofficial = opts.skip_unofficial;

    let (loader_result, mods_result) = tokio::join!(
        async {
            match &loader_clone {
                Some(info) => {
                    emit(&app_l, "loader", "🔧 ローダー公式インストーラーをサイレント実行中...", 0.1);
                    let r = installer::install_loader(&app_l, info, java_exe.as_deref(), &game_root, &staging_l).await;
                    emit(&app_l, "loader", if r.is_ok() { "✔ ローダー導入完了" } else { "✘ ローダー導入失敗" }, 0.45);
                    r
                }
                None => {
                    emit(&app_l, "loader", "ローダー指定なし (MOD同期のみ)", 0.45);
                    let _ = &staging_l;
                    Ok(InstalledLoader {
                        version_id: String::new(),
                        already_installed: false,
                    })
                }
            }
        },
        async {
            emit(&app_m, "mods", "⬇ MOD差分ダウンロード開始 (staging に隔離)...", 0.1);
            download_mods_to_staging(&app_m, &manifest_clone, &staging_m, &merge_target, skip_unofficial).await
        }
    );

    let installed = match loader_result {
        Ok(installed) => installed,
        Err(e) => { let _ = tokio::fs::remove_dir_all(&staging).await; return Err(format!("ローダーインストール失敗: {}", e)); }
    };
    let (downloaded, up_to_date, skipped, failed) = match mods_result {
        Ok(result) => result,
        Err(e) => { let _ = tokio::fs::remove_dir_all(&staging).await; return Err(format!("MODダウンロード失敗: {}", e)); }
    };

    // ── 4. staging → 本番へ原子的合体 (std::fs::rename) ──
    emit(&app, "merge", "⚡ staging → 本番ディレクトリへ原子的合体中...", 0.55);
    let merged = match merge_staging(&app, &staging, &game_root, &merge_target, &manifest).await {
        Ok(merged) => merged,
        Err(e) => { let _ = tokio::fs::remove_dir_all(&staging).await; return Err(e); }
    };

    // ── 5. JVM プラン生成 (完全型安全) ──
    emit(&app, "profile", "JVM/ZGC 最適化プランを生成中...", 0.85);
    let ram = jvm::physical_ram_mb();
    let plan = jvm::build_jvm_plan(&tuning, java_major, opts.zgc_enabled, ram);

    // ── 6. launcher_profiles.json 安全追記 ──
    emit(&app, "profile", "launcher_profiles.json にプロファイルを追記中...", 0.9);

    let mut managed = super::profiles::ManagedProfile {
        key: super::profiles::profile_key_for(&opts.profile_name), name: opts.profile_name.clone(),
        game_root: game_root.to_string_lossy().to_string(), game_dir: merge_target.to_string_lossy().to_string(),
        version_id: if installed.version_id.is_empty() { "latest-release".to_string() } else { installed.version_id.clone() },
        loader: loader.clone(), tuning: Some(tuning.clone()), zgc_enabled: opts.zgc_enabled,
        source: opts.source.clone().unwrap_or_else(|| if opts.pack_staging_id.is_some() { "pack" } else { "modlinker" }.to_string()),
        java_executable: java_rt.as_ref().map(|rt| rt.executable.clone()), java_args: plan.args.join(" "), official_registered: false,
    };
    super::profiles::save_managed_profile(&managed)?;
    let proc_check2 = super::profiles::check_launcher_running();
    let mut official_profile_error = None;
    if proc_check2.running {
        official_profile_error = Some(format!("公式ランチャーが起動中です ({}). 終了後に「公式ランチャーに登録」を押してください。", proc_check2.matched_name.unwrap_or_default()));
    } else {
        match tokio::task::spawn_blocking(move || { let result = super::profiles::register_managed_profile(&mut managed); (managed, result) }).await.map_err(|e| e.to_string())? {
            (updated, Ok(_)) => managed = updated,
            (updated, Err(e)) => { managed = updated; official_profile_error = Some(e); },
        }
    }
    let official_profile_pending = !managed.official_registered;
    let profile_key = managed.key.clone();
    if let Some(e) = &official_profile_error { emit(&app, "profile", &format!("⚠ 公式ランチャー登録は保留: {}", e), 0.92); }

    // ── 7. staging 掃除 ──
    let _ = tokio::fs::remove_dir_all(&staging).await;

    let backup_path = super::profiles::profiles_path(&game_root);
    let backup_str = if official_profile_pending { None } else { find_latest_backup(&backup_path) };

    if failed.is_empty() {
        emit(&app, "done", &format!("✅ 完了! プロファイル「{}」で遊べます", opts.profile_name), 1.0);
    } else {
        emit(&app, "done", &format!("⚠ プロファイル「{}」を作成しましたが、{} 個のMODが失敗しました。", opts.profile_name, failed.len()), 1.0);
    }

    // Modrinth自動救済後も未ダウンロード・未配置の手動DL対象だけを抽出
    let mut manual_targets = Vec::new();
    for entry in &manifest.mods {
        if entry.download_url.is_none() && entry.source != "local" {
            let already_local = target_path(&merge_target, &entry.target_dir, &entry.file_name)
                .is_some_and(|p| p.is_file());
            if !already_local {
                manual_targets.push(crate::build_manual_target_info(entry, loader.as_ref()));
            }
        }
    }

    Ok(SyncSummary {
        profile_key,
        profile_name: opts.profile_name.clone(),
        official_profile_pending,
        official_profile_error,
        official_profiles_path: backup_path.to_string_lossy().to_string(),
        profile_game_dir: merge_target.to_string_lossy().to_string(),
        loader_version_id: if installed.version_id.is_empty() { None } else { Some(installed.version_id) },
        loader_already_installed: installed.already_installed,
        java_executable: java_rt.map(|rt| rt.executable),
        jvm_plan: plan,
        downloaded,
        up_to_date,
        skipped,
        rescued_modrinth: 0,
        manual_targets,
        failed,
        backup_path: backup_str,
        staging_merged: merged,
    })
}

/// staging の mods/ 等を本番へ移す。ローダー構造 (versions/, libraries/) も含む。
fn merge_destination<'a>(name: &str, game_root: &'a Path, mods_root: &'a Path, manifest: &ManifestV2) -> Option<&'a Path> {
    if name.starts_with("modlinker-installer") || matches!(name, "launcher_profiles.json" | "launcher_profiles_microsoft_store.json" | "installer.log" | "install.log" | "logs") { return None; }
    if matches!(name, "versions" | "libraries" | "assets") { return Some(game_root); }
    if manifest.mods.iter().any(|m| m.target_dir.split(['/', '\\']).next() == Some(name)) && safe_component(name) { return Some(mods_root); }
    None
}

fn safe_component(s: &str) -> bool {
    if s.is_empty() || s.starts_with('.') || s.ends_with([' ', '.']) || s.contains(['/', '\\', ':', '<', '>', '"', '|', '?', '*']) || s.chars().any(char::is_control) { return false; }
    let stem = s.split('.').next().unwrap_or("").to_ascii_uppercase();
    !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL" | "COM1" | "COM2" | "COM3" | "COM4" | "COM5" | "COM6" | "COM7" | "COM8" | "COM9" | "LPT1" | "LPT2" | "LPT3" | "LPT4" | "LPT5" | "LPT6" | "LPT7" | "LPT8" | "LPT9")
}

pub(crate) fn target_path(root: &Path, target_dir: &str, file_name: &str) -> Option<PathBuf> {
    if !safe_component(file_name) { return None; }
    if matches!(target_dir.split(['/', '\\']).next(), Some("versions" | "libraries" | "assets")) { return None; }
    let mut path = root.to_path_buf();
    for component in target_dir.split(['/', '\\']) {
        if !safe_component(component) { return None; }
        path.push(component);
    }
    Some(path.join(file_name))
}

async fn merge_staging(app: &tauri::AppHandle, staging: &Path, game_root: &Path, mods_root: &Path, manifest: &ManifestV2) -> Result<bool, String> {
    let mut rd = tokio::fs::read_dir(staging).await.map_err(|e| e.to_string())?;
    let mut merged_any = false;
    let mut count = 0;
    while let Some(entry) = rd.next_entry().await.map_err(|e| e.to_string())? {
        let path = entry.path();
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue; };
        let Some(dest_root) = merge_destination(name, game_root, mods_root, manifest) else { continue; };
        let dest = dest_root.join(name);
        count += 1;
        emit(app, "merge", &format!("配置: {} → {}", name, dest_root.to_string_lossy()), 0.55 + (count as f64) * 0.005);
        merge_path(&path, &dest).await?;
        merged_any = true;
    }
    Ok(merged_any)
}

/// 単一パスの原子的移動 (rename 失敗時はフォールバックで copy)
fn merge_path<'a>(src: &'a Path, dest: &'a Path) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>> {
    Box::pin(async move {
    // 本番に既存がある場合は上書き処理が必要
    if src.is_dir() && dest.is_dir() {
        // ディレクトリ同士: 中身を個別にマージ
        let mut rd = tokio::fs::read_dir(src).await.map_err(|e| e.to_string())?;
        while let Some(entry) = rd.next_entry().await.map_err(|e| e.to_string())? {
            let p = entry.path();
            let d = dest.join(entry.file_name());
            merge_path(&p, &d).await?;
        }
        let _ = tokio::fs::remove_dir_all(src).await;
        Ok(())
    } else if dest.exists() {
        if dest.is_dir() || src.is_dir() { return Err(format!("配置先の種類が一致しません: {}", dest.display())); }
        if std::fs::rename(src, dest).is_ok() { return Ok(()); }
        // 別ドライブ等の万一は一時コピー後に置換し、既存ファイルを先に消さない。
        let tmp = dest.with_extension(format!("{}.modlinker-part", dest.extension().and_then(|s| s.to_str()).unwrap_or("file")));
        tokio::fs::copy(src, &tmp).await.map_err(|e| e.to_string())?;
        if let Err(e) = std::fs::rename(&tmp, dest) {
            let _ = tokio::fs::remove_file(&tmp).await;
            return Err(format!("配置失敗 ({} → {}): {}", src.display(), dest.display(), e));
        }
        let _ = tokio::fs::remove_file(src).await;
        Ok(())
    } else {
        // 通常ケース: 0.01秒の atomic rename
        if let Some(parent) = dest.parent() {
            tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?;
        }
        if std::fs::rename(src, dest).is_ok() { return Ok(()); }
        if src.is_dir() {
            tokio::fs::create_dir_all(dest).await.map_err(|e| e.to_string())?;
            let mut rd = tokio::fs::read_dir(src).await.map_err(|e| e.to_string())?;
            while let Some(entry) = rd.next_entry().await.map_err(|e| e.to_string())? { merge_path(&entry.path(), &dest.join(entry.file_name())).await?; }
            let _ = tokio::fs::remove_dir_all(src).await;
        } else {
            tokio::fs::copy(src, dest).await.map_err(|e| format!("配置失敗 ({} → {}): {}", src.display(), dest.display(), e))?;
            let _ = tokio::fs::remove_file(src).await;
        }
        Ok(())
    }
    })
}

fn valid_sha512(hash: &str) -> bool { hash.len() == 128 && hash.bytes().all(|b| b.is_ascii_hexdigit()) }
fn valid_sha1(hash: &str) -> bool { hash.len() == 40 && hash.bytes().all(|b| b.is_ascii_hexdigit()) }

pub async fn entry_hash_matches(path: &Path, entry: &crate::manifest::ModEntry) -> bool {
    if valid_sha512(&entry.sha512) { return same_hash(path, &entry.sha512).await; }
    if let Some(expected) = entry.sha1.as_deref().filter(|h| valid_sha1(h)) {
        return tokio::fs::read(path).await.is_ok_and(|data| format!("{:x}", <sha1::Sha1 as sha1::Digest>::digest(&data)).eq_ignore_ascii_case(expected));
    }
    false
}

async fn same_hash(path: &Path, expected: &str) -> bool {
    valid_sha512(expected) && crate::compute_sha512(path).await.is_ok_and(|hash| hash.eq_ignore_ascii_case(expected))
}

async fn download_mod(client: &reqwest::Client, url: &str, dest: &Path, entry: &crate::manifest::ModEntry) -> Result<(), String> {
    if let Some(parent) = dest.parent() { tokio::fs::create_dir_all(parent).await.map_err(|e| e.to_string())?; }
    let mut response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() { return Err(format!("HTTP {}", response.status())); }
    let tmp = dest.with_extension(format!("{}.part", dest.extension().and_then(|s| s.to_str()).unwrap_or("mod")));
    let result = async {
        let mut file = tokio::fs::File::create(&tmp).await.map_err(|e| e.to_string())?;
        loop {
            match response.chunk().await.map_err(|e| e.to_string())? {
                Some(chunk) => file.write_all(&chunk).await.map_err(|e| e.to_string())?,
                None => break,
            }
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);
        if valid_sha512(&entry.sha512) && !same_hash(&tmp, &entry.sha512).await { return Err("SHA-512 不一致".to_string()); }
        if !valid_sha512(&entry.sha512) && entry.sha1.as_deref().is_some_and(valid_sha1) && !entry_hash_matches(&tmp, entry).await { return Err("SHA-1 不一致".to_string()); }
        Ok(())
    }.await;
    if let Err(e) = result { let _ = tokio::fs::remove_file(&tmp).await; return Err(e); }
    if dest.exists() { tokio::fs::remove_file(dest).await.map_err(|e| e.to_string())?; }
    tokio::fs::rename(&tmp, dest).await.map_err(|e| e.to_string())
}

/// MOD 差分を staging へダウンロード (回線負荷タスク)
async fn download_mods_to_staging(
    app: &tauri::AppHandle,
    manifest: &ManifestV2,
    staging: &Path,
    mods_root: &Path,
    skip_unofficial: bool,
) -> Result<(usize, usize, usize, Vec<String>), String> {
    let mut downloaded = 0usize;
    let mut up_to_date = 0usize;
    let mut skipped = 0usize;
    let mut failed = Vec::new();
    let client = reqwest::Client::builder().user_agent(USER_AGENT).timeout(std::time::Duration::from_secs(300)).build().map_err(|e| e.to_string())?;
    for (i, entry) in manifest.mods.iter().enumerate() {
        let progress = 0.1 + 0.35 * (i as f64 / manifest.mods.len() as f64);
        let (Some(local), Some(dest)) = (target_path(mods_root, &entry.target_dir, &entry.file_name), target_path(staging, &entry.target_dir, &entry.file_name)) else {
            failed.push(format!("{} (不正な配置先)", entry.file_name)); continue;
        };
        if local.is_file() && entry_hash_matches(&local, entry).await {
            up_to_date += 1;
            emit(app, "mods", &format!("✔ 最新 (DL不要): {}", entry.file_name), progress);
            continue;
        }
        let Some(url) = entry.download_url.as_deref() else {
            skipped += 1;
            emit(app, "mods", &format!("⚠ 手動DL対象をスキップ: {}", entry.file_name), progress);
            continue;
        };
        if skip_unofficial && !crate::manifest::is_official_mod_url(url) {
            skipped += 1;
            emit(app, "mods", &format!("⚠ 非公式URL をスキップ: {}", entry.file_name), progress);
            continue;
        }
        emit(app, "mods", &format!("⬇ ({}/{}): {}", i + 1, manifest.mods.len(), entry.file_name), progress);
        match download_mod(&client, url, &dest, entry).await {
            Ok(()) => downloaded += 1,
            Err(e) => failed.push(format!("{} ({})", entry.file_name, e)),
        }
    }
    Ok((downloaded, up_to_date, skipped, failed))
}

/// ModLinker / BCP-47 ロケールコードを Minecraft の options.txt 言語コードへ変換する
pub fn minecraft_lang_code(locale: Option<&str>) -> &'static str {
    let raw = locale.unwrap_or("").trim().to_ascii_lowercase().replace('_', "-");
    if raw.is_empty() {
        return "ja_jp";
    }
    if raw == "zh-tw" || raw == "zh-hk" || raw == "zh-mo" || raw.starts_with("zh-hant") {
        return "zh_tw";
    }
    if raw.starts_with("zh") {
        return "zh_cn";
    }
    if raw.starts_with("pt-br") {
        return "pt_br";
    }
    if raw.starts_with("pt") {
        return "pt_pt";
    }
    let primary = raw.split('-').next().unwrap_or("");
    match primary {
        "ja" => "ja_jp",
        "en" => "en_us",
        "ko" => "ko_kr",
        "es" => "es_es",
        "fr" => "fr_fr",
        "de" => "de_de",
        "it" => "it_it",
        "ru" => "ru_ru",
        "pl" => "pl_pl",
        "nl" => "nl_nl",
        "tr" => "tr_tr",
        "th" => "th_th",
        "vi" => "vi_vn",
        "uk" => "uk_ua",
        "cs" => "cs_cz",
        "sv" => "sv_se",
        "id" => "id_id",
        _ => "en_us",
    }
}

/// 新規起動構成の options.txt に ModLinker の言語と初回オンボーディング省略設定を書き込む。
/// すでに options.txt にユーザーが選んだ lang や設定がある場合は絶対に上書きしない。
pub fn seed_minecraft_options(profile_game_dir: &Path, locale: Option<&str>) -> Result<(), String> {
    let mc_lang = minecraft_lang_code(locale);
    let options_path = profile_game_dir.join("options.txt");

    if !options_path.exists() {
        let initial = format!(
            "lang:{}\nonboardAccessibility:false\ntutorialStep:none\nnarrator:0\n",
            mc_lang
        );
        std::fs::write(&options_path, initial).map_err(|e| e.to_string())?;
        return Ok(());
    }

    // 既存 options.txt がある場合は不足キーのみ安全に追記 (既存 lang 等は一切変更しない)
    let raw = std::fs::read_to_string(&options_path).map_err(|e| e.to_string())?;
    let mut has_lang = false;
    let mut has_onboard = false;
    let mut has_tutorial = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with("lang:") { has_lang = true; }
        else if trimmed.starts_with("onboardAccessibility:") { has_onboard = true; }
        else if trimmed.starts_with("tutorialStep:") { has_tutorial = true; }
    }
    if has_lang && has_onboard && has_tutorial {
        return Ok(());
    }
    let mut out = raw;
    if !out.is_empty() && !out.ends_with('\n') {
        out.push('\n');
    }
    if !has_lang {
        out.push_str(&format!("lang:{}\n", mc_lang));
    }
    if !has_onboard {
        out.push_str("onboardAccessibility:false\n");
    }
    if !has_tutorial {
        out.push_str("tutorialStep:none\n");
    }
    std::fs::write(&options_path, out).map_err(|e| e.to_string())
}

/// ISO 8601 形式の現在時刻 (外部クレートなし・簡易)
pub fn iso_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let days = secs / 86400;
    let rem = secs % 86400;
    let (h, m, s) = (rem / 3600, (rem % 3600) / 60, rem % 60);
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
    format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}.000Z", y, mth, d, h, m, s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::manifest::ModEntry;

    #[test]
    fn nested_options_accept_frontend_camel_case_and_snake_case() {
        let camel: LauncherSyncOptions = serde_json::from_str(r#"{"profileName":"Test","zgcEnabled":true,"loaderOverride":{"kind":"fabric","mc_version":"1.21.1"},"skipUnofficial":true,"memoryMb":10240}"#).unwrap();
        assert_eq!(camel.profile_name, "Test");
        assert!(camel.zgc_enabled && camel.skip_unofficial);
        assert_eq!(camel.memory_mb, Some(10240));
        assert!(camel.profiles_root.is_none());
        assert!(camel.pack_staging_id.is_none());
        assert_eq!(camel.loader_override.unwrap().kind, LoaderKind::Fabric);
        let snake: LauncherSyncOptions = serde_json::from_str(r#"{"profile_name":"Test","zgc_enabled":true,"memory_mb":4096}"#).unwrap();
        assert!(snake.zgc_enabled);
        assert_eq!(snake.memory_mb, Some(4096));
    }

    #[test]
    fn global_loader_files_and_profile_mods_are_routed_separately() {
        let root = Path::new("root"); let profile = Path::new("profile");
        let manifest = ManifestV2 { mods: vec![ModEntry { file_name: "mod.jar".into(), target_dir: "mods".into(), sha512: String::new(), sha1: None, download_url: None, project_name: None, version_number: None, source: String::new(), page_url: None, matched: false }], ..Default::default() };
        assert_eq!(merge_destination("versions", root, profile, &manifest), Some(root));
        assert_eq!(merge_destination("libraries", root, profile, &manifest), Some(root));
        assert_eq!(merge_destination("mods", root, profile, &manifest), Some(profile));
        assert_eq!(merge_destination("launcher_profiles.json", root, profile, &manifest), None);
        assert_eq!(merge_destination("modlinker-installer.jar", root, profile, &manifest), None);
        assert_eq!(merge_destination("installer.log", root, profile, &manifest), None);
    }

    #[test]
    fn mod_paths_cannot_escape_or_overwrite_loader_files() {
        assert!(target_path(Path::new("root"), "../outside", "evil.jar").is_none());
        assert!(target_path(Path::new("root"), "mods", "../evil.jar").is_none());
        assert!(target_path(Path::new("root"), "versions", "1.21.json").is_none());
        assert!(target_path(Path::new("root"), "mods", "CON.jar").is_none());
        assert!(target_path(Path::new("root"), "mods", "bad?.jar").is_none());
        assert_eq!(target_path(Path::new("root"), "mods", "mod.jar"), Some(Path::new("root").join("mods").join("mod.jar")));
    }

    #[tokio::test]
    async fn identical_mod_hash_is_detected_case_insensitively() {
        let dir = std::env::temp_dir().join(format!("ml-pipeline-hash-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("mod.jar"); std::fs::write(&file, b"same content").unwrap();
        let hash = crate::compute_sha512(&file).await.unwrap();
        assert!(same_hash(&file, &hash.to_ascii_uppercase()).await);
        assert!(!same_hash(&file, "invalid").await);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn minecraft_lang_code_maps_supported_and_system_locales() {
        assert_eq!(minecraft_lang_code(Some("ja")), "ja_jp");
        assert_eq!(minecraft_lang_code(Some("ja-JP")), "ja_jp");
        assert_eq!(minecraft_lang_code(Some("en")), "en_us");
        assert_eq!(minecraft_lang_code(Some("en-GB")), "en_us");
        assert_eq!(minecraft_lang_code(Some("zh-CN")), "zh_cn");
        assert_eq!(minecraft_lang_code(Some("zh-Hans-CN")), "zh_cn");
        assert_eq!(minecraft_lang_code(Some("zh-TW")), "zh_tw");
        assert_eq!(minecraft_lang_code(Some("zh-Hant-HK")), "zh_tw");
        assert_eq!(minecraft_lang_code(Some("ko-KR")), "ko_kr");
        assert_eq!(minecraft_lang_code(Some("pt-BR")), "pt_br");
    }

    #[test]
    fn seed_minecraft_options_writes_initial_lang_and_never_overwrites_user_choice() {
        let dir = std::env::temp_dir().join(format!("ml-options-seed-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();

        // 1. 新規プロファイル: ModLinker言語 (ja -> ja_jp) と初回スキップが書かれる
        seed_minecraft_options(&dir, Some("ja")).unwrap();
        let first = std::fs::read_to_string(dir.join("options.txt")).unwrap();
        assert!(first.contains("lang:ja_jp\n"));
        assert!(first.contains("onboardAccessibility:false\n"));
        assert!(first.contains("tutorialStep:none\n"));

        // 2. ユーザーがマイクラ内で英語に変更済みなら、再同期しても絶対に上書きしない
        std::fs::write(dir.join("options.txt"), "lang:en_us\nfov:1.0\nonboardAccessibility:false\ntutorialStep:none\n").unwrap();
        seed_minecraft_options(&dir, Some("ja")).unwrap();
        let after = std::fs::read_to_string(dir.join("options.txt")).unwrap();
        assert!(after.contains("lang:en_us\n"));
        assert!(!after.contains("lang:ja_jp"));
        assert!(after.contains("fov:1.0\n"));

        std::fs::remove_dir_all(dir).unwrap();
    }
}

fn find_latest_backup(profiles_json: &Path) -> Option<String> {
    let dir = profiles_json.parent()?;
    let prefix = format!("{}.bak-", profiles_json.file_name()?.to_string_lossy());
    let mut best: Option<String> = None;
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with(&prefix) {
            if best.as_ref().map_or(true, |current| name.as_str() > current.as_str()) { best = Some(name); }
        }
    }
    best.map(|n| dir.join(n).to_string_lossy().to_string())
}
