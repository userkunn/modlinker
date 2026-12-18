import { useEffect, useLayoutEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { GlassLayer, type GlassOptics } from './liquid-glass/glass-layer';

type SurfaceKind = 'shell' | 'panel' | 'navigation' | 'control';
type Surface = { host: HTMLElement; kind: SurfaceKind };
const keys = new WeakMap<HTMLElement, number>();
let nextKey = 0;
function keyOf(host: HTMLElement) { if (!keys.has(host)) keys.set(host, ++nextKey); return keys.get(host)!; }

const selector = '.window-titlebar, .sidebar, .content-header, .glass-card, .nav-item, .btn-primary, .btn-icon, .btn-ghost, .btn-danger, .memory-chip, .window-controls button, .custom-select-trigger, .custom-select-options';

export const panelOptics: GlassOptics = {
  tintColor: '#edf3fa', bendMode: 'bezel', refraction: 1.3, bendDepth: 0.22, rimShine: 0.18,
  borderAlpha: 0, outlineAlpha: 0, rim: 0, frostMix: 0, saturation: 1, dispersion: 0,
  light: 0.25, reflection: 0.12, fresnel: 0.12, inner: 0.08, caustic: 0, mirror: 0, bevel: 0.12, shadow: 0, cursorLight: false,
};
const shellOptics: GlassOptics = {
  ...panelOptics, refraction: 0.35, bendDepth: 0.10, light: 0.08,
};
const controlOptics: GlassOptics = {
  ...panelOptics, refraction: 0.5, bendDepth: 0.15, light: 0.15,
};
const navigationOptics: GlassOptics = {
  ...controlOptics, refraction: 0.3, light: 0.08,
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
  // nested button never sees page content behind its card or sidebar in the DOM snapshot.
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
      tint={modal || dropdown ? 0.08 : shell ? 0.02 : panel ? 0.03 : navigation ? 0.02 : 0.04}
      blur={modal || dropdown ? 1 : 0}
      except={exceptOf(host)}
      optics={shell ? shellOptics : panel ? panelOptics : navigation ? navigationOptics : controlOptics}
      swell={false}
      pull={false}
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
    let layoutFrame = 0;
    const layout = new MutationObserver(() => {
      if (layoutFrame) return;
      layoutFrame = requestAnimationFrame(() => { layoutFrame = 0; refreshGlass(); });
    });
    layout.observe(document.documentElement, { attributes: true, attributeFilter: ['lang'] });
    layout.observe(document.body, { attributes: true, attributeFilter: ['data-mode'] });
    window.addEventListener('modlinker:locale', refreshGlass);
    document.fonts?.addEventListener('loadingdone', refreshGlass);
    markCanvases();
    return () => {
      observer.disconnect();
      layout.disconnect();
      if (frame) cancelAnimationFrame(frame);
      if (layoutFrame) cancelAnimationFrame(layoutFrame);
      window.removeEventListener('modlinker:locale', refreshGlass);
      document.fonts?.removeEventListener('loadingdone', refreshGlass);
    };
  }, []);
  return <>{surfaces.map(surface => <SurfacePortal key={keyOf(surface.host)} host={surface.host} kind={surface.kind} />)}</>;
}
