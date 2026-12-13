// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0 (operator, 2026-10-23): locale supplies the DEFAULT communication language; configuration
// can override it, and the human's explicit task/answer always has priority. Protocol keys and code stay literal.
function canonical(value, locale=false) {
  const text=String(value??"").trim();
  if(locale&&/^(?:C|POSIX)(?:\.|$)/i.test(text))return "en";
  const tag=locale?text.split(/[.@]/)[0].replaceAll("_","-"):text;
  try { return Intl.getCanonicalLocales(tag)[0]??null; } catch { return null; }
}

export function humanLanguageIdentity(value) {
  const text=String(value??'').trim();if(!text)return null;
  const labels=[['ru',/russian|русск/iu],['en',/english|английск/iu],['es',/spanish|espa[ñn]ol|испанск/iu],['uk',/ukrainian|укра[їи]н/iu],['fr',/french|fran[çc]ais|француз/iu],['de',/german|deutsch|немец/iu],['zh',/chinese|китайск/iu]];
  const matches=labels.filter(([,pattern])=>pattern.test(text)).map(([language])=>language);
  if(matches.length)return matches.length===1?matches[0]:null;
  try {return new Intl.Locale(text).language;}catch{return null;}
}

export function resolveModelLanguage(env=process.env, locale=Intl.DateTimeFormat().resolvedOptions().locale) {
  const configured=String(env?.RECKON_LANGUAGE??"auto").trim();
  if(configured&&!/^auto$/i.test(configured)) {
    const language=canonical(configured);
    if(!language)throw new Error("RECKON_LANGUAGE must be auto or a BCP47 language tag");
    return {language,source:"config"};
  }
  for(const key of ["LC_ALL","LC_MESSAGES","LANG"]) {
    const language=canonical(env?.[key],true);
    if(language)return {language,source:"locale"};
  }
  return {language:canonical(locale,true)??"en",source:"locale"};
}

export function modelLanguageInstruction(env=process.env) {
  const {language}=resolveModelLanguage(env);
  return `[Reckon communication language]\nDefault language for human-facing questions, explanations, task-card prose and final answers: ${language}. `+
    "A language explicitly requested by the human in the task or clarification answers takes priority over this default. "+
    "Preserve that language consistently throughout the run. Keep JSON keys, enum values, tool names, code, paths, commands, quoted output and proper names unchanged. "+
    "Do not ask a language question when this default already answers it; ask only to resolve an actual conflict in the human's requirements. "+
    "This language preference changes neither permissions nor acceptance criteria and requires no extra test command.";
}

export function withModelLanguage(messages, env=process.env) {
  if(!Array.isArray(messages)||!messages.length)return messages;
  const index=messages.findIndex(m=>m.role==="system");
  const at=index>=0?index:messages.findIndex(m=>m.role==="user");
  if(at<0)return messages;
  const original=messages[at], instruction=modelLanguageInstruction(env);
  const content=typeof original.content==="string"?`${original.content}\n\n${instruction}`:
    Array.isArray(original.content)?[...original.content,{type:"text",text:instruction}]:original.content;
  return messages.map((m,i)=>i===at?{...m,content}:m);
}
