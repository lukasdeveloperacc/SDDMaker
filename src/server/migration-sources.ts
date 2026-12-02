import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import MarkdownIt from 'markdown-it';
import type { MigrationEntry, MigrationPlan } from '@/lib/migration';
import { getProject } from './db';
import { repoDir } from './env';
import { repoBaselineCommit, safeRepoText } from './repo-context';

const markdown = new MarkdownIt();
const FILE_BYTES = 1024 * 1024;
const SOURCE_BYTES = 4 * FILE_BYTES;
const SKIP_TREE = /(?:^|\/)(?:\.git|node_modules|vendor|dist|build|coverage|\.next)(?:\/|$)/;
const CODE_FILE = /\.(?:[cm]?[jt]sx?|py|rb|rs|go|java|kt|cs|c|cpp|h|hpp|php|swift|dart|vue|svelte|html|s?css|less|sql|prisma|graphql|proto|tf|sh)$/i;
const CONTRACT_FILE = /(?:^|\/)(?:(?:openapi|swagger|schema|asyncapi)\.(?:json|ya?ml)|Dockerfile|(?:docker-)?compose\.ya?ml|package\.json|go\.mod|Gemfile|(?:pyproject|Cargo)\.toml)$/i;
const INSTRUCTION = /(?:^|\/)(?:AGENTS|CLAUDE)\.md$/i;

interface Blob { oid: string; size: number; mode: string }
export interface MigrationInventory {
  plan: MigrationPlan;
  sources: Map<string, Blob>;
}

function git(id: number, args: string[], maxBuffer: number) {
  return execFileSync('git', ['--literal-pathspecs', '-C', repoDir(id), ...args], {
    maxBuffer, timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'],
  });
}

function entry(sourcePath: string, kind: MigrationEntry['kind'], heading: string, startLine = 1): MigrationEntry {
  return {
    id: createHash('sha256').update(JSON.stringify([sourcePath, kind, startLine])).digest('hex').slice(0, 20),
    sourcePath, kind, heading, startLine, endLine: startLine, originalText: null,
    targetPath: null, evidence: [], issue: null, omissionReason: null, decision: null,
  };
}

