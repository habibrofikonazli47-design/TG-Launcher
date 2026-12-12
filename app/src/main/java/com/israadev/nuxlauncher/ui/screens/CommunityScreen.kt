package com.israadev.nuxlauncher.ui.screens

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.Image
import androidx.compose.material.icons.outlined.Mic
import androidx.compose.material.icons.outlined.Send
import androidx.compose.material.icons.outlined.VideoLibrary
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.core.content.ContextCompat
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import com.israadev.nuxlauncher.core.social.NuxSocialManager
import com.israadev.nuxlauncher.core.auth.AuthService
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONObject
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.MediaType.Companion.toMediaType
import java.util.concurrent.TimeUnit
import java.io.ByteArrayOutputStream
import java.io.File
import java.time.Instant
import java.time.Duration

private val CommunityBg = Color(0xFF0A0D14)
private val CommunityCard = Color(0xFF151B27)
private val CommunityAccent = Color(0xFF36A7FF)


private suspend fun uploadAndPublishStoryMedia(fileName: String, mime: String, bytes: ByteArray, type: String) {
    val token = NuxSocialManager.getAuthToken(forceRefresh = true)
        ?: throw Exception("Sesi login kedaluwarsa.")
    val ticketJson = AuthService.postApi(
        "/api/social/stories/upload",
        JSONObject().put("mimeType", mime).toString(),
        token
    ).getOrElse { throw it }
    val ticket = JSONObject(ticketJson)
    val uploadUrl = ticket.optString("uploadUrl")
    val storagePath = ticket.optString("storagePath")
    val maxBytes = ticket.optLong("maxBytes", 0L)
    if (uploadUrl.isBlank() || storagePath.isBlank() || bytes.isEmpty() || bytes.size.toLong() > maxBytes) {
        throw Exception("Data upload Story tidak valid atau ukuran file melewati batas.")
    }

    withContext(Dispatchers.IO) {
        val client = OkHttpClient.Builder()
            .callTimeout(3, TimeUnit.MINUTES)
            .build()
        val request = Request.Builder()
            .url(uploadUrl)
            .header("Content-Type", mime)
            .put(bytes.toRequestBody(mime.toMediaType()))
            .build()
        client.newCall(request).execute().use { response ->
            if (!response.isSuccessful) {
                throw Exception("Upload Firebase Storage gagal (HTTP ${response.code}).")
            }
        }
    }

    val payload = JSONObject().apply {
        put("type", type)
        put("storagePath", storagePath)
    }
    AuthService.postApi("/api/social/stories", payload.toString(), token).getOrElse { throw it }
}

