package co.goob.skynet.watch

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import co.goob.skynet.watch.protocol.Wire

/**
 * The only way the stream is configured, started or stopped from outside the watch.
 *
 * The manifest guards this receiver with `android.permission.DUMP`: a broadcast reaches it only
 * from a sender that holds that permission. On Android 16 its protection level is
 * signature|privileged|development (0x32 in the platform's manifest), so an ordinary app cannot
 * hold it. The adb shell does, which is the channel the pairing is meant to arrive on:
 *
 * ```
 * adb shell am broadcast -n co.goob.skynet.watch/.ControlReceiver -a co.goob.skynet.watch.START \
 *     --include-stopped-packages --es host <ip> --ei port 7422 --es key <hex32>
 * adb shell am broadcast -n co.goob.skynet.watch/.ControlReceiver -a co.goob.skynet.watch.STOP \
 *     --include-stopped-packages
 * ```
 *
 * Before this existed the launcher activity took the same values as launch extras, and a launcher
 * activity is necessarily open to every app on the watch. It now reads no extras at all.
 *
 * `am broadcast` prints what is set here: `result=1` done, `result=2` refused (with the reason),
 * `result=3` paired but Android would not let a background app start the service, so the stream
 * starts as soon as the app is opened. `result=0` means nothing received the broadcast.
 *
 * The key is never logged and never shown.
 */
class ControlReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            ACTION_STOP -> {
                Log.i(StreamService.TAG, "stop asked for over adb")
                StreamState.startRequestedNs = 0L
                StreamState.note = "STOPPED BY PC"
                context.stopService(Intent(context, StreamService::class.java))
                reply(RESULT_DONE, "STOPPED")
            }
            ACTION_START -> start(context, intent)
            else -> reply(RESULT_REFUSED, "UNKNOWN ACTION")
        }
    }

    private fun start(context: Context, intent: Intent) {
        val host = intent.getStringExtra(EXTRA_HOST)
        val port = intent.getIntExtra(EXTRA_PORT, Wire.DEFAULT_PORT)
        val key = intent.getStringExtra(EXTRA_KEY)
        val problem = ConfigStore.check(host, port, key)
        if (problem != null) {
            // A pairing that does not check out is refused whole. Whatever was stored before stays.
            Log.w(StreamService.TAG, "pairing refused: $problem")
            StreamState.note = "PAIRING REFUSED: $problem"
            reply(RESULT_REFUSED, "REFUSED: $problem")
            return
        }
        val usage = intent.getStringExtra(EXTRA_HAPTIC_USAGE)
        if (usage != null && Haptics.usageOf(usage) == null) {
            reply(RESULT_REFUSED, "REFUSED: UNKNOWN HAPTIC USAGE (one of ${Haptics.USAGES.keys.joinToString(" ")})")
            return
        }
        ConfigStore.save(context, host!!, port, key!!, intent.getIntExtra(EXTRA_QUIET_STOP_S, 0), usage)
        Log.i(StreamService.TAG, "pairing stored: $host:$port")
        StreamState.note = null
        try {
            context.startForegroundService(Intent(context, StreamService::class.java).setAction(StreamService.ACTION_START))
            StreamState.startRequestedNs = 0L
            reply(RESULT_DONE, "STARTED")
        } catch (e: RuntimeException) {
            // Android may refuse a foreground service to an app that is not in front. The request
            // is remembered for a minute; opening the app (no extras needed) then starts it.
            Log.w(StreamService.TAG, "start deferred until the app is opened: ${e.javaClass.simpleName}")
            StreamState.startRequestedNs = SystemClock.elapsedRealtimeNanos()
            StreamState.note = "PAIRED: TAP START"
            reply(RESULT_DEFERRED, "PAIRED, START DEFERRED: OPEN THE APP")
        }
    }

    /** `am broadcast` sends an ordered broadcast and prints the result; anything else has no reply to set. */
    private fun reply(code: Int, data: String) {
        if (!isOrderedBroadcast) return
        resultCode = code
        resultData = data
    }

    companion object {
        const val ACTION_START = "co.goob.skynet.watch.START"
        const val ACTION_STOP = "co.goob.skynet.watch.STOP"

        const val EXTRA_HOST = "host"
        const val EXTRA_PORT = "port"
        const val EXTRA_KEY = "key"

        /** Optional: stop by itself after this many seconds with nothing verified from the PC. 0 is never. */
        const val EXTRA_QUIET_STOP_S = "quiet_stop_s"

        /** Optional: which Android vibration usage the haptics play under. See [Haptics.USAGES]. */
        const val EXTRA_HAPTIC_USAGE = "haptic_usage"

        const val RESULT_DONE = 1
        const val RESULT_REFUSED = 2
        const val RESULT_DEFERRED = 3

        /** How long a deferred start waits for the app to be opened. */
        const val DEFERRED_START_NS = 60_000_000_000L
    }
}
