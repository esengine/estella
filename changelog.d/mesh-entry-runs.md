---
section: Changed
commits:
  - perf(render): build mesh draw runs while writing instance entries
---
**Frames with many transparent meshes spend less CPU time preparing draws.** The renderer counts instance entries during batching and groups compatible draws as it writes those entries, avoiding extra passes over the sorted draw list.
