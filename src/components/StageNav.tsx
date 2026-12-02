import { Fragment, useId, type ReactNode } from 'react';
import type { DocumentView, Interview, ProjectDetail } from '@/lib/contract';
import { Badge } from '@/components/ui';

export const INTERVIEW_KEY = 'interview';
export const DESIGN_KEY = 'design';
export const EXPORT_KEY = 'export';
export const MIGRATION_KEY = 'migration';

// 인터뷰가 끝났는지(승인 또는 건너뜀). 끝나야 기본 문서를 만들 수 있다.
export function isInterviewDone(interview: Interview | null): boolean {
  return interview?.status === 'approved' || interview?.status === 'skipped';
}

// 처음 열었을 때 고를 단계: 아직 끝나지 않은 첫 단계. 목록에서 빠진 문서는 막지 않는다.
// 화면 차례인데 디자인 문서가 아직 없으면 화면 대신 디자인 단계를 연다 (화면은 디자인 문서가 있어야 만든다).
export function defaultStageKey(detail: ProjectDetail): string {
  if (!isInterviewDone(detail.interview)) return INTERVIEW_KEY;
  if (detail.migration && detail.batch?.state === 'completed' && detail.documents.some(doc => doc.status === 'draft')) return MIGRATION_KEY;
  const open = detail.documents.find((d) => d.status !== 'approved' && !d.missingFromList);
  if (open?.kind === 'screen' && !hasDesign(detail)) return DESIGN_KEY;
  return open ? open.path : EXPORT_KEY;
}

export function hasDesign(detail: ProjectDetail): boolean {
  return (detail.project.designMd ?? '').trim() !== '';
}

const INTERVIEW_TEXT: Record<Interview['status'] | 'none', { text: string; tone: 'neutral' | 'success' | 'info' }> = {
  none: { text: '없음', tone: 'neutral' },
  active: { text: '진행 중', tone: 'info' },
  summarized: { text: '요약됨', tone: 'info' },
  approved: { text: '승인', tone: 'success' },
  skipped: { text: '건너뜀', tone: 'neutral' },
};

export const STATUS_TEXT: Record<DocumentView['status'], { text: string; tone: 'neutral' | 'success' | 'info' }> = {
  empty: { text: '비어 있음', tone: 'neutral' },
  draft: { text: '초안', tone: 'info' },
  approved: { text: '승인', tone: 'success' },
};

const documentLabels: Record<string, string> = {
  '0-PRODUCT.md': '무엇을 만들까요?',
  '1-SYSTEM-ARCHITECTURE.md': '어떻게 구성되나요?',
  '3-DATABASE.md': '어떤 정보를 저장하나요?',
  '4-USERFLOW.md': '어떻게 사용하나요?',
  'changes/001-mvp.md': '처음 개발할 순서',
  'changes/001-baseline.md': '현재 기능 정리',
};

function docLabel(d: DocumentView): string {
  return documentLabels[d.path] ?? d.name;
}

function docBadges(d: DocumentView): ReactNode[] {
  const s = STATUS_TEXT[d.status];
  // 생성 중에는 상태 배지 대신 움직이는 배지 하나만 보여 준다 (줄이 늘어나지 않게).
  const out: ReactNode[] = d.running
    ? [<span key="run" className="badge badge-info badge-live">생성 중</span>]
    : [<Badge key="status" tone={s.tone}>{s.text}</Badge>];
  if (d.upstreamChanged) out.push(<Badge key="up" tone="warn">앞 문서 변경됨</Badge>);
  if (d.missingFromList) out.push(<Badge key="miss" tone="warn">목록에서 빠짐</Badge>);
  return out;
}

function Item({
  label,
  selected,
  onSelect,
  badges,
}: {
  label: string;
  selected: boolean;
  onSelect: () => void;
  badges: ReactNode[];
}) {
  return (
    <li>
      <button
        type="button"
        onClick={onSelect}
        aria-current={selected ? 'step' : undefined}
        className="stage-item"
      >
        <span className="stage-label" title={label}>{label}</span>
        <span className="stage-status">
          {badges}
        </span>
      </button>
    </li>
  );
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="stage-group">
      <h3 className="stage-group-title">
        {title}
      </h3>
      <ul>
        {children}
      </ul>
    </div>
  );
}

