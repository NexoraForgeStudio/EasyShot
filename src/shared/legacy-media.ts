// Version 29 projects store attribution next to embedded media. Keep it on
// round trips without requesting, opening or rendering any external URL.
export interface LegacyCredit {
  provider: string; kind: 'image' | 'video' | 'music'; id: string; title: string;
  author: string; sourceUrl: string; license: string; licenseUrl: string; contentId?: string;
}

export function legacyCredit(value: unknown, kind: LegacyCredit['kind']): { stock?: LegacyCredit } {
  if (value === undefined) return {};
  const fields = ['provider', 'kind', 'id', 'title', 'author', 'sourceUrl', 'license', 'licenseUrl'];
  const invalid = () => new Error('Invalid archived media credit');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
  const data = value as Record<string, unknown>;
  if (data.kind !== kind || Object.keys(data).some(key => !fields.includes(key) && key !== 'contentId')) throw invalid();
  if (data.contentId !== undefined) fields.push('contentId');
  for (const key of fields) {
    const field = data[key];
    if (typeof field !== 'string' || field.length > 2048) throw invalid();
  }
  return { stock: { ...data } as unknown as LegacyCredit };
}
