---
section: Added
commits:
  - feat(gameplay): share panel drag capture with custom camera actions
---
**Custom camera actions can respect panel input.** Use `isControllerMouseButtonDown` each frame to keep a press that began on a panel from triggering a held action such as zoom after the panel closes.
