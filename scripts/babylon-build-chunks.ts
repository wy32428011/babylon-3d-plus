/** 先隔离首屏 shader，再按语言合并延迟 shader；避免一个静态注册把全部 WGSL 拉进首屏。 */
export function babylonCodeSplitting() {
  return {
    // ShaderStore 同时被首屏业务引用，不能随延迟 shader 一起递归搬迁。
    includeDependenciesRecursively: false,
    groups: [
      { name: 'babylon-initial-shaders', test: /@babylonjs[\\/]core[\\/]Shaders(?:WGSL)?[\\/]/,
        tags: ['$initial' as const], priority: 20 },
      { name: 'babylon-glsl-shaders', test: /@babylonjs[\\/]core[\\/]Shaders[\\/]/, priority: 10 },
      { name: 'babylon-wgsl-shaders', test: /@babylonjs[\\/]core[\\/]ShadersWGSL[\\/]/, priority: 10 },
    ],
  };
}

/**
 * 独立 Web Viewer 专用分包策略：在保持延迟模块（WebGPU/WGSL/TypeScript/整包 Core/FlowGraph 等）
 * 严格隔离出首屏的前提下，将 index 与 inspection 双入口共享的百余个微碎片模块合并为少量粗粒度首屏 chunk，
 * 消除 HTTP/1.1 下 108 个 modulepreload 导致的近 20 轮串行 RTT。
 */
export function viewerCodeSplitting() {
  return {
    includeDependenciesRecursively: false,
    groups: [
      {
        name: 'babylon-initial-shaders',
        test: /@babylonjs[\\/]core[\\/]Shaders(?:WGSL)?[\\/]/,
        tags: ['$initial' as const],
        priority: 30,
      },
      {
        name: 'babylon-glsl-shaders',
        test: /@babylonjs[\\/]core[\\/]Shaders[\\/]/,
        priority: 20,
      },
      {
        name: 'babylon-wgsl-shaders',
        test: /@babylonjs[\\/]core[\\/]ShadersWGSL[\\/]/,
        priority: 20,
      },
      {
        name: 'viewer-react-vendor',
        test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/,
        tags: ['$initial' as const],
        priority: 18,
      },
      {
        name: 'viewer-babylon-initial',
        test: /node_modules[\\/]@babylonjs[\\/](?:core|loaders|ktx2decoder)[\\/]/,
        tags: ['$initial' as const],
        priority: 15,
      },
      {
        name: 'viewer-shared-initial',
        test: /[\\/](?:src|electron)[\\/]/,
        tags: ['$initial' as const],
        minShareCount: 2,
        priority: 12,
      },
    ],
  };
}
