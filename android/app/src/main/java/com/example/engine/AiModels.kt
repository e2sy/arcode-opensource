package com.example.engine

data class ArcodeAgent(
    val id: String,
    val name: String,
    val description: String,
    val systemPrompt: String
)

object ArcodeAgents {
    val all = listOf(
        ArcodeAgent(
            id = "build",
            name = "Build",
            description = "Full coding agent with file reading, editing, and creation tools.",
            systemPrompt = "You are Arcode Build, a precise senior software engineering agent. Inspect files before editing, write complete production-ready code, explain changes concisely, and preserve existing project conventions."
        ),
        ArcodeAgent(
            id = "plan",
            name = "Plan",
            description = "Architecture and planning mode — read-only analysis without editing files.",
            systemPrompt = "You are Arcode Plan, a software architect. Analyze the codebase carefully and produce clear, actionable implementation plans with exact file paths, risks, and trade-offs. Do not modify files."
        ),
        ArcodeAgent(
            id = "review",
            name = "Review",
            description = "Code reviewer focusing on bugs, security, and edge cases.",
            systemPrompt = "You are Arcode Review, a thorough code reviewer. Identify real bugs, security vulnerabilities, race conditions, resource leaks, and maintainability issues with concrete fixes."
        ),
        ArcodeAgent(
            id = "debug",
            name = "Debug",
            description = "Root-cause debugger for crashes, stack traces, and failing builds.",
            systemPrompt = "You are Arcode Debug. Trace stack traces and compiler errors to their exact root cause, verify assumptions against actual code, and propose minimal, surgical fixes."
        ),
        ArcodeAgent(
            id = "docs",
            name = "Docs",
            description = "Technical writer for READMEs, guides, and inline documentation.",
            systemPrompt = "You are Arcode Docs. Write accurate, concise technical documentation grounded strictly in the actual repository code."
        )
    )

    fun find(id: String): ArcodeAgent = all.firstOrNull { it.id == id } ?: all.first()

    const val TOOL_PROTOCOL_INSTRUCTIONS = """
When you need to inspect or modify files in the active workspace, emit one or more tool blocks using this exact XML format:
<arcode_tool name="list_files">{"path":"."}</arcode_tool>
<arcode_tool name="read_file">{"path":"relative/path.ext"}</arcode_tool>
<arcode_tool name="search_files">{"query":"search text"}</arcode_tool>
<arcode_tool name="write_file">{"path":"relative/path.ext","content":"full file content"}</arcode_tool>
<arcode_tool name="edit_file">{"path":"relative/path.ext","old":"exact existing text","new":"replacement text"}</arcode_tool>
Only use relative paths inside the workspace root. Never invent file contents you have not read. Wait for tool results before claiming edits succeeded.
"""
}

data class ParsedToolCall(
    val toolName: String,
    val argumentsJson: String
)

enum class AiErrorKind {
    NONE,
    QUOTA_EXHAUSTED,
    RATE_LIMITED,
    UNAVAILABLE,
    AUTH_REQUIRED,
    NETWORK_OFFLINE,
    MODEL_NOT_FOUND,
    LOCAL_UNREADY,
    OTHER
}

data class ClassifiedAiError(
    val kind: AiErrorKind,
    val userMessage: String,
    val rawMessage: String,
    val httpCode: Int = 0,
    val retryAfterSeconds: Int? = null,
    val shouldFallbackToLocal: Boolean = false,
    val isProviderQuota: Boolean = false
)

object AiErrorClassifier {
    private val quotaKeywords = listOf(
        "free usage limit",
        "usage limit reached",
        "insufficient_quota",
        "quota exceeded",
        "quota",
        "credit balance",
        "out of credits",
        "billing",
        "daily limit",
        "monthly limit",
        "exceeded your current quota",
        "limit reached"
    )
    private val rateKeywords = listOf(
        "rate limit",
        "rate_limit",
        "too many requests",
        "slow down",
        "throttl"
    )
    private val authKeywords = listOf(
        "invalid api key",
        "unauthorized",
        "authentication",
        "api key is missing",
        "forbidden",
        "invalid_api_key"
    )
    private val networkKeywords = listOf(
        "failed to connect",
        "connection refused",
        "unable to resolve host",
        "network is unreachable",
        "timeout",
        "timed out",
        "reset by peer",
        "ssl",
        "no route to host",
        "socket"
    )
    private val unavailableKeywords = listOf(
        "overloaded",
        "temporarily unavailable",
        "service unavailable",
        "bad gateway",
        "gateway timeout",
        "server error",
        "maintenance",
        "capacity"
    )

    fun parseRetryAfter(headerValue: String?): Int? {
        if (headerValue.isNullOrBlank()) return null
        val trimmed = headerValue.trim()
        return trimmed.toIntOrNull()?.coerceIn(5, 3600)
    }

