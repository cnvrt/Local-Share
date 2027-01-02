package com.localshare.app

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import kotlin.math.min
import kotlin.math.sqrt

class AndroidAudioBridge(
    private val context: Context,
    private val webView: WebView,
    private val onRequestMicPermission: () -> Unit,
    private val onRequestCameraPermission: () -> Unit,
    private val onToggleHardwarePtt: (Boolean) -> Unit,
    private val onOpenServerSwitcher: () -> Unit,
    private val onConnectToUrl: (String) -> Unit,
    private val onPickAndSendOffline: (peerIp: String, peerPort: Int, peerName: String) -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var audioRecord: AudioRecord? = null
    @Volatile
    private var capturing = false
    private var captureThread: Thread? = null

    private var offlineBeacon: UdpDiscoveryBeacon? = null
    private var offlineServer: OfflinePeerServer? = null
    private var offlineWalkie: UdpWalkieEngine? = null
    private var offlineSelfId: String = ""

    fun attachOfflineServices(
        selfId: String,
        beacon: UdpDiscoveryBeacon,
        server: OfflinePeerServer,
        walkie: UdpWalkieEngine
    ) {
        offlineSelfId = selfId
        offlineBeacon = beacon
        offlineServer = server
        offlineWalkie = walkie
    }

    @JavascriptInterface
    fun getOfflinePeersJson(): String = offlineBeacon?.getPeersJson() ?: "[]"

    @JavascriptInterface
    fun getOfflineSelfInfoJson(): String {
        val b = offlineBeacon ?: return "{}"
        return JSONObject()
            .put("id", offlineSelfId)
            .put("name", b.getDeviceName())
            .put("ip", b.getLocalIpAddress())
            .put("httpPort", 53318)
            .toString()
    }

    @JavascriptInterface
    fun setOfflineDeviceName(name: String) {
        offlineBeacon?.setDeviceName(name)
        offlineServer?.setDeviceName(name)
    }

    @JavascriptInterface
    fun pickAndSendFilesToPeer(ip: String, port: Int, peerName: String) {
        mainHandler.post { onPickAndSendOffline(ip, port, peerName) }
    }

    @JavascriptInterface
    fun startOfflineWalkiePtt(channel: String): Boolean {
        val w = offlineWalkie ?: return false
        if (!hasMicPermission()) {
            requestMicPermission()
            return false
        }
        return w.startPtt(channel)
    }

    @JavascriptInterface
    fun stopOfflineWalkiePtt() {
        offlineWalkie?.stopPtt()
    }

    @JavascriptInterface
    fun setOfflineWalkieChannel(channel: String) {
        offlineWalkie?.setChannel(channel)
    }

    @JavascriptInterface
    fun setOfflineWalkieMuted(muted: Boolean) {
        offlineWalkie?.setMuted(muted)
    }

    private val activeSaves = ConcurrentHashMap<String, OutputFileTarget>()
    private val savedUriByName = ConcurrentHashMap<String, Pair<Uri, String>>()
    private val chatExecutor = Executors.newCachedThreadPool()

    @JavascriptInterface
    fun sendOfflineChat(peerIp: String, peerPort: Int, text: String) {
        val trimmed = text.trim()
        if (trimmed.isEmpty()) return
        val b = offlineBeacon ?: return
        val msgId = UUID.randomUUID().toString()
        val payload = JSONObject()
            .put("id", msgId)
            .put("senderId", offlineSelfId)
            .put("senderName", b.getDeviceName())
            .put("senderType", "mobile")
            .put("text", trimmed)
            .put("createdAt", System.currentTimeMillis())
            .toString()

        chatExecutor.execute {
            val targets = mutableListOf<Pair<String, Int>>()
            if (peerIp == "*") {
                try {
                    val arr = JSONArray(b.getPeersJson())
                    for (i in 0 until arr.length()) {
                        val obj = arr.getJSONObject(i)
                        val ip = obj.optString("ip", "")
                        val port = obj.optInt("httpPort", 53318)
                        if (ip.isNotEmpty()) targets.add(ip to port)
                    }
                } catch (_: Exception) {
                }
            } else {
                targets.add(peerIp to (if (peerPort > 0) peerPort else 53318))
            }

            for ((ip, port) in targets) {
                try {
                    val conn = (URL("http://$ip:$port/api/peer/chat").openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        connectTimeout = 2500
                        readTimeout = 2500
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                    }
                    conn.outputStream.use { it.write(payload.toByteArray(Charsets.UTF_8)) }
                    conn.responseCode
                    conn.disconnect()
                } catch (_: Exception) {
                }
            }
        }
    }

    @JavascriptInterface
    fun isAndroidApp(): Boolean = true

    @JavascriptInterface
    fun getDeviceModelName(): String = FileSaveUtils.getFriendlyDeviceModel()

    @JavascriptInterface
    fun hasMicPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.RECORD_AUDIO
        ) == PackageManager.PERMISSION_GRANTED
    }

    @JavascriptInterface
    fun requestMicPermission() {
        mainHandler.post { onRequestMicPermission() }
    }

    @JavascriptInterface
    fun hasCameraPermission(): Boolean {
        return ContextCompat.checkSelfPermission(
            context,
            Manifest.permission.CAMERA
        ) == PackageManager.PERMISSION_GRANTED
    }

    @JavascriptInterface
    fun requestCameraPermission() {
        mainHandler.post { onRequestCameraPermission() }
    }

    @JavascriptInterface
    fun connectToServerUrl(url: String) {
        if (url.startsWith("http://") || url.startsWith("https://")) {
            mainHandler.post { onConnectToUrl(url) }
        }
    }

    @JavascriptInterface
    fun startMicCapture(): Boolean {
        if (!hasMicPermission()) return false
        if (capturing) return true

        val sampleRate = 16000
        val minBuf = AudioRecord.getMinBufferSize(
            sampleRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT
        )
        val bufferSize = maxOf(minBuf, 4096)

        val record = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize
            )
        } catch (_: SecurityException) {
            return false
        }

        if (record.state != AudioRecord.STATE_INITIALIZED) {
            record.release()
            return false
        }

        audioRecord = record
        capturing = true
        record.startRecording()

        captureThread = Thread {
            val frameShorts = ShortArray(2048) // 128ms @ 16kHz
            val byteBuf = ByteArray(frameShorts.size * 2)

            while (capturing) {
                val read = record.read(frameShorts, 0, frameShorts.size)
                if (read > 0) {
                    var sumSq = 0.0
                    for (i in 0 until read) {
                        val s = frameShorts[i]
                        val norm = s / 32768.0
                        sumSq += norm * norm
                        byteBuf[i * 2] = (s.toInt() and 0xFF).toByte()
                        byteBuf[i * 2 + 1] = ((s.toInt() shr 8) and 0xFF).toByte()
                    }
                    val rms = min(1.0, sqrt(sumSq / read) * 3.5)
                    val b64 = Base64.encodeToString(byteBuf, 0, read * 2, Base64.NO_WRAP)
                    val levelStr = String.format(Locale.US, "%.3f", rms)

                    mainHandler.post {
                        webView.evaluateJavascript(
                            "window.__onAndroidMicChunk && window.__onAndroidMicChunk('$b64', $levelStr);",
                            null
                        )
                    }
                }
            }
        }.apply {
            name = "LocalShareMicCapture"
            start()
        }

        return true
    }

    @JavascriptInterface
    fun stopMicCapture() {
        capturing = false
        try {
            captureThread?.join(300)
        } catch (_: InterruptedException) {
        }
        captureThread = null
        try {
            audioRecord?.stop()
        } catch (_: Exception) {
        }
        try {
            audioRecord?.release()
        } catch (_: Exception) {
        }
        audioRecord = null
    }

    @JavascriptInterface
    fun beginFileSave(filename: String, mimeType: String): String {
        return try {
            val target = FileSaveUtils.createOutputTarget(context, filename, mimeType)
                ?: return ""
            val saveId = UUID.randomUUID().toString()
            activeSaves[saveId] = target
            saveId
        } catch (_: Exception) {
            ""
        }
    }

    @JavascriptInterface
    fun writeFileChunk(saveId: String, base64Chunk: String): Boolean {
        val target = activeSaves[saveId] ?: return false
        return try {
            val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
            target.outputStream.write(bytes)
            true
        } catch (_: Exception) {
            false
        }
    }

    @JavascriptInterface
    fun finishFileSave(saveId: String): String {
        val target = activeSaves.remove(saveId) ?: return JSONObject().put("ok", false).toString()
        return try {
            target.outputStream.flush()
            target.outputStream.close()
            savedUriByName[target.savedName] = target.uri to target.mimeType
            JSONObject()
                .put("ok", true)
                .put("savedName", target.savedName)
                .put("uri", target.uri.toString())
                .put("mimeType", target.mimeType)
                .toString()
        } catch (_: Exception) {
            JSONObject().put("ok", false).toString()
        }
    }

    @JavascriptInterface
    fun abortFileSave(saveId: String) {
        val target = activeSaves.remove(saveId) ?: return
        try {
            target.outputStream.close()
        } catch (_: Exception) {
        }
        try {
            context.contentResolver.delete(target.uri, null, null)
        } catch (_: Exception) {
        }
    }

    @JavascriptInterface
    fun saveBase64File(filename: String, mimeType: String, base64Data: String): String {
        val saveId = beginFileSave(filename, mimeType)
        if (saveId.isEmpty()) return JSONObject().put("ok", false).toString()
        if (!writeFileChunk(saveId, base64Data)) {
            abortFileSave(saveId)
            return JSONObject().put("ok", false).toString()
        }
        return finishFileSave(saveId)
    }

    @JavascriptInterface
    fun openSavedFile(uriOrName: String, mimeType: String): Boolean {
        if (uriOrName.isBlank()) return false
        val uri: Uri?
        var resolvedMime = mimeType

        if (uriOrName.startsWith("content://") || uriOrName.startsWith("file://")) {
            uri = Uri.parse(uriOrName)
        } else {
            val cached = savedUriByName[uriOrName]
            if (cached != null) {
                uri = cached.first
                if (resolvedMime.isBlank() || resolvedMime == "application/octet-stream") {
                    resolvedMime = cached.second
                }
            } else {
                uri = FileSaveUtils.findUriByFileName(context, uriOrName)
                if (resolvedMime.isBlank() || resolvedMime == "application/octet-stream") {
                    resolvedMime = FileSaveUtils.guessMimeType(uriOrName)
                }
            }
        }

        if (uri == null) return false
        return FileSaveUtils.openContentUri(context, uri, resolvedMime)
    }

    fun registerExternalDownload(savedName: String, uri: Uri, mimeType: String) {
        savedUriByName[savedName] = uri to mimeType
    }

    @JavascriptInterface
    fun vibrate(durationMs: Long) {
        try {
            @Suppress("DEPRECATION")
            val vibrator = context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator ?: return
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                vibrator.vibrate(
                    VibrationEffect.createOneShot(durationMs.coerceIn(10, 300), VibrationEffect.DEFAULT_AMPLITUDE)
                )
            } else {
                @Suppress("DEPRECATION")
                vibrator.vibrate(durationMs.coerceIn(10, 300))
            }
        } catch (_: Exception) {
        }
    }

    @JavascriptInterface
    fun setHardwarePttEnabled(enabled: Boolean) {
        mainHandler.post { onToggleHardwarePtt(enabled) }
    }

    @JavascriptInterface
    fun openServerSwitcher() {
        mainHandler.post { onOpenServerSwitcher() }
    }
}
