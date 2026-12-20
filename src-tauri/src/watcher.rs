// ═══════════════════════════════════════════════════════════
//  ModLinker v2 – スマート手動MOD自動回収 (ハイブリッド検知)
//
//  ■ 設計 (要件 2-A)
//   1. 待機モーダルが開いている間だけダウンロードフォルダを監視する
//      (常時バックグラウンド監視は絶対禁止)。
//   2. ブラウザのダウンロード完了 (.crdownload / .part / .tmp → .jar の
//      リネーム・作成) を notify クレートでフック。
//   3. SHA-512 ハッシュを即座に計算し、マニフェスト要求ハッシュと
//      完全一致すれば目的フォルダへ fs::rename で移動し、即座に監視を
//      停止・破棄する (対象が全て揃った場合)。
//      ※ ファイル名ではなく必ずハッシュ一致のみで判定する。
//   4. ファイルロック中は数ミリ秒待機してリトライする安全なエラーハンドリング。
// ═══════════════════════════════════════════════════════════

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use notify::{RecommendedWatcher, RecursiveMode, Watcher, Event, EventKind};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha512};
use tauri::{AppHandle, Emitter};
use tokio::sync::mpsc;

/// 監視対象ターゲット (フロントから差分結果の manual エントリを受け取る)
#[derive(Clone, Deserialize, Serialize, Debug)]
pub struct WatchTarget {
    pub file_name: String,
    pub target_dir: String,
    #[serde(default)]
    pub sha512: String,
    #[serde(default)]
    pub sha1: Option<String>,
    #[serde(default)]
    pub project_name: Option<String>,
    #[serde(default)]
    pub mc_version: Option<String>,
    #[serde(default)]
    pub loader_kind: Option<String>,
}

#[derive(Clone, Serialize, Debug)]
pub struct WatcherEvent {
    pub session_id: String,
    pub phase: String,       // "waiting" | "detected" | "hashing" | "placed" | "error" | "completed" | "stopped"
    pub message: String,
    pub matched_file: Option<String>,
    pub remaining: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
}

#[derive(Clone, Debug)]
struct PlacedMatch {
    target_file_name: String,
    warning: Option<String>,
}

/// 監視セッション (停止フラグ + watcher + ループハンドル)
struct WatchSession {
    stop_flag: Arc<AtomicBool>,
    _watcher: Option<RecommendedWatcher>,
    loop_handle: tauri::async_runtime::JoinHandle<()>,
    watch_dir: PathBuf,
}

pub struct WatcherManager {
    sessions: std::sync::Mutex<std::collections::HashMap<String, WatchSession>>,
}

#[allow(dead_code)]
impl WatcherManager {
    pub fn new() -> Self {
        Self {
            sessions: std::sync::Mutex::new(std::collections::HashMap::new()),
        }
    }

    fn insert(&self, id: String, s: WatchSession) {
        self.sessions.lock().unwrap().insert(id, s);
    }

    pub fn get_dir(&self, id: &str) -> Option<PathBuf> {
        self.sessions.lock().unwrap().get(id).map(|s| s.watch_dir.clone())
    }
}

/// ファイルロック中リトライ付きの rename (数ミリ秒待機 × N 回)
fn rename_with_retry(src: &Path, dest: &Path, attempts: u32, delay_ms: u64) -> Result<(), String> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("フォルダ作成失敗: {}", e))?;
    }
    let mut last_err = String::new();
    for i in 0..attempts {
        // 移動先に既存ファイルがある場合はハッシュ一致でしかここに来ないので上書き
        if dest.exists() {
            let _ = std::fs::remove_file(dest);
        }
        match std::fs::rename(src, dest) {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = e.to_string();
                // 別ファイルシステム等の恒久エラーは copy フォールバック
                if std::fs::copy(src, dest).is_ok() {
                    let _ = std::fs::remove_file(src);
                    return Ok(());
                }
                std::thread::sleep(Duration::from_millis(delay_ms * (i as u64 + 1)));
            }
        }
    }
    Err(format!("ファイル移動失敗 (ロック中の可能性): {}", last_err))
}

/// ファイルを sync で SHA-512 (spawn_blocking で呼ぶ前提)
fn sha512_of(path: &Path) -> Option<String> {
    let data = std::fs::read(path).ok()?;
    Some(format!("{:x}", Sha512::digest(&data)))
}

