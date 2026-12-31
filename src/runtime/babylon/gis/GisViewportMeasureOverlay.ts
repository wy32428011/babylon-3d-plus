/**
 * 视口 3D GIS 拾取 / 测距 / 测面覆盖层（按需动态 import() 懒加载）。
 *
 * 隔离硬约束：
 * - 所有网格与根节点均标记 `editorOverlay: true`、`doNotSerialize = true`、`isPickable = false`、
 *   `checkCollisions = false`、`receiveShadows = false`，绝不污染场景持久化、选择拾取、光照烘焙与阴影。
 */

import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial.js';
import { DynamicTexture } from '@babylonjs/core/Materials/Textures/dynamicTexture.js';
import { Color3 } from '@babylonjs/core/Maths/math.color.js';
import { Vector3 } from '@babylonjs/core/Maths/math.vector.js';
import { LinesMesh } from '@babylonjs/core/Meshes/linesMesh.js';
import { Mesh } from '@babylonjs/core/Meshes/mesh.js';
import { MeshBuilder } from '@babylonjs/core/Meshes/meshBuilder.js';
import { VertexData } from '@babylonjs/core/Meshes/mesh.vertexData.js';
import { TransformNode } from '@babylonjs/core/Meshes/transformNode.js';
import type { Scene } from '@babylonjs/core/scene.js';
import type { GisViewportToolSnapshot } from '../../../editor/panels/gisViewportToolState.ts';
import { triangulatePolygonWithHoles } from './GisVectorLayerRuntime.ts';

const OVERLAY_LINE_LIFT_METERS = 0.14;
const OVERLAY_FILL_LIFT_METERS = 0.08;
const OVERLAY_METADATA = Object.freeze({ editorOverlay: true, gisMeasureOverlay: true });

function formatDistanceBadge(meters: number): string {
  if (!Number.isFinite(meters)) return '0.0 m';
  return meters >= 1000 ? `${(meters / 1000).toFixed(2)} km` : `${meters.toFixed(1)} m`;
}

function formatAreaBadge(sqMeters: number): string {
  if (!Number.isFinite(sqMeters) || sqMeters <= 0) return '0.0 m²';
  if (sqMeters >= 1_000_000) return `${(sqMeters / 1_000_000).toFixed(3)} km²`;
  if (sqMeters >= 10_000) return `${(sqMeters / 10_000).toFixed(2)} 公顷 (${Math.round(sqMeters)} m²)`;
  return `${sqMeters.toFixed(1)} m²`;
}

function markOverlayMesh(mesh: Mesh | LinesMesh): void {
  mesh.isPickable = false;
  mesh.checkCollisions = false;
  mesh.receiveShadows = false;
  mesh.doNotSerialize = true;
  mesh.metadata = { ...OVERLAY_METADATA };
}

/** 视口 3D 测量可视化覆盖层：实时渲染发光顶点、折线、闭合填充面与段距/面积标牌。 */
export class GisViewportMeasureOverlay {
  private readonly root: TransformNode;
  private readonly meshes: Array<Mesh | LinesMesh> = [];
  private readonly materials: StandardMaterial[] = [];
  private readonly textures: DynamicTexture[] = [];
  private disposed = false;

  constructor(private readonly scene: Scene) {
    this.root = new TransformNode('__gis_viewport_measure_overlay_root__', this.scene);
    this.root.doNotSerialize = true;
    this.root.metadata = { ...OVERLAY_METADATA };
  }

