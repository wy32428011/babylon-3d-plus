/**
 * 室外 GPS / 北斗轨迹一键试跑器（按需动态 import() 懒加载，零 Babylon 渲染依赖）。
 *
 * 适用场景：
 * - 零 MQTT Broker 环境下，在编辑器运行预览态一键模拟室外 GPS 设备沿闭合环形路线巡航，
 *   自动穿越场景电子围栏（GeoJSON 矢量面 / LightWallFence 光墙围栏），端到端验收：
 *   实时经纬度投影 → 自动航向推算 → 轨迹尾迹 → 越界 3D 红色呼吸高亮 → 顶栏电子围栏告警胶囊。
 */

import { localMetersToGeo } from '../../../../electron/shared/geoTransform.ts';
import type { SceneGisConfig } from '../../../../electron/shared/sceneGisContract.ts';
import type { SceneDocument } from '../../../editor/model/SceneDocument.ts';
import {
  isGeoTelemetryCoordinateMode,
  resolveTelemetryGeoFieldKeys,
  type TelemetryCoordinateMode,
  type TelemetryGeoFieldMapping,
} from '../../../editor/model/telemetryBinding.ts';
import { ingestDeviceTelemetryMessage } from '../../mqtt/deviceTelemetry.ts';
import {
  collectLightWallFenceGeofences,
  type GeofencePolygon,
} from './gisGeofenceEvaluator.ts';

export type GisGeoSimulatorTarget = {
  readonly kind: 'static' | 'spawner';
  readonly entityId: string;
  readonly name: string;
  readonly sourceId: string;
  readonly deviceType: string;
  readonly assetCode: string;
  readonly spawnerCode?: string;
  readonly coordinateMode: 'geo-wgs84' | 'geo-gcj02';
  readonly geoFields?: TelemetryGeoFieldMapping;
};

export type GisGeoSimulatorStatus = {
  readonly running: boolean;
  readonly tickCount: number;
  readonly targetCount: number;
  readonly targetNames: readonly string[];
  readonly orbitCenter: { readonly x: number; readonly z: number };
  readonly innerRadiusMeters: number;
  readonly outerRadiusMeters: number;
  readonly summary: string;
};

export type GisGeoSimulatorOptions = {
  readonly sceneDocument: SceneDocument;
  readonly gisConfig: SceneGisConfig;
  readonly geoJsonFences?: readonly GeofencePolygon[];
  readonly intervalMs?: number;
  readonly pushLog?: (message: string) => void;
  readonly onStatusChange?: (status: GisGeoSimulatorStatus) => void;
};

/** 从场景文档收集所有已启用室外 GPS 坐标模式的静态实体与设备产生器作为试跑目标。 */
export function collectGeoSimulatorTargets(sceneDocument: SceneDocument): GisGeoSimulatorTarget[] {
  const targets: GisGeoSimulatorTarget[] = [];
  for (const entityId of sceneDocument.entityIds) {
    const entity = sceneDocument.entities[entityId];
    if (!entity) continue;

    const binding = entity.components.telemetryBinding;
    if (binding && binding.enabled !== false && isGeoTelemetryCoordinateMode(binding.coordinateMode)) {
      const assetCode = (binding.assetCode ?? entity.components.modelAsset?.assetCode ?? entity.id).trim();
      if (assetCode) {
        targets.push({
          kind: 'static',
          entityId: entity.id,
          name: entity.name || assetCode,
          sourceId: binding.sourceId.trim() || 'default',
          deviceType: binding.deviceType.trim().toLowerCase() || 'geo',
          assetCode,
          coordinateMode: binding.coordinateMode,
          geoFields: binding.geoFields,
        });
      }
    }

    const spawner = entity.components.deviceSpawner;
    if (spawner && spawner.templateEntityId && isGeoTelemetryCoordinateMode(spawner.coordinateMode)) {
      const template = sceneDocument.entities[spawner.templateEntityId];
      const devType = template?.components.telemetryBinding?.deviceType
        ?? template?.components.modelAsset?.dataDrivenConfig?.device.devType
        ?? 'agv';
      const spawnerCode = spawner.spawnerCode.trim();
      if (spawnerCode) {
        targets.push({
          kind: 'spawner',
          entityId: entity.id,
          name: `${entity.name || spawnerCode} (试跑车)`,
          sourceId: 'default',
          deviceType: devType.trim().toLowerCase() || 'agv',
          assetCode: `SIM_${spawnerCode}_01`,
          spawnerCode,
          coordinateMode: spawner.coordinateMode,
          geoFields: spawner.geoFields,
        });
      }
    }
  }
  return targets;
}

