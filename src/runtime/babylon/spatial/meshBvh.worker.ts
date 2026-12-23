import { MeshBvh, type MeshBvhBuildOptions, type SerializedMeshBvh } from './MeshBvh.ts';

export type MeshBvhWorkerRequest = {
  readonly id: number;
  readonly positions: Float32Array;
  readonly indices: Uint32Array | null;
  readonly options?: MeshBvhBuildOptions;
};

export type MeshBvhWorkerResponse =
  | {
    readonly id: number;
    readonly ok: true;
    readonly serialized: SerializedMeshBvh;
  }
  | {
    readonly id: number;
    readonly ok: false;
    readonly error: string;
  };

const workerScope = self as unknown as {
  onmessage: ((event: MessageEvent<MeshBvhWorkerRequest>) => void) | null;
  postMessage: (message: MeshBvhWorkerResponse, options?: { transfer?: Transferable[] }) => void;
};

workerScope.onmessage = (event: MessageEvent<MeshBvhWorkerRequest>) => {
  const { id, positions, indices, options } = event.data;
  try {
    const bvh = MeshBvh.build(positions, indices, options);
    // Worker 侧不再保留此实例，直接零拷贝移交底层 ArrayBuffer 回主线程。
    const { data, transfer } = bvh.serializeToTransferable(false);
    workerScope.postMessage({ id, ok: true, serialized: data }, { transfer });
  } catch (error) {
    workerScope.postMessage({
      id,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
};
