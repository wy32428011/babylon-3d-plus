# GIS 地理信息融合与实景底图

更新日期：2026-12-30。

## 概述与架构边界

ZENDING 3D EDITOR 支持在工业厂房/仓储数字孪生场景中融合真实地理坐标、Web Mercator 瓦片底图、OGC 3D Tiles 倾斜摄影模型与 GeoJSON 矢量图层，统一在 Babylon.js 左手系米制空间中与既有厂房模型、设备遥测、光照阴影协同渲染。

核心架构约束如下：

- **权威数据与可撤销编辑**：全部 GIS 配置持久化于 `SceneDocument.sceneSettings.gis`（v1 契约，见 `electron/shared/sceneGisContract.ts`），编辑操作经 `src/editor/commands/sceneGisCommands.ts` 走 `CommandHistory`，支持完整 `Ctrl+Z` / `Ctrl+Y` 撤销重做。
- **旧场景零漂移兼容**：未启用 GIS 的历史场景不补写 `sceneSettings.gis` 字段，打开旧文件不触发写盘或脏状态变化。
- **按需懒加载零污染**：`SceneRuntime` 仅在 `sceneSettings.gis?.enabled === true` 时通过动态 `import('./gis/SceneGisRuntime')` 懒加载 GIS 运行时，关闭 GIS 或未启用的场景与 Web Viewer 首屏零额外运行时开销；`GisPickMeasureHud` 同样按需 `React.lazy` 加载。
- **原生 Babylon 隔离渲染**：底图、3D Tiles、GeoJSON 各自挂载独立 `TransformNode` 且全部网格设置 `isPickable = false`，不侵入业务实体拾取、不改写 `scene.useRightHandedSystem`。

## 地理锚点、坐标系与真实太阳角

在“场景设置 → 地理与 GIS（实景融合）”（`SceneGisPanel`）中配置地理锚点 `anchor`：

| 字段 | 说明 | 范围 / 默认 |
| --- | --- | --- |
| `longitude` / `latitude` | 场景原点 `(0, 0, 0)` 对应的经纬度 | 经度 `[-180, 180]`，纬度 `[-85.05112878, 85.05112878]` |
| `altitudeMeters` | 锚点海拔高度（米） | `[-500, 9000]`，默认 `0` |
| `northYawDegrees` | 场景 `+Z` 相对正北顺时针偏转角（度） | `[-180, 180]`，默认 `0`（`+X` 东、`+Z` 北、`+Y` 上） |
| `crs` | 锚点坐标系 | `WGS84` / `GCJ02` |

数学引擎位于 `electron/shared/geoTransform.ts`（零外部依赖，跨主进程与渲染进程复用）：

- 支持 **WGS-84 与 GCJ-02 双向精确纠偏**（不动点迭代反算，往返误差 `< 1e-8°`；中国大陆以外直通不纠偏）。
- 通过双精度 **ECEF → 局部 ENU 刚体变换**先减锚点 ECEF 再投影，消除 6378 km 地球大坐标在 32 位 GPU 浮点中的抖动。
- 内置 **NOAA 简化天文太阳角算法**，可结合经纬度、本地时间与 `northYawDegrees` 一键同步场景统一主光方位角与高度角（支持单步撤销）。

## 瓦片底图（在线 / 离线 / 同源相对路径）

`GisBasemapRuntime` 基于 Babylon.js 原生四叉树 LOD 实现贴地实景底图：

- **三类瓦片来源（`providerKind`）**：
  - `online-xyz`：在线 HTTP(S) XYZ / TMS 模板，支持 `{z}/{x}/{y}/{-y}/{s}` 占位符，内置暗色科技矢量（Carto Dark）、OpenStreetMap、高德卫星（GCJ-02）、天地图影像（需填入业务 `tk`）等预设。
  - `platform-relative-xyz`：内网/中台同源相对路径模板（如 `/tiles/{z}/{x}/{y}.png` 或 `/api/v1/gis/tiles/{z}/{x}/{y}.png`）。
  - `offline-local-xyz`：桌面端受控本地离线目录（`{z}/{x}/{y}.png|jpg|webp`），经主进程 `gis:pickOfflineTileDirectory` 预检并注册 `editor-asset://local/...` 访问权限。
- **渲染与防闪烁保护**：
  - 依据相机高度、FOV 与视口分辨率自动选择最优缩放级并限制单帧最大瓦片数，缩放切换期间自动向上多级回溯已缓存祖先瓦片垫底（逐级微沉 15 mm）防止白块与 Z-fighting。
  - 片元着色器支持边缘径向柔化（`fadeEdgeRatio`，0–0.6）与 **厂房地基任意多边形挖洞**（`cutoutPolygons`，支持旋转矩形与凹多边形，含全局外接盒早退，面板支持按当前环境模型包围盒一键生成）。
  - 接入并发队列、离屏 `AbortController` 取消、LRU 缓存淘汰与 `VramBudgetLedger` 显存压力记账。

