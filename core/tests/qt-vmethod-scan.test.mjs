// SPDX-License-Identifier: AGPL-3.0-or-later
import test from "node:test";
import assert from "node:assert/strict";

import { detectQtVirtualMethodPatch, detectAddedQtVirtualMethodPatch } from "../scripts/lib/qt-vmethod-scan.mjs";

// FEEDBACK (Cursor-port operator): `dlg.resizeEvent = _resize_event` monkey-patches a Qt virtual — a silent runtime
// no-op (PySide6 dispatches via the C++ vtable, not the Python attr). Flag the instance-attribute assignment.
test("detectQtVirtualMethodPatch: flags an instance-attr assignment of a Qt virtual (the reported bug)", () => {
  assert.deepEqual(
    detectQtVirtualMethodPatch("dlg.resizeEvent = _resize_event\n"),
    [{ method: "resizeEvent", target: "dlg", line: 1 }]
  );
  // lambda RHS, self target, a chained owner
  assert.deepEqual(detectQtVirtualMethodPatch("w.closeEvent = lambda e: e.accept()\n"), [{ method: "closeEvent", target: "w", line: 1 }]);
  assert.deepEqual(detectQtVirtualMethodPatch("self.paintEvent = self._paint\n"), [{ method: "paintEvent", target: "self", line: 1 }]);
  assert.deepEqual(detectQtVirtualMethodPatch("panel.view.keyPressEvent = handler\n"), [{ method: "keyPressEvent", target: "view", line: 1 }]);
});

test("detectQtVirtualMethodPatch: does NOT flag the correct override (a def), an equality test, or a data field", () => {
  // a proper subclass override is a `def`, not an attribute assignment
  assert.deepEqual(detectQtVirtualMethodPatch("class D(QDialog):\n    def resizeEvent(self, e):\n        super().resizeEvent(e)\n"), []);
  // equality / comparison, not assignment
  assert.deepEqual(detectQtVirtualMethodPatch("if a.closeEvent == other:\n    pass\n"), []);
  // a data field that merely shares a name (literal RHS) is not a handler override
  assert.deepEqual(detectQtVirtualMethodPatch("cfg.changeEvent = True\n"), []);
  assert.deepEqual(detectQtVirtualMethodPatch("cfg.moveEvent = 0\n"), []);
  // a name that isn't a Qt virtual
  assert.deepEqual(detectQtVirtualMethodPatch("obj.on_click = handler\n"), []);
  // inside a string/comment is not code
  assert.deepEqual(detectQtVirtualMethodPatch("x = \"dlg.resizeEvent = foo\"  # dlg.closeEvent = bar\n"), []);
  assert.deepEqual(detectQtVirtualMethodPatch(""), []);
});

test("detectAddedQtVirtualMethodPatch: only NET-added patches count (pre-existing not re-flagged; new file = all added)", () => {
  const buggy = "dlg.resizeEvent = _resize_event\n";
  assert.deepEqual(detectAddedQtVirtualMethodPatch(buggy, buggy), [], "pre-existing patch is not re-flagged");
  assert.deepEqual(detectAddedQtVirtualMethodPatch("dlg.setLayout(x)\n", buggy), [{ method: "resizeEvent", target: "dlg", line: 1 }]);
  assert.deepEqual(detectAddedQtVirtualMethodPatch(null, buggy), [{ method: "resizeEvent", target: "dlg", line: 1 }]);
  assert.deepEqual(detectAddedQtVirtualMethodPatch("", buggy), [{ method: "resizeEvent", target: "dlg", line: 1 }]);
});
