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
// 装饰素材（Hermes 官网公开图形，见 .work/design-ref/hermes-notes.md）：随包内置，离线可用
if (existsSync("src/assets")) {
  cpSync("src/assets", "dist/assets", { recursive: true });
}
// vendored pdfjs（§6.3 本地解析，原文件不出本机）：构建时拷入 dist
if (existsSync("vendor/pdfjs")) {
  mkdirSync("dist/vendor", { recursive: true });
  cpSync("vendor/pdfjs", "dist/vendor/pdfjs", { recursive: true });
}
console.log("frontend built -> dist/");