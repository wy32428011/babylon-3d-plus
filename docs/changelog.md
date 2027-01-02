# 最近完成（变更记录）

> 从根目录 README 迁出的历史变更记录，内容保持原样。

## 最近完成

- 2027-01-01：落地 Babylon 4K 核显优先性能/画质升级与 UE5 旗舰渲染端双轨发布基础架构（新发布与独立导出默认选中 `balanced` 平衡档；旧场景、旧发布包与 `digitalTwinBridgeProtocolCore.ts` 保持零漂移兼容，未修改 `central-data-platform`）。① 阶段一 · 4K 像素预算与闭环保帧：扩展 `largeScenePerformanceProfile.ts` 新增 4K 绘图缓冲像素预算封顶（`fidelity` 3840×2160 / `balanced` 2560×1440 / `performance` 1920×1080）、4K 后处理高度封顶与静态 DTX/PVS 档位开关；`FrameRateGovernor` 新增 L0/L1/L2 后处理分档降级与滞回恢复，`SceneSsaoRuntime` / `SceneSsrRuntime` 接入 4K 高度自适应降采样；`createEngine.ts` 与 `digitalTwinDisplayBridge.ts` 落地统一像素预算硬件缩放。② 阶段一 · DIST 静态环境 20m 空间切块合批与运行时加速：新建 `electron/ipc/distEnvironmentSpatialChunk.ts` 并在 `distAssetOptimizationService.ts` / `distAssetOptimizationCache.ts` 中对 DIST 临时目录的 `environments/` 静态环境 GLB 启用 20m 空间网格切块合批（保留几何/包围盒/贴图哈希/材质守恒复验与自动回退，绝不修改 SOURCE 源文件），并接入独立部署导出链路；`SceneRuntime` 按需懒加载串联静态设备 DTX 合批（选中高亮走 LUT 零拆批）与 2D 空间网格 PVS 遮挡剔除；`SceneAppearanceRuntime` 接入 4K 分级 MSAA（`resolveTieredPipelineMsaaSamples`），新增 3 套独立工业展厅精修光照预设（`EXHIBITION_LIGHTING_PRESETS`）；性能 HUD 展开面板补齐 4K 像素预算封顶、智能保帧、SSAO/SSR 实际预算、静态 DTX 合批与只读 WebGPU 体检诊断。③ 阶段二 · UE5 场景交换包、运行端模板与零侵入 Web 像素流壳页：新建 `electron/shared/ue5SceneBundleContract.ts`（Babylon 左手 Y-up 米 ↔ UE5 左手 Z-up 厘米精确循环偶置换、四元数/欧拉角与万向锁处理、`Ue5SceneBundleManifest` v1、61 项 EFF→Niagara 映射与安全路径/MQTT 脱敏）、`ue5BundleExportService.ts`、`ue5EngineConfiguration.ts` 与 `ue5ExportIpc.ts` 实现零 UE5 引擎依赖自包含场景包（目录/ZIP）导出；新建独立 UE 5.4/5.5 运行端模板工程 `ue5-runtime/`（含 `ZendingTwinBridge` C++ 插件骨架、Python 自动化导入脚本与 Pixel Streaming 2 启动脚本）；新建独立构建的 Web 像素流壳页 `src/ue5-player/` 与 `vite.ue5-player.config.ts`（100% 复用 `digitalTwinInteractionProtocol.ts`，含 `Ue5FallbackStateMachine` 支持超时/满载/断连无缝回退 Babylon Web Viewer 及双轨切换）；在 `DeploymentExportDialog` 与 `DigitalTwinPublishDialog` 新增 4K 运行档位（默认 `balanced`）、DIST 自动合批优化与 UE5 场景交换包/双轨发布入口。新增 `test:4k-quality` 与 `test:ue5`（共 6 个测试文件）纳入 `core` 测试组，新增 `npm run build:ue5-player` 构建入口并刷新 [docs/test-inventory.md](test-inventory.md)。

- 2026-12-31：完成桌面 3D 编辑器智能体 × GIS 全链路深度融合与 4 项存量冲突修复（100% 复用既有 11 项功能码，存量离线 `.lic` 免重签解锁；智能体保持异步懒加载分包，发布态 Web Viewer 0 字节智能体代码污染；无 GIS 旧场景保持零字段漂移）。① 知识库 `'gis_spatial'` 领域打通与上下文/IPC 增强：修复 `scripts/generate-agent-knowledge-index.mjs` 将 `'gis_spatial'` 置为首条分类规则（消除首段“米制”截胡）并将单文档切片上限由 3 节提升至 10 节，重编 `builtinDocsKnowledgeChunks.ts` 并在 `CORE_REDLINE_KNOWLEDGE_CHUNKS` 补充 GIS 核心红线；同步扩展 `EditorAgentKnowledgeCategory`、`search_editor_knowledge`、`EditorAgentKnowledgeDialog`、按需 `gisSummary` 场景上下文、`SceneViewPanel` `runtimeTelemetry.gis` 视口遥测透传、`'gis'` 动态工具域与本地离线确定性回退；升级 `gis:listPlatformLayers` IPC 在存在绑定 `projectId` 时并行请求中台 `POST /api/v1/gis/public/projects/overview`（异常静默降级 `null`），一次调用拿齐托管图层与园区 `projectGeo` 锚点。② 新建 GIS 实景配准引擎 `sceneGisCopilotEngine.ts` 与 `GisSetupPreviewCard`（完整闭合双进程 8 处强类型卡点，新增快捷动作 `gis_scene_setup`「🌍 GIS 实景配准」）：实现 `inspect_scene_gis_and_platform_layers`（L0）、`preview_scene_gis_setup_plan`（L1，支持显式或同步中台 `projectGeo` 锚点、底图预设/中台图层自动 `tmsFlipY` `{-y}` 装配与本地离线图层 `publishedUrl` 回填、优先 `environment` → 回退 CAD → 回退静态厂房主体三级包围盒自动地基挖洞与 3D Tiles 压平、NOAA 真实物理太阳角计算、GeoJSON 提取 `LightWallFence` 光墙围栏及经纬度↔米制双向换算）与 `apply_scene_gis_setup_plan`（L2，遵守 `maxEntitiesPerConfirm` 配额与预览态无损拦截，将锚点/图层、太阳角与光墙生成打包为单条复合原子 `Command`，支持一次 `Ctrl+Z` 全部回滚）。③ 四大既有智能体引擎协同升级：`publishReadinessAuditor.ts` 识别室外 `geo-wgs84`/`geo-gcj02` 遥测车辆拦截误标 `static` 烘焙黑残影，新增 `'gis_publish'` 上线守门并将 GIS URL `user:pass@` 纳入一键脱敏；`twinWiringEngine.ts` 支持批量为普通载具模型与 `deviceSpawner` 装配单步可撤的室外 GPS 遥测与电子围栏并引导零 Broker「GPS 轨迹一键试跑器」；`cinematicsPatrolEngine.ts` 修复无 `.zip` 包场景地理开场被禁用问题，自动联动生成可运行的 `'gis-fly-in'`；`sceneOptimizationAdvisor.ts` 在启用 GIS 时豁免 `4000m` 室内视距告警，并基于 `runtimeTelemetry.gis` 提供 3D Tiles 低 SSE/高缓存单步收敛动作 `tune_gis_streaming_budget`。新增 `tests/editor-agent/gisAgentIntegration.test.ts` 纳入 `test:editor-agent` 与 `core` 测试组，同步更新 [docs/gis-integration.md](gis-integration.md) 与 [docs/test-inventory.md](test-inventory.md)。

- 2026-12-30：完成 3D 端 GIS 融合全链路 13 项 P0 缺陷清零与 7 项 P1 体验细化（全部新增运行时与覆盖层均按需动态 `import()` / `React.lazy` 懒加载，严控 Viewer 首屏主包体积，零触碰跨仓 `digitalTwinBridgeProtocolCore.ts`，旧场景零漂移）。① 室外 GPS/北斗与电子围栏全链路闭环：`InspectorPanel` 为普通非专用模型放开 GPS 配置与车头朝向轴校准（默认关闭不写 JSON）；统一 AGV/非 AGV 朝向默认并隔离专用设备本地位移驱动；修复静态模型未就绪基线污染与产生器异步期原位闪现；支持嵌套父节点世界矩阵换算与 `collectLightWallFenceGeofences` 嵌套父节点/隐藏祖先过滤；修复下线/销毁/禁用漏清理、断流关轨迹漏清 `LinesMesh` 与首次上线已在围栏外不触发事件；在编辑器运行预览与发布 Viewer 挂载按需懒加载「电子围栏告警胶囊」（`GisGeofenceAlarmPill`）联动 3D 红色呼吸高亮与嵌入大屏 `event.geofenceTransition` 上报；新增零 Broker「GPS 轨迹一键试跑器」（`GisGeoTelemetrySimulator`）。② 视口 3D 测距/测面与撤点：新增按需加载的 3D 视口测量覆盖层（`GisViewportMeasureOverlay`，标记 `editorOverlay: true` / `doNotSerialize: true` 零污染场景与烘焙）；`GisPickMeasureHud` 接入 `geoTransform.ts` 测地距离与球面面积，新增 `'area'` 面积量测模式、撤点（按钮 + `Backspace` + 短右键）、`crosshair` 光标、切模式清点与 64 点上限提示。③ 底图退避重试、性能与工业滤镜：区分 404（120s 冷却）与 5xx/网络（5s→15s→60s 指数退避）并新增面板重试/刷新入口；`computeBasemapTilePlan` 增加安全扫描窗口消除高 `minZoom` + 大半径卡顿；修复在途下载 60fps 全量重算；新增可选工业滤镜（`original`/`dark-tech`/`tech-blue`/`grayscale`）与亮度/对比度微调，不透明底图关闭透明混合保护深度排序。④ 3D Tiles & GeoJSON 深度升级与相机适配：暴露 3D Tiles 真实根包围球与矢量包围盒实时同步 `gisCameraAdaptation` 修复隐藏底图加载倾斜摄影视角卡死；3D Tiles 支持 `visible=false` 延迟加载、SSE/缓存/`opacity` 原地热更新零重下、重试/重加载、带 query 无后缀 GLB `pluginExtension` 与非标准瓦片格式报错；GeoJSON 缓存投影热更新样式零重拉、补齐 `light-wall-fence` 内洞围栏与 `flat`/`extrude` 描边、超大多边形 Douglas-Peucker 安全抽稀、距离自适应高清点标签与截断统计、可选 `pickable` 点击弹出只读属性浮卡（`GisVectorFeatureCard`）；`SceneGisPanel` 补齐锚点/各图层一键聚焦、重试/重加载、重命名与完整编辑能力。⑤ `GisFlyInOpeningRuntime` 与双态联动：修复 `gis-fly-in` 切回 `package`、高分屏 DPR 缩放、GCJ-02 瓦片对齐、移除无谓 `crossOrigin='anonymous'`、支持本地离线瓦片、默认锚点留空跟随场景锚点、飞线中文标签 2D 碰撞避让、消除进预览首帧闪现及 `handoff` 3D 相机轻度俯冲衔接；中台图层支持桌面预览态拼 `platformBaseUrl` 与导出 DIST 保持站内相对路径双态 URL，`gisAssetIpc` 透传受控环境认证头、校验 `ApiResult.code === 0` 并加超时；`focusGeoPoint` 补齐 `command.result` ACK（含 `GIS_DISABLED`/`INVALID_PAYLOAD`）、未就绪暂存待 ready 执行及聚焦成功按需加载 `GisGeoFocusBeacon` 8 秒渐隐脉冲光圈与浮标。已新增 `tests/gis/gisRefinement.test.ts` 纳入 `npm run test:gis` 并刷新 [docs/gis-integration.md](gis-integration.md) 与 [docs/test-inventory.md](test-inventory.md)。

- 2026-12-30：完成 GIS Phase 3（3D 编辑器与 Web Viewer GIS 进阶能力）全链路交付（所有新增运行模块均按需动态 `import()` 懒加载，旧场景零行为变化）。① 室外 GPS / 北斗实时遥测驱动、轨迹与电子围栏告警：扩展 `DeviceSpawnerComponent` 与 `TelemetryBindingComponent` 可选 GPS 配置（`coordinateMode`、`geoFields`、`geoTrackEnabled`、`geoGeofenceAlarmEnabled`，默认 `'local-meters'` 不落盘）；新建 `gisGeoTelemetryDrive.ts`、`gisGeofenceEvaluator.ts`（含凹/带洞多边形射线法、进入/越界边沿事件追踪器及 `LightWallFence` / GeoJSON 围栏汇总）与按需懒加载的 `GisGeoTelemetryRuntime.ts`（WGS-84/GCJ-02 实时投影、无 `heading` 时位移推算防抖平滑朝向、轻量轨迹尾迹与电子围栏告警联动）；同步升级 `DeviceSpawnerInspector`、`TelemetryBindingInspector` 与 `HistoryReplayController`（兼容扁平 GPS/位姿历史快照并预热 GPS 驱动，实现时光回溯 v2 无缝还原）。② 动态地理飞行下钻开场（`'gis-fly-in'` 模板）：扩展 `sceneOpeningAnimation.ts`（100% 兼容旧 `'reference-huishan'` 与 `'package'`，目标经纬度缺省自动复用 `sceneSettings.gis.anchor`），新建按需懒加载的 `GisFlyInOpeningRuntime.ts`（Web Mercator 投影 + 发光弧形飞线 + 对数俯冲下钻 + 柔和淡出衔接 `savedPose`，离线无瓦片自动回退科技经纬网与内置国界/省界轮廓），接入 `SceneOpeningAnimationPanel`、`createSceneOpeningPlayback`、`useEditorOpeningAnimation`、`openingPublishPlan.ts`（SOURCE/DIST 透传）及 `PlayerApp`。③ 跨仓大屏联动 `focusGeoPoint` 与中台 GIS 图层快捷拉取：在 `digitalTwinInteractionProtocol.ts` 与 `DigitalTwinInteractionController.ts` 新增 `focusGeoPoint` 命令（不触碰 `digitalTwinBridgeProtocolCore.ts` 保持跨仓 SHA-256 一致，启用 GIS 时换算局部坐标并取消巡检/漫游后调用 `focusOnBounds` 平滑聚焦，未启用 GIS 或非法经纬度安全忽略并记诊断日志）；新增桌面受控 IPC `gis:listPlatformLayers` 调用中台 `POST /api/v1/gis/public/layers/options`，在 `SceneGisPanel` 支持一键填入底图 `platform-relative-xyz`（含 TMS `{-y}` 转换）、3D Tiles URL 与 GeoJSON URL。已新增 `tests/gis/gisPhase3Capabilities.test.ts` 纳入 `npm run test:gis` 并更新 [docs/gis-integration.md](gis-integration.md)。

- 2026-12-30：新增场景级 GIS 地理信息融合与实景底图全链路能力（`sceneSettings.gis` v1 契约，旧场景零漂移兼容，未启用时零运行时/首屏开销）。① 坐标转换与 B3DM 解析：新建 `electron/shared/geoTransform.ts`（WGS-84/GCJ-02 双向纠偏、双精度 ECEF→ENU 局部配准、Web Mercator 瓦片投影与 NOAA 真实太阳角计算）、`electron/shared/b3dmParser.ts`（OGC B3DM 解包与 `RTC_CENTER` 提取）及 `electron/shared/sceneGisContract.ts`（严格 URL 安全白名单与路径穿越阻断）。② 多源 GIS 原生渲染：按需动态加载 `SceneGisRuntime`，统一协调四叉树 LOD 瓦片底图（`GisBasemapRuntime`，支持在线 XYZ/TMS 预设、内网相对路径与桌面离线目录、多级祖先垫底、边缘径向柔化、厂房地基任意多边形挖洞与 VRAM LRU 淘汰）、多图层 OGC 3D Tiles 倾斜摄影（`GisTilesetLayerRuntime` + `ExternalTileset3DController` 增强，支持 `.b3dm`/`.glb`、ECEF 配准与地基压平）及 GeoJSON 矢量图层（`GisVectorLayerRuntime`，带洞耳切三角化、点/线/平铺/白模/光墙围栏，支持一键提取为可撤销 `LightWallFence` 实体）。③ 桌面受控资产与发布治理：新增 `gisAssetIpc.ts`/`gisAssetStore.ts` 支持本地离线瓦片目录预检、本地 `tileset.json` 授权及本地 GeoJSON 导入 `Assets/Gis/`（≤16 MiB）；接入 SOURCE/DIST 导出、完整性校验与跨机重定位（大体积离线目录/本地倾斜摄影不塞入压缩包，支持 `publishedUrlTemplate`/`publishedUrl` 自动改写或剥离告警）；新增 `electron/shared/gisRuntimeUrl.ts` 自动适配发布态外网子路径反代（补齐 `/digital-twin/` 或 `/editor/projects/` 前缀且防重复拼接）。④ 大视距相机与交互可观测性：新增 `gisCameraAdaptation.ts` 在编辑器与 Web Viewer 启用 GIS 时平滑扩展相机 `maxZ` 与 `upperRadiusLimit`（关闭自动恢复原 `camera.viewDistance`，完整保留既有相机键位、近裁剪保护与聚焦约束）；新增 `SceneGisPanel` 与视口 `GisPickMeasureHud`（经纬度拾取与 Haversine 测距），并在 `ScenePerformanceHud` 与性能复制报告中接入 GIS 指标（未启用时零额外渲染）。已新增 `npm run test:gis` 纳入 `core` 测试组并同步 [docs/gis-integration.md](gis-integration.md)。

- 2026-12-29：完成智能体 CAD 真图纸校准与「参考样板 `.scene.json` 学习」四项核心升级（全通用规则、零硬编码业务 ID、Viewer 保持 0 字节污染）。① 匿名块子图层穿透与机械碎零件过滤：在 `rawDxfExtractor` 与桌面生产路径 `cadReferenceStreamingDxf.ts` 双轨补齐 O(块定义数) 记忆化深度包围盒、`blockEnvelopes`、嵌套深度 `insertDepth` 与块内子图层/中文标注穿透（零增加渲染 draw call），屏蔽 `<0.35m` 机械紧固件/底脚碎块与上万个假建筑立柱误判，支持中文设备标注锚点提取。② 双立柱堆垛机默认轨道轴向与单/双侧交接站台复核：修正未显式声明 `modelForwardAxis` 或显式 `+z` 的标准双立柱堆垛机沿局部 `+Z` 轴端头基准（`start_end`）延伸，修复 Babylon 左手系 `+Z/-Z` 摆放与静态对齐偏置符号及半轨长原点补偿，并在 `cadWarehouseAudit.ts` 兼容“双侧全关（`showPlateA/B=false`）”与“靠堆垛机单侧关闭、外侧保留”两种交接站台真实工况。③ 中文标签优先参数拟合与官方模型名解析：扩展 `cadParametricFittingEngine.ts` 优先按中文/英文参数标签（解决辊道输送线 `width(长度)`/`depth(宽度)` 键名反转）、`mm/cm` 单位换算货格列数、多穿货架/新能源货架/RGV/围栏（薄宽保护）/提升机/移载机参数模板；在 `managedAssetPath.ts` 从 `Model-<id>-<官方模型名>-<hash>` 解析官方中文名，杜绝场景实例改名误导选模。④ 新增「参考样板场景（`.scene.json`）」校准闭环：新建 `cadReferenceSceneCalibrator.ts`、`cadReferenceSceneState.ts` 与 `referenceSceneFileValidator.ts`（严格 UTF-8/64MB/无空字节/对象校验），支持在抽屉选择本地 `.scene.json` 或一键学习当前场景，自动提取常用模型官方名、默认参数、地坪标高 `Y`、非 `1:1` 缩放（如 `0.01`）、主朝向与中文标注锚点并全链路透传至特征提取、选模推荐、摆放、对齐、审计、卡片重算与框选选模弹窗（`test:editor-agent` 扩展至 67/67 全绿通过）。

- 2026-12-29：增强智能体「DXF 立库 CAD 场景构建、交接站台挡板必查与发布资源复核」全链路能力。① 立库三大件专项识别与精准参数拟合：新建 `cadWarehouseRecognizer.ts`，扩展 `rawDxfExtractor`（递归展开嵌套 `INSERT` 块与循环自引用防护、AutoCAD MTEXT 格式控制码解码、SOLID 实心三角箭头提取与 `agvMapOrigin` 导出）及 `analyzeImportedCad`（沿父级链做水平面/倾斜/负镜像/零缩放切变校准与 Babylon 左手系偏航角精确公式 `ψ = 局部轴角 - CAD 世界方向角`），支持自动识别叉号货格拼接的横梁式货架排（含背靠背双深 `doubleDeepEnabled`/`deepSlotGap` 与 `columnCount`/`cellWidth`/`cellDepth` 拟合）、无块 0 层共线分段导轨拼接的双立柱堆垛机（拟合 `bodyLength` 且绝不误改载货台 `platformLength`/`platformwidth`/`platformHeight`）、配对平行双轨 + 7 顶点/SOLID 流向箭头 + 4 位数字编号的链条机，以及拓扑自动判定堆垛机上下架交接站台并默认关闭「显示挡板A/B」（`showPlateA`/`showPlateB = false`，普通输送段保持原值），同时保留图例、孤立编号与未匹配块为 `unresolved` 证据项绝不静默丢弃。② 立库场景复核、交接站台一键关闭与可视化入口：新建 `cadWarehouseAudit.ts`（`audit_warehouse_cad_scene` 与 `preview_fix_handoff_baffles`）及结构化业务卡片 `WarehouseCadAuditReportCard`（零虚假健康分），在本地确定性模式、离线回退与快捷工作流中完整呈现不合规交接站台名单、货架内置货格/点击绑定、图表立标、模型生成器、场景层级一致性、`unresolvedEvidence` 及须在视口/运行预览实测的待核验清单；在抽屉快捷工作流（`QUICK_COPILOT_ACTIONS` 新增 `cad_warehouse_audit`「立库 CAD 复核」与 `cad_fix_handoff_baffles`「关闭交接站台挡板 A/B」，与工具权限功能码严格一致）及立库预览/复核卡片中提供一键联动入口，经 `confirmToken` 人工二次确认后通过 `CommandHistory` 单步可撤销执行。③ 统一受控资产路径与发布守门员独立告警：新建 `managedAssetPath.ts` 统一区分真实桌面端合法受控绝对路径（`Assets/{Models,Compositions,Environments,Skyboxes,Images,Cad,LightingBakes,OpeningPackages,OpeningAssets}`、`SharedResources/{Assets,.babylon-editor}`、`Platforms/<64hex>/Projects/<id>/{Assets,.babylon-editor,Scenes}`、`.babylon-editor/{scene-model-versions,scene-model-sync,inspection-model-versions,data-platform-cache}`、`builtin-model-packages` 等，并在已打开工程时接入 `projectRoot` 跨项目根边界校验）与真正的项目外外部目录（桌面/交付/临时/跨项目目录、Windows 驱动器相对路径、UNC 路径与 `file://`），联合校验 `sourcePath` 与 `sourceUrl` 防止编码 `..`/控制字符/畸形 `editor-asset://` 绕过，避免合法桌面工程被误扣分或误报 `recoverModels` 风险；同时修复 `publishReadinessAuditor.ts` 在存在断链实体时静默吞掉 `chk_recover_models_risk` 的问题，确保断链阻断与外部路径风险独立报告。④ 权威知识库与规范同步：新增 [docs/cad-warehouse-modeling-workflow.md](cad-warehouse-modeling-workflow.md) 并同步内置知识库（对齐 0.4.39 `Ctrl+Shift+A` 与「📐 框选CAD区域摆模型」左键拉框弹窗选模说明）及 `tests/editor-agent/cadWarehouseWorkflow.test.ts` 回归测试。

