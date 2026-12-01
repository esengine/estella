---
section: Fixed
commits:
  - fix(native): build threaded rendering with MSVC
---
**Windows native rendering builds with MSVC again.** The render-thread bindings compile with MSVC, and the native headless renderer links the same Direct3D dependencies as the game runtime.
