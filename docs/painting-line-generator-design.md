# 涂装线产生器 POI 组件设计方案

> 状态：业务图与后台解析已实施；真实线体加载及主路线运动学验收仍阻塞<br>
> 设计日期：2026-12-04<br>
> 实施日期：2026-12-07<br>
> 最近更新：2026-12-23（新增涂装线提升机 lift_tz 断口转运与地面装卸循环）<br>
> 目标小车：`SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/ZYF_EQ_TZXC.glb`<br>
> 目标线体：`SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/ZYF_EQ_TZJFX_optimized.glb`

## 1. 设计结论

新增一个名为 **“涂装线产生器”** 的 POI 组件，由该组件统一负责：

- 创建和展示内置行走路线，或引用场景中涂装线线体提供的下层主路线；
- 接收并绑定用户拖入的“涂装线小车”模型；
- 保存路线、播放方式和初始行程等配置；
- 在运行预览和 Viewer 中推进小车行程；
- 建立小车内部装配枢轴；
- 求解 4 个轮组、2 根次级梁和 Base 的被动铰接位姿；
- 为外部累计行程和停止器 MQTT 提供独立驱动入口；
- 在停止器模式下按小车编号创建、调度并释放多辆独立运行实例。

**职责边界**：线体 `paintingLineMap` 负责全部业务段、ST/DC 位置、长点和分支几何；涂装线产生器负责消费停止器数据、车辆生命周期、队列、选路、间距和逐帧运动。编辑态 ST/DC 标记只是业务图的可视化，不各自建立 MQTT 连接，小车模型本身也不订阅 MQTT。普通刚性货物沿输送线直线移动的逻辑不适用于本组件。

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

线体 GLB 的 `EQ_04_CarryTrack` 下有 257 个轨道分段，另有 `EQ_04_EmptyChain`、平台、护栏和装配工位等非轨道内容。每个分段节点内部同时包含上层链条和下层承重钢轨，节点自身还可能处于不同的输送标高；不能按节点的世界高度过滤。加载后轨道位于水平 XZ 平面，不能把 GLB 原始节点平移直接当作场景坐标。旧模型的节点局部 XY 是轨道平面、局部 Z 对应内部上下层；新导出模型改用局部 XZ 作为轨道平面、局部 Y 对应内部上下层。解析器分别检测两种局部轴向，在每个节点内部提取最低水平层的两条钢轨轮廓，并按两条最长轮廓的总周长选择轨道平面，避免把端截面或上层链条误当成承重钢轨。模型归一化继续采用包含辅助模型在内的完整网格底部中心，与运行时加载链保持一致。GLB 二进制解析还必须复现当前 Babylon glTF 加载链的 X 手性转换（最终场景 X 取反），否则归一化中心和曲线横向宽度都会错误；ST21_ST22 的 Babylon 世界矩阵归一化坐标已作为固定回归基准。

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

当前主路线经用户确认为 `DC3 → ST22`，DC3/DC4 选择 FB、DC5 选择 FS，共 13 段，依次包含 DC3、DC4、ST17 三个长点。路线查找按 from/to 和分支属性执行。名称中的 A_B 明确表示小车沿 A → B 行驶，from=A、to=B；但不指定单段几何数组的哪一端是 A、哪一端是 B。解析器先保留无标记几何端点，再对共享控制点的进入段与离开段进行两两端点比较，按匹配置信度汇总每段的正向/反向投票，最后将几何点序整理为业务要求的 A → B。无下划线长点没有 from/to 方向，统一按关联线段确定为“合流入口 → 控制器端”。业务连接与空间坐标分离，同名端点相距较远时不焊接、不修改 GLB，也不删除业务关系。

`resolvePaintingLineTrackPoints` 从显式段序列派生运行时采样。不超过 3 cm 的小几何接缝跳过重复起点，避免形成侧向微线段和切线突变；超过 0.1 m 的端点差保留为显式业务汇合诊断，运行时生成不写回模型包的 Hermite 平滑过渡。该过渡不代表真实轨道已验收，仍须通过四轮正反向运动学校验。

### 2.4 GLB 变化检测与编辑器后台解析

- 涂装线产生器选择场景线体后，地图区域显示段数、主路线段数、GLB 哈希及几何断口；选中线体后，右侧“轨道数据”区域提供“重新解析轨道”和“导出 meta.json”按钮。
- 点击解析后停止引用该线体的编辑态模拟，再通过受控 preload IPC 调用 Electron 主进程；实际 GLB 二进制和约 260 万顶点分析在 Worker 中执行，不在 renderer/WebGL 中解析。
- Worker 读取前后校验文件身份、mtime 和大小；提交前主进程再次计算 SHA-256，防止旧分析覆盖新 GLB。
- 声明未变化时不写盘；变化时原子更新包内 `meta.json`，重新扫描资产并原子更新所属 `.babylon-editor/asset-index.json`，然后刷新场景模型引用。
- 不监听文件保存并静默覆盖，不在打开旧场景时自动写盘。只接受已授权资产根目录内的普通模型包路径，拒绝链接/联接重定向。
- 同时提供 `npm run parse:painting-line -- --write`，用于首次生成或离线复核；默认只分析，不传 `--write` 不修改文件。
- “导出 meta.json”通过系统保存对话框导出包含地图声明的完整模型包元数据，供用户人工上传中台。导出前同时核对场景声明哈希与当前 GLB 哈希；文件失效或 GLB 已变化时拒绝导出，且不允许覆盖包内原始 meta.json。
- v1 `carry-track-centerline` 仅作读取兼容，不再作为新解析输出。

### 2.5 当前几何验收阻塞

