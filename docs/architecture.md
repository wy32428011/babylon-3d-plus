# ZENDING 3D EDITOR 整体架构

> 文档基线：`package.json` 版本 `0.4.27`，以当前源码和构建配置为准。本文描述已经实现的结构，不把后续路线当作现有能力。

## 1. 项目定位

ZENDING 3D EDITOR 是面向工业数字孪生场景的桌面 3D 编辑器，核心能力包括：

- 以 `SceneDocument` 为中心编辑、保存和恢复场景；
- 导入 glTF/GLB、DXF、环境模型、HDR/EXR 天空盒及参数化模型包；
- 通过 Babylon.js 渲染基础对象、设备模型、灯光、特效、巡检和漫游内容；
- 通过 MQTT、HTTP Fetch 和本地模拟器驱动运行预览；
- 使用 Blender/Cycles 离线生成独立间接光资产；
- 导出独立 Web Viewer，或向数据中台发布 SOURCE 源工程和 DIST 运行包。

系统不是单纯的 Babylon 展示页，也不是通用游戏引擎。它由 **Electron 桌面能力层、React 编辑器、场景领域模型、共享 Babylon 运行时、独立 Web Viewer、数据中台适配与发布服务** 共同组成。

### 技术基线

| 领域 | 当前实现 |
| --- | --- |
| 桌面壳 | Electron 42，主进程使用 Node.js |
| UI | React 19、TypeScript 6、Zustand 5 |
| 构建 | Vite 8、`@vitejs/plugin-react`、ESM |
| 3D | Babylon.js 9.12，默认 WebGL，保留显式 WebGPU 兼容入口 |
| 遥测 | `mqtt`，桌面端走主进程 IPC，Web Viewer 走浏览器 WebSocket |
| CAD | `@linkiez/dxf-renew` 及项目内 Worker/解析链路 |
| 离线烘焙 | 本机 Blender 4+ / Cycles，由 Electron 主进程启动受控 Python 任务 |
| 归档与传输 | `fflate`、`archiver`、`unzipper` |
| 测试 | Node 内置测试、Playwright、Electron/WebGL/Blender 定向验收 |
| 安装分发 | electron-builder，Windows x64 NSIS |

## 2. 总体视图

```mermaid
flowchart LR
  User[用户] --> Desktop

  subgraph Desktop[Electron 桌面编辑器]
    Main[Electron 主进程<br/>窗口、文件、网络、长任务]
    Bridge[preload.cjs<br/>受控 editorApi]
    UI[React renderer<br/>首页、编辑器、参数化工作台]
    Store[Zustand Store + Commands<br/>编辑状态与撤销历史]
    Runtime[SceneRuntime<br/>共享 Babylon 运行时]
    Main <-- 受控 IPC --> Bridge
    Bridge <-- window.editorApi --> UI
    UI --> Store
    Store --> Runtime
  end

  Main --> FS[本地工程与共享资源目录]
  Main <-- HTTP/HTTPS --> Platform[数据中台]
  Main <-- WS/WSS --> Broker[MQTT Broker]
  Main --> Blender[Blender/Cycles 子进程]

  Export[部署导出 / 数字孪生发布] --> Main
  Export --> Viewer[独立 Web Viewer]
  Viewer --> Runtime
  Viewer <-- HTTP/HTTPS --> Platform
  Viewer <-- WS/WSS --> Broker
  Viewer <-- postMessage --> Host[数据中台大屏宿主]
```

这里有两个不同的应用入口，但共享场景合同和 Babylon 领域运行时：

| 应用 | 入口 | 运行环境 | 职责 |
| --- | --- | --- | --- |
| 桌面编辑器 | `src/main.tsx` → `src/App.tsx` | Electron renderer | 首页、场景编辑、运行预览、资源管理、烘焙、导出与发布 |
| Web Viewer | `src/player/main.tsx` → `src/player/PlayerApp.tsx` | 普通浏览器 | 加载发布快照、实时运行、宿主联动、巡检、漫游和历史回放 |

Viewer 不打包编辑器界面，也不依赖 Electron、Node.js 或本机 Blender。

## 3. 源码分层与模块职责