export function StageNav({
  detail,
  selected,
  onSelect,
}: {
  detail: ProjectDetail;
  selected: string;
  onSelect: (k: string) => void;
}) {
  const selectId = useId();
  const iv = detail.interview;
  const ivKey: Interview['status'] | 'none' = iv ? iv.status : 'none';
  const docs = (kind: DocumentView['kind']) => detail.documents.filter((d) => d.kind === kind);
  const itemFor = (d: DocumentView) => (
    <Item
      key={d.path}
      label={docLabel(d)}
      selected={selected === d.path}
      onSelect={() => onSelect(d.path)}
      badges={docBadges(d)}
    />
  );
  const exportOk = detail.exportGate.ok;
  // 저장소 프로젝트는 화면 정의서를 만들지 않는다.
  const repo = detail.project.repo;
  // 디자인 단계: 화면 목록이 정해지면(저장소 프로젝트는 처음부터) 나타난다. 디자인 문서와 기준 화면을 함께 만든다.
  const designStage = !!repo || docs('screen').length > 0;
  const designText = hasDesign(detail) ? '있음' : '없음';

  return (
    <nav aria-label="단계" className="stage-nav">
      <div className="field stage-mobile-picker">
        <label htmlFor={selectId}>단계</label>
        <select id={selectId} value={selected} onChange={(event) => onSelect(event.target.value)}>
          <option value={INTERVIEW_KEY}>인터뷰 · {INTERVIEW_TEXT[ivKey].text}</option>
          {detail.migration && <option value={MIGRATION_KEY}>원문 이관 검토</option>}
          {(['base', 'requirement', 'screen', 'change'] as const).map((kind) => (
            <Fragment key={kind}>
              {kind === 'screen' && designStage && <option value={DESIGN_KEY}>디자인 문서 · {designText}</option>}
              <optgroup label={{ base: '기본 문서', requirement: '요구사항 문서', screen: '화면 정의서', change: '변경 기록' }[kind]}>
                {docs(kind).map((doc) => <option key={doc.path} value={doc.path}>{docLabel(doc)} · {STATUS_TEXT[doc.status].text}{doc.running ? ' · 실행 중' : ''}{doc.upstreamChanged ? ' · 앞 문서 변경됨' : ''}{doc.missingFromList ? ' · 목록에서 빠짐' : ''}</option>)}
              </optgroup>
            </Fragment>
          ))}
          <option value={EXPORT_KEY}>내보내기 · {exportOk ? '가능' : '확인 필요'}</option>
        </select>
      </div>
      <div className="stage-desktop-list">
      {detail.migration && <Group title="저장소 문서">
        <Item label="원문 이관 검토" selected={selected === MIGRATION_KEY} onSelect={() => onSelect(MIGRATION_KEY)} badges={[]} />
      </Group>}
      <Group title="인터뷰">
        <Item
          label="인터뷰"
          selected={selected === INTERVIEW_KEY}
          onSelect={() => onSelect(INTERVIEW_KEY)}
          badges={[
            <Badge key="iv" tone={INTERVIEW_TEXT[ivKey].tone}>
              {INTERVIEW_TEXT[ivKey].text}
            </Badge>,
          ]}
        />
      </Group>

      <Group title="기본 문서">{docs('base').map(itemFor)}</Group>

      <Group title="요구사항 문서">
        {docs('requirement').length > 0 ? (
          docs('requirement').map(itemFor)
        ) : (
          <li className="caption">0-PRODUCT.md를 승인하면 목록이 정해집니다.</li>
        )}
      </Group>

      {designStage && (
        <Group title="디자인">
          <Item
            label="디자인 문서"
            selected={selected === DESIGN_KEY}
            onSelect={() => onSelect(DESIGN_KEY)}
            badges={[<Badge key="design" tone={hasDesign(detail) ? 'info' : 'neutral'}>{designText}</Badge>]}
          />
        </Group>
      )}

      <Group title="화면 정의서">
        {docs('screen').length > 0 ? (
          docs('screen').map(itemFor)
        ) : (
          <li className="caption">화면 목록이 정해지면 나타납니다.</li>
        )}
      </Group>

      <Group title="변경 기록">{docs('change').map(itemFor)}</Group>

      <Group title="내보내기">
        <Item
          label="내보내기"
          selected={selected === EXPORT_KEY}
          onSelect={() => onSelect(EXPORT_KEY)}
          badges={[
            exportOk ? (
              <Badge key="ex" tone="success">가능</Badge>
            ) : (
              <Badge key="ex" tone="warn">확인 필요</Badge>
            ),
          ]}
        />
      </Group>
      </div>
    </nav>
  );
}
