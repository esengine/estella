---
section: Fixed
commits:
  - fix(render): honor the cloud shadow cutoff in height fog
---
**Height Fog now stops receiving cloud shadows when the sky stops casting them.** Near the end of a cloud-shadow fade, visible clouds no longer darken the fog after surface shadows have switched off.
