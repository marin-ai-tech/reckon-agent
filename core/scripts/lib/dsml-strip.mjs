// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK BA2: a tool call the model emitted in its native DSML markup may not have been recovered (a novel
// framing) and would otherwise leak its raw DSML invoke tags into the user-facing summary.
//
// This was fixed twice, from one report, in two files: `agent.mjs :: stripToolCallMarkup` stripped at the source
// and `render.mjs :: stripDsmlLeak` stripped again as a display backstop. The two implementations — the pattern,
// all three replace steps, the empty/non-string handling — were byte-identical, and nothing tied them together.
// A backstop kept in sync BY HAND with the thing it backstops is not a backstop: the next novel framing gets
// added to one copy, and the other silently stops catching what it was written to catch.
//
// One implementation, two call sites. The layering is preserved — the agent loop still strips at the source and
// render still strips whatever reached it unstripped.

const DSML_INVOKE_BLOCK_RE = /(?:<\s*)?(?:｜+\s*DSML\s*｜+)?\s*[／/]?\s*invoke\b[^>]*>[\s\S]*?(?:(?:<\s*[／/]|(?:｜+\s*DSML\s*｜+)\s*[／/])\s*(?:｜+\s*DSML\s*｜+)?\s*invoke\s*>|$)/gi;
export function stripToolCallMarkup(content) {
  if (typeof content !== "string" || !content) {
    return typeof content === "string" ? content : "";
  }
  let out = content.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "");
  out = out.replace(DSML_INVOKE_BLOCK_RE, "");
  // Any stray DSML sentinel tokens left over (an unbalanced/partial leak) — remove the framing.
  out = out.replace(/<?\s*[／/]?\s*｜+\s*DSML\s*｜+[^>]*>?/gi, "");
  return out.trim();
}
