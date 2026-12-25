import type { BotStyle } from './types';

export const LEGENDARY_BOT_PROFILES: ReadonlyArray<{ name: string; style: BotStyle }> = [
  { name: 'Phil Ivey', style: 'balanced' },
  { name: 'Tom Dwan', style: 'loose-aggressive' },
  { name: 'Daniel Negreanu', style: 'calling-station' },
  { name: 'Phil Hellmuth', style: 'nit' },
  { name: 'Doyle Brunson', style: 'tight-aggressive' },
  { name: 'Patrik Antonius', style: 'tight-aggressive' },
  { name: 'Fedor Holz', style: 'balanced' },
  { name: 'Stu Ungar', style: 'aggressive' },
];
