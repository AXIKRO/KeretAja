import fs from 'node:fs';
import path from 'node:path';
import { createReportsStore } from './reportsCore.js';

const TMP_FALLBACK_PATH = '/tmp/keretaja-reports.json';
let overrideStorePath = null;

function getPrimaryStorePath() {
  if (overrideStorePath) return overrideStorePath;
  if (process.env.REPORTS_STORE_PATH) return process.env.REPORTS_STORE_PATH;
  return path.join(process.cwd(), 'data', 'runtime', 'reports.json');
}

const fileAdapter = {
  load() {
    const pathsToTry = [getPrimaryStorePath(), TMP_FALLBACK_PATH];
    for (const filePath of pathsToTry) {
      try {
        if (fs.existsSync(filePath)) {
          const raw = fs.readFileSync(filePath, 'utf8');
          const parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) return parsed;
        }
      } catch {
        // try next path
      }
    }
    return [];
  },
  save(reports) {
    const serialized = JSON.stringify(reports, null, 2);
    const pathsToTry = [getPrimaryStorePath(), TMP_FALLBACK_PATH];
    for (const filePath of pathsToTry) {
      try {
        fs.mkdirSync(path.dirname(filePath), { recursive: true });
        fs.writeFileSync(filePath, serialized, 'utf8');
        return;
      } catch {
        // fallback to /tmp or memory-only on read-only FS
      }
    }
  },
};

const nodeStore = createReportsStore(fileAdapter);

export const listActiveReports = nodeStore.listActiveReports;
export const createReport = nodeStore.createReport;
export const voteReport = nodeStore.voteReport;
export const getActiveDelaysByLine = nodeStore.getActiveDelaysByLine;

export function resetReportsStoreForTest(customPath = null) {
  overrideStorePath = customPath;
  nodeStore.reset();
  if (customPath) {
    try {
      fs.mkdirSync(path.dirname(customPath), { recursive: true });
      fs.writeFileSync(customPath, '[]', 'utf8');
    } catch {
      // ignore if path not writable
    }
  }
}
