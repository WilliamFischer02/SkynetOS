package co.goob.skynet.watch.protocol

import java.security.MessageDigest

/** Why a datagram that reached the watch was not acted on. */
enum class PcDrop {
    /** Malformed, or its tag does not verify. */
    UNVERIFIED,

    /** Verified, but not one of the two kinds the PC may send (haptic, ping). */
    NOT_FOR_THE_WATCH,

    /** A haptic or ping whose seq does not advance. */
    STALE,
}

/**
 * Everything that decides whether the watch acts on a datagram, in the order that matters:
 * the tag, then the kind, then the seq.
 *
 * The order is the point. Both directions are signed with the same key, so one of the watch's OWN
 * datagrams, captured and sent back to it from the PC's address, carries a valid tag. Its seq is
 * the watch's counter, which is unrelated to the PC's and usually far ahead of it. If the seq were
 * recorded before the kind was checked, that one reflected datagram would move the PC-side counter
 * past anything the real PC will send for a long time, silencing its haptics. So a datagram that
 * is not a haptic or a ping is dropped before it can touch the counter, and it does not count as
 * having heard from the PC.
 */
class PcGate(key: ByteArray, resetAfterNs: Long = 5_000_000_000L) {
    private val codec = PacketCodec(key)
    private val seq = PeerSeq(resetAfterNs)

    /** Why the last [accept] returned null; null after one that returned a packet. */
    var lastDrop: PcDrop? = null
        private set

    /** The haptic or ping to act on, or null (see [lastDrop]). */
    fun accept(buf: ByteArray, length: Int, nowNs: Long): Packet? {
        val decoded = codec.decode(buf, length)
        if (decoded !is Decoded.Ok) {
            lastDrop = PcDrop.UNVERIFIED
            return null
        }
        val packet = decoded.packet
        if (packet !is Packet.Haptic && packet !is Packet.Ping) {
            lastDrop = PcDrop.NOT_FOR_THE_WATCH
            return null
        }
        if (!seq.accept(packet.seq, nowNs)) {
            lastDrop = PcDrop.STALE
            return null
        }
        lastDrop = null
        return packet
    }
}

/**
 * The next `seq` to send, kept PER KEY and never started over.
 *
 * The receiver drops a datagram whose seq does not advance, and it judges that per key. So when
 * the watch is given a key it has used before (the PC pairs again with its stored key after the
 * watch was pointed elsewhere, say), it must carry on from where it left that key, not from 1:
 * starting again would look exactly like a replay.
 *
 * Keys are remembered by a fingerprint (the first 8 bytes of SHA-256 of the key), so no old key
 * material is kept. The ledger holds the [MAX_KEYS] most recently used; a key older than that is
 * treated as new and starts at 1.
 */
class SeqLedger private constructor(private val entries: LinkedHashMap<String, Long>) {
    /** The next seq for this key: where it left off, or 1 for a key not seen before. */
    fun next(id: String): Long = entries[id] ?: 1L

    /** Records the next seq for this key and marks it the most recently used. */
    fun put(id: String, next: Long) {
        require(next >= 1) { "seq starts at 1" }
        entries.remove(id)
        entries[id] = next
        while (entries.size > MAX_KEYS) entries.remove(entries.keys.first())
    }

    val size: Int get() = entries.size

    /** `id:seq,id:seq`, least recently used first. */
    fun encode(): String = entries.entries.joinToString(",") { "${it.key}:${it.value}" }

    companion object {
        const val MAX_KEYS = 8
        private const val ID_HEX = 16

        /** Anything unreadable is skipped: a damaged entry costs that key its place, not the whole ledger. */
        fun decode(text: String?): SeqLedger {
            val map = LinkedHashMap<String, Long>()
            if (!text.isNullOrEmpty()) {
                for (part in text.split(',')) {
                    val at = part.indexOf(':')
                    if (at != ID_HEX) continue
                    val id = part.substring(0, at)
                    val value = part.substring(at + 1).toLongOrNull() ?: continue
                    if (value < 1 || Hex.decode(id) == null) continue
                    map.remove(id)
                    map[id] = value
                }
            }
            while (map.size > MAX_KEYS) map.remove(map.keys.first())
            return SeqLedger(map)
        }

        /** A key's fingerprint: 16 hex digits that identify it without being it. */
        fun idOf(key: ByteArray): String = Hex.encode(MessageDigest.getInstance("SHA-256").digest(key), 0, ID_HEX / 2)
    }
}
