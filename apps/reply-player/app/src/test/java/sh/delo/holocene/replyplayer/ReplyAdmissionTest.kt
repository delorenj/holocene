package sh.delo.holocene.replyplayer

import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList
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
        @Volatile var bytes: ByteArray? = null
        @Volatile var failed = false
        @Volatile var onSave: (() -> Unit)? = null
        override fun load(): ByteArray? { check(!failed); return bytes?.copyOf() }
        override fun save(bytes: ByteArray) { onSave?.invoke(); check(!failed); this.bytes = bytes.copyOf() }
    }
    private inner class Authority : ReplyAuthority {
        @Volatile var raw = wire()
        @Volatile var failure = false
        @Volatile var reads = 0
        @Volatile var onRead: (() -> Unit)? = null
        @Volatile var receiptResponse: ((ByteArray) -> ByteArray)? = null
        val receipts = CopyOnWriteArrayList<String>()
        override fun snapshot(): ByteArray { reads++; onRead?.invoke(); check(!failure); return raw.copyOf() }
        override fun receipt(body: ByteArray): ByteArray { receipts.add(body.toString(Charsets.UTF_8)); return receiptResponse?.invoke(body) ?: body.copyOf() }
    }
    private inner class Objects : ReplyObjects {
        var listBody = xml()
        var rawBody = bytes.copyOf()
        var sharedRaw = false
        var lists = 0; var gets = 0
        var onList: (() -> Unit)? = null
        var onRaw: (() -> Unit)? = null
        override fun list(): ByteArray { lists++; onList?.invoke(); return listBody.copyOf() }
        override fun raw(key: String): ByteArray { gets++; onRaw?.invoke(); return if (sharedRaw) rawBody else rawBody.copyOf() }
    }
    private class Handle : PlaybackHandle {
        @Volatile var status = PlayerState.READY
        @Volatile var starts = 0
        @Volatile var releases = 0
        @Volatile var releaseWorks = true
        var onRelease: (() -> Unit)? = null
        override fun state() = status
        override fun start() { starts++; status = PlayerState.PLAYING }
        override fun stopAndRelease(): Boolean { releases++; onRelease?.invoke(); if (releaseWorks) status = PlayerState.FINISHED; return releaseWorks }
    }
    private class Player : ReplyPlayback {
        val handles = CopyOnWriteArrayList<Handle>()
        val payloads = CopyOnWriteArrayList<ByteArray>()
        @Volatile var onPrepare: (() -> Unit)? = null
        var inspect: ((VerifiedReply) -> Unit)? = null
        override fun prepare(audio: VerifiedReply): PlaybackHandle {
            onPrepare?.invoke(); inspect?.invoke(audio)
            payloads.add(audio.copyBytes())
            return Handle().also { handles.add(it) }
        }
    }
    private class Played : PlayedStore {
        val completed = mutableSetOf<String>()
        override fun contains(generation: String) = generation in completed
        var latest = ""
        override fun latestKey() = latest
        override fun completed(generation: Generation) { completed.add(generation.generation); latest = maxOf(latest, generation.key) }
    }
    private fun eventually(test: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(4)
        while (!test()) { if (System.nanoTime() >= deadline) fail("bounded condition did not complete"); Thread.sleep(5) }
    }
    private fun prompt(action: () -> Unit) {
        val done = CountDownLatch(1)
        val error = java.util.concurrent.atomic.AtomicReference<Throwable?>()
        Thread({ try { action() } catch (t: Throwable) { error.set(t) } finally { done.countDown() } }, "synthetic-main").apply { isDaemon = true; start() }
        assertTrue("lifecycle action blocked on native work", done.await(400, TimeUnit.MILLISECONDS))
        error.get()?.let { throw AssertionError(it) }
    }
    private inner class Fixture(authorityInstalled: Boolean = true, val store: MemoryStore = MemoryStore(), timeout: Long = 2000) : AutoCloseable {
        val authority = Authority(); val objects = Objects(); val player = Player(); val played = Played()
        var clock = 0L
        val admission = ReplyAdmission("car", "player", if (authorityInstalled) authority else null, store, timeout)
        // Exact composition AND lifecycle used by ReplyWatcherService.
        val pipeline = ReplyWatcherService.createPipeline(admission, objects, player, played) { clock }
        val session = ReplyServiceSession().also { check(it.install(pipeline)) }
        override fun close() = session.close()
        fun tick() = pipeline.tick(session.paused)
        fun prepared(count: Int = 1): Handle { eventually { player.handles.size >= count }; return player.handles[count - 1] }
        fun start(): Handle {
            tick(); val h = prepared()
            eventually { tick(); h.starts == 1 }
            return h
        }
        fun receiptCount(count: Int) { eventually { tick(); authority.receipts.size == count } }
    }

    @Test fun composedServicePositiveListDownloadPrepareStartFinish() = Fixture().use { f ->
        val h = f.start(); assertTrue(f.objects.lists > 0); assertTrue(f.objects.gets > 0); assertTrue(f.authority.reads >= 7)
        assertArrayEquals(bytes, f.player.payloads.single())
        h.status = PlayerState.FINISHED
        eventually { f.tick(); f.played.completed == setOf("g1") }
        f.tick(); assertEquals(1, f.player.handles.size); assertTrue(f.authority.receipts.isEmpty())
    }
    @Test fun defaultProductionSourceDeniesEveryEntryPoint() = Fixture(false).use { f ->
        assertTrue(f.pipeline.listing().isEmpty()); f.tick()
        val g = decodeSnapshot(wire(), "car", "player").active.getValue("g1")
        val e = BoundEntry(ListEntry(key, bytes.size.toLong(), g.publishedMillis), g)
        assertNull(f.pipeline.download(e)); assertFalse(f.pipeline.play(e))
        assertEquals(0, f.objects.lists); assertEquals(0, f.objects.gets); assertTrue(f.player.handles.isEmpty())
    }
    @Test fun withdrawnListingNeverDownloadsOrPlays() = Fixture().use { f ->
        f.authority.raw = wire(2, null, "w1"); f.tick()
        assertTrue(f.player.handles.isEmpty()); assertEquals(0, f.objects.gets); assertTrue(f.authority.receipts.isEmpty())
    }
    @Test fun listBindsBeforeIoAndReplacementCannotBeAdopted() = Fixture().use { f ->
        f.objects.onList = { f.authority.raw = wire(2, "g2") }; assertTrue(f.pipeline.listing().isEmpty()); assertEquals(0, f.objects.gets)
        f.objects.onList = null; assertEquals("g2", f.pipeline.listing().single().generation.generation)
    }
    @Test fun withdrawalDuringListDenies() = Fixture().use { f ->
        f.objects.onList = { f.authority.raw = wire(2, null, "w1") }; assertTrue(f.pipeline.listing().isEmpty())
    }
    @Test fun downloadIndependentlyChecksNewSnapshot() = Fixture().use { f ->
        val e = f.pipeline.listing().single(); f.authority.raw = wire(2, null, "w1")
        assertNull(f.pipeline.download(e)); assertEquals(0, f.objects.gets)
    }
    @Test fun replacementDuringRawGetDeniesOldBytes() = Fixture().use { f ->
        val e = f.pipeline.listing().single(); f.objects.onRaw = { f.authority.raw = wire(2, "g2") }
        assertNull(f.pipeline.download(e)); assertTrue(f.player.handles.isEmpty())
    }
    @Test fun withdrawalDuringRawGetDenies() = Fixture().use { f ->
        val e = f.pipeline.listing().single(); f.objects.onRaw = { f.authority.raw = wire(2, null, "w1") }
        assertFalse(f.pipeline.play(e)); assertTrue(f.player.handles.isEmpty())
    }
    @Test fun metadataMustMatchExactSizeAndEpochMillis() {
        for (body in listOf(xml(size = bytes.size + 1), xml(time = "2026-12-17T12:00:00.124Z"), xml(time = "2026-12-17T12:00:00Z"))) Fixture().use { f ->
            f.objects.listBody = body; f.tick(); assertTrue(f.player.handles.isEmpty()); assertEquals(0, f.objects.gets)
        }
        Fixture().use { f -> assertEquals(1, f.pipeline.listing().size) }
    }
    @Test fun rawLengthAndShaAreBothIndependentlyRequired() {
        for (bad in listOf(bytes.copyOf(bytes.size - 1), ByteArray(bytes.size) { 42 })) Fixture().use { f ->
            f.objects.rawBody = bad; f.tick(); assertTrue(f.player.handles.isEmpty())
        }
    }
    @Test fun noPreparedCallbackCanStartAfterWithdrawal() = Fixture().use { f ->
        f.player.onPrepare = { f.authority.raw = wire(2, null, "w1") }
        f.tick(); val h = f.prepared(); f.receiptCount(1)
        assertEquals(0, h.starts); assertTrue(h.releases > 0); assertTrue(f.played.completed.isEmpty())
    }
    @Test fun activeWithdrawalStopsReleasesThenReceiptsExactly() = Fixture().use { f ->
        val h = f.start(); f.authority.raw = wire(2, null, "w1")
        f.authority.receiptResponse = { raw -> assertTrue(h.releases > 0); assertEquals(PlayerState.FINISHED, h.status); raw }
        f.receiptCount(1); assertEquals(1, h.releases)
        assertEquals(receipt(Withdrawal("w1", "replies", key, "g1"), "car", "player").toString(Charsets.UTF_8), f.authority.receipts.single())
        assertTrue(f.played.completed.isEmpty()); f.tick(); assertEquals(1, f.authority.receipts.size)
    }
    @Test fun stopFailureNeverAcknowledgesStillPlaying() = Fixture().use { f ->
        val h = f.start(); h.releaseWorks = false; f.authority.raw = wire(2, null, "w1")
        eventually { f.tick(); h.releases > 0 }; assertTrue(f.pipeline.hasPlayback); assertTrue(f.authority.receipts.isEmpty())
        h.releaseWorks = true; f.receiptCount(1); assertFalse(f.pipeline.hasPlayback)
    }
    @Test fun unknownGenerationReceiptNeverSent() = Fixture().use { f ->
        f.authority.raw = wire(2, "g1", "unknown", "never-observed"); f.tick(); assertTrue(f.authority.receipts.isEmpty())
    }
    @Test fun unavailableAuthorityStopsAndOldPositiveCannotAuthorize() = Fixture().use { f ->
        val h = f.start(); f.authority.failure = true; f.tick(); eventually { h.releases == 1 }
        assertTrue(f.authority.receipts.isEmpty()); f.authority.failure = false
        eventually { f.tick(); f.player.handles.size == 2 }
    }
    @Test fun failedPersistenceStopsPlaybackAndDoesNotGrant() = Fixture().use { f ->
        val h = f.start(); f.store.failed = true; f.tick(); eventually { h.releases == 1 }
        assertTrue(f.pipeline.listing().isEmpty()); assertTrue(f.played.completed.isEmpty())
        f.store.failed = false; f.authority.raw = wire(2, null, "w1"); f.receiptCount(1)
    }
    @Test fun hungSnapshotStopsWithinDeadlineAndLateCompletionCannotStart() = Fixture(timeout = 80).use { f ->
        val h = f.start(); val entered = CountDownLatch(1); val release = CountDownLatch(1)
        try {
            f.authority.onRead = { entered.countDown(); release.await(3, TimeUnit.SECONDS); Unit }
            val start = System.nanoTime(); f.tick(); assertTrue(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start) < 700)
            eventually { h.releases == 1 }; assertEquals(0, entered.count.toInt()); f.tick(); assertEquals(1, f.player.handles.size)
        } finally { release.countDown(); f.authority.onRead = null }
        f.authority.raw = wire(2, null, "w1"); f.receiptCount(1); assertEquals(1, f.player.handles.size)
    }
    @Test fun hungPersistenceIsWithinRefreshDeadlineAndDoesNotGrantLate() = Fixture(timeout = 80).use { f ->
        val h = f.start(); val release = CountDownLatch(1)
        try {
            f.store.onSave = { release.await(3, TimeUnit.SECONDS); Unit }
            f.tick(); eventually { h.releases == 1 }; f.tick(); assertEquals(1, f.player.handles.size)
        } finally { release.countDown(); f.store.onSave = null }
        f.authority.raw = wire(2, null, "w1"); f.receiptCount(1)
    }
    @Test fun unchangedRefreshDuringPlayingDoesNotStopOrLoseContinuation() = Fixture().use { f ->
        val h = f.start(); repeat(3) { f.tick() }; assertEquals(0, h.releases); assertEquals(1, h.starts)
    }
    @Test fun pauseStopsButNeverMarksCompletion() = Fixture().use { f ->
        val h = f.start(); prompt { f.session.pause() }; f.tick(); eventually { h.releases == 1 }; assertTrue(f.played.completed.isEmpty())
    }
    @Test fun failedReceiptIsRetryableAndNotTreatedAsAck() = Fixture().use { f ->
        f.start(); f.authority.raw = wire(2, null, "w1"); f.authority.receiptResponse = { "wrong".toByteArray() }
        f.receiptCount(1); f.authority.receiptResponse = null; f.receiptCount(2); f.tick(); assertEquals(2, f.authority.receipts.size)
    }
    @Test fun durableRevisionAndRetirementSurviveNewConsumerInstance() {
        val store = MemoryStore()
        Fixture(store = store).use { f -> f.pipeline.listing(); f.authority.raw = wire(2, null, "w1"); f.pipeline.listing() }
        Fixture(store = store).use { f ->
            assertTrue(f.pipeline.listing().isEmpty()); f.authority.raw = wire(3); assertTrue(f.pipeline.listing().isEmpty())
            f.authority.raw = wire(3, "g2"); assertEquals("g2", f.pipeline.listing().single().generation.generation)
            f.authority.raw = wire(4, "g2").toString(Charsets.UTF_8).replace("\"size\":${bytes.size}", "\"size\":1").toByteArray()
            assertTrue(f.pipeline.listing().isEmpty())
        }
    }
    @Test fun corruptJournalFailsClosed() = Fixture().use { f ->
        f.pipeline.listing(); f.store.bytes!![10] = (f.store.bytes!![10].toInt() xor 1).toByte()
        assertTrue(f.pipeline.listing().isEmpty()); assertTrue(f.player.handles.isEmpty())
    }
    @Test fun sameRevisionDifferentBytesAndRequestRebindDeny() = Fixture().use { f ->
        assertEquals(1, f.pipeline.listing().size)
        f.authority.raw = wire().toString(Charsets.UTF_8).replace(",\"active\"", ", \"active\"").toByteArray(); assertTrue(f.pipeline.listing().isEmpty())
        f.authority.raw = wire(2, null, "w1"); f.pipeline.listing()
        f.authority.raw = wire(3, "g2", "w1", wkey = "replies/other.ogg"); assertTrue(f.pipeline.listing().isEmpty())
    }
    @Test fun strictDecoderRejectsMalformedAndIndeterminateWire() {
        val good = wire().toString(Charsets.UTF_8)
        val bad = listOf("", "{}", good + "x", good.replace("\"revision\":1", "\"revision\":true"),
            good.replace("\"revision\":1", "\"revision\":1.0"), good.replace("\"revision\":1", "\"revision\":9007199254740992"),
            good.replace("\"revision\":1", "\"revision\":1,\"revision\":1"), good.replace("\"car\"", "\"other\""),
            good.replace(stamp, "2026-02-30T12:00:00Z"), good.replace(stamp, "2026-12-17T12:00:60Z"), good.replace(stamp, "2026-12-17T24:00:00Z"),
            good.replace(key, "replies/../a.ogg"), good.replace("\"size\":${bytes.size}", "\"size\":-1"),
            good.replace("\"size\":${bytes.size}", "\"size\":52428801"), good.replace("\"active\":", "\"extra\":1,\"active\":"))
        for (raw in bad.map { it.toByteArray() } + listOf(byteArrayOf(-1), ByteArray(1024 * 1024 + 1))) Fixture().use { f ->
            f.authority.raw = raw; f.tick(); assertTrue(f.player.handles.isEmpty()); assertFalse(f.admission.refresh())
        }
    }
    @Test fun malformedListAndXmlExternalEntitiesFailClosed() {
        for (raw in listOf("<bad>", "<!DOCTYPE a [<!ENTITY x SYSTEM 'file:///etc/passwd'>]><ListBucketResult>&x;</ListBucketResult>",
            "<ListBucketResult><Contents><Key>$key</Key></Contents></ListBucketResult>",
            xml().toString(Charsets.UTF_8).replace("<Size>", "<Size>1</Size><Size>"),
            xml().toString(Charsets.UTF_8).replace("<IsTruncated>false", "<IsTruncated>true"))) Fixture().use { f ->
            f.objects.listBody = raw.toByteArray(); f.tick(); assertTrue(f.player.handles.isEmpty())
        }
    }
    @Test fun preparationTimeoutReleasesWithoutFalseCompletion() = Fixture().use { f ->
        f.tick(); val h = f.prepared(); h.status = PlayerState.PREPARING; f.clock = 2001; f.tick()
        eventually { h.releases == 1 }; assertEquals(0, h.starts); assertTrue(f.played.completed.isEmpty())
    }
    @Test fun receiptDecoderAcceptsOrderButRejectsExtraDuplicateAndReboundFields() {
        val w = Withdrawal("w1", "replies", key, "g1")
        val reordered = """{ "result":"withdrawn", "generation":"g1", "key":"$key", "channel":"replies", "request_id":"w1", "enrollment_id":"player", "route_id":"car", "version":"earshot-withdrawal.v1" }"""
        assertTrue(receiptMatches(reordered.toByteArray(), w, "car", "player"))
        for (raw in listOf(reordered.replace("g1", "g2"), reordered.replace("car", "foreign"),
            reordered.replace("{", "{\"extra\":1,"), reordered.replace("{", "{\"result\":\"withdrawn\","))) assertFalse(receiptMatches(raw.toByteArray(), w, "car", "player"))
    }
    @Test fun sameKeyReplacementWhileActiveStopsOldAndStartsFreshGeneration() = Fixture().use { f ->
        val old = f.start(); f.authority.raw = wire(2, "g2")
        eventually { f.tick(); f.player.handles.size == 2 }; eventually { f.tick(); f.player.handles.last().starts == 1 }
        assertEquals(1, old.releases); assertTrue(f.played.completed.isEmpty()); assertTrue(f.authority.receipts.isEmpty())
    }
    @Test fun failedObjectReadsCannotReuseEarlierSuccessfulAdmission() = Fixture().use { f ->
        val e = f.pipeline.listing().single(); f.objects.onRaw = { error("unavailable raw object") }
        assertFalse(f.pipeline.play(e)); assertTrue(f.player.handles.isEmpty())
        f.objects.onRaw = null; f.objects.onList = { error("unavailable LIST") }; assertTrue(f.pipeline.listing().isEmpty())
    }
    @Test fun completedNewestDoesNotDrainOlderBacklogButSameKeyNewGenerationCanPlay() = Fixture().use { f ->
        val h = f.start(); h.status = PlayerState.FINISHED; eventually { f.tick(); f.played.completed.isNotEmpty() }
        val oldKey = key.replace("a.ogg", "0.ogg")
        val active = wire().toString(Charsets.UTF_8).substringAfter("\"active\":[").substringBefore("],\"withdrawals\"")
        val older = active.replace(key, oldKey).replace("g1", "older")
        f.authority.raw = wire(2).toString(Charsets.UTF_8).replace("\"active\":[", "\"active\":[$older,").toByteArray()
        val oldContents = xml(k = oldKey).toString(Charsets.UTF_8).substringAfter("<IsTruncated>false</IsTruncated>").substringBefore("</ListBucketResult>")
        f.objects.listBody = xml().toString(Charsets.UTF_8).replace("</ListBucketResult>", "$oldContents</ListBucketResult>").toByteArray()
        f.tick(); assertEquals(1, f.player.handles.size)
        f.authority.raw = wire(3, "g2"); f.objects.listBody = xml(); eventually { f.tick(); f.player.handles.size == 2 }
    }

    // R1: exact review repro + successful recovery and successful teardown controls.
    @Test fun failedOldReleaseSurvivesDestroyRecreateAndOnlyTrueRecoveryReceipts() = Fixture().use { old ->
        val h = old.start(); h.releaseWorks = false; old.authority.raw = wire(2, null, "w1")
        eventually { old.tick(); h.releases > 0 }; prompt { old.session.close() }
        Fixture(store = old.store).use { replacement ->
            replacement.authority.raw = wire(2, null, "w1")
            repeat(3) { replacement.tick() }
            assertTrue(replacement.authority.receipts.isEmpty()); assertTrue(replacement.pipeline.hasPlayback)
            h.releaseWorks = true
            replacement.authority.receiptResponse = { body -> assertEquals(PlayerState.FINISHED, h.status); body }
            replacement.receiptCount(1); assertFalse(replacement.pipeline.hasPlayback)
        }
    }
    @Test fun confirmedOldReleaseAllowsReplacementReceipt() = Fixture().use { old ->
        val h = old.start(); prompt { old.session.close() }
        Fixture(store = old.store).use { replacement ->
            replacement.authority.raw = wire(2, null, "w1"); replacement.receiptCount(1)
            assertEquals(1, h.releases); assertEquals(PlayerState.FINISHED, h.status)
        }
    }
    @Test fun durableOrphanIntentIsNotClearedByEmptyNewRegistry() = Fixture().use { old ->
        val h = old.start(); h.releaseWorks = false; old.authority.raw = wire(2, null, "w1")
        eventually { old.tick(); h.releases > 0 }; old.close()
        val restartStore = MemoryStore().also { it.bytes = old.store.bytes!!.copyOf() }
        Fixture(store = restartStore).use { restart ->
            restart.authority.raw = wire(2, null, "w1"); repeat(3) { restart.tick() }
            assertTrue(restart.authority.receipts.isEmpty()); assertTrue(restart.player.handles.isEmpty())
        }
        h.releaseWorks = true // old actual output remains recoverable, not silently discarded
    }

    // R2: mutate actual shared transport storage during the post-digest snapshot.
    private fun mutateAfterCapture(f: Fixture) {
        f.objects.sharedRaw = true
        var pending = false
        f.objects.onRaw = { pending = true }
        f.authority.onRead = { if (pending) { pending = false; f.objects.rawBody.fill(42) } }
    }
    @Test fun sharedTransportMutationCannotChangeVerifiedDownload() = Fixture().use { f ->
        val e = f.pipeline.listing().single(); mutateAfterCapture(f)
        val result = f.pipeline.download(e)!!
        assertArrayEquals(bytes, result); assertFalse(result.contentEquals(f.objects.rawBody))
    }
    @Test fun sharedTransportMutationCannotChangePreparedOrStartedBytes() = Fixture().use { f ->
        val e = f.pipeline.listing().single(); mutateAfterCapture(f)
        assertTrue(f.pipeline.play(e)); val h = f.prepared(); eventually { f.tick(); h.starts == 1 }
        assertArrayEquals(bytes, f.player.payloads.single()); assertFalse(f.objects.rawBody.contentEquals(bytes))
    }
    @Test fun unchangedBytesAndAdapterCopiesCannotMutateVerifiedInternals() = Fixture().use { f ->
        f.player.inspect = { verified ->
            verified.copyBytes().fill(42)
            assertTrue(verified.valid()); assertArrayEquals(bytes, verified.copyBytes())
        }
        val e = f.pipeline.listing().single(); val external = f.pipeline.download(e)!!; external.fill(42)
        assertTrue(f.pipeline.play(e)); val h = f.prepared(); eventually { f.tick(); h.starts == 1 }
        assertArrayEquals(bytes, f.player.payloads.single())
    }

    // R3: the same Service lifecycle methods stay responsive during a blocked native prepare.
    @Test fun blockedPreparePauseReturnsPromptlyAndLateHandleCannotStart() = Fixture().use { f ->
        val entered = CountDownLatch(1); val release = CountDownLatch(1)
        try {
            f.player.onPrepare = { entered.countDown(); check(release.await(3, TimeUnit.SECONDS)) }
            val e = f.pipeline.listing().single(); prompt { assertTrue(f.pipeline.play(e)) }
            assertTrue(entered.await(2, TimeUnit.SECONDS)); prompt { f.session.pause() }
            prompt { f.tick() }; assertTrue(f.authority.receipts.isEmpty())
        } finally { release.countDown() }
        val h = f.prepared(); eventually { f.tick(); h.releases == 1 }
        assertEquals(0, h.starts); assertTrue(f.played.completed.isEmpty())
    }
    @Test fun blockedPrepareDestroyRecreateWaitsForLateReleaseBeforeReceipt() = Fixture().use { old ->
        val entered = CountDownLatch(1); val release = CountDownLatch(1)
        try {
            old.player.onPrepare = { entered.countDown(); check(release.await(3, TimeUnit.SECONDS)) }
            old.tick(); assertTrue(entered.await(2, TimeUnit.SECONDS)); prompt { old.session.close() }
            Fixture(store = old.store).use { replacement ->
                replacement.authority.raw = wire(2, null, "w1"); prompt { replacement.tick() }
                assertTrue(replacement.authority.receipts.isEmpty())
                release.countDown(); val h = old.prepared()
                replacement.authority.receiptResponse = { body -> assertEquals(1, h.releases); body }
                replacement.receiptCount(1); assertEquals(0, h.starts)
            }
        } finally { release.countDown() }
    }
    @Test fun blockedPrepareWithdrawalPollAndTimeoutRemainBounded() = Fixture().use { f ->
        val entered = CountDownLatch(1); val release = CountDownLatch(1)
        try {
            f.player.onPrepare = { entered.countDown(); check(release.await(3, TimeUnit.SECONDS)) }
            f.tick(); assertTrue(entered.await(2, TimeUnit.SECONDS))
            f.clock = 2001; prompt { f.tick() } // timer begins BEFORE synchronous prepare returns
            f.authority.raw = wire(2, null, "w1"); prompt { f.tick() }
            assertTrue(f.authority.receipts.isEmpty()); assertTrue(f.pipeline.hasPlayback)
        } finally { release.countDown() }
        val h = f.prepared(); f.receiptCount(1); assertEquals(0, h.starts); assertEquals(1, h.releases)
    }
    @Test fun pausedBlockedPrepareCanRecoverAndPlayFreshAttemptAfterResume() = Fixture().use { f ->
        val entered = CountDownLatch(1); val release = CountDownLatch(1)
        try {
            f.player.onPrepare = { entered.countDown(); check(release.await(3, TimeUnit.SECONDS)) }
            f.tick(); assertTrue(entered.await(2, TimeUnit.SECONDS)); f.session.pause()
        } finally { release.countDown() }
        val old = f.prepared(); eventually { f.tick(); !f.pipeline.hasPlayback }
        f.player.onPrepare = null; f.session.resume()
        eventually { f.tick(); f.player.handles.size == 2 }; val next = f.prepared(2)
        eventually { f.tick(); next.starts == 1 }
        assertEquals(0, old.starts); assertEquals(1, old.releases); assertArrayEquals(bytes, f.player.payloads.last())
    }
}