| 路径 | 层次 | 主要职责 |
| --- | --- | --- |
| `electron/main.ts` | 桌面入口 | 单/多实例、窗口、导航限制、GPU 策略、协议和 IPC 注册、退出清理 |
| `electron/preload.cts` | 进程桥接 | 向可信主页面暴露 `window.editorApi`，不开放通用 Node 能力 |
| `electron/preload.ts` | 桥接类型来源 | 与 CTS 入口保持同一 API 形状，供类型检查和编译链使用 |
| `electron/types.ts` | IPC 合同 | 请求、响应、进度、资产和发布数据结构 |
| `electron/shared/` | 跨进程共享合同 | 场景版本、光照、组合、资源身份、同步计划、发布与追踪等纯逻辑 |
| `electron/ipc/` | 桌面应用服务 | 场景文件、资产授权、数据中台、MQTT、烘焙、导出、发布、更新等 |
| `electron/lighting-bake/` | 外部计算脚本 | Cycles 烘焙、Mip、编码和预处理缓存 Python 脚本 |
| `src/editor/model/` | 领域模型 | `SceneDocument`、Entity、组件、默认值、校验和业务规则 |
| `src/editor/commands/` | 编辑用例 | 可撤销命令、命令历史、场景补丁 |
| `src/editor/store/` | 应用状态 | 组合 Zustand slices，协调文档、选择、资源、光照和预览状态 |
| `src/editor/panels/` | 编辑器 UI | Hierarchy、Scene、Inspector、Project、Console 和业务 Inspector |
| `src/editor/layout/`、`src/editor/ui/` | 工作台外壳 | Toolbar、对话框、快捷键、布局与编辑/预览入口 |
| `src/editor/assets/` | 资源应用服务 | 资源库、同步、恢复、天空盒准备和模型更新等 renderer 侧协调 |
| `src/editor/project/` | 持久化 | 场景序列化、反序列化、迁移和离开保护 |
| `src/editor/deployment/` | 导出与发布协调 | 快照捕获、资源修复、光照准备、IPC 进度与确认流程 |
| `src/editor/authoring/` | 独立参数化工作台 | 模型部件规则、局部外观、独立编辑会话和模型包生成 |
| `src/runtime/babylon/` | 共享 3D 运行时 | 场景同步、模型、选择、光照、环境、特效、生成物和性能诊断 |
| `src/runtime/mqtt/` | 遥测接入 | 连接适配、消息归一、设备快照仓库、模拟器 |
| `src/runtime/assets/` | 运行资源寻址 | `editor-asset://` 到开发/部署 URL 的映射、发布缓存支持 |
| `src/runtime/patrol/`、`roam/`、`opening/` | 专项运行时 | 巡检记录、手动漫游、开场动画 |
| `src/player/` | Viewer 宿主 | 配置解析、加载门控、运行控制、缓存、宿主通信和详情联动 |
| `src/shared/` | 浏览器侧共享能力 | 通用 ID、UI、场景选择和跨模块协议 |
| `scripts/` | 工程工具 | 开发启动、构建、测试编排、验收、资源和发布脚本 |
| `tests/` | 验证 | Node 契约、Electron 集成、浏览器/WebGL、性能和专项回归 |

### 需要注意的依赖方向

- UI 通过 Store 发起编辑，不把 React 组件状态作为场景持久化来源。
- `SceneDocument` 是持久化业务数据的权威；Babylon 节点只保存运行时状态。
- `src/runtime/babylon/` 复用 `src/editor/model/` 的类型和规则，因此“editor”目录同时包含跨 Editor/Viewer 共享的场景合同，并不表示 Viewer 加载了编辑器 UI。
- 主进程与 renderer 共用的数据合同优先放在 `electron/shared/`，避免通过 IPC 传递任意对象或函数。
- 参数化工作台使用独立 `AuthoringSession`，不直接改写主编辑器的全局场景 Store。

## 4. 桌面进程与安全边界

### 4.1 Electron 主进程

`electron/main.ts` 是桌面能力唯一聚合入口，负责：

1. 解析实例模式和 `zending3d://` 深链；
2. 配置高性能 GPU、软件渲染禁用策略和生产环境 GPU 相关开关；
3. 注册 `editor-asset://` 安全协议；
4. 注册项目、资源、MQTT、光照烘焙、导出、发布、更新等 IPC；
5. 创建带 `contextIsolation: true`、`nodeIntegration: false` 的主窗口；
6. 开发态加载 Vite URL，生产态加载 `dist/index.html`；
7. 在窗口关闭和应用退出时确认未保存修改并回收长任务。

所有需要文件系统、系统对话框、外部进程或桌面网络能力的 renderer 功能，都应沿用这条路径，而不是在 React 中引入 Node API。

### 4.2 受控 IPC

