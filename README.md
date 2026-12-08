# return_vault — 다회용기 반납 보상 볼트

후원 예산을 프로그램이 통제하는 토큰 볼트에 넣어 두고, 승인 서버가 보낸 "수거 확인된 반납 건"을
검증해 **품목별 단가 × 개수**만큼 반납자에게 지급하는 Solana(Anchor 1.2) 프로그램.

- 프로그램 ID: `DwUL8TjXqhejWKg9x5Kt31CoNp41MAGu9YpPT3KNGWGz` (Devnet 배포됨, 주소는 [deploy/devnet.json](deploy/devnet.json))
- 프로그램: [programs/return_vault/src](programs/return_vault/src)
- 클라이언트: [sdk/return-vault.ts](sdk/return-vault.ts) (정산·조회), [sdk/wallet-link.ts](sdk/wallet-link.ts) (수령 지갑 연결)
- 기기 화면: [display/](display) — 인식 이후 화면. 아래 "기기 화면 앱" 참고
- 실물 기기: [firmware/](firmware) — 제어 보드·카메라 보드 펌웨어와 배선표. 아래 "실물 기기" 참고
- 테스트: [tests/](tests)

## 흐름

```
후원사 ──deposit──▶ 볼트(토큰 계정, 소유자 = Campaign PDA)
기기: 인식 → 낙하 확인 ──▶ 승인 서버 ──settle_returns──▶ 프로그램
                                          ├ 반납 건마다 Receipt 생성 (이미 있으면 전체 거절)
                                          └ 볼트 → 반납자 토큰 계정으로 합계 이체
```

Receipt 생성과 이체가 한 트랜잭션이라 함께 성공하거나 함께 되돌아간다.
기기에는 볼트 출금 키가 없다. 볼트에서 돈이 나가는 길은 `settle_returns`(승인 서버 서명)와
종료 후 `withdraw_remainder`(주최사 서명) 둘뿐이다.

## 계정

| 계정 | PDA 시드 | 내용 |
| --- | --- | --- |
| Campaign | `"campaign"`, authority, campaign_id(u64 LE) | 토큰, 품목별 단가 `rates[8]`, 승인 서버 키, 상태, 누적 집계 |
| 볼트 | `"vault"`, campaign | 보상 예산 토큰 계정 |
| Device | `"device"`, campaign, device_key | 활성 여부, 누적 지급 한도, 기기별 집계 |
| Receipt | `"receipt"`, device PDA, return_id(32바이트) | 수령자, 품목, 지급액, 증빙 해시, 지급 시각 |

품목 번호는 `0 = 컵`, `1 = 그릇`. 단가가 0인 번호는 지원하지 않는 품목이다.
단가는 캠페인 생성 때 정하고, 이후에는 접수를 중지한 상태에서만 `update_rates`로 바꾼다(Devnet: `npm run devnet:rates -- 120 180`). 접수 중에 바꾸면 화면에 안내한 금액과 지급액이 달라질 수 있어서다.

## 명령

| 명령 | 서명자 | 설명 |
| --- | --- | --- |
| `initialize_campaign` | 주최사 | 캠페인·볼트 생성, 단가와 승인 서버 지정 |
| `deposit` | 누구나 | 볼트에 예산 예치 |
| `register_device` / `update_device` | 주최사 | 기기 등록, 켜기/끄기, 한도 변경 |
| `set_settler` | 주최사 | 승인 서버 키 교체 |
| `settle_returns` | 승인 서버 | 반납 건 정산 (아래) |
| `pause_intake` / `resume_intake` | 주최사 | 신규 접수 중지/재개. 중지 중에도 정산은 된다 |
| `close_campaign` | 주최사 | 최종 종료. 접수 중지 후 유예 시간이 지나야 한다. 되돌릴 수 없다 |
| `withdraw_remainder` | 주최사 | 종료 후 남은 예산 회수 |
| `update_rates` | 주최사 | 품목별 단가 변경. 접수 중지 상태에서만 가능 |
| `close_receipt` | 승인 서버 | 종료 후 Receipt를 닫아 계정 생성 비용 회수 (선택) |

### settle_returns가 검증하는 것

