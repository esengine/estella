---
section: Changed
commits:
  - perf(editor): render mid-sized dropdowns in visible pages
  - perf(editor): ship faster dropdown opening
---
**Editor dropdowns with hundreds of options open faster.** The list renders options near the visible area and keeps offscreen entries reachable through scrolling and keyboard navigation.
