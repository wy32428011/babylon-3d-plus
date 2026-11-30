# 设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner）

面向设备功能扩展的总览文档。梳理 6 类设备在运行预览时如何被**参数化配置、MQTT 消息、fetch 响应**驱动，覆盖**动画、时序、状态机、设备间交接**四个维度；另含设备产生器（deviceSpawner）的动态实例生命周期。

> 修改任何一类设备行为前，必须同步更新本文档。行号引用以 master 分支为准，改代码后应立即修正对应条目。

## 总览：数据流与编排层

```
MQTT broker ──topic 路由──┐
                          ├→ deviceTelemetryStore (快照键 sourceId:deviceType:assetCode)
                          │     └→ SpecializedTelemetryRuntime.applyFrame (每帧)
参数化 (modelParameters / telemetryBinding / dataDriven) ─┐        ├→ conveyorDriver / rgvDriver / rgvNlDriver / stackerDriver / shuttleDriver / liftDriver
                                                        ├→ 各 driver 的 applyToModel
fetch (LocatorFetchRuntime, 事件驱动 + 定时全量) ──────────┘        └→ 货物表 stacker/conveyor/rgv/rgvNl/shuttle/liftCargoMeshes (全局共享)
                                                                          └→ 门面仲裁交接 adoptGlobalCargoByTask / placeCargoIntoConveyorPlatform / deliverRgvCargoToConveyorColumn / deliverLiftCargoToConveyorLayer
```

### 设备类型识别

- 模型包签名：`specializedModelAssets.ts` 中 `isConveyorModelAsset`(:23)、`isStackerModelAsset`(:41)、`isRgvModelAsset`(:54)、`isShuttleModelAsset`、`isLiftModelAsset`，按 assetCode/sourcePath/脚本 metadata 匹配关键字。
- 运行时判定：`resolveSpecializedTelemetryDeviceType`（SpecializedTelemetryRuntime.ts）— 实例 `telemetryBinding.deviceType` 优先，否则按注册顺序 stacker→conveyor→hclift→shuttle→rgv_nl→rgv→lift。**shuttle 必须排在 rgv 前**：多穿小车脚本 metadata 含「穿梭车」会误中 `isRgvModelAsset`；**rgv_nl 必须排在 rgv 前**：诺力模型路径含 RGV，但使用独立协议；**hclift 必须排在 shuttle 前**：提升机同帧先发布载货台高度，小车当帧跟随。
- shuttle 的 `isShuttleRuntimeModel` 仅按脚本 `dataDriven.device.devType==='shuttle'` 判定（该模型必有脚本，不加 ModelRuntimeEntry.capable 标志位）。hclift 同此策略（`devType==='hclift'`）。
- lift 双保险：`isLiftRuntimeModel` 仅按脚本 `devType==='lift'` 判定（同 shuttle 策略），`ModelRuntimeEntry.liftCapable`（资产签名）仅用于编辑态解锁绑定 UI；「提升机」中文签名不进运行时判定，防止误接管。
- **shelf 无专用 driver**：是参数化脚本宿主模型 + Locator 组件（`builtInSlotBinding`），由 SceneRuntime 直接驱动渲染。

### MQTT 链路（deviceTelemetry.ts）

- topic：`dt/factory/logistics/{deviceType}/{assetCode}/twindatadriven/joint`（:82）。设备匹配 = assetCode 严格相等。
- payload `data[].{e,p,v}` 展平为字段表（:601-612），e 校验资产编号。
- `createSnapshot`(:487) 生成快照：`currentLocationKey`(front_x·y·z) / `targetLocationKey`(to_x·y·z) / faulted（command=8 或 normal 字段，:588)。
- store 键 `sourceId:deviceType:assetCode`(:419)；stale = 现在 - receivedAt > staleAfterMs（expectedIntervalMs×3 且 ≥2000ms，telemetryBinding.ts:211-213）。
- specialized 侧每帧 `resolveSpecializedTelemetrySnapshot` 拉取，禁止跨源兜底（:57-62）。

### fetch 链路（LocatorFetchRuntime + SceneRuntime）

- 场景级 `FetchConfig{url, apiKey, method, syncIntervalSeconds}`（SceneDocument.ts:274-280）。`method` 支持 GET/POST，旧场景缺省 POST；`syncIntervalSeconds`（秒，默认 60、最小 10）为定时全量同步间隔，`0` 表示关闭定时、仅运行预览开始时同步一次。
- **三个触发源**：
  1. 运行预览开始一次全量：`handleFetchDriveEvent`（SceneRuntime.ts:1328），同时按 `syncIntervalSeconds` 启动定时器（`startFetchSyncTimer` :1460，幂等重启）。
  2. 事件驱动单排：stacker 放货完成触发 `handleFetchRowSync`（:1367）；响应应用后解除格口抑制并销毁保留货箱。
  3. 定时全量：`runScheduledFetchSync`（:1476）复用 ① 的全量体 `runFetchFullSync`（:1341）；**在途 fetch 操作计数非 0 时跳过本轮**，避免抢走单排请求的代际戳导致抑制格口/保留货清算丢失。
- 请求 `fetchInventoryRecords`：按 `method` 选择 POST `{rows}` 或 GET 重复 `rows` 查询参数（全量不传），响应支持新库存接口的 `data.result[]` 和旧 dataflow 接口的 `data.records[].result[]`；定时路径的失败提示一次性去重（`reportFetchFailure`），成功响应或重新启表后复位，单排/初始化路径仍逐次提示。
- 乱序防护：`latestFetchRequestByRow` 代际戳（声明 :883，打戳与校验见 `runFetchFullSync` :1341-1364）。

### 参数注入

- 链路：SceneDocument → `entity.components.modelAsset.parameterConfig/Values` → `applyModelAssetParameters`（SceneRuntime.ts:8125），签名比对后重置重放，**参数变化即热更新**。
- driver 侧另直接读 `model.telemetryBinding`（如 stackerCargoGapY、columnBindings、cargoAutoDispose）和模型脚本 `dataDriven` 配置。

### 驱动生命周期

- 注册：`drivers` 数组（SpecializedTelemetryRuntime.ts:98-130），每帧 `applyFrame`（:137-195），由 `SceneRuntime.applyDeviceTelemetryFrame`（SceneRuntime.ts:5928，`telemetryPreviewActive` 门控）调用。
- 开始预览：`beginTelemetryPreview`（SceneRuntime.ts:1626） + 基线捕获 `captureReadyTelemetryPreviewBaselines`（SceneRuntime.ts:5953）。
- 结束预览：`endTelemetryPreview`（SceneRuntime.ts:1648） → **先停 fetch 定时器**（`stopFetchSyncTimer` :1651，必须早于 `hadPreviewState` 早退与 `latestFetchRequestByRow.clear()`：清表后若 tick 重写代际，在途响应会被放行、批次在编辑态复活）→ 销毁全部货物(:1675) → fetch 清批(:1676-1681) → 恢复基线(:1683-1686) → 重置五类遥测状态(:1687-1691)。

### 共享状态与交接门面

- `SpecializedTelemetrySharedState`（types.ts）：六张全局货物表 `stacker/conveyor/rgv/rgvNl/shuttle/liftCargoMeshes`，即全局货物注册表。货物条目 `GeneratedCargoRuntimeEntry`，`task` 为全局唯一身份。另有 hclift 交接状态：`hcliftPlatformSurfaces`（key=hclift entityId，发布 `supportY` 与载货台水平中心 `deckCenter`）与 `hcliftDeckOccupancies`（小车上台占位：entering/loaded + 报文时间，供提升机升降门控）。
- 交接插值统一 `resolveCargoHandoffPose`（types.ts），时长 `CARGO_HANDOFF_SECONDS=1.0`。

### 点击事件高亮与固定轨道

- 点击事件绑定有两种挂载，共用同一 `ClickEventBindingComponent`（序列化零新增字段）：**POI 标记**（`deviceSlots` 按 `modelAsset.sourceUrl` 全场匹配设备类型）与**生成器自带**（`deviceSlots` 恒空，作用域是本生成器的产物，见第 10 章）。
- 「点击单元」只拾取并决议普通内置货格（`builtInBinding.kind` 缺省或为 `'slot'`）；`layerChangePlatform` 换层站台不参与单格射线拾取、高亮或库位事件上报。
- 点击事件绑定的「高亮选中」效果支持「忽略固定轨道」参数（`ClickEventBindingEvent.highlight.excludeFixedTrack`）：命中 stacker/RGV 时轨道子树网格不参与描边，只描设备本体。
- 轨道识别与遥测驱动同一套语义（`fixedTrackHighlightNodes.ts`）：`dataDriven.fixedNodes` 声明优先，缺失按 capable 标志回退（stacker 固定名 / RGV A37~A46 正则）。modelArrayBatch 薄实例批次路径无法按实体剔除网格，该参数不生效。
- 交接只平移不旋转：`cargo.lockedWorldRotation` 全生命周期锁定，在 `setGeneratedCargoRootPose`（SceneRuntime.ts）首次**稳定**位姿写入时建立——handoff 插值期间不锁定，插值完结帧返回精确目标朝向时才 `??=` 落锁，避免把 slerp 中间角（大 dt 帧下可达 30°~60°）永久锁定。
- 刷出初始朝向：恒为货物模板自身朝向（世界恒等，统一 `createCargoSpawnWorldRotation`，types.ts），不继承载体机体/货格旋转——各专用驱动的 `lockedWorldRotation ?? …` 回退与 stacker/shuttle fresh 刷出的 `holdRotation` 都走该回退，随后由首次稳定位姿落锁。载货面主动旋转货物朝向的设备后续另行建模，当前不存在。
- `createCargoHandoffState` 对从未写过位姿的新货物（`root.rotationQuaternion == null`）返回 null 不建插值：新货直接在目标位姿落位，避免从世界原点飞入 / 从 Identity 自旋，同时保证首次写入即稳定位姿。
- 门面方法：`adoptGlobalCargoByTask`(:366)、`placeCargoIntoConveyorPlatform`(:424)、`deliverRgvCargoToConveyorColumn`(:463)、`adoptConveyorCargoForLift` / `deliverLiftCargoToConveyorLayer` / `resolveConveyorDeckSurfacePoint`（SpecializedTelemetryRuntime.ts）。

---

## 1. 输送线 conveyor

### 参数化配置
| 配置 | 位置 | 语义 |
|---|---|---|
| `dataDriven.cargo.travel.axis` | specializedModelAssets.ts:286-318 | 'x'\|'z'，行程轴（默认 x） |
| `dataDriven.cargo.travel.speed` | 同上 | m/s，默认 0.3（types.ts:101）；实例级可用 `telemetryBinding.cargoTravelSpeed` 覆盖 |
| `telemetryBinding.cargoTravelSpeed` | telemetryBinding.ts:72；读于 conveyorDriver.ts `resolveConveyorCargoTravelSpeed` | 货物走行速度覆盖（m/s，须 >0，封顶 100）；Inspector「数据驱动」输送线区可编辑，留空沿用模型脚本 `cargo.travel.speed` |
| `dataDriven.cargo.travel.fields` | 同上 | 方向字段（默认 `['movement_x']`） |
| `dataDriven.cargo.travel.actionMap` | specializedModelAssets.ts:360-371 | 字段值→方向（默认 {0:0,1:1,2:-1}） |
| `dataDriven.cargo.travel.nodes` / `fallbackPattern` | 同上 | 行程节点名 / 兜底正则 |
| `dataDriven.cargo.travel.directionSource` / `forwardSign` | specializedModelAssets.ts `readConveyorCargoTravelConfig` | 可选 task 端口定向及方向符号；逻辑移栽的 movement_x=1/2 不再映射左右 |
| `dataDriven.cargo.lift` | 同上 | 逻辑移栽的 movement_y 0/1/2 映射及阶段记录；不参与货物走行或交付门控 |
| `dataDriven.subDevices` | devicePartBinding.ts；specializedModelAssets.ts 按 role 读取 | 同一几何模型的独立逻辑设备声明；场景保存 devicePartBinding 与独立 telemetryBinding，第二设备号手动填写 |
| `dataDriven.cargo.surfaceOffset` | specializedModelAssets.ts:331-341 | 支撑面微调 |
| `dataDriven.cargo.front/backHasGoodsField` | specializedModelAssets.ts:343-357 | 光电字段名（默认 front/back_has_goods） |
| `telemetryBinding.trajectoryDirection` | telemetryBinding.ts:59 | 'x'\|'-x'\|'-z'\|'z'，正转=movement_x 正值时的模型本地方向，换算 `forwardSign`（conveyorDriver.ts:1225-1227） |
| `telemetryBinding.cargoOriginDevice` | :273 | 起点刷货 |
| `telemetryBinding.cargoInitialSync` | conveyorDriver.ts `tryInitialSensorSync` | 缺省开启；显式 `false` 关闭。首载确认光电有货且带 task 时补建滞留货，线体走行前不交付；详见 [conveyor 驱动文档](conveyor-mqtt-drive-logic.md) §5.0 |
| `telemetryBinding.cargoAutoDispose` | :209 | 缺省 false；恒 mode:2 且无 hasGoods 的设备勾选后会每帧销毁滞留货（配置陷阱，勿改代码） |
| `metadata.conveyorSurfaceY` | conveyorDriver.ts:1194-1207 | 链面顶高 |

### 编辑态轨迹线（Toolbar「动画」）

