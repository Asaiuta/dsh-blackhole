#!/usr/bin/env node
// 校验 cordis.patch.yml 的 [2] preset plane 段是否仍与当前 DSH 安装的官方
// presets/standard.patch.yml 一致，并确认每个引用的包子路径仍在 exports 里。
//
// 为什么需要它：patch 带 id 且无 insert 时 config 是整体替换，本包必须逐行
// 重述官方列表。官方升级删掉一个包子路径（例如 0.2.2 的 ./list-agents），
// 重述副本里的一行过时就会让整个 preset 判 broken —— 前端模式下拉只渲染
// healthy 预设，表现是「标准模式加载失败」，而不是启动崩溃。靠肉眼对齐会在
// 下一次升级时重演，所以把它变成一条可执行的检查。
//
// 用法：
//   node scripts/check-preset-baseline.mjs            # 自动探测 app.asar
//   node scripts/check-preset-baseline.mjs --asar "F:/DSH-NEXT/DSH NEXT/resources/app.asar"
//   node scripts/check-preset-baseline.mjs --baseline path/to/standard.patch.yml
// 探测不到安装（例如 CI）时跳过并以 0 退出。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..");

// ── 允许的差异：本包存在的意义就是替换 compaction 后端 ────────────────────────
const ALLOWED_NAME_OVERRIDE = new Map([
  ["compaction/compaction-basic", new Set(["@deepseek-ai/dsh-compaction-basic", "dsh-blackhole"])],
]);
const ALLOWED_EXTRA_IN_BUNDLE = new Set([
  "compaction/blackhole-tools",
  "compaction/blackhole-http",
]);

// ── 参数 ─────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i >= 0 ? argv[i + 1] : undefined;
};
const patchPath = path.resolve(opt("patch") ?? path.join(repoRoot, "cordis.patch.yml"));
const explicitBaseline = opt("baseline");
const explicitAsar = opt("asar");

// ── asar 读取（只读，不落地） ────────────────────────────────────────────────
function readAsarIndex(asarFile) {
  const fd = fs.openSync(asarFile, "r");
  const head = Buffer.alloc(16);
  fs.readSync(fd, head, 0, 16, 0);
  const headerPickle = head.readUInt32LE(4);
  const jsonSize = head.readUInt32LE(12);
  const jb = Buffer.alloc(jsonSize);
  fs.readSync(fd, jb, 0, jsonSize, 16);
  const tree = JSON.parse(jb.toString("utf8"));
  const dataStart = 8 + headerPickle;
  return {
    close: () => fs.closeSync(fd),
    get(relPath) {
      let node = tree;
      for (const part of relPath.split("/")) {
        const next = node.files?.[part];
        if (!next) return null;
        node = next;
      }
      if (!node.size) return null;
      if (node.unpacked) {
        const unpacked = asarFile + ".unpacked";
        const disk = path.join(unpacked, relPath);
        return fs.existsSync(disk) ? fs.readFileSync(disk, "utf8") : null;
      }
      const buf = Buffer.alloc(Number(node.size));
      fs.readSync(fd, buf, 0, Number(node.size), dataStart + Number(node.offset));
      return buf.toString("utf8");
    },
  };
}

function candidateAsars() {
  const out = [];
  const push = (p) => p && fs.existsSync(p) && out.push(p);
  if (process.env.DSH_ASAR) push(process.env.DSH_ASAR);
  const bases = [
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, "Programs"),
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    "/Applications",
    "/opt",
  ].filter(Boolean);
  for (const base of bases) {
    let entries = [];
    try {
      entries = fs.readdirSync(base, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      if (!/dsh|deepseek/i.test(e.name)) continue;
      push(path.join(base, e.name, "resources", "app.asar"));
      push(path.join(base, e.name, "Contents", "Resources", "app.asar"));
    }
  }
  return out;
}

