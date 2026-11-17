import { getProject } from '@/server/db';
import { apiError, json, parseId } from '@/server/http';
import { liveCandidate } from '@/server/live';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// 화면 하나의 live 후보 (없으면 candidate: null).
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const id = parseId((await ctx.params).id);
  if (id === null || !getProject(id)) return apiError(404, 'not_found', '프로젝트를 찾을 수 없습니다');
  const path = new URL(req.url).searchParams.get('path') ?? '';
  if (!/^screens\/[^/]+\.html$/.test(path)) return apiError(400, 'invalid_input', '화면 경로가 올바르지 않습니다');
  return json({ candidate: liveCandidate(id, path) });
}
