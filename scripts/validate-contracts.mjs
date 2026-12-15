import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import SwaggerParser from '@apidevtools/swagger-parser';
import { checkControlPlaneRoutes } from './control-plane-route-contract.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contractsDir = path.join(root, 'packages', 'contracts');

const schemaFiles = [
  'ai-action.schema.json',
  'app-manifest.schema.json',
  'workflow.schema.json',
  'event.schema.json',
  'agentd-config.schema.json',
  'dlc-manifest.schema.json',
  'dlc-package.schema.json',
];

const validationCases = [
  ['app-manifest.schema.json', 'app-manifest.example.json'],
  ['workflow.schema.json', 'workflow.example.json'],
  ['event.schema.json', 'event.example.json'],
  ['agentd-config.schema.json', 'agentd-config.example.json'],
  ['dlc-package.schema.json', 'dlc-package.example.json'],
];

const openapiFiles = [
  'control-plane.v1.yaml',
  'ai-gateway.v1.yaml',
  'node-agent.v1.yaml',
  'agentd.v1.yaml',
  'daily-brief-runner.v1.yaml',
];

const MAX_SOURCE_BYTES = 8 * 1024 * 1024;
const MAX_BUNDLE_BYTES = 12 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 64 * 1024;
const RESERVED_SEGMENT = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
const IDENTIFIER = /^[a-z][a-z0-9]*(?:[.-][a-z0-9]+)*$/;
const MANIFEST_FILE = 'qiyao.dlc.json';

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isText = (value, max) =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

function checkContentPath(filePath) {
  assert(typeof filePath === 'string', 'content path must be a string');
  assert(filePath.toLowerCase() !== MANIFEST_FILE, `content must not use ${MANIFEST_FILE}`);
  for (const segment of filePath.split('/')) {
    assert(!segment.endsWith('.'), `content path segment must not end with a dot: ${filePath}`);
    assert(!RESERVED_SEGMENT.test(segment), `content path uses a reserved name: ${filePath}`);
  }
}

function decodeFile(entry) {
  assert(typeof entry.data === 'string', `file data must be base64: ${entry.path}`);
  const bytes = Buffer.from(entry.data, 'base64');
  assert(
    bytes.toString('base64') === entry.data,
    `file data is not canonical base64: ${entry.path}`,
  );
  assert(
    createHash('sha256').update(bytes).digest('hex') === entry.sha256,
    `file sha256 does not match content: ${entry.path}`,
  );
  return bytes;
}

function checkWorkflowContent(filePath, text, files) {
  const flow = JSON.parse(text.toString('utf8'));
  assert(
    isRecord(flow) &&
      flow.format === 'qiyao.workflow' &&
      flow.version === 1 &&
      isText(flow.workflow?.name, 160) &&
      ['chat', 'task'].includes(flow.workflow?.flowMode) &&
      Array.isArray(flow.workflow?.graph?.nodes) &&
      Array.isArray(flow.workflow?.graph?.edges),
    `workflow content must be a 七曜 workflow JSON: ${filePath}`,
  );
  assert(files.has(filePath), `workflow content is missing: ${filePath}`);
}

