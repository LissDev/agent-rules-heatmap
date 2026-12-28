import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const cli = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

function fileLinks(page) {
  function linksUnder(element) {
    if (element.tag === 'a') return [element];
    return (element.children ?? []).flatMap(linksUnder);
  }
  return linksUnder(page.ids.get('documents'));
}

// Execute the exported script against a minimal DOM interface. Layout and
// native keyboard behavior require a browser and are outside this harness.
function reportDocument(html, initialHash = '', storage) {
  class Element extends EventTarget {
    children = [];
    attributes = new Map();
    dataset = {};
    hidden = false;
    value = '';
    label = '';

    constructor(tag) {
      super();
      this.tag = tag;
    }

    get textContent() { return this.label + this.children.map((child) => child.textContent).join(''); }
    set textContent(value) { this.label = String(value); this.replaceChildren(); }
    get options() { return this.children; }
    setAttribute(key, value) { this.attributes.set(key, value); }
    append(...children) {
      for (const child of children) child.parentElement = this;
      this.children.push(...children);
    }
    replaceChildren() { this.children = []; }
    focus() { document.activeElement = this; }
  }

  const document = new EventTarget();
  document.documentElement = new Element('html');
  document.documentElement.lang = html.match(/<html\b[^>]*\blang="([^"]+)"/)?.[1] ?? '';
  const window = new EventTarget();
  window.localStorage = storage;
  const ids = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, new Element('')]));
  const fields = new Map([...html.matchAll(/<select name="([^"]+)"/g)].map(([, name]) => {
    const field = new Element('select');
    field.name = name;
    return [name, field];
  }));
  const filters = new EventTarget();
  filters.elements = { namedItem: (name) => fields.get(name) };
  const skip = new Element('a');
  document.querySelector = (selector) => ({ '.filters': filters, '.skip': skip })[selector];
  document.querySelectorAll = (selector) => {
    const subtree = (element) => [element, ...(element.children ?? []).flatMap(subtree)];
    return [...ids.values()].flatMap(subtree).filter(({ dataset, parentElement, tag }) =>
      dataset?.liveKey && (selector === '[data-live-key]' || (tag === 'summary' && parentElement?.tag === 'details')));
  };
  document.getElementById = (id) => ids.get(id);
  document.createElement = (tag) => new Element(tag);
  document.createTextNode = (textContent) => ({ textContent });
  ids.get('snapshot').textContent = html.match(/<script type="application\/json" id="snapshot">([\s\S]*?)<\/script>/)[1];
  const fragmentStack = [initialHash];
  let index = 0;
  const location = { get hash() { return fragmentStack[index]; } };
  const history = {
    pushState(_, __, hash) {
      fragmentStack.splice(++index, Infinity, hash);
    },
  };
  runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1], {
    document, window, location, history, URLSearchParams,
  });
  const event = (type, properties = {}) => Object.assign(new Event(type, { cancelable: true }), properties);
  return {
    ids, document, location,
    click: (element) => element.dispatchEvent(event('click')),
    key: (key) => document.dispatchEvent(event('keydown', { key })),
    select(name, value) {
      const field = fields.get(name);
      assert.ok(field.options.some((option) => option.value === value));
      field.value = value;
      const change = event('change');
      Object.defineProperty(change, 'target', { value: field });
      filters.dispatchEvent(change);
    },
    traverse(delta) {
      index += delta;
      window.dispatchEvent(event('popstate'));
    },
  };
}

