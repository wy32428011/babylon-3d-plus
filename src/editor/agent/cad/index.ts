import type { EditorAgentToolDefinition } from '../../../../electron/shared/editorAgent.ts';

export * from '../managedAssetPath.ts';
export * from '../cadReferenceSceneState.ts';
export * from './cadLayerClassifier.ts';
export * from './rawDxfExtractor.ts';
export * from './analyzeImportedCad.ts';
export * from './cadReferenceSceneCalibrator.ts';
export * from './cadWarehouseRecognizer.ts';
export * from './cadEquipmentExtractor.ts';
export * from './cadParametricFittingEngine.ts';
export * from './cadModelAlignmentEngine.ts';
export * from './cadEquipmentPlacementEngine.ts';
export * from './cadWarehouseAudit.ts';
export * from './generateCadEnvironmentPlan.ts';
export * from './applyCadEnvironmentPlan.ts';

/** 供渲染进程 `toolRegistry` 注册的 CAD 参考样板场景校准 L0 工具定义。 */
export const CAD_REFERENCE_SCENE_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: 'load_cad_reference_scene',
    title: '加载或关联参考样板场景（.scene.json）校准配置',
    description:
      '只读学习一份已搭好的 .scene.json 场景（或当前已打开的成品场景）作为参考样板，自动提取常用模型官方名、参数默认值、落地标高 Y、非单位缩放（如 0.01）、堆垛机朝向习惯与中文文字锚点映射，并立即用于后续 CAD 识别、选模推荐与摆放参数拟合（支持全图与 3D 视口 CAD 框选区域）。',
    riskTier: 'L0',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        useCurrentScene: {
          type: 'boolean',
          description: '设为 true 时直接将当前已打开的场景学习为参考样板。',
        },
        sceneJson: {
          type: 'string',
          description: '可选直接传入参考样板 .scene.json 文本内容。',
        },
        sourceLabel: {
          type: 'string',
          description: '可选样板显示名称或来源文件名。',
        },
        openFileDialog: {
          type: 'boolean',
          description: '设为 true（或未传 useCurrentScene/sceneJson）时在桌面端弹出本地 .scene.json 只读选择对话框。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_cad_reference_scene',
    title: '查看或清除当前关联的 CAD 参考样板校准档案',
    description:
      '查看当前已关联参考样板学到的模型配置（官方名、参数默认值、落地标高 Y、缩放、朝向与文字锚点映射），或传入 clear=true 清除参考样板关联。',
    riskTier: 'L0',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        clear: {
          type: 'boolean',
          description: '设为 true 时解除当前参考样板场景关联。',
        },
      },
      additionalProperties: false,
    },
  },
];

