package com.example.terminal

import android.os.Build
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.io.BufferedReader
import java.io.File
import java.io.InputStreamReader
import java.util.UUID

data class TerminalLine(
    val id: Long,
    val raw: String,
    val isCommand: Boolean = false,
    val isError: Boolean = false
)

data class TerminalTabState(
    val id: String = UUID.randomUUID().toString().take(8),
    val title: String,
    val workingDir: String,
    val lines: List<TerminalLine> = emptyList(),
    val isRunning: Boolean = false,
    val history: List<String> = emptyList(),
    val historyIndex: Int = -1,
    val lastExitCode: Int? = null
)

/**
 * Real Android shell execution manager (no root required, no simulated commands).
 * Runs user commands via ProcessBuilder("sh") scoped to the tab's working directory,
 * captures stdout/stderr streams live, supports interruption, history, and ANSI colors.
 */
class TerminalManager(private val scope: CoroutineScope) {

    private val _tabs = MutableStateFlow<List<TerminalTabState>>(emptyList())
    val tabs: StateFlow<List<TerminalTabState>> = _tabs.asStateFlow()

    private val _activeTabId = MutableStateFlow<String?>(null)
    val activeTabId: StateFlow<String?> = _activeTabId.asStateFlow()

    private val runningProcesses = mutableMapOf<String, Process>()
    private val runningJobs = mutableMapOf<String, Job>()
    private var lineSeq = 1L

    fun ensureDefaultTab(workingDir: String) {
        if (_tabs.value.isEmpty()) {
            createTab(workingDir)
        }
    }

    fun createTab(workingDir: String): String {
        val index = _tabs.value.size + 1
        val dir = if (File(workingDir).isDirectory) workingDir else "/"
        val tab = TerminalTabState(
            title = "sh $index",
            workingDir = dir,
            lines = listOf(
                TerminalLine(lineSeq++, "Arcode Shell (Android local sh • non-root)"),
                TerminalLine(lineSeq++, "cwd: $dir")
            )
        )
        _tabs.update { it + tab }
        _activeTabId.value = tab.id
        return tab.id
    }

    fun selectTab(tabId: String) {
        _activeTabId.value = tabId
    }

    fun closeTab(tabId: String) {
        interrupt(tabId)
        _tabs.update { list -> list.filterNot { it.id == tabId } }
        if (_activeTabId.value == tabId) {
            _activeTabId.value = _tabs.value.lastOrNull()?.id
        }
    }

    fun clearTab(tabId: String) {
        _tabs.update { list ->
            list.map { if (it.id == tabId) it.copy(lines = emptyList()) else it }
        }
    }

    fun setWorkingDir(tabId: String, path: String) {
        val f = File(path)
        if (!f.isDirectory) return
        _tabs.update { list ->
            list.map { if (it.id == tabId) it.copy(workingDir = f.canonicalPath) else it }
        }
    }

