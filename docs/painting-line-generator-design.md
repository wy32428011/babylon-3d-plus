# 涂装线产生器 POI 组件设计方案

> 状态：业务图与后台解析已实施；真实线体加载及主路线运动学验收仍阻塞<br>
> 设计日期：2026-12-04<br>
> 实施日期：2026-12-07<br>
> 最近更新：2026-12-09（场景线体地图与下层主路线）<br>
> 目标小车：`SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/ZYF_EQ_TZXC.glb`<br>
> 目标线体：`SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/涂装线拆分段01.glb`

## 1. 设计结论

新增一个名为 **“涂装线产生器”** 的 POI 组件，由该组件统一负责：

- 创建和展示内置行走路线，或引用场景中涂装线线体提供的下层主路线；
- 接收并绑定用户拖入的“涂装线小车”模型；
- 保存路线、播放方式和初始行程等配置；
- 在运行预览和 Viewer 中推进小车行程；
- 建立小车内部装配枢轴；
- 求解 4 个轮组、2 根次级梁和 Base 的被动铰接位姿；
- 为后续外部设备驱动提供统一行程输入接口。

小车模型本身不订阅 MQTT，不保存运动算法，也不作为轨迹或播放状态的权威来源。普通刚性货物沿输送线直线移动的逻辑不适用于本组件。

稳定类型 ID 使用 `painting-line-generator`，场景数据挂在独立的 `components.paintingLineGenerator` 下，与 AGV 产生器一样通过专用 Store 和 Inspector 创建、编辑；不属于 EFF 特效类型，也不使用通用特效的颜色、密度、速度或数据映射字段。2026-12-07 之前短暂使用的 `poiEffect` 结构仅在读取时兼容迁移。

## 2. 已确认的模型结构

GLB 当前有 8 个节点、7 个网格，没有骨骼和动画。实际节点层级为：

```text
ZYF_EQ_TZXC
├─ Base
├─ Rail_01_M
├─ Rail_01_R
├─ Rail_02_M
├─ Rail_02_R
├─ Rail_03_M
└─ Rail_04_M
```

各网格职责：

| 节点 | primitive0 | primitive1 | primitive2 |
| --- | --- | --- | --- |
| Base | 主横梁 | 吊杆、吊钩和连接件 | — |
| Rail_XX_M | 轮组承载板 | 黑色轮组 | 竖向连接轴 |
| Rail_XX_R | 次级横梁 | 竖向连接轴 | — |

`Rail_01_M_primitive1` 等名称是 Babylon 拆分多材质网格后形成的渲染节点，不是独立机械枢轴。运行时动画必须作用于完整的 `Rail_XX_M`，primitive1 只用于标定轮组参考点。

目标机械关系为：

```text
                    Base
              ┌──────┴──────┐
         Rail_01_R       Rail_02_R
          ┌───┴───┐         ┌───┴───┐
       Rail_01_M Rail_02_M Rail_03_M Rail_04_M
```

### 2.1 初始标定值

以下数值用于校验实现，运行时仍应从模型归一化后的静止矩阵和几何中提取精确值：

| 测量项 | 标定值 |
| --- | ---: |
| M 节点到轮轴中心的局部 Y 偏移 | 0.236000 m |
| 轮组半径 | 0.0408335 m |
| M1—M2 水平间距 | 1.120010 m |
| M3—M4 水平间距 | 1.120056 m |
| M2—M3 静止水平间距 | 0.879990 m |
| Rail_01_R—Rail_02_R 间距 | 2.000000 m |
| M 枢轴相对所属 R 原点的高度 | 0.218000 m |
| R 枢轴相对 Base 原点的高度 | 1.260171 m |

从当前几何推定：本地 X 是直线行走方向，本地 Y 是竖直方向，本地 Z 是轮轴方向，内部转弯关节主要绕本地 Y 被动旋转。上述数值只作为当前模型的几何回归基准，不再作为编辑器求解常量。

### 2.2 模型包装配声明

模型能力由包内 `meta.json` 顶层 `paintingLineRig` 声明，不读取文件名，也不依赖扫描器未采用的包内 `deviceType`。现有元数据链会把它保存到 `modelAsset.metaExtensions.paintingLineRig`，并随共享模板、场景保存、模型同步及 SOURCE/DIST 透传。权威示例就是目标模型包的 `meta.json`。

