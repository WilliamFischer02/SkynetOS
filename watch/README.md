# Watch streamer

A small Wear OS app for the Galaxy Watch 7. While it is started, it sends the watch's motion
sensors (accelerometer, gyroscope, game rotation vector) over the home Wi-Fi to the SkynetOS
gesture daemon on the PC, and buzzes the wrist when the PC asks. The wire format is
`docs/13-GESTURE.md`, Contract B, byte for byte.

**State on 2026-11-29.** The first build (0.1.0) was installed and ran on the owner's Watch 7. The
current build (0.2.0) changes how the PC pairs, starts and stops it, and the haptics; **0.2.0 had
not been installed on the watch when this was written.** Both were built without Gradle, with the
Kotlin compiler bundled in Android Studio (2.1.21) and build-tools 36.1.0. What has and has not
been checked is listed under [What is verified](#what-is-verified-and-what-is-not).

## From a freshly set-up watch to a streaming one

The PC and the watch must be on the same Wi-Fi network. Every command is run from the repo root.

1. **Turn on developer mode on the watch.** Settings > About watch > Software information. Tap
   "Software version" until the watch says developer mode is on (five taps).
2. **Turn on debugging.** Settings > Developer options. Turn on "ADB debugging", then "Wireless
   debugging". If it asks, choose "Always allow on this network".
3. **Pair the watch with this PC** (once per PC). There are two different ports and mixing them up
   is the usual mistake:
   - In Wireless debugging, tap "Pair new device". The watch shows an address like
     `192.168.1.50:37123` and a six-digit code. These are the PAIRING address and code. They work
     only while that screen is open.
   - Go back one screen. The Wireless debugging screen itself shows another address, same IP,
     different port. That is the CONNECT address.

   ```
   node tools/watch/pair.mjs <pairing ip:port> <six-digit code> <connect ip:port>
   ```

   `node tools/watch/pair.mjs` with no arguments prints these instructions again. If the Wireless
   debugging screen shows no IP address, the watch is using its phone's connection: turn Bluetooth
   off on the watch for a moment.
4. **Build the app** (needs no network):

   ```
   node tools/watch/build-direct.mjs
   ```

5. **Install it:**

   ```
   node tools/watch/install.mjs
   ```

6. **Let the watch through the firewall** (once). This prints one command and explains it; it
   changes nothing itself. Run the printed command in a PowerShell opened as administrator.

   ```
   node tools/watch/firewall.mjs
   ```

7. **Start the stream.** This makes the pairing key on first use, works out which of the PC's
   addresses the watch can reach, and hands the watch the host, port and key over adb.

   ```
   node tools/watch/start.mjs
   ```

   The watch should read **STREAMING**.
8. **Check it is alive:**

   ```
   node tools/watch/status.mjs
   ```

   It prints verified datagrams a second, each sensor's measured rate, battery, signal strength and
   a ping round trip. `--haptic tick` also buzzes the wrist once.
9. **Stop it** with the STOP control on the watch, or:

   ```
   node tools/watch/stop.mjs
   ```

**After the watch restarts or changes network**, only the connection needs redoing (not the
pairing): read the CONNECT address off the Wireless debugging screen and run
`node tools/watch/pair.mjs --connect <ip:port>`.

Streaming drains the battery. It runs only between a start and a stop, and it stops itself after
two minutes without Wi-Fi.

**When something is wrong**, the app says what it is doing in the watch's log, never the key:
`adb logcat -s SkynetWatch` shows the service starting, the Wi-Fi network being granted, each
sensor being registered, every haptic received, and why it stopped.

## What the watch shows

One word in the middle of the screen says whether the watch is sending:

| Screen | Meaning |
|---|---|
| **STREAMING** (green) | Sensors are being read and datagrams are going to the host on the bottom line |
| **NO WI-FI** (amber) | Started, but Android has not granted a Wi-Fi network. Nothing is being sent |
| **IDLE** (grey) | Paired and stopped. Nothing is being sent |
| **NO HOST** (amber) | Never paired. Run `start.mjs` on the PC |

Above it: battery, and `PC OK` when a verified datagram from the PC arrived in the last five
seconds (`PC --` otherwise). Below it: the measured gyroscope rate, the one START/STOP control, and
the address it sends to (or the reason it last stopped). While it streams there is also a
"Streaming motion" notification with a Stop action.

## What is verified and what is not

| Thing | State |
|---|---|
| Packet codec against Contract B | **Verified on the PC.** 42 JVM tests pass (`node tools/watch/test-direct.mjs`): layout byte for byte, the tag against HMAC-SHA256 computed independently, every kind round-tripped, the 42-sample cap, every one-bit corruption dropped, a reflected watch datagram refused without moving the PC's counter, a seq kept per key |
| Three implementations agree | **Verified on the PC.** `vectors/packets-v1.json` (written by the Kotlin codec) is decoded identically by the JavaScript codec (`node tools/watch/selftest.mjs`, 127 checks). On the day it was written it was also decoded by a throwaway Python script (`struct` and `hmac`, not kept); the standing Python check is the gesture daemon's own tests |
| The APK | **Built and inspected on the PC, without Gradle.** `aapt2 dump badging` shows the package, API levels and permissions; the service is not exported and has `foregroundServiceType` health; the control receiver requires `android.permission.DUMP` of its sender; `apksigner verify` passes; the dex holds the activity, the service and the receiver |
| Build 0.1.0 on the Watch 7 | **Measured on the watch by the session's coordinator, as reported to the author of this file** (SM-L310, Android 16, One UI 8 Watch): 2,949 verified datagrams in 75 s, none lost, none out of order; all three sensors at 99.9 Hz (the sensors report a 100 Hz ceiling); held with the screen off; ping 4.9 / 15.8 / 35.2 ms; a clean stop with no wake lock left; the 400 ms "long" buzz felt, the 2 x 30 ms "double" not clearly felt |
| Build 0.2.0 on the Watch 7 | **UNVERIFIED.** Not yet installed. New in it and so untried on the watch: pairing, start and stop through the guarded receiver (in particular, whether Android lets the receiver start the service while the app is in the background, or the deferred start through the app is needed); the stored `seq` carrying over from 0.1.0; the longer, full-strength haptic defaults |
| `status.mjs` end to end | **Verified on loopback only**, against a JVM stand-in built from the same Kotlin protocol classes: hello, samples, status, ping/pong, haptic |
| The Gradle build | **UNVERIFIED.** The session that wrote it could not reach Maven Central, Google's Maven repository or services.gradle.org. See [Building](#building) |
| Still unmeasured on the watch | Battery drain over a session; how the round layout looks; whether `SensorEvent.timestamp` shares a clock with `elapsedRealtimeNanos` on this watch; behaviour when the watch leaves and rejoins Wi-Fi; whether the watch's vibrator has amplitude control (the app logs it when a stream opens) |
| On an emulator | **NOT DONE.** A smoke test on an Android 16 phone emulator was prepared (it would have shown the foreground service starting and datagrams arriving, not anything about the watch). The emulator booted; installing the app on it was refused by the session's permission system, so nothing was installed and nothing was measured |
| `pair.mjs`, `install.mjs`, `start.mjs`, `stop.mjs` against a watch | The 0.1.0 versions were run against the watch by the coordinator. `start.mjs` and `stop.mjs` were then rewritten to broadcast to the receiver; **the rewritten two are UNVERIFIED against a device** |

## Building

Two ways. They compile the same sources and sign with the same key.

**Without Gradle** (what has been run):

```
node tools/watch/test-direct.mjs     the protocol tests
node tools/watch/build-direct.mjs    the APK: watch/streamer/build/direct/skynet-watch-debug.apk
```

It uses only what Android Studio and the Android SDK already put on the PC: Android Studio's JDK
and bundled Kotlin compiler, and the SDK's `aapt2`, `d8`, `zipalign` and `apksigner`. It prints
every tool path and version it used, and the APK's size and SHA-256. It is possible because the app
uses nothing but the Android framework and the Kotlin standard library: no AndroidX, no Compose.

**With Gradle** (UNVERIFIED, see above). Android Gradle plugin 9.5.1, Gradle 9.6.0 (the wrapper
pins it), Kotlin 2.4.21, JDK 21. The first run downloads Gradle, the Android Gradle plugin and
Kotlin from services.gradle.org, dl.google.com and repo.maven.apache.org (how much has not been
measured here). Choose where Gradle keeps that with `GRADLE_USER_HOME` before running it (in
PowerShell: `$env:GRADLE_USER_HOME = "<a folder on a drive with room>"`):

```
node tools/watch/gradle.mjs :protocol:test :streamer:assembleDebug
```

That is the one command that would verify the Gradle project. Its APK lands in
`watch/streamer/build/outputs/apk/debug/streamer-debug.apk`; `install.mjs` installs whichever APK
is newer.

**The signing key.** `build-direct.mjs` makes a debug keystore on first use at
`%LOCALAPPDATA%\SkynetOS\android\debug.keystore` (or wherever `SKYNET_WATCH_KEYSTORE` points). It
is outside the repo and must stay there. The Gradle build signs with the same file when it exists.
**An APK signed with this local debug key can only be updated by another APK signed with the same
key.** If the keystore is lost, or the app is built on another PC, the watch refuses the update
and the old copy has to be uninstalled first (`adb uninstall co.goob.skynet.watch`), which also
forgets the pairing on the watch; `start.mjs` sends it again.

Nothing built is committed: `watch/.gitignore` keeps out `build/`, `.gradle/`, `local.properties`,
APKs and keystores.

## Permissions, and why each is there

| Permission | Why |
|---|---|
| `INTERNET` | The UDP socket to the PC |
| `ACCESS_NETWORK_STATE` | Reading the Wi-Fi network's state and signal strength (the `rssi` in status) |
| `CHANGE_NETWORK_STATE` | Asking Android for a Wi-Fi network. A watch normally talks through its phone over Bluetooth, and that path does not carry UDP to a LAN host |
| `WAKE_LOCK` | A partial wake lock: sensors stop delivering when the CPU sleeps with the screen off |
| `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_HEALTH` | The stream is a foreground service of type `health`, the type for continuous sensor work |
| `HIGH_SAMPLING_RATE_SENSORS` | Lifts Android's 200 Hz cap on the accelerometer and gyroscope, so "as fast as the watch allows" is the watch's limit and not the app's. Declaring it is also what qualifies the service for type `health` with no runtime prompt |
| `VIBRATE` | The tick on the wrist |
| `POST_NOTIFICATIONS` | The "Streaming motion" notification and its Stop action. `install.mjs` grants it over adb. Without it the stream still runs; only the notification is hidden |

Not requested: location, body sensors (heart rate), microphone, storage, Bluetooth, contacts.

## What it sends, what it keeps, and to whom

- It sends only while started, and only to the one paired host.
- The host must be an IPv4 address written as numbers, in a private range (10.x, 172.16 to 31.x,
  192.168.x). Anything else is refused in code before a socket exists: public addresses, names
  (nothing is ever looked up in DNS), loopback, link-local, VPN overlay ranges, IPv6. Broadcast is
  switched off on the socket.
- Sensor readings exist in memory for the 20 ms it takes to batch them. Nothing is written to
  storage except the pairing (host, port, key) and one counter (the next `seq`), both in the app's
  private storage and both excluded from backup and device transfer.
- Datagrams are signed, not encrypted: anyone who can listen on the home Wi-Fi could read the
  motion values. They cannot forge them or make the watch buzz.
- From the PC the watch accepts exactly two things, a haptic and a ping, and only when they come
  from the paired host's address, carry a tag that verifies, are one of those two kinds, and then
  carry a `seq` that advances, checked in that order. The order matters: both directions are signed
  with one key, so the watch's own datagrams, sent back to it, have valid tags. They are dropped on
  their kind before they can touch the PC's counter.
- **Pairing, start and stop come only over adb.** They are broadcasts to one receiver that the
  manifest guards with `android.permission.DUMP`. On Android 16 that permission's protection level
  is signature, privileged or development (`0x32` in the platform manifest that ships in the SDK):
  an app from a store cannot hold it. The adb shell does (it is the permission behind `dumpsys`).
  Who else could send: software signed with the platform's key, pre-installed privileged apps that
  request it, and an app that someone with adb access has granted it to. The launcher activity,
  which every app on the watch can start, reads no extras at all. (Build 0.1.0 took the pairing as
  launch extras, which any app on the watch could have sent.)
- The address the watch is sending to is always on its screen. The key is never shown and never
  written to the log.

## Prior art, and what was taken from it

The four open-source Wear OS streamers named in the Wave 2 brief were read on 2026-11-29 for how
they keep sensors alive. **No code was copied from any of them**; two carry no licence at all, so
nothing in them may be reused.

| Project | Licence | How it stays alive |
|---|---|---|
| VimalMollyn/SensorStreamerWearOS | none stated | A partial wake lock held by the activity, ambient mode enabled, `SENSOR_DELAY_FASTEST` |
| wearable-motion-capture/sensor-stream-apps | MIT | Services, `SENSOR_DELAY_FASTEST`, `HIGH_SAMPLING_RATE_SENSORS` (tested by its authors on a Galaxy Watch 5) |
| JohnGF/galaxy_watch_lsl | none stated | A `health` foreground service, a partial wake lock, a Wi-Fi lock, an explicit Wi-Fi network request with the socket bound to it, sensors registered with no batching |
| kaist-uvr-lab/android-imu-2-x | MIT | A foreground service, and a battery-optimisation exemption |

This app arrives at the same shape as the most recent of them: foreground service, partial wake
lock, Wi-Fi requested by name, socket bound to that network, no sensor batching. Two things they do
that this app does not: a Wi-Fi lock (since Android 14 the only mode left takes effect solely while
the screen is on and the app is in front, which is not when it would be needed) and a
battery-optimisation exemption (a foreground service should not need one). **If the stream stalls
when the watch screen goes dark, the exemption is the first thing to try**, and it needs no change
to the app: `adb shell dumpsys deviceidle whitelist +co.goob.skynet.watch`. That advice is
untested, and on the one run measured so far (build 0.1.0, 75 seconds, screen off) it was not
needed.

## Wire details the contract leaves open

Contract B fixes the bytes. These are the choices it leaves to the implementation, as built here.
`vectors/packets-v1.json` shows each of them in real datagrams.

**Hello body** (kind 3), UTF-8 JSON, non-ASCII escaped:

```
{"model":"<Build.MODEL>","sdk":<int>,"app":"<versionName>",
 "sensors":{"accel":{"name":"..","vendor":"..","minDelay":<microseconds>},"gyro":{..},"grv":{..}}}
```

A sensor the watch does not have is `null`. `minDelay` is `Sensor.getMinDelay()`, in microseconds.
Strings are cut (64 characters, shorter if needed) so the body always fits one datagram. Sent when
a stream opens and every 10 s until any verified datagram arrives from the PC.

**Status body** (kind 2), exactly the contract's keys in the contract's order:

```
{"battery":87,"charging":false,"rate":{"accel":99.8,"gyro":99.8,"grv":49.9},"rssi":-52,"screen":"off","dropped":0}
```

- `battery` is a percentage; `rssi` is dBm. Either is `null` when the watch could not read it.
- `rate` values are samples counted over the second just ended divided by its measured length, in
  Hz, always with one decimal place.
- `screen` is `"on"` only when the display is fully on; ambient and off are both `"off"`.
- `dropped` counts samples that were read and never sent since the stream opened (pushed out of a
  full send queue, or a send that failed). It only rises.

**Samples** (kind 1):

- A datagram goes out when its first sample is 20 ms old or it holds 42, whichever is first.
  Samples are in arrival order, the three sensors interleaved.
- `accuracy` is `SensorEvent.accuracy` as a u8, so Android's -1 ("no contact") travels as 255.
- `t_send_ns` is `elapsedRealtimeNanos()` when the datagram was sealed, a few microseconds before
  it reached the socket.
- For the game rotation vector `w` is `values[3]`; if the watch gives only three components it is
  derived from the quaternion having unit length.

**`seq` from the watch.** It rises by one per datagram of any kind, and it keeps rising across
stops, restarts and reboots: the next value is stored on the watch. **It is kept per key and no
key's counter is ever started over.** A key the watch has not seen starts at 1; a key it has used
before carries on from where that key left off, so pairing again with an earlier key is not taken
for a replay. Keys are remembered by a fingerprint (8 bytes of SHA-256), the eight most recently
used; a key older than that is treated as new. After a crash the counter jumps forward (by at most
about 4,096), never back. A datagram pushed out of the send queue leaves a gap. There is no wrap in
v1: at 4,294,967,295 the watch stops and says to pair again, which means with a new key (about two
and a half years of continuous streaming on one key).

**What the watch accepts from the PC.** The source address must be the paired host. Then, in this
order: the tag must verify (and `flags` and `reserved` be 0); the kind must be 16 or 17; `seq` must
be greater than the last accepted one, **unless nothing has been accepted for 5 seconds**, in
which case any `seq` is taken as a new session. That allowance is what lets a restarted daemon
count from wherever it likes. Its cost is that a recorded haptic or ping can be replayed after five
quiet seconds, and all a replay can do is buzz once or draw a pong. A datagram of any other kind,
however valid its tag, changes nothing: not the counter, not the five-second clock, not "PC OK".

**Haptic** (kind 16): `amplitude` 1 to 255 is the strength, faintest to strongest; it changes how
hard the buzz is only if the watch's vibrator has amplitude control (the app logs whether it does).
0 means "not specified" and plays at full strength. `ms` is the length of one pulse; 0 means the
pattern's default: tick 60 ms, double two pulses of 60 ms with 140 ms between them, long 400 ms.
No pulse is longer than 1,000 ms whatever `ms` says. On the watch a 400 ms pulse was felt and two
30 ms pulses were not; the new defaults are a judgement from that, to be confirmed on the wrist.

**Pong** (kind 18): `t_watch_ns` is `elapsedRealtimeNanos()` when the pong was built, and equals
that datagram's `t_send_ns`. Pings are answered only while the watch is streaming.

**The pairing line.** Contract B's `adb shell am start ... MainActivity` line is replaced. Pairing
and start:

```
adb shell am broadcast -n co.goob.skynet.watch/.ControlReceiver -a co.goob.skynet.watch.START --include-stopped-packages --es host <ip> --ei port 7422 --es key <hex32>
```

Stop:

```
adb shell am broadcast -n co.goob.skynet.watch/.ControlReceiver -a co.goob.skynet.watch.STOP --include-stopped-packages
```

`--include-stopped-packages` is needed because Android does not deliver broadcasts to an app that
has never been opened or was force-stopped. Optional extras on START: `--ei quiet_stop_s <n>` (stop
by itself after `n` seconds with nothing verified from the PC; absent or 0: never) and
`--es haptic_usage <name>` (which Android vibration usage the buzzes play under: `hardware`, the
default, `media`, `touch`, `notification`, `communication`, `alarm`, `accessibility`; kept until
changed). `am broadcast` prints the watch's answer: `result=1, data="STARTED"` or `"STOPPED"`;
`result=2, data="REFUSED: <why>"` for a pairing that fails any check (host not a private IPv4
literal, port below 1024, key not 32 hex digits), which is refused whole with the previous pairing
kept; `result=3` when the pairing is stored but Android would not let a background app start the
service, in which case opening the app within a minute (`adb shell am start -n
co.goob.skynet.watch/.MainActivity`, no extras) starts it, and `start.mjs` does that by itself;
`result=0` with no data when nothing received the broadcast.

**`userData/gesture-watch.json`** as these scripts write it. `key` is made once and never replaced;
`lastStart` is rewritten by each `start.mjs`:

```
{"version":1,"key":"<32 hex digits>","port":7422,"createdAt":"<ISO time>",
 "lastStart":{"host":"<PC address>","watch":"<watch address>","serial":"<adb serial>","at":"<ISO time>"}}
```

## What is in this folder

| Path | What |
|---|---|
| `protocol/` | Watch packet v1 in plain Kotlin, no Android: codec, batching and `seq`, the private-address rule, and their tests |
| `streamer/` | The app, package `co.goob.skynet.watch`: `MainActivity` (the screen), `ControlReceiver` (pairing, start and stop over adb), `StreamService` (sensors, socket, wake lock), `Config`, `Haptics` |
| `vectors/packets-v1.json` | Every kind of datagram as exact bytes with its decoded fields, and datagrams that must be dropped. Generated; a test fails if it is edited by hand. The key in it is fake |
| `gradlew`, `gradle/`, `*.gradle.kts`, `gradle.properties` | The Gradle build. `gradle.properties` holds the version numbers both builds read |
| `../tools/watch/` | The PC side: `pair`, `install`, `start`, `stop`, `status`, `firewall`, the two no-Gradle scripts, and `selftest` |
