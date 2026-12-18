import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GlassCard } from './liquid-glass/glass-card';
import { GlassStyles } from './liquid-glass/glass-layer';
import { GlassWorkspace } from './glass-workspace';

const fallback: Record<string, string> = {
  'hero.eyebrow': 'MINECRAFT / MOD MANAGER',
  'hero.title': '遊ぶ準備を、もっと軽く。',
  'hero.description': 'ログインは公式 Minecraft ランチャー。パック・MOD・起動構成は ModLinker に。',
  'hero.open': '公式ランチャーを開く',
  'hero.import': 'パックを読み込む',
  'hero.note': 'Microsoft アカウント情報は ModLinker に保存しません。',
};

function text(key: string) {
  const value = (window as any).i18n?.t(key);
  return value && value !== key ? value : fallback[key] || key;
}

function action(name: string) { window.dispatchEvent(new CustomEvent('modlinker:action', { detail: name })); }

function Play() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>; }
function Import() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 3v12m-4-4 4 4 4-4M5 15v5h14v-5" /></svg>; }

function Hero() {
  const [, refresh] = useState(0);
  useEffect(() => {
    const listener = () => refresh(n => n + 1);
    window.addEventListener('modlinker:locale', listener);
    return () => window.removeEventListener('modlinker:locale', listener);
  }, []);
  return <>
    <GlassStyles />
    <GlassCard className="liquid-hero-card rounded-[20px]" tint={0.03} blur={0} optics={{ tintColor: '#edf3fa', bendMode: 'bezel', bendDepth: 0.22, rimShine: 0.18, borderAlpha: 0, outlineAlpha: 0, refraction: 1.3, dispersion: 0, light: 0.25, rim: 0, reflection: 0.12, fresnel: 0.12, inner: 0.08, caustic: 0, mirror: 0, bevel: 0.12, shadow: 0, cursorLight: false }} aria-label={text('hero.title')}>
      <div className="hero-copy">
        <div className="hero-eyebrow">{text('hero.eyebrow')}</div>
        <h2>{text('hero.title')}</h2>
        <p>{text('hero.description')}</p>
        <div className="hero-actions">
          <button type="button" className="hero-primary" onClick={() => action('open-official')}><Play />{text('hero.open')}</button>
          <button type="button" className="hero-secondary" onClick={() => action('import-pack')}><Import />{text('hero.import')}</button>
        </div>
        <div className="hero-note">{text('hero.note')}</div>
      </div>
    </GlassCard>
  </>;
}

const host = document.getElementById('liquid-hero');
if (host) createRoot(host).render(<><Hero /><GlassWorkspace /></>);
