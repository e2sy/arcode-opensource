package com.example.data.repository

import com.example.data.db.ArcodeDatabase
import com.example.data.db.FileSnapshotEntity
import com.example.data.db.MessageEntity
import com.example.data.db.ProviderConfigEntity
import com.example.data.db.SessionEntity
import com.example.data.db.ToolCallEntity
import com.example.data.db.UsageLedgerEntity
import com.example.data.db.WorkspaceEntity
import com.example.data.prefs.ArcodePreferences
import com.example.data.prefs.ArcodeSettingsState
import com.example.data.security.KeystoreSecretStore
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.UUID
import kotlin.math.ceil
import kotlin.math.max

data class UsageSummary(
    val dayKey: String = "",
    val requestsToday: Int = 0,
    val tokensToday: Int = 0,
    val blockedToday: Int = 0,
    val dailyRequestLimit: Int = 0,
    val dailyTokenLimit: Int = 0,
    val perSessionLimit: Int = 0,
    val warnRatio: Float = 0.8f,
    val enabled: Boolean = true,
    val recent: List<UsageLedgerEntity> = emptyList()
) {
    val ratio: Float
        get() {
            val reqRatio = if (dailyRequestLimit > 0) requestsToday.toFloat() / dailyRequestLimit else 0f
            val tokRatio = if (dailyTokenLimit > 0) tokensToday.toFloat() / dailyTokenLimit else 0f
            return max(reqRatio, tokRatio).coerceIn(0f, 1f)
        }
    val warn: Boolean get() = enabled && (dailyRequestLimit > 0 || dailyTokenLimit > 0) && ratio >= warnRatio
    val exceeded: Boolean
        get() = enabled && ((dailyRequestLimit > 0 && requestsToday >= dailyRequestLimit) ||
            (dailyTokenLimit > 0 && tokensToday >= dailyTokenLimit))
}

data class UsageGateDecision(
    val allowed: Boolean,
    val limitName: String? = null,
    val estimatedTokens: Int = 1
)

