#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import manifest from '../package.json' with { type: 'json' };
import { analyze, summarize } from './analysis.mjs';
import { draftCatalog, loadCatalog } from './catalog.mjs';
import { selectComparison } from './comparison.mjs';
import {
  abortProjectUsage, appendProjectUsage, beginProjectUsage, closeProjectUsage,
  listProjectSections, openProject, projectDatabase, projectStatus, resolveProject,
} from './project.mjs';
import { openStore } from './store.mjs';

const scopeFilters = ['mode', 'project', 'suite', 'variant', 'revision', 'document-key'];
const usage = `Agent Rules Heatmap
  connect [--project <dir>] --mode manual [--file <Markdown> ...]
  connect [--project <dir>] --mode auto [--client <codex|pi> ...] [--file <Markdown> ...]
  status [--project <dir>]
  disconnect [--project <dir>]
  --version
  usage start [--project <dir>] [--client <name>]
  usage sections|close|abort [--project <dir>] --token <token>
  usage add [--project <dir>] --token <token> --action <text> --artifact <text> --ref <path#id> [--ref <path#id> ...]
  demo --out <dir>
  init --project <dir> --out <catalog.json> [--file <Markdown> ...]
  eval --suite <suite.json> --executor <replay|codex> --out <dir> [--case <id>] [--repeat <count>] [--codex <file>] [--timeout <ms>] [--runtime-trace]
  hook-config --project <dir> --catalog <catalog.json> --db <file> [--self-report]
  hook --catalog <catalog.json> --db <file> [--project <dir>] [--self-report]
  otlp --db <file> --port <port>
  view [--project <dir>|--db <file>] [--no-open]
  report [--project <dir>] --out <report.html>
  report --db <file> --out <report.html> [--catalog <catalog.json>]
  mcp --db <file> [--self-report [--reporting-only]]
  compare --db <file> --left <variant> --right <variant> [--suite <id>] [--project <name>]
  summary --db <file> [--mode <eval|project>] [--project <name>] [--suite <id>] [--variant <id>] [--revision <hash>] [--document-key <id>]`;

function options(args, keys, repeatable = ['file', 'ref']) {
  return parseArgs({
    args, options: Object.fromEntries(keys.map((key) => [key, {
      type: ['runtime-trace', 'self-report', 'reporting-only', 'no-open'].includes(key) ? 'boolean' : 'string',
      multiple: repeatable.includes(key),
    }])),
  }).values;
}

function required(values, ...keys) {
  for (const key of keys) if (!values[key]) throw new Error(`Specify --${key}.`);
}

function writeJson(file, value, flag = 'w') {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag });
}

