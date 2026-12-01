package co.goob.skynet.watch

import android.content.Context
import android.os.VibrationAttributes
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import co.goob.skynet.watch.protocol.HapticPattern

/**
 * Contract B's haptic datagram on the wrist: `u8 pattern` (1 tick, 2 double, 3 long),
 * `u8 amplitude`, `u16 ms`.
 *
 * What the contract leaves open, decided here:
 * - `amplitude` 1 to 255 is the strength, passed to Android as the vibration amplitude. It has an
 *   effect only on a watch whose vibrator has amplitude control ([amplitudeControl]); one without
 *   it has a single strength and plays that. 0 means "not specified" and plays at FULL strength:
 *   a buzz nobody feels is worse than one a little too firm.
 * - `ms` is the length of one pulse; 0 means the pattern's default, below.
 * - No pulse is longer than [MAX_PULSE_MS], whatever the datagram says: the PC can buzz the wrist,
 *   it cannot hold the motor on.
 *
 * The defaults. On the Watch 7 (2026-11-29) a 400 ms pulse was felt and two 30 ms pulses were not.
 * A watch's vibrator is typically a small resonant motor that needs tens of milliseconds to reach
 * full swing (general knowledge of such motors, not a figure measured on this watch), so a pulse
 * much shorter than that never gets there. The defaults are therefore well clear of it:
 * - tick: one pulse of [TICK_MS] ms. Short enough to read as a click, long enough to arrive.
 * - double: two pulses of [DOUBLE_MS] ms with [DOUBLE_GAP_MS] ms of silence between them. The gap
 *   has to outlast the motor ringing down or the two run together into one.
 * - long: one pulse of [LONG_MS] ms, unchanged: it was the one that was felt.
 * These are choices to be confirmed on the wrist, not measurements.
 */
class Haptics(context: Context, usage: String) {
    private val vibrator: Vibrator? =
        (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator

    val usageName: String = if (usageOf(usage) != null) usage else DEFAULT_USAGE

    private val attributes: VibrationAttributes = VibrationAttributes.createForUsage(usageOf(usageName)!!)

    val available: Boolean get() = vibrator?.hasVibrator() == true

    /** True when the amplitude byte can change how strong the buzz is on this watch. */
    val amplitudeControl: Boolean get() = vibrator?.hasAmplitudeControl() == true

    fun play(pattern: Int, amplitude: Int, ms: Int) {
        val v = vibrator ?: return
        if (!v.hasVibrator()) return
        val strength = if (amplitude in 1..255) amplitude else FULL
        val effect = when (pattern) {
            HapticPattern.TICK -> VibrationEffect.createOneShot(pulse(ms, TICK_MS), strength)
            HapticPattern.LONG -> VibrationEffect.createOneShot(pulse(ms, LONG_MS), strength)
            HapticPattern.DOUBLE -> {
                val p = pulse(ms, DOUBLE_MS)
                VibrationEffect.createWaveform(longArrayOf(0, p, DOUBLE_GAP_MS, p), intArrayOf(0, strength, 0, strength), -1)
            }
            else -> return
        }
        try {
            v.vibrate(effect, attributes)
        } catch (e: RuntimeException) {
            // A vibrator that refuses is not worth stopping a stream for.
        }
    }

    private fun pulse(ms: Int, fallback: Long): Long = if (ms <= 0) fallback else ms.toLong().coerceAtMost(MAX_PULSE_MS)

    companion object {
        const val FULL = 255
        const val TICK_MS = 60L
        const val DOUBLE_MS = 60L
        const val DOUBLE_GAP_MS = 140L
        const val LONG_MS = 400L
        const val MAX_PULSE_MS = 1000L

        /**
         * The Android "usage" a vibration is played under decides which of the wearer's vibration
         * settings governs it, and Android's documentation does not say how a given watch scales
         * each one. So it is a setting, changeable over adb without rebuilding
         * (`start.mjs --haptic-usage <name>`), and the default is the one already felt on the
         * Watch 7.
         *
         * What the reference says each is for:
         * - hardware: "feedback for hardware component interaction, such as a fingerprint sensor".
         * - media: "media vibrations, such as music, movie, soundtrack, animations, games, or any
         *   interactive media that isn't for touch feedback specifically". The closest description
         *   of a tick that answers a gesture made in the air.
         * - touch: taps, long presses, drags, scrolls on the screen. The haptics guide says this
         *   class follows the wearer's Touch feedback setting and should be silent when it is off.
         * - notification, communication, alarm, accessibility: what their names say.
         */
        val USAGES: Map<String, Int> = linkedMapOf(
            "hardware" to VibrationAttributes.USAGE_HARDWARE_FEEDBACK,
            "media" to VibrationAttributes.USAGE_MEDIA,
            "touch" to VibrationAttributes.USAGE_TOUCH,
            "notification" to VibrationAttributes.USAGE_NOTIFICATION,
            "communication" to VibrationAttributes.USAGE_COMMUNICATION_REQUEST,
            "alarm" to VibrationAttributes.USAGE_ALARM,
            "accessibility" to VibrationAttributes.USAGE_ACCESSIBILITY,
        )

        const val DEFAULT_USAGE = "hardware"

        fun usageOf(name: String?): Int? = USAGES[name]
    }
}
