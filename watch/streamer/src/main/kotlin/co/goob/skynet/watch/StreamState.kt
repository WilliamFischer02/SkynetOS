package co.goob.skynet.watch

/**
 * What the service is doing, for the screen to show. Written by the service's threads, read by the
 * activity on a half-second timer: plain volatile fields, no listeners to leak.
 *
 * It lives in the process, not on disk. When the process is gone the answer is IDLE, which is true.
 */
object StreamState {
    enum class Phase {
        /** The service is not running. Nothing is being sent. */
        IDLE,

        /** The service is running and waiting for a Wi-Fi network. Nothing is being sent. */
        NO_WIFI,

        /** Sensors are registered and datagrams are going to the host. */
        STREAMING,
    }

    @Volatile var phase: Phase = Phase.IDLE
    @Volatile var target: String? = null

    /** Measured over the last whole second, Hz. */
    @Volatile var rateAccel = 0f
    @Volatile var rateGyro = 0f
    @Volatile var rateGrv = 0f

    @Volatile var dropped = 0L

    /** `elapsedRealtimeNanos` of the last datagram from the PC whose tag verified; 0 for never. */
    @Volatile var lastPcNs = 0L

    /** Datagrams that arrived and were thrown away: wrong sender, bad tag, or a seq that did not advance. */
    @Volatile var rejected = 0L

    /**
     * Set by [ControlReceiver] when a start arrived over adb and Android would not let a background
     * app start the service: `elapsedRealtimeNanos` of the request, 0 for none. The activity starts
     * the stream when it is next in front, if that is within a minute. Only the permission-guarded
     * receiver writes it; nothing an ordinary app can send does.
     */
    @Volatile var startRequestedNs = 0L

    /** Why it is not streaming, when there is a reason worth a line on the screen. */
    @Volatile var note: String? = null

    fun resetRates() {
        rateAccel = 0f
        rateGyro = 0f
        rateGrv = 0f
    }
}
