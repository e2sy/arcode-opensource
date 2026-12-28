package com.example.workspace

import android.content.Context
import android.net.Uri
import androidx.documentfile.provider.DocumentFile
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

data class WorkspaceEntry(
    val name: String,
    val relativePath: String,
    val absolutePath: String,
    val isDirectory: Boolean,
    val sizeBytes: Long,
    val lastModified: Long,
    val depth: Int
)

data class SearchHit(
    val relativePath: String,
    val lineNumber: Int,
    val preview: String
)

/**
 * Manages local app workspaces, project creation, real file CRUD,
 * ZIP import/export, project-wide search, and Android SAF folder import.
 */
class WorkspaceManager(private val context: Context) {

    val workspacesRoot: File
        get() = File(context.filesDir, "workspaces").apply { mkdirs() }

    fun ensureDefaultWorkspace(): File {
        val dir = File(workspacesRoot, "welcome-project")
        if (!dir.exists()) {
            createStarterProject("welcome-project")
        }
        return dir
    }

    fun createStarterProject(rawName: String): File {
        val safeName = rawName.trim()
            .replace(Regex("""[^a-zA-Z0-9._\-]"""), "-")
            .trim('-')
            .ifEmpty { "project-${System.currentTimeMillis() % 10000}" }
        val dir = File(workspacesRoot, safeName).apply { mkdirs() }
        val readme = File(dir, "README.md")
        if (!readme.exists()) {
            readme.writeText(
                """# $safeName

Created with **Arcode for Android**.

## Next steps
- Open the **Chat** tab and connect an AI provider or OpenCode server in **Settings → AI Providers**.
- Use the **Files** explorer to add, rename, search, or import ZIP archives.
- Open the **Terminal** tab for real local shell execution.
- Initialize or clone a repository in the **Git** tab.
""".trimIndent()
            )
        }
        val mainFile = File(dir, "src/main.kt")
        if (!mainFile.exists()) {
            mainFile.parentFile?.mkdirs()
            mainFile.writeText(
                """package app

fun main() {
    val greeting = "Hello from Arcode Mobile!"
    println(greeting)
}
""".trimIndent()
            )
        }
        return dir
    }

    fun listTree(rootDir: File, expandedDirs: Set<String>, filter: String = ""): List<WorkspaceEntry> {
        if (!rootDir.exists() || !rootDir.isDirectory) return emptyList()
        val results = mutableListOf<WorkspaceEntry>()
        val query = filter.trim().lowercase()

        fun walk(dir: File, depth: Int) {
            val children = dir.listFiles()
                ?.filter { it.name != ".git" }
                ?.sortedWith(compareBy<File>({ !it.isDirectory }, { it.name.lowercase() }))
                ?: return
            for (f in children) {
                val rel = f.relativeTo(rootDir).path
                val matches = query.isEmpty() || f.name.lowercase().contains(query) || rel.lowercase().contains(query)
                if (query.isEmpty()) {
                    results.add(
                        WorkspaceEntry(
                            name = f.name,
                            relativePath = rel,
                            absolutePath = f.absolutePath,
                            isDirectory = f.isDirectory,
                            sizeBytes = if (f.isFile) f.length() else 0L,
                            lastModified = f.lastModified(),
                            depth = depth
                        )
                    )
                    if (f.isDirectory && expandedDirs.contains(rel)) {
                        walk(f, depth + 1)
                    }
                } else {
                    if (matches && f.isFile) {
                        results.add(
                            WorkspaceEntry(
                                name = f.name,
                                relativePath = rel,
                                absolutePath = f.absolutePath,
                                isDirectory = false,
                                sizeBytes = f.length(),
                                lastModified = f.lastModified(),
                                depth = 0
                            )
                        )
                    }
                    if (f.isDirectory && results.size < 300) {
                        walk(f, depth + 1)
                    }
                }
            }
        }
        walk(rootDir, 0)
        return results
    }

    fun searchAcrossProject(rootDir: File, query: String): List<SearchHit> {
        val q = query.trim()
        if (q.isEmpty() || !rootDir.isDirectory) return emptyList()
        val hits = mutableListOf<SearchHit>()
        rootDir.walkTopDown()
            .filter {
                it.isFile &&
                    !it.path.contains("${File.separator}.git") &&
                    it.length() < 400_000 &&
                    !isBinaryFile(it)
            }
            .forEach { file ->
                if (hits.size >= 150) return@forEach
                runCatching {
                    file.useLines { seq ->
                        seq.forEachIndexed { idx, line ->
                            if (hits.size < 150 && line.contains(q, ignoreCase = true)) {
                                hits.add(
                                    SearchHit(
                                        relativePath = file.relativeTo(rootDir).path,
                                        lineNumber = idx + 1,
                                        preview = line.trim().take(140)
                                    )
                                )
                            }
                        }
                    }
                }
            }
        return hits
    }

    fun createFile(rootDir: File, relativePath: String): Result<File> = runCatching {
        val f = safeChild(rootDir, relativePath)
        f.parentFile?.mkdirs()
        if (!f.exists()) f.createNewFile()
        f
    }

    fun createFolder(rootDir: File, relativePath: String): Result<File> = runCatching {
        val f = safeChild(rootDir, relativePath)
        if (!f.exists() && !f.mkdirs()) error("Could not create folder $relativePath")
        f
    }