## 3D Tiles 倾斜摄影与 B3DM

`GisTilesetLayerRuntime` 复用并增强 `ExternalTileset3DController`，支持多图层（最多 16 层）OGC 3D Tiles 1.0 / 1.1 流式加载：

- **内容格式**：支持 `.glb` / `.gltf` 及标准 **`.b3dm`（Batched 3D Model）** 二进制瓦片（由 `electron/shared/b3dmParser.ts` 解包 28 字节头部、`FeatureTableJSON.RTC_CENTER` 与内嵌 GLB，并由 Babylon glTF Loader 原生加载，保持左手系法线与绕序零镜像）。
- **配准模式**：
  - `auto-anchor`：结合 `GeoAnchor` 将 ECEF 大坐标、`root.transform` 与 `RTC_CENTER` 自动变换到当前场景局部米制空间，并叠加用户微调 `offsetMeters`、`yawDegrees`、`scale`。
  - `local-origin`：适用于已归零或局部坐标系直出的模型，支持 `z-up` / `y-up` 上轴选择。
- **调度与融合**：基于屏幕空间误差（SSE）与跳跃细化（Skip LOD）流式调度，受单图层 `maxCacheMiB`（32–2048 MiB）LRU 显存限制；支持 **`flattenPolygons` 地基压平**，将厂房范围内粗糙倾斜网格顶点压平至目标高程。
- **桌面端本地预览**：通过 `gis:pickTilesetFile` 选择本机 `tileset.json`，主进程预检清单并授权目录，自动安全解析 `editor-asset://local/` 相对子瓦片（禁止 `..` 目录穿越）。

## GeoJSON 矢量图层与业务联动

`GisVectorLayerRuntime` 支持最多 32 个 GeoJSON 图层，三种来源：

- `inline`：内联 GeoJSON 文本（上限 2 MiB 字符）；
- `url`：公网或内网同源 GeoJSON URL；
- `local-file`：通过 `gis:importGeoJsonFile` 校验并复制本地 `.geojson` / `.json`（上限 16 MiB）至 `<projectRoot>/Assets/Gis/Import-xxx/`。

几何与样式能力：

- **点要素**：`thinInstance` 合批定位柱与可选 Canvas 文本标牌；
- **线要素**：宽条带道路/管网合批网格；
- **面要素**：内置零依赖带洞多边形耳切三角化（支持凹多边形与内洞、外/内壁法线方向正确），支持 `flat`（贴地着色）、`extrude`（按属性字段或默认高度拉升 3D 建筑白模）与 `light-wall-fence`（流光围栏着色器）；
- **业务联动**：面板支持将任意 GeoJSON 面图层一键提取生成可独立选中编辑的 `LightWallFence` 特效实体（经 `CommandHistory` 单步撤销）。

## 大视距相机适配、交互工具与性能监控

- **大视距相机平滑适配**（`src/runtime/babylon/gis/gisCameraAdaptation.ts`）：
  - 编辑器（`SceneViewPanel`）与发布 Web Viewer（`PlayerApp`）在 `gis.enabled === true` 时，依据底图覆盖半径（最高 50 km）、可见 3D Tiles / GeoJSON 范围及相机距原点实时位置，自动平滑扩展相机 `upperRadiusLimit`（上限 100 km）与远裁剪面 `maxZ`（上限 250 km），并在缩放拉远/拉近与大园区边缘平移过程中通过迟滞区间动态调节 `maxZ`（回到室内近景时精确收紧至基线，且不压低 `ensureBoundsVisible` 外部抬升），兼顾大范围鸟瞰不截断与室内近景 24-bit 深度精度。
  - 关闭 GIS 或加载无 GIS 历史场景时自动恢复原 `sceneSettings.camera.viewDistance` 并钳制超限轨道半径；全过程严格保留 `cameraControlStandard.ts` 键位（左选、右转、中键/`Ctrl+左键`平移、滚轮缩放）、透视动态近裁剪保护与模型聚焦约束。
- **视口经纬度拾取与地理测距**（`GisPickMeasureHud`）：
  - 启用 GIS 后可在面板开启单点经纬度拾取或连续测距，左键点击模型或底图平面反算 WGS-84 / GCJ-02 经纬度、海拔与局部米制坐标，并按 Haversine 测地公式实时计算分段及累计距离（Esc 退出，不污染场景文档）。
- **性能监控 HUD 与复制报告**：
  - `ScenePerformanceHud` 在 `performanceSnapshot.gis?.enabled` 为真时展示 GIS 底图（缩放级、活跃/期望瓦片、缓存显存）、3D Tiles（可见/已加载瓦片、缓存显存）与 GeoJSON 要素统计（未启用 GIS 时零额外 DOM 渲染）；发布态 Viewer 的 `?performance=1` 诊断面板同步支持启用 GIS 时展示该摘要。
  - 复制最近一分钟性能报告、性能运行报告及 Viewer `?performance=1` 报告在启用 GIS 时均附带纯数值 `summary.gis` 摘要（严格脱敏，不含图层名称或业务 URL）。

