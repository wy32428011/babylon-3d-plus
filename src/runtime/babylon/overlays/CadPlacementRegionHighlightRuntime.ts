import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import type { AbstractMesh } from '@babylonjs/core/Meshes/abstractMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { CadPlacementHighlightRegionPayload } from '../../../../electron/shared/editorAgent';

const OVERLAY_METADATA = Object.freeze({
  editorOverlay: true,
  cadAgentRegionHighlight: true,
});

function parseHexColor(hex: string | undefined, fallbackHex: string): Color3 {
  const raw = typeof hex === 'string' && /^#[0-9a-fA-F]{6}$/.test(hex.trim()) ? hex.trim() : fallbackHex;
  return Color3.FromHexString(raw);
}

function configureOverlayMesh(mesh: AbstractMesh, root: TransformNode): void {
  mesh.parent = root;
  mesh.isPickable = false;
  mesh.checkCollisions = false;
  mesh.receiveShadows = false;
  mesh.doNotSerialize = true;
  mesh.metadata = { ...OVERLAY_METADATA };
}

function buildRotatedObbLoopAndArrow(
  cx: number,
  y: number,
  cz: number,
  lengthMeters: number,
  depthMeters: number,
  rotationY: number,
): Vector3[][] {
  const hl = Math.max(0.15, lengthMeters / 2);
  const hd = Math.max(0.15, depthMeters / 2);
  const cos = Math.cos(rotationY);
  const sin = Math.sin(rotationY);

  // Babylon 左手坐标系绕 +Y 轴旋转：worldX = cx + lx*cos + lz*sin, worldZ = cz - lx*sin + lz*cos
  const toWorld = (lx: number, lz: number) =>
    new Vector3(cx + lx * cos + lz * sin, y, cz - lx * sin + lz * cos);

  const p0 = toWorld(-hl, -hd);
  const p1 = toWorld(hl, -hd);
  const p2 = toWorld(hl, hd);
  const p3 = toWorld(-hl, hd);
  const loop = [p0, p1, p2, p3, p0.clone()];

  // 主轴正向 (+X) 短箭头，直观展示设备摆放车头/线体朝向
  const arrowTipX = Math.min(hl * 0.72, Math.max(0.18, hl - 0.08));
  const arrowTailX = -Math.min(hl * 0.35, 0.8);
  const wingBack = Math.max(arrowTailX, arrowTipX - Math.min(0.45, hd * 0.7));
  const wingHalf = Math.min(hd * 0.55, 0.35);
  const shaft = [toWorld(arrowTailX, 0), toWorld(arrowTipX, 0)];
  const head = [
    toWorld(wingBack, -wingHalf),
    toWorld(arrowTipX, 0),
    toWorld(wingBack, wingHalf),
  ];

  return [loop, shaft, head];
}

/**
 * CAD 设备摆放预览专用 3D 视口临时区域高亮运行时：
 * - 纯运行时覆盖层（editorOverlay=true），绝不写入 SceneDocument、不进入撤销栈、不污染阴影/面数统计/烘焙；
 * - 同时绘制「区域半透明地垫 + 立体双层边界围栏 + 悬浮区域铭牌 + 逐台设备精确 OBB 底座与朝向箭头」。
 */
export class CadPlacementRegionHighlightRuntime {
  private readonly scene: Scene;
  private activeKey: string | null = null;
  private root: TransformNode | null = null;
  private meshes: AbstractMesh[] = [];
  private materials: StandardMaterial[] = [];
  private textures: DynamicTexture[] = [];

  public constructor(scene: Scene) {
    this.scene = scene;
  }

  public getActiveHighlightKey(): string | null {
    return this.activeKey;
  }