test('report theme persists a choice and keeps the selected section available', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap theme '));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const exported = spawnSync(process.execPath, [cli, 'demo', '--out', out], { encoding: 'utf8' });
  assert.ifError(exported.error);
  assert.equal(exported.status, 0, exported.stderr);
  const html = readFileSync(join(out, 'report.html'), 'utf8');
  const themeKey = 'agent-rules-heatmap.theme';
  const settings = new Map();
  const storage = { getItem: (key) => settings.get(key) ?? null, setItem: (key, value) => settings.set(key, value) };
  const page = reportDocument(html, '', storage);
  const section = page.ids.get('source').children.find(({ tag }) => tag === 'button');
  assert.ok(section, 'the report renders a navigable source section');
  page.click(section);
  const selectedSection = () => page.ids.get('source').children.find(({ tag, attributes }) =>
    tag === 'button' && attributes.get('aria-expanded') === 'true');
  const selectedBeforeThemeChange = selectedSection();
  assert.ok(selectedBeforeThemeChange);
  const hash = page.location.hash;
  const evidence = page.ids.get('evidence').textContent;
  assert.ok(hash.includes('section=') && evidence);

  function choose(view, mode) {
    const control = view.ids.get('theme');
    control.focus();
    control.value = mode;
    control.dispatchEvent(new Event('change'));
    assert.equal(view.document.activeElement, control);
    assert.equal(view.document.documentElement.dataset.theme, mode);
  }

  assert.ok(page.ids.get('theme'), 'the report renders a theme control');
  assert.equal(page.ids.get('theme').value, 'system');
  assert.equal(page.document.documentElement.dataset.theme, 'system');
  choose(page, 'dark');
  assert.equal(settings.get(themeKey), 'dark');
  assert.equal(page.location.hash, hash);
  assert.equal(selectedSection(), selectedBeforeThemeChange);
  assert.equal(page.ids.get('evidence').textContent, evidence);

  const reloaded = reportDocument(html, hash, storage);
  assert.equal(reloaded.ids.get('theme').value, 'dark');
  assert.equal(reloaded.document.documentElement.dataset.theme, 'dark');
  assert.equal(reloaded.ids.get('evidence').textContent, evidence);
  choose(reloaded, 'light');
  assert.equal(settings.get(themeKey), 'light');
  choose(reloaded, 'system');
  assert.equal(reportDocument(html, hash, storage).ids.get('theme').value, 'system');

  settings.set(themeKey, 'invalid');
  assert.equal(reportDocument(html, hash, storage).document.documentElement.dataset.theme, 'system');
  const denied = reportDocument(html, hash, {
    getItem() { throw new Error('Storage access denied'); },
    setItem() { throw new Error('Storage access denied'); },
  });
  assert.equal(denied.document.documentElement.dataset.theme, 'system');
  choose(denied, 'dark');
  assert.equal(denied.location.hash, hash);
  assert.equal(denied.ids.get('evidence').textContent, evidence);
});

