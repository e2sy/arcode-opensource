package com.example.engine

import android.content.Context
import android.net.Uri
import android.os.StatFs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.OkHttpClient
import okhttp3.Request
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

data class LocalModelSpec(
    val id: String,
    val displayName: String,
    val fileName: String,
    val downloadUrl: String,
    val approxSizeBytes: Long,
    val minValidBytes: Long,
    val recommendedRamGb: Int,
    val summary: String,
    val badge: String
)

data class InstalledLocalModel(
    val id: String,
    val displayName: String,
    val fileName: String,
    val absolutePath: String,
    val sizeBytes: Long,
    val isCustomImport: Boolean
)

data class ModelDownloadProgress(
    val modelId: String = "",
    val state: String = "idle", // idle | downloading | verifying | ready | cancelled | error
    val bytesDownloaded: Long = 0L,
    val totalBytes: Long = 0L,
    val speedBytesPerSec: Long = 0L,
    val errorMessage: String = ""
) {
    val fraction: Float
        get() = if (totalBytes > 0L) (bytesDownloaded.toFloat() / totalBytes.toFloat()).coerceIn(0f, 1f) else 0f
}

object LocalModelCatalog {
    /**
     * Authentic, unauthenticated open-weights LiteRT-LM models from Hugging Face `litert-community`.
     * All run on CPU and GPU backends with litertlm-android 0.18.0+.
     * Never bundled in APK assets — downloaded on demand into app-specific filesDir.
     */
    val builtIn: List<LocalModelSpec> = listOf(
        LocalModelSpec(
            id = "gemma3-1b-it",
            displayName = "Gemma 3 1B IT (Compact)",
            fileName = "Gemma3-1B-IT_multi-prefill-seq_q4_ekv4096.litertlm",
            downloadUrl = "https://huggingface.co/litert-community/Gemma3-1B-IT/resolve/main/Gemma3-1B-IT_multi-prefill-seq_q4_ekv4096.litertlm",
            approxSizeBytes = 584_417_280L,
            minValidBytes = 100L * 1024L * 1024L,
            recommendedRamGb = 4,
            summary = "Compact ~584 MB instruction-tuned Gemma 3 model (4K context) for fast offline chat and quick edits.",
            badge = "COMPACT"
        ),
        LocalModelSpec(
            id = "qwen3-0.6b",
            displayName = "Qwen3 0.6B (Fast Offline)",
            fileName = "Qwen3-0.6B.litertlm",
            downloadUrl = "https://huggingface.co/litert-community/Qwen3-0.6B/resolve/main/Qwen3-0.6B.litertlm",
            approxSizeBytes = 614L * 1024L * 1024L,
            minValidBytes = 100L * 1024L * 1024L,
            recommendedRamGb = 4,
            summary = "Lightweight ~614 MB offline model for quick coding help on phones and tablets. Zero API key or login.",
            badge = "FAST"
        ),
        LocalModelSpec(
            id = "qwen3-1.7b",
            displayName = "Qwen3 1.7B (Balanced)",
            fileName = "Qwen3_1.7B.litertlm",
            downloadUrl = "https://huggingface.co/litert-community/Qwen3-1.7B/resolve/main/Qwen3_1.7B.litertlm",
            approxSizeBytes = 1674L * 1024L * 1024L,
            minValidBytes = 400L * 1024L * 1024L,
            recommendedRamGb = 6,
            summary = "Balanced ~1.63 GB dynamic INT8 model (4K context) for stronger offline reasoning and code generation.",
            badge = "BALANCED"
        ),
        LocalModelSpec(
            id = "gemma-4-e2b-it",
            displayName = "Gemma 4 E2B IT (Coding)",
            fileName = "gemma-4-E2B-it.litertlm",
            downloadUrl = "https://huggingface.co/litert-community/gemma-4-E2B-it-litert-lm/resolve/main/gemma-4-E2B-it.litertlm",
            approxSizeBytes = 2580L * 1024L * 1024L,
            minValidBytes = 500L * 1024L * 1024L,
            recommendedRamGb = 6,
            summary = "Higher quality ~2.58 GB instruction-tuned coding model with CPU & GPU support via LiteRT-LM.",
            badge = "RECOMMENDED"
        ),
        LocalModelSpec(
            id = "qwen2.5-coder-3b",
            displayName = "Qwen2.5-Coder 3B (Code)",
            fileName = "Qwen2.5_Coder_3B_It.litertlm",
            downloadUrl = "https://huggingface.co/litert-community/Qwen2.5-Coder-3B-Instruct/resolve/main/Qwen2.5_Coder_3B_It.litertlm",
            approxSizeBytes = 3400L * 1024L * 1024L,
            minValidBytes = 1000L * 1024L * 1024L,
            recommendedRamGb = 8,
            summary = "Larger ~3.4 GB coding-focused open-weights model for devices with 8 GB+ RAM via LiteRT-LM.",
            badge = "CODING"
        )
    )

