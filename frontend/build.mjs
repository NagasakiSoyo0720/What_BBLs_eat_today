import * as esbuild from "esbuild";
import { cpSync, mkdirSync, existsSync } from "node:fs";

mkdirSync("dist/assets", { recursive: true });
await esbuild.build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  outfile: "dist/assets/app.js",
  format: "iife",
  target: "es2022",
  sourcemap: true,
  logLevel: "info",
  loader: { ".css": "text" },
});
cpSync("src/index.html", "dist/index.html");
// vendored pdfjs（§6.3 本地解析，原文件不出本机）：构建时拷入 dist
if (existsSync("vendor/pdfjs")) {
  mkdirSync("dist/vendor", { recursive: true });
  cpSync("vendor/pdfjs", "dist/vendor/pdfjs", { recursive: true });
}
console.log("frontend built -> dist/");