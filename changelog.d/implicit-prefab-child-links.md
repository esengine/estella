---
section: Fixed
commits:
  - fix(scene): validate omitted prefab child lists as implicit links
---
**Scene validation recognizes implicit attachments to prefab roots.** Legacy compact prefab entries can omit their child list when the attached entities name the prefab root as their parent. Explicit lists still report missing or mismatched links.
