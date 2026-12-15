import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import SwaggerParser from '@apidevtools/swagger-parser';

const root = fileURLToPath(new URL('../', import.meta.url));
const relativeDir = 'packages/contracts/openapi';
const openApiDir = path.join(root, relativeDir);
const publishedFile = path.join(root, 'packages/contracts/published-openapi.json');

// Every OpenAPI document that existed at a pinned published commit is compared.
// Keep this list explicit so the frozen fingerprints stay reviewable.
export const checkedSpecs = [
  'control-plane.v1.yaml',
  'ai-gateway.v1.yaml',
  'node-agent.v1.yaml',
  'agentd.v1.yaml',
];

// daily-brief-runner.v1.yaml was introduced after the currently pinned release
// commit (572d8eb). It is intentionally unchecked until the next rebaseline
// publishes a baseline that contains it. The coverage guard fails when that
// assumption changes, forcing this list to be revisited.
export const skippedSpecs = ['daily-brief-runner.v1.yaml'];

// Only additive, backward-compatible oasdiff classes may be frozen as known
// drift. Everything else must fail the check and be fixed or published as a
// new major version.
// - response-property-enum-value-added: the server may return a new enum value.
//   Clients must tolerate unknown values (the desktop SDK does); old responses
//   remain valid.
// - response-property-became-optional: the property is still served, but the
//   contract no longer lists it as required. Consumers must tolerate absence;
//   this only removes a guarantee, it does not change the wire type.
// - response-property-became-not-enum: the response property still returns the
//   previously enumerated values, but the enum constraint was relaxed. This
//   widens what clients may receive; it never removes an old value.
export const frozenFindingIds = new Set([
  'response-property-enum-value-added',
  'response-property-became-optional',
  'response-property-became-not-enum',
]);

const oasdiffVersion = '1.41.0';
const operationMethods = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'];
const oasdiffStatusRules = new Set([
  'response-success-status-removed',
  'response-non-success-status-removed',
]);

export function verifyOasdiffVersion() {
  const { error, status, stdout } = spawnSync('oasdiff', ['--version'], { encoding: 'utf8' });
  if (error || status !== 0 || stdout.trim() !== `oasdiff version ${oasdiffVersion}`) {
    throw new Error(`Install oasdiff ${oasdiffVersion} and add it to PATH.`, { cause: error });
  }
}

