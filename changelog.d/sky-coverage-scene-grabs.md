---
section: Fixed
commits:
  - fix(render): preserve sky coverage through scene grabs
---
**The sky remains visible through translucent surfaces in more multisampled scenes.** A scene colour or depth grab now preserves sky coverage in views that also contain alpha-cutout materials, including scenes with simple glass refraction.
