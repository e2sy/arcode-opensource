package com.example.ui.components

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.ContentCopy
import androidx.compose.material.icons.outlined.PlayArrow
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.LocalArcodePalette
import com.example.workspace.SyntaxHighlighter

private sealed interface MdBlock {
    data class Heading(val level: Int, val text: String) : MdBlock
    data class Code(val lang: String, val code: String) : MdBlock
    data class Quote(val text: String) : MdBlock
    data class Bullet(val text: String) : MdBlock
    data object Rule : MdBlock
    data class Paragraph(val text: String) : MdBlock
}

private fun parseMarkdownBlocks(raw: String): List<MdBlock> {
    val lines = raw.lines()
    val blocks = mutableListOf<MdBlock>()
    var i = 0
    val paraBuf = StringBuilder()

    fun flushPara() {
        val t = paraBuf.toString().trim()
        if (t.isNotEmpty()) blocks.add(MdBlock.Paragraph(t))
        paraBuf.clear()
    }

    while (i < lines.size) {
        val line = lines[i]
        when {
            line.trimStart().startsWith("```") -> {
                flushPara()
                val lang = line.trimStart().removePrefix("```").trim()
                val codeBuf = StringBuilder()
                i++
                while (i < lines.size && !lines[i].trimStart().startsWith("```")) {
                    if (codeBuf.isNotEmpty()) codeBuf.append('\n')
                    codeBuf.append(lines[i])
                    i++
                }
                blocks.add(MdBlock.Code(lang, codeBuf.toString()))
            }
            line.trim() == "---" || line.trim() == "***" -> {
                flushPara()
                blocks.add(MdBlock.Rule)
            }
            line.startsWith("### ") -> { flushPara(); blocks.add(MdBlock.Heading(3, line.drop(4))) }
            line.startsWith("## ") -> { flushPara(); blocks.add(MdBlock.Heading(2, line.drop(3))) }
            line.startsWith("# ") -> { flushPara(); blocks.add(MdBlock.Heading(1, line.drop(2))) }
            line.trimStart().startsWith("> ") -> {
                flushPara()
                blocks.add(MdBlock.Quote(line.trimStart().removePrefix("> ")))
            }
            line.trimStart().startsWith("- ") || line.trimStart().startsWith("* ") -> {
                flushPara()
                blocks.add(MdBlock.Bullet(line.trimStart().drop(2)))
            }
            line.isBlank() -> flushPara()
            else -> {
                if (paraBuf.isNotEmpty()) paraBuf.append(' ')
                paraBuf.append(line.trim())
            }
        }
        i++
    }
    flushPara()
    return blocks
}

