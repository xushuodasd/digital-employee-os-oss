import { useState, type ComponentType } from 'react';
import { Package } from 'lucide-react';
import { getApp, isKnownApp } from './appRegistry';
import { appArtFor } from './appArt';
import './app-artwork.css';

export type AppArtworkSize = 'store' | 'hero' | 'launchpad' | 'taskbar' | 'shortcut' | 'small';

type AppArtworkProps = {
  appId: string;
  size?: AppArtworkSize;
  className?: string;
};

const NEUTRAL_ACCENT = '#8e8e93';

// Three registry accents are gradients; the tile needs one solid color.
function solidAccent(accent: string): string {
  if (!accent.includes('gradient')) {
    return accent;
  }
  return accent.match(/#[0-9a-f]{6}/i)?.[0] ?? NEUTRAL_ACCENT;
}

export function AppArtwork({ appId, size = 'store', className }: AppArtworkProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const definition = isKnownApp(appId) ? getApp(appId) : null;
  const Icon: ComponentType<{ size?: number }> = definition?.icon ?? Package;
  const tone = solidAccent(definition?.accent ?? NEUTRAL_ACCENT);
  const art = appArtFor(appId);
  const showArt = Boolean(art) && failedSrc !== art;

  return (
    <span
      className={`app-artwork app-artwork--${size}${className ? ` ${className}` : ''}`}
      style={{ ['--app-art-accent' as string]: tone }}
      aria-hidden="true"
    >
      {showArt ? (
        <img
          src={art}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setFailedSrc(art ?? null)}
        />
      ) : (
        <Icon />
      )}
    </span>
  );
}
