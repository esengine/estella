---
section: Fixed
commits:
  - fix(terrain): publish CPU pages after their atlas uploads
---
**Terrain and planet streaming keep drawing the previous page when a CPU atlas upload is interrupted.** A replacement becomes visible after its height and paint data have both been uploaded, and an interrupted reply stays eligible for retry.
