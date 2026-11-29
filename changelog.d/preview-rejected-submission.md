---
section: Fixed
commits:
  - fix(render): report failed preview submissions before readback
---
**A rejected preview request no longer returns an earlier picture.** The engine reports whether it submitted a readback, so a missing mesh or failed offscreen target leaves the preview empty and later draws can still succeed.
