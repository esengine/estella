---
section: Fixed
commits:
  - fix(export): remove retired mini-game engine subpackage files
---
**Re-exporting a mini-game removes retired engine files.** Changing engine compression or moving the engine back to the main package clears the previous export's obsolete engine binaries and scripts, so they no longer inflate the upload.
