package sh.delo.holocene.replyplayer

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Synthetic wire/object/player only. No sockets, microphones, host state or audio. */
class ReplyAdmissionTest {
    private val key = "replies/2026/12/17/a.ogg"
    private val bytes = "synthetic not audio".toByteArray()
    private val stamp = "2026-12-17T12:00:00.123456Z"
    private fun wire(revision: Int = 1, gen: String? = "g1", withdrawal: String? = null,
                     wgen: String = "g1", wkey: String = key): ByteArray {
        val active = if (gen == null) "" else """{"channel":"replies","key":"$key","generation":"$gen","sha256":"${digest(bytes)}","size":${bytes.size},"published_at":"$stamp"}"""
        val withdrawn = if (withdrawal == null) "" else """{"request_id":"$withdrawal","channel":"replies","key":"$wkey","generation":"$wgen"}"""
        return """{"version":"earshot-withdrawal.v1","route_id":"car","enrollment_id":"player","revision":$revision,"active":[$active],"withdrawals":[$withdrawn]}""".toByteArray()
    }
    private fun xml(size: Int = bytes.size, time: String = "2026-12-17T12:00:00.123Z", k: String = key) =
        """<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>$k</Key><Size>$size</Size><LastModified>$time</LastModified></Contents></ListBucketResult>""".toByteArray()
    private class MemoryStore : AdmissionStore {
        var bytes: ByteArray? = null
        var failed = false
        var onSave: (() -> Unit)? = null
        override fun load(): ByteArray? { check(!failed); return bytes?.copyOf() }
        override fun save(bytes: ByteArray) { onSave?.invoke(); check(!failed); this.bytes = bytes.copyOf() }
    }
    private inner class Authority : ReplyAuthority {
        var raw = wire()
        var failure = false
        var reads = 0
        var onRead: (() -> Unit)? = null
        var receiptResponse: ((ByteArray) -> ByteArray)? = null
        val receipts = mutableListOf<String>()
        override fun snapshot(): ByteArray { reads++; onRead?.invoke(); check(!failure); return raw.copyOf() }
        override fun receipt(body: ByteArray): ByteArray { receipts.add(body.toString(Charsets.UTF_8)); return receiptResponse?.invoke(body) ?: body.copyOf() }
    }
    private inner class Objects : ReplyObjects {
        var listBody = xml()
        var rawBody = bytes.copyOf()
        var lists = 0; var gets = 0
        var onList: (() -> Unit)? = null
        var onRaw: (() -> Unit)? = null
        override fun list(): ByteArray { lists++; onList?.invoke(); return listBody.copyOf() }
        override fun raw(key: String): ByteArray { gets++; onRaw?.invoke(); return rawBody.copyOf() }
    }
    private class Handle : PlaybackHandle {
        var status = PlayerState.READY
        var starts = 0; var releases = 0
        var releaseWorks = true
        override fun state() = status
        override fun start() { starts++; status = PlayerState.PLAYING }
        override fun stopAndRelease(): Boolean { releases++; if (releaseWorks) status = PlayerState.FINISHED; return releaseWorks }
    }
    private class Player : ReplyPlayback {
        val handles = mutableListOf<Handle>()
        var onPrepare: (() -> Unit)? = null
        override fun prepare(bytes: ByteArray): PlaybackHandle { onPrepare?.invoke(); return Handle().also { handles.add(it) } }
    }
    private class Played : PlayedStore {
        val completed = mutableSetOf<String>()
        override fun contains(generation: String) = generation in completed
        var latest = ""
        override fun latestKey() = latest
        override fun completed(generation: Generation) { completed.add(generation.generation); latest = maxOf(latest, generation.key) }
    }
    private inner class Fixture(authorityInstalled: Boolean = true, val store: MemoryStore = MemoryStore(), timeout: Long = 2000) : AutoCloseable {
        val authority = Authority(); val objects = Objects(); val player = Player(); val played = Played()
        var clock = 0L
        val admission = ReplyAdmission("car", "player", if (authorityInstalled) authority else null, store, timeout)
        // Exact factory invoked by ReplyWatcherService, not a separate test player path.
        val pipeline = ReplyWatcherService.createPipeline(admission, objects, player, played) { clock }
        override fun close() = pipeline.close()
        fun start(): Handle {
            pipeline.tick(); assertEquals(1, player.handles.size)
            pipeline.tick(); val h = player.handles.single(); assertEquals(1, h.starts)
            return h
        }
    }

