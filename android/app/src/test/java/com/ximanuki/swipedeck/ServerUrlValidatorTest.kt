package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerUrlValidatorTest {

    @Test
    fun acceptsValidHttpsUrlsIncludingTailscaleAndCustomPorts() {
        val tailscale = ServerUrlValidator.validate("https://example-node.ts.net:7443/")
        assertTrue(tailscale is ServerUrlResult.Valid)
        tailscale as ServerUrlResult.Valid
        assertEquals("https://example-node.ts.net:7443", tailscale.normalizedUrl)
        assertEquals(Origin("https", "example-node.ts.net", 7443), tailscale.origin)

        val defaultPort = ServerUrlValidator.validate("HTTPS://DECK.EXAMPLE.COM:443")
        assertTrue(defaultPort is ServerUrlResult.Valid)
        defaultPort as ServerUrlResult.Valid
        assertEquals("https://deck.example.com", defaultPort.normalizedUrl)
        assertEquals(Origin("https", "deck.example.com", 443), defaultPort.origin)

        val withSubpath = ServerUrlValidator.validate("https://deck.example.com/app/")
        assertTrue(withSubpath is ServerUrlResult.Valid)
        assertEquals("https://deck.example.com/app", (withSubpath as ServerUrlResult.Valid).normalizedUrl)
    }

    @Test
    fun acceptsPrivateAndLoopbackHttpUrls() {
        val allowed = listOf(
            "http://localhost:4177" to "http://localhost:4177",
            "http://127.0.0.1:4177" to "http://127.0.0.1:4177",
            "http://[::1]:4177" to "http://[::1]:4177",
            "http://10.0.0.5:4177" to "http://10.0.0.5:4177",
            "http://192.168.1.42:4177" to "http://192.168.1.42:4177",
            "http://172.16.0.10:4177" to "http://172.16.0.10:4177",
            "http://172.31.255.254:80" to "http://172.31.255.254",
            "http://100.64.0.1:4177" to "http://100.64.0.1:4177",
            "http://100.127.255.254:4177" to "http://100.127.255.254:4177",
        )
        for ((input, expected) in allowed) {
            val result = ServerUrlValidator.validate(input)
            assertTrue("Expected valid for $input, got $result", result is ServerUrlResult.Valid)
            assertEquals(expected, (result as ServerUrlResult.Valid).normalizedUrl)
        }
    }

    @Test
    fun rejectsPublicCleartextHttpUrls() {
        val blocked = listOf(
            "http://example.com",
            "http://example.ts.net:7443",
            "http://8.8.8.8:4177",
            "http://172.15.0.1:4177",
            "http://172.32.0.1:4177",
            "http://100.63.255.255:4177",
            "http://100.128.0.1:4177",
            "http://192.169.0.1:4177",
        )
        for (input in blocked) {
            val result = ServerUrlValidator.validate(input)
            assertTrue("Expected invalid for $input", result is ServerUrlResult.Invalid)
            assertEquals(ValidationError.CLEARTEXT_PUBLIC_HOST, (result as ServerUrlResult.Invalid).error)
        }
    }

    @Test
    fun rejectsDangerousSchemes() {
        val dangerous = listOf(
            "javascript:alert(1)",
            "file:///etc/passwd",
            "content://com.example.provider/secret",
            "data:text/html,<script>alert(1)</script>",
            "ftp://example.com",
        )
        for (input in dangerous) {
            val result = ServerUrlValidator.validate(input)
            assertTrue("Expected invalid for $input", result is ServerUrlResult.Invalid)
            assertEquals(ValidationError.UNSUPPORTED_SCHEME, (result as ServerUrlResult.Invalid).error)
        }
    }

    @Test
    fun rejectsUserinfoWhitespaceControlCharsAndMalformedUrls() {
        val userinfo = ServerUrlValidator.validate("https://user:pass@example.com")
        assertTrue(userinfo is ServerUrlResult.Invalid)
        assertEquals(ValidationError.USERINFO_FORBIDDEN, (userinfo as ServerUrlResult.Invalid).error)

        val userOnly = ServerUrlValidator.validate("https://admin@example.com:7443")
        assertTrue(userOnly is ServerUrlResult.Invalid)
        assertEquals(ValidationError.USERINFO_FORBIDDEN, (userOnly as ServerUrlResult.Invalid).error)

        val whitespace = listOf(
            "https://example.com /path",
            " https://example.com",
            "https://example.com\n",
            "https://example.com\u0000",
        )
        for (input in whitespace) {
            val result = ServerUrlValidator.validate(input)
            assertTrue("Expected invalid for $input", result is ServerUrlResult.Invalid)
            assertEquals(ValidationError.CONTROL_OR_WHITESPACE, (result as ServerUrlResult.Invalid).error)
        }

        val malformed = listOf(
            "",
            "example.com",
            "https://",
            "https://example.com:0",
            "https://example.com:70000",
            "https://example.com?token=1",
            "https://example.com#frag",
            "http://127.0.0.1\\@evil.com",
            "http://012.0.0.1:4177",
            "http://2130706433:4177",
        )
        for (input in malformed) {
            val result = ServerUrlValidator.validate(input)
            assertTrue("Expected invalid for '$input'", result is ServerUrlResult.Invalid)
        }
    }
}
