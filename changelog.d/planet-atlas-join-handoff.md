---
section: Fixed
commits:
  - fix(terrain): publish planet atlases after their edge joins
---
**Planet terrain stays visible while a replacement atlas retries edge uploads.** Quality changes keep drawing the previous surface until the new terrain pages and their edge records are ready together.
