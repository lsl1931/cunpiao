/**
 * 主站（林浩铭）站点档案配置。
 * 只放非敏感的站点标识、字段规则、镜像与服务器连接占位信息。
 * 管理员密码等凭据一律不写入本文件或任何入库文件。
 *
 * 注意：server 字段为公开仓库的示例占位（YOUR_SERVER_IP / YOUR_SSH_USER）。
 * 实际部署时请替换为你自己的服务器信息，且不要把真实运维细节提交回公开仓库。
 */
export default {
  siteId: "lin-haoming",
  role: "primary",
  roleLabel: "主站（默认优先开发、优先验证）",
  siteName: "林浩铭的存票小屋",
  themeName: "小八星夜",
  recordMode: "simple",
  recordModeLabel: "纯数字模式：姓名 + 非负整数（必填，不支持负数和空数字；不展示标签/附注）",

  releaseVersion: "1.2.1",
  imageName: "cunpiao-lin-haoming",
  localPort: 3101,
  prodPort: 3000,

  server: {
    ip: "YOUR_SERVER_IP",
    sshUser: "YOUR_SSH_USER",
    publicUrl: "http://YOUR_SERVER_IP:3000/",
    adminUrl: "http://YOUR_SERVER_IP:3000/admin",
    contentUrl: "http://YOUR_SERVER_IP:3000/admin/content",
    appBind: "0.0.0.0",
    appPort: 3000,
    deployDir: "/opt/cunpiao/app",
    volumeName: "cunpiao_data",
    containerName: "cunpiao",
    legacyOnlineImage: "",
  },

  contentUiExpect: {
    screenshotPrefix: "lm",
    titlePattern: "林浩铭的存票小屋",
    adminBrandPattern: "林浩铭",
    forbiddenBrandPattern: "错吻|夜蝶",
    priceDialogTitle: "小八价目表",
    paymentNoticePattern: "小八不会自动确认到账",
  },
};
