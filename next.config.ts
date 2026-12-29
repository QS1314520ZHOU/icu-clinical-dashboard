import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // standalone 产物供单服务打包：生产与 Java jar 同包部署、
  // dashboard 一个对外端口（见 docs/DEPLOYMENT.md）；dashboard 单独启动仅开发/联调。
  output: "standalone",
  serverExternalPackages: ["mongodb"],
};

export default nextConfig;
