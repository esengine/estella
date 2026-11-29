---
section: Fixed
commits:
  - fix(outliner): respect input composition during keyboard navigation
---
**Input method composition preserves the Outliner selection.** Keyboard type-to-jump scans the visible rows in place, reducing the work for each keystroke in large scenes.
