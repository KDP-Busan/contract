/**
 * 시연용 준비: 로컬 체인에 테스트 토큰, 캠페인, 볼트, 반납기를 만든다.
 * scripts/demo.ts 와 scripts/kiosk-sim.ts 가 같이 쓴다.
 */
import * as anchor from "@anchor-lang/core";
import { BN } from "@anchor-lang/core";
import { TOKEN_PROGRAM_ID, createMint, getOrCreateAssociatedTokenAccount, mintTo } from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, SystemProgram } from "@solana/web3.js";
import { homedir } from "node:os";
import { join } from "node:path";

import * as rv from "../../sdk/return-vault";

export const CUP_RATE = 100n;
export const BOWL_RATE = 150n;

export async function setupLocalCampaign(options: { budget: number; deviceLimit: number; graceSecs?: number }) {
  process.env.ANCHOR_PROVIDER_URL ??= "http://127.0.0.1:8899";
  process.env.ANCHOR_WALLET ??= join(homedir(), ".config", "solana", "id.json");
  const rpcUrl = process.env.ANCHOR_PROVIDER_URL;

  const opts = { commitment: "confirmed", preflightCommitment: "confirmed" } as const;
  const env = anchor.AnchorProvider.env();
  const connection = env.connection;

  // 역할별 지갑
  const authority = (env.wallet as anchor.Wallet).payer; // 주최사·후원사
  const settler = Keypair.generate(); // 승인 서버
  const deviceKey = Keypair.generate().publicKey; // 반납기 식별 키 (출금 권한 없음)

  const admin = rv.getProgram(new anchor.AnchorProvider(connection, env.wallet, opts));
  const server = rv.getProgram(new anchor.AnchorProvider(connection, new anchor.Wallet(settler), opts));
  const reader = rv.getProgram({ connection }); // 기기 화면·방문객 앱 (읽기 전용, 키 없음)
  const programId = admin.programId;

  const airdrop = await connection.requestAirdrop(settler.publicKey, 5 * LAMPORTS_PER_SOL);
  await connection.confirmTransaction(airdrop, "confirmed");
  const mint = await createMint(connection, authority, authority.publicKey, null, 0);
  const sponsorAta = (await getOrCreateAssociatedTokenAccount(connection, authority, mint, authority.publicKey))
    .address;
  await mintTo(connection, authority, mint, sponsorAta, authority, 1_000_000);

  const campaignId = new BN(Date.now());
  const campaign = rv.campaignPda(programId, authority.publicKey, campaignId);
  const vault = rv.vaultPda(programId, campaign);
  const device = rv.devicePda(programId, campaign, deviceKey);
  const rates = [CUP_RATE, BOWL_RATE, 0n, 0n, 0n, 0n, 0n, 0n].map((r) => new BN(r.toString()));

  await admin.methods
    .initializeCampaign(campaignId, settler.publicKey, rates, new BN(options.graceSecs ?? 60))
    .accountsStrict({
      authority: authority.publicKey,
      mint,
      campaign,
      vault,
      tokenProgram: TOKEN_PROGRAM_ID,
      systemProgram: SystemProgram.programId,
    })
    .rpc();
  await admin.methods
    .deposit(new BN(options.budget))
    .accountsStrict({
      depositor: authority.publicKey,
      campaign,
      mint,
      vault,
      depositorTokenAccount: sponsorAta,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();
  await admin.methods
    .registerDevice(deviceKey, new BN(options.deviceLimit))
    .accountsStrict({
      authority: authority.publicKey,
      campaign,
      device,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  /** 주최사: 신규 접수 중지/재개. */
  const setIntake = (open: boolean) =>
    (open ? admin.methods.resumeIntake() : admin.methods.pauseIntake())
      .accountsStrict({ authority: authority.publicKey, campaign })
      .rpc();

  return {
    rpcUrl,
    connection,
    programId,
    authority,
    settler,
    deviceKey,
    mint,
    campaign,
    vault,
    device,
    admin,
    server,
    reader,
    setIntake,
  };
}

export type LocalCampaign = Awaited<ReturnType<typeof setupLocalCampaign>>;
