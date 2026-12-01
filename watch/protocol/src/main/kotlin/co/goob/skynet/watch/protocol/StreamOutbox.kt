package co.goob.skynet.watch.protocol

import java.util.concurrent.TimeUnit
import java.util.concurrent.locks.ReentrantLock
import kotlin.concurrent.withLock

/** One datagram waiting to be sent, and how many samples are lost if it never is. */
class Outgoing(val bytes: ByteArray, val samples: Int)

/**
 * Everything the watch sends is numbered, sealed and queued here, under one lock, so `seq` rises by
 * exactly one per datagram whichever thread made it (sensor samples, the status tick, a pong).
 *
 * It owns no clock and no thread: every call is handed `nowNs` (the watch passes
 * `SystemClock.elapsedRealtimeNanos()`), which is what lets the JVM tests drive it.
 *
 * A motion stream is only worth sending fresh. The queue is short and when the network cannot keep
 * up the OLDEST datagram is thrown away and its samples are counted in [dropped]; the receiver sees
 * the same loss as a gap in `seq`.
 */
class StreamOutbox(
    key: ByteArray,
    firstSeq: Long,
    private val capacity: Int = DEFAULT_CAPACITY,
    private val batchNs: Long = DEFAULT_BATCH_NS,
) {
    private val lock = ReentrantLock()
    private val arrived = lock.newCondition()
    private val codec = PacketCodec(key)
    private val batch = SampleDatagram(codec)
    private val queue = java.util.ArrayDeque<Outgoing>()
    private var seq = firstSeq
    private var batchStartNs = 0L
    private var droppedSamples = 0L
    private var seqExhausted = false

    init {
        require(firstSeq in 0..MAX_SEQ) { "firstSeq is a u32" }
        require(capacity >= 1)
    }

    /** Samples that were measured and never sent, since this outbox was made. */
    val dropped: Long get() = lock.withLock { droppedSamples }

    /** The seq the next datagram will carry. Persist it on a clean stop so a restart keeps rising. */
    val nextSeq: Long get() = lock.withLock { seq }

    /** True once 4,294,967,295 has been used. Contract v1 has no wrap: the stream must stop and re-pair. */
    val exhausted: Boolean get() = lock.withLock { seqExhausted }

    /** Adds one sensor reading; sends the batch when it holds 42 or its first sample is 20 ms old. */
    fun addSample(nowNs: Long, sensor: Int, accuracy: Int, tNs: Long, x: Float, y: Float, z: Float, w: Float) {
        lock.withLock {
            if (batch.count == 0) batchStartNs = nowNs
            batch.add(sensor, accuracy, tNs, x, y, z, w)
            if (batch.full || nowNs - batchStartNs >= batchNs) flushLocked(nowNs)
        }
    }

    /** Call on a timer: sends a batch that has waited 20 ms even when no further sample arrives. */
    fun tick(nowNs: Long) {
        lock.withLock {
            if (batch.count > 0 && nowNs - batchStartNs >= batchNs) flushLocked(nowNs)
        }
    }

    /** Sends whatever is batched, now. */
    fun flush(nowNs: Long) {
        lock.withLock { flushLocked(nowNs) }
    }

    fun status(nowNs: Long, body: StatusBody) {
        lock.withLock { if (reserve()) enqueue(Outgoing(codec.status(seq++, nowNs, body), 0)) }
    }

    fun hello(nowNs: Long, body: HelloBody) {
        lock.withLock { if (reserve()) enqueue(Outgoing(codec.hello(seq++, nowNs, body), 0)) }
    }

    fun pong(nowNs: Long, id: Long) {
        lock.withLock { if (reserve()) enqueue(Outgoing(codec.pong(seq++, nowNs, id, nowNs), 0)) }
    }

    /** Counts samples lost outside the queue: a send that threw, or readings taken with no socket. */
    fun countDropped(samples: Int) {
        if (samples <= 0) return
        lock.withLock { droppedSamples += samples }
    }

    /** The next datagram to send, oldest first. Waits up to `timeoutMs`; null when nothing came. */
    fun take(timeoutMs: Long): Outgoing? {
        lock.withLock {
            if (queue.isEmpty() && timeoutMs > 0) arrived.await(timeoutMs, TimeUnit.MILLISECONDS)
            return queue.pollFirst()
        }
    }

    /** Non-blocking [take], for tests and for draining. */
    fun poll(): Outgoing? = lock.withLock { queue.pollFirst() }

    val queued: Int get() = lock.withLock { queue.size }

    private fun flushLocked(nowNs: Long) {
        val n = batch.count
        if (n == 0) return
        if (!reserve()) {
            droppedSamples += n
            batch.reset()
            return
        }
        val length = batch.finish(seq++, nowNs)
        enqueue(Outgoing(batch.bytes.copyOf(length), n))
        batch.reset()
    }

    /** False when the u32 is spent. Called with the lock held, before every `seq++`. */
    private fun reserve(): Boolean {
        if (seq > MAX_SEQ) {
            seqExhausted = true
            return false
        }
        return true
    }

    private fun enqueue(out: Outgoing) {
        while (queue.size >= capacity) {
            val old = queue.pollFirst() ?: break
            droppedSamples += old.samples
        }
        queue.addLast(out)
        arrived.signalAll()
    }

    companion object {
        const val MAX_SEQ = 0xFFFFFFFFL

        /** About 20 ms: the contract's batching interval. */
        const val DEFAULT_BATCH_NS = 20_000_000L

        /** Sixteen datagrams is about a third of a second of stream: older than that is not worth sending. */
        const val DEFAULT_CAPACITY = 16
    }
}

/**
 * Whether a datagram from the PC is new. The contract's rule for the daemon ("drop a datagram whose
 * seq does not advance") applied in the other direction, with one allowance: after
 * [resetAfterNs] with nothing accepted, any seq is taken as a new session, because a restarted
 * daemon counts from the beginning again and must not be ignored until it catches up.
 *
 * The price is that a recorded datagram can be replayed after five quiet seconds. Everything the PC
 * can send is a short buzz or a ping, so the cost of a replay is one buzz.
 */
class PeerSeq(private val resetAfterNs: Long = 5_000_000_000L) {
    private var last = -1L
    private var lastAcceptNs = 0L

    fun accept(seq: Long, nowNs: Long): Boolean {
        if (last < 0 || seq > last || nowNs - lastAcceptNs > resetAfterNs) {
            last = seq
            lastAcceptNs = nowNs
            return true
        }
        return false
    }
}