/** 围绕首个围栏（或锚点原点）自动计算既能进入围栏又能明显越界的椭圆/花瓣轨迹参数。 */
export function computeGeoSimulatorOrbit(
  fences: readonly GeofencePolygon[],
): { center: { x: number; z: number }; innerRadiusMeters: number; outerRadiusMeters: number } {
  const primary = fences.find((fence) => fence.outer.length >= 3);
  if (!primary) {
    return { center: { x: 0, z: 0 }, innerRadiusMeters: 20, outerRadiusMeters: 55 };
  }
  let minX = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;
  for (const pt of primary.outer) {
    if (pt.x < minX) minX = pt.x;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.z < minZ) minZ = pt.z;
    if (pt.z > maxZ) maxZ = pt.z;
  }
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const halfSpan = Math.max(8, Math.min(maxX - minX, maxZ - minZ) * 0.5);
  const maxSpan = Math.max(halfSpan, Math.hypot(maxX - minX, maxZ - minZ) * 0.5);
  return {
    center: { x: cx, z: cz },
    innerRadiusMeters: Math.max(3, halfSpan * 0.45),
    outerRadiusMeters: Math.max(maxSpan + 18, halfSpan * 1.65),
  };
}

/** 根据步序号计算目标在围绕围栏“内巡航 → 越界 → 回归”周期轨道上的局部米制点。 */
export function evaluateGeoSimulatorPoint(
  orbit: { center: { x: number; z: number }; innerRadiusMeters: number; outerRadiusMeters: number },
  angleRadians: number,
): { x: number; z: number } {
  // 2 瓣调制：每圈两次平滑驶出围栏、两次回归围栏内部
  const radialBlend = 0.5 - 0.5 * Math.cos(angleRadians * 2);
  const radius = orbit.innerRadiusMeters
    + (orbit.outerRadiusMeters - orbit.innerRadiusMeters) * radialBlend;
  return {
    x: orbit.center.x + Math.cos(angleRadians) * radius,
    z: orbit.center.z + Math.sin(angleRadians) * radius,
  };
}

function coordinateModeToCrs(mode: TelemetryCoordinateMode): 'WGS84' | 'GCJ02' {
  return mode === 'geo-gcj02' ? 'GCJ02' : 'WGS84';
}

/** 零 Broker 室外 GPS 轨迹一键试跑器控制器。 */
export class GisGeoTelemetrySimulator {
  private readonly targets: readonly GisGeoSimulatorTarget[];
  private readonly orbit: { center: { x: number; z: number }; innerRadiusMeters: number; outerRadiusMeters: number };
  private readonly intervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;
  private tickCount = 0;

  constructor(private readonly options: GisGeoSimulatorOptions) {
    this.targets = collectGeoSimulatorTargets(options.sceneDocument);
    const lightWalls = collectLightWallFenceGeofences(options.sceneDocument);
    const allFences = [...(options.geoJsonFences ?? []), ...lightWalls];
    this.orbit = computeGeoSimulatorOrbit(allFences);
    this.intervalMs = Math.max(150, Math.min(2000, Math.round(options.intervalMs ?? 450)));
  }

  getTargets(): readonly GisGeoSimulatorTarget[] {
    return this.targets;
  }

