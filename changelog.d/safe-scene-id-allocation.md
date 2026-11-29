---
section: Fixed
commits:
  - fix(scene): allocate safe IDs when imported scenes reach the integer limit
  - fix(editor): share safe scene ID allocation with the runtime
---
**Scenes with very large entity IDs can still add and expand prefabs.** The editor and runtime look for a free positive ID when they reach the safe integer limit, preserving existing entity IDs and references to missing targets.
