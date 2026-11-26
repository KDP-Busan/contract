/**
 * return_vault 프로그램 클라이언트.
 *
 * - 승인 서버: settleReturns / fetchSettledMap (정산과 재시도)
 * - 기기 화면: fetchCampaignView + quoteReturns (지급 전 안내), onReturnsSettled (지급 완료 표시)
 * - 방문객 앱: fetchReceiptsByRecipient, onReturnsSettled
 */
import { BN, Program, type IdlAccounts, type IdlEvents, type Provider } from "@anchor-lang/core";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import {
  ComputeBudgetProgram,
  PublicKey,
  SystemProgram,
  Transaction,
  type TransactionInstruction,
} from "@solana/web3.js";
import { sha256 } from "@noble/hashes/sha256";

import idl from "./idl/return_vault.json";
import type { ReturnVault } from "./idl/return_vault";

export type { ReturnVault };
export type CampaignAccount = IdlAccounts<ReturnVault>["campaign"];
export type DeviceAccount = IdlAccounts<ReturnVault>["device"];
export type ReceiptAccount = IdlAccounts<ReturnVault>["receipt"];
export type ReturnsSettledEvent = IdlEvents<ReturnVault>["returnsSettled"];

/** 품목 번호. 프로그램의 ITEM_CUP / ITEM_BOWL과 같다. */
export const ItemType = { Cup: 0, Bowl: 1 } as const;
export const ITEM_LABELS: Record<number, string> = { 0: "컵", 1: "그릇" };
export const MAX_ITEM_TYPES = 8;
/** 한 트랜잭션에 넣는 반납 건수. 프로그램 상한(8)보다 작게 잡아 트랜잭션 크기 여유를 둔다. */
export const SETTLE_CHUNK_SIZE = 6;

export type CampaignStatus = "active" | "intakePaused" | "closed";

export interface ReturnItemInput {
  /** 서버가 바닥 개방 전에 만든 반납 ID (UUID 등 임의 문자열). */
  returnId: string;
  itemType: number;
  /** 증빙 해시 32바이트. 없으면 0으로 채운다. */
  evidenceHash?: Uint8Array;
}

export function getProgram(provider: Provider): Program<ReturnVault> {
  return new Program<ReturnVault>(idl as ReturnVault, provider);
}

// ---------------------------------------------------------------------------
// 주소 계산
// ---------------------------------------------------------------------------

const u64le = (n: bigint | number | BN) => new BN(n.toString()).toArrayLike(Buffer, "le", 8);

export function campaignPda(programId: PublicKey, authority: PublicKey, campaignId: bigint | number | BN) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("campaign"), authority.toBuffer(), u64le(campaignId)],
    programId,
  )[0];
}

export function vaultPda(programId: PublicKey, campaign: PublicKey) {
  return PublicKey.findProgramAddressSync([Buffer.from("vault"), campaign.toBuffer()], programId)[0];
}

export function devicePda(programId: PublicKey, campaign: PublicKey, deviceKey: PublicKey) {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("device"), campaign.toBuffer(), deviceKey.toBuffer()],
    programId,
  )[0];
}

/** 문자열 반납 ID를 온체인용 32바이트로 바꾼다 (SHA-256). */
export function returnIdBytes(returnId: string): Uint8Array {
  return sha256(new TextEncoder().encode(returnId));
}

const toHex = (bytes: Iterable<number>) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

/** 반납 ID의 온체인 값(16진수). 지급 완료 이벤트의 returnIdHashes와 비교할 때 쓴다. */
export function returnIdHex(returnId: string): string {
  return toHex(returnIdBytes(returnId));
}

export function receiptPda(programId: PublicKey, device: PublicKey, returnId: string | Uint8Array) {
  const id = typeof returnId === "string" ? returnIdBytes(returnId) : returnId;
  return PublicKey.findProgramAddressSync(
    [Buffer.from("receipt"), device.toBuffer(), Buffer.from(id)],
    programId,
  )[0];
}

// ---------------------------------------------------------------------------
// 금액 계산 (기기 화면·앱 공용)
// ---------------------------------------------------------------------------

export interface QuoteLine {
  itemType: number;
  label: string;
  count: number;
  unitAmount: bigint;
  subtotal: bigint;
}

export interface Quote {
  lines: QuoteLine[];
  total: bigint;
}

/**
 * 품목별 개수 × 단가. 프로그램이 지급액을 계산하는 방식과 같다.
 * 예: 컵 2개, 그릇 1개 → lines = [컵 2×100, 그릇 1×150], total = 350
 */
