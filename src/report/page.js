let snapshotText = document.getElementById('snapshot').textContent;
let snapshot = JSON.parse(snapshotText);
const themeControl = document.getElementById('theme');
const languageControl = document.getElementById('language');
const filters = document.querySelector('.filters');
const documentList = document.getElementById('documents');
const source = document.getElementById('source');
const sourceHeading = document.getElementById('source-heading');
const usageLegend = document.getElementById('usage-legend');
const evidence = document.getElementById('evidence');
const evidenceHeading = document.getElementById('evidence-heading');
const close = document.getElementById('close');
const revisionLabel = document.getElementById('revision');
const activationLabel = document.getElementById('activation');
const notice = document.getElementById('notice');
const liveStatus = document.getElementById('live-status');
const pending = document.getElementById('pending');
const results = document.getElementById('results');
const resultsHeading = document.getElementById('results-heading');
const comparison = document.getElementById('comparison');
const runList = document.getElementById('runs');
const stateNames = {
  met: 'Met',
  missed: 'Missed',
  unknown: 'Unclear',
  notApplicable: 'Not applicable',
};
const modeNames = { eval: 'Test runs', project: 'Project activity' };
const clientNames = new Map([['pi', 'Pi'], ['codex', 'Codex']]);
const eventNames = {
  test: 'Test attempt', edit: 'Edit', stop: 'End of run',
  uncertain: 'Incomplete observation', skill: 'Skill activation',
};
const runNames = { completed: 'Completed', failed: 'Run failed', incomplete: 'Incomplete trace' };
const artifactNames = { passed: 'verified', failed: 'verification failed', unknown: 'unknown' };
const testOutcomes = { passed: 'successful exit', failed: 'failure observed', unknown: 'outcome unclear' };
const unfinishedReport = 'Self-report incomplete';
const reportStatuses = { missing: 'Self-report missing', draft: unfinishedReport, incomplete: unfinishedReport };
const russian = /*@@RUSSIAN@@*/ {};
const connectionLost = 'Connection to the local report was lost. Showing the last received snapshot.';
const usageBands = [
  { max: 0, name: 'none', label: '0' }, { max: 1, name: 'cold', label: '1' },
  { max: 3, name: 'mild', label: '2–3' }, { max: 6, name: 'warm', label: '4–6' },
  { max: Infinity, name: 'hot', label: '7+' },
];
let language;
let numberFormat;
let percentFormat;
let dateFormat;
let renderedHash;
let visibleState;
let sectionButtons;
const collapsedFolders = new Set();
const themeKey = 'agent-rules-heatmap.theme';
const languageKey = 'agent-rules-heatmap.language';

function tr(message, ...values) {
  const translation = language === 'ru' && Object.hasOwn(russian, message) ? russian[message] : message;
  return values.length ? translation.replace(/\{(\d+)\}/g, (_, index) => values[index]) : translation;
}

function setLanguage(value) {
  language = value === 'ru' ? 'ru' : 'en';
  document.documentElement.lang = language;
  languageControl.value = language;
  numberFormat = new Intl.NumberFormat(language);
  percentFormat = new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 });
  dateFormat = new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' });
  const labels = {
    'page-title': 'Agent Rules Heatmap', skip: 'Skip to source',
    'language-label': 'Language', 'theme-label': 'Theme',
    'theme-system': 'System', 'theme-light': 'Light', 'theme-dark': 'Dark',
    'mode-label': 'Mode', 'scope-label': 'Project or suite', 'variant-label': 'Variant',
    'revision-label': 'File revision', 'documents-heading': 'Documents',
    'evidence-heading': 'Evidence', close: 'Close', 'run-results-label': 'Run results',
  };
  for (const [id, label] of Object.entries(labels)) {
    document.getElementById(id).textContent = tr(label);
  }
  document.getElementById('russian-option').textContent = russian.Russian;
  document.title = tr(labels['page-title']);
  document.getElementById('filters').setAttribute('aria-label', tr('Report filters'));
  if (liveStatus?.textContent) liveStatus.textContent = tr(connectionLost);
}

function formatNumber(value) {
  return numberFormat.format(value);
}

function ratio(numerator, denominator) {
  return `${formatNumber(numerator)}/${formatNumber(denominator)}`;
}

