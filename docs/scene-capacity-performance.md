# Scene View 大场景容量与渲染稳定性

日期：2026-07-17

更新：2026-09-07

## 目标

优化必须同时保留源资产、编辑语义和最终画面，不通过降低渲染分辨率、删除模型或替换 Geometry 换取性能。2026-07-25 起，大场景渲染遵守以下硬性契约：

- Babylon Engine 抗锯齿继续开启，stencil、GlowLayer 与统一模型选择描边 `SelectionOutlineLayer` 保留；
- 模型纹理、PBR 材质、光照、顶点、索引和拓扑不做降级、焊接、删面或替换；
- 参数脚本必须先完整执行，脚本生成的梁、柱、辊筒、支架等全部部件都进入真实 Geometry 批次；
- 任意相机距离、缩放和旋转视角都不得使用 box、框架、包围盒、低模或其它代理，也不得为了 FPS 隐藏视锥内模型；
- thinInstance 只复用原模型 Geometry 与矩阵缓冲。正式批次仍可按空间分片，并对相机视锥外实例执行正常裁剪；实例进入视锥后始终绘制原模型；
- 性能报告保留代理指标作为防回归守卫：`modelArrayScreenSpaceProxyBatchCount`、`modelArraySolidProxyEntityCount`、`modelArrayFrameProxyEntityCount`、`modelArrayProxyEntityCount` 必须全部为 `0`，`modelArrayDetailedEntityCount` 必须等于逻辑模型总数；
- 场景文件版本、模型包 `meta.json`、米制单位和参数格式保持兼容；保存、数据中台发布和独立部署导出通过既有 `modelArrayInstance` 字段持久化幂等合批关系，运行预览和 Viewer 直接消费该关系。

## 硬件加速 WebGL 前置条件

Electron 主进程会在 `app ready` 前请求高性能 GPU，主窗口明确开启 WebGL。Windows 正式打包版还会按企业部署策略关闭 GPU sandbox，开发态继续保留该 sandbox。编辑器 Scene View 创建 Babylon Engine 时使用 `powerPreference: high-performance`、`failIfMajorPerformanceCaveat: true` 与 `desynchronized: false`，并检查实际 renderer：

- Intel / NVIDIA / AMD 等 ANGLE 硬件后端正常进入编辑器；
- SwiftShader、WARP、llvmpipe 等软件 renderer 会被拒绝，不再静默占用 CPU 模拟 WebGL；
- 硬件 WebGL 不可用时，Scene View 显示可读初始化错误，首页及项目管理仍可使用；
- 导出的独立 Web Viewer 使用同一严格硬件 WebGL 策略；无法获得真实 GPU renderer 时显示阻断提示，不再静默回退软件渲染。

该策略不绕过 Chromium GPU 驱动黑名单，也不固定 `use-angle` 后端；命中黑名单时应更新显卡驱动或调整系统图形首选项，而不是强制运行不稳定驱动。`disable-gpu-sandbox` 只在 Windows 正式打包版生效，不会关闭 renderer sandbox，但会降低 GPU 进程隔离强度；这是已确认的企业部署取舍。

场景 JSON、GLB/GLTF 文件读取、格式解析和部分纹理解码仍由 CPU 或 Worker 完成；解析后的几何、材质和纹理上传到 WebGL 后，模型绘制、Shader、纹理采样和画面合成由 GPU 执行。

## 可选择的 GPU 路径

默认仍使用现有硬件 WebGL，不因显卡档位自动改变场景效果。浏览器编辑器和重新构建后的发布 Viewer 可在 URL 使用 `?backend=webgpu` 显式请求 WebGPU；已有查询参数时使用 `&backend=webgpu`。视口会在创建前核对实际文档功能，混合阴影缓存、烘焙 GI、入场/模型效果插件、未知脚本等不兼容路径完整回退 WebGL并说明原因，不通过关闭功能换取兼容。编辑中出现不兼容功能时会保留编辑状态并重建到 WebGL，同一会话不自动反复升降后端。编辑器运行预览在业务启动前即选 WebGL，避免运行中因光照管理等操作重建遥测/设备状态；这不改变兼容的独立 Viewer 后端选择。WebGPU 保持兼容模式，未默认开启 Snapshot Rendering 或自定义 Compute 裁剪。

`?gpuParticles=1` 独立启用框架旧式 POI 基础粒子的 GPU 实现，可与 `backend=webgpu`、`performance=1` 组合。它在准备阶段按实际引擎能力加载 WebGL2 transform feedback 或 WebGPU compute 实现；不支持或模块加载失败时保留 CPU。默认不加载这些 GPU 模块、不转换用户脚本粒子；原有基于 Shader 的雨雪等效果不重复转换。GPU 粒子保留预设的发射率、容量、颜色、尺寸、寿命和启停行为，但随机粒子轨迹不保证与 CPU 路径逐像素一致，因此仅显式选择，不改变原场景默认结果。

性能快照中的 `gpuParticles` 仅统计该框架路径实际持有的系统数量与后端，不代表场景全部粒子或 GPU 利用率。任何路径的 FPS 净收益均需同条件实测，不能从启用后端、减少上传字节或少量合成场景推断生产收益。

## 静态同源模型共享

`SceneRuntime` 会为每个模型资产计算实例化策略：

- `shared-instance / shelf-resource`：Shelf 保留既有脚本化共享路径。
- `shared-instance / plain-static-model`：普通模型没有 `scriptAssets`、`parameterConfig`、`parameterScriptMetadata` 和 `animationScriptMetadata` 时进入静态共享路径。
- `owned-container`：带脚本、参数配置或脚本元数据的普通模型继续独占容器。

共享模型只复用源几何、材质和纹理；每个实体仍拥有独立的 `root`、`contentRoot`、实例节点、动画组、Transform、metadata、拾取、显隐、锁定和释放句柄。删除一个实体不会影响其它实例，最后一个引用归还后才释放源容器。

动态模型默认独占是有意的安全边界。例如 Stacker `appearanceColor` 会克隆并修改实例材质，YZJ/Stacker 参数脚本会修改顶点或生成额外 Mesh，强制共享可能造成实例串色或几何互相污染。

## 动态货物模板启动预取

场景同步时扫描模型生成器的默认目标及全部规则目标，在准备阶段通过现有 `SharedModelAssetCache` 与资产加载调度器预取、解码模型。组合目标按固定 revision 读取定义并预取可渲染成员，内置 Mesh 不需要资源预取。Editor 与 Viewer 的首帧就绪门控等待当前有效预取结算，编辑器准备状态会显示货物模板预解码进度。