`electron/preload.cts` 只暴露命名明确的 `window.editorApi` 方法。主进程通过 `electron/ipc/trustedEditorIpc.ts` 对 IPC 调用做统一来源检查：

- 调用必须来自已登记窗口的主 frame；
- 当前 URL 必须与主进程记录的编辑器入口匹配；
- 业务处理器继续校验参数、任务 ID、窗口归属和项目会话。

长任务使用 `requestId`、`AbortController` 和 sender/webContents 归属进行取消与进度回传；旧任务不能向新窗口或新场景写入状态。

### 4.3 本地资源协议

场景中以 `editor-asset://local/<编码路径>` 保存受控资源引用。不同环境使用不同解析方式：

| 环境 | 解析方式 |
| --- | --- |
| Electron | 自定义协议处理器解码 URL，并只读取当前会话已授权的根目录或文件 |
| Vite 开发页 | `/__editor_asset__/` 中间件，仅暴露配置允许的开发资源根目录 |
| Web Viewer | 先安装 `asset-manifest.json`，再把虚拟 URL 映射为部署包内 HTTP(S) URL |

主进程会检查真实路径、普通文件身份及链接/Junction 风险；场景 JSON 中的路径本身不构成读取授权。

### 4.4 Web 与模型脚本边界

- Viewer 的 `runtime-config.json`、项目运行配置和资产清单都有严格解析与 URL 限制。
- MQTT 地址只接受无内嵌凭据的 `ws://` / `wss://`，静态配置不应保存秘密。
- Viewer 与大屏宿主的 `postMessage` 需要校验 origin、source 和协议；可嵌入父页面由项目运行配置控制。
- 外置模型脚本属于显式可信代码边界，只能使用可信模型包；相关 CSP 和预编译要求见 `docs/scene-web-export.md`。

## 5. 场景领域模型与编辑状态

### 5.1 SceneDocument

`src/editor/model/SceneDocument.ts` 定义场景根对象：

- `id`、`name`；
- `entityIds`：稳定的层级遍历顺序；
- `entities`：以实体 ID 为键的 Entity 字典；
- `selectedEntityId`：编辑选择字段，成功加载时重置；
- `mqttConfig`、`fetchConfig`；
- `sceneSettings`：相机、灵敏度、环境、天空盒、区域视角、开场、模型入场、光照、外观和历史回放等。

Entity 由 `parentId` / `childrenIds` 组织层级，通过 `components` 组合能力。组件覆盖：

- Transform、基础 Mesh、模型资产、灯光和相机；
- CAD 参考、虚拟定位线框、天空盒和大屏；
- 模型生成器、设备/AGV/涂装线产生器；
- 遥测绑定、设备零件、组合实例和阵列实例；
- POI 特效、图表立标、告警、点击事件、自动巡检和漫游出生点。

Hierarchy 文件夹主要是组织和显隐/锁定分组，不是通用父子 Transform 继承系统。

### 5.2 单一 Store 与 slices

`src/editor/store/editorStore.ts` 对外保留一个 Zustand Store，内部按领域拆分：

| Slice | 职责 |
| --- | --- |
| `sceneDocumentSlice` | 文档、实体编辑、命令提交、保存/加载、撤销/重做 |
| `selectionAndViewportSlice` | 选择、Gizmo、相机、视口和临时空间信息 |
| `projectAssetsSlice` | 项目资源、环境应用和资源事务 |
| `dataPlatformAndPublishSlice` | 数据中台资源状态及发布协同 |
| `lightingManagerSlice`、`lightingOperationsSlice` | 光照草稿、管理器、烘焙请求和结果 |
| `runtimePreviewAndTelemetrySlice` | 编辑/预览切换、MQTT/Fetch 配置、巡检控制 |

跨领域变更仍通过同一个 `set/get` 原子提交。`sceneSessionId` 标识一次场景会话，即使同一文件重新打开也会更新，用来隔离迟到的异步回调。

### 5.3 命令与撤销

`Command` 是纯文档转换合同：

```ts
type Command = {
  label: string;
  execute(scene: SceneDocument): SceneDocument;
  undo(scene: SceneDocument): SceneDocument;
};
```

- 新命令执行后清空 redo 栈；
- 历史最多保留 200 条；
- `scenePatch.ts` 优先保存变更实体和必要顶层字段，避免每条命令都长期持有整份旧场景；
- 拖动等连续交互区分“运行时预览”和“最终命令提交”，避免每个指针事件都生成历史记录；
- 运行预览禁止常规编辑命令；
- 场景切换会重置历史、选区、临时预览和异步事务。

