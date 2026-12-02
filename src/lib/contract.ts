// Backend·Frontend 공용 계약. 바꾸려면 리더 승인 필요.
export const AGENT_NAMES = ['claude', 'codex'] as const;
export type AgentName = (typeof AGENT_NAMES)[number];
export type InterviewStatus = 'active' | 'summarized' | 'approved' | 'skipped';
export type DocStatus = 'empty' | 'draft' | 'approved';
export type MessageRole = 'agent' | 'user';
export type DocKind = 'base' | 'requirement' | 'screen' | 'change';
export type RunKind = 'interview' | 'document' | 'annotations' | 'pr' | 'batch' | 'design' | 'requirements';
export const LOGIN_TARGETS = ['claude', 'codex', 'github'] as const;
export type LoginTarget = (typeof LOGIN_TARGETS)[number];

export type AgentErrorCode = 'cli_not_found' | 'not_logged_in' | 'not_subscription' | 'login_failed' | 'agent_failed';
export type HttpErrorCode =
  | 'invalid_input'    // 400 요청 형식·값 오류, 잘못된 agent·문서 경로
  | 'script_rejected'  // 400 화면 정의서 저장 본문에 <script
  | 'forbidden_host'   // 403 Host/Origin 검사 실패
  | 'not_found'        // 404 프로젝트·문서 행 없음
  | 'busy'             // 409 프로젝트 실행 중(새 실행), 또는 그 문서가 실행 중(저장·되돌리기·승인·승인 취소)
  | 'login_running'    // 409 같은 CLI 로그인 진행 중
  | 'precondition'     // 409 생성·승인 조건 미충족
  | 'design_required'  // 409 디자인 문서 필요(화면 정의서 생성) 또는 화면 정의서가 있는데 디자인 문서 비우기
  | 'approved_locked'  // 409 approved 문서·화면 저장·생성·되돌리기·주석
  | 'invalid_state'    // 409 그 상태에서 할 수 없는 전이
  | 'nothing_to_undo'  // 409
  | 'invalid_links'    // 409 items = 규칙 위반 링크 이름 (0-PRODUCT 링크 없음 포함)
  | 'export_blocked'   // 409 items = 승인 안 됨·목록에서 빠짐 문서 경로
  | 'gh_not_found'     // 409 GitHub CLI(gh) 없음
  | 'github_not_connected' // 409 GitHub 로그인 안 됨
  | 'repo_not_found'   // 404 GitHub 저장소를 찾을 수 없음
  | 'clone_failed'     // 502 저장소 복제 실패(시간 초과 포함)
  | 'no_push_permission' // 409 저장소에 푸시 권한 없음
  | 'repo_stale'       // 409 기준 커밋 이후 원격 변경
  | 'review_changed'   // 409 검토 이후 내용 변경
  | 'pr_failed';       // 502 푸시·PR 생성 실패, 시간 초과, 비밀값 검출, 같은 분 브랜치 충돌
export interface ApiError { code: HttpErrorCode; message: string; items?: string[] }

export type Gate = { ok: true } | { ok: false; code: HttpErrorCode; reason: string; items?: string[] };

export interface Project { id: number; name: string; idea: string; designMd: string | null; designHtml: string | null; createdAt: string; repo: string | null; servicePath?: string } // repo: 'owner/repo'
export interface ProjectSummary {
  id: number; name: string; createdAt: string;
  interviewStatus: InterviewStatus | null;
  approvedCount: number; totalCount: number; // 둘 다 "목록에서 빠짐" 문서 제외
}
export interface InterviewMessage { id: number; role: MessageRole; content: string; createdAt: string }
export interface Interview {
  status: InterviewStatus; agent: AgentName | null; hasSession: boolean;
  summary: string | null; messages: InterviewMessage[];
}
export interface DocumentView {
  path: string;            // 'requirements/project.md'
  kind: DocKind;
  stage: number;           // 1..7 (documents.md 생성 순서)
  name: string;            // requirement·screen은 'project'/'home', 그 외는 path
  content: string;
  status: DocStatus;
  agent: AgentName | null;
  updatedAt: string;
  upstreamChanged: boolean;
  missingFromList: boolean;  // 저장하지 않고 계산
  canUndo: boolean;          // previous_content가 있음
  running: boolean;          // 이 문서가 지금 실행 중
  generate: Gate;
  approve: Gate;
  links: { names: string[]; invalid: string[] } | null; // 0-PRODUCT.md(requirements), 4-USERFLOW.md(screens)만, 현재 본문 기준
}
export interface RepoContext {
  baselineCommit: string;
  originals: Array<{ path: string; originalText: string | null; omissionReason: null | 'not_found' | 'instruction_file' | 'symlink' | 'non_text' | 'file_limit' | 'total_limit' | 'redacted' }>;
}
export interface BatchView {
  state: 'idle' | 'running' | 'completed' | 'partial';
  currentPath: string | null;
  completedPaths: string[];
  remainingPaths: string[];
  error: { code: AgentErrorCode | 'invalid_links'; message: string; path?: string } | null;
  reviewToken: string;
}
export type BatchEvent =
  | { event: 'mapping'; data: { done: number; total: number } }
  | { event: 'progress'; data: { batch: BatchView } }
  | { event: 'done'; data: { batch: BatchView } }
  | { event: 'delta'; data: { path: string; text: string } }
  | { event: 'error'; data: { code: AgentErrorCode | 'invalid_links'; message: string; path?: string } };
