// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MigrationPanel } from '@/components/documents/MigrationPanel';
import type { ProjectDetail } from '@/lib/contract';
import type { MigrationEntry } from '@/lib/migration';

const source: MigrationEntry = {
  id: 'review', kind: 'document', sourcePath: 'services/hub/docs/Requirements.md', heading: 'FR-013 수정 요청',
  startLine: 17, endLine: 19, originalText: '검수자가 선점한 제출물을 수정 요청한다.',
  targetPath: 'requirements/review.md', evidence: ['services/hub/src/review.ts'],
  evidenceDetails: [{ path: 'services/hub/src/review.ts', line: 11, text: 'requireReviewable()' }],
  issue: '화면과 API의 권한을 따로 확인', omissionReason: null, decision: null,
};
const detail: ProjectDetail = {
  project: { id: 5, repo: 'owner/mono', servicePath: 'services/hub', name: 'Hub', idea: '', createdAt: '', designMd: null, designHtml: null },
  migration: { baselineCommit: 'abc', entries: [source, { ...source, id: 'omit', targetPath: null, sourcePath: 'services/hub/docs/archive.md', originalText: null, omissionReason: 'file_limit', issue: null }] },
  migrationAudit: { entries: [{ id: 'review', token: 'fresh', targetPath: source.targetPath, status: 'conflict', reason: '화면의 권한 조건이 다릅니다.', quote: '모든 관리자', resolution: null }] },
  documents: [{ path: source.targetPath!, kind: 'requirement', name: 'review', stage: 5, content: '모든 관리자가 검수를 연다.', status: 'draft', agent: null, updatedAt: '', upstreamChanged: false, missingFromList: false, canUndo: false, running: false, generate: { ok: true }, approve: { ok: true }, links: null }],
  running: null, interview: null, batch: null, repoContext: null, exportGate: { ok: false, blocking: [], upstreamChanged: [] },
};
let host: HTMLDivElement; let root: Root;
const fetchMock = vi.fn(); const refresh = vi.fn(async () => {}); const onNavigate = vi.fn();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockImplementation(async () => new Response('{}', { status: 200 }));
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.clearAllMocks(); });
function render(id = '', d = detail) {
  return act(async () => root.render(createElement(MigrationPanel, { detail: d, plan: d.migration!, refresh, onNavigate, selectedId: id, onSelect: vi.fn() })));
}
async function click(label: string) {
  await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent === label)!.click());
}
async function write(label: string, value: string) {
  const el = document.getElementById([...host.querySelectorAll('label')].find(l => l.textContent === label)!.htmlFor) as HTMLInputElement | HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
function payload() { return JSON.parse(fetchMock.mock.lastCall![1].body); }

it('compares source lines, code evidence and draft, opens target and saves a version-checked mapping', async () => {
  await render();
  expect(host.textContent).toContain(source.originalText);
  expect(host.textContent).toContain(detail.documents[0].content);
  expect(host.textContent).toContain('11행 · requireReviewable()');
  expect(host.querySelector('a')?.getAttribute('href')).toBe('https://github.com/owner/mono/blob/abc/services/hub/docs/Requirements.md#L17-L19');
  await click('문서 열기');
  expect(onNavigate).toHaveBeenCalledWith('requirements/review.md');
  await write('이관 판단 또는 제외 사유', '화면에 검수 권한 필요');
  await click('이관 판단 저장');
  expect(fetchMock.mock.lastCall![0]).toBe('/api/projects/5/migration');
  expect(payload()).toEqual({ baselineCommit: 'abc', id: 'review', previousTargetPath: source.targetPath, previousDecision: null, targetPath: source.targetPath, decision: '화면에 검수 권한 필요' });
});

it('shows unread source reasons, supports an explicit exclusion and keeps stale user input on a conflict', async () => {
  await render('omit');
  expect(host.textContent).toContain('파일 수 또는 파일 크기 제한');
  await write('이관 판단 또는 제외 사유', '운영자가 원문을 별도 보존');
  fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ code: 'review_changed', message: '다른 검토자가 저장했습니다.' }), { status: 409 }));
  await click('이관 판단 저장');
  expect(payload().targetPath).toBe(null);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain('다른 검토자가 저장했습니다.');
  expect(refresh).toHaveBeenCalled();
  expect(host.querySelector('textarea')?.value).toBe('운영자가 원문을 별도 보존');
});

it('persists explicit audit decisions and the agreed project rule separately', async () => {
  await render();
  expect(host.textContent).toContain('원문과 상충');
  await write('검사 결과에 대한 판단', '확인하고 수정했다');
  await click('검사 의견 저장');
  expect(fetchMock.mock.lastCall![0]).toBe('/api/projects/5/migration/audit');
  expect(payload()).toEqual({ id: 'review', token: 'fresh', resolution: '확인하고 수정했다' });
  await write('추가할 규칙', '권한은 화면과 API를 구분해 기록한다.');
  await click('규칙 추가안 저장');
  expect(fetchMock.mock.lastCall![0]).toBe('/api/projects/5/migration/rules');
  expect(payload()).toEqual({ baselineCommit: 'abc', previous: '', text: '권한은 화면과 API를 구분해 기록한다.' });
});
