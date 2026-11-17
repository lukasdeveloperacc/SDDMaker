import { getProject } from '@/server/db';
import { apiError, json, parseId, readJson } from '@/server/http';
import { batchBusy } from '@/server/runtime';
import { importLive } from '@/server/live';

export const runtime = 'nodejs';

// live 후보를 프로젝트에 저장한다. body.path가 있으면 그 화면만.
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (id === null || !getProject(id)) return apiError(404, 'not_found', '프로젝트를 찾을 수 없습니다');
  if (batchBusy(id)) return apiError(409, 'busy', '전체 초안 작업이 실행 중입니다');
  const body = await readJson(req);
  if (body === null || (body.path !== undefined && typeof body.path !== 'string')) return apiError(400, 'invalid_input', '요청 본문이 올바르지 않습니다');
  return json(importLive(id, body.path as string | undefined));
}
