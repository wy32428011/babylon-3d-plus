import type { ProjectLibraryKey } from '../assets/projectLibrary';
import type { Entity } from '../model/Entity';

export type HierarchyEntityKind =
  | 'folder'
  | 'light'
  | 'skybox'
  | 'cad'
  | 'alarm'
  | 'effect'
  | 'patrol'
  | 'spawner'
  | 'poi'
  | 'device';

/** 根据实体真实组件推导模型树彩色基因分类，仅用于视觉呈现，不改变业务语义。 */
export function resolveHierarchyEntityKind(entity: Entity): HierarchyEntityKind {
  if (entity.isFolder) return 'folder';
  const c = entity.components;
  if (c.light) return 'light';
  if (c.skybox) return 'skybox';
  if (c.cadReference) return 'cad';
  if (c.alarmManager) return 'alarm';
  if (c.poiEffect) return 'effect';
  if (c.autoPatrol || c.manualRoamSpawn) return 'patrol';
  if (c.modelGenerator || c.deviceSpawner || c.agvMap || c.paintingLineGenerator) return 'spawner';
  if (c.chartMarker || c.deviceFloatingBoard || c.clickEventBinding || c.dataPlatformScreen) {
    return 'poi';
  }
  return 'device';
}

/* ============================================================================
 * 1. 顶部工具栏六维光学彩色图标（零外部依赖，内置语义微动效 class）
 * ============================================================================ */

export function IconBackHome() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-sm prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M10 18.5 3.5 12 10 5.5" stroke="#38BDF8" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.2" />
      <path d="M4.5 12H20" stroke="#94A3B8" strokeLinecap="round" strokeWidth="2" />
    </svg>
  );
}

export function IconTranslate() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M12 3v18" stroke="#4ADE80" strokeLinecap="round" strokeWidth="2.1" />
      <path d="M9.2 5.8 12 3l2.8 2.8" stroke="#4ADE80" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
      <path d="M3 12h18" stroke="#FF5B6A" strokeLinecap="round" strokeWidth="2.1" />
      <path d="M18.2 9.2 21 12l-2.8 2.8" stroke="#FF5B6A" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
      <circle cx="12" cy="12" fill="#38BDF8" r="2.7" stroke="#0F172A" strokeWidth="1.2" />
    </svg>
  );
}

export function IconRotate() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-spin" fill="none" viewBox="0 0 24 24">
      <ellipse cx="12" cy="12" rx="8.5" ry="4.4" stroke="#38BDF8" strokeWidth="1.9" transform="rotate(-30 12 12)" />
      <ellipse cx="12" cy="12" rx="8.5" ry="4.4" stroke="#A78BFA" strokeWidth="1.9" transform="rotate(30 12 12)" />
      <circle cx="12" cy="12" fill="#FBBF24" r="2.4" />
    </svg>
  );
}

export function IconScale() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <rect fill="#2DD4BF" fillOpacity="0.28" height="9" rx="2" stroke="#2DD4BF" strokeWidth="1.8" width="9" x="4" y="11" />
      <path d="M13 5h6v6M19 5l-6.5 6.5" stroke="#FBBF24" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.1" />
    </svg>
  );
}

export function IconLocalSpace() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="7.5" stroke="#38BDF8" strokeDasharray="3 2.5" strokeWidth="1.7" />
      <path d="M12 7.5 16 14.5H8l4-7Z" fill="#38BDF8" fillOpacity="0.32" stroke="#7DD3FC" strokeLinejoin="round" strokeWidth="1.6" />
    </svg>
  );
}

export function IconGlobalSpace() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-spin" fill="none" viewBox="0 0 24 24">
      <circle cx="12" cy="12" fill="#38BDF8" fillOpacity="0.16" r="8" stroke="#38BDF8" strokeWidth="1.8" />
      <ellipse cx="12" cy="12" rx="8" ry="3.4" stroke="#A78BFA" strokeWidth="1.5" />
      <ellipse cx="12" cy="12" rx="3.5" ry="8" stroke="#7DD3FC" strokeWidth="1.5" />
    </svg>
  );
}