test('report language defaults to English and persists without changing navigation', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap language '));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const exported = spawnSync(process.execPath, [cli, 'demo', '--out', out], { encoding: 'utf8' });
  assert.ifError(exported.error);
  assert.equal(exported.status, 0, exported.stderr);
  const html = readFileSync(join(out, 'report.html'), 'utf8');
  assert.equal(html.match(/<html\b[^>]*\blang="([^"]+)"/)?.[1], 'en');
  assert.match(html, /<select\b[^>]*\bid="language"/);
  const settings = new Map();
  const storage = { getItem: (key) => settings.get(key) ?? null, setItem: (key, value) => settings.set(key, value) };
  const page = reportDocument(html, '', storage);
  const language = page.ids.get('language');
  assert.equal(language.value, 'en');
  const theme = page.ids.get('theme');
  theme.value = 'dark';
  theme.dispatchEvent(new Event('change'));
  page.select('variant', 'A');
  const filtered = page.location.hash;
  const section = page.ids.get('source').children.find(({ tag }) => tag === 'button');
  assert.ok(section, 'the filtered report has a source section');
  page.click(section);
  const hash = page.location.hash;
  const quote = (view) => view.ids.get('evidence').children.find(({ tag }) => tag === 'blockquote')?.textContent;
  const source = quote(page);
  assert.ok(source);
  const detectorHeading = () => page.ids.get('evidence').children
    .find(({ tag }) => tag === 'h3')?.textContent;
  assert.equal(detectorHeading(), 'Detector');

  language.value = 'ru';
  language.dispatchEvent(new Event('change'));
  assert.equal(page.document.documentElement.lang, 'ru');
  assert.equal(detectorHeading(), '\u0414\u0435\u0442\u0435\u043a\u0442\u043e\u0440');
  assert.equal(page.ids.get('source-heading').textContent, 'AGENTS.md');
  assert.equal(quote(page), source);
  assert.equal(page.document.documentElement.dataset.theme, 'dark');
  assert.equal(page.location.hash, hash);
  page.traverse(-1);
  assert.equal(page.location.hash, filtered);
  assert.equal(page.ids.get('close').hidden, true);
  page.traverse(1);
  assert.equal(page.location.hash, hash);
  assert.equal(quote(page), source);

  const reloaded = reportDocument(html, hash, storage);
  assert.equal(reloaded.ids.get('language').value, 'ru');
  assert.equal(reloaded.document.documentElement.lang, 'ru');
  assert.equal(quote(reloaded), source);
  const reloadedLanguage = reloaded.ids.get('language');
  reloadedLanguage.value = 'en';
  reloadedLanguage.dispatchEvent(new Event('change'));
  assert.equal(reloaded.document.documentElement.lang, 'en');
  assert.equal(reloaded.location.hash, hash);
  assert.equal(reportDocument(html, hash, storage).ids.get('language').value, 'en');
});

test('the exported map restores file, rule and filters and returns focus on close', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap report '));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const exported = spawnSync(process.execPath, [cli, 'demo', '--out', out], { encoding: 'utf8' });
  assert.ifError(exported.error);
  assert.equal(exported.status, 0, exported.stderr);
  const html = readFileSync(join(out, 'report.html'), 'utf8');
  const page = reportDocument(html);
  const get = (id) => page.ids.get(id);
  assert.equal(get('source-heading').textContent, 'AGENTS.md');
  const section = () => get('source').children.find((element) =>
    element.tag === 'button' && element.textContent.includes('Met 1'));
  page.click(section());
  assert.match(get('evidence').textContent, /1\/2/);
  assert.match(get('evidence').textContent, /Missed/);
  const firstAssessment = get('evidence').children.find((element) => element.tag === 'details');
  assert.equal(firstAssessment.open, true, 'the first missed observation should be visible when the rule opens');
  assert.match(firstAssessment.textContent, /Edit/);
  assert.equal(page.document.activeElement, get('evidence-heading'));
  const linkWithEvidence = page.location.hash;

  page.key('Escape');
  assert.equal(get('close').hidden, true);
  assert.equal(page.document.activeElement, section());
  page.traverse(-1);
  assert.equal(page.location.hash, linkWithEvidence);
  assert.equal(get('close').hidden, false);
  page.traverse(1);
  assert.equal(get('close').hidden, true);

  const skill = fileLinks(page).find((link) => link.textContent.includes('SKILL.md'));
  page.click(skill);
  assert.match(get('source-heading').textContent, /SKILL\.md/);
  assert.match(get('activation').textContent, /explicit 1/);
  page.traverse(-1);
  assert.equal(get('source-heading').textContent, 'AGENTS.md');
  const restored = reportDocument(html, linkWithEvidence);
  assert.equal(restored.ids.get('close').hidden, false);
  assert.match(restored.ids.get('evidence').textContent, /1\/2/);
  const unavailable = new URLSearchParams(linkWithEvidence.slice(1));
  unavailable.set('document', 'unavailable-document-revision');
  const stale = reportDocument(html, `#${unavailable}`);
  assert.equal(stale.ids.get('notice').hidden, false);
  assert.equal(stale.ids.get('close').hidden, true, 'evidence must belong to the requested document revision');

  const { documents, runs } = JSON.parse(get('snapshot').textContent);
  assert.ok(runs.length && runs.every((run) => !Object.hasOwn(run, 'sessionId') && !Object.hasOwn(run, 'catalogId')),
    'the page needs display metadata, not internal session and catalog IDs');
  for (const skill of documents.filter(({ path }) => path.endsWith('SKILL.md'))) {
    assert.match(skill.text, /^---\nname: focused-check\ndescription: \S[^\n]*\n---\n/,
      'the bundled skill must declare both fields required for Codex discovery');
  }
  const skillRevision = documents.find(({ path }) => path.endsWith('SKILL.md')).revision;
  page.select('revision', skillRevision);
  assert.match(get('source-heading').textContent, /SKILL\.md/);
  assert.equal(fileLinks(page).length, 1);
  page.traverse(-1);
  assert.equal(get('source-heading').textContent, 'AGENTS.md');
  page.traverse(1);
  assert.match(get('source-heading').textContent, /SKILL\.md/);

  page.select('variant', 'B');
  assert.equal(get('source-heading').textContent, 'AGENTS.md');
  assert.match(get('source').textContent, /after the production edit/);
  assert.match(get('comparison').textContent, /Compare A and B/);
  const runText = (caseId) => get('runs').children[0].children.find((item) => item.textContent.startsWith(caseId)).textContent;
  const unmeasured = runText('fix-rounding');
  assert.match(unmeasured, /tokens — unknown/);
  assert.doesNotMatch(unmeasured, /turn coverage/,
    'a completed turn without usage must not count as a measured turn');
  assert.match(runText('fix-total'), /turn coverage — input_tokens 1\/1/);
  page.traverse(-1);
  assert.match(get('source-heading').textContent, /SKILL\.md/);
});

