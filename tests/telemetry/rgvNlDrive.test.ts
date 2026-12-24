import assert from 'node:assert/strict';
import test from 'node:test';

import { MeshBuilder, NullEngine, Quaternion, Scene, TransformNode, Vector3 } from '@babylonjs/core';

import { parseDeviceTelemetryMessage, type DeviceTelemetrySnapshot } from '../../src/runtime/mqtt/deviceTelemetry';
import { RgvNlTelemetryDriver } from '../../src/runtime/babylon/telemetry/specialized/rgvNlDriver';
import { StackerTelemetryDriver } from '../../src/runtime/babylon/telemetry/specialized/stackerDriver';
import { SpecializedTelemetryRuntime } from '../../src/runtime/babylon/telemetry/specialized/SpecializedTelemetryRuntime';
import { createRgvNlTelemetryState, createStackerTelemetryState } from '../../src/runtime/babylon/telemetry/specialized/specializedModelAssets';
import {
  createSpecializedTelemetrySharedState,
  type GeneratedCargoRuntimeEntry,
} from '../../src/runtime/babylon/telemetry/specialized/types';
import { getNodesWorldBounds } from '../../src/runtime/babylon/runtimeNodeGeometry';
import {
  resolveBuiltInSlotLayoutParent,
  SceneLocatorController,
} from '../../src/runtime/babylon/scene-runtime/SceneLocatorController';
import type { LocatorRuntimeEntry, ModelRuntimeEntry } from '../../src/runtime/babylon/SceneRuntime';

const HOME_Z = 3;
const STACKER_Z = -3.5;
const SURFACE_Y = 1.1;

function makeSnapshot(fields: Record<string, unknown>, receivedAt: number): DeviceTelemetrySnapshot {
  return {
    sourceId: 'default',
    topic: 'test/topic',
    deviceType: 'rgv_nl',
    assetCode: 'CUSTOM_RGV',
    payloadDeviceCode: null,
    sourceTimestamp: null,
    sequence: null,
    receivedAt,
    fields,
    currentLocationKey: null,
    targetLocationKey: null,
    hasTargetLocation: false,
    faulted: false,
    message: '',
  };
}

function makeHarness() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const state = createSpecializedTelemetrySharedState();
  const root = new TransformNode('custom_rgv_root', scene);
  const contentRoot = new TransformNode('custom_rgv_content', scene);
  contentRoot.parent = root;
  const track = MeshBuilder.CreateBox('track', { width: 2, height: 0.2, depth: 10 }, scene);
  track.parent = contentRoot;
  const deck = new TransformNode('载货台主体', scene);
  deck.parent = contentRoot;
  deck.position.z = HOME_Z;
  const surface = MeshBuilder.CreateBox('01', { width: 2, height: 0.2, depth: 2 }, scene);
  surface.parent = deck;
  surface.position.y = 1;
  root.computeWorldMatrix(true);

  const model = {
    assetCode: 'CUSTOM_RGV',
    root,
    contentRoot,
    meshes: [track, surface],
    rgvCapable: true,
    stackerTelemetry: createStackerTelemetryState(root),
    rgvNlTelemetry: createRgvNlTelemetryState(),
    telemetryBinding: null,
    entitySnapshot: {
      id: 'custom-rgv-entity',
      components: {
        modelAsset: {
          parameterValues: { aEndInset: 0.5, bEndInset: 1, travelSpeed: 2 },
        },
      },
    },
    externalScriptRuntime: {
      getDataDrivenConfigs: () => [{
        device: { devType: 'rgv_nl' },
        motion: {
          deckTransfer: {
            protocol: 'working_mode',
            speed: 0.8,
            speedParam: 'travelSpeed',
            deckNodes: ['载货台主体'],
            surfaceNodes: ['01'],
            homeEnd: 'b',
            aEndInsetParam: 'aEndInset',
            bEndInsetParam: 'bEndInset',
          },
        },
        cargo: {
          hasGoodsFields: ['front_has_goods', 'back_has_goods', 'has_goods'],
        },
      }],
    },
  } as unknown as ModelRuntimeEntry;

  const platformRoot = new TransformNode('custom_rgv_platform', scene);
  platformRoot.parent = deck;
  platformRoot.position.set(0, SURFACE_Y, 0);
  const platform = {
    entityId: 'custom-rgv-platform',
    root: platformRoot,
    columns: 1,
    layers: 1,
    startColumn: 1,
    startLayer: 1,
    columnReversed: false,
    cellSteps: { columnStepX: 0.72, layerStepY: 0.34 },
  } as unknown as LocatorRuntimeEntry;

  const host = {
    pushLog: () => undefined,
    collectModels: () => [{ entityId: 'custom-rgv-entity', model }],
    findLocatorByDevice: () => null,
    findBuiltInSlotLocatorForHostModel: (entityId: string) => entityId === 'custom-rgv-entity' ? platform : null,
    resolveBuiltInSlotHost: (locatorEntityId: string) => locatorEntityId === 'custom-rgv-platform' ? { model, locator: platform } : null,
    resolveCargoGeneratorForModel: () => null,
    resolveColumnTargetPose: () => null,
    resolveFetchDriveRowForLocator: () => null,
    suppressFetchCellForLocator: () => null,
    handleFetchRowSync: () => undefined,
    keepCargoForFetchRowSync: () => false,
    updateExternalScriptContext: () => true,
    refreshModelArrayRepresentation: () => undefined,
    getGeneratedCargoFallbackSpec: () => ({ size: Vector3.One(), color: '#fff', emissiveColor: '#000' }),
    ensureGeneratedCargoFallback: () => undefined,
    ensureGeneratedCargoOutputOwner: () => null,
    syncGeneratedCargoVisual: () => undefined,
    setGeneratedCargoRootPose: (cargo: GeneratedCargoRuntimeEntry, position: Vector3, rotation: Quaternion) => {
      cargo.root.position.copyFrom(position);
      cargo.root.rotationQuaternion = rotation.clone();
    },
    disposeGeneratedCargo: (cargo: GeneratedCargoRuntimeEntry) => cargo.root.dispose(),
    getModelWorldBounds: () => getNodesWorldBounds([track, deck]),
  };
  const context = {
    scene,
    state,
    host,
    disposeStackerCargo: () => undefined,
    disposeConveyorCargo: (cargo: GeneratedCargoRuntimeEntry) => host.disposeGeneratedCargo(cargo),
    disposeShuttleCargo: () => undefined,
    getOrCreateStackerCargo: () => { throw new Error('not used'); },
    getOrCreateConveyorCargo: () => { throw new Error('not used'); },
    getOrCreateShuttleCargo: () => { throw new Error('not used'); },
    adoptGlobalCargoByTask: () => null,
    detachClaimedCargoByReference: () => null,
  };
  const driver = new RgvNlTelemetryDriver(context as never);
  let receivedAt = 1000;
  return {
    model,
    deck,
    surface,
    platform,
    driver,
    state,
    host,
    scene,
    apply(fields: Record<string, unknown>, frames = 1, deltaSeconds = 0.1) {
      for (let index = 0; index < frames; index += 1) {
        receivedAt += 1;
        driver.applyToModel(model, makeSnapshot(fields, receivedAt), deltaSeconds);
      }
    },
    dispose() {
      scene.dispose();
      engine.dispose();
    },
  };
}