| 字段 | 含义 |
| --- | --- |
| `version=1`、`kind=four-wheel-linked-carrier` | 装配协议及本求解器支持的四轮组双次级梁机构 |
| `baseNode` | Base 视觉节点 |
| `rockers[].node` | 两个次级梁节点，数组顺序同时定义运动学顺序 |
| `rockers[].wheels[].node` | 每个次级梁按顺序关联的两个 M 节点 |
| `rockers[].wheels[].trackMesh` | 用于测量轮轴中心的实际网格 |
| `axes` | V1 显式要求 `forward=x`、`up=y`、`joint=y`；其它轴向暂拒绝，不静默猜测 |
| `trackReference=wheel-axle-center` | 内置路线表示轮轴中心线 |
| `defaultAxleHeightMeters` | 首次拖入模板或直接绑定实例时采用的默认轮轴高度；模型包 JSON 使用十进制字符串，避免中台上传高精度数字，编辑器清洗后恢复为有限 `number`，并兼容旧数字声明 |

声明清洗要求节点名非空且不重复，必须恰好包含两组 R、每组两个 M 和对应轮轨网格。缺失声明、非法结构或几何测量失败时，不允许拖入为模板；运行中声明失效则解除装配并恢复原模型，不回退到文件名或内置节点猜测。

轮距、Base 长度、轮轴相对 M 的偏移和 M 相对 R 的局部偏移不写死在声明或编辑器中。`PaintingLineRig` 在加载后的静止装配坐标框内从真实网格与节点矩阵测量，生成 `PaintingLineRigMeasurements` 后传给通用约束求解器。修改 GLB 尺寸后无需修改编辑器常量，但仍需重新验证曲线半径是否可解。

第一期只支持水平 XZ 平面内的路线。上下坡、垂直弯和空间扭转不在第一期范围内，因为现有模型是否已经具备相应俯仰机械自由度尚未确认。

### 2.3 线体模型包、业务图与下层主路线

线体 GLB 的 `EQ_04_CarryTrack` 下有 161 个轨道分段，另有 `EQ_04_EmptyChain` 等非轨道内容。根节点带 100 倍源缩放和坐标轴旋转；加载后轨道位于水平 XZ 平面，不能把 GLB 原始节点平移直接当作场景坐标。节点局部 XY 是轨道平面，局部 Z 的最小层是下层；主路线使用下层中心线，不混合上下层。GLB 二进制解析还必须复现当前 Babylon glTF 加载链的 X 手性转换（最终场景 X 取反），否则归一化中心和曲线横向宽度都会错误；ST21_ST22 的 Babylon 世界矩阵归一化坐标已作为固定回归基准。

模型包 `meta.json.paintingLineMap` 是编辑器识别的权威声明。v2 不再把整张图压扁成一组无来源点列：

| 字段 | 含义 |
| --- | --- |
| `version=2`、`kind=carry-track-business-graph`、`parserVersion=1` | 业务图声明与解析器协议 |
| `sourceNode=EQ_04_CarryTrack` | 只解析该节点的直接子网格 |
| `sourceGlbFile/sourceGlbSha256` | 声明对应的 GLB 文件及 SHA-256，用于变化检测和提交前复核 |
| `referenceLayer=lower`、`coordinateSpace=normalized-model-meters` | 下层轮轴中心线及底部中心归一化后的模型米制坐标 |
| `segments[].id/sourceNode` | 稳定段 ID 和 GLB 原始节点名 |
| `segments[].from/to/kind` | 名称恢复的业务起终点；无下划线节点是 `junction` 长点且 from=to，不是零长度点 |
| `segments[].branch` | `DCxxFB_*` / `DCxxFS_*` 统一归属 `DCxx`，分别保存 FB/FS 出口属性 |
| `segments[].geometry.kind/path` | `line` 或 `composite`；path 是九位小数的紧凑 XYZ 字符串，读取时恢复数值，避免元数据节点数超限 |
| `tracks[].id/name/closed/segmentIds` | 显式有序业务路线，不按最长几何路径或端点距离猜测拓扑 |

当前主路线经用户确认为 `DC3 → ST22`，DC3/DC4 选择 FB、DC5 选择 FS，共 13 段，依次包含 DC3、DC4、ST17 三个长点。路线查找按 from/to 和分支属性执行；几何只负责每段形状及前后方向。业务连接与空间坐标分离，同名端点相距较远时不焊接、不修改 GLB，也不删除业务关系。

`resolvePaintingLineTrackPoints` 从显式段序列派生运行时采样。不超过 1 cm 的重复端点只作数值去重；超过 0.1 m 的端点差保留为显式业务汇合诊断，运行时生成不写回模型包的 Hermite 平滑过渡。该过渡不代表真实轨道已验收，仍须通过四轮正反向运动学校验。

### 2.4 GLB 变化检测与编辑器后台解析

