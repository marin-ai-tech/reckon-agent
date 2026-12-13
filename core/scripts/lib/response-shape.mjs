// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.213: a grounded semantic pass did not prove the explicitly requested final
// single-line FACTS JSON. Compile only this unambiguous human format category.
export function responseShape(source) {
  let required=null;
  const records=[source?.task,...(source?.answers??[]).map(a=>/^(?:yes|да)$/iu.test(String(a.answer).trim())?a.question:a.answer)];
  for(const raw of records) {
    const text=String(raw??'').replace(/```[\s\S]*?```/g,' ');
    const amendments=[];
    const cancel=/(?:отмен[\p{L}]*|не\s+(?:нужна|требуется))[^.!?\n]{0,50}последн[\p{L}]*\s+строк[\p{L}]*|последн[\p{L}]*\s+строк[\p{L}]*\s+(?:больше\s+)?не\s+(?:нужна|требуется)|(?:drop|remove|do not require)\s+(?:the\s+)?(?:last|final)\s+line/giu;
    for(const m of text.matchAll(cancel))amendments.push({at:m.index,shape:null});
    const pattern=/(?:^|[.!?]\s+|\n)\s*(?:the\s+)?(?:последн[\p{L}]*\s+строк[\p{L}]*|(?:last|final)\s+line)\s*[:—-]\s*`?([A-Za-z][A-Za-z0-9_-]{0,39})\s*:\s*(?:JSON(?:[ -](?:объект[\p{L}]*|object))?)/giu;
    for(const m of text.matchAll(pattern)) {
      const tail=text.slice(m.index+m[0].length).split(/[.!?\n]/,1)[0];
      const fields=tail.match(/^\s+(?:с\s+ключами|with\s+(?:the\s+)?keys)\s+((?:`?[A-Za-z_$][\w$]{0,79}`?\s*,\s*)*`?[A-Za-z_$][\w$]{0,79}`?)(?=\s*(?:и\s+соответств|and\s+(?:their|the\s+corresponding)|$))/iu);
      const keys=fields?fields[1].split(',').map(key=>key.trim().replaceAll('`','')):[];
      amendments.push({at:m.index,shape:{prefix:m[1]+':',keys,ordered:/в\s+этом\s+порядке|in\s+this\s+order/iu.test(tail),evidence:(m[0]+tail).trim()}});
    }
    for(const amendment of amendments.sort((a,b)=>a.at-b.at))required=amendment.shape;
  }
  return required;
}
export function assessResponseShape(source,response) {
  const shape=responseShape(source);if(!shape)return null;
  const line=String(response??'').trimEnd().split(/\r?\n/).at(-1)?.trim()??'';
  let value;try{if(line.startsWith(shape.prefix))value=JSON.parse(line.slice(shape.prefix.length).trim());}catch{}
  const object=Boolean(value&&typeof value==='object'&&!Array.isArray(value));
  const actual=object?Object.keys(value):[],wanted=shape.keys;
  const fields=object&&wanted.every(key=>Object.hasOwn(value,key))&&(!shape.ordered||actual.filter(key=>wanted.includes(key)).every((key,i)=>key===wanted[i]));
  const ok=object&&fields;
  return {id:'response_format',verification:'response',deliverable:'response',origin:'human',outcome:ok?'checked':'failed',method:'source-format',
    evidence:shape.evidence,reason:ok?'the final line has the agreed prefix, one valid JSON object and any explicitly named fields/order':'the final line must be '+shape.prefix+' followed by one JSON object on that same line'+(wanted.length?'; required keys: '+wanted.join(', ')+(shape.ordered?' in the agreed order':''):'')};
}
