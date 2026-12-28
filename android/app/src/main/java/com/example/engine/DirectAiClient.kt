package com.example.engine

import com.example.data.db.ProviderConfigEntity
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.channels.awaitClose
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.callbackFlow
import kotlinx.coroutines.withContext
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.InetSocketAddress
import java.net.Proxy
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference

/**
 * Direct HTTPS/HTTP streaming AI client supporting:
 * - OpenAI, OpenRouter, Ollama (/v1), Custom OpenAI-compatible
 * - Google Gemini (streamGenerateContent?alt=sse)
 * - Anthropic Messages API (SSE)
 * Never mocks responses or fakes connection status.
 */
class DirectAiClient {

    @Volatile
    private var client = buildClient(false, "", 8080)

    private val activeCall = AtomicReference<Call?>(null)
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private fun buildClient(proxyEnabled: Boolean, proxyHost: String, proxyPort: Int): OkHttpClient {
        val builder = OkHttpClient.Builder()
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(120, TimeUnit.SECONDS)
            .writeTimeout(30, TimeUnit.SECONDS)
        if (proxyEnabled && proxyHost.isNotBlank() && proxyPort in 1..65535) {
            builder.proxy(Proxy(Proxy.Type.HTTP, InetSocketAddress(proxyHost.trim(), proxyPort)))
        }
        return builder.build()
    }

    fun configureProxy(enabled: Boolean, host: String, port: Int) {
        client = buildClient(enabled, host, port)
    }

    fun cancelActive() {
        activeCall.getAndSet(null)?.cancel()
    }

    suspend fun testConnectionAndDiscoverModels(
        provider: ProviderConfigEntity,
        apiKey: String
    ): ConnectionTestResult = withContext(Dispatchers.IO) {
        val base = provider.baseUrl.trim().trimEnd('/')
        if (base.isEmpty()) {
            return@withContext ConnectionTestResult(false, 0, "Base URL is required.")
        }
        val start = System.currentTimeMillis()
        try {
            val req = when (provider.type) {
                "gemini" -> {
                    val keyParam = if (apiKey.isNotBlank()) "?key=$apiKey" else ""
                    Request.Builder().url("$base/models$keyParam").get().build()
                }
                "anthropic" -> {
                    val b = Request.Builder()
                        .url("$base/models")
                        .header("anthropic-version", "2023-06-01")
                    if (apiKey.isNotBlank()) b.header("x-api-key", apiKey)
                    b.get().build()
                }
                else -> {
                    val b = Request.Builder().url("$base/models")
                    if (apiKey.isNotBlank()) b.header("Authorization", "Bearer $apiKey")
                    b.get().build()
                }
            }
            client.newCall(req).execute().use { res ->
                val latency = System.currentTimeMillis() - start
                val bodyStr = res.body?.string().orEmpty()
                if (!res.isSuccessful) {
                    val detail = parseErrorMessage(bodyStr).ifBlank { "HTTP ${res.code} ${res.message}" }
                    return@withContext ConnectionTestResult(false, latency, detail)
                }
                val models = parseModelsResponse(provider.type, bodyStr)
                val msg = if (models.isNotEmpty()) {
                    "Connected (${models.size} models discovered)"
                } else {
                    "Connected (HTTP ${res.code})"
                }
                ConnectionTestResult(true, latency, msg, models)
            }
        } catch (e: Exception) {
            ConnectionTestResult(
                ok = false,
                latencyMs = System.currentTimeMillis() - start,
                message = e.message ?: "Connection failed"
            )
        }
    }

