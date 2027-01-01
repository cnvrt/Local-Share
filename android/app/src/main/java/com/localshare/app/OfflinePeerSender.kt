package com.localshare.app

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.Executors

object OfflinePeerSender {
    private val executor = Executors.newCachedThreadPool()

    data class UriFileInfo(
        val name: String,
        val size: Long,
        val mimeType: String
    )

    private fun queryUriInfo(context: Context, uri: Uri): UriFileInfo {
        var name = "file"
        var size = -1L
        context.contentResolver.query(uri, null, null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) {
                val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
                if (nameIdx >= 0) name = cursor.getString(nameIdx) ?: "file"
                if (sizeIdx >= 0) size = cursor.getLong(sizeIdx)
            }
        }
        val mime = context.contentResolver.getType(uri) ?: FileSaveUtils.guessMimeType(name)
        return UriFileInfo(name, size, mime)
    }

    fun sendUrisToPeer(
        context: Context,
        uris: List<Uri>,
        peerIp: String,
        peerHttpPort: Int,
        senderId: String,
        senderName: String,
        onProgress: (transferId: String, fileName: String, sent: Long, total: Long, status: String, error: String?) -> Unit
    ) {
        executor.execute {
            for (uri in uris) {
                val transferId = UUID.randomUUID().toString()
                val info = queryUriInfo(context, uri)
                val total = if (info.size >= 0) info.size else 0L
                onProgress(transferId, info.name, 0L, total, "transferring", null)

                var conn: HttpURLConnection? = null
                try {
                    val qs = "name=${URLEncoder.encode(info.name, "UTF-8")}" +
                        "&size=$total" +
                        "&senderId=${URLEncoder.encode(senderId, "UTF-8")}" +
                        "&senderName=${URLEncoder.encode(senderName, "UTF-8")}" +
                        "&mimeType=${URLEncoder.encode(info.mimeType, "UTF-8")}" +
                        "&transferId=${URLEncoder.encode(transferId, "UTF-8")}"
                    val url = URL("http://$peerIp:$peerHttpPort/api/peer/upload?$qs")
                    conn = (url.openConnection() as HttpURLConnection).apply {
                        requestMethod = "POST"
                        doOutput = true
                        connectTimeout = 10_000
                        readTimeout = 60_000
                        setRequestProperty("Content-Type", "application/octet-stream")
                        if (total >= 0) {
                            setFixedLengthStreamingMode(total)
                        } else {
                            setChunkedStreamingMode(65536)
                        }
                    }

                    var sent = 0L
                    var lastEmit = 0L
                    context.contentResolver.openInputStream(uri)?.use { input ->
                        conn.outputStream.use { out ->
                            val buf = ByteArray(65536)
                            while (true) {
                                val n = input.read(buf)
                                if (n <= 0) break
                                out.write(buf, 0, n)
                                sent += n
                                val now = System.currentTimeMillis()
                                if (now - lastEmit >= 120) {
                                    lastEmit = now
                                    onProgress(transferId, info.name, sent, total, "transferring", null)
                                }
                            }
                            out.flush()
                        }
                    } ?: throw IllegalStateException("Cannot read selected file")

                    val code = conn.responseCode
                    if (code in 200..299) {
                        onProgress(transferId, info.name, sent, total, "completed", null)
                    } else {
                        onProgress(transferId, info.name, sent, total, "failed", "HTTP $code")
                    }
                } catch (e: Exception) {
                    onProgress(transferId, info.name, 0L, total, "failed", e.message ?: "Send failed")
                } finally {
                    conn?.disconnect()
                }
            }
        }
    }
}
