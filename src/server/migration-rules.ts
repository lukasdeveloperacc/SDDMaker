import { getDb } from './db';
import { emitProject } from './events';

export function getMigrationRules(projectId: number): string {
  const row = getDb().prepare('SELECT text FROM migration_rule_proposals WHERE project_id=?').get(projectId) as { text: string } | undefined;
  return row?.text ?? '';
}

export function saveMigrationRules(projectId: number, text: string): void {
  getDb().prepare('INSERT INTO migration_rule_proposals(project_id, text) VALUES (?, ?) ON CONFLICT(project_id) DO UPDATE SET text=excluded.text').run(projectId, text);
  emitProject(projectId);
}

// 원래 파일의 BOM, 줄 끝, 마지막 줄까지 보존하고 사용자가 합의한 규칙만 덧붙인다.
export function appendMigrationRules(original: string, proposal = ''): string {
  if (!proposal.trim()) return original;
  const newline = original.includes('\r\n') ? '\r\n' : '\n';
  return original + (original.endsWith('\n') ? newline : newline.repeat(2)) +
    '## 프로젝트에서 합의한 문서 규칙' + newline.repeat(2) + proposal.trim().replace(/\r?\n/g, newline) + newline;
}
