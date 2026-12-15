#!/usr/bin/env node
// Build an installable @qiyao/dlc-sdk tarball from the desktop SDK sources.
// The source repository is never modified; line endings, frozen contracts and
// the SDK license are applied to a temporary copy before packing.

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contractsDir = path.join(root, 'packages', 'contracts', 'schemas');
const outputDir = path.join(root, 'dist', 'dlc-sdk');
const DEFAULT_SDK_CANDIDATES = [
  path.resolve(root, '..', 'qiyao-desktop-oss', 'tools', 'dlc-sdk'),
  path.resolve(root, '..', 'qiyao-desktop', 'tools', 'dlc-sdk'),
  path.join(root, '.tools', 'qiyao-desktop-callback-result', 'tools', 'dlc-sdk'),
];
const TEXT_FILE = /\.(mjs|d\.mts)$|(^|[/\\])(README\.md|examples[/\\].*)$/;

function fail(message) {
  throw new Error(message);
}

function parseArgs(argv) {
  let sdk = process.env.QIYAO_SDK_DIR;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--sdk') {
      sdk = argv[index + 1];
      index += 1;
      if (!sdk) fail('--sdk requires a directory');
    } else if (arg.startsWith('--sdk=')) {
      sdk = arg.slice('--sdk='.length);
    } else if (arg === '--help' || arg === '-h') {
      console.log('usage: node scripts/package-dlc-sdk.mjs [--sdk <dlc-sdk dir>]');
      process.exit(0);
    } else {
      fail(`unknown argument: ${arg}`);
    }
  }
  return sdk ? path.resolve(sdk) : undefined;
}

function resolveSdk(explicit) {
  const candidates = explicit ? [explicit] : DEFAULT_SDK_CANDIDATES;
  for (const candidate of candidates) {
    const manifest = path.join(candidate, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
    if (pkg.name !== '@qiyao/dlc-sdk') fail(`${candidate} is not @qiyao/dlc-sdk`);
    return { dir: candidate, pkg };
  }
  fail(`DLC SDK not found. Pass --sdk or set QIYAO_SDK_DIR. Tried:\n  ${candidates.join('\n  ')}`);
}

function normalizeTextFiles(dir) {
  let changed = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      changed += normalizeTextFiles(full);
      continue;
    }
    if (!TEXT_FILE.test(full.replaceAll('\\', '/'))) continue;
    const source = readFileSync(full, 'utf8');
    const normalized = source.replace(/\r\n?/g, '\n');
    if (normalized !== source) {
      writeFileSync(full, normalized);
      changed += 1;
    }
  }
  return changed;
}

