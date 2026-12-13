// SPDX-License-Identifier: AGPL-3.0-or-later
// Scripted-provider success reply for integrations whose subject is not source mapping.
// The dedicated requirement tests exercise omitted/malformed/incompatible mappings independently.
// Parse the wire protocol, not the implementation's source splitter, so a missing prompt fails loudly.
export function consistentFixture(input) {
  let prompt=input;
  if(typeof input==='object')prompt=input.messages?.[0]?.content;
  else if(typeof input==='string'&&input.trim().startsWith('{'))prompt=JSON.parse(input).messages?.[0]?.content;
  const line=String(prompt).split('\n').find(line=>line.startsWith('HUMAN REQUIREMENT UNITS JSON: '));
  if(!line)throw Error('Fixture received no human requirement units');
  const units=JSON.parse(line.slice('HUMAN REQUIREMENT UNITS JSON: '.length));
  const criteria=String(prompt).split('\n').filter(line=>line.startsWith('{')).map(line=>{try{return JSON.parse(line);}catch{return null;}}).filter(row=>row?.id&&row?.verification).map(row=>row.id);
  if(!criteria.length)throw Error('Fixture received no agreed criteria');
  return {compatible:true,conflicts:[],coverage:units.map(unit=>({id:unit.id,sha256:unit.sha256,criteria,reason:'The scripted judge accepts these fixture requirements against the listed acceptance criteria.'}))};
}
