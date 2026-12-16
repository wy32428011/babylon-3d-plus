import { parentPort, workerData } from 'node:worker_threads';
import { promises as fs } from 'node:fs';
import { parsePaintingLineMap } from '../shared/paintingLineMapParser.ts';
import type { PaintingLineMapRouteSelection } from '../shared/paintingLineMapContract.js';

const input = workerData as {
  modelFilePath: string;
  unitScaleToMeters: number;
  route: PaintingLineMapRouteSelection;
};
try {
  const before = await fs.stat(input.modelFilePath);
  const bytes = await fs.readFile(input.modelFilePath);
  const result = await parsePaintingLineMap(bytes, input.modelFilePath.split(/[\\/]/).pop() ?? '', input.route, input.unitScaleToMeters);
  const after = await fs.stat(input.modelFilePath);
  if (before.size !== after.size || before.mtimeMs !== after.mtimeMs || before.ino !== after.ino) {
    throw new Error('解析期间 GLB 发生变化，请重新执行解析。');
  }
  parentPort?.postMessage({ ok: true, result });
} catch (error) {
  parentPort?.postMessage({ ok: false, message: error instanceof Error ? error.message : String(error) });
} finally {
  parentPort?.close();
}