当前解析器能稳定生成 257 段业务图，兼容普通 `bufferView` 与 `KHR_draco_mesh_compression` 网格；Draco 轨道使用本地 WASM 按需解码 POSITION 和三角索引，模型整体范围由 POSITION accessor 的 `min/max` 计算。每段都取节点内部的下层承重钢轨中心线，并识别其中的直线和复合段。轮廓缺失或碎裂时使用容差检测，并将相距 1 mm 内的相接片段归为一组，再对两组钢轨配对求中心线。对于两条完整钢轨轮廓，解析器沿单条轮廓识别两个相对的真实端部，只取两端之间的一条连续中心线路径，避免把轮廓两侧采样点和中间道岔的小轮廓混入主轴排序。长点节点存在多对断开轮廓时，逐对恢复中心线，再按空间端点距离和最小累计断口组成完整路径；`ST197` 的三对轮廓和 `ST108` 的两对轮廓由此跨道岔连接，停止器控制点取完整路径靠近唯一出口的端部。长直边导致采样间距悬殊时保留连续原始点序，只作共线简化，不再跨长边平滑出回跳。升级模型中的 `ST121_ST122`、`DC25_ST199`、`ST18_ST19`、`ST39_ST40`、`ST108`、`ST133_ST134`、`DC16FS_ST146`、`ST167_ST168`、`ST163_ST164` 已由约 1.9～4.16 的路径长度/首尾距离比恢复为约 1.01～1.15；`ST97_ST108 → ST108 → ST108_DC11 → DC11FB_ST109` 真实图回归确认中间长点和道岔不截断路线。`ST126_ST172` 与 `ST125_ST126` 的既有衔接保持不变；这些修复不修改 GLB，也不按节点名写死坐标。

线段方向已由业务关联端点匹配统一恢复，不再把单段 path 首尾直接解释成名称中的控制点。普通一入一出控制点的匹配端点超过 0.1 m 时，仅标记为几何未闭合诊断并显示距离，不归类为业务控制点错误，也不作为改模结论。岔路共享轮廓、端部缺口和短弯仍可能产生中心线毛刺；实测主路线仍有需要复核的几何端点差，完整四轮正反向测试在部分位置返回“装配求解未收敛”。因此不能表述为“真实线体主路线已可正常模拟”。后续应继续复核中心线几何，不得通过放宽刚性约束、无限平滑或强行焊接来隐藏问题。

### 2.6 ST 停止器、DC 道岔与当前模型校核

业务规则：ST 是限制小车通过的停止器，DC 是控制出岔方向的道岔；二者只位于运行段端点。道岔控制点在出岔口，多路汇入或支路并入主路时，控制点位于汇流后的最终出口端。线体目前允许断开，未接入的提升机和其它线体不作为本轮错误。

当前 257 段派生 198 个 ST 节点和 25 个 DC 节点。方向由关联线段端点匹配确定，不再使用“名称 + 单段空间朝向”的临时解释。新版模型已消除此前 ST46 多出口、ST93_ST94 重名和 ST118 多出口问题；道岔分支按当前业务图保留，几何端点未闭合只作为解析诊断，不据此要求修改 ST94 等业务控制点。

ST17、ST39、ST67、ST91、ST92、ST108、ST120、ST197 是带实际长度的汇流长点。停止器控制标记按已确认规则放在长点驶向唯一出口的最后端点，不在每个汇入端重复放置。

编辑器从 v2 `segments` 派生只读设备视图，不新增 SceneDocument 实体、不写回 GLB；编辑标记自身不订阅 MQTT，正式运行时由引用该业务图的涂装线产生器统一消费 `stopper_tz`。点击 ST 标记或从设备列表选择后，侧边栏按线体反查接收产生器，实时显示最近一条停止器快照的 Topic、sourceId、接收时间、序号、队首到队尾的小车编号及标准化 `fields`，呈现方式与其它数据驱动设备的只读诊断一致；多数据源使用最近接收值，未启用停止器模式的产生器会明确标注。选中线体时显示橙色 ST、蓝色 DC，带业务诊断或预留项为红色；点击标记或右侧“线体设备（ST/DC）”列表可查看类型、控制点、进出段、FB/FS、局部坐标及改模建议。普通节点另显示关联端点未闭合的几何诊断和距离，但不计入待改模问题。“持久显示 ST/DC 控制点”未设置时随线体选中显示，明确开启后取消选中也保留，明确关闭时即使线体仍被选中也会立即隐藏；“显示高亮路径线段”独立控制全部 257 段，以半径 0.09 m、抬升 0.14 m 的青色发光圆管覆盖原始轨道，降低重叠闪烁并便于核对路径。

覆盖层由懒加载的独立管理器统一维护，不随 Inspector 卸载而释放，切换场景时清理；运行预览隐藏这些编辑辅助内容。两个显示开关和设备选择只属于编辑会话，不写入场景文档；标记和路径不进入正式 Viewer，随线体根节点变换和显隐，并在模型重载、开关关闭及运行时释放时完整清理。路径、ST/DC 标记和文字标签均使用默认渲染层，可被其它模型正常遮挡。停止器与道岔（ST/DC）文字立标中心均位于控制点上方 2.2 m（圆球保持在 0.7 m，引线保持在 0.03~0.5 m），高于线体内部梁柱钢构以减少重叠。

线体实体不进入普通模型的整体选中描边。开启路径显示后，点击的是原始 GLB 中 `EQ_04_CarryTrack` 的子网格，而不是生成的圆管：拾取器沿 Mesh 父链找到该直接子节点，再按 `segment.sourceNode` 映射到业务段；多 primitive 节点通过同一父链归并。生成的圆管本身不可拾取，因此不会挡住原始几何。路径、ST/DC 标记与标签都使用默认渲染层，遮挡关系与普通场景模型一致。映射选中时，原始子节点还会加入独立的 `SceneSelectionHighlightLayer`，沿用普通模型的深红选择光晕，但只包含该子节点，不恢复线体整体高亮；切换控制点、取消选择或释放覆盖层时清空。也可以使用右侧“路径线段”列表选择，列表选择会自动打开路径显示。映射选中的业务段由青色切换为黄色，其它段保持原色，控制点与线段选择互斥。右侧属性同时显示原始节点和业务段名、业务 `from → to`、普通段/合流长点、直线/复合曲线、FB/FS、长度、采样点数和起终点局部坐标，便于逐段核对原始几何与解析结果。子对象选择使用编辑会话内的 `segment:` 前缀区分，不新增 SceneDocument 实体或持久化字段。按 F 时优先使用当前子对象聚焦：原始线段节点计算全部对应 Mesh 的世界包围盒，ST/DC 将控制点局部坐标换算为世界坐标；未选择子对象或几何尚未就绪时保留整实体聚焦回退。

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
type PaintingLineDriveMode = 'demo' | 'external' | 'stopper';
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
    vehicleGapMeters: number;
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
- `vehicleGapMeters`：停止器模式下基于实测车身外廓总长的最大额外净空上限，默认 0.5 m；空间充裕时中心距等于 `outerLengthMeters + vehicleGapMeters`，区间较短或队列较密时自动缩小至最小外廓贴合（不穿模）。旧配置缺省时使用默认值，不改变演示和外部行程模式。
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

