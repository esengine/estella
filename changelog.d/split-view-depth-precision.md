---
section: Fixed
commits:
  - fix(camera): use the core depth policy for independent views
---
**Split-screen cameras retain distant geometry with post-processing disabled.** The SDK and renderer now use the same threshold when enabling precise depth for an independently cleared perspective view.
