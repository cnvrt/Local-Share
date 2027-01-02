package com.localshare.app

import android.Manifest
import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.view.KeyEvent
import android.view.View
import android.webkit.CookieManager
import android.webkit.PermissionRequest
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import com.google.android.material.bottomsheet.BottomSheetDialog
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap

class MainActivity : AppCompatActivity() {

    companion object {
        private const val OFFLINE_URL = "file:///android_asset/offline/index.html"
        private const val CLOUD_URL = "https://local-share-ten.vercel.app"
        private const val PREFS_NAME = "localshare_prefs"
        private const val KEY_SERVER_URL = "server_url"
        private const val KEY_DEVICE_ID = "offline_device_id"
    }

    private lateinit var webView: WebView
    private lateinit var audioBridge: AndroidAudioBridge
    private lateinit var lanDiscovery: LanDiscoveryHelper
    private lateinit var udpBeacon: UdpDiscoveryBeacon
    private lateinit var offlineServer: OfflinePeerServer
    private lateinit var offlineWalkie: UdpWalkieEngine
    private lateinit var offlineDeviceId: String
    private var pendingOfflineTarget: Triple<String, Int, String>? = null
    private var pendingWebPermissionRequest: PermissionRequest? = null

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

    private val cameraPermissionLauncher =
        registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            val pending = pendingWebPermissionRequest
            pendingWebPermissionRequest = null
            if (pending != null) {
                runOnUiThread {
                    if (granted) pending.grant(pending.resources) else pending.deny()
                }
            }
            if (!granted) {
                Toast.makeText(this, "Camera permission denied", Toast.LENGTH_SHORT).show()
            }
        }

    private val offlineSendPickerLauncher =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val target = pendingOfflineTarget
            pendingOfflineTarget = null
            val data = result.data
            if (target == null || result.resultCode != RESULT_OK || data == null) return@registerForActivityResult

            val uris = mutableListOf<Uri>()
            val clipData = data.clipData
            if (clipData != null) {
                for (i in 0 until clipData.itemCount) {
                    clipData.getItemAt(i).uri?.let { uris.add(it) }
                }
            } else {
                data.data?.let { uris.add(it) }
            }
            if (uris.isEmpty()) return@registerForActivityResult

            OfflinePeerSender.sendUrisToPeer(
                context = this,
                uris = uris,
                peerIp = target.first,
                peerHttpPort = target.second,
                senderId = offlineDeviceId,
                senderName = udpBeacon.getDeviceName()
            ) { transferId, fileName, sent, total, status, err ->
                val idJson = JSONObject.quote(transferId)
                val nameJson = JSONObject.quote(fileName)
                val stJson = JSONObject.quote(status)
                val errJson = JSONObject.quote(err ?: "")
                webView.post {
                    webView.evaluateJavascript(
                        "window.__onOfflineSendProgress && window.__onOfflineSendProgress($idJson, $nameJson, $sent, $total, $stJson, $errJson);",
                        null
                    )
                }
            }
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

        val rootContainer = findViewById<View>(R.id.rootContainer)
        ViewCompat.setOnApplyWindowInsetsListener(rootContainer) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars())
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        webView = findViewById(R.id.webView)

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
            onRequestCameraPermission = { cameraPermissionLauncher.launch(Manifest.permission.CAMERA) },
            onToggleHardwarePtt = { enabled -> hardwarePttEnabled = enabled },
            onOpenServerSwitcher = { showServerSwitcherDialog() },
            onConnectToUrl = { url -> loadTargetUrl(url) },
            onPickAndSendOffline = { ip, port, peerName ->
                pendingOfflineTarget = Triple(ip, port, peerName)
                val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                    addCategory(Intent.CATEGORY_OPENABLE)
                    type = "*/*"
                    putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                }
                offlineSendPickerLauncher.launch(Intent.createChooser(intent, "Send files to $peerName"))
            }
        )
        webView.addJavascriptInterface(audioBridge, "LocalShareAndroid")

        val prefs = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
        offlineDeviceId = prefs.getString(KEY_DEVICE_ID, null) ?: UUID.randomUUID().toString().also {
            prefs.edit().putString(KEY_DEVICE_ID, it).apply()
        }
        val defaultOfflineName = "${FileSaveUtils.getFriendlyDeviceModel()} - Android Phone"

        udpBeacon = UdpDiscoveryBeacon(
            context = this,
            deviceId = offlineDeviceId,
            deviceName = defaultOfflineName
        ) { _ ->
            val peersJson = JSONObject.quote(udpBeacon.getPeersJson())
            webView.post {
                webView.evaluateJavascript(
                    "window.__onOfflinePeersChanged && window.__onOfflinePeersChanged($peersJson);",
                    null
                )
            }
        }

        offlineServer = OfflinePeerServer(
            context = this,
            deviceId = offlineDeviceId,
            deviceName = defaultOfflineName,
            onFileReceived = { savedName, uri, mimeType, size, senderName ->
                audioBridge.registerExternalDownload(savedName, uri, mimeType)
                val nameJson = JSONObject.quote(savedName)
                val uriJson = JSONObject.quote(uri.toString())
                val mimeJson = JSONObject.quote(mimeType)
                val senderJson = JSONObject.quote(senderName)
                webView.post {
                    Toast.makeText(this, "Received $savedName from $senderName", Toast.LENGTH_SHORT).show()
                    webView.evaluateJavascript(
                        "window.__onOfflineFileReceived && window.__onOfflineFileReceived($nameJson, $uriJson, $mimeJson, $size, $senderJson);",
                        null
                    )
                }
            },
            onChatMessageReceived = { msgId, senderId, senderName, text, createdAt ->
                val idJson = JSONObject.quote(msgId)
                val sidJson = JSONObject.quote(senderId)
                val nameJson = JSONObject.quote(senderName)
                val textJson = JSONObject.quote(text)
                webView.post {
                    Toast.makeText(this, "$senderName: $text", Toast.LENGTH_SHORT).show()
                    webView.evaluateJavascript(
                        "window.__onOfflineChatMessage && window.__onOfflineChatMessage($idJson, $sidJson, $nameJson, $textJson, $createdAt);",
                        null
                    )
                }
            }
        )

        offlineWalkie = UdpWalkieEngine(
            context = this,
            beacon = udpBeacon,
            onSpeakerChanged = { ch, speakerName ->
                val chJson = JSONObject.quote(ch)
                val spJson = if (speakerName != null) JSONObject.quote(speakerName) else "null"
                webView.post {
                    webView.evaluateJavascript(
                        "window.__onOfflineWalkieSpeaker && window.__onOfflineWalkieSpeaker($chJson, $spJson);",
                        null
                    )
                }
            },
            onLevelChanged = { _, _ -> }
        )

        audioBridge.attachOfflineServices(offlineDeviceId, udpBeacon, offlineServer, offlineWalkie)
        udpBeacon.start()
        offlineServer.start()
        offlineWalkie.start()

        webView.webViewClient = object : WebViewClient() {
            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?
            ) {
                super.onReceivedError(view, request, error)
                if (request?.isForMainFrame == true) {
                    val failingUrl = request.url?.toString() ?: ""
                    if (failingUrl.startsWith(CLOUD_URL)) {
                        Toast.makeText(
                            this@MainActivity,
                            "No internet — switched to Offline Direct mode",
                            Toast.LENGTH_SHORT
                        ).show()
                        loadTargetUrl(OFFLINE_URL)
                    }
                }
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onPermissionRequest(request: PermissionRequest) {
                val wantsCamera = request.resources.contains(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
                val hasCam = ContextCompat.checkSelfPermission(
                    this@MainActivity,
                    Manifest.permission.CAMERA
                ) == PackageManager.PERMISSION_GRANTED
                if (wantsCamera && !hasCam) {
                    pendingWebPermissionRequest = request
                    cameraPermissionLauncher.launch(Manifest.permission.CAMERA)
                    return
                }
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

        lanDiscovery = LanDiscoveryHelper(this) { _ -> }
        lanDiscovery.start()

        val savedUrl = prefs.getString(KEY_SERVER_URL, null)
        val initialUrl = savedUrl ?: if (isInternetAvailable()) CLOUD_URL else OFFLINE_URL
        loadTargetUrl(initialUrl)
    }

    private fun isInternetAvailable(): Boolean {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val net = cm.activeNetwork ?: return false
        val caps = cm.getNetworkCapabilities(net) ?: return false
        return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
    }

    private fun loadTargetUrl(url: String) {
        getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .edit()
            .putString(KEY_SERVER_URL, url)
            .apply()
        webView.loadUrl(url)
    }

    private fun showServerSwitcherDialog() {
        val dialog = BottomSheetDialog(this)
        val sheetView = layoutInflater.inflate(R.layout.bottom_sheet_server_switcher, null)
        dialog.setContentView(sheetView)
        dialog.setOnShowListener {
            dialog.findViewById<View>(com.google.android.material.R.id.design_bottom_sheet)
                ?.setBackgroundColor(android.graphics.Color.TRANSPARENT)
        }

        val currentUrl = getSharedPreferences(PREFS_NAME, MODE_PRIVATE)
            .getString(KEY_SERVER_URL, CLOUD_URL) ?: CLOUD_URL
        val online = isInternetAvailable()

        val statusText = sheetView.findViewById<TextView>(R.id.sheetNetStatus)
        statusText.text = if (online) {
            "Internet Connected · Cloud P2P Ready"
        } else {
            "Offline · Use Offline Direct or LAN Host"
        }
        statusText.setTextColor(
            android.graphics.Color.parseColor(if (online) "#34D399" else "#FBBF24")
        )

        sheetView.findViewById<View>(R.id.sheetCloseBtn).setOnClickListener { dialog.dismiss() }

        val cardCloud = sheetView.findViewById<LinearLayout>(R.id.cardCloudServer)
        val badgeCloud = sheetView.findViewById<TextView>(R.id.badgeCloudActive)
        val cardOffline = sheetView.findViewById<LinearLayout>(R.id.cardOfflineDirect)
        val badgeOffline = sheetView.findViewById<TextView>(R.id.badgeOfflineActive)

        if (currentUrl.contains("vercel.app")) {
            cardCloud.setBackgroundResource(R.drawable.bg_server_card_active)
            badgeCloud.visibility = View.VISIBLE
        } else if (currentUrl.startsWith("file:///android_asset/offline")) {
            cardOffline.setBackgroundResource(R.drawable.bg_server_card_active)
            badgeOffline.visibility = View.VISIBLE
        }

        cardCloud.setOnClickListener {
            dialog.dismiss()
            loadTargetUrl(CLOUD_URL)
        }
        cardOffline.setOnClickListener {
            dialog.dismiss()
            loadTargetUrl(OFFLINE_URL)
        }

        val discovered = lanDiscovery.getDiscoveredServers()
        val lanTitle = sheetView.findViewById<TextView>(R.id.lanSectionTitle)
        val lanContainer = sheetView.findViewById<LinearLayout>(R.id.lanServersContainer)
        if (discovered.isNotEmpty()) {
            lanTitle.visibility = View.VISIBLE
            for (srv in discovered) {
                val itemView = LinearLayout(this).apply {
                    orientation = LinearLayout.HORIZONTAL
                    gravity = android.view.Gravity.CENTER_VERTICAL
                    setPadding(36, 32, 36, 32)
                    setBackgroundResource(
                        if (currentUrl.startsWith(srv.url)) R.drawable.bg_server_card_active
                        else R.drawable.bg_server_card
                    )
                    layoutParams = LinearLayout.LayoutParams(
                        LinearLayout.LayoutParams.MATCH_PARENT,
                        LinearLayout.LayoutParams.WRAP_CONTENT
                    ).apply { topMargin = 20 }
                }

                val icon = TextView(this).apply {
                    text = "🖥"
                    textSize = 17f
                    gravity = android.view.Gravity.CENTER
                    setBackgroundResource(R.drawable.bg_icon_violet)
                    layoutParams = LinearLayout.LayoutParams(110, 110)
                }

                val textCol = LinearLayout(this).apply {
                    orientation = LinearLayout.VERTICAL
                    layoutParams = LinearLayout.LayoutParams(
                        0,
                        LinearLayout.LayoutParams.WRAP_CONTENT,
                        1f
                    ).apply { marginStart = 30 }
                }
                val titleTv = TextView(this).apply {
                    text = srv.name
                    textSize = 15f
                    setTypeface(null, android.graphics.Typeface.BOLD)
                    setTextColor(android.graphics.Color.parseColor("#F4F4F5"))
                }
                val subTv = TextView(this).apply {
                    text = srv.url
                    textSize = 12f
                    setTextColor(android.graphics.Color.parseColor("#A1A1AA"))
                }
                textCol.addView(titleTv)
                textCol.addView(subTv)
                itemView.addView(icon)
                itemView.addView(textCol)

                itemView.setOnClickListener {
                    dialog.dismiss()
                    loadTargetUrl(srv.url)
                }
                lanContainer.addView(itemView)
            }
        }

        val customInput = sheetView.findViewById<EditText>(R.id.customServerInput)
        val connectBtn = sheetView.findViewById<Button>(R.id.customServerConnectBtn)
        connectBtn.setOnClickListener {
            var raw = customInput.text.toString().trim()
            if (raw.isEmpty()) {
                Toast.makeText(this, "Enter a LAN IP or URL", Toast.LENGTH_SHORT).show()
                return@setOnClickListener
            }
            if (!raw.startsWith("http://") && !raw.startsWith("https://")) {
                raw = "http://$raw"
            }
            dialog.dismiss()
            loadTargetUrl(raw)
        }

        dialog.show()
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
        offlineWalkie.stop()
        offlineServer.stop()
        udpBeacon.stop()
        lanDiscovery.stop()
        super.onDestroy()
    }
}
