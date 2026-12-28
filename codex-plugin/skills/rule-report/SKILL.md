---
name: rule-report
description: Record which cataloged rules or skill sections informed a completed action.
---

# Rule report

During a turn that supplied a `reportToken`, save claims after each meaningful step with `record_rule_usage` and `finalize: false`. Retrieve the exact rule or skill references with `map_summary` and the same token.

Each entry pairs a completed action with an artifact where the result is visible. Add the relevant catalog references as `{path, id, revision}`. Prefer specific, verifiable claims such as removing duplicate setup instructions from a named README section.

Before finishing, close the report with `finalize: true` and any remaining claims. Send `entries: []` when there are no remaining claims. Earlier claims stay in the report.
