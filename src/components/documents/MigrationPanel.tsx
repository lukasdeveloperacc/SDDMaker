'use client';

import { useState } from 'react';
import type { ProjectDetail } from '@/lib/contract';
import type { MigrationEntry, MigrationPlan } from '@/lib/migration';
import type { MigrationAudit } from '@/lib/migration-audit';
import { api, ApiRequestError } from '@/lib/api';
import { serviceDocsDir } from '@/lib/repo-scope';
import { DESIGN_KEY } from '@/components/StageNav';
import { Button, Notice, TextArea, TextInput } from '@/components/ui';

type AuditEntry = MigrationAudit['entries'][number];

const auditNames = {
  covered: '반영 확인', missing: '반영 누락', conflict: '원문과 상충', unverified: '근거 확인 필요', stale: '다시 검사 필요',
};

const omissions: Record<string, string> = {
  instruction_file: '저장소 지침 파일은 원본을 보존합니다.',
  symlink: '심볼릭 링크여서 본문을 읽지 않았습니다.',
  non_text: '텍스트 파일로 읽을 수 없습니다.',
  file_limit: '파일 수 또는 파일 크기 제한으로 읽지 못했습니다.',
  total_limit: '전체 크기 제한으로 읽지 못했습니다.',
  redacted: '민감 정보가 감지되어 원문을 표시하지 않습니다.',
  not_found: '기준 커밋에 파일이 없습니다.',
  empty: '파일에 이관할 본문이 없습니다.',
  line_limit: '한 줄의 길이 제한으로 본문을 가져오지 못했습니다.',
  no_sources: '선택한 서비스에서 읽을 문서나 코드 근거를 찾지 못했습니다.',
};

function needsReview(entry: MigrationEntry, audit?: AuditEntry) {
  if (audit) return audit.status !== 'covered' && !audit.resolution;
  return Boolean(!entry.decision && entry.omissionReason !== 'instruction_file' &&
    (entry.issue || entry.omissionReason || !entry.targetPath));
}

function repoUrl(repo: string, commit: string, path: string, start?: number, end?: number) {
  const anchor = start ? '#L' + start + (end && end > start ? '-L' + end : '') : '';
  return 'https://github.com/' + repo + '/blob/' + encodeURIComponent(commit) + '/' + path.split('/').map(encodeURIComponent).join('/') + anchor;
}

function failure(error: unknown) {
  return error instanceof Error ? error.message : '검토 결과를 저장하지 못했습니다.';
}

