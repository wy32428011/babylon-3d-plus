import type { CadReferenceSceneProfileSummary } from '../../../electron/shared/editorAgent.ts';
import {
  learnCadReferenceSceneProfile,
  summarizeCadReferenceSceneProfile,
  type CadReferenceSceneProfile,
} from './cad/cadReferenceSceneCalibrator.ts';
import type { SceneDocument } from '../model/SceneDocument.ts';

export interface CadReferenceSceneStateSnapshot {
  profile: CadReferenceSceneProfile | null;
  summary: CadReferenceSceneProfileSummary | null;
  lastError: string | null;
}

type Listener = () => void;

let snapshot: CadReferenceSceneStateSnapshot = {
  profile: null,
  summary: null,
  lastError: null,
};

const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // 忽略单个订阅方渲染异常
    }
  }
}

export function getCadReferenceSceneSnapshot(): CadReferenceSceneStateSnapshot {
  return snapshot;
}

export function getActiveCadReferenceSceneProfile(): CadReferenceSceneProfile | null {
  return snapshot.profile;
}

export function getActiveCadReferenceSceneSummary(): CadReferenceSceneProfileSummary | null {
  return snapshot.summary;
}

export function subscribeCadReferenceSceneState(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setActiveCadReferenceSceneProfile(
  profile: CadReferenceSceneProfile,
): CadReferenceSceneStateSnapshot {
  snapshot = {
    profile,
    summary: summarizeCadReferenceSceneProfile(profile),
    lastError: null,
  };
  emit();
  return snapshot;
}

export function loadAndActivateCadReferenceScene(
  input: string | SceneDocument | Record<string, unknown>,
  options: { sourceLabel?: string } = {},
): CadReferenceSceneProfile {
  try {
    const profile = learnCadReferenceSceneProfile(input, options);
    setActiveCadReferenceSceneProfile(profile);
    return profile;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    snapshot = {
      ...snapshot,
      lastError: message,
    };
    emit();
    throw error;
  }
}

export function clearActiveCadReferenceSceneProfile(): CadReferenceSceneStateSnapshot {
  if (!snapshot.profile && !snapshot.lastError) return snapshot;
  snapshot = {
    profile: null,
    summary: null,
    lastError: null,
  };
  emit();
  return snapshot;
}
