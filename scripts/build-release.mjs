#!/usr/bin/env node
/**
 * 按站点打包独立发布包（一套后端代码 + 对应站点前端 + 站点专属 compose/Dockerfile 参数）。
 *
 * 用法：
 *   node scripts/build-release.mjs lin-haoming            # 主站林浩铭发布包
 *   node scripts/build-release.mjs cuowen                 # 副站错吻发布包
 *   node scripts/build-release.mjs cuowen --seed-from <records.json>  # 额外为全新空卷准备初始记录
 *
 * 安全保证：
 * - 发布包内绝不包含 .env、storage/、backups/、art-incoming/、test-artifacts/、二进制 .sqlite3、凭据文件；
 * - 发布包只带目标站点的前端皮肤与文案，包内 docker-compose.yml 写死 SITE_ID 与 RECORD_MODE；
 * - 镜像名带站点标识（cunpiao-lin-haoming / cunpiao-cuowen），避免与另一站镜像混用；
 * - 数据卷名保持 cunpiao_data 不变，确保线上更新沿用原有数据卷、记录不丢。
 */
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { getSiteProfile, SITE_PROFILES } from "../src/site-profiles.mjs";
import { CURRENT_SCHEMA_VERSION } from "../src/db.mjs";
import { validateRecordInput } from "../src/validation.mjs";
import { writeZip } from "./lib/zip.mjs";

const ROOT_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function parseArgs(argv) {
  const result = { siteId: null, outDir: null, seedFrom: null, version: null };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out") result.outDir = argv[++i];
    else if (arg === "--seed-from") result.seedFrom = argv[++i];
    else if (arg === "--version") result.version = argv[++i];
    else if (!arg.startsWith("-") && !result.siteId) result.siteId = arg;
    else throw new Error(`未知参数：${arg}`);
  }
  return result;
}

function walkFiles(baseDir) {
  const result = [];
  const stack = [baseDir];
  while (stack.length > 0) {
    const current = stack.pop();
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile()) result.push(full);
    }
  }
  return result.sort();
}

function buildComposeYaml(profile, releaseVersion) {
  const image = `${profile.imageName}:${releaseVersion}`;
  return `services:
  cunpiao:
    build:
      context: .
      args:
        SITE_PUBLIC_DIR: public
        SITE_ID: ${profile.siteId}
    image: \${CUNPIAO_IMAGE:-${image}}
    container_name: cunpiao
    restart: unless-stopped
    env_file:
      - .env
    environment:
      NODE_ENV: production
      SITE_ID: ${profile.siteId}
      RECORD_MODE: ${profile.recordMode}
      HOST: 0.0.0.0
      PORT: "3000"
      DB_PATH: /app/storage/tickets.sqlite3
    ports:
      - "\${APP_BIND:-${profile.server.appBind}}:\${APP_PORT:-${profile.server.appPort}}:3000"
    volumes:
      - cunpiao_data:/app/storage
    logging:
      driver: json-file
      options:
        max-size: "10m"
        max-file: "3"

volumes:
  cunpiao_data:
    name: cunpiao_data
`;
}

function buildEnvExample(profile) {
  return `# ${profile.siteName}（${profile.siteId}）专用部署配置示例
# 复制为 .env 后填写。本包 compose 已写死 SITE_ID=${profile.siteId}，不能用别的站配置文件替换本包文件。
# 注意：.env 不要提交 Git，也不要发给无关的人。

# 首次空卷启动创建管理员用（至少 10 位字符）；数据库已有管理员后改这里不会重置密码。
ADMIN_USERNAME=admin
ADMIN_PASSWORD=

# 当前公网 IP 的 HTTP 过渡配置：站点主人现阶段直接通过 IP 访问后台。
# 后续启用域名 + Caddy HTTPS 后，改为 APP_BIND=127.0.0.1、APP_PORT=3000、COOKIE_SECURE=true、TRUST_PROXY=true。
APP_BIND=${profile.server.appBind}
APP_PORT=${profile.server.appPort}
COOKIE_SECURE=false
TRUST_PROXY=false
ADMIN_LOCAL_ONLY=false
SESSION_TTL_HOURS=12
`;
}

