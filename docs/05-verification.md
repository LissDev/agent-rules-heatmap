# Verification record

## Connection mode and client flag

`node --test --test-name-pattern 'project client registrations|connect accepts client selection' test/project-agents.test.mjs` initially found the shared skill missing in manual mode and a fresh automatic connection accepting no client. Both checks passed after manual skill installation and automatic `--client` validation were separated. The independent full `node --test` suite passed 53/53.

A temporary project connected by the previous Windows archive was reconnected with `--client codex`. The new command replaced the old tool-owned hook commands, preserved an unrelated hook, and opened a report from a representative Codex hook payload.

`node --test --test-name-pattern 'manual CLI reporting preserves' test/project-agents.test.mjs` reproduced a failed manual connection when the project owned a skill at the recorder path. The corrected connection left the skill and policy unchanged, included the project skill in the report catalog, and passed the focused test.

## Portable release

| Check | Focused command | RED | GREEN |
| --- | --- | --- | --- |
| Project reporting | `node --test test/project.test.mjs` | `connect` was unknown. The catalog refresh regression independently returned the previous Markdown after a source edit. | Both CLI scenarios passed. Active reports retain their original revision. |
| Project registrations | `node --test test/project-agents.test.mjs` | The agent option and hook command were unknown. | Both scenarios passed, including retention of a draft after interruption. |
| Live map | `node --test --test-name-pattern 'view serves a private loopback map' test/live-report.test.mjs` | `view` was unknown after replay created a valid database. | The same private address returned updated data. |
| Report locale | `node --test --test-name-pattern 'report language' test/report.test.mjs` | The exported page declared Russian as its default language. | English and Russian both rendered, and a reload restored the chosen locale. |
| Provider labels | `node --test --test-name-pattern 'a deep link shows an unfinished self-report' test/report.test.mjs` | A managed Pi report displayed a trace status instead of its client. | The map displayed Pi and the self-report statuses. |
| Source language | `node --test test/release-language.test.mjs` | The source and documentation scan found Cyrillic outside the report locale. | The scan passed. |
| Portable archives | `python -B -m unittest discover -s release -p test_package_release.py -v` | The package script did not exist. | 2/2 tests passed across six target layouts and the missing-license case. |

The independent focused Node suite passed 14/14. The final `node --test` suite passed 52/52 on Windows with Node.js 26.7.0 and with the complete Node.js 24.24.0 development distribution. The bundled runtime omits npm, which is needed for the npm packaging regression only.

| Review regression | Focused command | RED | GREEN |
| --- | --- | --- | --- |
| Connection ownership | `node --test --test-name-pattern 'project agent registrations\|project registration changes' test/project-agents.test.mjs` | Reconnection reinstalled adapters without selection. Registration files appeared while another writer held the SQLite lock. | 2/2. CLI-only reconnect and serialized update passed. |
| Export protection and stale selections | `node --test --test-name-pattern 'report export refuses\|the exported map restores' test/project.test.mjs test/report.test.mjs` | An uppercase output alias overwrote the Windows database. An unavailable document URL showed fallback evidence. | 2/2. Aliases were rejected and evidence remained closed. |
| Absent SQLite sidecars | `node --test --test-isolation=none --test-name-pattern 'reserves uncreated SQLite sidecar' test/project.test.mjs` | With the macOS branch selected, a case variant of a path for an uncreated sidecar was accepted. | 1/1. Both reserved names were rejected. |
| Pi shell | `node --test --test-name-pattern 'Pi receives reporting commands' test/project-agents.test.mjs` | Pi received PowerShell syntax for its Windows Bash tool. | 1/1. Generated Bash commands also ran directly in the native loopback probe. |
| Quoted arguments and stdout on Windows | `python -B -m unittest discover -s release -p test_package_release.py -v` | Both Windows archives lacked a PowerShell launcher. The first launcher implementation bypassed the PowerShell pipeline. | 2/2. The relocated launcher preserved embedded quotes and passed JSON to `ConvertFrom-Json`. |

The existing managed Codex hook test also checks that the first Stop requests a final report with the current token. The active retry seals the open draft and retains its saved action.

