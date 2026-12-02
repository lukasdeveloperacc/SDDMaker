import { getProject, tx } from '@/server/db';
import { apiError, json, parseId, readJson } from '@/server/http';
import { getMigrationPlan } from '@/server/migration';
import { getMigrationRules, saveMigrationRules } from '@/server/migration-rules';
import { getRun } from '@/server/runtime';

export const runtime = 'nodejs';

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  const body = await readJson(req);
  if (id === null || !getProject(id)?.repo) return apiError(404, 'not_found', '저장소 프로젝트를 찾을 수 없습니다');
  if (!body || typeof body.text !== 'string' || typeof body.previous !== 'string' || typeof body.baselineCommit !== 'string') {
    return apiError(400, 'invalid_input', '합의한 규칙과 검토 기준을 확인하세요');
  }
  const text = body.text.trim();
  if (getRun(id)) return apiError(409, 'busy', '다른 작업이 실행 중입니다');
  return tx(() => {
    const plan = getMigrationPlan(id);
    if (!plan || plan.baselineCommit !== body.baselineCommit || getMigrationRules(id) !== body.previous) {
      return apiError(409, 'review_changed', '이관 기준이나 합의한 규칙이 바뀌었습니다. 다시 확인하세요');
    }
    saveMigrationRules(id, text);
    return json({ text });
  });
}