## 发布约束、安全校验与反代子路径适配

- **URL 安全白名单**（`isSafeGisUrl`）：
  - 仅允许 `http://`、`https://`、单斜杠同源相对路径（`/path` 或 `./path`）以及受控本地资产协议 `editor-asset://local/...`（仅桌面本地模式）。
  - 严格阻断 `javascript:`、`vbscript:`、`data:`、`file:`、`blob:`、协议相对 `//`、ASCII 控制字符及原始/多层编码 `..` 路径穿越。
- **SOURCE / DIST 发布策略**（`deploymentExportScene.ts`、`digitalTwinSourcePackage.ts`、`dataPlatformSceneRelocation.ts`）：
  - **轻量本地 GeoJSON（`<= 16 MiB`）**：自动打包进 SOURCE（`Assets/Gis/...`，跨机打开自动重定位）与 DIST（`project/assets/gis/...`，通过 `bindSourceResourceIntegrity` 完整性校验）。
  - **大体积本地离线瓦片目录与本地 3D Tiles**：**不塞入 SOURCE / DIST 压缩包**。若在面板填写了 `publishedUrlTemplate` / `publishedUrl`，DIST 导出时自动改写为对应公网或内网托管地址（零告警）；若未填写，导出时彻底剥离本机盘符路径、隐藏对应图层并输出明确告警，防止路径泄露与运行期死链。
- **外网反代子路径自动适配**（`electron/shared/gisRuntimeUrl.ts`）：
  - 当发布 Web Viewer 运行在反代子路径下（如 `https://outer.example.com/subpath/digital-twin/projects/123/`、`https://outer.example.com/a/b/digital-twin/releases/123/4/` 或 `/subpath/editor/projects/123/`）时，针对底图 `platform-relative-xyz`、3D Tiles（含同源根相对子瓦片 URI）与 GeoJSON 中以单 `/` 开头的站内相对路径（如 `/api/v1/gis/...`），运行时自动补齐最靠左的 `/digital-twin/` 或 `/editor/projects/` 挂载前缀。
  - 根路径部署保持原路径不变；已包含同一挂载前缀（按完整路径段边界判定）不重复拼接；跨源第三方 3D Tiles 的根相对子瓦片保留源站原路径不被污染；`http(s)://`、`./`、`editor-asset://` 与 `/__editor_asset__/` 原样保留。

## 室外 GPS / 北斗实时遥测驱动与电子围栏告警（Phase 3）

- **数据模型与旧场景兼容**：
  - `DeviceSpawnerComponent`（`src/editor/model/deviceSpawner.ts`）与 `TelemetryBindingComponent`（`src/editor/model/telemetryBinding.ts`）扩展可选字段：`coordinateMode`（`'local-meters' | 'geo-wgs84' | 'geo-gcj02'`，缺省 `'local-meters'` 不落盘）、`geoFields`（`longitude` / `latitude` / `altitude` / `heading` / `speed` 自定义键名映射，默认兼容 `lng`/`lon`/`longitude`、`lat`/`latitude`、`alt`/`altitude`、`heading`/`course`/`yaw`/`r`/`bearing`、`speed`/`velocity`）、`geoTrackEnabled`（运行时轨迹尾迹）与 `geoGeofenceAlarmEnabled`（电子围栏告警）。
  - 在 `DeviceSpawnerInspector` 与 `TelemetryBindingInspector`（共用 `TelemetryGeoFieldsEditor`）提供可视化配置，走 `CommandHistory` 完整支持 `Ctrl+Z` / `Ctrl+Y` 与 `SceneSerializer` 无损往返。
- **按需懒加载驱动与轨迹/围栏**：
  - `SceneTelemetryController` 仅在场景存在启用 `geo-wgs84` / `geo-gcj02` 的实体或产生器时按需动态 `import('../gis/GisGeoTelemetryRuntime')` 懒加载；未配置场景零首屏包体与运行开销。
  - 通过 `geoToLocalMeters(sceneSettings.gis.anchor, ...)` 将实时经纬度/海拔换算至 Babylon 本地米制坐标，缺失 `heading` 时按相邻采样点位移自动推算平滑车头朝向（带最小移动阈值防静止抖动），并支持动态 `LinesMesh` 轨迹尾迹（`isPickable = false`、有限点数、自动释放）。
  - 纯函数引擎 `src/runtime/babylon/gis/gisGeofenceEvaluator.ts` 提供带内洞任意简单多边形（含凹多边形）2D 射线法点包含判定与进入/越界边沿事件追踪，自动汇总场景可见 GeoJSON 面图层与 `LightWallFence` 光墙围栏轮廓，越界时联动 `gisGeofenceAlarmStore`、诊断日志与 `SceneRuntime.onGeofenceEvent` 回调。
