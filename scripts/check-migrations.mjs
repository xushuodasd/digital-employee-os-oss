import { execFileSync, spawnSync } from 'node:child_process';

const directory = 'apps/control-plane/migrations';
const migrationName = /^(\d{4})_[a-z][a-z0-9_]*\.sql$/;

function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function migrationsAt(commit) {
  const entries = git('ls-tree', '--full-tree', '-r', '-z', commit, '--', `${directory}/`);
  const migrations = new Map();
  for (const entry of entries.split('\0').filter(Boolean)) {
    const separator = entry.indexOf('\t');
    const filename = entry.slice(separator + 1 + directory.length + 1);
    if (/\.sql$/i.test(filename)) migrations.set(filename, entry.slice(0, separator));
  }
  return migrations;
}

function checkMigrations(baseRef) {
  let base;
  try {
    base = git('rev-parse', '--verify', '--end-of-options', `${baseRef}^{commit}`).trim();
  } catch {
    throw new Error(
      `Cannot resolve migration baseline ${JSON.stringify(baseRef)}. Use a fetched base commit.`,
    );
  }
  const ancestor = spawnSync('git', ['merge-base', '--is-ancestor', base, 'HEAD']);
  if (ancestor.status !== 0) throw new Error('The migration baseline must be an ancestor of HEAD.');

  const baseline = migrationsAt(base);
  const candidate = migrationsAt('HEAD');
  if (!baseline.size) throw new Error('The migration baseline contains no SQL files.');
  const latest = [...baseline.keys()].reduce((maximum, file) => {
    const version = migrationName.exec(file)?.[1];
    return version && version > maximum ? version : maximum;
  }, '0000');

  const violations = [];
  for (const [file, entry] of baseline) {
    if (!candidate.has(file)) violations.push(`${file} was removed or renamed.`);
    else if (candidate.get(file) !== entry) violations.push(`${file} was changed.`);
  }

  const versions = new Map();
  let added = 0;
  for (const [file, entry] of candidate) {
    const version = migrationName.exec(file)?.[1];
    const label = JSON.stringify(file);
    if (!version || !/^100(?:644|755) blob /.test(entry)) {
      violations.push(
        `${label} must be a regular SQL file with a NNNN_name.sql filename at the migration root.`,
      );
      continue;
    }
    if (versions.has(version)) violations.push(`${label} has duplicate version ${version}.`);
    else versions.set(version, file);
    if (!baseline.has(file)) {
      added++;
      if (version <= latest) violations.push(`${label} must be numbered after ${latest}.`);
    }
  }
  if (violations.length) {
    throw new Error(
      `Migrations are append-only. ${violations.join('\n')}\nPut changes in a new, higher-numbered SQL file.`,
    );
  }
  console.log(`PASS migration history. ${added} new ${added === 1 ? 'migration' : 'migrations'}.`);
}

const [baseRef, ...extra] = process.argv.slice(2);
try {
  if (!baseRef || extra.length)
    throw new Error('Usage: node scripts/check-migrations.mjs <base-commit>');
  checkMigrations(baseRef);
} catch (error) {
  console.error(`FAIL ${error.message}`);
  process.exitCode = 1;
}
