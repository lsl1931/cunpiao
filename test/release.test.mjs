import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { extractZip, readZipEntries, readZipEntryTimes } from "./helpers/read-zip.mjs";
import { TicketStore } from "../src/db.mjs";
import { getSiteProfile } from "../src/site-profiles.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BUILD_SCRIPT = join(ROOT, "scripts/build-release.mjs");

async function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const port = srv.address().port;
      srv.close(() => resolvePort(port));
    });
  });
}

async function bootExtractedSite(appDir, siteId) {
  const port = await getFreePort();
  const env = {
    ...process.env,
    NODE_ENV: "production",
    SITE_ID: siteId,
    PORT: String(port),
    HOST: "127.0.0.1",
    DB_PATH: join(appDir, "..", "runtime-test.sqlite3"),
    ADMIN_USERNAME: "admin",
    ADMIN_PASSWORD: "release-test-password-123",
    COOKIE_SECURE: "false",
  };
  delete env.DB_PATH_OVERRIDE;
  const child = spawn(process.execPath, ["src/server.mjs"], { cwd: appDir, env, stdio: ["ignore", "pipe", "pipe"] });
  let logs = "";
  child.stdout.on("data", (chunk) => { logs += chunk.toString(); });
  child.stderr.on("data", (chunk) => { logs += chunk.toString(); });

  const origin = `http://127.0.0.1:${port}`;
  let healthy = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${origin}/healthz`);
      if (res.ok) { healthy = true; break; }
    } catch { /* 尚未监听 */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!healthy) {
    child.kill();
    throw new Error(`从发布包解压后的服务启动失败：\n${logs}`);
  }
  return { origin, logs: () => logs, close: () => new Promise((resolveClose) => {
    child.once("exit", resolveClose);
    child.kill("SIGTERM");
    setTimeout(() => { if (child.exitCode === null) child.kill("SIGKILL"); }, 3000).unref();
  }) };
}

test("按站点打包发布包：无敏感/跨站文件、CRC 完整、解压后可直接启动并执行对应字段规则", async (t) => {
  const tempRoot = mkdtempSync(join(tmpdir(), "cunpiao-release-test-"));
  t.after(() => rmSync(tempRoot, { recursive: true, force: true }));

  execFileSync(process.execPath, [BUILD_SCRIPT, "lin-haoming", "--out", join(tempRoot, "out-lin")], { cwd: ROOT, stdio: "pipe" });
  execFileSync(process.execPath, [BUILD_SCRIPT, "cuowen", "--out", join(tempRoot, "out-cw")], { cwd: ROOT, stdio: "pipe" });

  const linProfile = getSiteProfile("lin-haoming");
  const cwProfile = getSiteProfile("cuowen");
  const cases = [
    {
      siteId: "lin-haoming",
      otherSiteName: "错吻的存票小屋",
      siteName: "林浩铭的存票小屋",
      imagePart: `${linProfile.imageName}:${linProfile.releaseVersion}`,
      portDefaultPart: "${APP_PORT:-3000}",
      zipFile: join(tempRoot, "out-lin", `${linProfile.imageName}-${linProfile.releaseVersion}.zip`),
    },
    {
      siteId: "cuowen",
      otherSiteName: "林浩铭的存票小屋",
      siteName: "错吻的存票小屋",
      imagePart: `${cwProfile.imageName}:${cwProfile.releaseVersion}`,
      portDefaultPart: "${APP_PORT:-80}",
      zipFile: join(tempRoot, "out-cw", `${cwProfile.imageName}-${cwProfile.releaseVersion}.zip`),
    },
  ];

  for (const item of cases) {
    await t.test(`${item.siteId} 发布包内容与实机启动`, async (sub) => {
      const entries = readZipEntries(item.zipFile); // 读取时已对每个条目做 inflate + CRC32 校验
      assert.ok(entries.size > 300, "发布包应包含完整静态资源");

      for (const name of entries.keys()) {
        assert.ok(name.startsWith("cunpiao/"), `条目应在 cunpiao/ 根目录下：${name}`);
        assert.ok(!name.includes("\\"), `zip 路径必须使用正斜杠：${name}`);
        assert.doesNotMatch(name, /(^|\/)\.env$|(^|\/)storage\/|art-incoming|test-artifacts|\.sqlite3|deployment-access|sites\/[^/]+\/public\//u, `不允许打入发布包：${name}`);
      }

      assert.ok(entries.has("cunpiao/sites/lin-haoming/site.config.mjs"));
      assert.ok(entries.has("cunpiao/sites/cuowen/site.config.mjs"));
      assert.ok(entries.has("cunpiao/SITE-MANIFEST.json"));
      assert.ok(entries.has("cunpiao/public/admin-effects.html"));
      assert.ok(entries.has("cunpiao/public/assets/admin-effects.js"));
      assert.ok(entries.has("cunpiao/public/assets/admin-effects.css"));
      const entryTimes = readZipEntryTimes(item.zipFile);
      for (const name of ["cunpiao/docker-compose.yml", "cunpiao/src/db.mjs"]) {
        const builtTime = entryTimes.get(name);
        assert.ok(builtTime, `ZIP 应包含时间记录：${name}`);
        assert.ok(builtTime.year >= 2025, `ZIP 条目应使用真实构建年份而非 1980：${name} -> ${builtTime.year}`);
      }

      const html = entries.get("cunpiao/public/index.html").toString("utf8");
      assert.ok(html.includes(item.siteName));
      assert.ok(!html.includes(item.otherSiteName));
      assert.ok(html.includes('id="level-effect-stage"'));

      const compose = entries.get("cunpiao/docker-compose.yml").toString("utf8");
      assert.ok(compose.includes(`SITE_ID: ${item.siteId}`));
      assert.ok(compose.includes(`RECORD_MODE: ${item.siteId === "cuowen" ? "extended" : "simple"}`));
      assert.ok(compose.includes(item.imagePart));
      assert.ok(compose.includes(item.portDefaultPart));

      const extractDir = join(tempRoot, `extract-${item.siteId}`);
      extractZip(entries, extractDir);
      const appDir = join(extractDir, "cunpiao");
      const running = await bootExtractedSite(appDir, item.siteId);
      try {
        const home = await (await fetch(`${running.origin}/`)).text();
        assert.ok(home.includes(item.siteName));
        assert.ok(!home.includes(item.otherSiteName));

        // 用种子启动自动创建的初始管理员登录，并按对应模式验证新增接口。
        const login = await fetch(`${running.origin}/api/admin/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "admin", password: "release-test-password-123" }),
        });
        assert.equal(login.status, 200);
        const cookie = login.headers.get("set-cookie").split(";")[0];
        const adminHtml = await (await fetch(`${running.origin}/admin`, { headers: { Cookie: cookie } })).text();
        const csrf = adminHtml.match(/name="csrf-token"\s+content="([^"]+)"/u)?.[1];
        assert.ok(csrf, "后台 HTML 应注入 CSRF token");
        const effectsPage = await fetch(`${running.origin}/admin/effects`, { headers: { Cookie: cookie } });
        assert.equal(effectsPage.status, 200);
        const effectsHtml = await effectsPage.text();
        assert.ok(effectsHtml.includes("等级特效"));
        const effectsMeta = await (await fetch(`${running.origin}/api/admin/level-effects`, {
          headers: { Cookie: cookie },
        })).json();
        assert.equal(effectsMeta.levels.find((entry) => entry.level === 1).uploadable, false);
        assert.equal(effectsMeta.levels.find((entry) => entry.level === 2).uploadable, true);
        assert.equal(effectsMeta.levels.find((entry) => entry.level === 2).effect.available, false);

        const payload = item.siteId === "cuowen"
          ? { name: "发版测试票", number: -88, tag: "折", detail: "扣减测试", level: 2 }
          : { name: "发版测试票", number: 88, level: 2 };
        const created = await fetch(`${running.origin}/api/admin/records`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Cookie: cookie, "X-CSRF-Token": csrf },
          body: JSON.stringify(payload),
        });
        assert.equal(created.status, 201, running.logs());
        const createdJson = await created.json();
        if (item.siteId === "cuowen") {
          assert.equal(createdJson.item.number, -88);
          assert.equal(createdJson.item.tag, "折");
          assert.equal(createdJson.item.level, 2);
        } else {
          assert.equal(createdJson.item.number, 88);
          assert.equal(createdJson.item.level, 2);
          assert.deepEqual(Object.keys(createdJson.item).sort(), ["createdAt", "id", "level", "name", "number", "updatedAt"]);
        }

        // 反向验证：发布包创建的库已盖章本站 site_id，另一站配置打开必须被拒绝。
        const dbFile = join(extractDir, "runtime-test.sqlite3");
        const wrongSiteId = item.siteId === "cuowen" ? "lin-haoming" : "cuowen";
        assert.throws(
          () => new TicketStore(dbFile, { siteId: wrongSiteId }),
          /站点身份不匹配|防串库/u,
        );
      } finally {
        await running.close();
      }
    });
  }
});