- **时光回溯 v2 兼容**：
  - `HistoryReplayController` 新增 `prepareHistoryReplay()` 预热钩子与 `normalizeHistoryReplayMqttPayload()` 扁平 GPS/位姿历史快照适配，确保 Seek 预热快进与 60 FPS 播放态无缝还原室外设备轨迹与车头朝向，退出回放自动清空轨迹与围栏状态。

## 动态地理飞行下钻开场（`'gis-fly-in'` 模板）

- 在 `src/editor/model/sceneOpeningAnimation.ts` 扩展 `'gis-fly-in'` 模板与 `SceneOpeningGisFlyInSettings`（100% 保留 `'reference-huishan'` 与 `'package'` 兼容；目标经纬度留空自动复用 `sceneSettings.gis.anchor`）。
- 独立按需懒加载运行时 `src/runtime/opening/GisFlyInOpeningRuntime.ts` 基于真实经纬度与 Web Mercator 投影在独立 Canvas 2D 覆盖层演绎“高空全景 + 动态发光弧形飞线 → 平滑对数俯冲下钻项目锚点 → 柔和淡出衔接已就绪 3D 场景 `savedPose`”。
- 支持可选叠加场景 GIS 底图瓦片 URL，纯离线/无瓦片/失败时自动优雅回退至深空科技经纬网 + 仓库内置 `src/runtime/opening/data/` 真实国界/省界轮廓，绝不白屏；支持跳过、暂停/继续、减少动态（`reduced`）偏好，绝不中断或接管 3D 业务场景初始化。
- 已接入 `SceneOpeningAnimationPanel`（支持 `package` / `gis-fly-in` 双模式编辑与独立预览）、`SceneSerializer`、`createOpeningPublishPlan`（SOURCE/DIST 安全透传）及 `PlayerApp`。

## 大屏联动 `focusGeoPoint` 与中台 GIS 图层快捷拉取

- **跨仓大屏联动 `focusGeoPoint`**：
  - 在 `src/player/digitalTwinInteractionProtocol.ts` 新增 `parseDigitalTwinFocusGeoPointMessage`（独立扩展，不破坏 `src/shared/digitalTwinBridgeProtocolCore.ts` 跨仓 SHA-256 门禁），支持直发载荷 `{ type: 'focusGeoPoint', longitude, latitude, altitudeMeters?, crs?, radiusMeters?, label? }` 与标准桥接信封两种格式。
  - 在 `DigitalTwinInteractionController` 与 `PlayerApp` 中接入：当场景启用 GIS 时，通过 `geoToLocalMeters` 换算局部坐标、取消占相机巡检/漫游并调用统一 `viewport.focusOnBounds` 平滑聚焦；未启用 GIS 或非法经纬度时安全忽略并记录诊断日志。
- **中台 GIS 图层快捷拉取**：
  - 桌面端新增受控 IPC `gis:listPlatformLayers`（`electron/ipc/gisAssetIpc.ts`、`electron/shared/gisPlatformLayerContract.ts`、`preload.ts`/`preload.cts`），调用中台 `POST /api/v1/gis/public/layers/options` 并严格清洗 URL 与字符串 Long ID。
  - 在 `SceneGisPanel` 新增「从中台选择 GIS 图层」区块，支持一键填入瓦片底图（`platform-relative-xyz` 且按 `tmsFlipY` 自动处理 `{-y}`）、3D Tiles URL 与 GeoJSON URL（走 `CommandHistory` 单步可撤销）。

## 深度修复与体验细化（Phase 3.5）

- **室外 GPS / 北斗驱动与电子围栏闭环**：
  - `InspectorPanel` 为普通非专用模型放开「室外 GPS / 北斗定位（GIS）」配置与车头朝向轴（`modelForwardAxis`）校准（默认关闭且不写入 JSON）；统一 `resolveGeoModelForwardAxis`（AGV 默认 `'x'`、其他模型默认 `'z'`）并隔离非 AGV 专用设备在 GPS 模式下的本地位移驱动。
  - 修复静态模型未就绪基线污染（`assetHandle && stackerTelemetryReady` 守护）与动态产生器实例在懒加载期间的模板原位闪现；完整支持嵌套父节点下的世界坐标逆变换及 `collectLightWallFenceGeofences` 世界变换矩阵与祖先隐藏过滤。
  - 电子围栏支持首次上线即位于围栏外的初始越界告警（`initialBreach`）、下线/销毁/禁用全链路清理、断流静止期关闭轨迹即时清理 `LinesMesh`、3D 红色呼吸高亮（自动恢复原材质）、编辑器运行预览与发布 Viewer 顶栏轻量「电子围栏告警胶囊」（`GisGeofenceAlarmPill`，按需懒加载，点击聚焦越界设备）以及嵌入大屏 `event.geofenceTransition` 上报；新增零 Broker 室外「GPS 轨迹一键试跑器」（`GisGeoTelemetrySimulator`）。
