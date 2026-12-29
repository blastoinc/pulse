/** The most text a program may print. The default is 4 MiB. */
export interface RunOptions { maxBytes?: number }

/**
 * Run the program and make the calls it asks for. Returns what it printed,
 * without the last line break. Pass only the variables and bindings it needs.
 */
export function run(
  program: WebAssembly.Module,
  args: string[],
  env?: object,
  options?: RunOptions,
): Promise<string>

/**
 * Run the program and send each line as soon as it prints it, with every line
 * break. Use the result as the body of a Response. A failure ends the stream
 * with an error, after the text that already went out.
 */
export function stream(
  program: WebAssembly.Module,
  args: string[],
  env?: object,
  options?: RunOptions,
): ReadableStream<Uint8Array>

/** Opens a connection the way connect from cloudflare:sockets does. */
export type Connect = (
  address: { hostname: string; port: number },
  options?: { secureTransport?: 'off' | 'on' | 'starttls'; allowHalfOpen?: boolean },
) => unknown

/** Use this to open connections. A server outside Cloudflare passes connect from node.mjs. */
export declare function useConnect(connect: Connect): void