All six Node.js 24.24.0 inputs matched the published SHA-256 values. A Windows x64 archive was unpacked into a path with spaces. With system Node absent from `PATH`, its launcher ran the demo, connected a fresh project, recorded and closed a report, disconnected, and exported the saved action. Its bundled MCP server returned the read-only tool list. Native macOS, Linux, and Windows arm64 launches remain unverified. [Node.js 24.24.0 release checksums](https://nodejs.org/en/blog/release/v24.24.0#shasums)

Chrome at 390 px confirmed the English default, Russian and dark settings persisted across reload, and the report fit without horizontal overflow. A new action appeared in the live view while the selected section and URL stayed in place. Escape returned focus to the section, Back and Forward restored the evidence selection, and stopping the server left the last snapshot visible. The README image shows the synthetic demo.

An installed Pi instance used an isolated profile and a scripted provider on loopback. The native turn received project reporting instructions, invoked `usage sections`, `usage add`, and `usage close` through the shell, and left one closed report in SQLite.

Installed Codex 0.175.0 discovered five registered lifecycle hooks and the project skill. With a disposable profile and a scripted provider on loopback, a native turn delivered reporting instructions to the provider, and the test harness used its token to save and close a one-action report. The temporary invocation bypassed hook trust for the generated fixture. Normal project hook review is required for user sessions. The native discovery check found neither the hooks nor the skill after disconnecting.

## Report workflow

| Task | Entry point | Completion and restoration |
| --- | --- | --- |
| Filter by mode, project or suite, variant, or revision | Report controls | The document list updates and applicable filters persist in the URL fragment. |
| Open a document | Document tree | The selected snapshot appears. Back and Forward restore the document and filters. |
| Inspect a section and its evidence | Keyboard-accessible highlighted section | Evidence appears beside the source. Close and Escape return focus to the section. |
| Reopen a selection | Direct link, Back, Forward, or refresh | The page restores valid selections. It shows an unavailable state for a missing document or section. |
| Run a test, collect events, or generate HTML | CLI | SQLite holds the recorded data. Refreshing an export loads the new file. The loopback viewer refreshes its snapshot. |

The browser page owns transient view state. The URL fragment holds the restorable selection. SQLite owns snapshots and evidence. HTML and MCP use the same analysis as the CLI.

## Initial slices

| Check | Command | RED | GREEN |
| --- | --- | --- | --- |
| Map and catalog | `node --test test/slice1.test.mjs` | HTML and the catalog were missing. | 2/2. |
| Variants and executors | `node --test test/slice2.test.mjs` | The CLI did not recognize `eval`. | 2/2. |
| Interrupted actions and repeat-test settings | `node --test --test-name-pattern 'started tool\|different known' test/slice2.test.mjs` | A pending tool call did not affect coverage, and `sameTest: false` did not accept a second known test. | 2/2. |
| Hooks and OTLP | `node --test test/slice3.test.mjs` | The CLI lacked `hook-config` and `otlp`. A separate check classified `Exit code: 0` as unknown. | Passed representative hooks, late events, OTLP deduplication, concurrent reads, and report regeneration. |
| OTLP binding to one evaluation turn | `node --test --test-isolation=none --test-name-pattern 'eval binds' test/slice3.test.mjs` | A uniquely identifiable session had no activations. | 1/1. Ambiguous events stayed pending. |
| MCP and npm package | `node --test test/slice4.test.mjs` | The server rejected `mcp` before initialization. | 2/2. MCP matched CLI and HTML, and the archive ran the demo. |
| npm manifest | `npm.cmd pack --offline --dry-run --pack-destination out` | Missing `package.json` produced `ENOENT`. | Packed and ran the demo from the extracted archive. |
| Indented code blocks | `node --test --test-name-pattern 'init drafts' test/slice1.test.mjs` | The draft catalog treated a code block as a rule. | 1/1. |
| Report evidence and minimization | `node --test test/report.test.mjs` | The demo skill lacked its description, first evidence stayed collapsed, missing usage counted as measured, and the export included internal identifiers. | Focused checks passed for the snapshot, first evidence, history, focus restoration, and usage coverage. |

### Review regressions

| Command | RED | GREEN |
| --- | --- | --- |
| `node --test --test-name-pattern 'scoped replay\|malformed file change\|module load failure' test/slice2.test.mjs` | Partial replay before full replay left ten records instead of eight. A malformed file event aborted the suite. A TAP module load error counted as rule compliance. | 3/3. |
| `node --test --test-name-pattern 'pinned catalog' test/slice3.test.mjs` | Late edits used the newer catalog and did not update applicability for an earlier run. | 1/1. The write and classification use the pinned catalog in one transaction. |
| `node --test --test-name-pattern 'both bindings' test/report.test.mjs` | Two bindings for the same text shared a URL. | 1/1. Both bindings have distinct URLs and Back restores the previous one. |
| `node --test --test-name-pattern 'MCP returns map' test/slice4.test.mjs` | MCP omitted the report document key. | 1/1. HTML, CLI, and MCP share the same key. |

The independent Windows run with Node.js 26.7.0 passed 17/17 tests and `node --check src/report/page.js`. The demo and the standalone rebuild were byte-identical. Variant A had one case in each assessment state and a 1/2 met rate among determinate outcomes. The comparison contained four completed pairs. MCP initialized, matched all three query results, and shut down on EOF with only protocol messages on stdout. An offline npm installation ran `demo` from a temporary directory. Eight concurrent hooks with two catalogs wrote one run and eight events using the pinned catalog. The Windows sandbox blocked child-process startup with `spawn EPERM`, so those checks ran outside it. Architecture, correctness, TDD, static design, and code quality reviews had no unresolved blocking findings.

The initial DOM checks covered file and section selection, evidence, filters, fragment restoration, Back/Forward, Escape, and focus. The embedded browser blocked local file navigation, so the first visual check of a narrow viewport and real keyboard interaction remained pending at that stage.

## Codex live collection

An installed Codex CLI ran both `update-readme` variants in separate fixture copies and produced usage data. Both model-generated artifacts failed the content check. A controlled child process separately verified both successful and failing artifact checks. An isolated Codex CLI 0.180.0-alpha.5.1 session sent one explicit and one implicit skill activation over HTTP/JSON to the loopback OTLP receiver, with prompt logging disabled. The receiver matched both to session and turn IDs. The generated hook commands and event intake were verified locally. Applying the trusted observation-mode project hook configuration to a live Codex session remained unverified for that check.

## Runtime capture

- `node --test test/runtime-eval.test.mjs` first rejected `--runtime-trace`, then passed both checks for the failed test, successful edit, and successful test from a linked subagent. It verified temporary capture cleanup and partial coverage when the reduced schema was unsupported. Raw commands, output, and patch text were absent from SQLite and HTML.
- An installed Codex schema 3 manifest initially left the pre-edit assessment unknown. Selecting the capture by `root_thread_id` and letting the installed Codex validate the reduced format restored 2/2 passing tests. A local recording reduced by Codex 0.180.0-alpha.5.1 showed a failed test at 19–20, a successful edit at 35–38, and a passing test at 49–50.
- Focused review tests in `test/runtime-eval.test.mjs` reproduced a malformed patch record hiding the next confirmed edit and a partial JSONL fallback confirming order before a first edit. The patterns `malformed patch record` and `preceded the first edit` each passed after correction. The independent runtime suite passed 4/4 and the full suite passed 21/21.
- On the SWE-bench Lite `pallets__flask-4045` case, the collector recovered a confirmed production edit and two passing tests after it. Pre-edit order remained unknown. The independently checked solution passed 1/2 target tests and 50/50 control tests. The exported map rebuilt byte-identically.

## Android Bench

The collector was audited with the Android Bench Decompose task on fixture commit `6fb385a530236e5c4b7d33a74face7df0fa22b27`. A local JUnitCore run used Kotlin 1.9.21. The independent test used Gradle 8.0.2. The emulator scenario was excluded. [Official task](https://github.com/android-bench/android-bench/tree/65a86bf41e45dde517a65d6e65a6dc7cdd2063ea/dataset/tasks/arkivanov__Decompose-pr_646)

The initial JSONL contained no classifiable tests or edits. The runtime trace recovered a failed JUnit assertion, a production edit, and two later passes. The old classifier marked the failure unknown despite a known exit and assertion message. RED for `node --test --test-name-pattern 'JUnit assertion failure' test/slice2.test.mjs` reproduced the error. After correcting JUnitCore, the same error was reproduced for Gradle with the pattern `JUnit assertion failure output from JUnitCore and Gradle`. The independent focused GREEN passed 1/1 and the full suite passed 22/22. Compilation and initialization errors remained unknown.

The repeated trace produced the same patched file byte for byte and confirmed the expected failed test, edit, and two passing tests. The pre-edit assessment stayed unknown because earlier unclassified actions could include an edit. The original Google test passed 2/3 before the patch and 3/3 afterward. The Gradle check used `:decompose:jvmTest --tests '*RouterPopWhileTest' --no-build-cache --rerun-tasks -Pkotlin.incremental=false` to recompile an inlined production function. The full module JVM suite passed 378/378.

## Incremental self-reports

A Decompose replay received reports with two and three actions and one explicit empty report from three completed subagents. All 13 references resolved against saved instruction revisions. Two turns remained incomplete after timeout and one reminder was delivered. A separate completed turn recorded one action against a saved project skill without a reminder. Both reports rebuilt byte-identically with revision bindings intact and tokens absent from HTML and JSON. The official JUnit comparison again passed 2/3 before and 3/3 after.

| Command | RED |
| --- | --- |
| `node --test test/self-report.test.mjs` | The opt-in reporting mode was rejected. |
| `node --test --test-name-pattern 'abstract skill section\|opt-in hook configuration' test/report.test.mjs test/self-report.test.mjs` | A skill section lacked a self-report panel and optional hook configuration was absent. |
| `node --test --test-name-pattern 'SubagentStop completes only\|report pins rule' test/self-report.test.mjs` | Subagent completion and pinned rule references failed. |
| `node --test --test-name-pattern 'generated Codex marketplace' test/codex-plugin.test.mjs` | The portable plugin generator was missing. |
| `node --test --test-name-pattern 'packaged MCP does not expose\|repeated initial Stop' test/codex-plugin.test.mjs test/self-report.test.mjs` | MCP allowed a tokenless summary and a duplicate initial stop closed the report early. |
| `node --test --test-name-pattern 'rule_evidence pages claims' test/self-report.test.mjs` | Section evidence lacked separate claim pagination. |

Focused reruns passed, including 2/2 for subagent completion and revision binding. The full suite passed 32/32. In a temporary `CODEX_HOME` without account login, the installed CLI registered and added the generated marketplace plugin. It resolved the installed MCP CLI, discovered `rule-report`, and returned a token from the installed Windows hook. The fixture path contained a space and an apostrophe.

| Command | RED | GREEN |
| --- | --- | --- |
| `node --test --test-name-pattern 'saved draft survives\|draft needs explicit\|second Stop without\|opt-in hook configuration' test/self-report.test.mjs` | Drafts, explicit finalization, and interruption handling were missing. | 4/4. |
| `node --test --test-name-pattern 'both bindings\|unfinished self-report in its skill\|detector verdict has its own' test/report.test.mjs` | Detector placeholders appeared for sections without detectors, and detector results preceded self-reports. | 3/3. The full report suite passed 4/4. |
| `node --test --test-name-pattern 'Interrupt before any append' test/self-report.test.mjs` | An interruption before the first append accepted a late report. | 1/1. |
| `node --test --test-name-pattern 'explicit finalization rejects new claims' test/self-report.test.mjs` | A new claim was acknowledged after explicit closure. | 1/1. |

An earlier CLI, MCP, and packaging regression run passed 18/18. The final independent run of this slice passed 38/38 and rebuilt the eight-run, four-pair demo byte-identically. DOM checks and static design review completed without blocking findings. Edge prevented the window and keyboard smoke check at this stage.

A controlled Decompose run interrupted Codex after SQLite committed the first draft and before the agent could finalize. App Server reported the turn as interrupted and the hook kept the claim while moving the report from `draft` to `incomplete`. The exported report showed the saved action at its source section. The independent JUnit run retained its 2/3 to 3/3 result.

A full Decompose audit recorded 32 actions referencing 39 distinct sections after a primary agent and six subagents completed their reports. Evidence showed ordered test design, implementation, verification, and review. Two explicit skill activations were recorded. One of those skills received references from three actors. The runtime trace confirmed the failed test, production edit, and two later passes. The asynchronous hook sequence remained unknown. The independent target check passed 3/3 after the patch and the module suite passed 378/378. The temporary project gained a trust record. Authentication and global instruction file hashes were unchanged.

## Document tree, highlighting, and theme

| Command | RED | GREEN and regression |
| --- | --- | --- |
| `node --test --test-name-pattern 'usage temperature follows\|file navigation groups' test/report.test.mjs` | Five usage levels were unavailable and nested skills lacked an expandable parent. | 2/2 independently, then 40/40 full suite. Demo and audit exports matched their SQLite rebuilds. Both databases passed `quick_check`. |
| `node --test --test-name-pattern 'report theme' test/report.test.mjs` | The theme control was missing. | 1/1, then 41/41 independently. Both reports rebuilt byte-identically. |
| `node --test --test-name-pattern 'file navigation groups' test/report.test.mjs` | Nested folders initially opened collapsed. | 1/1 independently, then 41/41 full suite. |

The audit included a section with seven saved claims, which hit the highest band. Architecture, correctness, TDD, static design, and DOM checks passed. In a separate Chrome session at 390 px, system light and dark worked, an explicit dark setting persisted across reload, and the URL retained the selection. Contrast and horizontal scrolling were checked in dark mode. All three demo folders and all seven audit folders started expanded, with no horizontal scrolling. Space collapsed a folder, a subsequent section selection preserved that state, and reloading expanded the folder while restoring the section.