- 2026-12-28：新增智能体「CAD 框选完成后先询问选择什么模型放入场景」交互闭环与指定模型放置引擎。① 框选完成即时询问弹窗：新建 `CadRegionModelPickerDialog`（遵循原生 `<dialog>` + `showModal()` 规范，支持 Esc 与外部轻退、首帧 `closedby="closerequest"` 手势边界保护直到打开后的首个新主左键 `pointerdown` 才同步解锁 `closedby="any"`、非原生 `closedBy` 回退路径左键与遮罩目标校验、`busy` 态阻断关闭与强关恢复、常驻复用切换 `event` 时 `resolvedForEvent` 派生零脏态加载守卫、按键冒泡隔离、滚动穿透保护、IME 合成期防误提交，以及 `evaluateCadRegionModelChoiceSubmitGuard` 与可见搜索结果统一的表单回车/主按钮禁用态前置校验）与纯目录模块 `cadRegionModelPicker.ts`；`useCadRegionSelection` 同步增加跨同步事件栈完成选区、等待期画布左键按下拦截与尾随 `mouseup`/`click`/`dblclick` 捕获吞噬（不误伤已打开弹窗内部控件），避免靠边拖拽松手触发弹窗瞬闪轻退或尾随点击/双击穿透误触底层画布实体；无论从抽屉顶部、底部、预览卡片还是视口 HUD 完成/重新框选，均不再绕过用户直接盲目执行自动摆放，而是立即弹出模型选择询问窗口，并行预扫描当前项目模型库（含场景已有模型兜底）与框选区 CAD 设备特征，置顶显示本区推荐模型，支持关键词搜索、设备大类筛选、直接挑选具体模型（支持双击直达）、按设备类别交由智能体自动匹配、3D 占位体块及自然语言补充要求对话。② 指定模型放置与空白选区兜底：`previewCadEquipmentPlacementPlan`、`ToolRegistry`、`AgentOrchestratorService` 与确认单全链路新增 `preferredAssetPath` / `preferredPlacementMode` / `preferredRotationOffsetDeg` 透传，优先按用户指定模型绑定（单组卡片覆盖优先级更高且原地重算零丢失）；当框选区未检出标准 CAD 设备块或闭合轮廓且用户明确选定具体模型或 3D 占位体块时，自动在框选区域中心按选框尺寸定位生成可预览、可确认、支持 `Ctrl+Z` 单步撤销的放入方案；预览卡片新增指定模型徽标与「换选模型」快捷重选入口，并新增 `test:editor-agent:browser` 真实 Chrome（Playwright）原生及非原生回退全链路拖拽/遮罩/回车回归入口。

- 2026-12-28：新增智能体「在导入的 CAD 图纸上直接框选区域并定向摆放模型」全链路能力。① 3D 视口 CAD 平面框选交互与实时覆盖层：新建 `cadRegionSelectionState.ts` 状态机、按需动态加载的 `CadRegionSelectionRuntime`（拖拽期单位几何原地缩放零重建，锁定态叠加悬浮尺寸铭牌，根节点与子网格严格 `editorOverlay: true` / `doNotSerialize: true` 零污染 `SceneDocument`、阴影与烘焙）及 `useCadRegionSelection` / `CadRegionSelectionHud`；在 `ScenePickingAndSelectionController` / `SceneRuntime` 新增任意标高水平面射线求交（`getHorizontalPlanePointAtCanvasPoint`），支持二楼抬高或旋转 CAD 图纸实时跟踪标高、与特效路径绘制/环境调整双向互斥、拦截双击防穿透及窗口级失焦/出界拖拽兜底，仅拦截普通左键拉框（右键旋转 / 中键与 Ctrl+左键平移 / 滚轮缩放全程畅通，Esc 优先取消框选），视口顶部安全区悬浮条（避让右上角方向罗盘）提供「俯视 CAD」「用智能体在此区域摆模型」「重新框选」「聚焦选区」「清除」一站式操作。② 区域精确裁剪与摆放引擎升级：在 `cadEquipmentExtractor` 新增 `clipSegmentToRegionBoundsXZ`（Liang-Barsky 线段裁剪，截短长输送线后自动丢弃超长整线标注防止模型超框）与基于 Sutherland-Hodgman 凸多边形精确裁剪的旋转 OBB 重叠判定 `isEquipmentFeatureInsideRegionBounds`（中心点命中或真实旋转 OBB 重叠面积 ≥ 40%），并将空间裁剪前置、编号认领后置至最终入队阶段杜绝框外设备抢占编号；`previewCadEquipmentPlacementPlan` 支持 `regionBounds` 过滤并纳入独立 `planId`/`rootFolderId` 哈希，支持连续分区域累加摆放、防冲突编号与各自独立 `Ctrl+Z`/`Ctrl+Y` 撤销重做，并在首次与卡片重签 L2 二次确认单中一致展示框选范围与归属分组。③ 智能体全链路上下文与卡片交互：通过 `sceneContext.activeCadSelectionRegion` 自动注入框选区域至 `ToolRegistry`（多张 CAD 场景下自动锁定框选目标 CAD 与选区，`ignoreActiveRegionSelection: true` 可切回全图）与 `AgentOrchestratorService`（对话域路由、LLM 系统提示词及本地确定性回退全链路支持区域摆放、区域设备只读识别与“全图/忽略框选”显式覆盖）；在 `EditorAgentDrawer`、`EditorAgentHost` 与 `CadEquipmentPlacementPlanCard` 新增「📐 框选CAD区域摆模型」、已框选区域上下文条、以及卡片内「重新框选区域」「切回全图摆放」（自动重置区域筛选并刷新全图 `planId`）联动入口。

- 2026-12-28：升级智能体「按 CAD 摆放模型设备」的自动推荐、即选替换与 3D 场景区域高亮定位体验。① 全源模型采集与多维自动推荐：合并项目模型库 `assets` + 本地工程 `localAssets` + 当前场景已有 `modelAsset` 模板作为候选池，升级 `matchModelAssetsForCadGroup` 支持工业设备中英词根/拼音缩写（如 `ddj`/`ssx`/`tsj`/`hj`/`jxb`）、中文双字词滑窗、区域上下文语义及外廓尺寸/长宽比契合度联合打分，确保非空模型库下每个设备组均自动选出最佳推荐模型并标记置信度（高置信推荐 / 近似推荐待核对 / 已手动替换）。② 明确空间区域划分：在 `cadEquipmentExtractor` 中按“闭合 `ZONE` 分区框 → 图纸区域标题 `TEXT`/`MTEXT` 就近归属 → 九宫格空间方位（如 `图纸西北区`）+ 米制坐标范围”三级规则为所有设备生成明确区域标签，并在预览卡片顶部提供空间区域导览条。③ 3D 视口区域与设备轮廓实时高亮聚焦：新增按需加载的 `CadPlacementRegionHighlightRuntime`（标记 `editorOverlay: true` 零污染 `SceneDocument`、阴影、烘焙与面数统计）并接入 `ViewportDiagnosticBridge` 与 `SceneViewPanel`，点击卡片区域或设备组的「在场景高亮定位」即可在 3D 视口绘制发光区域地垫、立体双层围栏、悬浮区域铭牌及每一处待摆设备的真实 OBB 轮廓与朝向箭头，同时平滑移动镜头俯视聚焦该区域，关闭抽屉或完成摆放后自动清理。④ 卡片即选即替换：新增模型库语义搜索过滤框与 Top 推荐候选一键替换胶囊，下拉替换模型、修改朝向或开关自动调参立即自动刷新方案并作废旧 `confirmToken`。

- 2026-12-28：落地 3D 编辑器智能体「CAD 驱动场景构建 3.0」（零新增授权码，平滑复用 `agent.cad.build`、`agent.parametric`、`agent.tools.write`，保持 Web Viewer 0 字节零污染）。① DXF 块名透传与设备特征提取：在 `cadReferenceCore` / `cadReferenceStreamingDxf` / `rawDxfExtractor` / `analyzeImportedCad` 全链路透传原始 DXF `BLOCK` 块名，新建 `cadEquipmentExtractor.ts` 支持块级归组、未建块多段线 OBB 尺寸与主轴朝向计算、9 类细粒度设备语义识别及邻近 `TEXT`/`MTEXT` 设备编号（`SRM-01`/`CV-102`）与尺寸/层列标注（`L=12500 W=1200 6层`）解析。② 模型 ↔ CAD 双向高精度对齐：新建 `cadModelAlignmentEngine.ts`，结合 Babylon 视口实时世界包围盒自动抵消偏心 Pivot 原点并支持 4 种模式（厂房外框 9 锚点对齐、多台设备一对一吸附 CAD 轮廓、按功能分区对齐、CAD 反向对齐主模型）及 90°/180° 朝向偏置；优先联动调整参数化模型参数匹配 CAD 轮廓，非参数化模型默认不动 `scale` 仅高亮提示尺寸差（勾选显式开关才缩放），支持 `audit_cad_scene_alignment` 贴合度核验与单步 `Ctrl+Z`/`Ctrl+Y` 撤销重做。③ 按 CAD 图纸摆放真实模型设备与自动调参：新建 `cadEquipmentPlacementEngine.ts` 与 `cadParametricFittingEngine.ts`，实现项目模型库多维智能打分 Top-5 推荐、未匹配设备组默认标记「待指定模型（跳过）」并支持在交互卡片内下拉挑选真实模型或 3D 占位体块、增量防重叠跳过与唯一资产号去重分配；摆放模型严格复用 `createModelEntity()` 完整保留 `dataDrivenConfig`/`telemetryBinding`/`builtInSlotBindingConfig`/`layerChangePlatformBindingConfig`/`runtimeCapabilities`/`metaExtensions` 并联动触发内置货格与换层平台副作用（同步补齐原 `applyCadEnvironmentPlan`）；支持摆放前自动拟合及对场景已有模型执行「按 CAD 尺寸拟合参数」（`preview_fit_parameters_to_cad`）。④ 安全门禁与交互预览：在 `AgentConfirmationService` 登记新 L2 工具权威功能码与 `maxEntitiesPerConfirm` 配额校验；新增 `CadAlignmentPreviewCard` 与 `CadEquipmentPlacementPlanCard`（支持卡片内微调/选模原地刷新并自动作废旧 `confirmToken`）、快捷副驾驶按钮「模型对齐 CAD」与「按 CAD 摆模型设备」及 `tests/editor-agent/cadSceneConstruction.test.ts` 全链路回归单测。

- 2026-12-28：对齐数据中台智能体多模型网关配置体系并增强 HTTP 401 鉴权诊断与交互体验。① 多网关与协议对齐：扩展 `AgentModelConfigStore`、`AgentOrchestratorService`、`AgentKnowledgeBase` 与 `EditorAgentModelConfigDialog`，完整支持多网关台账管理（新增、编辑、设默认、单行测连通、删除、主备容灾模型关联且向后兼容单配置快照），对齐数据中台 `NONE` / `BEARER` / `API_KEY_HEADER`（默认 `api-key` 头并支持自定义请求头名）三类鉴权方式与 `OPENAI_COMPATIBLE` / `OLLAMA_NATIVE` / `AZURE_OPENAI` / `ANTHROPIC_COMPATIBLE` 四类协议、三段超时与能力开关，未带 `/v1` 后缀自动补齐且遇 `max_tokens` 400 自动无参重试。② 401 防呆与排障：新增 API Key 明文显示/隐藏核对按钮、自动剥离重复 `Bearer ` 前缀与包裹引号、实时拦截误粘贴 `****` 脱敏掩码并校验跨源站凭据防外泄，支持一键调用网关 `/v1/models` 在线拉取可用模型列表，并在连通性测试结果中回显实际探测 URL、脱敏鉴权头摘要与 401 一键切换鉴权方式重测入口（`test:editor-agent` 扩展至 31 项全绿通过）。

- 2026-12-26：新增独立商业离线授权的数字孪生 3D 编辑器 AI 智能体（产品码 `zending-3d-editor-agent`，`CDP-LIC-V2` Ed25519 X.509 SPKI 原文实时验签，与基础编辑器 `zending-3d-editor` 物理隔离，支持 `AGENT_STANDARD`/`AGENT_PRO`/`AGENT_ENTERPRISE`/`CUSTOM` 11 项功能码与配额校验；未授权时悬浮球、面板与快捷键零 DOM 隐身，激活后免重启实时解锁）。① 主进程与安全编排：在 `electron/editor-agent/` 实现 `safeStorage`/AES-256-GCM 加密的多模型主备熔断网关（硬拦云元数据 IP 防 SSRF）、`<tool_output trust="untrusted_data">` 防注入包裹、雪花 Long ID 字符串强校验、`sessions/<sessionId>.json` 独立分片会话与审计日志、编译 62 篇 `docs/` 指南 + 工程级隔离私有台账的词法/Embedding 双路 RRF 知识库，以及绑定 `sceneSessionId` 的一次性 `confirmToken` L1 单卡挂起人工二次确认机制。② 八大核心领域能力（全量严守米制契约 `1.0 = 1m` 并经 `CommandHistory` 支持单步 `Ctrl+Z`/`Ctrl+Y` 撤销重做）：CAD 环境搭建 2.0（卡片内交互式图层/资产重映射、门洞切墙、可仿真 `AgvSpawner` 路网、安全光墙与多层标高）、参数化调整与 `ParametricWorkbench` 双视图常驻规则起草、接入 `SceneViewportDiagnosticBridge` 实时渲染遥测的模型/场景优化与浮空/幽灵重叠/穿模体检修复（零虚假健康分、零触碰默认关闭实验开关）、智能 1D/2D 矩阵阵列与唯一资产号递增、基于离线同步缓存的产线部件/巷道/中台大屏/爆炸图与特效 v2 装配、区域视角/自动巡检/漫游出生点/开场动画导演、混合烘焙预检与发布导出守门员，以及 3D 视口离屏截图多模态识图。③ 按需分包与门禁：全部重型 UI、13 类业务卡片与领域引擎拆入 `React.lazy` 异步分包，发布态 Web Viewer 保持 0 字节智能体代码；新增 `test:editor-agent`（28 项套件）纳入 `core` 测试组并通过类型、ESLint、编码与双端构建校验。

- 2026-12-26：新增照片级写实环境渲染与闭环 FPS 性能优化（保持旧场景零漂移、不破坏现有逻辑与离线 GI 签名）。① 写实画质与后期管线：新增 `materialRealismEnhancer.ts` 为环境与设备 PBR 工作副本统一开启 Specular AA 与可分级各向异性过滤（严格隔离只读源材质与 lightmap/IBL/NEAREST 贴图）；`SceneShadowRuntime` 接入 Babylon 原生 PCSS 接触硬化软影（`shadows.softShadowMode: 'pcss'`）与单图阴影边界衰减；新增 `SceneSsrRuntime` 按需懒加载 Babylon 原生屏幕空间反射（`appearance.ssrMode: 'balanced' | 'high'`，自动绑定 IBL CubeTexture 越界回退，并在核显/性能档自动降采样或安全暂停）；`SceneAppearanceRuntime` 扩展 KHR PBR Neutral 色调映射、防色带 Dithering、Sharpen 锐化、Vignette 微暗角、ColorCurves 饱和度与可调 Bloom 阈值/分档缩放，并通过 `SceneSsrRuntime.reattachAfterUpstream()` 与 `SceneSsaoRuntime.syncActiveCamera()` 在 SSAO2 单独重建、预算降档、SSR 首次异步懒加载竞态、上下文恢复、相机切换及透视/正交模式切换（同步刷新 `ORTHOGRAPHIC_CAMERA` defines）下严格维持 `SSAO2 → SSR → Bloom/Sharpen → FXAA` 管线与观察者顺序；新增三套独立工业写实预设（「写实日光厂房」「照片级金属展厅」「写实工业夜景」），接入快捷面板、高级外观面板及 Viewer 能力清单（`pcss-v1` / `ssr-v1` / `realistic-post-v1`），并对齐仓储「标准」档对 PCSS/SSR 的清理与 `detectWarehouseQualityTier` 边界识别。② 性能与 FPS 提速：新增闭环自适应调速器 `FrameRateGovernor`（EMA 帧耗时滤波、滞回防抖、外改让权与相机运动瞬时降分辨率协同），接入编辑器与发布 Viewer 大场景三档性能联动（同步调度动态阴影分频、SSAO2/SSR 预算、Bloom 缩放、材质各向异性与可选 BVH/GPU 拾取），并优化阴影与天空盒热路径消除稳态帧每帧字符串拼接与临时分配。新增 `test:realistic-fps` 纳入 `core` 回归并通过真实 WebGL2 探针校验 SSAO2/SSR/Bloom/FXAA 重建与切相机管线序；大型真实工程的实机 GPU/Electron 帧率提升仍需在现场硬件环境复测。

- 2026-12-25：升级涂装线产生器「小车额外间距」（`drive.vehicleGapMeters`，单位：米）为**实测全车身外廓基准 + 自适应最大净空上限**。① `PaintingLineRig.attach()` 在静止装配坐标框内沿 `+X` 前进轴实测全车身外廓总长 `outerLengthMeters`（如真实小车模型约 `3.616 m`，替代原仅按 `3.12 m` 轮轴中心距估算，消除约 `0.50 m` 隐性吃空误差）；② `PaintingLineTrafficGraph.getStopperBufferLengthMeters()` 计算停止器向上游追溯至最近 `ST`/`DC` 的专属缓冲长度，`PaintingLineStopperTrafficController.getQueueSpacingMeters()` 在空间充裕时保持 `outerLengthMeters + vehicleGapMeters`，区间较短或队列较密时自动压缩至 `[outerLengthMeters, outerLengthMeters + vehicleGapMeters]`（跨不同停止器紧邻排队同样自动压至最小外廓贴合不穿模）；③ 未传 `outerLengthMeters` 的纯控制器调用保留既有回退兼容；状态栏与 Inspector 面板说明同步更新，补充真实 GLB 外廓实测与自适应缩小单元测试。

- 2026-12-25：新增涂装线小车行驶箭头特效（`paintingLineGenerator.motionArrows`，默认开启）。① 共享着色器抽离：将 `ARROW_STYLE_UNIFORMS`、`SURFACE_ARROW_VERTEX_SOURCE`、`SURFACE_ARROW_FRAGMENT_SOURCE` 从 `ConveyorSurfaceArrowRenderer.ts` 迁移到 `ConveyorArrowShaders.ts` 并原样再导出，堆垛机/RGV/升降机/输送线复用不变；② 配置与面板：新增 `paintingLineMotionArrows.ts` 配置模型与 `SceneSerializer` 严格校验（旧场景缺失字段内存补齐默认、不自动写盘），在 `PaintingLineGeneratorInspector` 新增「行驶箭头特效」分组，支持特效库箭头卡片拖放切换 10 款 SDF 样式及颜色、发光强度、透明度、宽度、高度偏移、前瞻长度、间距、速度与呼吸参数调节，完整支持撤销/重做；③ 曲线轨道渲染与调度：新增 `PaintingLineMotionArrowRenderer`（按路线缓存双侧条带几何、行驶中仅更新 shader uniform、支持开放裁剪与闭合环线跨接缝无缝回绕、停驻/离站 `120 ms` 淡出销毁），已接入 `PaintingLineTrafficRuntime`（仅 `moving` 状态显示、同路线多车跟驰自动裁切避免重叠）与 `PaintingLineGeneratorRuntime`（按实际位移方向显示，支持往返反向与闭合环线），并排除阴影与手动漫游碰撞；新增 `tests/runtime/paintingLineMotionArrows.test.mjs` 与编辑器序列化/撤销集成测试。

- 2026-12-24：修复发布版涂装线停止器出现平行偏移副本及立标偶发不可见/懒加载失败不重试的问题。① `ModelAssetRuntimeController.normalizeModelContentOrigin` 改为仅平移 `model.contentRoot`，不再遍历平移 `model.root` 下的外来子节点，避免发布版大 GLB 下载完成前已挂载的停止器 `pinMesh`/`pickMesh` 被整组带偏而文字立标与聚焦包围盒仍在原位；② `PaintingLineStopperInteractionRuntime.syncLabels` 在 `mapRoot` 禁用态提前返回且不污染 `hasSyncedLabels` 与矩阵缓存，修复初始禁用后再启用时立标停留在世界原点被视锥剔除的问题；③ `loadPaintingLineRuntime` 与 `loadPaintingLineDeclarations` 在加载失败时清理 Promise 缓存并捕获调用侧拒绝，允许网络抖动后重试。

- 2026-12-24：涂装线道岔（DC）文字立标同步抬升至控制点上方 2.2 m——编辑态 ST/DC 覆盖层中 ST 与 DC 立标统一使用 `PAINTING_LINE_DEVICE_LABEL_HEIGHT_OFFSET_METERS`（原常量 `PAINTING_LINE_STOPPER_LABEL_HEIGHT_OFFSET_METERS` 更名，值保持 2.2），运行态停止器交互立标同步引用该共享常量；圆球标记（+0.7 m）、引线及拾取/选择行为不变。

- 2026-12-24：涂装线停止器文字立标抬升——立标中心由线体控制点上方 1.2 m 抬至 2.2 m（`PAINTING_LINE_STOPPER_LABEL_HEIGHT_OFFSET_METERS`），编辑态 ST/DC 覆盖层与运行预览/发布 Viewer 的停止器交互标记同步生效，使立标底边高于线体梁柱钢构顶部，减少与模型内梁柱重叠；停止器橙色圆球（+0.7 m）与引线位置不变，道岔（DC）标记与立标（+1.2 m）保持原高度，拾取、高亮与聚焦逻辑不变。

