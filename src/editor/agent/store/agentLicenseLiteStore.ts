import { create } from 'zustand';
import type {
  EditorAgentApi,
  EditorAgentLicenseStatusSnapshot,
} from '../../../../electron/shared/editorAgent';

export interface AgentEntryVisibility {
  licensed: boolean;
  showFloatingOrb: boolean;
  showDrawer: boolean;
  enableShortcut: boolean;
}

export interface AgentLicenseToolbarMeta {
  label: string;
  title: string;
  licensed: boolean;
  expiringSoon: boolean;
}

/**
 * 未授权隐身门禁纯函数：
 * 仅当智能体离线授权验签通过（ACTIVE 或 EXPIRING_SOON，即 licensed === true）时才挂载智能体悬浮球、抽屉与快捷键。
 */
export function resolveAgentEntryVisibility(
  snapshot: Pick<EditorAgentLicenseStatusSnapshot, 'licensed' | 'status'> | null | undefined,
  drawerOpen = false,
): AgentEntryVisibility {
  const licensed = Boolean(
    snapshot?.licensed && (snapshot.status === 'ACTIVE' || snapshot.status === 'EXPIRING_SOON'),
  );
  if (!licensed) {
    return {
      licensed: false,
      showFloatingOrb: false,
      showDrawer: false,
      enableShortcut: false,
    };
  }
  return {
    licensed: true,
    showFloatingOrb: !drawerOpen,
    showDrawer: drawerOpen,
    enableShortcut: true,
  };
}

/** 生成编辑器顶栏「智能体授权」独立入口按钮的文案与状态提示。 */
export function getAgentLicenseToolbarMeta(
  snapshot:
    | Pick<
        EditorAgentLicenseStatusSnapshot,
        'licensed' | 'status' | 'remainingDays' | 'expiringSoon'
      >
    | null
    | undefined,
): AgentLicenseToolbarMeta {
  if (!snapshot || !snapshot.licensed) {
    return {
      label: '智能体授权',
      title: '智能体离线商业授权（未激活）· 点击激活 AI 智能体模块（不影响基础编辑器功能）',
      licensed: false,
      expiringSoon: false,
    };
  }

  if (snapshot.status === 'EXPIRING_SOON' || snapshot.expiringSoon) {
    const days =
      snapshot.remainingDays !== null && Number.isFinite(snapshot.remainingDays)
        ? Math.max(0, Math.floor(snapshot.remainingDays))
        : null;
    return {
      label: days === null ? '智能体临期' : `智能体余 ${days} 天`,
      title:
        days === null
          ? '智能体离线授权即将到期，点击查看或续期'
          : `智能体离线授权即将到期（剩余 ${days} 天），点击查看或更换激活码`,
      licensed: true,
      expiringSoon: true,
    };
  }

  return {
    label: '智能体授权',
    title: '智能体离线商业授权已生效 · 点击查看功能包、续期或管理授权',
    licensed: true,
    expiringSoon: false,
  };
}

/** 安全读取 preload 暴露的智能体桥接对象，兼容纯浏览器预览降级。 */
export function getWindowEditorAgentApi(): EditorAgentApi | null {
  if (typeof window === 'undefined') return null;
  const host = window as unknown as {
    editorApi?: { editorAgent?: EditorAgentApi };
    editorAgent?: EditorAgentApi;
  };
  return host.editorApi?.editorAgent ?? host.editorAgent ?? null;
}

export interface AgentLicenseLiteState {
  licenseStatus: EditorAgentLicenseStatusSnapshot | null;
  licenseLoading: boolean;
  licenseError: string | null;
  licenseDialogOpen: boolean;
  drawerOpen: boolean;
  setLicenseStatus: (snapshot: EditorAgentLicenseStatusSnapshot | null) => void;
  setLicenseLoading: (loading: boolean) => void;
  setLicenseError: (message: string | null) => void;
  setLicenseDialogOpen: (open: boolean) => void;
  setDrawerOpen: (open: boolean) => void;
  toggleDrawer: () => void;
}

export const useAgentLicenseLiteStore = create<AgentLicenseLiteState>((set) => ({
  licenseStatus: null,
  licenseLoading: false,
  licenseError: null,
  licenseDialogOpen: false,
  drawerOpen: false,
  setLicenseStatus: (snapshot) =>
    set((state) => {
      const stillLicensed = Boolean(snapshot?.licensed);
      return {
        licenseStatus: snapshot,
        licenseLoading: false,
        licenseError: null,
        drawerOpen: stillLicensed ? state.drawerOpen : false,
      };
    }),
  setLicenseLoading: (licenseLoading) => set({ licenseLoading }),
  setLicenseError: (licenseError) => set({ licenseError, licenseLoading: false }),
  setLicenseDialogOpen: (licenseDialogOpen) => set({ licenseDialogOpen }),
  setDrawerOpen: (drawerOpen) =>
    set((state) => ({
      drawerOpen: state.licenseStatus?.licensed ? drawerOpen : false,
    })),
  toggleDrawer: () =>
    set((state) => ({
      drawerOpen: state.licenseStatus?.licensed ? !state.drawerOpen : false,
    })),
}));

/** 在编辑器挂载时同步本机智能体离线授权状态，并监听免重启实时变更广播。 */
export function subscribeEditorAgentLicenseStatus(
  explicitApi?: EditorAgentApi | null,
): () => void {
  const api = explicitApi ?? getWindowEditorAgentApi();
  const store = useAgentLicenseLiteStore.getState();
  if (!api) {
    store.setLicenseStatus(null);
    return () => undefined;
  }

  let active = true;
  store.setLicenseLoading(true);

  const unsubscribe = api.onLicenseStatusChanged?.((snapshot) => {
    if (!active) return;
    useAgentLicenseLiteStore.getState().setLicenseStatus(snapshot);
  });

  void api
    .getLicenseStatus()
    .then((snapshot) => {
      if (!active) return;
      useAgentLicenseLiteStore.getState().setLicenseStatus(snapshot);
    })
    .catch((error: unknown) => {
      if (!active) return;
      const raw = error instanceof Error ? error.message : String(error);
      const cleaned = raw
        .replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
        .trim();
      useAgentLicenseLiteStore
        .getState()
        .setLicenseError(cleaned || '读取智能体离线授权状态失败。');
    });

  return () => {
    active = false;
    unsubscribe?.();
  };
}