- 链路：Toolbar `trajectoryVisible` → `SceneRuntime.syncConveyorTrajectory`（:6902）→ `resolveConveyorTrajectoryContext`（:6957）→ GreasedLine 虚线+箭头（`createConveyorTrajectory` :7000）。
- 位置口径：中心/面高/行程全部来自 `cargo.travel.nodes` 行程节点包围盒（中心、行走轴投影跨度、顶投影+surfaceOffset），与 conveyorDriver 同源——轨迹线高度即货物支撑面高度。
- 行程节点选型（辊道输送线 = `["GD_7","GD_4"]`）：GD_7 辊面提供面高、GD_4 主轨提供行程跨度；**勿用父节点 GD**——其下挡板 GD_3 顶（+0.12m）会抬升轨迹线悬浮，电机 DG 拉偏横向中心；`filterTopLevelMotionNodes` 会让 GD 吞掉 GD_7。
- 注意：`getNodesWorldBounds` 不过滤隐藏/非对称部件（电机、隐藏的克隆源原件、薄实例 host 包围盒），行程节点须选几何干净的对称件。

### MQTT 消费
`task`(:171 数值身份)、`mode`（0 空闲退订 / 2 销货 :210）、`movement_x`(:875-925)、光电字段(:152-153)、`containerCode`(:261,:871)。

**不消费 fetch**。仅经 `findBuiltInSlotLocatorForHostModel`(:790) 解析内置 1×1 站台货格支撑位。

### 动画
仅货物平移，**本体滚筒/链条不驱动**（:102）。每帧 `cargoTravelOffset += direction × forwardSign × speed × dt`（:347-349），其中 speed 优先取实例级 `telemetryBinding.cargoTravelSpeed`、缺省回退模型脚本 `cargo.travel.speed`；`getConveyorCargoPosition`(:1210-1221) = 中心 + surfaceLift + 轴向偏移。

### 时序
无独立节拍器，帧级 deltaSeconds 积分。行程半径 = span/2 − 货箱实测半长，每帧按模板重钳(:1144-1152)。实测半长按生成器输出类型取世界包围盒在行走轴投影；**组合输出的阵列批次网格必须走 `getThinInstanceMeshWorldBounds` 逐实例矩阵测量**——批次几何保留成员原始坐标（单位换算烘在逐实例矩阵内、网格自身世界矩阵不含缩放），走 `getMeshWorldBounds` 的几何×网格世界矩阵路径会按原始单位放大长度（如厘米箱测出 18m），行程半径被压到下限、货物冻结在输送线中心。端点容差 1e-3（:55）。自驱续行在 movement 归 0 后接管(:335-343)。

### 状态机（ConveyorModelTelemetryState, types.ts:320-360）
`cargoCode`（null=无货/等待）、`waitingTask`（等上游交付）、`pendingTask`（新 task 边沿）、`transitedTasks`（已过境）、`platformInboundCargo`（站台钳制）、`platformPlacedCargo`（线首站台放入货未到出口）、`platformOutboundTaskPending`（等待首次出库换号）、`cargoDriveEngaged`、`selfDriveDirection`。迁移：task 边沿→刷出/吸附/订阅(:232-315)；mode=2+双光电空→销毁(:210-226)；交付 settle(:729-809)。**未勾选自动销毁时，mode=2 空机只跳过货物运动，不得跳过新 task 的等待/订阅**；短 task 脉冲随后归零仍保留等待，确保 lift 缺少卸货窗口或工位标注时可由 externalPulls 接管。快照仓库只保留每台设备最新报文，帧间未被消费的非零 task 由专用驱动按 sourceId/deviceType/assetCode 以有界 FIFO 缓存并在下一帧顺序登记；task=0 不产生新任务，普通设备重复任务仍由 lastTask/transitedTasks 防重；起点设备收到 task=0 会重置 lastTask，允许相同占位任务连续刷货，且其它 conveyor 持同占位任务货物不再阻止刷出，预览重置与运行时销毁清空缓存。线首站台放入的货不因已有/后续订阅被立即接走，须先按现有字段/自驱续行规则到达本机流向出口；落座本身不自动启动。`platformOutboundTaskPending` 单独标记线首站台货等待首次有效出库 task：该 task 到达时立即复用同一货物换号，不进入普通 3/10/30 秒复用宽限，也不因上游持有同 task 货而销毁站台实物；旧 task 已有下游订阅时仍先交付旧货。换号不解除出口门控。**新 task 边沿且本机持货**：在机货有下游订阅→先交付；上游已持新 task 货→销毁让位并订阅；否则走滞留箱复用盖号。复用带**宽限**：在机货 task 恰是本机上一条上报 task（`pendingPreviousTask`）且下游探测邻居可接货时，先等下游把在机货接走——提升机双货连续下料时前一件还没被下游接走、同机就报出下一件 task，立即改号会丢失前一件并把后一件卡在提升机上。空 conveyor 下游宽限 3s（`CONVEYOR_HELD_CARGO_REUSE_GRACE_SECONDS`）；**下游 conveyor 仍持货（排队）时宽限 30s**（`CONVEYOR_HELD_CARGO_QUEUE_GRACE_SECONDS`）——多台连排进提升机时，下游来料口被前一件占着，上游不得在等待期间改号丢失队列里的前一件；**下游是提升机来料口时宽限 10s**（`CONVEYOR_LIFT_INFEED_REUSE_GRACE_SECONDS`）——提升机往返多层下料再回来取货常需 4–6s。到期仍未被接走才复用；**任务下发器例外**：实例 `telemetryBinding.cargoTaskPolicy='overwrite'` 时，新 task 直接覆盖同一在机货，跳过旧任务优先交付、3/10/30 秒宽限和上游新货销毁规则，下游任务匹配、占用与出口门控不变。Inspector「数据驱动 → 在机货任务策略」可选择「新任务覆盖在机货」，缺省不写该字段并保持原行为；实时与历史回放共用该语义；**例外：线首站台货已有有效下游订阅但尚未到出口时，出口门控优先于宽限和规则三**，旧货不得销毁或改号，交付后再处理挂起的新 task；无有效订阅时仍按原宽限复用，不禁止站台滞留货由新 task 启动。规则三（上游已持新 task 货→销毁在机货、订阅等传递）的上游探测**排除 lift**（`probeUpstreamHoldsTask`）：lift 推送制不参与 task 仲裁（放货无视 task、task_num_fin_* 仅标注），其持同 task 货多为刚推送给本机的上一托实物之下一托，销毁在机货会丢真实货箱，应走滞留箱复用盖戳。**交付模式开关**：`CONVEYOR_UPSTREAM_ADOPT_ENABLED` 默认 false，无货新 task 边沿一律走**订阅驱动交付**——下游报 task 即向上订阅，持有同 task 货的设备按 `1s/hops` 插值交付，动作连贯，但可能跨多台越级（被提前拽走）。置 true 启用**相邻上游吸附**（`tryAdoptUpstreamInTransitCargo`）：无货新 task 边沿时若直接上游 conveyor 持有同 task 在途货，转移货物身份并把落点定在本机进入端，用短交接插值从货物当前位姿滑入（**不瞬移**；插值中被下一台再吸附时从当前插值位姿接续成连续滑行），并以原持货方为波源发 taken 清下游悬空等待；不挂等待、不发 subscribe，交付限制在相邻机，代价是慢节点会停在机尾等下游 task 边沿。仅 conveyor 持货参与吸附（lift 推送制排除；stacker/RGV/shuttle 在途货由其自身放货流程交付）；**直角相邻排除**（两机行走轴不共线时货物物理上停在中心线交叉拐角而非本机进入端，交回 subscribe 路径走 `perpendicularOffset` 拐角交付）；邻居无同 task 货时回落原 subscribe 等待。吸附落货后以本机为持货方补发 `available`：下游探测点够不到本机（单向探测，如 1006→1007）时，下游只能靠 available 注册上位链路并订阅，否则货会停在本机不再向下交付。

### 交接
- **conveyor→conveyor**：探测邻居(:951-1010) + `available/taken` 下行泛洪、`subscribe/unsubscribe` 上行传递（`dispatchLinkMessage` :459）；越级直达 `runCargoDeliveryRelay`(:687-722)，K 跳仅终点发一次 taken+available，`visited` 防环。接收方**暂时有货不等于订阅失效**：保留 `downstreamLinks` / `externalPulls` 并逐帧重试，不 detach、不覆盖接收方货物；只有订阅者消失或 pending/waiting task 均不匹配才摘除登记。占用等待不设超时。
- **复合辊筒移载**：`subDevices` 将同一 GLB 的主输送与移栽机构注册为独立逻辑设备，各自接收 MQTT 并持有独立 task/货物状态。宿主只走主输送轴，移栽子设备只走自己的单轴；`travel.directionSource='task'` 按下一跳端口定向，`cargo.lift` 仅记录 movement_y 的 home/raised/lowering，不参与走行或交付门控。内部链路显式传递订阅，外部探针落到逻辑移栽节点，级联接力逐跳检查任务路线和目标端口，直角接驳以中心线交叉点作为走行与交付的共同终点。历史场景幂等补建逻辑节点，第二设备号留空提示手填，未填写不驱动，保存后才持久化。详见 `docs/conveyor-mqtt-drive-logic.md` 第 12 节。
- **异步加载拓扑自愈**：正式 Viewer 不等待全场景模型脚本完成即启动预览。帧首仅比较专用候选的模型引用与 ready 状态；模型增删或 ready 变化时，未 ready 候选不参与探测，已就绪 conveyor 的 `travelPlan`（含直角终点）与 `probeNeighbors` 一并重建，但货物、task、订阅登记和交接插值不清空。重建后按当前状态补发一次现有 available/subscribe，接通加载期间已存在的持货与等待；稳定帧不做全场景几何重扫，也不逐帧补发，设备动画不被加载栅栏阻塞。
- **直角相邻交接落点**：`settleCargoTransfer` 通过 `resolvePerpendicularHandoffOffset`（conveyorCargoTravel.ts）求上游/下游两条中心轨迹的 XZ 交叉点；近似直角（|dot|≤0.3）、层高差≤0.5m、交叉点不远离上游中心时，交付落点取交叉点沿下游轴的偏移，而不是下游进入端——货箱先沿线走到拐角交叉点，再沿下游中心轴继续，横向平移瞬间不再脱离下游中心轨迹。
- **走行终点取交叉点**：行程计划首次持货时扫描其它 conveyor 中心线，求落在本机跨度内、对方跨度附近（+0.5m 容差）的直角交叉，缓存为 `perpendicularEndOffsets`（正/负两侧）。走行到该侧时终点钳制到交叉点，货箱停在拐角（而非设备边沿），再由下游沿其中心轴继续；没有直角邻居的一侧保持原行程半径。内部复合关系不混入该外部扫描，单独缓存 `internalHandoffOffsets`，零偏移也有效。
- **复合交叉点路由**：宿主没有任何同 task 的内部/直行下游订阅时，停在内部交叉点等待；直行下游订阅明确后不被内部交叉点截停；内部订阅明确后，货物必须到交叉点才交付，反向交接同样遵守到点门控，不使用 movement_y 代替位置检查。
- **拐角过渡段**：现场直角接驳的交叉点常落在下游几何端面之外（第三方设备/短过渡段填充），允许超出正常行程半径至 `下游端面外过渡段 + 一个货箱轴向长度`。此时 `ConveyorModelTelemetryState.handoffEntryOffset` 记录进入偏移，走行钳制在进入侧放宽到该点，货物从拐角开始沿本机轴连续驶入；一旦进入常规行程范围即清空。平行/非直角/交叉点明显偏离时仍回退原进入端落点。
- **直角交接冻结**：直角交付时置 `entryHandoffPending`，交接插值完成前下游不走行——目标点固定在拐角，货物沿上游轴滑到交叉点后才沿下游轴驱动。否则下游一交付就开始走行，插值目标持续前移，货物会被拉成斜线直接飞向设备终点。
- **交接插值时长固定 1s/hops**：距离/速度折算在短距离交付时可短到 0.1s，逐台传递会表现为瞬跳；固定时长更贴合 task 边沿驱动的链路节奏。`cargoTravelSpeed` 仍影响机内走行，设备间过渡保持 1s/hops。
- **直角链路的订阅补发**：直角相邻时下游探测点可能够不到上游，链路靠 available 泛洪建立；`handleAvailableMessage` 在已处于 `waitingTask` 时，若发现的上一跳（`holderAssetCode`）与已登记链路不同（新上游路径），仍补发一次 subscribe，否则货物已在路上却永远收不到交付。
- **外部持货（rgv/stacker）**：无链路能力，经 `externalPulls` 帧尾 `pullExternalHolderCargo` 代交付(:370-405)，门控 `isRgvCargoReadyForExternalPull` / `isStackerCargoPendingPlatformHandoff`(:386-390)。
- **stacker↔conveyor 站台**：locator 事件驱动不经链路 — `adoptPlatformCargoForStacker`、`acceptPlatformPlacedCargo`。放货落座时本机挂起的等待 task 通常由**匿名货或 task 一致的货物**兑现（盖 waitingTask）。若线首站台已先收到下一出库 task，只有当前报文仍持有该 task（`snapshotTask === waitingTask`）且放入货物属于上一 task（`cargo.task === pendingPreviousTask`）时才兑现，覆盖“新任务先到、旧任务实物后落座”；其它异 task 货物保留身份不盖号，防止启动晚残留等待劫走新货。未兑现的异 task 落座仍退订并清除等待，不预写 `currentTask/lastTask`，本机上报该 task 时形成新 task 边沿走滞留箱复用驶离。**线首站台放入货到本机出口前禁止下游交付**：入口探测到 stacker/RGV 等外部放货设备不属于输送线上游，不得因此清除线首站台标记；只有真实上游 conveyor 或已注册上位链路才取消该标记。`platformPlacedCargo` 同时门控预订阅命中与帧级兜底，抵达出口后清除；首次出库换号只清 `platformOutboundTaskPending`，不提前解除出口门控，不改变落座滞留、普通 conveyor 订阅即交付语义。若线首站台最新快照 `task=0`、仍持有等待首次出库的外部放入货物，且旧任务没有下游订阅，下游首次非零 task 订阅可在 `handleSubscribeMessage` 中驱动同一货物换号、更新 `currentTask/lastTask` 并登记订阅方向自驱；仍须到出口才交付，该规则不适用于普通 conveyor 持货。
- **rgv 列放货**：`acceptRgvColumnPlacedCargo`(:1058)，由 rgvDriver.ts:586-600 发起。