// Markdown tokens supply real heading bounds outside fenced examples. FR/AC rows often carry
// independent policies in a single large table; keep each row traceable to its original line.
export function markdownSections(sourcePath: string, text: string): MigrationEntry[] {
  const lines = text.split(/\r\n|\n|\r/);
  const breaks = new Map<number, string>([[0, path.posix.basename(sourcePath)]]);
  let heading = breaks.get(0)!;
  const tokens = markdown.parse(text, {});
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.map) continue;
    const line = token.map[0];
    if (token.type === 'heading_open') {
      heading = tokens[i + 1]?.content.trim() || heading;
      breaks.set(line, heading);
    } else if (token.type === 'tr_open') {
      const label = /^\s*\|?\s*[`*]*(?:FR|AC|SCR|FLOW|REQ|NFR|UC|BR|ADR)-[\w-]+\b[^|]*/i.exec(lines[line])?.[0];
      if (label) breaks.set(line, heading + ' · ' + label.replace(/^\s*\|/u, '').trim());
    }
  }
  const starts = [...breaks.keys()];
  return starts.flatMap((from, index) => {
    const until = starts[index + 1] ?? lines.length;
    const rows: MigrationEntry[] = [];
    for (let pos = from; pos < until;) {
      let end = pos + 1;
      let chars = lines[pos].length;
      while (end < until && chars + lines[end].length < 12_000) chars += 1 + lines[end++].length;
      const source = lines.slice(pos, end).join('\n');
      if (source.trim()) {
        const row = entry(sourcePath, 'document', breaks.get(from)!, pos + 1);
        row.endLine = end;
        if (chars > 20_000) row.omissionReason = 'line_limit';
        else row.originalText = source;
        rows.push(row);
      }
      pos = end;
    }
    return rows;
  });
}

export function readMigrationBlob(id: number, blob: Blob) {
  return safeRepoText(git(id, ['cat-file', 'blob', blob.oid], FILE_BYTES + 8));
}

export function inventoryForMigration(id: number): MigrationInventory {
  const project = getProject(id);
  if (!project?.repo) throw new Error('저장소 프로젝트를 찾을 수 없습니다.');
  const baselineCommit = repoBaselineCommit(id);
  const scope = project.servicePath ?? '';
  const raw = git(id, ['ls-tree', '-rlz', '--full-tree', baselineCommit, '--', ...(scope ? [scope] : [])], 12 * FILE_BYTES);
  const entries: MigrationEntry[] = [];
  const sources = new Map<string, Blob>();
  let bytes = 0;
  for (const record of raw.toString('utf8').split('\0')) {
    const tab = record.indexOf('\t');
    if (tab === -1) continue;
    const file = record.slice(tab + 1);
    const local = scope ? file.slice(scope.length + 1) : file;
    if (SKIP_TREE.test(local)) continue;
    const [mode, type, oid, rawSize] = record.slice(0, tab).trim().split(/\s+/);
    const blob = { mode, oid, size: Number(rawSize) };
    const trackedFile = type === 'blob' && (mode === '100644' || mode === '100755');
    if (!/\.md$/i.test(local)) {
      // Snapshot/prototype implementation under docs is not product evidence.
      const productSource = !/(?:^|\/)docs\//.test(local) && CODE_FILE.test(local);
      if (trackedFile && (productSource || CONTRACT_FILE.test(local)) &&
          !/(?:\.min\.[cm]?js|\.d\.ts|\/generated\/)/i.test(local)) sources.set(file, blob);
      continue;
    }
    const item = entry(file, 'document', path.posix.basename(file));
    if (INSTRUCTION.test(local)) item.omissionReason = 'instruction_file';
    else if (!trackedFile) item.omissionReason = 'symlink';
    else if (blob.size > FILE_BYTES) item.omissionReason = 'file_limit';
    else if (bytes + blob.size > SOURCE_BYTES) item.omissionReason = 'total_limit';
    else {
      bytes += blob.size;
      const { text, omissionReason } = readMigrationBlob(id, blob);
      if (text?.trim()) {
        entries.push(...markdownSections(file, text));
        continue;
      }
      item.omissionReason = omissionReason ?? 'empty';
    }
    entries.push(item);
  }
  // Repositories with only a README still need implementation entry points in their plan.
  if (!entries.some((row) => row.originalText && !/\/README(?:\.[^.]+)?\.md$/i.test('/' + row.sourcePath))) {
    for (const file of sources.keys()) entries.push(entry(file, 'code', path.posix.basename(file)));
  }
  if (entries.every((row) => row.omissionReason === 'instruction_file')) {
    const item = entry(scope || '.', 'code', '서비스 구현 근거');
    item.omissionReason = 'no_sources';
    item.issue = '읽을 수 있는 원문이나 지원하는 구현 파일이 발견되지 않았습니다. 선택한 서비스 경로와 근거를 확인하세요.';
    entries.push(item);
  }
  return { plan: { baselineCommit, entries }, sources };
}

// A model-proposed reference is shown as evidence only after matching a real line in a
// regular blob at the same commit. Never use worktree contents for this check.
export function verifyMigrationEvidence(id: number, sources: Map<string, Blob>, refs: unknown) {
  const details: NonNullable<MigrationEntry['evidenceDetails']> = [];
  if (!Array.isArray(refs)) return details;
  for (const ref of refs.slice(0, 8)) {
    if (typeof ref?.path !== 'string' || !Number.isSafeInteger(ref.line) || ref.line < 1 ||
        typeof ref.quote !== 'string' || !ref.quote.trim() || ref.quote.length > 600) continue;
    const blob = sources.get(ref.path);
    if (!blob || blob.size > FILE_BYTES) continue;
    const line = readMigrationBlob(id, blob).text?.split(/\r\n|\n|\r/)[ref.line - 1];
    if (!line?.includes(ref.quote.trim()) || details.some((d) => d.path === ref.path && d.line === ref.line)) continue;
    details.push({ path: ref.path, line: ref.line, text: ref.quote.trim() });
  }
  return details;
}
