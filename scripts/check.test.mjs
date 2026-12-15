import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runChecks } from './check.mjs';

const workspace = {
  // Go 1.27.5 does not report the toolchain directive in work edit JSON.
  Use: [{ DiskPath: './apps/control-plane' }, { DiskPath: './apps/node-agent' }],
};

const artifactCheck = 'git ls-files -z -- .local/ .claude/tmp/';

function fixture({
  goVersion = 'go1.27.5',
  gofmt = '',
  platform = 'linux',
  reject,
  tracked = '',
} = {}) {
  const calls = [];
  const output = [];
  const env = {
    NODE_ENV: 'test',
    GOWORK: 'ci-workspace',
    TEST_DATABASE_URL: 'fixture-app',
    TEST_MIGRATION_DATABASE_URL: 'fixture-migrator',
    MIGRATION_DATABASE_URL: 'fixture-other',
    DEOS_TEST_POSTGRES_PROOF: 'fixture-proof',
    DEOS_TEST_POSTGRES_IMAGE: 'fixture-image',
  };

  function run(command, args, options) {
    const invocation = [command, ...args].join(' ');
    calls.push({ invocation, env: options.env });
    if (invocation === reject) throw new Error('fixture step failed');
    if (invocation === artifactCheck) return tracked;
    if (invocation === 'go work edit -json go.work') return JSON.stringify(workspace);
    if (invocation.startsWith('go env -json ')) {
      return JSON.stringify({
        GOOS: 'linux',
        GOHOSTOS: 'linux',
        GOARCH: 'amd64',
        GOHOSTARCH: 'amd64',
        GOVERSION: goVersion,
      });
    }
    if (command === 'gofmt') return gofmt;
    return '';
  }

  return {
    calls,
    output,
    env,
    check: (profile) =>
      runChecks(profile, { run, report: (line) => output.push(line), platform, env }),
  };
}

test('Go checks cover boundary rules and all modules with database test credentials removed', () => {
  const { calls, output, env, check } = fixture();
  check('go');
  const goCalls = calls.filter(({ invocation }) => invocation.startsWith('go '));

  assert.ok(
    goCalls.some(
      ({ invocation }) =>
        invocation === 'go test -count=1 ./scripts/check-module-boundaries_test.go',
    ),
  );
  for (const { DiskPath } of workspace.Use) {
    assert.ok(goCalls.some(({ invocation }) => invocation === `go -C ${DiskPath} vet ./...`));
    assert.ok(
      goCalls.some(({ invocation }) => invocation === `go -C ${DiskPath} test -count=1 ./...`),
    );
  }
  for (const { env: childEnv } of goCalls) {
    assert.equal(childEnv.GOWORK, 'off');
    assert.equal(childEnv.TEST_DATABASE_URL, undefined);
    assert.equal(childEnv.TEST_MIGRATION_DATABASE_URL, undefined);
    assert.equal(childEnv.MIGRATION_DATABASE_URL, undefined);
    assert.equal(childEnv.DEOS_TEST_POSTGRES_PROOF, undefined);
  }
  assert.equal(env.TEST_DATABASE_URL, 'fixture-app');
  assert.match(output.join('\n'), /PASS .*Go/);
  assert.match(output.join('\n'), /NOT RUN .*PostgreSQL/);
});

test('Go checks refuse Windows and a toolchain older than the workspace minimum', () => {
  const windows = fixture({ platform: 'win32' });
  assert.throws(() => windows.check('go'), /Linux/);
  assert.equal(windows.calls.length, 0);

  const oldGo = fixture({ goVersion: 'go1.26.10' });
  assert.throws(() => oldGo.check('go'), /go1.27.5/);
  assert.ok(oldGo.calls.every(({ invocation }) => !invocation.includes(' vet ')));
});

