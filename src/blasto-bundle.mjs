// esbuild embeds this binary in the single Node bundle.
import bytes from "../generated/blasto/program.wasm";
export default new WebAssembly.Module(bytes);
