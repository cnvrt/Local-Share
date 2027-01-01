package com.localshare.app

import android.content.Context
import android.net.Uri
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.InputStream
import java.net.ServerSocket
import java.net.Socket
import java.net.URLDecoder
import java.security.MessageDigest
import java.util.concurrent.Executors

class OfflinePeerServer(
    private val context: Context,
    private val deviceId: String,
    private var deviceName: String,
    private val port: Int = 53318,
    private val onFileReceived: (savedName: String, uri: Uri, mimeType: String, size: Long, senderName: String) -> Unit,
    private val onChatMessageReceived: (id: String, senderId: String, senderName: String, text: String, createdAt: Long) -> Unit = { _, _, _, _, _ -> }
) {
    private var serverSocket: ServerSocket? = null
    @Volatile
    private var running = false
    private val executor = Executors.newCachedThreadPool()

    fun setDeviceName(name: String) {
        if (name.isNotBlank()) deviceName = name.trim()
    }

    fun start() {
        if (running) return
        running = true
        executor.execute {
            try {
                val ss = ServerSocket(port)
                serverSocket = ss
                while (running) {
                    val client = ss.accept()
                    executor.execute { handleClient(client) }
                }
            } catch (_: Exception) {
            }
        }
    }

    private fun readHeaderLines(input: InputStream): Pair<String, Map<String, String>>? {
        val headerBuf = ByteArrayOutputStream()
        var prev = 0
        var crlfCount = 0
        while (true) {
            val b = input.read()
            if (b == -1) return null
            headerBuf.write(b)
            if (prev == '\r'.code && b == '\n'.code) {
                crlfCount++
                if (headerBuf.size() >= 4) {
                    val bytes = headerBuf.toByteArray()
                    val n = bytes.size
                    if (bytes[n - 4] == '\r'.code.toByte() &&
                        bytes[n - 3] == '\n'.code.toByte() &&
                        bytes[n - 2] == '\r'.code.toByte() &&
                        bytes[n - 1] == '\n'.code.toByte()
                    ) {
                        break
                    }
                }
            } else if (b != '\r'.code) {
                crlfCount = 0
            }
            prev = b
            if (headerBuf.size() > 32768) return null
        }

        val text = headerBuf.toString("UTF-8")
        val lines = text.split("\r\n").filter { it.isNotEmpty() }
        if (lines.isEmpty()) return null
        val requestLine = lines[0]
        val headers = linkedMapOf<String, String>()
        for (i in 1 until lines.size) {
            val idx = lines[i].indexOf(':')
            if (idx > 0) {
                headers[lines[i].substring(0, idx).trim().lowercase()] =
                    lines[i].substring(idx + 1).trim()
            }
        }
        return requestLine to headers
    }

    private fun parseQuery(pathWithQuery: String): Pair<String, Map<String, String>> {
        val qIdx = pathWithQuery.indexOf('?')
        if (qIdx < 0) return pathWithQuery to emptyMap()
        val path = pathWithQuery.substring(0, qIdx)
        val qs = pathWithQuery.substring(qIdx + 1)
        val params = linkedMapOf<String, String>()
        for (pair in qs.split('&')) {
            val eq = pair.indexOf('=')
            if (eq > 0) {
                val k = URLDecoder.decode(pair.substring(0, eq), "UTF-8")
                val v = URLDecoder.decode(pair.substring(eq + 1), "UTF-8")
                params[k] = v
            }
        }
        return path to params
    }

    private fun sendJson(socket: Socket, statusCode: Int, statusText: String, json: String) {
        val body = json.toByteArray(Charsets.UTF_8)
        val headers =
            "HTTP/1.1 $statusCode $statusText\r\n" +
                "Content-Type: application/json\r\n" +
                "Content-Length: ${body.size}\r\n" +
                "Connection: close\r\n\r\n"
        socket.getOutputStream().apply {
            write(headers.toByteArray(Charsets.US_ASCII))
            write(body)
            flush()
        }
    }

    private fun handleClient(socket: Socket) {
        socket.use { sock ->
            try {
                val input = BufferedInputStream(sock.getInputStream(), 65536)
                val parsed = readHeaderLines(input) ?: return
                val parts = parsed.first.split(' ')
                if (parts.size < 2) return
                val method = parts[0].uppercase()
                val (path, query) = parseQuery(parts[1])
                val headers = parsed.second

                if (method == "GET" && path == "/api/peer/info") {
                    val info = JSONObject()
                        .put("app", "localshare")
                        .put("v", 2)
                        .put("deviceId", deviceId)
                        .put("name", deviceName)
                        .put("port", port)
                        .toString()
                    sendJson(sock, 200, "OK", info)
                    return
                }

                if (method == "POST" && path == "/api/peer/chat") {
                    val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
                    if (contentLength <= 0 || contentLength > 32768) {
                        sendJson(sock, 400, "Bad Request", """{"error":"Invalid chat body"}""")
                        return
                    }
                    val bodyBytes = ByteArray(contentLength)
                    var readTotal = 0
                    while (readTotal < contentLength) {
                        val n = input.read(bodyBytes, readTotal, contentLength - readTotal)
                        if (n <= 0) break
                        readTotal += n
                    }
                    val obj = JSONObject(String(bodyBytes, 0, readTotal, Charsets.UTF_8))
                    val text = obj.optString("text", "").trim()
                    if (text.isEmpty()) {
                        sendJson(sock, 400, "Bad Request", """{"error":"text required"}""")
                        return
                    }
                    val msgId = obj.optString("id", java.util.UUID.randomUUID().toString())
                    val senderId = obj.optString("senderId", "mesh-peer")
                    val senderName = obj.optString("senderName", "Nearby Device")
                    val createdAt = obj.optLong("createdAt", System.currentTimeMillis())
                    onChatMessageReceived(msgId, senderId, senderName, text, createdAt)
                    sendJson(sock, 200, "OK", """{"ok":true}""")
                    return
                }

                if ((method == "POST" || method == "PUT") && path == "/api/peer/upload") {
                    val rawName = query["name"] ?: "received-file"
                    val senderName = query["senderName"] ?: "Nearby Device"
                    val mimeType = query["mimeType"] ?: headers["content-type"]
                    val contentLength = headers["content-length"]?.toLongOrNull()
                        ?: query["size"]?.toLongOrNull()
                        ?: -1L

                    if (contentLength < 0L) {
                        sendJson(sock, 411, "Length Required", """{"error":"Content-Length required"}""")
                        return
                    }

                    val target = FileSaveUtils.createOutputTarget(context, rawName, mimeType)
                    if (target == null) {
                        sendJson(sock, 500, "Internal Server Error", """{"error":"Unable to create file"}""")
                        return
                    }

                    val digest = MessageDigest.getInstance("SHA-256")
                    val buf = ByteArray(65536)
                    var remaining = contentLength
                    var totalWritten = 0L

                    target.outputStream.use { os ->
                        while (remaining > 0) {
                            val toRead = minOf(buf.size.toLong(), remaining).toInt()
                            val n = input.read(buf, 0, toRead)
                            if (n <= 0) break
                            os.write(buf, 0, n)
                            digest.update(buf, 0, n)
                            remaining -= n
                            totalWritten += n
                        }
                        os.flush()
                    }

                    if (totalWritten != contentLength) {
                        try {
                            context.contentResolver.delete(target.uri, null, null)
                        } catch (_: Exception) {
                        }
                        sendJson(sock, 400, "Bad Request", """{"error":"Incomplete upload"}""")
                        return
                    }

                    val sha256 = digest.digest().joinToString("") { "%02x".format(it) }
                    onFileReceived(target.savedName, target.uri, target.mimeType, totalWritten, senderName)

                    val resp = JSONObject()
                        .put("ok", true)
                        .put("savedName", target.savedName)
                        .put("sha256", sha256)
                        .put("bytes", totalWritten)
                        .toString()
                    sendJson(sock, 200, "OK", resp)
                    return
                }

                sendJson(sock, 404, "Not Found", """{"error":"Not found"}""")
            } catch (_: Exception) {
            }
        }
    }

    fun stop() {
        running = false
        try {
            serverSocket?.close()
        } catch (_: Exception) {
        }
        serverSocket = null
    }
}