    @Test fun composedServicePositiveListDownloadPrepareStartFinish() = Fixture().use { f ->
        val h = f.start()
        assertTrue(f.objects.lists > 0); assertTrue(f.objects.gets > 0)
        assertTrue(f.authority.reads >= 7)
        h.status = PlayerState.FINISHED; f.pipeline.tick()
        assertEquals(setOf("g1"), f.played.completed)
        f.pipeline.tick(); assertEquals(1, f.player.handles.size)
        assertTrue(f.authority.receipts.isEmpty())
    }
    @Test fun defaultProductionSourceDeniesEveryEntryPoint() = Fixture(false).use { f ->
        assertTrue(f.pipeline.listing().isEmpty()); f.pipeline.tick()
        val g = decodeSnapshot(wire(), "car", "player").active.getValue("g1")
        val e = BoundEntry(ListEntry(key, bytes.size.toLong(), g.publishedMillis), g)
        assertNull(f.pipeline.download(e)); assertFalse(f.pipeline.play(e))
        assertEquals(0, f.objects.lists); assertEquals(0, f.objects.gets); assertTrue(f.player.handles.isEmpty())
    }
    @Test fun withdrawnListingNeverDownloadsOrPlays() = Fixture().use { f ->
        f.authority.raw = wire(2, null, "w1")
        f.pipeline.tick(); assertTrue(f.player.handles.isEmpty()); assertEquals(0, f.objects.gets)
        assertTrue(f.authority.receipts.isEmpty()) // never observed active
    }
    @Test fun listBindsBeforeIoAndReplacementCannotBeAdopted() = Fixture().use { f ->
        f.objects.onList = { f.authority.raw = wire(2, "g2") }
        assertTrue(f.pipeline.listing().isEmpty()); assertEquals(0, f.objects.gets)
        f.objects.onList = null
        assertEquals("g2", f.pipeline.listing().single().generation.generation)
    }
    @Test fun withdrawalDuringListDenies() = Fixture().use { f ->
        f.objects.onList = { f.authority.raw = wire(2, null, "w1") }
        assertTrue(f.pipeline.listing().isEmpty())
    }
    @Test fun downloadIndependentlyChecksNewSnapshot() = Fixture().use { f ->
        val entry = f.pipeline.listing().single()
        f.authority.raw = wire(2, null, "w1")
        assertNull(f.pipeline.download(entry)); assertEquals(0, f.objects.gets)
    }
    @Test fun replacementDuringRawGetDeniesOldBytes() = Fixture().use { f ->
        val e = f.pipeline.listing().single()
        f.objects.onRaw = { f.authority.raw = wire(2, "g2") }
        assertNull(f.pipeline.download(e)); assertTrue(f.player.handles.isEmpty())
    }
    @Test fun withdrawalDuringRawGetDenies() = Fixture().use { f ->
        val e = f.pipeline.listing().single()
        f.objects.onRaw = { f.authority.raw = wire(2, null, "w1") }
        assertFalse(f.pipeline.play(e)); assertTrue(f.player.handles.isEmpty())
    }
    @Test fun metadataMustMatchExactSizeAndEpochMillis() {
        for (body in listOf(xml(size = bytes.size + 1), xml(time = "2026-12-17T12:00:00.124Z"),
            xml(time = "2026-12-17T12:00:00Z"))) Fixture().use { f ->
            f.objects.listBody = body; f.pipeline.tick(); assertTrue(f.player.handles.isEmpty()); assertEquals(0, f.objects.gets)
        }
        Fixture().use { f -> assertEquals(1, f.pipeline.listing().size) } // nanos normalize, not string equality
    }
    @Test fun rawLengthAndShaAreBothIndependentlyRequired() {
        for (bad in listOf(bytes.copyOf(bytes.size - 1), ByteArray(bytes.size) { 42 })) Fixture().use { f ->
            f.objects.rawBody = bad; f.pipeline.tick(); assertTrue(f.player.handles.isEmpty())
        }
    }
    @Test fun noPreparedCallbackCanStartAfterWithdrawal() = Fixture().use { f ->
        f.player.onPrepare = { f.authority.raw = wire(2, null, "w1") }
        f.pipeline.tick(); val h = f.player.handles.single()
        f.pipeline.tick(); assertEquals(0, h.starts); assertTrue(h.releases > 0)
        assertTrue(f.played.completed.isEmpty())
    }
    @Test fun activeWithdrawalStopsReleasesThenReceiptsExactly() = Fixture().use { f ->
        val h = f.start()
        f.authority.raw = wire(2, null, "w1")
        f.authority.receiptResponse = { raw -> assertTrue(h.releases > 0); assertEquals(PlayerState.FINISHED, h.status); raw }
        f.pipeline.tick()
        assertEquals(1, h.releases); assertEquals(1, f.authority.receipts.size)
        assertEquals(receipt(Withdrawal("w1", "replies", key, "g1"), "car", "player").toString(Charsets.UTF_8), f.authority.receipts.single())
        assertTrue(f.played.completed.isEmpty())
        f.pipeline.tick(); assertEquals(1, f.authority.receipts.size)
    }
    @Test fun stopFailureNeverAcknowledgesStillPlaying() = Fixture().use { f ->
        val h = f.start(); h.releaseWorks = false
        f.authority.raw = wire(2, null, "w1"); f.pipeline.tick()
        assertTrue(f.pipeline.hasPlayback); assertTrue(f.authority.receipts.isEmpty())
        h.releaseWorks = true; f.pipeline.tick()
        assertFalse(f.pipeline.hasPlayback); assertEquals(1, f.authority.receipts.size)
    }
    @Test fun unknownGenerationReceiptNeverSent() = Fixture().use { f ->
        f.authority.raw = wire(2, "g1", "unknown", "never-observed")
        f.pipeline.tick(); assertTrue(f.authority.receipts.isEmpty())
    }
    @Test fun unavailableAuthorityStopsAndOldPositiveCannotAuthorize() = Fixture().use { f ->
        val h = f.start(); f.authority.failure = true; f.pipeline.tick()
        assertEquals(1, h.releases); assertFalse(f.pipeline.hasPlayback); assertTrue(f.authority.receipts.isEmpty())
        f.authority.failure = false; f.pipeline.tick(); assertEquals(2, f.player.handles.size) // fresh retry, not wedged
    }
    @Test fun failedPersistenceStopsPlaybackAndDoesNotGrant() = Fixture().use { f ->
        val h = f.start(); f.store.failed = true; f.pipeline.tick()
        assertEquals(1, h.releases); assertTrue(f.pipeline.listing().isEmpty()); assertTrue(f.played.completed.isEmpty())
    }
    @Test fun hungSnapshotStopsWithinDeadlineAndLateCompletionCannotStart() = Fixture(timeout = 80).use { f ->
        val h = f.start(); val entered = CountDownLatch(1); val release = CountDownLatch(1)
        f.authority.onRead = { entered.countDown(); release.await(2, TimeUnit.SECONDS); Unit }
        val start = System.nanoTime(); f.pipeline.tick()
        assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 700)
        assertEquals(1, h.releases); assertEquals(0, entered.count.toInt())
        f.pipeline.tick(); assertEquals(1, f.player.handles.size)
        release.countDown(); f.authority.onRead = null
        Thread.sleep(30); f.authority.raw = wire(2, null, "w1"); f.pipeline.tick()
        assertEquals(1, f.player.handles.size)
    }
    @Test fun hungPersistenceIsWithinRefreshDeadlineAndDoesNotGrantLate() = Fixture(timeout = 80).use { f ->
        val h = f.start(); val release = CountDownLatch(1)
        f.store.onSave = { release.await(2, TimeUnit.SECONDS); Unit }
        f.pipeline.tick(); assertEquals(1, h.releases)
        f.pipeline.tick(); assertEquals(1, f.player.handles.size)
        release.countDown(); f.store.onSave = null; Thread.sleep(30)
        f.authority.raw = wire(2, null, "w1"); f.pipeline.tick(); assertEquals(1, f.player.handles.size)
    }
    @Test fun unchangedRefreshDuringPlayingDoesNotStopOrLoseContinuation() = Fixture().use { f ->
        val h = f.start(); repeat(3) { f.pipeline.tick() }
        assertEquals(0, h.releases); assertEquals(1, h.starts)
    }
    @Test fun pauseStopsButNeverMarksCompletion() = Fixture().use { f ->
        val h = f.start(); f.pipeline.tick(paused = true)
        assertEquals(1, h.releases); assertTrue(f.played.completed.isEmpty())
    }
    @Test fun failedReceiptIsRetryableAndNotTreatedAsAck() = Fixture().use { f ->
        f.start(); f.authority.raw = wire(2, null, "w1")
        f.authority.receiptResponse = { "wrong".toByteArray() }; f.pipeline.tick()
        assertEquals(1, f.authority.receipts.size)
        f.authority.receiptResponse = null; f.pipeline.tick(); assertEquals(2, f.authority.receipts.size)
        f.pipeline.tick(); assertEquals(2, f.authority.receipts.size)
    }
    @Test fun durableRevisionAndRetirementSurviveNewConsumerInstance() {
        val store = MemoryStore()
        Fixture(store = store).use { f -> f.pipeline.listing(); f.authority.raw = wire(2, null, "w1"); f.pipeline.listing() }
        Fixture(store = store).use { f ->
            assertTrue(f.pipeline.listing().isEmpty()) // rollback to revision 1
            f.authority.raw = wire(3); assertTrue(f.pipeline.listing().isEmpty()) // resurrection
            f.authority.raw = wire(3, "g2"); assertEquals("g2", f.pipeline.listing().single().generation.generation)
            f.authority.raw = wire(4, "g2").toString(Charsets.UTF_8).replace("\"size\":${bytes.size}", "\"size\":1").toByteArray()
            assertTrue(f.pipeline.listing().isEmpty()) // same nonce cannot change metadata
        }
    }
    @Test fun corruptJournalFailsClosed() = Fixture().use { f ->
        f.pipeline.listing(); f.store.bytes!![10] = (f.store.bytes!![10].toInt() xor 1).toByte()
        assertTrue(f.pipeline.listing().isEmpty()); assertTrue(f.player.handles.isEmpty())
    }
    @Test fun sameRevisionDifferentBytesAndRequestRebindDeny() = Fixture().use { f ->
        assertEquals(1, f.pipeline.listing().size)
        f.authority.raw = wire().toString(Charsets.UTF_8).replace(",\"active\"", ", \"active\"").toByteArray()
        assertTrue(f.pipeline.listing().isEmpty())
        f.authority.raw = wire(2, null, "w1"); f.pipeline.listing()
        f.authority.raw = wire(3, "g2", "w1", wkey = "replies/other.ogg")
        assertTrue(f.pipeline.listing().isEmpty())
    }
    @Test fun strictDecoderRejectsMalformedAndIndeterminateWire() {
        val good = wire().toString(Charsets.UTF_8)
        val bad = listOf("", "{}", good + "x", good.replace("\"revision\":1", "\"revision\":true"),
            good.replace("\"revision\":1", "\"revision\":1.0"), good.replace("\"revision\":1", "\"revision\":9007199254740992"),
            good.replace("\"revision\":1", "\"revision\":1,\"revision\":1"), good.replace("\"car\"", "\"other\""),
            good.replace(stamp, "2026-02-30T12:00:00Z"), good.replace(stamp, "2026-12-17T12:00:60Z"), good.replace(stamp, "2026-12-17T24:00:00Z"),
            good.replace(key, "replies/../a.ogg"), good.replace("\"size\":${bytes.size}", "\"size\":-1"),
            good.replace("\"size\":${bytes.size}", "\"size\":52428801"), good.replace("\"active\":", "\"extra\":1,\"active\":"))
        for (raw in bad.map { it.toByteArray() } + listOf(byteArrayOf(-1), ByteArray(1024 * 1024 + 1))) {
            Fixture().use { f -> f.authority.raw = raw; f.pipeline.tick(); assertTrue(f.player.handles.isEmpty()); assertFalse(f.admission.refresh()) }
        }
    }
    @Test fun malformedListAndXmlExternalEntitiesFailClosed() {
        for (raw in listOf("<bad>", "<!DOCTYPE a [<!ENTITY x SYSTEM 'file:///etc/passwd'>]><ListBucketResult>&x;</ListBucketResult>",
            "<ListBucketResult><Contents><Key>$key</Key></Contents></ListBucketResult>",
            xml().toString(Charsets.UTF_8).replace("<Size>", "<Size>1</Size><Size>"),
            xml().toString(Charsets.UTF_8).replace("<IsTruncated>false", "<IsTruncated>true"))) Fixture().use { f ->
            f.objects.listBody = raw.toByteArray(); f.pipeline.tick(); assertTrue(f.player.handles.isEmpty())
        }
    }
    @Test fun preparationTimeoutReleasesWithoutFalseCompletion() = Fixture().use { f ->
        f.pipeline.tick(); val h = f.player.handles.single(); h.status = PlayerState.PREPARING
        f.clock = 2001; f.pipeline.tick()
        assertEquals(1, h.releases); assertEquals(0, h.starts); assertTrue(f.played.completed.isEmpty())
    }
    @Test fun receiptDecoderAcceptsOrderButRejectsExtraDuplicateAndReboundFields() {
        val w = Withdrawal("w1", "replies", key, "g1")
        val reordered = """{ "result":"withdrawn", "generation":"g1", "key":"$key", "channel":"replies", "request_id":"w1", "enrollment_id":"player", "route_id":"car", "version":"earshot-withdrawal.v1" }"""
        assertTrue(receiptMatches(reordered.toByteArray(), w, "car", "player"))
        for (raw in listOf(reordered.replace("g1", "g2"), reordered.replace("car", "foreign"),
            reordered.replace("{", "{\"extra\":1,"), reordered.replace("{", "{\"result\":\"withdrawn\","))) {
            assertFalse(receiptMatches(raw.toByteArray(), w, "car", "player"))
        }
    }
    @Test fun sameKeyReplacementWhileActiveStopsOldAndStartsFreshGeneration() = Fixture().use { f ->
        val old = f.start(); f.authority.raw = wire(2, "g2")
        f.pipeline.tick(); assertEquals(1, old.releases); assertEquals(2, f.player.handles.size)
        f.pipeline.tick(); assertEquals(1, f.player.handles.last().starts)
        assertTrue(f.played.completed.isEmpty()); assertTrue(f.authority.receipts.isEmpty())
    }
    @Test fun failedObjectReadsCannotReuseEarlierSuccessfulAdmission() = Fixture().use { f ->
        val e = f.pipeline.listing().single()
        f.objects.onRaw = { error("unavailable raw object") }
        assertFalse(f.pipeline.play(e)); assertTrue(f.player.handles.isEmpty())
        f.objects.onRaw = null; f.objects.onList = { error("unavailable LIST") }
        assertTrue(f.pipeline.listing().isEmpty()); assertTrue(f.player.handles.isEmpty())
    }

    @Test fun completedNewestDoesNotDrainOlderBacklogButSameKeyNewGenerationCanPlay() = Fixture().use { f ->
        val h = f.start(); h.status = PlayerState.FINISHED; f.pipeline.tick()
        val oldKey = key.replace("a.ogg", "0.ogg")
        val active = wire().toString(Charsets.UTF_8).substringAfter("\"active\":[").substringBefore("],\"withdrawals\"")
        val older = active.replace(key, oldKey).replace("g1", "older")
        f.authority.raw = wire(2).toString(Charsets.UTF_8).replace("\"active\":[", "\"active\":[$older,").toByteArray()
        val oldContents = xml(k = oldKey).toString(Charsets.UTF_8).substringAfter("<IsTruncated>false</IsTruncated>").substringBefore("</ListBucketResult>")
        f.objects.listBody = xml().toString(Charsets.UTF_8).replace("</ListBucketResult>", "$oldContents</ListBucketResult>").toByteArray()
        f.pipeline.tick(); assertEquals(1, f.player.handles.size)
        f.authority.raw = wire(3, "g2"); f.objects.listBody = xml()
        f.pipeline.tick(); assertEquals(2, f.player.handles.size)
    }

}
