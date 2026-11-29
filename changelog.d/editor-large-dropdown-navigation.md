---
section: Changed
commits:
  - perf(editor): reuse the selected index in large dropdowns
---
**Large editor dropdowns do less work during keyboard navigation.** Moving focus through a long list such as the Animator’s live entity picker reuses the current selection lookup.