- 涂装线产生器选择场景线体后，地图区域显示段数、主路线段数、GLB 哈希及几何断口，并提供“重新解析轨道”按钮。
- 点击后通过受控 preload IPC 调用 Electron 主进程；实际 GLB 二进制和约 260 万顶点分析在 Worker 中执行，不在 renderer/WebGL 中解析。
- Worker 读取前后校验文件身份、mtime 和大小；提交前主进程再次计算 SHA-256，防止旧分析覆盖新 GLB。
- 声明未变化时不写盘；变化时原子更新包内 `meta.json`，重新扫描资产并原子更新所属 `.babylon-editor/asset-index.json`，然后刷新场景模型引用。
- 不监听文件保存并静默覆盖，不在打开旧场景时自动写盘。只接受已授权资产根目录内的普通模型包路径，拒绝链接/联接重定向。
- 同时提供 `npm run parse:painting-line -- --write`，用于首次生成或离线复核；默认只分析，不传 `--write` 不修改文件。
- “导出 meta.json”通过系统保存对话框导出包含地图声明的完整模型包元数据，供用户人工上传中台。导出前同时核对场景声明哈希与当前 GLB 哈希；文件失效或 GLB 已变化时拒绝导出，且不允许覆盖包内原始 meta.json。
- v1 `carry-track-centerline` 仅作读取兼容，不再作为新解析输出。

### 2.5 当前几何验收阻塞

当前解析器能稳定生成 161 段业务图，并识别其中的直线和复合段，但岔路共享轮廓、端部缺口和短弯仍可能产生中心线毛刺。实测主路线存在需要复核的几何端点差，且完整四轮正反向测试在部分位置返回“装配求解未收敛”。因此不能表述为“真实线体主路线已可正常模拟”。后续应优先提供可编辑的段方向/端点校核界面或更可靠的轨道中心线源数据，不得通过放宽刚性约束、无限平滑或强行焊接来隐藏问题。

## 3. 用户操作流程

### 3.1 创建产生器

1. 用户从 POI 库将“涂装线产生器”拖入场景。
2. 系统通过 `createPaintingLineGenerator` / `createPaintingLineGeneratorEntity` 路径创建独立 POI 实体。
3. 默认选择一条内置路线，在视口中显示路线辅助线、起点和行走方向。
4. 未绑定小车时不创建替代小车，也不产生运动。

产生器支持多个实例，每个实例独立保存路线和驱动状态。

### 3.2 配置共享模板和模拟实例

Inspector 的“小车生成”区域复用模型生成器的“共享生成模板”交互：

1. 选中涂装线产生器，将模型库中的“涂装线小车”卡片拖入“共享生成模板”槽位。
2. `defaultTarget` 保存完整模型资产快照、显示名称和可选缩略图，不依赖某个场景实体才能存在；资源授权、资产刷新及 SOURCE/DIST 收集均覆盖该字段。
3. 为便于立即验收，拖入时仍通过现有模型导入命令准备一辆独立场景小车，并将其 ID 写入 `targetEntityId`；两者在同一个撤销事务中提交。
4. 已有一辆可用小车时直接复用；存在多个候选时只更新模板，要求在“模拟实例”下拉框中明确选择，不自动接管任意车辆。
5. 清空模板会同时解除模拟实例绑定但不删除场景模型；也可只修改“模拟实例”绑定。

当前 `targetEntityId` 只是单车运动验收桥接，不是未来批量数据生成的权威身份。后续每个数据记录应对应独立运行时产物及独立行程，不能继续让多辆产物共享这个字段。

被驱动模型仍是层级面板中的独立实体，不变成 POI 的私有渲染资源。复制、删除和撤销/重做继续使用既有实体命令。

### 3.3 运行和退出

- 编辑态默认只编辑地图、模板、绑定和初始参数；用户点击“模拟运行”后才建立运动装配并持续推进，不把小车的每帧位置写入场景文档。
- 每次编辑模拟使用独立会话和运行序号，从配置的初始行程重新开始；即使正式驱动选择“外部设备行程”，本地模拟也只使用面板速度，不读取 MQTT、不修改正式驱动方式。
- 运行预览或 Viewer 中，等待目标模型加载完成后建立运动装配并开始解算。
- 停止模拟、切换选择、重开场景、退出运行态、解绑或删除产生器时，恢复目标模型进入运动态前的层级和位姿。
- 删除产生器不删除被绑定的小车模型。

## 4. 组件配置

在 `EntityComponents` 下增加独立的 `paintingLineGenerator` 可选配置，缺省值由独立模块创建和清洗：

```ts
type PaintingLineRouteKind = 'straight' | 's-curve' | 'oval' | 'model';
type PaintingLineDriveMode = 'demo' | 'external';
type PaintingLinePlaybackMode = 'once' | 'loop' | 'ping-pong';

type PaintingLineGeneratorConfig = {
  defaultTarget: ModelGeneratorModelTarget | null;
  targetEntityId: string | null;
  route: {
    kind: PaintingLineRouteKind;
    mapEntityId: string | null;
    trackId: string | null;
    heightMeters: number;
    straightLengthMeters: number;
    radiusMeters: number;
    showPath: boolean;
  };
  drive: {
    mode: PaintingLineDriveMode;
    initialDistanceMeters: number;
    speedMetersPerSecond: number;
    direction: 1 | -1;
    playback: PaintingLinePlaybackMode;
  };
  rigVersion: 1;
};
```