function makeExternalCargo(scene: Scene): GeneratedCargoRuntimeEntry {
  return {
    assetCode: 'STACKER',
    containerCode: 'BOX-2',
    task: '22',
    root: new TransformNode('incoming_cargo', scene),
    outputOwner: null,
    fallback: null,
    generatorEntityId: null,
    handoff: null,
    axialLengthCache: null,
    lockedWorldRotation: null,
  };
}

function assertNear(actual: number, expected: number, message: string): void {
  assert.ok(Math.abs(actual - expected) < 1e-5, `${message}：期望 ${expected}，实际 ${actual}`);
}

test('working_mode=1：首载在B端，光电刷货，movement_x触发到A端，stacker取走后返回且不误重复刷货', () => {
  const h = makeHarness();
  try {
    h.apply({ working_mode: 1, movement_x: 0, has_goods: 0, task: 7 });
    assertNear(h.deck.position.z, HOME_Z, '首载必须保持模型默认B端上下货位');
    assert.equal(h.state.rgvNlCargoMeshes.size, 0);

    h.apply({ working_mode: 1, movement_x: 0, has_goods: 1, task: 7 });
    const cargo = h.state.rgvNlCargoMeshes.get(JSON.stringify(['CUSTOM_RGV', 'cargo']));
    assert.ok(cargo, '光电有货必须刷出货物');
    assert.equal(cargo.task, '7');
    assertNear(cargo.root.position.y, SURFACE_Y, '货物底面必须落在01节点上表面');
    assertNear(cargo.root.position.z, HOME_Z, '货物初始位于载货台中心');

    h.apply({ working_mode: 1, movement_x: 1, has_goods: 1, task: 7 });
    assertNear(h.deck.position.z, HOME_Z - 0.2, 'movement_x非零后载货台按设定速度向A端移动');
    h.platform.root.computeWorldMatrix(true);
    assertNear(h.platform.root.getAbsolutePosition().z, h.deck.position.z, '内置站台必须随载货台绑定移动');
    assertNear(cargo.root.position.z, h.deck.position.z, '货物必须随载货台移动');

    h.apply({ working_mode: 1, movement_x: 1, has_goods: 1, task: 7 }, 40);
    assertNear(h.deck.position.z, STACKER_Z, '载货台必须停在整体几何与A端内偏共同确定的端点');
    h.platform.root.computeWorldMatrix(true);
    assertNear(h.platform.root.getAbsolutePosition().z, STACKER_Z, '到位后站台仍与载货台中心一致');
    const adopted = h.driver.adoptPlatformCargoForStacker(h.model);
    assert.equal(adopted, cargo, '对接到位后stacker必须接管同一货物实例');
    assert.equal(h.model.rgvNlTelemetry.cargoKey, null);

    h.apply({ working_mode: 1, movement_x: 0, has_goods: 1, task: 7 }, 40);
    assertNear(h.deck.position.z, HOME_Z, 'stacker取货后空载货台必须返回B端');
    assert.equal(h.state.rgvNlCargoMeshes.size, 0, '光电未先清为零时不得重复刷出同一货物');

    h.apply({ working_mode: 1, movement_x: 0, has_goods: 0, task: 8 });
    h.apply({ working_mode: 1, movement_x: 0, has_goods: 1, task: 8 });
    assert.equal(h.state.rgvNlCargoMeshes.size, 1, '光电清零后的下一次有货必须允许新货物刷出');
  } finally {
    h.dispose();
  }
});

