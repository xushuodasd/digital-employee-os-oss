import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  auditKnownDrift,
  bundleOpenApi,
  checkedSpecs,
  evaluateCompatibility,
  findBreakingChanges,
  formatFinding,
  frozenFindingIds,
  parseArguments,
  parseSemver,
  semanticFingerprint,
  serializePublishedOpenApi,
  shouldFailSpec,
  skippedSpecs,
  splitBreakingChanges,
  validateRebaselineCommit,
  verifyOasdiffVersion,
  verifySpecCoverage,
} from './published-openapi-compatibility.mjs';

function fixture() {
  const response = {
    description: 'Completed',
    content: {
      'application/json': {
        schema: {
          type: 'object',
          required: ['state', 'total'],
          properties: {
            state: { type: 'string', enum: ['completed'] },
            total: { type: 'integer' },
          },
        },
      },
      'text/event-stream': { schema: { type: 'string' } },
    },
  };
  return {
    openapi: '3.0.3',
    info: { title: 'Compatibility fixture', version: '1.0.0' },
    paths: {
      '/invocations': {
        post: {
          requestBody: {
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: { mode: { type: 'string', enum: ['sync', 'async'] } },
                },
              },
            },
          },
          responses: {
            200: response,
            504: { description: 'Gateway timeout' },
          },
        },
      },
    },
  };
}

test('oasdiff rejects breaking wire changes and permits additions', async (t) => {
  verifyOasdiffVersion();
  const published = fixture();
  const changes = {
    'removing the invocation operation': (doc) => delete doc.paths['/invocations'],
    'removing an error status': (doc) => delete doc.responses[504],
    'removing SSE': (doc) => delete doc.responses[200].content['text/event-stream'],
    'narrowing the request enum': (doc) => doc.request.properties.mode.enum.pop(),
    'adding a required request property': (doc) => (doc.request.required = ['mode']),
    'changing a response type': (doc) => (doc.schema.properties.total.type = 'string'),
    'making a response property optional': (doc) => doc.schema.required.pop(),
    'expanding a closed response enum': (doc) => doc.schema.properties.state.enum.push('failed'),
  };
  const rootOperation = (spec) => {
    const operation = spec.paths['/invocations'].post;
    return {
      paths: spec.paths,
      responses: operation.responses,
      request: operation.requestBody.content['application/json'].schema,
      schema: operation.responses[200].content['application/json'].schema,
    };
  };
  for (const [name, mutate] of Object.entries(changes)) {
    await t.test(name, async () => {
      const candidate = structuredClone(published);
      mutate(rootOperation(candidate));
      assert.notEqual((await findBreakingChanges(published, candidate)).length, 0);
    });
  }

  const candidate = structuredClone(published);
  const { schema, responses, paths } = rootOperation(candidate);
  schema.properties.traceId = { type: 'string' };
  responses[502] = { description: 'Bad gateway' };
  paths['/new'] = { get: { responses: { 204: { description: 'New operation' } } } };
  assert.deepEqual(await findBreakingChanges(published, candidate), []);
});

test('grandfathers only the same semantic finding from the fixed handoff revision', async () => {
  const published = fixture();
  const handoff = structuredClone(published);
  delete handoff.paths['/invocations'].post.responses[504];
  const current = structuredClone(handoff);
  delete current.paths['/invocations'].post.responses[200].content['text/event-stream'];
  const historical = (await findBreakingChanges(published, handoff)).map(semanticFingerprint);
  const changes = await findBreakingChanges(published, current);
  const split = splitBreakingChanges(historical, changes);
  assert.equal(split.known.length, 1);
  assert.equal(split.added.length, 1);
  assert.deepEqual(splitBreakingChanges(historical, []), { known: [], added: [] });
});

test('bundles sibling contract references and rejects references outside the contract set', async () => {
  const published = fixture();
  const gateway = fixture();
  gateway.components = { schemas: { Total: { type: 'integer' } } };
  const schema =
    published.paths['/invocations'].post.responses[200].content['application/json'].schema;
  schema.properties.total = { $ref: './ai-gateway.v1.yaml#/components/schemas/Total' };
  const bundle = async () =>
    bundleOpenApi('control-plane.v1.yaml', {
      'control-plane.v1.yaml': JSON.stringify(published),
      'ai-gateway.v1.yaml': JSON.stringify(gateway),
    });
  assert.equal(
    (await bundle()).paths['/invocations'].post.responses[200].content['application/json'].schema
      .properties.total.type,
    'integer',
  );
  schema.properties.total = { $ref: '../versions.json' };
  await assert.rejects(bundle, /Error reading file .*versions\.json/);
});

function finding(id, overrides = {}) {
  return {
    id,
    fingerprint: '0123456789ab',
    operation: 'GET',
    path: '/fixture',
    text: `${id} finding`,
    ...overrides,
  };
}

