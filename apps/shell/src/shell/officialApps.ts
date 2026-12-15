import type { AppDefinition } from './appRegistry';

export const officialApps = Object.values(
  import.meta.glob<AppDefinition>('../official-apps/*/manifest.ts', {
    eager: true,
    import: 'default',
  }),
);
