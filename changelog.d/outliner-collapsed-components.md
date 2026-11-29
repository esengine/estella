---
section: Changed
commits:
  - perf(editor): defer component rows until entities expand
---
**Large scene hierarchies refresh faster.** The Outliner checks whether collapsed entities can expand and builds their component rows when opened.
