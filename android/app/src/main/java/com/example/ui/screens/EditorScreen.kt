package com.example.ui.screens

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.webkit.WebView
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Redo
import androidx.compose.material.icons.automirrored.outlined.Undo
import androidx.compose.material.icons.outlined.Close
import androidx.compose.material.icons.outlined.Code
import androidx.compose.material.icons.outlined.FindReplace
import androidx.compose.material.icons.outlined.FolderOpen
import androidx.compose.material.icons.outlined.Save
import androidx.compose.material.icons.outlined.Visibility
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.example.data.prefs.ArcodeSettingsState
import com.example.ui.EditorTab
import com.example.ui.components.MarkdownView
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.LocalArcodePalette
import com.example.workspace.DocumentPreviewContent
import com.example.workspace.DocumentPreviewEngine
import com.example.workspace.SyntaxHighlighter
import java.io.File

@Composable
fun EditorScreen(
    tabs: List<EditorTab>,
    activePath: String?,
    settings: ArcodeSettingsState,
    onSelectTab: (String) -> Unit,
    onCloseTab: (String) -> Unit,
    onUpdateContent: (String, String) -> Unit,
    onSave: (String) -> Unit,
    onUndo: (String) -> Unit,
    onRedo: (String) -> Unit,
    onTogglePreview: (String) -> Unit,
    onReplace: (String, String, String) -> Unit,
    onOpenFiles: () -> Unit
) {
    val palette = LocalArcodePalette.current
    val activeTab = tabs.firstOrNull { it.relativePath == activePath } ?: tabs.firstOrNull()
    var showFindReplace by remember { mutableStateOf(false) }
    var findText by remember { mutableStateOf("") }
    var replaceText by remember { mutableStateOf("") }
    var confirmCloseTab by remember { mutableStateOf<EditorTab?>(null) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.backgroundBase)
    ) {
        if (tabs.isEmpty() || activeTab == null) {
            Column(
                modifier = Modifier.fillMaxSize(),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.Center
            ) {
                Icon(Icons.Outlined.Code, null, tint = palette.textWeaker, modifier = Modifier.size(44.dp))
                Spacer(Modifier.height(10.dp))
                Text("No open files", color = palette.textStrong, style = MaterialTheme.typography.titleMedium)
                Spacer(Modifier.height(4.dp))
                Text("Open code, Markdown, JSON, HTML, PDF, DOCX, XLSX, or PPTX.", color = palette.textWeak, fontSize = 12.sp)
                Spacer(Modifier.height(14.dp))
                OutlinedButton(onClick = onOpenFiles) {
                    Icon(Icons.Outlined.FolderOpen, null, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Browse workspace files")
                }
            }
            return
        }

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
                val selected = tab.relativePath == activeTab.relativePath
                Row(
                    modifier = Modifier
                        .padding(horizontal = 2.dp)
                        .background(
                            if (selected) palette.surfaceRaised else palette.backgroundStrong,
                            RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp)
                        )
                        .border(
                            1.dp,
                            if (selected) palette.borderBase else palette.borderWeak.copy(alpha = 0.4f),
                            RoundedCornerShape(topStart = 6.dp, topEnd = 6.dp)
                        )
                        .minimumInteractiveComponentSize()
                        .clickable { onSelectTab(tab.relativePath) }
                        .padding(start = 10.dp, end = 2.dp),
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = (if (tab.isDirty) "● " else "") + tab.name,
                        fontFamily = ArcodeMonoFamily,
                        fontSize = 12.sp,
                        color = if (selected) palette.textStrong else palette.textWeak
                    )
                    IconButton(onClick = {
                        if (tab.isDirty) confirmCloseTab = tab else onCloseTab(tab.relativePath)
                    }) {
                        Icon(Icons.Outlined.Close, "Close tab", tint = palette.textWeaker, modifier = Modifier.size(14.dp))
                    }
                }
            }
        }
        HorizontalDivider(color = palette.borderWeak)

        // Editor action toolbar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(palette.surfaceBase)
                .padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                activeTab.relativePath,
                fontFamily = ArcodeMonoFamily,
                fontSize = 11.sp,
                color = palette.textWeak,
                modifier = Modifier.weight(1f).padding(start = 6.dp),
                maxLines = 1
            )
            if (!activeTab.isBinaryPreview) {
                IconButton(onClick = { onUndo(activeTab.relativePath) }, enabled = activeTab.undoStack.isNotEmpty()) {
                    Icon(Icons.AutoMirrored.Outlined.Undo, "Undo", tint = if (activeTab.undoStack.isNotEmpty()) palette.textStrong else palette.textWeaker, modifier = Modifier.size(18.dp))
                }
                IconButton(onClick = { onRedo(activeTab.relativePath) }, enabled = activeTab.redoStack.isNotEmpty()) {
                    Icon(Icons.AutoMirrored.Outlined.Redo, "Redo", tint = if (activeTab.redoStack.isNotEmpty()) palette.textStrong else palette.textWeaker, modifier = Modifier.size(18.dp))
                }
                IconButton(onClick = { showFindReplace = true }) {
                    Icon(Icons.Outlined.FindReplace, "Find and replace", tint = palette.textWeak, modifier = Modifier.size(18.dp))
                }
                if (activeTab.extension in setOf("md", "html", "htm", "json")) {
                    IconButton(onClick = { onTogglePreview(activeTab.relativePath) }) {
                        Icon(
                            if (activeTab.isPreviewMode) Icons.Outlined.Code else Icons.Outlined.Visibility,
                            "Toggle preview",
                            tint = if (activeTab.isPreviewMode) palette.primary else palette.textWeak,
                            modifier = Modifier.size(18.dp)
                        )
                    }
                }
                IconButton(
                    onClick = { onSave(activeTab.relativePath) },
                    modifier = Modifier.testTag("editor_save_button")
                ) {
                    Icon(
                        Icons.Outlined.Save,
                        "Save file",
                        tint = if (activeTab.isDirty) palette.primary else palette.textWeak,
                        modifier = Modifier.size(18.dp)
                    )
                }
            }
        }
        HorizontalDivider(color = palette.borderWeak)

        // Content area: Code Editor OR Document Preview
        if (activeTab.isPreviewMode || activeTab.isBinaryPreview) {
            DocumentPreviewPane(activeTab, Modifier.weight(1f))
        } else {
            val lineCount = remember(activeTab.content) { activeTab.content.lines().size.coerceAtLeast(1) }
            val vScroll = rememberScrollState()
            val hScroll = rememberScrollState()
            val syntaxTransform = remember(activeTab.extension, palette) {
                VisualTransformation { text ->
                    TransformedText(
                        SyntaxHighlighter.highlight(text.text, activeTab.extension, palette),
                        OffsetMapping.Identity
                    )
                }
            }

            Row(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .background(palette.surfaceInset)
                    .verticalScroll(vScroll)
                    .padding(vertical = 8.dp)
            ) {
                if (settings.editorLineNumbers) {
                    val gutterText = remember(lineCount) { (1..lineCount).joinToString("\n") }
                    Text(
                        text = gutterText,
                        fontFamily = ArcodeMonoFamily,
                        fontSize = settings.editorFontSize.sp,
                        lineHeight = (settings.editorFontSize * 1.48f).sp,
                        color = palette.textWeaker,
                        modifier = Modifier
                            .padding(start = 8.dp, end = 10.dp)
                    )
                }
                BasicTextField(
                    value = activeTab.content,
                    onValueChange = { onUpdateContent(activeTab.relativePath, it) },
                    textStyle = TextStyle(
                        fontFamily = ArcodeMonoFamily,
                        fontSize = settings.editorFontSize.sp,
                        lineHeight = (settings.editorFontSize * 1.48f).sp,
                        color = palette.textStrong
                    ),
                    cursorBrush = SolidColor(palette.primary),
                    visualTransformation = syntaxTransform,
                    modifier = Modifier
                        .weight(1f)
                        .then(if (!settings.editorWordWrap) Modifier.horizontalScroll(hScroll) else Modifier)
                        .padding(end = 12.dp)
                        .testTag("code_editor_input")
                )
            }
        }
    }

    if (showFindReplace) {
        AlertDialog(
            onDismissRequest = { showFindReplace = false },
            containerColor = palette.surfaceRaised,
            title = { Text("Find & Replace", color = palette.textStrong) },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlinedTextField(value = findText, onValueChange = { findText = it }, label = { Text("Find") }, singleLine = true)
                    OutlinedTextField(value = replaceText, onValueChange = { replaceText = it }, label = { Text("Replace with") }, singleLine = true)
                }
            },
            confirmButton = {
                Button(onClick = {
                    activeTab?.let { onReplace(it.relativePath, findText, replaceText) }
                    showFindReplace = false
                }) { Text("Replace all") }
            },
            dismissButton = { TextButton(onClick = { showFindReplace = false }) { Text("Close") } }
        )
    }

    confirmCloseTab?.let { tab ->
        AlertDialog(
            onDismissRequest = { confirmCloseTab = null },
            containerColor = palette.surfaceRaised,
            title = { Text("Unsaved changes", color = palette.textStrong) },
            text = { Text("Save '${tab.name}' before closing?", color = palette.textBase) },
            confirmButton = {
                Button(onClick = {
                    onSave(tab.relativePath)
                    onCloseTab(tab.relativePath)
                    confirmCloseTab = null
                }) { Text("Save & Close") }
            },
            dismissButton = {
                TextButton(onClick = {
                    onCloseTab(tab.relativePath)
                    confirmCloseTab = null
                }) { Text("Discard") }
            }
        )
    }
}

