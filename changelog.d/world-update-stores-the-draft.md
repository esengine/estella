---
section: Changed
commits:
  - "perf(ecs): store the draft World.update was handed, without completing it from the defaults again"
---
**`World.update` on an engine component costs about half what it did.** The draft an edit is handed is the component as the engine holds it, every field present, and it was completed from the component's defaults again before being stored: a copy of every field, and of every vector in it, for each call. It is now stored as it is when it still holds every declared field, and completed as before when an edit replaced a field with a shorter value. The entity is also asked once, not twice, whether it has the component. In a 3D game that moves a few dozen things a frame this was 3 ms of a 33 ms frame at a phone's CPU speed.
