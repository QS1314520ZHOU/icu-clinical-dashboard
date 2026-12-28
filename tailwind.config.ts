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
          muted: "#5b6b80",
        },
        risk: {
          high: "#c92a2a",
          warn: "#b45309",
          watch: "#8a6d00",
          stable: "#1e7a46",
        },
      },
      fontFamily: {
        sans: [
          '"Microsoft YaHei"',
          '"PingFang SC"',
          '"Noto Sans SC"',
          "system-ui",
          "sans-serif",
        ],
      },
    },
  },
  plugins: [],
};

export default config;