test('navigates to both bindings of unchanged Markdown', (t) => {
  const project = mkdtempSync(join(tmpdir(), 'heatmap bindings '));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  const report = join(project, 'report.html');
  const database = join(project, 'events.sqlite');
  const draft = join(project, 'draft.json');
  const bound = join(project, 'bound.json');
  const run = (...args) => {
    const processResult = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.ifError(processResult.error);
    assert.equal(processResult.status, 0, processResult.stderr);
  };
  writeFileSync(join(project, 'AGENTS.md'), 'Run the focused test before a production edit.\n');
  run('init', '--project', project, '--out', draft);
  run('report', '--db', database, '--out', report, '--catalog', draft);
  const catalog = JSON.parse(readFileSync(draft, 'utf8'));
  catalog.classification.productionPaths = ['^src/'];
  catalog.documents[0].sections[0].detector = { type: 'testBeforeEdit', applicability: 'productionEdit' };
  writeFileSync(bound, JSON.stringify(catalog));
  run('report', '--db', database, '--out', report, '--catalog', bound);

  const html = readFileSync(report, 'utf8');
  const view = reportDocument(html);
  const links = fileLinks(view);
  assert.equal(links.length, 2);
  assert.notEqual(links[0].href, links[1].href, 'different rule bindings need distinct shareable URLs');
  assert.notEqual(links[0].textContent, links[1].textContent);
  const selectedHref = (page) => fileLinks(page)
    .find((link) => link.attributes.get('aria-current') === 'true')?.href;
  assert.equal(selectedHref(view), links[0].href);
  view.click(links[1]);
  assert.equal(selectedHref(view), links[1].href);
  assert.equal(selectedHref(reportDocument(html, view.location.hash)), links[1].href);
  view.traverse(-1);
  assert.equal(selectedHref(view), links[0].href);

  for (const link of links) {
    const binding = reportDocument(html, link.href);
    const source = binding.ids.get('source');
    const section = source.children.find(({ tag }) => tag === 'button');
    assert.ok(section.textContent.includes('Run the focused test'));
    binding.click(section);
    const evidence = binding.ids.get('evidence').textContent;
    assert.match(evidence, /Run the focused test/);
    const detectorPlaceholder = /no detector|detector not configured|no observations|detector|confirmed compliance/i;
    assert.doesNotMatch(source.textContent, detectorPlaceholder);
    assert.doesNotMatch(evidence, detectorPlaceholder);
  }
});

