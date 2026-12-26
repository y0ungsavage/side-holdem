# SideHoldem Privacy Policy

**Effective Date:** December 26, 2026

SideHoldem is an open-source, zero-server browser extension for playing simulated Texas Hold'em in your browser's side panel.

## 1. No Developer Servers, Analytics, Tracking, or Ads

- SideHoldem does **not** operate any backend server, account system, or database.
- SideHoldem does **not** collect, log, sell, or share personal data, browsing history, cookies, or telemetry.
- SideHoldem contains **no** third-party analytics, advertising SDKs, or remote code loading.
- SideHoldem does **not** access or read any webpage content (it requests only `sidePanel` and `storage` permissions, with zero `host_permissions` and zero content scripts).

## 2. On-Device Local Storage (`chrome.storage.local`)

All persistent state is stored strictly locally on your device using `chrome.storage.local` (with `localStorage` fallback during local development):

| Storage Key | Purpose |
| --- | --- |
| `side_holdem_settings_v1` | User preferences: chosen display nickname, game variant, format, seat count, blind/stack preset, Squid Game / Run It Twice / sound toggles. |
| `side_holdem_active_table_v1` | Temporary Solo table snapshot used to preserve an in-progress Solo game when popping out to a standalone window or docking back to the side panel. Deleted automatically when leaving the table. |
| `side_holdem_career_stats_v1` | Local play-money statistics (hands played, wins, net virtual points, hand history). Can be cleared at any time via **Stats -> Career -> Reset Career Stats**. |
| `side_holdem_locale_v1` | Selected UI language (`zh-CN` or `en`). |
| `side_holdem_tutorial_progress_v1` | Completed Poker Academy tutorial lessons. |

You can delete all locally stored data at any time by clearing extension storage or uninstalling the extension.

## 3. Peer-to-Peer (P2P) Multiplayer Networking

Solo vs. AI mode runs 100% offline with zero network connections.

Only when you explicitly create or join a **Play with Friends** multiplayer room:

- **Signaling & Discovery:** SideHoldem connects directly from your browser to public WebSocket signaling relays (public Nostr relays and public MQTT-over-WebSocket brokers) and public STUN servers solely to exchange WebRTC session descriptions (SDP) and ICE candidates so players in the same 4-character room can establish a direct peer-to-peer connection. No game hands, cards, or actions are sent to any developer server.
- **Direct WebRTC DataChannel:** Once peers connect, gameplay messages (your chosen nickname, ephemeral session player ID, game actions, quick emotes, and redacted table state) are exchanged directly between players over encrypted WebRTC DataChannels.
- **IP Address & Nickname Notice:** As with any direct WebRTC connection, establishing a peer-to-peer link necessarily exposes your network IP address to STUN servers and the friends you connect with in that room. Please do not enter sensitive personal information as your nickname.

## 4. Play-Money Only (No Real-Money Gambling)

SideHoldem uses **virtual play-money points only**. There are no deposits, in-app purchases, real-money wagers, withdrawals, or cash-outs, and virtual points have zero real-world monetary value.

## 5. Open Source & Contact

SideHoldem's source code is publicly auditable at:
https://github.com/y0ungsavage/side-holdem

For privacy questions or issues, please open an issue on the GitHub repository.
