import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { manifestMods, hasManifest, loaderLabel, manualLoaderOverride } from '../src/manifest-utils.js';

const loader = { kind: 'fabric', mc_version: '1.21.1', loader_version: '0.16.9' };

test('supports v1 arrays and v2 objects without losing loader metadata', () => {
  const mods = [{ file_name: 'a.jar' }];
  assert.equal(manifestMods(mods), mods);
  const v2 = { format_version: 2, loader, mods };
  assert.equal(manifestMods(v2), mods);
  assert.equal(v2.loader, loader);
  assert.equal(hasManifest(v2), true);
  assert.equal(hasManifest([]), false);
  assert.equal(hasManifest({ format_version: 2, mods: [] }), true);
  assert.equal(hasManifest({ mods: [] }), true);
});

test('loader-only manifests and manual overrides are supported', () => {
  assert.equal(hasManifest({ format_version: 2, loader, mods: [] }), true);
  assert.deepEqual(manualLoaderOverride('neoforge', ' 1.21.1 ', ' 21.1.209 '), { kind: 'neoforge', mc_version: '1.21.1', loader_version: '21.1.209' });
  assert.deepEqual(manualLoaderOverride('vanilla', '1.20.1', 'ignored'), { kind: 'vanilla', mc_version: '1.20.1', loader_version: null });
  assert.equal(manualLoaderOverride('none', '', ''), null);
  assert.equal(manualLoaderOverride('auto', '', ''), null);
});

test('loader labels include pinned versions and Quilt', () => {
  assert.equal(loaderLabel(loader), 'Fabric / 1.21.1 / 0.16.9');
  assert.equal(loaderLabel({ kind: 'quilt', mc_version: '1.20.4' }), 'Quilt / 1.20.4');
  assert.equal(loaderLabel(null), '');
});

test('all locales contain the loader and workspace UI keys', () => {
  const japanese = JSON.parse(fs.readFileSync('src/i18n/ja.json', 'utf8'));
  const workspace = Object.keys(japanese).filter(k => /^(hero|pack|profiles)\./.test(k));
  const keys = [...workspace, 'launcher.override_mc', 'launcher.override_version', 'launcher.java_required', 'generate.loader_auto', 'generate.loader_result', 'sync.loader_open', 'summary.up_to_date', 'launcher.profiles_root', 'launcher.reset_root', 'launcher.profiles_root_hint', 'launcher.official_title', 'launcher.official_hint', 'summary.official', 'header.workspace'];
  for (const file of fs.readdirSync('src/i18n')) {
    if (!file.endsWith('.json')) continue;
    const data = JSON.parse(fs.readFileSync(`src/i18n/${file}`, 'utf8'));
    for (const key of keys) assert.ok(data[key], `${file}: ${key}`);
  }
});