    fun streamChat(
        provider: ProviderConfigEntity,
        apiKey: String,
        modelId: String,
        systemPrompt: String,
        messages: List<EngineMessage>,
        stream: Boolean = true
    ): Flow<AiStreamEvent> = callbackFlow {
        val base = provider.baseUrl.trim().trimEnd('/')
        if (base.isEmpty()) {
            trySend(AiStreamEvent.Error("Provider base URL is empty."))
            close()
            return@callbackFlow
        }
        val isLocal = provider.type in setOf("ollama", "litert_lm") ||
            base.contains("127.0.0.1") || base.contains("localhost") || base.contains("10.0.2.2")
        if (provider.type !in setOf("ollama", "custom", "opencode", "litert_lm") && apiKey.isBlank()) {
            val classified = AiErrorClassifier.classify(
                rawMessage = "API key is missing for ${provider.name}. Add it in Settings → AI Providers.",
                httpCode = 401,
                providerName = provider.name,
                isLocalProvider = isLocal
            )
            trySend(AiStreamEvent.Error(classified.userMessage, classified.httpCode, classified.retryAfterSeconds, classified.kind))
            close()
            return@callbackFlow
        }

        val request = try {
            when (provider.type) {
                "gemini" -> buildGeminiRequest(base, apiKey, modelId, systemPrompt, messages, stream)
                "anthropic" -> buildAnthropicRequest(base, apiKey, modelId, systemPrompt, messages, stream)
                else -> buildOpenAiRequest(base, apiKey, modelId, systemPrompt, messages, stream, provider.type == "openrouter")
            }
        } catch (e: Exception) {
            trySend(AiStreamEvent.Error("Request error: ${e.message}", kind = AiErrorKind.OTHER))
            close()
            return@callbackFlow
        }

        val call = client.newCall(request)
        activeCall.set(call)

        call.enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                activeCall.compareAndSet(call, null)
                if (call.isCanceled()) {
                    trySend(AiStreamEvent.Done("stopped"))
                } else {
                    val classified = AiErrorClassifier.classify(
                        rawMessage = e.message ?: "Network failure",
                        providerName = provider.name,
                        isLocalProvider = isLocal
                    )
                    trySend(AiStreamEvent.Error(classified.userMessage, classified.httpCode, classified.retryAfterSeconds, classified.kind))
                }
                close()
            }

