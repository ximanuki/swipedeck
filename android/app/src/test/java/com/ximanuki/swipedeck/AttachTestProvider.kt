package com.ximanuki.swipedeck

import android.content.ContentProvider
import android.content.ContentValues
import android.database.Cursor
import android.database.MatrixCursor
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.provider.OpenableColumns
import androidx.core.content.FileProvider
import org.robolectric.Robolectric
import java.io.File
import java.io.FileNotFoundException
import java.util.concurrent.CountDownLatch

/** A picker's side of `content://`: gives each file the name, type and size a test says it has. */
class AttachTestProvider : ContentProvider() {

    class Entry(val name: String?, val mime: String?, val bytes: ByteArray, val size: Long?)

    private val entries = mutableMapOf<String, Entry>()

    /** While set, opening a file waits for it, as a photo that is still in the cloud does. */
    @Volatile
    var gate: CountDownLatch? = null

    fun add(name: String?, mime: String?, bytes: ByteArray = ByteArray(0), size: Long? = bytes.size.toLong()): Uri {
        val id = entries.size.toString()
        entries[id] = Entry(name, mime, bytes, size)
        return Uri.parse("content://$AUTHORITY/$id")
    }

    override fun onCreate() = true
    override fun getType(uri: Uri): String? = entries[uri.lastPathSegment]?.mime

    override fun query(uri: Uri, projection: Array<String>?, sel: String?, args: Array<String>?, sort: String?): Cursor {
        val entry = entries.getValue(uri.lastPathSegment!!)
        return MatrixCursor(arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE)).apply {
            addRow(arrayOf<Any?>(entry.name, entry.size))
        }
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        gate?.await()
        val entry = entries[uri.lastPathSegment] ?: throw FileNotFoundException(uri.toString())
        val file = File.createTempFile("attach", null, context!!.filesDir).apply { writeBytes(entry.bytes) }
        return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
    }

    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<String>?) = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<String>?) = 0

    companion object {
        private const val AUTHORITY = "com.example.picker"

        fun install(): AttachTestProvider {
            // It remembers the cache folder of the first test in the process; each test has its own.
            val roots = FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }.get(null)
            (roots as MutableMap<*, *>).clear()
            return Robolectric.buildContentProvider(AttachTestProvider::class.java).create(AUTHORITY).get()
        }
    }
}
