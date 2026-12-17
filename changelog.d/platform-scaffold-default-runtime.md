---
section: Fixed
commits:
  - "fix(export): a new mini-game platform's packaging file says its default engine build is the family's mini-game runtime"
---
**A new mini-game platform's packaging file names the right default engine build.** The commented-out `wasmDir` line in the file Estella writes for a new platform said the default is the editor's web runtime; the default is the family's mini-game runtime, which is what the line now says.
