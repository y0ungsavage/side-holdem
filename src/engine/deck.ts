import type { Card, GameVariant, Rank, Rng, Suit } from './types';

export const SUITS: readonly Suit[] = ['spades', 'hearts', 'diamonds', 'clubs'] as const;

export const RANKS: readonly Rank[] = [
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'T',
  'J',
  'Q',
  'K',
  'A',
] as const;

export const SHORT_DECK_RANKS: readonly Rank[] = [
  '6',
  '7',
  '8',
  '9',
  'T',
  'J',
  'Q',
  'K',
  'A',
] as const;

const SUIT_TO_CODE: Record<Suit, string> = {
  spades: 's',
  hearts: 'h',
  diamonds: 'd',
  clubs: 'c',
};


export function getRanksForVariant(variant: GameVariant = 'standard'): readonly Rank[] {
  return variant === 'short_deck' ? SHORT_DECK_RANKS : RANKS;
}

export function createDeck(variant: GameVariant = 'standard'): Card[] {
  const ranks = getRanksForVariant(variant);
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (const rank of ranks) {
      deck.push({ rank, suit });
    }
  }
  return deck;
}

// CHANGED: Reject the incomplete range so each remaining card is equally likely.
function randomIndex(size: number): number {
  const limit = 2 ** 32 - (2 ** 32 % size);
  const sample = new Uint32Array(1);
  do {
    crypto.getRandomValues(sample);
  } while (sample[0] >= limit);
  return sample[0] % size;
}

export function shuffleDeck(deck: readonly Card[], rng?: Rng): Card[] { // CHANGED
  const copy = deck.map((c) => ({ ...c }));
  for (let i = copy.length - 1; i > 0; i--) {
    const j = rng ? Math.floor(rng() * (i + 1)) : randomIndex(i + 1); // CHANGED
    const tmp = copy[i];
    copy[i] = copy[j];
    copy[j] = tmp;
  }
  return copy;
}

export function cardToCode(card: Card): string {
  return `${card.rank}${SUIT_TO_CODE[card.suit]}`;
}


export function rankToValue(rank: Rank): number {
  return RANKS.indexOf(rank) + 2; // 2..14
}
