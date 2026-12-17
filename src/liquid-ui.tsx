import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { GlassButton } from './liquid-glass/glass-button';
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

function Arrow() { return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6" /></svg>; }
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
    <GlassCard className="liquid-hero-card rounded-[26px]" tint={0.05} blur={1} optics={{ tintColor: '#edf3fa', bendMode: 'bezel', bendDepth: 0.27, rimShine: 0.7, borderColor: '#ffffff', borderAlpha: 0.22, borderWidth: 0.8, outlineColor: '#172132', outlineAlpha: 0.08, outlineWidth: 0.3, refraction: 1.6, dispersion: 0.06, reflection: 0.55 }} aria-label={text('hero.title')}>
      <div className="hero-copy">
        <div className="hero-eyebrow"><span />{text('hero.eyebrow')}</div>
        <h2>{text('hero.title')}</h2>
        <p>{text('hero.description')}</p>
        <div className="hero-actions">
          <GlassButton tint={0.12} className="hero-primary rounded-[14px]" icon={<Play />} iconPosition="start" onClick={() => action('open-official')}>{text('hero.open')}</GlassButton>
          <GlassButton tint={0.06} className="hero-secondary rounded-[14px]" icon={<Import />} iconPosition="start" onClick={() => action('import-pack')}>{text('hero.import')}</GlassButton>
        </div>
        <div className="hero-note"><span>↳</span> {text('hero.note')}</div>
      </div>
      <div className="hero-art" aria-hidden="true"><div className="hero-orbit orbit-one" /><div className="hero-orbit orbit-two" /><div className="hero-cube"><svg viewBox="0 0 64 64" fill="none"><path d="M32 4 57 18v28L32 60 7 46V18L32 4Z" /><path d="M7 18l25 14 25-14M32 32v28M19 11l25 14v15M45 11 20 25v14" /></svg></div><span className="hero-art-label">MODLINKER <Arrow /></span></div>
    </GlassCard>
  </>;
}

const host = document.getElementById('liquid-hero');
if (host) createRoot(host).render(<><Hero /><GlassWorkspace /></>);