            override fun onResponse(call: Call, response: Response) {
                response.use { res ->
                    if (!res.isSuccessful) {
                        val errBody = runCatching { res.body?.string().orEmpty() }.getOrDefault("")
                        val rawMsg = parseErrorMessage(errBody).ifBlank { "HTTP ${res.code} ${res.message}" }
                        val classified = AiErrorClassifier.classify(
                            rawMessage = rawMsg,
                            httpCode = res.code,
                            retryAfterHeader = res.header("Retry-After"),
                            providerName = provider.name,
                            isLocalProvider = isLocal
                        )
                        trySend(AiStreamEvent.Error(classified.userMessage, classified.httpCode, classified.retryAfterSeconds, classified.kind))
                        activeCall.compareAndSet(call, null)
                        close()
                        return
                    }
                    val body = res.body
                    if (body == null) {
                        trySend(AiStreamEvent.Error("Empty response body"))
                        activeCall.compareAndSet(call, null)
                        close()
                        return
                    }
                    try {
                        if (!stream) {
                            val raw = body.string()
                            parseNonStreaming(provider.type, raw).forEach { trySend(it) }
                            trySend(AiStreamEvent.Done())
                        } else {
                            BufferedReader(InputStreamReader(body.byteStream(), Charsets.UTF_8)).use { reader ->
                                var line: String?
                                while (reader.readLine().also { line = it } != null) {
                                    if (call.isCanceled()) break
                                    val l = line!!.trim()
                                    if (!l.startsWith("data:")) continue
                                    val data = l.removePrefix("data:").trim()
                                    if (data.isEmpty()) continue
                                    if (data == "[DONE]") break
                                    parseSseEvent(provider.type, data).forEach { trySend(it) }
                                }
                            }
                            trySend(AiStreamEvent.Done(if (call.isCanceled()) "stopped" else "stop"))
                        }
                    } catch (e: Exception) {
                        if (call.isCanceled()) {
                            trySend(AiStreamEvent.Done("stopped"))
                        } else {
                            trySend(AiStreamEvent.Error(e.message ?: "Stream parsing error"))
                        }
                    } finally {
                        activeCall.compareAndSet(call, null)
                        close()
                    }
                }
            }
        })

        awaitClose {
            call.cancel()
            activeCall.compareAndSet(call, null)
        }
    }

    private fun buildOpenAiRequest(
        base: String,
        apiKey: String,
        modelId: String,
        systemPrompt: String,
        messages: List<EngineMessage>,
        stream: Boolean,
        isOpenRouter: Boolean
    ): Request {
        val arr = JSONArray()
        if (systemPrompt.isNotBlank()) {
            arr.put(JSONObject().put("role", "system").put("content", systemPrompt))
        }
        messages.forEach { m ->
            val role = if (m.role == "tool") "user" else m.role
            arr.put(JSONObject().put("role", role).put("content", m.content))
        }
        val payload = JSONObject()
            .put("model", modelId)
            .put("messages", arr)
            .put("stream", stream)
        if (stream) {
            payload.put("stream_options", JSONObject().put("include_usage", true))
        }
        val b = Request.Builder()
            .url("$base/chat/completions")
            .post(payload.toString().toRequestBody(jsonMedia))
        if (apiKey.isNotBlank()) b.header("Authorization", "Bearer $apiKey")
        if (isOpenRouter) {
            b.header("HTTP-Referer", "https://github.com/e2sy/arcode-opensource")
            b.header("X-Title", "Arcode Android")
        }
        return b.build()
    }

    private fun buildAnthropicRequest(
        base: String,
        apiKey: String,
        modelId: String,
        systemPrompt: String,
        messages: List<EngineMessage>,
        stream: Boolean
    ): Request {
        val arr = JSONArray()
        messages.forEach { m ->
            val role = if (m.role == "assistant") "assistant" else "user"
            arr.put(JSONObject().put("role", role).put("content", m.content))
        }
        val payload = JSONObject()
            .put("model", modelId)
            .put("max_tokens", 4096)
            .put("stream", stream)
            .put("messages", arr)
        if (systemPrompt.isNotBlank()) {
            payload.put("system", systemPrompt)
        }
        return Request.Builder()
            .url("$base/messages")
            .header("x-api-key", apiKey)
            .header("anthropic-version", "2023-06-01")
            .post(payload.toString().toRequestBody(jsonMedia))
            .build()
    }

    private fun buildGeminiRequest(
        base: String,
        apiKey: String,
        modelId: String,
        systemPrompt: String,
        messages: List<EngineMessage>,
        stream: Boolean
    ): Request {
        val cleanModel = modelId.removePrefix("models/")
        val contents = JSONArray()
        messages.forEach { m ->
            val role = if (m.role == "assistant") "model" else "user"
            contents.put(
                JSONObject()
                    .put("role", role)
                    .put("parts", JSONArray().put(JSONObject().put("text", m.content)))
            )
        }
        val payload = JSONObject().put("contents", contents)
        if (systemPrompt.isNotBlank()) {
            payload.put(
                "systemInstruction",
                JSONObject().put("parts", JSONArray().put(JSONObject().put("text", systemPrompt)))
            )
        }
        val endpoint = if (stream) "streamGenerateContent?alt=sse&key=$apiKey" else "generateContent?key=$apiKey"
        return Request.Builder()
            .url("$base/models/$cleanModel:$endpoint")
            .post(payload.toString().toRequestBody(jsonMedia))
            .build()
    }

    private fun parseSseEvent(type: String, data: String): List<AiStreamEvent> {
        val events = mutableListOf<AiStreamEvent>()
        val obj = runCatching { JSONObject(data) }.getOrNull() ?: return events
        when (type) {
            "gemini" -> {
                val cands = obj.optJSONArray("candidates")
                if (cands != null && cands.length() > 0) {
                    val parts = cands.getJSONObject(0).optJSONObject("content")?.optJSONArray("parts")
                    if (parts != null) {
                        for (i in 0 until parts.length()) {
                            val p = parts.getJSONObject(i)
                            val t = p.optString("text")
                            if (t.isNotEmpty()) {
                                if (p.optBoolean("thought", false)) {
                                    events.add(AiStreamEvent.Thinking(t))
                                } else {
                                    events.add(AiStreamEvent.Delta(t))
                                }
                            }
                        }
                    }
                }
                obj.optJSONObject("usageMetadata")?.let { u ->
                    events.add(
                        AiStreamEvent.Usage(
                            inputTokens = u.optInt("promptTokenCount", 0),
                            outputTokens = u.optInt("candidatesTokenCount", 0)
                        )
                    )
                }
            }
            "anthropic" -> {
                when (obj.optString("type")) {
                    "content_block_delta" -> {
                        val delta = obj.optJSONObject("delta")
                        if (delta?.optString("type") == "text_delta") {
                            val t = delta.optString("text")
                            if (t.isNotEmpty()) events.add(AiStreamEvent.Delta(t))
                        } else if (delta?.optString("type") == "thinking_delta") {
                            val t = delta.optString("thinking")
                            if (t.isNotEmpty()) events.add(AiStreamEvent.Thinking(t))
                        }
                    }
                    "message_delta" -> {
                        obj.optJSONObject("usage")?.let { u ->
                            events.add(AiStreamEvent.Usage(0, u.optInt("output_tokens", 0)))
                        }
                    }
                    "message_start" -> {
                        obj.optJSONObject("message")?.optJSONObject("usage")?.let { u ->
                            events.add(AiStreamEvent.Usage(u.optInt("input_tokens", 0), 0))
                        }
                    }
                    "error" -> {
                        events.add(AiStreamEvent.Error(obj.optJSONObject("error")?.optString("message") ?: "Anthropic error"))
                    }
                }
            }
            else -> {
                val choices = obj.optJSONArray("choices")
                if (choices != null && choices.length() > 0) {
                    val delta = choices.getJSONObject(0).optJSONObject("delta")
                    val content = delta?.optString("content", "").orEmpty()
                    val reasoning = delta?.optString("reasoning_content", "").orEmpty()
                    if (reasoning.isNotEmpty()) events.add(AiStreamEvent.Thinking(reasoning))
                    if (content.isNotEmpty()) events.add(AiStreamEvent.Delta(content))
                }
                obj.optJSONObject("usage")?.let { u ->
                    events.add(
                        AiStreamEvent.Usage(
                            inputTokens = u.optInt("prompt_tokens", 0),
                            outputTokens = u.optInt("completion_tokens", 0)
                        )
                    )
                }
            }
        }
        return events
    }

    private fun parseNonStreaming(type: String, raw: String): List<AiStreamEvent> {
        val obj = runCatching { JSONObject(raw) }.getOrNull() ?: return listOf(AiStreamEvent.Delta(raw))
        return when (type) {
            "gemini" -> parseSseEvent("gemini", raw)
            "anthropic" -> {
                val content = obj.optJSONArray("content")
                val sb = StringBuilder()
                if (content != null) {
                    for (i in 0 until content.length()) {
                        sb.append(content.getJSONObject(i).optString("text"))
                    }
                }
                listOf(AiStreamEvent.Delta(sb.toString()))
            }
            else -> {
                val text = obj.optJSONArray("choices")
                    ?.optJSONObject(0)
                    ?.optJSONObject("message")
                    ?.optString("content")
                    .orEmpty()
                listOf(AiStreamEvent.Delta(text))
            }
        }
    }

    private fun parseModelsResponse(type: String, bodyStr: String): List<String> {
        val obj = runCatching { JSONObject(bodyStr) }.getOrNull() ?: return emptyList()
        val list = mutableListOf<String>()
        if (type == "gemini") {
            val arr = obj.optJSONArray("models") ?: return emptyList()
            for (i in 0 until arr.length()) {
                val m = arr.getJSONObject(i)
                val name = m.optString("name").removePrefix("models/")
                val methods = m.optJSONArray("supportedGenerationMethods")?.toString().orEmpty()
                if (name.isNotBlank() && (methods.isEmpty() || methods.contains("generateContent"))) {
                    list.add(name)
                }
            }
        } else {
            val arr = obj.optJSONArray("data") ?: return emptyList()
            for (i in 0 until arr.length()) {
                val id = arr.getJSONObject(i).optString("id")
                if (id.isNotBlank()) list.add(id)
            }
        }
        return list.distinct().sorted()
    }

    private fun parseErrorMessage(bodyStr: String): String {
        val obj = runCatching { JSONObject(bodyStr) }.getOrNull() ?: return bodyStr.take(240)
        val err = obj.opt("error")
        return when (err) {
            is JSONObject -> err.optString("message").ifBlank { err.toString().take(240) }
            is String -> err
            else -> obj.optString("message").ifBlank { bodyStr.take(240) }
        }
    }
}
