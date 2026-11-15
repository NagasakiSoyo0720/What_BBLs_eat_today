// U7.2-light：零依赖浏览器冒烟（CDP + 系统 Edge/Chrome，不下载浏览器）。
// 用法：node scripts/checks/browser-smoke.mjs --url=http://127.0.0.1:5173/ [--port=9333]
// 断言：页面标题包含「WBET」、h1 非空、运行时无未捕获异常。
// 退出码：0 通过；1 失败（打印原因）。
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const argOf = (name, fallback) => {
  const hit = args.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.slice(name.length + 3) : fallback;
};
const URL_ARG = argOf("url", "http://127.0.0.1:5173/");
const PORT = Number(argOf("port", "9333"));

const CANDIDATES = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
];
const browser = CANDIDATES.find((p) => existsSync(p));
if (!browser) {
  console.error("[smoke] 未找到 Edge/Chrome；请安装或传入可用浏览器路径");
  process.exit(1);
}

const profile = mkdtempSync(path.join(tmpdir(), "sched-cdp-"));
const child = spawn(
  browser,
  [
    "--headless=new",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${profile}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-gpu",
    URL_ARG,
  ],
  { stdio: "ignore" },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function targets() {
  const res = await fetch(`http://127.0.0.1:${PORT}/json/list`).catch(() => null);
  if (!res || !res.ok) return [];
  return res.json();
}

async function waitForPage() {
  for (let i = 0; i < 50; i += 1) {
    const list = await targets();
    const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (page) return page;
    await sleep(200);
  }
  return null;
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let seq = 0;
  const pending = new Map();
  const exceptions = [];
  const ready = new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  ws.addEventListener("message", (event) => {
    let msg;
    try {
      msg = JSON.parse(event.data);
    } catch {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      pending.get(msg.id)(msg);
      pending.delete(msg.id);
    }
    if (msg.method === "Runtime.exceptionThrown") {
      exceptions.push(msg.params?.exceptionDetails?.text ?? "exception");
    }
  });
  const send = (method, params = {}) =>
    new Promise((resolve) => {
      const id = ++seq;
      pending.set(id, resolve);
      ws.send(JSON.stringify({ id, method, params }));
    });
  return { ready, send, exceptions, close: () => ws.close() };
}

function cleanup() {
  try {
    child.kill();
  } catch {
    // ignore
  }
  try {
    rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // 浏览器进程可能仍持有临时 profile；不影响冒烟结论。
  }
}

try {
  const page = await waitForPage();
  if (!page) throw new Error("等待 CDP 页面目标超时");
  const cdp = connect(page.webSocketDebuggerUrl);
  await cdp.ready;
  await cdp.send("Runtime.enable");
  await cdp.send("Page.enable");
  await sleep(1500); // 等首屏渲染与脚本执行
  const evaluated = await cdp.send("Runtime.evaluate", {
    expression: `JSON.stringify({
      title: document.title,
      h1: (document.querySelector("h1") || {}).textContent || "",
      navCount: document.querySelectorAll("nav a, nav button").length,
      bodyLen: (document.body.innerText || "").length
    })`,
    returnByValue: true,
  });
  const value = JSON.parse(evaluated.result?.result?.value ?? "{}");
  cdp.close();

  const passed =
    String(value.title).includes("WBET") &&
    String(value.h1).trim().length > 0 &&
    Number(value.bodyLen) > 0 &&
    cdp.exceptions.length === 0;

  console.log(
    JSON.stringify(
      { passed, browser: path.basename(browser), url: URL_ARG, ...value, exceptions: cdp.exceptions },
      null,
      2,
    ),
  );
  cleanup();
  process.exit(passed ? 0 : 1);
} catch (error) {
  console.error(`[smoke] ${error instanceof Error ? error.message : String(error)}`);
  cleanup();
  process.exit(1);
}
