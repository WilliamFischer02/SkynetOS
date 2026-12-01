package co.goob.skynet.watch.protocol

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class GateTest {
    private val key = Hex.decodeKey(Vectors.TEST_KEY_HEX)!!
    private val codec = PacketCodec(key)
    private val s = 1_000_000_000L

    private fun PcGate.take(bytes: ByteArray, nowNs: Long): Packet? = accept(bytes, bytes.size, nowNs)

    @Test
    fun aReflectedWatchDatagramDoesNotMoveThePcCounter() {
        val gate = PcGate(key)
        assertIs<Packet.Haptic>(gate.take(codec.haptic(10, 0, HapticPattern.TICK, 0, 0), 1 * s))

        // The watch's own samples datagram, tag valid, seq far beyond the PC's, sent back to it.
        val reflected = codec.samples(4_000_000_000L, 0, Vectors.THREE)
        assertNull(gate.take(reflected, 2 * s))
        assertEquals(PcDrop.NOT_FOR_THE_WATCH, gate.lastDrop)

        // The real PC's next haptic, seq 11, is still accepted: the counter stayed at 10.
        val next = gate.take(codec.haptic(11, 0, HapticPattern.DOUBLE, 200, 0), 3 * s)
        assertIs<Packet.Haptic>(next)
        assertEquals(11, next.seq)
        assertNull(gate.lastDrop)
    }

    @Test
    fun noKindButHapticAndPingIsEverAccepted() {
        val watchKinds = listOf(
            codec.samples(900, 0, Vectors.THREE),
            codec.samples(901, 0, emptyList()),
            codec.status(902, 0, Vectors.STATUS),
            codec.hello(903, 0, Vectors.HELLO),
            codec.pong(904, 0, 1, 2),
        )
        val gate = PcGate(key)
        for (bytes in watchKinds) {
            assertNull(gate.take(bytes, 1 * s))
            assertEquals(PcDrop.NOT_FOR_THE_WATCH, gate.lastDrop)
        }
        // None of them counted as "the first datagram", either: seq 1 is still new.
        assertIs<Packet.Ping>(gate.take(codec.ping(1, 0, 7), 1 * s))
        assertIs<Packet.Haptic>(gate.take(codec.haptic(2, 0, HapticPattern.LONG, 255, 400), 1 * s))
    }

    @Test
    fun aReflectedDatagramDoesNotTouchTheQuietClock() {
        // After 5 quiet seconds any seq is taken as a new session. A reflected datagram must not
        // count as "heard from the PC", so it neither opens that door nor holds it shut.
        val gate = PcGate(key, resetAfterNs = 5 * s)
        assertIs<Packet.Ping>(gate.take(codec.ping(50, 0, 1), 0))
        assertNull(gate.take(codec.samples(60, 0, Vectors.THREE), 4 * s))
        assertNull(gate.take(codec.ping(3, 0, 2), 4 * s), "4 s after the last accepted datagram: still the old session")
        assertEquals(PcDrop.STALE, gate.lastDrop)
        assertIs<Packet.Ping>(gate.take(codec.ping(3, 0, 2), 6 * s), "6 s after it: a restarted daemon is believed")
    }

    @Test
    fun theTagIsCheckedBeforeAnythingElse() {
        val gate = PcGate(key)
        assertIs<Packet.Ping>(gate.take(codec.ping(5, 0, 1), 1 * s))

        val other = PacketCodec(ByteArray(16) { 0x33 })
        assertNull(gate.take(other.ping(6, 0, 1), 1 * s))
        assertEquals(PcDrop.UNVERIFIED, gate.lastDrop)
        val forged = codec.haptic(999, 0, HapticPattern.TICK, 0, 0)
        forged[forged.size - 1] = (forged[forged.size - 1].toInt() xor 1).toByte()
        assertNull(gate.take(forged, 1 * s))
        assertEquals(PcDrop.UNVERIFIED, gate.lastDrop)
        assertNull(gate.take(ByteArray(10), 1 * s))
        assertEquals(PcDrop.UNVERIFIED, gate.lastDrop)

        // Neither forgery advanced the counter.
        assertIs<Packet.Ping>(gate.take(codec.ping(6, 0, 2), 1 * s))
    }

    @Test
    fun aRepeatedHapticIsStale() {
        val gate = PcGate(key)
        val haptic = codec.haptic(7, 0, HapticPattern.TICK, 0, 0)
        assertIs<Packet.Haptic>(gate.take(haptic, 1 * s))
        assertNull(gate.take(haptic, 2 * s))
        assertEquals(PcDrop.STALE, gate.lastDrop)
    }

    @Test
    fun eachKeyKeepsItsOwnSeqAndNoneStartsOver() {
        val a = SeqLedger.idOf(ByteArray(16) { 1 })
        val b = SeqLedger.idOf(ByteArray(16) { 2 })
        assertNotEquals(a, b)
        assertEquals(16, a.length)
        assertEquals(a, SeqLedger.idOf(ByteArray(16) { 1 }), "the same key always has the same fingerprint")

        var ledger = SeqLedger.decode(null)
        assertEquals(1, ledger.next(a), "a key never seen starts at 1")
        ledger.put(a, 5000)
        ledger.put(b, 40)
        ledger = SeqLedger.decode(ledger.encode()) // as if the app restarted
        assertEquals(40, ledger.next(b))
        ledger.put(b, 90)
        // Back to the first key after using another: it carries on, it does not go back to 1.
        assertEquals(5000, ledger.next(a))
        assertEquals(90, ledger.next(b))
    }

    @Test
    fun theLedgerRemembersTheEightMostRecentKeys() {
        val ids = (1..9).map { n -> SeqLedger.idOf(ByteArray(16) { n.toByte() }) }
        val ledger = SeqLedger.decode(null)
        for ((i, id) in ids.take(8).withIndex()) ledger.put(id, 100L + i)
        ledger.put(ids[0], 777) // the oldest is used again, so it is now the newest
        ledger.put(ids[8], 900) // a ninth key pushes out the least recently used, which is ids[1]
        assertEquals(8, ledger.size)
        assertEquals(777, ledger.next(ids[0]))
        assertEquals(1, ledger.next(ids[1]), "forgotten: treated as a new key")
        assertEquals(102, ledger.next(ids[2]))
        assertEquals(900, ledger.next(ids[8]))

        val again = SeqLedger.decode(ledger.encode())
        assertEquals(ledger.encode(), again.encode())
        assertEquals(8, again.size)
    }

    @Test
    fun aDamagedLedgerLosesOnlyTheDamagedEntries() {
        val a = SeqLedger.idOf(ByteArray(16) { 9 })
        val f = "f".repeat(16)
        val ledger = SeqLedger.decode("garbage,$a:1234,short:5,${a.dropLast(1)}z:7,$a,:,$f:0,$f:-4")
        assertEquals(1, ledger.size)
        assertEquals(1234, ledger.next(a))
        assertEquals(0, SeqLedger.decode("").size)
        assertTrue(SeqLedger.decode("").encode().isEmpty())
    }
}
