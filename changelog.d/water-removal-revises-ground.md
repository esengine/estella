---
section: Fixed
commits:
  - fix(water): refresh shoreline consumers when the last body is removed
---
**Plants return when a lake is removed.** Removing the last water body publishes a dry field to shoreline queries, vegetation, and world generation. A superseded water bake can no longer bring back a removed or reverted shoreline.
