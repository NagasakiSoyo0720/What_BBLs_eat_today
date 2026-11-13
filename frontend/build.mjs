import * as esbuild from "esbuild";
import { cpSync, mkdirSync } from "node:fs";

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
console.log("frontend built -> dist/");