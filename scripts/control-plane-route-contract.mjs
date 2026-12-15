// The control plane exposes two contract surfaces: the management API under
// /v1 (NewRouter) and the workspace AI proxy under /ai/v1 (NewAIProxyRouter).
const isContractPath = (path) =>
  path === '/v1' || path?.startsWith('/v1/') || path === '/ai/v1' || path?.startsWith('/ai/v1/');
const methods = new Set(['get', 'put', 'post', 'delete', 'patch', 'options', 'head', 'trace']);

function normalizeSources(sources) {
  // Keep accepting a bare router source so existing callers still work.
  const entries = Array.isArray(sources) ? sources : [sources];
  return entries.map((entry, index) =>
    typeof entry === 'string'
      ? { file: index === 0 ? 'router.go' : `source ${index + 1}`, source: entry }
      : entry,
  );
}

function registeredOperations(sources) {
  const operations = new Set();
  // Each registration table keeps literal method and path pairs so this check
  // needs no Go toolchain.
  const registrations =
    /^[ \t]*mux\.(?:HandleFunc|Handle)\s*\(\s*(?:(?:"([^"\r\n]*)"|`([^`\r\n]*)`)\s*,)?/gm;
  for (const { file, source } of sources) {
    const cleaned = source.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const [, quoted, raw] of cleaned.matchAll(registrations)) {
      const pattern = quoted ?? raw;
      if (pattern === undefined) {
        throw new Error(`Use a literal method and path in ${file} for mux registrations.`);
      }
      const [first, second] = pattern.split(/\s+/, 2);
      const [method, path] = first.startsWith('/') ? [undefined, first] : [first, second];
      if (!isContractPath(path)) continue;
      if (!methods.has(method?.toLowerCase()) || method !== method?.toUpperCase()) {
        throw new Error(`Specify an OpenAPI HTTP method for ${path} in ${file}.`);
      }
      operations.add(`${method} ${path}`);
    }
  }
  return operations;
}

export function checkControlPlaneRoutes(sources, paths) {
  const files = normalizeSources(sources);
  const registered = registeredOperations(files);
  const documented = new Set();
  for (const [path, item] of Object.entries(paths)) {
    if (!isContractPath(path)) continue;
    for (const method of Object.keys(item)) {
      if (methods.has(method)) documented.add(`${method.toUpperCase()} ${path}`);
    }
  }

  const fileList = [...new Set(files.map(({ file }) => file))].join(' or ');
  const missingRoutes = [...documented].filter((operation) => !registered.has(operation)).sort();
  const missingDocs = [...registered].filter((operation) => !documented.has(operation)).sort();
  const differences = [];
  if (missingRoutes.length) {
    differences.push(
      `Documented but not registered in ${fileList}:`,
      ...missingRoutes.map((op) => `  ${op}`),
    );
  }
  if (missingDocs.length) {
    differences.push(
      'Registered but not documented in control-plane.v1.yaml:',
      ...missingDocs.map((op) => `  ${op}`),
    );
  }
  if (differences.length) throw new Error(differences.join('\n'));
  return registered.size;
}
