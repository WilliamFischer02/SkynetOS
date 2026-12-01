package co.goob.skynet.watch.protocol

/**
 * The only hosts the streamer will send to: IPv4 literals in the private ranges of RFC 1918.
 *
 * A literal, never a name: a name is resolved by whoever answers DNS, and "the configured LAN host"
 * must not be something a resolver can move. Everything else is refused: public addresses,
 * loopback, link-local (169.254/16), carrier-grade NAT and VPN overlays (100.64/10), multicast,
 * and any form of IPv6.
 */
object LanAddress {
    /** The four address bytes when `host` is a private IPv4 literal, otherwise null. */
    fun parsePrivateIpv4(host: String?): ByteArray? {
        val octets = parseIpv4(host) ?: return null
        return if (isPrivate(octets)) octets else null
    }

    /** Strict dotted quad: four decimal parts, 0 to 255, no signs, no spaces, no leading zeros. */
    fun parseIpv4(host: String?): ByteArray? {
        if (host == null || host.length < 7 || host.length > 15) return null
        val parts = host.split('.')
        if (parts.size != 4) return null
        val out = ByteArray(4)
        for (i in 0 until 4) {
            val p = parts[i]
            if (p.isEmpty() || p.length > 3) return null
            if (p.length > 1 && p[0] == '0') return null
            var v = 0
            for (ch in p) {
                if (ch < '0' || ch > '9') return null
                v = v * 10 + (ch - '0')
            }
            if (v > 255) return null
            out[i] = v.toByte()
        }
        return out
    }

    fun isPrivate(octets: ByteArray): Boolean {
        if (octets.size != 4) return false
        val a = octets[0].toInt() and 0xFF
        val b = octets[1].toInt() and 0xFF
        return a == 10 || (a == 172 && b in 16..31) || (a == 192 && b == 168)
    }

    fun validPort(port: Int): Boolean = port in 1024..65535
}
