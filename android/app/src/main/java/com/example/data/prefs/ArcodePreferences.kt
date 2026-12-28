package com.example.data.prefs

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.floatPreferencesKey
import androidx.datastore.preferences.core.intPreferencesKey
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import com.example.ui.theme.ArcodeThemes
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map

private val Context.arcodeDataStore by preferencesDataStore(name = "arcode_preferences")

data class ArcodeSettingsState(
    val themeId: String = ArcodeThemes.DEFAULT_THEME_ID,
    val colorSchemeMode: String = "dark", // system | dark | light
    val uiFontSize: Float = 14f,
    val editorFontSize: Float = 13f,
    val terminalFontSize: Float = 12f,
    val editorTabSize: Int = 4,
    val editorWordWrap: Boolean = false,
    val editorLineNumbers: Boolean = true,
    val editorAutoSave: Boolean = true,
    val editorAutoIndent: Boolean = true,
    val engineMode: String = "direct", // direct | opencode_server
    val activeProviderId: String = "opencode",
    val activeModelId: String = "deepseek-v4.1-flash-free",
    val activeAgentId: String = "build",
    val openCodeServerUrl: String = "http://127.0.0.1:4096",
    val openCodeUsername: String = "opencode",
    val permReadFile: String = "allow", // allow | ask | deny
    val permWriteFile: String = "ask",
    val permEditFile: String = "ask",
    val permSearchFile: String = "allow",
    val notifyOnDone: Boolean = true,
    val privacyRedactSecretsInPrompt: Boolean = true,
    val showThinkingBlocks: Boolean = true,
    val streamResponses: Boolean = true,
    // Local usage limits matching original docs/USAGE-LIMITS.md
    val usageEnabled: Boolean = true,
    val usageAutoResetLocal: Boolean = true,
    val showUsageToolbar: Boolean = true,
    val dailyRequestLimit: Int = 0, // 0 = unlimited
    val dailyTokenLimit: Int = 0,
    val perSessionLimit: Int = 0,
    val usageResetHour: Int = 0,
    val usageWarnRatio: Float = 0.8f,
    // Standard network proxy routing (HTTP/HTTPS)
    val proxyEnabled: Boolean = false,
    val proxyHost: String = "",
    val proxyPort: Int = 8080,
    // Offline Local AI Mode (LiteRT-LM) & Auto Local Fallback
    val autoLocalFallback: Boolean = true,
    val localBackend: String = "cpu", // cpu | gpu
    val activeLocalModelId: String = "",
    val localEndpointUrl: String = "http://127.0.0.1:8080/v1",
    val activeWorkspaceId: String = ""
)

class ArcodePreferences(private val context: Context) {

