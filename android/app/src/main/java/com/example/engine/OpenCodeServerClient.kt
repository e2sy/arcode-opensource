package com.example.engine

import android.util.Base64
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class OpenCodeHealth(
    val connected: Boolean,
    val url: String,
    val version: String = "",
    val latencyMs: Long = 0,
    val detail: String = ""
)

/**
 * Real authenticated client for an external OpenCode server (local Termux `opencode serve`
 * or private remote host), matching the API contract in packaging/stock-engine-service.js
 * and src/desktop/out/renderer/assets/main-*.js.
 */
class OpenCodeServerClient {

    private val client = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(90, TimeUnit.SECONDS)
        .build()

    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private fun authHeader(username: String, password: String): String? {
        if (password.isBlank()) return null
        val user = username.ifBlank { "opencode" }
        val token = Base64.encodeToString("$user:$password".toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        return "Basic $token"
    }

    private fun Request.Builder.withAuth(username: String, password: String): Request.Builder {
        authHeader(username, password)?.let { header("Authorization", it) }
        return this
    }

    suspend fun probe(baseUrl: String, username: String, password: String): OpenCodeHealth =
        withContext(Dispatchers.IO) {
            val clean = baseUrl.trim().trimEnd('/')
            if (clean.isEmpty()) {
                return@withContext OpenCodeHealth(false, clean, detail = "Server URL is empty.")
            }
            val start = System.currentTimeMillis()
            val candidates = listOf("/api/info", "/global/health", "/config")
            var lastErr = "Server unreachable"
            for (path in candidates) {
                try {
                    val req = Request.Builder()
                        .url("$clean$path")
                        .withAuth(username, password)
                        .get()
                        .build()
                    client.newCall(req).execute().use { res ->
                        val latency = System.currentTimeMillis() - start
                        val body = res.body?.string().orEmpty()
                        if (res.isSuccessful) {
                            val obj = runCatching { JSONObject(body) }.getOrNull()
                            val version = obj?.optString("version").orEmpty().ifBlank { "running" }
                            return@withContext OpenCodeHealth(
                                connected = true,
                                url = clean,
                                version = version,
                                latencyMs = latency,
                                detail = "Connected via $path (${latency}ms)"
                            )
                        } else if (res.code == 401 || res.code == 403) {
                            return@withContext OpenCodeHealth(
                                connected = false,
                                url = clean,
                                latencyMs = latency,
                                detail = "Authentication failed (HTTP ${res.code}). Check username/password."
                            )
                        } else {
                            lastErr = "HTTP ${res.code} on $path"
                        }
                    }
                } catch (e: Exception) {
                    lastErr = e.message ?: "Connection refused"
                }
            }
            OpenCodeHealth(
                connected = false,
                url = clean,
                latencyMs = System.currentTimeMillis() - start,
                detail = lastErr
            )
        }

    suspend fun createRemoteSession(
        baseUrl: String,
        username: String,
        password: String,
        title: String
    ): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val clean = baseUrl.trim().trimEnd('/')
            val body = JSONObject().put("title", title).toString().toRequestBody(jsonMedia)
            val paths = listOf("/api/session", "/session")
            for (p in paths) {
                val req = Request.Builder().url("$clean$p").withAuth(username, password).post(body).build()
                client.newCall(req).execute().use { res ->
                    if (res.isSuccessful) {
                        val obj = JSONObject(res.body?.string().orEmpty())
                        val id = obj.optString("id")
                        if (id.isNotBlank()) return@runCatching id
                    }
                }
            }
            error("Unable to create remote session on $clean")
        }
    }

    suspend fun sendPrompt(
        baseUrl: String,
        username: String,
        password: String,
        remoteSessionId: String,
        prompt: String,
        providerId: String,
        modelId: String
    ): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            val clean = baseUrl.trim().trimEnd('/')
            val payload = JSONObject()
                .put("parts", JSONArray().put(JSONObject().put("type", "text").put("text", prompt)))
            if (providerId.isNotBlank() && modelId.isNotBlank()) {
                payload.put(
                    "model",
                    JSONObject().put("providerID", providerId).put("modelID", modelId)
                )
            }
            val body = payload.toString().toRequestBody(jsonMedia)
            val paths = listOf(
                "/api/session/$remoteSessionId/prompt",
                "/session/$remoteSessionId/message"
            )
            var lastErr = "Prompt request failed"
            for (p in paths) {
                val req = Request.Builder()
                    .url("$clean$p")
                    .header("x-arcode-session", remoteSessionId)
                    .withAuth(username, password)
                    .post(body)
                    .build()
                client.newCall(req).execute().use { res ->
                    val raw = res.body?.string().orEmpty()
                    if (res.isSuccessful) {
                        val obj = runCatching { JSONObject(raw) }.getOrNull()
                        val parts = obj?.optJSONArray("parts")
                        if (parts != null) {
                            val sb = StringBuilder()
                            for (i in 0 until parts.length()) {
                                val part = parts.getJSONObject(i)
                                if (part.optString("type") == "text") {
                                    sb.append(part.optString("text"))
                                }
                            }
                            if (sb.isNotEmpty()) return@runCatching sb.toString()
                        }
                        return@runCatching raw.ifBlank { "Prompt accepted by OpenCode server." }
                    } else {
                        lastErr = "HTTP ${res.code}: ${raw.take(200)}"
                    }
                }
            }
            error(lastErr)
        }
    }

    suspend fun fetchProviders(baseUrl: String, username: String, password: String): List<String> =
        withContext(Dispatchers.IO) {
            val clean = baseUrl.trim().trimEnd('/')
            val out = mutableListOf<String>()
            for (p in listOf("/api/provider", "/provider")) {
                runCatching {
                    val req = Request.Builder().url("$clean$p").withAuth(username, password).get().build()
                    client.newCall(req).execute().use { res ->
                        if (res.isSuccessful) {
                            val raw = res.body?.string().orEmpty()
                            val obj = JSONObject(raw)
                            val arr = obj.optJSONArray("all") ?: obj.optJSONArray("providers")
                            if (arr != null) {
                                for (i in 0 until arr.length()) {
                                    out.add(arr.getJSONObject(i).optString("id"))
                                }
                            }
                        }
                    }
                }
                if (out.isNotEmpty()) break
            }
            out.filter { it.isNotBlank() }.distinct()
        }
}