export function IconTopView() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M12 4 20 8.5 12 13 4 8.5 12 4Z" fill="#A78BFA" fillOpacity="0.36" stroke="#C4B5FD" strokeLinejoin="round" strokeWidth="1.7" />
      <path d="M4 13.5 12 18l8-4.5" stroke="#38BDF8" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" />
    </svg>
  );
}

export function IconOrthographic() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <rect height="10.5" rx="1.6" stroke="#A78BFA" strokeWidth="1.8" width="10.5" x="4.5" y="4.5" />
      <rect fill="#38BDF8" fillOpacity="0.24" height="10.5" rx="1.6" stroke="#38BDF8" strokeWidth="1.8" width="10.5" x="9" y="9" />
    </svg>
  );
}

export function IconDelete() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-wiggle" fill="none" viewBox="0 0 24 24">
      <path d="M5 7h14M9.5 4h5" stroke="#F87171" strokeLinecap="round" strokeWidth="2" />
      <path d="m7 7 1 12a1.8 1.8 0 0 0 1.8 1.6h4.4A1.8 1.8 0 0 0 16 19l1-12" fill="#F87171" fillOpacity="0.2" stroke="#F87171" strokeLinejoin="round" strokeWidth="1.8" />
      <path d="M10.5 11v5.5M13.5 11v5.5" stroke="#FCA5A5" strokeLinecap="round" strokeWidth="1.6" />
    </svg>
  );
}

export function IconUndo() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-rewind" fill="none" viewBox="0 0 24 24">
      <path d="M9 7 4 12l5 5" stroke="#38BDF8" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.1" />
      <path d="M5 12h9.5a4.5 4.5 0 0 1 0 9H12" stroke="#94A3B8" strokeLinecap="round" strokeWidth="1.9" />
    </svg>
  );
}

export function IconRedo() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="m15 7 5 5-5 5" stroke="#38BDF8" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.1" />
      <path d="M19 12H9.5a4.5 4.5 0 0 0 0 9H12" stroke="#94A3B8" strokeLinecap="round" strokeWidth="1.9" />
    </svg>
  );
}

export function IconPlay() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M7 5.2 19.2 12 7 18.8V5.2Z" fill="#34D399" stroke="#6EE7B7" strokeLinejoin="round" strokeWidth="1.6" />
    </svg>
  );
}

export function IconPerfPlay() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-sm prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M13 2.5 5.5 13H12l-1 8.5L18.5 11H12l1-8.5Z" fill="#38BDF8" fillOpacity="0.35" stroke="#38BDF8" strokeLinejoin="round" strokeWidth="1.8" />
    </svg>
  );
}

export function IconStop() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <rect fill="#F87171" height="12" rx="2.5" stroke="#FCA5A5" strokeWidth="1.5" width="12" x="6" y="6" />
    </svg>
  );
}

export function IconLightingSun() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-sun" fill="none" viewBox="0 0 24 24">
      <circle cx="12" cy="12" fill="#FBBF24" fillOpacity="0.36" r="4.3" stroke="#FBBF24" strokeWidth="1.9" />
      <path d="M12 2.5v2.6M12 18.9v2.6M2.5 12h2.6M18.9 12h2.6M5.2 5.2l1.9 1.9M16.9 16.9l1.9 1.9M18.8 5.2l-1.9 1.9M7.1 16.9l-1.9 1.9" stroke="#F59E0B" strokeLinecap="round" strokeWidth="1.9" />
    </svg>
  );
}

export function IconCadBlueprint() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <rect fill="#FB923C" fillOpacity="0.2" height="15" rx="2.2" stroke="#FB923C" strokeWidth="1.8" width="17" x="3.5" y="4.5" />
      <path d="M7.5 15.5v-6h6v6h3" stroke="#FED7AA" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" />
      <circle cx="7.5" cy="9.5" fill="#38BDF8" r="1.4" />
    </svg>
  );
}

export function IconMqttSignal() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-signal" fill="none" viewBox="0 0 24 24">
      <path className="prism-wave-outer" d="M4.5 12a7.5 7.5 0 0 1 15 0" stroke="#2DD4BF" strokeLinecap="round" strokeWidth="1.8" />
      <path d="M7.8 12.6a4.2 4.2 0 0 1 8.4 0" stroke="#34D399" strokeLinecap="round" strokeWidth="1.9" />
      <circle cx="12" cy="16.2" fill="#34D399" r="2.6" />
    </svg>
  );
}

