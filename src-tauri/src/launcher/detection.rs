use std::collections::BTreeSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde_json::Value;
use zip::ZipArchive;

use crate::manifest::{LoaderInfo, LoaderKind, ManifestV2};

#[derive(Default, Debug)]
pub struct ModMetadata {
    pub mod_id: Option<String>,
    pub name: Option<String>,
    pub kind: Option<LoaderKind>,
    pub mc_version: Option<String>,
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn exact_mc(value: &Value) -> Option<String> {
    match value {
        Value::String(s) => {
            let s = s.trim().strip_prefix('=').unwrap_or(s.trim());
            ManifestV2::validate_mc_version(s).then(|| s.to_string())
        }
        Value::Array(items) => {
            let mut versions = items.iter().filter_map(exact_mc).collect::<BTreeSet<_>>();
            if versions.len() == 1 { versions.pop_first() } else { None }
        }
        Value::Object(map) => map.get("versions").or_else(|| map.get("version")).and_then(exact_mc),
        _ => None,
    }
}

fn exact_forge_mc(s: &str) -> Option<String> {
    let s = s.trim();
    if ManifestV2::validate_mc_version(s) { return Some(s.to_string()); }
    let inner = s.strip_prefix('[')?.strip_suffix(']')?;
    let mut parts = inner.split(',');
    let first = parts.next()?.trim();
    if let Some(second) = parts.next() {
        if parts.next().is_some() || first != second.trim() { return None; }
    }
    ManifestV2::validate_mc_version(first).then(|| first.to_string())
}

pub fn inspect_mod(path: &Path) -> ModMetadata {
    let mut out = ModMetadata::default();
    let Ok(file) = fs::File::open(path) else { return out; };
    let Ok(mut archive) = ZipArchive::new(file) else { return out; };
    let mut read = |name: &str| -> Option<String> {
        let mut entry = archive.by_name(name).ok()?;
        let mut content = String::new();
        entry.read_to_string(&mut content).ok()?;
        Some(content)
    };

    if let Some(content) = read("quilt.mod.json") {
        out.kind = Some(LoaderKind::Quilt);
        if let Ok(json) = serde_json::from_str::<Value>(&content) {
            out.mod_id = json.pointer("/quilt_loader/id").and_then(Value::as_str).map(str::to_string);
            out.name = json.pointer("/quilt_loader/metadata/name").and_then(Value::as_str)
                .or_else(|| json.get("name").and_then(Value::as_str)).map(str::to_string);
            if let Some(deps) = json.pointer("/quilt_loader/depends") {
                out.mc_version = match deps {
                    Value::Object(map) => map.get("minecraft").and_then(exact_mc),
                    Value::Array(items) => items.iter().find(|i| i.get("id").and_then(Value::as_str) == Some("minecraft"))
                        .and_then(|i| i.get("versions")).and_then(exact_mc),
                    _ => None,
                };
            }
        }
        return out;
    }
    if let Some(content) = read("fabric.mod.json") {
        out.kind = Some(LoaderKind::Fabric);
        if let Ok(json) = serde_json::from_str::<Value>(&content) {
            out.mod_id = json.get("id").and_then(Value::as_str).map(str::to_string);
            out.name = json.get("name").and_then(Value::as_str).map(str::to_string);
            out.mc_version = json.pointer("/depends/minecraft").and_then(exact_mc);
        }
        return out;
    }

    for (path, kind) in [
        ("META-INF/neoforge.mods.toml", LoaderKind::NeoForge),
        ("neoforge.mods.toml", LoaderKind::NeoForge),
        ("META-INF/mods.toml", LoaderKind::Forge),
        ("mods.toml", LoaderKind::Forge),
    ] {
        if let Some(content) = read(path) {
            out.kind = Some(kind);
            if let Ok(toml) = content.parse::<toml::Value>() {
                let mods = toml.get("mods").and_then(toml::Value::as_array);
                if let Some(first) = mods.and_then(|m| m.first()) {
                    let mod_id = first.get("modId").and_then(toml::Value::as_str);
                    out.mod_id = mod_id.map(str::to_string);
                    out.name = first.get("displayName").and_then(toml::Value::as_str)
                        .or(mod_id).map(str::to_string);
                    if let Some(deps) = mod_id.and_then(|id| toml.get("dependencies").and_then(|d| d.get(id)))
                        .and_then(toml::Value::as_array) {
                        out.mc_version = deps.iter().find(|d| d.get("modId").and_then(toml::Value::as_str) == Some("minecraft"))
                            .and_then(|d| d.get("versionRange")).and_then(toml::Value::as_str).and_then(exact_forge_mc);
                    }
                }
            }
            return out;
        }
    }
    if let Some(content) = read("mcmod.info") {
        out.kind = Some(LoaderKind::Forge);
        if let Ok(json) = serde_json::from_str::<Value>(&content) {
            let entry = json.as_array().and_then(|a| a.first()).or_else(|| json.get("modList").and_then(Value::as_array).and_then(|a| a.first()));
            out.mod_id = entry.and_then(|e| e.get("modid")).and_then(Value::as_str).map(str::to_string);
            out.name = entry.and_then(|e| e.get("name")).and_then(Value::as_str).map(str::to_string);
            out.mc_version = entry.and_then(|e| e.get("mcversion")).and_then(exact_mc);
        }
    }
    out
}

fn strip_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    s.get(..prefix.len()).filter(|p| p.eq_ignore_ascii_case(prefix)).and_then(|_| s.get(prefix.len()..))
}

