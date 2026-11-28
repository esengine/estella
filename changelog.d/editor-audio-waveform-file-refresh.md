---
section: Fixed
commits:
  - fix(editor): refresh audio previews when their source changes
---
**Audio previews follow the current clip on disk.** The asset inspector and Sound Event rows refresh when their clip is replaced and reuse cached waveforms after unrelated saves.
