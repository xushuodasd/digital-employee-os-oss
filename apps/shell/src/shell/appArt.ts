// Artwork filenames are the app ids, e.g. official-expert-distill.webp.
const artByFile = import.meta.glob<string>('./app-art/*.webp', {
  eager: true,
  query: '?url&no-inline',
  import: 'default',
});

const appArt: Record<string, string> = Object.fromEntries(
  Object.entries(artByFile).map(([path, url]) => [
    path.slice(path.lastIndexOf('/') + 1, -'.webp'.length),
    url,
  ]),
);

export function appArtFor(appId: string): string | undefined {
  return appArt[appId];
}
