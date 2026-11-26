use anchor_lang::prelude::*;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};

use crate::errors::VaultError;
use crate::events::*;
use crate::state::*;

// ---------------------------------------------------------------------------
// 캠페인 생성
// ---------------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(campaign_id: u64)]
pub struct InitializeCampaign<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        init,
        payer = authority,
        space = 8 + Campaign::INIT_SPACE,
        seeds = [CAMPAIGN_SEED, authority.key().as_ref(), &campaign_id.to_le_bytes()],
        bump,
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(
        init,
        payer = authority,
        seeds = [VAULT_SEED, campaign.key().as_ref()],
        bump,
        token::mint = mint,
        token::authority = campaign,
        token::token_program = token_program,
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handle_initialize_campaign(
    ctx: Context<InitializeCampaign>,
    campaign_id: u64,
    settler: Pubkey,
    rates: [u64; MAX_ITEM_TYPES],
    settle_grace_secs: i64,
) -> Result<()> {
    require!(rates.iter().any(|r| *r > 0), VaultError::NoRates);
    require!(settle_grace_secs >= 0, VaultError::InvalidGracePeriod);

    let campaign = &mut ctx.accounts.campaign;
    campaign.authority = ctx.accounts.authority.key();
    campaign.settler = settler;
    campaign.mint = ctx.accounts.mint.key();
    campaign.vault = ctx.accounts.vault.key();
    campaign.campaign_id = campaign_id;
    campaign.rates = rates;
    campaign.status = CampaignStatus::Active;
    campaign.settle_grace_secs = settle_grace_secs;
    campaign.intake_paused_at = 0;
    campaign.total_deposited = 0;
    campaign.total_paid = 0;
    campaign.returns_by_type = [0; MAX_ITEM_TYPES];
    campaign.bump = ctx.bumps.campaign;
    campaign.vault_bump = ctx.bumps.vault;

    emit!(CampaignInitialized {
        campaign: campaign.key(),
        authority: campaign.authority,
        settler,
        mint: campaign.mint,
        vault: campaign.vault,
        campaign_id,
        rates,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// 예산 예치 (후원사 누구나)
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct Deposit<'info> {
    pub depositor: Signer<'info>,

    #[account(mut, has_one = mint, has_one = vault)]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = mint,
        token::authority = depositor,
        token::token_program = token_program,
    )]
    pub depositor_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handle_deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
    require!(amount > 0, VaultError::ZeroAmount);
    require!(
        ctx.accounts.campaign.status != CampaignStatus::Closed,
        VaultError::CampaignClosed
    );

    token_interface::transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.depositor_token_account.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.vault.to_account_info(),
                authority: ctx.accounts.depositor.to_account_info(),
            },
        ),
        amount,
        ctx.accounts.mint.decimals,
    )?;

    let campaign = &mut ctx.accounts.campaign;
    campaign.total_deposited = campaign
        .total_deposited
        .checked_add(amount)
        .ok_or(VaultError::MathOverflow)?;

    ctx.accounts.vault.reload()?;
    emit!(Deposited {
        campaign: ctx.accounts.campaign.key(),
        depositor: ctx.accounts.depositor.key(),
        amount,
        vault_balance: ctx.accounts.vault.amount,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// 기기 등록·변경
// ---------------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(device_key: Pubkey)]
pub struct RegisterDevice<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(has_one = authority @ VaultError::Unauthorized)]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(
        init,
        payer = authority,
        space = 8 + Device::INIT_SPACE,
        seeds = [DEVICE_SEED, campaign.key().as_ref(), device_key.as_ref()],
        bump,
    )]
    pub device: Box<Account<'info, Device>>,

    pub system_program: Program<'info, System>,
}

pub fn handle_register_device(
    ctx: Context<RegisterDevice>,
    device_key: Pubkey,
    payout_limit: u64,
) -> Result<()> {
    require!(
        ctx.accounts.campaign.status != CampaignStatus::Closed,
        VaultError::CampaignClosed
    );

    let device = &mut ctx.accounts.device;
    device.campaign = ctx.accounts.campaign.key();
    device.device_key = device_key;
    device.active = true;
    device.payout_limit = payout_limit;
    device.total_paid = 0;
    device.returns_by_type = [0; MAX_ITEM_TYPES];
    device.bump = ctx.bumps.device;

    emit!(DeviceUpdated {
        campaign: device.campaign,
        device_key,
        active: true,
        payout_limit,
    });
    Ok(())
}

#[derive(Accounts)]
pub struct UpdateDevice<'info> {
    pub authority: Signer<'info>,

    #[account(has_one = authority @ VaultError::Unauthorized)]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(
        mut,
        seeds = [DEVICE_SEED, campaign.key().as_ref(), device.device_key.as_ref()],
        bump = device.bump,
        has_one = campaign,
    )]
    pub device: Box<Account<'info, Device>>,
}

