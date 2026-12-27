import type { EditorAgentToolDefinition } from '../../../../electron/shared/editorAgent.ts';

export * from './cadLayerClassifier.ts';
export * from './rawDxfExtractor.ts';
export * from './analyzeImportedCad.ts';
export * from './generateCadEnvironmentPlan.ts';
export * from './applyCadEnvironmentPlan.ts';

/** 供渲染进程 `toolRegistry` 直接注册的 CAD 环境搭建 L0 / L1 / L2 工具定义。 */
export const CAD_AGENT_TOOL_DEFINITIONS: readonly EditorAgentToolDefinition[] = [
  {
    name: 'analyze_imported_cad',
    title: '分析已导入 CAD 图纸',
    description:
      '审查当前场景中的 CAD/DXF 参考图，校验源单位至米（m）的换算关系，识别墙体、立柱、地面边界、货架库位阵列、输送/AGV路径与功能分区标注，并输出异常与离群诊断。',
    riskTier: 'L0',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
    parametersSchema: {
      type: 'object',
      properties: {
        cadEntityId: {
          type: 'string',
          description: '可选目标 CAD 参考图实体 ID；省略时优先分析当前选中的 CAD 图纸或主图纸。',
        },
        layerRoleOverrides: {
          type: 'object',
          description: '可选图层名到语义角色（wall/column/floor_boundary/rack_storage/conveyor_path/zone_annotation/unclassified）的覆盖映射。',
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
    name: 'plan_cad_environment',
    title: '生成 CAD 三维环境搭建方案',
    description:
      '基于导入的 CAD 图纸生成只读预览方案（cad_env_plan 卡片，不修改场景），支持配置墙高、墙厚、立柱高、地面生成、图层角色映射与模型资产绑定。',
    riskTier: 'L1',
    requiredFeatures: ['agent.chat', 'agent.cad.build'],
    executesIn: 'renderer',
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