  sync(snapshot: GisViewportToolSnapshot): void {
    if (this.disposed || this.scene.isDisposed) return;
    this.clearVisuals();
    if (snapshot.mode === 'off' || snapshot.points.length === 0) {
      this.root.setEnabled(false);
      return;
    }
    this.root.setEnabled(true);

    const canDrawLabels = typeof document !== 'undefined'
      && !(this.scene.getEngine?.()?.constructor?.name ?? '').includes('NullEngine');
    const points = snapshot.points;

    // 根据测量跨度自适配顶点与标签尺寸，兼顾园区几十米到公里级视角
    let span = 0;
    for (let i = 1; i < points.length; i += 1) {
      const a = points[i - 1].localMeters;
      const b = points[i].localMeters;
      span = Math.max(span, Math.hypot(b.x - a.x, b.z - a.z));
    }
    const markerDiameter = Math.max(0.45, Math.min(4.5, span > 0 ? span * 0.025 : 0.9));

    const startMat = this.createEmissiveMaterial('__gis_measure_start_mat__', '#facc15');
    const nodeMat = this.createEmissiveMaterial('__gis_measure_node_mat__', '#38bdf8');
    const endMat = this.createEmissiveMaterial('__gis_measure_end_mat__', '#22d3ee');

    const linePoints: Vector3[] = [];
    for (let i = 0; i < points.length; i += 1) {
      const p = points[i].localMeters;
      const pos = new Vector3(p.x, p.y + OVERLAY_LINE_LIFT_METERS, p.z);
      linePoints.push(pos);

      const sphere = MeshBuilder.CreateSphere(
        `__gis_measure_pt_${i}`,
        { diameter: markerDiameter, segments: 10 },
        this.scene,
      );
      sphere.parent = this.root;
      sphere.position.copyFrom(pos);
      sphere.material = i === 0 ? startMat : i === points.length - 1 ? endMat : nodeMat;
      markOverlayMesh(sphere);
      this.meshes.push(sphere);
    }

    // 1. 测距折线 / 测面闭合轮廓
    if (linePoints.length >= 2) {
      const polyline = snapshot.mode === 'area' && linePoints.length >= 3
        ? [...linePoints, linePoints[0]]
        : linePoints;
      const lines = MeshBuilder.CreateLines(
        '__gis_measure_polyline__',
        { points: polyline },
        this.scene,
      );
      lines.parent = this.root;
      lines.color = snapshot.mode === 'area'
        ? new Color3(0.13, 0.88, 0.68)
        : new Color3(0.22, 0.78, 0.99);
      markOverlayMesh(lines);
      this.meshes.push(lines);

      if (canDrawLabels) {
        for (let i = 1; i < points.length; i += 1) {
          const segMeters = snapshot.segmentDistancesMeters[i - 1];
          if (segMeters === undefined) continue;
          const a = linePoints[i - 1];
          const b = linePoints[i];
          const mid = Vector3.Lerp(a, b, 0.5);
          mid.y += markerDiameter * 1.4;
          this.createLabelBillboard(
            `__gis_measure_seg_label_${i}`,
            formatDistanceBadge(segMeters),
            mid,
            markerDiameter,
            '#38bdf8',
          );
        }
      }
    }

    // 2. 面积量测：闭合半透明发光填充面 + 质心总面积标牌
    if (snapshot.mode === 'area' && points.length >= 3) {
      const ring2d = points.map((pt) => ({ x: pt.localMeters.x, z: pt.localMeters.z }));
      const avgY = points.reduce((sum, pt) => sum + pt.localMeters.y, 0) / points.length;
      const tri = triangulatePolygonWithHoles(ring2d);
      if (tri.indices.length >= 3) {
        const fillMesh = new Mesh('__gis_measure_area_fill__', this.scene);
        fillMesh.parent = this.root;
        const positions: number[] = [];
        const normals: number[] = [];
        for (const v of tri.vertices) {
          positions.push(v.x, avgY + OVERLAY_FILL_LIFT_METERS, v.z);
          normals.push(0, 1, 0);
        }
        const vd = new VertexData();
        vd.positions = positions;
        vd.normals = normals;
        vd.indices = tri.indices;
        vd.applyToMesh(fillMesh);

        const fillMat = new StandardMaterial('__gis_measure_area_fill_mat__', this.scene);
        fillMat.disableLighting = true;
        fillMat.emissiveColor = Color3.FromHexString('#10b981');
        fillMat.diffuseColor = Color3.FromHexString('#10b981');
        fillMat.alpha = 0.28;
        fillMat.backFaceCulling = false;
        fillMat.doNotSerialize = true;
        fillMesh.material = fillMat;
        markOverlayMesh(fillMesh);
        this.meshes.push(fillMesh);
        this.materials.push(fillMat);
      }

      if (canDrawLabels) {
        let sumX = 0;
        let sumZ = 0;
        for (const pt of points) {
          sumX += pt.localMeters.x;
          sumZ += pt.localMeters.z;
        }
        const centroid = new Vector3(
          sumX / points.length,
          avgY + markerDiameter * 2.4,
          sumZ / points.length,
        );
        this.createLabelBillboard(
          '__gis_measure_area_label__',
          `面积 ${formatAreaBadge(snapshot.areaSquareMeters)}`,
          centroid,
          markerDiameter * 1.25,
          '#10b981',
        );
      }
    } else if (snapshot.mode === 'pick' && canDrawLabels) {
      const latest = points[0];
      const pos = new Vector3(
        latest.localMeters.x,
        latest.localMeters.y + markerDiameter * 2.2,
        latest.localMeters.z,
      );
      this.createLabelBillboard(
        '__gis_measure_pick_label__',
        `${latest.wgs84.longitude.toFixed(5)}, ${latest.wgs84.latitude.toFixed(5)}`,
        pos,
        markerDiameter * 1.1,
        '#facc15',
      );
    }
  }

