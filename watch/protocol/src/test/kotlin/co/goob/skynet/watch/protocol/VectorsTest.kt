package co.goob.skynet.watch.protocol

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/**
 * `watch/vectors/packets-v1.json` is what the Python daemon's tests decode. These tests hold the
 * file to the code: it must be exactly what the generator prints, and every datagram in it must
 * decode (or be dropped) as the file says.
 */
class VectorsTest {
    private fun vectorsFile(): File {
        System.getProperty("skw.vectors")?.let { return File(it) }
        // Not told where: walk up from the working directory to the folder that holds vectors/.
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            for (candidate in listOf(File(dir, "vectors/packets-v1.json"), File(dir, "watch/vectors/packets-v1.json"))) {
                if (candidate.isFile) return candidate
            }
            dir = dir.parentFile
        }
        error("watch/vectors/packets-v1.json not found; pass -Dskw.vectors=<path>")
    }

    @Test
    fun theFileOnDiskIsExactlyWhatTheGeneratorPrints() {
        val onDisk = vectorsFile().readBytes()
        val fresh = Vectors.render().toByteArray(Charsets.UTF_8)
        // Byte for byte. (Not assertContentEquals: on a mismatch it prints both 18 KB arrays.)
        val firstDifference = (0 until minOf(fresh.size, onDisk.size)).firstOrNull { fresh[it] != onDisk[it] }
            ?: if (fresh.size == onDisk.size) -1 else minOf(fresh.size, onDisk.size)
        assertEquals(
            -1, firstDifference,
            "watch/vectors/packets-v1.json is stale or was edited by hand (first difference at byte $firstDifference; " +
                "${onDisk.size} bytes on disk, ${fresh.size} generated). Regenerate: gradlew :protocol:generateVectors, " +
                "or node tools/watch/test-direct.mjs --vectors",
        )
    }

    @Test
    fun theGeneratorIsDeterministic() {
        assertEquals(Vectors.render(), Vectors.render())
        assertTrue(Vectors.render().endsWith("}\n"))
        assertTrue('\r' !in Vectors.render(), "LF line ends only")
    }

    @Test
    fun everyDatagramInTheFileDecodesAsTheFileSays() {
        val root = MiniJson.parse(vectorsFile().readText(Charsets.UTF_8)) as Map<*, *>
        val key = Hex.decodeKey(root["key_hex"] as String)!!
        assertEquals(Vectors.TEST_KEY_HEX, root["key_hex"])
        val codec = PacketCodec(key)

        val valid = root["valid"] as List<*>
        val kinds = HashSet<Int>()
        val sensors = HashSet<Int>()
        for (entry in valid) {
            entry as Map<*, *>
            val name = entry["name"] as String
            val bytes = Hex.decode(entry["hex"] as String)!!
            assertEquals((entry["length"] as Long).toInt(), bytes.size, name)
            assertTrue(bytes.size <= Wire.MAX_DATAGRAM, name)
            assertEquals(entry["tag_hex"], Hex.encode(bytes, bytes.size - 8, 8), name)

            val decoded = codec.decode(bytes)
            assertIs<Decoded.Ok>(decoded, name)
            val p = decoded.packet
            val want = entry["decoded"] as Map<*, *>
            assertEquals((want["kind"] as Long).toInt(), p.kind, name)
            assertEquals(want["seq"] as Long, p.seq, name)
            assertEquals(want["t_send_ns"] as Long, p.tSendNs, name)
            kinds.add(p.kind)

            when (p) {
                is Packet.Samples -> {
                    val samples = want["samples"] as List<*>
                    assertEquals((want["count"] as Long).toInt(), p.samples.size, name)
                    assertEquals(samples.size, p.samples.size, name)
                    for ((i, s) in samples.withIndex()) {
                        s as Map<*, *>
                        val got = p.samples[i]
                        sensors.add(got.sensor)
                        assertEquals((s["sensor"] as Long).toInt(), got.sensor, name)
                        assertEquals((s["accuracy"] as Long).toInt(), got.accuracy, name)
                        assertEquals(s["t_ns"] as Long, got.tNs, name)
                        // The file holds each float32 widened to float64: equal exactly, not nearly.
                        assertEquals((s["x"] as Number).toDouble(), got.x.toDouble(), name)
                        assertEquals((s["y"] as Number).toDouble(), got.y.toDouble(), name)
                        assertEquals((s["z"] as Number).toDouble(), got.z.toDouble(), name)
                        assertEquals((s["w"] as Number).toDouble(), got.w.toDouble(), name)
                    }
                }
                is Packet.Status -> {
                    assertEquals(want["body_utf8"], p.json, name)
                    assertEquals(want["json"], MiniJson.parse(p.json), name)
                }
                is Packet.Hello -> {
                    assertEquals(want["body_utf8"], p.json, name)
                    assertEquals(want["json"], MiniJson.parse(p.json), name)
                }
                is Packet.Haptic -> {
                    assertEquals((want["pattern"] as Long).toInt(), p.pattern, name)
                    assertEquals((want["amplitude"] as Long).toInt(), p.amplitude, name)
                    assertEquals((want["ms"] as Long).toInt(), p.ms, name)
                }
                is Packet.Ping -> assertEquals(want["id"] as Long, p.id, name)
                is Packet.Pong -> {
                    assertEquals(want["id"] as Long, p.id, name)
                    assertEquals(want["t_watch_ns"] as Long, p.tWatchNs, name)
                }
            }
        }
        assertEquals(setOf(Kind.SAMPLES, Kind.STATUS, Kind.HELLO, Kind.HAPTIC, Kind.PING, Kind.PONG), kinds, "every kind in Contract B")
        assertEquals(setOf(SensorId.ACCEL, SensorId.GYRO, SensorId.GRV), sensors, "all three sensors")

        val invalid = root["invalid"] as List<*>
        val names = invalid.map { (it as Map<*, *>)["name"] }
        assertTrue("wrong_tag" in names && "truncated" in names)
        for (entry in invalid) {
            entry as Map<*, *>
            val bytes = Hex.decode(entry["hex"] as String)!!
            val decoded = codec.decode(bytes)
            assertIs<Decoded.Bad>(decoded, entry["name"] as String)
            assertEquals(entry["reject"], decoded.reason.name, entry["name"] as String)
        }
    }
}
