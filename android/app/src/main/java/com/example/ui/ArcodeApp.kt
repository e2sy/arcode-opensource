package com.example.ui

import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.Menu
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.rounded.AccountTree
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.DrawerValue
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalNavigationDrawer
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationBarItemDefaults
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberDrawerState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.example.data.security.KeystoreSecretStore
import com.example.ui.components.ArcodeLogoBadge
import com.example.ui.components.ArcodeSidebarContent
import com.example.ui.components.PermissionApprovalDialog
import com.example.ui.screens.ChatScreen
import com.example.ui.screens.DiffViewerModal
import com.example.ui.screens.EditorScreen
import com.example.ui.screens.FilesScreen
import com.example.ui.screens.GitScreen
import com.example.ui.screens.SettingsScreen
import com.example.ui.screens.TerminalScreen
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.ArcodeTheme
import com.example.ui.theme.LocalArcodePalette
import kotlinx.coroutines.launch

@Composable
fun ArcodeApp(viewModel: ArcodeViewModel) {
    val settings by viewModel.settings.collectAsStateWithLifecycle()
    val workspaces by viewModel.workspaces.collectAsStateWithLifecycle()
    val activeWorkspace by viewModel.activeWorkspace.collectAsStateWithLifecycle()
    val sessions by viewModel.sessions.collectAsStateWithLifecycle()
    val activeSessionId by viewModel.activeSessionId.collectAsStateWithLifecycle()
    val messages by viewModel.activeMessages.collectAsStateWithLifecycle()
    val toolCalls by viewModel.activeToolCalls.collectAsStateWithLifecycle()
    val providers by viewModel.providers.collectAsStateWithLifecycle()
    val destination by viewModel.destination.collectAsStateWithLifecycle()
    val fileTree by viewModel.fileTree.collectAsStateWithLifecycle()
    val expandedDirs by viewModel.expandedDirs.collectAsStateWithLifecycle()
    val fileFilter by viewModel.fileFilter.collectAsStateWithLifecycle()
    val searchHits by viewModel.searchHits.collectAsStateWithLifecycle()
    val clipboardEntry by viewModel.clipboardEntry.collectAsStateWithLifecycle()
    val editorTabs by viewModel.editorTabs.collectAsStateWithLifecycle()
    val activeEditorPath by viewModel.activeEditorPath.collectAsStateWithLifecycle()
    val attachedPaths by viewModel.attachedContextPaths.collectAsStateWithLifecycle()
    val snapshots by viewModel.workspaceSnapshots.collectAsStateWithLifecycle()
    val isGenerating by viewModel.isGenerating.collectAsStateWithLifecycle()
    val statusMessage by viewModel.statusMessage.collectAsStateWithLifecycle()
    val openCodeHealth by viewModel.openCodeHealth.collectAsStateWithLifecycle()
    val providerTestResults by viewModel.providerTestResults.collectAsStateWithLifecycle()
    val permissionQueue by viewModel.permissionQueue.collectAsStateWithLifecycle()
    val usageSummary by viewModel.usageSummary.collectAsStateWithLifecycle()
    val nextResetCountdown by viewModel.nextResetCountdown.collectAsStateWithLifecycle()
    val installedLocalModels by viewModel.installedLocalModels.collectAsStateWithLifecycle()
    val modelDownloadProgress by viewModel.modelDownloadProgress.collectAsStateWithLifecycle()
    val localEngineStatus by viewModel.localEngineStatus.collectAsStateWithLifecycle()
    val localEndpoints by viewModel.localEndpoints.collectAsStateWithLifecycle()
    val isScanningLocal by viewModel.isScanningLocal.collectAsStateWithLifecycle()
    val cloudQuotaWarning by viewModel.cloudQuotaWarning.collectAsStateWithLifecycle()
    val gitSnapshot by viewModel.gitSnapshot.collectAsStateWithLifecycle()
    val gitBusy by viewModel.gitBusy.collectAsStateWithLifecycle()
    val diffModal by viewModel.diffModal.collectAsStateWithLifecycle()

    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val snackbarHostState = remember { SnackbarHostState() }
    val drawerState = rememberDrawerState(DrawerValue.Closed)
    var showCreateProjectDialog by remember { mutableStateOf(false) }
    var newProjectName by remember { mutableStateOf("") }
    var requestedSettingsSection by remember { mutableStateOf<String?>(null) }

    // Android Storage Access Framework (SAF) launchers
    val openFolderLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocumentTree()) { uri ->
        if (uri != null) {
            runCatching {
                context.contentResolver.takePersistableUriPermission(
                    uri,
                    Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                )
            }
            viewModel.importSafFolder(uri)
        }
    }

    val importZipLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) viewModel.importZip(uri)
    }

    val exportZipLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) { uri ->
        if (uri != null) viewModel.exportZip(uri)
    }

    val exportSettingsLauncher = rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/json")) { uri ->
        if (uri != null) {
            runCatching {
                context.contentResolver.openOutputStream(uri)?.use { out ->
                    out.write(viewModel.exportSettingsJson().toByteArray(Charsets.UTF_8))
                }
                viewModel.notify("Settings exported")
            }.onFailure { viewModel.notify("Export failed: ${it.message}") }
        }
    }

    val importSettingsLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            runCatching {
                val text = context.contentResolver.openInputStream(uri)?.bufferedReader()?.readText().orEmpty()
                viewModel.importSettingsJson(text)
            }.onFailure { viewModel.notify("Import failed: ${it.message}") }
        }
    }

    val importLocalModelLauncher = rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
        if (uri != null) {
            val displayName = uri.lastPathSegment?.substringAfterLast('/') ?: "imported-model.litertlm"
            viewModel.importLocalModel(uri, displayName)
        }
    }

    LaunchedEffect(statusMessage) {
        statusMessage?.let {
            snackbarHostState.showSnackbar(it)
            viewModel.clearNotification()
        }
    }

    // Back navigation returns secondary tabs to Chat
    BackHandler(enabled = destination != ArcodeDestination.CHAT) {
        viewModel.navigate(ArcodeDestination.CHAT)
    }

    val hasActiveKey = remember(settings.activeProviderId, settings.engineMode, openCodeHealth, installedLocalModels) {
        if (settings.engineMode == "opencode_server") {
            openCodeHealth?.connected == true
        } else if (settings.activeProviderId == "local_litert") {
            installedLocalModels.isNotEmpty()
        } else {
            settings.activeProviderId in setOf("ollama", "opencode", "local_server") ||
                viewModel.secrets.hasSecret(KeystoreSecretStore.providerApiKey(settings.activeProviderId))
        }
    }

    ArcodeTheme(
        themeId = settings.themeId,
        colorSchemeMode = settings.colorSchemeMode,
        uiFontSize = settings.uiFontSize
    ) {
        val palette = LocalArcodePalette.current

        BoxWithConstraints(
            modifier = Modifier
                .fillMaxSize()
                .background(palette.backgroundBase)
        ) {
            val isWideLayout = maxWidth >= 760.dp

            val sidebar: @Composable (closeDrawer: (() -> Unit)?) -> Unit = { closeDrawer ->
                ArcodeSidebarContent(
                    workspaces = workspaces,
                    activeWorkspace = activeWorkspace,
                    sessions = sessions,
                    activeSessionId = activeSessionId,
                    destination = destination,
                    engineMode = settings.engineMode,
                    hasActiveKey = hasActiveKey,
                    openCodeHealth = openCodeHealth,
                    onSelectDestination = viewModel::navigate,
                    onNewSession = { viewModel.newSession() },
                    onSelectSession = viewModel::selectSession,
                    onRenameSession = viewModel::renameSession,
                    onTogglePin = viewModel::togglePinSession,
                    onDeleteSession = viewModel::deleteSession,
                    onSelectWorkspace = viewModel::selectWorkspace,
                    onCreateProject = { newProjectName = ""; showCreateProjectDialog = true },
                    onOpenFolder = { openFolderLauncher.launch(null) },
                    onCloseDrawer = closeDrawer
                )
            }

            val mainContent: @Composable () -> Unit = {
                Scaffold(
                    containerColor = palette.backgroundBase,
                    contentWindowInsets = WindowInsets(0, 0, 0, 0),
                    snackbarHost = { SnackbarHost(snackbarHostState) },
                    topBar = {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .background(palette.backgroundStrong)
                                .statusBarsPadding()
                        ) {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .height(50.dp)
                                    .padding(horizontal = 4.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                if (!isWideLayout) {
                                    IconButton(
                                        onClick = { scope.launch { drawerState.open() } },
                                        modifier = Modifier.testTag("open_sidebar_button")
                                    ) {
                                        Icon(Icons.Outlined.Menu, "Open sidebar", tint = palette.textStrong)
                                    }
                                } else {
                                    Spacer(Modifier.width(12.dp))
                                }
                                ArcodeLogoBadge(sizeDp = 22)
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    text = when (destination) {
                                        ArcodeDestination.CHAT -> activeWorkspace?.name ?: "Arcode"
                                        ArcodeDestination.FILES -> "Files"
                                        ArcodeDestination.EDITOR -> "Editor"
                                        ArcodeDestination.TERMINAL -> "Terminal"
                                        ArcodeDestination.GIT -> "Git"
                                        ArcodeDestination.SETTINGS -> "Settings"
                                    },
                                    style = MaterialTheme.typography.titleMedium,
                                    color = palette.textStrong,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f)
                                )
                                if (destination == ArcodeDestination.CHAT) {
                                    IconButton(onClick = { viewModel.newSession() }, modifier = Modifier.testTag("top_new_session_button")) {
                                        Icon(Icons.Outlined.Add, "New session", tint = palette.textWeak)
                                    }
                                }
                                Text(
                                    text = when {
                                        settings.engineMode == "opencode_server" -> "OC"
                                        settings.activeProviderId == "local_litert" -> "LOCAL"
                                        else -> "API"
                                    },
                                    fontFamily = ArcodeMonoFamily,
                                    fontSize = 10.sp,
                                    color = if (hasActiveKey) palette.success else palette.warning,
                                    modifier = Modifier.padding(end = 10.dp)
                                )
                            }
                            HorizontalDivider(color = palette.borderWeak)
                        }
                    },
                    bottomBar = {
                        if (!isWideLayout) {
                            Column(modifier = Modifier.background(palette.backgroundStrong).navigationBarsPadding()) {
                                HorizontalDivider(color = palette.borderWeak)
                                NavigationBar(
                                    containerColor = palette.backgroundStrong,
                                    tonalElevation = 0.dp,
                                    windowInsets = WindowInsets(0, 0, 0, 0),
                                    modifier = Modifier.height(60.dp)
                                ) {
                                    val items = listOf(
                                        Triple(ArcodeDestination.CHAT, "Chat", Icons.Outlined.ChatBubbleOutline),
                                        Triple(ArcodeDestination.FILES, "Files", Icons.Outlined.Folder),
                                        Triple(ArcodeDestination.EDITOR, "Code", Icons.Outlined.Code),
                                        Triple(ArcodeDestination.TERMINAL, "Shell", Icons.Outlined.Terminal),
                                        Triple(ArcodeDestination.GIT, "Git", Icons.Rounded.AccountTree),
                                        Triple(ArcodeDestination.SETTINGS, "Prefs", Icons.Outlined.Settings)
                                    )
                                    items.forEach { (dest, label, icon) ->
                                        NavigationBarItem(
                                            selected = destination == dest,
                                            onClick = { viewModel.navigate(dest) },
                                            icon = { Icon(icon, label, modifier = Modifier.size(19.dp)) },
                                            label = { Text(label, fontSize = 10.sp, maxLines = 1) },
                                            colors = NavigationBarItemDefaults.colors(
                                                selectedIconColor = palette.primary,
                                                selectedTextColor = palette.primary,
                                                indicatorColor = palette.primary.copy(alpha = 0.14f),
                                                unselectedIconColor = palette.textWeak,
                                                unselectedTextColor = palette.textWeak
                                            )
                                        )
                                    }
                                }
                            }
                        }
                    }
                ) { innerPadding ->
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .padding(innerPadding)
                            .imePadding()
                    ) {
                        when (destination) {
                            ArcodeDestination.CHAT -> ChatScreen(
                                settings = settings,
                                workspace = activeWorkspace,
                                providers = providers,
                                messages = messages,
                                toolCalls = toolCalls,
                                attachedContextPaths = attachedPaths,
                                isGenerating = isGenerating,
                                hasActiveKey = hasActiveKey,
                                usageSummary = usageSummary,
                                nextResetCountdown = nextResetCountdown,
                                installedLocalModels = installedLocalModels,
                                cloudQuotaWarning = cloudQuotaWarning,
                                onDismissCloudQuotaWarning = viewModel::dismissCloudQuotaWarning,
                                onResetLocalUsage = viewModel::resetTodayUsage,
                                onToggleAutoResetLocal = { enabled ->
                                    viewModel.updateSettings { it.copy(usageAutoResetLocal = enabled) }
                                },
                                onToggleAutoLocalFallback = { enabled ->
                                    viewModel.updateSettings { it.copy(autoLocalFallback = enabled) }
                                },
                                onOpenLocalAiSetup = {
                                    requestedSettingsSection = "local"
                                    viewModel.navigate(ArcodeDestination.SETTINGS)
                                },
                                onSend = viewModel::sendPrompt,
                                onStop = viewModel::stopGeneration,
                                onRetry = viewModel::retryLastPrompt,
                                onContinue = viewModel::continueGeneration,
                                onSwitchModel = { provId, modelId ->
                                    viewModel.updateSettings {
                                        it.copy(engineMode = "direct", activeProviderId = provId, activeModelId = modelId)
                                    }
                                },
                                onSwitchAgent = { agentId ->
                                    viewModel.updateSettings { it.copy(activeAgentId = agentId) }
                                },
                                onOpenFilesToAttach = { viewModel.navigate(ArcodeDestination.FILES) },
                                onRemoveAttachment = viewModel::toggleContextAttachment,
                                onOpenSettingsProviders = { viewModel.navigate(ArcodeDestination.SETTINGS) },
                                onCopyCode = { viewModel.notify("Code copied") },
                                onApplyCode = viewModel::applyCodeBlockToActiveFile
                            )

                            ArcodeDestination.FILES -> FilesScreen(
                                workspace = activeWorkspace,
                                entries = fileTree,
                                expandedDirs = expandedDirs,
                                filter = fileFilter,
                                searchHits = searchHits,
                                clipboardEntry = clipboardEntry,
                                attachedPaths = attachedPaths,
                                snapshots = snapshots,
                                onFilterChange = viewModel::setFileFilter,
                                onSearchProject = viewModel::searchProject,
                                onToggleDir = viewModel::toggleDir,
                                onOpenFile = viewModel::openFile,
                                onCreateFile = viewModel::createFile,
                                onCreateFolder = viewModel::createFolder,
                                onRename = viewModel::renameEntry,
                                onDelete = viewModel::deleteEntry,
                                onSetClipboard = viewModel::setClipboard,
                                onPaste = viewModel::pasteClipboard,
                                onToggleAttachContext = viewModel::toggleContextAttachment,
                                onImportZip = { importZipLauncher.launch(arrayOf("application/zip", "application/octet-stream")) },
                                onExportZip = {
                                    val name = (activeWorkspace?.name ?: "arcode-project") + ".zip"
                                    exportZipLauncher.launch(name)
                                },
                                onOpenFolderSaf = { openFolderLauncher.launch(null) },
                                onCreateProject = viewModel::createProject,
                                onRestoreSnapshot = viewModel::restoreSnapshot
                            )

                            ArcodeDestination.EDITOR -> EditorScreen(
                                tabs = editorTabs,
                                activePath = activeEditorPath,
                                settings = settings,
                                onSelectTab = viewModel::selectEditorTab,
                                onCloseTab = viewModel::closeEditorTab,
                                onUpdateContent = viewModel::updateEditorContent,
                                onSave = { p -> viewModel.saveEditorTab(p, false) },
                                onUndo = viewModel::undoEditor,
                                onRedo = viewModel::redoEditor,
                                onTogglePreview = viewModel::togglePreviewMode,
                                onReplace = viewModel::replaceInEditor,
                                onOpenFiles = { viewModel.navigate(ArcodeDestination.FILES) }
                            )

                            ArcodeDestination.TERMINAL -> TerminalScreen(
                                terminalManager = viewModel.terminalManager,
                                workspacePath = activeWorkspace?.path ?: context.filesDir.absolutePath,
                                fontSizeSp = settings.terminalFontSize,
                                onCopyNotice = { viewModel.notify("Copied terminal scrollback") }
                            )

                            ArcodeDestination.GIT -> GitScreen(
                                snapshot = gitSnapshot,
                                busy = gitBusy,
                                onRefresh = viewModel::refreshGit,
                                onInit = viewModel::gitInit,
                                onClone = viewModel::gitClone,
                                onStage = viewModel::gitStage,
                                onStageAll = viewModel::gitStageAll,
                                onUnstage = viewModel::gitUnstage,
                                onCommit = viewModel::gitCommit,
                                onPull = viewModel::gitPull,
                                onPush = viewModel::gitPush,
                                onCreateBranch = viewModel::gitCreateBranch,
                                onSwitchBranch = viewModel::gitSwitchBranch,
                                onOpenDiff = viewModel::openGitDiff,
                                onRestoreFile = viewModel::gitRestoreFile
                            )

                            ArcodeDestination.SETTINGS -> SettingsScreen(
                                settings = settings,
                                providers = providers,
                                secrets = viewModel.secrets,
                                providerTestResults = providerTestResults,
                                openCodeHealth = openCodeHealth,
                                usageSummary = usageSummary,
                                nextResetCountdown = nextResetCountdown,
                                installedLocalModels = installedLocalModels,
                                modelDownloadProgress = modelDownloadProgress,
                                localEngineStatus = localEngineStatus,
                                localEndpoints = localEndpoints,
                                isScanningLocal = isScanningLocal,
                                availableStorageBytes = viewModel.localModelManager.availableStorageBytes(),
                                initialSectionKey = requestedSettingsSection,
                                onConsumeInitialSection = { requestedSettingsSection = null },
                                onUpdateSettings = viewModel::updateSettings,
                                onSaveProvider = viewModel::saveProvider,
                                onTestProvider = viewModel::testProvider,
                                onTestOpenCode = viewModel::testOpenCodeServer,
                                onDownloadLocalModel = { spec -> viewModel.downloadLocalModel(spec, true) },
                                onCancelLocalDownload = viewModel::cancelLocalModelDownload,
                                onImportLocalModel = { importLocalModelLauncher.launch(arrayOf("*/*")) },
                                onActivateLocalModel = viewModel::activateLocalModel,
                                onDeleteLocalModel = viewModel::deleteLocalModel,
                                onScanLocalEndpoints = { viewModel.scanLocalEndpoints(false) },
                                onUseDiscoveredEndpoint = viewModel::useDiscoveredEndpoint,
                                onResetUsage = viewModel::resetTodayUsage,
                                onClearCache = viewModel::clearCache,
                                onExportSettings = { exportSettingsLauncher.launch("arcode-settings.json") },
                                onImportSettings = { importSettingsLauncher.launch(arrayOf("application/json")) }
                            )
                        }
                    }
                }
            }

            if (isWideLayout) {
                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .statusBarsPadding()
                        .navigationBarsPadding()
                ) {
                    sidebar(null)
                    Box(Modifier.weight(1f).fillMaxSize()) {
                        mainContent()
                    }
                }
            } else {
                ModalNavigationDrawer(
                    drawerState = drawerState,
                    drawerContent = {
                        Box(Modifier.statusBarsPadding().navigationBarsPadding()) {
                            sidebar { scope.launch { drawerState.close() } }
                        }
                    },
                    content = mainContent
                )
            }
        }

        // Real permission approval dialog for AI tool calls
        permissionQueue.firstOrNull()?.let { pending ->
            PermissionApprovalDialog(
                req = pending,
                onResolve = { allow, always -> viewModel.resolvePermission(pending, allow, always) }
            )
        }

        // Diff viewer modal (AI apply & Git diffs)
        diffModal?.let { modal ->
            DiffViewerModal(
                state = modal,
                onToggleMode = viewModel::toggleDiffMode,
                onAcceptApply = if (modal.filePath.isNotBlank()) viewModel::confirmApplyDiff else null,
                onDismiss = viewModel::closeDiffModal
            )
        }

        // Create Project Dialog
        if (showCreateProjectDialog) {
            AlertDialog(
                onDismissRequest = { showCreateProjectDialog = false },
                containerColor = palette.surfaceRaised,
                title = { Text("Create new project", color = palette.textStrong) },
                text = {
                    OutlinedTextField(
                        value = newProjectName,
                        onValueChange = { newProjectName = it },
                        label = { Text("Project name") },
                        singleLine = true,
                        modifier = Modifier.fillMaxWidth()
                    )
                },
                confirmButton = {
                    Button(
                        enabled = newProjectName.isNotBlank(),
                        onClick = {
                            viewModel.createProject(newProjectName)
                            showCreateProjectDialog = false
                        }
                    ) { Text("Create") }
                },
                dismissButton = {
                    TextButton(onClick = { showCreateProjectDialog = false }) { Text("Cancel") }
                }
            )
        }
    }
}