    fun interrupt(tabId: String) {
        runningProcesses.remove(tabId)?.let { proc ->
            runCatching {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    proc.destroyForcibly()
                } else {
                    proc.destroy()
                }
            }
        }
        runningJobs.remove(tabId)?.cancel()
        appendLine(tabId, "^C (interrupted)", isError = true)
        updateTab(tabId) { it.copy(isRunning = false) }
    }

    fun historyUp(tabId: String): String? {
        val tab = _tabs.value.firstOrNull { it.id == tabId } ?: return null
        if (tab.history.isEmpty()) return null
        val nextIdx = (tab.historyIndex + 1).coerceAtMost(tab.history.lastIndex)
        updateTab(tabId) { it.copy(historyIndex = nextIdx) }
        return tab.history[tab.history.lastIndex - nextIdx]
    }

    fun historyDown(tabId: String): String? {
        val tab = _tabs.value.firstOrNull { it.id == tabId } ?: return null
        if (tab.historyIndex <= 0) {
            updateTab(tabId) { it.copy(historyIndex = -1) }
            return ""
        }
        val nextIdx = tab.historyIndex - 1
        updateTab(tabId) { it.copy(historyIndex = nextIdx) }
        return tab.history[tab.history.lastIndex - nextIdx]
    }

    fun runCommand(tabId: String, rawCommand: String) {
        val cmd = rawCommand.trim()
        if (cmd.isEmpty()) return
        val tab = _tabs.value.firstOrNull { it.id == tabId } ?: return

        appendLine(tabId, "$ $cmd", isCommand = true)
        updateTab(tabId) {
            it.copy(
                history = (it.history + cmd).takeLast(100),
                historyIndex = -1
            )
        }

        if (cmd == "clear") {
            clearTab(tabId)
            return
        }

        // Handle `cd` locally so the persistent working directory updates across commands
        if (cmd == "cd" || cmd.startsWith("cd ")) {
            val arg = cmd.removePrefix("cd").trim()
            val target = if (arg.isEmpty() || arg == "~") {
                File(tab.workingDir)
            } else if (arg.startsWith("/")) {
                File(arg)
            } else {
                File(tab.workingDir, arg)
            }
            val resolved = runCatching { target.canonicalFile }.getOrNull()
            if (resolved != null && resolved.isDirectory && resolved.canRead()) {
                updateTab(tabId) { it.copy(workingDir = resolved.path, lastExitCode = 0) }
            } else {
                appendLine(tabId, "cd: ${arg.ifEmpty { "." }}: No such accessible directory", isError = true)
                updateTab(tabId) { it.copy(lastExitCode = 1) }
            }
            return
        }

        interruptIfRunning(tabId)
        updateTab(tabId) { it.copy(isRunning = true, lastExitCode = null) }

        val job = scope.launch(Dispatchers.IO) {
            try {
                val shPath = if (File("/system/bin/sh").exists()) "/system/bin/sh" else "sh"
                val pb = ProcessBuilder(shPath, "-c", cmd)
                    .directory(File(tab.workingDir).takeIf { it.isDirectory })
                    .redirectErrorStream(true)
                val env = pb.environment()
                env["TERM"] = "xterm-256color"
                env["PWD"] = tab.workingDir

                val proc = pb.start()
                runningProcesses[tabId] = proc
                BufferedReader(InputStreamReader(proc.inputStream, Charsets.UTF_8)).use { reader ->
                    var line: String? = null
                    while (isActive && reader.readLine().also { line = it } != null) {
                        appendLine(tabId, line!!)
                    }
                }
                val code = proc.waitFor()
                if (code != 0) {
                    appendLine(tabId, "[exit $code]", isError = true)
                }
                updateTab(tabId) { it.copy(isRunning = false, lastExitCode = code) }
            } catch (e: Exception) {
                if (isActive) {
                    appendLine(tabId, "error: ${e.message ?: "Execution failed"}", isError = true)
                }
                updateTab(tabId) { it.copy(isRunning = false, lastExitCode = -1) }
            } finally {
                runningProcesses.remove(tabId)
                runningJobs.remove(tabId)
            }
        }
        runningJobs[tabId] = job
    }

    private fun interruptIfRunning(tabId: String) {
        runningProcesses.remove(tabId)?.let { proc ->
            runCatching { proc.destroy() }
        }
        runningJobs.remove(tabId)?.cancel()
    }

    private fun appendLine(
        tabId: String,
        text: String,
        isCommand: Boolean = false,
        isError: Boolean = false
    ) {
        val line = TerminalLine(lineSeq++, text, isCommand = isCommand, isError = isError)
        _tabs.update { list ->
            list.map {
                if (it.id == tabId) {
                    val next = (it.lines + line).takeLast(MAX_SCROLLBACK_LINES)
                    it.copy(lines = next)
                } else it
            }
        }
    }

    private fun updateTab(tabId: String, transform: (TerminalTabState) -> TerminalTabState) {
        _tabs.update { list -> list.map { if (it.id == tabId) transform(it) else it } }
    }

    companion object {
        private const val MAX_SCROLLBACK_LINES = 800
    }
}

/**
 * Parses ANSI SGR escape sequences into Compose AnnotatedString spans.
 */
object AnsiParser {
    private val ansiRegex = Regex("""\u001B\[([0-9;]*)m""")

    private val basicColors = arrayOf(
        Color(0xFF4B5263), // 30 black/gray
        Color(0xFFE06C75), // 31 red
        Color(0xFF98C379), // 32 green
        Color(0xFFE5C07B), // 33 yellow
        Color(0xFF61AFEF), // 34 blue
        Color(0xFFC678DD), // 35 magenta
        Color(0xFF56B6C2), // 36 cyan
        Color(0xFFABB2BF)  // 37 white
    )

    private val brightColors = arrayOf(
        Color(0xFF7F848E),
        Color(0xFFFF6B6B),
        Color(0xFFA6E3A1),
        Color(0xFFF9E2AF),
        Color(0xFF89B4FA),
        Color(0xFFCBA6F7),
        Color(0xFF94E2D5),
        Color(0xFFF5F5F5)
    )

    fun parse(input: String, defaultColor: Color): AnnotatedString = buildAnnotatedString {
        var cursor = 0
        var currentColor = defaultColor
        var isBold = false

        for (match in ansiRegex.findAll(input)) {
            if (match.range.first > cursor) {
                val seg = input.substring(cursor, match.range.first)
                pushStyle(
                    SpanStyle(
                        color = currentColor,
                        fontWeight = if (isBold) FontWeight.Bold else FontWeight.Normal
                    )
                )
                append(seg)
                pop()
            }
            val codes = match.groupValues[1].split(';').mapNotNull { it.toIntOrNull() }
            if (codes.isEmpty()) {
                currentColor = defaultColor
                isBold = false
            } else {
                for (code in codes) {
                    when (code) {
                        0 -> {
                            currentColor = defaultColor
                            isBold = false
                        }
                        1 -> isBold = true
                        22 -> isBold = false
                        39 -> currentColor = defaultColor
                        in 30..37 -> currentColor = basicColors[code - 30]
                        in 90..97 -> currentColor = brightColors[code - 90]
                    }
                }
            }
            cursor = match.range.last + 1
        }
        if (cursor < input.length) {
            pushStyle(
                SpanStyle(
                    color = currentColor,
                    fontWeight = if (isBold) FontWeight.Bold else FontWeight.Normal
                )
            )
            append(input.substring(cursor))
            pop()
        }
    }
}