/// NeoForge's Maven version is not the Minecraft version: 21.1.x → 1.21.1, 26.1.x → 26.1.
pub fn neoforge_mc(version: &str) -> Option<String> {
    let version = version.split('-').next()?;
    let parts: Vec<_> = version.split('.').collect();
    if parts.len() < 2 || parts.iter().any(|p| p.is_empty() || !p.bytes().all(|b| b.is_ascii_digit())) { return None; }
    let major = parts[0].parse::<u32>().ok()?;
    let minor = parts[1].parse::<u32>().ok()?;
    if major == 1 && parts.len() >= 3 {
        let mc = format!("{}.{}.{}", major, minor, parts[2]);
        return ManifestV2::validate_mc_version(&mc).then_some(mc);
    }
    let mc = if major >= 26 { format!("{}.{}", major, minor) } else if major >= 20 && minor == 0 { format!("1.{}", major) } else if major >= 20 { format!("1.{}.{}", major, minor) } else { return None; };
    ManifestV2::validate_mc_version(&mc).then_some(mc)
}

fn info(kind: LoaderKind, mc: &str, version: Option<&str>) -> Option<LoaderInfo> {
    if !ManifestV2::validate_mc_version(mc) || version.is_some_and(|v| !ManifestV2::validate_version(v)) { return None; }
    Some(LoaderInfo { kind, mc_version: mc.into(), loader_version: version.map(str::to_string) })
}

fn split_loader_mc(s: &str) -> Option<(&str, &str)> {
    s.rmatch_indices('-').find_map(|(i, _)| {
        let (loader, mc) = (&s[..i], &s[i + 1..]);
        (ManifestV2::validate_version(loader) && ManifestV2::validate_mc_version(mc)).then_some((loader, mc))
    })
}

fn forge_parts(s: &str) -> Option<(&str, &str)> {
    if let Some(rest) = strip_ci(s, "forge-") {
        for (i, _) in rest.match_indices('-') {
            let (mc, version) = (&rest[..i], &rest[i + 1..]);
            if ManifestV2::validate_mc_version(mc) && ManifestV2::validate_version(version) { return Some((mc, version)); }
        }
    }
    for (i, _) in s.match_indices('-') {
        let mc = &s[..i];
        if !ManifestV2::validate_mc_version(mc) { continue; }
        let Some(rest) = strip_ci(&s[i + 1..], "forge") else { continue; };
        let rest = rest.strip_prefix('-').unwrap_or(rest);
        let rest = if rest.starts_with(mc) && rest.as_bytes().get(mc.len()) == Some(&b'-') { &rest[mc.len() + 1..] } else { rest };
        if ManifestV2::validate_version(rest) { return Some((mc, rest)); }
    }
    None
}