export function IconFetchData() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M12 4v11m0 0-4-4m4 4 4-4" stroke="#38BDF8" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
      <path d="M5 17.5h14" stroke="#2DD4BF" strokeLinecap="round" strokeWidth="2.1" />
    </svg>
  );
}

export function IconHistoryReplay() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-rewind" fill="none" viewBox="0 0 24 24">
      <path d="M4.5 12a7.5 7.5 0 1 1 2.2 5.3" stroke="#A78BFA" strokeLinecap="round" strokeWidth="1.9" />
      <path d="M4.5 6.5V12H10" stroke="#C4B5FD" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" />
      <path d="M12 8.2v4l2.8 1.8" stroke="#38BDF8" strokeLinecap="round" strokeWidth="1.9" />
    </svg>
  );
}

export function IconSaveScene() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M5 4.5h11.5l3 3V19a1.5 1.5 0 0 1-1.5 1.5H6A1.5 1.5 0 0 1 4.5 19V6A1.5 1.5 0 0 1 6 4.5Z" fill="#38BDF8" fillOpacity="0.2" stroke="#38BDF8" strokeWidth="1.8" />
      <rect fill="#7DD3FC" height="5" rx="1" width="7" x="8" y="4.5" />
      <rect height="4.5" rx="1" stroke="#34D399" strokeWidth="1.5" width="9" x="7.5" y="13.5" />
    </svg>
  );
}

export function IconLoadScene() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M3.5 7.5a2 2 0 0 1 2-2h4.2l2 2.2h6.8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2V7.5Z" fill="#FBBF24" fillOpacity="0.26" stroke="#FBBF24" strokeLinejoin="round" strokeWidth="1.8" />
    </svg>
  );
}

export function IconNewWindow() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <rect height="11.5" rx="2" stroke="#FB923C" strokeWidth="1.8" width="11.5" x="3.5" y="8" />
      <path d="M8.5 8V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-3.5" fill="#FB923C" fillOpacity="0.2" stroke="#FDBA74" strokeWidth="1.8" />
    </svg>
  );
}

export function IconCloudPublish() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-float" fill="none" viewBox="0 0 24 24">
      <path d="M6.8 18.5h10.8a3.9 3.9 0 0 0 .5-7.7A5.6 5.6 0 0 0 7.2 9.4a3.8 3.8 0 0 0-.4 7.6" fill="#38BDF8" fillOpacity="0.24" stroke="#38BDF8" strokeLinecap="round" strokeWidth="1.8" />
      <path d="M12 19v-7.5m0 0-3 3m3-3 3 3" stroke="#FB923C" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2.1" />
    </svg>
  );
}

export function IconDeployBox() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M12 3.5 19.5 7.7v8.6L12 20.5l-7.5-4.2V7.7L12 3.5Z" fill="#FB923C" fillOpacity="0.22" stroke="#FB923C" strokeLinejoin="round" strokeWidth="1.8" />
      <path d="m12 12 7.5-4.3M12 12v8.5M12 12 4.5 7.7" stroke="#FBBF24" strokeWidth="1.6" />
    </svg>
  );
}

export function IconAppUpdate() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-float" fill="none" viewBox="0 0 24 24">
      <path d="M12 3.5v11.5m0 0-4-4m4 4 4-4" stroke="#34D399" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
      <path d="M4.5 16.5v2a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-2" stroke="#38BDF8" strokeLinecap="round" strokeWidth="1.9" />
    </svg>
  );
}

export function IconLicenseShield({ warning = false }: { warning?: boolean }) {
  const shieldColor = warning ? '#FBBF24' : '#38BDF8';
  const keyColor = warning ? '#FDE68A' : '#34D399';
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path
        d="M12 3.2 19 6.2v5.3c0 4.6-3 8.1-7 9.5-4-1.4-7-4.9-7-9.5V6.2l7-3Z"
        fill={shieldColor}
        fillOpacity="0.22"
        stroke={shieldColor}
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
      <circle cx="12" cy="10.4" fill={keyColor} r="1.9" />
      <path d="M12 12.2v3.3" stroke={keyColor} strokeLinecap="round" strokeWidth="1.9" />
    </svg>
  );
}

