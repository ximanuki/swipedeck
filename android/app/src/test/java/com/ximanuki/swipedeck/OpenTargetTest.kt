package com.ximanuki.swipedeck

import android.content.Intent
import android.net.Uri
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class OpenTargetTest {

    private val key = "0123456789abcdef0123456789abcdef"
    private val server = "https://deck.example.ts.net:7443"

    @Test
    fun acceptsCardAndChatTargets() {
        assertEquals(OpenTarget.Card("inbox:abc"), OpenTarget.parse("card:inbox:abc"))
        assertEquals(OpenTarget.Card("orca:Forge:12"), OpenTarget.parse("card:orca:Forge:12"))
        assertEquals(OpenTarget.Card("orca:設計係:7"), OpenTarget.parse("card:orca:設計係:7"))
        assertEquals(OpenTarget.Chat("Forge", key), OpenTarget.parse("chat:Forge:$key"))
        // The channel key is the last segment, so an agent name may contain ':'.
        assertEquals(OpenTarget.Chat("Relay: A", key), OpenTarget.parse("chat:Relay: A:$key"))
    }

    @Test
    fun rejectsMalformedAndHostileValues() {
        val rejected = listOf(
            null,
            "",
            "card:",
            "card:../../x",
            "card:inbox:",
            "card:inbox:a/b",
            "card:inbox:abc\n",
            "card:orca:a/b:1",
            "card:orca:a b:1",
            "card:orca:a\u0001b:1",
            "card:orca:a\u3000b:1",
            "card:orca:Forge:12x",
            "card:orca:Forge:１２",
            "card:inbox:abc?x=1",
            "card:inbox:abc#frag",
            "chat:Forge:XYZ",
            "chat:Forge:${key.uppercase()}",
            "chat:Forge:${key}0",
            "chat:Forge:${key.drop(1)}",
            "chat::$key",
            "chat:   :$key",
            "chat:For\nge:$key",
            "chat:For\u2028ge:$key",
            "chat:${"a".repeat(65)}:$key",
            "chat:$key",
            "javascript:alert(1)",
            "https://evil.example/",
            "CARD:inbox:abc",
            "card:inbox:" + "a".repeat(2048),
            "a".repeat(3000),
        )
        for (raw in rejected) assertNull("Expected rejection of <$raw>", OpenTarget.parse(raw))
    }

    /** Same vectors as the page router test in `tests/unit/android-notify-link.test.ts`. */
    @Test
    fun whitespaceAndLengthFollowTheJsRules() {
        val jsWhitespace = "\t\n\u000B\u000C\r \u00A0\u1680\u2000\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF"
        for (ch in jsWhitespace) {
            val label = "U+%04X".format(ch.code)
            assertNull(label, OpenTarget.card("orca:a${ch}b:1"))
            assertNull(label, OpenTarget.chat(ch.toString(), key))
        }
        // Not whitespace in JS.
        for (ch in "\u180E\u200B\u2060") {
            val label = "U+%04X".format(ch.code)
            assertNotNull(label, OpenTarget.card("orca:a${ch}b:1"))
            assertNotNull(label, OpenTarget.chat(ch.toString(), key))
        }
        // JS counts UTF-16 units: an emoji is two.
        assertNotNull(OpenTarget.card("orca:${"🦆".repeat(32)}:1"))
        assertNull(OpenTarget.card("orca:${"🦆".repeat(33)}:1"))
        assertNotNull(OpenTarget.card("orca:${"a".repeat(64)}:1"))
        assertNull(OpenTarget.card("orca:${"a".repeat(65)}:1"))
    }

    @Test
    fun unpairedSurrogatesAreRejected() {
        val broken = listOf("a\uD800b", "a\uDC00b", "a\uDC00\uD800b", "a\uD800", "\uDFFFa")
        for (value in broken) {
            val label = value.map { "%04X".format(it.code) }.joinToString(" ")
            assertNull(label, OpenTarget.card("orca:$value:1"))
            assertNull(label, OpenTarget.chat(value, key))
            assertNull(label, OpenTarget.parse("card:orca:$value:1"))
            assertNull(label, OpenTarget.parse("chat:$value:$key"))
        }
        assertNotNull(OpenTarget.card("orca:a\uD83E\uDD86b:1"))
        assertNotNull(OpenTarget.chat("a\uD83E\uDD86b", key))
    }

    @Test
    fun extraRoundTrips() {
        val targets = listOf(OpenTarget.Card("orca:Forge:12"), OpenTarget.Chat("Relay: A", key))
        for (target in targets) assertEquals(target, OpenTarget.parse(target.toExtra()))
    }

    @Test
    fun buildsEncodedUrlsOnTheConfiguredServer() {
        assertEquals(
            "$server/?open=card&id=orca%3AForge%3A12",
            OpenTarget.Card("orca:Forge:12").buildUrl(server),
        )
        assertEquals(
            "http://100.101.102.103:4177/deck/?open=card&id=inbox%3Aabc",
            OpenTarget.Card("inbox:abc").buildUrl("http://100.101.102.103:4177/deck/"),
        )
    }

    @Test
    fun agentNamesCannotInjectParametersOrChangeTheOrigin() {
        val names = listOf("a&open=card", "a#frag", "../..", "//evil.example", "@evil.example", "x?y=1", "a%2Fb")
        for (name in names) {
            val target = OpenTarget.chat(name, key)
            assertNotNull(name, target)
            val url = target!!.buildUrl(server)
            assertNotNull(name, url)
            assertTrue(url, OriginGuard.isSameOrigin(url, server))
            val uri = Uri.parse(url)
            assertEquals(url, "/", uri.path)
            assertNull(url, uri.fragment)
            assertEquals(url, setOf("open", "agent", "channel"), uri.queryParameterNames)
            assertEquals(url, listOf("chat"), uri.getQueryParameters("open"))
            assertEquals(url, name, uri.getQueryParameter("agent"))
        }
    }

    @Test
    fun noUrlWithoutAValidServer() {
        val target = OpenTarget.Card("inbox:abc")
        assertNull(target.buildUrl(null))
        assertNull(target.buildUrl("javascript:alert(1)"))
        assertNull(target.buildUrl("http://public.example.com"))
    }

    @Test
    fun webPathMatchesThePageRouterFormat() {
        assertEquals("/?open=card&id=inbox%3Aabc", OpenTarget.Card("inbox:abc").webPath())
        assertEquals(
            "/?open=chat&agent=Relay%20%26%20Bot&channel=$key",
            OpenTarget.Chat("Relay & Bot", key).webPath(),
        )
    }

    @Test
    fun readsOnlyFreshIntents() {
        val intent = Intent().putExtra(OpenTarget.EXTRA_OPEN_TARGET, "card:inbox:abc")
        assertEquals(OpenTarget.Card("inbox:abc"), OpenTarget.fromIntent(intent))
        assertTrue(OpenTarget.isPresentIn(intent))

        intent.addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
        assertNull(OpenTarget.fromIntent(intent))

        assertNull(OpenTarget.fromIntent(Intent()))
        assertNull(OpenTarget.fromIntent(null))
        assertNull(OpenTarget.fromIntent(Intent().putExtra(OpenTarget.EXTRA_OPEN_TARGET, 42)))
    }
}
