#!/usr/bin/env node
// Lightweight secret scanner for the repository. This is not a replacement for
// gitleaks: it catches high-confidence provider keys and obvious assignments,
// while ignoring known test placeholders and generated directories.
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skipDirs = new Set([
  'node_modules',
  '.git',
  '.tools',
  '.local',
  'dist',
  'coverage',
  'test-results',
  'playwright-report',
  'blob-report',
  'artifacts',
  '.vite',
]);
const skipFiles = new Set(['package-lock.json', '.env', '.env.local']);
const textExtensions = new Set([
  '.go',
  '.ts',
  '.tsx',
  '.js',
  '.mjs',
  '.cjs',
  '.json',
  '.yaml',
  '.yml',
  '.md',
  '.sh',
  '.txt',
  '.toml',
  '.sql',
  '.example',
  '.env',
]);
const highConfidence = [
  ['private key', /-----BEGIN (?:RSA|EC|OPENSSH|DSA|PGP) PRIVATE KEY-----/],
  ['aws access key', /\bAKIA[0-9A-Z]{16}\b/],
  ['github token', /\bgh[pousr]_[A-Za-z0-9]{30,}\b/],
  ['slack token', /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/],
  ['google api key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['openai api key', /\bsk-[A-Za-z0-9]{32,}\b/],
];
const assignment =
  /(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)\s*[:=]\s*['"`]([^'"`\s]{12,})['"`]/i;
const placeholder =
  /(test|demo|dev|local|change[-_]?me|example|fake|dummy|probe|acceptance|placeholder|your[-_]|xxx|todo|redacted)/i;

const findings = [];

async function scanFile(file) {
  const info = await stat(file);
  if (!info.isFile() || info.size > 1_000_000) {
    return;
  }
  const base = path.basename(file);
  if (skipFiles.has(base) || base.endsWith('.log')) {
    return;
  }
  const ext = path.extname(base).toLowerCase();
  if (!textExtensions.has(ext) && !base.startsWith('Dockerfile')) {
    return;
  }
  let text;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return;
  }
  const lines = text.split('\n');
  lines.forEach((line, index) => {
    for (const [name, pattern] of highConfidence) {
      if (pattern.test(line)) {
        findings.push({ file, line: index + 1, name, value: line.trim() });
      }
    }
    const match = assignment.exec(line);
    if (!match) {
      return;
    }
    const value = match[1];
    if (placeholder.test(value)) {
      return;
    }
    const hasLetter = /[A-Za-z]/.test(value);
    const hasDigit = /[0-9]/.test(value);
    if (value.length < 20 || !hasLetter || !hasDigit) {
      return;
    }
    findings.push({ file, line: index + 1, name: 'credential assignment', value: line.trim() });
  });
}

async function walk(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      continue;
    }
    if (entry.isDirectory()) {
      const claudeScratch =
        dir === path.join(root, '.claude') && ['tmp', 'worktrees'].includes(entry.name);
      if (!skipDirs.has(entry.name) && !claudeScratch) {
        await walk(full);
      }
      continue;
    }
    await scanFile(full);
  }
}

function redact(value) {
  const trimmed = value.replace(/\s+/g, ' ');
  return trimmed.length <= 8 ? '***' : `${trimmed.slice(0, 6)}***(${trimmed.length})`;
}

await walk(root);
if (findings.length > 0) {
  console.error(`secret scan failed: ${findings.length} finding(s)`);
  for (const finding of findings) {
    console.error(
      `${path.relative(root, finding.file)}:${finding.line} [${finding.name}] ${redact(finding.value)}`,
    );
  }
  process.exit(1);
}
console.log(`ok secret scan (${path.basename(root)})`);