export function quoteReturns(rates: bigint[], itemTypes: number[]): Quote {
  const counts = new Map<number, number>();
  for (const t of itemTypes) {
    if (t < 0 || t >= MAX_ITEM_TYPES || !rates[t] || rates[t] === 0n) {
      throw new Error(`지원하지 않는 품목 번호: ${t}`);
    }
    counts.set(t, (counts.get(t) ?? 0) + 1);
  }
  const lines = [...counts.entries()]
    .sort(([a], [b]) => a - b)
    .map(([itemType, count]) => ({
      itemType,
      label: ITEM_LABELS[itemType] ?? `품목 ${itemType}`,
      count,
      unitAmount: rates[itemType],
      subtotal: rates[itemType] * BigInt(count),
    }));
  return { lines, total: lines.reduce((sum, l) => sum + l.subtotal, 0n) };
}

// ---------------------------------------------------------------------------
// 조회
// ---------------------------------------------------------------------------

export interface CampaignView {
  address: PublicKey;
  status: CampaignStatus;
  mint: PublicKey;
  vault: PublicKey;
  settler: PublicKey;
  /** 품목 번호별 1개당 보상액. */
  rates: bigint[];
  /** 지금 볼트에 남은 예산. */
  vaultBalance: bigint;
  totalDeposited: bigint;
  totalPaid: bigint;
  returnsByType: bigint[];
}

export function statusOf(campaign: CampaignAccount): CampaignStatus {
  return Object.keys(campaign.status)[0] as CampaignStatus;
}

export async function fetchCampaignView(
  program: Program<ReturnVault>,
  campaign: PublicKey,
): Promise<CampaignView> {
  const account = await program.account.campaign.fetch(campaign);
  const balance = await program.provider.connection.getTokenAccountBalance(account.vault);
  return {
    address: campaign,
    status: statusOf(account),
    mint: account.mint,
    vault: account.vault,
    settler: account.settler,
    rates: account.rates.map((r) => BigInt(r.toString())),
    vaultBalance: BigInt(balance.value.amount),
    totalDeposited: BigInt(account.totalDeposited.toString()),
    totalPaid: BigInt(account.totalPaid.toString()),
    returnsByType: account.returnsByType.map((r) => BigInt(r.toString())),
  };
}

/**
 * 반납 ID별 지급 여부. 응답이 늦거나 끊긴 뒤 재시도하기 전에 호출한다.
 * Receipt가 있으면 이미 지급된 건이다.
 */
export async function fetchSettledMap(
  program: Program<ReturnVault>,
  campaign: PublicKey,
  deviceKey: PublicKey,
  returnIds: string[],
): Promise<Map<string, ReceiptAccount | null>> {
  const device = devicePda(program.programId, campaign, deviceKey);
  const addresses = returnIds.map((id) => receiptPda(program.programId, device, id));
  const receipts = await program.account.receipt.fetchMultiple(addresses);
  return new Map(returnIds.map((id, i) => [id, receipts[i] ?? null]));
}

/** 한 지갑이 받은 지급 기록 전체 (방문객 앱의 반납·보상 내역). 최신순. */
export async function fetchReceiptsByRecipient(
  program: Program<ReturnVault>,
  recipient: PublicKey,
  campaign?: PublicKey,
) {
  const filters = [{ memcmp: { offset: 72, bytes: recipient.toBase58() } }];
  if (campaign) filters.push({ memcmp: { offset: 8, bytes: campaign.toBase58() } });
  const rows = await program.account.receipt.all(filters);
  return rows
    .map(({ publicKey, account }) => ({
      address: publicKey,
      campaign: account.campaign,
      device: account.device,
      itemType: account.itemType,
      label: ITEM_LABELS[account.itemType] ?? `품목 ${account.itemType}`,
      amount: BigInt(account.amount.toString()),
      settledAt: new Date(account.settledAt.toNumber() * 1000),
    }))
    .sort((a, b) => b.settledAt.getTime() - a.settledAt.getTime());
}

// ---------------------------------------------------------------------------
// 정산 (승인 서버)
// ---------------------------------------------------------------------------

export interface SettleParams {
  campaign: PublicKey;
  deviceKey: PublicKey;
  recipient: PublicKey;
  items: ReturnItemInput[];
  /** 토큰 프로그램 (기본 SPL Token, Token-2022면 지정). */
  tokenProgram: PublicKey;
}

/**
 * 정산 트랜잭션에 들어갈 명령들을 만든다.
 * [연산 한도 설정, 수령자 토큰 계정 생성(이미 있으면 통과), settle_returns]
 */
