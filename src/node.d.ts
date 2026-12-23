// Narrow built-in contracts for the Worker-only TypeScript environment.
// Node 22 provides this method. The default Workers types omit it.
interface Headers {
  getSetCookie(): string[];
}
declare module "node:sqlite" {
  export class DatabaseSync {
    constructor(file: string);
    exec(sql: string): void;
    close(): void;
    prepare(sql: string): {
      get(...args: string[]): Record<string, unknown> | undefined;
      run(...args: string[]): { changes: number | bigint };
      all(...args: string[]): Record<string, unknown>[];
    };
  }
}
declare module "node:fs/promises" {
  export function mkdir(path: string, options: {recursive: true}): Promise<string | undefined>;
  export function readFile(path: string): Promise<Uint8Array>;
  export function writeFile(path: string, data: Uint8Array): Promise<void>;
  export function rm(path: string, options: {force: true}): Promise<void>;
}
declare module "node:child_process" {
  export function execFileSync(file: string, args: string[], options: {
    env: Record<string, string>; input: string; encoding: "utf8";
    timeout: number; maxBuffer: number; stdio: string[];
  }): string;
}
declare module "node:buffer" {
  interface Bytes extends Uint8Array<ArrayBuffer> { toString(encoding?: string): string }
  export const Buffer: {
    from(s: string): Bytes;
    concat(data: Uint8Array[]): Bytes;
  };
}
declare module "node:net" {
  export interface Socket extends AsyncIterable<string> {
    setTimeout(ms: number, fn: () => void): void;
    setEncoding(s: string): void;
    destroy(error?: Error): void;
    write(s: string): boolean;
    end(s: string): void;
  }
  export function connect(opts: {host: string; port: number}): Socket;
}
declare module "node:tls" {
  export function connect(opts: {host: string; port: number; servername: string}): import("node:net").Socket;
}
declare module "node:http" {
  interface Incoming extends AsyncIterable<Uint8Array> {
    url?: string; method?: string; rawHeaders: string[];
  }
  interface Outgoing {
    writeHead(status: number, headers?: Record<string,string | string[]>): void;
    end(body?: Uint8Array): void;
  }
  export function createServer(fn: (req: Incoming, res: Outgoing) => void): {
    listen(port: number, host: string): void;
    close(fn: () => void): void;
  };
}
declare module "node:process" {
  const process: {
    env: Record<string, string | undefined>;
    once(signal: string, listener: () => void): void;
    exit(code: number): never;
  };
  export default process;
}
