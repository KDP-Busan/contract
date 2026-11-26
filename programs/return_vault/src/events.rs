use anchor_lang::prelude::*;

use crate::state::{CampaignStatus, MAX_ITEM_TYPES};

#[event]
pub struct CampaignInitialized {
    pub campaign: Pubkey,
    pub authority: Pubkey,
    pub settler: Pubkey,
    pub mint: Pubkey,
    pub vault: Pubkey,
    pub campaign_id: u64,
    pub rates: [u64; MAX_ITEM_TYPES],
}

#[event]
pub struct Deposited {
    pub campaign: Pubkey,
    pub depositor: Pubkey,
    pub amount: u64,
    pub vault_balance: u64,
}

#[event]
pub struct DeviceUpdated {
    pub campaign: Pubkey,
    pub device_key: Pubkey,
    pub active: bool,
    pub payout_limit: u64,
}

#[event]
pub struct CampaignStatusChanged {
    pub campaign: Pubkey,
    pub status: CampaignStatus,
    pub timestamp: i64,
}

#[event]
pub struct RatesUpdated {
    pub campaign: Pubkey,
    pub rates: [u64; MAX_ITEM_TYPES],
    pub timestamp: i64,
}

/// 정산 1회(한 트랜잭션)의 결과. 기기 화면과 방문객 앱이 이 이벤트로 지급 완료를 표시한다.
#[event]
pub struct ReturnsSettled {
    pub campaign: Pubkey,
    pub device_key: Pubkey,
    pub recipient: Pubkey,
    /// 이번 정산에 포함된 return_id 목록.
    pub return_ids: Vec<[u8; 32]>,
    /// 품목별 개수 (인덱스 = 품목 번호).
    pub counts: [u16; MAX_ITEM_TYPES],
    /// 품목별 지급액 소계.
    pub amounts: [u64; MAX_ITEM_TYPES],
    pub total_amount: u64,
    pub vault_balance: u64,
    pub timestamp: i64,
}

#[event]
pub struct RemainderWithdrawn {
    pub campaign: Pubkey,
    pub destination: Pubkey,
    pub amount: u64,
}
