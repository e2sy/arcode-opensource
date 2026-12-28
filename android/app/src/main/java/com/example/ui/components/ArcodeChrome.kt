package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.ChatBubbleOutline
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.Delete
import androidx.compose.material.icons.outlined.DriveFileRenameOutline
import androidx.compose.material.icons.outlined.Folder
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.PushPin
import androidx.compose.material.icons.outlined.Search
import androidx.compose.material.icons.outlined.Security
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Terminal
import androidx.compose.material.icons.rounded.AccountTree
import androidx.compose.material.icons.rounded.PushPin
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.R
import com.example.data.db.SessionEntity
import com.example.data.db.WorkspaceEntity
import com.example.engine.OpenCodeHealth
import com.example.ui.ArcodeDestination
import com.example.ui.PendingPermissionRequest
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.LocalArcodePalette

@Composable
fun ArcodeLogoBadge(sizeDp: Int = 28, modifier: Modifier = Modifier) {
    Image(
        painter = painterResource(id = R.drawable.arcode_logo_mark),
        contentDescription = stringResource(R.string.arcode_logo_desc),
        modifier = modifier
            .size(sizeDp.dp)
            .clip(RoundedCornerShape(6.dp))
    )
}

@Composable
fun ArcodeSidebarContent(
    workspaces: List<WorkspaceEntity>,
    activeWorkspace: WorkspaceEntity?,
    sessions: List<SessionEntity>,
    activeSessionId: String?,
    destination: ArcodeDestination,
    engineMode: String,
    hasActiveKey: Boolean,
    openCodeHealth: OpenCodeHealth?,
    onSelectDestination: (ArcodeDestination) -> Unit,
    onNewSession: () -> Unit,
    onSelectSession: (SessionEntity) -> Unit,
    onRenameSession: (String, String) -> Unit,
    onTogglePin: (SessionEntity) -> Unit,
    onDeleteSession: (String) -> Unit,
    onSelectWorkspace: (WorkspaceEntity) -> Unit,
    onCreateProject: () -> Unit,
    onOpenFolder: () -> Unit,
    onCloseDrawer: (() -> Unit)? = null
) {
    val palette = LocalArcodePalette.current
    var search by remember { mutableStateOf("") }
    var wsMenuOpen by remember { mutableStateOf(false) }
    var renameTarget by remember { mutableStateOf<SessionEntity?>(null) }
    var renameText by remember { mutableStateOf("") }
    var deleteTarget by remember { mutableStateOf<SessionEntity?>(null) }

    val filteredSessions = remember(sessions, search) {
        if (search.isBlank()) sessions
        else sessions.filter { it.title.contains(search, ignoreCase = true) }
    }

    Column(
        modifier = Modifier
            .fillMaxHeight()
            .width(276.dp)
            .background(palette.backgroundStrong)
            .border(width = 1.dp, color = palette.borderWeak)
            .padding(top = 12.dp, bottom = 8.dp)
    ) {
        // Brand header matching original Arcode desktop shell
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            ArcodeLogoBadge(sizeDp = 26)
            Spacer(Modifier.width(10.dp))
            Text(
                text = "arcode",
                style = MaterialTheme.typography.titleLarge,
                color = palette.textStrong,
                fontWeight = FontWeight.SemiBold,
                letterSpacing = (-0.4).sp
            )
            Spacer(Modifier.weight(1f))
            val statusColor = when {
                engineMode == "opencode_server" && openCodeHealth?.connected == true -> palette.success
                engineMode == "direct" && hasActiveKey -> palette.success
                else -> palette.warning
            }
            val statusLabel = when {
                engineMode == "opencode_server" && openCodeHealth?.connected == true -> "Live"
                engineMode == "opencode_server" -> "Offline"
                hasActiveKey -> "Ready"
                else -> "Setup"
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                modifier = Modifier
                    .clip(RoundedCornerShape(4.dp))
                    .background(palette.surfaceBase)
                    .border(1.dp, palette.borderWeak, RoundedCornerShape(4.dp))
                    .clickable {
                        onSelectDestination(ArcodeDestination.SETTINGS)
                        onCloseDrawer?.invoke()
                    }
                    .padding(horizontal = 8.dp, vertical = 4.dp)
            ) {
                Box(
                    Modifier
                        .size(7.dp)
                        .clip(CircleShape)
                        .background(statusColor)
                )
                Spacer(Modifier.width(5.dp))
                Text(statusLabel, fontSize = 11.sp, color = palette.textWeak)
            }
        }

        Spacer(Modifier.height(8.dp))

        // Workspace selector
        Box(modifier = Modifier.padding(horizontal = 12.dp)) {
            Surface(
                shape = RoundedCornerShape(6.dp),
                color = palette.surfaceBase,
                border = BorderStroke(1.dp, palette.borderWeak),
                modifier = Modifier
                    .fillMaxWidth()
                    .minimumInteractiveComponentSize()
                    .clickable { wsMenuOpen = true }
                    .testTag("workspace_selector")
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 10.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(
                        imageVector = Icons.Outlined.FolderOpen,
                        contentDescription = "Workspace",
                        tint = palette.primary,
                        modifier = Modifier.size(18.dp)
                    )
                    Spacer(Modifier.width(8.dp))
                    Column(Modifier.weight(1f)) {
                        Text(
                            text = activeWorkspace?.name ?: "No project",
                            style = MaterialTheme.typography.titleSmall,
                            color = palette.textStrong,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Text(
                            text = if (activeWorkspace != null) "Active workspace" else "Open or create",
                            fontSize = 11.sp,
                            color = palette.textWeak
                        )
                    }
                }
            }
            DropdownMenu(
                expanded = wsMenuOpen,
                onDismissRequest = { wsMenuOpen = false },
                containerColor = palette.surfaceRaised
            ) {
                workspaces.forEach { ws ->
                    DropdownMenuItem(
                        text = {
                            Text(
                                ws.name,
                                color = if (ws.id == activeWorkspace?.id) palette.primary else palette.textStrong
                            )
                        },
                        leadingIcon = { Icon(Icons.Outlined.Folder, null, tint = palette.textWeak) },
                        onClick = {
                            wsMenuOpen = false
                            onSelectWorkspace(ws)
                            onCloseDrawer?.invoke()
                        }
                    )
                }
                HorizontalDivider(color = palette.borderWeak)
                DropdownMenuItem(
                    text = { Text("New project", color = palette.textStrong) },
                    leadingIcon = { Icon(Icons.Outlined.Add, null, tint = palette.primary) },
                    onClick = {
                        wsMenuOpen = false
                        onCreateProject()
                    }
                )
                DropdownMenuItem(
                    text = { Text("Open device folder (SAF)", color = palette.textStrong) },
                    leadingIcon = { Icon(Icons.Outlined.FolderOpen, null, tint = palette.interactive) },
                    onClick = {
                        wsMenuOpen = false
                        onOpenFolder()
                    }
                )
            }
        }

        Spacer(Modifier.height(10.dp))

        // Primary New Session button
        Surface(
            shape = RoundedCornerShape(6.dp),
            color = palette.primary.copy(alpha = 0.14f),
            border = BorderStroke(1.dp, palette.primary.copy(alpha = 0.35f)),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp)
                .minimumInteractiveComponentSize()
                .clickable {
                    onNewSession()
                    onCloseDrawer?.invoke()
                }
                .testTag("sidebar_new_session_button")
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center
            ) {
                Icon(Icons.Outlined.Add, null, tint = palette.primary, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text("New session", color = palette.primary, style = MaterialTheme.typography.labelLarge)
            }
        }

        Spacer(Modifier.height(10.dp))

        // Navigation links matching Arcode panes
        SidebarNavItem("Chat", Icons.Outlined.ChatBubbleOutline, destination == ArcodeDestination.CHAT) {
            onSelectDestination(ArcodeDestination.CHAT); onCloseDrawer?.invoke()
        }
        SidebarNavItem("Files", Icons.Outlined.Folder, destination == ArcodeDestination.FILES) {
            onSelectDestination(ArcodeDestination.FILES); onCloseDrawer?.invoke()
        }
        SidebarNavItem("Editor", Icons.Outlined.Code, destination == ArcodeDestination.EDITOR) {
            onSelectDestination(ArcodeDestination.EDITOR); onCloseDrawer?.invoke()
        }
        SidebarNavItem("Terminal", Icons.Outlined.Terminal, destination == ArcodeDestination.TERMINAL) {
            onSelectDestination(ArcodeDestination.TERMINAL); onCloseDrawer?.invoke()
        }
        SidebarNavItem("Git", Icons.Rounded.AccountTree, destination == ArcodeDestination.GIT) {
            onSelectDestination(ArcodeDestination.GIT); onCloseDrawer?.invoke()
        }

        HorizontalDivider(
            modifier = Modifier.padding(vertical = 8.dp, horizontal = 12.dp),
            color = palette.borderWeak
        )

        // Session search
        OutlinedTextField(
            value = search,
            onValueChange = { search = it },
            placeholder = { Text("Search sessions...", fontSize = 12.sp, color = palette.textWeak) },
            leadingIcon = { Icon(Icons.Outlined.Search, null, tint = palette.textWeak, modifier = Modifier.size(16.dp)) },
            singleLine = true,
            colors = OutlinedTextFieldDefaults.colors(
                focusedContainerColor = palette.surfaceInset,
                unfocusedContainerColor = palette.surfaceInset,
                focusedBorderColor = palette.primary,
                unfocusedBorderColor = palette.borderWeak,
                focusedTextColor = palette.textStrong,
                unfocusedTextColor = palette.textStrong
            ),
            textStyle = MaterialTheme.typography.bodySmall,
            shape = RoundedCornerShape(6.dp),
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 12.dp)
        )

        Spacer(Modifier.height(6.dp))

        Text(
            text = "SESSIONS (${filteredSessions.size})",
            fontSize = 10.sp,
            fontFamily = ArcodeMonoFamily,
            color = palette.textWeaker,
            modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp)
        )

        LazyColumn(modifier = Modifier.weight(1f)) {
            if (filteredSessions.isEmpty()) {
                item {
                    Text(
                        text = "No sessions yet. Start a prompt to create one.",
                        style = MaterialTheme.typography.bodySmall,
                        color = palette.textWeak,
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 12.dp)
                    )
                }
            }
            items(filteredSessions, key = { it.id }) { session ->
                val selected = session.id == activeSessionId && destination == ArcodeDestination.CHAT
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 8.dp, vertical = 2.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(if (selected) palette.surfaceHover else palette.backgroundStrong)
                        .border(
                            width = if (selected) 1.dp else 0.dp,
                            color = if (selected) palette.borderBase else palette.backgroundStrong,
                            shape = RoundedCornerShape(6.dp)
                        )
                        .minimumInteractiveComponentSize()
                        .clickable {
                            onSelectSession(session)
                            onCloseDrawer?.invoke()
                        }
                        .padding(start = 10.dp, end = 2.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    if (session.isPinned) {
                        Icon(
                            Icons.Rounded.PushPin,
                            contentDescription = "Pinned",
                            tint = palette.primary,
                            modifier = Modifier.size(13.dp)
                        )
                        Spacer(Modifier.width(6.dp))
                    }
                    Text(
                        text = session.title,
                        style = MaterialTheme.typography.bodySmall,
                        color = if (selected) palette.textStrong else palette.textBase,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    IconButton(onClick = { onTogglePin(session) }) {
                        Icon(
                            Icons.Outlined.PushPin,
                            contentDescription = "Pin session",
                            tint = if (session.isPinned) palette.primary else palette.textWeaker,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                    IconButton(onClick = {
                        renameTarget = session
                        renameText = session.title
                    }) {
                        Icon(
                            Icons.Outlined.DriveFileRenameOutline,
                            contentDescription = "Rename session",
                            tint = palette.textWeaker,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                    IconButton(onClick = { deleteTarget = session }) {
                        Icon(
                            Icons.Outlined.Delete,
                            contentDescription = "Delete session",
                            tint = palette.textWeaker,
                            modifier = Modifier.size(16.dp)
                        )
                    }
                }
            }
        }

        HorizontalDivider(color = palette.borderWeak, modifier = Modifier.padding(horizontal = 12.dp))
        SidebarNavItem("Settings", Icons.Outlined.Settings, destination == ArcodeDestination.SETTINGS) {
            onSelectDestination(ArcodeDestination.SETTINGS); onCloseDrawer?.invoke()
        }
    }

    renameTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { renameTarget = null },
            containerColor = palette.surfaceRaised,
            title = { Text("Rename session", color = palette.textStrong) },
            text = {
                OutlinedTextField(
                    value = renameText,
                    onValueChange = { renameText = it },
                    singleLine = true,
                    label = { Text("Title") }
                )
            },
            confirmButton = {
                Button(onClick = {
                    onRenameSession(target.id, renameText)
                    renameTarget = null
                }) { Text("Save") }
            },
            dismissButton = {
                TextButton(onClick = { renameTarget = null }) { Text("Cancel") }
            }
        )
    }

    deleteTarget?.let { target ->
        AlertDialog(
            onDismissRequest = { deleteTarget = null },
            containerColor = palette.surfaceRaised,
            title = { Text("Delete session?", color = palette.textStrong) },
            text = {
                Text(
                    "Remove '${target.title}' and all its local messages?",
                    color = palette.textBase
                )
            },
            confirmButton = {
                Button(
                    colors = ButtonDefaults.buttonColors(containerColor = palette.error),
                    onClick = {
                        onDeleteSession(target.id)
                        deleteTarget = null
                    }
                ) { Text("Delete") }
            },
            dismissButton = {
                TextButton(onClick = { deleteTarget = null }) { Text("Cancel") }
            }
        )
    }
}

