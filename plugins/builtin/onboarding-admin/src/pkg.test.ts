import { describe, expect, it } from "vitest";
import {
  compareVersions,
  contentDigestInput,
  entryPayload,
  groupPlugins,
  kernelRangeAccepts,
  managementAvailability,
  officialNotice,
  parsePackageFilename,
  pluginStatusLabel,
  preflightPackage,
  readZipDirectory,
  rollbackNotice,
  toHex,
  toPluginRecords,
  trustStatement,
  type PreflightInput,
} from "./core/pkg";

const enc = new TextEncoder();

/** 测试夹具：手工构造最小 ZIP（local headers + central directory + EOCD）。 */
function buildZip(files: { name: string; data: Uint8Array; method: 0 | 8 }[]): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const local = new Uint8Array(30 + name.length + f.data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, f.method, true);
    lv.setUint32(18, f.data.length, true);
    lv.setUint32(22, f.data.length, true);
    lv.setUint16(26, name.length, true);
    local.set(name, 30);
    local.set(f.data, 30 + name.length);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, f.method, true);
    cv.setUint32(20, f.data.length, true);
    cv.setUint32(24, f.data.length, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((a, c) => a + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const l of locals) {
    out.set(l, at);
    at += l.length;
  }
  for (const c of centrals) {
    out.set(c, at);
    at += c.length;
  }
  out.set(eocd, at);
  return out;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  await writer.write(data);
  await writer.close();
  const buf = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buf);
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  await writer.write(data);
  await writer.close();
  const buf = await new Response(stream.readable).arrayBuffer();
  return new Uint8Array(buf);
}

const GOOD_MANIFEST = {
  kind: "plugin",
  pluginId: "compare-plus",
  name: "比对增强",
  version: "1.2.0",
  author: "alice",
  description: "增强比对视图",
  changelog: "首个版本",
  devGuideVersion: "DEV-GUIDE-3.0",
  pluginGuideVersion: "PLUGIN-GUIDE-3.0",
  minKernelVersion: "3.0.0",
  maxKernelVersion: "3.x",
  entry: "src/index.ts",
  sha256: "ab".repeat(32),
  requiresHostApi: ["data.query", "data.write"],
};

function preflightInput(over: Partial<PreflightInput> = {}): PreflightInput {
  return {
    filename: "compare-plus-1.2.0.plugin.schedpkg",
    manifest: { ...GOOD_MANIFEST },
    kernelVersion: "3.0.0",
    acceptedDevGuideVersions: ["DEV-GUIDE-3.0"],
    acceptedPluginGuideVersions: ["PLUGIN-GUIDE-3.0"],
    availableHostApi: ["data.query", "data.write", "session.current"],
    ...over,
  };
}

describe("package filename (§7.3)", () => {
  it("parses {slug}-{semver}.{kind}.schedpkg", () => {
    expect(parsePackageFilename("compare-plus-1.2.0.plugin.schedpkg")).toEqual({
      ok: true,
      value: { slug: "compare-plus", version: "1.2.0", kind: "plugin" },
    });
    expect(parsePackageFilename("kernel-3.1.0.system.schedpkg")).toEqual({
      ok: true,
      value: { slug: "kernel", version: "3.1.0", kind: "system" },
    });
  });

  it("rejects bad names", () => {
    expect(parsePackageFilename("compare.zip").ok).toBe(false);
    expect(parsePackageFilename("Compare-1.2.0.plugin.schedpkg").ok).toBe(false);
    expect(parsePackageFilename("compare-1.2.plugin.schedpkg").ok).toBe(false);
    expect(parsePackageFilename("compare-1.2.0.beta.schedpkg").ok).toBe(false);
    expect(parsePackageFilename("compare-1.2.0.plugin.schedpkg").ok).toBe(true);
  });
});

describe("minimal zip reader", () => {
  it("reads stored entries and returns their raw bytes", () => {
    const zip = buildZip([
      { name: "manifest.json", data: enc.encode('{"kind":"plugin"}'), method: 0 },
      { name: "src/index.ts", data: enc.encode("export {};"), method: 0 },
    ]);
    const dir = readZipDirectory(zip);
    expect(dir.ok).toBe(true);
    if (!dir.ok) return;
    expect(dir.value.entries.map((e) => e.name)).toEqual(["manifest.json", "src/index.ts"]);
    const payload = entryPayload(zip, dir.value.entries[0]);
    expect(payload.method).toBe(0);
    expect(new TextDecoder().decode(payload.data)).toBe('{"kind":"plugin"}');
  });

  it("returns deflated bytes that inflate back to the original", async () => {
    const original = enc.encode(JSON.stringify(GOOD_MANIFEST));
    const deflated = await deflateRaw(original);
    const zip = buildZip([{ name: "manifest.json", data: deflated, method: 8 }]);
    const dir = readZipDirectory(zip);
    expect(dir.ok).toBe(true);
    if (!dir.ok) return;
    const entry = dir.value.entries[0];
    expect(entry.method).toBe(8);
    expect(entry.uncompressedSize).toBe(deflated.length); // 夹具只记录压缩长度
    const payload = entryPayload(zip, entry);
    const back = await inflateRaw(payload.data);
    expect(new TextDecoder().decode(back)).toBe(JSON.stringify(GOOD_MANIFEST));
  });

  it("rejects bytes that are not a zip", () => {
    const dir = readZipDirectory(enc.encode("definitely not a zip file"));
    expect(dir.ok).toBe(false);
    if (!dir.ok) expect(dir.error.length).toBeGreaterThan(0);
  });
});

