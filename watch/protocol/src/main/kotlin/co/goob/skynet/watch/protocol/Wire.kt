package co.goob.skynet.watch.protocol

/**
 * Watch packet v1, exactly as docs/13-GESTURE.md § Contract B lays it out. Little-endian.
 *
 * ```
 *  0  4   magic "SKW1"
 *  4  1   kind      1 samples   2 status (JSON)   3 hello (JSON)   16 haptic   17 ping   18 pong
 *  5  1   flags     0
 *  6  2   count     samples in this datagram (kind 1), else 0
 *  8  4   seq       u32, +1 per datagram per sender
 * 12  4   reserved  0
 * 16  8   t_send_ns i64
 * 24  ..  body
 * -8  8   tag       first 8 bytes of HMAC-SHA256(key, every byte before the tag)
 * ```
 *
 * This module has no Android dependency: it is the half of the watch app that can be proven on a
 * desk, and `watch/vectors/packets-v1.json` is that proof written down for the Python daemon.
 */
object Wire {
    /** "SKW1" in ASCII. */
    val MAGIC: ByteArray = byteArrayOf(0x53, 0x4B, 0x57, 0x31)

    const val MAX_DATAGRAM = 1232
    const val HEADER_BYTES = 24
    const val TAG_BYTES = 8
    const val SAMPLE_BYTES = 28

    /** 24 + 42 x 28 + 8 = 1,208. A forty-third sample would make 1,236, over the cap. */
    const val MAX_SAMPLES = 42

    /** The most a JSON body (status, hello) may be: 1,232 - 24 - 8. */
    const val MAX_BODY = MAX_DATAGRAM - HEADER_BYTES - TAG_BYTES

    const val KEY_BYTES = 16
    const val DEFAULT_PORT = 7422

    const val OFF_KIND = 4
    const val OFF_FLAGS = 5
    const val OFF_COUNT = 6
    const val OFF_SEQ = 8
    const val OFF_RESERVED = 12
    const val OFF_T_SEND = 16

    const val HAPTIC_BODY = 4
    const val PING_BODY = 4
    const val PONG_BODY = 12
}

object Kind {
    const val SAMPLES = 1
    const val STATUS = 2
    const val HELLO = 3
    const val HAPTIC = 16
    const val PING = 17
    const val PONG = 18

    fun name(kind: Int): String = when (kind) {
        SAMPLES -> "samples"
        STATUS -> "status"
        HELLO -> "hello"
        HAPTIC -> "haptic"
        PING -> "ping"
        PONG -> "pong"
        else -> "unknown"
    }
}

object SensorId {
    /** Accelerometer, m/s^2, x y z; w is 0. */
    const val ACCEL = 1

    /** Gyroscope, rad/s, x y z; w is 0. */
    const val GYRO = 2

    /** Game rotation vector, a unit quaternion as x y z w. */
    const val GRV = 3

    fun valid(id: Int): Boolean = id in ACCEL..GRV

    fun name(id: Int): String = when (id) {
        ACCEL -> "accel"
        GYRO -> "gyro"
        GRV -> "grv"
        else -> "unknown"
    }
}

object HapticPattern {
    const val TICK = 1
    const val DOUBLE = 2
    const val LONG = 3

    fun valid(p: Int): Boolean = p in TICK..LONG

    fun name(p: Int): String = when (p) {
        TICK -> "tick"
        DOUBLE -> "double"
        LONG -> "long"
        else -> "unknown"
    }
}

/** Lower-case hex, the only spelling the pairing key and the vectors file use. */
object Hex {
    private const val DIGITS = "0123456789abcdef"

    fun encode(bytes: ByteArray, offset: Int = 0, length: Int = bytes.size - offset): String {
        val out = CharArray(length * 2)
        for (i in 0 until length) {
            val b = bytes[offset + i].toInt() and 0xFF
            out[i * 2] = DIGITS[b ushr 4]
            out[i * 2 + 1] = DIGITS[b and 0x0F]
        }
        return String(out)
    }

    /** Null for anything that is not an even run of hex digits. Upper case is accepted, never written. */
    fun decode(text: String): ByteArray? {
        if (text.length % 2 != 0) return null
        val out = ByteArray(text.length / 2)
        for (i in out.indices) {
            val hi = Character.digit(text[i * 2], 16)
            val lo = Character.digit(text[i * 2 + 1], 16)
            if (hi < 0 || lo < 0) return null
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }

    /** The pairing key: exactly 32 hex digits, 16 bytes. Null otherwise. */
    fun decodeKey(text: String?): ByteArray? {
        if (text == null || text.length != Wire.KEY_BYTES * 2) return null
        return decode(text)
    }
}
