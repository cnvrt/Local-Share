package com.localshare.app

import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.provider.Settings
import android.webkit.MimeTypeMap
import android.widget.Toast
import androidx.core.content.FileProvider
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream
import java.util.Locale

data class OutputFileTarget(
    val savedName: String,
    val uri: Uri,
    val mimeType: String,
    val outputStream: OutputStream
)

object FileSaveUtils {
    private val KNOWN_MIME_TYPES = mapOf(
        "apk" to "application/vnd.android.package-archive",
        "pdf" to "application/pdf",
        "zip" to "application/zip",
        "7z" to "application/x-7z-compressed",
        "rar" to "application/vnd.rar",
        "jpg" to "image/jpeg",
        "jpeg" to "image/jpeg",
        "png" to "image/png",
        "webp" to "image/webp",
        "gif" to "image/gif",
        "svg" to "image/svg+xml",
        "mp4" to "video/mp4",
        "mkv" to "video/x-matroska",
        "webm" to "video/webm",
        "mov" to "video/quicktime",
        "mp3" to "audio/mpeg",
        "wav" to "audio/wav",
        "m4a" to "audio/mp4",
        "ogg" to "audio/ogg",
        "txt" to "text/plain",
        "csv" to "text/csv",
        "json" to "application/json",
        "doc" to "application/msword",
        "docx" to "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" to "application/vnd.ms-excel",
        "xlsx" to "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" to "application/vnd.ms-powerpoint",
        "pptx" to "application/vnd.openxmlformats-officedocument.presentationml.presentation"
    )

    fun sanitizeName(raw: String): String {
        val cleaned = raw
            .replace(Regex("[/\\\\:*?\"<>|\\x00-\\x1f]"), "_")
            .trim()
        return cleaned.ifBlank { "file" }
    }

    fun splitFileName(cleanName: String): Pair<String, String> {
        val dot = cleanName.lastIndexOf('.')
        if (dot <= 0 || dot == cleanName.length - 1) {
            return cleanName to ""
        }
        return cleanName.substring(0, dot) to cleanName.substring(dot)
    }

    fun guessMimeType(filename: String, fallbackMime: String? = null): String {
        val ext = filename.substringAfterLast('.', "").lowercase(Locale.US)
        if (ext.isNotEmpty()) {
            KNOWN_MIME_TYPES[ext]?.let { return it }
            MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)?.let { return it }
        }
        if (!fallbackMime.isNullOrBlank() && fallbackMime != "application/octet-stream") {
            return fallbackMime
        }
        return "application/octet-stream"
    }

    private fun doesFileExistInDownloads(context: Context, candidateName: String): Boolean {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val projection = arrayOf(MediaStore.Downloads._ID)
            val selection = "${MediaStore.Downloads.DISPLAY_NAME} = ?"
            val args = arrayOf(candidateName)
            context.contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                projection,
                selection,
                args,
                null
            )?.use { cursor ->
                if (cursor.moveToFirst()) return true
            }
        }

        @Suppress("DEPRECATION")
        val publicDir = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
            "LocalShare"
        )
        if (File(publicDir, candidateName).exists()) return true

        val appDir = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "LocalShare")
        return File(appDir, candidateName).exists()
    }

    fun resolveUniqueFileName(context: Context, rawName: String): String {
        val clean = sanitizeName(rawName)
        val (base, ext) = splitFileName(clean)
        var candidate = clean
        var counter = 1
        while (doesFileExistInDownloads(context, candidate) && counter < 1000) {
            candidate = "$base ($counter)$ext"
            counter++
        }
        return candidate
    }

    fun createOutputTarget(
        context: Context,
        rawName: String,
        fallbackMime: String? = null
    ): OutputFileTarget? {
        val uniqueName = resolveUniqueFileName(context, rawName)
        val mime = guessMimeType(uniqueName, fallbackMime)

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, uniqueName)
                put(MediaStore.Downloads.MIME_TYPE, mime)
                put(MediaStore.Downloads.RELATIVE_PATH, "${Environment.DIRECTORY_DOWNLOADS}/LocalShare")
            }
            val uri = context.contentResolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: return null
            val os = context.contentResolver.openOutputStream(uri) ?: return null
            return OutputFileTarget(uniqueName, uri, mime, os)
        }

        // Android 7-9: try public Downloads/LocalShare first, fallback to app external Downloads
        @Suppress("DEPRECATION")
        val publicDir = File(
            Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS),
            "LocalShare"
        )
        val targetFile = try {
            publicDir.mkdirs()
            val f = File(publicDir, uniqueName)
            FileOutputStream(f).close()
            f
        } catch (_: Exception) {
            val appDir = File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "LocalShare")
            appDir.mkdirs()
            File(appDir, uniqueName)
        }

        val uri = FileProvider.getUriForFile(
            context,
            "${context.packageName}.fileprovider",
            targetFile
        )
        return OutputFileTarget(uniqueName, uri, mime, FileOutputStream(targetFile))
    }

    fun findUriByFileName(context: Context, fileName: String): Uri? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val projection = arrayOf(MediaStore.Downloads._ID)
            val selection = "${MediaStore.Downloads.DISPLAY_NAME} = ?"
            context.contentResolver.query(
                MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                projection,
                selection,
                arrayOf(fileName),
                "${MediaStore.Downloads.DATE_ADDED} DESC"
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    val id = cursor.getLong(0)
                    return ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id)
                }
            }
        }

        @Suppress("DEPRECATION")
        val publicFile = File(
            File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "LocalShare"),
            fileName
        )
        if (publicFile.exists()) {
            return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", publicFile)
        }

        val appFile = File(
            File(context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "LocalShare"),
            fileName
        )
        if (appFile.exists()) {
            return FileProvider.getUriForFile(context, "${context.packageName}.fileprovider", appFile)
        }

        return null
    }

    fun openContentUri(context: Context, uri: Uri, mimeType: String?): Boolean {
        return try {
            val effectiveMime = if (!mimeType.isNullOrBlank() && mimeType != "application/octet-stream") {
                mimeType
            } else {
                context.contentResolver.getType(uri) ?: "application/octet-stream"
            }

            if (
                effectiveMime == "application/vnd.android.package-archive" &&
                Build.VERSION.SDK_INT >= Build.VERSION_CODES.O &&
                !context.packageManager.canRequestPackageInstalls()
            ) {
                Toast.makeText(
                    context,
                    "Allow 'Install unknown apps' for LocalShare to open APK",
                    Toast.LENGTH_LONG
                ).show()
                val settingsIntent = Intent(
                    Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:${context.packageName}")
                ).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                context.startActivity(settingsIntent)
                return true
            }

            val viewIntent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, effectiveMime)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(Intent.createChooser(viewIntent, "Open file").apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            })
            true
        } catch (_: Exception) {
            false
        }
    }

    fun getFriendlyDeviceModel(): String {
        val rawManufacturer = (Build.MANUFACTURER ?: "").trim()
        val rawModel = (Build.MODEL ?: "").trim()
        if (rawModel.isEmpty()) return "Android"

        val manufacturer = rawManufacturer.replaceFirstChar {
            if (it.isLowerCase()) it.titlecase(Locale.US) else it.toString()
        }
        val model = rawModel.replaceFirstChar {
            if (it.isLowerCase()) it.titlecase(Locale.US) else it.toString()
        }

        if (manufacturer.isEmpty() || model.lowercase(Locale.US).startsWith(manufacturer.lowercase(Locale.US))) {
            return model
        }
        return "$manufacturer $model"
    }
}
