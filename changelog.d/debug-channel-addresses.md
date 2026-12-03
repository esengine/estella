---
section: Fixed
commits:
  - "fix(debug-channel): a development build dials every address the editor gave it"
  - "fix(editor): hand development builds and phone previews the network a phone shares, not the first card"
---
**A development build finds the editor on a computer with a virtual network adapter.** The frame debugger connection used to point a build at the computer's first network card, which on Windows with Hyper-V, WSL or Docker is often a virtual switch a phone cannot reach, so the device never showed up in the profiler. The editor now ranks real cards before virtual ones and hands the build a few addresses plus `127.0.0.1`; the build dials them all at once and keeps the first that answers, so a phone on the same Wi-Fi connects, and one on USB connects after `adb reverse` for the port. The build result says which addresses the build dials. The phone preview's automatic network choice skips virtual switches the same way.
