<h1 align="center">SideHoldem</h1>

<p align="center">
  <b>Texas Hold'em in your browser's side panel.</b><br />
  No servers, no sign-up, no real money. Just deal in.
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/mojmmoblegpabalcamdakhoffpddgidp">
    <img src="https://img.shields.io/badge/Chrome_Web_Store-Install-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Install from Chrome Web Store" />
  </a>
</p>

<p align="center">
  <img src="./docs/demo-hero.gif" alt="SideHoldem v0.7.2 demo: side-panel lobby, Shark AI table with Check badges, best-five showdown highlights, and 3-tab SVG profit curve & ranked ledger" width="840" />
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/mojmmoblegpabalcamdakhoffpddgidp"><b>Chrome Web Store</b></a> ·
  <a href="https://github.com/y0ungsavage/side-holdem/releases/latest">Releases</a> ·
  <a href="#install">Install</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#development">Development</a>
</p>

> **Play-money only.** Every chip is a virtual point. There are no deposits, purchases, withdrawals, or cash-out, and points are worth nothing outside the game.

---

## Install

### Chrome Web Store (Recommended)

**One click, no setup.**

1. Open [SideHoldem on the Chrome Web Store](https://chromewebstore.google.com/detail/mojmmoblegpabalcamdakhoffpddgidp) and click **Add to Chrome**.
2. Click the SideHoldem icon in your toolbar to deal in.

Works on both **Chrome** and **Edge** (Edge installs directly from the Chrome Web Store; an official Edge Add-ons listing is coming soon). The extension asks for two permissions only: `sidePanel` and `storage`.

### Pre-built ZIP (GitHub Releases)

Prefer to sideload without a store? **No Node.js needed. About 30 seconds.**

1. Download the latest `side-holdem-v*.zip` from [Releases](https://github.com/y0ungsavage/side-holdem/releases/latest) and unzip it.
2. Open `chrome://extensions` (or `edge://extensions`) and turn on **Developer mode**.
3. Click **Load unpacked**, pick the unzipped folder, then click the SideHoldem icon in your toolbar.

### Build from source

Want to build it locally or hack on the code? See [Development](#development) to clone, run `npm run build`, and load `dist/` with **Load unpacked**.

## Features

### Play your way
- **Solo vs AI.** Fully offline. Empty seats fill with eight AI pros modeled on poker legends (Ivey, Dwan, Negreanu, Hellmuth, and more). They read position, pot odds, and equity, and they never peek at your cards.
- **Play with friends.** Create a room, share the 4-character code, and you're in. No accounts.
- **Side panel or pop-out window.** Play docked beside your tabs, or pop the table out into a centered window and dock it back with one click.
- **English or Chinese.** Switch language any time in Settings.

### Formats
- **Standard Hold'em** (52 cards, 5–9 players) or **Short Deck 6+** (36 cards, 3–9 players; `A-6-7-8-9` is a straight and a flush beats a full house).
- **Tournament** with deep stacks and blinds rising every 10 hands, or **Cash** with rebuys between hands.
- **Squid Game** side mode: win a pot to earn a safe token; the last player without one pays every safe player `2×BB`.

### At the table
- **Run It Twice by vote.** When players are all-in with cards still to come, everyone involved votes. The board runs twice only if all agree.
- **No spoilers.** Payouts, winner banners, and eliminations wait until the last card has finished flipping.
- **See why you won.** At showdown the winning five cards light up, unused cards dim, and the hand name appears for each board.
- **Readable at 360px.** Large dual boards, a high-contrast pot, and banners that never cover seats or buttons.
- **Table comforts.** Pre-action buttons, a hand log with a net-zero session ledger, a hand-rankings cheat sheet, rabbit hunt, and synthesized sound with a mute toggle.
- **Online extras.** A 25-second turn timer, show cards, and quick emotes, all limited to multiplayer so solo tables stay calm.

### Learn as you go
A built-in **Poker Academy** walks you through hand rankings, a short quiz, and three practice hands with a coach that explains each decision.

## How it works

**Zero backend.** Solo games run entirely in your browser. Multiplayer uses WebRTC peer-to-peer connections via [`trystero`](https://github.com/dmotz/trystero); public Nostr relays are used only to help peers find each other.

**Host-authoritative.** The host holds the deck and full game state. Guests send actions; the host validates them and sends each player a snapshot with opponents' hole cards and the deck stripped out. If a guest drops mid-hand, an AI takes their seat so the game keeps going.

**Clear connection errors.** If joining fails, SideHoldem tells you why (relay unreachable, room not found, peer connection blocked, or host disconnected) and offers a one-click retry.

> Strict corporate firewalls and some VPNs block direct peer-to-peer traffic. If you can't connect, try turning the VPN off or switching to a network that allows UDP.

**Pure engine.** `src/engine/` is plain TypeScript with no React, DOM, Chrome, or network imports. It handles side pots, short all-ins (TDA-style reopening rules), Short Deck rankings, and point conservation, and runs the same in Node, the browser, and tests.

<details>
<summary><b>Project layout</b></summary>

```text
side-holdem/
├── docs/demo-hero.gif         # README v0.7.2 hero demo
├── public/
│   ├── manifest.json          # MV3 manifest: sidePanel + storage only
│   ├── background.js          # Opens the side panel; creates and focuses the pop-out window
│   └── icons/
└── src/
    ├── engine/                # Pure TS rules engine, evaluator, side pots, AI
    ├── network/               # WebRTC rooms and per-player state redaction
    ├── store/                 # Zustand game store, P2P sync, timers
    ├── i18n/                  # English and Chinese dictionaries
    ├── lib/                   # Storage, pop-out window, hand-rank labels
    ├── audio/                 # Web Audio sound synthesis
    └── components/            # Lobby, table, cards, chips, academy, modals
```

</details>

## Development

**Requirements:** Node.js 18+ and npm.

```bash
git clone https://github.com/y0ungsavage/side-holdem.git
cd side-holdem
npm install
npm run build      # outputs the extension to dist/
```

Load `dist/` with **Load unpacked**. After pulling changes, rebuild and click **Reload** on the extension card.

| Command | What it does |
| --- | --- |
| `npm run dev` | Vite dev server for UI work (storage falls back to `localStorage`) |
| `npm run typecheck` | Strict TypeScript check |
| `npm test` | Vitest suite: 281 tests across 27 files |
| `npm run build` | Production build into `dist/` |

Chrome APIs such as `chrome.sidePanel` and `chrome.windows` only work in a loaded extension, so test those from `dist/`.

## Privacy

No analytics, ads, cookies, content scripts, host permissions, or remote code. The game only handles your nickname and room code, so please don't use your real name as a nickname.

## Contributing

Issues and pull requests are welcome. A few ground rules:

1. Keep `src/engine/` free of UI, DOM, Chrome, and network code.
2. Don't add permissions, remote scripts, or tracking.
3. Run `npm run typecheck` and `npm test` before opening a PR.

There's no LICENSE file yet, so please open an issue before redistributing or using the project commercially.

---

<p align="center"><sub>SideHoldem is a play-money game made for fun and learning. Please don't use it for real-money gambling.</sub></p>
