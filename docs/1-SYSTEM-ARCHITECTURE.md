# 시스템 아키텍처

> 상태: 기존 구조는 구현됨 — 기존 자동 테스트·가짜 CLI 결과는 [changes/001-mvp.md](changes/001-mvp.md)에 기록한다. 핵심 시나리오 서버 확장은 표적 자동 검증을 통과했다. UI도 컴포넌트 검증을 통과했으며 전체 테스트·타입 검사·린트·빌드는 통과했다. 브라우저 조작은 문서 확정 시점에 미검증이다 ([changes/014-core-scenarios.md](changes/014-core-scenarios.md)). 실제 구독 로그인·모델 생성은 별도 확인이다.

## 기술 스택

| 영역 | 선택 | 이유 |
| --- | --- | --- |
| 앱 | Next.js (App Router), TypeScript | 화면과 서버 처리를 한 프로세스·한 명령으로 띄운다. |
| DB | SQLite (`better-sqlite3`) | 단일 사용자 로컬 앱이라 파일 하나로 충분하다. 동기 API라 코드가 단순하다. |
| 에이전트 | 로컬 `claude` CLI, `codex` CLI를 자식 프로세스로 실행 | 구독 로그인을 쓰는 유일한 방법이다. API 키를 쓰지 않는다. |
| 스트리밍 | Server-Sent Events | 서버→브라우저 단방향 출력이면 충분하다. |
| 문서 편집 | 마크다운 텍스트 편집 + 미리 보기(탭) | 문서가 마크다운이다. |
| 화면 정의서 | 스크립트를 막은 iframe 미리보기 + 브라우저 내장 `DOMParser` | 에이전트가 만든 HTML을 실행하지 않고 보여 주고, 컴포넌트 교체를 라이브러리 없이 한다. |
| 내보내기 | `jszip` | 승인 문서 세트를 `docs/` 구조 그대로 한 파일로 내려받는다. |
| 디자인 토큰 | `js-yaml` | `2-DESIGN.md` 머리말을 CSS 변수(`2-DESIGN.tokens.css`)로 바꾼다. 에이전트 없이 매번 같은 값이 나와 화면끼리 값이 어긋나지 않는다. |

## 모듈 역할과 경계

```mermaid
flowchart TD
  subgraph browser["브라우저"]
    pages["프로젝트 목록·상세<br/>인터뷰 · 기본 문서 · 요구사항 · 화면 정의서 · 변경 기록 · 내보내기"]
    preview["화면 정의서<br/>iframe 미리보기 · 선택·그리기 주석 · 컴포넌트 교체 DOMParser"]
    pages --> preview
  end
  subgraph server["서버 · Next.js route handler"]
    api["프로젝트·문서·인터뷰 API"]
    run["에이전트 실행 API · SSE"]
    export["내보내기 API"]
    db["DB 모듈 · SQLite"]
    agents["에이전트 모듈"]
    cli["claude / codex 자식 프로세스"]
    zip["zip"]
    api --> db
    run --> agents --> cli
    export --> db
    db --> zip
  end
  pages -->|fetch| api
  preview -->|fetch| api
  pages <-->|fetch · SSE| run
  pages -->|fetch| export
  zip -->|다운로드| pages
```