1. 서명자가 캠페인의 승인 서버인가
2. 기기가 이 캠페인에 등록돼 있고 활성 상태인가
3. 캠페인이 종료되지 않았는가
4. 모든 품목이 지원 품목인가 → 지급액 = 단가 합계 (금액은 서버가 아니라 프로그램이 계산)
5. 계산한 합계가 서버가 보낸 `expected_total`(화면에 안내한 금액)과 같은가
6. 기기 누적 한도와 볼트 잔액 안에 들어오는가
7. 각 return_id의 Receipt가 아직 없는가 (있으면 `ReturnAlreadySettled`로 전체 거절)
8. 수령 토큰 계정의 소유자가 요청의 수령자와 같은가

한 트랜잭션에 6건까지 들어간다(6건 기준 약 6만 CU, 메시지 1060바이트). 그보다 많으면 서버가 나눠 보낸다.

## 서버·화면·앱에서 쓰는 법

`sdk/` 폴더는 Rust 없이도 쓸 수 있게 IDL을 같이 담고 있다. `@solana/web3.js` v1 기준이다.

```ts
import { AnchorProvider, Wallet } from "@anchor-lang/core";
import * as rv from "./sdk/return-vault";
```

### 승인 서버 — 정산과 재시도

```ts
const program = rv.getProgram(new AnchorProvider(connection, new Wallet(settlerKeypair), {
  commitment: "confirmed", preflightCommitment: "confirmed",
}));

// 응답이 늦었거나 끊겼던 건은 먼저 지급 여부부터 확인한다
const settled = await rv.fetchSettledMap(program, campaign, deviceKey, returnIds);
const pending = items.filter((i) => !settled.get(i.returnId));

const { signature, quote } = await rv.settleReturns(program, {
  campaign, deviceKey, recipient, tokenProgram: TOKEN_PROGRAM_ID,
  items: pending, // [{ returnId: "서버가 만든 ID", itemType: 0 | 1, evidenceHash? }]
});
```

`returnId` 문자열은 SHA-256으로 32바이트가 되어 온체인에 들어간다. 같은 문자열을 다시 보내면 거절된다.
수령자 토큰 계정이 없으면 같은 트랜잭션에서 만들어 준다(비용은 승인 서버 부담).

### 기기 화면

읽기 전용이라 키가 필요 없다.

```ts
const program = rv.getProgram({ connection });

// 1) 인식 직후: 지급 예정 금액
const view = await rv.fetchCampaignView(program, campaign);   // 단가, 상태, 볼트 잔액
const quote = rv.quoteReturns(view.rates, [0, 0, 1]);          // 컵 2, 그릇 1
// quote.lines → [{ label: "컵", count: 2, unitAmount: 100n, subtotal: 200n }, { label: "그릇", ... }]
// quote.total → 350n   →  "반납 완료 3개 / 보상 처리 중"

// 2) 온체인 확정 후: 지급 완료
const stop = rv.onReturnsSettled(program, { deviceKey }, (notice) => {
  // notice.lines(품목별 개수·금액), notice.total, notice.signature, notice.vaultBalance
});
```

캠페인이 접수 중지 상태이거나 예산·기기 한도를 확인할 수 없으면 신규 열기 명령을 보류한다.
서버가 "전송했다"고 응답한 것만으로 지급 완료를 띄우지 말고, 위 이벤트나 `fetchSettledMap` 결과로 바꾼다.

### 방문객 앱

```ts
const program = rv.getProgram({ connection });
const history = await rv.fetchReceiptsByRecipient(program, wallet.publicKey, campaign);
// [{ label: "컵", amount: 100n, settledAt: Date, ... }] 최신순

const stop = rv.onReturnsSettled(program, { recipient: wallet.publicKey }, (notice) => { /* 방금 받은 보상 */ });
```

## 수령 지갑 연결

지급할 주소는 기기 화면의 QR로 받는다. 주소가 기기를 거치지 않고 앱에서 승인 서버로 바로 가므로,
기기가 조작돼도 수령자를 바꿔치기할 수 없다.

```
승인 서버: 세션 생성 ─▶ 기기 화면: QR 표시 ─▶ 방문객 앱: QR 스캔, 지갑으로 서명 ─▶ 승인 서버: 검증, 세션에 지갑 연결
```