// Cross-field rules from DLC SDK 0.1 validateManifest/readDlc that JSON Schema cannot express.
function checkDlcPackage(pkg) {
  const manifest = pkg.manifest;
  assert(
    manifest.id.includes('.') && manifest.id.startsWith(`${manifest.publisher}.`),
    'manifest id must be namespaced and start with the publisher',
  );
  for (const field of ['name', 'description', 'publisher', 'license']) {
    assert(
      isText(manifest[field], field === 'description' ? 2000 : 160),
      `manifest ${field} must be non-empty text`,
    );
  }
  assert(IDENTIFIER.test(manifest.publisher), 'manifest publisher must be a valid identifier');

  const required = manifest.compatibility.requiredCapabilities ?? [];
  const optional = manifest.compatibility.optionalCapabilities ?? [];
  const capabilities = [...required, ...optional];
  assert(
    new Set(capabilities).size === capabilities.length,
    'requiredCapabilities and optionalCapabilities must not repeat',
  );

  const content = new Map();
  const paths = new Set();
  for (const item of manifest.content) {
    assert(!content.has(item.id), `duplicate content id: ${item.id}`);
    content.set(item.id, item);
    if (item.kind === 'tool') {
      assert(item.ref !== undefined, `tool content must reference a registered tool: ${item.id}`);
      continue;
    }
    checkContentPath(item.path);
    const lower = item.path.toLowerCase();
    assert(!paths.has(lower), `duplicate content path: ${item.path}`);
    paths.add(lower);
  }

  for (const entrypoint of manifest.entrypoints) {
    const item = content.get(entrypoint);
    assert(
      item && ['page', 'workflow'].includes(item.kind),
      `entrypoint must reference a page or workflow: ${entrypoint}`,
    );
  }

  const dependencyIds = new Set();
  for (const dependency of manifest.dependencies) {
    assert(dependency.id !== manifest.id, 'manifest must not depend on itself');
    assert(!dependencyIds.has(dependency.id), `duplicate dependency: ${dependency.id}`);
    dependencyIds.add(dependency.id);
  }

  for (const permission of manifest.permissions) {
    assert(
      isText(permission.scope, 160) && isText(permission.destination, 160),
      'permission scope and destination must be non-empty text',
    );
  }

  if (manifest.dataVersion > 1 || manifest.migration !== undefined) {
    assert(
      isRecord(manifest.migration) &&
        isText(manifest.migration.upgrade, 2000) &&
        isText(manifest.migration.rollback, 2000),
      'data migration requires upgrade and rollback notes',
    );
  }
  assert(
    Buffer.byteLength(JSON.stringify(manifest)) <= MAX_MANIFEST_BYTES,
    'manifest exceeds 64 KiB',
  );

  const expected = new Map(
    manifest.content.filter((item) => item.kind !== 'tool').map((item) => [item.path, item]),
  );
  const files = new Map();
  let total = 0;
  for (const entry of pkg.files) {
    const item = expected.get(entry.path);
    assert(item !== undefined, `package contains an undeclared file: ${entry.path}`);
    assert(!files.has(entry.path), `package repeats a file: ${entry.path}`);
    const bytes = decodeFile(entry);
    total += bytes.length;
    assert(total <= MAX_SOURCE_BYTES, 'package source files exceed 8 MiB');
    files.set(entry.path, bytes);
  }
  assert(expected.size === files.size, 'package is missing a declared content file');
  assert(Buffer.byteLength(JSON.stringify(pkg)) <= MAX_BUNDLE_BYTES, 'package exceeds 12 MiB');

  for (const item of expected.values()) {
    if (item.kind === 'workflow') {
      checkWorkflowContent(item.path, files.get(item.path), files);
    }
    if (item.kind === 'agent') {
      assert(
        isRecord(JSON.parse(files.get(item.path).toString('utf8'))),
        `agent content must be a JSON object: ${item.path}`,
      );
    }
  }
  return pkg;
}

function rejects(validate, check, mutate) {
  const pkg = structuredClone(example);
  mutate(pkg);
  if (!validate(pkg)) return true;
  try {
    check(pkg);
    return false;
  } catch {
    return true;
  }
}

function negativeCases(validate, checkDlc) {
  return [
    [
      'package format is qiyao.dlc/1',
      (pkg) => {
        pkg.format = 'qiyao.dlc/2';
      },
    ],
    [
      'manifest id stays inside the publisher namespace',
      (pkg) => {
        pkg.manifest.id = 'other.briefing';
      },
    ],
    [
      'entrypoints reference declared page or workflow content',
      (pkg) => {
        pkg.manifest.entrypoints = ['missing'];
      },
    ],
    [
      'tool content carries no file path',
      (pkg) => {
        pkg.manifest.content[0] = {
          id: 'briefing',
          kind: 'tool',
          ref: 'bids.search',
          path: 'a.json',
        };
      },
    ],
    [
      'permissions declare a destination',
      (pkg) => {
        delete pkg.manifest.permissions[0].destination;
      },
    ],
    [
      'file sha256 matches the packaged bytes',
      (pkg) => {
        pkg.files[0].sha256 = '0'.repeat(64);
      },
    ],
    [
      'content ids are unique',
      (pkg) => {
        pkg.manifest.content.push({ ...pkg.manifest.content[0] });
      },
    ],
    [
      'dataVersion above 1 requires a migration note',
      (pkg) => {
        pkg.manifest.dataVersion = 2;
      },
    ],
    [
      'a suite cannot depend on itself',
      (pkg) => {
        pkg.manifest.dependencies = [{ id: pkg.manifest.id, version: '1.0.0' }];
      },
    ],
    [
      'descriptions cannot be blank',
      (pkg) => {
        pkg.manifest.description = '   ';
      },
    ],
  ].map(([name, mutate]) => ({
    name,
    ok: rejects(validate, checkDlc, mutate),
  }));
}

