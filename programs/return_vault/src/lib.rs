//! 다회용기 반납 보상 볼트.
//!
//! 후원 예산을 프로그램이 통제하는 토큰 볼트에 넣어 두고, 승인 서버가 보낸
//! "수거 확인된 반납 건" 목록을 검증해 품목별 단가만큼 수령자에게 지급한다.
//! 반납 건마다 Receipt 계정을 남겨 같은 return_id가 두 번 지급되지 않게 한다.

use anchor_lang::prelude::*;

pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;

use instructions::*;
use state::{ReturnItem, MAX_ITEM_TYPES};

declare_id!("DwUL8TjXqhejWKg9x5Kt31CoNp41MAGu9YpPT3KNGWGz");

#[program]
pub mod return_vault {
    use super::*;

    /// 캠페인과 토큰 볼트를 만든다. 품목별 단가는 이때 정하고, 이후에는 접수 중지 상태에서만 바꿀 수 있다.
    pub fn initialize_campaign(
        ctx: Context<InitializeCampaign>,
        campaign_id: u64,
        settler: Pubkey,
        rates: [u64; MAX_ITEM_TYPES],
        settle_grace_secs: i64,
    ) -> Result<()> {
        instructions::admin::handle_initialize_campaign(
            ctx,
            campaign_id,
            settler,
            rates,
            settle_grace_secs,
        )
    }

    /// 보상 예산을 볼트에 예치한다.
    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        instructions::admin::handle_deposit(ctx, amount)
    }

    /// 반납기를 승인 목록에 올린다.
    pub fn register_device(
        ctx: Context<RegisterDevice>,
        device_key: Pubkey,
        payout_limit: u64,
    ) -> Result<()> {
        instructions::admin::handle_register_device(ctx, device_key, payout_limit)
    }

    /// 반납기의 활성 여부와 누적 지급 한도를 바꾼다.
    pub fn update_device(ctx: Context<UpdateDevice>, active: bool, payout_limit: u64) -> Result<()> {
        instructions::admin::handle_update_device(ctx, active, payout_limit)
    }

    /// 승인 서버 키를 교체한다.
    pub fn set_settler(ctx: Context<AdminCampaign>, new_settler: Pubkey) -> Result<()> {
        instructions::admin::handle_set_settler(ctx, new_settler)
    }

    /// 신규 접수를 중지한다. 이미 수거한 건의 정산은 계속된다.
    pub fn pause_intake(ctx: Context<AdminCampaign>) -> Result<()> {
        instructions::admin::handle_pause_intake(ctx)
    }

    /// 품목별 단가를 바꾼다. 접수를 중지한 상태에서만 가능하다.
    pub fn update_rates(ctx: Context<AdminCampaign>, rates: [u64; MAX_ITEM_TYPES]) -> Result<()> {
        instructions::admin::handle_update_rates(ctx, rates)
    }

    /// 접수를 다시 연다.
    pub fn resume_intake(ctx: Context<AdminCampaign>) -> Result<()> {
        instructions::admin::handle_resume_intake(ctx)
    }

    /// 캠페인을 최종 종료한다. 접수 중지 후 정산 유예 시간이 지나야 한다.
    pub fn close_campaign(ctx: Context<AdminCampaign>) -> Result<()> {
        instructions::admin::handle_close_campaign(ctx)
    }

    /// 종료된 캠페인의 남은 예산을 회수한다.
    pub fn withdraw_remainder(ctx: Context<WithdrawRemainder>, amount: u64) -> Result<()> {
        instructions::admin::handle_withdraw_remainder(ctx, amount)
    }

    /// 종료된 캠페인의 지급 기록을 닫고 계정 생성 비용을 돌려받는다 (선택 사항).
    pub fn close_receipt(ctx: Context<CloseReceipt>) -> Result<()> {
        instructions::admin::handle_close_receipt(ctx)
    }

    /// 수거 확인된 반납 건을 정산한다. 품목별 단가 × 개수를 수령자에게 보낸다.
    pub fn settle_returns<'info>(
        ctx: Context<'info, SettleReturns<'info>>,
        items: Vec<ReturnItem>,
        expected_total: u64,
    ) -> Result<()> {
        instructions::settle::handle_settle_returns(ctx, items, expected_total)
    }
}
