/**
 * 版本口径（M8）：dashboard 版本唯一来源为 package.json version；
 * 单包组装时把同一版本写入包标记 .icu-single-package 并在
 * README-部署.txt 明示，Java jar 版本取其 MANIFEST
 * Implementation-Version（无则标未知，不编造）。
 * /api/health 与 /api/datasource 回显 dashboardVersion 供验收核对，
 * 不回显构建机路径与提交信息以外的内部细节。
 */
import pkg from "../package.json";

export const APP_VERSION: string = pkg.version;
