---
section: Fixed
commits:
  - fix(render): keep exact output dimensions after temporal upscaling
---
**Post-processing keeps the full viewport after temporal upscaling.** The render chain now uses the upscaled width and height independently, which prevents narrow and odd-sized views from shifting or leaving blank rows after effects such as sharpening.