test('working_mode=2：首载到stacker端，接货后回B端，光电消失销毁并再次等待接货', () => {
  const h = makeHarness();
  try {
    h.apply({ working_mode: 2, movement_x: 0, has_goods: 0, task: 22 });
    assertNear(h.deck.position.z, STACKER_Z, 'working_mode=2首载必须直接位于stacker对接端');
    assert.equal(h.driver.canAcceptPlatformPlacedCargo(h.model, h.platform), true);

    const incoming = makeExternalCargo(h.deck.getScene());
    assert.equal(h.driver.acceptPlatformPlacedCargo(h.model, h.platform, incoming), true);
    assert.equal(h.driver.canAcceptPlatformPlacedCargo(h.model, h.platform), false, '已有货时不得重复接货');
    h.apply({ working_mode: 2, movement_x: 0, has_goods: 1, task: 22 }, 40);
    assertNear(h.deck.position.z, HOME_Z, '接到stacker货物后必须返回B端上下货位');
    assert.equal(h.state.rgvNlCargoMeshes.size, 1, '回程途中和到位且光电有货时必须保留货物');
    assertNear(incoming.root.position.z, HOME_Z, 'stacker放入的货物必须随载货台回到上下货位');

    h.apply({ working_mode: 2, movement_x: 0, has_goods: 0, task: 22 });
    assert.equal(h.state.rgvNlCargoMeshes.size, 0, '回到上下货位且光电消失后必须销毁货物');
    h.apply({ working_mode: 2, movement_x: 0, has_goods: 0, task: 22 }, 40);
    assertNear(h.deck.position.z, STACKER_Z, '销货后空载货台必须再次到stacker端等待');
  } finally {
    h.dispose();
  }
});

test('stacker交接纠偏：rgv_nl未达远端时取放货立即吸附到位，working_mode=1仍拒绝放货', () => {
  const delivery = makeHarness();
  try {
    delivery.apply({ working_mode: 1, movement_x: 0, has_goods: 1, task: 7 });
    assertNear(delivery.deck.position.z, HOME_Z, '前置：货车仍在B端');
    const cargo = delivery.state.rgvNlCargoMeshes.get(JSON.stringify(['CUSTOM_RGV', 'cargo']));
    assert.ok(cargo);
    const adopted = delivery.driver.adoptPlatformCargoForStacker(delivery.model);
    assert.equal(adopted, cargo, '堆垛机取货时未到位也必须立即吸附到远端并交付货物');
    assertNear(delivery.deck.position.z, STACKER_Z, '取货纠偏必须立即将载货台刷新到远端');
    assert.equal(delivery.model.rgvNlTelemetry.stackerDockHold, true, '取货吸附后必须锁定停泊防止同帧旧快照拉回');
    assert.equal(delivery.state.rgvNlCargoMeshes.size, 0);
  } finally {
    delivery.dispose();
  }

  const wrongMode = makeHarness();
  try {
    wrongMode.apply({ working_mode: 1, movement_x: 0, has_goods: 0, task: 0 });
    assert.equal(wrongMode.driver.canAcceptPlatformPlacedCargo(wrongMode.model, wrongMode.platform), false, 'working_mode=1仍不得接受放货');
  } finally {
    wrongMode.dispose();
  }

  const receiving = makeHarness();
  try {
    receiving.apply({ device_status: 1, device_trajectory: 0, has_goods: 0, task: 22 });
    assertNear(receiving.deck.position.z, HOME_Z, '前置：接收车在原位');
    assert.equal(receiving.driver.canAcceptPlatformPlacedCargo(receiving.model, receiving.platform), true);
    const incoming = makeExternalCargo(receiving.scene);
    assert.equal(receiving.driver.acceptPlatformPlacedCargo(receiving.model, receiving.platform, incoming), true);
    assertNear(receiving.deck.position.z, STACKER_Z, '放货时若未在远端必须立即吸附到远端对接位');
    assert.equal(receiving.model.rgvNlTelemetry.cargoKey, JSON.stringify(['CUSTOM_RGV', 'cargo']));
  } finally {
    receiving.dispose();
  }
});


test('内置站台布局声明运动父节点后，货格真实挂载到载货台并继承后续位移', () => {
  const h = makeHarness();
  try {
    const controller = Object.create(SceneLocatorController.prototype) as SceneLocatorController;
    const layout = controller.readBuiltInSlotLayout({
      builtInSlotLayout: {
        parentNodeName: '载货台主体',
        firstCellCenterX: 0,
        firstLayerSurfaceY: SURFACE_Y,
        columnSpacing: 0.72,
        layerStepY: 0.34,
        depthCenterZ: 0,
      },
    });
    assert.equal(layout?.parentNodeName, '载货台主体');
    const parent = resolveBuiltInSlotLayoutParent(h.model, layout);
    assert.equal(parent, h.deck);
    h.platform.root.parent = parent;
    h.platform.root.position.set(0, SURFACE_Y, 0);
    h.deck.position.z = STACKER_Z;
    h.platform.root.computeWorldMatrix(true);
    assertNear(h.platform.root.getAbsolutePosition().z, STACKER_Z, '载货台后续位移必须直接传递给货格');
    assertNear(h.platform.root.getAbsolutePosition().y, SURFACE_Y, '货格支撑位必须保持台面上表面高度');
    assert.equal(resolveBuiltInSlotLayoutParent(h.model, null), h.model.root, '旧模型未声明父节点时仍挂模型根');
  } finally {
    h.dispose();
  }
});


