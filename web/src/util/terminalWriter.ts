/** Batches terminal output into at most one xterm write per animation frame. */

export interface TerminalWriteTarget {
  write(data: string | Uint8Array, callback?: () => void): void;
}

export interface TerminalWriterOptions {
  requestFrame?: (callback: () => void) => number;
  cancelFrame?: (id: number) => void;
  /** Largest batch handed to xterm in one write; the rest waits for the next frame. */
  maxWriteBytes?: number;
}

const DEFAULT_MAX_WRITE_BYTES = 64 * 1024;
const FALLBACK_FRAME_MS = 16;

export class TerminalWriter {
  private readonly chunks: Uint8Array[] = [];
  private pendingBytes = 0;
  private frame: number | null = null;
  private writing = false;
  private disposed = false;
  private readonly target: TerminalWriteTarget;
  private readonly requestFrame: (callback: () => void) => number;
  private readonly cancelFrame: (id: number) => void;
  private readonly maxWriteBytes: number;

  constructor(target: TerminalWriteTarget, options: TerminalWriterOptions = {}) {
    this.target = target;
    this.requestFrame =
      options.requestFrame ??
      ((callback) => {
        if (typeof requestAnimationFrame === 'function') return requestAnimationFrame(callback);
        return setTimeout(callback, FALLBACK_FRAME_MS) as unknown as number;
      });
    this.cancelFrame =
      options.cancelFrame ??
      ((id) => {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id);
        else clearTimeout(id);
      });
    this.maxWriteBytes = options.maxWriteBytes ?? DEFAULT_MAX_WRITE_BYTES;
  }

  /** Queues bytes; they are flushed once per frame after any in-flight write finishes. */
  push(chunk: Uint8Array): void {
    if (this.disposed || chunk.length === 0) return;
    this.chunks.push(chunk);
    this.pendingBytes += chunk.length;
    this.schedule();
  }

  /** Cancels the pending frame and drops queued output. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.frame !== null) {
      this.cancelFrame(this.frame);
      this.frame = null;
    }
    this.chunks.length = 0;
    this.pendingBytes = 0;
  }

  private schedule(): void {
    if (this.disposed || this.writing || this.frame !== null || this.pendingBytes === 0) return;
    this.frame = this.requestFrame(() => {
      this.frame = null;
      this.flush();
    });
  }

  private flush(): void {
    if (this.disposed || this.writing) return;
    const batch = this.nextBatch();
    if (!batch) return;
    this.pendingBytes -= batch.length;
    this.writing = true;
    try {
      this.target.write(batch, () => {
        if (this.disposed) return;
        this.writing = false;
        this.schedule();
      });
    } catch {
      this.writing = false;
      this.chunks.length = 0;
      this.pendingBytes = 0;
    }
  }

  private nextBatch(): Uint8Array | null {
    if (this.pendingBytes === 0) return null;
    const size = Math.min(this.pendingBytes, this.maxWriteBytes);
    if (this.chunks.length === 1 && this.chunks[0]!.length === size) {
      return this.chunks.shift()!;
    }
    const batch = new Uint8Array(size);
    let offset = 0;
    while (offset < size) {
      const head = this.chunks[0]!;
      const take = Math.min(head.length, size - offset);
      batch.set(head.subarray(0, take), offset);
      offset += take;
      if (take === head.length) this.chunks.shift();
      else this.chunks[0] = head.subarray(take);
    }
    return batch;
  }
}
