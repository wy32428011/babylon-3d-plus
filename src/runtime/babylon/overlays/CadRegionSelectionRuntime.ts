import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { CadSelectionRegionBoundsMeters } from '../../../../electron/shared/editorAgent';

const SELECTION_OVERLAY_METADATA = Object.freeze({
  editorOverlay: true,
  cadAgentRegionSelection: true,
});

function configureSelectionMesh(mesh: AbstractMesh, root: TransformNode): void {
  mesh.parent = root;
  mesh.isPickable = false;
  mesh.checkCollisions = false;
  mesh.receiveShadows = false;
  mesh.doNotSerialize = true;
  mesh.metadata = { ...SELECTION_OVERLAY_METADATA };
}

/**
 * CAD 区域框选 3D 视口临时覆盖层运行时：
 * - 拖拽阶段复用单位 1×1 地垫与立体双层围栏通过 scaling/position 零分配实时更新，确保 60fps 零卡顿；
 * - 锁定阶段叠加悬浮尺寸铭牌（NullEngine/无 Canvas2D 自动安全跳过）；
 * - 严格标记 `editorOverlay: true`、`isPickable: false`、`doNotSerialize: true`，绝不写入 SceneDocument 或污染阴影/烘焙。
 */
export class CadRegionSelectionRuntime {
  private readonly scene: Scene;
  private root: TransformNode | null = null;
  private padMesh: Mesh | null = null;
  private padMaterial: StandardMaterial | null = null;
  private fenceMesh: Mesh | null = null;
  private labelPlane: Mesh | null = null;
  private labelMaterial: StandardMaterial | null = null;
  private labelTexture: DynamicTexture | null = null;
  private currentMode: 'dragging' | 'selected' | null = null;
  private lastLabelSignature = '';

  public constructor(scene: Scene) {
    this.scene = scene;
  }

  public isVisible(): boolean {
    return this.root !== null && !this.root.isDisposed();
  }

  public getMode(): 'dragging' | 'selected' | null {
    return this.currentMode;
  }

  private ensureBaseGeometry(): boolean {
    if (this.scene.isDisposed) return false;
    if (this.root && !this.root.isDisposed() && this.padMesh && this.fenceMesh) {
      return true;
    }

    const root = new TransformNode('__cadAgentRegionSelectionRoot', this.scene);
    root.doNotSerialize = true;
    root.metadata = { ...SELECTION_OVERLAY_METADATA };
    this.root = root;

    const padMat = new StandardMaterial('__cadRegionSelectionPadMat', this.scene);
    padMat.disableLighting = true;
    padMat.emissiveColor = Color3.FromHexString('#10b981');
    padMat.diffuseColor = Color3.Black();
    padMat.specularColor = Color3.Black();
    padMat.alpha = 0.2;
    padMat.backFaceCulling = false;
    padMat.zOffset = -3;
    this.padMaterial = padMat;

    const padMesh = MeshBuilder.CreateGround(
      '__cadRegionSelectionPad',
      { width: 1, height: 1 },
      this.scene,
    );
    padMesh.material = padMat;
    configureSelectionMesh(padMesh, root);
    this.padMesh = padMesh;

    // 单位 [-0.5, 0.5] × [0, 1] × [-0.5, 0.5] 双层立体选框 + 四角立柱 + 底部对角标线
    const h = 0.5;
    const lines: Vector3[][] = [
      [
        new Vector3(-h, 0, -h),
        new Vector3(h, 0, -h),
        new Vector3(h, 0, h),
        new Vector3(-h, 0, h),
        new Vector3(-h, 0, -h),
      ],
      [
        new Vector3(-h, 1, -h),
        new Vector3(h, 1, -h),
        new Vector3(h, 1, h),
        new Vector3(-h, 1, h),
        new Vector3(-h, 1, -h),
      ],
      [new Vector3(-h, 0, -h), new Vector3(-h, 1, -h)],
      [new Vector3(h, 0, -h), new Vector3(h, 1, -h)],
      [new Vector3(h, 0, h), new Vector3(h, 1, h)],
      [new Vector3(-h, 0, h), new Vector3(-h, 1, h)],
      // 地面十字中心辅助线
      [new Vector3(-h, 0.01, 0), new Vector3(h, 0.01, 0)],
      [new Vector3(0, 0.01, -h), new Vector3(0, 0.01, h)],
    ];
    const lineColor = new Color4(0.16, 0.92, 0.68, 0.98);
    const crossColor = new Color4(0.22, 0.82, 0.96, 0.45);
    const colors = lines.map((seg, idx) =>
      seg.map(() => (idx >= 6 ? crossColor : lineColor)),
    );
    const fenceMesh = MeshBuilder.CreateLineSystem(
      '__cadRegionSelectionFence',
      { lines, colors, updatable: false },
      this.scene,
    );
    configureSelectionMesh(fenceMesh, root);
    this.fenceMesh = fenceMesh;
    return true;
  }