- 2026-12-23：虚拟货格点击高亮与聚焦升级为场景级可配置能力（`SceneSettings.slotInteraction`），编辑器运行预览与发布 Web Viewer 同步生效。① 配置与面板：在场景设置面板新增「虚拟货格高亮与聚焦」（`SceneSlotInteractionPanel`），内置「科技青蓝（默认）」「琥珀警示」「翡翠透视」「经典兼容（原版）」四套预设及自定义调节，支持遮挡模式（真实遮挡 / 半透明透视 X-Ray / 穿透置顶）、边框与填充双色解耦、毫米级边框粗细与光晕扩散、外光晕开关/强度、可选呼吸脉冲及聚焦视角/俯仰角/距离倍率/上下限/过渡时长与中台搜索联动开关，支持独立快照撤销/重做与一键恢复默认；旧场景未配置该字段时零漂移加载（不补写键、`hasSceneDocumentChanges === false`），运行态自动采用新版默认体验。② 渲染重构：高亮线框改为单 Mesh 无缝拼接（1 Draw Call，消除 8 角缺口与小格糊块），新增零 `GlowLayer`/零 FrameGraph 阻断的多层高斯衰减软边光晕网格，支持真实深度遮挡与 X-Ray 双遍透视。③ 拾取与聚焦修复：修复非连续薄实例货格包围盒与禁用/隐藏内置货格拾取问题，新增货格正面法向智能对齐、先倍率后 `[min, max]` 距离钳制及透视防钻地保护，并统一编辑器运行预览与发布 Viewer 的货格选区清除与外部 `command.focusAsset` 聚焦策略。已新增 `test:slot-interaction` 纳入 `core` 测试组；真实 WebGL 画面与 Electron 实机交互需在图形环境复核。

- 2026-12-23：涂装线提升机采用方案 B 声明式接入——提升机模型包 `meta.json` 增加 `dataDriven: { device: { devType: 'lift_tz' }, fixedNodes: [] }`（本地 `SharedResources/Assets/Models/Model-2127948109300957186-涂装线提升机/meta.json` 已更新，并用官方 `refresh:model-assets` 限定 `BABYLON_MODEL_ROOT`/`BABYLON_MODEL_FILTER` 只刷新该条索引，`asset-index.json` 144 项中仅此 1 项变化）。此后通过 `createModelEntity` 新拖入/新建的提升机实体自动带启用的 `lift_tz` `telemetryBinding`、自动从模型阵列剥离为独立模型；默认绑定不落 U/D 字段，运行时由 `resolvePaintingLineLiftConfig(entity, scene)` 按断口拓扑与位置动态自动匹配（手动配置的 U/D 优先），移动到新断口也跟随布局。`isPaintingLineLiftModelSource` 仅凭 `dataDrivenConfig.device.devType === 'lift_tz'` 即可识别，不再依赖目录名/文件名含 `涂装线提升机`/`TZTSJ`。Inspector 提升机 U/D 留空但自动匹配成功时不再误报“请配置停止器”，并提示实际自动匹配到的 ST 编号。注意：`SharedResources` 为本机/数据平台镜像（gitignored），跨机器同步或防数据平台覆盖需在上游源模型包 `2127948109300957186` 同步写入同一 `dataDriven`；已保存旧实体的 `modelAsset` 快照不含 `dataDrivenConfig` 时不自动变化，若后续刷新资产使其获得 `dataDrivenConfig`，重开场景会按序列化器既有规则为缺 `telemetryBinding` 的实体补 `lift_tz` 默认绑定。新增方案 B 单元/序列化回归测试（`paintingLineLiftTraffic` 共 14 项）。

- 2026-12-23：涂装线提升机强化“由 `ZYF_EQ_TZTSJ_Axis1_Lift_Carriage` 机械节点直接承载小车升降、机械零件与小车同步运动”。① 载货台驱动改为按当前父节点与 owner 世界矩阵由目标 owner 标高直接解算局部坐标并 `copyFrom` 绝对定位、立即同步世界矩阵（重复调用幂等无漂移），写入前自动解除冻结世界矩阵；配重按 `-0.5×` 载货台位移绝对联动并收紧上限至地面以上 `7.65 m` 避免进入顶驱机构区。② 每帧先驱动 `ZYF_EQ_TZTSJ_Axis1_Lift_Carriage` 并读回其实际达到的 owner 轮轴标高，梯内小车 `rig.apply` 直接使用该机械节点实际高度，使小车垂直位移在结构上严格等于载货台节点位移（不再依赖两套平行计算事后对齐）。③ 显式 `lift_tz` 绑定启用但上下游停止器留空时按断口自动匹配兜底补齐缺项（运行时解析、不写回文档）。新增 `InstancedMesh`（共享实例路径）+ 非均匀缩放 + 初始冻结矩阵同步回归测试与缺 U/D 自动匹配兜底测试（`paintingLineLiftTraffic` 共 13 项），并在完整 `SceneRuntime` 与真实 Chrome WebGL 下验证载货台机械零件实际渲染移动与多实例隔离。

- 2026-12-23：涂装线整体回路接入“涂装线提升机”（模型包 `Model-2127948109300957186-涂装线提升机`，载货台节点 `ZYF_EQ_TZTSJ_Axis1_Lift_Carriage`、配重 `ZYF_EQ_TZTSJ_Axis2_Counterweight`，MQTT 设备类型 `lift_tz`），补齐线体断口处小车跨层与地面装卸闭环。① 参数配置：提升机模型在 Inspector“数据驱动”区自动识别为 `lift_tz`（设备号缺省取 `modelAsset.assetCode` 如 `ECB1`，支持覆盖、`sourceId` 与启用开关），可关联上游停止器与下游停止器（`ST` 可搜索下拉），提供“自动匹配断口停止器”（业务图到达侧死端 `ST` 为上游、出发侧源头 `ST` 为下游，按断口中点贴近提升机位置配对），以及转运模式（自动/上下层切换/地面装卸循环）、载货台升降速度（默认 0.5 m/s）、地面装卸停留（默认 8 s）与地面高度偏移；支持撤销/重做、保存重开、序列化与发布透传，旧场景未启用时不自动写入 `telemetryBinding`、打开旧文件不写盘。② 两类场景与上下游停止器权威：`stopper_tz` 上游停止器 `occupiedSkidNos` 移出车辆触发进车（携带车号、`occupiedSkidWorkpieceTypes` 车型与 `occupiedSkidPaintColors` 颜色），不再在上游死端因无出边误删小车，也不再在下游凭空重刷；下游停止器上报同车号且归属确认后交接回该停止器 `queued` 队列（交接位置与标高连续零跳变），车型与颜色随即采用下游停止器数据；自动模式下上下游停止器标高不同走上下层切换（如 8.597↔4.207 轮轴标高），标高相同走地面装卸循环（小车降到货底贴地的地面轮轴标高、停留装卸后抬升回线体层位再出车）；提升机忙碌时新放行车在上游按间距等待排队，下游迟迟未登记有超时清理兜底。③ `lift_tz` 仅作辅助动画参考：`lowerInPosition`/`upperInPosition` 调制待机轿厢层位，进出车与升降/地面装卸时机始终由停止器与可配置计时推进（`carInStart`/`carOutStart` 仅作进出车速度参考与地面提前出车提示，断流或缺报文不锁死）；Inspector 实时显示运行阶段、当前车号与四个辅助点位值。④ 阵列隔离与运动学：生效提升机（及引用其为源模型的副本）在运行时同步、编辑态薄实例计划与持久化快照中统一剥离 `modelArrayInstance`，改走独立模型加载以单独驱动各自载货台与配重，禁用后可逆恢复；载货台轮轴参考点局部 Y 偏移取 0.3775 m（GLB 静止 8.22+0.3775=8.5975 与线体上层标高一致），配重反向联动并限制在机架安全行程内；提升机内小车沿上下游停止器连线直线轨按当前轿厢轮轴标高摆四轮刚性姿态，复用同一 `PaintingLineRig` 与 `PaintingLineCarrierBatchRenderer` 合批不闪模，轿厢/配重同时纳入 `MotionStaticBatchRuntime` 运动节点排除；提升机逻辑连接并入业务图下游可达 BFS，跨提升机的重复车号归属判定正确。新增纯状态机、真实 GLB 几何、`SceneRuntime` 阵列剥离/恢复及端到端 `lift_tz`+`stopper_tz` 回归测试并纳入 `test:painting-line`。

- 2026-12-22：按压测审查路线全面落地 Babylon 9.12 运行时与遥测链路性能优化（Wave 0 ~ Wave 3），严格保持全部既有功能与旧场景兼容，新增可选优化开关保持默认关闭：① 探针与阴影止血：在 `telemetryPerformanceStages` 与 `SceneRenderPassDiagnostics` 补齐表面箭头/运动箭头与渲染管线阶段计时；排除四类运动箭头投影，拆分 `static`/`carrier` 抑制版本并改为增量卸载/恢复阴影与透光队列，静态货箱批次经 `locatorFetchBatchVersion` 认证进入 `HybridShadowCache` 并在版本递增时失效重绘；② 输送机箭头与动态货物瘦身：`ConveyorSurfaceArrowRenderer` 移除每帧 `JSON.stringify` 与启停抖动，`ConveyorSurfaceArrowSystem` 复用帧容器与绑定缓存；`GeneratedModelOutputController` 去重签名与呈现刷新、静止货物跳过 `computeWorldMatrix(true)`；`conveyorDriver` 与 `SceneLocatorController` 建立 `O(1)` 拓扑与槽位索引，`SpecializedTelemetryRuntime` 改为帧首单次分桶（严守 `hclift -> shuttle -> rgv` 序并保持 `hclift` 断流高度续期）及驱动前桶内刷新，跳过冲突码重复全扫并消除 `Map` 展开拷贝；③ 涂装线与设备驱动优化：`PaintingLineTrafficRuntime` 单帧增量合并与固定目标小车复用池，`PaintingLineCarrierBatchRenderer` 增加模板版本缓存与同模式 Swap-and-Pop 原地增删；`agvMap` 空间网格与 `agv`/`stacker`/`shuttle`/`hclift`/`robot`/`rgv` 节点缓存及静止早退；④ 库存合批、IPC 与收尾微优化：`LocatorFetchRuntime` 支持 `clearSuppressedCells: true` 单次重建、`freezeWorldMatrix` 与跨排引用计数共享冻结材质池（保留 `makeGeometryUnique()`），`SceneLocatorFetchController` 实现同指纹单飞与并发多排合并补发；Electron MQTT IPC 新增 16ms/64 条保序微批（单条保持 `message`、多条 `message-batch`，状态/日志/断开前先冲刷），`isDuplicateSnapshot` 增加时序短路与零分配深等值，`telemetryRuntimeDiagnostics` 消除标量/时间滚动时的冗余 JSON 序列化，Inspector 移除 render 内 `.subscribe.bind(...)`；`createEngine` 按 `ActionManager`/监听状态动态同步 `skipPointerMovePicking`；`ViewportOrientationCompass`、`AgvTaskRouteHighlight`、`EffectDataRuntime` 完成低分配优化，`GeneratedCargoInstancePool` 纳入阴影监听白名单并优化 `standardLibrary()` 校验（默认仍关闭）。已通过 Node/NullEngine 定向回归与仓库 CI 质量门禁；真实诺力五期 `.scene.json` 重复设备码修正、六区高模 GLB 减面及真机 WebGL/GPU/Electron 帧率复测仍待现场环境验收。

- 2026-12-22：涂装线产生器支持按停止器报文 `occupiedSkidWorkpieceTypes` 配置多类型小车模型、按 `occupiedSkidPaintColors` 给所挂货物着色。新增 `skidTypeRules`（类型值→小车模型模板拖放槽，仅保存模板不导入场景实体，未命中回退共享 `defaultTarget`）与 `cargoPaint`（着色开关、默认颜色/保持原色、颜色编码映射规则、网格名/材质名匹配关键字，默认匹配材质「运输 1」所在货物本体）。两个扩展数组与去重后的 `occupiedSkidNos` 按下标对齐，支持数字或字符串；队列不变时改类型/改颜色也实时生效，跨站未被登记的行驶途中保持最近外观，车型切换仅重建该车模型实例。货物着色通过合批渲染器 `materialOverrides` + `materialVersion` 实现，不改源网格与共享材质、兼容 `InstancedMesh`、同色跨车共享材质与批次、不同色按材质分批并支持刚性归并，克隆材质由运行时统一缓存与释放。同步接入场景序列化/严格校验、撤销重做、SOURCE/DIST/导出资源遍历、文件授权与导入资产刷新。另修复合批渲染器材质/覆盖版本重建时从已抑制源网格读到 `layerMask=0`（须从 `originalStates` 取原值），以及 `rebuild` 未扩容分支先 `thinInstanceBufferUpdated` 后写 `thinInstanceCount` 导致实例数缩后升漏传尾部矩阵的既有顺序问题。已通过 Node 22 下 `npm test`（core）、`typecheck`、`typecheck:quality`、`test:entries`、分类/清单 `--check`、`lint`、`format:check` 及涂装线定向测试，并在真实 Chrome WebGL（RTX 5070 Ti D3D11）挂载生产 `SceneViewPanel`/`InspectorPanel` 完成 UI 拖放配置、本地 WebSocket MQTT 报文三字段驱动、多模型切换、红/绿/蓝货物着色像素与坐标校验及退出预览零残留验收；`test:painting-line` 中 `paintingLineGenerator.test.mjs` 仍有 6 个本机 `SharedResources` 模型包被替换后的基线失败（线体 `sourceGlbFile`/`scene.glb` 与实际 `scene_optimized_v2.glb` 不一致及新 GLB 轮距测量差），非本次引入。

- 2026-12-22：落地三项 P0 渲染性能优化（编辑态与运行态通用）：① `SceneSelectionHighlightLayer` 为 `DepthRenderer` 绑定零新增观察器的屏幕空间紧凑 NDC 包围盒裁剪列表（`getCustomRenderList`），局部选中实体（如默认选中的堆垛机）不再每帧全场景重绘深度图，并在清空选区时恢复并解绑；② `SceneLocatorController` 将货格列号标签改为编辑态选中时按需懒创建、取消选中或进入运行预览态立即释放（避免场景加载即常驻 725 个隐藏网格与 128×128 `DynamicTexture`），保留 `createLocator` 默认构造兼容性；③ `LedDisplayRuntime` 按 `VertexBuffer` 与底层缓冲身份缓存静态交错缓冲 UV 范围，消除每帧重复拷贝 `Float32Array`。

- 2026-12-21：在引擎运行时层优化 LED 动态屏幕渲染（无需修改 `.scene.json` 或模型包）。新增场景级共享图集缓存（`LedTextAtlasCache`）复用相同文案与样式的 `DynamicTexture` 与唯一测量 Canvas，并支持引用计数与有界 LRU 淘汰；扩展 `LedGpuScrollPlugin` 通过独立 UBO `ledUvTransform` 映射不同网格 UV 范围并仅在网格实际绘制时惰性计算滚动相位，移除每台 LED 各自的 `scene.onBeforeRenderObservable` 逐帧轮询（仅 MQTT 断流保留长文案期间按需启用单个场景级协调观察器）；运行态 MQTT 改字/改色改为原地换图复用材质与插件，避免重复克隆 PBR 材质、触发阴影签名失效及永久泄漏克隆的基底 `Texture` 包装；子节点查找限定为子树，阵列运行态代理跳过无效 `Box009` 几何检查并基于干净基底材质初始化，进入运行态时挂起隐藏宿主屏幕资源、退出时先恢复再重建编辑态批次。

- 2026-12-18：优化涂装线多车运行帧率，消除镜像链节随车辆数线性增加的原生绘制。镜像单面零件改用独立双面材质副本并启用双面光照，所有批次使用独立 Geometry 隔离 thinInstance 缓冲，源材质、全部几何与拾取身份保持完整。真实 RTX 5070 Ti WebGL 同条件对照中，40 辆车由 39.80 提升至 60.03 FPS，100 辆车由 15.70 提升至 60.00 FPS（约 3.82 倍）；100 辆车的 6800 个链节全部保留，零件归并为 31 个批次，活动 Mesh 从 7959 降至 36。新增可重复的历史基线/优化版多车压力入口及真实画面验收。

- 2026-12-18：修复 `ST197`、`ST108` 长点被中间道岔轮廓截短的问题。长点中的多对断开钢轨轮廓现在分别恢复中心线，再按空间端点顺序和最小累计断口连接；`ST197` 恢复三对轮廓组成的约 13.59 m 完整长段，`ST108` 补回道岔前入口段。两者均接入各自唯一出口，ST197/ST108 控制点同步移到完整路径的出口端，真实 GLB 回归同时检查前后缺失区段、出口端点差和控制点坐标。

- 2026-12-18：修复升级版涂装线线体重新解析后的中心线折返与道岔截断。完整钢轨轮廓改为按两个真实端部提取单侧连续路径，中间道岔的小轮廓不再混入主轴排序，稀疏长直边不再跨段平滑；3 cm 内的小几何接缝跳过重复起点，避免形成侧向微线段。真实 GLB 回归覆盖 `ST121_ST122`、`DC25_ST199`、`ST18_ST19`、`ST39_ST40`、`ST108`、`ST133_ST134`、`DC16FS_ST146`、`ST167_ST168`、`ST163_ST164`，路径长度/首尾距离比恢复至 1.01～1.15，并验证 `ST97 → ST108 → DC11 → ST109` 连续选路。完整主路线的真实弯道四轮约束仍有既有未收敛项，未放宽运动学约束。

- 2026-12-18：修复“涂装物料”小车模板动态生成后链条不显示的问题。glTF 手性转换产生镜像世界矩阵，单面链节由共享原生实例转入薄实例合批后无法正确绘制；现在这类零件保留 Babylon 原生 `InstancedMesh` 渲染与拾取，其余 54 类零件继续合批，零件批次不再重复克隆子网格。真实双车 NullEngine 回归覆盖 54 个部件批次和 136 个原生链节实例，Chrome WebGL 验收确认两辆动态小车的链条均恢复金属实体显示。

- 2026-12-17：修复手动漫游接触 AGV 地图点位时人物掉穿地面的问题。① 统一手动漫游碰撞排除策略（普通网格与 thin instance 共用 `isManualRoamCollisionExcludedMesh`），排除 AGV 地图业务节点/路径高亮、`editorOverlay` 及其子节点与 CAD 参考图层（点位填充圆盘、文字标注）等非实体覆盖层，并在 `AgvMapRuntime` / `AgvTaskRouteHighlight` 显式关闭 `checkCollisions`；② 修复 `ManualRoamLocalTriangleCollider` 仅按世界矩阵负行列式翻转绕序、未结合 `sideOrientation` 导致 GLB 高模地板法线全部朝下的缺陷；③ 修复 `ManualRoamRuntime` 地面贴地与遮挡射线跳过 `isPickable=false` 已登记碰撞网格（如 `editorEnvironmentMesh` 低模厂房地板）的问题，避免出生退化到备用地面后踩到 AGV 点位关闭备用地面而坠落。已通过 `test:manual-roam`、`test:agv-spawner`、`typecheck`、`lint`、`format:check` 及 `npm test`（core）回归；实机 WebGL/Electron 交互需在真机视口复测。

- 2026-12-17：修复涂装线小车及悬挂货物在轻微转动视角时闪烁的问题。可见车辆进出视锥时不再销毁并新建全部零部件批次，相同几何和材质的载体继续复用，仅更新实例矩阵、数量及点击身份；真实“诺力五期-AGV”场景的 90 次近景微转对照中，修复前 131 个部件整体更换 6 次，修复后全程保持同一批 Mesh。

- 2026-12-17：优化涂装线停止器多车运行态性能。静止小车跳过装配、节点写入、实例矩阵上传和包围盒重算；各 glTF 零部件改用 thinInstance 批次承载全部车辆，原模型只负责测量与计算，并在接管期间退出启用、绘制和拾取，视锥外车辆不提交实例。间距检查改用同路线及空间网格候选，内容不变的心跳不再重新调度队列，批次拾取保留具体小车身份。停止器标记和拾取壳改为 ThinInstance 合批，文字标签使用图集合并几何并按相机朝向更新，点击仍还原具体停止器。真实 WebGL 隔离验收覆盖 201 个停止器、260 辆小车及 4680 个实例，全量 18 批次约 44 FPS（RTX 5070 Ti），局部 91 辆约 46 FPS，原几何重复绘制为 0；完整工厂场景的运行态帧率仍低于编辑态，后续需继续治理其它动态渲染成本。

- 2026-12-16：修复涂装线同一小车被多个停止器重复登记时上游缺车并留下整车空位的问题。现在按 v2 业务图的有向最短路径让更靠近的下游停止器取得所有权，环路不按 ST 编号大小误判；上游只为实际持有的小车分配连续车位，已有排队车辆可复用模型转移到下游，行驶车辆在未过岔时按新归属改路。补充 ST16/ST18 现场队列及跨停止器转移回归。

- 2026-12-16：涂装线“重新解析轨道”支持 `KHR_draco_mesh_compression` GLB。后台解析复用本地 Draco WASM 解码器，按需恢复轨道 POSITION 与三角索引，整体包围盒直接采用 accessor 的 `min/max`，避免解码无关模型；普通 `bufferView` 解析保持兼容。新 Draco 线体已通过命令行及 Electron Worker/IPC 验收，恢复 257 段业务图和 13 段主路线。

- 2026-12-16：修复涂装线 `ST121_ST122` 中心线被拼成折返环线的问题。中心点最近邻排序出现异常大跳段时改为按主轴分组排序并保留业务端点，该段从约 135.04 m 错误路径恢复为约 47.61 m 单向弧线；同类 `ST163_ST164` 一并修复，其余 255 段不变。重新生成线体模型包 `meta.json`（GLB 未修改），ST122 的 11 辆小车队列全部创建且不再因错误回折路径散落。

- 2026-12-16：修复涂装线运行态 ST 文字标签在线体旋转后错位的问题。标签不再继承带旋转的父节点并同时使用 Billboard，而是与编辑态一样按线体世界矩阵逐帧更新世界坐标和缩放；运行标签恢复“停止器 STxx”的相同样式，透明拾取体关闭深度写入。使用“诺力五期-AGV”场景中的真实线体、产生器和小车隔离验收，90° 旋转下全部 198 个 ST 标签与编辑态世界坐标一致。

- 2026-12-16：涂装线产生器新增“点击事件绑定”栏目，事件作用对象可选小车或停止器（`stopper_tz`），旧场景首次编辑时补空绑定。配置停止器点击后，运行预览和 Viewer 在线体 ST 位置显示带编号的交互标记及透明扩大拾取体，使用默认渲染层并支持前景遮挡；点击具体 ST 只高亮/聚焦该节点，编辑器侧边栏同步显示其实时 MQTT 队列与快照，Viewer 向宿主上报 `ST数字 + stopper_tz + painting-line-stopper` 身份，可继续联动设备数据与图表。

- 2026-12-15：涂装线 ST 控制点侧边栏新增实时 MQTT 只读诊断。点击场景控制点或从 ST 列表选择后，按当前线体反查接收产生器，显示 Topic、sourceId、接收时间、sequence/sourceTimestamp、队首到队尾的小车编号及标准化 `fields`；同一 ST 多数据源时显示最近接收快照，未启用停止器模式的产生器会明确标注。控制点仍不建立独立 MQTT 绑定，消息接收和车辆调度继续由涂装线产生器负责。

