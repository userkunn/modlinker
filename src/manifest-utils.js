export function manifestMods(manifest) {
  if (Array.isArray(manifest)) return manifest;
  return Array.isArray(manifest?.mods) ? manifest.mods : [];
}

export function hasManifest(manifest) {
  if (Array.isArray(manifest)) return manifest.length > 0;
  return Boolean(manifest && (manifest.format_version >= 2 || Array.isArray(manifest.mods) || manifest.loader));
}

export function loaderLabel(loader) {
  if (!loader) return "";
  const labels = { fabric: "Fabric", forge: "Forge", neoforge: "NeoForge", quilt: "Quilt", vanilla: "Vanilla" };
  return [labels[loader.kind] || loader.kind, loader.mc_version, loader.loader_version].filter(Boolean).join(" / ");
}

export function manualLoaderOverride(kind, mcVersion, loaderVersion = "") {
  if (!kind || kind === "auto" || kind === "none") return null;
  return {
    kind,
    mc_version: (mcVersion || "").trim(),
    loader_version: kind === "vanilla" ? null : (loaderVersion || "").trim() || null,
  };
}
