package co.goob.skynet.watch

import android.content.Context
import android.content.SharedPreferences
import co.goob.skynet.watch.protocol.Hex
import co.goob.skynet.watch.protocol.LanAddress
import co.goob.skynet.watch.protocol.SeqLedger

/** Where to send, and the key that signs it. Only ever built from values that passed [ConfigStore.check]. */
class Config(val host: String, val port: Int, val keyHex: String, val quietStopS: Int, val hapticUsage: String) {
    val key: ByteArray get() = Hex.decodeKey(keyHex)!!
    val target: String get() = "$host:$port"
}

/**
 * The pairing, in app-private storage (SharedPreferences, MODE_PRIVATE; excluded from backup and
 * device transfer by the manifest). It arrives from [ControlReceiver] and nowhere else: there is
 * no screen on the watch that edits it, and the launcher activity reads no extras.
 *
 * Also here: the next `seq` to use, PER KEY. Contract B has the receiver drop a datagram whose seq
 * does not advance, so the watch must not start again from 1 when the app restarts, nor when it is
 * handed a key it has used before. See [SeqLedger].
 */
object ConfigStore {
    private const val PREFS = "pairing"
    private const val K_HOST = "host"
    private const val K_PORT = "port"
    private const val K_KEY = "key"
    private const val K_QUIET = "quiet_stop_s"
    private const val K_HAPTIC_USAGE = "haptic_usage"
    private const val K_SEQS = "seq_by_key"

    /** Version 0.1.0 kept one counter and reset it on a new key. Read once, moved into the ledger, removed. */
    private const val K_SEQ_LEGACY = "seq_next"

    private fun prefs(ctx: Context) = ctx.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /** Null when the three values are usable; otherwise what is wrong, in words short enough for the watch. */
    fun check(host: String?, port: Int, keyHex: String?): String? {
        if (host.isNullOrEmpty()) return "NO HOST GIVEN"
        if (LanAddress.parseIpv4(host) == null) return "HOST IS NOT AN IPv4 ADDRESS"
        if (LanAddress.parsePrivateIpv4(host) == null) return "HOST IS NOT ON A PRIVATE LAN"
        if (!LanAddress.validPort(port)) return "BAD PORT"
        if (Hex.decodeKey(keyHex) == null) return "KEY IS NOT 32 HEX DIGITS"
        return null
    }

    fun load(ctx: Context): Config? {
        val p = prefs(ctx)
        val host = p.getString(K_HOST, null)
        val port = p.getInt(K_PORT, 0)
        val key = p.getString(K_KEY, null)
        if (check(host, port, key) != null) return null
        return Config(host!!, port, key!!.lowercase(), p.getInt(K_QUIET, 0), p.getString(K_HAPTIC_USAGE, null) ?: Haptics.DEFAULT_USAGE)
    }

    /** Stores a pairing that has passed [check]. No seq is touched: each key keeps its own. */
    fun save(ctx: Context, host: String, port: Int, keyHex: String, quietStopS: Int, hapticUsage: String?) {
        val p = prefs(ctx)
        // Before the stored key is replaced, the old single counter (if any) is credited to it.
        ledger(p)
        val e = p.edit()
        e.putString(K_HOST, host).putInt(K_PORT, port).putString(K_KEY, keyHex.lowercase()).putInt(K_QUIET, quietStopS.coerceAtLeast(0))
        if (hapticUsage != null && Haptics.usageOf(hapticUsage) != null) e.putString(K_HAPTIC_USAGE, hapticUsage)
        e.commit()
    }

    private fun ledger(p: SharedPreferences): SeqLedger {
        val ledger = SeqLedger.decode(p.getString(K_SEQS, null))
        if (p.contains(K_SEQ_LEGACY)) {
            val old = Hex.decodeKey(p.getString(K_KEY, null))
            val legacy = p.getLong(K_SEQ_LEGACY, 1L)
            if (old != null) {
                val id = SeqLedger.idOf(old)
                if (legacy > ledger.next(id)) ledger.put(id, legacy)
            }
            p.edit().putString(K_SEQS, ledger.encode()).remove(K_SEQ_LEGACY).commit()
        }
        return ledger
    }

    /**
     * Hands out the first seq of a run under this key and records, before any datagram is sent,
     * that `block` of them are spoken for. If the process dies without [commitSeq], the next run
     * starts after the block: a jump forward, never a repeat.
     */
    fun reserveSeq(ctx: Context, keyHex: String, block: Long): Long {
        val p = prefs(ctx)
        val ledger = ledger(p)
        val id = SeqLedger.idOf(Hex.decodeKey(keyHex)!!)
        val first = ledger.next(id)
        ledger.put(id, first + block)
        p.edit().putString(K_SEQS, ledger.encode()).commit()
        return first
    }

    /** Moves this key's reservation further out while a run continues. */
    fun extendSeq(ctx: Context, keyHex: String, ceiling: Long) = write(ctx, keyHex, ceiling, wait = false)

    /** A clean stop: the next run under this key continues exactly where this one ended. */
    fun commitSeq(ctx: Context, keyHex: String, next: Long) = write(ctx, keyHex, next, wait = true)

    private fun write(ctx: Context, keyHex: String, next: Long, wait: Boolean) {
        val p = prefs(ctx)
        val ledger = ledger(p)
        ledger.put(SeqLedger.idOf(Hex.decodeKey(keyHex)!!), next)
        val e = p.edit().putString(K_SEQS, ledger.encode())
        if (wait) e.commit() else e.apply()
    }
}
