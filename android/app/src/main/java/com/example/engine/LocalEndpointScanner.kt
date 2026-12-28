package com.example.engine

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class LocalEndpointStatus(
    val id: String,
    val label: String,
    val baseUrl: String,
    val openAiBaseUrl: String,
    val reachable: Boolean,
    val latencyMs: Long = 0L,
    val models: List<String> = emptyList(),
    val detail: String = ""
)

/**
 * Performs real, lightweight HTTP health checks against local Android / Termux / LAN servers:
 * - Ollama (`http://127.0.0.1:11434`)
 * - Termux OpenCode (`http://127.0.0.1:4096`)
 * - Custom / llama.cpp / LM Studio OpenAI-compatible localhost endpoint
 * Never returns fake connected status.
 */
class LocalEndpointScanner {

    private val client = OkHttpClient.Builder()
        .connectTimeout(2200, TimeUnit.MILLISECONDS)
        .readTimeout(2800, TimeUnit.MILLISECONDS)
        .build()

    suspend fun scanAll(
        openCodeUrl: String,
        ollamaUrl: String = "http://127.0.0.1:11434/v1",
        customLocalUrl: String = "http://127.0.0.1:8080/v1"
    ): List<LocalEndpointStatus> = withContext(Dispatchers.IO) {
        val cleanOllama = ollamaUrl.trim().trimEnd('/').removeSuffix("/v1")
        val cleanOpenCode = openCodeUrl.trim().trimEnd('/')
        val cleanCustom = customLocalUrl.trim().trimEnd('/')

        val results = mutableListOf<LocalEndpointStatus>()
        results.add(probeOllama(cleanOllama))
        results.add(probeOpenCode(cleanOpenCode))
        if (cleanCustom.isNotBlank() &&
            !cleanCustom.removeSuffix("/v1").equals(cleanOllama, ignoreCase = true) &&
            !cleanCustom.equals(cleanOpenCode, ignoreCase = true)
        ) {
            results.add(probeOpenAiLocal("local_server", "Localhost OpenAI-Compat", cleanCustom))
        }
        results
    }

    private fun probeOllama(rootUrl: String): LocalEndpointStatus {
        val start = System.currentTimeMillis()
        val openAiBase = "$rootUrl/v1"
        try {
            val req = Request.Builder().url("$rootUrl/api/tags").get().build()
            client.newCall(req).execute().use { res ->
                val latency = System.currentTimeMillis() - start
                val body = res.body?.string().orEmpty()
                if (res.isSuccessful) {
                    val models = mutableListOf<String>()
                    val obj = runCatching { JSONObject(body) }.getOrNull()
                    val arr = obj?.optJSONArray("models")
                    if (arr != null) {
                        for (i in 0 until arr.length()) {
                            val name = arr.getJSONObject(i).optString("name")
                            if (name.isNotBlank()) models.add(name)
                        }
                    }
                    return LocalEndpointStatus(
                        id = "ollama",
                        label = "Ollama (Local)",
                        baseUrl = rootUrl,
                        openAiBaseUrl = openAiBase,
                        reachable = true,
                        latencyMs = latency,
                        models = models.distinct(),
                        detail = if (models.isNotEmpty()) "${models.size} model(s) detected (${latency}ms)"
                        else "Running, no models pulled yet (${latency}ms)"
                    )
                }
            }
        } catch (_: Exception) {
            // Fall through to /v1/models check
        }
        return probeOpenAiLocal("ollama", "Ollama (Local)", openAiBase)
    }

    private fun probeOpenCode(rootUrl: String): LocalEndpointStatus {
        val start = System.currentTimeMillis()
        for (path in listOf("/api/info", "/global/health")) {
            try {
                val req = Request.Builder().url("$rootUrl$path").get().build()
                client.newCall(req).execute().use { res ->
                    val latency = System.currentTimeMillis() - start
                    if (res.isSuccessful) {
                        val obj = runCatching { JSONObject(res.body?.string().orEmpty()) }.getOrNull()
                        val ver = obj?.optString("version").orEmpty().ifBlank { "running" }
                        return LocalEndpointStatus(
                            id = "opencode_local",
                            label = "Termux OpenCode",
                            baseUrl = rootUrl,
                            openAiBaseUrl = rootUrl,
                            reachable = true,
                            latencyMs = latency,
                            detail = "Online ($ver, ${latency}ms)"
                        )
                    } else if (res.code == 401 || res.code == 403) {
                        return LocalEndpointStatus(
                            id = "opencode_local",
                            label = "Termux OpenCode",
                            baseUrl = rootUrl,
                            openAiBaseUrl = rootUrl,
                            reachable = true,
                            latencyMs = latency,
                            detail = "Reachable (auth required, HTTP ${res.code})"
                        )
                    }
                }
            } catch (_: Exception) {
                // continue
            }
        }
        return LocalEndpointStatus(
            id = "opencode_local",
            label = "Termux OpenCode",
            baseUrl = rootUrl,
            openAiBaseUrl = rootUrl,
            reachable = false,
            latencyMs = System.currentTimeMillis() - start,
            detail = "Not running on $rootUrl"
        )
    }

    private fun probeOpenAiLocal(id: String, label: String, baseUrl: String): LocalEndpointStatus {
        val start = System.currentTimeMillis()
        val clean = baseUrl.trimEnd('/')
        val candidates = if (clean.endsWith("/v1")) listOf("$clean/models") else listOf("$clean/v1/models", "$clean/models")
        var lastErr = "Not running"
        for (url in candidates) {
            try {
                val req = Request.Builder().url(url).get().build()
                client.newCall(req).execute().use { res ->
                    val latency = System.currentTimeMillis() - start
                    val body = res.body?.string().orEmpty()
                    if (res.isSuccessful) {
                        val models = mutableListOf<String>()
                        val obj = runCatching { JSONObject(body) }.getOrNull()
                        val arr = obj?.optJSONArray("data")
                        if (arr != null) {
                            for (i in 0 until arr.length()) {
                                val mid = arr.getJSONObject(i).optString("id")
                                if (mid.isNotBlank()) models.add(mid)
                            }
                        }
                        return LocalEndpointStatus(
                            id = id,
                            label = label,
                            baseUrl = clean,
                            openAiBaseUrl = url.removeSuffix("/models"),
                            reachable = true,
                            latencyMs = latency,
                            models = models.distinct(),
                            detail = if (models.isNotEmpty()) "${models.size} model(s) detected (${latency}ms)"
                            else "Online (${latency}ms)"
                        )
                    } else {
                        lastErr = "HTTP ${res.code}"
                    }
                }
            } catch (e: Exception) {
                lastErr = e.message?.take(60) ?: "Unreachable"
            }
        }
        return LocalEndpointStatus(
            id = id,
            label = label,
            baseUrl = clean,
            openAiBaseUrl = clean,
            reachable = false,
            latencyMs = System.currentTimeMillis() - start,
            detail = lastErr
        )
    }
}