### 5.4 持久化与兼容

`src/editor/project/SceneSerializer.ts` 是所有场景读写和发布的共同规范化入口：

```text
SceneDocument
  → 光照/结构迁移与规范化
  → 可持久化快照（剔除运行态派生数据）
  → { version, units, scene } JSON
```

当前约定：

- 外层场景文件版本为 **7**，读取兼容 1–7；
- 单位固定为米，写入 `units.length = "meter"`；
- 模型通过 `lengthUnit + unitScaleToMeters` 保留源单位换算；
- 反序列化执行结构、引用、枚举、有限数值和组件合法性检查；
- 场景文件版本与光照版本、资产索引版本、Viewer 运行配置版本相互独立；
- 旧场景只在内存迁移，不因打开而自动写盘或启动 Blender；
- Babylon 对象、运行时测量、动态生成货物、遥测快照和命令历史不进入场景文件。

## 6. Babylon 运行时

### 6.1 视口与运行时门面

`createEngine.ts` 创建 Engine、Scene、ArcRotateCamera、网格地面、相机控制和渲染循环，并提供：

- 上下文丢失/恢复与渲染异常状态；
- 聚焦、跟随、标准六面视角、透视/正交切换；
- 硬件加速校验；
- 自适应分辨率等显式会话选项；
- 可选 WebGPU 初始化及失败后的完整 WebGL 回退。

默认和完整业务路径仍是 WebGL。WebGPU 只在显式请求且场景能力兼容时启用；运行预览、光照管理和未纳管的材质/脚本能力会回到 WebGL。

`SceneRuntime` 是 Editor 与 Viewer 共用的运行时门面，负责构造、协调和释放各领域 Controller。`SceneDocumentController` 保存的是“最近同步快照”，用于差异判断，不是另一份可持久化业务权威。

主要 Controller 分组如下：

| 领域 | 代表模块 |
| --- | --- |
| 文档与模型 | `SceneDocumentController`、`ModelAssetRuntimeController`、`ModelParameterBindingController` |
| 阵列与变体 | `ModelArrayRuntimeController`、`ParameterVariantHostPool` |
| 环境与表现 | `EnvironmentAndSkyboxController`、`SceneMeshPresentationController` |
| 编辑交互 | `ScenePickingAndSelectionController`、`SceneTransformPreviewController` |
| 生成与遥测 | `GeneratedModelOutputController`、`SceneTelemetryController` |
| 库存与参考 | `SceneLocatorController`、`SceneLocatorFetchController`、`SceneCadReferenceController` |
| 巡检、特效与就绪 | `ScenePatrolAndRoamController`、`ScenePoiAndEffectsController`、`SceneTriangleAndReadinessController` |

### 6.2 编辑到渲染的数据流

```mermaid
flowchart LR
  Action[Toolbar / Panel / Gizmo] --> Store[useEditorStore]
  Store --> Command[Command / ScenePatch]
  Command --> Document[新的 SceneDocument 快照]
  Document --> View[SceneViewPanel]
  View --> Decision{变更类型}
  Decision -->|选区| Selection[syncSelection]
  Decision -->|单模型参数| Parameters[syncModelParameters]
  Decision -->|满足条件的局部变化| Local[syncEntitiesLocally]
  Decision -->|其它结构或全局变化| Full[sync]
  Selection & Parameters & Local & Full --> Controllers[领域 Controllers]
  Controllers --> Babylon[Babylon Scene / Nodes / Materials / Lights]
  Babylon --> Feedback[测量、统计、就绪、错误与性能回调]
  Feedback --> Store
```

完整同步会计算组件集合和层级有效状态，释放消失对象，只同步引用变化或运行资源不完整的实体。编辑态还可生成 thin-instance 派生计划；该计划只改变运行时呈现，不替代原场景中的独立逻辑实体。

### 6.3 资源与性能机制

当前运行时包含以下横切机制：

- 固定并发的资产加载和分帧初始化；
- 安全模型的源容器共享、实例隔离和材质/纹理所有权管理；
- 模型阵列、参数变体和 thin instance 更新；
- 本地 KTX2 解码 Worker、按需模块和对话框加载；
- 模型生成模板预取与共享缓存；
- 首帧就绪门控、模型/环境/天空盒错误传播；
- 场景三角面统计、帧时间、GPU 和项目打开链路诊断。

