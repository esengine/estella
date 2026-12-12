---
section: Fixed
commits:
  - fix(editor): keep terrain layer creation tied to its scene
---
**New terrain layer info stays tied to its original scene.** Switching scenes during file creation no longer applies the new asset to a same-named layer in the other scene. The blend selector also uses the standard inspector field.
