package com.localshare.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.view.KeyEvent
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import org.json.JSONObject
import java.io.File
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity() {

    companion object {
        private const val CLOUD_URL = "https://local-share-ten.vercel.app"
        private const val PREFS_NAME = "localshare_prefs"
        private const val KEY_SERVER_URL = "server_url"
    }

    private lateinit var webView: WebView
    private lateinit var serverStatusText: TextView
    private lateinit var switchServerBtn: Button
    private lateinit var audioBridge: AndroidAudioBridge
    private lateinit var lanDiscovery: LanDiscoveryHelper

    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var hardwarePttEnabled = false
    private var hardwarePttPressed = false
    private val pendingDownloads = ConcurrentHashMap<Long, Pair<String, String>>()

    private val downloadCompleteReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val id = intent?.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L) ?: -1L
            if (id <= 0L) return
            val info = pendingDownloads.remove(id) ?: return
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val uri = dm.getUriForDownloadedFile(id) ?: FileSaveUtils.findUriByFileName(this@MainActivity, info.first)
            if (uri != null) {
                audioBridge.registerExternalDownload(info.first, uri, info.second)
                val nameJson = JSONObject.quote(info.first)
                val uriJson = JSONObject.quote(uri.toString())
                val mimeJson = JSONObject.quote(info.second)
                webView.post {
                    webView.evaluateJavascript(
                        "window.__onAndroidDownloadSaved && window.__onAndroidDownloadSaved($nameJson, $uriJson, $mimeJson);",
                        null
                    )
                }
            }
        }
    }

    private val micPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            Toast.makeText(
                this,
                if (granted) "Microphone ready for Walkie-Talkie" else "Microphone permission denied",
                Toast.LENGTH_SHORT
            ).show()
        }

    private val filePickerLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val cb = fileChooserCallback
            fileChooserCallback = null
            if (cb == null) return@registerForActivityResult

            val data = result.data
            if (result.resultCode != RESULT_OK || data == null) {
                cb.onReceiveValue(null)
                return@registerForActivityResult
            }

            val uris = mutableListOf<Uri>()
            val clipData = data.clipData
            if (clipData != null) {
                for (i in 0 until clipData.itemCount) {
                    clipData.getItemAt(i).uri?.let { uris.add(it) }
                }
            } else {
                data.data?.let { uris.add(it) }
            }
            cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
        }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webView)
        serverStatusText = findViewById(R.id.serverStatusText)
        switchServerBtn = findViewById(R.id.switchServerBtn)

        val settings = webView.settings
        settings.javaScriptEnabled = true
        settings.domStorageEnabled = true
        settings.mediaPlaybackRequiresUserGesture = false
        settings.allowFileAccess = true
        settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW

        CookieManager.getInstance().setAcceptCookie(true)
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true)

        audioBridge = AndroidAudioBridge(
            context = this,
            webView = webView,
            onRequestMicPermission = { micPermissionLauncher.launch(Manifest.permission.RECORD_AUDIO) },
            onToggleHardwarePtt = { enabled -> hardwarePttEnabled = enabled },
            onOpenServerSwitcher = { showServerSwitcherDialog() }
        )
        webView.addJavascriptInterface(audioBridge, "LocalShareAndroid")

        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                updateHeaderForUrl(url ?: CLOUD_URL)
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                runOnUiThread { request.grant(request.resources) }
            }

            override fun onShowFileChooser(
                webView: WebView?,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: FileChooserParams
            ): Boolean {
                fileChooserCallback?.onReceiveValue(null)
                fileChooserCallback = filePathCallback

                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                filePickerLauncher.launch(Intent.createChooser(intent, "Select files to share"))
                return true
            }
        }

        webView.setDownloadListener { url, userAgent, contentDisposition, mimeType, _ ->
            if (url.startsWith("blob:") || url.startsWith("data:")) return@setDownloadListener
            val rawName = URLUtil.guessFileName(url, contentDisposition, mimeType)
            val uniqueName = FileSaveUtils.resolveUniqueFileName(this, rawName)
            val resolvedMime = FileSaveUtils.guessMimeType(uniqueName, mimeType)
            val request = DownloadManager.Request(Uri.parse(url)).apply {
                setMimeType(resolvedMime)
                addRequestHeader("User-Agent", userAgent)
                setTitle(uniqueName)
                setDescription("Downloading via LocalShare")
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, "LocalShare/$uniqueName")
                } else {
                    val dir = File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "LocalShare")
                    dir.mkdirs()
                    setDestinationUri(Uri.fromFile(File(dir, uniqueName)))
                }
            }
            val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val downloadId = dm.enqueue(request)
            pendingDownloads[downloadId] = uniqueName to resolvedMime
            Toast.makeText(this, "Downloading $uniqueName", Toast.LENGTH_SHORT).show()
        }

        ContextCompat.registerReceiver(
            this,
            downloadCompleteReceiver,
            IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE),
            ContextCompat.RECEIVER_EXPORTED
        )

        lanDiscovery = LanDiscoveryHelper(this) { discovered ->
            runOnUiThread {
                if (discovered.isNotEmpty()) {
                    switchServerBtn.text = "Switch (${discovered.size} LAN)"
                } else {
                    switchServerBtn.text = "Switch Server"
                }
            }
        }
        lanDiscovery.start()

        switchServerBtn.setOnClickListener { showServerSwitcherDialog() }

        val savedUrl = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getString(KEY_SERVER_URL, CLOUD_URL) ?: CLOUD_URL
        loadTargetUrl(savedUrl)
    }

    private fun loadTargetUrl(url: String) {
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .edit()
            .putString(KEY_SERVER_URL, url)
            .apply()
        updateHeaderForUrl(url)
        webView.loadUrl(url)
    }

    private fun updateHeaderForUrl(url: String) {
        val label = if (url.contains("vercel.app")) {
            "Cloud P2P · local-share-ten.vercel.app"
        } else {
            "LAN Host · ${Uri.parse(url).host ?: url}"
        }
        serverStatusText.text = label
    }

    private fun showServerSwitcherDialog() {
        val discovered = lanDiscovery.getDiscoveredServers()
        val options = mutableListOf("Cloud P2P (local-share-ten.vercel.app)")
        val urls = mutableListOf(CLOUD_URL)

        for (srv in discovered) {
            options.add("LAN: ${srv.name} (${srv.url})")
            urls.add(srv.url)
        }
        options.add("Enter Custom LAN IP / URL…")

        AlertDialog.Builder(this)
            .setTitle("Select LocalShare Server")
            .setItems(options.toTypedArray()) { _, which ->
                if (which < urls.size) {
                    loadTargetUrl(urls[which])
                } else {
                    promptCustomUrl()
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    private fun promptCustomUrl() {
        val input = EditText(this).apply {
            hint = "http://192.168.1.6:3000"
        }
        AlertDialog.Builder(this)
            .setTitle("Custom LAN Server URL")
            .setView(input)
            .setPositiveButton("Connect") { _, _ ->
                var raw = input.text.toString().trim()
                if (raw.isNotEmpty()) {
                    if (!raw.startsWith("http://") && !raw.startsWith("https://")) {
                        raw = "http://$raw"
                    }
                    loadTargetUrl(raw)
                }
            }
            .setNegativeButton("Cancel", null)
            .show()
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        if (hardwarePttEnabled && keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (!hardwarePttPressed) {
                hardwarePttPressed = true
                webView.evaluateJavascript(
                    "window.__onHardwarePtt && window.__onHardwarePtt(true);",
                    null
                )
            }
            return true
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && webView.canGoBack()) {
            webView.goBack()
            return true
        }
        return super.onKeyDown(keyCode, event)
    }

    override fun onKeyUp(keyCode: Int, event: KeyEvent?): Boolean {
        if (hardwarePttEnabled && keyCode == KeyEvent.KEYCODE_VOLUME_DOWN) {
            if (hardwarePttPressed) {
                hardwarePttPressed = false
                webView.evaluateJavascript(
                    "window.__onHardwarePtt && window.__onHardwarePtt(false);",
                    null
                )
            }
            return true
        }
        return super.onKeyUp(keyCode, event)
    }

    override fun onDestroy() {
        try {
            unregisterReceiver(downloadCompleteReceiver)
        } catch (_: Exception) {
        }
        audioBridge.stopMicCapture()
        lanDiscovery.stop()
        super.onDestroy()
    }
}
