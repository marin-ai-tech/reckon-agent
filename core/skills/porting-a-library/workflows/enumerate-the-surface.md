# Enumerate the surface

1. Read every source file the brief names, IN FULL, before writing any target code. The source is read-only.
2. List the public operations: for each, note the name, the wire contract it carries (method + path + query +
   headers + status handling), and whether it is a streaming or buffered variant — those are SEPARATE rows.
3. Overloads collapse into one row when their wire contract is identical; otherwise they are separate rows.
4. Record the list with update_plan so the edit phase works down it instead of rediscovering it.
