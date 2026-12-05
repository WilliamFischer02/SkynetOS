---
name: console-on-iphone-ipad
written: 2026-11-28
status: active
purpose: Putting the SkynetOS console on William's iPhone and iPad as a home-screen app. Design is docs/12-CONSOLE.md and docs/08-REMOTE.md; rules are docs/07-SECURITY.md § The console and § Remote devices. The older docs/guides/remote-setup-tailscale.md has the long form of the PC-side steps, with every error message; this is the short path for the console.
---

# The console on your iPhone and iPad

What you get: an app icon (the JARVIS orb) that opens the console full screen, with every agent's
state, a chat view of each, the terminal when you want it, the PR and CI queue, group chats, and
the prompt box with a `+` that attaches photos and files from the device.

**What has and has not been tried.** The console has been drawn and driven over the bridge at
iPhone and iPad size on this PC, with its icon and manifest served (`npm run smoke:console`). It
has **not** been opened on a real iPhone or iPad yet. Treat each "you should see" as a prediction,
and tell the SkynetOS agent where it was wrong.

**What this is, plainly.** A paired device can start any agent, read its terminal, type into it and
approve its tool use: it is a shell on the PC, an administrator's if SkynetOS is running as
administrator. What protects it: it is off until you switch it on at the PC, it listens only on the
PC itself, the only road in is your own private Tailscale network, a device needs a one-time code,
and ten wrong codes switch it off. A lost phone is revoked at the PC (step 6).

The PC that runs SkynetOS has to be on, awake, signed in to Tailscale, with SkynetOS open. Do this
on whichever machine will be the one left running (the desktop, or the laptop).

---

## 1. Tailscale, once per machine and per device (about 5 minutes)

Tailscale is the private network between your devices. It is free for personal use.

1. **On the PC:** open Tailscale from the Start menu or the system tray and sign in. Use one
   account for everything.
   - On the laptop (WF_LaptopMain) Tailscale is installed and was **signed out** on 2026-11-28.
   - Check: in a terminal, `tailscale status` should list this PC, not "Logged out".
2. **On the iPhone, and on the iPad:** install **Tailscale** from the App Store, open it, sign in
   with the **same account**, and allow the VPN configuration when iOS asks. Leave its switch on.
