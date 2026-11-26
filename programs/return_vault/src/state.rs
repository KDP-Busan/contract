use anchor_lang::prelude::*;

/// 캠페인 하나가 다룰 수 있는 품목 종류의 최대 수. 단가 배열의 길이다.
pub const MAX_ITEM_TYPES: usize = 8;
/// 한 트랜잭션에서 정산할 수 있는 반납 건수 상한. 주소 조회 테이블 없이는
/// 트랜잭션 크기(1232바이트) 때문에 실제로는 6건까지 들어간다.
pub const MAX_ITEMS_PER_SETTLE: usize = 8;

/// 품목 번호. 기기·서버·웹이 같은 번호를 쓴다.
pub const ITEM_CUP: u8 = 0;
pub const ITEM_BOWL: u8 = 1;

pub const CAMPAIGN_SEED: &[u8] = b"campaign";
pub const VAULT_SEED: &[u8] = b"vault";
pub const DEVICE_SEED: &[u8] = b"device";
pub const RECEIPT_SEED: &[u8] = b"receipt";

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug, InitSpace)]
pub enum CampaignStatus {
    /// 신규 반납 접수와 정산이 모두 가능.
    Active,
    /// 신규 접수 중지. 이미 수거한 건의 정산은 계속 가능.
    IntakePaused,
    /// 최종 종료. 정산 불가, 남은 예산 회수만 가능.
    Closed,
}

/// 후원 예산과 보상 규칙. PDA = ["campaign", authority, campaign_id(u64 LE)]
#[account]
#[derive(InitSpace)]
pub struct Campaign {
    /// 캠페인 관리자(주최사·후원사). 기기 등록, 접수 중지, 종료, 잔액 회수 권한.
    pub authority: Pubkey,
    /// 승인 서버의 서명 키. 이 키로 서명한 정산 요청만 받는다.
    pub settler: Pubkey,
    /// 보상 토큰.
    pub mint: Pubkey,
    /// 보상 예산을 보관하는 토큰 계정. 소유자는 이 Campaign PDA다.
    pub vault: Pubkey,
    pub campaign_id: u64,
    /// 품목별 1개당 보상액(토큰 최소 단위). 0이면 지원하지 않는 품목. 접수 중지 상태에서만 update_rates로 변경.
    pub rates: [u64; MAX_ITEM_TYPES],
    pub status: CampaignStatus,
    /// 접수 중지 후 최종 종료까지 보장하는 정산 유예 시간(초).
    pub settle_grace_secs: i64,
    /// 마지막으로 접수를 중지한 시각. Active 상태에서는 0.
    pub intake_paused_at: i64,
    /// deposit 명령으로 들어온 누적 예치액.
    pub total_deposited: u64,
    /// 누적 지급액.
    pub total_paid: u64,
    /// 품목별 누적 정산 건수.
    pub returns_by_type: [u64; MAX_ITEM_TYPES],
    pub bump: u8,
    pub vault_bump: u8,
}

/// 승인된 반납기. PDA = ["device", campaign, device_key]
#[account]
#[derive(InitSpace)]
pub struct Device {
    pub campaign: Pubkey,
    /// 기기 식별용 공개키. 볼트 출금 권한은 없다.
    pub device_key: Pubkey,
    pub active: bool,
    /// 이 기기를 통해 지급할 수 있는 누적 한도.
    pub payout_limit: u64,
    pub total_paid: u64,
    pub returns_by_type: [u64; MAX_ITEM_TYPES],
    pub bump: u8,
}

/// 반납 1건의 지급 기록. PDA = ["receipt", device PDA, return_id]
/// 이 계정이 이미 있으면 같은 return_id는 다시 지급되지 않는다.
///
/// 조회용 오프셋(디스크리미네이터 8바이트 포함):
/// campaign 8, device 40, recipient 72, return_id 104
#[account]
#[derive(InitSpace)]
pub struct Receipt {
    pub campaign: Pubkey,
    pub device: Pubkey,
    pub recipient: Pubkey,
    pub return_id: [u8; 32],
    /// 서버가 보관하는 증빙(사진·센서 기록)의 해시.
    pub evidence_hash: [u8; 32],
    pub item_type: u8,
    pub amount: u64,
    pub settled_at: i64,
    pub bump: u8,
}

/// 정산 요청에 담기는 반납 1건.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug)]
pub struct ReturnItem {
    pub return_id: [u8; 32],
    pub item_type: u8,
    pub evidence_hash: [u8; 32],
}