- **视口 3D 测量可视化与面积量测**：
  - 按需懒加载 `GisViewportMeasureOverlay`（全网格标记 `editorOverlay: true` / `doNotSerialize: true` 零污染场景、拾取与烘焙），实时渲染发光顶点、折线、面积模式闭合半透明填充面与段距/面积标牌；`GisPickMeasureHud` 新增 `'area'` 面积量测模式、撤销上一点（按钮 + `Backspace` + 短右键）、`crosshair` 光标、切换模式自动清点与 64 点上限明确提示，并复用 `geoTransform.ts` 的测地距离与球面面积算法。
- **瓦片底图退避重试、性能与工业暗夜/科技蓝滤镜**：
  - 区分 404/410（120s 长冷却）与网络/5xx 超时（5s→15s→60s 指数退避），暴露 `failedTileCount` 及面板「重试失败瓦片 / 刷新底图」按钮；`computeBasemapTilePlan` 加入安全扫描窗口上限消除高 `minZoom` + 大半径主线程冻结；用 `needsReplan` 与冷却唤醒消除在途下载 60fps 全量重算；新增可选 `filterPreset`（`'original' | 'dark-tech' | 'tech-blue' | 'grayscale'`）与 `brightness`/`contrast` 微调，不透明底图关闭透明混合保护深度排序。
- **3D Tiles & GeoJSON 深度体验与纯 3D Tiles 相机适配**：
  - `ExternalTileset3DController` 暴露 `getRootBoundingSphere()`，矢量层暴露世界包围盒，实时同步 `gisCameraAdaptation` 修复隐藏底图加载大范围倾斜摄影时的远距限制；3D Tiles 支持 `visible=false` 延迟加载、SSE/缓存/`opacity` 原地热更新零重下、失败重试/重加载、带 query 无后缀 GLB `pluginExtension` 及 `.i3dm`/`.pnts`/`.cmpt`/glTF 1.0 清晰报错。
  - GeoJSON 缓存投影结果实现样式改色/透明度/模式热更新零重拉，补齐 `light-wall-fence` 内洞围栏与 `flat`/`extrude` 轮廓描边、超大多边形 Douglas-Peucker 安全抽稀、距离自适应高清点标签与截断统计、可选 `pickable` 点击弹出只读 `GisVectorFeatureCard` 属性浮卡；`SceneGisPanel` 补齐锚点/各图层「一键聚焦」「重试/重加载」、重命名及完整样式/内联 JSON 编辑。
- **`GisFlyInOpeningRuntime` 与跨仓双态联动**：
  - 修复 `gis-fly-in` 切回 `package`、高分屏 DPR 缩放、GCJ-02 瓦片对齐、移除无谓 `crossOrigin='anonymous'`、支持本地离线目录瓦片、默认锚点留空自动跟随场景锚点、飞线中文标签 2D 碰撞避让（`layoutFlightLabelsWithoutOverlap`）、消除编辑器进预览首帧闪现及 `handoff` 3D 相机轻度俯冲衔接。
  - 中台 GIS 图层支持桌面预览态自动拼接 `platformBaseUrl` 与导出 DIST 保持站内相对路径双态 URL；主进程 `gisAssetIpc` 透传受控环境认证头、校验 `ApiResult.code === 0` 并设请求超时；`focusGeoPoint` 补齐带 `requestId` 回发 `command.result` ACK（含 `GIS_DISABLED`/`INVALID_PAYLOAD`/`COMMAND_CANCELLED`）、`runtime` 未就绪暂存待 ready 自动消费，以及聚焦成功后按需懒加载 `GisGeoFocusBeacon` 8 秒渐隐脉冲光圈与 `label` 浮标。

## 智能体 × GIS 实景配准、室外 GPS 装配与发布守门

桌面编辑器内置 AI 智能体（`zending-3d-editor-agent`，100% 复用既有 11 项功能码，存量离线 `.lic` 免重签解锁；Web Viewer 保持 0 字节智能体代码零污染）已与 GIS 全链路深度打通：

