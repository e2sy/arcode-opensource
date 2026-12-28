package com.example.ui

import android.app.Application
import android.net.Uri
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.example.data.db.ArcodeDatabase
import com.example.data.db.FileSnapshotEntity
import com.example.data.db.MessageEntity
import com.example.data.db.ProviderConfigEntity
import com.example.data.db.SessionEntity
import com.example.data.db.ToolCallEntity
import com.example.data.db.WorkspaceEntity
import com.example.data.prefs.ArcodePreferences
import com.example.data.prefs.ArcodeSettingsState
import com.example.data.repository.ArcodeRepository
import com.example.data.repository.UsageSummary
import com.example.data.security.KeystoreSecretStore
import com.example.engine.AiErrorClassifier
import com.example.engine.AiErrorKind
import com.example.engine.AiStreamEvent
import com.example.engine.ArcodeAgents
import com.example.engine.ConnectionTestResult
import com.example.engine.DirectAiClient
import com.example.engine.EngineMessage
import com.example.engine.InstalledLocalModel
import com.example.engine.LiteRtLmEngine
import com.example.engine.LocalEndpointScanner
import com.example.engine.LocalEndpointStatus
import com.example.engine.LocalEngineStatus
import com.example.engine.LocalModelCatalog
import com.example.engine.LocalModelManager
import com.example.engine.LocalModelSpec
import com.example.engine.ModelDownloadProgress
import com.example.engine.OpenCodeHealth
import com.example.engine.OpenCodeServerClient
import com.example.engine.ParsedToolCall
import com.example.engine.SecretRedactor
import com.example.engine.ToolCallParser
import com.example.engine.WorkspaceTools
import com.example.terminal.TerminalManager
import com.example.workspace.DocumentPreviewContent
import com.example.workspace.DocumentPreviewEngine
import com.example.workspace.GitRepoSnapshot
import com.example.workspace.GitService
import com.example.workspace.SearchHit
import com.example.workspace.WorkspaceEntry
import com.example.workspace.WorkspaceManager
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.SharingStarted
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flatMapLatest
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.stateIn
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.io.File
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

enum class ArcodeDestination { CHAT, FILES, EDITOR, TERMINAL, GIT, SETTINGS }

data class EditorTab(
    val relativePath: String,
    val absolutePath: String,
    val name: String,
    val extension: String,
    val content: String,
    val originalContent: String,
    val undoStack: List<String> = emptyList(),
    val redoStack: List<String> = emptyList(),
    val isPreviewMode: Boolean = false,
    val isBinaryPreview: Boolean = false,
    val previewContent: DocumentPreviewContent? = null,
    val lastModifiedDisk: Long = 0L
) {
    val isDirty: Boolean get() = content != originalContent
}

data class PendingPermissionRequest(
    val id: String = UUID.randomUUID().toString(),
    val sessionId: String,
    val messageId: String,
    val call: ParsedToolCall,
    val targetPath: String,
    val previewText: String
)

data class DiffModalState(
    val title: String,
    val oldText: String,
    val newText: String,
    val sideBySide: Boolean = false,
    val filePath: String = ""
)

class ArcodeViewModel(application: Application) : AndroidViewModel(application) {

    private val db = ArcodeDatabase.getInstance(application)
    private val prefs = ArcodePreferences(application)
    val secrets = KeystoreSecretStore(application)
    val repo = ArcodeRepository(db, prefs, secrets)
    val workspaceManager = WorkspaceManager(application)
    val terminalManager = TerminalManager(viewModelScope)
    val gitService = GitService()
    private val directAi = DirectAiClient()
    private val openCodeClient = OpenCodeServerClient()
    val localModelManager = LocalModelManager(application)
    val liteRtEngine = LiteRtLmEngine(application)
    private val localEndpointScanner = LocalEndpointScanner()

    val settings: StateFlow<ArcodeSettingsState> = repo.settingsFlow
        .stateIn(viewModelScope, SharingStarted.Eagerly, ArcodeSettingsState())

    val workspaces: StateFlow<List<WorkspaceEntity>> = repo.workspacesFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val sessions: StateFlow<List<SessionEntity>> = repo.sessionsFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val providers: StateFlow<List<ProviderConfigEntity>> = repo.providersFlow
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _destination = MutableStateFlow(ArcodeDestination.CHAT)
    val destination: StateFlow<ArcodeDestination> = _destination.asStateFlow()

