export const EDITOR_AGENT_LICENSE_PRODUCT_CODE = 'zending-3d-editor-agent';
export const EDITOR_AGENT_LICENSE_TOKEN_PREFIX = 'CDP-LIC-V2';
export const EDITOR_AGENT_LICENSE_SCHEMA_VERSION = 2;
export const EDITOR_AGENT_LICENSE_MACHINE_CODE_PREFIX = 'CDP-MC-V1-';
export const EDITOR_AGENT_LICENSE_MACHINE_CODE_REGEX = /^CDP-MC-V1-[0-9A-F]{16}$/;
export const EDITOR_AGENT_LICENSE_MAX_BYTES = 64 * 1024;
export const EDITOR_AGENT_LICENSE_ALLOWED_EXTENSIONS = ['.lic', '.txt'] as const;
export const EDITOR_AGENT_LICENSE_EXPIRING_SOON_DAYS = 30;
export const EDITOR_AGENT_LICENSE_EXPIRING_SOON_MS =
  EDITOR_AGENT_LICENSE_EXPIRING_SOON_DAYS * 24 * 60 * 60 * 1000;
export const EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK_TOLERANCE_MS = 24 * 60 * 60 * 1000;
export const EDITOR_AGENT_CONFIRM_TOKEN_TTL_MS = 10 * 60 * 1000;

export const EDITOR_AGENT_PRIVATE_DOC_MAX_BYTES = 2 * 1024 * 1024;
export const EDITOR_AGENT_PRIVATE_DOC_ALLOWED_EXTENSIONS = [
  '.md',
  '.txt',
  '.json',
  '.csv',
  '.yaml',
  '.yml',
] as const;

export const EDITOR_AGENT_FEATURES = [
  'agent.chat',
  'agent.tools.write',
  'agent.cad.build',
  'agent.optimize',
  'agent.parametric',
  'agent.knowledge',
  'agent.layout.array',
  'agent.twin.wiring',
  'agent.cinematics.patrol',
  'agent.publish.audit',
  'agent.vision',
] as const;
export type EditorAgentFeatureCode = (typeof EDITOR_AGENT_FEATURES)[number];

export const EDITOR_AGENT_QUOTA_KEYS = [
  'maxEntitiesPerConfirm',
  'maxPrivateKnowledgeDocs',
] as const;
export type EditorAgentQuotaKey = (typeof EDITOR_AGENT_QUOTA_KEYS)[number];

export const EDITOR_AGENT_LICENSE_EDITIONS = [
  'AGENT_STANDARD',
  'AGENT_PRO',
  'AGENT_ENTERPRISE',
  'CUSTOM',
] as const;
export type EditorAgentLicenseEdition = (typeof EDITOR_AGENT_LICENSE_EDITIONS)[number];

export const EDITOR_AGENT_LICENSE_BINDING_MODES = ['BOUND', 'UNBOUND'] as const;
export type EditorAgentLicenseBindingMode = (typeof EDITOR_AGENT_LICENSE_BINDING_MODES)[number];

export type EditorAgentLicenseStatus =
  | 'UNLICENSED'
  | 'ACTIVE'
  | 'EXPIRING_SOON'
  | 'EXPIRED'
  | 'NOT_YET_VALID'
  | 'MACHINE_MISMATCH'
  | 'CLOCK_ROLLBACK'
  | 'INVALID_SIGNATURE';

export type EditorAgentLicenseSource =
  | 'NONE'
  | 'LOCAL_STORE'
  | 'ENV_FILE'
  | 'INSTALL_DIR_FILE';

export type EditorAgentPublicKeySource = 'BUILTIN' | 'OVERRIDE_FILE';

export type EditorAgentLicenseErrorCode =
  | 'EDITOR_AGENT_LICENSE_REQUIRED'
  | 'EDITOR_AGENT_LICENSE_INVALID'
  | 'EDITOR_AGENT_LICENSE_EXPIRED'
  | 'EDITOR_AGENT_LICENSE_NOT_YET_VALID'
  | 'EDITOR_AGENT_LICENSE_MACHINE_MISMATCH'
  | 'EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK'
  | 'EDITOR_AGENT_LICENSE_PRODUCT_MISMATCH'
  | 'EDITOR_AGENT_LICENSE_FEATURE_DENIED'
  | 'EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED'
  | 'EDITOR_AGENT_LICENSE_FILE_INVALID'
  | 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE';

export const EDITOR_AGENT_IPC_CHANNELS = {
  getLicenseStatus: 'editor-agent:license:getStatus',
  activateLicense: 'editor-agent:license:activate',
  pickLicenseFileContent: 'editor-agent:license:pickFileContent',
  selectAndActivateLicenseFile: 'editor-agent:license:selectAndActivateFile',
  activateLicenseFromFileContent: 'editor-agent:license:activateFromFileContent',
  deactivateLicense: 'editor-agent:license:deactivate',
  licenseStatusChanged: 'editor-agent:license:statusChanged',
  getModelConfig: 'editor-agent:model:getConfig',
  saveModelConfig: 'editor-agent:model:saveConfig',
  testModelConfig: 'editor-agent:model:testConfig',
  searchKnowledge: 'editor-agent:knowledge:search',
  listKnowledgeDocs: 'editor-agent:knowledge:listDocs',
  saveKnowledgeDoc: 'editor-agent:knowledge:saveDoc',
  deleteKnowledgeDoc: 'editor-agent:knowledge:deleteDoc',
  listSessions: 'editor-agent:session:list',
  getSession: 'editor-agent:session:get',
  createSession: 'editor-agent:session:create',
  deleteSession: 'editor-agent:session:delete',
  appendExecutionResult: 'editor-agent:session:appendExecutionResult',
  sendChatStream: 'editor-agent:chat:sendStream',
  cancelChatStream: 'editor-agent:chat:cancelStream',
  runCopilotWorkflow: 'editor-agent:copilot:runWorkflow',
  chatStreamEvent: 'editor-agent:chat:streamEvent',
  registerRendererTools: 'editor-agent:tools:registerRendererTools',
  toolInvokeRequest: 'editor-agent:tools:invokeRequest',
  toolInvokeResponse: 'editor-agent:tools:invokeResponse',
  issueConfirmation: 'editor-agent:confirm:issue',
  consumeConfirmation: 'editor-agent:confirm:consume',
  cancelConfirmation: 'editor-agent:confirm:cancel',
  pickReferenceSceneFile: 'editor-agent:cad:pickReferenceSceneFile',
} as const;

export interface EditorAgentLicenseStatusSnapshot {
  licensed: boolean;
  status: EditorAgentLicenseStatus;
  errorCode: EditorAgentLicenseErrorCode | null;
  message: string;
  machineCode: string;
  publicKeyFingerprint: string;
  publicKeySource: EditorAgentPublicKeySource;
  source: EditorAgentLicenseSource;
  licenseId: string | null;
  productCode: string | null;
  customerName: string | null;
  edition: string | null;
  features: string[];
  quotas: Record<string, number> | null;
  machineBindingMode: EditorAgentLicenseBindingMode | null;
  boundMachineCode: string | null;
  boundMachineCodes: string[];
  issuedAt: string | null;
  notBefore: string | null;
  expiresAt: string | null;
  remainingDays: number | null;
  expiringSoon: boolean;
  remark: string | null;
  activatedAt: string | null;
  checkedAt: string;
}

export interface EditorAgentLicenseActivateRequest {
  licenseKey: string;
}

export interface EditorAgentLicenseActivateFromFileRequest {
  fileName: string;
  content: string;
}

export interface EditorAgentLicensePickFileResult {
  canceled: boolean;
  fileName: string | null;
  content: string | null;
  errorCode?: EditorAgentLicenseErrorCode | null;
  errorMessage?: string | null;
}

export interface EditorAgentLicenseActivateResult {
  ok: boolean;
  canceled?: boolean;
  errorCode: EditorAgentLicenseErrorCode | null;
  errorMessage: string | null;
  status: EditorAgentLicenseStatusSnapshot;
}

export interface EditorAgentLicenseDeactivateResult {
  ok: boolean;
  status: EditorAgentLicenseStatusSnapshot;
}

export interface EditorAgentLicenseFormatCheckResult {
  valid: boolean;
  normalizedKey: string;
  errorCode: EditorAgentLicenseErrorCode | null;
  errorMessage: string | null;
}

export class EditorAgentLicenseError extends Error {
  readonly code: EditorAgentLicenseErrorCode;
  readonly status: EditorAgentLicenseStatus | null;

  constructor(
    code: EditorAgentLicenseErrorCode,
    message: string,
    status: EditorAgentLicenseStatus | null = null,
    options?: ErrorOptions,
  ) {
    super(`[${code}] ${message}`, options);
    this.name = 'EditorAgentLicenseError';
    this.code = code;
    this.status = status;
  }
}

