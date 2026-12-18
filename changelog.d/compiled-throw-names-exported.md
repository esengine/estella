---
section: Fixed
commits:
  - "fix(aot): an exported game's compiled systems name the field a TypeError was thrown for"
---
**An exported game's compiled systems name the field in the TypeError they throw.** The export left the field names out of the manifest it writes beside the compiled module, so in a packaged game a compiled system's `Cannot read properties of undefined` error named the field `#0` instead of, say, `at`. The message is now the one the interpreted system gives.
