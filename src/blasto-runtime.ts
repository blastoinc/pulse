import program from "#blasto-program";
import { run } from "../generated/blasto/host.mjs";
import { Failure, RulesFailure } from "./failure.ts";

// Implement the WASI Preview 1 imports used by generated programs. Give each
// invocation fresh memory, argv and stdout. Never compile code from a request.
export function invoke(op: string, input = "") {
  if (input.includes("\0")) throw new Error("Invalid WASI argument");
  const values = [op, input, ""];
  const maxBytes = 4194304;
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
      // Replies from other services arrive here. Only call() lets a rule ask for one.
      fd_read() {
        return 8; // EBADF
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

// Business rules. The host sends facts to one Blasto operation and checks the
// shape of its answer. A trap, invalid JSON or an unexpected shape is a
// RulesFailure, so a broken module can refuse a request but never allow one.

/** Reads a checked value from an untrusted answer, or throws. */
export type Shape<T> = (value: unknown) => T;
export type Answer<S> = S extends Shape<infer T> ? T : never;

function check<T>(test: (value: unknown) => boolean): Shape<T> {
  return value => {
    if (!test(value)) throw new RulesFailure();
    return value as T;
  };
}
const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export const str = check<string>(value => typeof value === "string");
export const num = check<number>(value => typeof value === "number" && Number.isFinite(value));
/** The status of a refusal. A broken module must never turn an error into a success. */
export const errorStatus = check<number>(value => Number.isInteger(value) && value as number >= 400 && value as number <= 599);
export const bool = check<boolean>(value => typeof value === "boolean");
export const yes = check<true>(value => value === true);
export const no = check<false>(value => value === false);
export const dict = check<Record<string, unknown>>(isRecord);
export const oneOf = <const T extends string>(...names: T[]) =>
  check<T>(value => names.includes(value as T));
export const maybe = <T>(shape: Shape<T>): Shape<T | undefined> =>
  value => value === undefined ? undefined : shape(value);
export const nullable = <T>(shape: Shape<T>): Shape<T | null> =>
  value => value === null ? null : shape(value);
export const list = <T>(shape: Shape<T>): Shape<T[]> => value => {
  if (!Array.isArray(value)) throw new RulesFailure();
  return value.map(shape);
};
/** One boolean for each row that the host sent. */
export const flags = (count: number): Shape<boolean[]> => value => {
  const found = list(bool)(value);
  if (found.length !== count) throw new RulesFailure();
  return found;
};
/** Positions in a list that the host sent, each at most once. */
export const positions = (count: number): Shape<number[]> => value => {
  const found = list(num)(value);
  if (new Set(found).size !== found.length || found.some(i => !Number.isInteger(i) || i < 0 || i >= count))
    throw new RulesFailure();
  return found;
};
export const mapOf = <T>(shape: Shape<T>): Shape<Record<string, T>> => value =>
  Object.fromEntries(Object.entries(dict(value)).map(([key, item]) => [key, shape(item)]));

type Fields = Record<string, Shape<unknown>>;
type Checked<F extends Fields> =
  { [K in keyof F as undefined extends Answer<F[K]> ? never : K]: Answer<F[K]> } &
  { [K in keyof F as undefined extends Answer<F[K]> ? K : never]?: Answer<F[K]> };
/** An object with exactly these fields. Unknown fields are refused. */
export const object = <F extends Fields>(fields: F): Shape<Checked<F>> => value => {
  const found = dict(value);
  if (Object.keys(found).some(key => !Object.hasOwn(fields, key))) throw new RulesFailure();
  const all = Object.entries(fields).map(([key, shape]) => [key, shape(found[key])] as const);
  return Object.fromEntries(all.filter(([, item]) => item !== undefined)) as Checked<F>;
};
/** A stored record with at least these fields. Older records may hold more, so keep the rest. */
export const recordOf = <F extends Fields>(fields: F): Shape<Checked<F>> => value => {
  const found = dict(value);
  for (const [key, shape] of Object.entries(fields)) shape(found[key]);
  return found as Checked<F>;
};
/** The first shape that fits. */
export const either = <A, B>(first: Shape<A>, second: Shape<B>): Shape<A | B> => value => {
  try { return first(value); } catch { return second(value); }
};

/** Copy that Blasto chose. The host renders it from the locale catalogs. */
export type Copy = string | { $t: string; vars?: Record<string, Copy | number> } | { $join: Copy[] };
export const copy: Shape<Copy> = value => {
  if (typeof value === "string") return value;
  const found = dict(value);
  if ("$join" in found) return object({ $join: list(copy) })(found);
  return object({ $t: str, vars: maybe(mapOf(either(num, copy))) })(found) as Copy;
};

// Half of a surrogate pair cannot cross into WASI text, so replace it like UTF-8 encoding does.
function wire(value: unknown): string | undefined {
  const text = JSON.stringify(value) as string | undefined;
  return text?.includes("\\ud")
    ? text.replace(/(?<!\\)((?:\\\\)*)\\ud[89a-f][0-9a-f]{2}/g, "$1\\ufffd") : text;
}

/** Each field as JSON text, which lets Blasto read untrusted values without losing their types. */
export function pack(value: unknown): Record<string, string> | null {
  if (!isRecord(value)) return null;
  const packed: Record<string, string> = Object.create(null);
  for (const [key, item] of Object.entries(value)) {
    const text = wire(item);
    if (text !== undefined) packed[/[\ud800-\udfff]/.test(key) ? JSON.parse(wire(key)!) : key] = text;
  }
  return packed;
}

/** The parts of a URL that rules read, or null when it cannot be parsed. */
export function urlFacts(input: unknown) {
  if (typeof input !== "string") return null;
  try {
    const { origin, protocol, hostname, port } = new URL(input.trim());
    return pack({ origin, protocol, hostname, port });
  } catch {
    return null;
  }
}

function read(text: string): unknown {
  // A refused request reads "!status message", which no JSON value starts with.
  const refusal = /^!(4\d\d|50[23]) (.+)$/s.exec(text);
  if (refusal) throw refusal[2] === "rulesUnavailable" ? new RulesFailure() : new Failure(Number(refusal[1]), refusal[2]);
  try {
    return JSON.parse(text);
  } catch {
    throw new RulesFailure();
  }
}

function answer(op: string, facts: object): unknown {
  let text: string;
  try {
    text = invoke(op, JSON.stringify(pack(facts)));
  } catch {
    throw new RulesFailure();
  }
  return read(text);
}

function checked<T>(found: unknown, shape: Shape<T>): T {
  try {
    return shape(found);
  } catch {
    // Any failure to read an answer counts, including one nested too deeply to check.
    throw new RulesFailure();
  }
}

/** Ask one Blasto rule and check its answer. Throws Failure when the rule refuses. */
export function ask<T>(op: string, facts: object, shape: Shape<T>): T {
  return checked(answer(op, facts), shape);
}

/**
 * Ask a rule that contacts another service itself. The generated host sends its
 * requests. Pass only the bindings that the rule names. A file is base64 text
 * that is too long for the facts. A rule that reads a file answers with base64 text.
 */
export async function call<T>(op: string, facts: object, shape: Shape<T>, env?: object, file = ""): Promise<T> {
  let text: string;
  try {
    text = await run(program, [op, JSON.stringify(pack(facts)), file], env);
  } catch {
    throw new RulesFailure();
  }
  return checked(op === "files.get" && /^[^"{!]/.test(text) ? { file: text } : read(text), shape);
}

const constants = new Map<string, unknown>();
/** The answer of a rule without facts. It never changes, so ask only once. */
export function constant<T>(op: string, shape: Shape<T>): T {
  if (!constants.has(op)) constants.set(op, ask(op, {}, shape));
  return constants.get(op) as T;
}

// The service identifier also names the single durable writer, so it must never change.
// A build that cannot answer this fails to start.
export const discovery = ask("route.discovery", {}, object({
  ok: yes, service: oneOf("blasto-pulse"), api_version: oneOf("1"), capabilities: list(str),
}));