fn matches_target_hash(path: &Path, target: &WatchTarget) -> bool {
    if target.sha512.len() == 128 && target.sha512.bytes().all(|b| b.is_ascii_hexdigit()) {
        return sha512_of(path).is_some_and(|h| h.eq_ignore_ascii_case(&target.sha512));
    }
    if let Some(expected) = target.sha1.as_deref().filter(|h| h.len() == 40 && h.bytes().all(|b| b.is_ascii_hexdigit())) {
        return std::fs::read(path).is_ok_and(|data| format!("{:x}", <sha1::Sha1 as sha1::Digest>::digest(&data)).eq_ignore_ascii_case(expected));
    }
    false
}

/// ファイル名やプロジェクト名から比較用の正規化キー (英小文字のみ) を抽出
fn normalize_mod_key(raw: &str) -> String {
    let stem = raw
        .strip_suffix(".jar")
        .or_else(|| raw.strip_suffix(".zip"))
        .unwrap_or(raw);
    let mut parts = Vec::new();
    for token in stem.split(|c: char| !c.is_ascii_alphanumeric()) {
        if token.is_empty() {
            continue;
        }
        let lower = token.to_ascii_lowercase();
        // バージョン番号・ローダー識別語・ビルドタグが出たらそこで名前部分を打ち切る
        if lower.bytes().next().is_some_and(|b| b.is_ascii_digit())
            || matches!(
                lower.as_str(),
                "fabric" | "forge" | "neoforge" | "quilt" | "mc" | "minecraft"
                    | "beta" | "alpha" | "rc" | "snapshot" | "release" | "mod" | "v"
            )
            || (lower.starts_with('v') && lower.len() > 1 && lower.as_bytes()[1].is_ascii_digit())
        {
            if !parts.is_empty() {
                break;
            }
            continue;
        }
        parts.push(lower);
    }
    parts.concat()
}

/// ファイル名から Minecraft バージョン (例: 1.21.1 / 1.20.4 / 26.1) を抽出
fn extract_mc_version_from_name(name: &str) -> Option<String> {
    let stem = name.strip_suffix(".jar").or_else(|| name.strip_suffix(".zip")).unwrap_or(name);
    for raw_tok in stem.split(|c: char| matches!(c, '-' | '_' | '+' | ' ' | '[' | ']' | '(' | ')')) {
        let tok = raw_tok.trim_start_matches("mc").trim_start_matches("MC").trim_start_matches('v');
        if crate::manifest::ManifestV2::validate_mc_version(tok) {
            return Some(tok.to_string());
        }
    }
    None
}

/// ファイル名からローダー種別を推測
fn extract_loader_from_name(name: &str) -> Option<crate::manifest::LoaderKind> {
    let lower = name.to_ascii_lowercase();
    if lower.contains("neoforge") { return Some(crate::manifest::LoaderKind::NeoForge); }
    if lower.contains("fabric") { return Some(crate::manifest::LoaderKind::Fabric); }
    if lower.contains("quilt") { return Some(crate::manifest::LoaderKind::Quilt); }
    if lower.contains("forge") { return Some(crate::manifest::LoaderKind::Forge); }
    None
}

fn mc_versions_compatible(expected: &str, actual: &str) -> bool {
    expected.eq_ignore_ascii_case(actual)
}

