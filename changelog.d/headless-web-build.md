---
section: Fixed
commits:
  - fix(render): detect stale Web binaries during headless checks without a build manifest
---
**Headless rendering checks now detect stale Web builds even when the build manifest is missing or unreadable.** The render host preserves the binary's timestamp so rebuilding the test page alone cannot make an old engine look current.
