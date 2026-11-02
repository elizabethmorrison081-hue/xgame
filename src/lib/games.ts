/** Display names for the game ids used in game_rounds (round results) and the lobby feed. */
export const GAME_NAMES: Record<string, string> = {
  aviator: 'Aviator',
  red_or_black: 'Red or Black',
  bottle_flip: 'Bottle Flip',
};

export type GamesOverview = {
  top_win_today: { amount: number; game: string } | null;
  aviator_last: number | null;
  aviator_peak_hour: number | null;
};
