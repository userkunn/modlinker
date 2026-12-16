use std::path::{Path, PathBuf};
use std::process::Command;

/// ModLinker-managed launch configurations live directly under the user's home directory.
/// The official launcher's data remains separate in `.minecraft` (or its platform equivalent).
pub fn default_profiles_root() -> Result<PathBuf, String> {
    dirs::home_dir().map(|home| home.join("minecraft")).ok_or_else(|| "ユーザーホームを特定できませんでした。".to_string())
}

pub fn ensure_default_profiles_root() -> Result<PathBuf, String> {
    let path = default_profiles_root()?;
    std::fs::create_dir_all(&path).map_err(|e| format!("起動構成フォルダを作成できません: {}: {}", path.display(), e))?;
    Ok(path)
}

pub fn official_game_root() -> Result<PathBuf, String> {
    let mut candidates = Vec::new();
    #[cfg(target_os = "windows")]
    {
        if let Some(data) = dirs::data_dir() { candidates.push(data.join(".minecraft")); }
        if let Some(local) = dirs::data_local_dir() {
            candidates.push(local.join("Packages").join("Microsoft.4297127D64EC6_8wekyb3d8bbwe").join("LocalCache").join("Local"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        if let Some(home) = dirs::home_dir() { candidates.push(home.join("Library").join("Application Support").join("minecraft")); }
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(home) = dirs::home_dir() { candidates.push(home.join(".minecraft")); }
    }
    if let Some(found) = candidates.iter().find(|path| path.join("launcher_profiles.json").exists() || path.join("launcher_profiles_microsoft_store.json").exists() || path.join("versions").is_dir()) {
        return Ok(found.clone());
    }
    // Store data may exist even before its profiles file is written.
    if let Some(found) = candidates.iter().find(|path| path.is_dir()) { return Ok(found.clone()); }
    candidates.into_iter().next().ok_or_else(|| "公式 Minecraft データフォルダを特定できませんでした。".to_string())
}

pub fn managed_profile_dir(root: &Path, name: &str) -> PathBuf {
    let base = super::profiles::safe_dir_name(name);
    let candidate = root.join(&base);
    if !candidate.exists() { return candidate; }
    if candidate.is_symlink() { return root.join(format!("{}-{}", base, super::profiles::profile_key_for(name).rsplit('-').next().unwrap_or("profile"))); }
    if let Ok(data) = std::fs::read(super::profiles::managed_profile_path(&candidate)) {
        if let Ok(profile) = serde_json::from_slice::<super::profiles::ManagedProfile>(&data) {
            if profile.name == name { return candidate; }
        }
    }
    let key = super::profiles::profile_key_for(name);
    root.join(format!("{}-{}", base, key.rsplit('-').next().unwrap_or("profile")))
}

pub fn ensure_game_root(path: &Path) -> Result<(), String> {
    std::fs::create_dir_all(path).map_err(|e| format!("ゲームデータフォルダを作成できません: {}: {}", path.display(), e))
}

pub fn open_folder(path: &Path) -> Result<(), String> {
    if !path.is_dir() { return Err(format!("フォルダが見つかりません: {}", path.display())); }
    open::that(path).map_err(|e| format!("フォルダを開けません: {}", e))
}

/// Starts the official launcher, never a Microsoft authentication flow. No account/token files are read.
/// The classic launcher supports --workDir; the Microsoft Store build does not and is opened normally.
pub fn open_official_launcher(game_root: Option<&Path>) -> Result<(), String> {
    let root = game_root.map(Path::to_path_buf).unwrap_or(official_game_root()?);
    #[cfg(target_os = "windows")]
    {
        let mut candidates = Vec::new();
        for (var, suffix) in [("ProgramFiles(x86)", "Minecraft Launcher"), ("ProgramFiles", "Minecraft Launcher"), ("LOCALAPPDATA", "Programs/Minecraft Launcher"), ("ProgramFiles(x86)", "Minecraft/MinecraftLauncher")] {
            if let Some(base) = std::env::var_os(var) { candidates.push(PathBuf::from(base).join(suffix).join("MinecraftLauncher.exe")); }
        }
        if let Some(exe) = candidates.iter().find(|p| p.is_file()) {
            return spawn_classic(exe, &root);
        }
        let store = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).map(|p| p.join("Packages").join("Microsoft.4297127D64EC6_8wekyb3d8bbwe"));
        if store.as_ref().is_some_and(|p| p.exists()) {
            let explorer = std::env::var_os("WINDIR").map(PathBuf::from).unwrap_or_else(|| PathBuf::from("C:\\Windows")).join("explorer.exe");
            return Command::new(explorer).arg("shell:AppsFolder\\Microsoft.4297127D64EC6_8wekyb3d8bbwe!Minecraft").spawn().map(|_| ()).map_err(|e| format!("公式 Minecraft ランチャーを開けません: {}", e));
        }
        return Err("公式 Minecraft ランチャーが見つかりません。公式サイトからインストールしてください。".into());
    }
    #[cfg(target_os = "macos")]
    {
        let candidates = [PathBuf::from("/Applications/Minecraft.app"), dirs::home_dir().unwrap_or_default().join("Applications/Minecraft.app")];
        if let Some(app) = candidates.iter().find(|p| p.exists()) {
            let exe = app.join("Contents/MacOS/launcher");
            if exe.is_file() { return spawn_classic(&exe, &root); }
            return Command::new("open").arg(app).spawn().map(|_| ()).map_err(|e| e.to_string());
        }
        return Err("公式 Minecraft ランチャーが見つかりません。公式サイトからインストールしてください。".into());
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        if let Some(exe) = ["/usr/bin/minecraft-launcher", "/usr/local/bin/minecraft-launcher", "/opt/minecraft-launcher/minecraft-launcher"].iter().map(Path::new).find(|p| p.is_file()) {
            return spawn_classic(exe, &root);
        }
        let path = std::env::var_os("PATH").unwrap_or_default();
        if let Some(exe) = std::env::split_paths(&path).map(|p| p.join("minecraft-launcher")).find(|p| p.is_file()) { return spawn_classic(&exe, &root); }
        Err("公式 Minecraft ランチャーが見つかりません。公式サイトからインストールしてください。".into())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos", all(unix, not(target_os = "macos")))))]
    { Err("このOSでは公式 Minecraft ランチャーを自動で開けません。".into()) }
}

#[cfg(any(target_os = "windows", target_os = "macos", all(unix, not(target_os = "macos"))))]
fn spawn_classic(exe: &Path, root: &Path) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    let default = official_game_root().ok();
    if default.as_deref() != Some(root) { cmd.arg("--workDir").arg(root); }
    cmd.spawn().map(|_| ()).map_err(|e| format!("公式 Minecraft ランチャーを開けません: {}", e))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn managed_profiles_are_direct_children_of_minecraft() {
        let root = Path::new("home").join("minecraft");
        assert_eq!(managed_profile_dir(&root, "My Pack"), root.join("My-Pack"));
        assert!(default_profiles_root().unwrap().ends_with("minecraft"));
    }

    #[test]
    fn colliding_names_do_not_reuse_another_profile() {
        let root = std::env::temp_dir().join(format!("ml-path-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(root.join("A-B")).unwrap();
        let first = root.join("A-B");
        let second = managed_profile_dir(&root, "A B");
        assert_ne!(first, second);
        assert_eq!(second.parent(), Some(root.as_path()));
        std::fs::remove_dir_all(root).unwrap();
    }
}
