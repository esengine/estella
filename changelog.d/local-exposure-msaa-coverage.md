---
section: Fixed
commits:
  - fix(render): preserve antialiased coverage in local exposure
---
**Local Exposure keeps antialiased edges from becoming too bright.** It meters the surface colour before coverage where the renderer supplies resolved coverage, then retains the original edge coverage in the output.
