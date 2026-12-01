package co.goob.skynet.watch.protocol

import java.nio.ByteBuffer
import java.nio.ByteOrder
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class PacketTest {
    private val key = Hex.decodeKey(Vectors.TEST_KEY_HEX)!!
    private val codec = PacketCodec(key)

    /** HMAC-SHA256 worked out here, not through the codec, so the tag is checked against the definition. */
    private fun tagOf(key: ByteArray, signed: ByteArray): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(key, "HmacSHA256"))
        return mac.doFinal(signed).copyOf(8)
    }

    private fun ok(bytes: ByteArray): Packet {
        val d = codec.decode(bytes)
        assertIs<Decoded.Ok>(d, "expected a packet, got $d")
        return d.packet
    }

    private fun bad(bytes: ByteArray, length: Int = bytes.size): Reject {
        val d = codec.decode(bytes, length)
        assertIs<Decoded.Bad>(d, "expected a drop, got $d")
        return d.reason
    }

    /** Changes one byte and signs the result again, so only the structural check can object. */
    private fun resigned(bytes: ByteArray, at: Int, value: Int): ByteArray {
        val out = bytes.copyOf()
        out[at] = value.toByte()
        codec.seal(out, out.size - Wire.TAG_BYTES)
        return out
    }

    @Test
    fun hmacIsTheStandardOne() {
        // RFC 4231 test case 2: key "Jefe", data "what do ya want for nothing?".
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec("Jefe".toByteArray(), "HmacSHA256"))
        assertEquals(
            "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
            Hex.encode(mac.doFinal("what do ya want for nothing?".toByteArray())),
        )
    }

    @Test
    fun headerIsLaidOutByteForByte() {
        val bytes = codec.samples(0x01020304L, 0x1122334455667788L, Vectors.THREE)
        assertEquals(24 + 3 * 28 + 8, bytes.size)
        assertEquals("534b5731", Hex.encode(bytes, 0, 4), "magic SKW1")
        assertEquals(1, bytes[4].toInt(), "kind")
        assertEquals(0, bytes[5].toInt(), "flags")
        assertEquals("0300", Hex.encode(bytes, 6, 2), "count, little-endian")
        assertEquals("04030201", Hex.encode(bytes, 8, 4), "seq, little-endian")
        assertEquals("00000000", Hex.encode(bytes, 12, 4), "reserved")
        assertEquals("8877665544332211", Hex.encode(bytes, 16, 8), "t_send_ns, little-endian")
    }

    @Test
    fun sampleIsTwentyEightBytesLaidOutByteForByte() {
        val s = Sample(SensorId.GRV, 2, 0x0102030405060708L, 1f, -2f, 0.5f, 0.25f)
        val bytes = codec.samples(1, 0, listOf(s))
        val at = Wire.HEADER_BYTES
        assertEquals(24 + 28 + 8, bytes.size)
        assertEquals("03", Hex.encode(bytes, at, 1), "sensor")
        assertEquals("02", Hex.encode(bytes, at + 1, 1), "accuracy")
        assertEquals("0000", Hex.encode(bytes, at + 2, 2), "u16 zero")
        assertEquals("0807060504030201", Hex.encode(bytes, at + 4, 8), "t_ns")
        assertEquals("0000803f", Hex.encode(bytes, at + 12, 4), "x = 1.0")
        assertEquals("000000c0", Hex.encode(bytes, at + 16, 4), "y = -2.0")
        assertEquals("0000003f", Hex.encode(bytes, at + 20, 4), "z = 0.5")
        assertEquals("0000803e", Hex.encode(bytes, at + 24, 4), "w = 0.25")
    }

    @Test
    fun tagIsTheFirstEightBytesOfHmacOverEverythingBeforeIt() {
        val all = listOf(
            codec.samples(1, 5, Vectors.THREE),
            codec.status(2, 6, Vectors.STATUS),
            codec.hello(3, 7, Vectors.HELLO),
            codec.haptic(4, 8, HapticPattern.DOUBLE, 200, 40),
            codec.ping(5, 9, 77),
            codec.pong(6, 10, 77, 123456789L),
        )
        for (bytes in all) {
            val signed = bytes.copyOf(bytes.size - 8)
            assertContentEquals(tagOf(key, signed), bytes.copyOfRange(bytes.size - 8, bytes.size))
            assertTrue(codec.verify(bytes, bytes.size))
        }
    }

    @Test
    fun everyKindRoundTrips() {
        assertEquals(Packet.Samples(1, 5, Vectors.THREE), ok(codec.samples(1, 5, Vectors.THREE)))
        assertEquals(Packet.Samples(9, 5, emptyList()), ok(codec.samples(9, 5, emptyList())))

        val status = ok(codec.status(2, 6, Vectors.STATUS))
        assertIs<Packet.Status>(status)
        assertEquals(Vectors.STATUS, status.status)
        assertEquals(2, status.seq)
        assertEquals(6, status.tSendNs)

        val unknown = ok(codec.status(2, 6, Vectors.STATUS_UNKNOWN))
        assertIs<Packet.Status>(unknown)
        assertNull(unknown.status.battery)
        assertNull(unknown.status.rssi)
        assertEquals(Vectors.STATUS_UNKNOWN, unknown.status)

        val hello = ok(codec.hello(3, 7, Vectors.HELLO))
        assertIs<Packet.Hello>(hello)
        assertEquals(Vectors.HELLO, hello.hello)
        assertNull(hello.hello.grv, "a sensor the watch lacks is null")

        assertEquals(Packet.Haptic(4, 8, HapticPattern.TICK, 0, 0), ok(codec.haptic(4, 8, HapticPattern.TICK, 0, 0)))
        assertEquals(Packet.Haptic(4, 8, HapticPattern.LONG, 255, 65535), ok(codec.haptic(4, 8, HapticPattern.LONG, 255, 65535)))
        assertEquals(Packet.Ping(5, 9, 0xFFFFFFFFL), ok(codec.ping(5, 9, 0xFFFFFFFFL)))
        assertEquals(Packet.Pong(6, 10, 0xDEADBEEFL, Long.MAX_VALUE), ok(codec.pong(6, 10, 0xDEADBEEFL, Long.MAX_VALUE)))
    }

    @Test
    fun statusJsonIsTheContractsShape() {
        assertEquals(
            "{\"battery\":87,\"charging\":false,\"rate\":{\"accel\":99.8,\"gyro\":99.8,\"grv\":49.9},\"rssi\":-52,\"screen\":\"off\",\"dropped\":0}",
            Vectors.STATUS.toJson(),
        )
        assertEquals(
            "{\"battery\":null,\"charging\":true,\"rate\":{\"accel\":100.0,\"gyro\":0.0,\"grv\":0.0},\"rssi\":null,\"screen\":\"on\",\"dropped\":17}",
            Vectors.STATUS_UNKNOWN.toJson(),
        )
    }

    @Test
    fun seqIsAnUnsignedThirtyTwoBitNumber() {
        val bytes = codec.samples(0xFFFFFFFFL, 0, emptyList())
        assertEquals("ffffffff", Hex.encode(bytes, 8, 4))
        assertEquals(0xFFFFFFFFL, ok(bytes).seq)
        assertFailsWith<IllegalArgumentException> { codec.samples(0x100000000L, 0, emptyList()) }
        assertFailsWith<IllegalArgumentException> { codec.samples(-1, 0, emptyList()) }
    }

    @Test
    fun androidsMinusOneAccuracyTravelsAs255() {
        val p = ok(codec.samples(1, 0, listOf(Sample(SensorId.ACCEL, -1 and 0xFF, 1, 0f, 0f, 0f, 0f))))
        assertIs<Packet.Samples>(p)
        assertEquals(255, p.samples[0].accuracy)

        val d = SampleDatagram(codec)
        d.add(SensorId.GYRO, -1, 1, 0f, 0f, 0f, 0f)
        val n = d.finish(1, 0)
        val q = ok(d.bytes.copyOf(n))
        assertIs<Packet.Samples>(q)
        assertEquals(255, q.samples[0].accuracy)
    }

    @Test
    fun fortyTwoSamplesFitAndFortyThreeDoNot() {
        val full = codec.samples(1, 0, Vectors.fullBatch())
        assertEquals(1208, full.size)
        assertTrue(full.size <= Wire.MAX_DATAGRAM)
        assertTrue(Wire.HEADER_BYTES + 43 * Wire.SAMPLE_BYTES + Wire.TAG_BYTES > Wire.MAX_DATAGRAM, "43 would be over the cap")
        val p = ok(full)
        assertIs<Packet.Samples>(p)
        assertEquals(42, p.samples.size)

        val extra = Vectors.fullBatch() + Vectors.THREE[0]
        assertFailsWith<IllegalArgumentException> { codec.samples(1, 0, extra) }

        val d = SampleDatagram(codec)
        repeat(42) { assertTrue(d.add(SensorId.ACCEL, 3, it.toLong(), 0f, 0f, 0f, 0f)) }
        assertTrue(d.full)
        assertFalse(d.add(SensorId.ACCEL, 3, 99, 0f, 0f, 0f, 0f), "the 43rd is refused")
        assertEquals(42, d.count)
        assertEquals(1208, d.finish(1, 0))
    }

    @Test
    fun aDatagramIsReusedCleanly() {
        val d = SampleDatagram(codec)
        repeat(5) { d.add(SensorId.ACCEL, 3, it.toLong(), 1f, 2f, 3f, 0f) }
        d.finish(1, 0)
        d.reset()
        d.add(SensorId.GYRO, 3, 7, 4f, 5f, 6f, 0f)
        val n = d.finish(2, 9)
        assertEquals(24 + 28 + 8, n)
        assertEquals(Packet.Samples(2, 9, listOf(Sample(SensorId.GYRO, 3, 7, 4f, 5f, 6f, 0f))), ok(d.bytes.copyOf(n)))
    }

    @Test
    fun aJsonBodyNeverOutgrowsTheDatagram() {
        val long = "x".repeat(5000)
        val wide = "é中".repeat(2000)
        val hello = HelloBody(long, 36, long, SensorInfo(wide, wide, 1), SensorInfo(long, wide, 2), SensorInfo(wide, long, 3))
        val bytes = codec.hello(1, 0, hello)
        assertTrue(bytes.size <= Wire.MAX_DATAGRAM, "hello is ${bytes.size} bytes")
        val p = ok(bytes)
        assertIs<Packet.Hello>(p)
        assertEquals(36, p.hello.sdk)
        assertEquals(1, p.hello.accel!!.minDelay)
        assertTrue(p.json.all { it.code in 0x20..0x7E }, "non-ASCII is escaped, so the body is plain ASCII")
    }

    @Test
    fun anythingButTheExactBytesIsDropped() {
        val good = codec.samples(1, 5, Vectors.THREE)
        for (i in good.indices) {
            for (bit in 0 until 8) {
                val flipped = good.copyOf()
                flipped[i] = (flipped[i].toInt() xor (1 shl bit)).toByte()
                assertIs<Decoded.Bad>(codec.decode(flipped), "byte $i bit $bit flipped was accepted")
            }
        }
    }

    @Test
    fun dropsAreNamed() {
        val good = codec.samples(1, 5, Vectors.THREE)
        assertEquals(Reject.TOO_SHORT, bad(good, 31))
        assertEquals(Reject.TOO_SHORT, bad(ByteArray(0)))
        assertEquals(Reject.TOO_LONG, bad(ByteArray(1233)))
        assertEquals(Reject.BAD_MAGIC, bad(resigned(good, 3, '2'.code)))
        assertEquals(Reject.BAD_TAG, bad(good.copyOf(good.size - 10)))
        assertEquals(Reject.BAD_TAG, bad(good, good.size - 1))
        assertEquals(Reject.BAD_HEADER, bad(resigned(good, Wire.OFF_FLAGS, 1)))
        assertEquals(Reject.BAD_HEADER, bad(resigned(good, Wire.OFF_RESERVED + 2, 1)))
        assertEquals(Reject.UNKNOWN_KIND, bad(resigned(codec.ping(1, 0, 1), Wire.OFF_KIND, 99)))
        assertEquals(Reject.BAD_COUNT, bad(resigned(good, Wire.OFF_COUNT, 2)), "count below the body")
        assertEquals(Reject.BAD_COUNT, bad(resigned(good, Wire.OFF_COUNT, 4)), "count above the body")
        assertEquals(Reject.BAD_COUNT, bad(resigned(codec.ping(1, 0, 1), Wire.OFF_COUNT, 1)), "count on a kind that has none")
        assertEquals(Reject.BAD_BODY, bad(resigned(good, Wire.HEADER_BYTES, 9)), "sensor 9")
        assertEquals(Reject.BAD_BODY, bad(resigned(good, Wire.HEADER_BYTES + 2, 1)), "the sample's u16 0")
        assertEquals(Reject.BAD_BODY, bad(resigned(codec.haptic(1, 0, 1, 0, 0), Wire.HEADER_BYTES, 4)), "pattern 4")
        assertEquals(Reject.BAD_BODY, bad(resigned(codec.status(1, 0, Vectors.STATUS), Wire.HEADER_BYTES, '['.code)), "status that is not JSON")

        // A ping with a pong's kind byte: right tag, wrong body length for the kind.
        assertEquals(Reject.BAD_BODY, bad(resigned(codec.ping(1, 0, 1), Wire.OFF_KIND, Kind.PONG)))

        // A 43-sample datagram, signed correctly: under the size cap check it is TOO_LONG before anything else.
        val over = ByteArray(Wire.HEADER_BYTES + 43 * Wire.SAMPLE_BYTES + Wire.TAG_BYTES)
        PacketCodec.writeHeader(over, Kind.SAMPLES, 43, 1, 0)
        for (i in 0 until 43) over[Wire.HEADER_BYTES + i * Wire.SAMPLE_BYTES] = 1
        codec.seal(over, over.size - Wire.TAG_BYTES)
        assertEquals(Reject.TOO_LONG, bad(over))
    }

    @Test
    fun anotherKeyVerifiesNothing() {
        val other = PacketCodec(ByteArray(16) { 0x55 })
        val bytes = other.ping(1, 0, 1)
        assertEquals(Reject.BAD_TAG, bad(bytes))
        assertFalse(codec.verify(bytes, bytes.size))
        assertTrue(other.verify(bytes, bytes.size))
    }

    @Test
    fun theKeyIsSixteenBytesOfHex() {
        assertEquals(16, Hex.decodeKey("000102030405060708090a0b0c0d0e0f")!!.size)
        assertEquals(16, Hex.decodeKey("000102030405060708090A0B0C0D0E0F")!!.size, "upper case is read")
        assertNull(Hex.decodeKey(null))
        assertNull(Hex.decodeKey(""))
        assertNull(Hex.decodeKey("0001"))
        assertNull(Hex.decodeKey("000102030405060708090a0b0c0d0e0f00"))
        assertNull(Hex.decodeKey("zz0102030405060708090a0b0c0d0e0f"))
        assertFailsWith<IllegalArgumentException> { PacketCodec(ByteArray(15)) }
        assertFailsWith<IllegalArgumentException> { PacketCodec(ByteArray(32)) }
    }

    @Test
    fun decodeReadsOnlyTheLengthItIsGiven() {
        // A receive buffer is bigger than the datagram in it; the bytes after `length` are not the tag.
        val good = codec.ping(7, 8, 9)
        val buf = ByteArray(Wire.MAX_DATAGRAM) { 0x7F }
        System.arraycopy(good, 0, buf, 0, good.size)
        val d = codec.decode(buf, good.size)
        assertIs<Decoded.Ok>(d)
        assertEquals(Packet.Ping(7, 8, 9), d.packet)
    }

    @Test
    fun littleEndianThroughout() {
        val bytes = codec.pong(1, 2, 0x0A0B0C0DL, 0x0102030405060708L)
        val bb = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
        assertEquals(0x0A0B0C0D, bb.getInt(24))
        assertEquals(0x0102030405060708L, bb.getLong(28))
        val h = codec.haptic(1, 2, HapticPattern.LONG, 255, 400)
        assertEquals("03ff9001", Hex.encode(h, 24, 4))
    }
}
