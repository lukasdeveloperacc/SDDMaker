'use client';

import { useEffect, useRef, useState } from 'react';
import type { BatchEvent, ProjectDetail } from '@/lib/contract';
import { useAgentChoice } from '@/components/AgentChoice';
import { Button, Modal, Notice } from '@/components/ui';
import { api, ApiRequestError } from '@/lib/api';
import { readSse } from '@/lib/sse-client';
import { agentHeaders } from '@/lib/agent-options';
import { beginRun } from '@/lib/run-activity';
import { batchAuditBlockers } from '@/lib/migration-audit';
import { serviceDocsDir } from '@/lib/repo-scope';

export function BatchPanel({ projectId, detail, refresh }: { projectId: number; detail: ProjectDetail; refresh: () => Promise<void> }) {
  const agent = useAgentChoice();
  const [streaming, setStreaming] = useState(false);
  const [mapping, setMapping] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [review, setReview] = useState<{ token: string; paths: string[] } | null>(null);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [approving, setApproving] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const batch = detail.batch;
  const canStart = !detail.interview || detail.interview.status === 'approved' || detail.interview.status === 'skipped';
  const batchActive = streaming || batch?.state === 'running' || detail.running?.kind === 'batch';

  useEffect(() => () => controller.current?.abort(), []);
  useEffect(() => {
    if (!batchActive || streaming) return;
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => window.clearInterval(timer);
  }, [batchActive, streaming, refresh]);

  async function start() {
    const abort = new AbortController();
    controller.current = abort;
    setStreaming(true);
    setMapping(null);
    setError(null);
    const endRun = beginRun();
    try {
      const response = await fetch(`/api/projects/${projectId}/batch`, {
        method: 'POST', headers: agentHeaders(), body: JSON.stringify({ agent, migrate: true }), signal: abort.signal,
      });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new ApiRequestError(response.status, payload.code ?? 'unknown', payload.message ?? '초안을 만들지 못했습니다.', payload.items);
      }
      await readSse(response, (message) => {
        const event = message as BatchEvent;
        if (event.event === 'mapping') setMapping(event.data);
        if (event.event === 'error') setError(`${event.data.path ? `${event.data.path}: ` : ''}${event.data.message}`);
        if (event.event === 'progress' || event.event === 'done') {
          setMapping(null);
          void refresh();
        }
      });
    } catch (cause) {
      if (!abort.signal.aborted) setError(cause instanceof Error ? cause.message : '초안을 만들지 못했습니다.');
    } finally {
      if (controller.current === abort) controller.current = null;
      setStreaming(false);
      setMapping(null);
      endRun();
      await refresh();
    }
  }

  async function cancel() {
    setError(null);
    try {
      await api('DELETE', `/api/projects/${projectId}/batch`);
      controller.current?.abort();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '실행을 취소하지 못했습니다.');
    }
    await refresh();
  }

  if (!detail.project.repo) return null;
  const paths = batch?.completedPaths ?? [];
  const pending = batch?.remainingPaths ?? [];
  const activeDocs = detail.documents.filter((doc) => batch?.completedPaths.includes(doc.path) && !doc.missingFromList);
  const reviewable = activeDocs.filter((doc) => doc.status === 'draft').map((doc) => doc.path);
  const flaggedActive = activeDocs.filter((doc) => doc.content.trim() !== '' && doc.upstreamChanged).map((doc) => doc.path);
  const outstanding = batchAuditBlockers(detail.migrationAudit ?? null, [...paths, ...pending]).length;

  async function approveBatch() {
    if (!review || approving) return;
    setApproving(true);
    try {
      await api('POST', `/api/projects/${projectId}/batch/approve`, { reviewToken: review.token });
      setReview(null);
      setReviewError(null);
      await refresh();
    } catch (cause) {
      if (cause instanceof ApiRequestError && cause.code === 'review_changed') {
        setReviewError('문서가 검토 후 바뀌었습니다. 이 창을 닫고 최신 내용을 다시 확인하세요.');
      } else setReviewError(cause instanceof Error ? cause.message : '일괄 승인하지 못했습니다.');
    } finally {
      setApproving(false);
    }
  }
  return (
    <section className="stack batch-side" aria-label="저장소 문서 초안">
      <p className="caption migration-paths">문서 위치 <code>{serviceDocsDir(detail.project.servicePath)}/</code></p>
      {!canStart && <Notice tone="warn" title="진행 중인 인터뷰가 있습니다">인터뷰를 승인하거나 건너뛰면 시작할 수 있습니다.</Notice>}
      <div className="row">
        <Button disabled={batchActive || detail.running !== null || approving || !canStart} onClick={() => void start()}>
          {batchActive ? 'SDD 정리 중…' : batch?.state === 'partial' ? '남은 초안 이어 만들기' : batch?.state === 'completed' && detail.migration ? '이관 결과 다시 검사' : 'SDD로 정리'}
        </Button>
        {batchActive && <Button variant="secondary" onClick={() => void cancel()}>실행 취소</Button>}
      </div>
      {batch && <div className="stack" aria-live="polite">
        {mapping && <p className="caption">원문 목적지 분석 {mapping.done} / {mapping.total}개</p>}
        <p className="caption">완료 {paths.length}개 · 남음 {pending.length}개{batch.currentPath ? ` · 현재 ${batch.currentPath}` : ''}</p>
        {batch.error && <Notice tone="error" title="초안 생성이 중단됐습니다"><p className="notice-body">{batch.error.path ? `${batch.error.path}: ` : ''}{batch.error.message}</p><p className="caption">저장된 초안은 유지됩니다. 남은 문서를 이어 만들 수 있습니다.</p></Notice>}
        {batch.state === 'completed' && <p className="caption" role="status">초안 생성이 끝났습니다. 각 문서를 확인한 뒤 승인하세요.</p>}
      </div>}
      {error && <Notice tone="error" title="초안 생성 오류"><p className="notice-body">{error}</p><p className="caption">저장된 초안은 문서 목록에서 확인할 수 있습니다.</p></Notice>}
      {reviewable.length > 0 && <div className="row">
        <Button variant="secondary" disabled={batchActive || detail.running !== null || approving || batch?.state !== 'completed' || !batch.reviewToken || flaggedActive.length > 0 || outstanding > 0} onClick={() => { setReview({ token: batch!.reviewToken, paths: reviewable }); setReviewError(null); }}>검토한 초안 일괄 승인</Button>
        {outstanding > 0 && <p className="caption">원문 이관 검토에서 {outstanding}개 항목을 확인하세요.</p>}
        {flaggedActive.length > 0 && <p className="caption">앞 문서 변경을 확인해야 일괄 승인할 수 있습니다: {flaggedActive.join(', ')}</p>}
      </div>}
      <Modal open={review !== null} title="승인할 초안을 확인하세요" onClose={() => setReview(null)}>
        <div className="stack">
          <p className="caption">아래 문서만 승인합니다. 실행이나 초안 수정은 하지 않습니다.</p>
          <ul className="caption" style={{ maxHeight: 180, overflowY: 'auto', overflowWrap: 'anywhere' }}>{review?.paths.map((path) => <li key={path}>{path}</li>)}</ul>
          {reviewError && <Notice tone="error" title="다시 검토해야 합니다">{reviewError}</Notice>}
          <div className="row">
            <Button variant="primary" disabled={batchActive || detail.running !== null || approving || reviewError !== null} onClick={() => void approveBatch()}>목록의 초안 승인</Button>
            <Button variant="utility" onClick={() => setReview(null)}>취소</Button>
          </div>
        </div>
      </Modal>
    </section>
  );
}