- 2026-12-15：涂装线产生器新增“停止器 MQTT（`stopper_tz`）”驱动。线体 v2 业务图提供全部 ST/DC 拓扑、长点控制端和分支几何，产生器按各停止器 `occupiedSkidNos` 队列管理独立真实小车：首次数据建立队列，有效变化释放旧队首并带动后续车辆补位；未知编号在对应停止器上游生成，释放后按下一停止器登记的相同编号选择 FB/FS，未过岔时可随新数据改路。车辆按实测四轮外廓加可配置额外间距排队和行驶，退出预览、地图失效或数据清空时释放运行实例；原有内置演示和外部累计行程模式保持独立。

- 2026-12-14：修复涂装线线体旋转后 ST/DC 控制点 label 停留在原世界坐标的问题。label 保持面向相机，同时每帧按线体世界矩阵同步位置，并随控制点显隐和释放；补充旋转、平移、缩放及真实 WebGL 旋转回归。

- 2026-12-14：“重新解析轨道”和“导出 meta.json”从涂装线产生器迁移到涂装线线体的“轨道数据”属性区，解析结果与导出状态随线体显示；解析前停止引用该线体的编辑态模拟，产生器继续保留地图选择、路线信息和运动配置。

- 2026-12-11：修复涂装线 ST/DC 控制点显隐状态。未设置“持久显示”时保持选中线体即显示，不依赖路径开关；明确开启后跨选区保留；取消勾选改为显式关闭，即使仍选中线体也会立即隐藏。加入独立启用、取消、再次开启和真实 WebGL 回归。

- 2026-12-11：涂装线支持原始节点到业务线段的映射选择。线体实体不再进入普通模型的整体选中描边；点击原始 GLB 的 `EQ_04_CarryTrack` 子网格时，通过父链和 `segment.sourceNode` 找到对应业务段并变为黄色，生成圆管本身不可拾取，也可从右侧列表选择；路径使用第 1 绘制层，ST/DC 标记与标签使用第 2 层，避免遮挡，原始子节点另套普通模型的深红选择光晕。属性区同时显示原始节点、段名、业务方向、几何类型、长度、采样点和起终点坐标，便于核对原始几何与解析结果；控制点与线段选择互斥，选择状态不写入场景；按 F 可聚焦原始子节点世界包围盒或 ST/DC 控制点。真实 Chrome/WebGL 已验证点击原始 `ST126_ST172` 后的黄色高亮、`ST126 → ST172` 属性联动及两类 F 聚焦，Editor 首屏预算保持通过。

- 2026-12-11：涂装线线体新增控制点与路径覆盖层开关。“持久显示 ST/DC 控制点”在取消选中后仍保留全部停止器和道岔标记；“显示高亮路径线段”独立显示全部 158 段，以半径 0.09 m、抬升 0.14 m 的青色发光圆管减少与模型的重叠闪烁。覆盖层由独立管理器维护，开关仅属于编辑会话，不写场景、不进入正式 Viewer，运行预览隐藏。Node/NullEngine 回归和真实 Chrome WebGL 轻量隔离场景均验证跨选区显示、158 段路径及关闭释放；原始 97 MB 线体导入仍复现既有页面进程关闭，未计为通过。

- 2026-12-11：修复涂装线残缺钢轨轮廓导致的中心线截断与回跳。精确轮廓不完整时使用容差检测并合并相接片段，恢复段按采样间距选择平滑窗口；`ST126_ST172` 现在与 `ST125_ST126` 以约 9 mm 端点差衔接，末端距 ST172 约 0.130 m，`ST93_ST94 → ST94_ST95` 的原有约 12.25 m 漏提取断口也降至约 3 mm。模型包 meta 已重新生成，真实 Electron 包解析及 SOURCE/DIST 集成通过；主路线全行程四轮运动学仍有既有未收敛项，未放宽刚性约束。

- 2026-12-10：涂装线轨道解析改为按业务关联恢复几何方向。A_B 明确表达小车沿 A → B 行驶，但单段 path 的哪一端是 A、哪一端是 B 需要关联判断；解析器对共享节点的进入段和离开段进行两两端点匹配与加权投票，统一输出 from=A、to=B 的几何点序，无下划线长点统一为“合流入口 → 控制器端”。控制点位置由同一匹配结果派生，普通一入一出端点未闭合只显示几何诊断，不归类为改模问题。当前新版线体为 158 段、124 个 ST 和 13 个 DC，已加入全反序合成路线及 ST93–ST95 实际模型回归。

- 2026-12-10：涂装线线体新增 ST/DC 业务设备视图。根据 161 段轨道派生 125 个 ST 停止器和 13 个 DC 道岔，长点汇流停止器位于最后出口端，DC11 按单出口道岔预留 FS。场景标记支持点击选择，右侧“线体设备（ST/DC）”显示控制点、进出段、分支和局部坐标；选择不进入场景文档，标记不进入正式 Viewer。ST46_ST58 的方向冲突、ST93_ST94 重名段及 DC11 预留均作为后续改模/接口记录，只读诊断不静默修改模型。

- 2026-12-09：涂装线地图新增“导出 meta.json”，通过系统保存对话框导出包含 `paintingLineMap` 的完整模型包元数据，供人工上传中台；导出前核对场景声明和实际 GLB 的 SHA-256，拒绝过期声明及覆盖包内原文件。修复离线轨道解析遗漏 Babylon glTF X 手性转换的问题，归一化中心、横向位置和曲线宽度现在与真实加载坐标一致，并加入 ST21_ST22 世界矩阵回归基准。

- 2026-12-09：涂装线产生器的“涂装线地图”支持选择场景中已拖入的涂装线线体。`meta.json.paintingLineMap` 升级为 v2 业务图：161 个 `segments` 分别保存原始节点、from/to、长点类型、FB/FS 岔路属性及 line/composite 几何；主路线用显式 `segmentIds` 表达 DC3 → ST22（DC3/DC4 走 FB、DC5 走 FS），包含 DC3、DC4、ST17 长点，不再按最长几何路径猜测拓扑。同名端点的业务关系与空间坐标分离，不强行焊接。地图引用支持保存、撤销、成组复制重映射和线体位姿跟随。新增编辑器“重新解析轨道”：由 Worker 读取 GLB、计算 SHA-256 并解析，变化确认后原子更新 meta 和资产索引，旧场景不自动写盘；也提供 `npm run parse:painting-line` 离线入口。当前真实线体 WebGL 加载和主路线全行程运动学仍有阻塞，不能视为真实线体动画验收通过，详见专题文档。

- 2026-12-08：涂装线小车模型包的 `paintingLineRig.defaultAxleHeightMeters` 改用十进制字符串保存，避免高精度浮点数字随模型包上传中台；编辑器清洗声明时恢复为有限 `number` 供路线和运行时计算，兼容旧数字格式并拒绝空白、非十进制及非有限值。模型包源文件与本地资产索引已同步，SOURCE/DIST 继续透传字符串。

- 2026-12-08：适配数据中台历史接口返回的未加引号 Long ID。通用中台请求、数字孪生发布客户端、组合模型接口以及 Viewer 项目运行配置、巡检详情、历史回放和特效取数在 JSON 解析时读取原始数字 token，将 16 位及以上整数保留为十进制字符串，避免 JavaScript `number` 在字段归一化前静默舍入；后续查询、状态刷新、提交与绑定请求继续以带引号字符串回传。普通分页计数、小数及已字符串化字段保持原语义，未引入 BigInt 跨 IPC 或第三方 JSON 依赖。

- 2026-12-08：涂装线小车的模型能力迁移到模型包 `meta.json.paintingLineRig`。声明包含 Base、两组 R、四组 M 与轮轨网格映射、R/M 所属关系、V1 轴向、轮轴中心轨迹语义和默认轮轴高度；通过现有 `metaExtensions` 链进入资产库、共享模板、场景及 SOURCE/DIST。编辑器与 Viewer 不再按 `ZYF_EQ_TZXC.glb` 文件名识别，也不保存具体 Rail 节点名和固定轮距；运行时从绑定模型本身解析声明，并从真实静止几何测量两组轮距、Base 长度和局部偏移后求解。缺声明或声明失效会停止接管并恢复，不回退猜测。真实扫描、三路线 WebGL、双包与 Viewer 均已回归。

- 2026-12-08：涂装线产生器面板按“涂装线地图”“小车生成”“运行与模拟”重组。共享生成模板沿用模型生成器的完整资产快照、缩略图和清空交互，模板与当前模拟实例分离，并接入资产刷新、资源授权及 SOURCE/DIST 收集。新增编辑态“模拟运行 / 停止模拟”，每次从初始行程本地试跑，停止或切换选择后恢复，不触发 MQTT 预检、不写逐帧状态；外部设备行程配置下也可独立验证路线。生成规则、数据批量生成和产物点击事件已在设计中明确后续扩展边界，不纳入本轮交付范围。

- 2026-12-07：POI 库新增「涂装线产生器」。该组件使用独立的 `components.paintingLineGenerator`、专用创建/更新动作和 Inspector，与 AGV 产生器一样不属于 EFF 特效；旧版临时 `poiEffect` 数据只在打开时兼容迁移。可将模型库中的涂装线小车 `ZYF_EQ_TZXC.glb` 拖入被驱动模型槽位，自动完成单次可撤销的导入与绑定；内置直线、S 弯和闭合环线，提供米制轮轴中心轨迹、演示速度、单次/往返/循环及外部累计行程接口。运行时保留 glTF 坐标与单位基线，建立 Base、两组 R 和四组 M 的真实装配层级，通过刚性约束求解 6 个被动关节，不拉伸连杆；同一小车只允许一个产生器接管，退出预览、解绑或释放时恢复原层级和位姿。配置、目标引用和复制重映射支持场景保存及 SOURCE/DIST，正式 Viewer 使用同一运动学。小车模型本身不订阅 MQTT。设计、操作边界与验证记录见 [涂装线产生器方案](painting-line-generator-design.md)。

- 2026-12-08：新增「设备跟随立标（`deviceFloatingBoard`）」能力，支持从模型库直接拖入对应设备代表目标设备类型（不再使用下拉框），一次配置并自动跟随场景内全部静态及 `DeviceSpawner` 动态移动设备（如 AGV），卡片背景支持透明无色与自定义实色切换。① 模型与编辑器：新增 `src/editor/model/deviceFloatingBoard.ts` 与按需懒加载的 `DeviceFloatingBoardInspector`，支持从模型库拖放绑定代表设备模型（`targetModel`，自动提取协议 `deviceType` 并兼容模型资产与类型双匹配）及“无色（透明）”背景切换，接入 POI 资产库、序列化严格校验、模型刷新、剪贴板跨项目检查与撤销/重做，旧场景保持零写盘兼容；② 中台数据互通与批量取数：扩展 `electron/shared/effectDataContract.ts` 支持受控批量模式（`mqtt-latest-batch` 对应中台新增 `POST /api/v1/dataflow/mqtt-storage/batch-detail`，`data-source-batch` 对应 `/api/v1/data-sources/fetch` 批量 `runParams`），新增 `DeviceBoardDataRuntime` 实现按规则单次批量拉取、单设备错峰队列回退、实时 MQTT 与中台数据新鲜度融合及渲染指纹 diff；③ 高性能位置同步与双形态展示：新增 `DeviceFloatingBoardAtlas`（`2048×2048` 128 槽位动态图集、空闲链表防泄漏、每帧 8 槽重绘预算、透明无色背景直透与文字阴影可读性增强）与 `DeviceFloatingBoardRuntime`（`ThinInstance + GPU Billboard` 单 DrawCall 渲染全车队卡片、缓存车顶局部高度实现 `O(1)` 紧跟遥测驱动零帧延迟同步、视锥裁剪与三档 LOD），并新增池化中台大屏覆盖层 `DeviceBoardScreenOverlay`（全局上限 5 个复用 `iframe`、`zending.device-board.bridge` 无刷新换车、0.25px 投影防抖、绕开逐帧显存读回、点击卡片弹出清晰交互大屏），编辑器预览与发布 Viewer 同步接入。

- 2026-12-08：落地终极蓝图三期与四期深水区架构升级（3D 漫游空间哈希、视口与资产/层级面板精细订阅、并发导出与 60fps 零分配热路径）。① 漫游加速、视口零空转与 60fps 渲染热路径：新增 `UniformSpatialHashGrid2D`（`manualRoamSpatialHashGrid.ts`，4m×4m 30-bit SMI 整数键零分配、整型 `queryStamp` 去重、大地坪 `largeEntries` 直查与按主轴步进宽带区间射线扫描零假阴性）接入 `ManualRoamRuntime`、`ManualRoamCollisionProxyPool` 与 `manualRoamCollisionRecovery`；`PlayerApp` 隔离 4 组高频状态并抽离 `PlayerHistoryReplayHost` 与 `playerBootstrapHelpers`（主文件净减 176 行）；`SceneViewPanel` 将 1Hz `performanceSnapshot`/`performanceRunSnapshot` 下沉至零依赖 `scenePerformanceHudStore` 直连 `ScenePerformanceHud`（隐藏态 0 重绘、开启态仅叶节点刷新）并抽离 `useEffectPathDrawingPreview` 与 `ChartMarkerScenePreviewDialog`；`GeneratedModelOutputController` 入场遮罩观察器移除每帧 `Set` 与临时空数组分配，并以 `modelEntranceLayerMasks.has(mesh)` 原地去重防止重复网格覆写原始 `layerMask` 为 `0`；`EntityArrayThinInstanceBatch` 抽离 `thinInstanceTransformPreview`（瘦身 177 行）并消除旋转预览与热路径数组展开分配。② 编辑器精细订阅、派生索引与 Electron 同步/并发导出内核：新增 `sceneDerivedIndex`（`WeakMap<SceneDocument, ...>` + 轻量指纹守卫）将槽位绑定、层级操作、实体命令、点击事件与阵列 5 处全树扫描降维至 `O(1)`/`O(K)`；新增 `inspectorPanelSelectors`、`projectPanelSelectors`（11 字段浅比较单槽天空盒记忆化 + `ProjectResourceCardRow` `React.memo`）与 `hierarchyStructureCache`（12 字段层级结构指纹缓存），彻底斩断 `InspectorPanel`/`ProjectPanel` 顶层 `state.scene` 宽泛订阅与 `HierarchyPanel` 高频变换拖动时的 `O(N)` 重建；新增泛型 `dataPlatformSyncSessionCore` 收口 Model/Incremental/Environment/Skybox 四套同步会话状态机；`deploymentExportScene` 抽离纯 Node 模块 `deploymentExportAuditAndRewrite`（主文件瘦身 405 行），升级 `createAssetCopyPlan` 为并发上限 8 的有界只读目录扫描与单次导出级信任根记忆化。③ 质量门禁验证：全套 CI（`typecheck`、`typecheck:quality`、`test:entries`、`lint`、`format:check`、`generate-test-inventory.mjs --check`、`test:encoding`）、跨仓桥接 `test:inspection:bridge`（3/3 SHA-256）、`analyze -- --check-budget`（`editor` `6,511,304 B` 裕量 29.5 KB、`viewer` `5,438,658 B` 裕量 28.3 KB）、`core`（930 pass / 0 fail）、`test:manual-roam`（217/217）、`test:babylon-optimization`（67/67）、`smoke:units` 及面板/导出定向契约测试全部通过（实机 GPU WebGL / Electron GUI / Blender 离线烘焙需在对应环境单独验收）。

- 2026-12-08：修复编辑态调整模型参数时的重复渲染。旧场景中已解除薄实例关系的模型在改参后仍独立渲染。运行时在独立模型与薄实例之间切换时会完整同步，清理旧网格或批次成员。

- 2026-12-07：全链路性能优化、代码瘦身、跨仓协议单一事实源与自动化门禁清绿。① 3D 运行时与巡检高模提速：`TargetModelEffects` GPU 绑定回调 `ModelSurfacePlugin.hardBindForSubMesh` 静态化并缓存解析缓冲与同帧局部逆矩阵（消除逐 SubMesh 分配与求逆），新增单遍 DFS 节点路径索引；高模爆炸图（`inspectionViewer` / `inspectionAssembly`）改为刚体 `O(1)` 刷新并按父节点共享逆矩阵；`lightingClassificationRuntime` 消除 `O(M·S)` 网格包含遍历并修复遗留场景缺 `entityIds` 崩溃；`SceneShadowRuntime` 升级三层事件驱动增量同步（稳态 3 整数哨兵 `O(1)` 零分配短路 + Observable 增量队列 + 兜底校准，并降维 `renderList.includes`）；9 份专项遥测驱动收口 `SpecializedKinematicDriverBase`（净减 313 行）；`PlayerApp` 将非首屏时光回溯改为按需动态 `import()` + `React.lazy`，在不改动基线前提下将 `viewer`/`editor` 首屏静态 JS 分别压降至 `5,420,218 B`（裕量 46.7 KB）与 `6,485,237 B`（裕量 55.6 KB）。② 编辑器与 Electron IPC 提速瘦身及边界加固：提炼 `ipcSharedUtils`、`dataPlatformModelCommon`、`deploymentSharedIpc` 与泛型 `dataPlatformSidecarIndexCore` 收口 Model/Environment/Skybox 三套 Sidecar 索引并全线升级严格 UTF-8 与 Windows 退避原子落盘；流式单遍 `archiveDirectoryWithSha256` 消除打包后二次全盘读 I/O；`findProjectAsset` 引入 `WeakMap` 索引、`publishSceneSnapshots` 并发去重解析、`scenePatch` 线性归并、`HierarchyPanel` 细粒度订阅、`cadReferenceCore` 2D 仿射矩阵预合成；修复 `DataPlatformRollbackError` 误删恢复目录、下载流取消释放、反代 URL query/hash 处理、BFS 传递附属级联删除、换层站台 `assetCode` 同步、项目切换导入竞态、`entityClipboardTransfer` 去 `Buffer` 与 32 MiB 限制死代码，以及 `electron/ipc/` 24 处宽松 `fs.readFile` 严格 UTF-8 升级。③ 跨仓单一事实源与全绿门禁：提炼零依赖协议内核 `src/shared/digitalTwinBridgeProtocolCore.ts` 与三端共享契约向量 `tests/fixtures/digitalTwinBridgeContractVectors.json`，在 `inspectionCrossRepository.test.mjs` 新增双端协议内核与三端向量 SHA-256 防漂移硬门禁；对齐遗留契约测试与 Windows symlink junction 兼容并刷新 `docs/test-inventory.md`，生产源码累计净减 520 行，全套 CI、编码、预算、`core`、跨仓桥接与 `smoke:units` 门禁全部通过（实机 GPU WebGL / Electron GUI / Blender 离线烘焙需在对应环境单独验收）。

- 2026-12-07：修复大型 CAD/DXF 参考图导入显示「导入完成」但 3D 视口不可见的缺陷。① 在 `src/editor/cad/cadReferenceBounds.ts` 新增 O(1) 空间簇稳健居中算法，精确、实例化与流式三条解析路径在保留全部几何图元的前提下，避免远方孤立离群图元将主图中心拉偏数万米，并输出主体居中范围 `contentBounds`；② 运行时 `SceneCadReferenceController` 补充超过 65,535 顶点的 `Uint32Array` 索引防回绕、薄实例 `LinesMesh` 首帧前同步 `ShaderMaterial` `color` uniform、纯黑图层在深色视口回退可见默认线色及 Worker 相对资产 URL 绝对化；③ `SceneWorldBoundsController` 在存在离群图元时按 `contentBounds` 经根节点世界矩阵计算 CAD 世界包围盒，普通 CAD 参考图导入就绪后自动触发选中聚焦，多公里级 CAD 聚焦按真实视口比例自动抬升 `camera.maxZ`、`upperRadiusLimit` 与自由透视 45° 俯视角，同时保留标准六面视角硬锁与场景持久化可视距离上限。

- 2026-12-04：修复模型生成器引用组合资源库货物模板（`kind: 'composition'`）时数字孪生发布与独立 Web 导出报错「生成规则 N 类型不受支持」及 Web Viewer 无法加载组合货物的缺陷。① 扩展 `sceneResourceTraversal` 仅在模型生成器（`defaultTarget`/`rules`）放行并收集组合目标引用，保持报警目标白名单不变并修正报错文案分隔；② 补齐 SOURCE 显式打包生成器组合包（不依赖 `thumbnailUrl`）与成员参数贴图、DIST / Web 导出按显式成员资源打包并生成脱敏 `project/assets/compositions/<libraryId>/<revision>/composition.json` 登记进 `asset-manifest.json`（剥离本机路径、成员脚本及编辑器缩略图，并通过 `assertNoLocalMachinePaths` 与 SOURCE 快照完整性绑定）；③ Web Viewer `compositionCargoCache` 在无 `window.editorApi` 时自动回退按部署清单加载脱敏组合定义并在 `PlayerApp` 生命周期同步清理缓存；④ 同步补齐已同步中台组合的 `compositionVersions`/`envModelIds` 发布协议快照（兼容本地无 `resourceId` 旧组合）、异机打开恢复、跨场景剪贴板校验与导出资源摘要统计，同时修复组合包物化时遗漏还原参数内 `composition-file:` 贴图引用的问题。

- 2026-12-01：新增可配置阴影颜色与更深阴影深浅调节能力。① 在 `SceneLightingConfig.shadows` 扩展可选 `ambientDarkening`（0–1，阴影内同步压暗环境光 IBL、地坪反射与半球补光）与 `color`（阴影色调，默认 `#000000` 缺省省略），旧场景保持零漂移；② 新增基于 Babylon.js 原生阴影因子的 `ShadowAppearanceMaterialPlugin`（支持 `PBRMaterial`、`StandardMaterial`、冻结环境材质、离场共享实例源与离线 GI 共存，保留自发光不压暗，零额外阴影贴图与采样器），并同步修复冻结接收材质在原生 `darkness` 变化时的即时刷新；③ 快捷面板「阴影深浅」升级为 `0%–100%` 全量程直观调节并新增「阴影颜色」选色/重置控件，高级管理器同步暴露环境压暗与阴影色设置，移动设备底盘软影与 Viewer 能力清单（`shadow-appearance-v1`）同步联动。

- 2026-11-30：加深四套一键氛围预设（「明亮洁净仓」「科技暗黑大屏」「室外物流园区」「Babylon 默认」）与移动设备底盘软影（`MobileBlobShadowRuntime`）在地面上的阴影显色深度：针对 Babylon.js PBR 方向光漫反射除以 $\pi$ 而补光与环境光不被阴影遮挡的特性，提高主光/环境光能量比并将预设阴影漏光率 `shadows.darkness` 降至 `0.02～0.04`，显著提升地面阴影立体感且无过曝或暗面死黑。

