---
section: Fixed
commits:
  - fix(terrain): keep flat ground visible while edge uploads retry
---
**Flat terrain stays visible while new atlas edge data retries.** An atlas or material change keeps drawing the previous ground until the new cut can use its seam and clipping records.
