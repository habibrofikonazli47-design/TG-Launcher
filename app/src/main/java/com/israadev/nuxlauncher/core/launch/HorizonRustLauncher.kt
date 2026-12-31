package com.israadev.nuxlauncher.core.launch

import android.content.Context
import android.content.Intent
import org.json.JSONObject
import com.israadev.nuxlauncher.core.instance.InstanceManager
import com.israadev.nuxlauncher.core.models.Instance
import com.israadev.nuxlauncher.core.models.UserAccount
import java.io.File

/**
 * Starts the isolated Horizon NativeActivity only after the matching 26.4.1 resource bundle
 * has been prepared. Java Edition instances never use this class.
 */
object HorizonRustLauncher {
    private fun root(context: Context): File =
        File(context.filesDir, "tg-horizon")

    fun resourcesDir(context: Context, version: String): File =
        File(root(context), "runtime/.local/horizon-client/$version")

    fun isPrepared(context: Context, version: String): Boolean {
        val resources = resourcesDir(context, version)
        return File(resources, "horizon-resources.json").isFile
    }

    fun launch(
        context: Context,
        instance: Instance,
        account: UserAccount
    ): Result<Unit> = runCatching {
        require(instance.isRustEngine) { "This is not a Horizon Rust instance." }
        require(instance.mcVersion == "26.4.1") { "This TG Rust build supports Horizon 26.4.1 only." }

        val nativeLibrary = File(context.applicationInfo.nativeLibraryDir, "libtg_horizon.so")
        check(nativeLibrary.isFile) { "Runtime Horizon ARM64 belum terpasang di APK TG Launcher." }

        val resources = resourcesDir(context, instance.mcVersion)
        check(File(resources, "horizon-resources.json").isFile) {
            "Resource Horizon 26.4.1 belum disiapkan. Instalasi game dan proses prepare belum selesai."
        }

        val gameDir = InstanceManager.getInstanceGameDir(context, instance)
        val homeDir = File(InstanceManager.getInstanceDir(context, instance), "horizon-home")
        check(gameDir.exists() || gameDir.mkdirs()) { "Folder world TG Rust tidak dapat dibuat." }
        check(homeDir.exists() || homeDir.mkdirs()) { "Folder log TG Rust tidak dapat dibuat." }

        val launch = JSONObject()
            .put("resources_dir", resources.absolutePath)
            .put("game_dir", gameDir.absolutePath)
            .put("home_dir", homeDir.absolutePath)

        // Horizon's documented online session is a Minecraft Services (Microsoft Java Edition)
        // session. Offline/Ely.by TG accounts get developer single-player only.
        if (!account.isOffline && account.safeAccountType == "microsoft") {
            val token = account.safeAccessToken
            require(token.isNotBlank() && token != "0") {
                "Sesi Microsoft perlu diperbarui sebelum menjalankan TG Rust."
            }
            require(account.username.isNotBlank() && account.uuid.isNotBlank()) {
                "Profil Minecraft Microsoft belum lengkap."
            }
            val session = JSONObject()
                .put("name", account.username)
                .put("uuid", account.uuid)
                .put("access_token", token)
                .put("user_type", "msa")
            account.xuid?.takeIf { it.isNotBlank() }?.let { session.put("xuid", it) }
            launch.put("session", session)
        }

        val launchFile = File(root(context), "launch.json")
        check(launchFile.parentFile?.exists() == true || launchFile.parentFile?.mkdirs() == true) {
            "Folder internal TG Rust tidak dapat dibuat."
        }
        launchFile.writeText(launch.toString())

        val intent = Intent(context, android.app.NativeActivity::class.java)
        context.startActivity(intent)
    }
}
