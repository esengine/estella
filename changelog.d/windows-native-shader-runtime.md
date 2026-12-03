---
section: Fixed
commits:
  - fix(build): reuse SDL and stage Windows native runtime libraries
---
**Repeat Windows native builds reuse SDL and leave a runnable host.** The build recognizes the SDL package installed by MSVC and places the Windows SDK's Direct3D compiler DLL beside the executable, including builds run with `--no-template`.
