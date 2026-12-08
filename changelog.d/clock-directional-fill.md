---
section: Fixed
commits:
  - fix(lighting): preserve independent directional fill through the day cycle
---
**Time of Day preserves independent directional fill lights.** The clock applies its direction, colour and intensity together to the directional lights it selects as the key. Other directional lights keep their dusk and night contribution, and a light that temporarily takes over restores its authored settings when the key returns.
