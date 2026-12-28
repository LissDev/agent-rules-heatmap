#!/usr/bin/env node
import { cpSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import manifest from '../package.json' with { type: 'json' };
import { loadCatalog } from './catalog.mjs';
import { hookConfig } from './live.mjs';

const pluginCli = '${PLUGIN_ROOT}/app/src/cli.mjs';

function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
}

function hookCommands(args) {
  const shellArgs = args.map((arg) => "'" + arg.replaceAll("'", "'\\''") + "'").join(' ');
  const windowsArgs = args.map((arg) => "'" + arg.replaceAll("'", "''") + "'").join(' ');
  const windowsScript = "& node (Join-Path $env:PLUGIN_ROOT 'app/src/cli.mjs') " + windowsArgs;
  return {
    command: `node "${pluginCli}" ${shellArgs}`,
    commandWindows: 'powershell.exe -NoProfile -NonInteractive -EncodedCommand ' +
      Buffer.from(windowsScript, 'utf16le').toString('base64'),
  };
}

function buildPlugin({ out, project, catalog, db }) {
  const root = realpathSync(project);
  const catalogPath = realpathSync(catalog);
  const dbPath = resolve(db);
  const instructions = loadCatalog(catalogPath);
  if (instructions.root && realpathSync(instructions.root) !== root) {
    throw new Error('The catalog belongs to another project.');
  }
  if (dbPath === catalogPath) throw new Error('Specify a separate SQLite file.');

  const marketplace = resolve(out);
  const source = `./plugins/${manifest.name}`;
  const plugin = join(marketplace, source);
  mkdirSync(dirname(marketplace), { recursive: true });
  mkdirSync(marketplace);
  writeJson(join(marketplace, '.agents/plugins/marketplace.json'), {
    name: 'heatmap-local',
    plugins: [{
      name: manifest.name,
      source: { source: 'local', path: source },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
      category: 'Productivity',
    }],
  });
  writeJson(join(plugin, 'plugin.json'), {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
    name: manifest.name, version: manifest.version, description: manifest.description,
  });

  const config = hookConfig(root, catalogPath, dbPath, true);
  const commands = hookCommands(['hook', '--project', root, '--catalog', catalogPath, '--db', dbPath, '--self-report']);
  for (const groups of Object.values(config.hooks)) {
    for (const group of groups) {
      group.hooks = group.hooks.map((handler) => ({ ...handler, ...commands }));
    }
  }
  writeJson(join(plugin, 'hooks/hooks.json'), config);
  writeJson(join(plugin, 'mcp.json'), {
    $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
    mcpServers: {
      agent_rules_heatmap: {
        type: 'stdio', command: 'node', args: [pluginCli, 'mcp', '--db', dbPath, '--self-report', '--reporting-only'],
        cwd: '${PLUGIN_ROOT}',
      },
    },
  });
  cpSync(new URL('../codex-plugin/skills', import.meta.url), join(plugin, 'skills'), { recursive: true });
  cpSync(new URL('./', import.meta.url), join(plugin, 'app/src'), { recursive: true });
  cpSync(new URL('../package.json', import.meta.url), join(plugin, 'app/package.json'));
}

try {
  const { values } = parseArgs({
    options: Object.fromEntries(['out', 'project', 'catalog', 'db'].map((key) => [key, { type: 'string' }])),
  });
  for (const key of ['out', 'project', 'catalog', 'db']) {
    if (!values[key]) throw new Error(`Specify --${key}.`);
  }
  buildPlugin(values);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
