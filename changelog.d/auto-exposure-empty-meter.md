---
section: Fixed
commits:
  - fix(render): hold automatic exposure when the meter has no samples
---
**Auto Exposure keeps its last measured exposure while the meter is empty.** Turning toward a sky excluded from metering no longer drifts toward the compensation setting. The first valid measurement after starting with an empty meter sets the exposure immediately.