/// 公式ランチャーの versions/<id> とプロファイルの lastVersionId を解釈する。
pub fn parse_version_id(id: &str) -> Option<LoaderInfo> {
    for (prefix, kind) in [("fabric-loader-", LoaderKind::Fabric), ("quilt-loader-", LoaderKind::Quilt)] {
        if let Some(rest) = strip_ci(id, prefix) {
            if let Some((version, mc)) = split_loader_mc(rest) { return info(kind, mc, Some(version)); }
        }
    }
    if let Some(rest) = strip_ci(id, "neoforge-") {
        if let Some((mc, version)) = rest.match_indices('-').find_map(|(i, _)| {
            let (mc, version) = (&rest[..i], &rest[i + 1..]);
            (ManifestV2::validate_mc_version(mc) && ManifestV2::validate_version(version)).then_some((mc, version))
        }) { return info(LoaderKind::NeoForge, mc, Some(version)); }
        if let Some(mc) = neoforge_mc(rest) { return info(LoaderKind::NeoForge, &mc, Some(rest)); }
    }
    for (i, _) in id.match_indices('-') {
        let mc = &id[..i];
        if !ManifestV2::validate_mc_version(mc) { continue; }
        if let Some(rest) = strip_ci(&id[i + 1..], "neoforge-") {
            if ManifestV2::validate_version(rest) { return info(LoaderKind::NeoForge, mc, Some(rest)); }
        }
    }
    if let Some((mc, version)) = forge_parts(id) { return info(LoaderKind::Forge, mc, Some(version)); }
    if ManifestV2::validate_mc_version(id) { return info(LoaderKind::Vanilla, id, None); }
    None
}

pub fn version_info(dir: &Path) -> Option<LoaderInfo> {
    let name = dir.file_name()?.to_str()?;
    let json = read_json(&dir.join(format!("{}.json", name)));
    let id = json.as_ref().and_then(|v| v.get("id")).and_then(Value::as_str).unwrap_or(name);
    let mut parsed = parse_version_id(id).or_else(|| parse_version_id(name));
    if let Some(value) = &json {
        let inherited = value.get("inheritsFrom").and_then(Value::as_str).filter(|s| ManifestV2::validate_mc_version(s));
        if let Some(libraries) = value.get("libraries").and_then(Value::as_array) {
            for lib in libraries.iter().filter_map(|l| l.get("name").and_then(Value::as_str)) {
                let mut parts = lib.split(':');
                let group = parts.next();
                let artifact = parts.next();
                let version = parts.next().filter(|v| ManifestV2::validate_version(v));
                let kind = match (group, artifact) {
                    (Some("net.neoforged"), Some("forge" | "neoforge")) => Some(LoaderKind::NeoForge),
                    (Some("net.minecraftforge"), Some("forge")) => Some(LoaderKind::Forge),
                    (Some("net.fabricmc"), Some("fabric-loader")) => Some(LoaderKind::Fabric),
                    (Some("org.quiltmc"), Some("quilt-loader")) => Some(LoaderKind::Quilt),
                    _ => None,
                };
                let Some(kind) = kind else { continue; };
                if parsed.is_none() {
                    let mc = inherited.map(str::to_string).or_else(|| version.and_then(|v| {
                        if kind == LoaderKind::NeoForge { neoforge_mc(v) } else { v.split('-').next().filter(|s| ManifestV2::validate_mc_version(s)).map(str::to_string) }
                    }));
                    if let Some(mc) = mc { parsed = info(kind, &mc, version); }
                }
                if let Some(loader) = &mut parsed {
                    if kind == LoaderKind::NeoForge && matches!(loader.kind, LoaderKind::Forge | LoaderKind::NeoForge) { loader.kind = kind; }
                    if loader.kind == LoaderKind::Vanilla { loader.kind = kind; }
                    if loader.kind == kind {
                        if let Some(v) = version {
                            let prefix = format!("{}-", loader.mc_version);
                            loader.loader_version = Some(v.strip_prefix(&prefix).unwrap_or(v).to_string());
                        }
                    }
                }
                if parsed.is_some() { break; }
            }
        }
        if let Some(loader) = &mut parsed {
            if let Some(mc) = inherited { loader.mc_version = mc.to_string(); }
        }
    }
    parsed
}

