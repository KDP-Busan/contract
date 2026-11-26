use anchor_lang::prelude::*;
use anchor_lang::system_program;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};

use crate::errors::VaultError;
use crate::events::ReturnsSettled;
use crate::state::*;

/// 승인 서버가 수거 확인된 반납 건을 묶어 정산한다.
///
/// remaining_accounts: items와 같은 순서로 반납 건마다 Receipt PDA 1개 (writable).
#[derive(Accounts)]
pub struct SettleReturns<'info> {
    /// 승인 서버. Receipt 계정 생성 비용도 낸다.
    #[account(mut)]
    pub settler: Signer<'info>,

    #[account(
        mut,
        has_one = settler @ VaultError::UnauthorizedSettler,
        has_one = mint,
        has_one = vault,
    )]
    pub campaign: Box<Account<'info, Campaign>>,

    #[account(
        mut,
        seeds = [DEVICE_SEED, campaign.key().as_ref(), device.device_key.as_ref()],
        bump = device.bump,
        has_one = campaign,
    )]
    pub device: Box<Account<'info, Device>>,

    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(mut)]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,

    /// CHECK: 보상을 받을 지갑 주소. recipient_token_account의 소유자 확인에만 쓴다.
    pub recipient: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = mint,
        token::authority = recipient,
        token::token_program = token_program,
    )]
    pub recipient_token_account: Box<InterfaceAccount<'info, TokenAccount>>,

    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

pub fn handle_settle_returns<'info>(
    ctx: Context<'info, SettleReturns<'info>>,
    items: Vec<ReturnItem>,
    expected_total: u64,
) -> Result<()> {
    let campaign = &ctx.accounts.campaign;
    let device = &ctx.accounts.device;

    require!(
        campaign.status != CampaignStatus::Closed,
        VaultError::CampaignClosed
    );
    require!(device.active, VaultError::DeviceInactive);
    require!(!items.is_empty(), VaultError::EmptyBatch);
    require!(
        items.len() <= MAX_ITEMS_PER_SETTLE,
        VaultError::BatchTooLarge
    );
    require!(
        ctx.remaining_accounts.len() == items.len(),
        VaultError::ReceiptAccountMismatch
    );

    // 1) 품목별 단가 × 개수로 지급액을 계산한다. 금액은 서버가 아니라 캠페인 규칙이 정한다.
    let mut counts = [0u16; MAX_ITEM_TYPES];
    let mut amounts = [0u64; MAX_ITEM_TYPES];
    let mut total: u64 = 0;
    for item in items.iter() {
        let idx = item.item_type as usize;
        require!(idx < MAX_ITEM_TYPES, VaultError::UnsupportedItemType);
        let rate = campaign.rates[idx];
        require!(rate > 0, VaultError::UnsupportedItemType);
        counts[idx] += 1;
        amounts[idx] = amounts[idx]
            .checked_add(rate)
            .ok_or(VaultError::MathOverflow)?;
        total = total.checked_add(rate).ok_or(VaultError::MathOverflow)?;
    }

    // 화면에 안내한 금액과 실제 지급액이 다르면 지급하지 않는다.
    require!(total == expected_total, VaultError::TotalMismatch);

    let device_paid_after = device
        .total_paid
        .checked_add(total)
        .ok_or(VaultError::MathOverflow)?;
    require!(
        device_paid_after <= device.payout_limit,
        VaultError::DeviceLimitExceeded
    );
    require!(
        ctx.accounts.vault.amount >= total,
        VaultError::InsufficientVaultBalance
    );

    // 2) 반납 건마다 Receipt를 만든다. 이미 있으면 중복 지급이므로 전체를 되돌린다.
    let now = Clock::get()?.unix_timestamp;
    let campaign_key = campaign.key();
    let device_pda = device.key();
    let recipient_key = ctx.accounts.recipient.key();
    let space = 8 + Receipt::INIT_SPACE;
    let rent_lamports = Rent::get()?.minimum_balance(space);

    for (i, (item, receipt_info)) in items.iter().zip(ctx.remaining_accounts.iter()).enumerate() {
        let (expected_key, bump) = Pubkey::find_program_address(
            &[RECEIPT_SEED, device_pda.as_ref(), item.return_id.as_ref()],
            &crate::ID,
        );
        require_keys_eq!(
            receipt_info.key(),
            expected_key,
            VaultError::InvalidReceiptAccount
        );
        if receipt_info.owner != &system_program::ID || !receipt_info.data_is_empty() {
            msg!("return #{} already settled", i);
            return err!(VaultError::ReturnAlreadySettled);
        }

        let bump_seed = [bump];
        let seeds: &[&[u8]] = &[
            RECEIPT_SEED,
            device_pda.as_ref(),
            item.return_id.as_ref(),
            &bump_seed,
        ];
        create_receipt_account(
            &ctx.accounts.settler.to_account_info(),
            receipt_info,
            seeds,
            space,
            rent_lamports,
        )?;

        let receipt = Receipt {
            campaign: campaign_key,
            device: device_pda,
            recipient: recipient_key,
            return_id: item.return_id,
            evidence_hash: item.evidence_hash,
            item_type: item.item_type,
            amount: campaign.rates[item.item_type as usize],
            settled_at: now,
            bump,
        };
        let mut data = receipt_info.try_borrow_mut_data()?;
        let mut writer: &mut [u8] = &mut data;
        receipt.try_serialize(&mut writer)?;
    }

    // 3) 볼트 → 수령자 토큰 계정. Receipt 생성과 같은 트랜잭션이라 함께 성공하거나 함께 되돌아간다.
    let authority_key = campaign.authority;
    let campaign_id_bytes = campaign.campaign_id.to_le_bytes();
    let campaign_bump = [campaign.bump];
    let signer_seeds: &[&[&[u8]]] = &[&[
        CAMPAIGN_SEED,
        authority_key.as_ref(),
        &campaign_id_bytes,
        &campaign_bump,
    ]];
    token_interface::transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.vault.to_account_info(),
                mint: ctx.accounts.mint.to_account_info(),
                to: ctx.accounts.recipient_token_account.to_account_info(),
                authority: ctx.accounts.campaign.to_account_info(),
            },
            signer_seeds,
        ),
        total,
        ctx.accounts.mint.decimals,
    )?;

    // 4) 집계 갱신
    let campaign = &mut ctx.accounts.campaign;
    let device = &mut ctx.accounts.device;
    campaign.total_paid = campaign
        .total_paid
        .checked_add(total)
        .ok_or(VaultError::MathOverflow)?;
    device.total_paid = device_paid_after;
    for idx in 0..MAX_ITEM_TYPES {
        let n = counts[idx] as u64;
        campaign.returns_by_type[idx] = campaign.returns_by_type[idx]
            .checked_add(n)
            .ok_or(VaultError::MathOverflow)?;
        device.returns_by_type[idx] = device.returns_by_type[idx]
            .checked_add(n)
            .ok_or(VaultError::MathOverflow)?;
    }

    ctx.accounts.vault.reload()?;
    emit!(ReturnsSettled {
        campaign: campaign_key,
        device_key: ctx.accounts.device.device_key,
        recipient: recipient_key,
        return_ids: items.iter().map(|it| it.return_id).collect(),
        counts,
        amounts,
        total_amount: total,
        vault_balance: ctx.accounts.vault.amount,
        timestamp: now,
    });

    Ok(())
}

