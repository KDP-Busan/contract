/**
 * Devnet 캠페인. 한 번 만들어 두고 계속 쓴다.
 *
 * - 주소는 deploy/devnet.json 에 적는다 (공개해도 되는 값만).
 * - 승인 서버 키와 기기 식별 키는 .keys/ 에 둔다 (git에 올리지 않는다).
 * - 주최사 지갑은 Solana CLI 기본 지갑(~/.config/solana/id.json)이다.
 */
import * as anchor from "@anchor-lang/core";
import { BN } from "@anchor-lang/core";
import { TOKEN_PROGRAM_ID, createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { Connection, Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import * as rv from "../../sdk/return-vault";

const ROOT = join(__dirname, "..", "..");
export const DEVNET_CONFIG_PATH = join(ROOT, "deploy", "devnet.json");
const KEYS_DIR = join(ROOT, ".keys");
const RPC_URL = process.env.DEVNET_RPC_URL ?? "https://api.devnet.solana.com";
const OPTS = { commitment: "confirmed", preflightCommitment: "confirmed" } as const;

export interface DevnetConfig {
  cluster: "devnet";
  rpcUrl: string;
  programId: string;
  authority: string;
  settler: string;
  deviceKey: string;
  mint: string;
  campaignId: string;
  campaign: string;
  vault: string;
  device: string;
  unit: string;
}

function loadKeypair(path: string): Keypair {
  return Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(path, "utf8"))));
}

function loadOrCreateKeypair(name: string): Keypair {
  const path = join(KEYS_DIR, `${name}.json`);
  if (existsSync(path)) return loadKeypair(path);
  mkdirSync(KEYS_DIR, { recursive: true });
  const keypair = Keypair.generate();
  writeFileSync(path, JSON.stringify(Array.from(keypair.secretKey)), { mode: 0o600 });
  return keypair;
}

const readConfig = (): Partial<DevnetConfig> =>
  existsSync(DEVNET_CONFIG_PATH) ? JSON.parse(readFileSync(DEVNET_CONFIG_PATH, "utf8")) : {};

function roles() {
  const connection = new Connection(RPC_URL, "confirmed");
  const authority = loadKeypair(process.env.ANCHOR_WALLET ?? join(homedir(), ".config", "solana", "id.json"));
  const settler = loadOrCreateKeypair("devnet-settler");
  const deviceKey = loadOrCreateKeypair("devnet-device").publicKey;
  const admin = rv.getProgram(new anchor.AnchorProvider(connection, new anchor.Wallet(authority), OPTS));
  const server = rv.getProgram(new anchor.AnchorProvider(connection, new anchor.Wallet(settler), OPTS));
  const reader = rv.getProgram({ connection });
  return { connection, authority, settler, deviceKey, admin, server, reader, programId: admin.programId };
}

/** 이미 만들어 둔 Devnet 캠페인에 붙는다 (시뮬레이터·화면용). */
export async function loadDevnetCampaign() {
  const config = readConfig();
  if (!config.campaign) throw new Error("deploy/devnet.json 이 없습니다. 먼저 npm run devnet:setup 을 실행하세요");
  const r = roles();
  const campaign = new PublicKey(config.campaign);
  const setIntake = (open: boolean) =>
    (open ? r.admin.methods.resumeIntake() : r.admin.methods.pauseIntake())
      .accountsStrict({ authority: r.authority.publicKey, campaign })
      .rpc();
  return {
    ...r,
    rpcUrl: RPC_URL,
    campaign,
    mint: new PublicKey(config.mint!),
    vault: new PublicKey(config.vault!),
    device: rv.devicePda(r.programId, campaign, r.deviceKey),
    setIntake,
  };
}

