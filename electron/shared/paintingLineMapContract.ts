export type PaintingLineMapPoint = { x: number; y: number; z: number };

export type PaintingLineMapGeometry = {
  kind: 'line' | 'composite';
  path: string;
};

export function encodePaintingLinePath(points: readonly PaintingLineMapPoint[]): string {
  return points.map(point => [point.x, point.y, point.z]
    .map(value => Object.is(value, -0) ? '0' : value.toFixed(9)).join(',')).join(';');
}

export function decodePaintingLinePath(path: string): PaintingLineMapPoint[] | null {
  if (!path || path.length > 500000) return null;
  const records = path.split(';');
  if (records.length < 2 || records.length > 50000) return null;
  const points: PaintingLineMapPoint[] = [];
  for (const record of records) {
    const coordinates = record.split(',');
    if (coordinates.length !== 3 || coordinates.some(value => !/^-?(?:0|[1-9]\d*)(?:\.\d{1,9})?$/.test(value))) return null;
    const values = coordinates.map(Number);
    if (!values.every(value => Number.isFinite(value) && Math.abs(value) <= 1000000)) return null;
    points.push({ x: values[0], y: values[1], z: values[2] });
  }
  return points;
}

export type PaintingLineMapSegment = {
  id: string;
  sourceNode: string;
  from: string;
  to: string;
  kind: 'segment' | 'junction';
  branch?: 'FB' | 'FS';
  geometry: PaintingLineMapGeometry;
};

export type PaintingLineMapTrack = {
  id: string;
  name: string;
  closed: boolean;
  segmentIds: string[];
};

export type PaintingLineMapDeclaration = {
  version: 2;
  kind: 'carry-track-business-graph';
  parserVersion: 1;
  sourceNode: string;
  sourceGlbFile: string;
  sourceGlbSha256: string;
  referenceLayer: 'lower';
  coordinateSpace: 'normalized-model-meters';
  segments: PaintingLineMapSegment[];
  tracks: PaintingLineMapTrack[];
};

export type PaintingLineMapRouteSelection = {
  start: string;
  end: string;
  branches: Record<string, 'FB' | 'FS'>;
};

export type PaintingLineMapParseRequest = {
  packagePath: string;
  route: PaintingLineMapRouteSelection;
};

export type PaintingLineMapParseResult = {
  asset: import('../types.js').AssetEntry;
  declaration: PaintingLineMapDeclaration;
  warnings: string[];
  refreshed: boolean;
};

export type PaintingLineMapExportRequest = {
  packagePath: string;
  expectedSourceGlbSha256: string;
};

export type PaintingLineMapExportResult = {
  canceled: boolean;
  filePath: string | null;
};
