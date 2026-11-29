---
section: Changed
commits:
  - perf(render): reuse shared ancestor transforms during composite scans
---
**Composite batching scans nested models faster.** Parts under the same group reuse its transform during a scan, so large groups of static parts need fewer transform reads. Moving or reparenting a group updates its parts on the next scan.
