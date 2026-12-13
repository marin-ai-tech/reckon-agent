PATCH-ONLY RUN — existing files may be changed ONLY through surgical edits:
1. Use edit_file / edit_range (or apply_patch for a genuinely multi-hunk change) on any file that already exists.
2. write_file is reserved for CREATING new files; a full rewrite of an existing file will be refused by the tool.
3. If a change seems to demand regenerating a whole file, stop and make the smallest sequence of surgical edits
   that achieves it instead — preserving every line you did not deliberately change.