class ArcodeRepository(
    val db: ArcodeDatabase,
    val prefs: ArcodePreferences,
    val secrets: KeystoreSecretStore
) {
    val settingsFlow: Flow<ArcodeSettingsState> = prefs.settings
    val workspacesFlow: Flow<List<WorkspaceEntity>> = db.workspaceDao().observeAll()
    val sessionsFlow: Flow<List<SessionEntity>> = db.sessionDao().observeAll()
    val providersFlow: Flow<List<ProviderConfigEntity>> = db.providerDao().observeAll()

    fun messagesFlow(sessionId: String): Flow<List<MessageEntity>> =
        db.messageDao().observeBySession(sessionId)

    fun toolCallsFlow(sessionId: String): Flow<List<ToolCallEntity>> =
        db.toolCallDao().observeBySession(sessionId)

    fun snapshotsFlow(workspaceId: String): Flow<List<FileSnapshotEntity>> =
        db.fileSnapshotDao().observeByWorkspace(workspaceId)

    fun recentUsageFlow(resetHour: Int): Flow<List<UsageLedgerEntity>> =
        db.usageLedgerDao().observeRecentForDay(currentDayKey(resetHour))

    suspend fun ensureDefaultProviders() {
        val opencodeNativeModels = listOf(
            "deepseek-v4.1-flash-free", "deepseek-v4-flash-free",
            "big-pickle", "grok-code",
            "flint-v1.1-free", "flint-40b-free", "iceman-free",
            "hy4-flash-free", "hy3-free", "hy3-preview-free",
            "glm-5-free", "glm-5.3-flash-free", "glm-4.7-free",
            "kimi-k2.5-free",
            "minimax-m3-free", "minimax-m3.1-flash-free", "minimax-m2.5-free", "minimax-m2.1-free",
            "longcat-2.5-free", "longcat-2.0-free",
            "mimo-v2.6-flash-free", "mimo-v2.5-free", "mimo-v2-flash-free", "mimo-v2-pro-free", "mimo-v2-omni-free",
            "nemotron-3.5-super-vl-free", "nemotron-3.5-lightning-free", "nemotron-3-ultra-free", "nemotron-3-super-free",
            "qwen3.6-plus-free", "qwen4-max-free",
            "step-5-preview-free",
            "ling-3.1-flash-free", "ling-3.0-flash-free", "ling-3.0-tiny-free", "ling-3.0-flash-fin-free", "ling-2.6-flash-free",
            "ring-2.6-1t-free", "laguna-s-2.1-free", "north-mini-code-free",
            "seaglass-alpha-free", "tidepool-alpha-free", "pulse-alpha-free",
            "inkling-2-small-free", "ll-alpha-free", "cat-jam-free", "exo-free", "beam-free",
            "fledge-alpha-free", "space-bunny-free", "trinity-large-preview-free", "x-preview-f-free"
        ).joinToString(",")

        val defaults = listOf(
            ProviderConfigEntity(
                id = "opencode",
                name = "OpenCode Native (Arcode Models)",
                type = "opencode",
                baseUrl = "https://opencode.ai/inference/openai/v1",
                defaultModel = "deepseek-v4.1-flash-free",
                availableModelsCsv = opencodeNativeModels
            ),
            ProviderConfigEntity(
                id = "deepseek",
                name = "DeepSeek",
                type = "openai",
                baseUrl = "https://api.deepseek.com/v1",
                defaultModel = "deepseek-chat",
                availableModelsCsv = "deepseek-chat,deepseek-reasoner"
            ),
            ProviderConfigEntity(
                id = "openai",
                name = "OpenAI",
                type = "openai",
                baseUrl = "https://api.openai.com/v1",
                defaultModel = "gpt-4o-mini",
                availableModelsCsv = "gpt-4o-mini,gpt-4o,gpt-4.1-mini,gpt-4.1,o3-mini"
            ),
            ProviderConfigEntity(
                id = "gemini",
                name = "Google Gemini",
                type = "gemini",
                baseUrl = "https://generativelanguage.googleapis.com/v1beta",
                defaultModel = "gemini-2.5-flash",
                availableModelsCsv = "gemini-2.5-flash,gemini-2.5-pro,gemini-2.0-flash"
            ),
            ProviderConfigEntity(
                id = "anthropic",
                name = "Anthropic",
                type = "anthropic",
                baseUrl = "https://api.anthropic.com/v1",
                defaultModel = "claude-sonnet-4-20250514",
                availableModelsCsv = "claude-sonnet-4-20250514,claude-3-7-sonnet-20250219,claude-3-5-haiku-20241022"
            ),
            ProviderConfigEntity(
                id = "openrouter",
                name = "OpenRouter",
                type = "openrouter",
                baseUrl = "https://openrouter.ai/api/v1",
                defaultModel = "deepseek/deepseek-chat-v3-0324:free",
                availableModelsCsv = "deepseek/deepseek-chat-v3-0324:free,deepseek/deepseek-r1:free,qwen/qwen-2.5-coder-32b-instruct:free,google/gemini-2.0-flash-exp:free,meta-llama/llama-3.3-70b-instruct:free,nvidia/llama-3.1-nemotron-70b-instruct:free,openai/gpt-4o-mini,anthropic/claude-sonnet-4,google/gemini-2.5-flash,deepseek/deepseek-chat"
            ),
            ProviderConfigEntity(
                id = "local_litert",
                name = "Local AI (Offline LiteRT-LM)",
                type = "litert_lm",
                baseUrl = "local://litert-lm",
                defaultModel = "qwen3-0.6b",
                availableModelsCsv = "qwen3-0.6b,gemma3-1b-it,qwen3-1.7b,gemma-4-e2b-it,qwen2.5-coder-3b"
            ),
            ProviderConfigEntity(
                id = "ollama",
                name = "Ollama (Local / LAN)",
                type = "ollama",
                baseUrl = "http://127.0.0.1:11434/v1",
                defaultModel = "qwen2.5-coder:7b",
                availableModelsCsv = "qwen2.5-coder:7b,llama3.2:3b,deepseek-coder:6.7b,codellama:7b"
            ),
            ProviderConfigEntity(
                id = "local_server",
                name = "Localhost / Termux (OpenAI-Compat)",
                type = "ollama",
                baseUrl = "http://127.0.0.1:8080/v1",
                defaultModel = "local-model",
                availableModelsCsv = "local-model"
            ),
            ProviderConfigEntity(
                id = "custom",
                name = "Custom OpenAI-Compatible",
                type = "custom",
                baseUrl = "",
                defaultModel = "",
                availableModelsCsv = ""
            )
        )
        for (p in defaults) {
            val existing = db.providerDao().getById(p.id)
            if (existing == null) {
                db.providerDao().upsert(p)
            } else if (p.id == "opencode" || p.id == "openrouter" || p.id == "local_litert") {
                val merged = (existing.availableModelsCsv.split(',') + p.availableModelsCsv.split(','))
                    .map { it.trim() }.filter { it.isNotEmpty() }.distinct().joinToString(",")
                if (merged != existing.availableModelsCsv) {
                    db.providerDao().upsert(existing.copy(availableModelsCsv = merged))
                }
            }
        }
    }

    suspend fun createSession(
        workspaceId: String,
        title: String,
        agentId: String,
        providerId: String,
        modelId: String
    ): SessionEntity {
        val now = System.currentTimeMillis()
        val session = SessionEntity(
            id = "ses_${UUID.randomUUID().toString().take(12)}",
            workspaceId = workspaceId,
            title = title.ifBlank { "New session" },
            agentId = agentId,
            providerId = providerId,
            modelId = modelId,
            createdAt = now,
            updatedAt = now
        )
        db.sessionDao().upsert(session)
        return session
    }

    /**
     * Exact local usage limit gate matching original docs/USAGE-LIMITS.md:
     * Token estimate = ceil(chars / 4), minimum 1.
     * Day rolls over at configured local resetHour (0-23).
     * Never represents provider-side account quota.
     */
    suspend fun evaluateAndRecordUsage(
        sessionId: String,
        modelId: String,
        promptText: String,
        settings: ArcodeSettingsState
    ): UsageGateDecision {
        val chars = promptText.length
        val estTokens = max(1, ceil(chars / 4.0).toInt())
        val dayKey = currentDayKey(settings.usageResetHour)

        if (!settings.usageEnabled) {
            return UsageGateDecision(allowed = true, estimatedTokens = estTokens)
        }

        val reqToday = db.usageLedgerDao().countAllowedForDay(dayKey)
        val tokToday = db.usageLedgerDao().sumTokensForDay(dayKey)
        val sessToday = db.usageLedgerDao().countAllowedForSession(dayKey, sessionId)

        val blockedReason = when {
            settings.dailyRequestLimit > 0 && reqToday >= settings.dailyRequestLimit -> "daily-requests"
            settings.dailyTokenLimit > 0 && (tokToday + estTokens) > settings.dailyTokenLimit -> "daily-tokens"
            settings.perSessionLimit > 0 && sessToday >= settings.perSessionLimit -> "session-requests"
            else -> null
        }

        db.usageLedgerDao().insert(
            UsageLedgerEntity(
                dayKey = dayKey,
                sessionId = sessionId,
                modelId = modelId.ifBlank { "unknown" },
                estimatedTokens = estTokens,
                chars = chars,
                outcome = if (blockedReason == null) "allowed" else "blocked"
            )
        )

        return UsageGateDecision(
            allowed = blockedReason == null,
            limitName = blockedReason,
            estimatedTokens = estTokens
        )
    }

    suspend fun getUsageSummary(settings: ArcodeSettingsState): UsageSummary {
        val dayKey = currentDayKey(settings.usageResetHour)
        val dao = db.usageLedgerDao()
        return UsageSummary(
            dayKey = dayKey,
            requestsToday = dao.countAllowedForDay(dayKey),
            tokensToday = dao.sumTokensForDay(dayKey),
            blockedToday = dao.countBlockedForDay(dayKey),
            dailyRequestLimit = settings.dailyRequestLimit,
            dailyTokenLimit = settings.dailyTokenLimit,
            perSessionLimit = settings.perSessionLimit,
            warnRatio = settings.usageWarnRatio,
            enabled = settings.usageEnabled,
            recent = dao.observeRecentForDay(dayKey).first()
        )
    }

    suspend fun resetTodayUsage(resetHour: Int) {
        db.usageLedgerDao().clearDay(currentDayKey(resetHour))
    }

    fun currentDayKey(resetHour: Int): String {
        val cal = Calendar.getInstance()
        cal.add(Calendar.HOUR_OF_DAY, -resetHour.coerceIn(0, 23))
        return SimpleDateFormat("yyyy-MM-dd", Locale.US).format(cal.time)
    }

    fun nextResetCountdown(resetHour: Int): String {
        val now = Calendar.getInstance()
        val next = Calendar.getInstance().apply {
            set(Calendar.HOUR_OF_DAY, resetHour.coerceIn(0, 23))
            set(Calendar.MINUTE, 0)
            set(Calendar.SECOND, 0)
            set(Calendar.MILLISECOND, 0)
            if (!after(now)) add(Calendar.DAY_OF_YEAR, 1)
        }
        val diffMs = (next.timeInMillis - now.timeInMillis).coerceAtLeast(0L)
        val hours = diffMs / 3_600_000L
        val mins = (diffMs % 3_600_000L) / 60_000L
        return "${hours}h ${mins}m"
    }
}