/// ハッシュ不一致時のフォールバック照合:
/// 同一MODかつ Minecraft バージョン (およびローダー) が一致していれば、別バージョンでも小さな警告付きで許可する。
fn matches_compatible_mod_version(path: &Path, target: &WatchTarget) -> Option<String> {
    let cand_name = path.file_name()?.to_str()?;
    if !cand_name.to_ascii_lowercase().ends_with(".jar") {
        return None;
    }

    // 1. 候補 JAR の内部メタデータを読む (壊れたJARや無関係ファイルはここで拒否)
    let meta = crate::launcher::detection::inspect_mod(path);
    if meta.mod_id.is_none() && meta.name.is_none() && meta.kind.is_none() {
        return None;
    }

    // 2. 同一MOD判定 (ターゲットの file_name / project_name と、候補の mod_id / name / file_name)
    let mut target_keys = Vec::new();
    let k_file = normalize_mod_key(&target.file_name);
    if k_file.len() >= 3 { target_keys.push(k_file); }
    if let Some(pname) = target.project_name.as_deref() {
        let k_proj = normalize_mod_key(pname);
        if k_proj.len() >= 3 { target_keys.push(k_proj); }
    }
    if target_keys.is_empty() {
        return None;
    }

    let mut cand_keys = Vec::new();
    if let Some(id) = meta.mod_id.as_deref() {
        let k: String = id.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase();
        if k.len() >= 3 { cand_keys.push(k); }
    }
    if let Some(n) = meta.name.as_deref() {
        let k = normalize_mod_key(n);
        if k.len() >= 3 { cand_keys.push(k); }
    }
    let k_cand_file = normalize_mod_key(cand_name);
    if k_cand_file.len() >= 3 { cand_keys.push(k_cand_file); }

    let same_mod = target_keys.iter().any(|tk| {
        cand_keys.iter().any(|ck| {
            tk == ck || (tk.len() >= 4 && ck.len() >= 4 && (tk.contains(ck.as_str()) || ck.contains(tk.as_str())))
        })
    });
    if !same_mod {
        return None;
    }

    // 3. ローダー整合チェック (両方判明している場合は一致必須)
    let expected_loader = target
        .loader_kind
        .as_deref()
        .and_then(crate::manifest::LoaderKind::from_str_lossy)
        .filter(|k| *k != crate::manifest::LoaderKind::Vanilla)
        .or_else(|| extract_loader_from_name(&target.file_name));
    let actual_loader = meta.kind.or_else(|| extract_loader_from_name(cand_name));
    if let (Some(exp), Some(act)) = (expected_loader, actual_loader) {
        if exp != act {
            return None;
        }
    }

    // 4. Minecraft バージョン一致チェック
    let expected_mc = target
        .mc_version
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| extract_mc_version_from_name(&target.file_name));
    let actual_mc = meta
        .mc_version
        .clone()
        .or_else(|| extract_mc_version_from_name(cand_name));

    match (expected_mc.as_deref(), actual_mc.as_deref()) {
        (Some(exp), Some(act)) => {
            if !mc_versions_compatible(exp, act) {
                return None;
            }
            Some(format!("別バージョンを配置: {} (MC {} 一致)", cand_name, exp))
        }
        (Some(exp), None) => {
            // 候補側に明示MCバージョンがない場合（汎用Range指定など）は、ローダー一致が確認できた場合のみ許可
            if expected_loader.is_some() && expected_loader == actual_loader {
                Some(format!("別バージョンを配置: {} (MC {} 互換とみなしました)", cand_name, exp))
            } else {
                None
            }
        }
        (None, Some(act)) => Some(format!("別バージョンを配置: {} (MC {})", cand_name, act)),
        (None, None) => None,
    }
}

/// 同じMODなのに別MCバージョン/別ローダーを誤ダウンロードした場合の診断メッセージを生成
fn diagnose_wrong_env_download(path: &Path, targets: &[WatchTarget]) -> Option<String> {
    let cand_name = path.file_name()?.to_str()?;
    if !cand_name.to_ascii_lowercase().ends_with(".jar") {
        return None;
    }
    let meta = crate::launcher::detection::inspect_mod(path);
    let mut cand_keys = Vec::new();
    if let Some(id) = meta.mod_id.as_deref() {
        let k: String = id.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_lowercase();
        if k.len() >= 3 { cand_keys.push(k); }
    }
    if let Some(n) = meta.name.as_deref() {
        let k = normalize_mod_key(n);
        if k.len() >= 3 { cand_keys.push(k); }
    }
    let k_file = normalize_mod_key(cand_name);
    if k_file.len() >= 3 { cand_keys.push(k_file); }
    if cand_keys.is_empty() {
        return None;
    }

    let actual_loader = meta.kind.or_else(|| extract_loader_from_name(cand_name));
    let actual_mc = meta.mc_version.clone().or_else(|| extract_mc_version_from_name(cand_name));

    for target in targets {
        let mut target_keys = Vec::new();
        let tf = normalize_mod_key(&target.file_name);
        if tf.len() >= 3 { target_keys.push(tf); }
        if let Some(p) = target.project_name.as_deref() {
            let tp = normalize_mod_key(p);
            if tp.len() >= 3 { target_keys.push(tp); }
        }
        let same_mod = target_keys.iter().any(|tk| {
            cand_keys.iter().any(|ck| tk == ck || (tk.len() >= 4 && ck.len() >= 4 && (tk.contains(ck.as_str()) || ck.contains(tk.as_str()))))
        });
        if !same_mod {
            continue;
        }
        let expected_loader = target.loader_kind.as_deref()
            .and_then(crate::manifest::LoaderKind::from_str_lossy)
            .filter(|k| *k != crate::manifest::LoaderKind::Vanilla)
            .or_else(|| extract_loader_from_name(&target.file_name));
        let expected_mc = target.mc_version.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
            .or_else(|| extract_mc_version_from_name(&target.file_name));

        let loader_mismatch = matches!((expected_loader, actual_loader), (Some(e), Some(a)) if e != a);
        let mc_mismatch = matches!((expected_mc.as_deref(), actual_mc.as_deref()), (Some(e), Some(a)) if !mc_versions_compatible(e, a));
        if loader_mismatch || mc_mismatch {
            let got = format!(
                "{}{}",
                actual_loader.map(|l| format!("{} ", l.as_str())).unwrap_or_default(),
                actual_mc.map(|m| format!("MC {}", m)).unwrap_or_default()
            );
            let need = format!(
                "{}{}",
                expected_loader.map(|l| format!("{} ", l.as_str())).unwrap_or_default(),
                expected_mc.map(|m| format!("MC {}", m)).unwrap_or_default()
            );
            return Some(format!(
                "⚠ {} は {} 用です（必要: {}）。CurseForge 検索一覧の「Download」は最新版が落ちるため、MOD名をクリック →「Files」タブから対応版を選んでください。",
                cand_name,
                got.trim(),
                need.trim()
            ));
        }
    }
    None
}