test('freezes only additive finding ids and rejects any other class', () => {
  assert.equal(frozenFindingIds.has('response-property-enum-value-added'), true);
  assert.equal(frozenFindingIds.has('response-property-became-optional'), true);
  assert.equal(frozenFindingIds.has('response-property-became-not-enum'), true);
  assert.equal(frozenFindingIds.has('request-property-pattern-added'), false);
  assert.equal(frozenFindingIds.has('response-success-status-removed'), false);

  const additive = finding('response-property-enum-value-added');
  const relaxation = finding('response-property-became-not-enum');
  const historical = [additive, relaxation].map(semanticFingerprint);
  const audit = auditKnownDrift(historical, [additive, relaxation]);
  assert.equal(audit.known.length, 2);
  assert.equal(audit.added.length, 0);
  assert.deepEqual(audit.stale, []);
  assert.deepEqual(audit.disallowed, []);

  const narrowing = finding('request-property-pattern-added');
  const disallowed = auditKnownDrift([semanticFingerprint(narrowing)], [narrowing]);
  assert.equal(disallowed.disallowed.length, 1);
  assert.equal(disallowed.disallowed[0].id, 'request-property-pattern-added');
});

test('rejects frozen fingerprints that no longer match a current finding', () => {
  const frozen = finding('response-property-enum-value-added');
  const changed = finding('response-property-enum-value-added', { text: 'changed finding' });
  const audit = auditKnownDrift([semanticFingerprint(frozen)], [changed]);
  assert.deepEqual(audit.stale, [semanticFingerprint(frozen)]);
  assert.equal(audit.known.length, 0);
  assert.equal(audit.added.length, 1);
  assert.deepEqual(audit.disallowed, []);
});

test('coverage requires every published spec to be classified and skip list to stay stale', () => {
  const published = [
    'agentd.v1.yaml',
    'ai-gateway.v1.yaml',
    'control-plane.v1.yaml',
    'node-agent.v1.yaml',
  ];
  const current = [...published, 'daily-brief-runner.v1.yaml'];
  assert.deepEqual(skippedSpecs, ['daily-brief-runner.v1.yaml']);
  assert.deepEqual(verifySpecCoverage({ publishedSpecs: published, currentSpecs: current }), []);
  assert.match(
    verifySpecCoverage({
      publishedSpecs: [...published, 'daily-brief-runner.v1.yaml'],
      currentSpecs: current,
    }).join('\n'),
    /daily-brief-runner\.v1\.yaml exists at the published commit; remove it from the skip list/,
  );
  assert.match(
    verifySpecCoverage({
      publishedSpecs: published,
      currentSpecs: [...current, 'new.v1.yaml'],
    }).join('\n'),
    /new\.v1\.yaml is not covered/,
  );
  assert.match(
    verifySpecCoverage({
      publishedSpecs: [...published, 'unclassified.v1.yaml'],
      currentSpecs: current,
    }).join('\n'),
    /unclassified\.v1\.yaml exists at the published commit but is not classified/,
  );
});

test('--rebaseline argument validation', () => {
  const sha = 'a'.repeat(40);
  assert.deepEqual(parseArguments([]), { mode: 'check', strict: false });
  assert.deepEqual(parseArguments(['--strict']), { mode: 'check', strict: true });
  assert.deepEqual(parseArguments(['--rebaseline', sha]), { mode: 'rebaseline', commit: sha });
  assert.throws(() => parseArguments(['--rebaseline']), /exactly one full 40-hex commit SHA/);
  assert.throws(
    () => parseArguments(['--rebaseline', sha, '--strict']),
    /exactly one full 40-hex commit SHA/,
  );
  assert.throws(() => parseArguments(['--strict', sha]), /Expected no arguments/);
  assert.throws(() => parseArguments(['--bogus']), /Expected no arguments/);
  assert.throws(() => validateRebaselineCommit('not-a-sha'), /full 40-hex commit SHA/);
});