    private object Keys {
        val THEME_ID = stringPreferencesKey("theme_id")
        val COLOR_SCHEME = stringPreferencesKey("color_scheme")
        val UI_FONT_SIZE = floatPreferencesKey("ui_font_size")
        val EDITOR_FONT_SIZE = floatPreferencesKey("editor_font_size")
        val TERMINAL_FONT_SIZE = floatPreferencesKey("terminal_font_size")
        val EDITOR_TAB_SIZE = intPreferencesKey("editor_tab_size")
        val EDITOR_WORD_WRAP = booleanPreferencesKey("editor_word_wrap")
        val EDITOR_LINE_NUMBERS = booleanPreferencesKey("editor_line_numbers")
        val EDITOR_AUTO_SAVE = booleanPreferencesKey("editor_auto_save")
        val EDITOR_AUTO_INDENT = booleanPreferencesKey("editor_auto_indent")
        val ENGINE_MODE = stringPreferencesKey("engine_mode")
        val ACTIVE_PROVIDER = stringPreferencesKey("active_provider_id")
        val ACTIVE_MODEL = stringPreferencesKey("active_model_id")
        val ACTIVE_AGENT = stringPreferencesKey("active_agent_id")
        val OPENCODE_URL = stringPreferencesKey("opencode_server_url")
        val OPENCODE_USER = stringPreferencesKey("opencode_username")
        val PERM_READ = stringPreferencesKey("perm_read_file")
        val PERM_WRITE = stringPreferencesKey("perm_write_file")
        val PERM_EDIT = stringPreferencesKey("perm_edit_file")
        val PERM_SEARCH = stringPreferencesKey("perm_search_file")
        val NOTIFY_ON_DONE = booleanPreferencesKey("notify_on_done")
        val PRIVACY_REDACT = booleanPreferencesKey("privacy_redact")
        val SHOW_THINKING = booleanPreferencesKey("show_thinking")
        val STREAM_RESPONSES = booleanPreferencesKey("stream_responses")
        val USAGE_ENABLED = booleanPreferencesKey("usage_enabled")
        val USAGE_AUTO_RESET = booleanPreferencesKey("usage_auto_reset_local")
        val SHOW_USAGE_TOOLBAR = booleanPreferencesKey("show_usage_toolbar")
        val DAILY_REQ_LIMIT = intPreferencesKey("daily_request_limit")
        val DAILY_TOK_LIMIT = intPreferencesKey("daily_token_limit")
        val PER_SESSION_LIMIT = intPreferencesKey("per_session_limit")
        val USAGE_RESET_HOUR = intPreferencesKey("usage_reset_hour")
        val USAGE_WARN_RATIO = floatPreferencesKey("usage_warn_ratio")
        val PROXY_ENABLED = booleanPreferencesKey("proxy_enabled")
        val PROXY_HOST = stringPreferencesKey("proxy_host")
        val PROXY_PORT = intPreferencesKey("proxy_port")
        val AUTO_LOCAL_FALLBACK = booleanPreferencesKey("auto_local_fallback")
        val LOCAL_BACKEND = stringPreferencesKey("local_backend")
        val ACTIVE_LOCAL_MODEL = stringPreferencesKey("active_local_model_id")
        val LOCAL_ENDPOINT_URL = stringPreferencesKey("local_endpoint_url")
        val ACTIVE_WORKSPACE_ID = stringPreferencesKey("active_workspace_id")
    }

    val settings: Flow<ArcodeSettingsState> = context.arcodeDataStore.data.map { p ->
        ArcodeSettingsState(
            themeId = p[Keys.THEME_ID] ?: ArcodeThemes.DEFAULT_THEME_ID,
            colorSchemeMode = p[Keys.COLOR_SCHEME] ?: "dark",
            uiFontSize = p[Keys.UI_FONT_SIZE] ?: 14f,
            editorFontSize = p[Keys.EDITOR_FONT_SIZE] ?: 13f,
            terminalFontSize = p[Keys.TERMINAL_FONT_SIZE] ?: 12f,
            editorTabSize = p[Keys.EDITOR_TAB_SIZE] ?: 4,
            editorWordWrap = p[Keys.EDITOR_WORD_WRAP] ?: false,
            editorLineNumbers = p[Keys.EDITOR_LINE_NUMBERS] ?: true,
            editorAutoSave = p[Keys.EDITOR_AUTO_SAVE] ?: true,
            editorAutoIndent = p[Keys.EDITOR_AUTO_INDENT] ?: true,
            engineMode = p[Keys.ENGINE_MODE] ?: "direct",
            activeProviderId = p[Keys.ACTIVE_PROVIDER] ?: "opencode",
            activeModelId = p[Keys.ACTIVE_MODEL] ?: "deepseek-v4.1-flash-free",
            activeAgentId = p[Keys.ACTIVE_AGENT] ?: "build",
            openCodeServerUrl = p[Keys.OPENCODE_URL] ?: "http://127.0.0.1:4096",
            openCodeUsername = p[Keys.OPENCODE_USER] ?: "opencode",
            permReadFile = p[Keys.PERM_READ] ?: "allow",
            permWriteFile = p[Keys.PERM_WRITE] ?: "ask",
            permEditFile = p[Keys.PERM_EDIT] ?: "ask",
            permSearchFile = p[Keys.PERM_SEARCH] ?: "allow",
            notifyOnDone = p[Keys.NOTIFY_ON_DONE] ?: true,
            privacyRedactSecretsInPrompt = p[Keys.PRIVACY_REDACT] ?: true,
            showThinkingBlocks = p[Keys.SHOW_THINKING] ?: true,
            streamResponses = p[Keys.STREAM_RESPONSES] ?: true,
            usageEnabled = p[Keys.USAGE_ENABLED] ?: true,
            usageAutoResetLocal = p[Keys.USAGE_AUTO_RESET] ?: true,
            showUsageToolbar = p[Keys.SHOW_USAGE_TOOLBAR] ?: true,
            dailyRequestLimit = p[Keys.DAILY_REQ_LIMIT] ?: 0,
            dailyTokenLimit = p[Keys.DAILY_TOK_LIMIT] ?: 0,
            perSessionLimit = p[Keys.PER_SESSION_LIMIT] ?: 0,
            usageResetHour = p[Keys.USAGE_RESET_HOUR] ?: 0,
            usageWarnRatio = p[Keys.USAGE_WARN_RATIO] ?: 0.8f,
            proxyEnabled = p[Keys.PROXY_ENABLED] ?: false,
            proxyHost = p[Keys.PROXY_HOST] ?: "",
            proxyPort = p[Keys.PROXY_PORT] ?: 8080,
            autoLocalFallback = p[Keys.AUTO_LOCAL_FALLBACK] ?: true,
            localBackend = p[Keys.LOCAL_BACKEND] ?: "cpu",
            activeLocalModelId = p[Keys.ACTIVE_LOCAL_MODEL] ?: "",
            localEndpointUrl = p[Keys.LOCAL_ENDPOINT_URL] ?: "http://127.0.0.1:8080/v1",
            activeWorkspaceId = p[Keys.ACTIVE_WORKSPACE_ID] ?: ""
        )
    }