默认关闭的实验优化保持会话级，不自动写入旧场景配置。

### 6.4 生命周期与释放

Editor 的 `SceneViewPanel` 和 Viewer 的 `PlayerApp` 分别承担宿主编排，但都必须显式释放：

- MQTT/Fetch 和模拟器；
- 巡检、漫游、开场与模型入场控制器；
- Gizmo、选择层和特效；
- SceneRuntime 各领域资源；
- Babylon Scene/Engine、Worker 和发布缓存订阅。

`SceneRuntime.dispose()` 先阻止新工作并停止帧回调，再按依赖顺序归还共享资源。主进程退出也会取消 MQTT、发布、导出、项目同步和烘焙任务。

## 7. 实时数据与运行预览

### 7.1 编辑态与预览态

运行预览不是另存一份场景，也不是重新创建一套编辑器：

1. Store 校验 MQTT、环境、CAD 和烘焙状态；
2. 切换到 `runtimeMode = 'preview'`，禁用编辑命令和 Gizmo；
3. `SceneRuntime.beginTelemetryPreview()` 捕获模型基线并启动生成器/遥测逻辑；
4. 连接真实 MQTT 或启动本地模拟器；
5. 退出时停止输入、清除动态产物并恢复预览前模型基线。

Viewer 没有编辑态，但复用同一个 SceneRuntime 的遥测、生成器、光照和交互能力。

### 7.2 MQTT 数据流

```mermaid
flowchart LR
  Config[SceneDocument.mqttConfig] --> Adapter{运行环境}
  Adapter -->|Electron| MainIPC[mqttIpc.ts<br/>主进程 mqtt.js]
  Adapter -->|Browser / Viewer| BrowserClient[MqttTelemetryClient<br/>MQTT over WebSocket]
  Adapter -->|本地模拟| Simulator[StackerTelemetrySimulator]
  MainIPC --> Events[受控 mqtt:event]
  Events --> Normalize
  BrowserClient --> Normalize[EPV / 安全 JSON Path 归一化]
  Simulator --> Normalize
  Normalize --> TelemetryStore[DeviceTelemetryStore<br/>当前/上一帧快照]
  TelemetryStore --> Frame[SceneTelemetryController<br/>逐帧消费]
  Frame --> Devices[设备运动、动态生成、货物、告警、箭头与特效]
```

关键约束：

- 设备身份由 `sourceId + deviceType + assetCode` 组合隔离；
- 统一入口负责解析、去重/时序判断、快照更新和消息通知；
- 配置代际、连接代际和订阅签名阻止旧连接污染新状态；
- 历史回放时切换输入通道和虚拟时钟，避免实时 MQTT 写入历史画面；
- HTTP Fetch 用于库存等定时/全量数据，不复用 MQTT 消息协议。

## 8. 资源、数据中台与工程会话

### 8.1 本地工程布局

典型工程包含：

```text
<project>/
├─ .babylon-editor/
│  ├─ asset-index.json
│  ├─ data-platform-binding.json
│  └─ 其它同步、发布或暂存数据
├─ Scenes/
│  └─ *.scene.json
└─ Assets/
   ├─ Models/
   ├─ Environments/
   ├─ Skyboxes/
   ├─ Images/
   └─ LightingBakes/
```

资产索引记录模型包、修订、源单位、脚本、参数和来源。数据中台项目默认写入所选工作区的 `Projects/{projectId}`，可复用资源写入 `SharedResources`；安装态默认工作区位于 Electron `userData/data-platform-workspace`，避免写入只读安装目录。

最近项目、最近场景、数据中台配置、更新状态和本机 Blender 配置属于应用/用户数据，不属于场景文档。

### 8.2 数据中台打开与同步

主进程承担项目打开事务：

1. 根据项目 ID 解析本地工程目录和共享缓存目录；
2. 下载并安全解压 SOURCE 工程包；
3. 校验目录结构、场景版本、入口 manifest 和资源；
4. 将包内引用重定位到本地目录；
5. 通过 staging、备份和原子提升写入工程，失败时回滚；
6. 本地与远端内容不同时保留 `Conflicts` 副本，不尝试隐式合并；
7. 激活项目和资源授权，再由 renderer 加载入口场景；
8. 定向同步场景实际引用的模型、组合、环境、天空盒、图片和大屏索引。

模型同步按稳定资源身份、revision、文件大小和 SHA-256 校验；场景恢复结果只有在当前项目、场景和会话仍匹配时才能提交。

