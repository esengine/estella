---
section: Changed
commits:
  - perf(editor): reuse entity lookups and inspector labels during diagnostics
---
**Open Project Health faster in large scenes.** Editor queries use the existing scene index to find entities and reuse formatted inspector labels while checking each component.
