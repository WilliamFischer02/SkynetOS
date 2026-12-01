package co.goob.skynet.watch.protocol

import java.io.File

/**
 * Writes `watch/vectors/packets-v1.json`: for every kind in Contract B the exact datagram bytes and
 * what they decode to, plus datagrams that must be dropped. The Python daemon's tests decode this
 * file, so two independent implementations agreeing on it is the proof that the wire format is one
 * format and not two.
 *
 * Deterministic: fixed inputs, fixed key order, LF line ends. `VectorsTest` fails when the file on
 * disk is not what this prints. Regenerate with `gradlew :protocol:generateVectors`.
 */
object Vectors {
    /** An obviously fake key: the bytes 00 01 02 .. 0f. Never a real pairing key. */
    const val TEST_KEY_HEX = "000102030405060708090a0b0c0d0e0f"

    /** A number written exactly as given (floats, whose spelling this file controls). */
    private class Lit(val text: String)

    private fun obj(vararg pairs: Pair<String, Any?>): Map<String, Any?> = linkedMapOf(*pairs)

    private fun sampleJson(s: Sample): Map<String, Any?> = obj(
        "sensor" to s.sensor,
        "sensor_name" to SensorId.name(s.sensor),
        "accuracy" to s.accuracy,
        "t_ns" to s.tNs,
        "x" to Lit(MiniJson.f32(s.x)),
        "y" to Lit(MiniJson.f32(s.y)),
        "z" to Lit(MiniJson.f32(s.z)),
        "w" to Lit(MiniJson.f32(s.w)),
    )

    private fun decodedJson(p: Packet, count: Int): LinkedHashMap<String, Any?> {
        val m = linkedMapOf<String, Any?>(
            "kind" to p.kind,
            "kind_name" to Kind.name(p.kind),
            "flags" to 0,
            "count" to count,
            "seq" to p.seq,
            "reserved" to 0,
            "t_send_ns" to p.tSendNs,
        )
        when (p) {
            is Packet.Samples -> m["samples"] = p.samples.map { sampleJson(it) }
            is Packet.Status -> {
                m["body_utf8"] = p.json
                m["json"] = MiniJson.parse(p.json)
            }
            is Packet.Hello -> {
                m["body_utf8"] = p.json
                m["json"] = MiniJson.parse(p.json)
            }
            is Packet.Haptic -> {
                m["pattern"] = p.pattern
                m["pattern_name"] = HapticPattern.name(p.pattern)
                m["amplitude"] = p.amplitude
                m["ms"] = p.ms
            }
            is Packet.Ping -> m["id"] = p.id
            is Packet.Pong -> {
                m["id"] = p.id
                m["t_watch_ns"] = p.tWatchNs
            }
        }
        return m
    }

    private fun valid(codec: PacketCodec, name: String, sender: String, about: String, bytes: ByteArray): Map<String, Any?> {
        val decoded = codec.decode(bytes)
        check(decoded is Decoded.Ok) { "$name does not decode: $decoded" }
        val count = if (decoded.packet is Packet.Samples) decoded.packet.samples.size else 0
        return obj(
            "name" to name,
            "sender" to sender,
            "about" to about,
            "length" to bytes.size,
            "hex" to Hex.encode(bytes),
            "tag_hex" to Hex.encode(bytes, bytes.size - Wire.TAG_BYTES, Wire.TAG_BYTES),
            "decoded" to decodedJson(decoded.packet, count),
        )
    }

    private fun invalid(codec: PacketCodec, name: String, why: String, bytes: ByteArray): Map<String, Any?> {
        val decoded = codec.decode(bytes)
        check(decoded is Decoded.Bad) { "$name was meant to be dropped and decodes" }
        return obj(
            "name" to name,
            "why" to why,
            "reject" to decoded.reason.name,
            "length" to bytes.size,
            "hex" to Hex.encode(bytes),
        )
    }

    /** The three samples every reader meets first: one of each sensor. */
    val THREE: List<Sample> = listOf(
        // 9.80665f is not exact in binary: its JSON spelling is the float32 widened to float64.
        Sample(SensorId.ACCEL, 3, 4_980_000_000L, 0.5f, -9.75f, 9.80665f, 0f),
        Sample(SensorId.GYRO, 3, 4_985_000_000L, -0.125f, 0.0625f, 2.5f, 0f),
        Sample(SensorId.GRV, 0, 4_990_000_000L, 0.5f, -0.5f, 0.5f, 0.5f),
    )

