import assert from 'node:assert/strict';
import test from 'node:test';
import { checkDocLinks } from './check-doc-links.mjs';

const documents = (readme) =>
  new Map([
    ['README.md', readme],
    ['docs/Guide.md', '# 接手项目\n## 验证入口\n## 验证入口\n'],
    ['docs/space name.md', '# Local guide\n'],
  ]);
const paths = ['README.md', 'docs/Guide.md', 'docs/space name.md'];

test('accepts relative files, directories, encoded paths, and repeated headings', () => {
  const readme = [
    '# Home',
    '[guide](./docs/Guide.md#接手项目)',
    '[directory](docs/)',
    '[heading](docs/Guide.md#验证入口-1)',
    '[same page](#home)',
    '[encoded path](docs/space%20name.md#local-guide)',
    '[path with spaces](<docs/space name.md>)',
  ].join('\n');

  assert.deepEqual(checkDocLinks(documents(readme), paths), []);
});

test('reports missing targets, bad path case, invalid anchors, and paths outside the repo', () => {
  const readme = [
    '[missing](docs/absent.md)',
    '[path case](docs/guide.md)',
    '[missing heading](docs/Guide.md#obsolete)',
    '[outside](../old-guide.md)',
  ].join('\n');

  assert.deepEqual(checkDocLinks(documents(readme), paths), [
    'README.md:1 missing path docs/absent.md',
    'README.md:2 missing path docs/guide.md',
    'README.md:3 missing heading docs/Guide.md#obsolete',
    'README.md:4 missing path ../old-guide.md',
  ]);
});

test('ignores external targets, inline code, and fenced samples', () => {
  const readme = [
    '[remote](https://example.invalid/missing)',
    '[email](mailto:demo@example.invalid)',
    '`[example](ignored.md)`',
    '```md',
    '[example](ignored.md)',
    '```',
    '~~~~md',
    '~~~',
    '[still a sample](ignored.md)',
    '~~~~',
  ].join('\n');

  assert.deepEqual(checkDocLinks(documents(readme), paths), []);
});