function buildPackageJson(profile, releaseVersion) {
  return `${JSON.stringify({
    name: profile.imageName,
    version: releaseVersion,
    private: true,
    description: `${profile.siteName}（统一存票平台按站点打包）`,
    type: "module",
    engines: { node: ">=24.0.0" },
    scripts: {
      start: "node src/server.mjs",
      "admin:set-password": "node scripts/set-admin.mjs",
    },
  }, null, 2)}\n`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const siteId = (args.siteId || "lin-haoming").trim().toLowerCase();
  const profile = getSiteProfile(siteId);
  const otherProfiles = Object.values(SITE_PROFILES).filter((item) => item.siteId !== siteId);
  const releaseVersion = args.version || profile.releaseVersion;
  const image = `${profile.imageName}:${releaseVersion}`;
  const outDir = args.outDir
    ? (isAbsolute(args.outDir) ? args.outDir : resolve(ROOT_DIR, args.outDir))
    : resolve(ROOT_DIR, "dist", "releases");
  mkdirSync(outDir, { recursive: true });

  let gitCommit = "unknown";
  try {
    gitCommit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: ROOT_DIR, encoding: "utf8" }).trim();
  } catch { /* 非 git 环境也能打包 */ }

  const tempRoot = mkdtempSync(join(tmpdir(), `cunpiao-release-${siteId}-`));
  const appRoot = join(tempRoot, "cunpiao");

  try {
    mkdirSync(appRoot, { recursive: true });

    // 1. 统一后端源码与运行时脚本（白名单复制，不带测试、不带素材脚本）。
    cpSync(resolve(ROOT_DIR, "src"), join(appRoot, "src"), { recursive: true });
    const runtimeScripts = [
      "backup-db.mjs",
      "verify-backup.mjs",
      "docker-backup.sh",
      "docker-restore.sh",
      "init-seed-db.mjs",
      "set-admin.mjs",
      "import-records.mjs",
    ];
    for (const script of runtimeScripts) {
      const target = join(appRoot, "scripts", script);
      mkdirSync(dirname(target), { recursive: true });
      cpSync(resolve(ROOT_DIR, "scripts", script), target);
    }

    // 2. Docker 与编排文件（站点专属参数）。
    cpSync(resolve(ROOT_DIR, "Dockerfile"), join(appRoot, "Dockerfile"));
    writeFileSync(join(appRoot, ".dockerignore"), [
      ".git", ".env", "node_modules", "storage", "backups", "dist", "test-artifacts", "*.md", "",
    ].join("\n"), "utf8");
    writeFileSync(join(appRoot, "docker-compose.yml"), buildComposeYaml(profile, releaseVersion), "utf8");
    writeFileSync(join(appRoot, ".env.example"), buildEnvExample(profile), "utf8");
    writeFileSync(join(appRoot, "package.json"), buildPackageJson(profile, releaseVersion), "utf8");

    // 3. deploy/：只保留 Caddyfile 示例，按需附带经本站规则校验过的初始记录 JSON（绝不打包 sqlite 二进制）。
    mkdirSync(join(appRoot, "deploy"), { recursive: true });
    cpSync(resolve(ROOT_DIR, "deploy/Caddyfile.example"), join(appRoot, "deploy/Caddyfile.example"));
    let seedRecordsCount = 0;
    if (args.seedFrom) {
      const seedSource = isAbsolute(args.seedFrom) ? args.seedFrom : resolve(ROOT_DIR, args.seedFrom);
      const payload = JSON.parse(readFileSync(seedSource, "utf8"));
      const list = Array.isArray(payload) ? payload : payload.records;
      if (!Array.isArray(list)) throw new Error(`--seed-from 文件缺少 records 数组：${seedSource}`);
      const validated = list.map((item, index) => {
        const checked = validateRecordInput(
          { name: item.name, number: item.number, tag: item.tag, detail: item.detail, level: item.level },
          profile.recordMode,
        );
        if (!checked.ok) {
          throw new Error(`--seed-from 第 ${index + 1} 条不符合「${profile.siteName}」字段规则：${JSON.stringify(checked.errors)}`);
        }
        return checked.value;
      });
      seedRecordsCount = validated.length;
      writeFileSync(
        join(appRoot, "deploy/seed-records.json"),
        `${JSON.stringify({ siteId, recordMode: profile.recordMode, records: validated }, null, 2)}\n`,
        "utf8",
      );
    }

    // 4. 目标站点专属前端（原样复制，确保标题属于本站、不含另一站标题）。
    const sitePublicDir = resolve(ROOT_DIR, "sites", siteId, "public");
    cpSync(sitePublicDir, join(appRoot, "public"), { recursive: true });
    const indexHtml = readFileSync(join(appRoot, "public/index.html"), "utf8");
    if (!indexHtml.includes(profile.siteName)) {
      throw new Error(`站点前端目录异常：sites/${siteId}/public/index.html 不包含站名「${profile.siteName}」。`);
    }
    for (const other of otherProfiles) {
      if (indexHtml.includes(other.siteName)) {
        throw new Error(`站点前端目录串站：${siteId} 的 index.html 中出现了「${other.siteName}」。`);
      }
    }

    // 5. sites/<id>/ 只放两个微小的配置文件（供 src/site-profiles.mjs 同步 import），不放任何 public/。
    for (const id of Object.keys(SITE_PROFILES)) {
      mkdirSync(join(appRoot, "sites", id), { recursive: true });
      cpSync(
        resolve(ROOT_DIR, "sites", id, "site.config.mjs"),
        join(appRoot, "sites", id, "site.config.mjs"),
      );
    }

    // 6. 打包前在暂存目录真实执行一次种子生成冒烟测试（模拟 Dockerfile RUN），验证种子可用。
    const smokeSeedPath = join(tempRoot, "smoke-seed.sqlite3");
    execFileSync(process.execPath, [join(appRoot, "scripts/init-seed-db.mjs"), smokeSeedPath], {
      cwd: appRoot,
      env: { ...process.env, SITE_ID: siteId, RECORD_MODE: profile.recordMode, NODE_ENV: "production" },
      stdio: "pipe",
    });
    const checkDb = new DatabaseSync(smokeSeedPath, { readOnly: true });
    const seedVersion = Number(checkDb.prepare("PRAGMA user_version").get().user_version);
    const seedSite = checkDb.prepare("SELECT value FROM site_meta WHERE key = 'site_id'").get()?.value;
    const seedAdmins = Number(checkDb.prepare("SELECT count(*) AS total FROM admins").get().total);
    checkDb.close();
    rmSync(smokeSeedPath, { force: true });
    for (const suffix of ["-wal", "-shm"]) rmSync(`${smokeSeedPath}${suffix}`, { force: true });
    if (seedVersion !== CURRENT_SCHEMA_VERSION || seedSite !== siteId || seedAdmins !== 0) {
      throw new Error(`种子冒烟校验失败：version=${seedVersion}, site=${seedSite}, admins=${seedAdmins}`);
    }

    // 7. 包内清单与防呆说明。
    const manifest = {
      siteId,
      siteName: profile.siteName,
      themeName: profile.themeName,
      recordMode: profile.recordMode,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      releaseVersion,
      image,
      publicUrl: profile.server.publicUrl,
      serverIp: profile.server.ip,
      builtAt: new Date().toISOString(),
      gitCommit,
      seedRecords: seedRecordsCount,
    };
    writeFileSync(join(appRoot, "SITE-MANIFEST.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
    const deployNote = [
      `存票小屋发布包 —— ${profile.siteName}（${profile.siteId}）`,
      `对应服务器：${profile.server.ip}（${profile.server.publicUrl}）`,
      `镜像：${image}；字段模式：${profile.recordMode}；数据库结构版本：v${CURRENT_SCHEMA_VERSION}（首次启动自动就地迁移）`,
      "",
      "【防混用红线】本包只能部署到上述服务器！切勿解压到另一主播服务器的 /opt/cunpiao/app。",
      "【数据安全】已有 Docker 卷 cunpiao_data 不会被镜像内种子覆盖；上线前仍必须先执行 bash scripts/docker-backup.sh 备份。",
      "切勿执行 docker compose down -v（会删数据卷）。",
      "",
      "部署步骤（在服务器上执行）：",
      `1. 解压本包，把 cunpiao/ 目录内的文件同步到 ${profile.server.deployDir}（保留服务器原有 .env，不要覆盖密码与端口配置）。`,
      `   建议：先上传到 /opt/cunpiao/releases/${image.replace(":", "-")} 解压，确认无误后备份，再同步到 ${profile.server.deployDir}。`,
      "2. 确认 .env 存在（新服务器可参考 .env.example 创建并填入 ADMIN_PASSWORD 与端口）。",
      "3. cd " + profile.server.deployDir + " && bash scripts/docker-backup.sh",
      "4. docker compose up -d --build && docker compose ps",
      "5. curl http://127.0.0.1:3000/healthz 并打开网页核对站名、主题与记录条数。",
      "",
    ].join("\n");
    writeFileSync(join(appRoot, "部署说明.txt"), deployNote, "utf8");

    // 8. 敏感与串站红线扫描。
    const forbidden = [];
    for (const file of walkFiles(appRoot)) {
      const rel = relative(appRoot, file).replaceAll("\\", "/");
      if (
        /(^|\/)\.env$|(^|\/)storage\/|(^|\/)backups\/|art-incoming|test-artifacts|\.sqlite3($|-)/iu.test(rel) ||
        /deployment-access|sites\/[^/]+\/public\//u.test(rel)
      ) {
        forbidden.push(rel);
      }
    }
    if (forbidden.length > 0) {
      throw new Error(`发布包包含禁止打包的文件：${forbidden.join(", ")}`);
    }

    const files = walkFiles(appRoot);
    const entries = files.map((fullPath) => {
      const rel = `cunpiao/${relative(appRoot, fullPath).replaceAll("\\", "/")}`;
      const mode = rel.endsWith(".sh") || rel.endsWith(".mjs") ? 0o100755 : 0o100644;
      return { name: rel, data: readFileSync(fullPath), mode };
    });
    const zipPath = join(outDir, `${profile.imageName}-${releaseVersion}.zip`);
    writeZip(zipPath, entries);

    const sizeMb = (statSync(zipPath).size / 1024 / 1024).toFixed(2);
    console.log(`打包完成：${zipPath}`);
    console.log(`  站点：${profile.siteName}（${siteId}）｜镜像：${image}｜文件数：${entries.length}｜大小：${sizeMb} MB`);
    console.log(`  目标服务器：${profile.server.ip}（端口 ${profile.server.appPort}）`);
    return { zipPath, manifest, entryNames: entries.map((e) => e.name) };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

// 顶层 await 支持以直接运行脚本，同时允许测试 import 调用。
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    console.error(`打包失败：${error?.message || error}`);
    process.exitCode = 1;
  }
}

export { main };