### 8.3 参数化模型与独立工作台

普通模型包可携带 `meta.json`、参数 schema、脚本和贴图。场景实例保存参数快照、实例值、资源身份和修订；模型更新时保留仍合法的实例值。

`src/editor/authoring/` 是独立工具入口，负责从 GLB 或既有包生成可移植参数化模型。它使用独立编辑会话、IndexedDB 临时保存和 ZIP 工程导入导出，不直接修改当前 SceneDocument；生成结果进入模型包链路后才被主场景消费。

## 9. 光照、天空盒与离线烘焙

### 9.1 职责分工

- Babylon 原生灯光、ENV/IBL、`ShadowGenerator` / `CascadedShadowGenerator` 负责实时直接光和阴影；
- Blender/Cycles 只负责编辑器发起的静态间接光与相关离线产物；
- Viewer 只读取已经生成的资产，不要求安装 Blender；
- 显示外观与照明配置分别保存，修改纯显示效果不应被当作几何/GI 输入变化。

统一编辑入口是 `LightingBakeManager`，renderer 负责捕获材质、几何和配置，主进程负责资源预算、授权、任务、外部进程和产物提升。

### 9.2 烘焙链路

```text
SceneDocument + Babylon 当前场景
  → renderer 几何/材质/探针捕获与预检
  → lighting-bake IPC（窗口、项目和任务归属校验）
  → 独立任务 staging、输入 JSON 与二进制几何/纹理
  → Blender --background + 受控 cycles_bake.py
  → 进度/内存/设备日志协议
  → 图集、几何和探针产物校验
  → Assets/LightingBakes 正式提升与授权
  → SceneLightingBakeSnapshot 回写并通过 Store 应用
  → SceneRuntime 材质插件加载
  → 保存、SOURCE/DIST 和 Viewer 复用同一结果签名
```

任务支持取消、超时、资源预算、项目切换失效和失败清理；候选产物验证成功前不替换有效旧结果。

### 9.3 天空盒

编辑器保留 HDR/EXR 原始资源及派生 Babylon ENV 的内容身份。Editor/Viewer 运行时加载预过滤 ENV，并创建 Babylon 原生无限远天空盒；选择“场景天空盒”作为照明来源时，同一 ENV 也用于 IBL。

SOURCE 保留原图与 ENV 以支持继续编辑，独立部署和 DIST 只携带运行所需 ENV，并清除原始本机路径。

## 10. 导出、发布与 Viewer 启动

### 10.1 两条相互独立的交付路径

| 路径 | 输出 | 目标 |
| --- | --- | --- |
| Web 部署导出 | 本地目录或 ZIP | 静态 HTTP/HTTPS 托管，独立打开场景 |
| 数字孪生发布 | SOURCE ZIP + DIST ZIP + 远端版本/发布记录 | 数据中台托管、版本管理和大屏嵌入 |

两者都从当前内存场景捕获快照，可以包含尚未手动保存的编辑；都必须经过统一序列化、资源收集、路径改写和 Viewer 能力校验。

### 10.2 独立 Web 部署导出

renderer 的 `useDeploymentExport` 负责场景快照、天空 ENV 准备、IPC 状态和取消；主进程 `deploymentExportIpc.ts` 负责：

1. 校验请求、输出位置和 Viewer 模板完整性/能力；
2. 收集模型、环境、天空盒、DXF、脚本、贴图和光照产物；
3. 复制预构建 Viewer 和资产，计算大小与 SHA-256；
4. 生成 `runtime-config.json`、`project/scene.json` 和 `project/asset-manifest.json`；
5. 在 staging 中完成全部工作后发布目录，或生成临时 ZIP 后替换正式结果。

目录输出不会覆盖既有同名目录；失败或取消只清理由本任务创建的临时路径。

### 10.3 数字孪生发布

发布由 renderer 协调和主进程服务共同完成：

```text
发布目标预检（targetToken、版本和资源基线）
  → 捕获项目全部场景与数据中台资源快照
  → 恢复/重关联模型、环境和天空盒引用
  → 等待实际运行时就绪，准备光照与 ENV
  → 主进程再次校验准备凭据、快照和资源修订
  → 保存入口场景与本地绑定
  → 构建可回编辑 SOURCE 包
  → 构建自包含 Viewer DIST 包
  → 创建远端发布任务并分别上传双包
  → 提交版本、切换线上发布
  → 更新本地绑定和场景保存基线
```