fn same_path(a: &Path, b: &Path) -> bool {
    if let (Ok(a), Ok(b)) = (fs::canonicalize(a), fs::canonicalize(b)) { return a == b; }
    if cfg!(windows) { a.to_string_lossy().eq_ignore_ascii_case(&b.to_string_lossy()) } else { a == b }
}

fn launcher_candidates(game_root: &Path, game_dir: &Path) -> (Option<LoaderInfo>, Vec<(bool, LoaderInfo)>) {
    let mut selected = None;
    let mut ordered = Vec::new();
    let Some(json) = read_json(&super::profiles::profiles_path(game_root)) else { return (selected, ordered); };
    let Some(profiles) = json.get("profiles").and_then(Value::as_object) else { return (selected, ordered); };
    let selected_key = json.get("selectedProfile").and_then(Value::as_str);
    let mut values = Vec::new();
    for (key, p) in profiles {
        let Some(id) = p.get("lastVersionId").and_then(Value::as_str) else { continue; };
        let info = if let Some(info) = version_info(&game_root.join("versions").join(id)) { info } else { match parse_version_id(id) { Some(info) => info, None => continue } };
        let game_match = match p.get("gameDir").and_then(Value::as_str) {
            Some(s) => same_path(Path::new(s), game_dir),
            None => same_path(game_root, game_dir),
        };
        if selected_key == Some(key.as_str()) && game_match { selected = Some(info.clone()); }
        let timestamp = p.get("lastUsed").and_then(Value::as_str).unwrap_or("").to_string();
        values.push((game_match, timestamp, info));
    }
    values.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    ordered = values.into_iter().map(|(matched, _, i)| (matched, i)).collect();
    (selected, ordered)
}

fn versions(game_root: &Path) -> Vec<LoaderInfo> {
    let Ok(entries) = fs::read_dir(game_root.join("versions")) else { return Vec::new(); };
    let mut result = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() { continue; }
        if let Some(info) = version_info(&path) { result.push(info); }
    }
    result
}

fn unique(candidates: &[LoaderInfo]) -> Option<LoaderInfo> {
    let first = candidates.first()?;
    if candidates.iter().any(|i| i.kind != first.kind || i.mc_version != first.mc_version) { return None; }
    let versions = candidates.iter().filter_map(|i| i.loader_version.as_ref()).collect::<BTreeSet<_>>();
    let mut result = first.clone();
    if versions.len() != 1 || candidates.iter().any(|i| i.loader_version.is_none()) { result.loader_version = None; }
    Some(result)
}

fn root_for(game_dir: &Path) -> PathBuf {
    if let Ok(profile) = super::profiles::read_managed_profile(game_dir) { return PathBuf::from(profile.game_root); }
    if game_dir.parent().and_then(|p| p.file_name()).and_then(|p| p.to_str()) == Some("profiles") {
        if let Some(root) = game_dir.parent().and_then(Path::parent) {
            if super::profiles::profiles_path(root).exists() || root.join("versions").is_dir() { return root.to_path_buf(); }
        }
    }
    game_dir.to_path_buf()
}