字段约束：

- `defaultTarget`：与模型生成器共用 `ModelGeneratorModelTarget` 结构和清洗规则，但只接受带有效 `paintingLineRig` 的模型；旧配置缺少该字段时回退 `null`，保留 `targetEntityId` 供重新绑定，目标实际运行仍必须具有有效装配声明。
- `targetEntityId`：当前单车模拟使用的明确场景模型实体 ID，目标丢失时保留原值并提示，不改绑其他模型。
- `mapEntityId`：`kind=model` 时引用场景中的独立线体实体；地图可共享，成组复制时重映射，跨场景未带地图时清除悬空引用。
- `trackId`：引用地图声明内的路线 ID；当前线体为 `main`。旧场景缺少两个字段时按 `null` 迁移，内置路线行为不变。
- `heightMeters`：仅内置路线使用，表示路线相对产生器原点的轮轴中心高度。模型地图高度直接来自线体点列及其实体 Transform。未绑定模板时为 0；首次拖入或直接绑定时读取模型包 `defaultAxleHeightMeters`，此后作为用户场景参数独立保存。
- `straightLengthMeters`：直线及环线的直线段长度，必须为正数。
- `radiusMeters`：S 弯和环线的转弯半径，只接受有限正数，并满足运动学可解条件。
- `showPath`：控制运行时路线辅助线；编辑态始终保留可选择的路线和方向标识。
- `initialDistanceMeters`：前导轮组参考点的初始弧长行程，保存的是初始值，不是每帧运行进度。
- `speedMetersPerSecond`：演示模式速度，允许 0；0 表示静止。
- `playback`：开放路线支持 `once` / `ping-pong`，闭合路线支持 `loop`；非法组合回退到该路线的安全默认值。
- `rigVersion`：标识模型枢轴和偏置标定契约，便于以后兼容模型修订。

`enabled=false` 时停止驱动并显示配置的错误或停用状态，但不删除路线资源和目标绑定。

## 5. 第一期内置路线

所有内置路线均定义在产生器局部 XZ 平面，Y 由 `heightMeters` 决定。路线语义统一为 **轮轴中心线**，因此默认不需要额外轮半径补偿。

| 路线 | 默认参数 | 端点行为 | 主要验证目的 |
| --- | --- | --- | --- |
| 直线 `straight` | 长 12 m | `ping-pong` | 四轮共线、无关节漂移、加减速和反向 |
| S 弯 `s-curve` | 两段 90° 圆弧，半径 3 m，入口/出口各 2 m 直线 | `ping-pong` | 左右曲率切换、两轮组和 Base 的被动转向 |
| 闭合环线 `oval` | 两段 8 m 直线 + 两个半圆，半径 3 m | `loop` | 连续闭环、跨接缝求解和切线连续性 |

### 5.1 场景线体路线

地图下拉框将三条内置示例与场景中符合 `paintingLineMap` 的线体分组展示。用户先按普通模型流程将线体拖入场景，再在涂装线产生器中选择它；无需把线体拖入小车模板。模型阵列或薄实例副本不能作为地图，地图被删除或声明失效时保留原引用并显示错误，不改绑其它模型。

运行时把选中的点列通过“线体根节点世界矩阵 × 产生器根节点逆矩阵”转换到产生器局部坐标，建立弧长查找表。线体平移、旋转和统一缩放会更新实际路线；线体或产生器非统一缩放明确拒绝。模型路线的辅助线高度和轮轴高度都来自点列，不显示内置路线长度、半径和高度编辑项。

### 5.2 采样与端点

路线由解析线段和圆弧生成离散采样，再建立弧长查找表。接口必须按米采样：

```ts
type PaintingLineTrackFrame = {
  point: Vector3;
  tangent: Vector3;
  up: Vector3;
};

interface PaintingLineTrack {
  readonly lengthMeters: number;
  readonly closed: boolean;
  sampleAtDistance(distanceMeters: number): PaintingLineTrackFrame;
}
```

实现要求：

- 切线必须归一化，`up` 在第一期固定为产生器局部 Y 变换后的方向。
- 闭合路线跨首尾接缝时连续采样，不能把整辆小车突然从终点移动到起点。
- 开放路线的有效行程范围由全部 4 个轮组共同决定，而不是只限制前导轮组。
- 路线采样和弧长表按产生器缓存，配置或 Transform 变化时只重建必要数据。
- 内置路线是演示和测试能力；场景线体路线使用相同弧长接口，并按模型地图矩阵增量重建必要缓存。

## 6. 运行时职责划分

