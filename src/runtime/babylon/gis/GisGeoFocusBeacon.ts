/**
 * `focusGeoPoint` 3D 地理定位脉冲光圈 + 指示柱 + 标题浮标（按需动态 import() 懒加载）。
 *
 * 行为契约：
 * - 展示 8 秒（最后 1.5 秒渐隐），到期自动释放全部 Babylon 资源；
 * - 新聚焦触发时自动替换清理前一个信标；
 * - 全部网格标记 `editorOverlay: true`、`doNotSerialize = true`、`isPickable = false`，零污染场景。
 */

import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Observer } from '@babylonjs/core/Misc/observable.js';
import type { Scene } from '@babylonjs/core/scene.js';

export type GisGeoFocusBeaconShowOptions = {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly label?: string;
  readonly radiusMeters?: number;
  readonly durationMs?: number;
};

const DEFAULT_DURATION_MS = 8_000;
const FADE_OUT_MS = 1_500;
const BEACON_METADATA = Object.freeze({ editorOverlay: true, gisGeoFocusBeacon: true });

function markBeaconMesh(mesh: Mesh): void {
  mesh.isPickable = false;
  mesh.checkCollisions = false;
  mesh.receiveShadows = false;
  mesh.doNotSerialize = true;
  mesh.metadata = { ...BEACON_METADATA };
}

/** 跨仓大屏 `focusGeoPoint` 聚焦时的 3D 脉冲定位信标管理器。 */
export class GisGeoFocusBeaconController {
  private root: TransformNode | null = null;
  private rings: Mesh[] = [];
  private ringMaterials: StandardMaterial[] = [];
  private meshes: Mesh[] = [];
  private materials: StandardMaterial[] = [];
  private textures: DynamicTexture[] = [];
  private observer: Observer<Scene> | null = null;
  private startedAtMs = 0;
  private durationMs = DEFAULT_DURATION_MS;
  private disposed = false;

  constructor(private readonly scene: Scene) {}

