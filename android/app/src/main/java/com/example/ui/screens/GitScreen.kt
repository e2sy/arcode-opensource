package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.CloudDownload
import androidx.compose.material.icons.outlined.CloudUpload
import androidx.compose.material.icons.outlined.CompareArrows
import androidx.compose.material.icons.outlined.History
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Remove
import androidx.compose.material.icons.outlined.Restore
import androidx.compose.material.icons.rounded.AccountTree
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.example.ui.DiffModalState
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.LocalArcodePalette
import com.example.workspace.DiffEngine
import com.example.workspace.DiffLineKind
import com.example.workspace.GitRepoSnapshot
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

@Composable
fun GitScreen(
    snapshot: GitRepoSnapshot,
    busy: Boolean,
    onRefresh: () -> Unit,
    onInit: () -> Unit,
    onClone: (url: String, folderName: String) -> Unit,
    onStage: (String) -> Unit,
    onStageAll: () -> Unit,
    onUnstage: (String) -> Unit,
    onCommit: (message: String, authorName: String, authorEmail: String) -> Unit,
    onPull: () -> Unit,
    onPush: () -> Unit,
    onCreateBranch: (String) -> Unit,
    onSwitchBranch: (String) -> Unit,
    onOpenDiff: (String, Boolean) -> Unit,
    onRestoreFile: (String) -> Unit
) {
    val palette = LocalArcodePalette.current
    var commitMessage by remember { mutableStateOf("") }
    var authorName by remember { mutableStateOf("Arcode User") }
    var authorEmail by remember { mutableStateOf("user@arcode.local") }
    var showClone by remember { mutableStateOf(false) }
    var cloneUrl by remember { mutableStateOf("") }
    var cloneFolder by remember { mutableStateOf("") }
    var showNewBranch by remember { mutableStateOf(false) }
    var branchName by remember { mutableStateOf("") }
    var branchMenuOpen by remember { mutableStateOf(false) }
    var restoreConfirmPath by remember { mutableStateOf<String?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.backgroundBase)
    ) {
        if (busy) {
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth().height(2.dp),
                color = palette.primary
            )
        }

        if (!snapshot.isRepo) {
            Column(
                modifier = Modifier.fillMaxSize().padding(24.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                Icon(Icons.Rounded.AccountTree, null, tint = palette.primary, modifier = Modifier.size(48.dp))
                Spacer(Modifier.height(12.dp))
                Text("No Git repository detected", style = MaterialTheme.typography.titleLarge, color = palette.textStrong)
                Spacer(Modifier.height(6.dp))
                Text(
                    snapshot.error.ifBlank { "Initialize Git in the active workspace or clone a repository via HTTPS (optional GitHub PAT stored in Android Keystore)." },
                    style = MaterialTheme.typography.bodySmall,
                    color = palette.textWeak
                )
                Spacer(Modifier.height(18.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    Button(onClick = onInit, modifier = Modifier.testTag("git_init_button")) {
                        Text("Initialize Git")
                    }
                    OutlinedButton(onClick = { showClone = true }, modifier = Modifier.testTag("git_clone_button")) {
                        Text("Clone repo")
                    }
                }
            }
        } else {
            // Branch & sync header
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.backgroundStrong)
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box {
                    OutlinedButton(onClick = { branchMenuOpen = true }) {
                        Icon(Icons.Rounded.AccountTree, null, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text(snapshot.branch.ifBlank { "HEAD" }, fontFamily = ArcodeMonoFamily, fontSize = 12.sp)
                    }
                    DropdownMenu(expanded = branchMenuOpen, onDismissRequest = { branchMenuOpen = false }, containerColor = palette.surfaceRaised) {
                        snapshot.branches.forEach { b ->
                            DropdownMenuItem(
                                text = { Text(b, fontFamily = ArcodeMonoFamily, color = if (b == snapshot.branch) palette.primary else palette.textStrong) },
                                onClick = { branchMenuOpen = false; onSwitchBranch(b) }
                            )
                        }
                        HorizontalDivider(color = palette.borderWeak)
                        DropdownMenuItem(
                            text = { Text("New branch...", color = palette.interactive) },
                            leadingIcon = { Icon(Icons.Outlined.Add, null, tint = palette.interactive) },
                            onClick = { branchMenuOpen = false; branchName = ""; showNewBranch = true }
                        )
                    }
                }
                Spacer(Modifier.weight(1f))
                IconButton(onClick = { showClone = true }) {
                    Icon(Icons.Outlined.Add, "Clone repository", tint = palette.textWeak)
                }
                IconButton(onClick = onPull) {
                    Icon(Icons.Outlined.CloudDownload, "Pull", tint = palette.interactive)
                }
                IconButton(onClick = onPush) {
                    Icon(Icons.Outlined.CloudUpload, "Push", tint = palette.primary)
                }
                IconButton(onClick = onRefresh) {
                    Icon(Icons.Outlined.Refresh, "Refresh Git status", tint = palette.textWeak)
                }
            }
            HorizontalDivider(color = palette.borderWeak)

            LazyColumn(
                modifier = Modifier.fillMaxSize().padding(horizontal = 12.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)
            ) {
                item {
                    Spacer(Modifier.height(4.dp))
                    OutlinedTextField(
                        value = commitMessage,
                        onValueChange = { commitMessage = it },
                        label = { Text("Commit message") },
                        singleLine = false,
                        maxLines = 3,
                        modifier = Modifier.fillMaxWidth().testTag("git_commit_message_input")
                    )
                    Spacer(Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        OutlinedButton(onClick = onStageAll) { Text("Stage all") }
                        Button(
                            onClick = {
                                onCommit(commitMessage, authorName, authorEmail)
                                commitMessage = ""
                            },
                            enabled = commitMessage.isNotBlank(),
                            modifier = Modifier.testTag("git_commit_button")
                        ) { Text("Commit") }
                    }
                }

                item {
                    Text(
                        "CHANGES (${snapshot.files.size})",
                        fontFamily = ArcodeMonoFamily,
                        fontSize = 11.sp,
                        color = palette.textWeaker,
                        modifier = Modifier.padding(top = 8.dp)
                    )
                }

                if (snapshot.files.isEmpty()) {
                    item {
                        Text("Working tree clean.", color = palette.success, style = MaterialTheme.typography.bodySmall)
                    }
                } else {
                    items(snapshot.files, key = { "${it.isStaged}:${it.path}" }) { item ->
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = palette.surfaceBase,
                            border = BorderStroke(1.dp, palette.borderWeak),
                            modifier = Modifier.fillMaxWidth()
                        ) {
                            Row(
                                modifier = Modifier.padding(start = 10.dp, end = 2.dp, top = 4.dp, bottom = 4.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = item.status.first().uppercase(),
                                    fontFamily = ArcodeMonoFamily,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 11.sp,
                                    color = when (item.status) {
                                        "added", "untracked" -> palette.diffAdd
                                        "deleted" -> palette.diffDelete
                                        else -> palette.warning
                                    }
                                )
                                Spacer(Modifier.width(8.dp))
                                Text(
                                    item.path,
                                    fontFamily = ArcodeMonoFamily,
                                    fontSize = 12.sp,
                                    color = palette.textStrong,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f).clickable { onOpenDiff(item.path, false) }
                                )
                                IconButton(onClick = { onOpenDiff(item.path, false) }) {
                                    Icon(Icons.Outlined.CompareArrows, "View diff", tint = palette.interactive, modifier = Modifier.size(18.dp))
                                }
                                IconButton(onClick = { restoreConfirmPath = item.path }) {
                                    Icon(Icons.Outlined.Restore, "Restore file", tint = palette.error, modifier = Modifier.size(18.dp))
                                }
                                IconButton(onClick = { if (item.isStaged) onUnstage(item.path) else onStage(item.path) }) {
                                    Icon(
                                        if (item.isStaged) Icons.Outlined.Remove else Icons.Outlined.Add,
                                        if (item.isStaged) "Unstage" else "Stage",
                                        tint = if (item.isStaged) palette.warning else palette.success,
                                        modifier = Modifier.size(18.dp)
                                    )
                                }
                            }
                        }
                    }
                }

                item {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(top = 12.dp)) {
                        Icon(Icons.Outlined.History, null, tint = palette.textWeak, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("COMMIT HISTORY (${snapshot.commits.size})", fontFamily = ArcodeMonoFamily, fontSize = 11.sp, color = palette.textWeaker)
                    }
                }

                items(snapshot.commits, key = { it.hash }) { c ->
                    val dateStr = remember(c.timeMillis) {
                        SimpleDateFormat("MMM d, HH:mm", Locale.US).format(Date(c.timeMillis))
                    }
                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = palette.backgroundStrong,
                        border = BorderStroke(1.dp, palette.borderWeak),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column(Modifier.padding(10.dp)) {
                            Text(c.message, color = palette.textStrong, style = MaterialTheme.typography.titleSmall)
                            Spacer(Modifier.height(2.dp))
                            Text(
                                "${c.shortHash} • ${c.author} • $dateStr",
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 10.5.sp,
                                color = palette.textWeak
                            )
                        }
                    }
                }
                item { Spacer(Modifier.height(16.dp)) }
            }
        }
    }

    if (showClone) {
        AlertDialog(
            onDismissRequest = { showClone = false },
            containerColor = palette.surfaceRaised,
            title = { Text("Clone Git repository", color = palette.textStrong) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = cloneUrl, onValueChange = { cloneUrl = it }, label = { Text("HTTPS repository URL") }, singleLine = true)
                    OutlinedTextField(value = cloneFolder, onValueChange = { cloneFolder = it }, label = { Text("Folder name (optional)") }, singleLine = true)
                }
            },
            confirmButton = {
                Button(onClick = { onClone(cloneUrl, cloneFolder); showClone = false }, enabled = cloneUrl.isNotBlank()) {
                    Text("Clone")
                }
            },
            dismissButton = { TextButton(onClick = { showClone = false }) { Text("Cancel") } }
        )
    }

    if (showNewBranch) {
        AlertDialog(
            onDismissRequest = { showNewBranch = false },
            containerColor = palette.surfaceRaised,
            title = { Text("Create branch", color = palette.textStrong) },
            text = { OutlinedTextField(value = branchName, onValueChange = { branchName = it }, label = { Text("Branch name") }, singleLine = true) },
            confirmButton = {
                Button(onClick = { onCreateBranch(branchName); showNewBranch = false }, enabled = branchName.isNotBlank()) {
                    Text("Create")
                }
            },
            dismissButton = { TextButton(onClick = { showNewBranch = false }) { Text("Cancel") } }
        )
    }

    restoreConfirmPath?.let { path ->
        AlertDialog(
            onDismissRequest = { restoreConfirmPath = null },
            containerColor = palette.surfaceRaised,
            title = { Text("Discard changes?", color = palette.textStrong) },
            text = { Text("Restore '$path' to the last commit? Local uncommitted edits will be lost.", color = palette.textBase) },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = palette.error),
                    onClick = { onRestoreFile(path); restoreConfirmPath = null }
                ) { Text("Restore") }
            },
            dismissButton = { TextButton(onClick = { restoreConfirmPath = null }) { Text("Cancel") } }
        )
    }
}

