# Port with the map

1. Work down the enumerated list. For each operation, port the CONTRACT as-is: copy magic values, null/empty
   query serialization, header names, status handling. Do not "fix" the source's quirks in flight.
2. Do not invent endpoints, fields, or types the source does not have. A DTO you cannot reconstruct stays
   minimal — say so.
3. Renames are declarations, one line each in the finish summary:
   PORT-MAP: <sourceSymbol> -> <targetSymbol>     (the target must exist — the engine checks)
   PORT-SKIP: <sourceSymbol> — <reason>           (a deliberate omission, with the reason on record)
4. The engine reconciles the map against the target tree at finish and refuses DONE while a public symbol is
   neither ported nor declared. The map is persisted to .reckon/migration-map.json and survives --resume.
