---
section: Changed
commits:
  - "perf(sdk): systems with nothing to do skip the frame - text layout, particles, trails, spring bones, probe capture, text input, rect anchors, scroll adoption, inline images, breakables, event bindings and sprite animators run only while an entity has their component, the late UI layout only with a UI node, and tweens only once something has been tweened"
---
**A game pays less each frame for features it does not use.** About twenty systems ran every frame whether or not anything
in the scene needed them: text layout, particles, trails, spring bones, probe capture, text input, rect anchors, scroll
containers, inline images, breakables, event bindings, sprite animators, the UI layout and tweens. They now run only while
something in the scene uses them. In a 2D scene of 4,096 sprites over a tilemap, measured with the CPU slowed five times
as a phone would be, a frame took about 1 ms less.