pub fn handle_update_device(
    ctx: Context<UpdateDevice>,
    active: bool,
    payout_limit: u64,
) -> Result<()> {
    let device = &mut ctx.accounts.device;
    device.active = active;
    device.payout_limit = payout_limit;

    emit!(DeviceUpdated {
        campaign: device.campaign,
        device_key: device.device_key,
        active,
        payout_limit,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// 캠페인 운영: 승인 서버 교체, 접수 중지·재개, 최종 종료
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct AdminCampaign<'info> {
    pub authority: Signer<'info>,

    #[account(mut, has_one = authority @ VaultError::Unauthorized)]
    pub campaign: Box<Account<'info, Campaign>>,
}

pub fn handle_set_settler(ctx: Context<AdminCampaign>, new_settler: Pubkey) -> Result<()> {
    ctx.accounts.campaign.settler = new_settler;
    Ok(())
}

/// 신규 접수 중지. 이미 수거한 건은 계속 정산할 수 있다.
pub fn handle_pause_intake(ctx: Context<AdminCampaign>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let campaign = &mut ctx.accounts.campaign;
    require!(
        campaign.status == CampaignStatus::Active,
        VaultError::InvalidStatus
    );
    campaign.status = CampaignStatus::IntakePaused;
    campaign.intake_paused_at = now;
    emit_status(campaign, now);
    Ok(())
}

/// 품목별 단가 변경. 신규 접수를 중지한 상태에서만 할 수 있다.
/// 접수 중에 바꾸면 화면에 안내한 금액과 지급액이 달라질 수 있기 때문이다.
/// 순서: pause_intake → 대기 중인 건 정산 → update_rates → resume_intake.
pub fn handle_update_rates(ctx: Context<AdminCampaign>, rates: [u64; MAX_ITEM_TYPES]) -> Result<()> {
    let campaign = &mut ctx.accounts.campaign;
    require!(
        campaign.status == CampaignStatus::IntakePaused,
        VaultError::InvalidStatus
    );
    require!(rates.iter().any(|r| *r > 0), VaultError::NoRates);
    campaign.rates = rates;
    emit!(RatesUpdated {
        campaign: campaign.key(),
        rates,
        timestamp: Clock::get()?.unix_timestamp,
    });
    Ok(())
}

pub fn handle_resume_intake(ctx: Context<AdminCampaign>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let campaign = &mut ctx.accounts.campaign;
    require!(
        campaign.status == CampaignStatus::IntakePaused,
        VaultError::InvalidStatus
    );
    campaign.status = CampaignStatus::Active;
    campaign.intake_paused_at = 0;
    emit_status(campaign, now);
    Ok(())
}

/// 최종 종료. 접수 중지 후 정산 유예 시간이 지나야 한다. 되돌릴 수 없다.
pub fn handle_close_campaign(ctx: Context<AdminCampaign>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let campaign = &mut ctx.accounts.campaign;
    require!(
        campaign.status == CampaignStatus::IntakePaused,
        VaultError::InvalidStatus
    );
    let closable_at = campaign
        .intake_paused_at
        .checked_add(campaign.settle_grace_secs)
        .ok_or(VaultError::MathOverflow)?;
    require!(now >= closable_at, VaultError::GracePeriodNotElapsed);
    campaign.status = CampaignStatus::Closed;
    emit_status(campaign, now);
    Ok(())
}

fn emit_status(campaign: &Account<Campaign>, timestamp: i64) {
    emit!(CampaignStatusChanged {
        campaign: campaign.key(),
        status: campaign.status,
        timestamp,
    });
}

// ---------------------------------------------------------------------------
// 종료 후 남은 예산 회수
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct WithdrawRemainder<'info> {
    pub authority: Signer<'info>,

    #[account(
        has_one = authority @ VaultError::Unauthorized,
        has_one = mint,
        has_one = vault,
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = mint,
        token::token_program = token_program,
    )]
    pub destination: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
}

pub fn handle_withdraw_remainder(ctx: Context<WithdrawRemainder>, amount: u64) -> Result<()> {
    require!(amount > 0, VaultError::ZeroAmount);
    let campaign = &ctx.accounts.campaign;
    // 운영 중에는 볼트에서 임의로 꺼낼 수 없다.
    require!(
        campaign.status == CampaignStatus::Closed,
        VaultError::InvalidStatus
    );
    require!(
        ctx.accounts.vault.amount >= amount,
        VaultError::InsufficientVaultBalance
    );

    let campaign_id_bytes = campaign.campaign_id.to_le_bytes();
    let campaign_bump = [campaign.bump];
    let signer_seeds: &[&[&[u8]]] = &[&[
        CAMPAIGN_SEED,
        campaign.authority.as_ref(),
        &campaign_id_bytes,
        &campaign_bump,
    ]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.vault.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
                authority: ctx.accounts.campaign.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
        ctx.accounts.mint.decimals,
    )?;

    emit!(RemainderWithdrawn {
        campaign: ctx.accounts.campaign.key(),
        destination: ctx.accounts.destination.key(),
        amount,
    });
    Ok(())
}

// ---------------------------------------------------------------------------
// 종료 후 Receipt 정리 (계정 생성 비용 회수, 선택 사항)
// ---------------------------------------------------------------------------

#[derive(Accounts)]
pub struct CloseReceipt<'info> {
    #[account(mut)]
    pub settler: Signer<'info>,

    #[account(has_one = settler @ VaultError::UnauthorizedSettler)]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(mut, has_one = campaign, close = settler)]
    pub receipt: Box<Account<'info, Receipt>>,
}

/// 최종 종료된 캠페인의 Receipt를 닫고 보증금(rent)을 승인 서버로 돌려받는다.
/// 종료 후에는 정산이 영구히 막히므로 Receipt가 없어져도 중복 지급이 생기지 않는다.
pub fn handle_close_receipt(ctx: Context<CloseReceipt>) -> Result<()> {
    require!(
        ctx.accounts.campaign.status == CampaignStatus::Closed,
        VaultError::InvalidStatus
    );
    Ok(())
}