- 2026-11-30：在右侧「光照与阴影 → 一键仓储氛围」新增「Babylon 默认」（`babylon-default`）预设，使用 Babylon.js 官方内置 `sanGiuseppeBridge.env` 环境光与编辑器新建场景默认主光、补光、实时阴影和外观基线（关闭 SSAO2 与仓储阴影过滤，保留既有光照规则与已保存烘焙结果），并将 4 个氛围按钮调整为 2×2 对称排版，方便随时一键还原默认观感。

- 2026-11-30：全面修复智慧仓储实时阴影、多层建筑阴影与离线烘焙显示问题。① 修复共享实例（`InstancedMesh`）因离场模板未同步 `receiveShadows` 导致不接阴影，以及开启仓储阴影过滤时将同角色离场实例误判为冲突并拆散成上千独立代理引发 Draw Call 暴涨的问题；② 新增 `excludeEnvironmentShellCasters`（“排除环境建筑投影（防屋顶/楼板挡光）”，室内预设默认开启、室外预设默认关闭）及多层建筑大跨度水平楼板识别（1层/2层/夹层均自动接收阴影且上层楼板/屋顶不遮黑下层），并打通 `automatic` 模式下对 `$environment` 显式分类规则的尊重，优化大仓单图阴影偏移（`bias: 0.0006`、`normalBias: 0.018`）；③ 提升 LDR 泛光阈值至 `0.95` 并统一 `SSAO2 → Bloom → FXAA` 后处理顺序与采样数协调，消除亮场与烘焙叠加泛光时的纯白过曝；④ 修复离线烘焙在内置 `.env` / 天空盒异步加载完成前锁定环境签名导致重开场景即误失效的问题，修复阵列货架（`ModelArray`）矩阵更新覆写 `receiveShadows` 的缺陷，并在快捷面板新增防屋顶挡光开关、主光/离线烘焙状态诊断与一键恢复入口。

- 2026-11-30：输送线起点设备支持固定占位任务号连续刷货：收到 `task=0` 后重置任务边沿基准，后续相同占位 task 可再次刷出下一托，且不再因其它输送线仍持有同占位 task 货物而等待；stacker/RGV 等外部持货防重及普通输送线任务去重保持不变。配合下一台设备的「新任务覆盖在机货」策略，可将 4011 固定 `task=1` 的货物在 4012 改为真实任务号后交给 4013；实时驱动与历史回放语义一致。

- 2026-11-27：新增智慧仓储零 Blender 实时光影方案（P0～P3）。场景属性「光照与阴影」面板升级为所见即所得实时快捷面板（含“明亮洁净仓”“科技暗黑大屏”“室外物流园区”三套一键预设、“流畅 / 标准 / 高清”三档性能画质、太阳角度/阴影深浅/曝光滑块，保留「高级光照与离线烘焙（Blender）…」完整入口），选中实体右侧「阴影与光照」新增直接生效的“投射阴影 / 接收阴影”开关并支持撤销/重做；运行时新增原生 `SSAO2RenderingPipeline` 实时接触暗影（`SceneSsaoRuntime`，支持 `balanced`/`high` 并在不支持 WebGL2/MRT 时安全跳过）、内置工业仓储 `.env` 环境贴图（`warehouseBright.env`、`warehouseDark.env`）、全自动阴影模式下可选的仓储分层过滤（仅地面接收阴影、跳过动态生成货物/细小零件投影、保留对象显式阴影例外）以及轻量移动设备底盘软影贴片（`MobileBlobShadowRuntime`）；同步扩展 `viewerTemplateCapabilities` 校验与发布免 Blender 提示，兼容保留既有场景与历史烘焙资产。详见 [智慧仓储零 Blender 实时光影方案](warehouse-realtime-lighting.md)。

- 2026-11-27：AGV 取放货新增 `command` 分阶段升降。取货中/申请取货保持低位，取货完成抬升，运输按有货状态保持，放货中/申请放货下降，放货完成回低位并清货；缺省 `command` 时按 `signalBits` 兼容。模型包通过 `dataDriven.cargo.lift` 声明随动节点、距离和速度，载货台面与伴随结构分别配置，货物随实际台面同步升降。潜伏式 AGV 与诺力五期 AGV 均配置 0.10 m 行程、0.20 m/s 速度，后者载货节点为 `Box001/Box002`，随动结构另含 `Box003~005`、`Cylinder005~009`。

- 2026-11-27：新增跨场景/跨编辑器窗口模型复制与多实例双开能力。支持在首页与工具栏点击“新开编辑器窗口”或再次启动应用打开独立编辑器进程（次实例隔离 Chromium `sessionData`、保留共享 `userData` 配置与工作区，`zending3d://` 深链仍由主实例处理，最近工作区文件采用原子写入与重试保护）；编辑态 `Ctrl+C` 同步写入系统原生自定义格式剪贴板，在另一场景或另一编辑器窗口 `Ctrl+V` 或右键“粘贴”时，自动固化未随同复制的阵列源模型资产、校验并授权同项目/数据中台共享资源，并全面支持不同项目间复制（支持直接打开的 `.scene.json`、独立外部 `.glb`、`Assets/Models/ComboModels/` 二级组合包、CAD 参考图、数据中台与本地项目之间复制以及跨不同数据中台服务自动本地化并移除原中台绑定，自动原子登记目标项目 `.babylon-editor/asset-index.json` 并刷新项目资源库面板）；同时保持未冲突名称和资产编号，合并分组光照规则，对跨项目大屏/立标绑定发出提示并清理指向原场景的悬空引用（支持单条命令撤销/重做）。边界：Node 单测与隔离 IPC 测试覆盖核心契约、跨项目资源本地化与资产索引登记，真实多进程 Electron GUI 窗口交互与双开 WebGL 显存表现需在本地桌面环境实机验收；同时打开同一工程时请避免并发写回同一场景或同步执行发布。

- 2026-11-27：模型生成器支持按货物模板的支撑位底面对齐设备支撑面。模型包通过 `cargoContact[]` 声明多个支撑位，每项包含稳定 `id`、显示 `alias` 和 `nodes[]` 节点集合；拖入生成器后，默认模板和规则模板可按别名选择支撑位；未选择时保持整体包围盒底面，选择后直接生效，不需要载货设备再次配置。不同接触方式可使用不同模型生成器并分别绑定设备。AGV 工装架提供“潜伏式 AGV 顶升面”（`TM`）；任一节点缺失、重名或无有效网格时回退整体包围盒并记录警告。该能力负责生成货物的接触原点。

- 2026-11-27：AGV 新增货物运行链路。`signalBits=1` 时按当前 AGV 模板继承的 `cargoGeneratorId` 创建或更新货物，写入 `containerCode/task` 并随整车位姿移动；`0` 销货，字段缺失保持原状态，动态实例离线、销毁或退出预览时同步清理。模型包通过 `dataDriven.cargo.deckNodes` 声明载货节点集合，以合并包围盒顶面中心作为货物支撑点；潜伏式 AGV 包已配置 `Box002.002`～`Box006.002`，可配合工装架的 `TM` 接触支撑位使用。

- 2026-11-26：具身机器人新增腰部 `waistYaw` 旋转通道，驱动 GLB 的 `shentiyuandian` 层级节点，默认绕局部 Z 轴并支持平铺字段、直接数值或数组、弧度/角度配置。腰部与双臂共用实例级零位偏置和正负 XYZ 转向轴校准；编辑校准后立即显示效果，调试直接执行约 10 秒往返，不再前置移动和停留，完成、停止或切换运行态后恢复当前零位姿态。运行与调试共享按节点隔离的导入基线，避免实时校准后重复叠加偏置。

- 2026-11-26：修复相同参数的 LED 阵列在发布启动时过早创建文字代理的问题。宿主资产与脚本测量未就绪时暂不创建，源模型脚本就绪后主动重同步，避免框体正常但 MQTT 文字屏幕永久缺失；真实 WebGL 验收覆盖进入运行态后再等待模型加载的发布启动顺序，以及原有不同尺寸参数变体、独立文案、入场恢复和点击交互。

- 2026-11-25：修复生成器产物点击聚焦可能被开场、巡检或漫游相机控制覆盖的问题。点击事件绑定新增「跟随移动」：AGV 产生器动态设备、模型生成器货箱及普通设备点击后先聚焦，再按目标实时位置平移相机，保留观察角度与距离；货物在输送线上移动时持续跟随。手动旋转、平移、缩放、切换目标、清除选择或退出运行预览会停止跟随，目标销毁后保持最后镜头。同步修正生成货箱真实网格的几何就绪判定。

- 2026-11-25：具身机器人模型包新增 `robot` MQTT 专用驱动，按 `armJointL/armJointR` 的 7 轴角度驱动左右臂 `yuandian01`～`yuandian07` 层级关节，兼容 EPV 平铺字段和直接数组；保留导入姿态，支持模型包配置弧度/角度、局部轴与方向；关节按相邻样本时间差平滑插值，断流时完成已开始的过渡，故障时保持当前姿态。右侧「数据驱动」新增每个实例、每个关节的零位偏置（deg）和正负 XYZ 转向轴配置，按“（MQTT 角度 + 零位偏置）× 转向轴方向”换算，数据 0 位随正负轴反向，支持撤销、保存和恢复模型默认；重复调整校准不会叠加旧姿态。每个关节可独立调试 `0° → 180° → 0° → -180° → 0°` 平滑序列并同步显示当前角度和完整节点名称，配置快照缺失时明确提示未配置并禁用调试，节点声明只读取模型包及其场景快照，不在编辑器中硬编码回退；零位偏置非 0 时，调试先用 1.5 秒平滑移动到数据 0 位并停留 1 秒，再执行总时长 10 秒的往返序列；偏置为 0 时跳过预置和停留，直接开始动画；完成、中途停止、切换模型或进入 MQTT 预览时恢复模型原位。适配更新模型包的右臂节点命名，七级关节统一为 `youshouyuandian01`～`youshouyuandian07`。本版不驱动底盘、头部、躯干升降和夹爪手指。

- 2026-11-24：新增 GitHub Actions Windows 安装包自动构建与发布工作流（`.github/workflows/release.yml`），推送 `v*` 标签或手动触发后自动构建 NSIS x64 安装包并上传 `latest.yml` 与 `.blockmap` 至公开仓库 GitHub Releases；客户端集成 `electron-updater`，支持打包态启动后静默检查更新、首页与工具栏手动检查更新、更新说明展示、下载进度查看，以及在确认未保存场景后重启安装新版本。

- 2026-11-24：LED 运行时独立电子屏接入模型入场临时隐藏，准备及播放期间不再提前显示，结束或取消后按实体显隐恢复；开场准备期间新建的代理同样遵守，MQTT 文案与文字材质不被入场覆盖。

- 2026-11-24：修复不同尺寸 LED 阵列副本进入运行后电子屏消失、退出运行后整机不可见的问题。参数变体重复隐藏不再覆盖原始渲染层，独立文字层使用宿主隐藏前的渲染层；新增不同尺寸副本的真实 WebGL 运行/退出可见性验收。

- 2026-11-24：修正 AGV 触及节点后任务路线闪切、高亮频繁重建的问题。正常途经节点只更新剩余路线诊断和裁剪进度，不重建高亮；经过密集或重叠路段上的其他节点时，只要车辆到当前折线的距离不超过节点触达半径，就继续保留原路线。只有车辆实际离开当前路线并触达其他节点，或原路线失效时才重新寻路。

- 2026-11-24：AGV 路径高亮不再显示已驶过路线和方向标识，只保留到终点的剩余部分，并移除已完成颜色配置。新增节点触达半径（默认 0.2 场景米），车辆偏离规划路线并进入其他节点范围后，以该节点为起点、原任务终点为目标重新规划；正常经过中间节点也会截断已行驶路线，触及终点后释放高亮，车辆 MQTT 实时位姿不变。

- 2026-11-24：右侧栏配置标签因宽度不足显示省略号时，悬停可查看完整标签文本。AGV 路径特效改用场景米/秒控制流动速度，长短路线上的箭头与流光速度一致，不再受整路周期和路程共同影响；默认 1.5 米/秒，设为 0 可停止流动。

- 2026-11-24：AGV 产生器新增任务路径高亮，复用路径与物流特效表现，支持流光路径、流动箭头、逐段点亮和管道流动，按车辆实时地图位置显示剩余路线，可配置颜色、线宽、透明度和流动参数。新增 DXF 整体地图底图独立显隐，不影响轨迹和任务高亮。

- 2026-11-24：修正 AGV 任务路线端点解析，`task_begin_point/task_end_point` 现在优先按地图 `stations.name` 反查 `nodeId`，再沿 `tracks` 判断有向路线是否贯通，避免站点名称与路网节点编号撞号；保留旧站点 ID 和节点 ID 兼容。本版仍只提供路线诊断，不新增路径高亮。

- 2026-11-24：货架库存 Fetch 支持新库存接口的 `data.result[]` 响应结构，同时兼容旧 dataflow 接口的 `data.records[].result[]`；GET 地址中的 `storageKey` 等既有查询参数保持不变，单排同步继续在客户端按排号过滤。

- 2026-11-23：货架库存 Fetch 配置新增 GET/POST 请求方式选择，默认及旧场景均保持 POST。POST 继续发送 JSON `{rows}`；GET 单排同步使用 `rows` 查询参数，全量同步不传该参数。请求方式随场景保存并传入发布 Viewer，API Key 仍为可选项。

- 2026-11-23：AGV 连续位姿动画改为延迟一个采样点，按相邻 `sourceTimestamp`/`receivedAt` 的真实时间差匀速插值位置和最短转角，不再使用阻尼追赶或逐段缓入缓出。使用诺力五期 4020 条 JSONL 记录回放 10 台车、4010 个采样段，段末位置误差为 0；正常 1 秒/1 米数据按约 1 米/秒连续播放，画面约落后一个采样周期。

- 2026-11-23：优化 AGV 连续 MQTT 位姿跟随，位置与车头改用保留速度的临界阻尼平滑，消除每段报文末尾重新刹停造成的顿挫；故障、离线、断流和首帧落位语义不变。新增 `task_begin_point/task_end_point` 有向路网最短路径计算与动态实例只读诊断，相同任务缓存路线，节点缺失或不可达时明确提示，不覆盖 MQTT 实时位置。

- 2026-11-23：AGV 产生器新增条件模板规则。默认模板和规则模板均从场景实例选择并强制要求 `agv`/`agv_xxx` 设备类型；可按消息字段或 `sourceId/deviceType/assetCode` 配置属性名、属性值和规则模板，按顺序取首条命中，空规则或未命中回退默认模板。不同规则实例分别继承所选模型的参数、脚本和 Transform，存活期间不因字段变化换模板；规则随场景保存、撤销和复制，删除引用模板时自动回退。AGV 子类型现在复用同一 MQTT 位姿驱动和平滑动画。

- 2026-11-23：AGV 的 MQTT `x/y/r` 位姿更新新增逐帧平滑动画。首个有效位姿仍直接落位，后续位置以 0.35 秒缓入缓出衔接，车头按最短转角旋转；缺失坐标沿用上一目标，断流可完成已开始的过渡，故障和 `mode=0` 继续冻结。该效果连接相邻 MQTT 坐标，不新增路网吸附或自动寻路。

- 2026-11-20：AGV 模型新增 MQTT 整机位姿驱动与「模型正方向轴」（±X/±Z），模型包声明默认轴、场景模板可覆盖，按 `x/y/r` 更新动态实例位置和车头朝向；AGV 产生器支持旧场景恢复绑定、生成并驱动动态实例，遵循故障/断流冻结及 `mode=0` 下线。动态 AGV 点击后显示独立只读数据驱动面板和最新 MQTT 数据，同时保留产生器点击事件。动态实例位置按产生器地图原点、轴映射、比例尺和完整 Transform 换算，暂不执行路网吸附，详见 [AGV 产生器与地图数据接口](agv-map.md)。

- 2026-11-20：修复编辑态修改 LED「展示内容」后屏幕全黑，以及阵列副本修改文案不生效的问题。文字脚本释放并替换屏幕材质时，阵列批次现在会按材质身份同步更新，不再继续渲染已释放的旧材质；编辑态按完整参数组合分组，不同展示内容使用各自参数宿主，相同内容继续合批，运行态独立 MQTT 文字层不变。

- 2026-11-20：LED 运行文字层现在携带整机实体身份并参与选择高亮，点击屏幕与点击框体一样可触发本机点击事件绑定，不再穿透到后方对象。MQTT 断流时，尚未完整滚动一遍的最后文案会继续保留，完整展示后才回退模型参数；收到字段明确为空的有效消息仍立即回退。

- 2026-11-20：修复 LED 阵列运行代理与原屏重复绘制、共享材质和同源设备主键冲突，避免 MQTT 已到达却仍显示默认文字，以及视角移动时屏幕闪动和文字镜像。文字层现在共享几何但独立材质，完整继承原屏相对模型根节点的变换；进入和退出运行预览立即切换动态文字层与原电子屏。新增真实 WebGL 双设备验收，覆盖独立 MQTT 内容、文字朝向、相机移动和编辑态恢复。

- 2026-11-19：从中台同步场景低模、组合模型和环境模型时，卡片会显示同步到本地的缩略图，支持 PNG、JPEG、WebP 和 GIF。场景低模仍读取最新版 GLB、meta 和 TypeScript。打开场景时，库卡片和匹配实例采用同一版资源，并保留各实例的同名参数值、摆放、设备编号和点击绑定。

- 2026-11-19：共享 LED 模型接入 `led` MQTT 设备类型，「展示内容」优先显示非空 `deviceErrorMessage`，其次显示非空 `wmsShowMessage`；两个字段均为空、缺失或未收到运行态快照时，保留模型参数中填写的展示内容。侧边栏提供数据驱动绑定及运行时诊断，旧场景可依据已保存的 `deviceType` 直接显示并恢复默认绑定。修复运行中同步模型会清空脚本遥测、缓存又阻止恢复注入而导致屏幕持续显示参数默认值的问题；共享几何现在只阻止顶点变形，不再阻断 MQTT 文字初始化与贴图更新。LED 阵列改为框体继续合批、每台设备独立 Box010 文字层，`displayText` 和 MQTT 身份不再拆分静态批次，避免动态材质进入批次后黑屏。编辑态保留原电子屏，运行预览显式创建和释放文字代理，并支持共享实例宿主。源模型包与资产索引已同步。

- 2026-11-19：优化手动漫游 v2 走跑与待机人物姿态及运行时启停衔接。步行与跑步离线生成器改用耦合小腿倾角的自然生理摆动踝角，消除摆动期 42°–60° 平脚勾踝；跑步骨盆弹道改为仅由支撑腿约束，支撑中段膝屈由 57.6° 降至 45.8° 告别深蹲跑，真实鞋底腾空提升至 30.5%；步行改用加速抬跟曲线消除双支撑 W 形反折膝并新增零均值有界骨盆侧向重心微移（±1.4 cm）；待机、步行与跑步均补充左右镜像对称的大臂微内旋与前臂旋前，跑步摆臂重调为后肘顶背、前手紧凑向胸骨中线斜收，同时修正起跳/落地片段前臂屈肘轴。运行时新增 v2 中立并脚相位起步与旧待机锁即时释放（消除起步 29 cm 脚部弹跳）、停步平滑收脚与错位锁清理（消除停步永久歪脚弯膝）、走↔跑步频平滑（消除 266 spm 抽搐）、低速温和缩步（告别摇杆半推慢动作）以及移动转向脊柱内倾与头颈转向预判。见 [手动漫游人物与共享动作资产](manual-roam-assets.md)。

- 2026-11-19：POI 库新增 `AGV产生器`，完整复用设备产生器的 MQTT 模板生成、离线销毁和产物点击能力；新增地图选择、轨迹显隐、地图 XY 到场景正负 XYZ 轴映射及米制比例尺。产生器位置即地图原点，轨迹随比例尺即时更新。定义业务节点、业务站点（`stations`）与折线路线的第一版 JSON 契约并提供两份内置示例。AGV 产生器可上传 NDC8 DXF，将整张路线规划图作为场景参考层，并将编号节点、业务站点映射（`Ndc8_Activity_*`）与路径导出为兼容 JSON。见 [AGV 地图接口](agv-map.md)。

- 2026-11-18：修复 `rgv_nl` 在 `working_mode=1` 下光电已经归零、此前刷出的货物仍残留的问题。模式 1 现在把明确无货信号作为权威状态：立即销毁台上残留货物，不再等待 stacker 取货事件，并让空载货台返回 B 端；光电字段缺失或无法解析时仍保持原状态，不把未知误判为无货。

- 2026-11-18：新增诺力五期定制 RGV 的独立 `rgv_nl` MQTT 设备类型与驱动，不修改普通 conveyor/RGV 状态机。载货台主体沿 Z 轴在上下货位与 stacker 对接端往返，端点由整机几何、载货台包络及 A/B 端内偏值共同限制；首条有效报文按 `working_mode` 直接确定初始端点。模式 1 在光电有货时刷货、`movement_x` 非零时送往 stacker，到位交接后空台返回；模式 2 空台到对接端等 stacker 放货，接货回上下货位并在光电消失后销货、再次等待。载货台面取 `载货台主体` 下 `01` 节点的包围盒顶面中心；模型新增“启用内置站台”（默认启用）、站台尺寸和行走速度参数，内置货格真实挂载载货台并随动。独立 `rgvNlTelemetry` 与 `rgvNlCargoMeshes` 管理状态和货物，stacker 通过门面按货格宿主类型分流交接。

- 2026-11-18：修复诺力 4005/4020 连续交接的货物消失与滞留。内部父→子、子→父互换在请求任务已有实物时不再给另一方旧货改号；旧货已有接货订阅但尚未到交接点时保留原货和任务，交付后才接入下一托。已明确的内部交接以主输送/移栽中心线交点为唯一终点，并按位置差校正走行方向，避免相邻设备交点的毫米级偏差或历史方向把货物钳停在 4020。

- 2026-11-18：编辑器和 Viewer 性能报告区分 CPU 帧耗时、按需采样的 WebGL2 GPU 帧耗时与逐帧间隔；打开报告列出最长十项 renderer 长任务及阶段重叠，阴影明细按实际绘制计量，不影响静态阴影缓存。新增离线 B–A–A–B 归因入口和 CI 双端首屏 JS 体积门禁，更新 Electron 42 补丁、MQTT 和 ZIP 依赖。默认画质和既有场景优化开关不变。见 [性能复核与验收记录](performance-baseline-review-2026-11-18.md)。

- 2026-11-17：修复模型生成器产物点击聚焦被 GLB 零顶点 `__root__` 包装节点拉偏的问题。生成货物的聚焦包围盒现在只合并真实可见、有顶点的网格，隐藏几何不再参与；空箱/满箱等规则目标共用同一修正。

