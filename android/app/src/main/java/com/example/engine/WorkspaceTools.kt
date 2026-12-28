package com.example.engine

import org.json.JSONObject
import java.io.File

data class ToolExecutionResult(
    val ok: Boolean,
    val output: String,
    val targetPath: String = "",
    val previousContent: String? = null,
    val newContent: String? = null
)

/**
 * Executes AI tool calls safely inside the selected local workspace directory.
 * Blocks all path traversal attempts outside the workspace canonical root.
 */
object WorkspaceTools {

    private fun resolveSafe(rootDir: File, relativePath: String): File? {
        val cleaned = relativePath.trim().removePrefix("./").removePrefix("/")
        val canonicalRoot = rootDir.canonicalFile
        val target = if (cleaned.isEmpty() || cleaned == ".") canonicalRoot else File(canonicalRoot, cleaned).canonicalFile
        val rootPath = canonicalRoot.path
        return if (target.path == rootPath || target.path.startsWith(rootPath + File.separator)) {
            target
        } else {
            null
        }
    }

    fun extractTargetPath(argumentsJson: String): String =
        runCatching { JSONObject(argumentsJson).optString("path", ".") }.getOrDefault(".")

    fun isWriteTool(toolName: String): Boolean =
        toolName == "write_file" || toolName == "edit_file"

    fun execute(rootDir: File, toolName: String, argumentsJson: String): ToolExecutionResult {
        val args = runCatching { JSONObject(argumentsJson) }.getOrElse {
            return ToolExecutionResult(false, "Invalid tool JSON arguments: ${it.message}")
        }
        return when (toolName) {
            "list_files" -> {
                val rel = args.optString("path", ".")
                val dir = resolveSafe(rootDir, rel)
                    ?: return ToolExecutionResult(false, "Blocked: path escapes workspace root.", rel)
                if (!dir.exists()) return ToolExecutionResult(false, "Directory not found: $rel", rel)
                val entries = dir.walkTopDown()
                    .maxDepth(3)
                    .filter { it != dir && !it.path.contains("${File.separator}.git") }
                    .take(200)
                    .map {
                        val r = it.relativeTo(rootDir.canonicalFile).path
                        if (it.isDirectory) "$r/" else "$r (${it.length()}B)"
                    }
                    .toList()
                ToolExecutionResult(
                    ok = true,
                    output = if (entries.isEmpty()) "(empty directory)" else entries.joinToString("\n"),
                    targetPath = rel
                )
            }
            "read_file" -> {
                val rel = args.optString("path")
                val file = resolveSafe(rootDir, rel)
                    ?: return ToolExecutionResult(false, "Blocked: path escapes workspace root.", rel)
                if (!file.exists() || !file.isFile) {
                    return ToolExecutionResult(false, "File not found: $rel", rel)
                }
                if (file.length() > 512_000) {
                    return ToolExecutionResult(false, "File exceeds 512KB tool read limit: $rel", rel)
                }
                val content = file.readText(Charsets.UTF_8)
                ToolExecutionResult(true, content, targetPath = rel)
            }
            "search_files" -> {
                val query = args.optString("query")
                if (query.isBlank()) return ToolExecutionResult(false, "Search query is empty.")
                val matches = mutableListOf<String>()
                rootDir.canonicalFile.walkTopDown()
                    .filter { it.isFile && !it.path.contains("${File.separator}.git") && it.length() < 250_000 }
                    .forEach { file ->
                        if (matches.size >= 80) return@forEach
                        runCatching {
                            file.useLines { seq ->
                                seq.forEachIndexed { idx, line ->
                                    if (matches.size < 80 && line.contains(query, ignoreCase = true)) {
                                        val rel = file.relativeTo(rootDir.canonicalFile).path
                                        matches.add("$rel:${idx + 1}: ${line.trim().take(120)}")
                                    }
                                }
                            }
                        }
                    }
                ToolExecutionResult(
                    ok = true,
                    output = if (matches.isEmpty()) "No matches for '$query'" else matches.joinToString("\n")
                )
            }
            "write_file" -> {
                val rel = args.optString("path")
                val content = args.optString("content")
                val file = resolveSafe(rootDir, rel)
                    ?: return ToolExecutionResult(false, "Blocked: path escapes workspace root.", rel)
                val previous = if (file.exists() && file.isFile) file.readText(Charsets.UTF_8) else ""
                file.parentFile?.mkdirs()
                file.writeText(content, Charsets.UTF_8)
                ToolExecutionResult(
                    ok = true,
                    output = "Wrote ${content.length} chars to $rel",
                    targetPath = rel,
                    previousContent = previous,
                    newContent = content
                )
            }
            "edit_file" -> {
                val rel = args.optString("path")
                val oldText = args.optString("old")
                val newText = args.optString("new")
                val file = resolveSafe(rootDir, rel)
                    ?: return ToolExecutionResult(false, "Blocked: path escapes workspace root.", rel)
                if (!file.exists() || !file.isFile) {
                    return ToolExecutionResult(false, "File not found: $rel", rel)
                }
                val previous = file.readText(Charsets.UTF_8)
                if (!previous.contains(oldText)) {
                    return ToolExecutionResult(false, "Exact target snippet not found in $rel", rel)
                }
                val updated = previous.replaceFirst(oldText, newText)
                file.writeText(updated, Charsets.UTF_8)
                ToolExecutionResult(
                    ok = true,
                    output = "Updated $rel",
                    targetPath = rel,
                    previousContent = previous,
                    newContent = updated
                )
            }
            else -> ToolExecutionResult(false, "Unknown tool: $toolName")
        }
    }
}
