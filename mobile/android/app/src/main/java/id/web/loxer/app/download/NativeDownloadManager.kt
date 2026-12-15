package id.web.loxer.app.download

import android.app.DownloadManager
import android.content.Context
import android.net.Uri
import android.os.Environment
import android.webkit.CookieManager
import android.widget.Toast
import id.web.loxer.app.network.OriginSecurityManager

class NativeDownloadManager(private val context: Context) {

    fun downloadFile(url: String, fileName: String, mimeType: String? = null, title: String? = null): Long {
        return try {
            val uri = Uri.parse(url)
            val scheme = uri.scheme?.lowercase()
            if (scheme != "https" && !(scheme == "http" && (uri.host == "localhost" || uri.host == "127.0.0.1"))) {
                Toast.makeText(context, "URL unduhan tidak diizinkan.", Toast.LENGTH_SHORT).show()
                return -1L
            }

            val safeFileName = fileName
                .replace(Regex("[/\\\\?%*:|\"<>]"), "_")
                .replace("..", "_")
                .trim()
                .ifEmpty { "loxer-download" }

            val downloadManager = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
            val cookies = if (OriginSecurityManager.isAllowedUrl(url)) {
                CookieManager.getInstance().getCookie(url)
            } else {
                null
            }

            val request = DownloadManager.Request(uri).apply {
                setTitle(title ?: safeFileName)
                setDescription("Mengunduh berkas LOXER...")
                setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, safeFileName)
                setAllowedOverMetered(true)
                setAllowedOverRoaming(true)
                if (mimeType != null) {
                    setMimeType(mimeType)
                }
                if (cookies != null) {
                    addRequestHeader("Cookie", cookies)
                }
            }

            Toast.makeText(context, "Memulai unduhan: $safeFileName", Toast.LENGTH_SHORT).show()
            downloadManager.enqueue(request)
        } catch (e: Exception) {
            Toast.makeText(context, "Gagal mengunduh berkas: ${e.message}", Toast.LENGTH_LONG).show()
            -1L
        }
    }
}
