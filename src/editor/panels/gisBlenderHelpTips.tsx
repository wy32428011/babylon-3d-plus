import type { ReactNode } from 'react';
import { HelpTip } from '../ui/HelpTip';

type BlenderHelpTipProps = {
  label: string;
  title: string;
  wide?: boolean;
  className?: string;
  children: ReactNode;
};

/**
 * GIS + Blender 1:1 建模工作台专用「?」图标说明按钮：
 * - 统一使用圆圈问号图标（variant="help"），悬停/聚焦/点击锁定均可查看；
 * - 不受只读或构建忙碌状态禁用，随时可查阅具体操作方法。
 */
export function GisBlenderHelpTip({
  label,
  title,
  wide = true,
  className,
  children,
}: BlenderHelpTipProps) {
  const combinedClass = [wide ? 'help-tip-wide' : '', className].filter(Boolean).join(' ') || undefined;
  return (
    <HelpTip variant="help" label={label} title={title} className={combinedClass}>
      {children}
    </HelpTip>
  );
}

/** 弹窗顶栏总览：完整 5 步快速上手使用方法。 */
export function GisBlenderOverviewHelpTip() {
  return (
    <GisBlenderHelpTip
      label="GIS + Blender 1:1 建模完整使用方法"
      title="使用指南：GIS + Blender 1:1 环境建模 5 步上手"
      className="gis-blender-header-help"
    >
      <ol>
        <li>
          <strong>前置环境（顶部工具链）</strong>：确认 <code>Blender</code> 为绿色已就绪（推荐 4.0+ /
          5.2+）；未配置时点「配置本机 Blender 引擎」指定 <code>blender.exe</code>。无 Blender
          也可先用底部「仅生成标准技能工作区」导出脚本与清洗数据。
        </li>
        <li>
          <strong>页签 1（选址与清洗）</strong>：搜地名或粘贴经纬度定原点 → 选矢量/卫星底图源 →
          点「预演采集与清洗统计」核对数据 → 在 2D ENU 网格图拉框剔除拆迁旧房。
        </li>
        <li>
          <strong>页签 2（核心精修与光照）</strong>：按需在 2D 地图点选放置核心建筑（Hero）与独立 3D
          招牌 → 选择「白天 / 蓝调夜景 / 昼夜双版」与渲染预设。
        </li>
        <li>
          <strong>页签 3（一键构建与验收）</strong>：点底部「开始 GIS + Blender 1:1
          建模」，完成后核对正射零位移（<code>dx=0, dy=0 px</code>），可随时切换应用「白天 /
          蓝调夜景」1:1 环境模型到当前场景（支持 <code>Ctrl+Z</code> 撤销）。
        </li>
        <li>
          <strong>页签 4（无人机航拍）</strong>：生成 <code>.blend</code> 后进入页签 4，选 360° 环绕或低空
          FPV 在地图点选中心/航点；FPV 务必先跑「14 向净空碰撞预检（<code>--dry-check</code>）」通过后再渲染视频。
        </li>
      </ol>
      <p>
        <strong>操作技巧：</strong>悬停任意步骤旁的 <code>?</code> 可速览用法，点击 <code>?</code>{' '}
        可锁定提示框方便对照操作，按 <code>Esc</code> 或点击空白处关闭。
      </p>
    </GisBlenderHelpTip>
  );
}

/** 顶部工具链栏：Blender / Python / FFmpeg 前置配置方法。 */
export function GisBlenderToolchainHelpTip() {
  return (
    <GisBlenderHelpTip
      label="工具链前置环境配置使用方法"
      title="前置环境要求与配置方法"
    >
      <ul>
        <li>
          <strong>Blender（建模与航拍必需，仅 Electron 桌面端可用）</strong>：点右侧「配置本机 Blender
          引擎」浏览选择 <code>blender.exe</code>（与光照烘焙共用同一本机配置，支持 4.0+，推荐 5.2+），保存后点「重新检测」变绿即可。
        </li>
        <li>
          <strong>Python（可选）</strong>：核心建模脚本直接在 Blender 内置 Python 中零三方依赖运行；仅勾选「启用 Overture
          Maps STAC 建筑/水体分片」时才需要本机系统 Python 安装 <code>duckdb</code>（未安装仍可离线导入本地 GeoJSON）。
        </li>
        <li>
          <strong>FFmpeg（可选）</strong>：安装并加入系统 <code>PATH</code> 后，页签 4 航拍结束会自动压制 H.264
          MP4；未安装时仍会保留高清 JPEG 序列并在结果区给出可直接复制的 <code>ffmpeg</code> 命令。
        </li>
      </ul>
    </GisBlenderHelpTip>
  );
}

