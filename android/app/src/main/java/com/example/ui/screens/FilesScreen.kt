package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Archive
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.ContentCut
import androidx.compose.material.icons.outlined.ContentPaste
import androidx.compose.material.icons.outlined.CreateNewFolder
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.Description
import androidx.compose.material.icons.outlined.DriveFileRenameOutline
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.MoreVert
import androidx.compose.material.icons.outlined.Restore
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Unarchive
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.db.FileSnapshotEntity
import com.example.data.db.WorkspaceEntity
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.LocalArcodePalette
import com.example.workspace.SearchHit
import com.example.workspace.WorkspaceEntry

@Composable
fun FilesScreen(
    workspace: WorkspaceEntity?,
    entries: List<WorkspaceEntry>,
    expandedDirs: Set<String>,
    filter: String,
    searchHits: List<SearchHit>,
    clipboardEntry: Pair<WorkspaceEntry, Boolean>?,
    attachedPaths: List<String>,
    snapshots: List<FileSnapshotEntity>,
    onFilterChange: (String) -> Unit,
    onSearchProject: (String) -> Unit,
    onToggleDir: (String) -> Unit,
    onOpenFile: (String) -> Unit,
    onCreateFile: (String) -> Unit,
    onCreateFolder: (String) -> Unit,
    onRename: (WorkspaceEntry, String) -> Unit,
    onDelete: (WorkspaceEntry) -> Unit,
    onSetClipboard: (WorkspaceEntry, Boolean) -> Unit,
    onPaste: (String) -> Unit,
    onToggleAttachContext: (String) -> Unit,
    onImportZip: () -> Unit,
    onExportZip: () -> Unit,
    onOpenFolderSaf: () -> Unit,
    onCreateProject: (String) -> Unit,
    onRestoreSnapshot: (FileSnapshotEntity) -> Unit
) {
    val palette = LocalArcodePalette.current
    var contentSearchMode by remember { mutableStateOf(false) }
    var searchQuery by remember { mutableStateOf(filter) }
    var showCreateFile by remember { mutableStateOf(false) }
    var showCreateFolder by remember { mutableStateOf(false) }
    var showCreateProject by remember { mutableStateOf(false) }
    var showSnapshots by remember { mutableStateOf(false) }
    var newNameInput by remember { mutableStateOf("") }
    var renameTarget by remember { mutableStateOf<WorkspaceEntry?>(null) }
    var deleteTarget by remember { mutableStateOf<WorkspaceEntry?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.backgroundBase)
    ) {
        // Workspace toolbar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(palette.backgroundStrong)
                .padding(horizontal = 8.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = workspace?.name ?: "No workspace",
                style = MaterialTheme.typography.titleSmall,
                color = palette.textStrong,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f).padding(start = 6.dp)
            )
            IconButton(onClick = { newNameInput = ""; showCreateFile = true }, modifier = Modifier.testTag("new_file_button")) {
                Icon(Icons.Outlined.Add, "New file", tint = palette.primary, modifier = Modifier.size(20.dp))
            }
            IconButton(onClick = { newNameInput = ""; showCreateFolder = true }) {
                Icon(Icons.Outlined.CreateNewFolder, "New folder", tint = palette.textWeak, modifier = Modifier.size(20.dp))
            }
            if (clipboardEntry != null) {
                IconButton(onClick = { onPaste(".") }) {
                    Icon(Icons.Outlined.ContentPaste, "Paste to root", tint = palette.success, modifier = Modifier.size(20.dp))
                }
            }
            IconButton(onClick = { showSnapshots = true }) {
                Icon(Icons.Outlined.History, "Undo history", tint = palette.textWeak, modifier = Modifier.size(20.dp))
            }
            var moreOpen by remember { mutableStateOf(false) }
            Box {
                IconButton(onClick = { moreOpen = true }) {
                    Icon(Icons.Outlined.MoreVert, "More project actions", tint = palette.textWeak)
                }
                DropdownMenu(expanded = moreOpen, onDismissRequest = { moreOpen = false }, containerColor = palette.surfaceRaised) {
                    DropdownMenuItem(
                        text = { Text("New project") },
                        leadingIcon = { Icon(Icons.Outlined.CreateNewFolder, null) },
                        onClick = { moreOpen = false; newNameInput = ""; showCreateProject = true }
                    )
                    DropdownMenuItem(
                        text = { Text("Open device folder (SAF)") },
                        leadingIcon = { Icon(Icons.Outlined.FolderOpen, null) },
                        onClick = { moreOpen = false; onOpenFolderSaf() }
                    )
                    DropdownMenuItem(
                        text = { Text("Import ZIP archive") },
                        leadingIcon = { Icon(Icons.Outlined.Unarchive, null) },
                        onClick = { moreOpen = false; onImportZip() }
                    )
                    DropdownMenuItem(
                        text = { Text("Export project as ZIP") },
                        leadingIcon = { Icon(Icons.Outlined.Archive, null) },
                        onClick = { moreOpen = false; onExportZip() }
                    )
                }
            }
        }
        HorizontalDivider(color = palette.borderWeak)

        // Search bar (file name OR content search across project)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 10.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            OutlinedTextField(
                value = searchQuery,
                onValueChange = {
                    searchQuery = it
                    if (contentSearchMode) onSearchProject(it) else onFilterChange(it)
                },
                placeholder = {
                    Text(
                        if (contentSearchMode) "Search text in project..." else "Filter files...",
                        fontSize = 12.sp
                    )
                },
                leadingIcon = { Icon(Icons.Outlined.Search, null, modifier = Modifier.size(16.dp)) },
                singleLine = true,
                textStyle = MaterialTheme.typography.bodySmall,
                shape = RoundedCornerShape(6.dp),
                modifier = Modifier.weight(1f)
            )
            Surface(
                shape = RoundedCornerShape(6.dp),
                color = if (contentSearchMode) palette.primary.copy(alpha = 0.16f) else palette.surfaceBase,
                border = BorderStroke(1.dp, if (contentSearchMode) palette.primary else palette.borderWeak),
                modifier = Modifier
                    .minimumInteractiveComponentSize()
                    .clickable {
                        contentSearchMode = !contentSearchMode
                        if (contentSearchMode) onSearchProject(searchQuery) else onFilterChange(searchQuery)
                    }
            ) {
                Text(
                    text = if (contentSearchMode) "Text" else "Files",
                    fontSize = 11.5.sp,
                    color = if (contentSearchMode) palette.primary else palette.textWeak,
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 12.dp)
                )
            }
        }

        if (contentSearchMode) {
            LazyColumn(modifier = Modifier.fillMaxSize()) {
                if (searchHits.isEmpty()) {
                    item {
                        Text(
                            text = if (searchQuery.isBlank()) "Enter text to search across all project files." else "No matches found.",
                            color = palette.textWeak,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(16.dp)
                        )
                    }
                }
                items(searchHits) { hit ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable { onOpenFile(hit.relativePath) }
                            .padding(horizontal = 14.dp, vertical = 8.dp)
                    ) {
                        Text(
                            "${hit.relativePath}:${hit.lineNumber}",
                            fontFamily = ArcodeMonoFamily,
                            fontSize = 11.5.sp,
                            color = palette.primary
                        )
                        Text(
                            hit.preview,
                            fontFamily = ArcodeMonoFamily,
                            fontSize = 11.sp,
                            color = palette.textBase,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                    HorizontalDivider(color = palette.borderWeak.copy(alpha = 0.5f))
                }
            }
        } else {
            LazyColumn(modifier = Modifier.fillMaxSize()) {
                if (entries.isEmpty()) {
                    item {
                        Text(
                            "No files found. Tap + to create a file or import a ZIP/folder.",
                            color = palette.textWeak,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(16.dp)
                        )
                    }
                }
                items(entries, key = { it.absolutePath }) { entry ->
                    var menuOpen by remember { mutableStateOf(false) }
                    val isAttached = entry.relativePath in attachedPaths
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .minimumInteractiveComponentSize()
                            .clickable {
                                if (entry.isDirectory) onToggleDir(entry.relativePath)
                                else onOpenFile(entry.relativePath)
                            }
                            .padding(start = (12 + entry.depth * 18).dp, end = 4.dp),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Icon(
                            imageVector = when {
                                entry.isDirectory && entry.relativePath in expandedDirs -> Icons.Outlined.FolderOpen
                                entry.isDirectory -> Icons.Outlined.Folder
                                else -> Icons.Outlined.Description
                            },
                            contentDescription = if (entry.isDirectory) "Folder" else "File",
                            tint = if (entry.isDirectory) palette.primary else palette.textWeak,
                            modifier = Modifier.size(18.dp)
                        )
                        Spacer(Modifier.width(8.dp))
                        Text(
                            text = entry.name,
                            fontFamily = ArcodeMonoFamily,
                            fontSize = 12.5.sp,
                            color = if (entry.isDirectory) palette.textStrong else palette.textBase,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f)
                        )
                        if (!entry.isDirectory) {
                            IconButton(onClick = { onToggleAttachContext(entry.relativePath) }) {
                                Icon(
                                    Icons.Outlined.AttachFile,
                                    contentDescription = "Attach file to chat context",
                                    tint = if (isAttached) palette.interactive else palette.textWeaker,
                                    modifier = Modifier.size(16.dp)
                                )
                            }
                        }
                        Box {
                            IconButton(onClick = { menuOpen = true }) {
                                Icon(Icons.Outlined.MoreVert, "File options", tint = palette.textWeaker, modifier = Modifier.size(18.dp))
                            }
                            DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }, containerColor = palette.surfaceRaised) {
                                DropdownMenuItem(
                                    text = { Text("Rename") },
                                    leadingIcon = { Icon(Icons.Outlined.DriveFileRenameOutline, null) },
                                    onClick = { menuOpen = false; newNameInput = entry.name; renameTarget = entry }
                                )
                                DropdownMenuItem(
                                    text = { Text("Copy") },
                                    leadingIcon = { Icon(Icons.Outlined.ContentCopy, null) },
                                    onClick = { menuOpen = false; onSetClipboard(entry, false) }
                                )
                                DropdownMenuItem(
                                    text = { Text("Move (Cut)") },
                                    leadingIcon = { Icon(Icons.Outlined.ContentCut, null) },
                                    onClick = { menuOpen = false; onSetClipboard(entry, true) }
                                )
                                if (entry.isDirectory && clipboardEntry != null) {
                                    DropdownMenuItem(
                                        text = { Text("Paste here") },
                                        leadingIcon = { Icon(Icons.Outlined.ContentPaste, null) },
                                        onClick = { menuOpen = false; onPaste(entry.relativePath) }
                                    )
                                }
                                HorizontalDivider(color = palette.borderWeak)
                                DropdownMenuItem(
                                    text = { Text("Delete", color = palette.error) },
                                    leadingIcon = { Icon(Icons.Outlined.Delete, null, tint = palette.error) },
                                    onClick = { menuOpen = false; deleteTarget = entry }
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (showCreateFile) {
        InputPromptDialog(
            title = "New file",
            label = "Relative path (e.g. src/app.kt)",
            value = newNameInput,
            onValueChange = { newNameInput = it },
            onDismiss = { showCreateFile = false },
            onConfirm = { onCreateFile(newNameInput); showCreateFile = false }
        )
    }
    if (showCreateFolder) {
        InputPromptDialog(
            title = "New folder",
            label = "Folder path",
            value = newNameInput,
            onValueChange = { newNameInput = it },
            onDismiss = { showCreateFolder = false },
            onConfirm = { onCreateFolder(newNameInput); showCreateFolder = false }
        )
    }
    if (showCreateProject) {
        InputPromptDialog(
            title = "New project",
            label = "Project name",
            value = newNameInput,
            onValueChange = { newNameInput = it },
            onDismiss = { showCreateProject = false },
            onConfirm = { onCreateProject(newNameInput); showCreateProject = false }
        )
    }
    renameTarget?.let { target ->
        InputPromptDialog(
            title = "Rename ${target.name}",
            label = "New name",
            value = newNameInput,
            onValueChange = { newNameInput = it },
            onDismiss = { renameTarget = null },
            onConfirm = { onRename(target, newNameInput); renameTarget = null }
        )
    }
    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            containerColor = palette.surfaceRaised,
            title = { Text("Delete ${target.name}?", color = palette.textStrong) },
            text = { Text("This permanently deletes '${target.relativePath}' from the workspace.", color = palette.textBase) },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = palette.error),
                    onClick = { onDelete(target); deleteTarget = null }
                ) { Text("Delete") }
            },
            dismissButton = { TextButton(onClick = { deleteTarget = null }) { Text("Cancel") } }
        )
    }
    if (showSnapshots) {
        AlertDialog(
            onDismissRequest = { showSnapshots = false },
            containerColor = palette.surfaceRaised,
            title = { Text("File Restore History", color = palette.textStrong) },
            text = {
                if (snapshots.isEmpty()) {
                    Text("No AI or diff snapshots recorded yet.", color = palette.textWeak)
                } else {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        snapshots.take(8).forEach { snap ->
                            Surface(
                                shape = RoundedCornerShape(6.dp),
                                color = palette.surfaceBase,
                                border = BorderStroke(1.dp, palette.borderWeak),
                                modifier = Modifier.fillMaxWidth()
                            ) {
                                Row(
                                    modifier = Modifier.padding(10.dp),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Column(Modifier.weight(1f)) {
                                        Text(snap.relativePath, fontFamily = ArcodeMonoFamily, fontSize = 11.5.sp, color = palette.textStrong)
                                        Text(snap.summary, fontSize = 11.sp, color = palette.textWeak)
                                    }
                                    IconButton(onClick = { onRestoreSnapshot(snap); showSnapshots = false }) {
                                        Icon(Icons.Outlined.Restore, "Restore snapshot", tint = palette.primary)
                                    }
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = { TextButton(onClick = { showSnapshots = false }) { Text("Close") } }
        )
    }
}

@Composable
private fun InputPromptDialog(
    title: String,
    label: String,
    value: String,
    onValueChange: (String) -> Unit,
    onDismiss: () -> Unit,
    onConfirm: () -> Unit
) {
    val palette = LocalArcodePalette.current
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = palette.surfaceRaised,
        title = { Text(title, color = palette.textStrong) },
        text = {
            OutlinedTextField(
                value = value,
                onValueChange = onValueChange,
                label = { Text(label) },
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
        },
        confirmButton = { Button(onClick = onConfirm, enabled = value.isNotBlank()) { Text("Confirm") } },
        dismissButton = { TextButton(onClick = onDismiss) { Text("Cancel") } }
    )
}
