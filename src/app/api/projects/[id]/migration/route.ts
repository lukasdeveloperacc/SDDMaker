import { isMigrationTarget } from '@/lib/migration';
import { extractLinks, nameOf } from '@/server/doc-rules';
import { getDocument, getProject } from '@/server/db';
import { apiError, json, parseId, readJson } from '@/server/http';
import { getMigrationPlan, setMigrationDecision } from '@/server/migration';
import { getRun } from '@/server/runtime';

export const runtime = 'nodejs';
type Context = { params: Promise<{ id: string }> };

export async function GET(_req: Request, ctx: Context) {
  const id = parseId((await ctx.params).id);
  if (!id || !getProject(id)) return apiError(404, 'not_found', '프로젝트를 찾을 수 없습니다.');
  return json({ plan: getMigrationPlan(id) });
}

export async function PUT(req: Request, ctx: Context) {
  const id = parseId((await ctx.params).id);
  if (!id || !getProject(id)) return apiError(404, 'not_found', '프로젝트를 찾을 수 없습니다.');
  const body = await readJson(req);
  if (!body || typeof body.id !== 'string' || typeof body.baselineCommit !== 'string' || typeof body.decision !== 'string' ||
      !(body.targetPath === null || isMigrationTarget(body.targetPath)) ||
      !(body.previousTargetPath === null || isMigrationTarget(body.previousTargetPath)) ||
      !(body.previousDecision === null || typeof body.previousDecision === 'string'))
    return apiError(400, 'invalid_input', '원문과 대상 문서, 검토 결정을 확인하세요.');
  if (getRun(id)) return apiError(409, 'busy', '실행이 끝난 뒤 검토 결정을 저장하세요.');
  const target = body.targetPath;
  if (target && target !== body.previousTargetPath && (target.startsWith('requirements/') || target.startsWith('screens/'))) {
    const kind = target.startsWith('requirements/') ? 'requirements' : 'screens';
    const indexPath = kind === 'requirements' ? '0-PRODUCT.md' : '4-USERFLOW.md';
    const index = getDocument(id, indexPath);
    const name = nameOf(target);
    if (index?.content?.trim() && !extractLinks(index.content, kind).names.includes(name)) {
      const action = index.status === 'approved' ? '승인을 해제한 뒤 ' : '';
      return apiError(409, 'invalid_links', `${action}${indexPath} 본문에 [${name}](${target}) 링크를 추가한 뒤 이관 대상을 저장하세요.`);
    }
  }
  const plan = setMigrationDecision(id, {
    baselineCommit: body.baselineCommit, id: body.id, decision: body.decision, targetPath: body.targetPath,
    previousDecision: body.previousDecision, previousTargetPath: body.previousTargetPath,
  });
  return plan ? json({ plan }) : apiError(409, 'review_changed', '이관 계획이나 검토 결정이 바뀌었습니다. 다시 확인하세요.');
}
