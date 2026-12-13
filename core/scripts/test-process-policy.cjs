// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.195.0 (field): console windows flashed even for Node's own test-file workers.
// Canonical/targeted tests preload this before node:test captures child_process.spawn.
// It changes visibility only, inside test processes; engine argv and shell intent stay literal.
const native = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

function hiddenLaunchers(implementation = native, observe = () => {}) {
  const originals = Object.fromEntries(['spawn','spawnSync','execFileSync','execFile','exec','execSync','fork'].filter(name=>typeof implementation[name]==='function').map(name => [name,implementation[name]]));
  const wrap = name => (...argv) => {
    const index = Array.isArray(argv[1]) ? 2 : 1;
    if(typeof argv[index]==='function')argv.splice(index,0,{});
    argv[index] = { ...argv[index], windowsHide: true };
    const completed=observe(name);
    let result;
    try {result=originals[name](...argv);}catch(error){completed?.();throw error;}
    if(result?.once)result.once('close',()=>completed?.());else completed?.();
    return result;
  };
  return Object.fromEntries(Object.keys(originals).map(name=>[name,wrap(name)]));
}

// Safety ceilings, not claimed performance baselines. Measures preloaded Node APIs only (not OS-global children).
function resourceObserver({maxLaunches=4096,maxActive=128,maxRssKiB=2*1024*1024,maxCpuMicros=3600000000}={}) {
  const state={launches:0,active:0,peakActive:0,apis:{},violations:0};
  const observe=name=>{
    const usage=process.resourceUsage();
    if(state.launches>=maxLaunches||state.active>=maxActive||usage.maxRSS>maxRssKiB||usage.userCPUTime+usage.systemCPUTime>maxCpuMicros){state.violations++;throw Error('Test process resource safety ceiling exceeded');}
    state.launches++;state.active++;state.peakActive=Math.max(state.peakActive,state.active);state.apis[name]=(state.apis[name]??0)+1;
    let closed=false;return ()=>{if(!closed){closed=true;state.active--;}};
  };
  return {observe,snapshot:()=>{const usage=process.resourceUsage();return {...state,violations:state.violations+Number(usage.maxRSS>maxRssKiB||usage.userCPUTime+usage.systemCPUTime>maxCpuMicros),apis:{...state.apis},...usage,scope:'preloaded-node-api-observations',limits:{maxLaunches,maxActive,maxRssKiB,maxCpuMicros}};}};
}
let resources;
if(process.env.TEST_RESOURCE_DIR) {
  const fs=require('node:fs'),path=require('node:path'),dir=path.resolve(process.env.TEST_RESOURCE_DIR);
  if(!fs.lstatSync(dir).isDirectory()||fs.realpathSync(dir)!==dir)throw Error('Unsafe test resource directory');
  resources=resourceObserver();
  const token=require('node:crypto').randomBytes(8).toString('hex');
  process.once('exit',()=>{fs.writeFileSync(path.join(dir,process.pid+'-'+token+'.json'),JSON.stringify({pid:process.pid,file:process.argv[1]??null,...resources.snapshot()}),{flag:'wx'});});
}
if (process.platform === 'win32' || resources) {
  Object.assign(native, hiddenLaunchers(native,resources?.observe));
  syncBuiltinESMExports();
}
module.exports = { hiddenLaunchers,resourceObserver };
