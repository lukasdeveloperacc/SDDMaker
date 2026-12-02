export type AuditStatus = 'covered' | 'missing' | 'conflict' | 'unverified' | 'stale';

export interface AuditEntry {
  id: string;
  targetPath: string | null;
  token: string;
  status: AuditStatus;
  reason: string;
  quote: string | null;
  resolution: string | null;
}

export interface MigrationAudit { entries: AuditEntry[]; incomplete?: boolean }

export function auditBlockers(audit: MigrationAudit | null, targetPath?: string): string[] {
  if (audit?.incomplete) return ['원문 분석 미완료'];
  return audit?.entries
    .filter(row => (!targetPath || row.targetPath === targetPath) && row.status !== 'covered' && !row.resolution)
    .map(row => row.id) ?? [];
}

export function batchAuditBlockers(audit: MigrationAudit | null, paths: string[]): string[] {
  if (!audit || audit.incomplete) return auditBlockers(audit);
  const active = new Set(paths);
  return auditBlockers({ entries: audit.entries.filter(row => !row.targetPath || active.has(row.targetPath)) });
}
