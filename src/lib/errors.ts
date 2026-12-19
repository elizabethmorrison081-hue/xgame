// Database functions and API routes fail with short codes; these are the messages players see.
const MESSAGES: Record<string, string> = {
  insufficient_funds: 'Not enough balance for that.',
  stake_out_of_range: 'That stake is outside the limits for this game.',
  already_claimed: 'Already claimed today.',
  task_incomplete: 'Finish the task first.',
  task_locked: 'This task is not available yet.',
  task_not_found: 'This task is no longer available.',
  check_in_unavailable: 'Check-in is not available right now.',
  invalid_code: 'That code is not valid.',
  code_used: 'You have already used this code.',
  code_expired: 'That code has expired.',
  code_exhausted: 'That code has been fully redeemed.',
  not_eligible: 'Not enough verified friends yet.',
  amount_out_of_range: 'That amount is outside the allowed range.',
  invalid_phone: 'Enter a valid mobile number.',
  invalid_method: 'Choose a payment method.',
  method_unavailable: 'This payment method is not available right now.',
  too_many_open_deposits: 'Finish or cancel your open deposit requests first.',
  invalid_network: 'Choose a network.',
  invalid_reference: 'Enter the transaction ID from your payment.',
  reference_used: 'That transaction ID has already been submitted.',
  deposit_not_open: 'This deposit request is no longer open.',
  invalid_destination: 'Check the number or address you are withdrawing to.',
  crypto_amount_too_small: 'After the fees that is less than 1 USDT. Withdraw a larger amount.',
  withdrawal_sending: 'This withdrawal is already on its way and can no longer be changed.',
  address_mismatch: 'Your deposit address could not be checked. Please contact support.',
  not_configured: 'Automatic USDT is not set up on the server yet.',
  keys_changed: 'The deposit wallet changed on the server. Every automatic job is stopped until it is fixed.',
  deposit_required: 'Make your first deposit before withdrawing.',
  too_many_pending: 'You already have the most withdrawals allowed waiting to be processed. Wait for one to be paid first.',
  withdrawals_paused: 'Withdrawals are paused for now. Please try again later.',
  withdrawals_held: 'Withdrawals are on hold for your account. Please contact support.',
  withdraw_method_paused: 'Withdrawals to this payout method are paused for now. Try again later or change your payout account.',
  account_too_new: 'Your account is too new to withdraw yet. Please try again a little later.',
  withdraw_cooldown: 'You withdrew a short while ago. Please wait a little before the next one.',
  daily_withdraw_count: "You've made the most withdrawals allowed today. Try again tomorrow.",
  daily_withdraw_amount: 'That would go over the daily withdrawal limit. Try a smaller amount or come back tomorrow.',
  withdrawal_not_pending: 'This withdrawal is already being processed.',
  invalid_payer_name: 'Enter the name on the mobile money account (2 to 60 letters).',
  payout_account_missing: 'Add the account you want your withdrawals sent to first.',
  withdrawals_closed: 'Withdrawals are closed right now. Please come back during withdrawal hours.',
  bonus_locked: 'Part of your balance is bonus money that has to be played before it can be withdrawn.',
  withdrawal_pending: 'A withdrawal is still waiting. The payout account can be changed once it is processed.',
  payout_recently_changed:
    'Your payout account was changed recently. For your safety, withdrawals to it open a little later.',
  sms_not_open: 'That SMS has already been used.',
  untrusted_sender: "This SMS is from a sender you don't trust. Trust the sender first, or match it to a deposit by hand.",
  invalid_status: 'Choose a valid status.',
  invalid_role: 'Choose a valid role.',
  cannot_change_self: "You can't suspend or demote your own account.",
  user_not_found: 'Player not found.',
  note_required: 'Add a short note (3 to 200 characters) for the ledger.',
  invalid_setting: 'Unknown setting.',
  invalid_setting_value: 'That value is not valid for this setting.',
  event_not_found: 'That record no longer exists.',
  slot_busy: 'You already have a bet in this panel.',
  cannot_cancel: 'Too late to cancel: the plane has taken off.',
  not_flying: 'The round has not started yet.',
  too_late: 'The plane flew away before your cash-out arrived.',
  not_active: 'This bet is no longer active.',
  bet_not_found: 'Bet not found.',
  invalid_slot: 'Something went wrong with this bet panel.',
  invalid_auto_cashout: 'Auto cash-out must be between 1.01x and 1000x.',
  invalid_pick: 'Pick red or black.',
  invalid_flip: 'That flick was too soft to count.',
  pool_not_found: 'This pool is closed.',
  below_min_stake: 'That is below the minimum stake for this pool.',
  above_max_stake: 'That is above the maximum stake for this pool.',
  pool_full: 'This pool is full.',
  nothing_to_harvest: 'Nothing to harvest yet.',
  plan_not_found: 'This plan is no longer available.',
  plan_closed: 'This plan is not open for buying yet.',
  plan_limit_reached: 'You have bought this plan as many times as it allows.',
  plan_in_use: 'Players have bought this plan, so it can only be hidden, not deleted.',
  invalid_plan_name: 'Give the plan a name of 2 to 40 characters.',
  game_paused: 'This game is paused for now. Please try again later.',
  play_held: 'Playing is on hold for your account. Please contact support.',
  game_not_found: 'That game no longer exists.',
  maintenance: 'XGAME is down for maintenance. Please try again in a little while.',
  signups_paused: 'New sign-ups are paused for now. Please try again later.',
  forbidden: 'Admins only.',
  owner_only: 'Only the owner can make, change or remove admins, or change another admin.',
  support_admin_no_money: 'Money is for the owner and main admins only.',
  main_admin_only: 'Only the owner and main admins can do this.',
  invalid_switch: 'Unknown switch.',
  admin_reauth_required: 'For your safety, log in again to keep using Admin.',
  cannot_change_own_role: "You can't change your own role.",
  last_admin: 'At least one admin must remain.',
  cannot_sign_out_self: 'To sign yourself out, use Log out.',
  invalid_task: 'Check the task: title, reward, goal and type.',
  too_many_attempts: 'Too many attempts. Please wait a few minutes and try again.',
  not_pending: 'Already processed.',
  device_not_verified: 'Still checking this device. Try again in a moment.',
  device_taken: 'This device is already linked to another XGAME account. Only one account is allowed per device.',
  network_limit: 'Too many accounts were created from this network today. Try again tomorrow or use another connection.',
  country_mismatch:
    "Sign up with a phone number from the country you're in. If you're using a VPN or proxy, turn it off and try again.",
  device_unidentified:
    "We couldn't recognise this device. Turn off strict privacy or anti-fingerprinting settings and try again.",
  automated: 'Automated browsers are not allowed.',
  account_suspended: 'This account is suspended. Contact support.',
  profile_missing: 'No XGAME account was found for this login. Please sign up.',
  not_authenticated: 'Please log in again.',
  session_missing: 'Please log in again.',
  session_revoked: 'You were logged out of this device. Please log in again.',
  signed_out: 'You have been logged out.',
  phone_taken: 'An account with this phone number already exists. Log in instead.',
  weak_password: 'Use a stronger password with at least 8 characters.',
  password_mismatch: 'The passwords do not match.',
  invalid_name: 'Enter your name (2 to 60 characters).',
  invalid_country: 'Choose your country.',
  invalid_request: 'Something was missing from the form. Please try again.',
  invalid_credentials: 'Wrong phone number or password.',
  server_not_configured: 'Accounts are not set up on the server yet (SUPABASE_SECRET_KEY is missing).',
  database_not_ready:
    'The database needs an update. Run the newest files in supabase/migrations in the Supabase SQL Editor, then try again.',
  server_error: 'Something went wrong. Please try again.',
  network_error: 'Network problem. Check your connection and try again.',
  device_check_failed: "We couldn't check this device. Please try again.",
};

/** The message for a code. Own keys only, so codes like '__proto__' or 'constructor' get the generic one. */
function messageOf(code: string): string {
  return Object.hasOwn(MESSAGES, code) ? MESSAGES[code] : MESSAGES.server_error;
}

export class ApiError extends Error {
  constructor(public code: string) {
    super(messageOf(code));
    this.name = 'ApiError';
  }
}

export function errorCode(error: unknown): string {
  if (error instanceof ApiError) return error.code;
  return 'server_error';
}

export function friendlyMessage(codeOrError: unknown): string {
  if (typeof codeOrError === 'string') return messageOf(codeOrError);
  if (codeOrError instanceof ApiError) return codeOrError.message;
  return MESSAGES.server_error;
}
