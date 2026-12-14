---
section: Added
commits:
  - feat(gameplay): let panels block character and camera input
---
**Panels can take control of input while the game keeps running.** Use `setControllerInputBlocked` to suspend first-person and third-person input while keeping raw events available to the panel. Custom controls can follow the same rule with `isControllerInputBlocked`.
