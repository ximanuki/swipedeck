package com.ximanuki.swipedeck

import android.content.Intent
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
    private val server = "https://deck.example.com:7443"

    @Test
    fun acceptsCardAndChatTargetsIncludingSpacesInBotNames() {
        assertEquals(OpenTarget.Card("inbox:abc"), OpenTarget.parse("card:inbox:abc"))
        assertEquals(OpenTarget.Card("orca:Forge:12"), OpenTarget.parse("card:orca:Forge:12"))
        assertEquals(OpenTarget.Card("orca:My Bot:12"), OpenTarget.parse("card:orca:My Bot:12"))
        assertEquals(OpenTarget.Card("orca:設計 係:7"), OpenTarget.parse("card:orca:設計 係:7"))
        assertEquals(OpenTarget.Chat("Forge", key), OpenTarget.parse("chat:Forge:$key"))
        assertEquals(OpenTarget.Chat("My Bot", key), OpenTarget.parse("chat:My Bot:$key"))
        assertEquals(OpenTarget.Chat("Relay: A", key), OpenTarget.parse("chat:Relay: A:$key"))
        assertEquals(OpenTarget.Chat("設計 係", key), OpenTarget.parse("chat:設計 係:$key"))
    }

    @Test
    fun rejectsArbitraryUrlsPathsAndMalformedCardIds() {
        val rejected = listOf(
            null,
            "",
            "card:",
            "card:../../x",
            "card:inbox:",
            "card:inbox:a/b",
            "card:inbox:a b",
            "card:inbox:abc\n",
            "card:orca:a/b:1",
            "card:orca:   :1",
            "card:orca:a\u0001b:1",
            "card:orca:a\nb:1",
            "card:orca:a\tb:1",
            "card:orca:a\u2028b:1",
            "card:orca:Forge:12x",
            "card:orca:Forge:１２",
            "card:orca:Forge:1234567890",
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
            "http://evil.example/?open=card&id=inbox:abc",
            "/etc/passwd",
            "CARD:inbox:abc",
            "card:inbox:" + "a".repeat(2048),
            "a".repeat(3000),
        )
        for (raw in rejected) assertNull("Expected rejection of <$raw>", OpenTarget.parse(raw))
    }

    @Test
    fun enforcesUtf16LengthAndRejectsUnpairedSurrogates() {
        assertNotNull(OpenTarget.card("orca:${"🦆".repeat(32)}:1"))
        assertNull(OpenTarget.card("orca:${"🦆".repeat(33)}:1"))
        assertNotNull(OpenTarget.card("orca:${"a".repeat(64)}:1"))
        assertNull(OpenTarget.card("orca:${"a".repeat(65)}:1"))

        val broken = listOf("a\uD800b", "a\uDC00b", "a\uDC00\uD800b", "a\uD800", "\uDFFFa")
        for (value in broken) {
            assertNull(OpenTarget.card("orca:$value:1"))
            assertNull(OpenTarget.chat(value, key))
            assertNull(OpenTarget.parse("card:orca:$value:1"))
            assertNull(OpenTarget.parse("chat:$value:$key"))
        }
        assertNotNull(OpenTarget.card("orca:a\uD83E\uDD86b:1"))
        assertNotNull(OpenTarget.chat("a\uD83E\uDD86b", key))
    }

    @Test
    fun extraRoundTripsAndEncodesSpacesInWebPathAndUrl() {
        val card = OpenTarget.Card("orca:My Bot:12")
        val chat = OpenTarget.Chat("My Bot", key)
        assertEquals(card, OpenTarget.parse(card.toExtra()))
        assertEquals(chat, OpenTarget.parse(chat.toExtra()))

        assertEquals("/?open=card&id=orca%3AMy%20Bot%3A12", card.webPath())
        assertEquals("/?open=chat&agent=My%20Bot&channel=$key", chat.webPath())

        assertEquals("$server/?open=card&id=orca%3AMy%20Bot%3A12", card.buildUrl(server))
        assertEquals("$server/?open=chat&agent=My%20Bot&channel=$key", chat.buildUrl(server))
        assertNull(card.buildUrl(null))
        assertNull(card.buildUrl("javascript:alert(1)"))
    }

    @Test
    fun ignoresTargetsReplayedFromRecents() {
        val fresh = Intent().putExtra(OpenTarget.EXTRA_OPEN_TARGET, "card:orca:My Bot:12")
        assertEquals(OpenTarget.Card("orca:My Bot:12"), OpenTarget.fromIntent(fresh))

        val replay = Intent(fresh).addFlags(Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY)
        assertNull(OpenTarget.fromIntent(replay))
    }

    @Test
    fun acceptsAggregateCardsAndChatsTargetsAndRejectsMalformedVariants() {
        assertEquals(OpenTarget.Cards, OpenTarget.parse("cards"))
        assertEquals(OpenTarget.Chats, OpenTarget.parse("chats"))
        assertEquals("cards", OpenTarget.Cards.toExtra())
        assertEquals("chats", OpenTarget.Chats.toExtra())
        assertEquals("/?open=cards", OpenTarget.Cards.webPath())
        assertEquals("/?open=chats", OpenTarget.Chats.webPath())
        assertEquals("$server/?open=cards", OpenTarget.Cards.buildUrl(server))
        assertEquals("$server/?open=chats", OpenTarget.Chats.buildUrl(server))
        assertTrue(OpenTarget.Cards.isAggregate)
        assertTrue(OpenTarget.Chats.isAggregate)

        for (bad in listOf("cards:", "cards/1", "cards?x=1", "CARDS", "chats:", "chats:Forge", "CHATS", "cards ")) {
            assertNull("Expected rejection of <$bad>", OpenTarget.parse(bad))
        }
    }

    @Test
    fun agentNamesCannotInjectQueryParametersOrChangeOrigin() {
        val chat = OpenTarget.Chat("A&open=card#evil", key)
        val url = chat.buildUrl(server)
        assertNotNull(url)
        assertTrue(OriginGuard.isSameOrigin(url, server))
        assertTrue(url!!.contains("agent=A%26open%3Dcard%23evil"))
    }
}
