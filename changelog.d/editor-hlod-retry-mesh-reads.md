---
section: Fixed
commits:
  - fix(editor): retry HLOD mesh reads and keep partial proxies unbuilt
---
**HLOD retries unavailable meshes on the next scan or build.** A preview that omits unreadable geometry stays unbuilt, so the editor shows a complete build only after all source meshes can be read.
