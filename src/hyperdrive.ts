import { remote, StorageFailure } from "./adapters/database.ts";
import { hyperdriveOptions, mysql } from "./adapters/mysql.ts";
import worker, { PulseDO as DefaultPulseDO } from "./index.ts";

// Worker entry point for Hyperdrive with MySQL. Requires the nodejs_compat flag.
export class PulseDO extends DefaultPulseDO {
  protected override async openHyperdrive() {
    if (!this.env.HYPERDRIVE)
      throw new StorageFailure("STORAGE_BACKEND=hyperdrive needs the HYPERDRIVE binding");
    return remote(mysql(hyperdriveOptions(this.env.HYPERDRIVE)));
  }
}
export default worker;
