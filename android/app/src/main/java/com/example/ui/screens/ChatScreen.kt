package com.example.ui.screens

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.Send
import androidx.compose.material.icons.outlined.AttachFile
import androidx.compose.material.icons.outlined.AutoAwesome
import androidx.compose.material.icons.outlined.Build
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.ExpandLess
import androidx.compose.material.icons.outlined.ExpandMore
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Psychology
import androidx.compose.material.icons.outlined.Refresh
import androidx.compose.material.icons.outlined.Settings
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material.icons.outlined.WarningAmber
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.data.db.MessageEntity
import com.example.data.db.ProviderConfigEntity
import com.example.data.db.ToolCallEntity
import com.example.data.db.WorkspaceEntity
import com.example.data.prefs.ArcodeSettingsState
import com.example.data.repository.UsageSummary
import com.example.engine.ArcodeAgents
import com.example.engine.InstalledLocalModel
import com.example.engine.ToolCallParser
import com.example.ui.components.ArcodeLogoBadge
import com.example.ui.components.MarkdownView
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.LocalArcodePalette

@Composable
fun ChatScreen(
    settings: ArcodeSettingsState,
    workspace: WorkspaceEntity?,
    providers: List<ProviderConfigEntity>,
    messages: List<MessageEntity>,
    toolCalls: List<ToolCallEntity>,
    attachedContextPaths: List<String>,
    isGenerating: Boolean,
    hasActiveKey: Boolean,
    usageSummary: UsageSummary,
    nextResetCountdown: String,
    installedLocalModels: List<InstalledLocalModel>,
    cloudQuotaWarning: String?,
    onDismissCloudQuotaWarning: () -> Unit,
    onResetLocalUsage: () -> Unit,
    onToggleAutoResetLocal: (Boolean) -> Unit,
    onToggleAutoLocalFallback: (Boolean) -> Unit,
    onOpenLocalAiSetup: () -> Unit,
    onSend: (String) -> Unit,
    onStop: () -> Unit,
    onRetry: () -> Unit,
    onContinue: () -> Unit,
    onSwitchModel: (providerId: String, modelId: String) -> Unit,
    onSwitchAgent: (agentId: String) -> Unit,
    onOpenFilesToAttach: () -> Unit,
    onRemoveAttachment: (String) -> Unit,
    onOpenSettingsProviders: () -> Unit,
    onCopyCode: () -> Unit,
    onApplyCode: (String) -> Unit
) {
    val palette = LocalArcodePalette.current
    var composerText by remember { mutableStateOf("") }
    var modelMenuOpen by remember { mutableStateOf(false) }
    var modelSearch by remember { mutableStateOf("") }
    val listState = rememberLazyListState()

    LaunchedEffect(messages.size, messages.lastOrNull()?.content?.length) {
        if (messages.isNotEmpty()) {
            listState.animateScrollToItem(messages.lastIndex)
        }
    }

    val toolCallsByMessage = remember(toolCalls) { toolCalls.groupBy { it.messageId } }
    val activeProvider = remember(providers, settings.activeProviderId) {
        providers.firstOrNull { it.id == settings.activeProviderId }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.backgroundBase)
    ) {
        // Usage warning banner (local budget only, distinct from provider limits)
        AnimatedVisibility(visible = usageSummary.warn || usageSummary.exceeded) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(
                        if (usageSummary.exceeded) palette.error.copy(alpha = 0.16f)
                        else palette.warning.copy(alpha = 0.15f)
                    )
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    Icons.Outlined.WarningAmber,
                    null,
                    tint = if (usageSummary.exceeded) palette.error else palette.warning,
                    modifier = Modifier.size(16.dp)
                )
                Spacer(Modifier.width(8.dp))
                Text(
                    text = if (usageSummary.exceeded) {
                        "Local daily limit reached (${usageSummary.requestsToday} req / ${usageSummary.tokensToday} est. tok)."
                    } else {
                        "Local usage at ${(usageSummary.ratio * 100).toInt()}% of configured cap."
                    },
                    fontSize = 12.sp,
                    color = palette.textStrong,
                    modifier = Modifier.weight(1f)
                )
            }
        }

        // Cloud provider quota warning banner (independent from Arcode local counters)
        AnimatedVisibility(visible = !cloudQuotaWarning.isNullOrBlank()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.warning.copy(alpha = 0.14f))
                    .padding(horizontal = 12.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Outlined.WarningAmber, null, tint = palette.warning, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(8.dp))
                Text(
                    text = cloudQuotaWarning.orEmpty(),
                    fontSize = 11.5.sp,
                    color = palette.textStrong,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f)
                )
                TextButton(
                    onClick = onOpenLocalAiSetup,
                    modifier = Modifier.testTag("banner_local_ai_setup_button")
                ) {
                    Text("Local AI", fontSize = 11.sp, color = palette.primary)
                }
                IconButton(onClick = onDismissCloudQuotaWarning) {
                    Icon(Icons.Outlined.Close, "Dismiss cloud quota notice", tint = palette.textWeak, modifier = Modifier.size(16.dp))
                }
            }
        }

        // Conversation or Arcode Welcome Screen
        if (messages.isEmpty()) {
            ArcodeWelcomeView(
                workspace = workspace,
                hasActiveKey = hasActiveKey,
                engineMode = settings.engineMode,
                onQuickPrompt = { p -> composerText = p },
                onOpenProviders = onOpenSettingsProviders,
                onOpenFiles = onOpenFilesToAttach,
                modifier = Modifier.weight(1f)
            )
        } else {
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentPadding = PaddingValues(horizontal = 12.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                items(messages, key = { it.id }) { msg ->
                    MessageCard(
                        msg = msg,
                        toolCalls = toolCallsByMessage[msg.id].orEmpty(),
                        showThinking = settings.showThinkingBlocks,
                        onCopyCode = onCopyCode,
                        onApplyCode = onApplyCode,
                        onRetry = onRetry,
                        onContinue = onContinue,
                        onOpenLocalAiSetup = onOpenLocalAiSetup
                    )
                }
            }
        }

        if (isGenerating) {
            LinearProgressIndicator(
                modifier = Modifier.fillMaxWidth().height(2.dp),
                color = palette.primary,
                trackColor = palette.borderWeak
            )
        }

        // Local Usage Toolbar (modeled after Arcode bottom toolbar; local budget only)
        if (settings.showUsageToolbar) {
            LocalUsageToolbar(
                usageSummary = usageSummary,
                autoResetLocal = settings.usageAutoResetLocal,
                autoLocalFallback = settings.autoLocalFallback,
                hasLocalReady = installedLocalModels.isNotEmpty(),
                nextResetCountdown = nextResetCountdown,
                onResetLocal = onResetLocalUsage,
                onToggleAutoReset = onToggleAutoResetLocal,
                onToggleAutoFallback = onToggleAutoLocalFallback
            )
        }

        // Composer panel styled directly after Arcode desktop composer
        Surface(
            color = palette.backgroundStrong,
            border = BorderStroke(1.dp, palette.borderWeak),
            shape = RoundedCornerShape(topStart = 10.dp, topEnd = 10.dp),
            modifier = Modifier.fillMaxWidth()
        ) {
            Column(modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp)) {
                // Attached context chips
                if (attachedContextPaths.isNotEmpty()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState())
                            .padding(bottom = 6.dp),
                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                    ) {
                        attachedContextPaths.forEach { path ->
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(4.dp))
                                    .background(palette.surfaceRaised)
                                    .border(1.dp, palette.borderBase, RoundedCornerShape(4.dp))
                                    .padding(start = 8.dp, end = 2.dp, top = 2.dp, bottom = 2.dp)
                            ) {
                                Text(
                                    path.substringAfterLast('/'),
                                    fontFamily = ArcodeMonoFamily,
                                    fontSize = 11.sp,
                                    color = palette.interactive
                                )
                                Box(
                                    modifier = Modifier
                                        .minimumInteractiveComponentSize()
                                        .size(24.dp)
                                        .clickable { onRemoveAttachment(path) },
                                    contentAlignment = Alignment.Center
                                ) {
                                    Icon(Icons.Outlined.Close, "Remove context", tint = palette.textWeak, modifier = Modifier.size(13.dp))
                                }
                            }
                        }
                    }
                }

                // Agent selector pills
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .horizontalScroll(rememberScrollState())
                        .padding(bottom = 6.dp),
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    ArcodeAgents.all.forEach { agent ->
                        val selected = settings.activeAgentId == agent.id
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(4.dp))
                                .background(if (selected) palette.primary.copy(alpha = 0.16f) else palette.surfaceBase)
                                .border(
                                    1.dp,
                                    if (selected) palette.primary.copy(alpha = 0.5f) else palette.borderWeak,
                                    RoundedCornerShape(4.dp)
                                )
                                .clickable { onSwitchAgent(agent.id) }
                                .padding(horizontal = 10.dp, vertical = 5.dp)
                        ) {
                            Text(
                                text = agent.name,
                                fontSize = 11.5.sp,
                                color = if (selected) palette.primary else palette.textWeak,
                                fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal
                            )
                        }
                    }
                }

                // Prompt text field
                OutlinedTextField(
                    value = composerText,
                    onValueChange = { composerText = it },
                    placeholder = {
                        Text(
                            if (workspace != null) "Ask Arcode about ${workspace.name}..."
                            else "Ask Arcode anything...",
                            color = palette.textWeak,
                            fontSize = 13.5.sp
                        )
                    },
                    maxLines = 6,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = palette.surfaceInset,
                        unfocusedContainerColor = palette.surfaceInset,
                        focusedBorderColor = palette.borderStrong,
                        unfocusedBorderColor = palette.borderWeak,
                        focusedTextColor = palette.textStrong,
                        unfocusedTextColor = palette.textStrong
                    ),
                    shape = RoundedCornerShape(8.dp),
                    modifier = Modifier
                        .fillMaxWidth()
                        .testTag("chat_composer_input")
                )

                Spacer(Modifier.height(6.dp))

                // Bottom toolbar: Attach | Model Dropdown | Send/Stop
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    IconButton(
                        onClick = onOpenFilesToAttach,
                        modifier = Modifier.testTag("attach_context_button")
                    ) {
                        Icon(
                            Icons.Outlined.AttachFile,
                            contentDescription = "Attach file context",
                            tint = palette.textWeak,
                            modifier = Modifier.size(19.dp)
                        )
                    }

                    // Model selection dropdown
                    Box(modifier = Modifier.weight(1f)) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            modifier = Modifier
                                .clip(RoundedCornerShape(6.dp))
                                .background(palette.surfaceBase)
                                .border(1.dp, palette.borderWeak, RoundedCornerShape(6.dp))
                                .minimumInteractiveComponentSize()
                                .clickable { modelMenuOpen = true }
                                .padding(horizontal = 10.dp, vertical = 8.dp)
                                .testTag("model_selector_dropdown")
                        ) {
                            if (settings.activeProviderId == "local_litert") {
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(4.dp))
                                        .background(palette.success.copy(alpha = 0.16f))
                                        .padding(horizontal = 5.dp, vertical = 1.dp)
                                ) {
                                    Text("LOCAL", fontSize = 9.sp, fontFamily = ArcodeMonoFamily, color = palette.success)
                                }
                                Spacer(Modifier.width(5.dp))
                            }
                            Text(
                                text = settings.activeModelId.ifBlank { activeProvider?.defaultModel ?: "Select model" },
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 11.5.sp,
                                color = palette.textStrong,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.weight(1f, fill = false)
                            )
                            Spacer(Modifier.width(4.dp))
                            Icon(Icons.Outlined.ExpandMore, null, tint = palette.textWeak, modifier = Modifier.size(16.dp))
                        }

                        DropdownMenu(
                            expanded = modelMenuOpen,
                            onDismissRequest = { modelMenuOpen = false },
                            containerColor = palette.surfaceRaised,
                            modifier = Modifier.heightIn(max = 380.dp)
                        ) {
                            OutlinedTextField(
                                value = modelSearch,
                                onValueChange = { modelSearch = it },
                                placeholder = { Text("Search models (e.g. deepseek)...", fontSize = 12.sp) },
                                singleLine = true,
                                modifier = Modifier
                                    .padding(horizontal = 8.dp, vertical = 4.dp)
                                    .width(260.dp)
                                    .testTag("model_search_input")
                            )
                            providers.filter { it.enabled }.forEach { prov ->
                                val models = (prov.customModelsCsv.split(',') + prov.availableModelsCsv.split(','))
                                    .map { it.trim() }
                                    .filter { it.isNotEmpty() }
                                    .distinct()
                                    .filter { modelSearch.isBlank() || it.contains(modelSearch, ignoreCase = true) || prov.name.contains(modelSearch, ignoreCase = true) }
                                if (models.isNotEmpty()) {
                                    Text(
                                        "${prov.name.uppercase()} (${models.size})",
                                        fontSize = 10.sp,
                                        color = palette.textWeaker,
                                        fontFamily = ArcodeMonoFamily,
                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 4.dp)
                                    )
                                    models.forEach { m ->
                                        DropdownMenuItem(
                                            text = {
                                                Text(
                                                    m,
                                                    fontFamily = ArcodeMonoFamily,
                                                    fontSize = 12.sp,
                                                    color = if (prov.id == settings.activeProviderId && m == settings.activeModelId) {
                                                        palette.primary
                                                    } else palette.textStrong
                                                )
                                            },
                                            onClick = {
                                                modelMenuOpen = false
                                                onSwitchModel(prov.id, m)
                                            }
                                        )
                                    }
                                    HorizontalDivider(color = palette.borderWeak)
                                }
                            }
                            DropdownMenuItem(
                                text = { Text("Manage providers & keys...", color = palette.interactive) },
                                leadingIcon = { Icon(Icons.Outlined.Settings, null, tint = palette.interactive) },
                                onClick = {
                                    modelMenuOpen = false
                                    onOpenSettingsProviders()
                                }
                            )
                        }
                    }

                    Spacer(Modifier.width(6.dp))

                    if (isGenerating) {
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = palette.error,
                            modifier = Modifier
                                .minimumInteractiveComponentSize()
                                .clickable(onClick = onStop)
                                .testTag("stop_generation_button")
                        ) {
                            Box(Modifier.padding(10.dp), contentAlignment = Alignment.Center) {
                                Icon(Icons.Outlined.Stop, "Stop generation", tint = palette.onPrimary, modifier = Modifier.size(18.dp))
                            }
                        }
                    } else {
                        Surface(
                            shape = RoundedCornerShape(6.dp),
                            color = if (composerText.isNotBlank()) palette.primary else palette.surfaceRaised,
                            modifier = Modifier
                                .minimumInteractiveComponentSize()
                                .clickable(enabled = composerText.isNotBlank()) {
                                    val txt = composerText
                                    composerText = ""
                                    onSend(txt)
                                }
                                .testTag("send_prompt_button")
                        ) {
                            Box(Modifier.padding(10.dp), contentAlignment = Alignment.Center) {
                                Icon(
                                    Icons.AutoMirrored.Filled.Send,
                                    "Send prompt",
                                    tint = if (composerText.isNotBlank()) palette.onPrimary else palette.textWeaker,
                                    modifier = Modifier.size(18.dp)
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ArcodeWelcomeView(
    workspace: WorkspaceEntity?,
    hasActiveKey: Boolean,
    engineMode: String,
    onQuickPrompt: (String) -> Unit,
    onOpenProviders: () -> Unit,
    onOpenFiles: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalArcodePalette.current
    Column(
        modifier = modifier
            .fillMaxWidth()
            .padding(24.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        ArcodeLogoBadge(sizeDp = 52)
        Spacer(Modifier.height(14.dp))
        Text(
            text = "Arcode",
            style = MaterialTheme.typography.headlineMedium,
            color = palette.textStrong
        )
        Spacer(Modifier.height(6.dp))
        Text(
            text = workspace?.let { "Workspace: ${it.name}" } ?: "Open-source AI Coding IDE for Android",
            style = MaterialTheme.typography.bodyMedium,
            color = palette.textWeak
        )
        if (!hasActiveKey && engineMode == "direct") {
            Spacer(Modifier.height(14.dp))
            Surface(
                shape = RoundedCornerShape(8.dp),
                color = palette.warning.copy(alpha = 0.12f),
                border = BorderStroke(1.dp, palette.warning.copy(alpha = 0.35f)),
                modifier = Modifier
                    .fillMaxWidth()
                    .clickable(onClick = onOpenProviders)
            ) {
                Row(
                    modifier = Modifier.padding(12.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Icon(Icons.Outlined.Settings, null, tint = palette.warning, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(10.dp))
                    Column {
                        Text("Configure an AI Provider", color = palette.textStrong, style = MaterialTheme.typography.titleSmall)
                        Text(
                            "Use OpenCode Native models (key optional) or add DeepSeek, OpenAI, Gemini, Anthropic, OpenRouter, Ollama, or an OpenCode server.",
                            color = palette.textWeak,
                            fontSize = 12.sp
                        )
                    }
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            WelcomeChip(
                icon = Icons.Outlined.FolderOpen,
                title = "Inspect project",
                onClick = { onQuickPrompt("List the files in this workspace and explain the project structure.") },
                modifier = Modifier.weight(1f)
            )
            WelcomeChip(
                icon = Icons.Outlined.Code,
                title = "Review code",
                onClick = { onQuickPrompt("Review src/main.kt for bugs, edge cases, and improvements.") },
                modifier = Modifier.weight(1f)
            )
        }
        Spacer(Modifier.height(8.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(8.dp)
        ) {
            WelcomeChip(
                icon = Icons.Outlined.AutoAwesome,
                title = "Browse files",
                onClick = onOpenFiles,
                modifier = Modifier.weight(1f)
            )
            WelcomeChip(
                icon = Icons.Outlined.Build,
                title = "Providers",
                onClick = onOpenProviders,
                modifier = Modifier.weight(1f)
            )
        }
    }
}

@Composable
private fun WelcomeChip(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier
) {
    val palette = LocalArcodePalette.current
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = palette.surfaceBase,
        border = BorderStroke(1.dp, palette.borderWeak),
        modifier = modifier
            .minimumInteractiveComponentSize()
            .clickable(onClick = onClick)
    ) {
        Row(
            modifier = Modifier.padding(horizontal = 12.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Icon(icon, null, tint = palette.primary, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(8.dp))
            Text(title, color = palette.textBase, style = MaterialTheme.typography.labelLarge, maxLines = 1)
        }
    }
}

@Composable
private fun MessageCard(
    msg: MessageEntity,
    toolCalls: List<ToolCallEntity>,
    showThinking: Boolean,
    onCopyCode: () -> Unit,
    onApplyCode: (String) -> Unit,
    onRetry: () -> Unit,
    onContinue: () -> Unit,
    onOpenLocalAiSetup: () -> Unit
) {
    val palette = LocalArcodePalette.current
    val isUser = msg.role == "user"
    var thinkingExpanded by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(8.dp))
            .background(if (isUser) palette.surfaceRaised else palette.backgroundStrong)
            .border(
                1.dp,
                if (msg.status == "error") palette.error.copy(alpha = 0.5f) else palette.borderWeak,
                RoundedCornerShape(8.dp)
            )
            .padding(12.dp)
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                modifier = Modifier
                    .size(8.dp)
                    .clip(CircleShape)
                    .background(if (isUser) palette.interactive else palette.primary)
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = if (isUser) "You" else "${msg.agentId.replaceFirstChar { it.uppercase() }} • ${msg.modelId}",
                fontFamily = ArcodeMonoFamily,
                fontSize = 11.sp,
                color = palette.textWeak,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            if (msg.inputTokens > 0 || msg.outputTokens > 0) {
                Text(
                    text = "${msg.inputTokens + msg.outputTokens} tok",
                    fontFamily = ArcodeMonoFamily,
                    fontSize = 10.sp,
                    color = palette.textWeaker
                )
            }
        }

        if (showThinking && msg.thinkingText.isNotBlank()) {
            Spacer(Modifier.height(6.dp))
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(4.dp))
                    .background(palette.surfaceBase)
                    .clickable { thinkingExpanded = !thinkingExpanded }
                    .padding(horizontal = 8.dp, vertical = 5.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(Icons.Outlined.Psychology, null, tint = palette.accent, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
                Text("Reasoning", fontSize = 11.sp, color = palette.textWeak, modifier = Modifier.weight(1f))
                Icon(
                    if (thinkingExpanded) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,
                    null,
                    tint = palette.textWeak,
                    modifier = Modifier.size(15.dp)
                )
            }
            if (thinkingExpanded) {
                Text(
                    msg.thinkingText,
                    fontFamily = ArcodeMonoFamily,
                    fontSize = 11.sp,
                    color = palette.textWeak,
                    modifier = Modifier.padding(top = 4.dp)
                )
            }
        }

        Spacer(Modifier.height(8.dp))
        val cleanText = remember(msg.content, isUser) {
            if (isUser) msg.content else ToolCallParser.stripToolBlocks(msg.content)
        }
        if (cleanText.isNotBlank()) {
            if (isUser) {
                Text(cleanText, color = palette.textStrong, style = MaterialTheme.typography.bodyLarge)
            } else {
                MarkdownView(
                    text = cleanText,
                    onCopyCode = { onCopyCode() },
                    onApplyCode = onApplyCode
                )
            }
        } else if (msg.status == "streaming") {
            Text("Generating response...", color = palette.textWeak, fontSize = 12.sp, fontFamily = ArcodeMonoFamily)
        }

        if (msg.status == "error" && msg.errorText.isNotBlank()) {
            Spacer(Modifier.height(6.dp))
            Text(
                msg.errorText,
                color = palette.error,
                fontFamily = ArcodeMonoFamily,
                fontSize = 12.sp
            )
        }

        // Executed tool call cards
        if (toolCalls.isNotEmpty()) {
            Spacer(Modifier.height(8.dp))
            toolCalls.forEach { tc ->
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = palette.surfaceInset,
                    border = BorderStroke(1.dp, palette.borderWeak),
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 3.dp)
                ) {
                    Column(Modifier.padding(8.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(
                                text = "tool:${tc.toolName}",
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 11.sp,
                                color = palette.primary
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = tc.targetPath,
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 11.sp,
                                color = palette.textWeak,
                                modifier = Modifier.weight(1f),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Text(
                                text = tc.status,
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 10.sp,
                                color = when (tc.status) {
                                    "completed" -> palette.success
                                    "denied", "failed" -> palette.error
                                    else -> palette.warning
                                }
                            )
                        }
                        if (tc.resultText.isNotBlank()) {
                            Spacer(Modifier.height(4.dp))
                            Text(
                                tc.resultText.take(400),
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 10.5.sp,
                                color = palette.textBase,
                                maxLines = 6,
                                overflow = TextOverflow.Ellipsis
                            )
                        }
                    }
                }
            }
        }

        // Assistant action footer (Retry / Continue)
        if (!isUser && msg.status in setOf("done", "stopped", "error")) {
            Row(
                modifier = Modifier.padding(top = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                TextButton(onClick = onRetry) {
                    Icon(Icons.Outlined.Refresh, null, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("Retry", fontSize = 11.5.sp)
                }
                if (msg.status == "stopped" || msg.status == "done") {
                    TextButton(onClick = onContinue) {
                        Text("Continue", fontSize = 11.5.sp)
                    }
                }
                if (msg.status == "error" && (
                        msg.errorText.contains("limit", ignoreCase = true) ||
                            msg.errorText.contains("cooling down", ignoreCase = true) ||
                            msg.errorText.contains("Local AI", ignoreCase = true) ||
                            msg.errorText.contains("offline", ignoreCase = true)
                        )
                ) {
                    TextButton(
                        onClick = onOpenLocalAiSetup,
                        modifier = Modifier.testTag("error_setup_local_ai_button")
                    ) {
                        Text("Setup Local AI", fontSize = 11.5.sp, color = palette.primary)
                    }
                }
                Spacer(Modifier.weight(1f))
                if (msg.durationMs > 0) {
                    Text(
                        "${msg.durationMs / 1000.0}s",
                        fontFamily = ArcodeMonoFamily,
                        fontSize = 10.sp,
                        color = palette.textWeaker
                    )
                }
            }
        }
    }
}

@Composable
private fun LocalUsageToolbar(
    usageSummary: UsageSummary,
    autoResetLocal: Boolean,
    autoLocalFallback: Boolean,
    hasLocalReady: Boolean,
    nextResetCountdown: String,
    onResetLocal: () -> Unit,
    onToggleAutoReset: (Boolean) -> Unit,
    onToggleAutoFallback: (Boolean) -> Unit
) {
    val palette = LocalArcodePalette.current
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .background(palette.backgroundBase)
            .horizontalScroll(rememberScrollState())
            .padding(horizontal = 10.dp, vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp)
    ) {
        Surface(
            shape = RoundedCornerShape(6.dp),
            color = palette.surfaceBase,
            border = BorderStroke(1.dp, palette.borderWeak),
            modifier = Modifier
                .minimumInteractiveComponentSize()
                .clickable(onClick = onResetLocal)
                .testTag("reset_local_limit_button")
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Icon(
                    Icons.Outlined.Refresh,
                    contentDescription = "Reset local limit",
                    tint = palette.primary,
                    modifier = Modifier.size(14.dp)
                )
                Spacer(Modifier.width(5.dp))
                Text(
                    text = "Reset local limit",
                    fontSize = 11.sp,
                    color = palette.textStrong,
                    fontWeight = FontWeight.Medium
                )
            }
        }

        Surface(
            shape = RoundedCornerShape(6.dp),
            color = if (autoResetLocal) palette.primary.copy(alpha = 0.14f) else palette.surfaceBase,
            border = BorderStroke(
                1.dp,
                if (autoResetLocal) palette.primary.copy(alpha = 0.5f) else palette.borderWeak
            ),
            modifier = Modifier
                .minimumInteractiveComponentSize()
                .clickable { onToggleAutoReset(!autoResetLocal) }
                .testTag("auto_reset_local_toggle")
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(7.dp)
                        .clip(CircleShape)
                        .background(if (autoResetLocal) palette.success else palette.textWeaker)
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = if (autoResetLocal) "Auto reset: ON" else "Auto reset: OFF",
                    fontSize = 11.sp,
                    color = if (autoResetLocal) palette.primary else palette.textWeak
                )
            }
        }

        Surface(
            shape = RoundedCornerShape(6.dp),
            color = if (autoLocalFallback) palette.success.copy(alpha = 0.13f) else palette.surfaceBase,
            border = BorderStroke(
                1.dp,
                if (autoLocalFallback) palette.success.copy(alpha = 0.5f) else palette.borderWeak
            ),
            modifier = Modifier
                .minimumInteractiveComponentSize()
                .clickable { onToggleAutoFallback(!autoLocalFallback) }
                .testTag("auto_local_fallback_toggle")
        ) {
            Row(
                modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Box(
                    modifier = Modifier
                        .size(7.dp)
                        .clip(CircleShape)
                        .background(
                            when {
                                autoLocalFallback && hasLocalReady -> palette.success
                                autoLocalFallback -> palette.warning
                                else -> palette.textWeaker
                            }
                        )
                )
                Spacer(Modifier.width(6.dp))
                Text(
                    text = if (autoLocalFallback) "Auto fallback: ON" else "Auto fallback: OFF",
                    fontSize = 11.sp,
                    color = if (autoLocalFallback) palette.textStrong else palette.textWeak
                )
            }
        }

        Text(
            text = "Local: ${usageSummary.requestsToday} req • ${usageSummary.tokensToday} est. tok",
            fontFamily = ArcodeMonoFamily,
            fontSize = 10.5.sp,
            color = palette.textWeak
        )

        Text(
            text = "Next reset in $nextResetCountdown",
            fontFamily = ArcodeMonoFamily,
            fontSize = 10.5.sp,
            color = palette.textWeaker
        )
    }
}