    suspend fun update(transform: (ArcodeSettingsState) -> ArcodeSettingsState) {
        context.arcodeDataStore.edit { p ->
            val current = ArcodeSettingsState(
                themeId = p[Keys.THEME_ID] ?: ArcodeThemes.DEFAULT_THEME_ID,
                colorSchemeMode = p[Keys.COLOR_SCHEME] ?: "dark",
                uiFontSize = p[Keys.UI_FONT_SIZE] ?: 14f,
                editorFontSize = p[Keys.EDITOR_FONT_SIZE] ?: 13f,
                terminalFontSize = p[Keys.TERMINAL_FONT_SIZE] ?: 12f,
                editorTabSize = p[Keys.EDITOR_TAB_SIZE] ?: 4,
                editorWordWrap = p[Keys.EDITOR_WORD_WRAP] ?: false,
                editorLineNumbers = p[Keys.EDITOR_LINE_NUMBERS] ?: true,
                editorAutoSave = p[Keys.EDITOR_AUTO_SAVE] ?: true,
                editorAutoIndent = p[Keys.EDITOR_AUTO_INDENT] ?: true,
                engineMode = p[Keys.ENGINE_MODE] ?: "direct",
                activeProviderId = p[Keys.ACTIVE_PROVIDER] ?: "opencode",
                activeModelId = p[Keys.ACTIVE_MODEL] ?: "deepseek-v4.1-flash-free",
                activeAgentId = p[Keys.ACTIVE_AGENT] ?: "build",
                openCodeServerUrl = p[Keys.OPENCODE_URL] ?: "http://127.0.0.1:4096",
                openCodeUsername = p[Keys.OPENCODE_USER] ?: "opencode",
                permReadFile = p[Keys.PERM_READ] ?: "allow",
                permWriteFile = p[Keys.PERM_WRITE] ?: "ask",
                permEditFile = p[Keys.PERM_EDIT] ?: "ask",
                permSearchFile = p[Keys.PERM_SEARCH] ?: "allow",
                notifyOnDone = p[Keys.NOTIFY_ON_DONE] ?: true,
                privacyRedactSecretsInPrompt = p[Keys.PRIVACY_REDACT] ?: true,
                showThinkingBlocks = p[Keys.SHOW_THINKING] ?: true,
                streamResponses = p[Keys.STREAM_RESPONSES] ?: true,
                usageEnabled = p[Keys.USAGE_ENABLED] ?: true,
                usageAutoResetLocal = p[Keys.USAGE_AUTO_RESET] ?: true,
                showUsageToolbar = p[Keys.SHOW_USAGE_TOOLBAR] ?: true,
                dailyRequestLimit = p[Keys.DAILY_REQ_LIMIT] ?: 0,
                dailyTokenLimit = p[Keys.DAILY_TOK_LIMIT] ?: 0,
                perSessionLimit = p[Keys.PER_SESSION_LIMIT] ?: 0,
                usageResetHour = p[Keys.USAGE_RESET_HOUR] ?: 0,
                usageWarnRatio = p[Keys.USAGE_WARN_RATIO] ?: 0.8f,
                proxyEnabled = p[Keys.PROXY_ENABLED] ?: false,
                proxyHost = p[Keys.PROXY_HOST] ?: "",
                proxyPort = p[Keys.PROXY_PORT] ?: 8080,
                autoLocalFallback = p[Keys.AUTO_LOCAL_FALLBACK] ?: true,
                localBackend = p[Keys.LOCAL_BACKEND] ?: "cpu",
                activeLocalModelId = p[Keys.ACTIVE_LOCAL_MODEL] ?: "",
                localEndpointUrl = p[Keys.LOCAL_ENDPOINT_URL] ?: "http://127.0.0.1:8080/v1",
                activeWorkspaceId = p[Keys.ACTIVE_WORKSPACE_ID] ?: ""
            )
            val next = transform(current)
            p[Keys.THEME_ID] = next.themeId
            p[Keys.COLOR_SCHEME] = next.colorSchemeMode
            p[Keys.UI_FONT_SIZE] = next.uiFontSize.coerceIn(11f, 20f)
            p[Keys.EDITOR_FONT_SIZE] = next.editorFontSize.coerceIn(10f, 22f)
            p[Keys.TERMINAL_FONT_SIZE] = next.terminalFontSize.coerceIn(9f, 20f)
            p[Keys.EDITOR_TAB_SIZE] = next.editorTabSize.coerceIn(2, 8)
            p[Keys.EDITOR_WORD_WRAP] = next.editorWordWrap
            p[Keys.EDITOR_LINE_NUMBERS] = next.editorLineNumbers
            p[Keys.EDITOR_AUTO_SAVE] = next.editorAutoSave
            p[Keys.EDITOR_AUTO_INDENT] = next.editorAutoIndent
            p[Keys.ENGINE_MODE] = next.engineMode
            p[Keys.ACTIVE_PROVIDER] = next.activeProviderId
            p[Keys.ACTIVE_MODEL] = next.activeModelId
            p[Keys.ACTIVE_AGENT] = next.activeAgentId
            p[Keys.OPENCODE_URL] = next.openCodeServerUrl.trim()
            p[Keys.OPENCODE_USER] = next.openCodeUsername.trim()
            p[Keys.PERM_READ] = next.permReadFile
            p[Keys.PERM_WRITE] = next.permWriteFile
            p[Keys.PERM_EDIT] = next.permEditFile
            p[Keys.PERM_SEARCH] = next.permSearchFile
            p[Keys.NOTIFY_ON_DONE] = next.notifyOnDone
            p[Keys.PRIVACY_REDACT] = next.privacyRedactSecretsInPrompt
            p[Keys.SHOW_THINKING] = next.showThinkingBlocks
            p[Keys.STREAM_RESPONSES] = next.streamResponses
            p[Keys.USAGE_ENABLED] = next.usageEnabled
            p[Keys.USAGE_AUTO_RESET] = next.usageAutoResetLocal
            p[Keys.SHOW_USAGE_TOOLBAR] = next.showUsageToolbar
            p[Keys.DAILY_REQ_LIMIT] = next.dailyRequestLimit.coerceAtLeast(0)
            p[Keys.DAILY_TOK_LIMIT] = next.dailyTokenLimit.coerceAtLeast(0)
            p[Keys.PER_SESSION_LIMIT] = next.perSessionLimit.coerceAtLeast(0)
            p[Keys.USAGE_RESET_HOUR] = next.usageResetHour.coerceIn(0, 23)
            p[Keys.USAGE_WARN_RATIO] = next.usageWarnRatio.coerceIn(0.1f, 0.99f)
            p[Keys.PROXY_ENABLED] = next.proxyEnabled
            p[Keys.PROXY_HOST] = next.proxyHost.trim()
            p[Keys.PROXY_PORT] = next.proxyPort.coerceIn(1, 65535)
            p[Keys.AUTO_LOCAL_FALLBACK] = next.autoLocalFallback
            p[Keys.LOCAL_BACKEND] = if (next.localBackend == "gpu") "gpu" else "cpu"
            p[Keys.ACTIVE_LOCAL_MODEL] = next.activeLocalModelId.trim()
            p[Keys.LOCAL_ENDPOINT_URL] = next.localEndpointUrl.trim()
            p[Keys.ACTIVE_WORKSPACE_ID] = next.activeWorkspaceId
        }
    }
}