/** Tab 1 · Step 1：选址检索与 ENU 原点锁定使用方法。 */
export function GisBlenderStep1HelpTip() {
  return (
    <GisBlenderHelpTip
      label="Step 1 选址与原点锁定使用方法"
      title="Step 1：如何选址并锁定 1:1 米制原点"
    >
      <ol>
        <li>
          <strong>快速定位</strong>：在检索框输入园区、高校或地标名称（公网 OSM Nominatim），或直接粘贴十进制经纬度（如{' '}
          <code>31.525, 120.285</code>，纯离线/内网同样可用），回车或点「检索定位」，点击候选条目即可锁定 ENU 原点。
        </li>
        <li>
          <strong>核对参数</strong>：从高德/腾讯拾取的坐标选 <code>GCJ-02</code>，GPS/天地图/OSM/Google 选{' '}
          <code>WGS-84</code>；建图半径常规园区建议 <code>300–600 m</code>（越大瓦片与面数越多）；正北偏角与厂房方向保持一致。
        </li>
        <li>
          <strong>同步到场景</strong>：如希望生成的 1:1 模型与当前 3D 场景瓦片底图、倾斜摄影亚毫米对齐，点击右上角「同步锚点到场景
          GIS」（支持 <code>Ctrl+Z</code> 撤销）。
        </li>
        <li>
          <strong>工程标识（slug）</strong>：仅限英文/数字/短横线/下划线，工作区独立存放在{' '}
          <code>.babylon-editor/gis-modeling/&lt;slug&gt;/</code>，绝不覆盖旧工程。
        </li>
      </ol>
    </GisBlenderHelpTip>
  );
}

/** Tab 1 · Step 2：矢量数据源与卫星正射底图使用方法。 */
export function GisBlenderStep2HelpTip() {
  return (
    <GisBlenderHelpTip
      label="Step 2 数据源与底图选择使用方法"
      title="Step 2：如何搭配矢量与正射卫星底图"
    >
      <ul>
        <li>
          <strong>矢量来源模式</strong>：已在场景 GIS 面板导入 GeoJSON 优先选「混合模式」（场景矢量优先 + OSM
          自动补全周边）；纯内网无外网选「仅纯离线模式」；空白园区直接拉周边建筑道路水系选「仅在线 OSM Overpass」。
        </li>
        <li>
          <strong>正射卫星底图</strong>：国内园区推荐「高德最新卫星图 z18」（加载极快且自动 GCJ-02
          纠偏）或「Esri World Imagery」（WGS-84 无偏移）；已在场景挂好本地离线瓦片目录可选「复用当前场景 GIS 面板底图」。
        </li>
        <li>
          <strong>缩放级别与高程</strong>：默认 <code>19</code> 级兼顾清晰度与速度（高德源原生上限为{' '}
          <code>z18</code>，半径 <code>&gt; 800 m</code> 或瓦片数超限时系统也会自动收敛缩放级防卡顿）；勾选 SRTM 30m 9×9 可自动诊断地形起伏与平原{' '}
          <code>z=0</code> 适配。
        </li>
        <li>
          <strong>Overture Maps 增强</strong>：本机 Python 有 <code>duckdb</code> 时可勾选在线分片补全，也可点「+
          导入本地 Overture / 外部 GeoJSON」离线挂载。
        </li>
      </ul>
    </GisBlenderHelpTip>
  );
}

