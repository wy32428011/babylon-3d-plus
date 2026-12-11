export type PaintingLineOverlaySettings = {
  persistentDevices?: boolean;
  showPaths?: boolean;
};

const listeners = new Set<() => void>();
let settings: Record<string, PaintingLineOverlaySettings> = {};

function emit(): void {
  for (const listener of listeners) listener();
}

export const paintingLineOverlayStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
  get(entityId: string): PaintingLineOverlaySettings | undefined {
    return settings[entityId];
  },
  ids(): string[] {
    return Object.keys(settings);
  },
  set(entityId: string, patch: Partial<PaintingLineOverlaySettings>): void {
    settings = {
      ...settings,
      [entityId]: {
        ...settings[entityId],
        ...patch,
      },
    };
    emit();
  },
  reset(): void {
    settings = {};
    emit();
  },
};
