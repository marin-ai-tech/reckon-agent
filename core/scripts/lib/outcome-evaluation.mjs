// SPDX-License-Identifier: AGPL-3.0-or-later
import {compileVerificationPolicy} from './verification-policy.mjs';
import {checkLanguage} from './task-result-contract.mjs';
export function evaluateOutcomeCorpus(corpus) {
  if(corpus?.version!==1||!Array.isArray(corpus.cases)||corpus.cases.length<20||corpus.cases.length>50)throw Error('Invalid outcome corpus');
  const ids=new Set(),metrics={cases:0,decisions:0,mismatches:0,falseAccepts:0,falseRefusals:0,abstentions:0,unexpectedAbstentions:0},rows=[];
  for(const item of corpus.cases) {
    if(typeof item.id!=='string'||ids.has(item.id))throw Error('Duplicate outcome identity');ids.add(item.id);
    const observations=item.language?{ok:checkLanguage(item.text,item.language).ok}:compileVerificationPolicy({contract:{source:{task:item.task,answers:item.answers??[]},criteria:[]}});
    const row={id:item.id,decisions:[]};metrics.cases++;
    for(const key of item.language?['ok']:['createTests','runTests']) {
      const expected=item[key],observed=observations[key];
      if(![true,false,null].includes(expected))throw Error('Invalid outcome label');
      metrics.decisions++;if(observed===null)metrics.abstentions++;
      if(observed!==expected){metrics.mismatches++;if(observed===true&&expected===false)metrics.falseAccepts++;if(observed===false&&expected===true)metrics.falseRefusals++;if(observed===null&&expected!==null)metrics.unexpectedAbstentions++;}
      row.decisions.push({key,expected,observed});
    }
    rows.push(row);
  }
  return {version:1,scope:corpus.scope,metrics,rows,realProviderQuality:'unverified'};
}