/** 기기 서버에 정산 권한만 준다. 배포 설정과 체인 계정이 어긋나면 접수 전에 중지한다. */
export async function loadDevnetKioskCampaign() {
  const config = readConfig();
  if (!config.campaign || !config.mint || !config.vault || !config.device || !config.deviceKey || !config.settler) {
    throw new Error("Devnet 캠페인 배포 설정이 필요합니다");
  }
  const connection = new Connection(RPC_URL, "confirmed");
  const settlerPath = process.env.KIOSK_SETTLER_KEYPAIR ?? join(KEYS_DIR, "devnet-settler.json");
  if (!existsSync(settlerPath)) throw new Error("등록된 승인 서명자의 파일 경로를 KIOSK_SETTLER_KEYPAIR에 지정해 주세요");
  const settler = loadKeypair(settlerPath);
  const campaign = new PublicKey(config.campaign);
  const deviceKey = new PublicKey(config.deviceKey);
  const mint = new PublicKey(config.mint);
  const vault = new PublicKey(config.vault);
  const server = rv.getProgram(new anchor.AnchorProvider(connection, new anchor.Wallet(settler), OPTS));
  const reader = rv.getProgram({ connection });
  const programId = server.programId;
  const device = rv.devicePda(programId, campaign, deviceKey);
  const [campaignAccount, deviceAccount] = await Promise.all([
    reader.account.campaign.fetch(campaign), reader.account.device.fetch(device),
  ]);
  if (config.programId !== programId.toBase58() || config.device !== device.toBase58() ||
      config.settler !== settler.publicKey.toBase58() || !campaignAccount.settler.equals(settler.publicKey) ||
      !campaignAccount.mint.equals(mint) || !campaignAccount.vault.equals(vault) ||
      !deviceAccount.campaign.equals(campaign) || !deviceAccount.deviceKey.equals(deviceKey)) {
    throw new Error("등록된 Devnet 프로그램, 기기 또는 승인 서명자가 설정과 일치하지 않습니다");
  }
  const setIntake = (open: boolean) => {
    const adminPath = process.env.KIOSK_ADMIN_KEYPAIR;
    if (!adminPath) throw new Error("접수 변경은 캠페인 관리자 권한이 필요합니다");
    const authority = loadKeypair(adminPath);
    if (!campaignAccount.authority.equals(authority.publicKey)) throw new Error("캠페인 관리자 주소가 다릅니다");
    const admin = rv.getProgram(new anchor.AnchorProvider(connection, new anchor.Wallet(authority), OPTS));
    return (open ? admin.methods.resumeIntake() : admin.methods.pauseIntake())
      .accountsStrict({ authority: authority.publicKey, campaign }).rpc();
  };
  return { connection, settler, campaign, deviceKey, device, mint, vault, programId, server, reader, rpcUrl: RPC_URL, setIntake };
}

/**
 * Devnet에 토큰·캠페인·볼트·반납기를 만들고 예산을 넣는다.
 * 이미 있는 것은 건너뛰므로 여러 번 실행해도 된다.
 */