test('SpecializedTelemetryRuntime 门面将 rgv_nl 内置站台取放分流到独立驱动', () => {
  const delivery = makeHarness();
  const deliveryFacade = new SpecializedTelemetryRuntime(delivery.scene, delivery.host as never);
  try {
    delivery.apply({ working_mode: 1, movement_x: 0, has_goods: 1, task: 7 });
    assert.equal(deliveryFacade.resolveDeviceType(delivery.model), 'rgv_nl', '资产路径含RGV时仍必须优先选择独立驱动');
    const cargo = delivery.state.rgvNlCargoMeshes.get(JSON.stringify(['CUSTOM_RGV', 'cargo']));
    assert.ok(cargo);
    deliveryFacade.state.rgvNlCargoMeshes.set(JSON.stringify(['CUSTOM_RGV', 'cargo']), cargo);
    assert.equal(
      deliveryFacade.adoptGlobalCargoByTask('7', 'other-device'),
      null,
      '未到stacker端时全局task接管也不得提前摘货',
    );
    delivery.apply({ working_mode: 1, movement_x: 1, has_goods: 1, task: 7 }, 40);
    assert.equal(deliveryFacade.isConveyorPlatformLocator('custom-rgv-platform'), false);
    assert.equal(deliveryFacade.isRgvNlPlatformLocator('custom-rgv-platform'), true);
    assert.equal(
      deliveryFacade.adoptConveyorPlatformCargo('custom-rgv-platform', 'STACKER'),
      cargo,
      'stacker取货必须由rgv_nl驱动接管同一货物',
    );
    assert.equal(delivery.model.rgvNlTelemetry.cargoKey, null);
  } finally {
    deliveryFacade.dispose();
    delivery.dispose();
  }

  const receiving = makeHarness();
  const receivingFacade = new SpecializedTelemetryRuntime(receiving.scene, receiving.host as never);
  try {
    receiving.apply({ working_mode: 2, movement_x: 0, has_goods: 0, task: 22 });
    const incoming = makeExternalCargo(receiving.scene);
    const stackerKey = JSON.stringify(['STACKER', 'front']);
    receivingFacade.state.stackerCargoMeshes.set(stackerKey, incoming);
    assert.equal(receivingFacade.placeCargoIntoConveyorPlatform('custom-rgv-platform', stackerKey), true);
    assert.equal(receivingFacade.state.stackerCargoMeshes.size, 0);
    assert.equal(
      receivingFacade.state.rgvNlCargoMeshes.get(JSON.stringify(['CUSTOM_RGV', 'cargo'])),
      incoming,
      'stacker放货必须进入独立rgv_nl货物表',
    );
    assert.equal(receiving.model.rgvNlTelemetry.cargoKey, JSON.stringify(['CUSTOM_RGV', 'cargo']));
  } finally {
    receivingFacade.dispose();
    receiving.dispose();
  }
});


test('rgv_nl MQTT 快照复用光电位归一化，但保持独立设备类型主键', () => {
  const snapshot = parseDeviceTelemetryMessage(
    'dt/factory/logistics/rgv_nl/CUSTOM_RGV/twindatadriven/joint',
    JSON.stringify({ data: [{ p: 'signalBits', v: 1 }] }),
    { kind: 'epv' },
  );
  assert.ok(snapshot);
  assert.equal(snapshot.deviceType, 'rgv_nl');
  assert.equal(snapshot.fields.front_has_goods, true);
  assert.equal(snapshot.fields.back_has_goods, false);
});


test('working_mode=1光电归零：清除此前刷出的残留货物并返回B端，不等待stacker事件', () => {
  const h = makeHarness();
  try {
    h.apply({ working_mode: 1, movement_x: 0, front_has_goods: 1, back_has_goods: 0, task: 7 });
    assert.equal(h.state.rgvNlCargoMeshes.size, 1, '前置：光电有货必须刷出货物');
    h.apply({ working_mode: 1, movement_x: 1, front_has_goods: 1, back_has_goods: 0, task: 7 }, 5);
    assert.ok(h.deck.position.z < HOME_Z, '前置：载货台已经开始向stacker端移动');

    h.apply({ working_mode: 1, movement_x: 0, signalBits: 0, front_has_goods: false, back_has_goods: false, task: 0 });
    assert.equal(h.state.rgvNlCargoMeshes.size, 0, '光电明确无货必须立即清除残留货物');
    assert.equal(h.model.rgvNlTelemetry.cargoKey, null);
    h.apply({ working_mode: 1, movement_x: 0, signalBits: 0, front_has_goods: false, back_has_goods: false, task: 0 }, 40);
    assertNear(h.deck.position.z, HOME_Z, '光电无货后空载货台必须返回B端');
  } finally {
    h.dispose();
  }
});