/** Tab 1 · Step 3：脏数据清洗与预演使用方法。 */
export function GisBlenderStep3HelpTip() {
  return (
    <GisBlenderHelpTip
      label="Step 3 脏数据清洗与预演使用方法"
      title="Step 3：如何预演统计并剔除拆迁旧框"
    >
      <ol>
        <li>
          <strong>先预演再建模</strong>：点击「预演采集与清洗统计（不启动 Blender）」，数秒即可拉取数据并在下方
          2D ENU 网格图预览清洗后的建筑、道路、水体与预计瓦片数。
        </li>
        <li>
          <strong>剔除拆迁幽灵框</strong>：发现已拆除的老建筑时，可在下方 2D 地图切到「拉框拆迁排除区」依次点两个对角点，或点「+
          添加拆迁伪框剔除区」手填局部米制范围 <code>X0/Y0/X1/Y1</code>。
        </li>
        <li>
          <strong>零穿模乔木</strong>：勾选生成阔叶乔木后，系统自动避让建筑、Hero、道路与水体安全掩膜布树；通过「树木密度（
          <code>0.2–2.5</code>）」调节绿化疏密。
        </li>
      </ol>
    </GisBlenderHelpTip>
  );
}

/** 2D ENU 交互网格地图工具栏通用使用提示（Tab 1 / Tab 2 / Tab 4 复用）。 */
export function GisEnuMapHelpTip() {
  return (
    <GisBlenderHelpTip
      label="2D ENU 网格地图交互拾取使用方法"
      title="如何使用 2D ENU 交互式坐标地图"
    >
      <ul>
        <li>
          <strong>先预演看轮廓</strong>：在页签 1 点「预演采集与清洗统计」后地图会显示真实建筑/道路/水体；完成一次建模后还可勾选「叠加卫星底图」对照实景。
        </li>
        <li>
          <strong>坐标与比例</strong>：红线为南北零线（<code>E=0</code> 竖轴）、蓝线为东西零线（<code>N=0</code>{' '}
          横轴），图右为东（<code>+E</code>）、图上为北（<code>+N</code>），网格单位为真实米（
          <code>1 m = 1 Blender unit</code>）；移动鼠标可在左下角实时读取 <code>(E, N)</code>。
        </li>
        <li>
          <strong>6 种点选模式</strong>：先点击顶部模式按钮再点击画布——
          <code>仅读坐标</code> 查位置；<code>拉框拆迁排除区</code> 依次点两个对角点画排除区；
          <code>点选核心建筑</code> / <code>点选 3D 招牌</code> 直接在落点新建条目；
          <code>点选环绕中心</code> / <code>点选 FPV 航点</code> 实时写入页签 4 航拍轨道。
        </li>
      </ul>
    </GisBlenderHelpTip>
  );
}

/** Tab 2：核心精细建筑 Hero 配置使用方法。 */
export function GisBlenderHeroHelpTip() {
  return (
    <GisBlenderHelpTip
      label="核心精细建筑 Hero 配置使用方法"
      title="如何配置核心精细建筑（Hero 模块）"
    >
      <ol>
        <li>
          <strong>快速落位</strong>：点击右上角「+ 添加核心精细建筑」手填，或在下方 2D 地图切到「点选核心建筑」直接点击厂房中心即可生成。
        </li>
        <li>
          <strong>精调尺寸与风格</strong>：设置长 <code>L</code>、宽 <code>W</code>、偏角、檐高/脊高，按需选屋顶（双坡山墙 / 四坡瓦顶 / 平顶）、立面材质（工业钢板 / 玻璃幕墙 / 住宅公建），并可勾选悬浮
          0.30m 屋顶 3D 光伏板阵列。
        </li>
        <li>
          <strong>自动去重与立体字</strong>：与 Hero 重叠的粗略 OSM 旧框会在清洗阶段自动剔除（无需重复画排除框）；填写「3D
          立体字招牌」和朝向即可自动附着实体 3D 文字。
        </li>
      </ol>
    </GisBlenderHelpTip>
  );
}