/** 供渲染进程 `toolRegistry` 直接注册的 CAD 场景构建全套 L0 / L1 / L2 工具定义。 */
export const CAD_AGENT_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: 'analyze_imported_cad',
    title: '分析已导入 CAD 图纸',
    description:
      '审查当前场景中的 CAD/DXF 参考图，校验源单位至米（m）的换算关系，识别墙体、立柱、地面边界、货架库位阵列、输送/AGV路径与功能分区标注，并输出异常与离群诊断。',
    riskTier: 'L0',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: {
          type: 'string',
          description: '可选目标 CAD 参考图实体 ID；省略时优先分析当前选中的 CAD 图纸或主图纸。',
        },
        layerRoleOverrides: {
          type: 'object',
          description:
            '可选图层名到语义角色（wall/column/floor_boundary/rack_storage/conveyor_path/zone_annotation/door_opening/agv_network/security_fence/unclassified）的覆盖映射。',
          additionalProperties: {
            type: 'string',
            enum: [
              'wall',
              'column',
              'floor_boundary',
              'rack_storage',
              'conveyor_path',
              'zone_annotation',
              'door_opening',
              'agv_network',
              'security_fence',
              'unclassified',
            ],
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'inspect_cad_equipment_features',
    title: '深度识别 CAD 图块设备与标注并匹配模型库',
    description:
      '只读提取 CAD 图纸（支持按用户框选的矩形区域 regionBounds 精确裁剪）中全部设备块（保留 DXF 原始块名）、封闭设备轮廓、主轴朝向、邻近设备编号与尺寸标注（如 L=12500 / 6层），并自动从项目模型库匹配候选 GLB 资产。',
    riskTier: 'L0',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: { type: 'string', description: '可选目标 CAD 参考图实体 ID。' },
        zoneNameFilter: { type: 'string', description: '可选按 CAD 功能分区名称过滤（如“立库区”“A区”）。' },
        layerFilter: {
          type: 'array',
          items: { type: 'string' },
          description: '可选仅提取指定图层名列表。',
        },
        categoryFilter: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'stacker',
              'conveyor',
              'rack',
              'lift',
              'shuttle_rgv',
              'agv_station',
              'robot_workstation',
              'building_shell',
              'generic_equipment',
            ],
          },
          description: '可选按设备语义大类过滤。',
        },
        regionBounds: {
          type: 'object',
          description:
            '可选用户在 CAD 图纸上框选的世界 XZ 平面米制矩形区域；省略时若存在活跃框选区域将自动采用。',
          properties: {
            minX: { type: 'number' },
            maxX: { type: 'number' },
            minZ: { type: 'number' },
            maxZ: { type: 'number' },
            groundYMeters: { type: 'number' },
            label: { type: 'string' },
          },
          required: ['minX', 'maxX', 'minZ', 'maxZ'],
        },
        ignoreActiveRegionSelection: {
          type: 'boolean',
          description: '设为 true 时忽略当前视口已框选区域，强制扫描整张 CAD 图纸。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'audit_cad_scene_alignment',
    title: '核验场景模型与 CAD 图纸的贴合度与空缺',
    description:
      '结合 3D 视口真实世界包围盒，只读核验场景已有模型相对 CAD 图纸的中心偏差、朝向误差、离地偏差、尺寸比例偏差及图纸上尚未摆放设备的空缺数。',
    riskTier: 'L0',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: { type: 'string', description: '可选目标 CAD 参考图实体 ID。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'preview_align_models_to_cad',
    title: '预览模型 ↔ CAD 双向高精度对齐方案',
    description:
      '零副作用生成模型与 CAD 图纸的双向高精度对齐方案（利用真实世界包围盒自动抵消偏心原点，支持厂房外框对齐、多台设备一对一吸附 CAD 轮廓、按分区对齐与 CAD 反向对齐主模型；优先调参数化参数匹配尺寸，非参数化模型默认保持原比例仅提示尺寸差），输出 cad_alignment_preview 卡片并签发一次性 confirmToken。',
    riskTier: 'L1',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: { type: 'string', description: '可选目标 CAD 参考图实体 ID。' },
        mode: {
          type: 'string',
          enum: [
            'align_building_to_cad',
            'snap_models_to_cad_features',
            'align_to_cad_zone',
            'align_cad_to_model',
          ],
          description: '对齐模式：外框对齐 / 设备一对一吸附 / 按分区对齐 / CAD 反向对齐主模型。',
        },
        anchor: {
          type: 'string',
          enum: ['center', 'north', 'south', 'east', 'west', 'nw', 'ne', 'sw', 'se'],
          description: '外框对齐时的平面锚点，默认 center。',
        },
        targetEntityIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选指定对齐的模型实体 ID 列表；省略时优先处理当前选中实体或全场景模型。',
        },
        alignGround: { type: 'boolean', description: '是否将底面自动贴齐 CAD 标高，默认 true。' },
        autoMatchOrientation: { type: 'boolean', description: '是否自动匹配 CAD 主轴朝向，默认 true。' },
        rotationOffsetDeg: { type: 'number', description: '额外绕 Y 轴旋转偏置角度（度，如 90 / -90 / 180），默认 0。' },
        elevationOffsetMeters: { type: 'number', description: '相对 CAD 标高的竖向偏移（米），默认 0。' },
        fitParametricOnAlign: { type: 'boolean', description: '对齐时是否优先通过调整参数化模型参数匹配 CAD 轮廓尺寸，默认 true。' },
        applyScaleToMatchCad: { type: 'boolean', description: '对非参数化模型是否允许等比缩放 scale 贴齐 CAD，默认 false（仅提示尺寸差）。' },
        maxSnapDistanceMeters: { type: 'number', description: '设备吸附搜索半径（米），默认 12。' },
        targetZoneName: { type: 'string', description: '当 mode=align_to_cad_zone 时的目标 CAD 分区名称。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'apply_align_models_to_cad',
    title: '确认执行模型 ↔ CAD 双向对齐',
    description:
      '消费一次性 confirmToken 并通过 CommandHistory 单步原子写入模型↔CAD 对齐坐标、朝向、可选缩放及联动参数（支持 Ctrl+Z 撤销）。',
    riskTier: 'L2',
    requiredFeatures: ['agent.chat', 'agent.tools.write', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        confirmToken: { type: 'string' },
        plan: { type: 'object' },
      },
      required: ['plan'],
      additionalProperties: true,
    },
  },
  {
    name: 'preview_cad_equipment_placement',
    title: '预览根据 CAD 图纸摆放真实模型设备方案',
    description:
      '零副作用分析整张 CAD 图纸或用户框选的 CAD 局部区域（regionBounds）内的设备块/轮廓/输送线段，智能匹配项目模型库中的真实 GLB 设备资产，自动提取唯一资产编码并按 CAD 轮廓与标注自动推算参数化模型尺寸，输出 cad_equipment_placement_plan 卡片并签发一次性 confirmToken。',
    riskTier: 'L1',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: { type: 'string', description: '可选目标 CAD 参考图实体 ID。' },
        zoneNameFilter: { type: 'string', description: '可选仅摆放指定 CAD 分区（如“立库区”）内的设备。' },
        layerFilter: {
          type: 'array',
          items: { type: 'string' },
          description: '可选仅摆放指定 CAD 图层上的设备。',
        },
        categoryFilter: {
          type: 'array',
          items: {
            type: 'string',
            enum: [
              'stacker',
              'conveyor',
              'rack',
              'lift',
              'shuttle_rgv',
              'agv_station',
              'robot_workstation',
              'building_shell',
              'generic_equipment',
            ],
          },
          description: '可选仅摆放指定设备大类。',
        },
        regionBounds: {
          type: 'object',
          description:
            '可选用户在 CAD 图纸上框选的世界 XZ 平面米制矩形区域；传入后仅针对该框选区域内的设备生成摆放方案（省略且未设置 ignoreActiveRegionSelection 时自动采用视口当前已框选区域）。',
          properties: {
            minX: { type: 'number' },
            maxX: { type: 'number' },
            minZ: { type: 'number' },
            maxZ: { type: 'number' },
            groundYMeters: { type: 'number' },
            label: { type: 'string' },
          },
          required: ['minX', 'maxX', 'minZ', 'maxZ'],
        },
        ignoreActiveRegionSelection: {
          type: 'boolean',
          description: '设为 true 时忽略视口当前已框选区域，对整张 CAD 图纸生成摆放方案。',
        },
        preferredAssetPath: {
          type: 'string',
          description:
            '可选用户明确指定放入该区域的项目模型资产路径；传入后优先将识别到的设备（或在框选空白区中心）绑定到该模型。',
        },
        preferredPlacementMode: {
          type: 'string',
          enum: ['model_asset', 'placeholder', 'skip'],
          description: '可选用户指定的默认摆放模式（model_asset 指定真模 / placeholder 3D 占位体块 / skip 跳过）。',
        },
        preferredRotationOffsetDeg: {
          type: 'number',
          description: '可选用户指定的默认绕 Y 轴朝向偏置角度（度，如 0 / 90 / -90 / 180）。',
        },
        elevationOffsetMeters: { type: 'number', description: '楼层标高偏移（米），默认 0。' },
        autoFitParameters: { type: 'boolean', description: '摆放参数化模型时是否自动按 CAD 轮廓/标注尺寸适配参数，默认 true。' },
        skipExistingWithinMeters: { type: 'number', description: '跳过已有邻近设备的去重半径（米），默认 0.5。' },
        groupOverrides: {
          type: 'object',
          description: '可选按 groupKey 覆盖摆放模式（model_asset/placeholder/skip）、绑定模型路径、旋转偏置与参数适配开关。',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'apply_cad_equipment_placement',
    title: '确认执行 CAD 模型设备批量摆放',
    description:
      '消费一次性 confirmToken 并按 createModelEntity 规范（完整保留遥测/货格/参数元数据）通过 CommandHistory 单步批量创建 CAD 摆放模型（支持 Ctrl+Z 撤销）。',
    riskTier: 'L2',
    requiredFeatures: ['agent.chat', 'agent.tools.write', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        confirmToken: { type: 'string' },
        plan: { type: 'object' },
      },
      required: ['plan'],
      additionalProperties: true,
    },
  },
  {
    name: 'preview_fit_parameters_to_cad',
    title: '预览按 CAD 图纸尺寸拟合已有模型参数',
    description:
      '零副作用将场景中已有参数化模型与底下最近的 CAD 设备轮廓及文字尺寸标注对比，生成米制参数拟合清单（parametric_adjustment_preview 卡片，含 CAD 依据说明）并签发一次性 confirmToken。',
    riskTier: 'L1',
    requiredFeatures: ['agent.chat', 'agent.cad.build', 'agent.parametric'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: { type: 'string', description: '可选目标 CAD 参考图实体 ID。' },
        entityIds: {
          type: 'array',
          items: { type: 'string' },
          description: '可选指定需按 CAD 调参的模型实体 ID；省略时优先处理当前选中实体或全场景参数化模型。',
        },
        zoneNameFilter: { type: 'string', description: '可选仅对指定 CAD 分区内的设备模型进行参数拟合。' },
        maxMatchDistanceMeters: { type: 'number', description: '模型与 CAD 轮廓最大关联距离（米），默认 6。' },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'plan_cad_environment',
    title: '生成 CAD 三维环境搭建方案',
    description:
      '基于导入的 CAD 图纸生成厂房建筑环境只读预览方案（cad_env_plan 卡片，含地面/墙体门洞/立柱/货架/输送线/AGV路网/安全光墙），支持配置墙高、墙厚、立柱高、地面生成、图层角色映射与模型资产绑定。',
    riskTier: 'L1',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: { type: 'string', description: '可选目标 CAD 参考图实体 ID。' },
        wallHeightMeters: { type: 'number', description: '墙体高度（米），默认 6。' },
        wallThicknessMeters: { type: 'number', description: '墙体厚度（米），默认 0.24。' },
        columnHeightMeters: { type: 'number', description: '立柱高度（米），默认与墙体同高。' },
        generateFloor: { type: 'boolean', description: '是否生成车间地面，默认 true。' },
        floorColor: { type: 'string', description: '车间地面十六进制颜色（如 #334155）。' },
        rackHeightMeters: { type: 'number', description: '货架默认高度（米），默认 4.8。' },
        rackLayers: { type: 'number', description: '货架默认层数，默认 4。' },
        conveyorElevationMeters: { type: 'number', description: '输送线抬升高度（米），默认 0.75。' },
        conveyorWidthMeters: { type: 'number', description: '输送线宽度（米），默认 0.9。' },
        elevationOffsetMeters: { type: 'number', description: '楼层标高偏移（米），如二层填 6.0，默认 0。' },
        enableDoorCutouts: { type: 'boolean', description: '是否按门洞图层自动切分左墙+门楣+右墙，默认 true。' },
        enableAgvSpawner: { type: 'boolean', description: '是否将 AGV 路网生成为可仿真 AgvSpawner + AgvMap 实体。' },
        enableSecurityFences: { type: 'boolean', description: '是否将安全围栏多段线生成为流光电子光墙，默认 true。' },
        roleModelAssetPaths: {
          type: 'object',
          description: '可选按角色显式指定项目模型资产路径（rack_storage/conveyor_path/wall/column -> assetPath）。',
          additionalProperties: { type: 'string' },
        },
        layerRoleOverrides: {
          type: 'object',
          additionalProperties: {
            type: 'string',
            enum: [
              'wall',
              'column',
              'floor_boundary',
              'rack_storage',
              'conveyor_path',
              'zone_annotation',
              'door_opening',
              'agv_network',
              'security_fence',
              'unclassified',
            ],
          },
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'apply_cad_environment_plan',
    title: '确认执行 CAD 三维环境搭建',
    description:
      '消费一次性 confirmToken 并将冻结的 CAD 环境搭建方案通过 CommandHistory 原子写入 SceneDocument，支持 Ctrl+Z 单步撤销与 Ctrl+Y 重做。',
    riskTier: 'L2',
    requiredFeatures: ['agent.chat', 'agent.tools.write', 'agent.cad.build'],
    executesIn: 'renderer',
    domain: 'cad',
    parametersSchema: {
      type: 'object',
      properties: {
        confirmToken: { type: 'string', description: '用户点击确认卡片后签发的一次性确认令牌。' },
        plan: { type: 'object', description: '冻结的 CadEnvironmentPlan 载荷。' },
      },
      required: ['plan'],
      additionalProperties: true,
    },
  },
];
