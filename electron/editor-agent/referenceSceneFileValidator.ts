import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { EditorAgentPickReferenceSceneFileResult } from '../shared/editorAgent.ts';

export const REFERENCE_SCENE_FILE_MAX_BYTES = 64 * 1024 * 1024;

/**
 * 纯文件系统只读校验 CAD 参考样板场景文件（.scene.json / .json）：
 * - 严格先 stat 校验文件类型与 64MB 安全上限再读取；
 * - 拒绝含空字节二进制伪装文件、损坏 JSON、非对象顶层或缺失/数组型 `entities`；
 * - 绝不修改或写入原文件，可在无 Electron 依赖的纯 Node 单元测试中直接验证。
 */
export function readAndValidateReferenceSceneFile(
  filePath: string,
): EditorAgentPickReferenceSceneFileResult {
  const fileName = path.basename(filePath);
  if (!fileName.toLowerCase().endsWith('.json')) {
    return {
      canceled: false,
      fileName,
      content: null,
      errorMessage: '仅支持导入 .scene.json 或 .json 格式的参考样板场景文件。',
    };
  }
  try {
    const stat = statSync(filePath);
    if (!stat.isFile()) {
      return {
        canceled: false,
        fileName,
        content: null,
        errorMessage: '所选路径不是有效文件。',
      };
    }
    if (stat.size <= 0 || stat.size > REFERENCE_SCENE_FILE_MAX_BYTES) {
      return {
        canceled: false,
        fileName,
        content: null,
        errorMessage: '参考样板场景文件为空或超过 64MB 安全上限。',
      };
    }
    const rawBytes = readFileSync(filePath);
    if (rawBytes.includes(0)) {
      return {
        canceled: false,
        fileName,
        content: null,
        errorMessage: '所选文件包含非法空字节，不是合法 UTF-8 JSON 场景文件。',
      };
    }
    let content: string;
    try {
      content = new TextDecoder('utf-8', { fatal: true }).decode(rawBytes);
    } catch {
      return {
        canceled: false,
        fileName,
        content: null,
        errorMessage: '所选文件包含非法 UTF-8 字节序列，不是合法 UTF-8 JSON 场景文件。',
      };
    }
    if (content.charCodeAt(0) === 0xfeff) {
      content = content.slice(1);
    }
    const parsed: unknown = JSON.parse(content);
    const parsedObj =
      parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    const candidateScene = parsedObj
      ? ((parsedObj.scene && typeof parsedObj.scene === 'object' && !Array.isArray(parsedObj.scene)
          ? parsedObj.scene
          : parsedObj.document &&
              typeof parsedObj.document === 'object' &&
              !Array.isArray(parsedObj.document)
            ? parsedObj.document
            : parsedObj) as Record<string, unknown>)
      : null;
    if (
      !candidateScene ||
      typeof candidateScene !== 'object' ||
      Array.isArray(candidateScene) ||
      !candidateScene.entities ||
      typeof candidateScene.entities !== 'object' ||
      Array.isArray(candidateScene.entities)
    ) {
      return {
        canceled: false,
        fileName,
        content: null,
        errorMessage:
          '所选 JSON 文件不包含有效的场景 entities 结构，请确认是 ZENDING .scene.json 场景文件。',
      };
    }
    return {
      canceled: false,
      fileName,
      content,
      errorMessage: null,
    };
  } catch (error) {
    return {
      canceled: false,
      fileName,
      content: null,
      errorMessage:
        error instanceof Error
          ? `读取或解析参考样板场景失败：${error.message}`
          : '读取或解析参考样板场景失败，请确认文件可读且为合法 JSON。',
    };
  }
}
