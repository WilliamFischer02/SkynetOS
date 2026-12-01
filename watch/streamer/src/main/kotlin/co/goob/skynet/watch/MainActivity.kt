package co.goob.skynet.watch

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.BatteryManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import java.util.Locale

/**
 * The whole interface: one word that says whether the watch is sending, the measured gyroscope
 * rate, the battery, and one control.
 *
 * This activity takes NO instructions from the intent that starts it. It is the launcher entry, so
 * every app on the watch can start it, and anything it accepted as an extra, any app could send.
 * Pairing, starting from the PC and stopping from the PC all go through [ControlReceiver], which
 * only the adb shell can reach. Opening this screen changes nothing, with one exception that the
 * receiver sets up: a start that Android deferred because the app was not in front happens here.
 */
class MainActivity : Activity() {
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var topLine: TextView
    private lateinit var stateLine: TextView
    private lateinit var rateLine: TextView
    private lateinit var control: TextView
    private lateinit var bottomLine: TextView
    private val controlShape = GradientDrawable()

    private var askedForNotifications = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // start.mjs may open this screen while the watch face is dark, to finish a deferred start.
        setTurnScreenOn(true)
        buildUi()
    }

    override fun onResume() {
        super.onResume()
        // A start asked for over adb in the last minute that Android would not allow from the
        // background. The request was made by the guarded receiver; being in front is all it lacked.
        val asked = StreamState.startRequestedNs
        if (asked != 0L) {
            StreamState.startRequestedNs = 0L
            if (SystemClock.elapsedRealtimeNanos() - asked < ControlReceiver.DEFERRED_START_NS) {
                StreamState.note = null
                startStreaming()
            }
        }
        ui.removeCallbacks(refresher)
        ui.post(refresher)
    }

    override fun onPause() {
        ui.removeCallbacks(refresher)
        super.onPause()
    }

    private fun startStreaming() {
        if (ConfigStore.load(this) == null) return
        askForNotifications()
        try {
            startForegroundService(Intent(this, StreamService::class.java).setAction(StreamService.ACTION_START))
        } catch (e: RuntimeException) {
            // Android refuses a foreground service to an app it does not consider in front.
            Log.e(StreamService.TAG, "startForegroundService refused", e)
            StreamState.note = "START REFUSED: TAP START"
        }
    }

    private fun stopStreaming(note: String) {
        StreamState.note = note
        stopService(Intent(this, StreamService::class.java))
    }

    /** Without this permission the stream still runs; only its notification is hidden. */
    private fun askForNotifications() {
        if (askedForNotifications) return
        askedForNotifications = true
        if (checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1)
        }
    }

    // ───────────────────────────── the screen ─────────────────────────────

    private val refresher = object : Runnable {
        override fun run() {
            refresh()
            ui.postDelayed(this, 500)
        }
    }

    private fun refresh() {
        val cfg = ConfigStore.load(this)
        val phase = StreamState.phase
        val running = phase != StreamState.Phase.IDLE

        when {
            phase == StreamState.Phase.STREAMING -> show(stateLine, "STREAMING", GREEN)
            phase == StreamState.Phase.NO_WIFI -> show(stateLine, "NO WI-FI", AMBER)
            cfg == null -> show(stateLine, "NO HOST", AMBER)
            else -> show(stateLine, "IDLE", GREY)
        }

        rateLine.text = if (phase == StreamState.Phase.STREAMING) {
            String.format(Locale.US, "GYRO %.1f Hz", StreamState.rateGyro)
        } else {
            "GYRO -- Hz"
        }

        val battery = getSystemService(BatteryManager::class.java)
        val level = battery?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        val batt = if (level in 0..100) "BATT $level%" else "BATT --"
        val heard = StreamState.lastPcNs
        val pcOk = heard != 0L && SystemClock.elapsedRealtimeNanos() - heard < PC_FRESH_NS
        topLine.text = if (phase == StreamState.Phase.STREAMING) "$batt   PC ${if (pcOk) "OK" else "--"}" else batt

        when {
            running -> setControl("STOP", RED, true)
            cfg != null -> setControl("START", GREEN_DARK, true)
            else -> setControl("PAIR FROM PC", GREY_DARK, false)
        }

        // The bottom line says where it sends, so a changed host is never silent; a note outranks it.
        bottomLine.text = StreamState.note ?: cfg?.target ?: "run tools/watch/start"
    }

    private fun show(view: TextView, text: String, color: Int) {
        view.text = text
        view.setTextColor(color)
    }

    private fun setControl(label: String, color: Int, enabled: Boolean) {
        control.text = label
        control.isEnabled = enabled
        controlShape.setColor(color)
    }

    private fun onControl() {
        if (StreamState.phase != StreamState.Phase.IDLE) {
            stopStreaming("STOPPED")
        } else if (ConfigStore.load(this) != null) {
            StreamState.note = null
            startStreaming()
        }
        refresh()
    }

    private fun buildUi() {
        val metrics = resources.displayMetrics
        val size = minOf(metrics.widthPixels, metrics.heightPixels)
        // On a round face, a column 74 % of the diameter wide stays clear of the edge for the
        // height this layout needs; a square face can use more.
        val width = (size * (if (resources.configuration.isScreenRound) 0.74f else 0.90f)).toInt()

        val root = FrameLayout(this)
        root.setBackgroundColor(Color.BLACK)
        val column = LinearLayout(this)
        column.orientation = LinearLayout.VERTICAL
        column.gravity = Gravity.CENTER_HORIZONTAL
        root.addView(column, FrameLayout.LayoutParams(width, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER))

        topLine = line(12f, GREY_LIGHT, false)
        stateLine = line(22f, GREY, true)
        rateLine = line(15f, Color.WHITE, false)
        bottomLine = line(11f, GREY_LIGHT, false)
        bottomLine.maxLines = 2
        bottomLine.ellipsize = TextUtils.TruncateAt.END

        control = line(18f, Color.WHITE, true)
        controlShape.cornerRadius = dp(26f).toFloat()
        controlShape.setColor(GREY_DARK)
        control.background = controlShape
        control.minHeight = dp(52f)
        control.gravity = Gravity.CENTER
        control.isClickable = true
        control.isFocusable = true
        control.setOnClickListener { onControl() }

        column.addView(topLine, rowParams(0))
        column.addView(stateLine, rowParams(2))
        column.addView(rateLine, rowParams(2))
        column.addView(control, rowParams(8))
        column.addView(bottomLine, rowParams(6))
        setContentView(root)
        control.requestFocus()
    }

    private fun line(sp: Float, color: Int, bold: Boolean): TextView {
        val v = TextView(this)
        v.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp)
        v.setTextColor(color)
        v.gravity = Gravity.CENTER
        v.typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
        v.includeFontPadding = false
        return v
    }

    private fun rowParams(topDp: Int): LinearLayout.LayoutParams {
        val p = LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        p.topMargin = dp(topDp.toFloat())
        return p
    }

    private fun dp(value: Float): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, resources.displayMetrics).toInt()

    companion object {
        private const val PC_FRESH_NS = 5_000_000_000L

        private const val GREEN = 0xFF4ADE80.toInt()
        private const val GREEN_DARK = 0xFF15803D.toInt()
        private const val AMBER = 0xFFFBBF24.toInt()
        private const val RED = 0xFFB91C1C.toInt()
        private const val GREY = 0xFF9CA3AF.toInt()
        private const val GREY_LIGHT = 0xFFD1D5DB.toInt()
        private const val GREY_DARK = 0xFF374151.toInt()
    }
}