export type EditorAgentModelAuthType = 'NONE' | 'BEARER' | 'API_KEY_HEADER';

export type EditorAgentModelProviderType =
  | 'OPENAI_COMPATIBLE'
  | 'OLLAMA_NATIVE'
  | 'AZURE_OPENAI'
  | 'ANTHROPIC_COMPATIBLE';

export type EditorAgentModelProfileSaveAction = 'upsert' | 'set_default' | 'delete';

export interface EditorAgentModelProfileSnapshot {
  id: string;
  configCode: string;
  providerName: string;
  providerType: EditorAgentModelProviderType;
  baseUrl: string;
  modelName: string;
  authType: EditorAgentModelAuthType;
  apiKeyHeaderName: string;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
  isDefault: boolean;
  enabled: boolean;
  fallbackProfileId: string | null;
  supportsToolCalling: boolean;
  supportsStreaming: boolean;
  supportsReasoning: boolean;
  enableEmbeddings: boolean;
  embeddingModelName: string;
  visionModelName: string;
  maxContextTokens: number;
  maxTokens: number;
  temperature: number;
  connectTimeoutMs: number;
  firstTokenTimeoutMs: number;
  idleTimeoutMs: number;
  timeoutMs: number;
  enableBuiltinKnowledge: boolean;
  updatedAt: string | null;
}

export interface EditorAgentModelConfigSnapshot {
  activeProfileId?: string | null;
  configCode?: string;
  enabled: boolean;
  providerName: string;
  providerType?: EditorAgentModelProviderType;
  baseUrl: string;
  modelName: string;
  authType: EditorAgentModelAuthType;
  apiKeyHeaderName?: string;
  hasApiKey: boolean;
  apiKeyMasked: string | null;
  temperature: number;
  maxContextTokens?: number;
  maxTokens: number;
  connectTimeoutMs?: number;
  firstTokenTimeoutMs?: number;
  idleTimeoutMs?: number;
  timeoutMs: number;
  supportsToolCalling?: boolean;
  supportsStreaming?: boolean;
  supportsReasoning?: boolean;
  enableBuiltinKnowledge: boolean;
  visionModelName?: string;
  enableEmbeddings?: boolean;
  embeddingModelName?: string;
  fallbackProfileId?: string | null;
  fallbackEnabled?: boolean;
  fallbackBaseUrl?: string;
  fallbackModelName?: string;
  fallbackAuthType?: EditorAgentModelAuthType;
  fallbackApiKeyHeaderName?: string;
  hasFallbackApiKey?: boolean;
  fallbackApiKeyMasked?: string | null;
  profiles?: EditorAgentModelProfileSnapshot[];
  updatedAt: string | null;
}

export interface EditorAgentModelConfigSaveRequest {
  action?: EditorAgentModelProfileSaveAction;
  profileId?: string;
  configCode?: string;
  isDefault?: boolean;
  enabled?: boolean;
  providerName?: string;
  providerType?: EditorAgentModelProviderType;
  baseUrl?: string;
  modelName?: string;
  authType?: EditorAgentModelAuthType;
  apiKeyHeaderName?: string;
  apiKey?: string | null;
  clearApiKey?: boolean;
  temperature?: number;
  maxContextTokens?: number;
  maxTokens?: number;
  connectTimeoutMs?: number;
  firstTokenTimeoutMs?: number;
  idleTimeoutMs?: number;
  timeoutMs?: number;
  supportsToolCalling?: boolean;
  supportsStreaming?: boolean;
  supportsReasoning?: boolean;
  enableBuiltinKnowledge?: boolean;
  visionModelName?: string;
  enableEmbeddings?: boolean;
  embeddingModelName?: string;
  fallbackProfileId?: string | null;
  fallbackEnabled?: boolean;
  fallbackBaseUrl?: string;
  fallbackModelName?: string;
  fallbackAuthType?: EditorAgentModelAuthType;
  fallbackApiKeyHeaderName?: string;
  fallbackApiKey?: string | null;
  clearFallbackApiKey?: boolean;
}

export interface EditorAgentModelConfigSaveResult {
  ok: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  config: EditorAgentModelConfigSnapshot;
}

export interface EditorAgentModelConfigTestRequest {
  profileId?: string;
  providerType?: EditorAgentModelProviderType;
  baseUrl?: string;
  modelName?: string;
  authType?: EditorAgentModelAuthType;
  apiKeyHeaderName?: string;
  apiKey?: string | null;
  connectTimeoutMs?: number;
  firstTokenTimeoutMs?: number;
  timeoutMs?: number;
  discoverModels?: boolean;
}

export interface EditorAgentModelConfigTestResult {
  ok: boolean;
  latencyMs: number;
  statusCode: number | null;
  modelReplyPreview: string | null;
  modelEcho?: string | null;
  endpointUrl?: string | null;
  authHeaderSummary?: string | null;
  availableModels?: string[];
  errorCode: string | null;
  errorMessage: string | null;
}

export type EditorAgentKnowledgeCategory =
  | 'gis_spatial'
  | 'cad_units'
  | 'parametric'
  | 'hybrid_lighting'
  | 'model_optimization'
  | 'scene_architecture'
  | 'twin_telemetry'
  | 'effects_screens'
  | 'cinematics_roam'
  | 'publish_history';

export type EditorAgentKnowledgeScope = 'GLOBAL' | 'PROJECT';
export type EditorAgentKnowledgeSourceKind = 'BUILTIN' | 'PRIVATE';

export interface EditorAgentKnowledgeCitation {
  chunkId: string;
  title: string;
  sourceKind: EditorAgentKnowledgeSourceKind;
  sourceDoc: string;
  scope: EditorAgentKnowledgeScope;
  score: number;
}

export interface EditorAgentKnowledgeHit {
  chunkId: string;
  category: EditorAgentKnowledgeCategory;
  title: string;
  content: string;
  score: number;
  tags: string[];
  sourceKind?: EditorAgentKnowledgeSourceKind;
  sourceDoc?: string;
  scope?: EditorAgentKnowledgeScope;
}

export interface EditorAgentKnowledgeSearchRequest {
  query: string;
  category?: EditorAgentKnowledgeCategory;
  projectScopeId?: string | null;
  topK?: number;
}

export interface EditorAgentKnowledgeSearchResult {
  hits: EditorAgentKnowledgeHit[];
  citations?: EditorAgentKnowledgeCitation[];
  retrievalMode?: 'lexical' | 'hybrid_rrf';
}

export interface EditorAgentPrivateKnowledgeDocSummary {
  docId: string;
  title: string;
  fileName: string;
  category: EditorAgentKnowledgeCategory;
  scope: EditorAgentKnowledgeScope;
  projectScopeId: string | null;
  chunkCount: number;
  byteLength: number;
  hasEmbeddings: boolean;
  updatedAt: string;
}

export interface EditorAgentKnowledgeListDocsRequest {
  projectScopeId?: string | null;
}

export interface EditorAgentKnowledgeListDocsResult {
  builtinDocCount: number;
  builtinChunkCount: number;
  privateDocs: EditorAgentPrivateKnowledgeDocSummary[];
  quotaMaxPrivateDocs: number | null;
}

export interface EditorAgentPrivateKnowledgeDocSaveRequest {
  docId?: string | null;
  title?: string;
  fileName: string;
  content: string;
  category?: EditorAgentKnowledgeCategory;
  scope?: EditorAgentKnowledgeScope;
  projectScopeId?: string | null;
}

export interface EditorAgentPrivateKnowledgeDocSaveResult {
  ok: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  doc: EditorAgentPrivateKnowledgeDocSummary | null;
}

export interface EditorAgentPrivateKnowledgeDocDeleteRequest {
  docId: string;
}

export type EditorAgentToolRiskTier = 'L0' | 'L1' | 'L2' | 'L3';

export type EditorAgentToolDomain =
  | 'knowledge'
  | 'gis'
  | 'cad'
  | 'parametric'
  | 'optimization'
  | 'spatial'
  | 'layout'
  | 'twin_wiring'
  | 'cinematics'
  | 'publish'
  | 'vision';

export interface EditorAgentToolDefinition {
  name: string;
  title: string;
  description: string;
  riskTier: Exclude<EditorAgentToolRiskTier, 'L3'>;
  requiredFeatures: EditorAgentFeatureCode[];
  parametersSchema: Record<string, unknown>;
  executesIn: 'main' | 'renderer';
  domain?: EditorAgentToolDomain;
}

export type EditorAgentConfirmationStatus =
  | 'PENDING'
  | 'CONFIRMED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface EditorAgentConfirmationPreviewItem {
  label: string;
  value: string;
}