test('device_status与device_trajectory：首帧按status定位，运行中trajectory优先于限位status', () => {
  const h1 = makeHarness();
  try {
    h1.apply({ working_mode: 2, device_status: 1, device_trajectory: 0, has_goods: 0 });
    assertNear(h1.deck.position.z, HOME_Z, '首帧device_status=1优先于working_mode=2，必须在原位B端');

    h1.apply({ working_mode: 2, device_status: 1, device_trajectory: 1, has_goods: 0 });
    assertNear(h1.deck.position.z, HOME_Z - 0.2, 'device_trajectory=1必须覆盖限位status=1并向远端前进');

    h1.apply({ working_mode: 2, device_status: 0, device_trajectory: 0, has_goods: 0 }, 40);
    assertNear(h1.deck.position.z, STACKER_Z, '过渡帧保持前进目标直到到达远端A端');

    h1.apply({ working_mode: 2, device_status: 2, device_trajectory: 2, has_goods: 0 });
    assertNear(h1.deck.position.z, STACKER_Z + 0.2, 'device_trajectory=2必须覆盖限位status=2并向原位后退');

    h1.apply({ working_mode: 2, device_status: 1, device_trajectory: 0, has_goods: 0 }, 40);
    assertNear(h1.deck.position.z, HOME_Z, '回到原位后停在B端');
  } finally {
    h1.dispose();
  }

  const h2 = makeHarness();
  try {
    h2.apply({ device_status: 2, device_trajectory: 0, has_goods: 0 });
    assertNear(h2.deck.position.z, STACKER_Z, '纯status/trajectory模式无working_mode时首帧status=2必须在远端');

    h2.apply({ device_status: 2, device_trajectory: 2, has_goods: 1, task: 99 }, 5);
    assertNear(h2.deck.position.z, STACKER_Z + 1.0, '无working_mode时trajectory=2仍必须正常后退');
    assert.equal(h2.state.rgvNlCargoMeshes.size, 1, '无working_mode时has_goods=1仍应刷货');

    h2.apply({ device_status: 1, device_trajectory: 0, has_goods: 0, task: 0 }, 40);
    assertNear(h2.deck.position.z, HOME_Z, '无working_mode时status=1应停在原位');
    assert.equal(h2.state.rgvNlCargoMeshes.size, 0, '无working_mode时has_goods=0应清货');
  } finally {
    h2.dispose();
  }
});