test('file navigation groups nested paths, expands folders by default and reveals the selected ancestors', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap file tree '));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const exported = spawnSync(process.execPath, [cli, 'demo', '--out', out], { encoding: 'utf8' });
  assert.ifError(exported.error);
  assert.equal(exported.status, 0, exported.stderr);
  const html = readFileSync(join(out, 'report.html'), 'utf8');
  const initialPage = reportDocument(html);
  const { documents } = JSON.parse(initialPage.ids.get('snapshot').textContent);
  const skill = documents.find(({ path, scope }) => path.endsWith('/SKILL.md') && scope.variant === 'A');
  const folders = skill.path.split('/').slice(0, -1);
  const hash = `#${new URLSearchParams({ document: skill.documentKey })}`;
  const page = reportDocument(html, hash);

  function disclosures(element) {
    const children = (element.children ?? []).flatMap(disclosures);
    return element.tag === 'details' ? [element, ...children] : children;
  }

  const initialFolders = disclosures(initialPage.ids.get('documents'));
  assert.equal(initialPage.ids.get('source-heading').textContent, 'AGENTS.md');
  assert.ok(initialFolders.length >= 2, 'the unselected skill branch includes nested folders');
  assert.ok(initialFolders.every((folder) => folder.open), 'all folders open on initial load');

  const [unselectedFolder] = initialFolders;
  unselectedFolder.isConnected = true;
  unselectedFolder.open = false;
  unselectedFolder.dispatchEvent(new Event('toggle'));
  const rootSection = initialPage.ids.get('source').children.find(({ tag }) => tag === 'button');
  assert.ok(rootSection);
  initialPage.click(rootSection);
  assert.equal(disclosures(initialPage.ids.get('documents'))[0].open, false,
    'a manually collapsed branch stays closed during navigation in a different file');
  const restoredPage = reportDocument(html, initialPage.location.hash);
  assert.ok(disclosures(restoredPage.ids.get('documents')).every((folder) => folder.open),
    'a fresh direct link also opens folders outside the selected file');

  function selectedSkill() {
    let node = page.ids.get('documents');
    function findPathStep(parent, match) {
      for (const child of parent.children ?? []) {
        if (match(child)) return child;
        if (child.tag !== 'details') {
          const nested = findPathStep(child, match);
          if (nested) return nested;
        }
      }
    }
    for (const folder of folders) {
      node = findPathStep(node, (child) => child.tag === 'details' &&
        child.children.some(({ tag, textContent }) => tag === 'summary' && textContent === folder));
      assert.ok(node, `expected a nested folder disclosure for ${folder}`);
      assert.ok(node.open || node.attributes.has('open'), `selected ancestor ${folder} is open`);
    }
    const leaf = findPathStep(node, (child) => child.tag === 'a' && child.textContent === 'SKILL.md');
    assert.ok(leaf, 'the leaf shows its basename inside the ancestor folders');
    assert.equal(leaf.attributes.get('aria-current'), 'true');
    assert.equal(page.ids.get('source-heading').textContent, skill.path);
  }

  selectedSkill();
  const rootFile = fileLinks(page).find(({ textContent }) => textContent === 'AGENTS.md');
  assert.ok(rootFile);
  page.click(rootFile);
  assert.equal(page.ids.get('source-heading').textContent, 'AGENTS.md');
  page.traverse(-1);
  assert.equal(page.location.hash, hash);
  selectedSkill();
  page.traverse(1);
  assert.equal(page.ids.get('source-heading').textContent, 'AGENTS.md');
});