### 9.3 停止器 MQTT 多车驱动

`stopper` 仅用于 v2 场景线体业务图。产生器每帧从统一 `deviceTelemetryStore` 读取 `stopper_tz` 最新快照，Topic 资产编号必须是业务图中的 `ST数字`，消息字段 `occupiedSkidNos` 是队首到队尾的小车编号数组。EPV 和 JSON Path 仍由现有 MQTT 客户端解析，控制点不建立独立连接，历史回放继续使用同一快照入口。

除车号 `occupiedSkidNos` 外，停止器模式还支持两个可选平行数组字段：`occupiedSkidWorkpieceTypes`（各车号对应的小车类型）和 `occupiedSkidPaintColors`（各车号对应所挂货物的颜色）。解析时车号去重保持首次出现顺序，两个扩展数组按原始下标与去重后的 `occupiedSkidNos` 对齐写入；元素接受字符串或有限数字并归一为 trim 后字符串（长度上限 128），空值/非法元素记为 `null`（表示该项回退），扩展字段整体不是数组时忽略该字段而不丢弃车号队列。旧报文不带扩展字段时不附加对应键，保持完全向后兼容。

- 首次取得某个停止器的数据只建立队列，不立即释放；之后数组内容发生有效变化时释放上一快照的旧队首，重复内容、重复去重项或单纯心跳不重复释放。
- 后续车辆按新数组顺序向前补位，不反向倒退。全队共用的停止速度使用 `speedMetersPerSecond`。
- 全场景已存在的小车编号保持唯一。同一编号被多个停止器登记时，按业务图有向最短路径判定并由更靠近的下游停止器取得所有权；环路中双向均可达时使用较短正向路径，不退回 ST 编号排序。上游队列只为实际持有的车辆分配连续车位，已有排队车辆转移到下游时复用模型，行驶车辆按新归属在未过岔时改路。新出现的编号按当前生效小车类型解析模型模板：优先命中 `skidTypeRules` 中 `workpieceType`（trim 后忽略大小写精确比较，`target` 非空）的规则，未命中或字段缺失时回退共享生成模板 `defaultTarget`，再经现有生成模型加载链创建并放在对应停止器上游；小车不写入 `SceneDocument`，退出运行、地图失效、数据清空或编号驶离后释放。
- 每辆车的 `workpieceType` 与 `paintColorValue` 按停止器快照同步更新：优先取下游持有停止器（owner）的非空值，其次回退其它登记该编号停止器的非空值（按 ST 编号数值序取首个非空）；车号仍出现在至少一个停止器队列但没有任何非空上报时清为 `null`（回退默认模板/默认颜色），行驶途中未被任何停止器登记时保持最近一次的类型与颜色不变。队列顺序不变、仅类型或颜色变化也会触发同步；`PaintingLineTrafficRuntime` 的遥测订阅签名同样包含三个数组，单改类型或颜色数组即可唤醒同步。
- 车型切换只替换目标模板签名变化的车辆视觉实例（销毁旧句柄与 `PaintingLineRig`、按新车模板重新 `createCarrier`），车号身份、`skidNo` 业务实体与未变车辆模型保持不变；`defaultTarget` 变化仍整体重建交通运行时。
- 货物着色由 `cargoPaint` 配置驱动：`enabled` 默认 `true`（默认颜色为 `null` 时无报文颜色保持原色，对旧场景零影响）；`resolvePaintingLineCargoColor` 按「`colorRules` 报文值映射（忽略大小写精确匹配）→ 内置解析（`#RGB`/`#RRGGBB`/`0xRRGGBB`/6 位裸 hex/`rgb(r,g,b)`/常见中英文颜色名）→ `defaultColor`」顺序得出 `#rrggbb`，`enabled=false` 或最终颜色为 `null` 时不改色。参与着色的网格由 `meshKeywords` 匹配网格名或材质名（忽略大小写包含，默认 `['运输', '货物', 'Cargo', 'Workpiece']`，在如 `涂装物料` 包中匹配材质 `运输 1` 所在的 `Base_primitive3` 货物本体；空关键字数组表示不着色任何网格）。纯车架 `CarrierOnly` 等无匹配货物网格的模型天然不产生着色实例。
- 释放时从各出口搜索下一停止器。某个分支的下一停止器登记了相同编号时选择该分支，因此 DC 的 FB/FS 由数据决定；尚未通过道岔时可用新快照改路，过岔后保持原分支。长点停止器从控制出口释放，到达时走完长点。
- 下一停止器未登记该编号时，车辆驶向出口并离开运行场景；之后该编号在任一停止器出现时再按新数据补入，不把旧车瞬移到目标点。
- 队列目标间距为实测 `Base 长度 + 最大轮组对长度 + vehicleGapMeters`。移动中同时约束同路线前后车和空间上的近邻车辆；停止端按四轮静止总跨度预留，保证全部轮组仍在有效轨迹范围内。

纯调度位于 `paintingLineStopperTraffic.ts`，真实模型、四轮装配及姿态写入位于 `PaintingLineTrafficRuntime.ts`。每辆小车拥有独立 `PaintingLineRig` 和上一帧约束解，共享模型资产的加载与释放继续由 `GeneratedModelOutputController` 管理。

运行态按实际变化更新：距离、路线、父级变换或模型根未变化时不重复执行装配和节点写入；队列内容变化立即同步，内容不变的心跳和其它设备消息不重新调度完整队列（颜色/类型数组变化只触发现有车辆的着色或按类型模板检查，不释放车队）。间距检查使用同路线候选及车辆空间网格，避免行驶车辆两两遍历全场。

`PaintingLineCarrierBatchRenderer` 为各 glTF 零部件建立独立 thinInstance 批次，原模型仅承担装配测量和矩阵计算，不参与重复绘制。原网格在接管期间退出启用、绘制和拾取，释放时恢复原状态。镜像单面零件使用独立双面材质副本并启用双面光照，源材质保持不变；每个批次复制独立 Geometry，避免共享源 Geometry 的链节互相覆盖薄实例缓冲。