export function IconAgentSpark({
  active = false,
  warning = false,
}: {
  active?: boolean;
  warning?: boolean;
}) {
  const primary = warning ? '#FBBF24' : active ? '#38BDF8' : '#A78BFA';
  const accent = warning ? '#FDE68A' : active ? '#34D399' : '#7DD3FC';
  return (
    <svg aria-hidden="true" className="prism-icon prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path
        d="m12 2.8 2.4 6.1 6.1 2.4-6.1 2.4-2.4 6.1-2.4-6.1-6.1-2.4 6.1-2.4L12 2.8Z"
        fill={primary}
        fillOpacity={active ? '0.36' : '0.2'}
        stroke={primary}
        strokeLinejoin="round"
        strokeWidth="1.8"
      />
      <circle cx="18.4" cy="5.6" fill={accent} r="1.5" />
      <circle cx="5.8" cy="18.2" fill={accent} r="1.2" />
    </svg>
  );
}

/* ============================================================================
 * 2. 模型树 HierarchyPanel 彩色对象基因图标 & 显隐/锁定/工具微图标
 * ============================================================================ */

export function HierarchySearchIcon() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-xs" fill="none" viewBox="0 0 24 24">
      <circle cx="10.5" cy="10.5" r="6" stroke="#38BDF8" strokeWidth="2" />
      <path d="M15.2 15.2 20 20" stroke="#94A3B8" strokeLinecap="round" strokeWidth="2.1" />
    </svg>
  );
}

export function HierarchyExpandAllIcon() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-xs" fill="none" viewBox="0 0 24 24">
      <rect fill="#38BDF8" fillOpacity="0.16" height="16" rx="2.5" stroke="#38BDF8" strokeWidth="1.8" width="16" x="4" y="4" />
      <path d="M12 8.5v7M8.5 12h7" stroke="#BAE6FD" strokeLinecap="round" strokeWidth="2" />
    </svg>
  );
}

export function HierarchyCollapseAllIcon() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-xs" fill="none" viewBox="0 0 24 24">
      <rect fill="#A78BFA" fillOpacity="0.16" height="16" rx="2.5" stroke="#A78BFA" strokeWidth="1.8" width="16" x="4" y="4" />
      <path d="M8.5 12h7" stroke="#DDD6FE" strokeLinecap="round" strokeWidth="2" />
    </svg>
  );
}