/** 构建镜像 XS1021-诺力智能五期 的 DDJ9(stacker) ↔ 2025(rgv_nl，旋转90°+Y镜像) 联动测试夹具。 */
function makeStackerRgvNlPairHarness() {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const state = createSpecializedTelemetrySharedState();

  // DDJ9：位于原点，行走轴 +X，货叉轴 +Z
  const stackerRoot = new TransformNode('ddj9_root', scene);
  const addStackerBox = (name: string, width: number, height: number, depth: number, y: number) => {
    const mesh = MeshBuilder.CreateBox(name, { width, height, depth }, scene);
    mesh.parent = stackerRoot;
    mesh.position.set(0, y, 0);
    return mesh;
  };
  addStackerBox('guidaoshang.1', 20, 0.2, 0.2, 5);
  addStackerBox('guidaoxia.2', 20, 0.2, 0.2, 0.1);
  addStackerBox('lizhu1.11', 0.4, 4, 0.4, 2);
  addStackerBox('xiang.13', 0.8, 0.2, 0.8, 1);
  addStackerBox('huocha.9', 0.4, 0.1, 0.6, 1.1);
  addStackerBox('huocha2.10', 0.4, 0.1, 0.6, 1.1);
  stackerRoot.computeWorldMatrix(true);

  const stacker = {
    assetCode: 'DDJ9',
    root: stackerRoot,
    contentRoot: stackerRoot,
    meshes: [],
    stackerCapable: true,
    conveyorCapable: false,
    stackerTelemetry: createStackerTelemetryState(stackerRoot),
    rgvNlTelemetry: createRgvNlTelemetryState(),
    telemetryBinding: null,
    externalScriptRuntime: {
      getDataDrivenConfigs: () => [{
        device: { devType: 'stacker' },
        motion: {
          travel: { axis: 'x', speed: 2.5 },
          lift: { axis: 'y', speed: 1.0 },
          fork: { axis: 'z', speed: 1.0 },
        },
      }],
    },
    entitySnapshot: {
      id: 'e_DDJ9',
      components: {
        modelAsset: { parameterValues: { travelSpeed: 2.5, liftSpeed: 1.0, forkSpeed: 1.0 } },
      },
    },
  } as unknown as ModelRuntimeEntry;

  // 2025：绕 Y 轴旋转 90° 且 scale.y = -1（与 XS1021 场景一致），使其局部 Z 轨道轴与 DDJ9 的 X 行走轴平行
  const rgvRoot = new TransformNode('rgv_2025_root', scene);
  rgvRoot.position.set(0, 0, 2);
  rgvRoot.rotation.set(0, Math.PI / 2, Math.PI);
  rgvRoot.scaling.set(1, -1, 1);
  const rgvContent = new TransformNode('rgv_2025_content', scene);
  rgvContent.parent = rgvRoot;
  const track = MeshBuilder.CreateBox('track_2025', { width: 2, height: 0.2, depth: 10 }, scene);
  track.parent = rgvContent;
  const deck = new TransformNode('载货台主体', scene);
  deck.parent = rgvContent;
  deck.position.z = HOME_Z;
  const surface = MeshBuilder.CreateBox('01', { width: 2, height: 0.2, depth: 2 }, scene);
  surface.parent = deck;
  surface.position.y = -1;
  rgvRoot.computeWorldMatrix(true);

  const rgv = {
    assetCode: '2025',
    root: rgvRoot,
    contentRoot: rgvContent,
    meshes: [track, surface],
    stackerCapable: false,
    rgvCapable: true,
    stackerTelemetry: createStackerTelemetryState(rgvRoot),
    rgvNlTelemetry: createRgvNlTelemetryState(),
    telemetryBinding: null,
    externalScriptRuntime: {
      getDataDrivenConfigs: () => [{
        device: { devType: 'rgv_nl' },
        motion: {
          deckTransfer: {
            protocol: 'working_mode',
            speed: 2.0,
            speedParam: 'travelSpeed',
            deckNodes: ['载货台主体'],
            surfaceNodes: ['01'],
            homeEnd: 'b',
            aEndInsetParam: 'aEndInset',
            bEndInsetParam: 'bEndInset',
          },
        },
        cargo: { hasGoodsFields: ['front_has_goods', 'back_has_goods', 'has_goods'] },
      }],
    },
    entitySnapshot: {
      id: 'e_2025',
      components: {
        modelAsset: { parameterValues: { aEndInset: 0.5, bEndInset: 1, travelSpeed: 2.0 } },
      },
    },
  } as unknown as ModelRuntimeEntry;

  const platformRoot = new TransformNode('slot_2025_root', scene);
  platformRoot.parent = deck;
  platformRoot.position.set(0, -1.1, 0);
  platformRoot.computeWorldMatrix(true);
  const platform = {
    entityId: 'slot_2025',
    root: platformRoot,
    columns: 1,
    layers: 1,
    startColumn: 33,
    startLayer: 1,
    columnReversed: false,
    cellSteps: { columnStepX: 0.72, layerStepY: 0.34 },
    cellSize: { length: 0.72, height: 0.34, width: 0.72 },
    rowNumber: 9,
    deviceAssetCode: 'DDJ9',
    aisleCode: '5',
  } as unknown as LocatorRuntimeEntry;

  const host = {
    pushLog: () => undefined,
    collectModels: () => [
      { entityId: 'e_DDJ9', model: stacker },
      { entityId: 'e_2025', model: rgv },
    ],
    findLocatorByDevice: (assetCode: string, x: number, y: number, z: number) =>
      assetCode === 'DDJ9' && x === 33 && y === 1 && z === 9 ? platform : null,
    findLocatorsByDevice: (assetCode: string) => (assetCode === 'DDJ9' ? [platform] : []),
    findBuiltInSlotLocatorForHostModel: (entityId: string) => (entityId === 'e_2025' ? platform : null),
    resolveBuiltInSlotHost: (locatorEntityId: string) =>
      locatorEntityId === 'slot_2025' ? { model: rgv, locator: platform } : null,
    resolveCargoGeneratorForModel: () => null,
    resolveColumnTargetPose: () => null,
    resolveFetchDriveRowForLocator: () => null,
    suppressFetchCellForLocator: () => null,
    handleFetchRowSync: () => undefined,
    keepCargoForFetchRowSync: () => false,
    updateExternalScriptContext: () => true,
    refreshModelArrayRepresentation: () => undefined,
    getGeneratedCargoFallbackSpec: () => ({ size: Vector3.One(), color: '#fff', emissiveColor: '#000' }),
    ensureGeneratedCargoFallback: () => undefined,
    ensureGeneratedCargoOutputOwner: () => null,
    syncGeneratedCargoVisual: () => undefined,
    setGeneratedCargoRootPose: (cargo: GeneratedCargoRuntimeEntry, position: Vector3, rotation: Quaternion) => {
      cargo.root.position.copyFrom(position);
      cargo.root.rotationQuaternion = rotation.clone();
    },
    disposeGeneratedCargo: (cargo: GeneratedCargoRuntimeEntry) => cargo.root.dispose(),
    getModelWorldBounds: () => getNodesWorldBounds([track, deck]),
  };

  const context = { scene, state, host } as Record<string, unknown>;
  const stackerDriver = new StackerTelemetryDriver(context as never);
  const rgvNlDriver = new RgvNlTelemetryDriver(context as never);
  context.disposeStackerCargo = (cargo: GeneratedCargoRuntimeEntry) => host.disposeGeneratedCargo(cargo);
  context.disposeConveyorCargo = (cargo: GeneratedCargoRuntimeEntry) => host.disposeGeneratedCargo(cargo);
  context.disposeShuttleCargo = () => undefined;
  context.getOrCreateStackerCargo = (assetCode: string, side: 'front' | 'back') =>
    stackerDriver.getOrCreateStackerCargo(assetCode, side);
  context.getOrCreateConveyorCargo = () => { throw new Error('not used'); };
  context.getOrCreateShuttleCargo = () => { throw new Error('not used'); };
  context.adoptGlobalCargoByTask = () => null;
  context.detachClaimedCargoByReference = () => null;
  context.adoptConveyorPlatformCargo = (locatorEntityId: string) =>
    locatorEntityId === 'slot_2025' ? rgvNlDriver.adoptPlatformCargoForStacker(rgv) : null;
  context.isConveyorPlatformLocator = () => false;
  context.isRgvNlPlatformLocator = (locatorEntityId: string) => locatorEntityId === 'slot_2025';
  context.placeCargoIntoConveyorPlatform = (locatorEntityId: string, cargoKey: string) => {
    if (locatorEntityId !== 'slot_2025') return false;
    if (!rgvNlDriver.canAcceptPlatformPlacedCargo(rgv, platform)) return false;
    const cargo = stackerDriver.detachClaimedCargoByKey(cargoKey);
    if (!cargo) return false;
    if (!rgvNlDriver.acceptPlatformPlacedCargo(rgv, platform, cargo)) {
      state.stackerCargoMeshes.set(cargoKey, cargo);
      return false;
    }
    return true;
  };
  context.resolveRgvNlPlatformDockSupportPosition = (locatorEntityId: string, boxIndex = 0) =>
    locatorEntityId === 'slot_2025' ? rgvNlDriver.resolveStackerDockSupportWorldPosition(rgv, platform, boxIndex) : null;
  context.completeStackerPlatformDelivery = (locatorEntityId: string) =>
    stackerDriver.completePlatformDeliveryImmediately(locatorEntityId);
  context.isStackerFetchingFromPlatform = (locatorEntityId: string) =>
    stackerDriver.isFetchingFromPlatform(locatorEntityId);

  let receivedAt = 1000;
  let lastRgvFields: Record<string, unknown> = {};
  let lastRgvAt = 1000;

  return {
    scene,
    state,
    stacker,
    rgv,
    deck,
    platform,
    stackerDriver,
    rgvNlDriver,
    step(
      stackerFields: Record<string, unknown>,
      rgvFields: Record<string, unknown> | null,
      deltaSeconds = 0.1,
      frames = 1,
    ) {
      for (let i = 0; i < frames; i += 1) {
        receivedAt += 1;
        if (rgvFields !== null) {
          lastRgvFields = rgvFields;
          lastRgvAt = receivedAt;
        }
        // 与 SpecializedTelemetryRuntime.drivers 顺序一致：stacker 先于 rgv_nl
        stackerDriver.applyToModel(
          stacker,
          { ...makeSnapshot(stackerFields, receivedAt), deviceType: 'stacker', assetCode: 'DDJ9' },
          deltaSeconds,
        );
        rgvNlDriver.applyToModel(
          rgv,
          { ...makeSnapshot(lastRgvFields, lastRgvAt), deviceType: 'rgv_nl', assetCode: '2025' },
          deltaSeconds,
        );
      }
    },
    dispose() {
      scene.dispose();
      engine.dispose();
    },
  };
}