```ts
import * as link from "./sdk/wallet-link";

// 승인 서버: 방문객 한 명을 위한 세션 (기본 120초)
const session = link.createLinkSession(campaign, deviceKey);
const qrText = link.encodeLinkQr(session, "https://앱주소/link"); // 기기 화면에 QR로 표시

// 방문객 앱: QR을 읽고 지갑으로 서명해 서버로 보낸다
const scanned = link.decodeLinkQr(qrText);
const request = await link.signLinkRequest(scanned, wallet.publicKey, wallet.signMessage);
await fetch(`${server}/link`, { method: "POST", body: JSON.stringify(request) });

// 승인 서버: 서명·세션·만료를 검증하고 수령 지갑을 얻는다 (문제가 있으면 LinkError)
const recipient = link.verifyLinkRequest(session, request);
```

- 서명한 메시지에 캠페인·기기·세션·지갑·만료 시각이 들어 있어 다른 세션이나 다른 지갑에 다시 쓸 수 없다.
- 한 세션에 지갑 하나만 받는 것(먼저 온 요청 우선)과 세션 교체는 서버가 지킨다. [scripts/kiosk-sim.ts](scripts/kiosk-sim.ts)에 예시가 있다.
- 지갑 없이 투입한 사람에게는 같은 세션의 유효 시간을 늘려 수령 QR로 쓴다. 서버가 그 반납 건을 보관하다가 연결되면 정산한다.
- 메시지 서명을 지원하지 않는 지갑(일부 하드웨어 지갑)은 이 방식으로 연결할 수 없다.

### 앱 없이 휴대폰 카메라로

별도 앱을 깔지 않아도 된다. QR에는 연결 페이지([display/link.html](display/link.html)) 주소가 들어 있다.

```
휴대폰 기본 카메라로 QR 스캔 ─▶ 연결 페이지 ─▶ "Phantom에서 열기" / "Solflare에서 열기"
  ─▶ 지갑 앱 안에서 같은 페이지가 열림 ─▶ "지갑 연결하기" (메시지 서명) ─▶ 반납기 화면이 "지갑 연결됨"
```

- 서명만 하고 트랜잭션은 보내지 않는다. 방문객은 수수료가 없고 SOL이 없어도 된다.
- 휴대폰에서는 지갑 연결까지만 한다. 연결되면 "반납기 화면을 확인해 주세요"로 끝나고, 처리 중·지급 완료는 반납기 화면에만 나온다.
- PC 브라우저에 지갑 확장 프로그램이 있으면 지갑 앱으로 넘어가지 않고 바로 연결된다. 조작판의 "QR 주소 열기"로 열어 볼 수 있다.
- 일반 모바일 브라우저에는 지갑이 없어서, 지갑 앱의 내장 브라우저로 넘기는 주소(`walletBrowseUrl`)를 쓴다. QR이 지갑 앱을 바로 열게 하려면 서버에 `LINK_QR_WALLET=phantom`을 준다(그 지갑만 쓸 수 있게 된다).
- 휴대폰에서 열리려면 연결 페이지와 승인 서버가 휴대폰이 접속할 수 있는 주소에 있어야 한다. 서버에 `LINK_PAGE_URL`(연결 페이지 주소)과 `KIOSK_PUBLIC_URL`(승인 서버 주소)을 준다. 기본값은 `localhost`라서 같은 PC에서만 열린다.
- 실제 휴대폰 지갑 앱으로는 아직 확인하지 않았다. 브라우저에 시험용 지갑을 넣어 서명 → 연결 → 지급 표시까지만 확인했다.

## 기기 화면 앱

[display/](display)는 반납기에 달린 화면이다. 브라우저 전체 화면으로 띄운다(Vite + TypeScript, 프레임워크 없음).

