/**
 * Dev-only Vite plugin & atomic disk writer for Kings Lands game data (`src/data/{races,bases,shared}`).
 * Never included in production builds (`apply: 'serve'`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { splitBundle, assembleBundle } from '../../src/data/dataLayout.js';
import { DATA_DIR, LAYOUT_DIRS, formatJson, readLayoutFromDisk, buildIndexContent } from './lib.mjs';

export const DATA_ENDPOINT_PATH = '/__kings_lands/data';

const ALLOWED_SECTIONS = new Set([
  'unitsVisuals',
  'unitStats',
  'buildings',
  'buildingVisuals',
  'buildingSkins',
  'heroes',
  'weaponTypes',
  'linearStructures',
  'engineConfig'
]);

const SAFE_REL_PATH_RE = /^(races|bases|shared)\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.json$/;
const MAX_BODY_BYTES = 64 * 1024 * 1024;

export function assertSafeDataRelPath(relPath, dataDir = DATA_DIR) {
  if (typeof relPath !== 'string' || !SAFE_REL_PATH_RE.test(relPath)) {
    throw new Error(`Unsafe data file path rejected: "${String(relPath)}"`);
  }
  const topDir = relPath.split('/')[0];
  if (!LAYOUT_DIRS.includes(topDir)) {
    throw new Error(`Data file path outside allowed directories: "${relPath}"`);
  }
  const allowedBase = path.resolve(dataDir, topDir);
  const resolved = path.resolve(dataDir, relPath);
  if (resolved !== allowedBase && !resolved.startsWith(allowedBase + path.sep)) {
    throw new Error(`Path traversal rejected: "${relPath}"`);
  }
  return resolved;
}

function writeFileAtomic(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 8)}`;
  try {
    fs.writeFileSync(tmpPath, content, 'utf8');
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch (_) {}
    throw err;
  }
}

/**
 * Applies partial `sections` onto the current data files in `dataDir`, splits via `splitBundle`,
 * writes ONLY files whose formatted JSON changed (atomically), removes obsolete files in allowed dirs,
 * and updates `dataFiles.generated.js` only if the set of paths changed.
 */
