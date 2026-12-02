---
section: Changed
commits:
  - perf(render): reuse instance selection for an unchanged scene view
---
**Large mesh instance groups reuse their visibility selection when the view and its inputs stay the same.** Camera changes, instance edits, and distance or detail settings still select the appropriate instances.
