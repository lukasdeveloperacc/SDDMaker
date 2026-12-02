import { execFileSync } from 'node:child_process';
import path from 'node:path';
import MarkdownIt from 'markdown-it';
import { repoDir } from './env';

const markdown = new MarkdownIt({ html: false });
const external = /^[a-z][a-z0-9+.-]*:|^\//i;

function markdownLinks(content: string): string[] {
  const links: string[] = [];
  for (const block of markdown.parse(content, {})) {
    for (const token of block.children ?? []) {
      const href = token.type === 'link_open' ? token.attrGet('href') : token.type === 'image' ? token.attrGet('src') : null;
      if (typeof href === 'string' && href) links.push(href);
    }
  }
  return links;
}

// Only scan real opening tags. Quoted attributes, comments and raw-text elements can contain example markup.
function htmlLinks(content: string): { hrefs: string[]; base?: string } {
  const hrefs: string[] = [];
  let base: string | undefined;
  const tags = /<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title)\b(?:[^>"']|"[^"]*"|'[^']*')*>[\s\S]*?(?:<\/\1\s*>|$)|<([a-z][\w:-]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi;
  for (const match of content.matchAll(tags)) {
    const tag = match[2]?.toLowerCase();
    if (tag !== 'a' && tag !== 'base') continue;
    const attributes = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
    for (const attr of match[3].matchAll(attributes)) {
      if (attr[1].toLowerCase() !== 'href') continue;
      const value = (attr[2] ?? attr[3] ?? attr[4] ?? '').replace(/&(?:#\d+|#x[0-9a-f]+|[a-z][a-z0-9]*);/gi, (entity) => markdown.utils.unescapeAll(entity));
      if (tag === 'a') hrefs.push(value);
      else base ??= value;
      break;
    }
  }
  return { hrefs, base };
}

export function migrationLinkBlockers(projectId: number, baselineCommit: string, files: ReadonlyArray<{ path: string; content: string }>): string[] {
  const generated = new Set<string>(['.']);
  for (const file of files) {
    let name = file.path;
    while (!generated.has(name)) {
      generated.add(name);
      name = path.posix.dirname(name);
    }
  }
  const targets = new Map<string, Set<string>>();
  for (const file of files) {
    if (!/\.(?:md|html)$/i.test(file.path)) continue;
    const { hrefs, base } = file.path.endsWith('.html') ? htmlLinks(file.content) : { hrefs: markdownLinks(file.content), base: undefined };
    const documentUrl = new URL(file.path.split('/').map(encodeURIComponent).join('/'), 'https://repository.invalid/');
    let baseUrl = documentUrl;
    if (base) {
      try { baseUrl = new URL(base, documentUrl); } catch { /* browsers fall back to the document URL */ }
    }
    for (const link of hrefs) {
      const href = link.trim();
      if (!href || /^[#?]/.test(href) || external.test(href) || baseUrl.origin !== documentUrl.origin) continue;
      let target: string;
      try {
        const url = new URL(href, baseUrl);
        if (url.origin !== documentUrl.origin) continue;
        target = decodeURIComponent(url.pathname).slice(1).replace(/\/$/, '') || '.';
      } catch {
        // An undecodable percent escape may be part of a literal Git filename.
        target = path.posix.join(path.posix.dirname(file.path), href.split(/[?#]/)[0]);
      }
      if (generated.has(target)) continue;
      if (!targets.has(target)) targets.set(target, new Set());
      targets.get(target)!.add(`${file.path} → ${href}`);
    }
  }
  if (!targets.size) return [];
  // Query the Git tree in one batch. Dirty/untracked files on disk cannot satisfy a PR link.
  const names = [...targets.keys()];
  const valid = names.filter((name) => !/[\r\n\u0000]/.test(name));
  const found = new Set<string>();
  if (valid.length) {
    const output = execFileSync('git', ['-C', repoDir(projectId), 'cat-file', '--batch-check=%(objecttype)'], {
      input: valid.map((name) => `${baselineCommit}:${name}\n`).join(''),
      encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'], timeout: 15_000, maxBuffer: 8 * 1024 * 1024,
    }).split('\n');
    valid.forEach((name, i) => { if (output[i] === 'blob' || output[i] === 'tree' || output[i] === 'commit') found.add(name); });
  }
  return names.flatMap((name) => found.has(name) ? [] : [...targets.get(name)!]);
}