货物着色通过批次条目可选的 `materialOverrides`（源 `AbstractMesh` → 着色材质 `Material` 映射）和 `materialVersion` 实现，**不修改源网格 `mesh.material` 或共享源材质**（因此天然支持 `InstancedMesh`，且不会触发源材质串色）。着色材质按「模型资产 key + 材质类名 + 材质名 + 贴图 key + 目标 hex」缓存在 `PaintingLineTrafficRuntime` 内并跨车共享（生产生成链按车克隆源材质实例，`uniqueId` 不同，不能直接用源材质 `uniqueId` 作缓存键）；同色同材质跨车归并到同一批次，不同颜色按 `materialId` 分到不同批次（含刚性几何合并组），颜色恢复 `null` 时回到原材质批次。缓存带 512 条容量阈值，仅淘汰当前未被任何车辆覆盖引用的最旧条目并 `dispose(false, false)`，不释放共享贴图；运行时 `dispose` 释放全部缓存克隆材质。`materialVersion` 变化时 `getRootRecord` 重建该车的零件模板与分组并清除布局缓存触发 `rebuild`，源网格仍在原抑制集合中，因此重建记录从 `originalStates` 读取原始 `layerMask`（不能读到抑制态的 `0`）。`rebuild` 复用未扩容批次时必须先写 `batch.mesh.thinInstanceCount` 再调用 `thinInstanceBufferUpdated('matrix')`（后者按当前 `instancesCount` 调 `updateDirectly`），避免可见实例数先缩后升时漏传尾部行矩阵。每辆车的 Base/R/M 世界矩阵写入对应实例行，可见性按整车世界包围球判断；布局不变时只上传变化实例，静止帧不重复上传或重算包围盒。批次的实例序号映射回原生成物 metadata，点击仍由 `readGeneratedUnitClickTarget` 还原具体小车身份。真实 RTX 5070 Ti WebGL 的 100 辆车对照中，6800 个链节全部保留，零件归并为 31 个批次，帧率由 15.70 提升至 60.00，活动 Mesh 由 7959 降至 36。

停止器交互覆盖层按三类资源合批：橙色标记和透明拾取壳使用 ThinInstance，文字标签把最多 256 个停止器绘制到一张动态图集，再合并为真实四边形几何。标签只在相机或地图世界矩阵变化时更新顶点；命中面片映射到 `generatedUnitInstances`，保留逐停止器身份。

### 9.4 停止器运行态点击与 MQTT 面板

涂装线产生器创建时携带空 `clickEventBinding`，旧场景保持零事件，在用户首次编辑绑定时补组件。Inspector 的“点击事件绑定”提供“小车 / 停止器（`stopper_tz`）”作用对象；小车沿用生成物点击契约，停止器事件支持高亮、聚焦和展示图表，不使用模型设备类型槽位。

配置停止器事件后，`PaintingLineStopperInteractionRuntime` 在运行预览和发布 Viewer 中按 v2 业务图创建 ST 标记、编号标签和透明扩大拾取体。它们独立于编辑覆盖层，使用默认渲染层并允许真实模型遮挡，透明拾取体不写深度；DC 和路径线段不进入该运行态交互层。球点和拾取体随线体根节点变换，文字标签不继承旋转父节点，改为与编辑态相同的世界矩阵逐帧同步位置、缩放和显隐，避免线体旋转与 Billboard 组合造成标签错位。每个 ST 使用 `runtime_painting_line_stopper:<generatorId>:<stopperId>` 合成 ID，拾取元数据同时保存产生器、线体和 ST 编号，高亮与聚焦只作用于对应标记。

编辑器预览点击 ST 后选中线体及对应 `selectedPaintingLineDeviceId`，复用 9.3 的实时 MQTT 只读面板；线体本身仍不进入整体模型描边。发布 Viewer 的 `event.deviceContext` 与 `event.assetClicked` 上报 `assetCode=ST数字`、`deviceType=stopper_tz` 和该合成 ID，`unit.kind=painting-line-stopper`，宿主可据此显示设备数据或图表。MQTT 连接、遥测存储和车辆调度仍统一由产生器拥有。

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
3. **车型与货物颜色**：小车类型规则列表（增删、上移/下移、类型值输入、每规则独立小车模型拖放槽与清空；规则模板通过 `createModelGeneratorTargetFromAsset` 只保存资产模板，不导入场景实体，仍要求模型包含有效 `paintingLineRig`）；货物着色开关、默认货物颜色（色块 + “原色”恢复）、关键字 chips 与关键字输入（回车/失焦提交）、颜色映射规则列表（报文颜色值 + 颜色选择器）。
4. **运行与模拟**：编辑态“模拟运行 / 停止模拟”、会话诊断、正式演示／外部驱动模式、初始行程、速度、方向和播放方式；停止器模式提示三个报文数组的下标对应关系。

车型规则与货物颜色作用于停止器 MQTT 多车驱动（`stopper` 正式驱动预览/运行及回放快照），编辑态本地“模拟运行”仍只驱动绑定的单个 `targetEntityId` 场景小车、不读取 MQTT，行为保持不变。

模板与模拟实例分离，使后续生成规则可以只替换或选择 `defaultTarget`，而不把某辆场景小车误认为全部产物的模板。点击事件复用生成器作用域的 `clickEventBinding`，按事件区分小车和停止器，不要求设备类型槽位，也不改变小车不订阅 MQTT 的约束。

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

以下能力不阻塞当前停止器调度与单车运动链，但接口应允许后续增加：

- 场景内主路线编辑和更复杂的跨线体任务调度；
- 按属性名/属性值选择车辆外观变体；
- 复用生成器作用域的 `clickEventBinding`，为涂装线产物补充独立拾取身份、资产编号和业务上下文；
- 与输送线等外部设备的正式行程映射；
- 轮子绕自身轮轴自转；
- 在确认机械自由度后支持坡道和空间曲线。

第一期不实现上述扩展，也不修改原始 GLB。优先保证“POI 产生器 + 拖放单车 + 三种内置路线 + 被动铰接动画”形成可保存、可运行、可发布的闭环。

## 16. 实施结果与本地验收

### 16.1 已交付

