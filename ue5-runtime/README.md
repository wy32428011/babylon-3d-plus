# ZENDING 3D EDITOR · UE5 旗舰运行端模板（UE 5.4 / 5.5）

本目录是独立于 Electron / Vite 构建闭包的 **Unreal Engine 5 旗舰渲染端模板工程**，与 `ZENDING 3D EDITOR` 导出的标准 **UE5 Scene Bundle**（`ue5-scene-manifest.json` + 去重 GLB / HDR / GeoJSON 资源）及独立 Web 像素流壳页 `src/ue5-player/` 配套使用。

## 目录结构

| 路径 | 职责 |
| --- | --- |
| `ZendingTwinRuntime.uproject` | UE 5.4 / 5.5 工程描述符（启用 `PixelStreaming2`、`glTFRuntime`、`CesiumForUnreal`、`Niagara`、`PythonScriptPlugin`） |
| `Plugins/ZendingTwinBridge/` | 核心运行时插件：加载场景包、索引 `entityId`/`assetCode`、消费 MQTT 与时光回溯 v2、同步 Cesium GIS、桥接 Pixel Streaming 2 DataChannel |
| `Scripts/import_zending_bundle.py` | UE5 Editor Python 无头导入脚本，将 `UE5 Scene Bundle` 一键批量导入生成持久化 `.umap` 关卡 |
| `Deploy/start-pixel-streaming.ps1` | Pixel Streaming 2 多实例 GPU 渲染进程启动脚本 |

## 坐标系与单位契约

ZENDING 导出器自动将 Babylon.js（左手系、Y-up、单位：米）无损映射至 UE5（左手系、Z-up、单位：厘米）：

- 位置：`UE.X = Babylon.Z * 100`，`UE.Y = Babylon.X * 100`，`UE.Z = Babylon.Y * 100`
- 缩放：`UE.SX = Babylon.SZ`，`UE.SY = Babylon.SX`，`UE.SZ = Babylon.SY`
- 旋转：通过基底偶置换矩阵 $P$（$\det(P)=+1$）做四元数相似变换，输出 UE5 `FRotator (Pitch, Yaw, Roll)` 与 `FQuat`，保持空间手性严格一致，绝无镜像翻转。

## 环境前提与快速上手

1. 在具备 NVIDIA RTX 独显的机器或渲染服务器上安装 **Unreal Engine 5.4 或 5.5** 及官方 **Pixel Streaming 2** / **Cesium for Unreal** / **glTFRuntime** 插件。
2. 在 ZENDING 3D EDITOR 的「导出部署工程」弹窗中切换至 **「UE5 场景交换包（UE5 Scene Bundle）」**，导出标准场景包（本机无需安装 UE5 即可完整导出）。
3. 将导出的场景包复制到 UE5 机器后，可通过以下命令行无头导入生成关卡：

```powershell
UnrealEditor-Cmd.exe ZendingTwinRuntime.uproject `
  -ExecutePythonScript="Scripts/import_zending_bundle.py" `
  -BundleDir="C:\path\to\MyFactory-ue5-bundle" `
  -TargetMap="/Game/ZendingImported/MyFactory"
```

4. 打包后通过 `Deploy/start-pixel-streaming.ps1` 启动渲染实例，并配合 `npm run build:ue5-player` 生成的 Web 像素流壳页与数据中台大屏无缝对接（100% 兼容 `zending.digital-twin.bridge` v1，席位满载或信令超时自动降级至 Babylon Web Viewer）。