/** Tab 2：独立 3D 立体招牌使用方法。 */
export function GisBlenderSignHelpTip() {
  return (
    <GisBlenderHelpTip
      label="独立 3D 立体招牌配置使用方法"
      title="如何放置独立 3D 立体招牌 / 大门景墙字"
    >
      <ul>
        <li>
          <strong>添加方式</strong>：点「+ 添加独立 3D 招牌字」手填，或在下方 2D 地图切到「点选 3D
          招牌」后直接点击园区大门或楼顶目标位置。
        </li>
        <li>
          <strong>坐标与朝向</strong>：<code>X / Y</code> 为 ENU 东/北米制坐标，<code>Z</code> 为离地高度（m），
          <code>法向 (°)</code> 决定文字朝向（<code>-90°</code> 朝正南、<code>0°</code> 朝正东、<code>90°</code>{' '}
          朝正北、<code>180°</code> 朝正西）。
        </li>
        <li>
          <strong>跨端兼容</strong>：Blender 中永久转为实心 Mesh 并随 <code>.glb</code> 导出，在编辑器与 Web Viewer
          中无需字体文件即可稳定显示。
        </li>
      </ul>
    </GisBlenderHelpTip>
  );
}

/** Tab 2：昼夜光照、渲染预设与自动导入使用方法。 */
export function GisBlenderLightingPresetHelpTip() {
  return (
    <GisBlenderHelpTip
      label="昼夜光照与渲染预设使用方法"
      title="光照模式与渲染预设怎么选"
    >
      <ul>
        <li>
          <strong>光照与交付模式</strong>：常规白天选「白天物理天空」；夜景氛围选「蓝调时刻夜景」；想在场景里一键切换昼夜或同时拍昼夜航拍选「昼夜双版一次产出」。
        </li>
        <li>
          <strong>渲染成图预设</strong>：只想最快拿到 1:1 模型进编辑器选「极速仅导出 <code>.blend + .glb</code>」；要核验与底图零偏移选「标准交付（<code>.glb + top_ortho.png</code>）」；需宣传多角度看板选「全套交付（含 8–10 机位透视图）」。
        </li>
        <li>
          <strong>高空标注与自动导入</strong>：「正射图叠加高空中文标注」仅用于 <code>top_ortho.png</code>{' '}
          核图（强制关闭阴影且导出 <code>.glb</code> 自动排除）；勾选自动导入后，构建结束即按{' '}
          <code>1 m = 1 unit</code> 与正北偏角对齐应用到当前场景环境（支持 <code>Ctrl+Z</code> 撤销），双版模式下可指定默认激活白天或蓝调夜景。
        </li>
      </ul>
    </GisBlenderHelpTip>
  );
}

/** Tab 3：建模产物验收、应用与导出使用方法。 */
export function GisBlenderBuildOutputHelpTip() {
  return (
    <GisBlenderHelpTip
      label="建模产物应用与昼夜切换使用方法"
      title="Step 6：如何验收、应用与交付建模产物"
    >
      <ol>
        <li>
          <strong>启动构建</strong>：点底部蓝色「开始 GIS + Blender 1:1
          建模」运行无头建模，期间可在进度条观察阶段并随时点「取消当前任务」。
        </li>
        <li>
          <strong>应用与昼夜切换</strong>：勾选自动导入时构建完即已应用；也可点击右上角「应用白天 1:1 环境」/「应用蓝调夜景 1:1
          环境」随时一键切换变体（按 1:1 米制原点对齐，支持 <code>Ctrl+Z</code> 撤销）。
        </li>
        <li>
          <strong>检查与导出交付</strong>：在下方可切换预览 ENU 审计图、正射渲染图与 8–10 机位看板；点「导出标准技能项目包」可打包完整脚本与模型交付，点「打开目录」查看本地产物。
        </li>
      </ol>
    </GisBlenderHelpTip>
  );
}