  show(options: GisGeoFocusBeaconShowOptions, nowMs = Date.now()): void {
    if (this.disposed || this.scene.isDisposed) return;
    this.clear();

    const durationMs = Math.max(1000, Math.min(30_000, Math.round(options.durationMs ?? DEFAULT_DURATION_MS)));
    this.durationMs = durationMs;
    this.startedAtMs = nowMs;

    const focusScale = Math.max(1, Math.min(25, (options.radiusMeters ?? 50) * 0.08));
    const root = new TransformNode('__gis_focus_geo_beacon_root__', this.scene);
    root.position.set(options.position.x, options.position.y, options.position.z);
    root.doNotSerialize = true;
    root.metadata = { ...BEACON_METADATA };
    this.root = root;

    // 1. 发光竖直指示柱 + 顶部核心光球
    const pillarHeight = focusScale * 3.8;
    const pillar = MeshBuilder.CreateCylinder(
      '__gis_focus_beacon_pillar__',
      { diameterTop: focusScale * 0.14, diameterBottom: focusScale * 0.28, height: pillarHeight, tessellation: 14 },
      this.scene,
    );
    pillar.parent = root;
    pillar.position.y = pillarHeight * 0.5;
    markBeaconMesh(pillar);

    const pillarMat = new StandardMaterial('__gis_focus_beacon_pillar_mat__', this.scene);
    pillarMat.disableLighting = true;
    pillarMat.emissiveColor = Color3.FromHexString('#38bdf8');
    pillarMat.alpha = 0.78;
    pillarMat.doNotSerialize = true;
    pillar.material = pillarMat;
    this.meshes.push(pillar);
    this.materials.push(pillarMat);

    const orb = MeshBuilder.CreateSphere(
      '__gis_focus_beacon_orb__',
      { diameter: focusScale * 0.7, segments: 12 },
      this.scene,
    );
    orb.parent = root;
    orb.position.y = pillarHeight;
    markBeaconMesh(orb);

    const orbMat = new StandardMaterial('__gis_focus_beacon_orb_mat__', this.scene);
    orbMat.disableLighting = true;
    orbMat.emissiveColor = Color3.FromHexString('#facc15');
    orbMat.alpha = 0.95;
    orbMat.doNotSerialize = true;
    orb.material = orbMat;
    this.meshes.push(orb);
    this.materials.push(orbMat);

    // 2. 双层水平扩散脉冲光圈
    for (let i = 0; i < 2; i += 1) {
      const ring = MeshBuilder.CreateTorus(
        `__gis_focus_beacon_ring_${i}`,
        { diameter: focusScale * 2.2, thickness: focusScale * 0.14, tessellation: 32 },
        this.scene,
      );
      ring.parent = root;
      ring.position.y = 0.15;
      markBeaconMesh(ring);

      const ringMat = new StandardMaterial(`__gis_focus_beacon_ring_mat_${i}`, this.scene);
      ringMat.disableLighting = true;
      ringMat.emissiveColor = i === 0
        ? Color3.FromHexString('#22d3ee')
        : Color3.FromHexString('#facc15');
      ringMat.alpha = 0.85;
      ringMat.doNotSerialize = true;
      ring.material = ringMat;

      this.rings.push(ring);
      this.ringMaterials.push(ringMat);
      this.meshes.push(ring);
      this.materials.push(ringMat);
    }

    // 3. 可选标题浮标（label）
    const cleanLabel = options.label?.trim();
    const canDrawLabel = Boolean(cleanLabel)
      && typeof document !== 'undefined'
      && !(this.scene.getEngine?.()?.constructor?.name ?? '').includes('NullEngine');
    if (cleanLabel && canDrawLabel) {
      const plane = MeshBuilder.CreatePlane(
        '__gis_focus_beacon_label__',
        { width: focusScale * 5.2, height: focusScale * 1.4 },
        this.scene,
      );
      plane.parent = root;
      plane.position.y = pillarHeight + focusScale * 1.45;
      plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
      markBeaconMesh(plane);

      const tex = new DynamicTexture('__gis_focus_beacon_label_tex__', { width: 384, height: 96 }, this.scene, true);
      tex.hasAlpha = true;
      const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
      ctx.clearRect(0, 0, 384, 96);
      ctx.fillStyle = 'rgba(6, 18, 38, 0.88)';
      ctx.fillRect(6, 8, 372, 80);
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 4;
      ctx.strokeRect(6, 8, 372, 80);
      ctx.fillStyle = '#fef08a';
      ctx.font = 'bold 28px "Segoe UI", "PingFang SC", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const displayLabel = cleanLabel.length > 20 ? `${cleanLabel.slice(0, 19)}…` : cleanLabel;
      ctx.fillText(displayLabel, 192, 48);
      tex.update();

      const labelMat = new StandardMaterial('__gis_focus_beacon_label_mat__', this.scene);
      labelMat.disableLighting = true;
      labelMat.emissiveTexture = tex;
      labelMat.opacityTexture = tex;
      labelMat.backFaceCulling = false;
      labelMat.doNotSerialize = true;
      plane.material = labelMat;

      this.meshes.push(plane);
      this.materials.push(labelMat);
      this.textures.push(tex);
    }

    this.observer = this.scene.onBeforeRenderObservable.add(() => {
      this.stepAnimation(Date.now());
    });
  }

  /** 推进一帧脉冲扩散与尾段渐隐动画；到期自动销毁。 */
  stepAnimation(nowMs: number): boolean {
    if (!this.root || this.disposed) return false;
    const elapsed = Math.max(0, nowMs - this.startedAtMs);
    if (elapsed >= this.durationMs) {
      this.clear();
      return false;
    }
    const remaining = this.durationMs - elapsed;
    const masterFade = remaining < FADE_OUT_MS ? Math.max(0, remaining / FADE_OUT_MS) : 1;

    for (let i = 0; i < this.rings.length; i += 1) {
      const cycle = ((elapsed / 1400) + i * 0.5) % 1;
      const scale = 0.45 + cycle * 2.1;
      this.rings[i].scaling.set(scale, 1, scale);
      this.ringMaterials[i].alpha = (1 - cycle) * 0.85 * masterFade;
    }
    for (const mat of this.materials) {
      if (this.ringMaterials.includes(mat)) continue;
      mat.alpha = Math.min(0.95, masterFade * 0.9);
    }
    return true;
  }

  isActive(): boolean {
    return this.root !== null && !this.root.isDisposed();
  }

  clear(): void {
    if (this.observer) {
      this.scene.onBeforeRenderObservable.remove(this.observer);
      this.observer = null;
    }
    for (const tex of this.textures) {
      try { tex.dispose(); } catch { /* ignore */ }
    }
    for (const mat of this.materials) {
      try { mat.dispose(true, false); } catch { /* ignore */ }
    }
    for (const mesh of this.meshes) {
      try { if (!mesh.isDisposed()) mesh.dispose(false, false); } catch { /* ignore */ }
    }
    if (this.root && !this.root.isDisposed()) {
      this.root.dispose(false, false);
    }
    this.root = null;
    this.rings = [];
    this.ringMaterials = [];
    this.meshes = [];
    this.materials = [];
    this.textures = [];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clear();
  }
}