function eventTime(value) {
  if (!value) return value;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : `${dateFormat.format(date)} UTC`;
}

function eventSummary(value) {
  const edits = /^Observed production file edits: (\d+)\.$/.exec(value);
  return edits ? tr('Observed production file edits: {0}.', formatNumber(Number(edits[1]))) : tr(value);
}

function diagnosticLabel(value) {
  const start = /^Could not start Codex \(([^)]+)\)\.$/.exec(value);
  if (start) return tr('Could not start Codex ({0}).', tr(start[1]));
  const exit = /^Codex exited with code (-?\d+)\.$/.exec(value);
  return exit ? tr('Codex exited with code {0}.', formatNumber(Number(exit[1]))) : tr(value);
}

function setTheme(value) {
  const theme = ['system', 'light', 'dark'].includes(value) ? value : 'system';
  document.documentElement.dataset.theme = theme;
  themeControl.value = theme;
}

function node(tag, content, className) {
  const element = document.createElement(tag);
  if (content !== undefined && content !== null) element.textContent = content;
  if (className) element.className = className;
  return element;
}

function fragment(state) {
  const entries = Object.entries(state).filter(([, value]) => value);
  return `#${new URLSearchParams(entries)}`;
}

function navigate(state, focus) {
  const hash = fragment(state);
  if (hash !== location.hash) history.pushState(null, '', hash);
  render();
  focus?.();
}

function options(name, entries, wanted, preferFirst, placeholder) {
  const input = filters.elements.namedItem(name);
  const choices = [...new Map(entries)];
  const first = preferFirst && choices.length ? choices[0][0] : '';
  input.replaceChildren();
  if (!preferFirst || choices.length === 0) {
    const option = node('option', placeholder);
    option.value = '';
    input.append(option);
  }
  for (const [value, label] of choices) {
    const option = node('option', label);
    option.value = value;
    input.append(option);
  }
  input.value = choices.some(([value]) => value === wanted) ? wanted : first;
  input.disabled = input.options.length <= 1;
  return input.value;
}

const scopeId = ({ project, suite }) => JSON.stringify([project, suite ?? '']);

function selectView(request) {
  let documents = snapshot.documents;
  const mode = options('mode', documents.map(({ scope }) => [scope.mode, tr(modeNames[scope.mode])]),
    request.mode, true, tr('No data'));
  documents = documents.filter(({ scope }) => scope.mode === mode);
  const scope = options('scope', documents.map(({ scope }) => [
    scopeId(scope), scope.suite ? `${scope.project} / ${scope.suite}` : scope.project,
  ]), request.scope, true, tr('No data'));
  documents = documents.filter((file) => scopeId(file.scope) === scope);
  const variant = options('variant', documents.filter((file) => file.scope.variant)
    .map((file) => [file.scope.variant, file.scope.variant]), request.variant, true, tr('No variant'));
  documents = documents.filter((file) => !variant || file.scope.variant === variant);
  const revision = options('revision', documents.map((file) => [file.revision, file.revision.slice(0, 12)]),
    request.revision, false, tr('All revisions'));
  documents = documents.filter((file) => !revision || file.revision === revision);
  const selectedFile = documents.find((file) => file.documentKey === request.document) ?? documents[0];
  const validBinding = (!request.document || selectedFile?.documentKey === request.document) &&
    (!request.revision || request.revision === revision);
  const section = validBinding ? selectedFile?.sections.find((item) => item.id === request.section) : undefined;
  const state = { mode, scope, variant, revision, document: selectedFile?.documentKey, section: section?.id };
  return { documents, selectedFile, section, state };
}

function documentLink(file, basename, samePath, selectedFile) {
  const parts = [basename];
  if (samePath.length > 1) parts.push(file.revision.slice(0, 8));
  if (samePath.some((other) => other !== file && other.revision === file.revision)) {
    parts.push(tr('binding {0}', file.bindingRevision.slice(0, 8)));
  }
  const link = node('a', parts.join(' · '), 'document');
  link.dataset.liveKey = `document:${file.documentKey}`;
  link.title = file.path;
  const state = { ...visibleState, document: file.documentKey, section: undefined };
  link.href = fragment(state);
  if (file === selectedFile) link.setAttribute('aria-current', 'true');
  link.addEventListener('click', (event) => {
    if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    navigate(state, () => sourceHeading.focus());
  });
  return link;
}

