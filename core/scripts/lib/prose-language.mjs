// SPDX-License-Identifier: AGPL-3.0-or-later
// Audit A05: script is a mismatch signal, never language identity. Ambiguous prose needs assessment.
const RU = /^(?:это|этот|эта|эти|его|её|для|что|как|при|из|на|по|не|нет|да|так|также|или|но|мы|вы|он|она|они|был|будет|есть|чтобы|через|котор\p{L}*|систем\p{L}*|сохраня\p{L}*|настрой\p{L}*|выполня\p{L}*|задач\p{L}*|пользовател\p{L}*|проект\p{L}*|файл\p{L}*|команд\p{L}*|описыв\p{L}*|движ\p{L}*|агент\p{L}*|готов\p{L}*|ошиб\p{L}*|ответ\p{L}*|провер\p{L}*|исправл\p{L}*|прочитан\p{L}*|подтвержд\p{L}*|сравнен\p{L}*|требован\p{L}*|выполнен\p{L}*|тест\p{L}*)$/iu;
const EN = /^(?:the|this|that|these|those|is|are|was|were|be|been|and|or|but|to|of|for|with|without|from|by|in|on|at|it|its|an|as|not|no|yes|does|has|have|can|will|we|you|your|they|their|which|when|where|how|what|hello|done|thanks)$/iu;
const ES = /^(?:este|esta|estos|estas|proyecto|permite|archivos|informes|para|los|las|usuarios|una|del|con|que|es|son)$/iu;
export function proseLanguageEvidence(words, script) {
  const tokens = words.map(word => word.toLowerCase());
  if (script === 'cyrillic') {
    const cyr = tokens.filter(word => /\p{Script=Cyrillic}/u.test(word));
    const foreign = cyr.filter(word => /[іїєґў]/iu.test(word));
    if (foreign.length >= 2 && foreign.length / Math.max(1, cyr.length) >= 0.15) return { ok: false, reason: 'prose contains sustained non-Russian language markers' };
    const evidence = new Set(tokens.filter(word => RU.test(word)));
    if (evidence.size >= 2 || cyr.length === 1 && /^(?:да|нет|готово|привет|спасибо)$/iu.test(cyr[0])) return { ok: true, reason: 'Russian lexical evidence supports the requested language' };
  } else {
    const english = new Set(tokens.filter(word => EN.test(word))), spanish = new Set(tokens.filter(word => ES.test(word)));
    if (spanish.size >= 3 && english.size < 2) return { ok: false, reason: 'prose contains sustained Spanish language markers instead of English' };
    if (english.size >= 2 || tokens.length === 1 && /^(?:yes|no|done|hello|thanks)$/iu.test(tokens[0])) return { ok: true, reason: 'English lexical evidence supports the requested language' };
  }
  return { ok: null, reason: 'script alone cannot confirm the requested language; a grounded language assessment is required' };
}