- 2026-11-17：修复复合辊筒移载货物先到主输送末端、再倒退到内部移栽中心的问题。4008/4019 这类复合交叉点现在作为路由决策点：未收到内部或直行下游的同任务订阅时在交叉点等待；直行路由明确后正常交付，内部移载须到交叉点才交接，且零偏移交叉点同样有效。普通输送线的外部直角零偏移规则不变。

- 2026-11-17：输送线数据驱动新增实例级「在机货任务策略」；任务下发器可选择「新任务覆盖在机货」，收到新 task 时直接改写同一货物，跳过旧任务优先交付、3/10/30 秒复用宽限及上游新货销毁规则，避免 4006 这类设备与下游等待任务错配。默认保持原任务，旧场景与普通输送线的双货、排队、提升机保护不变；实时驱动和历史回放共用配置语义。

- 2026-11-17：辊筒链条机模型包补齐内置站台：新增“启用站台 / 站台位于B端 / 站台长度 / 站台宽度 / 站台高度”参数与 `builtInSlotBinding` 声明。启用后在端部台面创建 1×1 绑定货格，货格底面贴 G 顶面、横向居中、占端部 `platformLength`；布局由脚本写 `metadata.builtInSlotLayout`，随长度/宽度/高度与端别实时跟随，不生成额外几何。未启用时删除布局字段，停用即不再按旧位置放置。

- 2026-11-17：输送线表面箭头的自动宽度支持模型脚本输出的 `metadata.conveyorSurfaceWidth`（米，与自动包围盒同一空间）：载货面只是窄导轨时（如辊筒链条机的 `G` 仅约 `7cm` 宽），箭头不再被节点横向跨度压窄，箭头宽度也能恢复配置值。实例显式宽度仍优先，指定“输送面部件”时不使用脚本宽度；字段缺失时行为与旧版一致。宽度必须在电机参数之前测量，避免“显示电机/电机距离”收拢或平移参照部件导致箭头与货物中心漂移。

- 2026-11-16：输送线「启动光电同步」（`telemetryBinding.cargoInitialSync`）改为默认开启，历史场景未写该字段也生效；特殊设备可在 Inspector 取消勾选，显式写入 `false` 关闭。首次加载或模型重置后，停线时首条有效快照、运行中连续 3 条新快照确认前端或后端光电有货且报文带 task，就在对应测点端补建本机货箱；同 task 已被其它设备持有时不重复建，物化后先滞留，线体实际走行前不响应下游订阅交付。无 task 不建箱。

- 2026-11-16：修复堆垛机与多穿小车向输送线内置站台放货时，站台货格误配 Fetch 导致货物不再交接、最终消失的问题：目标货格宿主是输送线时一律按站台交接处理，不再解析 Fetch 排号（`isConveyorPlatformLocator`），误配场景仍由输送线接手同一货物；定位线框 Inspector 的 Fetch 数据驱动区对站台货格增加说明，启用时提示会跳过站台交接。

- 2026-11-13：修复 miniload 堆垛机面板速度设置未生效的问题；显式 forkSpeed 不再被现场高 RPM 覆盖，显式 travelSpeed/liftSpeed 不再叠加自适应追赶。货叉伸出与主动收叉共用设定值；未设置面板速度时仍保留 RPM 换算和自适应追赶行为。

- 2026-11-13：修复 4019 向 4015 直角移交时货物停在中心线交叉点却无法交付的问题；任务定向设备的走行与交付判定现共用直角交叉点终点，无交叉点才回退普通行程端口，避免两侧终点口径不一致导致永久等待。

- 2026-11-13：复合辊筒移载逻辑子设备的货物走行与交接改为只按任务订阅路线和目标端口判定，不再使用 movement_y 升降门控；覆盖 4014 → 4018 → 4019 → 4015 全低位现场时序，内部主次任务仍可双向互换，未到外部目标端口时不得提前交付。

- 2026-11-13：修复复合辊筒移载主次设备任务互换时货物卡在移栽机构的问题；内部交接允许无旧任务订阅者的在机货按另一方新任务改号，保留持货方后续任务边沿，移栽低位可交回本机主输送，并避免交付通知造成同一货物立即反向回拉。普通输送线异任务保护与外部移栽升降/端口门控不变。

- 2026-11-13：修复堆垛机在到达目标前进入放货相位时沿用起始货架 Fetch 排号的问题；货物随叉转场到不同货格后重新判定排号，落货解绑后保持固定，避免非 Fetch 输送线站台跳过交接并被起始排库存同步误删。

- 2026-11-13：修复辊筒移载复合设备的逻辑子设备在数据驱动面板中输入后立即回退的问题；遥测绑定更新命令现支持逻辑子设备，第二设备号等字段可正常编辑、撤销并随场景保存。

- 2026-11-12：辊筒移载支持一套模型绑定主输送与独立移栽设备号：模型包通过 `subDevices` 声明角色，场景以逻辑子设备保存独立 MQTT 绑定，支持 `4014 → 4018 → 4019 → 4015` 内部链路与逐跳升降交接。宿主与移栽分别使用单轴 `travel`，移栽通过 `directionSource='task'` 定向、`cargo.lift` 消费 movement_y；home 停在接货位置，raised 放行，lowering 保持路线。历史场景在模型同步/打开时幂等补建复合分组，保留宿主及业务引用；第二设备号留空提示手动填写，未填写不驱动，保存后才持久化。未发布任何旧 `crossTravel` 模型包，因此不保留该过渡实现。源模型包与资产索引已同步。

- 2026-11-12：修正多穿货架内置货格长度方向的列步距：实物副本与虚拟货格统一按 `货格长度 + 标记001 X 向厚度` 排布，与高度方向计入层板厚度的规则一致；步距在副本落盘前测量，避免整列包围盒污染厚度，货格自身长度与首列中心保持不变；列拆分后的首格居中改用净货格长度，不再把架体厚度计入退让量。源模型包、编辑器副本及资产索引已同步。

- 2026-11-12：多穿货架勾选「隐藏对侧货架」后，启用内置货格只生成启用侧虚拟货格：双侧 4/2 排分别折算为本侧 2/1 排。启用与隐藏按提交后的完整参数快照共同对账，操作顺序不影响结果；恢复双侧保留本侧实体身份并只补建对侧排，未声明单侧参数的旧模型行为不变。

- 2026-11-12：补充线首站台本机 `task=0` 时的出库可视化交接：外部放入货物尚未取得首次出库任务、旧任务无下游订阅时，下游首次非零任务订阅会驱动同一货物换号并自驱到本机出口，再交付订阅方；不从站台直接交付，不扩展到普通输送线，也不回写 WCS/PLC。数据驱动指南已同步记录触发条件和边界。

- 2026-11-11：修复线首站台接收堆垛机放入的旧任务货物后，出口生成新任务号仍因普通复用宽限与 MQTT 断流门控而滞留的问题。入口探测到执行放货的 stacker/RGV 不再误判为输送线上游，首次有效出库任务会立即复用同一货物并换号，不等待 3 秒宽限；货物仍须走到本机出口才能交付，旧任务已有下游订阅、普通双货/排队/提升机宽限及启动晚残留等待保护保持不变，无需修改场景或提高推送频率。

- 2026-11-11：修复内置货格货架旋转后顶部列号仍停留在原方向的问题。列号改用普通定位锚点继承货架完整位姿，billboard 平面仅负责朝向相机；货格列步距原地更新及旧场景加载沿用同一坐标约定，不需要修改场景文件。

- 2026-11-11：堆垛机驱动运动轴配置化：`dataDriven.motion.fork.axis` / `motion.travel.axis` 可声明货叉伸缩轴与大车行走轴（缺省 fork=x、travel=z，旧模型与普通堆垛机不变），货叉方向/行程解算、节点位移、行走定位与运动箭头统一按声明取轴。新版 miniload GLB 轴向与旧模型相差 90°（轨道沿 X、货叉沿 Z），miniload 包内已声明 fork.axis=z、travel.axis=x（项目与 3d-models 仓库同步）。

- 2026-11-11：货架库存 fetch 同步调整两处：①某排无记录时忽略该排渲染结果（不重建批次、保留既有货物），防止服务端瞬时异常/空数据把整排抹空；②isEmpty 回归纯业务标志、不再控制数字孪生渲染——此前无规则命中的空货位被隐式抑制不显示，现在所有记录照常渲染；需要空/非空拆分显示时，在生成规则中显式配置 isEmpty 属性匹配即可。格口抑制解除（服务端确认该格已空、设备交接完成）的簿记不受影响。

- 2026-11-11：miniload 夹抱式堆垛机货叉改为主动取放相位状态机（仿多穿小车）：报文 movement_z=1/3 仅作伸出启动信号，伸到叉尖越过货格远端面（+咬合深度）即绑定/解绑，随后动画自动收叉回零，不再等 movement_z=2/4 收叉指令——消除"伸叉到位后插在货架里等真实设备相位"的观感，调快叉速只会缩短整个取放循环；同一 command 相位收叉完成后不重复伸叉，command 切换（取货转放货等）才允许下一轮，放货在收叉归零时当场落账（解绑/留存/交接，与相位退出兜底幂等）。仅对声明 cargoPlatformNodes 的夹抱式模型启用，普通堆垛机仍按 movement_z 遥测驱动。

- 2026-11-11：堆垛机数据驱动新增"巷道编号"：front_/to_ 货格解析本机 assetCode 绑定优先，未命中且配置巷道编号时回退匹配同一巷道（aisleCode）的货格，货格可只绑巷道供同巷道多台堆垛机共用；未配置时行为不变。miniload 模型包模型参数新增水平速度（travelSpeed 0.8）/垂直速度（liftSpeed 0.3）/伸叉速度（forkSpeed 0.5），与双立柱堆垛机一致，缺省沿用 dataDriven，MQTT 有效 rpm 时仍按实时转速驱动。

- 2026-11-11：miniload 夹抱式堆垛机取货伸叉行程覆盖货物整个几何体，并修复两侧伸出不一致的速度 bug：叉尖对标目标改为"货格远端面 + 咬合深度"（货格半深按 cellSize.width 在货叉轴上的投影解算，完全由货格几何决定，不依赖货箱异步加载与包围盒测量）；`readSpeed` 改为取 rpm 绝对值——报文 rpm 符号只表示旋转方向，此前负 rpm（11/12 排 mv3/4 侧）被当成无速度回退默认速度，导致该侧动画 2~3 倍速、与 14 排侧（正 rpm 走 rpm 换算）行程不一致；miniload 包 rpmToMetersPerSecond 按报文实测速度校准 0.045 → 0.09（行走/升降/货叉均与编码器实测一致），货叉伸出/缩回可在相位窗口内完成。旧堆垛机（未声明 cargoPlatformNodes）行程解算不变，仅统一受益于 rpm 绝对值修正。
- 2026-11-17：从最近文件按路径打开场景时，如果请求在确认后失效，编辑器会撤销该请求的发布归属。继续发布使用实际打开的场景，新请求已建立的归属会保留。
- 2026-11-17：普通方向光的手动阴影距离现在能在渲染后保持生效，级联阴影会随相机裁剪面调整覆盖范围。编辑器与 Viewer 在单图和级联间切换时刷新接收面的着色器缓存。见[方向光覆盖距离](hybrid-lighting.md)。

- 2026-11-12：爆炸图按钮支持从当前项目的其他大屏选择 Runtime，按钮所在大屏无需放置 Runtime。绑定同时记录项目、大屏和组件身份；引用内容页与设备浮层通过当前主屏中已加载的实例联动，保留来源与设备代次校验。服务端校验目标真实归属，同项目复制保留目标，换项目须重新绑定。独立标签页不共享场景选择。图文教程更新为“主屏 Runtime + 无 Runtime 子屏按钮”的操作示例。

- 2026-11-12：设备零件爆炸图改由数据中台大屏配置。模型管理分别登记场景低模与爆炸图高模，完整 meta 与零件规则入库并随版本冻结；普通按钮及按钮组新增“爆炸图”事件，按场景传来的真实设备类型选择固定高模版本，加载后自动展开。场景无需填写高模零件 JSON；独立 Babylon Viewer 支持复原、选择、聚焦和隔离，同设备表格记录可复用详情定位零件。保存、发布、同库克隆和模型删除覆盖固定引用，跨库转移仍明确拒绝；旧场景高模绑定保持兼容。新按钮流程需要中台在线，已有 Viewer 须重新发布。配置与边界见[设备零件爆炸图与大屏联动](inspection-detail.md)，截图与操作步骤见[新版图文教程](inspection-guide.html)。

- 2026-11-10：编辑器运行预览与数字孪生 Viewer 开启手动漫游后，点击模型、货格或生成产物时跳过点击绑定中的聚焦动作，不再退出漫游或跳转相机；仍按原绑定显示选中轮廓、发送点击事件并联动大屏。关闭漫游后恢复原有点击聚焦行为，搜索等显式定位保持不变。已有数字孪生发布包需重新发布 Viewer 后生效。

- 2026-11-10：miniload 夹抱式堆垛机伸叉改为叉尖对标：货叉尖端（二段叉沿伸出方向最远端）推进到料箱中心 + 夹抱咬合深度（dataDriven.motion.fork.clampEngage，默认 0.05m）即停——货箱几何（刷在格口的料箱）与货叉几何都已知，两侧取放各自恰好伸到"够到料箱"，不再受货叉停放位置是否居中、伸出行程几何解算退化的影响。旧堆垛机（未声明 cargoPlatformNodes）保持叉中心对标语义不变。

- 2026-11-10：miniload 夹抱式堆垛机绑定货物改为滑移跟随：货物在「货叉收回位中心（随大车走行/升降，即用户验证正确的载货停位中心）」与格口支撑位之间按货叉伸出比例插值（比例分母带符号，货叉轴两侧取放一致），竖直仍按载货台面顶面——绑定瞬间货物在格口零跳变，收叉回零精确停在收回位中心（与几何解算伸出行程是否准确无关，14 排那种退化解算回退全行程也不再带偏停位），放货伸出时货物被拨指推到目标格；同时修复取货缩回被相位跳变打断时货物被误当作放货在中转格口解绑的问题，在途货继续随叉到真正放货格。旧堆垛机（未声明 cargoPlatformNodes）行为不变。

- 2026-11-10：miniload 夹抱式堆垛机取货后货物精确停在载货台正中：叉上货物锚点从"货叉包围盒中心"改为"载货台中心 + 货叉伸缩量"——取放货时货物仍随拨指推出/拉回（位移与货叉一致），收叉回零时正好落在载货台面中心，不再受 GLB 货叉装配偏差影响；升降对位与载货竖直锚定仍按载货台面顶面。旧堆垛机（未声明 cargoPlatformNodes）行为不变。

- 2026-11-09：Fetch 数据驱动的模型生成器不再硬过滤 isEmpty：此前库存记录在进规则匹配前就被 `!record.isEmpty` 丢弃，空货位永远空白，且服务端把 isEmpty 发成字符串 `"false"` 时该记录会被误判为空而不渲染。现在所有记录都进入生成规则匹配，无规则命中的空货位保持不渲染（旧场景行为不变），有货位回退共享模板/内置立方体；在生成规则中按 `isEmpty=true` / `isEmpty=false` 两条规则即可为空货位与非空货位拆分显示不同模型。isEmpty 值支持布尔、字符串和数字写法。
- 2026-10-20：内置货格新增「留存货物」开关（每排一个）：多穿小车或堆垛机放货后，货物留在格口支撑位不再立即消失，直到设备再次取同格时接管同一货物实例。开启后该格在 fetch 驱动的货架中建立持久抑制，定时/单排同步不会删除或重复渲染；关闭时保持原有 fetch 清算/即时销毁行为。场景格式仍为 v5，旧场景缺省关闭。
- 2026-09-20：货架库存 fetch 同步新增定时全量触发：工具栏“配置 Fetch 请求”可设同步间隔（秒，默认 60、最小 10，填 0 表示只在进入运行预览时同步一次），编辑器运行预览与数字孪生发布包 Viewer 都按该间隔持续拉取，覆盖外部改库存的盲区。定时 tick 遇到在途请求（如放货单排同步）会跳过本轮，避免抢走响应代际导致格口抑制不解除、停留货箱不销毁；定时失败提示只打印一次，链路恢复后再失败会重新提示。间隔为场景配置项，随场景保存并进入发布包。
- 2026-09-20：货架格口抑制新增数据确认解除：设备取货后该格被抑制隐藏货物，此前要等同一排下次放货才恢复可见，期间外部入库的新货不显示；现在任何 fetch 响应（含定时全量）确认该格已空即自动恢复该格渲染。该排仍有待清算保留货箱时不做解除，避免与保留货箱双显；取货本身仍不触发单排同步（服务端此刻常未更新，会双显）。
- 2026-09-08：修复点击绑定选自共享库、场景模型使用工程快照时预览不命中且发布清空槽位的问题；支持同设备多个历史快照和包内子模型，保留绑定单独引用的模型资源。数字孪生 DIST 同时保留 CAD 组件与 DXF，大图 Worker 使用部署资源 URL。已有发布包需要使用更新后的编辑器重新发布。
- 2026-09-04：点击事件绑定的“展示图表”现在保存完整的数据中台项目/大屏标识。从同项目数据中台大屏打开重新发布的数字孪生后，点击已绑定模型或货格单元会在执行高亮/聚焦的同时，请求外层宿主展示对应大屏；旧场景中的 `data-platform-screen:<projectId>:<screenId>` 稳定 ID 会自动迁移，不需要重新绑定。
- 2026-09-02：Toolbar 新增场景全屏按钮（运行/停止旁），`F11` 同步切换；全屏时隐藏 Hierarchy/Inspector/Project/Console，Scene 画布铺满窗口并请求系统全屏，失败时退化为窗口内最大化。运行预览可继续停止场景；发布 Viewer 右上角提供相同入口。`Esc` 或再次点击退出，返回首页前会先退出全屏。
- 2026-09-01：数字孪生 Project 图表库接入已绑定数据中台项目的大屏配置，只自动分页同步完整大屏卡片，不解析大屏内部图表；未绑定项目不发起请求且清空跨项目展示，网络失败时保留旧项目索引并提供重试入口。
- 2026-08-28：数据中台普通/组合模型改为 Sidecar 增量同步，打开场景先关联本地缓存且不等待后台下载；内容未变化时保持稳定 `assetRevision`，只对真实运行时变化的模型执行选择性刷新，避免重复加载和重新合批。
- 2026-08-28：发布后的数字孪生 Viewer 默认隐藏自动巡检与手动漫游浮窗；两者只能由大屏组件对应按钮发送的 `startAutoPatrol` / `startManualRoam` 命令打开，并保持互斥显示。两个浮窗在桌面和窄屏下均位于右下角，展开和收起时保持位置，触屏漫游动作按钮向上避让；升级后需重新发布数字孪生并刷新大屏生效。鼠标左右键组合仅切换运行状态层，状态层继续每秒刷新 Babylon FPS；普通独立 Web 部署和编辑器运行预览保持原有显示行为。
- 2026-08-28：自动巡检取消场景障碍与地面可达性检测，编辑录点、运行预览和发布 Viewer 均允许路线直接穿过模型。
- 2026-08-27：加快打开场景后的环境模型加载：环境 GLB 不再挤占设备模型 4 路并发，会话内同源环境只解析一次；`editor-asset://` 对 GLB/贴图启用 ETag 协商缓存；视口创建时预热 Draco WASM；发布 Viewer 设备场景可先就绪，环境后台显现。可用 `npm run optimize:environment-glb` 把厂区 PNG 转成 KTX2。
- 2026-08-27：场景未摆放手动漫游 POI 时，运行预览和发布 Viewer 不再显示漫游面板，也不对外暴露 `startManualRoam`；只有摆放出生点后才开放人物漫游。
- 2026-08-27：手动漫游碰撞改为邻域分层：廉价网格保留三角碰撞，中小型高模走 AABB 代理，厂区环境等高模只抽取人物附近三角；人物 `surroundingMeshes` 不再扫描全场景碰撞网格，避免加入物理碰撞后 FPS 腰斩。
- 2026-08-27：修复手动漫游人物走动姿势与位移不同步：程序化步态相位按实际水平速度推进，一个完整左右换步对应 `1.6 m`；摇杆半幅、行走灵敏度与奔跑都会同步降低或提高步频。内置走/跑动画片段同样按当前速度缩放播放倍率，避免滑步或原地碎步。
- 2026-08-26：修复跨机器打开数字孪生场景时环境模型仍加载旧工作区绝对路径的问题：受管缓存环境会在 Babylon 首次加载前按稳定资源身份重关联到当前共享缓存，保留场景显示设置且不产生无意义 dirty；SOURCE 发布同时把环境缓存复制为便携资源并改写场景引用，避免发布包携带本机路径。
- 2026-08-25：运行预览和发布 Viewer 新增完整手动漫游闭环：人物 GLB 后跟随、第一/第三人称、键鼠/触摸/手柄、Pointer Lock、地面/飞行、重力跳跃、坡度和台阶、平滑复位、灵敏度调节、碰撞调试及与巡检/外部定位的相机互斥。普通廉价 Mesh 保留三角碰撞，阵列、thin instance 与中小型高模使用人物邻域 AABB 代理，超大环境高模改为邻域局部三角；默认人物无 skin/animation，运行时使用 GPU Morph Target 生成可见的四肢交替步态。
- 2026-09-02：大屏搜索按模型 `modelAsset.assetCode`、虚拟货格 `locator.assetId` 依次精确匹配；库位号指虚拟货格上的资产编号，编号未命中时仍兼容「排-列-层」。单格聚焦具体格子，多格编号聚焦整个虚拟货格；内置货格与宿主同号时仍优先定位模型。聚焦成功后执行与鼠标点击相同的事件绑定和选中逻辑，取消或失败的请求不触发点击。协议与场景格式保持兼容，已有发布场景须使用新版桌面端重新发布 Viewer 才能生效。
- 2026-08-21：发布 Viewer 的 `focusAsset` 在模型资产编号未命中后，继续按「排-列-层」定位虚拟货格单格；相机关注该格世界包围盒，并在 3 秒内高亮单格而非整面货架。内置货格默认仍隐藏，搜索命中后才露出线框。协议 payload 与 capabilities 保持 v1 不变。
- 2026-08-21：修复发布 Viewer 未按编辑器鼠标灵敏度运行：场景 `sceneSettings.sensitivity` 随发布包保存并在 Viewer 启动时应用；画布 `ResizeObserver` 在 iframe/全屏尺寸变化后重新计算平移幅度，避免默认小画布把中键拖拽放大。
- 2026-08-26：默认阴影改为不影响帧率的缓存地面方案：性能/均衡档只渲染一次阴影贴图，设备模型只投射、环境底座和阴影地面接收；高质量档才启用全场实时级联阴影。Inspector 质量选项与说明已同步。
- 2026-08-21：修复场景阴影优化后模型影子不可见：设备影子画在环境地面和阴影接收面上，而不是只埋在专用地面下。Inspector 仍可调节开关、质量、浓度、阴影地面、自动太阳方位/高度/强度、覆盖距离、bias/normalBias、补光强度和环境光上限，设置随场景文件保存，发布 Viewer 同步生效。
- 2026-08-13：修复链条机点击空洞区域也会被选中的问题；链条机仅按真实可见几何拾取，点击整体包围盒内但无几何的空隙不再误选，Shelf、多穿货架及其它模型原有包围盒补充拾取保持不变。
- 2026-08-12：MQTT 配置弹窗新增“测试连接”；测试直接使用未保存草稿建立与正式运行隔离的临时连接，只有 Broker 会话和全部有效订阅 Topic 均收到成功 SUBACK 后才显示成功。测试成功、失败、超时、连接字段变化或关闭弹窗时都会清理临时连接，不保存配置、不启动运行预览，也不写入正式 MQTT 状态或设备遥测。
- 2026-08-10：Hierarchy 单选文件夹或任意多选群组时，右侧 Inspector 新增可编辑空间信息：位置字段以世界包围盒中心为绝对坐标，修改后整体平移；旋转字段以首个参与对象为参考角度，修改后全部成员绕群组中心旋转，并继续形成单条撤销记录。缩放行按现有约束显示为 1 且禁用；异步几何、空群组和锁定群组保留明确状态提示，不改变场景 JSON 或文件夹 Transform 语义。
- 2026-08-05：Project 资源库新增“特效库”页签并放置在 POI 库之后，原 POI 库中的 16 种内置 EFF 全部迁入特效库；POI 库仅保留自动巡检、模型生成器、图表立标、图表面板、报警管理器和手动漫游。特效卡片、底层 `poiEffect` 场景协议及运行行为保持兼容，Inspector 用户可见术语同步改为“特效”。
- 2026-08-05：Scene View 新增与 Hierarchy 同步的 `Ctrl/Cmd + 左键`多选：短点击实体可追加或移除，Ctrl 拖拽继续平移相机，空白 Ctrl 点击保留选区；任意多选和文件夹混合选区会递归展开并在完整世界包围盒中心显示世界坐标组合 Gizmo，支持原子移动、旋转和单条撤销记录，不支持组合缩放。任一锁定成员会阻止整组，异步几何全部就绪前隐藏 Gizmo，恢复单选后还原原工具与坐标空间。
- 2026-08-05：POI 库新增“自动巡检”：支持多路线、F1 当前相机视角录制/覆盖、编号节点与路径辅助、节点排序和受限 Gizmo、平滑/直线路径、单次/循环/往返播放、移动/停留时间、手动相机接管暂停、返回巡检前视角、运行预览/Viewer 悬浮控制器以及全场唯一自动启动路线；节点使用路线局部坐标持久化，路线整体移动/旋转后仍保持相对取景。后续已补齐路线校验、事件触发与响应、巡检记录、断网补报、历史回放和自动视角切换。
- 2026-08-05：Scene View 为 Point/Directional 灯光新增编辑器专用球形/方向箭头标记，可直接点击选择并使用类型受限的 Transform Gizmo；Point 支持移动，Directional 支持移动和旋转，灯光继续排除 Shift 阵列。标记维持近似固定屏幕尺寸、接受正常遮挡，只在编辑态显示且不参与阴影；Inspector 同步隐藏无效字段并将 Hemispheric 的方向向量标为 direction。场景版本和序列化格式保持不变。
- 2026-08-04：Scene View 新增视口定向罗盘：SVG ViewCube 实时显示世界三轴，六面/正负轴端点支持约 200 ms 标准视角切换和硬锁，同面再次点击退出；正交投影、二维 WASD 平移、Home 复位、显式视角保存、运行预览和小视口缩放已接入，发布 Viewer 从保存方向启动但保持自由旋转。

