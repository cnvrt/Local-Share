package com.localshare.app

import android.Manifest
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.os.VibrationEffect
import android.os.Vibrator
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import java.io.File
import java.io.FileOutputStream
import java.util.Locale
import kotlin.math.min
import kotlin.math.sqrt

class AndroidAudioBridge(
    private val context: Context,
    private val webView: WebView,
    private val onRequestMicPermission: () -> Unit,
    private val onToggleHardwarePtt: (Boolean) -> Unit,
    private val onOpenServerSwitcher: () -> Unit
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    private var audioRecord: AudioRecord? = null
    @Volatile
    private var capturing = false
    private var captureThread: Thread? = null

    @JavascriptInterface
    fun isAndroidApp(): Boolean = true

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
    fun saveBase64File(filename: String, mimeType: String, base64Data: String): Boolean {
        return try {
            val cleanName = filename.replace(Regex("[/\\\\:*?\"<>|]"), "_").ifBlank { "file" }
            val bytes = Base64.decode(base64Data, Base64.DEFAULT)

            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Downloads.DISPLAY_NAME, cleanName)
                    put(MediaStore.Downloads.MIME_TYPE, mimeType.ifBlank { "application/octet-stream" })
                    put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/LocalShare")
                }
                val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                    ?: return false
                context.contentResolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return false
            } else {
                @Suppress("DEPRECATION")
                val dir = File(
                    Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
                    "LocalShare"
                )
                dir.mkdirs()
                FileOutputStream(File(dir, cleanName)).use { it.write(bytes) }
            }
            true
        } catch (_: Exception) {
            false
        }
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