### 扩展点
新 MQTT 字段 → `applyConveyorCargoMotion`(:145) 内 read 系列；新配置键 → specializedModelAssets.ts 读取器 + `ConveyorCargoTravelConfig`（types.ts:494-502）；新交接对象 → `SpecializedTelemetryDriverContext`（types.ts:596-647）加方法经门面接入。

### 变体：虚拟输送线（内置模型包）
针对复杂复合模型承载多个上报设备的拆分场景，编辑器内置「虚拟输送线」：长方形平面（GLB 1×0.05×1 m，单 mesh `VCConveyorBelt`），运行时行为与真实 conveyor 完全一致（conveyorDriver 零改动）。详见 `docs/virtual-conveyor-design.md`。
- **来源与分发**：模板 `public/builtin-model-packages/virtual-conveyor/`（随编辑器分发，打包经 extraResources）；首次放置时 IPC `assets:importBuiltinModelPackage` 自动导入项目 `Assets/Models`；前端入口 `ensureVirtualConveyorAsset`（src/editor/assets/virtualConveyorAsset.ts，模型库卡片与场景拖拽共用）。
- **设备识别**：meta.json `dataDriven.device.devType='conveyor'` + `defaultAssetCode='VirtualConveyor'`（assetCode 含 "conveyor" 命中 `isConveyorModelAsset`）→ 自动解锁 Inspector 绑定区（TelemetryBindingInspector / CargoGeneratorInspector / ModelParametersInspector）。
- **参数**：`length`（x 向长度，默认 2 m）、`width`（z 向宽度，默认 1 m）、`color`（材质色，默认 #8a97a5）；厚度固定 0.05 m。参数化脚本绕底面中心原点缩放 + 乘色（rememberBaseMaterial 快照基线）。
- **与真实 conveyor 的差异**：`cargo.travel.nodes` 留空 → 行程回退整机包围盒（板面即行程区）；支撑面走包围盒顶面兜底（板顶 0.05 m 精确）；无专属滚筒/链条动画（虚拟输送线本无动画节点），仅货物运动。

---

## 独立设备类型：诺力定制 RGV（rgv_nl）

- **识别与隔离**：模型包声明 `devType='rgv_nl'`，由 `rgvNlDriver.ts` 注册到 `rgv_nl` 专用驱动；不是 conveyor 变体，也不复用普通 RGV 状态机。独立 `rgvNlTelemetry` 保存首载、端点和持货状态，独立 `rgvNlCargoMeshes` 保存货物。
- **本体运动**：仅 `载货台主体` 沿模型 Z 轴移动；A/B 端由整机几何、载货台包络及 `aEndInset/bEndInset` 限制。模式 1 首载在 B 端，光电刷货、`movement_x` 非零去 A 端，stacker 取货后返回；模式 2 首载在 A 端，接 stacker 来货后回 B 端，到位且光电消失销货，再回 A 端。行走速度取模型参数 `travelSpeed`。
- **载货面与站台**：货物落 `载货台主体` 下的 `01` 子节点包围盒顶面中心。模型参数“启用内置站台”默认开启；`builtInSlotLayout.parentNodeName` 让货格真实挂载载货台并随动。stacker 只有在正确模式、载货台到位且占用状态允许时才能取放。
- **交接分流**：stacker 使用 `isRgvNlPlatformLocator` 识别站台，运行时门面调用 `RgvNlTelemetryDriver.adoptPlatformCargoForStacker/canAcceptPlatformPlacedCargo/acceptPlatformPlacedCargo`。`isConveyorPlatformLocator` 与 shuttle 的 conveyor 交接保持原义。
- **状态与故障**：首条健康快照决定初始端点；故障帧冻结，stale 仅完成当前端点目标。模式 1 光电明确归零时立即清理残留货物并返回 B 端，未清零前不重复刷货；模式 2 回程途中不提前销货。

---

## 2. RGV 有轨穿梭车

### 参数化配置
| 配置 | 位置 | 语义 |
|---|---|---|
| `telemetryBinding.columnBindings` | telemetryBinding.ts:53 | 协议列号字符串 → 同列 conveyor 实体 ID 数组（可多对多） |
| `telemetryBinding.expectedIntervalMs` | :48（阈值计算 :211-213） | staleAfterMs = ×3 且 ≥2000ms |
| `dataDriven.fixedNodes` | rgvDriver.ts:321-326 | 固定轨道节点，缺失回退正则 `/^A(?:3[7-9]\|4[0-6])/i` |
| `dataDriven.cargo.front/backNodes` | rgvDriver.ts:244-251 | 载货台面节点 |
| `dataDriven.motion.travel.speed` | rgvDriver.ts:154-155 | 默认 0.8 m/s（types.ts:102） |

### MQTT 消费
`front_y/back_y` 当前列(:107-108)、`go_column` 目标列（非 0 优先，:116,:131）、`front/back_command`（0 待机/1 取货/2 放货/3 取货准备，:369）、`front/back_movement_z` 滚筒起停转、`front/back_task`、`front_containerCode`(:372)、`faulted/errorCode`(:380)。RGV 无字段归一化（`normalizeDeviceCompatibleFields` 仅 stacker/conveyor/lift，deviceTelemetry.ts:506-545）。

**不消费 fetch**。

### 动画
车体行走 `applyRgvTravelMotion`(:101-173)：`moveVectorTowards` 按 speed×Δt 逼近目标(:158)，轨道约束 `constrainRgvTravelPosition`(:254-268)；行走节点按基线写回(:305-307)。货箱交接插值 `advanceRgvTransfer`(:545)，时长 1.5s（`RGV_CARGO_TRANSFER_SECONDS`，types.ts:104），`updateRgvCargoPose` 每帧 Lerp/Slerp(:616-643)。无载货台升降动画——工位锚点取台面包围盒顶面 y(:650-674)。

### 时序
go_column/列号边沿锁行走目标(:135-146) → 滑向目标列 → movement_z 起转=到位 → 取货：command 1/3 `beginRgvFetchTransfer` 侧缘刷出(:445) → 插值上车 → command 归 0 `completeRgvFetch`(:558)；放货：command 2 `beginRgvPlaceTransfer`(:487) → 起转边沿即交付(:398-402) → 停转边沿兜底(:410-414)。

### 状态机（RgvModelTelemetryState, types.ts:373-401）
`frontCargoKey`、`frontCargoOnBoard`、`frontTransferProgress`、`frontLastCommand/frontLastMovementZ`（边沿基线）。迁移全在 `applyRgvForkCargoMotion` 边沿块(:362-433)；faulted 冻结(:380)。

### 交接（同列多台仲裁：推送交付而非订阅传播）
- 同列取全部候选 `resolveRgvColumnCandidates`(:738)；偏好选择 `selectRgvColumnCandidateByPreference`(:782)：place 匹配 conveyor `pendingTask/waitingTask` 且无货，fetch 匹配持货 task。
- 交付链：`tryDeliverRgvPlaceCargo`(:586) → 门面 `deliverRgvCargoToConveyorColumn`(SpecializedTelemetryRuntime.ts:463-483) → conveyor 预检+settle+广播入链。放货在起转边沿即推送，不等订阅传播。
- pull 门控：conveyor 订阅波触达非 conveyor 邻居时登记 `externalPulls`（conveyorDriver.ts:503-510），RGV 持货须 `command==2 且 travelTargetPosition===null`（rgvDriver.ts:606-609）才被拉取。
- 坐标：conveyor 对齐取载货面中心 `resolveCargoDeckCenterWorld`（conveyorDriver.ts:988）；交接侧缘 `getRgvTransferEdgePose` 沿局部 X 偏移整台面宽(:680)。

### 扩展点
新 MQTT 字段 → `applyRgvTravelMotion`/`applyRgvForkCargoMotion` + 状态结构；新 dataDriven 配置 → `readRgvDataDrivenNumber`/`readRgvCargoNodeNames`(:968/:244)；新仲裁策略 → `resolveRgvColumnCandidates` + 门面；列绑定编辑 UI → TelemetryBindingInspector.tsx:211-234。

---

## 3. 堆垛机 stacker

### 参数化配置
| 配置 | 位置 | 语义 |
|---|---|---|
| Inspector `travelSpeed/liftSpeed/forkSpeed` | stackerDriver.ts `readStackerInspectorSpeed` | 读 modelAsset.parameterValues；显式设置后优先级最高，不被 RPM 覆盖，行走/升降也不再叠加自适应追赶 |
| `dataDriven.motion.{travel,lift,fork}.speed` | 同上 `readSpeed` | 未设置 Inspector 且 RPM 缺失时回退 |
| 常量默认 0.8 / 0.3 / 0.25 m/s | types.ts:15-17 | 最终回退 |
| MQTT `rpm_*` × `rpmToMetersPerSecond` | 同上 `readSpeed` | 仅在未设置对应 Inspector 速度时参与，取 RPM 绝对值换算（默认系数 0.01） |
| Locator `rowNumber/startColumn/startLayer/columns/layers/columnReversed/cellSteps/cellSize` | SceneRuntime.ts:555-584 | 巷道/列/层网格不在 stacker 配置，在绑定货格 |
| `travelConstraint` / `liftConstraint` + `dataDriven.motion.lift.limits` | :1386-1401,:1418-1420 | 行走/升降行程钳制 |
| `dataDriven.motion.*.nodes` / `fixedNodes` / `fallbackPattern` | :1561,:1549,:1504 | 轴节点映射；兜底硬编码 huocha2.10(一段叉)/huocha.9(二段叉)(:1489-1491) |
| `telemetryBinding.stackerCargoGapY` | telemetryBinding.ts:71,262，读于 :1030 | 货叉瞄准基点相对货格支撑位的竖直偏移 -1~1：只计入升降目标（:420），叉顶面定位到支撑位+间隙（插入货物底部货槽）；货物落位保持支撑位不变 |

### MQTT 消费
- `front_x/front_y/front_z` = 列/层/排当前库位(:140-147，全 0=空闲)；`to_x/to_y/to_z` = 目标库位(:167)，仅决定行走/升降终点。
- `front/back_command`：1 取货中 / 2 取货完成 / 3,4 放货中 / 5 放货完成 / 8 急停(faulted)。
- `front/back_movement_z`：1/3 伸、2/4 收(:522,:681)；`front/back_rpm_z` 叉速。
- **mode==4 时 command 不可靠**：改用 `front_signalBits` 第 17 位（2^17=131072，types.ts:27）前一帧样本锁存取/放(:204-220)。
- `${side}_task`（全局货物身份）、`${side}_containerCode`(:1120)。

### fetch 响应（唯二消费 fetch 的设备之一）
放货完成 `keepCargoForFetchRowSync` 保留 MQTT 货箱 → `handleFetchRowSync(row)` 按配置发起单排 GET/POST 请求 → 响应应用后 `clearSuppressedCells` 并销毁保留货，避免网络延迟空窗。取/放期间 `suppressFetchCell` 抑制该格口 fetch 渲染(stackerDriver.ts:790)。

**内置货格留存**：目标 locator 勾选 `retainCargo` 时，放货完成不再走保留货清算/销毁，而是把货物移入共享留存表 `slotRetainedCargoMeshes`（key=货格实体+列+层），强制停在格口支撑位；fetch 格口额外调用 `retainFetchCellForLocator` 建立**持久抑制**并照常单排同步刷新同排其它格口。堆垛机再次取同格时 `beginStackerFetch` 按 `front_x/front_y` 先查留存表，命中则接管同一货物实例并释放持久抑制（瞬态抑制仍由取货流程建立）。前后叉各自用入场锁定的 `front/backCargoPlaceTarget` 归属，目标字段变化或相位退出不影响留存格口。

### 动画
每帧 `applyToModel`(:80)。行走/升降/叉伸缩均为**速度插值**（非直接定位）：`moveVectorTowards`(:449)、`moveNumberTowards`(:543)；例外：首帧吸附 `snapStackerToTargetOffsets`(:295)、catch-up 强制收尾。货叉总偏移 50/50 拆一/二段(`splitForkOffset` :636)。货物绑定叉尖时每帧锚定二段叉顶面中心（:1007）；`stackerCargoGapY` 只计入升降瞄准基点（:420），叉顶面定位到支撑位+间隙（插入货物底部货槽），货格落位保持支撑位（:1033，与货架/站台自身渲染同源）。取货绑定时锁存「持货位 − 叉面锚点」偏移、放货携带固定挂槽偏移 −gapY（`bindStackerCargo`/`beginStackerPlaceWithCargo`）：货叉插入货槽不推动货物，绑定/落货全程零跳变。**本体移动与伸叉互斥**(:493-522)。世界偏移经 `offsetNodesFromBaselineByWorldOffsets` 转父级本地(:1601)。