- 线体模型包通过 `paintingLineMap` v2 保存 `EQ_04_CarryTrack` 的 257 段业务图及显式主路线；场景地图选择、路线保存、复制重映射、统一位姿跟随和模型缺失诊断均使用同一声明。GLB 哈希检测、Worker 解析、原子写入和资产索引刷新已接入编辑器。
- 停止器模式复用完整业务图和统一 MQTT 快照仓库，按 `occupiedSkidNos` 管理多车队列、旧队首释放、未知编号补入、道岔选路和实测车距；真实小车分别装配和求解，运行产物由现有生成模型输出链释放。
- 模型身份、节点角色、R/M 拓扑、V1 轴向和默认轮轴高度均由模型包 `meta.json.paintingLineRig` 声明；文件名不参与识别。
- 两组轮距、Base 长度和局部偏移从实际静止几何测量，求解器不保留特定模型尺寸；运行时声明缺失会停止接管并恢复。
- POI 类型、默认值、严格序列化、专用 Inspector 和模型库拖放绑定。
- 面板按“涂装线地图”“小车生成”“车型与货物颜色”“运行与模拟”分组；`defaultTarget` 保存共享资产模板，`targetEntityId` 只承担当前单车模拟绑定。`skidTypeRules`（`occupiedSkidWorkpieceTypes` → 车型模板）与 `cargoPaint`（`occupiedSkidPaintColors` → 货物着色）经 `sanitizePaintingLineGeneratorConfig` 清洗、`SceneSerializer` 严格校验与保存重开，并接入 `sceneResourceTraversal`（SOURCE/DIST/恢复/剪贴板资源引用）、`projectIpc` 文件授权、`publishSceneSnapshots` 引用保持、`deploymentExport` 摘要与 `projectAssetRefresh` 导入资产刷新；规则目标在发布资源遍历中与普通生成规则一致（要求 `kind: 'model'`，不接收 `composition` 或内置 mesh 目标）。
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

同时已运行 `npm run build`、测试清单生成及 `--check`、`npm run analyze -- --check-budget` 和 `npm run format:check`，均通过。`npm run lint` 无错误，报告仓库已有 117 条警告。

### 16.3 未归因于本功能的现有门禁问题

- `npm run typecheck:quality` 在 `electron/shared/entityClipboardTransfer.ts` 报告既有 `Buffer` 类型缺失；本次修改文件不在这些错误中。
- 既有光墙完整 POI 冻结清单仍缺少 `glow-strip`，所以该文件本地为 6/7；新增 `painting-line-generator` 的登记断言已经通过，未顺手修改无关基线。

- `npm test` 的 lift-motion-arrows 组实际 76 项通过后，后续 `test:digital-twin:unit` 被当前 Node 26 环境拒绝既有 `--experimental-transform-types` 参数而中止；未将其表述为 core 通过，也未绕过项目标准入口。

以上各项不表述为全仓质量门禁通过。核心构建、功能定向测试、真实 Editor WebGL、SOURCE/DIST 和正式 Viewer 均按实际命令单独记录。

## 17. 涂装线提升机（lift_tz）断口转运与地面装卸循环

> 实施日期：2026-12-23<br>
> 目标提升机：`SharedResources/Assets/Models/Model-2127948109300957186-涂装线提升机/ZYF_EQ_TZTSJ(1).glb`<br>
> MQTT 设备类型：`lift_tz`；停止器设备类型：`stopper_tz`

### 17.1 业务断口与参考场景布局

`paintingLineMap` v2 业务图中，提升机断口在几何上表现为成对的两个停止器控制点：

- **上游停止器 U**：有进入段、无普通离开段的断口到达端（`ST...` 为线段 `to`）。例如 `ST110_ST111` 终止于 `ST111`。
- **下游停止器 D**：无普通进入段、有离开段的断口出发端（`ST...` 为线段 `from`）。例如 `ST112_ST113` 起始于 `ST112`。
- 参考 `诺力五期-AGV.scene.json` 中的 11 台 `ECB1`–`ECB11`（多数实体带 `modelArrayInstance` 指向 `ECB2`），上下标高分布为：
  - 上下层跨层（`upstreamTrackY ≠ downstreamTrackY`）：ECB3、ECB5、ECB9（上层 8.597 → 下层 4.207），ECB4、ECB6、ECB10（下层 4.207 → 上层 8.597）。
  - 同层断口（`upstreamTrackY == downstreamTrackY`）：ECB1、ECB2（下层 4.207 → 4.207），ECB7、ECB8、ECB11（上层 8.597 → 8.597）。

### 17.2 模型与配置契约

- **模型包 `meta.json` 声明（方案 B）**：`meta.json` 增加 `"dataDriven": { "device": { "devType": "lift_tz" }, "fixedNodes": [] }`（与 LED 最小声明同构；`scriptAssets` 为空，`syncExternalModelScripts` 不创建外部脚本运行时）。扫描后进入 `modelAsset.dataDrivenConfig`，`createModelEntity` 因此为新拖入/新建的提升机实体自动生成 `createDefaultTelemetryBinding('lift_tz')`（`enabled: true`）。本地 `SharedResources/Assets/Models/Model-2127948109300957186-涂装线提升机/meta.json` 已按此更新，并通过官方 `npm run refresh:model-assets`（显式指定 `BABYLON_MODEL_ROOT=SharedResources` 与 `BABYLON_MODEL_FILTER` 限定单包）刷新 `asset-index.json` 对应唯一条目；该目录属数据平台同步镜像且被 gitignore，跨机器持久生效需同步更新数据平台源模型包 `2127948109300957186` 的源 `meta.json`。
- 模型识别 `isPaintingLineLiftModelSource`：支持 `metaExtensions.paintingLineLift` 声明、`deviceType === 'lift_tz'`、`dataDrivenConfig.device.devType === 'lift_tz'`（`meta.json` `dataDriven` 进入该字段），并兼容现有包路径中的 `涂装线提升机` / `TZTSJ` 标识。仅凭 `dataDrivenConfig` 即可识别，路径改名后依然生效。
- 绑定挂在 `telemetryBinding`（`deviceType: 'lift_tz'`）上，复用数据驱动绑定桥：
  - `upstreamStopperId`、`downstreamStopperId`：关联的上下游停止器 `ST` 编号（`TelemetryBindingComponent` 字段纳入 `normalizeTelemetryBindingComponent` 清洗、`SceneSerializer` 往返与撤销重做）。方案 B 默认绑定可不写这两项：运行时经 `resolvePaintingLineLiftConfig(entity, scene)` 按断口自动匹配动态补齐（手动值优先，不落盘），移动到新断口后自动跟随布局；Inspector 留空但自动匹配成功时不报错并显示实际匹配到的 ST 编号。显式点击“自动匹配断口停止器”或“恢复默认绑定”也可将匹配结果写入组件。
  - `paintingLineLiftMode`：`'auto'`（默认省略）/ `'level'` / `'ground'`。
  - `liftHoistSpeedMetersPerSecond`（默认 0.5）、`liftGroundDwellSeconds`（默认 8）、`liftGroundHeightOffsetMeters`（默认 0）。
  - `assetCode` 覆盖缺省取 `modelAsset.assetCode`（场景中原有提升机为 `ECB1`…`ECB11`；新 `createModelEntity` 实体为 `createModelAssetCode` 生成的前缀-短 ID 编号，`lift_tz` 仅作辅助参考不锁死流程，需要辅助点位精确对号时在 Inspector 填覆盖 `assetCode`）；`enabled: false` 表示停用提升机并回到普通静态模型阵列。