预取只持有模板引用，不实例化货物、不创建工作容器、不提前执行参数脚本或动画。首次生成仍沿用原来的共享实例或独占容器准入；组合阵列源也从同一模板缓存克隆独占 Geometry。原材质、纹理、参数、动作、交接、拾取及遥测频率保持。

模板引用随生成器配置换代、删除和场景释放归还，同资源修订仍共享一次解析。有效配置持有的模板属于活动引用；归还后继续使用原空闲数量与内存预算淘汰。预取失败会记录日志与 `runtime.loading.cargoPreload.failedCount`，但不提前污染实际生成的失败缓存；真正生成时继续使用既有重试、默认目标或 Box 回退。进入/退出预览会重试失败预取，成功引用保持。

性能报告通过 `runtime.loading.cargoPreload` 区分进行中、已驻留引用与失败作业。首次生成验收应比较准备结束后的 `assetReadDecode` 新增次数，而非要求生命周期累计耗时归零；本优化提前支付读取解码成本，不消除实例克隆、参数脚本或首次材质绘制的全部成本，也不构成指定 FPS 保证。

专项回归：`npm run test:generated-cargo-preload`；真实 GLB / 硬件 WebGL 首次生成、脚本动画隔离和交接对照：`npm run smoke:generated-cargo-preload`。后者只使用本地测试资产与遥测快照，不等同于现场 MQTT、已导出 DIST 或展会场景 FPS 验收。

## 模型阵列：独立实体与矩阵批次

模型阵列同时保留编辑语义和渲染性能：

- 阵列数量为 N 时，`SceneDocument` 和 Hierarchy 中真实增加 N 个模型实体；每个实体有独立 ID、名称、`modelAsset.assetCode`、Transform、显隐、锁定、删除和选择状态。
- 阵列实体通过 `modelArrayInstance.sourceEntityId` 直接引用一个源模型；默认相同参数的 N 个实体只复用源模型，不会逐实体加载模型、创建完整节点树或启动脚本运行时。
- 每个阵列实体自己的 `modelAsset.parameterValues` 都参与渲染分组。与源模型参数不同的组合会创建一个 `layerMask=0` 的隐藏脚本宿主，完整执行声明式参数绑定和外置参数脚本；相同参数组合只共享一个宿主，连续调参且组成员不变时复用已有宿主。宿主本身不参与显示或拾取，该组全部逻辑模型仍由 thinInstance 渲染。
- 每个参数组合的每个可渲染 Mesh 只创建一个批次 Mesh。全部逻辑实体 Transform 先组合为连续 `Float32Array`，再通过一次 `thinInstanceSetBuffer("matrix", ...)` 注册或通过 `thinInstanceBufferUpdated("matrix")` 刷新。
- 源模型自身已有 thinInstance 时，会先展开源矩阵，再与每个逻辑实体根矩阵组合；例如同一参数组合下，88 个源 Mesh × 1000 个逻辑模型仍只有 88 个批次 Mesh 和 88,000 个 thinInstance；只有实际出现不同参数组合时才增加对应组合的固定批次数。
- 拾取使用 Babylon 返回的 `thinInstanceIndex` 反查逻辑实体；选择描边使用逐实例 `instanceSelectionId` 缓冲，只标记目标模型，不会整组高亮。
- 隐藏实体会从有效矩阵缓冲中移除；锁定实体保持显示但不作为可编辑拾取结果。移动单个实体会复用原批次与同长度矩阵缓冲，不影响其它实体。
- 删除阵列源时，编辑器会提升第一个未删除实例为新源并重绑其余实例，避免产生悬空引用。旧版 `modelArray.items` 会在加载时迁移成相同数量的独立实体。

矩阵计算只处理数值 TypedArray；Babylon Mesh、材质、骨骼和 GPU Buffer 仍由渲染主线程管理，避免把不可转移的引擎对象错误放入 Worker。若后续实测矩阵组合本身成为瓶颈，可只把纯数值矩阵填充下沉到 Worker，并通过 transferable 返回 `Float32Array`。

## 场景打开、保存与发布：自动 thinInstance 合批

Scene View 使用同一份安全分组规则构造不修改输入 `SceneDocument` 的实体覆盖；`serializeScene()` 再把该覆盖写入独立持久化快照。编辑器 Store、参数化脚本和动画资源不会被合批过程改写：

- 相同结构模板忽略实例级 `modelAsset.assetCode` 与 `parameterValues` 后分组；每组只保留一个稳定真实源，其余实体通过 `modelArrayInstance` 直接引用该源。不同参数值仍由运行时参数变体宿主执行完整绑定/脚本并生成各自原 Geometry，不会错误共用已变形几何。
- 同一结构模板若已经存在多个持久化阵列源，派生覆盖和序列化快照会选择一个稳定可见源，并把其它源及其既有实例归一为直接引用；不得产生悬空、自引用或链式 `modelArrayInstance`。仍含旧 `modelArray.items` 的兼容源不会被降级，避免尚未迁移的内存场景丢失隐藏阵列项。
- `meta.json.dataDriven` 只有不包含自有 `motion` 键时才允许合批；判断只看键是否存在，值为 `null` 或空对象也继续走逐实体路径。无外置脚本模型在满足该前提时默认允许合批；带脚本模型还必须是经过行为核对的 `box.model.ts`、`chain-conveyor.model.ts`、`newchain-conveyor.model.ts`、`gd-motor-optimized.model.ts`、`hcts.model.ts`、`shelf.model.ts`、`wlts.model.ts` 或 `yzj.model.ts`。其它脚本继续走逐实体路径，避免把依赖 `assetCode`、运动状态或私有运行状态的视觉错误合并。
- Project 资源刷新发现模型包从未声明 `motion` 变为已声明时，会立即删除该实例或其合批源关联的旧 `modelArrayInstance`；只更新合批拓扑和新元数据，不改动模型参数、参数化脚本、动画元数据、Transform、显隐、锁定或 `assetCode`。
- 结构模板签名包含资源版本、单位、脚本元数据和参数配置，但不包含 `assetCode` 与 `parameterValues`；参数值只进入 `SceneRuntime` 渲染签名，由基础批次或参数变体批次隔离不同尺寸、材质和显隐外观。
- 模型模板签名和派生实体使用不可变对象缓存；单个 Transform 变化时复用其余逻辑实体。单模型参数变化进一步使用稀疏实体覆盖和 `SceneRuntime.syncModelParameters()`，不扫描/复制完整实体表、不重建层级与 Locator 索引；参数组成员未变化时继续复用基础批次 GPU 矩阵缓冲。
- 普通保存、数据中台发布和独立部署导出全部调用 `serializeScene()`。该入口只生成一次幂等合批快照；数据中台保存当前场景、SOURCE ZIP 和 Viewer DIST 继续消费同一个 `sceneContent`，不会在主进程各阶段重复规划合批。
- 持久化快照只调整 `modelArrayInstance` 合批关系，保留每个逻辑实体自己的 ID、名称、`assetCode`、`parameterValues`、参数配置、`dataDriven`、脚本/动画元数据、遥测绑定、Transform、显隐、锁定和层级关系。旧场景中带 `motion` 模型已有的合批关系会在派生快照中解除；重新打开及独立 Viewer 直接恢复校正后的拓扑。
- 进入和退出运行预览只切换参数化脚本、动画、MQTT 遥测及编辑器标记的生命周期，直接复用已经完成的 Geometry 批次、批次 Mesh 和矩阵缓冲；不得再次执行完整 `SceneRuntime.sync()`、重新加载模型或把视觉合批拆回逐设备模型。