新增独立的 `PaintingLineGeneratorRuntime`，由场景实体同步控制器接入，并复用现有运行时的根节点、拾取、帧调度和资源释放机制，内部再拆分为：

```text
SceneDocumentController
└─ PaintingLineGeneratorRuntime（每个涂装线 POI 实体一个实例）
   ├─ TrackSampler           内置路线、弧长表和路线辅助线
   ├─ DriveController        演示播放或外部行程输入
   ├─ CarrierRig             节点校验、枢轴建立、恢复和释放
   ├─ CarrierKinematics      4 个弧长变量和刚性约束求解
   └─ PoseWriter             写入根位姿及 6 个被动关节角
```

运动学与 Babylon 节点写入分离。轨迹和约束求解尽量使用纯数学模块，便于在 Node 测试中验证，不需要 NullEngine 代替真实运动学断言。

POI 帧更新应位于外部设备驱动之后、目标跟随等读取最终位姿的效果之前，保证同一帧内的小车位置一致。

## 7. 小车运动装配

### 7.1 建立运行时枢轴

在模型完成加载、单位归一化和根坐标转换后，根据目标模型 `paintingLineRig` 声明的完整节点名查找：

- `Base`；
- `Rail_01_M`～`Rail_04_M`；
- `Rail_01_R`、`Rail_02_R`；
- 每个 M 下的 `primitive1` 轮组网格。

缺少节点、节点含义不匹配或资源仍在加载时，保留配置并报告明确状态，不使用名称模糊的替代节点。

运行时建立以下逻辑骨架：

```text
CarrierRoot
└─ BaseCenterPivot
   ├─ Base 视觉节点（保留原点补偿）
   ├─ Rail_01_R Pivot
   │  ├─ Rail_01_R 视觉节点
   │  ├─ Rail_01_M Pivot
   │  │  ├─ Rail_01_M 全部视觉 primitive
   │  │  └─ WheelTrackAnchor
   │  └─ Rail_02_M Pivot
   └─ Rail_02_R Pivot
      ├─ Rail_03_M Pivot
      └─ Rail_04_M Pivot
```

装配完成后，内部局部平移和缩放固定，只允许：

- Base 根位姿随轨迹变化；
- 4 个 M 相对所属 R 的 Y 轴转角变化；
- 2 个 R 相对 Base 的 Y 轴转角变化。

### 7.2 资源所有权

CarrierRig 只借用目标模型，不释放其网格和材质。建立时装订并保存原父节点及局部矩阵，解绑、模型重载、退出预览和 SceneRuntime 释放时分别处理，防止重复释放或遗留枢轴。

被绑定小车必须保持独立模型。第一期不接受模型阵列副本或薄实例批次作为目标，避免驱动共享根节点或整批几何。

## 8. 被动运动学求解

### 8.1 不采用固定弧长间距

不能简单设置：

```text
s1 = s
s2 = s + 1.12
s3 = s + 2.00
s4 = s + 3.12
```

弯道上的弧长差并不等于轮组之间的直线距离，固定偏移会造成轮轨分离或连杆拉伸。

### 8.2 单自由度约束

设 4 个轮组对应的弧长为 `s1～s4`，前导轮组的行程由 DriveController 输入，其余弧长通过约束求解：

```text
|J2 - J1| = L1
|J4 - J3| = L2
|B2 - B1| = LBase
```

其中：

- `L1/L2` 是声明的两个轮组对中轮轴中心的静止水平距离，`LBase` 是两轮组对中点之间的静止水平距离；三者均在装配时测量并传入求解器。
- `J1～J4` 是 M 与 R 的连接枢轴；
- `B1、B2` 是两个 R 与 Base 的连接枢轴；
- `Ji` 由对应轮轴轨迹点减去轮轴中心到 M 原点的 `0.236 m` 竖直偏置得到；
- `B1/B2` 由对应 M 枢轴中点及 R 的 `0.218 m` 静止偏置得到；
- 实际计算使用加载后提取的精确标定值，而不是文档中的舍入值。

每帧以上一帧解为初值进行小规模迭代。首次运行使用静止装配投影到路线后的估计值作为初值。反向运行时沿用相同约束，不另写一套动画。

### 8.3 生成位姿

- M：轮轴中心落在轨迹上，本地 X 对齐轨迹切线，本地 Y 保持竖直。
- R：连接所属两个 M 枢轴，朝向取两枢轴连线，保留原始竖向偏置。
- Base：连接两个 R 枢轴，朝向取两 R 枢轴连线，保留 Base 原点和中心枢轴之间的补偿。
- 关节角：由上述世界朝向之差计算，再写回固定局部平移的装配骨架。

不允许通过非均匀缩放、改变连杆长度或独立拖动视觉节点消除误差。

### 8.4 失败策略

出现以下情况时保持最后有效姿态并输出诊断：

