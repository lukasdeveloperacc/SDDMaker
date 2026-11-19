# SDDMaker

이 문서는 루트 바로 아래 항목의 역할만 간결하게 유지한다. 상세 설명과 규칙은 각 디렉터리의 `AGENTS.md`에서 관리한다.

- `README.md`: 프로젝트 소개.
- `docs/`: 제품·설계·요구사항·화면 정의·변경 문서. SDDMaker 형식으로 문서를 생성·이관·검토할 때는 대상 저장소에서도 [문서 관리 규칙](docs/AGENTS.md)을 적용한다. 협업 에이전트에게 같은 기준을 전달하고, 실제 파일 경로와 문서 링크를 확인해 어긋난 항목을 수정하기 전에는 작업을 완료로 처리하지 않는다.
  - 기준이 정해지지 않은 항목은 관련 작업자와 기존 문서·구현을 대조해 합의하고, 확정한 기준을 해당 프로젝트의 문서 규칙에 기록한다.
- `.gitignore`: Git 추적 제외 설정.
- `Dockerfile`·`.dockerignore`·`docker-compose.yaml`: 컨테이너 이미지와 로컬 실행·볼륨 설정.
- `package.json`·`package-lock.json`: 의존성과 스크립트.
- `tsconfig.json`·`next.config.ts`·`next-env.d.ts`: TypeScript와 Next 설정.
- `eslint.config.mjs`: 린트 설정.
- `vitest.config.ts`: 테스트 설정.
- `src/`: 앱 코드. `app/` 화면·API, `server/` 서버 모듈, `lib/` 공용·브라우저 로직, `components/` UI.
- `test/`: vitest 테스트와 가짜 CLI.

- `scripts/`: 설치 시 네이티브 CLI 보조 파일의 실행 권한 보정.