/// Receipt PDA를 만든다. 누군가 그 주소로 미리 SOL을 보내 두어도 생성이 막히지 않게 처리한다.
fn create_receipt_account<'info>(
    payer: &AccountInfo<'info>,
    receipt: &AccountInfo<'info>,
    seeds: &[&[u8]],
    space: usize,
    rent_lamports: u64,
) -> Result<()> {
    let signer: &[&[&[u8]]] = &[seeds];
    let current = receipt.lamports();

    if current == 0 {
        return system_program::create_account(
            CpiContext::new_with_signer(
                system_program::ID,
                system_program::CreateAccount {
                    from: payer.clone(),
                    to: receipt.clone(),
                },
                signer,
            ),
            rent_lamports,
            space as u64,
            &crate::ID,
        );
    }

    let shortfall = rent_lamports.saturating_sub(current);
    if shortfall > 0 {
        system_program::transfer(
            CpiContext::new(
                system_program::ID,
                system_program::Transfer {
                    from: payer.clone(),
                    to: receipt.clone(),
                },
            ),
            shortfall,
        )?;
    }
    system_program::allocate(
        CpiContext::new_with_signer(
            system_program::ID,
            system_program::Allocate {
                account_to_allocate: receipt.clone(),
            },
            signer,
        ),
        space as u64,
    )?;
    system_program::assign(
        CpiContext::new_with_signer(
            system_program::ID,
            system_program::Assign {
                account_to_assign: receipt.clone(),
            },
            signer,
        ),
        &crate::ID,
    )
}