// ── 极简 YAML 条目解析（只覆盖本场景：entry list + 标量 config + block scalar） ──
function parseEntries(text) {
  const root = { indent: -1, fields: {}, children: [] };
  const stack = [root];
  let cur = null;
  let blockIndent = null;
  let skipIndent = null;
  const unquote = (v) => {
    const t = v.trim();
    if (t.length > 1 && ((t[0] === "'" && t.endsWith("'")) || (t[0] === '"' && t.endsWith('"')))) return t.slice(1, -1);
    return t;
  };

  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith("#")) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();

    if (blockIndent !== null) {
      if (indent > blockIndent) continue;
      blockIndent = null;
    }
    if (skipIndent !== null) {
      if (indent > skipIndent) continue;
      skipIndent = null;
    }
    while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();

    if (line.startsWith("- id:")) {
      const node = { indent, id: unquote(line.slice(5)), fields: {}, children: [] };
      stack[stack.length - 1].children.push(node);
      stack.push(node);
      cur = node;
      continue;
    }
    const m = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(line);
    if (!m || !cur) continue;
    const [, key, value] = m;
    if (value === "|" || value === ">") {
      blockIndent = indent;
      cur.fields[key] = "<block>";
      continue;
    }
    if (value === "" && key === "isolate") {
      skipIndent = indent;
      continue;
    }
    if (value === "" && key === "config") {
      cur.fields[key] = "<nested>";
      continue;
    }
    cur.fields[key] = unquote(value);
  }
  return root.children;
}

function findPresetRow(entries, rowId) {
  for (const e of entries) {
    if (e.id === rowId) return e;
    const hit = findPresetRow(e.children, rowId);
    if (hit) return hit;
  }
  return null;
}

function flattenPlugins(plugins, prefix = "") {
  const out = new Map();
  for (const p of plugins) {
    const key = `${prefix}${p.id ?? "?"}`;
    out.set(key, p);
    if (p.children.length) for (const [k, v] of flattenPlugins(p.children, `${key}/`)) out.set(k, v);
  }
  return out;
}

// ── exports 解析 ─────────────────────────────────────────────────────────────
function subpathAllowed(exportsField, sub) {
  if (!sub) return true; // 主入口
  if (exportsField === null || exportsField === undefined) return true; // 无 exports 字段：任意子路径可用
  if (typeof exportsField === "string") return false;
  const target = `./${sub}`;
  const keys = Object.keys(exportsField);
  const isMap = keys.some((k) => k === "." || k.startsWith("./"));
  if (!isMap) return false; // 条件对象：只有主入口
  for (const k of keys) {
    if (k === target) return true;
    const star = k.indexOf("*");
    if (star < 0) continue;
    const pre = k.slice(0, star);
    const suf = k.slice(star + 1);
    if (target.startsWith(pre) && target.endsWith(suf) && target.length >= pre.length + suf.length) return true;
  }
  return false;
}

function splitName(name) {
  const parts = name.split("/");
  if (name.startsWith("@")) return { pkg: parts.slice(0, 2).join("/"), sub: parts.slice(2).join("/") };
  return { pkg: parts[0], sub: parts.slice(1).join("/") };
}

