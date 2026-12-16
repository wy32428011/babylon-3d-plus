import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { parsePaintingLineMap } from '../electron/shared/paintingLineMapParser.ts';

const packageArgument = process.argv.slice(2).find(argument => !argument.startsWith('--'));
const packagePath = path.resolve(packageArgument ?? 'SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体');
const write = process.argv.includes('--write');
const metadataPath = path.join(packagePath, 'meta.json');
const metadata = JSON.parse(await readFile(metadataPath, 'utf8'));
const unitScaleToMeters = ({ meter: 1, m: 1, centimeter: 0.01, cm: 0.01, millimeter: 0.001, mm: 0.001 })[metadata.lengthUnit ?? 'meter'];
if (!unitScaleToMeters) throw new Error('模型包 lengthUnit 无效。');
const entries = await readdir(packagePath);
const modelFile = entries.filter(name => name.toLowerCase().endsWith('.glb')).sort()[0];
if (!modelFile) throw new Error('模型包中未找到 GLB。');
const result = await parsePaintingLineMap(await readFile(path.join(packagePath, modelFile)), modelFile, {
  start: 'DC3',
  end: 'ST22',
  branches: { DC3: 'FB', DC4: 'FB', DC5: 'FS' },
}, unitScaleToMeters);
console.log(JSON.stringify({
  packagePath,
  modelFile,
  segments: result.declaration.segments.length,
  lines: result.declaration.segments.filter(segment => segment.geometry.kind === 'line').length,
  route: result.declaration.tracks[0].segmentIds,
  sourceGlbSha256: result.declaration.sourceGlbSha256,
  warnings: result.warnings,
  write,
}, null, 2));
if (write) await writeFile(metadataPath, `${JSON.stringify({ ...metadata, paintingLineMap: result.declaration }, null, 2)}\n`, 'utf8');