test('a deep link shows an unfinished self-report in its skill section and preserves Back', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap self-report page '));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const exported = spawnSync(process.execPath, [cli, 'demo', '--out', out], { encoding: 'utf8' });
  assert.ifError(exported.error);
  assert.equal(exported.status, 0, exported.stderr);
  const html = readFileSync(join(out, 'report.html'), 'utf8');
  const stateTag = /(<script type="application\/json" id="snapshot">)([\s\S]*?)(<\/script>)/;
  const state = JSON.parse(html.match(stateTag)[2]);
  const scope = { mode: 'project', project: 'demo' };
  const skill = state.documents.find(({ path, scope }) => path.endsWith('SKILL.md') && scope.variant === 'A');
  skill.scope = scope;
  const [section] = skill.sections;
  section.detector = null;
  const run = { ...state.runs[0], ...scope, suite: undefined, variant: undefined,
    client: 'pi', status: 'incomplete', coverage: 'partial' };
  const entry = { action: 'Checked the examples in the next section.', artifact: 'docs/guide.md#start' };
  section.selfReports = [{ runId: run.id, actor: 'reviewer-1', ...entry }];
  run.selfReports = [{ actor: null, status: 'missing', entryCount: 0 },
    { actor: 'reviewer-1', status: 'incomplete', entryCount: 1 }];
  const report = html.replace(stateTag, (_, open, ignored, close) => open + JSON.stringify({
    ...state, documents: [skill], runs: [run], comparisons: [],
  }).replaceAll('<', '\\u003c') + close);
  const hash = `#${new URLSearchParams({ mode: 'project', document: skill.documentKey, section: section.id })}`;
  const page = reportDocument(report, hash);
  const get = (id) => page.ids.get(id);
  assert.match(get('source-heading').textContent, /SKILL\.md$/);
  assert.match(get('evidence').textContent, /Agent self-reports/);
  assert.ok(get('evidence').textContent.includes(entry.action));
  assert.ok(get('evidence').textContent.includes(entry.artifact));
  assert.doesNotMatch(get('source').textContent, /no detector/i);
  assert.doesNotMatch(get('evidence').textContent, /detector not configured/i);
  assert.equal(get('results').hidden, false, 'ordinary project runs show reporting status');
  assert.match(get('runs').textContent, /\bPi\b/);
  assert.doesNotMatch(get('runs').textContent, /(?:incomplete|partial) trace/i);
  assert.match(get('runs').textContent, /Self-report missing/);
  assert.match(get('runs').textContent, /Self-report incomplete/);

  page.key('Escape');
  assert.ok(!get('evidence').textContent.includes(entry.action));
  page.traverse(-1);
  assert.equal(page.location.hash, hash);
  assert.ok(get('evidence').textContent.includes(entry.action));
});

test('a detector verdict has its own tag after the agent self-report', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap detector tag '));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const exported = spawnSync(process.execPath, [cli, 'demo', '--out', out], { encoding: 'utf8' });
  assert.ifError(exported.error);
  assert.equal(exported.status, 0, exported.stderr);
  const html = readFileSync(join(out, 'report.html'), 'utf8');
  const stateTag = /(<script type="application\/json" id="snapshot">)([\s\S]*?)(<\/script>)/;
  const state = JSON.parse(html.match(stateTag)[2]);
  const file = state.documents.find(({ path, scope }) => path === 'AGENTS.md' && scope.variant === 'A');
  const section = file.sections.find(({ counts }) => counts.met && counts.missed);
  const observed = section.assessments.find(({ evidence }) => evidence.some(({ kind }) => kind === 'edit'));
  const action = 'Ran the focused check before editing.';
  section.selfReports = [{ runId: observed.runId, actor: null, action, artifact: 'src/total.mjs' }];
  const report = html.replace(stateTag, (_, open, ignored, close) => open + JSON.stringify(state)
    .replaceAll('<', '\\u003c') + close);

  const hash = `#${new URLSearchParams({ document: file.documentKey, section: section.id })}`;
  const page = reportDocument(report, hash);
  const source = page.ids.get('source');
  const button = source.children.find(({ tag, attributes }) => tag === 'button' && attributes.get('aria-expanded') === 'true');
  const tags = button.children.flatMap(({ children }) => children ?? [])
    .filter(({ className }) => /(?:^|\s)chip(?:\s|$)/.test(className ?? ''));
  assert.match(tags[0]?.textContent ?? '', /self-report/i, 'the first tag describes the self-report');
  assert.doesNotMatch(tags[0].textContent, /detector|met|missed/i, 'the self-report has its own tag');
  assert.match(tags[1]?.textContent ?? '', /detector.*(?:met|missed)/i, 'the verdict has a labeled detector tag');
  assert.doesNotMatch(button.className ?? '', /(?:^|\s)(met|missed|unknown|notApplicable)(?:\s|$)/,
    'the detector verdict does not style the whole source rule');

  const details = page.ids.get('evidence').textContent;
  assert.match(details, /Agent self-reports/);
  assert.match(details, /Detector/);
  assert.ok(details.includes(action) && details.indexOf(action) < details.indexOf('Detector'),
    'the agent action is shown before the automatic evidence');
  assert.match(details, /Edit/, 'observed detector evidence remains available');
});

