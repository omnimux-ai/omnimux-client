export type AccountSeatStatus = 'active' | 'frozen' | 'unactivated';

export interface AccountSeatView {
  id?: number;
  status: AccountSeatStatus;
  expires_at?: string;
  grace_until?: string;
  swap_count?: number;
  swaps_remaining?: number;
  can_renew?: boolean;
  renew_blocked_reason?: string;
  price_credits?: number;
}

export interface VacantSeatView {
  id?: number;
  expires_at?: string;
  swaps_remaining?: number;
  same_account_only?: boolean;
}

export interface SeatsSummaryView {
  billing_mode: 'off' | 'seat';
  seats_purchased?: number;
  seats_occupied?: number;
  seats_vacant?: number;
  seats_cap?: number;
  next_expiry?: string;
  seat_price_usd?: number;
  seat_price_credits?: number;
  wallet_ok?: boolean;
  grandfather_until?: string;
  max_validity_days?: number;
  max_swaps_per_window?: number;
  grace_days?: number;
  vacant_seats: VacantSeatView[];
}

export declare const SOCIAL_SEAT_CODES: Readonly<{
  QUOTA: 'SOCIAL_SEAT_QUOTA';
  CAP: 'SOCIAL_SEAT_CAP';
  EXPIRED: 'SOCIAL_SEAT_EXPIRED';
  RENEW_LIMIT: 'SOCIAL_SEAT_RENEW_LIMIT';
  SWAP_LIMIT: 'SOCIAL_SEAT_SWAP_LIMIT';
}>;

export declare function isSocialSeatCode(value: unknown): boolean;
export declare function isSocialSeatConflictCode(value: unknown): boolean;
export declare function pickAccountSeat(raw: unknown): AccountSeatView | undefined;
export declare function pickSeatsSummary(raw: unknown): SeatsSummaryView | null;
export declare function isSeatFrozen(seat: unknown): boolean;
export declare function seatUnusableReason(seat: unknown): 'seatExpired' | 'seatUnactivated' | '';
export declare function formatSeatDate(value: unknown): string;
export declare function computeSeatRenewPreview(
  rawSeat: unknown,
  nowMs?: number,
  days?: number,
): { fromDate: string; toDate: string };
export declare function seatGraceDaysRemaining(rawSeat: unknown, nowMs?: number): number | null;
export declare function parseSocialSeatTag(
  rawText: string,
): { message: string; code: string; need_credits?: number; max_validity_days?: number } | null;
export declare function extractSocialSeatError(
  source: unknown,
): { code: string; message: string; need_credits?: number; max_validity_days?: number } | null;
