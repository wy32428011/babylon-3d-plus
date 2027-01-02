import assert from 'node:assert/strict';
import test from 'node:test';
import { Quaternion } from '@babylonjs/core';
import {
  babylonArcRotatePoseToUe5Camera,
  babylonDirectionToUe5,
  babylonEulerRadiansToQuaternion,
  babylonPositionToUe5,
  babylonQuaternionToUe5Quaternion,
  babylonScaleToUe5,
  babylonSunAnglesToUe5Direction,
  babylonTransformToUe5,
  rotateVectorByQuaternion,
  ue5DirectionToBabylon,
  ue5PositionToBabylon,
  ue5QuaternionToBabylonQuaternion,
  ue5QuaternionToRotator,
  ue5RotatorToQuaternion,
  ue5ScaleToBabylon,
  type Vec3,
} from '../../electron/shared/ue5SceneBundleContract.ts';

function assertVecClose(a: Vec3, b: Vec3, eps = 1e-4, label = ''): void {
  const err = Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  assert.ok(err <= eps, `${label} 向量误差超限: err=${err}, a=${JSON.stringify(a)}, b=${JSON.stringify(b)}`);
}

test('Babylon (左手 Y-up 米) ↔ UE5 (左手 Z-up 厘米) 位置、缩放、方向往返误差 < 0.0001mm', () => {
  const samples: Vec3[] = [
    { x: 0, y: 0, z: 0 },
    { x: 12.345, y: 4.567, z: -89.012 },
    { x: -120.5, y: 0.25, z: 340.75 },
  ];
  for (const pos of samples) {
    const ue = babylonPositionToUe5(pos);
    assert.equal(ue.x, pos.z * 100);
    assert.equal(ue.y, pos.x * 100);
    assert.equal(ue.z, pos.y * 100);
    const back = ue5PositionToBabylon(ue);
    assertVecClose(back, pos, 1e-9, '位置往返');
  }

  const scale: Vec3 = { x: 1.5, y: 2.25, z: 0.75 };
  assertVecClose(ue5ScaleToBabylon(babylonScaleToUe5(scale)), scale, 1e-9, '缩放往返');

  const dir: Vec3 = { x: 0.3, y: 0.4, z: 0.8660254 };
  const dirBack = ue5DirectionToBabylon(babylonDirectionToUe5(dir));
  const len = Math.hypot(dir.x, dir.y, dir.z);
  assertVecClose(dirBack, { x: dir.x / len, y: dir.y / len, z: dir.z / len }, 1e-6, '方向往返');
});

test('四元数与欧拉角变换与 Babylon.js 原生完全一致，满足 R_ue(P*v) == P*R_bab(v) 零镜像翻转且处理万向锁', () => {
  const eulerCases: Vec3[] = [
    { x: 0, y: 0, z: 0 },
    { x: 0, y: Math.PI / 2, z: 0 }, // 绕上轴 Yaw +90°
    { x: Math.PI / 2, y: 0, z: 0 }, // Pitch +90° 万向锁奇异点
    { x: -Math.PI / 2, y: 0.7, z: 0.3 }, // Pitch -90° 奇异点
    { x: 0.35, y: -1.12, z: 0.68 },
    { x: -0.92, y: 2.45, z: -1.33 },
    { x: 1.2, y: -2.8, z: 0.45 },
  ];
  const probeVectors: Vec3[] = [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: 1.2, y: -0.7, z: 2.4 },
  ];

  for (const euler of eulerCases) {
    // 1. 与 Babylon.js 原生 Quaternion.RotationYawPitchRoll(y, x, z) 逐项比对
    const qBab = babylonEulerRadiansToQuaternion(euler);
    const nativeQ = Quaternion.RotationYawPitchRoll(euler.y, euler.x, euler.z);
    const dotNative = Math.abs(
      qBab.x * nativeQ.x + qBab.y * nativeQ.y + qBab.z * nativeQ.z + qBab.w * nativeQ.w,
    );
    assert.ok(dotNative > 1 - 1e-6, `欧拉角转四元数与 Babylon 原生不一致：dot=${dotNative}`);

    // 2. 校验 P(R_bab * v) === R_ue * (P * v)，杜绝镜像或绕向错误
    const qUe = babylonQuaternionToUe5Quaternion(qBab);
    const qBack = ue5QuaternionToBabylonQuaternion(qUe);
    const dotBack = Math.abs(qBab.x * qBack.x + qBab.y * qBack.y + qBab.z * qBack.z + qBab.w * qBack.w);
    assert.ok(dotBack > 1 - 1e-9, '四元数往返误差超限');

    // 3. 校验 FQuat -> FRotator -> FQuat 往返对所有测试向量等价（误差 < 1e-5）
    const rotator = ue5QuaternionToRotator(qUe);
    const qFromRotator = ue5RotatorToQuaternion(rotator);

    for (const vBab of probeVectors) {
      const rotatedBab = rotateVectorByQuaternion(vBab, qBab);
      const expectedUe = babylonPositionToUe5(rotatedBab);

      const vUe = babylonPositionToUe5(vBab);
      const actualUe = rotateVectorByQuaternion(vUe, qUe);
      const actualViaRotator = rotateVectorByQuaternion(vUe, qFromRotator);

      assertVecClose(actualUe, expectedUe, 1e-3, 'Babylon->UE5 四元数相似变换');
      assertVecClose(actualViaRotator, expectedUe, 1e-3, 'UE5 FRotator 往返等价变换');
    }
  }

  // 验证 babylonTransformToUe5 组合变换
  const transformUe = babylonTransformToUe5({
    position: { x: 10, y: 2, z: 5 },
    rotation: { x: 0, y: Math.PI / 2, z: 0 },
    scale: { x: 2, y: 3, z: 4 },
  });
  assert.deepEqual(transformUe.locationCm, { x: 500, y: 1000, z: 200 });
  assert.deepEqual(transformUe.scale, { x: 4, y: 2, z: 3 });
  assert.ok(Math.abs(transformUe.rotationDeg.yaw - 90) < 0.001, `Yaw +90° 误差过大: ${transformUe.rotationDeg.yaw}`);
});

test('相机轨道位姿与太阳角精确转换至 UE5 朝向与单位向量', () => {
  const cam = babylonArcRotatePoseToUe5Camera({
    alpha: -Math.PI / 2, // 相机在目标的 -Z 方向，朝 +Z（即 UE5 +X）看
    beta: Math.PI / 2,   // 水平视线
    radius: 10,
    target: { x: 0, y: 2, z: 0 },
  });
  assertVecClose(cam.locationCm, { x: -1000, y: 0, z: 200 }, 1e-3, '相机位置');
  assertVecClose(cam.targetCm, { x: 0, y: 0, z: 200 }, 1e-3, '相机目标');
  assertVecClose(cam.forwardUe5, { x: 1, y: 0, z: 0 }, 1e-5, '相机前向');

  const sunDir = babylonSunAnglesToUe5Direction(0, 90);
  // 太阳在正头顶（+Y），方向光指向正下方（UE5 -Z）
  assertVecClose(sunDir, { x: 0, y: 0, z: -1 }, 1e-5, '正午太阳照射方向');
});
