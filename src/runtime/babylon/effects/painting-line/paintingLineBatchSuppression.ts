export type PaintingLineSuppressionScope = 'static' | 'carrier';
type SuppressionChangeListener = (mesh: object, suppressed: boolean, scope: PaintingLineSuppressionScope) => void;

/** 记录已由涂装线静态或小车薄实例批次接管渲染的原网格，避免光照分类与阴影列表重复扫描。 */
const suppressedCarrierSourceMeshes = new WeakSet<object>();
let suppressionVersion = 0;
let staticSuppressionVersion = 0;
const suppressionListeners = new Set<SuppressionChangeListener>();

export function markPaintingLineCarrierSourceMeshSuppressed(
  mesh: object,
  suppressed: boolean,
  scope: PaintingLineSuppressionScope = 'carrier',
): void {
  const alreadySuppressed = suppressedCarrierSourceMeshes.has(mesh);
  if (suppressed === alreadySuppressed) return;
  if (suppressed) suppressedCarrierSourceMeshes.add(mesh);
  else suppressedCarrierSourceMeshes.delete(mesh);
  suppressionVersion += 1;
  if (scope === 'static') staticSuppressionVersion += 1;
  for (const listener of suppressionListeners) listener(mesh, suppressed, scope);
}

export function isPaintingLineCarrierSourceMeshSuppressed(mesh: object): boolean {
  return suppressedCarrierSourceMeshes.has(mesh);
}

export function getPaintingLineCarrierSuppressionVersion(): number {
  return suppressionVersion;
}

export function getPaintingLineStaticSuppressionVersion(): number {
  return staticSuppressionVersion;
}

export function subscribePaintingLineSuppressionChange(listener: SuppressionChangeListener): () => void {
  suppressionListeners.add(listener);
  return () => {
    suppressionListeners.delete(listener);
  };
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

type SceneMeshCollectionLike<TMesh extends { isDisposed(): boolean }> = {
  readonly meshes: readonly TMesh[];
  removeMesh(mesh: TMesh, recursive?: boolean): number;
  addMesh(mesh: TMesh): void;
};

/**
 * 按 scene.meshes 倒序移除目标网格，近似尾部弹出以降低批量移除时的数组搬移开销，
 * 同时保持父节点引用完整并触发 onMeshRemovedObservable 让阴影/折射列表自动清理。
 */
export function removeMeshesFromSceneFast<TMesh extends { isDisposed(): boolean }>(
  scene: SceneMeshCollectionLike<TMesh>,
  targets: ReadonlySet<TMesh>,
): Set<TMesh> {
  const removed = new Set<TMesh>();
  if (targets.size === 0) return removed;
  for (let index = scene.meshes.length - 1; index >= 0; index -= 1) {
    const mesh = scene.meshes[index];
    if (!mesh || !targets.has(mesh)) continue;
    if (scene.removeMesh(mesh, false) >= 0) {
      removed.add(mesh);
    }
  }
  return removed;
}

/** 将此前移出 scene.meshes 的未销毁源网格幂等放回场景。 */
export function restoreMeshesToScene<TMesh extends { isDisposed(): boolean }>(
  scene: SceneMeshCollectionLike<TMesh>,
  meshes: Iterable<TMesh>,
): void {
  let existing: Set<TMesh> | null = null;
  for (const mesh of meshes) {
    if (!mesh || mesh.isDisposed()) continue;
    existing ??= new Set(scene.meshes);
    if (existing.has(mesh)) continue;
    scene.addMesh(mesh);
    existing.add(mesh);
  }
}