test('DDJ9↔2025联动：DDJ9始终锚定2025远端固定对接位，不随2025载货台移动', () => {
  const h = makeStackerRgvNlPairHarness();
  try {
    const dockAtStart = h.rgvNlDriver.resolveStackerDockSupportWorldPosition(h.rgv, h.platform, 0);
    assert.ok(dockAtStart);
    h.step(
      { mode: 3, front_command: 0, front_x: 33, front_y: 1, front_z: 9, front_movement_z: 0 },
      { device_status: 1, device_trajectory: 0, has_goods: 0 },
    );
    const ddj9XAtHome = h.stacker.stackerTelemetry.rootPosition?.x ?? 0;
    assertNear(ddj9XAtHome, dockAtStart.x, 'DDJ9初始位置必须对齐2025远端固定对接位');

    h.step(
      { mode: 3, front_command: 0, front_x: 33, front_y: 1, front_z: 9, front_movement_z: 0 },
      { device_status: 1, device_trajectory: 1, has_goods: 0 },
      0.1,
      20,
    );
    const ddj9XMid = h.stacker.stackerTelemetry.rootPosition?.x ?? 0;
    assertNear(ddj9XMid, ddj9XAtHome, '2025前进途中DDJ9不得随载货台移动');

    h.step(
      { mode: 3, front_command: 0, front_x: 33, front_y: 1, front_z: 9, front_movement_z: 0 },
      { device_status: 2, device_trajectory: 0, has_goods: 0 },
      0.1,
      30,
    );
    const ddj9XAtDock = h.stacker.stackerTelemetry.rootPosition?.x ?? 0;
    assertNear(ddj9XAtDock, ddj9XAtHome, '2025到达远端后DDJ9仍保持同一固定对接位');

    h.step(
      { mode: 3, front_command: 0, front_x: 33, front_y: 1, front_z: 9, front_movement_z: 0 },
      { device_status: 2, device_trajectory: 2, has_goods: 0 },
      0.1,
      30,
    );
    const ddj9XAfterReturn = h.stacker.stackerTelemetry.rootPosition?.x ?? 0;
    assertNear(ddj9XAfterReturn, ddj9XAtHome, '2025后退返回原位时DDJ9绝不得跟随移动');
  } finally {
    h.dispose();
  }
});