2026-08-14 对 `珀莱雅一楼场景.scene.json` 执行只读回归：场景共 206 个实体、118 个链条机，原有 151 个持久化实例；应用 `dataDriven.motion` 排除规则后为 29 个，旧的 motion 模型合批关系已解除。二次保存拓扑稳定，链条机及全部逻辑实体的参数、`dataDriven`、`assetCode`、Transform、显隐、锁定、遥测、脚本和动画元数据保持不变，且没有改写原场景文件。

2026-07-23 使用指定的 `Untitled Scene.scene.json`（SHA-256 `f9d9fa6dc156dd0f96b5ba76f794ee2454efde415b7965b91cae92244a459b54`）和仓库内真实 YZJ/链条机 GLB、脚本进行 NullEngine 初始化回归：29,893,835 字节场景包含 1,840 个实体，其中 1,821 个模型被归并为 4 个参数变体源和 1,817 个逻辑 thinInstance 实体；实际只加载 4 次模型源，生成 135 个批次 Mesh、38,027 个 thinInstance，最终有效渲染 Mesh 为 270。最终一次运行中反序列化约 612 ms、编辑态分组约 572 ms、真实脚本与矩阵批次从 `sync()` 到就绪约 2.40 s，脚本警告和运行时日志均为 0。该数据用于验证初始化数量级和完整性，不等同于最终 Electron 窗口的 GPU 上传或首帧时间。

## 2026-07-24 5k+ 模型性能报告定位

指定性能报告运行在 RTX 5070 Laptop GPU、WebGL 2、ANGLE D3D11on12 硬件后端。60 个样本的平均 FPS 为 8.43、最低 3.02；GPU frame 中位数约 2.68 ms，而 CPU frame 中位数约 99.88 ms，最大 Draw Call 13,919、最大 active mesh 17,602、最大总 Mesh 32,703，60 秒内 Long Task 累计 47,164 ms。由此可确认本次卡顿不是“GPU 没有完全启用”，而是主线程 Mesh 遍历、脚本模型源和 Draw Call 提交过多；继续添加 GPU 启动参数不会消除该瓶颈。

对报告对应的 113,110,088 字节场景执行当前编辑态计划：8,410 个实体中有 8,346 个模型实体，原始结构包含 1,966 个真实模型源和 6,380 个已有阵列实例；优化后只保留 18 个真实模型源，其余 8,328 个模型实体走矩阵实例，共减少 1,948 个逐源脚本/模型运行时。冷态计划计算约 475 ms，形成 8 个模板组；其中 YZJ 源减少 1,323 个、链条机减少 516 个、HCTS 减少 100 个。该结果验证了结构性降载，但不冒充最终 Electron FPS：发布前仍需在目标 NVIDIA 机器上重新采集同一份性能报告，重点核对 Draw Call、active mesh、CPU frame、Long Task 和 FPS。

使用报告场景中的当前 `modelAsset` 元数据、仓库内真实 GLB 和真实脚本文本，对本次新增白名单的 Box、GD、HCTS、WLTS 分别执行“两份同模板源”集成验证：四者均只加载 1 次 GLB、只保留 1 个 `ModelRuntimeEntry`，并成功生成对应 thinInstance 批次；批次 Mesh 数分别为 1、105、49、30。

## 2026-07-24/25 10k Electron 与真实重导入验收

此前约 28–29 FPS 的数据来自局部相机视锥：10,000 个模型实体中，当时实际提交的是 52,331 / 612,400 个 thinInstance，因此不能作为“全模型入镜并旋转”的 FPS 结论。`smoke:reimport-performance` 会选择包含全部 10,000 个模型的临时文件夹，走正式 `F` 聚焦路径，把相机调整到约 `beta=1.03 rad` 的斜俯视角，再通过 `ArrowLeft` 持续环绕。旋转采样中的每一帧都要求：

- `geometryReadyEntityCount=10,000/10,000`，没有 missing/not-ready 模型；
- `modelArrayBatchEntityCount=10,000`，`modelArrayDetailedEntityCount=10,000`；
- `modelArrayScreenSpaceProxyBatchCount=0`、`modelArraySolidProxyEntityCount=0`、`modelArrayFrameProxyEntityCount=0`、`modelArrayProxyEntityCount=0`；
- Active Mesh 和物理 thinInstance 数只允许因正常视锥裁剪变化，不能因相机距离切换成其它 Geometry；
- 相机 target 保持在完整场景中心，near/far plane 不裁剪场景，完整包围球取景比始终不低于 `1.02`；
- 重导入前后总 Geometry 顶点、批次 Mesh 数和 GPU 工作量中的模型源集合保持一致，避免旧 Mesh 残留、源模型丢失或参数化批次未恢复；
- 三个不同旋转角截图从边缘推导背景色板，并检查前景颜色、像素占比、横纵跨度和亮度变化，防止空白画面或模型消失被 FPS 数字掩盖。

全原模型 Geometry 的既有实测基线为：

- Intel UHD Graphics 630、WebGL 2、ANGLE D3D11：刷新前平均 `5.58 FPS`、GPU frame `175.51 ms`；刷新全部 10,000 个实例后平均 `5.60 FPS`、GPU frame `166.69 ms`；
- 同一机器使用 `C:\Users\WY\Desktop\models` 再次执行 18 秒旋转：刷新前平均 `4.27 FPS`、刷新后平均 `4.26 FPS`，刷新后 GPU frame `220.78 ms`、CPU frame 约 `8.33 ms`；
- 两轮均约为每帧 `59,600,000` 次顶点调用和 `25,000,000` 次三角调用，主要瓶颈是 Intel UHD 630 的 GPU 几何吞吐，而不是 Electron 未启用 GPU、主线程同步或软件 renderer；
- 双面、Alpha test 和 Alpha blend 负载来自源资产真实开放几何与材质契约，强制开启背面剔除或改写透明状态会造成缺面，不进入正式路径。

