import { execFileSync } from 'node:child_process';
import { lstatSync } from 'node:fs';
import path from 'node:path';
import { parseServicePath, serviceDocsDir } from '@/lib/repo-scope';
import { getProject } from './db';
import { repoDir } from './env';
import type { RepoContext } from '@/lib/contract';

const FILE_LIMIT = 64 * 1024;
const TOTAL_LIMIT = 256 * 1024;
const MAX_FILES = 50;
const SECRET = /(gh[opsur]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,}|sk-ant-[A-Za-z0-9_-]{20,})/;

function git(projectId: number, args: string[], input?: Buffer): Buffer {
  return execFileSync('git', ['-C', repoDir(projectId), ...args], { encoding: 'buffer', input, stdio: ['pipe', 'pipe', 'ignore'], timeout: 10_000, maxBuffer: 3 * 1024 * 1024 });
}

export function repoBaselineCommit(projectId: number): string {
  return git(projectId, ['rev-parse', 'HEAD']).toString('utf8').trim();
}

// A service must be a directory in Git at HEAD, not a symlink, submodule or untracked folder.
export function hasServiceTree(clone: string, servicePath: string): boolean {
  if (!servicePath || parseServicePath(servicePath) !== servicePath) return false;
  const type = execFileSync('git', ['-C', clone, '--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', servicePath], {
    encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'ignore'],
  });
  return type.startsWith('040000 tree ');
}

export function serviceRunDirectory(clone: string, servicePath: string): string | null {
  if (!servicePath) return clone;
  if (!hasServiceTree(clone, servicePath)) return null;
  let dir = clone;
  for (const part of servicePath.split('/')) {
    dir = path.join(dir, part);
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return null;
  }
  return dir;
}

function tracked(projectId: number, commit: string, docsDir: string): Map<string, { oid: string; mode: string }> {
  const entries = git(projectId, ['--literal-pathspecs', 'ls-tree', '-rz', '--full-tree', commit, '--', docsDir]).toString('utf8').split('\0').filter(Boolean);
  return new Map(entries.map((entry) => {
    const tab = entry.indexOf('\t');
    const meta = entry.slice(0, tab).split(' ');
    const name = entry.slice(tab + 1);
    return [name, { mode: meta[0], oid: meta[2] }];
  }));
}

function blobSize(projectId: number, blob: string): number {
  const size = Number(git(projectId, ['cat-file', '-s', blob]).toString('utf8').trim());
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Invalid blob size');
  return size;
}

function blobSizes(projectId: number, blobs: string[]): Map<string, number> {
  if (!blobs.length) return new Map();
  const output = git(projectId, ['cat-file', '--batch-check'], Buffer.from(`${blobs.join('\n')}\n`)).toString('utf8');
  const sizes = new Map<string, number>();
  for (const line of output.trimEnd().split('\n')) {
    const [oid, type, rawSize] = line.split(' ');
    const size = Number(rawSize);
    if (type === 'blob' && Number.isSafeInteger(size) && size >= 0) sizes.set(oid, size);
  }
  return sizes;
}

function textBlobs(projectId: number, blobs: string[]): Map<string, Buffer> {
  if (!blobs.length) return new Map();
  const output = git(projectId, ['cat-file', '--batch'], Buffer.from(`${blobs.join('\n')}\n`));
  const result = new Map<string, Buffer>();
  let offset = 0;
  while (offset < output.length) {
    const end = output.indexOf(10, offset);
    if (end < 0) break;
    const [oid, type, rawSize] = output.toString('ascii', offset, end).split(' ');
    const size = Number(rawSize);
    if (type !== 'blob' || !Number.isSafeInteger(size) || size < 0 || end + 1 + size >= output.length) break;
    result.set(oid, output.subarray(end + 1, end + 1 + size));
    offset = end + 1 + size + 1;
  }
  return result;
}

function textBlob(projectId: number, blob: string): string | null {
  const bytes = git(projectId, ['cat-file', 'blob', blob]);
  if (bytes.includes(0)) return null;
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

export function safeRepoText(bytes: Buffer): { text: string | null; omissionReason: 'non_text' | 'redacted' | null } {
  if (bytes.includes(0)) return { text: null, omissionReason: 'non_text' };
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    if (SECRET.test(text)) return { text: null, omissionReason: 'redacted' };
    return { text, omissionReason: null };
  } catch {
    return { text: null, omissionReason: 'non_text' };
  }
}

