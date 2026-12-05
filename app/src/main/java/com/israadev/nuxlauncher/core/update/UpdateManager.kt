package com.israadev.nuxlauncher.core.update

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import androidx.core.content.FileProvider
import androidx.core.content.pm.PackageInfoCompat
import com.google.gson.JsonParser
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import com.israadev.nuxlauncher.core.network.NuxConfig
import com.israadev.nuxlauncher.core.network.RemoteLauncherConfig
import java.io.File
import java.security.MessageDigest
import java.util.Locale
import java.util.concurrent.TimeUnit

data class AndroidUpdateInfo(
    val code: Int,
    val version: String,
    val localVersion: String,
    val localCode: Long,
    val createdAt: String,
    val downloadUrl: String,
    val fileName: String,
    val fileSize: Long,
    val sha256: String,
    val changelog: String,
    val isUpdateAvailable: Boolean,
    val isMandatory: Boolean
)

object UpdateManager {
    private val UPDATE_ENDPOINT: String get() = NuxConfig.UPDATE_ENDPOINT
    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .callTimeout(15, TimeUnit.MINUTES)
        .build()

    suspend fun checkForUpdate(context: Context): Result<AndroidUpdateInfo> = withContext(Dispatchers.IO) {
        if (UPDATE_ENDPOINT.isBlank()) return@withContext Result.failure(Exception("Server pembaruan belum dikonfigurasi."))
        try {
            // Load admin policy before reading the release feed. MainActivity normally
            // fetches this first, but the dashboard can also invoke this check directly.
            if (RemoteLauncherConfig.config.value == null) RemoteLauncherConfig.refresh()
            val adminConfig = RemoteLauncherConfig.config.value
            val adminUpdates = adminConfig?.optJSONObject("updates")
            val adminGeneral = adminConfig?.optJSONObject("general")
            val adminForce = (adminUpdates?.optBoolean("forceUpdate", false) == true) ||
                (adminGeneral?.optBoolean("forceUpdate", false) == true)
            val autoCheck = adminUpdates?.optBoolean("autoUpdateCheck", true) ?: true
            val request = Request.Builder().url(UPDATE_ENDPOINT)
                .header("User-Agent", "TG-Launcher-Android").get().build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@withContext Result.failure(Exception("Server HTTP ${response.code}"))
                val root = JsonParser.parseString(response.body.string()).asJsonObject
                val remoteCode = root.get("code")?.takeUnless { it.isJsonNull }?.asInt ?: 1
                val remoteVersion = root.get("version")?.takeUnless { it.isJsonNull }?.asString?.trim()?.removePrefix("v") ?: "1.0.0"
                val feedForce = root.get("force_update")?.takeUnless { it.isJsonNull }?.asBoolean ?: false
                val feedMinimum = root.get("minimum_supported_version")?.takeUnless { it.isJsonNull }?.asString?.trim()?.removePrefix("v") ?: "1.0.0"
                var adminMinimum = "1.0.0"
                if (adminUpdates?.optBoolean("forceUpdate", false) == true) {
                    val candidate = adminUpdates?.optString("minimumSupportedVersion", "1.0.0") ?: "1.0.0".trim().removePrefix("v")
                    if (compareVersions(candidate, adminMinimum) > 0) adminMinimum = candidate
                }
                if (adminGeneral?.optBoolean("forceUpdate", false) == true) {
                    val candidate = adminGeneral?.optString("minimumAppVersion", "1.0.0") ?: "1.0.0".trim().removePrefix("v")
                    if (compareVersions(candidate, adminMinimum) > 0) adminMinimum = candidate
                }
                val force = feedForce || adminForce
                val minimum = if (compareVersions(adminMinimum, feedMinimum) > 0) adminMinimum else feedMinimum
                val createdAt = root.get("created_at")?.takeUnless { it.isJsonNull }?.asString ?: ""
                var url = ""
                var name = "TG-Launcher-Android.apk"
                var size = 0L
                var hash = ""
                val files = root.getAsJsonArray("files")
                if (files != null && files.size() > 0) {
                    val file = files[0].asJsonObject
                    url = file.get("uri")?.takeUnless { it.isJsonNull }?.asString?.let(NuxConfig::getDownloadUrl) ?: ""
                    name = file.get("file_name")?.takeUnless { it.isJsonNull }?.asString ?: name
                    size = file.get("size")?.takeUnless { it.isJsonNull }?.asLong ?: 0L
                    hash = file.get("sha256")?.takeUnless { it.isJsonNull }?.asString.orEmpty()
                    hash = hash.removePrefix("sha256:").lowercase(Locale.ROOT)
                }
                val adminReleaseNotes = adminUpdates?.optString("releaseNotes", "")?.trim().orEmpty()
                val changelog = adminReleaseNotes.takeIf { it.isNotBlank() }
                    ?: root.getAsJsonObject("default_body")?.get("markdown")
                        ?.takeUnless { it.isJsonNull }?.asString?.takeIf { it.isNotBlank() }
                    ?: "Pembaruan resmi TG Launcher tersedia."
                val packageInfo = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                    context.packageManager.getPackageInfo(context.packageName, PackageManager.PackageInfoFlags.of(0))
                } else {
                    @Suppress("DEPRECATION")
                    context.packageManager.getPackageInfo(context.packageName, 0)
                }
                val localCode = PackageInfoCompat.getLongVersionCode(packageInfo)
                val localVersion = (packageInfo.versionName ?: "1.0.0").trim().removePrefix("v")
                val newer = remoteCode > localCode || compareVersions(remoteVersion, localVersion) > 0
                val belowMinimum = force && compareVersions(localVersion, minimum) < 0
                val enabled = root.get("update_available")?.takeUnless { it.isJsonNull }?.asBoolean ?: true
                val available = enabled && (autoCheck || force) && (newer || belowMinimum)
                Result.success(AndroidUpdateInfo(remoteCode, remoteVersion, localVersion, localCode,
                    createdAt, url, name, size, hash, changelog, available, force && available))
            }
        } catch (error: Exception) {
            Result.failure(error)
        }
    }

    /** Download inside TG Launcher, verify SHA-256, then request Android's installer UI. */
    suspend fun downloadAndInstall(context: Context, update: AndroidUpdateInfo): Result<Unit> = withContext(Dispatchers.IO) {
        try {
            if (Uri.parse(update.downloadUrl).scheme != "https")
                return@withContext Result.failure(Exception("Tautan update harus menggunakan HTTPS."))
            val dir = File(context.cacheDir, "updates").apply { mkdirs() }
            val safeName = update.fileName.substringAfterLast('/').replace(Regex("[^A-Za-z0-9._-]"), "_")
            val temp = File(dir, "$safeName.part")
            val apk = File(dir, safeName)
            val request = Request.Builder().url(update.downloadUrl)
                .header("User-Agent", "TG-Launcher-Android").get().build()
            client.newCall(request).execute().use { response ->
                if (!response.isSuccessful) return@withContext Result.failure(Exception("Unduhan gagal: HTTP ${response.code}"))
                val body = response.body ?: return@withContext Result.failure(Exception("Server tidak mengirim file APK."))
                if (update.fileSize > 0 && body.contentLength() > 0 && body.contentLength() != update.fileSize)
                    return@withContext Result.failure(Exception("Ukuran file update tidak cocok dengan metadata server."))
                body.byteStream().use { input -> temp.outputStream().buffered().use { output -> input.copyTo(output) } }
            }
            // Existing Admin Panel metadata has no SHA-256 field. Prefer SHA-256 when
            // supplied; otherwise verify the APK package and installed signing certificate.
            if (update.sha256.matches(Regex("^[a-fA-F0-9]{64}$"))) {
                val digest = MessageDigest.getInstance("SHA-256")
                val actualHash = temp.inputStream().buffered().use { input ->
                    val buffer = ByteArray(64 * 1024)
                    while (true) {
                        val count = input.read(buffer)
                        if (count < 0) break
                        digest.update(buffer, 0, count)
                    }
                    digest.digest().joinToString("") { "%02x".format(it) }
                }
                if (!actualHash.equals(update.sha256, ignoreCase = true)) {
                    temp.delete()
                    return@withContext Result.failure(Exception("Verifikasi update gagal (SHA-256 tidak cocok)."))
                }
            } else if (!hasSameSigningCertificate(context, temp)) {
                temp.delete()
                return@withContext Result.failure(Exception("Verifikasi tanda tangan APK gagal. File bukan pembaruan resmi TG Launcher."))
            }
            if (apk.exists()) apk.delete()
            if (!temp.renameTo(apk)) return@withContext Result.failure(Exception("Tidak dapat menyiapkan file instalasi."))
            val uri = FileProvider.getUriForFile(context, "${context.packageName}.provider", apk)
            val install = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/vnd.android.package-archive")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            context.startActivity(install)
            Result.success(Unit)
        } catch (error: Exception) {
            Result.failure(error)
        }
    }

    /**
     * The existing Admin Panel endpoint does not expose asset SHA-256 metadata.
     * In that case, require the downloaded APK package and signing certificate
     * to match the currently installed TG Launcher before opening Android Installer.
     */
    private fun hasSameSigningCertificate(context: Context, apkFile: File): Boolean {
        return try {
            val flags = PackageManager.GET_SIGNING_CERTIFICATES
            val installed = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageInfo(
                    context.packageName,
                    PackageManager.PackageInfoFlags.of(flags.toLong())
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(context.packageName, flags)
            }
            val downloaded = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                context.packageManager.getPackageArchiveInfo(
                    apkFile.absolutePath,
                    PackageManager.PackageInfoFlags.of(flags.toLong())
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageArchiveInfo(apkFile.absolutePath, flags)
            } ?: return false

            if (downloaded.packageName != context.packageName) return false
            val installedSigners = installed.signingInfo?.apkContentsSigners
                ?.map { it.toCharsString() }?.toSet().orEmpty()
            val downloadedSigners = downloaded.signingInfo?.apkContentsSigners
                ?.map { it.toCharsString() }?.toSet().orEmpty()
            installedSigners.isNotEmpty() && installedSigners == downloadedSigners
        } catch (_: Exception) {
            false
        }
    }

    private fun compareVersions(first: String, second: String): Int {
        val a = first.split('.').mapNotNull { it.filter(Char::isDigit).toIntOrNull() }
        val b = second.split('.').mapNotNull { it.filter(Char::isDigit).toIntOrNull() }
        for (i in 0 until maxOf(a.size, b.size)) {
            val left = a.getOrElse(i) { 0 }
            val right = b.getOrElse(i) { 0 }
            if (left != right) return left.compareTo(right)
        }
        return 0
    }
}
