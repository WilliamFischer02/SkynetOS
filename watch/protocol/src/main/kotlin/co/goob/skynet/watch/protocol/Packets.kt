package co.goob.skynet.watch.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.security.MessageDigest
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/** One sensor reading: 28 bytes on the wire. `w` is 0 for the accelerometer and the gyroscope. */
data class Sample(
    val sensor: Int,
    /** `SensorEvent.accuracy` as a u8: 0 to 3, and 255 for Android's -1 (no contact). */
    val accuracy: Int,
    /** `SensorEvent.timestamp`, nanoseconds. */
    val tNs: Long,
    val x: Float,
    val y: Float,
    val z: Float,
    val w: Float,
)

/**
 * Status, once a second. `rate` values are what was MEASURED over that second, in Hz, to one
 * decimal place. `battery` is a percentage and `rssi` is dBm; either is null when the watch could
 * not read it. `dropped` counts samples the watch failed to send since streaming started.
 */
data class StatusBody(
    val battery: Int?,
    val charging: Boolean,
    val rateAccel: Float,
    val rateGyro: Float,
    val rateGrv: Float,
    val rssi: Int?,
    val screenOn: Boolean,
    val dropped: Long,
) {
    fun toJson(): String = buildString {
        append("{\"battery\":").append(battery?.toString() ?: "null")
        append(",\"charging\":").append(charging)
        append(",\"rate\":{\"accel\":").append(MiniJson.tenths(rateAccel))
        append(",\"gyro\":").append(MiniJson.tenths(rateGyro))
        append(",\"grv\":").append(MiniJson.tenths(rateGrv)).append('}')
        append(",\"rssi\":").append(rssi?.toString() ?: "null")
        append(",\"screen\":").append(if (screenOn) "\"on\"" else "\"off\"")
        append(",\"dropped\":").append(dropped)
        append('}')
    }

    companion object {
        fun fromJson(json: String): StatusBody {
            val o = MiniJson.parse(json) as? Map<*, *> ?: throw IllegalArgumentException("status is not an object")
            val rate = o["rate"] as? Map<*, *> ?: throw IllegalArgumentException("status has no rate")
            val screen = o["screen"] as? String ?: throw IllegalArgumentException("status has no screen")
            if (screen != "on" && screen != "off") throw IllegalArgumentException("screen is neither on nor off")
            return StatusBody(
                battery = (o["battery"] as? Number)?.toInt(),
                charging = o["charging"] as? Boolean ?: throw IllegalArgumentException("status has no charging"),
                rateAccel = (rate["accel"] as Number).toFloat(),
                rateGyro = (rate["gyro"] as Number).toFloat(),
                rateGrv = (rate["grv"] as Number).toFloat(),
                rssi = (o["rssi"] as? Number)?.toInt(),
                screenOn = screen == "on",
                dropped = (o["dropped"] as Number).toLong(),
            )
        }
    }
}

/** What Android says about one sensor. `minDelay` is microseconds, as `Sensor.getMinDelay()` gives it. */
data class SensorInfo(val name: String, val vendor: String, val minDelay: Int)

/**
 * Hello, on start and every 10 s until the PC answers. A sensor the watch does not have is null,
 * so the PC can tell "absent" from "silent".
 */
data class HelloBody(
    val model: String,
    val sdk: Int,
    val app: String,
    val accel: SensorInfo?,
    val gyro: SensorInfo?,
    val grv: SensorInfo?,
) {
    /**
     * Strings are cut to fit: a vendor could in principle name a sensor at any length, and a hello
     * that does not fit in one datagram is a hello that never arrives.
     */
    fun toJson(): String {
        for (limit in intArrayOf(64, 32, 16, 8)) {
            val json = render(limit)
            if (json.toByteArray(Charsets.UTF_8).size <= Wire.MAX_BODY) return json
        }
        return render(4)
    }

    private fun render(limit: Int): String = buildString {
        append("{\"model\":").append(MiniJson.quote(model.take(limit)))
        append(",\"sdk\":").append(sdk)
        append(",\"app\":").append(MiniJson.quote(app.take(limit)))
        append(",\"sensors\":{\"accel\":").append(sensor(accel, limit))
        append(",\"gyro\":").append(sensor(gyro, limit))
        append(",\"grv\":").append(sensor(grv, limit))
        append("}}")
    }

    private fun sensor(s: SensorInfo?, limit: Int): String {
        if (s == null) return "null"
        return "{\"name\":" + MiniJson.quote(s.name.take(limit)) +
            ",\"vendor\":" + MiniJson.quote(s.vendor.take(limit)) +
            ",\"minDelay\":" + s.minDelay + "}"
    }

    companion object {
        fun fromJson(json: String): HelloBody {
            val o = MiniJson.parse(json) as? Map<*, *> ?: throw IllegalArgumentException("hello is not an object")
            val sensors = o["sensors"] as? Map<*, *> ?: throw IllegalArgumentException("hello has no sensors")
            fun info(key: String): SensorInfo? {
                val m = sensors[key] as? Map<*, *> ?: return null
                return SensorInfo(m["name"] as String, m["vendor"] as String, (m["minDelay"] as Number).toInt())
            }
            return HelloBody(
                model = o["model"] as String,
                sdk = (o["sdk"] as Number).toInt(),
                app = o["app"] as String,
                accel = info("accel"),
                gyro = info("gyro"),
                grv = info("grv"),
            )
        }
    }
}

