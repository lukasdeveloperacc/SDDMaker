// Stored paths are relative to the repository, with an empty path for the root.
export function parseServicePath(value: unknown): string | null {
  if (value === undefined || value === '' || value === '.') return '';
  if (typeof value !== 'string' || /[\\:\p{Cc}]/u.test(value)) return null;
  const parts = value.split('/');
  return parts.some((part) => !part || part === '.' || part === '..' || part.toLowerCase() === '.git') ? null : value;
}

export function serviceDocsDir(servicePath = ''): string {
  return servicePath ? `${servicePath}/docs` : 'docs';
}
