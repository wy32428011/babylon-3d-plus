import '@babylonjs/core/Meshes/thinInstanceMesh.js';
import { Material } from '@babylonjs/core/Materials/material.js';
import { ShaderMaterial } from '@babylonjs/core/Materials/shaderMaterial.js';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Frustum } from '@babylonjs/core/Maths/math.frustum.js';
import { Matrix, Quaternion, Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder.js';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder.js';
import type { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import type { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { ChartMarkerThemeScreen, ModelAssetTemplate } from '../../editor/model/components';
import type { Entity } from '../../editor/model/Entity';
import type { SceneDocument } from '../../editor/model/SceneDocument';
import type { DeviceFloatingBoardComponent } from '../../editor/model/deviceFloatingBoard';
import { matchesDeviceFloatingBoardTarget } from '../../editor/model/deviceFloatingBoardMatching';
import {
  DeviceBoardDataRuntime,
  type DeviceBoardDataRuntimeOptions,
  type DeviceBoardTargetInput,
} from '../effects/DeviceBoardDataRuntime';
import {
  DEVICE_BOARD_ATLAS_CAPACITY,
  DEVICE_BOARD_DEFAULT_DRAWS_PER_FRAME,
  DeviceFloatingBoardAtlas,
  type DeviceBoardAtlasLod,
} from './DeviceFloatingBoardAtlas';
import type { RuntimeWorldBounds } from './runtimeNodeGeometry';

export type FloatingBoardRuntimeDevice = {
  targetId: string;
  origin: 'scene' | 'generated';
  assetCode: string;
  deviceNo: string;
  deviceType: string;
  sourceId: string;
  spawnerCode: string;
  modelAsset?: Pick<ModelAssetTemplate, 'sourcePath' | 'sourceUrl' | 'dataPlatformModel'> | null;
  root: TransformNode;
  meshCount: number;
  visible: boolean;
  /** 仅首次就绪时延迟求值一次车顶包围盒，后续每帧走 O(1) 缓存偏移。 */
  measureWorldBounds: () => RuntimeWorldBounds | null;
};

export type DeviceFloatingBoardRuntimeHost = {
  isRuleVisible: (ruleEntityId: string) => boolean;
  listDevices: () => readonly FloatingBoardRuntimeDevice[];
  getSelectedTargetIds?: () => ReadonlySet<string>;
};

export type DeviceFloatingBoardScreenItem = {
  /** 唯一键：`ruleEntityId::targetId`，供对象池精准索引。 */
  key: string;
  ruleEntityId: string;
  targetId: string;
  assetCode: string;
  deviceNo: string;
  deviceType: string;
  worldCenter: Vector3;
  worldWidthMeters: number;
  worldHeightMeters: number;
  pixelWidth: number;
  pixelHeight: number;
  distanceMeters: number;
  priority: number;
  screen: ChartMarkerThemeScreen;
  interactionMode: DeviceFloatingBoardComponent['screenInteractionMode'];
  appearanceColor: string;
};

export type PickedDeviceFloatingBoard = {
  key: string;
  ruleEntityId: string;
  targetId: string;
  assetCode: string;
  deviceNo: string;
  deviceType: string;
  screen: ChartMarkerThemeScreen | null;
  interactionMode: DeviceFloatingBoardComponent['screenInteractionMode'];
};

type CachedTopOffset = {
  offsetX: number;
  topY: number;
  offsetZ: number;
  meshCount: number;
};

type ActiveBoardSlotInfo = {
  key: string;
  ruleEntityId: string;
  targetId: string;
  assetCode: string;
  deviceNo: string;
  deviceType: string;
  screen: ChartMarkerThemeScreen | null;
  interactionMode: DeviceFloatingBoardComponent['screenInteractionMode'];
};

export type DeviceFloatingBoardMetrics = {
  ruleCount: number;
  matchedDevices: number;
  visibleCardInstances: number;
  visibleStemInstances: number;
  screenCandidates: number;
  atlasAllocated: number;
  atlasTotalDraws: number;
  atlasTotalUploads: number;
};

const VERTEX_SHADER = `
precision highp float;
attribute vec3 position;
attribute vec2 uv;
attribute vec4 boardAnchor;
attribute vec4 boardSize;
attribute vec4 boardUv;
uniform mat4 view;
uniform mat4 projection;
uniform vec3 cameraPosition;
varying vec2 vUV;
varying float vVisible;
void main() {
  vVisible = boardSize.z;
  if (boardSize.z < 0.5) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    vUV = vec2(0.0);
    return;
  }
  vec3 center = boardAnchor.xyz;
  vec3 rightAxis;
  vec3 upAxis;
  if (boardAnchor.w < 0.5) {
    rightAxis = vec3(view[0][0], view[1][0], view[2][0]);
    upAxis = vec3(view[0][1], view[1][1], view[2][1]);
  } else {
    upAxis = vec3(0.0, 1.0, 0.0);
    vec3 toCam = vec3(cameraPosition.x - center.x, 0.0, cameraPosition.z - center.z);
    float lenSq = dot(toCam, toCam);
    vec3 forward = lenSq > 1e-6 ? normalize(toCam) : vec3(0.0, 0.0, 1.0);
    rightAxis = normalize(cross(upAxis, forward));
  }
  vec3 worldPos = center + rightAxis * (position.x * boardSize.x) + upAxis * (position.y * boardSize.y);
  gl_Position = projection * view * vec4(worldPos, 1.0);
  vUV = vec2(boardUv.x + uv.x * boardUv.z, boardUv.y + (1.0 - uv.y) * boardUv.w);
}
`;

const FRAGMENT_SHADER = `
precision highp float;
uniform sampler2D atlasTexture;
varying vec2 vUV;
varying float vVisible;
void main() {
  if (vVisible < 0.5) discard;
  vec4 color = texture2D(atlasTexture, vUV);
  if (color.a < 0.02) discard;
  gl_FragColor = color;
}
`;

const STEM_DIAMETER_METERS = 0.028;

/** 将矩阵按 float32 精度写入目标缓冲，仅在任一元素确实变化时返回 true，避免静止帧重复 GPU 上传。 */
function writeMatrixIfChanged(target: Float32Array, offset: number, matrix: Matrix): boolean {
  const source = matrix.m;
  let changed = false;
  for (let i = 0; i < 16; i += 1) {
    const next = Math.fround(source[i]);
    if (target[offset + i] !== next) {
      target[offset + i] = next;
      changed = true;
    }
  }
  return changed;
}

/** 将 vec4 按 float32 精度写入目标缓冲，仅在任一分量变化时返回 true。 */
function writeFloat4IfChanged(
  target: Float32Array,
  offset: number,
  x: number,
  y: number,
  z: number,
  w: number,
): boolean {
  const fx = Math.fround(x);
  const fy = Math.fround(y);
  const fz = Math.fround(z);
  const fw = Math.fround(w);
  let changed = false;
  if (target[offset] !== fx) {
    target[offset] = fx;
    changed = true;
  }
  if (target[offset + 1] !== fy) {
    target[offset + 1] = fy;
    changed = true;
  }
  if (target[offset + 2] !== fz) {
    target[offset + 2] = fz;
    changed = true;
  }
  if (target[offset + 3] !== fw) {
    target[offset + 3] = fw;
    changed = true;
  }
  return changed;
}

/**
 * 移动设备跟随立标运行时（Phase 3 核心引擎）：
 * - 按 deviceType 规则自动发现静态与动态产生器设备；
 * - 缓存车顶局部高度偏移，紧跟遥测驱动做 O(1) 零帧延迟同步；
 * - 全部轻量 3D 卡片合并为 1 个 ThinInstance GPU Billboard DrawCall（引线再 1 个 DrawCall）；
 * - 内置视锥裁剪、远/中/近 LOD 与中台大屏升级候选列表输出。
 */
export class DeviceFloatingBoardRuntime {
  private readonly atlas: DeviceFloatingBoardAtlas;
  private readonly dataRuntime: DeviceBoardDataRuntime;
  private readonly quadMesh: Mesh;
  private readonly quadMaterial: ShaderMaterial;
  private readonly stemMesh: Mesh;
  private readonly stemMaterial: StandardMaterial;
  private readonly heightCache = new WeakMap<TransformNode, CachedTopOffset>();
  private readonly frustumPlanes = Frustum.GetPlanes(Matrix.IdentityReadOnly);
  private readonly scratchMatrix = Matrix.Identity();
  private readonly scratchPos = new Vector3();
  private readonly scratchScale = new Vector3();
  private readonly scratchQuat = Quaternion.Identity();

  private rules: Array<{ entity: Entity; config: DeviceFloatingBoardComponent }> = [];
  private activeSlotInfos: ActiveBoardSlotInfo[] = [];
  private activeScreenItems: DeviceFloatingBoardScreenItem[] = [];
  private overlayManagedKeys = new Set<string>();
  private modelEntranceHidden = false;
  private disposed = false;

  // 预分配紧凑缓冲，避免 60 FPS 热循环频繁 GC
  private capacity = 64;
  private cardMatrixBuffer = new Float32Array(64 * 16);
  private cardAnchorBuffer = new Float32Array(64 * 4);
  private cardSizeBuffer = new Float32Array(64 * 4);
  private cardUvBuffer = new Float32Array(64 * 4);
  private stemMatrixBuffer = new Float32Array(64 * 16);

  private lastMatchedDevices = 0;
  private lastVisibleCards = 0;
  private lastVisibleStems = 0;

  // GPU ThinInstance 缓冲绑定与脏状态追踪：静止帧跳过全部重传与 subarray 分配
  private cardBuffersBound = false;
  private stemBuffersBound = false;
  private committedCardCount = 0;
  private committedStemCount = 0;
  private cardMatrixDirtyPending = false;
  private cardAnchorDirtyPending = false;
  private cardSizeDirtyPending = false;
  private cardUvDirtyPending = false;
  private stemMatrixDirtyPending = false;
  private lastStemAccentColor: string | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly host: DeviceFloatingBoardRuntimeHost,
    dataOptions: DeviceBoardDataRuntimeOptions = {},
  ) {
    this.atlas = new DeviceFloatingBoardAtlas(scene);
    this.dataRuntime = new DeviceBoardDataRuntime(dataOptions);

    this.quadMaterial = new ShaderMaterial(
      'device_floating_board_shader',
      scene,
      { vertexSource: VERTEX_SHADER, fragmentSource: FRAGMENT_SHADER },
      {
        attributes: ['position', 'uv', 'boardAnchor', 'boardSize', 'boardUv'],
        uniforms: ['view', 'projection', 'cameraPosition'],
        samplers: ['atlasTexture'],
        needAlphaBlending: true,
      },
    );
    this.quadMaterial.backFaceCulling = false;
    this.quadMaterial.disableDepthWrite = true;
    this.quadMaterial.transparencyMode = Material.MATERIAL_ALPHABLEND;
    const atlasTexture = this.atlas.getTexture();
    if (atlasTexture) this.quadMaterial.setTexture('atlasTexture', atlasTexture);

    this.quadMesh = CreatePlane('device_floating_board_batch', { width: 1, height: 1 }, scene);
    this.quadMesh.material = this.quadMaterial;
    this.quadMesh.alwaysSelectAsActiveMesh = true;
    this.quadMesh.isPickable = true;
    this.quadMesh.receiveShadows = false;
    this.quadMesh.metadata = { editorChartMarker: true, deviceFloatingBoardBatch: true };
    this.quadMesh.setEnabled(false);

    this.stemMaterial = new StandardMaterial('device_floating_board_stem_mat', scene);
    this.stemMaterial.disableLighting = true;
    this.stemMaterial.emissiveColor = Color3.FromHexString('#00cbe6');
    this.stemMaterial.alpha = 0.85;

    this.stemMesh = CreateCylinder(
      'device_floating_board_stem_batch',
      { height: 1, diameter: 1, tessellation: 8 },
      scene,
    );
    this.stemMesh.material = this.stemMaterial;
    this.stemMesh.alwaysSelectAsActiveMesh = true;
    this.stemMesh.isPickable = false;
    this.stemMesh.receiveShadows = false;
    this.stemMesh.metadata = { editorChartMarker: true, deviceFloatingBoardBatch: true };
    this.stemMesh.setEnabled(false);
  }

  /** 同步场景文档中的设备跟随立标规则（绝不写入或修改文档）。 */
  sync(document: SceneDocument): void {
    if (this.disposed) return;
    const nextRules: Array<{ entity: Entity; config: DeviceFloatingBoardComponent }> = [];
    const activeRuleIds = new Set<string>();
    for (const id of document.entityIds) {
      const entity = document.entities[id];
      const config = entity?.components.deviceFloatingBoard;
      if (!entity || !config) continue;
      nextRules.push({ entity, config });
      activeRuleIds.add(entity.id);
    }
    this.rules = nextRules;
    this.dataRuntime.disposeMissingRules(activeRuleIds);
    if (!nextRules.length) this.clearVisuals();
  }

  setModelEntranceHidden(hidden: boolean): void {
    if (this.disposed || this.modelEntranceHidden === hidden) return;
    this.modelEntranceHidden = hidden;
    if (hidden) {
      this.quadMesh.setEnabled(false);
      this.stemMesh.setEnabled(false);
    }
  }

  /** 由 Phase 4 的池化大屏覆盖层回写当前已就绪并接管显示的设备键，自动隐藏同车 3D 卡片防重影。 */
  setOverlayManagedTargetKeys(keys: ReadonlySet<string>): void {
    this.overlayManagedKeys = new Set(keys);
  }

  getActiveScreenBoardItems(): readonly DeviceFloatingBoardScreenItem[] {
    return this.activeScreenItems;
  }

  /** 支持 3D 场景点击拾取：由命中的 Mesh 和 thinInstanceIndex 反查具体设备与绑定大屏。 */
  resolvePickedBoard(mesh: AbstractMesh | null | undefined, thinInstanceIndex: number): PickedDeviceFloatingBoard | null {
    if (this.disposed || !mesh || mesh !== this.quadMesh) return null;
    if (!Number.isInteger(thinInstanceIndex) || thinInstanceIndex < 0 || thinInstanceIndex >= this.activeSlotInfos.length) {
      return null;
    }
    return this.activeSlotInfos[thinInstanceIndex] ?? null;
  }

  getMetrics(): DeviceFloatingBoardMetrics {
    const atlasStats = this.atlas.getStats();
    return {
      ruleCount: this.rules.length,
      matchedDevices: this.lastMatchedDevices,
      visibleCardInstances: this.lastVisibleCards,
      visibleStemInstances: this.lastVisibleStems,
      screenCandidates: this.activeScreenItems.length,
      atlasAllocated: atlasStats.allocated,
      atlasTotalDraws: atlasStats.totalDraws,
      atlasTotalUploads: atlasStats.totalUploads,
    };
  }

  /** 退出运行预览时清空全部运行时实例、槽位与在途请求，保留已同步规则。 */
  reset(): void {
    if (this.disposed) return;
    this.dataRuntime.disposeMissingRules(new Set());
    this.overlayManagedKeys.clear();
    this.clearVisuals();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.rules = [];
    this.activeSlotInfos = [];
    this.activeScreenItems = [];
    this.overlayManagedKeys.clear();
    this.dataRuntime.dispose();
    this.atlas.dispose();
    this.quadMesh.dispose(false, false);
    this.quadMaterial.dispose(false, false);
    this.stemMesh.dispose(false, false);
    this.stemMaterial.dispose(false, false);
  }

  /**
   * 每帧在遥测驱动更新完所有 AGV 坐标后立即调用：
   * 1. O(1) 计算车顶锚点与视锥/距离分级；
   * 2. 推动中台批量/单台低频定时同步（回放模式只读不发 HTTP）；
   * 3. 更新 1 DrawCall ThinInstance 缓冲区与分帧脏槽重绘。
   */
  update(nowMs = Date.now(), readOnlyReplay = false): void {
    if (this.disposed) return;
    if (this.rules.length === 0) {
      this.clearVisuals();
      return;
    }

    const devices = this.host.listDevices();
    const camera = this.scene.activeCamera;
    const cameraPos = camera?.globalPosition ?? null;
    if (camera) {
      Frustum.GetPlanesToRef(this.scene.getTransformMatrix(), this.frustumPlanes);
      this.quadMaterial.setVector3('cameraPosition', cameraPos!);
    }
    const selectedTargetIds = this.host.getSelectedTargetIds?.();

    const activeAtlasKeys = new Set<string>();
    const nextSlotInfos: ActiveBoardSlotInfo[] = [];
    const nextScreenItems: DeviceFloatingBoardScreenItem[] = [];
    let matchedCount = 0;
    let cardCount = 0;
    let stemCount = 0;
    let stemAccentColor: string | null = null;
    let cardMatrixDirty = false;
    let cardAnchorDirty = false;
    let cardSizeDirty = false;
    let cardUvDirty = false;
    let stemMatrixDirty = false;

    for (const { entity, config } of this.rules) {
      const ruleVisible = config.enabled && this.host.isRuleVisible(entity.id);
      if (!ruleVisible || (!config.targetModel && !config.deviceType.trim())) {
        this.dataRuntime.syncRule(entity.id, config, []);
        continue;
      }

      const worldWidth = config.worldWidthMeters;
      const worldHeight = worldWidth * (config.height / Math.max(1, config.width));
      const matchedEntries: Array<{
        key: string;
        device: FloatingBoardRuntimeDevice;
        anchorX: number;
        anchorY: number;
        anchorZ: number;
        centerX: number;
        centerY: number;
        centerZ: number;
        inFrustum: boolean;
        distanceMeters: number;
        selected: boolean;
      }> = [];
      const dataInputs: DeviceBoardTargetInput[] = [];

      for (const device of devices) {
        if (!device.visible || device.root.isDisposed()) continue;
        if (config.instanceSource === 'scene' && device.origin !== 'scene') continue;
        if (config.instanceSource === 'generated' && device.origin !== 'generated') continue;
        if (config.spawnerCode && device.origin === 'generated' && device.spawnerCode !== config.spawnerCode) continue;
        if (!matchesDeviceFloatingBoardTarget(config, { deviceType: device.deviceType, modelAsset: device.modelAsset })) continue;

        const topOffset = this.resolveCachedTopOffset(device);
        if (!device.root.isSynchronized() || (device.root as unknown as { _isDirty?: boolean })._isDirty) {
          device.root.computeWorldMatrix(true);
        }
        const rootWorld = device.root.getAbsolutePosition();
        const anchorX = rootWorld.x + topOffset.offsetX;
        const anchorY = rootWorld.y + topOffset.topY;
        const anchorZ = rootWorld.z + topOffset.offsetZ;
        const centerX = anchorX;
        const centerY = anchorY + config.floatHeight + worldHeight * 0.5;
        const centerZ = anchorZ;

        this.scratchPos.set(centerX, centerY, centerZ);
        const radius = Math.max(worldWidth, worldHeight) * 0.65;
        const inFrustum = camera ? this.isSphereInFrustum(this.scratchPos, radius) : true;
        const distanceMeters = cameraPos ? Vector3.Distance(cameraPos, this.scratchPos) : 0;
        const key = `${entity.id}::${device.targetId}`;

        matchedEntries.push({
          key,
          device,
          anchorX,
          anchorY,
          anchorZ,
          centerX,
          centerY,
          centerZ,
          inFrustum,
          distanceMeters,
          selected: Boolean(selectedTargetIds?.has(device.targetId)),
        });
        dataInputs.push({
          targetId: device.targetId,
          assetCode: device.assetCode,
          deviceNo: device.deviceNo,
          deviceType: device.deviceType,
          sourceId: device.sourceId,
          inFrustum,
          distanceMeters,
        });
      }

      matchedCount += matchedEntries.length;
      this.dataRuntime.syncRule(entity.id, config, dataInputs);

      // 选出本规则本帧允许升级为中台实时大屏的 Top N 候选项
      const ruleScreenKeys = new Set<string>();
      if ((config.displayMode === 'screen' || config.displayMode === 'hybrid') && config.screen && !this.modelEntranceHidden) {
        const candidates = matchedEntries
          .filter((item) => item.inFrustum && (
            config.displayMode === 'screen'
            || item.selected
            || item.distanceMeters <= config.lodNearMeters
          ))
          .sort((a, b) => {
            if (a.selected !== b.selected) return a.selected ? -1 : 1;
            return a.distanceMeters - b.distanceMeters;
          })
          .slice(0, config.maxActiveIframes);

        for (const [rank, candidate] of candidates.entries()) {
          ruleScreenKeys.add(candidate.key);
          nextScreenItems.push({
            key: candidate.key,
            ruleEntityId: entity.id,
            targetId: candidate.device.targetId,
            assetCode: candidate.device.assetCode,
            deviceNo: candidate.device.deviceNo,
            deviceType: candidate.device.deviceType,
            worldCenter: new Vector3(candidate.centerX, candidate.centerY, candidate.centerZ),
            worldWidthMeters: worldWidth,
            worldHeightMeters: worldHeight,
            pixelWidth: config.width,
            pixelHeight: config.height,
            distanceMeters: candidate.distanceMeters,
            priority: candidate.selected ? -1 : rank,
            screen: config.screen,
            interactionMode: config.screenInteractionMode,
            appearanceColor: config.appearanceColor,
          });
        }
      }

      // 渲染 3D 图集轻量卡片（含 screen 模式的加载占位/回退卡片，避免白屏闪烁）
      for (const item of matchedEntries) {
        const managedByLiveOverlay = ruleScreenKeys.has(item.key) && this.overlayManagedKeys.has(item.key);
        if (!item.inFrustum || this.modelEntranceHidden) continue;

        if (!managedByLiveOverlay) {
          const uv = this.atlas.acquireSlot(item.key);
          if (uv) {
            activeAtlasKeys.add(item.key);
            const lod: DeviceBoardAtlasLod = item.distanceMeters > config.lodFarMeters ? 'compact' : 'card';
            const resolved = this.dataRuntime.readDevice(entity.id, item.device, nowMs);
            this.atlas.scheduleDraw(item.key, {
              data: resolved,
              lod,
              backgroundColor: config.backgroundColor,
              appearance: config.appearance,
              appearanceColor: config.appearanceColor,
            });

            this.ensureCapacity(cardCount + 1);
            const displayW = lod === 'compact' ? worldWidth * 0.72 : worldWidth;
            const displayH = lod === 'compact' ? worldHeight * 0.56 : worldHeight;

            this.scratchPos.set(item.centerX, item.centerY, item.centerZ);
            this.scratchScale.set(displayW, displayH, 1);
            Matrix.ComposeToRef(this.scratchScale, this.scratchQuat, this.scratchPos, this.scratchMatrix);
            if (writeMatrixIfChanged(this.cardMatrixBuffer, cardCount * 16, this.scratchMatrix)) {
              cardMatrixDirty = true;
            }

            const base4 = cardCount * 4;
            if (
              writeFloat4IfChanged(
                this.cardAnchorBuffer,
                base4,
                item.centerX,
                item.centerY,
                item.centerZ,
                config.faceCamera === 'y' ? 1 : 0,
              )
            ) {
              cardAnchorDirty = true;
            }

            if (writeFloat4IfChanged(this.cardSizeBuffer, base4, displayW, displayH, 1, 0)) {
              cardSizeDirty = true;
            }

            if (writeFloat4IfChanged(this.cardUvBuffer, base4, uv.uMin, uv.vMin, uv.uSize, uv.vSize)) {
              cardUvDirty = true;
            }

            nextSlotInfos.push({
              key: item.key,
              ruleEntityId: entity.id,
              targetId: item.device.targetId,
              assetCode: item.device.assetCode,
              deviceNo: item.device.deviceNo,
              deviceType: item.device.deviceType,
              screen: config.screen,
              interactionMode: config.screenInteractionMode,
            });
            cardCount += 1;
          }
        }

        // 底部引导竖线（卡片模式和大屏模式共用，合并为 1 个 DrawCall）
        if (config.appearance === 'line' && config.appearanceColor !== 'transparent' && config.floatHeight > 0.02) {
          this.ensureCapacity(stemCount + 1);
          const stemMidY = item.anchorY + config.floatHeight * 0.5;
          this.scratchPos.set(item.anchorX, stemMidY, item.anchorZ);
          this.scratchScale.set(STEM_DIAMETER_METERS, config.floatHeight, STEM_DIAMETER_METERS);
          Matrix.ComposeToRef(this.scratchScale, this.scratchQuat, this.scratchPos, this.scratchMatrix);
          if (writeMatrixIfChanged(this.stemMatrixBuffer, stemCount * 16, this.scratchMatrix)) {
            stemMatrixDirty = true;
          }
          if (!stemAccentColor) stemAccentColor = config.appearanceColor;
          stemCount += 1;
        }
      }
    }

    // 推动中台异步定时取数（历史回放只读模式下不发外部 HTTP）
    if (!readOnlyReplay) {
      this.dataRuntime.tick(true, nowMs);
    }

    // 回收不再活跃或离开视野的槽位，并按单帧预算重绘脏卡片
    this.atlas.releaseUnused(activeAtlasKeys);
    this.atlas.flush(DEVICE_BOARD_DEFAULT_DRAWS_PER_FRAME);

    this.activeSlotInfos = nextSlotInfos;
    this.activeScreenItems = nextScreenItems;
    this.lastMatchedDevices = matchedCount;
    this.lastVisibleCards = cardCount;
    this.lastVisibleStems = stemCount;

    this.commitCardInstances(cardCount, cardMatrixDirty, cardAnchorDirty, cardSizeDirty, cardUvDirty);
    this.commitStemInstances(stemCount, stemAccentColor, stemMatrixDirty);
  }

  private resolveCachedTopOffset(device: FloatingBoardRuntimeDevice): CachedTopOffset {
    const cached = this.heightCache.get(device.root);
    if (cached && cached.meshCount === device.meshCount) return cached;
    const bounds = device.measureWorldBounds();
    if (!bounds) {
      return cached ?? { offsetX: 0, topY: 1, offsetZ: 0, meshCount: device.meshCount };
    }
    device.root.computeWorldMatrix(true);
    const rootPos = device.root.getAbsolutePosition();
    const computed: CachedTopOffset = {
      offsetX: (bounds.minimum.x + bounds.maximum.x) * 0.5 - rootPos.x,
      topY: Math.max(0.05, bounds.maximum.y - rootPos.y),
      offsetZ: (bounds.minimum.z + bounds.maximum.z) * 0.5 - rootPos.z,
      meshCount: device.meshCount,
    };
    this.heightCache.set(device.root, computed);
    return computed;
  }

  private isSphereInFrustum(center: Vector3, radius: number): boolean {
    for (let i = 0; i < 6; i += 1) {
      const plane = this.frustumPlanes[i];
      if (!plane) continue;
      if (plane.dotCoordinate(center) + radius < 0) return false;
    }
    return true;
  }

  private ensureCapacity(required: number): void {
    const bounded = Math.min(DEVICE_BOARD_ATLAS_CAPACITY, required);
    if (bounded <= this.capacity) return;
    let next = this.capacity;
    while (next < bounded) next *= 2;
    const nextMatrix = new Float32Array(next * 16);
    nextMatrix.set(this.cardMatrixBuffer);
    this.cardMatrixBuffer = nextMatrix;

    const nextAnchor = new Float32Array(next * 4);
    nextAnchor.set(this.cardAnchorBuffer);
    this.cardAnchorBuffer = nextAnchor;

    const nextSize = new Float32Array(next * 4);
    nextSize.set(this.cardSizeBuffer);
    this.cardSizeBuffer = nextSize;

    const nextUv = new Float32Array(next * 4);
    nextUv.set(this.cardUvBuffer);
    this.cardUvBuffer = nextUv;

    const nextStem = new Float32Array(next * 16);
    nextStem.set(this.stemMatrixBuffer);
    this.stemMatrixBuffer = nextStem;

    this.capacity = next;
    // 扩容后缓冲对象已替换，下次提交时须重新绑定完整缓冲到 GPU。
    this.cardBuffersBound = false;
    this.stemBuffersBound = false;
  }

  private commitCardInstances(
    count: number,
    matrixDirty: boolean,
    anchorDirty: boolean,
    sizeDirty: boolean,
    uvDirty: boolean,
  ): void {
    if (matrixDirty) this.cardMatrixDirtyPending = true;
    if (anchorDirty) this.cardAnchorDirtyPending = true;
    if (sizeDirty) this.cardSizeDirtyPending = true;
    if (uvDirty) this.cardUvDirtyPending = true;

    if (count <= 0 || this.modelEntranceHidden) {
      if (this.quadMesh.thinInstanceCount !== 0) this.quadMesh.thinInstanceCount = 0;
      if (this.quadMesh.isEnabled()) this.quadMesh.setEnabled(false);
      this.committedCardCount = 0;
      return;
    }

    if (!this.cardBuffersBound) {
      this.quadMesh.thinInstanceSetBuffer('matrix', this.cardMatrixBuffer, 16, false);
      this.quadMesh.thinInstanceSetBuffer('boardAnchor', this.cardAnchorBuffer, 4, false);
      this.quadMesh.thinInstanceSetBuffer('boardSize', this.cardSizeBuffer, 4, false);
      this.quadMesh.thinInstanceSetBuffer('boardUv', this.cardUvBuffer, 4, false);
      this.quadMesh.thinInstanceCount = count;
      this.quadMesh.thinInstanceRefreshBoundingInfo(false);
      this.cardBuffersBound = true;
      this.cardMatrixDirtyPending = false;
      this.cardAnchorDirtyPending = false;
      this.cardSizeDirtyPending = false;
      this.cardUvDirtyPending = false;
      this.committedCardCount = count;
      if (!this.quadMesh.isEnabled()) this.quadMesh.setEnabled(true);
      return;
    }

    const countChanged = count !== this.committedCardCount;
    const countExpanded = count > this.committedCardCount;
    if (countChanged) {
      this.quadMesh.thinInstanceCount = count;
    }
    if (this.cardMatrixDirtyPending || countExpanded) {
      this.quadMesh.thinInstanceBufferUpdated('matrix');
      if (this.quadMesh._thinInstanceDataStorage) {
        this.quadMesh._thinInstanceDataStorage.worldMatrices = null;
      }
      this.quadMesh.thinInstanceRefreshBoundingInfo(false);
      this.cardMatrixDirtyPending = false;
    } else if (countChanged) {
      if (this.quadMesh._thinInstanceDataStorage) {
        this.quadMesh._thinInstanceDataStorage.worldMatrices = null;
      }
      this.quadMesh.thinInstanceRefreshBoundingInfo(false);
    }
    if (this.cardAnchorDirtyPending) {
      this.quadMesh.thinInstanceBufferUpdated('boardAnchor');
      this.cardAnchorDirtyPending = false;
    }
    if (this.cardSizeDirtyPending) {
      this.quadMesh.thinInstanceBufferUpdated('boardSize');
      this.cardSizeDirtyPending = false;
    }
    if (this.cardUvDirtyPending) {
      this.quadMesh.thinInstanceBufferUpdated('boardUv');
      this.cardUvDirtyPending = false;
    }
    this.committedCardCount = count;
    if (!this.quadMesh.isEnabled()) this.quadMesh.setEnabled(true);
  }

  private commitStemInstances(count: number, accentColor: string | null, matrixDirty: boolean): void {
    if (matrixDirty) this.stemMatrixDirtyPending = true;

    if (count <= 0 || this.modelEntranceHidden) {
      if (this.stemMesh.thinInstanceCount !== 0) this.stemMesh.thinInstanceCount = 0;
      if (this.stemMesh.isEnabled()) this.stemMesh.setEnabled(false);
      this.committedStemCount = 0;
      return;
    }
    if (accentColor && accentColor !== this.lastStemAccentColor && /^#[0-9a-f]{6}$/i.test(accentColor)) {
      this.stemMaterial.emissiveColor = Color3.FromHexString(accentColor);
      this.lastStemAccentColor = accentColor;
    }

    if (!this.stemBuffersBound) {
      this.stemMesh.thinInstanceSetBuffer('matrix', this.stemMatrixBuffer, 16, false);
      this.stemMesh.thinInstanceCount = count;
      this.stemMesh.thinInstanceRefreshBoundingInfo(false);
      this.stemBuffersBound = true;
      this.stemMatrixDirtyPending = false;
      this.committedStemCount = count;
      if (!this.stemMesh.isEnabled()) this.stemMesh.setEnabled(true);
      return;
    }

    const countChanged = count !== this.committedStemCount;
    const countExpanded = count > this.committedStemCount;
    if (countChanged) {
      this.stemMesh.thinInstanceCount = count;
    }
    if (this.stemMatrixDirtyPending || countExpanded) {
      this.stemMesh.thinInstanceBufferUpdated('matrix');
      if (this.stemMesh._thinInstanceDataStorage) {
        this.stemMesh._thinInstanceDataStorage.worldMatrices = null;
      }
      this.stemMesh.thinInstanceRefreshBoundingInfo(false);
      this.stemMatrixDirtyPending = false;
    } else if (countChanged) {
      if (this.stemMesh._thinInstanceDataStorage) {
        this.stemMesh._thinInstanceDataStorage.worldMatrices = null;
      }
      this.stemMesh.thinInstanceRefreshBoundingInfo(false);
    }
    this.committedStemCount = count;
    if (!this.stemMesh.isEnabled()) this.stemMesh.setEnabled(true);
  }

  private clearVisuals(): void {
    this.activeSlotInfos = [];
    this.activeScreenItems = [];
    this.lastMatchedDevices = 0;
    this.lastVisibleCards = 0;
    this.lastVisibleStems = 0;
    this.committedCardCount = 0;
    this.committedStemCount = 0;
    this.atlas.releaseUnused(new Set());
    if (this.quadMesh.thinInstanceCount !== 0) this.quadMesh.thinInstanceCount = 0;
    if (this.quadMesh.isEnabled()) this.quadMesh.setEnabled(false);
    if (this.stemMesh.thinInstanceCount !== 0) this.stemMesh.thinInstanceCount = 0;
    if (this.stemMesh.isEnabled()) this.stemMesh.setEnabled(false);
  }
}
