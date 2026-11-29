---
section: Changed
commits:
  - perf(scene): reduce work in document validation
---
**Validate large scenes faster.** Scene validation reuses the original entity records when possible, while scenes and prefabs share cheaper duplicate-component and entity-reference checks. Validation still reports the same diagnostic codes, messages, and order.