- 未显式禁用且绑定类型匹配（或未设置绑定）的提升机模型默认按 `lift_tz` 解析，因此 `SceneRuntime` 在 `independentIds` 中将其（以及引用其为 `sourceEntityId` 的阵列副本）剥离 `modelArrayInstance`，统一走独立 `ModelRuntimeEntry` 加载。编辑态薄实例计划与 `serializeScene` 的持久化薄实例快照共用 `collectPaintingLineLiftIndependentEntityIds`，保证三处形态一致。禁用后恢复原阵列关系，不写盘修改旧文件。
- **旧实体与旧场景边界**：已保存实体的 `modelAsset` 快照若不含 `dataDrivenConfig` 且无 `telemetryBinding`，仅改源 `meta.json` 不会在打开旧文件时改其实体；若后续通过模型资产刷新/更新使快照带上 `dataDrivenConfig`，则 `SceneSerializer` 按既有通用规则在反序列化“缺 `telemetryBinding` 且 `dataDrivenConfig.device.devType` 非空”的实体时自动补 `lift_tz` 默认绑定（内存生效，不自行写盘，保存后才持久化）。无 `dataDrivenConfig` 快照的纯路径识别模型默认 U/D 仍为空，需显式绑定后才接入断口转运。

### 17.3 时机、数据与小车模型权威

用户约束：提升机参数配置关联一个上游停止器和一个下游停止器；提升机自身 `lift_tz` 消息仅作辅助动画参考，具体时机、数据和小车模型依赖上下游停止器。

- **进车触发（上游停止器）**：`PaintingLineStopperTrafficController` 对 `queued` 车辆检查 `occupiedSkidNos` 移出时，若 `vehicle.stopperId` 是已生效提升机的上游 `U`，则移交提升机协调器（`state = 'lift'`），不再调用普通 `releaseVehicle` 寻路。车在进梯前已有 `workpieceType` / `paintColorValue`（来自上游停止器数组），协调器不覆盖它们。
- **到达确认（下游停止器）**：车辆在 `exit` / `await-receive` 阶段位于下游车位，仅当 `D` 的 `occupiedSkidNos` 包含该车且 `owners.get(skidNo) === D`（最下游持有者）时，才交接回 `state = 'queued'`、`stopperId = D`。交接使用下游停止器标高（`downPoint.y`）的水平直线到达路线，且 `distanceMeters` 直接落在 `queueTargetDistance` 上，位置连续无跳变。若下游在 20 s 后仍未登记该车，超时清理释放该车并推进下一辆等待车（下游实际报告的其它编号仍由停止器队列逻辑生成，不滞留在梯上）。
- **车型与颜色**：车辆在梯途中复用同一个 `VehicleVisual`（不销毁重建、不进池换号）。下游 `D` 一旦在 `occupiedSkidNos` 中上报该 `skidNo`，现有 `resolveVehicleAppearances` 即把下游的 `workpieceType` / `paintColor` 写到车上，`skidTypeRules` 车型模板和货物着色自动更新（适配地面装货后换型/换色），全程 `this.vehicles.has(skidNo)` 防止重复生成。
- **提升机 `lift_tz` 辅助参考**：
  - `lowerInPosition == 1` / `upperInPosition == 1`：空轿厢且无等待车辆时，待机轿厢目标轮轴标高参考低层 `min(up, down)` 或高层 `max(up, down)`。
  - `carInStart == 1` / `carOutStart == 1`：新鲜 `lift_tz` 快照中对应字段非空时，进出车水平速度参考系数为 1（非 1 时 0.65，始终推进不锁死）；地面装卸完成后新鲜 `carOutStart == 1` 可在最短 1 s 停留后提前结束停留。
  - 缺少或断流 `lift_tz`（`staleAfterMs`）时全部按默认系数与目标高度由停止器驱动推进，绝不让辅助信号成为唯一推进条件。

### 17.4 两类场景状态机

纯 TS 协调器位于 `src/runtime/babylon/effects/painting-line/paintingLineLiftTraffic.ts`（不导入 Babylon），挂在 `PaintingLineStopperTrafficController` 上。`mode = 'auto'` 时按 `|downAxleY - upAxleY| > 0.3` 判定 `level` 与 `ground`：

- **层间切换（`level`）**：`idle`（轿厢对齐上游层位 `upAxleY`）→ `enter`（小车沿 `U→D` 水平线从上游车位滑入载货台中心 `sCarriage`）→ `hoist`（轿厢与小车同步升降到下游标高 `downAxleY`）→ `exit`（小车水平滑至下游停止器车位 `sDownQueue`）→ 交接回下游 `queued`。
- **地面装卸循环（`ground`）**：`enter` → `hoist`（下降到地面轮轴标高 `groundAxleY = groundBaseY + axleAboveGround + groundHeightOffset`）→ `ground-dwell`（停留配置时长，参考 `carOutStart` 可提前结束）→ `hoist-exit`（抬升回下游线体层位 `downAxleY`）→ `exit` → 交接。
- 同一提升机同时只承载一台作业车；上游同时释放多台时进入 `waitingSkidNos`，等待车在上游队列位按 `spacing` 排队（`liftPose` 逐帧平滑补位，参与空间网格防撞，但不参与旧路线里程排序）。
- 多台提升机跨 `stopper` 产生器共存时按最小 `runtimeInstanceId` 单一归属；同一 `U` 只绑定一台提升机。