| 화면 | 언제 | 내용 |
| --- | --- | --- |
| 대기 | 처음 | "용기를 투입구에 넣어 주세요", 순서 안내, 품목별 단가. 보상을 확인할 수 없으면 접수 중지 |
| 인식 중 | 용기 투입 | "카메라가 용기를 확인하고 있습니다" |
| 연결됨 | 지갑 연결 | 지갑 주소 앞뒤 4자리, "용기를 투입구에 넣어 주세요" |
| 처리 중 | 인식·낙하 확인 | 품목별 개수 × 단가, 합계, "보상 처리 중". 12초가 넘으면 지연 안내로 바뀐다 |
| 인식 완료 + QR | 인식 결과 도착 | "인식 완료 · 확인된 용기 N개", 품목별 금액, 받을 보상, 지갑 연결 QR. 찍어서 연결하면 처리 중으로 넘어간다 |
| 지급 완료 | **온체인 확정** | 받은 금액, 거래 ID. 5초 뒤 대기로 |
| 보상 없음 | 접수 마감·예산 소진·한도 초과·미수령 | 사유 안내 |

화면이 받는 정보는 두 갈래다.

- **승인 서버에서** (SSE `GET /events`): `session`, `scanning`, `linked`, `recognized`, `noReward`, `notice`, `fault`, `faultCleared`, `reset`. 형식은 [display/src/machine.ts](display/src/machine.ts)의 `DisplayEvent`.
- **체인에서 직접** ([display/src/chain.ts](display/src/chain.ts)): 단가·볼트 잔액, 그리고 지급 확정. `ReturnsSettled` 이벤트를 받고, 놓쳤을 때를 대비해 3초마다 Receipt 계정도 확인한다.

"지급 완료"는 체인에서 확인했을 때만 뜬다. 서버가 "보냈다"고 알려 주는 이벤트는 아예 없다.
화면 전환 규칙은 전부 [display/src/machine.ts](display/src/machine.ts)의 순수 함수 `reduce`에 있어서, 다른 UI 프레임워크로 옮길 때는 이 파일과 테스트를 그대로 가져가면 된다.

```bash
npm run display:local   # 로컬 검증기 + 시뮬레이터(:8787) + 화면(:5173) 을 한 번에
```

브라우저에서 `http://localhost:5173/?panel`을 열면 시연용 조작판(가상 지갑 연결, QR 주소 열기, 인식 개수, 지급 지연, 접수 중지)이 같이 뜬다.
화면은 창 크기와 상관없이 가로로 긴 16:9 직사각형으로 그려지고 남는 곳은 검게 둔다. 패널 비율이 다르면 `?ratio=21:9`처럼 바꾸거나(환경 변수 `VITE_SCREEN_RATIO`), `?ratio=fill`로 창을 꽉 채운다.
`http://localhost:5173/?mock`은 서버·체인 없이 화면만 돌린다. 실제 서버에 붙일 때는 `?kiosk=http://서버주소` 또는 환경 변수 `VITE_KIOSK_URL`을 쓴다.
[scripts/kiosk-sim.ts](scripts/kiosk-sim.ts)는 실제 서버가 생기기 전까지 기기·승인 서버 역할을 대신하는 시뮬레이터로, 정산은 실제 트랜잭션으로 보낸다.

## 실물 기기

반납기는 두 칸(0번 = 컵, 1번 = 그릇)이고, 칸마다 바닥판 서보와 낙하 센서가 있다. 화면은 거치대에 가로로 눕힌 휴대폰이다.

```
카메라 보드 ──사진(0.4초마다)──▶ 서버: 칸에 용기가 있는지 판단 ──"N번 칸 열기"──▶ 제어 보드: 열기 → 낙하 확인 → 닫기
                                   ◀──────────────"dropped" 보고────────────────┘
서버: 그 칸의 품목으로 1개 수거 처리 → 화면에 "인식 완료 N개"와 QR → 지갑 연결 → 정산
```

- 품목은 사진이 아니라 **칸**으로 정한다. 사진은 "칸에 뭔가 놓였다"를 알아채는 데만 쓰고, 그 순간 사진의 해시를 증빙으로 지급 기록에 남긴다.
- 보상은 **낙하 센서가 확인한 건**만 준다. 이전 세션의 수령과 정산이 끝날 때까지 다음 열기 명령은 발급하지 않는다. 안 떨어지면 화면에 "다시 넣어 주세요"가 뜬다.
- 덮개 열림, 수거통 없음, 걸림, 보드·카메라 연결 끊김이면 화면에 "잠시 사용할 수 없습니다"와 사유가 뜬다. 이미 수거한 건의 QR·정산·지급 화면은 그 와중에도 끝까지 보여 준다.
- 보드가 한 번도 붙지 않은 서버는 예전처럼 조작판만으로 돌아간다.

