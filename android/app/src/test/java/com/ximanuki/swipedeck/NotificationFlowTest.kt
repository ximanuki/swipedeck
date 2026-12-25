package com.ximanuki.swipedeck

import android.Manifest
import android.app.Application
import android.app.Notification
import android.app.NotificationManager
import android.content.Context
import android.content.SharedPreferences
import androidx.test.core.app.ApplicationProvider
import com.sun.net.httpserver.HttpExchange
import com.sun.net.httpserver.HttpServer
import org.json.JSONArray
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.net.InetSocketAddress
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

/** #542: from the server's answer to the notification on screen, for the periodic check and the live monitor. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class NotificationFlowTest {

    private lateinit var app: Application
    private lateinit var server: HttpServer
    private val pool = Executors.newCachedThreadPool()
    private val url get() = "http://127.0.0.1:${server.address.port}"
    private val manager get() = app.getSystemService(NotificationManager::class.java)
    private val requests = AtomicInteger()
    private val atOnce = AtomicInteger()
    private val mostAtOnce = AtomicInteger()

    @Volatile
    private var summaryTakesMs = 0L

    @Volatile
    private var cards = emptyList<String>()

    @Volatile
    private var olderServer = false

    @Before
    fun setUp() {
        app = ApplicationProvider.getApplicationContext()
        shadowOf(app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        NotificationPrefsStore(app).setNotificationsEnabled(true)
        server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.executor = pool
        server.createContext("/api/summary") { ex ->
            requests.incrementAndGet()
            val now = atOnce.incrementAndGet()
            mostAtOnce.updateAndGet { maxOf(it, now) }
            Thread.sleep(summaryTakesMs)
            ex.answer(summary().toByteArray())
            atOnce.decrementAndGet()
        }
        server.start()
    }

    @After
    fun tearDown() {
        server.stop(0)
        pool.shutdownNow()
    }

    private fun HttpExchange.answer(body: ByteArray) {
        sendResponseHeaders(200, body.size.toLong())
        responseBody.use { it.write(body) }
    }

    private fun waiting(count: Int) = (1..count).map { "c$it" }

    private fun summary(): String {
        val all = cards.map { JSONObject().put("id", it).put("bot", "Forge").put("title", "Card $it").put("ask", "Ask $it") }
        return JSONObject()
            .put("ok", true)
            .put("pendingCount", all.size)
            .put("urgentCount", 0)
            .put("topCards", JSONArray(all.take(5)))
            .apply { if (!olderServer) put("pending", JSONObject().put("cards", JSONArray(all)).put("complete", true)) }
            .toString()
    }

    private fun check() = SwipedeckNotifications.checkAndNotify(app, url)

    private fun shown(): Notification? =
        manager.activeNotifications.firstOrNull { it.id == SwipedeckNotifications.NOTIF_ID_DECISION }?.notification

    private fun Notification.title() = extras.getCharSequence(Notification.EXTRA_TITLE).toString()
    private fun Notification.text() = extras.getCharSequence(Notification.EXTRA_TEXT).toString()
    private fun Notification.isLoud() = flags and Notification.FLAG_ONLY_ALERT_ONCE == 0

    @Test
    fun aSeventhCardIsAnnouncedOnceAndNotAgainAfterARestart() {
        cards = waiting(6)
        check()
        manager.cancelAll() // the user swipes it away

        cards = waiting(7)
        check()
        assertEquals("確認待ち 7 件", shown()!!.title())
        assertTrue(shown()!!.text(), "Card c7" in shown()!!.text())
        assertTrue("with sound", shown()!!.isLoud())

        // The remembered ids are read back from disk each time, as a restarted app does.
        manager.cancelAll()
        repeat(2) { check() }
        assertNull(shown())
    }

    @Test
    fun answeringLowersTheCountWithoutASoundAndRemovesTheNotificationAtZero() {
        for (older in listOf(false, true)) {
            olderServer = older
            cards = waiting(5)
            check()
            assertEquals("確認待ち 5 件", shown()!!.title())

            val before = shown()
            check()
            assertTrue("nothing changed, nothing posted", before === shown())

            cards = listOf("c1", "c2", "c4")
            check()
            assertEquals("確認待ち 3 件", shown()!!.title())
            assertTrue("no sound", !shown()!!.isLoud())
            assertTrue("still about the same card", "Card c1" in shown()!!.text())

            cards = listOf("c2", "c4")
            check()
            assertEquals("確認待ち 2 件", shown()!!.title())
            assertTrue("not about an answered card", "c1" !in shown()!!.text())

            cards = emptyList()
            check()
            assertNull("older server: $older", shown())
        }
    }

    @Test
    fun aNotificationTheUserRemovedStaysAwayWhenTheCountChanges() {
        cards = waiting(5)
        check()
        manager.cancelAll()
        cards = waiting(3)
        check()
        assertNull(shown())
    }

    private val stored get() = app.getSharedPreferences("swipedeck_notification_prefs", Context.MODE_PRIVATE)

    @Test
    fun theFirstCheckAfterAnUpdateShowsNoNotification() {
        // v0.6.0 left the first five ids and nothing about what they cover.
        stored.edit().putStringSet("notified_card_ids", waiting(5).toSet()).commit()
        cards = waiting(30)
        repeat(2) { check() }
        assertNull(shown())
        assertEquals(waiting(30).toSet(), NotificationPrefsStore(app).getNotifiedCardIds())

        cards = waiting(31)
        check()
        assertEquals("確認待ち 31 件", shown()!!.title())
        assertTrue(shown()!!.text(), "Card c31" in shown()!!.text())
    }

    /** What v0.6.0 leaves behind: the first five ids, nothing about what they cover, and the last list. */
    private fun leftByTheOldApp(waitingThen: Int, ids: Set<String> = waiting(5).toSet(), list: (JSONObject) -> Unit = {}) {
        val now = cards
        cards = waiting(waitingThen)
        val last = JSONObject(summary()).also(list).toString()
        cards = now
        stored.edit().putStringSet("notified_card_ids", ids).putString("last_summary_json", last).commit()
    }

    @Test
    fun aCardThatCameDuringAnUpdateIsAnnouncedOnce() {
        leftByTheOldApp(waitingThen = 7)
        cards = waiting(8)
        check()
        assertEquals("確認待ち 8 件", shown()!!.title())
        assertTrue("about the new one", "Card c8" in shown()!!.text())
        assertTrue("with sound", shown()!!.isLoud())

        manager.cancelAll()
        repeat(2) { check() }
        assertNull(shown())
        assertEquals(waiting(8).toSet(), NotificationPrefsStore(app).getNotifiedCardIds())
    }

    @Test
    fun nothingThatWaitedBeforeAnUpdateIsAnnouncedAgain() {
        leftByTheOldApp(waitingThen = 7)
        cards = waiting(7)
        repeat(2) { check() }
        assertNull(shown())
    }

    @Test
    fun aLastListThatProvesNothingChangesNothing() {
        val proveNothing = mapOf<String, (JSONObject) -> Unit>(
            "no pending" to { it.remove("pending") },
            "incomplete" to { it.getJSONObject("pending").put("complete", false) },
        )
        for ((what, spoil) in proveNothing) {
            leftByTheOldApp(waitingThen = 7, list = spoil)
            cards = waiting(8)
            check()
            // As without it: what the five ids say nothing about is only remembered.
            assertNull(what, shown())
            assertEquals(what, waiting(8).toSet(), NotificationPrefsStore(app).getNotifiedCardIds())
            stored.edit().remove("notified_card_ids").remove("notified_ids_cover_all").commit()
        }

        // No ids at all: nothing was ever announced, so the list is not taken as told.
        leftByTheOldApp(waitingThen = 7, ids = emptySet())
        cards = waiting(7)
        check()
        assertEquals("確認待ち 7 件", shown()!!.title())
    }

    @Test
    fun whatTheLastListAdds() {
        val pending = { complete: Boolean, ids: List<String> ->
            PendingCards(ids.map { SummaryCard(it, "", "", "", "", false, null, 0L) }, complete)
        }
        fun add(ids: Set<String>, coverAll: Boolean, list: PendingCards?) =
            NotificationDeduper.idsFromLastList(ids, coverAll, list)

        assertEquals(setOf("a", "b", "c"), add(setOf("a"), false, pending(true, listOf("b", "c", " "))))
        assertNull(add(setOf("a"), false, null))
        assertNull(add(setOf("a"), false, pending(false, listOf("b"))))
        assertNull(add(emptySet(), false, pending(true, listOf("b"))))
        assertNull(add(setOf("a"), true, pending(true, listOf("b"))))
    }

    @Test
    fun whatTheIdsCoverIsStoredWithThemEvenWhenOnlyThatChanged() {
        val prefs = NotificationPrefsStore(app)
        var writes = 0
        val counter = SharedPreferences.OnSharedPreferenceChangeListener { _, key -> if (key == "notified_ids_cover_all") writes++ }
        stored.registerOnSharedPreferenceChangeListener(counter)

        prefs.saveNotifiedCardIds(setOf("a"), coverAll = false)
        prefs.saveNotifiedCardIds(setOf("a"), coverAll = true)
        assertTrue(NotificationPrefsStore(app).notifiedIdsCoverAll())
        val afterChange = writes
        prefs.saveNotifiedCardIds(setOf("a"), coverAll = true)
        assertEquals("the same again is not written", afterChange, writes)

        prefs.clearNotifiedCardIds()
        assertEquals(emptySet<String>(), prefs.getNotifiedCardIds())
        assertEquals(false, prefs.notifiedIdsCoverAll())
    }

    @Test
    fun checksThatStartTogetherRunOneAfterTheOther() {
        cards = waiting(6)
        check()
        cards = waiting(7)
        summaryTakesMs = 100
        val shownAfter = (1..4).map { pool.submit<Notification?> { check(); shown() } }.map { it.get(20, TimeUnit.SECONDS) }
        assertEquals("one request at a time", 1, mostAtOnce.get())
        assertEquals("posted once", 1, shownAfter.map { System.identityHashCode(it) }.distinct().size)
        assertEquals("確認待ち 7 件", shownAfter.first()!!.title())
    }

    @Test
    fun theLiveMonitorAnnouncesACardThatComesRightAfterItsLastCheck() {
        val events = CountDownLatch(1)
        val done = CountDownLatch(1)
        val connected = CountDownLatch(1)
        server.createContext("/api/events") { ex ->
            ex.sendResponseHeaders(200, 0)
            runCatching {
                ex.responseBody.write("event: ping\ndata: {}\n\n".toByteArray())
                ex.responseBody.flush()
                connected.countDown()
                events.await(20, TimeUnit.SECONDS)
                ex.responseBody.write("event: ask_created\ndata: {}\n\n".toByteArray())
                ex.responseBody.flush()
                done.await(20, TimeUnit.SECONDS)
            }
            ex.close()
        }
        cards = waiting(6)
        NotificationPrefsStore(app).setLiveMonitorEnabled(true)
        ServerConfigStore(app).saveUrl(url)
        val service = Robolectric.buildService(LiveMonitorService::class.java).create().startCommand(0, 1)
        try {
            assertTrue(connected.await(10, TimeUnit.SECONDS))
            await("the first check") { shown()?.title() == "確認待ち 6 件" }
            // The ping asks for a check too. Wait for it, so that the new card comes just after a check.
            await("the second check") { requests.get() >= 2 }
            await("handled") { NotificationPrefsStore(app).getNotifiedCardIds().size == 6 }
            cards = waiting(7)
            events.countDown()
            await("the seventh card") { shown()?.title() == "確認待ち 7 件" }
            assertTrue(shown()!!.isLoud())
        } finally {
            NotificationPrefsStore(app).setNotificationsEnabled(false)
            done.countDown()
            service.destroy()
        }
    }

    private fun await(what: String, condition: () -> Boolean) {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(10)
        while (!condition()) {
            assertTrue("timed out waiting for $what (showing ${shown()?.title()})", System.nanoTime() < deadline)
            Thread.sleep(20)
        }
    }
}