### 17.5 载货台/配重运动与小车四轮摆位

- **载货台标高基准（下轨道底面平齐）**：线体 `scene_optimized_v2.glb` 底部归零后下层轨道（高 10 cm）底面位于 `normY = 8.5970 m` / `4.2070 m`（即 `paintingLineMap` 路径的 `y` 值）；GLB `Axis1_Lift_Carriage` 下轨道（`C4` / `C5` 两条钢轨，高 10 cm）局部 `Y ∈ [0.28, 0.38]`。运行时以 `PAINTING_LINE_LIFT_CARRIAGE_AXLE_LOCAL_Y = 0.28` 作为载货台下轨道底面参考点，按当前父节点与 `ownerRoot` 世界矩阵由目标 owner 标高直接解算载货台局部 `position`（基线绝对定位 `copyFrom`），写入后立即 `computeWorldMatrix(true)` 同步，重复调用幂等无漂移。驱动前若节点 `isWorldMatrixFrozen` 先解除冻结，避免缓存冻结矩阵阻止机械零件运动。
- **牵引线缆同步伸缩**：首次驱动提升机时，按单实例将 `ZYF_EQ_TZTSJ_Drive_And_Chains` 拆分为独立的运行时子网格（静态顶驱机构 + 轿厢两根牵引线缆 + 配重两根牵引线缆），隐藏原节点自身绘制（不修改共享 `sourceMesh` 顶点缓冲，保证 `InstancedMesh` 多实例严格隔离）。两对牵引线缆均以顶部滑轮中心为锚点，随载货台与（钳制后）配重的实时位移同步缩放 `scaling.y` 伸长/缩减；`Drive_And_Chains` 同步纳入动静合批 `moving` 排除集合，并在 `removeMissing` / `dispose` / 节点替换时释放运行时子网格并恢复原节点可见性。
- **配重**：按载货台自基线累计位移做 `-0.5 × ΔY` 反向绝对联动，并钳制在提升机地面以上 `[0.8, 7.65] m` 安全行程内（配重高 1.48 m，上限避开约 9.26 m 起的顶驱机构主体），不穿出机架顶部或与顶驱干涉。
- **载货台节点承载小车（高度直接取自机械节点，滚轮嵌入轨槽）**：线体 `paintingLineMap` 与载货台对齐标高均以 100 mm 下轨道外底面（`localY = 0`）为基准，而 C 型轨道内腔为 `[+0.009, +0.091]` m（中心 `+0.050` m），小车滚轮直径约 `0.082` m。`PaintingLineGeneratorRuntime`（仅 `route.kind === 'model'`，内置路线保持轮轴中心语义）和 `PaintingLineTrafficRuntime` 在常规轨道驱动与提升机转运中统一叠加 `PAINTING_LINE_MODEL_TRACK_WHEEL_CENTER_OFFSET_METERS = 0.05` m（模型路线按线体到 `ownerRoot` 缩放比例换算），使滚轮完整嵌入线体与载货台轨槽内腔且进出提升机无高度跳变。`tick` 中先执行 `applyLiftCarriages` 驱动 `ZYF_EQ_TZTSJ_Axis1_Lift_Carriage` 到目标高度并读取其实际达到的 owner 下轨道底面标高 `actualAxleOwnerY`，再执行 `applyLiftVehicle`：梯内小车 `rig.apply` 的第三参数使用该机械节点实际标高加滚轮嵌入偏移（仅当模型未加载时回退逻辑 `pose.axleY`），因此小车升降位移在结构上严格等于载货台节点位移。`PaintingLineRig.apply` 面向水平 XZ 轨道工作，水平方向沿 lift 轴向直线 `PaintingLineTrack` 以 `createRestCarrierDistances(lead, measurements)`（`lead = uCenter - meanRestDistances`）计算四轮里程，四轮严格同高落在轿厢轨道内腔中心且 `baseCenter` 落在目标 XZ。渲染仍走 `PaintingLineCarrierBatchRenderer` 的 `dynamicJoints` 与包围球，支持既有复用池、`skidTypeRules` 换模型与 `cargoPaint` 着色。
- **绑定兜底**：显式 `lift_tz` 绑定已启用但 `upstreamStopperId`/`downstreamStopperId` 留空时，`resolvePaintingLineLiftConfig(entity, scene)` 在运行时按断口自动匹配结果补齐缺项（未给 `scene` 的纯实体解析保持原值，不写回文档）；自动匹配缺项配置不进入弱缓存，避免线体业务图晚加载后匹配结果不刷新。
- **动静合批排除**：`SpecializedTelemetryRuntime.getLightingMotionNodes` 对 `lift_tz` 提升机模型显式返回载货台与配重节点为 `moving`（找不到载货台时 `known: false`），避免 `MotionStaticBatchRuntime` 把活动载货台并入静态批次；同时 `lift_tz` 不进入 `SpecializedTelemetryRuntime` 的 `lift` 驱动分桶，也不被其常规诊断清理覆盖。

### 17.6 图拓扑与队列兼容

- `PaintingLineTrafficGraph.setLiftRouteLinks` 只把提升机连接用于 `getDownstreamStoppers` BFS（跨断口下游可达距离），使 `resolveDownstreamOwner` 跨提升机正确判定最下游持有者；不把虚拟线段加入普通线体 `outgoing` 轨迹寻路，普通车辆不会沿直线空走穿过提升机竖井。
- 初始报文已在下游 `D` 排队、但 `D` 无进入段的停止器，通过 `createFlatArrivalRouteAtNode` 在 `D` 标高处生成水平到达路线建立队列；随后 `D` 正常释放走真实 `outgoing` 线段驶离。

### 17.7 测试与验收