/** A decoded datagram. `seq` is the u32 as a Long, 0 to 4,294,967,295. */
sealed interface Packet {
    val seq: Long
    val tSendNs: Long
    val kind: Int

    data class Samples(override val seq: Long, override val tSendNs: Long, val samples: List<Sample>) : Packet {
        override val kind get() = Kind.SAMPLES
    }

    data class Status(override val seq: Long, override val tSendNs: Long, val json: String, val status: StatusBody) : Packet {
        override val kind get() = Kind.STATUS
    }

    data class Hello(override val seq: Long, override val tSendNs: Long, val json: String, val hello: HelloBody) : Packet {
        override val kind get() = Kind.HELLO
    }

    data class Haptic(override val seq: Long, override val tSendNs: Long, val pattern: Int, val amplitude: Int, val ms: Int) : Packet {
        override val kind get() = Kind.HAPTIC
    }

    data class Ping(override val seq: Long, override val tSendNs: Long, val id: Long) : Packet {
        override val kind get() = Kind.PING
    }

    data class Pong(override val seq: Long, override val tSendNs: Long, val id: Long, val tWatchNs: Long) : Packet {
        override val kind get() = Kind.PONG
    }
}

/** Why a datagram was dropped. Checked in this order; the first that applies is the answer. */
enum class Reject {
    /** Shorter than a header and a tag (32 bytes). */
    TOO_SHORT,

    /** Longer than 1,232 bytes. */
    TOO_LONG,
    BAD_MAGIC,

    /** The tag is not the first 8 bytes of HMAC-SHA256 over everything before it. */
    BAD_TAG,

    /** flags or reserved is not 0. */
    BAD_HEADER,
    UNKNOWN_KIND,

    /** count does not match the body: not `count x 28` bytes for samples, not 0 otherwise, or over 42. */
    BAD_COUNT,

    /** The body is the wrong size or shape for its kind. */
    BAD_BODY,
}

sealed interface Decoded {
    data class Ok(val packet: Packet) : Decoded
    data class Bad(val reason: Reject) : Decoded
}

/**
 * Builds and checks datagrams for one key.
 *
 * Not thread-safe (it owns one `Mac`): give each thread its own. [SampleDatagram] is the
 * allocation-free path the watch's sender uses fifty times a second; the functions here return a
 * fresh array each and are for everything that happens once a second or less.
 */
class PacketCodec(key: ByteArray) {
    private val mac: Mac
    private val full = ByteArray(32)

