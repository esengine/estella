---
section: Fixed
commits:
  - fix(editor): isolate file monitoring across project switches
---
**Switching projects keeps file change notifications with the right project.** Pending scans from a closed project are discarded, and finishing a write there cannot suppress refreshes in the project that just opened.