// 여러 문서를 한 번에 만드는 실행의 진행 (요구사항 한 번에 만들기)
// 요구사항 문서는 서로 입력이 겹치지 않아 한 프로젝트에서 동시에 이만큼까지 만든다.
export const MAX_PARALLEL = 3;
export interface RunProgress { total: number; done: string[]; active: string[]; failed: string[] }
export interface ProjectDetail {
  project: Project;
  migration?: import('./migration').MigrationPlan | null;
  migrationAudit?: import('./migration-audit').MigrationAudit | null;
  migrationRules?: string;
  batch: BatchView | null;
  repoContext: RepoContext | null;
  interview: Interview | null;
  documents: DocumentView[];   // stage 오름차순, 같은 stage는 path 오름차순
  running: { kind: RunKind; path: string | null; progress?: RunProgress; shared?: boolean } | null;
  exportGate: { ok: boolean; blocking: string[]; upstreamChanged: string[] };
}
export interface AgentStatus { installed: boolean; loggedIn: boolean; subscription: boolean; loginCommand: string; loginRunning?: boolean }
export interface GithubStatus { installed: boolean; loggedIn: boolean; login: string | null; loginCommand: string; loginRunning?: boolean }
export type AgentsResponse = Record<AgentName, AgentStatus> & { github: GithubStatus };
export interface UsageWindow { usedPercent: number; resetsAt: string } // usedPercent 0..100 정수, resetsAt ISO 8601
export interface AgentUsage { fiveHour: UsageWindow | null; weekly: UsageWindow | null; readAt: string | null } // readAt ISO
export type UsageResponse = Record<AgentName, AgentUsage | null>; // null = 구독 로그인이 아님 → 숨김

export interface Box { x1: number; y1: number; x2: number; y2: number } // 0..1, iframe 문서 전체 대비
export type AnnotationTarget =
  | { component: string; tag: string; text: string }
  | { drawing: { box: Box; components: string[] } };
export interface Annotation { kind: 'change' | 'question'; target: AnnotationTarget; note: string }

export type RunEvent =
  | { event: 'delta'; data: { text: string } }
  | { event: 'done'; data: { text: string } }
  | { event: 'error'; data: { code: AgentErrorCode; message: string } };
export type LoginEvent =
  | { event: 'prompt'; data: { url: string; code?: string } }
  | { event: 'done'; data: { loggedIn: boolean } }
  | { event: 'error'; data: { code: 'login_failed' | 'cli_not_found'; message: string } };

export interface ProjectsResponse { projects: ProjectSummary[] }
export interface ProjectResponse { project: Project }
export interface InterviewResponse { interview: Interview }
export interface InterviewUnapproveResponse { interview: Interview; flagged: string[] }
export interface DocumentResponse { document: DocumentView }
export interface ApproveResponse { document: DocumentView; requirements?: string[]; screens?: string[] }
export interface UnapproveResponse { document: DocumentView; flagged: string[] }
export interface PromptPreviewResponse { prompt: string }
export interface PrInfoResponse { repo: string; defaultBranch: string; canPush: boolean; files: string[]; overwrites: string[]; baselineCommit: string; remoteCommit: string; reviewToken: string } // files: 'docs/…'
export interface PrCreateResponse { url: string }

// 서버 내부 레코드 (DB 모듈이 camelCase로 돌려줌). Frontend는 쓰지 않는다.
export interface InterviewRecord {
  id: number; projectId: number; agent: AgentName | null; sessionId: string | null;
  summary: string | null; status: InterviewStatus;
}
export interface DocumentRecord {
  projectId: number; path: string; content: string; previousContent: string | null;
  status: DocStatus; upstreamChanged: boolean; agent: AgentName | null; updatedAt: string;
}

export const NAME_RE = /^[a-z0-9-]+$/;
export const BASE_DOCS = ['0-PRODUCT.md', '1-SYSTEM-ARCHITECTURE.md', '3-DATABASE.md', '4-USERFLOW.md'] as const;
export const CHANGE_DOC = 'changes/001-mvp.md';
export const BASELINE_DOC = 'changes/001-baseline.md'; // 저장소 프로젝트의 변경 문서
export const DOC_PATH_RE =
  /^(0-PRODUCT\.md|1-SYSTEM-ARCHITECTURE\.md|3-DATABASE\.md|4-USERFLOW\.md|changes\/001-mvp\.md|changes\/001-baseline\.md|requirements\/[a-z0-9-]+\.md|screens\/[a-z0-9-]+\.html)$/;
export function isAgentName(v: unknown): v is AgentName { return v === 'claude' || v === 'codex'; }
export function isLoginTarget(v: unknown): v is LoginTarget { return (LOGIN_TARGETS as readonly unknown[]).includes(v); }
export function docApiPath(projectId: number, path: string, action?: string): string {
  return `/api/projects/${projectId}/documents/${encodeURIComponent(path)}${action ? `/${action}` : ''}`;
}
