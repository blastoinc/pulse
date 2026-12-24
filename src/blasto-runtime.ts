import program from "#blasto-program";

// Implement the WASI Preview 1 imports used by generated programs. Give each
// invocation fresh memory, argv and stdout. Never compile code from a request.
export function invoke(op: string, input = "") {
  if (input.includes("\0")) throw new Error("Invalid WASI argument");
  const values = [op, input];
  const maxBytes = 65536;
  const encoder = new TextEncoder();
  const args = ["blasto", ...values].map((s) => encoder.encode(s + "\0"));
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
  let output = "";
  let remaining = maxBytes + 1; // Include the final newline from println!
  const exit = new Error("normal exit");
  const memory = () =>
    new DataView((instance.exports.memory as WebAssembly.Memory).buffer);
  const instance = new WebAssembly.Instance(program, {
    wasi_snapshot_preview1: {
      args_sizes_get(count: number, size: number) {
        memory().setUint32(count, args.length, true);
        memory().setUint32(
          size,
          args.reduce((n, s) => n + s.length, 0),
          true,
        );
        return 0;
      },
      args_get(argv: number, offset: number) {
        const view = memory();
        for (const arg of args) {
          view.setUint32(argv, offset, true);
          new Uint8Array(view.buffer, offset, arg.length).set(arg);
          argv += 4;
          offset += arg.length;
        }
        return 0;
      },
      environ_sizes_get(count: number, size: number) {
        memory().setUint32(count, 0, true);
        memory().setUint32(size, 0, true);
        return 0;
      },
      environ_get() {
        return 0;
      },
      clock_time_get(clock: number, _precision: bigint, ptr: number) {
        const ms = clock === 1 ? performance.now() : Date.now();
        memory().setBigUint64(ptr, BigInt(Math.floor(ms)) * 1000000n, true);
        return 0;
      },
      fd_write(fd: number, vectors: number, count: number, written: number) {
        if (fd !== 1) return 8; // EBADF
        const view = memory();
        let total = 0;
        for (let i = 0; i < count; i++) {
          const ptr = view.getUint32(vectors + 8 * i, true);
          const size = view.getUint32(vectors + 8 * i + 4, true);
          if (size > remaining)
            throw new RangeError(`Blasto output exceeds ${maxBytes} bytes`);
          remaining -= size;
          output += decoder.decode(new Uint8Array(view.buffer, ptr, size), {
            stream: true,
          });
          total += size;
        }
        view.setUint32(written, total, true);
        return 0;
      },
      proc_exit(code: number) {
        if (code === 0) throw exit;
        throw new Error("WASI command failed");
      },
    },
  });
  try {
    (instance.exports._start as () => void)();
  } catch (error) {
    if (error !== exit) throw error;
  }
  output += decoder.decode();
  if (!output.endsWith("\n")) throw new Error("Missing output");
  return output.slice(0, -1);
}

// The service identifier also names the single durable writer.
export const discovery: {
  ok: boolean;
  service: string;
  api_version: string;
  capabilities: string[];
} = JSON.parse(invoke("health", "1"));