function gitSpec(commit, file) {
  if (!/^[a-f0-9]{40}$/.test(commit))
    throw new Error('Published OpenAPI pins must be full Git SHAs.');
  try {
    return execFileSync('git', ['show', `${commit}:${relativeDir}/${file}`], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    throw new Error(`Cannot read ${file} at ${commit}. Fetch the pinned Git history.`, {
      cause: error,
    });
  }
}

export function specsAtCommit(commit) {
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error('OpenAPI baseline must be a full Git SHA.');
  const output = execFileSync('git', ['ls-tree', '--name-only', `${commit}:${relativeDir}`], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return output
    .split('\n')
    .map((name) => name.trim())
    .filter((name) => /\.ya?ml$/i.test(name))
    .sort();
}

export async function worktreeSpecs() {
  const names = await readdir(openApiDir);
  return names.filter((name) => /\.ya?ml$/i.test(name)).sort();
}

// Coverage must be exhaustive: every spec published at the pinned commit is
// either checked or explicitly skipped, and no spec may appear in the worktree
// without being classified. This makes the skip list self-invalidating.
export function verifySpecCoverage({
  publishedSpecs,
  currentSpecs,
  checked = checkedSpecs,
  skipped = skippedSpecs,
}) {
  const published = new Set(publishedSpecs);
  const current = new Set(currentSpecs);
  const checkedSet = new Set(checked);
  const skippedSet = new Set(skipped);
  const failures = [];

  for (const file of checked) {
    if (!published.has(file)) {
      failures.push(`Checked spec ${file} does not exist at the published commit.`);
    }
  }
  for (const file of skipped) {
    if (published.has(file)) {
      failures.push(
        `Skipped spec ${file} exists at the published commit; remove it from the skip list.`,
      );
    }
  }
  for (const file of published) {
    if (!checkedSet.has(file) && !skippedSet.has(file)) {
      failures.push(`Spec ${file} exists at the published commit but is not classified.`);
    }
  }
  for (const file of current) {
    if (!checkedSet.has(file) && !skippedSet.has(file)) {
      failures.push(
        `Spec ${file} is not covered by the compatibility check; add it to checkedSpecs.`,
      );
    }
  }
  return failures;
}

// Resolve intra-contract links against the requested Git tree, never today's
// gateway file or a network resource when bundling a published control plane.
export function bundleOpenApi(file, tree) {
  return SwaggerParser.bundle(path.join(openApiDir, file), {
    resolve: {
      http: false,
      file: {
        read({ url }) {
          const localPath = url.startsWith('file:') ? fileURLToPath(url) : decodeURI(url);
          const relative = path.relative(openApiDir, localPath);
          if (path.dirname(relative) !== '.' || !Object.hasOwn(tree, relative)) {
            throw new Error(`Reference outside the published OpenAPI set: ${url}`);
          }
          return tree[relative];
        },
      },
    },
  });
}

// Treat a declared status removed by itself as breaking. The upstream checker
// does not report every status-only deletion, including a removed 504.
function findRemovedResponseStatuses(base, candidate) {
  const findings = [];
  for (const [route, item] of Object.entries(base.paths)) {
    for (const method of operationMethods) {
      const previous = item[method]?.responses;
      const current = candidate.paths[route]?.[method]?.responses;
      if (!previous || !current) continue;
      for (const status of Object.keys(previous)) {
        if (Object.hasOwn(current, status)) continue;
        const id = 'declared-response-status-removed';
        const fingerprint = createHash('sha256')
          .update(JSON.stringify([id, method, route, status]))
          .digest('hex')
          .slice(0, 12);
        findings.push({
          id,
          fingerprint,
          operation: method.toUpperCase(),
          path: route,
          text: `removed the declared response status ${status}`,
        });
      }
    }
  }
  return findings;
}

function resolveLocalRef(document, schema) {
  let current = schema;
  const seen = new Set();
  while (current?.$ref?.startsWith('#/') && !seen.has(current.$ref)) {
    seen.add(current.$ref);
    let target = document;
    for (const segment of current.$ref.slice(2).split('/')) {
      target = target?.[segment.replace(/~1/g, '/').replace(/~0/g, '~')];
    }
    current = target;
  }
  return current;
}

function requestSchemaAt(document, finding) {
  const operation = document.paths?.[finding.path]?.[finding.operation?.toLowerCase()];
  const content = operation?.requestBody?.content;
  if (!content) return undefined;
  return resolveLocalRef(
    document,
    (content['application/json'] ?? Object.values(content)[0])?.schema,
  );
}

function schemaAtPath(document, schema, segments) {
  let current = resolveLocalRef(document, schema);
  for (const segment of segments) {
    if (!current) return undefined;
    const next = segment === 'items' ? current.items : current.properties?.[segment];
    current = resolveLocalRef(document, next);
  }
  return current;
}

// oasdiff flags every added request pattern as breaking. When the pattern
// replaces a narrower enum and accepts every value that enum allowed, the
// change only widens accepted requests, so it is not breaking. Keep the finding
// whenever the proof does not hold, so genuine narrowing still fails.
export function isEnumBroadeningPattern(base, candidate, finding) {
  if (finding.id !== 'request-property-pattern-added') return false;
  const property = /request property `([^`]+)`/.exec(finding.text)?.[1];
  const pattern = /pattern `([^`]+)`/.exec(finding.text)?.[1];
  if (!property || !pattern) return false;
  const segments = property.split('/');
  const before = schemaAtPath(base, requestSchemaAt(base, finding), segments);
  const after = schemaAtPath(candidate, requestSchemaAt(candidate, finding), segments);
  if (!Array.isArray(before?.enum) || before.enum.length === 0) return false;
  if (!before.enum.every((value) => typeof value === 'string')) return false;
  if (after?.pattern !== pattern) return false;
  try {
    const matcher = new RegExp(pattern);
    return before.enum.every((value) => matcher.test(value));
  } catch {
    return false;
  }
}

export async function findBreakingChanges(base, candidate) {
  const temp = await mkdtemp(path.join(tmpdir(), 'deos-openapi-'));
  const basePath = path.join(temp, 'base.json');
  const candidatePath = path.join(temp, 'candidate.json');
  try {
    await writeFile(basePath, JSON.stringify(base));
    await writeFile(candidatePath, JSON.stringify(candidate));
    const result = spawnSync(
      'oasdiff',
      [
        'breaking',
        '--fail-on',
        'WARN',
        '--allow-external-refs=false',
        '--format',
        'json',
        basePath,
        candidatePath,
      ],
      { cwd: temp, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 },
    );
    if (result.error || (result.status !== 0 && result.status !== 1)) {
      throw new Error(
        `oasdiff comparison failed (${result.status ?? result.signal}): ${result.stderr}`,
        {
          cause: result.error,
        },
      );
    }
    const findings = JSON.parse(result.stdout);
    if (!Array.isArray(findings) || (findings.length === 0) !== (result.status === 0)) {
      throw new Error('oasdiff returned an inconsistent breaking-change result.');
    }
    for (const finding of findings) {
      if (!finding?.id || !finding?.text || !/^[a-f0-9]{12}$/.test(finding.fingerprint)) {
        throw new Error('oasdiff returned a breaking change without a semantic fingerprint.');
      }
    }
    return [
      ...findings
        .filter((finding) => !oasdiffStatusRules.has(finding.id))
        .filter((finding) => !isEnumBroadeningPattern(base, candidate, finding)),
      ...findRemovedResponseStatuses(base, candidate),
    ];
  } finally {
    for (const file of [basePath, candidatePath]) {
      await unlink(file).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
    await rmdir(temp);
  }
}

export function semanticFingerprint({ id, fingerprint, operation, path, text }) {
  return createHash('sha256')
    .update(JSON.stringify([id, fingerprint, operation, path, text]))
    .digest('hex');
}

export function splitBreakingChanges(historical, changes) {
  const historicalKeys = new Set(historical);
  const known = [];
  const added = [];
  for (const finding of changes) {
    (historicalKeys.has(semanticFingerprint(finding)) ? known : added).push(finding);
  }
  return { known, added };
}

// The frozen list is exact: every fingerprint must still describe a current
// finding, and every frozen finding must be an allowed additive class. A
// fingerprint that no longer matches is stale drift and must be removed; a
// disallowed id means a breaking change is being hidden.
export function auditKnownDrift(historical, changes) {
  const byFingerprint = new Map(changes.map((finding) => [semanticFingerprint(finding), finding]));
  const stale = historical.filter((fingerprint) => !byFingerprint.has(fingerprint));
  const disallowed = historical
    .map((fingerprint) => byFingerprint.get(fingerprint))
    .filter((finding) => finding && !frozenFindingIds.has(finding.id));
  return { ...splitBreakingChanges(historical, changes), stale, disallowed };
}

export function parseSemver(version) {
  if (typeof version !== 'string') {
    throw new Error('OpenAPI info.version must be a semantic version string.');
  }
  const match =
    /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(
      version,
    );
  if (!match) {
    throw new Error(`OpenAPI info.version is not a valid semantic version: ${version}`);
  }
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

// A release that bumps the contract's major version accepts its breaking
// findings. Additive classes are not counted as accepted breaks: they remain
// reviewable additions that a later rebaseline can freeze.
export function evaluateCompatibility({ baselineVersion, candidateVersion, historical, findings }) {
  const baseline = parseSemver(baselineVersion);
  const candidate = parseSemver(candidateVersion);
  const majorBump = candidate.major > baseline.major;
  const { known, added, stale, disallowed } = auditKnownDrift(historical, findings);
  if (!majorBump) {
    return { majorBump, known, added, stale, disallowed, accepted: [], additive: [] };
  }
  return {
    majorBump,
    known,
    added: [],
    stale,
    disallowed,
    accepted: added.filter((finding) => !frozenFindingIds.has(finding.id)),
    additive: added.filter((finding) => frozenFindingIds.has(finding.id)),
  };
}

export function formatFinding(label, finding) {
  return `${label} [${finding.id}] ${finding.operation ?? ''} ${finding.path ?? ''}: ${finding.text}`;
}

export function shouldFailSpec({ known, added }, strict) {
  return added.length > 0 || (strict && known.length > 0);
}

export function parseArguments(args) {
  if (args.length === 0) return { mode: 'check', strict: false };
  if (args.length === 1 && args[0] === '--strict') return { mode: 'check', strict: true };
  if (args[0] === '--rebaseline') {
    if (args.length !== 2) {
      throw new Error('--rebaseline requires exactly one full 40-hex commit SHA.');
    }
    return { mode: 'rebaseline', commit: args[1] };
  }
  throw new Error('Expected no arguments, --strict, or --rebaseline <40-hex-sha>.');
}

export function validateRebaselineCommit(sha, { cwd = root } = {}) {
  if (!/^[a-f0-9]{40}$/i.test(sha)) {
    throw new Error('--rebaseline requires a full 40-hex commit SHA.');
  }
  const commit = sha.toLowerCase();
  let resolved;
  try {
    resolved = execFileSync('git', ['rev-parse', '--verify', `${commit}^{commit}`], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (error) {
    throw new Error(`Commit ${commit} is not available in this repository.`, { cause: error });
  }
  if (resolved !== commit) {
    throw new Error(`Commit ${commit} did not resolve to the expected commit.`);
  }
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', commit, 'HEAD'], {
      cwd,
      stdio: ['ignore', 'ignore', 'ignore'],
    });
  } catch (error) {
    throw new Error(`Commit ${commit} is not an ancestor of HEAD.`, { cause: error });
  }
  return commit;
}

export function serializePublishedOpenApi({ publishedCommit, knownDriftCommit, knownDrift }) {
  const ordered = {
    publishedCommit,
    knownDriftCommit,
    knownDrift: Object.fromEntries(
      checkedSpecs.map((file) => [file, [...(knownDrift?.[file] ?? [])].sort()]),
    ),
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

async function readPublishedBaseline() {
  const doc = JSON.parse(await readFile(publishedFile, 'utf8'));
  const { publishedCommit, knownDriftCommit, knownDrift } = doc;
  if (!/^[a-f0-9]{40}$/.test(publishedCommit ?? '')) {
    throw new Error(
      'Invalid published OpenAPI commit in packages/contracts/published-openapi.json.',
    );
  }
  if (!/^[a-f0-9]{40}$/.test(knownDriftCommit ?? '')) {
    throw new Error('Invalid known-drift commit in packages/contracts/published-openapi.json.');
  }
  if (!knownDrift || typeof knownDrift !== 'object' || Array.isArray(knownDrift)) {
    throw new Error('Missing knownDrift map in packages/contracts/published-openapi.json.');
  }
  const frozenSpecs = Object.keys(knownDrift).sort();
  if (frozenSpecs.join('\n') !== [...checkedSpecs].sort().join('\n')) {
    throw new Error(
      `knownDrift must contain exactly the checked specs (${checkedSpecs.join(', ')}).`,
    );
  }
  return { publishedCommit, knownDriftCommit, knownDrift };
}

function readTrees(commit) {
  const published = Object.fromEntries(checkedSpecs.map((file) => [file, gitSpec(commit, file)]));
  return published;
}

async function readWorktree() {
  return Object.fromEntries(
    await Promise.all(
      checkedSpecs.map(async (file) => [file, await readFile(path.join(openApiDir, file), 'utf8')]),
    ),
  );
}

async function collectFindings(published, worktree) {
  const results = {};
  for (const file of checkedSpecs) {
    const [before, current] = await Promise.all(
      [published, worktree].map((tree) => bundleOpenApi(file, tree)),
    );
    results[file] = {
      findings: await findBreakingChanges(before, current),
      baselineVersion: before.info?.version,
      candidateVersion: current.info?.version,
    };
  }
  return results;
}

async function validateCoverage(publishedCommit) {
  const failures = verifySpecCoverage({
    publishedSpecs: specsAtCommit(publishedCommit),
    currentSpecs: await worktreeSpecs(),
  });
  if (failures.length) throw new Error(failures.join('\n'));
}

async function runCheck(strict) {
  verifyOasdiffVersion();
  const { publishedCommit, knownDriftCommit, knownDrift } = await readPublishedBaseline();
  await validateCoverage(publishedCommit);

  console.log(`Published OpenAPI ${publishedCommit}; known drift through ${knownDriftCommit}.`);
  const published = readTrees(publishedCommit);
  const worktree = await readWorktree();
  const results = await collectFindings(published, worktree);

  for (const file of checkedSpecs) {
    const historical = knownDrift[file];
    if (
      !Array.isArray(historical) ||
      historical.some((fingerprint) => !/^[a-f0-9]{64}$/.test(fingerprint)) ||
      new Set(historical).size !== historical.length
    ) {
      throw new Error(`Invalid frozen breaking-change fingerprints for ${file}.`);
    }
    const evaluation = evaluateCompatibility({
      baselineVersion: results[file].baselineVersion,
      candidateVersion: results[file].candidateVersion,
      historical,
      findings: results[file].findings,
    });
    const { known, added, stale, disallowed, accepted, additive } = evaluation;
    if (stale.length) {
      throw new Error(
        `${file}: frozen fingerprints no longer match current findings (stale drift): ${stale.join(', ')}`,
      );
    }
    if (disallowed.length) {
      const ids = [...new Set(disallowed.map((finding) => finding.id))].join(', ');
      throw new Error(
        `${file}: frozen drift contains disallowed breaking-change classes (${ids}). Only additive classes may be frozen.`,
      );
    }
    const major = evaluation.majorBump
      ? ` (major bump ${results[file].baselineVersion} -> ${results[file].candidateVersion})`
      : '';
    console.log(
      `${file}: ${known.length} known, ${added.length} new breaking findings, ${accepted.length} accepted for a major-version bump${major}.`,
    );
    for (const [label, entries] of [
      ['Known drift', known],
      ['New break', added],
      ['Accepted for major-version bump', accepted],
      ['Accepted additive change', additive],
    ]) {
      for (const finding of entries) {
        console.error(formatFinding(label, finding));
      }
    }
    if (shouldFailSpec(evaluation, strict)) process.exitCode = 1;
  }
}

async function runRebaseline(sha) {
  verifyOasdiffVersion();
  const publishedCommit = validateRebaselineCommit(sha);
  await validateCoverage(publishedCommit);

  const published = readTrees(publishedCommit);
  const worktree = await readWorktree();
  const results = await collectFindings(published, worktree);

  const knownDrift = {};
  for (const file of checkedSpecs) {
    const frozen = [];
    for (const finding of results[file].findings) {
      if (!frozenFindingIds.has(finding.id)) {
        throw new Error(
          `Refusing to freeze ${finding.id} for ${file}; only additive classes may become known drift. Fix the contract before rebaselining.`,
        );
      }
      frozen.push(semanticFingerprint(finding));
    }
    knownDrift[file] = frozen.sort();
  }

  const knownDriftCommit = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: root,
    encoding: 'utf8',
  }).trim();
  const contents = serializePublishedOpenApi({ publishedCommit, knownDriftCommit, knownDrift });
  await writeFile(publishedFile, contents);
  console.log(
    `Wrote packages/contracts/published-openapi.json: ${publishedCommit} with drift through ${knownDriftCommit}.`,
  );
  for (const file of checkedSpecs) {
    console.log(`${file}: froze ${knownDrift[file].length} known drift fingerprints.`);
  }
}

async function main(args) {
  const options = parseArguments(args);
  if (options.mode === 'rebaseline') await runRebaseline(options.commit);
  else await runCheck(options.strict);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