펌웨어, 배선표, 처음 켤 때 확인 순서는 [firmware/README.md](firmware/README.md)에 있다. **펌웨어는 실물 보드에서 돌려 보지 못했다.**

보드 없이 같은 흐름을 돌려 보려면 서버를 켠 뒤 가상 기기를 붙인다.

```bash
npm run display:local                              # 서버(:8787)와 화면
npm run device:sim -- cup                          # 보상을 수령한 뒤 다음 용기를 넣는다
npm run device:sim -- stuck:cup bin-out bin-in     # 안 떨어지는 경우, 수거통을 뺐다 넣는 경우
```

휴대폰을 화면으로 쓸 때는 휴대폰 브라우저에서 화면 주소를 연다. 터치 기기에서는 화면을 꽉 채우고, 한 번 누르면 전체 화면이 된다. 화면 꺼짐 방지는 https나 localhost에서만 동작하므로, 안 되면 휴대폰 설정에서 화면 자동 꺼짐을 끈다.

## Devnet

```bash
npm run devnet:deploy    # 프로그램 배포. 배포 지갑(Solana CLI 기본 지갑)에 Devnet SOL 3.5 이상 필요
npm run devnet:setup     # 테스트 토큰 발행 → 캠페인·볼트 생성 → 10,000 예치 → 반납기 등록 (여러 번 실행해도 됨)
npm run display:devnet   # Devnet 캠페인에 붙은 시뮬레이터(:8787) + 화면(:5173)
```

기기 서버를 켜기 전에 서로 다른 16자 이상의 `KIOSK_TOKEN`과 `DEVICE_TOKEN`을 설정한다. 두 보드에 같은 `DEVICE_TOKEN`을 넣고, 반납기 화면에 접속할 때는 `?token=<KIOSK_TOKEN>`을 붙인다. 서버는 기본적으로 `127.0.0.1`에서 듣는다. 기존 Devnet 배포를 사용하려면 배포 설정과 일치하는 승인 서명자 파일을 `KIOSK_SETTLER_KEYPAIR`에 지정한다. 조작판에서 접수 상태를 바꿀 때만 `KIOSK_ADMIN_KEYPAIR`가 필요하다.

### 방문객 웹앱 연동

`CLAIM_BASE_URL=https://<방문객 앱>/claim`을 설정하면 수거 직후 `?t=`를 포함한 건별 QR을 띄운다. 앱은 `VITE_APP_MODE=devnet`으로 실행하고, 앱과 같은 출처에서 `POST /api/returns/claim/lookup`과 `POST /api/returns/claim`을 이 서버로 연결한다. 보호된 기기·운영자 경로는 기기 서버 쪽에 둔다. `CLAIM_BASE_URL`을 비우면 기존 `link.html`과 `POST /link`로 수령할 수 있다.

Windows·macOS·Linux에서 `reusable-app`과 Devnet 정산 서버를 하나의 HTTPS 터널로 묶어 테스트하려면 아래 명령을 실행한다.

```bash
npm run public:app    # display·reusable-app 빌드 → HTTPS 터널(localhost.run) → 앱 + /kiosk?panel + /api/test/issue-claim 실행
```

실행하면 공개 HTTPS 앱 주소(`https://.../test-qr`), PC 키오스크 QR 화면(`http://127.0.0.1:8787/kiosk?panel&token=...`), 운영자 토큰(`KIOSK_TOKEN`)이 함께 출력된다. `CLAIM_BASE_URL=auto`와 `APP_DIST_DIR`가 자동 연결되어 무료 터널 주소가 바뀌어도 QR 주소가 자동으로 갱신된다.

### 수거와 지급 복구

