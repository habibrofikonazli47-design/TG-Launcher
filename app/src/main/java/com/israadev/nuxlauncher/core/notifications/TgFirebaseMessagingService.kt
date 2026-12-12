package com.israadev.nuxlauncher.core.notifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import com.israadev.nuxlauncher.MainActivity
import com.israadev.nuxlauncher.R
import com.israadev.nuxlauncher.core.social.NuxSocialManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlin.random.Random

class TgFirebaseMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        super.onNewToken(token)
        CoroutineScope(SupervisorJob() + Dispatchers.IO).launch {
            NuxSocialManager.registerDeviceToken(token)
        }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        super.onMessageReceived(message)
        val title = message.notification?.title ?: message.data["title"] ?: "TG Launcher"
        val body = message.notification?.body ?: message.data["body"] ?: "Ada notifikasi baru."
        showNotification(this, title, body, message.data["type"] ?: "announcement")
    }

    companion object {
        const val CHANNEL_ID = "tg_launcher_social"

        fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
                val channel = NotificationChannel(CHANNEL_ID, "TG Launcher", NotificationManager.IMPORTANCE_DEFAULT).apply {
                    description = "Notifikasi chat, komunitas, dan pembaruan TG Launcher"
                    enableVibration(true)
                }
                manager.createNotificationChannel(channel)
            }
        }

        fun showNotification(context: Context, title: String, body: String, type: String) {
            ensureChannel(context)
            val intent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra("tg_notification_type", type)
            }
            val pending = PendingIntent.getActivity(
                context, type.hashCode(), intent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
            val notification = NotificationCompat.Builder(context, CHANNEL_ID)
                .setSmallIcon(R.drawable.tg_launcher_icon)
                .setContentTitle(title)
                .setContentText(body)
                .setStyle(NotificationCompat.BigTextStyle().bigText(body))
                .setContentIntent(pending)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_DEFAULT)
                .build()
            try {
                NotificationManagerCompat.from(context).notify(Random.nextInt(1, Int.MAX_VALUE), notification)
            } catch (_: SecurityException) {
                // Android 13+ notification permission was not granted.
            }
        }
    }
}