test('DDJ9→2025放货时差：2025提前后退时立即结束DDJ9放货并收回货叉，货物随2025运走', () => {
  for (const mode of [3, 4] as const) {
    const h = makeStackerRgvNlPairHarness();
    try {
      const dock = h.rgvNlDriver.resolveStackerDockSupportWorldPosition(h.rgv, h.platform, 0);
      assert.ok(dock);
      const st = h.stacker.stackerTelemetry;
      // 预置 DDJ9 叉上有货（task=301）且 2025 在远端停稳
      const cargo = h.stackerDriver.getOrCreateStackerCargo('DDJ9', 'front');
      cargo.task = '301';
      st.frontCargoKey = JSON.stringify(['DDJ9', 'front']);
      st.frontCargoBoundToFork = true;

      const baseStacker = {
        mode,
        front_command: 3,
        front_x: 33,
        front_y: 1,
        front_z: 9,
        front_task: 301,
        front_signalBits: 131072,
        front_movement_z: 0,
      };
      h.step(baseStacker, { device_status: 2, device_trajectory: 0, has_goods: 0, task: 301 }, 0.1, 2);
      // DDJ9 开始伸叉放货（尚未伸满，货物仍在叉上）
      h.step(
        { ...baseStacker, front_movement_z: 3, front_signalBits: 0 },
        { device_status: 2, device_trajectory: 0, has_goods: 0, task: 301 },
        0.1,
        3,
      );
      assert.ok(Math.abs(st.frontForkOffset) > 0.05, `mode=${mode} 前置：DDJ9货叉正在伸出`);

      // 2025 提前收到后退指令离开远端
      h.step(
        { ...baseStacker, front_movement_z: 3, front_signalBits: 0 },
        { device_status: 2, device_trajectory: 2, has_goods: 1, task: 301 },
        0.1,
        1,
      );
      assertNear(st.frontForkOffset, 0, `mode=${mode} 2025提前后退必须立即收回DDJ9货叉`);
      assert.equal(st.frontForcedPlaceDone, true, `mode=${mode} 必须锁定强制完成防止旧指令重启`);
      assert.equal(h.state.stackerCargoMeshes.size, 0, `mode=${mode} DDJ9侧不得残留货物`);
      assert.equal(h.state.rgvNlCargoMeshes.get(JSON.stringify(['2025', 'cargo'])), cargo, `mode=${mode} 同一货物必须交由2025运走`);

      // 后续若仍收到残留的 command=3 / movement_z=3，不得重新伸叉或刷出第二个货物
      h.step(
        { ...baseStacker, front_movement_z: 3, front_signalBits: 0 },
        { device_status: 0, device_trajectory: 2, has_goods: 1, task: 301 },
        0.1,
        40,
      );
      assertNear(st.frontForkOffset, 0, `mode=${mode} 残留伸叉指令不得重新伸叉`);
      assert.equal(h.state.stackerCargoMeshes.size, 0, `mode=${mode} 残留放货指令不得重复刷货`);
      assert.equal(h.state.rgvNlCargoMeshes.size, 1, `mode=${mode} 2025继续持有唯一货物`);
      assertNear(h.deck.position.z, HOME_Z, `mode=${mode} 2025应顺利把货物运回原位`);
      assertNear(st.rootPosition?.x ?? 0, dock.x, `mode=${mode} DDJ9全过程保持在远端固定对接位`);
    } finally {
      h.dispose();
    }
  }
});

test('2025→DDJ9取货时差：2025仍在原位且快照未刷新时立即吸附到远端并锁定停泊完成交接', () => {
  const h = makeStackerRgvNlPairHarness();
  try {
    // 2025 仍在原位 B 端，有货 task=401
    h.step(
      { mode: 3, front_command: 0, front_x: 33, front_y: 1, front_z: 9, front_movement_z: 0 },
      { working_mode: 1, device_status: 1, device_trajectory: 0, has_goods: 1, task: 401 },
      0.1,
      2,
    );
    assertNear(h.deck.position.z, HOME_Z, '前置：2025仍在原位');
    const cargo = h.state.rgvNlCargoMeshes.get(JSON.stringify(['2025', 'cargo']));
    assert.ok(cargo, '前置：2025上已有待取货物');

    // DDJ9 发起取货伸叉，同时 2025 的快照仍是旧的 device_status=1
    h.step(
      { mode: 3, front_command: 1, front_x: 33, front_y: 1, front_z: 9, front_movement_z: 3, front_task: 401 },
      null,
      0.1,
      1,
    );
    assertNear(h.deck.position.z, STACKER_Z, '取货瞬间必须立即将2025吸附到远端对接位，且同帧旧快照不得拉回');
    assert.equal(h.rgv.rgvNlTelemetry.stackerDockHold, true);
    assert.equal(h.state.stackerCargoMeshes.get(JSON.stringify(['DDJ9', 'front'])), cargo, 'DDJ9必须接管同一货物实例');
    assert.equal(h.state.rgvNlCargoMeshes.size, 0, '2025侧不得再持有或重刷同一货物');

    // 下一帧即使 2025 旧快照依然停留在 status=1 + has_goods=1，也不得重新刷出影子货物
    h.step(
      { mode: 3, front_command: 1, front_x: 33, front_y: 1, front_z: 9, front_movement_z: 3, front_task: 401 },
      { working_mode: 1, device_status: 1, device_trajectory: 0, has_goods: 1, task: 401 },
      0.1,
      5,
    );
    assertNear(h.deck.position.z, STACKER_Z, '取货进行中2025必须保持在远端对接位');
    assert.equal(h.state.rgvNlCargoMeshes.size, 0, 'sensorSpawnBlocked期间不得重复刷出影子货物');
  } finally {
    h.dispose();
  }
});
