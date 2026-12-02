import { existsSync } from 'node:fs';
import {
  DOC_PATH_RE,
  type DocumentView,
  type Interview,
  type ProjectDetail,
  type ProjectSummary,
} from '@/lib/contract';
import {
  getDocument,
  getInterview,
  getProject,
  listDocuments,
  listMessages,
  listProjects,
} from '@/server/db';
import { getRun } from '@/server/runtime';
import { apiError, parseId } from '@/server/http';
import { repoDir } from '@/server/env';
import { AgentError } from './agents/exec';
import { buildDesignPrompt, buildDesignSystemPrompt, buildDocumentPrompt, repoEvidencePrompt } from './prompts';
import { readRepoContext, serviceRunDirectory } from './repo-context';
import { batchView } from './batch';
import { getMigrationPlan, migrationDocumentPrompt } from './migration';
import { auditBlockers, migrationAuditView } from './migration-audit';
import { getMigrationRules } from './migration-rules';
import { exportFiles, exportInput } from './export';
import { migrationLinkBlockers } from './migration-links';
import {
  batchPaths,
  batchInputDocsFor,
  buildDocumentViews,
  computeMissing,
  designInputDocs,
  exportGate,
  inputDocsFor,
  nameOf,
  screenFiles,
} from './doc-rules';

export function projectDetail(projectId: number): ProjectDetail | null {
  const project = getProject(projectId);
  if (!project) return null;
  const rec = getInterview(projectId);
  const interview: Interview | null = rec
    ? {
        status: rec.status,
        agent: rec.agent,
        hasSession: rec.sessionId !== null,
        summary: rec.summary,
        messages: listMessages(rec.id),
      }
    : null;
  const running = getRun(projectId);
  const documents = buildDocumentViews({
    docs: listDocuments(projectId),
    interviewStatus: interview?.status ?? null,
    hasDesign: project.designMd !== null && project.designMd.trim() !== '',
    running,
  });
  let repoContext = null;
  if (project.repo) {
    try {
      repoContext = readRepoContext(projectId, batchPaths(listDocuments(projectId)));
    } catch {
      // Unavailable clone: do not fabricate absent originals.
    }
  }
  const migration = project.repo ? getMigrationPlan(projectId) : null;
  const migrationAudit = migrationAuditView(projectId, migration);
  const agreedRules = migration ? getMigrationRules(projectId) : '';
  const gate = exportGate(documents);
  if (migrationAudit) {
    const outstanding = auditBlockers(migrationAudit);
    if (outstanding.length) {
      gate.ok = false;
      const blocked = new Set(outstanding);
      if (migrationAudit.incomplete) gate.blocking.push('원문 분석 미완료');
      for (const entry of migration?.entries ?? []) {
        if (blocked.has(entry.id)) gate.blocking.push(`${entry.sourcePath} · ${entry.startLine}행 · ${entry.heading}`);
      }
      for (const doc of documents) {
        if (!doc.approve.ok) continue;
        const items = auditBlockers(migrationAudit, doc.path);
        if (items.length) doc.approve = { ok: false, code: 'precondition', reason: '이 문서에 연결된 이관 검토가 남았습니다', items };
      }
    }
  }
  if (migration && gate.ok) {
    try {
      const input = exportInput(project, documents, agreedRules);
      // Preserved repository rules may contain historical links that a migration cannot edit.
      const files = exportFiles(input.originalRules == null ? input : { ...input, originalRules: '' });
      gate.blocking.push(...migrationLinkBlockers(projectId, migration.baselineCommit, files));
    } catch {
      gate.blocking.push('기준 커밋의 원본 규칙과 파일 링크를 확인할 수 없습니다.');
    }
    gate.ok = !gate.blocking.length;
  }
  return { project, interview, documents, running, batch: batchView(projectId, migration, migrationAudit),
    repoContext, exportGate: gate, migration, migrationAudit, migrationRules: agreedRules };
}

export function documentView(projectId: number, path: string): DocumentView | null {
  return projectDetail(projectId)?.documents.find((d) => d.path === path) ?? null;
}

// 목록에서 빠진 문서는 진행 집계에서 뺀다.
export function projectSummaries(): ProjectSummary[] {
  return listProjects().map((p) => {
    const docs = listDocuments(p.id);
    const missing = computeMissing(docs);
    const counted = docs.filter((d) => !missing.has(d.path));
    return {
      id: p.id,
      name: p.name,
      createdAt: p.createdAt,
      interviewStatus: p.interviewStatus,
      approvedCount: counted.filter((d) => d.status === 'approved').length,
      totalCount: counted.length,
    };
  });
}

// --- 라우트 도우미 (BE-5·BE-6a·BE-6b 공용) ---

export interface DocRef { projectId: number; path: string }

