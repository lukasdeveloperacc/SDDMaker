import JSZip from 'jszip';
import { expect, it, onTestFinished, vi } from 'vitest';
import { POST as create } from '@/app/api/projects/route';
import { GET as project } from '@/app/api/projects/[id]/route';
import { POST as migrate } from '@/app/api/projects/[id]/batch/route';
import { POST as approve } from '@/app/api/projects/[id]/batch/approve/route';
import { GET as download } from '@/app/api/projects/[id]/export/route';
import { PUT as saveRules } from '@/app/api/projects/[id]/migration/rules/route';
import type { ProjectDetail } from '@/lib/contract';
import { codexAdapter } from '@/server/agents/codex';
import { seedRemote } from '../helpers/github';
import { ctx, jsonReq, readSse } from '../helpers/route';

it('migrates a scoped service, requires a fresh approval after rule edits, and exports verified links under its docs directory', async () => {
  const scope = 'services/reviews';
  const target = 'requirements/review.md';
  const source = scope + '/docs/legacy.md';
  const code = scope + '/src/review.ts';
  const policy = '검수 권한이 있는 사용자만 제출물을 승인할 수 있다.';
  const codeLine = 'export const canApprove = (user: User) => user.isReviewable;';
  const originalRules = '\uFEFF# 문서 규칙\r\n\r\n기존 [업무 규칙](legacy.md)을 보존한다.\r\n';
  const remote = seedRemote({ files: {
    [source]: '# 검수\n\n' + policy,
    [scope + '/docs/AGENTS.md']: originalRules,
    [code]: codeLine,
    'services/payments/docs/policy.md': '# 결제 권한',
  } });
  onTestFinished(remote.cleanup);
  process.env.FAKE_GH_REMOTE = remote.remote;
  const request = (method: string, body?: unknown) => jsonReq(method, 'http://localhost/api', body);
  const created = await create(request('POST', { repo: 'octo/monorepo', mode: 'existing', servicePath: scope }));
  expect(created.status).toBe(201);
  const { project: { id } } = await created.json();
  const context = ctx({ id: String(id) });
  const detail = async (): Promise<ProjectDetail> => (await project(request('GET'), context)).json();

  const agent = vi.spyOn(codexAdapter, 'run').mockImplementation(async ({ prompt }) => {
    let text: string;
    if (prompt.startsWith('SDD 이관 원문 배치')) {
      const entries = JSON.parse(prompt.split('\n').at(-1)!) as { id: string }[];
      text = JSON.stringify(entries.map(({ id }) => ({ id, targetPath: target, evidence: [{ path: code, line: 1, quote: codeLine }] })));
    } else if (prompt.startsWith('SDD 이관 후 반영 검토')) {
      const { sources } = JSON.parse(prompt.split('\n').at(-1)!) as { sources: { id: string }[] };
      text = JSON.stringify(sources.map(({ id }) => ({ id, status: 'covered', reason: '검수 조건이 일치한다.', quote: policy })));
    } else {
      const path = /대상 문서: (.*)/.exec(prompt)?.[1];
      text = path === target ? policy : '# ' + path;
    }
    return { text, sessionId: 'migration-test' };
  });
  onTestFinished(() => agent.mockRestore());
  const response = await migrate(request('POST', { agent: 'codex', migrate: true }), context);
  expect(response.status).toBe(200);
  const events = await readSse(response);
  expect(events.filter(item => item.event === 'mapping').map(item => item.data)).toEqual([
    { done: 0, total: 1 }, { done: 1, total: 1 },
  ]);
  expect(events.at(-1)).toMatchObject({ event: 'done', data: { batch: { state: 'completed' } } });
  const migrated = await detail();
  expect(migrated.migration?.entries).toHaveLength(2);
  expect(migrated.migration?.entries).toContainEqual(expect.objectContaining({
    sourcePath: source, targetPath: target, evidenceDetails: [{ path: code, line: 1, text: codeLine }],
  }));
  expect(migrated.migrationAudit?.entries).toContainEqual(expect.objectContaining({ targetPath: target, status: 'covered', quote: policy }));
  expect(migrated.documents.find(doc => doc.path === target)).toMatchObject({ status: 'draft', content: policy });

  const baselineCommit = migrated.migration!.baselineCommit;
  const editRules = (previous: string, text: string) => saveRules(request('PUT', { baselineCommit, previous, text }), context);
  const approveWith = (reviewToken: string) => approve(request('POST', { reviewToken }), context);
  const agreed = '검수 권한을 바꿀 때는 [구현](../src/review.ts)도 함께 확인한다.';
  expect((await editRules('', agreed)).status).toBe(200);
  const stale = await approveWith(migrated.batch!.reviewToken);
  expect(stale.status).toBe(409);
  expect(await stale.json()).toMatchObject({ code: 'review_changed' });
  const approval = await approveWith((await detail()).batch!.reviewToken);
  expect(approval.status).toBe(200);
  expect((await approval.json()).approved).toContain(target);

  const zipped = await download(request('GET'), context);
  expect(zipped.status).toBe(200);
  const zip = await JSZip.loadAsync(await zipped.arrayBuffer());
  const files = Object.values(zip.files).filter(entry => !entry.dir);
  expect(files.every(entry => entry.name.startsWith(scope + '/docs/'))).toBe(true);
  expect(await zip.file(scope + '/docs/' + target)!.async('string')).toBe(policy);
  const rules = await zip.file(scope + '/docs/AGENTS.md')!.async('nodebuffer');
  expect(rules).toEqual(Buffer.from(originalRules + '\r\n## 프로젝트에서 합의한 문서 규칙\r\n\r\n' + agreed + '\r\n'));

  const broken = agreed + '\n[참고](missing.md)';
  expect((await editRules(agreed, broken)).status).toBe(200);
  const blocked = await download(request('GET'), context);
  expect(blocked.status).toBe(409);
  expect(await blocked.json()).toMatchObject({ code: 'export_blocked', items: [scope + '/docs/AGENTS.md → missing.md'] });
});