    /** Forty-two samples: the largest datagram the contract allows, 1,208 bytes. */
    fun fullBatch(): List<Sample> = List(Wire.MAX_SAMPLES) { i ->
        val sensor = i % 3 + 1
        Sample(
            sensor = sensor,
            accuracy = 3,
            tNs = 10_000_000_000L + i * 2_500_000L,
            x = i * 0.25f,
            y = -i * 0.5f,
            z = (i % 7) * 0.125f,
            w = if (sensor == SensorId.GRV) 1f else 0f,
        )
    }

    val STATUS = StatusBody(
        battery = 87, charging = false,
        rateAccel = 99.8f, rateGyro = 99.8f, rateGrv = 49.9f,
        rssi = -52, screenOn = false, dropped = 0,
    )

    /** Battery and signal unread, and a nonzero dropped count. */
    val STATUS_UNKNOWN = StatusBody(
        battery = null, charging = true,
        rateAccel = 100f, rateGyro = 0f, rateGrv = 0f,
        rssi = null, screenOn = true, dropped = 17,
    )

    /** Sensor names here are invented. Nothing in this file was read off a watch. */
    val HELLO = HelloBody(
        model = "TEST-WATCH", sdk = 36, app = "0.1.0",
        accel = SensorInfo("fake accelerometer", "fake vendor", 10000),
        gyro = SensorInfo("fake gyroscope", "fake vendor", 10000),
        grv = null,
    )

    fun render(): String {
        val key = Hex.decodeKey(TEST_KEY_HEX)!!
        val codec = PacketCodec(key)

        val three = codec.samples(1, 5_000_000_000L, THREE)
        val validList = listOf(
            valid(codec, "samples_three_sensors", "watch", "one sample from each sensor; 24 + 3 x 28 + 8 = 116 bytes", three),
            valid(codec, "samples_full_42", "watch", "the largest datagram allowed: 42 samples, 1,208 bytes", codec.samples(2, 10_105_000_000L, fullBatch())),
            valid(codec, "samples_seq_max", "watch", "seq is unsigned: 4,294,967,295. One accelerometer sample with accuracy 255 (Android's -1)", codec.samples(0xFFFFFFFFL, 86_400_000_000_123L, listOf(Sample(SensorId.ACCEL, 255, 86_400_000_000_000L, 0f, 0f, -1.5f, 0f)))),
            valid(codec, "status", "watch", "body is UTF-8 JSON, exactly body_utf8", codec.status(3, 6_000_000_000L, STATUS)),
            valid(codec, "status_unknown", "watch", "battery and rssi are null when the watch could not read them", codec.status(4, 7_000_000_000L, STATUS_UNKNOWN)),
            valid(codec, "hello", "watch", "body is UTF-8 JSON; a sensor the watch does not have is null", codec.hello(5, 8_000_000_000L, HELLO)),
            valid(codec, "haptic_tick", "pc", "u8 pattern, u8 amplitude, u16 ms", codec.haptic(1, 1_000_000_000L, HapticPattern.TICK, 128, 20)),
            valid(codec, "haptic_double", "pc", "u8 pattern, u8 amplitude, u16 ms", codec.haptic(2, 1_100_000_000L, HapticPattern.DOUBLE, 200, 40)),
            valid(codec, "haptic_long", "pc", "ms is unsigned 16-bit, little-endian: 400 is 90 01", codec.haptic(3, 1_200_000_000L, HapticPattern.LONG, 255, 400)),
            valid(codec, "ping", "pc", "u32 id; this one has the top bit set: 3,735,928,559", codec.ping(4, 1_300_000_000L, 0xDEADBEEFL)),
            valid(codec, "pong", "watch", "u32 id, i64 t_watch_ns (the watch's elapsedRealtimeNanos when it answered)", codec.pong(6, 9_000_000_500L, 0xDEADBEEFL, 9_000_000_000L)),
        )

        val wrongTag = three.copyOf()
        wrongTag[wrongTag.size - 1] = (wrongTag[wrongTag.size - 1].toInt() xor 0x01).toByte()

        val truncated = three.copyOf(three.size - 10)

        // A header that promises three samples over a body holding two, signed correctly: an honest
        // sender cannot make it, and a decoder that trusts count without checking length reads past the end.
        val short = codec.samples(1, 5_000_000_000L, THREE.take(2))
        val lying = short.copyOf()
        lying[Wire.OFF_COUNT] = 3
        codec.seal(lying, lying.size - Wire.TAG_BYTES)

        val invalidList = listOf(
            invalid(codec, "wrong_tag", "samples_three_sensors with the lowest bit of its last byte flipped", wrongTag),
            invalid(codec, "truncated", "samples_three_sensors with its last 10 bytes missing, so its last 8 bytes are no longer its tag", truncated),
            invalid(codec, "count_exceeds_body", "count says 3, the body holds 2 samples, and the tag is VALID for these bytes: drop on the length check, not the tag", lying),
        )

        val root = obj(
            "format" to "skynet-watch-packet-vectors",
            "version" to 1,
            "contract" to "docs/13-GESTURE.md, Contract B: Watch packet v1",
            "generated_by" to "watch/protocol, co.goob.skynet.watch.protocol.Vectors (gradlew :protocol:generateVectors)",
            "notes" to listOf(
                "key_hex is a FAKE test key (bytes 00..0f). It pairs nothing.",
                "Every entry in valid must verify and decode to exactly its decoded value; every entry in invalid must be dropped.",
                "tag = first 8 bytes of HMAC-SHA256(key, every byte before the tag). All integers little-endian.",
                "Sample x y z w are float32; the numbers here are those float32 values widened to float64, so compare them exactly.",
                "seq, id and count are unsigned; t_send_ns, t_ns and t_watch_ns are signed 64-bit.",
                "reject names the Kotlin decoder's reason. The contract only requires that the datagram is dropped.",
                "Model and sensor names in hello are invented. Nothing in this file was measured on a watch.",
            ),
            "key_hex" to TEST_KEY_HEX,
            "limits" to obj(
                "max_datagram" to Wire.MAX_DATAGRAM,
                "header" to Wire.HEADER_BYTES,
                "tag" to Wire.TAG_BYTES,
                "sample" to Wire.SAMPLE_BYTES,
                "max_samples" to Wire.MAX_SAMPLES,
                "max_json_body" to Wire.MAX_BODY,
            ),
            "valid" to validList,
            "invalid" to invalidList,
        )

        val sb = StringBuilder()
        write(sb, root, 0)
        sb.append('\n')
        return sb.toString()
    }

