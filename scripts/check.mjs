import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const postgresVariables = [
  'TEST_DATABASE_URL',
  'TEST_MIGRATION_DATABASE_URL',
  'MIGRATION_DATABASE_URL',
  'DEOS_TEST_POSTGRES_PROOF',
];
const profiles = ['repo', 'go', 'postgres', 'full', 'artifacts'];

function execute(command, args, { env, capture = false }) {
  let executable = command;
  let commandArgs = args;
  if (command === 'node') executable = process.execPath;
  if (command === 'npm') {
    if (!env.npm_execpath) throw new Error('Start this check with npm run check:<profile>.');
    executable = process.execPath;
    commandArgs = [env.npm_execpath, ...args];
  }

  const result = spawnSync(executable, commandArgs, {
    cwd: root,
    env,
    encoding: 'utf8',
    stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
  });
  const description = [command, ...args].join(' ');
  if (result.error) throw new Error(`Unable to run ${description}. ${result.error.message}`);
  if (result.status !== 0) {
    throw new Error(`${description} failed (${result.signal ?? `exit ${result.status}`}).`);
  }
  return result.stdout ?? '';
}

function goVersion(version) {
  return /^go(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);
}

function readGoWorkspace(run, env) {
  const workspace = JSON.parse(
    run('go', ['work', 'edit', '-json', 'go.work'], { env, capture: true }),
  );
  const { GOOS, GOHOSTOS, GOARCH, GOHOSTARCH, GOVERSION } = JSON.parse(
    run('go', ['env', '-json', 'GOOS', 'GOHOSTOS', 'GOARCH', 'GOHOSTARCH', 'GOVERSION'], {
      env,
      capture: true,
    }),
  );
  if (GOOS !== 'linux' || GOHOSTOS !== 'linux' || GOARCH !== GOHOSTARCH) {
    throw new Error('Use a native Linux Go toolchain. Clear GOOS and GOARCH overrides.');
  }
  // The Go versions we support can omit Toolchain from `go work edit -json`.
  const workspaceSource = readFileSync(path.join(root, 'go.work'), 'utf8');
  const toolchain = /^[ \t]*toolchain[ \t]+(\S+)[ \t]*(?:\/\/[^\r\n]*)?\r?$/m.exec(
    workspaceSource,
  )?.[1];
  const minimum = goVersion(toolchain);
  const current = goVersion(GOVERSION);
  if (!minimum) throw new Error('go.work must declare the minimum Go toolchain version.');
  const firstDifference = current?.findIndex((part, index) => part !== minimum[index]);
  if (!current || (firstDifference >= 0 && current[firstDifference] < minimum[firstDifference])) {
    throw new Error(`Install ${toolchain} or newer. Detected ${GOVERSION}.`);
  }
  if (!workspace.Use?.length) throw new Error('go.work does not list any Go modules.');
  return { version: GOVERSION, modules: workspace.Use.map(({ DiskPath }) => DiskPath) };
}

function checkArtifacts(run, env, report) {
  const tracked = run('git', ['ls-files', '-z', '--', '.local/', '.claude/tmp/'], {
    env,
    capture: true,
  })
    .split('\0')
    .filter(Boolean);
  if (tracked.length) {
    const paths = tracked.map((file) => `  ${JSON.stringify(file)}`).join('\n');
    throw new Error(`Keep generated local files out of commits. Review these paths:\n${paths}`);
  }
  report('PASS tracked local artifacts check');
}

export function runChecks(
  profile,
  { run = execute, report = console.log, env = process.env, platform = process.platform } = {},
) {
  if (!profiles.includes(profile))
    throw new Error(`Choose a check profile: ${profiles.join(', ')}.`);
  if (Number(process.versions.node.split('.')[0]) < 24)
    throw new Error('Install Node.js 24 or newer.');
  if (profile === 'artifacts') {
    checkArtifacts(run, env, report);
    return;
  }
  if (platform !== 'linux') {
    throw new Error(
      `check:${profile} requires Linux or WSL for Go tests. Run npm run check here for Web checks.`,
    );
  }

  const repository = profile === 'repo' || profile === 'full';
  if (repository) checkArtifacts(run, env, report);
  const goEnv = { ...env, GOWORK: 'off', GOTOOLCHAIN: env.GOTOOLCHAIN || 'auto' };
  for (const variable of postgresVariables) delete goEnv[variable];
  const { version, modules } = readGoWorkspace(run, goEnv);
  report(`Go toolchain ${version}`);

  if (repository) {
    run('npm', ['run', 'check'], { env });
    report('PASS Web and contracts');
    run('npm', ['run', 'check:docs'], { env });
    report('PASS documentation links');
    run('node', ['scripts/scan-secrets.mjs'], { env });
    report('PASS source secret check');
  }

  if (profile !== 'postgres') {
    run('node', ['--test', 'scripts/check.test.mjs'], { env: goEnv });
    const unformatted = run(
      'gofmt',
      ['-l', ...modules, 'scripts/check-module-boundaries_test.go'],
      {
        env: goEnv,
        capture: true,
      },
    ).trim();
    if (unformatted)
      throw new Error(`Go formatting check failed. Format these files:\n${unformatted}`);
    run('go', ['test', '-count=1', './scripts/check-module-boundaries_test.go'], { env: goEnv });
    for (const module of modules) {
      run('go', ['-C', module, 'mod', 'download'], { env: goEnv });
      run('go', ['-C', module, 'vet', './...'], { env: goEnv });
      run('go', ['-C', module, 'test', '-count=1', './...'], { env: goEnv });
    }
    report('PASS Go formatting, boundaries, vet and unit tests');
  }

  if (profile === 'postgres' || profile === 'full') {
    run('go', ['-C', 'apps/control-plane', 'run', './cmd/test-postgres'], { env: goEnv });
    report('PASS PostgreSQL integration tests');
  } else {
    report('NOT RUN PostgreSQL integration tests. Use npm run check:postgres.');
  }

  if (profile === 'full') {
    run('npm', ['run', 'test:e2e'], { env });
    run('npm', ['run', 'test:perf'], { env });
    report('PASS Playwright E2E and performance tests');
  } else if (profile === 'repo') {
    report(
      'NOT RUN Playwright E2E and performance tests. Use npm run test:e2e and npm run test:perf.',
    );
  }
  if (repository) {
    report('NOT RUN nerdctl runtime and live model acceptance. Use the task-specific runbooks.');
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [profile, ...extra] = process.argv.slice(2);
  try {
    if (extra.length) throw new Error(`check:${profile} does not accept extra arguments.`);
    const env = { ...process.env };
    const localGo = path.join(root, '.tools', 'go', 'bin');
    if (existsSync(path.join(localGo, 'go')))
      env.PATH = `${localGo}${path.delimiter}${env.PATH ?? ''}`;
    runChecks(profile, { env });
  } catch (error) {
    console.error(`FAIL ${error.message}`);
    process.exitCode = 1;
  }
}