/// ダウンロード中一時ファイル拡張子かどうか
fn is_partial(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".crdownload")
        || lower.ends_with(".part")
        || lower.ends_with(".tmp")
        || lower.ends_with(".download")
        || lower.ends_with(".opdownload")   // Opera
}

/// フォルダを軽スキャンしてターゲットに一致するファイルを探し、配置する。
/// 1) まず SHA-512 / SHA-1 完全一致を最優先で照合
/// 2) 一致しなければ、同一MOD & 同一Minecraftバージョン (別MODバージョン) を小さな警告付きで配置
fn scan_and_place(
    watch_dir: &Path,
    dest_root: &Path,
    targets: Vec<WatchTarget>,
    placed_log: &mut Vec<String>,
) -> (Vec<PlacedMatch>, Vec<WatchTarget>) {
    let mut placed = Vec::new();
    let mut pending = targets;
    let Ok(rd) = std::fs::read_dir(watch_dir) else { return (placed, pending) };

    if pending.is_empty() {
        return (placed, pending);
    }

    let mut candidates: Vec<PathBuf> = Vec::new();
    for entry in rd.flatten() {
        let p = entry.path();
        if !p.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if is_partial(&name) {
            continue; // ダウンロード中
        }
        // .jar / .zip のみ対象 (MOD同期対象と同一)
        let lower = name.to_ascii_lowercase();
        if !(lower.ends_with(".jar") || lower.ends_with(".zip")) {
            continue;
        }
        candidates.push(p);
    }

    // パス1: ハッシュ完全一致を最優先で配置
    let mut unmatched_cands = Vec::new();
    for cand in candidates {
        if pending.is_empty() {
            break;
        }
        let Some(target) = pending
            .iter()
            .find(|t| matches_target_hash(&cand, t) && !placed_log.contains(&t.file_name))
            .cloned()
        else {
            unmatched_cands.push(cand);
            continue;
        };

        let Some(dest) = crate::launcher::pipeline::target_path(dest_root, &target.target_dir, &target.file_name) else { continue; };

        if rename_with_retry(&cand, &dest, 50, 8).is_ok() {
            placed.push(PlacedMatch { target_file_name: target.file_name.clone(), warning: None });
            placed_log.push(target.file_name.clone());
            pending.retain(|t| t.file_name != target.file_name);
        }
    }

    // パス2: 残ターゲットに対して、同一MOD + MCバージョン一致 (別MODバージョン) を小さな警告付きで配置
    for cand in unmatched_cands {
        if pending.is_empty() {
            break;
        }
        let found = pending.iter().find_map(|t| {
            if placed_log.contains(&t.file_name) {
                return None;
            }
            matches_compatible_mod_version(&cand, t).map(|warn| (t.clone(), warn))
        });
        let Some((target, warning)) = found else {
            continue;
        };

        let dest_name = cand.file_name().and_then(|n| n.to_str()).unwrap_or(&target.file_name);
        let Some(dest) = crate::launcher::pipeline::target_path(dest_root, &target.target_dir, dest_name) else { continue; };

        if rename_with_retry(&cand, &dest, 50, 8).is_ok() {
            placed.push(PlacedMatch { target_file_name: target.file_name.clone(), warning: Some(warning) });
            placed_log.push(target.file_name.clone());
            pending.retain(|t| t.file_name != target.file_name);
        }
    }
    (placed, pending)
}