/// 優先順位: 選択済み/同一 gameDir のプロファイル → 一意な versions → JAR のメタデータ。
/// 複数の候補が競合し、MC が確定できない場合は推測せず None を返す。
pub fn detect_loader(game_dir: &Path) -> Option<LoaderInfo> {
    if let Ok(profile) = super::profiles::read_managed_profile(game_dir) { if let Some(loader) = profile.loader { return Some(loader); } }
    let root = root_for(game_dir);
    let (selected, profiles) = launcher_candidates(&root, game_dir);
    let versions = versions(&root);
    if let Some(info) = selected.as_ref().filter(|i| i.kind != LoaderKind::Vanilla) { return Some(info.clone()); }
    if let Some((_, info)) = profiles.iter().find(|(matched, i)| *matched && i.kind != LoaderKind::Vanilla) { return Some(info.clone()); }
    if selected.is_none() {
        let candidates = profiles.iter().filter(|(matched, i)| *matched && i.kind != LoaderKind::Vanilla).map(|(_, i)| i.clone()).collect::<Vec<_>>();
        if let Some(info) = unique(&candidates) { return Some(info); }
    }

    let mut jars = Vec::new();
    let mut has_mod_jars = false;
    if let Ok(entries) = fs::read_dir(game_dir.join("mods")) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() || !path.extension().and_then(|e| e.to_str()).is_some_and(|e| e.eq_ignore_ascii_case("jar")) { continue; }
            has_mod_jars = true;
            let meta = inspect_mod(&path);
            if meta.kind.is_some() { jars.push(meta); }
        }
    }
    if !has_mod_jars { if let Some(info) = selected.as_ref().filter(|i| i.kind == LoaderKind::Vanilla) { return Some(info.clone()); } }
    let jar_kinds = jars.iter().filter_map(|j| j.kind).collect::<BTreeSet<_>>();
    let jar_mcs = jars.iter().filter_map(|j| j.mc_version.as_ref()).cloned().collect::<BTreeSet<_>>();
    let known = versions.iter().filter(|i| i.kind != LoaderKind::Vanilla).cloned().collect::<Vec<_>>();
    if jar_kinds.len() == 1 {
        let kind = *jar_kinds.first()?;
        let matching = known.iter().filter(|i| i.kind == kind && (jar_mcs.len() != 1 || jar_mcs.contains(&i.mc_version))).cloned().collect::<Vec<_>>();
        if let Some(info) = unique(&matching) { return Some(info); }
    }
    if jar_kinds.len() != 1 { if let Some(info) = unique(&known) { return Some(info); } }
    let mc = if jar_mcs.len() == 1 { jar_mcs.first().cloned() }
        else if let Some(info) = selected.as_ref().filter(|i| i.kind == LoaderKind::Vanilla) { Some(info.mc_version.clone()) }
        else { unique(&versions.iter().filter(|i| i.kind == LoaderKind::Vanilla).cloned().collect::<Vec<_>>()).map(|i| i.mc_version) };
    if jar_kinds.len() == 1 {
        if let Some(mc) = mc { return info(*jar_kinds.first()?, &mc, None); }
    }
    if !has_mod_jars { return selected.filter(|i| i.kind == LoaderKind::Vanilla).or_else(|| unique(&versions.iter().filter(|i| i.kind == LoaderKind::Vanilla).cloned().collect::<Vec<_>>())); }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn fixture() -> PathBuf {
        let path = std::env::temp_dir().join(format!("ml-loader-detect-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn version(root: &Path, id: &str, json: Option<Value>) {
        let dir = root.join("versions").join(id);
        fs::create_dir_all(&dir).unwrap();
        if let Some(json) = json { fs::write(dir.join(format!("{}.json", id)), serde_json::to_vec(&json).unwrap()).unwrap(); }
    }

    fn jar(root: &Path, name: &str, file: &str, content: &str) {
        let dir = root.join("mods"); fs::create_dir_all(&dir).unwrap();
        let mut zip = ZipWriter::new(fs::File::create(dir.join(name)).unwrap());
        zip.start_file(file, SimpleFileOptions::default()).unwrap();
        zip.write_all(content.as_bytes()).unwrap(); zip.finish().unwrap();
    }

    #[test]
    fn parses_fabric_quilt_forge_and_neoforge_ids() {
        for (id, kind, mc, version) in [
            ("fabric-loader-0.16.9-1.21.1", LoaderKind::Fabric, "1.21.1", "0.16.9"),
            ("quilt-loader-0.29.1-beta.7-1.20.4", LoaderKind::Quilt, "1.20.4", "0.29.1-beta.7"),
            ("forge-1.20.1-47.4.0", LoaderKind::Forge, "1.20.1", "47.4.0"),
            ("1.20.1-forge-47.4.0", LoaderKind::Forge, "1.20.1", "47.4.0"),
            ("1.12.2-forge1.12.2-14.23.5.2860", LoaderKind::Forge, "1.12.2", "14.23.5.2860"),
            ("neoforge-21.1.209", LoaderKind::NeoForge, "1.21.1", "21.1.209"),
            ("neoforge-21.0.167", LoaderKind::NeoForge, "1.21", "21.0.167"),
            ("neoforge-26.1.2", LoaderKind::NeoForge, "26.1", "26.1.2"),
        ] {
            assert_eq!(parse_version_id(id), info(kind, mc, Some(version)), "{id}");
        }
        assert_eq!(parse_version_id("1.21.1"), info(LoaderKind::Vanilla, "1.21.1", None));
        assert!(parse_version_id("latest-release").is_none());
    }

    #[test]
    fn active_profile_takes_priority_and_legacy_neoforge_is_distinguished() {
        let root = fixture();
        let legacy = "1.20.1-forge-47.1.106";
        version(&root, legacy, Some(serde_json::json!({"id": legacy, "inheritsFrom":"1.20.1", "libraries":[{"name":"net.neoforged:forge:1.20.1-47.1.106"}]})));
        version(&root, "fabric-loader-0.16.9-1.21.1", None);
        fs::write(root.join("launcher_profiles.json"), serde_json::json!({"selectedProfile":"active", "profiles":{"active":{"lastVersionId":legacy},"other":{"lastVersionId":"fabric-loader-0.16.9-1.21.1"}}}).to_string()).unwrap();
        assert_eq!(detect_loader(&root), info(LoaderKind::NeoForge, "1.20.1", Some("47.1.106")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn jar_fallback_requires_an_unambiguous_minecraft_version() {
        let root = fixture();
        jar(&root, "random.jar", "fabric.mod.json", r#"{"name":"Example","depends":{"minecraft":"1.21.1"}}"#);
        assert_eq!(detect_loader(&root), info(LoaderKind::Fabric, "1.21.1", None));
        fs::remove_dir_all(&root).unwrap();
        let root = fixture();
        jar(&root, "random.jar", "fabric.mod.json", r#"{"name":"Example","depends":{"minecraft":">=1.20"}}"#);
        assert!(detect_loader(&root).is_none());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn custom_version_ids_can_be_identified_from_libraries() {
        let root = fixture();
        version(&root, "custom-profile", Some(serde_json::json!({"id":"custom-profile","inheritsFrom":"1.21.1","libraries":[{"name":"net.fabricmc:fabric-loader:0.16.9"}]})));
        assert_eq!(detect_loader(&root), info(LoaderKind::Fabric, "1.21.1", Some("0.16.9")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn isolated_game_dir_ignores_an_unrelated_selected_profile() {
        let root = fixture();
        let isolated = root.join("profiles").join("example"); fs::create_dir_all(&isolated).unwrap();
        let fabric = "fabric-loader-0.16.9-1.21.1"; let forge = "forge-1.20.1-47.4.0";
        version(&root, fabric, None); version(&root, forge, None);
        fs::write(root.join("launcher_profiles.json"), serde_json::json!({"selectedProfile":"global","profiles":{"global":{"lastVersionId":forge},"local":{"lastVersionId":fabric,"gameDir":isolated}}}).to_string()).unwrap();
        assert_eq!(detect_loader(&isolated), info(LoaderKind::Fabric, "1.21.1", Some("0.16.9")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn jar_loader_is_not_overridden_by_an_unrelated_installed_loader() {
        let root = fixture();
        version(&root, "forge-1.20.1-47.4.0", None);
        jar(&root, "fabric.jar", "fabric.mod.json", r#"{"depends":{"minecraft":"1.21.1"}}"#);
        assert_eq!(detect_loader(&root), info(LoaderKind::Fabric, "1.21.1", None));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn jar_exact_mc_restricts_global_versions() {
        let root = fixture();
        version(&root, "fabric-loader-0.15.0-1.20.1", None);
        jar(&root, "fabric.jar", "fabric.mod.json", r#"{"depends":{"minecraft":"1.21.1"}}"#);
        assert_eq!(detect_loader(&root), info(LoaderKind::Fabric, "1.21.1", None));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn ambiguous_versions_are_not_guessed() {
        let root = fixture();
        version(&root, "fabric-loader-0.16.9-1.21.1", None);
        version(&root, "forge-1.20.1-47.4.0", None);
        assert!(detect_loader(&root).is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