    private fun scalar(v: Any?): Boolean = v == null || v is String || v is Number || v is Boolean || v is Lit

    private fun flat(v: Any?): Boolean = when (v) {
        is Map<*, *> -> v.values.all { scalar(it) }
        else -> false
    }

    private fun write(sb: StringBuilder, v: Any?, depth: Int) {
        when (v) {
            null -> sb.append("null")
            is Lit -> sb.append(v.text)
            is String -> sb.append(MiniJson.quote(v))
            is Boolean -> sb.append(v.toString())
            is Double -> sb.append(v.toString())
            is Float -> sb.append(MiniJson.f32(v))
            is Number -> sb.append(v.toLong().toString())
            is Map<*, *> -> {
                if (v.isEmpty()) { sb.append("{}"); return }
                if (flat(v) && depth >= 3) {
                    // A row of scalars (one sample, the limits) reads better on one line.
                    sb.append('{')
                    var first = true
                    for ((k, x) in v) {
                        if (!first) sb.append(", ")
                        first = false
                        sb.append(MiniJson.quote(k as String)).append(": ")
                        write(sb, x, depth + 1)
                    }
                    sb.append('}')
                    return
                }
                sb.append("{\n")
                var first = true
                for ((k, x) in v) {
                    if (!first) sb.append(",\n")
                    first = false
                    indent(sb, depth + 1)
                    sb.append(MiniJson.quote(k as String)).append(": ")
                    write(sb, x, depth + 1)
                }
                sb.append('\n')
                indent(sb, depth)
                sb.append('}')
            }
            is List<*> -> {
                if (v.isEmpty()) { sb.append("[]"); return }
                sb.append("[\n")
                for ((i, x) in v.withIndex()) {
                    if (i > 0) sb.append(",\n")
                    indent(sb, depth + 1)
                    write(sb, x, depth + 1)
                }
                sb.append('\n')
                indent(sb, depth)
                sb.append(']')
            }
            else -> throw IllegalArgumentException("cannot write ${v::class}")
        }
    }

    private fun indent(sb: StringBuilder, depth: Int) {
        repeat(depth) { sb.append("  ") }
    }

    @JvmStatic
    fun main(args: Array<String>) {
        val text = render()
        if (args.isEmpty()) {
            print(text)
            return
        }
        val out = File(args[0])
        out.parentFile?.mkdirs()
        out.writeBytes(text.toByteArray(Charsets.UTF_8))
        println("wrote ${out.path} (${text.toByteArray(Charsets.UTF_8).size} bytes)")
    }
}