export async function setupDevnetCampaign(
  options: { rates: bigint[]; budget: bigint; deviceLimit: bigint; graceSecs: number },
  log: (text: string) => void,
) {
  const r = roles();
  const { connection, authority, settler, deviceKey, admin, programId } = r;
  const config = readConfig();

  const program = await connection.getAccountInfo(programId);
  if (!program?.executable) throw new Error(`프로그램 ${programId.toBase58()} 이 Devnet에 없습니다. 먼저 npm run devnet:deploy`);
  log(`프로그램 ${programId.toBase58()} 확인`);
  log(`주최사 ${authority.publicKey.toBase58()}  잔액 ${(await connection.getBalance(authority.publicKey)) / LAMPORTS_PER_SOL} SOL`);

  // 1) 보상 토큰 (소수 0자리 테스트 토큰)
  let mint: PublicKey;
  if (config.mint) {
    mint = new PublicKey(config.mint);
    log(`토큰 ${mint.toBase58()} (기존)`);
  } else {
    mint = await createMint(connection, authority, authority.publicKey, null, 0);
    log(`토큰 ${mint.toBase58()} 발행`);
  }
  const save = (extra: Partial<DevnetConfig>) => {
    Object.assign(config, extra);
    mkdirSync(dirname(DEVNET_CONFIG_PATH), { recursive: true });
    writeFileSync(DEVNET_CONFIG_PATH, `${JSON.stringify(config, null, 2)}\n`);
  };
  save({ cluster: "devnet", rpcUrl: RPC_URL, programId: programId.toBase58(), mint: mint.toBase58(), unit: "토큰" });

  // 2) 캠페인과 볼트
  const campaignId = new BN(config.campaignId ?? Date.now().toString());
  const campaign = rv.campaignPda(programId, authority.publicKey, campaignId);
  const vault = rv.vaultPda(programId, campaign);
  const device = rv.devicePda(programId, campaign, deviceKey);
  save({
    authority: authority.publicKey.toBase58(),
    settler: settler.publicKey.toBase58(),
    deviceKey: deviceKey.toBase58(),
    campaignId: campaignId.toString(),
    campaign: campaign.toBase58(),
    vault: vault.toBase58(),
    device: device.toBase58(),
  });
  if (await connection.getAccountInfo(campaign)) {
    log(`캠페인 ${campaign.toBase58()} (기존)`);
  } else {
    const sig = await admin.methods
      .initializeCampaign(campaignId, settler.publicKey, options.rates.map((x) => new BN(x.toString())), new BN(options.graceSecs))
      .accountsStrict({
        authority: authority.publicKey,
        mint,
        campaign,
        vault,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    log(`캠페인 ${campaign.toBase58()} 생성  tx ${sig}`);
  }

  // 3) 볼트에 예산 예치 (모자란 만큼만)
  const balance = BigInt((await connection.getTokenAccountBalance(vault)).value.amount);
  if (balance >= options.budget) {
    log(`볼트 ${vault.toBase58()} 잔액 ${balance} (충분)`);
  } else {
    const amount = options.budget - balance;
    const sponsorAta = (await getOrCreateAssociatedTokenAccount(connection, authority, mint, authority.publicKey)).address;
    await mintTo(connection, authority, mint, sponsorAta, authority, amount);
    const sig = await admin.methods
      .deposit(new BN(amount.toString()))
      .accountsStrict({
        depositor: authority.publicKey,
        campaign,
        mint,
        vault,
        depositorTokenAccount: sponsorAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    log(`볼트 ${vault.toBase58()} 에 ${amount} 예치  tx ${sig}`);
  }

  // 4) 반납기 등록
  if (await connection.getAccountInfo(device)) {
    log(`반납기 ${deviceKey.toBase58()} (기존)`);
  } else {
    const sig = await admin.methods
      .registerDevice(deviceKey, new BN(options.deviceLimit.toString()))
      .accountsStrict({ authority: authority.publicKey, campaign, device, systemProgram: SystemProgram.programId })
      .rpc();
    log(`반납기 ${deviceKey.toBase58()} 등록 (한도 ${options.deviceLimit})  tx ${sig}`);
  }

  // 5) 승인 서버 지갑에 수수료·계정 생성 비용용 SOL
  const settlerSol = await connection.getBalance(settler.publicKey);
  if (settlerSol < 0.1 * LAMPORTS_PER_SOL) {
    const transfer = SystemProgram.transfer({
      fromPubkey: authority.publicKey,
      toPubkey: settler.publicKey,
      lamports: 0.3 * LAMPORTS_PER_SOL,
    });
    const sig = await admin.provider.sendAndConfirm!(new Transaction().add(transfer));
    log(`승인 서버 ${settler.publicKey.toBase58()} 에 0.3 SOL 전송  tx ${sig}`);
  } else {
    log(`승인 서버 ${settler.publicKey.toBase58()} 잔액 ${settlerSol / LAMPORTS_PER_SOL} SOL`);
  }

  return { ...r, campaign, vault, mint, device, config: config as DevnetConfig };
}
