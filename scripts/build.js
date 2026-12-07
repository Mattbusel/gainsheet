// Bundles the in-browser verifier (web/verify.js + @noble/post-quantum + @noble/curves) to public/verify.bundle.js.
import { build } from "esbuild";

const t0 = Date.now();
const r = await build({
  entryPoints: ["web/verify.js"],
  bundle: true,
  format: "esm",
  minify: true,
  target: "es2022",
  outfile: "public/verify.bundle.js",
  metafile: true,
  legalComments: "eof",
});
const bytes = Object.values(r.metafile.outputs)[0].bytes;
console.log(`public/verify.bundle.js ${bytes} bytes in ${Date.now() - t0} ms`);
