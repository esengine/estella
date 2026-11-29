---
section: Changed
commits:
  - perf(editor): validate shared prefab sources once per Play snapshot
---
**Play prepares scenes with repeated prefab instances faster.** The editor checks each linked prefab source once and applies the result to all its instances.
