import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // 插件 pure core 单测不依赖宿主环境（§8.7）；node 环境即可
    include: ["src/**/*.test.ts", "../plugins/builtin/*/src/**/*.test.ts"],
    environment: "node",
  },
});