// :id와 :path를 검사한다. 실패하면 응답을 돌려준다 (id 404, 경로 400, 문서 행 404).
export function resolveDocRef(rawId: string, path: string): DocRef | Response {
  const projectId = parseId(rawId);
  if (projectId === null || !getProject(projectId)) {
    return apiError(404, 'not_found', '프로젝트를 찾을 수 없습니다');
  }
  if (!DOC_PATH_RE.test(path)) return apiError(400, 'invalid_input', '잘못된 문서 경로입니다');
  if (!getDocument(projectId, path)) return apiError(404, 'not_found', '문서를 찾을 수 없습니다');
  return { projectId, path };
}

// 문서의 현재 뷰 (resolveDocRef를 통과한 뒤에만 부른다).
export function viewOf(ref: DocRef): DocumentView {
  const v = documentView(ref.projectId, ref.path);
  if (!v) throw new Error(`document ${ref.path} of project ${ref.projectId} not found`);
  return v;
}

// 저장소 프로젝트의 클론 폴더. 저장소가 없으면 undefined. 클론이 없으면 에이전트를 띄우기 전에 AgentError.
export function runDirOf(projectId: number): string | undefined {
  const project = getProject(projectId);
  if (!project?.repo) return undefined;
  const dir = repoDir(projectId);
  if (!existsSync(dir)) throw new AgentError('agent_failed', '저장소 클론이 없습니다. 프로젝트를 다시 만드세요');
  const scoped = serviceRunDirectory(dir, project.servicePath ?? '');
  if (!scoped) throw new AgentError('agent_failed', '서비스 폴더를 확인할 수 없습니다');
  return scoped;
}

export function generationRepoEvidence(projectId: number): string {
  return getProject(projectId)?.repo ? repoEvidencePrompt(readRepoContext(projectId, batchPaths(listDocuments(projectId)))) : '';
}

// 디자인 문서 생성 프롬프트. base는 화면에서 다듬던 문서(없으면 null), 있으면 그것을 반영해 만든다.
export function designPrompt(projectId: number, base: string | null, feedback?: string): string {
  const project = getProject(projectId);
  if (!project) throw new Error(`project ${projectId} not found`);
  const rec = getInterview(projectId);
  return buildDesignPrompt({
    idea: project.idea,
    summary: rec?.status === 'approved' ? rec.summary : null,
    designMd: base,
    inputDocs: designInputDocs(listDocuments(projectId)),
    feedback,
    repo: project.repo,
  }) + (project.repo ? migrationDocumentPrompt(projectId, '2-DESIGN.md') : '');
}

// 디자인 시스템 페이지 프롬프트. 저장된 디자인 문서가 있어야 부른다. feedback이 있으면 현재 페이지를 함께 넣는다.
export function designSystemPrompt(projectId: number, feedback?: string): string {
  const project = getProject(projectId);
  if (!project?.designMd) throw new Error(`project ${projectId} has no design doc`);
  return buildDesignSystemPrompt({
    idea: project.idea,
    designMd: project.designMd,
    inputDocs: designInputDocs(listDocuments(projectId)),
    ...(feedback !== undefined && project.designHtml ? { current: project.designHtml, feedback } : {}),
    repo: project.repo,
  }) + (project.repo ? migrationDocumentPrompt(projectId, '2-DESIGN.md') : '');
}

// 생성 프롬프트 조립. feedback이 있으면 현재 본문을 함께 넣는다.
export function generationPrompt(projectId: number, path: string, feedback?: string, batch = false): string {
  const project = getProject(projectId);
  if (!project) throw new Error(`project ${projectId} not found`);
  const docs = listDocuments(projectId);
  const rec = getInterview(projectId);
  const screens = screenFiles(docs);
  const current = feedback === undefined ? undefined : docs.find((d) => d.path === path)?.content;
  const context = project.repo && !path.startsWith('screens/') ? readRepoContext(projectId, [path, ...batchPaths(docs).filter((p) => p !== path)]) : undefined;
  // 기준 화면: 이미 승인된 다른 화면 하나(이름 순 첫째). 새 화면이 같은 모양을 따르게 한다.
  // shortcut: 화면 HTML을 자르지 않고 통째로 넣는다. 프롬프트가 너무 커지면 앞부분만 넣는다.
  const anchor = path.startsWith('screens/')
    ? screens.map((p) => docs.find((d) => d.path === p)!).find((d) => d.path !== path && d.status === 'approved')
    : undefined;
  const migration = project.repo ? migrationDocumentPrompt(projectId, path) : '';
  return buildDocumentPrompt({
    migratesScreen: !!migration && path.startsWith('screens/'),
    path,
    idea: project.idea,
    summary: rec?.status === 'approved' ? rec.summary : null,
    designMd: project.designMd,
    designHtml: project.designHtml,
    inputDocs: batch ? batchInputDocsFor(path, docs) : inputDocsFor(path, docs),
    screenNames: screens.map((p) => nameOf(p)),
    screenFiles: screens,
    current,
    feedback,
    ...(anchor ? { anchor: { path: anchor.path, content: anchor.content } } : {}),
    ...(project.repo
      ? { repo: { name: project.repo, ...(context ? { baseline: context.baselineCommit } : {}) }, ...(context ? { repoContext: context } : {}) }
      : {}),
  }) + migration;
}
