---
section: Changed
commits:
  - perf(world): expose shared far proxy surface scans
  - perf(editor): reuse prefab snapshots for HLOD previews
---
**The HLOD panel reuses prefab data across cells.** Refreshing the panel reads repeated prefab variants and bases once per pass. Changes to an inherited or nested prefab still mark each affected proxy as out of date.
