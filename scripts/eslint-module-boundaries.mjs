import path from 'node:path';
import { fileURLToPath } from 'node:url';

const webosSource = fileURLToPath(new URL('../apps/shell/src/', import.meta.url));

const forbiddenFeatures = {
  api: ['apps', 'personal-apps', 'portal', 'session', 'shell'],
  apps: ['portal'],
  'personal-apps': ['portal'],
  portal: ['apps', 'personal-apps', 'shell'],
  session: ['portal'],
  shell: ['portal'],
};

// Existing shared helpers and assets used directly by both features.
const sharedPaths = {
  api: /^personal-apps\/records$/,
  portal: /^shell\/id$/,
  shell: /^portal\/(?:routes$|assets\/)/,
};

function webosPath(filename) {
  return path.relative(webosSource, filename).split(path.sep).join('/');
}

function resolveSource(importer, specifier) {
  const [importPath] = specifier.split(/[?#]/, 1);
  if (importPath.startsWith('@/')) return webosPath(path.resolve(webosSource, importPath.slice(2)));
  if (importPath.startsWith('/src/')) {
    return webosPath(path.resolve(webosSource, importPath.slice('/src/'.length)));
  }
  if (importPath.startsWith('./') || importPath.startsWith('../')) {
    return webosPath(path.resolve(path.dirname(importer), importPath));
  }
  return '';
}

export default {
  rules: {
    'webos-module-boundaries': {
      meta: {
        type: 'problem',
        messages: {
          crossFeature:
            '"{{specifier}}" crosses the WebOS module boundary from {{from}} to {{to}}.',
        },
      },
      create(context) {
        const importer = context.filename;
        const [from] = webosPath(importer).split('/');
        if (!Object.hasOwn(forbiddenFeatures, from)) return {};
        const forbidden = forbiddenFeatures[from];

        function check(source) {
          const specifier =
            source?.type === 'TemplateLiteral' && source.expressions.length === 0
              ? source.quasis[0].value.cooked
              : source?.value;
          if (typeof specifier !== 'string') return;

          const target = resolveSource(importer, specifier);
          const [to] = target.split('/');
          if (
            !forbidden.includes(to) ||
            sharedPaths[from]?.test(target.replace(/\.[cm]?[jt]sx?$/, ''))
          ) {
            return;
          }
          context.report({
            node: source,
            messageId: 'crossFeature',
            data: { from, to, specifier },
          });
        }

        function checkSource(node) {
          check(node.source);
        }

        return {
          ImportDeclaration: checkSource,
          ExportNamedDeclaration: checkSource,
          ExportAllDeclaration: checkSource,
          ImportExpression: checkSource,
          TSImportType: checkSource,
          TSExternalModuleReference: (node) => check(node.expression),
          'CallExpression[callee.type="Identifier"][callee.name="require"]': (node) =>
            check(node.arguments[0]),
        };
      },
    },
  },
};
