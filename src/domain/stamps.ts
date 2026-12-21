export interface Balance {
  stamps: number;
  rewards_available: number;
}

/** One more stamp. When the card is full the stamps start again and the customer gets one reward. */
export function addStamp(balance: Balance, stampsRequired: number): Balance {
  const stamps = balance.stamps + 1;
  if (stamps < stampsRequired) return { stamps, rewards_available: balance.rewards_available };
  return { stamps: stamps - stampsRequired, rewards_available: balance.rewards_available + 1 };
}

/** Takes back one stamp. A stamp that had completed a reward still unused takes the reward back too. */
export function removeStamp(balance: Balance, stampsRequired: number): Balance {
  if (balance.stamps > 0) return { stamps: balance.stamps - 1, rewards_available: balance.rewards_available };
  if (balance.rewards_available > 0) {
    return { stamps: stampsRequired - 1, rewards_available: balance.rewards_available - 1 };
  }
  return balance;
}