test('Go checks fail on tool errors and formatting differences', () => {
  const missingGo = fixture({ reject: 'go work edit -json go.work' });
  assert.throws(() => missingGo.check('go'), /fixture step failed/);

  const unformatted = fixture({ gofmt: 'apps/node-agent/main.go\n' });
  assert.throws(() => unformatted.check('go'), /apps\/node-agent\/main\.go/);
  assert.ok(unformatted.calls.every(({ invocation }) => !invocation.includes(' vet ')));
});

test('repo checks include Web, source secret scan and Go, with heavier evidence listed separately', () => {
  const { calls, output, check } = fixture();
  check('repo');
  const invocations = calls.map(({ invocation }) => invocation);
  assert.equal(invocations[0], artifactCheck);
  assert.ok(invocations.includes('npm run check'));
  assert.ok(invocations.includes('npm run check:docs'));
  assert.ok(invocations.includes('node scripts/scan-secrets.mjs'));
  assert.ok(invocations.includes('go test -count=1 ./scripts/check-module-boundaries_test.go'));
  assert.ok(!invocations.includes('npm run test:e2e'));
  assert.match(output.join('\n'), /NOT RUN .*PostgreSQL/);
  assert.match(output.join('\n'), /NOT RUN .*Playwright/);
});

test('the standalone tracked artifact gate works on Windows and checks only the named paths', () => {
  const { calls, output, check } = fixture({ platform: 'win32' });
  check('artifacts');
  assert.deepEqual(
    calls.map(({ invocation }) => invocation),
    [artifactCheck],
  );
  assert.match(output.join('\n'), /PASS .*tracked local artifacts/);
});

test('tracked local artifacts fail a repository check before tests run', () => {
  const { calls, check } = fixture({ tracked: '.local/state.json\0.claude/tmp/draft.ts\0' });
  assert.throws(() => check('repo'), /\.local\/state\.json[\s\S]+\.claude\/tmp\/draft\.ts/);
  assert.deepEqual(
    calls.map(({ invocation }) => invocation),
    [artifactCheck],
  );
});

test('full checks require the repo, PostgreSQL, and both browser checks in order', () => {
  const { calls, output, check } = fixture();
  check('full');
  const ordered = calls.filter(({ invocation }) =>
    [
      'npm run check',
      'go -C apps/control-plane run ./cmd/test-postgres',
      'npm run test:e2e',
      'npm run test:perf',
    ].includes(invocation),
  );
  assert.deepEqual(
    ordered.map(({ invocation }) => invocation),
    [
      'npm run check',
      'go -C apps/control-plane run ./cmd/test-postgres',
      'npm run test:e2e',
      'npm run test:perf',
    ],
  );
  assert.equal(ordered[1].env.TEST_DATABASE_URL, undefined);
  assert.equal(ordered[1].env.DEOS_TEST_POSTGRES_PROOF, undefined);
  assert.equal(ordered[1].env.DEOS_TEST_POSTGRES_IMAGE, 'fixture-image');
  assert.doesNotMatch(output.join('\n'), /fixture-app|fixture-migrator/);
  assert.match(output.join('\n'), /PASS .*PostgreSQL/);
  assert.match(output.join('\n'), /PASS .*Playwright/);
  assert.match(output.join('\n'), /NOT RUN .*nerdctl/);
});

test('the PostgreSQL profile runs its fixture without running Go units or browsers', () => {
  const { calls, output, check } = fixture();
  check('postgres');
  const invocations = calls.map(({ invocation }) => invocation);
  assert.ok(invocations.includes('go -C apps/control-plane run ./cmd/test-postgres'));
  assert.ok(
    invocations.every(
      (invocation) => !invocation.startsWith('npm ') && !invocation.includes(' test '),
    ),
  );
  assert.match(output.join('\n'), /PASS .*PostgreSQL/);
});

test('full checks stop if the PostgreSQL runner fails', () => {
  const { calls, check } = fixture({ reject: 'go -C apps/control-plane run ./cmd/test-postgres' });
  assert.throws(() => check('full'), /fixture step failed/);
  assert.ok(calls.every(({ invocation }) => invocation !== 'npm run test:e2e'));
});