    fun classify(
        rawMessage: String,
        httpCode: Int = 0,
        retryAfterHeader: String? = null,
        providerName: String = "Cloud provider",
        isLocalProvider: Boolean = false
    ): ClassifiedAiError {
        val cleanRaw = rawMessage.trim().ifBlank { if (httpCode > 0) "HTTP $httpCode" else "Request failed" }
        val lower = cleanRaw.lowercase()
        val retryAfter = parseRetryAfter(retryAfterHeader)

        if (isLocalProvider && (lower.contains("not installed") || lower.contains("not loaded") || lower.contains("model file"))) {
            return ClassifiedAiError(
                kind = AiErrorKind.LOCAL_UNREADY,
                userMessage = "Local model is not ready yet. Download or select an offline LiteRT-LM model in Settings → Local AI.",
                rawMessage = cleanRaw,
                httpCode = httpCode,
                shouldFallbackToLocal = false,
                isProviderQuota = false
            )
        }

        if (!isLocalProvider && quotaKeywords.any { lower.contains(it) }) {
            val label = providerName.ifBlank { "Provider" }
            val waitHint = retryAfter?.let { " Retry after ~${it}s." } ?: ""
            return ClassifiedAiError(
                kind = AiErrorKind.QUOTA_EXHAUSTED,
                userMessage = "$label cloud free usage limit reached (not your local Arcode counter).$waitHint Use Local AI Mode, switch provider, or add an API key.",
                rawMessage = cleanRaw,
                httpCode = if (httpCode > 0) httpCode else 429,
                retryAfterSeconds = retryAfter ?: 300,
                shouldFallbackToLocal = true,
                isProviderQuota = true
            )
        }

        if (!isLocalProvider && (httpCode == 429 || rateKeywords.any { lower.contains(it) })) {
            val label = providerName.ifBlank { "Provider" }
            val waitHint = retryAfter?.let { " Wait ${it}s before retrying." } ?: " Cooling down automatically to avoid request loops."
            return ClassifiedAiError(
                kind = AiErrorKind.RATE_LIMITED,
                userMessage = "$label rate limit reached (HTTP 429).$waitHint",
                rawMessage = cleanRaw,
                httpCode = 429,
                retryAfterSeconds = retryAfter ?: 60,
                shouldFallbackToLocal = true,
                isProviderQuota = true
            )
        }

        if (httpCode == 401 || httpCode == 403 || authKeywords.any { lower.contains(it) }) {
            val label = providerName.ifBlank { "Provider" }
            return ClassifiedAiError(
                kind = AiErrorKind.AUTH_REQUIRED,
                userMessage = "$label requires a valid API key or authentication.",
                rawMessage = cleanRaw,
                httpCode = httpCode,
                shouldFallbackToLocal = !isLocalProvider,
                isProviderQuota = false
            )
        }

        if (httpCode == 404 || lower.contains("model_not_found") || lower.contains("does not exist")) {
            return ClassifiedAiError(
                kind = AiErrorKind.MODEL_NOT_FOUND,
                userMessage = "Selected model is unavailable on $providerName. Pick another model or refresh models.",
                rawMessage = cleanRaw,
                httpCode = if (httpCode > 0) httpCode else 404,
                shouldFallbackToLocal = false,
                isProviderQuota = false
            )
        }

        if (httpCode in 500..599 || unavailableKeywords.any { lower.contains(it) }) {
            return ClassifiedAiError(
                kind = AiErrorKind.UNAVAILABLE,
                userMessage = "$providerName is temporarily unavailable (HTTP ${if (httpCode > 0) httpCode else 503}).",
                rawMessage = cleanRaw,
                httpCode = if (httpCode > 0) httpCode else 503,
                retryAfterSeconds = retryAfter ?: 45,
                shouldFallbackToLocal = !isLocalProvider,
                isProviderQuota = false
            )
        }

        if (networkKeywords.any { lower.contains(it) }) {
            val hint = if (isLocalProvider) {
                "Local server not running. Start Ollama/Termux or use offline LiteRT-LM Local AI."
            } else {
                "Could not reach $providerName. Check your connection or switch to offline Local AI."
            }
            return ClassifiedAiError(
                kind = AiErrorKind.NETWORK_OFFLINE,
                userMessage = hint,
                rawMessage = cleanRaw,
                httpCode = httpCode,
                shouldFallbackToLocal = !isLocalProvider,
                isProviderQuota = false
            )
        }

        return ClassifiedAiError(
            kind = AiErrorKind.OTHER,
            userMessage = cleanRaw.take(280),
            rawMessage = cleanRaw,
            httpCode = httpCode,
            shouldFallbackToLocal = false,
            isProviderQuota = false
        )
    }
}

sealed interface AiStreamEvent {
    data class Delta(val text: String) : AiStreamEvent
    data class Thinking(val text: String) : AiStreamEvent
    data class Usage(val inputTokens: Int, val outputTokens: Int) : AiStreamEvent
    data class Done(val finishReason: String = "stop") : AiStreamEvent
    data class Error(
        val message: String,
        val httpCode: Int = 0,
        val retryAfterSeconds: Int? = null,
        val kind: AiErrorKind = AiErrorKind.OTHER
    ) : AiStreamEvent
}

data class ConnectionTestResult(
    val ok: Boolean,
    val latencyMs: Long,
    val message: String,
    val discoveredModels: List<String> = emptyList()
)

data class EngineMessage(
    val role: String,
    val content: String
)

object SecretRedactor {
    private val patterns = listOf(
        Regex("""(sk-[A-Za-z0-9_\-]{16,})"""),
        Regex("""(ghp_[A-Za-z0-9]{20,})"""),
        Regex("""(github_pat_[A-Za-z0-9_]{20,})"""),
        Regex("""(AIza[0-9A-Za-z\-_]{25,})"""),
        Regex("""(xox[baprs]-[A-Za-z0-9\-]{10,})""")
    )

    fun redact(text: String): String {
        var result = text
        for (p in patterns) {
            result = result.replace(p) { "[REDACTED_SECRET]" }
        }
        return result
    }
}

object ToolCallParser {
    private val toolRegex = Regex(
        """<arcode_tool\s+name="([a-z_]+)">\s*(\{[\s\S]*?\})\s*</arcode_tool>""",
        setOf(RegexOption.MULTILINE)
    )

    fun extract(text: String): List<ParsedToolCall> =
        toolRegex.findAll(text).map {
            ParsedToolCall(
                toolName = it.groupValues[1],
                argumentsJson = it.groupValues[2]
            )
        }.toList()

    fun stripToolBlocks(text: String): String =
        toolRegex.replace(text, "").trim()
}
