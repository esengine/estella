---
section: Fixed
commits:
  - fix(texture): retry unavailable Basis transcoders
---
**KTX2 textures can load after a temporary Basis download failure.** A later load can retry the download, and concurrent requests still share one transcoder acquisition.
