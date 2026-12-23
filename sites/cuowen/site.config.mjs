/**
 * 副站（错吻）站点档案配置。
 * 只放非敏感的站点标识、字段规则、镜像与服务器连接占位信息。
 * 管理员密码等凭据一律不写入本文件或任何入库文件。
 *
 * 注意：server 字段为公开仓库的示例占位（YOUR_SERVER_IP / YOUR_SSH_USER）。
 * 实际部署时请替换为你自己的服务器信息，且不要把真实运维细节提交回公开仓库。
 */
export default {
  siteId: "cuowen",
  role: "secondary",
  roleLabel: "副站",
  siteName: "错吻的存票小屋",
  themeName: "黑×紫×红夜蝶",
  recordMode: "extended",
  recordModeLabel: "标签附注模式：姓名 + 可空可负整数数字 + 标签(≤12字) + 附注(≤160字)，无数字时附注必填",

  releaseVersion: "2.2.1",
  imageName: "cunpiao-cuowen",
  localPort: 3102,
  prodPort: 3000,

  server: {
    ip: "YOUR_SERVER_IP",
    sshUser: "YOUR_SSH_USER",
    publicUrl: "http://YOUR_SERVER_IP/",
    adminUrl: "http://YOUR_SERVER_IP/admin",
    contentUrl: "http://YOUR_SERVER_IP/admin/content",
    appBind: "0.0.0.0",
    appPort: 80,
    deployDir: "/opt/cunpiao/app",
    volumeName: "cunpiao_data",
    containerName: "cunpiao",
    legacyOnlineImage: "",
  },

  contentUiExpect: {
    screenshotPrefix: "cw",
    titlePattern: "错吻的存票小屋",
    adminBrandPattern: "错吻",
    forbiddenBrandPattern: "林浩铭|小八",
    priceDialogTitle: "夜蝶价目表",
    paymentNoticePattern: "错吻不会自动确认到账",
  },
};
