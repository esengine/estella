---
section: Fixed
commits:
  - fix(editor): isolate asset thumbnails across project switches
---
**Switching projects clears thumbnails from the previous project.** The content browser waits for the new asset index, then generates pictures for the new project even when both projects use the same relative paths.
