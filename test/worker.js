import { contract } from "./database_contract.js";
import { d1 } from "../src/adapters/d1.ts";
import { remote } from "../src/adapters/database.ts";
import { hyperdriveOptions, mysql } from "../src/adapters/mysql.ts";

export { PulseDO } from "../src/hyperdrive.ts";
export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/healthz") return new Response("ready");
    try {
      await contract(() => remote(d1(env.DB)));
      await contract(() => remote(mysql(hyperdriveOptions(env.HYPERDRIVE))));
      return new Response("contract passed\n");
    } catch (error) {
      return new Response(String(error?.stack ?? error) + "\n" + String(error?.cause ?? ""), { status: 500 });
    }
  },
};
