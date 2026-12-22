import { register } from "node:module";

// Older developer installations can use the same TypeScript sources as Node 22.
if (!process.features.typescript) {
  const compiler = import.meta.resolve("typescript");
  const loader = `import ts from "${compiler}";
 import {readFile} from "node:fs/promises";
 export async function load(url,context,next){
 if(!url.endsWith(".ts"))return next(url,context)
 const source=await readFile(new URL(url),"utf8")
 return {format:"module",shortCircuit:true,source:ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText}
 }`;
  register("data:text/javascript," + encodeURIComponent(loader));
}
export class KV extends Map {
  get(k) {
    return structuredClone(super.get(k));
  }
  put(k, v) {
    this.set(k, structuredClone(v));
  }
  list({ prefix }) {
    return [...this]
      .filter(([k]) => k.startsWith(prefix))
      .map(([k]) => [k, this.get(k)]);
  }
}
