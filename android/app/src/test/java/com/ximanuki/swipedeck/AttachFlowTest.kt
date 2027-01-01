package com.ximanuki.swipedeck

import android.Manifest
import android.app.Activity
import android.app.Application
import android.content.ClipData
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.os.Looper
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.Settings
import android.view.MotionEvent
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.activity.ComponentDialog
import androidx.compose.ui.test.assertCountEquals
import androidx.compose.ui.test.assertHeightIsAtLeast
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.v2.createEmptyComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import com.ximanuki.swipedeck.ui.AttachSheetState
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowActivity
import org.robolectric.shadows.ShadowAlertDialog
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowToast
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.TimeUnit

/**
 * From the page's "attach" button to the files it gets back. Whatever happens in between, the page must be
 * answered exactly once: a request left open makes every later tap on "attach" do nothing.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w412dp-h915dp-port-420dpi")
class AttachFlowTest {

    @get:Rule
    val compose = createEmptyComposeRule()

    private val url = "http://127.0.0.1:4321"
    private val app: Application = ApplicationProvider.getApplicationContext()
    private val captures = File(app.cacheDir, "camera_captures")
    private val processed = File(app.cacheDir, "attach_processed")
    private val chatAccept = Regex("id=\"agentAttachInput\"[^>]*accept=\"([^\"]+)\"")
        .find(File("../../public/index.html").readText())!!.groupValues[1]

    private lateinit var picker: AttachTestProvider
    private lateinit var controller: ActivityController<MainActivity>
    private val screen get() = controller.get()

    /** One entry per answer to the page; null is "nothing was picked". */
    private val answers = mutableListOf<List<Uri>?>()

    @Before
    fun setUp() {
        ServerConfigStore(app).apply {
            saveUrl(url)
            saveLanguage("ja")
        }
        picker = AttachTestProvider.install()
        ShadowToast.reset()
        installCameraApp()
    }

    private fun installCameraApp() {
        shadowOf(app.packageManager).apply {
            setSystemFeature(PackageManager.FEATURE_CAMERA_ANY, true)
            val camera = ComponentName("com.example.camera", "com.example.camera.Capture")
            addActivityIfNotPresent(camera)
            addIntentFilterForActivity(
                camera,
                IntentFilter(MediaStore.ACTION_IMAGE_CAPTURE).apply { addCategory(Intent.CATEGORY_DEFAULT) },
            )
        }
    }

    private fun start() {
        controller = Robolectric.buildActivity(MainActivity::class.java).setup()
        settle()
    }

    private fun settle() {
        shadowOf(Looper.getMainLooper()).idle()
        compose.waitForIdle()
    }

    private inline fun <reified T> field(name: String): T? =
        MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }.get(screen) as T?

    private val webView get() = field<WebView>("webView")!!

    private fun state(): AttachSheetState = MainActivity::class.java.getDeclaredMethod("getAttachState")
        .apply { isAccessible = true }.invoke(screen) as AttachSheetState

    /** The page's own request, as Chromium makes it. */
    private fun tapAttach(accept: String = chatAccept, multiple: Boolean = true): Boolean {
        val params = object : WebChromeClient.FileChooserParams() {
            override fun getMode() = if (multiple) MODE_OPEN_MULTIPLE else MODE_OPEN
            override fun getAcceptTypes() = accept.split(",").toTypedArray()
            override fun isCaptureEnabled() = false
            override fun getTitle(): CharSequence? = null
            override fun getFilenameHint(): String? = null
            override fun createIntent() = Intent()
        }
        val callback = ValueCallback<Array<Uri>> { answers += it?.toList() }
        return webView.webChromeClient!!.onShowFileChooser(webView, callback, params).also { settle() }
    }

    private fun pick(tag: String) {
        compose.onNodeWithTag(tag).performClick()
        settle()
    }

    private fun launched(): ShadowActivity.IntentForResult = shadowOf(screen).nextStartedActivityForResult

    private fun answer(launched: ShadowActivity.IntentForResult, uris: List<Uri>) {
        val data = Intent().apply {
            clipData = ClipData.newRawUri("", uris.first()).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
        }
        screen.activityResultRegistry.dispatchResult(launched.requestCode, Activity.RESULT_OK, data)
    }

    /** The conversion runs on a thread of its own. */
    private fun awaitAnswer(count: Int = 1) = await { answers.size >= count }

    private fun await(done: () -> Boolean) {
        val deadline = System.nanoTime() + 20_000_000_000
        while (!done()) {
            assertTrue("took too long", System.nanoTime() < deadline)
            Thread.sleep(5)
            settle()
        }
    }

    private fun toasts(): List<String> = shadowOf(app).shownToasts.map { ShadowToast.getTextOfLatestToast() }

    private fun image(format: Bitmap.CompressFormat = Bitmap.CompressFormat.JPEG): ByteArray {
        val bitmap = Bitmap.createBitmap(64, 48, Bitmap.Config.ARGB_8888)
        return ByteArrayOutputStream().also { bitmap.compress(format, 90, it) }.toByteArray()
    }

    private fun photo(name: String = "a.jpg") = picker.add(name, "image/jpeg", image())
    private fun heic(name: String = "a.heic") = picker.add(name, "image/heic", image())

    /** The proof that nothing is wedged: the next tap opens the sheet again. */
    private fun assertNextTapWorks() {
        val before = answers.size
        assertTrue(tapAttach())
        compose.onNodeWithTag("attach-sheet").assertIsDisplayed()
        assertEquals("the new request waits for its own answer", before, answers.size)
    }

    // --- the sheet ---

    @Test
    fun theChatInputOpensASheetWithFourSources() {
        start()
        assertTrue(tapAttach())
        for (label in listOf("カメラ", "写真", "動画", "ファイル")) compose.onNodeWithText(label).assertIsDisplayed()
        for (tag in listOf("attach-camera", "attach-photos", "attach-videos", "attach-files")) {
            compose.onNodeWithTag(tag).assertHeightIsAtLeast(48.dp)
        }
        assertNull("no other app is opened yet", shadowOf(screen).nextStartedActivityForResult)
        assertTrue(answers.isEmpty())
    }

    @Test
    fun theSheetSpeaksTheLanguageOfThePage() {
        start()
        tapAttach()
        val page = shadowOf(webView)
        assertEquals("document.documentElement.lang", page.lastEvaluatedJavascript)
        page.lastEvaluatedJavascriptCallback.onReceiveValue("\"en\"")
        settle()
        for (label in listOf("Camera", "Photos", "Videos", "Files")) compose.onNodeWithText(label).assertIsDisplayed()
    }

    @Test
    fun theLanguageIsKnownOnceThePageHasLoaded() {
        start()
        webView.webViewClient.onPageFinished(webView, webView.url)
        val page = shadowOf(webView)
        page.lastEvaluatedJavascriptCallback.onReceiveValue(
            JSONObject.quote("""{"isDark":true,"themeColor":null,"language":"en"}"""),
        )
        tapAttach()
        compose.onNodeWithText("Camera").assertIsDisplayed()
    }

    @Test
    fun goingBackFromTheSheetAnswersThePage() {
        start()
        tapAttach()
        val dialog = ShadowDialog.getLatestDialog()
        (dialog as ComponentDialog).onBackPressedDispatcher.onBackPressed()
        await { answers.isNotEmpty() }
        assertEquals(listOf<List<Uri>?>(null), answers)
        compose.onAllNodesWithTag("attach-sheet").assertCountEquals(0)
        assertNextTapWorks()
    }

    @Test
    fun withoutACameraTheRowIsLeftOut() {
        shadowOf(app.packageManager).setSystemFeature(PackageManager.FEATURE_CAMERA_ANY, false)
        start()
        tapAttach()
        compose.onAllNodesWithTag("attach-camera").assertCountEquals(0)
        for (tag in listOf("attach-photos", "attach-videos", "attach-files")) compose.onNodeWithTag(tag).assertIsDisplayed()
    }

    @Test
    fun withoutACameraAppTheRowIsLeftOut() {
        shadowOf(app.packageManager).removeActivity(ComponentName("com.example.camera", "com.example.camera.Capture"))
        start()
        tapAttach()
        compose.onAllNodesWithTag("attach-camera").assertCountEquals(0)
    }

    @Test
    fun aSingleImageInputStillOpensTheFilesAppAtOnce() {
        start()
        assertTrue(tapAttach("image/png,image/jpeg,image/webp,image/avif", multiple = false))
        compose.onAllNodesWithTag("attach-sheet").assertCountEquals(0)
        val opened = launched()
        assertEquals(Intent.ACTION_OPEN_DOCUMENT, opened.intent.action)
        val picked = photo()
        answer(opened, listOf(picked))
        assertEquals("answered at once", listOf<List<Uri>?>(listOf(picked)), answers)
    }

    @Test
    fun closingTheDeckUnderTheSheetAnswersThePage() {
        start()
        tapAttach()
        controller.pause().stop().destroy()
        assertEquals(listOf<List<Uri>?>(null), answers)
    }

    // --- camera ---

    @Test
    fun aGrantedCameraTakesAPhoto() {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        start()
        tapAttach()
        pick("attach-camera")
        val opened = launched()
        assertEquals(MediaStore.ACTION_IMAGE_CAPTURE, opened.intent.action)
        val target = @Suppress("DEPRECATION") opened.intent.getParcelableExtra<Uri>(MediaStore.EXTRA_OUTPUT)!!
        assertEquals("content", target.scheme)
        assertEquals("/camera_captures", target.path!!.substringBeforeLast('/'))
        File(captures, target.lastPathSegment!!).writeBytes(image())

        screen.activityResultRegistry.dispatchResult(opened.requestCode, Activity.RESULT_OK, null)
        awaitAnswer()
        assertEquals(listOf<List<Uri>?>(listOf(target)), answers)
        assertEquals("the page still has to read it", 1, captures.list()!!.size)
        assertTrue(toasts().isEmpty())
    }

    @Test
    fun leavingTheCameraDeletesItsFileAndAnswersThePage() {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        start()
        tapAttach()
        pick("attach-camera")
        val opened = launched()
        captures.mkdirs()
        val name = (@Suppress("DEPRECATION") opened.intent.getParcelableExtra<Uri>(MediaStore.EXTRA_OUTPUT))!!.lastPathSegment!!
        File(captures, name).writeText("half a photo")
        screen.activityResultRegistry.dispatchResult(opened.requestCode, Activity.RESULT_CANCELED, null)
        settle()
        assertEquals(listOf<List<Uri>?>(null), answers)
        assertTrue(captures.list()!!.isEmpty())
        assertTrue(toasts().isEmpty())
        assertNextTapWorks()
    }

    private fun refuseCamera() {
        start()
        tapAttach()
        pick("attach-camera")
        val asked = launched()
        assertEquals("android.content.pm.action.REQUEST_PERMISSIONS", asked.intent.action)
        assertTrue("closing the sheet is not giving up", answers.isEmpty())
        screen.activityResultRegistry.dispatchResult(
            asked.requestCode,
            Activity.RESULT_OK,
            Intent().putExtra("androidx.activity.result.contract.extra.PERMISSIONS", arrayOf(Manifest.permission.CAMERA))
                .putExtra("androidx.activity.result.contract.extra.PERMISSION_GRANT_RESULTS", intArrayOf(PackageManager.PERMISSION_DENIED)),
        )
        settle()
        compose.onNodeWithText("カメラが許可されていません").assertIsDisplayed()
    }

    @Test
    fun allowingTheCameraWhenAskedOpensIt() {
        start()
        tapAttach()
        pick("attach-camera")
        val asked = launched()
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        screen.activityResultRegistry.dispatchResult(
            asked.requestCode,
            Activity.RESULT_OK,
            Intent().putExtra("androidx.activity.result.contract.extra.PERMISSIONS", arrayOf(Manifest.permission.CAMERA))
                .putExtra("androidx.activity.result.contract.extra.PERMISSION_GRANT_RESULTS", intArrayOf(PackageManager.PERMISSION_GRANTED)),
        )
        settle()
        assertEquals(MediaStore.ACTION_IMAGE_CAPTURE, launched().intent.action)
    }

    @Test
    fun aRefusedCameraOffersTheAppSettings() {
        refuseCamera()
        compose.onNodeWithText("設定を開く").performClick()
        settle()
        val settings = shadowOf(screen).nextStartedActivity
        assertEquals(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, settings.action)
        assertEquals("package:${app.packageName}", settings.dataString)
        assertEquals(listOf<List<Uri>?>(null), answers)
        assertNextTapWorks()
    }

    @Test
    fun aRefusedCameraCanBeClosed() {
        refuseCamera()
        compose.onNodeWithText("閉じる").performClick()
        settle()
        assertEquals(listOf<List<Uri>?>(null), answers)
        assertNextTapWorks()
    }

    // --- photos, videos, files ---

    @Test
    fun photosOpensThePhotoPickerForImagesOnly() {
        start()
        tapAttach()
        pick("attach-photos")
        val opened = launched()
        assertEquals(MediaStore.ACTION_PICK_IMAGES, opened.intent.action)
        assertEquals("image/*", opened.intent.type)
        assertEquals(6, opened.intent.getIntExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, 0))
        val picked = listOf(photo("a.jpg"), photo("b.jpg"))
        answer(opened, picked)
        awaitAnswer()
        assertEquals(listOf<List<Uri>?>(picked), answers)
        assertEquals(AttachSheetState.Hidden, state())
    }

    @Test
    fun aHeicPhotoReachesThePageAsJpg() {
        start()
        tapAttach()
        pick("attach-photos")
        answer(launched(), listOf(heic("IMG_0001.HEIC")))
        awaitAnswer()
        val given = answers.single()!!.single()
        assertEquals("${app.packageName}.fileprovider", given.authority)
        assertTrue(given.lastPathSegment!!, given.lastPathSegment!!.matches(Regex("IMG_0001_[0-9a-f]{8}\\.jpg")))
    }

    @Test
    fun aPhotoThatCannotBeUsedIsNamedAndTheOthersGoThrough() {
        start()
        tapAttach()
        pick("attach-photos")
        val good = photo()
        answer(launched(), listOf(picker.add("icon.svg", "image/svg+xml", "<svg/>".toByteArray()), good))
        awaitAnswer()
        assertEquals(listOf<List<Uri>?>(listOf(good)), answers)
        assertEquals(listOf("対応していない、または読み込めないファイルは添付できません。"), toasts())
    }

    @Test
    fun videosOpensThePhotoPickerForVideosOnly() {
        start()
        tapAttach()
        pick("attach-videos")
        val opened = launched()
        assertEquals(MediaStore.ACTION_PICK_IMAGES, opened.intent.action)
        assertEquals("video/*", opened.intent.type)
        val picked = picker.add("a.mp4", "video/mp4", size = 50L * 1024 * 1024)
        answer(opened, listOf(picked))
        awaitAnswer()
        assertEquals(listOf<List<Uri>?>(listOf(picked)), answers)
    }

    @Test
    fun aVideoOverFiftyMegabytesIsExplainedAndThePageIsAnswered() {
        start()
        tapAttach()
        pick("attach-videos")
        answer(launched(), listOf(picker.add("a.mp4", "video/mp4", size = 50L * 1024 * 1024 + 1)))
        awaitAnswer()
        assertEquals(listOf<List<Uri>?>(null), answers)
        assertEquals(listOf("50 MB を超える動画は添付できません。"), toasts())
        assertNextTapWorks()
    }

    @Test
    fun aVideoFormatThePageDoesNotTakeIsExplained() {
        start()
        tapAttach()
        pick("attach-videos")
        answer(launched(), listOf(picker.add("a.3gp", "video/3gpp")))
        awaitAnswer()
        assertEquals(listOf<List<Uri>?>(null), answers)
        assertEquals(listOf("この形式の動画は添付できません（MP4・MOV・WebM に対応）。"), toasts())
    }

    @Test
    fun filesOpensTheFilesApp() {
        start()
        tapAttach()
        pick("attach-files")
        val opened = launched()
        assertEquals(Intent.ACTION_OPEN_DOCUMENT, opened.intent.action)
        assertTrue(opened.intent.getBooleanExtra(Intent.EXTRA_ALLOW_MULTIPLE, false))
        val picked = picker.add("a.pdf", "application/pdf")
        answer(opened, listOf(picked))
        awaitAnswer()
        assertEquals(listOf<List<Uri>?>(listOf(picked)), answers)
    }

    @Test
    fun aPhotoOverFifteenMegabytesFromTheFilesAppIsMadeSmaller() {
        start()
        tapAttach()
        pick("attach-files")
        answer(launched(), listOf(picker.add("big.jpg", "image/jpeg", image(), size = 15L * 1024 * 1024 + 1)))
        awaitAnswer()
        assertTrue(answers.single()!!.single().lastPathSegment!!.matches(Regex("big_[0-9a-f]{8}\\.jpg")))
    }

    private fun pickEight(tag: String, make: (Int) -> Uri) {
        start()
        tapAttach()
        pick(tag)
        val picked = List(8, make)
        answer(launched(), picked)
        awaitAnswer()
        assertEquals(listOf<List<Uri>?>(picked.take(6)), answers)
        assertEquals(listOf("6 件まで添付しました（7 件目以降は外しました）"), toasts())
    }

    @Test
    fun eightFilesBecomeSixAndTheUserIsTold() = pickEight("attach-files") { picker.add("$it.pdf", "application/pdf") }

    @Test
    fun eightPhotosBecomeSixAndTheUserIsTold() = pickEight("attach-photos") { photo("$it.jpg") }

    @Test
    fun eightVideosBecomeSixAndTheUserIsTold() = pickEight("attach-videos") { picker.add("$it.mp4", "video/mp4") }

    @Test
    fun choosingNothingInThePickerAnswersThePage() {
        start()
        tapAttach()
        pick("attach-photos")
        screen.activityResultRegistry.dispatchResult(launched().requestCode, Activity.RESULT_CANCELED, null)
        settle()
        assertEquals(listOf<List<Uri>?>(null), answers)
        assertTrue(toasts().isEmpty())
        assertNextTapWorks()
    }

    // --- while files are being prepared ---

    /** True when a tap in the middle of the screen gets to the page. */
    private fun tapReachesThePage(): Boolean {
        var reached = false
        webView.setOnTouchListener { _, _ -> true.also { reached = true } }
        val root = screen.window.decorView
        // The test WebView takes no size from its parent.
        webView.right = root.width
        webView.bottom = root.height
        val at = SystemClock.uptimeMillis()
        for (action in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) {
            val event = MotionEvent.obtain(at, at, action, root.width / 2f, root.height / 2f, 0)
            root.dispatchTouchEvent(event)
            event.recycle()
        }
        return reached
    }

    private var pickedAt = 0L
    private fun elapsed() = SystemClock.uptimeMillis() - pickedAt

    /** Picks a HEIC whose bytes do not arrive until the returned latch is opened. */
    private fun startSlowConversion(): CountDownLatch {
        start()
        assertTrue("a tap normally gets to the page", tapReachesThePage())
        tapAttach()
        pick("attach-photos")
        val gate = CountDownLatch(1).also { picker.gate = it }
        pickedAt = SystemClock.uptimeMillis()
        answer(launched(), listOf(heic()))
        settle()
        return gate
    }

    private fun pass(ms: Long) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
        compose.waitForIdle()
    }

    @Test
    fun noTapReachesThePageFromTheFirstMomentAndTheDialogComesAt300Ms() {
        val gate = startSlowConversion()
        compose.onNodeWithTag("attach-touch-blocker").assertExists()
        assertFalse("as soon as the first frame", tapReachesThePage())
        assertTrue("first frame at ${elapsed()} ms", elapsed() < 100)
        compose.onAllNodesWithTag("attach-processing").assertCountEquals(0)

        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(299 - elapsed()))
        assertEquals(AttachSheetState.Processing::class, state()::class)
        assertFalse("no dialog yet at 299 ms", (state() as AttachSheetState.Processing).dialogVisible)
        assertFalse("still blocked at 299 ms", tapReachesThePage())

        pass(1)
        compose.onNodeWithTag("attach-processing").assertIsDisplayed()
        compose.onNodeWithText("キャンセル").assertIsDisplayed()
        assertTrue(answers.isEmpty())

        gate.countDown()
        await { answers.isNotEmpty() || processed.list().orEmpty().any { it.endsWith(".jpg") } }
        pass(500)
        awaitAnswer()
        assertEquals(1, answers.single()!!.size)
        assertTrue("the page can be used again", tapReachesThePage())
    }

    @Test
    fun onceShownTheDialogStaysHalfASecond() {
        val gate = startSlowConversion()
        pass(300)
        gate.countDown()
        await { processed.list().orEmpty().any { it.endsWith(".jpg") } }
        repeat(20) { // give the finished job time to get back to the main thread
            Thread.sleep(5)
            settle()
        }
        assertTrue("finished, but still shown", answers.isEmpty())
        compose.onNodeWithTag("attach-processing").assertIsDisplayed()
        pass(500)
        assertEquals(1, answers.single()!!.size)
        compose.onAllNodesWithTag("attach-processing").assertCountEquals(0)
    }

    private fun assertNothingIsLeftAfterCancelling(gate: CountDownLatch) {
        assertEquals("answered at once", listOf<List<Uri>?>(null), answers)
        assertEquals(AttachSheetState.Hidden, state())
        gate.countDown()
        val worker = field<ExecutorService>("ioExecutor")!!
        worker.submit {}.get()
        settle()
        assertEquals("the finished job does not answer again", 1, answers.size)
        assertTrue(processed.list().orEmpty().isEmpty())
        assertTrue(captures.list().orEmpty().isEmpty())
        assertTrue(toasts().isEmpty())
        picker.gate = null
        assertNextTapWorks()
    }

    @Test
    fun cancellingStopsTheWorkDeletesItsFilesAndAnswersThePage() {
        val gate = startSlowConversion()
        pass(300)
        compose.onNodeWithText("キャンセル").performClick()
        settle()
        assertNothingIsLeftAfterCancelling(gate)
    }

    @Test
    fun goingBackBeforeTheDialogCancelsToo() {
        val gate = startSlowConversion()
        screen.onBackPressedDispatcher.onBackPressed()
        settle()
        assertNothingIsLeftAfterCancelling(gate)
    }

    @Test
    fun leavingTheDeckWhileFilesArePreparedAsksFirst() {
        val gate = startSlowConversion()
        controller.newIntent(Intent(MainActivity.ACTION_OPEN_SETUP))
        // The page itself has nothing unsaved; only the app knows about the files.
        shadowOf(webView).lastEvaluatedJavascriptCallback.onReceiveValue("false")
        settle()
        val question = shadowOf(ShadowAlertDialog.getLatestAlertDialog())
        assertEquals("入力を破棄しますか？", question.title)
        assertTrue(answers.isEmpty())
        gate.countDown()
    }

    @Test
    fun cancellingAfterAPhotoWasTakenDeletesThePhoto() {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        start()
        tapAttach()
        pick("attach-camera")
        val opened = launched()
        val target = (@Suppress("DEPRECATION") opened.intent.getParcelableExtra<Uri>(MediaStore.EXTRA_OUTPUT))!!
        File(captures, target.lastPathSegment!!).writeBytes(image())
        // Keep the worker busy, so that the photo is still waiting when it is cancelled.
        val gate = CountDownLatch(1)
        field<ExecutorService>("ioExecutor")!!.execute { gate.await() }
        screen.activityResultRegistry.dispatchResult(opened.requestCode, Activity.RESULT_OK, null)
        pass(300)
        compose.onNodeWithText("キャンセル").performClick()
        settle()
        assertNothingIsLeftAfterCancelling(gate)
    }

    @Test
    fun closingTheDeckWhileConvertingLeavesNoFile() {
        val gate = startSlowConversion()
        val worker = field<ExecutorService>("ioExecutor")!!
        controller.pause().stop().destroy()
        assertEquals(listOf<List<Uri>?>(null), answers)
        gate.countDown()
        assertTrue(worker.awaitTermination(20, TimeUnit.SECONDS))
        shadowOf(Looper.getMainLooper()).idle()
        assertEquals(1, answers.size)
        assertTrue(processed.list().orEmpty().isEmpty())
    }

    // --- the system closes the screen while another app covers it ---

    private fun answerAfterARestart(tag: String, resultCode: Int, data: Intent? = null) {
        shadowOf(app).grantPermissions(Manifest.permission.CAMERA)
        start()
        tapAttach()
        pick(tag)
        val opened = launched()
        val saved = Bundle()
        controller.pause().stop().saveInstanceState(saved).destroy()
        if (tag == "attach-camera") {
            // The camera app writes its photo after the old screen is gone.
            val target = (@Suppress("DEPRECATION") opened.intent.getParcelableExtra<Uri>(MediaStore.EXTRA_OUTPUT))!!
            captures.mkdirs()
            File(captures, target.lastPathSegment!!).writeBytes(image())
        }
        controller = Robolectric.buildActivity(MainActivity::class.java).create(saved).start().restoreInstanceState(saved)
        screen.activityResultRegistry.dispatchResult(opened.requestCode, resultCode, data)
        controller.resume().visible()
        settle()
        assertEquals("the old page was answered when it closed", listOf<List<Uri>?>(null), answers)
    }

    @Test
    fun aPhotoTakenForAScreenThatIsGoneIsDeletedAndTheUserIsAskedToRetry() {
        answerAfterARestart("attach-camera", Activity.RESULT_OK)
        assertTrue(captures.list()!!.isEmpty())
        assertEquals(listOf("添付できませんでした。もう一度お試しください。"), toasts())
        assertNextTapWorks()
    }

    @Test
    fun cancellingTheCameraForAScreenThatIsGoneIsSilent() {
        answerAfterARestart("attach-camera", Activity.RESULT_CANCELED)
        assertTrue(captures.list()!!.isEmpty())
        assertTrue(toasts().isEmpty())
    }

    @Test
    fun aPhotoPickedForAScreenThatIsGoneAsksTheUserToRetry() {
        answerAfterARestart("attach-photos", Activity.RESULT_OK, Intent().setData(Uri.parse("content://com.example/1")))
        assertEquals(listOf("添付できませんでした。もう一度お試しください。"), toasts())
    }

    @Test
    fun cancellingThePickerForAScreenThatIsGoneIsSilent() {
        answerAfterARestart("attach-files", Activity.RESULT_CANCELED)
        assertTrue(toasts().isEmpty())
    }

    @Test
    fun aColdStartRemovesWhatAnEarlierRunLeft() {
        for (dir in listOf(captures, processed)) File(dir.apply { mkdirs() }, "old.jpg").writeText("x")
        start()
        assertNotNull(webView)
        assertTrue(captures.list()!!.isEmpty())
        assertTrue(processed.list()!!.isEmpty())
    }
}
