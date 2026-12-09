#!/usr/bin/env node
/**
 * Data build tool.
 *
 *   node scripts/data/build.mjs split [monolithDir]   cut the monolithic JSON (units.json, unitStats.json, buildings.json,
 *                                                     buildingVisuals.json, heroes.json, engineConfig.json) into the per-race layout
 *                                                     under src/data/ and regenerate src/data/dataFiles.generated.js.
 *                                                     monolithDir defaults to src/data (units.json in src/data/visuals/).
 *                                                     Use it to import a JSON exported from a lab (units.json exports).
 *   node scripts/data/build.mjs index                 after adding/removing data files by hand: regenerate src/data/dataFiles.generated.js
 *                                                     and add the new ids to shared/order.json (UI list order)
 *   node scripts/data/build.mjs check                 assemble the files on disk, run the cross-reference validation, print a summary
 *                                                     (exit code 1 on errors: use it in CI / before committing data changes)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { splitBundle, assembleBundle, SHARED_FILES } from '../../src/data/dataLayout.js';
import { validateRegistryState } from '../../src/tools/studio/healthCheck.js';
import { DATA_DIR, LAYOUT_DIRS, formatJson, readLayoutFromDisk, buildIndexContent } from './lib.mjs';

export { DATA_DIR, LAYOUT_DIRS, formatJson, readLayoutFromDisk, buildIndexContent };

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

export function writeIndex(files, dir = DATA_DIR) {
  fs.writeFileSync(path.join(dir, 'dataFiles.generated.js'), buildIndexContent(files));
}

function readMonolith(dir) {
  return {
    unitsVisuals: read(path.join(dir, 'visuals/units.json')),
    unitStats: read(path.join(dir, 'unitStats.json')),
    buildings: read(path.join(dir, 'buildings.json')),
    buildingVisuals: read(path.join(dir, 'buildingVisuals.json')),
    heroes: read(path.join(dir, 'heroes.json')),
    engineConfig: read(path.join(dir, 'engineConfig.json'))
  };
}

const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMainModule) {
  const cmd = process.argv[2] || 'check';
  if (cmd === 'split') {
    const from = path.resolve(process.argv[3] || DATA_DIR);
    if (!fs.existsSync(path.join(from, 'visuals/units.json'))) {
      console.error(`No monolithic units.json in ${from}.\nPut the exported files there (visuals/units.json, unitStats.json, buildings.json, buildingVisuals.json, heroes.json, engineConfig.json) and pass that folder:\n  node scripts/data/build.mjs split <folder>`);
      process.exit(1);
    }
    const files = splitBundle(readMonolith(from));
    for (const d of LAYOUT_DIRS) fs.rmSync(path.join(DATA_DIR, d), { recursive: true, force: true });
    for (const [rel, json] of Object.entries(files)) {
      const out = path.join(DATA_DIR, rel);
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, formatJson(json));
    }
    writeIndex(files);
    console.log(`split -> ${Object.keys(files).length} files under src/data/{races,bases,shared}`);
  } else if (cmd === 'index') {
    const files = readLayoutFromDisk();
    // keep shared/order.json complete: ids that were added by hand are appended, nothing is reordered
    const canonical = splitBundle(assembleBundle(files));
    const orderPath = SHARED_FILES.order;
    if (canonical[orderPath] && JSON.stringify(canonical[orderPath]) !== JSON.stringify(files[orderPath])) {
      files[orderPath] = canonical[orderPath];
      fs.writeFileSync(path.join(DATA_DIR, orderPath), formatJson(files[orderPath]));
      console.log('shared/order.json updated with the new ids');
    }
    writeIndex(files);
    console.log('index regenerated');
  } else if (cmd === 'migrate-layout') {
    const existing = readLayoutFromDisk();
    const assembled = assembleBundle(existing);
    const files = splitBundle(assembled);
    for (const [rel, json] of Object.entries(files)) {
      const out = path.join(DATA_DIR, rel);
      const nextText = formatJson(json);
      const prevText = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : null;
      if (prevText !== nextText) {
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, nextText);
      }
    }
    writeIndex(files);
    console.log(`migrated -> ${Object.keys(files).length} files`);
  } else if (cmd === 'check') {
    const b = assembleBundle(readLayoutFromDisk());
    console.log('units:', Object.keys(b.unitsVisuals.units).length, 'prefabs:', Object.keys(b.unitsVisuals.prefabs).length,
      'stats:', Object.keys(b.unitStats.units).length, 'buildings:', Object.keys(b.buildings.buildings).length, 'heroes:', Object.keys(b.heroes.heroes).length);
    const report = validateRegistryState(b);
    for (const i of (report.issues || []).filter((x) => x.level === 'error')) console.error('ERROR', i.area, '-', i.message);
    console.log(report.ok ? 'validation: OK' : `validation: ${report.counts?.error ?? '?'} error(s)`);
    if (!report.ok) process.exit(1);
  } else {
    console.error('unknown command', cmd); process.exit(1);
  }
}
