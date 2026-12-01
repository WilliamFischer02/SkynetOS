package co.goob.skynet.watch

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.drawable.Icon
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.hardware.display.DisplayManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.WifiInfo
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.util.Log
import android.view.Display
import co.goob.skynet.watch.protocol.HelloBody
import co.goob.skynet.watch.protocol.LanAddress
import co.goob.skynet.watch.protocol.Packet
import co.goob.skynet.watch.protocol.PcGate
import co.goob.skynet.watch.protocol.SensorId
import co.goob.skynet.watch.protocol.SensorInfo
import co.goob.skynet.watch.protocol.StatusBody
import co.goob.skynet.watch.protocol.StreamOutbox
import co.goob.skynet.watch.protocol.Wire
import java.io.IOException
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException

/**
 * The stream: a foreground service (type `health`) that holds a partial wake lock, asks Android for
 * a Wi-Fi network, and while it has one reads the accelerometer, the gyroscope and the game
 * rotation vector as fast as the watch gives them and sends them to the paired host as Contract B
 * datagrams (docs/13-GESTURE.md).
 *
 * What it holds, it holds only while it runs, and [teardown] gives all of it back: the sensor
 * listeners, the socket and its two threads, the Wi-Fi request, the wake lock.
 *
 * Nothing is written anywhere except the next `seq` (one number, app-private). Readings exist in
 * memory for the 20 ms it takes to batch them.
 *
 * Threads: `skw-stream` (a HandlerThread) owns the lifecycle, the sensor callbacks and the timers,
 * so batching and the per-second rate count need no lock of their own. `skw-send` and `skw-recv`
 * do the blocking socket calls.
 */
class StreamService : Service() {
    private lateinit var worker: HandlerThread
    private lateinit var handler: Handler
    private val main = Handler(Looper.getMainLooper())

    private lateinit var sensorManager: SensorManager
    private lateinit var connectivity: ConnectivityManager
    private var wakeLock: PowerManager.WakeLock? = null

    @Volatile private var stopping = false
    @Volatile private var cfg: Config? = null
    @Volatile private var pipeline: Pipeline? = null
    @Volatile private var networkCallback: ConnectivityManager.NetworkCallback? = null
    @Volatile private var sensorsOn = false