export async function buildSettleInstructions(
  program: Program<ReturnVault>,
  params: SettleParams,
): Promise<{ instructions: TransactionInstruction[]; quote: Quote }> {
  const { campaign, deviceKey, recipient, items, tokenProgram } = params;
  if (items.length === 0 || items.length > SETTLE_CHUNK_SIZE) {
    throw new Error(`한 번에 1~${SETTLE_CHUNK_SIZE}건만 정산할 수 있습니다 (요청 ${items.length}건)`);
  }
  const settler = program.provider.publicKey;
  if (!settler) throw new Error("provider에 승인 서버 지갑이 없습니다");

  const account = await program.account.campaign.fetch(campaign);
  const rates = account.rates.map((r) => BigInt(r.toString()));
  const quote = quoteReturns(rates, items.map((i) => i.itemType));

  const device = devicePda(program.programId, campaign, deviceKey);
  const recipientTokenAccount = getAssociatedTokenAddressSync(account.mint, recipient, true, tokenProgram);
  const args = items.map((i) => ({
    returnId: Array.from(returnIdBytes(i.returnId)),
    itemType: i.itemType,
    evidenceHash: Array.from(i.evidenceHash ?? new Uint8Array(32)),
  }));

  const settleIx = await program.methods
    .settleReturns(args, new BN(quote.total.toString()))
    .accountsStrict({
      settler,
      campaign,
      device,
      mint: account.mint,
      vault: account.vault,
      recipient,
      recipientTokenAccount,
      tokenProgram,
      systemProgram: SystemProgram.programId,
    })
    .remainingAccounts(
      items.map((i) => ({
        pubkey: receiptPda(program.programId, device, i.returnId),
        isSigner: false,
        isWritable: true,
      })),
    )
    .instruction();

  return {
    quote,
    instructions: [
      ComputeBudgetProgram.setComputeUnitLimit({ units: 60_000 + 40_000 * items.length }),
      createAssociatedTokenAccountIdempotentInstruction(
        settler,
        recipientTokenAccount,
        recipient,
        account.mint,
        tokenProgram,
      ),
      settleIx,
    ],
  };
}

/** 반납 건을 정산하고 확정된 트랜잭션 서명을 돌려준다. */
export async function settleReturns(
  program: Program<ReturnVault>,
  params: SettleParams,
): Promise<{ signature: string; quote: Quote }> {
  const { instructions, quote } = await buildSettleInstructions(program, params);
  if (!program.provider.sendAndConfirm) throw new Error("provider가 전송을 지원하지 않습니다");
  const signature = await program.provider.sendAndConfirm(new Transaction().add(...instructions));
  return { signature, quote };
}

// ---------------------------------------------------------------------------
// 지급 완료 이벤트 (기기 화면·방문객 앱)
// ---------------------------------------------------------------------------

export interface SettlementNotice {
  signature: string;
  recipient: PublicKey;
  deviceKey: PublicKey;
  /** 이 트랜잭션으로 지급된 반납 건들 (returnIdHex 값). */
  returnIdHashes: string[];
  /** 품목별 개수와 금액. 화면에 그대로 표시할 수 있다. */
  lines: QuoteLine[];
  total: bigint;
  vaultBalance: bigint;
  settledAt: Date;
}

export function toSettlementNotice(event: ReturnsSettledEvent, signature: string): SettlementNotice {
  const lines: QuoteLine[] = [];
  event.counts.forEach((count, itemType) => {
    if (count === 0) return;
    const subtotal = BigInt(event.amounts[itemType].toString());
    lines.push({
      itemType,
      label: ITEM_LABELS[itemType] ?? `품목 ${itemType}`,
      count,
      unitAmount: subtotal / BigInt(count),
      subtotal,
    });
  });
  return {
    signature,
    recipient: event.recipient,
    deviceKey: event.deviceKey,
    returnIdHashes: event.returnIds.map((id) => toHex(id)),
    lines,
    total: BigInt(event.totalAmount.toString()),
    vaultBalance: BigInt(event.vaultBalance.toString()),
    settledAt: new Date(event.timestamp.toNumber() * 1000),
  };
}

/**
 * 지급 완료를 실시간으로 받는다. 반환값을 호출하면 구독을 끊는다.
 * 기기 화면은 { deviceKey }, 방문객 앱은 { recipient }로 걸러 쓴다.
 */
export function onReturnsSettled(
  program: Program<ReturnVault>,
  filter: { campaign?: PublicKey; deviceKey?: PublicKey; recipient?: PublicKey },
  callback: (notice: SettlementNotice) => void,
): () => Promise<void> {
  const id = program.addEventListener("returnsSettled", (event, _slot, signature) => {
    if (filter.campaign && !event.campaign.equals(filter.campaign)) return;
    if (filter.deviceKey && !event.deviceKey.equals(filter.deviceKey)) return;
    if (filter.recipient && !event.recipient.equals(filter.recipient)) return;
    callback(toSettlementNotice(event, signature));
  });
  return () => program.removeEventListener(id);
}