- `tests/runtime/paintingLineLiftTraffic.test.mjs`（14 项，纳入 `npm run test:painting-line`）：覆盖 `lift_tz` 清洗与识别、欧拉变换矩阵对照、真实业务图自动匹配、薄实例剥离与序列化往返、场景 1 跨层切换（车型/颜色随下游更新且交接零跳变）、场景 2 地面装卸与多车排队/超时、辅助 `lift_tz` 调制不锁死、真实提升机 GLB 载货台/配重精确升降、真实小车 rig 四轮等高摆位、完整 `PaintingLineTrafficRuntime` 消费 `stopper_tz`+`lift_tz` 端到端转运与诊断、真实 257 段业务图 11 处断口同时接入后多提升机并发流转、显式 `lift_tz` 缺 U/D 自动匹配兜底、`InstancedMesh`（共享实例路径）+ 非均匀缩放 `scale.y=0.984` + 初始冻结矩阵下载货台先动且小车每帧位移与载货台真实世界位移误差 `<1e-3`、方案 B `dataDriven` 声明经 `createModelEntity` 自动绑定与无路径识别/手动 U/D 优先/序列化往返与旧实体补绑定边界。
- `tests/editor/paintingLineGenerator.integration.test.mjs` 新增 2 项：`restoreSelectedTelemetryBindingDefault`/`updateSelectedTelemetryBinding` 撤销重做与保存重开，以及真实 `SceneRuntime` 下 `modelArrayInstance` 剥离为独立模型、禁用后可逆恢复。
- 另对参考 `诺力五期-AGV.scene.json` 做了只读内存验收（不修改用户文件）：11 台提升机自动匹配 11/11 正确；全绑定、仅绑数组子实例、仅绑源宿主三种组合下完整 `SceneRuntime.beginTelemetryPreview` 均完成进车→升降→出车→交接回下游队列→待机全过程且载货台节点矩阵同步移动。真实 Chrome WebGL 下对同一共享容器实例化的多台提升机只驱动其中一台载货台，左右未驱动实例像素变化为 0、被驱动实例载货台区域像素显著变化且复位后像素差为 0（机械零件 GPU 渲染同步确认）。生产 MQTT 实机联调需在对应现场环境另行验收。

## 18. 小车行驶箭头特效（motionArrows）

> 实施日期：2026-12-25

为提升涂装线小车行驶状态辨识度，在 `PaintingLineGeneratorConfig.motionArrows` 中新增可配置、默认开启的行驶箭头特效，复用堆垛机/RGV 的 10 款 SDF 发光流动箭头样式并结合 AGV 剩余路径消隐机制：

- **共享着色器**：`ARROW_STYLE_UNIFORMS`、`SURFACE_ARROW_VERTEX_SOURCE`、`SURFACE_ARROW_FRAGMENT_SOURCE` 已抽离至 `src/runtime/babylon/effects/ConveyorArrowShaders.ts`，`ConveyorSurfaceArrowRenderer.ts` 原样再导出保持向后兼容。
- **配置与序列化**：配置模型位于 `src/editor/model/paintingLineMotionArrows.ts`（开关、样式、颜色、发光强度、透明度、条带宽度、高度偏移、箭头长宽、间距、速度、前瞻长度 `maxLengthMeters`、呼吸效果），支持撤销/重做、特效库卡片拖放及 `SceneSerializer` 严格校验；旧场景缺失该字段时在内存补齐默认值，不主动写盘。
- **渲染器（`PaintingLineMotionArrowRenderer`）**：按曲线轨道缓存双侧条带几何，行驶过程中仅更新 `visibleMinU`/`visibleMaxU`/`phase` 等 shader uniform，零顶点重建；支持开放路径裁剪与闭合环线跨接缝无缝回绕，两端带柔边；未激活条目在 `120 ms` 内线性淡出并销毁网格与材质；标记 `paintingLineMotionArrow: true`，禁用拾取、阴影与漫游碰撞。
- **运行态语义**：
  - 停止器多车模式：仅 `state === 'moving' && positionInitialized` 的小车显示箭头（排队与提升机内不显示），同路线多车跟随自动将后车终点裁切在前车后方 `0.2 m` 防止重叠；到站或离开运行态平滑淡出销毁。
  - 演示 / 外部行程 / 编辑态模拟模式：根据本帧实际位移方向（含闭合环线解缠与往返反向）显示箭头，到端点、速度为 0 或外部无位移时 `120 ms` 淡出，退出运行态立即清理。
- **验证入口**：`tests/runtime/paintingLineMotionArrows.test.mjs`（已纳入 `npm run test:painting-line`）与 `tests/editor/paintingLineGenerator.integration.test.mjs`。

本轮实际执行的门禁与结果（本机 Node v26.13.0）：

- 通过：`npm run typecheck`、`npm run typecheck:quality`、`npm run lint`（0 error，既有 117 warning）、`npm run format:check`、`npm run test:entries`、`node scripts/generate-test-inventory.mjs` 及 `--check`（`unclassified: 0`）、`p4TestInventory`/`p4QualityGates`（8 项）、邻域薄实例/遥测/告警集成测试（40 项）。
- 定向测试：`paintingLineGenerator.integration.test.mjs` 17/17 通过（含新增 2 项）；`paintingLineLiftTraffic.test.mjs` 11/11 通过；`paintingLineStopperTraffic.test.mjs` 33/34（仅既有 1 项“旧颜色批次网格应释放”基线失败，改动前后一致）；`paintingLineGenerator.test.mjs` 10/16（6 项失败均为 changelog 已记录的本机模型包替换基线失败）。`test:painting-line` 脚本因 `&&` 链在既有失败处提前中止，故四文件单独执行核对。
- core 本机边界：`npm test` 中 `test:lift-motion-arrows` 76 项通过后，`test:digital-twin:unit` 因本机 Node v26 已移除 `--experimental-transform-types` 参数而报 `bad option` 中止；`test:viewport-antialiasing` 同因未跑。其余 7 个兼容子项（`test:build-analysis`、`test:dev-asset-paths`、`test:typescript-build`、`test:expression`、`test:groups`、`test:warehouse-lighting`、`test:model-optimization-tiering`）共 68 项全部通过。
- `test:encoding`：`utf8Integrity` 3 项与 `cadTextEncoding` 全部通过；`utf8Transport.test.ts` 因引用未生成的 `electron/shared/dataPlatformJson.js`（Git 未跟踪该 `.js`）失败，与本次改动无关。
- `npm run analyze -- --check-budget`：viewer 首屏 `5,433,530 B` 通过（上限 `5,477,447 B`）；editor 首屏 `6,759,876 B` 超上限 `6,540,845 B`。已用 `git archive HEAD` 隔离干净 HEAD 实测基线为 `6,747,646 B`（HEAD 本身就超该上限，本次增量约 +12.2 KB，未改写 `build-size-baseline.json`）。
