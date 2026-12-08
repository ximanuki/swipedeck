package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class QrUrlSanitizerTest {

    @Test
    fun acceptsCanonicalOriginsAndNormalizesDefaultPortAndTrailingSlash() {
        val cases = listOf(
            "https://example-node.ts.net:7443" to "https://example-node.ts.net:7443",
            "https://example-node.ts.net:7443/\n" to "https://example-node.ts.net:7443",
            "HTTPS://DECK.EXAMPLE.COM:443/" to "https://deck.example.com",
            "http://192.168.1.42:4177" to "http://192.168.1.42:4177",
            "http://100.64.0.12:4177/" to "http://100.64.0.12:4177",
            "http://localhost:4177" to "http://localhost:4177",
        )
        for ((input, expected) in cases) {
            val result = QrUrlSanitizer.sanitize(input)
            assertTrue("Expected Valid for '$input', got $result", result is QrUrlResult.Valid)
            assertEquals(expected, (result as QrUrlResult.Valid).canonicalOriginUrl)
        }
    }

    @Test
    fun rejectsQueryTokensFragmentsAndPaths() {
        val rejected = listOf(
            "https://example-node.ts.net:7443?token=abc123",
            "https://example-node.ts.net:7443/?token=abc123",
            "https://example-node.ts.net:7443#secret",
            "https://example-node.ts.net:7443/login",
            "https://example-node.ts.net:7443/api/summary",
            "https://example-node.ts.net:7443//",
        )
        for (input in rejected) {
            val result = QrUrlSanitizer.sanitize(input)
            assertTrue("Expected Invalid for '$input', got $result", result is QrUrlResult.Invalid)
        }
    }

    @Test
    fun rejectsUserinfoDangerousSchemesAndCleartextPublicHosts() {
        val rejected = listOf(
            "",
            "   ",
            "https://admin:pass@example-node.ts.net:7443",
            "https://user@example-node.ts.net:7443",
            "javascript:alert(1)",
            "file:///etc/passwd",
            "content://com.example.app/secret",
            "data:text/html,<script>alert(1)</script>",
            "http://example.com:4177",
            "https://example-node.ts.net:7443 /bad",
        )
        for (input in rejected) {
            val result = QrUrlSanitizer.sanitize(input)
            assertTrue("Expected Invalid for '$input', got $result", result is QrUrlResult.Invalid)
        }
    }
}