export function applyDataSectionsToDisk(sections, { dataDir = DATA_DIR, unsafePathCheckOnly = null } = {}) {
  if (!sections || typeof sections !== 'object' || Array.isArray(sections)) {
    const err = new Error('Payload "sections" must be a non-null object.');
    err.statusCode = 400;
    throw err;
  }

  if (unsafePathCheckOnly) {
    assertSafeDataRelPath(unsafePathCheckOnly, dataDir);
  }

  const submittedKeys = Object.keys(sections);
  if (submittedKeys.length === 0) {
    return { ok: true, written: [], deleted: [], indexUpdated: false };
  }
  for (const key of submittedKeys) {
    if (!ALLOWED_SECTIONS.has(key)) {
      const err = new Error(`Unknown or disallowed data section: "${key}"`);
      err.statusCode = 400;
      throw err;
    }
  }

  const diskFiles = readLayoutFromDisk(dataDir);
  const currentBundle = assembleBundle(diskFiles);
  const nextBundle = { ...currentBundle };
  for (const key of submittedKeys) {
    if (key === 'buildingSkins' && (sections[key] === null || sections[key] === undefined)) {
      delete nextBundle.buildingSkins;
    } else {
      nextBundle[key] = sections[key];
    }
  }

  const nextFiles = splitBundle(nextBundle);

  // Validate EVERY target path before performing any filesystem write or delete
  const validatedTargets = [];
  for (const [relPath, json] of Object.entries(nextFiles)) {
    const absPath = assertSafeDataRelPath(relPath, dataDir);
    validatedTargets.push({ relPath, absPath, content: formatJson(json) });
  }
  const obsoletePaths = [];
  for (const oldRel of Object.keys(diskFiles)) {
    if (!(oldRel in nextFiles)) {
      const absPath = assertSafeDataRelPath(oldRel, dataDir);
      obsoletePaths.push({ relPath: oldRel, absPath });
    }
  }

  const written = [];
  for (const { relPath, absPath, content } of validatedTargets) {
    const prevContent = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : null;
    if (prevContent !== content) {
      writeFileAtomic(absPath, content);
      written.push(relPath);
    }
  }

  const deleted = [];
  for (const { relPath, absPath } of obsoletePaths) {
    if (fs.existsSync(absPath)) {
      fs.unlinkSync(absPath);
      deleted.push(relPath);
    }
  }

  const prevSet = Object.keys(diskFiles).sort().join('\n');
  const nextSet = Object.keys(nextFiles).sort().join('\n');
  let indexUpdated = false;
  if (prevSet !== nextSet) {
    const indexPath = path.join(dataDir, 'dataFiles.generated.js');
    const nextIndex = buildIndexContent(nextFiles);
    const prevIndex = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : null;
    if (prevIndex !== nextIndex) {
      writeFileAtomic(indexPath, nextIndex);
      indexUpdated = true;
    }
  }

  return { ok: true, written, deleted, indexUpdated };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let bytes = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      bytes += chunk.length;
      if (bytes > MAX_BODY_BYTES) {
        const err = new Error('Payload too large');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (_) {
        const err = new Error('Invalid JSON payload');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

export function createDataMiddleware({
  dataDir = DATA_DIR,
  onFilesWritten = null
} = {}) {
  let writeChain = Promise.resolve();

  return async function kingsLandsDataMiddleware(req, res, next) {
    const reqUrl = (req.url || '').split('?')[0];
    if (reqUrl !== DATA_ENDPOINT_PATH) return next();

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');

    if (req.method === 'GET' || req.method === 'HEAD') {
      res.statusCode = 200;
      res.end(req.method === 'HEAD' ? '' : JSON.stringify({ ok: true, writable: true, mode: 'dev' }));
      return;
    }

    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.end(JSON.stringify({ ok: false, error: 'Method Not Allowed' }));
      return;
    }

    try {
      const body = await readJsonBody(req);
      if (body && typeof body.path === 'string') {
        // Explicit check if caller tries to specify an arbitrary file path
        assertSafeDataRelPath(body.path, dataDir);
      }
      const sections = body?.sections;
      const run = writeChain.then(() =>
        applyDataSectionsToDisk(sections, { dataDir })
      );
      writeChain = run.catch(() => {});
      const result = await run;
      if (onFilesWritten && (result.written.length || result.deleted.length || result.indexUpdated)) {
        onFilesWritten(result);
      }
      res.statusCode = 200;
      res.end(JSON.stringify(result));
    } catch (err) {
      const code = err?.statusCode || (/rejected|outside|disallowed/i.test(err?.message) ? 400 : 500);
      res.statusCode = code;
      res.end(JSON.stringify({ ok: false, error: err?.message || 'Write failed' }));
    }
  };
}

export function kingsLandsDataPlugin({ dataDir = DATA_DIR } = {}) {
  const resolvedDataDir = path.resolve(dataDir);
  let suppressReloadUntil = 0;

  const invalidateChanged = (server, result) => {
    suppressReloadUntil = Date.now() + 2000;
    const rels = [...(result.written || []), ...(result.deleted || [])];
    if (result.indexUpdated) rels.push('dataFiles.generated.js');
    for (const rel of rels) {
      const absPath = path.resolve(resolvedDataDir, rel);
      const mods = server.moduleGraph?.getModulesByFile(absPath);
      if (mods) {
        for (const mod of mods) server.moduleGraph.invalidateModule(mod);
      }
    }
  };

  return {
    name: 'kings-lands-dev-data-writer',
    apply: 'serve',
    configureServer(server) {
      // Suppress Vite full-page reloads during/immediately after endpoint writes to src/data/
      if (server.ws && typeof server.ws.send === 'function') {
        const origSend = server.ws.send.bind(server.ws);
        server.ws.send = (payload, ...rest) => {
          if (
            Date.now() < suppressReloadUntil &&
            payload &&
            typeof payload === 'object' &&
            payload.type === 'full-reload'
          ) {
            return;
          }
          return origSend(payload, ...rest);
        };
      }

      server.middlewares.use(
        createDataMiddleware({
          dataDir: resolvedDataDir,
          onFilesWritten: (result) => invalidateChanged(server, result)
        })
      );
    },
    handleHotUpdate(ctx) {
      const file = path.resolve(ctx.file || '');
      if (file.startsWith(resolvedDataDir + path.sep) && Date.now() < suppressReloadUntil) {
        // Already invalidated in moduleGraph for the next page load; keep the active lab open.
        return [];
      }
      return undefined;
    }
  };
}
