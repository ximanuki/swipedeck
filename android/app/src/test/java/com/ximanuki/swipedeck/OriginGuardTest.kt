package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class OriginGuardTest {

    @Test
    fun matchesExactOriginIncludingCanonicalDefaultPorts() {
        val configured = "https://deck.example.ts.net:7443"
        assertTrue(OriginGuard.isSameOrigin("https://deck.example.ts.net:7443/", configured))
        assertTrue(OriginGuard.isSameOrigin("https://DECK.EXAMPLE.TS.NET:7443/api/queue?x=1#top", configured))

        assertTrue(OriginGuard.isSameOrigin("https://deck.example.com:443/path", "https://deck.example.com"))
        assertTrue(OriginGuard.isSameOrigin("http://127.0.0.1:80/", "http://127.0.0.1"))
    }

    @Test
    fun rejectsSchemeHostPortAndUserinfoMismatches() {
        val configured = "https://deck.example.ts.net:7443"

        // Scheme downgrade
        assertFalse(OriginGuard.isSameOrigin("http://deck.example.ts.net:7443/", configured))
        // Port mismatch
        assertFalse(OriginGuard.isSameOrigin("https://deck.example.ts.net/", configured))
        assertFalse(OriginGuard.isSameOrigin("https://deck.example.ts.net:8443/", configured))
        // Host / subdomain mismatch
        assertFalse(OriginGuard.isSameOrigin("https://evil.deck.example.ts.net:7443/", configured))
        assertFalse(OriginGuard.isSameOrigin("https://deck.example.ts.net.evil.com:7443/", configured))
        // Embedded userinfo spoofing
        assertFalse(OriginGuard.isSameOrigin("https://deck.example.ts.net:7443@evil.com/", configured))
        assertFalse(OriginGuard.isSameOrigin("https://user@deck.example.ts.net:7443/", configured))
        // Backslash confusion
        assertFalse(OriginGuard.isSameOrigin("https://deck.example.ts.net:7443\\@evil.com/", configured))
        // Dangerous / null
        assertFalse(OriginGuard.isSameOrigin("javascript:alert(1)", configured))
        assertFalse(OriginGuard.isSameOrigin("file:///android_asset/index.html", configured))
        assertFalse(OriginGuard.isSameOrigin(null, configured))
        assertFalse(OriginGuard.isSameOrigin(configured, null))
    }

    @Test
    fun decidesNavigationSafelyAcrossSameOriginExternalAndDangerousUrls() {
        val configured = "https://deck.example.ts.net:7443"

        assertEquals(
            NavigationDecision.ALLOW_IN_WEBVIEW,
            OriginGuard.decideNavigation("https://deck.example.ts.net:7443/inbox", configured),
        )
        assertEquals(
            NavigationDecision.OPEN_EXTERNAL,
            OriginGuard.decideNavigation("https://github.com/ximanuki/swipedeck/pull/1", configured),
        )
        assertEquals(
            NavigationDecision.OPEN_EXTERNAL,
            OriginGuard.decideNavigation("https://linear.app/example/issue/EX-1", configured),
        )

        val blocked = listOf(
            "javascript:void(0)",
            "file:///etc/hosts",
            "content://settings/secure",
            "data:text/html,hi",
            "intent://scan/#Intent;end",
            "https://user:pass@github.com/repo",
            "",
            null,
        )
        for (url in blocked) {
            assertEquals(
                "Expected BLOCK for $url",
                NavigationDecision.BLOCK,
                OriginGuard.decideNavigation(url, configured),
            )
        }
    }

    @Test
    fun allowsExternalUrlsWithUnencodedQueryOrPathCharsWhileKeepingSecurityRejections() {
        val configured = "https://deck.example.ts.net:7443"

        val externalUrls = listOf(
            """https://github.com/org/repo/issues?q=is:open+label:"bug"""",
            "https://example.com/items?filter[state]=open",
            "https://example.com/search?a={1}|b^c#section",
            "https://example.com/@handle/post",
        )
        for (url in externalUrls) {
            assertEquals(
                "Expected OPEN_EXTERNAL for $url",
                NavigationDecision.OPEN_EXTERNAL,
                OriginGuard.decideNavigation(url, configured),
            )
            assertTrue("Expected isAllowedExternalUrl=true for $url", OriginGuard.isAllowedExternalUrl(url))
        }

        // Same-origin URL with unencoded query characters still stays in WebView.
        assertEquals(
            NavigationDecision.ALLOW_IN_WEBVIEW,
            OriginGuard.decideNavigation(
                """https://deck.example.ts.net:7443/inbox?q=label:"bug"&filter[state]=open""",
                configured,
            ),
        )

        // Security rejections remain intact: userinfo, backslash in authority, control chars, disallowed schemes.
        val rejected = listOf(
            "https://user:pass@example.com/items?filter[state]=open",
            "https://deck.example.ts.net:7443@evil.com/items?filter[state]=open",
            "https://github.com\\evil.com/org/repo",
            "https://deck.example.ts.net:7443\\@evil.com/",
            "https://example.com\\?filter[state]=open",
            "https://example.com/items?filter[state]=open\nSet-Cookie:x=1",
            "https://example.com/items?filter[state]=open\r",
            "https://example.com/items?q=hello world",
            "https://example.com/\u0000",
            "ftp://example.com/file",
            "javascript://https://example.com/%0aalert(1)",
            "https:///no-host",
            "https://example.com:99999/items",
            "http:example.com/items",
        )
        for (url in rejected) {
            assertEquals(
                "Expected BLOCK for $url",
                NavigationDecision.BLOCK,
                OriginGuard.decideNavigation(url, configured),
            )
            assertFalse("Expected isAllowedExternalUrl=false for $url", OriginGuard.isAllowedExternalUrl(url))
        }
    }

    @Test
    fun sanitizesVoiceLanguageTags() {
        assertEquals("ja-JP", AndroidVoiceBridge.sanitizeLang("ja-JP"))
        assertEquals("en-US", AndroidVoiceBridge.sanitizeLang("en-US"))
        assertEquals("ja-JP", AndroidVoiceBridge.sanitizeLang(null))
        assertEquals("ja-JP", AndroidVoiceBridge.sanitizeLang(""))
        assertEquals("ja-JP", AndroidVoiceBridge.sanitizeLang("ja-JP; rm -rf /"))
        assertEquals("ja-JP", AndroidVoiceBridge.sanitizeLang("ja-JP\n"))
    }
}