- 曲率或路线长度使约束无解；
- 迭代不收敛或结果出现轮组顺序翻转；
- 路线不连续、切线无效或出现 NaN；
- 外部行程超出全部轮组可覆盖的有效范围；
- 目标模型被卸载或装配节点不完整。

诊断至少包含产生器实体 ID、路线类型、当前行程和失败原因。不得通过强行吸附或拉伸模型掩盖无解状态。

## 9. 驱动方式

### 9.1 演示驱动

`demo` 为默认模式，无需 MQTT：

```text
distance += direction × speed × deltaSeconds
```

- `once`：到达开放路线有效末端后停止。
- `ping-pong`：在有效起终点反向，换向时不重置内部装配。
- `loop`：只用于闭合路线，按总长度处理连续回绕。
- 暂停或速度为 0 时保留当前姿态，不继续累计时间。
- 浏览器后台或运行时暂停遵循项目现有动画计时策略，恢复时不补算隐藏期间的巨额位移。

### 9.2 外部设备驱动

`external` 模式只向产生器提供统一输入：

```ts
setTravelDistance(distanceMeters: number): void;
appendTravelDistance(deltaDistanceMeters: number): void;
```

其他设备或业务适配器负责把输送线速度、位移等信号转换成行程。小车模型不直接接收 MQTT，也不读取其他模型的 Babylon 节点作为业务状态。

第一期先保留该接口和模式切换边界；若外部设备映射尚未配置，产生器保持静止并提示“等待外部行程输入”，不自动退回演示速度。

## 10. 场景持久化与兼容

- `SceneDocument` 只保存产生器配置、目标实体 ID 和初始行程。
- 当前弧长、上一帧解、轨迹缓存、临时枢轴和错误状态仅保存在运行时。
- 场景复制时，产生器和目标小车作为一组复制并重映射 ID；只复制产生器时清除目标引用，避免两个产生器控制同一模型。
- 删除目标模型时保留产生器但标记目标丢失；撤销删除后按原 ID 恢复绑定。
- 一个目标模型同一时间只能属于一个涂装线产生器；重复绑定应拒绝或要求用户显式转移。
- 目标模型已有其他运动控制器时提示冲突，运行预览中不得出现双主控。
- 旧场景没有该配置，读取和运行行为保持不变。
- SOURCE/DIST 发布保留配置和目标模型引用；Viewer 必须包含相同版本的运行时代码。

## 11. 编辑器面板建议

“涂装线产生器”专用面板按 AGV 产生器的两项主职责组织：

1. **涂装线地图**：内置示例与场景线体分组选择、模型内路线选择、辅助线开关；仅内置示例显示长度、半径和轮轴高度。
2. **小车生成**：共享生成模板拖放槽、资产缩略图、清空操作，以及当前单车“模拟实例”绑定和结构错误。
3. **运行与模拟**：编辑态“模拟运行 / 停止模拟”、会话诊断、正式演示／外部驱动模式、初始行程、速度、方向和播放方式。

模板与模拟实例分离，使后续生成规则可以只替换或选择 `defaultTarget`，而不把某辆场景小车误认为全部产物的模板。点击事件后续应复用生成器作用域的 `clickEventBinding`，作用于本产生器的数据产物，不要求设备类型槽位，也不改变小车不订阅 MQTT 的约束。

所有配置修改通过现有 Store 更新入口进入撤销/重做。模拟会话、当前弧长和诊断不进入配置；运行预览、只读状态或实体锁定时禁止修改绑定和参数。

## 12. 建议代码入口

以下为实施时的职责建议，不要求所有逻辑集中在一个大文件中：

| 位置 | 职责 |
| --- | --- |
| `src/editor/model/components.ts` | 新 POI 类型和专用配置字段 |
| `src/editor/model/paintingLineGenerator.ts` | 产生器默认值、配置清洗和基于声明的目标校验 |
| `src/editor/model/paintingLineRig.ts` | 模型包 `paintingLineRig` 声明类型、严格清洗与实测尺寸契约 |
| `src/editor/model/SceneDocument.ts` | 独立 POI 实体创建 |
| `src/editor/store/slices/sceneDocumentSlice.ts` | 专用创建和更新动作 |
| `src/editor/panels/PaintingLineGeneratorInspector.tsx` | 地图、共享模板、模拟实例和模拟控制 |
| `src/editor/panels/InspectorPanel.tsx` | 独立 POI 标题和专用面板分派 |
| `src/runtime/paintingLineSimulationSession.ts` | 编辑模拟会话、运行序号和诊断，不持久化 |
| `src/runtime/babylon/effects/painting-line/` | 轨迹、运动学、装配、驱动和释放 |
| `src/runtime/babylon/scene-runtime/SceneDocumentController.ts` | 独立组件与运行时同步 |
| `tests/editor/`、`tests/runtime/` | 配置、拖放、复制、运动学和运行恢复测试 |