    private val _activeSessionId = MutableStateFlow<String?>(null)
    val activeSessionId: StateFlow<String?> = _activeSessionId.asStateFlow()

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val activeMessages: StateFlow<List<MessageEntity>> = _activeSessionId
        .flatMapLatest { id -> if (id != null) repo.messagesFlow(id) else flowOf(emptyList()) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val activeToolCalls: StateFlow<List<ToolCallEntity>> = _activeSessionId
        .flatMapLatest { id -> if (id != null) repo.toolCallsFlow(id) else flowOf(emptyList()) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _activeWorkspace = MutableStateFlow<WorkspaceEntity?>(null)
    val activeWorkspace: StateFlow<WorkspaceEntity?> = _activeWorkspace.asStateFlow()

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    val workspaceSnapshots: StateFlow<List<FileSnapshotEntity>> = _activeWorkspace
        .flatMapLatest { ws -> if (ws != null) repo.snapshotsFlow(ws.id) else flowOf(emptyList()) }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    private val _fileTree = MutableStateFlow<List<WorkspaceEntry>>(emptyList())
    val fileTree: StateFlow<List<WorkspaceEntry>> = _fileTree.asStateFlow()

    private val _expandedDirs = MutableStateFlow(setOf("src"))
    val expandedDirs: StateFlow<Set<String>> = _expandedDirs.asStateFlow()

    private val _fileFilter = MutableStateFlow("")
    val fileFilter: StateFlow<String> = _fileFilter.asStateFlow()

    private val _searchHits = MutableStateFlow<List<SearchHit>>(emptyList())
    val searchHits: StateFlow<List<SearchHit>> = _searchHits.asStateFlow()

    private val _clipboardEntry = MutableStateFlow<Pair<WorkspaceEntry, Boolean>?>(null) // entry, isMove
    val clipboardEntry: StateFlow<Pair<WorkspaceEntry, Boolean>?> = _clipboardEntry.asStateFlow()

    private val _editorTabs = MutableStateFlow<List<EditorTab>>(emptyList())
    val editorTabs: StateFlow<List<EditorTab>> = _editorTabs.asStateFlow()

    private val _activeEditorPath = MutableStateFlow<String?>(null)
    val activeEditorPath: StateFlow<String?> = _activeEditorPath.asStateFlow()

    private val _attachedContextPaths = MutableStateFlow<List<String>>(emptyList())
    val attachedContextPaths: StateFlow<List<String>> = _attachedContextPaths.asStateFlow()

    private val _isGenerating = MutableStateFlow(false)
    val isGenerating: StateFlow<Boolean> = _isGenerating.asStateFlow()

    private val _statusMessage = MutableStateFlow<String?>(null)
    val statusMessage: StateFlow<String?> = _statusMessage.asStateFlow()

    private val _openCodeHealth = MutableStateFlow<OpenCodeHealth?>(null)
    val openCodeHealth: StateFlow<OpenCodeHealth?> = _openCodeHealth.asStateFlow()

    private val _providerTestResults = MutableStateFlow<Map<String, ConnectionTestResult>>(emptyMap())
    val providerTestResults: StateFlow<Map<String, ConnectionTestResult>> = _providerTestResults.asStateFlow()

    private val _permissionQueue = MutableStateFlow<List<PendingPermissionRequest>>(emptyList())
    val permissionQueue: StateFlow<List<PendingPermissionRequest>> = _permissionQueue.asStateFlow()

    private val _usageSummary = MutableStateFlow(UsageSummary())
    val usageSummary: StateFlow<UsageSummary> = _usageSummary.asStateFlow()

    private val _nextResetCountdown = MutableStateFlow(repo.nextResetCountdown(0))
    val nextResetCountdown: StateFlow<String> = _nextResetCountdown.asStateFlow()

    private val _gitSnapshot = MutableStateFlow(GitRepoSnapshot())
    val gitSnapshot: StateFlow<GitRepoSnapshot> = _gitSnapshot.asStateFlow()

    private val _gitBusy = MutableStateFlow(false)
    val gitBusy: StateFlow<Boolean> = _gitBusy.asStateFlow()

    private val _diffModal = MutableStateFlow<DiffModalState?>(null)
    val diffModal: StateFlow<DiffModalState?> = _diffModal.asStateFlow()

    private val _sidebarExpanded = MutableStateFlow(false)
    val sidebarExpanded: StateFlow<Boolean> = _sidebarExpanded.asStateFlow()

    val installedLocalModels: StateFlow<List<InstalledLocalModel>> = localModelManager.installedModels
    val modelDownloadProgress: StateFlow<ModelDownloadProgress> = localModelManager.downloadProgress
    val localEngineStatus: StateFlow<LocalEngineStatus> = liteRtEngine.status

    private val _localEndpoints = MutableStateFlow<List<LocalEndpointStatus>>(emptyList())
    val localEndpoints: StateFlow<List<LocalEndpointStatus>> = _localEndpoints.asStateFlow()

    private val _isScanningLocal = MutableStateFlow(false)
    val isScanningLocal: StateFlow<Boolean> = _isScanningLocal.asStateFlow()

    private val _providerCooldowns = MutableStateFlow<Map<String, Long>>(emptyMap())
    val providerCooldowns: StateFlow<Map<String, Long>> = _providerCooldowns.asStateFlow()

    private val _cloudQuotaWarning = MutableStateFlow<String?>(null)
    val cloudQuotaWarning: StateFlow<String?> = _cloudQuotaWarning.asStateFlow()

    private val sendGuard = AtomicBoolean(false)
    private var lastSentFingerprint: String = ""
    private var lastSentAtMs: Long = 0L

    private var streamJob: Job? = null
    private var downloadJob: Job? = null
    private var autoSaveJob: Job? = null

    init {
        viewModelScope.launch {
            repo.ensureDefaultProviders()
            val saved = repo.settingsFlow.first()
            directAi.configureProxy(saved.proxyEnabled, saved.proxyHost, saved.proxyPort)
            _nextResetCountdown.value = repo.nextResetCountdown(saved.usageResetHour)
            val existingWs = repo.workspacesFlow.first()
            val ws = existingWs.firstOrNull { it.id == saved.activeWorkspaceId }
                ?: existingWs.firstOrNull()
                ?: run {
                    val dir = workspaceManager.ensureDefaultWorkspace()
                    val entity = WorkspaceEntity(
                        id = "ws_default",
                        name = dir.name,
                        path = dir.absolutePath
                    )
                    db.workspaceDao().upsert(entity)
                    repo.prefs.update { it.copy(activeWorkspaceId = entity.id) }
                    entity
                }
            selectWorkspace(ws)
            val existingSessions = repo.sessionsFlow.first()
            _activeSessionId.value = existingSessions.firstOrNull()?.id
            refreshUsageSummary()
            localModelManager.refreshInstalled()
            scanLocalEndpoints(silent = true)
        }
        viewModelScope.launch {
            var lastProxy: Triple<Boolean, String, Int>? = null
            settings.collect { s ->
                val proxy = Triple(s.proxyEnabled, s.proxyHost, s.proxyPort)
                if (lastProxy != proxy) {
                    lastProxy = proxy
                    directAi.configureProxy(s.proxyEnabled, s.proxyHost, s.proxyPort)
                }
                _nextResetCountdown.value = repo.nextResetCountdown(s.usageResetHour)
            }
        }
        viewModelScope.launch {
            while (true) {
                delay(60_000L)
                _nextResetCountdown.value = repo.nextResetCountdown(settings.value.usageResetHour)
            }
        }
    }

    override fun onCleared() {
        directAi.cancelActive()
        localModelManager.cancelDownload()
        liteRtEngine.shutdown()
        super.onCleared()
    }

    fun navigate(dest: ArcodeDestination) {
        _destination.value = dest
        if (dest == ArcodeDestination.GIT) refreshGit()
        if (dest == ArcodeDestination.SETTINGS) refreshUsageSummary()
        if (dest == ArcodeDestination.FILES) refreshFileTree()
        if (dest == ArcodeDestination.TERMINAL) {
            _activeWorkspace.value?.let { terminalManager.ensureDefaultTab(it.path) }
        }
    }

    fun setSidebarExpanded(expanded: Boolean) {
        _sidebarExpanded.value = expanded
    }

    fun notify(msg: String) {
        _statusMessage.value = msg
    }

    fun clearNotification() {
        _statusMessage.value = null
    }

    fun updateSettings(transform: (ArcodeSettingsState) -> ArcodeSettingsState) {
        viewModelScope.launch {
            repo.prefs.update(transform)
            refreshUsageSummary()
        }
    }

    // ---- Workspaces ----

    fun selectWorkspace(ws: WorkspaceEntity) {
        _activeWorkspace.value = ws
        viewModelScope.launch {
            db.workspaceDao().upsert(ws.copy(lastOpenedAt = System.currentTimeMillis()))
            repo.prefs.update { it.copy(activeWorkspaceId = ws.id) }
            terminalManager.ensureDefaultTab(ws.path)
            refreshFileTree()
            refreshGit()
        }
    }

    fun createProject(name: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val dir = workspaceManager.createStarterProject(name)
            val ws = WorkspaceEntity(
                id = "ws_${UUID.randomUUID().toString().take(10)}",
                name = dir.name,
                path = dir.absolutePath
            )
            db.workspaceDao().upsert(ws)
            selectWorkspace(ws)
            notify("Created project '${dir.name}'")
        }
    }

    fun importSafFolder(treeUri: Uri) {
        viewModelScope.launch(Dispatchers.IO) {
            notify("Importing folder into workspace...")
            workspaceManager.importSafFolder(treeUri).onSuccess { dir ->
                val ws = WorkspaceEntity(
                    id = "ws_${UUID.randomUUID().toString().take(10)}",
                    name = dir.name,
                    path = dir.absolutePath,
                    isSafUri = false
                )
                db.workspaceDao().upsert(ws)
                selectWorkspace(ws)
                notify("Opened '${dir.name}'")
            }.onFailure {
                notify("Failed to open folder: ${it.message}")
            }
        }
    }

    fun importZip(zipUri: Uri) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            workspaceManager.importZipInto(zipUri, File(ws.path)).onSuccess { count ->
                refreshFileTree()
                notify("Imported $count files from ZIP")
            }.onFailure {
                notify("ZIP import failed: ${it.message}")
            }
        }
    }

    fun exportZip(destUri: Uri) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            workspaceManager.exportWorkspaceToZip(File(ws.path), destUri).onSuccess { count ->
                notify("Exported $count files to ZIP")
            }.onFailure {
                notify("ZIP export failed: ${it.message}")
            }
        }
    }

    fun refreshFileTree() {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            val tree = workspaceManager.listTree(File(ws.path), _expandedDirs.value, _fileFilter.value)
            _fileTree.value = tree
        }
    }

    fun toggleDir(relPath: String) {
        _expandedDirs.update { set ->
            if (relPath in set) set - relPath else set + relPath
        }
        refreshFileTree()
    }

    fun setFileFilter(filter: String) {
        _fileFilter.value = filter
        refreshFileTree()
    }

    fun searchProject(query: String) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            _searchHits.value = workspaceManager.searchAcrossProject(File(ws.path), query)
        }
    }

    fun createFile(relativePath: String) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            workspaceManager.createFile(File(ws.path), relativePath).onSuccess { file ->
                refreshFileTree()
                openFile(file.relativeTo(File(ws.path)).path)
                notify("Created ${file.name}")
            }.onFailure { notify("Create failed: ${it.message}") }
        }
    }

    fun createFolder(relativePath: String) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            workspaceManager.createFolder(File(ws.path), relativePath).onSuccess {
                refreshFileTree()
                notify("Created folder $relativePath")
            }.onFailure { notify("Folder create failed: ${it.message}") }
        }
    }

    fun renameEntry(entry: WorkspaceEntry, newName: String) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            workspaceManager.rename(File(ws.path), entry.relativePath, newName).onSuccess {
                refreshFileTree()
                notify("Renamed to $newName")
            }.onFailure { notify("Rename failed: ${it.message}") }
        }
    }

    fun deleteEntry(entry: WorkspaceEntry) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            workspaceManager.delete(File(ws.path), entry.relativePath).onSuccess {
                _editorTabs.update { list -> list.filterNot { it.relativePath == entry.relativePath } }
                if (_activeEditorPath.value == entry.relativePath) {
                    _activeEditorPath.value = _editorTabs.value.lastOrNull()?.relativePath
                }
                refreshFileTree()
                refreshGit()
                notify("Deleted ${entry.name}")
            }.onFailure { notify("Delete failed: ${it.message}") }
        }
    }

    fun setClipboard(entry: WorkspaceEntry, isMove: Boolean) {
        _clipboardEntry.value = entry to isMove
        notify(if (isMove) "Cut ${entry.name}" else "Copied ${entry.name}")
    }

    fun pasteClipboard(destDirRel: String) {
        val ws = _activeWorkspace.value ?: return
        val (entry, isMove) = _clipboardEntry.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            val res = if (isMove) {
                workspaceManager.move(File(ws.path), entry.relativePath, destDirRel)
            } else {
                workspaceManager.copy(File(ws.path), entry.relativePath, destDirRel)
            }
            res.onSuccess {
                if (isMove) _clipboardEntry.value = null
                refreshFileTree()
                notify(if (isMove) "Moved ${entry.name}" else "Pasted ${entry.name}")
            }.onFailure { notify("Paste failed: ${it.message}") }
        }
    }

    // ---- Editor & Document Previews ----

    fun openFile(relativePath: String) {
        val ws = _activeWorkspace.value ?: return
        val existing = _editorTabs.value.firstOrNull { it.relativePath == relativePath }
        if (existing != null) {
            _activeEditorPath.value = relativePath
            _destination.value = ArcodeDestination.EDITOR
            return
        }
        viewModelScope.launch(Dispatchers.IO) {
            val file = File(ws.path, relativePath)
            if (!file.exists() || !file.isFile) {
                notify("File not found: $relativePath")
                return@launch
            }
            val ext = file.extension.lowercase()
            val isBinaryDoc = ext in setOf("pdf", "docx", "xlsx", "pptx", "png", "jpg", "jpeg", "gif", "webp")
            if (isBinaryDoc) {
                val preview = if (ext in setOf("png", "jpg", "jpeg", "gif", "webp")) null
                else DocumentPreviewEngine.loadPreview(file)
                val tab = EditorTab(
                    relativePath = relativePath,
                    absolutePath = file.absolutePath,
                    name = file.name,
                    extension = ext,
                    content = "",
                    originalContent = "",
                    isPreviewMode = true,
                    isBinaryPreview = true,
                    previewContent = preview,
                    lastModifiedDisk = file.lastModified()
                )
                _editorTabs.update { it + tab }
                _activeEditorPath.value = relativePath
                _destination.value = ArcodeDestination.EDITOR
            } else {
                val text = runCatching { file.readText(Charsets.UTF_8) }.getOrDefault("")
                val tab = EditorTab(
                    relativePath = relativePath,
                    absolutePath = file.absolutePath,
                    name = file.name,
                    extension = ext,
                    content = text,
                    originalContent = text,
                    isPreviewMode = ext == "md" && false,
                    lastModifiedDisk = file.lastModified()
                )
                _editorTabs.update { it + tab }
                _activeEditorPath.value = relativePath
                _destination.value = ArcodeDestination.EDITOR
            }
        }
    }

    fun selectEditorTab(path: String) {
        _activeEditorPath.value = path
    }

    fun closeEditorTab(path: String) {
        _editorTabs.update { list -> list.filterNot { it.relativePath == path } }
        if (_activeEditorPath.value == path) {
            _activeEditorPath.value = _editorTabs.value.lastOrNull()?.relativePath
        }
    }

    fun updateEditorContent(path: String, newText: String) {
        _editorTabs.update { list ->
            list.map {
                if (it.relativePath == path && it.content != newText) {
                    it.copy(
                        content = newText,
                        undoStack = (it.undoStack + it.content).takeLast(40),
                        redoStack = emptyList()
                    )
                } else it
            }
        }
        if (settings.value.editorAutoSave) {
            autoSaveJob?.cancel()
            autoSaveJob = viewModelScope.launch {
                delay(1200)
                saveEditorTab(path, silent = true)
            }
        }
    }

    fun undoEditor(path: String) {
        _editorTabs.update { list ->
            list.map {
                if (it.relativePath == path && it.undoStack.isNotEmpty()) {
                    val prev = it.undoStack.last()
                    it.copy(
                        content = prev,
                        undoStack = it.undoStack.dropLast(1),
                        redoStack = (it.redoStack + it.content).takeLast(40)
                    )
                } else it
            }
        }
    }

    fun redoEditor(path: String) {
        _editorTabs.update { list ->
            list.map {
                if (it.relativePath == path && it.redoStack.isNotEmpty()) {
                    val next = it.redoStack.last()
                    it.copy(
                        content = next,
                        redoStack = it.redoStack.dropLast(1),
                        undoStack = (it.undoStack + it.content).takeLast(40)
                    )
                } else it
            }
        }
    }

    fun togglePreviewMode(path: String) {
        viewModelScope.launch(Dispatchers.IO) {
            val tab = _editorTabs.value.firstOrNull { it.relativePath == path } ?: return@launch
            val nextPreview = !tab.isPreviewMode
            val loaded = if (nextPreview && tab.extension == "json") {
                DocumentPreviewEngine.loadPreview(File(tab.absolutePath))
            } else tab.previewContent
            _editorTabs.update { list ->
                list.map {
                    if (it.relativePath == path) it.copy(isPreviewMode = nextPreview, previewContent = loaded) else it
                }
            }
        }
    }

    fun replaceInEditor(path: String, find: String, replace: String) {
        if (find.isEmpty()) return
        val tab = _editorTabs.value.firstOrNull { it.relativePath == path } ?: return
        if (!tab.content.contains(find)) {
            notify("No matches for '$find'")
            return
        }
        val count = tab.content.split(find).size - 1
        updateEditorContent(path, tab.content.replace(find, replace))
        notify("Replaced $count occurrence(s)")
    }

    fun saveEditorTab(path: String, silent: Boolean = false) {
        val tab = _editorTabs.value.firstOrNull { it.relativePath == path } ?: return
        if (tab.isBinaryPreview) return
        viewModelScope.launch(Dispatchers.IO) {
            val f = File(tab.absolutePath)
            runCatching {
                f.writeText(tab.content, Charsets.UTF_8)
                _editorTabs.update { list ->
                    list.map {
                        if (it.relativePath == path) {
                            it.copy(originalContent = tab.content, lastModifiedDisk = f.lastModified())
                        } else it
                    }
                }
                if (!silent) notify("Saved ${tab.name}")
            }.onFailure {
                notify("Save failed: ${it.message}")
            }
        }
    }

    fun applyCodeBlockToActiveFile(code: String) {
        val active = _activeEditorPath.value
        if (active == null) {
            notify("Open a file in the Editor first to apply code.")
            return
        }
        val tab = _editorTabs.value.firstOrNull { it.relativePath == active } ?: return
        _diffModal.value = DiffModalState(
            title = "Apply AI Code to ${tab.name}",
            oldText = tab.content,
            newText = code,
            filePath = active
        )
    }

    fun confirmApplyDiff() {
        val modal = _diffModal.value ?: return
        if (modal.filePath.isNotBlank()) {
            val ws = _activeWorkspace.value
            if (ws != null) {
                viewModelScope.launch(Dispatchers.IO) {
                    db.fileSnapshotDao().insert(
                        FileSnapshotEntity(
                            id = UUID.randomUUID().toString(),
                            workspaceId = ws.id,
                            sessionId = _activeSessionId.value.orEmpty(),
                            relativePath = modal.filePath,
                            previousContent = modal.oldText,
                            newContent = modal.newText,
                            summary = "Applied AI diff"
                        )
                    )
                }
            }
            updateEditorContent(modal.filePath, modal.newText)
            saveEditorTab(modal.filePath, silent = false)
        }
        _diffModal.value = null
    }

    fun restoreSnapshot(snapshot: FileSnapshotEntity) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch(Dispatchers.IO) {
            val f = File(ws.path, snapshot.relativePath)
            f.parentFile?.mkdirs()
            f.writeText(snapshot.previousContent, Charsets.UTF_8)
            _editorTabs.update { list ->
                list.map {
                    if (it.relativePath == snapshot.relativePath) {
                        it.copy(content = snapshot.previousContent, originalContent = snapshot.previousContent)
                    } else it
                }
            }
            notify("Restored ${snapshot.relativePath}")
        }
    }

    // ---- AI Context & Sessions ----

    fun toggleContextAttachment(relPath: String) {
        _attachedContextPaths.update { list ->
            if (relPath in list) list - relPath else (list + relPath).takeLast(6)
        }
    }

    fun newSession(title: String = "New session") {
        viewModelScope.launch {
            val s = settings.value
            val wsId = _activeWorkspace.value?.id ?: "ws_default"
            val session = repo.createSession(wsId, title, s.activeAgentId, s.activeProviderId, s.activeModelId)
            _activeSessionId.value = session.id
            _destination.value = ArcodeDestination.CHAT
        }
    }

    fun selectSession(session: SessionEntity) {
        _activeSessionId.value = session.id
        _destination.value = ArcodeDestination.CHAT
    }

    fun renameSession(id: String, title: String) {
        viewModelScope.launch { db.sessionDao().rename(id, title.trim().ifEmpty { "Untitled" }) }
    }

    fun togglePinSession(session: SessionEntity) {
        viewModelScope.launch { db.sessionDao().setPinned(session.id, !session.isPinned) }
    }

    fun deleteSession(id: String) {
        viewModelScope.launch {
            db.messageDao().deleteBySession(id)
            db.toolCallDao().deleteBySession(id)
            db.sessionDao().deleteById(id)
            if (_activeSessionId.value == id) {
                _activeSessionId.value = repo.sessionsFlow.first().firstOrNull()?.id
            }
        }
    }

    // ---- Local AI Mode (LiteRT-LM) & Local Endpoint Discovery ----

    fun dismissCloudQuotaWarning() {
        _cloudQuotaWarning.value = null
    }

    fun scanLocalEndpoints(silent: Boolean = false) {
        if (_isScanningLocal.value) return
        viewModelScope.launch {
            _isScanningLocal.value = true
            val s = settings.value
            val found = localEndpointScanner.scanAll(
                openCodeUrl = s.openCodeServerUrl,
                ollamaUrl = "http://127.0.0.1:11434/v1",
                customLocalUrl = s.localEndpointUrl
            )
            _localEndpoints.value = found
            // Sync discovered models into Room providers automatically
            for (ep in found) {
                if (ep.reachable && ep.models.isNotEmpty()) {
                    val provId = if (ep.id == "ollama") "ollama" else if (ep.id == "local_server") "local_server" else null
                    if (provId != null) {
                        val existing = db.providerDao().getById(provId)
                        if (existing != null) {
                            val merged = (ep.models + existing.availableModelsCsv.split(','))
                                .map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(60)
                            db.providerDao().upsert(
                                existing.copy(
                                    baseUrl = ep.openAiBaseUrl,
                                    defaultModel = if (existing.defaultModel.isBlank() || existing.defaultModel == "local-model") {
                                        ep.models.first()
                                    } else existing.defaultModel,
                                    availableModelsCsv = merged.joinToString(",")
                                )
                            )
                        }
                    }
                } else if (ep.id == "opencode_local") {
                    _openCodeHealth.value = OpenCodeHealth(
                        connected = ep.reachable,
                        url = ep.baseUrl,
                        latencyMs = ep.latencyMs,
                        detail = ep.detail
                    )
                }
            }
            _isScanningLocal.value = false
            if (!silent) {
                val onlineCount = found.count { it.reachable }
                notify("Local scan complete: $onlineCount local endpoint(s) online.")
            }
        }
    }

    fun useDiscoveredEndpoint(status: LocalEndpointStatus, modelId: String) {
        viewModelScope.launch {
            if (status.id == "opencode_local") {
                repo.prefs.update {
                    it.copy(
                        engineMode = "opencode_server",
                        openCodeServerUrl = status.baseUrl
                    )
                }
                notify("Switched to Termux OpenCode server.")
            } else {
                val provId = if (status.id == "ollama") "ollama" else "local_server"
                db.providerDao().getById(provId)?.let { prov ->
                    val merged = (listOf(modelId) + prov.availableModelsCsv.split(','))
                        .map { it.trim() }.filter { it.isNotEmpty() }.distinct()
                    db.providerDao().upsert(
                        prov.copy(
                            baseUrl = status.openAiBaseUrl,
                            defaultModel = modelId.ifBlank { prov.defaultModel },
                            availableModelsCsv = merged.joinToString(",")
                        )
                    )
                }
                repo.prefs.update {
                    it.copy(
                        engineMode = "direct",
                        activeProviderId = provId,
                        activeModelId = modelId.ifBlank { "local-model" }
                    )
                }
                _cloudQuotaWarning.value = null
                notify("Switched to ${status.label} ($modelId).")
            }
        }
    }

    fun downloadLocalModel(spec: LocalModelSpec, activateAfter: Boolean = true) {
        if (downloadJob?.isActive == true) {
            notify("A model download is already running.")
            return
        }
        downloadJob = viewModelScope.launch {
            notify("Downloading ${spec.displayName} (${LocalModelCatalog.formatBytes(spec.approxSizeBytes)})...")
            val result = localModelManager.downloadModel(spec)
            result.onSuccess { installed ->
                if (activateAfter) {
                    activateLocalModel(installed)
                } else {
                    notify("Downloaded ${installed.displayName}.")
                }
            }.onFailure { err ->
                notify(err.message ?: "Model download failed.")
            }
        }
    }

    fun cancelLocalModelDownload() {
        localModelManager.cancelDownload()
        downloadJob?.cancel()
        notify("Model download paused/cancelled.")
    }

    fun importLocalModel(uri: Uri, displayName: String) {
        viewModelScope.launch {
            notify("Importing offline model file...")
            localModelManager.importModelFromUri(uri, displayName).onSuccess { installed ->
                activateLocalModel(installed)
            }.onFailure { err ->
                notify("Import failed: ${err.message}")
            }
        }
    }

    fun activateLocalModel(model: InstalledLocalModel) {
        viewModelScope.launch {
            repo.prefs.update {
                it.copy(
                    engineMode = "direct",
                    activeProviderId = "local_litert",
                    activeModelId = model.id,
                    activeLocalModelId = model.id
                )
            }
            _cloudQuotaWarning.value = null
            val preferGpu = settings.value.localBackend == "gpu"
            val agent = ArcodeAgents.find(settings.value.activeAgentId)
            val res = liteRtEngine.loadModel(model.absolutePath, model.displayName, preferGpu, agent.systemPrompt)
            res.onSuccess { backend ->
                notify("Local AI ready: ${model.displayName} ($backend)")
            }.onFailure { err ->
                notify("Local AI load error: ${err.message}")
            }
        }
    }

    fun deleteLocalModel(model: InstalledLocalModel) {
        viewModelScope.launch {
            if (liteRtEngine.status.value.loadedModelPath == model.absolutePath) {
                liteRtEngine.unload()
            }
            localModelManager.deleteModel(model.absolutePath)
            if (settings.value.activeLocalModelId == model.id) {
                val next = localModelManager.installedModels.value.firstOrNull()
                repo.prefs.update { it.copy(activeLocalModelId = next?.id.orEmpty()) }
            }
            notify("Removed ${model.displayName}.")
        }
    }

    private fun resolveInstalledLocalModel(preferredId: String): InstalledLocalModel? {
        val list = localModelManager.installedModels.value.ifEmpty { localModelManager.refreshInstalled() }
        if (list.isEmpty()) return null
        return list.firstOrNull { it.id == preferredId || it.fileName == preferredId } ?: list.first()
    }

    private data class FallbackTarget(
        val isLiteRt: Boolean,
        val localModel: InstalledLocalModel? = null,
        val providerId: String,
        val modelId: String,
        val label: String,
        val baseUrl: String = ""
    )

    private fun resolveLocalFallbackTarget(s: ArcodeSettingsState): FallbackTarget? {
        val installed = resolveInstalledLocalModel(s.activeLocalModelId)
        if (installed != null) {
            return FallbackTarget(
                isLiteRt = true,
                localModel = installed,
                providerId = "local_litert",
                modelId = installed.id,
                label = installed.displayName
            )
        }
        val reachableServer = _localEndpoints.value.firstOrNull {
            it.reachable && it.id in setOf("ollama", "local_server") && it.models.isNotEmpty()
        }
        if (reachableServer != null) {
            val provId = if (reachableServer.id == "ollama") "ollama" else "local_server"
            val m = reachableServer.models.first()
            return FallbackTarget(
                isLiteRt = false,
                providerId = provId,
                modelId = m,
                label = "${reachableServer.label} ($m)",
                baseUrl = reachableServer.openAiBaseUrl
            )
        }
        return null
    }

    // ---- AI Streaming & Tools ----

    fun stopGeneration() {
        directAi.cancelActive()
        liteRtEngine.cancelActive()
        streamJob?.cancel()
        _isGenerating.value = false
        sendGuard.set(false)
    }

    fun retryLastPrompt() {
        if (_isGenerating.value) return
        val messages = activeMessages.value
        val lastUser = messages.lastOrNull { it.role == "user" } ?: return
        val lastAssistant = messages.lastOrNull { it.role == "assistant" }
        val reuseId = if (lastAssistant != null && lastAssistant.status == "error") lastAssistant.id else null
        executePrompt(
            rawPrompt = lastUser.content,
            isRetry = true,
            reuseAssistantId = reuseId,
            allowFallback = true
        )
    }

    fun continueGeneration() {
        sendPrompt("Continue your previous response from where you left off.")
    }

    fun sendPrompt(rawPrompt: String) {
        executePrompt(rawPrompt, isRetry = false, reuseAssistantId = null, allowFallback = true)
    }

    private fun executePrompt(
        rawPrompt: String,
        isRetry: Boolean,
        reuseAssistantId: String?,
        allowFallback: Boolean
    ) {
        val prompt = rawPrompt.trim()
        if (prompt.isEmpty() || _isGenerating.value) return
        if (!sendGuard.compareAndSet(false, true)) return

        val sSnapshot = settings.value
        val fp = "${_activeSessionId.value.orEmpty()}|${sSnapshot.activeProviderId}|${sSnapshot.activeModelId}|$prompt"
        val nowMs = System.currentTimeMillis()
        if (!isRetry && fp == lastSentFingerprint && (nowMs - lastSentAtMs) < 1500L) {
            sendGuard.set(false)
            return
        }
        lastSentFingerprint = fp
        lastSentAtMs = nowMs

        viewModelScope.launch {
            var streamStarted = false
            try {
                val s = settings.value
                val ws = _activeWorkspace.value
                var sessionId = _activeSessionId.value
                if (sessionId == null) {
                    val title = prompt.lines().first().take(42)
                    val created = repo.createSession(
                        ws?.id ?: "ws_default",
                        title,
                        s.activeAgentId,
                        s.activeProviderId,
                        s.activeModelId
                    )
                    sessionId = created.id
                    _activeSessionId.value = sessionId
                }

                // Check cloud provider cooldown (prevents failed request loops on HTTP 429 / quota exhaustion)
                val isCloudProvider = s.engineMode == "direct" &&
                    s.activeProviderId !in setOf("local_litert", "ollama", "local_server")
                val cooldownKey = "${s.activeProviderId}:${s.activeModelId}"
                val cooldownUntil = _providerCooldowns.value[cooldownKey] ?: 0L
                val inCooldown = isCloudProvider && cooldownUntil > System.currentTimeMillis()
                var immediateFallback: FallbackTarget? = null

                if (inCooldown) {
                    if (s.autoLocalFallback) {
                        immediateFallback = resolveLocalFallbackTarget(s)
                    }
                    if (immediateFallback == null) {
                        val remainSec = ((cooldownUntil - System.currentTimeMillis()) / 1000L).coerceAtLeast(1L)
                        val msg = "Cloud provider is cooling down after a rate/quota limit (${remainSec}s left). No offline local model is installed yet — download one in Settings → Local AI or switch provider."
                        _cloudQuotaWarning.value = msg
                        persistOrDedupeError(sessionId, reuseAssistantId, s.activeProviderId, s.activeModelId, s.activeAgentId, msg)
                        return@launch
                    }
                }

                // Local usage counter gate (completely independent from upstream cloud provider quotas!)
                val isLocalRequest = immediateFallback != null ||
                    (s.engineMode == "direct" && s.activeProviderId in setOf("local_litert", "ollama", "local_server"))
                directAi.configureProxy(s.proxyEnabled, s.proxyHost, s.proxyPort)

                var estTokens = (prompt.length / 4).coerceAtLeast(1)
                if (!isLocalRequest) {
                    var decision = repo.evaluateAndRecordUsage(sessionId, s.activeModelId, prompt, s)
                    if (!decision.allowed && s.usageAutoResetLocal) {
                        repo.resetTodayUsage(s.usageResetHour)
                        decision = repo.evaluateAndRecordUsage(sessionId, s.activeModelId, prompt, s)
                        if (decision.allowed) {
                            notify("Local usage counter auto-reset (local budget only).")
                        }
                    }
                    refreshUsageSummary()
                    if (!decision.allowed) {
                        notify("Local usage limit reached (${decision.limitName}). Reset in toolbar or Settings → Usage Limits.")
                        return@launch
                    }
                    estTokens = decision.estimatedTokens
                }

                // Build context with attached workspace files
                val contextSb = StringBuilder()
                if (ws != null && _attachedContextPaths.value.isNotEmpty()) {
                    for (rel in _attachedContextPaths.value) {
                        val f = File(ws.path, rel)
                        if (f.isFile && f.length() < 64_000) {
                            val content = runCatching { f.readText(Charsets.UTF_8) }.getOrDefault("")
                            val safeContent = if (s.privacyRedactSecretsInPrompt) SecretRedactor.redact(content) else content
                            contextSb.append("\n\n--- Attached file: $rel ---\n$safeContent\n")
                        }
                    }
                }
                val safePrompt = if (s.privacyRedactSecretsInPrompt) SecretRedactor.redact(prompt) else prompt
                val fullUserText = safePrompt + contextSb.toString()

                // Avoid duplicate user messages on retry
                val existingMessages = db.messageDao().getBySession(sessionId)
                val lastUserMsg = existingMessages.lastOrNull { it.role == "user" }
                val userMsgId = if (isRetry && lastUserMsg != null && lastUserMsg.content == prompt) {
                    lastUserMsg.id
                } else {
                    val createdMsg = MessageEntity(
                        id = "msg_${UUID.randomUUID().toString().take(12)}",
                        sessionId = sessionId,
                        role = "user",
                        content = prompt,
                        providerId = immediateFallback?.providerId ?: s.activeProviderId,
                        modelId = immediateFallback?.modelId ?: s.activeModelId,
                        agentId = s.activeAgentId,
                        inputTokens = estTokens,
                        status = "done"
                    )
                    db.messageDao().upsert(createdMsg)
                    createdMsg.id
                }

                // Update session title if first prompt
                val sess = db.sessionDao().getById(sessionId)
                if (sess != null && sess.messageCount == 0) {
                    db.sessionDao().upsert(
                        sess.copy(
                            title = prompt.lines().first().take(48),
                            messageCount = 1,
                            updatedAt = System.currentTimeMillis()
                        )
                    )
                }

                val assistantMsgId = reuseAssistantId ?: "msg_${UUID.randomUUID().toString().take(12)}"
                val initialNotice = if (immediateFallback != null) {
                    "Cloud provider cooling down — continuing locally via ${immediateFallback.label}."
                } else ""
                var assistantMsg = MessageEntity(
                    id = assistantMsgId,
                    sessionId = sessionId,
                    role = "assistant",
                    content = "",
                    thinkingText = initialNotice,
                    providerId = immediateFallback?.providerId
                        ?: if (s.engineMode == "opencode_server") "opencode" else s.activeProviderId,
                    modelId = immediateFallback?.modelId ?: s.activeModelId,
                    agentId = s.activeAgentId,
                    status = "streaming"
                )
                db.messageDao().upsert(assistantMsg)
                _isGenerating.value = true
                streamStarted = true
                val startMs = System.currentTimeMillis()

                val agent = ArcodeAgents.find(s.activeAgentId)
                val sysPrompt = buildString {
                    append(agent.systemPrompt)
                    if (ws != null) {
                        append("\nActive workspace: ${ws.name}")
                        if (agent.id != "plan") {
                            append("\n").append(ArcodeAgents.TOOL_PROTOCOL_INSTRUCTIONS)
                        }
                    }
                }
                val historyBeforeCurrent = db.messageDao().getBySession(sessionId)
                    .filter { it.id != assistantMsgId && it.status != "error" && (it.role == "user" || it.role == "assistant" || it.role == "tool") }
                val history = historyBeforeCurrent
                    .takeLast(20)
                    .map { EngineMessage(it.role, if (it.id == userMsgId) fullUserText else it.content) }
                val priorHistoryOnly = historyBeforeCurrent
                    .filter { it.id != userMsgId }
                    .takeLast(12)
                    .map { EngineMessage(it.role, it.content) }

                streamJob = launch(Dispatchers.IO) {
                    try {
                        if (immediateFallback != null) {
                            runLocalFallbackAttempt(
                                fallback = immediateFallback,
                                s = s,
                                ws = ws,
                                sessionId = sessionId,
                                assistantMsgInit = assistantMsg,
                                sysPrompt = sysPrompt,
                                priorHistory = priorHistoryOnly,
                                fullHistory = history,
                                latestUserPrompt = fullUserText,
                                startMs = startMs,
                                estInTok = estTokens
                            )
                        } else if (s.engineMode == "opencode_server") {
                            val password = secrets.getSecret(KeystoreSecretStore.OPENCODE_SERVER_PASSWORD)
                            var remoteId = sess?.remoteSessionId
                            if (remoteId.isNullOrBlank()) {
                                val created = openCodeClient.createRemoteSession(
                                    s.openCodeServerUrl,
                                    s.openCodeUsername,
                                    password,
                                    sess?.title ?: "Arcode Mobile"
                                )
                                remoteId = created.getOrNull()
                                if (remoteId == null) {
                                    val classified = AiErrorClassifier.classify(
                                        created.exceptionOrNull()?.message ?: "OpenCode server unreachable.",
                                        providerName = "OpenCode Server",
                                        isLocalProvider = true
                                    )
                                    val fb = if (allowFallback && s.autoLocalFallback) resolveLocalFallbackTarget(s) else null
                                    if (fb != null) {
                                        runLocalFallbackAttempt(
                                            fb, s, ws, sessionId,
                                            assistantMsg.copy(thinkingText = "OpenCode server offline — switched to ${fb.label}."),
                                            sysPrompt, priorHistoryOnly, history, fullUserText, startMs, estTokens
                                        )
                                    } else {
                                        db.messageDao().upsert(
                                            assistantMsg.copy(
                                                status = "error",
                                                errorText = classified.userMessage,
                                                durationMs = System.currentTimeMillis() - startMs
                                            )
                                        )
                                    }
                                    return@launch
                                }
                                if (sess != null) {
                                    db.sessionDao().upsert(sess.copy(remoteSessionId = remoteId))
                                }
                            }
                            val res = openCodeClient.sendPrompt(
                                s.openCodeServerUrl,
                                s.openCodeUsername,
                                password,
                                remoteId,
                                fullUserText,
                                s.activeProviderId,
                                s.activeModelId
                            )
                            res.onSuccess { text ->
                                _cloudQuotaWarning.value = null
                                db.messageDao().upsert(
                                    assistantMsg.copy(
                                        content = text,
                                        status = "done",
                                        outputTokens = (text.length / 4).coerceAtLeast(1),
                                        durationMs = System.currentTimeMillis() - startMs
                                    )
                                )
                            }.onFailure { err ->
                                val classified = AiErrorClassifier.classify(
                                    err.message ?: "OpenCode prompt error",
                                    providerName = "OpenCode Server"
                                )
                                if (classified.isProviderQuota) {
                                    _cloudQuotaWarning.value = classified.userMessage
                                }
                                db.messageDao().upsert(
                                    assistantMsg.copy(
                                        status = "error",
                                        errorText = classified.userMessage,
                                        durationMs = System.currentTimeMillis() - startMs
                                    )
                                )
                            }
                        } else if (s.activeProviderId == "local_litert") {
                            val localModel = resolveInstalledLocalModel(s.activeModelId)
                                ?: resolveInstalledLocalModel(s.activeLocalModelId)
                            if (localModel == null) {
                                val msg = "No offline LiteRT-LM model downloaded yet. Open Settings → Local AI and tap Download."
                                db.messageDao().upsert(
                                    assistantMsg.copy(
                                        status = "error",
                                        errorText = msg,
                                        durationMs = System.currentTimeMillis() - startMs
                                    )
                                )
                                return@launch
                            }
                            runLiteRtStream(
                                localModel = localModel,
                                s = s,
                                ws = ws,
                                sessionId = sessionId,
                                assistantMsgInit = assistantMsg.copy(modelId = localModel.id),
                                sysPrompt = sysPrompt,
                                priorHistory = priorHistoryOnly,
                                latestUserPrompt = fullUserText,
                                startMs = startMs,
                                estInTok = estTokens
                            )
                        } else {
                            val provider = db.providerDao().getById(s.activeProviderId)
                            if (provider == null) {
                                db.messageDao().upsert(
                                    assistantMsg.copy(status = "error", errorText = "Active provider not found.")
                                )
                                return@launch
                            }
                            val apiKey = secrets.getSecret(KeystoreSecretStore.providerApiKey(provider.id))
                            val contentBuf = StringBuilder()
                            val thinkBuf = StringBuilder()
                            var inTok = estTokens
                            var outTok = 0
                            var lastFlush = 0L
                            var errorEvent: AiStreamEvent.Error? = null

                            directAi.streamChat(
                                provider = provider,
                                apiKey = apiKey,
                                modelId = s.activeModelId.ifBlank { provider.defaultModel },
                                systemPrompt = sysPrompt,
                                messages = history,
                                stream = s.streamResponses
                            ).collect { ev ->
                                when (ev) {
                                    is AiStreamEvent.Delta -> {
                                        contentBuf.append(ev.text)
                                        val now = System.currentTimeMillis()
                                        if (now - lastFlush > 60) {
                                            assistantMsg = assistantMsg.copy(
                                                content = contentBuf.toString(),
                                                thinkingText = thinkBuf.toString()
                                            )
                                            db.messageDao().upsert(assistantMsg)
                                            lastFlush = now
                                        }
                                    }
                                    is AiStreamEvent.Thinking -> thinkBuf.append(ev.text)
                                    is AiStreamEvent.Usage -> {
                                        if (ev.inputTokens > 0) inTok = ev.inputTokens
                                        if (ev.outputTokens > 0) outTok = ev.outputTokens
                                    }
                                    is AiStreamEvent.Error -> errorEvent = ev
                                    is AiStreamEvent.Done -> {
                                        val finalContent = contentBuf.toString()
                                        if (outTok == 0 && finalContent.isNotEmpty()) {
                                            outTok = (finalContent.length / 4).coerceAtLeast(1)
                                        }
                                        if (errorEvent == null) {
                                            _cloudQuotaWarning.value = null
                                            // Clear cooldown on successful cloud call
                                            _providerCooldowns.update { it - cooldownKey }
                                            assistantMsg = assistantMsg.copy(
                                                content = finalContent,
                                                thinkingText = thinkBuf.toString(),
                                                inputTokens = inTok,
                                                outputTokens = outTok,
                                                durationMs = System.currentTimeMillis() - startMs,
                                                status = if (ev.finishReason == "stopped") "stopped" else "done"
                                            )
                                            db.messageDao().upsert(assistantMsg)
                                            db.sessionDao().getById(sessionId)?.let { cur ->
                                                db.sessionDao().upsert(
                                                    cur.copy(
                                                        messageCount = cur.messageCount + 1,
                                                        totalInputTokens = cur.totalInputTokens + inTok,
                                                        totalOutputTokens = cur.totalOutputTokens + outTok,
                                                        updatedAt = System.currentTimeMillis()
                                                    )
                                                )
                                            }
                                            val calls = ToolCallParser.extract(finalContent)
                                            if (calls.isNotEmpty() && ws != null) {
                                                dispatchToolCalls(sessionId, assistantMsgId, calls, ws, s)
                                            }
                                        }
                                    }
                                }
                            }

                            val err = errorEvent
                            if (err != null) {
                                val classified = AiErrorClassifier.classify(
                                    rawMessage = err.message,
                                    httpCode = err.httpCode,
                                    retryAfterHeader = err.retryAfterSeconds?.toString(),
                                    providerName = provider.name,
                                    isLocalProvider = provider.id in setOf("ollama", "local_server", "local_litert")
                                )
                                // Place failing cloud provider/model into cooldown so requests never loop
                                if (classified.kind in setOf(AiErrorKind.QUOTA_EXHAUSTED, AiErrorKind.RATE_LIMITED)) {
                                    val waitMs = (classified.retryAfterSeconds ?: 120) * 1000L
                                    _providerCooldowns.update { it + (cooldownKey to (System.currentTimeMillis() + waitMs)) }
                                    _cloudQuotaWarning.value = classified.userMessage
                                }

                                // Single-hop Auto Local Fallback when cloud fails or hits quota
                                val canFallback = allowFallback && s.autoLocalFallback && classified.shouldFallbackToLocal
                                val fallback = if (canFallback) resolveLocalFallbackTarget(s) else null
                                if (fallback != null) {
                                    val note = "${provider.name} unavailable (${classified.kind.name.lowercase().replace('_', ' ')}) — auto-switched to Local AI: ${fallback.label}."
                                    notify("Switched to Local AI: ${fallback.label}")
                                    runLocalFallbackAttempt(
                                        fallback = fallback,
                                        s = s,
                                        ws = ws,
                                        sessionId = sessionId,
                                        assistantMsgInit = assistantMsg.copy(
                                            thinkingText = note,
                                            content = "",
                                            status = "streaming",
                                            errorText = ""
                                        ),
                                        sysPrompt = sysPrompt,
                                        priorHistory = priorHistoryOnly,
                                        fullHistory = history,
                                        latestUserPrompt = fullUserText,
                                        startMs = startMs,
                                        estInTok = estTokens
                                    )
                                } else {
                                    db.messageDao().upsert(
                                        assistantMsg.copy(
                                            content = contentBuf.toString(),
                                            thinkingText = thinkBuf.toString(),
                                            status = "error",
                                            errorText = classified.userMessage,
                                            durationMs = System.currentTimeMillis() - startMs
                                        )
                                    )
                                }
                            }
                        }
                    } finally {
                        _isGenerating.value = false
                        sendGuard.set(false)
                    }
                }
            } finally {
                if (!streamStarted) {
                    _isGenerating.value = false
                    sendGuard.set(false)
                }
            }
        }
    }

    private suspend fun persistOrDedupeError(
        sessionId: String,
        reuseAssistantId: String?,
        providerId: String,
        modelId: String,
        agentId: String,
        message: String
    ) {
        val last = db.messageDao().getBySession(sessionId).lastOrNull()
        val id = when {
            reuseAssistantId != null -> reuseAssistantId
            last != null && last.role == "assistant" && last.status == "error" && last.errorText == message -> last.id
            else -> "msg_${UUID.randomUUID().toString().take(12)}"
        }
        db.messageDao().upsert(
            MessageEntity(
                id = id,
                sessionId = sessionId,
                role = "assistant",
                content = "",
                providerId = providerId,
                modelId = modelId,
                agentId = agentId,
                status = "error",
                errorText = message
            )
        )
    }

    private suspend fun runLocalFallbackAttempt(
        fallback: FallbackTarget,
        s: ArcodeSettingsState,
        ws: WorkspaceEntity?,
        sessionId: String,
        assistantMsgInit: MessageEntity,
        sysPrompt: String,
        priorHistory: List<EngineMessage>,
        fullHistory: List<EngineMessage>,
        latestUserPrompt: String,
        startMs: Long,
        estInTok: Int
    ) {
        val updatedInit = assistantMsgInit.copy(
            providerId = fallback.providerId,
            modelId = fallback.modelId,
            status = "streaming"
        )
        db.messageDao().upsert(updatedInit)
        if (fallback.isLiteRt && fallback.localModel != null) {
            runLiteRtStream(
                localModel = fallback.localModel,
                s = s,
                ws = ws,
                sessionId = sessionId,
                assistantMsgInit = updatedInit,
                sysPrompt = sysPrompt,
                priorHistory = priorHistory,
                latestUserPrompt = latestUserPrompt,
                startMs = startMs,
                estInTok = estInTok
            )
        } else {
            val prov = db.providerDao().getById(fallback.providerId) ?: ProviderConfigEntity(
                id = fallback.providerId,
                name = fallback.label,
                type = "ollama",
                baseUrl = fallback.baseUrl,
                defaultModel = fallback.modelId,
                availableModelsCsv = fallback.modelId
            )
            var msg = updatedInit
            val buf = StringBuilder()
            var outTok = 0
            var lastFlush = 0L
            directAi.streamChat(
                provider = prov,
                apiKey = "",
                modelId = fallback.modelId,
                systemPrompt = sysPrompt,
                messages = fullHistory,
                stream = s.streamResponses
            ).collect { ev ->
                when (ev) {
                    is AiStreamEvent.Delta -> {
                        buf.append(ev.text)
                        val now = System.currentTimeMillis()
                        if (now - lastFlush > 60) {
                            msg = msg.copy(content = buf.toString())
                            db.messageDao().upsert(msg)
                            lastFlush = now
                        }
                    }
                    is AiStreamEvent.Thinking -> {
                        msg = msg.copy(thinkingText = (msg.thinkingText + "\n" + ev.text).trim())
                    }
                    is AiStreamEvent.Usage -> {
                        if (ev.outputTokens > 0) outTok = ev.outputTokens
                    }
                    is AiStreamEvent.Error -> {
                        msg = msg.copy(
                            status = "error",
                            errorText = "Local fallback failed: ${ev.message}",
                            durationMs = System.currentTimeMillis() - startMs
                        )
                        db.messageDao().upsert(msg)
                    }
                    is AiStreamEvent.Done -> {
                        val finalText = buf.toString()
                        if (outTok == 0 && finalText.isNotEmpty()) outTok = (finalText.length / 4).coerceAtLeast(1)
                        if (msg.status != "error") {
                            msg = msg.copy(
                                content = finalText,
                                inputTokens = estInTok,
                                outputTokens = outTok,
                                durationMs = System.currentTimeMillis() - startMs,
                                status = if (ev.finishReason == "stopped") "stopped" else "done"
                            )
                            db.messageDao().upsert(msg)
                            val calls = ToolCallParser.extract(finalText)
                            if (calls.isNotEmpty() && ws != null) {
                                dispatchToolCalls(sessionId, msg.id, calls, ws, s)
                            }
                        }
                    }
                }
            }
        }
    }

    private suspend fun runLiteRtStream(
        localModel: InstalledLocalModel,
        s: ArcodeSettingsState,
        ws: WorkspaceEntity?,
        sessionId: String,
        assistantMsgInit: MessageEntity,
        sysPrompt: String,
        priorHistory: List<EngineMessage>,
        latestUserPrompt: String,
        startMs: Long,
        estInTok: Int
    ) {
        var msg = assistantMsgInit
        val buf = StringBuilder()
        var inTok = estInTok
        var outTok = 0
        var lastFlush = 0L

        liteRtEngine.streamChat(
            modelPath = localModel.absolutePath,
            modelDisplayName = localModel.displayName,
            preferGpu = s.localBackend == "gpu",
            sessionId = sessionId,
            systemPrompt = sysPrompt,
            priorHistory = priorHistory,
            latestUserPrompt = latestUserPrompt
        ).collect { ev ->
            when (ev) {
                is AiStreamEvent.Delta -> {
                    buf.append(ev.text)
                    val now = System.currentTimeMillis()
                    if (now - lastFlush > 60) {
                        msg = msg.copy(content = buf.toString())
                        db.messageDao().upsert(msg)
                        lastFlush = now
                    }
                }
                is AiStreamEvent.Thinking -> {
                    msg = msg.copy(thinkingText = (msg.thinkingText + "\n" + ev.text).trim())
                }
                is AiStreamEvent.Usage -> {
                    if (ev.inputTokens > 0) inTok = ev.inputTokens
                    if (ev.outputTokens > 0) outTok = ev.outputTokens
                }
                is AiStreamEvent.Error -> {
                    msg = msg.copy(
                        status = "error",
                        errorText = ev.message,
                        durationMs = System.currentTimeMillis() - startMs
                    )
                    db.messageDao().upsert(msg)
                }
                is AiStreamEvent.Done -> {
                    val finalContent = buf.toString()
                    if (outTok == 0 && finalContent.isNotEmpty()) outTok = (finalContent.length / 4).coerceAtLeast(1)
                    if (msg.status != "error") {
                        msg = msg.copy(
                            content = finalContent,
                            inputTokens = inTok,
                            outputTokens = outTok,
                            durationMs = System.currentTimeMillis() - startMs,
                            status = if (ev.finishReason == "stopped") "stopped" else "done"
                        )
                        db.messageDao().upsert(msg)
                        db.sessionDao().getById(sessionId)?.let { cur ->
                            db.sessionDao().upsert(
                                cur.copy(
                                    messageCount = cur.messageCount + 1,
                                    totalInputTokens = cur.totalInputTokens + inTok,
                                    totalOutputTokens = cur.totalOutputTokens + outTok,
                                    updatedAt = System.currentTimeMillis()
                                )
                            )
                        }
                        val calls = ToolCallParser.extract(finalContent)
                        if (calls.isNotEmpty() && ws != null) {
                            dispatchToolCalls(sessionId, msg.id, calls, ws, s)
                        }
                    }
                }
            }
        }
    }

    private suspend fun dispatchToolCalls(
        sessionId: String,
        messageId: String,
        calls: List<ParsedToolCall>,
        ws: WorkspaceEntity,
        s: ArcodeSettingsState
    ) {
        for (call in calls) {
            val policy = when (call.toolName) {
                "read_file", "list_files" -> s.permReadFile
                "search_files" -> s.permSearchFile
                "write_file" -> s.permWriteFile
                "edit_file" -> s.permEditFile
                else -> "ask"
            }
            val targetPath = WorkspaceTools.extractTargetPath(call.argumentsJson)
            when (policy) {
                "deny" -> {
                    db.toolCallDao().upsert(
                        ToolCallEntity(
                            id = UUID.randomUUID().toString(),
                            messageId = messageId,
                            sessionId = sessionId,
                            toolName = call.toolName,
                            argumentsJson = call.argumentsJson,
                            resultText = "Denied by tool permission policy.",
                            status = "denied",
                            targetPath = targetPath
                        )
                    )
                }
                "allow" -> {
                    executeAndRecordTool(sessionId, messageId, call, ws)
                }
                else -> {
                    val preview = runCatching {
                        val obj = JSONObject(call.argumentsJson)
                        when (call.toolName) {
                            "write_file" -> "Write ${obj.optString("content").length} chars to $targetPath"
                            "edit_file" -> "Replace snippet in $targetPath"
                            else -> call.argumentsJson.take(200)
                        }
                    }.getOrDefault(call.argumentsJson.take(200))
                    _permissionQueue.update {
                        it + PendingPermissionRequest(
                            sessionId = sessionId,
                            messageId = messageId,
                            call = call,
                            targetPath = targetPath,
                            previewText = preview
                        )
                    }
                }
            }
        }
    }

    fun resolvePermission(req: PendingPermissionRequest, allow: Boolean, alwaysAllow: Boolean) {
        _permissionQueue.update { list -> list.filterNot { it.id == req.id } }
        viewModelScope.launch(Dispatchers.IO) {
            if (alwaysAllow && allow) {
                repo.prefs.update { st ->
                    when (req.call.toolName) {
                        "read_file", "list_files" -> st.copy(permReadFile = "allow")
                        "search_files" -> st.copy(permSearchFile = "allow")
                        "write_file" -> st.copy(permWriteFile = "allow")
                        "edit_file" -> st.copy(permEditFile = "allow")
                        else -> st
                    }
                }
            }
            if (!allow) {
                db.toolCallDao().upsert(
                    ToolCallEntity(
                        id = UUID.randomUUID().toString(),
                        messageId = req.messageId,
                        sessionId = req.sessionId,
                        toolName = req.call.toolName,
                        argumentsJson = req.call.argumentsJson,
                        resultText = "Denied by user.",
                        status = "denied",
                        targetPath = req.targetPath
                    )
                )
                return@launch
            }
            val ws = _activeWorkspace.value ?: return@launch
            executeAndRecordTool(req.sessionId, req.messageId, req.call, ws)
        }
    }

    private suspend fun executeAndRecordTool(
        sessionId: String,
        messageId: String,
        call: ParsedToolCall,
        ws: WorkspaceEntity
    ) {
        val result = WorkspaceTools.execute(File(ws.path), call.toolName, call.argumentsJson)
        db.toolCallDao().upsert(
            ToolCallEntity(
                id = UUID.randomUUID().toString(),
                messageId = messageId,
                sessionId = sessionId,
                toolName = call.toolName,
                argumentsJson = call.argumentsJson,
                resultText = result.output.take(4000),
                status = if (result.ok) "completed" else "failed",
                targetPath = result.targetPath,
                previousContent = result.previousContent
            )
        )
        if (result.ok && result.previousContent != null && result.newContent != null) {
            db.fileSnapshotDao().insert(
                FileSnapshotEntity(
                    id = UUID.randomUUID().toString(),
                    workspaceId = ws.id,
                    sessionId = sessionId,
                    messageId = messageId,
                    relativePath = result.targetPath,
                    previousContent = result.previousContent,
                    newContent = result.newContent,
                    summary = "${call.toolName} on ${result.targetPath}"
                )
            )
            refreshFileTree()
            refreshGit()
        }
    }

    // ---- Providers & OpenCode Server ----

    fun saveProvider(provider: ProviderConfigEntity, apiKey: String?) {
        viewModelScope.launch(Dispatchers.IO) {
            db.providerDao().upsert(provider.copy(updatedAt = System.currentTimeMillis()))
            if (apiKey != null) {
                secrets.putSecret(KeystoreSecretStore.providerApiKey(provider.id), apiKey.trim())
            }
            notify("Saved ${provider.name}")
        }
    }

    fun testProvider(provider: ProviderConfigEntity) {
        viewModelScope.launch {
            val s = settings.value
            directAi.configureProxy(s.proxyEnabled, s.proxyHost, s.proxyPort)
            val apiKey = secrets.getSecret(KeystoreSecretStore.providerApiKey(provider.id))
            val result = directAi.testConnectionAndDiscoverModels(provider, apiKey)
            _providerTestResults.update { it + (provider.id to result) }
            if (result.ok && result.discoveredModels.isNotEmpty()) {
                val merged = (result.discoveredModels + provider.availableModelsCsv.split(','))
                    .map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(120)
                db.providerDao().upsert(provider.copy(availableModelsCsv = merged.joinToString(",")))
            }
            notify("${provider.name}: ${result.message}")
        }
    }

    fun testOpenCodeServer(url: String, username: String, password: String) {
        viewModelScope.launch {
            if (password.isNotEmpty()) {
                secrets.putSecret(KeystoreSecretStore.OPENCODE_SERVER_PASSWORD, password)
            }
            val savedPw = secrets.getSecret(KeystoreSecretStore.OPENCODE_SERVER_PASSWORD)
            repo.prefs.update { it.copy(openCodeServerUrl = url.trim(), openCodeUsername = username.trim()) }
            val health = openCodeClient.probe(url, username, savedPw)
            _openCodeHealth.value = health
            notify(if (health.connected) "OpenCode connected: ${health.detail}" else "OpenCode: ${health.detail}")
        }
    }

    // ---- Git ----

    fun refreshGit() {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch {
            _gitSnapshot.value = gitService.inspect(File(ws.path))
        }
    }

    fun gitInit() {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch {
            _gitBusy.value = true
            gitService.initRepo(File(ws.path))
                .onSuccess { notify("Initialized Git repository"); refreshGit() }
                .onFailure { notify("Git init failed: ${it.message}") }
            _gitBusy.value = false
        }
    }

    fun gitClone(url: String, folderName: String) {
        viewModelScope.launch(Dispatchers.IO) {
            _gitBusy.value = true
            val safe = folderName.trim().ifEmpty {
                url.substringAfterLast('/').removeSuffix(".git").ifEmpty { "cloned-repo" }
            }
            val target = File(workspaceManager.workspacesRoot, safe)
            val token = secrets.getSecret(KeystoreSecretStore.GITHUB_TOKEN)
            gitService.cloneRepo(url, target, token).onSuccess {
                val ws = WorkspaceEntity(
                    id = "ws_${UUID.randomUUID().toString().take(10)}",
                    name = target.name,
                    path = target.absolutePath
                )
                db.workspaceDao().upsert(ws)
                selectWorkspace(ws)
                notify("Cloned $safe")
            }.onFailure {
                notify("Clone failed: ${it.message}")
            }
            _gitBusy.value = false
        }
    }

    fun gitStage(path: String) = runGitAction { gitService.stage(File(it.path), path) }
    fun gitStageAll() = runGitAction { gitService.stageAll(File(it.path)) }
    fun gitUnstage(path: String) = runGitAction { gitService.unstage(File(it.path), path) }
    fun gitCreateBranch(name: String) = runGitAction { gitService.createBranch(File(it.path), name) }
    fun gitSwitchBranch(name: String) = runGitAction { gitService.switchBranch(File(it.path), name) }
    fun gitRestoreFile(path: String) = runGitAction {
        gitService.restoreFile(File(it.path), path).also { refreshFileTree() }
    }

    fun gitCommit(message: String, authorName: String, authorEmail: String) {
        if (message.isBlank()) {
            notify("Enter a commit message.")
            return
        }
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch {
            _gitBusy.value = true
            gitService.commit(File(ws.path), message, authorName, authorEmail)
                .onSuccess { hash -> notify("Committed $hash"); refreshGit() }
                .onFailure { notify("Commit failed: ${it.message}") }
            _gitBusy.value = false
        }
    }

    fun gitPull() {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch {
            _gitBusy.value = true
            val token = secrets.getSecret(KeystoreSecretStore.GITHUB_TOKEN)
            gitService.pull(File(ws.path), token)
                .onSuccess { notify(it); refreshGit(); refreshFileTree() }
                .onFailure { notify("Pull failed: ${it.message}") }
            _gitBusy.value = false
        }
    }

    fun gitPush() {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch {
            _gitBusy.value = true
            val token = secrets.getSecret(KeystoreSecretStore.GITHUB_TOKEN)
            gitService.push(File(ws.path), token)
                .onSuccess { notify(it); refreshGit() }
                .onFailure { notify("Push failed: ${it.message}") }
            _gitBusy.value = false
        }
    }

    fun openGitDiff(relativePath: String, sideBySide: Boolean = false) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch {
            val (oldText, newText) = gitService.diffFilePair(File(ws.path), relativePath)
            _diffModal.value = DiffModalState(
                title = "Diff: $relativePath",
                oldText = oldText,
                newText = newText,
                sideBySide = sideBySide
            )
        }
    }

    fun closeDiffModal() {
        _diffModal.value = null
    }

    fun toggleDiffMode() {
        _diffModal.update { it?.copy(sideBySide = !it.sideBySide) }
    }

    private fun runGitAction(block: suspend (WorkspaceEntity) -> Result<Unit>) {
        val ws = _activeWorkspace.value ?: return
        viewModelScope.launch {
            _gitBusy.value = true
            block(ws)
                .onSuccess { refreshGit() }
                .onFailure { notify("Git error: ${it.message}") }
            _gitBusy.value = false
        }
    }

    // ---- Usage & Settings Export/Import ----

    fun refreshUsageSummary() {
        viewModelScope.launch {
            val s = settings.value
            _usageSummary.value = repo.getUsageSummary(s)
            _nextResetCountdown.value = repo.nextResetCountdown(s.usageResetHour)
        }
    }

    fun resetTodayUsage() {
        viewModelScope.launch {
            repo.resetTodayUsage(settings.value.usageResetHour)
            refreshUsageSummary()
            notify("Reset local usage counters for today")
        }
    }

    fun clearCache() {
        viewModelScope.launch(Dispatchers.IO) {
            val bytes = workspaceManager.clearAppCache()
            notify("Cleared ${bytes / 1024} KB of cache")
        }
    }

    fun exportSettingsJson(): String {
        val s = settings.value
        return JSONObject()
            .put("themeId", s.themeId)
            .put("colorSchemeMode", s.colorSchemeMode)
            .put("uiFontSize", s.uiFontSize.toDouble())
            .put("editorFontSize", s.editorFontSize.toDouble())
            .put("terminalFontSize", s.terminalFontSize.toDouble())
            .put("editorTabSize", s.editorTabSize)
            .put("editorWordWrap", s.editorWordWrap)
            .put("editorLineNumbers", s.editorLineNumbers)
            .put("editorAutoSave", s.editorAutoSave)
            .put("engineMode", s.engineMode)
            .put("activeProviderId", s.activeProviderId)
            .put("activeModelId", s.activeModelId)
            .put("activeAgentId", s.activeAgentId)
            .put("openCodeServerUrl", s.openCodeServerUrl)
            .put("usageEnabled", s.usageEnabled)
            .put("usageAutoResetLocal", s.usageAutoResetLocal)
            .put("showUsageToolbar", s.showUsageToolbar)
            .put("dailyRequestLimit", s.dailyRequestLimit)
            .put("dailyTokenLimit", s.dailyTokenLimit)
            .put("perSessionLimit", s.perSessionLimit)
            .put("usageResetHour", s.usageResetHour)
            .put("proxyEnabled", s.proxyEnabled)
            .put("proxyHost", s.proxyHost)
            .put("proxyPort", s.proxyPort)
            .put("autoLocalFallback", s.autoLocalFallback)
            .put("localBackend", s.localBackend)
            .put("activeLocalModelId", s.activeLocalModelId)
            .put("localEndpointUrl", s.localEndpointUrl)
            .toString(2)
    }

    fun importSettingsJson(json: String) {
        viewModelScope.launch {
            runCatching {
                val obj = JSONObject(json)
                repo.prefs.update { cur ->
                    cur.copy(
                        themeId = obj.optString("themeId", cur.themeId),
                        colorSchemeMode = obj.optString("colorSchemeMode", cur.colorSchemeMode),
                        uiFontSize = obj.optDouble("uiFontSize", cur.uiFontSize.toDouble()).toFloat(),
                        editorFontSize = obj.optDouble("editorFontSize", cur.editorFontSize.toDouble()).toFloat(),
                        terminalFontSize = obj.optDouble("terminalFontSize", cur.terminalFontSize.toDouble()).toFloat(),
                        editorTabSize = obj.optInt("editorTabSize", cur.editorTabSize),
                        editorWordWrap = obj.optBoolean("editorWordWrap", cur.editorWordWrap),
                        editorLineNumbers = obj.optBoolean("editorLineNumbers", cur.editorLineNumbers),
                        editorAutoSave = obj.optBoolean("editorAutoSave", cur.editorAutoSave),
                        engineMode = obj.optString("engineMode", cur.engineMode),
                        activeProviderId = obj.optString("activeProviderId", cur.activeProviderId),
                        activeModelId = obj.optString("activeModelId", cur.activeModelId),
                        activeAgentId = obj.optString("activeAgentId", cur.activeAgentId),
                        openCodeServerUrl = obj.optString("openCodeServerUrl", cur.openCodeServerUrl),
                        usageEnabled = obj.optBoolean("usageEnabled", cur.usageEnabled),
                        usageAutoResetLocal = obj.optBoolean("usageAutoResetLocal", cur.usageAutoResetLocal),
                        showUsageToolbar = obj.optBoolean("showUsageToolbar", cur.showUsageToolbar),
                        dailyRequestLimit = obj.optInt("dailyRequestLimit", cur.dailyRequestLimit),
                        dailyTokenLimit = obj.optInt("dailyTokenLimit", cur.dailyTokenLimit),
                        perSessionLimit = obj.optInt("perSessionLimit", cur.perSessionLimit),
                        usageResetHour = obj.optInt("usageResetHour", cur.usageResetHour),
                        proxyEnabled = obj.optBoolean("proxyEnabled", cur.proxyEnabled),
                        proxyHost = obj.optString("proxyHost", cur.proxyHost),
                        proxyPort = obj.optInt("proxyPort", cur.proxyPort).coerceIn(1, 65535),
                        autoLocalFallback = obj.optBoolean("autoLocalFallback", cur.autoLocalFallback),
                        localBackend = obj.optString("localBackend", cur.localBackend),
                        activeLocalModelId = obj.optString("activeLocalModelId", cur.activeLocalModelId),
                        localEndpointUrl = obj.optString("localEndpointUrl", cur.localEndpointUrl)
                    )
                }
                notify("Imported settings (API keys remain encrypted separately)")
            }.onFailure {
                notify("Invalid settings JSON: ${it.message}")
            }
        }
    }
}
