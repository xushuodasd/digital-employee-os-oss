import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const markdown = /\.md$/i;
const localLink = /!?\[[^\]\r\n]*\]\(\s*(?:<([^>\r\n]+)>|([^\s)>]+))(?=[\s)])/g;

function scanMarkdown(content) {
  const anchors = new Set();
  const links = [];
  let fence;

  for (const [index, line] of content.split(/\r?\n/).entries()) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker?.[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }

    const heading = /^ {0,3}#{1,6}\s+(.+?)\s*#*$/.exec(line);
    if (heading) {
      const slug = heading[1]
        .trim()
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/<[^>]+>/g, '')
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s_-]/gu, '')
        .replace(/\s/g, '-');
      let anchor = slug;
      for (let suffix = 1; anchors.has(anchor); suffix++) {
        anchor = `${slug}-${suffix}`;
      }
      anchors.add(anchor);
    }

    const prose = line.replace(/(`+)[\s\S]*?\1/g, '');
    for (const [, angle, plain] of prose.matchAll(localLink)) {
      const href = angle ?? plain;
      if (!/^(?:[a-z][\w+.-]*:|\/\/)/i.test(href)) {
        links.push({ href, line: index + 1 });
      }
    }
  }

  return { anchors, links };
}

export function checkDocLinks(documents, files) {
  const targets = new Set(files);
  targets.add('.');
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== '.'; dir = path.posix.dirname(dir)) {
      targets.add(dir);
    }
  }

  const scanned = new Map([...documents].map(([file, content]) => [file, scanMarkdown(content)]));
  const errors = [];
  for (const [file, { links }] of scanned) {
    for (const { href, line } of links) {
      const [rawPath, rawAnchor] = href.split('#', 2);
      const location = `${file}:${line}`;
      let linkPath;
      let anchor;
      try {
        linkPath = decodeURIComponent(rawPath.split('?')[0]);
        anchor = rawAnchor && decodeURIComponent(rawAnchor);
      } catch {
        errors.push(`${location} invalid URL encoding ${href}`);
        continue;
      }
      const target = linkPath
        ? path.posix.join(linkPath.startsWith('/') ? '.' : path.posix.dirname(file), linkPath)
        : file;
      if (!targets.has(target.replace(/\/$/, '') || '.')) {
        errors.push(`${location} missing path ${href}`);
      } else if (anchor && scanned.has(target) && !scanned.get(target).anchors.has(anchor)) {
        errors.push(`${location} missing heading ${href}`);
      }
    }
  }
  return errors;
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--cached', '--others', '--exclude-standard'],
    {
      cwd: root,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    },
  )
    .split('\0')
    .filter((file) => file && existsSync(path.join(root, file)));
  const documents = new Map(
    files
      .filter((file) => markdown.test(file))
      .map((file) => [file, readFileSync(path.join(root, file), 'utf8')]),
  );
  const errors = checkDocLinks(documents, files);
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exitCode = 1;
  } else {
    console.log(`Checked local links in ${documents.size} Markdown files.`);
  }
}