- **페이지**: 화면과 입력만 맡는다. DB·CLI에 직접 접근하지 않는다. 예외로 화면 정의서의 HTML 정리·컴포넌트 교체는 브라우저가 한다 ([requirements/screens.md](requirements/screens.md#결과-반영)).
- **연결**: `/settings/agents`에서 간편 로그인과 실제 PTY 터미널을 탭으로 제공하고, AI 에이전트와 GitHub를 섹션으로 나눈다. 실행 설정(에이전트·모델·추론 강도)은 연결 화면의 기본 실행 설정과 프로젝트 작업 화면 상단의 접힌 실행 설정이 같은 저장값을 쓰며(모델·강도는 에이전트별로 브라우저에 저장하고 `x-agent-options` 요청 헤더로 보낸다) 로그인 오류는 연결 화면으로 안내한다.
- **API**: 요청 검증, 생성 순서·동시 실행 규칙 검사, 모듈 호출.
- **DB 모듈**: 스키마 생성과 조회·저장. 테이블은 [3-DATABASE.md](3-DATABASE.md).
- **에이전트 모듈**: CLI별 어댑터(`claude`, `codex`)가 실행·상태 확인·로그인을 같은 형태로 제공한다. 동작 규칙은 [requirements/agent-cli.md](requirements/agent-cli.md), CLI별 실제 명령은 아래 [외부 연동](#외부-연동-에이전트-cli).
- **프롬프트**: 인터뷰와 문서 종류별 프롬프트, 화면 주석 요청 템플릿은 코드에 고정한다.
- **구현 경로**: 화면은 `src/app/`·`src/components/`, API는 `src/app/api/`, DB는 `src/server/db/`, CLI 어댑터는 `src/server/agents/`, 실행 잠금·종료 정리는 `src/server/runtime.ts`, 프롬프트는 `src/server/prompts.ts`에 있다.
- **문서 규칙**: 생성 프롬프트의 앱 규칙은 이 저장소의 [`docs/AGENTS.md`](AGENTS.md)를 실행 시 읽는다. ZIP/PR은 저장소 기준 커밋의 원래 규칙을 보존하고, 없는 경우만 앱 규칙을 넣는다. 원본 규칙은 생성 지시가 아니다.

## 데이터 흐름

1. 사용자가 단계(인터뷰 또는 문서)를 고르고, 연결 화면 기본값(또는 작업 화면에서 바꾼 값)의 에이전트·모델·추론 강도로 실행한다.
2. API가 생성 조건을 확인하고 프롬프트를 조립한다. 들어가는 내용은 [requirements/documents.md](requirements/documents.md#생성-입력).
3. 에이전트 모듈이 CLI를 실행하고 출력을 SSE로 브라우저에 흘린다.
4. 완료되면 결과를 저장한다 — 마크다운 문서는 서버가, 화면 정의서는 브라우저가 정리 후 저장 API로. 인터뷰는 CLI 세션 ID를 저장해 다음 턴에 이어 간다.

## 외부 연동: 에이전트 CLI

2026-10-19에 Claude Code 2.1.303, codex-cli 0.162.1로 실제 실행해 확인한 값이다. CLI를 올리면 다시 확인하고 이 표를 갱신한다.

### 실행

| 항목 | Claude Code | Codex |
| --- | --- | --- |
| 실행 | `<CLAUDE_CLI> -p --output-format stream-json --verbose --include-partial-messages --tools "" --setting-sources "" --strict-mcp-config --session-id <uuid>` | `<CODEX_CLI> exec --json --sandbox read-only --skip-git-repo-check --ignore-user-config -C <작업 폴더> -` |
| 모델·강도 (선택) | `--model <모델> --effort <low\|medium\|high\|xhigh\|max>` (`-p` 앞) | `-m <모델> -c model_reasoning_effort="<강도>"` (`resume` 앞). 형식이 맞지 않는 값은 서버가 버리고 CLI 기본값을 쓴다 |
| 저장소 모드 | `--tools Read,Grep,Glob --restricted --allowedTools Read,Grep,Glob` (`--tools ""` 대신) | `-c project_doc_max_bytes=0 -C <클론>` |
| 이어하기 | `--session-id` 대신 `--resume <uuid>` | `exec <같은 옵션> resume <thread_id> -` |
| 프롬프트 전달 | 표준입력 | 표준입력 (`-`) |
| 세션 ID | 시도마다 새 UUID를 만들어 `--session-id`로 지정하고, 첫 턴이 성공한 뒤 저장 | 첫 이벤트 `thread.started`의 `thread_id` (첫 턴 성공 뒤 저장) |
| 출력 조각 | `stream_event` → `content_block_delta`의 `delta.text` | 없음. 그 턴의 마지막 `item.completed`(`item.type = agent_message`)가 전체 본문 |
| 최종 결과 | `type: result` — `result`, `is_error`, `session_id` | `turn.completed` (실패는 `turn.failed` / `error`) |
| 도구·명령 | `--tools ""`로 도구 0개 (명령 실행·파일 접근 없음) | read-only sandbox — 파일 쓰기는 막히지만 읽기 명령은 실행될 수 있다 |
| 사용자 설정·지시문 | `--setting-sources "" --strict-mcp-config`로 사용자 훅·플러그인·MCP와 전역 `~/.claude/CLAUDE.md`가 빠진다 (내장 플러그인만 남음) | `--ignore-user-config`만으로는 전역 `~/.codex/AGENTS.md`가 들어간다. 그래서 `CODEX_HOME`을 앱 전용 폴더로 둔다 (아래 실행 환경) |

- **`--bare`는 쓰지 않는다.** OAuth를 읽지 않아 구독 로그인이 동작하지 않는다.
- Codex의 `--sandbox` 등 `exec` 옵션은 `resume` 턴에도 적용된다 (이어하기 턴에서 파일 생성 시도가 막힘을 확인).
- 표준입력을 닫지 않으면 두 CLI 모두 입력을 기다린다. 프롬프트를 쓰고 바로 닫는다.
- 두 CLI 모두 작업 폴더에 파일을 만들지 않았다.

### 실행 환경

- **작업 폴더**: 모든 자식 프로세스는 `<데이터 폴더>/agent-workdir`(빈 폴더, 고정)에서 실행한다. SDDMaker 저장소에서 실행하면 CLI가 SDDMaker의 `AGENTS.md`·`docs/`를 지시로 읽어 생성 문서가 오염된다. Claude 세션은 작업 폴더 기준으로 저장되므로 폴더를 바꾸지 않는다.
- **CLI 홈 분리**: Claude는 `CLAUDE_CONFIG_DIR=<데이터 폴더>/claude-home`, Codex는 `CODEX_HOME=<데이터 폴더>/codex-home`으로 실행한다. 로그인·상태 확인·생성 모두 같은 경로를 쓰며 상속된 전역 홈 설정은 덮어쓴다. 두 CLI 모두 SDDMaker에서 별도로 로그인하며, 호스트의 로그인 파일을 복사하거나 마운트하지 않는다 ([changes/003-isolated-login.md](changes/003-isolated-login.md)). Claude의 macOS Keychain 항목도 설정 디렉터리별로 구분되며, Linux에서는 전용 폴더의 `.credentials.json`에 저장한다. Codex는 이 폴더를 사용해 사용자 전역 `~/.codex/AGENTS.md`도 분리한다.
- **API 키·다른 경로 제거**: 자식 프로세스 환경에서 `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `CODEX_ACCESS_TOKEN`, `ANTHROPIC_BASE_URL`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `OPENAI_BASE_URL`을 지운다. 호스트의 인증 토큰이나 다른 과금 경로가 전용 구독 로그인보다 우선하지 않도록 한다.
- **셸 미사용**: 실행 파일을 직접 실행한다(`spawn`, 셸 없음).

### 로그인 상태·로그인

| 항목 | Claude Code | Codex |
| --- | --- | --- |
| 상태 확인 | `auth status` — JSON. 로그인: `loggedIn: true`, `authMethod: "claude.ai"`(구독). 미로그인: `loggedIn: false`, `authMethod: "none"` | `login status` (`CODEX_HOME` 지정) — 로그인: `Logged in using ChatGPT`, 종료 코드 0. 미로그인: `Not logged in`, 종료 코드 1 |
| 로그인 | `auth login --claudeai` (구독, 브라우저가 열림) | `login --device-auth` (`CODEX_HOME` 지정, URL·코드 출력) |
| 터미널 로그인 안내 | `CLAUDE_CONFIG_DIR='<데이터 폴더>/claude-home' claude auth login --claudeai` | `CODEX_HOME='<데이터 폴더>/codex-home' codex login --device-auth` |

- 앱의 계정 연결은 `node-pty`로 고정된 공식 CLI 로그인 명령을 실제 PTY에서 실행하고 `xterm.js`에 raw 출력을 전달한다. 키 입력·붙여넣기·방향키·Ctrl+C·resize가 같은 프로세스에 적용된다. SSE는 출력, PUT은 세션을 검증한 raw 입력과 크기 변경을 전달한다. 범용 셸은 제공하지 않는다. 다른 창의 로그인은 조회의 `loginRunning`으로 알리고 종료 후 재연결한다. 취소 API는 자식 종료와 잠금 해제를 기다린다. 시작·충돌·종료 메타데이터만 서버 로그에 남긴다. 기존 pipe 로그인 API는 호환용으로 유지한다 ([changes/006-login-recovery.md](changes/006-login-recovery.md)). Codex 기기 코드는 OpenAI 인증 페이지에 입력한다. 실제 계정 인증·모델 생성은 별도 검증이다.
- 앱은 자체 OAuth를 구현하지 않고 토큰을 다루지 않는다 ([requirements/agent-cli.md](requirements/agent-cli.md#규칙)).

### 사용량

[changes/010-agent-usage.md](changes/010-agent-usage.md), [changes/013-live-usage.md](changes/013-live-usage.md). Claude `/usage`는 2026-10-21 호스트 Claude Code 2.1.306 실제 계정으로 확인했다. 2026-10-20 컨테이너에서 Claude Code 2.1.303·codex-cli 0.162.1 실제 계정 출력으로 확인한 형식이다. Dockerfile의 CLI 버전을 올리면 다시 확인한다.

| 항목 | Claude Code | Codex |
| --- | --- | --- |
| 얻는 곳 | 조회 때 `claude -p /usage --output-format json`(`TZ=UTC`, 모델 호출 없음·토큰 0)의 `result` 글. 15초 시간 제한, 동시 요청은 하나로 합친다. 실행 중에는 `-p` stream-json 출력의 `type: rate_limit_event`도 저장한다 | `codex app-server`에 JSON-RPC `initialize`·`initialized`·`account/rateLimits/read`를 한 번에 보내고, 응답을 받으면 자식을 종료한다. 10초 시간 제한, 동시 요청은 하나로 합친다 |
| 값 | `/usage`: `Current session: 47% used · resets Oct 21 at 10:50am (UTC)`(2.1.303은 `Oct 21, 9:59am`)는 5시간, `Current week (all models)`는 주간. 날짜가 없으면 오늘(지났으면 내일), 연도는 하루 넘게 지났으면 다음 해. 실행 이벤트: `rate_limit_info.unifiedWindows.five_hour`·`seven_day`의 `utilization`(0–1), `resetsAt`(unix 초). `unifiedWindows`가 없으면 `rateLimitType`이 가리키는 최상위 값 하나 | `rateLimits.primary`·`secondary`의 `usedPercent`, `windowDurationMins`, `resetsAt` |
| 갱신 | 조회할 때마다 `/usage`를 읽어 서버 메모리에 저장한다. 읽지 못하면 마지막 저장값(실행 이벤트 포함)을 준다. 구독 로그인이 아니면 비운다 | 조회할 때마다 |

- 두 값 모두 공식 CLI 출력이며 앱은 토큰을 읽지 않는다. 형식이 달라지면 오류 없이 `—`가 된다.
- Codex는 `windowDurationMins`가 1440 이하면 5시간, 그보다 길면 주간 칸에 넣는다. 같은 칸에 둘이 오면 `primary`가 차지한다. 주간 한도만 있는 계정도 있다(primary 10080분, secondary 없음).
- `usage.ts`는 Claude·Codex 어댑터를 `index.ts`를 거치지 않고 직접 import한다. `index.ts`는 로드 시점에 어댑터 표를 만들어 `claude.ts`가 먼저 로드되면 비어 버렸다. `claude.ts`와 `usage.ts`는 여전히 서로 참조하지만 호출 시점에만 쓴다.

## 외부 연동: GitHub CLI

> 상태: 구현됨 — 가짜 CLI 검증 완료, 실제 계정 확인 전 ([changes/009-github-repo.md](changes/009-github-repo.md)). gh 2.90.0 기준(Docker 이미지에 고정).

| 항목 | 명령 |
| --- | --- |
| 상태 확인 | `gh auth status --hostname github.com --json hosts` (활성 계정의 `login`을 읽음) |
| 로그인 | `gh auth login --hostname github.com --git-protocol https --web --insecure-storage` (기기 코드·URL 출력) |
| 로그아웃 | `gh auth logout --hostname github.com [--user <login>]` |
| 클론 | `gh repo clone <owner/repo> <폴더> -- --depth 1 -c core.symlinks=false` |
| 권한·기본 브랜치 | `gh repo view <owner/repo> --json nameWithOwner,defaultBranchRef,viewerPermission` |
| 커밋 작성자 | `gh api user` (`login`, `id`) |
| 브랜치 확인 | 같은 `credential.helper` 인자로 `git -C <worktree> ls-remote --heads origin refs/heads/<브랜치>` (push 전, 있으면 `pr_failed`) |
| push | `git -C <worktree> -c credential.helper= -c credential.helper='!<gh> auth git-credential' push origin HEAD:refs/heads/<브랜치>` |
| PR | `gh pr create --repo <owner/repo> --base <기본 브랜치> --head <브랜치> --title … --body-file -` |

- 모듈: `src/server/github.ts`(연결 상태·저장소 확인·클론), `src/server/github-pr.ts`(PR 정보·생성). 실행은 기존 `spawnCli`·`runLogin`·`runLogout`을 쓰고 `/api/agents/github/*`는 기존 동적 로그인 라우트를 공유한다. 로그인 PTY·잠금·취소는 에이전트 CLI 로그인과 같은 구조다. GitHub는 `AgentName`이 아니므로 에이전트 Select·DB에 나오지 않는다.
- `gh`·`git` 자식 환경: `GH_CONFIG_DIR=<데이터 폴더>/gh-home`, `GIT_CONFIG_GLOBAL=<데이터 폴더>/gh-home/gitconfig`, `GH_PROMPT_DISABLED=1`, `GIT_TERMINAL_PROMPT=0`을 설정하고 `GH_TOKEN`·`GITHUB_TOKEN`·`GH_ENTERPRISE_TOKEN`·`GITHUB_ENTERPRISE_TOKEN`·`GH_HOST`와 에이전트 홈 변수를 지운다. 로그인 실행만 `GH_PROMPT_DISABLED`를 지운다. 에이전트(claude·codex) 자식 환경에서는 `GH_CONFIG_DIR`·`GIT_CONFIG_GLOBAL`을 지운다.
- push는 git에 명령 단위로 `gh auth git-credential`을 자격 증명 도우미로 지정해 실행한다. 전역 git 설정을 바꾸지 않는다.
- 토큰은 `--insecure-storage`로 `gh-home`의 파일에 저장된다. `claude-home`·`codex-home`과 같은 수준의 노출이며, 앱은 토큰을 읽지 않는다 ([위험](requirements/github.md#규칙)).
- 클론은 `<데이터 폴더>/repos/<프로젝트 id>`에 두고(임시 `.tmp-<uuid>`에 받은 뒤 이름 변경, 15분 넘은 임시 폴더는 다음 생성 때 정리), 저장소 프로젝트의 에이전트 작업 폴더로 쓴다. PR 커밋은 `<데이터 폴더>/pr-worktrees/<프로젝트 id>-<시각>`의 detached worktree에서 만든다. 클론과 worktree 모두 `core.symlinks=false`다.
- 실행 잠금 종류에 `pr`을 추가했다. PR 미리보기/POST는 잠금을 얻고 스냅샷을 읽는다. POST 스냅샷이 미리보기의 검토 토큰과 일치해야 하며, 진행 중에 문서를 고쳐도 그 PR 스냅샷은 바뀌지 않는다. PR 중에는 인터뷰(승인·건너뛰기·승인 취소 포함)·문서 생성·주석·다른 PR이 `busy`(409)이고, 문서 직접 저장·승인은 막지 않는다. 프로젝트 삭제는 진행 중인 PR을 취소하고, 5초 안에 멈추지 않을 때만 `busy`로 거절한다.

## 보안

- 호스트 개발 서버는 `127.0.0.1`에만 연다. 컨테이너 내부 서버는 포트 전달을 위해 `0.0.0.0`에서 받고, Docker의 호스트 포트는 `127.0.0.1`에만 공개한다. 인증 없는 API가 사용자 구독으로 CLI를 실행하므로 같은 네트워크에 열면 안 된다.
- 모든 요청은 `Host`가 `localhost`/`127.0.0.1`일 때만 받는다 (DNS rebinding으로 문서 본문을 읽는 것을 막음). 변경 요청(POST·PUT·DELETE·PATCH)은 `Origin`이 있어야 하며, 그 호스트와 포트가 `Host`와 같아야 한다. 다른 로컬 포트와 `localhost`↔`127.0.0.1` 혼용도 거부한다.
- `<데이터 폴더>`에는 DB와 SDDMaker용 CLI 로그인 파일이 있다. git에 올리거나 공유하지 않는다.

## 서버 공유 상태

프로젝트별 실행 잠금과 실행 중인 자식 프로세스 목록은 여러 API(생성·취소·프로젝트 삭제)가 함께 쓴다. 개발 서버가 모듈을 다시 읽어도 사라지지 않게 `globalThis`에 둔다.

CLI는 별도 프로세스 그룹으로 실행한다. 취소·연결 끊김·시간 초과 시 그룹에 SIGTERM을 보내고 2초 뒤에도 남으면 SIGKILL로 정리한다. 부모 CLI가 끝나도 그룹에 남은 프로세스는 정리한다. 서버의 SIGINT·SIGTERM 종료에서는 1초 유예 후 그룹을 정리하고, `exit`에서는 즉시 정리한다.

인터뷰·문서 생성 한 번의 상한은 10분이다. 시간 초과는 `agent_failed`와 `응답 시간이 초과되었습니다` 메시지로 전달하며 부분 결과를 저장하지 않는다.

## 실행·테스트

| 용도 | 명령 |
| --- | --- |
| 개발 실행 | `npm run dev` (= `next dev -H 127.0.0.1`) |
| 테스트 | `npm test` (= `vitest run`) |
| 린트 | `npm run lint` (= `eslint .`) |
| 타입 검사 | `npm run typecheck` (= `tsc --noEmit`) |
| 빌드 | `npm run build` (= `next build`) |

| 환경변수 | 용도 | 기본값 |
| --- | --- | --- |
| `CLAUDE_CLI` | Claude Code 실행 파일의 절대 경로. 인자를 넣지 않는다 | `claude` (PATH에서 찾음) |
| `CODEX_CLI` | Codex 실행 파일의 절대 경로. 인자를 넣지 않는다 | `codex` (PATH에서 찾음) |
| `GH_CLI` | GitHub CLI 실행 파일의 절대 경로. 인자를 넣지 않는다 | `gh` (PATH에서 찾음) |
| `SDDMAKER_DATA_DIR` | DB 파일(`sddmaker.db`), CLI 작업 폴더(`agent-workdir/`), Claude 홈(`claude-home/`), Codex 홈(`codex-home/`), GitHub 설정(`gh-home/`), 저장소 클론(`repos/`), PR 임시 worktree(`pr-worktrees/`)를 둘 폴더 | `./data` |

- 환경변수는 `.env.local`에 둔다. 셸 alias는 자식 프로세스에 적용되지 않으므로, `claude`를 alias로 쓰는 환경(예: `npx @anthropic-ai/claude-code`)은 Claude Code를 전역 설치하고 그 경로를 `CLAUDE_CLI`에 넣는다.
- `./data/`는 git에서 제외한다.
- 비밀값은 기록하지 않는다 (MVP는 API 키를 쓰지 않는다).

## Docker·Docker Compose 실행

로컬 실행 전용이며 외부 배포는 하지 않는다 ([0-PRODUCT.md](0-PRODUCT.md#제품-공통-정책)). Docker는 호스트 설치를 대신하는 실행 방법이다 ([changes/002-docker.md](changes/002-docker.md)).

`Dockerfile`은 Node.js 24 Debian bookworm 기반의 다단계 빌드다. Linux 환경에서 `npm ci`와 Next.js standalone 빌드를 수행하므로 호스트의 `node_modules`나 SQLite 네이티브 모듈을 복사하지 않는다. 런타임에는 standalone 서버·정적 파일·`docs/AGENTS.md`와 Claude Code 2.1.303·Codex 0.162.1·`gh` 2.90.0(아키텍처별 SHA-256 검증)을 넣고 `node` 사용자로 실행한다. CLI 자동 업데이트는 끈다. 버전 변경 시 어댑터·로그인·sandbox 호환성을 다시 확인한다.

```sh
docker compose up -d --build --wait
docker compose logs -f sddmaker
docker compose down
```

기본 접속 주소는 `http://127.0.0.1:3000`이다. 호스트 포트만 바꾸려면 `SDDMAKER_PORT=3001 docker compose up -d --wait`를 쓴다. Compose는 init 프로세스, 상태 검사, 10초 종료 유예를 설정한다. 상태 검사는 SQLite를 읽는 `GET /api/projects`의 성공 여부를 확인한다.

Docker만 사용할 때:

```sh
docker build -t sddmaker:local .
docker run -d --name sddmaker --init \
  -p 127.0.0.1:3000:3000 \
  -v sddmaker-data:/app/data \
  -v sddmaker-cli-home:/home/node \
  sddmaker:local
docker stop sddmaker
```

| 컨테이너 경로 | 보관 내용 | Compose 볼륨 |
| --- | --- | --- |
| `/app/data` | SQLite, 고정 작업 폴더, 앱 전용 Claude·Codex·gh 홈·로그인, 저장소 클론 | `data` |
| `/home/node` | 그 밖의 CLI 홈 파일·캐시 | `cli-home` |

볼륨 이름에는 Compose 프로젝트 접두사가 붙는다. 호스트의 `./data`, `~/.claude`, `~/.codex`는 자동으로 공유하지 않는다. 컨테이너 재생성·`down` 후에도 볼륨은 남는다. `docker compose down -v` 또는 해당 Docker 볼륨 삭제는 DB와 로그인까지 지운다. `.dockerignore`는 로컬 데이터·환경변수·Git·빌드·작업 기록을 이미지 빌드에서 제외한다.

컨테이너 안에서 처음 한 번 계정 인증이 필요하다. 앱의 **계정 연결**에서 인증 페이지를 열고, Claude의 반환 코드는 앱에 붙여넣거나 Codex의 기기 코드는 인증 페이지에 입력한다. 터미널에서 직접 인증하려면:

```sh
docker compose exec sddmaker claude auth login --claudeai
docker compose exec sddmaker codex login --device-auth
```

Docker만 쓴다면 `docker compose exec sddmaker` 대신 `docker exec -it sddmaker`를 쓴다. URL은 이용 중인 브라우저에서 열고, Claude가 반환 코드를 요구하면 같은 터미널에 입력한다. 이미지의 `CLAUDE_CONFIG_DIR=/app/data/claude-home`과 `CODEX_HOME=/app/data/codex-home`이 앱과 터미널에서 같으므로 컨테이너 인증이 앱에 반영된다. 호스트에 두 CLI나 로그인 정보가 없어도 인증을 시작할 수 있다. 로그인을 마치면 앱에서 상태를 새로 확인한다. 앱은 API 키 방식으로 대체하지 않는다.

Claude는 콜백에 접근할 수 없는 환경에서 반환 코드를 요구할 수 있다. 브라우저 터미널에 전체 `code#state`를 붙여넣으면 같은 로그인 CLI에 전달된다. 직접 로그인할 때는 위 대화형 명령의 터미널에 입력한다. 기존 `/home/node/.claude` 또는 호스트 기본 Claude 로그인은 새 전용 저장소로 자동 이동하지 않는다. 기존 파일을 삭제하지 않으며 새 경로에서 한 번 다시 인증한다.

인증 격리 근거: [Claude 계정별 설정 디렉터리](https://code.claude.com/docs/en/authentication#log-in-with-multiple-accounts), [Codex 인증 저장소](https://learn.chatgpt.com/docs/auth#credential-storage).

Codex의 Linux read-only sandbox는 Docker 호스트의 namespace·seccomp 정책에 따라 실행이 제한될 수 있다. 이번 Docker Desktop 검증에서는 실제 sandbox 명령이 bubblewrap namespace 권한 오류로 실패했다. 컨테이너에도 기존 `--sandbox read-only`를 유지하며, privileged 모드나 권한 우회는 기본 구성에 넣지 않는다. 이 환경에서는 Claude를 사용하거나 Codex를 호스트 실행에서 사용한다. 실제 구독 인증·모델 생성은 이미지 기동·가짜 CLI 검증과 별도다.

구성 근거: [Next.js standalone 출력](https://nextjs.org/docs/app/api-reference/config/next-config-js/output), [Claude 컨테이너 로그인](https://code.claude.com/docs/en/authentication#log-in-to-claude-code), [Codex 헤드리스 로그인](https://learn.chatgpt.com/docs/auth#login-on-headless-devices), [Codex 컨테이너 sandbox](https://learn.chatgpt.com/docs/agent-approvals-security#run-codex-in-dev-containers).

## 핵심 시나리오 구조 (014)

- API 계약의 기준은 [`src/lib/contract.ts`](../src/lib/contract.ts)다. 프로젝트 생성의 선택적 `mode`, 상세의 `batch`·`repoContext`, 별도 `BatchEvent`, PR의 기준/원격 SHA·검토 토큰을 사용한다. 요청/오류와 승인 기준은 [project](requirements/project.md), [documents](requirements/documents.md), [github](requirements/github.md)에 둔다.
- 저장소 전체 초안은 단일 서버 순차 실행 서비스와 기존 프로젝트 잠금·CLI·SSE·SQLite 문서 행을 재사용한다. `RunKind`에 `batch`를 추가하되 일반 `RunEvent`와 배치 이벤트는 구분한다. 잠금을 먼저 얻고 입력 스냅샷을 읽으며, 비동기 요청 파싱 뒤 실제 쓰기 때도 입력 변경 잠금을 검사한다. 배치 중 문서 저장/되돌리기/승인/승인 취소/확인/주석/삭제, 인터뷰·디자인 변경은 모두 `busy`다. 프로젝트 삭제는 기존 취소 후 종료 대기를 유지한다.
- 배치 내부에서만 유효한 선행 초안을 입력으로 쓴다. PRODUCT 현재 본문의 활성 요구사항 집합을 행 확장·선행 입력·작업 목록·기준선 입력에서 공통으로 사용한다. 일반 승인 기반 생성과 `missingFromList`/내보내기 규칙은 유지한다.
- 문서 하나가 유효하게 완료될 때마다 원자적으로 `draft`를 저장한다. 실패·취소·연결 끊김은 활성 문서의 부분 출력을 저장하지 않는다. 런타임의 현재 경로·오류는 메모리에만 있고, 재시작 후 진행은 저장된 본문에서 다시 계산한다. 새 작업 큐·이력 테이블·마이그레이션은 없다.
- 클론의 기준 커밋과 프로젝트의 서비스 경로가 원문 수집과 결과 배치의 기준이다. 서비스 경로는 저장소 루트에 상대적이며 빈 값이면 루트를 쓴다. 검토 화면에서 보는 원문 경로와 PR·ZIP의 파일 경로에는 서비스 위치까지 표시한다. [기존 서비스 문서 이관](changes/020-repository-migration.md)
- 저장소 문맥은 기준 커밋의 추적 Git blob에서 결정적 제한으로 읽는다. 생성 도구의 읽기 범위 제한을 보증하는 구조가 아니며, 원문은 지시문으로 실행하지 않는다. 원문 비교의 제한/누락/가림은 [GitHub R5](requirements/github.md#r5r6-코드-근거원문-보존pr-검토)를 따른다.
- ZIP과 PR은 [`src/server/export.ts`](../src/server/export.ts)의 공통 `exportFiles`에서 원래 `docs/AGENTS.md`를 보존한다. 안전하게 읽을 수 없는 원본 규칙은 `export_blocked/items`로 중단하고, 원본이 없을 때만 앱 규칙을 넣는다. 원본의 UTF-8 BOM과 줄바꿈도 보존한다.
- PR 미리보기와 push 직전에 인증된 git으로 기본 브랜치 SHA를 확인한다. 확인한 클론 기준 SHA에서 worktree를 만들고, 검토 토큰과 덮어쓰기 명시 확인을 검증한다. 원격 차이는 `repo_stale` 409, 조회 불능은 `pr_failed` 502다. 클론 fetch/reset/rebase는 하지 않는다. 미리보기·POST·push 직전에 최신성을 확인한다. 마지막 확인 뒤 원격이 바뀔 수 있어 원자적 원격 잠금을 주장하지 않는다.
- 실행 잠금은 프로젝트당 하나다. 요구사항 문서 생성만 `acquireSharedRun`으로 같은 잠금을 공유하며 자식 중단 컨트롤러로 동시 3개(`MAX_PARALLEL`)까지 돈다. 잠금·진행·문서·디자인 변경은 `src/server/events.ts`의 프로젝트별 발행으로 `GET /api/projects/:id/events`(SSE)에 흘러 화면이 폴링 없이 상세를 다시 읽는다. 마크다운 생성은 연결이 끊겨도 서버가 끝까지 저장하고(`detached`), 취소는 `DELETE /api/projects/:id/run`만 한다 ([changes/016](changes/016-parallel-requirements.md)).
- 앞 문서 변경 반영은 `POST /api/projects/:id/sync`다. `requirements` 잠금 하나로 요구사항을 3개씩, 이어서 화면을 3개씩 `generationPrompt`의 피드백(현재 본문 유지, 어긋난 부분만 수정)으로 다시 쓴다. 화면 단계는 방금 갱신한 요구사항 초안을 입력으로 쓰려고 배치 입력 규칙(`batch=true`)을 재사용한다. 서버에는 DOM이 없어 화면 결과는 정리하지 않고 위험한 패턴이면 거절한다 ([changes/017](changes/017-sync-upstream.md)).
- impeccable live(화면 다듬기)는 문서 생성과 달리 에이전트가 작업 폴더(`data/live/<id>`)에서 셸·파일 도구로 계속 도는 세션이다. 앱 전체에서 하나만 연다. 보조 서버(127.0.0.1:8400)는 앱이 0.0.0.0:8401에서 중계하고 compose가 호스트 127.0.0.1:8400에 연결한다. 결과는 화면 미리보기의 후보로 보이고, 사용자가 후보를 골라야 DB에 들어간다 ([changes/018](changes/018-impeccable-live.md)).
- 로그는 한 줄 JSON(`{ ts, level, event, ... }`, `src/lib/log.ts`)이다. 바꾸는 API 요청·거절(`http_request`·`http_forbidden`), 에이전트 실행(`run_start`·`run_end`), 문서 저장·동기화·실패(`doc_saved`·`doc_synced`·`doc_failed`), live(`live_start`·`live_agent_exit`·`live_stop`·`live_import`), CLI 실패(`cli_exit`·`cli_error`)를 남긴다. `LOG_LEVEL`(debug·info·warn·error, 기본 info)로 거르고 debug는 CLI 시작·정상 종료도 남긴다. 프롬프트·본문·로그인 코드·CLI 표준 오류 원문은 남기지 않는다.

## 디자인 단계 구조 (015)

- 디자인 문서는 문서 행이 아니라 `projects.design_md` 한 곳에만 둔다. 생성은 `POST /api/projects/:id/design/generate`(SSE)이고 서버는 저장하지 않는다. 화면이 결과를 편집기에 채우고 사용자가 `PUT /design`으로 저장한다. 실행 잠금 종류는 `design`이다.
- 생성 조건·입력은 화면 정의서와 같다(`designGate`·`designInputDocs`가 같은 규칙을 대리 경로로 재사용한다). 화면에서 다듬던 작업본을 `base`로 받아 기준 문서로 쓴다.
- 기준 화면은 별도 구조가 없다. 화면 정의서 패널을 디자인 패널 안에 그대로 끼우고, 화면 생성 프롬프트(`generationPrompt`)가 승인된 다른 화면 하나의 HTML을 입력에 더한다.

서버 표적 자동 검증은 CORE 11파일/196건과 최종 배치 15건, REPO 5파일/65건을 통과했다. UI 컴포넌트 14파일/118건 및 전체 테스트 43파일/568건, 타입 검사·린트·빌드가 종료 0이다. 브라우저 조작은 문서 확정 시점에 미검증이다. 이 결과는 실제 AI 출력 품질·실계정 GitHub push 검증 증거가 아니다.
