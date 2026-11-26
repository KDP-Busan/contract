import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

export default defineConfig({
  // Solana 라이브러리가 Node 전역을 찾는 곳을 브라우저 값으로 바꾼다
  define: {
    global: "globalThis",
    "process.env.ANCHOR_BROWSER": "true",
  },
  server: {
    port: 5173,
    strictPort: true,
    // ../sdk 를 가져다 쓰므로 상위 폴더 읽기를 허용한다
    fs: { allow: [".."] },
  },
  // index.html = 반납기 화면, link.html = 방문객 휴대폰의 지갑 연결 페이지
  build: { target: "es2022", rollupOptions: { input: { index: page("index.html"), link: page("link.html") } } },
});