describe("content digest input (§7.3 sha256)", () => {
  it("sorts paths, excludes manifest.json and separates with 0x00", () => {
    const input = contentDigestInput([
      { name: "b.txt", bytes: new Uint8Array([1]) },
      { name: "manifest.json", bytes: new Uint8Array([9, 9]) },
      { name: "a.txt", bytes: new Uint8Array([2, 3]) },
    ]);
    const expected = new Uint8Array([
      ...enc.encode("a.txt"), 0, 2, 3, 0,
      ...enc.encode("b.txt"), 0, 1, 0,
    ]);
    expect(Array.from(input)).toEqual(Array.from(expected));
  });

  it("hex-encodes digests", () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe("000fff");
  });
});

describe("kernel range", () => {
  it("accepts 3.x / 3.2.x wildcards like the client loader", () => {
    expect(kernelRangeAccepts("3.0.0", "3.x", "3.0.0")).toBe(true);
    expect(kernelRangeAccepts("3.0.0", "3.x", "3.9.1")).toBe(true);
    expect(kernelRangeAccepts("3.2.0", "3.x", "3.1.0")).toBe(false);
    expect(kernelRangeAccepts("3.0.0", "3.2.x", "3.2.5")).toBe(true);
    expect(kernelRangeAccepts("3.0.0", "3.2.x", "3.3.0")).toBe(false);
    expect(kernelRangeAccepts("3.0.0", "3.1.0", "3.1.0")).toBe(true);
    expect(kernelRangeAccepts("3.0.0", "3.1.0", "3.1.1")).toBe(false);
    expect(kernelRangeAccepts("3.0.0", "3.x", "garbage")).toBe(false);
  });

  it("compares semantic versions", () => {
    expect(compareVersions("1.2.0", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("1.10.0", "1.2.0")).toBeGreaterThan(0);
    expect(compareVersions("1.2.0", "1.2.0")).toBe(0);
  });
});

describe("client-side package preflight (§6.1)", () => {
  it("accepts a well-formed plugin package", () => {
    const result = preflightPackage(preflightInput());
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.info).toMatchObject({
      slug: "compare-plus",
      version: "1.2.0",
      kind: "plugin",
      author: "alice",
      devGuideVersion: "DEV-GUIDE-3.0",
      pluginGuideVersion: "PLUGIN-GUIDE-3.0",
    });
  });

  it("rejects a bad filename before looking at the manifest", () => {
    const result = preflightPackage(preflightInput({ filename: "compare.zip" }));
    expect(result.ok).toBe(false);
    expect(result.issues[0].field).toBe("filename");
    expect(result.info).toBeNull();
  });

  it("rejects filename/manifest id, version and kind mismatches", () => {
    const cases: Array<[string, Partial<PreflightInput>]> = [
      ["compare-plus-1.2.0.plugin.schedpkg", { filename: "other-1.2.0.plugin.schedpkg" }],
      ["compare-plus-1.2.0.plugin.schedpkg", { filename: "compare-plus-1.3.0.plugin.schedpkg" }],
      ["compare-plus-1.2.0.system.schedpkg", {}],
    ];
    for (const [filename, over] of cases) {
      const result = preflightPackage(preflightInput({ filename, ...over }));
      expect(result.ok).toBe(false);
    }
  });

  it("rejects missing manifest fields", () => {
    const manifest = { ...GOOD_MANIFEST } as Record<string, unknown>;
    delete manifest.name;
    delete manifest.author;
    delete manifest.entry;
    const result = preflightPackage(preflightInput({ manifest }));
    const fields = result.issues.map((i) => i.field);
    expect(fields).toContain("name");
    expect(fields).toContain("author");
    expect(fields).toContain("entry");
  });

  it("rejects guide versions the system does not accept", () => {
    const dev = preflightPackage(preflightInput({ manifest: { ...GOOD_MANIFEST, devGuideVersion: "DEV-GUIDE-2.0" } }));
    expect(dev.ok).toBe(false);
    expect(dev.issues.map((i) => i.field)).toContain("devGuideVersion");

    const pluginGuide = preflightPackage(preflightInput({ manifest: { ...GOOD_MANIFEST, pluginGuideVersion: "PLUGIN-GUIDE-2.0" } }));
    expect(pluginGuide.ok).toBe(false);
    expect(pluginGuide.issues.map((i) => i.field)).toContain("pluginGuideVersion");
  });

  it("rejects kernel ranges outside the current kernel", () => {
    const result = preflightPackage(
      preflightInput({ manifest: { ...GOOD_MANIFEST, minKernelVersion: "4.0.0", maxKernelVersion: "4.x" } }),
    );
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.field)).toContain("kernelVersion");
  });

  it("rejects a content digest that does not match manifest.sha256", () => {
    const result = preflightPackage(preflightInput({ contentSha256: "cd".repeat(32) }));
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.field)).toContain("sha256");
    const match = preflightPackage(preflightInput({ contentSha256: "AB".repeat(32) }));
    expect(match.ok).toBe(true);
  });

  it("rejects missing hard host APIs", () => {
    const result = preflightPackage(
      preflightInput({ manifest: { ...GOOD_MANIFEST, requiresHostApi: ["algorithms.invoke"] } }),
    );
    expect(result.ok).toBe(false);
    expect(result.issues.map((i) => i.field)).toContain("requiresHostApi");
  });

  it("requires the proposal block for kind=system packages", () => {
    const systemManifest = {
      ...GOOD_MANIFEST,
      kind: "system",
      packageId: "kernel",
      pluginId: undefined,
      pluginGuideVersion: undefined,
      entry: undefined,
    };
    const missing = preflightPackage(preflightInput({ filename: "kernel-1.2.0.system.schedpkg", manifest: systemManifest }));
    expect(missing.ok).toBe(false);
    expect(missing.issues.map((i) => i.field)).toContain("proposal");

    const complete = preflightPackage(
      preflightInput({
        filename: "kernel-1.2.0.system.schedpkg",
        manifest: {
          ...systemManifest,
          proposal: { title: "内核升级", reason: "修复", migration: "none", rollback: "恢复备份" },
        },
      }),
    );
    expect(complete.issues).toEqual([]);
    expect(complete.ok).toBe(true);
    expect(complete.info?.kind).toBe("system");
  });

  it("warns (not blocks) on missing description/changelog", () => {
    const manifest = { ...GOOD_MANIFEST } as Record<string, unknown>;
    delete manifest.description;
    delete manifest.changelog;
    const result = preflightPackage(preflightInput({ manifest }));
    expect(result.ok).toBe(true);
    expect(result.warnings.map((w) => w.field)).toEqual(["description", "changelog"]);
  });
});

