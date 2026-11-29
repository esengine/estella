---
section: Changed
commits:
  - perf(editor): index changed paths for preview cache refresh
---
**Large asset changes spend less time checking which previews need a refresh.** The editor indexes a batch of changed paths once per preview cache, reducing work for mesh thumbnails and cached audio waveforms during bulk imports.
