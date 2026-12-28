package com.example.data.db

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Update
import kotlinx.coroutines.flow.Flow

@Dao
interface WorkspaceDao {
    @Query("SELECT * FROM workspaces ORDER BY lastOpenedAt DESC")
    fun observeAll(): Flow<List<WorkspaceEntity>>

    @Query("SELECT * FROM workspaces WHERE id = :id LIMIT 1")
    suspend fun getById(id: String): WorkspaceEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(workspace: WorkspaceEntity)

    @Query("DELETE FROM workspaces WHERE id = :id")
    suspend fun deleteById(id: String)
}

@Dao
interface SessionDao {
    @Query("SELECT * FROM sessions ORDER BY isPinned DESC, updatedAt DESC")
    fun observeAll(): Flow<List<SessionEntity>>

    @Query("SELECT * FROM sessions WHERE workspaceId = :workspaceId ORDER BY isPinned DESC, updatedAt DESC")
    fun observeByWorkspace(workspaceId: String): Flow<List<SessionEntity>>

    @Query("SELECT * FROM sessions WHERE id = :id LIMIT 1")
    suspend fun getById(id: String): SessionEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(session: SessionEntity)

    @Query("UPDATE sessions SET title = :title, updatedAt = :updatedAt WHERE id = :id")
    suspend fun rename(id: String, title: String, updatedAt: Long = System.currentTimeMillis())

    @Query("UPDATE sessions SET isPinned = :pinned WHERE id = :id")
    suspend fun setPinned(id: String, pinned: Boolean)

    @Query("DELETE FROM sessions WHERE id = :id")
    suspend fun deleteById(id: String)
}

@Dao
interface MessageDao {
    @Query("SELECT * FROM messages WHERE sessionId = :sessionId ORDER BY createdAt ASC")
    fun observeBySession(sessionId: String): Flow<List<MessageEntity>>

    @Query("SELECT * FROM messages WHERE sessionId = :sessionId ORDER BY createdAt ASC")
    suspend fun getBySession(sessionId: String): List<MessageEntity>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(message: MessageEntity)

    @Query("DELETE FROM messages WHERE sessionId = :sessionId")
    suspend fun deleteBySession(sessionId: String)

    @Query("DELETE FROM messages WHERE id = :id")
    suspend fun deleteById(id: String)
}

@Dao
interface ToolCallDao {
    @Query("SELECT * FROM tool_calls WHERE sessionId = :sessionId ORDER BY createdAt ASC")
    fun observeBySession(sessionId: String): Flow<List<ToolCallEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(toolCall: ToolCallEntity)

    @Query("DELETE FROM tool_calls WHERE sessionId = :sessionId")
    suspend fun deleteBySession(sessionId: String)
}

@Dao
interface FileSnapshotDao {
    @Query("SELECT * FROM file_snapshots WHERE workspaceId = :workspaceId ORDER BY createdAt DESC LIMIT 50")
    fun observeByWorkspace(workspaceId: String): Flow<List<FileSnapshotEntity>>

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insert(snapshot: FileSnapshotEntity)

    @Query("DELETE FROM file_snapshots WHERE id = :id")
    suspend fun deleteById(id: String)

    @Query("DELETE FROM file_snapshots WHERE workspaceId = :workspaceId")
    suspend fun clearWorkspace(workspaceId: String)
}

@Dao
interface UsageLedgerDao {
    @Query("SELECT * FROM usage_ledger WHERE dayKey = :dayKey ORDER BY timestamp DESC LIMIT 50")
    fun observeRecentForDay(dayKey: String): Flow<List<UsageLedgerEntity>>

    @Query("SELECT COUNT(*) FROM usage_ledger WHERE dayKey = :dayKey AND outcome = 'allowed'")
    suspend fun countAllowedForDay(dayKey: String): Int

    @Query("SELECT COUNT(*) FROM usage_ledger WHERE dayKey = :dayKey AND outcome = 'blocked'")
    suspend fun countBlockedForDay(dayKey: String): Int

    @Query("SELECT COALESCE(SUM(estimatedTokens), 0) FROM usage_ledger WHERE dayKey = :dayKey AND outcome = 'allowed'")
    suspend fun sumTokensForDay(dayKey: String): Int

    @Query("SELECT COUNT(*) FROM usage_ledger WHERE dayKey = :dayKey AND sessionId = :sessionId AND outcome = 'allowed'")
    suspend fun countAllowedForSession(dayKey: String, sessionId: String): Int

    @Insert
    suspend fun insert(entry: UsageLedgerEntity)

    @Query("DELETE FROM usage_ledger WHERE dayKey = :dayKey")
    suspend fun clearDay(dayKey: String)

    @Query("DELETE FROM usage_ledger")
    suspend fun clearAll()
}

@Dao
interface ProviderDao {
    @Query("SELECT * FROM providers ORDER BY isBuiltIn DESC, name ASC")
    fun observeAll(): Flow<List<ProviderConfigEntity>>

    @Query("SELECT * FROM providers WHERE id = :id LIMIT 1")
    suspend fun getById(id: String): ProviderConfigEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(provider: ProviderConfigEntity)

    @Update
    suspend fun update(provider: ProviderConfigEntity)

    @Query("DELETE FROM providers WHERE id = :id AND isBuiltIn = 0")
    suspend fun deleteCustom(id: String)
}