  public show(payload: CadPlacementHighlightRegionPayload): void {
    this.clear();
    if (this.scene.isDisposed) return;

    this.activeKey = payload.highlightKey;
    const root = new TransformNode('__cadAgentPlacementHighlightRoot', this.scene);
    root.metadata = { ...OVERLAY_METADATA };
    this.root = root;

    const accent = parseHexColor(payload.accentColor, '#38bdf8');
    const spotColor = Color3.FromHexString('#fbbf24');
    const padMeters = Math.max(0.6, Math.min(2.4, Math.max(payload.bounds.widthMeters, payload.bounds.depthMeters) * 0.06));
    const minX = payload.bounds.minX - padMeters;
    const maxX = payload.bounds.maxX + padMeters;
    const minZ = payload.bounds.minZ - padMeters;
    const maxZ = payload.bounds.maxZ + padMeters;
    const width = Math.max(1.0, maxX - minX);
    const depth = Math.max(1.0, maxZ - minZ);
    const cx = (minX + maxX) / 2;
    const cz = (minZ + maxZ) / 2;
    const baseY = Number.isFinite(payload.groundYMeters) ? payload.groundYMeters : 0;

    // 1. 区域半透明发光地垫
    const groundMat = new StandardMaterial('__cadHighlightPadMat', this.scene);
    groundMat.disableLighting = true;
    groundMat.emissiveColor = accent;
    groundMat.diffuseColor = Color3.Black();
    groundMat.specularColor = Color3.Black();
    groundMat.alpha = 0.16;
    groundMat.backFaceCulling = false;
    groundMat.zOffset = -2;
    this.materials.push(groundMat);

    const padMesh = MeshBuilder.CreateGround(
      '__cadHighlightRegionPad',
      { width, height: depth },
      this.scene,
    );
    padMesh.position.set(cx, baseY + 0.032, cz);
    padMesh.material = groundMat;
    configureOverlayMesh(padMesh, root);
    this.meshes.push(padMesh);

    // 2. 区域双层立体边界围栏光框 + 四角立柱（单批次 LineSystem = 1 Draw Call）
    const lowY = baseY + 0.048;
    const highY = baseY + Math.min(1.8, Math.max(0.55, Math.min(width, depth) * 0.08));
    const fenceLines: Vector3[][] = [
      [
        new Vector3(minX, lowY, minZ),
        new Vector3(maxX, lowY, minZ),
        new Vector3(maxX, lowY, maxZ),
        new Vector3(minX, lowY, maxZ),
        new Vector3(minX, lowY, minZ),
      ],
      [
        new Vector3(minX, highY, minZ),
        new Vector3(maxX, highY, minZ),
        new Vector3(maxX, highY, maxZ),
        new Vector3(minX, highY, maxZ),
        new Vector3(minX, highY, minZ),
      ],
      [new Vector3(minX, lowY, minZ), new Vector3(minX, highY, minZ)],
      [new Vector3(maxX, lowY, minZ), new Vector3(maxX, highY, minZ)],
      [new Vector3(maxX, lowY, maxZ), new Vector3(maxX, highY, maxZ)],
      [new Vector3(minX, lowY, maxZ), new Vector3(minX, highY, maxZ)],
    ];
    const fenceColor4 = new Color4(accent.r, accent.g, accent.b, 0.96);
    const fenceColors = fenceLines.map((seg) => seg.map(() => fenceColor4));
    const fenceMesh = MeshBuilder.CreateLineSystem(
      '__cadHighlightRegionFence',
      { lines: fenceLines, colors: fenceColors, updatable: false },
      this.scene,
    );
    configureOverlayMesh(fenceMesh, root);
    this.meshes.push(fenceMesh);

    // 3. 区域内每一处待摆设备的真实 OBB 旋转底座框 + 朝向箭头（单批次合并 = 1 Draw Call）
    if (payload.spots.length > 0) {
      const spotLines: Vector3[][] = [];
      const spotY = baseY + 0.068;
      for (const spot of payload.spots.slice(0, 240)) {
        const segs = buildRotatedObbLoopAndArrow(
          spot.centerX,
          spotY,
          spot.centerZ,
          spot.lengthMeters,
          spot.depthMeters,
          spot.rotationY,
        );
        spotLines.push(...segs);
      }
      if (spotLines.length > 0) {
        const spotColor4 = new Color4(spotColor.r, spotColor.g, spotColor.b, 0.98);
        const spotColors = spotLines.map((seg) => seg.map(() => spotColor4));
        const spotsMesh = MeshBuilder.CreateLineSystem(
          '__cadHighlightEquipmentSpots',
          { lines: spotLines, colors: spotColors, updatable: false },
          this.scene,
        );
        configureOverlayMesh(spotsMesh, root);
        this.meshes.push(spotsMesh);
      }
    }

    // 4. 面向相机的悬浮区域标题铭牌（NullEngine/无 Canvas2D 环境自动安全跳过）
    this.createBillboardLabel(
      root,
      `${payload.regionTitle} (${payload.spots.length}处)`,
      cx,
      highY + Math.min(2.6, Math.max(0.9, Math.max(width, depth) * 0.06)),
      cz,
      Math.min(10, Math.max(2.6, Math.max(width, depth) * 0.22)),
    );
  }

  private createBillboardLabel(
    root: TransformNode,
    titleText: string,
    x: number,
    y: number,
    z: number,
    planeWidthMeters: number,
  ): void {
    if (typeof document === 'undefined') return;
    try {
      const texW = 512;
      const texH = 96;
      const dynTex = new DynamicTexture(
        '__cadHighlightLabelTex',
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

      ctx.fillStyle = 'rgba(7, 15, 29, 0.9)';
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.95)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      if (typeof ctx.roundRect === 'function') {
        ctx.roundRect(6, 6, texW - 12, texH - 12, 16);
      } else {
        ctx.rect(6, 6, texW - 12, texH - 12);
      }
      ctx.fill();
      ctx.stroke();

      const clipped = titleText.length > 26 ? `${titleText.slice(0, 25)}…` : titleText;
      ctx.font = 'bold 28px "Microsoft YaHei", "PingFang SC", sans-serif';
      ctx.fillStyle = '#e0f2fe';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(clipped, texW / 2, texH / 2);
      dynTex.update();
      this.textures.push(dynTex);

      const labelMat = new StandardMaterial('__cadHighlightLabelMat', this.scene);
      labelMat.disableLighting = true;
      labelMat.emissiveTexture = dynTex;
      labelMat.opacityTexture = dynTex;
      labelMat.backFaceCulling = false;
      this.materials.push(labelMat);

      const planeHeightMeters = planeWidthMeters * (texH / texW);
      const labelPlane = MeshBuilder.CreatePlane(
        '__cadHighlightLabelPlane',
        { width: planeWidthMeters, height: planeHeightMeters },
        this.scene,
      );
      labelPlane.position.set(x, y, z);
      labelPlane.billboardMode = Mesh.BILLBOARDMODE_ALL;
      labelPlane.material = labelMat;
      configureOverlayMesh(labelPlane, root);
      this.meshes.push(labelPlane);
    } catch {
      // 无图形上下文时静默降级仅保留线框与地垫
    }
  }

  public clear(): void {
    this.activeKey = null;
    for (const mesh of this.meshes) {
      if (!mesh.isDisposed()) mesh.dispose(false, false);
    }
    this.meshes = [];
    for (const mat of this.materials) {
      mat.dispose(false, false);
    }
    this.materials = [];
    for (const tex of this.textures) {
      tex.dispose();
    }
    this.textures = [];
    if (this.root && !this.root.isDisposed()) {
      this.root.dispose();
    }
    this.root = null;
  }

  public dispose(): void {
    this.clear();
  }
}