export interface EditorAgentConfirmationRecord {
  confirmationId: string;
  confirmToken: string;
  sessionId: string | null;
  sceneSessionId?: string | null;
  entityImpactCount?: number;
  toolName: string;
  title: string;
  summary: string;
  riskTier: 'L2';
  requiredFeatures: EditorAgentFeatureCode[];
  previewItems: EditorAgentConfirmationPreviewItem[];
  undoHint: string;
  status: EditorAgentConfirmationStatus;
  createdAt: string;
  expiresAt: string;
}

export interface EditorAgentIssueConfirmationRequest {
  sessionId?: string | null;
  sceneSessionId?: string | null;
  entityImpactCount?: number;
  toolName: string;
  title: string;
  summary: string;
  requiredFeatures: EditorAgentFeatureCode[];
  frozenArgs: Record<string, unknown>;
  previewItems?: EditorAgentConfirmationPreviewItem[];
  undoHint?: string;
}

export interface EditorAgentIssueConfirmationResult {
  ok: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  confirmation: EditorAgentConfirmationRecord | null;
  card: ActionConfirmationCardPayload | null;
}

export interface EditorAgentConsumeConfirmationRequest {
  confirmToken: string;
}

export interface EditorAgentConsumeConfirmationResult {
  ok: boolean;
  errorCode: string | null;
  errorMessage: string | null;
  confirmation: EditorAgentConfirmationRecord | null;
  frozenArgs: Record<string, unknown> | null;
}

export interface EditorAgentCancelConfirmationRequest {
  confirmToken: string;
}

export interface EditorAgentCancelConfirmationResult {
  ok: boolean;
  confirmation: EditorAgentConfirmationRecord | null;
}

export type CadSemanticRole =
  | 'wall'
  | 'column'
  | 'floor_boundary'
  | 'rack_storage'
  | 'conveyor_path'
  | 'zone_annotation'
  | 'door_opening'
  | 'agv_network'
  | 'security_fence'
  | 'unclassified';

export type CadEquipmentCategory =
  | 'stacker'
  | 'conveyor'
  | 'rack'
  | 'lift'
  | 'shuttle_rgv'
  | 'agv_station'
  | 'robot_workstation'
  | 'building_shell'
  | 'generic_equipment';

export type CadAlignmentMode =
  | 'align_building_to_cad'
  | 'snap_models_to_cad_features'
  | 'align_to_cad_zone'
  | 'align_cad_to_model';

export type CadAlignmentAnchor =
  | 'center'
  | 'north'
  | 'south'
  | 'east'
  | 'west'
  | 'nw'
  | 'ne'
  | 'sw'
  | 'se';

export interface CadAlignmentPreviewItem {
  entityId: string;
  entityName: string;
  targetKind: 'model_to_cad' | 'cad_to_model';
  matchedFeatureLabel: string;
  boundsSource: 'babylon_world_bounds' | 'estimated_transform';
  beforePosition: [number, number, number];
  afterPosition: [number, number, number];
  deltaPositionMeters: [number, number, number];
  distanceMovedMeters: number;
  beforeRotationYDeg: number;
  afterRotationYDeg: number;
  deltaRotationYDeg: number;
  groundAligned: boolean;
  scaleChanged: boolean;
  afterScale?: [number, number, number];
  sizeMismatchWarning?: string | null;
  parametricChangesCount: number;
  parametricSummary?: string | null;
}

