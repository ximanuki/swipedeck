package com.ximanuki.swipedeck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.lang.reflect.Modifier
import java.util.jar.JarFile
import java.util.regex.Pattern

/**
 * Prevents Android ART ICU regex runtime crashes by verifying zero occurrences of
 * ART-unsupported regex flags across all Kotlin/Java sources in `android/app/src/`
 * as well as all compiled `Pattern` / `Regex` fields in `com.ximanuki.swipedeck`.
 */
class ArtRegexHygieneTest {

    // Constructed dynamically so this guard itself never contains literal banned tokens.
    private val bannedTokens = listOf(
        "UNICODE_" + "CHARACTER_CLASS",
        "CANON_" + "EQ",
    )

    // Matches inline unicode-class flag alone or combined with other inline flags.
    private val embeddedUnicodeFlagRegex = Regex("""\(\?[idmsuxa-zA-Z-]*""" + "U")

    @Test
    fun allSourcesUnderAndroidAppSrcHaveZeroArtIncompatibleRegexFlags() {
        val srcRoot = File("src")
        assertTrue("Expected android/app/src directory at ${srcRoot.absolutePath}", srcRoot.isDirectory)

        val sourceFiles = srcRoot.walkTopDown()
            .filter { it.isFile && (it.extension == "kt" || it.extension == "java") }
            .toList()
        assertTrue("Expected Kotlin source files under src/, found ${sourceFiles.size}", sourceFiles.size >= 8)

        val offenders = sourceFiles.flatMap { file ->
            file.readLines().withIndex().flatMap { (idx, line) ->
                val where = "${file.path}:${idx + 1}"
                bannedTokens.filter { it in line }.map { "$where: $it" } +
                    embeddedUnicodeFlagRegex.findAll(line).map { "$where: ${it.value}" }.toList()
            }
        }
        assertEquals(emptyList<String>(), offenders)
    }

    @Test
    fun allCompiledAppRegexPatternsAreArtCompatible() {
        val prefix = "com/ximanuki/swipedeck/"
        val classNames = mutableSetOf<String>()
        System.getProperty("java.class.path").orEmpty()
            .split(File.pathSeparator)
            .map(::File)
            .forEach { entry ->
                when {
                    entry.isDirectory -> entry.walkTopDown()
                        .filter { it.isFile && it.extension == "class" }
                        .map { it.relativeTo(entry).invariantSeparatorsPath }
                        .filter { it.startsWith(prefix) }
                        .forEach { classNames += it.removeSuffix(".class").replace('/', '.') }
                    entry.isFile && entry.extension == "jar" -> JarFile(entry).use { jar ->
                        jar.entries().asSequence().map { it.name }
                            .filter { it.startsWith(prefix) && it.endsWith(".class") }
                            .forEach { classNames += it.removeSuffix(".class").replace('/', '.') }
                    }
                }
            }

        val prodClasses = classNames.filterNot { it.endsWith("Test") || it.contains("Test$") }
        assertTrue("Expected compiled app classes", prodClasses.isNotEmpty())

        // Mask for ART-unsupported Pattern bitflags: 0x80 | 0x100
        val unsupportedMask = 0x80 or 0x100
        val loader = javaClass.classLoader!!
        val offenders = mutableListOf<String>()
        var checkedPatterns = 0

        for (name in prodClasses.sorted()) {
            val cls = runCatching { Class.forName(name, false, loader) }.getOrNull() ?: continue
            val regexFields = cls.declaredFields.filter {
                Modifier.isStatic(it.modifiers) &&
                    (Pattern::class.java.isAssignableFrom(it.type) || Regex::class.java.isAssignableFrom(it.type))
            }
            if (regexFields.isEmpty()) continue
            Class.forName(name, true, loader)
            for (field in regexFields) {
                field.isAccessible = true
                val value = field.get(null) ?: continue
                val pattern = when (value) {
                    is Pattern -> value
                    is Regex -> value.toPattern()
                    else -> continue
                }
                checkedPatterns++
                if ((pattern.flags() and unsupportedMask) != 0) {
                    offenders += "${cls.simpleName}.${field.name} flags=0x${Integer.toHexString(pattern.flags())}"
                }
                if (embeddedUnicodeFlagRegex.containsMatchIn(pattern.pattern())) {
                    offenders += "${cls.simpleName}.${field.name} embedded flag in /${pattern.pattern()}/"
                }
            }
        }

        assertTrue("Expected at least 2 compiled regex patterns in app classes, found $checkedPatterns", checkedPatterns >= 2)
        assertEquals(emptyList<String>(), offenders)
    }

    @Test
    fun embeddedInlineFlagDetectorCatchesCombinedFlagsWithoutFalsePositives() {
        val u = "U"
        listOf("(?$u)\\w", "(?i$u)x", "(?m$u)^a", "(?$u-i)b").forEach {
            assertTrue(it, embeddedUnicodeFlagRegex.containsMatchIn(it))
        }
        listOf("(?i)x", "(?m)^a", "(?:abc)", "(?<![a])b", "^[A-Za-z0-9-]+$").forEach {
            assertFalse(it, embeddedUnicodeFlagRegex.containsMatchIn(it))
        }
    }
}
