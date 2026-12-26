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

/** Runs the page script with the vendored UI kit. DOM-only kit helpers are stubbed and toasts recorded. */
export async function runPage(html, context) {
  const { runInNewContext } = await import("node:vm");
  // In order: the blocking theme snippet, the vendored kit and the page itself.
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1]);
  const { document, localStorage } = context;
  const matchMedia = () => ({ matches: false, addEventListener() {} });
  const window = { addEventListener() {}, removeEventListener() {}, ...context.window, location: context.location, matchMedia };
  delete window.BlastoUI;
  context.window = window;
  context.matchMedia = matchMedia;
  context.CustomEvent = class { constructor(type, init) { Object.assign(this, { type }, init); } };
  context.location.hostname ??= "pulse.example.org";
  document.cookie ??= "";
  document.addEventListener ??= () => {};
  document.dispatchEvent ??= () => {};
  document.querySelectorAll ??= () => [];
  document.documentElement.setAttribute ??= function (name, value) { this[name] = value; };
  document.documentElement.getAttribute ??= function (name) { return this[name] ?? null; };
  localStorage.getItem ??= function (key) { return this[key] ?? null; };
  localStorage.setItem ??= function (key, value) { this[key] = value; };
  runInNewContext(scripts[0], context);
  runInNewContext(scripts[1], context);
  context.toasts = [];
  context.BlastoUI = Object.assign(window.BlastoUI, {
    toast: (message, opts) => context.toasts.push({ message, kind: opts?.kind }),
    setFormDirty() {},
    initNavSheet() {},
  });
  return runInNewContext(scripts.at(-1), context);
}
