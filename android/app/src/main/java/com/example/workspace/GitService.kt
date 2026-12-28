package com.example.workspace

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.eclipse.jgit.api.Git
import org.eclipse.jgit.diff.DiffFormatter
import org.eclipse.jgit.lib.ObjectId
import org.eclipse.jgit.revwalk.RevWalk
import org.eclipse.jgit.transport.UsernamePasswordCredentialsProvider
import org.eclipse.jgit.treewalk.CanonicalTreeParser
import org.eclipse.jgit.treewalk.FileTreeIterator
import java.io.ByteArrayOutputStream
import java.io.File

data class GitFileStatus(
    val path: String,
    val status: String, // modified | added | deleted | untracked | staged
    val isStaged: Boolean
)

data class GitCommitItem(
    val hash: String,
    val shortHash: String,
    val message: String,
    val author: String,
    val timeMillis: Long
)

data class GitRepoSnapshot(
    val isRepo: Boolean = false,
    val branch: String = "",
    val branches: List<String> = emptyList(),
    val files: List<GitFileStatus> = emptyList(),
    val commits: List<GitCommitItem> = emptyList(),
    val error: String = ""
)

/**
 * Real JGit repository engine for Android (minSdk 24 compatible, zero native binary required).
 */
class GitService {

    private fun credentials(token: String): UsernamePasswordCredentialsProvider? =
        if (token.isNotBlank()) UsernamePasswordCredentialsProvider("x-access-token", token) else null

    suspend fun inspect(repoDir: File): GitRepoSnapshot = withContext(Dispatchers.IO) {
        val gitDir = File(repoDir, ".git")
        if (!gitDir.exists()) return@withContext GitRepoSnapshot(isRepo = false)
        runCatching {
            Git.open(repoDir).use { git ->
                val status = git.status().call()
                val branch = git.repository.branch.orEmpty()
                val branches = git.branchList().call().map {
                    it.name.removePrefix("refs/heads/")
                }.sorted()
                val fileItems = mutableListOf<GitFileStatus>()
                status.added.forEach { fileItems.add(GitFileStatus(it, "added", true)) }
                status.changed.forEach { fileItems.add(GitFileStatus(it, "staged", true)) }
                status.removed.forEach { fileItems.add(GitFileStatus(it, "deleted", true)) }
                status.modified.forEach { fileItems.add(GitFileStatus(it, "modified", false)) }
                status.missing.forEach { fileItems.add(GitFileStatus(it, "deleted", false)) }
                status.untracked.forEach { fileItems.add(GitFileStatus(it, "untracked", false)) }

                val commits = mutableListOf<GitCommitItem>()
                runCatching {
                    git.log().setMaxCount(30).call().forEach { c ->
                        commits.add(
                            GitCommitItem(
                                hash = c.name,
                                shortHash = c.name.take(7),
                                message = c.shortMessage,
                                author = c.authorIdent?.name.orEmpty(),
                                timeMillis = c.commitTime * 1000L
                            )
                        )
                    }
                }
                GitRepoSnapshot(
                    isRepo = true,
                    branch = branch,
                    branches = branches,
                    files = fileItems.sortedBy { it.path },
                    commits = commits
                )
            }
        }.getOrElse {
            GitRepoSnapshot(isRepo = false, error = it.message ?: "Failed to read Git repo")
        }
    }

