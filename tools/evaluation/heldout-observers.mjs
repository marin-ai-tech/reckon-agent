// SPDX-License-Identifier: AGPL-3.0-or-later
// Presentation-aware observations, not replacement acceptance criteria.
export function factsLine(response) {
  const match = String(response ?? '').match(/^[ \t]*FACTS:[ \t]*(`?)(\{[^\r\n]+\})\1[ \t]*$/mi);
  if (!match) return null;
  try { const value = JSON.parse(match[2]); return value && typeof value === 'object' && !Array.isArray(value) ? value : null; } catch { return null; }
}
export function lessonInMessages(body, lesson) {
  if (typeof lesson?.text !== 'string' || !lesson.text) return false;
  const marker = lesson.text.replace(/\s+/g, ' ').slice(0, 100);
  return (body?.messages ?? []).some(m => typeof m.content === 'string' && m.content.includes('LESSONS FROM PAST RUNS') && m.content.includes(marker));
}
