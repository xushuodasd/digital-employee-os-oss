import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./check-migrations.mjs', import.meta.url));
const migrationDir = 'apps/control-plane/migrations';
const firstMigration = '0001_initial.sql';
const lastBaseMigration = '0003_existing.sql';
const env = { ...process.env };
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];

function repository(t) {
  const parent = path.resolve(tmpdir());
  const prefix = 'deos-migration-check-';
  const root = mkdtempSync(path.join(parent, prefix));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(root)), parent);
    assert.ok(path.basename(root).startsWith(prefix));
    rmSync(root, { recursive: true, force: true });
  });

  function git(...args) {
    return execFileSync(
      'git',
      [
        '-c',
        'user.name=Test Fixture',
        '-c',
        'user.email=fixture@example.invalid',
        '-c',
        'core.autocrlf=false',
        '-c',
        `core.hooksPath=${path.join(root, 'no-hooks')}`,
        ...args,
      ],
      { cwd: root, env, encoding: 'utf8' },
    ).trim();
  }

  const migration = (...parts) => path.join(root, migrationDir, ...parts);
  function write(name, source = 'SELECT 1;\n') {
    mkdirSync(path.dirname(migration(name)), { recursive: true });
    writeFileSync(migration(name), source);
  }

  function commit(message = 'change migration fixture') {
    git('add', '--', migrationDir);
    git('commit', '--quiet', '-m', message);
    return git('rev-parse', 'HEAD');
  }

  git('init', '--quiet', '--initial-branch=main');
  write(firstMigration);
  write(lastBaseMigration);
  const base = commit('initial migrations');
  return {
    root,
    base,
    write,
    commit,
    git,
    remove: (name) => rmSync(migration(name)),
    rename: (from, to) => renameSync(migration(from), migration(to)),
    check: (ref = base) =>
      spawnSync(process.execPath, [script, ref], { cwd: root, env, encoding: 'utf8' }),
  };
}

function assertRejected(result, expression) {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, expression);
}

test('accepts new SQL in filename order and an unchanged baseline', (t) => {
  const repo = repository(t);
  assert.equal(repo.check().status, 0);
  repo.write('0005_app_details.sql');
  repo.write('0004_apps.sql');
  repo.commit();
  const result = repo.check();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /2 new migrations/);
});

test('rejects editing an existing migration even alongside a valid new one', (t) => {
  const repo = repository(t);
  repo.write(firstMigration, 'SELECT 2;\n');
  repo.write('0004_apps.sql');
  repo.commit();
  assertRejected(repo.check(), /0001_initial\.sql.*changed/);
});

test('rejects deleting a migration', (t) => {
  const repo = repository(t);
  repo.remove(firstMigration);
  repo.commit();
  assertRejected(repo.check(), /0001_initial\.sql.*removed/);
});

test('rejects renaming an applied migration to a higher version', (t) => {
  const repo = repository(t);
  repo.rename(firstMigration, '0004_initial.sql');
  repo.commit();
  assertRejected(repo.check(), /0001_initial\.sql.*removed/);
});

test('rejects a new migration numbered before the latest baseline version', (t) => {
  const repo = repository(t);
  repo.write('0002_too_early.sql');
  repo.commit();
  assertRejected(repo.check(), /0002_too_early\.sql.*after 0003/);
});

test('rejects duplicate version numbers and nested migrations', (t) => {
  const repo = repository(t);
  repo.write('0004_apps.sql');
  repo.write('0004_details.sql');
  repo.write('nested/0005_not_embedded.sql');
  repo.commit();
  const result = repo.check();
  assertRejected(result, /0004_details\.sql.*duplicate/);
  assert.match(result.stderr, /nested\/0005_not_embedded\.sql.*filename/);
});

test('rejects an unavailable base ref or one outside the candidate history', (t) => {
  const repo = repository(t);
  assertRejected(repo.check('does-not-exist'), /Cannot resolve migration baseline/);

  repo.write('0004_future.sql');
  const future = repo.commit();
  repo.git('switch', '--quiet', '--detach', repo.base);
  assertRejected(repo.check(future), /must be an ancestor/);
});

test('compares the proposed merge against its fetched base in a depth-two checkout', (t) => {
  const repo = repository(t);
  repo.git('switch', '--quiet', '-c', 'feature');
  repo.write('0004_feature.sql');
  const feature = repo.commit();
  repo.git('switch', '--quiet', 'main');
  repo.git('merge', '--quiet', '--no-ff', '--no-edit', 'feature');
  // Mark both direct parents as the boundary of a shallow Git history.
  writeFileSync(path.join(repo.root, '.git', 'shallow'), `${repo.base}\n${feature}\n`);
  assert.equal(repo.git('rev-parse', '--is-shallow-repository'), 'true');
  const result = repo.check();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /1 new migration\./);
});
