/** 记录已由涂装线小车薄实例批次接管渲染的原网格，避免光照分类与阴影列表重复扫描。 */
const suppressedCarrierSourceMeshes = new WeakSet<object>();
let suppressionVersion = 0;

export function markPaintingLineCarrierSourceMeshSuppressed(mesh: object, suppressed: boolean): void {
  const alreadySuppressed = suppressedCarrierSourceMeshes.has(mesh);
  if (suppressed === alreadySuppressed) return;
  if (suppressed) suppressedCarrierSourceMeshes.add(mesh);
  else suppressedCarrierSourceMeshes.delete(mesh);
  suppressionVersion += 1;
}

export function isPaintingLineCarrierSourceMeshSuppressed(mesh: object): boolean {
  return suppressedCarrierSourceMeshes.has(mesh);
}

export function getPaintingLineCarrierSuppressionVersion(): number {
  return suppressionVersion;
}

type StaticHighlightHandler = (meshes: readonly unknown[]) => void;

const staticHighlightHandlers = new WeakMap<object, StaticHighlightHandler>();

export function registerPaintingLineStaticHighlightHandler(
  mapRoot: object,
  handler: StaticHighlightHandler,
): void {
  staticHighlightHandlers.set(mapRoot, handler);
}

export function unregisterPaintingLineStaticHighlightHandler(mapRoot: object): void {
  staticHighlightHandlers.delete(mapRoot);
}

export function setPaintingLineStaticHighlightOverride(
  mapRoot: object | null | undefined,
  meshes: readonly unknown[],
): void {
  if (!mapRoot) return;
  staticHighlightHandlers.get(mapRoot)?.(meshes);
}