    fun rename(rootDir: File, relativePath: String, newName: String): Result<File> = runCatching {
        val cleanNew = newName.trim()
        require(cleanNew.isNotEmpty() && !cleanNew.contains('/') && !cleanNew.contains('\\')) {
            "Invalid name"
        }
        val src = safeChild(rootDir, relativePath)
        val dst = File(src.parentFile, cleanNew)
        if (!src.renameTo(dst)) error("Rename failed")
        dst
    }

    fun delete(rootDir: File, relativePath: String): Result<Unit> = runCatching {
        val target = safeChild(rootDir, relativePath)
        if (!target.deleteRecursively()) error("Delete failed")
    }

    fun copy(rootDir: File, srcRel: String, destDirRel: String): Result<File> = runCatching {
        val src = safeChild(rootDir, srcRel)
        val destDir = if (destDirRel.isBlank() || destDirRel == ".") rootDir else safeChild(rootDir, destDirRel)
        var target = File(destDir, src.name)
        if (target.canonicalPath == src.canonicalPath) {
            target = File(destDir, "copy_${src.name}")
        }
        src.copyRecursively(target, overwrite = true)
        target
    }

    fun move(rootDir: File, srcRel: String, destDirRel: String): Result<File> = runCatching {
        val src = safeChild(rootDir, srcRel)
        val destDir = if (destDirRel.isBlank() || destDirRel == ".") rootDir else safeChild(rootDir, destDirRel)
        destDir.mkdirs()
        val target = File(destDir, src.name)
        if (!src.renameTo(target)) {
            src.copyRecursively(target, overwrite = true)
            src.deleteRecursively()
        }
        target
    }

    fun importZipInto(uri: Uri, targetDir: File): Result<Int> = runCatching {
        val input = context.contentResolver.openInputStream(uri) ?: error("Unable to open ZIP stream")
        val canonicalTarget = targetDir.canonicalFile
        var count = 0
        ZipInputStream(input).use { zis ->
            var entry: ZipEntry?
            while (zis.nextEntry.also { entry = it } != null) {
                val e = entry!!
                val outFile = File(canonicalTarget, e.name).canonicalFile
                // Zip Slip protection
                if (!outFile.path.startsWith(canonicalTarget.path + File.separator)) {
                    throw SecurityException("Blocked unsafe ZIP entry: ${e.name}")
                }
                if (e.isDirectory) {
                    outFile.mkdirs()
                } else {
                    outFile.parentFile?.mkdirs()
                    FileOutputStream(outFile).use { fos -> zis.copyTo(fos) }
                    count++
                }
                zis.closeEntry()
            }
        }
        count
    }

    fun exportWorkspaceToZip(rootDir: File, outputUri: Uri): Result<Int> = runCatching {
        val out = context.contentResolver.openOutputStream(outputUri) ?: error("Unable to open export URI")
        var count = 0
        ZipOutputStream(out).use { zos ->
            rootDir.walkTopDown()
                .filter { it.isFile && !it.path.contains("${File.separator}.git${File.separator}") }
                .forEach { file ->
                    val entryName = file.relativeTo(rootDir).path.replace(File.separatorChar, '/')
                    zos.putNextEntry(ZipEntry(entryName))
                    FileInputStream(file).use { it.copyTo(zos) }
                    zos.closeEntry()
                    count++
                }
        }
        count
    }

    fun importSafFolder(treeUri: Uri): Result<File> = runCatching {
        val doc = DocumentFile.fromTreeUri(context, treeUri) ?: error("Cannot access selected folder")
        val name = (doc.name ?: "imported-project")
            .replace(Regex("""[^a-zA-Z0-9._\-]"""), "-")
            .ifEmpty { "imported-project" }
        val target = File(workspacesRoot, name).apply { mkdirs() }
        var filesCopied = 0
        fun copyDoc(current: DocumentFile, dest: File) {
            if (filesCopied >= 500) return
            for (child in current.listFiles()) {
                val childName = child.name ?: continue
                if (childName == ".git" || childName == "node_modules" || childName == "build") continue
                if (child.isDirectory) {
                    val sub = File(dest, childName).apply { mkdirs() }
                    copyDoc(child, sub)
                } else if (child.isFile) {
                    val outFile = File(dest, childName)
                    context.contentResolver.openInputStream(child.uri)?.use { input ->
                        FileOutputStream(outFile).use { output -> input.copyTo(output) }
                        filesCopied++
                    }
                }
            }
        }
        copyDoc(doc, target)
        target
    }

    fun clearAppCache(): Long {
        var freed = 0L
        context.cacheDir.walkBottomUp().forEach {
            if (it.isFile) {
                freed += it.length()
                it.delete()
            }
        }
        return freed
    }

    private fun safeChild(rootDir: File, relativePath: String): File {
        val root = rootDir.canonicalFile
        val child = File(root, relativePath.trim().removePrefix("/")).canonicalFile
        if (child.path != root.path && !child.path.startsWith(root.path + File.separator)) {
            throw SecurityException("Path escapes workspace root")
        }
        return child
    }

    companion object {
        private val binaryExtensions = setOf(
            "png", "jpg", "jpeg", "gif", "webp", "bmp", "ico",
            "pdf", "docx", "xlsx", "pptx", "zip", "tar", "gz",
            "jar", "apk", "so", "wasm", "ttf", "otf", "woff", "woff2",
            "mp3", "mp4", "aac", "wav"
        )

        fun isBinaryFile(file: File): Boolean =
            file.extension.lowercase() in binaryExtensions
    }
}