资源快照冲突会有界重试整个准备过程；版本冲突保留 SOURCE 冲突副本。公开 DIST 会移除 Fetch API Key 等不应公开的凭据。

### 10.4 Viewer 启动顺序

`PlayerApp` 的主要启动顺序为：

1. 读取并严格校验 `runtime-config.json`；
2. 安装与发布版本匹配的缓存和资源一致性保护；
3. 读取场景文本；数字孪生模式再读取项目级运行配置；
4. 读取并安装资产清单，再用统一 `deserializeScene` 解析场景；
5. 创建硬件加速 Babylon 视口并恢复保存的相机；
6. 创建 SceneRuntime，同步实体、环境、天空盒、光照和首帧资源；
7. 启动遥测/Fetch、巡检、漫游、宿主联动和交互控制；
8. 等待实际资源结算与首帧验证，再解除加载蒙版并进入开场/运行交互。

运行配置和资产 URL 不等于可信任内容：所有入口仍需通过结构、来源、摘要和能力检查。

## 11. 构建、开发启动与安装包

### 11.1 构建产物

| 产物 | 来源 | 用途 |
| --- | --- | --- |
| `dist/` | 根 `vite.config.ts` | Electron 加载的 React 编辑器 renderer |
| `dist-electron/` | `tsconfig.node.json`、TypeScript 构建脚本 | 主进程、preload 和共享 IPC 模块；同时复制烘焙 Python |
| `dist-viewer-template/` | `vite.viewer.config.ts` | 独立 Viewer 模板，包含 index、巡检详情页、静态资源与能力清单 |
| `release/` | electron-builder | Windows 免安装目录、NSIS 安装包和更新元数据 |

`npm run build` 依次执行 TypeScript 构建、编辑器 Vite 构建和 Viewer 模板构建。Viewer 构建会生成能力清单，对最终运行代码签名，供导出器拒绝不兼容或被破坏的模板。

打包时 `dist/`、`dist-electron/` 进入应用；Viewer 模板、内置天空盒和内置模型包作为额外资源携带。

### 11.2 开发启动

`npm run dev:electron` 不只是并行打开两个进程：

1. 从 5173 开始选择可用端口；
2. 启动绑定 `127.0.0.1` 的 Vite；
3. 预热首屏关键模块；
4. 构建 Viewer 模板和 Electron 产物；
5. 启动 Electron，并让它加载实际选择的 Vite 地址。

`npm run dev` 只启动 renderer，不能证明文件、MQTT IPC、项目打开或发布等桌面能力可用。

### 11.3 生产运行约束

- Windows x64 NSIS 是当前正式安装包目标；
- 生产视口要求可确认的硬件 GPU，不静默回退 SwiftShader/WARP 等软件渲染；
- 最近记录、用户配置和默认工作区写入 `userData`，不写安装目录；
- 独立 Viewer 必须通过 HTTP/HTTPS 访问，不支持直接双击 HTML。

## 12. 可观测性与错误处理

系统把启动、加载和长任务视为显式状态，而不是仅依赖控制台异常：

- React 根错误边界把 renderer 启动异常转换为可见错误页；
- Electron 记录 renderer 加载失败、preload 错误和进程退出；
- Scene View/Viewer 展示 WebGL 上下文丢失、恢复和渲染异常；
- 场景准备覆盖资源同步、模型、环境、天空盒、合批和真实首帧；
- Console 接收编辑、MQTT、资源、导出、发布和烘焙日志；
- 性能监控提供帧、模型、加载和遥测诊断；
- 项目打开追踪覆盖主进程、IPC、renderer 和 runtime 阶段；
- 导出/发布/烘焙通过 requestId 或 jobId 关联进度、取消与终态。

Node/NullEngine 契约只能证明对应逻辑，不能替代真实 Electron、浏览器 WebGL、外部服务、Blender 或性能验收。

## 13. 测试与质量门禁

测试按变更领域选择，不把所有验证混为一个“通过”。

| 层级 | 代表入口 | 证明范围 |
| --- | --- | --- |
| 类型与静态质量 | `npm run typecheck`、`typecheck:quality`、`lint`、`format:check` | renderer/Electron 编译、指定纯模块、代码规范 |
| 默认 core | `npm test` / `npm run test:ci` | `scripts/test-groups.mjs core` 登记的有限核心组 |
| 领域契约 | `test:scene-loading`、`test:babylon-optimization`、`test:lighting-*`、`test:manual-roam` 等 | 对应领域的 Node/NullEngine/纯逻辑回归 |
| 契约领域 | `npm run test:contracts` | editor、effects、motion、observability、opening、resources 分组 |
| 集成 | `npm run test:integration` | 需要 Electron 构建等前置的独立集成组 |
| Smoke/真实运行 | `npm run test:smoke` 及各专项 smoke | 大场景、真实窗口、安装包、WebGL、GPU 等指定场景 |
| 外部计算 | `test:lighting-bake:cycles` 等 | 真实 Blender/Cycles 链路，需本机条件 |

