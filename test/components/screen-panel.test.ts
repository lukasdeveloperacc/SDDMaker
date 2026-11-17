// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AgentChoice } from '@/components/AgentChoice';
import { ScreenPanel } from '@/components/screens/ScreenPanel';
import type { DocumentView, ProjectDetail } from '@/lib/contract';

const screen = (name: string, over: Partial<DocumentView> = {}): DocumentView => ({
  path: `screens/${name}.html`, kind: 'screen', stage: 5, name, content: '', status: 'empty', agent: null, updatedAt: '', upstreamChanged: false,
  missingFromList: false, canUndo: false, running: false, generate: { ok: true }, approve: { ok: true }, links: null, ...over,
});
const withDocs = (documents: DocumentView[]): ProjectDetail => ({
  project: { id: 3, name: 'p', idea: 'i', designMd: null, designHtml: null, createdAt: '', repo: null },
  batch: null, repoContext: null, interview: null, documents, running: null,
  exportGate: { ok: false, blocking: [], upstreamChanged: [] },
});
let detail = withDocs([screen('a'), screen('b'), screen('c')]);
const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
const refresh = vi.fn(async () => {});

let host: HTMLDivElement;
let root: Root;
const onNavigate = vi.fn();
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  fetchMock = vi.fn(async () => json({ candidate: null }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  onNavigate.mockClear();
  refresh.mockClear();
  vi.unstubAllGlobals();
  detail = withDocs([screen('a'), screen('b'), screen('c')]);
});
async function render(path: string) {
  await act(async () => root.render(createElement(AgentChoice.Provider, { value: 'claude' }, createElement(ScreenPanel, {
    projectId: 3, detail, path, refresh, onNavigate, trail: [], onLinkNavigate: () => {}, onBack: () => {},
  }))));
}
const btn = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)!;
const key = (k: string, target: EventTarget = window) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true })); });

it('화면을 이전·다음 버튼과 ←/→ 키로 넘긴다', async () => {
  await render('screens/b.html');
  expect(host.textContent).toContain('2 / 3');
  btn('이전 화면').click();
  btn('다음 화면').click();
  await key('ArrowRight');
  await key('ArrowLeft');
  expect(onNavigate.mock.calls.map((c) => c[0])).toEqual(['screens/a.html', 'screens/c.html', 'screens/c.html', 'screens/a.html']);

  const input = document.createElement('textarea');
  host.append(input);
  await key('ArrowRight', input); // 입력 중에는 넘기지 않는다
  expect(onNavigate).toHaveBeenCalledTimes(4);
});

it('처음과 끝에서는 더 넘기지 않는다', async () => {
  await render('screens/a.html');
  expect(btn('이전 화면').disabled).toBe(true);
  await key('ArrowLeft');
  expect(onNavigate).not.toHaveBeenCalled();
});

it('live 후보가 있으면 저장본과 후보를 슬라이드로 넘겨 보고, 후보를 고르면 그 화면만 저장한다', async () => {
  detail = withDocs([screen('a', { status: 'draft', content: '<html><body>저장본</body></html>' })]);
  fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
    if (url.includes('/live/candidate')) return json({ candidate: { html: '<html><body>후보</body></html>', blocked: null } });
    if (url.endsWith('/live/import')) return json({ saved: [JSON.parse(String(init?.body)).path], skipped: [] });
    return json({ active: false, otherProject: null, agent: null, agentRunning: false, error: null, startedAt: null });
  });
  await render('screens/a.html');
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  expect(host.textContent).toContain('저장본 1/2');
  expect(host.textContent).not.toContain('가져오기');
  await act(async () => btn('후보 보기').click());
  expect(host.textContent).toContain('후보 2/2');
  const apply = [...host.querySelectorAll('button')].find((b) => b.textContent === '이 후보로 바꾸기')!;
  await act(async () => { apply.click(); await new Promise((r) => setTimeout(r, 0)); });
  const call = fetchMock.mock.calls.find(([u]) => String(u).endsWith('/live/import'))!;
  expect(JSON.parse(String(call[1].body))).toEqual({ path: 'screens/a.html' });
  expect(refresh).toHaveBeenCalled();
});