/** Tab 3：正射零位移量化校核使用方法。 */
export function GisBlenderOrthoCheckHelpTip() {
  return (
    <GisBlenderHelpTip
      label="正射零位移量化校核使用方法"
      title="如何解读并使用正射零位移校核"
    >
      <ul>
        <li>
          <strong>触发条件</strong>：页签 1 选择非「不抓取卫星图」的底图源，且页签 2 渲染预设选「标准交付」或「全套交付」时，建模结束会自动把渲染的{' '}
          <code>top_ortho.png</code> 与原始正射卫星底图做像素滑窗相关性比对。
        </li>
        <li>
          <strong>验收标准</strong>：显示 <code>dx = 0 px, dy = 0 px</code> 表示 3D 建模与真实卫星底图零偏移对齐；若检出偏移，请回页签
          1 核对锚点坐标系（<code>WGS-84</code> vs <code>GCJ-02</code>）后重建。
        </li>
        <li>
          <strong>手动复核</strong>：若手动修改或替换了渲染图，可点击「重新执行零位移校核」立即复测。
        </li>
      </ul>
    </GisBlenderHelpTip>
  );
}

/** Tab 4：无人机航拍漫游与 FPV 14 向净空碰撞预检使用方法。 */
export function GisBlenderDroneHelpTip() {
  return (
    <GisBlenderHelpTip
      label="Step 7 无人机航拍漫游使用方法"
      title="Step 7：如何制作 360° 环绕与 FPV 航拍视频"
    >
      <ol>
        <li>
          <strong>前置条件</strong>：先在底部完成建模产出 <code>.blend</code>（拍夜景需在页签 2 选「蓝调时刻夜景」或「昼夜双版」先构建，再勾选下方「使用蓝调夜景工程渲染」）。
        </li>
        <li>
          <strong>360° 呼吸环绕</strong>：在下方 2D 地图点「点选环绕中心」点击园区核心建筑，调节基准半径{' '}
          <code>R0</code>、呼吸变距 <code>dR</code> 与高度 <code>Z0 / dZ</code>，产出首尾无缝循环镜头。
        </li>
        <li>
          <strong>低空 FPV 穿梭</strong>：切换为 FPV 模式后默认带有示例航点，建议先「移除」不需要的旧点，再在 2D 地图点「点选 FPV
          航点」按顺序追加至少 3 个节点，并微调各航点飞行高度 <code>Z</code>。
        </li>
        <li>
          <strong>先干检再渲染</strong>：FPV 务必先点「先执行 14 向净空碰撞预检（<code>--dry-check</code>）」确认段间碰撞为{' '}
          <code>0</code> 且最小净空 <code>≥ 2.0 m</code>（直接点渲染也会自动先检并在不通过时拦截）；若报错请按问题帧提示抬高或移开航点再测。
        </li>
        <li>
          <strong>续渲与 MP4 压制</strong>：建议保持勾选「开启断点续渲（<code>--resume</code>）」防中途中断重渲；本机有
          FFmpeg 时勾选自动压制直接出 H.264 MP4，同时生成 8 帧时间轴巡检图。
        </li>
      </ol>
    </GisBlenderHelpTip>
  );
}

/** 底部主操作栏：两种构建按钮的区别说明。 */
export function GisBlenderFooterBuildHelpTip() {
  return (
    <GisBlenderHelpTip
      label="工作区生成与一键建模按钮使用方法"
      title="两个构建按钮有什么区别"
    >
      <ul>
        <li>
          <strong>仅生成标准技能工作区</strong>：不启动 Blender，只执行 Step 1–3 数据采集、卫星底图拼接与脏数据清洗，将标准
          Python 建模脚本、<code>site_feed</code> 与 ENU 审计图落盘至工作区目录；适合本机暂未安装 Blender 或先手工审校脚本。
        </li>
        <li>
          <strong>开始 GIS + Blender 1:1 建模</strong>：一键执行 Step 1–6 全流程（采集清洗 → 程序化昼夜贴图 → 无头
          Blender 合批建 <code>.blend</code>/<code>.glb</code> → 正射零位移校核 → 按需自动 1:1 米制导入当前场景）。
        </li>
      </ul>
    </GisBlenderHelpTip>
  );
}