### 时序（取/放节拍）
command 1 + movement 伸叉开始帧 → 当前格刷货 `beginStackerFetch`(:763) → 叉到目标行程（余量 2cm :753-759）→ `bindStackerCargo`(:832) → command 相位离开 `completeStackerFetch`(:944) → 运载 → command 3/4 伸叉到位 → 解绑落入箱位 `unbindStackerCargo`(:866) → 收叉（收叉期叉未到位则每帧幂等重试 :725-727）→ 相位退出 `completeStackerPlace`(:950)。模拟器节拍：8s 周期（StackerTelemetrySimulator.ts:251，节拍函数 :273-287）。

### 状态机
每侧货叉独立：`frontCargoKey`(无货) → 刷货滞留格 → `frontCargoBoundToFork=true`(随叉) → 解绑 `holdPosition`(箱位)。辅助态：`forkCatchUp`（库位跳变强制收尾，收叉前冻结平移/升降，:109-116,:280-289）、`frontSignalAction/Extended`(mode4 锁存)、`mismatch`（库位失配禁伸叉 :134-156）、`frontCargoPendingPlatformLocatorId`(mode4 延后站台交接)。全量字段见 `StackerModelTelemetryState`（types.ts:202-275）。

### 交接
- **conveyor→stacker**：取货格为 conveyor 内置站台货格时 `adoptConveyorPlatformCargo`(:781) → 门面 → conveyorDriver `adoptPlatformCargoForStacker`(:978)，无视 task 接管并广播 taken。
- **stacker→conveyor**：放货解绑 `placeCargoIntoConveyorPlatform`(:910/:968)，预检 `canAcceptPlatformPlacedCargo`（conveyorDriver.ts:999）；mode4 延后到收叉停止边沿(:736)。
- **全局按 task**：`adoptGlobalCargoByTask`(:1121) 扫全部货物表跨设备接管；conveyor 拉货受 `isStackerCargoPendingPlatformHandoff` 门控（conveyorDriver.ts:390）。
- 库位键 `JSON.stringify([frontX,frontY,frontZ])`(:147)；排-列-层经 `resolveLocatorBoxIndex`（stackerStorageLocation.ts:45）换算，支撑位=格底面中心世界坐标(:139)，与叉锚点对齐保证交接无跳变。

### 扩展点
新 MQTT 字段无需改解析层（e/p/v 通用），在 `applyToModel`(:80) 增消费点；新动作时序改 `applyStackerForkCargoMotion`(:671) 与 `completeStackerCargoOnPhaseExit`(:921)；新交接对象在 `SpecializedTelemetryDriverContext`（types.ts:596-647）加方法。

---

## 4. 多穿小车 shuttle

堆垛机的水平裁剪版：仅 Z 轴水平走行（无升降，**层变化直接闪现对齐目标格层高位**），货叉沿模型 X 轴伸缩。**两段式货叉按比例联动**：一段（`stage1Nodes`）行程为总行程一半、二段（`stage2Nodes`）为全行程，同步启动同步到位（二段速度 = 一段 2 倍）。**环抱式载货**（非托起）：夹抱臂从货物前后两侧夹取，货箱几何中心锚定二段叉几何中心（水平），货物底面贴合**载货平面**（`cargoDeckNodes` 包围盒顶面）——载货平面即整车 Y 层对齐基准，与货格支撑位持平，夹取/收回全程货物高度不变。**库位匹配双路**：先按 Locator `deviceAssetCode` ↔ 小车 assetCode（设备绑定），未命中回退 Locator `aisleCode` ↔ 模型参数 `aisleCode`（巷道匹配）。

### 参数化配置
| 配置 | 位置 | 语义 |
|---|---|---|
| 模型参数 `aisleCode` | 模型包 modelParameters / parameterValues | 巷道编号：设备绑定货格未命中时的回退匹配；空值不参与巷道匹配（一次性告警） |
| Inspector `travelSpeed/forkSpeed` | parameterValues，shuttleDriver `readShuttleInspectorSpeed` | 速度覆盖，优先级最高（forkSpeed 为二段速度，一段减半） |
| `dataDriven.motion.travel.speed` | 模型包脚本 | 走行速度缺省，常量兜底 1.0 m/s；**驶入/驶出换层站台（x=-1）限速到 `SHUTTLE_PLATFORM_TRAVEL_SPEED_METERS_PER_SECOND`=0.5 m/s**（普通走线不受影响） |
| Inspector `shuttleDeckTravelSpeed` | telemetryBinding（数据驱动绑定，非模型包） | 驶入/驶出提升机载货台（x=-2 进梯、到层出梯）的走行限速；缺省 0.5 m/s，作用范围不含换层站台等待走行 |
| `dataDriven.motion.fork.speed` | 模型包脚本 | 伸叉速度缺省 0.25 m/s |
| `dataDriven.motion.fork.stage1Nodes` | 模型包脚本 | 一段叉节点（对象004/对象003），行程减半联动 |
| `dataDriven.motion.fork.stage2Nodes` / `fallbackPattern` | 模型包脚本 | 二段叉节点（对象001/cha1/cha2/huocha1），货箱水平锚点 / 兜底正则 |
| `dataDriven.motion.cargoDeckNodes` | 模型包脚本 | 载货平面节点（对象020/021/022）：环抱收回后承载货物底面的台面板件，其包围盒顶面为货物竖直基准与 Y 层对齐基准；未声明回退二段叉顶面（托起式） |
| `dataDriven.fixedNodes` | 模型包脚本（可选） | 固定轨道节点；缺省整车行走、无轨道约束 |
| Locator `deviceAssetCode` 或 `aisleCode` + `rowNumber/startColumn/startLayer/columns/layers/columnReversed` | SceneRuntime 设备/巷道索引 | 货格网格 |

### MQTT 消费
Status 单字段状态机，无 command/movement/mode 体系。
- `x/y` = 当前列/层。`x` 为负时进入**换层站台语义**（优先级高于 `to_x/to_y`，见下节）；`x>=0` 或缺失时 `x` 仅诊断日志，`y` 额外参与**跨层门控**：`y≥1` 且 `to_y≥1` 且两者不等时说明任务需先换层（PLC 随后会走 x=-1/-2 流程），本帧按无目标处理（保持当前位置），避免先闪到目标层再闪回；出梯后 `y == to_y` 自然恢复执行。
- `to_x/to_y/to_z` = **当前动作阶段的目标货格**列/层/排（装货时=取货格，卸货时=放货格）；三者全 0、或目标字段整体缺失 = 无目标：保持上一帧走行/高度姿态，不把 Y 偏移回零弹回模型初始位置（典型 Status=2/4 完结帧）。
- `to_Depth` = 目标货格的**库位排深**：2→浅库位（Locator `storageDepth='near'`）、8→深库位（`'far'`），与排号联合定位（同排近/远两个货格靠深度区分）；**0→无排深接驳位**（输送线内置货格等，不按排深过滤，若同排浅/深同时命中则按唯一匹配失败冻结）；非 0/2/8 的值、或 `to_z` 缺失时一次性告警并冻结本次目标。
- `Status`：0 空闲待机 / 1 取货中（货：货格→小车）/ 2 取货完成 / 3 卸货中（货：小车→货格）/ 4 卸货完成 / 5 移动中 / 6 移动完成 / 10 急停 / 11 未知。**2/4/6 的 _finish 事件不保证送达，不能作为门控**：动作完结由驱动自身的伸叉/收叉动画决定；Status 离开 1/3 的边沿做兜底收尾，但 conveyor 站台待交接货仍须等货叉实际归零，不能提前出车。10 急停冻结走行与货叉并提示，恢复其他状态后继续原动作。
- `task`、`containerCode`：货物身份（全局 task 接管用，缺失则匿名自建）。

### 换层站台（x 负值语义）

换层站台是绑定在货架上的特殊 locator（`builtInBinding.kind='layerChangePlatform'`），由货架模型包声明 `layerChangePlatformBinding`（开关参数 `enableLayerChangePlatform`）自动生成，实体名「换层站台」，固定 1 列、排固定 1，置于暂存台头部、进深居中在两侧货架之间的过道正中；起始列缺省 -1（Inspector 可改，允许负值），巷道/设备绑定与普通货格同规则（`aisleCode` 或 `deviceAssetCode`）。尺寸全部跟随模型参数（参数变更即重派生）：长度 = `layerChangePlatformLength`（远端始终锚定轨道尽头轨道003.maxX，向货架方向延伸）、宽度 = `aisleWidth`、层高 = `slotHeight`、层数 = `slotCountHeight`。

- `x=-1`：目标格 = 换层站台（层取 `y` 字段，非 `to_y`）。**x=-1 即触发走行**（不要求 Status=5），到位后停车等待换层提升机取车。走行对齐：**车体包围盒底部中点 ↔ 站台底部中点**（普通货格是叉收回位中心对货格支撑位），且朝轨道尽头一侧的车体端面不得越过站台轨道边界（layout `trackEndX`），车长于站台时向货架侧让位。
- `x=-2`：驶入/在换层提升机载货台上——目标水平位置改为该 hclift 的载货台中心 `deckCenter`（车体中心对齐，跳过站台轨道尽头钳制），到位后停稳；**Y 随载货台实时台面高度**（小车载货台面与提升机台面齐平，见动画节；无 hclift 数据时保持进梯前层 `lastHcliftLayer`，不直接闪到 `to_y` 目标层）。`x=-1/-2` 进出提升机过程中设备可能把 `y` 上报为 0（层未知），**统一优先保持最近有效层**，y 恢复有效后再切到新层；另有过渡帧 `x=255, y=0`（列未知）同样按载货台过渡处理，避免按 `to_y` 目标层闪现。x=-1/-2/过渡帧期间每帧向共享状态发布上台占位（进入中 entering / 停稳 loaded），离开时清除，供 hclift 升降门控。
- **提前升降闪烁兜底**：进梯（x=-2 驶向载货台）或出梯途中，正常动画照常播放，只有提升机**真正开始升降**时——hclift `work_state=5`（移动中）或发布的台面支撑高度本帧发生变化（兼容无 work_state 的旧模型）——才立即闪烁到目标端：进梯闪到载货台中心并随台升降；出梯闪到目标层站台并锁定该层站台高度（`hcliftExitFlashOutY`），不再跟随移动中的台面被拖走。进梯闪烁仅在车已真正驶离站台后生效（`hcliftEntryStartPosition` 判定），work_state 门控未放行时不抢跑；**ws=2/5/6（取完/载车移动/移动完）例外**——协议已表明提升机载着本车，直接把小车刷到载货台中心（启动首帧即载车、或丢帧错过 ws=1 时的补位追平），不受 ws=1 门控限制；**出梯同样只在动画真正起步后生效**（`hcliftExitStartPosition` 判定，需 ws=3 放行并已驶离载货台中心）——ws=5 但尚未 ws=3 时保持等待、不提前闪出；出梯锁定保持到目标不再是出梯格。**`arrived=false` 本身不触发闪烁**（未到位不等于在动），避免正常进梯动画被提前掐断。
- **到层自动出梯（协议无出梯信号，驱动侧合成）**：本车占位 `loaded` 期间观察到提升机从「未到位」到「到位」（`arrived` false→true，证明载车移动过，排除驶入静止提升机误触发）后，不等遥测翻 `x=-1`，直接把走行目标从载货台中心切到**目标层站台格**（对齐/轨道尽头钳制同 x=-1，Y 继续贴台面——到层时台面与站台面同高，水平驶出无台阶），即使 Status=0 也走行。触发时置闩锁 `hcliftExitDoneKey`（hclift 键+目标层，同轮不重复出梯）、释放载货台占位（出梯中提升机保持冻结）、`lastHcliftLayer` 改写为目标层——随后真实 `x=-1, y=0` 帧按目标层解析站台格，与合成动画落点一致不跳变。`x` 回到正常列（≥0 新任务）时闩锁复位；hclift 目标层变化天然使闩锁失效。
- `x>=0` 或 `x` 缺失：走正常 `to_x/to_y/to_z/to_Depth` 任务目标解析。
- `y` 缺失/非法或货架未生成换层站台：一次性告警并冻结（同目标位失配语义）。
- 站台目标下 `Status=1/3`（取/卸）被抑制：不伸叉，一次性告警「换层站台不支持装卸货」。
- 站台 locator **不进入通用巷道/设备目标索引**：起始列可被编辑为 0，与同排输送线接驳货格逻辑坐标重叠，参与唯一匹配会互相抢占；站台仅由 `findLayerChangePlatformLocator` 单独解析。运行时不消费 `to_z/to_Depth`（排固定 1，无排深）。

### fetch 响应
与堆垛机一致：放货完成保留 MQTT 货箱 → `handleFetchRowSync(row)` 单排同步 → 清抑制并销毁保留货；取/放期间 `suppressFetchCellForLocator` 抑制该格口 fetch 渲染。放货排号取目标货格的 fetch 排号（`suppressFetchCellForLocator` / `resolveFetchDriveRowForLocator`）。

