import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createProject, getDocument, updateDocument } from '@/server/db';
import { repoDir } from '@/server/env';
import { getAdapter } from '@/server/agents';
import { generationPrompt, designPrompt } from '@/server/documents';
import { saveMigrationRules } from '@/server/migration-rules';
import { inventoryForMigration, markdownSections } from '@/server/migration-sources';
import { ensureMigrationPlan, getMigrationPlan } from '@/server/migration';
import { PUT } from '@/app/api/projects/[id]/migration/route';
import type { MigrationEntry } from '@/lib/migration';

function fixture(files: Record<string, string>, servicePath = '') {
  const { id } = createProject({ name: 'migration', idea: '', designMd: null, repo: 'org/app', servicePath });
  const cwd = repoDir(id);
  fs.mkdirSync(cwd, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd });
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(cwd, name)), { recursive: true });
    fs.writeFileSync(path.join(cwd, name), text);
  }
  execFileSync('git', ['add', '.'], { cwd });
  execFileSync('git', ['-c', 'user.email=test@local', '-c', 'user.name=test', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture'], { cwd });
  return id;
}

const signal = () => new AbortController().signal;
afterEach(() => vi.restoreAllMocks());

describe('tracked source migration', () => {
  it('separates headings and governance rows with line numbers, including repeated labels, ignoring fenced headings', () => {
    const doc = ['# 정책', '', '| 기능 | 정책 |', '| --- | --- |', '| FR-013 수정 요청 | 선점한 검수자만 |', '| AC-002 | 다시 검사한다 |',
      '## 예시', '```', '# 문서 헤딩 아님', '```'].join('\n');
    const rows = markdownSections('docs/legacy.md', doc);
    expect(rows.map(r => r.startLine)).toEqual([1, 5, 6, 7]);
    expect(rows.map(r => r.originalText).join('\n')).toBe(doc);
    expect(rows[1].heading).toContain('FR-013');
    expect(new Set(rows.map(r => r.id)).size).toBe(4);
  });

  it('scans large Markdown by section, with whole-blob redaction and explicit omissions', () => {
    const long = Array.from({ length: 180 }, (_, i) => '## 기능 ' + i + '\n' + '사용자 정책 '.repeat(80)).join('\n');
    const id = fixture({
      'docs/Requirements.md': long,
      'docs/AGENTS.md': 'never include',
      'docs/secret.md': long + '\nghp_' + 'x'.repeat(36),
      'docs/oversize.md': 'a'.repeat(1024 * 1024 + 1),
    });
    const { entries } = inventoryForMigration(id).plan;
    expect(entries.filter(e => e.sourcePath === 'docs/Requirements.md')).toHaveLength(180);
    expect(entries.find(e => e.sourcePath === 'docs/AGENTS.md')).toMatchObject({ omissionReason: 'instruction_file', originalText: null });
    expect(entries.find(e => e.sourcePath === 'docs/secret.md')).toMatchObject({ omissionReason: 'redacted', originalText: null });
    expect(entries.find(e => e.sourcePath === 'docs/oversize.md')).toMatchObject({ omissionReason: 'file_limit', originalText: null });
  });

  it('persists mappings, pins evidence to scoped tracked blobs, and edits decisions without lost updates', async () => {
    const scope = 'services/hub';
    const source = scope + '/review.ts';
    const id = fixture({
      [source]: 'export const reviewAccess = user.isReviewable;\n',
      [scope + '/docs/legacy.md']: '# 일반 검수\n관리자면 화면에 접근한다.',
      'services/other/review.ts': 'export const elsewhere = true;',
      'docs/legacy.md': '# unrelated service',
    }, scope);
    fs.writeFileSync(path.join(repoDir(id), source), 'uncommitted false');
    vi.spyOn(getAdapter('codex'), 'run').mockImplementation(async ({ prompt, repoDir: cwd }) => {
      expect(cwd).toBe(path.join(repoDir(id), scope));
      expect(prompt).not.toContain('unrelated service');
      const rows = JSON.parse(prompt.split('원문 목록(JSON):\n')[1]) as MigrationEntry[];
      return { text: JSON.stringify(rows.map(r => ({
        id: r.id, targetPath: 'requirements/review.md', issue: '원문은 관리자 역할, 화면은 검수 권한을 요구한다.',
        evidence: [
          { path: source, line: 1, quote: 'user.isReviewable' },
          { path: source, line: 1, quote: 'uncommitted false' },
          { path: 'services/other/review.ts', line: 1, quote: 'elsewhere' },
        ],
      }))), sessionId: 'fixture' };
    });
    const plan = await ensureMigrationPlan(id, 'codex', signal());
    expect(plan.entries).toHaveLength(1);
    const entry = plan.entries[0];
    expect(entry.evidenceDetails).toEqual([{ path: source, line: 1, text: 'user.isReviewable' }]);
    expect(plan.complete).toBe(true);
    expect(getMigrationPlan(id)).toEqual(plan);
    expect(generationPrompt(id, 'requirements/review.md')).toContain('화면은 검수 권한을 요구한다');
    const edit = { id: entry.id, baselineCommit: plan.baselineCommit, previousDecision: null, previousTargetPath: entry.targetPath,
      targetPath: '2-DESIGN.md', decision: '검수 권한 조건과 화면 접근을 구분한다.' };
    const put = () => PUT(new Request('http://localhost/', { method: 'PUT', body: JSON.stringify(edit) }), { params: Promise.resolve({ id: String(id) }) });
    expect((await put()).status).toBe(200);
    expect((await put()).status).toBe(409);
    saveMigrationRules(id, '공통 규칙 예시');
    expect(designPrompt(id, null)).toContain(edit.decision);
    expect(generationPrompt(id, 'screens/home.html')).toContain('공통 규칙 예시');
    expect(generationPrompt(id, 'screens/home.html')).not.toContain('구현 전 상태이므로');
  });

  it.each([
    ['0-PRODUCT.md', 'requirements/original.md', 'requirements/linked.md', 'requirements/missing.md'],
    ['4-USERFLOW.md', 'screens/original.html', 'screens/linked.html', 'screens/missing.html'],
  ])('requires a real link for remapping after %s has content', async (index, initial, linked, missing) => {
    const id = fixture({ 'docs/legacy.md': '# 원문' });
    vi.spyOn(getAdapter('codex'), 'run').mockImplementation(async ({ prompt }) => {
      const [row] = JSON.parse(prompt.split('원문 목록(JSON):\n')[1]);
      return { text: JSON.stringify([{ id: row.id, targetPath: '1-ARCHITECTURE.md', evidence: [] }]), sessionId: 'test' };
    });
    const plan = await ensureMigrationPlan(id, 'codex', signal());
    const entry = plan.entries[0];
    const put = (targetPath: string, previousTargetPath: string | null, previousDecision: string | null) =>
      PUT(new Request('http://localhost/', { method: 'PUT', body: JSON.stringify({
        id: entry.id, baselineCommit: plan.baselineCommit, previousDecision, previousTargetPath, targetPath, decision: '검토함',
      }) }), { params: Promise.resolve({ id: String(id) }) });
    expect((await put(initial, entry.targetPath, null)).status).toBe(200);
    const content = `[등록](./${linked}#section)

\`[예시](${missing})\``;
    updateDocument(id, index, { content, status: 'approved' });
    const rejected = await put(missing, initial, '검토함');
    expect(rejected.status).toBe(409);
    expect(await rejected.text()).toContain(`[missing](${missing})`);
    expect(getMigrationPlan(id)?.entries[0].targetPath).toBe(initial);
    expect((await put(linked, initial, '검토함')).status).toBe(200);
    expect(getDocument(id, index)).toMatchObject({ content, status: 'approved' });
  });

  it('requires an excerpt from the source file for a code-only row', async () => {
    const id = fixture({ 'src/a.ts': 'const a = true;', 'src/b.ts': 'const b = true;' });
    vi.spyOn(getAdapter('codex'), 'run').mockImplementation(async ({ prompt }) => {
      const rows = JSON.parse(prompt.split('원문 목록(JSON):\n')[1]) as MigrationEntry[];
      return { text: JSON.stringify(rows.map(r => ({ id: r.id, targetPath: '0-PRODUCT.md',
        evidence: [{ path: 'src/b.ts', line: 1, quote: 'const b' }] }))), sessionId: 'test' };
    });
    const plan = await ensureMigrationPlan(id, 'codex', signal());
    expect(plan.entries[0]).toMatchObject({ sourcePath: 'src/a.ts', originalText: null, evidence: [], evidenceDetails: [] });
    expect(plan.entries[0].issue).toContain('이 구현 파일');
    expect(plan.entries[1]).toMatchObject({ sourcePath: 'src/b.ts', originalText: 'const b', evidence: ['src/b.ts'] });
  });

  it('marks a service with only agent instructions as lacking product sources', () => {
    const id = fixture({ 'AGENTS.md': 'rules' });
    expect(inventoryForMigration(id).plan.entries.map(row => row.omissionReason)).toEqual(['instruction_file', 'no_sources']);
  });

  it('includes product code when the only Markdown is a README and a license', () => {
    const id = fixture({ 'README.md': '# App', 'LICENSE.md': 'License terms', 'src/main.ts': 'export const start = true;' });
    const { entries } = inventoryForMigration(id).plan;
    expect(entries.map(row => [row.sourcePath, row.kind])).toEqual([
      ['LICENSE.md', 'document'], ['README.md', 'document'], ['src/main.ts', 'code'],
    ]);
  });

  it('resumes an interrupted plan and handles repositories without documents', async () => {
    const files = Object.fromEntries(Array.from({ length: 44 }, (_, i) => [`src/feature-${i}.ts`, 'export const enabled = true;']));
    const id = fixture(files);
    let fail = true;
    const seen: string[] = [];
    const mock = vi.spyOn(getAdapter('claude'), 'run').mockImplementation(async ({ prompt }) => {
      const rows = JSON.parse(prompt.split('원문 목록(JSON):\n')[1]) as MigrationEntry[];
      if (seen.length && fail) return { text: 'broken', sessionId: 'test' };
      seen.push(...rows.map(r => r.id));
      return { text: JSON.stringify(rows.map(r => ({ id: r.id, targetPath: '0-PRODUCT.md', issue: null,
        evidence: [{ path: r.sourcePath, line: 1, quote: 'enabled = true' }] }))), sessionId: 'test' };
    });
    await expect(ensureMigrationPlan(id, 'claude', signal())).rejects.toThrow('응답을 읽지 못했습니다');
    expect(getMigrationPlan(id)?.complete).toBe(false);
    fail = false;
    const plan = await ensureMigrationPlan(id, 'claude', signal());
    expect(plan.entries).toHaveLength(44);
    expect(plan.entries.every(r => r.kind === 'code' && r.evidence.length && r.originalText === 'enabled = true')).toBe(true);
    expect(new Set(seen).size).toBe(seen.length);
    await ensureMigrationPlan(id, 'claude', signal());
    expect(mock).toHaveBeenCalledTimes(3);
  });
});
