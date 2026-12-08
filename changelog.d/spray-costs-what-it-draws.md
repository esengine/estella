---
section: Changed
commits:
  - "perf(water): spray is worked out only where a wave is breaking, and its mist is half as many patches"
---
**Spray costs far less where nothing is breaking.** A place with no breaker near it in space or time now gives up before it
reads the zone's maps, and the mist uses two patches a place instead of four, so a zone with Spray on takes much less of the
frame.
