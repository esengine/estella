---
section: Added
commits:
  - "feat(modeling): portrait takes realism, moving the drawn face toward a person's - eyes near the middle of the head, a smaller iris, longer nose and chin, brow ridge, cheekbones, a receding forehead and natural lips"
  - "feat(model): the model tool tells of portrait's realism, which moves the drawn face toward a person's"
---
**A portrait head can be semi-realistic.** `portrait` takes `realism` (0..1). At 1 the eyes sit near the middle of the
head instead of low in it, with a smaller iris (hazel brown unless `irisColor` is given) in a narrower eye; the nose and
chin are longer, the forehead leans back from a brow ridge, the face has cheekbones and a rounder chin, and the blush,
eye shadow and red lips of the drawing become natural tones. Every other control still applies on top, and `0`, the
default, keeps the drawn face. The side of every portrait's face also no longer shades in bands across the cheek.
