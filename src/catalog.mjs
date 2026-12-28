import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function markdownText(text) {
  return text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

export function within(root, path) {
  const child = relative(root, path);
  return child !== '..' && !child.startsWith(`..${sep}`) && !isAbsolute(child);
}

function findSkills(dir, root) {
  if (!existsSync(dir) || !within(root, realpathSync(dir))) return [];
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((entry) => {
      const path = resolve(dir, entry.name);
      if (entry.isDirectory()) return findSkills(path, root);
      return entry.name === 'SKILL.md' ? [path] : [];
    });
}

function markdownBlocks(text) {
  const lines = text.split('\n');
  const sections = [];
  const copies = new Map();
  let first = -1;
  let last = -1;
  let item = false;
  let fence;
  let frontmatter = lines[0]?.trim() === '---' && lines.slice(1).some((line) => /^(---|\.\.\.)\s*$/.test(line));
  const finish = () => {
    if (first < 0) return;
    const revision = digest(lines.slice(first, last + 1).join('\n'));
    const baseId = `section-${revision.slice(0, 12)}`;
    const copy = (copies.get(baseId) ?? 0) + 1;
    copies.set(baseId, copy);
    sections.push({
      id: copy === 1 ? baseId : `${baseId}-${copy}`,
      start: first + 1, end: last + 1, revision, detector: null,
    });
    first = -1;
  };
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (frontmatter) {
      if (index && /^(---|\.\.\.)$/.test(line)) frontmatter = false;
      continue;
    }
    if (fence) {
      if (line[0] === fence[0] && line.length >= fence.length && [...line].every((char) => char === fence[0])) {
        fence = undefined;
      }
      continue;
    }
    if (first < 0 && /^(?: {4}|\t)/.test(raw)) continue;
    const opening = line.match(/^(`{3,}|~{3,})/);
    if (opening) {
      finish();
      fence = opening[1];
      continue;
    }
    const list = /^(?:[-+*]|\d+[.)])\s+/.test(line);
    if (/^(?:=+|-+)$/.test(line) && first === index - 1 && !item) {
      first = -1; // Setext heading.
      continue;
    }
    if (!line || /^#{1,6}(?:\s|$)/.test(line) || /^(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(line)) {
      finish();
      continue;
    }
    if (list || (item && raw.search(/\S/) === 0)) finish();
    if (first < 0) {
      first = index;
      item = list;
    }
    last = index;
  }
  finish();
  return sections;
}

export function draftCatalog(projectRoot, files = [], {
  includeDefaults = false, allowExternal = false, excludeDefaults = [],
} = {}) {
  const root = realpathSync(projectRoot);
  const defaultAgents = resolve(root, 'AGENTS.md');
  const defaults = includeDefaults || !files.length ? [
    ...(existsSync(defaultAgents) ? [defaultAgents] : []),
    ...findSkills(resolve(root, '.agents', 'skills'), root),
  ] : [];
  const paths = new Map(defaults.filter((file) => !excludeDefaults.includes(file))
    .map((file) => [realpathSync(file), false])
    .filter(([file]) => !includeDefaults || within(root, file)));
  for (const file of files) {
    const requested = resolve(root, file);
    try {
      const physical = realpathSync(requested);
      if (!allowExternal || physical === requested) paths.set(physical, allowExternal);
    } catch (error) {
      if (!allowExternal || !['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
    }
  }
  const documents = [...paths.keys()].sort().map((file) => {
    const external = !within(root, file);
    if (!/\.md$/i.test(file) || (external && !paths.get(file))) {
      throw new Error('Choose a Markdown file inside the project.');
    }
    const text = markdownText(readFileSync(file, 'utf8'));
    const folder = dirname(file);
    const path = external
      ? `external/${basename(folder) || 'root'}-${digest(folder).slice(0, 12)}/${basename(file)}`
      : relative(root, file).split(sep).join('/');
    const skill = basename(file) === 'SKILL.md'
      ? text.match(/^---\n[\s\S]*?^name:\s*["']?([^\n"']+?)["']?\s*$/m)?.[1]?.trim() ?? basename(resolve(file, '..'))
      : undefined;
    return { path, text, revision: digest(text), skill, sections: markdownBlocks(text),
      ...(external ? { source: file } : {}) };
  });
  return {
    version: 1, project: basename(root), root,
    classification: { productionPaths: [], testCommands: [] }, documents,
  };
}

function validPath(path) {
  return typeof path === 'string' && !path.includes('\\') && !path.includes(':') &&
    path.split('/').every((part) => part && part !== '..' && part !== '.');
}

export function validateCatalog(catalog) {
  if (catalog?.version !== 1 || typeof catalog.project !== 'string' || !catalog.project ||
      !Array.isArray(catalog.documents) || (catalog.root !== undefined && !isAbsolute(catalog.root))) {
    throw new Error('Expected a version 1 catalog with a project and a documents array.');
  }
  const { productionPaths = [], testCommands = [] } = catalog.classification ?? {};
  if (!Array.isArray(productionPaths) || productionPaths.some((pattern) => typeof pattern !== 'string') ||
      !Array.isArray(testCommands) || testCommands.some(({ id, pattern }) =>
        typeof id !== 'string' || !id || typeof pattern !== 'string') ||
      new Set(testCommands.map(({ id }) => id)).size !== testCommands.length) {
    throw new Error('Provide productionPaths and testCommands arrays with unique IDs.');
  }
  for (const pattern of [...productionPaths, ...testCommands.map((command) => command.pattern)]) RegExp(pattern);
  const paths = new Set();
  const documents = catalog.documents.map((document) => {
    const { path, skill } = document;
    if (!validPath(path) || paths.has(path) || typeof document.text !== 'string' ||
        !Array.isArray(document.sections) || (skill !== undefined && (typeof skill !== 'string' || !skill))) {
      throw new Error('Provide unique relative paths, text, and document sections.');
    }
    paths.add(path);
    const text = markdownText(document.text);
    const lines = text.split('\n');
    const ids = new Set();
    const sections = document.sections.map(({ id, start, end, detector = null }) => {
      if (typeof id !== 'string' || !id || ids.has(id) || !Number.isInteger(start) ||
          !Number.isInteger(end) || start < 1 || end < start || end > lines.length) {
        throw new Error(`Check section IDs and line ranges in ${path}.`);
      }
      if (detector && (!['testBeforeEdit', 'testAfterEdit'].includes(detector.type) ||
          !['productionEdit', 'priorTest'].includes(detector.applicability) ||
          (detector.type === 'testBeforeEdit' && detector.applicability !== 'productionEdit') ||
          (detector.test !== undefined && !testCommands.some(({ id }) => id === detector.test)) ||
          (detector.sameTest !== undefined && typeof detector.sameTest !== 'boolean'))) {
        throw new Error(`Check the detector definition for ${id}.`);
      }
      ids.add(id);
      return {
        id, start, end, revision: digest(lines.slice(start - 1, end).join('\n')),
        detector: detector ? {
          type: detector.type, applicability: detector.applicability, test: detector.test,
          sameTest: detector.sameTest,
        } : null,
      };
    });
    return { path, skill, text, revision: digest(text), sections };
  });
  return {
    version: 1, project: catalog.project, root: catalog.root,
    classification: { productionPaths, testCommands: testCommands.map(({ id, pattern }) => ({ id, pattern })) },
    documents,
  };
}

export function loadCatalog(path) {
  return validateCatalog(JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, '')));
}

export function isCurrent(root, document) {
  if (!root) return true;
  try {
    const path = realpathSync(document.source ?? resolve(root, document.path));
    if (document.source ? path !== document.source : !within(realpathSync(root), path)) return null;
    return digest(markdownText(readFileSync(path, 'utf8'))) === document.revision;
  } catch (error) {
    return error.code === 'ENOENT' ? false : null;
  }
}