@Composable
fun DiffViewerModal(
    state: DiffModalState,
    onToggleMode: () -> Unit,
    onAcceptApply: (() -> Unit)?,
    onDismiss: () -> Unit
) {
    val palette = LocalArcodePalette.current
    val lines = remember(state.oldText, state.newText) { DiffEngine.compute(state.oldText, state.newText) }

    Dialog(onDismissRequest = onDismiss, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(
            color = palette.backgroundBase,
            modifier = Modifier.fillMaxSize()
        ) {
            Column(Modifier.fillMaxSize()) {
                Row(
                    modifier = Modifier.fillMaxWidth().background(palette.backgroundStrong).padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(state.title, style = MaterialTheme.typography.titleMedium, color = palette.textStrong, modifier = Modifier.weight(1f), maxLines = 1)
                    OutlinedButton(onClick = onToggleMode) {
                        Text(if (state.sideBySide) "Unified" else "Side-by-side", fontSize = 11.sp)
                    }
                    Spacer(Modifier.width(6.dp))
                    if (onAcceptApply != null && state.filePath.isNotBlank()) {
                        Button(onClick = onAcceptApply) { Text("Apply") }
                        Spacer(Modifier.width(6.dp))
                    }
                    TextButton(onClick = onDismiss) { Text("Close") }
                }
                HorizontalDivider(color = palette.borderWeak)
                LazyColumn(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth()
                        .background(palette.surfaceInset)
                        .horizontalScroll(rememberScrollState())
                ) {
                    items(lines) { dl ->
                        val bg = when (dl.kind) {
                            DiffLineKind.ADDED -> palette.diffAddBg
                            DiffLineKind.REMOVED -> palette.diffDeleteBg
                            DiffLineKind.CONTEXT -> palette.surfaceInset
                        }
                        val prefix = when (dl.kind) {
                            DiffLineKind.ADDED -> "+"
                            DiffLineKind.REMOVED -> "-"
                            DiffLineKind.CONTEXT -> " "
                        }
                        val textColor = when (dl.kind) {
                            DiffLineKind.ADDED -> palette.diffAdd
                            DiffLineKind.REMOVED -> palette.diffDelete
                            DiffLineKind.CONTEXT -> palette.textBase
                        }
                        if (state.sideBySide) {
                            Row(Modifier.background(bg).padding(horizontal = 8.dp, vertical = 1.dp)) {
                                Text(
                                    text = "${dl.oldLineNo?.toString()?.padStart(3) ?: "   "} ${if (dl.kind != DiffLineKind.ADDED) dl.text else ""}",
                                    fontFamily = ArcodeMonoFamily,
                                    fontSize = 11.sp,
                                    color = if (dl.kind == DiffLineKind.REMOVED) palette.diffDelete else palette.textWeak,
                                    modifier = Modifier.width(260.dp)
                                )
                                Box(Modifier.width(1.dp).height(16.dp).background(palette.borderWeak))
                                Text(
                                    text = " ${dl.newLineNo?.toString()?.padStart(3) ?: "   "} ${if (dl.kind != DiffLineKind.REMOVED) dl.text else ""}",
                                    fontFamily = ArcodeMonoFamily,
                                    fontSize = 11.sp,
                                    color = if (dl.kind == DiffLineKind.ADDED) palette.diffAdd else palette.textStrong,
                                    modifier = Modifier.width(260.dp)
                                )
                            }
                        } else {
                            Row(Modifier.background(bg).padding(horizontal = 8.dp, vertical = 1.dp)) {
                                Text(
                                    text = "${dl.oldLineNo?.toString()?.padStart(3) ?: "   "} ${dl.newLineNo?.toString()?.padStart(3) ?: "   "} $prefix ${dl.text}",
                                    fontFamily = ArcodeMonoFamily,
                                    fontSize = 11.5.sp,
                                    color = textColor
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
