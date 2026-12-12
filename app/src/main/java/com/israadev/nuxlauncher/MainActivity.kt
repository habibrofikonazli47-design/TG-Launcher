package com.israadev.nuxlauncher

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.os.Environment
import android.provider.Settings
import android.view.View
import android.view.WindowManager
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.remember
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.israadev.nuxlauncher.core.account.AccountManager
import com.israadev.nuxlauncher.core.auth.AuthService
import com.israadev.nuxlauncher.core.instance.InstanceManager
import com.israadev.nuxlauncher.core.network.RemoteLauncherConfig
import com.israadev.nuxlauncher.core.mods.NuxAddonImportManager
import com.israadev.nuxlauncher.core.mods.PendingAddonImport
import com.israadev.nuxlauncher.core.settings.SettingsManager
import com.israadev.nuxlauncher.core.update.UpdateManager
import com.google.firebase.messaging.FirebaseMessaging
import com.israadev.nuxlauncher.core.notifications.TgFirebaseMessagingService
import com.israadev.nuxlauncher.core.social.NuxSocialManager
import com.israadev.nuxlauncher.core.update.AndroidUpdateInfo
import com.israadev.nuxlauncher.ui.screens.AuthScreen
import com.israadev.nuxlauncher.ui.screens.DashboardScreen
import com.israadev.nuxlauncher.ui.theme.NuxColors
import com.israadev.nuxlauncher.ui.theme.NuxResponsiveTheme

class MainActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        hideSystemBars()
        checkAndRequestStoragePermissions()

        handleIncomingAddonIntent(intent)

        // Initialize core engines
        AccountManager.init(this)
        InstanceManager.init(this)
        SettingsManager.init(this)
        com.israadev.nuxlauncher.core.lang.NuxLanguageManager.init(this)
        com.israadev.nuxlauncher.core.device.PhysicalMouseChecker.initChecker(this)
        com.israadev.nuxlauncher.core.controls.ControlLayoutManager.init(this)
        com.israadev.nuxlauncher.core.renderer.NuxRendererPluginManager.scanPlugins(this)
        com.israadev.nuxlauncher.core.social.NuxVoiceManager.init(this)
        com.israadev.nuxlauncher.core.crash.CrashManager.checkAndNotify(this)

        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(this, arrayOf(Manifest.permission.RECORD_AUDIO), 1002)
        }

        setContent {
            val launcherUser by AccountManager.launcherUser.collectAsState()
            val remoteConfig by RemoteLauncherConfig.config.collectAsState()

            LaunchedEffect(launcherUser?.uid) {
                if (launcherUser != null) {
                    Log.i("TgFcmDiag", "Login state detected; starting FCM registration")
                    TgFirebaseMessagingService.ensureChannel(this@MainActivity)
                    if (Build.VERSION.SDK_INT >= 33 &&
                        ContextCompat.checkSelfPermission(this@MainActivity, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
                    ) {
                        ActivityCompat.requestPermissions(this@MainActivity, arrayOf(Manifest.permission.POST_NOTIFICATIONS), 1003)
                    }
                    FirebaseMessaging.getInstance().token
                        .addOnSuccessListener { fcmToken ->
                            Log.i("TgFcmDiag", "FCM token retrieved; forwarding registration (token hidden)")
                            lifecycleScope.launch { NuxSocialManager.registerDeviceToken(fcmToken) }
                        }
                        .addOnFailureListener { error ->
                            Log.w("TgFcmDiag", "FCM token retrieval failed: ${error.javaClass.simpleName}")
                        }
                } else {
                    Log.i("TgFcmDiag", "No launcher user; FCM registration deferred until login")
                }
            }

            var pendingUpdate by remember { mutableStateOf<AndroidUpdateInfo?>(null) }
            var isDownloadingUpdate by remember { mutableStateOf(false) }
            var updateDownloadError by remember { mutableStateOf<String?>(null) }

            // Ambil konfigurasi fitur dan kebijakan TG Launcher dari admin panel.
            LaunchedEffect(Unit) {
                if (RemoteLauncherConfig.refresh()) {
                    val adminDefaultRam = RemoteLauncherConfig.config.value
                        ?.optJSONObject("game")?.optInt("defaultMemoryMb", 2048) ?: 2048
                    SettingsManager.applyAdminDefaultRam(this@MainActivity, adminDefaultRam)
                }
            }

            // Periksa update setiap aplikasi dibuka. Update biasa menampilkan dialog
            // yang bisa ditutup; update wajib tidak bisa dilewati.
            LaunchedEffect(Unit) {
                UpdateManager.checkForUpdate(this@MainActivity).onSuccess { info ->
                    if (info.isUpdateAvailable) pendingUpdate = info
                }
            }

            // Pengguna yang sudah login (baik Free maupun Premium) langsung masuk ke Dashboard
            val isLoggedIn = launcherUser != null

            NuxResponsiveTheme {
                MaterialTheme {
                    Surface(
                        modifier = Modifier.fillMaxSize(),
                        color = NuxColors.Background
                    ) {
                        androidx.compose.foundation.layout.Box(modifier = Modifier.fillMaxSize()) {
                            if (isLoggedIn) {
                                DashboardScreen()
                            } else {
                                AuthScreen(
                                    onAuthSuccess = {
                                        // Sesi telah tersimpan di AccountManager, state compose otomatis ter-update
                                    }
                                )
                            }

                            if (RemoteLauncherConfig.maintenanceEnabled(remoteConfig)) {
                                AlertDialog(
                                    onDismissRequest = { /* maintenance dikendalikan admin */ },
                                    title = { Text("TG Launcher sedang maintenance") },
                                    text = { Text(RemoteLauncherConfig.text(remoteConfig, "general", "maintenanceMessage", "Layanan sedang dalam pemeliharaan. Silakan coba lagi nanti.")) },
                                    confirmButton = { Button(onClick = { /* dialog tidak dapat ditutup selama maintenance */ }, enabled = false) { Text("Maintenance aktif") } }
                                )
                            }

                            pendingUpdate?.let { update ->
                                AlertDialog(
                                    onDismissRequest = {
                                        if (!update.isMandatory && !isDownloadingUpdate) pendingUpdate = null
                                    },
                                    title = {
                                        Text(if (update.isMandatory) "Pembaruan TG Launcher wajib" else "Pembaruan TG Launcher tersedia")
                                    },
                                    text = {
                                        Text(
                                            "Versi terbaru tersedia: ${update.version}\\n" +
                                            "Versi terpasang: ${update.localVersion}\\n" +
                                            (if (update.fileSize > 0) "Ukuran APK: ${android.text.format.Formatter.formatShortFileSize(this@MainActivity, update.fileSize)}\\n" else "") +
                                            "\\n${update.changelog}\\n\\n" +
                                            if (update.isMandatory) "Pembaruan ini wajib dipasang untuk melanjutkan." else "Pasang sekarang untuk menggunakan versi terbaru."
                                        )
                                        updateDownloadError?.let { error ->
                                            Text(
                                                text = "Gagal: $error",
                                                color = androidx.compose.ui.graphics.Color(0xFFD32F2F)
                                            )
                                        }
                                    },
                                    confirmButton = {
                                        Button(
                                            enabled = !isDownloadingUpdate,
                                            onClick = {
                                                if (!isDownloadingUpdate) {
                                                    isDownloadingUpdate = true
                                                    updateDownloadError = null
                                                    lifecycleScope.launch {
                                                        val result = UpdateManager.downloadAndInstall(this@MainActivity, update)
                                                        isDownloadingUpdate = false
                                                        result.onFailure { error ->
                                                            updateDownloadError = error.message ?: "Gagal mengunduh pembaruan."
                                                        }
                                                    }
                                                }
                                            }
                                        ) {
                                            Text(if (isDownloadingUpdate) "Mengunduh & Memasang..." else "Unduh & Pasang")
                                        }
                                    },
                                    dismissButton = if (update.isMandatory) null else ({
                                        Button(onClick = { pendingUpdate = null }, enabled = !isDownloadingUpdate) {
                                            Text("Nanti")
                                        }
                                    })
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    override fun onResume() {
        super.onResume()
        syncAccountEntitlements()
        lifecycleScope.launch { RemoteLauncherConfig.refresh() }
        registerFcmTokenIfLoggedIn("app_resume")
        hideSystemBars()
        // Re-init instances in case storage permission was just granted
        InstanceManager.init(this)
        com.israadev.nuxlauncher.core.renderer.NuxRendererPluginManager.scanPlugins(this)
        com.israadev.nuxlauncher.core.crash.CrashManager.checkAndNotify(this)
        com.israadev.nuxlauncher.core.social.NuxSocialManager.setInGame(false)
        com.israadev.nuxlauncher.core.social.NuxSocialManager.onAppForeground()
    }

    /**
     * Retry FCM registration whenever the app returns to foreground.
     * This covers cases where the first login-time attempt ran before the
     * persisted launcher session or Firebase token was ready. Never log tokens.
     */
    private fun registerFcmTokenIfLoggedIn(trigger: String) {
        lifecycleScope.launch {
            val user = AccountManager.getActiveUser()
            if (user == null) {
                Log.i("TgFcmDiag", "FCM registration deferred; no active user ($trigger)")
                return@launch
            }
            TgFirebaseMessagingService.ensureChannel(this@MainActivity)
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { fcmToken ->
                    if (fcmToken.isNullOrBlank()) {
                        Log.w("TgFcmDiag", "FCM token is blank ($trigger)")
                    } else {
                        Log.i("TgFcmDiag", "FCM token available; retrying device registration ($trigger)")
                        lifecycleScope.launch { NuxSocialManager.registerDeviceToken(fcmToken) }
                    }
                }
                .addOnFailureListener { error ->
                    Log.w("TgFcmDiag", "FCM token retrieval failed ($trigger): ${error.javaClass.simpleName}")
                }
        }
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            hideSystemBars()
        }
    }

    override fun onStop() {
        super.onStop()
        com.israadev.nuxlauncher.core.social.NuxVoiceManager.keepAliveInBackground()
        com.israadev.nuxlauncher.core.social.NuxSocialManager.onAppBackground()
    }

    override fun onDestroy() {
        super.onDestroy()
        com.israadev.nuxlauncher.core.skin.OfflineSkinServerManager.stopServer()
        com.israadev.nuxlauncher.core.social.NuxSocialManager.onAppBackground()
    }

    // Refresh server-side Free/Premium entitlements whenever the launcher returns
    // to foreground so Admin Panel changes take effect without logout/reinstall.
    private fun syncAccountEntitlements() {
        lifecycleScope.launch {
            val savedUser = AccountManager.getActiveUser() ?: return@launch
            val refreshedToken = AuthService.refreshIdToken(savedUser.refreshToken)
            val tokenUser = if (!refreshedToken.isNullOrBlank()) savedUser.copy(idToken = refreshedToken) else savedUser
            val syncedUser = AuthService.syncEntitlements(tokenUser, this@MainActivity)
            if (syncedUser.tier == "blocked") {
                AccountManager.logout(this@MainActivity)
            } else {
                AccountManager.saveAuthUser(this@MainActivity, syncedUser)
            }
        }
    }

    private fun hideSystemBars() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val insetsController = WindowCompat.getInsetsController(window, window.decorView)
        insetsController.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        insetsController.hide(WindowInsetsCompat.Type.systemBars())

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val params = window.attributes
            params.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            window.clearFlags(WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN)
            window.addFlags(WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN)
            window.attributes = params
        }

        @Suppress("DEPRECATION")
        window.decorView.systemUiVisibility = (
            View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY
            or View.SYSTEM_UI_FLAG_LAYOUT_STABLE
            or View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION
            or View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
            or View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
            or View.SYSTEM_UI_FLAG_FULLSCREEN
        )
    }

    private fun checkAndRequestStoragePermissions() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            if (!Environment.isExternalStorageManager()) {
                try {
                    val intent = Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION).apply {
                        data = Uri.parse("package:$packageName")
                    }
                    startActivity(intent)
                } catch (e: Exception) {
                    val intent = Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION)
                    startActivity(intent)
                }
            }
        } else {
            val permissions = arrayOf(
                Manifest.permission.READ_EXTERNAL_STORAGE,
                Manifest.permission.WRITE_EXTERNAL_STORAGE
            )
            val needed = permissions.filter {
                ContextCompat.checkSelfPermission(this, it) != PackageManager.PERMISSION_GRANTED
            }
            if (needed.isNotEmpty()) {
                ActivityCompat.requestPermissions(this, needed.toTypedArray(), 1001)
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingAddonIntent(intent)
    }

    private fun handleIncomingAddonIntent(intent: Intent?) {
        if (intent == null) return
        val uri = intent.data ?: (if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM)
        }) ?: return

        val aliasClass = intent.component?.className
        val fileName = NuxAddonImportManager.getFileName(this, uri)
        val resolvedType = NuxAddonImportManager.resolveTypeFromAliasOrFile(this, uri, aliasClass)

        NuxAddonImportManager.setPendingImport(
            PendingAddonImport(
                uri = uri,
                fileName = fileName,
                suggestedType = resolvedType
            )
        )
    }
}