    suspend fun initRepo(repoDir: File): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            Git.init().setDirectory(repoDir).call().use { }
        }
    }

    suspend fun cloneRepo(url: String, targetDir: File, token: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                val cmd = Git.cloneRepository()
                    .setURI(url.trim())
                    .setDirectory(targetDir)
                credentials(token)?.let { cmd.setCredentialsProvider(it) }
                cmd.call().use { }
            }
        }

    suspend fun stage(repoDir: File, path: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            Git.open(repoDir).use { git -> git.add().addFilepattern(path).call(); Unit }
        }
    }

    suspend fun stageAll(repoDir: File): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            Git.open(repoDir).use { git ->
                git.add().addFilepattern(".").call()
                git.add().setUpdate(true).addFilepattern(".").call()
                Unit
            }
        }
    }

    suspend fun unstage(repoDir: File, path: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            Git.open(repoDir).use { git -> git.reset().addPath(path).call(); Unit }
        }
    }

    suspend fun commit(repoDir: File, message: String, authorName: String, authorEmail: String): Result<String> =
        withContext(Dispatchers.IO) {
            runCatching {
                Git.open(repoDir).use { git ->
                    val rev = git.commit()
                        .setMessage(message.trim())
                        .setAuthor(authorName.ifBlank { "Arcode User" }, authorEmail.ifBlank { "user@arcode.local" })
                        .call()
                    rev.name.take(7)
                }
            }
        }

    suspend fun createBranch(repoDir: File, name: String, checkout: Boolean = true): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                Git.open(repoDir).use { git ->
                    if (checkout) {
                        git.checkout().setCreateBranch(true).setName(name.trim()).call()
                    } else {
                        git.branchCreate().setName(name.trim()).call()
                    }
                    Unit
                }
            }
        }

    suspend fun switchBranch(repoDir: File, name: String): Result<Unit> =
        withContext(Dispatchers.IO) {
            runCatching {
                Git.open(repoDir).use { git ->
                    git.checkout().setName(name.trim()).call()
                    Unit
                }
            }
        }

    suspend fun pull(repoDir: File, token: String): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            Git.open(repoDir).use { git ->
                val cmd = git.pull()
                credentials(token)?.let { cmd.setCredentialsProvider(it) }
                val res = cmd.call()
                if (res.isSuccessful) "Pull succeeded" else "Pull finished with conflicts"
            }
        }
    }

    suspend fun push(repoDir: File, token: String): Result<String> = withContext(Dispatchers.IO) {
        runCatching {
            Git.open(repoDir).use { git ->
                val cmd = git.push()
                credentials(token)?.let { cmd.setCredentialsProvider(it) }
                cmd.call()
                "Push completed"
            }
        }
    }

    suspend fun restoreFile(repoDir: File, path: String): Result<Unit> = withContext(Dispatchers.IO) {
        runCatching {
            Git.open(repoDir).use { git ->
                git.checkout().addPath(path).call()
                Unit
            }
        }
    }

    suspend fun diffFilePair(repoDir: File, relativePath: String): Pair<String, String> =
        withContext(Dispatchers.IO) {
            val workingFile = File(repoDir, relativePath)
            val newContent = if (workingFile.isFile) runCatching { workingFile.readText() }.getOrDefault("") else ""
            val oldContent = runCatching {
                Git.open(repoDir).use { git ->
                    val repo = git.repository
                    val headId: ObjectId = repo.resolve("HEAD") ?: return@use ""
                    RevWalk(repo).use { revWalk ->
                        val commit = revWalk.parseCommit(headId)
                        val treeWalk = org.eclipse.jgit.treewalk.TreeWalk.forPath(repo, relativePath, commit.tree)
                            ?: return@use ""
                        val loader = repo.open(treeWalk.getObjectId(0))
                        String(loader.bytes, Charsets.UTF_8)
                    }
                }
            }.getOrDefault("")
            oldContent to newContent
        }

    suspend fun unifiedDiffText(repoDir: File, relativePath: String): String =
        withContext(Dispatchers.IO) {
            runCatching {
                Git.open(repoDir).use { git ->
                    val repo = git.repository
                    val headTreeId = repo.resolve("HEAD^{tree}") ?: return@use "(no commits yet)"
                    val out = ByteArrayOutputStream()
                    DiffFormatter(out).use { df ->
                        df.setRepository(repo)
                        df.pathFilter = org.eclipse.jgit.treewalk.filter.PathFilter.create(relativePath)
                        val oldIter = CanonicalTreeParser().apply {
                            repo.newObjectReader().use { r -> reset(r, headTreeId) }
                        }
                        val newIter = FileTreeIterator(repo)
                        df.scan(oldIter, newIter).forEach { df.format(it) }
                    }
                    out.toString(Charsets.UTF_8.name()).ifBlank { "(no diff against HEAD)" }
                }
            }.getOrElse { "Diff error: ${it.message}" }
        }
}
