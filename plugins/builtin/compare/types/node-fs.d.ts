// 仅测试用：为 node:fs 提供最小类型声明（插件 tsconfig 不引入 Node 类型包）。
// 运行时由 vitest（Node 环境）解析真实模块；这里只满足 tsc。
declare module "node:fs" {
  export function readFileSync(path: string | URL, encoding: "utf8"): string;
  export function readdirSync(path: string | URL): string[];
}