移除代理后的最新保真取证报告为 `2026-07-25T09-04-02-336Z-real-scene-full-rotation-performance.json`。本次直接启动 Electron，`electronArgs=[]`，未传入任何 GPU、VSync 或帧率解锁参数；使用 Intel UHD Graphics 630、WebGL 2、ANGLE D3D11：

- 刷新前全景旋转平均 `4.33 FPS`、最低 `4.28 FPS`、GPU frame `231.73 ms`；刷新 10,000 个模型后平均 `4.53 FPS`、最低 `3.90 FPS`、GPU frame `223.72 ms`，FPS 保留率 `104.62%`；
- 两阶段均为 `165` Draw Call、`159` Active/Total Mesh、`612,400` 个活动 thinInstance、每帧约 `59,667,902` 次顶点调用和 `25,022,060` 次三角调用；
- 两阶段 `modelArrayBatchEntityCount=10,000`、`modelArrayDetailedEntityCount=10,000`，所有代理批次/实体指标均为 `0`，不存在方块、框架或其它替代 Geometry；
- 刷新前后分别环绕 `6.89 rad` 和 `7.10 rad`，全景 fit ratio 均为 `1.08`，`10,000/10,000` 模型 geometry-ready，missing/not-ready 均为 `0`；
- 三个刷新后角度截图通过前景颜色、像素占比、横纵跨度与亮度检查。该次使用 `ZENDING_MINIMUM_ROTATING_FPS=1` 只为采集全原模型基线，因此报告的 `PASS` 表示保真、完整性、重导入和旋转检查通过，不代表达到 30 FPS 发布门槛。

2026-07-25 的两个代理实验报告已经否决：

- `2026-07-25T07-57-21-760Z-real-scene-full-rotation-performance.json` 的 `33.07 FPS` 来自 10,000 个实体全部切换为实心方块代理；
- `2026-07-25T07-52-09-970Z-real-scene-full-rotation-performance.json` 的 `248.65 FPS` 同样使用代理，并额外传入仅限诊断的 `--disable-frame-rate-limit --disable-gpu-vsync`；
- 两份报告都不满足“任意视角显示原模型”的产品要求，不得再作为发布门槛、性能达标或视觉保真证据；对应生产代理代码、阈值和专项测试已移除。

30 FPS 要求单帧不超过 `33.3 ms`，60 FPS 要求不超过 `16.7 ms`。在当前 Intel UHD 630 上，全原模型的 `166–221 ms` GPU frame 与 30 FPS 目标存在明确硬件差距，不能通过 Electron 启动参数、CPU 优化或小幅减少 Draw Call 消除。后续优化只能继续采用视觉完全等价的方式，例如原 Geometry thinInstance、空间分片、状态冻结、批次复用和经过真实 WebGL 像素一致性验证的安全数据布局优化；不得重新引入 LOD、代理、删面、隐藏、降分辨率或材质替换。目标 NVIDIA 设备仍须执行同一全景旋转脚本，不能从 Intel 数据推算。

曾尝试对完全相同顶点属性做索引焊接，但真实 WebGL 路径出现模型缺面/不可稳定采样；该实验已撤销。正式路径继续保留每批次 `makeGeometryUnique()`、参数化脚本、正负 determinant、拾取和选择语义，不改变顶点/索引拓扑。

可重复验收命令：

```powershell
$env:ZENDING_SCENE_SOURCE='C:/path/to/real-10000-models.scene.json'
$env:ZENDING_MODEL_ROOT='C:/path/to/Assets/Models'
npm run smoke:reimport-performance
```

脚本默认按 renderer 设置发布门槛：NVIDIA 为 60 FPS，其余硬件为 30 FPS；同时先测量空闲 renderer 的 `requestAnimationFrame` 节拍。当前硬件若无法在全原模型条件下达到门槛，脚本应明确失败，不能用代理或降低质量“通过”。`ZENDING_MINIMUM_ROTATING_FPS` 只用于采集诊断基线，不得用于发布放行。报告和三组旋转截图写入系统临时目录 `zending-performance-evidence`。

吞吐诊断可以临时使用以下 PowerShell 环境变量；不得把参数写入应用快捷方式、Electron 主进程或安装包：

```powershell
$env:ZENDING_ELECTRON_EXTRA_ARGS='["--disable-frame-rate-limit","--disable-gpu-vsync"]'
$env:ZENDING_MINIMUM_ROTATING_FPS='1'
npm run smoke:reimport-performance
```

## 增量场景同步

实体表或顺序变化时，`SceneRuntime.sync()` 仍会完整计算实体存在性和父级显隐/锁定状态，但只有新增、删除、实体对象发生变化或运行时对象缺失的实体才执行完整 `syncEntity`。

纯 `selectedEntityId` 变化不会再进入完整 `sync()`，而是调用 `SceneRuntime.syncSelection()`：

- 普通单选只访问旧目标和新目标，不迭代 `document.entityIds`；
- 文件夹选中按实际子实体数量处理，复杂度为 `O(selected)`；
- 基础 Mesh、locator、CAD、模型、模型生成器、POI 和灯光只刷新选区相关表现；
- Gizmo attachment 与 Inspector 模型尺寸仍在同一选择 effect 中更新。

共享模型与模型阵列的 SelectionOutline 只从当前选区推导，不再扫描全部模型批次、展开全部可见 ID 或拼接全场景 signature。`EntityArrayThinInstanceBatch` 在矩阵提交时建立逻辑实体到连续实例区间的索引；切换单选时只清零旧区间并写入新区间，复用既有 `Float32Array`，不会扫描整个 thinInstance 缓冲。模型加载、参数绑定、外置脚本、子 Mesh 收集和遥测基线不会因纯选择变化被重复执行。

## Hierarchy 大列表虚拟化

Hierarchy 使用固定 `24px` 行高和上下各 `20` 行 overscan：

- DOM 只包含当前可视窗口及缓冲行，总滚动高度仍为 `rows.length × 24px`；
- 10,000 行、480px 视口最多渲染 61 行；50,000 行、720px 视口最多渲染 71 行；
- 选区查询使用 `Set.has()`，Shift 范围多选继续使用完整 rows 的绝对索引；
- 搜索、文件夹折叠、Ctrl/Cmd 多选、拖放、右键菜单和行内重命名语义不变；
- 主要选中项或正在重命名项位于视口外时，以最小滚动距离移动到可见区域。

