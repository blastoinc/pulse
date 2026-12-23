export interface Options {
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  ssl?: { rejectUnauthorized: boolean; verifyIdentity: boolean };
  allowPublicKeyRetrieval?: boolean;
  connectTimeout?: number;
  disableEval?: boolean;
}
export interface Connection {
  query(options: { sql: string; timeout: number }, values?: unknown[]): Promise<[unknown, unknown]>;
  on(event: "error", listener: () => void): void;
  end(): Promise<void>;
  destroy(): void;
}
export function createConnection(options: Options): Promise<Connection>;