    init {
        require(key.size == Wire.KEY_BYTES) { "the key is ${Wire.KEY_BYTES} bytes" }
        mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key.copyOf(), "HmacSHA256"))
    }

    /** Writes the 8-byte tag at `length`, over bytes `0 until length`. Returns the datagram's full length. */
    fun seal(buf: ByteArray, length: Int): Int {
        mac.update(buf, 0, length)
        mac.doFinal(full, 0)
        System.arraycopy(full, 0, buf, length, Wire.TAG_BYTES)
        return length + Wire.TAG_BYTES
    }

    /** True when the last 8 bytes of `buf[0 until length]` are the tag of the rest. Constant-time compare. */
    fun verify(buf: ByteArray, length: Int): Boolean {
        if (length < Wire.HEADER_BYTES + Wire.TAG_BYTES || length > buf.size) return false
        val signed = length - Wire.TAG_BYTES
        mac.update(buf, 0, signed)
        mac.doFinal(full, 0)
        return MessageDigest.isEqual(full.copyOf(Wire.TAG_BYTES), buf.copyOfRange(signed, length))
    }

    fun samples(seq: Long, tSendNs: Long, samples: List<Sample>): ByteArray {
        require(samples.size <= Wire.MAX_SAMPLES) { "at most ${Wire.MAX_SAMPLES} samples a datagram" }
        val d = SampleDatagram(this)
        for (s in samples) d.add(s.sensor, s.accuracy, s.tNs, s.x, s.y, s.z, s.w)
        val n = d.finish(seq, tSendNs)
        return d.bytes.copyOf(n)
    }

    fun status(seq: Long, tSendNs: Long, status: StatusBody): ByteArray = json(Kind.STATUS, seq, tSendNs, status.toJson())

    fun hello(seq: Long, tSendNs: Long, hello: HelloBody): ByteArray = json(Kind.HELLO, seq, tSendNs, hello.toJson())

    fun haptic(seq: Long, tSendNs: Long, pattern: Int, amplitude: Int, ms: Int): ByteArray {
        require(HapticPattern.valid(pattern)) { "pattern is 1, 2 or 3" }
        require(amplitude in 0..255) { "amplitude is a u8" }
        require(ms in 0..65535) { "ms is a u16" }
        val body = ByteBuffer.allocate(Wire.HAPTIC_BODY).order(ByteOrder.LITTLE_ENDIAN)
        body.put(pattern.toByte()).put(amplitude.toByte()).putShort(ms.toShort())
        return raw(Kind.HAPTIC, seq, tSendNs, body.array())
    }

    fun ping(seq: Long, tSendNs: Long, id: Long): ByteArray {
        val body = ByteBuffer.allocate(Wire.PING_BODY).order(ByteOrder.LITTLE_ENDIAN)
        body.putInt(u32(id))
        return raw(Kind.PING, seq, tSendNs, body.array())
    }

    fun pong(seq: Long, tSendNs: Long, id: Long, tWatchNs: Long): ByteArray {
        val body = ByteBuffer.allocate(Wire.PONG_BODY).order(ByteOrder.LITTLE_ENDIAN)
        body.putInt(u32(id)).putLong(tWatchNs)
        return raw(Kind.PONG, seq, tSendNs, body.array())
    }

    private fun json(kind: Int, seq: Long, tSendNs: Long, text: String): ByteArray {
        val body = text.toByteArray(Charsets.UTF_8)
        require(body.size <= Wire.MAX_BODY) { "a JSON body is at most ${Wire.MAX_BODY} bytes, this is ${body.size}" }
        return raw(kind, seq, tSendNs, body)
    }

    private fun raw(kind: Int, seq: Long, tSendNs: Long, body: ByteArray): ByteArray {
        val out = ByteArray(Wire.HEADER_BYTES + body.size + Wire.TAG_BYTES)
        writeHeader(out, kind, 0, seq, tSendNs)
        System.arraycopy(body, 0, out, Wire.HEADER_BYTES, body.size)
        seal(out, Wire.HEADER_BYTES + body.size)
        return out
    }

    /** Decodes `buf[0 until length]`. Nothing about the datagram is believed before its tag verifies. */
    fun decode(buf: ByteArray, length: Int = buf.size): Decoded {
        if (length < Wire.HEADER_BYTES + Wire.TAG_BYTES) return Decoded.Bad(Reject.TOO_SHORT)
        if (length > Wire.MAX_DATAGRAM) return Decoded.Bad(Reject.TOO_LONG)
        for (i in Wire.MAGIC.indices) if (buf[i] != Wire.MAGIC[i]) return Decoded.Bad(Reject.BAD_MAGIC)
        if (!verify(buf, length)) return Decoded.Bad(Reject.BAD_TAG)

        val bb = ByteBuffer.wrap(buf, 0, length).order(ByteOrder.LITTLE_ENDIAN)
        val kind = buf[Wire.OFF_KIND].toInt() and 0xFF
        val flags = buf[Wire.OFF_FLAGS].toInt() and 0xFF
        val count = bb.getShort(Wire.OFF_COUNT).toInt() and 0xFFFF
        val seq = bb.getInt(Wire.OFF_SEQ).toLong() and 0xFFFFFFFFL
        val reserved = bb.getInt(Wire.OFF_RESERVED)
        val tSendNs = bb.getLong(Wire.OFF_T_SEND)
        if (flags != 0 || reserved != 0) return Decoded.Bad(Reject.BAD_HEADER)

        val bodyAt = Wire.HEADER_BYTES
        val bodyLen = length - Wire.HEADER_BYTES - Wire.TAG_BYTES
        if (kind == Kind.SAMPLES) {
            if (count > Wire.MAX_SAMPLES || bodyLen != count * Wire.SAMPLE_BYTES) return Decoded.Bad(Reject.BAD_COUNT)
        } else if (count != 0) {
            return Decoded.Bad(Reject.BAD_COUNT)
        }

        return when (kind) {
            Kind.SAMPLES -> {
                val out = ArrayList<Sample>(count)
                for (i in 0 until count) {
                    val at = bodyAt + i * Wire.SAMPLE_BYTES
                    val sensor = buf[at].toInt() and 0xFF
                    if (!SensorId.valid(sensor)) return Decoded.Bad(Reject.BAD_BODY)
                    if (bb.getShort(at + 2).toInt() != 0) return Decoded.Bad(Reject.BAD_BODY)
                    out.add(
                        Sample(
                            sensor = sensor,
                            accuracy = buf[at + 1].toInt() and 0xFF,
                            tNs = bb.getLong(at + 4),
                            x = bb.getFloat(at + 12),
                            y = bb.getFloat(at + 16),
                            z = bb.getFloat(at + 20),
                            w = bb.getFloat(at + 24),
                        ),
                    )
                }
                Decoded.Ok(Packet.Samples(seq, tSendNs, out))
            }
            Kind.STATUS, Kind.HELLO -> {
                val json = String(buf, bodyAt, bodyLen, Charsets.UTF_8)
                try {
                    if (kind == Kind.STATUS) Decoded.Ok(Packet.Status(seq, tSendNs, json, StatusBody.fromJson(json)))
                    else Decoded.Ok(Packet.Hello(seq, tSendNs, json, HelloBody.fromJson(json)))
                } catch (e: RuntimeException) {
                    Decoded.Bad(Reject.BAD_BODY)
                }
            }
            Kind.HAPTIC -> {
                if (bodyLen != Wire.HAPTIC_BODY) return Decoded.Bad(Reject.BAD_BODY)
                val pattern = buf[bodyAt].toInt() and 0xFF
                if (!HapticPattern.valid(pattern)) return Decoded.Bad(Reject.BAD_BODY)
                Decoded.Ok(
                    Packet.Haptic(
                        seq, tSendNs,
                        pattern = pattern,
                        amplitude = buf[bodyAt + 1].toInt() and 0xFF,
                        ms = bb.getShort(bodyAt + 2).toInt() and 0xFFFF,
                    ),
                )
            }
            Kind.PING -> {
                if (bodyLen != Wire.PING_BODY) return Decoded.Bad(Reject.BAD_BODY)
                Decoded.Ok(Packet.Ping(seq, tSendNs, bb.getInt(bodyAt).toLong() and 0xFFFFFFFFL))
            }
            Kind.PONG -> {
                if (bodyLen != Wire.PONG_BODY) return Decoded.Bad(Reject.BAD_BODY)
                Decoded.Ok(Packet.Pong(seq, tSendNs, bb.getInt(bodyAt).toLong() and 0xFFFFFFFFL, bb.getLong(bodyAt + 4)))
            }
            else -> Decoded.Bad(Reject.UNKNOWN_KIND)
        }
    }

    companion object {
        fun u32(value: Long): Int {
            require(value in 0..0xFFFFFFFFL) { "not a u32: $value" }
            return value.toInt()
        }

        fun writeHeader(buf: ByteArray, kind: Int, count: Int, seq: Long, tSendNs: Long) {
            val bb = ByteBuffer.wrap(buf).order(ByteOrder.LITTLE_ENDIAN)
            bb.put(Wire.MAGIC)
            bb.put(kind.toByte())
            bb.put(0)
            bb.putShort(count.toShort())
            bb.putInt(u32(seq))
            bb.putInt(0)
            bb.putLong(tSendNs)
        }
    }
}