  getStatus(): GisGeoSimulatorStatus {
    return {
      running: this.running,
      tickCount: this.tickCount,
      targetCount: this.targets.length,
      targetNames: this.targets.map((item) => item.name),
      orbitCenter: { ...this.orbit.center },
      innerRadiusMeters: this.orbit.innerRadiusMeters,
      outerRadiusMeters: this.orbit.outerRadiusMeters,
      summary: this.targets.length === 0
        ? '未找到已启用室外 GPS 坐标模式的模型或设备产生器，请先在 Inspector 中为任意模型开启室外 GPS 定位。'
        : this.running
          ? `正在模拟 ${this.targets.length} 台室外 GPS 设备沿围栏内外巡航（已发 ${this.tickCount} 帧）。`
          : `已就绪 ${this.targets.length} 台室外 GPS 试跑设备。`,
    };
  }

  start(): GisGeoSimulatorStatus {
    if (this.running) return this.getStatus();
    if (this.targets.length === 0) {
      const status = this.getStatus();
      this.options.pushLog?.(status.summary);
      this.options.onStatusChange?.(status);
      return status;
    }
    this.running = true;
    this.tickCount = 0;
    this.options.pushLog?.(
      `[GPS 试跑] 已启动室外 GPS 轨迹模拟：共 ${this.targets.length} 台设备（${this.targets.map((t) => t.assetCode).join('、')}），将自动穿越电子围栏。`,
    );
    this.stepOnce();
    this.timer = setInterval(() => this.stepOnce(), this.intervalMs);
    if (typeof this.timer === 'object' && this.timer !== null && 'unref' in this.timer && typeof this.timer.unref === 'function') {
      this.timer.unref();
    }
    const status = this.getStatus();
    this.options.onStatusChange?.(status);
    return status;
  }

  /** 单步注入一帧 GPS EPV 遥测报文（便于单元测试确定性步进与真实定时器共用）。 */
  stepOnce(nowMs = Date.now()): void {
    if (!this.options.gisConfig.enabled || this.targets.length === 0) return;
    this.tickCount += 1;
    const baseAngle = (this.tickCount - 1) * ((Math.PI * 2) / 36);

    for (let idx = 0; idx < this.targets.length; idx += 1) {
      const target = this.targets[idx];
      const angle = baseAngle + (idx * Math.PI * 2) / Math.max(1, this.targets.length);
      const localPt = evaluateGeoSimulatorPoint(this.orbit, angle);
      const geo = localMetersToGeo(
        this.options.gisConfig.anchor,
        { x: localPt.x, y: 0, z: localPt.z },
        coordinateModeToCrs(target.coordinateMode),
      );
      const keys = resolveTelemetryGeoFieldKeys(target.geoFields);
      const lngKey = keys.longitude[0];
      const latKey = keys.latitude[0];
      const speedKey = keys.speed[0];
      const data: Array<{ e: string; p: string; v: string | number }> = [
        { e: target.assetCode, p: lngKey, v: geo.longitude },
        { e: target.assetCode, p: latKey, v: geo.latitude },
        { e: target.assetCode, p: speedKey, v: 6.5 },
      ];
      if (target.kind === 'spawner' && target.spawnerCode) {
        data.unshift({ e: target.assetCode, p: 's', v: target.spawnerCode });
      }
      const topic = `dt/factory/logistics/${target.deviceType}/${target.assetCode}/twindatadriven/joint`;
      ingestDeviceTelemetryMessage(
        topic,
        JSON.stringify({ ts: nowMs, seq: this.tickCount, data }),
        { receivedAt: nowMs },
      );
    }

    this.options.onStatusChange?.(this.getStatus());
  }

  stop(): void {
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (!this.running) return;
    this.running = false;
    // 为动态产生器模拟车发一条 offline 状态以自动回收试跑实例
    const nowMs = Date.now();
    for (const target of this.targets) {
      if (target.kind !== 'spawner') continue;
      const topic = `dt/factory/logistics/${target.deviceType}/${target.assetCode}/twindatadriven/joint`;
      ingestDeviceTelemetryMessage(
        topic,
        JSON.stringify({
          ts: nowMs,
          seq: this.tickCount + 1,
          data: [{ e: target.assetCode, p: 'status', v: 'offline' }],
        }),
        { receivedAt: nowMs },
      );
    }
    this.options.pushLog?.('[GPS 试跑] 已停止室外 GPS 轨迹模拟。');
    this.options.onStatusChange?.(this.getStatus());
  }

  dispose(): void {
    this.stop();
  }
}
