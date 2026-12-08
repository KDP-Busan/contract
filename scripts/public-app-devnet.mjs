import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(import.meta.url);
const tsxCli = require.resolve("tsx/cli");
const appDir = resolve(process.env.REUSABLE_APP_DIR ?? join(root, "..", "reusable-app"));
const appDist = join(appDir, "dist");
const rawPort = process.env.KIOSK_PORT?.trim();
const port = rawPort ? Number(rawPort) : 8787;
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`올바르지 않은 KIOSK_PORT 값입니다: ${process.env.KIOSK_PORT}`);
  process.exit(1);
}
const settlerPath = resolve(process.env.KIOSK_SETTLER_KEYPAIR ?? join(root, ".keys", "devnet-settler.json"));

if (!existsSync(settlerPath)) {
  console.error("");
  console.error("승인 서명자 키 파일(KIOSK_SETTLER_KEYPAIR)을 찾지 못했습니다.");
  console.error(`확인한 경로: ${settlerPath}`);
  console.error("");
  console.error("실제 Devnet 토큰 송금을 테스트하려면 다음 중 하나를 준비해 주세요:");
  console.error("  1) 기존 캠페인의 devnet-settler.json 키 파일을 위 경로에 두거나 KIOSK_SETTLER_KEYPAIR 로 지정");
  console.error("  2) 새 Devnet 테스트 캠페인을 만들려면 WSL/Solana CLI 환경에서 `npm run devnet:setup` 실행");
  console.error("  3) 키 없이 휴대폰 QR 스캔·화면 흐름만 먼저 보려면 reusable-app 에서 `npm run public:test` 실행");
  console.error("");
  process.exit(1);
}

if (!existsSync(appDir)) {
  console.error(`reusable-app 경로를 찾지 못했습니다: ${appDir} (REUSABLE_APP_DIR 로 지정 가능)`);
  process.exit(1);
}

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";

console.log("[1/3] 반납기 화면(display) 빌드 중...");
const buildDisplay = spawnSync(npmCmd, ["run", "display:build"], { cwd: root, stdio: "inherit", shell: process.platform === "win32" });
if (buildDisplay.status !== 0) process.exit(buildDisplay.status ?? 1);

console.log("[2/3] 방문객 앱(reusable-app, VITE_APP_MODE=devnet) 빌드 중...");
const buildApp = spawnSync(npmCmd, ["run", "build"], {
  cwd: appDir,
  env: { ...process.env, VITE_APP_MODE: "devnet" },
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (buildApp.status !== 0) process.exit(buildApp.status ?? 1);

const kioskToken = process.env.KIOSK_TOKEN?.trim() || randomBytes(16).toString("hex");
const deviceToken = process.env.DEVICE_TOKEN?.trim() || randomBytes(16).toString("hex");
const logDir = mkdtempSync(join(tmpdir(), "kiosk-tunnel-"));
const tunnelLog = join(logDir, "tunnel.log");
const tunnelPattern = /https:\/\/[a-z0-9.-]+\.lhr\.life/g;

console.log("[3/3] HTTPS 터널(localhost.run) 연결 중...");
const tunnel = spawn(
  "ssh",
  [
    "-o", "StrictHostKeyChecking=accept-new",
    "-o", "ServerAliveInterval=30",
    "-o", "ExitOnForwardFailure=yes",
    "-R", `80:127.0.0.1:${port}`,
    "nokey@localhost.run",
  ],
  { stdio: ["ignore", "pipe", "pipe"] },
);

const recordTunnel = (chunk) => {
  try {
    appendFileSync(tunnelLog, chunk);
  } catch {
    // 정리 중 무시
  }
};
tunnel.stdout.on("data", recordTunnel);
tunnel.stderr.on("data", recordTunnel);
tunnel.on("error", (error) => {
  console.error(`SSH 터널 실행에 실패했습니다 (ssh 설치 여부 확인): ${error.message}`);
  cleanup(1);
});

const waitForUrl = async () => {
  for (let i = 0; i < 40; i++) {
    if (existsSync(tunnelLog)) {
      const matches = readFileSync(tunnelLog, "utf8").match(tunnelPattern);
      if (matches && matches.length > 0) return matches[matches.length - 1];
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
};

let server = null;
let shuttingDown = false;
const cleanup = (code = 0) => {
  if (shuttingDown) return;
  shuttingDown = true;
  if (server) server.kill();
  tunnel.kill();
  try {
    rmSync(logDir, { recursive: true, force: true });
  } catch {
    // 무시
  }
  process.exit(code);
};

process.on("SIGINT", () => cleanup(0));
process.on("SIGTERM", () => cleanup(0));

const publicUrl = await waitForUrl();
if (!publicUrl) {
  console.error("HTTPS 터널 주소를 받지 못했습니다. 네트워크와 ssh 연결을 확인해 주세요.");
  cleanup(1);
}

console.log("");
console.log("=== Devnet 모바일 + 스크린 없는 보드 테스트 서버 시작 ===");
console.log(`공개 HTTPS 앱 주소:      ${publicUrl}`);
console.log(`PC 키오스크 QR 패널:     http://127.0.0.1:${port}/kiosk?panel&token=${kioskToken}`);
console.log(`PC 테스트 QR 화면:       ${publicUrl}/test-qr`);
console.log(`운영자 토큰(KIOSK_TOKEN): ${kioskToken}`);
console.log("=======================================================");
console.log("");

server = spawn(process.execPath, [tsxCli, "scripts/kiosk-sim.ts"], {
  cwd: root,
  env: {
    ...process.env,
    KIOSK_CHAIN: "devnet",
    KIOSK_PORT: String(port),
    KIOSK_TOKEN: kioskToken,
    DEVICE_TOKEN: deviceToken,
    KIOSK_SETTLER_KEYPAIR: settlerPath,
    PUBLIC_URL: publicUrl,
    TUNNEL_LOG: tunnelLog,
    APP_DIST_DIR: appDist,
    CLAIM_BASE_URL: "auto",
  },
  stdio: "inherit",
});

server.on("error", (error) => {
  console.error(`kiosk-sim 실행에 실패했습니다: ${error.message}`);
  cleanup(1);
});
server.on("exit", (code) => cleanup(code ?? 0));
tunnel.on("exit", (code) => {
  if (!shuttingDown) {
    console.error(`HTTPS 터널이 종료되었습니다 (code=${code ?? 1}).`);
    cleanup(code ?? 1);
  }
});