function main() {
  const problems = [];

  let baselineText = explicitBaseline ? fs.readFileSync(path.resolve(explicitBaseline), "utf8") : null;
  let asarIndex = null;
  let asarUsed = null;

  if (!baselineText) {
    const asarFile = explicitAsar ? path.resolve(explicitAsar) : candidateAsars()[0];
    if (!asarFile) {
      console.log("skip: 未找到 app.asar（可用 --asar 或 --baseline 指定），本检查未执行");
      return 0;
    }
    asarUsed = asarFile;
    asarIndex = readAsarIndex(asarFile);
    for (const prefix of ["dsh/node_modules/", "node_modules/"]) {
      baselineText = asarIndex.get(`${prefix}@deepseek-ai/dsh-web-app/presets/standard.patch.yml`);
      if (baselineText) break;
    }
    if (!baselineText) {
      console.log(`skip: ${asarFile} 内没有官方 standard.patch.yml，无法比对`);
      return 0;
    }
  }

  const bundleText = fs.readFileSync(patchPath, "utf8");
  const presetRowId = opt("preset") ?? "preset-standard";
  const refsOnly = presetRowId !== "preset-standard";
  const officialEntries = parseEntries(baselineText);
  const bundleEntries = parseEntries(bundleText);
  if (argv.includes("--dump")) {
    console.log("official top:", officialEntries.map((e) => e.id));
    console.log("bundle top  :", bundleEntries.map((e) => e.id));
  }
  const official = findPresetRow(officialEntries, presetRowId);
  const bundle = findPresetRow(bundleEntries, presetRowId);
  if (!bundle) {
    console.error(`FAIL: ${patchPath} 里找不到 ${presetRowId} 行`);
    return 2;
  }
  if (!official) {
    if (!refsOnly) {
      console.error("FAIL: 基线文件里找不到 preset-standard 行");
      return 2;
    }
  }

  const offMap = official && !refsOnly ? flattenPlugins(official.children) : new Map();
  const bunMap = flattenPlugins(bundle.children);

  for (const [key, row] of offMap) {
    const mine = bunMap.get(key);
    if (!mine) {
      problems.push(`缺少官方行 ${key} (${row.fields.name ?? "?"})`);
      continue;
    }
    const allowed = ALLOWED_NAME_OVERRIDE.get(key);
    if (row.fields.name !== mine.fields.name && !allowed?.has(mine.fields.name)) {
      problems.push(`${key}: name 与官方不一致\n      官方 ${row.fields.name}\n      本包 ${mine.fields.name}`);
    }
    if ((row.fields.disabled ?? "") !== (mine.fields.disabled ?? "")) {
      problems.push(`${key}: disabled 与官方不一致\n      官方 ${row.fields.disabled ?? "(unset)"}\n      本包 ${mine.fields.disabled ?? "(unset)"}`);
    }
    for (const field of new Set([...Object.keys(row.fields), ...Object.keys(mine.fields)])) {
      if (field === "name" || field === "disabled" || field === "id" || field === "config") continue;
      const a = row.fields[field] ?? "(unset)";
      const b = mine.fields[field] ?? "(unset)";
      if (a !== b) problems.push(`${key}: config.${field} 与官方不一致\n      官方 ${a}\n      本包 ${b}`);
    }
  }
  for (const [key, row] of bunMap) {
    if (refsOnly) break;
    if (offMap.has(key)) continue;
    if (ALLOWED_EXTRA_IN_BUNDLE.has(key)) continue;
    problems.push(`多出官方没有的行 ${key} (${row.fields.name ?? "?"})`);
  }

  // exports 校验：每个被引用的包子路径都必须真的能被 resolve
  const names = new Set();
  for (const row of [...offMap.values(), ...bunMap.values()]) {
    const n = row.fields.name;
    if (n && !n.includes("cordis:") && !n.startsWith(".")) names.add(n);
  }
  const profileRoot = path.join(process.env.DSH_HOME ?? path.join(os.homedir(), ".dsh"), "profiles");

  for (const name of [...names].sort()) {
    const { pkg, sub } = splitName(name);
    if (pkg.startsWith("dsh-blackhole") || pkg === "dsh-blackhole") continue;
    let manifest = null;
    let from = "";
    if (asarIndex) {
      for (const prefix of ["dsh/node_modules/", "node_modules/"]) {
        manifest = asarIndex.get(`${prefix}${pkg}/package.json`);
        if (manifest) { from = `${asarUsed} (${prefix}${pkg})`; break; }
      }
    }
    if (!manifest) {
      let profiles = [];
      try {
        profiles = fs.readdirSync(profileRoot, { withFileTypes: true }).filter((e) => e.isDirectory());
      } catch {}
      for (const p of profiles) {
        const file = path.join(profileRoot, p.name, "node_modules", pkg, "package.json");
        if (fs.existsSync(file)) {
          manifest = fs.readFileSync(file, "utf8");
          from = file;
          break;
        }
      }
    }
    if (!manifest) continue; // 本地 bundle 提供，跳过
    let exportsField;
    try {
      exportsField = JSON.parse(manifest).exports ?? null;
    } catch {
      continue;
    }
    if (!subpathAllowed(exportsField, sub)) {
      problems.push(`子路径不可解析: ${name}\n      ${pkg} 的 exports 里没有 ./${sub}\n      来源 ${from}`);
    }
  }

  if (problems.length) {
    console.error(`FAIL: ${problems.length} 处与官方基线不一致`);
    for (const p of problems) console.error(`  - ${p}`);
    console.error("\n修法：按官方 standard.patch.yml 重新对齐 preset-standard 的 config.plugins（config 是整体替换，不深合并）。");
    return 1;
  }

  console.log(
    refsOnly
      ? `ok: ${presetRowId} 的 ${names.size} 个包引用全部可解析（该 preset 非 standard，未做逐行比对）`
      : `ok: preset-standard 与官方基线一致（${offMap.size} 个插件行，${names.size} 个包引用可解析）`,
  );
  if (asarUsed) console.log(`    asar: ${asarUsed}`);
  return 0;
}

process.exitCode = main();
