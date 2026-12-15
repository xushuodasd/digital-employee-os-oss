import assert from 'node:assert/strict';
import test from 'node:test';
import { checkControlPlaneRoutes } from './control-plane-route-contract.mjs';

const sources = (router, aiProxy = '') => [
  { file: 'router.go', source: router },
  { file: 'ai_proxy.go', source: aiProxy },
];

test('matches named paths, explicit methods, and multiline registrations', () => {
  const router = [
    'mux.HandleFunc("GET /healthz", h.health)',
    'mux.HandleFunc("POST /internal/v1/billing/reserve", h.reserveBilling)',
    'mux.HandleFunc("GET /v1/orgs/{orgId}/items", h.listItems)',
    'mux.Handle(',
    '  `POST /v1/orgs/{orgId}/items`, h.createItem,',
    ')',
  ].join('\n');
  const paths = {
    '/healthz': { get: {} },
    '/v1/orgs/{orgId}/items': { get: {}, post: {}, parameters: [], 'x-meta': true },
  };

  assert.equal(checkControlPlaneRoutes(sources(router), paths), 2);
});

test('rejects a documented operation that the router does not register', () => {
  const router = 'mux.HandleFunc("GET /v1/items", h.listItems)';
  const paths = { '/v1/items': { get: {}, post: {} } };

  assert.throws(
    () => checkControlPlaneRoutes(sources(router), paths),
    /Documented but not registered in router\.go or ai_proxy\.go:\n {2}POST \/v1\/items/,
  );
});

test('rejects a registered operation that the contract does not document', () => {
  const router = [
    'mux.HandleFunc("GET /v1/items", h.listItems)',
    'mux.HandleFunc("PATCH /v1/items/{id}", h.updateItem)',
  ].join('\n');
  const paths = { '/v1/items': { get: {} } };

  assert.throws(
    () => checkControlPlaneRoutes(sources(router), paths),
    /Registered but not documented in control-plane\.v1\.yaml:\n {2}PATCH \/v1\/items\/\{id\}/,
  );
});

test('checks the workspace AI proxy /ai/v1 surface in both directions', () => {
  const aiProxy = [
    'mux.HandleFunc("POST /ai/v1/chat/completions", proxy.chatCompletions)',
    'mux.HandleFunc("GET /ai/v1/models", proxy.listModels)',
  ].join('\n');
  const paths = {
    '/ai/v1/models': { get: {} },
    '/ai/v1/chat/completions': { post: {} },
  };

  assert.equal(checkControlPlaneRoutes(sources('', aiProxy), paths), 2);
  assert.throws(
    () =>
      checkControlPlaneRoutes(
        sources('', 'mux.HandleFunc("GET /ai/v1/models", proxy.listModels)'),
        paths,
      ),
    /Documented but not registered in router\.go or ai_proxy\.go:\n {2}POST \/ai\/v1\/chat\/completions/,
  );
  assert.throws(
    () => checkControlPlaneRoutes(sources('', aiProxy), { '/ai/v1/models': { get: {} } }),
    /Registered but not documented in control-plane\.v1\.yaml:\n {2}POST \/ai\/v1\/chat\/completions/,
  );
});

test('requires a static method and path for public registrations', () => {
  assert.throws(
    () => checkControlPlaneRoutes('mux.HandleFunc("/v1/items", h.items)', {}),
    /Specify an OpenAPI HTTP method for \/v1\/items in router\.go/,
  );
  assert.throws(
    () => checkControlPlaneRoutes('mux.HandleFunc("GET /v1/" + suffix, h.items)', {}),
    /Use a literal method and path in router\.go/,
  );
});