@Composable
private fun SidebarNavItem(
    label: String,
    icon: ImageVector,
    selected: Boolean,
    onClick: () -> Unit
) {
    val palette = LocalArcodePalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 8.dp, vertical = 1.dp)
            .clip(RoundedCornerShape(6.dp))
            .background(if (selected) palette.surfaceHover else palette.backgroundStrong)
            .minimumInteractiveComponentSize()
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Icon(
            imageVector = icon,
            contentDescription = label,
            tint = if (selected) palette.primary else palette.textWeak,
            modifier = Modifier.size(18.dp)
        )
        Spacer(Modifier.width(10.dp))
        Text(
            text = label,
            style = MaterialTheme.typography.titleSmall,
            color = if (selected) palette.textStrong else palette.textBase
        )
    }
}

@Composable
fun PermissionApprovalDialog(
    req: PendingPermissionRequest,
    onResolve: (allow: Boolean, alwaysAllow: Boolean) -> Unit
) {
    val palette = LocalArcodePalette.current
    AlertDialog(
        onDismissRequest = { onResolve(false, false) },
        containerColor = palette.surfaceRaised,
        icon = { Icon(Icons.Outlined.Security, null, tint = palette.warning) },
        title = {
            Text(
                "Approve tool: ${req.call.toolName}",
                color = palette.textStrong,
                style = MaterialTheme.typography.titleLarge
            )
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    "Target: ${req.targetPath}",
                    fontFamily = ArcodeMonoFamily,
                    fontSize = 12.sp,
                    color = palette.primary
                )
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = palette.surfaceInset,
                    border = BorderStroke(1.dp, palette.borderWeak)
                ) {
                    Text(
                        text = req.previewText,
                        fontFamily = ArcodeMonoFamily,
                        fontSize = 11.sp,
                        color = palette.textBase,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(10.dp)
                    )
                }
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                OutlinedButton(onClick = { onResolve(true, true) }) {
                    Text("Always")
                }
                Button(onClick = { onResolve(true, false) }) {
                    Text("Allow")
                }
            }
        },
        dismissButton = {
            TextButton(onClick = { onResolve(false, false) }) {
                Text("Deny", color = palette.error)
            }
        }
    )
}
