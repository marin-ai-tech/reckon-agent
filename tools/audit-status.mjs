// SPDX-License-Identifier: AGPL-3.0-or-later
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
export function checkAuditRegistry(value,{exists=rel=>fs.existsSync(path.join(root,rel))}={}) {
  const errors=[],ids=new Set();
  if(value?.version!==1||!Array.isArray(value.findings)||value.findings.length!==14)return ['registry requires exactly 14 findings'];
  if(!['pending','verified'].includes(value.release?.status))errors.push('invalid release status');
  if(value.release?.status==='verified'&&!exists(value.release.proof))errors.push('verified release lacks proof');
  for(const row of value.findings) {
    if(!/^A(?:0[1-9]|1[0-4])$/.test(row.id)||ids.has(row.id))errors.push('invalid/duplicate finding');ids.add(row.id);
    if(!['implemented','pending'].includes(row.implementation)||!['pending','targeted','canonical'].includes(row.automated)||!['unverified','verified'].includes(row.field))errors.push('invalid status: '+row.id);
    if(!Array.isArray(row.tests)||!row.tests.length||row.tests.some(file=>!/^core\/tests\/[A-Za-z0-9._-]+\.test\.mjs$/.test(file)||!exists(file)))errors.push('missing checks: '+row.id);
    if(row.automated==='canonical'&&value.release?.status!=='verified')errors.push('canonical claim before verified release: '+row.id);
    if(row.field==='verified'&&(!row.fieldEvidence||!exists(row.fieldEvidence)))errors.push('field claim lacks separate evidence: '+row.id);
    if(typeof row.limits!=='string'||!row.limits.trim())errors.push('missing scope: '+row.id);
  }
  return errors;
}
export function auditSummary(value) {
  return '# Current agent audit status\n\nGenerated from `docs/audit-status.json` by `node tools/audit-status.mjs --write-summary`. Historical audit and backlog entries are evidence, not current status.\n\nRelease '+value.release.version+': **'+value.release.status+'**. External QA NOT RUN.\n\n| Finding | Implementation | Automated | Field | Scope |\n| --- | --- | --- | --- | --- |\n'+value.findings.map(row=>`| ${row.id} ${row.title} | ${row.implementation} | ${row.automated} | ${row.field} | ${row.limits} |`).join('\n')+'\n';
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href) {
  const value=JSON.parse(fs.readFileSync(path.join(root,'docs/audit-status.json'),'utf8')),errors=checkAuditRegistry(value);
  if(errors.length){process.stderr.write(errors.join('\n')+'\n');process.exitCode=1;}
  else {if(process.argv.includes('--write-summary'))fs.writeFileSync(path.join(root,'docs/AUDIT-STATUS.md'),auditSummary(value));process.stdout.write('AUDIT REGISTRY GREEN: 14 findings; implementation, automated and field evidence separated\n');}
}
