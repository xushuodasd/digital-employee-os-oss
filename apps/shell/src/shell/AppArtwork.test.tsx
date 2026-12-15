import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppArtwork } from './AppArtwork';
import { appArtFor } from './appArt';

describe('AppArtwork', () => {
  it('renders the bundled artwork for a known app', () => {
    const { container } = render(<AppArtwork appId="official-expert-distill" />);
    const image = container.querySelector('img');

    expect(image).not.toBeNull();
    expect(image?.getAttribute('src')).toBe(appArtFor('official-expert-distill'));
    expect(image?.getAttribute('draggable')).toBe('false');
  });

  it('falls back to a line icon when an image fails to load', () => {
    const { container } = render(<AppArtwork appId="official-expert-distill" />);
    fireEvent.error(container.querySelector('img') as HTMLImageElement);

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('falls back to a line icon for an unknown app', () => {
    const { container } = render(<AppArtwork appId="unknown-app" />);

    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('svg')).not.toBeNull();
  });

  it('resolves artwork for the store and system apps', () => {
    expect(appArtFor('app-store')).toBeTruthy();
    expect(appArtFor('system-files')).toBeTruthy();
  });
});
