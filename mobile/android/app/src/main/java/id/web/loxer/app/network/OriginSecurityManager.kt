package id.web.loxer.app.network

import android.net.Uri
import id.web.loxer.app.config.AppConfig

object OriginSecurityManager {

    private val allowedHostsSet = mutableSetOf<String>().apply {
        addAll(AppConfig.ALLOWED_HOSTS)
    }

    fun updateAllowedHosts(hosts: List<String>) {
        synchronized(allowedHostsSet) {
            allowedHostsSet.clear()
            allowedHostsSet.addAll(hosts)
            allowedHostsSet.addAll(AppConfig.ALLOWED_HOSTS)
        }
    }

    fun isAllowedUrl(url: String?): Boolean {
        if (url.isNullOrBlank()) return false
        val uri = try {
            Uri.parse(url)
        } catch (e: Exception) {
            return false
        }
        val scheme = uri.scheme?.lowercase() ?: return false
        val host = uri.host?.lowercase()?.trim() ?: return false
        val isLocalDevHost = host == "localhost" || host == "127.0.0.1"
        if (scheme != "https" && !(scheme == "http" && isLocalDevHost)) {
            return false
        }
        return isAllowedHost(host)
    }

    fun isAllowedHost(host: String?): Boolean {
        if (host.isNullOrBlank()) return false
        val cleanHost = host.lowercase().trim()

        synchronized(allowedHostsSet) {
            if (allowedHostsSet.contains(cleanHost)) return true

            // Match wildcard child subdomains (e.g. andi.loxer.id)
            for (allowed in allowedHostsSet) {
                if (allowed.startsWith("*.")) {
                    val root = allowed.removePrefix("*.")
                    if (cleanHost.endsWith(".$root") || cleanHost == root) return true
                }
                if (cleanHost.endsWith("." + allowed)) return true
            }
        }
        return false
    }
}