- **GIS 实景配准副驾驶（`src/editor/agent/gis/sceneGisCopilotEngine.ts`，快捷入口「🌍 GIS 实景配准」`gis_scene_setup`，复用 `agent.twin.wiring`）**：
  - `inspect_scene_gis_and_platform_layers`（L0 只读）：盘点当前地理锚点、WGS-84 / GCJ-02 坐标系一致性、三级回退厂房挖洞/压平候选包围盒（优先 `environment` 包围盒 → 回退聚合可见 CAD 图纸边界 → 回退聚合静态厂房/地坪主体世界 XZ 包围盒）、室外 GPS 与电子围栏覆盖度，并通过 `gis:listPlatformLayers` 一次并行拉取数据中台可用 GIS 图层与绑定项目地理锚点 `projectGeo`（`POST /api/v1/gis/public/projects/overview`）。
  - `preview_scene_gis_setup_plan`（L1 预检，产出 `GisSetupPreviewCard`）：零副作用组合编排地理锚点配准（显式经纬度或一键同步中台 `projectGeo`）、内置底图预设或中台瓦片/3D Tiles/GeoJSON 图层装配（自动将 `tmsFlipY: true` 转为 `{-y}`，并为桌面本地离线瓦片/本地 3D Tiles 智能回填 `publishedUrlTemplate` / `publishedUrl`）、三级回退厂房地基挖洞（`cutoutPolygons`）与倾斜摄影压平（`flattenPolygons`）、NOAA 真实物理太阳角计算、从 GeoJSON 面提取独立 `LightWallFence` 实体（遵守 `maxEntitiesPerConfirm` 配额）及经纬度 ↔ 场景米制双向坐标换算。
  - `apply_scene_gis_setup_plan`（L2 确认写）：经 `precheckConfirmedEditorAgentL2Tool` 预览态只读保护与一次性 `confirmToken` 核销后，将锚点/图层更新、真实太阳角同步与光墙围栏实体生成打包为**单条复合原子 `Command`** 提交 `CommandHistory`，按一次 `Ctrl+Z` 即可全部回滚（无 GIS 历史场景回滚后恢复 `sceneSettings.gis === undefined` 零残留）。
- **四大既有领域引擎协同增强**：
  - **烘焙排雷与发布守门（`publishReadinessAuditor.ts`）**：`isEntityMotionDriven` 识别开启 `geo-wgs84` / `geo-gcj02` 的普通室外车辆，拦截误标 `lighting.mobility = 'static'` 导致的地面静态烘焙黑残影；新增 `'gis_publish'` 检查域（拦截存在 GPS 驱动实体但未开启场景 GIS、GIS URL 内嵌 `user:password@` 明文凭据并纳入 `strip_url_credentials` 一键脱敏、本地 GeoJSON `> 16 MiB` 或路径断链越界；提醒本地离线瓦片/本地 3D Tiles 缺 `publishedUrl`、天地图 `YOUR_TIANDITU_TOKEN` 占位符未替换及开启围栏告警但无可见围栏面）。
  - **批量室外 GPS 与电子围栏装配（`twinWiringEngine.ts`）**：支持按指令为选定或匹配的普通载具模型与 `deviceSpawner` 批量配置单步可撤销的 `geo-wgs84` / `geo-gcj02` 遥测、自定义 `geoFields`、`modelForwardAxis`、轨迹尾迹与电子围栏告警，并引导使用内置零 Broker「GPS 轨迹一键试跑器」验证。
  - **动态地理飞行开场联动（`cinematicsPatrolEngine.ts`）**：在无外部 `.zip` 开场包或已启用 GIS 的场景开启地理开场时，自动生成离线可播放、默认跟随场景锚点的 `template: 'gis-fly-in'`。
  - **大视距豁免与瓦片流式预算收敛（`sceneOptimizationAdvisor.ts`）**：启用 GIS 时豁免室内 `4000m` `viewDistance` 裁剪误报；联合 `runtimeTelemetry.gis` 诊断 3D Tiles 过低屏幕空间误差（`SSE < 8`）、显存缓存超限与失败瓦片堆积，提供单步可撤的 `tune_gis_streaming_budget` 收敛动作。
- **双层知识库 `'gis_spatial'` 知识域**：内置知识编译器（单文档最高 10 节切片）与私有知识库弹窗完整接入 `'gis_spatial'` 分类及核心红线。

- **面板内置使用说明与全流程图标 Tip**：`SceneGisPanel` 顶部内置可折叠「GIS 使用说明」速查卡片（涵盖 4 步快速上手、视口测量、室外 GPS / 电子围栏、地理飞行开场、中台图层/AI 配准与发布防踩坑），并在地理锚点、中台图层、瓦片底图、3D Tiles、GeoJSON、`TelemetryGeoFieldsEditor`（室外 GPS / 北斗）及 `SceneOpeningAnimationPanel`（`gis-fly-in`）等关键分区与参数旁接入通用轻量 `HelpTip`（`src/editor/ui/HelpTip.tsx`）图标提示，支持悬停、聚焦与点击锁定，且在只读/运行预览态下保持可随时查阅。

## GIS + Blender 1:1 真实地理环境建模与航拍漫游

在「场景设置 → 地理与 GIS（实景融合）」面板中新增按需 `React.lazy` 懒加载的 **「GIS + Blender 1:1 环境建模工作台」**（`GisBlenderModelingDialog.tsx`），完整内置 `gis-blender-1to1-modeling` 七步闭环管线与九大实战避坑守卫（Web Viewer 零额外包体污染）：

