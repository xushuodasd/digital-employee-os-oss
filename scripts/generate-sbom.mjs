#!/usr/bin/env node
// Combine the npm CycloneDX SBOM with Go module inventories into one CycloneDX
// document. Usage:
//   npm sbom --sbom-format=cyclonedx --sbom-type application > artifacts/npm-sbom.cdx.json
//   node scripts/generate-sbom.mjs artifacts/npm-sbom.cdx.json artifacts/sbom.cdx.json
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const npmFile = process.argv[2] ?? path.join(root, 'artifacts/npm-sbom.cdx.json');
const output = process.argv[3] ?? path.join(root, 'artifacts/sbom.cdx.json');
const modules = ['control-plane', 'ai-gateway', 'node-agent', 'agentd'];

const npm = JSON.parse(await readFile(npmFile, 'utf8'));
const components = Array.isArray(npm.components) ? [...npm.components] : [];
const seen = new Set(components.map((item) => `${item.name}@${item.version ?? ''}`));

for (const moduleName of modules) {
  const cwd = path.join(root, 'apps', moduleName);
  const { stdout } = await run('go', ['list', '-m', '-f', '{{.Path}}\t{{.Version}}', 'all'], {
    cwd,
    env: {
      ...process.env,
      GOWORK: 'off',
      GOTOOLCHAIN: 'auto',
      GOPROXY: process.env.GOPROXY ?? 'https://goproxy.cn,direct',
    },
    maxBuffer: 8 * 1024 * 1024,
  });
  for (const line of stdout.split('\n')) {
    const [name, version = ''] = line.trim().split('\t');
    if (!name) {
      continue;
    }
    const key = `${name}@${version}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    components.push({
      type: 'library',
      name,
      version: version || undefined,
      properties: [{ name: 'deos:module', value: moduleName }],
    });
  }
}

const bom = {
  bomFormat: 'CycloneDX',
  specVersion: '1.5',
  version: 1,
  metadata: {
    component: { type: 'application', name: 'digital-employee-os' },
  },
  components,
};
await mkdir(path.dirname(output), { recursive: true });
const payload = `${JSON.stringify(bom, null, 2)}\n`;
await writeFile(output, payload);
const digest = createHash('sha256').update(payload).digest('hex');
await writeFile(`${output}.sha256`, `${digest}  ${path.basename(output)}\n`);
console.log(
  `ok sbom ${path.relative(root, output)} (${components.length} components, sha256 ${digest})`,
);