async function main(command, args) {
  switch (command) {
    case 'connect': {
      const { connectProjectAgents } = await import('./project-agents.mjs');
      const { project, mode, file, client } = options(args, ['project', 'mode', 'file', 'client'], ['file', 'client']);
      console.log(JSON.stringify(connectProjectAgents(resolveProject(project), { mode, files: file, clients: client })));
      return;
    }
    case 'status': {
      const root = resolveProject(options(args, ['project']).project);
      console.log(JSON.stringify(projectStatus(root)));
      return;
    }
    case 'disconnect': {
      const { disconnectProjectAgents } = await import('./project-agents.mjs');
      const root = resolveProject(options(args, ['project']).project);
      console.log(JSON.stringify(disconnectProjectAgents(root)));
      return;
    }
    case 'usage': {
      const [operation, ...usageArgs] = args;
      const operations = {
        start: { keys: ['client'], execute: (store, { client }) => beginProjectUsage(store, { client }) },
        sections: { keys: ['token'], execute: (store, { token }) => listProjectSections(store, token) },
        add: { keys: ['token', 'action', 'artifact', 'ref'], execute: (store, { token, action, artifact, ref }) =>
          appendProjectUsage(store, token, { action, artifact, refs: ref }) },
        close: { keys: ['token'], execute: (store, { token }) => closeProjectUsage(store, token) },
        abort: { keys: ['token'], execute: (store, { token }) => abortProjectUsage(store, token) },
      };
      if (!Object.hasOwn(operations, operation)) throw new Error('Specify usage start, sections, add, close or abort.');
      const { keys, execute } = operations[operation];
      const values = options(usageArgs, ['project', ...keys]);
      if (operation !== 'start') required(values, ...keys);
      const store = openProject(resolveProject(values.project), { readOnly: operation === 'sections' });
      try {
        console.log(JSON.stringify(execute(store, values)));
      } finally {
        store.close();
      }
      return;
    }
    case 'init': {
      const values = options(args, ['project', 'out', 'file']);
      required(values, 'project', 'out');
      writeJson(values.out, draftCatalog(values.project, values.file), 'wx');
      return;
    }
    case 'demo':
    case 'eval': {
      const { importSuite, demoSuite } = await import('./eval.mjs');
      const values = command === 'demo'
        ? { ...options(args, ['out']), suite: demoSuite, executor: 'replay' }
        : options(args, ['suite', 'executor', 'out', 'codex', 'case', 'repeat', 'timeout', 'runtime-trace']);
      required(values, 'suite', 'executor', 'out');
      const { writeReport } = await import('./report.mjs');
      const store = openStore(join(values.out, 'events.sqlite'));
      try {
        importSuite(store, values.suite, values.executor, {
          codex: values.codex, onlyCase: values.case, repeat: values.repeat === undefined ? undefined : Number(values.repeat),
          timeout: values.timeout === undefined ? undefined : Number(values.timeout),
          runtimeTrace: values['runtime-trace'],
        });
        const snapshot = analyze(store.read());
        writeReport(join(values.out, 'report.html'), snapshot);
        writeJson(join(values.out, 'summary.json'), summarize(snapshot));
      } finally {
        store.close();
      }
      return;
    }
    case 'compare': {
      const { db, left, right, ...filters } = options(args, ['db', 'left', 'right', 'suite', 'project']);
      required({ db, left, right }, 'db', 'left', 'right');
      const store = openStore(db, { readOnly: true });
      try {
        const snapshot = analyze(store.read(), filters);
        console.log(JSON.stringify(selectComparison(snapshot, { left, right }), null, 2));
      } finally {
        store.close();
      }
      return;
    }
    case 'hook-config': {
      const { project, catalog, db, 'self-report': selfReport } = options(args, ['project', 'catalog', 'db', 'self-report']);
      required({ project, catalog, db }, 'project', 'catalog', 'db');
      const { hookConfig } = await import('./live.mjs');
      console.log(JSON.stringify(hookConfig(project, catalog, db, selfReport), null, 2));
      return;
    }
    case 'project-hook': {
      const values = options(args, ['project', 'client', 'generation']);
      const { collectBody } = await import('./live.mjs');
      const { recordProjectHook } = await import('./project-agents.mjs');
      let output;
      try {
        const body = await collectBody(process.stdin);
        if (body) output = recordProjectHook(JSON.parse(body.toString('utf8').replace(/^\uFEFF/, '')), {
          root: resolveProject(values.project), client: values.client, generation: values.generation,
        });
      } catch {
        console.error('Project hook could not record the event.');
      }
      console.log(JSON.stringify(output ?? {}));
      return;
    }
    case 'hook': {
      const values = options(args, ['project', 'catalog', 'db', 'self-report']);
      required(values, 'catalog', 'db');
      const { collectBody, recordHook } = await import('./live.mjs');
      let output;
      try {
        const raw = await collectBody(process.stdin);
        if (raw) output = recordHook(JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')), values);
        else console.error('Hook input exceeds the size limit.');
      } catch {
        console.error('Hook could not record the event.');
      }
      console.log(JSON.stringify(output ?? {}));
      return;
    }
    case 'otlp': {
      const { db, port } = options(args, ['db', 'port']);
      required({ db, port }, 'db', 'port');
      const { runOtlp } = await import('./live.mjs');
      await runOtlp(db, Number(port));
      return;
    }
    case 'mcp': {
      const { db, 'self-report': selfReport, 'reporting-only': reportingOnly } =
        options(args, ['db', 'self-report', 'reporting-only']);
      required({ db }, 'db');
      if (reportingOnly && !selfReport) throw new Error('The --reporting-only flag requires --self-report.');
      const { runMcp } = await import('./mcp.mjs');
      await runMcp(db, { selfReport, reportingOnly });
      return;
    }
    case 'view': {
      const { db, project, 'no-open': noOpen } = options(args, ['db', 'project', 'no-open']);
      if (db !== undefined && project !== undefined) throw new Error('Choose either --db or --project.');
      const root = db === undefined ? resolveProject(project) : undefined;
      if (root) openProject(root).close();
      const { runView } = await import('./view.mjs');
      await runView(db ?? projectDatabase(root), { noOpen });
      return;
    }
    case 'report': {
      const values = options(args, ['db', 'out', 'catalog', 'project']);
      required(values, 'out');
      if (values.db !== undefined && values.project !== undefined) throw new Error('Choose either --db or --project.');
      if (values.catalog !== undefined) required(values, 'db');
      const root = values.db === undefined ? resolveProject(values.project) : undefined;
      const db = values.db ?? projectDatabase(root);
      const { checkReportOutput, writeReport } = await import('./report.mjs');
      checkReportOutput(values.out, db);
      const store = root ? openProject(root) : openStore(db, { readOnly: !values.catalog });
      try {
        if (values.catalog) {
          const catalog = loadCatalog(values.catalog);
          store.putCatalog(catalog, { mode: 'project', project: catalog.project });
        }
        writeReport(values.out, analyze(store.read()));
      } finally {
        store.close();
      }
      return;
    }
    case 'summary': {
      const { db, 'document-key': documentKey, ...filters } = options(args, ['db', ...scopeFilters]);
      required({ db }, 'db');
      const store = openStore(db, { readOnly: true });
      try {
        console.log(JSON.stringify(summarize(analyze(store.read(), { ...filters, documentKey })), null, 2));
      } finally {
        store.close();
      }
      return;
    }
    case undefined:
    case '--help':
    case '-h':
      console.log(usage);
      return;
    case '--version':
      console.log(manifest.version);
      return;
    default:
      throw new Error(`Unknown command: ${command}\n${usage}`);
  }
}

try {
  await main(process.argv[2], process.argv.slice(3));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
