#!/usr/bin/env node
// 基础镜像必须用摘要固定：标签可被上游重指向，摘要 @sha256:... 不可变。
// 扫描 deploy/ 下的 Dockerfile 与 compose 文件；自建镜像和环境注入除外。
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const deployDir = path.join(root, 'deploy');
const digestPattern = /@sha256:[a-f0-9]{64}$/;
const selfBuiltPrefixes = ['deos/', 'qiyao-local-'];

function walk(directory) {
  const files = [];
  for (const entry of readdirSync(directory)) {
    const full = path.join(directory, entry);
    if (statSync(full).isDirectory()) files.push(...walk(full));
    else files.push(full);
  }
  return files;
}

function resolveEnvDefaults(value) {
  if (/^\$\{[^}]*\}$/.test(value)) return null; // 完全由部署环境提供
  return value.replace(/\$\{[^}]*:-([^}]*)\}/g, '$1').replace(/\$\{[^}]*\}/g, '');
}

function checkReference(reference, file, line) {
  const value = resolveEnvDefaults(reference.trim().replace(/^['"]|['"]$/g, ''));
  if (!value || value === 'scratch') return null;
  if (selfBuiltPrefixes.some((prefix) => value.startsWith(prefix))) return null;
  return digestPattern.test(value) ? null : `${file}:${line}: ${value}`;
}

const violations = [];
for (const file of walk(deployDir)) {
  const base = path.basename(file);
  if (!/Dockerfile$/.test(base) && !/\.ya?ml$/.test(base)) continue;
  const relative = path.relative(root, file).replaceAll('\\', '/');
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((raw, index) => {
    const line = index + 1;
    const dockerfileFrom = /^\s*FROM\s+(.*)$/i.exec(raw);
    if (dockerfileFrom) {
      const tokens = dockerfileFrom[1]
        .trim()
        .split(/\s+/)
        .filter((token) => !token.startsWith('--') && !/^AS$/i.test(token));
      if (tokens[0]) {
        const bad = checkReference(tokens[0], relative, line);
        if (bad) violations.push(bad);
      }
      return;
    }
    const dockerfileArg = /^\s*ARG\s+([A-Z0-9_]*_IMAGE)=(\S+)/.exec(raw);
    if (dockerfileArg) {
      const bad = checkReference(dockerfileArg[2], relative, line);
      if (bad) violations.push(bad);
      return;
    }
    const composeImage = /^\s*image:\s*(\S+)\s*$/.exec(raw);
    if (composeImage) {
      const bad = checkReference(composeImage[1], relative, line);
      if (bad) violations.push(bad);
    }
  });
}

if (violations.length) {
  console.error('unpinned base images (use tag@sha256:...):');
  for (const violation of violations) console.error('  ' + violation);
  process.exit(1);
}
console.log('ok base images are pinned by digest');