## Scene View 性能 HUD 与报告

Scene View 左上角显示低频性能摘要，点击后展开详细 HUD。Toolbar 的“性能”复选框控制整个 HUD 的显示与隐藏；隐藏只改变 HUD 可见性，不停止采样，也不清空最近一分钟历史，再次勾选后会恢复先前的摘要/详情展开状态。Babylon Instrumentation 每帧写入内部计数器，但 React 最多每秒更新一次，避免监控本身制造高频状态渲染。指标包括：

- FPS、CPU frame time、render time、active mesh evaluation time；
- GPU frame time（驱动/WebGL timer query 不支持时显示 `N/A`）；
- Draw Call、active/total Mesh、总顶点和 thinInstance 数；
- 当前 Active Mesh 的估算顶点/三角调用量，以及双面、Alpha test、Alpha blend 材质工作量；
- 原模型逻辑实体数和代理逻辑实体数；正式路径中代理数必须恒为 `0`，便于立即发现视觉替代回归；
- 最近一次完整同步、选择同步、选择变化实体数和编辑态 thinInstance 分组耗时；
- 浏览器 Long Task 次数与持续时间。

“复制最近一分钟报告”会输出 renderer、60 个有界采样和摘要 JSON，便于在 Intel、NVIDIA、AMD 设备上对比。GPU 使用率低不等于 GPU 未启用：如果 GPU frame time 较低而 CPU frame time、完整同步、分组、Long Task 或 Draw Call 偏高，瓶颈在主线程、场景遍历或提交阶段；如果 GPU frame time 接近或超过 frame time，则应继续检查材质、像素填充、阴影和后处理。

### 分阶段渲染诊断

展开性能诊断或开启性能运行时，报告新增 `renderPasses`。它记录采样窗口内完整帧的阶段 CPU 墙钟均值，以及每个阴影目标/级联或立方体面的提交次数和 Draw Call；`shadowDrawCallsPerFrame` 与 `otherDrawCallsPerFrame` 区分阴影和其余绘制，后者包括主画面、其它渲染目标及后处理。

阶段时间标记为 `inclusive-cpu-wall-ms`，包含嵌套阶段，不能相加，也不是各阶段 GPU 执行时间；整帧 GPU 时间仍使用原生 timer query，缺失保持 `null`。未完成首帧时阶段结果同样不可用，失败/中断帧不作为完整样本。阶段观察器跟随诊断开关安装与释放，不包装 draw、不改阴影列表、不增加 GPU 像素读回。复制报告保留数值和运行期 ID，不包含灯光名称或资源路径。

### 编辑器性能运行

Toolbar 的“运行”旁新增“性能运行”。它复用当前 SceneRuntime、原运行预检、MQTT/本地模拟和动画生命周期，直接在编辑器中观察优化后的效果，不需要发布。普通运行同样使用当前优化；性能运行额外启用遥测耗时记录，自动显示并展开原有性能 HUD，不创建第二套监控或采样定时器。

HUD 除 FPS、CPU/GPU、Draw Call 等指标外，还显示遥测帧/本次峰值，以及本次运行的候选重建、签名计算、诊断写入增量。前 2 秒仍显示实时指标，但不收入运行报告，避免秒级计数器残留的编辑/加载数据混入结果；报告保留本次运行最近一分钟、最多 60 个样本，分位数仅代表 1 Hz 样本。

运行中可点击“复制本次性能运行报告”。点击原“停止”后关闭额外遥测计时、恢复原 HUD 显示与展开偏好，并保留“复制上次性能运行报告”入口；普通运行不会继续写入它，再次性能运行开始新会话，切换场景清除旧报告。诊断开关和报告均不写入场景文件或撤销历史。MQTT 配置无效、环境加载中或 CAD 导入中仍沿用原阻断提示，不会自动修改连接配置。

入口回归：`node --test tests/editor/editorPerformanceRunEntry.test.mjs`。会话回归：`node --experimental-strip-types --test tests/editor/editorPerformanceRunSession.test.ts`。

### 发布 Viewer 遥测性能诊断

发布页面 URL 增加 `?performance=1`（已有查询参数时追加 `&performance=1`），场景就绪后显示每秒采样的诊断面板，可查看 FPS、CPU/GPU 帧耗时、活动网格评估、Draw Call、Mesh、长任务和遥测帧耗时。点击“复制最近一分钟报告”导出最多 60 个样本；浏览器禁止自动复制时显示可手动选择的报告。点击“关闭”立即停止采样并释放 Instrumentation。默认页面不创建此监控，也不开启额外遥测计时。

发布报告仅包含固定数值指标，不包含 MQTT 配置、点位值或模型资源路径。GPU 计时不受支持时为 `null`；`p95SampleFrameTimeMs` / `p99SampleFrameTimeMs` 是每秒计数器样本的分位数，不是逐帧 P95/P99。遥测 `frames`、`candidateRebuilds`、`contextSignatureBuilds`、`diagnosticWrites` 是本次 Runtime 生命周期累计计数，`maxFrameTimeMs` 是本次开启诊断后的遥测峰值；比较不同阶段时应取计数差值。

运行时复用未变化的专用设备候选、绑定、冲突结果和标量上下文签名，稳定诊断避免重复 JSON 序列化与字段复制。每个驱动组之前仍即时检查模型能力和绑定，保证同步回调的修改当帧生效；相同消息的在线时间、断流自驱、取放货边沿、脚本更新次数和驱动逐帧调用保持原语义。复杂点位对象沿用原 JSON 比较方式。模型参数化脚本、动画驱动、模型 Geometry、材质和分辨率不做改变。

验收应在同一实际发布场景、设备、相机和分辨率下分别采集未接数据、静止在线和持续动作阶段，并检查取放货与交接一致性。隔离测试的序列化次数、NullEngine 动作回归或简单 WebGL 场景只能证明对应逻辑，不代表生产场景已达到目标 FPS。定向回归包含 `tests/telemetry/telemetryFrameCaching.test.ts`（随 `npm run test:telemetry` 执行）及 `tests/digitalTwin/playerPerformanceDiagnostics.test.ts`、`playerPerformanceMonitor.test.ts`。

## 加载峰值控制

`AssetLoadScheduler` 默认最多并行执行 4 个 `LoadAssetContainerAsync`：

- 普通模型、共享源模型和环境模型共用该预算；
- 同源共享请求仍只产生一个真实加载任务；
- 调度器释放后拒绝未开始任务，已开始任务自然结束并由 load token 回收过期结果。