**内置货格留存**：目标 locator 勾选 `retainCargo` 时，放货完成把货物移入 `slotRetainedCargoMeshes` 并停在格口支撑位（fetch 格口同时建立持久抑制 + 单排刷新，不进入 `keepCargoForFetchRowSync` 清算）。再次取同格时 `beginShuttleFetch` 在 conveyor 站台/task 全局接管之前按格口查留存表，命中即接管同一货物实例并释放持久抑制；随后照常建立瞬态抑制，避免重放闪出旧 fetch 记录。落货格口用入场锁定的 `cargoPlaceTarget`，状态退出或目标字段变化仍按该格留存。

### 动画
每帧 `applyToModel`（shuttleDriver）。走行为**速度插值**（`moveVectorTowards`），**Status=5 期间**（或换层站台目标且 x=-1）向目标格支撑位推进，首帧吸附；Y 不走动画，有目标格时每帧直接闪现对齐目标格层高位——**统一以载货基准面定位**（`cargoDeckNodes` 包围盒顶面，未声明时回退二段叉顶面）；**换层站台/提升机载货台同口径**：载货台面与台面支撑位齐平（车体包围盒底面相应沉到台面以下，不再作为对齐基准）。**无轨道约束**（整车行走，除非 dataDriven.fixedNodes 声明轨道）。货叉目标行程 = 叉心对准货格支撑位（方向由货格几何相对叉心的 X 投影符号决定），不按叉长钳位、允许悬空，无货格几何时回退叉节点实测全行程（测不出则不伸叉）。**走行与伸叉互斥**：Status=5 期间叉强制收回原点；Status=1/3 若尚未对准目标格（典型：出梯后 PLC 立即报取货中，虚拟车还停在站台）会先补走行到目标格（到位余量 2cm）再伸叉；目标位失配/非法 to_Depth 冻结走行与伸叉。库位跳变触发 catch-up（4 倍速收叉，收完前冻结走行）。

### 时序（取/放节拍）
Status=1：车体停驻 → 目标格刷货/接管（含 conveyor 站台接管）→ 两段叉同步伸出 → 伸满绑定（货水平锚定二段叉几何中心、底面贴载货平面顶面，随叉收回）→ 自动收叉完结。Status=5：运载（层变化闪现）。Status=3：无货先补建并绑定 → 两段叉伸出 → 伸满解绑落目标格支撑位（conveyor 站台只登记待交接，货物仍由 shuttle 持有并保持静止）→ **货叉实际归零后才交付 conveyor**。动作完结只依赖驱动自身的动画归零，不等待 2/4/6 的 _finish 帧；Status 离开 1/3 或目标跳变 catch-up 时继续收叉并完成兜底收尾，均不得绕过站台货的收叉归零门控。故障或 Status=10 急停冻结。

### 状态机（ShuttleModelTelemetryState, types.ts）
单叉单货：`cargoKey`(无货) → 刷货滞留格 → `cargoBoundToFork=true`(随叉) → 解绑 `holdPosition`(箱位)。辅助态：`lastStatus`（相位边沿）、`forkPhase`（idle/extending/retracting 内部节拍，替代旧 movement 字段）、`statusActionDone`（相位完结闩锁：同相位不重复刷货/伸叉，Status 变化复位）、`forkCatchUp`、`cargoFetchRow`（放货排号锁定）、`cargoPendingPlatformLocatorId`（站台货已落座、待货叉归零后交接；期间禁止 externalPull/全局 task 接管）、`cargoBaseHomeY`（Y 闪现基准：载货平面顶面无偏移世界高度，未声明 cargoDeckNodes 时为二段叉顶面）、`hcliftExitFlashOutY`（出梯提前升降时锁定的站台层高）、`hcliftEntryStartPosition`（进梯相位起点，判定是否已真正驶离站台）、`hcliftExitStartPosition`（出梯相位起点，判定出梯动画是否已真正起步）、`hcliftDeckSupportYKey/hcliftDeckSupportY`（上一帧台面支撑高度，判定台面是否真的开始升降）。`forkOffset` 为二段总行程偏移，一段偏移 = forkOffset/2 派生，不单列状态。

### 交接
- **conveyor→shuttle**：取货格为 conveyor 内置站台货格时 `adoptConveyorPlatformCargo`（门面共用，assetCode 参数通用）。
- **shuttle→conveyor**：伸满解绑后先登记 `cargoPendingPlatformLocatorId`，货物留在 `shuttleCargoMeshes` 并静止于支撑位；货叉实际归零才调用 `placeShuttleCargoIntoConveyorPlatform`（detach 来源为 shuttleCargoMeshes）。若仅因 conveyor 站台已有货而拒收，保留同一货物与待交接状态，由帧末完成路径逐帧重试，站台释放后再交接；非 conveyor、宿主消失或站台偏移不可解析等失败仍走原销毁回退。收叉前 conveyor 不会持有该货，externalPull 与全局 task 接管也必须跳过。
- **全局按 task**：`adoptGlobalCargoByTask` 扫五张货物表；conveyor externalPulls 可拉 shuttle 持货，但 shuttle 待收叉站台货、stacker mode4 待交接货均受门控，lift 货则必须满足到位/onBoard/非交接中的就绪条件。
- 库位键与支撑位公式同 stacker（stackerStorageLocation.ts 复用）。

### 扩展点
新 MQTT 字段在 `applyToModel` 增消费点（e/p/v 通用解析层不动）；Status 节拍改 `applyShuttleStatusPhase`；fork 节点分组/行程与载货平面经模型包 dataDriven（`stage1Nodes`/`stage2Nodes`/`cargoDeckNodes`）调整，无需改驱动代码。

---

## 5. 货架 shelf

### 参数化配置（模型脚本 `shelf.model.ts`）
| 配置 | 位置 | 默认 |
|---|---|---|
| `layerCount` / `columnCount` | :30/:33 | 1 / 1（上限 20/100，:186-187） |
| `cellWidth` / `cellHeight` / `cellDepth` | :36/:39/:42 | 0.801 / 4.525 / 1.183 m |
| `supportLegHeight` | :45 | 0.904 m |
| `doubleDeepEnabled` / `deepSlotGap` | :52/:55 | false / 0.2（双排深位） |
| `enableBuiltInSlots` | :58 | false，开启后派生内置货格 |
| `slotColumnRatio` | :61 | 1（1..8），1 个实物货格列向分裂的逻辑列数：逻辑列数 = columnCount × ratio、逻辑格宽 = cellWidth / ratio，物理结构不变；`to_x` 按连续逻辑列号寻址 |
| `bodyColor` / `beamColor` | — | 本体/横梁颜色 |

货格 LocatorComponent（components.ts:62-84）：`length/width/height`、`columns/layers`、`startColumn/startLayer`、`columnReversed`、`columnGap/layerGap`、`deviceAssetCode`（绑堆垛机）、`rowNumber`（排号）、`storageDepth:'near'|'far'`、`fetchDrive:{enabled, cargoGeneratorId}`、`retainCargo`（内置货格留存开关，仅 builtInBinding 普通货格生效）。内置绑定声明 `builtInSlotBinding`（shelf.model.ts:141-156，`dimensionMapping` 派生维度，`columnSplitParam` 声明列向分裂比例参数）。

**共享实例策略**：带脚本的 shelf 走 **owned-container 独占**（`resolveModelAssetSharedInstancingPolicy`，SharedModelAssetCache.ts:275-284）；仅无脚本纯静态模型才 shared-instance。

### 数据源
**不消费 MQTT**。泊位货物状态全部来自 HTTP fetch；MQTT 仅驱动 stacker，stacker 的 `front_x/front_y/front_z` 经 `findLocatorByDevice`（SceneRuntime.ts:4365）按 `deviceAssetCode + rowNumber + 列/层范围` 命中货格。

### fetch 响应驱动
- 记录格式 `FetchContainerRecord`（LocatorFetchRuntime.ts:21-33）：`containerCode/containerType/isEmpty/row/column/layer/tier/stackingRow/stackingColumn/stackingLayer`。
- `applyRecords`(:89-135)：按 `rowNumber` 过滤 + `!isEmpty` + 排除抑制格口；`matchRule`(:138-151) 按 `attributeName`（空则比 `containerType`）匹配 `ModelGeneratorRule` → 目标模板，缺省 `defaultTarget`，无生成器回退内置 cube。
- 映射：`column/layer` → `getLocatorBoxWorldMatrix`（SceneRuntime.ts:4457）→ 格口底面中心世界矩阵；越界跳过(:342-360)。
- 渲染：按 `targetSignature` 分组合批（`syncBatches` :161-188），逐 mesh 抽顶点烘焙（`createBatch` :191-250），`thinInstanceSetBuffer` 全量重建(:299-325)。

### 动画与时序
货架本体无动画（脚本 onUpdate 仅参数变化时重应用）。fetch 货物显隐为**瞬时**更新 thinInstance buffer，无过渡；数据未变时按 `targetSignature` 命中已有批次只重写矩阵，不重建 mesh、不闪烁。时序 = 预览开始一次全量 + stacker 放货单排同步 + 按 `syncIntervalSeconds` 的定时全量（秒，默认 60、最小 10，`0` 关闭）。

### 状态机
格口态 = fetch 渲染（record 有/无） ∪ `suppressedCellKeys`（LocatorFetchRuntime.ts，stacker 取放期间瞬态抑制） ∪ `retainedCellKeys`（内置货格留存货物的持久抑制，取货前不渲染、同步后不解除） ∪ `fetchKeptCargoByRow` 保留货（SceneRuntime.ts）。无"锁定"态。

### 交接（与 stacker 联动）
取货：command 1 + movement 1/3 伸叉瞬间 `beginStackerFetch`（stackerDriver.ts:763）刷货并 `suppressFetchCellForLocator`(:790)。放货：command 3/4 锁 `frontCargoFetchRow`(:702-709) → 解绑落箱位 → `completeStackerPlace` → 保留货 → 单排 fetch 拉回 → 解除抑制 → 销毁保留货。

**格口抑制的解除有两条路径**（抑制集合无 TTL，仅在运行预览期有效）：
1. **单排同步全清**：放货完成的单排同步响应应用后 `clearSuppressedCells()`（SceneRuntime.ts:1386），整批抑制一次性解除。
2. **数据确认逐格解除**：任何 fetch 响应应用时，若某抑制格口在本排最新 records 中无记录，说明服务端已确认该格为空、设备交接完成，该格抑制自动解除（`LocatorFetchRuntime.applyRecords` 的 `releaseAbsentSuppressedCells`）。取货不留存排号、不触发单排同步，其抑制靠这条路径解除，否则该格会永久屏蔽后续入库的新货。**该排仍存在待清算保留货箱（`fetchKeptCargoByRow` 非空）时禁用路径 2**——此刻服务端尚未确认放货结果，"本排无该格记录"不可信，解除会与保留货箱双显。抑制集合变化触发的重放（`suppressCell` / `clearSuppressedCells`）恒不解除，沿用旧数据重画。

### 扩展点
新 fetch 字段 → 加 `FetchContainerRecord`，`matchRule` 的 `attributeName` 可直接引用新字段配规则，无需改匹配代码；新泊位渲染 → `LocatorFetchRuntime.syncBatches/createBatch` + `SceneRuntime.handleFetchDriveEvent/handleFetchRowSync`；新维度映射 → `builtInSlotBinding` 声明。

---

## 6. 物料提升机 lift

RGV 的垂直版：RGV 水平绑定「列」（columnBindings），lift 垂直（Y 轴）绑定「层」，分**来料层绑定**（incomingLayerBindings，取货上台）与**送料层绑定**（outgoingLayerBindings，放货下台）。**双工位载货**：载物台按物理运行轨迹分前（step1，来料侧）后（step2，送料侧）两个区域，可同时载两箱，在台上排队（先收的进 step2 后端，后收的进 step1 前端），送料端 step2 先出、step1 平移到后端再出；货物随载货台升降。

### 参数化配置
| 配置 | 位置 | 语义 |
|---|---|---|
| `telemetryBinding.incomingLayerBindings` | telemetryBinding.ts | 来料层号(正整数字符串) → conveyor 实体 ID 数组（同层可绑多台） |
| `telemetryBinding.outgoingLayerBindings` | telemetryBinding.ts | 送料层号 → conveyor 实体 ID 数组 |
| Inspector `liftSpeed` 参数 | modelAsset.parameterValues | 载货台升降速度，优先级最高（同 stacker `readStackerInspectorSpeed` 链路） |
| `dataDriven.motion.lift.speed` | 模型包脚本 | 速度缺省值 0.3 m/s，最终回退 types.ts `LIFT_DEFAULT_LIFT_SPEED_METERS_PER_SECOND` |
| `dataDriven.motion.lift.nodes` | 模型包脚本 | 载货台随动节点名（全量升降件）；查找兼容参数化 ThinInstance 克隆（`metadata.motionSourceNodeName`） |
| `dataDriven.motion.lift.travelAxis` | 模型包脚本 | 可选：覆盖载物台货物轨迹轴（'x'/'z' 或向量），缺省按层绑定自动推断（来料支撑点→送料支撑点水平方向） |
| `dataDriven.cargo.nodes` | 模型包脚本 | 载货面节点名（滚筒组）：货物锚点与层对齐口径，缺省回退 motion.lift.nodes 全集（同 RGV cargo.frontNodes 的 motion/cargo 分离） |

升降行程不配 limits：完全由模型物理尺寸约束（整机静态框架 × 载货台随动件基线投影交集，同 stacker `clampStackerLiftOffset` 去掉配置侧后的语义）；约束不可用时保持 [0, +∞)。

