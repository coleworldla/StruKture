# Security

## Report a vulnerability privately

Please do not open a public issue for a security problem. Use GitHub's private vulnerability reporting instead:
the repository's **Security** tab › **Report a vulnerability**. Say what you found, how to reproduce it, which
StruKture version and build you tested (Help › About StruKture › COPY VERSION), and what an attacker could do with
it. You will get an answer there, and a fix is released before the details are made public.

Only the latest release gets security fixes.

## What StruKture opens

StruKture runs on show networks, next to lighting and video systems, so what it listens on matters. Everything
below is off until you switch it on unless it says otherwise, and each is described in the
[user guide](docs/USER_GUIDE.md).

| What | Where it listens | How it is protected |
|---|---|---|
| **The MCP server** (Settings › MCP) | `127.0.0.1` only, TCP 47410 by default | Off by default. A per-session token, written to a discovery file in your user profile, is needed for every call. Every call is a LOG line. |
| **The developer tools** (`dev_state`, `dev_log`, `dev_eval`) | through the MCP server | Off unless Settings › MCP › DEVELOPER MCP is on or `STRUKTURE_MCP_DEV=1` is set. `dev_eval` runs JavaScript in the app's page, so treat it like a shell. SHOW CHECK warns while they are on. |
| **The MCP helper's repository tools** (`strukture_mcp.py --dev --repo <checkout>`) | the helper's own stdio | Only when started with `--dev --repo`. They run the tests and build, and read the checkout you name. |
| **WEB REMOTE** (Settings › WEB REMOTE) | TCP 47440 on the adapter you pick | A PIN pairs each phone (↻ NEW PIN, ✕ FORGET PHONES). Phones are VIEW ONLY unless you allow CONTROL; a phone outside the adapter's subnet is refused unless you allow routed phones. |
| **The NETWORK VIEWER / OSC viewer page** | TCP 47420 | Read-only: it shows what StruKture sends. |
| **Incoming OSC** (ROUTING › INCOMING, the plugins) | UDP 9010 by default | Read by the routes and plugins you set up; OSC itself has no authentication. |
| **UNREAL BRIDGE** | TCP 47930, beacon on UDP 47939 | A bridge token that never crosses the network (the client proves it holds it). THIS COMPUTER ONLY by default when no closed show network is found. |
| **SHOTZ BRIDGE** | TCP 47970 | A token; THIS COMPUTER ONLY by default. |
| **The Notch link** | `127.0.0.1`, TCP 47910 | This computer only. |
| **BACKUP** | the pair's own connection | Pairs two StruKture computers you name. |
| **DECK SYNC** (Pro DJ Link) | UDP 50000–50002 | Joins the DJ network to read the players. |

The show network carries OSC, Art-Net, timecode, the bridges' lanes and the song's audio in clear text. Keep the
show network to the show, prefer a wired adapter with no gateway, and avoid **ALL ADAPTERS** on a venue's public
Wi-Fi. After a guest computer has been on the network, make new tokens and a new PIN.

## Out of scope

- Problems that need someone already in control of your computer or your user account.
- Denial of service on an open show network: anyone on it can flood OSC or Art-Net.
- Third-party software StruKture talks to (LightAct, Notch, Unreal Engine, disguise, Resolume, TouchDesigner,
  SHOTZ, the DJ software): report those to their makers.

StruKture is free software with no warranty — see [README.md](README.md) and [LICENSE](LICENSE).
