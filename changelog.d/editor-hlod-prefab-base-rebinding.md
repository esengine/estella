---
section: Fixed
commits:
  - fix(editor): expire HLOD proxies when a prefab dependency changes path
---
**HLOD notices when a prefab variant's base UUID resolves to another file.** The affected proxies are marked out of date. Clusters that directly use an unchanged destination prefab keep their built status.