- 2026-08-04：环境模型原单位默认改为 `centimeter`：本地单 GLB 导入、数据中台缺失单位元数据的环境资源以及渲染端缺省兜底统一使用 `0.01 m` 换算；普通模型默认 `meter` 和旧场景米制兼容保持不变。
- 2026-08-04：Hierarchy 文件夹群组在既有世界坐标移动基础上新增绕当前世界包围盒中心旋转：全部成员的位置与自身旋转同步变化、缩放保持不变，普通节点与 thinInstance 均支持可取消预览；隐藏或尚未加载成员仍写回最终 Transform，整组提交只形成一条撤销/重做记录。文件夹群组继续强制世界坐标且不支持缩放，不新增文件夹 Transform，也不改变场景版本或序列化格式。
- 2026-08-04：修正 Project 资源库分类：HDR/EXR 以及 `kind: skybox` 的天空盒资源只展示在“天空盒库” Tab，不再重复混入模型库；模型库空状态也仅按普通模型资产判断。
- 2026-08-04：补齐数字孪生场景阴影链路：方向光和点光源自动创建阴影生成器，现有及异步加载的基础 Mesh、导入模型、模型生成器输出和环境模型统一参与投射/接收阴影；编辑器地面辅助网格、CAD 线稿和天空盒继续排除，灯光删除或类型切换时同步释放阴影贴图。
- 2026-08-04：发布后的数字孪生 Viewer 在场景就绪后默认隐藏运行状态层；同时按下鼠标左键和右键可在一次完整组合按压中切换一次显示/隐藏，且不改变右键旋转、左键选择等既有相机操作。加载、启动阻断、WebGL/环境运行异常和 MQTT 错误仍会自动展示。
- 2026-08-04：统一数字孪生相机运动幅度并保留原有键位：右键旋转、中键移动、Ctrl+左键平移、左键短点击选择、滚轮缩放；默认旋转统一为 `0.3°/px`，平移按取景高度保持约 `1:1` 屏幕像素幅度，滚轮每档缩放当前距离的 `5%`，灵敏度仅作为倍率。模型表面上的相机操作继续穿透拾取层，近距保护保持不变。详见 `docs/digital-twin-camera-control-standard.md`。
- 2026-08-03：修复发布后的独立 Web Viewer 可静默回退软件 WebGL、拖动时出现低帧率和类似撕裂观感的问题：Viewer 现在显式要求硬件加速，共享 Babylon Engine 恢复 `requireHardwareAcceleration` 的严格语义，使用 `high-performance`、`failIfMajorPerformanceCaveat=true`、`desynchronized=false`，并校验实际 renderer；SwiftShader、WARP、llvmpipe 等软件实现会直接阻断并展示浏览器硬件加速排查提示。新增 `npm run smoke:viewer:gpu` 固化发布 Viewer 的 GPU 与帧同步契约。
- 2026-07-31：天空盒基础直径扩大到 `10000 m`，尺寸倍率统一为 `0.1–1.0` 等比缩放并显示实际直径；含天空盒场景最低可视距离自动迁移为 `12000 m`，按 F 聚焦临时提升到 `20000 m`。相机在球体内部时背景点击不再误选天空盒，从外部查看时仍可点击球面；编辑器与导出 Viewer 保持一致。
- 2026-07-31：场景“保存当前视角”扩展为完整启动视角，显式记录相机位姿、轨道/俯视朝向与透视/正交投影；所有编辑器场景加载入口和导出 Web Viewer 会自动恢复，复位按钮恢复同一完整状态，旧场景兼容回退到轨道透视。场景文件保存仍只写入最后一次显式确认的视角，不会被后续临时观察角度覆盖；新增序列化兼容测试和 `npm run smoke:camera-view`。
- 2026-07-30：重构 Scene View 地面辅助网格：移除两个 `80,000 m` Ground、第二套 Shader、GlowLayer 和逐帧呼吸更新，改为单 Mesh、单 Shader 的相机局部有限网格；承载平面按主格吸附观察中心，Shader 使用有界世界原点余数保持米制坐标稳定，并提供细格/主格/粗格像素自适应、远端渐隐、正常深度遮挡和无深度写入。新增 `smoke:grid` 验证单 Draw 资源契约、事件驱动更新、正交覆盖、吸附稳定与资源释放。
- 2026-07-30：将项目天空盒升级为可见球体实体：两个 HDR/EXR 资源同时展示在模型库和天空盒库，点击或拖入 Scene 后进入 Hierarchy，并支持标准 Transform/Gizmo 移动、旋转、缩放、显隐和锁定；保留环境照明、旧场景迁移、独立 Viewer 导出以及加载失败保留旧效果。
- 2026-07-29：修复大场景修改模型参数时的实时卡顿：参数值变化不再重算/复制 10k–50k 全量编辑态实体计划，也不再调用完整 `SceneRuntime.sync()` 或重复提交成员未变化的基础 thinInstance 矩阵；编辑态按结构模板保持稳定源关系，不同参数值继续由独立参数变体宿主执行完整脚本和原 Geometry 渲染，撤销/重做、保存格式和运行预览语义不变。

- 2026-07-29：服务器模型同步与模型文件夹重导现在会把新下载的 TypeScript 参数脚本、`parameterScripts` / `animationScripts`、`modelParameters` 和 `dataDriven` 一并刷新到已有场景实例及模型生成器目标；数据中台显式返回的任意 `.ts` 不再因缺少 `.model.ts` 后缀而只落盘不登记。运行时脚本签名纳入 `assetRevision` 和脚本 meta，确保同路径覆盖后停止旧脚本、重新读取并启动新版本。

- 2026-07-29：修复所有参数化模型在正式阵列后修改源模型数值时的闪烁：源参数从默认值切出或恢复默认值期间，旧批次会持续显示到新参数宿主与 Geometry 完整 ready 后再原子替换，空输出或创建失败保留上一份有效画面；参数变体宿主在脚本编译和启动期间不进入 Active Mesh，不存在外置脚本运行时的阵列不再执行空宿主刷新。
- 2026-07-26：Hierarchy 单选文件夹新增整组世界坐标平移：递归高亮全部可显示后代，在世界包围盒中心显示移动 Gizmo；拖动期间普通节点与 thinInstance 逻辑实体走可取消运行时预览，松开后一次性写回全部普通后代位置并形成单条撤销记录。隐藏/未加载成员仍参与最终提交，任一文件夹后代锁定时原子阻止，空文件夹、多选和运行预览不显示组 Gizmo；不新增文件夹 Transform，不修改场景版本或序列化格式。

- 2026-07-25：撤销大场景屏幕空间方块/框架代理方案。`SceneRuntime` 与 `EntityArrayThinInstanceBatch` 不再创建或切换任何替代 Geometry；极远景、中景、近景及任意旋转视角都使用参数化脚本完整生成后的原模型顶点、索引、材质、纹理和全部部件。保留 thinInstance、空间分片、原模型 OBB 视锥裁剪、前到后不透明排序、单实体拾取和单实体高亮；性能 HUD 与真实场景 smoke 强制断言代理数为 0、原模型实体数等于场景模型总数。Intel UHD 630 的最新 10k 全景旋转保真报告 `2026-07-25T09-04-02-336Z` 验证刷新前后均为 10,000 个原模型、0 个代理，刷新后平均 `4.53 FPS`、GPU frame `223.72 ms`；该结果确认 GPU 几何吞吐边界，不冒充 30 FPS 达标。此前依赖代理得到的 33.07 FPS / 248.65 FPS 报告标记为已否决实验，不再作为发布证据。
- 2026-07-24：针对 RTX 5070 大场景报告中的 CPU/Draw Call 瓶颈扩展编辑态自动 thinInstance：新增 Box、GD、HCTS、WLTS 安全参数脚本，并把同模板的多个已有阵列源临时统一到一个真实源；原始场景、运行预览、参数变体、资产编号与遥测隔离不变。指定 113,110,088 字节场景的静态计划从 1,966 个真实模型源降至 18 个，其余 8,328 个模型实体走逻辑矩阵实例；旧 `modelArray.items` 源继续保留，避免兼容场景丢失隐藏阵列项。
- 2026-07-24：完成大场景交互第一阶段优化：Scene View 将纯选择变化从完整 `SceneRuntime.sync()` 拆到 `syncSelection()`，普通单选只刷新前后目标；共享模型/矩阵阵列描边按当前选区推导，thinInstance 选择缓冲通过实体连续区间差量改写。Hierarchy 使用 24px 固定行高、上下各 20 行 overscan 的虚拟窗口，10k/50k 行只保留受控 DOM。新增 1 Hz 性能 HUD 与最近一分钟 JSON 报告，采集 FPS、CPU/GPU frame time、Draw Call、active mesh、thinInstance、同步/分组耗时和 Long Task；Toolbar 新增“性能”复选框控制 HUD 显示与隐藏，隐藏期间持续采样并保留报告历史；同时新增 `npm run smoke:editor-performance` 数量级回归。
- 2026-07-24：Windows 正式打包版新增 `disable-gpu-sandbox`，与既有高性能 GPU 请求、软件 rasterizer 禁用和 Scene View 硬件 WebGL 严格校验共同固化到 `app.asar`；开发态继续保留 GPU sandbox，不绕过 Chromium GPU blocklist，也不固定 ANGLE 后端。生产 GPU smoke 新增开关策略检查，并在 Scene View 创建内置立方体后确认硬件 WebGL 上下文未丢失。该企业部署策略降低 GPU 进程隔离强度，使用方已明确接受相应安全风险。
- 2026-07-30：环境模型升级为单一全局场景底座：新环境按真实包围盒 X/Z 居中、Y=0 落地，旧场景继续保留 `X=-2m` 左侧摆放并提供显式转换；Inspector 新增源单位修正、位置/XYZ 旋转/统一缩放、显隐、透明度、幽灵显示、重置、聚焦、临时 Gizmo、加载状态和折叠统计。环境切换、变体、单位修正和同包重导采用候选容器事务，失败保留旧环境；编辑器、运行预览与导出 Viewer 共用同一静态环境运行时，不启用 GLB 相机、灯光、动画或脚本。环境聚焦同时修复 ArcRotate Target 高差导致相机翻到地下的问题。
- 2026-07-23：修复 thinInstance 模型阵列中每个逻辑模型的参数化脚本失效：运行时按完整模型参数快照分组，相同参数组合共享一个隐藏脚本宿主，不同组合独立执行声明式参数绑定和外置参数脚本；脚本输出继续一次性提交为 thinInstance，宿主不显示、不拾取。连续调参复用原宿主，恢复相同参数后自动合并批次，源 GLB 仍通过资产缓存复用。
- 2026-07-23：Windows NSIS 安装包补齐 GPU/WebGL 安装态回归：新增 `smoke-packaged-gpu.mjs` 直接校验生产主进程 GPU feature、活动显卡、启动开关和 Scene View 实际 renderer，并通过版本核对阻断旧安装程序；`npm run smoke:installer:gpu` 串联完整构建、NSIS 产物生成和生产 EXE 验证。Windows 打包继续复用已安装的 Electron runtime，并在 `afterPack` 清理默认入口文件，避免端点安全软件导致解压目录重命名失败。
- 2026-07-23：固化编辑器 GPU/WebGL 硬件加速契约：Electron 在 ready 前请求高性能 GPU，BrowserWindow 明确启用 WebGL；Scene View 使用 `powerPreference: high-performance`、`failIfMajorPerformanceCaveat: true` 并拒绝 SwiftShader/WARP/llvmpipe 等软件 renderer，初始化失败通过现有 Scene 错误遮罩呈现；新增 `npm run smoke:gpu` 验证 Electron GPU compositing、WebGL 状态、上下文属性和实际 renderer。当时独立 Web Viewer 兼容策略未改；该策略已于 2026-08-03 收紧为必须使用硬件 WebGL。
- 2026-07-23：Shift+Gizmo 单轴阵列从普通导入模型扩展到全部可阵列实体：新增内置 Mesh、虚拟定位线框、已解锁 CAD 参考层和 POI 特效的世界/局部正负轴投影测量与不可拾取临时预览；POI 纯粒子效果使用半透明范围代理，不复制粒子系统。文件夹、灯光和全局唯一模型生成器继续排除。阵列名称统一改为按源对象名称末尾数字递增，例如 `测试 1001 → 测试 1002/1003`，纯字符串追加序号且不再添加“副本”；导入模型和定位线框的资产编号继续独立递增。导入模型的临时预览与正式结果统一改为固定批次 Mesh + thinInstance 矩阵，正式阵列项持久化在源实体 `components.modelArray` 中，不再按数量创建模型实体、脚本和加载任务；非模型阵列保持普通实体复制。确认、取消、生命周期清理和单条撤销/重做语义保持不变，场景版本仍为 `1`。
- 2026-07-22：新增普通导入模型 Shift+Gizmo 单轴阵列：局部/世界 X/Y/Z 拖动按可见几何投影跨度生成零间距临时克隆，原模型保持原位，松开后共享阵列弹框可实时调整副本数量、净间距和编号规则；确认时名称与 `modelAsset.assetCode` 从源资产编号同步递增并原子检查冲突，整组副本以一条命令撤销/重做，取消、失焦、选择/模式/场景变化会清理预览且不修改场景格式。
- 2026-07-22：首页启动台新增数据中台地址配置弹窗，配置持久化到 Electron `userData/data-platform-config.json`；左侧“最近项目”由主进程通过 `POST /api/v1/projects/query` 拉取、校验并按更新时间展示业务项目，支持 `projectName` 搜索，并新增可信项目 ID 打开流程。当前格式工程包会安全下载、展开并加载唯一场景；无包、旧 `project.bjseditor` 或结构不兼容时进入空白场景；进入编辑器后后台全量同步普通、环境和组合模型。已使用 `http://127.0.0.1:8086` 完成真实联调：19 位业务 ID 无损保留，10 个普通模型共 25 个文件同步成功，Shelf 双 TS 脚本不再被旧换行拼接字段重复下载。
- 2026-07-21：按参考图片重做 YZJ 一体式移载机参数契约，新增精确长宽高、主体颜色、辊筒框架位置/长度、电机位置、腿 A/B、电机与辊轮皮控制；通过连通组件处理单体 GLB，保留旧场景、MQTT 与方向箭头兼容，并完成静态、浏览器视觉矩阵和真实 Electron Inspector 联动验证。

