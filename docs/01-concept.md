# Concept and scope

The local map shows the original text of `AGENTS.md` and `SKILL.md` with individual requirements highlighted. A rule author can inspect how often a requirement applied, what happened next, and which events support the result. The source and evidence help the author investigate a suspected omission, refine wording, move a rule closer to the work it governs, or test a shorter version.

## Two modes

**Evaluation.** Scenarios run against small, independent fixtures. Run the same suite against two versions of a rule or skill to compare adherence, task results, and token use. The replay executor uses recorded actions. The live executor runs Codex in an isolated copy of each fixture.

**Project work.** An adapter records evidence for a selected project and ties it to a revision of its instructions. Manual and automatic self-reporting work with the same project-local database. Collected evidence can be viewed through a loopback browser session or exported at any point.

## Release scope

- CLI, local SQLite, live loopback viewer, and standalone HTML export. The demo runs offline without a model or changes to existing projects.
- Versioned rule and skill sections, basic detectors for observable actions, and self-reports tied to exact source revisions. Sections without a detector remain available for reading and self-reporting.
- Reproducible scenarios with two variants and a live `codex exec --json` executor. Project-local Codex and Pi reporting, plus optional Codex tool-event hooks and OTLP skill activation collection.
- Portable Windows, macOS, and Linux archives. Optional local MCP over stdio for summaries, evidence, and run comparisons.

## Future scope

Additional harness adapters, a team server, and selective model-based evaluation of textual rules are outside the current release scope.

## Interpreting the map

Skill activation and adherence to an individual requirement are separate observations. An observed action can establish adherence to a rule. Evaluating the effect of wording requires comparable scenarios with different rule versions and an independent check of task quality. Decisions about removing a rule require enough applicable cases to assess the consequences.