export interface CadAlignmentPreviewCardPayload {
  cardType: 'cad_alignment_preview';
  previewId: string;
  title: string;
  summary: string;
  cadEntityId: string;
  drawingName: string;
  mode: CadAlignmentMode;
  anchor: CadAlignmentAnchor;
  options: {
    alignGround: boolean;
    autoMatchOrientation: boolean;
    rotationOffsetDeg: number;
    elevationOffsetMeters: number;
    fitParametricOnAlign: boolean;
    applyScaleToMatchCad: boolean;
    maxSnapDistanceMeters: number;
    targetZoneName?: string | null;
  };
  metrics: {
    alignedCount: number;
    skippedCount: number;
    avgShiftMeters: number;
    parametricAdjustedCount: number;
    scaleMismatchCount: number;
  };
  items: CadAlignmentPreviewItem[];
  warnings: string[];
  frozenPlan?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export type CadEquipmentPlacementMode = 'model_asset' | 'placeholder' | 'skip';

export type CadPlacementRecommendationConfidence =
  | 'high'
  | 'medium'
  | 'low'
  | 'manual'
  | 'none';

export interface CadPlacementHighlightSpot {
  centerX: number;
  centerZ: number;
  lengthMeters: number;
  depthMeters: number;
  rotationY: number;
  label?: string;
}

export interface CadPlacementHighlightRegionPayload {
  highlightKey: string;
  regionTitle: string;
  accentColor?: string;
  groundYMeters: number;
  bounds: {
    minX: number;
    maxX: number;
    minZ: number;
    maxZ: number;
    centerX: number;
    centerZ: number;
    widthMeters: number;
    depthMeters: number;
  };
  spots: CadPlacementHighlightSpot[];
}

export interface CadSelectionRegionBoundsMeters {
  cadEntityId?: string | null;
  drawingName?: string | null;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  groundYMeters: number;
  widthMeters: number;
  depthMeters: number;
  centerX: number;
  centerZ: number;
  label?: string | null;
}

export type CadRegionModelChoiceMode = 'specific_model' | 'auto_recommend' | 'placeholder';

export interface CadRegionModelChoiceSubmission {
  mode: CadRegionModelChoiceMode;
  /** 当 mode === 'specific_model' 时用户选择的模型路径。 */
  preferredAssetPath?: string | null;
  /** 用户所选模型的展示名称（用于生成清晰对话指令与确认单预览）。 */
  preferredAssetName?: string | null;
  /** 当 mode === 'auto_recommend' 时可选按设备类别限定。 */
  categoryFilter?: CadEquipmentCategory[];
  /** 是否按 CAD 轮廓与标注自动拟合参数化模型尺寸，默认 true。 */
  autoFitParameters?: boolean;
  /** 可选默认绕 Y 轴朝向偏置角度（度）。 */
  rotationOffsetDeg?: number;
  /** 用户补充说明或自然语言自定义描述。 */
  customInstruction?: string | null;
  /** 为 true 时直接以自由对话发给智能体（携带当前框选区域与所选模型/要求）。 */
  dispatchAsChat?: boolean;
}

export interface CadEquipmentPlacementRegionSummary {
  regionId: string;
  regionName: string;
  regionSource: 'cad_zone' | 'cad_annotation' | 'spatial_quadrant' | 'user_selection';
  boundsText: string;
  groupCount: number;
  featureCount: number;
  groupKeys: string[];
  highlightPayload: CadPlacementHighlightRegionPayload;
}

export interface CadEquipmentPlacementCandidateAsset {
  assetPath: string;
  sourceUrl: string;
  displayName: string;
  deviceType?: string;
  thumbnailUrl?: string;
  hasParameters?: boolean;
  matchScore: number;
  matchReason: string;
}

export type CadUnresolvedEvidenceKind =
  | 'orphan_device_code'
  | 'unmatched_block'
  | 'legend_or_note'
  | 'unclassified_footprint';

export interface CadUnresolvedEvidenceItem {
  kind: CadUnresolvedEvidenceKind;
  label: string;
  detail: string;
  layerName?: string;
  count?: number;
  positionMeters?: { x: number; z: number };
}

export interface CadWarehouseRecognitionSummary {
  rackRowCount: number;
  doubleDeepRackRowCount: number;
  stackerCount: number;
  chainConveyorCount: number;
  handoffStationCount: number;
  autoClosedBaffleCount: number;
  unresolvedCount: number;
}

export interface CadEquipmentPlacementGroupSummary {
  groupKey: string;
  displayName: string;
  category: CadEquipmentCategory;
  categoryLabel: string;
  layerName: string;
  blockName: string | null;
  regionId?: string;
  regionLabel?: string;
  featureCount: number;
  plannedCreateCount: number;
  skippedExistingCount: number;
  avgDimensionsMeters: string;
  placementMode: CadEquipmentPlacementMode;
  selectedAssetPath: string | null;
  selectedAssetName: string | null;
  selectedAssetRevision?: string | null;
  officialModelName?: string | null;
  recommendationConfidence?: CadPlacementRecommendationConfidence;
  recommendationReason?: string | null;
  rotationOffsetDeg: number;
  autoFitParameters: boolean;
  handoffStationCount?: number;
  autoDisabledBaffles?: boolean;
  sampleAssetCodes: string[];
  parameterPreviewText?: string | null;
  recommendedAssets: CadEquipmentPlacementCandidateAsset[];
  highlightPayload?: CadPlacementHighlightRegionPayload;
}

export interface EditorAgentPickReferenceSceneFileResult {
  canceled: boolean;
  fileName: string | null;
  content: string | null;
  errorMessage: string | null;
}

export interface CadReferenceSceneProfileSummary {
  profileId: string;
  sceneName: string;
  sourceLabel: string;
  loadedAt: string;
  entityCount: number;
  modelEntityCount: number;
  modelGroupCount: number;
  dominantGroundYMeters: number;
  elevationTiersMeters: number[];
  nonUnitScaleModels: Array<{ officialName: string; scale: [number, number, number] }>;
  textAnchorCount: number;
  handoffBaffleHabit: 'both_closed' | 'stacker_side_closed' | 'mixed' | 'unknown';
  sampleOfficialNames: string[];
}

export interface CadEquipmentPlacementPlanCardPayload {
  cardType: 'cad_equipment_placement_plan';
  planId: string;
  title: string;
  summary: string;
  cadEntityId: string;
  drawingName: string;
  sourceUnitName: string;
  unitScaleToMeters: number;
  elevationOffsetMeters: number;
  referenceSceneName?: string | null;
  referenceSceneCalibratedCount?: number;
  options: {
    autoFitParameters: boolean;
    skipExistingWithinMeters: number;
    zoneNameFilter?: string | null;
    layerFilter?: string[];
    categoryFilter?: CadEquipmentCategory[];
    regionBounds?: CadSelectionRegionBoundsMeters | null;
    preferredAssetPath?: string | null;
    preferredAssetName?: string | null;
    preferredPlacementMode?: CadEquipmentPlacementMode | null;
    preferredRotationOffsetDeg?: number;
  };
  counts: {
    totalGroups: number;
    matchedGroups: number;
    unmatchedGroups: number;
    totalPlannedModels: number;
    totalPlannedPlaceholders: number;
    totalSkippedExisting: number;
    totalParametricFitted: number;
  };
  warehouseSummary?: CadWarehouseRecognitionSummary;
  unresolvedEvidence?: CadUnresolvedEvidenceItem[];
  regions?: CadEquipmentPlacementRegionSummary[];
  groups: CadEquipmentPlacementGroupSummary[];
  availableModelAssets?: CadEnvPlanModelAssetOption[];
  warnings: string[];
  frozenPlan?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export interface CadEnvPlanPreviewItem {
  id: string;
  category:
    | 'floor'
    | 'wall'
    | 'column'
    | 'rack_storage'
    | 'conveyor_path'
    | 'zone_annotation'
    | 'door_opening'
    | 'agv_network'
    | 'security_fence';
  label: string;
  layerName: string;
  count: number;
  dimensionsMeters?: string;
  assetMapping?: string;
}

export interface CadEnvPlanLayerOption {
  layerName: string;
  role: CadSemanticRole;
  elementCount: number;
}

export interface CadEnvPlanModelAssetOption {
  assetPath: string;
  sourceUrl: string;
  displayName: string;
  deviceType?: string;
  thumbnailUrl?: string;
  hasParameters?: boolean;
}

export interface CadEnvPlanCardPayload {
  cardType: 'cad_env_plan';
  planId: string;
  title: string;
  summary: string;
  cadEntityId?: string | null;
  drawingName: string;
  sourceUnitName: string;
  unitScaleToMeters: number;
  boundsMeters: {
    width: number;
    depth: number;
    height: number;
    min?: [number, number, number];
    max?: [number, number, number];
  };
  options: {
    wallHeightMeters: number;
    wallThicknessMeters: number;
    columnHeightMeters?: number;
    generateFloor: boolean;
    floorColor?: string;
    elevationOffsetMeters?: number;
    enableDoorCutouts?: boolean;
    enableAgvSpawner?: boolean;
    enableSecurityFences?: boolean;
  };
  counts: {
    floors: number;
    walls: number;
    columns: number;
    racks: number;
    conveyors: number;
    zones: number;
    doorOpenings?: number;
    agvSpawners?: number;
    securityFences?: number;
    totalEntities: number;
  };
  items: CadEnvPlanPreviewItem[];
  warnings: string[];
  availableLayers?: CadEnvPlanLayerOption[];
  availableModelAssets?: CadEnvPlanModelAssetOption[];
  layerRoleOverrides?: Record<string, CadSemanticRole>;
  roleModelAssetPaths?: Partial<Record<'rack_storage' | 'conveyor_path' | 'wall' | 'column', string>>;
  frozenPlan?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export type OptimizationSeverity = 'high' | 'medium' | 'low' | 'info';

export interface OptimizationFindingItem {
  id: string;
  severity: OptimizationSeverity;
  category: string;
  targetEntityIds: string[];
  targetLabel: string;
  detail: string;
  metricText?: string;
  recommendation: string;
  actionKind: 'in_editor_safe' | 'asset_pipeline';
}

export interface OptimizationSafeActionDescriptor {
  actionId: string;
  title: string;
  summary: string;
  toolName: string;
  requiredFeatures: EditorAgentFeatureCode[];
  args: Record<string, unknown>;
  targetCount: number;
  confirmToken?: string | null;
}

export interface ModelOptimizationReportCardPayload {
  cardType: 'model_optimization_report';
  reportId: string;
  title: string;
  summary: string;
  scope: 'selected' | 'scene';
  auditedModelCount: number;
  metrics: {
    totalVertices?: number;
    totalTriangles?: number;
    totalSubMeshes?: number;
    totalMaterials?: number;
    totalTextures?: number;
    duplicateAssetGroups: number;
    thinInstanceCandidates: number;
    unitScaleAnomalies: number;
    estimatedDrawCallReduction?: number;
    estimatedVramReductionMb?: number;
  };
  findings: OptimizationFindingItem[];
  inEditorActions: OptimizationSafeActionDescriptor[];
  pipelineRecommendations: string[];
}

export interface SceneOptimizationReportCardPayload {
  cardType: 'scene_optimization_report';
  reportId: string;
  title: string;
  summary: string;
  metrics: {
    totalEntities: number;
    modelEntities: number;
    meshEntities?: number;
    dynamicLights: number;
    shadowCastingLights: number;
    totalShadowMapBudgetPx?: number;
    staticEntities?: number;
    dynamicEntities?: number;
    postProcessActiveCount?: number;
    markerAndOverlayCount?: number;
    fps?: number | null;
    drawCalls?: number | null;
    gpuFrameTimeMs?: number | null;
    activeMeshes?: number | null;
  };
  findings: OptimizationFindingItem[];
  hybridLightingGuidance: string[];
  inEditorActions: OptimizationSafeActionDescriptor[];
  warnings?: string[];
}

export type ParametricValueType =
  | 'number'
  | 'string'
  | 'color'
  | 'boolean'
  | 'enum'
  | 'vector3'
  | 'texture';

export interface ParametricChangePreviewItem {
  entityId: string;
  entityName: string;
  parameterKey: string;
  parameterLabel: string;
  parameterType: ParametricValueType;
  unit?: string | null;
  rawRequestedValue?: unknown;
  oldValue: unknown;
  newValue: unknown;
  convertedFromUnit?: string | null;
  cadBasisText?: string | null;
  valid: boolean;
  validationMessage?: string | null;
}

export interface ParametricAdjustmentPreviewCardPayload {
  cardType: 'parametric_adjustment_preview';
  previewId: string;
  title: string;
  summary: string;
  targetSystem: 'scene_entity' | 'parametric_workbench' | 'mixed';
  valid: boolean;
  changes: ParametricChangePreviewItem[];
  warnings: string[];
  frozenAdjustments?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export interface WorkbenchDraftParameterSummary {
  key: string;
  label: string;
  type: 'number' | 'boolean' | 'color' | 'string';
  defaultValue: number | string | boolean;
  unit?: string;
  min?: number;
  max?: number;
}

export interface WorkbenchDraftRuleSummary {
  id: string;
  label: string;
  ruleType: 'resize' | 'stretch' | 'translate' | 'rotate' | 'array' | 'visibility' | 'color';
  axis: 'x' | 'y' | 'z';
  targetNodeNames: string[];
  expressionSummary: string;
}

export interface WorkbenchAuthoringPreviewCardPayload {
  cardType: 'workbench_authoring_preview';
  previewId: string;
  title: string;
  summary: string;
  projectName: string;
  valid: boolean;
  recognizedParts: Array<{ role: string; nodeCount: number; sampleNames: string[] }>;
  draftParameters: WorkbenchDraftParameterSummary[];
  draftRules: WorkbenchDraftRuleSummary[];
  validationIssues: string[];
  frozenPlan?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export interface SpatialAnomalyItem {
  id: string;
  kind: 'floating' | 'duplicate_ghost' | 'aisle_collision';
  severity: OptimizationSeverity;
  entityIds: string[];
  label: string;
  detail: string;
  metricText: string;
}

export interface SpatialAnomalyReportCardPayload {
  cardType: 'spatial_anomaly_report';
  reportId: string;
  title: string;
  summary: string;
  metrics: {
    auditedCount: number;
    groundYMeters: number;
    floatingCount: number;
    duplicateGhostCount: number;
    aisleCollisionCount: number;
  };
  anomalies: SpatialAnomalyItem[];
  inEditorActions: OptimizationSafeActionDescriptor[];
  warnings: string[];
}

export interface LayoutArrayPreviewCardPayload {
  cardType: 'layout_array_preview';
  previewId: string;
  title: string;
  summary: string;
  operationMode: 'grid_array' | 'conveyor_snap' | 'orthogonal_align' | 'group_organize';
  valid: boolean;
  metrics: {
    sourceCount: number;
    createdCount: number;
    updatedCount: number;
    columns?: number;
    rows?: number;
    stepXMeters?: number;
    stepZMeters?: number;
  };
  sampleAssetCodes: string[];
  itemSummaries: Array<{ label: string; detail: string }>;
  warnings: string[];
  frozenPlan?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export interface TwinWiringPreviewCardPayload {
  cardType: 'twin_wiring_preview';
  previewId: string;
  title: string;
  summary: string;
  valid: boolean;
  metrics: {
    specializedDevices: number;
    compositePartsAdded: number;
    aislePairsMatched: number;
    telemetryBindingsAdded: number;
    screenClicksBound: number;
    alarmAndEffectsAdded: number;
  };
  actionsSummary: Array<{ category: string; targetLabel: string; detail: string; entityIds?: string[] }>;
  warnings: string[];
  frozenPlan?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export interface CinematicsPatrolPreviewCardPayload {
  cardType: 'cinematics_patrol_preview';
  previewId: string;
  title: string;
  summary: string;
  valid: boolean;
  routeEntityId?: string | null;
  metrics: {
    regionViewsCount: number;
    patrolWaypointsCount: number;
    estimatedPatrolDurationSec: number;
    roamSpawnStatus: 'safe' | 'relocated' | 'created' | 'unchanged';
    entranceAnimationEnabled: boolean;
  };
  waypointsPreview: Array<{ index: number; label: string; targetText: string; dwellSeconds: number }>;
  warnings: string[];
  frozenPlan?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export interface GisSetupLayerActionItem {
  category:
    | 'anchor'
    | 'basemap'
    | 'tileset'
    | 'geojson'
    | 'cutout_flatten'
    | 'solar'
    | 'light_wall_fence'
    | 'coord_convert';
  label: string;
  detail: string;
}

export interface GisSetupCoordinateConversionItem {
  label: string;
  direction: 'geo_to_local' | 'local_to_geo';
  wgs84: { longitude: number; latitude: number; altitudeMeters: number };
  gcj02: { longitude: number; latitude: number; altitudeMeters: number };
  localMeters: { x: number; y: number; z: number };
}

export interface GisSetupPreviewCardPayload {
  cardType: 'gis_setup_preview';
  previewId: string;
  title: string;
  summary: string;
  valid: boolean;
  anchorSource: 'explicit' | 'platform_project_geo' | 'existing_scene' | 'default_fallback';
  anchor: {
    longitude: number;
    latitude: number;
    altitudeMeters: number;
    northYawDegrees: number;
    crs: 'WGS84' | 'GCJ02';
  };
  footprintSource?: 'environment_bounds' | 'cad_footprint' | 'static_building_models' | 'none';
  metrics: {
    basemapLabel: string;
    tilesetLayerCount: number;
    vectorLayerCount: number;
    cutoutPolygonCount: number;
    flattenPolygonCount: number;
    extractedFenceCount: number;
    solarAzimuthDeg?: number | null;
    solarElevationDeg?: number | null;
  };
  actionsSummary: GisSetupLayerActionItem[];
  coordinateConversions?: GisSetupCoordinateConversionItem[];
  warnings: string[];
  frozenPlan?: Record<string, unknown> | unknown;
  confirmToken?: string | null;
  confirmationExpiresAt?: string | null;
}

export interface PublishReadinessCheckItem {
  id: string;
  domain:
    | 'hybrid_bake'
    | 'asset_code'
    | 'resource_link'
    | 'data_platform_ref'
    | 'security_url'
    | 'history_replay'
    | 'gis_publish';
  status: 'pass' | 'warn' | 'blocker';
  title: string;
  detail: string;
  entityIds?: string[];
}

export interface PublishReadinessReportCardPayload {
  cardType: 'publish_readiness_report';
  reportId: string;
  title: string;
  summary: string;
  readyToPublish: boolean;
  metrics: {
    blockerCount: number;
    warningCount: number;
    passedCount: number;
    misclassifiedMobilityCount: number;
    duplicateOrEmptyAssetCodes: number;
    brokenResourceLinks: number;
  };
  checks: PublishReadinessCheckItem[];
  inEditorActions: OptimizationSafeActionDescriptor[];
}

export interface ViewportVisionReportCardPayload {
  cardType: 'viewport_vision_report';
  reportId: string;
  title: string;
  summary: string;
  analysisSource: 'multimodal_vlm' | 'deterministic_scene_bridge';
  screenshotDataUrl?: string | null;
  viewportMeta: {
    width?: number;
    height?: number;
    cameraOrientation?: string;
    selectedCount: number;
    fps?: number | null;
    drawCalls?: number | null;
  };
  findings: OptimizationFindingItem[];
  recommendations: string[];
}

export interface ActionConfirmationCardPayload {
  cardType: 'action_confirmation';
  confirmationId: string;
  confirmToken: string;
  sceneSessionId?: string | null;
  entityImpactCount?: number;
  toolName: string;
  title: string;
  summary: string;
  riskTier: 'L2';
  requiredFeatures: EditorAgentFeatureCode[];
  previewItems: EditorAgentConfirmationPreviewItem[];
  undoHint: string;
  status: EditorAgentConfirmationStatus;
  createdAt: string;
  expiresAt: string;
}

export interface ExecutionResultCardPayload {
  cardType: 'execution_result';
  executionId: string;
  confirmationId?: string | null;
  toolName: string;
  title: string;
  ok: boolean;
  summary: string;
  affectedEntityIds?: string[];
  metrics?: Array<{ label: string; value: string }>;
  undoAvailable: boolean;
  undoHint?: string;
  executedAt: string;
}

export interface WarehouseCadAuditHandoffItem {
  entityId: string;
  entityName: string;
  assetCode: string;
  nearStackerEntityId: string | null;
  nearStackerName: string | null;
  reason: string;
  openBaffleLabels: string[];
  compliant: boolean;
  baffleMode?: 'both_closed' | 'stacker_side_closed' | 'non_compliant';
  stackerSide?: 'A' | 'B' | 'unknown';
}

export interface WarehouseCadAuditCheckCardItem {
  id: string;
  category:
    | 'handoff_baffle'
    | 'rack_slot_click'
    | 'chart_marker_ref'
    | 'generator_target'
    | 'scene_integrity'
    | 'cad_calibration'
    | 'unresolved_evidence';
  severity: 'blocker' | 'warn' | 'pass';
  title: string;
  detail: string;
  entityIds: string[];
}

export interface WarehouseCadAuditReportCardPayload {
  cardType: 'warehouse_cad_audit_report';
  reportId: string;
  title: string;
  summary: string;
  sceneName: string;
  cadDrawingName: string | null;
  metrics: {
    blockerCount: number;
    warningCount: number;
    passedCount: number;
    handoffTotalCount: number;
    handoffNonCompliantCount: number;
    unresolvedEvidenceCount: number;
    pendingManualCount: number;
  };
  handoffStations: WarehouseCadAuditHandoffItem[];
  nonCompliantHandoffEntityIds: string[];
  checks: WarehouseCadAuditCheckCardItem[];
  unresolvedEvidence: CadUnresolvedEvidenceItem[];
  pendingManualVerifications: string[];
}

export type EditorAgentUiCard =
  | CadEnvPlanCardPayload
  | CadAlignmentPreviewCardPayload
  | CadEquipmentPlacementPlanCardPayload
  | WarehouseCadAuditReportCardPayload
  | ModelOptimizationReportCardPayload
  | SceneOptimizationReportCardPayload
  | ParametricAdjustmentPreviewCardPayload
  | WorkbenchAuthoringPreviewCardPayload
  | SpatialAnomalyReportCardPayload
  | LayoutArrayPreviewCardPayload
  | TwinWiringPreviewCardPayload
  | GisSetupPreviewCardPayload
  | CinematicsPatrolPreviewCardPayload
  | PublishReadinessReportCardPayload
  | ViewportVisionReportCardPayload
  | ActionConfirmationCardPayload
  | ExecutionResultCardPayload;

export type EditorAgentUiCardType = EditorAgentUiCard['cardType'];

export type EditorAgentCopilotWorkflowId =
  | 'cad_env_build'
  | 'cad_model_align'
  | 'cad_equipment_place'
  | 'cad_warehouse_audit'
  | 'cad_fix_handoff_baffles'
  | 'model_optimize'
  | 'scene_optimize'
  | 'parametric_adjust'
  | 'spatial_anomaly_audit'
  | 'smart_layout_array'
  | 'twin_wiring_setup'
  | 'gis_scene_setup'
  | 'cinematics_patrol_plan'
  | 'publish_readiness_audit'
  | 'viewport_vision_diagnose';

export interface EditorAgentSceneGisSummary {
  enabled: boolean;
  anchor?: {
    longitude: number;
    latitude: number;
    altitudeMeters: number;
    northYawDegrees: number;
    crs: 'WGS84' | 'GCJ02';
  };
  basemapProviderKind?: string;
  basemapCrs?: 'WGS84' | 'GCJ02';
  cutoutPolygonCount?: number;
  tilesetLayerCount: number;
  vectorLayerCount: number;
  geoTelemetryEntityCount: number;
  geofenceEnabledEntityCount: number;
  lightWallFenceEntityCount: number;
}

export interface EditorAgentSceneContextSummary {
  sceneId?: string;
  sceneSessionId?: string;
  sceneName?: string;
  runtimeMode?: 'edit' | 'preview';
  totalEntities?: number;
  selectedEntityIds?: string[];
  selectedEntityNames?: string[];
  cadEntityCount?: number;
  parametricEntityCount?: number;
  modelEntityCount?: number;
  activeParametricWorkbench?: boolean;
  activeCadSelectionRegion?: CadSelectionRegionBoundsMeters | null;
  activeCadReferenceScene?: CadReferenceSceneProfileSummary | null;
  gisSummary?: EditorAgentSceneGisSummary;
}

export type EditorAgentMessageRole = 'user' | 'assistant' | 'system' | 'tool';

export interface EditorAgentToolCallTrace {
  callId: string;
  toolName: string;
  riskTier: EditorAgentToolRiskTier;
  status: 'running' | 'completed' | 'failed';
  summary?: string;
  startedAt: string;
  finishedAt?: string;
}

export interface EditorAgentChatMessage {
  messageId: string;
  sessionId: string;
  role: EditorAgentMessageRole;
  content: string;
  reasoningContent?: string;
  citations?: EditorAgentKnowledgeCitation[];
  attachedViewportImageDataUrl?: string | null;
  toolCalls?: EditorAgentToolCallTrace[];
  uiCards?: EditorAgentUiCard[];
  errorMessage?: string | null;
  createdAt: string;
}

export interface EditorAgentSessionSummary {
  sessionId: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  messageCount: number;
}

export interface EditorAgentSessionDetail extends EditorAgentSessionSummary {
  messages: EditorAgentChatMessage[];
}

export interface EditorAgentCreateSessionRequest {
  title?: string;
}

export interface EditorAgentGetSessionRequest {
  sessionId: string;
}

export interface EditorAgentDeleteSessionRequest {
  sessionId: string;
}

export interface EditorAgentSendChatStreamRequest {
  sessionId?: string | null;
  prompt: string;
  sceneContext?: EditorAgentSceneContextSummary;
  projectScopeId?: string | null;
  viewportImageDataUrl?: string | null;
}

export interface EditorAgentSendChatStreamResult {
  ok: boolean;
  streamId: string;
  sessionId: string;
  assistantMessageId: string;
  errorCode?: string | null;
  errorMessage?: string | null;
}

export interface EditorAgentCancelChatStreamRequest {
  streamId: string;
}

export interface EditorAgentRunCopilotWorkflowRequest {
  sessionId?: string | null;
  workflowId: EditorAgentCopilotWorkflowId;
  params?: Record<string, unknown>;
  sceneContext?: EditorAgentSceneContextSummary;
}

export interface EditorAgentAppendExecutionResultRequest {
  sessionId: string;
  card: ExecutionResultCardPayload;
  confirmedToken?: string | null;
}

export type EditorAgentStreamEvent =
  | {
      type: 'delta';
      streamId: string;
      sessionId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: 'reasoning_delta';
      streamId: string;
      sessionId: string;
      messageId: string;
      delta: string;
    }
  | {
      type: 'citations';
      streamId: string;
      sessionId: string;
      messageId: string;
      citations: EditorAgentKnowledgeCitation[];
    }
  | {
      type: 'tool_call_start';
      streamId: string;
      sessionId: string;
      messageId: string;
      callId: string;
      toolName: string;
      riskTier: EditorAgentToolRiskTier;
      argsSummary?: string;
    }
  | {
      type: 'tool_call_result';
      streamId: string;
      sessionId: string;
      messageId: string;
      callId: string;
      toolName: string;
      ok: boolean;
      summary: string;
    }
  | {
      type: 'ui_card';
      streamId: string;
      sessionId: string;
      messageId: string;
      card: EditorAgentUiCard;
    }
  | {
      type: 'done';
      streamId: string;
      sessionId: string;
      messageId: string;
      message: EditorAgentChatMessage;
    }
  | {
      type: 'error';
      streamId: string;
      sessionId: string;
      messageId: string;
      errorCode: string;
      errorMessage: string;
    };

export interface EditorAgentRegisterRendererToolsRequest {
  tools: EditorAgentToolDefinition[];
}

export interface EditorAgentRendererToolInvokeRequest {
  invocationId: string;
  sessionId: string;
  toolName: string;
  args: Record<string, unknown>;
}

export interface EditorAgentRendererToolInvokeResponse {
  invocationId: string;
  ok: boolean;
  summary: string;
  data?: unknown;
  uiCards?: EditorAgentUiCard[];
  pendingConfirmation?: Omit<EditorAgentIssueConfirmationRequest, 'sessionId'> | null;
  errorMessage?: string | null;
}

export interface EditorAgentApi {
  getLicenseStatus: () => Promise<EditorAgentLicenseStatusSnapshot>;
  activateLicense: (
    request: EditorAgentLicenseActivateRequest,
  ) => Promise<EditorAgentLicenseActivateResult>;
  pickLicenseFileContent: () => Promise<EditorAgentLicensePickFileResult>;
  selectAndActivateLicenseFile: () => Promise<EditorAgentLicenseActivateResult>;
  activateLicenseFromFileContent: (
    request: EditorAgentLicenseActivateFromFileRequest,
  ) => Promise<EditorAgentLicenseActivateResult>;
  deactivateLicense: () => Promise<EditorAgentLicenseDeactivateResult>;
  onLicenseStatusChanged: (
    handler: (status: EditorAgentLicenseStatusSnapshot) => void,
  ) => () => void;

  getModelConfig: () => Promise<EditorAgentModelConfigSnapshot>;
  saveModelConfig: (
    request: EditorAgentModelConfigSaveRequest,
  ) => Promise<EditorAgentModelConfigSaveResult>;
  testModelConfig: (
    request?: EditorAgentModelConfigTestRequest,
  ) => Promise<EditorAgentModelConfigTestResult>;

  searchKnowledge: (
    request: EditorAgentKnowledgeSearchRequest,
  ) => Promise<EditorAgentKnowledgeSearchResult>;
  listKnowledgeDocs: (
    request?: EditorAgentKnowledgeListDocsRequest,
  ) => Promise<EditorAgentKnowledgeListDocsResult>;
  saveKnowledgeDoc: (
    request: EditorAgentPrivateKnowledgeDocSaveRequest,
  ) => Promise<EditorAgentPrivateKnowledgeDocSaveResult>;
  deleteKnowledgeDoc: (request: EditorAgentPrivateKnowledgeDocDeleteRequest) => Promise<boolean>;

  listSessions: () => Promise<EditorAgentSessionSummary[]>;
  getSession: (request: EditorAgentGetSessionRequest) => Promise<EditorAgentSessionDetail | null>;
  createSession: (
    request?: EditorAgentCreateSessionRequest,
  ) => Promise<EditorAgentSessionDetail>;
  deleteSession: (request: EditorAgentDeleteSessionRequest) => Promise<boolean>;
  appendExecutionResult: (
    request: EditorAgentAppendExecutionResultRequest,
  ) => Promise<EditorAgentChatMessage | null>;

  sendChatStream: (
    request: EditorAgentSendChatStreamRequest,
  ) => Promise<EditorAgentSendChatStreamResult>;
  cancelChatStream: (request: EditorAgentCancelChatStreamRequest) => Promise<boolean>;
  runCopilotWorkflow: (
    request: EditorAgentRunCopilotWorkflowRequest,
  ) => Promise<EditorAgentSendChatStreamResult>;
  onChatStreamEvent: (handler: (event: EditorAgentStreamEvent) => void) => () => void;

  registerRendererTools: (request: EditorAgentRegisterRendererToolsRequest) => Promise<boolean>;
  onRendererToolInvokeRequest: (
    handler: (request: EditorAgentRendererToolInvokeRequest) => void,
  ) => () => void;
  respondRendererToolInvoke: (
    response: EditorAgentRendererToolInvokeResponse,
  ) => Promise<boolean>;

  issueConfirmation: (
    request: EditorAgentIssueConfirmationRequest,
  ) => Promise<EditorAgentIssueConfirmationResult>;
  consumeConfirmation: (
    request: EditorAgentConsumeConfirmationRequest,
  ) => Promise<EditorAgentConsumeConfirmationResult>;
  cancelConfirmation: (
    request: EditorAgentCancelConfirmationRequest,
  ) => Promise<EditorAgentCancelConfirmationResult>;

  pickReferenceSceneFile: () => Promise<EditorAgentPickReferenceSceneFileResult>;
}

const BASE64URL_SEGMENT_REGEX = /^[A-Za-z0-9_-]+$/;
const utf8Encoder = new TextEncoder();

export const EDITOR_AGENT_LICENSE_STATUS_LABELS: Record<EditorAgentLicenseStatus, string> = {
  UNLICENSED: '未激活',
  ACTIVE: '已授权',
  EXPIRING_SOON: '即将到期',
  EXPIRED: '已过期',
  NOT_YET_VALID: '尚未生效',
  MACHINE_MISMATCH: '机器码不匹配',
  CLOCK_ROLLBACK: '系统时间异常',
  INVALID_SIGNATURE: '授权无效',
};

export const EDITOR_AGENT_LICENSE_EDITION_LABELS: Record<string, string> = {
  AGENT_STANDARD: '智能体标准审阅版',
  AGENT_PRO: '智能体专业版',
  AGENT_ENTERPRISE: '智能体数字孪生旗舰版',
  CUSTOM: '自定义版',
};

export const EDITOR_AGENT_FEATURE_LABELS: Record<EditorAgentFeatureCode, string> = {
  'agent.chat': '智能体对话与编排',
  'agent.tools.write': '受控场景编辑确认执行',
  'agent.cad.build': 'CAD 图纸环境搭建 2.0',
  'agent.optimize': '模型、场景与空间几何体检',
  'agent.parametric': '模型参数化与工作台 2.0',
  'agent.knowledge': '双层领域知识库与私有 RAG',
  'agent.layout.array': '智能矩阵阵列与空间布局',
  'agent.twin.wiring': '产线遥测、大屏与特效装配',
  'agent.cinematics.patrol': '镜头导演、自动巡检与漫游',
  'agent.publish.audit': '烘焙预检与发布上线守门员',
  'agent.vision': '3D 视口多模态视觉识图',
};

/** 计算字符串 UTF-8 字节长度（浏览器与 Node 通用）。 */
export function getEditorAgentUtf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

/** 去除 UTF-8 BOM 与所有空白字符，得到标准智能体授权码文本。 */
export function normalizeEditorAgentLicenseKey(raw: string): string {
  if (typeof raw !== 'string') return '';
  const withoutBom = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  return withoutBom.replace(/\s+/g, '');
}

/** 校验机器码格式是否符合 CDP-MC-V1-<16位大写HEX>。 */
export function isValidEditorAgentMachineCode(value: string | null | undefined): boolean {
  return typeof value === 'string' && EDITOR_AGENT_LICENSE_MACHINE_CODE_REGEX.test(value.trim());
}

/** 校验授权文件扩展名是否为允许的 .lic 或 .txt。 */
export function isAllowedEditorAgentLicenseFileName(
  fileName: string | null | undefined,
): boolean {
  if (typeof fileName !== 'string') return false;
  const lower = fileName.trim().toLowerCase();
  return EDITOR_AGENT_LICENSE_ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** 校验私有知识库文档扩展名是否为允许的纯文本/表格配置格式。 */
export function isAllowedEditorAgentPrivateDocFileName(
  fileName: string | null | undefined,
): boolean {
  if (typeof fileName !== 'string') return false;
  const lower = fileName.trim().toLowerCase();
  return EDITOR_AGENT_PRIVATE_DOC_ALLOWED_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

/** 判断当前智能体授权快照是否已生效且包含指定功能项。 */
export function hasEditorAgentFeature(
  snapshot: Pick<EditorAgentLicenseStatusSnapshot, 'licensed' | 'features'> | null | undefined,
  feature: EditorAgentFeatureCode,
): boolean {
  if (!snapshot || !snapshot.licensed || !Array.isArray(snapshot.features)) {
    return false;
  }
  return snapshot.features.includes(feature);
}

/**
 * 读取当前智能体授权中的正数配额上限；
 * 老证未配置该配额、或配额值 <= 0 时统一返回 null（代表不限制，确保 100% 兼容老证）。
 */
export function getEditorAgentQuotaLimit(
  snapshot: Pick<EditorAgentLicenseStatusSnapshot, 'licensed' | 'quotas'> | null | undefined,
  quotaKey: EditorAgentQuotaKey | string,
): number | null {
  if (!snapshot || !snapshot.licensed || !snapshot.quotas) return null;
  const raw = snapshot.quotas[quotaKey];
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return Math.floor(raw);
}

/** 校验请求数量是否满足当前授权配额上限。 */
export function checkEditorAgentQuota(
  snapshot: Pick<EditorAgentLicenseStatusSnapshot, 'licensed' | 'quotas'> | null | undefined,
  quotaKey: EditorAgentQuotaKey | string,
  requestedAmount: number,
  quotaLabel: string,
): { ok: true; limit: number | null } | { ok: false; limit: number; errorMessage: string } {
  const limit = getEditorAgentQuotaLimit(snapshot, quotaKey);
  if (limit === null || !Number.isFinite(requestedAmount) || requestedAmount <= limit) {
    return { ok: true, limit };
  }
  return {
    ok: false,
    limit,
    errorMessage: `[EDITOR_AGENT_LICENSE_QUOTA_EXCEEDED] 当前智能体授权的「${quotaLabel}」(${quotaKey}) 上限为 ${limit}，本次请求为 ${Math.floor(requestedAmount)}，请缩减批次规模或升级至更高版本授权。`,
  };
}

/** 将智能体授权状态映射为机器可读错误码；有效状态返回 null。 */
export function errorCodeForEditorAgentLicenseStatus(
  status: EditorAgentLicenseStatus,
): EditorAgentLicenseErrorCode | null {
  switch (status) {
    case 'ACTIVE':
    case 'EXPIRING_SOON':
      return null;
    case 'UNLICENSED':
      return 'EDITOR_AGENT_LICENSE_REQUIRED';
    case 'EXPIRED':
      return 'EDITOR_AGENT_LICENSE_EXPIRED';
    case 'NOT_YET_VALID':
      return 'EDITOR_AGENT_LICENSE_NOT_YET_VALID';
    case 'MACHINE_MISMATCH':
      return 'EDITOR_AGENT_LICENSE_MACHINE_MISMATCH';
    case 'CLOCK_ROLLBACK':
      return 'EDITOR_AGENT_LICENSE_CLOCK_ROLLBACK';
    case 'INVALID_SIGNATURE':
      return 'EDITOR_AGENT_LICENSE_INVALID';
  }
}

/** 轻量智能体离线授权码格式预检（去空白、检查 NUL/64KB 与 CDP-LIC-V2.<payload>.<sig> 三段结构）。 */
export function validateEditorAgentLicenseKeyFormat(
  raw: string,
): EditorAgentLicenseFormatCheckResult {
  if (typeof raw !== 'string' || raw.trim().length === 0) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_AGENT_LICENSE_INVALID',
      errorMessage: '智能体授权码不能为空，请粘贴离线激活码或导入 .lic 文件。',
    };
  }
  if (raw.includes('\u0000')) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_INVALID',
      errorMessage: '智能体授权码包含非法空字节，请确认内容为纯文本离线激活码。',
    };
  }
  if (getEditorAgentUtf8ByteLength(raw) > EDITOR_AGENT_LICENSE_MAX_BYTES) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE',
      errorMessage: '智能体授权码大小超过 64KB 上限，请检查是否误粘贴了其他内容。',
    };
  }
  const normalizedKey = normalizeEditorAgentLicenseKey(raw);
  if (normalizedKey.length === 0) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_AGENT_LICENSE_INVALID',
      errorMessage: '智能体授权码不能为空。',
    };
  }
  if (getEditorAgentUtf8ByteLength(normalizedKey) > EDITOR_AGENT_LICENSE_MAX_BYTES) {
    return {
      valid: false,
      normalizedKey: '',
      errorCode: 'EDITOR_AGENT_LICENSE_FILE_TOO_LARGE',
      errorMessage: '智能体授权码大小超过 64KB 上限。',
    };
  }
  const parts = normalizedKey.split('.');
  if (parts.length !== 3 || parts[0] !== EDITOR_AGENT_LICENSE_TOKEN_PREFIX) {
    return {
      valid: false,
      normalizedKey,
      errorCode: 'EDITOR_AGENT_LICENSE_INVALID',
      errorMessage: `智能体授权码格式错误，必须为 ${EDITOR_AGENT_LICENSE_TOKEN_PREFIX}.<payload>.<signature> 格式。`,
    };
  }
  if (!parts[1] || !parts[2]) {
    return {
      valid: false,
      normalizedKey,
      errorCode: 'EDITOR_AGENT_LICENSE_INVALID',
      errorMessage: '智能体授权码载荷或签名段缺失，请确认已完整复制激活码。',
    };
  }
  if (!BASE64URL_SEGMENT_REGEX.test(parts[1]) || !BASE64URL_SEGMENT_REGEX.test(parts[2])) {
    return {
      valid: false,
      normalizedKey,
      errorCode: 'EDITOR_AGENT_LICENSE_INVALID',
      errorMessage: '智能体授权码包含非法的 Base64URL 字符，请确认未被截断或误编辑。',
    };
  }
  return {
    valid: true,
    normalizedKey,
    errorCode: null,
    errorMessage: null,
  };
}

/** 格式化智能体授权状态中文标签。 */
export function formatEditorAgentLicenseStatusLabel(status: EditorAgentLicenseStatus): string {
  return EDITOR_AGENT_LICENSE_STATUS_LABELS[status];
}

/** 格式化智能体授权版本中文标签。 */
export function formatEditorAgentLicenseEditionLabel(
  edition: string | null | undefined,
): string {
  if (!edition) return '未指定';
  const trimmed = edition.trim();
  return EDITOR_AGENT_LICENSE_EDITION_LABELS[trimmed] ?? trimmed;
}

/** 格式化智能体功能项中文标签。 */
export function formatEditorAgentFeatureLabel(feature: string): string {
  return (EDITOR_AGENT_FEATURE_LABELS as Record<string, string>)[feature] ?? feature;
}

/** 生成主进程智能体授权拦截用的统一中文错误文案（含机器可读错误码）。 */
export function formatEditorAgentLicenseGuardError(
  snapshot: EditorAgentLicenseStatusSnapshot,
  requiredFeature?: EditorAgentFeatureCode,
): string {
  if (snapshot.licensed && requiredFeature && !hasEditorAgentFeature(snapshot, requiredFeature)) {
    const label = formatEditorAgentFeatureLabel(requiredFeature);
    return `[EDITOR_AGENT_LICENSE_FEATURE_DENIED] 当前智能体授权未包含「${label}」(${requiredFeature}) 功能模块。`;
  }
  const code =
    snapshot.errorCode ??
    errorCodeForEditorAgentLicenseStatus(snapshot.status) ??
    'EDITOR_AGENT_LICENSE_REQUIRED';
  const detail =
    snapshot.message.trim() ||
    '当前尚未激活有效的数字孪生 3D 编辑器智能体授权，请先在「智能体授权」中完成激活。';
  return `[${code}] ${detail}`;
}

/**
 * 将 `audit_warehouse_cad_scene` 工具返回数据整理为清晰的结构化 Markdown 报告
 * （严格呈现真实检查项、不合规交接站台名单、未匹配 CAD 证据项与待人工实测清单，绝不编造健康分）。
 */
export function formatWarehouseCadAuditReportMarkdown(
  reportLike: unknown,
  fallbackSummary?: string,
): string {
  const defaultSummary =
    fallbackSummary?.trim() ||
    '已完成立库 CAD 场景建模与交接站台静态复核（含堆垛机交接站台挡板 A/B 必查、货架内置货格点击规则、图表立标与生成器引用，以及需运行预览实测的待核验清单）。';
  if (!reportLike || typeof reportLike !== 'object') {
    return defaultSummary;
  }

  const record = reportLike as Record<string, unknown>;
  const summary =
    typeof record.summary === 'string' && record.summary.trim()
      ? record.summary.trim()
      : defaultSummary;
  const checks = Array.isArray(record.checks) ? record.checks : [];
  const handoffStations = Array.isArray(record.handoffStations) ? record.handoffStations : [];
  const unresolvedEvidence = Array.isArray(record.unresolvedEvidence)
    ? record.unresolvedEvidence
    : [];
  const pendingManualVerifications = Array.isArray(record.pendingManualVerifications)
    ? record.pendingManualVerifications.filter(
        (item): item is string => typeof item === 'string' && Boolean(item.trim()),
      )
    : [];

  if (
    checks.length === 0 &&
    handoffStations.length === 0 &&
    unresolvedEvidence.length === 0 &&
    pendingManualVerifications.length === 0
  ) {
    return summary;
  }

  const lines: string[] = [summary];

  // 1. 不合规堆垛机交接站台清单（高优必查）
  const nonCompliantHandoffs = handoffStations.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object' && (item as Record<string, unknown>).compliant === false),
  );
  if (nonCompliantHandoffs.length > 0) {
    lines.push('', `### 未关闭挡板 A/B 的堆垛机交接站台（${nonCompliantHandoffs.length} 台）`);
    for (const st of nonCompliantHandoffs.slice(0, 12)) {
      const entityName = typeof st.entityName === 'string' ? st.entityName : '未命名交接链条机';
      const assetCode = typeof st.assetCode === 'string' && st.assetCode.trim() ? ` [${st.assetCode.trim()}]` : '';
      const reason = typeof st.reason === 'string' && st.reason.trim() ? `；${st.reason.trim()}` : '';
      let openLabels: string[] = [];
      if (Array.isArray(st.openBaffleLabels)) {
        openLabels = st.openBaffleLabels.filter((v): v is string => typeof v === 'string');
      } else if (Array.isArray(st.openBaffleKeys)) {
        openLabels = st.openBaffleKeys
          .map((k) =>
            k && typeof k === 'object'
              ? String((k as Record<string, unknown>).label ?? (k as Record<string, unknown>).key ?? '')
              : '',
          )
          .filter(Boolean);
      }
      const openText = openLabels.length > 0 ? `未关挡板：${openLabels.join('、')}` : '挡板未全关';
      lines.push(`- **${entityName}**${assetCode}（${openText}${reason}）`);
    }
    if (nonCompliantHandoffs.length > 12) {
      lines.push(`- … 另有 ${nonCompliantHandoffs.length - 12} 台未关闭挡板的交接站台`);
    }
    lines.push(
      '> 可直接点击上方卡片或抽屉快捷入口的**「关闭交接站台挡板 A/B」**，生成可撤销预览并单步关闭 `showPlateA` / `showPlateB`（普通输送段不受影响）。',
    );
  }

