package co.goob.skynet.watch.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class OutboxTest {
    private val key = Hex.decodeKey(Vectors.TEST_KEY_HEX)!!
    private val codec = PacketCodec(key)
    private val ms = 1_000_000L

    private fun StreamOutbox.sample(nowNs: Long, sensor: Int = SensorId.GYRO) =
        addSample(nowNs, sensor, 3, nowNs, 1f, 2f, 3f, 0f)

    private fun decode(out: Outgoing): Packet {
        val d = codec.decode(out.bytes)
        assertIs<Decoded.Ok>(d)
        return d.packet
    }

    private fun drain(box: StreamOutbox): List<Packet> {
        val all = ArrayList<Packet>()
        while (true) all.add(decode(box.poll() ?: break))
        return all
    }

    @Test
    fun aBatchGoesOutWhenItsFirstSampleIsTwentyMillisecondsOld() {
        val box = StreamOutbox(key, firstSeq = 1)
        box.sample(0)
        box.sample(5 * ms)
        box.sample(19 * ms)
        assertEquals(0, box.queued, "19 ms: still batching")
        box.sample(20 * ms)
        assertEquals(1, box.queued)
        val p = decode(box.poll()!!)
        assertIs<Packet.Samples>(p)
        assertEquals(4, p.samples.size)
        assertEquals(20 * ms, p.tSendNs, "t_send_ns is the moment it was sealed")
    }

    @Test
    fun theTimerSendsABatchNoFurtherSampleWouldHaveFlushed() {
        val box = StreamOutbox(key, firstSeq = 1)
        box.sample(0)
        box.tick(10 * ms)
        assertEquals(0, box.queued)
        box.tick(20 * ms)
        assertEquals(1, box.queued)
        box.tick(40 * ms)
        assertEquals(1, box.queued, "an empty batch sends nothing")
    }

    @Test
    fun neverMoreThanFortyTwoSamplesADatagram() {
        val box = StreamOutbox(key, firstSeq = 1, capacity = 64)
        // 1 kHz on three sensors: 60 readings inside one 20 ms window.
        for (i in 0 until 100) box.sample(i * (ms / 5))
        box.flush(21 * ms)
        val packets = drain(box)
        var total = 0
        for (p in packets) {
            assertIs<Packet.Samples>(p)
            assertTrue(p.samples.size <= Wire.MAX_SAMPLES)
            total += p.samples.size
        }
        assertEquals(100, total, "every reading is sent exactly once")
        assertEquals(42, (packets[0] as Packet.Samples).samples.size, "a full batch goes at once, not at 20 ms")
    }

    @Test
    fun seqRisesByOneAcrossEveryKind() {
        val box = StreamOutbox(key, firstSeq = 100)
        box.hello(0, Vectors.HELLO)
        box.sample(1 * ms)
        box.flush(2 * ms)
        box.status(3 * ms, Vectors.STATUS)
        box.pong(4 * ms, 7)
        box.sample(5 * ms)
        box.flush(6 * ms)
        val packets = drain(box)
        assertEquals(listOf(100L, 101L, 102L, 103L, 104L), packets.map { it.seq })
        assertEquals(listOf(Kind.HELLO, Kind.SAMPLES, Kind.STATUS, Kind.PONG, Kind.SAMPLES), packets.map { it.kind })
        assertEquals(105, box.nextSeq)

        val pong = packets[3]
        assertIs<Packet.Pong>(pong)
        assertEquals(7, pong.id)
        assertEquals(4 * ms, pong.tWatchNs)
    }

    @Test
    fun whenTheNetworkStallsTheOldestGoesAndIsCounted() {
        val box = StreamOutbox(key, firstSeq = 1, capacity = 3)
        for (batch in 0 until 5) {
            repeat(10) { box.sample(batch * 100 * ms + it) }
            box.flush(batch * 100 * ms + 50)
        }
        assertEquals(3, box.queued)
        assertEquals(20, box.dropped, "two datagrams of ten samples were pushed out")
        assertEquals(listOf(3L, 4L, 5L), drain(box).map { it.seq }, "the newest survive, and the gap in seq shows the loss")

        box.countDropped(4)
        assertEquals(24, box.dropped)
    }

    @Test
    fun aStatusPushedOutCostsNoSamples() {
        val box = StreamOutbox(key, firstSeq = 1, capacity = 1)
        box.status(0, Vectors.STATUS)
        box.status(1, Vectors.STATUS)
        assertEquals(0, box.dropped)
        assertEquals(1, box.queued)
    }

    @Test
    fun theLastSeqIsUsedAndThenItStops() {
        val box = StreamOutbox(key, firstSeq = 0xFFFFFFFEL)
        box.pong(0, 1)
        box.pong(0, 2)
        assertFalse(box.exhausted)
        assertEquals(listOf(0xFFFFFFFEL, 0xFFFFFFFFL), drain(box).map { it.seq })

        box.pong(0, 3)
        box.sample(1)
        box.flush(2)
        assertTrue(box.exhausted, "v1 has no wrap: a seq that went back to 0 would be dropped by the receiver")
        assertEquals(0, box.queued)
        assertEquals(1, box.dropped)
    }

    @Test
    fun takeWaitsAndReturnsNullWhenNothingComes() {
        val box = StreamOutbox(key, firstSeq = 1)
        assertNull(box.take(0))
        assertNull(box.take(5))
        val t = Thread { Thread.sleep(30); box.pong(0, 9) }
        t.start()
        val got = box.take(5000)
        t.join()
        assertIs<Packet.Pong>(decode(got!!))
    }

    @Test
    fun aPcDatagramMustAdvanceUnlessTheLinkHasBeenQuiet() {
        val s = 1_000_000_000L
        val seq = PeerSeq(resetAfterNs = 5 * s)
        assertTrue(seq.accept(10, 0), "the first is taken whatever it is")
        assertFalse(seq.accept(10, 1 * s), "a repeat")
        assertFalse(seq.accept(9, 1 * s), "an older one")
        assertTrue(seq.accept(11, 2 * s))
        assertTrue(seq.accept(500, 3 * s), "gaps are fine")
        assertFalse(seq.accept(1, 4 * s), "going back while the link is live")
        assertTrue(seq.accept(1, 9 * s), "a restarted daemon counts from the start again; after 5 quiet seconds it is believed")
        assertFalse(seq.accept(1, 10 * s))
        assertTrue(seq.accept(2, 10 * s))
    }
}
