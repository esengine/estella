---
section: Added
commits:
  - "feat(modeling): portrait grows an optional neck out of the head's own skin, covers its crown with a grid instead of rings drawn in to a pole, and has a skull nearer a person's depth with a rounded back"
  - "feat(model): the model tool tells of portrait's optional neck, grown from the head's own skin"
---
**A portrait head can grow its own neck, and its crown and skull read as a person's.** `portrait` takes `neck` (0..1,
its full length about half the head's height): one surface with the head that leaves it under the back of the skull and
under the jaw, rounded where they meet, with no seam or ring. `0`, the default, leaves the head without one, for a body
that brings its own neck. The crown is now a grid of quads instead of rings gathered into one vertex, so the top of the
head has no pole in a wire view and no pinch in its shading, and the skull is shorter front to back with a rounded back
instead of an egg that sloped down to the chin.
