// SPDX-License-Identifier: AGPL-3.0-or-later
// FEEDBACK (Cursor-port operator — video_capture Qt session): the agent monkey-patched a Qt VIRTUAL event method on an
// instance — `dlg.resizeEvent = _resize_event` — which is a silent RUNTIME NO-OP: PySide6/PyQt dispatch these through
// the C++ vtable, NOT the Python instance attribute, so the assigned handler never fires. The repo ALREADY had a
// comment (in screenshot_manager.py) that monkey-patching a virtual doesn't work and you must subclass — but the lesson
// wasn't carried to a second file. A green unit test doesn't catch it (the window renders; the handler just never runs).
// This scanner flags an instance-attribute assignment of a known Qt virtual — the correct fix is always to subclass the
// widget and override the method. High-precision (distinctive virtual names + a callable RHS); advisory, FP-biased.

import { stripCommentsAndStrings } from "./code-text.mjs";

// The Qt virtual event handlers that are commonly (and wrongly) monkey-patched. All are dispatched via the C++ vtable,
// so an instance-attribute assignment silently never runs. Distinctive names (all end in `Event`) → low false-positive.
const QT_VIRTUALS = new Set([
  "closeEvent", "resizeEvent", "paintEvent", "moveEvent", "showEvent", "hideEvent", "changeEvent",
  "keyPressEvent", "keyReleaseEvent", "wheelEvent", "contextMenuEvent",
  "mousePressEvent", "mouseReleaseEvent", "mouseMoveEvent", "mouseDoubleClickEvent",
  "focusInEvent", "focusOutEvent", "enterEvent", "leaveEvent",
  "dragEnterEvent", "dragMoveEvent", "dragLeaveEvent", "dropEvent"
]);

// `<target>.<method> = <rhs>` — an attribute assignment (not `==`, not a `def`, not a type annotation). Capture the
// immediate owner and the method so a chained `a.b.closeEvent =` reports `b`.
const ASSIGN_RE = /([A-Za-z_]\w*)\.([A-Za-z_]\w*)\s*=\s*(?!=)(.+)$/;

// A RHS that is a plain data literal (number / string / bool / None) is a field named like an event, NOT a handler
// override — skip it. Anything else (a name, attribute, lambda, partial(...)) is treated as a callable → flag.
function isDataLiteral(rhs) {
  const r = String(rhs).trim();
  return /^-?\d/.test(r) || /^['"]/.test(r) || /^(?:True|False|None)\b/.test(r);
}

// Every instance-attribute assignment of a Qt virtual method in `text`. Returns [{ method, target, line }] (1-based).
export function detectQtVirtualMethodPatch(text) {
  // stripCommentsAndStrings blanks strings + JS comments; string bodies are gone, so a remaining `#` is a real Python
  // comment (this scanner targets PySide6/PyQt) — cut it so a `# dlg.closeEvent = bar` note isn't read as code.
  const lines = stripCommentsAndStrings(String(text ?? "")).split(/\r?\n/).map((l) => l.replace(/#.*$/, ""));
  const out = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(ASSIGN_RE);
    if (!m) continue;
    const [, target, method, rhs] = m;
    if (!QT_VIRTUALS.has(method)) continue;
    if (isDataLiteral(rhs)) continue;       // a data field named like an event, not a handler override
    out.push({ method, target, line: i + 1 });
  }
  return out;
}

// Qt monkey-patches NET-ADDED this run (keyed by target.method): a patch present now but not in `before`. A brand-new
// file (`before` null/"") counts all of its patches as added.
export function detectAddedQtVirtualMethodPatch(before, after) {
  const had = new Set(detectQtVirtualMethodPatch(before ?? "").map((r) => `${r.target}.${r.method}`));
  return detectQtVirtualMethodPatch(after ?? "").filter((r) => !had.has(`${r.target}.${r.method}`));
}