export function HierarchyEyeIcon({ visible }: { visible: boolean }) {
  if (visible) {
    return (
      <svg aria-hidden="true" className="prism-icon prism-icon-xs" fill="none" viewBox="0 0 24 24">
        <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" stroke="#94A3B8" strokeWidth="1.8" />
        <circle cx="12" cy="12" fill="#38BDF8" r="2.8" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-xs" fill="none" viewBox="0 0 24 24">
      <path d="M3 3l18 18M10.5 6.2A9 9 0 0 1 12 6c6 0 9.5 6 9.5 6a16 16 0 0 1-3 3.7M6.3 8.1A16 16 0 0 0 2.5 12s3.5 6 9.5 6c1.5 0 2.9-.3 4.1-.9" stroke="#F87171" strokeLinecap="round" strokeWidth="1.8" />
    </svg>
  );
}

export function HierarchyLockIcon({ locked }: { locked: boolean }) {
  if (locked) {
    return (
      <svg aria-hidden="true" className="prism-icon prism-icon-xs" fill="none" viewBox="0 0 24 24">
        <rect fill="#FBBF24" fillOpacity="0.28" height="9.5" rx="2" stroke="#FBBF24" strokeWidth="1.9" width="14" x="5" y="11" />
        <path d="M8 11V8a4 4 0 0 1 8 0v3" stroke="#FBBF24" strokeWidth="1.9" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-xs" fill="none" viewBox="0 0 24 24">
      <rect height="9.5" rx="2" stroke="#64748B" strokeWidth="1.6" width="14" x="5" y="11" />
      <path d="M8 11V8a4 4 0 0 1 7.6-1.7" stroke="#64748B" strokeLinecap="round" strokeWidth="1.6" />
    </svg>
  );
}

export function HierarchyEntityIcon({ kind }: { kind: HierarchyEntityKind }) {
  switch (kind) {
    case 'folder':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <path d="M3.5 7.5a2 2 0 0 1 2-2H10l2 2h6.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-10Z" fill="#FBBF24" fillOpacity="0.28" stroke="#FBBF24" strokeLinejoin="round" strokeWidth="1.8" />
        </svg>
      );
    case 'light':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <circle cx="12" cy="12" fill="#FBBF24" fillOpacity="0.4" r="4.2" stroke="#FBBF24" strokeWidth="1.9" />
          <path d="M12 2.8v2.5M12 18.7v2.5M2.8 12h2.5M18.7 12h2.5M5.5 5.5l1.8 1.8M16.7 16.7l1.8 1.8M18.5 5.5l-1.8 1.8M7.3 16.7l-1.8 1.8" stroke="#F59E0B" strokeLinecap="round" strokeWidth="1.8" />
        </svg>
      );
    case 'skybox':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <circle cx="12" cy="12" fill="#A78BFA" fillOpacity="0.24" r="8" stroke="#A78BFA" strokeWidth="1.8" />
          <ellipse cx="12" cy="12" rx="8" ry="3.2" stroke="#38BDF8" strokeWidth="1.5" />
          <path d="M12 4a11 11 0 0 1 0 16" stroke="#C4B5FD" strokeWidth="1.4" />
        </svg>
      );
    case 'cad':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <rect fill="#FB923C" fillOpacity="0.22" height="15" rx="2" stroke="#FB923C" strokeWidth="1.8" width="17" x="3.5" y="4.5" />
          <path d="M7.5 15.5v-6h6v6h3" stroke="#FDBA74" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" />
        </svg>
      );
    case 'alarm':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <path d="m12 3.5 7.5 3.3v5.5c0 4.5-3.2 7.8-7.5 9.2-4.3-1.4-7.5-4.7-7.5-9.2V6.8L12 3.5Z" fill="#F87171" fillOpacity="0.24" stroke="#F87171" strokeLinejoin="round" strokeWidth="1.8" />
          <path d="M12 8.5v4.2M12 15.8h.01" stroke="#FCA5A5" strokeLinecap="round" strokeWidth="2.2" />
        </svg>
      );
    case 'effect':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <path d="m12 3 2.2 6.3 6.3 2.2-6.3 2.2L12 20l-2.2-6.3-6.3-2.2 6.3-2.2L12 3Z" fill="#F472B6" fillOpacity="0.3" stroke="#F472B6" strokeLinejoin="round" strokeWidth="1.7" />
          <circle cx="18.5" cy="5.5" fill="#38BDF8" r="1.4" />
        </svg>
      );
    case 'patrol':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <path d="M4 17c3 0 3-10 8-10s5 10 8 10" stroke="#2DD4BF" strokeDasharray="3 2.2" strokeLinecap="round" strokeWidth="2" />
          <circle cx="4" cy="17" fill="#38BDF8" r="2.3" />
          <circle cx="20" cy="17" fill="#34D399" r="2.3" />
        </svg>
      );
    case 'spawner':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <circle cx="12" cy="12" fill="#2DD4BF" fillOpacity="0.2" r="7.5" stroke="#2DD4BF" strokeWidth="1.8" />
          <circle cx="12" cy="12" fill="#38BDF8" r="2.6" />
          <path d="M12 4.5v2.2M12 17.3v2.2M4.5 12h2.2M17.3 12h2.2" stroke="#99F6E4" strokeLinecap="round" strokeWidth="1.8" />
        </svg>
      );
    case 'poi':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <path d="M12 20.5s6.5-5.3 6.5-10.3a6.5 6.5 0 1 0-13 0c0 5 6.5 10.3 6.5 10.3Z" fill="#34D399" fillOpacity="0.26" stroke="#34D399" strokeWidth="1.8" />
          <circle cx="12" cy="10.2" fill="#6EE7B7" r="2.4" />
        </svg>
      );
    default:
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <path d="M12 3.2 19.5 7.5v9L12 20.8l-7.5-4.3v-9L12 3.2Z" fill="#38BDF8" fillOpacity="0.24" stroke="#38BDF8" strokeLinejoin="round" strokeWidth="1.8" />
          <path d="m12 12 7.5-4.5M12 12v8.8M12 12 4.5 7.5" stroke="#7DD3FC" strokeWidth="1.5" />
        </svg>
      );
  }
}

