// 由 scripts/generate-agent-knowledge-index.mjs 自动从 docs/ 权威工程规范编译生成，请勿手改。
import type { EditorAgentKnowledgeCategory } from '../shared/editorAgent.ts';

export interface CompiledBuiltinDocChunk {
  chunkId: string;
  sourceDoc: string;
  category: EditorAgentKnowledgeCategory;
  title: string;
  tags: readonly string[];
  content: string;
}

export const COMPILED_BUILTIN_DOCS_COUNT = 63;

export const COMPILED_BUILTIN_DOC_CHUNKS: readonly CompiledBuiltinDocChunk[] = [
  {
    "chunkId": "docs-agv-dxf-import-spec-1",
    "sourceDoc": "docs/agv-dxf-import-spec.md",
    "category": "cad_units",
    "title": "AGV 地图 DXF 导入与修正规范",
    "tags": [
      "agv",
      "dxf",
      "import",
      "spec",
      "地图",
      "导入与修正规",
      "nodes",
      "tracks",
      "stations"
    ],
    "content": "本规范适用于 3D 编辑器 **AGV 产生器「地图上传（DXF）」** 功能。后续接入新的 CAD 图纸或改造第三方 DXF 时，请按本规范检查与修正，确保图纸既能正确显示 CAD 底图，又能完整提取路网节点（`nodes`）、有向路径（`tracks`）与业务站点（`stations`），避免导入失败或运行时出现“任务路线不可达”。 > 对应校验实现：ndc8AgvMap.ts、agvMap.ts、cadReferenceStreamingDxf.ts。 > AGV 产生器完整接口与运行时协议见 agv-map.md。 ---"
  },
  {
    "chunkId": "docs-agv-dxf-import-spec-2",
    "sourceDoc": "docs/agv-dxf-import-spec.md",
    "category": "cad_units",
    "title": "AGV 地图 DXF 导入与修正规范 · 1. 文件格式、空间与单位要求",
    "tags": [
      "agv",
      "dxf",
      "import",
      "spec",
      "地图",
      "导入与修正规",
      "文件格式",
      "空间与单位要",
      ".dxf",
      ".dwg",
      "circle",
      "polyline"
    ],
    "content": "| 检查项 | 要求 | 说明 | | --- | --- | --- | | 文件格式 | **ASCII 文本 `.dxf`** | 不支持 `.dwg`、二进制 DXF | | 所在空间 | **模型空间（Model Space）** | 图纸空间图元（组码 `67 = 1`）会被忽略 | | 实体形态 | **顶层基础图元** | 节点、路线、站点必须直接为 `CIRCLE` / `POLYLINE` / `LWPOLYLINE` / `TEXT` / `MTEXT`，**不能**包在块引用（`INSERT`）或代理实体（`ACAD_PROXY_ENTITY`）内 | | 长度单位 | 优先声明 `$INSUNITS` | 常见 `$INSUNITS = 4`（毫米，换算系数 `0.001`）；未声明时按 `$MEASUREMENT` 推断，仍缺失则按毫米（`0.001`）兜底 | | 坐标系与原点 | 保留原 CAD XY 原点 | 导出 JSON 自动换算为**米**；导入后产生器默认比例尺为 `1` | | 文本编码 | UTF-8 或 `ANSI_936`（GBK） | 支持中文图层名、站点名与注释文字 | ---"
  },
  {
    "chunkId": "docs-agv-dxf-import-spec-3",
    "sourceDoc": "docs/agv-dxf-import-spec.md",
    "category": "cad_units",
    "title": "AGV 地图 DXF 导入与修正规范 · 2. 图层命名与图元结构（NDC8 规范）",
    "tags": [
      "agv",
      "dxf",
      "import",
      "spec",
      "地图",
      "导入与修正规",
      "图层命名与图",
      "元结构",
      "ndc8_",
      "ndc8_point",
      "circle",
      "ndc8_pointid"
    ],
    "content": "所有参与路网提取的图层名必须以 **`Ndc8_`** 开头（**大小写不敏感**）。 ### 2.1 速查总表 | 类别 | 图层命名规则 | 是否必需 | 允许图元类型 | 配对方式 | 写入 JSON 字段 | | --- | --- | --- | --- | --- | --- | | 路网节点 | `Ndc8_Point` | **必需** | `CIRCLE` | 与 `Ndc8_PointID` 按记录顺序一一配对 | `nodes[].x / y` | | 路网节点编号 | `Ndc8_PointID` | **必需** | `TEXT` | 同上 | `nodes[].id / name` | | 路线中心线 | `Ndc8_<路线图层名>`（非保留层） | **必需**（至少 1 层） | `POLYLINE`、`LWPOLYLINE` | 与同名加 `ID` 层按记录顺序一一配对 | `tracks[].points / fromNodeId / toNodeId / name` | | 路线编号 | `Ndc8_<路线图层名>ID` | **必需**（与路线层成对） | `TEXT` | 同上 | `tracks[].id` | | 业务站点 | `Ndc8_Activi..."
  },
  {
    "chunkId": "docs-agv-map-1",
    "sourceDoc": "docs/agv-map.md",
    "category": "cad_units",
    "title": "AGV 产生器与地图数据接口",
    "tags": [
      "agv",
      "map",
      "产生器与地图",
      "数据接口"
    ],
    "content": "AGV 产生器位于 POI 库，复用设备产生器的模板实体、MQTT 动态生成、离线超时和产物点击绑定能力，并附加 AGV 地图显示。"
  },
  {
    "chunkId": "docs-agv-map-2",
    "sourceDoc": "docs/agv-map.md",
    "category": "cad_units",
    "title": "AGV 产生器与地图数据接口 · 坐标与显示",
    "tags": [
      "agv",
      "map",
      "产生器与地图",
      "数据接口",
      "坐标与显示",
      "transform.position"
    ],
    "content": "- 产生器实体的 `Transform.position` 是地图 `(0,0)`；旋转和实体缩放同样作用于地图。 - 地图是二维 XY 数据。默认地图 X → 场景 +X、地图 Y → 场景 +Z；两个轴均可映射到场景正/负 X、Y、Z，但不能使用同一个基础轴。 - 比例尺单位为“米/地图单位”，默认 `1`，允许范围 `0.001–1000`。修改后立即重建轨迹几何，不改变产生器位置。 - “地图轨迹展示”同时控制业务节点标记和运行路线。“整体地图底图”独立控制已上传 DXF 的完整线稿，隐藏底图不影响轨迹、节点和任务高亮。地图在编辑态和运行预览中都可显示，但不参与鼠标拾取。 - 地图选择包含两份内置示例和本产生器已导入的地图。"
  },
  {
    "chunkId": "docs-agv-map-3",
    "sourceDoc": "docs/agv-map.md",
    "category": "cad_units",
    "title": "AGV 产生器与地图数据接口 · 导入 NDC8 图纸",
    "tags": [
      "agv",
      "map",
      "产生器与地图",
      "数据接口",
      "导入",
      "ndc8",
      "图纸",
      "ndc8_point",
      "ndc8_pointid",
      "name",
      "stations",
      "polyline"
    ],
    "content": "> 面向新图纸制作与第三方 DXF 改图的完整检查清单与报错排查，见 AGV 地图 DXF 导入与修正规范。 在桌面编辑器选中 AGV 产生器，点击「地图上传（DXF）」。编辑器将 DXF 原件复制到工程 `Assets/Cad/`，显示模型空间参考图，并把提取的地图保存到产生器。上传完成时，若产生器仍处于选中状态，视口会聚焦到整张图。重新上传会替换该产生器的底图及路网，撤销会同时还原两者。 - 底图保留受支持的线稿、NDC8 编号文字、图层颜色和点位填充。选择已导入的地图即可显示底图，轨迹开关独立控制运行路线及节点覆盖层。 - 转换从 `Ndc8_Point` 与 `Ndc8_PointID` 读取路网节点，从 `Ndc8_Activity_*`（及其对应的 `ID` / `Name` 图层）读取业务站点并按精确坐标或 50 mm 容差关联到对应路网节点，写入独立 `stations` 字段以避免与路网节点编号撞号。路线中心线依据首尾端点与节点圆心识别并按 NDC8 原始记录顺序与对应编号配对，兼容带方向箭头、零长度占位或省略无箭头占位的 DXF（含 `POLYLINE` 与 `LWPOLYLINE`），顶点顺序和弯道折线完整保留。箭头、定位标记、站点标注继续显示在底图中。路线中心线或业务站点数..."
  },
  {
    "chunkId": "docs-alarm-reference-effects-1",
    "sourceDoc": "docs/alarm-reference-effects.md",
    "category": "effects_screens",
    "title": "报警管理器参考图外观",
    "tags": [
      "alarm",
      "reference",
      "effects",
      "报警管理器参",
      "考图外观",
      "appearanceeffect",
      "model-color",
      "model-flash",
      "breathing-ring",
      "model-outline",
      "warning-beacon"
    ],
    "content": "更新日期：2026-11-17。 报警管理器的“参考报警样式”提供下列十二项预设。选择后仍可在“报警外观属性”内调整颜色、强度以及对应效果的视觉和专用参数。预设保存为完整 `appearanceEffect` 配置，保存场景、重新打开和发布 Viewer 时使用同一份配置。 | 参考图 | 编辑器样式 | 效果类型 | 实现表现 | | --- | --- | --- | --- | | 01 | 设备变红 / 变橙 | `model-color` | 对报警设备着色，可将主颜色改为红色、橙色等 | | 02 | 闪烁高亮 | `model-flash` | 按闪烁参数改变报警设备高亮 | | 03 | 呼吸光晕 | `breathing-ring` | 设备底部周围显示亮度变化的光环 | | 04 | 描边轮廓高亮 | `model-outline` | 对报警设备显示发光轮廓 | | 05 | 顶部报警灯 | `warning-beacon` | 设备顶部显示旋转警示灯 | | 06 | 告警图标悬浮 | `alarm-icon` | 悬浮三角告警标识 | | 07 | 报警光柱 | `light-pillar` | 红色半透明光柱，可调整高度和范围 | | 08 | 波纹扩散 | `ripp..."
  },
  {
    "chunkId": "docs-alarm-reference-effects-2",
    "sourceDoc": "docs/alarm-reference-effects.md",
    "category": "effects_screens",
    "title": "报警管理器参考图外观 · 使用步骤",
    "tags": [
      "alarm",
      "reference",
      "effects",
      "报警管理器参",
      "考图外观",
      "使用步骤",
      "entity",
      "normal",
      "true"
    ],
    "content": "1. 在 POI 库加入报警管理器，设置目标 Size，将模型库设备拖入目标槽位；需要限定单台设备时选择 `ENTITY` 和具体场景设备。 2. 将监听属性设为 `CUSTOM PROPERTY`，例如火警属性填 `normal`、触发值填 `true`。 3. 从“参考报警样式”选择一种外观，在“报警外观属性”内调整所需属性，然后保存场景。 4. 进入运行预览。目标设备收到对应点位且值匹配时显示所选外观，未命中的其它设备保持原状。 外观目标和激活条件由报警管理器决定，无需再次为外观绑定 MQTT 或目标。外观参数的修改不会给管理器额外添加独立 POI 特效实体。"
  },
  {
    "chunkId": "docs-alarm-reference-effects-3",
    "sourceDoc": "docs/alarm-reference-effects.md",
    "category": "effects_screens",
    "title": "报警管理器参考图外观 · 点位保持规则",
    "tags": [
      "alarm",
      "reference",
      "effects",
      "报警管理器参",
      "考图外观",
      "点位保持规则"
    ],
    "content": "- 首次收到火警点位后，使用该点位最后一次收到的值判断。 - 没有新值、超过设备遥测超时时间、重复收到相同值，以及仅更新其它点位，都不会解除自定义属性报警。 - 收到不匹配的新值时，该设备解除对应报警并移除附着外观。最后一个报警解除后，模型恢复自身的材质和贴图。使用烘焙间接光的设备会同时显示当前的光照结果；同一模型的其他设备继续按各自的点位显示。 - 停止预览或显式清空该数据源后清除运行时保持值；值不写入场景文件。 - `RUNNING STATE` 继续使用原有设备状态和超时规则。"
  },
  {
    "chunkId": "docs-architecture-1",
    "sourceDoc": "docs/architecture.md",
    "category": "scene_architecture",
    "title": "ZENDING 3D EDITOR 整体架构",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "package.json",
      "0.4.27"
    ],
    "content": "> 文档基线：`package.json` 版本 `0.4.27`，以当前源码和构建配置为准。本文描述已经实现的结构，不把后续路线当作现有能力。"
  },
  {
    "chunkId": "docs-architecture-2",
    "sourceDoc": "docs/architecture.md",
    "category": "cad_units",
    "title": "ZENDING 3D EDITOR 整体架构 · 1. 项目定位",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "项目定位",
      "scenedocument"
    ],
    "content": "ZENDING 3D EDITOR 是面向工业数字孪生场景的桌面 3D 编辑器，核心能力包括： - 以 `SceneDocument` 为中心编辑、保存和恢复场景； - 导入 glTF/GLB、DXF、环境模型、HDR/EXR 天空盒及参数化模型包； - 通过 Babylon.js 渲染基础对象、设备模型、灯光、特效、巡检和漫游内容； - 通过 MQTT、HTTP Fetch 和本地模拟器驱动运行预览； - 使用 Blender/Cycles 离线生成独立间接光资产； - 导出独立 Web Viewer，或向数据中台发布 SOURCE 源工程和 DIST 运行包。 系统不是单纯的 Babylon 展示页，也不是通用游戏引擎。它由 **Electron 桌面能力层、React 编辑器、场景领域模型、共享 Babylon 运行时、独立 Web Viewer、数据中台适配与发布服务** 共同组成。 ### 技术基线 | 领域 | 当前实现 | | --- | --- | | 桌面壳 | Electron 42，主进程使用 Node.js | | UI | React 19、TypeScript 6、Zustand 5 | | 构建 | Vite 8、`@vitejs/plugin-react`、ESM ..."
  },
  {
    "chunkId": "docs-architecture-3",
    "sourceDoc": "docs/architecture.md",
    "category": "scene_architecture",
    "title": "ZENDING 3D EDITOR 整体架构 · 2. 总体视图",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "总体视图"
    ],
    "content": "```mermaid flowchart LR User[用户] --> Desktop subgraph Desktop[Electron 桌面编辑器] Main[Electron 主进程<br/>窗口、文件、网络、长任务] Bridge[preload.cjs<br/>受控 editorApi] UI[React renderer<br/>首页、编辑器、参数化工作台] 这里有两个不同的应用入口，但共享场景合同和 Babylon 领域运行时： | 应用 | 入口 | 运行环境 | 职责 | | --- | --- | --- | --- | | 桌面编辑器 | `src/main.tsx` → `src/App.tsx` | Electron renderer | 首页、场景编辑、运行预览、资源管理、烘焙、导出与发布 | | Web Viewer | `src/player/main.tsx` → `src/player/PlayerApp.tsx` | 普通浏览器 | 加载发布快照、实时运行、宿主联动、巡检、漫游和历史回放 | Viewer 不打包编辑器界面，也不依赖 Electron、Node.js 或本机 Blender。"
  },
  {
    "chunkId": "docs-babylon-design-review-summary-1",
    "sourceDoc": "docs/babylon-design-review-summary.md",
    "category": "scene_architecture",
    "title": "Babylon 项目设计问题汇总",
    "tags": [
      "babylon",
      "design",
      "review",
      "summary",
      "项目设计问题",
      "汇总"
    ],
    "content": "- 整理日期：2026-10-26 - 审阅对象：ZENDING 3D EDITOR 的 Babylon 运行时、场景同步、撤销历史及外部模型脚本机制 - 审阅方式：核心链路静态代码分析，不是全仓穷尽审计 - 状态：问题与建议汇总，未据此实施代码修改"
  },
  {
    "chunkId": "docs-babylon-design-review-summary-2",
    "sourceDoc": "docs/babylon-design-review-summary.md",
    "category": "scene_architecture",
    "title": "Babylon 项目设计问题汇总 · 一、结论",
    "tags": [
      "babylon",
      "design",
      "review",
      "summary",
      "项目设计问题",
      "汇总",
      "结论"
    ],
    "content": "当前主要问题不是 Babylon.js 选型，而是场景变更粒度、运行时模块边界，以及外部脚本执行约束。 项目已有文档与渲染层分离、命令式撤销、模型共享缓存、加载调度、参数单实体同步和拖拽轻预览等基础设计，不需要推倒重来。建议在保留现有行为与兼容性的前提下，针对以下问题逐步改进。 本文共列出 7 项有代码依据的设计问题。优先级表示建议关注顺序，不是已复现故障的严重等级。性能影响属于机制分析，未量化耗时、内存或帧率损失。"
  },
  {
    "chunkId": "docs-babylon-design-review-summary-3",
    "sourceDoc": "docs/babylon-design-review-summary.md",
    "category": "scene_architecture",
    "title": "Babylon 项目设计问题汇总 · 二、问题总览",
    "tags": [
      "babylon",
      "design",
      "review",
      "summary",
      "项目设计问题",
      "汇总",
      "问题总览"
    ],
    "content": "| 编号 | 设计问题 | 建议优先级 | 主要影响 | 适用条件 | | --- | --- | --- | --- | --- | | D01 | 局部修改仍容易触发全场景扫描 | 高 | 大场景编辑响应、临时对象分配 | 普通实体数据修改进入完整同步路径 | | D02 | 多种运动箭头各自逐帧收集全量模型 | 高 | 持续运行的 CPU 与 GC 开销 | 多类箭头同时启用时重复工作更明显 | | D03 | 撤销历史无容量上限，部分命令保留旧文档 | 高 | 长时间编辑的内存增长 | 连续编辑，尤其是阵列、删除、粘贴等批量操作 | | D04 | 控制器拆分后仍存在跨模块状态和生命周期耦合 | 中高 | 维护成本、扩展难度、清理遗漏风险 | 新增资源、切换场景、退出预览等流程 | | D05 | 外部模型脚本与编辑器共享执行和信任环境 | 条件性高 | 脚本信任边界和编辑器能力访问 | 接收第三方或其他不可信模型包 | | D06 | 初始化时间片不能限制单个同步脚本的执行时间 | 中高 | 复杂模型加载时的界面响应 | 构造器或 onStart 含重型同步工作 | | D07 | 深度依赖 Babylon 内部实现，但配套包版本约束不一致 | 中 | SDK 升级与依赖重解析稳定性 |..."
  },
  {
    "chunkId": "docs-babylon-model-runtime-optimization-1",
    "sourceDoc": "docs/babylon-model-runtime-optimization.md",
    "category": "model_optimization",
    "title": "Babylon 模型只读几何与稀疏矩阵更新",
    "tags": [
      "babylon",
      "model",
      "runtime",
      "optimization",
      "模型只读几何",
      "与稀疏矩阵更"
    ],
    "content": "适用版本：Babylon.js 9.12.0 / WebGL2。现有无声明模型保持原有实例化/独占策略，不能用此功能跳过参数脚本或首帧门控。"
  },
  {
    "chunkId": "docs-babylon-model-runtime-optimization-2",
    "sourceDoc": "docs/babylon-model-runtime-optimization.md",
    "category": "model_optimization",
    "title": "Babylon 模型只读几何与稀疏矩阵更新 · 只读 Geometry 新修订",
    "tags": [
      "babylon",
      "model",
      "runtime",
      "optimization",
      "模型只读几何",
      "与稀疏矩阵更",
      "只读",
      "geometry",
      "新修订",
      "runtimecapabilities.version",
      "shared-readonly",
      "meta.json.runtimecapabilities"
    ],
    "content": "带脚本模型原来会克隆独立 Geometry、材质、纹理包装与动画对象。新增路径允许经过明确声明的模型仅共享不可变 Geometry；节点、metadata、脚本实例、材质、纹理包装及动画目标仍独立。缓存模板由 lease 持有，直到最后一个共享副本释放；工作容器不拥有共享 Geometry 的销毁权。 ### 准入条件 - `runtimeCapabilities.version` 为 `1`，Geometry 为 `shared-readonly`，存在有效资源修订。 - 声明同时存在于模型包 `meta.json.runtimeCapabilities` 和实际加载 glTF 的 `asset.extras.runtimeCapabilities`；两者必须相同。仅编辑 scene 字段不能开启共享。 - `configurationSha256` 与规范化后的模型单位、参数 schema、参数/动画脚本元数据和设备/货格配置一致。实例位置、`assetCode`、参数值和重定位路径不进入此签名；声明必须对所有允许的实例值成立。 - `scripts` 包含完整且唯一的脚本文件名与严格 UTF-8 文本 SHA-256（BOM 不参与）。运行时在执行脚本 factory 前校验，变更会明确报错..."
  },
  {
    "chunkId": "docs-babylon-model-runtime-optimization-3",
    "sourceDoc": "docs/babylon-model-runtime-optimization.md",
    "category": "model_optimization",
    "title": "Babylon 模型只读几何与稀疏矩阵更新 · 无脚本模型的只读材质共享",
    "tags": [
      "babylon",
      "model",
      "runtime",
      "optimization",
      "模型只读几何",
      "与稀疏矩阵更",
      "无脚本模型的",
      "只读材质共享",
      "bindings",
      "rules.set"
    ],
    "content": "运行时消费经过同一源/配置验证的 `materials: \"shared-readonly\"`，但仅接纳空脚本集合、没有脚本元数据及任何节点/材质/纹理动画的模型。框架声明式 `bindings` 和全部 `rules.set` 中的材质目标从创建时就保持独占，不等待规则首次触发后再拆分；可写 MultiMaterial 子树独占，包含可写子材质的父容器也克隆。 其余实际被模型引用、由源容器持有的 Standard/PBR/MultiMaterial 才共享。节点和 metadata 仍独立，Geometry 继续服从自己的声明；共享材质及纹理包装不进入工作容器的释放清单，源 lease 保护最后一个消费者，源材质登记随模板生命周期维护。旧包及任何未知/脚本路径仍沿用原策略，不自动给资源加声明。 例如，仅用声明式参数调整节点位置/缩放、`geometry: \"owned\"`、`materials: \"shared-readonly\"` 且摘要一致的无动画模型，过去会完整克隆，现可保持节点/Geometry 独立而共用只读材质；两个材质中只被参数写入的一个仍独占。这不等于任意脚本模型通用材质共享，也不引入跨 GI/入场恢复链的晚期 COW。`runtime.loading.modelCache.sh..."
  },
  {
    "chunkId": "docs-babylon-perf-guide-audit-1",
    "sourceDoc": "docs/babylon-perf-guide-audit.md",
    "category": "scene_architecture",
    "title": "Babylon 性能指南检测与无损优化（2026-10-19）",
    "tags": [
      "babylon",
      "perf",
      "guide",
      "audit",
      "性能指南检测",
      "与无损优化",
      "2026",
      "10",
      "19",
      "babylon-perf-guide.md"
    ],
    "content": "依据用户提供的 `babylon-perf-guide.md`，对当前 Babylon.js 9.12 项目核对性能环境、测量、编辑器与 Viewer 热路径。用户要求保持参数化脚本和动作逻辑，本轮仅修改 HTML 大屏叠加层和巡检路线编辑辅助标记。几何、材质、纹理、阴影、分辨率、消息顺序、动作频率和参数脚本均保持原样。"
  },
  {
    "chunkId": "docs-babylon-perf-guide-audit-2",
    "sourceDoc": "docs/babylon-perf-guide-audit.md",
    "category": "model_optimization",
    "title": "Babylon 性能指南检测与无损优化（2026-10-19） · 检测与取舍",
    "tags": [
      "babylon",
      "perf",
      "guide",
      "audit",
      "性能指南检测",
      "与无损优化",
      "2026",
      "10",
      "19",
      "createengine.ts",
      "sceneperformancemonitor"
    ],
    "content": "| 指南章节 | 当前证据和处理 | |---|---| | 1 环境 | `createEngine.ts` 已有高性能偏好、硬件 WebGL 校验、`preserveDrawingBuffer: false`。本轮 Electron 实测 Intel UHD 630 / ANGLE D3D11 / WebGL 2，硬件加速正常，禁用 GPU 的负向门控也通过。 | | 2 测量 | 复用 `ScenePerformanceMonitor`、编辑器“性能运行”和 Viewer `?performance=1`；已有 CPU/GPU、Draw Call、活动网格、Long Task、逐帧间隔报告。GPU 计时不可用仍为 null。 | | 3 瓶颈分类 | 区分完整场景与组件成本，采集同输入、视角和尺寸下的静止/移动或数据回放。没有用关闭业务回调或特效后的 FPS 冒充正式收益。 | | 4 React/Zustand | 引擎在 effect 中创建并释放；Hierarchy 已虚拟化。单体 Gizmo 的状态预览仍是后续候选，涉及属性反馈、撤销和参数联动，本次未改变。 | | 5 Picking | 业务点选有专用拾取路径。脚本可注册 Babylon 事件，因此不全局设置 `skipPoint..."
  },
  {
    "chunkId": "docs-babylon-perf-guide-audit-3",
    "sourceDoc": "docs/babylon-perf-guide-audit.md",
    "category": "effects_screens",
    "title": "Babylon 性能指南检测与无损优化（2026-10-19） · 两项实现",
    "tags": [
      "babylon",
      "perf",
      "guide",
      "audit",
      "性能指南检测",
      "与无损优化",
      "2026",
      "10",
      "19",
      "dataplatformscreenoverlay.tsx",
      "editorautopatrolruntime.ts",
      "setall"
    ],
    "content": "### HTML 大屏/图表立标 `DataPlatformScreenOverlay.tsx` 在同一次相机回调中复用 canvas/root 尺寸、viewport 和投影矩阵；下一回调重新读取。五个临时向量、单位矩阵和视锥平面改为复用。样式写入按请求值与浏览器规范化结果去重，外部改动仍能被纠正。每块屏幕的世界矩阵、运动、视频播放判定、深度遮挡与点击处理保留。 ### 巡检路线编辑标记 `EditorAutoPatrolRuntime.ts` 保持原缩放公式和每帧检查，相同缩放不再执行 `setAll`。通过 Babylon 的 `isSynchronized()` 判定是否强制更新世界矩阵，避免同一 renderId 内再次同步父节点时读到旧矩阵。此处只涉及路线原点和巡检点的编辑辅助显示；运行预览仍沿用原跳过规则，播放控制器未修改。"
  },
  {
    "chunkId": "docs-cad-warehouse-modeling-workflow-1",
    "sourceDoc": "docs/cad-warehouse-modeling-workflow.md",
    "category": "cad_units",
    "title": "ZENDING CAD 立库建模与复核工作流规范",
    "tags": [
      "cad",
      "warehouse",
      "modeling",
      "workflow",
      "zending",
      "立库建模与复",
      "核工作流规范"
    ],
    "content": "本规范面向 ZENDING 3D EDITOR（0.4.39，支持 `Ctrl+Shift+A` 唤起智能体与智能体 CAD 模式下「📐 框选CAD区域摆模型」左键拉框及弹窗选模）中的 DXF 驱动立库三维建模、现有场景续改、堆垛机交接站台复核、设备接驳与满载扫掠检查、交互/巡检配置，以及数据中台发布资源排障（`digital-twin-publish:recoverModels`）。"
  },
  {
    "chunkId": "docs-cad-warehouse-modeling-workflow-2",
    "sourceDoc": "docs/cad-warehouse-modeling-workflow.md",
    "category": "cad_units",
    "title": "ZENDING CAD 立库建模与复核工作流规范 · 五步标准建模流程与交接站台红线",
    "tags": [
      "cad",
      "warehouse",
      "modeling",
      "workflow",
      "zending",
      "立库建模与复",
      "核工作流规范",
      "五步标准建模",
      "流程与交接站",
      ".scene.json",
      "insert",
      "agvmaporigin"
    ],
    "content": "1. **确定基底**：续改时先核对当前编辑器项目、磁盘存档和未保存手改；存在未保存手改时先通过「保存场景」另存工作副本，再经「加载场景」打开副本继续操作。新建时通过「导入CAD」将本次 DXF 导入为米制水平居中参考图，等待加载完成后再另存原生 `.scene.json`。 2. **识别并校准**：从图层、块（含未展开嵌套 `INSERT` 块展开）、图形轮廓、设备编号（含标准字母数字码与 4 位数字站台号）、流向箭头和交接拓扑确认设备类型。用已知点核对 `$INSUNITS`（毫米为 `4`）、CAD 原点（`agvMapOrigin` 或校准中心）和世界 X/Z，并沿父级链检查水平面与非均匀缩放切变。 3. **摆放与补齐**：从当前项目模型库选择实际模型（核对官方模型名如 `横梁式货架`、`双立柱堆垛机`、`链条机_链条` 与资产修订版本 `assetRevision`，避免误选外部临时路径或旧修订）。续改时按位置和名称核对已有实例，先确认叠盘机等一体机自带滚筒或链条再查缺段，并优先通过原生参数调整承载高度和落脚。 4. **交接站台必查（硬性规则）**：按图纸与巷道拓扑确认所有堆垛机上架、下架交接站台。交接站台默认取消两侧挡边，链条机的「显示挡板A」（`showPlateA`）与「显示..."
  },
  {
    "chunkId": "docs-cad-warehouse-modeling-workflow-3",
    "sourceDoc": "docs/cad-warehouse-modeling-workflow.md",
    "category": "cad_units",
    "title": "ZENDING CAD 立库建模与复核工作流规范 · 图纸识别规则、位姿校准与参数拟合",
    "tags": [
      "cad",
      "warehouse",
      "modeling",
      "workflow",
      "zending",
      "立库建模与复",
      "核工作流规范",
      "图纸识别规则",
      "位姿校准与参",
      "0.052m",
      "deepslotgap",
      "columncount"
    ],
    "content": "- **横梁式货架排（`横梁式货架`）**：识别叉号货格方块（矩形 + 交叉对角线）与立柱帽厚度（默认实测 `0.052m`），沿纵梁拼接连续多跨并校验跨距一致性，识别背靠背对称双货位（间距 `<= 0.65m`）设置 `doubleDeepEnabled: true` 与 `deepSlotGap`，精确拟合 `columnCount`、`cellWidth`、`cellDepth`。 - **双立柱堆垛机（`双立柱堆垛机`）**：结合巷道机罩/底架、两侧平行货架排巷道与导轨长直线段（如 0 层导轨线段）提取 `railStart`/`railEnd` 与有效轨长，映射至 `bodyLength`（严禁误改 `platformLength`/`platformwidth`/`platformHeight` 载货台尺寸）。 - **同轴链条机与流向判定（`链条机_链条`）**：识别配对平行导轨线段、7 顶点流向箭头（单向箭头锁定真实偏航角，反向对判为双向）与邻近 4 位数字编号；结合堆垛机轨道端头/巷道接驳拓扑自动标记交接站台并预设关闭 `showPlateA`/`showPlateB`。 - **未匹配证据项（`unresolved`）**：图例/说明文字、孤立设备编号、未匹配 `INSERT`..."
  },
  {
    "chunkId": "docs-cargo-shared-instance-handoff-1",
    "sourceDoc": "docs/cargo-shared-instance-handoff.md",
    "category": "twin_telemetry",
    "title": "货物共享实例交接改造方案（已实施，task 语义版）",
    "tags": [
      "cargo",
      "shared",
      "instance",
      "handoff",
      "货物共享实例",
      "交接改造方案",
      "已实施",
      "task",
      "语义版"
    ],
    "content": "> 状态：**已实施**（2026-08-04 制定初版，同日按 task 语义重写并落地） > > 背景：stacker / conveyor / rgv 三类专用遥测驱动的货物交接最初通过 containerCode 全局认领实现「源设备销毁 + 目标设备重建」，存在模板异步加载空窗和位姿瞬移导致的闪现；且经与后端协商，containerCode 语义不可靠。现改为 **task（front_task/back_task/task）作为全局货物唯一身份 + 共享实例移交 + 动画插值补全**。"
  },
  {
    "chunkId": "docs-cargo-shared-instance-handoff-2",
    "sourceDoc": "docs/cargo-shared-instance-handoff.md",
    "category": "twin_telemetry",
    "title": "货物共享实例交接改造方案（已实施，task 语义版） · 核心语义",
    "tags": [
      "cargo",
      "shared",
      "instance",
      "handoff",
      "货物共享实例",
      "交接改造方案",
      "已实施",
      "task",
      "语义版",
      "核心语义"
    ],
    "content": "- **全局身份 = task**：stacker/rgv 读 `${side}_task`，conveyor 读无前缀 `task`；数值 0 或缺失为匿名，不参与全局接管。 - **containerCode 退化为纯元数据**（货物命名/metadata），不再参与唯一性逻辑。 - **三张货物表即全局注册表**：持有条目的 map 所属设备即 owner（持有即锁）。 - **新 task 边沿触发**：设备接到新 task 后在自己的刷出时机生成货物并加锁；下一个设备接到同 task 并到达自身刷出时机时，**接管（adopt）** 上一设备的货物实例并加锁，旧设备因 task 边沿不再触发而无法抢回。"
  },
  {
    "chunkId": "docs-cargo-shared-instance-handoff-3",
    "sourceDoc": "docs/cargo-shared-instance-handoff.md",
    "category": "twin_telemetry",
    "title": "货物共享实例交接改造方案（已实施，task 语义版） · 实现机制",
    "tags": [
      "cargo",
      "shared",
      "instance",
      "handoff",
      "货物共享实例",
      "交接改造方案",
      "已实施",
      "task",
      "语义版",
      "实现机制",
      "generatedcargoruntimeentry",
      "assetcode"
    ],
    "content": "### 1. 货物条目移交（adopt，替代销毁重建） `GeneratedCargoRuntimeEntry` 新增 `task`、`handoff` 字段，是设备中立结构，直接移交： - 门面 `SpecializedTelemetryRuntime.adoptGlobalCargoByTask(task, claimingKey)`：扫三张 map 找同 task 条目 → 持有方 driver `detachClaimedCargoByKey(key)`（清模型遥测引用、**从 map 取出不销毁**）→ 返回条目；空 task 直接返回 null。 - 接管方：更新 `assetCode` 为本机编号、按本机 key 入本机 map、以条目当前世界位姿创建 `handoff` 过渡状态，并销毁本侧刚建的占位条目（从未渲染，无视觉影响）。 - 未接管到则走自建路径（`getOrCreate*Cargo`），记录 task。 - `generatorEntityId` 由接管方的 `syncGeneratedCargoVisual` 自然覆盖；`disposeCargoForGenerator`/`disposeAllCargo`/`disposeCargoForAssetCode` 逐表扫..."
  },
  {
    "chunkId": "docs-conveyor-arrow-effects-1",
    "sourceDoc": "docs/conveyor-arrow-effects.md",
    "category": "twin_telemetry",
    "title": "输送方向箭头特效",
    "tags": [
      "conveyor",
      "arrow",
      "effects",
      "输送方向箭头",
      "特效",
      "conveyor-arrow-single",
      "conveyor-arrow-chevron",
      "conveyor-arrow-segmented",
      "conveyor-arrow-ribbon",
      "conveyor-arrow-double",
      "conveyor-arrow-speed"
    ],
    "content": "特效库新增六种带预览缩略图的箭头，采用程序化发光材质，无需导入图片或外部纹理。 | 库卡片 | 稳定类型 | 外观 | | --- | --- | --- | | 单一直线箭头 | `conveyor-arrow-single` | 长直线箭身和单个箭头，尾部渐隐。 | | 连续箭头流向 | `conveyor-arrow-chevron` | 连续折箭头沿输送方向循环流动。 | | 分段式箭头 | `conveyor-arrow-segmented` | 分段矩形箭身和末端箭头。 | | 宽幅带式箭头 | `conveyor-arrow-ribbon` | 宽幅光带，带网格纹理和明亮边缘。 | | 双列前进箭头 | `conveyor-arrow-double` | 两条平行的箭头通道。 | | 高速流动箭头 | `conveyor-arrow-speed` | 多条不同相位的流线与末端箭头。 |"
  },
  {
    "chunkId": "docs-conveyor-arrow-effects-2",
    "sourceDoc": "docs/conveyor-arrow-effects.md",
    "category": "twin_telemetry",
    "title": "输送方向箭头特效 · 独立特效",
    "tags": [
      "conveyor",
      "arrow",
      "effects",
      "输送方向箭头",
      "特效",
      "独立特效",
      "poieffect.conveyorarrow"
    ],
    "content": "1. 在特效库搜索“箭头”，将卡片拖入场景；也可双击卡片创建。 2. 新箭头默认铺在实体局部 X/Z 平面，朝 +X 方向，底面略高于实体锚点。用位置将它摆到输送面上，用 Y 轴旋转调整朝向，倾斜设备可同时调整 X/Z 旋转。 3. 设置主颜色、辅助颜色、强度、速度、长度、宽度和不透明度。“反向”同时翻转箭头方向与流动方向。 4. 连续、分段和双列样式支持“箭头/分段数量”（1–32）。单一直线、宽幅和高速样式使用固定轮廓。 5. 速度为 0 时保持当前动画相位；不透明度为 0 时完全透明。隐藏实体暂停动画，取消“启用特效”释放视觉资源。 长度、宽度以局部米计，范围 0.1–10000；Transform 缩放会继续影响世界尺寸。不透明度 0–1，速度 0–5，强度 0.1–3。实际亮度受场景曝光和背景影响；输送面被货物遮挡时箭头也会被遮挡。 属性修改、创建、复制、删除均沿用编辑器既有撤销/重做流程，复制品保留独立参数。参数保存在 `poiEffect.conveyorArrow`，旧特效配置与类型保持兼容。新箭头缺少该字段时使用对应样式默认值。"
  },
  {
    "chunkId": "docs-conveyor-arrow-effects-3",
    "sourceDoc": "docs/conveyor-arrow-effects.md",
    "category": "twin_telemetry",
    "title": "输送方向箭头特效 · 用作设备表面箭头",
    "tags": [
      "conveyor",
      "arrow",
      "effects",
      "输送方向箭头",
      "特效",
      "用作设备表面",
      "箭头"
    ],
    "content": "六种卡片也可以拖入输送线模型“数据驱动 → 表面箭头”的样式框，或从“箭头样式”下拉框选择。这里使用模型实例的表面范围、颜色、呼吸和方向绑定；连续、分段、双列按目标间距均匀排列，最多 32 个，其余三款使用固定轮廓。新六款的速度为视觉倍率，整体长度使用覆盖长度，横向范围使用箭头宽度。拖放只切换样式，不复制独立特效的尺寸参数，也不创建场景实体。方向继续由设备数据或临时预览控制，详情见输送线表面箭头。"
  },
  {
    "chunkId": "docs-conveyor-inclined-surface-cargo-travel-1",
    "sourceDoc": "docs/conveyor-inclined-surface-cargo-travel.md",
    "category": "twin_telemetry",
    "title": "输送线斜面货物走行实施方案",
    "tags": [
      "conveyor",
      "inclined",
      "surface",
      "cargo",
      "travel",
      "输送线斜面货",
      "物走行实施方"
    ],
    "content": "> **状态：未实施**（2026-07-30 记录，当前无斜面需求，未来有） > 引用约定：只写文件与方法名，不写行号（行号随合并漂移）。"
  },
  {
    "chunkId": "docs-conveyor-inclined-surface-cargo-travel-2",
    "sourceDoc": "docs/conveyor-inclined-surface-cargo-travel.md",
    "category": "twin_telemetry",
    "title": "输送线斜面货物走行实施方案 · 一、背景问题",
    "tags": [
      "conveyor",
      "inclined",
      "surface",
      "cargo",
      "travel",
      "输送线斜面货",
      "物走行实施方",
      "背景问题",
      "createlocalaxis",
      "gethorizontalmodelaxis"
    ],
    "content": "输送线货物走行目前只支持水平带面。链条/滚筒本体没有这个问题——本体平移走节点父空间局部轴 （`conveyorDriver.translateConveyorNodesFromBaseline` + `createLocalAxis`），零件或实体怎么斜都跟着对。 问题全在货物侧，`conveyorDriver.resolveConveyorCargoTravelContext` 的三处水平假设： | 环节 | 现状 | 斜面表现 | |---|---|---| | 货物行走轴 | `getHorizontalModelAxis` 强制 y=0（runtimeNodeGeometry） | 货物只走水平，低端插进带面、高端悬空，链/货脱节 | | 行程跨度 | 运动节点包围盒投影到水平轴 | 投影长 < 斜面真实长，到端钳位位置不对 | | 贴合法线 upAxis | `getModelAxis(root, 'y')` 恒竖直 | 货箱不贴斜面 | 货物姿态目前继承 `getNodeWorldRotation(model.root)`，实体整体倾斜时恰好是对的，零件级倾斜时也不对。"
  },
  {
    "chunkId": "docs-conveyor-inclined-surface-cargo-travel-3",
    "sourceDoc": "docs/conveyor-inclined-surface-cargo-travel.md",
    "category": "twin_telemetry",
    "title": "输送线斜面货物走行实施方案 · 二、需求场景（按预期出现顺序）",
    "tags": [
      "conveyor",
      "inclined",
      "surface",
      "cargo",
      "travel",
      "输送线斜面货",
      "物走行实施方",
      "需求场景",
      "按预期出现顺"
    ],
    "content": "1. **模型内部零件级倾斜**：参数化改件把载货斜面（如链条件的父组）转了角度，root 仍水平 2. **成组载物面**：无单一零件做载物面，如左右两条链条共同承载（右件常是左件的镜像/180° 旋转副本） 3. **实体整体倾斜**：编辑器里整台输送机实体转角（被场景 1/2 的方案天然覆盖） **明确不做**：Z 形/多段折线带面（需路径点 + 弧长插值，且链条本体平移在折线面上同样失效，属于另一个量级的改造）。"
  },
  {
    "chunkId": "docs-conveyor-link-protocol-optimization-backlog-1",
    "sourceDoc": "docs/conveyor-link-protocol-optimization-backlog.md",
    "category": "model_optimization",
    "title": "Conveyor 链路协议优化待办清单",
    "tags": [
      "conveyor",
      "link",
      "protocol",
      "optimization",
      "backlog",
      "链路协议优化",
      "待办清单"
    ],
    "content": "记录 2026-08 UI 卡死治理中**已分析但暂未实施**的优化项，待后续按需执行。"
  },
  {
    "chunkId": "docs-conveyor-link-protocol-optimization-backlog-2",
    "sourceDoc": "docs/conveyor-link-protocol-optimization-backlog.md",
    "category": "model_optimization",
    "title": "Conveyor 链路协议优化待办清单 · 背景",
    "tags": [
      "conveyor",
      "link",
      "protocol",
      "optimization",
      "backlog",
      "链路协议优化",
      "待办清单",
      "背景",
      "state.travelplan",
      "resolveconveyortravelplan",
      "modelindex",
      "driver.apply"
    ],
    "content": "卡死治理已完成 P0(1-3) + P1(4) + P3(9) + 风暴治理 A/B + 启动预热： - P0-1 行程规划缓存（`state.travelPlan`，`resolveConveyorTravelPlan`） - P0-2 等待设备跳过全场景几何扫描（主流程不再无条件计算 travelContext） - P0-3 模型索引（driver 内 `modelIndex`，帧内懒构建、帧尾清空） - P1-4 available 订阅去重（`waitingTask === msg.task` 时只更新 upstreamLinks，不再 sendSubscribe） - P3-9 facade 脚本上下文签名门控（context 不含 receivedAt，字段未变即跳过注入与阵列刷新；`driver.apply` 不受门控） - 风暴-A 泛洪纯逐跳（`floodDownstream` 只发出口探测邻居，注册下游仅作交付目标；单波 O(N×订阅数)→O(N)） - 风暴-B 接力波合并（`runCargoDeliveryRelay` 迭代接力，taken/available 各只在终点发一次；K 跳接力 3K 个全链波→2 个） - 启动预热（模型 ready 时 `primeConv..."
  },
  {
    "chunkId": "docs-conveyor-link-protocol-optimization-backlog-3",
    "sourceDoc": "docs/conveyor-link-protocol-optimization-backlog.md",
    "category": "model_optimization",
    "title": "Conveyor 链路协议优化待办清单 · 待办项",
    "tags": [
      "conveyor",
      "link",
      "protocol",
      "optimization",
      "backlog",
      "链路协议优化",
      "待办清单",
      "待办项"
    ],
    "content": "### 1. 偶发接力尖峰（嵌套级联）— 优先级低 **现状**：风暴治理后偶现单次接力 ~785ms（几十秒一次）：接力终点波触发新订阅、新订阅触发新接力，级联嵌套，单事件约 700 次派发。不掉帧、不卡死，仅理论上有单帧轻微卡顿可能。 **方案**：如要追究，先加 pushLog/store 写入计时确认每跳开销构成；根治手段为链路消息队列化 + 每帧限量派发（原 P1-5/P1-6），把嵌套级联摊到多帧。 **风险**：消息跨帧后引入顺序问题（taken 与二次交付的先后、跨帧状态一致性），是有代价的重构，实施前需先设计消息顺序契约。 ### 2. 等待超时自动退订（原 P2-6）— 卫生项 **现状**：时空错配时 waitingTask 永不解除，链路登记长期挂满。治理后每帧成本近零，仅语义上\"挂着\"。 **方案**：waitingTask 超过 T 秒（建议取 staleAfterMs 的数倍）未被交付 → 自动 sendUnsubscribe + 清 waiting/pending，设备回到无货无等待态；下一个新 task 边沿重新判定。 ### 3. transitedTasks 清理（原 P2-8）— 卫生项 **现状**：transitedTasks 只加不清，长时间运行缓慢膨..."
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-1",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "conveyormodeltelemetrystate"
    ],
    "content": "> 实现：`src/runtime/babylon/telemetry/specialized/conveyorDriver.ts` > 帧调度：`src/runtime/babylon/telemetry/specialized/SpecializedTelemetryRuntime.ts` > 状态类型：`src/runtime/babylon/telemetry/specialized/types.ts`（`ConveyorModelTelemetryState`）"
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-2",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑 · 1. 帧调度入口",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "帧调度入口",
      "devicetelemetrystore",
      "applywhenstale",
      "applyconveyorcargomotion"
    ],
    "content": "`SpecializedTelemetryRuntime.applyFrame(deltaSeconds)` 每帧执行： 1. 按 sourceId/deviceType/assetCode 从 `deviceTelemetryStore` 取该设备的**最新缓存快照**（非新消息，是最后一次收到的状态） 2. 快照判定： - 绑定冲突（同一主键匹配多个专用模型）→ 不驱动，报冲突日志 - 无快照 → 不驱动 - 快照断流（`now - receivedAt > staleAfterMs`）→ **默认不驱动**；例外：驱动注册项声明 `applyWhenStale` 且返回 true 时仍用缓存快照驱动。conveyor 的判定仅为 `conveyorTelemetry.selfDriveDirection !== 0`（见 §8 接管自驱） 3. 命中驱动 → `ConveyorTelemetryDriver.applyToModel(model, snapshot, delta)`： - 节流输出状态/故障日志，写入设备 metadata - 货物动画 `applyConveyorCargoMotion` **无论是否故障都执行**（故障只门控其中的走行推进，见 §9）；输送线本体（滚筒/链..."
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-3",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑 · 2. 输入字段",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "输入字段",
      "movement_x",
      "cargo.travel",
      "fields",
      "actionmap",
      "movement_y",
      "cargo.lift"
    ],
    "content": "| 字段 | 类型 | 语义 | |---|---|---| | `movement_x` | int | 0 静止，1 正转，2 反转（正负数兜底兼容）。实际读取走 `cargo.travel` 的 `fields`+`actionMap`，缺省即 movement_x。**不再门控刷出**：新 task 刷出/复用时若为 0 按正转（1）处理并登记自驱（见 §5.7/§8）。逻辑移栽声明 `travel.directionSource='task'` 时 1/2 不代表左右，方向由 task 下一跳端口决定 | | `movement_y` | int | 逻辑移栽可选：由 `cargo.lift` 声明 0/1/2 映射并记录 home/raised/lowering；不参与货物走行或交付门控，普通输送线忽略 | | `mode` | int | 2=销毁条件（配合双光电无货+勾选自动销毁）；0=空闲（等待方退出等待并退订）；缺省（null）视为运行中 | | `task` | int | 任务号；缺失/0=无任务（归一化为空串，不触发任何边沿，状态不变）。**匿名模式已移除**：无 task 不再刷出货箱 | | `front_has_goods` / `back_has_goods` |..."
  },
  {
    "chunkId": "docs-conveyor-surface-arrows-1",
    "sourceDoc": "docs/conveyor-surface-arrows.md",
    "category": "twin_telemetry",
    "title": "输送线表面箭头",
    "tags": [
      "conveyor",
      "surface",
      "arrows",
      "输送线表面箭"
    ],
    "content": "输送线模型的数据驱动属性提供“表面箭头”，用于在输送面显示扁平箭头，可按需叠加呼吸亮度变化。配置属于模型实例，设备身份继承现有绑定；方向既可沿用模型映射，也可单独绑定 MQTT 点位。输送线默认启用“移动双箭头”并关闭呼吸效果，旧场景缺少配置时同样使用默认效果；已保存的箭头样式、启用状态及呼吸开关保持不变。 新六款采用整条预设：覆盖长度决定整体长度，箭头宽度决定总宽；连续、分段、双列通过目标间距确定数量（最多 32），其余三款不显示间距。新六款流动速度为视觉倍率，原四款保持米/秒。"
  },
  {
    "chunkId": "docs-conveyor-surface-arrows-2",
    "sourceDoc": "docs/conveyor-surface-arrows.md",
    "category": "twin_telemetry",
    "title": "输送线表面箭头 · 配置和预览",
    "tags": [
      "conveyor",
      "surface",
      "arrows",
      "输送线表面箭",
      "配置和预览",
      "cargo.travel.axis",
      "metadata.conveyorsurfacey",
      "metadata.conveyorsurfacewidth",
      "7cm"
    ],
    "content": "1. 选中 `deviceType=conveyor` 的模型，在“数据驱动”中确认数据源、设备编号和“轨迹方向”。行走轴以模型包 `cargo.travel.axis` 声明为准，轨迹方向应与行走轴匹配；匹配时同时校准货物和表面箭头的模型局部正向。轴不匹配时沿用旧货物驱动的轴正向回退。 2. “表面箭头”默认勾选启用，样式为“移动双箭头”。从特效库把“输送方向箭头”“移动双箭头”“管线流动箭头”“流动箭头”或六种新增输送方向箭头拖入“箭头样式”框，或使用样式下拉选择。拖放只替换当前输送线的箭头样式，不新增场景实体，也不覆盖已有颜色、尺寸或 MQTT 绑定；其他特效、模型和外部文件不会被接受。 3. 模型默认使用输送面高度信息及输送节点范围；模型脚本还可以输出 `metadata.conveyorSurfaceY`（输送面高度）与 `metadata.conveyorSurfaceWidth`（输送面宽度，米，与自动包围盒同一空间），未指定“输送面部件”时分别接管自动高度与自动宽度。载货面只是窄导轨时必须靠脚本输出宽度（例如辊筒链条机的 `G` 只有约 `7cm` 宽，只用节点跨度会把条带和箭头压成细线）；宽度应取不会随显隐或距离参数收拢、平移的部件测量，否则箭头与货物中心会漂移。若自动识别受护栏..."
  },
  {
    "chunkId": "docs-conveyor-surface-arrows-3",
    "sourceDoc": "docs/conveyor-surface-arrows.md",
    "category": "twin_telemetry",
    "title": "输送线表面箭头 · MQTT 状态规则",
    "tags": [
      "conveyor",
      "surface",
      "arrows",
      "输送线表面箭",
      "mqtt",
      "状态规则",
      "movement_x"
    ],
    "content": "表面箭头继承该模型的 `sourceId + deviceType + assetCode`，无需再次订阅。展开“MQTT 箭头方向”选择方向来源： - **继承模型映射**：默认选项，沿用模型包 `cargo.travel.fields/actionMap` 与既有兼容映射；缺少模型自定义映射时使用默认 `movement_x`。 - **指定 MQTT 点位(p)**：填写精确点位名称及正向、反向、停止三个值，点击“应用方向绑定”后生效。未应用的修改留在表单草稿中，可使用“还原未应用修改”丢弃。空点位、空值及重复编码会显示错误并阻止应用。自定义配置仅影响箭头，不改变货物驱动。 自定义模式按完整点位名取值，不按名称模糊搜索。收到的数值和布尔值按 `String(value)` 转成文本后比较；收到的字符串按原文精确比较，因此 `\"01\"` 和 `\"1\"` 不同。默认自定义编码是 `1 / 2 / 0`，可以改为带前导零的编码或 `RUN / REVERSE / STOP`。未匹配的编码隐藏箭头并显示诊断。以下表格为继承默认模型映射时的行为。 | 设备状态 | 箭头表现 | | --- | --- | | 有效新鲜数据，默认 `movement_x=1` | 显示并沿模型正向流动 | | 有效新鲜..."
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-1",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "twin_telemetry",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner）",
    "tags": [
      "device",
      "runtime",
      "drive",
      "guide",
      "设备运行时驱",
      "动指南",
      "conveyor",
      "rgv",
      "stacker",
      "shuttle"
    ],
    "content": "面向设备功能扩展的总览文档。梳理 6 类设备在运行预览时如何被**参数化配置、MQTT 消息、fetch 响应**驱动，覆盖**动画、时序、状态机、设备间交接**四个维度；另含设备产生器（deviceSpawner）的动态实例生命周期。 > 修改任何一类设备行为前，必须同步更新本文档。行号引用以 master 分支为准，改代码后应立即修正对应条目。"
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-2",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "parametric",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 总览：数据流与编排层",
    "tags": [
      "device",
      "runtime",
      "drive",
      "guide",
      "设备运行时驱",
      "动指南",
      "conveyor",
      "rgv",
      "stacker",
      "shuttle"
    ],
    "content": "``` MQTT broker ──topic 路由──┐ ├→ deviceTelemetryStore (快照键 sourceId:deviceType:assetCode) │ └→ SpecializedTelemetryRuntime.applyFrame (每帧) 参数化 (modelParameters / telemetryBinding / dataDriven) ─┐ ├→ conveyorDriver / rgvDriver / rgvNlDriver / stackerDriver / shuttleDriver / liftDriver ├→ 各 driver 的 applyToModel fetch (LocatorFetchRuntime, 事件驱动 + 定时全量) ──────────┘ └→ 货物表 stacker/conveyor/rgv/rgvNl/shuttle/liftCargoMeshes (全局共享) └→ 门面仲裁交接 adoptGlobalCargoByTask / placeCargoIntoConveyorPlatform / deliverRgvCargoToConveyorColumn / deliverLiftCargoToConveyo..."
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-3",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "twin_telemetry",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 1. 输送线 conveyor",
    "tags": [
      "device",
      "runtime",
      "drive",
      "guide",
      "设备运行时驱",
      "动指南",
      "conveyor",
      "rgv",
      "stacker",
      "shuttle",
      "datadriven.cargo.travel.axis",
      "datadriven.cargo.travel.speed"
    ],
    "content": "### 参数化配置 | 配置 | 位置 | 语义 | |---|---|---| | `dataDriven.cargo.travel.axis` | specializedModelAssets.ts:286-318 | 'x'\\|'z'，行程轴（默认 x） | | `dataDriven.cargo.travel.speed` | 同上 | m/s，默认 0.3（types.ts:101）；实例级可用 `telemetryBinding.cargoTravelSpeed` 覆盖 | | `telemetryBinding.cargoTravelSpeed` | telemetryBinding.ts:72；读于 conveyorDriver.ts `resolveConveyorCargoTravelSpeed` | 货物走行速度覆盖（m/s，须 >0，封顶 100）；Inspector「数据驱动」输送线区可编辑，留空沿用模型脚本 `cargo.travel.speed` | | `dataDriven.cargo.travel.fields` | 同上 | 方向字段（默认 `['movement_x']`） | | `dataDriven.cargo.travel.actionMap` | ..."
  },
  {
    "chunkId": "docs-digital-twin-camera-control-standard-1",
    "sourceDoc": "docs/digital-twin-camera-control-standard.md",
    "category": "cinematics_roam",
    "title": "数字孪生相机运动幅度统一标准 · 1. 适用范围",
    "tags": [
      "digital",
      "twin",
      "camera",
      "control",
      "standard",
      "数字孪生相机",
      "运动幅度统一",
      "标准",
      "适用范围"
    ],
    "content": "本标准适用于： - 编辑器 `Scene View`； - 编辑器运行预览； - 发布后的独立 Web Viewer； - 后续新增的数字孪生 3D 视口。 所有入口必须复用 `src/runtime/babylon/cameraControlStandard.ts` 和 `createBabylonViewport()`，不得在页面或业务模块中各自设置旋转角度、平移比例、缩放步长或近距保护。"
  },
  {
    "chunkId": "docs-digital-twin-camera-control-standard-2",
    "sourceDoc": "docs/digital-twin-camera-control-standard.md",
    "category": "cinematics_roam",
    "title": "数字孪生相机运动幅度统一标准 · 2. 原有键位保持不变",
    "tags": [
      "digital",
      "twin",
      "camera",
      "control",
      "standard",
      "数字孪生相机",
      "运动幅度统一",
      "标准",
      "原有键位保持",
      "不变",
      "target"
    ],
    "content": "| 操作 | 原有输入 | 说明 | | --- | --- | --- | | 选择模型 | 左键短点击 | 没有驱动相机时执行模型拾取。 | | 旋转视角 | 右键拖拽 | 围绕当前 `target` 进行轨道旋转。 | | 移动视角 | 中键拖拽 | 平移相机观察中心。 | | 备用移动 | `Ctrl+左键`拖拽 | 保留已有辅助平移习惯。 | | 缩放视角 | 鼠标滚轮 | 按当前相机半径百分比缩放。 | 本次统一只调整运动幅度，不改变上述按键，不把左键改成旋转，也不取消右键或 `Ctrl+左键`。"
  },
  {
    "chunkId": "docs-digital-twin-camera-control-standard-3",
    "sourceDoc": "docs/digital-twin-camera-control-standard.md",
    "category": "cinematics_roam",
    "title": "数字孪生相机运动幅度统一标准 · 3. V2 幅度标准",
    "tags": [
      "digital",
      "twin",
      "camera",
      "control",
      "standard",
      "数字孪生相机",
      "运动幅度统一",
      "标准",
      "v2",
      "幅度标准",
      "rotate",
      "radius"
    ],
    "content": "场景灵敏度默认值为 `10` 时： ### 3.1 旋转 - 水平和垂直旋转均为 `0.3°/px`，即 `π/600 rad/px`； - 不考虑惯性尾迹时，鼠标拖动约 `300 px` 对应旋转 `90°`； - `rotate` 灵敏度按线性倍率调整，例如 `20` 为 `0.6°/px`，`5` 为 `0.15°/px`。 旋转使用明确的弧度/像素输入，不再依赖不同入口各自换算 `angularSensibilityX/Y`。 ### 3.2 平移 - 默认采用约 `1:1` 屏幕空间幅度：鼠标移动 `1 px`，观察目标在画面中移动约 `1 px`； - 世界坐标位移根据相机 `radius`、垂直 FOV 和实际画布高度动态计算； - 远景自动增大世界位移，近景自动减小，不再使用与场景尺度无关的固定米数/像素； - `pan` 灵敏度作为线性倍率，例如 `20` 为约 `2 px/px`，`5` 为约 `0.5 px/px`。 透视和正交模式使用同一取景高度换算规则；画布尺寸或相机距离变化后会自动刷新平移比例。 ### 3.3 缩放 - 默认每档滚轮改变当前 `radius` 的 `5%`； - `zoom` 灵敏度按线性倍率调整，例如 `20` 为 `10%`，`5` 为 `2.5%..."
  },
  {
    "chunkId": "docs-digital-twin-effects-1",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "poieffect"
    ],
    "content": "特效库按五张示意图的能力组织。空间、模型和环境特效使用场景中的 `poiEffect` 组件；报警、立标、点击事件和巡检入口复用项目已有组件。库中的副标题会说明实际创建哪种组件。示意图用于说明效果意图，最终画面还受模型结构、场景灯光、相机和参数影响。"
  },
  {
    "chunkId": "docs-digital-twin-effects-2",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 设备报警参考外观",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "设备报警参考",
      "外观"
    ],
    "content": "新增设备变红／变橙、设备闪烁高亮、悬浮告警图标、地面警戒圈、弹窗／标签告警和故障指引路径六种 EFF。与既有呼吸光晕、描边、顶部灯、光柱、波纹和烟雾／火花组合成参考图中的 12 类能力；在报警管理器“参考报警样式”选取后可继续调整属性。映射和使用说明见 12 类报警外观。"
  },
  {
    "chunkId": "docs-digital-twin-effects-3",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 创建、编辑和保存",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "创建",
      "编辑和保存"
    ],
    "content": "1. 将特效库卡片拖入场景，选中生成的实体。 2. 在 Inspector 的“特效”面板中设置类型、启用状态、颜色和该效果支持的参数。建筑外观特效可绑定“环境模型”、真实模型或基础网格；逻辑文件夹不能作为绑定目标。 3. 路径和区域使用实体局部坐标，每行填写 `X, Y, Z`，单位为米。通过 Transform 控制整体位置、旋转和缩放。区域自动闭合；路径不自动闭合。 4. 编辑多行坐标、数值或标签后点击“应用区域轮廓”“应用路径”或“应用空间数据”。校验失败时保留输入草稿并显示错误，不写入场景。调整颜色等其他参数不会清除尚未应用的草稿。 5. 保存场景后，组件配置随场景保存。场景中的编辑和应用操作进入既有撤销 / 重做流程。锁定实体时，配置控件不可修改。 6. 在运行预览检查模型动画、数据交互和镜头行为。更新已发布项目时，需要重新发布场景和匹配的 Viewer 资源，已有发布包不会自动取得新的运行时代码。 原有光墙围栏保持专用面板，使用 `X, Z` 二维轮廓输入；其余新版路径和区域使用 `X, Y, Z`。不要混用两种输入格式。 ### 绑定环境模型 - 添加建筑外观特效后，在“绑定目标”中选择“环境模型”，会直接作用于当前环境 GLB 的可渲染几何。 - 也可打开“场景属性 → 环境属性..."
  },
  {
    "chunkId": "docs-domain-guides-1",
    "sourceDoc": "docs/domain-guides.md",
    "category": "twin_telemetry",
    "title": "领域专题说明（模型 / MQTT / POI）",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi"
    ],
    "content": "> 从根目录 README 迁出的参数化模型、MQTT 语义与 POI 专题说明，内容保持原样。 > 2026-10-14 夹具位置更新：下文历史记录中的 `output/playwright/{shelf,stacker,yzj}-assets` 当前对应 tests/fixtures/model-packages 下的同名目录。4 个仍在使用的 HTML 验证页也位于该目录；新运行请使用当前路径，历史测量记录保留原路径。"
  },
  {
    "chunkId": "docs-domain-guides-2",
    "sourceDoc": "docs/domain-guides.md",
    "category": "parametric",
    "title": "领域专题说明（模型 / MQTT / POI） · 仓库内参数化示例资产",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "仓库内参数化",
      "示例资产",
      ".ts",
      "modelasset.parametervalues"
    ],
    "content": "本仓库内置一套无需外部资源的参数化验收资产： - 模型包根目录：`examples/model-packages` - 示例模型包：`examples/model-packages/ParameterChainDemo` - 演示场景：`examples/scenes/parameter-chain-demo.scene.json` 最短验收流程： 1. 执行 `npm run dev:electron` 启动 Electron 编辑器。 2. 点击 Project 面板中的模型文件夹导入，选择 `F:\\3d-models\\models`；模型包会复制到当前项目 `Assets/Models`，同目录 `*.model.ts` 以及 meta 显式引用的其它 `.ts` 会随包登记为外置参数化脚本。 3. 在 Project 模型库中点击任意导入模型，选中场景实例后在 Inspector 的“模型参数”区域调整数值、字符串、颜色、布尔、枚举或贴图参数；参数会同时写入 `modelAsset.parameterValues`、运行节点 `metadata.scripts[].values` 和脚本实例属性。 2. 在 Project 面板的模型库点击 `导入模型文件夹`；首次导入会先选择项目目录，随..."
  },
  {
    "chunkId": "docs-domain-guides-3",
    "sourceDoc": "docs/domain-guides.md",
    "category": "cad_units",
    "title": "领域专题说明（模型 / MQTT / POI） · Box 纸箱米制参数化说明",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "box",
      "纸箱米制参数",
      "box.model.ts",
      "meta.json",
      "box.glb",
      "0.01"
    ],
    "content": "`F:\\3d-models\\models\\box` 已补齐 `box.model.ts` 与 `meta.json`，并同步到当前项目资产副本 `F:\\3d-models\\models\\Assets\\Models\\box`： - `box.glb` 原始坐标按厘米声明，模型内容根节点由编辑器统一乘以 `0.01` 换算到米；源单位元数据不会写入用户 `Transform.scale`。 - 编辑器原生测量会把内容根单位缩放、参数脚本几何变化和用户 `Transform.scale` 一并计入，默认在 `Model Asset` 中显示约 `X=0.18 m、Y=0.18 m、Z=0.32 m`；即使删除参数脚本，只要保留 `lengthUnit: \"centimeter\"`，基础实际尺寸仍可测量。 - Inspector 暴露 `长度 (m)`、`宽度 (m)`、`高度 (m)`，默认分别为 `0.32 m`、`0.18 m`、`0.18 m`，输入范围 `0.01–100 m`，步长 `0.01 m`。 - 轴向契约为 X=宽、Y=高、Z=长；脚本从单位换算后的缩放与归一化位置基线绝对重算，参数反复修改不会累计误差，并同步补偿 GLB 的微小底部中心偏移，使极端尺寸下模型底面仍严格锚定实体原点地..."
  },
  {
    "chunkId": "docs-editable-compositions-1",
    "sourceDoc": "docs/editable-compositions.md",
    "category": "scene_architecture",
    "title": "可编辑组合模型",
    "tags": [
      "editable",
      "compositions",
      "可编辑组合模"
    ],
    "content": "组合由至少两个导入模型或基础几何体组成。组合库保存成员结构、相对变换、参数和固定资源包，每次放入场景都会生成独立实体。"
  },
  {
    "chunkId": "docs-editable-compositions-2",
    "sourceDoc": "docs/editable-compositions.md",
    "category": "scene_architecture",
    "title": "可编辑组合模型 · 操作",
    "tags": [
      "editable",
      "compositions",
      "可编辑组合模",
      "操作"
    ],
    "content": "1. 在场景中摆好模型并多选，打开下方“组合库”，拖动工具栏中的“保存组合”按钮（带六点手柄），或从层级树拖到组合库。 2. 拖到空白区域新建组合；填写名称后保存。也可使用右键“保存为组合模型”或点击工具栏“保存组合”。 3. 从组合卡片拖回场景。单击成员默认选中整体；双击或点击 Inspector 的“编辑组合内部”调整成员，点击场景标题栏“完成编辑”或按 Esc 退出。 4. **将调整后的组合拖到已有卡片上，直接替换该卡片对应的组合。** 卡片 ID、名称及中台资源 ID 保持，内容生成新版本。 5. 整体支持移动、旋转和等比缩放；子模型可保留自己的非等比缩放。加入或移出成员沿用层级树操作，解除组合保留成员，删除组合会删除全部成员。 6. 选中一个组合，右键选择“模型阵列”，设置新增副本数量、X/Y/Z 正负方向及净间距（米）；也可按住 Shift 拖动移动坐标轴，松开后在弹框中调整并确认。间距按整个组合的实际几何跨度计算，支持负数使相邻组合重叠；每份副本的移动步长为“组合跨度 + 净间距”，步长为 0 时重合、小于 0 时向所选方向的反向排列。数量不包含原组合。 组合阵列复制当前场景中的成员布局和参数，各副本保留组合来源版本并独立编辑。内部成员自动生成新资产编号，货格编号跟随副本宿主；内部..."
  },
  {
    "chunkId": "docs-editable-compositions-3",
    "sourceDoc": "docs/editable-compositions.md",
    "category": "scene_architecture",
    "title": "可编辑组合模型 · 同步与版本",
    "tags": [
      "editable",
      "compositions",
      "可编辑组合模",
      "同步与版本",
      "composition.json",
      "preview.glb"
    ],
    "content": "本地组合位于配置工作区的 `SharedResources/Assets/Compositions/<id>/<revision>`。每个版本包含 `composition.json`、固定依赖、缩略图及可生成的静态 `preview.glb`。缩略图和 GLB 仅用于展示，可编辑定义是成员结构的依据。 本地保存成功后尝试同步中台；离线期间被替换的历史版本也会按顺序上传，避免旧场景失去资源。网络失败时保留本地版本，卡片显示失败状态，可通过“同步中台 / 重试”重试或取消同步。中台将组合保存在环境模型管理中的“可编辑组合模型”区域，支持详情、版本、成员结构、静态三维预览和组合包下载。 卡片替换采用版本基线检查；遇到其他编辑器已更新的冲突时保留本地内容，不自动覆盖远端。可将需要保留的结果另存为新组合。卡片提供恢复上一版本、导出组合包；组合库支持导入下载的组合 ZIP。 场景保存组合来源版本与完整成员状态；解除组合后，成员仍保留固定资源来源。普通模型“同步最新”不会覆盖组合中的固定副本。在新电脑打开场景时，按引用的固定组合版本恢复资源，不用库当前版本重置实例修改。SOURCE 包含可编辑定义和依赖，DIST 保留实际成员、参数和行为，移除本机组合目录。项目归档包含关联组合的历史版本，资源复用比较版本内容摘要。"
  },
  {
    "chunkId": "docs-editor-operations-1",
    "sourceDoc": "docs/editor-operations.md",
    "category": "scene_architecture",
    "title": "编辑器基础操作 · 基础操作",
    "tags": [
      "editor",
      "operations",
      "编辑器基础操",
      "基础操作",
      "editor-asset",
      ".scene.json"
    ],
    "content": "- 未保存保护：通过工具栏或首页加载场景前，以及关闭编辑器窗口/退出应用前，如有未保存修改会显示“保存并继续 / 放弃修改 / 取消”。保存失败、取消保存或确认/加载期间又产生编辑，都保留当前场景；窗口只有收到明确许可后才关闭。运行预览会先停止，再检查编辑文档。 - 场景写入：保存使用同目录临时文件，完整写入并同步后原子替换目标；相同目标路径的资源准备、迁移备份和替换串行执行。失败不先删除原场景，重复点击保存也不会并行覆盖。 - 桌面访问边界：外部大屏在受限 iframe 中运行，不能导航编辑器顶层或自行弹出桌面窗口；外部 HTTP/HTTPS 链接经确认后由系统浏览器打开。桌面 API 只接受已登记编辑器窗口的可信主页面。`editor-asset` 读取拒绝符号链接和目录联接重定向；需要使用资产的真实目录，不能用链接绕过授权范围。 - 首页进入编辑：启动后在首页点击 `新建场景` 可重置为空白场景并进入编辑器；点击 `打开场景文件` 可选择 `.scene.json`；点击 `打开项目目录` 可进入编辑器并让 Project 面板加载本地项目资源；点击最近场景会直接加载对应场景。左侧数据中台项目卡片提供 `打开`：有可用工程包时下载并加载清单指定的入口场景，没有工程包或属于旧格式时创建当前格式..."
  },
  {
    "chunkId": "docs-effect-configuration-v2-1",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定"
    ],
    "content": "本文对应当前编辑器及同版本 Viewer 的 V2 特效配置。按当前特效库登记表统计，**61 种可见独立特效中，52 种提供专用参数，共 367 个按类型登记的参数项**；这里的 367 是各类效果参数项累计数量，包含不同类型中名称相同的参数，不是单个效果需要填写的数量。统一目标绑定、数据绑定和运行诊断在这些专用参数之外提供。新增六种输送方向箭头使用独立的尺寸与外观配置面板，不计入上述 367 项登记参数。恢复库入口的输送方向箭头、移动双箭头和管线流动箭头沿用通用参数；拖入输送线属性时使用独立的表面箭头配置。 图标/图表立标、报警管理器保持原有组件配置与运行方式。特效库中的“报警脉冲光圈”“旋转警示灯”是独立视觉组件，属于本次详细配置范围，不替代报警管理器的业务规则。"
  },
  {
    "chunkId": "docs-effect-configuration-v2-2",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定 · 1. 入口与兼容行为",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "入口与兼容行"
    ],
    "content": "1. 从“特效库”添加效果，选中场景中的特效实体。 2. 在属性中点击 **“启用详细配置与数据绑定”**。 3. 根据当前类型配置“目标与锚点”、专用参数和“数据绑定”。不需要业务数据时选择“静态配置”。 4. 在运行预览中查看“运行诊断”；数据绑定可先使用“测试取数”检查当前草稿。 旧场景中没有 `configuration` 的特效不会在加载或保存时自动升级。建筑、区域、路径等效果未显式设置的新参数继续回退到原有通用配置；只启用目标或数据绑定不会强制填满专用参数默认值。部分旧版可见效果启用详细配置后使用对应的新参数实现，面板会提示这一行为，可通过撤销恢复。 “取消详细配置”移除该特效的 V2 目标、数据和专用参数配置，恢复按原有静态属性运行；它不是临时暂停按钮。要临时停用请使用特效本身的启用开关。 数字和文本专用参数在失去焦点或按 Enter 后提交。颜色、下拉和开关按面板操作提交。复杂行配置采用 **JSON 数组编辑**，需点击对应的“应用…”按钮；未应用的 JSON 文本不会进入场景保存。"
  },
  {
    "chunkId": "docs-effect-configuration-v2-3",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定 · 2. 目标来源与设备身份",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "目标来源与设",
      "备身份"
    ],
    "content": "| 目标来源 | 含义与适用方式 | | --- | --- | | 特效自身坐标 | 通过特效实体的 Transform 摆放，适用于不依附设备的区域、路径、粒子等效果。必须绑定模型的效果不提供这一选项。 | | 场景对象 | 勾选一个或多个已有模型/网格，也可加入层级面板已选模型，按场景实体 ID 关联；目标跟随保留单目标选择。 | | 模型类型（模型库模板） | 将普通模型资源拖入“特效模型模板拖放区”。所有可绑定模型的特效均可匹配场景已有实例和运行时生成实例；非镜头特效默认绑定全部同类型模型。 | | 设备身份匹配 | 按数据源、协议设备类型和资产编号筛选已有设备模型。 | | 环境模型 | 供轮廓、棱线、自发光、扫光、渐变、全息、X-Ray 和溶解生长这 8 类建筑外观效果使用。 | **类型绑定不要求编辑场景已经存在对应模型。**实例由现有模型生成器、批量模型生成路径或已有场景模型提供，跟随组件本身不创建设备。资源匹配使用中台稳定资源身份或经资源搬迁映射的本地资源引用，不根据可能重复的显示名称猜测。同一名称的两个不同资源不视为同一种模板。 完整设备身份为： ```text sourceId + deviceType + assetCode 例如：factory-a + rgv + \"0..."
  },
  {
    "chunkId": "docs-extreme-performance-implementation-1",
    "sourceDoc": "docs/extreme-performance-implementation.md",
    "category": "model_optimization",
    "title": "使用场景副本、本机回放 Broker 和正式打开/运行/漫游入口。",
    "tags": [
      "extreme",
      "performance",
      "implementation",
      "使用场景副本",
      "本机回放",
      "broker",
      "和正式打开",
      "运行",
      "漫游入口",
      "82b8c80"
    ],
    "content": "本记录对应 极致性能优化方案。设计基线为 `82b8c80`，实施日期为 2026-09-11。本文区分代码实现、隔离回归、实际场景测量和尚未完成的验收，不能将其中一类结果替代另一类。"
  },
  {
    "chunkId": "docs-extreme-performance-implementation-2",
    "sourceDoc": "docs/extreme-performance-implementation.md",
    "category": "model_optimization",
    "title": "使用场景副本、本机回放 Broker 和正式打开/运行/漫游入口。 · 实施边界",
    "tags": [
      "extreme",
      "performance",
      "implementation",
      "使用场景副本",
      "本机回放",
      "broker",
      "和正式打开",
      "运行",
      "漫游入口"
    ],
    "content": "项目与本地场景的模型同步、来源/修订校验、环境、天空盒、合批和完整首帧门控保持原流程。没有修改场景格式、模型包、参数化脚本、动画资源、Stacker/Conveyor/RGV 驱动算法、画质或分辨率。 当前源代码与旧文档关于“每次中台打开是否强制下载全部模型”的描述存在差异。本次不更改下载策略，不合并同步前后的两次独立远端确认，也不以缓存命中跳过原有强制刷新分支。"
  },
  {
    "chunkId": "docs-extreme-performance-implementation-3",
    "sourceDoc": "docs/extreme-performance-implementation.md",
    "category": "model_optimization",
    "title": "使用场景副本、本机回放 Broker 和正式打开/运行/漫游入口。 · 已落地的改动",
    "tags": [
      "extreme",
      "performance",
      "implementation",
      "使用场景副本",
      "本机回放",
      "broker",
      "和正式打开",
      "运行",
      "漫游入口",
      "editor-asset"
    ],
    "content": "| 方案项 | 改动 | 兼容与资源边界 | | --- | --- | --- | | M0 / O1 | 性能报告增加真实渲染帧间隔及 P50/P95/P99；模型脚本初始化区分排队和同步执行时间 | 逐帧采集仅在性能运行/Viewer 诊断开启；固定容量、最近一分钟；复制时排序，普通运行不增加逐帧观察器 | | M1 / O2 | `editor-asset` 使用独占 ArrayBuffer 的有界字节流，减少 Node→Web 通用适配器的额外复制 | 原有文件授权、404/403、ETag/304 和内容类型保持；长度提示只减少分配，仍以实际 EOF 结束；取消关闭对应文件句柄 | | M2 | 基础性能历史继续低频采样，材质/包围盒等详细统计按 HUD 是否展开采集 | 隐藏 HUD 不丢失基础历史；不改变渲染内容或运行帧频 | | M3 / R1 | 静态碰撞索引复用，几何内容、索引数组、世界矩阵、显隐、移除和场景代次变化可靠失效 | 不减少碰撞半径、三角预算或物理子步；几何监听共享并按引用释放，保留原有应用回调 | | M3 / R2 | 邻域先保留有序三角引用，候选未变时复用代理；仅候选变化时展开坐标 | 保留原有格子、网格、三角与预算截断顺序；相同代理数据不重复上传或计算法线..."
  },
  {
    "chunkId": "docs-features-1",
    "sourceDoc": "docs/features.md",
    "category": "scene_architecture",
    "title": "当前功能 · 当前功能",
    "tags": [
      "features",
      "当前功能",
      "zd_digital_twin_opening.html"
    ],
    "content": "- 可导入开场包：开场素材、默认参数和分镜可独立打包，导入工程并应用后才显示该包配置；未导入不生成默认参数。独立开场不接管三维相机或停止业务运行，缺失或不兼容开场可明确降级而不阻断有效三维发布。场景分别保存文案、飞线、时长与素材替换，支持固定版本、保存重开及 SOURCE/DIST；旧内置参考开场继续兼容。包格式、支持范围与操作见 开场插件包。 - 场景属性分组支持独立展开、收起：点击各大项标题切换，默认展开，可同时展开多个分组；收起时保留输入和编辑状态，只读或预览模式下仍可切换展开状态。 - 参考版开场动画：按 `zd_digital_twin_opening.html` 的画面播放“旋转地球 → 地球展开 → 全球业务 → 中国全景 → 江苏高亮 → 国内业务 → 江苏 → 无锡 → 惠山 → 已保存场景视角”，默认 9 阶段共 62 秒，开关默认关闭。各段时长可独立配置，全球/国内停留支持 0 秒；参考图 40/34 条飞线使用画面 UV，支持增删、预置与自定义。面板提供品牌公司文案、画质、界面显示、跳过、动效、呼吸和结束行为。业务场景持续运行，最后短淡出显露原相机；支持撤销、保存重开及 SOURCE/DIST，旧配置保留显式零值和历史经纬度档案。使用方法与边界见 开场动画。 - 开场科技呼..."
  },
  {
    "chunkId": "docs-geographic-opening-data-1",
    "sourceDoc": "docs/geographic-opening-data.md",
    "category": "cinematics_roam",
    "title": "地理开场动画数据来源 · 当前 HTML 参考模板（2026-09-28）",
    "tags": [
      "geographic",
      "opening",
      "data",
      "地理开场动画",
      "数据来源",
      "当前",
      "html",
      "参考模板",
      "2026",
      "reference-huishan",
      "zd_digital_twin_opening.html"
    ],
    "content": "当前 `reference-huishan` 模板使用用户提供的 `zd_digital_twin_opening.html` 内嵌的 9 张参考画面及 1 张地球纹理图。素材完整提取为 `src/runtime/opening/reference/assets/` 中的 WebP，随编辑器与 Viewer 打包；播放期间不请求在线地图服务。球面展开、镜头过渡和动态飞线绘制依据该文件模块化接入。 飞线使用原 HTML 的归一化画面坐标 `(x,y)`，左上角为 `(0,0)`，右下角为 `(1,1)`，不是经纬度。默认全球 40 条、国内 34 条，属于展示示意。图中行政注记、定位和部分公司文字已经烘焙到图片，修改文案配置不会改写图片像素。此素材来源说明不赋予参考图片原文件以外的许可，也不把下方历史开源地理数据的许可套用于参考图片。 末段淡出覆盖图层，直接显露一直运行的业务 canvas 和已保存相机，不重载或重建业务场景。惠山参考画面和真实业务模型并无测绘配准；该衔接为视觉过渡。新演示最后展示的是自建园区示意模型。"
  },
  {
    "chunkId": "docs-geographic-opening-data-2",
    "sourceDoc": "docs/geographic-opening-data.md",
    "category": "cinematics_roam",
    "title": "地理开场动画数据来源 · 历史地理模板数据",
    "tags": [
      "geographic",
      "opening",
      "data",
      "地理开场动画",
      "数据来源",
      "历史地理模板",
      "数据",
      "worldcountryboundaries.json",
      "chn-adm0-351020",
      "chn-adm1-43563684"
    ],
    "content": "以下数据保留给原地理绘制模块和既有测试；当前参考模板不使用这些边界生成底图。 `src/runtime/opening/data/` 中的 JSON 是随应用打包的展示数据，不在播放期间请求外网。数据取得日期：2026-09-27。所有边界来自下列源数据，未手绘或伪造行政区划；仅保留目标几何，原始选区坐标保留六位小数，国界与省界保留五位小数。 | 内容 | 来源及版本 | 许可 | | --- | --- | --- | | 全球大陆 | Natural Earth 110m land | Public Domain，见 Terms of Use | | 全球国界 | Natural Earth 110m admin 0 countries，177 个区域，保存于 `worldCountryBoundaries.json` | Public Domain | | 中国 | geoBoundaries CHN ADM0，`CHN-ADM0-351020`，表示年份 2019，源 geoBoundaries / Wikimedia Commons | Public Domain | | 江苏 | geoBoundaries CHN ADM1，`CHN-ADM1-43563684`，表示年份 2019，..."
  },
  {
    "chunkId": "docs-geographic-opening-data-3",
    "sourceDoc": "docs/geographic-opening-data.md",
    "category": "cinematics_roam",
    "title": "地理开场动画数据来源 · 展示边界",
    "tags": [
      "geographic",
      "opening",
      "data",
      "地理开场动画",
      "数据来源",
      "展示边界"
    ],
    "content": "- 展示的是来自开源数据的地理轮廓和示意线路，不等于实时 GIS、现行官方行政区划认证、航班数据或业务覆盖证明。源年份不同，可能存在边界差异。 - 默认飞线出发点为惠山区内示意坐标 `120.30°E, 31.68°N`，不是业务园区的测绘坐标。具体项目可修改落点及线路目的地。 - 末段通过同一 Canvas 内的覆盖场景淡出显露已就绪的业务场景。没有业务模型地理锚点、朝向及比例时，不宣称完成地理精确配准。 - 世界地图采用等距经纬展示，亚洲置于中心区域；参考图版中心经度为 `150°E`、切缝为 `30°W`，减少美洲被切开的情况。球面展开具有预期的视觉形变；不宣称等距无变形。 - 首版固定中国、江苏、无锡、惠山叙事层级；改变飞线落点不会自动替换行政区划下钻路径。 - 地图上的细密光点、局部短连线、背景网络和网格采用固定随机种子程序绘制，是装饰纹理，不代表真实城市人口、夜间灯光测量或业务覆盖。若干发光聚集区使用常见城市经纬度布局，仍为示意。 - 世界纹理与球面纹理共用同一份经纬度栅格；省级和国界线使用上述真实边界数据，不用随机线条冒充行政边界。纹理只在创建开场时生成，每帧只更新几何变形、镜头及透明度。 - 展开后的地图边缘柔和淡出，南纬 52–66°的区域逐渐淡出以避免南极在平铺视图底部形成突兀..."
  },
  {
    "chunkId": "docs-geographic-opening-1",
    "sourceDoc": "docs/geographic-opening.md",
    "category": "cinematics_roam",
    "title": "参考地理开场包",
    "tags": [
      "geographic",
      "opening",
      "参考地理开场"
    ],
    "content": "更新时间：2026-09-29。 当前参考动画以 **reference-huishan-1.1.0.dtopening** 提供。未导入、未应用时没有这套开场参数，也不会自动创建或播放内置参考动画。包格式、版本、迁移及发布降级规则见 开场动画包。"
  },
  {
    "chunkId": "docs-geographic-opening-2",
    "sourceDoc": "docs/geographic-opening.md",
    "category": "cinematics_roam",
    "title": "参考地理开场包 · 使用方式",
    "tags": [
      "geographic",
      "opening",
      "参考地理开场",
      "使用方式"
    ],
    "content": "1. 在场景属性“开场动画”中导入参考包，并点击“应用到当前场景”。 2. 配置该包声明的品牌、公司、标题、画质、显示界面和科技呼吸；通过分镜编辑各段时长和 UV 飞线。 3. “抵达说明”留空时显示公司名称；填写自定义说明会覆盖这条默认说明。 4. 点击“预览开场动画”打开独立预览层。关闭预览只移除开场，不复位或接管三维相机。 5. 按需启用“进入场景时播放”，保存后重新发布。"
  },
  {
    "chunkId": "docs-geographic-opening-3",
    "sourceDoc": "docs/geographic-opening.md",
    "category": "cinematics_roam",
    "title": "参考地理开场包 · 默认 62 秒流程",
    "tags": [
      "geographic",
      "opening",
      "参考地理开场",
      "默认",
      "62",
      "秒流程"
    ],
    "content": "| 时间 | 阶段 | 默认时长 | | --- | --- | --- | | 0–9 秒 | 旋转地球 | 9 秒 | | 9–16 秒 | 地球展开 | 7 秒 | | 16–24 秒 | 全球业务 | 8 秒 | | 24–30 秒 | 中国全景 | 6 秒 | | 30–34 秒 | 江苏高亮 | 4 秒 | | 34–42 秒 | 国内业务 | 8 秒 | | 42–48 秒 | 江苏全景 | 6 秒 | | 48–54 秒 | 无锡全景 | 6 秒 | | 54–62 秒 | 抵达惠山 | 8 秒 | 这些阶段沿用参考画面的内容和顺序。修改一段时长只改变该段持续时间，其后阶段按新时间顺延。默认公司文案为“中鼎智能(无锡)科技股份有限公司”，可在面板修改。"
  },
  {
    "chunkId": "docs-hybrid-lighting-1",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · Babylon 原生光源与阴影约束",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "原生光源与阴",
      "影约束",
      "directionallight",
      "pointlight",
      "spotlight",
      "hemisphericlight",
      "rectarealight"
    ],
    "content": "数字孪生 Editor 与 Viewer 共用 Babylon 原生照明和阴影链路。方向光、点光源、聚光灯、半球光和矩形面光分别使用 `DirectionalLight`、`PointLight`、`SpotLight`、`HemisphericLight` 和 `RectAreaLight`；环境照明使用 Babylon 原生预过滤 ENV 与材质 IBL。灯带的照明同样由原生灯光提供，自发光与 `GlowLayer` 只承担可见外观，不代替实际光源。 投影使用 `ShadowGenerator` 或 `CascadedShadowGenerator`，阴影比较、过滤、透明裁剪、点光六面和方向光级联均由 Babylon 处理。业务代码只管理光源参数、投射/接收对象与刷新时机，不自行合成阴影颜色、不复制 WebGL 深度缓冲，也不替换 Babylon 的阴影绘制函数。半球光和矩形面光保留原生能力边界，不通过虚假灯光或贴片模拟其不支持的投影。 已有离线 GI 烘焙仍作为独立资产生产流程保留，不属于运行时光源或阴影生成器；结果通过 Babylon 材质扩展叠加间接漫反射，不接管原生直接光和阴影。此约束不表示 Babylon 自带 Blender/Cycles，也不表示离线烘焙已迁移为 Babylon ..."
  },
  {
    "chunkId": "docs-hybrid-lighting-2",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · GLB 标准预览与默认环境照明",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "glb",
      "标准预览与默",
      "认环境照明"
    ],
    "content": "新建场景默认自带与 Babylon Sandbox 相同的 San Giuseppe Bridge 预过滤环境，旋转约 317.42°、强度 1；保留原有可编辑主光、补光与其它默认设置，让使用 StandardMaterial 的立方体等基础对象继续可见。显式应用“GLB 标准预览”后，才关闭额外主光、补光、阴影、间接光烘焙应用、昼夜控制和显示调色。普通模型与环境模型共用场景照明，不改 GLB 底色、金属度或粗糙度。环境模型应保持 100% 透明度做保真对照。 已有场景打开时沿用保存的照明和外观，不自动切换。需要对齐时，打开“光照与烘焙管理器”→“总览与烘焙”→“场景照明”，在“光照预设”选择“GLB 标准预览（对齐 Sandbox）”，再点击“应用配置”。该预设同时暂存照明与显示，保留天空盒显隐，一次撤销即可恢复；旧烘焙结果及其它计算参数保留，只关闭当前应用，重新启用时按输入签名检查是否过期。 “环境照明来源”可选择“场景天空盒”或“GLB 标准环境”；后者有独立旋转，并沿用“环境照明与反射强度”。缺少此字段的历史文件继续走场景天空盒。标准环境与背景资源独立，隐藏背景仍保留照明；隐藏加载失败的背景后，已就绪的标准环境可继续提供照明。重新显示同一背景时，场景属性会恢复错误提示。可在场景属性中手动重..."
  },
  {
    "chunkId": "docs-hybrid-lighting-3",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · 光照如何组成",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "光照如何组成"
    ],
    "content": "“总览与烘焙”提供显式的“暗部精度（Gamma RGBM）”选项，默认关闭。开启后需重新烘焙并保存为 `sceneSettings.lighting.version=3`；旧编辑器会在打开/保存准备时拒绝 v3，发布时也需要声明支持该编码的新版 Viewer 模板。旧场景继续保持 v2、旧 PNG 和线性 RGBM 解码，缺省不补新字段。关闭选项不会把仍引用新编码资产的 v3 文件自动降级，也不会原地重标记 PNG；编码设置与结果不同会提示重新烘焙。 Gamma RGBM 保存的是数值编码数据，不使用浏览器 sRGB 转换或预乘。设纹理样本为 `(RGB,M)`、线性动态范围为 `R`，新解码为 `(RGB*M)^2*R`；旧解码仍为 `RGB*M*R`。物理 GI 输入签名不因输出编码改变，另有独立 recipe 检查防止误用旧结果。实际画质、成本和业务案例的验收状态见 二期验收清单。 “远距离抗闪烁（有限Mip）”可显式选择最高 Mip 层级 1–4，缺省关闭；层级 1 表示保存原尺寸和缩小一次的两层。该设置同样要求 lighting v3，可与线性 RGBM 或 Gamma RGBM 搭配。每层先在线性光空间计算，再分别编码；运行时只使用已经认证的层级，WebGL2 会保留这些层级并在 co..."
  },
  {
    "chunkId": "docs-inspection-detail-1",
    "sourceDoc": "docs/inspection-detail.md",
    "category": "effects_screens",
    "title": "设备零件爆炸图与大屏联动",
    "tags": [
      "inspection",
      "detail",
      "设备零件爆炸",
      "图与大屏联动"
    ],
    "content": "现在由**数据中台大屏按钮配置爆炸图**：场景点击设备后传递设备类型，大屏按类型选择模型管理中的固定高模版本，独立 Babylon Viewer 加载该版高模及数据库中的零件规则。场景继续使用低模，新流程无需在场景中填写高模或零件 JSON。 带操作截图、可下载 meta 示例和故障排查的教程见设备零件爆炸图操作教程。"
  },
  {
    "chunkId": "docs-inspection-detail-2",
    "sourceDoc": "docs/inspection-detail.md",
    "category": "twin_telemetry",
    "title": "设备零件爆炸图与大屏联动 · 配置顺序",
    "tags": [
      "inspection",
      "detail",
      "设备零件爆炸",
      "图与大屏联动",
      "配置顺序",
      "conveyor-low-01",
      "conveyor-high-01",
      "scene",
      "conveyor",
      "inspection.parts"
    ],
    "content": "### 1. 在中台模型管理分别登记低模和高模 同一类设备登记两条模型记录，使用不同的模型编号，例如 `CONVEYOR-LOW-01` 和 `CONVEYOR-HIGH-01`： | 内容 | 场景低模 | 爆炸图高模 | | --- | --- | --- | | 模型用途 | 场景低模（`SCENE`） | 爆炸图高模（`INSPECTION`） | | 设备类型 | 实际平台类型编码，例如 `conveyor` | 与低模一致的编码 | | 模型文件 | 原有低模资源 | 自包含 GLB/glTF，保留可独立移动的分件节点 | | 完整 meta | 按原模型需要维护 | 在“版本元数据”上传或编辑完整 JSON，必须包含 `inspection.parts` | | 使用位置 | 编辑器场景 | 大屏按钮按类型引用固定版本 | “模型类型”描述资源类型，例如 `glb`；“设备类型”是中台设备类型字典的 `devType` 编码。两者不能互换，也不能用中文显示名称替代编码。类型匹配区分大小写。旧记录缺省为 `SCENE`。 高模编辑弹窗的“元数据维护方式”提供“保留现有”“上传 JSON”“编辑 JSON”。上传后可以继续编辑；点击“校验元数据”确认规则，再保存。只改 meta、模型用途..."
  },
  {
    "chunkId": "docs-inspection-detail-3",
    "sourceDoc": "docs/inspection-detail.md",
    "category": "cad_units",
    "title": "设备零件爆炸图与大屏联动 · 高模 meta 示例与制作要求",
    "tags": [
      "inspection",
      "detail",
      "设备零件爆炸",
      "图与大屏联动",
      "高模",
      "meta",
      "示例与制作要",
      ".bin",
      "lengthunit",
      "distancemeters",
      "partkey",
      "nodepath"
    ],
    "content": "高模必须具有实际零件/装配节点。整体单网格不能自动恢复内部零件；增加面数或贴图清晰度不能补齐结构。GLB/glTF 的缓冲区和纹理必须内嵌，外部 `.bin`、图片或 URL 会被拒绝。 以下示例中的节点路径必须改为真实模型路径，其他已有 meta 字段应一并保留。完整 JSON 存入数据库，并生成同内容的 meta 文件以保持旧资源消费兼容。 ```json { \"lengthUnit\": \"meter\", \"inspection\": { \"schemaVersion\": 1, \"parts\": [ { \"partKey\": \"assembly.base\", - `lengthUnit` 位于 meta 顶层，支持 `meter/m`、`centimeter/cm`、`millimeter/mm`；普通模型缺省为米。`distanceMeters` 始终是米，不随源文件单位变化。 - `partKey` 是稳定业务装配位标识，`nodePath` 是当前版本的节点定位路径；两者各自在清单内唯一。路径 `.` 表示加载根，其余路径不包含加载根，按 `/` 逐级连接，同级节点名称须唯一。不允许空段、`.`/`..` 段、逗号、分号和换行。 - `axis` 是有限非零的世界方向，`distanceM..."
  },
  {
    "chunkId": "docs-lift-motion-arrows-1",
    "sourceDoc": "docs/lift-motion-arrows.md",
    "category": "effects_screens",
    "title": "提升机与换层提升机运动箭头",
    "tags": [
      "lift",
      "motion",
      "arrows",
      "提升机与换层",
      "提升机运动箭"
    ],
    "content": "更新时间：2026-10-20。 在模型的“数据驱动”面板中打开“提升机运动箭头”或“换层提升机运动箭头”，勾选“启用运动箭头”。提升机提供升降、前工位、后工位三路；换层提升机仅提供升降。旧场景默认关闭，与已有堆垛机、RGV 箭头保持一致。"
  },
  {
    "chunkId": "docs-lift-motion-arrows-2",
    "sourceDoc": "docs/lift-motion-arrows.md",
    "category": "effects_screens",
    "title": "提升机与换层提升机运动箭头 · 显示与配置",
    "tags": [
      "lift",
      "motion",
      "arrows",
      "提升机与换层",
      "提升机运动箭",
      "显示与配置",
      "fixednodes",
      "cargo.nodes"
    ],
    "content": "十种箭头样式与现有输送线、堆垛机、RGV 共用，支持从特效库拖入样式，调整颜色、透明度、发光、流动速度和呼吸效果。默认青蓝色移动双箭头、关闭呼吸。流动速度为零时图案停止流动，设备停止后仍会淡出。 | 通道 | 位置 | 运行依据 | | --- | --- | --- | | 升降 | 固定立柱侧面、完整高度，按实时载货台高度留出缺口 | 驱动执行后的连续升降位移 | | 前工位 | 对应前台面，随载货台升降 | 真实取货、台内移行或离台承接的实际位移 | | 后工位 | 对应后台面，随载货台升降 | 真实取货、台内移行或离台承接的实际位移 | 升降优先识别模型声明的固定立柱或 `fixedNodes` 中的竖直细长部件；无固定声明时识别明确的立柱名称。不能识别时，在“升降挂点与范围 → 升降部件”填写实际固定柱的节点名或唯一尾部路径。指定运动载货台作为升降挂点会给出诊断并隐藏。升降长度、纵向及横向中心自动匹配固定立柱，可调宽度、离面距离及方向反转。 工位优先使用 `dataDriven.cargo.frontNodes/backNodes`；只有共享 `cargo.nodes` 的提升机则沿实际输送轴划分前后两半。实际轴继承原驱动的模型声明或来料/送料绑定推断，箭头不额外寻址或修改设备状态。工位..."
  },
  {
    "chunkId": "docs-lift-motion-arrows-3",
    "sourceDoc": "docs/lift-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "提升机与换层提升机运动箭头 · 运行与发布",
    "tags": [
      "lift",
      "motion",
      "arrows",
      "提升机与换层",
      "提升机运动箭",
      "运行与发布"
    ],
    "content": "正常停止后沿用 120 ms 淡出；故障、`work_state=10` 急停、数据过期、绑定冲突、模型隐藏或缺少本帧有效运动结果时立即隐藏。初始化定位、换层提升机初层吸附、取货完成补齐及约束纠偏不作为连续运行。 “正向 / 反向 / 停止 / 结束预览”只预览箭头。切换模型、场景或运行模式后清除，不保存预览状态。`telemetryBinding.liftMotionArrows` 保存配置，支持撤销重做、复制、保存重开；SOURCE 和 DIST 保留同一配置，发布 Viewer 使用相同驱动与渲染路径。启用该功能后需要重新构建并重新发布，已部署包不会自动更新。"
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-1",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "parametric",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库",
    "tags": [
      "locator",
      "fetch",
      "drive",
      "refactor",
      "定位线框",
      "数据驱动重构",
      "方案",
      "绑定方向反转",
      "生成器回归纯"
    ],
    "content": "> 状态：方案待评审 > 日期：2026-07-27 > 影响范围：编辑器（store / Inspector / 序列化 / 迁移）、运行时（SceneRuntime / ModelGeneratorFetchRuntime）、场景版本 v2 → v3 > 前置文档：`docs/model-generator-device-binding-refactor.md`（MQTT 侧绑定方向已反转，Fetch 侧当时明确\"保持现状\"，本方案完成统一） ---"
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-2",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "parametric",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 1. 背景与目标",
    "tags": [
      "locator",
      "fetch",
      "drive",
      "refactor",
      "定位线框",
      "数据驱动重构",
      "方案",
      "绑定方向反转",
      "生成器回归纯",
      "assetid"
    ],
    "content": "### 1.1 现状问题 1. **fetch 触发与绑定方向挂在模型生成器上**：生成器持有 `fetchBindings[]`（资产编号指向定位线框 `assetId`），关系方向是\"生成器 → 定位线框\"。这与 MQTT 模式已确立的\"设备 → 生成器\"（`telemetryBinding.cargoGeneratorId`）方向相反，同一场景内两种数据源出现两套绑定语义。 2. **生成器持有 `dataSource: 'mqtt' | 'fetch'`**：数据源的区分只应影响**生成规则的数据解释**（MQTT 快照字段 vs fetch record 的 containerType），不该决定生成器的绑定关系与触发职责。生成器因此混杂了\"模板库\"与\"fetch 调度器\"两个角色。 3. **生成器唯一性解绑后语义更不合理**：多实例生成器各自持有一份\"渲染目标列表\"（fetchBindings），同一批 fetch 数据被复制渲染到所有绑定线框。渲染目标选择是**调用方**的职责，不是模板库的职责。 4. **fetch 不区分排号**：当前所有 records 渲染到所有绑定线框（`ModelGeneratorFetchRuntime.ts:111-122` 的 per-bindi..."
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-3",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "parametric",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 2. 现状架构（关键代码索引）",
    "tags": [
      "locator",
      "fetch",
      "drive",
      "refactor",
      "定位线框",
      "数据驱动重构",
      "方案",
      "绑定方向反转",
      "生成器回归纯",
      "modelgeneratorfetchbinding",
      "modelgeneratordatasource",
      "modelgeneratorcomponent"
    ],
    "content": "### 2.1 数据模型 | 位置 | 代码 | 说明 | | --- | --- | --- | | `src/editor/model/components.ts:153-169` | `ModelGeneratorFetchBinding` / `ModelGeneratorDataSource` / `ModelGeneratorComponent` | 生成器持有 `fetchBindings`（id + assetCode → 定位线框 assetId）与 `dataSource` | | `src/editor/model/components.ts:21-34` | `LocatorComponent` | 已有 `assetId` / `rowNumber`（排号）/ `startColumn`（起始列）/ `deviceAssetCode` 等 | | `src/editor/model/SceneDocument.ts:86-94` | `FetchConfig` | 全局 `{ url, apiKey }` | | `src/editor/model/modelGenerator.ts:192-200, 290-318` | `createDefaultModelGener..."
  },
  {
    "chunkId": "docs-manual-roam-assets-1",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "eq_people_rigged_v2.glb",
      "locomotion-v2.glb"
    ],
    "content": "当前默认使用 v2：`EQ_People_rigged_v2.glb` 与 `locomotion-v2.glb`。原始人物、v1 人物与动作包保留，已有 v1 自定义人物继续匹配 v1 动作，新默认人物和 v2 人物使用 v2 动作。"
  },
  {
    "chunkId": "docs-manual-roam-assets-2",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · 动作衔接与替换预览",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "动作衔接与替",
      "换预览"
    ],
    "content": "- 走跑权重按碰撞后的实际速度连续变化；切换时共享同一支撑相位，并按**当前混合权重**对应的标定步长推进步频，不提前跳到目标动作的步频。停止后不继续推进步态相位；碰撞体仍由原有输入和碰撞控制，不额外添加滑行惯性。 - 普通人物自动适配失败时，自带动作使用独立的加权播放器，地面动作在 0.18 秒内过渡，空中状态在 0.10 秒内过渡。识别 `Idle/Stand`、`Walk/Move`、`Run/Sprint/Jog`、`Jump/Fall/Land`、`Fly/Hover` 及常见中文名称；有 Back/Left/Right 的走跑片段按实际方向选择。缺跑步可沿用步行动作，缺空中动作可回退待机，不再随机播放第一个动画。未识别或缺少基础动作会明确提示。 - 自带走跑片段应为 **in-place（无水平根位移）**，并以同一支撑脚相位制作；其步速以场景配置为参考。任意外部片段没有共享动作包的步长、脚部接触标定，不能保证精确锁脚，也不支持任意骨架间直接复用动画。 - 上传、从项目列表选择和切回默认人物均先进入预览，点击“应用此人物”才更新场景；关闭预览不替换原人物。新增后退、左右移动和“走跑停衔接”（走→跑→走→停）按钮。点击其他动作、手动操作或关闭窗口会取消自动演示。 - 默认 v2 人物仍随..."
  },
  {
    "chunkId": "docs-manual-roam-assets-3",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · 普通蒙皮人物自动适配",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "普通蒙皮人物",
      "自动适配",
      "def-",
      "extras.manualroamhumanoid"
    ],
    "content": "选中“手动漫游初始位置”，在“漫游人物模型”上传自包含 GLB。上传后打开“人物动作预览”，可直接查看站立、行走、跑步、跳跃、飞行和右键转身；点击“应用此人物”才修改场景，关闭预览保留原人物。已有项目人物可通过“预览人物动作”检查。预览使用正式漫游控制器，关闭时释放独立场景、动画、骨架和输入监听。 没有专用 profile 的人物，只要包含同一有效骨架、完整的 22 个可识别人形关节和有效蒙皮，就会尝试自动适配 v2 共享动作。支持 Mixamo 前缀、UE 常用骨名和 Blender 常用 `DEF-` / 左右后缀；允许语义关节之间存在静态辅助节点。用户无需改名、填写 reference pose 或自带动画。自动校准支持 Y 向上的 T/A 站姿、可识别的脚前向及均匀骨骼缩放；最多保留 8 个骨骼影响，不删除额外骨骼、裁剪权重或更改原 inverse bind。未知命名、缺关节、重复/歧义映射、不完整蒙皮和多个独立骨架不能自动适配。 导入器只在项目副本根节点的 `extras.manualRoamHumanoid` 保存语义节点索引、适配版本和源文件 SHA-256，原始文件不改写，BIN 与其它 chunk 原字节保留。该数据是识别缓存，不是“动作效果已合格”的标记；运行时仍核对实际骨架和..."
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-1",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转",
    "tags": [
      "model",
      "generator",
      "device",
      "binding",
      "refactor",
      "模型生成器重",
      "构方案",
      "多实例",
      "设备绑定",
      "前置设备驱动",
      "货箱流转"
    ],
    "content": "> 状态：方案待评审 > 日期：2026-07-22 > 影响范围：编辑器（store / Inspector / 序列化）、运行时（SceneRuntime / warehouse）、示例场景与文档 ---"
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-2",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 1. 背景与目标",
    "tags": [
      "model",
      "generator",
      "device",
      "binding",
      "refactor",
      "模型生成器重",
      "构方案",
      "多实例",
      "设备绑定",
      "前置设备驱动",
      "货箱流转",
      "entityids"
    ],
    "content": "### 1.1 现状问题 当前实现存在三个互相耦合的限制： 1. **模型生成器全局唯一**：编辑器强制场景中只能存在一个模型生成器实体；即使绕过编辑器，运行时也只取 `entityIds` 顺序里的第一个生效。 2. **生成器主动绑定设备**：MQTT 模式下由生成器持有 `bindings[]`（sourceId + deviceType + assetCode）去匹配场景中的设备模型，关系方向是\"生成器 → 设备\"。 3. **跨设备货箱流转依赖中央协调器**：必须显式勾选\"启用同一货物跨设备接力\"（`warehouseFlow`），并硬编码\"入库输送机 → 堆垛机 → 出库输送机\"三设备链路，由 `WarehouseFlowCoordinator` 状态机驱动。链路形状固定，无法表达任意拓扑（多入库口、多堆垛机、分流/合流）。 ### 1.2 重构目标 | # | 目标 | 说明 | | --- | --- | --- | | G1 | 放开模型生成器数量限制 | 编辑器、复制/粘贴/阵列、运行时全部支持多实例 | | G2 | 反转绑定方向 | 设备（带遥测绑定的模型实体）声明\"我使用哪个模型生成器\"，生成器退化为纯模板库（rules + defaultTarget） | | G3 |..."
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-3",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 2. 现状架构（关键代码索引）",
    "tags": [
      "model",
      "generator",
      "device",
      "binding",
      "refactor",
      "模型生成器重",
      "构方案",
      "多实例",
      "设备绑定",
      "前置设备驱动",
      "货箱流转",
      "modelgeneratorcomponent"
    ],
    "content": "### 2.1 模型生成器唯一性限制 | 位置 | 代码 | 说明 | | --- | --- | --- | | `src/editor/model/components.ts:128-162` | `ModelGeneratorComponent` | 组件定义：`defaultTarget` / `rules` / `bindings` / `fetchBindings` / `warehouseFlow` / `dataSource` | | `src/editor/model/SceneDocument.ts:550-570` | `createModelGeneratorEntity()` | 实体工厂 | | `src/editor/store/editorStore.ts:932-940` | `findExistingModelGeneratorEntity()` | 查找已存在的生成器 | | `src/editor/store/editorStore.ts:951-976` | `filterDuplicatedModelGenerators()` | 复制/粘贴/阵列时过滤多余生成器 | | `src/editor/store/editorStore.ts:1597-162..."
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-1",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "cad_units",
    "title": "MQTT 数据驱动指南",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "stacker",
      "conveyor",
      "shuttle",
      "rgv",
      "rgv_nl",
      "lift"
    ],
    "content": "本文说明 Babylon Electron Unity-like Editor 的 MQTT 数据驱动机制：现场设备遥测经统一快照进入运行时，由按设备类型注册的专用驱动（当前内置 `stacker`、`conveyor`、`shuttle`、`rgv`、`rgv_nl`、`lift`）转换为编辑器运行时的只读可视化运动，帮助联调人员确认模型、资产编号、字段映射和驱动行为是否正确。"
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-2",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "twin_telemetry",
    "title": "MQTT 数据驱动指南 · 边界",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "边界",
      ".scene.json",
      "sourceid",
      "devicetype",
      "assetcode",
      "modelasset.assetcode",
      "telemetrybinding"
    ],
    "content": "- 只读可视化：MQTT 数据只进入运行时内存快照，不写入 `.scene.json`，不进入撤销/重做历史，也不回写 PLC、WMS、WCS 或 broker。 - 绑定优先安全：运行时必须同时匹配 `sourceId`、`deviceType` 和 `assetCode`；匹配失败时宁可不驱动模型，也不按名称、Hierarchy 文本或脚本文件名猜测绑定。 - 模型实例隔离：每个导入模型实例使用 `modelAsset.assetCode` 作为现场资产编号，复制、粘贴和阵列后的实例应使用独立编号。 - 编辑/运行分离：Inspector 中的 `telemetryBinding` 是场景配置；MQTT 最新帧、stale 状态、fault 状态和冲突提示属于运行时状态。 - 无收益或控制承诺：该框架只展示现场状态，不承担设备控制、调度优化或业务决策。"
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-3",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "twin_telemetry",
    "title": "MQTT 数据驱动指南 · 编辑器 MQTT 运行预览",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "编辑器",
      "运行预览"
    ],
    "content": "- 保存或启用 MQTT 配置只更新场景配置，不会自动连接 broker，也不会自动启动本地模拟。 - Toolbar “运行/停止”是唯一运行入口；点击“运行”并通过预检后，才会连接 broker 或启动本地模拟。无效配置会打开 MQTT 配置弹窗，要求先修正地址、topic 或模拟参数。 - 连接状态 badge 显示 disabled、simulating、connecting、connected、disconnected 或 error；断线或错误不会自动退出运行态，用户可修正网络或配置后重连。 - 运行态仍允许相机浏览、Scene 选择、Hierarchy 搜索/展开、网格开关、运行时诊断和 Console 查看。 - 运行态禁止 Gizmo、Inspector 修改、Hierarchy 变更、资源创建/导入、保存加载、undo/redo 和 MQTT 配置，避免把预览状态混入编辑历史。 - 点击“停止”会断开本次 transport，清理遥测快照、诊断状态、运行时货物和本次遥测触发的动画，并恢复节点 Transform、Quaternion、enabled、骨骼以及 Stacker/Conveyor 运行态状态。 - 停止恢复只作用于 Babylon 运行时，不回写 SceneDocu..."
  },
  {
    "chunkId": "docs-mqtt-snapshot-to-cargo-render-pipeline-1",
    "sourceDoc": "docs/mqtt-snapshot-to-cargo-render-pipeline.md",
    "category": "twin_telemetry",
    "title": "MQTT 快照 → 设备驱动 → 货箱渲染 全链路",
    "tags": [
      "mqtt",
      "snapshot",
      "to",
      "cargo",
      "render",
      "pipeline",
      "快照",
      "设备驱动",
      "货箱渲染",
      "全链路"
    ],
    "content": "> 阅读目标：10 分钟看懂「用户点运行到画面动起来」的完整链路。 > 引用约定：只写文件与方法名，不写行号（行号随合并漂移）。"
  },
  {
    "chunkId": "docs-mqtt-snapshot-to-cargo-render-pipeline-2",
    "sourceDoc": "docs/mqtt-snapshot-to-cargo-render-pipeline.md",
    "category": "twin_telemetry",
    "title": "MQTT 快照 → 设备驱动 → 货箱渲染 全链路 · 一、全景图",
    "tags": [
      "mqtt",
      "snapshot",
      "to",
      "cargo",
      "render",
      "pipeline",
      "快照",
      "设备驱动",
      "货箱渲染",
      "全链路",
      "全景图"
    ],
    "content": "``` ┌────────────────────────────── 用户操作（编辑态） ──────────────────────────────┐ │ 导入模型包 → 拖入场景 → Inspector 配遥测绑定 → Inspector 配货箱生成器 → 点运行 │ └──────────────────────────────────────────┬───────────────────────────────────┘ ▼ startRuntimePreview() 预检通过 editorStore.runtimeMode = 'preview' ▼ SceneViewPanel effect 侦听 gizmo 脱手 → runtime.sync(冻结文档) → beginTelemetryPreview() → client.updateConfig()"
  },
  {
    "chunkId": "docs-mqtt-snapshot-to-cargo-render-pipeline-3",
    "sourceDoc": "docs/mqtt-snapshot-to-cargo-render-pipeline.md",
    "category": "twin_telemetry",
    "title": "MQTT 快照 → 设备驱动 → 货箱渲染 全链路 · 二、用户操作行为全流程",
    "tags": [
      "mqtt",
      "snapshot",
      "to",
      "cargo",
      "render",
      "pipeline",
      "快照",
      "设备驱动",
      "货箱渲染",
      "全链路",
      "用户操作行为",
      "modelasset"
    ],
    "content": "| # | 用户操作 | 系统行为 | 关键代码 | |---|---|---|---| | 1 | 资源库导入模型包 | Electron IPC 扫描包目录（glb/gltf + meta.json + 可选 .model.ts + textures）→ 复制到 `Assets/Models` → 写 asset-index | `electron/ipc/modelPackageScanner.ts` | | 2 | 拖入/点击创建实体 | 创建 `modelAsset` 组件实体 → SceneRuntime 异步加载 GLB → 单位换算到米 → 启动 .model.ts 脚本 | `SceneRuntime` / `ExternalModelScriptRuntime` | | 3 | Inspector 配遥测绑定 | 填 `sourceId`/`assetCode 覆盖`（MQTT topic 身份；deviceType 由模型包 dataDriven 声明，只读展示），可选 `cargoGeneratorId`（货箱模板来源） | `TelemetryBindingInspector.tsx` | | 4 | Inspector 配货箱生成器 | 生成器实体是纯模板库：`rule..."
  },
  {
    "chunkId": "docs-opening-packages-1",
    "sourceDoc": "docs/opening-packages.md",
    "category": "cinematics_roam",
    "title": "可导入开场动画包",
    "tags": [
      "opening",
      "packages",
      "可导入开场动",
      "画包"
    ],
    "content": "开场包保存可复用的素材、分镜和默认参数；每个场景保存固定版本与自己的完整参数副本。修改某个场景不会改写包默认值，也不会影响使用同一包的其他场景。未导入并应用包时，不显示包参数，也不在场景文件中补出内置参考配置。"
  },
  {
    "chunkId": "docs-opening-packages-2",
    "sourceDoc": "docs/opening-packages.md",
    "category": "cinematics_roam",
    "title": "可导入开场动画包 · 使用流程",
    "tags": [
      "opening",
      "packages",
      "可导入开场动",
      "画包",
      "使用流程",
      ".dtopening"
    ],
    "content": "1. 在场景属性的“开场动画”中导入 `.dtopening` / ZIP 包。导入只进入当前工程资源库，不替换当前场景。 2. 选择包并应用到当前场景。设置“进入场景时播放”，编辑文案、素材、分镜与飞线。 3. 飞线采用底图 UV 坐标，左上角为 `(0,0)`，右下角为 `(1,1)`。通过画面拾点、拖动端点或数值输入调整；换图后需要重新检查点位。 4. 通过独立预览层检查画面，再保存场景。预览不会读取、复位或接管业务相机，也不会停止巡检、漫游、历史回放或数据驱动。 5. 发布会携带固定包和场景参数。既有发布版不随本地修改更新，需要重新发布。 包未应用时只展示资源库；只有固定版本已经导入且定义快照一致时，才显示它的配置。缺失、损坏或定义不符时保留原配置并提示重新导入，不显示可正常编辑的假参数。应用另一包使用另一包的默认值，不混用字段；解除绑定和包切换支持撤销。 进入场景时播放、允许跳过和动效偏好属于当前场景的通用播放策略，切换包时保留；包内文案、分镜、飞线与素材使用所选包的配置。“恢复包默认参数”恢复普通参数，重新应用包可重置完整包实例。 旧内置开场保留原始数据，但不再隐式播放或展示硬编码参数。导入 `reference-huishan-1.1.0.dtopening` 后，选择“迁移旧配置到..."
  },
  {
    "chunkId": "docs-opening-packages-3",
    "sourceDoc": "docs/opening-packages.md",
    "category": "cinematics_roam",
    "title": "可导入开场动画包 · 格式与边界",
    "tags": [
      "opening",
      "packages",
      "可导入开场动",
      "画包",
      "格式与边界",
      ".dtopening",
      "manifest.json",
      "version",
      "name",
      "renderer",
      "assets"
    ],
    "content": "`.dtopening` 是 ZIP 容器，以下文件放在根目录： ```text manifest.json config.schema.json ui.schema.json defaults.json timeline.json assets/ ``` `manifest.json` 声明 `formatVersion: 1`、`runtimeApiVersion: 1`、`id`、`version`、`name`、`renderer`、`assets` 和可选 `previewAssetId`。版本使用三段格式，例如 `1.0.0`。每个素材声明稳定 `id`、相对 `path`、`type`、字节 `size` 和 `sha256`。封面也通过素材清单引用。 支持的渲染器： - `reference-huishan`：保留原地球展开和九阶段参考效果，使用包内 `asset-1` 至 `asset-10`。可选图片素材 `brand-logo` 用于替换左上角图标，未提供时保留原图标；可在“场景独立素材”中替换该图片。顶部不再显示固定英文副标题；品牌名称留空时仅保留标志，公司名称和抵达说明保持独立。阶段顺序固定；全球和国内业务停留可以为零，其余阶段至少 0.1 秒。参考底图中原有的烘焙文字仍..."
  },
  {
    "chunkId": "docs-optimization-s1-validation-1",
    "sourceDoc": "docs/optimization-s1-validation.md",
    "category": "model_optimization",
    "title": "S1 工程治理实施与验收记录",
    "tags": [
      "optimization",
      "s1",
      "validation",
      "工程治理实施",
      "与验收记录",
      "0.3.42"
    ],
    "content": "日期：2026-10-14（Asia/Taipei）。基线：`master / 830f788`，项目 `0.3.42`。 **当前状态：本地修复与验收完成；S1 的远端 CI 仍待验证。** 远端 CI 尚未触发，未提交、未推送。下文保留首轮失败记录，并追加本轮根因和回归证据。"
  },
  {
    "chunkId": "docs-optimization-s1-validation-2",
    "sourceDoc": "docs/optimization-s1-validation.md",
    "category": "model_optimization",
    "title": "S1 工程治理实施与验收记录 · 首轮 S1 的范围与保留结果（历史记录）",
    "tags": [
      "optimization",
      "s1",
      "validation",
      "工程治理实施",
      "与验收记录",
      "首轮",
      "的范围与保留",
      "node_modules"
    ],
    "content": "- 原有 1223 项暂存删除和 6 项暂存重命名保持；Git index 字节哈希与执行前一致。 - 原有 `src/`、`electron/`、`tests/` 共 1086 个文件与执行前哈希一致。本次只新增测试夹具和清单工具，未修改应用行为或旧测试断言。 - 没有执行 Git 对象清理、历史改写、全仓格式化、提交或推送。S2 的 bundle 分析接入和性能优化没有启动。 - 所有安装、类型检查、lint、单元组和定向构建/smoke 均在独立工作区快照运行，未重装原工作区的 `node_modules`。"
  },
  {
    "chunkId": "docs-optimization-s1-validation-3",
    "sourceDoc": "docs/optimization-s1-validation.md",
    "category": "model_optimization",
    "title": "S1 工程治理实施与验收记录 · 首轮已完成改动（继续保留）",
    "tags": [
      "optimization",
      "s1",
      "validation",
      "工程治理实施",
      "与验收记录",
      "首轮已完成改",
      "继续保留",
      "format"
    ],
    "content": "| 工作项 | 结果 | |---|---| | 在用夹具保留 | 从原 `output/playwright/` 原样复制 16 个文件、13,964,867 字节至 `tests/fixtures/model-packages/`；原文件保留，暂存删除未撤回 | | 夹具引用 | 4 个现有脚本仅调整 11 处输入/复制路径；未改业务断言。生产视觉构建输出仍为 `output/playwright/yzj-production-dist` | | 文档迁移 | 修正迁移后性能方案的相对链接；原 README 的 671 个非空行和 29 个二级章节在拆分文档中无遗漏；补充夹具当前位置 | | 配置格式化范围 | `format` / `format:check` 仅针对 package.json、ESLint、Prettier、CI 四份配置 | | Node 要求 | package.json、锁文件根项和 README 对齐为 `^22.13.0 || >=24.0.0`，与已引入的 ESLint 10 要求兼容；未升级依赖版本 | | CI 配置 | 保留 Linux 静态检查、Windows 单元组；增加明确格式范围检查、测试清单漂移检查与只读 contents 权限 | | 测试清单..."
  },
  {
    "chunkId": "docs-optimization-stages-validation-1",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "model_optimization",
    "title": "后续优化阶段实施与验收记录",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记"
    ],
    "content": "日期：2026-10-14。工作区基线为 master / 830f788，保留 S1 的全部未提交改动。用户授权按顺序执行 S2、S3、S4、S5 和 T；不提交、不推送，不触发线上发布或 Git 历史维护。"
  },
  {
    "chunkId": "docs-optimization-stages-validation-2",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "model_optimization",
    "title": "后续优化阶段实施与验收记录 · 当前检查点",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记",
      "当前检查点"
    ],
    "content": "| 阶段 | 当前状态 | 证据与边界 | |---|---|---| | S1 | 本地完成，远端 CI 待验证 | 631 项单元和完整容量聚合通过，详见 S1 记录 | | S2 | 已完成（本地基线） | 两入口报告、Editor 3冷/10暖/9窗口、Viewer 3冷/10暖/6窗口及iframe通过，输入与画布条件固定 | | S3 | 已完成（本地） | 开发路径、缺失产物自愈和编译去重已验证；deep import实测不采纳 | | S4 | 已完成（测量与决策） | 三状态真实profile通过；无满足兼容/收益条件的局部候选，保留原运行时 | | S5 | 已完成（本地） | 纯表达式职责提取；23项窄组、SOURCE/DIST与最终Editor/Viewer回归；无新增状态/循环依赖；最终9窗口通过既定保护门槛 | | T | 已完成（本地门禁） | 70旧细分入口0遗漏；core/integration/smoke、局部覆盖率及渐进类型规则；默认组不是全仓；284未确认候选仍显式保留，远端CI未跑 |"
  },
  {
    "chunkId": "docs-optimization-stages-validation-3",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "model_optimization",
    "title": "后续优化阶段实施与验收记录 · S2：分析和真实基线",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记",
      "s2",
      "分析和真实基"
    ],
    "content": "新增 scripts/build-analysis.mjs、scripts/build-analysis-plugin.ts，分别为 Editor 和 Viewer 生成模块 treemap、最终文件体积/gzip、静态初始 JS 闭包、动态 chunk 与构建子阶段记录。普通构建不启用报告 hooks，分析报告位于产物目录之外；测试 2/2 通过。 构建基线：output/bundle-analysis/2026-10-14T09-54-46-379Z/。 | 指标 | Editor | Viewer | |---|---:|---:| | JS 原始字节 | 14,134,140 | 13,295,192 | | JS gzip 字节 | 3,580,686 | 3,358,414 | | 静态首批 JS 原始字节 | 10,576,550 | 9,737,602 | | 静态首批 JS gzip 字节 | 2,582,672 | 2,360,413 | | 分析构建进程耗时 | 8.072 s | 8.156 s | 耗时包含分析和压缩计算，不能当成正常构建性能；首批指标不包含 CSS、图像、模型和运行时请求。Viewer 能力清单的 119 个签名文件及 10 个开场素材已核对 size/..."
  },
  {
    "chunkId": "docs-painting-line-generator-design-1",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案"
    ],
    "content": "> 状态：业务图与后台解析已实施；真实线体加载及主路线运动学验收仍阻塞<br> > 设计日期：2026-12-04<br> > 实施日期：2026-12-07<br> > 最近更新：2026-12-23（新增涂装线提升机 lift_tz 断口转运与地面装卸循环）<br> > 目标小车：`SharedResources/Assets/Models/Model-2126240832634290178-涂装线小车/ZYF_EQ_TZXC.glb`<br> > 目标线体：`SharedResources/Assets/Models/Model-2129821371589033986-涂装线线体/ZYF_EQ_TZJFX_optimized.glb`"
  },
  {
    "chunkId": "docs-painting-line-generator-design-2",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 1. 设计结论",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "设计结论",
      "paintinglinemap",
      "painting-line-generator",
      "components.paintinglinegenerator"
    ],
    "content": "新增一个名为 **“涂装线产生器”** 的 POI 组件，由该组件统一负责： - 创建和展示内置行走路线，或引用场景中涂装线线体提供的下层主路线； - 接收并绑定用户拖入的“涂装线小车”模型； - 保存路线、播放方式和初始行程等配置； - 在运行预览和 Viewer 中推进小车行程； - 建立小车内部装配枢轴； - 求解 4 个轮组、2 根次级梁和 Base 的被动铰接位姿； - 为外部累计行程和停止器 MQTT 提供独立驱动入口； - 在停止器模式下按小车编号创建、调度并释放多辆独立运行实例。 **职责边界**：线体 `paintingLineMap` 负责全部业务段、ST/DC 位置、长点和分支几何；涂装线产生器负责消费停止器数据、车辆生命周期、队列、选路、间距和逐帧运动。编辑态 ST/DC 标记只是业务图的可视化，不各自建立 MQTT 连接，小车模型本身也不订阅 MQTT。普通刚性货物沿输送线直线移动的逻辑不适用于本组件。 稳定类型 ID 使用 `painting-line-generator`，场景数据挂在独立的 `components.paintingLineGenerator` 下，与 AGV 产生器一样通过专用 Store 和 Inspector 创建、编辑；不属于 EFF 特效类型..."
  },
  {
    "chunkId": "docs-painting-line-generator-design-3",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 2. 已确认的模型结构",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "已确认的模型",
      "结构",
      "rail_01_m_primitive1",
      "rail_xx_m"
    ],
    "content": "GLB 当前有 8 个节点、7 个网格，没有骨骼和动画。实际节点层级为： ```text ZYF_EQ_TZXC ├─ Base ├─ Rail_01_M ├─ Rail_01_R ├─ Rail_02_M ├─ Rail_02_R ├─ Rail_03_M 各网格职责： | 节点 | primitive0 | primitive1 | primitive2 | | --- | --- | --- | --- | | Base | 主横梁 | 吊杆、吊钩和连接件 | — | | Rail_XX_M | 轮组承载板 | 黑色轮组 | 竖向连接轴 | | Rail_XX_R | 次级横梁 | 竖向连接轴 | — | `Rail_01_M_primitive1` 等名称是 Babylon 拆分多材质网格后形成的渲染节点，不是独立机械枢轴。运行时动画必须作用于完整的 `Rail_XX_M`，primitive1 只用于标定轮组参考点。 目标机械关系为： ```text Base ┌──────┴──────┐ Rail_01_R Rail_02_R ┌───┴───┐ ┌───┴───┐ Rail_01_M Rail_02_M Rail_03_M Rail_04_M ``` ### 2.1 初始标定值 以..."
  },
  {
    "chunkId": "docs-parametric-authoring-workbench-1",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台"
    ],
    "content": "工作台已接入编辑器首页，入口为 **参数化工作台**。它使用独立的 Babylon 场景、工程状态和撤销历史，不修改原编辑器场景，也不覆盖导入的 GLB、元数据和脚本。"
  },
  {
    "chunkId": "docs-parametric-authoring-workbench-2",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台 · 启动",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台",
      "启动",
      "127.0.0.1",
      "authoring_app_root",
      "authoring_model_root",
      "authoring_port"
    ],
    "content": "### 当前模型工作目录 在 `E:\\公司文件\\数字孪生\\模型文件` 双击 `打开参数化工作台.cmd`。它复用已运行的工作台；否则启动本地服务并打开浏览器。地址： 打开本地工作台 本地启动脚本复用 `C:\\temp\\babylon-3d-plus` 的源码和已安装依赖，要求宿主支持的 Node.js 版本。它不是独立安装包；本次未覆盖已安装或已发布的编辑器。 开发服务只监听 `127.0.0.1`，只读展示当前导出包中的 69 个模型。端口被其他程序占用时拒绝启动，不结束不明进程。自己通过命令窗口启动的服务，可在该窗口按 `Ctrl+C` 停止。 ### 编辑器源码 正常启动此源码版本的编辑器后，在首页点击 **参数化工作台**。开发浏览器也可通过 `?tool=parametric` 直接进入。普通宿主入口没有本地目录服务时，使用 **打开文件** 导入资产，不依赖 Electron 文件对话框。 开发服务可用 `AUTHORING_APP_ROOT`、`AUTHORING_MODEL_ROOT` 和 `AUTHORING_PORT` 指定源码、只读模型包与端口；双击启动器的复用检测使用默认端口 5178。"
  },
  {
    "chunkId": "docs-parametric-authoring-workbench-3",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台 · 一次完整操作",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台",
      "一次完整操作",
      ".pa.zip",
      "ctrl",
      "shift",
      ".model.zip"
    ],
    "content": "1. **打开模型**：选择 GLB、原模型 ZIP 或 `.pa.zip` 工程。也可从当前本地模型库选择；多模型 ZIP 会显示候选列表。 2. **选择部件**：点击三维模型或左侧部件列表。`Ctrl` / `Shift` 支持多选；使用“聚焦所选”“隔离显示”，或保存并命名部件组。 3. **定义参数**：在“参数”中新建数值、开关、颜色或文本，填写英文标识、显示名称、默认值及约束。规则表达式引用参数标识，而非中文显示名称。 4. **添加规则**：选中目标后进入“规则”，选择轴向尺寸、固定两端伸缩、偏移、旋转、阵列、显隐或整件颜色。指定方向、固定端与表达式。 5. **编辑表面**：在“外观”中新建独立颜色区域，或导入图片后在表面放置贴花。 6. **保存工程**：生成 `.pa.zip`，同时保存本机恢复副本。以后通过“打开文件”重新打开，或从空白工作台恢复本机副本。 7. **导出模型包**：生成 `.model.zip`，包含 GLB、兼容的参数脚本、元数据、图像、编辑配方及原资产备份。先处理面板中的错误再导出。 `Ctrl+S` 保存工程；输入框外的 `Ctrl+Z` / `Ctrl+Shift+Z` 或 `Ctrl+Y` 撤销、重做。视口聚焦时按 `F` 聚焦所选；绘制多边形后..."
  },
  {
    "chunkId": "docs-performance-baseline-review-2026-11-18-1",
    "sourceDoc": "docs/performance-baseline-review-2026-11-18.md",
    "category": "model_optimization",
    "title": "v0.4.17 性能复核与验收记录",
    "tags": [
      "performance",
      "baseline",
      "review",
      "2026",
      "11",
      "18",
      "v0",
      "17",
      "性能复核与验",
      "收记录"
    ],
    "content": "依据《babylon-3d-plus 复核与详细优化方案》（复核对象 v0.4.14）。本次从 v0.4.17 的 `389cd1e461b0425c211b653055d5c8a825d6220c` 出发。已经完成的基线修复不重复改；缺少现场数据的优化不调高优先级、不改默认值。"
  },
  {
    "chunkId": "docs-performance-baseline-review-2026-11-18-2",
    "sourceDoc": "docs/performance-baseline-review-2026-11-18.md",
    "category": "model_optimization",
    "title": "v0.4.17 性能复核与验收记录 · 阶段 0：工程基线",
    "tags": [
      "performance",
      "baseline",
      "review",
      "2026",
      "11",
      "18",
      "v0",
      "17",
      "性能复核与验",
      "收记录",
      "阶段",
      "工程基线"
    ],
    "content": "- **Lint 与原有失败组**：v0.4.17 复跑未复现方案记录的 11 个 lint error。原失败项中，Viewer 总览/状态层、GLB 标准预览、场景切换发布保护和缓存阴影在当前基线的对应回归通过。绑定文件写入补齐 Windows 与 Linux 的 `rename` 差异：收到 `EISDIR` 时走现有目标类型检查，拒绝替换目录，保留原错误为 `cause` 并清理临时文件。Windows 上同时验证实际目录和注入的 `EISDIR`；未声称已在 Linux 跑过。 - **依赖与锁文件**：锁定 `fflate` `0.8.3`、MQTT `5.16.1`、Electron `42.11.18`（只升同主版本补丁），生产树的 `brace-expansion`/`ip-address` 更新至 `5.0.13`/`10.7.6`。锁文件 `resolved` 统一为 npm 官方 registry；未改本机 registry/npm 二进制下载策略，未升级 Babylon。独立干净目录以官方 registry 执行 `npm ci` 成功；`npm audit --omit=dev --audit-level=high` 无 high，仍有 3 个 moderate（`ar..."
  },
  {
    "chunkId": "docs-performance-baseline-review-2026-11-18-3",
    "sourceDoc": "docs/performance-baseline-review-2026-11-18.md",
    "category": "model_optimization",
    "title": "v0.4.17 性能复核与验收记录 · 阶段 1：诊断入口和数据口径",
    "tags": [
      "performance",
      "baseline",
      "review",
      "2026",
      "11",
      "18",
      "v0",
      "17",
      "性能复核与验",
      "收记录",
      "阶段",
      "诊断入口和数"
    ],
    "content": "- 编辑器展开性能明细或进入「性能运行」时开启 GPU 采样；收起明细、停止运行后如无其它诊断入口需要采样则停用。Viewer 仅在 `?performance=1` 的诊断会话里开启。普通编辑、运行和发布场景不启动 GPU 查询。切场、关闭或释放时清理本会话的查询；WebGL2 扩展不可用、查询超时或上下文丢失均不会造零值。 - `cpuFrameMs` 是最近完成的 Babylon 场景帧 CPU 耗时；`gpuFrameMs`（兼容别名 `gpuFrameTimeMs`）是最近有效的 WebGL2 引擎帧查询，约每 200 ms 最多发起一次，`gpuFrameSamples` 只在有效新结果到达时增长。`gpuTimingStatus` 保留不可用原因；`null` 表示缺测，实际的零仍是零。帧间隔、有效 FPS 和逐帧分位数另见 `frameTiming`/`wallClockFrameTiming`，不能用 CPU 或 GPU 工作耗时替代。旧秒级报告字段保留。 - 打开诊断将同一 renderer 的 `PerformanceObserver('longtask')` 记录按 `openId` 关联，以最长十项列出原始时间、打开窗口重叠和脚本、分类、解码、同步的候选 span。多类证..."
  },
  {
    "chunkId": "docs-project-optimization-plan-1",
    "sourceDoc": "docs/project-optimization-plan.md",
    "category": "model_optimization",
    "title": "项目专项优化方案与实施计划",
    "tags": [
      "project",
      "optimization",
      "plan",
      "项目专项优化",
      "方案与实施计",
      "v0.3.44"
    ],
    "content": "更新日期：2026-10-22（P2 方案修订，本轮未实施代码） 后续方案：渲染、光照、烘焙与加载的第一期见 全项目渲染光照烘焙加载优化方案；进度盘点与第二期路线见 全项目优化方案（第二期）。两者与本文 P2-R 路线互补、不重复。 初始版本基线：`v0.3.44`（原计划快照：593 个源码文件，约 157,629 行代码；后续规模与性能以各阶段冻结清单为准） 本次修订仅更新 P2 的设计、实施顺序与验收口径。保留 P1/P3/P4 已完成状态、P2 已验证能力、旧 P2 清单和全部历史实测；新路线 P2-R0～P2-R5 均待实施。旧 P2 未达标项不因本次改写而转为完成，动静合批继续默认关闭。代码、测试入口、画质、脚本及设备动作本轮不变。 执行检查点（2026-10-21）：P1.1–P1.3 已实现并完成本地构建、专项及真实 Editor/Viewer 验证；详细命令、原始失败和验证边界见 本轮执行记录。当前最终 Editor / Viewer initial JS 分别为 5,280,709 / 4,295,252 bytes，相对本文基线约减少 50.1% / 55.9%，主入口 3.77 / 3.70 MB。以上体积为P1阶段测量。P2已实施部分能力，整阶段验收未完成；P3模块解耦与..."
  },
  {
    "chunkId": "docs-project-optimization-plan-2",
    "sourceDoc": "docs/project-optimization-plan.md",
    "category": "model_optimization",
    "title": "项目专项优化方案与实施计划 · 一、 目标与实施边界（硬性契约）",
    "tags": [
      "project",
      "optimization",
      "plan",
      "项目专项优化",
      "方案与实施计",
      "目标与实施边",
      "硬性契约",
      "glowlayer",
      "selectionoutlinelayer",
      "modelarrayproxyentitycount",
      ".model.ts"
    ],
    "content": "本方案旨在系统性解决当前项目在**首屏构建体积、大场景运行帧率与中台打开耗时、万行级巨型模块维护成本、类型与测试工程门禁**四个维度的瓶颈。所有优化阶段必须严格遵守以下不可妥协的产品与技术契约： 1. **视觉与几何零降级**： - 保持 Babylon.js 硬件加速 WebGL 2、抗锯齿（MSAA/FXAA）、stencil、`GlowLayer` 与 `SelectionOutlineLayer` 选中描边； - 不降低渲染分辨率或 DPR，不引入方块/线框/低模等屏幕空间代理（`modelArrayProxyEntityCount` 等代理指标必须保持为 `0`），不删减模型顶点/索引拓扑，不强制开启会破坏开放曲面的背面剔除。 2. **参数化脚本与设备动作零破坏**： - 外置参数化脚本（`.model.ts`）与声明式参数绑定的生成几何、材质克隆与节点层级语义保持不变； - Stacker、Conveyor、RGV、Shuttle、Lift、HCLift 等 MQTT 遥测驱动算法、消息消费顺序、动作插值频率与运动箭头逻辑保持不变。 - 保留脚本 constructor、`onStart/onUpdate/onStop`、参数值/类型、上下文与可观察节点身份、名称、父子链、回调 re..."
  },
  {
    "chunkId": "docs-project-optimization-plan-3",
    "sourceDoc": "docs/project-optimization-plan.md",
    "category": "model_optimization",
    "title": "项目专项优化方案与实施计划 · 二、 原计划历史基线与核心痛点诊断",
    "tags": [
      "project",
      "optimization",
      "plan",
      "项目专项优化",
      "方案与实施计",
      "原计划历史基",
      "线与核心痛点",
      "诊断",
      "dist",
      "dist-viewer-template",
      "initial"
    ],
    "content": "本章保留原计划采样与当时诊断，不代表 P3/P4 后当前工作区的绝对性能或完整瓶颈。当前代码已有并发、缓存等改造；新 P2 必须按 P2-R0 冻结版本重新测量，不能直接用本章数字作改造前后对照。 ### 2.1 构建产物与首屏包体基线（来自 `output/bundle-analysis` 与生产构建日志） | 指标项 | Editor 构建产物 (`dist`) | Viewer 构建产物 (`dist-viewer-template`) | 根因诊断 | | :--- | ---: | ---: | :--- | | 总 Chunk 数量 / 总 JS 体积 | 104 个 / 14.13 MB (gzip 3.58 MB) | 104 个 / 13.30 MB (gzip 3.36 MB) | 存在大量碎小 shader chunk 与超大入口主 chunk 两极分化 | | 首屏静态闭包 (`initial` JS) | 64 个 / **10.58 MB** (gzip 2.58 MB) | 64 个 / **9.74 MB** (gzip 2.36 MB) | 首屏同步加载了未用引擎子系统、MQTT 客户端及全部业务面板 | | 主入口 Chunk (`assets/index-*...."
  },
  {
    "chunkId": "docs-publish-model-recovery-1",
    "sourceDoc": "docs/publish-model-recovery.md",
    "category": "publish_history",
    "title": "发布前恢复缺失模型",
    "tags": [
      "publish",
      "model",
      "recovery",
      "发布前恢复缺",
      "失模型"
    ],
    "content": "点击“发布到数据中台”后，编辑器先检查场景模型、模型生成器、报警模型、漫游人物和点击事件设备类型的模型引用，再保存场景和生成 SOURCE、Viewer DIST 包。 - 点击设备类型与场景已有模型属于同一个中台资源且包内模型路径一致时，重新关联到现有场景快照，保留实例位置、资产编号、参数、遥测配置和事件。 - 场景实例的模型或脚本文件丢失时，按中台稳定模型 ID 定向重新获取完整模型包，并更新已有实例的资源引用。模型文件、元数据和脚本沿用现有下载及包校验。 - 点击设备类型没有任何场景模型或可生成设备的目标时，重新获取该模型包，在场景原点加入一个真实模型，并将点击槽位关联到它。同一类型只补入一次；重复发布不会增加副本。报警筛选模板和漫游人物不算可点击设备实例。 - 恢复操作作为一次可撤销场景修改写入编辑器。后续保存和 SOURCE、DIST 打包使用修复后的同一份场景快照，槽位和事件列表不会因缺失引用被静默清空。 原始槽位没有保存已删除实例的位置和业务资产编号。新增实例采用模型包默认配置和新资产编号，并放在场景原点；需要按实际业务调整布局与资产编号。对于启用了烘焙阴影的场景，模型补入或资源更新使原烘焙失效时，恢复结果仍保留在编辑器中，更新阴影后再次发布。 模型不存在、详情返回错误 ID、资源校..."
  },
  {
    "chunkId": "docs-published-viewer-cache-1",
    "sourceDoc": "docs/published-viewer-cache.md",
    "category": "model_optimization",
    "title": "如现有配置尚未合并 Vary，按当前 add_header 继承规则同时保留缓存头 · 加载阶段与模型入场诊断",
    "tags": [
      "published",
      "viewer",
      "cache",
      "如现有配置尚",
      "未合并",
      "vary",
      "按当前",
      "add_header",
      "继承规则同时",
      "loading",
      "stages",
      "resources.stages"
    ],
    "content": "模型资源就绪后，Editor 运行预览和发布 Viewer 会分批准备入场材质，再验证材质与实际首帧，最后按原顺序播放开场和模型入场。准备期间显示“正在准备入场材质”及已准备/总网格数量；取消预览、切换场景或后续模型加载导致验证重启时，旧任务释放资源，新任务重新准备。现有模型、参数、入场范围和效果配置无需迁移。 首帧完成时，控制台的 `[Viewer loading] 场景首帧诊断` 包含运行时 `loading` 快照：`stages` 分别记录模型队列、容器整体加载、同步容器克隆、脚本整体初始化、入场准备和首帧验证；`resources.stages` 进一步记录发布缓存读取、网络请求/响应体、SHA-256 校验和缓存写入。`slowestAssets` 最多保留 12 项文件名与关联实体，不保留资源 URL 或本地路径。并行阶段的累计时间不能相加作为总加载时间，脚本与容器整体等待也不能直接当作纯 CPU 解码时间。 `stages.scriptConstructor` 与 `stages.scriptOnStart` 进一步区分脚本构造和 onStart 的同步调用耗时、尝试次数及失败数；onStart 包括一次可选方法分派及其 getter/错误处理，不等待脚本返回的 Promise。参..."
  },
  {
    "chunkId": "docs-published-viewer-cache-2",
    "sourceDoc": "docs/published-viewer-cache.md",
    "category": "model_optimization",
    "title": "如现有配置尚未合并 Vary，按当前 add_header 继承规则同时保留缓存头 · 启用与升级",
    "tags": [
      "published",
      "viewer",
      "cache",
      "如现有配置尚",
      "未合并",
      "vary",
      "按当前",
      "add_header",
      "继承规则同时",
      "allow-same-origin",
      "127.0.0.1"
    ],
    "content": "1. 构建包含本功能的编辑器与 Viewer，并重新发布数字孪生。已部署的旧 Viewer 不会自动获得源码修改。 2. 部署新版中台前端和发布后端；重新生成、校验并重载 Nginx 模板配置。后端约束同一 release 路径内容不可变，同内容重试可复用，不同内容必须创建新版本。 3. 完整启动文件缓存需要 HTTPS 安全上下文，发布路径为 `/digital-twin/releases/{projectId}/{publishNo}/`（支持前置路径），iframe 保留 `allow-same-origin`。Service Worker 只注册该 Viewer 目录，不接管整个中台站点。 4. `http://localhost` / `127.0.0.1` 可用于开发测试；普通 HTTP 局域网 IP 不等同安全上下文。普通模型、环境模型（包括未激活变体）、天空盒及发布包内尚未使用的模型仍会全量写入 IndexedDB，同一发布版本刷新复用；缺少 `navigator.storage.estimate()` 不阻止缓存。启动文件使用普通 HTTP 缓存，Service Worker 不可用的原因仅在控制台记录，不在页面显示缓存警告，也不会误报整个发布包已完整缓存。 固定历史版本与手工 ..."
  },
  {
    "chunkId": "docs-published-viewer-cache-3",
    "sourceDoc": "docs/published-viewer-cache.md",
    "category": "model_optimization",
    "title": "如现有配置尚未合并 Vary，按当前 add_header 继承规则同时保留缓存头 · 清单与缓存范围",
    "tags": [
      "published",
      "viewer",
      "cache",
      "如现有配置尚",
      "未合并",
      "vary",
      "按当前",
      "add_header",
      "继承规则同时",
      "release-cache-manifest.json",
      "cachemanifest",
      "cacherevision"
    ],
    "content": "打包完成后生成根 `release-cache-manifest.json`，运行配置通过可选字段 `cacheManifest` 引用。清单包括 `version: 1`、`cacheRevision`、`totalBytes` 与 `files`；每个文件包含 URL 编码相对路径、字节大小、SHA-256、Content-Type 及 `asset | response` 存储归属。旧的 `project/asset-manifest.json` 仍只负责逻辑资源映射，格式不变。 - `asset`：场景、资产清单、`project/assets/` 全部文件，以及内置漫游人物模型，使用按版本独立的 IndexedDB 原始文件库。包括模型及外链 bin/纹理、脚本、环境与天空盒；新版发布中的漫游人物也能在普通 HTTP 下跨刷新复用。 - `response`：Viewer HTML、JS、CSS、懒加载模块、Worker、解码器 JS/WASM、字体、图片及其它包内静态文件，使用 Service Worker + CacheStorage。旧清单将内置漫游人物归入 `response` 时保持兼容，需重新发布才能采用新的模型缓存归属。 - 控制入口 `runtime-config.jso..."
  },
  {
    "chunkId": "docs-rgv-motion-arrows-1",
    "sourceDoc": "docs/rgv-motion-arrows.md",
    "category": "effects_screens",
    "title": "RGV 运动箭头",
    "tags": [
      "rgv",
      "motion",
      "arrows",
      "运动箭头"
    ],
    "content": "更新时间：2026-09-23。 RGV 的“数据驱动 → RGV 运动箭头”提供行走、前工位、后工位三路箭头。三路共用输送线的十种内置箭头样式，各路可以独立开关和预览。默认关闭，旧场景保持原有外观；主动启用后默认使用青蓝色移动双箭头，呼吸关闭。"
  },
  {
    "chunkId": "docs-rgv-motion-arrows-2",
    "sourceDoc": "docs/rgv-motion-arrows.md",
    "category": "effects_screens",
    "title": "RGV 运动箭头 · 放置方式",
    "tags": [
      "rgv",
      "motion",
      "arrows",
      "运动箭头",
      "放置方式"
    ],
    "content": "| 通道 | 位置和范围 | 跟随关系 | | --- | --- | --- | | 行走 | 双轨中心线正上方，轨顶加离面距离，覆盖固定轨道全长 | 固定在轨道上，不随车体行走；随场景实例整体变换 | | 前工位 | 前台面，沿模型局部 X 输送 | 跟随真实前台面节点 | | 后工位 | 后台面，沿模型局部 X 输送 | 跟随真实后台面节点 | 行走通道只提供轨道挂点、宽度、离面距离和方向反转。显示面固定为顶面，长度及纵向中心自动取完整轨道范围，横向偏移固定为零；历史或外部配置中的侧面、短长度、纵向及横向偏移会在归一化时恢复为这些约束。手动选择一条已声明的轨道仍合并完整双轨，不会把箭头移到侧边。车体经过时保留正常深度遮挡，不让箭头穿透车体。 前后工位可以分别调整挂点、顶面/侧面、长宽、沿运动及横向偏移、离面距离和方向反转。长宽为 0 时自动适配，尺寸使用模型局部米，场景实例的整体缩放继续生效，厘米导入倍率不会重复计算。方向反转只影响箭头显示，不改变设备动作。"
  },
  {
    "chunkId": "docs-rgv-motion-arrows-3",
    "sourceDoc": "docs/rgv-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "RGV 运动箭头 · 模型准备与诊断",
    "tags": [
      "rgv",
      "motion",
      "arrows",
      "运动箭头",
      "模型准备与诊",
      "shuttle",
      "datadriven.fixednodes"
    ],
    "content": "设备类型沿用当前专用驱动解析出的 `rgv`，不以模型显示名称重新猜测，也不会把已有 `shuttle` 自动改为 `rgv`。使用旧模型包时先核对实际设备绑定和模型运动声明。 固定轨道优先使用脚本的 `dataDriven.fixedNodes`，兼容旧模型的 A45/A46 导轨；声明同时包含 A37～A44 盖板时，优先真实导轨的顶部和全长。普通名称的轨道必须先被驱动声明为固定部件，仅填写箭头挂点不会改变驱动的移动节点集合。双轨中有一条隐藏或释放时，行走箭头隐藏，避免偏到剩余单轨。 前后工位优先使用 `dataDriven.cargo.frontNodes/backNodes`，其次识别明确的 front/back deck/platform 台面名称；仍无法确认时可填写唯一节点名、完整路径或唯一尾部路径。缺少台面、路径不唯一、选择到固定轨道、部件无几何或变换退化时，隐藏对应通道并显示原因，不使用整机包围盒猜测工位。挂点应是随车移动的实际台面。"
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-1",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 1. 背景与目标",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "背景与目标",
      "stacker",
      "conveyor",
      "rgv.model.ts",
      "meta.json"
    ],
    "content": "现有专用遥测驱动两类：`stacker`（堆垛机）与 `conveyor`（输送线）。现新增第三类：`rgv`（有轨穿梭车 / 异形环穿车，双工位：前叉工位 + 后叉工位）。 模型包：`Assets/Models/RGV/`（`拆分版RGV.glb` + `rgv.model.ts` + `meta.json`）。 与 stacker 的核心差异： | | stacker | rgv | |---|---|---| | 目标位来源 | Locator 虚拟定位线框（`to_x/to_y/to_z` → 库位 box） | **列号 → 场景实例绑定**（`front_y/back_y` → 实体世界位姿投影） | | 货箱交接 | 货叉伸缩（Z 向伸叉） | 滚筒/链条输送面侧向移入移出（车宽方向） | | 工位 | 前叉/后叉（沿行走方向两侧货架） | 前工位/后工位（车上前后两个载位） | | 完成信号 | command 有独立\"完成\"码（2/5） | 无完成码，靠 command 回落 0（待机）判定 | 目标： 1. MQTT 列信号（`front_y/back_y`）驱动 RGV 车体沿轨道行走到对应列。 2. 列实体相对车的位置决定货箱从哪一侧送入/送出。 3. `front_com..."
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-2",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 2. 协议字段（依据 temp.log）",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "协议字段",
      "依据",
      "temp",
      "log",
      "parsedevicetelemetrymessage",
      "devicecode",
      "mode"
    ],
    "content": "Topic 沿用现有约定：`dt/factory/logistics/rgv/{assetCode}/twindatadriven/joint`，EPV 协议（`data[].e/p/v`），解析层 `parseDeviceTelemetryMessage` 通用无需改动。 | 字段 | 类型 | 含义 | 驱动用途 | |---|---|---|---| | `deviceCode` | String | 设备号 | 仅诊断 | | `mode` | Int | 0维修/1手动/2单机自动/3联机自动/4不明 | 诊断展示 | | `front_command` | Int | 前叉状态：0待机/1取货中/2放货中/3取货准备/99不明 | **前工位货箱状态机** | | `back_command` | Int | 后叉状态：同上 | **后工位货箱状态机** | | `front_y` | Int | 前叉当前列 | **行走目标 + 前工位交接列** | | `back_y` | Int | 后叉当前列 | **后工位交接列** | | `front_task`/`back_task` | Int | 任务号 | 诊断展示；任务边沿辅助状态机纠错 | | `front_container..."
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-3",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 3. 总体方案",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "总体方案",
      "syncgeneratedcargovisual",
      "setgeneratedcargorootpose",
      "disposegeneratedcargo",
      "specializedtelemetrydevicetype",
      "drivers"
    ],
    "content": "新增 `rgv` 专用驱动，复用 SpecializedTelemetry 框架全部基础设施：绑定归一化、快照匹配、冲突检测、stale 断流、诊断上报、货箱生成器管线（`syncGeneratedCargoVisual` / `setGeneratedCargoRootPose` / `disposeGeneratedCargo`）。 注册点（与 stacker/conveyor 相同模式）： 1. `src/editor/model/telemetryBinding.ts:19` — `SPECIALIZED_TELEMETRY_DEVICE_TYPES` 追加 `'rgv'`。 2. `src/runtime/babylon/telemetry/specializedTelemetryBinding.ts:11` — `SpecializedTelemetryDeviceType` 联合类型追加 `'rgv'`。 3. `src/runtime/babylon/telemetry/specialized/SpecializedTelemetryRuntime.ts:54-65` — `drivers` 数组追加 `RgvTelemetryDriver` 注册项；`disposeAllCarg..."
  },
  {
    "chunkId": "docs-scene-capacity-performance-1",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "model_optimization",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 目标",
    "tags": [
      "scene",
      "capacity",
      "performance",
      "p2",
      "档位",
      "显式",
      "opt",
      "in",
      "零外部依赖",
      "selectionoutlinelayer",
      "modelarraysolidproxyentitycount",
      "modelarrayframeproxyentitycount"
    ],
    "content": "优化必须同时保留源资产、编辑语义和最终画面，不通过降低渲染分辨率、删除模型或替换 Geometry 换取性能。2026-07-25 起，大场景渲染遵守以下硬性契约： - Babylon Engine 抗锯齿继续开启，stencil、GlowLayer 与统一模型选择描边 `SelectionOutlineLayer` 保留； - 模型纹理、PBR 材质、光照、顶点、索引和拓扑不做降级、焊接、删面或替换； - 参数脚本必须先完整执行，脚本生成的梁、柱、辊筒、支架等全部部件都进入真实 Geometry 批次； - 任意相机距离、缩放和旋转视角都不得使用 box、框架、包围盒、低模或其它代理，也不得为了 FPS 隐藏视锥内模型； - thinInstance 只复用原模型 Geometry 与矩阵缓冲。正式批次仍可按空间分片，并对相机视锥外实例执行正常裁剪；实例进入视锥后始终绘制原模型； - 性能报告保留代理指标作为防回归守卫：`modelArrayScreenSpaceProxyBatchCount`、`modelArraySolidProxyEntityCount`、`modelArrayFrameProxyEntityCount`、`modelArrayProxyEntityCount` 必须全部..."
  },
  {
    "chunkId": "docs-scene-capacity-performance-2",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "model_optimization",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 硬件加速 WebGL 前置条件",
    "tags": [
      "scene",
      "capacity",
      "performance",
      "p2",
      "档位",
      "显式",
      "opt",
      "in",
      "零外部依赖",
      "use-angle"
    ],
    "content": "Electron 主进程会在 `app ready` 前请求高性能 GPU，主窗口明确开启 WebGL。Windows 正式打包版还会按企业部署策略关闭 GPU sandbox，开发态继续保留该 sandbox。编辑器 Scene View 创建 Babylon Engine 时使用 `powerPreference: high-performance`、`failIfMajorPerformanceCaveat: true` 与 `desynchronized: false`，并检查实际 renderer： - Intel / NVIDIA / AMD 等 ANGLE 硬件后端正常进入编辑器； - SwiftShader、WARP、llvmpipe 等软件 renderer 会被拒绝，不再静默占用 CPU 模拟 WebGL； - 硬件 WebGL 不可用时，Scene View 显示可读初始化错误，首页及项目管理仍可使用； - 导出的独立 Web Viewer 使用同一严格硬件 WebGL 策略；无法获得真实 GPU renderer 时显示阻断提示，不再静默回退软件渲染。 该策略不绕过 Chromium GPU 驱动黑名单，也不固定 `use-angle` 后端；命中黑名单时应更新显卡驱动或调..."
  },
  {
    "chunkId": "docs-scene-capacity-performance-3",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "model_optimization",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 可选择的 GPU 路径",
    "tags": [
      "scene",
      "capacity",
      "performance",
      "p2",
      "档位",
      "显式",
      "opt",
      "in",
      "零外部依赖"
    ],
    "content": "默认仍使用现有硬件 WebGL，不因显卡档位自动改变场景效果。浏览器编辑器和重新构建后的发布 Viewer 可在 URL 使用 `?backend=webgpu` 显式请求 WebGPU；已有查询参数时使用 `&backend=webgpu`。视口会在创建前核对实际文档功能，混合阴影缓存、烘焙 GI、入场/模型效果插件、未知脚本等不兼容路径完整回退 WebGL并说明原因，不通过关闭功能换取兼容。编辑中出现不兼容功能时会保留编辑状态并重建到 WebGL，同一会话不自动反复升降后端。编辑器运行预览在业务启动前即选 WebGL，避免运行中因光照管理等操作重建遥测/设备状态；这不改变兼容的独立 Viewer 后端选择。WebGPU 保持兼容模式，未默认开启 Snapshot Rendering 或自定义 Compute 裁剪。 `?gpuParticles=1` 独立启用框架旧式 POI 基础粒子的 GPU 实现，可与 `backend=webgpu`、`performance=1` 组合。它在准备阶段按实际引擎能力加载 WebGL2 transform feedback 或 WebGPU compute 实现；不支持或模块加载失败时保留 CPU。默认不加载这些 GPU 模块、不转换用户脚本粒子；原有基于..."
  },
  {
    "chunkId": "docs-scene-performance-optimization-analysis-1",
    "sourceDoc": "docs/scene-performance-optimization-analysis.md",
    "category": "model_optimization",
    "title": "Scene View 场景卡顿深度归因与根治性优化建议方案",
    "tags": [
      "scene",
      "performance",
      "optimization",
      "analysis",
      "view",
      "场景卡顿深度",
      "归因与根治性",
      "优化建议方案"
    ],
    "content": "> **文件标识**：`docs/scene-performance-optimization-analysis.md` > **基准分析样本**：`新建文本文档.txt`（2026-10-23 01:11:19Z 现场实测快照） > **测试硬件环境**：NVIDIA GeForce RTX 5060 Laptop GPU / WebGL 2.0 / ANGLE (D3D11) > **关联优化任务**：`docs/tasks/2026-10-23-animation-frame-cost.md` ---"
  },
  {
    "chunkId": "docs-scene-performance-optimization-analysis-2",
    "sourceDoc": "docs/scene-performance-optimization-analysis.md",
    "category": "model_optimization",
    "title": "Scene View 场景卡顿深度归因与根治性优化建议方案 · 1. 核心结论与问题定性",
    "tags": [
      "scene",
      "performance",
      "optimization",
      "analysis",
      "view",
      "场景卡顿深度",
      "归因与根治性",
      "优化建议方案",
      "核心结论与问",
      "rendertimems",
      "requestanimationframe"
    ],
    "content": "### 1.1 核心问题定性 在 NVIDIA RTX 5060 独立显卡环境下，场景出现 **平均 30 FPS、最低 2.08 FPS、P95 帧时间 452.9 ms** 的严重卡顿，其根本原因**不是 GPU 算力不足或显卡驱动异常，而是 CPU 主线程被高频长时间任务（JavaScript Long Tasks）100% 满负荷打满**。 现场捕获到两组关键的反差数据： 1. **GPU 渲染极快**：在帧率暴跌至 2.08 FPS 期间，Babylon 内部每帧实际的 GPU 画面渲染耗时（`renderTimeMs`）**始终仅为 10.8 ~ 12.3 ms**（纯 GPU 理论帧率可达 80+ FPS）。 2. **主线程被严重阻塞**：在 60 秒的采样窗口内，累计捕获了 **84 次 Long Tasks，阻塞主线程长达 37,922 ms（约 38 秒）**。特别是在后半段卡死的 28.5 秒内，Long Tasks 累计高达 29,073 ms，导致浏览器事件循环极度饥饿，`requestAnimationFrame` 每 450ms 才能调度一次，从而将画面锁死在 2.2 FPS 左右。 ---"
  },
  {
    "chunkId": "docs-scene-performance-optimization-analysis-3",
    "sourceDoc": "docs/scene-performance-optimization-analysis.md",
    "category": "hybrid_lighting",
    "title": "Scene View 场景卡顿深度归因与根治性优化建议方案 · 2. 现有在途优化（2026-10-23-animation-frame-cost）评估",
    "tags": [
      "scene",
      "performance",
      "optimization",
      "analysis",
      "view",
      "场景卡顿深度",
      "归因与根治性",
      "优化建议方案",
      "现有在途优化",
      "filtertoplevelmotionnodes",
      "getlightinggeometrysignature"
    ],
    "content": "针对当前正在实施的两个优化点： 1. `filterTopLevelMotionNodes`：将运动节点祖先过滤从 $O(N^2)$ 改为 Set 线性查找； 2. `getLightingGeometrySignature`：增加弱引用快照缓存，减少网格/批次 dirty 时的 `Array.from()` 和数字哈希。 ### 评估结论： - **收益**：这两项优化逻辑严密、改动精准，确实消除了 512 候选节点时高达 78 万次的层级递归，也阻止了几千万顶点在重绘签名时产生巨大临时数组和 GC 停顿，是**非常优质的算法级防线，应当合并保留**。 - **局限性（无法根治现场 2 FPS）**： 这两项优化单帧能挤出的 CPU 时间在 **5ms ~ 30ms** 量级。而现场面临的是： - **`展会货箱.glb` 首次解码耗时 6,032 ms（6 秒）的大停顿**； - **每秒发生 2~6 次、耗时高达 900ms ~ 2600ms 的连续长任务阻塞**； - **外置参数化脚本单个执行 1 秒（总耗时 13.4 秒）**； - **全场 5157 万顶点、3101 Draw Calls 的极端高模包袱**。 因此，**仅靠当前的动画帧开销优化，无法把 450ms 的单帧耗时拉回到..."
  },
  {
    "chunkId": "docs-scene-themes-1",
    "sourceDoc": "docs/scene-themes.md",
    "category": "scene_architecture",
    "title": "场景主题",
    "tags": [
      "scene",
      "themes",
      "场景主题",
      "tech-blue-night",
      "industrial-daylight",
      "graphite-neutral",
      "teal-night",
      "warm-gold-dusk"
    ],
    "content": "在底部 **主题库** 点击主题卡片，或将卡片拖入场景。主题应用后显示对应名称及场景属性，可调整背景、环境受光、底光和主光颜色、环境反射、曝光、对比度、模型发光光晕、可选泛光及距离雾。主光方向、强度、补光和阴影浓度沿用下方“阴影”区域。 | 主题 | 标识 | 默认效果 | | --- | --- | --- | | 科技蓝夜景 | `tech-blue-night` | 冷蓝底光与清晰夜景，沿用原有默认参数 | | 工业日光 | `industrial-daylight` | 浅蓝灰背景、中性白光和较高角度主光，无主题雾 | | 石墨中性 | `graphite-neutral` | 石墨灰背景、银白主光和适度补光，无主题雾 | | 青绿夜景 | `teal-night` | 深蓝绿背景、青绿主光、冷色补光及轻微距离雾 | | 暖金黄昏 | `warm-gold-dusk` | 暖灰背景、低角度暖金主光、冷色补光及轻微暖雾 | 四套新主题默认采用“接受场景照明”，隐藏天空盒背景并关闭全画面 Bloom。新建场景仍保持当前配置，不自动套用主题。原有未实现的占位卡片继续禁用。 应用或切换主题是一条撤销命令；重复应用未调整的同一主题不会增加实体、灯光或历史记录。手动修改后卡片显示“当前使用 · 已调整..."
  },
  {
    "chunkId": "docs-scene-themes-2",
    "sourceDoc": "docs/scene-themes.md",
    "category": "scene_architecture",
    "title": "场景主题 · 照明与兼容行为",
    "tags": [
      "scene",
      "themes",
      "场景主题",
      "照明与兼容行"
    ],
    "content": "- 主题创建一盏运行时主方向光并调整现有内置补光，接管场景实体的半球光和方向光；这些实体的数据和原始显隐设置保留，停用主题后重新生效。点光源继续独立照明。 - 环境默认采用“接受场景照明”，保留模型纹理与材质质感；可切回“保持原貌”。未应用主题的旧场景继续使用原有环境光照隔离规则。切换和调参复用已加载 GLB。 - 在模型库放置点光源，在灯光属性点击“暖白作业灯”，再按门口、装卸区的实际位置调整。该快捷设置提供暖色、强度、20 m 范围及“夜间保持”行为，不自动推断灯具位置。旧灯光字段缺失时保持历史行为；主动设置“夜间保持”的灯不被昼夜组件调暗。 - 五套主题均为固定氛围，生效时接管原来的昼夜亮度动画；停用主题后恢复该组件。显式环境雾组件优先于主题雾，关闭该组件后恢复当前主题的雾参数。 - 主题中的“显示天空盒”只控制背景球体，已配置且启用的天空盒仍提供环境照明与反射。主题不自动下载或替换 HDR/EXR 资源，环境反射强度受“阴影”区域的环境上限约束。 - 模型自发光继续复用已有 GlowLayer，可调整其光晕强度；可选 Bloom 是全画面的高亮泛光，默认关闭。发光特效不自动照亮附近建筑，需要实际灯光或光照贴图。业务特效、告警颜色继续由相应组件控制。 - 阴影模式沿用场景原设置。改变主题主光..."
  },
  {
    "chunkId": "docs-scene-themes-3",
    "sourceDoc": "docs/scene-themes.md",
    "category": "scene_architecture",
    "title": "场景主题 · 保存与发布",
    "tags": [
      "scene",
      "themes",
      "场景主题",
      "保存与发布"
    ],
    "content": "场景保存主题标识、版本和全部实际参数快照，而不是只保存主题名称。后续预设更新不会自动修改已保存场景；主题参数和灯光扩展字段支持撤销重做、保存重开及 SOURCE/DIST。Viewer 使用同一运行时，已有线上包需重新构建并发布才能获得新功能。 内置五套主题，不包含自定义主题入库、独立主题导入导出、自动布灯、透明建筑、线框材质或实时地面倒影。主题不修改设备业务状态和告警配色。"
  },
  {
    "chunkId": "docs-scene-web-export-1",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "scene_architecture",
    "title": "场景 Web 部署导出 · 功能说明",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "功能说明",
      ".zip",
      ".scene.json"
    ],
    "content": "编辑器顶部 Toolbar 的“导出部署工程”用于把当前内存中的场景快照导出为独立静态 Web 工程。导出结果不包含编辑器、Electron 或 Node.js 运行环境，部署服务器只需要提供普通 HTTP/HTTPS 静态文件访问能力。Viewer 运行端要求浏览器提供硬件加速 WebGL；若只能获得 SwiftShader、WARP、llvmpipe 等软件 renderer，页面会阻断启动并显示排查提示，不再以低帧率软件渲染静默运行。 支持两种输出： - **部署目录**：直接生成 `<场景名>-web` 目录。 - **ZIP 压缩包**：生成包含同一目录结构的 `.zip` 文件。 导出会捕获点击“开始导出”时的场景状态，包括尚未保存到 `.scene.json` 的修改。相机使用场景中已经保存的视角；如果尚未保存视角，则使用 Viewer 默认相机。"
  },
  {
    "chunkId": "docs-scene-web-export-2",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "cad_units",
    "title": "场景 Web 部署导出 · 导出步骤",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "导出步骤",
      "components.skybox",
      "scenesettings.skybox"
    ],
    "content": "1. 停止运行预览，并等待正在执行的 CAD 导入结束。 2. 点击 Toolbar 的 `📦 导出部署工程`。 3. 填写工程名称，选择“部署目录”或“ZIP 压缩包”。 4. 点击“开始导出”，在系统对话框中选择输出位置。 5. 等待资源预检、复制、清单生成和发布完成。 6. 成功后可在对话框中打开结果位置。 导出过程使用当前场景引用自动收集普通模型、模型生成器目标、环境模型、已准备的天空 ENV、DXF、模型脚本和贴图。缺失、不可读取、符号链接、Junction 或路径逃逸资源会阻止导出，避免生成无法部署的半成品。对于文件名包含百分号编码的场景引用 GLB，导出在相同目录生成短文件名副本并引用该副本，原文件仍保留；已发布场景需要重新发布才会使用新路径。 天空盒以实体形式保存在 `components.skybox`（场景文件版本 7），导出时保留 Hierarchy 状态与旋转、强度、分辨率；旧场景级 `sceneSettings.skybox` 和旧球体实体仍可兼容收集。Viewer 使用 Babylon 原生无限远天空盒加载 ENV，不再有球体位置/尺寸、基础直径或 `12000 m` 最低可视距离，当照明来源为“场景天空盒”时，同一 ENV 继续提供 PBR 环境照明。独立/DIST..."
  },
  {
    "chunkId": "docs-scene-web-export-3",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "twin_telemetry",
    "title": "场景 Web 部署导出 · 输出结构",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "输出结构",
      "index.html",
      "runtime-config.json"
    ],
    "content": "```text <场景名>-web/ ├─ index.html ├─ README.md ├─ assets/ ├─ runtime-config.json └─ project/ ├─ scene.json - `index.html`、`assets/`：预构建的只读 Web Viewer。 - `runtime-config.json`：部署后可直接修改的页面、资源和 MQTT 配置。 - `project/scene.json`：已移除本机绝对路径的 Viewer 专用场景快照。 - `project/asset-manifest.json`：虚拟资源 URL 到部署文件的映射，并记录字节数和 SHA-256。 - `project/assets/`：场景运行所需模型包、环境、天空盒、DXF、脚本和贴图。 `project/scene.json` 是部署运行产物，不保证能够直接重新导入编辑器。"
  },
  {
    "chunkId": "docs-shelf-builtin-slot-locator-binding-1",
    "sourceDoc": "docs/shelf-builtin-slot-locator-binding.md",
    "category": "twin_telemetry",
    "title": "货架内置货格（虚拟定位线框绑定）实施方案 · 背景与需求",
    "tags": [
      "shelf",
      "builtin",
      "slot",
      "locator",
      "binding",
      "货架内置货格",
      "虚拟定位线框",
      "绑定",
      "实施方案",
      "背景与需求",
      ".model.ts"
    ],
    "content": "虚拟定位线框（Locator）目前是独立内置实体，使用时需手动与货架对齐。本方案在货架模型参数区新增 checkbox「启用内置货格」，勾选后自动创建绑定货格子实体： - 维度从货架参数派生映射 - 基点自动对齐（忽略支撑脚高度）：货格第一层底面贴货架第一层放货面，第一列中心对齐货架第一列单元中心 - 货格业务属性（assetId/关联设备/排号/起始列/fetch 驱动等）仍暴露给用户编辑 - 绑定期间货格选中高亮关闭、位置跟随货架 **核心设计原则：货架→货格的映射关系由模型开发者在 `.model.ts` 中声明（导出常量），对最终用户透明；编辑器/运行时按声明执行，不写死任何货架特有的参数 key 映射。** 任何模型包只要按约定声明，即可获得内置货格能力。 ### 已确认决策 1. 取消勾选 → 内置货格**直接删除**（随参数更新同一命令提交，可 undo） 2. 删除货架 → 内置货格**一并级联删除**（可 undo） 3. 绑定期间货格**场景内不可点选、不可 Gizmo 拖动**（点击穿透到货架）；Hierarchy 可选中编辑业务属性 4. 列拓展方向等映射规则是**模型开发者声明的固定值**，不是最终用户配置项 5. 绑定期间货格选中高亮**关闭**"
  },
  {
    "chunkId": "docs-shelf-builtin-slot-locator-binding-2",
    "sourceDoc": "docs/shelf-builtin-slot-locator-binding.md",
    "category": "parametric",
    "title": "货架内置货格（虚拟定位线框绑定）实施方案 · 映射声明设计",
    "tags": [
      "shelf",
      "builtin",
      "slot",
      "locator",
      "binding",
      "货架内置货格",
      "虚拟定位线框",
      "绑定",
      "实施方案",
      "映射声明设计",
      "datadriven",
      ".model.ts"
    ],
    "content": "### 声明载体与传递通道（仿 dataDriven 现有先例） meta.json 的 `dataDriven` 字段是现成模式：模型包声明 → `modelPackageScanner.ts:224-228` 提取 → `ModelAssetTemplate.dataDrivenConfig` → 实体 modelAsset → 运行时使用。`sync-model-parameters-from-scripts.mjs` 不解析 .model.ts，parameterScripts 与 .model.ts 装饰器的一致性靠开发者维护。 本方案采用同一通道： 1. **`.model.ts` 导出常量 `builtInSlotBinding`** —— 开发者源头声明，运行时脚本可直接引用（同文件） 2. **meta.json 同名字段**（与 `dataDriven` 平级）—— 编辑器可读，scanner 提取进实体数据 3. **扩展 sync 脚本**：用 TS compiler API 从 .model.ts 提取该常量（仅 JSON 可序列化字面量）写回 meta.json，保证单一源头 ### 声明结构（货架示例） ```ts // shelf.model.ts export c..."
  },
  {
    "chunkId": "docs-shelf-builtin-slot-locator-binding-3",
    "sourceDoc": "docs/shelf-builtin-slot-locator-binding.md",
    "category": "cad_units",
    "title": "货架内置货格（虚拟定位线框绑定）实施方案 · 关键代码事实（已核实）",
    "tags": [
      "shelf",
      "builtin",
      "slot",
      "locator",
      "binding",
      "货架内置货格",
      "虚拟定位线框",
      "绑定",
      "实施方案",
      "关键代码事实",
      "已核实",
      "createlocatorboxes"
    ],
    "content": "- Locator root 原点 = 第 0 列 box 中心、底面、Z 居中；`createLocatorBoxes` 用 `col*(length+columnGap)` / `layer*(height+layerGap)` 步距（`SceneRuntime.ts:3155-3174`） - 货架节点结构：`runtimeEntry.root`(实体世界 transform) → `modelRoot` → `contentRoot`(带 unitScaleToMeters) → GLB 节点；外置脚本宿主 = `contentRoot`（`SceneRuntime.ts:4818`），脚本内\"实体根米空间\" = 相对 modelRoot - 货架脚本已有全部几何量：`getFootTopY`、`resolveSupportLegHeight`(=0.03+supportLegHeight)、`getLayerBoardHeight`(Box032 层板厚)、`createColumnLayout`(spacing/startCenter)、`layerStepY`(=cellHeight+层板厚) - boolean 参数走 `updateSelectedModelParameterVa..."
  },
  {
    "chunkId": "docs-shelf-parameter-visual-validation-1",
    "sourceDoc": "docs/shelf-parameter-visual-validation.md",
    "category": "parametric",
    "title": "Shelf 参数语义与视觉校验",
    "tags": [
      "shelf",
      "parameter",
      "visual",
      "validation",
      "参数语义与视",
      "觉校验"
    ],
    "content": "> 2026-10-14 夹具位置更新：当前 Shelf 资源位于 tests/fixtures/model-packages/shelf-assets。下文保留历史验证路径；新运行及脚本、元数据一致性检查使用当前夹具目录。"
  },
  {
    "chunkId": "docs-shelf-parameter-visual-validation-2",
    "sourceDoc": "docs/shelf-parameter-visual-validation.md",
    "category": "parametric",
    "title": "Shelf 参数语义与视觉校验 · 目标",
    "tags": [
      "shelf",
      "parameter",
      "visual",
      "validation",
      "参数语义与视",
      "觉校验",
      "目标",
      "shelf.glb",
      "shelf.model.ts",
      "supportlegheight",
      "layercount",
      "1..20"
    ],
    "content": "Shelf 参数脚本以 `Shelf.glb` 的真实节点结构为基准，保持 GLB 文件不变，只通过 `shelf.model.ts` 调整节点变换和运行态克隆。本轮调整解决两个问题： 1. 底部支架腿高度与货架高度分离，Inspector 新增 `supportLegHeight`。 2. 层数不再重复整套底部基座；第一层保留完整基座，后续层只增加上方黄色框架和两侧三角支架。 3. `layerCount` 支持 `1..20`、`columnCount` 支持 `1..100`；当组合规模超过逐节点生成阈值时，自动切换到 high-density thin-instance 批次路径。"
  },
  {
    "chunkId": "docs-shelf-parameter-visual-validation-3",
    "sourceDoc": "docs/shelf-parameter-visual-validation.md",
    "category": "parametric",
    "title": "Shelf 参数语义与视觉校验 · 节点分组",
    "tags": [
      "shelf",
      "parameter",
      "visual",
      "validation",
      "参数语义与视",
      "觉校验",
      "节点分组",
      "box004",
      "box001",
      "box002",
      "box003",
      "jiao001"
    ],
    "content": "| 结构 | GLB 节点 | 层数行为 | | --- | --- | --- | | 立柱 | `Box004`、`Box001`、`Box002`、`Box003` | 保留一组，按整架总高度向上延伸 | | 底脚 | `Jiao001` ~ `Jiao004` | 始终贴地，只保留一组 | | 贴地深向支撑 | `Box005`、`Box006` | 第一层基座，只保留一次 | | 下方黄色横梁 | `Box032`、`Box031` | 第一层基座，只保留一次；高度由 `supportLegHeight` 控制 | | 两侧三角支架 | `Box008`、`Box007` | 第一层保留原件，每增加一层增加一组 | | 上方黄色框架 | `Box023`、`Box021`、`Box020`、`Box022` | 每层一组 | 脚本同时兼容对应的匿名节点别名 `node1` ~ `node35`。"
  },
  {
    "chunkId": "docs-shelf-shared-instancing-1",
    "sourceDoc": "docs/shelf-shared-instancing.md",
    "category": "model_optimization",
    "title": "Shelf 与静态模型共享实例渲染 · 目标",
    "tags": [
      "shelf",
      "shared",
      "instancing",
      "与静态模型共",
      "享实例渲染",
      "目标",
      "shelf.glb"
    ],
    "content": "当场景中存在大量相同 Shelf 时，避免每个实体重复解析和上传 `Shelf.glb` 的几何、材质与纹理，同时保留以下编辑能力： - 每个 Shelf 具有独立的位置、旋转和缩放。 - 每个 Shelf 继续使用独立参数值和外置参数脚本实例。 - 场景拾取、锁定、显隐、Hierarchy 选择与 Transform Gizmo 保持实体级语义。 - 删除一个 Shelf 不得影响其它同源 Shelf，最后一个实例释放后必须回收共享源资源。"
  },
  {
    "chunkId": "docs-shelf-shared-instancing-2",
    "sourceDoc": "docs/shelf-shared-instancing.md",
    "category": "model_optimization",
    "title": "Shelf 与静态模型共享实例渲染 · 实现边界",
    "tags": [
      "shelf",
      "shared",
      "instancing",
      "与静态模型共",
      "享实例渲染",
      "实现边界",
      "appearancecolor",
      "shelf.glb",
      "shelf.gltf",
      "shelf.model.ts",
      "meta.json"
    ],
    "content": "共享实例框架现在包含两条准入路径：明确识别为 Shelf 的模型继续使用经过验证的脚本化共享；没有外置脚本、参数配置、参数脚本元数据和动画脚本元数据的普通静态模型使用通用静态共享。普通场景实体和模型生成器输出共用同一加载函数。Stacker `appearanceColor`、YZJ 顶点修改以及其它动态脚本模型继续使用独占容器，避免破坏每实例材质和几何隔离。 Shelf 识别依据为稳定资源信息： - `Shelf.glb` / `Shelf.gltf` - `shelf.model.ts` - 模型包 `Shelf` 目录 - `meta.json` 中明确声明的 `shelf.model.ts` 场景实体显示名称不参与识别。"
  },
  {
    "chunkId": "docs-shelf-shared-instancing-3",
    "sourceDoc": "docs/shelf-shared-instancing.md",
    "category": "model_optimization",
    "title": "Shelf 与静态模型共享实例渲染 · 运行时结构",
    "tags": [
      "shelf",
      "shared",
      "instancing",
      "与静态模型共",
      "享实例渲染",
      "运行时结构",
      "sharedmodelassetcache",
      "assetcontainer",
      "box023",
      "node1",
      "root",
      "contentroot"
    ],
    "content": "### 共享源资源 `SharedModelAssetCache` 使用现有模型资产签名作为缓存键： ```text sourceUrl + assetRevision + instancingMode 策略标记 ``` 源 `AssetContainer` 不调用 `addAllToScene()`，只保留一份未进入场景的模板资源。每个 Shelf 实体通过以下方式创建层级： ```ts container.instantiateModelsToScene( (sourceName) => sourceName, false, { doNotInstantiate: false }, ); ``` 必须保留原节点名称，否则 Shelf 参数脚本无法继续匹配 `Box023`、`node1` 等稳定部件名。 ### 实体独立状态 每个 Shelf 仍创建独立的： - `root` - `contentRoot` - `ExternalModelScriptRuntime` - 参数值、资产编号和拾取 metadata - `InstantiatedEntries` 因此参数脚本无需修改。参数脚本复制父 `TransformNode` 时，其子 `InstancedMesh.clone()` 仍会生..."
  },
  {
    "chunkId": "docs-stacker-motion-arrows-1",
    "sourceDoc": "docs/stacker-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "堆垛机运动箭头",
    "tags": [
      "stacker",
      "motion",
      "arrows",
      "堆垛机运动箭"
    ],
    "content": "更新时间：2026-09-23。 堆垛机的数据驱动属性提供“运动箭头”，分别显示行走、升降、前叉和后叉的运动方向。四路共用箭头样式和外观参数，每路可以独立开关、选择挂点和反转方向。行走箭头自动覆盖固定轨道全长，升降箭头在载货台当前高度留出随平台移动的缺口；其余通道可按部件校准覆盖范围。默认关闭；旧场景没有新配置时保持现有外观，启用总开关后四路默认开启。"
  },
  {
    "chunkId": "docs-stacker-motion-arrows-2",
    "sourceDoc": "docs/stacker-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "堆垛机运动箭头 · 配置和预览",
    "tags": [
      "stacker",
      "motion",
      "arrows",
      "堆垛机运动箭",
      "配置和预览"
    ],
    "content": "1. 选中 `deviceType=stacker` 的模型，在“数据驱动”中确认设备绑定，再勾选“启用运动箭头”。默认使用青蓝色“移动双箭头”，呼吸效果默认关闭。 2. 从特效库拖入箭头到“箭头样式”框，或通过下拉列表选择。支持十种内置样式：输送方向箭头、移动双箭头、管线流动箭头、流动箭头，以及单一直线箭头、连续箭头流向、分段式箭头、宽幅带式箭头、双列前进箭头、高速流动箭头。拖入只改变当前堆垛机四路共用的样式，不创建新实体，也不覆盖颜色、尺寸、挂点或设备绑定；其它特效、模型和外部文件不会被接受。 3. 展开“共用外观与动画”，可调整颜色、发光强度、透明度、箭头尺寸、间距、流动速度及呼吸参数。“发光强度”范围为 `0–10`，默认 `1`，独立于透明度和启用状态；旧配置没有该字段时使用默认强度，保存的 `0` 保持为 `0`。前四种样式的流动速度使用视觉米/秒，后六种为视觉倍率；两者都不表示模型或现场设备的真实速度。速度设为 `0` 时箭头停止流动，仍按设备运动状态显示或隐藏；呼吸可以单独启用。 4. 按需关闭“启用行走箭头”“启用升降箭头”“启用前叉箭头”或“启用后叉箭头”。每路展开“挂点与范围”后，可以指定部件、显示面、离面距离、宽度、横向偏移，以及“反转箭头方向”。行走的长度和沿运动偏移由固..."
  },
  {
    "chunkId": "docs-stacker-motion-arrows-3",
    "sourceDoc": "docs/stacker-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "堆垛机运动箭头 · 四路放置与挂点校准",
    "tags": [
      "stacker",
      "motion",
      "arrows",
      "堆垛机运动箭",
      "四路放置与挂",
      "点校准",
      "fixednodes"
    ],
    "content": "| 通道 | 自动挂点及显示方式 | 跟随关系 | | --- | --- | --- | | 行走 | 优先模型声明的固定轨道，按固定轨道全长显示，默认顶面，可切换侧面 | 固定在轨道上，不随底盘平移；整体移动、旋转或缩放场景模型时随轨道变化 | | 升降 | 从运动部件声明与立柱节点名称识别立柱，固定竖直面，扣除载货台当前高度区间 | 随立柱水平移动，箭头沿升降轴流动；缺口随载货台升降 | | 前叉 | 优先模型声明的前叉第二级节点，其次第一级节点 | 随载货台升降及前叉伸缩 | | 后叉 | 优先模型声明的后叉第二级节点，其次第一级节点 | 随载货台升降及后叉伸缩 | 行走优先使用模型声明的固定轨道（`fixedNodes`），合并下轨各段的完整范围；同时声明上下轨或声明轨道父容器时，使用下轨几何。没有有效声明时，按轨道节点名称识别，或在“行走部件”中指定固定轨道节点校准。已识别声明轨道时，旧底盘挂点、局部轨道挂点或失效的旧挂点不会截短或阻断整轨显示。无法识别固定轨道、立柱、载货台或独立货叉时，对应箭头隐藏并显示诊断，不会用整机包围盒猜测挂点。只有一组货叉的模型不会自动把同一挂点同时用于前叉和后叉；应根据模型结构关闭不适用的通道，或明确配置独立挂点。 在“行走部件”“升降部件”“前叉部件”“..."
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-1",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 1. 实现目标",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "实现目标",
      "forkstageonereach",
      "0.8m",
      "1.6m"
    ],
    "content": "本 Demo 不再由 MQTT 脚本直接指定第一段、第二段货叉距离，而是由场景中的虚拟定位框和运行时投影距离自动决定： - 货叉行程由目标库位在货叉轴上的投影距离自动判断：距离超出第一段行程（`forkStageOneReach`）时自动启用第二段，否则仅用一段； - MQTT 只发送目标库位号 `to_x/to_y/to_z`、Stacker 行走/升降编码和货叉伸缩编码； - 目标库位不存在时，运行时禁止货叉继续伸出，避免错误库位号驱动设备。 当前 Stacker 模型默认第一段和第二段行程各为 `0.8m`，总行程最大 `1.6m`。"
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-2",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 2. 库位编号规则",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "库位编号规则",
      "1-1-1",
      "1-2-1",
      "2-1-1",
      "2-2-1"
    ],
    "content": "虚拟定位框资产编号使用： ```text 排-列-层 ``` 例如： | 库位号 | 排 | 列 | 层 | | --- | ---: | ---: | --- | | `1-1-1` | 1 | 1 | 1 | | `1-2-1` | 1 | 2 | 1 | | `2-1-1` | 2 | 1 | 1 | | `2-2-1` | 2 | 2 | 1 | MQTT 的 `to_x/to_y/to_z` 会重新组成相同的库位号，例如 `to_x=1, to_y=2, to_z=1` 对应 `1-2-1`。"
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-3",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 3. 场景库位参数",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "场景库位参数",
      "position"
    ],
    "content": "选中虚拟定位框后，Inspector 的\"虚拟定位线框\"区域包含： - 资产编号； - 长、宽、高； - Transform 的 `position` 是 Locator 的绝对世界坐标，单位为米，不是相对 Stacker 原点的距离，也不是 MQTT 编码器值。 视觉颜色： - 默认：青色线框； - 当前选中：黄色线框。"
  },
  {
    "chunkId": "docs-task-log-1",
    "sourceDoc": "docs/task-log.md",
    "category": "scene_architecture",
    "title": "任务记录 · 2026-11-06 参数化工作台与漫游动作 Git 交付",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "06",
      "参数化工作台",
      "与漫游动作"
    ],
    "content": "- 已拉取远端，无需额外合并；提交参数化工作台、漫游跑步资源及 miniload 聚焦调整。 - 本次按要求不运行测试或验证；本地技能锁文件保留不提交，推送结果见本次交付回复。"
  },
  {
    "chunkId": "docs-task-log-2",
    "sourceDoc": "docs/task-log.md",
    "category": "scene_architecture",
    "title": "任务记录 · 2026-11-05 可视化参数化模型工作台",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "可视化参数化",
      "模型工作台",
      ".pa.zip"
    ],
    "content": "- 新增独立 React/Babylon 作者工作台：首页入口、部件与面选择、语义分组、参数表达式、基线几何规则、阵列、贴图定位、区域颜色层、撤销重做、工程 ZIP/本机恢复及兼容模型包导出。三份既有模板按脚本摘要认证，其他脚本仅保留，不自动执行。 - 模型目录增加只读本地目录服务和双击启动器；未覆盖原模型、工厂场景、已安装编辑器或远程模型库。保留既有漫游、相机、版本和任务记录改动，未提交。 - 浏览器核对纸箱宽度 0.18→0.36m、面与矩形区域独立改色、贴花方向/宽高比，以及保存恢复；通用阵列步距与毫米显示转换正确。正式运行时加载生成脚本后尺寸、外观正常，停止后恢复基线。辊道 3.1m 与 26 根滚筒联动；货架层列修改保持货位输出；小车无效尺寸保留上一结果，生成脚本同样报告错误并可恢复。 - 复核表面锚点以创建时三角形为基准：模型宽度放大 1.5 倍时跟随区域同步放大，固定尺寸模式保持原范围；含规则、颜色层和图片的 `.pa.zip` 在重新加载页面后导入，定义与资源完整恢复。375px 窄屏面板可切换，无横向溢出。 - 针对模块接口做了限定类型检查，最终 0 项诊断；未运行全库测试或整包构建。具体格式、使用方式和明确限制见 `docs/parametric-authoring-workb..."
  },
  {
    "chunkId": "docs-task-log-3",
    "sourceDoc": "docs/task-log.md",
    "category": "scene_architecture",
    "title": "任务记录 · 2026-11-05 巡检人物跑姿修正",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "巡检人物跑姿",
      "修正"
    ],
    "content": "- Blender 同帧与完整周期对照显示原前跑脚骨没有实际跨过中线，但身体偏低且两手常同时前伸；前跑下肢换为本地 KayKit Running_B，收敛腿部和骨盆幅度，四向跑共用按支撑相位对齐的原创摆臂。保持碰撞、人物蒙皮和 v1 动作不变，重新标定前跑周期、步幅与接触。 - Blender 按正面和侧面检查周期；现有16项动作相位、蒙皮和轨迹标定检查通过。浏览器正式控制器走→跑→停180帧中走跑混合10帧，停止后碰撞体位移0；Xbot 自动骨架适配成功。未进行真实厂区鞋底漂移/贴地实测和发布 Viewer 验证，未执行全量构建。 - 未提交；保留现有相机、版本及其他并行任务改动。"
  },
  {
    "chunkId": "docs-test-groups-1",
    "sourceDoc": "docs/test-groups.md",
    "category": "scene_architecture",
    "title": "测试分组与覆盖率口径",
    "tags": [
      "test",
      "groups",
      "测试分组与覆",
      "盖率口径"
    ],
    "content": "`npm test` 与 `test:ci` 顺序运行 core：升降动作箭头、digital-twin 单元组、构建分析、开发资源路径、TypeScript 构建恢复、模型参数表达式以及分组 runner 回归。每个原入口保持独立进程与自身并发设置；默认组不代表全仓测试。 `npm run test:integration` 运行 digital-twin 发布集成和升降动作箭头 SOURCE/DIST 场景，保留 Electron 编译前置与 Windows 进程隔离。`npm run test:smoke` 运行完整 scene-capacity 聚合及升降箭头实机路径，内部已有的 editor-performance 不重复安排。 入口及命令逐项登记在 `scripts/test-entry-manifest.json`；P4 保留入场 79 项完整字段并追加治理/领域入口，后续入口以清单为准。`npm run test:entries` 检查名称、命令与分组有效性，遗漏为 0 才通过。清单保留 legacy、build-required、external、manual 分类及逐项原因；分类不是执行证据。真实窗口、安装包、GPU、外部环境和其他兼容入口按需单独运行，不计入 core 通过数..."
  },
  {
    "chunkId": "docs-test-groups-2",
    "sourceDoc": "docs/test-groups.md",
    "category": "cad_units",
    "title": "测试分组与覆盖率口径 · 参数化模型米制验证",
    "tags": [
      "test",
      "groups",
      "测试分组与覆",
      "盖率口径",
      "参数化模型米",
      "制验证",
      "virtual-conveyor",
      "repository-fixtures",
      "babylon_model_root",
      "babylon_asset_model_root",
      "babylon_asset_index_path",
      "babylon_model_filter"
    ],
    "content": "`npm run smoke:model-parameters` 是 `smoke:units` 的参数化环节。默认将内置 `virtual-conveyor`（米）、YZJ（厘米）、Shelf 和 Stacker（毫米）导入一次性临时工程。Node/NullEngine 从导入副本加载 GLB，运行参数脚本并测量默认、自定义、重置再更新、旋转及非均匀缩放后的几何。输出 `repository-fixtures` 及各模型的米制尺寸，结束后清理工程。仓库业务夹具 `npm run smoke:model-parameters:external` 单独核验 12 个业务源包、`Assets/Models` 副本、`.babylon-editor/asset-index.json` 和三个仓库可视夹具。提供 `BABYLON_MODEL_ROOT` 指向模型工程根，缺省路径是仓库旁的 `../3d-models/models`。副本与索引可分别用 `BABYLON_ASSET_MODEL_ROOT`、`BABYLON_ASSET_INDEX_PATH` 指定。设置这些路径或 `BABYLON_MODEL_FILTER` 后，日常入口也按外部审计执行。缺包、路径错误、空值、未知模型和校验不一致均返回非零..."
  },
  {
    "chunkId": "docs-test-groups-3",
    "sourceDoc": "docs/test-groups.md",
    "category": "hybrid_lighting",
    "title": "测试分组与覆盖率口径 · 原生无限远天空与 ENV",
    "tags": [
      "test",
      "groups",
      "测试分组与覆",
      "盖率口径",
      "原生无限远天",
      "空与",
      "env"
    ],
    "content": "- `npm run test:native-skybox`：契约、旧格式迁移、队列共享/取消/会话隔离、源/产物哈希、授权/Junction、缓存租约和运行时状态机。模拟 GPU 用例只证明状态机，不替代下述真实运行。 - `npm run test:native-skybox:webgl`：真实 Chrome/WebGL2 的 HDR→ENV、无限远平移、正交背景、IBL/GI 捕获、A→B→A、失败保留及 context restore。 - `npm run test:native-skybox:ui`：真实 Electron、隔离工程及 profile，操作导入/旋转/分辨率、原图故障与重试、保存重开，并通过真实 preload 导出目录和 ZIP。先 `npm run build:viewer`，入口自身会编译 Electron。 - `npm run test:native-skybox:viewer`：实际生产 Viewer 模板读取 ENV-only 场景，验证请求、交互与像素；先构建 Viewer，不向外部服务发布。 - `npm run test:native-skybox:quality`：同纹理源、分辨率和4096采样的编码A/B；亮暗天空及三种粗糙度金属，误差预算写在脚..."
  },
  {
    "chunkId": "docs-top-view-orthographic-camera-refactor-1",
    "sourceDoc": "docs/top-view-orthographic-camera-refactor.md",
    "category": "cinematics_roam",
    "title": "俯视图状态化 + 正交相机切换重构方案 · 1. 背景与现状",
    "tags": [
      "top",
      "view",
      "orthographic",
      "camera",
      "refactor",
      "俯视图状态化",
      "正交相机切换",
      "重构方案",
      "背景与现状",
      "editorlayout.onsettopview",
      "sceneviewpanel",
      "arcrotatecamera"
    ],
    "content": "当前\"俯视图\"是**一次性事件**，不是状态： - Toolbar \"俯\"按钮 → `EditorLayout.onSetTopView` → store `requestCameraTopView()` 生成一次性请求对象（`CameraTopViewRequest { id }`）→ `SceneViewPanel` 消费请求 → `viewport.setTopView()` 把 `ArcRotateCamera` 的 `alpha = -PI/2`、`beta ≈ 0`。 - 执行完后没有任何状态记录\"当前处于俯视\"；用户无法区分/退出俯视，只能手动旋转回来。 - 相机只有一个 `ArcRotateCamera`（`createEngine.ts:458`），全局无任何正交相机代码。 - 缩放在透视模式下由 `radius` 驱动；正交模式下 `radius` 不影响视觉取景，需要额外映射。 关键文件： | 文件 | 现状 | |------|------| | `src/editor/store/editorStore.ts:164-166, 231, 1530-1547` | `CameraTopViewRequest` 一次性请求/消费模式 | | `src/editor/ui/To..."
  },
  {
    "chunkId": "docs-top-view-orthographic-camera-refactor-2",
    "sourceDoc": "docs/top-view-orthographic-camera-refactor.md",
    "category": "cad_units",
    "title": "俯视图状态化 + 正交相机切换重构方案 · 2. 目标",
    "tags": [
      "top",
      "view",
      "orthographic",
      "camera",
      "refactor",
      "俯视图状态化",
      "正交相机切换",
      "重构方案",
      "目标"
    ],
    "content": "1. **俯视成为一个持久状态**：进入俯视后保持俯视，直到用户显式退出；退出时恢复进入前的轨道位姿。 2. **俯视状态下可切换投影**：透视 ↔ 正交，正交为俯视的主要使用场景（CAD 底图建模）。 3. **最小侵入**：复用现有相机实例与交互链路，不引入第二相机。"
  },
  {
    "chunkId": "docs-top-view-orthographic-camera-refactor-3",
    "sourceDoc": "docs/top-view-orthographic-camera-refactor.md",
    "category": "cad_units",
    "title": "俯视图状态化 + 正交相机切换重构方案 · 3. 核心设计决策",
    "tags": [
      "top",
      "view",
      "orthographic",
      "camera",
      "refactor",
      "俯视图状态化",
      "正交相机切换",
      "重构方案",
      "核心设计决策",
      "projection",
      "camera.mode",
      "arcrotatecamera"
    ],
    "content": "### 3.1 状态模型：两个独立维度 ``` cameraOrientation: 'orbit' | 'top' // 视角朝向状态 cameraProjection: 'perspective' | 'orthographic' // 投影状态 ``` - 俯视（`orientation = 'top'`）与投影（`projection`）解耦。正交虽主要在俯视下使用，但机制上不限制轨道视角下也可用（CAD 编辑器常见行为），实现成本为零。 - 不采用单枚举 `'orbit' | 'top-perspective' | 'top-orthographic'`：两个维度组合扩展性差（后续加前/左/右视图会爆炸）。 ### 3.2 相机实现：同一 ArcRotateCamera 切换 `camera.mode` **不新建第二个相机**。Babylon 的 `ArcRotateCamera` 原生支持： ```ts camera.mode = Camera.ORTHOGRAPHIC_CAMERA; camera.orthoLeft / orthoRight / orthoTop / orthoBottom = ...; ``` 理由： - `scene.activeCamera` 不变 → Gi..."
  },
  {
    "chunkId": "docs-virtual-conveyor-design-1",
    "sourceDoc": "docs/virtual-conveyor-design.md",
    "category": "twin_telemetry",
    "title": "虚拟输送线（Virtual Conveyor）设计文档 · 背景",
    "tags": [
      "virtual",
      "conveyor",
      "design",
      "虚拟输送线",
      "设计文档",
      "背景"
    ],
    "content": "复杂复合模型常承载多个上报设备（单模型多输送段），需要灵活的拆分手段。虚拟输送线是一种编辑器内置模型：长方形平面，从资源库一键放入 3D 场景，运行时行为与真实 conveyor 完全一致（MQTT 刷货→货物平面内移动→与相邻设备交接），在 Inspector 可配 assetCode、cargoOriginDevice、trajectoryDirection 等全部现有 conveyor 绑定项。"
  },
  {
    "chunkId": "docs-virtual-conveyor-design-2",
    "sourceDoc": "docs/virtual-conveyor-design.md",
    "category": "twin_telemetry",
    "title": "虚拟输送线（Virtual Conveyor）设计文档 · 方案选型",
    "tags": [
      "virtual",
      "conveyor",
      "design",
      "虚拟输送线",
      "设计文档",
      "方案选型",
      "conveyorcapable",
      "isconveyormodelasset",
      "datadrivenconfig.device.devtype"
    ],
    "content": "### 方案 A：内置分发模型包（选定） 随编辑器分发一个极简 conveyor 模型包，首次放置时自动导入项目 `Assets/Models`。运行时/driver 零改动，参数化、绑定 UI、发布导出全复用现有链路。 可行性依据（均已代码验证）： - `conveyorCapable` 由 `isConveyorModelAsset` 按 assetCode 名称签名判定（specializedModelAssets.ts:21-36），assetCode 含 \"conveyor\" 即命中 → driver 零改动可用。 - dataDriven 缺失不报错：速度默认 0.3、movement_x、actionMap 均内置兜底（specializedModelAssets.ts:163-225）；surfaceY 缺省回退包围盒顶面（conveyorDriver.ts:1159-1162）；行程回退整机包围盒（:1138-1143）；货物兜底内置 Box（SceneRuntime.ts:4682-4706）。 - Inspector 绑定 UI 门控要求 modelAsset + `dataDrivenConfig.device.devType` 为 specialized（Inspecto..."
  },
  {
    "chunkId": "docs-virtual-conveyor-design-3",
    "sourceDoc": "docs/virtual-conveyor-design.md",
    "category": "cad_units",
    "title": "虚拟输送线（Virtual Conveyor）设计文档 · 模型包构成",
    "tags": [
      "virtual",
      "conveyor",
      "design",
      "虚拟输送线",
      "设计文档",
      "模型包构成",
      "virtual-conveyor.glb",
      "vcconveyorbelt",
      "meta.json",
      "modelparameters",
      "virtual-conveyor.model.ts"
    ],
    "content": "目录 `public/builtin-model-packages/virtual-conveyor/`： | 文件 | 说明 | |---|---| | `virtual-conveyor.glb` | 1×0.05×1 m 扁平长方体，单 mesh 命名 `VCConveyorBelt`（命中 conveyorDriver.ts:1141 兜底正则），一次性脚本生成后提交二进制 | | `meta.json` | `lengthUnit:\"meter\"`；`dataDriven:{device:{devType:\"conveyor\",defaultAssetCode:\"VirtualConveyor\"},cargo:{travel:{axis:\"x\",speed:0.3,nodes:[]}}}`；`modelParameters` 声明 length/width/color 三参数 | | `virtual-conveyor.model.ts` | 参数化脚本：onStart 快照基线 → onUpdate 签名变化时 restoreBaseNodes + 重放（scaleNode 锚定底面拉至 length×0.05×width + 材质乘 color），另写 `contentRoot.me..."
  },
  {
    "chunkId": "docs-warehouse-realtime-lighting-1",
    "sourceDoc": "docs/warehouse-realtime-lighting.md",
    "category": "hybrid_lighting",
    "title": "智慧仓储零 Blender 实时光影方案",
    "tags": [
      "warehouse",
      "realtime",
      "lighting",
      "智慧仓储零",
      "blender",
      "实时光影方案"
    ],
    "content": "更新日期：2026-11-30。 面向**智慧仓储数字孪生**场景，编辑器提供了一套**无需安装 Blender、改图即见效**的纯实时光影方案，涵盖一键氛围预设、三档性能画质、实时屏幕空间接触暗影（SSAO2）、仓储分层阴影过滤与移动设备底盘软影，并保持对历史场景与离线 Cycles 烘焙的完全兼容。"
  },
  {
    "chunkId": "docs-warehouse-realtime-lighting-2",
    "sourceDoc": "docs/warehouse-realtime-lighting.md",
    "category": "hybrid_lighting",
    "title": "智慧仓储零 Blender 实时光影方案 · 为什么智慧仓储推荐使用实时光影",
    "tags": [
      "warehouse",
      "realtime",
      "lighting",
      "智慧仓储零",
      "blender",
      "实时光影方案",
      "为什么智慧仓",
      "储推荐使用实",
      "时光影"
    ],
    "content": "1. **货架密集细碎**：立库横梁与立柱数量庞大，离线烘焙需要展开海量光照 UV，极易触发图集预算上限或远景条纹闪烁。 2. **设备与货物高动态**：AGV、RGV、堆垛机、穿梭车与动态托盘持续移动，静态间接光贴图无法覆盖实时位移的货物；实时光影能够让设备走到哪里，投影与接触暗影就跟到哪里。 3. **即改即看与零部署门槛**：实施人员调整货架布局、开关屋顶或修改灯光角度后立即生效，团队成员与发布包均无需额外安装或配置 Blender 路径。"
  },
  {
    "chunkId": "docs-warehouse-realtime-lighting-3",
    "sourceDoc": "docs/warehouse-realtime-lighting.md",
    "category": "hybrid_lighting",
    "title": "智慧仓储零 Blender 实时光影方案 · 快速上手（10 秒完成配光）",
    "tags": [
      "warehouse",
      "realtime",
      "lighting",
      "智慧仓储零",
      "blender",
      "实时光影方案",
      "快速上手",
      "10",
      "秒完成配光",
      "warehousebright.env",
      "warehousedark.env",
      "sangiuseppebridge.env"
    ],
    "content": "打开右侧**场景属性 → 光照与阴影**面板： 1. **选择一键仓储氛围**： - **明亮洁净仓**（推荐默认）：中性白顶光 + 柔和浅灰地坪反弹补光 + 内置 `warehouseBright.env` 环境贴图 + ACES 色调映射 + 半分辨率 SSAO2，默认关闭离线烘焙。 - **科技暗黑大屏**：冷调深蓝底色 + 内置 `warehouseDark.env` 环境贴图 + 轻雾层次 + 保留模型自发光，突出 AGV 轨迹与货位告警高亮。 - **室外物流园区**：高角度日光主光 + 天空盒 + 160 米级联阴影范围。 - **Babylon 默认**：使用 Babylon.js 官方内置 `sanGiuseppeBridge.env` 环境贴图、原始显示基线（关闭 SSAO2、雾效与 ACES 调色）及针对 PBR 地面阴影加深校准的主光/补光/环境光能量比，可随时从仓储预设一键还原经典观感并保持清晰地面投影，同时保留既有规则与已保存烘焙资产。 2. **切换性能画质档位**： - **流畅**：`performance` 阴影（自动拟合深度范围）+ **仅地面接收阴影**（若场景无独立环境底座或地面图元则自动回退全场景接收，防止投影消失）+ **跳过小货物与细件投影** + ..."
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-1",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证"
    ],
    "content": "> 2026-10-14 夹具位置更新：当前资源位于 tests/fixtures/model-packages/yzj-assets，验证页位于 tests/fixtures/model-packages。下文保留历史路径；新运行使用 `/tests/fixtures/model-packages/<原HTML名>`，生产验证构建输出仍为 `output/playwright/yzj-production-dist`。"
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-2",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · 目标与边界",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "目标与边界",
      "directionarrowimage",
      "yzj.glb"
    ],
    "content": "2026-07-21 按用户参考图片重设 YZJ 一体式顶升移载的主参数，同时保留既有 MQTT、方向箭头和旧场景兼容： - 主参数默认值：`length = 1.8276`、`width = 1.0621`、`height = 0.6478692`、`bodyColor = #387368`。 - 辊筒框架：`rollerFramePosition = 0.1576491`、`rollerFrameLength = 1.021932`。 - 电机与辊筒：`motorPosition = 0.1814833`、`rollerDensity = 0.6`。 - 布尔参数：`showLegA/showLegB/showMotor/rollerSkin = true`。 - `directionArrowImage` 继续作为运行兼容 texture 参数保留在面板末尾，避免 MQTT 方向箭头失去内置图片解析。 - `YZJ.glb` 不修改；腿 A/B、电机和辊轮皮均从单体 Mesh 的三角形连通组件中识别。"
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-3",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · 模型包与文件一致性",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "模型包与文件",
      "yzj.glb",
      "yzj.model.ts",
      "meta.json"
    ],
    "content": "- 源模型包：`C:\\Users\\WY\\Desktop\\models\\YZJ` - 项目资产副本：`C:\\Users\\WY\\Desktop\\models\\Assets\\Models\\YZJ` - 浏览器视觉夹具：`C:\\temp\\babylon-3d-plus\\output\\playwright\\yzj-assets` - 原始模型：`YZJ.glb` - 参数脚本：`yzj.model.ts` - 参数元数据：`meta.json` 当前指纹： | 资源 | SHA256 | | --- | --- | | 三份 `yzj.model.ts` 与浏览器 `yzj.model.txt` | `fa8dbe410026779a84bcf9963b638525c686240e3f991578625df5f71b3c0648` | | 三份 `meta.json` | `fc88072b2da050c5065ba7d60ecc1ee475e8779cd2be7411a7af20ae785071a7` | | 三份 `YZJ.glb` | `5c400bb95afa24a035662e30ba21bca76cf5f7723fa6aceabe23aaee3c951ccb` | | 内置方向箭头 PNG | ..."
  },
  {
    "chunkId": "docs---1",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "scene_architecture",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线"
    ],
    "content": "编制日期：2026-10-24 文档性质：持续更新的进度盘点与实施路线，最新核对日期 2026-10-25。第一期方案见 全项目渲染光照烘焙加载优化方案，实施记录见 第一期实施记录。历史工厂数字来自已有报告；本轮检查和单次真实 GLB 运输测量见 0.2，不能混作新的工厂性能结果。"
  },
  {
    "chunkId": "docs---2",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "twin_telemetry",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 0. 一句话结论",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "一句话结论"
    ],
    "content": "第一期的 Q0 已在本地验收通过；Q1 中能做到严格等价的部分也已交付。工厂场景（Intel UHD630、2560×1440、原 MQTT 回放）的 FPS 从约 5.7 提升到约 6.8，但卡顿依旧，P95 帧间隔约 415 ms。 在“对外置脚本和 Babylon 公开 API 的观察次数与顺序都严格等价”这一合同下，剩余的主线程工作大多是合同本身要求执行的。连续多轮内核级尝试（物化、memo、Set 惰性分配、字节比较展开、绑定失效归因）都没有可复现的净收益，并已按规则止损。 因此第二期分成两条路线： - **不需要改合同、现在就能做的**：真实 GPU 计时、未覆盖场景的验证、打开耗时、无损资产治理、剩余严格等价的 Q2 项、工程收尾。 - **需要用户决策、但能突破上限的**：调整“观察次数”契约、模型脚本能力声明、外置 LED 脚本资产侧优化，以及档位 B 渲染选项。 ---"
  },
  {
    "chunkId": "docs---3",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "scene_architecture",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 0.1 第二期执行进度（2026-10-24 起）",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "第二期执行进",
      "2026"
    ],
    "content": "| 项 | 状态 | 结果 | | --- | --- | --- | | E6 CI 收尾 | 本地 CI 通过；关闭候选保留 | 先前完成 Viewer 契约与清单漂移修复；本轮修复 Node 22 下天空盒同步 require 提前读取 ESM 导出的问题，天空盒 157/157，CI 816 通过、1 条外部 EXR 条件跳过。候选移除未获决策，仍保持关闭 | | D3 脚本写法扫描器 | 已完成 | `scripts/scan-model-script-patterns.mjs`（`npm run scan:model-scripts`），7 项单元回归；只读，不改脚本。对仓库内 4 个脚本扫描：逐帧强制矩阵 45 处、逐帧全场/祖先遍历 13 处 | | E1 GPU 计时 | 已完成探针，结论修正 | 见下“E1 修正” | | D1 决策 | 已批准（2026-10-24） | 框架读取脚本配置的次数/时机不再属于契约；脚本提供的数据值与有意副作用仍受保护 | | N1 无消费者不收集 | 已实现（本地回归通过） | `SceneLightingRuntime.hasClassificationConsumer`：无阴影、无 GI 结果/状态、无调试预览、无待恢复代理时，帧内不收集..."
  },
  {
    "chunkId": "docs---1",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "scene_architecture",
    "title": "全项目渲染、光照、烘焙与加载优化方案",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案"
    ],
    "content": "编制日期：2026-10-23 文档性质：方案与计划。本次只核查源码与既有记录并编写文档，未修改代码、未运行构建或性能采样。文中行号对应编制时的工作区，实施前须按函数名重新定位。 > 进度与后续：第一期实施状态及第二期路线见 全项目优化方案（第二期）。"
  },
  {
    "chunkId": "docs---2",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "scene_architecture",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 0. 定位、契约与约定",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "定位",
      "契约与约定",
      "skippointermovepicking",
      "project-optimization-plan.md"
    ],
    "content": "### 0.1 与既有方案的关系 本方案只补充现有文档未覆盖、或已识别但未立项的优化，不重复以下已完成/在途工作： | 已有工作 | 状态 | 本文处理 | | --- | --- | --- | | 项目专项优化方案 P1/P3/P4 | 已完成 | 不重复 | | 同上 P2-R1～R5（关闭态旁路、CPU 热点、打开关键路径、动静合批试点、验收） | R0 完成，R1～R5 待实施 | 仅引用；全量同步分批、打开关键路径、动静合批归 P2-R | | 极致性能优化方案 / 实施记录 | 漫游碰撞、人物生命周期、逐帧诊断已落地 | 不重复 | | 帧开销第二轮、光照失效结果 | 已交付，450 ms 分类卡顿未解决 | 本文 L1～L5 直接针对其剩余问题 | | 货物预取 | 已交付，不含对象池 | 本文 LD5 补对象池 | | Babylon 性能指南审计 | 已否决全局 `skipPointerMovePicking` 等 | 本文 R4 只给出有条件方案 | ### 0.2 不可变契约（主路线） 沿用 `project-optimization-plan.md` 第一章：保持 WebGL2、MSAA/FXAA、stencil、GlowLayer 与选中描边、分辨率/DPR、完整几何与..."
  },
  {
    "chunkId": "docs---3",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "hybrid_lighting",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 1. 现状瓶颈总览",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "现状瓶颈总览",
      "getsources"
    ],
    "content": "| # | 瓶颈 | 实测证据 | 代码位置 | 类型 | | --- | --- | --- | --- | --- | | 1 | 光照分类全量收集 | 60 s 内约 95 次 `getSources`，单次 300–535 ms，累计约 30 s；37 次来自 UI 轮询 | `EnvironmentAndSkyboxController.ts:409-435`、`useSceneLightingPreview.ts:184-197` | CPU | | 2 | 阵列宿主挂起/恢复产生 Mesh 事件 | 60 s 内 2,040 次 removed、2,051 次 added | `ModelAssetRuntimeController.ts:339-368`（suspend/restore） | CPU | | 3 | GI 生效后每帧静态校验 | 每帧对全部静态源生成材质指纹字符串、强制 `computeWorldMatrix(true)`、哈希灯光环境 | `SceneLightingRuntime.ts:779-822`、`lightingRuntimeCapture.ts:115-124` | CPU | | 4 | 混合阴影每帧签名拼接 | 每个静态投射体每帧 join 16..."
  },
  {
    "chunkId": "docs---1",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "109f827",
      "9.12.0"
    ],
    "content": "日期：2026-10-26 对象：`F:\\babylon-3d-plus`，ZENDING 3D EDITOR 0.4.2 代码基线：本次读取时 Git HEAD `109f827`；`@babylonjs/core` 声明 `^9.12.0`，本地安装版本 `9.12.0`。 文档性质：第 1–8 节保留整改前的实现审查、历史证据与处理建议；其中“当前”指初次评估基线。用户随后授权按方案整改，实施状态与新验证见第 9 节，不能用旧风险描述代替修改后的实际行为。"
  },
  {
    "chunkId": "docs---2",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 1. 结论与证据边界",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "结论与证据边"
    ],
    "content": "| 用户关心的问题 | 本次结论 | 可信边界 | | --- | --- | --- | | 烘焙后是否提高性能 | **不能保证，也没有足够证据认定当前场景已经提高帧率。** 当前实现主要离线生成静态间接光和环境漫反射；直接光、高光、反射及动态阴影继续运行。增加光照贴图、派生几何、有效性检查和探针采样后，帧率可能上升、持平或下降。 | 计算路径已由代码确认；具体收益需要同场景、同设备的独立对照。烘焙计算变快、画面变好，都不等于运行帧率提高。 | | 大场景为何在烘焙时崩溃 | **当前捕获、编码和 IPC 链路存在明确的大场景内存放大风险。** 用户补充现象为“点击预检或开始后，尚未明显进入计算”，因此优先排查 renderer 捕获和传输，而非先归因于 Cycles 显存不足。 | 这是最高优先级的工作假设，尚无本次事故的进程退出原因、调用栈或内存转储，不能认定唯一根因。 | | 是否已有对应历史证据 | 有。历史完整环境案例在“显式预检后再次捕获”路径上，renderer 堆观察值达到 `2,285,073,053 B`，超过该检查脚本预先设定的 `2 GiB` 限额后正常取消，尚未进入 Cycles。 | **历史受控取消不是编辑器真实崩溃；2 GiB 是该次检查预算，不是 Electr..."
  },
  {
    "chunkId": "docs---3",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 2. 当前烘焙实际做了什么",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "当前烘焙实际",
      "做了什么"
    ],
    "content": "### 2.1 端到端流程 ```mermaid flowchart TD A[光照与烘焙管理器：预检或开始] --> B[renderer：分类、签名、完整几何和纹理捕获] B --> C[几何 Float64 / Uint32 二进制编码、纹理 URL 去重] C --> D[Electron IPC：主进程解码并校验] D --> E{请求类型} E -->|预检| F[返回面积、图集、探针和输入预算估计] E -->|开始| G[任务暂存、独立 Blender 子进程] 关键点：**当前预检不是低成本的元数据检查，而是先完整捕获，再估算。** 入口 `preflightLightingBake()` 先调用 `captureBakeInput()`，再编码并通过 IPC 请求预检；正式开始会重新捕获。两次捕获之间没有可证明的 GC 完成屏障，前一次垃圾未回收时可能叠加峰值。[S1–S3] ### 2.2 烘焙与实时渲染的职责 | 项目 | 当前处理方式 | 对性能的含义 | | --- | --- | --- | | 静态间接光 | Blender/Cycles 离线求解，保存 RGBM 光照图 | 避免在运行时求解同等复杂的多次反弹，但原场景未必原本就启用了同等实时 GI，因此不能直接计..."
  },
  {
    "chunkId": "docs---1",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器极致性能优化方案与实施计划",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "82b8c80",
      "9.12.0"
    ],
    "content": "编制日期：2026-09-11 核查基线：`C:\\temp\\babylon-3d-plus`，Git 提交 `82b8c80`，本机 Babylon.js `9.12.0`。 文档性质：方案与计划。首次编制仅核查代码、配置及已有文档；后续实施与验证见 实施记录。"
  },
  {
    "chunkId": "docs---2",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 1. 目标、范围与基本判断",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "目标",
      "范围与基本判"
    ],
    "content": "本方案覆盖四项工作：加快编辑器打开项目场景和本地场景；提升完整场景的 FPS 与操作流畅度；优化手动漫游及人物模型；查明接入数据、开启动作后的 FPS 下降原因并制定优化措施。 总体路线为：**先建立真实业务场景基线，再消除重复准备、重复扫描和无效更新，最后按 CPU、GPU、网络、内存的实测瓶颈分别优化。** 优先扩展现有加载器、缓存、合批、漫游和性能报告，不新增另一套运行时。 “极致性能”不能解释为任意硬件、任意模型规模下保证 60 FPS。完整原模型的几何、像素、骨骼和透明效果都有成本；优化目标必须绑定硬件、场景版本、镜头路线、分辨率与动作规模。接入数据后的下降也不能直接归因于 MQTT 或动画算法，必须区分消息处理、脚本更新、货物管理、渲染提交和 GPU 工作量。 ### 1.1 不可改变的兼容边界 | 范围 | 必须保留的行为 | | --- | --- | | 打开逻辑 | 保留中台项目、项目目录、本地场景文件、最近场景的入口区别；不擅自改变默认打开内容、项目绑定与历史版本选择规则 | | 模型同步 | 保留普通、组合、环境模型的权威来源确认、稳定资源 ID、包内路径匹配、修订检查、下载校验和事务替换；既有强制重新下载/覆盖入口不能被普通缓存命中绕过 | | 本地场景 | 已配置中台时..."
  },
  {
    "chunkId": "docs---3",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 2. 当前实现与优化切入点",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "当前实现与优",
      "化切入点",
      "82b8c80",
      "sharedmodelassetcache.ts"
    ],
    "content": "下表路径相对仓库根目录。行号用于本次核查定位，实施时按函数名重新确认。部分本机源文件无法直接作为文本读取，本次通过无对应未提交差异的 `git show HEAD:<path>` 核查；这类文件以 `82b8c80` 快照为依据，实施前仍需重新检查工作区。 | 模块 | 当前已存在的能力 | 本轮应继续研究的内容 | | --- | --- | --- | | `src/editor/panels/ProjectPanel.tsx` | 先完成模型资源事务，再放行初次 Runtime 初始化；本地最新模型同步后恢复其他依赖 | 同事务查询/校验去重，跨进程阶段耗时，避免重复快照和索引准备 | | `electron/ipc/dataPlatformProjectService.ts` | 项目包处理、资源匹配与同步、差异保护；普通/组合有界并行与环境并行准备 | 下载、解压、校验、物化的关键路径；共享索引锁范围；保留强制覆盖语义 | | `src/runtime/babylon/AssetLoadScheduler.ts`、`SharedModelAssetCache.ts` | 普通模型加载并发控制、共享不可变源、独立工作实例；空闲模板已有 16 项/128 MiB 预算 | 命中率、等待时间、..."
  }
];