@Composable
private fun DocumentPreviewPane(tab: EditorTab, modifier: Modifier = Modifier) {
    val palette = LocalArcodePalette.current
    when {
        tab.extension in setOf("png", "jpg", "jpeg", "gif", "webp") -> {
            val bmp = remember(tab.absolutePath) {
                runCatching { BitmapFactory.decodeFile(tab.absolutePath) }.getOrNull()
            }
            Box(modifier.fillMaxWidth().background(palette.surfaceInset), contentAlignment = Alignment.Center) {
                if (bmp != null) {
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = tab.name,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.fillMaxSize().padding(16.dp)
                    )
                } else {
                    Text("Unable to decode image", color = palette.error)
                }
            }
        }
        tab.extension == "md" -> {
            Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(14.dp)) {
                MarkdownView(text = tab.content)
            }
        }
        tab.extension == "html" || tab.extension == "htm" -> {
            // Sandboxed local HTML preview (no native JS bridges, no file/network access)
            AndroidView(
                modifier = modifier.fillMaxWidth(),
                factory = { ctx ->
                    WebView(ctx).apply {
                        settings.javaScriptEnabled = false
                        settings.allowFileAccess = false
                        settings.allowContentAccess = false
                    }
                },
                update = { webView ->
                    webView.loadDataWithBaseURL(null, tab.content, "text/html", "UTF-8", null)
                }
            )
        }
        tab.previewContent is DocumentPreviewContent.PdfPreview -> {
            var pageIdx by remember { mutableIntStateOf(0) }
            var pageBmp by remember { mutableStateOf<Bitmap?>(null) }
            val pdf = tab.previewContent
            LaunchedEffect(pdf.filePath, pageIdx) {
                pageBmp = DocumentPreviewEngine.renderPdfPage(pdf.filePath, pageIdx)
            }
            Column(modifier.fillMaxWidth().background(palette.surfaceInset)) {
                Row(
                    modifier = Modifier.fillMaxWidth().background(palette.surfaceBase).padding(horizontal = 12.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween
                ) {
                    OutlinedButton(onClick = { if (pageIdx > 0) pageIdx-- }, enabled = pageIdx > 0) { Text("Prev") }
                    Text("Page ${pageIdx + 1} / ${pdf.pageCount}", color = palette.textStrong, fontFamily = ArcodeMonoFamily, fontSize = 12.sp)
                    OutlinedButton(onClick = { if (pageIdx < pdf.pageCount - 1) pageIdx++ }, enabled = pageIdx < pdf.pageCount - 1) { Text("Next") }
                }
                Box(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp), contentAlignment = Alignment.Center) {
                    pageBmp?.let {
                        Image(bitmap = it.asImageBitmap(), contentDescription = "PDF page ${pageIdx + 1}", modifier = Modifier.fillMaxWidth(), contentScale = ContentScale.FillWidth)
                    } ?: Text("Rendering page...", color = palette.textWeak)
                }
            }
        }
        tab.previewContent is DocumentPreviewContent.TablePreview -> {
            Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("XLSX preview (read-only on Android)", fontSize = 11.sp, color = palette.warning)
                tab.previewContent.sheets.forEach { (name, rows) ->
                    Text(name, color = palette.primary, fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold)
                    Column(Modifier.horizontalScroll(rememberScrollState())) {
                        rows.forEach { row ->
                            Row {
                                row.forEach { cell ->
                                    Box(Modifier.border(1.dp, palette.borderWeak).padding(horizontal = 8.dp, vertical = 4.dp).width(120.dp)) {
                                        Text(cell, fontSize = 11.sp, fontFamily = ArcodeMonoFamily, color = palette.textBase, maxLines = 2)
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        tab.previewContent is DocumentPreviewContent.SlidesPreview -> {
            Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("PPTX preview (read-only on Android)", fontSize = 11.sp, color = palette.warning)
                tab.previewContent.slides.forEach { (title, body) ->
                    Surface(shape = RoundedCornerShape(8.dp), color = palette.surfaceRaised, border = BorderStroke(1.dp, palette.borderWeak), modifier = Modifier.fillMaxWidth()) {
                        Column(Modifier.padding(12.dp)) {
                            Text(title, color = palette.primary, fontFamily = ArcodeMonoFamily, fontSize = 12.sp)
                            Spacer(Modifier.height(6.dp))
                            Text(body, color = palette.textBase, style = MaterialTheme.typography.bodyMedium)
                        }
                    }
                }
            }
        }
        tab.previewContent is DocumentPreviewContent.TextPreview -> {
            Column(modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(12.dp)) {
                if (tab.previewContent.note.isNotBlank()) {
                    Text(tab.previewContent.note, fontSize = 11.sp, color = palette.warning, modifier = Modifier.padding(bottom = 8.dp))
                }
                Text(tab.previewContent.text, fontFamily = ArcodeMonoFamily, fontSize = 12.sp, color = palette.textStrong)
            }
        }
        tab.previewContent is DocumentPreviewContent.ErrorPreview -> {
            Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                Text(tab.previewContent.message, color = palette.error, modifier = Modifier.padding(16.dp))
            }
        }
        else -> {
            Box(modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                Text("Preview unavailable for ${tab.name}", color = palette.textWeak)
            }
        }
    }
}