let example;

async function main() {
  const ajv = new Ajv({ allErrors: true, strict: false });
  addFormats(ajv);

  for (const file of schemaFiles) {
    const schema = JSON.parse(await readFile(path.join(contractsDir, 'schemas', file), 'utf8'));
    ajv.addSchema(schema, schema.$id);
  }

  for (const [schemaFile, exampleFile] of validationCases) {
    const schema = JSON.parse(
      await readFile(path.join(contractsDir, 'schemas', schemaFile), 'utf8'),
    );
    const validate = ajv.getSchema(schema.$id);
    if (!validate) {
      throw new Error(`schema not registered: ${schemaFile}`);
    }
    const value = JSON.parse(
      await readFile(path.join(contractsDir, 'examples', exampleFile), 'utf8'),
    );
    if (!validate(value)) {
      console.error(validate.errors);
      throw new Error(`example invalid: ${exampleFile}`);
    }
    console.log(`ok ${exampleFile}`);
  }

  const dlcSchema = JSON.parse(
    await readFile(path.join(contractsDir, 'schemas', 'dlc-package.schema.json'), 'utf8'),
  );
  const validateDlc = ajv.getSchema(dlcSchema.$id);
  example = JSON.parse(
    await readFile(path.join(contractsDir, 'examples', 'dlc-package.example.json'), 'utf8'),
  );
  checkDlcPackage(example);
  console.log('ok dlc-package.example.json (package cross-field rules)');

  for (const { name, ok } of negativeCases(validateDlc, checkDlcPackage)) {
    if (!ok) throw new Error(`negative DLC case was accepted: ${name}`);
    console.log(`ok rejects: ${name}`);
  }

  const frozen = JSON.parse(await readFile(path.join(contractsDir, 'versions.json'), 'utf8'));
  for (const file of openapiFiles) {
    const api = await SwaggerParser.validate(path.join(contractsDir, 'openapi', file));
    const expected = frozen.openapi[file];
    if (api.info.version !== expected) {
      throw new Error(
        `${file} is ${api.info.version} but versions.json freezes ${expected}; ` +
          'update the frozen record as a deliberate compatibility decision',
      );
    }
    console.log(`ok ${file} (frozen ${expected})`);
    if (file === 'control-plane.v1.yaml') {
      const [router, aiProxy] = await Promise.all(
        ['router.go', 'ai_proxy.go'].map((name) =>
          readFile(path.join(root, 'apps/control-plane/internal/httpapi', name), 'utf8'),
        ),
      );
      const count = checkControlPlaneRoutes(
        [
          { file: 'router.go', source: router },
          { file: 'ai_proxy.go', source: aiProxy },
        ],
        api.paths,
      );
      console.log(`ok control-plane method and path parity (${count} operations)`);
    }
  }

  const manifestSchema = JSON.parse(
    await readFile(path.join(contractsDir, 'schemas', 'app-manifest.schema.json'), 'utf8'),
  );
  const dlcManifestSchema = JSON.parse(
    await readFile(path.join(contractsDir, 'schemas', 'dlc-manifest.schema.json'), 'utf8'),
  );
  if (manifestSchema.properties.manifestVersion.const !== frozen.schemas['app-manifest']) {
    throw new Error('app-manifest version does not match versions.json');
  }
  if (dlcManifestSchema.properties.schemaVersion.const !== frozen.schemas['dlc-manifest']) {
    throw new Error('dlc-manifest version does not match versions.json');
  }
  if (dlcSchema.properties.format.const !== `qiyao.dlc/${frozen.packageFormats['qiyao.dlc']}`) {
    throw new Error('dlc package format does not match versions.json');
  }
  console.log('ok frozen schema and package versions');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