function npm(args, cwd) {
  const npmCli = path.join(
    path.dirname(process.execPath),
    'node_modules',
    'npm',
    'bin',
    'npm-cli.js',
  );
  const result = existsSync(npmCli)
    ? spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8' })
    : spawnSync('npm', args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' });
  if (result.error || result.status !== 0) {
    fail(
      `npm ${args.join(' ')} failed in ${cwd}\n${result.error?.message ?? ''}\n${result.stdout ?? ''}\n${result.stderr ?? ''}`,
    );
  }
  return result.stdout.trim();
}

function runCli(verifyDir, args) {
  const cli = path.join(verifyDir, 'node_modules', '@qiyao', 'dlc-sdk', 'cli.mjs');
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: verifyDir,
    encoding: 'utf8',
  });
  if (result.status !== 0) {
    fail(`qiyao-dlc ${args.join(' ')} failed\n${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  }
  return result.stdout.trim();
}

function checkShebang(packageDir) {
  const firstLine = readFileSync(path.join(packageDir, 'cli.mjs'), 'utf8').split('\n', 1)[0];
  if (firstLine.includes('\r') || firstLine !== '#!/usr/bin/env node') {
    fail(`cli.mjs shebang is not LF-normalized: ${JSON.stringify(firstLine)}`);
  }
}

function validatePackage(verifyDir, packageFile) {
  const ajv = new Ajv({ allErrors: true, strict: false });
  for (const name of ['dlc-manifest.schema.json', 'dlc-package.schema.json']) {
    const schema = JSON.parse(
      readFileSync(
        path.join(verifyDir, 'node_modules', '@qiyao', 'dlc-sdk', 'contracts', name),
        'utf8',
      ),
    );
    ajv.addSchema(schema, schema.$id);
  }
  const validator = ajv.getSchema('https://deos.local/schemas/dlc-package.schema.json');
  const value = JSON.parse(readFileSync(packageFile, 'utf8'));
  if (!validator(value)) {
    fail(
      `packed example does not match the frozen schema:\n${JSON.stringify(validator.errors, null, 2)}`,
    );
  }
}

function main() {
  const sdkArg = parseArgs(process.argv.slice(2));
  const { dir: sdkDir, pkg } = resolveSdk(sdkArg);
  const tarballName = `qiyao-dlc-sdk-${pkg.version}.tgz`;
  const staging = mkdtempSync(path.join(tmpdir(), 'qiyao-dlc-sdk-'));
  const verifyDir = mkdtempSync(path.join(tmpdir(), 'qiyao-dlc-sdk-verify-'));
  try {
    cpSync(sdkDir, staging, {
      recursive: true,
      filter: (source) => !/([/\\])(\.git|node_modules|tests)([/\\]|$)/.test(source),
    });

    const normalized = normalizeTextFiles(staging);

    const contractsOut = path.join(staging, 'contracts');
    mkdirSync(contractsOut);
    for (const name of ['dlc-manifest.schema.json', 'dlc-package.schema.json']) {
      const bytes = readFileSync(path.join(contractsDir, name), 'utf8').replace(/\r\n?/g, '\n');
      writeFileSync(path.join(contractsOut, name), bytes);
    }
    writeFileSync(
      path.join(contractsOut, 'README.md'),
      [
        '# Frozen ecosystem contracts',
        '',
        'These JSON Schemas mirror the frozen ecosystem contract v1 in the Digital Employee OS',
        'repository (`packages/contracts/schemas/`). Validate `.qydlc` packages with any draft-07',
        'JSON Schema validator. The package validator in this SDK applies the same rules.',
        '',
      ].join('\n'),
    );

    if (pkg.license !== 'AGPL-3.0-only' || !existsSync(path.join(staging, 'LICENSE'))) {
      fail('Use the open-source Qiyao SDK with AGPL-3.0-only metadata and its LICENSE file.');
    }

    const pkgPath = path.join(staging, 'package.json');
    const staged = JSON.parse(readFileSync(pkgPath, 'utf8'));
    for (const extra of ['contracts', 'LICENSE']) {
      if (!staged.files.includes(extra)) staged.files.push(extra);
    }
    writeFileSync(pkgPath, `${JSON.stringify(staged, null, 2)}\n`);

    mkdirSync(outputDir, { recursive: true });
    const packed = npm(['pack'], staging);
    const produced = path.join(staging, packed.split('\n').at(-1));
    if (!existsSync(produced)) fail(`npm pack did not produce ${produced}`);
    const tarball = path.join(outputDir, tarballName);
    rmSync(tarball, { force: true });
    cpSync(produced, tarball);

    writeFileSync(
      path.join(verifyDir, 'package.json'),
      `${JSON.stringify({ name: 'dlc-sdk-verify', private: true, type: 'module' }, null, 2)}\n`,
    );
    npm(['install', '--no-audit', '--no-fund', tarball], verifyDir);

    const packageDir = path.join(verifyDir, 'node_modules', '@qiyao', 'dlc-sdk');
    for (const required of [
      'contracts/dlc-manifest.schema.json',
      'contracts/dlc-package.schema.json',
      'LICENSE',
    ]) {
      if (!existsSync(path.join(packageDir, required))) fail(`tarball missing ${required}`);
    }
    checkShebang(packageDir);

    const exampleDir = path.join(packageDir, 'examples', 'briefing');
    runCli(verifyDir, ['validate', exampleDir]);
    const packedExample = path.join(verifyDir, 'briefing.qydlc');
    runCli(verifyDir, ['pack', exampleDir, packedExample]);
    runCli(verifyDir, ['inspect', packedExample]);
    validatePackage(verifyDir, packedExample);

    const bytes = statSync(tarball).size;
    const sha256 = createHash('sha256').update(readFileSync(tarball)).digest('hex');
    console.log(
      [
        `tarball: ${path.relative(root, tarball)}`,
        `version: ${staged.version}`,
        `size: ${bytes} bytes`,
        `sha256: ${sha256}`,
        `normalized: ${normalized} file(s)`,
        'verify: install ok, validate ok, pack ok, inspect ok, schema ok, shebang LF ok',
      ].join('\n'),
    );
  } finally {
    rmSync(staging, { recursive: true, force: true });
    rmSync(verifyDir, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
