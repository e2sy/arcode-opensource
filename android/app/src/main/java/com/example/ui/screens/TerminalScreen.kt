package com.example.ui.screens

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.KeyboardReturn
import androidx.compose.material.icons.outlined.Add
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.DeleteSweep
import androidx.compose.material.icons.outlined.Stop
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.terminal.AnsiParser
import com.example.terminal.TerminalManager
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.LocalArcodePalette

@Composable
fun TerminalScreen(
    terminalManager: TerminalManager,
    workspacePath: String,
    fontSizeSp: Float,
    onCopyNotice: () -> Unit
) {
    val palette = LocalArcodePalette.current
    val clipboard = LocalClipboardManager.current
    val tabs by terminalManager.tabs.collectAsState()
    val activeId by terminalManager.activeTabId.collectAsState()
    val activeTab = tabs.firstOrNull { it.id == activeId } ?: tabs.firstOrNull()

    var commandInput by remember { mutableStateOf("") }
    var ctrlActive by remember { mutableStateOf(false) }
    var altActive by remember { mutableStateOf(false) }
    var shiftActive by remember { mutableStateOf(false) }

    val listState = rememberLazyListState()

    LaunchedEffect(activeTab?.lines?.size) {
        activeTab?.lines?.let { lines ->
            if (lines.isNotEmpty()) listState.animateScrollToItem(lines.lastIndex)
        }
    }

    LaunchedEffect(workspacePath) {
        if (tabs.isEmpty()) terminalManager.ensureDefaultTab(workspacePath)
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.surfaceInset)
    ) {
        // Multi-tab bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(palette.backgroundStrong)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 4.dp, vertical = 2.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            tabs.forEach { tab ->
                val selected = tab.id == activeTab?.id
                Row(
                    modifier = Modifier
                        .padding(horizontal = 2.dp)
                        .background(
                            if (selected) palette.surfaceInset else palette.backgroundStrong,
                            RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp)
                        )
                        .border(1.dp, if (selected) palette.borderBase else palette.borderWeak.copy(alpha = 0.4f), RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp))
                        .minimumInteractiveComponentSize()
                        .clickable { terminalManager.selectTab(tab.id) }
                        .padding(start = 10.dp, end = 2.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        tab.title + if (tab.isRunning) " •" else "",
                        fontFamily = ArcodeMonoFamily,
                        fontSize = 11.5.sp,
                        color = if (selected) palette.textStrong else palette.textWeak
                    )
                    if (tabs.size > 1) {
                        IconButton(onClick = { terminalManager.closeTab(tab.id) }) {
                            Icon(Icons.Outlined.Close, "Close terminal tab", tint = palette.textWeaker, modifier = Modifier.size(14.dp))
                        }
                    }
                }
            }
            IconButton(onClick = { terminalManager.createTab(workspacePath) }, modifier = Modifier.testTag("terminal_new_tab_button")) {
                Icon(Icons.Outlined.Add, "New terminal tab", tint = palette.primary, modifier = Modifier.size(18.dp))
            }
        }
        HorizontalDivider(color = palette.borderWeak)

        // Working directory & actions header
        activeTab?.let { tab ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.backgroundWeak)
                    .padding(horizontal = 10.dp, vertical = 2.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text(
                    tab.workingDir,
                    fontFamily = ArcodeMonoFamily,
                    fontSize = 10.5.sp,
                    color = palette.textWeak,
                    modifier = Modifier.weight(1f),
                    maxLines = 1
                )
                IconButton(onClick = {
                    clipboard.setText(AnnotatedString(tab.lines.joinToString("\n") { it.raw }))
                    onCopyNotice()
                }) {
                    Icon(Icons.Outlined.ContentCopy, "Copy scrollback", tint = palette.textWeak, modifier = Modifier.size(16.dp))
                }
                IconButton(onClick = { terminalManager.clearTab(tab.id) }) {
                    Icon(Icons.Outlined.DeleteSweep, "Clear terminal", tint = palette.textWeak, modifier = Modifier.size(16.dp))
                }
                if (tab.isRunning) {
                    IconButton(onClick = { terminalManager.interrupt(tab.id) }) {
                        Icon(Icons.Outlined.Stop, "Interrupt process", tint = palette.error, modifier = Modifier.size(18.dp))
                    }
                }
            }

            // ANSI scrollback output
            LazyColumn(
                state = listState,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                verticalArrangement = Arrangement.spacedBy(2.dp)
            ) {
                items(tab.lines, key = { it.id }) { line ->
                    val color = when {
                        line.isError -> palette.error
                        line.isCommand -> palette.primary
                        else -> palette.textStrong
                    }
                    val annotated = remember(line.raw, color) { AnsiParser.parse(line.raw, color) }
                    Text(
                        text = annotated,
                        fontFamily = ArcodeMonoFamily,
                        fontSize = fontSizeSp.sp,
                        lineHeight = (fontSizeSp * 1.38f).sp
                    )
                }
            }

            HorizontalDivider(color = palette.borderWeak)

            // Mobile terminal accessory row requested verbatim: ESC | TAB | CTRL | ALT | SHIFT | ↑ | ↓ | ← | →
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.backgroundStrong)
                    .horizontalScroll(rememberScrollState())
                    .padding(horizontal = 6.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(4.dp)
            ) {
                TermKey("ESC", false) { commandInput += "" }
                TermKey("TAB", false) { commandInput += "  " }
                TermKey("CTRL", ctrlActive) { ctrlActive = !ctrlActive }
                TermKey("ALT", altActive) { altActive = !altActive }
                TermKey("SHIFT", shiftActive) { shiftActive = !shiftActive }
                TermKey("↑", false) { terminalManager.historyUp(tab.id)?.let { commandInput = it } }
                TermKey("↓", false) { terminalManager.historyDown(tab.id)?.let { commandInput = it } }
                TermKey("←", false) { }
                TermKey("→", false) { }
                if (ctrlActive) {
                    TermKey("^C", true) {
                        terminalManager.interrupt(tab.id)
                        ctrlActive = false
                    }
                }
            }

            // Command prompt input row
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(palette.backgroundStrong)
                    .padding(horizontal = 8.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically
            ) {
                Text("$ ", fontFamily = ArcodeMonoFamily, fontSize = fontSizeSp.sp, color = palette.success)
                OutlinedTextField(
                    value = commandInput,
                    onValueChange = { commandInput = it },
                    placeholder = { Text("Enter shell command (e.g. ls -la, pwd, cat README.md)", fontSize = 11.5.sp) },
                    singleLine = true,
                    textStyle = androidx.compose.ui.text.TextStyle(
                        fontFamily = ArcodeMonoFamily,
                        fontSize = fontSizeSp.sp,
                        color = palette.textStrong
                    ),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                    keyboardActions = KeyboardActions(onSend = {
                        terminalManager.runCommand(tab.id, commandInput)
                        commandInput = ""
                    }),
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedContainerColor = palette.surfaceInset,
                        unfocusedContainerColor = palette.surfaceInset,
                        focusedBorderColor = palette.primary,
                        unfocusedBorderColor = palette.borderWeak
                    ),
                    shape = RoundedCornerShape(6.dp),
                    modifier = Modifier
                        .weight(1f)
                        .onPreviewKeyEvent { ev ->
                            if (ev.type == KeyEventType.KeyDown) {
                                when (ev.key) {
                                    Key.DirectionUp -> {
                                        terminalManager.historyUp(tab.id)?.let { commandInput = it }
                                        true
                                    }
                                    Key.DirectionDown -> {
                                        terminalManager.historyDown(tab.id)?.let { commandInput = it }
                                        true
                                    }
                                    else -> false
                                }
                            } else false
                        }
                        .testTag("terminal_command_input")
                )
                Spacer(Modifier.width(6.dp))
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = palette.primary,
                    modifier = Modifier
                        .minimumInteractiveComponentSize()
                        .clickable {
                            terminalManager.runCommand(tab.id, commandInput)
                            commandInput = ""
                        }
                        .testTag("terminal_run_button")
                ) {
                    Box(Modifier.padding(10.dp), contentAlignment = Alignment.Center) {
                        Icon(Icons.AutoMirrored.Filled.KeyboardReturn, "Run command", tint = palette.onPrimary, modifier = Modifier.size(18.dp))
                    }
                }
            }
        }
    }
}

@Composable
private fun TermKey(label: String, active: Boolean, onClick: () -> Unit) {
    val palette = LocalArcodePalette.current
    Surface(
        shape = RoundedCornerShape(4.dp),
        color = if (active) palette.primary.copy(alpha = 0.22f) else palette.surfaceBase,
        border = BorderStroke(1.dp, if (active) palette.primary else palette.borderWeak),
        modifier = Modifier
            .minimumInteractiveComponentSize()
            .clickable(onClick = onClick)
    ) {
        Box(modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp), contentAlignment = Alignment.Center) {
            Text(
                label,
                fontFamily = ArcodeMonoFamily,
                fontSize = 11.sp,
                color = if (active) palette.primary else palette.textStrong
            )
        }
    }
}
