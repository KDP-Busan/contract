use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Signer is not the campaign authority")]
    Unauthorized,
    #[msg("Signer is not the campaign settler")]
    UnauthorizedSettler,
    #[msg("At least one item type must have a non-zero rate")]
    NoRates,
    #[msg("Grace period must not be negative")]
    InvalidGracePeriod,
    #[msg("Amount must be greater than zero")]
    ZeroAmount,
    #[msg("Campaign is closed")]
    CampaignClosed,
    #[msg("Campaign is not accepting returns in its current status")]
    InvalidStatus,
    #[msg("Settlement grace period has not elapsed yet")]
    GracePeriodNotElapsed,
    #[msg("Device is not active")]
    DeviceInactive,
    #[msg("Device payout limit exceeded")]
    DeviceLimitExceeded,
    #[msg("Settlement must contain at least one return")]
    EmptyBatch,
    #[msg("Too many returns in one settlement")]
    BatchTooLarge,
    #[msg("Item type is not supported by this campaign")]
    UnsupportedItemType,
    #[msg("Computed total does not match the expected total")]
    TotalMismatch,
    #[msg("Vault balance is not enough for this settlement")]
    InsufficientVaultBalance,
    #[msg("Number of receipt accounts does not match the number of returns")]
    ReceiptAccountMismatch,
    #[msg("Receipt account does not match the return id")]
    InvalidReceiptAccount,
    #[msg("This return id has already been settled")]
    ReturnAlreadySettled,
    #[msg("Math overflow")]
    MathOverflow,
}