并发限制不改变最终画面，只把批量模型的解析、纹理解码和 GPU 上传从同一瞬间摊开，降低卡顿和 WebGL context lost 风险。

## 全黑诊断与恢复

Engine 保留 antialias 和 stencil，同时把没有项目功能依赖的 `preserveDrawingBuffer` 关闭。Babylon Engine 的 context observable 和渲染循环状态会映射到 Scene View：

- `context-lost`：显示“正在自动恢复”遮罩并写入 Console；
- `context-restored`：Babylon 完成资源恢复后清除遮罩；
- `render-error`：捕获首次异常，避免每帧重复刷屏；
- `render-recovered`：后续成功帧清除遮罩并记录恢复。

如果恢复后仍反复全黑，应优先检查 Console 中的模型加载、shader、纹理和 WebGL 日志；不同高面数资产无法共享时仍可能达到具体 GPU 的显存上限。

## 验证

```powershell
npm run smoke:editor-performance
npm run smoke:scene-capacity
npm run smoke:shelf-instancing
npm run smoke:reimport-performance
npm run smoke:gpu
npm run smoke:packaged:gpu
npm run smoke:installer:gpu
```

`smoke:gpu` 会先执行完整构建，再真实启动 Electron 验证硬件 GPU、GPU compositing、WebGL 2、上下文性能属性和 renderer，并使用 `--disable-gpu` 反向确认 Scene View 会阻断软件回退。

`smoke:packaged:gpu` 会通过 Playwright Electron 直接启动生产 EXE，同时检查主进程 GPU feature、活动显卡、三个选定启动开关，以及未启用 `ignore-gpu-blocklist`/`use-angle`。脚本会进入 Scene View 创建内置立方体，并确认硬件 WebGL renderer 与上下文在模型 Mesh 渲染后仍有效。默认验证 `release/win-unpacked`；也可执行 `npm run smoke:packaged:gpu -- "C:\Program Files\ZENDING 3D EDITOR\ZENDING 3D EDITOR.exe"` 检查指定安装目录。脚本会核对应用版本，旧安装程序会以明确的版本不匹配错误失败。

`smoke:installer:gpu` 会重新生成 Windows NSIS 安装程序，再调用上述生产 EXE 验证；验证过程使用独立临时 `userData`，不会写入安装目录。

`smoke:editor-performance` 覆盖：

- 10,000 / 50,000 个同模板逻辑模型的编辑态分组数量级、实体完整性和派生引用复用；
- 10,000 个 thinInstance 的矩阵提交、单选区间差量更新和选择缓冲复用；
- 100 个参数化逻辑模型在极远景、中景、近景和 Transform 更新后始终使用两个真实模型部件；代理批次/实体计数恒为 0，并验证单选只高亮目标实体、源 Geometry 不被替换或销毁；
- 10,000 / 50,000 行 Hierarchy 的总高度、overscan 边界和最大渲染行数；
- Scene View 内容/选区 effect 分离、HUD 1 Hz 更新、Toolbar 显示/隐藏恢复和最近一分钟有界报告。

毫秒值只作为当次环境观测输出，不设 CI 硬阈值；真实 GPU 首帧、驱动调度和显存行为仍需通过 Electron/安装态验收。

`smoke:scene-capacity` 覆盖：

- 静态/动态共享准入矩阵；
- 加载调度器最大并发 4、FIFO 与 dispose；
- 100 个同源静态实体在编辑态只保留 1 个真实模型和 99 个 thinInstance，进入及退出运行预览继续复用同一批次、批次 Mesh 和矩阵缓冲；
- 未知外置脚本明确回退，8 个已核对参数化脚本允许按完整结构模板分组；
- `dataDriven` 不含 `motion` 时保持原准入规则；自有 `motion` 键值为空对象或 `null` 时均禁止合批，并解除旧场景已有的对应实例关系；
- 多个已有阵列源在编辑态覆盖和持久化快照中统一为直接源引用；输入 Store 保持不变，旧 `modelArray.items` 源保持兼容；
- 保存、数据中台发布和独立部署导出共用幂等合批入口，序列化重开后不形成链式引用，并保留参数、脚本、动画、Transform、显隐、锁定、`assetCode` 和遥测绑定；
- 1000 个模型阵列实体仍只加载一个源模型，每个源 Mesh 只增加一个批次 Mesh；
- `thinInstanceIndex`、单实体移动/隐藏/锁定/删除和选择缓冲保持独立实体语义；
- 运行预览不得增加完整同步次数、模型源加载次数或把已合批模型展开为逐设备 `ModelRuntimeEntry`；
- 选择变化走 `syncSelection()`，不读取 `entityIds`、不增加完整同步次数且不重新收集未修改模型子 Mesh；
- 删除最后一个实例时源容器只释放一次。

## 2026-09-07 场景加载诊断与无损资产处理

Scene View 的“复制性能报告”现在包含 `scenePreparation` 和每个运行时样本的 `runtime.loading`：

- `scenePreparation` 是当前场景准备代次的阶段墙钟时间，完成后停止计时；`runtimeStable` 与 `forcedSettled` 区分自然完成和超时告警。
- `runtime.loading.stages` 分别记录普通模型/环境的排队、资源读取及解析、模型初始化、脚本就绪刷新、环境首帧等待和进度通知。`assetReadDecode` 包含 Babylon 加载器完整资源阶段，不能把它解释为纯磁盘时间或纯解码时间。
- `active` 表示仍未结束的异步阶段；`slowestAssets` 最多保留 12 条，只有经过 URL 解码与路径清理的文件名。`modelCache`、`environmentCache` 记录命中、未命中、实例化或克隆次数及耗时。
- `failedModelAcquisitions` 覆盖源读取成功后实例创建失败的情况，验收还要求各阶段 `failedCount=0`，避免失败实体移出运行时后被误判为全部完成。就绪轮询直接读取实体加载状态，不再重复测量所有模型包围盒。
- 运行时指标以 `runtime-lifetime` 为范围，多个并行任务的累计时间不能相加当作打开场景时间；比较重复打开时应使用前后差值，或者启动独立进程。

同批进度事件合并至微任务，最后一个加载单元结算仍立即通知；异步模型就绪后的轮廓/群组刷新合并，直接选择和拖拽保持同步。运行时释放后不再发送排队通知。超时只提示仍在等待，不能把缺失批次或尚未稳定的场景置为 100%。运行时加载阶段提供“取消加载并返回首页”，沿用未保存修改确认，取消不会把场景标为完成。

