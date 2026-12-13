---
section: Fixed
commits:
  - "fix(gameplay): a character whose model faces +Z walks facing the way it goes - ThirdPersonController and Hunter read which way the model faces from where its toe bones point, so a glTF model or one the modeling tools made no longer walks backwards"
---
**A character whose model faces +Z no longer walks backwards.** `ThirdPersonController` and `Hunter` turned the entity's -Z the way it went, but a glTF model, and every person the modeling tools make, faces +Z, so it walked toward the camera with its back to where it was going. They now read which way the model faces from its toe bones, which stand in front of the ankles on any rig, and turn it by its face. A model that already faces -Z, or one turned 180° in a child to make up for it, turns as before.
