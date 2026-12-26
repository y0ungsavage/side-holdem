# SideHoldem Store Listing Guide (Chrome Web Store & Microsoft Edge Add-ons)

Ready-to-copy metadata, privacy disclosures, permission justifications, reviewer notes, and asset checklist for submitting **SideHoldem** to Chrome Web Store (CWS) and Microsoft Edge Add-ons.

---

## 1. Store Titles & Short Descriptions

### English (`en`)
- **Name (10 / 75 chars):**
  `SideHoldem`
- **Short Description / Summary (75 / 132 chars):**
  `Zero-server P2P Texas Hold'em side panel game using play-money points only.`

### Simplified Chinese (`zh_CN`)
- **名称 (10 / 75 chars):**
  `SideHoldem`
- **简短说明 (41 / 132 chars):**
  `零服务器侧边栏德州扑克：支持单机 AI 对战、好友 P2P 联机与新手学院（纯积分娱乐，无金钱交易）。`

---

## 2. Full Store Descriptions

### English (`en`)
```text
SideHoldem brings fast, clean Texas Hold'em right into your browser's side panel — no servers, no sign-up, and no real money.

PLAY-MONEY ONLY
Every chip in SideHoldem is a virtual point for entertainment and practice only. There are no deposits, purchases, withdrawals, or cash-outs, and points have zero value outside the game.

KEY FEATURES
• Solo vs. AI (100% Offline): Play anytime against up to 8 AI opponents modeled on classic poker archetypes with position, pot-odds, and equity awareness.
• Play with Friends (Direct P2P): Create a room and share a 4-character code — no accounts or backend servers required. Uses direct WebRTC peer-to-peer connections.
• Side Panel or Pop-Out Window: Keep the table docked beside your tabs, or pop it out into a centered standalone window and dock it back with one click.
• Multiple Formats: Standard Texas Hold'em (52 cards, 5–9 players), Short Deck 6+ (36 cards, 3–9 players; A-6-7-8-9 straight, Flush beats Full House), Tournament mode (blinds up every 10 hands), Ring Game mode (free rebuys), and optional Squid Game side mode.
• Authentic Table UX: Run It Twice voting, best-five winning card highlights, side-pot math, rabbit hunt, quick emotes, check badges, session/career profit curve, ranked points ledger, and synthesized Web Audio sound effects.
• Built-in Poker Academy: Interactive lessons, a free-practice AI coach sandbox, a quick quiz, and a hand-rankings cheat sheet.
• Bilingual: Switch instantly between English and Simplified Chinese.

PRIVACY FIRST
• Zero backend servers, zero analytics, zero ads, and zero webpage access.
• Requests only two permissions: sidePanel and storage.
```

### Simplified Chinese (`zh_CN`)
```text
SideHoldem 让你在浏览器侧边栏随时开一局德州扑克——零服务器、免注册、纯积分娱乐，无任何金钱交易。

纯积分声明
本扩展所有筹码均为虚拟娱乐积分，仅用于休闲与牌技练习。不包含充值、内购、提现或任何现实货币交易，积分在游戏外无任何价值。

核心特性
• 单机 AI 对战（完全离线）：内置最多 8 位不同风格的 AI 对手，具备位置意识与底池赔率决策，随时开局。
• 好友 P2P 联机：创建房间生成 4 位房间号即可邀请好友直连开桌，无需账号，基于 WebRTC 点对点直连。
• 侧边栏 / 独立窗口自由切换：可停靠在网页旁游玩，也可一键弹出独立居中窗口或随时回到侧边栏。
• 丰富玩法：支持标准长牌（52 张，5–9 人）与短牌 6+（36 张，3–9 人；A-6-7-8-9 成顺，同花大于葫芦），支持锦标赛升盲模式、自由补码积分桌与可选鱿鱼游戏玩法。
• 精致桌面体验：全下跑马发两次投票、摊牌最佳 5 张牌高亮、精确边池结算、猎兔、快捷表情、过牌标记、盈亏走势曲线、按净盈亏排名的积分账本与内置合成音效。
• 内置德州学院：包含新手实战教学、AI 导师自由练手沙盒、闪电测验与牌型大小速查。
• 双语支持：设置内一键切换简体中文 / English。

隐私优先
• 无后端服务器、无统计埋点、无广告、不读取任何网页内容。
• 仅申请 sidePanel 与 storage 两项最小权限。
```

