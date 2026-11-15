// U7.1 启动器：本地静态服务 frontend/dist（零依赖，仅绑 127.0.0.1）。
// 用法：node scripts/launcher/serve.mjs [--port=5173] [--dist=frontend/dist]
// 说明：浏览器形态只能渲染壳与插件骨架（host 在非 Tauri 环境走内存回退，不触网）；
//       需要真实数据的桌面/服务器联调请用 `cargo run -p sched-client` 或 `cargo run -p sched-server -- --mode=server`。
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";

const args = process.argv.slice(2);
const portArg = args.find((a) => a.startsWith("--port="));
const distArg = args.find((a) => a.startsWith("--dist="));
const PORT = portArg ? Number(portArg.slice("--port=".length)) : Number(process.env.PORT ?? 5173);
const DIST = resolve(process.cwd(), distArg ? distArg.slice("--dist=".length) : "frontend/dist");

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".map": "application/json; charset=utf-8",
};

function send(res, status, body, type = "text/plain; charset=utf-8") {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
}

function safeJoin(root, urlPath) {
  const clean = normalize(decodeURIComponent(urlPath.split("?")[0])).replace(/^(\.\.[/\\])+/, "");
  const full = join(root, clean);
  return full.startsWith(root) ? full : null;
}

if (!existsSync(join(DIST, "index.html"))) {
  console.error(`[launcher] 未找到 ${join(DIST, "index.html")}；请先在 frontend 下执行 npm run build。`);
  process.exit(1);
}

const server = createServer((req, res) => {
  const url = req.url ?? "/";
  let file = safeJoin(DIST, url === "/" ? "/index.html" : url);
  if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
  if (!file || !existsSync(file)) {
    // SPA/hash 路由：未知路径回落 index.html。
    file = join(DIST, "index.html");
  }
  const type = MIME[extname(file)] ?? "application/octet-stream";
  send(res, 200, readFileSync(file), type);
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[launcher] http://127.0.0.1:${PORT}/  (dist=${DIST})`);
  console.log("[launcher] 浏览器形态为壳/骨架；真实数据请用 Tauri 客户端或 sched-server。");
});
