import type { PartHints } from '../score/parser';

export function scanHintHeaders(hints?: PartHints): Record<string, string> {
  const count = hints?.vocalParts;
  return typeof count === 'number' && Number.isInteger(count) && count >= 1 && count <= 4
    ? { 'x-vocal-parts': String(count) }
    : {};
}