现有 POI 实体同步、Gizmo、拾取和资源释放机制应复用；不要为了新组件建立第二套场景持久化或渲染循环。

## 13. 分阶段实施

| 阶段 | 内容 | 完成判据 |
| --- | --- | --- |
| P1 | POI 类型、配置清洗、Inspector 和模型拖放绑定 | 创建、保存、重开、撤销、复制和解绑正确 |
| P2 | 三种内置路线、弧长采样和路线辅助线 | 直线、S 弯、环线采样连续，闭合接缝无跳变 |
| P3 | 小车结构校验和运行时枢轴装配 | 直线静止姿态与原始模型一致，退出后层级和位姿恢复 |
| P4 | 四轮组被动约束和 6 关节位姿写入 | 直线、S 弯和环线无可见脱离或连杆拉伸 |
| P5 | 演示驱动、端点、反向和外部行程接口 | 无需 MQTT 可演示，外部输入模式不自动跑演示 |
| P6 | SOURCE/DIST、Viewer 和真实 WebGL 验收 | 发布重开、实际渲染和资源释放均通过 |

## 14. 验证方案

### 14.1 纯逻辑测试

- 路线长度、弧长采样、切线和闭合接缝；
- 直线静止装配与原始节点偏置一致；
- 圆弯和 S 弯中 4 个轮轴中心均落在轨迹上；
- M1/M2、M3/M4、R1/R2 三组刚性长度在误差范围内保持不变；
- 正向、反向、起终点和大时间步输入；
- 急弯、非法参数、轨迹断裂和无解状态；
- 配置清洗、目标引用复制重映射和旧场景兼容。

建议数值验收目标：轮轴轨迹误差不超过 1 mm，刚性连接长度误差不超过 0.1 mm；若实际迭代精度不足，应在实施评审中调整并说明，而不是放宽视觉验收。

### 14.2 编辑器和真实渲染

- 从 POI 库创建产生器，从模型库拖入本次真实小车；
- 三条路线分别运行，检查轮轨贴合、连接轴、吊钩竖直和跨环线接缝；
- 暂停、反向、速度 0、退出预览、解绑、删除和撤销；
- 多产生器实例互不串扰，目标模型重复受控会被阻止；
- 保存重开、SOURCE/DIST 发布和 Viewer 播放；
- 反复进入退出运行态后无多余枢轴、观察者、网格或材质；
- 使用真实 WebGL 检查可见运动，Node 测试不能代替此步骤。

实施后按项目门禁运行相关定向测试、`npm run typecheck`、`npm run typecheck:quality`、core 测试和 lint；新增测试入口或夹具后更新测试清单。浏览器、Electron、Viewer 和生产 MQTT 未实际运行时，应分别注明，不能以 core 通过代替。

## 15. 后续扩展边界

以下能力不阻塞第一期，但接口应允许后续增加：

- 完整岔路网络、岔点调度规则及场景内主路线编辑；
- 一个产生器按数据记录管理多辆独立行程的小车，记录主键映射运行时产物 ID，`defaultTarget` 提供默认外观；
- 按属性名/属性值选择变体的生成规则，以及数据上线、更新、离线和防重复生命周期；
- 复用生成器作用域的 `clickEventBinding`，为涂装线产物补充独立拾取身份、资产编号和业务上下文；
- 小车之间的最小间距和防碰撞调度；
- 与输送线等外部设备的正式行程映射；
- 轮子绕自身轮轴自转；
- 在确认机械自由度后支持坡道和空间曲线。

第一期不实现上述扩展，也不修改原始 GLB。优先保证“POI 产生器 + 拖放单车 + 三种内置路线 + 被动铰接动画”形成可保存、可运行、可发布的闭环。

## 16. 实施结果与本地验收

### 16.1 已交付

