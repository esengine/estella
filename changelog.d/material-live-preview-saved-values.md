---
section: Fixed
commits:
  - fix(material): match live preview uniforms to saved materials
---
**Material previews match saved colors and shader defaults.** The editor reads stored color values the same way the runtime does, including RGBA values written as four-component vectors. Clearing a parameter in the preview restores the shader default or the inherited value.