工位锚点：载货面节点包围盒顶面中心沿轨迹轴四分——step1（前端/来料侧）= 中心 −axis×span/4，step2（后端/送料侧）= 中心 +axis×span/4；轨迹轴从来料层与送料层各取首个可解析 conveyor 支撑点的水平差向量推断，按两张绑定表的实体集签名缓存，绑定变化自动失效。载货面之外的随动件（立柱/护罩等）不进锚点包围盒。

### MQTT 消费
- `work_state`：工作状态（0 空闲待机；1 取货中；2 取货完成；3 卸货中；5 卸货完成；6 移动中；7 移动完成；10 急停；11 未知）。**字段缺失时整条状态机不启用**，回落旧「目标键边沿 + 到位自动交接」兼容路径。
- `reference_upper_step`：1=来料侧（选 incomingLayerBindings），2=送料侧（选 outgoingLayerBindings）；其它值忽略。用于确定 `level_upper` 指来料端还是送料端。
- `level_upper`：该侧目标层号（正整数），与绑定表键匹配；**不在绑定表内时不响应、不移动**，一次性 log 提示。
- `task_num_fin_first_up` / `task_num_fin_second_up`：step1/step2 工位当前任务号（与输送线 task 无必然联系），双用途：非零值给对应工位货物标注 `cargo.task`；兼作 **PLC 侧「工位有货」真值对账**——工位有货且曾见过非零标注、当前标注归零（PLC 已卸出）时触发强制补交付（见时序节）。同一非零 task 同时只能归属一个工位货物：另一工位已持有该 task 时，当前工位不重复标注也不登记有货见证，避免 PLC 标注先于孪生交接时把尚未出机的旧货改成新货 task。字段缺失或归零均不清除既有货物身份，归零仅由对账路径读取原始快照；货物交付后由接收方继续携带原 task，避免匿名货永久占用出料输送线。
- `reference_upper_step/level_upper` 两字段经 `normalizeLiftCompatibleFields`（deviceTelemetry.ts）原地 `Math.trunc` 归一为整数。
- **`movement_y` 不存在于协议**：载货台运动完全由目标层驱动，脚本 `motion.lift` 仅保留 speed/nodes/travelAxis 供驱动读取。
- **lift 放货无视 task 匹配**：lift 的 task 号与输送线无关，送料层交付只要求目标 conveyor 当前无货（`cargoCode === null`），等待中的 `pendingTask/waitingTask` 不挡交付。**兑现等待仅限：货物自带同 task，或货物匿名且接收方当前报文仍在上报该等待 task**（`ConveyorModelTelemetryState.snapshotTask`，证明 PLC 仍持有它）；货物自带异 task、或匿名但 PLC 已不再上报该等待 task（启动晚残留的旧等待）时**不得给新货改号补位**——否则新货会被旧 task 订阅链劫走并越级拽走（与站台放入异 task 货物同一规则）。此时保留货物自身 task（`task_num_fin_*` 标注，可能为空）落机、退订并清除残留等待，后续本机上报该 task 时形成新 task 边沿，走滞留箱复用盖号驶离；接收方未挂单时同样保留自身 task，避免匿名货无法沿 task 链路继续交付。

**不消费 fetch**。

### 动画
载货台 Y 速度插值：`liftOffset` 按 `moveNumberTowards(speed×Δt)` 逼近 `liftTargetOffset`（= 目标层 conveyor 支撑面世界 Y − 载货面顶面基线世界 Y，同投影到模型 Y 轴），写回载货台节点基线（`worldDeltaToParentLocalDelta` 转父级本地）。`work_state` 为 1（取货中）/3（卸货中）且载物台未到目标层时速度 ×4 赶位，到位恢复正常。货物锚定所属工位锚点（四分位），台升货自升（不 parent）。交接插值时长复用 `RGV_CARGO_TRANSFER_SECONDS`，`resolveCargoHandoffPose` 统一姿态；货箱全程 `lockedWorldRotation` 只平移不旋转。**插值两端随台面走 + 提前升降立即闪上台**：交接/排队平移的起点（输送线货物实际位置/上一工位锚点）与承接平滑起点每帧按载货台锚点位移一起搬走，货物以台面为参照系插值。**台面一开始升降（锚点竖直位移 >0.1mm）时，未完成的交接/排队平移立即落到工位锚点、承接平滑同步清除**——货箱直接闪到台上随台升降，不再一边滑向台面一边被带着走（视觉上斜着追提升机）。台面静止时交接按 1.5s 正常滑动，且不因 work_state 回落（0/6/7/11）冻结，仅急停/faulted 暂停。

### 时序（work_state 存在时）
`reference_upper_step/level_upper` 组合键 `${side}:${layer}` 决定去向并播放移动动画；交接由 `work_state` 门控：
- **1 取货中**（来料层目标）：载物台未到位先 ×4 赶位；到位且对应工位有空（先 step2 后 step1，双满拒取）→ 每帧幂等从绑定 conveyor 拉货上台。
- **2 取货完成**：同为取货门控（允许取货）；取货插值未播完则补齐到完成态（货物上台）。doing/done 都是「允许执行/赶着到位」的门控，不死锁货箱。
- **3 卸货中**（送料层目标）：未到位先 ×4 赶位；到位后按序卸货——step2 有货先出；step2 空且 step1 有货时，step1 货先沿轨迹轴插值平移到 step2 锚点再出；**上一货离台后平移延迟一个承接时长（`CARGO_HANDOFF_SECONDS`，`outgoingHandoffCooldown`）再启动**——离台货在接收方侧还有承接平滑，两货动画须先后而非并发（否则视觉上 step1 先动）。交付无视 task 匹配、目标 conveyor 无货即可（接收方等待中的 task 仅在货物同 task，或匿名且接收方当前报文仍上报该 task 时由交付瞬间接管；否则保留货物身份并清残留等待）；**接收方被占用时货留 step2 锚点原位等待、每帧重试，不预播送出动画**（否则滑入输送线撞上在机货），接收方一空闲当帧交付，离台动画由接收方侧承接平滑承担；有人接立即给，**不销毁**。
- **5 卸货完成**：同为卸货门控（允许交付，不等 doing 才撒手）；放货无台上插值，无需补齐。
- **6 移动中 / 7 移动完成 / 0 空闲 / 11 未知**：只按目标键移动，不发起新交接；**已开始的交接/排队平移继续推进**（仅急停/faulted 暂停），载货台提前升降时上台插值照常收敛到工位锚点；3/5 期间已启动的出站交接（`outgoingHandoffActive`）继续完成 step1→step2 排队平移与交付，避免出站窗口短于「承接冷却 + 排队平移」时第二箱卡在台上等下一轮。
- **标注对账强制补交付（滞留自救）**：工位有货且 `task_num_fin_*` 曾非零、当前归零（PLC 已卸出），且该货曾随台到位过送料层 → 登记强制补交付需求，但**必须等当前目标再次成为已到位的送料层才执行**，升降途中货物继续随台，不能向旧层远程交付。到位后无视 work_state/latch，向该工位当前登记的送料接收方（`outgoingEntityId`，到位送料层时逐工位登记，排队平移 step1→step2 时随货继承）补交付；此路径下 latch 已死、ws 非 3/5，排队平移推进由对账状态驱动，否则第二箱卡死在平移起点。接收方仍占用则每帧重试并一次性告警。解决双货连续送时第二箱常错过短卸货窗口（实测 1.7–2.2s < 冷却 1s + 平移 1.5s）、latch 随新目标（ws=6）失效后 PLC 已卸而孪生永久滞留的问题。字段缺失不参与对账；急停/faulted 冻结期不补交付；全局 task 接管同样复用到位/onBoard/非交接中的就绪门控。
- **10 急停**：并入 faulted 冻结（不动、不交接、一次性告警）。

另：hclift 升降增加**小车上台门控**（work_state：0 待机/1 取小车中/2 取完/3 卸小车中/4 卸完/5 移动中/6 移动完）——本机同巷道存在 shuttle 时，必须收到该 hclift 的新鲜 `hcliftDeckOccupancies`（`phase='loaded'`、shuttle 未急停/faulted）才执行升降；占位缺失、入场中（entering）、过期（2000ms）时保持当前高度。**门控状态**：协议提供 work_state 时**仅 `5`（移动中）执行升降**；`1`（取小车中）/`3`（卸小车中）及 0/2/4/6 一律锁高度——小车进梯、出梯期间提升机不得升降。状态 5 仍保留占位可见的急停/故障否决。work_state 缺失的旧模型沿用原占位门控。`hcliftPlatformSurfaces` 同步发布载货台 `deckCenter`，供 shuttle x=-2 驶入载台。

### 状态机（LiftModelTelemetryState, types.ts）
`liftOffset`（当前）/ `liftTargetOffset`（目标）/ `targetKey` / `arrivedTargetKey`（到位锁，防重复触发）/ `workState`（null=未提供，走兼容路径）/ `stations[2]`（index0=step1 前、index1=step2 后；每项 cargoKey/cargoOnBoard/transferProgress/transferActive/cargoHoldPosition/Rotation/cargoAnchorPosition（上帧台面锚点，供插值两端随台面位移），cargoKey=`JSON.stringify([assetCode, stationIndex])`）/ `outgoingHandoffCooldown`（出站承接冷却，离台瞬间置 `CARGO_HANDOFF_SECONDS`，期内阻塞 step1→step2 排队平移）/ `outgoingHandoffActive`（出站交接已启动：work_state 回落后仍继续完成队列平移与交付，目标侧切换或无货时复位）/ `travelAxis` 缓存（axis/锚点偏移/绑定签名）/ `nodeBaselines`（载货台节点基线）。faulted 冻结；断流停摆（无 applyWhenStale）。

### 交接
- **conveyor→lift（来料层取货）**：到位后 liftDriver 经门面 `adoptConveyorCargoForLift(entityId, liftAssetCode)` → 复用 conveyorDriver `adoptPlatformCargoForStacker`（无视 task 接管、发 taken 波），交接插值上台到分配工位。取货锚点 = **货物在来料输送线上的实际位置**（通常停在紧靠提升机的末端），不取输送线台面中心——否则插值起点落在货物后方半个机身，先向后滑再上台（后摇）。
- **lift→conveyor（送料层放货）**：到位后 `deliverLiftCargoToConveyorLayer(entityId, cargoKey, preserveAxialPosition)` → conveyor 预检仅查无货（`requireTaskMatch=false`：等待中的 `pendingTask/waitingTask` 不挡交付）+ settle 入链。等待 task 仅在货物同 task，或匿名且接收方当前报文仍上报该 task 时被接管；否则保留货物身份，退订并清除残留等待（`acceptRgvColumnPlacedCargo`，防止残留等待劫走新货后被旧 task 订阅链越级拽走）。交付只在货于 step2 锚点原位（onBoard）时发起，lift 侧恒 `preserveAxialPosition=false` 进入端落地（放货无台上插值，无滞后承接投影；该参数保留给 RGV 列路径）。交付早于接收方 task 边沿时保留货物自身 task 落机（不再匿名），后续 task 边沿仍走滞留箱复用盖戳（规则三销毁对 lift 豁免，见 §1 状态机）。
- **externalPulls 兜底**：conveyor 订阅波触达 lift 持货时帧尾拉取，门控 `isLiftCargoReadyForExternalPull` = 到位锁 + 对应工位 onBoard + 非交接中 + **排队顺序**（step1 货在 step2 占用时不可拉，保证 step2 先出）。探测邻居过滤含 lift（`findProbeNeighborAssetCode`），订阅波才能触达。
- 支撑面口径：`resolveConveyorDeckSurfacePoint` = deck center + upAxis × surfaceLift（surfaceLift 优先脚本 metadata 链面顶 conveyorSurfaceY），与 conveyor 自家货物落点同口径。用途限定：层对齐的目标支撑面 Y；**不**作取货插值锚点（取货锚货物实际位置，见上）。

### 扩展点
新 MQTT 字段 → `applyToModel` 内 read 系列（work_state/task_num_fin_* 即此模式）；新绑定维度 → telemetryBinding 加字段 + `LiftLayerBindingsEditor`；新仲裁策略 → 候选解析（仿 `resolveRgvColumnCandidates`）+ 门面。

---

## 7. 小车提升机 hclift

多穿库的**真实换层设备**：竖版 RGV——提升部件沿模型 Y 轴升降，按**巷道**与多穿库的换层站台货格对应（同巷道多穿货架的 `layerChangePlatform` Locator）。只托举多穿小车换层，**不交接货箱**（无货物状态机，比 lift 少整套 stations/handoff）。

### 参数化配置
| 配置 | 位置 | 语义 |
|---|---|---|
| 遥测绑定 `aisleCode` | 数据驱动 Inspector（telemetryBinding，同 RGV 列绑定模式） | 绑定巷道编号：MQTT 寻址数据源——`task_target_level` 靠它找到同巷道多穿库的换层站台；空串时不参与巷道匹配，仅靠站台 `deviceAssetCode` 命中 |
| Inspector `liftSpeed` 参数 | modelAsset.parameterValues | 载货台升降速度，优先级最高（同 lift 链路） |
| `dataDriven.device.devType = 'hclift'` | 模型包脚本 | 专用驱动识别（shuttle 策略：仅 devType 判定，不维护 capable 标志） |
| `dataDriven.motion.lift.nodes` | 模型包脚本 | 提升部件全集（小车提升机：Box026~Box043、Box049~Box059、Cylinder014~Cylinder035） |
| `dataDriven.motion.lift.speed` | 模型包脚本 | 速度缺省值，最终回退 `LIFT_DEFAULT_LIFT_SPEED_METERS_PER_SECOND` |
| `dataDriven.cargo.nodes` | 模型包脚本 | 载货台节点（Box050/Box051）：**层对齐口径 = 载货台上表面中心对站台货格下表面中心**；小车上台后**小车载货台面与本机台面齐平**（shuttleDriver 按载货基准面定位） |