- 线体模型包通过 `paintingLineMap` v2 保存 `EQ_04_CarryTrack` 的 161 段业务图及显式主路线；场景地图选择、路线保存、复制重映射、统一位姿跟随和模型缺失诊断均使用同一声明。GLB 哈希检测、Worker 解析、原子写入和资产索引刷新已接入编辑器。
- 模型身份、节点角色、R/M 拓扑、V1 轴向和默认轮轴高度均由模型包 `meta.json.paintingLineRig` 声明；文件名不参与识别。
- 两组轮距、Base 长度和局部偏移从实际静止几何测量，求解器不保留特定模型尺寸；运行时声明缺失会停止接管并恢复。
- POI 类型、默认值、严格序列化、专用 Inspector 和模型库拖放绑定。
- 面板按“涂装线地图”“小车生成”“运行与模拟”分组；`defaultTarget` 保存共享资产模板，`targetEntityId` 只承担当前单车模拟绑定。
- 共享模板具备缩略图、清空、资产刷新、文件授权和发布资源收集；多候选时保存模板但不擅自绑定实例。
- 编辑态“模拟运行 / 停止模拟”使用独立会话，从初始行程重跑，支持外部行程配置下的本地验证；停止和切换选择后恢复。
- 导入与绑定单事务撤销/重做；唯一已有小车复用、多目标歧义提示、重复占用拒绝。
- 复制时目标 ID 重映射；单独复制产生器时解除目标引用。
- 直线、S 弯和闭合环线的解析弧长采样、路线辅助线和方向箭头。
- 四轮组三约束求解、固定局部长度和 6 个被动 Y 轴关节。
- glTF 原始装配坐标框与单位基线保留，避免镜像被分解到 R/M 节点。
- 演示驱动、端点停止、往返和闭环连续回绕。
- `PoiEffectRuntime.setPaintingLineTravelDistance()` 与 `appendPaintingLineTravelDistance()` 外部输入接口。
- 运行时目标独占、非均匀缩放拒绝、退出/解绑恢复和借用模型资源保护。
- SOURCE/DIST 配置与真实 GLB 打包，以及正式 Viewer 动画。

开放路线保留 5 cm 末端数值余量，避免轮组恰好压在直线/圆弧边界时产生不稳定导数。该余量只影响行程端点，不改变轮轨约束或杆件长度。

### 16.2 使用与验证入口

```bash
npm run test:painting-line
npm run smoke:painting-line
```

v2 业务图改造后，编辑器配置、保存和复制回归继续通过；真实 GLB 解析、契约安全限制、长点及岔路语义已加入运行时定向测试。完整线体主路线正反向约束仍未通过，不能把其它内置路线或局部运行测试代替该验收。最终命令与结果以本轮验收记录和实际终端输出为准。

`smoke:painting-line` 完成 Editor/Viewer 构建、真实 Chrome WebGL 模板拖放、编辑态按钮模拟与停止恢复、三路线验收、真实模型包扫描、SOURCE/DIST 实际 ZIP 及正式 Viewer 验收。扫描结果和双包均保留 `paintingLineRig`，Viewer 从绑定模型读取声明并使用实测尺寸。实测渲染器为 NVIDIA GeForce RTX 5070 Ti 的 ANGLE/D3D11 WebGL；三路线轮轨测量误差均小于 0.3 mm，编辑模拟和 Viewer 中连续画布截图像素均不同。未连接生产 MQTT，正式运行预览仅使用本地握手夹具；编辑模拟不执行 MQTT 预检且不改写 MQTT 配置。

2026-12-09 的 v2 改造已将主路线从旧点列迁移为 13 个显式业务段，并接入解析 Worker 和编辑器刷新按钮。完整主路线运动学仍受中心线几何质量阻塞；真实 Chrome 此前还在拖入原始线体 GLB 后、几何就绪前发生页面进程关闭，headless 与有界面模式均复现。因此本轮不宣称真实线体 WebGL、主路线编辑模拟或正式 Viewer 验收通过，原 GLB 未被修改。测试运行期间还观察到正在运行的 Electron 资产同步会把 SharedResources 中的线体 meta 恢复为仅含 lengthUnit 的内容；解析功能不会自动写盘，最终生成后仍需避免外部同步覆盖。

验收输出位于：

- `output/playwright/painting-line-generator/straight.png`
- `output/playwright/painting-line-generator/s-curve.png`
- `output/playwright/painting-line-generator/oval.png`
- `output/playwright/painting-line-generator/viewer.png`
- `output/playwright/painting-line-generator/result.json`
- `output/playwright/painting-line-generator/packages-result.json`
- `output/playwright/painting-line-generator/viewer-result.json`

同时已运行 `npm run build`、测试清单生成及 `--check`、`npm run analyze -- --check-budget` 和 `npm run format:check`，均通过。`npm run lint` 无错误，报告仓库已有 115 条警告。

### 16.3 未归因于本功能的现有门禁问题

- `npm run typecheck:quality` 在 `electron/shared/entityClipboardTransfer.ts` 报告既有 `Buffer` 类型缺失；本次修改文件不在这些错误中。
- 既有光墙完整 POI 冻结清单仍缺少 `glow-strip`，所以该文件本地为 6/7；新增 `painting-line-generator` 的登记断言已经通过，未顺手修改无关基线。

- `npm test` 的 lift-motion-arrows 组实际 76 项通过后，后续 `test:digital-twin:unit` 被当前 Node 26 环境拒绝既有 `--experimental-transform-types` 参数而中止；未将其表述为 core 通过，也未绕过项目标准入口。

以上各项不表述为全仓质量门禁通过。核心构建、功能定向测试、真实 Editor WebGL、SOURCE/DIST 和正式 Viewer 均按实际命令单独记录。