function Rules({ detail, baselineCommit, refresh }: {
  detail: ProjectDetail; baselineCommit: string; refresh: () => Promise<void>;
}) {
  const saved = detail.migrationRules ?? '';
  const [edit, setEdit] = useState<{ previous: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const rulesPath = serviceDocsDir(detail.project.servicePath) + '/AGENTS.md';
  const existing = detail.repoContext?.originals.some(item => item.path === rulesPath && item.omissionReason !== 'not_found');
  async function save() {
    if (!edit) return;
    setSaving(true);
    setError('');
    try {
      await api('PUT', '/api/projects/' + detail.project.id + '/migration/rules', { baselineCommit, ...edit });
      await refresh();
      setEdit(null);
    } catch (cause) {
      setError(failure(cause));
      if (cause instanceof ApiRequestError && cause.status === 409) await refresh();
    } finally { setSaving(false); }
  }
  return <details className="migration-rules"><summary>프로젝트 문서 규칙{saved ? ' · 추가안 있음' : ''}</summary>
    <div className="stack">
      <p className="caption">협업 중 합의한 내용을 저장하면 내보낼 <code>{rulesPath}</code>에 추가됩니다.</p>
      {existing && <a href={repoUrl(detail.project.repo!, baselineCommit, rulesPath)} target="_blank" rel="noreferrer">기준 커밋의 문서 규칙 열기</a>}
      <TextArea label="추가할 규칙" rows={3} value={edit?.text ?? saved} disabled={saving || !!detail.running}
        onChange={event => setEdit({ previous: edit?.previous ?? saved, text: event.target.value })} />
      {error && <Notice tone="error">{error}</Notice>}
      <div className="row">
        <Button variant="secondary" disabled={saving || !!detail.running || !edit || edit.text === saved} onClick={() => void save()}>규칙 추가안 저장</Button>
        {edit && <Button variant="utility" disabled={saving} onClick={() => { setEdit(null); setError(''); }}>저장된 내용으로 복원</Button>}
      </div>
    </div>
  </details>;
}

function AuditReview({ audit, projectId, refresh, busy, editable }: { audit: AuditEntry; projectId: number; refresh: () => Promise<void>; busy: boolean; editable: boolean }) {
  const [text, setText] = useState(audit.resolution ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  async function save() {
    setSaving(true);
    setError('');
    try {
      await api('PUT', '/api/projects/' + projectId + '/migration/audit', { id: audit.id, token: audit.token, resolution: text.trim() });
      await refresh();
    } catch (cause) {
      setError(failure(cause));
      if (cause instanceof ApiRequestError && cause.status === 409) await refresh();
    } finally { setSaving(false); }
  }
  return <section className="stack migration-section">
    <h3>{auditNames[audit.status]}</h3>
    <p>{audit.reason}</p>
    {audit.quote && <blockquote>{audit.quote}</blockquote>}
    {audit.status === 'stale' ? <p className="caption">현재 본문을 확인하려면 ‘이관 결과 다시 검사’를 실행하세요.</p>
      : editable && audit.status !== 'covered' && <>
        <TextArea label="검사 결과에 대한 판단" value={text} rows={2} disabled={busy || saving} onChange={event => setText(event.target.value)} />
        <div><Button variant="secondary" disabled={busy || saving || text.trim() === (audit.resolution ?? '')} onClick={() => void save()}>검사 의견 저장</Button></div>
      </>}
    {error && <Notice tone="error">{error}</Notice>}
  </section>;
}

function EntryReview({ entry, audit, detail, plan, refresh, onNavigate }: {
  entry: MigrationEntry; audit?: AuditEntry; detail: ProjectDetail; plan: MigrationPlan;
  refresh: () => Promise<void>; onNavigate: (key: string) => void;
}) {
  const { repo, id, servicePath } = detail.project;
  const [edit, setEdit] = useState<{ previousDecision: string | null; previousTargetPath: string | null; targetPath: string; decision: string } | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const form = edit ?? { previousDecision: entry.decision, previousTargetPath: entry.targetPath, targetPath: entry.targetPath ?? '', decision: entry.decision ?? '' };
  const busy = saving || !!detail.running || plan.complete === false;
  const target = form.targetPath.trim();
  const design = target === '2-DESIGN.md';
  const doc = detail.documents.find(item => item.path === target);
  const draft = design ? detail.project.designMd : doc?.content;
  const savedTarget = entry.targetPath ?? '';
  const changed = target !== savedTarget || form.decision.trim() !== (entry.decision ?? '');
  const docsDir = serviceDocsDir(servicePath);
  async function save() {
    setSaving(true);
    setError('');
    try {
      await api('PUT', '/api/projects/' + id + '/migration', {
        baselineCommit: plan.baselineCommit, id: entry.id, previousTargetPath: form.previousTargetPath, previousDecision: form.previousDecision,
        targetPath: target || null, decision: form.decision.trim(),
      });
      await refresh();
      setEdit(null);
    } catch (cause) {
      setError(failure(cause));
      if (cause instanceof ApiRequestError && cause.status === 409) await refresh();
    } finally { setSaving(false); }
  }
  return <article className="stack migration-entry">
    <h3>{entry.heading || entry.sourcePath}</h3>
    {entry.issue && <Notice tone="warn" title="확인할 내용">{entry.issue}</Notice>}
    <div className="migration-compare">
      <section className="stack"><h4>{entry.kind === 'code' ? '코드 근거' : '이관 원문'}</h4>
        {entry.omissionReason === 'no_sources' ? <span>{entry.sourcePath}</span> : <a href={repoUrl(repo!, plan.baselineCommit, entry.sourcePath, entry.originalText ? entry.startLine : undefined, entry.endLine)} target="_blank" rel="noreferrer">
          {entry.sourcePath}{entry.originalText && entry.startLine > 0 ? ' · ' + entry.startLine + (entry.endLine > entry.startLine ? '–' + entry.endLine : '') + '행' : ''}
        </a>}
        {entry.originalText !== null ? <pre className="run-stream">{entry.originalText}</pre>
          : <p className="caption">{omissions[entry.omissionReason ?? ''] ?? entry.omissionReason ?? '원문 본문을 제공하지 않았습니다.'}</p>}
      </section>
      <section className="stack"><h4>대상 문서</h4>
        <p className="caption">{target ? docsDir + '/' + target : '연결된 문서가 없습니다.'}</p>
        {draft ? <pre className="run-stream">{draft}</pre> : target && <p className="caption">생성된 본문이 없습니다.</p>}
        {(design || doc) && <div><Button variant="utility" onClick={() => onNavigate(design ? DESIGN_KEY : target)}>문서 열기</Button></div>}
      </section>
    </div>
    {entry.evidence.length > 0 && <div><h4>근거 파일</h4><ul className="migration-evidence">{entry.evidence.map(path => <li key={path}>
      <a href={repoUrl(repo!, plan.baselineCommit, path)} target="_blank" rel="noreferrer">{path}</a>
      {entry.evidenceDetails?.filter(e => e.path === path).map(e => <blockquote key={e.line}>{e.line}행 · {e.text}</blockquote>)}
    </li>)}</ul></div>}
    <div className="stack migration-section">
      <TextInput label={'대상 경로 (' + docsDir + '/ 기준)'} value={form.targetPath} list="migration-targets" disabled={busy}
        onChange={event => setEdit({ ...form, targetPath: event.target.value })} />
      <datalist id="migration-targets">{Array.from(new Set(['2-DESIGN.md', ...detail.documents.map(item => item.path), ...plan.entries.flatMap(item => item.targetPath ? [item.targetPath] : [])])).map(path => <option key={path} value={path} />)}</datalist>
      <TextArea label="이관 판단 또는 제외 사유" value={form.decision} rows={2} disabled={busy} onChange={event => setEdit({ ...form, decision: event.target.value })} />
      <div className="row"><Button variant="secondary" disabled={busy || !changed} onClick={() => void save()}>이관 판단 저장</Button>
        {edit && <Button variant="utility" disabled={saving} onClick={() => { setEdit(null); setError(''); }}>저장된 내용으로 복원</Button>}</div>
      {error && <Notice tone="error">{error}</Notice>}
    </div>
    {audit && <AuditReview key={audit.token + (audit.resolution ?? '')} audit={audit} projectId={id} refresh={refresh} busy={busy}
      editable={entry.omissionReason !== 'instruction_file' && Boolean(entry.targetPath || !entry.decision)} />}
  </article>;
}

export function MigrationPanel({ detail, plan, refresh, onNavigate, selectedId, onSelect }: {
  detail: ProjectDetail; plan: MigrationPlan; refresh: () => Promise<void>; onNavigate: (key: string) => void; selectedId: string; onSelect: (id: string) => void;
}) {
  const [filter, setFilter] = useState<'pending' | 'all' | null>(selectedId ? 'all' : null);
  const [query, search] = useState('');
  const audits = new Map(detail.migrationAudit?.entries.map(entry => [entry.id, entry]));
  const pending = plan.entries.filter(entry => needsReview(entry, audits.get(entry.id)));
  const view = filter ?? (pending.length ? 'pending' : 'all');
  const needle = query.trim().toLowerCase();
  const entries = (view === 'pending' ? pending : plan.entries).filter(entry =>
    !needle || [entry.sourcePath, entry.heading, entry.targetPath].some(text => text?.toLowerCase().includes(needle)));
  const selected = entries.find(entry => entry.id === selectedId) ?? entries[0];
  const { servicePath } = detail.project;
  return <section className="stack migration-panel" aria-label="원문 이관 검토">
    <h2>원문 이관 검토</h2>
    {plan.complete === false && <Notice tone="info" title="원문 연결을 분석하고 있습니다">분석이 끝나면 대상 문서와 이관 판단을 수정할 수 있습니다.</Notice>}
    <div className="caption migration-paths"><p>코드 <code>{servicePath || '.'}/</code> · 문서 <code>{serviceDocsDir(servicePath)}/</code></p>
      <p>기준 커밋 <code>{plan.baselineCommit}</code></p></div>
    <div className="migration-filters">
      <div className="field"><label htmlFor="migration-review-filter">검토 범위</label>
        <select id="migration-review-filter" value={view} onChange={event => setFilter(event.target.value as 'pending' | 'all')}>
          <option value="pending">확인 필요 ({pending.length})</option>
          <option value="all">전체 ({plan.entries.length})</option>
        </select></div>
      <TextInput label="원문·절·대상 경로 검색" value={query} onChange={event => search(event.target.value)} />
    </div>
    {entries.length > 0 && <div className="field"><label htmlFor="migration-entry">검토할 항목</label>
      <select id="migration-entry" value={selected.id} onChange={event => onSelect(event.target.value)}>
        {entries.map(entry => <option key={entry.id} value={entry.id}>{entry.sourcePath}{entry.heading ? ' · ' + entry.heading : ''}</option>)}
      </select></div>}
    {selected ? <EntryReview key={plan.baselineCommit + selected.id} entry={selected} audit={audits.get(selected.id)} detail={detail} plan={plan} refresh={refresh}
      onNavigate={key => { onSelect(selected.id); onNavigate(key); }} />
      : <p role="status">{query ? '검색 조건에 맞는 항목이 없습니다.' : view === 'pending' ? '확인이 필요한 항목이 없습니다.' : '이관할 항목이 없습니다.'}</p>}
    <Rules key={plan.baselineCommit} detail={detail} baselineCommit={plan.baselineCommit} refresh={refresh} />
  </section>;
}
