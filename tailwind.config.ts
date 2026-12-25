import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        host: {
          blue: "#1e6fd9",
          dark: "#1558b0",
          bright: "#2f8bff",
          bg: "#eef2f8",
          head: "#c9dbfa",
          row: "#f4f8ff",
          border: "#d3e0f0",
          text: "#1f2a3a",
          muted: "#64748c",
        },
        risk: {
          high: "#c92a2a",
          warn: "#d97706",
          watch: "#b58900",
          stable: "#2e8b57",
        },
      },
      fontFamily: {
        sans: [
          '"PingFang SC"',
          '"Source Han Sans SC"',
          '"Noto Sans SC"',
          '"Microsoft YaHei"',
          "system-ui",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};

export default config;