function instruction(rel: string): boolean { return /(^|\/)(AGENTS|CLAUDE)\.md$/i.test(rel); }

export function readOriginalRules(projectId: number): string | null {
  const docsDir = serviceDocsDir(getProject(projectId)?.servicePath);
  const rulesPath = `${docsDir}/AGENTS.md`;
  try {
    const blobs = tracked(projectId, repoBaselineCommit(projectId), docsDir);
    const docsEntry = blobs.get(docsDir);
    if (docsEntry) throw new Error('unsafe docs directory');
    const blob = blobs.get(rulesPath);
    if (!blob) return null;
    if (blob.mode !== '100644' && blob.mode !== '100755') throw new Error('unsafe file type');
    const size = blobSize(projectId, blob.oid);
    if (size > FILE_LIMIT) throw new Error('file too large');
    const text = textBlob(projectId, blob.oid);
    if (text === null || Buffer.byteLength(text, 'utf8') > FILE_LIMIT) throw new Error('not text');
    return text;
  } catch {
    throw Object.assign(new Error('기존 docs/AGENTS.md를 안전하게 읽을 수 없습니다'), { code: 'export_blocked', items: [rulesPath] });
  }
}

export function readRepoContext(projectId: number, targetPaths: string[]): RepoContext {
  const baselineCommit = repoBaselineCommit(projectId);
  const docsDir = serviceDocsDir(getProject(projectId)?.servicePath);
  const prefix = `${docsDir}/`;
  const blobs = tracked(projectId, baselineCommit, docsDir);
  const unsafeDocs = blobs.has(docsDir);
  const targets = targetPaths.map((p) => p.replace(/^docs\//, '')).filter((p) => !p.includes('..') && !p.startsWith('/'));
  const eligible = [...blobs.keys()].filter((p) => p.startsWith(prefix) && /\.md$/i.test(p)).map((p) => p.slice(prefix.length)).sort();
  const paths = [...new Set([...targets, ...eligible])];
  const originals: RepoContext['originals'] = [];
  const candidates: Array<{ path: string; oid: string }> = [];
  for (const rel of paths) {
    const outputPath = `${prefix}${rel}`;
    if (unsafeDocs) { originals.push({ path: outputPath, originalText: null, omissionReason: 'symlink' }); continue; }
    if (instruction(rel)) { originals.push({ path: outputPath, originalText: null, omissionReason: 'instruction_file' }); continue; }
    const blob = blobs.get(outputPath);
    if (!blob) { originals.push({ path: outputPath, originalText: null, omissionReason: 'not_found' }); continue; }
    if (blob.mode !== '100644' && blob.mode !== '100755') { originals.push({ path: outputPath, originalText: null, omissionReason: 'symlink' }); continue; }
    if (!/^.+\.md$/i.test(rel)) { originals.push({ path: outputPath, originalText: null, omissionReason: 'non_text' }); continue; }
    candidates.push({ path: outputPath, oid: blob.oid });
    originals.push({ path: outputPath, originalText: null, omissionReason: 'non_text' });
  }
  const sizes = blobSizes(projectId, candidates.map((c) => c.oid));
  let total = 0;
  const selected: Array<{ path: string; oid: string }> = [];
  let eligibleCount = 0;
  for (const candidate of candidates) {
    const output = originals.find((item) => item.path === candidate.path)!;
    const size = sizes.get(candidate.oid);
    if (size === undefined) continue;
    if (eligibleCount >= MAX_FILES || size > FILE_LIMIT) { output.omissionReason = 'file_limit'; continue; }
    if (total + size > TOTAL_LIMIT) { output.omissionReason = 'total_limit'; continue; }
    eligibleCount += 1;
    total += size;
    selected.push(candidate);
  }
  const contents = textBlobs(projectId, selected.map((c) => c.oid));
  for (const candidate of selected) {
    const output = originals.find((item) => item.path === candidate.path)!;
    const bytes = contents.get(candidate.oid);
    if (!bytes) continue;
    const { text, omissionReason } = safeRepoText(bytes);
    output.originalText = text;
    output.omissionReason = omissionReason;
  }
  return { baselineCommit, originals };
}
