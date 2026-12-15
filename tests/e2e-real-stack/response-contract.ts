import { readFileSync } from 'node:fs';
import path from 'node:path';
import Ajv, { type ValidateFunction } from 'ajv';
import yaml from 'js-yaml';
import type { Page, Response } from '@playwright/test';

// Validates every JSON response the real-stack UI receives against the
// versioned control-plane OpenAPI document. This is the automated half of the
// "response shapes are only checked by review" gap: an undocumented operation
// or a drifted field fails the real-stack suite.

type JsonObject = { [key: string]: unknown };
type Operation = { responses?: Record<string, ResponseSpec> };
type ResponseSpec = { content?: Record<string, { schema?: JsonObject }> };
type PathEntry = { template: string; regex: RegExp; item: JsonObject };

const specPath = path.resolve('packages/contracts/openapi/control-plane.v1.yaml');

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Converts OpenAPI 3.0 nullable and local refs into Ajv/JSON Schema form. */
function prepare(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map(prepare);
  }
  if (!isObject(node)) {
    return node;
  }
  const out: JsonObject = {};
  for (const [key, value] of Object.entries(node)) {
    out[key] = prepare(value);
  }
  if (out.nullable === true) {
    if (typeof out.type === 'string') {
      out.type = [out.type, 'null'];
    } else if (Array.isArray(out.type) && !out.type.includes('null')) {
      out.type = [...out.type, 'null'];
    }
    delete out.nullable;
  }
  if (typeof out.$ref === 'string' && out.$ref.startsWith('#/')) {
    out.$ref = `control-plane${out.$ref}`;
  }
  return out;
}

function loadDocument() {
  const raw: unknown = yaml.load(readFileSync(specPath, 'utf8'));
  if (!isObject(raw) || !isObject(raw.paths)) {
    throw new Error(`invalid OpenAPI document: ${specPath}`);
  }
  const document = prepare(raw) as JsonObject;
  const paths: PathEntry[] = Object.entries(document.paths as JsonObject).map(
    ([template, item]) => {
      if (!isObject(item)) {
        throw new Error(`invalid OpenAPI path item: ${template}`);
      }
      const pattern = template
        .split(/(\{[^}]+\})/)
        .map((part) =>
          part.startsWith('{') ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'),
        )
        .join('');
      return {
        template,
        regex: new RegExp(`^${pattern}$`),
        item,
      };
    },
  );
  return {
    ajv: new Ajv({ allErrors: true, strict: false, validateFormats: false }),
    document,
    paths,
  };
}

function operationFor(paths: PathEntry[], method: string, pathname: string): Operation | null {
  for (const entry of paths) {
    if (!entry.regex.test(pathname)) {
      continue;
    }
    const operation = entry.item[method.toLowerCase()];
    if (isObject(operation)) {
      return operation as Operation;
    }
  }
  return null;
}

function jsonSchema(operation: Operation, status: number): JsonObject | null {
  const responses = operation.responses ?? {};
  const spec = responses[String(status)] ?? responses.default;
  if (!isObject(spec)) {
    return null;
  }
  const content = (spec as ResponseSpec).content;
  if (!isObject(content)) {
    return null;
  }
  for (const [type, media] of Object.entries(content)) {
    if (!type.startsWith('application/json') || !isObject(media)) {
      continue;
    }
    const schema = (media as { schema?: unknown }).schema;
    if (isObject(schema)) {
      return schema;
    }
  }
  return null;
}

export type ResponseContract = { assertValid: () => Promise<void> };

export function attachResponseContract(page: Page): ResponseContract {
  const { ajv, document, paths } = loadDocument();
  ajv.addSchema(document, 'control-plane');
  const validators = new Map<string, ValidateFunction>();
  const failures: string[] = [];
  const checks: Promise<void>[] = [];

  const check = async (response: Response, method: string, pathname: string) => {
    const operation = operationFor(paths, method, pathname);
    if (!operation) {
      failures.push(`${method} ${pathname} is not documented in the OpenAPI contract`);
      return;
    }
    const schema = jsonSchema(operation, response.status());
    if (!schema) {
      return;
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      failures.push(`${method} ${pathname} ${response.status()}: response is not valid JSON`);
      return;
    }
    const key = JSON.stringify(schema);
    let validate = validators.get(key);
    if (!validate) {
      try {
        validate = ajv.compile(schema);
      } catch (error) {
        failures.push(`${method} ${pathname}: invalid response schema (${String(error)})`);
        return;
      }
      validators.set(key, validate);
    }
    if (!validate(body)) {
      failures.push(
        `${method} ${pathname} ${response.status()}: ${ajv.errorsText(validate.errors ?? [])}`,
      );
    }
  };

  page.on('response', (response) => {
    const request = response.request();
    if (request.method() === 'OPTIONS') {
      return;
    }
    const url = new URL(response.url());
    if (!url.pathname.startsWith('/v1/')) {
      return;
    }
    if (!(response.headers()['content-type'] ?? '').includes('application/json')) {
      return;
    }
    if (response.status() === 204) {
      return;
    }
    checks.push(check(response, request.method(), url.pathname));
  });

  return {
    assertValid: async () => {
      await Promise.all(checks);
      if (failures.length > 0) {
        throw new Error(`API responses violate the OpenAPI contract:\n${failures.join('\n')}`);
      }
    },
  };
}