    // Touched only on skw-stream.
    private var wifi: Network? = null
    private var noWifiSinceNs = 0L
    private var lastStatusNs = 0L
    private var lastHelloNs = 0L
    private var lastWakeNs = 0L
    private var seqCeiling = 0L
    private var hello: HelloBody? = null
    private val counts = IntArray(4)

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        sensorManager = getSystemService(SensorManager::class.java)
        connectivity = getSystemService(ConnectivityManager::class.java)
        worker = HandlerThread("skw-stream")
        worker.start()
        handler = Handler(worker.looper)
        getSystemService(NotificationManager::class.java).createNotificationChannel(
            NotificationChannel(CHANNEL, "Streaming", NotificationManager.IMPORTANCE_LOW),
        )
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            StreamState.note = "STOPPED"
            stopSelf()
            return START_NOT_STICKY
        }
        val c = ConfigStore.load(this)
        // startForegroundService() obliges this call whatever happens next, so it comes first.
        try {
            startForeground(NOTIFICATION_ID, notification(c), ServiceInfo.FOREGROUND_SERVICE_TYPE_HEALTH)
        } catch (e: RuntimeException) {
            Log.e(TAG, "startForeground refused", e)
            StreamState.note = "SERVICE REFUSED: ${e.javaClass.simpleName}"
            stopSelf()
            return START_NOT_STICKY
        }
        if (c == null) {
            stopSelf()
            return START_NOT_STICKY
        }
        Log.i(TAG, "foreground service started (type health), target ${c.target}")
        StreamState.target = c.target
        StreamState.note = null
        if (StreamState.phase == StreamState.Phase.IDLE) StreamState.phase = StreamState.Phase.NO_WIFI
        handler.post { begin(c) }
        // Not sticky: if Android kills the process the stream stays stopped until someone starts it.
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        stopping = true
        handler.removeCallbacksAndMessages(null)
        handler.post { teardown() }
        worker.quitSafely()
        try {
            worker.join(3000)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
        }
        // If the worker was stuck, this still gives everything back; if it was not, this does nothing.
        teardown()
        StreamState.phase = StreamState.Phase.IDLE
        StreamState.resetRates()
        super.onDestroy()
    }

    // ───────────────────────────── lifecycle, on skw-stream ─────────────────────────────

    private fun begin(next: Config) {
        if (stopping) return
        val old = cfg
        cfg = next
        val same = old != null && old.host == next.host && old.port == next.port && old.keyHex == next.keyHex &&
            old.quietStopS == next.quietStopS && old.hapticUsage == next.hapticUsage
        if (same && networkCallback != null) {
            return // Already running toward the same host with the same key and settings.
        }
        closePipeline()
        keepAwake(SystemClock.elapsedRealtimeNanos(), force = true)
        if (networkCallback == null) requestWifi() else wifi?.let { openPipeline(it) }
        handler.removeCallbacks(tick)
        handler.post(tick)
    }

    /**
     * A Wear OS watch usually reaches the network through its phone over Bluetooth, and that proxy
     * does not carry UDP to a LAN host. So Wi-Fi is asked for by name and the socket is bound to
     * the network Android grants. Until it does, nothing is sent and the screen says NO WI-FI.
     */
    private fun requestWifi() {
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                if (stopping) return
                Log.i(TAG, "Wi-Fi network granted: $network")
                wifi = network
                openPipeline(network)
            }

            override fun onLost(network: Network) {
                if (network != wifi) return
                Log.w(TAG, "Wi-Fi network lost: $network")
                wifi = null
                closePipeline()
                enterNoWifi()
            }
        }
        networkCallback = callback
        enterNoWifi()
        try {
            val request = NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build()
            Log.i(TAG, "asking Android for a Wi-Fi network")
            connectivity.requestNetwork(request, callback, handler)
        } catch (e: RuntimeException) {
            networkCallback = null
            stopFromWorker("WI-FI REQUEST REFUSED")
        }
    }

    private fun enterNoWifi() {
        noWifiSinceNs = SystemClock.elapsedRealtimeNanos()
        StreamState.phase = StreamState.Phase.NO_WIFI
        StreamState.resetRates()
    }

    private fun openPipeline(network: Network) {
        val c = cfg ?: return
        closePipeline()
        val now = SystemClock.elapsedRealtimeNanos()
        try {
            val first = ConfigStore.reserveSeq(this, c.keyHex, SEQ_BLOCK)
            seqCeiling = first + SEQ_BLOCK
            val p = Pipeline(c, network, first, now)
            pipeline = p
            p.start()
            Log.i(TAG, "streaming to ${c.target}, first seq $first")
            Log.i(TAG, "vibrator: present=${p.haptics.available}, amplitude control=${p.haptics.amplitudeControl}, usage=${p.haptics.usageName}")
        } catch (e: IOException) {
            stopFromWorker("SOCKET: ${e.javaClass.simpleName}")
            return
        } catch (e: RuntimeException) {
            stopFromWorker("SOCKET: ${e.javaClass.simpleName}")
            return
        }
        counts.fill(0)
        lastStatusNs = now
        registerSensors()
        val h = hello ?: describe().also { hello = it }
        pipeline?.outbox?.hello(now, h)
        lastHelloNs = now
        StreamState.note = null
        StreamState.phase = StreamState.Phase.STREAMING
        handler.removeCallbacks(tick)
        handler.post(tick)
    }

    private fun closePipeline() {
        unregisterSensors()
        val p = pipeline ?: return
        pipeline = null
        p.close()
        // A clean close: the next run continues from exactly here, with no gap in seq.
        if (!p.outbox.exhausted) ConfigStore.commitSeq(this, p.cfg.keyHex, p.outbox.nextSeq)
        Log.i(TAG, "stream closed: sensors unregistered, socket closed, next seq ${p.outbox.nextSeq}, dropped ${p.outbox.dropped}")
    }

    /** Gives back everything the service holds. Safe to call twice and from either thread. */
    @Synchronized
    private fun teardown() {
        try {
            closePipeline()
        } catch (e: RuntimeException) {
            // Keep going: the wake lock below matters more than a tidy socket.
        }
        networkCallback?.let {
            networkCallback = null
            try {
                connectivity.unregisterNetworkCallback(it)
            } catch (e: RuntimeException) {
                // Already unregistered.
            }
        }
        wakeLock?.let {
            wakeLock = null
            try {
                if (it.isHeld) it.release()
            } catch (e: RuntimeException) {
                // Timed out and released itself.
            }
            Log.i(TAG, "wake lock released")
        }
        cfg = null
    }

    private fun stopFromWorker(note: String) {
        Log.w(TAG, "stopping by itself: $note")
        StreamState.note = note
        main.post { stopSelf() }
    }

    // ───────────────────────────── sensors ─────────────────────────────

    private val sensorListener = object : SensorEventListener {
        override fun onSensorChanged(event: SensorEvent) {
            val p = pipeline ?: return
            val id = when (event.sensor.type) {
                Sensor.TYPE_ACCELEROMETER -> SensorId.ACCEL
                Sensor.TYPE_GYROSCOPE -> SensorId.GYRO
                Sensor.TYPE_GAME_ROTATION_VECTOR -> SensorId.GRV
                else -> return
            }
            val v = event.values
            if (v.size < 3) return
            val w = when {
                id != SensorId.GRV -> 0f
                v.size >= 4 -> v[3]
                else -> {
                    // Three components only: the fourth follows from the quaternion being a unit.
                    val rest = 1f - v[0] * v[0] - v[1] * v[1] - v[2] * v[2]
                    if (rest > 0f) Math.sqrt(rest.toDouble()).toFloat() else 0f
                }
            }
            counts[id]++
            p.outbox.addSample(SystemClock.elapsedRealtimeNanos(), id, event.accuracy, event.timestamp, v[0], v[1], v[2], w)
        }

        override fun onAccuracyChanged(sensor: Sensor, accuracy: Int) {}
    }

    /**
     * SENSOR_DELAY_FASTEST with no batching: every reading as the hardware produces it. Asking for
     * more than 200 Hz is what HIGH_SAMPLING_RATE_SENSORS in the manifest permits; what the watch
     * actually delivers is measured each second and reported in the status datagram.
     */
    private fun registerSensors() {
        if (sensorsOn) return
        sensorsOn = true
        var missing = 0
        for (type in SENSOR_TYPES) {
            val sensor = sensorManager.getDefaultSensor(type)
            val ok = sensor != null && try {
                sensorManager.registerListener(sensorListener, sensor, SensorManager.SENSOR_DELAY_FASTEST, 0, handler)
            } catch (e: RuntimeException) {
                false
            }
            if (!ok) missing++
            Log.i(TAG, if (sensor == null) "sensor type $type: absent" else "sensor ${sensor.name}: registered=$ok at SENSOR_DELAY_FASTEST, minDelay ${sensor.minDelay} us")
        }
        if (missing == SENSOR_TYPES.size) stopFromWorker("NO MOTION SENSORS")
    }

    private fun unregisterSensors() {
        if (!sensorsOn) return
        sensorsOn = false
        sensorManager.unregisterListener(sensorListener)
    }

    private fun describe(): HelloBody {
        fun info(type: Int): SensorInfo? {
            val s = sensorManager.getDefaultSensor(type) ?: return null
            return SensorInfo(s.name ?: "", s.vendor ?: "", s.minDelay)
        }
        val version = try {
            packageManager.getPackageInfo(packageName, 0).versionName ?: "?"
        } catch (e: Exception) {
            "?"
        }
        return HelloBody(
            model = Build.MODEL ?: "?",
            sdk = Build.VERSION.SDK_INT,
            app = version,
            accel = info(Sensor.TYPE_ACCELEROMETER),
            gyro = info(Sensor.TYPE_GYROSCOPE),
            grv = info(Sensor.TYPE_GAME_ROTATION_VECTOR),
        )
    }

    // ───────────────────────────── timers, on skw-stream ─────────────────────────────

    private val tick = object : Runnable {
        override fun run() {
            if (stopping || cfg == null) return
            val now = SystemClock.elapsedRealtimeNanos()
            keepAwake(now, force = false)
            val p = pipeline
            if (p == null) {
                if (now - noWifiSinceNs > NO_WIFI_GIVE_UP_NS) {
                    stopFromWorker("NO WI-FI FOR 2 MIN")
                    return
                }
                handler.postDelayed(this, 1000)
                return
            }
            p.outbox.tick(now)
            if (now - lastStatusNs >= SECOND_NS) everySecond(p, now)
            handler.postDelayed(this, TICK_MS)
        }
    }

    private fun everySecond(p: Pipeline, now: Long) {
        val seconds = (now - lastStatusNs) / 1e9
        val accel = (counts[SensorId.ACCEL] / seconds).toFloat()
        val gyro = (counts[SensorId.GYRO] / seconds).toFloat()
        val grv = (counts[SensorId.GRV] / seconds).toFloat()
        counts.fill(0)
        lastStatusNs = now

        val battery = getSystemService(BatteryManager::class.java)
        val level = battery?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: -1
        val dropped = p.outbox.dropped
        p.outbox.status(
            now,
            StatusBody(
                battery = if (level in 0..100) level else null,
                charging = battery?.isCharging == true,
                rateAccel = accel, rateGyro = gyro, rateGrv = grv,
                rssi = rssi(p.network),
                screenOn = screenOn(),
                dropped = dropped,
            ),
        )
        StreamState.rateAccel = accel
        StreamState.rateGyro = gyro
        StreamState.rateGrv = grv
        StreamState.dropped = dropped

        // Hello again every 10 s until the PC has said anything that verifies.
        if (StreamState.lastPcNs < p.openedNs && now - lastHelloNs >= HELLO_EVERY_NS) {
            hello?.let { p.outbox.hello(now, it) }
            lastHelloNs = now
        }

        if (p.outbox.exhausted) {
            stopFromWorker("SEQUENCE SPENT: PAIR AGAIN")
            return
        }
        if (p.outbox.nextSeq + SEQ_MARGIN > seqCeiling) {
            seqCeiling += SEQ_BLOCK
            ConfigStore.extendSeq(this, p.cfg.keyHex, seqCeiling)
        }

        val quiet = p.cfg.quietStopS
        if (quiet > 0 && now - maxOf(StreamState.lastPcNs, p.openedNs) > quiet * SECOND_NS) {
            stopFromWorker("PC SILENT FOR $quiet S")
        }
    }

    /**
     * A partial wake lock keeps the CPU, and so the sensor callbacks, alive with the screen off. It
     * is taken with a two-minute timeout and renewed every 30 s, so a service that has somehow
     * stopped ticking cannot hold the watch awake for longer than that.
     */
    private fun keepAwake(now: Long, force: Boolean) {
        if (!force && now - lastWakeNs < WAKE_RENEW_NS) return
        lastWakeNs = now
        try {
            val lock = wakeLock ?: getSystemService(PowerManager::class.java)
                .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "SkynetWatch:stream")
                .also {
                    it.setReferenceCounted(false)
                    wakeLock = it
                }
            lock.acquire(WAKE_TIMEOUT_MS)
        } catch (e: RuntimeException) {
            StreamState.note = "NO WAKE LOCK"
        }
    }

    private fun rssi(network: Network): Int? {
        val caps = try {
            connectivity.getNetworkCapabilities(network)
        } catch (e: RuntimeException) {
            null
        } ?: return null
        val strength = caps.signalStrength
        if (strength != NetworkCapabilities.SIGNAL_STRENGTH_UNSPECIFIED) return strength
        val r = (caps.transportInfo as? WifiInfo)?.rssi ?: return null
        return if (r in -126..-1) r else null
    }

    private fun screenOn(): Boolean =
        getSystemService(DisplayManager::class.java)?.getDisplay(Display.DEFAULT_DISPLAY)?.state == Display.STATE_ON

    private fun notification(c: Config?): Notification {
        val open = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE,
        )
        val stop = PendingIntent.getService(
            this, 1, Intent(this, StreamService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE,
        )
        return Notification.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle("Streaming motion")
            .setContentText(if (c != null) "to ${c.target}" else "no host")
            .setOngoing(true)
            .setCategory(Notification.CATEGORY_SERVICE)
            .setContentIntent(open)
            .addAction(Notification.Action.Builder(Icon.createWithResource(this, R.drawable.ic_stat), "Stop", stop).build())
            .setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE)
            .build()
    }

    // ───────────────────────────── the socket ─────────────────────────────

    /**
     * One socket, bound to the granted Wi-Fi network, for one host. The address is built from the
     * four bytes [LanAddress] accepted: no name is ever resolved, and an address outside the
     * private ranges cannot reach this constructor.
     */
    private inner class Pipeline(val cfg: Config, val network: Network, firstSeq: Long, val openedNs: Long) {
        private val address: InetAddress = InetAddress.getByAddress(
            LanAddress.parsePrivateIpv4(cfg.host) ?: throw IOException("host is not a private address"),
        )
        val outbox = StreamOutbox(cfg.key, firstSeq)
        private val socket = DatagramSocket()
        @Volatile private var open = true
        val haptics = Haptics(this@StreamService, cfg.hapticUsage)
        private val sender = Thread({ sendLoop() }, "skw-send")
        private val receiver = Thread({ receiveLoop() }, "skw-recv")

        init {
            try {
                socket.broadcast = false
                socket.soTimeout = 500
                network.bindSocket(socket)
            } catch (e: IOException) {
                socket.close()
                throw e
            } catch (e: RuntimeException) {
                socket.close()
                throw e
            }
        }

        fun start() {
            sender.start()
            receiver.start()
        }

        fun close() {
            open = false
            socket.close()
            for (t in arrayOf(sender, receiver)) {
                try {
                    t.join(800)
                } catch (e: InterruptedException) {
                    Thread.currentThread().interrupt()
                }
            }
        }

        private fun sendLoop() {
            val packet = DatagramPacket(ByteArray(0), 0, address, cfg.port)
            var failing = false
            while (open) {
                val out = outbox.take(250) ?: continue
                try {
                    packet.setData(out.bytes, 0, out.bytes.size)
                    socket.send(packet)
                    if (failing) {
                        failing = false
                        StreamState.note = null
                    }
                } catch (e: IOException) {
                    outbox.countDropped(out.samples)
                    if (open && !failing) {
                        failing = true
                        StreamState.note = "SEND FAILING"
                    }
                }
            }
        }

        /**
         * The PC may send two things: a haptic and a ping. Each must come from the paired host,
         * carry a tag that verifies, BE one of those two kinds, and then carry a seq that advances,
         * in that order (see [PcGate] for why the order matters). Anything else is counted and
         * dropped, and does not count as having heard from the PC.
         */
        private fun receiveLoop() {
            val gate = PcGate(cfg.key)
            val buf = ByteArray(Wire.MAX_DATAGRAM + 1)
            val packet = DatagramPacket(buf, buf.size)
            while (open) {
                try {
                    packet.setData(buf, 0, buf.size)
                    socket.receive(packet)
                } catch (e: SocketTimeoutException) {
                    continue
                } catch (e: IOException) {
                    if (!open) break
                    SystemClock.sleep(50)
                    continue
                }
                if (packet.address != address) {
                    StreamState.rejected++
                    continue
                }
                val now = SystemClock.elapsedRealtimeNanos()
                val accepted = gate.accept(buf, packet.length, now)
                if (accepted == null) {
                    StreamState.rejected++
                    continue
                }
                if (StreamState.lastPcNs < openedNs) Log.i(TAG, "first verified datagram from the PC")
                StreamState.lastPcNs = now
                when (accepted) {
                    is Packet.Haptic -> {
                        Log.i(TAG, "haptic pattern=${accepted.pattern} amplitude=${accepted.amplitude} ms=${accepted.ms}")
                        haptics.play(accepted.pattern, accepted.amplitude, accepted.ms)
                    }
                    is Packet.Ping -> outbox.pong(now, accepted.id)
                    else -> {} // The gate lets nothing else through.
                }
            }
        }
    }

    companion object {
        const val ACTION_START = "co.goob.skynet.watch.START"
        const val ACTION_STOP = "co.goob.skynet.watch.STOP"

        /** `adb logcat -s SkynetWatch` shows the stream's life: started, Wi-Fi, sensors, haptics, stopped. Never the key. */
        const val TAG = "SkynetWatch"

        private const val CHANNEL = "stream"
        private const val NOTIFICATION_ID = 1

        private const val SECOND_NS = 1_000_000_000L
        private const val TICK_MS = 20L
        private const val HELLO_EVERY_NS = 10 * SECOND_NS
        private const val NO_WIFI_GIVE_UP_NS = 120 * SECOND_NS
        private const val WAKE_TIMEOUT_MS = 120_000L
        private const val WAKE_RENEW_NS = 30 * SECOND_NS

        /** About a minute of datagrams reserved at a time; a crash costs at most this much of a jump. */
        private const val SEQ_BLOCK = 4096L
        private const val SEQ_MARGIN = 1024L

        private val SENSOR_TYPES = intArrayOf(
            Sensor.TYPE_ACCELEROMETER,
            Sensor.TYPE_GYROSCOPE,
            Sensor.TYPE_GAME_ROTATION_VECTOR,
        )
    }
}
