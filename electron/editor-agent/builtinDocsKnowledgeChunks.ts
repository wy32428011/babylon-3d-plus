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

export const COMPILED_BUILTIN_DOCS_COUNT = 64;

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
    "chunkId": "docs-agv-dxf-import-spec-4",
    "sourceDoc": "docs/agv-dxf-import-spec.md",
    "category": "cad_units",
    "title": "AGV 地图 DXF 导入与修正规范 · 3. 数量与体量上限",
    "tags": [
      "agv",
      "dxf",
      "import",
      "spec",
      "地图",
      "导入与修正规",
      "数量与体量上",
      "nodes",
      "tracks",
      "points",
      "stations",
      "128"
    ],
    "content": "| 项目 | 上限 | | --- | --- | | 路网节点数（`nodes`） | `4,096` | | 路线数量（`tracks`） | `8,192` | | 单条路线折线顶点数（`points`） | `2,048` | | 业务站点数量（`stations`） | `4,096` | | 编号 / 名称单字段长度 | `128` 字符 | | 单次解析几何内存预算 | `2 GiB` | ---"
  },
  {
    "chunkId": "docs-agv-dxf-import-spec-5",
    "sourceDoc": "docs/agv-dxf-import-spec.md",
    "category": "cad_units",
    "title": "AGV 地图 DXF 导入与修正规范 · 4. 新 DXF 改图与修正标准流程（Checklist）",
    "tags": [
      "agv",
      "dxf",
      "import",
      "spec",
      "地图",
      "导入与修正规",
      "改图与修正标",
      "insert",
      "explode",
      "circle",
      "polyline",
      "lwpolyline"
    ],
    "content": "拿到一份新的或第三方 DXF 图纸后，按以下顺序修正： 1. **格式与实体清理** - 用 CAD 软件打开，确认全部路网内容位于**模型空间**。 - 检查 `$INSUNITS` 单位设置（通常设为毫米 `4`），确保与图纸实际尺寸一致。 - 若节点、路线或站点被打包在块（Block / `INSERT`）中，先执行炸开（`EXPLODE`）还原为顶层 `CIRCLE`、`POLYLINE`/`LWPOLYLINE`、`TEXT`/`MTEXT`。 - 另存为标准 **ASCII 文本 `.dxf`**（推荐 AutoCAD 2018 / AC1032 或更低 ASCII 版本）。 2. **图层归类与重命名** - 路网点位圆 → `Ndc8_Point`，路网点位编号 → `Ndc8_PointID`。 - 业务站点圆 → `Ndc8_Activity_<业务类型>`，站点编号 → `Ndc8_Activity_<业务类型>ID`，站点名称（如有）→ `Ndc8_Activity_<业务类型>Name`。 - 行驶路径折线 → `Ndc8_<路线名>`，路径编号 → `Ndc8_<路线名>ID`。 - 建筑墙体、货架、文字说明、箭头以外的辅助线 → 使用**非 `Ndc8_` 前缀**图..."
  },
  {
    "chunkId": "docs-agv-dxf-import-spec-6",
    "sourceDoc": "docs/agv-dxf-import-spec.md",
    "category": "cad_units",
    "title": "AGV 地图 DXF 导入与修正规范 · 5. 导出 JSON 结构参考（Schema v1）",
    "tags": [
      "agv",
      "dxf",
      "import",
      "spec",
      "地图",
      "导入与修正规",
      "导出",
      "json"
    ],
    "content": "```json { \"schemaVersion\": 1, \"id\": \"agv-map-id\", \"name\": \"地图名称\", \"nodes\": [ { \"id\": \"15\", \"name\": \"15\", \"x\": 171.25, \"y\": 358.303 }, { \"id\": \"16\", \"name\": \"16\", \"x\": 168.25, \"y\": 358.303 } ---"
  },
  {
    "chunkId": "docs-agv-dxf-import-spec-7",
    "sourceDoc": "docs/agv-dxf-import-spec.md",
    "category": "cad_units",
    "title": "AGV 地图 DXF 导入与修正规范 · 6. 常见报错与排查对照",
    "tags": [
      "agv",
      "dxf",
      "import",
      "spec",
      "地图",
      "导入与修正规",
      "常见报错与排",
      "查对照",
      "ndc8_point",
      "ndc8_pointid",
      "circle",
      "ndc8_"
    ],
    "content": "| 现象 / 报错信息 | 常见原因 | 修正方法 | | --- | --- | --- | | `DXF 中未找到 NDC8 路网点位和路线` | 图层未按 `Ndc8_*` 命名、图元在图纸空间或被块引用包裹 | 将路网图元移至模型空间、炸开块，并按 2.1 节重命名图层 | | `NDC8 点位圆与编号数量不一致，无法确定点位 ID` | 手动删改了圆或文字，未同步处理配对项 | 核对 `Ndc8_Point` 与 `Ndc8_PointID` 数量并按顺序补齐 | | `NDC8 图中有圆心重合的点位，无法唯一匹配路线端点` | 同一坐标存在重复的 `CIRCLE` | 删除重叠的多余圆及对应编号文字 | | `NDC8 图层「...」缺少对应的路线编号` | 存在 `Ndc8_*` 折线层但没有同名 `*ID` 层（常见于误把辅助线命名为 `Ndc8_*`） | 若为路线则补齐 `*ID` 层；若仅为底图辅助线则改用非 `Ndc8_` 前缀或移至 `Ndc8_DrawingLine` | | `NDC8 图层「...」的有效路线中心线（X）与编号数量（Y）不一致` | 某条折线首尾未精确捕捉到节点圆心，或增删折线未同步增删编号 | 用圆心捕捉修正折线首尾端点，并保持折线与编号一一对应 ..."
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
    "chunkId": "docs-agv-map-4",
    "sourceDoc": "docs/agv-map.md",
    "category": "cad_units",
    "title": "AGV 产生器与地图数据接口 · 第一版 JSON 契约",
    "tags": [
      "agv",
      "map",
      "产生器与地图",
      "数据接口",
      "第一版",
      "json",
      "契约",
      "businesstype",
      "pickup",
      "dropoff",
      "station",
      "charging"
    ],
    "content": "导出的地图使用下列结构。坐标必须是有限数值；节点、轨迹 ID 在同一地图内唯一；轨迹端点必须引用已声明节点。 ```json { \"schemaVersion\": 1, \"id\": \"factory-line-1\", \"name\": \"一号产线 AGV 地图\", \"nodes\": [ { \"id\": \"P01\", \"name\": \"取货点\", \"businessType\": \"pickup\", \"x\": 0, \"y\": 0 }, { \"id\": \"P02\", \"name\": \"卸货点\", \"businessType\": \"dropoff\", \"x\": 12, \"y\": 8 } 字段约定： - `businessType` 是可选业务分类字符串，当前预置示例使用 `pickup`、`dropoff`、`station`、`charging`、`waiting`；渲染不依赖该分类。 - `bidirectional` 表示路线是否允许反向通行；缺省或 `false` 按 `fromNodeId → toNodeId` 单向处理。它不影响轨迹显示，但参与任务最短路径计算。 - `points` 是可选的完整有序折线，至少两个点，适合 CAD 中的多段线。省略时使用 `fromNodeId`、`toNod..."
  },
  {
    "chunkId": "docs-agv-map-5",
    "sourceDoc": "docs/agv-map.md",
    "category": "cad_units",
    "title": "AGV 产生器与地图数据接口 · AGV MQTT 位姿驱动",
    "tags": [
      "agv",
      "map",
      "产生器与地图",
      "数据接口",
      "mqtt",
      "位姿驱动",
      "devicetype",
      "datadriven.device.devtype",
      "agv_xxx",
      "modelasset"
    ],
    "content": "设备模型的 `deviceType` 或模型包 `dataDriven.device.devType` 声明为 `agv`/`agv_xxx` 后，模型 Inspector 会显示「数据驱动」并复用同一 AGV 位姿驱动；快照仍按原始协议类型精确匹配。旧场景只有 `modelAsset.deviceType='agv'` 时也会补建默认绑定，不要求重新导入模型。 标准配置流程：拖入 AGV 模型并校准、隐藏模板实例 → 创建 AGV 产生器并关联模板、选择地图和点击事件 → 运行预览接收 MQTT。产生器只在运行态创建动态设备，隐藏模板自身不参与设备驱动。 - 默认模板和条件规则模板都从场景实例中选择，模板必须带 `modelAsset`，最终设备类型必须是 `agv` 或以 `agv` 开头（例如 `agv_forklift`，大小写不敏感）；非 AGV 实例不会出现在下拉选项中，旧配置引用失效时会在面板和运行日志中提示。 - 「条件模板规则」复用模型生成器的属性名/属性值匹配方式：按列表顺序取第一条命中，属性名读取标准快照 `fields`，也支持顶层 `sourceId`、`deviceType`、`assetCode`；数字、布尔值和字符串统一转为字符串并去除首尾空格后精确比较。规则模板留..."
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
    "chunkId": "docs-alarm-reference-effects-4",
    "sourceDoc": "docs/alarm-reference-effects.md",
    "category": "twin_telemetry",
    "title": "报警管理器参考图外观 · 本地验证",
    "tags": [
      "alarm",
      "reference",
      "effects",
      "报警管理器参",
      "考图外观",
      "本地验证",
      "alarmmanagerruntime",
      "result-focused.json",
      "result.json"
    ],
    "content": "运行配置回归： ```powershell node --test tests/editor/alarmReference.test.mjs ``` 运行真实浏览器回归： ```powershell node scripts/smoke-alarm-reference.mjs ``` 浏览器脚本使用独立 Vite 缓存和动态端口，逐项向实际 `AlarmManagerRuntime` 提交经 MQTT `p/v` 解析的消息，检查像素、动画帧、正常设备隔离、设备移动跟随、点位保持和解除后的资源释放。另通过真实编辑器控件完成模型目标拖放、十二项样式选择、属性修改、保存重开及预览。 已有一次完整通过记录后，修改部分效果可定向复核，例如： ```powershell node scripts/smoke-alarm-reference.mjs --kinds=light-pillar,ripple-ring,alarm-zone --skip-editor ``` 定向结果写入 `result-focused.json`，保留完整回归的 `result.json`；总览组合当前逐项截图，避免重复执行未受影响的编辑器路径。 结果与逐项画布截图输出到 `output/playwright/alarm-ref..."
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
    "chunkId": "docs-architecture-4",
    "sourceDoc": "docs/architecture.md",
    "category": "scene_architecture",
    "title": "ZENDING 3D EDITOR 整体架构 · 3. 源码分层与模块职责",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "源码分层与模",
      "块职责",
      "window.editorapi"
    ],
    "content": "| 路径 | 层次 | 主要职责 | | --- | --- | --- | | `electron/main.ts` | 桌面入口 | 单/多实例、窗口、导航限制、GPU 策略、协议和 IPC 注册、退出清理 | | `electron/preload.cts` | 进程桥接 | 向可信主页面暴露 `window.editorApi`，不开放通用 Node 能力 | | `electron/preload.ts` | 桥接类型来源 | 与 CTS 入口保持同一 API 形状，供类型检查和编译链使用 | | `electron/types.ts` | IPC 合同 | 请求、响应、进度、资产和发布数据结构 | | `electron/shared/` | 跨进程共享合同 | 场景版本、光照、组合、资源身份、同步计划、发布与追踪等纯逻辑 | | `electron/ipc/` | 桌面应用服务 | 场景文件、资产授权、数据中台、MQTT、烘焙、导出、发布、更新等 | | `electron/lighting-bake/` | 外部计算脚本 | Cycles 烘焙、Mip、编码和预处理缓存 Python 脚本 | | `src/editor/model/` | 领域模型 | `SceneDocumen..."
  },
  {
    "chunkId": "docs-architecture-5",
    "sourceDoc": "docs/architecture.md",
    "category": "twin_telemetry",
    "title": "ZENDING 3D EDITOR 整体架构 · 4. 桌面进程与安全边界",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "桌面进程与安",
      "全边界",
      "window.editorapi"
    ],
    "content": "### 4.1 Electron 主进程 `electron/main.ts` 是桌面能力唯一聚合入口，负责： 1. 解析实例模式和 `zending3d://` 深链； 2. 配置高性能 GPU、软件渲染禁用策略和生产环境 GPU 相关开关； 3. 注册 `editor-asset://` 安全协议； 4. 注册项目、资源、MQTT、光照烘焙、导出、发布、更新等 IPC； 5. 创建带 `contextIsolation: true`、`nodeIntegration: false` 的主窗口； 6. 开发态加载 Vite URL，生产态加载 `dist/index.html`； 7. 在窗口关闭和应用退出时确认未保存修改并回收长任务。 所有需要文件系统、系统对话框、外部进程或桌面网络能力的 renderer 功能，都应沿用这条路径，而不是在 React 中引入 Node API。 ### 4.2 受控 IPC `electron/preload.cts` 只暴露命名明确的 `window.editorApi` 方法。主进程通过 `electron/ipc/trustedEditorIpc.ts` 对 IPC 调用做统一来源检查： - 调用必须来自已登记窗口的主 frame； - 当前 URL ..."
  },
  {
    "chunkId": "docs-architecture-6",
    "sourceDoc": "docs/architecture.md",
    "category": "twin_telemetry",
    "title": "ZENDING 3D EDITOR 整体架构 · 5. 场景领域模型与编辑状态",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "场景领域模型",
      "与编辑状态",
      "name",
      "entityids",
      "entities",
      "selectedentityid",
      "mqttconfig"
    ],
    "content": "### 5.1 SceneDocument `src/editor/model/SceneDocument.ts` 定义场景根对象： - `id`、`name`； - `entityIds`：稳定的层级遍历顺序； - `entities`：以实体 ID 为键的 Entity 字典； - `selectedEntityId`：编辑选择字段，成功加载时重置； - `mqttConfig`、`fetchConfig`； - `sceneSettings`：相机、灵敏度、环境、天空盒、区域视角、开场、模型入场、光照、外观和历史回放等。 Entity 由 `parentId` / `childrenIds` 组织层级，通过 `components` 组合能力。组件覆盖： - Transform、基础 Mesh、模型资产、灯光和相机； - CAD 参考、虚拟定位线框、天空盒和大屏； - 模型生成器、设备/AGV/涂装线产生器； - 遥测绑定、设备零件、组合实例和阵列实例； - POI 特效、图表立标、告警、点击事件、自动巡检和漫游出生点。 Hierarchy 文件夹主要是组织和显隐/锁定分组，不是通用父子 Transform 继承系统。 ### 5.2 单一 Store 与 slices `src/edito..."
  },
  {
    "chunkId": "docs-architecture-7",
    "sourceDoc": "docs/architecture.md",
    "category": "cinematics_roam",
    "title": "ZENDING 3D EDITOR 整体架构 · 6. Babylon 运行时",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "babylon",
      "运行时",
      "createengine.ts",
      "sceneruntime",
      "scenedocumentcontroller",
      "modelassetruntimecontroller",
      "modelparameterbindingcontroller"
    ],
    "content": "### 6.1 视口与运行时门面 `createEngine.ts` 创建 Engine、Scene、ArcRotateCamera、网格地面、相机控制和渲染循环，并提供： - 上下文丢失/恢复与渲染异常状态； - 聚焦、跟随、标准六面视角、透视/正交切换； - 硬件加速校验； - 自适应分辨率等显式会话选项； - 可选 WebGPU 初始化及失败后的完整 WebGL 回退。 默认和完整业务路径仍是 WebGL。WebGPU 只在显式请求且场景能力兼容时启用；运行预览、光照管理和未纳管的材质/脚本能力会回到 WebGL。 `SceneRuntime` 是 Editor 与 Viewer 共用的运行时门面，负责构造、协调和释放各领域 Controller。`SceneDocumentController` 保存的是“最近同步快照”，用于差异判断，不是另一份可持久化业务权威。 主要 Controller 分组如下： | 领域 | 代表模块 | | --- | --- | | 文档与模型 | `SceneDocumentController`、`ModelAssetRuntimeController`、`ModelParameterBindingController` | | 阵列与变体 | `Mode..."
  },
  {
    "chunkId": "docs-architecture-8",
    "sourceDoc": "docs/architecture.md",
    "category": "cad_units",
    "title": "ZENDING 3D EDITOR 整体架构 · 7. 实时数据与运行预览",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "实时数据与运",
      "行预览"
    ],
    "content": "### 7.1 编辑态与预览态 运行预览不是另存一份场景，也不是重新创建一套编辑器： 1. Store 校验 MQTT、环境、CAD 和烘焙状态； 2. 切换到 `runtimeMode = 'preview'`，禁用编辑命令和 Gizmo； 3. `SceneRuntime.beginTelemetryPreview()` 捕获模型基线并启动生成器/遥测逻辑； 4. 连接真实 MQTT 或启动本地模拟器； 5. 退出时停止输入、清除动态产物并恢复预览前模型基线。 Viewer 没有编辑态，但复用同一个 SceneRuntime 的遥测、生成器、光照和交互能力。 ### 7.2 MQTT 数据流 ```mermaid flowchart LR Config[SceneDocument.mqttConfig] --> Adapter{运行环境} Adapter -->|Electron| MainIPC[mqttIpc.ts<br/>主进程 mqtt.js] Adapter -->|Browser / Viewer| BrowserClient[MqttTelemetryClient<br/>MQTT over WebSocket] Adapter -->|本地模拟| Simulator[Stack..."
  },
  {
    "chunkId": "docs-architecture-9",
    "sourceDoc": "docs/architecture.md",
    "category": "scene_architecture",
    "title": "ZENDING 3D EDITOR 整体架构 · 8. 资源、数据中台与工程会话",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "资源",
      "数据中台与工",
      "sharedresources"
    ],
    "content": "### 8.1 本地工程布局 典型工程包含： ```text <project>/ ├─ .babylon-editor/ │ ├─ asset-index.json │ ├─ data-platform-binding.json │ └─ 其它同步、发布或暂存数据 ├─ Scenes/ │ └─ *.scene.json 资产索引记录模型包、修订、源单位、脚本、参数和来源。数据中台项目默认写入所选工作区的 `Projects/{projectId}`，可复用资源写入 `SharedResources`；安装态默认工作区位于 Electron `userData/data-platform-workspace`，避免写入只读安装目录。 最近项目、最近场景、数据中台配置、更新状态和本机 Blender 配置属于应用/用户数据，不属于场景文档。 ### 8.2 数据中台打开与同步 主进程承担项目打开事务： 1. 根据项目 ID 解析本地工程目录和共享缓存目录； 2. 下载并安全解压 SOURCE 工程包； 3. 校验目录结构、场景版本、入口 manifest 和资源； 4. 将包内引用重定位到本地目录； 5. 通过 staging、备份和原子提升写入工程，失败时回滚； 6. 本地与远端内容不同时保留 ..."
  },
  {
    "chunkId": "docs-architecture-10",
    "sourceDoc": "docs/architecture.md",
    "category": "cad_units",
    "title": "ZENDING 3D EDITOR 整体架构 · 9. 光照、天空盒与离线烘焙",
    "tags": [
      "architecture",
      "zending",
      "3d",
      "editor",
      "整体架构",
      "光照",
      "天空盒与离线",
      "shadowgenerator",
      "cascadedshadowgenerator",
      "lightingbakemanager"
    ],
    "content": "### 9.1 职责分工 - Babylon 原生灯光、ENV/IBL、`ShadowGenerator` / `CascadedShadowGenerator` 负责实时直接光和阴影； - Blender/Cycles 只负责编辑器发起的静态间接光与相关离线产物； - Viewer 只读取已经生成的资产，不要求安装 Blender； - 显示外观与照明配置分别保存，修改纯显示效果不应被当作几何/GI 输入变化。 统一编辑入口是 `LightingBakeManager`，renderer 负责捕获材质、几何和配置，主进程负责资源预算、授权、任务、外部进程和产物提升。 ### 9.2 烘焙链路 ```text SceneDocument + Babylon 当前场景 → renderer 几何/材质/探针捕获与预检 → lighting-bake IPC（窗口、项目和任务归属校验） → 独立任务 staging、输入 JSON 与二进制几何/纹理 → Blender --background + 受控 cycles_bake.py → 进度/内存/设备日志协议 → 图集、几何和探针产物校验 任务支持取消、超时、资源预算、项目切换失效和失败清理；候选产物验证成功前不替换有效旧结果。 ### 9.3 ..."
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
    "chunkId": "docs-babylon-design-review-summary-4",
    "sourceDoc": "docs/babylon-design-review-summary.md",
    "category": "scene_architecture",
    "title": "Babylon 项目设计问题汇总 · 三、问题详情",
    "tags": [
      "babylon",
      "design",
      "review",
      "summary",
      "项目设计问题",
      "汇总",
      "问题详情"
    ],
    "content": "### D01：局部修改仍容易触发全场景扫描 #### 当前实现 Scene View 对模型参数修改有单实体同步通道；其他实体数据变化仍可能调用 `runtime.sync()`。完整同步会重新计算层级状态，分别扫描模型、灯光、定位器、生成器、POI 等组件集合，并同步多个子系统。 #### 设计问题与影响 最终 Mesh 更新可以是增量的，但发现哪些内容需要更新的过程仍然偏全量。单个实体的普通属性修改，也可能承担与场景规模相关的扫描和临时对象分配成本。 已有的参数快速路径、选择同步和拖拽预览优化应保留；问题在于尚未形成通用的局部更新机制，而不是所有交互都执行全量同步。 #### 改进建议 - 编辑命令输出明确的变更信息，例如实体 ID、组件类型及是否改变层级。 - 运行时按变更更新组件索引及相关子系统。 - 打开场景和结构性批量变更保留完整同步路径。 - 优先推广已有单实体同步模式，不必为此整体重写为 ECS。 #### 代码依据 - SceneViewPanel.tsx：`runtime.syncModelParameters()` 与 `runtime.sync()` 分支，审阅时约第 1533–1573 行。 - SceneDocumentController.ts：`syncDocum..."
  },
  {
    "chunkId": "docs-babylon-design-review-summary-5",
    "sourceDoc": "docs/babylon-design-review-summary.md",
    "category": "scene_architecture",
    "title": "Babylon 项目设计问题汇总 · 四、建议关注顺序",
    "tags": [
      "babylon",
      "design",
      "review",
      "summary",
      "项目设计问题",
      "汇总",
      "建议关注顺序"
    ],
    "content": "按当前问题对产品体验的直接影响，可优先关注： 1. **编辑卡顿：D01。** 缩小普通编辑操作的同步范围。 2. **持续运行开销：D02。** 消除多种箭头之间重复的当帧数据收集。 3. **长时间编辑内存增长：D03。** 为撤销历史建立容量策略。 4. **后续功能维护成本：D04。** 逐步收拢控制器状态与资源所有权。 5. **复杂模型加载响应：D06。** 明确同步脚本边界，演进可让出的初始化接口。 6. **依赖升级稳定性：D07。** 统一版本策略和内部接口适配边界。 **条件调整：如果产品需要接收第三方或不可信模型包，D05 应提升到最高优先级。** 以上是决策参考，不代表已经确定全部实施范围、工期或验收指标。实际实施顺序以 task-log.md 和 `docs/tasks/` 下的任务记录为准；各项当前状态见对应的“实施进展”，不再沿用初次审阅时“尚未开始”的状态。"
  },
  {
    "chunkId": "docs-babylon-design-review-summary-6",
    "sourceDoc": "docs/babylon-design-review-summary.md",
    "category": "scene_architecture",
    "title": "Babylon 项目设计问题汇总 · 五、审阅边界与保留事项",
    "tags": [
      "babylon",
      "design",
      "review",
      "summary",
      "项目设计问题",
      "汇总",
      "审阅边界与保",
      "留事项"
    ],
    "content": "- 本文依据本次对话前一轮静态审阅整理，不构成对后续代码变更的重新审计。链接用于定位源文件，行号是审阅时位置，可能随后变化。 - 未修改业务代码，未运行测试、构建、浏览器检查或性能测量。 - 未量化各问题的性能损失，也未将设计风险描述为已经复现的故障。 - 未将历史文档中已修复的“实验关闭态仍安装钩子”列为现存问题；审阅代码中，动静合批关闭态已有安装门控及同步早退。 - 保留现有参数快速路径、共享缓存、加载调度、选择同步与拖拽轻预览，不建议为架构形式统一而回退已有优化。 - 本文仅覆盖已审阅的 7 项问题；末尾处理方案是这些问题的建议解决路径，不代表已经授权或完成代码实施。"
  },
  {
    "chunkId": "docs-babylon-design-review-summary-7",
    "sourceDoc": "docs/babylon-design-review-summary.md",
    "category": "scene_architecture",
    "title": "Babylon 项目设计问题汇总 · 六、处理方案与处理后的预期效果",
    "tags": [
      "babylon",
      "design",
      "review",
      "summary",
      "项目设计问题",
      "汇总",
      "处理方案与处",
      "理后的预期效"
    ],
    "content": "本节将前述建议细化为可实施的处理路径。以下效果均以对应方案完整落地、保持现有业务行为为前提，属于设计目标，不是当前已实现或已验证的结果。 ### 6.1 总体原则与实施安排 - **不改变业务结果**：保留场景格式兼容、模型几何与材质表现、设备动作、消息消费顺序、选择交互及撤销语义。 - **按问题渐进处理**：不整体替换 Zustand、不重写渲染引擎、不以统一架构为由一次性修改全部控制器。 - **保留明确回退**：未覆盖的文档变更回到完整同步；旧脚本保留受信任兼容路径；无法安全执行的脚本不得通过放宽权限自动回退。 - **效果分层表达**：减少重复调用、限制历史条数等属于可观察的机制目标；FPS、堆内存和打开耗时改善需要实际测量，不预设百分比。 | 阶段 | 处理内容 | 安排理由 | 完成后的目标状态 | | --- | --- | --- | --- | | 第一阶段 | D02 当帧数据复用、D03 历史容量与补丁化 | 边界较集中，可先控制重复工作和历史保留成本 | 箭头不重复收集全量模型；历史有明确容量策略 | | 第二阶段 | D01 通用增量同步 | 涉及命令、Store、面板、运行时，需要贯通变更契约 | 已覆盖的局部编辑只刷新受影响范围 | | 第三阶段 | D04 生命周..."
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
    "chunkId": "docs-babylon-model-runtime-optimization-4",
    "sourceDoc": "docs/babylon-model-runtime-optimization.md",
    "category": "model_optimization",
    "title": "Babylon 模型只读几何与稀疏矩阵更新 · thinInstance 稀疏上传实验",
    "tags": [
      "babylon",
      "model",
      "runtime",
      "optimization",
      "模型只读几何",
      "与稀疏矩阵更",
      "thininstance",
      "稀疏上传实验",
      "thininstancepartialbufferupdate",
      "runtime.loading.matrixuploads"
    ],
    "content": "项目既有空间分片与视锥裁剪不变。新路径在实例布局、可见顺序和缓冲不变时，在矩阵复制中记录变化行并合并相邻区间，使用 Babylon 数字重载 `thinInstancePartialBufferUpdate`（offset/count 为实例单位）。 - 实例数量、方向、分片、可见布局或缓冲改变仍完整提交。 - CPU 完整源矩阵、可见矩阵、实体索引、选择、边界和光照 revision 保持一致。 - 处理 SDK 世界矩阵缓存，并在 context restore 后从权威 CPU 数据重新上传；监听随 Mesh 销毁释放。 - 当前实验阈值：至少 64 行、最多 8 段、变化不超过总行数的 1/4；大量变化退回全量。 - 默认关闭。内部 A/B 入口为 `SceneRuntime.setSparseMatrixUploadsEnabled(boolean)`，只影响当前 Scene，不写场景文件或用户配置。净收益未验收前不默认启用。 `runtime.loading.matrixUploads` 提供开关状态、全量/局部/跳过次数、受管矩阵上传字节和恢复次数。这些是本模块的累计计数，不是全部 GPU 流量或真实显存；应按采样前后取差值。 ### 已知变换增量 正式阵列另有不依赖上述实验开关的增..."
  },
  {
    "chunkId": "docs-babylon-model-runtime-optimization-5",
    "sourceDoc": "docs/babylon-model-runtime-optimization.md",
    "category": "model_optimization",
    "title": "Babylon 模型只读几何与稀疏矩阵更新 · 涂装线停止器多车渲染",
    "tags": [
      "babylon",
      "model",
      "runtime",
      "optimization",
      "模型只读几何",
      "与稀疏矩阵更",
      "涂装线停止器",
      "多车渲染",
      "paintinglinerig",
      "paintinglinecarrierbatchrenderer"
    ],
    "content": "涂装线小车需要逐车保持 Base、两个轮组摇臂和四个轮组的独立世界变换，不能直接合并为一个静态全车矩阵。运行时仍使用每辆车的 `PaintingLineRig` 求解真实四轮约束，再由 `PaintingLineCarrierBatchRenderer` 按 glTF 零部件建立 thinInstance 批次；每个实例行保存对应零部件的世界矩阵。原模型用于测量、求解和身份元数据，不参与重复绘制。 - 距离、路线、父级变换及模型根未变化的静止车辆不重复求解或写入节点。 - 可见布局不变时只更新脏实例；静止帧不上传矩阵、不重算薄实例包围盒。可见性使用整车世界包围球，控制器仍保留全部车辆状态。 - 可见车辆集合变化时保留相同零部件的批次 Mesh，仅更新实例矩阵、数量和身份映射；几何或材质真正变化时才重建对应批次，避免转动视角时整车及悬挂货物随载体反复销毁。 - 间距计算只检查同路线候选和空间网格近邻，避免车辆数量增长后全场两两比较。 - 队列内容变化立即同步；队列内容不变的心跳和其它设备消息不再触发完整队列调度。 - 批次保存实例序号到原生成物 metadata 的映射，拾取继续还原具体小车编号及运行时实体，不能把整批当成同一辆小车。 原模型网格在批次接管后同时退出绘制、拾取和启用状态，避免 Bab..."
  },
  {
    "chunkId": "docs-babylon-model-runtime-optimization-6",
    "sourceDoc": "docs/babylon-model-runtime-optimization.md",
    "category": "model_optimization",
    "title": "Babylon 模型只读几何与稀疏矩阵更新 · 模型脚本的原生材质初始化入口",
    "tags": [
      "babylon",
      "model",
      "runtime",
      "optimization",
      "模型只读几何",
      "与稀疏矩阵更",
      "模型脚本的原",
      "生材质初始化",
      "入口",
      "clone",
      "onstart"
    ],
    "content": "启动采样发现模型脚本内部反复 `PBRMaterial.clone()` 时，新材质的属性赋值会多次扫描全场 SubMesh。项目运行时现提供显式扩展，复用已有的同步新材质 dirty 保护；它不是 Babylon 官方导出，也不需要安装额外 npm 包： ```typescript import { cloneDetachedModelMaterial } from \"zending-3d-runtime\"; const copy = typeof cloneDetachedModelMaterial === \"function\" ? cloneDetachedModelMaterial(material, material.clone, cloneName) : material.clone(cloneName); ``` - 第二个参数先取得原 `clone` 方法，随后才求值名称表达式，保留成员调用的访问器顺序和 receiver。 - 只有未定制的原生 PBR/Standard、原生插件/普通 Texture、未改写的 SDK 以及无新建材质/纹理监听的场景允许保护；不合格时调用已取得的原方法。 - 只包围一次同步克隆，不冻结现有材质、不共享材质、不关闭整个 `onStart` 的 di..."
  },
  {
    "chunkId": "docs-babylon-model-runtime-optimization-7",
    "sourceDoc": "docs/babylon-model-runtime-optimization.md",
    "category": "model_optimization",
    "title": "Babylon 模型只读几何与稀疏矩阵更新 · 初始准备期分类候选",
    "tags": [
      "babylon",
      "model",
      "runtime",
      "optimization",
      "模型只读几何",
      "与稀疏矩阵更",
      "初始准备期分",
      "类候选"
    ],
    "content": "`SceneRuntime.setPreparationClassificationEnabled(true)` 是内部 A/B 开关，**默认关闭**，不写场景文件。编辑器还必须提供真实加载蒙版门，且存在资产解码/脚本初始化工作；运行预览不进入此路径。已有 GI、异步激活、结构待办、分类预览及阴影代理均保留原流程。首次实际渲染就绪检查之前同步补齐分类与阴影绑定，同一会话随后恢复原更新时序；新场景会话重新建立门。 续作同构建六轮A/B/C/C/B/A静态对照中，原版中位72.50秒、材质候选60.45秒、组合候选51.68秒，完整RGBA一致。组合相对原版下降28.71%，尚未完成真实中台五冷五暖与持续动作验收，因此不默认启用；输入范围与明细见执行清单。"
  },
  {
    "chunkId": "docs-babylon-model-runtime-optimization-8",
    "sourceDoc": "docs/babylon-model-runtime-optimization.md",
    "category": "model_optimization",
    "title": "Babylon 模型只读几何与稀疏矩阵更新 · 当前结果与边界",
    "tags": [
      "babylon",
      "model",
      "runtime",
      "optimization",
      "模型只读几何",
      "与稀疏矩阵更",
      "当前结果与边",
      "capturesceneopenlogicalimages",
      "receipt.json"
    ],
    "content": "中台静态打开脚本 `scripts/smoke-real-project-loading.mjs` 使用 `captureSceneOpenLogicalImages` 的 `runtimeBinding: 'scene-canvas'`：从唯一场景视口的React owner定位活动运行时，核验其engine绘制canvas身份，再检查实际图片注入与文件字节。绑定缺失或不唯一直接失败，不回退扫描图库，也不关闭Proxy/getter保护。 图片审计在正式打开计时结束后执行。`logical-images/progress.json` 记录阶段、进度、请求数与耗时；`receipt.json` 保存最终结果和清理错误。单请求20秒、审计180秒、每项清理5秒上限。`PASS_ACTUAL_INPUT_IMAGE_BYTES_ONLY` 仅证明输入映射与字节一致，不等于GPU纹理像素正确；完整静态打开状态与性能配对状态仍分别判断。 本轮实现、实机检查和未完成工作统一记录在 执行清单。不要将少量矩阵上传、单次克隆计时或 NullEngine 检查当成工厂 FPS / 完整打开收益。"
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
    "chunkId": "docs-babylon-perf-guide-audit-4",
    "sourceDoc": "docs/babylon-perf-guide-audit.md",
    "category": "model_optimization",
    "title": "Babylon 性能指南检测与无损优化（2026-10-19） · 验证方法与边界",
    "tags": [
      "babylon",
      "perf",
      "guide",
      "audit",
      "性能指南检测",
      "与无损优化",
      "2026",
      "10",
      "19"
    ],
    "content": "可复用的定向命令： ```powershell node --test tests/runtime/dataPlatformScreenOverlayPerformance.test.mjs node --test tests/runtime/editorAutoPatrolScreenScale.test.mjs node scripts/smoke-screen-overlay-performance.mjs node scripts/smoke-chart-marker-occlusion.mjs node tests/editor/chartMarkerTransparency.integration.mjs ``` `smoke-screen-overlay-performance.mjs` 使用生产构建、真实 React/Babylon 和 36 个完整 iframe 大屏。可通过 `--baseline-module <旧版同目录模块路径>` 进行 A/B/B/A；默认只检查当前实现。旧版模块必须保留相对依赖路径，不应长期留在生产目录。报告与截图默认写入 `output/playwright/screen-overlay-performance/`。 确定性回归证明：120 个屏幕的..."
  },
  {
    "chunkId": "docs-babylon-perf-guide-audit-5",
    "sourceDoc": "docs/babylon-perf-guide-audit.md",
    "category": "scene_architecture",
    "title": "Babylon 性能指南检测与无损优化（2026-10-19） · 组件实测结果",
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
      "overlay-comparison.json"
    ],
    "content": "生产 React/Babylon、Edge 硬件 WebGL 2、1280×900、DPR 1、36 个可点击 iframe，预热 5 秒；按原版/优化版/优化版/原版交错，各状态采样 5 秒。下表为每版本两轮平均，未控制机器其他任务、温度和功耗状态。 | 指标 | 原版 | 优化版 | |---|---:|---:| | 静止时 Overlay 回调平均耗时 | 1.433 ms | 1.323 ms | | 相机移动时 Overlay 回调平均耗时 | 3.917 ms | 1.787 ms | | 相机移动时 FPS | 59.98 | 60.00 | | 每帧投影路径 DOMRect 读取 | 72 | 2 | | Draw Call / 活动 Mesh | 36 / 36 | 36 / 36 | 相机移动时该组件平均耗时减少约 54.4%；两版均接近刷新率上限，因此不声称 FPS 提升 54.4%。正面、倾斜、正交三种视角在四轮间的截图 SHA-256 全部相同；真实 iframe 点击、视口尺寸变化、隐藏恢复和卸载均通过。证据为 `overlay-final-verified/result.json`、`overlay-comparison.json` 和对应 PNG。"
  },
  {
    "chunkId": "docs-babylon-perf-guide-audit-6",
    "sourceDoc": "docs/babylon-perf-guide-audit.md",
    "category": "model_optimization",
    "title": "Babylon 性能指南检测与无损优化（2026-10-19） · 验证记录",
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
      "protected-before.json",
      "protected-after.json",
      "e6f7a32"
    ],
    "content": "- 基于当前源码的优化前与优化后 `npm run build` 均成功，包含 TypeScript、编辑器及 Viewer。构建保留原有 chunk size / ineffective dynamic import 提示。 - 新定向回归 `node --test --test-concurrency=1 tests/runtime/dataPlatformScreenOverlayPerformance.test.mjs tests/runtime/editorAutoPatrolScreenScale.test.mjs` 最终 **7 passed / 0 failed**（含父 test）。 - 两个生产文件 ESLint **0 errors / 1 既有 warning**，`git diff --check` 通过。 - 36 个受保护参数/动作相关文件 SHA-256 前后一致，见 `protected-before.json` 和 `protected-after.json`。基线 Git 版本为 `e6f7a32`。 - `npm run test:auto-patrol` 的 17 个数据用例通过，播放测试在 Vite SSR 导入时超时；旧 `smoke-auto-pat..."
  },
  {
    "chunkId": "docs-babylon-perf-guide-audit-7",
    "sourceDoc": "docs/babylon-perf-guide-audit.md",
    "category": "twin_telemetry",
    "title": "Babylon 性能指南检测与无损优化（2026-10-19） · 真实工厂有效对照",
    "tags": [
      "babylon",
      "perf",
      "guide",
      "audit",
      "性能指南检测",
      "与无损优化",
      "2026",
      "10",
      "19"
    ],
    "content": "采用现有 370 实体、77 项发布资源，1440×900、DPR 1、Intel UHD 630 硬件 WebGL 2。前后场景字节、资源 manifest、历史 MQTT 回放哈希、相机与视口相同，Viewer 功能能力和非代码静态资源相同。JS/HTML 构建散列及引用它们的能力文件散列因本轮代码变化而不同，不能要求二进制产物整体哈希相同。 为排除前述静态检查干扰，原版和优化版另行各采一轮 15 秒，动作窗口均回放 290 条消息： | 状态 | 原版 FPS | 优化版 FPS | 原版逐帧 P95 | 优化版逐帧 P95 | Draw Call | |---|---:|---:|---:|---:|---:| | 静止 | 21.27 | 21.79 | 57.2 ms | 54.2 ms | 1314 | | 动作回放 | 18.42 | 18.74 | 66.9 ms | 67.3 ms | 1316 | 该结果没有重现受干扰采样中的明显下降，但单轮短样本不支持“整场景 FPS 稳定提升”的结论。系统其他任务、温度、功耗与 OS 文件缓存未被严格控制。它也没有达到 30/60 FPS；不能把组件耗时下降换算成整场景帧率承诺。 优化版窗口末次 1 Hz 样本中 CPU frame 约 ..."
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
    "chunkId": "docs-cad-warehouse-modeling-workflow-4",
    "sourceDoc": "docs/cad-warehouse-modeling-workflow.md",
    "category": "cad_units",
    "title": "ZENDING CAD 立库建模与复核工作流规范 · 场景复核、POI 交互、满载运行与发布资源排障",
    "tags": [
      "cad",
      "warehouse",
      "modeling",
      "workflow",
      "zending",
      "立库建模与复",
      "核工作流规范",
      "场景复核",
      "poi",
      "click-cell",
      "click"
    ],
    "content": "- **静态与动态几何、RGV / 翻转线 / 满载入库**：以落脚处完成地坪标高为准，不拿整个厂房包围盒最低点作地坪；货物高度从托盘承载面起算时计入托盘自身高度；逐站实测堆垛机全轨/升降/伸叉及托盘搭梁宽度、RGV 停靠与短停限制、缠膜机转台带货扫掠、翻转线铰轴与随动件运动包络、LED 门架最低净口，并区分原生回放、网格运动扫掠和待查项记录证据。 - **POI、巡检、漫游与模型生成器**： - 点击设备或整排货架：「POI库 → 点击事件绑定」，在「设备类型」拖入模型类型，配置「点击」+「高亮选中」/「聚焦动画」（按资产身份匹配全场实例）。 - 点击货格：先在横梁式货架开启「启用内置货格」并确认货格可命中，再增加「点击单元（`click-cell`）」事件，同时保留普通「点击（`click`）」覆盖未命中货格的整排选择。 - 可见定位标签：「图表立标 → 点击事件 → 鼠标左键点击 → 对象聚焦」，模型变更/删除后必须复查目标引用。 - 区域视角、漫游与绕库巡检：区域视角取可通视位置，手动漫游起点放开放区，绕库巡检完整测试闭环一圈与末段净空。 - 模型生成器：核对默认模型与空载等规则目标解析，历史中台资源失效时用同款本地 GLB 按原生本地格式重新引用。 - **ZENDING 3D EDIT..."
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
    "chunkId": "docs-cargo-shared-instance-handoff-4",
    "sourceDoc": "docs/cargo-shared-instance-handoff.md",
    "category": "twin_telemetry",
    "title": "货物共享实例交接改造方案（已实施，task 语义版） · 模拟器 task 语义",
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
      "模拟器"
    ],
    "content": "- `scripts/simulate-stacker-mqtt.mjs`：stacker 每个 8 秒任务周期发稳定 `jobTask = 7000 + floor(seconds/8)`（活动侧，另一侧 0）；conveyor movement 场景 `task = 304 + floor(seconds/4)`（与货物条码同周期，周期内恒定）。 - `src/runtime/mqtt/StackerTelemetrySimulator.ts`：同步 8 秒周期稳定 task。 - `scripts/publish-stacker-full-demo.mjs`：每个库位任务一个 taskId（`loopIndex * tasksTotal + taskIndex + 1`），一轮任务内恒定、逐轮递增。"
  },
  {
    "chunkId": "docs-cargo-shared-instance-handoff-5",
    "sourceDoc": "docs/cargo-shared-instance-handoff.md",
    "category": "twin_telemetry",
    "title": "货物共享实例交接改造方案（已实施，task 语义版） · 改动清单（已落地）",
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
      "改动清单",
      "cargo_handoff_seconds",
      "normalizecargotask"
    ],
    "content": "| 文件 | 改动 | |---|---| | `telemetry/specialized/types.ts` | 条目加 `task`/`handoff`；`CARGO_HANDOFF_SECONDS`；`normalizeCargoTask`/`createCargoHandoffState`/`resolveCargoHandoffPose`；`ConveyorModelTelemetryState` 改 `currentTask`/`pendingTask`；context 接口 `adoptGlobalCargoByTask` | | `telemetry/specialized/SpecializedTelemetryRuntime.ts` | 门面 adopt 实现（三表扫描 → detach → 返回条目） | | `telemetry/specialized/stackerDriver.ts` / `rgvDriver.ts` | 认领点改读 `${side}_task` + adopt-or-create；`detachClaimedCargoByKey`；pose 接 handoff 插值（deltaSeconds 透传） | | `telemetry/specialize..."
  },
  {
    "chunkId": "docs-cargo-shared-instance-handoff-6",
    "sourceDoc": "docs/cargo-shared-instance-handoff.md",
    "category": "twin_telemetry",
    "title": "货物共享实例交接改造方案（已实施，task 语义版） · 验证",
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
      "验证"
    ],
    "content": "- `npm run typecheck` 通过；`npm run test:telemetry` 回归。 - 场景回归：stacker→conveyor、conveyor→conveyor 同 task、conveyor→rgv、rgv→stacker 交接无闪现；匿名货物行为不变；连续过货（不同 task）正常刷出。"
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
    "chunkId": "docs-conveyor-arrow-effects-4",
    "sourceDoc": "docs/conveyor-arrow-effects.md",
    "category": "twin_telemetry",
    "title": "输送方向箭头特效 · 保存与发布",
    "tags": [
      "conveyor",
      "arrow",
      "effects",
      "输送方向箭头",
      "特效",
      "保存与发布"
    ],
    "content": "普通场景保存重开及 SOURCE/DIST 均保留箭头类型、外观参数与方向；编辑器和 Viewer 共用运行时。已部署的旧 Viewer 需要使用新版编辑器重新构建、发布并重新加载。 本地验收命令： ```powershell node --experimental-strip-types --test tests/editor/conveyorArrowEffect.test.ts node --test tests/editor/conveyorArrowEffect.integration.test.mjs tests/runtime/conveyorArrowEffect.test.mjs tests/editor/conveyorSurfaceArrowDrag.test.mjs node scripts/smoke-conveyor-arrow-effects.mjs node scripts/smoke-conveyor-arrow-effect-surfaces.mjs npm run build node node_modules/electron/cli.js tests/digitalTwin/conveyorArrowEffectsPackages.integration...."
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
    "chunkId": "docs-conveyor-inclined-surface-cargo-travel-4",
    "sourceDoc": "docs/conveyor-inclined-surface-cargo-travel.md",
    "category": "twin_telemetry",
    "title": "输送线斜面货物走行实施方案 · 三、方案：载物面节点组参照系",
    "tags": [
      "conveyor",
      "inclined",
      "surface",
      "cargo",
      "travel",
      "输送线斜面货",
      "物走行实施方",
      "方案",
      "载物面节点组",
      "参照系",
      "model.root",
      "datadriven.cargo"
    ],
    "content": "货物需要的全部几何量（行走轴、法线、姿态、行程）改为从**配置的载物面节点组**的世界矩阵推导， 不再从 `model.root` 推导。零件级、成组、实体级倾斜的世界矩阵天然都被包含。 ### 配置（`dataDriven.cargo` 增加一个字段） ```ts cargo: { frontHasGoodsField: \"front_has_goods\", backHasGoodsField: \"back_has_goods\", // 载物面成员节点：货物行走轴/法线/姿态/行程全从它们的世界姿态推导。 // 单零件写 1 个；左右双链条写 2 个；不配置时回退现状（root 水平行为）。 surfaceNodes: [\"A31\", \"A32\"] } ### 姿态：成员轴向平均（带符号对齐） - 每个成员节点取世界空间局部 x（行走方向）与局部 y（带面法线）： `getModelAxis` 参数本就是任意 TransformNode，直接复用 - **符号对齐后再平均**：各成员轴向与 root 水平行走轴点积，反向先翻转—— 专治左右件镜像建模（-scale 镜像或 180° 旋转副本局部轴指向相反）， 对共面但建模角度略有偏差的件也有容错 - 平均后重新正交化（up 去掉沿 travel..."
  },
  {
    "chunkId": "docs-conveyor-inclined-surface-cargo-travel-5",
    "sourceDoc": "docs/conveyor-inclined-surface-cargo-travel.md",
    "category": "twin_telemetry",
    "title": "输送线斜面货物走行实施方案 · 四、实施清单（到时候照着做）",
    "tags": [
      "conveyor",
      "inclined",
      "surface",
      "cargo",
      "travel",
      "输送线斜面货",
      "物走行实施方",
      "实施清单",
      "到时候照着做",
      "specializedmodelassets.ts",
      "cargo.surfacenodes",
      "readconveyorcargosignalfields"
    ],
    "content": "1. `specializedModelAssets.ts` - 新增 `readConveyorCargoSurfaceNodeNames(model)`： 读 `cargo.surfaceNodes` 字符串数组（参照 `readConveyorCargoSignalFields` 的写法） 2. `conveyorDriver.ts` - `resolveConveyorCargoTravelContext`： - 解析 surfaceNodes → 节点数组（空则走现有 root 路径，行为逐帧不变） - travelAxis = 成员局部 x（按 `cargo.travel.axis` 名）符号对齐平均，再按 `cargo.travel.axis` 语义取用 - upAxis = 成员局部 y 符号对齐平均，对 travel 正交化 - 跨度/中心 = 成员联合包围盒（`getNodesWorldBounds`）投影到 travelAxis - travelContext 增加携带合成旋转（quaternion from basis） - `applyConveyorCargoMotion` 调 `setGeneratedCargoRootPose` 处： 有 surfaceNodes ..."
  },
  {
    "chunkId": "docs-conveyor-inclined-surface-cargo-travel-6",
    "sourceDoc": "docs/conveyor-inclined-surface-cargo-travel.md",
    "category": "twin_telemetry",
    "title": "输送线斜面货物走行实施方案 · 五、兼容性与前提",
    "tags": [
      "conveyor",
      "inclined",
      "surface",
      "cargo",
      "travel",
      "输送线斜面货",
      "物走行实施方",
      "兼容性与前提",
      "surfacenodes"
    ],
    "content": "- 不配 `surfaceNodes` 的所有现有场景行为逐帧不变（root 水平路径完整保留） - 前提：同一台输送机的载物件轴向约定一致（同族模型成立） - 符号对齐基准：root 水平行走轴——保证 front/back 刷出方向约定与现状一致"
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
    "chunkId": "docs-conveyor-link-protocol-optimization-backlog-4",
    "sourceDoc": "docs/conveyor-link-protocol-optimization-backlog.md",
    "category": "hybrid_lighting",
    "title": "Conveyor 链路协议优化待办清单 · 验证方式",
    "tags": [
      "conveyor",
      "link",
      "protocol",
      "optimization",
      "backlog",
      "链路协议优化",
      "待办清单",
      "验证方式"
    ],
    "content": "实施任何待办项后： - `npm run typecheck` - `npm run test:telemetry`（skyboxSettings 失败为 HEAD 预存问题，与链路协议无关）"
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
    "chunkId": "docs-conveyor-mqtt-drive-logic-4",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑 · 3. 货物几何基础",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "货物几何基础",
      "cargo.travel.axis",
      "motion",
      "cargo.travel.nodes",
      "fallbackpattern",
      "forwardsign"
    ],
    "content": "- **行走轴**：脚本 `cargo.travel.axis` 声明（x/z），缺省 x；conveyor 本体无自主动画，`motion` 块已废弃 - **跨度**：`cargo.travel.nodes` 精确名节点（兜底 `fallbackPattern` 正则，再兜底通用命名正则/整机包围盒）投影到行走轴的长度 - **行程半径** `halfRange = span/2 − 货箱轴向长度/2`；货箱轴向长度取生成器模板实测（输出世界包围盒在行走轴上的投影，按模板 target 签名缓存），内置立方体/模板未就绪/探测点场景回退 `CONVEYOR_CARGO_SIZE=(0.72, 0.34, 0.72)` - **轨迹方向** `forwardSign`：`telemetryBinding.trajectoryDirection`（x/-x/z/-z，缺省 x）为**模型本地坐标**方向；其轴与行走轴名一致时取配置正负号（±1），轴向不一致（缺省/错配）回退 1 - **刷出端偏移** `spawnOffset = −direction × forwardSign × halfRange`：正转刷在轨迹起点向终点走，反转反之 - **探测点偏移** `probeOffset = −..."
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-5",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑 · 4. 遥测状态字段",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "遥测状态字段",
      "cargocode",
      "currenttask",
      "pendingtask",
      "lasttask",
      "waitingtask",
      "probeneighbors"
    ],
    "content": "| 字段 | 语义 | |---|---| | `cargoCode` | 本机持有的货物身份（'cargo' 或 null） | | `currentTask` | 当前 task，刷出/复用时盖到货物上 | | `pendingTask` | 已登记待刷出的 task；新 task 边沿当帧消费（刷出/复用/销毁）或转等待（等待期间保留）；被 mode 0 退出/过境标记时一并放弃 | | `lastTask` | 边沿判定基准；普通设备**不随清线复位**，起点设备在 `task=0` 时复位，允许下一托重复使用固定占位任务号 | | `waitingTask` | 正在等待上游交付的 task；非 null 时不刷出、不走行 | | `probeNeighbors` | 探测点邻居缓存 `{forward, reverse}`（各存邻居 assetCode 或 null），按方向各解析一次，reset 时清空重算 | | `upstreamLinks` | 上位链路表 `Map<上一跳 assetCode, {task, holderAssetCode, hops, direction}>`：available 通知建立、taken 通知清除；含通知注册进来的非探测上游（侧向触及场景） |..."
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-6",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑 · 5. 主流程逐分支（`applyToModel` → `applyConveyorCargoMotion`，按代码顺序）",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "主流程逐分支",
      "applytomodel",
      "applyconveyorcargomotion",
      "cargoinitialsync",
      "false",
      "cargocode",
      "sourcetimestamp"
    ],
    "content": "每帧按以下顺序判定，**靠前分支的 return 会截断后续全部逻辑**： ### 5.0 首载光电同步（`cargoInitialSync`，默认开启，显式 `false` 关闭） 用于数字孪生与真实产线非同时启动的补货场景：首次加载或模型重置后，孪生没有任何在机货物，但真实输送线上可能已经停着货箱。 - **触发**：实例未显式设置 `cargoInitialSync: false`；快照新鲜且非故障；`cargoCode` 为空；前端或后端光电有货。停线（movement 方向为 0）时首条有效快照即可确认；运行中需连续 **3 条不同报文**（优先按 `sourceTimestamp`/`sequence` 识别，缺失时用 `receivedAt`）都满足。 - **窗口**：从首条健康快照起 15 秒内有效，覆盖 PLC 启动晚于孪生的情况；超时后不再尝试。 - **身份**：只使用报文中的数值 `task`；`task` 缺失/0 时不建箱。若任一其它设备（conveyor/stacker/RGV/shuttle/lift）已持有同 `task` 货物，则本机不重复建。 - **位置**：按模型局部轴缺省约定，前端有货落负端、后端有货落正端、双端都有货落中心；该约定不保证所有厂商一致，..."
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-7",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑 · 6. 链路流转协议（事件驱动）",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "链路流转协议",
      "事件驱动",
      "probeneighbors",
      "hops"
    ],
    "content": "每台 conveyor **显式维护上位/下位链路**（§4 upstreamLinks/downstreamLinks），货物流转**由 3D 场景布局与事件消息决定**：设备收到货物（或起点自建）即向下游通知，设备收到 task 即向上游传递式订阅，持货方发现命中的订阅即**直达交付**给最终订阅者。无帧级全量扫描、无锁定握手；消息处理为同步方法调用，与设备各自 MQTT 快照新旧无关。 ### 6.1 上下游解析 - **探测邻接**：探测点（§3）落在其他**专用设备**（conveyor/stacker/rgv 能力模型）世界包围盒内（外扩 epsilon 0.05）即视为邻居；多个命中取盒中心距探测点最近者。按正/反转各缓存一次到 `probeNeighbors`。对流向 d：入口侧（d 侧）探测邻居为轨迹上游，出口侧（−d 侧）为轨迹下游 - **链路注册**：除探测邻接外，通知/订阅动作会把对方登记进本机链路表——覆盖侧向触及场景（A 探测触及 B 侧面而 B 探不到 A：A 发 available 时 B 注册 A 为上位链路，随后 B 的订阅经注册上游送达 A） - **消息防环**：链路消息携带 `visited: string[]`（已处理设备链），命中即丢弃；`hops`..."
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-8",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑 · 7. 交付与仲裁",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "交付与仲裁",
      "trydeliverheldcargo",
      "downstreamlinks",
      "delivercargotosubscriber",
      "completecargotransfer"
    ],
    "content": "### 7.1 交付触发（`tryDeliverHeldCargo`） 持货方检查本机 `downstreamLinks`：首个 task 匹配（Map 插入序，先注册先得）的订阅者即交付对象。触发点：subscribe 登记时（持货命中不再转发）、持货到达时（available 后）、复用盖 task 后、帧级兜底（5.9）。 **链路自愈合**：订阅者已持有货物或不再等待该 task（pendingTask/waitingTask 均不匹配）→ 摘除该登记看下一个。 ### 7.2 传递式订阅（上行） 等待方向「入口探测邻居 + 注册上游」发送 subscribe；途经设备登记下游链路并继续向上；**持有所订阅 task 货物的设备终止传递并交付**。货物与 task 绑定：异 task 持货不匹配、不交付。 ### 7.3 退订（上行） unsubscribe 沿同样的上行目标传递，沿途摘除 `downstreamLinks[订阅者]` 与 `externalPulls[订阅者]` 登记。 ### 7.4 直达交付（`deliverCargoToSubscriber` / `completeCargoTransfer`） - `detachClaimedCargoByReference(ca..."
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-9",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "cad_units",
    "title": "Conveyor MQTT 驱动动画逻辑 · 8. 接管自驱（断流不停货）",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "接管自驱",
      "断流不停货",
      "applywhenstale"
    ],
    "content": "问题：帧调度默认不驱动断流设备；边缘触发发布的承接方被交付后若无新消息，快照断流后若不做处理，货箱会静止到下一条消息。 机制： - 两个登记入口：被交付时登记 `selfDriveDirection = 订阅方向`（7.4）；**movement_x=0 的新 task 刷出/复用时登记 `selfDriveDirection = 1`**（5.7） - 走行时快照 movement 为 0 回退到自驱方向（5.9） - facade 的 `applyWhenStale` 钩子让处于自驱的输送线在快照断流时仍被帧调度驱动（用缓存快照）；**链路协议与帧尾拉取本身与快照新旧无关**，等待方断流期间照样能收到交付 - **任何新消息到达**（receivedAt 变化）→ 自驱清零，恢复字段驱动（movement_x=0 即停车，mode 2/0、新 task 正常生效） - 持续到货：走行至行程端 clamp 停住"
  },
  {
    "chunkId": "docs-conveyor-mqtt-drive-logic-10",
    "sourceDoc": "docs/conveyor-mqtt-drive-logic.md",
    "category": "twin_telemetry",
    "title": "Conveyor MQTT 驱动动画逻辑 · 9. 故障（faulted）行为",
    "tags": [
      "conveyor",
      "mqtt",
      "drive",
      "logic",
      "驱动动画逻辑",
      "故障",
      "faulted",
      "行为"
    ],
    "content": "| 逻辑 | 故障时 | |---|---| | 货物走行 | 停止 | | 新 task 边沿登记 | 照常 | | mode==2 销毁/遗留 | 照常 | | 刷出/订阅判定 | 照常（新 task 边沿即判定） | | 链路协议事件 | 照常（同步方法调用，与快照新旧无关，故障设备持货照样被交付走） | | 帧尾外部拉取扫描 | 照常 | | 状态日志 | 输出故障日志（节流到签名变化） |"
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
    "chunkId": "docs-conveyor-surface-arrows-4",
    "sourceDoc": "docs/conveyor-surface-arrows.md",
    "category": "twin_telemetry",
    "title": "输送线表面箭头 · 支持范围和兼容性",
    "tags": [
      "conveyor",
      "surface",
      "arrows",
      "输送线表面箭",
      "支持范围和兼",
      "容性",
      "telemetrybinding.surfacearrows"
    ],
    "content": "- 普通输送线、阵列中的遥测实例和设备产生器使用各自设备状态，几何位置跟随对应实例。 - 支持直线平面输送面，以及整体倾斜或明确指定的倾斜输送部件；弯道、折线和任意曲面不进行自动贴合，需要后续单独的路径能力。 - 箭头保持深度测试，货箱和模型部件可以遮挡箭头。装饰不参与拾取、模型测量、支撑面或相邻设备判断。 - 旧 YZJ 模型保留自带方向箭头。检测到已存在的方向箭头时优先保留原显示并提示诊断，避免叠加；本功能不会自动迁移旧模型的出料侧及平台动画语义。 - 配置随模型的 `telemetryBinding.surfaceArrows` 保存，复制后可独立修改。发布使用相同运行时规则；已部署的旧 Viewer 需要用新版编辑器重新构建并发布，已有发布不会自动升级。"
  },
  {
    "chunkId": "docs-conveyor-surface-arrows-5",
    "sourceDoc": "docs/conveyor-surface-arrows.md",
    "category": "twin_telemetry",
    "title": "输送线表面箭头 · 验证",
    "tags": [
      "conveyor",
      "surface",
      "arrows",
      "输送线表面箭",
      "验证"
    ],
    "content": "配置和会话测试： ```powershell node --experimental-strip-types --test tests/telemetry/conveyorSurfaceArrowsConfig.test.ts tests/telemetry/conveyorSurfaceArrowSession.test.ts ``` 真实编辑命令、撤销重做、复制独立、保存重开、旧场景及运行预览保护： ```powershell node --test tests/editor/conveyorSurfaceArrows.integration.test.mjs node --test tests/editor/conveyorSurfaceArrowDrag.test.mjs tests/editor/digitalTwinEffect.test.mjs ``` 运行状态、表面几何及生命周期： ```powershell node --test tests/telemetry/conveyorSurfaceArrowState.test.mjs tests/runtime/conveyorSurfaceArrowSystem.test.mjs tests/runtime/conveyorSur..."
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
    "chunkId": "docs-device-runtime-drive-guide-4",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "twin_telemetry",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 独立设备类型：诺力定制 RGV（rgv_nl）",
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
      "rgvnldriver.ts",
      "rgv_nl"
    ],
    "content": "- **识别与隔离**：模型包声明 `devType='rgv_nl'`，由 `rgvNlDriver.ts` 注册到 `rgv_nl` 专用驱动；不是 conveyor 变体，也不复用普通 RGV 状态机。独立 `rgvNlTelemetry` 保存首载、端点和持货状态，独立 `rgvNlCargoMeshes` 保存货物。 - **本体运动**：仅 `载货台主体` 沿模型 Z 轴移动；A/B 端由整机几何、载货台包络及 `aEndInset/bEndInset` 限制。模式 1 首载在 B 端，光电刷货、`movement_x` 非零去 A 端，stacker 取货后返回；模式 2 首载在 A 端，接 stacker 来货后回 B 端，到位且光电消失销货，再回 A 端。行走速度取模型参数 `travelSpeed`。 - **载货面与站台**：货物落 `载货台主体` 下的 `01` 子节点包围盒顶面中心。模型参数“启用内置站台”默认开启；`builtInSlotLayout.parentNodeName` 让货格真实挂载载货台并随动。stacker 只有在正确模式、载货台到位且占用状态允许时才能取放。 - **交接分流**：stacker 使用 `isRgvNlPlatformLocator`..."
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-5",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "twin_telemetry",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 2. RGV 有轨穿梭车",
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
      "telemetrybinding.columnbindings",
      "datadriven.fixednodes"
    ],
    "content": "### 参数化配置 | 配置 | 位置 | 语义 | |---|---|---| | `telemetryBinding.columnBindings` | telemetryBinding.ts:53 | 协议列号字符串 → 同列 conveyor 实体 ID 数组（可多对多） | | `telemetryBinding.expectedIntervalMs` | :48（阈值计算 :211-213） | staleAfterMs = ×3 且 ≥2000ms | | `dataDriven.fixedNodes` | rgvDriver.ts:321-326 | 固定轨道节点，缺失回退正则 `/^A(?:3[7-9]\\|4[0-6])/i` | | `dataDriven.cargo.front/backNodes` | rgvDriver.ts:244-251 | 载货台面节点 | | `dataDriven.motion.travel.speed` | rgvDriver.ts:154-155 | 默认 0.8 m/s（types.ts:102） | ### MQTT 消费 `front_y/back_y` 当前列(:107-108)、`go_column` 目标列（非 0 优先，:116..."
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-6",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "parametric",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 3. 堆垛机 stacker",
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
      "readstackerinspectorspeed",
      "readspeed"
    ],
    "content": "### 参数化配置 | 配置 | 位置 | 语义 | |---|---|---| | Inspector `travelSpeed/liftSpeed/forkSpeed` | stackerDriver.ts `readStackerInspectorSpeed` | 读 modelAsset.parameterValues；显式设置后优先级最高，不被 RPM 覆盖，行走/升降也不再叠加自适应追赶 | | `dataDriven.motion.{travel,lift,fork}.speed` | 同上 `readSpeed` | 未设置 Inspector 且 RPM 缺失时回退 | | 常量默认 0.8 / 0.3 / 0.25 m/s | types.ts:15-17 | 最终回退 | | MQTT `rpm_*` × `rpmToMetersPerSecond` | 同上 `readSpeed` | 仅在未设置对应 Inspector 速度时参与，取 RPM 绝对值换算（默认系数 0.01） | | Locator `rowNumber/startColumn/startLayer/columns/layers/columnReversed/cellSteps/cellSize` | S..."
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-7",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "twin_telemetry",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 4. 多穿小车 shuttle",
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
      "stage1nodes",
      "stage2nodes"
    ],
    "content": "堆垛机的水平裁剪版：仅 Z 轴水平走行（无升降，**层变化直接闪现对齐目标格层高位**），货叉沿模型 X 轴伸缩。**两段式货叉按比例联动**：一段（`stage1Nodes`）行程为总行程一半、二段（`stage2Nodes`）为全行程，同步启动同步到位（二段速度 = 一段 2 倍）。**环抱式载货**（非托起）：夹抱臂从货物前后两侧夹取，货箱几何中心锚定二段叉几何中心（水平），货物底面贴合**载货平面**（`cargoDeckNodes` 包围盒顶面）——载货平面即整车 Y 层对齐基准，与货格支撑位持平，夹取/收回全程货物高度不变。**库位匹配双路**：先按 Locator `deviceAssetCode` ↔ 小车 assetCode（设备绑定），未命中回退 Locator `aisleCode` ↔ 模型参数 `aisleCode`（巷道匹配）。 ### 参数化配置 | 配置 | 位置 | 语义 | |---|---|---| | 模型参数 `aisleCode` | 模型包 modelParameters / parameterValues | 巷道编号：设备绑定货格未命中时的回退匹配；空值不参与巷道匹配（一次性告警） | | Inspector `travelSpeed/forkSp..."
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-8",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "twin_telemetry",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 5. 货架 shelf",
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
      "shelf.model.ts",
      "layercount"
    ],
    "content": "### 参数化配置（模型脚本 `shelf.model.ts`） | 配置 | 位置 | 默认 | |---|---|---| | `layerCount` / `columnCount` | :30/:33 | 1 / 1（上限 20/100，:186-187） | | `cellWidth` / `cellHeight` / `cellDepth` | :36/:39/:42 | 0.801 / 4.525 / 1.183 m | | `supportLegHeight` | :45 | 0.904 m | | `doubleDeepEnabled` / `deepSlotGap` | :52/:55 | false / 0.2（双排深位） | | `enableBuiltInSlots` | :58 | false，开启后派生内置货格 | | `slotColumnRatio` | :61 | 1（1..8），1 个实物货格列向分裂的逻辑列数：逻辑列数 = columnCount × ratio、逻辑格宽 = cellWidth / ratio，物理结构不变；`to_x` 按连续逻辑列号寻址 | | `bodyColor` / `beamColor` | — | 本体/横梁颜色 | 货格 L..."
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-9",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "twin_telemetry",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 6. 物料提升机 lift",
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
      "liftspeed"
    ],
    "content": "RGV 的垂直版：RGV 水平绑定「列」（columnBindings），lift 垂直（Y 轴）绑定「层」，分**来料层绑定**（incomingLayerBindings，取货上台）与**送料层绑定**（outgoingLayerBindings，放货下台）。**双工位载货**：载物台按物理运行轨迹分前（step1，来料侧）后（step2，送料侧）两个区域，可同时载两箱，在台上排队（先收的进 step2 后端，后收的进 step1 前端），送料端 step2 先出、step1 平移到后端再出；货物随载货台升降。 ### 参数化配置 | 配置 | 位置 | 语义 | |---|---|---| | `telemetryBinding.incomingLayerBindings` | telemetryBinding.ts | 来料层号(正整数字符串) → conveyor 实体 ID 数组（同层可绑多台） | | `telemetryBinding.outgoingLayerBindings` | telemetryBinding.ts | 送料层号 → conveyor 实体 ID 数组 | | Inspector `liftSpeed` 参数 | modelAsset.parameterVa..."
  },
  {
    "chunkId": "docs-device-runtime-drive-guide-10",
    "sourceDoc": "docs/device-runtime-drive-guide.md",
    "category": "twin_telemetry",
    "title": "设备运行时驱动指南（conveyor / rgv / stacker / shuttle / shelf / lift / deviceSpawner） · 7. 小车提升机 hclift",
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
      "layerchangeplatform",
      "aislecode"
    ],
    "content": "多穿库的**真实换层设备**：竖版 RGV——提升部件沿模型 Y 轴升降，按**巷道**与多穿库的换层站台货格对应（同巷道多穿货架的 `layerChangePlatform` Locator）。只托举多穿小车换层，**不交接货箱**（无货物状态机，比 lift 少整套 stations/handoff）。 ### 参数化配置 | 配置 | 位置 | 语义 | |---|---|---| | 遥测绑定 `aisleCode` | 数据驱动 Inspector（telemetryBinding，同 RGV 列绑定模式） | 绑定巷道编号：MQTT 寻址数据源——`task_target_level` 靠它找到同巷道多穿库的换层站台；空串时不参与巷道匹配，仅靠站台 `deviceAssetCode` 命中 | | Inspector `liftSpeed` 参数 | modelAsset.parameterValues | 载货台升降速度，优先级最高（同 lift 链路） | | `dataDriven.device.devType = 'hclift'` | 模型包脚本 | 专用驱动识别（shuttle 策略：仅 devType 判定，不维护 capable 标志） | | `dataDriven...."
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
    "chunkId": "docs-digital-twin-camera-control-standard-4",
    "sourceDoc": "docs/digital-twin-camera-control-standard.md",
    "category": "cinematics_roam",
    "title": "数字孪生相机运动幅度统一标准 · 4. 模型表面的视角操作",
    "tags": [
      "digital",
      "twin",
      "camera",
      "control",
      "standard",
      "数字孪生相机",
      "运动幅度统一",
      "标准",
      "模型表面的视",
      "角操作",
      "alpha",
      "beta"
    ],
    "content": "“模型视角穿透”指相机输入不被模型拾取层阻断，不是模型透明或网格物理碰撞： - 在模型表面按右键旋转、中键平移或使用滚轮时，相机操作正常执行； - `Ctrl+左键`平移只要实际驱动相机，就不执行模型选择； - 普通左键短点击仍选择模型； - 左键会话只要 Babylon 已累计相机输入，或 `alpha`、`beta`、`radius`、`target` 已变化，就优先按相机操作处理； - 没有驱动相机且按下/释放距离不超过 `4 px` 时，才执行模型拾取。"
  },
  {
    "chunkId": "docs-digital-twin-camera-control-standard-5",
    "sourceDoc": "docs/digital-twin-camera-control-standard.md",
    "category": "cinematics_roam",
    "title": "数字孪生相机运动幅度统一标准 · 5. 实现约束",
    "tags": [
      "digital",
      "twin",
      "camera",
      "control",
      "standard",
      "数字孪生相机",
      "运动幅度统一",
      "标准",
      "实现约束",
      "cameracontrolstandard.ts",
      "radius",
      "scenesettings.sensitivity"
    ],
    "content": "- `cameraControlStandard.ts` 是键位恢复、角度/像素、屏幕空间平移、缩放步长和近距保护的统一实现； - 创建视口及视角动画恢复控制时统一调用 `attachDigitalTwinCameraControl()`；该入口会在 Babylon 完成 `attachControl()` 兼容参数写入后恢复中键平移、右键旋转和当前灵敏度，禁止业务代码直接重绑相机； - 平移比例在渲染前依据最新 `radius`、FOV 和画布高度同步；透视近裁剪面依据最新 `radius` 同步； - 创建视口时必须传入当前场景 `sceneSettings.sensitivity`，发布 Viewer 还要监听画布 `ResizeObserver` 和窗口 `resize`；引擎尺寸变化后重新应用该灵敏度，不得只按默认值 10 或启动时的小画布计算一次平移； - 标准应用必须幂等，重复执行不得产生重复鼠标映射； - Gizmo 拖拽不得重新 `attachControl()` 并破坏中键平移； - 调整标准时应同步版本、文档和契约测试，不得只修改某个页面。"
  },
  {
    "chunkId": "docs-digital-twin-camera-control-standard-6",
    "sourceDoc": "docs/digital-twin-camera-control-standard.md",
    "category": "cinematics_roam",
    "title": "数字孪生相机运动幅度统一标准 · 6. 回归验收",
    "tags": [
      "digital",
      "twin",
      "camera",
      "control",
      "standard",
      "数字孪生相机",
      "运动幅度统一",
      "标准",
      "回归验收"
    ],
    "content": "1. 左键短点击模型仍可选择； 2. 左键空白点击仍可清空选择； 3. 右键在空白和模型表面都可旋转； 4. 中键在空白和模型表面都可平移； 5. `Ctrl+左键`仍可平移且不会误选模型； 6. 滚轮在空白和模型表面都可缩放； 7. 默认旋转输入为 `0.3°/px`； 8. 相同画布位移在远近视角下保持近似一致的屏幕平移幅度； 9. 默认滚轮步长为当前距离的 `5%`； 10. 编辑器、运行预览和发布 Viewer 的结果一致； 11. Gizmo 拖拽结束后中键平移仍然有效； 12. 透视相机缩远时近裁剪面随半径提高，正交视图与贴近模型的近景仍保持 `0.02 m` 下限； 13. 普通模型聚焦保持包围盒中心、当前水平方向和斜上方 `45°`；单台堆垛机（含 miniload）透视聚焦使用机身下部目标和端面平视，排除固定轨道；正交、多选保留原规则； 14. 普通模型聚焦距离优先为 `2 m`、最大 `3 m`；单台堆垛机透视近景最大 `8 m`；显式调用的距离上限优先，环境全景仍可显式取消上限并保留当前观察方向。 自动契约测试位于 `tests/digitalTwin/cameraInteractionStandard.test.ts`、`tests/digitalTwin/assetFoc..."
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
    "chunkId": "docs-digital-twin-effects-4",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 输送方向箭头",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "输送方向箭头"
    ],
    "content": "参考输送线方向示意图新增六种独立预设：单一直线箭头、连续箭头流向、分段式箭头、宽幅带式箭头、双列前进箭头、高速流动箭头。卡片带轮廓预览，可拖入场景或设备“表面箭头”样式框，详见输送方向箭头配置和发布。"
  },
  {
    "chunkId": "docs-digital-twin-effects-5",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 示意图 01：建筑与模型外观",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "示意图",
      "01",
      "建筑与模型外",
      "model-outline",
      "model-edges",
      "model-emissive",
      "model-scan"
    ],
    "content": "| 编号 | 示意图能力 | 组件 / 入口 | 使用条件 | | --- | --- | --- | --- | | 01 | 轮廓高亮 | `model-outline` | 绑定模型或基础网格，设置轮廓颜色和宽度。 | | 02 | 建筑棱线发光 | `model-edges` | 根据模型原有几何棱线描边；细分网格的结果由模型拓扑决定。 | | 03 | 自发光与光晕 | `model-emissive` | 将灯带、标识等独立部件作为目标；整个建筑作为目标时影响整个目标。 | | 04 | 建筑扫光 | `model-scan` | 绑定模型，设置扫描轴向、宽度和周期。 | | 05 | 高度渐变着色 | `height-gradient` | 在主色与辅助色之间按模型世界高度渐变。 | | 06 | 全息投影 / 线框模型 | `hologram` | 在目标几何上显示半透明线框。 | | 07 | 透明透视 / X-Ray | `xray` | 绑定外壳并降低不透明度；内部设备与结构必须原本存在。 | | 08 | 溶解出现 / 模型生长 | `dissolve` | 默认单次播放；设置生长轴向、时长、显示上限和循环。显示上限 100% 时，完成后恢复完整原始外观；循环播放会在完成后..."
  },
  {
    "chunkId": "docs-digital-twin-effects-6",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 场景属性：模型入场动画",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "场景属性",
      "模型入场动画"
    ],
    "content": "在场景属性的“模型入场动画”中开启入场效果。旧场景默认关闭；进入编辑器运行态或打开新的发布 Viewer 场景会话时播放，等待模型和材质就绪，并在加载遮罩及已有开场动画结束后开始。退出运行态、取消或切换场景会恢复原材质。浏览器后台、容器隐藏或支持可见性通知的宿主隐藏时暂停动画计时。新进入场景的动态设备不重复触发入场。 支持柔和渐显、蓝光扫描显现、溶解生成、线框转实体、粒子聚合、部件归位、波纹扩散显现、分区依次出现八种效果。通用参数包括启用、效果、作用范围、时长、延迟和循环；颜色与强度、扫描轴向与反向、分区间隔、粒子数量/尺寸/汇聚范围、归位距离和循环停留按当前效果显示。零延迟、零强度、零偏移等显式值会保存，不被默认值覆盖。 - 作用范围可选全部模型（含环境），或指定模型。全部范围包含可见且已加载的环境模型、业务模型和基础网格；指定列表可选择“环境模型”单独播放。环境使用同一套效果与参数，在分区效果中先于业务模型出现；隐藏或透明度为零的环境不参与。天空盒和编辑标记不参与。模型阵列按来源模型整组播放，指定列表不包含阵列副本。 - 全部模型范围下，动态生成的料箱和设备、库存批次、定位线框、CAD 线稿、输送线轨迹、设备运动箭头、场景特效以及图片、视频和大屏覆盖内容会在准备和首次入场期间隐藏，首次入场完成..."
  },
  {
    "chunkId": "docs-digital-twin-effects-7",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 示意图 02：区域、范围与扫描",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "示意图",
      "02",
      "区域",
      "范围与扫描",
      "light-wall-fence",
      "boundary-flow",
      "area-fill"
    ],
    "content": "| 编号 | 示意图能力 | 组件 / 入口 | 使用条件 | | --- | --- | --- | --- | | 01 | 发光围栏 / 动态光墙 | `light-wall-fence` | 使用原有专用光墙面板，支持闭合轮廓、高度、透明度和流动速度。 | | 02 | 区域边界流光 | `boundary-flow` | 按 3–128 个区域轮廓点形成闭合流光边界。 | | 03 | 区域半透明填充 | `area-fill` | 填充 X/Z 平面多边形；支持凹多边形，不接受自交、折返或共线轮廓。 | | 04 | 扩散光圈 / 波纹扩散 | `ripple-ring` | 在实体锚点向外扩散光圈。 | | 05 | 呼吸光圈 | `breathing-ring` | 以周期变化的亮度强调锚点区域。 | | 06 | 雷达扫描 / 扇形扫描 | `radar-sector` | 新版扇形扫描，半径控制范围。 | | 07 | 定位光柱 / 光锥 | `light-pillar` | 新版垂直光柱，半径和高度控制体积。 | | 08 | 半球罩 / 能量罩 | `energy-dome` | 以锚点为中心显示半球范围，半径控制底面，高度控制罩顶。 |"
  },
  {
    "chunkId": "docs-digital-twin-effects-8",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 发光灯带",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "发光灯带"
    ],
    "content": "从特效库“路径与物流”拖入“发光灯带”，在 Inspector 设置灯带长度、宽度和高度，以及主颜色、强度和不透明度。灯带以实体原点为中心，长度沿局部 X 轴、宽度沿局部 Z 轴、高度沿局部 Y 轴；使用 Transform 调整位置、旋转和缩放，无需设置路径。尺寸对应灯芯，光晕向灯芯外围延伸。灯带只显示自身的发光与光晕，不创建光源，也不会照亮附近物体或产生阴影。旧场景的路径点保留但不再控制形状，原灯带会改为直线，初始长度按原路径首尾距离估算，宽度和高度取原灯带宽度；旧照明参数保留但不再生效。已有发布包需重新发布匹配的 Viewer 资源才能应用此变更。"
  },
  {
    "chunkId": "docs-digital-twin-effects-9",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 示意图 03：路径、物流与流向",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "示意图",
      "03",
      "路径",
      "物流与流向",
      "flow-path",
      "flow-arrows",
      "fly-line"
    ],
    "content": "| 编号 | 示意图能力 | 组件 / 入口 | 使用条件 | | --- | --- | --- | --- | | 01 | 流光路径 | `flow-path` | 使用 2–128 个局部坐标点定义路径。 | | 02 | 流动箭头 | `flow-arrows` | 新版路径箭头沿配置方向移动。 | | 03 | 飞线 | `fly-line` | 以配置路径的首尾点生成弧线，高度控制拱高。 | | 04 | 轨迹拖尾 | `motion-trail` | 绑定目标后记录实际运动轨迹；未绑定时沿配置路径演示。 | | 05 | 路径逐段点亮 | `path-reveal` | 按路径进度逐步点亮，支持循环和播放一次后停留。 | | 06 | 管道流动 / 能量流动 | `pipe-flow` | 沿三维折线绘制管线与流光，不自动识别模型内的管道走向。 | 相邻路径点至少间隔 0.001 米，坐标绝对值不超过 100000 米。路径特效只负责展示；创建路径不会自动配置 AGV、输送线或其他设备的控制逻辑。"
  },
  {
    "chunkId": "docs-digital-twin-effects-10",
    "sourceDoc": "docs/digital-twin-effects.md",
    "category": "effects_screens",
    "title": "数字孪生特效组件 · 示意图 04：设备状态、交互与空间数据",
    "tags": [
      "digital",
      "twin",
      "effects",
      "数字孪生特效",
      "组件",
      "示意图",
      "04",
      "设备状态",
      "交互与空间数",
      "alarm-manager",
      "breathing-ring",
      "chart-marker"
    ],
    "content": "| 编号 | 示意图能力 | 组件 / 入口 | 使用条件 | | --- | --- | --- | --- | | 01 | 状态变色 | `alarm-manager`，特效库“状态变色” | 在报警管理器中配置运行状态或自定义属性、触发值、目标和覆盖颜色。不同状态需按已有监听规则配置。 | | 02 | 告警呼吸 | `alarm-manager`，特效库“告警呼吸” | 沿用现有遥测报警条件，已命中的目标材质以 1.6 秒周期平滑呼吸；未报警对象不启用呼吸，解除或停止预览后恢复。独立 `breathing-ring` 用于常驻定位光圈。 | | 03 | POI 悬浮标签 | `chart-marker`，特效库同名入口 | 在图表立标中设置文本、悬浮高度、面向摄像机及数据字段，也可绑定中台大屏。 | | 04 | 引线标注 | `chart-marker`，特效库同名入口 | 在图表立标中选择“线形”外观并配置位置、悬浮高度和文本。 | | 05 | 悬停提示 / 点击信息卡 | `click-event-binding`，特效库“点击信息卡” | 使用已有点击 / 货格点击事件与展示图表配置。当前接入的是点击信息卡，单纯鼠标悬停不会自动触发该组件。 | | 06 | 设备运行联动动画..."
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
    "chunkId": "docs-domain-guides-4",
    "sourceDoc": "docs/domain-guides.md",
    "category": "twin_telemetry",
    "title": "领域专题说明（模型 / MQTT / POI） · Stacker 堆垛机参数化说明",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "stacker",
      "堆垛机参数化",
      "appearancecolor",
      "stacker.glb",
      "pbrmaterial",
      "multimaterial"
    ],
    "content": "`appearanceColor` 在 Inspector 中显示为“模型外观颜色”，使用 `#RRGGBB` 格式，默认值为 `#ffffff`。默认白色只作为现有 PBR 贴图的乘色，因此旧场景与未配置实例保持原外观；非法颜色会回退白色，不会中断模型参数更新。运行脚本为每个 Stacker 实例按原材质懒克隆并复用专属材质，颜色反复修改不会持续创建新材质，多个实例也不会互相串色；脚本停止时会先恢复原材质，再释放克隆材质且不强制销毁共享贴图。当前 `Stacker.glb` 已验证为 13 个独立 `PBRMaterial`；若未来模型改用 `MultiMaterial`，需要同步扩展 `subMaterials` 处理与回归验证。 `F:\\3d-models\\models\\Stacker` 模型包中的 `forkGap` 表示两根货叉中心线之间的目标间距，不是基于原始位置的额外偏移量；脚本会读取两根货叉的基线世界中心，围绕中心对称设置目标间距，并把世界位移转换回父级本地坐标，避免 GLB 源单位、父节点缩放或局部轴向导致二次外扩。 模型实体被旋转后，Stacker 脚本会从模型内容根节点的当前世界矩阵读取局部 X/Y/Z 参数轴：主体长度沿模型局部 Z 轴、主体和载货台高度沿模型局部 Y 轴、..."
  },
  {
    "chunkId": "docs-domain-guides-5",
    "sourceDoc": "docs/domain-guides.md",
    "category": "twin_telemetry",
    "title": "领域专题说明（模型 / MQTT / POI） · 一体式顶升移载 YZJ 参数化说明",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "一体式顶升移",
      "yzj",
      "zt.2",
      "ban.4",
      "gt.3",
      "yzj.glb"
    ],
    "content": "`C:\\Users\\WY\\Desktop\\models\\YZJ` 是“一体式顶升移载”源模型包，项目实际加载副本位于 `C:\\Users\\WY\\Desktop\\models\\Assets\\Models\\YZJ`。参数化脚本继续按 GLB 的真实结构处理：`ZT.2` 是主体、腿和电机所在的单体网格，`Ban.4` 是辊筒框架，`GT.3` 是可复制的辊轮模板；`YZJ.glb` 本体不修改。 Inspector 的主参数按参考图片设置为：`长度 = 1.8276m`、`宽度 = 1.0621m`、`高度 = 0.6478692m`、`主体颜色 = #387368`、`辊筒框架位置 = 0.1576491m`、`辊筒框架长度 = 1.021932m`、`电机位置 = 0.1814833m`、`辊筒密度 = 0.6`，以及默认启用的 `显示腿A`、`显示腿B`、`显示电机`、`辊轮皮`。为保留既有 MQTT 方向箭头的贴图解析能力，面板末尾继续保留 `方向箭头贴图（运行兼容）`。 `长度/宽度/高度` 使用图片数值作为当前 GLB 基线，不会在默认加载时二次变形；长度仍采用端部保护的顶点分段拉伸，保持画面左侧对接端固定、只向右侧延长。`辊筒框架位置` 是图片中的绝对基线位置，运行时换算为相对当前 GL..."
  },
  {
    "chunkId": "docs-domain-guides-6",
    "sourceDoc": "docs/domain-guides.md",
    "category": "twin_telemetry",
    "title": "领域专题说明（模型 / MQTT / POI） · 导入模型资产编号说明",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "导入模型资产",
      "编号说明",
      "modelasset.assetcode",
      "yzj01-a1b2c3d4",
      "defaultassetcode",
      "assetcode"
    ],
    "content": "`modelAsset.assetCode` 是导入模型的场景实例级资产编号，用于后续动画数据按模型实例识别。模型包扫描会从已登记的同包 TypeScript 模型脚本中只读提取 `dataDriven.device.defaultAssetCode` 默认前缀；导入实例时会生成 `默认前缀-实体短ID`，例如 `YZJ01-A1B2C3D4`。如果脚本未声明默认前缀，则使用 `MODEL-实体短ID` 兜底。 `defaultAssetCode` 只作为模型库导入时的编号前缀，不是完整实例编号；同类模型多次导入或复制粘贴时，会用新实体 ID 重新生成 `assetCode`，避免不同实例共享同一个动画识别编号。旧场景文件缺少 `modelAsset.assetCode` 时，加载阶段会自动补齐编号。 模型阵列副本名称始终根据源对象名称生成，与资产编号规则相互独立：名称末尾有数字时按副本序号递增并保留位宽，例如 `测试 1001` 依次生成 `测试 1002`、`测试 1003`；只有字符串时依次追加 `1`、`2`，不会添加“副本”。阵列弹窗支持为本次阵列填写一次性资产编号规则，规则只写入本次阵列结果，原对象不变。导入模型的每个阵列结果都是具有稳定 ID、名称、资产编号和完整 Transform..."
  },
  {
    "chunkId": "docs-domain-guides-7",
    "sourceDoc": "docs/domain-guides.md",
    "category": "twin_telemetry",
    "title": "领域专题说明（模型 / MQTT / POI） · POI 模型生成器",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "模型生成器",
      "warehouseflow",
      "defaulttarget"
    ],
    "content": "在 Project 面板切换到 `POI库` 后，仍可点击“模型生成器”或把卡片拖入 Scene View 任意位置；点击默认放在世界原点，拖拽按鼠标与 `y = 0` 地面平面的交点放置青色配置标记。选中后 Inspector 使用紧凑布局，`POI名称` 与 Transform 只编辑该青色标记的位置、旋转和缩放，便于把配置入口放在场景任意处；它不参与普通 Conveyor、普通 Stacker 或 `warehouseFlow` 的货物坐标计算。派生模型不能作为独立 Hierarchy 实体编辑。 Inspector 配置字段： - `共享生成模板`：保留原 `defaultTarget` 字段，从模型库拖入项目普通模型，或拖入内置 `立方体 / 球体 / 地面`；它是普通 Conveyor、普通 Stacker 与 `warehouseFlow` 共同复用的场景级默认模板，编辑态永远不实例化，只显示现有青色线框标记。 - `生成规则`：规则按列表从上到下执行，可添加、删除、上移和下移。每条规则保存稳定 ID、属性名、属性值和 `规则覆盖模型（可选）`；属性名为空时运行时忽略，规则目标为空但规则命中时使用共享生成模板。暂无规则或没有规则命中时直接使用共享生成模板。 - `元数据销毁时长`：默..."
  },
  {
    "chunkId": "docs-domain-guides-8",
    "sourceDoc": "docs/domain-guides.md",
    "category": "twin_telemetry",
    "title": "领域专题说明（模型 / MQTT / POI） · 特效库内置 EFF 特效",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "特效库内置",
      "eff",
      "transform"
    ],
    "content": "在 Project 面板切换到 `特效库` 后，可点击任一 EFF 卡片在世界原点创建，也可把卡片拖入 Scene View，按鼠标与 `y = 0` 地面平面的交点创建特效实体。EFF 实体进入 Hierarchy，并像普通场景对象一样支持选中、Gizmo、显隐、锁定、分组、复制、粘贴、阵列、删除、撤销/重做和场景保存重载。 当前内置 16 种 EFF： - 告警定位：报警脉冲光圈、旋转警示灯、定位光柱、雷达扫描圈。 - 消防与事故：火焰、烟雾、火花飞溅。 - 泄漏与流体：蒸汽泄漏、气体泄漏、水流喷射。 - 流向与物流：管线流动粒子、管线流动箭头、移动双箭头、货物目标定位框、输送方向箭头、疏散路线。 Inspector 使用统一参数模型： - `特效类型`：可在 16 个内置预设之间切换；切换时应用新类型的推荐默认参数。 - `启用特效`：关闭后保留实体和配置，但停止显示及动画。 - `主颜色 / 辅助颜色`：控制主体、渐变、边缘光或尾迹颜色。 - `强度`：控制发光、透明度和整体视觉强度，范围 `0.1–3`。 - `速度`：控制旋转、流动、脉冲和粒子速度，范围 `0.1–5`。 - `密度`：控制粒子发射率、重复箭头或视觉单元数量，范围 `0.1–2`。 - `Transform`：Posi..."
  },
  {
    "chunkId": "docs-domain-guides-9",
    "sourceDoc": "docs/domain-guides.md",
    "category": "twin_telemetry",
    "title": "领域专题说明（模型 / MQTT / POI） · MQTT 配置入口",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "配置入口",
      "scenedocument.mqttconfig",
      ".scene.json",
      "cycle"
    ],
    "content": "Toolbar 的 `MQ` 按钮用于维护场景级 MQTT 配置。弹窗包含“启用配置”、“本地模拟”、“模拟资产”、“模拟场景”、“间隔(ms)”、“IP/域名”、“地址”和“Topic”字段；如果只填写 IP/域名，保存时会按默认 MQTT over WebSocket 端口和路径生成 `ws://<IP>:8083/mqtt`，如果填写完整地址则以完整地址为准。 弹窗同时显示当前运行时连接状态和最近错误，并提供订阅选择、样例 Topic 与 payload 的本地解析预览；预览只生成标准化快照，不写入遥测仓库，也不会向设备发布消息。 该配置会写入当前 `SceneDocument.mqttConfig` 并随 `.scene.json` 保存、加载。启用后运行时通过 MQTT over WebSocket 连接 broker 并订阅 PLC/MQTT 遥测数据；通用默认订阅 topic 为 `dt/factory/logistics/+/+/twindatadriven/joint`。 如果启用“本地模拟”，运行时不会连接 MQTT broker，而是把模拟 payload 通过与真实 MQTT 相同的 EPV 解析入口写入内存遥测通道。Stacker 场景支持 `cycle`、`target..."
  },
  {
    "chunkId": "docs-domain-guides-10",
    "sourceDoc": "docs/domain-guides.md",
    "category": "twin_telemetry",
    "title": "领域专题说明（模型 / MQTT / POI） · Stacker MQTT 动作解析与目标位规则",
    "tags": [
      "domain",
      "guides",
      "领域专题说明",
      "模型",
      "mqtt",
      "poi",
      "stacker",
      "devicecode",
      "modelasset.assetcode",
      "mode",
      "front_task",
      "back_task"
    ],
    "content": "Stacker payload 使用通用 `data[]` 数组承载点位，DDJ2 堆垛机数据应发布到 `dt/factory/logistics/stacker/DDJ2/twindatadriven/joint`。运行时按每项的 `e` 校验资产来源，按 `p` 识别字段，读取 `v` 作为当前值。 | `data[].p` | 用途 | | --- | --- | | `deviceCode` | PLC 侧设备编号或设备类型辅助字段；模型匹配仍以 topic 资产编号和 `modelAsset.assetCode` 为准。 | | `mode` | 设备模式；运行时写入状态日志和 metadata，用于现场判断自动/手动/故障等状态。 | | `front_task`、`back_task` | 前叉、后叉当前任务号或任务计数。 | | `signalBits`、`front_signalBits`、`back_signalBits` | 整机、前叉、后叉信号位快照；第一版用于 metadata 与排查，不直接改变几何运动。 | | `movement_x`、`movement_y` | 水平行走和载货台升降的连续运动方向。 | | `front_movement_z`、`back_mov..."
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
    "chunkId": "docs-editable-compositions-4",
    "sourceDoc": "docs/editable-compositions.md",
    "category": "scene_architecture",
    "title": "可编辑组合模型 · 升级",
    "tags": [
      "editable",
      "compositions",
      "可编辑组合模",
      "升级",
      "9.12.0"
    ],
    "content": "先部署支持组合接口的数据中台后端，并执行 Flyway `V89__editable_environment_compositions.sql`，再部署中台前端和新版桌面编辑器。旧环境模型仍使用原 GLB 协议，组合不会进入场景单例环境替换入口。 本次新增官方 `@babylonjs/serializers`，固定为与现有 Babylon 运行时一致的 `9.12.0`，用于静态 GLB 预览。参数化和交互行为仍由原成员运行时执行。"
  },
  {
    "chunkId": "docs-editable-compositions-5",
    "sourceDoc": "docs/editable-compositions.md",
    "category": "publish_history",
    "title": "可编辑组合模型 · 验证",
    "tags": [
      "editable",
      "compositions",
      "可编辑组合模",
      "验证"
    ],
    "content": "- `npm run typecheck` - `npm run test:model-array` 与 `npm run test:composition-array` - `npm run smoke:composition-array` 验证真实右键阵列、Shift 拖轴、保存重开及 WebGL 画面；使用该夹具发布时设置 `COMPOSITION_PUBLISH_FIXTURE_ROOT=output/playwright/composition-array` - `node --experimental-strip-types --test tests/editor/composition.test.ts tests/editor/compositionPackage.test.ts` - `node --test tests/editor/compositionRemote.test.mjs` - `node scripts/smoke-editable-composition.mjs` - 完成 `npm run build` 和上述 UI 回归后，运行 `node node_modules/electron/cli.js tests/digitalTwin/compositionP..."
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
    "chunkId": "docs-effect-configuration-v2-4",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定 · 3. 按模型类型跟随运行时生成实例",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "按模型类型跟",
      "随运行时生成",
      "实例"
    ],
    "content": "1. 添加“目标跟随”，启用详细配置，目标来源选择“模型类型（模型库模板）”。 2. 从模型库拖入需要跟随的类型。编辑场景没有同类实例时显示等待生成，可以直接保存。 3. “实例来源”选择全部、编辑场景模型或运行时生成模型；运行时生成范围可进一步限定某个生成器。 4. 选择实例编号类型。设备使用资产编号，货物使用容器编号；需要按承载者定位货物时选择承载设备资产编号。编号始终精确保留前导零。 5. 按需要限定数据源、协议类型和编号。例如设备身份为 factory-a / rgv / \"000317\"。类型与编号是两层条件，不将模型显示名称当作协议设备类型。 6. “实例定位方式”选择唯一匹配时自动跟随，或运行时手动选择。编号可以留空；同类型多实例时不会任取第一项。 7. 设置锚点、视角、前向轴、距离、高度、平滑与限速。例如水平距离 10 米、高度 5 米、平滑时间 0.3 秒、最大追赶速度 8 米/秒；最大速度为 0 时不限制。 8. 进入运行预览。场景左上方“目标跟随”面板显示等待、加载、当前实例及可选候选；生成模型就绪后再开始跟随。Viewer 提供相同面板。 实例选项显示场景/运行时来源、业务编号和加载状态。加载中、隐藏或加载失败的候选不能手动选中。运行目标的选择只保存在本次会话，预览锁定时也..."
  },
  {
    "chunkId": "docs-effect-configuration-v2-5",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "twin_telemetry",
    "title": "数字孪生特效详细配置与数据绑定 · 4. 四种数据来源",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "四种数据来源"
    ],
    "content": "| 数据来源 | 配置与行为 | | --- | --- | | 静态配置 | 使用手工专用参数，不发起取数。适合装饰、固定区域、人工剖切等。 | | 继承目标模型 MQTT | 使用目标实际设备身份读取快照；类型绑定还可明确选择承载设备身份。完整配置的设备三元组可在实例出现前测试，容器编号不能替代设备号。多目标效果在运行时逐个继承各自身份；手动“测试取数”可选择一个已有场景模型作为样例，不更改实际绑定范围。 | | 独立 MQTT 设备 | 明确填写 MQTT 数据源、协议类型和资产编号；特效数据设备可以与挂载模型不同；这里显式绑定的同一设备数据会共享应用到全部目标。 | | 中台托管 HTTP | 选择已注册 HTTP JSON 数据源，或查询中台设备最新遥测。地址和认证来自应用/项目运行配置，特效配置中不接受任意 URL、请求头和凭据。 | MQTT 两种方式都复用已有连接和设备快照，不为每个效果新建连接。“测试取数”不会主动连接 Broker；应确保现有运行预览或设备数据链路已经收到该设备的数据。 ### 中台 HTTP 的两种取数方式 **已注册 HTTP JSON 数据源**填写数据源管理中的正整数字符串 ID，例如 `\"42\"`。运行时调用： ```text POST api/v1/..."
  },
  {
    "chunkId": "docs-effect-configuration-v2-6",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定 · 5. 字段映射、单位与触发",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "字段映射",
      "单位与触发",
      "speed",
      "data.temperature",
      "responsebody"
    ],
    "content": "“数据绑定”整组属性先作为草稿编辑，再点击 **“应用数据配置”** 保存。**“测试取数”测试当前草稿，不保存修改**；测试结束会停止测试请求，可中途点击“停止测试”。切换目标、类型或数据配置时旧测试会取消。 字段支持点分路径和数字下标，例如 `speed`、`data.temperature`、`data.items[0].value`，不执行表达式。托管 HTTP 字段路径从 `responseBody` 解析后的业务 JSON 开始，不需要手动穿透中台传输包装；最新遥测和 MQTT 同时支持适配后的字段，以及可用的原始解析数据路径。先看测试返回的字段样例，再决定路径。 每条映射选择一个当前效果支持的目标属性，包括公共颜色、强度、速度、启用状态、适用的通用数值，以及登记为可绑定的专用参数。并非每个结构字段都开放高频绑定。数值换算为： ```text 特效数值 = 来源数值 × 倍率 + 偏移 毫米转米：倍率 0.001 0～100 的百分比转 0～1：倍率 0.01 ``` 可绑定向量参数接收仅含有限 `x`、`y`、`z` 的对象，倍率和偏移应用于三个分量。颜色使用 `#RRGGBB`。缺失、空值、无法转换、越界及合法的数值 0 分开处理，错误不会静默变成 0。 枚举配置使用 JSON 数..."
  },
  {
    "chunkId": "docs-effect-configuration-v2-7",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定 · 6. 热力图、区域分级和三维数据柱的数据集",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "热力图",
      "区域分级和三",
      "维数据柱的数",
      "rows",
      "data.rows",
      "value"
    ],
    "content": "这三类效果提供“空间数据集”：填写记录数组路径、稳定记录 ID、坐标、数值和标签字段。根数组使用 `$`；对象中的数组可使用 `rows` 或 `data.rows`。最多处理 64 条记录，超限、重复 ID、无效坐标和缺失数值会提示。 例如，托管数据源返回的业务 JSON 为： ```json { \"rows\": [ { \"id\": \"A\", \"name\": \"仓储区\", \"x\": 12000, \"y\": 0, \"z\": 5000, \"value\": 38 }, { \"id\": \"B\", \"name\": \"包装区\", \"x\": 18000, \"y\": 0, \"z\": 7000, \"value\": 52 } ] } ``` 可配置数组路径 `rows`，记录 ID `id`，坐标 `x/y/z`，数值 `value`，标签 `name`，坐标换算倍率 `0.001`。换算后单位为米；点位数据需要有效的 X、Y、Z，二维数据也应提供数值为 0 的 Y。 坐标空间选择“相对特效的局部坐标”或“场景世界坐标”。世界坐标在运行时按特效变换换算到局部，避免特效本身平移后重复偏移。记录按稳定 ID 对齐，接口数组顺序变化不会把数值套到另一处位置。 **已经绘制了区域多边形时，区域分级按区域 ID 更新指标**..."
  },
  {
    "chunkId": "docs-effect-configuration-v2-8",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定 · 7. 场景绘制路径和轮廓",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "场景绘制路径",
      "和轮廓"
    ],
    "content": "以下效果支持“场景绘制”：流光路径、流动箭头、飞线、轨迹拖尾、路径逐段点亮、管道流动、疏散路线、区域边界流光、区域填充、水面、光墙围栏和区域分级。 1. 选中特效，区域分级先填写或选择“绘制区域 ID”。 2. 点击“场景绘制”，在场景地面上按顺序左键添加点。 3. 观察临时青色点线；需要修改时点击“撤销绘制点”。 4. 点击“应用绘制”一次提交，或点击“取消”/按 Esc 丢弃草稿。 路径至少 2 点，闭合路径及区域至少 3 点，最多 128 点；拒绝重复、折返重叠和自交。轮廓自动闭合，不需要重复点击首点。点位通过实际特效根节点的世界矩阵换算为局部坐标，兼容旋转和非均匀缩放；不使用屏幕坐标直接保存。 光墙只存局部 X/Z 轮廓，显示沿用已有底部标高、高度和透明度。区域及水面轮廓按局部 X/Z 投影检查，不适合退化为一条线的垂直投影。水面绘制后自动启用多边形水域。区域分级只替换指定 ID 的轮廓，并保留该区域数值。飞线取首尾点作为起终点，弧高由专用属性控制。绑定了运动目标的拖尾按实际位置采样，手绘路径主要用于未绑定时的演示。 绘制期间左键由绘制工具接管，不切换场景选中对象；右键/滚轮仍可用于调整视角。切换选中对象、切换场景或进入运行预览时自动取消草稿。临时点线不进入保存数据；应用整个草稿只产生一次..."
  },
  {
    "chunkId": "docs-effect-configuration-v2-9",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定 · 8. 各类专用属性",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "各类专用属性"
    ],
    "content": "| 类别与覆盖效果 | 主要配置能力 | | --- | --- | | 建筑外观 8 类：轮廓高亮、建筑棱线发光、自发光与光晕、建筑扫光、高度渐变、全息、X-Ray、溶解生长 | 部件/材质选择；线宽及棱角阈值；独立发光和光晕；扫光方向、范围、延迟、间隔；局部/世界渐变及颜色断点；全息表面和边线；透明深度策略；生长时长、噪声、完成停留及外部进度。 | | 结构展示 4 类：楼层展开、模型散开（轻量爆炸）、剖切/切片、屋顶淡出 | 显式部件分组、顺序、距离、固定部件；剖切轴、保留侧、切片厚度；明确屋顶部件及淡出时长。 | | 区域与范围 8 类：光墙、边界流光、区域填充、扩散圈、呼吸圈、雷达扇形、定位光柱、能量罩 | 轮廓和标高、光带方向/间距、网格、扩散圈数与衰减、亮度范围、扫描角度/朝向/刻度、柱体上下半径、罩体网格与底圈。 | | 路径与物流 7 类：流光路径、流动箭头、飞线、轨迹拖尾、逐段点亮、管道流动、疏散路线 | 正反方向、实际米/秒速度、闭合和离地偏移；箭头尺寸/间距/数量上限；弧线精度；轨迹采样、距离、长度和保留时间；阶段阈值；管壁透明度、介质、出口标识。 | | 空间数据 4 类：热力图、区域分级、三维数据柱、监控视锥 | 数值范围与色带、采样影响半径、区域 ID/轮廓/阈值、柱..."
  },
  {
    "chunkId": "docs-effect-configuration-v2-10",
    "sourceDoc": "docs/effect-configuration-v2.md",
    "category": "effects_screens",
    "title": "数字孪生特效详细配置与数据绑定 · 9. 保存、复制与发布",
    "tags": [
      "effect",
      "configuration",
      "v2",
      "数字孪生特效",
      "详细配置与数",
      "据绑定",
      "保存",
      "复制与发布",
      "configjson.effects.apibaseurl"
    ],
    "content": "详细配置与特效实体一起保存，支持撤销/重做及保存重开。复制实体时，场景内单目标和多目标引用随同时复制的模型逐项重映射；只复制特效时保留原目标引用。业务数据源、协议类型和字符串资产编号不因复制自动改号。复制出多台具有同一业务身份的设备后，唯一目标匹配可能变为歧义，应重新明确设备身份。 **实时数据只生成运行副本**，不把遥测值、临时轨迹、测试结果、诊断缓存或绘制草稿写回编辑场景或撤销历史。持续收到数据不会产生自动保存修改。 | 产物 | 配置与模板引用处理 | | --- | --- | | 编辑器场景 / SOURCE | 保留 V2 配置和模型模板编辑信息，包括用于资源关联的原始路径/URL及资源身份/场景引用证据。 | | DIST / Viewer | 保留目标、数据和专用参数；类型引用使用中台稳定身份或与生成器模板一致的部署资源映射，剥离本机路径。仅有生成器模板、没有编辑态实例时也能保持类型绑定。类型引用不作为独立模型加载，也不重复打包。 | 使用此功能的已发布项目需重新构建并发布匹配版本的 Viewer。Viewer 的托管 HTTP 特效服务根地址优先读取项目扩展配置 `configJson.effects.apiBaseUrl`（无凭据、无查询参数的 HTTP(S) 地址），未配置时..."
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
    "chunkId": "docs-extreme-performance-implementation-4",
    "sourceDoc": "docs/extreme-performance-implementation.md",
    "category": "model_optimization",
    "title": "使用场景副本、本机回放 Broker 和正式打开/运行/漫游入口。 · 基线与归因证据",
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
      "collectmodels",
      "indexmesh"
    ],
    "content": "当前测试机器为 Intel UHD Graphics 630，真实 WebGL 2 / ANGLE D3D11。探索阶段使用 1440×900 窗口；按用户确认，最终配对验收改为 3840×2160 全屏、DPR 1，并重新采集同尺寸原版基线。编辑器面板占用的区域不会计为 3D Canvas，报告分别记录窗口、实际 Canvas、相机、资源修订与参数清单哈希。目标项目为“中鼎智能工厂”，初始场景约 370 个实体；运行时模型数和合批实体数分别记录，不能机械相加推算逻辑实体总量。 - 实际中台打开探索：冷资源打开 `92,148 ms`，重复打开 `92,665.7 ms`，两次均通过完整加载就绪。重复打开天空盒解码已命中缓存，因此不能把“再加天空盒缓存”当作新的主要方案。两个样本不能作为可靠 P95。 - Renderer profile 中，脚本内部节点查询、纹理上传和材质更新占用明显。静止在线试跑中 `collectModels` 自身仅约 `3.5 ms / 10 s`，当前没有证据支持为这一小项引入复杂的跨帧注册表。 - 漫游试跑约 `2.2 FPS`，约 5 秒的 CPU profile 中 `indexMesh` 占约 `2.7 s`；邻域三角展开、法线生成也存在重复工作。正式原版漫游..."
  },
  {
    "chunkId": "docs-extreme-performance-implementation-5",
    "sourceDoc": "docs/extreme-performance-implementation.md",
    "category": "model_optimization",
    "title": "使用场景副本、本机回放 Broker 和正式打开/运行/漫游入口。 · 验证工具",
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
    "content": "### 原有入口 - `npm run test:scene-loading`、`npm run test:local-scene-recovery`、`npm run test:unified-model-sync`：对应的资源、同步、就绪与恢复契约。 - `npm run test:telemetry`：遥测、驱动、货物与相关模型回归。 - `npm run test:telemetry -- telemetryFrameCaching.test.ts`：选择明确测试文件；不改变默认全套行为。 - `node scripts/smoke-real-project-loading.mjs --url <中台地址> --project <项目名称> --cold 3 --warm 10 --profile`：实际中台打开及 CPU/资源时序。 遥测运行器仅在临时编译产物中补全 Babylon 深层 ESM 导入，并在子命令失败后执行清理、保留退出码，不改动生产源码的导入语义。 ### 新增入口 ```powershell node --experimental-strip-types scripts/smoke-asset-stream-throughput.mjs \"完整资源路径\" node s..."
  },
  {
    "chunkId": "docs-extreme-performance-implementation-6",
    "sourceDoc": "docs/extreme-performance-implementation.md",
    "category": "model_optimization",
    "title": "使用场景副本、本机回放 Broker 和正式打开/运行/漫游入口。 · 回归状态与已知基线问题",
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
    "content": "已完成的定向回归包括静态索引复用、同顶点数几何更新、索引/变换/显隐更新、共享监听释放、邻域复用、场景切换清理、人物延迟加载与过期请求、逐帧采样/窗口/冻结、资源字节与 EOF/取消、MQTT 实际订阅和回放顺序。 较宽的遥测测试执行得到 239 项通过、3 项失败。对应三项在独立 `82b8c80` 工作树中同样失败，分别涉及环境单位的旧期望、场景序列化源码格式断言、天空盒测试自身的嵌套编译依赖路径。这些不是本次性能修改产生的新失败；本次不更改环境单位策略或序列化格式来迎合旧断言。 加载套件 `161/170`、本地恢复 `57/64`、统一同步 `106/112`。失败集合均落在已用原版工作树复现的 9 个用例中：资源准备测试的导入问题、旧 UI/源码结构断言，以及天空盒测试缺少 `shouldValidateSceneModelResources` 上下文。保留这些失败，不能将套件写成全绿。 追加的定向组合回归 60 项全部通过（运动输入、碰撞、逐帧窗口、字节流、回放及报告）；此前定向遥测/驱动/货物回归 149 项通过。测试集合有重叠，不能相加后宣称互不重复的总覆盖数。 人物集成通过导入、同名副本、损坏/外部引用拒绝、SOURCE ZIP、Viewer 路径改写与 sandbox prel..."
  },
  {
    "chunkId": "docs-extreme-performance-implementation-7",
    "sourceDoc": "docs/extreme-performance-implementation.md",
    "category": "model_optimization",
    "title": "使用场景副本、本机回放 Broker 和正式打开/运行/漫游入口。 · 按测量结果保留原实现的项目",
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
    "content": "| 候选 | 当前决定 | 原因 | | --- | --- | --- | | 跨打开跳过工程包/强制资源下载 | 不纳入 | 会改变原策略，且不能仅凭版本或路径存在认定内容可信 | | 统一扩大所有加载并发 | 保留现有预算 | 当前受脚本初始化、GPU 上传等共同影响，缺少支持扩大并发且不提高峰值内存的证据 | | 重新建设天空盒 Worker、模板缓存、合批或空间分片 | 不重复实现 | 当前已经存在并在实际加载中使用 | | 候选注册表、JSON Path Worker、大范围快照缓存 | 暂不扩大 | 本次实际 profile 中未成为主要成本；优先保持同帧绑定变化、复杂值和事件边沿语义 | | 代理模型、删面、降低 DPR/纹理/阴影质量 | 不采用 | 不满足本方案的画面与资源完整性约束 | | 改写参数化脚本内部节点查询和设备动画算法 | 不采用 | 属于方案明确保护的实现；其剩余成本必须如实披露 |"
  },
  {
    "chunkId": "docs-extreme-performance-implementation-8",
    "sourceDoc": "docs/extreme-performance-implementation.md",
    "category": "model_optimization",
    "title": "使用场景副本、本机回放 Broker 和正式打开/运行/漫游入口。 · 最终验收",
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
    "content": "### 4K 场景配对测量 使用编辑器原有“全屏显示场景”入口，窗口目标 3840×2160，实际 Canvas 固定为 3840×2110（顶部保留工具栏）、DPR 1。Windows 全屏边界出现过 1 px 高度变化，因此测试副本固定 Canvas CSS 尺寸，原版与优化版应用相同设置。生产界面的尺寸策略没有改变。 原版和优化版各完成 7 组 × 3 轮 × 60 秒；所有报告通过，源场景未改动，模型/参数清单、相机、回放哈希与画布尺寸一致。这里的 FPS 和 P95 均为三轮中位数，P95 来自各轮真实逐帧间隔，不能理解为合并总体 P95。 | 状态 | 原版 FPS | 优化版 FPS | 原版 P95 ms | 优化版 P95 ms | | --- | ---: | ---: | ---: | ---: | | 编辑态 | 9.71 | 9.83 | 111.7 | 124.1 | | 静止在线 | 10.32 | 8.68 | 117.0 | 123.5 | | 真实数据、动作关闭 | 9.99 | 9.08 | 112.7 | 120.5 | | 完整动作 | 9.92 | 10.08 | 118.8 | 117.5 | | 静止漫游 | 2.50 | 9.24 | 487.0 ..."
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
    "category": "gis_spatial",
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
    "chunkId": "docs-geographic-opening-data-4",
    "sourceDoc": "docs/geographic-opening-data.md",
    "category": "cinematics_roam",
    "title": "地理开场动画数据来源 · 本地演示",
    "tags": [
      "geographic",
      "opening",
      "data",
      "地理开场动画",
      "数据来源",
      "本地演示"
    ],
    "content": "启动项目已有 Vite 开发服务器后访问 `/tests/fixtures/geographicOpeningDemo.html`。可追加 `?seek=6.5` 定位到某秒并暂停；页面支持暂停、继续、跳过与重播。演示下方业务园区是本地构造的示意模型，不代表用户真实业务场景已经验收。"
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
    "chunkId": "docs-geographic-opening-4",
    "sourceDoc": "docs/geographic-opening.md",
    "category": "gis_spatial",
    "title": "参考地理开场包 · 点位与画面",
    "tags": [
      "geographic",
      "opening",
      "参考地理开场",
      "点位与画面"
    ],
    "content": "世界和国内飞线使用底图归一化 UV：左上 (0,0)、右下 (1,1)，不是经纬度。默认全球40条、国内34条示意线路；空路线和零秒业务停留都保留。固定九段顺序来自原参考图，不随线路起点改变。 品牌和公司文案只控制叠加文字。部分公司名、地图注记已烘焙在图片像素内，完整更换需替换底图。素材来源见 数据与素材说明。 科技呼吸默认开启、强度0.65、周期4秒；关闭或强度0保留基础线路运动。动效偏好支持完整、减少动态和跟随系统。"
  },
  {
    "chunkId": "docs-geographic-opening-5",
    "sourceDoc": "docs/geographic-opening.md",
    "category": "cinematics_roam",
    "title": "参考地理开场包 · 与三维业务的关系",
    "tags": [
      "geographic",
      "opening",
      "参考地理开场",
      "与三维业务的",
      "关系"
    ],
    "content": "三维模型、脚本、数据驱动、巡检和漫游独立运行。开场不保存或恢复业务相机，不设置“结束后停留/启动巡检”；结束时显露已经运行中的业务场景。旧内置配置的这类业务控制动作不再生效。 开场包不可用不会阻断有效三维发布，发布副本会省略开场并给出明确提示；本地配置保留。普通三维资源或基础 Viewer 错误仍严格阻止发布。"
  },
  {
    "chunkId": "docs-geographic-opening-6",
    "sourceDoc": "docs/geographic-opening.md",
    "category": "gis_spatial",
    "title": "参考地理开场包 · 旧配置迁移",
    "tags": [
      "geographic",
      "opening",
      "参考地理开场",
      "旧配置迁移"
    ],
    "content": "原内置配置保存重开时原样保留，显示待迁移提示。导入新版参考包后选择“迁移旧配置到此包”，再检查并保存。迁移保留视觉参数，支持撤销。未知经纬度地点不能自动当作 UV，无法匹配时保留原数据并报告，不静默丢点位。"
  },
  {
    "chunkId": "docs-geographic-opening-7",
    "sourceDoc": "docs/geographic-opening.md",
    "category": "cinematics_roam",
    "title": "参考地理开场包 · 验证入口",
    "tags": [
      "geographic",
      "opening",
      "参考地理开场",
      "验证入口"
    ],
    "content": "运行 node --experimental-strip-types scripts/build-opening-packages.mjs 生成可导入包。真实 SOURCE/DIST 与编辑器、Viewer 浏览器验收见 开场包验证。"
  },
  {
    "chunkId": "docs-gis-integration-1",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 概述与架构边界",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "概述与架构边",
      "scenedocument.scenesettings.gis",
      "commandhistory",
      "scenesettings.gis",
      "sceneruntime"
    ],
    "content": "ZENDING 3D EDITOR 支持在工业厂房/仓储数字孪生场景中融合真实地理坐标、Web Mercator 瓦片底图、OGC 3D Tiles 倾斜摄影模型与 GeoJSON 矢量图层，统一在 Babylon.js 左手系米制空间中与既有厂房模型、设备遥测、光照阴影协同渲染。 核心架构约束如下： - **权威数据与可撤销编辑**：全部 GIS 配置持久化于 `SceneDocument.sceneSettings.gis`（v1 契约，见 `electron/shared/sceneGisContract.ts`），编辑操作经 `src/editor/commands/sceneGisCommands.ts` 走 `CommandHistory`，支持完整 `Ctrl+Z` / `Ctrl+Y` 撤销重做。 - **旧场景零漂移兼容**：未启用 GIS 的历史场景不补写 `sceneSettings.gis` 字段，打开旧文件不触发写盘或脏状态变化。 - **按需懒加载零污染**：`SceneRuntime` 仅在 `sceneSettings.gis?.enabled === true` 时通过动态 `import('./gis/SceneGisRuntime')` 懒加载 GIS 运行时..."
  },
  {
    "chunkId": "docs-gis-integration-2",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 地理锚点、坐标系与真实太阳角",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "地理锚点",
      "坐标系与真实",
      "太阳角",
      "scenegispanel",
      "anchor",
      "longitude",
      "latitude",
      "altitudemeters"
    ],
    "content": "在“场景设置 → 地理与 GIS（实景融合）”（`SceneGisPanel`）中配置地理锚点 `anchor`： | 字段 | 说明 | 范围 / 默认 | | --- | --- | --- | | `longitude` / `latitude` | 场景原点 `(0, 0, 0)` 对应的经纬度 | 经度 `[-180, 180]`，纬度 `[-85.05112878, 85.05112878]` | | `altitudeMeters` | 锚点海拔高度（米） | `[-500, 9000]`，默认 `0` | | `northYawDegrees` | 场景 `+Z` 相对正北顺时针偏转角（度） | `[-180, 180]`，默认 `0`（`+X` 东、`+Z` 北、`+Y` 上） | | `crs` | 锚点坐标系 | `WGS84` / `GCJ02` | 数学引擎位于 `electron/shared/geoTransform.ts`（零外部依赖，跨主进程与渲染进程复用）： - 支持 **WGS-84 与 GCJ-02 双向精确纠偏**（不动点迭代反算，往返误差 `< 1e-8°`；中国大陆以外直通不纠偏）。 - 通过双精度 **ECEF → 局部 ENU 刚体变换**先减锚点..."
  },
  {
    "chunkId": "docs-gis-integration-3",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 瓦片底图（在线 / 离线 / 同源相对路径）",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "瓦片底图",
      "在线",
      "离线",
      "gisbasemapruntime",
      "providerkind",
      "online-xyz",
      "platform-relative-xyz",
      "offline-local-xyz"
    ],
    "content": "`GisBasemapRuntime` 基于 Babylon.js 原生四叉树 LOD 实现贴地实景底图： - **三类瓦片来源（`providerKind`）**： - `online-xyz`：在线 HTTP(S) XYZ / TMS 模板，支持 `{z}/{x}/{y}/{-y}/{s}` 占位符，内置暗色科技矢量（Carto Dark）、OpenStreetMap、高德卫星（GCJ-02）、天地图影像（需填入业务 `tk`）等预设。 - `platform-relative-xyz`：内网/中台同源相对路径模板（如 `/tiles/{z}/{x}/{y}.png` 或 `/api/v1/gis/tiles/{z}/{x}/{y}.png`）。 - `offline-local-xyz`：桌面端受控本地离线目录（`{z}/{x}/{y}.png|jpg|webp`），经主进程 `gis:pickOfflineTileDirectory` 预检并注册 `editor-asset://local/...` 访问权限。 - **渲染与防闪烁保护**： - 依据相机高度、FOV 与视口分辨率自动选择最优缩放级并限制单帧最大瓦片数，缩放切换期间自动向上多级回溯已缓存祖先瓦片垫底（逐级微沉 15 mm）..."
  },
  {
    "chunkId": "docs-gis-integration-4",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 3D Tiles 倾斜摄影与 B3DM",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "3d",
      "tiles",
      "倾斜摄影与",
      "gistilesetlayerruntime",
      "externaltileset3dcontroller",
      ".glb",
      ".gltf",
      ".b3dm"
    ],
    "content": "`GisTilesetLayerRuntime` 复用并增强 `ExternalTileset3DController`，支持多图层（最多 16 层）OGC 3D Tiles 1.0 / 1.1 流式加载： - **内容格式**：支持 `.glb` / `.gltf` 及标准 **`.b3dm`（Batched 3D Model）** 二进制瓦片（由 `electron/shared/b3dmParser.ts` 解包 28 字节头部、`FeatureTableJSON.RTC_CENTER` 与内嵌 GLB，并由 Babylon glTF Loader 原生加载，保持左手系法线与绕序零镜像）。 - **配准模式**： - `auto-anchor`：结合 `GeoAnchor` 将 ECEF 大坐标、`root.transform` 与 `RTC_CENTER` 自动变换到当前场景局部米制空间，并叠加用户微调 `offsetMeters`、`yawDegrees`、`scale`。 - `local-origin`：适用于已归零或局部坐标系直出的模型，支持 `z-up` / `y-up` 上轴选择。 - **调度与融合**：基于屏幕空间误差（SSE）与跳跃细化（Skip LOD）流式调度，受单图..."
  },
  {
    "chunkId": "docs-gis-integration-5",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · GeoJSON 矢量图层与业务联动",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "geojson",
      "矢量图层与业",
      "务联动",
      "gisvectorlayerruntime",
      "inline",
      "url",
      "local-file",
      ".geojson"
    ],
    "content": "`GisVectorLayerRuntime` 支持最多 32 个 GeoJSON 图层，三种来源： - `inline`：内联 GeoJSON 文本（上限 2 MiB 字符）； - `url`：公网或内网同源 GeoJSON URL； - `local-file`：通过 `gis:importGeoJsonFile` 校验并复制本地 `.geojson` / `.json`（上限 16 MiB）至 `<projectRoot>/Assets/Gis/Import-xxx/`。 几何与样式能力： - **点要素**：`thinInstance` 合批定位柱与可选 Canvas 文本标牌； - **线要素**：宽条带道路/管网合批网格； - **面要素**：内置零依赖带洞多边形耳切三角化（支持凹多边形与内洞、外/内壁法线方向正确），支持 `flat`（贴地着色）、`extrude`（按属性字段或默认高度拉升 3D 建筑白模）与 `light-wall-fence`（流光围栏着色器）； - **业务联动**：面板支持将任意 GeoJSON 面图层一键提取生成可独立选中编辑的 `LightWallFence` 特效实体（经 `CommandHistory` 单步撤销）。"
  },
  {
    "chunkId": "docs-gis-integration-6",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 大视距相机适配、交互工具与性能监控",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "大视距相机适",
      "交互工具与性",
      "能监控",
      "sceneviewpanel",
      "playerapp",
      "upperradiuslimit",
      "maxz",
      "ensureboundsvisible"
    ],
    "content": "- **大视距相机平滑适配**（`src/runtime/babylon/gis/gisCameraAdaptation.ts`）： - 编辑器（`SceneViewPanel`）与发布 Web Viewer（`PlayerApp`）在 `gis.enabled === true` 时，依据底图覆盖半径（最高 50 km）、可见 3D Tiles / GeoJSON 范围及相机距原点实时位置，自动平滑扩展相机 `upperRadiusLimit`（上限 100 km）与远裁剪面 `maxZ`（上限 250 km），并在缩放拉远/拉近与大园区边缘平移过程中通过迟滞区间动态调节 `maxZ`（回到室内近景时精确收紧至基线，且不压低 `ensureBoundsVisible` 外部抬升），兼顾大范围鸟瞰不截断与室内近景 24-bit 深度精度。 - 关闭 GIS 或加载无 GIS 历史场景时自动恢复原 `sceneSettings.camera.viewDistance` 并钳制超限轨道半径；全过程严格保留 `cameraControlStandard.ts` 键位（左选、右转、中键/`Ctrl+左键`平移、滚轮缩放）、透视动态近裁剪保护与模型聚焦约束。 - **视口经纬度拾取与地理测距**（`GisP..."
  },
  {
    "chunkId": "docs-gis-integration-7",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 发布约束、安全校验与反代子路径适配",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "发布约束",
      "安全校验与反",
      "代子路径适配",
      "issafegisurl",
      "deploymentexportscene.ts",
      "digitaltwinsourcepackage.ts",
      "dataplatformscenerelocation.ts",
      "bindsourceresourceintegrity"
    ],
    "content": "- **URL 安全白名单**（`isSafeGisUrl`）： - 仅允许 `http://`、`https://`、单斜杠同源相对路径（`/path` 或 `./path`）以及受控本地资产协议 `editor-asset://local/...`（仅桌面本地模式）。 - 严格阻断 `javascript:`、`vbscript:`、`data:`、`file:`、`blob:`、协议相对 `//`、ASCII 控制字符及原始/多层编码 `..` 路径穿越。 - **SOURCE / DIST 发布策略**（`deploymentExportScene.ts`、`digitalTwinSourcePackage.ts`、`dataPlatformSceneRelocation.ts`）： - **轻量本地 GeoJSON（`<= 16 MiB`）**：自动打包进 SOURCE（`Assets/Gis/...`，跨机打开自动重定位）与 DIST（`project/assets/gis/...`，通过 `bindSourceResourceIntegrity` 完整性校验）。 - **大体积本地离线瓦片目录与本地 3D Tiles**：**不塞入 SOURCE / DIST 压缩包**。若在面板填..."
  },
  {
    "chunkId": "docs-gis-integration-8",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 室外 GPS / 北斗实时遥测驱动与电子围栏告警（Phase 3）",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "室外",
      "gps",
      "北斗实时遥测",
      "devicespawnercomponent",
      "telemetrybindingcomponent",
      "coordinatemode",
      "geofields",
      "longitude"
    ],
    "content": "- **数据模型与旧场景兼容**： - `DeviceSpawnerComponent`（`src/editor/model/deviceSpawner.ts`）与 `TelemetryBindingComponent`（`src/editor/model/telemetryBinding.ts`）扩展可选字段：`coordinateMode`（`'local-meters' | 'geo-wgs84' | 'geo-gcj02'`，缺省 `'local-meters'` 不落盘）、`geoFields`（`longitude` / `latitude` / `altitude` / `heading` / `speed` 自定义键名映射，默认兼容 `lng`/`lon`/`longitude`、`lat`/`latitude`、`alt`/`altitude`、`heading`/`course`/`yaw`/`r`/`bearing`、`speed`/`velocity`）、`geoTrackEnabled`（运行时轨迹尾迹）与 `geoGeofenceAlarmEnabled`（电子围栏告警）。 - 在 `DeviceSpawnerInspector` 与 `TelemetryBinding..."
  },
  {
    "chunkId": "docs-gis-integration-9",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 动态地理飞行下钻开场（`'gis-fly-in'` 模板）",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "动态地理飞行",
      "下钻开场",
      "sceneopeninggisflyinsettings",
      "scenesettings.gis.anchor",
      "savedpose",
      "reduced",
      "sceneopeninganimationpanel",
      "package"
    ],
    "content": "- 在 `src/editor/model/sceneOpeningAnimation.ts` 扩展 `'gis-fly-in'` 模板与 `SceneOpeningGisFlyInSettings`（100% 保留 `'reference-huishan'` 与 `'package'` 兼容；目标经纬度留空自动复用 `sceneSettings.gis.anchor`）。 - 独立按需懒加载运行时 `src/runtime/opening/GisFlyInOpeningRuntime.ts` 基于真实经纬度与 Web Mercator 投影在独立 Canvas 2D 覆盖层演绎“高空全景 + 动态发光弧形飞线 → 平滑对数俯冲下钻项目锚点 → 柔和淡出衔接已就绪 3D 场景 `savedPose`”。 - 支持可选叠加场景 GIS 底图瓦片 URL，纯离线/无瓦片/失败时自动优雅回退至深空科技经纬网 + 仓库内置 `src/runtime/opening/data/` 真实国界/省界轮廓，绝不白屏；支持跳过、暂停/继续、减少动态（`reduced`）偏好，绝不中断或接管 3D 业务场景初始化。 - 已接入 `SceneOpeningAnimationPanel`（支持 `package` / `..."
  },
  {
    "chunkId": "docs-gis-integration-10",
    "sourceDoc": "docs/gis-integration.md",
    "category": "gis_spatial",
    "title": "GIS 地理信息融合与实景底图 · 大屏联动 `focusGeoPoint` 与中台 GIS 图层快捷拉取",
    "tags": [
      "gis",
      "integration",
      "地理信息融合",
      "与实景底图",
      "大屏联动",
      "focusgeopoint",
      "与中台",
      "digitaltwininteractioncontroller",
      "playerapp",
      "geotolocalmeters",
      "viewport.focusonbounds"
    ],
    "content": "- **跨仓大屏联动 `focusGeoPoint`**： - 在 `src/player/digitalTwinInteractionProtocol.ts` 新增 `parseDigitalTwinFocusGeoPointMessage`（独立扩展，不破坏 `src/shared/digitalTwinBridgeProtocolCore.ts` 跨仓 SHA-256 门禁），支持直发载荷 `{ type: 'focusGeoPoint', longitude, latitude, altitudeMeters?, crs?, radiusMeters?, label? }` 与标准桥接信封两种格式。 - 在 `DigitalTwinInteractionController` 与 `PlayerApp` 中接入：当场景启用 GIS 时，通过 `geoToLocalMeters` 换算局部坐标、取消占相机巡检/漫游并调用统一 `viewport.focusOnBounds` 平滑聚焦；未启用 GIS 或非法经纬度时安全忽略并记录诊断日志。 - **中台 GIS 图层快捷拉取**： - 桌面端新增受控 IPC `gis:listPlatformLayers`（`electron/ipc/gis..."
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
    "chunkId": "docs-hybrid-lighting-4",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · 打开集中管理器与开始烘焙",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "打开集中管理",
      "器与开始烘焙"
    ],
    "content": "Toolbar 的太阳形按钮“光照与烘焙管理器”是统一入口，不依赖当前选择。场景 Inspector 的“光照与烘焙”保留状态摘要和“打开管理器”；模型或对象 Inspector 的“烘焙与阴影”保留静态、动态、待检查及配置来源摘要，点击“在管理器中定位”会进入对应对象范围。Inspector 和 Project 资源库点击/拖入不再直接写旧主题光照配置。 管理器关闭时不再由 UI 定时请求完整分类。对象 Inspector 只读取选中实体的分类缓存；当运行时目录已失效时显示“分类待刷新”，打开管理器会立即请求新分类。烘焙错误和运行时诊断仍持续更新。 光照结果加载同时受最多四项资源和在途解码字节预算约束，加载前计算候选与上一套 GI 的共同驻留估计。完成全部读取、长度/SHA 校验和解码后才切换候选；失败或取消会等待同批任务收束并释放候选。支持 ImageBitmap 的浏览器使用不预乘 alpha、不做色彩转换的路径，保留原 RGBM 分量和 UV 翻转；为支持 WebGL 上下文恢复，成功上传的 ImageBitmap 随 Texture 一起释放，旧纹理路径仍兼容。 离线烘焙使用 NumPy 处理像素。CPU 探针图像保持 1024²，每批最多 4816 个完整六面探针；GPU 按可核验的选..."
  },
  {
    "chunkId": "docs-hybrid-lighting-5",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · 分类规则、部件策略与已有例外",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "分类规则",
      "部件策略与已",
      "有例外"
    ],
    "content": "分类规则保存在当前场景。模型资源规则按实际解析出的资源身份或精确资源位置匹配，普通模型、组合成员、生成输出、逻辑阵列和原生薄实例共用这套解析；环境可以按“环境”类型或实际环境资源设置。为同一资源配置一次后，当前匹配实例与后续新增匹配实例都会继承。模型名称相同、设备名称包含某个词，不构成资源或运动类型匹配依据。 每条规则可分别设置“动静分类”“投射阴影”“接收阴影”“参与间接光”。优先关系按字段解析： - 列表上方的匹配规则优先；标为“继承”的字段继续寻找下方规则。 - 同一规则内，匹配的部件策略先于该规则的对象默认策略；部件策略也可排序。 - 没有规则提供的字段使用场景默认；“自动”使用真实运动驱动、动画、层级和脚本证据。 - 已有对象例外和部件例外继续保留，部件例外优先于对象例外。创建或调整场景规则不会自动抹去这些配置。 - 真实动态祖先的约束始终有效。静态例外不能抵消父级运动，静态标记也不会冻结原有脚本、动画或设备动作。 “固定结构”“运动部件”策略使用实际驱动解析出的角色。仅有状态遥测不等于几何运动；自动判断时，未知脚本运动范围会保守按动态处理，明确只生成固定几何的参数模型可以静态参与。需要指定具体部件时，使用当前资源内的稳定节点键和资源身份。资源修订、参数几何或拓扑变化导致绑定失配时，该部..."
  },
  {
    "chunkId": "docs-hybrid-lighting-6",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · 真实 Scene 快照与运动预览",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "真实",
      "scene",
      "快照与运动预"
    ],
    "content": "总览中的“场景预览”是当前主 Scene、当前已应用配置的真实视口快照，不创建第二个场景，也不代表未应用草稿的渲染效果。应用草稿后可点击“刷新场景预览”；“正常材质”“分类预览”和“查看烘焙前”用于临时对比，关闭管理器后恢复其接管前的显示状态。 “运动预览”沿用现有运行预览与 MQTT 预检，不改变设备动作、参数脚本或消息语义。有草稿时应先应用，预检不满足时会显示原因。管理器内仍是可刷新的快照；启动运动预览后，关闭管理器可在主 Scene 完整观察真实运动，再通过既有运行控制或总览中的“停止运动预览”结束。 烘焙与运动预览互斥；旧太阳阴影任务已经移除。分类颜色、定位请求和烘焙前对比均为会话状态，不写入场景或撤销历史。"
  },
  {
    "chunkId": "docs-hybrid-lighting-7",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · 材质、透明度与支持边界",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "材质",
      "透明度与支持",
      "边界",
      "opacity",
      "pbrmaterial",
      "standardmaterial",
      "opacitytexture"
    ],
    "content": "物理材质的 opaque、mask、blend、基础色贴图的 alpha 和已启用的顶点透明度按实际材质语义导出。环境编辑面板的 `opacity` 属于编辑显示；调低它方便查看设备，不会把环境原始物理材质自动改成相同透明度。 当前材质导出覆盖 `PBRMaterial`、`StandardMaterial` 及由支持材质组成的多材质；自定义着色器材质不在通用支持承诺内。 实际使用独立透明度贴图 `opacityTexture` 的材质，需要先把透明度合入基础色 alpha，或取消该表面烘焙。当前 Cycles 导出也不支持 U、V 使用不同纹理寻址模式；遇到这些情况会明确报告原因并保留旧结果。 当前材质纹理捕获使用 PNG 数据。浮点材质纹理出现超出 `[0, 1]` 的值或非有限值时会明确拒绝，不通过夹断数值伪造成功。HDR/EXR 环境照明使用独立的环境通道，不能据此推断任意 HDR 材质贴图也已经支持。 实时混合阴影覆盖方向光、点光源和聚光灯。矩形面光可按离线引擎能力参与间接光计算，但不能据此认为它具备与点光、聚光相同的实时投影能力；半球补光也不生成直接投影。实际灯光数量、材质采样器和阴影质量仍受 Babylon 与显卡预算影响，不承诺无限灯光、固定 FPS 或所有面光投影。 “静态阴影缓..."
  },
  {
    "chunkId": "docs-hybrid-lighting-8",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · 预算预检、成本与任务历史",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "预算预检",
      "成本与任务历"
    ],
    "content": "总览提供“烘焙前检查”，只读取现有网格计数、包围盒、材质与纹理尺寸；不读回 GPU 像素、不展开全场顶点、不编码 PNG，也不启动 Cycles。轻量报告显示表面、三角面、探针覆盖和工作集估计，接收面积、图集面积下界及精确源文件字节显示为待捕获，不能把未知值当作零。开始烘焙后逐项捕获并在后台复验真实面积、附件字节和完整预算，通过后才启动 Blender。图集数量下界不是最终排版结果；区域去重达到安全上限时以“至少”显示。 准备阶段先建立任务记录，再逐 primitive 紧凑导出其实际引用顶点；保留原三角顺序及全部属性数值。几何与 PNG 逐项以最大 4 MiB 的数据块写入暂存文件，每块确认后继续，附件使用长度和 SHA 校验及内容去重；前后台不再同时保留整场景普通数字数组或 PNG/Base64 文本。单附件最多 256 MiB、任务附件最多 8 GiB，临时工作预算取系统可用内存扣除 512 MiB 后的四分之一、最高 1 GiB；后端预算取剩余可用量的四分之三。Renderer 同时检查可观察 JS 堆余量。超限明确停止，不自动改变分辨率、采样、接收范围或原场景。 这些预算是保守准入和采样保护，不是进程或显存峰值的数学保证；尤其 HDR/EXR 的解码驻留量仍未知。后台每秒检查系统余量，B..."
  },
  {
    "chunkId": "docs-hybrid-lighting-9",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · 第一阶段优化候选（默认关闭）",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "第一阶段优化",
      "候选",
      "默认关闭",
      ".scene.json",
      "editor.lightingshadowcache"
    ],
    "content": "以下开关仅供明确启用的运行期候选，不写入 `.scene.json`，不自动改变画质或设备行为。局部夹具通过不代表整个业务场景有 FPS 收益；实施范围与证据见优先级方案及实施记录。 ### 原生阴影缓存与静态环境 GI 合批 阴影已统一走 Babylon 原生整图刷新。旧 URL `lightingShadowCache=local/global`、本机 `editor.lightingShadowCache` 以及 `setLightingOptimizationOptions({ shadowCache: 'local' })` 仅保留兼容，不再切回自研逐面缓存，也不承诺局部缓存命中；实际缓存条件见“材质、透明度与支持边界”。 不可交互静态环境 GI 合批仍可通过 Editor/Web Viewer URL 的 `?lightingGiBatching=1` 启用（已有参数时用 `&`）；`lightingGiBatching=0` 显式关闭，URL 优先于本机设置。桌面渲染器也可在开发者工具中设置后刷新： ```javascript localStorage.setItem('editor.lightingGiBatching', '1'); location.reload(); ``` ..."
  },
  {
    "chunkId": "docs-hybrid-lighting-10",
    "sourceDoc": "docs/hybrid-lighting.md",
    "category": "hybrid_lighting",
    "title": "Babylon 原生阴影与间接光烘焙 · 临时草稿预览、区域探针与执行设备",
    "tags": [
      "hybrid",
      "lighting",
      "babylon",
      "原生阴影与间",
      "接光烘焙",
      "临时草稿预览",
      "区域探针与执",
      "行设备"
    ],
    "content": "总览的“临时预览草稿”只把照明与显示效果应用到当前真实视口，不写场景、保存内容或撤销历史；分类规则和对象例外仍待正式应用。纯曝光等显示预览继续使用原GI，物理照明预览暂时停用旧GI，恢复原配置后重新启用有效资源。应用仍作为一次撤销。关闭、放弃、场景变化和运行预览切换都会归还临时状态；恢复资源失败会明确报告。预检、烘焙及运动与临时草稿预览互斥。实际昼夜控制活动时需要先暂停，临时预览不会冻结或启动业务周期，昼夜控制开关仅正式应用时生效。 “探针覆盖区域”支持为楼层或设备活动范围添加世界坐标米制AABB，设置名称、启停和X/Y/Z最小最大值；最小值必须小于最大值。没有启用区域时沿用全场包围盒。多个启用区域的位置会去重并共同受4096上限约束；区域仅限制探针位置，跨区域静态遮挡和反弹几何仍全部参与。实际覆盖范围与启停变化会使GI过期，名称和标识变化不会。 新建场景的执行设备默认“自动选择可用设备”；已有场景缺少 device 字段时继续使用原 CPU 路径，已有明确 cpu/gpu/auto 选择保持。可显式切换设备并检测本机能力。探测和烘焙使用独立 Blender factory-startup 进程，不修改用户偏好或接管已打开场景。GPU 不可用、设备配置失败或已识别的 GPU 内存/设备错误会明确回..."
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
    "chunkId": "docs-inspection-detail-4",
    "sourceDoc": "docs/inspection-detail.md",
    "category": "effects_screens",
    "title": "设备零件爆炸图与大屏联动 · 零件数据与反向定位",
    "tags": [
      "inspection",
      "detail",
      "设备零件爆炸",
      "图与大屏联动",
      "零件数据与反",
      "向定位",
      "partkey",
      "assetcode",
      "namespace",
      "devicetype",
      "deviceno"
    ],
    "content": "为零件指标配置实际 HTTP 或流程 API 数据源。将“点击参数策略”设为“仅传递声明参数”，声明接口实际依赖的设备字段以及 `partKey`，并按需要开启“必填点击参数”。例如仅按资产与装配位查询，就声明 `assetCode`、`partKey`；只有接口确实依赖时才声明 `namespace`、`deviceType`、`deviceNo`。 `namespace` 和 `deviceNo` 是可选的真实业务身份，不会从 `assetCode` 伪造。按类型打开高模不要求这两项；数据源若声明为必填而未提供，则不请求并清除旧结果。`0` 和 `false` 有效，空白、`null` 和缺失无效。HTTP Body/流程参数映射发生在声明过滤之后，不能补回已过滤的字段。设备级数据源只声明自身依赖，避免切换零件时重复刷新。流程结果集读取既有快照，不会因为传入参数就自动过滤或重跑。 普通表格、状态表格或任务明细表可开启“记录定位设备零件”，配置目标 Runtime、设备资产编号字段和零件标识字段，例如 `device.code`、`part.key`。字段读取原始记录，支持点号路径，值须为非空字符串。 **新大屏配置流程的反向定位边界：**当前设备已通过爆炸图按钮打开高模时，表格可复用详情定位该..."
  },
  {
    "chunkId": "docs-inspection-detail-5",
    "sourceDoc": "docs/inspection-detail.md",
    "category": "effects_screens",
    "title": "设备零件爆炸图与大屏联动 · 版本、发布与兼容边界",
    "tags": [
      "inspection",
      "detail",
      "设备零件爆炸",
      "图与大屏联动",
      "版本",
      "发布与兼容边",
      "projectid",
      "inspectionbinding"
    ],
    "content": "- 新按钮配置由大屏持久化；后端保存、发布及同库克隆校验固定版本，并保护草稿、保留发布快照及冻结子屏引用的模型不被删除。 - 项目 Runtime 目标按实际项目关系和组件配置校验，不信任大屏 JSON 自报的项目归属。新建可用顶层 `projectId` 原子关联项目，集成更新接口同步按目标项目校验；已有目标的源屏换项目或解除关联前须先清除旧目标，被其他大屏引用为目标 Runtime 的大屏同样不能直接删除、移除或降级对应组件或解除项目归属，项目差量保存也执行相同保护。同项目复制或克隆保留明确目标，实际跨项目克隆带目标的源屏时拒绝执行；未参与克隆的外部引用屏按自身项目校验并保留原样。旧本屏组件引用的复制逻辑保持兼容。 - 高模文件和数据库 meta 按固定版本读取，需要访问当前中台受控文件接口。**新按钮流程需要中台在线，不会自动将高模塞进场景离线包。** - 旧 `InspectionBinding` 及场景内高模资源仍兼容，其完整资源包摘要与发布规则继续生效；旧包摘要与平台单文件摘要不能混用。新流程不伪造旧本地资源路径或包摘要。 - 基础 v1 点击协议保持兼容，扩展能力独立协商。新版中台和新版 Viewer 需配套；旧发布必须重新发布后生效。 - 项目旧 JSON 转移及完整归档，目前均不..."
  },
  {
    "chunkId": "docs-inspection-detail-6",
    "sourceDoc": "docs/inspection-detail.md",
    "category": "effects_screens",
    "title": "设备零件爆炸图与大屏联动 · 定向检查",
    "tags": [
      "inspection",
      "detail",
      "设备零件爆炸",
      "图与大屏联动",
      "定向检查"
    ],
    "content": "```bash npm run test:inspection ``` ```bash npm run test:inspection:webgl ``` ```bash CENTRAL_DATA_PLATFORM_ROOT=/path/to/CentralDataPlatform npm run test:inspection:bridge ``` 跨仓桥接使用两仓真实控制器及模拟消息窗口，验证消息与状态而非真实接口。WebGL 使用隔离模型和正式详情入口；GPU 检查与其他图形、性能或烘焙任务串行。旧编辑器绑定表单兼容检查仍可运行 `npm run test:inspection:ui`。`npm test` 只运行 core，不代表所有集成、真实中台接口或实机性能检查通过。 本轮实际命令、成功结果、全量回归失败及未执行范围见本地验收记录。"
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
    "chunkId": "docs-lift-motion-arrows-4",
    "sourceDoc": "docs/lift-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "提升机与换层提升机运动箭头 · 开发验证",
    "tags": [
      "lift",
      "motion",
      "arrows",
      "提升机与换层",
      "提升机运动箭",
      "开发验证"
    ],
    "content": "- `npm run test:lift-motion-arrows`：配置、会话、编辑 store、真实专用驱动、几何与门控回归。 - `npm run smoke:lift-motion-arrows`：构建、真实编辑器 WebGL、本地 MQTT 夹具、SOURCE/DIST 打包及实际解包 Viewer WebGL。 - `npm run test:lift-motion-arrows:integration`：已有 `output/lift-motion-arrows/scene.scene.json` 和 Viewer 构建时，单独检查 SOURCE/DIST。 证据写入 `output/lift-motion-arrows/`。本地 MQTT 夹具验证不代表现场 Broker、实际业务模型包或已安装编辑器版本验收。"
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
    "chunkId": "docs-locator-fetch-drive-refactor-4",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "parametric",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 3. 目标概念模型",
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
      "fetchdrive.cargogeneratorid",
      "datasource",
      "syncintervalseconds"
    ],
    "content": "### 3.1 核心概念变化 | 维度 | 现状 | 目标 | | --- | --- | --- | | 生成器职责 | 模板库 + fetch 调度（触发 + 绑定渲染目标） | **纯模板库**（defaultTarget + rules） | | fetch 绑定方向 | 生成器 `fetchBindings[]` → 定位线框 | 定位线框 `fetchDrive.cargoGeneratorId` → 生成器 | | 数据源区分 | 生成器 `dataSource` 字段 | 删除；差异只体现在**消费方如何调用规则**（MQTT 快照字段 vs fetch record.containerType） | | fetch 触发编排 | 生成器（每个 fetch 生成器一次全量请求） | 定位线框驱动：初始化一次全量按排分发；放货/取货完成单排同步；按 `syncIntervalSeconds` 定时全量（§6.2） | | 数据范围 | 全部 records 渲染到全部绑定线框 | 每个定位线框按自身 `rowNumber` 过滤 records | | 多生成器 | fetchBindings 各自指向线框，语义混乱 | 任意多生成器，被设备/定位线框自由引用，风格与 MQTT 统一..."
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-5",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "parametric",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 4. 数据结构变更",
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
      "locatorcomponent",
      "rownumber",
      "startcolumn"
    ],
    "content": "### 4.1 `LocatorComponent` 扩展（components.ts:21-34） ```ts /** 定位线框的 fetch 数据驱动配置；区别于 MQTT 遥测驱动，由 HTTP 接口按排号拉取库存数据。 */ export type LocatorFetchDriveConfig = { enabled: boolean; /** 货箱模板来源：场景内模型生成器实体 ID；空 = 内置立方体回退 */ cargoGeneratorId?: string; }; 设计说明： - 排号（`rowNumber`）、起始列（`startColumn`）**复用现有字段**，不重复定义：排号作为请求与过滤参数，起始列参与库位列映射（`getLocatorBoxWorldMatrix` 已消费）。 - `cargoGeneratorId` 用**实体 ID**，与 `telemetryBinding.cargoGeneratorId` 命名、语义、校验完全对齐（重命名生成器不影响绑定；删除生成器时引用置空）。 - 配置做成可选子对象而非平铺字段：缺省即不启用，旧场景天然兼容，序列化体积不膨胀。 ### 4.2 `ModelGeneratorComponent` 收敛（component..."
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-6",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "parametric",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 5. 编辑器改动",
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
      "modelgeneratorinspector.tsx",
      "updatefetchbinding",
      "addfetchbinding"
    ],
    "content": "### 5.1 `ModelGeneratorInspector.tsx`（收敛为纯模板库） - 删除\"数据源\"下拉与两段模式提示文本（227-245）。 - 删除\"定位线框绑定\"整个区块（338-373）及 `updateFetchBinding` / `addFetchBinding` / `removeFetchBinding`。 - 删除\"元数据销毁时长\"区块（312-336，含条件显隐与提示文本），字段随 §4.2 一并移除。 - 面板收敛为：共享生成模板 + 生成规则。提示语更新为\"本生成器仅作为货箱模板库；在设备的遥测绑定面板或定位线框的 Fetch 数据驱动中选择本生成器作为货箱来源。规则属性名在 MQTT 下读取遥测快照字段、在 Fetch 下读取 record 字段（缺省比较 containerType）。\" ### 5.2 `LocatorInspector.tsx`（新增 Fetch 数据驱动区块） 在现有字段之后新增\"Fetch 数据驱动\"分组： - **启用开关**（checkbox）：写入 `fetchDrive.enabled`；关闭时保留 `cargoGeneratorId` 便于往返切换。 - **货箱生成器下拉**：列出场景内全部 `modelGenerato..."
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-7",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "parametric",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 6. 运行时改动（SceneRuntime）",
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
      "modelgeneratorfetchruntime",
      "locatorfetchruntime"
    ],
    "content": "### 6.1 `ModelGeneratorFetchRuntime` → `LocatorFetchRuntime` 文件改名 `src/runtime/babylon/LocatorFetchRuntime.ts`，类与构造签名调整： ```ts // 现状：按生成器组织，handleEvent 内部发 HTTP 请求并循环 fetchBindings 匹配定位线框 constructor(scene, generatorEntityId, onPushLog) handleEvent(fetchConfig, generatorComponent, getLocatorByAssetId, getLocatorBoxWorldMatrix, loadModelTemplate) // 目标：按定位线框组织，自身即渲染目标，生成器仅提供规则与模板； // HTTP 请求编排上移至 SceneRuntime（§6.2），本类只收本排 records constructor(scene, locatorEntityId, onPushLog) 行为变化： 1. **records 过滤**：分发层已按排分组（§6.2），此处仍防御性校验 `String(record.row).trim() ==..."
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-8",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "parametric",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 7. 场景迁移策略（v2 → v3）",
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
      "scenemigration.ts",
      "migratescenev2tov3",
      "migratelegacyscenev1tov2"
    ],
    "content": "`sceneMigration.ts` 新增 `migrateSceneV2ToV3`（风格对齐现有 `migrateLegacySceneV1ToV2`）： 1. **绑定反转**：对每个 `modelGenerator.dataSource === 'fetch'` 的实体，遍历其 `fetchBindings`： - 按 `locator.assetId === binding.assetCode` 找定位线框实体 → 写入 `fetchDrive = { enabled: true, cargoGeneratorId: <该生成器实体 ID> }`。 - 一对多冲突（同一定位线框被多个生成器绑定）：保留首个，其余跳过并记警告。 - 找不到匹配定位线框：跳过并记警告。 2. **字段丢弃**：所有生成器实体（含 `dataSource === 'mqtt'` 的）写回时删除 `fetchBindings` / `dataSource` / `metadataTtlSeconds`。TTL 为死配置（§4.2），静默丢弃，不计入迁移摘要。 3. 迁移后内存即 v3 结构；保存时写 `version: 3`，旧字段不再回写。 4. Console 输出迁移摘要（反转绑定 N 条、跳过 M 条及原..."
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-9",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "twin_telemetry",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 8. 分阶段实施计划",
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
      "fetchbindings",
      "datasource",
      "modelgeneratorfetchbinding"
    ],
    "content": "| 阶段 | 内容 | 依赖 | 验证 | | --- | --- | --- | --- | | P1 | 数据结构 + 序列化 + v2→v3 迁移（§4、§7） | 无 | typecheck；加载 v2 fetch 场景断言迁移结果 | | P2 | 编辑器 Inspector + 删除引用清理（§5） | P1 | 手测：生成器面板收敛；定位线框新配置块编辑/撤销/保存 | | P3 | 运行时改造 + 请求编排 + 堆垛机事件挂接（§6） | P1 | 初始化一次全量请求、多排各自渲染本排；放货/取货完成自动单排同步；切换 cargoGeneratorId 模板生效；未绑定回退立方体 | | P4 | 清理与回归 | P3 验证通过 | 全仓搜索 `fetchBindings` / `dataSource` / `ModelGeneratorFetchBinding` 无残留；MQTT 链路行为不变 | 每阶段独立可交付：P1-P2 完成后编辑器即可用新模型搭场景；P3 完成前旧场景迁移后运行预览不渲染 fetch 货物（不崩）。 ---"
  },
  {
    "chunkId": "docs-locator-fetch-drive-refactor-10",
    "sourceDoc": "docs/locator-fetch-drive-refactor.md",
    "category": "cad_units",
    "title": "定位线框 Fetch 数据驱动重构方案：绑定方向反转 + 生成器回归纯模板库 · 9. 验证方案",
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
      "fetchbindings",
      "fetchdrive.cargogeneratorid",
      "attributename"
    ],
    "content": "1. **静态**：`npm run typecheck`、`npm run smoke:units`。 2. **迁移**：构造/选取含 `dataSource: 'fetch'` + 多条 `fetchBindings` 的 v2 场景加载 → 断言各定位线框获得正确 `fetchDrive.cargoGeneratorId`、生成器字段被丢弃 → 保存后为 v3。 3. **功能**（fetch 演示环境）： - 两台定位线框配不同排号 + 同一生成器：各自只渲染本排 records。 - 进入运行预览只发**一次**全量请求（无论多少台 fetchDrive 定位线框）。 - 放货完成到启用 fetchDrive 的库位：MQTT 货箱不留库位、该排自动单排同步，无双重渲染；未启用 fetchDrive 的库位落位语义不变。 - 取货完成：该排自动单排同步，被取货物从渲染中消失。 - 规则 `attributeName` 指向 record 字段时按该字段匹配；留空或字段不存在时回退 `containerType`。 - 两台定位线框配不同生成器（不同 defaultTarget）：模板互不串扰。 - 未绑定生成器的定位线框：内置立方体回退 + 一次性提示。 - 删除被引用生成器：定位线框..."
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
    "chunkId": "docs-manual-roam-assets-4",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · 离线构建与验证",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "离线构建与验"
    ],
    "content": "```powershell node scripts/build-manual-roam-assets.mjs npm run test:manual-roam node scripts/smoke-manual-roam-skeletal.mjs ``` 构建只读取固定指纹的本地源，无网络请求；只生成 v2 人物、动作清单和换肤夹具，不覆盖原文件或 v1。所有源、输出 SHA256 与动作处理方式记录在 manifest。"
  },
  {
    "chunkId": "docs-manual-roam-assets-5",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cad_units",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · v2 蒙皮与参考姿态",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "v2",
      "蒙皮与参考姿",
      "extras.manualroamreferencepose",
      "shirtbodyweights.mjs"
    ],
    "content": "v1 将原有行走姿态的网格先烘焙到 T-Pose，再播放动画，产生两次非逆线性蒙皮，造成上衣膨胀及腿部变形。v2 将真实 bind 和动画 reference 分离： - 网格转换为米制并做整体 Y 平移。默认人物的裤身后侧及相邻衣摆在真实绑定姿态下按同一个平滑函数向前收拢，最大修形量为 18 毫米。`scripts/manual-roam-assets/eqPeopleSeatShape.mjs` 同步修正该区域的法线和切线。权重和接缝组先从原网格计算，修形只用于已核对源文件指纹的内置人物及其换肤夹具。 - 节点和 inverse bind 保存原人物实际绑定姿态。 - 每个关节的 `extras.manualRoamReferencePose` 保存动画参考的 translation、rotation、scale。 - 加载时只设置骨骼 rest，不修改 inverse bind。动画装配失败会恢复原 rest 与节点变换，保留原静态人物。 - 裤腿按骨盆及对应腿链赋权，排除附近手掌、另一条腿等无解剖关联的影响；12 mm 内跨材质接缝共享权重。 - 上衣先按肩宽和肘部位置划分候选，再由 `shirtBodyWeights.mjs` 识别固定来源人物的左右衣身拓扑片。侧腹的手臂权重迁回原躯干链..."
  },
  {
    "chunkId": "docs-manual-roam-assets-6",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · 动作来源与制作",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "动作来源与制",
      "running_b"
    ],
    "content": "Idle 为原创对称放松站姿，WalkForward 为原创上班步态。RunForward 的下身改用 KayKit `Running_B` 并收敛摆腿和骨盆起伏；跑步上身使用独立调节的原创摆臂，并按左脚支撑相位与四个跑步方向对齐。人物、蒙皮及 v1 动作保持不变；前跑的步长和接触按最终轨道重新标定。 侧移与后退使用 KayKit Character Animations Free 1.1 官方包。作者 Kay Lousberg，随包许可证 CC0-1.0。原始 GLB、LICENSE.txt、官方入口、包及文件摘要保存于 `scripts/manual-roam-assets/sources/kaykit-character-animations-1.1`。 | 输出 | 实际依据 | | --- | --- | | RunForward | 原生 Running_B 的骨盆、腿链经减幅和目标骨架重定向；原创上身按支撑相位对齐 | | RunLeft/Right | 原生 Running_Strafe_Left/Right 的骨盆、腿链；原创跑步上身按支撑相位对齐 | | WalkLeft/Right | 原生侧跑降低下肢幅度、减少起伏并重定时，明确属于编辑派生，未称为原生侧走动捕 | | Wa..."
  },
  {
    "chunkId": "docs-manual-roam-assets-7",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · 播放控制与发布",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "播放控制与发"
    ],
    "content": "v2巡检人物根据实际水平速度平滑转向行进方向，并使用原生前向Walk/Run。A/D、后退及斜向的键盘位移、相机和碰撞朝向保持原规则；停止后保持最后身体朝向，站立时鼠标转向以控制yaw增量驱动原地转身。跳跃继承行进朝向。v1自定义人物保留原四向动作兼容，已有方向资源不删除。 此选择对照了Babylon官方同源Xbot预览、Babylon Root Motion说明和Unreal Engine官方移动演示。项目安装版本为Babylon9.12.0，未引入文档中本地不存在的RootMotionClip/RootMotionController API，也未将胶囊体改为动画驱动。 足部IK初始化时从真实鞋网格CPU蒙皮结果测量有界极值点，逐帧仅使用缓存点；无独立鞋网格时回退原soleHeight。移动时保留脚掌pitch/roll，通过当前后跟/前掌最低点及相对平脚的滚动差求踝目标，不再全程压平脚掌；站立和原地转身仍平脚贴地。地面修正上限和骨盆最多8厘米的边界保留。 行走中转弯时，支撑脚在踝部可扭转的范围内保持落地方向，超出后允许绕支撑点转动。摆动脚随下一步的行进方向逐渐调整脚尖，鞋跟着地、脚掌滚动和前掌蹬离沿用原步态。检查这一行为时，按住 W 并右键左转、右转或掉头，比较同一支撑段内实际鞋跟到前掌的水..."
  },
  {
    "chunkId": "docs-manual-roam-assets-8",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · 原地转身与足部 IK",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "原地转身与足",
      "ik"
    ],
    "content": "第一阶段IK协调保留全部人物/动作资产、输入、相机和碰撞逻辑，仅调整姿态求解。每脚维护Swing/Landing/Support/ToeOff，结合原接触曲线、当前FK鞋底净空、相对地面的竖直速度和有效地面判断；落地位置、坡面姿态与水平锁分别赋权。源姿态已确认触地的短跑步接触可直接支撑，未落地的高接触曲线不能水平锁脚。防穿地独立于外观权重，ToeOff解除旧水平锁。 膝盖先保留当帧FK弯曲平面，退化时使用上一稳定pole，并在前向60度范围内约束反弯/侧折。骨盆以每帧重新采样的FK为基准叠加临界阻尼偏移，世界下降最多8厘米，空中平滑回收，复位立即清除。debug逐脚提供phase、独立weights、pelvisOffset和poleCorrectionRadians。 `node scripts/smoke-manual-roam-skeletal.mjs --ik-phase1` 使用真实厂区GLB，覆盖前/左右走、前跑、停止、IK/FK同路径同机位对照和15厘米台阶；逐帧保存鞋底、FK/IK膝与骨盆、阶段和锁点。漂移必须有连续同锁同顶点样本对才能报告数值，不能将单采样段记为零漂移。输出位于 `output/playwright/manual-roam-ik-phase1`。 第二阶段仅对v2..."
  },
  {
    "chunkId": "docs-manual-roam-assets-9",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · 脚底校准（站立不翘脚尖、不弯膝）",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "脚底校准",
      "站立不翘脚尖",
      "extras.manualroamsoleup"
    ],
    "content": "原人物是走路姿态，鞋网格按真实绑定姿态蒙皮，而参考骨架为直腿、脚骨水平；直接使用会让鞋底陷入地面约2.3厘米且脚尖上翘约17°，足部IK只能弯膝抬脚。构建脚本现对参考姿态下的鞋做CPU蒙皮：测出鞋底相对脚骨的俯仰，在所有动作的Foot轨道前叠加反向旋转放平，并整体抬高参考骨架使放平后的鞋底落地（少抬6毫米以保证直腿目标可达）。每个Foot关节的 `extras.manualRoamSoleUp` 记录鞋底在脚骨局部的朝上方向，足部IK以它代替脚骨Up轴作为贴地基准；缺省回退脚骨Up轴，v1和自定义人物不受影响。 回归：`tests/roam/manualRoamReferencePose.test.ts` 检查直腿站立的鞋底最低点；`tests/roam/manualRoamFootIK.test.ts` 的夹具叠加同一补偿。"
  },
  {
    "chunkId": "docs-manual-roam-assets-10",
    "sourceDoc": "docs/manual-roam-assets.md",
    "category": "cinematics_roam",
    "title": "构建最新 Viewer 后再检查发布外壳与缓存 · 原创步行、跑步与自然启停（v2）",
    "tags": [
      "manual",
      "roam",
      "assets",
      "构建最新",
      "viewer",
      "后再检查发布",
      "外壳与缓存",
      "原创步行",
      "跑步与自然启",
      "commuterun.mjs"
    ],
    "content": "WalkForward 与 RunForward 均由 `scripts/manual-roam-assets/commuteWalk.mjs` 与 `commuteRun.mjs` 离线生成，不依赖动捕或 KayKit Running_B，仅依据参考骨架与实测鞋底几何求解： - **WalkForward（原创自然步行）**：周期 0.83 秒（默认 1.6 m/s 约 142 步/分钟）、周期距离 1.365 米（作者单位，1.6 m/s 下 `strideScale≈1.017`），单脚支撑占比 56.5%。支撑相由脚跟着地→柔和屈膝缓冲→中段伸展→绕前掌幂次加速抬跟蹬离（32.1°），消除双支撑期后腿提前弯折再拉直的 W 形抖动；摆动期踝角耦合实时小腿倾角（背屈受控在自然生理区间，不再强压鞋底水平产生 40°+ 勾踝）；骨盆带零均值有界侧向重心微移（±1.4 cm，双脚平行步线宽 13.6 cm）及侧倾/扭转；双臂对称微内旋与前臂轻度旋前，消除掌心朝前、外撑企鹅臂和前伸僵直感。 - **RunForward（原创自然跑步）**：周期 0.66 秒（约 181.8 步/分钟）、周期距离 2.08 米（3.2 m/s 贴合人物腿长动态相似比例），单脚支撑 31%、零双支撑，实测鞋底离地腾空约 ..."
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
    "chunkId": "docs-model-generator-device-binding-refactor-4",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 3. 目标概念模型",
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
      "cargogeneratorid"
    ],
    "content": "### 3.1 核心概念变化 | 维度 | 现状 | 目标 | | --- | --- | --- | | 生成器数量 | 全局唯一 | 任意多个 | | 绑定方向 | 生成器 `bindings[]` → 设备 | 设备 `cargoGeneratorId` → 生成器 | | 生成器职责 | 模板库 + 设备匹配 + 流转配置 | **纯模板库**（rules + defaultTarget） | | 跨设备流转 | 中央协调器（warehouseFlow） | 每台设备声明 `upstreamAssetCode`，交接沿链本地发生 | | 货箱生命周期 | 协调器创建/挂载/销毁 | 各设备自维护：生成于本设备有货上升沿，销毁于下游接管或本设备清空 | | 拓扑表达 | 固定 输送机→堆垛机→输送机 | 任意链式/树状拓扑（每设备一个上游，下游数量不限） | ### 3.2 新货箱生命周期 每台带 `telemetryBinding` 的设备独立维护自身货箱，生命周期三态： ```text [无货] --有货信号上升沿 + upstream 校验通过--> [持有货箱] --下游接管 / 本设备清空--> [无货] ``` 1. **生成**：设备遥测出现\"有货\"上升沿（输送机 `front..."
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-5",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 4. 数据结构变更",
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
    "content": "### 4.1 `ModelGeneratorComponent`（components.ts:128-162） ```ts // 删除 - ModelGeneratorBinding // sourceId + deviceType + assetCode - ModelGeneratorWarehouseFlow // enabled + inbound/stacker/outboundBindingId - ModelGeneratorComponent.bindings - ModelGeneratorComponent.warehouseFlow // 保留 ### 4.2 `TelemetryBindingComponent` 扩展（telemetryBinding.ts:42-50） 在设备侧新增两个可选字段： ```ts export type TelemetryBindingComponent = { // ...现有字段不变 /** 货箱模板来源：场景内模型生成器实体 ID；空 = 内置立方体回退 */ cargoGeneratorId?: string; /** 前置设备资产编号；空 = 入口设备（货物从系统外进入） */ upstreamAssetCode?: string..."
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-6",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 5. 编辑器改动",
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
      "modelgeneratorinspector.tsx"
    ],
    "content": "### 5.1 放开多实例（editorStore.ts） | 位置 | 改动 | | --- | --- | | `createModelGenerator()`（1597-1623） | 删除\"已存在则仅选中\"分支，永远创建新实体；命名自动递增（模型生成器、模型生成器 2、…） | | `findExistingModelGeneratorEntity()`（932-940） | 删除（无调用方后） | | `filterDuplicatedModelGenerators()`（951-976） | 删除；复制/粘贴/阵列三处调用点（1956-1963, 2013-2025, 2192-2199）改为直接透传 | 层级面板、POI 资产库入口无需改动（点击/拖入创建走同一 `createModelGenerator()`）。 ### 5.2 Inspector UI **`ModelGeneratorInspector.tsx`**： - 删除\"仓储流\"开关与三个 binding 下拉（516-563）。 - 删除 MQTT 绑定列表编辑（424-563 中 `bindings` 部分）；Fetch 绑定 UI 保留。 - 面板顶部保留数据源切换（313-325）；MQTT 模式下生成器面板收..."
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-7",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 6. 运行时改动（SceneRuntime）",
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
      "activemodelgeneratorentityid"
    ],
    "content": "### 6.1 多生成器运行时 - `activeModelGeneratorEntityId`（SceneRuntime.ts:893-902, 1048-1058）改为 `modelGeneratorRuntimes: Map<entityId, ModelGeneratorRuntimeEntry>`。 - 每个生成器实体独立维护自己的已加载输出缓存（`loadModelGeneratorModelOutput` 结果按生成器 ID 命名空间隔离），场景同步增删实体时增量建/销。 - 删除\"多生成器冲突\"日志与 `disposeAllTelemetryRuntimeCargo()` / `resetAllWarehouseFlows()` 的单例切换副作用。 ### 6.2 设备货箱生成改造 现有两个生成入口改为从**设备绑定的生成器**取模板： - `getOrCreateConveyorCargo()`（3911）：新增按设备 `cargoGeneratorId` 解析模板 → 实例化；未绑定时走现有内置几何回退。 - `getOrCreateStackerCargo()`（3591）/ `syncGeneratedCargoVisual()`（3539-3561）：同上。 - 模板缓存..."
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-8",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 7. 场景迁移策略（v1 → v2）",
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
      "modelgenerator.bindings"
    ],
    "content": "反序列化遇到含 `modelGenerator.bindings` 或 `warehouseFlow` 的旧场景时自动迁移： 1. **绑定反转**：对旧生成器 `bindings[]` 中每个 `assetCode`，在场景里找 `telemetryBinding.assetCode` 匹配的设备实体，写入 `cargoGeneratorId = <该生成器实体ID>`。一对多匹配失败（无设备/多设备）→ 跳过并 Console 警告。 2. **流转链迁移**：`warehouseFlow.enabled = true` 时，按链路写入 upstream： - `stackerBindingId` 对应设备 ← `upstreamAssetCode = inbound 输送机 assetCode` - `outboundBindingId` 对应设备 ← `upstreamAssetCode = stacker assetCode` - 入库输送机 `upstreamAssetCode` 留空（入口）。 - 三台设备的 `cargoGeneratorId` 均指向原生成器。 3. 迁移后的场景在内存中即为 v2 结构；保存时写 `version: 2`，旧字段不再回写。 4. 迁移结果在 Co..."
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-9",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "parametric",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 8. 分阶段实施计划",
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
      "warehouseflow"
    ],
    "content": "| 阶段 | 内容 | 依赖 | 验证 | | --- | --- | --- | --- | | P1 | 数据结构 + 序列化 + 迁移（§4、§7） | 无 | typecheck；加载 v1 旧场景断言迁移结果 | | P2 | 编辑器放开多实例 + Inspector（§5） | P1 | 手测：创建/复制/删除多个生成器；设备侧两个新字段编辑与保存 | | P3 | 运行时多生成器 + 设备侧模板解析（§6.1-6.2） | P1 | 多生成器各绑定不同设备，货箱模板互不串扰 | | P4 | 前置设备交接（§6.3） | P3 | MQTT 模拟器跑通 1004→DDJ2→1005 全链路（不启用 warehouseFlow） | | P5 | 删除 warehouseFlow（§6.4） | P4 验证通过 | 全仓搜索 `warehouseFlow` / `WarehouseFlowCoordinator` 无残留；旧场景迁移后行为等价 | | P6 | 文档与示例（§7 示例、更新 `docs/stacker-warehouse-flow.md`） | P5 | `npm run demo:stacker:mqtt` 人工验收 | 每阶段独立可交付：P1-P2 完成后编辑器即可..."
  },
  {
    "chunkId": "docs-model-generator-device-binding-refactor-10",
    "sourceDoc": "docs/model-generator-device-binding-refactor.md",
    "category": "cad_units",
    "title": "模型生成器重构方案：多实例 + 设备绑定 + 前置设备驱动货箱流转 · 9. 验证方案",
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
      "cargogeneratorid"
    ],
    "content": "1. **静态**：`npm run typecheck`、`npm run smoke:units`。 2. **迁移**：用 `F:\\3d-projects\\Stacker MQTT Demo.scene.json`（v1，含 warehouseFlow）加载 → 断言三设备获得正确 `cargoGeneratorId` 与 upstream 链 → 保存后为 v2。 3. **功能**（MQTT 模拟器 + 堆垛机演示场景）： - 入库：1004 前端来货 → 生成货箱 → 到后端 → DDJ2 取货完成时 1004 货箱销毁、DDJ2 货叉出现同码货箱 → 放货完成 → 货箱挂库位。 - 出库：DDJ2 取货完成 → 库位货箱转挂货叉 → 放货到 1005 → 1005 生成同码货箱、DDJ2 销毁 → 1005 后端离开 → 销毁。 - 多生成器：两台生成器配不同 defaultTarget 分别绑定 1004/1005，确认模板不串。 - 异常：配 upstream 环 → 相关设备停驱动且有错误日志；删生成器 → 引用设备回退立方体。 4. **回归**：fetch 模式场景（Locator 匹配）行为不变；非仓储遥测设备（纯动画模型）行为不变。 ---"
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
    "chunkId": "docs-mqtt-data-driven-guide-4",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "twin_telemetry",
    "title": "MQTT 数据驱动指南 · Topic 与 EPV payload",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "topic",
      "epv",
      "payload",
      "assetcode"
    ],
    "content": "默认 topic 形态为： ```text dt/factory/logistics/<deviceType>/<assetCode>/twindatadriven/joint ``` 示例： ```text dt/factory/logistics/stacker/DDJ2/twindatadriven/joint dt/factory/logistics/conveyor/1001/twindatadriven/joint ``` 默认适配器为 EPV，即 payload 使用 `data[]` 数组承载点位： ```json { \"ts\": 1720000000000, \"seq\": 1024, \"data\": [ { \"e\": \"DDJ2\", \"p\": \"movement_x\", \"v\": 1 }, { \"e\": \"DDJ2\", \"p\": \"distance_x\", \"v\": 12.5 }, { \"e\": \"DDJ2\", \"p\": \"normal\", \"v\": true } | 字段 | 含义 | 运行时处理 | | --- | --- | --- | | `data[].e` | 点位所属资产编号 | 为空时兼容接收；非空且与 topic 中 `assetCode` 不一致时忽略该点位。..."
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-5",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "twin_telemetry",
    "title": "MQTT 数据驱动指南 · JSON Path 适配器",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "json",
      "path",
      "适配器",
      "json-path",
      "devicetypepath",
      "assetcodepath",
      "fields"
    ],
    "content": "非 EPV payload 可使用 `json-path` 适配器把任意 JSON 字段映射到统一遥测快照。当前场景配置类型支持： ```json { \"topic\": \"site/a/robot/+\", \"qos\": 0, \"adapter\": { \"kind\": \"json-path\", \"sourceId\": \"site-a\", \"deviceTypePath\": \"$.device.type\", 约定： - `deviceTypePath` 和 `assetCodePath` 必须都能从 payload 中读取非空值；任一缺失或解析失败时整条 JSON Path 消息会被忽略，不会退回 topic 猜测绑定。 - `fields` 的 key 是进入运行时快照的标准字段名，value 是 payload 中的 JSON Path。 - JSON Path 支持文档式 $.device.type 和兼容式 device.type；只允许点号、数组下标和对象自有属性，拒绝脚本表达式、递归路径与 __proto__/prototype/constructor。 - JSON Path 应保持简单、稳定、可读，优先使用对象字段和数组下标，避免把业务规则塞进路径表达式。 - 新接入协议前先用一条真实..."
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-6",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "twin_telemetry",
    "title": "MQTT 数据驱动指南 · 多订阅、QoS 与 sourceId",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "多订阅",
      "qos",
      "sourceid",
      "mqttconfig.subscriptions",
      "default",
      "site-a",
      "test-broker"
    ],
    "content": "场景级 `mqttConfig.subscriptions` 可保存多个订阅： ```json { \"enabled\": true, \"address\": \"wss://mqtt.example.com/mqtt\", \"subscriptions\": [ { \"topic\": \"dt/factory/logistics/+/+/twindatadriven/joint\", \"qos\": 0, - `sourceId` 区分数据来源，例如 `default`、`site-a`、`test-broker`。同一 `assetCode` 来自不同 broker 或协议时必须使用不同 `sourceId`。 - `deviceType` 来自 topic 或适配器解析结果，必须与模型 `dataDriven.device.devType` 或 Inspector `telemetryBinding.deviceType` 一致。 - `assetCode` 默认来自 topic 或适配器解析结果，必须与模型实例 `modelAsset.assetCode` 一致；Inspector 的 `assetCode 覆盖` 可用于临时联调。 - QoS 当前场景类型保存 `0` 或 `1`；除非现场 broker..."
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-7",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "twin_telemetry",
    "title": "MQTT 数据驱动指南 · 专用驱动与 dataDriven 声明",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "专用驱动与",
      "datadriven",
      "声明",
      ".model.ts",
      "motion",
      "cargo",
      "task"
    ],
    "content": "每种设备类型的运动语义由对应专用驱动实现，驱动所需的节点、字段、速度等配置全部声明在模型包 `.model.ts` 的 `dataDriven` 导出中，配置真源是模型包而不是场景文件。三类专用设备的约定：`motion` 声明本体部件动画（stacker 的 travel/lift/fork），`cargo` 声明货物相关参数。conveyor 本体无自主动画，只有 cargo： ```ts export const dataDriven = { device: { devType: 'conveyor', defaultAssetCode: '1001' }, cargo: { travel: { axis: 'x', // 走行轴 x/z，缺省 x speed: 0.5, // m/s，缺省 0.3 nodes: ['Chain'], // 行程几何节点（精确名） ### 输送线货物任务交接 - 非零 `task` 变化形成任务边沿；`task=0` 表示本机当前没有有效任务，本身不会创建新任务。起点设备收到 `task=0` 后会重置边沿基准，之后可再次使用相同占位任务号刷出下一托；其它输送线仍按原规则防止同任务重刷。 - 起点设备允许其它输送线同时持有相同占位任务号的货物，不再因此阻止本..."
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-8",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "twin_telemetry",
    "title": "MQTT 数据驱动指南 · 新增专用设备驱动",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "新增专用设备",
      "驱动",
      "specializedtelemetryruntime",
      "specializedmotion",
      ".model.ts",
      "datadriven.device.devtype"
    ],
    "content": "1. 在 `src/runtime/babylon/telemetry/specialized/` 新建 driver 文件，实现 `applyToModel(model, snapshot, deltaSeconds)`。 2. 在 `SpecializedTelemetryRuntime` 构造函数的驱动注册表追加一行：`{ deviceType, isCapable, apply }`；数组顺序即无实例绑定时的默认优先级。 3. 把新 devType 登记进 `src/editor/model/telemetryBinding.ts` 的 `SPECIALIZED_TELEMETRY_DEVICE_TYPES`，Inspector 只读展示与 `specializedMotion` 透传会自动生效。 4. 在模型包 `.model.ts` 声明 `dataDriven.device.devType` 与该驱动的 motion 配置。"
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-9",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "cad_units",
    "title": "MQTT 数据驱动指南 · 单位与坐标",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "单位与坐标",
      "meta.json.lengthunit",
      "rpmtometerspersecond",
      "calibrationrate",
      "datadriven"
    ],
    "content": "- 场景单位：编辑器约定 `1 scene unit = 1 m`。导入模型按 `meta.json.lengthUnit` 换算到米；专用驱动读取遥测字段后自行完成现场单位到米的换算（如 stacker 的 `rpmToMetersPerSecond`、`calibrationRate`）。 - 坐标语义：行走/升降/伸缩等轴向以模型包 `dataDriven` 声明的节点局部轴为准，模型整体旋转由场景 Transform 承载，二者不混用。"
  },
  {
    "chunkId": "docs-mqtt-data-driven-guide-10",
    "sourceDoc": "docs/mqtt-data-driven-guide.md",
    "category": "twin_telemetry",
    "title": "MQTT 数据驱动指南 · stale、fault 与 conflict",
    "tags": [
      "mqtt",
      "data",
      "driven",
      "guide",
      "数据驱动指南",
      "stale",
      "fault",
      "conflict",
      "expectedintervalms",
      "staleafterms",
      "500ms",
      "2000ms"
    ],
    "content": "- stale：`expectedIntervalMs` 表示期望上报间隔，`staleAfterMs` 是超时阈值。当前默认绑定以 `500ms` 为期望间隔，并使用至少 `2000ms` 的保守 stale 阈值。 - fault：通用规则以 `normal=false` 或非零 `errorCode` 判定故障；Stacker 额外兼容 `front_command=8` / `back_command=8` 急停。`message` 只用于诊断展示，不单独触发故障。fault 只影响运行时可视化和排查信息，不回写现场。 - conflict：两个专用模型若同时绑定同一 `sourceId + deviceType + assetCode`，运行时会同时停止它们并标记冲突。 - 缺字段：专用驱动读取字段缺失时跳过对应动作，不写入默认 0 来掩盖数据缺失。"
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
    "chunkId": "docs-mqtt-snapshot-to-cargo-render-pipeline-4",
    "sourceDoc": "docs/mqtt-snapshot-to-cargo-render-pipeline.md",
    "category": "cad_units",
    "title": "MQTT 快照 → 设备驱动 → 货箱渲染 全链路 · 三、模型包与 .model.ts 组织形式",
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
      "模型包与"
    ],
    "content": "### 3.1 模型包目录 ``` Assets/Models/<ModelName>/ ├── <name>.glb|.gltf # 几何（必需） ├── meta.json # lengthUnit 单位 + modelParameters 参数 schema + 可选 cargoContact 支撑位数组 ├── <name>.model.ts # 参数化/行为脚本（可选，经 editor-asset:// 授权加载） └── textures/ # 贴图（可选，参数类型 texture 引用相对路径） ``` ### 3.2 .model.ts 里的两类导出 ```ts // ① 参数声明组件：装饰器属性 → Inspector 表单，值存入场景文件 export class ParametricModelParamsComponent { @visibleAsNumber(\"长度 (m)\", { min: 0.01, max: 100, step: 0.01 }) public length: number = 0.32; constructor(public node: TransformNode) {} } - 装饰器（`visibleAsNumber/String/Color/....."
  },
  {
    "chunkId": "docs-mqtt-snapshot-to-cargo-render-pipeline-5",
    "sourceDoc": "docs/mqtt-snapshot-to-cargo-render-pipeline.md",
    "category": "twin_telemetry",
    "title": "MQTT 快照 → 设备驱动 → 货箱渲染 全链路 · 四、运行时链路分层",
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
      "运行时链路分",
      "simulatorenabled"
    ],
    "content": "### 4.1 消息入口 | 文件 | 说明 | |---|---| | `src/runtime/mqtt/MqttTelemetryClient.ts` | 浏览器侧 MQTT over WebSocket | | `src/runtime/mqtt/ElectronMqttTelemetryClient.ts` | Electron 主进程转发（桌面端） | | `src/runtime/mqtt/StackerTelemetrySimulator.ts` | 无 broker 本地模拟，构造 EPV payload | | `src/runtime/mqtt/MqttStackerTelemetryClient.ts` | 统一调度：`updateConfig()` 按 `simulatorEnabled`/`simulatorScenario` 选真实连接或模拟器 | ### 4.2 解析 → 快照（`src/runtime/mqtt/deviceTelemetry.ts`） - `parseDeviceTelemetryMessage()` → `parseEpvTelemetryMessage()`：topic 正则提取 `deviceType`/`assetCode`；`paylo..."
  },
  {
    "chunkId": "docs-mqtt-snapshot-to-cargo-render-pipeline-6",
    "sourceDoc": "docs/mqtt-snapshot-to-cargo-render-pipeline.md",
    "category": "parametric",
    "title": "MQTT 快照 → 设备驱动 → 货箱渲染 全链路 · 五、货箱生命周期",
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
      "货箱生命周期",
      "modelgeneratorruntime.ts"
    ],
    "content": "### 5.1 外观生成（两路设备共用） | 方法 | 说明 | |---|---| | `resolveCargoGeneratorForModel()` | 由 `telemetryBinding.cargoGeneratorId` 找生成器运行时；未绑定/已删除 → 回退场景默认 `sceneSettings.defaultCargoGeneratorId`，仍无 → null | | `syncGeneratedCargoVisual()` | 总入口：有生成器走模板解析，无生成器直接回退 | | `resolveModelGeneratorTargetFromSnapshot()`（`modelGeneratorRuntime.ts`） | 以本设备当前快照逐条匹配 `rules[]`（attributeName/attributeValue），命中用规则目标，否则 `defaultTarget` | | `syncModelGeneratorResolvedTarget()` | 目标签名比对：命中复用，未命中异步 `ImportMesh` 加载 GLB（含单位换算 + .model.ts 脚本）挂到货箱 root | | `ensureGeneratedCargoFallback()..."
  },
  {
    "chunkId": "docs-mqtt-snapshot-to-cargo-render-pipeline-7",
    "sourceDoc": "docs/mqtt-snapshot-to-cargo-render-pipeline.md",
    "category": "parametric",
    "title": "MQTT 快照 → 设备驱动 → 货箱渲染 全链路 · 六、排障速查",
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
      "排障速查",
      "assetcode"
    ],
    "content": "| 现象 | 先查 | |---|---| | 设备完全不动 | topic `assetCode` 与绑定是否严格一致；`collectSpecializedTelemetryConflictKeys` 是否报冲突 | | 货箱是立方体 | 设备未配 `cargoGeneratorId` 且场景设置未配默认模型生成器（`sceneSettings.defaultCargoGeneratorId`），或生成器规则未命中且 `defaultTarget` 为空（Console 有一次性提示） | | 货箱不出现 | 设备快照是否带 `containerCode` 或 `container_quantity>0`；topic `assetCode` 与绑定是否一致 | | 停止后姿态没恢复 | `telemetryPreviewBaseline` 捕获/恢复路径 | | 脚本参数不生效 | 运行组件属性名与参数 key 是否同名；meta.json 是否由 sync 脚本重新生成 |"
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
    "chunkId": "docs-opening-packages-4",
    "sourceDoc": "docs/opening-packages.md",
    "category": "cinematics_roam",
    "title": "可导入开场动画包 · 配置定义",
    "tags": [
      "opening",
      "packages",
      "可导入开场动",
      "画包",
      "配置定义",
      "config.schema.json",
      "properties",
      "string",
      "number",
      "boolean",
      "title"
    ],
    "content": "`config.schema.json` 是明确受限的 JSON Schema 子集：顶层 `type: \"object\"`，在 `properties` 中声明 `string`、`number` 或 `boolean`。字段支持 `title`、`description`、`enum`、`minimum`、`maximum`、`maxLength` 和 `format`。字符串控件格式为 `color`、`asset`、`multiline`。不支持 `$ref`、脚本表达式或任意嵌套表单；不支持的校验关键字会被拒绝，不能假装已经校验。 `defaults.json` 必须给每个声明字段提供默认值，场景配置同样保存完整字段；首版不提供省略可选字段的语义。`ui.schema.json` 用 `groups: [{ title, fields }]` 组织参数。默认值只在首次应用或主动恢复时物化，保存的空文字、零值和关闭项不会被默认值覆盖。 `timeline.json` 使用 `{ stages: [...], handoffSeconds }`。每个阶段有稳定 `id`、`label`、`durationSeconds`，可配置： - `title` / `subtitle` / `desc..."
  },
  {
    "chunkId": "docs-opening-packages-5",
    "sourceDoc": "docs/opening-packages.md",
    "category": "cinematics_roam",
    "title": "可导入开场动画包 · 保存、发布与兼容",
    "tags": [
      "opening",
      "packages",
      "可导入开场动",
      "画包",
      "保存",
      "发布与兼容"
    ],
    "content": "工程内包存放在 `Assets/OpeningPackages/`，替换素材存放在 `Assets/OpeningAssets/`。资源身份按版本和内容指纹固定；移动工程时重新定位工程内固定资源，不能隐式改成资源库里的“最新包”。 SOURCE 保留可编辑定义、各场景参数及其资源依赖；有效的关闭包也可以随工程备份。缺失或不兼容的开场在 SOURCE 中保留为停用恢复档案，地址转换为工程相对路径，并记录缺项；不会因为其他场景的坏开场包阻断当前三维发布。 DIST 仅携带启用且可用的开场包。停用包不参与开场资源解析；启用但缺失、损坏或协议不支持时，在发布副本中移除其运行引用，三维场景继续发布，发布结果明确提示“本次开场未包含”。原场景文件保持不变。模板自带的旧参考图片不再无条件复制进 DIST，避免无包场景预缓存无关开场素材。 基础 Viewer 代码完整性、三维模型资源、安全路径与用户取消仍严格校验，不随可选开场一起降级。发布模板还必须声明 `openingPackages.isolatedPlayback: true`；仅支持播放包但仍接管业务相机的旧模板，不视为满足新要求。旧安装版或旧 Viewer 模板需更新后重新发布才能获得新播放器能力。 运行时沿用场景首帧与宿主可见门槛，但依赖是单向的：开..."
  },
  {
    "chunkId": "docs-opening-packages-6",
    "sourceDoc": "docs/opening-packages.md",
    "category": "cinematics_roam",
    "title": "可导入开场动画包 · 验证范围",
    "tags": [
      "opening",
      "packages",
      "可导入开场动",
      "画包",
      "验证范围",
      ".opening.zip",
      "campus-network-1.0.0.dtopening"
    ],
    "content": "生成两份可导入示例包（输出到 `output/opening-packages/`）： ```powershell node --experimental-strip-types scripts/build-opening-packages.mjs ``` - `reference-huishan-1.1.0.dtopening`（同时提供 `.opening.zip`）：九阶段参考开场，文案、呼吸与画质由包的 schema 定义，支持旧配置迁移。 - `campus-network-1.0.0.dtopening`（同时提供 `.opening.zip`）：三阶段品牌、园区飞线与业务场景交接，使用不含公司文字的矢量底图。 构建及本地真实包、浏览器回归入口： ```powershell npm run build npx electron tests/digitalTwin/openingPluginPackages.integration.mjs node scripts/smoke-opening-package-editor.mjs node scripts/smoke-opening-package-runtime.mjs node scripts/smoke-opening-replay..."
  },
  {
    "chunkId": "docs-opening-packages-7",
    "sourceDoc": "docs/opening-packages.md",
    "category": "cinematics_roam",
    "title": "可导入开场动画包 · 棱光创生开场包",
    "tags": [
      "opening",
      "packages",
      "可导入开场动",
      "画包",
      "棱光创生开场",
      ".opening.zip"
    ],
    "content": "单独构建新包，不改变原两个示例包： ```powershell node --experimental-strip-types scripts/build-prismatic-opening-package.mjs ``` 输出 `output/opening-packages/prismatic-genesis-1.0.0.dtopening` 和同名 `.opening.zip`。在场景属性中导入并应用，配置有效环境模型后预览，保存后重新发布。封面仅显示核心和环形光效，仓库内容来自场景；缺失或读取失败时应退出开场并保留正常业务场景。Viewer 需重新构建或更新安装版，旧模板未声明该 renderer 时不会携带此开场。 仓库画面读取已就绪、可见且不透明度大于零的环境模型几何快照，保留单位、摆放变换及普通/薄实例。开场独立使用霓虹材质，不改变业务环境的原材质或相机，也不重新下载 GLB。空间卡片使用模型的实际尺寸，不绑定视频里的示例业务数字。为限制双画布资源占用，几何副本最多 64 MiB、8192 个网格实例及 1200 万实例顶点；超限明确退出开场，不截断模型。 新开场的本地验收入口为 `scripts/smoke-prismatic-opening.mjs`、`tests/digital..."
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
    "chunkId": "docs-optimization-s1-validation-4",
    "sourceDoc": "docs/optimization-s1-validation.md",
    "category": "model_optimization",
    "title": "S1 工程治理实施与验收记录 · 首轮执行的检查（历史结果）",
    "tags": [
      "optimization",
      "s1",
      "validation",
      "工程治理实施",
      "与验收记录",
      "首轮执行的检",
      "历史结果"
    ],
    "content": "环境：Windows、Node.js 22.22.0、npm 10.9.4；快照包含当前索引文件与非忽略的未跟踪文件，不复制原有 output/node_modules。安装沿用 CI 的 Electron 二进制跳过配置。 | 检查 | 结果与边界 | |---|---| | `npm ci` | 最终配置安装通过，556 个包；保留安装日志中的弃用提示，未自动更新依赖 | | `npm run typecheck` | 退出 0；原应用源码未变化，未用收紧规则替换当前配置 | | `npm run lint` | 退出 0；538 个文件，0 error、181 warning；warning 未忽略或改写成通过数量 | | `npm run format:check` | 通过，覆盖明确列出的四份配置 | | `node scripts/generate-test-inventory.mjs --check` | 通过；额外验证 CRLF 检出可接受、故意引入内容漂移会非零退出，随后恢复原文件 | | `npm run test:ci` | 退出 1；608 tests：599 pass、8 fail、1 skipped；下节逐项列出 | | `npm run build:yzj:visua..."
  },
  {
    "chunkId": "docs-optimization-s1-validation-5",
    "sourceDoc": "docs/optimization-s1-validation.md",
    "category": "model_optimization",
    "title": "S1 工程治理实施与验收记录 · 首轮确认的基线失败（本轮已逐项修复）",
    "tags": [
      "optimization",
      "s1",
      "validation",
      "工程治理实施",
      "与验收记录",
      "首轮确认的基",
      "线失败",
      "本轮已逐项修",
      "digitaltwinsourcepackage.test.ts",
      "playerglobaloverview.test.ts",
      "cancelpendingautopatrol",
      "projectlibrarytabs.test.ts"
    ],
    "content": "以下为首轮单元组在修复前的隔离快照中运行的结果。涉及的 6 个测试文件及抽查的 PlayerApp、环境重关联源码均与 HEAD 文本一致；这些文件在首轮未修改，本轮按契约修复测试。以下描述是失败证据，不把源码正则失败直接等同于产品功能故障。 | 文件/用例 | 失败证据 | |---|---| | `digitalTwinSourcePackage.test.ts` | Node strip-types 执行源码时，环境重关联模块导入的 `electron/shared/glbFilePolicy.js` 不存在，ERR_MODULE_NOT_FOUND | | `playerEnvironmentLoadContract.test.ts` | “首帧完成前不能发布 ready 快照”源码契约断言失败 | | `playerGlobalOverview.test.ts` | 未匹配旧的 `cancelPendingAutoPatrol` 源码正则 | | `playerStatusOverlayControls.test.ts` | 未匹配旧的漫游浮窗条件源码正则 | | `projectLibraryTabs.test.ts`：POI 入口 | 预期七项，实际多出 `poi-device-sp..."
  },
  {
    "chunkId": "docs-optimization-s1-validation-6",
    "sourceDoc": "docs/optimization-s1-validation.md",
    "category": "hybrid_lighting",
    "title": "S1 工程治理实施与验收记录 · P1 测试盘点结果（当前）",
    "tags": [
      "optimization",
      "s1",
      "validation",
      "工程治理实施",
      "与验收记录",
      "p1",
      "测试盘点结果",
      "当前",
      "smoke-skybox-mosaic.mjs",
      "test-model-download-progress.mjs"
    ],
    "content": "- 653 个候选文件：585 个测试/runner/smoke 候选，68 个 fixture/helper（新增实际源码表达式测试 helper）。 - 68 个 npm 测试相关入口；303 个候选存在静态入口，282 个无入口或无法静态确认。 - CI 静态可达 89 个候选；这是配置可达数量，不是执行/通过数量。 - 3 个动态子进程调用需人工复核：`smoke-skybox-mosaic.mjs`、`test-model-download-progress.mjs`、`environmentBindingAuthority.runner.mjs`。 - 清单保留串行、平台、编译、Electron、junction、全局状态及服务隔离线索。没有纳入 CI 的文件逐项列出，不把“未静态确认”表述成无效测试。"
  },
  {
    "chunkId": "docs-optimization-s1-validation-7",
    "sourceDoc": "docs/optimization-s1-validation.md",
    "category": "parametric",
    "title": "S1 工程治理实施与验收记录 · 首轮后续事项与证据保存（后续进展见下节）",
    "tags": [
      "optimization",
      "s1",
      "validation",
      "工程治理实施",
      "与验收记录",
      "首轮后续事项",
      "与证据保存",
      "后续进展见下",
      "smoke-shelf-shared-instancing"
    ],
    "content": "1. 对上述 8 项单元失败和容量 smoke 基线问题分别确认契约与测试上下文，再定向修复和回归；质量门禁保持失败可见。 2. 后续获准提交/推送后，取得实际 GitHub Linux/Windows job 结果。未取得之前，I3 与 S1 保留进行中。 3. `smoke-shelf-shared-instancing` 仍需要真实 20×100 双深 Shelf 场景；`smoke-parametric-model-array-packages` 仍需要外部 16 模型包、镜像、索引和场景。本轮没有替换或弱化这些验收输入，也没有运行这两项现场资产验证。 本地原始日志和结构化摘要保存在 `output/s1-validation/2026-10-14/`（已忽略，不进入提交），包含安装、类型检查、lint、单元失败、迁移前后构建及容量基线对照。需要撤回本轮变更时按文件逆向本轮补丁，勿整文件 restore/reset，以免丢失原有未提交改动。 临时资源清理未完成：`C:/Users/WY/AppData/Local/Temp/babylon-s1-TWFwRN` 保留本轮快照、依赖和构建产物。删除前已核对准确路径、保存证据，并确认没有命令行指向该目录的非 shell 进程；自动审批审查仍拒绝..."
  },
  {
    "chunkId": "docs-optimization-s1-validation-8",
    "sourceDoc": "docs/optimization-s1-validation.md",
    "category": "model_optimization",
    "title": "S1 工程治理实施与验收记录 · 本轮根因修复与回归（2026-10-14）",
    "tags": [
      "optimization",
      "s1",
      "validation",
      "工程治理实施",
      "与验收记录",
      "本轮根因修复",
      "与回归",
      "2026"
    ],
    "content": "### 契约核对与修复 | 项目 | 根因及修复 | 保留/增强的断言 | |---|---|---| | SOURCE 打包 | Node strip-types 无法解析 NodeNext 源码中的编译后 .js 引用；测试加载时仅把 electron/ 内不存在的 .js 映射到存在的 .ts，finally 撤销 hook | 原 19 个测试体逐字保持，包含完整场景、阴影签名、路径边界、Sidecar 和完整性验证；不依赖上次构建产物 | | 环境首帧 | 候选环境事务使用 next，旧字串限定 this.current 已过时 | 执行真实 loadAndSwap，检查首帧等待、旧环境保留、成功交换、失败和过期释放、ready/结算顺序；保留原诊断接线断言 | | Viewer 概览与浮窗 | 新增开场取消和交互门控后，旧连续字符串不再匹配 | AST 执行真实回调与 JSX 条件，验证完整恢复顺序及开场/loading/blocked/禁控等隐藏条件 | | POI 与天空盒 | 已发布的设备产生器属于第八个 POI；天空盒回调新增保留已打包引用策略 | 精确断言八项有序集合；实际执行回调和上下文表达式，检查数组、场景 ID、即时策略、readonly/事务/会话 | | 发布/关闭..."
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
    "chunkId": "docs-optimization-stages-validation-4",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "model_optimization",
    "title": "后续优化阶段实施与验收记录 · 已核对的候选和决策",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记",
      "已核对的候选",
      "和决策"
    ],
    "content": "S3 的单文件 deep import 实验只在 output 隔离配置中变换 sceneSelectionHighlight，不修改主源码。首批 gzip 2,582,672 → 2,582,634 字节，仅减少 38 字节；总 gzip 减少 45 字节，初始/总 chunk 数未变。ExternalModelScriptRuntime 向模型脚本提供完整 Babylon namespace，不能按静态引用擅自裁剪。结论为不采纳该候选，证据位于 output/s3-build-investigation/。 现有产物上的一次增量编译测量为 tsc -b 29.311 s、紧接 tsc -p tsconfig.node.json 2.765 s。后者存在重复启动/检查成本，但尚不足以宣称已得到稳定收益，也未据此删除独立入口的编译保证。 ### Editor 当前版本的有效基线 3 次独立打开、10 次同进程暖加载和三种状态各 3×30 秒窗口全部通过。3 个进程的 inventory SHA-256 相同；DPR 1、实际 Canvas 824×440、Intel UHD 630 / ANGLE D3D11。 冷打开至资源就绪中位数 59.70 s；暖打开中位数 54.20 s。这里的冷热均按前..."
  },
  {
    "chunkId": "docs-optimization-stages-validation-5",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "model_optimization",
    "title": "后续优化阶段实施与验收记录 · S3：构建和开发路径",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记",
      "s3",
      "构建和开发路",
      ".env.local",
      "stacker_model_library_root"
    ],
    "content": "开发资产路径优先显式进程变量，其次 `.env.local` 中的 `STACKER_MODEL_LIBRARY_ROOT`；历史 `F:/3d-models` 存在时保留兼容，否则回退 workspace。变量不暴露给客户端。3/3 测试和实际 HTTP 允许文件200、越界404、坏编码400通过。 缺失产物实验发现 TypeScript 6 composite 增量缓存的边界：在保留 tsconfig.node.tsbuildinfo、移走 dist-electron 后，`tsc -b` 报 TS6305；单独 `tsc -p tsconfig.node.json` 返回0却没有恢复产物；`tsc -b tsconfig.node.json --force` 才恢复。实验只在S1隔离快照执行，旧产物在 snapshot/output/optimization-compile-backup 可恢复。不能把原末尾的重复 -p 当成完整性保证；正在实现枚举预期产物、缺失时强制重建的最小编排。 S3最终实现采用 TS 公开 API 枚举全部204个预期Electron产物，任一缺失或非文件则本次 `-b --force`，完整则普通增量构建。正常build去除末尾重复编译，standalone和t..."
  },
  {
    "chunkId": "docs-optimization-stages-validation-6",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "hybrid_lighting",
    "title": "后续优化阶段实施与验收记录 · S4：真实热点诊断和候选决定",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记",
      "s4",
      "真实热点诊断",
      "和候选决定"
    ],
    "content": "同一SOURCE场景、同一硬件Canvas，edit/static/motion各15s CPU profile、React commit探针及细分遥测采样均通过，0页面/资源错误，截图与cpuprofile已保存。每个窗口16次React提交。V8采样驻留（并非OS CPU cycles）集中于render、活动网格求值、材质绑定，以及外部模型脚本getModelNodes/isDescendantOf。CPU/GPU周期采样和遥测阶段保留在 s4-profile/result.json；摘要 s4-decision.json 与 cpu-summary.json。 本轮不采纳新增RAF、全局冻结/降频、模型脚本遍历缓存和再增遥测缓存：没有已证明且满足动态业务契约的安全局部边界。保留原画质、DPR、动画频率、驱动和脚本。诊断轮启用profiler/React hook并额外reload，cold标diagnosticOnly，不能与S2无探针FPS直接配对，不声称FPS提升。未改运动/交接/报警/点击算法，未将本地录制回放当成现场端到端验收。"
  },
  {
    "chunkId": "docs-optimization-stages-validation-7",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "model_optimization",
    "title": "后续优化阶段实施与验收记录 · S5：纯表达式职责提取",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记",
      "s5",
      "纯表达式职责",
      "提取"
    ],
    "content": "SceneRuntime保留3个private薄委托，原evaluateModelExpression/evaluateBooleanExpression/isVector3Value移到69行纯模块。仅两个type imports，无新增运行时依赖、状态或循环。11项契约先运行原方法再运行新模块，规范化确定性比较证明方法体一致。最终窄组23/23，0fail/skip/cancel；SOURCE/DIST真实Electron发布和绑定恢复集成退出0。日志 s5-focused.log、logs/s5-source-dist-integration.log。 既有string参数测试在首次Vite8 ssrLoadModule停住，15秒独立诊断确认；原组合运行保留被终止失败。仅将该test加载设施改为已有SSR build+临时目录import方式，保留3子测试全部断言，最终父子4项通过。没有改变产品参数语义。"
  },
  {
    "chunkId": "docs-optimization-stages-validation-8",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "model_optimization",
    "title": "后续优化阶段实施与验收记录 · T：入口和渐进规则",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记",
      "入口和渐进规"
    ],
    "content": "70个既有细分入口及命令被冻结并审计，0遗漏；test:ci有意改为npm test→core。默认core仅包含digitalTwin与本轮工具/表达式/runner组，integration为现有SOURCE/DIST集成，smoke为现有完整容量聚合。其它legacy/manual/external仍保留独立入口，不计为本轮执行通过。覆盖率仅新纯表达式模块观察：11/11、line100%、branch97.87%、function100%，不合并临时tsc/Electron/浏览器。 主src开启noImplicitOverride/noFallthroughCasesInSwitch，先诊断9个override缺失再仅补对应标记；新模块及其类型依赖用独立tsconfig.quality开启noUnusedLocals/noUnusedParameters，exit0。全仓旧unused项不在本次范围，测试TS范围与应用类型检查分开说明。 最终回归初轮曾在tsconfig写入期间并发运行Vite SSR：日志明确changed tsconfig→reload→transport disconnected，容量超时exit1，core受影响挂起后按已核对PID终止；这些不计通过。已冻结配置重..."
  },
  {
    "chunkId": "docs-optimization-stages-validation-9",
    "sourceDoc": "docs/optimization-stages-validation.md",
    "category": "model_optimization",
    "title": "后续优化阶段实施与验收记录 · 最终验收检查点",
    "tags": [
      "optimization",
      "stages",
      "validation",
      "后续优化阶段",
      "实施与验收记",
      "最终验收检查"
    ],
    "content": "本轮按 S2 → S3 → S4 → S5 → T 完成本地实施及必要回归，保留全部既有改动，未提交、未推送、未发布。完整过程、失败及边界见分阶段验收记录；机器汇总为 final-summary.json。 - S2：两入口 bundle/module/chunk/gzip 报告；Editor 与 Viewer 各3冷/10暖，分别9/6个稳态窗口；真实 WebGL、MQTT本机录制回放、CPU/GPU/heap/LongTasks。追加三状态 React 提交计数和CPU诊断，不将带探针轮与普通基线直接混比。 - S3：显式环境变量优先、.env.local定向读取、历史目录存在时兼容/缺失回退workspace；路径200/404/400真实验证。枚举全部204个Electron产物，缺失时强制重建、正常增量；standalone/typecheck不丢保证，正常build不再末尾重复编译。 - S3耗时：三轮旧流程中位42.70s，新40.38s，观察到约5.4%缩短；样本小，不承诺稳定收益。deep import首批gzip只减38字节，未采纳。最终分析补齐811个tracked/非忽略新增构建输入身份，并在全部写入完成后统计产物。 - S4：热点包括渲染、活动网格、材质绑定及外部模型脚本..."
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
    "chunkId": "docs-painting-line-generator-design-4",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 3. 用户操作流程",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "用户操作流程",
      "createpaintinglinegenerator",
      "defaulttarget",
      "targetentityid"
    ],
    "content": "### 3.1 创建产生器 1. 用户从 POI 库将“涂装线产生器”拖入场景。 2. 系统通过 `createPaintingLineGenerator` / `createPaintingLineGeneratorEntity` 路径创建独立 POI 实体。 3. 默认选择一条内置路线，在视口中显示路线辅助线、起点和行走方向。 4. 未绑定小车时不创建替代小车，也不产生运动。 产生器支持多个实例，每个实例独立保存路线和驱动状态。 ### 3.2 配置共享模板和模拟实例 Inspector 的“小车生成”区域复用模型生成器的“共享生成模板”交互： 1. 选中涂装线产生器，将模型库中的“涂装线小车”卡片拖入“共享生成模板”槽位。 2. `defaultTarget` 保存完整模型资产快照、显示名称和可选缩略图，不依赖某个场景实体才能存在；资源授权、资产刷新及 SOURCE/DIST 收集均覆盖该字段。 3. 为便于立即验收，拖入时仍通过现有模型导入命令准备一辆独立场景小车，并将其 ID 写入 `targetEntityId`；两者在同一个撤销事务中提交。 4. 已有一辆可用小车时直接复用；存在多个候选时只更新模板，要求在“模拟实例”下拉框中明确选择，不自动接管任意车辆。 5. 清空模板会同时解除模..."
  },
  {
    "chunkId": "docs-painting-line-generator-design-5",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 4. 组件配置",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "组件配置",
      "entitycomponents",
      "paintinglinegenerator",
      "defaulttarget",
      "modelgeneratormodeltarget"
    ],
    "content": "在 `EntityComponents` 下增加独立的 `paintingLineGenerator` 可选配置，缺省值由独立模块创建和清洗： ```ts type PaintingLineRouteKind = 'straight' | 's-curve' | 'oval' | 'model'; type PaintingLineDriveMode = 'demo' | 'external' | 'stopper'; type PaintingLinePlaybackMode = 'once' | 'loop' | 'ping-pong'; type PaintingLineGeneratorConfig = { defaultTarget: ModelGeneratorModelTarget | null; targetEntityId: string | null; 字段约束： - `defaultTarget`：与模型生成器共用 `ModelGeneratorModelTarget` 结构和清洗规则，但只接受带有效 `paintingLineRig` 的模型；旧配置缺少该字段时回退 `null`，保留 `targetEntityId` 供重新绑定，目标实际运行仍必须具有有效装配声明。 - ..."
  },
  {
    "chunkId": "docs-painting-line-generator-design-6",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 5. 第一期内置路线",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "第一期内置路",
      "heightmeters",
      "straight",
      "ping-pong",
      "s-curve"
    ],
    "content": "所有内置路线均定义在产生器局部 XZ 平面，Y 由 `heightMeters` 决定。路线语义统一为 **轮轴中心线**，因此默认不需要额外轮半径补偿。 | 路线 | 默认参数 | 端点行为 | 主要验证目的 | | --- | --- | --- | --- | | 直线 `straight` | 长 12 m | `ping-pong` | 四轮共线、无关节漂移、加减速和反向 | | S 弯 `s-curve` | 两段 90° 圆弧，半径 3 m，入口/出口各 2 m 直线 | `ping-pong` | 左右曲率切换、两轮组和 Base 的被动转向 | | 闭合环线 `oval` | 两段 8 m 直线 + 两个半圆，半径 3 m | `loop` | 连续闭环、跨接缝求解和切线连续性 | ### 5.1 场景线体路线 地图下拉框将三条内置示例与场景中符合 `paintingLineMap` 的线体分组展示。用户先按普通模型流程将线体拖入场景，再在涂装线产生器中选择它；无需把线体拖入小车模板。模型阵列或薄实例副本不能作为地图，地图被删除或声明失效时保留原引用并显示错误，不改绑其它模型。 运行时把选中的点列通过“线体根节点世界矩阵 × 产生器根节点逆矩阵”转换到产生器局部坐标，建立弧长查找..."
  },
  {
    "chunkId": "docs-painting-line-generator-design-7",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 6. 运行时职责划分",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "运行时职责划",
      "paintinglinegeneratorruntime"
    ],
    "content": "新增独立的 `PaintingLineGeneratorRuntime`，由场景实体同步控制器接入，并复用现有运行时的根节点、拾取、帧调度和资源释放机制，内部再拆分为： ```text SceneDocumentController └─ PaintingLineGeneratorRuntime（每个涂装线 POI 实体一个实例） ├─ TrackSampler 内置路线、弧长表和路线辅助线 ├─ DriveController 演示播放或外部行程输入 ├─ CarrierRig 节点校验、枢轴建立、恢复和释放 ├─ CarrierKinematics 4 个弧长变量和刚性约束求解 └─ PoseWriter 写入根位姿及 6 个被动关节角 运动学与 Babylon 节点写入分离。轨迹和约束求解尽量使用纯数学模块，便于在 Node 测试中验证，不需要 NullEngine 代替真实运动学断言。 POI 帧更新应位于外部设备驱动之后、目标跟随等读取最终位姿的效果之前，保证同一帧内的小车位置一致。"
  },
  {
    "chunkId": "docs-painting-line-generator-design-8",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 7. 小车运动装配",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "小车运动装配",
      "paintinglinerig",
      "base",
      "rail_01_m",
      "rail_04_m"
    ],
    "content": "### 7.1 建立运行时枢轴 在模型完成加载、单位归一化和根坐标转换后，根据目标模型 `paintingLineRig` 声明的完整节点名查找： - `Base`； - `Rail_01_M`～`Rail_04_M`； - `Rail_01_R`、`Rail_02_R`； - 每个 M 下的 `primitive1` 轮组网格。 缺少节点、节点含义不匹配或资源仍在加载时，保留配置并报告明确状态，不使用名称模糊的替代节点。 运行时建立以下逻辑骨架： ```text CarrierRoot └─ BaseCenterPivot ├─ Base 视觉节点（保留原点补偿） ├─ Rail_01_R Pivot │ ├─ Rail_01_R 视觉节点 │ ├─ Rail_01_M Pivot │ │ ├─ Rail_01_M 全部视觉 primitive 装配完成后，内部局部平移和缩放固定，只允许： - Base 根位姿随轨迹变化； - 4 个 M 相对所属 R 的 Y 轴转角变化； - 2 个 R 相对 Base 的 Y 轴转角变化。 ### 7.2 资源所有权 CarrierRig 只借用目标模型，不释放其网格和材质。建立时装订并保存原父节点及局部矩阵，解绑、模型重载、退出预览和 SceneRunti..."
  },
  {
    "chunkId": "docs-painting-line-generator-design-9",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 8. 被动运动学求解",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "被动运动学求",
      "lbase"
    ],
    "content": "### 8.1 不采用固定弧长间距 不能简单设置： ```text s1 = s s2 = s + 1.12 s3 = s + 2.00 s4 = s + 3.12 ``` 弯道上的弧长差并不等于轮组之间的直线距离，固定偏移会造成轮轨分离或连杆拉伸。 ### 8.2 单自由度约束 设 4 个轮组对应的弧长为 `s1～s4`，前导轮组的行程由 DriveController 输入，其余弧长通过约束求解： ```text |J2 - J1| = L1 |J4 - J3| = L2 |B2 - B1| = LBase ``` 其中： - `L1/L2` 是声明的两个轮组对中轮轴中心的静止水平距离，`LBase` 是两轮组对中点之间的静止水平距离；三者均在装配时测量并传入求解器。 - `J1～J4` 是 M 与 R 的连接枢轴； - `B1、B2` 是两个 R 与 Base 的连接枢轴； - `Ji` 由对应轮轴轨迹点减去轮轴中心到 M 原点的 `0.236 m` 竖直偏置得到； - `B1/B2` 由对应 M 枢轴中点及 R 的 `0.218 m` 静止偏置得到； - 实际计算使用加载后提取的精确标定值，而不是文档中的舍入值。 每帧以上一帧解为初值进行小规模迭代。首次运行使用静止装配投影到路线后的估计值..."
  },
  {
    "chunkId": "docs-painting-line-generator-design-10",
    "sourceDoc": "docs/painting-line-generator-design.md",
    "category": "parametric",
    "title": "涂装线产生器 POI 组件设计方案 · 9. 驱动方式",
    "tags": [
      "painting",
      "line",
      "generator",
      "design",
      "涂装线产生器",
      "poi",
      "组件设计方案",
      "驱动方式",
      "demo",
      "once",
      "ping-pong",
      "loop"
    ],
    "content": "### 9.1 演示驱动 `demo` 为默认模式，无需 MQTT： ```text distance += direction × speed × deltaSeconds ``` - `once`：到达开放路线有效末端后停止。 - `ping-pong`：在有效起终点反向，换向时不重置内部装配。 - `loop`：只用于闭合路线，按总长度处理连续回绕。 - 暂停或速度为 0 时保留当前姿态，不继续累计时间。 - 浏览器后台或运行时暂停遵循项目现有动画计时策略，恢复时不补算隐藏期间的巨额位移。 ### 9.2 外部设备驱动 `external` 模式只向产生器提供统一输入： ```ts setTravelDistance(distanceMeters: number): void; appendTravelDistance(deltaDistanceMeters: number): void; ``` 其他设备或业务适配器负责把输送线速度、位移等信号转换成行程。小车模型不直接接收 MQTT，也不读取其他模型的 Babylon 节点作为业务状态。 第一期先保留该接口和模式切换边界；若外部设备映射尚未配置，产生器保持静止并提示“等待外部行程输入”，不自动退回演示速度。 ### 9.3 停止器 MQT..."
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
    "chunkId": "docs-parametric-authoring-workbench-4",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台 · 参数与几何",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台",
      "参数与几何",
      "min",
      "max",
      "floor",
      "ceil",
      "abs",
      "clamp"
    ],
    "content": "- 数值与表达式的尺寸运算使用**米**，角度使用**度**。参数显示单位填写 `mm` 或 `cm` 时只转换界面输入和显示，内部仍保存米；导出给宿主的尺寸单位为米。 - 支持常用算术、比较与条件表达式，以及 `min`、`max`、`floor`、`ceil`、`abs`、`clamp` 等白名单函数。它不是 JavaScript 编辑器，不支持属性访问、任意函数调用或 `eval`。 - “派生表达式”引用其他参数并显示计算结果；未知引用、循环依赖、除零和非有限值会报错。 - 轴向尺寸以原始状态为基线，反复修改不叠加误差。伸缩规则可声明两端刚性长度；固定区容纳不下时拒绝更新。 - 阵列支持三轴数量和步距，也支持沿指定轴按跨度及间隙铺满；数量包含源件。通用阵列的总实例预算为 1000，超限拒绝，不截断生成。 - 同一部件同一通道的冲突规则会被拒绝。几何规则按尺寸、旋转、平移、外观、阵列的明确顺序执行，不依赖偶然的界面顺序。 - 默认值与当前值分开保存。“设为默认值”才更新参数默认值；导出元数据分别保留默认值与当前配置。"
  },
  {
    "chunkId": "docs-parametric-authoring-workbench-5",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台 · 贴图位置",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台",
      "贴图位置"
    ],
    "content": "**局部贴花**用于 Logo、标识与铭牌： - 导入 PNG、JPEG 或 WebP，随后在模型表面点击，或按住左键拖动定位。 - 默认保持图像宽高比，尺寸按米设置；可解除比例锁定，修改角度、透明度及横纵偏移。 - 在图层中选择“在模型表面重新定位”，可更换锚点。 - 贴花限制在指定部件及投影范围内，默认不投到背面；通过区域宽高、深度和偏移编辑裁剪范围。 - 可将宽高、角度、透明度和位置偏移绑定到参数。颜色和显隐绑定使用对应参数标识。 - 默认锚定表面并保持实际大小；也可选择随部件缩放。源三角形和重心锚点用于跟随变形，不只保存世界坐标。 **UV 表面纹理**使用模型已有 UV，可设置 UV 通道、偏移、角度和重复次数。缺少相应 UV 时明确报错；局部投影不等于自动 UV 展开，也不保证无失真包裹任意复杂曲面。保持平铺密度需要有效表面锚点。"
  },
  {
    "chunkId": "docs-parametric-authoring-workbench-6",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台 · 局部颜色区域",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台",
      "局部颜色区域",
      "ctrl",
      "shift"
    ],
    "content": "同一 Mesh 内可以有多个独立颜色层： - **整件改色**：对当前选中的部件建立颜色层。 - **所选面改色**：使用视口“选表面”，点击三角面，`Ctrl` / `Shift` 增减，然后创建颜色层。已有面区域可加入、减去或替换为当前面选择。 - **矩形区域**：在表面拖出范围，随后调整区域尺寸、位置与角度。 - **多边形区域**：在同一表面依次点击轮廓点，回车完成；可继续编辑归一化顶点坐标及区域范围。 提供“覆盖基础颜色”和“保留纹理细节调色”。默认不改变原法线、粗糙度或金属度；图层从上到下依次合成，靠后的层覆盖前面的层。新增贴花为白色乘色，不会自动染成区域默认蓝色。 局部面域按原三角形区间隔离，投影区域按表面位置裁剪；重叠 UV 不应使目标区域外跟着改色。删除或关闭图层恢复下层外观。当前工程最多启用 8 个外观层，达到预算会明确报错。"
  },
  {
    "chunkId": "docs-parametric-authoring-workbench-7",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台 · 现有参数化脚本",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台",
      "现有参数化脚",
      "externalmodelscriptruntime",
      ".pa.zip"
    ],
    "content": "已内置以下三个**原脚本摘要白名单**模板： - 辊道输送线：保留伸缩、滚筒铺排、站台和部件显隐逻辑。 - 横梁式货架：保留层列阵列、结构尺寸以及逻辑货位输出。 - 多穿小车：保留整车尺寸、固定区域、载货板及原有业务字段。 匹配模板时，预览通过正式 `ExternalModelScriptRuntime` 执行原逻辑；新规则在其后应用。导出时组合原运行类和新增配方，不把原业务逻辑替换为粗糙整体缩放。 **其他历史脚本只保留文件，不自动执行，也不承诺无损反编译。** 可读取其参数声明，但需要自行建立可视化规则才能改变几何。其导出包的活动脚本只运行新配方，旧代码保存在 `originals/`，不会覆盖源文件。工具生成的配方通过 `.pa.zip` 继续编辑。"
  },
  {
    "chunkId": "docs-parametric-authoring-workbench-8",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台 · 文件内容与安全边界",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台",
      "文件内容与安",
      "全边界",
      ".pa.zip",
      "authoring.json",
      "assets.json",
      ".model.zip",
      "manifest.json"
    ],
    "content": "`.pa.zip` 是可继续编辑的工程： - `authoring.json`：参数、部件、区域、规则、外观层与源资产版本。 - `assets.json` 与资产文件：GLB、图片、原元数据和脚本，并记录 SHA-256。 `.model.zip` 是宿主运行包： - `manifest.json`。 - `models/0001-authored/model.json`。 - `files/model/` 中的 GLB 和贴图。 - `files/meta/meta.json` 与 `files/scripts/parametric-authoring.model.ts`。 - `authoring-recipe.json`、`originals/` 及 `integrity.json`。 图像同时作为包资源交付，并在生成脚本中内嵌运行所需数据，避免依赖工作台 Blob URL 或原电脑路径。ZIP 检查路径穿越、条目及展开体积；输入 ZIP 最大 256 MiB、展开总量 512 MiB，图片单文件最大 32 MiB。生成脚本及内嵌图像合计最大 12 MiB，超限提示缩小图片，不自动压缩或丢弃内容。 更换源 GLB、改变拓扑或丢失绑定时，需要重新核对部件与区域；不静默匹配另一个同名零件。未保..."
  },
  {
    "chunkId": "docs-parametric-authoring-workbench-9",
    "sourceDoc": "docs/parametric-authoring-workbench.md",
    "category": "parametric",
    "title": "参数化模型工作台 · 当前明确限制",
    "tags": [
      "parametric",
      "authoring",
      "workbench",
      "参数化模型工",
      "作台",
      "当前明确限制"
    ],
    "content": "- 面向静态索引三角形的 GLSL PBRMaterial / StandardMaterial；不提供任意 ShaderMaterial、WebGPU、骨骼或 Morph 表面的通用编辑。 - 已有硬件实例或 ThinInstance 的独立表面编辑明确拒绝，需要先转独立 Mesh。通用工作台生成的阵列副本为独立几何；选择阵列副本按源部件组编辑，未提供单个硬件实例的独立贴图作者模式。 - 原有三个模板继续使用自己的实例预算；通用新规则另受 1000 实例预算约束。 - 分段伸缩保持原拓扑，不自动插入固定区边界切面；需要精确刚性边界的模型，应已有合适分段或使用既有专用模板。 - 没有自动 CAD 特征恢复、自动部件语义识别或 AI 生成纹理。 - 本次交付为源码功能与本地启动入口，没有生成 Windows 安装包，没有发布远程模型库，也没有改写工厂场景或现有资产。"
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
    "chunkId": "docs-performance-baseline-review-2026-11-18-4",
    "sourceDoc": "docs/performance-baseline-review-2026-11-18.md",
    "category": "model_optimization",
    "title": "v0.4.17 性能复核与验收记录 · 本次验证",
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
      "本次验证",
      "--check"
    ],
    "content": "本机 Windows 10 x64、Node v22.22.0；下表仅记录实际执行的范围。两端体积门禁本机执行通过，尚未执行远端 Ubuntu / Windows CI。 | 入口 | 结果 | | --- | --- | | `npm run typecheck`、`npm run typecheck:quality`、`npm run test:entries` | 通过 | | `npm run lint`、`npm run format:check`、清单生成与 `--check` | 通过；lint 0 error、126 warning | | `npm test`（core） | 864 通过、1 跳过、0 失败 | | `npm run test:optimization-p2-r0` / `npm run test:phase2-open-protocol` | 分别 38/38、103/103 通过 | | 绑定文件防护、阴影缓存与上下文恢复、BAAB 与报告比较和 MQTT 回放 | 定向测试分别通过 9/9、18/18、18/18 | | `npm run test:lighting-unified` | 43/43 通过 | | `npm run test:scene-l..."
  },
  {
    "chunkId": "docs-performance-baseline-review-2026-11-18-5",
    "sourceDoc": "docs/performance-baseline-review-2026-11-18.md",
    "category": "model_optimization",
    "title": "v0.4.17 性能复核与验收记录 · 未晋级的优化与验收条件",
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
      "未晋级的优化",
      "与验收条件"
    ],
    "content": "| 候选 | 当前边界与验收要求 | | --- | --- | | 准备期分类门、材质修订 | 默认不变。完整中台五冷五暖同输入对照；打开中位至少下降 30%、像素 SHA 一致后再考虑灰度。 | | 运动设备动静合批 | 保持默认关闭。需真实运动场景成对测试：Draw Call ≤800、`evaluateActiveMeshes` 下降至少 30%、六姿态像素零差。 | | 遥测逐帧去重、数组复用、缓存预热 | 先用 `telemetryOuterStages` 核对候选阶段超过 0.5 ms/帧；改变后须保持运动、箭头和状态机逐帧行为。 | | 打开/同步分片 | 从有明确归属且超过 200 ms 的真实单任务中选择；目标是最长单任务 ≤200 ms，遮罩不中断；总打开耗时另比较。 | | MQTT 批量 IPC | 只有现场数百条/秒，或该路径占 profile 超过 3%，才考虑合批；顺序和消息量必须不变。 | | UHD 性能档、环境压缩 | GPU/填充倾向证据齐备后单独验收帧耗时、显存与画面；不降默认分辨率、阴影或环境材质质量。 | | Babylon 升级、WebGPU 快照、超大模块拆分 | 不混入 Electron 补丁。升级/快照分别在隔离实验验证，拆分按职责逐步保留契约..."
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
    "chunkId": "docs-project-optimization-plan-4",
    "sourceDoc": "docs/project-optimization-plan.md",
    "category": "model_optimization",
    "title": "项目专项优化方案与实施计划 · 三、 四大专项优化方案",
    "tags": [
      "project",
      "optimization",
      "plan",
      "项目专项优化",
      "方案与实施计",
      "四大专项优化",
      "方案"
    ],
    "content": "### 专项一：构建产物瘦身与按需加载（Bundle & Code Splitting） #### 1.1 消除 `@babylonjs/core` Barrel Import 与无效动态导入 - **改造内容**： - 将 `src/` 与 `electron/` 中的 110 处 `from '@babylonjs/core'` 替换为精确的 ESM 子模块路径导入（例如 `@babylonjs/core/scene.js`、`@babylonjs/core/Meshes/mesh.js`、`@babylonjs/core/Maths/math.vector.js`），纯类型导入统一改为 `import type { ... } from '@babylonjs/core'`。 - 修复构建日志中的 3 处 `[INEFFECTIVE_DYNAMIC_IMPORT]`： - `src/runtime/babylon/lightingGeometry.ts` 中对 `@babylonjs/core/index.js` 的动态导入改为具体子模块静态/动态一致导入； - `src/runtime/babylon/sceneSelectionHighlight.ts` 中对 `glowMapMerge..."
  },
  {
    "chunkId": "docs-project-optimization-plan-5",
    "sourceDoc": "docs/project-optimization-plan.md",
    "category": "model_optimization",
    "title": "项目专项优化方案与实施计划 · 四、 分阶段实施路线图与验收清单（Roadmap & Checklist）",
    "tags": [
      "project",
      "optimization",
      "plan",
      "项目专项优化",
      "方案与实施计",
      "分阶段实施路",
      "线图与验收清",
      "roadmap",
      "checklist",
      ".ts",
      ".js",
      "ids.js"
    ],
    "content": "### Phase 1 (P1)：工程卫生与构建体积速赢（预计低风险、最快见效） - [x] **P1.1** 删除 `src/` 下与 `.ts` 重名的残留 `.js` 文件（`ids.js`、`autoPatrol.js`、`imageAssets.js`），增加同名产物检查守卫。 - [x] **P1.2** 完成全仓 110 处 `@babylonjs/core` barrel import 向深层子路径导入的迁移，修复 3 处 `[INEFFECTIVE_DYNAMIC_IMPORT]`，并启用 ESLint `no-restricted-imports` 守卫。外置 namespace / 其它 API 保留惰性完整兼容，普通 glTF1 与 glTF2 全扩展能力保留。 - [x] **P1.3** 实现 `.model.ts` 导入/导出期 Node 预转译与独立 sidecar 缓存；renderer compiler 仅保留开发裸 TS、旧包及损坏缓存兼容兜底。`mqtt`、重型 Dialog 与精确 DXF parser 按需加载。旧发布包兼容属于本文硬性边界，因此不把兜底限制为开发态。 - [x] **P1 验收指标**（本地门禁与生产 Editor/Viewer 验证完..."
  },
  {
    "chunkId": "docs-project-optimization-plan-6",
    "sourceDoc": "docs/project-optimization-plan.md",
    "category": "model_optimization",
    "title": "项目专项优化方案与实施计划 · 五、 风险控制与执行准则",
    "tags": [
      "project",
      "optimization",
      "plan",
      "项目专项优化",
      "方案与实施计",
      "风险控制与执",
      "行准则",
      "summary.json"
    ],
    "content": "1. **工作区隔离与基线保护**：启动任一阶段前，先确认或归档当前工作树中未提交的改动；涉及多文件重构或构建配置调整时，按子阶段建立清晰的SHA基线与回退点。 2. **证据驱动与实机核对**：构建体积以 `npm run analyze` 生成的 `summary.json` 实际落盘字节为准；渲染帧率与画质以真实硬件 WebGL 2（Editor Electron 与独立 Viewer）同视角 A/B/B/A 采样和截图比对为准，不以 NullEngine 或关闭业务功能的数据充当正式收益。 3. **文档与任务记录同步**：每完成一个子阶段，按规范同步更新 `docs/task-log.md`、`docs/test-inventory.md` 及相关专题文档。"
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
    "chunkId": "docs-published-viewer-cache-4",
    "sourceDoc": "docs/published-viewer-cache.md",
    "category": "model_optimization",
    "title": "如现有配置尚未合并 Vary，按当前 add_header 继承规则同时保留缓存头 · 完成状态与容量",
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
      "partial"
    ],
    "content": "首帧完成后，以最多两个文件并行补齐清单。页面显示检查、缓存中的正常进度，成功提示短暂显示后自动收起；部分完成及失败不显示页面警告，由控制台 `[Viewer cache]` 记录原因、文件数和字节数，也可检查 `globalThis.__ZENDING_RELEASE_CACHE__`。只有所有必需文件持久保存、发布版本复核成功且完成记录提交后才标记完成。部分下载、存储失败、关闭页面或取消均不算完成，下次访问补齐缺项。HTTP 下 `partial` 可能仅表示启动文件无法使用 Service Worker；应分别检查原始资源的持久化和刷新下载情况，不能仅凭该状态判断模型没有缓存。 原始文件按 16 MiB 分块落盘，完成头最后提交。读取缺块或校验不符的文件时重新下载；大文件校验分块进行，并按时间预算让出渲染线程。原始文件独立于旧缓存 1 GiB / 4096 条 / 单条 512 MiB 的 LRU，不会被可重算解码数据逐项挤出。 可选完整缓存初始化（清单请求、响应体、存储与控制器接入）共有 15 秒预算；超时只取消缓存初始化并退回普通场景加载。 完整预缓存前尽量使用浏览器存储配额估算，统一核算 IndexedDB 与 CacheStorage，抵扣已有文件并为新增内容留 10% 元数据余量。缺..."
  },
  {
    "chunkId": "docs-published-viewer-cache-5",
    "sourceDoc": "docs/published-viewer-cache.md",
    "category": "model_optimization",
    "title": "如现有配置尚未合并 Vary，按当前 add_header 继承规则同时保留缓存头 · 解码与兼容",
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
      "cacherevision"
    ],
    "content": "Draco、Meshopt 的 CPU 几何数组和 KTX2 mipmap 转码数据继续复用原有缓存；键包含发布标识、部署地址、引擎/算法版本、压缩字节 SHA-256 和参数，KTX2 还包含 GPU 能力。HDR/EXR 沿用天空盒独立缓存。解码结果是可回收加速数据，不承诺永久保留。 普通图片解码、glTF 场景解析、脚本执行、GPU 上传、着色器准备和天空 ENV 的 GPU 上传仍会发生（天空盒不再有 HDR/EXR 解码与预过滤）。刷新需要重建 Babylon/WebGL 实例，本功能承诺同版复用静态文件，不承诺完全没有初始化耗时或实时网络请求。 没有完整缓存清单的发布包继续使用原有缓存路径。没有 `cacheRevision` 的旧配置在资源清单拥有完整 SHA-256 与大小时使用清单指纹缓存资产；场景与清单继续联网，非法旧清单降级正常加载。 IndexedDB 保留 10 秒打开超时、30 秒无请求进展超时、只读数据事务与批量 LRU 元信息更新。若 30 秒计时器因渲染长任务晚交付超过 1 秒，先给排队的 IndexedDB 事件一次 1 秒宽限；该宽限不会递归续期，仍无进展则中止。真实请求成功后才重新计算停滞周期，页面关闭仍即时取消。已完成事务的晚到事件不会被重复 abort。..."
  },
  {
    "chunkId": "docs-published-viewer-cache-6",
    "sourceDoc": "docs/published-viewer-cache.md",
    "category": "model_optimization",
    "title": "如现有配置尚未合并 Vary，按当前 add_header 继承规则同时保留缓存头 · DIST 预压缩与静态服务",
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
      ".br",
      ".gz"
    ],
    "content": "数字孪生 DIST 打包在原始文件和 `release-cache-manifest.json` 完整写入后，为清单中的 JS/MJS、CSS、JSON（包含场景与 GI 几何）、WASM、BIN 及 GLB 生成可选的 `.br`、`.gz` 传输侧车。原始文件逐字保留；原清单的 SHA-256、大小、`totalBytes`、存储归属及本次 `cacheRevision` 不受侧车影响，侧车本身不加入缓存清单。浏览器按原 URL 请求，HTTP 解压后的原始字节继续由现有缓存校验；无需更换资源 URL 或缓存键。 GLB 只保留体积小于原文件 90% 的表示（节省必须超过 10%），避免已压缩的 Draco/KTX2 载荷只带来少量收益却额外占用 ZIP/解压预算。GLB 的 URL 与 `model/gltf-binary` MIME 不变，不修改模型几何、精度、节点或层级；未生成侧车时沿用原文件。此项仍依赖静态服务的编码协商，不能将本地压缩字节收益直接解释为线上打开耗时下降。 控制入口 `runtime-config.json`、`release-cache-manifest.json` 和 `published-cache-worker.js` 不生成侧车。比原文件大的压缩结果、已存在同..."
  },
  {
    "chunkId": "docs-published-viewer-cache-7",
    "sourceDoc": "docs/published-viewer-cache.md",
    "category": "model_optimization",
    "title": "如现有配置尚未合并 Vary，按当前 add_header 继承规则同时保留缓存头 · 本地验证",
    "tags": [
      "published",
      "viewer",
      "cache",
      "如现有配置尚",
      "未合并",
      "vary",
      "按当前",
      "add_header",
      "继承规则同时"
    ],
    "content": "```powershell npm run typecheck npm run build:viewer npm run build:electron node --test tests/digitalTwin/deploymentReleaseCacheManifest.test.mjs tests/digitalTwin/publishedResponseCache.test.mjs node --experimental-strip-types --test --test-concurrency=1 tests/digitalTwin/publishedCacheSetup.test.ts tests/digitalTwin/publishedAssetCache.test.ts tests/digitalTwin/publishedCacheStore.test.ts tests/digitalTwin/publishedCacheVersion.test.ts tests/digitalTwin/publishedReleaseManifest.test.ts tests/digitalTwin/publishedReleasePrefetch.test.ts tests/digital..."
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
    "chunkId": "docs-rgv-motion-arrows-4",
    "sourceDoc": "docs/rgv-motion-arrows.md",
    "category": "effects_screens",
    "title": "RGV 运动箭头 · 动作与外观",
    "tags": [
      "rgv",
      "motion",
      "arrows",
      "运动箭头",
      "动作与外观",
      "movement_x"
    ],
    "content": "行走方向取 RGV 驱动本帧沿局部 Z 的连续位移，不直接读取 `movement_x`。首帧、滚筒起转时的瞬时补对齐、越界约束纠偏不播放行走箭头。这里的实际运动是三维运行时执行结果，不代表现场连续位置测量。 前后工位分别在原有交接仲裁成功时锁定方向：`command=1/3` 取货、`command=2` 放货，再结合接驳设备位于工位的哪一侧决定局部 X 正反方向。`movement_z=1/2` 只表示滚筒运行，不能直接映射成左右方向。货物已交给输送线后，只要同次输送仍有效，箭头继续显示；停转、故障、无效动作或任务切换清除对应运动方向。 正常停止时冻结流动相位并约 120 ms 淡出。设备故障、数据过期、绑定冲突、模型隐藏或本帧无有效驱动结果时立即隐藏。恢复数据后消费新的有效驱动帧。三路沿用同一设备身份，不新增 MQTT 订阅，不改变列绑定、目标列优先级、货物交接或任务仲裁。 支持十种内置箭头样式。从特效库拖入样式框只改变当前 RGV 样式，不创建独立特效实体，也不覆盖挂点与其它外观。可调整颜色、发光强度、透明度、尺寸、间距、流动速度和呼吸。前四种样式速度为视觉米/秒，六种输送箭头预设速度为视觉倍率，均不等于现场设备速度。速度为 0 只停止视觉流动；强度或透明度为 0 不绘制箭头。"
  },
  {
    "chunkId": "docs-rgv-motion-arrows-5",
    "sourceDoc": "docs/rgv-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "RGV 运动箭头 · 预览、保存与发布",
    "tags": [
      "rgv",
      "motion",
      "arrows",
      "运动箭头",
      "预览",
      "保存与发布",
      "telemetrybinding.rgvmotionarrows",
      "sceneruntime"
    ],
    "content": "每路的“正向”“反向”“停止”“结束预览”只控制箭头，不移动车体或货物。三路可同时预览，切换实体、场景、运行模式或关闭通道时清除预览。诊断与运动状态只在会话内存中保存。 持久配置位于 `telemetryBinding.rgvMotionArrows`，支持撤销重做、保存重开、复制后独立修改和 SOURCE/DIST。“恢复模型默认绑定”会清除该实例的箭头设置，可撤销。旧场景缺少配置、显式关闭或零值配置均保持对应语义。 编辑器运行预览与发布 Viewer 共用 `SceneRuntime`。已有部署需要使用包含该功能的新版编辑器重新构建 Viewer 并重新发布，仅保存本地场景不会升级旧发布包。"
  },
  {
    "chunkId": "docs-rgv-motion-arrows-6",
    "sourceDoc": "docs/rgv-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "RGV 运动箭头 · 验证入口",
    "tags": [
      "rgv",
      "motion",
      "arrows",
      "运动箭头",
      "验证入口"
    ],
    "content": "```powershell node scripts/telemetry-test.mjs rgvMotionState.test.ts rgvColumnHandoff.test.ts node --experimental-strip-types --test tests/telemetry/rgvMotionArrowsConfig.test.ts tests/telemetry/rgvMotionArrowSession.test.ts tests/editor/rgvMotionArrows.integration.test.mjs node --test tests/runtime/rgvMotionArrowRenderer.test.mjs tests/runtime/rgvMotionArrowSystem.test.mjs node scripts/smoke-rgv-motion-arrows.mjs npm run build node node_modules/electron/cli.js tests/digitalTwin/rgvMotionArrowPackages.integration.mjs node scripts/smoke-rgv-motion-arro..."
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
    "chunkId": "docs-rgv-telemetry-driver-design-4",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 4. 核心概念：列绑定（列号 → 场景实例）",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "核心概念",
      "列绑定",
      "列号",
      "场景实例",
      "telemetrybindingcomponent",
      "telemetrybinding",
      ".scene.json"
    ],
    "content": "### 4.1 数据模型 `TelemetryBindingComponent`（`telemetryBinding.ts:26-35`）追加可选字段： ```ts /** RGV 专用：列号(十进制字符串) → 场景实体 ID 列表；同列可绑多台 conveyor，交接对象按 task 订阅状态仲裁。仅 deviceType === 'rgv' 时有意义。 */ columnBindings?: Record<string, string[]>; ``` - 序列化：随 `telemetryBinding` 组件进入 `.scene.json` v3，无需迁移（可选字段；旧版单实体 string 值读取时归一为单元素数组）。 - 归一化：`normalizeTelemetryBindingComponent` 内处理——key 必须为正整数字符串、value 为非空实体 ID 数组（兼容单实体 string）、数组内去重、条目数受 `TELEMETRY_COLLECTION_MAX_ITEMS`(128) 限制；非法条目丢弃。 - 语义：列号是设备协议中的逻辑列（`front_y/back_y` 的值），实体是场景中代表该列接驳位（站台/接驳口/货架端头）的任意实体。货箱交接位 = 该实体的世界..."
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-5",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 5. 坐标系与投影规则",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "坐标系与投影",
      "规则",
      "rgv.model.ts",
      "axisworld",
      "forkoffset",
      "carlength"
    ],
    "content": "### 5.1 模型局部坐标约定（来自 `rgv.model.ts` 头部注释） GLB 源坐标厘米，`-90°X` 预旋转后： - 车长 / 轨道长 = **局部 Z**（轨道 min-Z 锚定） - 车宽 = **局部 X**（货箱移入移出方向） - 轨道高 = **局部 Y** ### 5.2 行走定位（列号 → 车体目标位置） ``` axisWorld = rgvRoot.getDirection(localZ) // 行走轴世界方向（单位向量） anchor = rgvRoot 当前基线世界位置 // 首次驱动帧捕获，同 stacker 基线机制 s_target = dot(columnPose.position - anchor, axisWorld) // 列实体在行走轴上的投影坐标 ``` 车体目标 = 保持垂直于轴的坐标不变，仅沿 `axisWorld` 移动到 `s_target - forkOffset`： - 单工位活动时，`forkOffset` = 活动工位中心相对 root 的局部 Z 偏移（由车体包围盒或 `carLength` 推算，前工位取 `+carLength/4`、后工位取 `-carLength/4` 量级，实现时按实测调整）。 - 前后叉列号同时有..."
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-6",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 6. 运行时状态机",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "运行时状态机",
      "types.ts",
      "specializedtelemetrysharedstate",
      "applytomodel",
      "columnbindings"
    ],
    "content": "### 6.1 运行态结构（`types.ts` 追加） ```ts export type RgvForkSide = 'front' | 'back'; export type RgvModelTelemetryState = { rootBasePosition: Vector3; // 行走基线锚点 travelAxisWorld: Vector3 | null; // 行走轴世界方向 travelOffset: number; // 当前沿轴偏移（米） travelTargetOffset: number | null; // 列信号给出的目标偏移 共享状态 `SpecializedTelemetrySharedState` 追加 `rgvCargoMeshes: Map<string, RgvCargoRuntimeEntry>`，key = `JSON.stringify([assetCode, side])`（同 stacker 键模式）。 ### 6.2 车体行走 每帧（`applyToModel`）： 1. 读 `front_y/back_y`，按 §5.2 的优先级规则选定权威列号。 2. 列号边沿（值变化且非 0）：查 `columnBindings` → `host.re..."
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-7",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 7. 模型包改动（`Assets/Models/RGV/`）",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "模型包改动",
      "assets",
      "models",
      "rgv.model.ts",
      "datadriven",
      "nodes"
    ],
    "content": "`rgv.model.ts` 的 `dataDriven` 是旧模式残留，不修补、直接按本设计重新生成（已落地）： ```ts export const dataDriven = { device: { devType: \"rgv\", // 原 \"shuttle\"，与新增驱动类型一致 defaultAssetCode: \"RGV01\", deviceIdField: \"e\", assetCodeField: \"assetCode\", interpolationMs: 200 - 轴向对齐模型约定：行走 = 局部 Z，升降 = 局部 Y。 - `nodes` 保持空数组：运动由专用驱动接管，motion 声明仅作 Inspector 只读摘要与能力识别数据源。 - 若后续要滚筒节点滚动动画，需在 GLB 节点（A3~A53 编号体系）中确认滚筒/链条节点名并补充 motion 声明；初版不做。"
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-8",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 8. 文件改动清单",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "文件改动清单",
      "telemetrybindingcomponent",
      "columnbindings",
      "rgvmodeltelemetrystate",
      "rgvcargoruntimeentry",
      "rgvcargomeshes",
      "resolvecolumntargetpose"
    ],
    "content": "| 文件 | 改动 | |---|---| | `src/editor/model/telemetryBinding.ts` | 类型表加 `'rgv'`；`TelemetryBindingComponent` 加 `columnBindings`；归一化处理 | | `src/runtime/babylon/telemetry/specializedTelemetryBinding.ts` | 联合类型加 `'rgv'` | | `src/runtime/babylon/telemetry/specialized/types.ts` | `RgvModelTelemetryState`/`RgvCargoRuntimeEntry`/常量；shared state 加 `rgvCargoMeshes`；host 加 `resolveColumnTargetPose` | | `src/runtime/babylon/telemetry/specialized/rgvDriver.ts` | **新增**：`RgvTelemetryDriver`（§5、§6） | | `src/runtime/babylon/telemetry/specialized/SpecializedTelemetryRun..."
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-9",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 9. 实施分期",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "实施分期",
      "distance_y",
      "movement_y"
    ],
    "content": "**MVP**：驱动注册与识别、列绑定数据模型 + Inspector、行走定位（投影 + 轨道约束）、双工位取/放货状态机（movement_z 驱动插值）、货箱生成器复用、模型包 devType/motion 修正。 **增强**：`distance_y` 激光编码校准、`movement_y` 顶升动画、光电信号（signalBits）参与交接时机、滚筒节点滚动动画、rgv 模拟器与演示场景。"
  },
  {
    "chunkId": "docs-rgv-telemetry-driver-design-10",
    "sourceDoc": "docs/rgv-telemetry-driver-design.md",
    "category": "twin_telemetry",
    "title": "RGV 遥测驱动设计 · 10. 待确认问题",
    "tags": [
      "rgv",
      "telemetry",
      "driver",
      "design",
      "遥测驱动设计",
      "10",
      "待确认问题",
      "front_y",
      "back_y",
      "deliverrgvcargotoconveyorcolumn",
      "acceptrgvcolumnplacedcargo"
    ],
    "content": "1. **工位布局假设**：假设前/后叉 = 车上前后两个载位、列间距 ≈ 工位间距，需用真实现场布局验证 `front_y` 与 `back_y` 的关系（恒等还是恒差 1）。 2. **列实体形态**：列绑定目标实体的形态（接驳站台模型？货架端头？空节点？）决定支撑位是否直接可用 root 位姿，可能需要 per-column 高度/侧向偏移扩展。 3. **放货后货箱归属**：已落地（2026-08）——列实体为 conveyor 时按 task 订阅仲裁交付（rgv → conveyor cargo 转交协议 = `deliverRgvCargoToConveyorColumn` + `acceptRgvColumnPlacedCargo`），无等待方销毁。"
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
    "chunkId": "docs-scene-capacity-performance-4",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "parametric",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 静态同源模型共享",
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
      "sceneruntime",
      "scriptassets",
      "parameterconfig"
    ],
    "content": "`SceneRuntime` 会为每个模型资产计算实例化策略： - `shared-instance / shelf-resource`：Shelf 保留既有脚本化共享路径。 - `shared-instance / plain-static-model`：普通模型没有 `scriptAssets`、`parameterConfig`、`parameterScriptMetadata` 和 `animationScriptMetadata` 时进入静态共享路径。 - `owned-container`：带脚本、参数配置或脚本元数据的普通模型继续独占容器。 共享模型只复用源几何、材质和纹理；每个实体仍拥有独立的 `root`、`contentRoot`、实例节点、动画组、Transform、metadata、拾取、显隐、锁定和释放句柄。删除一个实体不会影响其它实例，最后一个引用归还后才释放源容器。 动态模型默认独占是有意的安全边界。例如 Stacker `appearanceColor` 会克隆并修改实例材质，YZJ/Stacker 参数脚本会修改顶点或生成额外 Mesh，强制共享可能造成实例串色或几何互相污染。"
  },
  {
    "chunkId": "docs-scene-capacity-performance-5",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "model_optimization",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 动态货物模板启动预取",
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
      "sharedmodelassetcache",
      "runtime.loading.cargopreload"
    ],
    "content": "场景同步时扫描模型生成器的默认目标及全部规则目标，在准备阶段通过现有 `SharedModelAssetCache` 与资产加载调度器预取、解码模型。组合目标按固定 revision 读取定义并预取可渲染成员，内置 Mesh 不需要资源预取。Editor 与 Viewer 的首帧就绪门控等待当前有效预取结算，编辑器准备状态会显示货物模板预解码进度。 预取只持有模板引用，不实例化货物、不创建工作容器、不提前执行参数脚本或动画。首次生成仍沿用原来的共享实例或独占容器准入；组合阵列源也从同一模板缓存克隆独占 Geometry。原材质、纹理、参数、动作、交接、拾取及遥测频率保持。 模板引用随生成器配置换代、删除和场景释放归还，同资源修订仍共享一次解析。有效配置持有的模板属于活动引用；归还后继续使用原空闲数量与内存预算淘汰。预取失败会记录日志与 `runtime.loading.cargoPreload.failedCount`，但不提前污染实际生成的失败缓存；真正生成时继续使用既有重试、默认目标或 Box 回退。进入/退出预览会重试失败预取，成功引用保持。 性能报告通过 `runtime.loading.cargoPreload` 区分进行中、已驻留引用与失败作业。首次生成验收应比较准备结束后的 `ass..."
  },
  {
    "chunkId": "docs-scene-capacity-performance-6",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "model_optimization",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 模型阵列：独立实体与矩阵批次",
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
      "scenedocument",
      "modelasset.assetcode",
      "modelasset.parametervalues"
    ],
    "content": "模型阵列同时保留编辑语义和渲染性能： - 阵列数量为 N 时，`SceneDocument` 和 Hierarchy 中真实增加 N 个模型实体；每个实体有独立 ID、名称、`modelAsset.assetCode`、Transform、显隐、锁定、删除和选择状态。 - 阵列实体通过 `modelArrayInstance.sourceEntityId` 直接引用一个源模型；默认相同参数的 N 个实体只复用源模型，不会逐实体加载模型、创建完整节点树或启动脚本运行时。 - 每个阵列实体自己的 `modelAsset.parameterValues` 都参与渲染分组。与源模型参数不同的组合会创建一个 `layerMask=0` 的隐藏脚本宿主，完整执行声明式参数绑定和外置参数脚本；相同参数组合只共享一个宿主，连续调参且组成员不变时复用已有宿主。宿主本身不参与显示或拾取，该组全部逻辑模型仍由 thinInstance 渲染。 - 每个参数组合的每个可渲染 Mesh 只创建一个批次 Mesh。全部逻辑实体 Transform 先组合为连续 `Float32Array`，再通过一次 `thinInstanceSetBuffer(\"matrix\", ...)` 注册或通过 `thinInstanceBuff..."
  },
  {
    "chunkId": "docs-scene-capacity-performance-7",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "parametric",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 场景打开、保存与发布：自动 thinInstance 合批",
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
      "scenedocument",
      "modelasset.assetcode",
      "parametervalues"
    ],
    "content": "Scene View 使用同一份安全分组规则构造不修改输入 `SceneDocument` 的实体覆盖；`serializeScene()` 再把该覆盖写入独立持久化快照。编辑器 Store、参数化脚本和动画资源不会被合批过程改写： - 相同结构模板忽略实例级 `modelAsset.assetCode` 与 `parameterValues` 后分组；每组只保留一个稳定真实源，其余实体通过 `modelArrayInstance` 直接引用该源。不同参数值仍由运行时参数变体宿主执行完整绑定/脚本并生成各自原 Geometry，不会错误共用已变形几何。 - 同一结构模板若已经存在多个持久化阵列源，派生覆盖和序列化快照会选择一个稳定可见源，并把其它源及其既有实例归一为直接引用；不得产生悬空、自引用或链式 `modelArrayInstance`。仍含旧 `modelArray.items` 的兼容源不会被降级，避免尚未迁移的内存场景丢失隐藏阵列项。 - `meta.json.dataDriven` 只有不包含自有 `motion` 键时才允许合批；判断只看键是否存在，值为 `null` 或空对象也继续走逐实体路径。无外置脚本模型在满足该前提时默认允许合批；带脚本模型还必须是经过行为核对的 `box...."
  },
  {
    "chunkId": "docs-scene-capacity-performance-8",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "model_optimization",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 2026-07-24 5k+ 模型性能报告定位",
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
    "content": "指定性能报告运行在 RTX 5070 Laptop GPU、WebGL 2、ANGLE D3D11on12 硬件后端。60 个样本的平均 FPS 为 8.43、最低 3.02；GPU frame 中位数约 2.68 ms，而 CPU frame 中位数约 99.88 ms，最大 Draw Call 13,919、最大 active mesh 17,602、最大总 Mesh 32,703，60 秒内 Long Task 累计 47,164 ms。由此可确认本次卡顿不是“GPU 没有完全启用”，而是主线程 Mesh 遍历、脚本模型源和 Draw Call 提交过多；继续添加 GPU 启动参数不会消除该瓶颈。 对报告对应的 113,110,088 字节场景执行当前编辑态计划：8,410 个实体中有 8,346 个模型实体，原始结构包含 1,966 个真实模型源和 6,380 个已有阵列实例；优化后只保留 18 个真实模型源，其余 8,328 个模型实体走矩阵实例，共减少 1,948 个逐源脚本/模型运行时。冷态计划计算约 475 ms，形成 8 个模板组；其中 YZJ 源减少 1,323 个、链条机减少 516 个、HCTS 减少 100 个。该结果验证了结构性降载，但不冒充最终 Electron FP..."
  },
  {
    "chunkId": "docs-scene-capacity-performance-9",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "model_optimization",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 2026-07-24/25 10k Electron 与真实重导入验收",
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
      "arrowleft"
    ],
    "content": "此前约 28–29 FPS 的数据来自局部相机视锥：10,000 个模型实体中，当时实际提交的是 52,331 / 612,400 个 thinInstance，因此不能作为“全模型入镜并旋转”的 FPS 结论。`smoke:reimport-performance` 会选择包含全部 10,000 个模型的临时文件夹，走正式 `F` 聚焦路径，把相机调整到约 `beta=1.03 rad` 的斜俯视角，再通过 `ArrowLeft` 持续环绕。旋转采样中的每一帧都要求： - `geometryReadyEntityCount=10,000/10,000`，没有 missing/not-ready 模型； - `modelArrayBatchEntityCount=10,000`，`modelArrayDetailedEntityCount=10,000`； - `modelArrayScreenSpaceProxyBatchCount=0`、`modelArraySolidProxyEntityCount=0`、`modelArrayFrameProxyEntityCount=0`、`modelArrayProxyEntityCount=0`； - Active Mesh 和物理 thinInst..."
  },
  {
    "chunkId": "docs-scene-capacity-performance-10",
    "sourceDoc": "docs/scene-capacity-performance.md",
    "category": "model_optimization",
    "title": "P2 档位 B（显式 opt-in，零外部依赖）：内置 Draco WASM 编码 + 产品解码器精度回验 · 增量场景同步",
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
      "syncentity",
      "selectedentityid",
      "document.entityids"
    ],
    "content": "实体表或顺序变化时，`SceneRuntime.sync()` 仍会完整计算实体存在性和父级显隐/锁定状态，但只有新增、删除、实体对象发生变化或运行时对象缺失的实体才执行完整 `syncEntity`。 纯 `selectedEntityId` 变化不会再进入完整 `sync()`，而是调用 `SceneRuntime.syncSelection()`： - 普通单选只访问旧目标和新目标，不迭代 `document.entityIds`； - 文件夹选中按实际子实体数量处理，复杂度为 `O(selected)`； - 基础 Mesh、locator、CAD、模型、模型生成器、POI 和灯光只刷新选区相关表现； - Gizmo attachment 与 Inspector 模型尺寸仍在同一选择 effect 中更新。 共享模型与模型阵列的 SelectionOutline 只从当前选区推导，不再扫描全部模型批次、展开全部可见 ID 或拼接全场景 signature。`EntityArrayThinInstanceBatch` 在矩阵提交时建立逻辑实体到连续实例区间的索引；切换单选时只清零旧区间并写入新区间，复用既有 `Float32Array`，不会扫描整个 thinInstance 缓冲。模型加载..."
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
    "chunkId": "docs-scene-performance-optimization-analysis-4",
    "sourceDoc": "docs/scene-performance-optimization-analysis.md",
    "category": "model_optimization",
    "title": "Scene View 场景卡顿深度归因与根治性优化建议方案 · 3. 现场卡顿的四大致命瓶颈剖析",
    "tags": [
      "scene",
      "performance",
      "optimization",
      "analysis",
      "view",
      "场景卡顿深度",
      "归因与根治性",
      "优化建议方案",
      "现场卡顿的四",
      "runtime.loading.active",
      "runtime.loading.slowestassets",
      "assetreaddecode"
    ],
    "content": "### 瓶颈一：动态资产 `展会货箱.glb` 未做预热，解码耗时 6 秒直接打崩帧率 - **现场实测数据**： - 采样 0 ~ 26（前 48 秒）：画面稳定在 **61.8 FPS**，Long Task 为 0； - 采样 27 ~ 28：开始触发动态加载，`runtime.loading.active` 记录： `{\"stage\":\"assetReadDecode\", \"fileName\":\"展会货箱.glb\", \"elapsedMs\": 493.3}`； - 在 `runtime.loading.slowestAssets` 中： `\"展会货箱.glb\"` 的 `assetReadDecode` 单阶段耗时高达 **6,032.7 ms（6秒多）**； - 帧率随即由 44.7 骤跌至 17.0、8.5、4.0、3.2 FPS。 - **原因机理**： 业务/仿真运行到第 28 秒开始产生货物时，系统才在主线程动态拉取和解码 `展会货箱.glb`。GLB 反序列化、网格实例化未经时间分片，直接导致主线程产生长达 6 秒的完全冻结。 ### 瓶颈二：货物生成后缺乏“对象池（Object Pool）”，持续克隆诱发高频长任务 - **现场实测数据**： 从采样点 38 到 59，`mod..."
  },
  {
    "chunkId": "docs-scene-performance-optimization-analysis-5",
    "sourceDoc": "docs/scene-performance-optimization-analysis.md",
    "category": "parametric",
    "title": "Scene View 场景卡顿深度归因与根治性优化建议方案 · 4. 根治性优化实施路线图（建议行动清单）",
    "tags": [
      "scene",
      "performance",
      "optimization",
      "analysis",
      "view",
      "场景卡顿深度",
      "归因与根治性",
      "优化建议方案",
      "根治性优化实",
      "modelgenerator",
      "devicespawner",
      "loadmodelruntimeassets"
    ],
    "content": "### 第一阶段：P0 级攻坚（立竿见影，破除 2 FPS 锁死） #### 1. 动态货物资产“启动预加载与预解码”（Preload & Pre-decode） - **具体做法**： 1. 在场景就绪（`SceneRuntime.sync()` 完成）或进场准备阶段，预先扫描场景内所有产生器（`modelGenerator` / `deviceSpawner`）可能用到的货物资产（如 `展会货箱.glb`）； 2. 提前通过 `loadModelRuntimeAssets` 完成 GLB 读取与反序列化，将模板网格和材质缓存进 `sharedModelAssetCache`，并执行隐藏的预编译（Pre-warm）； 3. **验收标准**：运行时仿真/产线首次吐出货物时，`assetReadDecode` 耗时从 **6032 ms 降为 0 ms**，消除帧率断崖下跌。 #### 2. 动态货物“对象池（Object Pool）”与 ThinInstance 复用 - **具体做法**： 1. 废弃“产生一个货箱就 `modelClone` 一次、销毁就 `dispose` 一次”的旧模式； 2. 预先分配固定容量（例如 30~50 个）的货箱实例池或静态 ThinInstance 矩阵槽位..."
  },
  {
    "chunkId": "docs-scene-performance-optimization-analysis-6",
    "sourceDoc": "docs/scene-performance-optimization-analysis.md",
    "category": "model_optimization",
    "title": "Scene View 场景卡顿深度归因与根治性优化建议方案 · 5. 预期量化成效对比",
    "tags": [
      "scene",
      "performance",
      "optimization",
      "analysis",
      "view",
      "场景卡顿深度",
      "归因与根治性",
      "优化建议方案",
      "预期量化成效"
    ],
    "content": "| 核心指标 | 当前实测现状 | 实施当前优化后（预期） | 实施本建议 P0+P1 后（预期） | 实施全部 P0+P1+P2 后（终极目标） | | :--- | :--- | :--- | :--- | :--- | | **最低 FPS** | **2.08 FPS** | ~ 2.5 FPS（微幅提升） | **≥ 35 FPS** | **≥ 60 FPS (满帧稳定)** | | **P95 帧时间** | **452.9 ms** | ~ 420 ms | **≤ 28 ms** | **≤ 16.6 ms** | | **货箱生成停顿** | **6,032 ms** | 6,032 ms（未变） | **0 ms（无感）** | **0 ms（无感）** | | **Long Task 时长** | **37,922 ms** | ~ 35,000 ms | **≤ 1,000 ms** | **接近 0 ms** | | **全场 Draw Calls** | **3,101** | 3,101 | 3,101 | **≤ 300** | | **全场顶点数** | **5,157 万** | 5,157 万 | 5,157 万 | **≤ 300 万** | --- *报..."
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
    "chunkId": "docs-scene-themes-4",
    "sourceDoc": "docs/scene-themes.md",
    "category": "scene_architecture",
    "title": "场景主题 · 验证",
    "tags": [
      "scene",
      "themes",
      "场景主题",
      "验证"
    ],
    "content": "```powershell npm run test:scene-theme npm run typecheck npm run smoke:scene-theme npm run build node_modules/.bin/electron.cmd tests/digitalTwin/sceneThemePackages.integration.mjs node scripts/smoke-scene-theme-viewer.mjs node scripts/smoke-scene-theme-skybox.mjs 可选使用已有本地模型生成五套主题的编辑器和预览截图：`node scripts/smoke-scene-theme-presets.mjs --model \"C:/path/to/factory.glb\"`。脚本只读取模型，采用固定的包围盒适配相机，不保存或发布真实项目；结果位于 `output/playwright/scene-theme/real-factory`。 浏览器验收使用本地 PBR 厂房夹具、真实主题卡片和场景属性，通过隐藏环境前后的差分像素区分模型与背景，结果保存到 `output/playwright/scene-theme`；双包测试结果保存到 `outp..."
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
    "chunkId": "docs-scene-web-export-4",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "scene_architecture",
    "title": "场景 Web 部署导出 · runtime-config.json",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "runtime",
      "config",
      "json",
      "index.html",
      "viewer.showstatusoverlay",
      "startautopatrol",
      "startmanualroam"
    ],
    "content": "```json { \"version\": 1, \"page\": { \"title\": \"场景名称\", \"loadingText\": \"场景加载中...\", \"backgroundColor\": \"#141414\" }, 页面刷新时会重新读取该文件，不需要重新打包。相对路径按 `index.html` 所在地址解析；也可改为允许跨域访问的 HTTP/HTTPS 地址。 普通 Web 部署由 `viewer.showStatusOverlay` 决定运行状态层的初始可见性，并继续按场景内容显示自动巡检面板及手动漫游面板。数字孪生发布包（`version: 2`）在场景就绪后固定默认隐藏运行状态层、自动巡检浮窗和手动漫游浮窗；两个运行浮窗只能由大屏组件对应按钮发送的 `startAutoPatrol` / `startManualRoam` 命令打开，并保持互斥显示。同时按下鼠标左键和右键仅切换运行状态层。场景就绪后的运行状态层以 1 秒间隔显示 Babylon 实时 FPS；加载和启动阻断不受隐藏状态影响。数字孪生的运行异常会自动显示，但可以用组合键关闭当前提示；异常内容变化或恢复后再次出现时会重新显示。 数字孪生 Viewer 在读取并验证项目运行配置后建立大屏握手，再准备发布缓存；跨源嵌入仍需在项..."
  },
  {
    "chunkId": "docs-scene-web-export-5",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "cad_units",
    "title": "场景 Web 部署导出 · 部署方式",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "部署方式",
      "index.html"
    ],
    "content": "必须通过 HTTP/HTTPS 访问，不支持直接双击 `index.html`。可将整个目录作为静态站点根目录部署到： - Nginx； - IIS； - Apache； - 对象存储静态网站； - 其他支持正确 JavaScript、Worker、JSON、GLB/GLTF 和 DXF 响应的静态文件服务。 示例： ```powershell npx vite preview --host 127.0.0.1 ``` 生产环境应由正式 Web 服务器提供 HTTPS。若 MQTT 页面使用 HTTPS，Broker 通常也应提供 `wss://`，否则浏览器会阻止混合内容连接。"
  },
  {
    "chunkId": "docs-scene-web-export-6",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "model_optimization",
    "title": "场景 Web 部署导出 · 浏览器 GPU 要求与排查",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "浏览器",
      "gpu",
      "要求与排查",
      "high-performance",
      "runrenderloop"
    ],
    "content": "- Viewer 创建 WebGL 时请求 `high-performance` GPU，并设置 `failIfMajorPerformanceCaveat=true`，避免浏览器在存在重大性能降级时继续返回软件实现。 - Viewer 会读取实际 WebGL renderer，并拒绝 SwiftShader、WARP、llvmpipe、lavapipe、softpipe 和 Microsoft Basic Render Driver；同时显式保持 `desynchronized=false`，继续通过 Babylon `runRenderLoop` 使用浏览器显示帧节拍。 - 如果页面提示“硬件加速 WebGL 创建失败”，请在 Chrome/Edge 的系统设置中启用硬件加速后完全重启浏览器，更新显卡驱动，并确认系统图形策略允许该浏览器使用高性能 GPU。可通过 `chrome://gpu` 或 `edge://gpu` 检查 WebGL 与 GPU compositing 状态。 - 网页无法绕过浏览器 GPU 黑名单、远程桌面限制或企业策略强制启用显卡；这些环境下 Viewer 会明确阻断，而不是回退到容易卡顿的 CPU 软件 renderer。 - 启动成功时浏览器控制台会输出 `[Ba..."
  },
  {
    "chunkId": "docs-scene-web-export-7",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "scene_architecture",
    "title": "场景 Web 部署导出 · 模型脚本与 CSP",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "模型脚本与",
      "csp",
      ".ts",
      ".d.ts",
      "unsafe-eval"
    ],
    "content": "外置 TypeScript 模型脚本（`*.model.ts`、meta 显式引用或数据中台登记的其它可执行 `.ts`，不含 `.d.ts`）使用当前项目的可信脚本运行机制：浏览器加载脚本文本、使用打包进 Viewer 的 TypeScript 编译器转译，并通过 `new Function` 执行。 如果部署服务器设置 Content-Security-Policy，需要允许该链路使用的 `unsafe-eval`。如果安全策略不允许 `unsafe-eval`，带外置脚本的模型无法正常工作；不带外置脚本的普通静态模型不受此限制。 只应部署来自可信项目和可信模型包的导出结果。"
  },
  {
    "chunkId": "docs-scene-web-export-8",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "cad_units",
    "title": "场景 Web 部署导出 · 性能和失败恢复",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "性能和失败恢",
      "sharedresources",
      "packagepath",
      ".env",
      "node_modules"
    ],
    "content": "- 资产采用流式复制和 SHA-256 计算，不会把完整 GLB、DXF 或 ZIP 一次性读入内存。 - 同时复制的文件数量固定受限，避免大模型包导致内存或磁盘请求峰值。 - 导出服务只读取当前项目索引或本次会话中通过文件/目录选择明确授权的资源；场景 JSON 不能借由绝对路径扩大主进程文件读取范围。 - 从本地场景发布时，Viewer 复用 SOURCE 快照确定的工程目录、共享资源目录和图片引用到文件的映射，不再按当前全局资源库或更新后的图片索引重新查找。后台图片同步只更新 `SharedResources`，不切换当前工程；尚未迁移的工作区图片缓存仍可作为回退。SOURCE/Viewer 的文件大小与 SHA-256 一致性校验保持启用。 - 已登记模型和环境仍按完整 `packagePath` 复制；天空盒只复制场景明确引用的 ENV（SOURCE 另含对应 HDR/EXR 原图）。完整模型/环境包若含 `.env`、私钥、证书密钥包或版本控制目录等高置信度敏感内容，导出会阻断并要求先清理。 - 设计源文件、备份、日志、归档或 `node_modules` 等可能非运行时内容不会被静默删除，而是按完整包规则保留并产生聚合警告，部署前应确认公开范围和体积。 - 导出先写入目标父目录中的 ..."
  },
  {
    "chunkId": "docs-scene-web-export-9",
    "sourceDoc": "docs/scene-web-export.md",
    "category": "cad_units",
    "title": "场景 Web 部署导出 · 人工验收建议",
    "tags": [
      "scene",
      "web",
      "export",
      "场景",
      "部署导出",
      "人工验收建议",
      "runtime-config.json"
    ],
    "content": "项目按要求不新增自动化导出测试。发布前建议人工检查： - 含普通模型、环境、天空盒、DXF、模型生成器、脚本和贴图的综合场景能够加载。 - 修改 `runtime-config.json` 后，刷新页面即可更新标题和 MQTT 配置。 - 在浏览器控制台确认 Viewer 输出真实 GPU renderer；关闭浏览器硬件加速后，页面应显示硬件 WebGL 阻断提示，而不是继续使用软件 renderer。 - 导出目录和 ZIP 解压后的文件结构一致。 - 导出内容中不存在 `C:\\`、`F:\\`、用户名目录或原始本机资产 URL。 - 缺失资源、取消导出和磁盘写入失败不会留下正式半成品。"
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
    "chunkId": "docs-shelf-builtin-slot-locator-binding-4",
    "sourceDoc": "docs/shelf-builtin-slot-locator-binding.md",
    "category": "twin_telemetry",
    "title": "货架内置货格（虚拟定位线框绑定）实施方案 · 实现步骤",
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
      "实现步骤",
      "builtinslotbindingconfig",
      "builtinslotbinding"
    ],
    "content": "### 1. 声明类型与流入实体数据 - `src/editor/model/builtInSlotBinding.ts`（新建）：`BuiltInSlotBindingConfig` 类型 + normalize/校验 - `electron/ipc/modelPackageScanner.ts`：仿 `extractDataDrivenConfigFromMetadata` 新增 `builtInSlotBinding` 提取 - `src/editor/assets/AssetDatabase.ts` / `components.ts` ModelAssetTemplate：`+builtInSlotBindingConfig?`；实体 modelAsset 组件同步带该字段（照 dataDrivenConfig 链路） - `LocatorComponent` 新增 `builtInBinding?: { hostEntityId: string; originOffset: Vector3Data }`（实体级绑定标记 + 用户微调；parentId 仍只用于文件夹分组，货格与宿主同级显示在 Hierarchy） - 场景序列化 version 3 不变（均可选字段） - `Assets..."
  },
  {
    "chunkId": "docs-shelf-builtin-slot-locator-binding-5",
    "sourceDoc": "docs/shelf-builtin-slot-locator-binding.md",
    "category": "twin_telemetry",
    "title": "货架内置货格（虚拟定位线框绑定）实施方案 · 涉及文件",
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
      "涉及文件"
    ],
    "content": "| 文件 | 改动 | |---|---| | `src/editor/model/builtInSlotBinding.ts` | 新建：声明类型 + normalize + 派生纯函数 | | `src/editor/model/components.ts` | +LocatorBuiltInBinding；ModelAssetTemplate/组件 +builtInSlotBindingConfig | | `electron/ipc/modelPackageScanner.ts` | 提取 meta.json builtInSlotBinding | | `src/editor/assets/AssetDatabase.ts` | 声明流入资产模板 | | `Assets/Models/Shelf/shelf.model.ts` | +enableBuiltInSlots 参数、+导出 builtInSlotBinding、+builtInSlotLayout metadata | | `Assets/Models/Shelf/meta.json` | +enableBuiltInSlots schema、+builtInSlotBinding | | `scripts/sync-mode..."
  },
  {
    "chunkId": "docs-shelf-builtin-slot-locator-binding-6",
    "sourceDoc": "docs/shelf-builtin-slot-locator-binding.md",
    "category": "parametric",
    "title": "货架内置货格（虚拟定位线框绑定）实施方案 · 验证",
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
      "验证"
    ],
    "content": "1. `npm run typecheck` 2. `node scripts/sync-model-parameters-from-scripts.mjs --write` 验证 .model.ts → meta.json 声明同步 3. `npm run dev:electron` 端到端： - 拖入货架 → 勾选「启用内置货格」→ 货格出现，第一列中心对齐、底面贴第一层放货面（支撑脚上方） - 改 columnCount/cellWidth/cellHeight/supportLegHeight → 货格实时跟随（含拖动 preview） - 拖动/旋转货架 → 货格跟随；点击货格 → 选中货架 - Hierarchy 选中货格 → 可改 assetId/关联设备/排号/originOffset；Transform 与维度禁用 - 取消勾选 → 货格直接删除（随参数更新同一命令，undo 一并恢复） - 删除货架 → 货格一并删除；undo 恢复两者 - 阵列开着内置货格的货架 → 每个副本各生成一个绑定货格，位置对齐副本第一列 - 复制开着内置货格的货架 → 副本原点仍在第一列中部（不归一到整排中点） - 保存场景重开 → 绑定正常；`npm run demo:stacker:scene`..."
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
    "chunkId": "docs-shelf-parameter-visual-validation-4",
    "sourceDoc": "docs/shelf-parameter-visual-validation.md",
    "category": "parametric",
    "title": "Shelf 参数语义与视觉校验 · 高度参数契约",
    "tags": [
      "shelf",
      "parameter",
      "visual",
      "validation",
      "参数语义与视",
      "觉校验",
      "高度参数契约",
      "cellheight",
      "4.525m",
      "supportlegheight",
      "0.904m",
      "8.146m"
    ],
    "content": "- `cellHeight`：显示名为“货架高度”，保留旧参数键和默认值 `4.525m`，避免旧场景参数丢失。 - `supportLegHeight`：显示名为“底部支架腿高度”，默认值 `0.904m`，范围 `0.4m ~ 5m`。 - 兼容层跨度： ```text layerSpan = max(0.001, cellHeight - 0.904) ``` - 整架高度： ```text totalHeight = supportLegHeight + layerSpan * layerCount ``` 因此默认一层仍为 `4.525m`；默认两层为 `8.146m`；默认三层为 `11.767m`。底腿升高或降低时，贴地深向支撑和底脚保持原位，下方黄色横梁移动到目标高度，三角支架以模型底部为锚点缩放，立柱和上方框架同步适配。"
  },
  {
    "chunkId": "docs-shelf-parameter-visual-validation-5",
    "sourceDoc": "docs/shelf-parameter-visual-validation.md",
    "category": "parametric",
    "title": "Shelf 参数语义与视觉校验 · 层复制契约",
    "tags": [
      "shelf",
      "parameter",
      "visual",
      "validation",
      "参数语义与视",
      "觉校验",
      "层复制契约",
      "deepslotlift"
    ],
    "content": "单列、单深位下的结构数量： ```text 贴地深向支撑 = 2 下方黄色横梁 = 2 上方黄色框架 = 4 * layerCount 两侧三角支架 = 2 * layerCount 立柱 = 4 底脚 = 4 ``` `layerCount > 1` 时禁止复制贴地深向支撑、下方黄色横梁、立柱和底脚。列复制仍共享起始侧支撑；双深复制仍使用 `cellDepth + deepSlotGap`，并只对第二深位应用 `deepSlotLift`。"
  },
  {
    "chunkId": "docs-shelf-parameter-visual-validation-6",
    "sourceDoc": "docs/shelf-parameter-visual-validation.md",
    "category": "parametric",
    "title": "Shelf 参数语义与视觉校验 · 视觉校验入口",
    "tags": [
      "shelf",
      "parameter",
      "visual",
      "validation",
      "参数语义与视",
      "觉校验",
      "视觉校验入口"
    ],
    "content": "- 底腿与层结构专项：`output/playwright/shelf-height-visual-check.html` - 全参数矩阵：`output/playwright/shelf-visual-check.html` - 20 层 × 100 列高密度截图模式：`output/playwright/shelf-visual-check.html?dense=1` - 底腿/层结构截图：`output/playwright/shelf-support-leg-layer-visual.png` - 全参数矩阵截图：`output/playwright/shelf-parameter-matrix-visual.png` 专项页会对底部件数量、上方框架数量、三角支架数量、下横梁中心高度和整架高度执行断言；全参数页覆盖默认值、宽度、深度、立柱宽度、货架高度、列数、层数、双深间隔、深位提升、旋转组合和 20x100 高密度模式。页面会自动按整体包围盒取景，并在左上角显示 effective layers/columns、node/mesh、dense batch、thin instance 和 FPS 采样。"
  },
  {
    "chunkId": "docs-shelf-parameter-visual-validation-7",
    "sourceDoc": "docs/shelf-parameter-visual-validation.md",
    "category": "parametric",
    "title": "Shelf 参数语义与视觉校验 · 本轮视觉结果",
    "tags": [
      "shelf",
      "parameter",
      "visual",
      "validation",
      "参数语义与视",
      "觉校验",
      "本轮视觉结果",
      "0.904m",
      "4.525m",
      "0.45m",
      "4.071m"
    ],
    "content": "| 场景 | 结果 | | --- | --- | | 默认底腿 `0.904m` / 1 层 | 下横梁中心 `0.904m`，上方框架 4，三角支架 2，总高 `4.525m` | | 低底腿 `0.45m` / 1 层 | 下横梁中心 `0.45m`，总高 `4.071m` | | 高底腿 `1.40m` / 1 层 | 下横梁中心 `1.40m`，总高 `5.021m` | | 默认底腿 / 2 层 | 底部件仍为 2/2，上方框架 8，三角支架 4，总高 `8.146m` | | 默认底腿 / 3 层 | 底部件仍为 2/2，上方框架 12，三角支架 6，总高 `11.767m` | | `cellWidth=1.25` | 宽度变为 `1.25m` | | `cellDepth=1.8` | 深度变为 `1.8m` | | `cellHeight=6.8` | 单层总高变为 `6.8m` | | `columnCount=4` | 连续 4 列，总宽约 `2.728m` | | 双深间隔 `0.4m` | 总深约 `2.766m` | | 双深提升 `0.35m` | 第二深位抬升，整体高度约 `4.875m` | | 目标场景：`layerCount=20` / `columnCou..."
  },
  {
    "chunkId": "docs-shelf-parameter-visual-validation-8",
    "sourceDoc": "docs/shelf-parameter-visual-validation.md",
    "category": "parametric",
    "title": "Shelf 参数语义与视觉校验 · 同步要求",
    "tags": [
      "shelf",
      "parameter",
      "visual",
      "validation",
      "参数语义与视",
      "觉校验",
      "同步要求",
      "shelf.glb",
      "shelf.model.ts",
      "meta.json"
    ],
    "content": "以下脚本和元数据必须字节一致： - `F:\\3d-models\\models\\Shelf\\shelf.model.ts` - `F:\\3d-models\\models\\Assets\\Models\\Shelf\\shelf.model.ts` - `output/playwright/shelf-assets/shelf.model.ts` - `output/playwright/shelf-assets/shelf.model.txt` 以及： - `F:\\3d-models\\models\\Shelf\\meta.json` - `F:\\3d-models\\models\\Assets\\Models\\Shelf\\meta.json` - `output/playwright/shelf-assets/meta.json` `Shelf.glb` 不允许修改；源包、资产副本和视觉夹具的 GLB 哈希必须一致。本轮已同步 `F:\\3d-models\\models\\Shelf`、`F:\\3d-models\\models\\Assets\\Models\\Shelf` 与 `output/playwright/shelf-assets` 的 `shelf.model.ts` / `meta.json`，并同步 `o..."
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
    "chunkId": "docs-shelf-shared-instancing-4",
    "sourceDoc": "docs/shelf-shared-instancing.md",
    "category": "model_optimization",
    "title": "Shelf 与静态模型共享实例渲染 · 选择显示",
    "tags": [
      "shelf",
      "shared",
      "instancing",
      "与静态模型共",
      "享实例渲染",
      "选择显示",
      "selectionoutlinelayer",
      "instancedmesh",
      "uniqueid",
      "instancedbuffers",
      "sourcemesh.instances",
      "instanceselectionid"
    ],
    "content": "独占容器模型、Shelf、普通静态共享模型与矩阵阵列统一使用单个共享 `SelectionOutlineLayer`。普通 Mesh 按模型分组描边，`InstancedMesh` 与 thin instance 通过实例选择 ID 区分同源实体，避免选中一个实体时其它同源模型同时高亮。 选择描边按当前选中 Mesh 的 `uniqueId` 生成签名；实体仅移动但选择和 Mesh 拓扑未变化时，不重复重建实例选择缓冲。签名变化时仍执行 `clearSelection()` 后重新 `addSelection()`，避免描边层累积已释放 Mesh 引用。由于 Babylon 清理实例选择缓冲后，已有 source mesh 的部分实例公开 `instancedBuffers` 容器可能为空，运行时会在重新添加选择前同时补齐当前选中实例、共享 source mesh 和 `sourceMesh.instances` 的公开容器；参数脚本或异步加载刷新 Mesh 后还会修复已经注册实例缓冲但容器暂时为空的新实例。这样可避免主渲染阶段读取 `instanceSelectionId` 时命中 `null`，且不扫描私有字段、不逐帧遍历场景，也不改参数化脚本。"
  },
  {
    "chunkId": "docs-shelf-shared-instancing-5",
    "sourceDoc": "docs/shelf-shared-instancing.md",
    "category": "model_optimization",
    "title": "Shelf 与静态模型共享实例渲染 · 生命周期",
    "tags": [
      "shelf",
      "shared",
      "instancing",
      "与静态模型共",
      "享实例渲染",
      "生命周期",
      "instantiatedentries"
    ],
    "content": "共享源容器使用引用计数： 1. 第一个 Shelf 创建时加载源容器。 2. 后续同签名 Shelf 复用源容器。 3. 删除实体时先停止参数脚本，再释放实体 `InstantiatedEntries`。 4. 引用数仍大于 0 时保留共享源。 5. 最后一个实例释放后销毁共享源容器。 6. SceneRuntime 整体销毁时，即使调用顺序异常，也不会在活动实例之前提前销毁共享源。"
  },
  {
    "chunkId": "docs-shelf-shared-instancing-6",
    "sourceDoc": "docs/shelf-shared-instancing.md",
    "category": "model_optimization",
    "title": "Shelf 与静态模型共享实例渲染 · Thin Instances 边界",
    "tags": [
      "shelf",
      "shared",
      "instancing",
      "与静态模型共",
      "享实例渲染",
      "thin",
      "instances",
      "边界",
      "assetcontainer",
      "instancedmesh",
      "layercount",
      "columncount"
    ],
    "content": "普通 Shelf 实体仍优先使用共享源 `AssetContainer` + `InstancedMesh`，以保留实体级编辑、Gizmo、锁定、显隐和选择语义。参数脚本内部另有一条高密度保护路径：当 `layerCount`、`columnCount`、双深组合估算会超过逐节点生成阈值 `MAX_GENERATED_NODES=5000` 时，不再继续为每个货格 clone 节点，而是按每个可渲染源叶 Mesh 创建一个带 `metadata.denseShelfBatch=true` 的批次 Mesh，并用 thin-instance matrix buffer 表示重复网格。 高密度路径只作用于单个 Shelf 实体内部的重复结构： - `layerCount` 支持 `1..20`、`columnCount` 支持 `1..100`，双深 `20x100x2` 不会静默截断。 - 每个源叶 Mesh 只执行一次几何提取/烘焙；格子循环只累积矩阵，最后一次性提交 `Float32Array`。 - 批次 Mesh 开启 thin instance picking，并保留 `editorEntityId` 可回写 metadata。 - 原始基准 leaf Mesh 只在当前实体内隐藏，重建或..."
  },
  {
    "chunkId": "docs-shelf-shared-instancing-7",
    "sourceDoc": "docs/shelf-shared-instancing.md",
    "category": "model_optimization",
    "title": "Shelf 与静态模型共享实例渲染 · 定向验证",
    "tags": [
      "shelf",
      "shared",
      "instancing",
      "与静态模型共",
      "享实例渲染",
      "定向验证",
      "assetcontainer",
      "layercount",
      "columncount",
      "instanceselectionid",
      "instancedmesh"
    ],
    "content": "执行： ```powershell npm run smoke:shelf-instancing ``` 验证覆盖： - 底层缓存和真实 `SceneRuntime.sync()` 中，两个同源 Shelf 都只加载一次 `AssetContainer`。 - 基础与参数脚本生成的有效 Mesh 全部保持实例化。 - 两个 Shelf 共享同一组源 Mesh，但 Transform 和拾取 metadata 相互隔离。 - SelectionOutlineLayer 只给被选实例写入选择 ID；SceneRuntime 锁定实体后会禁用该实例全部拾取。 - 保持左侧 Shelf 选中时修改 `layerCount`/`columnCount`，随后清理并重建描边不再触发 Babylon `instanceSelectionId` 空容器写入错误。 - 256 个同源矩阵实例在选择缓冲已注册后模拟脚本重建产生空容器，修复后连续渲染与重新选择均不得抛出 `instanceSelectionId` 异常。 - 重建前后左侧真实 `InstancedMesh` 均具有 `instanceSelectionId > 0`，右侧同源未选 Shelf 保持 `0/undefined`。 - 每个相关 `sour..."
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
    "chunkId": "docs-stacker-motion-arrows-4",
    "sourceDoc": "docs/stacker-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "堆垛机运动箭头 · 运动状态与异常",
    "tags": [
      "stacker",
      "motion",
      "arrows",
      "堆垛机运动箭",
      "运动状态与异"
    ],
    "content": "箭头沿用当前堆垛机的 `sourceId + deviceType + assetCode`，不新增 MQTT 订阅，也不需要再次配置方向点位。方向来自本帧堆垛机驱动实际执行的行走、升降和两路货叉位移。首帧吸附、基准校正与行程约束产生的位置纠偏不会作为正常运动箭头显示。 这里的“实际执行”指三维模型运行时的插值和动作执行结果，不等于 PLC 连续位置测量。视觉流速独立于驱动采样到的运动速度；开启箭头不会改变现有取放货、目标库位、行程和货叉联锁。 | 状态 | 箭头表现 | | --- | --- | | 本帧对应部件有有效位移 | 显示对应方向，箭头尖端和流动同步反向 | | 行走与升降同时运动 | 两路可同时显示 | | 到位或正常停止 | 停止流动，并在约 `120 ms` 内淡出 | | 驱动执行收叉补偿 | 对应货叉按本帧收回方向显示 | | 未收到数据、绑定无效或冲突、数据过期 | 立即隐藏并显示诊断 | | 故障或急停 | 立即隐藏，不保留淡出尾帧 | | 本帧没有有效驱动结果 | 隐藏，避免沿用上一帧运动方向 | | 模型隐藏、卸载或资源尚未就绪 | 隐藏；资源重新就绪后重新解析挂点 | 故障、急停和数据新鲜度沿用现有设备遥测归一化及绑定规则。数据恢复后，只有重新获得有效本帧运动结果..."
  },
  {
    "chunkId": "docs-stacker-motion-arrows-5",
    "sourceDoc": "docs/stacker-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "堆垛机运动箭头 · 保存、复制与发布",
    "tags": [
      "stacker",
      "motion",
      "arrows",
      "堆垛机运动箭",
      "保存",
      "复制与发布"
    ],
    "content": "配置保存在模型实例的 `telemetryBinding.stackerMotionArrows` 中，支持撤销重做、保存重开和复制后独立修改。临时预览、诊断文本及实时运动状态不进入场景、命令历史或发布配置。“恢复模型默认绑定”会移除堆垛机箭头配置并恢复默认关闭，该操作可撤销。 SOURCE 与 DIST 沿用场景中的配置，编辑器运行预览和发布 Viewer 使用同一套运动与绘制逻辑。没有配置的旧场景、已显式关闭的场景保持关闭。已有线上 Viewer 需要使用包含该功能的新版编辑器重新构建 Viewer 并重新发布；仅修改本地代码或保存场景不会更新旧发布包。"
  },
  {
    "chunkId": "docs-stacker-motion-arrows-6",
    "sourceDoc": "docs/stacker-motion-arrows.md",
    "category": "twin_telemetry",
    "title": "堆垛机运动箭头 · 验证入口和证据范围",
    "tags": [
      "stacker",
      "motion",
      "arrows",
      "堆垛机运动箭",
      "验证入口和证",
      "据范围"
    ],
    "content": "配置、会话、四路实际运动采样与编辑器命令： ```powershell node scripts/telemetry-test.mjs stackerMotionArrowsConfig.test.ts stackerMotionArrowSession.test.ts stackerMotionState.test.ts node --test tests/editor/stackerMotionArrows.integration.test.mjs ``` 挂点几何、绘制生命周期与运行状态门控： ```powershell node --test tests/runtime/stackerMotionArrowRenderer.test.mjs tests/runtime/stackerMotionArrowGap.test.mjs tests/runtime/stackerMotionArrowSystem.test.mjs ``` 编辑器属性操作、四路预览、真实 WebGL 像素与本地遥测夹具： ```powershell node scripts/smoke-stacker-motion-arrows.mjs ``` 上述 smoke 生成 `output/stacker-motion-..."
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
    "chunkId": "docs-stacker-mqtt-full-demo-4",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 4. Demo 文件",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "文件"
    ],
    "content": "| 文件 | 作用 | | --- | --- | | `examples/scenes/stacker-mqtt-demo.scene.json` | 包含 Stacker、四组库位和 MQTT 配置的视觉场景。 | | `examples/mqtt/stacker-full-demo-sequence.json` | 库位表、发布器内部行走/升降插值参数和任务顺序；这些内部参数不会写入 MQTT payload。 | | `scripts/publish-stacker-full-demo.mjs` | 按库位任务自动发布 MQTT。 | | `scripts/create-stacker-mqtt-demo-scene.mjs` | 重新生成演示场景。 |"
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-5",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 5. 演示场景布局",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "演示场景布局",
      "1-1-1",
      "1-2-1",
      "2-1-1",
      "2-2-1"
    ],
    "content": "当前场景提供四个库位： | 库位 | Stacker 行走距离 | 载货台高度 | | --- | ---: | ---: | | `1-1-1` | 4m | 1.2m | | `1-2-1` | 4m | 1.2m | | `2-1-1` | 8m | 2.2m | | `2-2-1` | 8m | 2.2m | 同一排的库位具有相同的 Stacker 行走位置和载货台高度，差别只在库位深度和货叉段数。这里的数值来自 Locator 的绝对世界坐标：`1-1-1` 的货叉中心验收目标接近 `z=4,y=1.2`，`2-1-1` 的货叉中心验收目标接近 `z=8,y=2.2`；运行时不会要求 MQTT payload 携带行走、升降或货叉编码器距离。 重新生成场景： ```bash npm run demo:stacker:scene ```"
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-6",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 6. 启动场景",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "启动场景"
    ],
    "content": "### 浏览器开发模式 ```bash npm run dev ``` 打开： ```text http://127.0.0.1:<端口>/?demo=stacker-mqtt ``` ### Electron ```bash npm run dev:electron ``` 加载： ```text examples/scenes/stacker-mqtt-demo.scene.json ```"
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-7",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 7. MQTT 配置",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "配置",
      "ddj2"
    ],
    "content": "场景默认： | 配置 | 值 | | --- | --- | | 启用配置 | 开启 | | 本地模拟 | 关闭 | | 地址 | `ws://127.0.0.1:8083/mqtt` | | Topic | `dt/factory/logistics/stacker/+/twindatadriven/joint` | | Stacker 资产编号 | `DDJ2` | 打开场景后点击 Toolbar 的\"运行\"。状态显示\"已连接\"后再启动发布脚本。"
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-8",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 8. 自动发送库位任务",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "自动发送库位",
      "任务"
    ],
    "content": "运行全部库位： ```bash npm run demo:stacker:mqtt ``` 只演示前两个库位对比： ```bash node scripts/publish-stacker-full-demo.mjs --locations 1-1-1,1-2-1 ``` 快速演示： ```bash node scripts/publish-stacker-full-demo.mjs --locations 1-1-1,1-2-1 --speed 4 ``` 只打印数据，不连接 Broker： ```bash node scripts/publish-stacker-full-demo.mjs --locations 1-1-1,1-2-1 --stdout --speed 20 ``` 修改 Broker： ```bash node scripts/publish-stacker-full-demo.mjs --broker ws://192.168.1.20:8083/mqtt ``` Broker 需要认证： ```bash node scripts/publish-stacker-full-demo.mjs --username demo --password your-password ```"
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-9",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 9. MQTT 数据格式",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "数据格式",
      "1-2-1",
      "position"
    ],
    "content": "脚本发送的关键数据： ```json { \"data\": [ { \"e\": \"DDJ2\", \"p\": \"movement_x\", \"v\": 0 }, { \"e\": \"DDJ2\", \"p\": \"movement_y\", \"v\": 0 }, { \"e\": \"DDJ2\", \"p\": \"front_movement_z\", \"v\": 1 }, { \"e\": \"DDJ2\", \"p\": \"to_x\", \"v\": 1 }, { \"e\": \"DDJ2\", \"p\": \"to_y\", \"v\": 2 }, 注意：Demo payload 示例不得包含以下旧距离字段： ```text distance_x distance_y front_distance_z back_distance_z ``` 运行时处理流程： 1. 根据 `to_x/to_y/to_z` 得到 `1-2-1`； 2. 查找资产编号为 `1-2-1` 的虚拟定位框； 3. 把定位框 `position` 作为绝对世界坐标读取，而不是把它当成相对位移； 4. 读取未伸出的一段货叉世界包围盒中心作为初始锚点，再把 Locator 世界坐标换算为 `travelOffset/liftOffset`； 5. 计算目标库位在货叉轴（X 轴）上的投影距离，若超..."
  },
  {
    "chunkId": "docs-stacker-mqtt-full-demo-10",
    "sourceDoc": "docs/stacker-mqtt-full-demo.md",
    "category": "twin_telemetry",
    "title": "Stacker MQTT 库位驱动 Demo · 10. 动作编码",
    "tags": [
      "stacker",
      "mqtt",
      "full",
      "demo",
      "库位驱动",
      "10",
      "动作编码",
      "movement_x",
      "movement_y",
      "front_movement_z",
      "back_movement_z"
    ],
    "content": "| 字段 | 编码 | 含义 | | --- | ---: | --- | | `movement_x` | 0/1/2 | 静止/正向/反向 | | `movement_y` | 0/1/2 | 静止/上升/下降 | | `front_movement_z` | 0 / 1、3 / 2、4 | 静止 / 前叉伸出 / 前叉收回 | | `back_movement_z` | 0 / 1、3 / 2、4 | 静止 / 后叉伸出 / 后叉收回 | > 伸出方向由当前货格几何决定（始终朝目标货格一侧），不区分 1/3 的左右编码；2/4 均为收回。 段数不由动作编码指定，而由目标库位到货叉参考点的投影距离自动判断：距离 ≤ stageOne 仅允许一段，距离 > stageOne 允许两段。"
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
    "chunkId": "docs-task-log-4",
    "sourceDoc": "docs/task-log.md",
    "category": "scene_architecture",
    "title": "任务记录 · 2026-11-05 miniload 正面聚焦修正",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "miniload",
      "正面聚焦修正"
    ],
    "content": "- 根据用户截图，将 miniload 梯笼正面聚焦方向由局部 `+Z` 调整为 `-Z`；沿用机身范围、下部目标和平视距离，传统堆垛机方向不变。 - 浏览器加载实际 miniload GLB 对照截图，正面梯笼可见；旋转 90° 后镜头随模型旋转，天轨拉长后聚焦位姿不变，控制台无错误。未验证真实发布场景，未运行测试套件或构建。"
  },
  {
    "chunkId": "docs-task-log-5",
    "sourceDoc": "docs/task-log.md",
    "category": "scene_architecture",
    "title": "任务记录 · 2026-11-05 人物衣身蒙皮 Git 交付",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "人物衣身蒙皮",
      "git"
    ],
    "content": "- 已拉取远端，无需额外合并；提交默认人物衣身权重修复、资源及说明。 - 本次按要求不运行测试或验证；本地技能锁文件保留不提交，推送结果见本次交付回复。"
  },
  {
    "chunkId": "docs-task-log-6",
    "sourceDoc": "docs/task-log.md",
    "category": "cinematics_roam",
    "title": "任务记录 · 2026-11-05 衣身侧腹鼓包修复",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "衣身侧腹鼓包",
      "修复"
    ],
    "content": "- 用户指出跑步图中的侧腹局部变形；确认衣身部分顶点误绑同侧上臂/前臂，原整体面积与胸背中心检查遗漏侧腹。离线生成新增按固定源网格拓扑识别衣身片，将低处臂权重迁回躯干，肩部平滑过渡；同步同位置肩片接边，保持袖子动作及几何/绑定数据不变。 - 已重建默认v2人物和蓝衣换肤夹具，更新人物SHA-256及清单；动作GLB指纹未变。Blender独立对照工程与局部图片在 `output/manual-roam-shirt-fix/`，保留旧模型及中间候选，不覆盖原工程。 - 针对局部牵拉/接边风险核对：额外前臂30°旋转时152个胸腹点最大牵移从21.304毫米降至0.016毫米；跑步0–42帧291对同位置上衣接边最大分离0。11项现有蒙皮/绑定/接缝检查通过；不再以整件上衣面积通过代替局部视觉验收。 - 正式浏览器漫游已加载修正版并进入 RunForward，人物下载指纹与清单一致，无控制台错误。未做全量构建或发布验证；未提交，保留已有任务记录和 skills-lock.json。"
  },
  {
    "chunkId": "docs-task-log-7",
    "sourceDoc": "docs/task-log.md",
    "category": "cinematics_roam",
    "title": "任务记录 · 2026-11-05 Blender 跑步姿态续改",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "blender",
      "跑步姿态续改",
      "manualroam_actionreview",
      "6bf0b88"
    ],
    "content": "- 已连接 Blender 5.2.2 LTS，在独立 `ManualRoam_ActionReview` 场景导入实际人物与17个动作，保留原启动场景和隐藏的旧动作对照。工程及前后渲染位于 `output/manual-roam-blender-review/`，当前选中修正版 RunForward。 - Blender 中确认原跑步肩肘统一减幅到30%导致屈肘偏小；生成器现将上臂与前臂分别保留55%和80%，手腕仍20%，同步四个跑步方向。每3帧采样的前跑屈肘由26°–43°变为55°–99°。仅16条肩肘旋转轨道变化，人物GLB与换肤夹具指纹不变，下肢及其它动作数据不变；动作包与清单哈希已同步。 - 针对屈肘增幅的蒙皮与方向相位风险，运行现有3项检查全部通过；RunForward上衣面积比例最大1.037054。浏览器正式控制器成功加载新动作并进入RunForward，未运行全量测试或整应用构建。Blender工程不包含运行时碰撞/足部IK烘焙，不直接替代生产动作包。 - 本会话未执行 Git 提交或推送；收尾发现同期 Git 操作已将生成器及动作资源纳入 `6bf0b88`，本条 Blender 续改记录尚在工作区。未覆盖其它任务的堆垛机聚焦改动及 skills-lock.json。"
  },
  {
    "chunkId": "docs-task-log-8",
    "sourceDoc": "docs/task-log.md",
    "category": "scene_architecture",
    "title": "任务记录 · 2026-11-05 漫游动作与堆垛机聚焦 Git 交付",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "漫游动作与堆",
      "垛机聚焦"
    ],
    "content": "- 已拉取远端，无需额外合并；提交手动漫游动作衔接、人物预览、动作资源及 miniload 聚焦调整。 - 本次按要求不运行测试或验证；本地技能锁文件保留不提交，推送结果见本次交付回复。"
  },
  {
    "chunkId": "docs-task-log-9",
    "sourceDoc": "docs/task-log.md",
    "category": "scene_architecture",
    "title": "任务记录 · 2026-11-05 miniload 堆垛机聚焦对齐",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "miniload",
      "堆垛机聚焦对",
      "ddjtiangui",
      "ddjzhuti"
    ],
    "content": "- miniload 空运动节点声明原先无法命中传统机身名称；现通过同级 `DDJtiangui` / `DDJzhuti` 识别，排除固定天轨子树，包含同级平台、货叉、皮带和拨指及动态后代。复用原堆垛机端面平视、下部目标和 8 m 距离上限，不修改模型遥测配置、多选或通用包围盒。 - 同步相机标准文档与现有实现，修正旧版 5° / 5 m 描述。浏览器加载实际 miniload GLB 调用正式聚焦函数：轨道 Z 缩放 3 倍后范围及相机位姿不变，模型旋转 90° 后观察方向同步旋转，保持平视、半径 8 m。 - 预览为原始 GLB 与共享聚焦函数，未执行模型参数脚本或真实发布场景联动；未运行测试套件或构建，未提交。保留原有手动漫游等未提交改动。"
  },
  {
    "chunkId": "docs-task-log-10",
    "sourceDoc": "docs/task-log.md",
    "category": "scene_architecture",
    "title": "任务记录 · 2026-11-05 手动漫游动作衔接与人物替换",
    "tags": [
      "task",
      "log",
      "任务记录",
      "2026",
      "11",
      "05",
      "手动漫游动作",
      "衔接与人物替"
    ],
    "content": "- 走跑按实际速度连续混合，动画相位依据当前显示的混合步长推进；停止冻结步态相位，保持原碰撞和输入规则。普通人物自带动作增加语义识别、渐变混合、方向选择和缺片段提示，取消任取首个动画的回退。 - 项目人物选择和默认人物恢复统一先预览再应用；新增方向及走跑停衔接按钮，手动接管、切换动作和关闭窗口取消演示。未修改人物或动作GLB资产。 - 已在浏览器 WebGL 预览核对默认人物和 Xbot 自动适配；分别对共享动作和 Xbot 自带动作做150帧固定步长的正式控制器检查，均出现20帧走跑交叠、权重和误差0、停止段碰撞体水平位移0；共享动作停止相位保持不变。自带动作检查通过调试切换播放器，不代表导入失败回退全链路验证。 - 浏览器后台渲染有节流，未据墙钟演示做帧率或动作流畅度量化；未运行测试套件或构建，未核对 Electron 文件上传、真实厂区台阶和发布 Viewer。未提交，保留 skills-lock.json。"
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
    "chunkId": "docs-top-view-orthographic-camera-refactor-4",
    "sourceDoc": "docs/top-view-orthographic-camera-refactor.md",
    "category": "cinematics_roam",
    "title": "俯视图状态化 + 正交相机切换重构方案 · 4. 详细改动清单",
    "tags": [
      "top",
      "view",
      "orthographic",
      "camera",
      "refactor",
      "俯视图状态化",
      "正交相机切换",
      "重构方案",
      "详细改动清单",
      "cameratopviewrequest",
      "requestcameratopview",
      "consumecameratopviewrequest"
    ],
    "content": "### 4.1 Store（`src/editor/store/editorStore.ts`） 删除一次性请求，改为持久状态： - 删除 `CameraTopViewRequest` 类型、`cameraTopViewRequest` state、`requestCameraTopView` / `consumeCameraTopViewRequest` action。 - 新增： ```ts export type CameraOrientation = 'orbit' | 'top'; export type CameraProjection = 'perspective' | 'orthographic'; // state cameraOrientation: CameraOrientation; // 默认 'orbit' cameraProjection: CameraProjection; // 默认 'perspective' - 日志沿用 `prependLog`（\"已切换为俯视视角。\"/\"已切换为正交投影。\"等）。 - `cameraResetRequest`/`cameraPoseSaveRequest` 保持一次性语义；后续完整视角持久化让保存请求同时快照朝向/投影，让复..."
  },
  {
    "chunkId": "docs-top-view-orthographic-camera-refactor-5",
    "sourceDoc": "docs/top-view-orthographic-camera-refactor.md",
    "category": "cinematics_roam",
    "title": "俯视图状态化 + 正交相机切换重构方案 · 5. 风险与验证点",
    "tags": [
      "top",
      "view",
      "orthographic",
      "camera",
      "refactor",
      "俯视图状态化",
      "正交相机切换",
      "重构方案",
      "风险与验证点"
    ],
    "content": "1. **正交缩放手感**：radius→ortho 映射系数（`tan(fov/2) * radius`）需实测调整，保证进入正交瞬间取景范围不跳变。 2. **canvas resize**：正交边界依赖宽高比，resize 后必须重算，否则画面拉伸。 3. **俯视状态下切投影再退出**：四个组合（orbit/top × persp/ortho）进出均需验证位姿恢复正确。 4. **Gizmo 尺寸**：正交下 Gizmo 屏幕尺寸由 Babylon 内部处理，需人工确认不会过大/过小。 5. **运行预览（MQTT）**：运行期间冻结编辑写入，相机交互是否允许切换视图模式——建议允许（只读视角操作），在 Toolbar 运行态下确认按钮不被禁用误伤。"
  },
  {
    "chunkId": "docs-top-view-orthographic-camera-refactor-6",
    "sourceDoc": "docs/top-view-orthographic-camera-refactor.md",
    "category": "effects_screens",
    "title": "俯视图状态化 + 正交相机切换重构方案 · 6. 实施步骤",
    "tags": [
      "top",
      "view",
      "orthographic",
      "camera",
      "refactor",
      "俯视图状态化",
      "正交相机切换",
      "重构方案",
      "实施步骤",
      "cameraorientation",
      "cameraprojection",
      "createengine.ts"
    ],
    "content": "1. Store：删 topView 请求链路，加 `cameraOrientation`/`cameraProjection` 状态与 action。 2. `createEngine.ts`：实现 `setCameraOrientation`/`setCameraProjection`（含 ortho 缩放同步、beta 锁定、位姿缓存恢复）。 3. `SceneViewPanel`：换成状态订阅 effect。 4. `Toolbar`/`EditorLayout`：按钮切换态 + 新投影按钮。 5. `npm run typecheck` + 手测六个组合路径（进出俯视 × 透视/正交 × 缩放/平移/拾取/Gizmo 拖拽）。"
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
    "chunkId": "docs-virtual-conveyor-design-4",
    "sourceDoc": "docs/virtual-conveyor-design.md",
    "category": "twin_telemetry",
    "title": "虚拟输送线（Virtual Conveyor）设计文档 · 分发与自动导入链路",
    "tags": [
      "virtual",
      "conveyor",
      "design",
      "虚拟输送线",
      "设计文档",
      "分发与自动导",
      "入链路",
      "build.extraresources",
      "process.resourcespath"
    ],
    "content": "``` 内置资源库卡片「虚拟输送线」 → 点击/拖拽 → ensureVirtualConveyorAsset() → projectAssets 按 packagePath 后缀 virtual-conveyor 查重 → 缺失：IPC assets:importBuiltinModelPackage → 定位内置源目录（打包: process.resourcesPath；dev-electron: public/ 回退） → scanModelPackage(sourceDir)（modelPackageScanner.ts:610） → importModelPackagesIntoProject([entry],'model')（projectAssetStore.ts:1104，同名整包替换） - 分发：模板放 `public/builtin-model-packages/`，vite dev 直接经 URL 访问；package.json `build.extraResources` 追加打包复制，打包模式经 `process.resourcesPath` 读取。 - 浏览器 dev 模式（无 editorApi）：卡片点击降级为控制台提示需 Electron 环境（与现有模型库行为一..."
  },
  {
    "chunkId": "docs-virtual-conveyor-design-5",
    "sourceDoc": "docs/virtual-conveyor-design.md",
    "category": "twin_telemetry",
    "title": "虚拟输送线（Virtual Conveyor）设计文档 · assetCode 约定",
    "tags": [
      "virtual",
      "conveyor",
      "design",
      "虚拟输送线",
      "设计文档",
      "assetcode",
      "约定"
    ],
    "content": "- `defaultAssetCode: \"VirtualConveyor\"`（含 \"conveyor\"，签名必中）。 - 创建实体时 SceneDocument.ts:1396-1399 自动生成含 \"conveyor\" 的唯一 assetCode 与默认 telemetryBinding。 - 拆分场景下，用户在 Inspector 绑定区把 assetCode 覆盖为真实设备编号（TelemetryBindingInspector.tsx:352），deviceType 只读为 conveyor。"
  },
  {
    "chunkId": "docs-virtual-conveyor-design-6",
    "sourceDoc": "docs/virtual-conveyor-design.md",
    "category": "twin_telemetry",
    "title": "虚拟输送线（Virtual Conveyor）设计文档 · 与真实 conveyor 的行为差异",
    "tags": [
      "virtual",
      "conveyor",
      "design",
      "虚拟输送线",
      "设计文档",
      "与真实"
    ],
    "content": "| 维度 | 真实 conveyor | 虚拟输送线 | |---|---|---| | dataDriven 脚本 | 模型包声明 travel nodes/surfaceOffset 等 | 仅声明 devType/travel.axis/speed，nodes 留空 | | 行程测量 | 行程节点包围盒 | 整机包围盒兜底（conveyorDriver.ts:1138-1143），随 length 参数缩放 | | 支撑面 | conveyorSurfaceY 或包围盒顶面 | 脚本写死 0.05（板顶） | | 货物模板 | cargoGeneratorId/场景默认生成器 | 同一套规则链，无命中兜底内置 Box | | 本体动画 | 无（仅货物平移） | 同 |"
  },
  {
    "chunkId": "docs-virtual-conveyor-design-7",
    "sourceDoc": "docs/virtual-conveyor-design.md",
    "category": "twin_telemetry",
    "title": "虚拟输送线（Virtual Conveyor）设计文档 · 升级与维护",
    "tags": [
      "virtual",
      "conveyor",
      "design",
      "虚拟输送线",
      "设计文档",
      "升级与维护",
      "importmodelpackagesintoproject",
      "refreshmodelinstancesfromassets"
    ],
    "content": "- 编辑器升级后包内容更新：`importModelPackagesIntoProject` 同名整包替换（projectAssetStore.ts:1132），重新放置即更新；已建实体经 `refreshModelInstancesFromAssets`（editorStore.ts:3920）刷新。首版不做自动刷新。 - 修改本包 = 修改 conveyor 设备行为，须先同步 `docs/device-runtime-drive-guide.md`。"
  },
  {
    "chunkId": "docs-virtual-conveyor-design-8",
    "sourceDoc": "docs/virtual-conveyor-design.md",
    "category": "twin_telemetry",
    "title": "虚拟输送线（Virtual Conveyor）设计文档 · 验证矩阵",
    "tags": [
      "virtual",
      "conveyor",
      "design",
      "虚拟输送线",
      "设计文档",
      "验证矩阵"
    ],
    "content": "1. 放置→自动导入→资源库出现该包→Inspector 绑定区解锁（devType=conveyor 识别） 2. 参数 length/width/color 热更新，货物轨迹随长度变化 3. 设 assetCode + cargoOriginDevice，MQTT 刷货端到端 4. 与真实 conveyor 相邻交接（探测邻居纯包围盒判定） 5. 撤销/重做、保存重开场景、发布导出包含该包 6. `npm run typecheck` + 相关测试"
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
    "chunkId": "docs-warehouse-realtime-lighting-4",
    "sourceDoc": "docs/warehouse-realtime-lighting.md",
    "category": "hybrid_lighting",
    "title": "智慧仓储零 Blender 实时光影方案 · 核心能力说明",
    "tags": [
      "warehouse",
      "realtime",
      "lighting",
      "智慧仓储零",
      "blender",
      "实时光影方案",
      "核心能力说明",
      ".env",
      "warehousebright.env",
      "warehousedark.env",
      "scenessaoruntime",
      "ssao2renderingpipeline"
    ],
    "content": "### 1. 内置工业仓储环境光（`.env`） 项目在 `src/runtime/babylon/assets/` 内置两套由 `scripts/prepare-warehouse-builtin-env.mjs` 预过滤生成的高动态环境贴图（随 Editor 与 Web Viewer 离线打包，不依赖外网）： - `warehouseBright.env`：工业天窗与均匀 LED 顶灯带反射，浅灰地坪向上反弹，适合白色/浅色洁净厂房与物流仓。 - `warehouseDark.env`：深蓝灰工业环境与冷白灯带高光，适合科技暗黑风格大屏。 ### 2. 实时接触暗影（SSAO2） `SceneSsaoRuntime` 基于 Babylon.js 原生 `SSAO2RenderingPipeline` 实现（配置项为 `sceneSettings.appearance.ssaoMode`: `'balanced' | 'high'`，缺省关闭）： - 在货架立柱接地处、托盘与层板接缝、AGV 车底等几何交界实时生成柔和暗边，替代传统离线烘焙中的静态 AO 立体感。 - `balanced` 档采用半分辨率计算（`ssaoRatio: 0.5, blurRatio: 0.5`）并按仓储米制尺度调优..."
  },
  {
    "chunkId": "docs-warehouse-realtime-lighting-5",
    "sourceDoc": "docs/warehouse-realtime-lighting.md",
    "category": "hybrid_lighting",
    "title": "智慧仓储零 Blender 实时光影方案 · 高级离线烘焙与旧工程兼容",
    "tags": [
      "warehouse",
      "realtime",
      "lighting",
      "智慧仓储零",
      "blender",
      "实时光影方案",
      "高级离线烘焙",
      "与旧工程兼容",
      "ssaomode",
      ".env",
      "viewertemplatecapabilities"
    ],
    "content": "- **旧工程零破坏**：缺失新字段的旧工程按原有逻辑读取渲染，不自动启用 SSAO2、过滤规则或覆写任何已有灯光与阴影配置。 - **高级入口保留**：仍需使用 Cycles 静态间接光的重点展厅项目，可点击「高级光照与离线烘焙（Blender）…」进入完整四页签管理器；不使用烘焙时（`bake.enabled = false`），发布与导出均不要求本机安装 Blender。 - **发布模板能力校验**：启用 `ssaoMode`、仓储阴影过滤或内置仓储 `.env` 的场景，发布时会通过 `viewerTemplateCapabilities` 确认 Viewer 模板支持对应能力；发布前请确保已完成 `npm run build:viewer`。"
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
    "chunkId": "docs-yzj-parameter-visual-validation-4",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · 图片参数语义",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "图片参数语义",
      "length",
      "1.8276m",
      "zt.2"
    ],
    "content": "| 参数 | 默认值 | 语义 | | --- | --- | --- | | `length` | `1.8276m` | 改变 `ZT.2` 局部 X 长度，保留画面左侧对接端，只向右侧承担长度差。 | | `width` | `1.0621m` | 以图片宽度为基线缩放主体、框架和辊筒阵列的局部 Z 宽度。 | | `height` | `0.6478692m` | 以图片结构高度为基线改变主体高度，并同步上移框架和辊筒。 | | `bodyColor` | `#387368` | 克隆 `ZT.2` 实例材质并着色，不污染共享材质或原始 GLB。 | | `rollerFramePosition` | `0.1576491m` | 图片中的绝对基线位置；脚本换算为 `Ban.4 + GT.3` 相对 GLB 的局部 X 偏移。 | | `rollerFrameLength` | `1.021932m` | 同倍率改变 `Ban.4` 与 `GT.3`，保持框架中心与整机长度解耦。 | | `motorPosition` | `0.1814833m` | 只沿主体局部 Z 移动电机连通组件。 | | `rollerDensity` | `0.6` | 默认四舍五入为 1 根；整数 `N` 沿..."
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-5",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · MQTT 前后端映射合同",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "mqtt",
      "sceneruntime"
    ],
    "content": "- 入料/出料描述物流角色；前端/后端描述 PLC/MQTT 光电的物理端点，两套参数不得互相覆盖。 - 当前 1004 与 1005 的物理映射均为 `frontSide = right`、`backSide = left`：1004 的入料/出料是 `right → left`，1005 的入料/出料是 `left → right`。 - `SceneRuntime` 发现显式前后端后，入库货物按 MQTT 前端 → 后端插值，出库货物按 MQTT 后端 → 前端插值；输送进度跨度也取前后端真实世界距离。 - 老模型包没有 `frontSide/backSide` 时继续使用既有 `infeedSide → outfeedSide` 路径，不改变旧场景。 - 新模型包只提供一端、使用非法值或把两端配置到同一侧时，端点解析返回失败，货物交接不会按名称、唯一模型或相反方向做猜测。 - 新参数属于模型包 schema；已保存场景需要重新导入/刷新 YZJ 模型包后，Inspector 才会合并并显示两个 enum 字段。"
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-6",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · 图片库与 Inspector 拖放合同",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "图片库与",
      "texture",
      "directionarrowimage"
    ],
    "content": "- 内置逻辑引用：`editor-image://builtin/direction-arrow-glow` - 拖放 MIME：`application/x-babylon-editor-image-asset` - PNG：`512 × 512`、RGBA、透明角像素 alpha 为 `0`。 - 场景参数只保存逻辑引用；开发构建解析为 `/src/assets/images/direction-arrow-glow.png`，生产构建解析为带 hash 的 `/assets/direction-arrow-glow-*.png`。 - 拖放解码后会回查内置图片登记表，拒绝伪造引用、网络 URL 或未登记载荷。 - Inspector 的 `texture` 参数显示缩略图、逻辑引用和拖放提示；拖入后通过现有命令历史提交，可撤销。 真实编辑器 UI 验证中，先把 `directionArrowImage` 改为 `textures/custom.png`，再把图片库“方向箭头发光贴图”拖入 Inspector。最终参数恢复为 `editor-image://builtin/direction-arrow-glow`，命令历史可撤销，Console 记录“更新模型参数”。"
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-7",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · 方向箭头运行时实现",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "方向箭头运行",
      "ban.4",
      "1800ms",
      "0.55..0.92"
    ],
    "content": "方向箭头由 YZJ 外置参数脚本在 `Ban.4` 顶面创建单个双面 Plane： - 父级固定为 `Ban.4`，跟随顶升位置、宽度和遥测升降。 - `isPickable = false`，不进入业务 Hierarchy。 - 材质使用透明贴图、自发光、`disableDepthWrite = true`、`depthFunction = Constants.ALWAYS`。 - `renderingGroupId = 2` 且 `alphaIndex = Number.MAX_SAFE_INTEGER`，保证在设备透明材质之后绘制。 - 呼吸周期约 `1800ms`，alpha 在 `0.55..0.92` 间变化，缩放在 `1..1.03` 间变化。 - metadata 只包含 `generatedByParametricRuntime` 与 `directionArrowVisual`，不会伪装成 `GT.3` 运动克隆。 - `onStop/dispose` 会移除 observer，并释放 Plane、Material 和 Texture。 ### 编辑态与 MQTT 运行态规则 | 状态 | 箭头行为 | | --- | --- | | 编辑态 | 按 `outfeedSide`..."
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-8",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · 浏览器验证入口",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "浏览器验证入"
    ],
    "content": "开发服务器示例： ```bash npm run dev -- --port 4311 --strictPort ``` 验证页： - 实际编辑器 UI：`http://127.0.0.1:4311/` - 图片库拖入 texture：`/output/playwright/image-library-texture-drop-check.html` - 四方向、贴图、父级与呼吸：`/output/playwright/yzj-direction-arrow-check.html` - 入/出侧 metadata、方向与清理：`/output/playwright/yzj-flow-direction-check.html` - 参数矩阵：`/output/playwright/yzj-visual-check.html` - Conveyor/MQTT 正反向、停止、故障、无数据、恢复与顶升跟随：`/output/playwright/yzj-conveyor-runtime-check.html` 生产视觉产物： ```bash npm run build:yzj:visual ``` 输出目录：`output/playwright/yzj-production-dist`。最终生产构建包含：..."
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-9",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · 2026-07-21 图片参数与真实编辑器验证",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "2026",
      "1.0219m",
      "1.35m"
    ],
    "content": "### 静态与资产索引 以下检查退出码均为 `0`： ```powershell node output/playwright/validate-yzj-static.mjs $env:BABYLON_MODEL_ROOT='C:\\Users\\WY\\Desktop\\models' $env:BABYLON_MODEL_FILTER='YZJ' npm run refresh:model-assets ``` 静态报告：`ok = true`、`failures = []`、`transpileErrors = []`；三份脚本、三份元数据和三份 GLB 的哈希一致，GLB 哈希保持不变。 ### 浏览器场景矩阵 `output/playwright/yzj-reference-parameters-check.html` 通过，报告 `ok = true`、`failures = []`： - 默认主体色为 `#387368`；改色案例为 `#B35F43`。 - `length = 2.5`、`width = 1.4`、`height = 0.8` 均使对应主体尺寸增大。 - 框架长度从 `1.0219m` 增至 `1.35m`，位置增量与 `0.32 - 0.1576491` 一致。 - 电机..."
  },
  {
    "chunkId": "docs-yzj-parameter-visual-validation-10",
    "sourceDoc": "docs/yzj-parameter-visual-validation.md",
    "category": "parametric",
    "title": "YZJ 一体式顶升移载参数化、方向箭头与视觉验证 · 2026-07-12 最终验证结果",
    "tags": [
      "yzj",
      "parameter",
      "visual",
      "validation",
      "一体式顶升移",
      "载参数化",
      "方向箭头与视",
      "觉验证",
      "2026",
      "1.272m",
      "0.636m",
      "ban.4"
    ],
    "content": "### 静态、类型与构建 以下命令均以退出码 `0` 完成： ```bash node output/playwright/validate-yzj-static.mjs npx tsc -p tsconfig.json --noEmit --incremental false npm run build npm run build:yzj:visual ``` 静态校验结果：`ok = true`、`failures = []`、`transpileErrors = []`、`directionVisualsEnabled = true`。 ### 几何参数 - `chainLength: 1.828m → 3.1m` 时，左侧固定端漂移 `0`，右侧增长约 `1.272m`，主体中心右移约 `0.636m`。 - 整机长度变化时，`Ban.4` 与 `GT.3` 中心和长度保持不变。 - `chainWidth: 1.194m → 1.8m` 时，`Ban.4` Z 宽度约 `0.919m → 1.385m`，辊筒阵列覆盖约 `1.194m → 1.8m`。 - `platformPosition: -0.20m → +0.35m` 时，平台和辊筒阵列同步移动 `0.55m`。 - `0°/4..."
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
    "chunkId": "docs---4",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "scene_architecture",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 1. 第一期进度盘点",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "第一期进度盘"
    ],
    "content": "状态说明： - **已交付**：已实现，且在本地验收范围内通过。 - **保留原实现**：严格等价不成立，或连续无收益，已撤回或未启用。 - **候选关闭**：代码存在但默认 off，不计收益。 - **未开始**：尚未立项。 ### 1.1 Q0（已本地验收） | 项 | 状态 | 关键证据 | | --- | --- | --- | | L1 UI 分类轮询按需 | 已交付 | 管理器关闭时由 UI 触发的完整分类次数 34.5 → 0 | | L2 分类耗时 | 已交付（用户批准的安全替代：完整分类次数不变，只降每次耗时） | 新 policyContext 构造：getSources 累计 −10.63%、每次 −14.10%；六姿态 RGBA 零差异。净成员抵消、memo、物化三条路线已撤回 | | B1 numpy 像素处理 | 已交付 | 4,194,304 个分量 float/PNG 差 0 | | B2-探针 1024² 批次 + GPU 显存自适应缩批 | 已交付（CPU）；独显未验证 | 4096 探针 12.3 → 8.6 s；11 条故障注入通过 | | LD8 GI 资源 4 并发 + Bitmap | 已交付（合成夹具） | 8 图集、每请求 100 ms 延迟的夹具..."
  },
  {
    "chunkId": "docs---5",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "scene_architecture",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 2. 当前预算与上限推算",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "当前预算与上",
      "限推算"
    ],
    "content": "数据来源：工厂冻结版 B 的 60 秒正式窗口。FPS 6.8167，即约 409 帧。CPU 数据来自 62.5 秒的采样包络。下面按帧平均是粗略换算，目的是估算量级，**不是收益承诺**。 | 预算项 | 采样归属 | 按帧平均（约） | 当前合同下能否压缩 | | --- | ---: | ---: | --- | | getSources（91 次/60 s，每次 282.7 ms） | 22.98 s | 56 ms | 严格等价下已见顶 | | refreshSources 与绑定，扣除 getSources | 3.43 s | 8 ms | 同上 | | camera/render | 16.50 s | 40 ms | 只剩必要工作，已诊断止损 | | LED 外置脚本 observer | 5.09 s | 12 ms | 不允许改受保护脚本 | | telemetry 与运动箭头 | 2.01 s | 5 ms | 不是主因 | | GC | 2.95 s | 7 ms | 分配压力的结果，不单独优化 | 推算（只表示上限，实现后必须用 ABBA 实测）： 1. 如果分类工作从帧路径中基本移除（需要 D1 或 D2），每帧 CPU 约从 145 ms 降到 80 ms，CPU..."
  },
  {
    "chunkId": "docs---6",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "scene_architecture",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 3. 无需决策、可立即推进的工作（E 系列）",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "无需决策",
      "可立即推进的",
      "time_elapsed_ext",
      "gpu_disjoint_ext"
    ],
    "content": "### E1（P0）真实 GPU 帧时间测量 - **现状修正**：`canUseTimestampForTimerQuery=false` 不代表区间查询不可用，Babylon 9.12 已有 `TIME_ELAPSED_EXT` 回退。RTX 2070 SUPER 的独立探针可用；Intel UHD630 的空 counter 原因与工厂真实 GPU 分布仍需测量，不能把旧推断当结论。 - **方案**：在诊断构建中，用 `TIME_ELAPSED_EXT` 区间查询包住 `scene.render()`。区间查询不需要 timestamp 能力。每帧发起一次查询，延迟数帧读取，读取前检查 `GPU_DISJOINT_EXT` 标志，发生 disjoint 时丢弃该样本并计数。只用于诊断报告，不进入生产渲染循环。 - **价值**：判断去掉 CPU 瓶颈之后，T0 是否立刻变成 GPU 受限。这直接决定 D4 / B10 / 档位 B 的优先级。 - **验收**：工厂和至少一个小场景各取 60 秒的 GPU ms 分布，并记录 disjoint 丢弃率。若扩展在 Electron 中不可用，如实记为“不可用”。 ### E2（P0）补齐未覆盖场景的验证 1. **中型 GI 场景**：选一个..."
  },
  {
    "chunkId": "docs---7",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "twin_telemetry",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 4. 需要用户决策的突破路线（D 系列）",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "需要用户决策",
      "的突破路线",
      "datadriven"
    ],
    "content": "### D1（已批准，2026-10-24）调整“外部观察次数”契约 以下保留原决策背景；当前已按批准合同实施 N1/N2，仍保护数据值与有意副作用，N3 未开始。 - **原合同**：完整分类会读取外置脚本的 `dataDriven` 配置、运动 provider、节点和数组的 getter 与迭代器。原先要求这些读取的**次数、顺序和异常**都与原实现严格一致。这一条曾否决 L3（无消费者时不收集）、L4（增量缓存）、L5（合并窗口）、同轮 memo 等减量路线。 - **建议的新合同**：脚本**提供的数据值**和**有意的副作用**（修改场景、发出事件）保持契约；框架**读取配置的次数和时机**不再是契约（行业通常也不保证这一点）。脚本 getter 如果依赖被读取的次数，属于不受支持的写法，由 D3 的扫描器给出告警。 - **解锁的实施项**： 1. **N1（L3 重启）**：没有消费者时不收集分类，消费者出现时同步补一次完整收集。 2. **N2（L5 重启）**：连续失效在 250 ms 窗口内合并；管理器、烘焙、预检、定位类请求强制立即收集。依据是未分类的网格默认按动态处理，不会污染静态阴影缓存。 3. **N3（L4 重启）**：按“模型单元”缓存分类结果。依赖关系按第一期设..."
  },
  {
    "chunkId": "docs---8",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "scene_architecture",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 5. 路线图",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "路线图"
    ],
    "content": "| 阶段 | 内容 | 前置 | 阶段验收 | | --- | --- | --- | --- | | **S0 立即可做** | E1、E5（S2/R9/R3/B4）、E6、D3 扫描器 | 无 | GPU 分布报告；S2 推荐配置；CI 全绿；全部模型包的扫描报告 | | **S1 验证补齐** | E2-1 中型 GI 场景、E4 无损资产治理、E3 打开链路 trace | S0 的 E1 | GI 实测报告；资产报告；打开关键路径分解 | | **S2 合同突破** | D1（N1/N2/N3），或 D2；D3 的 LED 新修订 | 用户对 D1/D2/D3 做出决策；扫描器筛查通过 | 工厂 ABBA：getSources 累计、长任务、FPS、P95 显著改善；行为和像素一致 | | **S3 画质与 GPU** | D4 中经用户选择的项、D6 | E1 结论；S2 后的新瓶颈分布 | 每项单独截图和性能验收 | | **S4 硬件扩展** | E2-3 独显复测、R1 T1/T2 校准、B2-GPU 实测 | 独显可用 | 跨设备报告 | 执行规则沿用第一期： - 一次只引入一个可归因的变更； - 同一候选连续两次没有可复现净收益就停止； - 构建或单元测试通过，不能代替 AB..."
  },
  {
    "chunkId": "docs---9",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "scene_architecture",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 6. 待用户决策清单",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "待用户决策清"
    ],
    "content": "1. **D1 已批准（2026-10-24）**：“框架读取脚本配置的次数和时机不属于契约”，数据值和有意副作用仍受保护。N1/N2 已实现，N3 尚未开始；不重复索要该授权。 2. **D2**：若不接受 D1，是否采用模型包能力声明？ 3. **D3**：是否授权为工厂 LED 脚本制作优化版新修订（原版保留）？扫描器不需要授权，可以直接做。 4. **D4**：哪些画质选项进入实施？是否先等 E1 的 GPU 结论再决定？ 5. **D5**：工厂 Viewer 采用哪条验证路径？ 6. **E6**：第一期默认关闭的候选代码（LD5、LD6、动静合批）保留还是移除？ ---"
  },
  {
    "chunkId": "docs---10",
    "sourceDoc": "docs/全项目优化方案-第二期.md",
    "category": "scene_architecture",
    "title": "全项目优化方案（第二期）：进度盘点与突破路线 · 7. 保持关闭的路线（第二期不重启，除非 D1 明确解锁）",
    "tags": [
      "全项目优化方案",
      "第二期",
      "全项目优化方",
      "进度盘点与突",
      "破路线",
      "保持关闭的路",
      "第二期不重启",
      "freezeactivemeshes"
    ],
    "content": "- 净成员抵消（L2 原方案）、同轮 policy/source memo、F1/F2 行物化、descriptor-only 枚举、Set 惰性分配、字节比较展开。 - 不经声明自动推断脚本纯度；按 frameId 缓存世界矩阵；全局 `freezeActiveMeshes`；改变 render group 排序。 - L8 灯光范围裁剪（原生 API 反例）、L9 同半径合层（像素差）。 - B2 图集合批（两次负收益）。 - LD5/LD6 的现有候选：在新的语义边界被批准之前保持关闭。 - 丢弃或合并 MQTT 消息、降低脚本、箭头或 LED 的刷新率。 其中 L3/L4/L5 与 memo 类路线在 D1 获批后按 N1–N3 重新设计，不复用旧候选代码。 ---"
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
    "chunkId": "docs---4",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "hybrid_lighting",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 2. 光照（运行时分类、GI 与灯光）",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "运行时分类",
      "lightingmanageropen",
      "getlightingbakeruntimeerror",
      "getlightingruntimediagnostic",
      "peek"
    ],
    "content": "### L1（P0）UI 分类轮询改为按需 - **位置**：`src/editor/panels/scene-view/useSceneLightingPreview.ts:184-197`。 - **证据**：定时器每 400 ms 调用 `runtime.getLightingClassification()`，与 `lightingManagerOpen` 无关；分类脏时会同步触发一次全量收集。工厂 95 次全量收集中 37 次由此触发。 - **方案**： 1. 定时器只在 `lightingManagerOpen` 为真，或当前选中对象的 Inspector 正在显示“烘焙与阴影”摘要时运行； 2. `getLightingBakeRuntimeError` / `getLightingRuntimeDiagnostic` 这类只读状态保留轮询，但改用不触发收集的只读查询（若当前实现会触发收集，需拆出 `peek` 版本）； 3. Inspector 摘要改为只查询选中实体：新增按实体 ID 返回缓存条目的接口，缓存过期时显示“待刷新”，不强制全量收集。 - **可行性**：纯 UI 订阅条件变更，不改运行时语义；管理器打开时行为与现在一致。 - **风险/回退**：管理器打开瞬间分类..."
  },
  {
    "chunkId": "docs---5",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "hybrid_lighting",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 3. 阴影",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "阴影",
      "hybridshadowmeshstate.refresh",
      "updateflag",
      "uniqueid",
      "dynamictexture"
    ],
    "content": "### S1（P1）混合阴影静态签名改为数值比较 - **位置**：`HybridShadowCache.ts:86-138`（`HybridShadowMeshState.refresh`）。 - **证据**：每帧对每个静态投射体构造一个由世界矩阵 16 个分量、几何版本、顶点/索引数和全部 subMesh 材质字段拼成的字符串，再与上次字符串比较。静态投射体达到数千时，这是持续的字符串分配和 GC 压力。 - **方案**： 1. 每个网格保存一份 `Float64Array(16)` 矩阵快照，先比较矩阵的 `updateFlag`，变化时再逐分量比较； 2. 材质部分改为结构化的数值/引用元组缓存：`uniqueId`、alpha、裁剪模式等逐字段比较；`DynamicTexture` 仍按帧失效（保留 113-114 行语义）； 3. 先比较几何版本和可见性等廉价字段，任一变化即判定改变，不必继续比较其余字段； 4. `computeWorldMatrix(geometryChanged || !mesh.isSynchronized())` 保持不变（同一 renderId 的修正逻辑需要它）。 - **验收**：判定结果与原字符串方案逐帧一致（新增等价性测试，覆盖矩阵、透明裁剪、动..."
  },
  {
    "chunkId": "docs---6",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "hybrid_lighting",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 4. 烘焙（Blender/Cycles 离线管线）",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "烘焙",
      "blender",
      "cycles_bake.py",
      "probes.json",
      "905-923",
      "save_rgbm",
      "1056-1064"
    ],
    "content": "当前链路：Editor 捕获静态输入（二进制几何附件 + JSON 清单）→ 独立 Blender factory-startup 进程执行 `cycles_bake.py` → 输出 RGBM PNG 图集、逐网格几何 JSON、`probes.json` → 校验后写入 `Assets/LightingBakes/<任务>/`。 ### B1（P0）用 numpy 向量化像素处理 - **位置**：`cycles_bake.py:886-898`（间接光与环境两遍结果合并）、`905-923`（`save_rgbm`）、`1056-1064`（探针像素读取）。 - **证据**：2048² 图集有 1,677 万个 float 分量，`save_rgbm` 用 Python 生成器求最大值后再逐像素编码，合并阶段也逐像素循环。单张图集的 Python 循环就是秒级到数十秒级；工厂 42 张图集时累计为分钟级。 - **方案**：Blender 自带 numpy。`image.pixels.foreach_get(np_array)` 读入 `float32` 数组后：合并用 `np.maximum(a + b, 0)`；RGBM 编码用向量化的 `max/ceil/divide`；探针用切片求..."
  },
  {
    "chunkId": "docs---7",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "model_optimization",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 5. 加载",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "加载",
      "ktx2decoder",
      "babylon.ktx2decoder.js",
      "jsdecodermodule",
      "defaultnumworkers",
      "release-cache-manifest.json"
    ],
    "content": "### LD1（P1）KTX2 改为 Worker 转码 - **位置**：`localDecoderConfiguration.ts:35-36`（`DefaultNumWorkers = 0`，`jsDecoderModule: ''`，通过全局 `KTX2DECODER` 在主线程解码）。 - **方案**：把 `@babylonjs/ktx2decoder` 包中的 worker 用解码器 JS（`babylon.ktx2Decoder.js`，需按 9.12 包内实际文件名核对）复制到 `public/babylon-decoders/ktx2/`，设置 `jsDecoderModule` 为本地 URL，`DefaultNumWorkers` 设为 `min(4, hardwareConcurrency/2)`。同时核对 `file://` 和 Viewer 的 CSP/Service Worker 缓存清单，确保新文件被纳入 `release-cache-manifest.json`。 - **验收**：KTX2 环境 GLB 打开时主线程长任务下降；`test:scene-loading`、Viewer 离线缓存 smoke 通过；禁止回退到公共 CDN 的约束保持不变。 ### ..."
  },
  {
    "chunkId": "docs---8",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "cad_units",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 6. 渲染",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "渲染",
      "maxtexturesize",
      "maxtexturesimageunits"
    ],
    "content": "### R1（P1）GPU 能力分级与画质档 - **方案**：首次启动时用以下信息判定 T0/T1/T2，并缓存结果：`engine.getGlInfo().renderer`、`getCaps()`（`maxTextureSize`、`maxTexturesImageUnits`）、以及一次短时离屏基准测试（固定场景渲染 N 帧）。 - **用途**：只用于开启增强档（S3、L10），以及在管理器中给出建议。默认值不变，不因为判定为 T0 就自动降低画质（降低画质属于档位 B，需用户显式选择）。 - **验收**：判定结果写入诊断报告；在不同显卡上的判定合理。 ### R2（档位 B，默认关闭）编辑器空闲降帧 - **方案**：同时满足以下条件超过 N 秒时，把帧率降到 10–15 fps：无指针/键盘输入、相机静止、无活动动画和动画组、MQTT 未连接或运行预览未开启、没有视频或大屏动态内容、没有加载任务。任一条件被打破立即恢复全帧率。 - **说明**：之前审计以“唤醒条件不完整”为由没有采用（第 16 节）。本方案把它作为显式选项，并列出完整的唤醒条件；运行预览和 Viewer 不启用。 ### R3（P2，有条件）画布不透明 - **位置**：`createEngine.ts:402-..."
  },
  {
    "chunkId": "docs---9",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "scene_architecture",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 7. 诊断与度量",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "诊断与度量",
      "ext_disjoint_timer_query_webgl2",
      "sceneperformancemonitor"
    ],
    "content": "| 编号 | 内容 | 说明 | | --- | --- | --- | | M1 | 在 Electron 中验证 GPU 计时扩展 `EXT_disjoint_timer_query_webgl2` 是否可用 | 当前所有报告中 GPU 时间都是 null。在诊断构建中试验 Chromium 开关；若扩展仍不可用，保持 null，不编造数据 | | M2 | 按渲染 pass 计数 | 阴影每级联/每个立方面的绘制数、GlowLayer 数及其绘制数、后处理 pass 数、GI 代理数，纳入 `ScenePerformanceMonitor` | | M3 | 每项优化提供内部开关 | 用于同一构建内的 A/B 对比；默认值由验收结论决定 | | M4 | 采样口径 | 沿用 P2-C：固定场景、相机、分辨率、MQTT 回放；ABBA 排列；有效 FPS 与 P50/P95/P99 分别计算；采样期间不并行构建或测试 | | M5 | 烘焙耗时分段 | 在任务历史中记录 UV 展开、装箱、每次 bake 调用、像素处理、写盘、探针各阶段的耗时，供 B1/B2 对比 | ---"
  },
  {
    "chunkId": "docs---10",
    "sourceDoc": "docs/全项目渲染光照烘焙加载优化方案.md",
    "category": "scene_architecture",
    "title": "全项目渲染、光照、烘焙与加载优化方案 · 8. 分期路线图",
    "tags": [
      "全项目渲染光照烘焙加载优化方案",
      "全项目渲染",
      "光照",
      "烘焙与加载优",
      "化方案",
      "分期路线图"
    ],
    "content": "| 阶段 | 项目 | 前置 | 阶段验收 | | --- | --- | --- | --- | | **Q0 速赢** | L1、L2、B1、B2-探针、LD8、S1 | 无 | 工厂回放全量分类次数和长任务累计下降；烘焙耗时下降；GI 资源加载耗时下降；全部既有测试通过 | | **Q1 主要收益** | L3、L4（先影子模式）、L5、L6、L8、L9、B2-图集、B3（需确认默认值）、B6、B7、LD1、LD5、LD6、LD7、R1 | Q0 完成，L4 影子校验零差异 | 工厂与展会场景同条件 FPS/P95/长任务对比；GI 场景 Draw Call 与显存对比；Viewer 首帧与传输字节对比 | | **Q2 有条件 / 研究** | L7、L10、S2、S3、B4、B5、B8、B9、B10、LD2、LD3（需决策）、R3、R4、R5、R9 | Q1 指标稳定 | 每项单独立项验收 | | **档位 B（默认关闭）** | S4、B9、LD2-B 档、R2、R6、R7、R8 | 用户显式启用 | 截图验收与业务验收 | | **P3 研究** | B11、B12、LD4 | 研究结论 | 输出研究报告，不承诺上线 | 每个阶段内一次只引入一个可归因的变更，先单独验证，再组合。同一..."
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
    "chunkId": "docs---4",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 3. 烘焙后的性能收益如何判断",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "烘焙后的性能",
      "收益如何判断"
    ],
    "content": "### 3.1 收益的成立条件 实际净收益应按下式理解，不能提前给出百分比： `净节省 = 被真正移除的实时成本 − 新增贴图/几何/材质/探针/有效性维护成本` 其中 CPU 与 GPU 可能并行工作，端到端帧耗时通常受较慢的一侧、同步等待和长任务限制，不能把所有计时简单相加。 | 场景瓶颈 | 当前 GI 烘焙的预期影响 | 应对方向 | | --- | --- | --- | | CPU：大量 Mesh、分类、业务脚本、矩阵更新 | 通常不能直接解决；GI 生效后还要维护源对象状态 | 优先按实际采样确定热点，再处理分类失效、派生对象规模和探针更新。 | | GPU：频繁绘制静态阴影 | 静态阴影缓存可能有效 | 固定 GI 开关，单独比较缓存的命中、重绘和渲染目标耗时。 | | GPU：复杂实时光照 | 只有确实减少对应运行时计算才可能改善 | 当前混合路径保留直接光，不承诺通用提速。 | | 显存或系统内存紧张 | 新增图集和派生几何可能恶化 | 先建立总驻留预算、限制同时加载量，再考虑更多光照资产。 | | 原本只有简单环境光、没有实时 GI | 主要是增加画面表现，可能付出额外成本 | 将其作为画质选项评估，明确目标机器可承受的成本。 | Babylon.js 官方明确说明，静态世界..."
  },
  {
    "chunkId": "docs---5",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 4. 大场景崩溃：证据、优先级及不能下的结论",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "大场景崩溃",
      "证据"
    ],
    "content": "### 4.1 已保存的相关历史案例 来源：完整环境失败报告、对应内存调查。以下为历史观察，本次没有重跑。 | 指标 | 历史值 | 说明 | | --- | ---: | --- | | 捕获网格 / 三角面 | 798 / 866,611 | 不能据此推导所有 86 万面场景均会失败；材质分组、属性和纹理不同，内存差异很大。 | | 输入数值估算 | 269,747,432 B，约 257.25 MiB | 不是总堆内存，也不含所有中间对象。 | | 二进制几何 | 259,252,608 B，约 247.24 MiB | 几何已经是二进制，不能再归因为“几何全量 Base64”。 | | 唯一捕获纹理 | 151 个 PNG URL；PNG 合计 139,648,760 B | Base64 主要存在于材质 PNG URL，字符串占用及传输副本不能直接按字符数等同堆字节。 | | 首次捕获堆观察值 | 1,172,573,655 B，约 1.09 GiB | `performance.memory.usedJSHeapSize` 采样值。 | | 预检 IPC 后堆观察值 | 1,553,108,266 B，约 1.45 GiB | 不是 renderer 的全部 OS 工作集。 | | 失..."
  },
  {
    "chunkId": "docs---6",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 5. 详细处理方案",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "详细处理方案",
      "maxtexturemib",
      "texelspermeter"
    ],
    "content": "以下为待实施建议，未在本次改动产品。优先处理用户报告的早期失败路径，再处理后端与应用阶段。参数示例用于形成可讨论的设计，不冒充已测安全阈值。 ### 5.1 立即缓解与事故分型 **操作建议：** - 对已知会失败的工程，停止反复点击预检/开始；先正常保存并保留原有效结果及任务日志。必要时正常重启编辑器回收旧会话资源，不强制清除工程缓存或杀掉所有 Blender/Node 进程。 - 不把增大 `maxTextureMiB` 或 JS 堆上限作为首选修复；前者只放宽纹理准入，可能把后续峰值推得更高，后者可能把单进程失败变成系统内存压力。 - 对“尚未进入计算”的案例，切换 CPU/GPU、降低 samples 不作为主要应对。降低 `texelsPerMeter` 可以减少输出图集需求，但通常不会减少输入模型和原材质纹理的捕获量。 - 如必须先交付部分效果，可在独立场景副本中明确减少接收范围，其他静态物体仍作为遮挡/反弹输入；这可能减少 UV/图集成本，**不保证减少前端输入捕获**。不得静默丢弃非接收物体或把局部成功算作完整场景完成。 - “新进程直接开始、不先点显式预检”只作为受控诊断的临时路径，正式开始仍须经过服务端校验；历史上该路径也没有完成全场景，不能推荐为已修复方案。 **事故信息与判..."
  },
  {
    "chunkId": "docs---7",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 6. 实施顺序与可观察的完成条件",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "实施顺序与可",
      "观察的完成条"
    ],
    "content": "| 顺序 | 工作项 | 完成判据 | 当前状态 | | --- | --- | --- | --- | | 1 | 事故分型及捕获前诊断 | 能区分 renderer OOM、长任务阻塞、GPU 退出、Blender 错误；重型操作前已有 job 记录 | 本次已定位优先路径；本次事故证据仍缺。 | | 2 | 轻量预检和准入 | 不完整捕获即可拒绝明显超预算；用户看到对象与原因 | 待实现。 | | 3 | 有界捕获、纹理字节暂存和 IPC | 减少全量副本，限制在途字节，完整保持属性和校验 | 部分基础已有；端到端有界流程待实现。 | | 4 | 后端预算、生命周期和恢复 | 全流程可取消、可说明失败、不破坏原结果 | 局部保护已有；总预算和 checkpoint 待完善。 | | 5 | 按字节加载和候选准入 | 解码/上传/新旧结果峰值受控 | 当前有事务回滚与最多 4 并发；按字节预算待实现。 | | 6 | 独立测量净收益 | 生成、加载、稳态分开记录；不以小样代替完整场景 | 当前缺用户场景的完整烘焙前后对照。 | 对这次“计算前崩溃”，优先级 1–3 是主要修复路线；4–5 防止把故障推到后续阶段。第 6 项回答是否值得在目标机器启用，而不是预设“烘焙必然提高 FPS”。"
  },
  {
    "chunkId": "docs---8",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 7. 后续如何得到可信的性能与稳定性结论",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "后续如何得到",
      "可信的性能与",
      "sceneinstrumentation",
      "engineinstrumentation"
    ],
    "content": "本节是后续实施时使用的最小测量口径，不表示本次已经执行。不要先铺开全量回归或反复触发已知大场景崩溃。 ### 7.1 运行性能对照 建立两个独立加载状态：A 为同场景未应用 GI，B 为成功应用 GI；相同硬件、分辨率/DPR、镜头路线、业务回放、灯光、阴影缓存、后处理和资源版本。说明 A/B 画面差异是功能增加，不据此声称同等画质下的理论极限收益。 “查看烘焙前”只能辅助效果比较，不能替代干净加载的 A。静态阴影缓存另用固定 GI 的对照确认，避免把其收益记到烘焙。 先完成一次可用性检查，再进行事先确定的计时窗口（例如预热后 60 秒、ABBA 顺序；不是产品承诺）。分别记录： - 固定墙钟窗口 FPS、帧间隔 P50/P95/P99 和长任务；保留窗口边界停顿。 - CPU 场景/脚本/光照维护时间、GPU 帧时间、绘制调用、阴影重绘/命中数。 - JS heap、ArrayBuffer/external、进程 RSS/提交量、已知纹理/几何驻留量；GPU 空闲显存不可用时记未知。 - 冷加载时间、首次应用峰值与稳态峰值，不能用一项改善掩盖另一项恶化。 Babylon.js 的 `SceneInstrumentation`、`EngineInstrumentation` 可提供相关计数；GPU..."
  },
  {
    "chunkId": "docs---9",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "hybrid_lighting",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 8. 代码与材料索引",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "代码与材料索",
      "preflightlightingbake",
      "bakelighting",
      "ipcrenderer.invoke",
      "bake_irradiance",
      "collect_export_geometry",
      "probe_batch_plan"
    ],
    "content": "代码位置以本次读取版本为准，后续修改可能使行号漂移；符号名为主要定位依据。历史记录用于说明已观察现象，不能代替当前源码或事故证据。 | 编号 | 位置 | 关键依据 | | --- | --- | --- | | S1 | EnvironmentAndSkyboxController.ts | `preflightLightingBake` / `bakeLighting`，预检与开始分别捕获，等待结果后应用。 | | S2 | lightingRuntimeCapture.ts、lightingGeometry.ts | 捕获全部可见静态输入；逐 primitive 属性复制；纹理读回和 PNG/Base64。 | | S3 | sceneLightingBakeBinary.ts、preload.ts | 二进制、URL 字典、解码数组和 `ipcRenderer.invoke`。 | | S4 | cycles_bake.py | `bake_irradiance`、`collect_export_geometry`、`probe_batch_plan`、`main`。 | | S5 | BakedLightingMaterialPlugin.ts | RGBM/探针采样及 PBR 间接光注..."
  },
  {
    "chunkId": "docs---10",
    "sourceDoc": "docs/数字孪生编辑器烘焙性能与大场景稳定性评估.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器烘焙性能与大场景稳定性评估 · 9. 2026-10-26 授权整改后的状态",
    "tags": [
      "数字孪生编辑器烘焙性能与大场景稳定性评估",
      "数字孪生编辑",
      "器烘焙性能与",
      "大场景稳定性",
      "评估",
      "2026",
      "10"
    ],
    "content": "用户授权“按照方案执行整改”，并指定使用工厂场景验收。以下是修改后的状态，第1–8节仍保留整改前分析，不能混用两个时间点。 | 环节 | 已落实的修改 | 已取得的证据与限制 | | --- | --- | --- | | 预检 | 改为计数、包围盒、材质与纹理尺寸的轻量准入；未知面积不显示成零 | 独立检查确认无像素/顶点读回；完整工厂在原配置下完成检查并明确拒绝超限探针 | | 捕获与IPC | 先建任务；逐primitive紧凑导出实际引用顶点，保留全部属性数值与三角顺序；PNG直接传字节；4MiB分块确认、SHA去重与暂存 | 两primitive角点逐值相同；真实桌面23表面完成捕获、正式IPC、Cycles和场景应用 | | 阶段预算 | 分配前检查单项临时空间、JS堆余量、附件总量及后端估计；运行中检查系统余量与Blender峰值；CPU回退重新准入 | 能把部分超限情况变成明确错误；不能保证采样间隙不会出现更高峰值，HDR/EXR解码驻留与真实显存仍未知 | | 恢复 | 已完成图集、几何、探针按输入/源文件/脚本/引擎/设备及UV布局校验后复用；释放图集临时像素数组 | 七表面CPU样本两次产生的9个资产SHA相同，第二次命中恢复；UV构建仍重做，不代表大场景耗时按同比例下降 |..."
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
  },
  {
    "chunkId": "docs---4",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 3. 统一性能基线与定位方法",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "统一性能基线",
      "与定位方法"
    ],
    "content": "### 3.1 基准场景和运行条件 选择三类实际场景：常用业务场景、大量同源模型/阵列场景、大型环境与持续动作混合场景。记录场景文件哈希、模型版本、实体数、真实 Mesh 数、合批数、活动设备数、货物数和人物资源，确保对照测试使用相同内容。 固定 CPU/GPU、驱动、内存、电源模式、硬件 renderer、显示刷新率、窗口 CSS 尺寸、drawing buffer 尺寸、DPR、相机路线、阴影/效果、数据频率。编辑态、普通运行、性能运行、独立 Viewer、嵌入宿主 Viewer 分开记录，不将不同运行形态混为一组。 加载缓存至少区分：新进程、空应用资源缓存、已有磁盘资源缓存、同 Runtime 容器复用、跨 Runtime 重开。现有脚本的 cold 主要指隔离应用缓存；没有清空 OS 文件缓存时，不能称为物理冷缓存。 建议探索阶段先采集 3 次冷资源打开、10 次重复打开以定位大项；正式端到端 P95 至少使用 30 次独立打开并披露样本量，必要时继续增加。动作/漫游每组先完成资源准备和稳定预热，再采集不少于 60 秒、至少 3 轮配对数据；首次动作和首次人物加载单独记录，不能被预热样本掩盖。 ### 3.2 指标口径 | 指标层 | 必须记录 | 解释与限制 | | --- | --- ..."
  },
  {
    "chunkId": "docs---5",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 4. 编辑器打开场景速度优化",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "编辑器打开场",
      "景速度优化",
      "scenerenderreadiness.ts"
    ],
    "content": "### 4.1 保持现有调用链 ```mermaid flowchart TD A[打开中台项目] --> B[确认当前工程及版本 / 下载与物化 / 保护本地差异] B --> D[读取场景并创建场景会话] C[打开本地文件或最近场景] --> D D --> E[初始资源索引与启动门控] E --> P{是否未配置中台的本地场景} P -->|是| H[恢复天空盒 / 图片 / 脚本及其他依赖] 该图描述依赖关系，不要求把独立阶段串行化。普通项目目录入口当前进入空白场景，不能为提速改成自动打开旧场景；其后显式打开场景才进入对应文件加载路径。场景准备后的全库后台同步继续遵循既有规则，不能冒充当前引用资源已同步完成，也不能静默取消它。 关键定位：`HomePage.tsx:426`、`src/App.tsx:78`、`editorStore.ts:5643/5687`、`ProjectPanel.tsx:982`、`SceneViewPanel.tsx:1779/1888/1916`，最终以 `sceneRenderReadiness.ts` 的就绪契约收口。 ### 4.2 分项方案 | 编号/优先级 | 实施内容 | 风险控制与验收 | | --- | --- | --- | | O1 / P..."
  },
  {
    "chunkId": "docs---6",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "parametric",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 5. FPS 提升与场景运行优化",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "fps",
      "提升与场景运"
    ],
    "content": "### 5.1 降低 CPU 重复工作 1. **优先测量剩余全量同步。** 现有 `syncSelection()` 和 `syncModelParameters()` 已是局部路径；继续定位不必要的 `SceneRuntime.sync()`、层级扫描、包围盒重算、参数组检索和模型呈现刷新。按实体/模型版本失效，保留未知变更回退全量同步的路径。 2. **复用运行时注册表。** 用模型增删、替换、异步 ready、变体/代理变化维护宿主集合，降低每帧重复数组/条目分配。注册表必须有明确生命周期和失效来源，不能仅以实体数量相同判断内容不变。 3. **只冻结确认静态的内容。** 环境已有冻结与静态阴影策略，重点核查是否重复冻结/解冻和错误失效。移动实体、脚本节点、骨骼、Morph、货物、告警染色和交互材质保持可更新。材质或矩阵冻结必须配套精确解冻路径，不能直接对整个可编辑/漫游场景 `freezeActiveMeshes()`。Babylon 官方明确说明冻结会阻止相应更新，应依据对象生命周期使用：场景优化文档。 4. **降低只读监控与 UI 成本。** 当前编辑器监控创建处未显式关闭详细 GPU 工作量收集，而 `sample()` 会扫描活动 Mesh、材料、包围盒并生成排序结果。先测采样..."
  },
  {
    "chunkId": "docs---7",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 6. 手动漫游与人物模型优化",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "手动漫游与人",
      "物模型优化"
    ],
    "content": "### 6.1 已确认的实现与候选热点 现有漫游已经按碰撞类别选择局部三角、AABB 与 thin instance 代理；已有有界代理池、邻域筛选、地面射线快路径和人物加载代次保护。默认无骨骼人物已使用 GPU Morph Target，不应误写为“当前每帧 CPU 重建人物顶点”。 以下代码能确认存在重复工作或生命周期风险，但其对真实 FPS 的贡献尚待实测： | 候选 | 源码依据 | 验证预测 | | --- | --- | --- | | 静态环境重复建索引 | `ManualRoamRuntime.ts:1186` 周期调用 `captureScene(scene.meshes)`；`ManualRoamLocalTriangleCollider.ts:99/116` 调用 `indexMesh(mesh, false)`，绕过已有变化判断 | 静态环境、人物静止时仍有索引重建；增大环境三角数会扩大对应周期尖峰 | | 邻域代理反复分配/上传 | `ManualRoamLocalTriangleCollider.ts:119/346` 刷新邻域并重新构造顶点/索引/法线及应用到 Mesh | 邻域内容不变时仍有分配和上传；复用后对应成本下降 | | 射线仍遍历大量 Mesh | `Ma..."
  },
  {
    "chunkId": "docs---8",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "twin_telemetry",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 7. 数据接入与开启动作后 FPS 下降分析方案",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "数据接入与开",
      "启动作后",
      "devicetelemetry.ts"
    ],
    "content": "### 7.1 现有数据与动画链路 ```mermaid flowchart LR A[MQTT / Electron IPC] --> B[报文解析 / 字段映射] B --> C[时序与重复判定 / 遥测 Store] C --> D[渲染前帧入口] D --> E[逐驱动组准备候选 / 绑定 / 上下文比较] E --> F[上下文变化时注入 / 脚本 onUpdate] F --> G[既有 Stacker / Conveyor / RGV 驱动与货物运动] 主要定位：`src/runtime/mqtt/` 接收与 `deviceTelemetry.ts` 数据归一化；`SceneRuntime.ts:867/4872` 帧入口；`SpecializedTelemetryRuntime.ts:382/404/570` 候选与上下文；`SceneRuntime.ts:4953/7430/7443` 脚本/阵列外围。 现有候选缓存、绑定缓存、标量签名、复杂值兼容比较、诊断去重、脚本编译共用和输送线邻接/行程缓存继续保留。缓存命中后仍可能有多次宿主集合扫描：`SceneRuntime.ts:874` 的 `collectModels()` 每次重建数组/条目；不同驱动组准备和其他扫描路径仍有开销..."
  },
  {
    "chunkId": "docs---9",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "scene_architecture",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 8. 分阶段实施计划",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "分阶段实施计",
      "sceneruntime"
    ],
    "content": "### 8.1 里程碑、工作量与交付物 工期为方案级估算，以真实业务资源、目标机器和可重放数据可用为前提；基线完成后按热点裁剪任务。不要求所有候选优化都实现，只实施有收益且不破坏行为的项。 | 阶段 | 工作内容 | 依赖与并行 | 预计工作量 | 阶段交付与退出条件 | | --- | --- | --- | --- | --- | | M0 基线与归因 | 统一指标、打开时间线、逐帧采集、动作/漫游回放，评估监控扰动 | 后续全部依赖；可并行准备场景资产和验收轨迹 | 2–3 人日 | 基线报告、可复现操作/命令、资源清单、热点排序；明确每项收益目标 | | M1 打开链路 | O2–O6 按关键路径选择，先事务去重/准备，再缓存预算/并发调参 | M0 后；可与独立漫游文件并行 | 4–6 人日 | 冷/重复打开对照，资源和首帧契约通过，取消/项目切换无污染 | | M2 FPS 与场景 | 差量同步、监控开销、裁剪/提交调优、静态失效治理 | M0 后；与 M4 的 `SceneRuntime` 修改串行合入 | 3–5 人日 | 全景/局部/旋转/编辑交互完整画面对照，CPU/GPU 各自瓶颈得到解释 | | M3 漫游与人物 | 优先 R1/R2，再按证据执行查询、人物加载与生命周期优..."
  },
  {
    "chunkId": "docs---10",
    "sourceDoc": "docs/极致性能优化方案.md",
    "category": "publish_history",
    "title": "数字孪生编辑器极致性能优化方案与实施计划 · 9. 验证计划与现有工具",
    "tags": [
      "极致性能优化方案",
      "数字孪生编辑",
      "器极致性能优",
      "化方案与实施",
      "计划",
      "验证计划与现",
      "有工具",
      "--executable",
      "--timeout"
    ],
    "content": "以下命令为**后续实施时选择执行的工具**，本次文档编写未运行。纯文档不需要构建；代码修改后只运行受影响范围的回归，再按影响面扩展。 | 范围 | 已有入口 | 证明范围 | | --- | --- | --- | | 打开与加载 | `npm run test:scene-loading`、`npm run test:local-scene-recovery`、`npm run test:unified-model-sync` | 资源事务、缓存、取消、脚本/天空盒和就绪契约，不直接证明真实打开速度 | | 中台真实项目 | `node scripts/smoke-real-project-loading.mjs --url <中台地址> --project <项目名称> --cold 3 --warm 10 --profile` | 独立临时工作区的实际打开、CPU 与资源阶段；可用 `--executable` 验证指定安装产物，按场景设置 `--timeout` | | 本地真实场景 | `node scripts/smoke-scene-open-performance.mjs <完整场景路径> <报告路径> 2` | 真实 Electron 打开、首帧与资源状态；前置构建和参数以脚本说..."
  }
];
