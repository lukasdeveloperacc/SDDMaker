import { apiError, json, parseId, readJson } from '@/server/http';
import { getMigrationPlan } from '@/server/migration';
import { migrationAuditView, resolveAudit } from '@/server/migration-audit';
import { getRun } from '@/server/runtime';

export const runtime = 'nodejs';

export async function PUT(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (id === null) return apiError(404, 'not_found', '프로젝트를 찾을 수 없습니다');
  const body = await readJson(req);
  if (!body || typeof body.id !== 'string' || typeof body.token !== 'string'
    || typeof body.resolution !== 'string' || body.resolution.length > 2000) {
    return apiError(400, 'invalid_input', '검토 항목과 판단 근거를 확인하세요 (최대 2000자).');
  }
  const plan = getMigrationPlan(id);
  if (!plan) return apiError(404, 'not_found', '이관 검토 기록을 찾을 수 없습니다.');
  if (getRun(id)) return apiError(409, 'busy', '실행을 마친 뒤 검토 결과를 저장하세요.');
  const result = resolveAudit(id, plan, body.id, body.token, body.resolution);
  if (result === 'not_found') return apiError(404, result, '검토 항목을 찾을 수 없습니다.');
  if (result === 'review_changed') return apiError(409, result, '초안이나 검토 결과가 변경되었습니다. 다시 확인하세요.');
  if (result === 'invalid_state') return apiError(409, result, '현재 상태에서는 판단 근거를 저장할 수 없습니다.');
  return json({ audit: migrationAuditView(id, plan) });
}