  getOverlayMeshCount(): number {
    return this.meshes.length;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearVisuals();
    if (!this.root.isDisposed()) {
      this.root.dispose(false, false);
    }
  }

  private createEmissiveMaterial(name: string, hex: string): StandardMaterial {
    const mat = new StandardMaterial(name, this.scene);
    mat.disableLighting = true;
    mat.emissiveColor = Color3.FromHexString(hex);
    mat.diffuseColor = Color3.FromHexString(hex);
    mat.doNotSerialize = true;
    this.materials.push(mat);
    return mat;
  }

  private createLabelBillboard(
    name: string,
    text: string,
    position: Vector3,
    scaleUnit: number,
    borderHex: string,
  ): void {
    const plane = MeshBuilder.CreatePlane(
      name,
      { width: Math.max(3.2, scaleUnit * 5.2), height: Math.max(1.0, scaleUnit * 1.45) },
      this.scene,
    );
    plane.parent = this.root;
    plane.position.copyFrom(position);
    plane.billboardMode = Mesh.BILLBOARDMODE_ALL;
    markOverlayMesh(plane);

    const tex = new DynamicTexture(`${name}_tex`, { width: 384, height: 96 }, this.scene, true);
    tex.hasAlpha = true;
    const ctx = tex.getContext() as unknown as CanvasRenderingContext2D;
    ctx.clearRect(0, 0, 384, 96);
    ctx.fillStyle = 'rgba(7, 17, 34, 0.86)';
    ctx.fillRect(6, 8, 372, 80);
    ctx.strokeStyle = borderHex;
    ctx.lineWidth = 4;
    ctx.strokeRect(6, 8, 372, 80);
    ctx.fillStyle = '#f8fafc';
    ctx.font = 'bold 28px "Segoe UI", "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text.slice(0, 26), 192, 48);
    tex.update();

    const mat = new StandardMaterial(`${name}_mat`, this.scene);
    mat.disableLighting = true;
    mat.emissiveTexture = tex;
    mat.opacityTexture = tex;
    mat.backFaceCulling = false;
    mat.doNotSerialize = true;
    plane.material = mat;

    this.meshes.push(plane);
    this.materials.push(mat);
    this.textures.push(tex);
  }

  private clearVisuals(): void {
    for (const tex of this.textures) {
      try { tex.dispose(); } catch { /* ignore */ }
    }
    for (const mat of this.materials) {
      try { mat.dispose(true, false); } catch { /* ignore */ }
    }
    for (const mesh of this.meshes) {
      try { if (!mesh.isDisposed()) mesh.dispose(false, false); } catch { /* ignore */ }
    }
    this.textures.length = 0;
    this.materials.length = 0;
    this.meshes.length = 0;
  }
}
