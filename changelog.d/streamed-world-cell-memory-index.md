---
section: Changed
commits:
  - perf(streaming): look up remembered entities by cell
---
**Large streamed cells restore remembered state faster.** A cell looks up only its own saved entries. The runtime also stores a single cell name directly for entity IDs that occur in only one cell.
