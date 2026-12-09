import type { ModelAssetTemplate, ModelGeneratorTarget } from './components';
import { matchesModelTypeReference, modelTypePathKey } from '../../../electron/shared/modelTypeIdentity';
import { getClickEventModelResourceKey } from '../../../electron/shared/clickEventModelIdentity';
import { resolveTargetModelDeviceType, type DeviceFloatingBoardComponent } from './deviceFloatingBoard';

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** 规范化并比对设备类型；空配置不匹配任何设备，防止误把全场景挂满立标。 */
export function matchesDeviceFloatingBoardDeviceType(
  configuredType: string,
  candidateType: string | undefined | null,
): boolean {
  const expected = configuredType.trim().toLowerCase();
  const actual = (candidateType ?? '').trim().toLowerCase();
  if (!expected || !actual) return false;
  return expected === actual;
}

type BoardModelSource = Pick<ModelAssetTemplate, 'sourcePath' | 'sourceUrl' | 'dataPlatformModel'>;

function boardModelSourceKey(asset: BoardModelSource): string | undefined {
  if (asset.dataPlatformModel) return asset.dataPlatformModel.sourceKey;
  for (const candidate of [asset.sourcePath, asset.sourceUrl]) {
    const source = /(?:^|\/)\.babylon-editor\/scene-model-versions\/([a-f0-9]{64})\/[a-f0-9]{64}\//.exec(
      modelTypePathKey(candidate),
    )?.[1];
    if (source) return source;
  }
  return undefined;
}

function boardModelResourceKey(asset: BoardModelSource): string | null {
  const identity = asset.dataPlatformModel;
  return identity
    ? `${identity.kind}:${identity.resourceId}:${modelTypePathKey(identity.modelPath)}`
    : getClickEventModelResourceKey(asset.sourceUrl);
}

/** 比对目标模型资产身份（复用中台模型身份、固定版本来源与资源路径规则）。 */
export function matchesDeviceFloatingBoardTargetModel(
  candidateAsset: BoardModelSource | null | undefined,
  targetModel: ModelGeneratorTarget | null | undefined,
): boolean {
  if (!candidateAsset || !targetModel || targetModel.kind !== 'model') return false;
  const reference = targetModel.modelAsset;
  const sourceKey = boardModelSourceKey(candidateAsset);
  const targetSourceKey = boardModelSourceKey(reference);
  if (sourceKey && targetSourceKey && sourceKey !== targetSourceKey) return false;
  if (candidateAsset.dataPlatformModel && reference.dataPlatformModel) {
    return matchesModelTypeReference(candidateAsset, { identity: reference.dataPlatformModel });
  }
  if (matchesModelTypeReference(candidateAsset, { sourcePath: reference.sourcePath, sourceUrl: reference.sourceUrl })) {
    return true;
  }
  const resourceKey = boardModelResourceKey(candidateAsset);
  return resourceKey !== null && resourceKey === boardModelResourceKey(reference);
}

/** 统一判定设备是否命中跟随立标规则：优先匹配拖入的模型资产，并同时支持协议设备类型匹配。 */
export function matchesDeviceFloatingBoardTarget(
  config: Pick<DeviceFloatingBoardComponent, 'targetModel' | 'deviceType'>,
  candidate: {
    deviceType?: string | null;
    modelAsset?: BoardModelSource | null;
  },
): boolean {
  if (config.targetModel?.kind === 'model') {
    if (matchesDeviceFloatingBoardTargetModel(candidate.modelAsset, config.targetModel)) {
      return true;
    }
    const effectiveType = config.deviceType.trim() || resolveTargetModelDeviceType(config.targetModel);
    return effectiveType ? matchesDeviceFloatingBoardDeviceType(effectiveType, candidate.deviceType) : false;
  }
  return matchesDeviceFloatingBoardDeviceType(config.deviceType, candidate.deviceType);
}

/** 安全按点路径读取设备指标值；优先精确键，拒绝原型链属性。 */
export function readDeviceFloatingBoardField(
  fields: Record<string, unknown>,
  fieldPath: string,
): unknown {
  const path = fieldPath.trim();
  if (!path) return undefined;
  if (Object.hasOwn(fields, path)) return fields[path];
  let current: unknown = fields;
  for (const segment of path.split('.')) {
    if (
      DANGEROUS_KEYS.has(segment)
      || !current
      || typeof current !== 'object'
      || !Object.hasOwn(current, segment)
    ) {
      return undefined;
    }
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}