- **全流程 `?` 图标内置使用指南**：`SceneGisPanel` 的建模入口及 `GisBlenderModelingDialog` 顶栏、工具链栏、Step 1–7 各分区卡片、2D ENU 交互地图（`GisBlenderEnuMapPreview`）与底部构建操作栏均内置 `HelpTip`（`variant="help"` `?` 图标，见 `src/editor/panels/gisBlenderHelpTips.tsx`），悬停/聚焦/点击锁定即可查阅每一步的具体操作方法与避坑提示，在只读/运行预览及构建进行中均保持可查阅。
- **Step 1–3（选址原点、多源采集与确定性清洗）**：
  - 共享模块 `electron/shared/gisBlenderModelingContract.ts` 与 `electron/shared/gisBlenderSiteFeedBuilder.ts` 支持工作台内检索地名/园区/直接粘贴经纬度、可编辑 WGS-84/GCJ-02 地理锚点并一键同步写回场景 `sceneSettings.gis`（单步 `Ctrl+Z` 可撤），锁定唯一局部 ENU 原点（`1 Blender unit = 1 m`）输出 `gis/processed/site_origin.json`。
  - 主进程 `electron/ipc/gisBlenderTileFetcher.ts` 融合当前场景 GeoJSON 图层、在线 OSM Overpass、可选 Overture Maps STAC（系统 Python 具备 `duckdb` 时自动按 BBOX 检索建筑/水体分片，亦支持导入本地 Overture/外部 GeoJSON）、OpenTopoData SRTM 30m 9×9 高程基线采样（报告地形起伏与平原 `z=0` 适配）及高分正射卫星底图（Esri / Google WGS-84、高德卫星/标注自动 GCJ-02 纠偏或复用场景本地离线瓦片目录），利用 Electron 原生 `nativeImage` 并发拼接最高 4096 px 正射底图并反算精确 ENU 边界 `ground_base_z19.json`（杜绝缩放微差）。
  - 执行确定性脏数据清洗：拆迁空地 `excludeBoxes` 幽灵旧房框剔除、Hero 核心建筑重叠旧框去重、多源重叠碎片合并（优先级：场景矢量 > Overture > OSM）、退化多边形过滤、平面 `flat` 非建筑红线保护、OSM `relation` multipolygon（带中庭建筑与河湖/河心岛）及线状 `waterway` 解析、跨界水体 Sutherland-Hodgman 矩形裁切与精确 2D 多边形相交判定地表挖孔，以及建筑/Hero/道路/水体安全排除掩膜外的零穿模乔木采样；同步生成 50m/100m 坐标网格审计图 `gis/processed/audit_feed_complete.png` 并在工作台内提供交互式 2D ENU 预览图（`GisBlenderEnuMapPreview.tsx`），支持点击拾取或拉框定位拆迁区、核心建筑、3D 招牌及航拍轨迹。
- **Step 4–5（程序化昼夜贴图与无头 Blender 合批总装）**：
  - 受控脚本套件位于 `electron/gis-modeling/`（由 `scripts/build-typescript.mjs` 自动复制至 `dist-electron/gis-modeling/`，运行时展开到 `<projectRoot>/.babylon-editor/gis-modeling/<slug>/` 标准目录，并已从工程冲突副本备份排除，完全兼容 asar 打包）：`coord_transform.py`、`mesh_builder_lib.py`、`texgen_procedural.py`、`build_gis_environment.py`、`inspect_render.py`、`render_drone_video.py`、`fetch_overture_template.py`。
  - 与光照烘焙共用全进程唯一的本机 Blender 引擎配置单例（`getSharedLightingBakeEngineConfigurationService`）及 `withBakeJob` 并发租约锁，确保建模、航拍与引擎路径保存严格互斥；支持无 Blender 情况下「仅生成标准技能工作区」导出全套脚本与清洗数据。
  - 严格落实全部避坑规范：Blender 脚本零 `PIL`/`shapely`/`duckdb` 顶层依赖；水体、道路与夜景正射底图均产出独立压暗图片文件，导出 `.glb` 前自动将 Cycles `Gamma`/`HueSaturation` 调色节点切换为 **100% 直连的 `ShaderNodeTexImage -> Principled BSDF.Base Color`**（彻底移除 `ShaderNodeMix` 防止贴图丢白），导出后恢复 Cycles 精调链路；立面同步生成 1:1 像素对齐 `*_emit.png` 夜景灯火；普通平顶建筑女儿墙（`solid_parapet_ring`）与围墙（`solid_wall_polyline`）均建有真实厚度的 3D 实心几何消除 Cycles 共面 Z-fighting；跨河桥梁（`add_bridge_3d`）构建含引桥坡道、梁腹板与梁底、双侧实心护栏及直达河床双排桥墩的完整 3D 实心结构；高空正射中文标注 `Label_*` 强制 `visible_shadow = False` 且导出 `.glb` 时排除；蓝调夜景补光 `POINT` 强制 `visible_glossy = False`、配置场景跨度适配的 `world.mist_settings` 且合成器强制 `Fog Glow`（兼容 Blender 5.2+ 与 4.x）。