/**
 * One samples datagram, filled in place. The watch keeps a single instance for the life of a
 * stream: [add] until it says full or 20 ms have passed, [finish], send `bytes[0 until n]`, [reset].
 */
class SampleDatagram(private val codec: PacketCodec) {
    val bytes = ByteArray(Wire.MAX_DATAGRAM)
    private val bb: ByteBuffer = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)

    var count = 0
        private set

    val full: Boolean get() = count >= Wire.MAX_SAMPLES

    fun reset() {
        count = 0
    }

    /** False, and nothing written, when the datagram already holds 42 samples. */
    fun add(sensor: Int, accuracy: Int, tNs: Long, x: Float, y: Float, z: Float, w: Float): Boolean {
        if (count >= Wire.MAX_SAMPLES) return false
        require(SensorId.valid(sensor)) { "sensor is 1, 2 or 3" }
        val at = Wire.HEADER_BYTES + count * Wire.SAMPLE_BYTES
        bytes[at] = sensor.toByte()
        bytes[at + 1] = (accuracy and 0xFF).toByte()
        bb.putShort(at + 2, 0)
        bb.putLong(at + 4, tNs)
        bb.putFloat(at + 12, x)
        bb.putFloat(at + 16, y)
        bb.putFloat(at + 20, z)
        bb.putFloat(at + 24, w)
        count++
        return true
    }

    /** Writes the header and the tag. Returns the number of bytes to send. */
    fun finish(seq: Long, tSendNs: Long): Int {
        PacketCodec.writeHeader(bytes, Kind.SAMPLES, count, seq, tSendNs)
        return codec.seal(bytes, Wire.HEADER_BYTES + count * Wire.SAMPLE_BYTES)
    }
}