/* ============================================================================
 * 3. 底部 Project 资源库 9 大分类彩色徽标 & 资源卡片彩色立体图标
 * ============================================================================ */

export function ProjectLibraryTabIcon({ libraryKey }: { libraryKey: ProjectLibraryKey }) {
  switch (libraryKey) {
    case 'model':
      return <HierarchyEntityIcon kind="device" />;
    case 'poi':
      return <HierarchyEntityIcon kind="poi" />;
    case 'effect':
      return <HierarchyEntityIcon kind="effect" />;
    case 'theme':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <circle cx="12" cy="12" fill="#A78BFA" fillOpacity="0.24" r="8" stroke="#A78BFA" strokeWidth="1.8" />
          <circle cx="9.2" cy="9.5" fill="#38BDF8" r="1.5" />
          <circle cx="14.5" cy="9" fill="#FBBF24" r="1.5" />
          <circle cx="15" cy="14" fill="#F472B6" r="1.5" />
        </svg>
      );
    case 'composition':
      return <IconDeployBox />;
    case 'environment':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <path d="M3 18.5 9 9l4.5 6 3-4 4.5 7.5H3Z" fill="#2DD4BF" fillOpacity="0.24" stroke="#2DD4BF" strokeLinejoin="round" strokeWidth="1.8" />
          <circle cx="16.5" cy="6.5" fill="#FBBF24" r="2" />
        </svg>
      );
    case 'skybox':
      return <HierarchyEntityIcon kind="skybox" />;
    case 'chart':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <rect fill="#34D399" fillOpacity="0.26" height="10" rx="1" stroke="#34D399" strokeWidth="1.7" width="3.5" x="4.5" y="10" />
          <rect fill="#38BDF8" fillOpacity="0.26" height="14.5" rx="1" stroke="#38BDF8" strokeWidth="1.7" width="3.5" x="10.2" y="5.5" />
          <rect fill="#A78BFA" fillOpacity="0.26" height="7" rx="1" stroke="#A78BFA" strokeWidth="1.7" width="3.5" x="16" y="13" />
        </svg>
      );
    case 'image':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
          <rect fill="#FBBF24" fillOpacity="0.18" height="15" rx="2.2" stroke="#FBBF24" strokeWidth="1.8" width="17" x="3.5" y="4.5" />
          <circle cx="9" cy="9.5" fill="#FB923C" r="1.8" />
          <path d="m5 17 4.5-4.5 3.2 3 2.8-2.6L19 17" stroke="#38BDF8" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" />
        </svg>
      );
  }
}

