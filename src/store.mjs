import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { digest } from './catalog.mjs';
import { sealSelfReport, selfReportId } from './self-report.mjs';

const schemaVersion = 2;

export function openStore(filename, { readOnly = false } = {}) {
  if (!readOnly) mkdirSync(dirname(filename), { recursive: true });
  const db = new DatabaseSync(filename, { readOnly });
  function transaction(begin, work, undo) {
    db.exec(begin);
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      try {
        undo?.();
      } finally {
        db.exec('ROLLBACK');
      }
      throw error;
    }
  }
  const version = () => db.prepare('PRAGMA user_version').get().user_version;
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const existing = version();
    if (![1, schemaVersion].includes(existing) && (readOnly || existing !== 0)) {
      throw new Error(`Unsupported database version: ${existing}.`);
    }
    if (!readOnly) {
      db.exec('PRAGMA journal_mode = WAL');
      if (existing < schemaVersion) transaction('BEGIN IMMEDIATE', () => {
        const current = version();
        if (current === 0) db.exec(`
          CREATE TABLE catalogs (id TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT;
          CREATE TABLE runs (
            id TEXT PRIMARY KEY,
            catalog_id TEXT NOT NULL REFERENCES catalogs(id),
            payload TEXT NOT NULL
          ) STRICT;
          CREATE TABLE events (id TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT;
        `);
        if (current < schemaVersion) db.exec(`
          CREATE TABLE project_settings (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            payload TEXT NOT NULL
          ) STRICT;
          PRAGMA user_version = ${schemaVersion};
        `);
      });
    }
  } catch (error) {
    db.close();
    throw error;
  }
  function putCatalog(catalog, scope) {
    const id = digest(JSON.stringify([scope, catalog]));
    db.prepare('INSERT OR IGNORE INTO catalogs VALUES (?, ?)').run(id, JSON.stringify({ id, scope, catalog }));
    return id;
  }
  function event(id) {
    const row = db.prepare('SELECT payload FROM events WHERE id = ?').get(id);
    return row && JSON.parse(row.payload);
  }
  function catalog(id) {
    const row = db.prepare('SELECT payload FROM catalogs WHERE id = ?').get(id);
    return row && JSON.parse(row.payload);
  }
  function projectSettings() {
    if (version() < schemaVersion) return;
    const row = db.prepare('SELECT payload FROM project_settings WHERE id = 1').get();
    return row && JSON.parse(row.payload);
  }
  function matchesConnection(expected) {
    const active = projectSettings();
    return expected
      ? active?.enabled === true && active.root === expected.root &&
        active.mode === expected.mode && active.generation === expected.generation
      : !active;
  }
  function updateEvent(id, update) {
    const previous = event(id);
    const next = update(previous);
    if (next && next !== previous) saveEvent(next);
    return previous;
  }
  function saveEvent(event) {
    db.prepare(`INSERT INTO events VALUES (?, ?)
      ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`).run(event.id, JSON.stringify(event));
  }
  function reportContext(token) {
    const row = db.prepare(`
      SELECT e.payload AS context, c.payload AS catalog
      FROM events e JOIN runs r ON r.id = json_extract(e.payload, '$.runId')
      JOIN catalogs c ON c.id = r.catalog_id
      WHERE json_extract(e.payload, '$.kind') = 'selfReportContext'
        AND json_extract(e.payload, '$.reportToken') = ?
    `).get(token);
    if (!row) return;
    const { runId, actor, connection } = JSON.parse(row.context);
    if (!matchesConnection(connection)) return;
    const { id: catalogId, catalog } = JSON.parse(row.catalog);
    return { runId, actor, catalogId, catalog };
  }
  return {
    putCatalog,
    catalog,
    event,
    projectSettings,
    configureProject(root, prepare) {
      let undo;
      return transaction('BEGIN IMMEDIATE', () => {
        const previous = projectSettings();
        if (previous && previous.root !== root) throw new Error('The database belongs to another project.');
        const { attachment, applyFiles } = prepare(previous);
        if (!attachment && !previous?.enabled) {
          undo = applyFiles();
          return previous;
        }
        if (previous?.enabled) {
          const contexts = db.prepare(`
            SELECT payload FROM events
            WHERE json_extract(payload, '$.kind') = 'selfReportContext'
              AND json_extract(payload, '$.connection.generation') = ?
          `).all(previous.generation);
          for (const { payload } of contexts) {
            const context = JSON.parse(payload);
            updateEvent(selfReportId(context), (report) => sealSelfReport(context, report));
          }
        }
        let next;
        if (attachment) {
          const { catalog, ...settings } = attachment;
          const catalogId = putCatalog(catalog, { mode: 'project', project: catalog.project });
          next = { ...settings, catalogId, root, enabled: true };
        } else {
          next = { ...previous, enabled: false };
        }
        db.prepare(`INSERT INTO project_settings VALUES (1, ?)
          ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`).run(JSON.stringify(next));
        undo = applyFiles();
        return next;
      }, () => undo?.());
    },
    updateEvent(id, update, connection) {
      return transaction('BEGIN IMMEDIATE', () => matchesConnection(connection) ? updateEvent(id, update) : undefined);
    },
    reportContext(token) {
      return transaction('BEGIN', () => reportContext(token));
    },
    updateReport(token, update) {
      return transaction('BEGIN IMMEDIATE', () => {
        const context = reportContext(token);
        if (!context) return { error: 'Unknown self-report token.' };
        const { report, ...result } = update(context, event(selfReportId(context)));
        if (report) saveEvent(report);
        return result;
      });
    },
    write({ run, events = [], observation, connection }) {
      return transaction('BEGIN IMMEDIATE', () => {
        if (!matchesConnection(connection)) return false;
        if (run) {
          const previous = db.prepare('SELECT payload FROM runs WHERE id = ?').get(run.id);
          const pinned = previous ? JSON.parse(previous.payload) : null;
          const row = { status: 'incomplete', coverage: 'partial', ...pinned };
          for (const [key, value] of Object.entries(run)) if (value !== undefined) row[key] = value;
          // Pin the catalog on the first observation of this run.
          row.catalogId = pinned?.catalogId ?? row.catalogId;
          if (observation) {
            const { catalog: observedCatalog, scope, normalize } = observation;
            const activeCatalog = pinned ? catalog(pinned.catalogId).catalog : observedCatalog;
            const event = normalize(activeCatalog.classification);
            if (!event) return;
            row.catalogId ??= putCatalog(observedCatalog, scope);
            events = [event];
          }
          db.prepare(`INSERT INTO runs VALUES (?, ?, ?)
            ON CONFLICT(id) DO UPDATE SET payload = excluded.payload`).run(row.id, row.catalogId, JSON.stringify(row));
        }
        const insert = db.prepare('INSERT OR IGNORE INTO events VALUES (?, ?)');
        for (const event of events) insert.run(event.id, JSON.stringify(event));
        return true;
      });
    },
    read() {
      return transaction('BEGIN', () => {
        const catalogs = db.prepare('SELECT payload FROM catalogs ORDER BY rowid').all();
        const runs = db.prepare('SELECT payload FROM runs ORDER BY rowid').all();
        const events = db.prepare('SELECT payload FROM events ORDER BY rowid').all();
        return {
          catalogs: catalogs.map(({ payload }) => JSON.parse(payload)),
          runs: runs.map(({ payload }) => JSON.parse(payload)),
          events: events.map(({ payload }) => JSON.parse(payload))
            .filter(({ kind }) => kind !== 'selfReportReminder')
            .map((event) => {
              const { kind, runId, actor } = event;
              return kind === 'selfReportContext' ? { kind, runId, actor } : event;
            }),
        };
      });
    },
    close() {
      db.close();
    },
  };
}