    fun findById(id: String): LocalModelSpec? = builtIn.firstOrNull { it.id == id }
    fun findByFileName(name: String): LocalModelSpec? = builtIn.firstOrNull { it.fileName.equals(name, ignoreCase = true) }

    fun formatBytes(bytes: Long): String {
        if (bytes < 1024L) return "$bytes B"
        val kb = bytes / 1024.0
        if (kb < 1024.0) return String.format("%.1f KB", kb)
        val mb = kb / 1024.0
        if (mb < 1024.0) return String.format("%.1f MB", mb)
        return String.format("%.2f GB", mb / 1024.0)
    }
}

/**
 * Manages real on-device LiteRT-LM model files inside app-private storage (`filesDir/litert_models/`).
 * Supports resumable HTTPS downloads, free-space checks, size verification, SAF import, and deletion.
 */
class LocalModelManager(private val context: Context) {

    val modelsDir: File = File(context.filesDir, "litert_models").apply { mkdirs() }

    private val client = OkHttpClient.Builder()
        .connectTimeout(25, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    private val activeCall = AtomicReference<Call?>(null)
    @Volatile
    private var cancelRequested = false

    private val _downloadProgress = MutableStateFlow(ModelDownloadProgress())
    val downloadProgress: StateFlow<ModelDownloadProgress> = _downloadProgress.asStateFlow()

    private val _installedModels = MutableStateFlow<List<InstalledLocalModel>>(emptyList())
    val installedModels: StateFlow<List<InstalledLocalModel>> = _installedModels.asStateFlow()

    fun refreshInstalled(): List<InstalledLocalModel> {
        val found = mutableListOf<InstalledLocalModel>()
        val scanDirs = listOf(modelsDir, context.filesDir)
        val seenPaths = mutableSetOf<String>()
        for (dir in scanDirs) {
            if (!dir.exists() || !dir.isDirectory) continue
            dir.listFiles()?.forEach { file ->
                if (!file.isFile) return@forEach
                val lower = file.name.lowercase()
                if (!lower.endsWith(".litertlm") && !lower.endsWith(".task")) return@forEach
                if (file.length() < 1024L * 1024L) return@forEach
                val abs = file.absolutePath
                if (!seenPaths.add(abs)) return@forEach
                val spec = LocalModelCatalog.findByFileName(file.name)
                found.add(
                    InstalledLocalModel(
                        id = spec?.id ?: "custom:${file.name}",
                        displayName = spec?.displayName ?: file.name.substringBeforeLast('.'),
                        fileName = file.name,
                        absolutePath = abs,
                        sizeBytes = file.length(),
                        isCustomImport = spec == null
                    )
                )
            }
        }
        val sorted = found.sortedBy { it.isCustomImport }
        _installedModels.value = sorted
        return sorted
    }

    fun availableStorageBytes(): Long = runCatching {
        modelsDir.mkdirs()
        val stat = StatFs(modelsDir.absolutePath)
        stat.availableBytes
    }.getOrDefault(0L)

    fun totalUsedBytes(): Long = refreshInstalled().sumOf { it.sizeBytes }

    fun cancelDownload() {
        cancelRequested = true
        activeCall.getAndSet(null)?.cancel()
    }

    suspend fun downloadModel(spec: LocalModelSpec): Result<InstalledLocalModel> = withContext(Dispatchers.IO) {
        modelsDir.mkdirs()
        cancelRequested = false
        val targetFile = File(modelsDir, spec.fileName)
        val partFile = File(modelsDir, "${spec.fileName}.part")

        if (targetFile.exists() && targetFile.length() >= spec.minValidBytes) {
            val installed = refreshInstalled().firstOrNull { it.absolutePath == targetFile.absolutePath }
                ?: InstalledLocalModel(spec.id, spec.displayName, spec.fileName, targetFile.absolutePath, targetFile.length(), false)
            _downloadProgress.value = ModelDownloadProgress(spec.id, "ready", targetFile.length(), targetFile.length())
            return@withContext Result.success(installed)
        }

        val existingBytes = if (partFile.exists()) partFile.length() else 0L
        val freeBytes = availableStorageBytes()
        val requiredFree = (spec.approxSizeBytes - existingBytes).coerceAtLeast(50L * 1024L * 1024L) + 100L * 1024L * 1024L
        if (freeBytes in 1 until requiredFree) {
            val msg = "Not enough storage: need ~${LocalModelCatalog.formatBytes(requiredFree)} free, have ${LocalModelCatalog.formatBytes(freeBytes)}."
            _downloadProgress.value = ModelDownloadProgress(spec.id, "error", existingBytes, spec.approxSizeBytes, errorMessage = msg)
            return@withContext Result.failure(IllegalStateException(msg))
        }

        _downloadProgress.value = ModelDownloadProgress(
            modelId = spec.id,
            state = "downloading",
            bytesDownloaded = existingBytes,
            totalBytes = spec.approxSizeBytes
        )

        try {
            val reqBuilder = Request.Builder()
                .url(spec.downloadUrl)
                .header("User-Agent", "Arcode-Android/1.0")
            if (existingBytes > 0L) {
                reqBuilder.header("Range", "bytes=$existingBytes-")
            }
            val call = client.newCall(reqBuilder.build())
            activeCall.set(call)

            call.execute().use { res ->
                if (!res.isSuccessful && res.code != 206) {
                    if (res.code == 416 && partFile.exists()) {
                        partFile.delete()
                    }
                    val msg = "Download failed (HTTP ${res.code} ${res.message})."
                    _downloadProgress.value = ModelDownloadProgress(spec.id, "error", 0L, spec.approxSizeBytes, errorMessage = msg)
                    return@withContext Result.failure(IllegalStateException(msg))
                }

                val isResume = res.code == 206 && existingBytes > 0L
                val body = res.body ?: error("Empty response body from Hugging Face.")
                val contentLen = body.contentLength()
                val totalExpected = when {
                    isResume && contentLen > 0 -> existingBytes + contentLen
                    contentLen > 0 -> contentLen
                    else -> spec.approxSizeBytes
                }

                var downloaded = if (isResume) existingBytes else 0L
                val buf = ByteArray(64 * 1024)
                var lastEmitTime = System.currentTimeMillis()
                var bytesSinceEmit = 0L

                FileOutputStream(partFile, isResume).use { out ->
                    body.byteStream().use { input ->
                        while (true) {
                            if (cancelRequested) {
                                _downloadProgress.value = ModelDownloadProgress(
                                    modelId = spec.id,
                                    state = "cancelled",
                                    bytesDownloaded = downloaded,
                                    totalBytes = totalExpected
                                )
                                return@withContext Result.failure(IllegalStateException("Download cancelled. Resume anytime."))
                            }
                            val read = input.read(buf)
                            if (read == -1) break
                            out.write(buf, 0, read)
                            downloaded += read
                            bytesSinceEmit += read
                            val now = System.currentTimeMillis()
                            if (now - lastEmitTime >= 250L) {
                                val dt = (now - lastEmitTime).coerceAtLeast(1L)
                                val speed = (bytesSinceEmit * 1000L) / dt
                                _downloadProgress.value = ModelDownloadProgress(
                                    modelId = spec.id,
                                    state = "downloading",
                                    bytesDownloaded = downloaded,
                                    totalBytes = totalExpected,
                                    speedBytesPerSec = speed
                                )
                                lastEmitTime = now
                                bytesSinceEmit = 0L
                            }
                        }
                        out.flush()
                    }
                }

                _downloadProgress.value = ModelDownloadProgress(
                    modelId = spec.id,
                    state = "verifying",
                    bytesDownloaded = downloaded,
                    totalBytes = totalExpected
                )

                if (downloaded < spec.minValidBytes) {
                    val msg = "Downloaded file too small (${LocalModelCatalog.formatBytes(downloaded)}). Expected at least ${LocalModelCatalog.formatBytes(spec.minValidBytes)}."
                    partFile.delete()
                    _downloadProgress.value = ModelDownloadProgress(spec.id, "error", downloaded, totalExpected, errorMessage = msg)
                    return@withContext Result.failure(IllegalStateException(msg))
                }
                if (contentLen > 0L && downloaded < totalExpected) {
                    val msg = "Incomplete download (${LocalModelCatalog.formatBytes(downloaded)} / ${LocalModelCatalog.formatBytes(totalExpected)}). Tap Download to resume."
                    _downloadProgress.value = ModelDownloadProgress(spec.id, "error", downloaded, totalExpected, errorMessage = msg)
                    return@withContext Result.failure(IllegalStateException(msg))
                }

                if (targetFile.exists()) targetFile.delete()
                if (!partFile.renameTo(targetFile)) {
                    partFile.copyTo(targetFile, overwrite = true)
                    partFile.delete()
                }

                val list = refreshInstalled()
                val installed = list.first { it.absolutePath == targetFile.absolutePath }
                _downloadProgress.value = ModelDownloadProgress(
                    modelId = spec.id,
                    state = "ready",
                    bytesDownloaded = installed.sizeBytes,
                    totalBytes = installed.sizeBytes
                )
                Result.success(installed)
            }
        } catch (e: Exception) {
            if (cancelRequested) {
                _downloadProgress.value = ModelDownloadProgress(
                    modelId = spec.id,
                    state = "cancelled",
                    bytesDownloaded = if (partFile.exists()) partFile.length() else 0L,
                    totalBytes = spec.approxSizeBytes
                )
                Result.failure(IllegalStateException("Download cancelled. Partial file kept for resume."))
            } else {
                val msg = e.message ?: "Download failed."
                _downloadProgress.value = ModelDownloadProgress(
                    modelId = spec.id,
                    state = "error",
                    bytesDownloaded = if (partFile.exists()) partFile.length() else 0L,
                    totalBytes = spec.approxSizeBytes,
                    errorMessage = msg
                )
                Result.failure(e)
            }
        } finally {
            activeCall.set(null)
        }
    }

    suspend fun importModelFromUri(uri: Uri, rawName: String): Result<InstalledLocalModel> = withContext(Dispatchers.IO) {
        runCatching {
            modelsDir.mkdirs()
            val safeName = rawName.trim()
                .replace(Regex("[^A-Za-z0-9._-]"), "_")
                .ifBlank { "imported-model.litertlm" }
            val finalName = if (safeName.lowercase().endsWith(".litertlm") || safeName.lowercase().endsWith(".task")) {
                safeName
            } else "$safeName.litertlm"
            val dest = File(modelsDir, finalName)
            val tmp = File(modelsDir, "$finalName.part")
            context.contentResolver.openInputStream(uri)?.use { input ->
                FileOutputStream(tmp).use { out ->
                    input.copyTo(out, bufferSize = 64 * 1024)
                }
            } ?: error("Could not open selected model file.")
            if (tmp.length() < 1024L * 1024L) {
                tmp.delete()
                error("Selected file is too small to be a valid LiteRT-LM model.")
            }
            if (dest.exists()) dest.delete()
            if (!tmp.renameTo(dest)) {
                tmp.copyTo(dest, overwrite = true)
                tmp.delete()
            }
            refreshInstalled().first { it.absolutePath == dest.absolutePath }
        }
    }

    fun deleteModel(absolutePath: String): Boolean {
        val file = File(absolutePath)
        val ok = if (file.exists() && file.canonicalPath.startsWith(context.filesDir.canonicalPath)) {
            file.delete()
        } else false
        refreshInstalled()
        return ok
    }

    fun computeSha256Prefix(filePath: String): String = runCatching {
        val md = MessageDigest.getInstance("SHA-256")
        File(filePath).inputStream().use { input ->
            val buf = ByteArray(64 * 1024)
            var readCount = 0
            while (readCount < 16 * 1024 * 1024) {
                val r = input.read(buf)
                if (r <= 0) break
                md.update(buf, 0, r)
                readCount += r
            }
        }
        md.digest().take(8).joinToString("") { "%02x".format(it) }
    }.getOrDefault("")
}