export function ResourceCardPrismGlyph({ icon }: { icon: string }) {
  switch (icon) {
    case 'cube':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-lg" fill="none" viewBox="0 0 24 24">
          <path d="M12 3 19.8 7.5v9L12 21l-7.8-4.5v-9L12 3Z" fill="#38BDF8" fillOpacity="0.28" stroke="#38BDF8" strokeLinejoin="round" strokeWidth="1.8" />
          <path d="m12 12 7.8-4.5M12 12v9M12 12 4.2 7.5" stroke="#BAE6FD" strokeWidth="1.5" />
        </svg>
      );
    case 'marker':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-lg" fill="none" viewBox="0 0 24 24">
          <path d="M12 21s6.8-5.5 6.8-10.7a6.8 6.8 0 1 0-13.6 0C5.2 15.5 12 21 12 21Z" fill="#34D399" fillOpacity="0.28" stroke="#34D399" strokeWidth="1.8" />
          <circle cx="12" cy="10.3" fill="#6EE7B7" r="2.6" />
        </svg>
      );
    case 'ring':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-lg" fill="none" viewBox="0 0 24 24">
          <ellipse cx="12" cy="13.5" fill="#2DD4BF" fillOpacity="0.16" rx="8.5" ry="4.5" stroke="#34D399" strokeWidth="1.9" />
          <ellipse cx="12" cy="13.5" rx="4.5" ry="2.2" stroke="#38BDF8" strokeWidth="1.7" />
          <circle cx="12" cy="7.5" fill="#FBBF24" r="2.2" />
        </svg>
      );
    case 'person':
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-lg" fill="none" viewBox="0 0 24 24">
          <circle cx="12" cy="7.5" fill="#A78BFA" fillOpacity="0.32" r="3.6" stroke="#A78BFA" strokeWidth="1.8" />
          <path d="M5.5 20a6.5 6.5 0 0 1 13 0" fill="#38BDF8" fillOpacity="0.22" stroke="#38BDF8" strokeLinecap="round" strokeWidth="1.9" />
        </svg>
      );
    default:
      return (
        <svg aria-hidden="true" className="prism-icon prism-icon-lg" fill="none" viewBox="0 0 24 24">
          <rect fill="#A78BFA" fillOpacity="0.22" height="14" rx="2.5" stroke="#A78BFA" strokeWidth="1.8" width="18" x="3" y="5" />
          <path d="M7 10h10M7 14h6.5" stroke="#38BDF8" strokeLinecap="round" strokeWidth="1.9" />
        </svg>
      );
  }
}

/* ============================================================================
 * 4. Console 控制台 & HomePage 启动台彩色微图标
 * ============================================================================ */

export function IconConsoleTerminal() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
      <rect fill="#38BDF8" fillOpacity="0.18" height="16" rx="2.5" stroke="#38BDF8" strokeWidth="1.8" width="18" x="3" y="4" />
      <path d="m7.5 9.5 3 2.5-3 2.5M12.5 14.5h4" stroke="#34D399" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.9" />
    </svg>
  );
}

export function IconPlusSpark() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-sm prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <circle cx="12" cy="12" fill="#38BDF8" fillOpacity="0.2" r="8" stroke="#38BDF8" strokeWidth="1.8" />
      <path d="M12 8.2v7.6M8.2 12h7.6" stroke="#BAE6FD" strokeLinecap="round" strokeWidth="2" />
    </svg>
  );
}

export function IconParametricCube() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-sm prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <path d="M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Z" fill="#A78BFA" fillOpacity="0.26" stroke="#A78BFA" strokeLinejoin="round" strokeWidth="1.8" />
      <path d="m12 12 8-4.5M12 12v9M12 12 4 7.5" stroke="#DDD6FE" strokeWidth="1.6" />
    </svg>
  );
}

export function IconDataPlatform() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-sm prism-motion-pop" fill="none" viewBox="0 0 24 24">
      <ellipse cx="12" cy="6.5" fill="#34D399" fillOpacity="0.25" rx="7.5" ry="3" stroke="#34D399" strokeWidth="1.8" />
      <path d="M4.5 6.5V12c0 1.6 3.4 3 7.5 3s7.5-1.4 7.5-3V6.5M4.5 12v5.5c0 1.6 3.4 3 7.5 3s7.5-1.4 7.5-3V12" stroke="#34D399" strokeWidth="1.8" />
    </svg>
  );
}

export function IconRecentClock() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
      <circle cx="12" cy="12" fill="#A78BFA" fillOpacity="0.18" r="8" stroke="#A78BFA" strokeWidth="1.8" />
      <path d="M12 7.5v4.8l3.2 2" stroke="#38BDF8" strokeLinecap="round" strokeWidth="1.9" />
    </svg>
  );
}

export function IconWorkspaceDrive() {
  return (
    <svg aria-hidden="true" className="prism-icon prism-icon-sm" fill="none" viewBox="0 0 24 24">
      <rect fill="#2DD4BF" fillOpacity="0.2" height="7" rx="2" stroke="#2DD4BF" strokeWidth="1.8" width="18" x="3" y="13" />
      <path d="m5 13 2.5-7h9L19 13" stroke="#38BDF8" strokeLinejoin="round" strokeWidth="1.8" />
      <circle cx="16.5" cy="16.5" fill="#34D399" r="1.2" />
    </svg>
  );
}
