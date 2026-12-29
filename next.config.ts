import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // standalone 产物供单服务打包：生产与 Java jar 同包部署、
  // dashboard 一个对外端口（见 docs/DEPLOYMENT.md）；dashboard 单独启动仅开发/联调。
  output: "standalone",
  serverExternalPackages: ["mongodb"],
  // 全部 API 响应禁缓存：患者/状态数据不得被浏览器或中间缓存留存
  async headers() {
    return [{
      source: "/api/:path*",
      headers: [
        { key: "Cache-Control", value: "no-store" },
        { key: "X-Content-Type-Options", value: "nosniff" },
      ],
    }];
  },
};

export default nextConfig;