test('usage temperature follows saved self-report references on a shared scale', (t) => {
  const out = mkdtempSync(join(tmpdir(), 'heatmap usage temperature '));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const exported = spawnSync(process.execPath, [cli, 'demo', '--out', out], { encoding: 'utf8' });
  assert.ifError(exported.error);
  assert.equal(exported.status, 0, exported.stderr);
  const html = readFileSync(join(out, 'report.html'), 'utf8');
  const stateTag = /(<script type="application\/json" id="snapshot">)([\s\S]*?)(<\/script>)/;
  const state = JSON.parse(html.match(stateTag)[2]);
  const file = state.documents.find(({ path, scope }) => path === 'AGENTS.md' && scope.variant === 'A');
  const example = file.sections.find(({ counts }) => counts.met);
  const verdict = example.assessments.find(({ status }) => status === 'met');
  const scale = [[0, 'none'], [1, 'cold'], [3, 'mild'], [6, 'warm'], [8, 'hot']];
  file.sections = scale.map(([uses], index) => ({
    id: `rule-${index}`, start: index + 1, end: index + 1, text: `Section ${index + 1}`,
    selfReports: Array.from({ length: uses }, (_, report) => ({
      runId: verdict.runId, actor: null, action: `Action ${report + 1}`, artifact: 'docs/guide.md',
    })),
    detector: index === 0 ? example.detector : null,
    counts: index === 0 ? { met: 1 } : {},
    assessments: index === 0 ? [verdict] : [],
  }));
  file.text = file.sections.map(({ text }) => text).join('\n');
  const report = html.replace(stateTag, (_, open, ignored, close) => open + JSON.stringify(state)
    .replaceAll('<', '\\u003c') + close);

  const page = reportDocument(report, `#${new URLSearchParams({ document: file.documentKey })}`);
  const buttons = page.ids.get('source').children.filter(({ tag }) => tag === 'button');
  assert.equal(buttons.length, scale.length);
  assert.deepEqual(buttons.map(({ dataset }) => dataset.usageBand), scale.map(([, band]) => band));
  assert.match(buttons[0].textContent, /Detector.*Met/);
  assert.doesNotMatch(buttons[0].textContent, /Self-report/);
  for (const [index, [uses]] of scale.entries()) {
    if (uses) assert.match(buttons[index].textContent, new RegExp(`Self-report · ${uses}(?!\\d)`));
  }

  const legend = page.ids.get('usage-legend');
  assert.ok(legend && !legend.hidden, 'the map shows the shared scale');
  for (const range of [/0/, /1/, /2\s*[-–—]\s*3/, /4\s*[-–—]\s*6/, /7\s*(?:\+|or more)/]) {
    assert.match(legend.textContent, range);
  }
});
