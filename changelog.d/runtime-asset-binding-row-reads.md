---
section: Changed
commits:
  - perf(asset): reuse WebAssembly component rows during live binding scans
---
**WebAssembly asset replacements allocate less during component scans.** The runtime reuses a temporary component row for these reads while still checking current values before changing asset handles.