/// 監視を開始する (モーダルが開いている間のみ有効)。
///
/// - `watch_dir`: 監視するダウンロードフォルダ
/// - `dest_root`: 配置先のゲームディレクトリ (target_dir はこの直下に作られる)
///
/// 戻り値: session_id (stop / dir 照会に使用)
pub fn start_watcher(
    app: AppHandle,
    session_id: String,
    targets: Vec<WatchTarget>,
    watch_dir: PathBuf,
    dest_root: PathBuf,
    manager: &WatcherManager,
) -> Result<(), String> {
    if targets.is_empty() {
        return Err("監視対象がありません。".into());
    }
    if !watch_dir.exists() {
        return Err(format!("監視先フォルダが存在しません: {}", watch_dir.display()));
    }

    let stop_flag = Arc::new(AtomicBool::new(false));
    let (tx, mut rx) = mpsc::unbounded_channel::<PathBuf>();

    // ── notify ウォッチャー (.crdownload → .jar リネーム・作成をフック) ──
    let tx_event = tx.clone();
    let mut watcher = notify::recommended_watcher(move |res: Result<Event, notify::Error>| {
        if let Ok(ev) = res {
            // 作成 / リネーム / 書き込み完了系のイベントのみ通知
            let relevant = matches!(
                ev.kind,
                EventKind::Create(_) | EventKind::Modify(_) | EventKind::Remove(_)
            );
            if !relevant {
                return;
            }
            for path in ev.paths {
                let _ = tx_event.send(path);
            }
        }
    })
    .map_err(|e| format!("ウォッチャー初期化失敗: {}", e))?;

    watcher
        .watch(&watch_dir, RecursiveMode::NonRecursive)
        .map_err(|e| format!("監視開始失敗: {}", e))?;

    let emit_event = |app: &AppHandle, ev: WatcherEvent| {
        let _ = app.emit("watcher-progress", ev);
    };

    emit_event(&app, WatcherEvent {
        session_id: session_id.clone(),
        phase: "waiting".into(),
        message: format!("📥 ブラウザでのダウンロード完了を待機中... (監視先: {})", watch_dir.display()),
        matched_file: None,
        remaining: targets.len(),
        warning: None,
    });

    // ── 監視ループ (イベント駆動 + 2秒フォールバックスキャンのハイブリッド) ──
    let stop_flag_l = stop_flag.clone();
    let session_id_l = session_id.clone();
    let dir_l = watch_dir.clone();
    let dest_l = dest_root.clone();
    let app_l = app.clone();
    let initial_remaining = targets.len();

    let handle = tauri::async_runtime::spawn(async move {
        let mut pending = targets;
        let mut placed_log: Vec<String> = Vec::new();
        let mut tick = tokio::time::interval(Duration::from_millis(2000));
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        // 配置処理 (spawn_blocking で実行して結果を反映する共通ヘルパ)
        async fn run_scan(
            dir: PathBuf,
            dest: PathBuf,
            pending: Vec<WatchTarget>,
            log: Vec<String>,
        ) -> (Vec<PlacedMatch>, Vec<WatchTarget>, Vec<String>) {
            tokio::task::spawn_blocking(move || {
                let mut log = log;
                let (placed, remaining) = scan_and_place(&dir, &dest, pending, &mut log);
                (placed, remaining, log)
            })
            .await
            .unwrap_or_else(|_| (Vec::new(), Vec::new(), Vec::new()))
        }

        loop {
            if stop_flag_l.load(Ordering::Relaxed) {
                break;
            }

            let (do_tick, received) = tokio::select! {
                _ = tick.tick() => (true, None),
                ev = rx.recv() => (false, ev),
            };

            let trigger_name = if do_tick {
                None
            } else {
                match received {
                    Some(p) => Some(p),
                    None => break, // チャネル閉鎖
                }
            };

            // notify イベント時は対象拡張子 (.jar/.zip の完成形) のみスキャン
            if let Some(p) = &trigger_name {
                let ext_ok = p.extension().map(|e| {
                    let el = e.to_string_lossy().to_ascii_lowercase();
                    el == "jar" || el == "zip"
                }).unwrap_or(false);
                if !ext_ok {
                    continue;
                }
                emit_event(&app_l, WatcherEvent {
                    session_id: session_id_l.clone(),
                    phase: "detected".into(),
                    message: format!("🔍 検知: {} — 照合中...", p.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default()),
                    matched_file: None,
                    remaining: pending.len(),
                    warning: None,
                });
            }

            let (placed, remaining, log) = run_scan(dir_l.clone(), dest_l.clone(), pending, placed_log).await;
            pending = remaining;
            placed_log = log;

            if !placed.is_empty() {
                for m in &placed {
                    let msg = match &m.warning {
                        Some(w) => format!("⚠ {} ({})", m.target_file_name, w),
                        None => format!("✔ 配置完了: {} (ハッシュ照合済み)", m.target_file_name),
                    };
                    emit_event(&app_l, WatcherEvent {
                        session_id: session_id_l.clone(),
                        phase: "placed".into(),
                        message: msg,
                        matched_file: Some(m.target_file_name.clone()),
                        remaining: pending.len(),
                        warning: m.warning.clone(),
                    });
                }
            } else if let Some(p) = &trigger_name {
                // 配置できなかった場合、同じMODの別MC版/別ローダー誤DLなら即座に理由を通知！
                let p_clone = p.clone();
                let pend_clone = pending.clone();
                if let Ok(Some(diag)) = tokio::task::spawn_blocking(move || diagnose_wrong_env_download(&p_clone, &pend_clone)).await {
                    emit_event(&app_l, WatcherEvent {
                        session_id: session_id_l.clone(),
                        phase: "mismatch".into(),
                        message: diag.clone(),
                        matched_file: None,
                        remaining: pending.len(),
                        warning: Some(diag),
                    });
                }
            }

            if pending.is_empty() && !placed_log.is_empty() {
                emit_event(&app_l, WatcherEvent {
                    session_id: session_id_l.clone(),
                    phase: "completed".into(),
                    message: "🎉 すべての未登録MODが自動回収されました。監視を停止します。".into(),
                    matched_file: None,
                    remaining: 0,
                    warning: None,
                });
                break;
            }
            let _ = initial_remaining;
        }
    });

    manager.insert(session_id, WatchSession {
        stop_flag,
        _watcher: Some(watcher),
        loop_handle: handle,
        watch_dir,
    });

    Ok(())
}

