import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { GlassLayer, type GlassOptics } from './liquid-glass/glass-layer';

type SurfaceKind = 'shell' | 'panel' | 'navigation' | 'control';
type Surface = { host: HTMLElement; kind: SurfaceKind };
const keys = new WeakMap<HTMLElement, number>();
let nextKey = 0;
function keyOf(host: HTMLElement) { if (!keys.has(host)) keys.set(host, ++nextKey); return keys.get(host)!; }

const selector = '.window-titlebar, .sidebar, .content-header, .glass-card, .nav-item, .btn-primary, .btn-icon, .btn-ghost, .btn-danger, .memory-chip, .window-controls button, .custom-select-trigger, .custom-select-options';

const panelOptics: GlassOptics = {
  bendMode: 'bezel', refraction: 1.6, bendDepth: 0.28, rimShine: 0.75,
  borderColor: '#f4f8ff', borderAlpha: 0.5, borderWidth: 0.85,
  outlineColor: '#080f20', outlineAlpha: 0.2, outlineWidth: 0.35,
  frostMix: 0.65, saturation: 1.08, dispersion: 0.08, light: 0.9, reflection: 0.7, fresnel: 1.1, shadow: 0,
};
const shellOptics: GlassOptics = {
  ...panelOptics, bendMode: 'radial', refraction: 0.75, bendDepth: 0.55, bendCurve: 12,
  borderAlpha: 0.28, outlineAlpha: 0.10, light: 0.65, reflection: 0.55, dispersion: 0,
};
const controlOptics: GlassOptics = {
  bendMode: 'bezel', refraction: 1.25, bendDepth: 0.32, rimShine: 0.7,
  borderColor: '#f4f8ff', borderAlpha: 0.48, borderWidth: 0.7,
  outlineColor: '#080f20', outlineAlpha: 0.12, outlineWidth: 0.25,
  dispersion: 0.06, light: 0.9, reflection: 0.75, shadow: 0.25,
};
const navigationOptics: GlassOptics = {
  ...controlOptics,
  borderAlpha: 0.10, outlineAlpha: 0, refraction: 0.8, light: 0.7, rim: 0.5, fresnel: 0.45, reflection: 0.3, rimShine: 0.3, shadow: 0,
};

function kindOf(host: HTMLElement): SurfaceKind {
  if (host.matches('.sidebar, .content-header, .window-titlebar')) return 'shell';
  if (host.matches('.glass-card, .custom-select-options')) return 'panel';
  if (host.matches('.nav-item')) return 'navigation';
  return 'control';
}

function collect(): Surface[] {
  return Array.from(document.querySelectorAll<HTMLElement>(selector))
    .filter(host => !host.closest('#liquid-hero'))
    .map(host => ({ host, kind: kindOf(host) }));
}

function same(a: Surface[], b: Surface[]) {
  return a.length === b.length && a.every((item, i) => item.host === b[i].host && item.kind === b[i].kind);
}

function pathOf(element: HTMLElement) {
  const parts: string[] = [];
  for (let node: HTMLElement | null = element; node && node !== document.body; node = node.parentElement) {
    if (node.id) { parts.unshift(`#${CSS.escape(node.id)}`); break; }
    const siblings = Array.from(node.parentElement?.children ?? []).filter(sibling => sibling.tagName === node!.tagName);
    parts.unshift(`${node.tagName.toLowerCase()}:nth-of-type(${siblings.indexOf(node) + 1})`);
  }
  return parts.join(' > ');
}

function exceptOf(host: HTMLElement) {
  const ancestors: string[] = [];
  for (let parent = host.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
    if (parent.matches(selector)) ancestors.push(`:not(${pathOf(parent)})`);
  }
  // Skip sibling glass and canvases, but do not prune ancestor surfaces: otherwise a
  // nested button never sees the wallpaper behind its card or sidebar in the DOM snapshot.
  return `[data-glass-host]${ancestors.join('')}`;
}

function markCanvases() {
  document.querySelectorAll<HTMLCanvasElement>('canvas[aria-hidden="true"]').forEach(canvas => {
    if (!canvas.hasAttribute('data-glass-skip')) canvas.setAttribute('data-glass-skip', '');
  });
}

function refreshGlass() {
  document.querySelectorAll<HTMLElement>('[data-glass-host]').forEach(host => host.dispatchEvent(new Event('glass-measure')));
}

function SurfacePortal({ host, kind }: Surface) {
  useLayoutEffect(() => {
    host.setAttribute('data-glass-host', '');
    let canvas: HTMLCanvasElement | null = null;
    const keepFirst = () => {
      const found = host.querySelector<HTMLCanvasElement>(':scope > canvas[aria-hidden="true"]');
      if (found) canvas = found;
      if (!canvas) return;
      canvas.setAttribute('data-glass-skip', '');
      if (host.firstChild !== canvas) host.prepend(canvas);
    };
    const observer = new MutationObserver(keepFirst);
    observer.observe(host, { childList: true });
    keepFirst();
    return () => {
      observer.disconnect();
      host.removeAttribute('data-glass-host');
    };
  }, [host]);

  const shell = kind === 'shell';
  const panel = kind === 'panel';
  const navigation = kind === 'navigation';
  const modal = host.classList.contains('watch-modal-card');
  const dropdown = host.classList.contains('custom-select-options');
  return createPortal(
    <GlassLayer
      material="clear"
      tint={modal || dropdown ? 0.18 : shell ? 0.05 : panel ? 0.08 : navigation ? 0.05 : 0.1}
      blur={modal || dropdown ? 3 : panel ? 2 : 0}
      except={exceptOf(host)}
      optics={shell ? shellOptics : panel ? panelOptics : navigation ? navigationOptics : controlOptics}
      swell={!shell && !panel && (navigation || host.matches('.btn-primary, .btn-icon, .btn-danger, .memory-chip, .window-controls button'))}
      pull={!shell && !panel && !navigation && host.matches('.btn-primary, .btn-icon')}
    />,
    host,
  );
}

/** Keep the vanilla application DOM and its event handlers; the official glass renders into it. */
export function GlassWorkspace() {
  const [surfaces, setSurfaces] = useState(collect);
  useEffect(() => {
    let frame = 0;
    const queue = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = collect();
        setSurfaces(previous => same(previous, next) ? previous : next);
        markCanvases();
      });
    };
    const observer = new MutationObserver(records => {
      if (records.some(record => [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === Node.ELEMENT_NODE))) queue();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    let themeFrame = 0;
    const theme = new MutationObserver(() => {
      if (themeFrame) return;
      themeFrame = requestAnimationFrame(() => { themeFrame = 0; refreshGlass(); });
    });
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'lang'] });
    theme.observe(document.body, { attributes: true, attributeFilter: ['data-mode'] });
    window.addEventListener('modlinker:locale', refreshGlass);
    document.fonts?.addEventListener('loadingdone', refreshGlass);
    markCanvases();
    return () => {
      observer.disconnect();
      theme.disconnect();
      if (frame) cancelAnimationFrame(frame);
      if (themeFrame) cancelAnimationFrame(themeFrame);
      window.removeEventListener('modlinker:locale', refreshGlass);
      document.fonts?.removeEventListener('loadingdone', refreshGlass);
    };
  }, []);
  return <>{surfaces.map(surface => <SurfacePortal key={keyOf(surface.host)} host={surface.host} kind={surface.kind} />)}</>;
}