---

## 3. Chrome Web Store Privacy Practices Answers

- **Single Purpose Description:**
  `Provides a self-contained, play-money Texas Hold'em card game inside the browser side panel (with optional pop-out window, offline AI play, and direct P2P multiplayer).`
- **Privacy Policy URL:**
  `https://github.com/y0ungsavage/side-holdem/blob/main/PRIVACY.md`
- **Data Usage Certification (Checkboxes):**
  - Does your extension collect or transmit user data?
    - Select **No — I do not collect or use any user data** (no developer server, no analytics, no tracking).
    - *(If a reviewer asks about P2P multiplayer, point to `PRIVACY.md`: Solo mode is 100% offline; P2P multiplayer uses direct client-to-client WebRTC with user-chosen display nicknames and standard WebRTC ICE/STUN/relay signaling, with zero developer servers or logging.)*
  - Check all 3 standard CWS certifications:
    - [x] I do not sell or transfer user data to third parties, outside of the approved use cases
    - [x] I do not use or transfer user data for purposes that are unrelated to the item's single purpose
    - [x] I do not use or transfer user data to determine creditworthiness or for lending purposes
- **Remote Code:**
  - Are you using remote code? -> **No** (all JS/CSS/assets are bundled locally in `dist/`; zero `eval()`, zero `Function()`, zero remote scripts or external fonts).

---

## 4. Permission Justifications

| Permission / Capability | Justification for Store Form |
| --- | --- |
| `sidePanel` | Required to host the SideHoldem game UI in Chrome/Edge's native browser side panel, configure opening the panel on toolbar icon click (`chrome.sidePanel.setPanelBehavior`), and dock the standalone popup window back into the side panel (`chrome.sidePanel.open`). |
| `storage` | Required to persist local user preferences (nickname, language, table presets, sound toggle), local play-money career statistics, Poker Academy lesson progress, and temporary Solo session state across side-panel/popup window switches via `chrome.storage.local`. |
| `host_permissions` | None requested. The extension never reads or injects scripts into any web page. |
| P2P Signaling (`wss://` / `stun:`) | Used strictly for optional client-side WebRTC peer discovery (SDP/ICE signaling via public Nostr relays, public MQTT-over-WebSocket brokers, and public STUN servers) when a user explicitly creates or joins a multiplayer room. No remote code is fetched or executed. |

---

## 5. Reviewer Note (Play-Money & Testing Guide)

Paste into the **Notes for Reviewer / Test Instructions** field on CWS & Edge Partner Center:

```text
SideHoldem is a 100% play-money Texas Hold'em game for entertainment and learning only. There is no real money, no in-app purchases, no deposits, no withdrawals, and no external gambling links.

Quick test steps:
1. Click the SideHoldem toolbar icon to open the side panel.
2. Click "Start Game" -> "Start Match" to test Solo vs. AI mode (works completely offline).
3. Optional: Click "Pop Out Window" in the Lobby or Table header to test standalone window mode, then click "Dock to Side Panel" to return.
4. Optional: Click "Play with Friends" -> "Create Room" to test direct WebRTC P2P multiplayer (a second browser profile can join using the 4-character room code).
5. No login or test credentials are required.
```

---

## 6. Store Asset Dimension Checklist

| Asset | Chrome Web Store | Microsoft Edge Add-ons | Notes |
| --- | --- | --- | --- |
| Extension Package | `side-holdem-v*.zip` (`manifest.json` at zip root) | Same zip | Built from `dist/` via `npm run build` |
| Store Icon / Logo | `128x128` PNG (transparent/clean padding) | `300x300` PNG (required) + `128x128` in zip | `public/icons/icon128.png` is in zip; export a `300x300` PNG for Edge Partner Center |
| Screenshots (1–5) | `1280x800` or `640x400` PNG/JPEG (24-bit, no alpha) | `1280x800` or `640x400` PNG/JPEG | Show Lobby, Active Table, Run It Twice / Showdown, and Stats/Ledger drawer |
| Small Promo Tile | `440x280` PNG/JPEG (no alpha) | `440x280` PNG/JPEG (optional) | Clean dark emerald table aesthetic, minimal text |
| Marquee Promo Tile | `1400x560` PNG/JPEG (optional) | `1400x560` PNG/JPEG (optional) | Only needed if applying for featured placement |