- 2026-07-17：完成 Scene View 大场景无损容量与稳定性优化：普通无脚本/无参数静态模型按 `sourceUrl + assetRevision + instancingMode` 复用单份源 `AssetContainer`，100 个同源实体 smoke 仅加载 1 次源资源、每实体保持 18 个独立实例 Mesh；SceneRuntime 改为实体引用驱动的增量同步，选择变化不再重跑全部模型参数/脚本/子 Mesh 收集；模型和环境加载统一限制为最多 4 并发；关闭无功能依赖的 `preserveDrawingBuffer`，保留抗锯齿与 stencil，并增加 WebGL context lost/restored 和 render error/recovered 可见恢复。当前 Shelf 回归按目标场景真实参数验证 `20 层 × 100 列 × 双深`（`cellWidth=1.2`、`cellHeight=1.2`、`supportLegHeight=0.2`、`cellDepth=1.183`、`deepSlotGap=1.2`），统计为 `denseBatch=18`、`thinInstances=16674`、`visibleMesh=18`。
- 2026-07-16：Stacker 参数化脚本新增 `appearanceColor`“模型外观颜色”参数，默认 `#ffffff` 保留原 PBR 贴图外观；每个实例按原材质懒克隆并复用专属材质，反复换色不累计材质、多个实例不串色，停止时恢复原材质并释放克隆。源包、`Assets/Models/Stacker`、可视夹具、演示场景和定向刷新后的资产索引已同步，`smoke:model-parameters` 覆盖颜色类型、默认/自定义/非法颜色、材质复用、停止恢复和共享原材质的双实例隔离。
- 2026-07-16：Toolbar 新增“俯”视角按钮；点击后通过 Zustand 临时请求驱动 Babylon ArcRotateCamera 保留当前 target/radius 切换到稳定俯视，并清除旋转、平移和缩放惯性。该操作不修改场景文档、已保存视角或撤销历史，运行预览中仍可使用，便于结合底层 CAD/DXF 图纸搭建场景。
- 2026-07-16：完成全部 12 个外部模型参数化脚本的米制适配：`多穿小车/辊道机/链条机/box/GD/HCTS/LED/RGV/Shelf/Stacker/WLTS/YZJ` 的长度字段与元数据统一使用 `m`；通用脚本改为在实体根米空间测量，过滤无顶点 glTF 占位 Mesh，根缩放后保持底部中心锚点，并区分模型基线与生成克隆的包围盒上下文。源包、`Assets/Models` 副本、Shelf/Stacker/YZJ 可视夹具和资产索引同步刷新；`smoke:model-parameters` 已接入 `smoke:units`。
- 2026-07-16：调整编辑器主布局边界：Toolbar 下方左侧 Hierarchy 与右侧 Inspector 贯通到窗口底部；Project 模型库和 Console 入口移动到中间列，仅占 Scene 画布同宽，并保留 Project 高度 `clamp(300px, 38vh, 460px)` 与 Console 30px 最小化入口。
- 2026-07-16：修复 Scene View 从模型表面轻微拖拽视角时仍触发模型选中的冲突；点击快照现在锁存 Babylon 已累计的相机输入，并以 alpha、beta、radius 或 target 的位姿变化兜底，只要本次会话驱动过相机，就优先按视角拖拽处理，模型拾取、Gizmo、F 聚焦、运行预览和纯单击选择语义保持不变。
- 2026-07-16：POI 库新增“移动双箭头”作为第 16 种 EFF；多组无贴图发光 `>>` 沿实体本地 `+X` 循环移动并在两端渐隐，Rotation 控制业务方向，Speed、Density、Intensity 分别控制速度、组数与亮度/线段尺度；每组折线预合并为 3 个动画 Mesh，默认 9 个、最大 18 个，避免逐段 draw call 膨胀。
- 2026-07-15：普通导入模型的米制实际尺寸改为编辑器原生能力：Inspector 的 `Model Asset` 区固定显示 X/Y/Z，测量汇总 `contentRoot` 下有效 Mesh 并投影到实体自身轴，包含源单位、参数化几何和用户 scale，旋转/平移不造成数值跳变；测量快照不持久化。模型包单位同时与参数脚本彻底解耦，只接受显式 `meta.json.lengthUnit`，缺失按 `meter / 1`、非法值拒绝，不再按参数或包围盒猜测。
- 2026-07-15：POI 库新增 15 种统一 EFF 特效，支持点击/拖拽创建、通用 Inspector 参数、完整场景实体编辑与 Babylon 实时渲染；运行时使用稳定实体根节点、透明拾取壳和单一逐帧调度器，粒子及动态材质资源不会写入场景文件。
- 2026-07-15：模型生成器升级为场景级全局自动模型管理器：POI 库卡片和拖拽入口保留，但 Transform 只控制编辑态青色配置标记；重复新建、复制、粘贴和阵列会被拦截，旧场景按 `entityIds` 第一个生成器生效。该生成器统一管理普通 Conveyor、普通 Stacker 与 `warehouseFlow` 的模板/规则，实际货物位置来自输送面、货叉、locator 或仓储状态机；普通设备无生成器、无模板或加载失败时回退默认 Box，`warehouseFlow` 无模板时继续 fail-closed。
- 2026-07-15：YZJ 一体式顶升移载参数化脚本新增 `frontSide/backSide`（Inspector 显示为 MQTT 前端方向/后端方向），与 `infeedSide/outfeedSide` 独立保存并写入 `metadata.logisticsFlow`；仓储运行时按显式前端→后端或后端→前端锚点对应 `front_has_goods/back_has_goods`，旧模型包继续兼容入料→出料路径，端点重合时 fail-closed。源包、项目副本、视觉夹具与项目资产索引已同步。
- 2026-07-15：为 `F:\3d-projects\Stacker MQTT Demo.scene.json` 增加 1004 → DDJ2 → 虚拟库位 → 1005 仓储入库/出库联动：Conveyor 协议位派生前后有货和顶升停准字段，1004 后端高位到位后 DDJ2 才接管；出库补齐 DDJ2 `command=3/4/5` 后端交接、1005 顶升下降和前端输出阶段。模型生成器用三条严格绑定启用 `warehouseFlow`，同一 `containerCode` 只保留一个实例，双叉无法消歧时冻结；入库完成实例脱离生成器保留在库位，出库复用同一实例，仓储设备旧默认 Box 被抑制，停止预览统一回收。详见 `docs/stacker-warehouse-flow.md`。
- 2026-07-15：为 `F:\3d-models\models\box` 增加 Box 纸箱米制参数化脚本和元数据；源 GLB 按厘米换算到米，Inspector 可直接编辑 `长度 (m)`、`宽度 (m)`、`高度 (m)`，默认 `0.32 × 0.18 × 0.18 m`，脚本按 X=宽、Y=高、Z=长从单位基线绝对缩放并补偿底部中心位置，同步当前项目 `Assets/Models/box` 副本，并刷新 `.babylon-editor/asset-index.json` 的 Box 快照与 `assetRevision`。
- 2026-07-15：修复模型紧凑 Inspector 的参数标签固定为 `52px` 并显示省略号的问题；普通参数与贴图参数标签改为自适应宽度，超长中文名称自动换行完整显示，输入控件保持可收缩，Transform 的 X/Y/Z 轴标签继续使用紧凑单行布局，非模型属性面板不受影响。
- 2026-07-14：模型阵列弹窗新增一次性资产编号规则，支持导入模型 `modelAsset.assetCode` 与虚拟定位线框 `locator.assetId`；规则示例 `${1}-1-1` 生成 `2-1-1`、`3-1-1`，`${001}` 保留前导零，空规则按末尾数字递增或追加序号；多个带编号对象多选时禁用自定义规则但各自默认递增，无编号对象不新增字段，原对象、粘贴语义、场景格式、撤销/重做和保存/加载保持不变。
- 2026-07-14：POI 库新增“模型生成器”，支持点击/拖拽创建、共享生成模板与有序条件规则槽位、多 MQTT 完整绑定、1–3600 秒 TTL、撤销/重做、保存重载和模型重导刷新；Babylon 运行时使用稳定根节点派生内置 Mesh 或项目模型，运行预览仅在最新有效快照命中规则时输出，TTL 超时、无快照或无命中会销毁输出并保持编辑态青色线框不实例化模板，派生输出不进入 Hierarchy。
- 2026-07-14：统一项目全链路米制单位契约：Cube/Sphere/Plane 使用集中米制基准；普通模型、模型生成器与环境模型在独立内容根节点应用源单位缩放；环境单位随场景保存并兼容旧场景；CAD 补齐 `$INSUNITS` 0–24、`$MEASUREMENT` 推断和明确毫米 fallback，普通/大文件解析、Inspector 与导入日志保持一致。
- 2026-07-14：模型库内置 Box 明确采用米制基准，资源卡片显示 `1 m × 1 m × 1 m`；拖入 Scene View 时中心自动抬高 `0.5 m` 使底面落地，选中后 Inspector 将 X/Y/Z 显示为 `size (m)`，底层 `Transform.scale` 与场景格式保持不变。
- 2026-07-14：修复模型阵列间距仅按实体根节点位移、对大型模型看起来无效，以及净间距 `0` 被错误回退为 `1m`、阵列后选中态切换到副本导致误以为原模型移动的问题；阵列步长统一为“选区世界包围盒轴向尺寸 + 用户输入净间距”，`0` 表示边缘贴合，原始选区的 Transform 与选中状态保持不变，模型几何未加载完成时会明确阻止错误阵列。
- 2026-07-13：修复 Stacker 默认原位与下轨左端缓冲头之间约 `0.562846 m` 的空隙；参数脚本在全部静态参数应用后，将 `dataDriven.motion.travel.nodes` 整组沿模型局部 Z 轴回贴，固定上下轨不移动，旋转、单位缩放与 MQTT 零位基线保持一致。
- 2026-07-13：修复环境 GLB 真实鼠标拖放：接收范围从环境预览按钮扩大到“环境模型”整条属性行，拖到文字、预览框或其子元素都会保持高亮并应用环境；仍严格校验环境专用 MIME 与 `libraryKind: environment`。同时明确导入模型的场景单位统一为米，普通模型保留源单位换算，直接环境 GLB 固定按 `meter / 1` 登记。
- 2026-07-13：环境库改为直接导入单个 GLB：文件选择器只接受 `.glb`，项目内保存为 `Assets/Environments/<安全化文件 stem>/<原 GLB 文件名>.glb` 独立包并保持 `libraryKind: environment`；导入前校验 GLB 结构，同名覆盖通过暂存、旧包备份和索引失败回滚保证一致性。拖入环境属性或点击应用后，运行时根据真实包围盒把模型右边界放到 `X=-2m`、底部落到 `Y=0`、Z 方向居中，使整个环境模型稳定显示在世界原点左侧；同包重导会使用新 `assetRevision` 自动刷新当前环境。普通模型库继续使用文件夹导入，旧环境包索引仍兼容。
- 2026-07-13：普通模型文件夹扫描器支持“所选目录本身就是模型包”的结构，根目录没有可判定主模型时仍继续扫描原有一级模型包子目录。
- 2026-07-12：修复 `F:\3d-models\test.dxf`（约 309 MB）导入卡死：大文件改由 Web Worker 轻量扫描并施加 `200000` 条折线 / `800000` 个点预览预算，过滤 `±1e20` 等异常哨兵坐标；Babylon LineSystem 按批次创建并在批次间让出事件循环，场景重新加载高复杂度 CAD 时依据持久化 `importMode` 继续走可取消的后台路径，删除实体或切换场景会终止未完成 Worker。目标文件 smoke 验证可在预算内完成并生成有限包围盒。
- 2026-07-12：完成 YZJ 一体式顶升移载方向箭头全链路：图片库内置透明发光箭头、Inspector texture 拖放、逻辑引用到开发/生产 URL 解析、`Ban.4` 顶面呼吸显示，以及 MQTT `movement_x` 正向/反向/停止/故障/无数据/恢复编辑态联动；开发与生产视觉页均通过，详见 `docs/yzj-parameter-visual-validation.md`。

- 2026-07-10：新增编辑器 MQTT 运行预览文档语义；保存/启用 MQTT 配置不再表示自动连接，只有点击 Toolbar “运行”并通过预检后才连接 broker 或启动本地模拟。运行态保持相机、选择、Hierarchy 搜索/展开、网格、诊断和 Console 可用，同时冻结 Gizmo、Inspector 修改、Hierarchy 变更、资源导入、保存加载、undo/redo 与 MQTT 配置；停止会断开 transport、清理运行时快照/货物/诊断和本次遥测触发动画，恢复运行前姿态且不回写 SceneDocument/history。
- 2026-07-10：模型库与环境库改为严格分库：普通模型导入复制到 `Assets/Models`，环境模型导入复制到 `Assets/Environments`，`.babylon-editor/asset-index.json` 升级为 v2；v1 旧条目默认归模型库且不移动旧文件，同名包重导只覆盖当前入口对应的目标库。模型库卡片只能拖入 Scene，环境库卡片只能点击应用或拖入环境属性区；`sceneSettings.environment` 与模型包 `meta.json` 格式保持不变。
- 2026-07-09：修复 Stacker 参数化后货叉悬浮问题；货叉长度缩放和间距调整前记录原始 GLB 底面锚点，`forkGap` 调距会剔除模型竖直轴分量，完成后再把两根货叉贴回原支撑平面。
- 2026-07-09：Stacker 货叉伸缩改为两段式行程；新增 `forkStageOneReach/forkStageTwoReach` 参数，近位只伸第一段，远位在第一段到位后继续伸第二段，并在本地模拟中覆盖近/远目标位。
- 2026-07-09：Scene View 地面网格改为固定大范围过程式网格线，取消按相机视野重定位造成的局部显示效果，远景查看时不再因局部网格范围不足而消失。
- 2026-07-09：重新导入项目模型包后，当前场景中引用同一模型包的导入模型实例会自动刷新模型、参数 schema 和外置脚本元数据；兼容的手动参数值与实例资产编号保持不变。
- 2026-07-09：修复 Inspector 中 rotation 直接暴露 Babylon 弧度导致的角度不匹配问题；属性面板现在按度显示和输入，store、Gizmo、场景文件与运行时仍保持内部弧度契约。
- 2026-07-09：优化底部 Project 模型库布局，图库区域加高后资源卡片按可用宽度自动换行，取消全屏下不必要的横向滚动条。
- 2026-07-09：新增环境库作为场景环境入口，支持点击应用环境模型，也支持把环境库模型卡片拖入 Inspector 的环境属性区。
- 2026-07-08：选中基础 Mesh/默认模型或导入模型实例时，右侧 Inspector 启用紧凑属性布局，压缩 Transform、材质、Model Asset 与模型参数区域的表单密度，同时保留灯光、CAD、虚拟定位线框等非模型对象的原属性面板布局。
- 2026-07-08：Console 从 Scene 下方常驻面板改为底部 Project 区域的最小化入口，点击后以弹窗显示日志，默认释放 Scene 视口高度。
- 2026-07-08：优化 Scene View 默认相机构图，`标准` 视野采用更远的观察距离和更低俯仰角，让地面网格不再铺满首屏，保留更多黑色背景可见范围。
- 2026-07-03：模型阵列方向扩展为 +X/-X/+Y/-Y/+Z/-Z 六向选择，阵列间距继续按米配置，负向阵列会按同一间距反向生成副本。
- 2026-07-03：补充通用 PLC/MQTT 遥测层文档；默认 topic 扩展为 `dt/factory/logistics/+/+/twindatadriven/joint`，说明 `data[].e/p/v`、`modelAsset.assetCode` 资产匹配、DDJ2 堆垛机字段、1001 输送线第一版语义和现场排查步骤。
- 2026-07-03：补齐 Stacker 前叉/后叉货物运行时语义；`front_containerCode/back_containerCode` 会创建内存货物并随对应货叉运动，`front_command/back_command=3/4/5` 且目标位有效时货物进入 locator 虚拟定位框，放货完成后条码清空也会保留在目标框内。
- 2026-07-02：修正 Stacker 遥测水平行走语义；`movement_x`/目标位只驱动模型脚本 `dataDriven.motion.travel.nodes` 声明的行走机构，`fixedNodes` 上下轨道保持固定，并将行走、升降、货叉伸缩合成为节点级世界偏移后再写回本地坐标。
- 2026-07-02：补强 Stacker 轨道约束；水平行走会按固定轨道包围范围夹紧，超出轨道长度的 `distance_x`、movement 积分或轨道外目标位不会把机体推出轨道端点。
- 2026-07-02：修复 Stacker demo 普通浏览器可视验证链路；旧版本曾按真实 GLB bounds 推断毫米单位，当前已改为仅读取 `meta.json.lengthUnit`，缺失按 `meter / 1`、显式非法值拒绝。Vite 开发期通过只读 `/__editor_asset__/` 加载本地模型包，运行时在归一化和外置脚本初始化完成后再启动 Stacker 遥测动画，避免加载即变形。
- 2026-07-02：新增无 broker 的 Stacker 本地模拟模式；MQ 配置可保存模拟资产、场景和间隔，浏览器运行时直接生成同协议数据写入内存遥测，演示场景默认启用 `DDJ2/cycle/500ms`。
- 2026-07-02：Stacker MQTT demo 场景改为直接引用 `F:\3d-models\models\Stacker` 真实模型包，保留 `DDJ2` 资产编号、`1-1-1/2-1-1/3-2-1` 目标位和本地模拟配置。
- 2026-07-02：新增 Stacker MQTT 演示场景和模拟发布脚本；场景内置 `DDJ2` 模型、`1-1-1/2-1-1/3-2-1` 目标位与默认 WebSocket MQTT 配置，模拟器支持目标位、全 0 movement 和急停场景。
- 2026-07-02：补充 Stacker MQTT 动作解析与目标位规则文档；说明 WebSocket 连接订阅、topic 资产编号匹配、payload 字段映射、目标位 locator 查找、编码器校准、故障暂停和实时数据不落盘边界。
- 2026-07-02：首页启动台调整为只展示项目与场景相关内容，保留最近项目、最近场景、新建场景、打开项目目录和打开场景文件入口；Project 面板继续独立承载模型库与内置资源创建。
- 2026-07-02：Toolbar 新增 MQTT 配置弹窗，支持保存 MQTT IP/域名、MQTT over WebSocket 地址和 topic；只填 IP 时自动补齐 `ws://<IP>:8083/mqtt`。连接 broker 与订阅 Stacker 动作数据现在由 Toolbar “运行”预检通过后触发。
- 2026-07-02：导入模型实例新增 `modelAsset.assetCode` 资产编号；模型包可用 `dataDriven.device.defaultAssetCode` 提供默认前缀，导入、旧场景加载、复制粘贴、模型阵列、Inspector 编辑、保存加载与运行时 metadata/外置脚本注入已接入同一字段。
- 2026-07-01：修复 YZJ“一体式顶升移载”模型参数化脚本；链条机主体、顶升平台和辊筒按 `ZT.2` / `Ban.4` / `GT.3` 分组处理，长宽高沿模型局部轴变化，辊筒密度沿设备宽度方向复制，并修正 `rollerWidth` 元数据最小值避免默认加载即变形。
- 2026-07-01：继续修复 YZJ 移载机 `chainLength` 变长后的主体变形；长度参数改为端部保护的顶点分段拉伸，两端支腿/端头只平移，中间侧梁和链条区域承担伸缩。
- 2026-07-01：修复 YZJ 移载机长度变化的视觉锚点；按“左侧固定、右侧延长”处理 `chainLength`，并补充 Playwright 左端基准线截图验证。
- 2026-07-01：新增 YZJ `platformLength` 参数，红框内 `Ban.4` 顶升移载模块长度可单独设置；整机 `chainLength` 加长时该模块保持默认长度，不再随整机一起拉伸。
- 2026-07-01：修复 Stacker 模型旋转后参数化变形方向错误的问题；脚本改为读取模型内容根节点的当前局部参数轴，并用任意世界方向投影处理主体长度、高度、载货台高度和货叉间距，避免旋转后仍按全局 X/Y/Z 变形。
- 2026-07-01：Console 面板右上角新增局部最小化/恢复按钮，最小化时隐藏日志列表并压缩 Console 行高，让 Scene 视口获得更多垂直空间；该状态仅保留在当前编辑会话中。
- 2026-07-01：新增 CAD/DXF 网格参考层导入，支持从 Toolbar 选择 `.dxf` 文件，将常见二维 CAD 线稿按米制换算后贴近地面网格显示；导入时显示读取、解析和创建进度，默认锁定且不可拾取，并支持保存/加载、Inspector 线色与透明度调整。
- 2026-07-01：修复复杂 CAD 图纸导入时 `Maximum call stack size exceeded` 的问题；DXF `INSERT` 块引用改为迭代式展开并跳过循环块引用，导入阶段解析结果会临时复用到 Babylon runtime，避免大图纸新导入后立即重复解析。
- 2026-07-01：Hierarchy 新增右键上下文菜单与批量操作，支持场景聚焦、库聚焦、批量隐藏/锁定/删除、内部复制粘贴、线性模型阵列、行内重命名、群组和解组，并接入 F/H/Ctrl+C/Ctrl+V/Ctrl+K/Ctrl+G/Shift+G/Delete 快捷键与单条撤销历史。
- 2026-07-01：左侧 Hierarchy 前置显示/锁定状态图标调整为蓝底白色线框按钮样式，并固定为紧凑双列，和模型树行高对齐。
- 2026-07-01：修复 `npm run dev:electron` 在 Windows 端口排除段覆盖 `5173-5222` 时无法启动的问题，开发脚本会继续向后扫描并输出端口失败原因摘要。
- 2026-07-01：模型库卡片改为参考图风格的深色缩略图卡片，并支持从模型包 `meta.json.thumbnail` 或 `meta.json.cover` 读取同包封面图。
- 2026-07-01：选中左侧 Hierarchy 文件夹时，Scene View 会同步高亮该文件夹下所有可显示模型，方便按分组检查场景对象。
- 2026-06-30：左侧 Hierarchy 新增搜索、新建分组文件夹、多选拖拽归组、拖回根层级，以及实体/文件夹显示隐藏、锁定解锁控制；文件夹状态会影响组内对象，并随场景保存/加载、撤销/重做与 Scene View 拾取/Gizmo 保护同步生效。
- 2026-06-30：模型库新增 `虚拟定位线框` 内置资产，支持点击或拖拽创建可拾取长方体线框，并在 Inspector 参数化编辑资产编号、长宽高，随场景保存/加载且支持撤销/重做。
- 2026-06-30：新增仓库内参数化示例资产，包含带 `meta.json.modelParameters` 的 `ParameterChainDemo` 模型包、包内 PNG 贴图、演示 `.scene.json` 场景和 README 最短验收流程。
- 2026-06-30：修复 `npm run dev:electron` 预热阶段递归扫描 Vite optimizer 产物导致启动过慢或失败的问题；预热器现在只递归应用源码静态依赖，外置模型脚本的 TypeScript 编译器改为运行脚本时延迟加载。
- 2026-06-30：导入模型包支持同目录外置 `.model.ts` 参数化脚本，脚本随模型包复制、登记、保存、授权并在 Babylon 模型加载后执行；新增 `scripts/sync-model-parameters-from-scripts.mjs` 用于从旧 `parameterScripts` 批量补齐 `modelParameters`。
- 2026-06-30：修复 `npm run dev:electron` 启动后可能只显示窗口壳、不显示编辑器内容的问题；开发脚本新增 `wait:renderer` 预热首屏 renderer 模块后再启动 Electron，主进程新增 renderer 加载诊断，React 入口新增错误边界，Scene View 对 WebGL/Babylon 初始化失败显示可读错误面板。
- 2026-06-30：导入模型新增参数化配置链路，支持读取 `meta.json.modelParameters`，在 Inspector 展示 number、color、boolean、enum、vector3、texture 参数，并通过安全 JSON DSL 实时驱动模型节点、网格、材质和贴图外观变化。
- 2026-06-30：修复 Scene View 鼠标滚轮靠近模型时可能变黑的问题，为编辑器相机增加近裁剪距离和最小观察半径保护，近距离查看模型细节时不再轻易裁空画面。
- 2026-06-29：Scene View 可视范围新增 Toolbar `视野` 下拉配置，支持 `近景`、`标准`、`远景`、`全景` 四档相机观察距离，便于按编辑场景大小快速切换取景范围。
- 2026-06-29：Scene View 地面辅助网格新增 Toolbar 显示/隐藏开关与 `1 m`、`2 m`、`5 m`、`10 m` 四档格子大小选择，默认格子大小调整为 `5 m`。
- 2026-06-29：下调 Scene View 地面网格与网格线 GlowLayer 的呼吸光晕透明度和强度，使网格只保留微弱呼吸效果，避免画面过亮。
- 2026-06-29：模型库新增半球光内置资源卡片，Toolbar 移除最后一个创建类按钮，基础对象与常用灯光统一从模型库创建。
- 2026-06-29：移除 Toolbar 中已迁移到模型库的立方体、球体、地面、方向光、点光源创建按钮，完成第一阶段 Toolbar 创建入口收缩。
- 2026-06-29：模型库新增立方体、球体、地面、方向光、点光源五个内置资源卡片，支持点击创建和拖拽到 Scene View 按落点创建。
- 2026-06-29：修复导入模型通过 Gizmo 移动后消失的问题，将源单位换算缩放隔离到模型内容节点，避免移动提交时把单位缩放误写回用户 Transform。
- 2026-06-29：编辑器主布局支持根据窗口尺寸自动自适应，在约 `1024×640` 及以上窗口中保持五面板可见，并通过 Toolbar、Project 页签和资源卡片内部横向滚动承接溢出。
- 2026-06-29：模型库真实模型卡片支持拖拽到 Scene View，并按鼠标释放位置投射到地面平面创建模型实体。
- 2026-06-29：修复 Scene View 地面网格呼吸光晕表现，将原先独立圆盘光斑改为网格线自身的呼吸光晕效果。
- 2026-06-29：导入模型支持读取 `meta.json.lengthUnit`，将 meter/cm/mm 源模型自动换算到米制场景，保持 `scale = 1` 表示不额外缩放。
- 2026-06-29：将场景长度单位明确为米，新增场景文件单位元数据，并在 Inspector、位置吸附与地面网格文档中统一米制语义。
- 2026-06-28：模型库导入改为复制到项目目录 `Assets/Models`，并通过 `.babylon-editor/asset-index.json` 在下次打开项目时自动恢复模型卡片。
- 2026-06-28：为模型库新增导入模型文件夹设计与实现入口，支持扫描一级模型包、读取 `meta.json` 展示名，并通过 `editor-asset://` 引用原目录模型。
- 2026-06-28：将底部 Project 图库区域固定加高到约 `260px`，让资源卡片、资源名称和底部空间完整可见。
- 2026-06-28：将底部 Project 面板切换为资源库浏览器外观，补齐七类资源库页签、筛选占位行和横向资源卡片占位。
- 2026-06-28：将 Scene View 地面网格升级为大范围视觉辅助网格，并保留世界原点呼吸光晕。
- 2026-06-28：补齐 Scene View 科技蓝地面网格与呼吸光晕辅助视觉，并保持其独立于场景保存/加载数据。

- 2026-06-27：补齐实体重命名、删除、材质颜色编辑与灯光创建/编辑，并接入撤销/重做。
- 2026-06-27：补齐 Project 面板 `.scene.json` 资产加载与 `.gltf/.glb` 模型导入能力。
- 2026-06-27：补齐 Scene View 单击选中与空白清选能力；补齐 W/E/R 工具快捷键，并避免在 Inspector 输入框内误触快捷键。
- 2026-06-27：补齐 Gizmo 局部/全局坐标空间切换与基础吸附配置，位置、旋转、缩放吸附均通过 Toolbar 控制。
