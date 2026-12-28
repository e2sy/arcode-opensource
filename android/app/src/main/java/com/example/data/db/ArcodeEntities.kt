package com.example.data.db

import androidx.room.Entity
import androidx.room.Index
import androidx.room.PrimaryKey

@Entity(tableName = "workspaces")
data class WorkspaceEntity(
    @PrimaryKey val id: String,
    val name: String,
    val path: String,
    val isSafUri: Boolean = false,
    val lastOpenedAt: Long = System.currentTimeMillis()
)

@Entity(
    tableName = "sessions",
    indices = [Index("workspaceId"), Index("updatedAt")]
)
data class SessionEntity(
    @PrimaryKey val id: String,
    val workspaceId: String,
    val title: String,
    val agentId: String = "build",
    val providerId: String = "openai",
    val modelId: String = "gpt-4o-mini",
    val remoteSessionId: String? = null,
    val isPinned: Boolean = false,
    val messageCount: Int = 0,
    val totalInputTokens: Int = 0,
    val totalOutputTokens: Int = 0,
    val createdAt: Long = System.currentTimeMillis(),
    val updatedAt: Long = System.currentTimeMillis()
)

@Entity(
    tableName = "messages",
    indices = [Index("sessionId"), Index("createdAt")]
)
data class MessageEntity(
    @PrimaryKey val id: String,
    val sessionId: String,
    val role: String, // user | assistant | system | tool
    val content: String,
    val thinkingText: String = "",
    val providerId: String = "",
    val modelId: String = "",
    val agentId: String = "",
    val inputTokens: Int = 0,
    val outputTokens: Int = 0,
    val durationMs: Long = 0L,
    val status: String = "done", // streaming | done | error | stopped
    val errorText: String = "",
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(
    tableName = "tool_calls",
    indices = [Index("messageId"), Index("sessionId")]
)
data class ToolCallEntity(
    @PrimaryKey val id: String,
    val messageId: String,
    val sessionId: String,
    val toolName: String,
    val argumentsJson: String,
    val resultText: String = "",
    val status: String = "pending", // pending | approved | denied | completed | failed
    val targetPath: String = "",
    val previousContent: String? = null,
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(
    tableName = "file_snapshots",
    indices = [Index("workspaceId"), Index("createdAt")]
)
data class FileSnapshotEntity(
    @PrimaryKey val id: String,
    val workspaceId: String,
    val sessionId: String = "",
    val messageId: String = "",
    val relativePath: String,
    val previousContent: String,
    val newContent: String,
    val summary: String = "",
    val createdAt: Long = System.currentTimeMillis()
)

@Entity(
    tableName = "usage_ledger",
    indices = [Index("dayKey"), Index("sessionId")]
)
data class UsageLedgerEntity(
    @PrimaryKey(autoGenerate = true) val id: Long = 0,
    val dayKey: String,
    val sessionId: String,
    val modelId: String,
    val estimatedTokens: Int,
    val chars: Int,
    val outcome: String, // allowed | blocked
    val timestamp: Long = System.currentTimeMillis()
)

@Entity(tableName = "providers")
data class ProviderConfigEntity(
    @PrimaryKey val id: String,
    val name: String,
    val type: String, // openai | gemini | anthropic | openrouter | ollama | custom
    val baseUrl: String,
    val defaultModel: String,
    val availableModelsCsv: String,
    val customModelsCsv: String = "",
    val enabled: Boolean = true,
    val isBuiltIn: Boolean = true,
    val updatedAt: Long = System.currentTimeMillis()
)