行程不配 limits：整机静态框架 × 提升部件基线投影交集（同 lift `getLiftConstraint`）。

### MQTT 消费
- `lift_current_level`：当前实际层。**仅首个有效值用于初始定位**——直接吸附到该层（无动画），之后的运动全由 `task_target_level` 驱动。首帧同时携带目标层时，**先解析偏移再执行吸附**（偏移基线 = 当前台面世界高度 − 当前已写回节点的位移）；若先吸附再解析，吸附位移会被重复扣除，目标偏移被放大甚至漂出换层站台范围（展会数据：首条报文 `lift_current_level=4 / task_target_level=1` 时曾出现该现象）。
- `task_target_level`：换层任务目标层（正整数）。目标层变化即重解算目标偏移并开始插值移动；**不以任何 finish 完结信号为门控**（协议侧 2/5/7 均可能缺失）。
- `work_state`：0 待机 / 1 取小车中 / 2 取完 / 3 卸小车中 / 5 卸完 / 6 移动中 / 7 移动完 / 10 急停 / 11 未知。**仅 10 参与驱动**（并入 faulted 冻结：不动，状态恢复后继续向目标层移动）；其余值仅作运行态上报，不影响动画。

层号 → 高度：`findLayerChangePlatformLocator(assetCode, aisleCode)`（deviceAssetCode 命中优先，其次巷道匹配）→ 站台格（列固定 startColumn、层号=目标层）`resolveLocatorCellSupportWorldPosition` 取**货格下表面中心世界 Y**；目标偏移 = 该 Y − 载货台上表面基线世界 Y。站台未匹配或层越界：一次性告警且不移动。

**不消费 fetch**。

### 动画
载货台 Y 速度插值：`liftOffset` 按 `moveNumberTowards(speed×Δt)` 逼近 `liftTargetOffset`，写回提升部件节点基线（同 lift `applyLiftNodeMotionOffsets`）。断流继续朝最后已知目标确定性插值（`applyWhenStale`，同 stacker/shuttle），保证平台高度发布不断更。

### shuttle 跟随（托举换层 + 到层出梯）
hclift 每帧向共享状态发布载货台状态（`hcliftPlatformSurfaces`，key=entityId）：上表面世界 Y、水平中心 `deckCenter`、assetCode/aisleCode，以及 `targetLevel`/`arrived`（liftOffset 已逼近 liftTargetOffset，即动画到层停稳）。shuttle 目标为换层站台格且 **x=-2（换层中）** 时，`resolveLayerChangePlatformCell` 将格支撑位 Y 替换为匹配提升机（巷道号相等优先，否则 assetCode 命中站台 deviceAssetCode）的实时台面 Y——车体底面贴台面随升降（`resolveShuttleYFlashOffset` 站台分支原逻辑自动生效），X/Z 仍锁定站台格中心并受轨道尽头钳制。x=-1（驶入站台等待）或无匹配提升机时维持原按层闪现。**到层出梯**：占位 `loaded` + `arrived` 触发 shuttle 自动驶出到该层站台格（详见 shuttle 章「换层站台」节），无需协议出梯信号。司机注册顺序 hclift 在 shuttle 之前，保证同帧先发布后跟随。

### 状态机（HcliftModelTelemetryState, types.ts）
`liftOffset`（当前）/ `liftTargetOffset`（目标）/ `targetLevel` / `hasInitialLevel`（首帧吸附锁）/ `workState` / `liftConstraint` / `nodeBaselines`。无到位锁与交接态（不交接货物）。

### 扩展点
新 MQTT 字段 → `applyToModel` 内 read；多台提升机同巷道 → 站台 `deviceAssetCode` 精确绑定各自的提升机 assetCode。

---

## 8. 设备产生器 deviceSpawner

适用 AGV、多穿库 shuttle 等**实例个数编辑期不确定**的设备：运行预览时由 MQTT 消息动态克隆模板实例生成设备，消息驱动动画，超时/下线销毁。与 `modelGenerator`（货箱模板库，UI 名"模型生成器"）是不同概念，勿混淆。

### 配置（deviceSpawner 组件，editor/model/deviceSpawner.ts）

| 配置 | 语义 |
|---|---|
| `spawnerCode` | 产生器 id，与消息 `s` 字段 + topic 设备类型复合严格匹配 |
| `templateEntityId` | 默认场景模板实例（带 modelAsset 的实体）；产生个体时深克隆其模型与组件参数，**assetCode 不拷贝**（由 topic 段提供）；模板自身不参与驱动。AGV 产生器要求默认模板设备类型为 `agv` 或以 `agv` 开头 |
| `templateRules` | AGV 条件模板规则（最多 32 条）：`attributeName/attributeValue/templateEntityId`，按顺序取首条命中；规则模板为空或未命中时回退默认模板，规则模板同样只接受 AGV 前缀类型 |
| `timeoutSeconds` | 无消息自动销毁超时（clamp 1–3600，默认 30） |

### MQTT 协议

- topic：与常规设备完全一致，`dt/factory/logistics/{deviceType}/{assetCode}/twindatadriven/joint`；assetCode 是动态设备自身的资产编号（不是产生器 id）。
- payload `data[].{e,p,v,s}`：p/v/e 同常规 EPV 协议（e 过滤规则不变：e 缺失或与 topic assetCode 一致才保留）；**s=产生器 id**，仅用于"无既有设备匹配"时触发生成，多点位取首个有效值，解析进 `DeviceTelemetrySnapshot.spawnerCode`（不进内容签名，不影响去重）。
- 路由：`MqttTelemetryClient` / `ElectronMqttTelemetryClient` 消息入口统一调 `ingestDeviceTelemetryMessage`（deviceTelemetry.ts）——parse → `store.upsert` → notify `onDeviceTelemetryMessages` 订阅者。`DeviceSpawnerRuntime.handleSnapshot` 三段式判定：
  1. assetCode 命中实例反查表（`instancesByAssetCode`）→ 含 `status=offline` 则销毁，否则刷新 `lastMessageAt`（**保活不依赖 s**）；
  2. `spawnerCode` 为空 → 忽略（常规未知设备消息，快照留 store 无候选消费）；
  3. `(spawnerCode, deviceType)` **严格匹配**已注册产生器 且 `host.isDeviceKnown(sourceId, deviceType, assetCode)` 为 false → 按快照字段顺序求值 AGV `templateRules`（顶层 `sourceId/deviceType/assetCode` 与模型生成器同样可匹配），以命中模板或默认模板调用 `spawnDeviceInstance` 生成；客户端已 upsert 的快照即新设备驱动数据源，无需重键。规则仅首次生成时求值，后续字段变化不换模板。
- 显式下线：固定点位 `p="status"`、`v="offline"`（常量固化于 spawner 模块，后续按真实协议调整），同 topic 发送、可不带 s。

### 生命周期（telemetry/spawner/DeviceSpawnerRuntime.ts）

1. `beginTelemetryPreview`：SceneRuntime `configureDeviceSpawnersFromDocument` 解析各产生器模板实体（deviceType 取模板 telemetryBinding.deviceType 或 dataDrivenConfig.device.devType），`DeviceSpawnerRuntime.configure` 以 `(spawnerCode, deviceType)` 复合键注册并订阅遥测消息；同时 `SpecializedTelemetryRuntime.collectResolvedBindingKeys()` eager 构建静态绑定键集合，消除首帧前窗口。
2. `isDeviceKnown`（SceneRuntime）：静态侧按 `createTelemetryBindingKey(sourceId, deviceType, assetCode)` 查每帧重建的 `resolvedBindingKeys`（含冲突 key）；动态侧查 `deviceSpawnerRuntime.hasAssetCode(assetCode)`（`spawnedDeviceModels` 在 `spawnDeviceInstance` 同步登记，加载中实例也被覆盖，无 in-flight 窗口）。
3. `SceneRuntime.spawnDeviceInstance`：按运行时传入的默认/规则模板 ID，JSON 深拷贝该模板 modelAsset/telemetryBinding 并**显式覆盖 assetCode 为 topic 段编号**，合成 entitySnapshot 供驱动读 parameterValues；AGV 规则模板的 telemetryBinding.deviceType 改随默认模板，保证不同 AGV 子类型视觉模板仍消费原 topic 快照；root 经 `applyTransform` **继承所选模板实例完整变换（位置/旋转/缩放）**，与常规实体 root 同源；走完整异步加载管线（loadModelRuntimeAssets → applyModelAssetParameters → syncModelAssetExternalScripts）；`parameterBaseline/textureCache` 新建 Map（勿共享模板）；所选模板未加载完成返回 false，实例不登记、下一条消息重试。
3b. **首帧揭示**（消除闪烁移动）：实例创建时入 `spawnedDeviceRevealPending`，网格挂载后即逐 mesh 置 `layerMask=0`（原值存 `spawnedDeviceHiddenLayerMasks`，脚本 start 新建的网格在 settle 回调里补一次）；`applyDeviceTelemetryFrame` 每帧 `specializedTelemetryRuntime.applyFrame` 之后调 `revealDrivenSpawnedDevices`，当实例通过驱动候选门槛（`assetHandle && stackerTelemetryReady`）时恢复原 layerMask——此刻首帧驱动已把设备吸附到 MQTT 目标位（AGV 首帧直接写 root 目标位，其余设备按各自首帧吸附规则落位），直接显示在目标位，不会先在模板位姿渲染若干帧再跳走。无有效快照的设备不会被驱动，按模板位姿显示（本就不产生位移）。销毁/退出预览时从集合清理。**隐藏只能走 layerMask**：禁用 root 会让脚本把 `isEnabled()`=false 捕获为参数基线并每帧还原（整车永隐）；`isVisible=false` 会被脚本 bounds 过滤（如 multi-shuttle 的 `isBoundsMesh`）踢出参数化目标（主体颜色/尺寸拉伸丢失）；加载期间 root 下本就无网格，无需额外处理。
4. 驱动：实例表 `spawnedDeviceModels` 经 host.collectModels() 并入候选（entityId 为 `spawned:{key}`，常量由 `createSpawnedDeviceEntityId` / `parseSpawnedDeviceEntityId` 维护），复用各专用 driver 驱动动画；AGV 首个有效 `x/y/r` 位姿直接落位，后续延迟一个采样点，按相邻 `sourceTimestamp`（缺失时 `receivedAt`）的真实时间差对位置和最短转角做线性插值，不在报文边界缓入缓出或阻尼刹停；断流完成最近采样段，故障和 `mode=0` 冻结。动态 AGV 同时按 `task_begin_point/task_end_point` 的站点名称反查 `stations.nodeId`，缓存有向路网最短路线，在只读运行时诊断展示路线摘要或不可达状态，按车辆地图坐标投影隐藏已行驶路径，仅显示剩余路线；进入不同节点的触达半径后，以该节点和原任务终点重新规划，路线不覆盖实时位姿；网格 `isPickable=true` 仅为生成器产物点击链路服务，常规实体拾取仍按元数据缺 `editorEntityId` 过滤，动态实例不进编辑选择。
5. 回收：`applyFrame(nowMs)` 每帧先收集 `now - lastMessageAt > timeoutSeconds` 的实例，**帧尾统一销毁**（禁止边迭代边销毁），同步删 assetCode 反查索引；显式下线立即销毁；`endTelemetryPreview` 调 `disposeAll` 清零（在预览态早退判断之前执行）。

### 调试工具

- 无 broker：`DeviceSpawnSimulator.ts`（runtime/mqtt）按 per-device 常规 topic 发 `{e,p,v,s}` 消息（每台设备首条带 s、后续保活不带、下线后重置），走 `ingestDeviceTelemetryMessage` 与真实 MQTT 同一入口。
- 有 broker：`npm run demo:spawn:mqtt`（scripts/simulate-device-spawn-mqtt.mjs）向真实 broker 按 per-device topic 发消息，`--spawner` 对齐场景产生器 id。
- 冒烟：`npm run smoke:device-spawner`（NullEngine 全链路：生成/位置/拾取/快照/去重/无 s 保活/下线/带 s 重生/超时/退出清理）；单元回归 `tests/telemetry/deviceSpawn.test.ts`（解析）与 `deviceSpawnerRuntime.test.ts`（生命周期）。

### 注意事项

- **assetCode 静态优先**：topic (deviceType, assetCode) 命中既有设备（静态实体或任一产生器的实例）时不再生成，消息直达该设备；多产生器同名先到先得，旧的"冲突双停"场景自然消解。
- **重生必须带 s**：下线/超时销毁后实例反查表已清空，重新上线的**首条消息必须带 s** 才会再次生成；不带 s 的未知设备消息只留快照不生成。
- **快照残留**：telemetry store 无单 key 删除，超时销毁后快照留存但无候选匹配，endTelemetryPreview 统一 clear。
- **参数随模板继承（含脚本参数）**：实例深拷贝模板 modelAsset，声明式参数（parameterConfig）与脚本参数（parameterValues → metadata.scripts[].values → 脚本实例属性）一并生效。**前提是模型脚本按自己的宿主节点子树查找同名节点**（如 virtual-conveyor 的 `findBeltNode` 先查 `this.node.getChildMeshes`）：同场景多台同名实例（手工复制或产生器克隆）并存时，整场景按名字查找会命中别的实例节点，把本实例参数应用到他人几何、自身保持默认。
- **sourceId 对齐**：快照 sourceId 取订阅 adapter 的 sourceId，必须与模板 binding.sourceId 一致（配置责任）。
- 动态实例**不写回 SceneDocument**，退出预览全部消失；模板实例的参数修改在下次预览生效。