@Composable
fun MarkdownView(
    text: String,
    modifier: Modifier = Modifier,
    onCopyCode: ((String) -> Unit)? = null,
    onApplyCode: ((String) -> Unit)? = null
) {
    val palette = LocalArcodePalette.current
    val clipboard = LocalClipboardManager.current
    val blocks = remember(text) { parseMarkdownBlocks(text) }

    Column(modifier = modifier, verticalArrangement = Arrangement.spacedBy(8.dp)) {
        blocks.forEach { block ->
            when (block) {
                is MdBlock.Heading -> {
                    Text(
                        text = inlineFormat(block.text, palette),
                        color = palette.textStrong,
                        fontWeight = FontWeight.SemiBold,
                        fontSize = when (block.level) {
                            1 -> 18.sp
                            2 -> 16.sp
                            else -> 14.5.sp
                        }
                    )
                }
                is MdBlock.Rule -> HorizontalDivider(color = palette.borderWeak)
                is MdBlock.Quote -> {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .background(palette.surfaceBase, RoundedCornerShape(4.dp))
                    ) {
                        Box(
                            Modifier
                                .width(3.dp)
                                .height(24.dp)
                                .background(palette.primary)
                        )
                        Text(
                            text = inlineFormat(block.text, palette),
                            color = palette.textWeak,
                            style = MaterialTheme.typography.bodyMedium,
                            modifier = Modifier.padding(horizontal = 10.dp, vertical = 6.dp)
                        )
                    }
                }
                is MdBlock.Bullet -> {
                    Row(modifier = Modifier.fillMaxWidth()) {
                        Text("• ", color = palette.primary, fontWeight = FontWeight.Bold)
                        Text(
                            text = inlineFormat(block.text, palette),
                            color = palette.textBase,
                            style = MaterialTheme.typography.bodyMedium
                        )
                    }
                }
                is MdBlock.Paragraph -> {
                    Text(
                        text = inlineFormat(block.text, palette),
                        color = palette.textBase,
                        style = MaterialTheme.typography.bodyMedium
                    )
                }
                is MdBlock.Code -> {
                    val highlighted = remember(block.code, block.lang, palette) {
                        SyntaxHighlighter.highlight(block.code, block.lang, palette)
                    }
                    Surface(
                        shape = RoundedCornerShape(6.dp),
                        color = palette.surfaceInset,
                        border = BorderStroke(1.dp, palette.borderWeak),
                        modifier = Modifier.fillMaxWidth()
                    ) {
                        Column {
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .background(palette.backgroundWeak)
                                    .padding(start = 10.dp, end = 2.dp),
                                verticalAlignment = Alignment.CenterVertically
                            ) {
                                Text(
                                    text = block.lang.ifBlank { "code" },
                                    fontFamily = ArcodeMonoFamily,
                                    fontSize = 11.sp,
                                    color = palette.textWeak
                                )
                                Spacer(Modifier.weight(1f))
                                if (onApplyCode != null) {
                                    IconButton(onClick = { onApplyCode(block.code) }) {
                                        Icon(
                                            Icons.Outlined.PlayArrow,
                                            contentDescription = "Apply code to active file",
                                            tint = palette.success,
                                            modifier = Modifier.size(18.dp)
                                        )
                                    }
                                }
                                IconButton(onClick = {
                                    clipboard.setText(AnnotatedString(block.code))
                                    onCopyCode?.invoke(block.code)
                                }) {
                                    Icon(
                                        Icons.Outlined.ContentCopy,
                                        contentDescription = "Copy code",
                                        tint = palette.textWeak,
                                        modifier = Modifier.size(16.dp)
                                    )
                                }
                            }
                            HorizontalDivider(color = palette.borderWeak)
                            Text(
                                text = highlighted,
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 12.sp,
                                lineHeight = 18.sp,
                                color = palette.textStrong,
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .horizontalScroll(rememberScrollState())
                                    .padding(10.dp)
                            )
                        }
                    }
                }
            }
        }
    }
}

private fun inlineFormat(
    text: String,
    palette: com.example.ui.theme.ArcodePalette
): AnnotatedString = buildAnnotatedString {
    var i = 0
    while (i < text.length) {
        when {
            text.startsWith("**", i) -> {
                val end = text.indexOf("**", i + 2)
                if (end > i + 2) {
                    pushStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = palette.textStrong))
                    append(text.substring(i + 2, end))
                    pop()
                    i = end + 2
                } else {
                    append(text[i]); i++
                }
            }
            text[i] == '`' -> {
                val end = text.indexOf('`', i + 1)
                if (end > i + 1) {
                    pushStyle(
                        SpanStyle(
                            fontFamily = ArcodeMonoFamily,
                            fontSize = 12.sp,
                            color = palette.primary,
                            background = palette.surfaceRaised
                        )
                    )
                    append(text.substring(i + 1, end))
                    pop()
                    i = end + 1
                } else {
                    append(text[i]); i++
                }
            }
            text[i] == '*' -> {
                val end = text.indexOf('*', i + 1)
                if (end > i + 1) {
                    pushStyle(SpanStyle(fontStyle = FontStyle.Italic))
                    append(text.substring(i + 1, end))
                    pop()
                    i = end + 1
                } else {
                    append(text[i]); i++
                }
            }
            else -> {
                append(text[i]); i++
            }
        }
    }
}