function renderDocumentNodes(container, documents, selectedFile, revealSelected, prefix = '') {
  const folders = new Map();
  const files = new Map();
  for (const file of documents) {
    const relative = file.path.slice(prefix.length);
    const slash = relative.indexOf('/');
    const entries = slash === -1 ? files : folders;
    const name = slash === -1 ? relative : relative.slice(0, slash);
    if (!entries.has(name)) entries.set(name, []);
    entries.get(name).push(file);
  }
  const byName = ([a], [b]) => a.localeCompare(b, language);
  for (const [name, descendants] of [...folders].sort(byName)) {
    const path = `${prefix}${name}/`;
    const key = `${visibleState.scope}\0${path}`;
    const folder = node('details', null, 'document-folder');
    folder.open = (revealSelected && selectedFile?.path.startsWith(path)) || !collapsedFolders.has(key);
    folder.addEventListener('toggle', () => {
      if (!folder.isConnected) return;
      if (folder.open) collapsedFolders.delete(key);
      else collapsedFolders.add(key);
    });
    const children = node('div', null, 'document-folder-contents');
    renderDocumentNodes(children, descendants, selectedFile, revealSelected, path);
    const summary = node('summary', name);
    summary.dataset.liveKey = `folder:${key}`;
    folder.append(summary, children);
    container.append(folder);
  }
  for (const [name, samePath] of [...files].sort(byName)) {
    for (const file of samePath) container.append(documentLink(file, name, samePath, selectedFile));
  }
}

function renderDocuments(documents, selectedFile, revealSelected) {
  documentList.replaceChildren();
  if (!documents.length) {
    documentList.append(node('p', tr('No documents.'), 'empty'));
    return;
  }
  renderDocumentNodes(documentList, documents, selectedFile, revealSelected);
}

function sectionStatus(section) {
  if (section.counts?.missed) return 'missed';
  if (section.counts?.met) return 'met';
  if (section.counts?.unknown || !section.counts?.notApplicable) return 'unknown';
  return 'notApplicable';
}

function score(section) {
  const { met = 0, missed = 0 } = section.counts ?? {};
  const determined = met + missed;
  return determined ? `${ratio(met, determined)} · ${percentFormat.format(section.rate ?? met / determined)}` : '—';
}

function detectorAssessments(section) {
  if (!section.detector) return [];
  return (section.assessments ?? []).filter(({ status, evidence }) => status !== 'unknown' || evidence?.length);
}

function detectorLabel(section) {
  const { met = 0, missed = 0, unknown = 0, notApplicable = 0 } = section.counts ?? {};
  const summary = Object.entries({ met, missed, unknown, notApplicable })
    .filter(([, count]) => count)
    .map(([state, count]) => `${tr(stateNames[state])} ${formatNumber(count)}`);
  return [tr('Detector'), ...(met + missed ? [score(section)] : []), ...summary].join(' · ');
}