Scene View 被准备蒙版覆盖且不处于运行预览时，每 200 ms 绘制一次完整 3D 帧，把主线程时间让给加载任务；模型、几何、贴图、分辨率和每帧画质均保持不变。几何稳定后再显式等待全场景材质就绪和完整首帧，之后立即恢复正常绘制频率。该帧预算仅由编辑器准备状态启用，正常编辑、运行预览和未提供准备回调的 Viewer 不受限制。

现有普通模型并发保持 4，环境使用独立的 1 路窗口。保留动态模型独占容器的边界，不把可能修改几何或材质的脚本模型强制共享。未根据单次测量提高并发或扩大驻留缓存。

### 数据中台远程模型下载进度

从数据中台打开工程并同步普通模型或环境模型时，Project 资源面板和全屏场景准备蒙版会显示独立的“模型远程下载”“环境模型远程下载”明细，包括已下载 KB、总大小、下载百分比和当前文件。此处统一按 `1 KB = 1024 B` 换算，保留一位小数。多文件任务的总大小只有在可确定时展示；无法确定时显示“已下载 … KB（总大小未知）”，不推测百分比。

下载字节只反映远程文件传输，不代表模型解析、材质准备或 GPU 首帧已经完成；即使下载显示 `100.0%`，场景总体进度及蒙版仍由原有完整渲染就绪条件控制。单个文件进入校验时，如果仍有其他文件并行下载，继续展示下载明细；所有传输结束并进入校验、完成或失败阶段后隐藏字节明细，新任务和场景切换清理旧下载数据。高频字节事件更新界面，但不会重复输出相同业务阶段的 Console 日志。

相关回归命令：`node --experimental-strip-types --test tests/editor/sceneRemoteDownloadProgress.test.ts tests/editor/remoteDownloadUiContract.test.ts tests/editor/scenePreparationProgress.test.ts`。UI 验收使用真实蒙版组件与隔离的本地模拟下载事件；这只能验证进度展示与首帧门控独立性，不能替代实际服务端传输或超大环境加载性能验收。

### 异机打开数据中台项目：远程环境同步与加载

按后续确认的覆盖策略：**从数据中台打开项目时，以当前项目绑定的数据中台为权威来源，重新下载并覆盖对应模型和必需环境缓存，即使远端修订号没有变化。** 旧场景的环境来源不再阻止此类打开；同步成功后按稳定资源 ID 关联当前来源，保留环境摆放、显隐和透明度。覆盖仍先下载、校验，再事务提交，失败可重试。普通未绑定本地场景继续保留来源一致性校验。

因此，“从数据中台再次打开项目”不再以零下载为验收目标；零下载缓存复用只适用于普通增量刷新。强制覆盖会增加再次打开时的网络传输量。界面自动刷新会加入已有同步，不把一次打开变成重复的强制下载；同路径、同修订的覆盖也会刷新运行时资源键，防止 Babylon 复用旧容器。环境覆盖完成之前保持加载等待，不先显示旧环境。

执行顺序为：读取入口场景的环境身份 → 同步所需资源 → 在独立线程校验本地文件 → 关联本机缓存 → Babylon 加载 → 等待完整首帧。环境始终是必须完成的加载项；异机尚无本地 URL 时也计入待加载数量。

| 阶段 | 已实现行为 | 验收条件 |
| --- | --- | --- |
| 范围确定 | 按 `dataPlatformResourceId`，或受管缓存路径中的稳定 ID 同步当前场景环境；无环境时不启动环境下载；无法识别身份的旧场景保留全库兼容路径 | 不下载未引用的大环境；必需 ID 不存在时明确报错 |
| 远程传输 | 流式落盘、独立环境同步窗口、已有 Range/If-Range 续传、来源和修订隔离、SHA-256 校验后提交；损坏缓存重下修复 | 断线重试续传，热缓存零下载，来源错误拒绝，旧缓存不被失败任务替换 |
| 大文件检查 | 清单、缓存索引、导入与源工程重关联统一 GLB 容器大小边界；取消原环境 512 MiB 限制；结构检查仅读取必要头部与受限 JSON | 768 MiB 稀疏 GLB 可检查，截断文件拒绝 |
| 校验响应 | 结构解析和流式 SHA 放入 Worker；同时最多 1 个线程、64 个排队任务、128 项会话校验缓存；文件变化使缓存失效 | 哈希期间主线程定时器继续响应，排队/运行中取消正常，ASAR 内 Worker 正常 |
| 加载反馈 | 普通模型实际增量入口及环境均提供 KB 明细；下载、校验和渲染分别表达；失败可重试、取消可返回首页 | 旧任务事件不污染新场景；下载 100% 不等于场景 100%；缺失环境不能提前完成 |

GLB 容器允许的总长度上限为 `0xffff_fffc` 字节（约 4 GiB，四字节对齐），这是文件格式边界，**不是承诺任意大小模型都能在任意电脑流畅解析或渲染**。仍保留受限 JSON、大批次下载和磁盘缓存容量检查。校验会话缓存不会跨进程保留；重启后首次列出已有大型环境库仍可能等待串行校验，界面消息循环可响应，但列表未必立即返回。

远程部署时需更新发生问题的电脑上的编辑器，并配置该电脑可访问的数据中台地址与可写本地缓存目录。现有后端环境文件接口已支持 GET/HEAD、Range 和 If-Range，本轮未修改服务器；实际反向代理的范围请求转发、超时和带宽仍需在目标环境验证。旧电脑不会因为本机源代码更新而自动获得修复。

本轮自动化使用隔离空目录、本地 HTTP 模拟远端、真实 Electron/Worker；768 MiB 用例使用稀疏文件检查格式和长度，不代表已传输或 GPU 渲染 768 MiB 的真实生产环境。目标电脑验收应记录实际文件大小、下载耗时、校验耗时、解析/首帧耗时及内存/显存峰值，并逐项确认：冷缓存正常下载、断线重试、二次打开缓存复用、环境实际可见、取消后不再回到旧场景。若瓶颈仍在 Babylon 解析或显存容量，应继续针对实际资产实施纹理去重/压缩或完整环境分块；本轮没有实施分块渲染，不能把下载优化当作 GPU 容量问题的解决证明。

新增定向验收命令：

```powershell
node --experimental-strip-types --test tests/dataPlatform/environmentRemoteHttp.test.ts tests/dataPlatform/environmentLargeGlb.test.ts
node --test tests/dataPlatform/environmentFileValidation.integration.mjs
node tests/dataPlatform/environmentFileValidation.asar.mjs
node scripts/test-model-download-progress.mjs
node --experimental-strip-types --test tests/editor/deferredEnvironmentReadiness.test.ts tests/editor/environmentPreparationFailure.test.ts tests/editor/projectLoadingCancellation.test.ts
```