/// 監視を確実に破棄して停止する (キャンセル時・完了時)。
pub fn stop_watcher(session_id: &str, manager: &WatcherManager) -> Result<(), String> {
    let session = manager.sessions.lock().unwrap().remove(session_id);
    match session {
        Some(s) => {
            s.stop_flag.store(true, Ordering::Relaxed);
            // watcher をドロップして OS 監視を即解除
            drop(s._watcher);
            let _ = s.loop_handle.abort(); // select ループを即時終了
            Ok(())
        }
        None => Err("指定セッションが見つかりません (すでに停止済みの可能性)".into()),
    }
}

/// ワンショット一括スキャン (Firefox/Tor 等の監視不可環境向けフォールバック)
#[derive(Serialize, Debug)]
pub struct ScanResult {
    pub matched: Vec<WatchTarget>,
    pub missed: Vec<String>,
    pub warnings: Vec<(String, String)>,
}

pub async fn scan_once(
    watch_dir: PathBuf,
    dest_root: PathBuf,
    targets: Vec<WatchTarget>,
) -> Result<ScanResult, String> {
    if !watch_dir.exists() {
        return Err(format!("フォルダが存在しません: {}", watch_dir.display()));
    }
    tokio::task::spawn_blocking(move || {
        let mut placed_log: Vec<String> = Vec::new();
        let (placed, remaining) = scan_and_place(&watch_dir, &dest_root, targets.clone(), &mut placed_log);
        let placed_names: Vec<String> = placed.iter().map(|p| p.target_file_name.clone()).collect();
        let warnings: Vec<(String, String)> = placed
            .iter()
            .filter_map(|p| p.warning.as_ref().map(|w| (p.target_file_name.clone(), w.clone())))
            .collect();
        let matched = targets
            .iter()
            .filter(|t| placed_names.contains(&t.file_name))
            .cloned()
            .collect();
        let missed = remaining.iter().map(|t| t.file_name.clone()).collect();
        Ok(ScanResult { matched, missed, warnings })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// 手動選択 / ドラッグ&ドロップされたファイルを配置する (複数一括対応)
#[derive(Serialize, Debug)]
pub struct PlaceResult {
    pub placed: Vec<WatchTarget>,
    pub failed: Vec<(String, String)>,   // (path, reason)
    pub warnings: Vec<(String, String)>, // (target_file_name, warning)
}

pub async fn place_files(paths: Vec<PathBuf>, targets: Vec<WatchTarget>, dest_root: PathBuf) -> Result<PlaceResult, String> {
    tokio::task::spawn_blocking(move || {
        let mut pending = targets;
        let mut placed = Vec::new();
        let mut failed = Vec::new();
        let mut warnings = Vec::new();

        for p in paths {
            if !p.is_file() {
                failed.push((p.to_string_lossy().to_string(), "ファイルが存在しません".into()));
                continue;
            }
            // 1. ハッシュ完全一致を最優先
            if let Some(t) = pending.iter().find(|t| matches_target_hash(&p, t)).cloned() {
                let Some(dest) = crate::launcher::pipeline::target_path(&dest_root, &t.target_dir, &t.file_name) else {
                    failed.push((p.to_string_lossy().to_string(), "不正な配置先".into()));
                    continue;
                };
                match rename_with_retry(&p, &dest, 50, 8) {
                    Ok(()) => {
                        pending.retain(|x| x.file_name != t.file_name);
                        placed.push(t);
                    }
                    Err(e) => failed.push((p.to_string_lossy().to_string(), e)),
                }
                continue;
            }

            // 2. 同一MOD + 同一Minecraftバージョン (別MODバージョン) なら小さな警告付きで配置許可
            let compat = pending
                .iter()
                .find_map(|t| matches_compatible_mod_version(&p, t).map(|w| (t.clone(), w)));
            if let Some((t, warn)) = compat {
                let dest_name = p.file_name().and_then(|n| n.to_str()).unwrap_or(&t.file_name);
                let Some(dest) = crate::launcher::pipeline::target_path(&dest_root, &t.target_dir, dest_name) else {
                    failed.push((p.to_string_lossy().to_string(), "不正な配置先".into()));
                    continue;
                };
                match rename_with_retry(&p, &dest, 50, 8) {
                    Ok(()) => {
                        pending.retain(|x| x.file_name != t.file_name);
                        warnings.push((t.file_name.clone(), warn));
                        placed.push(t);
                    }
                    Err(e) => failed.push((p.to_string_lossy().to_string(), e)),
                }
                continue;
            }

            failed.push((
                p.to_string_lossy().to_string(),
                "ハッシュ・MOD/Minecraftバージョンのいずれとも一致しません".into(),
            ));
        }
        Ok(PlaceResult { placed, failed, warnings })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_target(name: &str, dir: &str, content: &[u8]) -> WatchTarget {
        WatchTarget {
            file_name: name.to_string(),
            target_dir: dir.to_string(),
            sha512: format!("{:x}", Sha512::digest(content)),
            sha1: None,
            project_name: None,
            mc_version: None,
            loader_kind: None,
        }
    }

    fn write_fabric_jar(path: &Path, mod_id: &str, name: &str, mc_version: &str) {
        use std::io::Write;
        let file = std::fs::File::create(path).unwrap();
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default();
        zip.start_file("fabric.mod.json", opts).unwrap();
        let json = format!(
            r#"{{"schemaVersion":1,"id":"{}","name":"{}","version":"2.0.0","depends":{{"minecraft":"{}"}}}}"#,
            mod_id, name, mc_version
        );
        zip.write_all(json.as_bytes()).unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn test_compatible_mod_different_version_same_mc_places_with_warning() {
        let tmp = std::env::temp_dir().join(format!("ml_compat_ok_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let dl_dir = tmp.join("Downloads");
        let game = tmp.join(".minecraft");
        std::fs::create_dir_all(&dl_dir).unwrap();
        std::fs::create_dir_all(&game).unwrap();

        // マニフェストは 6.0.0-beta.32 を期待しているが、ユーザーは同じ MC 1.21.1 の beta.34 を手動DLしたケース
        let dl_jar = dl_dir.join("journeymap-fabric-1.21.1-6.0.0-beta.34.jar");
        write_fabric_jar(&dl_jar, "journeymap", "JourneyMap", "1.21.1");

        let mut target = make_target("journeymap-fabric-1.21.1-6.0.0-beta.32.jar", "mods", b"older-version-bytes");
        target.project_name = Some("JourneyMap".into());
        target.mc_version = Some("1.21.1".into());
        target.loader_kind = Some("fabric".into());

        let mut log = Vec::new();
        let (placed, remaining) = scan_and_place(&dl_dir, &game, vec![target], &mut log);
        assert_eq!(placed.len(), 1);
        assert!(placed[0].warning.is_some(), "別バージョン配置には小さな警告が付くこと");
        assert_eq!(remaining.len(), 0);
        assert!(game.join("mods/journeymap-fabric-1.21.1-6.0.0-beta.34.jar").exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_wrong_mc_version_is_rejected() {
        let tmp = std::env::temp_dir().join(format!("ml_compat_mc_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let dl_dir = tmp.join("Downloads");
        let game = tmp.join(".minecraft");
        std::fs::create_dir_all(&dl_dir).unwrap();
        std::fs::create_dir_all(&game).unwrap();

        // MC 1.20.1 用を間違えて落とした場合は拒否する
        let dl_jar = dl_dir.join("journeymap-fabric-1.20.1-5.10.0.jar");
        write_fabric_jar(&dl_jar, "journeymap", "JourneyMap", "1.20.1");

        let mut target = make_target("journeymap-fabric-1.21.1-6.0.0-beta.32.jar", "mods", b"older-version-bytes");
        target.project_name = Some("JourneyMap".into());
        target.mc_version = Some("1.21.1".into());
        target.loader_kind = Some("fabric".into());

        let mut log = Vec::new();
        let (placed, remaining) = scan_and_place(&dl_dir, &game, vec![target], &mut log);
        assert_eq!(placed.len(), 0);
        assert_eq!(remaining.len(), 1);
        assert!(dl_jar.exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_scan_and_place_hash_match() {
        let tmp = std::env::temp_dir().join(format!("ml_watch_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let dl_dir = tmp.join("Downloads");
        let game = tmp.join(".minecraft");
        std::fs::create_dir_all(&dl_dir).unwrap();
        std::fs::create_dir_all(&game).unwrap();

        let content_a = b"fake jar content A";
        let content_b = b"another jar B";

        // ダウンロードフォルダに jar を配置 (ブラウザDL完了を模擬)
        std::fs::write(dl_dir.join("some-random-name-1.0.jar"), content_a).unwrap();
        std::fs::write(dl_dir.join("totally-different-name.jar"), content_b).unwrap();
        // 一致しないファイル (触られてはいけない)
        std::fs::write(dl_dir.join("unrelated.jar"), b"no match here").unwrap();
        // ダウンロード中ファイル (スキップされるべき)
        std::fs::write(dl_dir.join("downloading.jar.crdownload"), content_a).unwrap();

        let targets = vec![
            make_target("mod-a.jar", "mods", content_a),
            make_target("mod-b.jar", "mods", content_b),
        ];

        let mut log = Vec::new();
        let (placed, remaining) = scan_and_place(&dl_dir, &game, targets, &mut log);

        // ハッシュ一致のみで判定 → ランダムなファイル名でも正しく配置される
        assert_eq!(placed.len(), 2, "placed: {:?}", placed);
        assert!(game.join("mods/mod-a.jar").exists());
        assert!(game.join("mods/mod-b.jar").exists());
        // 内容が一致
        assert_eq!(std::fs::read(game.join("mods/mod-a.jar")).unwrap(), content_a);
        // 未一致ファイルは無傷
        assert!(dl_dir.join("unrelated.jar").exists());
        // 残りは 0
        assert_eq!(remaining.len(), 0);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_scan_and_place_ignores_partial_files() {
        let tmp = std::env::temp_dir().join(format!("ml_watch_p_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let dl_dir = tmp.join("Downloads");
        let game = tmp.join(".minecraft");
        std::fs::create_dir_all(&dl_dir).unwrap();
        std::fs::create_dir_all(&game).unwrap();

        let content = b"partial content";
        // .part / .tmp は拡張子が jar でないのでスキップ (ブラウザがリネームするまで待つ)
        std::fs::write(dl_dir.join("file.jar.part"), content).unwrap();
        std::fs::write(dl_dir.join("file.tmp"), content).unwrap();

        let targets = vec![make_target("mod.jar", "mods", content)];
        let mut log = Vec::new();
        let (placed, _) = scan_and_place(&dl_dir, &game, targets, &mut log);
        assert_eq!(placed.len(), 0);
        assert!(!game.join("mods/mod.jar").exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_place_files_multiple() {
        let tmp = std::env::temp_dir().join(format!("ml_place_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let game = tmp.join(".minecraft");
        std::fs::create_dir_all(&game).unwrap();

        let content = b"dragged jar";
        let src = tmp.join("picked-file.jar");
        std::fs::write(&src, content).unwrap();

        let targets = vec![make_target("placed-mod.jar", "shaderpacks", content)];
        let rt = tokio::runtime::Runtime::new().unwrap();
        let result = rt.block_on(place_files(vec![src.clone()], targets, game.clone())).unwrap();

        assert_eq!(result.placed.len(), 1);
        assert!(game.join("shaderpacks/placed-mod.jar").exists());
        assert!(!src.exists(), "元ファイルは移動(消滅)しているべき");
        assert_eq!(result.failed.len(), 0);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_place_files_hash_mismatch_rejected() {
        let tmp = std::env::temp_dir().join(format!("ml_place_x_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        let game = tmp.join(".minecraft");
        std::fs::create_dir_all(&game).unwrap();

        let src = tmp.join("bad.jar");
        std::fs::write(&src, b"malicious or wrong file").unwrap();

        let targets = vec![make_target("mod.jar", "mods", b"expected content")];
        let rt = tokio::runtime::Runtime::new().unwrap();
        let result = rt.block_on(place_files(vec![src.clone()], targets, game.clone())).unwrap();

        assert_eq!(result.placed.len(), 0);
        assert_eq!(result.failed.len(), 1);
        // ハッシュ不一致のファイルは元の場所に残る (削除されない)
        assert!(src.exists());
        assert!(!game.join("mods/mod.jar").exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_is_partial() {
        assert!(is_partial("file.jar.crdownload"));
        assert!(is_partial("file.jar.part"));
        assert!(is_partial("FILE.TMP"));
        assert!(!is_partial("file.jar"));
    }
}
