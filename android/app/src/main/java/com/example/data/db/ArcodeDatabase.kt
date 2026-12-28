package com.example.data.db

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase

@Database(
    entities = [
        WorkspaceEntity::class,
        SessionEntity::class,
        MessageEntity::class,
        ToolCallEntity::class,
        FileSnapshotEntity::class,
        UsageLedgerEntity::class,
        ProviderConfigEntity::class
    ],
    version = 1,
    exportSchema = false
)
abstract class ArcodeDatabase : RoomDatabase() {
    abstract fun workspaceDao(): WorkspaceDao
    abstract fun sessionDao(): SessionDao
    abstract fun messageDao(): MessageDao
    abstract fun toolCallDao(): ToolCallDao
    abstract fun fileSnapshotDao(): FileSnapshotDao
    abstract fun usageLedgerDao(): UsageLedgerDao
    abstract fun providerDao(): ProviderDao

    companion object {
        @Volatile
        private var instance: ArcodeDatabase? = null

        fun getInstance(context: Context): ArcodeDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    ArcodeDatabase::class.java,
                    "arcode_ide.db"
                ).fallbackToDestructiveMigration().build().also { instance = it }
            }
    }
}
