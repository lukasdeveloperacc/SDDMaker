import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createProject } from '@/server/db';
import { repoDir } from '@/server/env';
import { migrationLinkBlockers } from '@/server/migration-links';

it('checks the paths being exported against generated artifacts and the pinned repository tree', () => {
  const id = createProject({ name: 'links', idea: '', designMd: null, repo: 'example/app', servicePath: 'services/app' }).id;
  const clone = repoDir(id);
  fs.mkdirSync(path.join(clone, 'shared'), { recursive: true });
  fs.writeFileSync(path.join(clone, 'shared/work flow.md'), '# 기존 자료');
  fs.writeFileSync(path.join(clone, 'shared/a&b.md'), 'terms');
  const git = (...args: string[]) => execFileSync('git', ['-C', clone, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '.');
  git('-c', 'user.email=test@example.com', '-c', 'user.name=test', 'commit', '-qm', 'seed');
  const commit = git('rev-parse', 'HEAD');
  fs.writeFileSync(path.join(clone, 'dirty.md'), 'local only');
  const guide = 'services/app/docs/requirements/review.md';
  const screen = 'services/app/docs/screens/review.html';
  const files = [
    { path: guide, content: [
      '[화면][screen]', '[screen]: ../screens/review.html?lang=ko#content',
      '[기존 문서](../../../../shared/work%20flow.md)', '[폴더](../../../../shared/)',
      '[누락](./lost.md#details)', '[누락](./lost.md#details)', '![누락 이미지](image.png)',
      '[로컬 전용](../../../../dirty.md)', '[외부](https://example.com/z)', '[앵커](#details)',
      '`[예시](inline.md)`', '```md', '[예시](example.md)', '```',
    ].join('\n\n') },
    { path: screen, content: [
      '<!doctype html><!-- <a href="comment.html"> --><style>x:before{content:\'<a href="fake.html">\'}</style>',
      '<span title="example <a href=wrong.html>">&lt;a href="bad"&gt;</span>',
      '<a data-note="href=wrong.html" href=../requirements/review.md>정책</a>',
      '<a href="../../../../shared/a&amp;b.md">기존 문서</a><a href="#content">본문</a>',
      '<a href="/reviews">앱 경로</a><a href="mailto:admin@example.com">이메일</a>',
      '<A HREF="removed.html?lang=ko">누락</A>',
    ].join('\n') },
    { path: 'services/app/docs/preview.html', content: '<base href="./screens/"><a href="review.html">검수</a>' },
    { path: 'services/app/docs/external.html', content: '<base href="https://example.org/"><a href="missing.html">외부</a>' },
  ];
  expect(migrationLinkBlockers(id, commit, files)).toEqual([
    guide + ' → ./lost.md#details', guide + ' → image.png',
    guide + ' → ../../../../dirty.md', screen + ' → removed.html?lang=ko',
  ]);
});