以下命令用于原有场景加载性能回归：

```powershell
node --experimental-strip-types --test tests/runtime/sceneLoadDiagnostics.test.ts tests/editor/scenePreparationTimings.test.ts tests/editor/scenePreparationProgress.test.ts tests/runtime/sceneRenderReadiness.test.ts
node scripts/smoke-scene-load-diagnostics.mjs
node --test tests/runtime/environmentAssetOptimization.test.mjs
npm run build
node scripts/smoke-scene-open-performance.mjs "完整场景路径.scene.json" "output/playwright/scene-open-performance/report.json" 2
```

加载 smoke 使用已构建的 Electron，每轮独立 userData 与场景副本，原场景按 SHA256 复核。它记录蒙版阶段、实际准备状态、环境与模型状态、硬件 renderer、加载错误和截图。仅蒙版消失不算成功；操作系统文件缓存不清空，因此多轮属于新进程打开测试，不冒充断电后的物理冷缓存。

### 环境模型优化副本

```powershell
# 零外部依赖只读诊断与优化路线规划（不修改原文件，不写 GLB）
npm run optimize:environment-glb -- "输入.glb" --plan-only --ktx2-codec auto --texture-tier high

# 默认无损，仅去除内容相同的纹理；输入、输出必须显式指定，输出必须不存在。
npm run optimize:environment-glb -- "输入.glb" "输出.dedup.glb"

# P1：可选 KTX2 编码与分辨率分级；默认 uastc 不重采样，auto 模式自动区分颜色槽（ETC1S）与数据/混合槽（UASTC）。
# 需先安装 KTX-Software >=4.3.0 与 @gltf-transform/cli@4.4.2。
npm run optimize:environment-glb -- "输入.glb" "输出.ktx2.glb" --mode ktx2
npm run optimize:environment-glb -- "输入.glb" "输出.ktx2.glb" --mode ktx2 --ktx2-codec auto --texture-tier medium

# P2：无损存储优化与无量化 EXT_meshopt_compression（需显式 ZENDING_MESHOPT_TOOLCHAIN）
npm run optimize:environment-glb -- "输入.glb" "输出.lossless.glb" --mode model-lossless
npm run optimize:environment-glb -- "输入.glb" "输出.meshopt.glb" --mode model-meshopt-lossless

# P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验
npm run optimize:environment-glb -- "输入.glb" "输出.draco.glb" --mode model-draco
```

- `dedup` / `ktx2` 复用已安装或 npm 缓存中的 `@gltf-transform/cli@4.4.2`，也可用 `ZENDING_GLTF_TRANSFORM_CLI` 指定其包目录或 `bin/cli.js`；不会自动联网安装。缺少工具时按错误提示准备固定版本后重试。
- `--plan-only` 为纯 Node 零依赖分析，解析 GLB 统计文件字节分布（图片/几何占比）、贴图槽位（数据槽与混合槽安全升格 UASTC，纯颜色槽建议 ETC1S）、4 倍数对齐的目标分级尺寸（`--texture-tier high|medium|low` 对应 `2048|1024|512`，或 `--max-texture-size <px>`）并给出 P1/P2 推荐路线。
- `--mode ktx2` 默认保持 `uastc`、`level=2`、`zstd=5`、`jobs=2` 且关闭重采样（非 4 倍数图片保留原格式）。仅在显式提供 `--max-texture-size` 或 `--texture-tier` 时启用保持纵横比的 4 倍数对齐重采样；`--ktx2-codec auto` 会将法线/金属粗糙度/AO 及颜色+数据混合复用贴图锁定为 UASTC，纯颜色贴图走 ETC1S。
- `--mode model-draco` 直接使用内置 `@babylonjs/core/assets/Draco/draco_encoder.wasm` 编码并用 `public/babylon-decoders/draco/draco_decoder_gltf.wasm` 做强解码回验（核对顶点数/三角面数与双向 `maxPositionError`/`rmsePositionError` 精度门禁）。默认开启 `--min-geometry-ratio 0.30` 门槛（贴图主导模型自动跳过并建议走 P1 KTX2，可 `--force-draco` 显式覆写），且自动豁免 Morph Targets、非三角图元、稀疏 accessor 与已压缩图元。
- 输出前会核对模型结构、材质和纹理参数或独立解码回验。转换报告写入 `<output>.report.json`，原资产保持不变。KTX2 与 Draco（档位 B）均为可选有损编码，未在目标设备验证画面前应继续使用无损副本。

验收通过后可在场景环境配置中使用输出副本。若要让发布 Viewer 使用优化资产，需要从更新后的场景重新导出/发布；旧部署包不会自动改变。文件大小与加载速度分别验收，不能把减少图片数量或文件体积直接当成提速证据。

### 动画运行的节点过滤与光照摘要复用（2026-10-23）

运动节点的原生父子过滤按候选引用建立 Set，并沿当前父级链检查，正常路径复杂度为 O(N × 层级深度)。保留节点引用与顺序，不缓存层级；脚本覆盖 isDescendantOf、parent 或底层父级访问器，以及循环父级链均回到原候选判断，保留原调用顺序与异常。

阵列脚本更新仍执行原 onUpdate、宿主网格恢复/挂起、遥测驱动及全局真实变化通知。光照刷新继续检查实际数据；完整静态几何摘要跨刷新复用，position/normal/UV/UV2/color/tangent、indices 和 subMesh 原位变化仍当次重新生成原 geometry-v1 签名。来源姿态、显隐及分类标记仍使用原表达式。未通过可信读取检查的自定义数据走原路径。

生产缓存的活跃不可变 CPU 快照 payload 上限为 16 MiB，共享 CPU 视图复用；超预算回到原精确计算。此上限不代表全部 JavaScript heap 或真实显存上限。Mesh 释放时回收其缓存，不新增 GPU buffer、纹理或降低画质/更新频率。

定向验证命令：

```powershell
node scripts/telemetry-test.mjs runtimeNodeGeometry.test.ts
node --experimental-transform-types --test tests/runtime/lightingGeometrySignatureCache.test.ts
node --experimental-transform-types --test tests/lightingBake/sceneLightingRuntime.test.mjs
node scripts/smoke-animation-frame-cost.mjs
```

硬件 smoke 固定修改前提交为参考，对当前源码检查过滤引用/顺序、几何签名与相同姿态像素，输出至 output/animation-frame-cost-20261023/。它证明构造场景的等价行为，不替代附件展会场景的约450ms调用栈和现场FPS复测。详细结果见 [本轮执行记录](tasks/2026-10-23-animation-frame-cost.md)。
