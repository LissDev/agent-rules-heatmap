# Behavior, data, and report

## Document sections

The catalog ties a stable rule ID to a file, line range, and text revision. Keep the ID when moving a section. A change to the text changes its revision. The catalog also stores the file revision needed to reconstruct the highlight and excerpt. Comparisons specify the revisions explicitly. When a source changes, the report preserves the previous binding to the saved revision and indicates its status.

`init` drafts a catalog from selected Markdown files. With no explicit list, it uses the root `AGENTS.md` and skills under the project's `.agents/skills` if present. Paragraphs and list items form sections. A compound requirement can be split manually. Headings provide context and navigation. Code blocks are excluded. The draft is immediately viewable. An assessment appears after a detector is assigned. To run `init` again, use a new output path and carry forward stable section IDs and updated ranges or detector bindings as appropriate.

The first detector checks whether an attempt to run an applicable test precedes the first production edit. The second checks that a known test ran after an edit. The catalog defines applicability and whether the same test must run again. Skill activation arrives as a separate runtime event. Projects declare production paths and command patterns for classifying actions. Unknown commands and unclassified failures remain partial evidence.

The [demo catalog](../demo/catalog-a.json) gives a loadable example with line ranges, applicability, detectors, and path and command patterns. The report describes the scope of each assessment. Evidence of a test before an edit establishes the order of those observed actions. Confirming the expected failure reason requires additional evidence.

## One assessment per rule and run

| State | Condition |
| --- | --- |
| Met | The rule applied and a usable event confirms the required action. |
| Missed | The rule applied and the evidence shows a violation or a completed trace with enough coverage shows that the required action was absent. |
| Unknown | Applicability or adherence cannot be established from the available data. |
| Not applicable | The evidence confirms that the rule's condition did not arise during the run. |

A section without a detector remains readable and can receive self-reports. Sections with a detector also show its assessment.

A project run is one task within a `session_id` and `turn_id`. An evaluation run is one case, variant, and repetition. Importing the same record or receiving multiple events of one type keeps one assessment per run. Subagent evidence counts toward the parent only when the relationship is established.

Display the numerator and denominator for the proportion of rules met. The denominator is applicable runs with a determinate result. Also show counts for applicable runs with an unknown result and runs with unknown applicability. When the denominator is zero, show a dash and a state label. One run can have both explicit and implicit skill activation, counted as one activation with two observed types. Show activation counts without a percentage when skill availability is unconfirmed.

## Local data

Store versioned normalized events with a stable ID, mode, project, run, associated session or scenario, source, timestamp, sequence if known, kind, and minimal summary. Keep event references for explaining a result. For token use, retain available provider fields and coverage. An absent value means unmeasured. Aggregate at the runtime's accounting boundary to avoid counting both intermediate updates and totals.

Track completion and observation coverage independently. Late events can update an assessment. Use source time or order when reliable. Asynchronous receipt order in SQLite does not establish execution order. A bare `tool_call` name leaves its outcome unknown. With `--runtime-trace`, derive confirmed actions and order from the local execution trace. Overlapping test and edit intervals leave their sequence unknown.

The database holds snapshots of selected Markdown, normalized summaries, and metadata. Raw prompts, full transcripts, environment values, full command arguments and tool output, and fixture sources are excluded by default. HTML exports include the data needed by the report.

## Project reporting

`connect` drafts a catalog from the project defaults and any explicitly supplied Markdown files, including external files. It stores connection state and snapshots in `.agent-rules-heatmap/events.sqlite`. A subsequent connection can pin an updated catalog for future reports. Existing reports retain their original revision bindings.

Manual mode installs the shared project skill. A report starts explicitly through the CLI or the skill. If the project already owns a skill or policy at the same path, its files stay in place and CLI reporting is available. Automatic mode selects Codex, Pi, or both with `--client` and registers the corresponding hooks or extension for the selected project. Each report uses a token tied to that turn, author, and catalog. Reports accept concrete actions and artifacts tied to exact section references. Save entries incrementally, then close the report. An interruption can leave an incomplete report with its saved entries intact. Disconnecting ends the connection and retains the database for viewing and export.

## Report workflow and state

The report has one browser page. Enter by opening a standalone HTML export or using `view` to open a live loopback report. Filter by mode, project or suite, variant, and revision as applicable. A document tree and highlighted source show the selected file. Folders start expanded and can be collapsed in place. The tree shows file names, with revision labels for otherwise identical entries within a folder. Selecting a section reveals counts, explanations, and evidence. The page supports keyboard selection, readable text states alongside color, and a narrow layout.

The URL fragment stores the selected document and section and the applicable filters. Direct links and Back/Forward expand the path to the selected file. Manual collapse state for other folders lasts until reload. The evidence panel stays beside the source. Closing it returns focus to the selected section. Empty collections and unavailable or stale evidence have their own states.

The page owns transient view state. The URL owns restorable selections. The currently loaded database snapshot is the data source. Refreshing a standalone export reads that file again. The loopback view refreshes from SQLite. Evaluation, collection, and export are separate CLI tasks.

Section highlighting follows the count of saved self-reported actions for the exact section and revision. The scale is shared across visible files. Zero uses a neutral background. The remaining bands are 1, 2–3, 4–6, and 7 or more. The section shows its count and the legend shows the ranges. Detector assessments have their own labels.

The theme control offers system, light, and dark modes. The browser stores the preference locally and applies it to the tree, evidence, highlights, and assessment labels. The interface defaults to English and can switch to Russian. The browser also stores the language preference locally. Changing it preserves the selected document and section and displays the saved source text in its original language.
