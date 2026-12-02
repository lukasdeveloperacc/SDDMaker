import { describe, expect, it, vi, afterEach } from 'vitest';
import type { MigrationEntry, MigrationPlan } from '@/lib/migration';
import { auditBlockers, auditMigration, migrationAuditView, resolveAudit } from '@/server/migration-audit';
import { codexAdapter } from '@/server/agents/codex';
import { createProject, updateDocument } from '@/server/db';

const target = '0-PRODUCT.md';
const source: MigrationEntry = {
  id: 'role', kind: 'document', sourcePath: 'docs/policies.md', heading: '권한', startLine: 1, endLine: 2,
  originalText: '검수자는 승인할 수 있다.', targetPath: target, evidence: [], issue: null, omissionReason: null, decision: null,
};
const plan: MigrationPlan = { baselineCommit: 'a'.repeat(40), entries: [source] };
function create(draft: string) {
  const project = createProject({ name: 'test', repo: 'org/test', idea: '', designMd: null });
  updateDocument(project.id, target, { content: draft, status: 'draft' });
  return project.id;
}
const run = (id: number, mapping: MigrationPlan = plan) => auditMigration(id, mapping, 'codex', new AbortController().signal);
afterEach(() => vi.restoreAllMocks());

describe('migration coverage audit', () => {
  it('checks real draft excerpts, persists current inputs, and requires fresh review after editing', async () => {
    const id = create('검수자는 승인할 수 있다.');
    const agent = vi.spyOn(codexAdapter, 'run').mockResolvedValue({ text: JSON.stringify([
      { id: 'role', status: 'covered', reason: '권한이 반영됨', quote: '검수자는 승인할 수 있다.' },
    ]), sessionId: 'test' });
    expect(auditBlockers(migrationAuditView(id, plan))).toEqual(['role']);
    await run(id);
    expect(auditBlockers(migrationAuditView(id, plan))).toEqual([]);
    await run(id);
    expect(agent).toHaveBeenCalledTimes(1);
    updateDocument(id, target, { content: '검수 결과', status: 'draft' });
    expect(migrationAuditView(id, plan)?.entries[0].status).toBe('stale');
    await run(id);
    const row = migrationAuditView(id, plan)!.entries[0];
    expect(row.status).toBe('unverified');
    expect(row.quote).toBeNull();
    expect(resolveAudit(id, plan, row.id, row.token, '담당자가 원문을 별도 검토함')).toBe('ok');
    expect(resolveAudit(id, plan, row.id, row.token, '오래된 탭')).toBe('review_changed');
    expect(auditBlockers(migrationAuditView(id, plan))).toEqual([]);
    await run(id);
    expect(agent).toHaveBeenCalledTimes(2);
    const changed = { ...plan, entries: [{ ...source, originalText: '운영자는 승인할 수 있다.' }] };
    expect(migrationAuditView(id, changed)?.entries[0]).toMatchObject({ status: 'stale', resolution: null });
  });

  it('keeps omissions, absent target and unsubstantiated code as review findings; preserves intentional exclusions', async () => {
    const id = create('');
    const agent = vi.spyOn(codexAdapter, 'run');
    const mapping = { ...plan, entries: [
      source, { ...source, id: 'noTarget', targetPath: null },
      { ...source, id: 'skipped', targetPath: null, decision: '보관 전용 문서' },
      { ...source, id: 'unread', originalText: null, omissionReason: 'file_limit' },
      { ...source, id: 'rules', originalText: null, omissionReason: 'instruction_file' },
    ] };
    await run(id, mapping);
    expect(agent).not.toHaveBeenCalled();
    expect(auditBlockers(migrationAuditView(id, mapping))).toEqual(['role', 'noTarget', 'unread']);
    updateDocument(id, target, { content: '현재 초안' });
    const code: MigrationPlan = { ...plan, entries: [{ ...source, kind: 'code', originalText: null, evidence: ['src/review.ts'] }] };
    await run(id, code);
    expect(agent).not.toHaveBeenCalled();
    expect(migrationAuditView(id, code)?.entries[0].status).toBe('unverified');
  });

  it('keeps human policy conflicts open despite a claimed match, and refuses duplicate model verdicts', async () => {
    const id = create('규칙 문장');
    const mapping = { ...plan, entries: [{ ...source, issue: '관리자와 검수자 권한 상충' }, { ...source, id: 'duplicate' }] };
    const good = { id: 'role', status: 'covered', reason: '포함됨', quote: '규칙 문장' };
    vi.spyOn(codexAdapter, 'run').mockResolvedValue({ sessionId: '', text: JSON.stringify([good, { ...good, id: 'duplicate' }, { ...good, id: 'duplicate' }]) });
    await run(id, mapping);
    expect(migrationAuditView(id, mapping)?.entries.map(entry => entry.status)).toEqual(['conflict', 'unverified']);
  });
  it('cannot approve an incomplete plan or silently reuse a partially written audit after cancellation', async () => {
    const id = create('검수자는 승인할 수 있다.');
    const partial = { ...plan, complete: false, entries: [] };
    expect(auditBlockers(migrationAuditView(id, partial))).toHaveLength(1);
    await expect(run(id, partial)).rejects.toThrow('원문 분석');
    const controller = new AbortController();
    vi.spyOn(codexAdapter, 'run').mockImplementationOnce(async () => {
      controller.abort();
      return { sessionId: '', text: '[]' };
    });
    await expect(auditMigration(id, plan, 'codex', controller.signal)).rejects.toThrow();
    expect(migrationAuditView(id, plan)!.entries[0].status).toBe('stale');
  });

});
