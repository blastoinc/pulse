import { contract, large } from "./database_contract.js";
import { d1 } from "../src/adapters/d1.ts";
import { remote } from "../src/adapters/database.ts";
import { hyperdrive, mysql } from "../src/adapters/mysql.ts";

export { PulseDO } from "../src/hyperdrive.ts";
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/healthz") return new Response("ready");
    try {
      await contract(() => remote(d1(env.DB)));
      // D1 keeps at most 2 MB in one value.
      await large(d1(env.DB), 100000);
      await contract(() => remote(mysql(hyperdrive(env.HYPERDRIVE))));
      await large(mysql(hyperdrive(env.HYPERDRIVE)), 100000);
      return new Response("contract passed\n");
    } catch (error) {
      return new Response(String(error?.stack ?? error) + "\n" + String(error?.cause ?? ""), { status: 500 });
    }
  },
};
