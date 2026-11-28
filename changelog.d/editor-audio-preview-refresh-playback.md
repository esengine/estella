---
section: Fixed
commits:
  - fix(editor): keep audio playing through general asset refreshes
---
**Refreshing the asset browser keeps an audio preview playing.** The waveform refreshes while the current listen continues. The next playback from the start reads the latest file, and a file change reported for the current clip reloads it immediately.
