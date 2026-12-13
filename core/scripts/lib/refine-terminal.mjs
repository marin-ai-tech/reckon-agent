// SPDX-License-Identifier: AGPL-3.0-or-later
// v3.194.0 (ENG-12): terminal UI is a bounded client of the same refinement service. Nothing starts on an
// assumption, EOF or a blocked card; the caller dispatches only the returned, explicitly confirmed ready result.
export function refinedWritePermission(options, result) {
  const write = result?.flags?.write === true;
  if (options["read-only"] && write) throw new Error("Refined card conflicts with --read-only; no task started");
  return write; // The confirmed read-only card narrows an earlier optional CLI --write grant.
}

export async function refineInTerminal({ task, compute, ask, show, interactive }) {
  if(!interactive)throw new Error("Refinement requires an interactive terminal");
  let result=await compute(null);
  if(result.status==="questions") {
    const answers=[];
    for(const q of result.questions??[]) {
      const response=await ask(`${q.question}${q.options?.length?` [${q.options.map(o=>o.label??o.value??o).join(" | ")}]`:""}\n> `);
      if(typeof response!=="string"||!response.trim())return null;
      answers.push({question:q.question,answer:response.trim()});
    }
    result=await compute(answers);
  }
  show(result);
  if(result.status!=="ready"||(result.findings??[]).some(f=>f.severity==="blocking"))return null;
  const authority=result.flags?.write===true?"write enabled":"read-only";
  const answer=await ask(`Run (${authority})? Type Run to start; anything else cancels.\n> `);
  return answer?.trim()==="Run"?result:null;
}