`npm test` 通过不等于全仓测试通过，也不等于真实渲染或性能通过。测试入口、平台和前置条件以 `docs/test-inventory.md`、`docs/test-groups.md` 为准。

## 14. 常见扩展方式

### 14.1 新增实体组件

建议沿以下顺序实现：

1. 在 `src/editor/model/components.ts` 定义可持久化数据结构；
2. 在模型层提供默认值、校验、归一化和业务约束；
3. 在 `SceneSerializer.ts` 接入读取、保存和必要迁移；
4. 在 commands 与 Store slice 中提供可撤销编辑入口；
5. 在 Inspector/Hierarchy/Toolbar 接入 UI；
6. 在 SceneRuntime 对应 Controller 中实现同步和释放；现有 Controller 过宽时优先新增明确领域模块，而不是继续堆叠门面；
7. 若进入 Viewer，补齐资源遍历、SOURCE/DIST 打包、资产映射和运行时就绪；
8. 添加对应领域测试，并按变更类型运行真实 Electron/WebGL 验收。

### 14.2 新增桌面 IPC 能力

需要同时修改：

- `electron/types.ts` 或 `electron/shared/` 中的请求/响应合同；
- `electron/preload.cts` 与对应类型来源；
- `electron/ipc/` 中经 `editorIpc` 注册的主进程处理器；
- `electron/main.ts` 的注册及必要退出清理；
- renderer 侧服务/Store，不直接使用 Node；
- 来源、参数、任务归属、取消、旧请求回写和窗口销毁测试。

### 14.3 新增 Viewer 能力

除 Editor 画面外，还要检查：

- Player 是否复用相同 SceneDocument 和 SceneRuntime 语义；
- 资源是否被导出收集并改写为包内 URL；
- Viewer 模板能力清单是否需要扩展；
- SOURCE 能否继续编辑，DIST 是否只含公开运行数据；
- 首帧门控、取消、释放和宿主 postMessage 是否完整；
- 是否已做真实生产 Viewer/WebGL 验证。

### 14.4 修改持久化或共享资源

必须保持：

- 旧场景读取和保存兼容，打开旧文件不产生隐式写盘副作用；
- 场景单位始终为米；
- 资源修订、内容 SHA、来源和实例身份可追踪；
- 共享几何、材质、纹理和缓存有明确所有权及实例隔离；
- 项目/场景切换后，迟到的下载、编译、烘焙或发布结果不能提交到新会话。

## 15. 当前架构边界

- 这是面向工业场景的编辑器与 Viewer，不是完整 Unity 替代品；通用插件系统、完整动画/物理/Terrain 等不属于当前核心能力。
- 组件模型是项目特定的场景实体模型，不是开放 ECS 插件框架。
- 普通 Vite 浏览器页只能提供不依赖 Electron 的降级入口，不能代表完整桌面功能。
- 外置模型脚本和发布包必须来自可信项目，不能把场景文件当作无权限沙箱。
- WebGPU 是显式兼容路径，当前完整业务保证仍以 WebGL 为主。
- 大场景能力依赖真实资产、GPU 和定向验收；静态共享或 Node 测试通过不能推出生产性能结论。

## 16. 专题文档导航

- 使用与功能：[README](../README.md)、[当前功能清单](features.md)、[编辑器基础操作](editor-operations.md)
- 场景 Web 导出：[场景 Web 部署导出](scene-web-export.md)
- 混合光照与烘焙：[混合光照指南](hybrid-lighting.md)
- 参数化工作台：[工作台说明](parametric-authoring-workbench.md)、[内部接口](../src/editor/authoring/IMPLEMENTATION.md)
- 模型运行时优化：[Babylon 模型运行时优化](babylon-model-runtime-optimization.md)
- 领域能力：[领域专题指南](domain-guides.md)
- 测试分组与清单：[测试说明](test-groups.md)、[测试清单](test-inventory.md)
- 持续工程约束：[AGENTS.md](../AGENTS.md)
