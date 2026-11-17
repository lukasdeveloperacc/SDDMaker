'use client';

import { useCallback, useEffect, useState } from 'react';
import { api, ApiRequestError } from '@/lib/api';
import { agentHeaders } from '@/lib/agent-options';
import { useAgentChoice } from '@/components/AgentChoice';
import { Button, Notice } from '@/components/ui';

interface LiveStatus {
  active: boolean;
  otherProject: number | null;
  agent: 'claude' | 'codex' | null;
  agentRunning: boolean;
  error: string | null;
  startedAt: string | null;
}

// impeccable live: 화면 요소를 눌러 변형을 만들고 고른다. 바뀐 화면은 화면 미리보기에 후보 슬라이드로 나온다.
// 앱 안에서는 다른 호스트 이름(localhost↔127.0.0.1)으로 띄운다: 에이전트가 고치는 화면이 앱과 같은 출처에서 돌지 않게 한다 (live.js는 그대로 돈다).
function isolatedOrigin(): string {
  const host = location.hostname === 'localhost' ? '127.0.0.1' : 'localhost';
  return `${location.protocol}//${host}${location.port ? `:${location.port}` : ''}`;
}

export function LivePanel({ projectId, name, onActiveChange }: {
  projectId: number;
  name: string;
  onActiveChange?: (active: boolean) => void;
}) {
  const agent = useAgentChoice();
  const url = `/api/projects/${projectId}/live`;
  const [status, setStatus] = useState<LiveStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setStatus(await api<LiveStatus>('GET', url)); } catch { /* 상태를 못 읽으면 마지막 값을 둔다 */ }
  }, [url]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { onActiveChange?.(status?.active ?? false); }, [status?.active, onActiveChange]);
  // 세션이 열려 있는 동안 바뀐 화면 수와 에이전트 상태를 따라간다.
  useEffect(() => {
    if (!status?.active) return;
    const t = setInterval(() => void load(), 4000);
    return () => clearInterval(t);
  }, [status?.active, load]);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMsg(null);
    try { await fn(); } catch (e) {
      setMsg(e instanceof ApiRequestError ? e.message : '요청을 처리하지 못했습니다.');
    } finally {
      setBusy(false);
      await load();
    }
  };

  const start = () => act(async () => {
    const res = await fetch(url, { method: 'POST', headers: agentHeaders(), body: JSON.stringify({ agent }) });
    if (!res.ok) {
      const e = (await res.json().catch(() => ({}))) as { message?: string };
      throw new ApiRequestError(res.status, 'live', e.message ?? 'live를 시작하지 못했습니다.');
    }
  });
  const stop = () => act(() => api('DELETE', url));

  if (!status) return null;

  return (
    <section className="stack" aria-label="impeccable live">
      {!status.active ? (
        <div className="row">
          <Button variant="secondary" disabled={busy || status.otherProject !== null} onClick={() => void start()}>
            impeccable live로 다듬기
          </Button>
          {status.otherProject !== null && <span className="caption">{`프로젝트 ${status.otherProject}에서 live가 열려 있습니다.`}</span>}
        </div>
      ) : (
        <div className="row">
          <a className="btn btn-secondary" href={`/screens/${name}.html`} target="_blank" rel="noopener">새 탭에서 열기</a>
          {!status.agentRunning && <Button variant="utility" disabled={busy} onClick={() => void start()}>에이전트 다시 시작</Button>}
          <Button variant="utility" disabled={busy} onClick={() => void stop()}>live 종료</Button>
          <span className="caption">
            {status.agentRunning
              ? `${status.agent === 'codex' ? 'Codex' : 'Claude Code'}가 브라우저 요청을 기다리는 중`
              : '에이전트가 멈췄습니다'}
          </span>
        </div>
      )}
      {status.active && (
        <iframe
          title={`${name} live`}
          src={`${isolatedOrigin()}/screens/${name}.html`}
          style={{ display: 'block', width: '100%', height: 900, border: '1px solid var(--color-border, #ddd)', borderRadius: 8, background: '#fff' }}
        />
      )}
      {status.error && <Notice tone="error" title="live 에이전트 오류"><p className="notice-body">{status.error}</p></Notice>}
      {msg && <Notice tone="error"><p className="notice-body">{msg}</p></Notice>}
    </section>
  );
}
