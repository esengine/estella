---
section: Fixed
commits:
  - fix(build): configure native dependencies without cmake --fresh
---
**Building the Android runtime template from a fresh dependency checkout works again.** The Android SDK's CMake 3.22
refused the `--fresh` flag the dependency build passed; it now clears the old configuration itself.