- 서버는 낙하 기록을 저장한 뒤 보드에 ACK를 보낸다. Devnet 원장의 기본 경로는 `.kiosk-state.json`이며, `KIOSK_STATE_FILE`로 영속 볼륨의 경로를 지정할 수 있다. 한 기기에는 이 원장을 사용하는 서버 프로세스 한 개를 둔다.
- 운영자는 `GET /device/status`에서 미지급 `returnId`와 확인이 필요한 명령 ID를 찾을 수 있다. `POST /recover-claim`에 `returnId`를 보내면 미수령 QR을 재발급하거나 기존 수령 지갑의 지급을 다시 확인한다.
- 보고 지연이나 재시작 때문에 낙하가 불명확하면 기기와 수거통을 확인한 뒤 `POST /resolve-drop`에 `{id, collected}`를 보낸다. 수거가 확인된 건은 원래 `return_id`를 유지한다.
- QR이 만료되어도 수거 기록을 보존한다. 정산은 수령 주소 고정, 서명된 트랜잭션 저장, 제출, Receipt 대조 순서로 진행한다. 앱과 기기 화면은 Receipt 확인 뒤 지급 완료를 표시한다.

- 만들어진 주소는 `deploy/devnet.json`에 적힌다. 승인 서버 키와 기기 식별 키는 `.keys/`에 생기며 git에 올리지 않는다.
- Devnet에 배포하고 캠페인을 만들어 두었다(컵 100, 그릇 150, 볼트 10,000 예치, 기기 한도 5,000). 공개 주소의 연결 페이지에서 서명 → 정산 → 지급 표시까지 Devnet에서 확인했다(시험용 지갑 사용).

### 휴대폰으로 실제 QR 찍기

```bash
npm run public:devnet    # 화면·연결 페이지 빌드 → ssh 터널(localhost.run)로 https 주소 발급 → 서버(:8787) 실행
```

실행하면 로그에 반납기 화면 주소(`http://localhost:8787/?panel&token=...`)가 나온다. 그 화면의 QR은 임시 공개 주소의 연결 페이지를 가리키므로 휴대폰 카메라로 찍으면 열린다.

- 터널은 실행 중에만 열린다. 무료 터널은 주소가 수십 분마다 바뀌는데, 서버가 바뀐 주소를 읽어 화면의 QR을 자동으로 갱신한다. 터널이 끊기면 다시 연다.
- 밖에 공개되는 것은 연결 페이지와 `GET /config`, `POST /link` 뿐이다. 화면용 이벤트와 인식·초기화 같은 조작용 주소는 실행할 때마다 새로 만드는 토큰이 있어야 한다.
- 지갑 앱에서 Devnet 토큰을 보려면 지갑의 네트워크를 Devnet(테스트넷 모드)으로 바꿔야 한다.

## 빌드와 테스트

WSL(Ubuntu)에서 실행한다. Rust, Solana CLI 4.1.2, Anchor 1.2.2, Node LTS가 필요하다.

```bash
npm install
anchor build
npm run idl      # IDL을 sdk/idl 로 복사
npm test         # 로컬 검증기를 띄워 전체 테스트 실행 (프로그램, 지갑 연결, 화면 상태, 실물 기기 흐름)
npm run test:unit                # 체인 없이 지갑 연결·화면 상태 테스트만
npm run demo:local               # QR 연결 → 인식(가정) → 견적 → 정산 → 화면·앱 표시를 순서대로 출력
npm run demo:local -- 컵 그릇 그릇  # 인식 결과를 바꿔서 실행 (최대 6개)
```

시연 스크립트는 [scripts/demo.ts](scripts/demo.ts)에 있다. 카메라 인식 결과만 가정한 값이고 나머지는 로컬 체인에서 실제로 실행된다.

Windows 폴더(`/mnt/c/...`)에서 바로 빌드하면 느리므로 WSL 홈 폴더로 복사해서 돌리는 편이 낫다.

## 이 프로그램이 막지 못하는 것

- 승인 서버가 실제로 수거하지 않은 건을 새 return_id로 보내는 것. 프로그램은 서버의 서명과 Receipt 중복만 본다.
  기기별 한도, 잠긴 수거함, 인수 수량 대조로 줄인다.
- 예산 예약. 바닥 개방 전 예약은 서버가 관리한다. 프로그램은 정산 시점의 볼트 잔액만 확인한다.
- Token-2022의 전송 수수료·전송 훅이 붙은 토큰은 고려하지 않았다. 일반 SPL 토큰을 쓴다.