test('--rebaseline rejects commits that do not resolve or are not ancestors of HEAD', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'deos-rebaseline-'));
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  try {
    git('init', '-b', 'main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    writeFileSync(path.join(dir, 'a.txt'), 'a');
    git('add', '.');
    git('commit', '-m', 'a');
    const head = git('rev-parse', 'HEAD');
    const tree = git('rev-parse', 'HEAD^{tree}');
    const sibling = git('commit-tree', tree, '-m', 'sibling');

    assert.equal(validateRebaselineCommit(head, { cwd: dir }), head);
    assert.throws(() => validateRebaselineCommit(sibling, { cwd: dir }), /not an ancestor of HEAD/);
    assert.throws(
      () => validateRebaselineCommit('f'.repeat(40), { cwd: dir }),
      /not available in this repository/,
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rebaseline serialization is deterministic with stable keys and sorted fingerprints', () => {
  const document = {
    publishedCommit: 'a'.repeat(40),
    knownDriftCommit: 'b'.repeat(40),
    knownDrift: {
      'node-agent.v1.yaml': ['2'.repeat(64), '1'.repeat(64)],
      'control-plane.v1.yaml': [],
      'agentd.v1.yaml': [],
      'ai-gateway.v1.yaml': ['c'.repeat(64)],
    },
  };
  const first = serializePublishedOpenApi(document);
  const second = serializePublishedOpenApi(JSON.parse(first));
  assert.equal(first, second);
  assert.ok(first.endsWith('}\n'));
  const parsed = JSON.parse(first);
  assert.deepEqual(Object.keys(parsed.knownDrift), checkedSpecs);
  assert.deepEqual(parsed.knownDrift['node-agent.v1.yaml'], ['1'.repeat(64), '2'.repeat(64)]);
  assert.deepEqual(parsed.knownDrift['ai-gateway.v1.yaml'], ['c'.repeat(64)]);
});

test('treats a request pattern that accepts every prior enum value as compatible', async () => {
  verifyOasdiffVersion();
  const published = fixture();
  const requestSchema = (spec) =>
    spec.paths['/invocations'].post.requestBody.content['application/json'].schema.properties.mode;

  const broadened = structuredClone(published);
  delete requestSchema(broadened).enum;
  requestSchema(broadened).pattern = '^(sync|async|batch)$';
  assert.deepEqual(await findBreakingChanges(published, broadened), []);

  const narrowed = structuredClone(published);
  delete requestSchema(narrowed).enum;
  requestSchema(narrowed).pattern = '^sync$';
  const findings = await findBreakingChanges(published, narrowed);
  assert.equal(findings.filter((entry) => entry.id === 'request-property-pattern-added').length, 1);
});

test('a major-version bump accepts breaking findings that a same-major change would fail', () => {
  const breaking = finding('request-parameter-became-required', {
    operation: 'GET',
    path: '/v1/workloads',
    text: 'the `query` request parameter `orgId` became required',
  });
  const sameMajor = evaluateCompatibility({
    baselineVersion: '1.7.0',
    candidateVersion: '1.8.0',
    historical: [],
    findings: [breaking],
  });
  assert.equal(sameMajor.majorBump, false);
  assert.equal(sameMajor.added.length, 1);
  assert.equal(sameMajor.accepted.length, 0);
  assert.equal(shouldFailSpec(sameMajor, true), true);

  const lower = evaluateCompatibility({
    baselineVersion: '2.0.0',
    candidateVersion: '1.9.0',
    historical: [],
    findings: [breaking],
  });
  assert.equal(lower.majorBump, false);
  assert.equal(lower.added.length, 1);

  const major = evaluateCompatibility({
    baselineVersion: '1.7.0',
    candidateVersion: '2.0.0',
    historical: [],
    findings: [breaking],
  });
  assert.equal(major.majorBump, true);
  assert.equal(major.added.length, 0);
  assert.equal(major.accepted.length, 1);
  assert.equal(major.accepted[0].id, 'request-parameter-became-required');
  assert.equal(shouldFailSpec(major, true), false);
});

test('a major-version bump keeps additive findings reviewable instead of counting them as accepted breaks', () => {
  const additive = finding('response-property-became-not-enum');
  const evaluation = evaluateCompatibility({
    baselineVersion: '1.7.0',
    candidateVersion: '2.0.0',
    historical: [],
    findings: [additive],
  });
  assert.equal(evaluation.accepted.length, 0);
  assert.equal(evaluation.additive.length, 1);
  assert.equal(evaluation.additive[0].id, 'response-property-became-not-enum');
  assert.equal(shouldFailSpec(evaluation, true), false);
});

test('invalid or missing OpenAPI versions throw', () => {
  for (const version of [undefined, null, '', '1.7', 'v1.7.0', '01.7.0', '1.07.0', '1.7.0.0']) {
    assert.throws(() => parseSemver(version), /semantic version/);
  }
  assert.deepEqual(parseSemver('2.0.0'), { major: 2, minor: 0, patch: 0 });
  assert.deepEqual(parseSemver('1.7.0-rc.1+build.5'), { major: 1, minor: 7, patch: 0 });
  assert.throws(
    () =>
      evaluateCompatibility({
        baselineVersion: undefined,
        candidateVersion: '2.0.0',
        historical: [],
        findings: [],
      }),
    /semantic version/,
  );
  assert.throws(
    () =>
      evaluateCompatibility({
        baselineVersion: '1.7.0',
        candidateVersion: undefined,
        historical: [],
        findings: [],
      }),
    /semantic version/,
  );
});

test('accepted major breaks are reported through the shared formatter', () => {
  const breaking = finding('request-parameter-became-required', {
    operation: 'GET',
    path: '/v1/workloads',
    text: 'the `query` request parameter `orgId` became required',
  });
  assert.equal(
    formatFinding('Accepted for major-version bump', breaking),
    'Accepted for major-version bump [request-parameter-became-required] GET /v1/workloads: the `query` request parameter `orgId` became required',
  );
});