---

## 9. 模型生成器组合货物模板（kind:'composition'）

模型生成器除 `kind:'model'`（单 GLB）/`kind:'mesh'`（内置几何体）外，支持拖入组合资源库条目作为货物模板。

### 数据与绑定语义

- 目标仅存引用 `{ kind:'composition', libraryId, revision, displayName, thumbnailUrl? }`（components.ts），**不内嵌组合定义**；revision 拖入时钉死，组合库更新不影响已保存场景，需重新拖入才升级。
- 参数固化在组合包 `composition.json`（capture 时写入成员 modelAsset.parameterValues），生成器侧无实体、不可调参；改参数路径 = 场景放实例调参 → 另存新 revision → 重新拖入。
- sanitize 对未知/非法 kind 返回 null（modelGenerator.ts），旧版编辑器打开含组合目标的场景回退内置 Box，不崩溃；场景版本仍为 3。
- 签名 = `JSON.stringify({kind, libraryId, revision})`，revision 变即新签名，设备侧 `failedTargetSignatures` 与 fetch 侧批次分组的现有按签名去重/失败缓存自动生效。

### 运行时链路

- 组合定义经 `window.editorApi.loadComposition(libraryId, revision)` 异步加载，模块级 Promise 缓存（`composition/compositionCargoCache.ts`，inflight 去重），预览开始/停止时随 `clearModelGeneratorLoadFailureCache` 清空。
- 成员层级由 `composition/compositionCargoBuilder.ts` 的 `buildCompositionNodeTree` 建树（节点 transform 即相对组合 frame 的局部量），compositionRoot 挂 cargo root 下随 `setGeneratedCargoRootPose` 移动。
- **设备货物路径**：`loadModelGeneratorCompositionOutput`（SceneRuntime）逐成员加载——modelAsset 成员复用 `loadModelRuntimeAssets` + `applyModelUnitScale` + `applyModelAssetParameters`（**不做** normalizeModelContentOrigin，保留相对结构；**不执行**成员 .model.ts 脚本）；meshRenderer 成员建内置几何体；modelArrayInstance 成员展开为 `EntityArrayThinInstanceBatch`（源成员强制独占容器加载——共享 InstancedMesh 不能作批次几何源；实例矩阵 = 各成员节点相对 cargo root 的构建时刻局部矩阵，batch 网格挂组合根随动；源成员原始 Mesh 移出 scene 仅由批次承载；实例数 ≤256）。加载失败走现有 `handleModelGeneratorLoadFailure` 链回退 Box。
- **fetch thinInstance 路径**：`loadModelTemplateForFetch`（SceneRuntime）composition 分支建树后逐成员加载，阵列成员按 `mesh.clone()`（共享 Geometry）展开，整树包围盒底部中心统一锚定原点（与单模型同语义）；`LocatorFetchRuntime.extractTemplateParts` 逐 mesh 烘焙世界矩阵，多成员零改动。阵列展开阈值保护：实例总数 ≤256 / parts ≤1024，超限记日志回退。
- 组合货物不产生 Effect/POI 目标（`prepareEffectTargets`/`describeGeneratedEffectTarget` 对非 model 跳过）。
- 组合内某成员模型包缺失 → 整组合同步失败统一回退（保守策略，不部分渲染）。

---

## 10. 生成器产物点击事件绑定

模型生成器与设备产生器的 Inspector 各带一个「点击事件绑定」栏目（`ClickEventBindingInspector` 的 `variant="generator"`），配置的是**本生成器产物**的点击行为，而不是全场设备类型。

### 编辑期

- 生成器实体工厂（`createModelGeneratorEntity` / `createDeviceSpawnerEntity`）默认挂 `clickEventBinding = { deviceSlots: [], events: [] }`（`createGeneratorClickEventBindingComponent`，clickEventBinding.ts）。**事件为空即未接管**，点击回落到常规拾取；配了 `click` 事件才接管产物点击。
- 生成器变体不渲染设备类型段（作用域由生成器本身确定）、不渲染事件类型下拉（产物没有货格概念，恒为 `click`）；「忽略固定轨道」参数对产物无意义（产物没有固定轨道网格），仅影响同事件内的其他目标。
- 生成器实体不生成编辑态点击标记：`isClickEventBindingMarkerEntity`（SceneRuntime.ts）把 `modelGenerator`/`deviceSpawner` 实体从标记的同步与销毁管理中排除。
- 旧场景里已存在的生成器没有该组件，加载后不出现栏目（需重新创建生成器）。

### 运行期：捕获

- 产物网格一律 `isPickable = true`（`applyGeneratedOutputPresentation` / `refreshModelGeneratorModelMeshes` / `refreshSpawnedDeviceModelMeshes`）。常规实体拾取的谓词要求元数据带已注册的 `editorEntityId`，产物不带，因此可拾取性**只**服务本链路，不改变原有拾取结果；回退 Box 是「模板不可用」占位，仍保持 `isPickable = false`。组合产物里普通模型成员与内置几何体成员直接可拾取；**阵列成员**的源 Mesh 退出场景、几何由 thinInstance 批次承载，产物元数据与实例级拾取（`thinInstanceEnablePicking`）下放到批次网格，并刷新一次覆盖全实例的包围盒供射线求交。
- `pickGeneratedUnitClickTargetAtCanvasPoint`（SceneRuntime.ts）单独做一次射线：命中网格的元数据经 `readGeneratedUnitClickTarget` 解析为 `GeneratedUnitClickHit`。任一生成器未配置 `click` 事件时（`hasGeneratedUnitClickBinding`）直接返回 null，不为普通点击加射线。
- 元数据来源：货箱 `generatorEntityId` + `hostEntityId` + `sourceAssetCode` + `containerCode` + `generatedUnitEntityId`（产物输出宿主合成 id，高亮/聚焦目标）；动态实例 `spawnerEntityId` + `spawnedEntityId` + `spawnedAssetCode`。
- 优先级（Viewer 与编辑器预览一致）：产物**精确三角面命中优先**，常规命中是包围盒兜底（`precise=false`）时按距离比较。

### 运行期：决策与上报

- `resolveGeneratedUnitClick`（clickEventBinding.ts）读生成器实体上第一条 `click` 事件，产出 `trigger` 决议；两类产物的高亮/聚焦目标都是**产物自身**的合成 id，决议同时携带 `generatedUnit`（产物身份 + 点击瞬间承运设备）：
  - **货箱**（模型生成器产物）：没有自身资产编号 → 上报 `assetCode` = `sourceAssetCode`（承运设备编号），高亮/聚焦目标是货物输出宿主 `generatedUnitEntityId`；`generatedUnit.host` 记录点击瞬间的承运设备（entityId/assetCode/name，承运关系随交接每帧刷新）。
  - **动态设备**（设备产生器产物）：自带编号 → 上报 `spawnedAssetCode`，高亮/聚焦目标是合成实体 id `spawned:{key}`；`generatedUnit.kind = 'spawned-device'`，无 host。
- `ClickEventBindingClickResolution.trigger.reportAssetCode` 是产物的上报编号覆盖位：产物没有 `modelAsset`，`buildClickEventAssetClickedPayload` 优先取它，取不到才回落命中实体的 `modelAsset.assetCode`。产物命中时载荷附加 `unit`（kind + containerCode/assetCode）与 `host`（货箱的承运设备），`assetCode` 字段保持原语义不动。
- 宿主随交接变化：`syncGeneratedCargoVisual` 每帧写入 `cargo.hostEntityId`（取自宿主模型 `entitySnapshot.id`）；owner 元数据变化时经 `applyGeneratedOutputMetadata` 重新下发到已加载网格，避免接管后上报旧宿主。
- 产物没有文档实体，高亮/聚焦走运行时的合成 id 通道：动态实例经 `resolveSpawnedDeviceModel`、货物输出宿主经 `generatedOutputOwners` 分别接入 `getEntityWorldBounds` 与 `rebuildModelSelectionOutline`（不经 `applyModelSelection`，按合成 id 直接命中）。聚焦包围盒只合并真实可见且有顶点的产物网格，GLB 零顶点 `__root__` 包装节点和隐藏几何不得拉偏中心。编辑器预览侧对非场景实体的目标改用 `setLocalHighlightEntityIds` + `getEntitiesFocusBounds`，不写编辑器选区，且产物高亮与编辑器选区互斥（命中产物时清空旧选中设备，避免双高亮）；生成器绑定不参与全场接管，点空白或未接管模型转入常规选择路径时，产物本地高亮随之清除（SceneViewPanel 用 `clickProductHighlightIdRef` 记录目标）。

### 回归

- `npm run smoke:generated-cargo-click`（NullEngine）：货箱模板生成 → 网格元数据（生成器/宿主/宿主编号/产物 id）→ 生成物拾取高亮产物自身 → 载荷携带产物身份与承运设备 → 未配置事件时短路 → 组合（箱子组）目标的单箱成员、内置方块成员与阵列批次网格全链路。
- `npm run smoke:device-spawner`（NullEngine）：动态实例的生成物拾取、合成实体 id 高亮与常规实体拾取隔离。
- `tests/editor/clickEventBinding.test.mjs`（决策与载荷）、`tests/digitalTwin/viewerModelClick.test.ts`（Viewer 接线）。

### 已知边界

- 组合模板里的**阵列实例成员**由 thinInstance 批次承载：高亮/聚焦收集网格时取批次网格（源 Mesh 已退出场景），聚焦包围盒走 `getThinInstanceMeshWorldBounds` 逐实例并集——`getMeshWorldBounds` 对 thinInstance 网格只回基座几何，直接用会漏掉阵列跨度。
- **fetch 驱动**放在货架货格上的货箱走 `LocatorFetchRuntime` 的独立放置链路，不带生成物元数据，暂不参与产物点击。
- 产物点击不参与 `resolveClickEventBindingClick` 的「全场接管」判定：只有 `deviceSlots` 注册过设备类型的 POI 才让点空白变成清除选中。

---

## 扩展检查清单

### 改已有设备行为
1. 同步更新本文档对应小节（字段表/状态机/交接链）。
2. 检查是否影响其他设备交接面（6 类设备交接矩阵）：

| 交接 | 发起方 | 仲裁/门面 | 接收方 |
|---|---|---|---|
| conveyor→conveyor | 链路协议 available/taken | 下行泛洪+越级直达 | conveyorDriver settle |
| conveyor→stacker | stacker 取货相位 | adoptConveyorPlatformCargo | conveyorDriver:978 |
| stacker→conveyor | stacker 放货解绑 | placeCargoIntoConveyorPlatform | conveyorDriver:1011 |
| conveyor→shuttle | shuttle 取货相位 | adoptConveyorPlatformCargo | conveyorDriver |
| shuttle→conveyor | shuttle 放货解绑 | placeShuttleCargoIntoConveyorPlatform | conveyorDriver |
| rgv→conveyor 列 | rgv 起转边沿推送 | deliverRgvCargoToConveyorColumn | conveyorDriver:1058 |
| conveyor→lift 来料层 | lift 到位自动拉取 | adoptConveyorCargoForLift | liftDriver |
| lift→conveyor 送料层 | lift 到位推送+持续重试 | deliverLiftCargoToConveyorLayer | conveyorDriver:1058 |
| conveyor→rgv/stacker/shuttle/lift | conveyor externalPulls 帧尾拉取 | isRgvCargoReadyForExternalPull 等门控 | rgvDriver/stackerDriver/shuttleDriver/liftDriver |
| stacker↔shelf 泊位 | stacker 取/放相位 + fetch 单排同步 | suppressFetchCell + keepCargoForFetchRowSync | LocatorFetchRuntime |
| shuttle↔shelf 泊位 | shuttle 取/放相位 + fetch 单排同步 | suppressFetchCell + keepCargoForFetchRowSync | LocatorFetchRuntime |

3. 检查 fetch 抑制/保留货是否会产生空窗。
4. 检查结束预览清理（`endTelemetryPreview`）是否覆盖新状态。

### 新增设备类型
1. `telemetryBinding.ts:36` 类型表 + `specializedTelemetryBinding.ts:11` 联合类型。
2. `specializedModelAssets.ts` 加识别函数 + 状态工厂。
3. `types.ts` 加状态结构、货物表字段、`SpecializedTelemetryDriverContext` 方法。
4. 新建 driver，在 SpecializedTelemetryRuntime.ts:98 `drivers` 数组注册。
5. SceneRuntime 加 reset 调用（:4906-4910 等同步/脚本路径）与遍历清单（:1682-1716）。
6. TelemetryBindingInspector 加绑定编辑 UI。
7. 同步更新本文档新增章节。
8. 若设备实例个数编辑期不确定（AGV/穿梭车集群等），不要走静态实体——用 deviceSpawner 产生器（见第 8 章），消息 `s` 字段路由。

### 新增数据源类型
实现 `TelemetryAdapterConfig`（deviceTelemetry.ts:11）经 `MqttSubscriptionConfig.adapter` 接入，或直接向 deviceTelemetryStore 写同构快照并用 sourceId 路由。