- **Step 6（正射零位移量化校核、8–10 透视机位与昼夜变体自由切换）**：
  - `top_ortho.png` 正射相机显式设 `sensor_fit = "HORIZONTAL"` 并按精确 ENU 比例计算分辨率（渲染时临时关闭 Mist 合成器防止高空雾霾偏色）；`full-portfolio` 预设渲染 8–10 个覆盖全景/中空立面/Hero 特写/滨水桥梁的 1600×900 透视机位，并通过 `scene.ray_cast` 自动避让前景树冠与建筑遮挡；内置纯 Node 像素滑窗相关系数校核模块 `electron/shared/gisBlenderOrthoImage.ts` 自动核验 `dx = 0, dy = 0 px` 零偏移并生成多机位看板 `renders/contact_sheet.png`。
  - 新增 `importGisBlenderEnvironmentPackageIntoProject`（`electron/ipc/projectAssetStore.ts`），写入标准 `meta.json` 将产出 `.glb`（支持白天 + 蓝调夜景 `_night.glb` 双变体与封面缩略图）强制以 `lengthUnit: 'meter'`、`unitScaleToMeters: 1` 导入工程环境库（绝不改变传统单文件环境 GLB 的厘米默认契约），工作台支持自由选择/一键切换激活白天或蓝调夜景变体，按 `autoAlign: false` 与 `computeGisEnvironmentModelYawRadians(anchor.northYawDegrees)` 在 Babylon 左手系实现与地理锚点、瓦片底图亚毫米级 1:1 重合（支持单步撤销并同步刷新项目资产库）。
- **Step 7（无人机航拍漫游视频与 14 向净空碰撞预检）**：
  - `render_drone_video.py` 支持 360° 首尾无缝闭合呼吸环绕（`R0 - dR·cos(2πt)`）与低空 FPV Catmull-Rom 穿梭（支持航点自定义 `lookAtX/Y/Z`），使用独立 `Target` 空物体 + `TRACK_TO` 约束，隐藏高空 `Label_*` 并回存 `.blend`；FPV 模式提供 `--dry-check` 14 向球形净空 + 段间连通 `scene.ray_cast` 预检（要求 `segment_collisions == 0` 且 `min_clearance >= 2.0 m`，未通过时完整回传问题帧详情），支持 `--resume` 断点续渲、零三方依赖 8 帧时间轴画质巡检图 `renders/timeline_qa_*.png` 与 `ffmpeg` 自动压制 H.264 MP4。

## 验证入口与限制说明

- **领域单元测试**（已纳入 `npm test` core 组）：
  ```bash
  npm run test:gis
  ```
  覆盖 `tests/gis/geoTransform.test.ts`、`tests/gis/b3dmParser.test.ts`、`tests/gis/sceneGisDocument.test.ts`、`tests/gis/gisRuntime.test.ts`、`tests/gis/gisPhase3Capabilities.test.ts`、`tests/gis/gisRefinement.test.ts` 与 `tests/gis/gisBlenderModeling.test.ts`（含坐标数学与天文太阳角、B3DM 解析、序列化/安全清洗/命令撤销、四叉树底图/LRU/VRAM 账本/退避重试/工业滤镜、带洞耳切与内洞法线/内洞光墙/轮廓描边/大顶点数抽稀/缓存热更新/点击拾取、ECEF 配准/延迟加载/热更新/压平、SOURCE/DIST 导出与重定位、大视距相机与纯 3D Tiles 包围球适配、反代子路径与桌面双态 URL 适配、3D 视口测距测面覆盖层、性能 HUD 与复制报告、室外 GPS/北斗遥测驱动/嵌套父节点/基线保护/自动航向/试跑器、电子围栏初始越界与全链路清理/胶囊/高亮/大屏事件上报、时光回溯 GPS 快照还原、`gis-fly-in` 动态飞行开场与 2D 标签避让、`focusGeoPoint` ACK/暂存/脉冲信标、中台 GIS 图层校验以及 **GIS + Blender 1:1 真实地理环境建模全流程契约/坐标对齐/清洗与防穿模树木/正射零位移相关校核/Python 脚本真实验证/1:1 米制双变体导入**）；GIS × 智能体融合回归覆盖于 `npm run test:editor-agent`（`tests/editor-agent/gisAgentIntegration.test.ts`）。
- **联动回归入口**：
  ```bash
  npm run test:p2-optimization
  npm run test:optimization-p2-r0
  npm run build:viewer
  ```
- **实机验证边界**：`npm run test:gis` 基于 Node / Babylon `NullEngine`，用于验证算法、状态机、资源释放与导出契约；真实 GPU 瓦片纹理采样、倾斜摄影真机帧率与外网反代网关实测仍需在真实 Chrome WebGL2 / Electron 桌面及目标反代环境中复核。