  // 2. 各项静态复核检查结论
  if (checks.length > 0) {
    lines.push('', '### 静态复核检查项');
    for (const rawChk of checks) {
      if (!rawChk || typeof rawChk !== 'object') continue;
      const chk = rawChk as Record<string, unknown>;
      const severity = chk.severity === 'blocker' ? '阻断' : chk.severity === 'warn' ? '提醒' : '通过';
      const title = typeof chk.title === 'string' ? chk.title : '未命名检查项';
      const detail = typeof chk.detail === 'string' ? chk.detail : '';
      lines.push(`- **[${severity}] ${title}**：${detail}`);
    }
  }

  // 3. 未匹配 CAD 证据项
  if (unresolvedEvidence.length > 0) {
    lines.push('', `### 未匹配 CAD 证据项（${unresolvedEvidence.length} 处，未静默丢弃）`);
    for (const rawEv of unresolvedEvidence.slice(0, 8)) {
      if (!rawEv || typeof rawEv !== 'object') continue;
      const ev = rawEv as Record<string, unknown>;
      const label = typeof ev.label === 'string' ? ev.label : '待复核项';
      const detail = typeof ev.detail === 'string' ? ev.detail : '';
      lines.push(`- **${label}**：${detail}`);
    }
    if (unresolvedEvidence.length > 8) {
      lines.push(`- … 另有 ${unresolvedEvidence.length - 8} 处未匹配 CAD 证据项`);
    }
  }

  // 4. 须在视口/运行预览实测的待核验清单
  if (pendingManualVerifications.length > 0) {
    lines.push('', '### 待人工/运行预览实测清单（静态检查不可替代）');
    for (const item of pendingManualVerifications) {
      lines.push(`- ${item}`);
    }
  }

  return lines.join('\n');
}
