---
section: Fixed
commits:
  - "perf(foliage): a far version of a field's plants is grown only where it is drawn - each version's cells were grown, kept and drawn from under the eye outward though each shows only past where it takes over, and one taking over past the draw distance never showed at all"
  - "perf(render): the editor links its post-process copies in the background - the depth and colour copies water reads were compiled and linked on the frame a lake first came into view, holding that frame 20 to 50 ms"
  - "perf(viewport): the gizmo lists read each component's own entities - they walked every entity of the world asking each about each component, a dozen lists again each time the count of entities changed, and grass streaming round the eye changed it every few frames: a tenth of the main thread while the view was turned in a large field"
---
**Turning the editor's view over a large field of grass and water stutters far less.** A Foliage with far versions grew, kept
and drew every version's cells from under the eye outward, though each version shows only past the distance where it takes over;
now each is grown only where it can be seen, and a version that would take over beyond the draw distance is not grown at all. The
copies of depth and colour that water reads were compiled on the frame a lake first came into view, which held that frame for 20 to
50 ms; the editor now compiles them in the background, and the water shows what lies behind it once they are ready. The viewport's
gizmos no longer search every entity in the scene each time streamed plants appear or go. On a 120 m meadow with a lake, turning the
view went from one frame in five over 25 ms to one in thirty, and its worst frame from 100 ms to 54 ms.