3. **In the Tailscale admin page** (https://login.tailscale.com/admin/dns, from any browser), make
   sure **MagicDNS** is on and **HTTPS Certificates** is enabled. Both are one-time switches for
   the whole account. Without HTTPS the phone refuses the page.

## 2. Switch remote on in SkynetOS (at the PC)

1. Start SkynetOS (`npm run boot` in `C:\dev\SkynetOS`). The console opens.
2. Press **BOARD** (top right), then press **L** on the board, open **SYSTEM**, and find **REMOTE**.
3. Tick **Allow remote devices**.
4. Press **PUBLISH TO MY TAILNET** and confirm. This shares the console with your own Tailscale
   devices only, never the public internet.
   - If it says HTTPS is off for the tailnet: do step 1.3, then press it again.
5. The panel now shows this PC's address: `https://<pc-name>.<your-tailnet>.ts.net`. Keep the
   panel open.

## 3. Put the app on the home screen (on the iPhone; repeat on the iPad)

Do it in this order: **install first, pair inside the app.** A home-screen app on iOS keeps its
own storage, separate from Safari's, so a pairing done in Safari does not carry over.

1. Open **Safari** (it must be Safari, not Chrome) and type the address from step 2.5.
   - **You should see:** the SkynetOS pairing screen asking for a code. Do not enter one yet.
   - If the page does not load: the Tailscale app on the phone is off, or the PC is asleep.
2. Tap **Share** (the square with the arrow) → **Add to Home Screen** → **Add**.
   - **You should see:** a **SkynetOS** icon with the blue orb on your home screen.
3. Close Safari. Open the **SkynetOS** icon.
   - **You should see:** the same pairing screen, now full screen with no Safari bars.

## 4. Pair the app

1. At the PC, in the REMOTE panel, press **PAIR A DEVICE**. An 8-character code appears. It works
   once and lasts 5 minutes.
2. Type the code into the app on the phone.
   - **You should see:** the console: JARVIS-PRIME at the top in copper, your group chats, then
     every agent with its state.
3. For the iPad: press **PAIR A DEVICE** again for a fresh code, and repeat steps 3 and 4 there.

(The QR code in the panel opens the page in Safari and pairs **Safari**. That is fine for a quick
look, but the home-screen app still needs its own code.)

## 5. Using it

| To | Do |
|---|---|
| See everything | **≡** (top left) opens the list: main agent, groups, agents. Amber blinking means it needs you |
| Talk to an agent | Tap it. **CHAT** shows what you sent, what it did, and what it concluded. Type at the bottom, **SEND** |
| Start one that is not running | Tap it, type the task, **START**: it opens already holding it |
| Answer a permission prompt | The amber strip above the prompt box: **ACCEPT**, **1 / 2 / 3**, **DECLINE**, or **SEE IT** for the exact question |
| Attach a photo or a file | **+** beside the prompt box: Photo Library, Take Photo, or Choose File. It uploads to the PC and the agent is told where it is |
| See the real terminal | **TERMINAL**. Tap it to bring up the keyboard |
| Change model or effort | The **MODEL** and **EFFORT** rows under the view tabs (scroll them sideways) |
| Review PRs and CI | On a phone the right edge of an agent's window shows its test bar with the open-PR count over it while anything runs; **QUEUE** (top right) lists every agent's PRs. A PR title opens it on GitHub |
| Message several agents at once | **+** beside GROUP CHATS, name it, tick the agents, then type in the group |
| Add connectors, check the account | **KIT** → **CONNECTORS /MCP**, **STATUS**: Claude Code's own screens, in that agent's terminal |

Turn the phone sideways, or use the iPad, for the rail and the conversation side by side.

## 6. If a device is lost, or to stop

At the PC: BOARD → **L** → SYSTEM → REMOTE. **REVOKE** beside the device ends its access at once.
Unticking **Allow remote devices** closes the door for every device.

## 7. When it does not work

| You see | It means | Do |
|---|---|---|
| Safari cannot open the page | The phone is not on the tailnet, or the PC is off or asleep | Open the Tailscale app on the phone and switch it on; wake the PC |
| "This connection is not private" | HTTPS certificates are not enabled for the tailnet | Step 1.3, then PUBLISH TO MY TAILNET again |
| NOT PAIRED, after it worked | The device was revoked, or the app's storage was cleared | PAIR A DEVICE, a new code |
| The console shows but nothing updates, or it says OFFLINE | iOS froze the app in the background and dropped the connection | It reconnects by itself when you come back. If not, tap **LINK / RECONNECT** (top right); you never need to close the app |
| An agent is BROKEN, or says it cannot reach a folder | Its repo is somewhere else on this PC, or it needs another folder | Tap the agent → **FOLDERS · FIX** → CHANGE FOLDER or ADD A FOLDER |
| An agent says it has no calendar, mail or other connector | The connector is not attached or not signed in on this PC | Its request appears above the prompt box: OPEN CONNECTORS, sign in, then IT IS SET UP |
| An agent says CONFIRM ON THE DESKTOP | Its folder is outside your dev roots, and that question is only asked at the PC | Start that agent once at the PC |
| The icon is a screenshot, not the orb | iOS cached the page before the icon existed | Delete the icon, repeat step 3 |
| The remote switch turned itself off | Ten wrong codes in ten minutes | Tick it again at the PC |

## 8. Leaving the PC running

- Windows Settings → System → Power: set **Sleep** to Never while plugged in (a sleeping PC
  answers nothing). The screen may turn off.
- SkynetOS has to be open. `npm run autostart:on` starts it at sign-in; for agents with admin
  rights, `npm run autostart:elevated:on` from an elevated PowerShell (docs/12 § Admin rights).
- Agents started from the console stop if SkynetOS closes. Their conversations are kept and
  resume at the next START.
- **One machine at a time.** If both the desktop and the laptop have SkynetOS open, every
  scheduled task fires twice (handoff.md, two machines). Pair the phone with the one you leave on.
