package com.example.workspace

import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import com.example.ui.theme.ArcodePalette

/**
 * Lightweight, zero-overhead syntax highlighter using exact Arcode theme syntax tokens.
 */
object SyntaxHighlighter {

    private val commonKeywords = setOf(
        "fun", "val", "var", "class", "object", "interface", "data", "sealed", "enum",
        "return", "if", "else", "when", "for", "while", "do", "try", "catch", "finally",
        "import", "package", "private", "public", "protected", "internal", "override",
        "suspend", "async", "await", "function", "const", "let", "export", "default",
        "from", "def", "elif", "lambda", "with", "as", "pass", "break", "continue",
        "struct", "impl", "fn", "pub", "use", "mod", "match", "mut", "true", "false",
        "null", "None", "True", "False", "this", "super", "new", "void", "int", "float",
        "double", "bool", "boolean", "string", "String", "Int", "Long", "Boolean",
        "SELECT", "FROM", "WHERE", "INSERT", "UPDATE", "DELETE", "CREATE", "TABLE", "JOIN"
    )

    private val tokenRegex = Regex(
        """(//[^\n]*|/\*[\s\S]*?\*/|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`)|(\b\d+(?:\.\d+)?[fFLl]?\b)|(@[A-Za-z_][A-Za-z0-9_]*)|(\b[A-Z][A-Za-z0-9_]*\b)|(\b[A-Za-z_][A-Za-z0-9_]*\b)"""
    )

    fun highlight(code: String, extension: String, palette: ArcodePalette): AnnotatedString {
        if (code.length > 40_000) return AnnotatedString(code)
        val hashComment = extension.lowercase() in setOf("py", "sh", "bash", "yaml", "yml", "toml", "ini")
        return buildAnnotatedString {
            append(code)
            for (m in tokenRegex.findAll(code)) {
                val start = m.range.first
                val end = m.range.last + 1
                when {
                    m.groups[1] != null -> {
                        val text = m.groupValues[1]
                        if (!text.startsWith("#") || hashComment) {
                            addStyle(SpanStyle(color = palette.syntaxComment, fontStyle = FontStyle.Italic), start, end)
                        }
                    }
                    m.groups[2] != null -> {
                        addStyle(SpanStyle(color = palette.syntaxString), start, end)
                    }
                    m.groups[3] != null -> {
                        addStyle(SpanStyle(color = palette.syntaxConstant), start, end)
                    }
                    m.groups[4] != null -> {
                        addStyle(SpanStyle(color = palette.syntaxPrimitive), start, end)
                    }
                    m.groups[5] != null -> {
                        val w = m.groupValues[5]
                        if (w in commonKeywords) {
                            addStyle(SpanStyle(color = palette.syntaxKeyword, fontWeight = FontWeight.Medium), start, end)
                        } else {
                            addStyle(SpanStyle(color = palette.syntaxType), start, end)
                        }
                    }
                    m.groups[6] != null -> {
                        val w = m.groupValues[6]
                        if (w in commonKeywords) {
                            addStyle(SpanStyle(color = palette.syntaxKeyword, fontWeight = FontWeight.Medium), start, end)
                        }
                    }
                }
            }
        }
    }
}