function sourceLine(text, index) {
  const line = node('span', null, /^ {0,3}#{1,6}\s/.test(text) ? 'line heading' : 'line');
  const number = node('span', formatNumber(index + 1), 'line-number');
  number.setAttribute('aria-hidden', 'true');
  line.append(number, node('span', text || ' ', 'line-text'));
  return line;
}

function usageChip(label, band) {
  const chip = node('span', label, 'chip usage-chip');
  chip.dataset.usageBand = band;
  return chip;
}

function ruleButton(section, lines, active, block = true) {
  const usage = section.selfReports?.length ?? 0;
  const band = usageBands.find(({ max }) => usage <= max).name;
  const button = node('button', null, block ? 'source-block' : 'range-button choice');
  button.type = 'button';
  button.dataset.liveKey = `rule:${section.id}`;
  button.dataset.usageBand = band;
  button.setAttribute('aria-expanded', String(active === section));
  button.setAttribute('aria-controls', 'evidence');
  if (block) {
    for (let index = section.start - 1; index < section.end; index++) {
      button.append(sourceLine(lines[index] ?? '', index));
    }
  } else {
    button.append(node('span', tr('Lines {0}–{1}', formatNumber(section.start), formatNumber(section.end)), 'chip neutral'));
  }
  const tags = [];
  if (usage) tags.push(usageChip(tr('Self-report · {0}', formatNumber(usage)), band));
  if (detectorAssessments(section).length) {
    tags.push(node('span', detectorLabel(section), `chip ${sectionStatus(section)}`));
  }
  if (block && tags.length) {
    const gutter = node('span', null, 'gutter choice');
    gutter.append(...tags);
    button.append(gutter);
  } else if (!block) {
    button.append(...tags);
    button.setAttribute('aria-label', [section.text, ...Array.from(button.children, (child) => child.textContent)].join(' · '));
  }
  button.addEventListener('click', () => navigate(
    { ...visibleState, section: section.id },
    () => evidenceHeading.focus(),
  ));
  sectionButtons.set(section.id, button);
  return button;
}

function renderSource(file, active) {
  source.replaceChildren();
  sectionButtons = new Map();
  sourceHeading.textContent = file?.path ?? tr('Source text');
  revisionLabel.hidden = !file;
  activationLabel.hidden = !file?.skill;
  usageLegend.hidden = !file?.sections.some(({ selfReports }) => selfReports?.length);
  usageLegend.replaceChildren();
  if (!usageLegend.hidden) {
    usageLegend.append(node('span', tr('Self-report entries per section')),
      ...usageBands.map(({ name, label }) => usageChip(label, name)));
  }
  if (!file) {
    source.append(node('p', tr('No saved source text for this selection.'), 'empty'));
    return;
  }
  const revisionState = file.current === false ? tr('outdated binding')
    : file.current == null ? tr('current revision unverified') : '';
  revisionLabel.textContent = [file.revision.slice(0, 12), revisionState].filter(Boolean).join(' · ');
  if (file.skill) {
    const runs = file.activation?.runs ?? [];
    const countType = (type) => runs.filter((run) => run.types.includes(type)).length;
    const activationCount = runs.length
      ? tr('{0} · explicit {1}, implicit {2}', formatNumber(runs.length),
        formatNumber(countType('explicit')), formatNumber(countType('implicit')))
      : tr('no observations');
    activationLabel.textContent = tr('Runs with “{0}” activation — {1}', file.skill, activationCount);
  }
  const lines = file.text.split(/\r?\n/);
  const sorted = [...file.sections].sort((a, b) => a.start - b.start);
  let index = 0;
  for (let offset = 0; offset < sorted.length;) {
    const section = sorted[offset++];
    const overlap = [section];
    let end = section.end;
    while (sorted[offset]?.start <= end) {
      const next = sorted[offset++];
      overlap.push(next);
      end = Math.max(end, next.end);
    }
    while (index < section.start - 1) source.append(sourceLine(lines[index], index++));
    if (overlap.length === 1) {
      source.append(ruleButton(section, lines, active));
      index = end;
      continue;
    }
    const group = node('div', null, 'source-block');
    while (index < end) group.append(sourceLine(lines[index], index++));
    for (const item of overlap) {
      const choice = node('div', null, 'gutter choice');
      choice.append(ruleButton(item, lines, active, false));
      group.append(choice);
    }
    source.append(group);
  }
  while (index < lines.length) source.append(sourceLine(lines[index], index++));
}

function tally(entries) {
  const list = node('dl', null, 'tally');
  for (const [label, value] of entries) list.append(node('dt', label), node('dd', value));
  return list;
}

function reportAuthor(actor) {
  return actor === null ? tr('Main agent') : tr('Subagent {0}', actor);
}

function renderEvidence(file, section) {
  evidence.replaceChildren();
  close.hidden = !section;
  if (!section) {
    evidence.append(node('p', tr('Select a section of the source text.'), 'empty'));
    return;
  }
  evidence.append(node('p', tr('Lines {0}–{1}', formatNumber(section.start), formatNumber(section.end)), 'muted'),
    node('blockquote', section.text));
  if (file.current === false) {
    evidence.append(node('p', tr('Evidence is linked to the saved file revision.'), 'muted'));
  }
  if (section.selfReports?.length) {
    const claims = node('ul', null, 'self-reports');
    for (const { runId, actor, status, action, artifact } of section.selfReports) {
      const claim = node('li', action, 'event');
      const author = [reportAuthor(actor), tr('run {0}', runId.slice(0, 8)), tr(reportStatuses[status])].filter(Boolean).join(' · ');
      claim.append(node('small', artifact), node('small', author));
      claims.append(claim);
    }
    evidence.append(node('h3', tr('Agent self-reports')), claims);
  }
  const assessments = detectorAssessments(section);
  if (!assessments.length) return;
  const detected = {
    testBeforeEdit: 'Checks whether a test ran before a production file edit.',
    testAfterEdit: 'Checks whether a known test ran after a production file edit.',
  };
  const { met = 0, missed = 0, unknown = 0, notApplicable = 0 } = section.counts ?? {};
  evidence.append(node('h3', tr('Detector')), node('p', tr(detected[section.detector.type])),
    tally([
      [tr('Confirmed compliance'), score(section)],
      ...Object.entries({ met, missed, unknown, notApplicable }).map(([status, count]) =>
        [tr(stateNames[status]), formatNumber(count)]),
      [tr('Applicable, outcome unclear'), formatNumber(section.unknownApplicable ?? 0)],
      [tr('Applicability unclear'), formatNumber(section.unknownApplicability ?? 0)],
    ]));
  const priority = { missed: 0, unknown: 1, met: 2, notApplicable: 3 };
  const sorted = [...assessments].sort((a, b) => priority[a.status] - priority[b.status]);
  for (const [index, assessment] of sorted.entries()) {
    const details = node('details', null, 'assessment');
    details.open = index === 0;
    const heading = node('summary');
    heading.dataset.liveKey = `assessment:${assessment.runId}`;
    heading.append(node('span', tr(stateNames[assessment.status]), `chip ${assessment.status}`),
      document.createTextNode(` ${assessment.caseId ?? assessment.runId}`));
    details.append(heading, node('p', tr(assessment.reason)));
    if (assessment.evidence?.length) {
      const events = node('ul');
      for (const event of assessment.evidence) {
        const row = node('li', null, 'event');
        const description = [eventSummary(event.summary), event.test, tr(testOutcomes[event.outcome])].filter(Boolean).join(' · ');
        row.append(node('strong', tr(eventNames[event.kind] ?? event.kind)),
          document.createTextNode(description ? ` · ${description}` : ''),
          node('small', [event.source, event.order != null && tr('order {0}', formatNumber(event.order)),
            eventTime(event.time), event.id].filter(Boolean).join(' · ')));
        events.append(row);
      }
      details.append(events);
    }
    evidence.append(details);
  }
}

function renderRuns(state) {
  const evaluated = state.mode === 'eval';
  const runs = snapshot.runs.filter((run) => run.mode === state.mode &&
    scopeId(run) === state.scope && (!state.variant || run.variant === state.variant) &&
    (evaluated || run.selfReports?.length));
  results.hidden = !runs.length;
  runList.replaceChildren();
  if (results.hidden) return;
  resultsHeading.textContent = tr(evaluated ? modeNames.eval : 'Project runs');
  const list = node('ul');
  for (const run of runs) {
    const usage = run.usage && Object.entries(run.usage).map(([field, value]) => `${field}=${formatNumber(value)}`).join(', ');
    const status = tr(runNames[run.status]);
    const artifact = tr(artifactNames[run.artifact?.status] ?? artifactNames.unknown);
    const measuredFields = Object.entries(run.usageCoverage?.fields ?? {})
      .map(([field, count]) => `${field} ${ratio(count, run.usageCoverage.turns)}`).join(', ');
    const coverage = tr(run.coverage === 'complete' ? 'complete trace' : 'partial trace');
    const projectLabels = run.client ? [clientNames.get(run.client) ?? run.client] : [status, coverage];
    const text = (evaluated ? [
      status, run.executor, coverage, tr('task result — {0}', artifact), tr('tokens — {0}', usage || tr('unknown')),
      measuredFields ? tr('turn coverage — {0}', measuredFields) : null,
      tr('model — {0}', run.model ?? tr('unknown')),
      run.globalInstructions === 'unknown' ? tr('global instructions — unknown') : null,
      diagnosticLabel(run.diagnostic),
      tr(run.artifact?.reason),
    ] : projectLabels).filter(Boolean).join(' · ');
    const item = node('li');
    item.append(node('strong', run.caseId ?? (evaluated ? run.id : run.id.slice(0, 8))),
      document.createTextNode(` · ${text}`));
    if (run.selfReports?.length) {
      const reports = node('ul');
      for (const { actor, status, entryCount } of run.selfReports) {
        const label = reportStatuses[status] ? tr(reportStatuses[status])
          : tr('Self-report received · {0}', entryCount ? tr('entries {0}', formatNumber(entryCount)) : tr('no entries'));
        reports.append(node('li', `${reportAuthor(actor)} · ${label}`));
      }
      item.append(document.createTextNode('\n'), reports);
    }
    list.append(item);
  }
  runList.append(list);
}

function dataTable(title, columns, rows) {
  const frame = node('div', null, 'table-wrap');
  frame.tabIndex = 0;
  frame.setAttribute('role', 'region');
  frame.setAttribute('aria-label', title);
  const table = node('table');
  const headings = node('tr');
  for (const column of columns) {
    const cell = node('th', column);
    cell.scope = 'col';
    headings.append(cell);
  }
  const head = node('thead');
  head.append(headings);
  const body = node('tbody');
  for (const values of rows) {
    const row = node('tr');
    row.append(...values.map((value) => node('td', value)));
    body.append(row);
  }
  table.append(head, body);
  frame.append(table);
  return frame;
}

function renderComparison(state) {
  comparison.replaceChildren();
  for (const item of snapshot.comparisons ?? []) {
    if (state.mode !== 'eval' || scopeId(item) !== state.scope) continue;
    const panel = node('section', null, 'comparison');
    panel.append(node('h3', tr('Compare {0} and {1}', item.left, item.right)),
      node('p', tr('Completed pairs — {0}', ratio(item.totals.completedPairs, item.totals.pairs)), 'muted'));
    const usage = Object.entries(item.totals.usage);
    const signed = (number) => number > 0 ? `+${formatNumber(number)}` : formatNumber(number);
    if (usage.some(([, field]) => field.pairs)) {
      panel.append(dataTable(tr('Token comparison'),
        [tr('Usage field'), tr('Measured pairs'), tr('Difference {0} − {1}', item.right, item.left)],
        usage.map(([field, { pairs, delta }]) =>
          [field, ratio(pairs, item.totals.completedPairs), pairs ? signed(delta) : tr('Unknown')])));
    } else {
      panel.append(node('p', tr('The token difference is unknown.'), 'muted'));
    }
    if (item.pairs.length) {
      const pairs = node('details');
      const summary = node('summary', tr('Matched scenarios'));
      summary.dataset.liveKey = `pairs:${JSON.stringify([item.left, item.right])}`;
      pairs.append(summary);
      const outcome = (run) => run
        ? tr('{0} · result {1}', tr(runNames[run.status]), tr(artifactNames[run.artifact?.status] ?? artifactNames.unknown)) : '—';
      pairs.append(dataTable(tr('Matched scenarios'), [tr('Scenario'), item.left, item.right, tr('Usage difference')],
        item.pairs.map(({ caseId, repeat, left, right, usageDelta }) => [
          `${caseId} · ${formatNumber(repeat)}`, outcome(left), outcome(right),
          usageDelta ? Object.entries(usageDelta).map(([field, value]) => `${field}: ${signed(value)}`).join(', ') : tr('Unknown'),
        ])));
      panel.append(pairs);
    }
    if (item.rules?.length) {
      const rules = node('details');
      const summary = node('summary', tr('Rule assessments by revision'));
      summary.dataset.liveKey = `comparison-rules:${JSON.stringify([item.left, item.right])}`;
      rules.append(summary);
      const count = (counts, revisions) => {
        const determined = (counts?.met ?? 0) + (counts?.missed ?? 0);
        const rate = determined ? tr('{0} met', ratio(counts.met, determined)) : '—';
        return [rate, ...(revisions ?? []).map((revision) => revision.slice(0, 8))].join(' · ');
      };
      rules.append(dataTable(tr('Rule comparison'), [tr('Section'), item.left, item.right],
        item.rules.map((rule) => [`${rule.path} · ${rule.id}`,
          count(rule.left, rule.revisions?.left), count(rule.right, rule.revisions?.right)])));
      panel.append(rules);
    }
    comparison.append(panel);
  }
}

function render(refreshing = false) {
  if (!refreshing && renderedHash === location.hash) return;
  renderedHash = location.hash;
  const request = Object.fromEntries(new URLSearchParams(location.hash.slice(1)));
  const { documents, selectedFile, section, state } = selectView(refreshing ? { ...visibleState, ...request } : request);
  const missing = (request.document && request.document !== state.document) || (request.section && !section)
    || (request.revision && request.revision !== state.revision);
  notice.hidden = !missing;
  notice.textContent = missing ? tr('The saved selection is unavailable in this snapshot.') : '';
  pending.hidden = !snapshot.pendingActivation;
  pending.textContent = snapshot.pendingActivation
    ? tr('Activation events waiting to be linked to a run — {0}', formatNumber(snapshot.pendingActivation)) : '';
  visibleState = state;
  renderDocuments(documents, selectedFile, !refreshing);
  renderSource(selectedFile, section);
  renderEvidence(selectedFile, section);
  renderRuns(state);
  renderComparison(state);
}

async function refreshSnapshot() {
  let nextText;
  let nextSnapshot;
  try {
    const response = await fetch('snapshot', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) throw new Error('Snapshot unavailable.');
    nextText = await response.text();
    if (nextText !== snapshotText) nextSnapshot = JSON.parse(nextText);
  } catch {
    liveStatus.textContent ||= tr(connectionLost);
    return;
  } finally {
    setTimeout(refreshSnapshot, 1500);
  }
  if (liveStatus.textContent) liveStatus.textContent = '';
  if (!nextSnapshot) return;
  snapshot = nextSnapshot;
  rerenderCurrentView();
  snapshotText = nextText;
}

function rerenderCurrentView() {
  const focusedKey = document.activeElement?.dataset.liveKey;
  const expanded = new Map(Array.from(document.querySelectorAll('details > summary[data-live-key]'),
    (summary) => [summary.dataset.liveKey, summary.parentElement.open]));
  render(true);
  const controls = Array.from(document.querySelectorAll('[data-live-key]'));
  for (const control of controls) {
    if (expanded.has(control.dataset.liveKey)) control.parentElement.open = expanded.get(control.dataset.liveKey);
  }
  if (focusedKey) controls.find((control) => control.dataset.liveKey === focusedKey)?.focus({ preventScroll: true });
}

function closeEvidence() {
  if (!visibleState.section) return;
  const previous = visibleState.section;
  navigate({ ...visibleState, section: undefined }, () => sectionButtons.get(previous)?.focus());
}

try {
  setTheme(window.localStorage.getItem(themeKey));
} catch {
  setTheme('system');
}
themeControl.addEventListener('change', () => {
  setTheme(themeControl.value);
  try {
    window.localStorage.setItem(themeKey, themeControl.value);
  } catch {
    // The theme still works in this view when storage is disabled.
  }
});

try {
  setLanguage(window.localStorage.getItem(languageKey));
} catch {
  setLanguage('en');
}
languageControl.addEventListener('change', () => {
  setLanguage(languageControl.value);
  rerenderCurrentView();
  try {
    window.localStorage.setItem(languageKey, languageControl.value);
  } catch {
    // The language still works in this view when storage is disabled.
  }
});

filters.addEventListener('submit', (event) => event.preventDefault());
filters.addEventListener('change', (event) => {
  const next = {};
  for (const name of ['mode', 'scope', 'variant', 'revision']) {
    next[name] = filters.elements.namedItem(name).value;
    if (name === event.target.name) break;
  }
  navigate(next, () => event.target.focus());
});
document.querySelector('.skip').addEventListener('click', (event) => {
  event.preventDefault();
  sourceHeading.focus();
});
close.addEventListener('click', closeEvidence);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && visibleState.section) closeEvidence();
});
window.addEventListener('hashchange', () => render());
window.addEventListener('popstate', () => render());
render();
if (liveStatus) setTimeout(refreshSnapshot, 1500);
