# ZENDING 3D EDITOR & 数据中台：Babylon 4K 核显优化与 UE5 旗舰双轨使用手册

> **适用版本**：`babylon-3d-plus`（阶段一 4K 核显优化 & 阶段二 UE5 旗舰双轨）+ `central-data-platform`（Flyway `V109` UE5 双轨调度与 GPU 节点池）  
> **适用对象**：数字孪生场景编辑人员、大屏设计人员、现场部署与运维工程师、二次开发工程师  
> **相关参考**：[ue5-runtime/README.md](../ue5-runtime/README.md) · [混合光照指南](./hybrid-lighting.md) · [模型运行时优化](./babylon-model-runtime-optimization.md)

---

## 目录

- [概述与核心价值（通俗版 + 架构总览）](#概述与核心价值通俗版--架构总览)
- [第一部分：Babylon 4K 核显优先性能与画质调优指南](#第一部分babylon-4k-核显优先性能与画质调优指南)
  - [1.1 三套工业展厅精修光照预设](#11-三套工业展厅精修光照预设)
  - [1.2 三档运行策略与核显自适应保帧机制](#12-三档运行策略与核显自适应保帧机制)
  - [1.3 性能 HUD 诊断指标逐项解读](#13-性能-hud-诊断指标逐项解读)
  - [1.4 DIST 静态环境空间分块优化与发布/导出操作](#14-dist-静态环境空间分块优化与发布导出操作)
- [第二部分：UE5 旗舰版场景包导出与像素流部署指南](#第二部分ue5-旗舰版场景包导出与像素流部署指南)
  - [2.1 零 UE5 依赖导出 UE5 Scene Bundle](#21-零-ue5-依赖导出-ue5-scene-bundle)
  - [2.2 导出产物结构与坐标/资产换算契约](#22-导出产物结构与坐标资产换算契约)
  - [2.3 渲染服务器导入模板与 Pixel Streaming 2 部署](#23-渲染服务器导入模板与-pixel-streaming-2-部署)
  - [2.4 独立像素流壳页 ue5-player 部署与自动回退](#24-独立像素流壳页-ue5-player-部署与自动回退)
- [第三部分：数据中台双轨调度与 GPU 节点池运维指南](#第三部分数据中台双轨调度与-gpu-节点池运维指南)
  - [3.1 数据库表结构（V109）与后端接口全览](#31-数据库表结构v109与后端接口全览)
  - [3.2 项目级「UE5 旗舰双轨调度」配置步骤](#32-项目级ue5-旗舰双轨调度配置步骤)
  - [3.3 GPU 渲染节点池管理与并发席位租约机制](#33-gpu-渲染节点池管理与并发席位租约机制)
- [第四部分：大屏设计器与运行态一键切换操作指南](#第四部分大屏设计器与运行态一键切换操作指南)
  - [4.1 大屏设计器双轨策略配置](#41-大屏设计器双轨策略配置)
  - [4.2 大屏运行态右上角毛玻璃一键切换实操](#42-大屏运行态右上角毛玻璃一键切换实操)
  - [4.3 自动降级兜底场景实战说明](#43-自动降级兜底场景实战说明)
- [第五部分：硬件选型建议、联调实测边界与常见问题 FAQ](#第五部分硬件选型建议联调实测边界与常见问题-faq)
  - [5.1 硬件选型建议](#51-硬件选型建议)
  - [5.2 本轮联调实测通过项与验证边界声明](#52-本轮联调实测通过项与验证边界声明)
  - [5.3 高频运维与使用排障 FAQ](#53-高频运维与使用排障-faq)

---

## 概述与核心价值（通俗版 + 架构总览）

### 一句话看懂「双轨渲染架构」

做数字孪生项目时，大家最常遇到一个两难问题：
- **日常监控席位多、设备普通**：值班室几十台电脑或 4K 一体机大多只有核显（如 Intel UHD 630），只要打开网页就得稳稳运行，不可能给每台电脑都配一块万元独显。
- **重要展厅汇报要电影级画质**：领导视察或大屏主展厅汇报时，希望看到 Unreal Engine 5（Lumen 全局光照 + Nanite 微多边形）级别的写实光影，但单台 GPU 服务器能同时推流的并发路数非常有限。

**「双轨架构」把这两件事彻底打通，做到「一套工程资产，两条运行轨道，随时一键切换，永不断屏兜底」**：

| 对比维度 | 轨道 A：Babylon 4K 普惠网页轨（默认常驻） | 轨道 B：UE5 旗舰像素流轨（按需点亮） |
| --- | --- | --- |
| **定位与通俗理解** | 像「轻装高速公交」：零服务端 GPU 成本，任何电脑/大屏机打开浏览器就能稳跑 | 像「影院级云端专列」：由后端 RTX GPU 服务器实时渲染 4K 画面并通过 WebRTC 推送到浏览器 |
| **客户端硬件要求** | 普通核显 PC / 4K 一体机即可（自动开启 4K 像素预算封顶与核显稳帧） | 仅需浏览器具备硬件视频解码能力，渲染算力全在云端 GPU |
| **并发承载能力** | 近乎无限（取决于静态资源带宽） | 受 GPU 节点池并发席位限制（通常单卡 1～4 路，由中台租约精准调度） |
| **大屏交互协议** | 原生支持 `zending.digital-twin.bridge` v1（资产聚焦、区域视角、巡检、地理定位等） | 100% 兼容同一套 `zending.digital-twin.bridge` v1 协议（大屏业务零改造） |
| **典型使用场景** | 日常生产监控、多终端值班室、外网/公网高并发访客 | 展厅主屏接待、领导视察汇报、高写实园区/厂房展示 |
| **兜底容错能力** | 自身具备 FPS 智能守护器 L0/L1/L2 自动稳帧 | 席位满载（`CAPACITY_FULL`）、无健康节点（`NO_HEALTHY_NODE`）或信令超时，自动无缝切回 Babylon 网页轨 |

### 全链路架构流程图

```mermaid
flowchart LR
    subgraph Editor["1. ZENDING 3D EDITOR（桌面编辑端）"]
        E1["工业展厅光照预设 & 4K HUD 调优"]
        E2["发布到数据中台 / 导出离线部署包"]
        E3["DIST 20m 空间分块合批 + 默认 balanced 档"]
        E4["导出 UE5 Scene Bundle（零 UE5 依赖）"]
        E1 --> E2
        E2 --> E3
        E2 --> E4
    end

    subgraph UE5Server["2. 云端 UE5 GPU 渲染节点（可选）"]
        U1["import_zending_bundle.py 批量建关"]
        U2["ZendingTwinBridge + Pixel Streaming 2"]
        U3["ue5-player 独立像素流壳页"]
        E4 --> U1 --> U2 --> U3
    end

    subgraph CDP["3. 数据中台双轨调度中心（V109）"]
        C1["项目级双轨配置 dt_digital_twin_ue5_config"]
        C2["GPU 渲染节点池 dt_digital_twin_ue5_node"]
        C3["公开调度 /public/dispatch & 90s TTL 席位租约"]
        C1 --> C3
        C2 --> C3
    end

    subgraph Screen["4. 大屏运行态 / 已发布页"]
        S1["BabylonRuntimeWidget"]
        S2["右上角毛玻璃一键切换浮窗"]
        S3["轨道 A：Babylon 4K Web Viewer"]
        S4["轨道 B：UE5 旗舰像素流 + 30s 心跳 / sendBeacon 释放"]
        S5["自动降级兜底横幅（不断屏、不丢联动）"]
        S1 --> S2
        S2 -->|"默认/切网页版"| S3
        S2 -->|"切 UE5 旗舰"| C3
        C3 -->|"分配租约成功"| S4
        C3 -->|"CAPACITY_FULL / NO_HEALTHY_NODE"| S5 --> S3
        S4 -->|"信令超时 / WebRTC 断连"| S5
    end

    E3 -->|"稳定地址 / 历史版本"| S3
    U3 -->|"Pixel Streaming 2 入口"| C2
```

---

## 第一部分：Babylon 4K 核显优先性能与画质调优指南

### 1.1 三套工业展厅精修光照预设

在 `babylon-3d-plus` 编辑器右侧属性/检查器中展开 **「光照与阴影」** 折叠面板，在 **「工业展厅精修预设」**（副标：`4K封顶 · 抗闪烁`）分组中，可直接一键应用 3 套面向 4K 工业展厅与指挥中心的精修视觉预设。

> **设计原则**：三套预设全部支持单步 `Ctrl+Z` 撤销，保留你原有的灯光分类规则、已保存烘焙结果和禁用灯清单，绝不污染未点击应用的旧场景；同时开启了 8-bit 色彩抖动（`ditheringEnabled`）消除暗部色带，并联动 **4K 后处理高度封顶** 与 **分级 MSAA**（独显 `fidelity` 最高 4x、`balanced` 封顶 2x 消除货架细线闪烁；T0 核显或 `performance` 流畅档自动收敛至 `1x + FXAA` 保帧）。

| 预设名称（预设 ID） | 适用场景 | 核心光影与色调策略 | 关键默认参数 |
| --- | --- | --- | --- |
| **精密工业展厅（亮景）**<br>`exhibition-precision-bright` | 智能制造车间、洁净仓储、精密产线白昼展厅 | **PBR Neutral** 真色彩保真映射，防止高饱和设备色彩发灰发焦；开启轻量地坪倒影与适度边缘锐化，突出金属与漆面细节 | 背景 `#dde5ee` · 主光 `#fffbf4`（方位 `322°`/高度 `50°`/强度 `2.95`）· 环境光 `0.62` · 曝光 `1.05` · 阴影距离 `140m` · 排除屋顶壳体投影 · `SSAO=balanced` / `SSR=balanced` / `Bloom=关` / 锐化 `0.22` |
| **科技蓝调指挥中心（暗景）**<br>`exhibition-command-dark` | 夜间指挥大屏、告警高亮监控、物流调度中心 | **ACES** 电影色调配合深蓝科技底色与距离雾，精选 `0.92` 高阈值 Bloom 仅让告警灯/灯带发光而地坪不过曝，叠加环氧地坪倒影与光学暗角 | 背景 `#0a1322` · 主光 `#c4dcff`（方位 `314°`/高度 `48°`/强度 `2.65`）· 环境光 `0.48` · 曝光 `1.08` · 阴影色 `#060d1a` · 距离雾 `160m–680m` · `SSAO=balanced` / `SSR=balanced` / `Bloom=开 (阈值0.92, 权重0.16)` / 暗角 `1.2` |
| **真实自然日光园区（室外/GIS）**<br>`exhibition-daylight-gis` | 室外物流园区、厂区全景、开启 GIS 地形/3D Tiles 的大场景 | 自然太阳高度角 + **160m 级联阴影（`quality`）** + 柔和远距大气雾；关闭室外无意义的屏幕空间倒影（SSR）以把 GPU 预算留给远景与阴影 | 背景 `#cfe0f0` · 天空盒显示 `开` · 主光 `#fff3de`（方位 `48°`/高度 `42°`/强度 `3.45`）· 环境光 `0.56` · 阴影距离 `160m` · 大气雾 `320m–2400m` · `SSAO=balanced` / `SSR=关` / `Bloom=关` |

#### 切换操作路径
1. 打开任意 3D 场景，确保未选中特定设备（或进入场景设置检查器），找到 **「光照与阴影」** 折叠区。
2. 在 **「工业展厅精修预设」** 栏点击对应预设按钮，3D 视口实时刷新光影与后处理效果；连续在亮景、暗景与日光园区之间切换时，系统会自动清理上一套预设特有的色调映射（`toneMappingType`）、Bloom 阈值与建筑投影排除项，不产生参数残留。
3. 如需微调，可在下方滑块继续调整「光线方位」「光线高度」「阴影深浅」「画面亮度」，或按 `Ctrl+Z` 一步回退到应用前状态。

![三套工业展厅精修光照预设与 3D 智慧立体库实景](./assets/digital-twin-4k-ue5-guide/01-babylon-lighting-presets.png)
*图 1-1：右侧检查器「工业展厅精修预设」面板及应用「科技蓝调指挥中心（暗景）」后的 3D 智慧立体库实时画面（1600×900 实拍）。*

---

### 1.2 三档运行策略与核显自适应保帧机制

在 `src/runtime/babylon/largeScenePerformanceProfile.ts` 中，系统定义了 3 套面向大场景的运行档位（发布与导出弹窗默认选择 **`balanced`**），兼顾「4K 清晰度」与「普通核显机器的稳定帧率」：

| 档位 ID / 界面名称 | 默认场景 | 主画布像素封顶<br>`maxBackbufferPixels` | 最大 DPR | 画布类型 | 运动瞬时降采样 | 阴影刷新分频 | 保帧目标 / 最大缩放 | 后处理高度上限<br>`postProcessMaxHeight` | DTX 静态合批 & 空间网格 PVS | 分级 MSAA（开启抗锯齿时） |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **`balanced`**<br>平衡（4K 推荐） | **发布/导出默认选中**（独显主机） | `2560×1440`<br>（368.6 万像素） | `1.5×` | 不透明画布 | `1.5×` | `1/2`（隔帧） | `45 FPS` / `1.5×` | `900p` | **开启** | 最高 `2×` |
| **`balanced` + T0 核显自动收紧** | **无需手动切档**，同一发布包在核显 4K 屏自动触发 | **`1920×1080`**<br>（207.3 万像素） | **`1×`** | 不透明画布 | `1.5×` | **`1/3`**（每3帧） | **`30 FPS`** / **`1.85×`** | **`720p`**（且暂停 SSR） | **开启** + 遮挡剔除 | **`1×` + FXAA** |
| **`performance`**<br>流畅（核显推荐） | 超大仓库、老旧工控机、多窗口同屏 | `1920×1080` | `1×` | 不透明画布 | `1.75×` | `1/3`（每3帧） | `60 FPS` / `1.85×` | `720p`（且暂停 SSR） | **开启** + 遮挡剔除 + 混合 GPU 拾取 | `1×` + FXAA |
| **`fidelity`**<br>高保真（原画质） | 独显主机、历史旧发布包兼容默认 | `3840×2160`（4K 封顶防 8K 超采） | `2×` | 原透明画布 | 关闭（固定） | `1/1`（逐帧） | 关闭（`null`） | `1080p` | 关闭 | 最高 `4×` |

> **兼容承诺与 URL 调试覆写**：
> - 未写入 `performanceProfile` 的历史旧发布包默认维持 `fidelity` 原行为，升级零破坏。
> - 运行态 Viewer URL 支持通过 `?perfProfile=balanced|performance|fidelity` 显式覆写档位（显式覆写后会尊重指定档位，不再触发 `balanced` 的核显自动收紧）；支持通过 `?staticDtxBatch=1|0` 单独开关静态设备 DTX 零拆批合批。

#### 五大核心性能优化机制（通俗拆解）

1. **4K 像素预算封顶（杜绝隐形 5K/8K 渲染）**
   - 很多 4K 大屏或笔记本在 Windows 下默认开了 150%～200% 缩放，浏览器 `devicePixelRatio` 会变成 `1.5` 或 `2`。如果不加限制，渲染引擎会把实际绘图缓冲撑到 `5760×3240` 甚至 `7680×4320`，像素量瞬间暴涨 4 倍，核显立刻卡成 PPT。
   - 新的 `resolvePixelBudgetScalingLevel()` 会根据画布 CSS 尺寸、系统 DPR 与档位上限 `maxBackbufferPixels` 计算精确的 `hardwareScalingLevel`：在 1080p/2K 屏未超预算时 100% 维持原有清晰度；在 4K/5K 屏上自动将绘图缓冲压在预算天花板内。
2. **不透明画布（`opaqueCanvas: true`）**
   - 在 `balanced` 与 `performance` 档关闭 WebGL 画布的透明通道合成，减少浏览器合成器与核显的显存带宽占用。
3. **一包自适应两类硬件（T0 核显自动收紧）**
   - 同一个 `balanced` 发布包，在启动期通过 `resolveLowPowerGpuForStartup()`（优先采信 GPU 能力画像 `tier === 'T0'`，首帧前先按 WebGL renderer 精准识别 Intel UHD / HD / Iris、AMD Vega 核显，同时明确排除 NVIDIA RTX/GTX、AMD RX/Pro、Intel Arc 独显）自动识别硬件：
     - 遇到 **独显机器** → 享受 1440p 等效像素预算、45 FPS 目标、轻量 SSR 与 2x MSAA；
     - 遇到 **T0 核显 + 4K 屏** → 自动收紧为 1080p 等效预算 + 1x DPR + **30 FPS 闭环保帧**（避免盲目追 45/60 FPS 导致画面反复升降分辨率震荡）+ 开启遮挡剔除 + 1/3 阴影分频 + 720p 后处理封顶 + 暂停 SSR。
4. **闭环 FPS 智能守护器（`FrameRateGovernor` · L0/L1/L2 滞回防抖）**
   - 不是“掉一帧就猛糊画面”，而是采用严谨的工业级闭环控制：
     - **帧耗平滑**：使用 EMA（`smoothingAlpha = 0.12`）平滑真实帧耗，自动忽略 `> 250ms` 的切页/弹窗/加载尖峰帧，绝不误降档。
     - **滞回与冷却**：帧耗连续超预算 `1.15×` 满 `1200ms` 才降一档；帧耗低于 `0.78×` 且相机静止满 `2500ms` 才升一档；两次调整之间至少冷却 `1500ms`，杜绝画面忽清忽糊。
     - **三级渐进降载链**：
       1. 优先按步长 `0.15` 逐步微调渲染缩放倍率（相机移动时还会瞬间切至 `motionScale` 保证旋转丝滑，停手 `500ms` 后自动恢复）；
       2. 缩放过半仍超预算时，平滑拉大动态阴影刷新分频（逐帧 `1/1` → 隔帧 `1/2` → 每 3 帧 `1/3`）；
       3. 分辨率与阴影分频均触顶仍吃紧时，触发后处理降档（**L0 正常 → L1 轻度降载**：收紧 SSAO2 采样率至 `0.35`/10核、抬升 SSR 降采样与步数上限 → **L2 深度降载**：SSAO2 收至 `0.25`/8核/1x MSAA 并临时暂停 SSR 光线步进）；压力回落后按相反顺序自动恢复。
5. **SSAO2 / SSR 高度封顶 + 静态设备 DTX 合批 + 2D 空间网格 PVS**
   - SSAO2 与 SSR 经过双边模糊，不需要在 4K 全分辨率做像素计算；4K 视口或低功耗预算下自动钳制在 `≤720p` / `≤900p` / `≤1080p` 等效高度，省去约 75% 以上的离屏片元着色开销。
   - `balanced` / `performance` 档在场景就绪后自动对纯静态安全设备执行 **DTX 零拆批合批**（自动排除告警独立实体、特效目标、阵列与脚本动态实体），大场景网格超阈值时按需启用 **2D 空间网格与 PVS**，显著削减 CPU Active Mesh 评估与 Draw Call。

---

### 1.3 性能 HUD 诊断指标逐项解读

#### 如何打开性能 HUD
- **日常编辑/查看**：在编辑器顶部工具栏勾选 **「性能」** 复选框（`aria-label="性能监控"`），3D 视口角落出现紧凑汇总条（显示 `XX FPS | XX.X ms | XXX DC`），点击汇总条即可展开完整诊断面板。
- **压测采样**：点击顶部工具栏 **「性能运行」** 按钮，自动进入运行态并以 1 Hz 采样记录最近 1 分钟数据；停止后可一键点击 **「复制本次性能运行报告」** 导出完整指标。

#### 关键诊断字段速查表

| HUD 字段名 | 示例显示 | 通俗含义与排查参考 |
| --- | --- | --- |
| **顶部汇总条** | `45 FPS \| 22.1 ms \| 186 DC` | 实时帧率、单帧总耗时、每帧 Draw Call 总数；大屏稳定流畅建议 `DC < 300`（核显越低越好） |
| **Frame / Render / GPU frame** | `22.1 / 14.3 ms` · `11.5 ms` | 分别代表整帧耗时、Babylon 渲染耗时与 GPU 实际执行耗时；若 `GPU frame` 远大于 CPU 耗时说明瓶颈在显卡像素/着色 |
| **阴影 / 其余 DC** | `42 / 144` | 拆解阴影通道与主通道/后处理的 Draw Call；若阴影 DC 过高，请勾选「跳过小货物与细件投影」或「仅地面接收阴影」 |
| **GPU 档位** | `T0` / `T1` / `T2` / `N/A` | 离屏探针实测的显卡能力分级：`T0` 代表核显/低功耗显卡，`T1`/`T2` 代表中高端独显 |
| **绘图缓冲** | `2560×1440 (4K预算封顶)` | 当前实际渲染的物理像素宽高；带 **`(4K预算封顶)`** 标签说明 4K 像素预算保护已生效，成功避免了 5K/8K 超采 |
| **智能保帧** | `holding · 1.00× · 阴影1/2` 或 `degraded · 1.30× · 阴影1/3 · 后期降档L1` | 显示 `FrameRateGovernor` 状态（`idle` 关闭 / `holding` 稳态达标 / `degraded` 正在降载保帧 / `yielded` 外部接管）、当前缩放倍率、阴影分频以及是否触发 `L1`/`L2` 后期降档 |
| **SSAO / SSR** | `≤900p / balanced` 或 `≤720p / 预算暂停` | 显示当前 SSAO2 离屏高度封顶与 SSR 实时反射状态；核显或 L2 降载时 SSR 会显示 **`预算暂停`** |
| **静态 DTX 合批** | `128 台设备` | 仅当场景存在合批托管设备时显示，说明已有多少台静态设备并入零拆批 LUT 渲染 |
| **WebGPU 体检** | `就绪（支持 Fast 快照）` / `展厅模式可启（需允许阴影）` / `受阻（...）` | 只读兼容性体检，提示当前场景是否具备开启实验性 `?backend=webgpu&snapshotRendering=fast` 的条件，鼠标悬停可看具体阻塞项 |
| **大场景性能档位（本次会话）** | 下拉选择 `高保真` / `平衡` / `流畅` | 仅对当前编辑器会话热生效，**不写入 `.scene.json` 文件**；若检测到 `T0` 核显仍处于 `fidelity`，面板底部会给出 **「一键切至流畅档」** 快捷按钮 |

![4K 视口性能 HUD 诊断面板实拍](./assets/digital-twin-4k-ue5-guide/02-babylon-4k-hud-diagnostics.png)
*图 1-2：4K 视口下展开性能 HUD，清晰呈现 `绘图缓冲: 2280×1223 (4K预算封顶)`、`智能保帧: degraded · 1.15× · 阴影1/2`、`SSAO / SSR: ≤900p / balanced`、`WebGPU 体检: 就绪（支持 Fast 快照）` 与会话级档位切换（3840×2160 实拍）。*

---

### 1.4 DIST 静态环境空间分块优化与发布/导出操作

#### DIST 静态环境 20m 空间分块优化原理
很多厂房/园区外部导入的建筑环境 GLB 包含几百甚至上千个细碎构件（立柱、护栏、灯罩、墙板），直接加载会产生海量 Draw Call。在开启优化后，发布或导出管线会在 **DIST 临时目录** 中对静态环境 GLB（`environments/`）自动执行无损流水线：
1. **等价材质去重**：合并参数完全相同的重复材质；
2. **20m XZ 空间切块合批**（`optimizeDistEnvironmentSpatialChunks`）：按 `20m × 20m` 空间格子 + 材质 + 顶点属性签名归桶合并网格，既大幅压低 Draw Call，又完整保留了摄像机视锥体分块裁剪能力（不会把整座 500m 厂房焊成一块导致全屏强制渲染）；
3. **可选无损压缩**：若环境工具链可用，叠加缓冲视图优化与 Meshopt / KTX2 压缩，并按内容 SHA-256 缓存复用，二次发布极速命中；
4. **严格安全守门与零源污染**：
   - 自动跳过含动画、骨骼、Morph、未知扩展或受保护光照烘焙资产的模型；
   - 合并后由 `assertSpatialChunkedGlbSafety` 校验**总三角面数零增减**、**世界包围盒误差 `≤ 1e-3 m`**、**纹理图片 SHA-256 守恒**、**无越界索引**；任何一项不通过即自动回退原始文件并写入告警；
   - **仅作用于 DIST 发布/导出副本，`SOURCE` 源工程 100% 保持原样**。

#### 操作步骤 A：导出离线部署包（`DeploymentExportDialog`）
1. 点击编辑器顶部工具栏 **「导出离线部署包」** 按钮，打开 **「导出部署工程」** 对话框。
2. 填写 **「工程名称」**，在 **「目标渲染引擎」** 选择 **`Web Viewer（Babylon）`**，在 **「输出形式」** 选择 **「部署目录」** 或 **「ZIP 压缩包」**。
3. 展开 **「性能与 4K 优化选项」**（默认已展开且已按推荐勾选）：
   - **Viewer 默认运行档位**：默认选中 **`平衡（默认 · 4K 像素预算封顶 + 不透明画布 + 智能保帧）`**（可选 `流畅` 或 `高保真`）；
   - **启用导出期静态环境合批与无损资产优化**：默认已勾选。
4. 点击 **「开始导出」**，完成后可在结果区域查看优化节省摘要，点击 **「打开位置」** 定位产物目录。

![部署导出弹窗默认平衡档与 UE5 引擎选项](./assets/digital-twin-4k-ue5-guide/03-babylon-export-dialog-balanced.png)
*图 1-3：「导出部署工程」弹窗默认选中 `平衡（默认 · 4K 像素预算封顶 + 不透明画布 + 智能保帧）` 与静态环境合批优化，并支持一键切换至 `UE5 场景交换包（UE5 Scene Bundle）`（1600×900 实拍）。*

#### 操作步骤 B：发布到数据中台（`DigitalTwinPublishDialog`）
1. 点击编辑器顶部工具栏 **「发布到数据中台」** 按钮，核对「发布目标」中的业务项目、「大屏嵌入配置」中的 `allowedParentOrigins`（确保包含大屏所在域名/端口）。
2. 在 **「发布设置」** 中填写发布名称与备注，核对 **「性能与 4K 优化选项」**：
   - **Viewer 默认运行档位**：默认 **`平衡（balanced）`**；
   - **启用 DIST 静态环境自动合批优化**：默认已勾选。
3. 如需同时准备 UE5 旗舰包，展开 **「双轨发布与 UE5 像素流（可选）」**，将「发布模式」改为 **`双轨发布（Babylon + 同步导出 UE5 Scene Bundle ZIP）`**（详见第二部分）。
4. 点击 **「确认发布」**，发布完成后自动获得稳定地址（`/digital-twin/projects/{projectId}/`）与历史版本地址，并展示 DIST 优化摘要。

![数字孪生发布到数据中台弹窗与双轨发布选项](./assets/digital-twin-4k-ue5-guide/04-babylon-publish-dialog-ue5.png)
*图 1-4：「发布到数据中台」弹窗默认选中 `balanced` 档位与 DIST 静态环境自动合批优化，底部可展开选择 `双轨发布（Babylon + 同步导出 UE5 Scene Bundle ZIP）` 并填写信令地址（1600×900 实拍）。*

---

## 第二部分：UE5 旗舰版场景包导出与像素流部署指南

### 2.1 零 UE5 依赖导出 UE5 Scene Bundle

**不需要在策划/编辑电脑上安装上百 GB 的 Unreal Engine 5！** `babylon-3d-plus` 的场景包导出器（`electron/ipc/ue5BundleExportService.ts`）采用纯 Node.js + 纯数学契约实现，任何普通办公电脑均可一键导出完整的 `UE5 Scene Bundle`。

提供两种导出方式：
1. **独立导出方式**（推荐用于直接交付给 UE5 渲染服务器）：
   - 点击顶部工具栏 **「导出离线部署包」** → 在 **「目标渲染引擎」** 单选 **`UE5 场景交换包（UE5 Scene Bundle）`**；
   - 在 **「输出形式」** 选择 **「部署目录」**（输出 `<工程名>-ue5-bundle/`）或 **「ZIP 压缩包」**（输出 `<工程名>-ue5-bundle.zip`）；
   - （可选）在 **「UE5 Pixel Streaming 2 预设（可选）」** 中填写信令服务器地址（例如 `ws://127.0.0.1:8888`），导出器会自动写入 `manifest.pixelStreaming` 默认配置；
   - 点击 **「开始导出」** 并选择目标路径，支持随时点击 **「取消导出」** 中止，完成后点击 **「打开位置」**。
2. **中台双轨联动导出方式**（一次操作同步产出 Babylon 线上版 + UE5 ZIP）：
   - 点击 **「发布到数据中台」** → 展开 **「双轨发布与 UE5 像素流（可选）」** → 将 **「发布模式」** 切换为 **`双轨发布（Babylon + 同步导出 UE5 Scene Bundle ZIP）`** → 可选填写信令地址；
   - 点击 **「确认发布」** 后，中台 Babylon 版本发布成功即自动弹出保存对话框，并把刚发布的 Babylon 稳定地址自动写入 UE5 清单的 `fallbackBabylonUrl`；即使 UE5 导出取消或失败，已成功的 Babylon 线上发布也不受任何影响。

> **关于本机 UE5 引擎路径检测（预留能力）**：`electron/ipc/ue5EngineConfiguration.ts` 预留了本机 UE 5.4+ `UnrealEditor-Cmd.exe` 探测配置（优先读取环境变量 `ZENDING_UE5_EDITOR_CMD`，其次用户数据目录 `ue5-engine.json`，再次常见 `Epic Games/UE_5.x` 目录）。本机未安装 UE5 时始终优雅提示并放行零引擎导出，不写入 `.scene.json`。

---

### 2.2 导出产物结构与坐标/资产换算契约

#### 产物目录结构

```text
<MyFactory>-ue5-bundle/
├── ue5-scene-manifest.json        # 核心跨引擎场景清单（schemaVersion: 1）
├── ue5-runtime-config.json        # 供 dist-ue5-player 直接消费的像素流与回退默认配置（version: 1）
├── asset-hashes.json              # 全量资产 SHA-256 校验索引（防传输损坏）
├── README-UE5.md                  # 自动生成的坐标系与导入速查说明
└── assets/                        # 按内容 SHA-256 去重后的静态资产（剥离一切本地绝对路径）
    ├── environment/
    │   └── a1b2c3d4e5f6-factory_hall.glb
    ├── model/
    │   └── 9f8e7d6c5b4a-agv_robot.glb
    ├── skybox/
    │   └── 3c4d5e6f7a8b-studio.hdr
    └── gis/
        └── 112233445566-campus_fence.geojson
```

> **说明**：导出目录与 ZIP 压缩包均自动附带通过 `parseUe5PlayerRuntimeConfig` 严格校验的 `ue5-runtime-config.json`（若未填写自定义信令或回退地址，将写入安全默认值 `ws://127.0.0.1:8888` 与 `./index.html`），方便直接部署至独立 `ue5-player` 站点。

> **安全与脱敏保证**：
> - 所有资源相对路径经过 `assertSafeUe5BundleRelativePath()` 校验，严禁绝对路径、驱动器盘符、反斜杠或 `..` 目录穿越；
> - `telemetry.mqttWsAddress` 经过 `sanitizeUe5MqttAddress()` 自动剥离 URL 内嵌用户名、密码与查询参数，杜绝凭据泄漏。

#### Babylon.js ↔ UE5 坐标系与属性换算契约

ZENDING 场景使用 **Babylon.js（左手系、Y-up、单位：米）**，UE5 使用 **左手系、Z-up、单位：厘米**。导出器通过循环偶置换矩阵 $P = \begin{bmatrix}0 & 0 & 1\\ 1 & 0 & 0\\ 0 & 1 & 0\end{bmatrix}$（满足 $\det(P) = +1$）做无损映射，**严格保持空间手性，彻底杜绝镜像翻转**：

| 维度 | Babylon.js 源数据 | UE5 目标数据（`ue5-scene-manifest.json`） | 说明 |
| --- | --- | --- | --- |
| **位置 Position** | `(x, y, z)` 米 | `locationCm = (z × 100, x × 100, y × 100)` 厘米 | 往返换算误差 `< 0.1 mm` |
| **缩放 Scale** | `(sx, sy, sz)` | `scale = (sz, sx, sy)` | 保持局部几何轴一一对应 |
| **方向向量 Direction** | `(dx, dy, dz)` | `directionUe5 = normalize(dz, dx, dy)` | 适用于太阳光、聚光灯、相机朝向 |
| **旋转 Rotation** | YXZ 欧拉角（弧度）→ 四元数 `q(x, y, z, w)` | `quaternion = (q.z, q.x, q.y, q.w)` 及精确 `rotationDeg (pitch, yaw, roll)` | 含 `±90°` 万向锁奇异点保护，角度误差 `< 0.001°` |
| **灯光强度** | 方向光 / 点光 / 聚光 / 面光强度 | 方向光 `× 10 Lux`；局部光 `× 800 Lumens`；范围 `range × 100 cm` | 同步转换聚光灯弧度内外锥角为角度制 |
| **静态 vs 动态分流** | 无遥测/脚本/生成器的静态模型 | `mobility: "Static"`, `naniteEnabled: true` | 建筑与静态设备默认启用 Nanite 虚拟几何 |
| **遥测/动作设备** | 含 `telemetryBinding` / 脚本 / 生成器 | `mobility: "Movable"`, `naniteEnabled: false` | 保留 `entityId` / `assetCode` / `deviceType` 索引 |
| **相机与巡检** | 初始视角、区域视角 `regionViews`、自动巡检 `autoPatrol` 航点 | 统一由 `ArcRotateCamera(alpha, beta, radius, target)` 转为 UE5 相机位置、目标与朝向 | 保留透视/正交模式与每段行进/停留秒数 |
| **GIS 与特效** | `gis.anchor` + `northYawDegrees` + 3D Tiles + GeoJSON + 光墙围栏 | `gis.origin` + `tilesetUrls` + `vectorLayers` + `geofences`（厘米顶点）；**全部 67 种内置 `POI_EFFECT_KINDS`** 映射至 `BUILTIN_EFFECT_TO_UE5_NIAGARA_MAP` | 开箱对接 Cesium for Unreal 与 Niagara 模板 |

---

### 2.3 渲染服务器导入模板与 Pixel Streaming 2 部署

仓库内置了独立于 Electron/Vite 构建的 UE5 运行端模板工程 `babylon-3d-plus/ue5-runtime/`，请在**已安装 Unreal Engine 5.4 或 5.5 且配备 NVIDIA RTX 独显的 Windows 渲染服务器**上按以下 3 步部署：

#### 环境前提与内置插件架构
`ue5-runtime/ZendingTwinRuntime.uproject` 预设启用了 `PixelStreaming2`、`glTFRuntime`、`CesiumForUnreal`、`Niagara`、`PythonScriptPlugin`、`Interchange` 以及自研运行时插件 **`ZendingTwinBridge`**。`ZendingTwinBridge` 包含 4 个核心模块：
- **`UZendingSceneBundleLoader`**（`WorldSubsystem`）：解析 `ue5-scene-manifest.json`，建立 `entityId` 与 `assetCode` 快速索引，静态模型启用 Nanite、动态设备保持 `Movable`。
- **`UZendingPixelStreamingBridge`**（`GameInstanceSubsystem`）：对接 Pixel Streaming 2 DataChannel，兼容 `zending.digital-twin.bridge` v1（响应 `focusAsset`、`regionView`、`focusGeoPoint` 等指令，回传 `event.assetClicked` 与执行确认）。
- **`UZendingTelemetrySubsystem`**（`GameInstanceSubsystem`）：消费实时 MQTT/WS 与数据中台时光回溯 v2（`/api/v1/twin-history/*`）数据。
- **`UZendingGisCesiumAdapter`**（`ActorComponent`）：在 `manifest.gis.enabled == true` 时将 WGS-84 锚点、3D Tiles 与电子围栏同步到 Cesium for Unreal。

#### 步骤 1：使用 Python 脚本无头导入场景包生成 `.umap` 关卡
将 `babylon-3d-plus` 导出的 `<MyFactory>-ue5-bundle` 目录（或解压 ZIP 后的目录）拷贝到渲染服务器，在 PowerShell 中执行：

```powershell
& "C:\Program Files\Epic Games\UE_5.5\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" `
  "C:\ue5-runtime\ZendingTwinRuntime.uproject" `
  -ExecutePythonScript="Scripts/import_zending_bundle.py" `
  -BundleDir="C:\Bundles\MyFactory-ue5-bundle" `
  -TargetMap="/Game/ZendingImported/MyFactory"
```

脚本会自动校验清单版本（`schemaVersion == 1`）与相对路径安全性，将环境模型与全部实体 GLB 导入 `/Game/ZendingImported/Assets`，按精确厘米位置与 `FRotator(pitch, yaw, roll)` 摆放 Actor，并自动打上 `entityId:<id>`、`assetCode:<code>`、`deviceType:<type>` 标签及 `Static`/`Movable` 移动性，最后保存为持久化 `.umap` 关卡。

#### 步骤 2：在 UE5 编辑器中核对并打包发布版
1. 用 UE 5.4/5.5 打开 `ZendingTwinRuntime.uproject` 及刚生成的 `/Game/ZendingImported/MyFactory` 关卡；
2. 核对 Lumen 光照、曝光、Cesium 3D Tiles（如有）及蓝图对 `ZendingPixelStreamingBridge` 事件的绑定；
3. 执行 **Platforms → Windows → Package Project** 打包得到 `ZendingTwinRuntime.exe`。

#### 步骤 3：启动 Pixel Streaming 2 信令服务与 GPU 渲染实例
1. 先启动 UE5 官方 Pixel Streaming 2 Signaling Server（监听如 `8888` 端口）；
2. 在 `ue5-runtime/Deploy/` 目录运行内置多实例启动脚本 `start-pixel-streaming.ps1`：

```powershell
.\start-pixel-streaming.ps1 `
  -PackagedExe "C:\UE5Builds\Windows\ZendingTwinRuntime.exe" `
  -BundleDir "C:\Bundles\MyFactory-ue5-bundle" `
  -SignalingHost "127.0.0.1" `
  -StreamerBasePort 8888 `
  -Instances 2 `
  -ResX 3840 `
  -ResY 2160
```

| 脚本参数 | 默认值 | 说明 |
| --- | --- | --- |
| `-PackagedExe` | （必填） | 打包后的 `ZendingTwinRuntime.exe` 完整路径 |
| `-BundleDir` | （必填） | 包含 `ue5-scene-manifest.json` 的场景包目录路径 |
| `-SignalingHost` | `127.0.0.1` | Pixel Streaming 2 信令服务主机地址 |
| `-StreamerBasePort` | `8888` | 起始信令端口；启动多实例时依次递增（`8888`、`8889`…） |
| `-Instances` | `1` | 同机拉起的并发 GPU 渲染进程数（Stream ID 为 `zending-stream-1`、`zending-stream-2`…） |
| `-ResX` / `-ResY` | `3840` / `2160` | 推流渲染分辨率（可按显卡显存调整为 `2560×1440` 或 `1920×1080`） |
| `-RenderOffscreen` | `$true` | 无头离屏渲染开关，适合机房无显示器服务器 |

---

### 2.4 独立像素流壳页 `ue5-player` 部署与自动回退

`babylon-3d-plus/src/ue5-player/` 是一个**零重依赖、独立构建**的 Web 像素流壳页（打包产物约 `~72 kB gzip`），负责连接 Pixel Streaming 2 信令、渲染 WebRTC 视频流、与大屏做 `postMessage` 桥接，以及在异常时自动回退至 Babylon Web Viewer。

#### 构建与托管步骤
> **开箱即用提示**：数据中台后端 JAR 与受管 Nginx 模板现已**内置打包并自动释放**最新 `ue5-player` 静态产物，启动后端服务后无需额外部署即可直接通过站内 **`/digital-twin/ue5/`** 或 **`/ue5-player/`** 访问（缺失静态 `ue5-runtime-config.json` 时精准返回 HTTP 404，自动消费双轨调度动态拼接的 URL Query 参数）。如需升级或单独部署到独立静态站点：

1. 在 `babylon-3d-plus` 根目录执行：
   ```powershell
   npm run build:ue5-player
   ```
   构建产物（稳定文件名 `index.html`、`assets/ue5-player.js`、`assets/ue5-player.css`）输出到 `dist-ue5-player/`（同步拷贝至 `central-data-platform/deploy/nginx/ue5-player/` 即可随中台 JAR 自动分发）。
2. 若独立静态站点不使用数据中台动态 Query 参数注入，可在同目录放置静态配置文件 `ue5-runtime-config.json`：

```json
{
  "version": 1,
  "title": "智慧工厂 UE5 旗舰渲染",
  "projectId": "10001",
  "signalingUrl": "ws://10.0.0.11:8888",
  "streamId": "default",
  "dataChannelProtocol": "ue5-binary",
  "fallbackBabylonUrl": "/digital-twin/projects/10001/",
  "fallbackTimeoutMs": 6000,
  "autoFallbackOnCapacityFull": true,
  "maxReconnectAttempts": 2,
  "allowedParentOrigins": [
    "http://127.0.0.1:8000"
  ],
  "showEngineSwitcher": true
}
```

#### `ue5-runtime-config.json` 与 URL 参数说明

| 配置键 / URL 参数 | 类型与范围 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `version` | 固定 `1` | （必填） | 配置契约版本号 |
| `signalingUrl` | `ws://`、`wss://` 或站内相对路径（如 `/ue5-signaling`） | （必填） | Pixel Streaming 2 信令地址（禁止携带用户名/密码与 `#`） |
| `streamId` | 字符串（≤128 字符） | `"default"` | 订阅的流 ID；设为 `"default"` 时收到 `streamerList` 会自动选中首个在线流 |
| `dataChannelProtocol` | `"ue5-binary"` \| `"json-text"` | `"ue5-binary"` | 默认使用 UE 5.4/5.5 官方二进制协议（`UIInteraction=50` + `uint16 LE` + UTF-16LE；入站解码 `Response=255`），调试时可切 `"json-text"` |
| `fallbackBabylonUrl` | `http(s)://` 或相对路径，或 `null` | `null` | 自动降级与手动切回时的 Babylon Web Viewer 地址；配置后开启无缝兜底 |
| `fallbackTimeoutMs` | `1000`～`60000`（毫秒） | `6000` | 信令连接超时阈值，超时即触发降级 |
| `autoFallbackOnCapacityFull` | 布尔值 | `true` | 收到信令 `CAPACITY_FULL`（或 WebSocket close code `4008`）时是否自动降级 Babylon |
| `maxReconnectAttempts` | `0`～`10` | `2` | WebRTC 连接波动时的自动重连次数（间隔 1.2s），耗尽后自动降级 Babylon |
| `allowedParentOrigins` | 纯 Origin 数组（≤64 项，或 `["*"]`） | `[]` | 允许嵌入并控制本壳页的大屏父页面 Origin 白名单 |
| `showEngineSwitcher` | 布尔值 | `true` | 是否在壳页内显示「切换流畅网页版」/「切换高清 UE5」快捷按钮 |
| URL 参数 `?performance=1` | 查询参数 | 关闭 | 附加到 `ue5-player` URL 后，推流态会在屏幕角落展示 WebRTC 诊断 HUD（分辨率、FPS、码率 kbps、RTT ms、丢包率 %） |
| URL Query 动态覆写参数 | 查询参数 | 合并覆写 | 通过 `mergeUe5PlayerConfigWithSearchParams()` 自动合并覆写：`signalingUrl`、`streamId`、`fallbackBabylonUrl`（兼容别名 `fallbackUrl`）、`fallbackTimeoutMs`、`autoFallbackOnCapacityFull`、`maxReconnectAttempts`、`showEngineSwitcher`、`title`、`projectId`、`dataChannelProtocol`；即便静态目录无 `ue5-runtime-config.json`（404），只要 URL 提供有效 `signalingUrl` 即可直启 |

> **安全边界提示**：数据中台 `/api/v1/digital-twin/ue5/public/dispatch` 返回 `ue5EntryUrl` 时会自动追加 `signalingUrl`、`streamId`、`fallbackBabylonUrl`、`leaseId`、`fallbackTimeoutMs` 查询参数，与 `ue5-player` 开箱即用无缝衔接；出于防跨域劫持安全边界，**严禁**通过 URL 查询参数覆写 `allowedParentOrigins`（该白名单仅允许由可信静态 `ue5-runtime-config.json` 配置）。

#### 超期自动回退与大屏协议零断链机制
- **五态降级状态机（`Ue5FallbackStateMachine`）**：在 `connecting`（连接中，展示蓝色毛玻璃状态卡片，含信令地址、流标识与超时回退秒数）、`streaming`（推流中）、`degraded-to-babylon`（自动降级 Babylon，左上角展示可关闭的毛玻璃降级提示胶囊）、`manual-babylon`（手动切网页版）、`error`（无回退地址错误态）之间严格迁移。
- **降级态透明双向 `postMessage` 代理（`Ue5DigitalTwinBridgeAdapter`）**：一旦自动或手动降级为嵌套的 Babylon Web Viewer `<iframe>`，适配器会自动：
  1. 屏蔽迟到的 UE5 DataChannel 消息，避免状态冲突；
  2. 待 Babylon `<iframe>` 加载完成后，**自动重放父大屏的 `host.hello` 握手**；
  3. 将大屏的资产聚焦、区域视角、自动巡检、手动漫游、`focusGeoPoint` 等全部指令透明转发给 Babylon `<iframe>`，并把模型点击事件原样回传大屏；
  4. 用户再次点击 **「切换高清 UE5」** 且视频流就绪后，自动解除代理并向父大屏重同步握手就绪态。

![独立 ue5-player Pixel Streaming 2 连接态界面](./assets/digital-twin-4k-ue5-guide/05-ue5-player-connecting-or-hud.png)
*图 2-1：独立 `ue5-player` 连接态蓝色毛玻璃状态卡片，展示信令地址、流标识、超时回退秒数及右上角「切换流畅网页版」按钮（1600×900 实拍）。*

![ue5-player 信令超时自动无缝回退 Babylon 3D Viewer](./assets/digital-twin-4k-ue5-guide/06-ue5-player-fallback-babylon.png)
*图 2-2：信令超过设定阈值（3500ms）后，播放器自动无缝降级至嵌套 Babylon 3D 场景，左上角弹出可关闭的降级状态胶囊，右上角切换为「切换高清 UE5」（1600×900 实拍）。*

---

## 第三部分：数据中台双轨调度与 GPU 节点池运维指南

### 3.1 数据库表结构（V109）与后端接口全览

#### Flyway 迁移 `V109__digital_twin_ue5_dual_track.sql`
后端启动时由 Flyway 幂等创建以下两张核心表，**不改动任何旧表结构，升级零风险**：
1. **`dt_digital_twin_ue5_config`（项目级双轨调度配置表）**：以 `project_id` 为主键，保存开关、默认轨道 `render_track`、直连 `ue5_player_url` / `signaling_url` / `stream_id`、超时降级 `fallback_timeout_ms`、满载自动降级 `auto_fallback_on_capacity_full`、允许观演端切换 `allow_viewer_switch` 及直连并发上限 `max_concurrent_sessions`。
2. **`dt_digital_twin_ue5_node`（GPU 渲染节点池表）**：以雪花 ID `id` 为主键，`project_id` 为 `NULL` 表示**全局共享 GPU 池**、非空表示**项目专属节点**；包含节点名、`player_url`、`signaling_url`、`stream_id`、`gpu_model`、`max_sessions`、`priority`、`enabled`、`health_status`（`HEALTHY` / `DEGRADED` / `OFFLINE`）及联合调度索引 `idx_dt_ue5_node_proj_sched (project_id, enabled, health_status, priority)`。

#### 后端接口一览（区分管理端与 `@PublicAccess` 公开运行态）

| 分类 | 接口路径 | 方法 | 鉴权策略 | 功能说明 |
| --- | --- | --- | --- | --- |
| **管理端** | `/api/v1/digital-twin/ue5/config/detail` | `POST` | `@RequirePermission("project:view")` | 查询项目 UE5 双轨配置、实时并发占用与可用性诊断 |
| **管理端** | `/api/v1/digital-twin/ue5/config/save` | `POST` | `@RequirePermission("project:runtime-config:edit")` | 保存项目级双轨调度策略 |
| **管理端** | `/api/v1/digital-twin/ue5/nodes/list` | `POST` | `@RequirePermission("project:view")` | 查询 GPU 渲染节点池（默认包含项目专属与全局共享节点） |
| **管理端** | `/api/v1/digital-twin/ue5/nodes/save` | `POST` | `@RequirePermission("project:runtime-config:edit")` | 新增或更新 GPU 渲染节点（全局节点额外校验 `hasAllProjectAccess()`） |
| **管理端** | `/api/v1/digital-twin/ue5/nodes/status` | `POST` | `@RequirePermission("project:runtime-config:edit")` | 一键切换节点健康态（`HEALTHY` / `DEGRADED` / `OFFLINE`） |
| **管理端** | `/api/v1/digital-twin/ue5/nodes/probe` | `POST` | `@RequirePermission("project:runtime-config:edit")` | 立即对项目或指定 GPU 节点发起 TCP 连通性探活并自动刷新健康态 |
| **管理端** | `/api/v1/digital-twin/ue5/nodes/delete` | `POST` | `@RequirePermission("project:runtime-config:edit")` | 删除节点并立即释放其上的活跃并发租约 |
| **公开运行态** | `/api/v1/digital-twin/ue5/public/dispatch` | `POST` | **`@PublicAccess`**（永久免登录） | 发布态/预览态大屏双轨核心调度：发放 UE5 席位租约或返回降级 Babylon 入口 |
| **公开运行态** | `/api/v1/digital-twin/ue5/public/leases/heartbeat` | `POST` | **`@PublicAccess`**（永久免登录） | 续期活跃 UE5 席位租约（每次续期重置 90s TTL） |
| **公开运行态** | `/api/v1/digital-twin/ue5/public/leases/release` | `POST` | **`@PublicAccess`**（永久免登录） | 立即释放 UE5 席位租约（支持页面离场 `sendBeacon` 调用） |
| **扩展兼容** | `/api/v1/digital-twin/public/runtime-entry` | `POST` | **`@PublicAccess`** | 向后兼容扩展返回 `renderTrack`、`ue5EntryUrl`、`ue5Available`、`allowViewerSwitch`、实时席位数等 |
| **扩展兼容** | `/api/v1/digital-twin/projects/status` | `POST` | **`@PublicAccess`** | 项目数字孪生状态新增 `ue5Summary` 双轨摘要对象 |
| **扩展兼容** | `/api/v1/screens/{screenId}/published` | `GET` | **`@PublicAccess`** | 大屏发布快照预解析 `resolvedDigitalTwinRuntimes` 批量附带 `dualTrack` 信息（零 N+1 查询） |

> **安全校验说明**：所有 URL 字段（`ue5PlayerUrl` / `playerUrl` / `signalingUrl`）均经后端严格协议校验（仅允许站内根相对路径 `/` 或无凭据的 `http(s)://` / `ws(s)://`），严禁 `..` 目录穿越、反斜杠以及含 `token`/`password`/`secret`/`apikey` 等敏感查询参数。所有雪花 ID（`projectId`、`id`、`nodeId`）前后端均按**字符串 Long ID** 传输。

---

### 3.2 项目级「UE5 旗舰双轨调度」配置步骤

#### 操作路径
1. 使用管理员账号登录数据中台管理端，进入 **「项目管理」** 页面；
2. 在目标数字孪生项目行的操作列点击 **「数字孪生」**，打开「`<项目名> · 数字孪生`」抽屉；
3. 向下滚动找到 **「UE5 旗舰双轨调度」** 卡片（右上角实时显示当前状态标签，如 `纯 Babylon 模式` 或 `UE5 可用 · 席位 0/4`）。

#### 配置字段详解与推荐值

| 界面字段名 | 后端字段 | 默认值 | 推荐填法与业务含义 |
| --- | --- | --- | --- |
| **启用 UE5 双轨调度** | `enabled` | `false`（关） | 总开关；关闭时项目强制走纯 Babylon Web，大屏不触发 UE5 调度 |
| **满载自动降级 Babylon** | `autoFallbackOnCapacityFull` | `true`（开） | **强烈建议保持开启**；当 GPU 席位占满或无健康节点时自动落回 Babylon 网页版 |
| **允许大屏观演一键切换** | `allowViewerSwitch` | `true`（开） | 开启后大屏运行态右上角显示毛玻璃切换浮窗，观演人员可随时手动切换 |
| **项目默认渲染轨道** | `renderTrack` | `BABYLON` | 3 选 1：<br>- `BABYLON`（仅 Babylon Web · 默认推荐日常高并发）<br>- `UE5_AUTO_FALLBACK`（优先 UE5，满载/超时自动降级 Babylon · 推荐展厅主屏）<br>- `UE5_ONLY`（仅 UE5，不自动降级 · 仅用于严格要求全 UE5 验收场景） |
| **直连 UE5 像素流壳页地址** | `ue5PlayerUrl` | 空（有信令地址时默认 `/digital-twin/ue5/`） | **仅在未配置任何 GPU 节点池时生效**的快速直连入口；留空且已填信令地址时自动走中台内置 `/digital-twin/ue5/`（亦兼容 `/ue5-player/` 或外部 `https://...`） |
| **默认 Pixel Streaming 2 信令地址** | `signalingUrl` | 空 | 项目级默认 `ws(s)://...` 或站内路径（如 `/ue5-signaling`）；节点池单节点配置了信令地址时会覆盖本项 |
| **默认 Stream ID** | `streamId` | `default` | 像素流标识，保持 `default` 可自动匹配信令服务器首个可用流 |
| **超时降级(ms)** | `fallbackTimeoutMs` | `6000` | 范围 `1000`～`60000` ms；局域网展厅建议 `6000`，跨公网/VPN 可适当放宽至 `10000`～`15000` |
| **直连并发上限** | `maxConcurrentSessions` | `4` | 范围 `0`～`1000`，仅直连模式生效；使用下方 GPU 节点池时以节点池各节点 `maxSessions` 之和为准 |

填写完毕后点击 **「保存双轨调度策略」** 立即生效。如果开启了 UE5 但尚未添加健康节点或直连地址，卡片内会出现黄色告警条明确提示 `unavailableReason`（如 `NO_HEALTHY_NODE`）。

![数据中台项目抽屉内的 UE5 旗舰双轨调度配置](./assets/digital-twin-4k-ue5-guide/07-cdp-ue5-dual-track-config.png)
*图 3-1：数据中台项目管理 → 数字孪生抽屉中的「UE5 旗舰双轨调度」配置区，右上角实时显示 `UE5 可用 · 席位 0/3` 状态标签（1600×900 实拍）。*

---

### 3.3 GPU 渲染节点池管理与并发席位租约机制

当现场部署了多台 GPU 渲染服务器（例如 2 台 RTX 4090 + 1 台 L40S 备机）时，强烈建议使用卡片下半区的 **「GPU 渲染节点池（优先项目专属，次选全局共享）」** 进行统一托管。

#### 节点池运维操作步骤
1. 点击 **「新增节点」** 打开弹窗，填写：
   - **节点归属**：`当前项目专属节点`（仅服务当前项目，优先级最高）或 `全局共享渲染池节点（需全项目权限）`（`projectId = null`，当项目无专属节点时兜底共享）；
   - **节点名称**：建议含机房与显卡信息，如 `展厅机房 RTX-4090-01`；
   - **UE5 像素流壳页入口地址（必填）**：如 `/digital-twin/ue5/` 或 `https://gpu-01.internal/ue5/`；
   - **Pixel Streaming 2 信令地址（可选）**：如 `ws://10.0.0.11:8888`（留空则继承项目默认信令地址）；
   - **Stream ID**（默认 `default`）、**GPU 型号**（如 `NVIDIA RTX 4090`）、**最大并发席位**（默认 `2`，范围 `1`～`256`）、**调度优先级**（默认 `100`，数值越小越优先）、**启用**（默认开）、**健康状态**（默认 `HEALTHY`）。
2. **日常状态切换**：直接在节点列表「状态」列下拉框即可一键在 **在线（`HEALTHY`）**、**降权（`DEGRADED`）**、**离线（`OFFLINE`）** 之间切换：
   - **`HEALTHY`（在线健康）**：优先参与负载均衡调度；
   - **`DEGRADED`（亚健康降权）**：仅在所有 `HEALTHY` 节点席位占满时作为备用接收流量；
   - **`OFFLINE`（离线停用）**：立刻移出候选池，**并同步清空该节点上已有的活跃席位租约**，适合服务器停机维护或发版更新。
3. **后台无人值守自动探活与一键手动探活**：
   - 后端 `DigitalTwinUe5NodeHealthScheduler` 默认每 **15 秒**（`digital-twin.ue5.health-check.interval-ms`，可通过 `DIGITAL_TWIN_UE5_HEALTH_CHECK_ENABLED=false` 关闭）自动探测启用节点的远端信令/壳页端口连通性（强制经过 `EgressNetworkPolicy` 硬拦截云元数据地址防 SSRF）；
   - 连续 **2 次**（`failure-threshold`）探测失败自动标记 `[自动探活]` `OFFLINE` 并立即释放残留租约，恢复连通后自动切回 `HEALTHY`；管理员手动下拉选为 `OFFLINE` 维护的节点**不会被定时任务擅自恢复上线**；
   - 点击节点池右上角 **「立即探活」** 按钮可即时按当前真实连通性刷新节点状态与毫秒延迟。
4. **编辑与删除**：点击操作列铅笔图标修改配置，点击垃圾桶图标二次确认后删除（删除时同样立即释放该节点遗留租约）。

#### 调度算法与 90s 并发席位租约生命周期

```mermaid
sequenceDiagram
    participant W as 大屏组件 (BabylonRuntimeWidget)
    participant S as 中台双轨调度 (DigitalTwinUe5DualTrackService)
    participant P as GPU 节点池 (内存并发租约表)

    W->>S: POST /ue5/public/dispatch (projectId, preferredTrack, clientSessionKey)
    S->>P: 清理过期租约 (TTL > 90s)
    alt 已有同项目 + 同 clientSessionKey 的活跃租约
        P-->>S: 幂等复用原租约并续期 90s（防止刷新页面反复占席位）
    else 新申请席位
        S->>P: 优先项目专属节点，无专属则回退全局共享池
        Note over S,P: 选节点排序：HEALTHY 优于 DEGRADED → priority 小优先 → 负载率 active/max 低优先 → 活跃数少优先 → nodeId 升序
        alt 找到空闲席位
            P-->>S: 签发 ue5-<uuid> 租约 (TTL=90s) + 拼接参数后的 ue5EntryUrl
        else 全部席位已满
            P-->>S: 返回 CAPACITY_FULL（自动降级则回退 Babylon URL）
        end
    end
    S-->>W: 返回调度结果 (resolvedTrack / leaseId / activeSessions / maxSessions)
    loop 每 30 秒心跳保活
        W->>S: POST /ue5/public/leases/heartbeat (leaseId)
        S-->>W: 续期至 now + 90s，返回最新席位占比
    end
    alt 手动切回网页版 或 页面关闭 (pagehide / unmount)
        W->>S: POST /ue5/public/leases/release (优先 navigator.sendBeacon 防丢包)
        S->>P: 立即回收席位，供下一位大屏观众使用
    end
```

![数据中台 GPU 渲染节点池三态管理列表](./assets/digital-twin-4k-ue5-guide/08-cdp-ue5-gpu-node-pool.png)
*图 3-2：GPU 渲染节点池管理列表，展示 RTX 4090（在线 `HEALTHY` · P10）、L40S（降权 `DEGRADED` · P20）与 A100（离线 `OFFLINE` · P100）三态并行运维与即时状态切换（1600×900 实拍）。*

---

## 第四部分：大屏设计器与运行态一键切换操作指南

### 4.1 大屏设计器双轨策略配置

打开数据中台 **「大屏设计器」**，在画布中选中数字孪生组件（`BABYLON_RUNTIME`），在右侧属性面板的 **「数字孪生 Runtime」** 分组按以下顺序配置：

1. **运行方式**：选择 **`发布 Viewer（支持大屏联动）`**（`sourceType: externalRuntime`）。
2. **绑定模式**：
   - **`当前项目稳定版本`（`projectStable`，推荐）**：自动对接当前大屏所属项目的在线稳定地址与项目级 UE5 双轨调度配置；
   - **`固定已完成发布记录`（`projectRelease`）**：锁定某个特定历史发布版本，同时仍可走当前项目的 UE5 双轨调度；
   - **`手工 Runtime URL（高级）`（`manualUrl`）**：手动填写 `Runtime 页面地址（高级）`（Babylon 地址），此时下方会额外出现 **`UE5 像素流壳页地址（可选，用于双轨切换）`**（`ue5ManualUrl`），支持不依赖中台节点池的纯前端手工双轨切换。
3. **渲染引擎双轨策略**（`renderEngineStrategy`）：

| 下拉选项（配置值） | 适用场景 | 设计态画布右上角徽标 | 运行态行为说明 |
| --- | --- | --- | --- |
| **跟随项目默认**（`projectDefault`，默认） | 统一由运维在项目抽屉里集中管控 | 不显示（除非手工填了 `ue5ManualUrl` 显示 `UE5 双轨`） | 完全继承项目的 `renderTrack`；若项目未开启 UE5，发布态凭借预解析快照实现 **0 额外网络请求** |
| **始终使用 Babylon Web（轻量高并发）**（`babylon`） | 值班室普通屏、侧边辅助小窗，强制不消耗 GPU 席位 | `仅 Babylon`（蓝色） | 始终加载 Babylon 网页版（如已占 UE5 租约则主动释放） |
| **优先 UE5 旗舰像素流（满载自动降级 Babylon）**（`ue5AutoFallback`） | 展厅主屏、汇报专屏 | `UE5 双轨`（青色） | 进屏即申请 UE5 席位，拿不到席位或无健康节点时自动无缝落回 Babylon 并弹温和提示 |
| **仅 UE5 旗舰像素流**（`ue5Only`） | 严格要求只展示 UE5 渲染的专线屏 | `仅 UE5 旗舰`（青色） | 强制申请 UE5；席位满或离线时不自动降级，直接在组件内展示错误原因提示 |

4. **观演态一键切换胶囊**（`showRenderEngineSwitcher`）：
   - **`跟随项目双轨配置`（`projectDefault`，默认）**：按项目 `allowViewerSwitch` 决定；
   - **`始终显示（双轨可用时）`（`show`）**：强制显示切换浮窗（前提是双轨已配置且处于预览/已发布运行态）；
   - **`始终隐藏`（`hide`）**：大屏锁定运行，不让观众手动点击切换。

![大屏设计器数字孪生组件双轨属性与画布徽标](./assets/digital-twin-4k-ue5-guide/09-cdp-bigscreen-designer-dual-track.png)
*图 4-1：大屏设计器选中 `BABYLON_RUNTIME` 组件后，画布主视口右上角呈现 `UE5 双轨` 徽标，右侧属性面板配置绑定模式、渲染引擎双轨策略与观演态一键切换胶囊（1920×1080 实拍）。*

---

### 4.2 大屏运行态右上角毛玻璃一键切换实操

在大屏 **「预览」**（`/bigscreen-designer/preview/:id`）或 **「已发布页」**（`/bigscreen-designer/published/:id`，永久免登录）打开大屏后，只要项目/组件配置了双轨且允许切换，3D 视口右上角即会出现半透明毛玻璃切换胶囊：

- **当前位于 Babylon 网页轨**：
  - 左侧亮**蓝色状态圆点**，显示 **`Babylon 网页版 · UE5 <已占>/<总席位>`**；
  - 右侧按钮显示 **⚡ `切 UE5 旗舰`**。
- **当前位于 UE5 旗舰像素流轨**：
  - 左侧亮**翠绿色状态圆点**，显示 **`UE5 旗舰 · <节点名称> (<已占>/<总席位>)`**；
  - 右侧按钮显示 **⇄ `切网页版`**。

#### 点击切换时的完整运行流程
1. **点击 `切 UE5 旗舰`**：
   - 前端携带本组件唯一 `clientSessionKey` 调用公开接口 `POST /api/v1/digital-twin/ue5/public/dispatch`（`preferredTrack = "UE5_AUTO_FALLBACK"`）；
   - 调度成功拿到租约 `leaseId` 与目标节点 `ue5EntryUrl` 后，组件自动切换 `<iframe>` 地址并同步更新 `DigitalTwinIframeBridgeController` 的 `postMessage` 目标 Origin，大屏资产聚焦/搜索/区域视角按钮继续无缝生效；
   - 后台自动启动 **每 30 秒一次** 的 `/public/leases/heartbeat` 心跳保活，并监听 `pagehide` 与组件卸载，离场瞬间通过 `navigator.sendBeacon` 立即释放 GPU 席位。
2. **点击 `切网页版`**：
   - 前端立即释放当前 `leaseId`（`POST /public/leases/release`）并向 `dispatch` 声明 `preferredTrack = "BABYLON"`，GPU 席位计数立刻减 1，画面平滑切回 Babylon 4K 网页版。

![已发布大屏运行态右上角毛玻璃一键切换浮窗](./assets/digital-twin-4k-ue5-guide/10-cdp-bigscreen-runtime-switcher.png)
*图 4-2：已发布双轨大屏运行态，3D 数字孪生视口右上角展示毛玻璃一键切换浮窗 `● Babylon 网页版 · UE5 0/3 | ⚡ 切 UE5 旗舰`（1920×1080 实拍）。*

---

### 4.3 自动降级兜底场景实战说明

双轨架构最核心的工程价值是 **「任何一环出问题，大屏永远不断屏」**。下表列出 4 种常见降级场景下的真实用户视角与一线运维排查动作：

| 场景 / 原因码 | 触发条件 | 运行态用户看到的界面与提示 | 运维排查与恢复步骤 |
| --- | --- | --- | --- |
| **`CAPACITY_FULL`**<br>GPU 并发席位满载 | 所有在线节点 `activeSessions >= maxSessions` | 自动保留/切回 Babylon 4K 网页版，底部弹出可关闭的蓝色信息横幅：<br>**「UE5 GPU 渲染席位已满，已自动切换至流畅网页版（Babylon）」**，右上角显示如 `UE5 2/2` | 1. 在项目抽屉「GPU 渲染节点池」查看当前席位占比；<br>2. 扩容新增节点或调大高配卡 `maxSessions`；<br>3. 等待其他观众离场（或僵尸会话 90s TTL 自动回收）后点击「切 UE5 旗舰」即可接入 |
| **`NO_HEALTHY_NODE`**<br>无可用健康节点 | 节点池全部 `OFFLINE`/停用，且未填写直连 `ue5PlayerUrl`；或网络异常导致 dispatch 失败 | 自动回退 Babylon 网页版，底部弹出横幅：<br>**「暂无可用 UE5 渲染节点，已自动切换至流畅网页版（Babylon）」** | 1. 检查节点池中至少有 1 个节点处于 `启用=开` 且状态为 `HEALTHY` 或 `DEGRADED`；<br>2. 若使用项目专属节点且全部离线，请恢复专属节点或删除失效专属节点以回退全局共享池 |
| **`UE5_DISABLED`**<br>项目未启用 UE5 | 大屏组件指定了 UE5 策略，但项目总开关「启用 UE5 双轨调度」为关闭 | 自动回退 Babylon 网页版，底部弹出横幅：<br>**「当前项目未开启 UE5 旗舰渲染，正在使用流畅网页版（Babylon）」** | 到数据中台「项目管理 → 数字孪生 → UE5 旗舰双轨调度」打开「启用 UE5 双轨调度」并保存 |
| **播放器侧信令超时 / WebRTC 断连** | 中台成功分配了租约并加载 `ue5-player`，但渲染机信令端口未开、防火墙拦截 UDP/WebRTC 或超过 `fallbackTimeoutMs`（默认 `6000ms`） | `ue5-player` 状态机自动由 `connecting` 切入 `degraded-to-babylon`，内部无缝加载 `fallbackBabylonUrl` 嵌套 iframe 并重放大屏握手，所有大屏交互按钮继续可用 | 1. 在渲染服务器检查 Pixel Streaming 2 Signaling Server 与 `ZendingTwinRuntime.exe` 进程是否存活；<br>2. 核对 `ws://` / `wss://` 协议是否与大屏 HTTPS 一致；<br>3. 跨网段检查 STUN/TURN 与 WebRTC UDP 端口放行 |

![GPU 并发席位满载自动降级回退 Babylon 实拍](./assets/digital-twin-4k-ue5-guide/11-cdp-bigscreen-capacity-fallback.png)
*图 4-3：3/3 并发席位占满触发 `CAPACITY_FULL` 后，大屏自动无缝保留 Babylon 3D 渲染（零白屏），右上角实时反映 `UE5 3/3`，底部弹出可关闭的蓝色降级提示横幅（1920×1080 实拍）。*

---

## 第五部分：硬件选型建议、联调实测边界与常见问题 FAQ

### 5.1 硬件选型建议

以下为基于架构资源消耗特征整理的**部署推荐参考配置**（注：不同场景的三角面数、贴图尺寸、动态设备数量差异较大，上线前请务必在目标终端使用性能 HUD 实测验证）：

| 使用角色 / 终端类型 | 推荐渲染轨道 | 建议硬件配置（参考） | 建议运行档位 / 参数 |
| --- | --- | --- | --- |
| **普通值班 PC / 4K 核显一体机** | 轨道 A：Babylon 4K 网页轨 | Intel UHD 630 及以上核显 / 8–16 GB 内存 / Chrome 或 Edge 最新版（开启硬件加速） | 发布默认 **`balanced`**（自动识别 T0 核显收紧为 1080p 预算 + 30 FPS 闭环保帧 + 720p 后处理封顶）；超大库可显式切 `performance` |
| **展厅独显主控机（无需 UE5 服务器）** | 轨道 A：Babylon 4K 网页轨 | NVIDIA RTX 3060 / 4060 及以上独显（≥8 GB 显存）/ 16–32 GB 内存 | **`balanced`**（1440p 预算 + 2x MSAA + 轻量 SSR）或 **`fidelity`**（原生 4K 封顶 + 4x MSAA + 展厅精修预设） |
| **云端 UE5 旗舰像素流渲染节点** | 轨道 B：UE5 旗舰像素流轨 | Windows Server / Win11 + **NVIDIA RTX 4090 (24GB) 或 L40S (48GB)** + 64 GB 内存 + NVMe SSD + UE 5.4/5.5 | 单卡建议 4K 推流 `1～2` 席位或 1080p/1440p 推流 `2～4` 席位；多卡组成节点池并开启满载自动降级 |
| **数据中台调度服务器** | 调度服务与静态托管 | Java 17 + MySQL 8 + 内嵌/外置 Nginx（双轨租约表在内存中轻量维护，额外 CPU/内存开销极低） | 保持默认 90s 租约 TTL；外置 HTTPS 网关需开启 WebSocket `Upgrade` 透传 |

---

### 5.2 本轮联调实测通过项与验证边界声明

为了保证文档信息 100% 真实、可追溯，现如实披露本轮验证已覆盖范围与环境限制边界（**本文档绝不虚构任何未在真实硬件上测得的 UE5 渲染帧率或 Intel UHD 630 实机 FPS 数值**）：

#### 已验证通过项（自动化单测 + 构建门禁 + 全栈真实联调）
- **阶段一 4K 核显优化与展厅画质单测**：`babylon-3d-plus` `npm run test:4k-quality`（**12/12 通过**）、`npm run test:realistic-fps`（**10/10 通过**），覆盖 4K 像素预算封顶、T0 核显自动收紧、FPS 守护器 L0/L1/L2 滞回升降档、SSAO/SSR 高度封顶、3 套工业展厅预设连续切换无残留与单步撤销、DIST 20m 空间分块安全守门。
- **阶段二 UE5 契约、导出器与二进制像素流桥接单测**：`babylon-3d-plus` `npm run test:ue5`（**15/15 通过**），覆盖 Babylon ↔ UE5 双向位置/四元数/FRotator/相机/灯光换算精度、67 种内置特效映射、零 UE5 依赖目录/ZIP 导出（含 `ue5-scene-manifest.json` + `ue5-runtime-config.json` + `asset-hashes.json` 校验与脱敏）、Pixel Streaming 2 二进制帧（`UIInteraction=50`/`Response=255`）编解码、URL Query 动态配置合并、五态降级状态机与降级态透明 `postMessage` 代理重放；`npm run build` 与 `npm run build:ue5-player` 均通过；`ue5-runtime/` Python 与 PowerShell 脚本语法校验 0 错误。
- **数据中台前后端单测与全链路真实联调**：
  - 后端 Flyway `V109` 迁移与 `DigitalTwinProjectLookupAppServiceTest` + `DigitalTwinUe5DualTrackServiceTest` + `DigitalTwinControllerTest`（**11/11 通过**）；前端 `digitalTwinDualTrack` / `digitalTwinRuntimeHostBridge` / `PropertyPanel` 单元测试（**83/83 通过**）。
  - **12 个双轨与扩展接口真实联调全过**：管理端 6 个（`config/{detail,save}`、`nodes/{list,save,status,delete}`）、公开运行态 3 个（`public/dispatch`、`public/leases/heartbeat`、`public/leases/release`）及扩展 3 个（`public/runtime-entry` 无 Token 与非法 Token 均 200 不返 401、`projects/status` 返回 `ue5Summary`、`screens/{id}/published` 返回批量预解析 `dualTrack`），实测 Node01 → Node02 负载均衡、同 `clientSessionKey` 幂等复用、3/3 满载返回 `CAPACITY_FULL` 与 `UE5_ONLY` 返回 `UNAVAILABLE`。
  - **真实 Chrome 浏览器端到端交互实测全过（0 console errors / 0 page errors）**：
    - 3 套工业展厅预设实时切换；4K 视口（`1920×1080@2x`）真实触发 `2280×1223 (4K预算封顶)`、FPS 守护器降载（`degraded · 1.15× · 阴影1/2`；流畅档 `阴影1/3` + `SSAO ≤720p / SSR 预算暂停`）及 `WebGPU 体检: 就绪（支持 Fast 快照）`；
    - 导出与发布弹窗默认 `balanced` + DIST 静态环境合批；实测 UI 导出 UE5 Scene Bundle（目录与 ZIP 双格式），共享 GLB 自动 SHA-256 去重；
    - 独立 `ue5-player` 实测 3.5s 信令超时自动无缝回退嵌套 Babylon 3D iframe、手动切换「切换高清 UE5 ↔ 切换流畅网页版」闭环与 `zending.digital-twin.bridge` v1 三段握手；
    - 数据中台项目抽屉双轨保存、GPU 节点池（新增 → 切换 `OFFLINE` → 删除）闭环、大屏设计器双轨属性与画布 `UE5 双轨` 徽标、已发布大屏真实调用 `dispatch`（200）→ 等待 31 秒真实触发 `leases/heartbeat`（200）→ 切换与离场触发 `leases/release`（200）→ 占满 3/3 席位真实触发 `CAPACITY_FULL` 自动回退并弹出降级横幅。

#### 当前验证边界（需在目标硬件上由现场完成真机验收）
1. **无本机 UE 5.4/5.5 引擎与真实 Pixel Streaming 2 推流端**：本轮联调使用本地轻量级模拟信令服务验证了 `ue5-player` 的信令握手、超时/断连自动回退 Babylon 嵌套 iframe 与桥接透传，但尚未在安装 UE 5.4/5.5 的 RTX GPU 渲染机上实机编译 `ZendingTwinRuntime.uproject`、`ZendingTwinBridge` C++ 插件或实测真实 H.264/HEVC WebRTC 4K 推流帧率与画质。
2. **本机为虚拟显示环境，无 Intel UHD 630 核显 + 4K 物理真机 B-A-A-B 压测**：本轮联调宿主机为 `Microsoft Hyper-V Video` 虚拟显示环境（无物理直通显卡、无 Intel UHD 630 物理机），浏览器 3D WebGL 渲染与实拍截图基于开发态 `editor.allowSoftwareWebGL=1` 在真实 Chrome WebGL 下完成；具体某工厂真实大模型在 Intel UHD 630 4K 物理大屏上的最终实机 FPS，请使用现场工厂离线副本在目标大屏机执行 `node scripts/smoke-extreme-scene-performance.mjs --baab --fullscreen --profile` 采集实机对比数据。

---

### 5.3 高频运维与使用排障 FAQ

#### Q1：在大屏运行态点击「切 UE5 旗舰」没反应，或瞬间被打回 Babylon 网页版并弹出提示怎么办？
请按以下 3 步快速排查：
1. **看底部提示横幅**：
   - 提示「席位已满」（`CAPACITY_FULL`）→ 节点池并发已达上限，查看项目抽屉「GPU 渲染节点池」的 `active/max`，扩容或等待 90s 自动回收；
   - 提示「暂无可用 UE5 渲染节点」（`NO_HEALTHY_NODE`）→ 检查节点是否处于 `OFFLINE`/停用，或直连 `ue5PlayerUrl` 是否为空；
   - 提示「未开启 UE5 旗舰渲染」（`UE5_DISABLED`）→ 打开项目抽屉中的「启用 UE5 双轨调度」开关并保存。
2. **打开浏览器 F12 → Network 面板**：检查 `POST /api/v1/digital-twin/ue5/public/dispatch` 的响应 JSON 中 `resolvedTrack`、`degradeReason` 和 `ue5EntryUrl` 是否符合预期。
3. **如果是进入 UE5 几秒后才退回 Babylon**：属于 `ue5-player` 侧信令超时或 WebRTC 失败，重点检查 `signalingUrl` 端口连通性、`ws://` vs `wss://` 协议匹配和防火墙。

#### Q2：4K 核显大屏打开 Babylon 网页版依然觉得卡顿，如何用性能 HUD 精准定位？
1. 在编辑器（或预览态）勾选工具栏 **「性能」** 并点击展开 HUD；
2. 先看 **`绘图缓冲`**：确认是否带 `(4K预算封顶)` 且分辨率未超过 `1920×1080`（如仍是 `3840×2160`，说明当前跑在 `fidelity` 档，请重新以 `balanced` 或 `performance` 档发布，或临时在 URL 拼 `?perfProfile=performance` 验证）；
3. 再看 **`GPU 档位`** 与 **`智能保帧`**：若 `GPU 档位` 为 `T0` 且 `Draw Calls` 超过 400，检查发布时是否勾选了 **「启用 DIST 静态环境自动合批优化」**，并在光照面板检查是否勾选「跳过小货物与细件投影」和「仅地面接收阴影」；
4. 若 `SSAO / SSR` 显示 SSR 仍在激活，确认是否通过 URL 强行覆写了 `fidelity` 档导致未自动暂停 SSR。

#### Q3：为什么我的 4K 大屏上明明配了 `balanced` 档，怎么确认核显真的触发了 1080p 自动收紧？
在 4K 核显机器打开页面后，检查性能 HUD 的 3 个直观信号：
- `绘图缓冲` 显示约 `1920×1080 (4K预算封顶)` 而非 `2560×1440`；
- `智能保帧` 的阴影分频基准为 `阴影1/3`（独显 `balanced` 为 `阴影1/2`）；
- `SSAO / SSR` 显示 `≤720p / 预算暂停`（若场景开了 SSR）。
注意：**如果在 URL 里手动写了 `?perfProfile=balanced`，系统会尊重你的显式指定而不再触发核显自动收紧**，日常部署直接访问不带 `?perfProfile=` 的稳定地址即可享受自动适配。

#### Q4：数据中台部署在 HTTPS 域名下，Pixel Streaming 2 信令 `ws://` 连不上怎么办？
浏览器在 HTTPS 页面内会严格拦截明文 `ws://` 连接（Mixed Content）。请在外置 HTTPS 反向代理（如 Nginx）为信令服务配置 `wss://` 反向代理，并透传 WebSocket 升级头：

```nginx
location /ue5-signaling {
    proxy_pass http://10.0.0.11:8888;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $http_host;
    proxy_read_timeout 3600s;
    proxy_send_timeout 3600s;
}
```
配置完成后，在中台项目或 GPU 节点池的 **「Pixel Streaming 2 信令地址」** 填入站内相对路径 `/ue5-signaling` 或 `wss://your-domain.com/ue5-signaling` 即可，`ue5-player` 会自动匹配 `wss://` 协议。

#### Q5：切换 UE5 或降级回 Babylon 后，大屏的「资产搜索聚焦」「区域视角」按钮失效怎么办？
大概率是跨域白名单 `allowedParentOrigins` 未包含当前大屏页面的 Origin（协议 + 主机 + 端口，不含路径）：
- **Babylon 轨**：在编辑器「发布到数据中台 → 大屏嵌入配置」中补充大屏页面的纯 Origin（如 `https://screen.example.com`），或在数据中台项目运行配置中更新；
- **UE5 轨**：检查 `ue5-player` 同目录 `ue5-runtime-config.json` 中的 `allowedParentOrigins` 数组是否包含了大屏父页面的 Origin。

#### Q6：已有的旧数字孪生场景和已发布的旧大屏升级后会被影响吗？
**完全不受影响，100% 向后兼容**：
- `V109` 只新增两张独立表，不修改原有表结构；所有既有项目默认 `enabled = false`（纯 Babylon 模式）；
- 大屏设计器中旧组件缺失 `renderEngineStrategy` 字段时自动归一为 `projectDefault`；已发布大屏快照中未开启 UE5 的项目严格 **0 额外网络请求**；
- 历史已发布的旧 Babylon Viewer 未写 `performanceProfile` 时保持原有 `fidelity` 渲染行为，不会改变老项目的画面表现。

#### Q7：同一个大屏浏览器反复 F5 刷新页面，会不会把 GPU 节点的并发席位刷满锁死？
**不会**。系统有三重防僵尸机制：
1. **同客户端幂等复用**：`BabylonRuntimeWidget` 每次调度都会附带 `clientSessionKey`，中台识别到同一项目同一客户端已有健康租约时直接复用并刷新 TTL，不扣新席位；
2. **离场即时释放**：页面关闭、跳转或组件卸载时触发 `pagehide` 事件，通过 `navigator.sendBeacon` 向 `/api/v1/digital-twin/ue5/public/leases/release` 发送可靠释放请求；
3. **90s TTL 自动过期兜底**：即使终端直接断电或拔网线，未收到 30s 心跳续期的租约在 90 秒后由调度器自动清理释放。

#### Q8：大屏组件把策略设成「仅 UE5 旗舰像素流（`ue5Only`）」后，节点满载或全离线会发生什么？
`ue5Only` 代表「严格不自动降级」。一旦遇到 `CAPACITY_FULL`、`NO_HEALTHY_NODE` 或 `UE5_DISABLED`，调度接口会返回 `resolvedTrack = "UNAVAILABLE"`，大屏组件内会显示明确的中文错误告警而**不会**回退到 Babylon 网页版。因此除极少数强验收场景外，生产大屏一律推荐选择 **`优先 UE5 旗舰像素流（满载自动降级 Babylon）`**（`ue5AutoFallback`）或 **`跟随项目默认`**。

#### Q9：开启「DIST 静态环境自动合批优化」会改坏源工程里的建筑模型，或导致动态设备（AGV/机械臂）无法移动吗？
**都不会**：
- **零源工程污染**：优化器只在发布/导出的临时 `DIST` 目录工作，`SOURCE` 源工程 ZIP 与本地工程文件一个字节都不会改；
- **精准范围隔离**：20m 空间切块只针对 `environments/` 下的纯静态环境 GLB；带动画、骨骼、脚本、遥测或受保护光照纹理的模型会被自动跳过，动态设备完全不受影响；且合并后有三角面数、包围盒、图片 SHA-256 守恒门禁，任一异常即自动回退原文件。

#### Q10：没有安装 UE5 引擎、也没有独立显卡的普通办公电脑，能不能导出 UE5 场景包？
**可以**。`UE5 Scene Bundle` 导出完全不依赖 UE5 引擎、也不调用 GPU，在任意装有 `ZENDING 3D EDITOR` 的 Windows 电脑上都能导出包含 `ue5-scene-manifest.json`、`ue5-runtime-config.json`、`asset-hashes.json` 和去重资源的目录或 ZIP 包；导完后只需把 ZIP 发给部署有 UE 5.4/5.5 的 GPU 渲染服务器运行 `import_zending_bundle.py` 即可。
