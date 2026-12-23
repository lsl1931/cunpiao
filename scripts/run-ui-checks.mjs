#!/usr/bin/env node
/**
 * 按站点运行浏览器 UI 验收（自带合成测试数据、临时数据库、随机空闲端口）。
 *
 * 用法：
 *   node scripts/run-ui-checks.mjs                 # 默认只跑主站 lin-haoming（优先改主站、优先验主站）
 *   node scripts/run-ui-checks.mjs lin-haoming     # 主站林浩铭：查询/后台 + 价目/收款 + 等级特效
 *   node scripts/run-ui-checks.mjs cuowen          # 副站错吻：查询/后台 + 价目/收款 + 等级特效
 *   node scripts/run-ui-checks.mjs all             # 两站全部 UI 验收
 */
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = (process.argv[2] || "lin-haoming").trim().toLowerCase();

if (!["lin-haoming", "cuowen", "all"].includes(target)) {
  console.error("用法：node scripts/run-ui-checks.mjs [lin-haoming|cuowen|all]");
  process.exit(1);
}

const jobs = [];
if (target === "lin-haoming" || target === "all") {
  jobs.push({ label: "林浩铭 查询与后台 UI", script: "scripts/ui/lin-haoming.mjs", args: [] });
  jobs.push({ label: "林浩铭 价目与收款 UI", script: "scripts/ui/content-check.mjs", args: ["lin-haoming"] });
  jobs.push({ label: "林浩铭 等级特效 UI", script: "scripts/ui/effects-check.mjs", args: ["lin-haoming"] });
}
if (target === "cuowen" || target === "all") {
  jobs.push({ label: "错吻 查询与后台 UI", script: "scripts/ui/cuowen.mjs", args: [] });
  jobs.push({ label: "错吻 价目与收款 UI", script: "scripts/ui/content-check.mjs", args: ["cuowen"] });
  jobs.push({ label: "错吻 等级特效 UI", script: "scripts/ui/effects-check.mjs", args: ["cuowen"] });
}

for (const job of jobs) {
  console.log(`\n=== 开始 UI 验收：${job.label} ===`);
  const result = spawnSync(process.execPath, [join(ROOT, job.script), ...job.args], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, CUNPIAO_UI_LABEL: job.label },
  });
  if (result.status !== 0) {
    console.error(`\nUI 验收未通过：${job.label}（退出码 ${result.status}）`);
    process.exit(result.status || 1);
  }
}

console.log(`\n全部选中的 UI 验收均已通过（${target}，共 ${jobs.length} 项）。`);