  public update(
    bounds: CadSelectionRegionBoundsMeters,
    mode: 'dragging' | 'selected',
  ): void {
    if (!this.ensureBaseGeometry() || !this.padMesh || !this.fenceMesh || !this.padMaterial) {
      return;
    }

    this.currentMode = mode;
    const width = Math.max(0.08, bounds.widthMeters);
    const depth = Math.max(0.08, bounds.depthMeters);
    const baseY = Number.isFinite(bounds.groundYMeters) ? bounds.groundYMeters : 0;
    const fenceHeight =
      mode === 'dragging'
        ? Math.min(1.2, Math.max(0.35, Math.min(width, depth) * 0.06))
        : Math.min(2.0, Math.max(0.6, Math.min(width, depth) * 0.08));

    this.padMaterial.emissiveColor = Color3.FromHexString(
      mode === 'dragging' ? '#22d3ee' : '#10b981',
    );
    this.padMaterial.alpha = mode === 'dragging' ? 0.16 : 0.2;

    this.padMesh.position.set(bounds.centerX, baseY + 0.042, bounds.centerZ);
    this.padMesh.scaling.set(width, 1, depth);

    this.fenceMesh.position.set(bounds.centerX, baseY + 0.056, bounds.centerZ);
    this.fenceMesh.scaling.set(width, fenceHeight, depth);

    // 仅在锁定态渲染悬浮尺寸铭牌，避免拖拽高频每帧重建 Canvas2D 纹理
    if (mode === 'selected') {
      const text = `CAD 框选区域 · ${bounds.widthMeters.toFixed(1)}×${bounds.depthMeters.toFixed(1)}m`;
      const planeWidth = Math.min(11, Math.max(2.6, Math.max(width, depth) * 0.24));
      this.updateLabel(
        text,
        bounds.centerX,
        baseY + fenceHeight + Math.min(2.4, Math.max(0.85, Math.max(width, depth) * 0.06)),
        bounds.centerZ,
        planeWidth,
      );
    } else {
      this.disposeLabel();
    }
  }

  private updateLabel(
    titleText: string,
    x: number,
    y: number,
    z: number,
    planeWidthMeters: number,
  ): void {
    if (typeof document === 'undefined' || !this.root) return;
    const sig = `${titleText}|${planeWidthMeters.toFixed(2)}`;
    if (this.labelPlane && !this.labelPlane.isDisposed() && this.lastLabelSignature === sig) {
      this.labelPlane.position.set(x, y, z);
      return;
    }

    this.disposeLabel();
    try {
      const texW = 540;
      const texH = 96;
      const dynTex = new DynamicTexture(
        '__cadRegionSelectionLabelTex',
        { width: texW, height: texH },
        this.scene,
        false,
      );
      const ctx = dynTex.getContext() as unknown as CanvasRenderingContext2D | null;
      if (!ctx) {
        dynTex.dispose();
        return;
      }
      dynTex.hasAlpha = true;
      ctx.clearRect(0, 0, texW, texH);

      ctx.fillStyle = 'rgba(6, 24, 28, 0.92)';
      ctx.strokeStyle = 'rgba(16, 185, 129, 0.95)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(6, 6, texW - 12, texH - 12, 16);
      } else {
        ctx.rect(6, 6, texW - 12, texH - 12);
      }
      ctx.fill();
      ctx.stroke();

      const clipped = titleText.length > 28 ? `${titleText.slice(0, 27)}…` : titleText;
      ctx.font = 'bold 28px "Microsoft YaHei", "PingFang SC", sans-serif';
      ctx.fillStyle = '#a7f3d0';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(clipped, texW / 2, texH / 2);
      dynTex.update();
      this.labelTexture = dynTex;

      const labelMat = new StandardMaterial('__cadRegionSelectionLabelMat', this.scene);
      labelMat.disableLighting = true;
      labelMat.emissiveTexture = dynTex;
      labelMat.opacityTexture = dynTex;
      labelMat.backFaceCulling = false;
      this.labelMaterial = labelMat;

      const planeHeightMeters = planeWidthMeters * (texH / texW);
      const labelPlane = MeshBuilder.CreatePlane(
        '__cadRegionSelectionLabelPlane',
        { width: planeWidthMeters, height: planeHeightMeters },
        this.scene,
      );
      labelPlane.position.set(x, y, z);
      labelPlane.billboardMode = Mesh.BILLBOARDMODE_ALL;
      labelPlane.material = labelMat;
      configureSelectionMesh(labelPlane, this.root);
      this.labelPlane = labelPlane;
      this.lastLabelSignature = sig;
    } catch {
      this.disposeLabel();
    }
  }

  private disposeLabel(): void {
    this.lastLabelSignature = '';
    if (this.labelPlane && !this.labelPlane.isDisposed()) {
      this.labelPlane.dispose(false, false);
    }
    this.labelPlane = null;
    if (this.labelMaterial) {
      this.labelMaterial.dispose(false, false);
    }
    this.labelMaterial = null;
    if (this.labelTexture) {
      this.labelTexture.dispose();
    }
    this.labelTexture = null;
  }

  public clear(): void {
    this.currentMode = null;
    this.disposeLabel();
    if (this.padMesh && !this.padMesh.isDisposed()) {
      this.padMesh.dispose(false, false);
    }
    this.padMesh = null;
    if (this.fenceMesh && !this.fenceMesh.isDisposed()) {
      this.fenceMesh.dispose(false, false);
    }
    this.fenceMesh = null;
    if (this.padMaterial) {
      this.padMaterial.dispose(false, false);
    }
    this.padMaterial = null;
    if (this.root && !this.root.isDisposed()) {
      this.root.dispose();
    }
    this.root = null;
  }

  public dispose(): void {
    this.clear();
  }
}