describe("trust statement and notices (§7.6)", () => {
  it("shows the three original clauses", () => {
    expect(trustStatement()).toEqual([
      "本系统插件与系统包在本机以完整权限运行，没有沙箱。恶意包可以读到本机一切数据。",
      "信任依据：作者用户名 + 6 人熟人网络 + 包哈希与提案绑定。不认识作者就不要装。",
      "系统包可对照服务器上的 approved 提案核验 SHA-256，一致才是官方版本。",
    ]);
  });

  it("explains official status and rollback", () => {
    expect(officialNotice(true)).toContain("官方版本");
    expect(officialNotice(false)).toContain("不是经投票的官方版本");
    expect(rollbackNotice("system")).toContain("SQLite 备份");
    expect(rollbackNotice("plugin")).toContain("切回旧版本");
  });
});

describe("plugin management view (§11.16)", () => {
  const records = toPluginRecords([
    { pluginId: "compare", version: "1.0.0", author: "alice", status: "disabled", installedAt: "2026-01-01", devGuideVersion: "DEV-GUIDE-3.0" },
    { pluginId: "compare", version: "1.10.0", author: "alice", status: "enabled", installedAt: "2026-02-01", devGuideVersion: "DEV-GUIDE-3.0" },
    { pluginId: "compare", version: "0.9.0", author: "bob", status: "uninstalled", installedAt: "2025-12-01", devGuideVersion: "DEV-GUIDE-3.0" },
    { pluginId: "discussion", version: "1.0.0", author: "carol", status: "installed", installedAt: "2026-01-05", devGuideVersion: "DEV-GUIDE-3.0" },
  ]);

  it("groups versions, sorts them and marks the single enabled version", () => {
    const groups = groupPlugins(records);
    expect(groups.map((g) => g.pluginId)).toEqual(["compare", "discussion"]);
    const compare = groups[0];
    expect(compare.enabledVersion).toBe("1.10.0");
    expect(compare.versions.map((v) => v.version)).toEqual(["1.10.0", "1.0.0", "0.9.0"]);
    expect(compare.versions.map((v) => v.canDelete)).toEqual([false, true, false]);
    expect(compare.versions[1].statusLabel).toBe("已停用");
  });

  it("labels statuses", () => {
    expect(pluginStatusLabel("enabled")).toBe("已启用");
    expect(pluginStatusLabel("installed")).toBe("已安装");
    expect(pluginStatusLabel("weird")).toBe("weird");
  });

  it("degrades when the management commands are absent", () => {
    const absent = managementAvailability(["data.query", "data.write"]);
    expect(absent.available).toBe(false);
    expect(absent.note).toContain("未提供");
    expect(managementAvailability(["data.query", "plugin.manage"]).available).toBe(true);
  });
});
