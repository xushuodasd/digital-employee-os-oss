import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import SwaggerParser from '@apidevtools/swagger-parser';

const spec = fileURLToPath(
  new URL('../packages/contracts/openapi/control-plane.v1.yaml', import.meta.url),
);

test('official invocation operations document the gateway status and error payload', async () => {
  const api = await SwaggerParser.dereference(spec, { resolve: { http: false } });
  const path = '/v1/orgs/{orgId}/qiyao/model-invocations';
  for (const [method, route] of [
    ['post', path],
    ['get', `${path}/{invocationId}`],
  ]) {
    for (const [status, codes] of [
      [502, ['INVALID_GATEWAY_RESPONSE', 'OFFICIAL_MODELS_UNAVAILABLE']],
      [504, ['AI_GATEWAY_TIMEOUT']],
    ]) {
      const json = api.paths[route][method].responses[status]?.content?.['application/json'];
      assert.ok(json, `${method.toUpperCase()} ${route} must document ${status} JSON`);
      assert.equal(json.schema, api.components.schemas.Error);
      assert.deepEqual(
        Object.values(json.examples).map((example) => example.value.code),
        codes,
      );
      if (status === 502) {
        assert.equal(
          json.examples.gatewayUnavailable.value.message,
          'the model gateway could not complete the request',
        );
      }
    }
  }
});

test('H3 contracts describe resumable probes, video input and metered MP4 results', async () => {
  const gateway = fileURLToPath(
    new URL('../packages/contracts/openapi/ai-gateway.v1.yaml', import.meta.url),
  );
  const [control, internal] = await Promise.all(
    [spec, gateway].map((file) => SwaggerParser.dereference(file, { resolve: { http: false } })),
  );
  for (const schema of [
    control.components.schemas.OfficialModelCapability,
    internal.components.schemas.OfficialCapability,
  ]) {
    assert.equal(schema.type, 'string');
    assert.equal(schema.enum, undefined);
    assert.ok(schema['x-extensible-enum'].includes('video_generation'));
  }
  assert.deepEqual(internal.components.schemas.OfficialUnit['x-extensible-enum'].slice(-2), [
    'video_768p_second',
    'video_2k_second',
  ]);
  for (const [api, path, videoInput] of [
    [control, '/v1/model-operations/test', control.components.schemas.QiyaoOfficialInput],
    [
      internal,
      '/internal/v1/model-operations/test',
      internal.components.schemas.OfficialInvocationInput.properties.input,
    ],
  ]) {
    const probe = api.paths[path].post;
    const revision =
      probe.requestBody.content['application/json'].schema.properties.expectedRevision;
    assert.equal(revision.type, 'integer');
    assert.equal(revision.minimum, 0);
    assert.ok(
      !probe.requestBody.content['application/json'].schema.required.includes('expectedRevision'),
    );
    assert.ok(probe.responses[409]);
    const pending = probe.responses[202];
    assert.equal(pending?.headers['Retry-After'].schema.example, 5);
    assert.deepEqual(pending.content['application/json'].schema.properties.status.enum, [
      'running',
    ]);
    const video = videoInput.properties.video;
    assert.equal(video.properties.durationSeconds.minimum, 4);
    assert.equal(video.properties.durationSeconds.maximum, 15);
    assert.deepEqual(video.properties.resolution.enum, ['768P', '2K']);
    assert.ok(video.properties.aspectRatio.enum.includes('adaptive'));
    const clip = api.components.schemas.OfficialVideoClip;
    assert.deepEqual(clip.properties.mediaType.enum, ['video/mp4']);
    assert.equal(clip.properties.data.format, 'byte');
  }
});
