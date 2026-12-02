import { BASE_DOCS, BASELINE_DOC, NAME_RE } from './contract';

export interface MigrationEntry {
  id: string;
  kind: 'document' | 'code';
  sourcePath: string;
  heading: string;
  startLine: number;
  endLine: number;
  originalText: string | null;
  targetPath: string | null;
  evidence: string[];
  evidenceDetails?: { path: string; line: number; text: string }[];
  issue: string | null;
  omissionReason: string | null;
  decision: string | null;
}

export interface MigrationPlan {
  baselineCommit: string;
  complete?: boolean;
  entries: MigrationEntry[];
}

export function isMigrationTarget(path: unknown): path is string {
  if (typeof path !== 'string') return false;
  if ([...BASE_DOCS, BASELINE_DOC, '2-DESIGN.md'].some((p) => p === path)) return true;
  const match = /^(?:requirements\/([^/]+)\.md|screens\/([^/]+)\.html)$/.exec(path);
  const name = match?.[1] ?? match?.[2];
  return !!name && name !== 'agents' && name !== 'claude' && NAME_RE.test(name);
}
