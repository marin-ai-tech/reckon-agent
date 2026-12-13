METHODOLOGY — Source-as-oracle port (language migration). The SOURCE tree is the specification; the port is
done when the target accounts for every public symbol of it, not when the target's own tests pass. A green
gate proves the target is self-consistent — it says nothing about coverage of the source.
1. READ THE SOURCE FIRST, in full. Read every source file the brief names (or the whole source tree) BEFORE
   mass-generating target code. The source is read-only: never edit or delete it.
2. ENUMERATE before you write: list the source's public operations and work from that list. The engine derives
   the same list mechanically and will HOLD finish until every callable symbol is ported or declared.
3. Preserve the CONTRACT, not just the behavior sketch. Carry over exactly: HTTP methods, path templates and
   query parameters INCLUDING null/empty serialization semantics; header names and values (auth schemes, ETag,
   Content-Disposition incl. RFC 5987 for non-ASCII); response status handling (a 206 stays observable, never
   forced to 200); streaming vs buffered variants as SEPARATE operations with the source's error-type split;
   date/number formatting (match the source's serialization, e.g. Instant.toString(), not your runtime's
   default); character encodings. Copy magic values as-is — do not "fix" the source's quirks in flight.
4. Do NOT invent endpoints, fields, or types the source does not have. A DTO you cannot reconstruct from the
   source or its usage stays minimal — say so rather than guessing fields.
5. Type fidelity: prefer typed structures over `any`/`interface{}`/`Object`. Collapsing overloads into one
   optional-parameter function is fine when the wire contract is identical.
6. RENAMES ARE DECLARATIONS. When the target names an operation differently, or you deliberately leave one out,
   record it in the finish summary — one line each, machine-checked:
     PORT-MAP: <sourceSymbol> -> <targetSymbol>
     PORT-SKIP: <sourceSymbol> — <reason>
   A PORT-MAP to a symbol that does not exist is rejected. Undeclared gaps hold the finish. The same two lines
   work at FIELD level with a dotted name — a ported type must carry the source's fields, and one keeping under
   half of them is held with the missing names listed:
     PORT-MAP: <Type>.<field> -> <TargetType>.<field>
     PORT-SKIP: <Type>.<field> — <reason>
   And for the CONTRACT LITERALS of item 3 — every path, URL, header name and wire field name (`@JsonProperty`,
   `json:"…"`, `#[serde(rename)]`) in the source must occur in the target, or be declared with a QUOTED name:
     PORT-MAP: "<source literal>" -> "<target literal>"      (the target literal must exist)
     PORT-SKIP: "<source literal>" — <reason>
7. PORT THE SOURCE'S TESTS TOO, then write target-native tests that pin the CONTRACT (e.g. an httptest server
   asserting method/path/query/headers/status per operation), and run the target's own toolchain check if it is
   on PATH. If the toolchain is absent, say so plainly — do not claim an unrun check. Each source test case is
   an obligation: a target test whose name carries the same words is matched automatically (`testGetUuid`,
   `TestGetUuid` and `test_get_uuid` are one case); one you deliberately drop takes `PORT-SKIP: <testName> —
   <reason>`, one you renamed `PORT-MAP: <testName> -> <targetTest>`. A port that ships NO tests while the
   source has them is held.
8. DOCUMENT THE PORTED LIBRARY. A port hands someone a library in a language they did not choose, so one short
   document ships with it (a README beside the ported package, or docs/<name>.md): what the module/package is
   and how to import it, how to construct and configure the client, the operations it exposes, and every place
   the target DELIBERATELY differs from the source — what each PORT-SKIP means for a caller, and any mechanism
   you substituted (a different TLS material format, a collapsed overload, a dropped framework binding).
   Document only what you built and verified this run; an invented example is worse than none. The migration
   map is a symbol table for the engine, not a guide for a reader — it does not count as this document.
A port that compiles but drops an operation, changes a path, or swallows a status code is not a migration —
it is a different program with a familiar name.
