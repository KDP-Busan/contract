/**
 * 화면이 체인에서 직접 읽는 것: 단가·볼트 잔액, 그리고 지급 확정.
 * 읽기 전용이라 키가 없다.
 */
import { Connection, PublicKey } from "@solana/web3.js";

import { devicePda, fetchCampaignView, getProgram, onReturnsSettled, receiptPda } from "../../sdk/return-vault";
import type { DisplayEvent, DisplayState } from "./machine";

const CAMPAIGN_REFRESH_MS = 15_000;
const RECEIPT_POLL_MS = 3_000;

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g) ?? [], (b) => parseInt(b, 16));

export function watchChain(
  cfg: { rpcUrl: string; campaign: string; deviceKey: string },
  getState: () => DisplayState,
  dispatch: (event: DisplayEvent) => void,
) {
  const connection = new Connection(cfg.rpcUrl, "confirmed");
  const program = getProgram({ connection });
  const campaign = new PublicKey(cfg.campaign);
  const deviceKey = new PublicKey(cfg.deviceKey);
  const device = devicePda(program.programId, campaign, deviceKey);
  let decimals: number | null = null;

  async function refreshCampaign() {
    try {
      const view = await fetchCampaignView(program, campaign);
      decimals ??= (await connection.getTokenSupply(view.mint)).value.decimals;
      dispatch({
        type: "campaign",
        campaign: { status: view.status, rates: view.rates, vaultBalance: view.vaultBalance, decimals },
      });
    } catch (e) {
      console.warn("캠페인 정보를 읽지 못했습니다", e);
    }
  }

  // 1) 지급 확정 이벤트. 이 기기에서 나간 지급만 받는다.
  onReturnsSettled(program, { campaign, deviceKey }, (notice) => {
    void pollReceipts(notice);
  });

  // 2) 이벤트를 놓쳤을 때를 대비해, 기다리는 건이 있으면 Receipt 계정을 직접 확인한다.
  let polling = false;
  async function pollReceipts(notice?: { returnIdHashes: string[]; signature: string }) {
    const { screen } = getState();
    if (polling || (screen.kind !== "processing" && screen.kind !== "claim") || screen.pending.length === 0) return;
    polling = true;
    try {
      const pending = screen.pending;
      const receipts = await program.account.receipt.fetchMultiple(
        pending.map((hash) => receiptPda(program.programId, device, fromHex(hash))),
      );
      const found = receipts.flatMap((receipt, i) => receipt ? [[pending[i], receipt] as const] : []);
      if (found.length > 0) {
        const settled = found.map(([hash]) => hash);
        dispatch({
          type: "settled", returnIdHashes: settled,
          amounts: new Map(found.map(([hash, receipt]) => [hash, BigInt(receipt.amount.toString())])),
          recipient: found[0][1].recipient.toBase58(),
          signature: notice && settled.some((hash) => notice.returnIdHashes.includes(hash)) ? notice.signature : null,
          now: Date.now(),
        });
        void refreshCampaign();
      }
    } catch (e) {
      console.warn("지급 기록을 확인하지 못했습니다", e);
    } finally {
      polling = false;
    }
  }

  void refreshCampaign();
  setInterval(refreshCampaign, CAMPAIGN_REFRESH_MS);
  setInterval(() => void pollReceipts(), RECEIPT_POLL_MS);
}