@Composable
fun CommunityScreen(onNavigateBack: () -> Unit, modifier: Modifier = Modifier) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val posts = remember { mutableStateListOf<JSONObject>() }
    val stories = remember { mutableStateListOf<JSONObject>() }
    var canReply by remember { mutableStateOf(false) }
    var activeTab by remember { mutableStateOf("group") }
    var storyText by remember { mutableStateOf("") }
    var loading by remember { mutableStateOf(false) }
    var publishing by remember { mutableStateOf(false) }
    var isRecording by remember { mutableStateOf(false) }
    var voiceRecorder by remember { mutableStateOf<MediaRecorder?>(null) }
    var voiceFile by remember { mutableStateOf<File?>(null) }

    suspend fun reload() {
        loading = true
        try {
            val token = NuxSocialManager.getAuthToken(forceRefresh = true)
                ?: throw Exception("Silakan login ulang.")
            val groupResult = AuthService.getApi("/api/social/community", bearerToken = token)
            val groupJson = JSONObject(groupResult.getOrElse { throw it })
            canReply = groupJson.optBoolean("canReply", false)
            posts.clear()
            val postArray = groupJson.optJSONArray("posts")
            if (postArray != null) for (i in 0 until postArray.length()) {
                postArray.optJSONObject(i)?.let { posts.add(it) }
            }
            val storyResult = AuthService.getApi("/api/social/stories", bearerToken = token)
            val storyJson = JSONObject(storyResult.getOrElse { throw it })
            stories.clear()
            val storyArray = storyJson.optJSONArray("stories")
            if (storyArray != null) for (i in 0 until storyArray.length()) {
                storyArray.optJSONObject(i)?.let { stories.add(it) }
            }
        } catch (e: Exception) {
            Toast.makeText(context, e.message ?: "Komunitas gagal dimuat.", Toast.LENGTH_LONG).show()
        } finally {
            loading = false
        }
    }

    val mediaPicker = rememberLauncherForActivityResult(ActivityResultContracts.GetContent()) { uri: Uri? ->
        if (uri != null) scope.launch {
            publishing = true
            try {
                val mime = context.contentResolver.getType(uri)?.lowercase() ?: throw Exception("Format media tidak diketahui.")
                val expected = when {
                    mime.startsWith("image/") -> "photo"
                    mime.startsWith("video/") -> "video"
                    mime.startsWith("audio/") -> "voice"
                    else -> throw Exception("Pilih foto, video, atau audio yang didukung.")
                }
                val bytes: ByteArray = withContext(Dispatchers.IO) {
                    val stream = context.contentResolver.openInputStream(uri) ?: throw Exception("File tidak dapat dibaca.")
                    stream.use { input ->
                        val output = ByteArrayOutputStream()
                        val buffer = ByteArray(8192)
                        var total = 0
                        while (true) {
                            val count = input.read(buffer)
                            if (count < 0) break
                            total += count
                            val limit = when {
                                mime.startsWith("image/") -> 10 * 1024 * 1024
                                mime.startsWith("video/") -> 50 * 1024 * 1024
                                mime.startsWith("audio/") -> 15 * 1024 * 1024
                                else -> 0
                            }
                            if (total > limit) throw Exception("Ukuran media melewati batas: foto 10 MB, video 50 MB, audio 15 MB.")
                            output.write(buffer, 0, count)
                        }
                        output.toByteArray()
                    }
                }
                val fileName = (uri.lastPathSegment ?: "story-media").substringAfterLast('/')
                uploadAndPublishStoryMedia(fileName, mime, bytes, expected)
                storyText = ""
                reload()
                Toast.makeText(context, "Story berhasil diterbitkan dan akan hilang dalam 24 jam.", Toast.LENGTH_LONG).show()
            } catch (e: Exception) {
                Toast.makeText(context, e.message ?: "Upload Story gagal.", Toast.LENGTH_LONG).show()
            } finally {
                publishing = false
            }
        }
    }

    LaunchedEffect(Unit) { reload() }

    fun startVoiceRecording() {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            Toast.makeText(context, "Izin mikrofon belum diberikan.", Toast.LENGTH_LONG).show()
            return
        }
        try {
            val output = File(context.cacheDir, "tg-story-voice-${System.currentTimeMillis()}.m4a")
            val recorder = if (Build.VERSION.SDK_INT >= 31) MediaRecorder(context) else MediaRecorder()
            recorder.setAudioSource(MediaRecorder.AudioSource.MIC)
            recorder.setOutputFormat(MediaRecorder.OutputFormat.MPEG_4)
            recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AAC)
            recorder.setMaxDuration(60_000)
            recorder.setMaxFileSize(15L * 1024L * 1024L)
            recorder.setOutputFile(output.absolutePath)
            recorder.prepare()
            recorder.start()
            voiceFile = output
            voiceRecorder = recorder
            isRecording = true
        } catch (e: Exception) {
            voiceRecorder?.release()
            voiceRecorder = null
            isRecording = false
            Toast.makeText(context, e.message ?: "Perekaman suara gagal.", Toast.LENGTH_LONG).show()
        }
    }

    fun stopAndPublishVoice() {
        val recorder = voiceRecorder
        val file = voiceFile
        try {
            recorder?.stop()
        } catch (_: Exception) {
            Toast.makeText(context, "Rekaman terlalu singkat atau gagal.", Toast.LENGTH_LONG).show()
        } finally {
            recorder?.release()
            voiceRecorder = null
            isRecording = false
        }
        if (file != null && file.exists() && file.length() > 0L) scope.launch {
            publishing = true
            try {
                val bytes = withContext(Dispatchers.IO) { file.readBytes() }
                uploadAndPublishStoryMedia(file.name, "audio/mp4", bytes, "voice")
                reload()
                Toast.makeText(context, "Story suara berhasil diterbitkan.", Toast.LENGTH_LONG).show()
            } catch (e: Exception) {
                Toast.makeText(context, e.message ?: "Upload suara gagal.", Toast.LENGTH_LONG).show()
            } finally {
                publishing = false
                file.delete()
                voiceFile = null
            }
        } else {
            file?.delete()
            voiceFile = null
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            try { voiceRecorder?.stop() } catch (_: Exception) {}
            try { voiceRecorder?.release() } catch (_: Exception) {}
            voiceRecorder = null
            isRecording = false
        }
    }

    Column(
        modifier = modifier.fillMaxSize().background(CommunityBg).padding(12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
            IconButton(onClick = onNavigateBack) {
                Icon(Icons.AutoMirrored.Outlined.ArrowBack, contentDescription = "Kembali", tint = CommunityAccent)
            }
            Column(modifier = Modifier.weight(1f)) {
                Text("TG COMMUNITY", color = Color.White, fontWeight = FontWeight.Black, fontSize = 17.sp)
                Text("Grup publik • Chat • Stories", color = Color.LightGray, fontSize = 10.sp)
            }
            TextButton(onClick = { scope.launch { reload() } }, enabled = !loading) {
                Text(if (loading) "Memuat..." else "Refresh", color = CommunityAccent)
            }
        }
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(selected = activeTab == "group", onClick = { activeTab = "group" }, label = { Text("GRUP PUBLIK") })
            FilterChip(selected = activeTab == "stories", onClick = { activeTab = "stories" }, label = { Text("STORIES") })
        }
        Spacer(Modifier.height(8.dp))
        if (activeTab == "group") {
            Text(
                if (canReply) "Akun Premium aktif dapat membalas pesan grup." else "Mode Free: kamu dapat membaca pesan grup, tetapi tidak dapat membalas.",
                color = if (canReply) Color(0xFF79D8B0) else Color(0xFFFFC66D),
                fontSize = 11.sp
            )
            Spacer(Modifier.height(6.dp))
            if (posts.isEmpty() && !loading) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text("Belum ada pengumuman komunitas.", color = Color.LightGray)
                }
            } else LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(posts, key = { it.optString("id") }) { post ->
                    val postId = post.optString("id")
                    var replyText by remember(postId) { mutableStateOf("") }
                    Card(colors = CardDefaults.cardColors(containerColor = CommunityCard), shape = RoundedCornerShape(12.dp)) {
                        Column(Modifier.fillMaxWidth().padding(12.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Text(post.optString("authorName", "TG Launcher"), color = CommunityAccent, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                                if (post.optBoolean("isAdmin")) Text("ADMIN", color = Color(0xFF79D8B0), fontSize = 9.sp)
                            }
                            Spacer(Modifier.height(5.dp))
                            Text(post.optString("body"), color = Color.White, fontSize = 13.sp)
                            val replies = post.optJSONArray("replies")
                            if (replies != null && replies.length() > 0) {
                                Spacer(Modifier.height(8.dp))
                                for (i in 0 until replies.length()) {
                                    val item = replies.optJSONObject(i) ?: continue
                                    Text(item.optString("authorName") + ": " + item.optString("body"), color = Color(0xFFB8C5D6), fontSize = 11.sp)
                                }
                            }
                            if (canReply) {
                                Spacer(Modifier.height(8.dp))
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    OutlinedTextField(
                                        value = replyText, onValueChange = { replyText = it },
                                        modifier = Modifier.weight(1f), singleLine = true,
                                        placeholder = { Text("Tulis balasan...", fontSize = 11.sp) }
                                    )
                                    IconButton(onClick = {
                                        val message = replyText.trim()
                                        if (message.isNotEmpty()) scope.launch {
                                            val token = NuxSocialManager.getAuthToken(forceRefresh = true)
                                            val payload = JSONObject().put("postId", postId).put("message", message).toString()
                                            val result = AuthService.postApi("/api/social/community", payload, token)
                                            result.onSuccess { replyText = ""; reload() }
                                                .onFailure { Toast.makeText(context, it.message, Toast.LENGTH_LONG).show() }
                                        }
                                    }) { Icon(Icons.Outlined.Send, contentDescription = "Kirim balasan", tint = CommunityAccent) }
                                }
                            }
                        }
                    }
                }
            }
        } else {
            Card(colors = CardDefaults.cardColors(containerColor = CommunityCard), shape = RoundedCornerShape(12.dp)) {
                Column(Modifier.fillMaxWidth().padding(12.dp)) {
                    Text("BUAT STORY", color = Color.White, fontWeight = FontWeight.Bold)
                    Text("Story tersedia untuk Free dan Premium. Terhapus otomatis setelah 24 jam.", color = Color.LightGray, fontSize = 10.sp)
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(
                        value = storyText, onValueChange = { storyText = it.take(1000) },
                        modifier = Modifier.fillMaxWidth(), placeholder = { Text("Bagikan sesuatu...") },
                        minLines = 2, maxLines = 4
                    )
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
                        Button(enabled = !publishing && storyText.isNotBlank(), onClick = {
                            scope.launch {
                                publishing = true
                                try {
                                    val token = NuxSocialManager.getAuthToken(forceRefresh = true) ?: throw Exception("Silakan login ulang.")
                                    val payload = JSONObject().put("type", "text").put("text", storyText.trim()).toString()
                                    AuthService.postApi("/api/social/stories", payload, token).getOrElse { throw it }
                                    storyText = ""
                                    reload()
                                } catch (e: Exception) { Toast.makeText(context, e.message, Toast.LENGTH_LONG).show() }
                                finally { publishing = false }
                            }
                        }) { Text("Terbitkan teks") }
                        OutlinedButton(enabled = !publishing, onClick = { mediaPicker.launch("image/*") }) {
                            Icon(Icons.Outlined.Image, null); Text("Foto")
                        }
                        OutlinedButton(enabled = !publishing, onClick = { mediaPicker.launch("video/*") }) {
                            Icon(Icons.Outlined.VideoLibrary, null); Text("Video")
                        }
                        OutlinedButton(enabled = !publishing, onClick = { mediaPicker.launch("audio/*") }) {
                            Icon(Icons.Outlined.Mic, null); Text("Suara")
                        }
                    }
                    OutlinedButton(
                        enabled = !publishing,
                        onClick = { if (isRecording) stopAndPublishVoice() else startVoiceRecording() }
                    ) {
                        Icon(Icons.Outlined.Mic, contentDescription = null)
                        Text(if (isRecording) "Stop & unggah rekaman" else "Rekam suara (maks. 60 detik)")
                    }
                    if (publishing) LinearProgressIndicator(Modifier.fillMaxWidth())
                }
            }
            Spacer(Modifier.height(8.dp))
            if (stories.isEmpty() && !loading) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { Text("Belum ada Story aktif.", color = Color.LightGray) }
            } else LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(stories, key = { it.optString("id") }) { story ->
                    val type = story.optString("type")
                    val mediaUrl = story.optString("mediaUrl")
                    val expiry = runCatching { Duration.between(Instant.now(), Instant.parse(story.optString("expiresAt"))).toHours().coerceAtLeast(0) }.getOrDefault(0)
                    Card(colors = CardDefaults.cardColors(containerColor = CommunityCard), shape = RoundedCornerShape(12.dp)) {
                        Column(Modifier.fillMaxWidth().padding(12.dp)) {
                            Text(story.optString("username", "TG Player"), color = CommunityAccent, fontWeight = FontWeight.Bold)
                            if (story.optString("text").isNotBlank()) Text(story.optString("text"), color = Color.White)
                            if (mediaUrl.isNotBlank()) {
                                if (type == "photo") AsyncImage(model = mediaUrl, contentDescription = "Story foto", modifier = Modifier.fillMaxWidth().heightIn(max = 220.dp).clip(RoundedCornerShape(8.dp)))
                                else Text("Buka Story $type", color = CommunityAccent, modifier = Modifier.clickable {
                                    runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(mediaUrl))) }
                                }.padding(vertical = 8.dp))
                            }
                            Text("Kedaluwarsa dalam sekitar $expiry jam", color = Color.Gray, fontSize = 10.sp)
                        }
                    }
                }
            }
        }
    }
}
