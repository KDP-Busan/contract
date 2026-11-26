import * as anchor from "@anchor-lang/core";
import { BN } from "@anchor-lang/core";
import {
  TOKEN_PROGRAM_ID,
  createMint,
  getAccount,
  getAssociatedTokenAddressSync,
  getOrCreateAssociatedTokenAccount,
  mintTo,
} from "@solana/spl-token";
import { Keypair, LAMPORTS_PER_SOL, PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { assert } from "chai";
import { randomUUID } from "node:crypto";

import {
  ItemType,
  SETTLE_CHUNK_SIZE,
  type SettlementNotice,
  buildSettleInstructions,
  campaignPda,
  devicePda,
  fetchCampaignView,
  fetchReceiptsByRecipient,
  fetchSettledMap,
  getProgram,
  onReturnsSettled,
  quoteReturns,
  receiptPda,
  settleReturns,
  vaultPda,
} from "../sdk/return-vault";

const CUP_RATE = 100n;
const BOWL_RATE = 150n;
const GRACE_SECS = 3;

describe("return_vault", () => {
  const opts = { commitment: "confirmed", preflightCommitment: "confirmed" } as const;
  const env = anchor.AnchorProvider.env();
  const provider = new anchor.AnchorProvider(env.connection, env.wallet, opts);
  anchor.setProvider(provider);
  const connection = provider.connection;

  // 역할별 지갑: 주최사(authority), 승인 서버(settler), 기기 식별 키, 방문객
  const authority = (provider.wallet as anchor.Wallet).payer;
  const settler = Keypair.generate();
  const deviceKey = Keypair.generate().publicKey;
  const visitor = Keypair.generate().publicKey;

  const adminProgram = getProgram(provider);
  const settlerProvider = new anchor.AnchorProvider(connection, new anchor.Wallet(settler), opts);
  const program = getProgram(settlerProvider); // 승인 서버 시점
  const programId = program.programId;

  const campaignId = new BN(Date.now());
  const campaign = campaignPda(programId, authority.publicKey, campaignId);
  const vault = vaultPda(programId, campaign);
  const device = devicePda(programId, campaign, deviceKey);

  let mint: PublicKey;
  let sponsorAta: PublicKey;
  let visitorAta: PublicKey;

  const rates = [CUP_RATE, BOWL_RATE, 0n, 0n, 0n, 0n, 0n, 0n].map((r) => new BN(r.toString()));
  const item = (itemType: number, returnId: string = randomUUID()) => ({ returnId, itemType });
  const settle = (items: { returnId: string; itemType: number }[], recipient = visitor, key = deviceKey) =>
    settleReturns(program, { campaign, deviceKey: key, recipient, items, tokenProgram: TOKEN_PROGRAM_ID });
  const balanceOf = async (ata: PublicKey) => (await getAccount(connection, ata, "confirmed")).amount;

  async function expectError(promise: Promise<unknown>, code: string) {
    try {
      await promise;
    } catch (e: any) {
      const text = `${e?.error?.errorCode?.code ?? ""} ${e?.message ?? ""} ${(e?.logs ?? []).join("\n")}`;
      assert.include(text, code, `다른 오류가 났습니다: ${text.slice(0, 400)}`);
      return;
    }
    assert.fail(`${code} 오류가 나야 하는데 성공했습니다`);
  }

  before(async () => {
    const sig = await connection.requestAirdrop(settler.publicKey, 5 * LAMPORTS_PER_SOL);
    await connection.confirmTransaction(sig, "confirmed");

    mint = await createMint(connection, authority, authority.publicKey, null, 0);
    sponsorAta = (await getOrCreateAssociatedTokenAccount(connection, authority, mint, authority.publicKey))
      .address;
    await mintTo(connection, authority, mint, sponsorAta, authority, 1_000_000);
    visitorAta = getAssociatedTokenAddressSync(mint, visitor);
  });

  it("캠페인을 만들고 후원 예산을 예치한다", async () => {
    await adminProgram.methods
      .initializeCampaign(campaignId, settler.publicKey, rates, new BN(GRACE_SECS))
      .accountsStrict({
        authority: authority.publicKey,
        mint,
        campaign,
        vault,
        tokenProgram: TOKEN_PROGRAM_ID,
        systemProgram: SystemProgram.programId,
      })
      .rpc();

    await adminProgram.methods
      .deposit(new BN(2000))
      .accountsStrict({
        depositor: authority.publicKey,
        campaign,
        mint,
        vault,
        depositorTokenAccount: sponsorAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();

    const view = await fetchCampaignView(program, campaign);
    assert.equal(view.status, "active");
    assert.equal(view.vaultBalance, 2000n);
    assert.equal(view.totalDeposited, 2000n);
    assert.deepEqual(view.rates.slice(0, 3), [CUP_RATE, BOWL_RATE, 0n]);
  });

  it("주최사가 아니면 기기를 등록할 수 없다", async () => {
    await expectError(
      program.methods
        .registerDevice(deviceKey, new BN(10_000))
        .accountsStrict({
          authority: settler.publicKey,
          campaign,
          device,
          systemProgram: SystemProgram.programId,
        })
        .rpc(),
      "Unauthorized",
    );
  });

  it("반납기를 등록한다", async () => {
    await adminProgram.methods
      .registerDevice(deviceKey, new BN(600))
      .accountsStrict({
        authority: authority.publicKey,
        campaign,
        device,
        systemProgram: SystemProgram.programId,
      })
      .rpc();
    const account = await program.account.device.fetch(device);
    assert.isTrue(account.active);
    assert.equal(account.payoutLimit.toString(), "600");
  });

  const firstCup = item(ItemType.Cup);
  const firstBowl = item(ItemType.Bowl);

  it("컵 1개 + 그릇 1개를 정산하면 단가 합계가 방문객에게 지급된다", async () => {
    const notices: SettlementNotice[] = [];
    const stop = onReturnsSettled(program, { recipient: visitor }, (n) => notices.push(n));

    const { signature, quote } = await settle([firstCup, firstBowl]);
    assert.equal(quote.total, 250n);
    assert.deepEqual(
      quote.lines.map((l) => [l.label, l.count, l.subtotal]),
      [
        ["컵", 1, 100n],
        ["그릇", 1, 150n],
      ],
    );

    assert.equal(await balanceOf(visitorAta), 250n);
    assert.equal(await balanceOf(vault), 1750n);

    // 반납 건마다 지급 기록이 남는다
    const settled = await fetchSettledMap(program, campaign, deviceKey, [firstCup.returnId, firstBowl.returnId]);
    assert.equal(settled.get(firstCup.returnId)?.amount.toString(), "100");
    assert.equal(settled.get(firstBowl.returnId)?.amount.toString(), "150");
    assert.isTrue(settled.get(firstCup.returnId)!.recipient.equals(visitor));

    // 방문객 앱: 내 지급 내역
    const mine = await fetchReceiptsByRecipient(program, visitor, campaign);
    assert.equal(mine.length, 2);
    assert.equal(mine.reduce((s, r) => s + r.amount, 0n), 250n);

    // 대시보드 집계
    const view = await fetchCampaignView(program, campaign);
    assert.equal(view.totalPaid, 250n);
    assert.deepEqual(view.returnsByType.slice(0, 2), [1n, 1n]);

    // 기기 화면·앱: 지급 완료 이벤트
    for (let i = 0; i < 20 && notices.length === 0; i++) await new Promise((r) => setTimeout(r, 250));
    await stop();
    assert.equal(notices.length, 1, "ReturnsSettled 이벤트를 받지 못했습니다");
    assert.equal(notices[0].signature, signature);
    assert.equal(notices[0].total, 250n);
    assert.equal(notices[0].vaultBalance, 1750n);
    assert.deepEqual(
      notices[0].lines.map((l) => [l.itemType, l.count, l.unitAmount]),
      [
        [0, 1, 100n],
        [1, 1, 150n],
      ],
    );
  });

  it("같은 반납 ID를 다시 보내면 거절되고 추가 지급이 없다", async () => {
    await expectError(settle([firstCup]), "ReturnAlreadySettled");
    await expectError(settle([firstCup, firstBowl]), "ReturnAlreadySettled");
    assert.equal(await balanceOf(visitorAta), 250n);
  });

  it("새 건과 이미 지급된 건을 섞어 보내면 전체가 거절된다", async () => {
    const fresh = item(ItemType.Cup);
    await expectError(settle([fresh, firstBowl]), "ReturnAlreadySettled");
    const settled = await fetchSettledMap(program, campaign, deviceKey, [fresh.returnId]);
    assert.isNull(settled.get(fresh.returnId));
    assert.equal(await balanceOf(visitorAta), 250n);
  });

  it("한 요청 안에 같은 반납 ID가 두 번 있으면 거절된다", async () => {
    const dup = item(ItemType.Cup);
    await expectError(settle([dup, { ...dup }]), "ReturnAlreadySettled");
  });

  it("승인 서버가 아닌 키의 정산 요청은 거절된다", async () => {
    const stranger = Keypair.generate();
    const sig = await connection.requestAirdrop(stranger.publicKey, LAMPORTS_PER_SOL);
    await connection.confirmTransaction(sig, "confirmed");
    const strangerProgram = getProgram(
      new anchor.AnchorProvider(connection, new anchor.Wallet(stranger), opts),
    );
    await expectError(
      settleReturns(strangerProgram, {
        campaign,
        deviceKey,
        recipient: stranger.publicKey,
        items: [item(ItemType.Bowl)],
        tokenProgram: TOKEN_PROGRAM_ID,
      }),
      "UnauthorizedSettler",
    );
  });

  it("수령자와 토큰 계정이 맞지 않으면 거절된다", async () => {
    const other = Keypair.generate().publicKey;
    const { instructions } = await buildSettleInstructions(program, {
      campaign,
      deviceKey,
      recipient: visitor,
      items: [item(ItemType.Cup)],
      tokenProgram: TOKEN_PROGRAM_ID,
    });
    // settle 명령의 recipient만 다른 지갑으로 바꿔치기 (토큰 계정은 visitor 것 그대로)
    const settleIx = instructions[instructions.length - 1];
    const idx = settleIx.keys.findIndex((k) => k.pubkey.equals(visitor));
    settleIx.keys[idx] = { ...settleIx.keys[idx], pubkey: other };
    await expectError(settlerProvider.sendAndConfirm(new Transaction().add(...instructions)), "ConstraintTokenOwner");
  });

  it("지원하지 않는 품목은 지급하지 않는다", async () => {
    const args = [{ returnId: Array(32).fill(7), itemType: 2, evidenceHash: Array(32).fill(0) }];
    const call = (a: typeof args) =>
      program.methods
        .settleReturns(a, new BN(100))
        .accountsStrict({
          settler: settler.publicKey,
          campaign,
          device,
          mint,
          vault,
          recipient: visitor,
          recipientTokenAccount: visitorAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .remainingAccounts([
          { pubkey: receiptPda(programId, device, Uint8Array.from(a[0].returnId)), isSigner: false, isWritable: true },
        ])
        .rpc();
    await expectError(call(args), "UnsupportedItemType");
    await expectError(call([{ ...args[0], itemType: 200 }]), "UnsupportedItemType");
  });

  it("안내한 금액과 계산된 금액이 다르면 거절된다", async () => {
    const id = Array.from(Keypair.generate().publicKey.toBytes());
    await expectError(
      program.methods
        .settleReturns([{ returnId: id, itemType: ItemType.Cup, evidenceHash: Array(32).fill(0) }], new BN(150))
        .accountsStrict({
          settler: settler.publicKey,
          campaign,
          device,
          mint,
          vault,
          recipient: visitor,
          recipientTokenAccount: visitorAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .remainingAccounts([
          { pubkey: receiptPda(programId, device, Uint8Array.from(id)), isSigner: false, isWritable: true },
        ])
        .rpc(),
      "TotalMismatch",
    );
  });

  it("다른 반납 건의 Receipt 주소를 넣으면 거절된다", async () => {
    const id = Array.from(Keypair.generate().publicKey.toBytes());
    await expectError(
      program.methods
        .settleReturns([{ returnId: id, itemType: ItemType.Cup, evidenceHash: Array(32).fill(0) }], new BN(100))
        .accountsStrict({
          settler: settler.publicKey,
          campaign,
          device,
          mint,
          vault,
          recipient: visitor,
          recipientTokenAccount: visitorAta,
          tokenProgram: TOKEN_PROGRAM_ID,
          systemProgram: SystemProgram.programId,
        })
        .remainingAccounts([
          { pubkey: receiptPda(programId, device, randomUUID()), isSigner: false, isWritable: true },
        ])
        .rpc(),
      "InvalidReceiptAccount",
    );
  });

  it("등록되지 않은 기기로는 정산할 수 없다", async () => {
    await expectError(settle([item(ItemType.Cup)], visitor, Keypair.generate().publicKey), "AccountNotInitialized");
  });

  it("비활성 기기는 정산할 수 없고, 다시 켜면 된다", async () => {
    const update = (active: boolean, limit: number) =>
      adminProgram.methods
        .updateDevice(active, new BN(limit))
        .accountsStrict({ authority: authority.publicKey, campaign, device })
        .rpc();
    await update(false, 600);
    await expectError(settle([item(ItemType.Cup)]), "DeviceInactive");
    await update(true, 600);
  });

  it("Receipt 주소에 누가 미리 SOL을 보내 둬도 정산된다", async () => {
    const target = item(ItemType.Cup);
    const address = receiptPda(programId, device, target.returnId);
    await provider.sendAndConfirm(
      new Transaction().add(
        SystemProgram.transfer({ fromPubkey: authority.publicKey, toPubkey: address, lamports: 1_000_000 }),
      ),
    );
    await settle([target]);
    assert.equal(await balanceOf(visitorAta), 350n);
  });

  it(`한 번에 ${SETTLE_CHUNK_SIZE}건까지 한 트랜잭션으로 정산된다`, async () => {
    // 컵 5 + 그릇 1 = 650 → 기기 한도 600 초과이므로 먼저 한도를 올린다
    await adminProgram.methods
      .updateDevice(true, new BN(2000))
      .accountsStrict({ authority: authority.publicKey, campaign, device })
      .rpc();
    const items = Array.from({ length: SETTLE_CHUNK_SIZE }, (_, i) =>
      item(i === 0 ? ItemType.Bowl : ItemType.Cup),
    );
    const expected = quoteReturns([CUP_RATE, BOWL_RATE], items.map((i) => i.itemType)).total;
    const before = await balanceOf(visitorAta);
    const { signature } = await settle(items);
    assert.equal((await balanceOf(visitorAta)) - before, expected);

    const tx = await connection.getTransaction(signature, {
      commitment: "confirmed",
      maxSupportedTransactionVersion: 0,
    });
    console.log(
      `      ${SETTLE_CHUNK_SIZE}건 정산: ${tx?.meta?.computeUnitsConsumed} CU, ` +
        `${tx?.transaction.message.serialize().length} bytes(message)`,
    );
  });

  it("기기별 누적 한도를 넘는 정산은 거절된다", async () => {
    const paid = BigInt((await program.account.device.fetch(device)).totalPaid.toString());
    await adminProgram.methods
      .updateDevice(true, new BN((paid + 100n).toString()))
      .accountsStrict({ authority: authority.publicKey, campaign, device })
      .rpc();
    await expectError(settle([item(ItemType.Bowl)]), "DeviceLimitExceeded");
    await settle([item(ItemType.Cup)]); // 한도 딱 맞는 건 통과
    await adminProgram.methods
      .updateDevice(true, new BN(1_000_000))
      .accountsStrict({ authority: authority.publicKey, campaign, device })
      .rpc();
  });

  it("볼트 잔액보다 큰 정산은 거절되고, 예치하면 다시 된다", async () => {
    const remaining = await balanceOf(vault);
    const bowls = Number(remaining / BOWL_RATE);
    // 잔액을 그릇 1개 값 미만으로 줄인다
    for (let left = bowls; left > 0; left -= SETTLE_CHUNK_SIZE) {
      await settle(Array.from({ length: Math.min(left, SETTLE_CHUNK_SIZE) }, () => item(ItemType.Bowl)));
    }
    assert.isBelow(Number(await balanceOf(vault)), Number(BOWL_RATE));

    const pending = item(ItemType.Bowl);
    await expectError(settle([pending]), "InsufficientVaultBalance");

    await adminProgram.methods
      .deposit(new BN(500))
      .accountsStrict({
        depositor: authority.publicKey,
        campaign,
        mint,
        vault,
        depositorTokenAccount: sponsorAta,
        tokenProgram: TOKEN_PROGRAM_ID,
      })
      .rpc();
    await settle([pending]); // 같은 반납 ID로 재시도 → 한 번만 지급
    await expectError(settle([pending]), "ReturnAlreadySettled");
  });

  describe("접수 중지와 종료", () => {
    const admin = (method: "pauseIntake" | "resumeIntake" | "closeCampaign") =>
      adminProgram.methods[method]().accountsStrict({ authority: authority.publicKey, campaign }).rpc();
    const withdraw = (amount: bigint) =>
      adminProgram.methods
        .withdrawRemainder(new BN(amount.toString()))
        .accountsStrict({
          authority: authority.publicKey,
          campaign,
          mint,
          vault,
          destination: sponsorAta,
          tokenProgram: TOKEN_PROGRAM_ID,
        })
        .rpc();

    const closeReceipt = (returnId: string) =>
      program.methods
        .closeReceipt()
        .accountsStrict({
          settler: settler.publicKey,
          campaign,
          receipt: receiptPda(programId, device, returnId),
        })
        .rpc();

    it("운영 중에는 볼트에서 꺼낼 수 없고 지급 기록도 닫을 수 없다", async () => {
      await expectError(withdraw(1n), "InvalidStatus");
      await expectError(closeReceipt(firstCup.returnId), "InvalidStatus");
    });

    const updateRates = (values: bigint[], signer = adminProgram, by = authority.publicKey) =>
      signer.methods
        .updateRates([...values, 0n, 0n, 0n, 0n, 0n, 0n].map((r) => new BN(r.toString())))
        .accountsStrict({ authority: by, campaign })
        .rpc();

    it("접수 중에는 단가를 바꿀 수 없다", async () => {
      await expectError(updateRates([120n, 150n]), "InvalidStatus");
    });

    it("접수를 중지해도 이미 수거한 건은 정산된다", async () => {
      await admin("pauseIntake");
      assert.equal((await fetchCampaignView(program, campaign)).status, "intakePaused");
      const before = await balanceOf(visitorAta);
      await settle([item(ItemType.Cup)]);
      assert.equal((await balanceOf(visitorAta)) - before, CUP_RATE);
    });

    it("접수 중지 상태에서 주최사가 단가를 바꾸면 새 단가로 지급된다", async () => {
      await expectError(updateRates([120n, 150n], program, settler.publicKey), "Unauthorized");
      await expectError(updateRates([0n, 0n]), "NoRates");

      await updateRates([120n, 0n]); // 컵 120, 그릇은 지원 중단
      const view = await fetchCampaignView(program, campaign);
      assert.deepEqual(view.rates.slice(0, 2), [120n, 0n]);

      const before = await balanceOf(visitorAta);
      await settle([item(ItemType.Cup)]);
      assert.equal((await balanceOf(visitorAta)) - before, 120n);
      await expectError(settle([item(ItemType.Bowl)]), "지원하지 않는 품목");

      await updateRates([CUP_RATE, BOWL_RATE]); // 원래대로
    });

    it("정산 유예 시간이 지나기 전에는 종료할 수 없다", async () => {
      await expectError(admin("closeCampaign"), "GracePeriodNotElapsed");
      await expectError(withdraw(1n), "InvalidStatus");
    });

    it("주최사가 아니면 종료할 수 없다", async () => {
      await expectError(
        program.methods.closeCampaign().accountsStrict({ authority: settler.publicKey, campaign }).rpc(),
        "Unauthorized",
      );
    });

    it("유예 시간이 지나면 종료되고, 이후 정산은 거절되며 남은 예산을 회수한다", async () => {
      await new Promise((r) => setTimeout(r, (GRACE_SECS + 2) * 1000));
      await admin("closeCampaign");
      assert.equal((await fetchCampaignView(program, campaign)).status, "closed");

      await expectError(settle([item(ItemType.Cup)]), "CampaignClosed");
      await expectError(admin("resumeIntake"), "InvalidStatus");

      const remaining = await balanceOf(vault);
      assert.isAbove(Number(remaining), 0);
      const before = await balanceOf(sponsorAta);
      await withdraw(remaining);
      assert.equal(await balanceOf(vault), 0n);
      assert.equal((await balanceOf(sponsorAta)) - before, remaining);
    });

    it("종료 후에는 지급 기록을 닫아 계정 생성 비용을 돌려받을 수 있다", async () => {
      const lamportsBefore = await connection.getBalance(settler.publicKey, "confirmed");
      await closeReceipt(firstCup.returnId);
      assert.isAbove(await connection.getBalance(settler.publicKey, "confirmed"), lamportsBefore);
      const settled = await fetchSettledMap(program, campaign, deviceKey, [firstCup.returnId]);
      assert.isNull(settled.get(firstCup.returnId));
      // 닫힌 뒤에도 종료된 캠페인이라 다시 지급되지 않는다
      await expectError(settle([firstCup]), "CampaignClosed");
    });
  });
});
