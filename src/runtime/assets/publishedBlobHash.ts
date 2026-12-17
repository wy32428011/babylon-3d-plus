const ROUNDS = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const rotate = (n: number, bits: number) => (n >>> bits) | (n << (32 - bits));

/** 增量校验大文件，工作内存与文件大小无关；不复制整份模型到 ArrayBuffer。 */
class BlobSha256 {
  private readonly state = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  private readonly words = new Uint32Array(64);
  private readonly pending = new Uint8Array(64);
  private length = 0;
  private pendingLength = 0;

  update(bytes: Uint8Array): void {
    this.length += bytes.length;
    let offset = 0;
    if (this.pendingLength) {
      const size = Math.min(64 - this.pendingLength, bytes.length);
      this.pending.set(bytes.subarray(0, size), this.pendingLength);
      this.pendingLength += size; offset += size;
      if (this.pendingLength === 64) { this.block(new DataView(this.pending.buffer), 0); this.pendingLength = 0; }
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    while (offset + 64 <= bytes.length) { this.block(view, offset); offset += 64; }
    if (offset < bytes.length) { this.pending.set(bytes.subarray(offset)); this.pendingLength = bytes.length - offset; }
  }

  finish(): string {
    const tail = new Uint8Array(this.pendingLength < 56 ? 64 : 128);
    tail.set(this.pending.subarray(0, this.pendingLength)); tail[this.pendingLength] = 0x80;
    const view = new DataView(tail.buffer);
    view.setUint32(tail.length - 8, Math.floor(this.length / 0x20000000));
    view.setUint32(tail.length - 4, (this.length * 8) >>> 0);
    for (let offset = 0; offset < tail.length; offset += 64) this.block(view, offset);
    return Array.from(this.state, word => word.toString(16).padStart(8, '0')).join('');
  }

  private block(view: DataView, offset: number): void {
    const words = this.words;
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(offset + i * 4);
    for (let i = 16; i < 64; i++) {
      const a = words[i - 15]; const b = words[i - 2];
      words[i] = words[i - 16] + (rotate(a, 7) ^ rotate(a, 18) ^ (a >>> 3)) + words[i - 7] + (rotate(b, 17) ^ rotate(b, 19) ^ (b >>> 10));
    }
    let [a, b, c, d, e, f, g, h] = this.state;
    for (let i = 0; i < 64; i++) {
      const first = (h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) + ((e & f) ^ (~e & g)) + ROUNDS[i] + words[i]) >>> 0;
      const second = ((rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + first) >>> 0; d = c; c = b; b = a; a = (first + second) >>> 0;
    }
    this.state[0] += a; this.state[1] += b; this.state[2] += c; this.state[3] += d;
    this.state[4] += e; this.state[5] += f; this.state[6] += g; this.state[7] += h;
  }
}

const NATIVE_DIGEST_MAX_BYTES = 64 * 1024 * 1024;
const NATIVE_DIGEST_MIN_CHUNK_BYTES = 64 * 1024;

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function hashPublishedBlob(blob: Blob, signal?: AbortSignal, chunkBytes = 4 * 1024 * 1024): Promise<string> {
  signal?.throwIfAborted();
  // 安全上下文优先使用原生 WebCrypto 硬件加速 SHA-256，避免主线程纯 JS 计算大模型哈希阻塞首帧。
  // 当调用方显式传入极小 chunkBytes（如单元测试验证跨块边界）或文件超大时，回退增量流式实现。
  if (typeof globalThis.crypto?.subtle?.digest === 'function'
    && blob.size <= NATIVE_DIGEST_MAX_BYTES
    && chunkBytes >= NATIVE_DIGEST_MIN_CHUNK_BYTES) {
    try {
      const buffer = await blob.arrayBuffer();
      signal?.throwIfAborted();
      const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
      signal?.throwIfAborted();
      return toHex(new Uint8Array(digest));
    } catch (error) {
      if (signal?.aborted) throw error;
      // 非安全上下文或运行时受限时安全回退至纯 JS 增量实现。
    }
  }
  const hash = new BlobSha256();
  let yieldedAt = performance.now();
  for (let offset = 0; offset < blob.size; offset += chunkBytes) {
    signal?.throwIfAborted();
    const bytes = new Uint8Array(await blob.slice(offset, offset + chunkBytes).arrayBuffer());
    // 保持大块 I/O，在小段 CPU 工作之间让出渲染线程，避免后台缓存冻结已显示的场景。
    for (let index = 0; index < bytes.length; index += 64 * 1024) {
      signal?.throwIfAborted();
      hash.update(bytes.subarray(index, index + 64 * 1024));
      if (performance.now() - yieldedAt >= 16) {
        await new Promise<void>(resolve => setTimeout(resolve, 0)); yieldedAt = performance.now();
      }
    }
  }
  signal?.throwIfAborted();
  return hash.finish();
}
