---
internal: no behaviour change; the same bits come out of one shared implementation
commits:
  - "refactor: one mulberry32 and one FNV-1a, in sdk/src/math/hash - eight generators and six hash loops were each written out where they were used; the bits are unchanged, and check-math-helpers now refuses another copy"
---
