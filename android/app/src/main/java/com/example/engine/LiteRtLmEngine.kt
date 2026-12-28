package com.example.engine

import android.content.Context
import com.google.ai.edge.litertlm.Backend
import com.google.ai.edge.litertlm.Contents
import com.google.ai.edge.litertlm.Conversation
import com.google.ai.edge.litertlm.ConversationConfig
import com.google.ai.edge.litertlm.Engine
import com.google.ai.edge.litertlm.EngineConfig
import com.google.ai.edge.litertlm.LogSeverity
import com.google.ai.edge.litertlm.SamplerConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import java.io.File
import java.util.concurrent.Executors

enum class LocalEnginePhase { IDLE, LOADING, READY, BUSY, ERROR }

data class LocalEngineStatus(
    val phase: LocalEnginePhase = LocalEnginePhase.IDLE,
    val loadedModelPath: String = "",
    val loadedModelName: String = "",
    val activeBackend: String = "",
    val detail: String = "No offline model loaded."
)

/**
 * On-device LiteRT-LM inference engine adhering strictly to Google AI Edge Android lifecycle rules:
 * - Single-thread background executor owns Engine and Conversation
 * - Never initializes on the main thread
 * - Stores Engine only after initialize() returns (never closes a failed Engine)
 * - Cancels streaming reply before closing Conversation then Engine, each exactly once
 * - Automatically falls back from GPU to CPU if OpenCL/GPU backend is unsupported on the device
 * - Dedicated scope independent of viewModelScope so shutdown closes native resources cleanly
 */
class LiteRtLmEngine(private val context: Context) {

    private val executor = Executors.newSingleThreadExecutor { r ->
        Thread(r, "arcode-litertlm").apply { isDaemon = true }
    }
    private val dispatcher = executor.asCoroutineDispatcher()
    private val scope = CoroutineScope(SupervisorJob() + dispatcher)
    private val mutex = Mutex()

    private var engine: Engine? = null
    private var conversation: Conversation? = null
    private var activeSessionKey: String = ""
    private var activeSystemInstruction: String = ""
    @Volatile
    private var cancelRequested = false

    private val _status = MutableStateFlow(LocalEngineStatus())
    val status: StateFlow<LocalEngineStatus> = _status.asStateFlow()

    suspend fun loadModel(
        modelPath: String,
        modelDisplayName: String,
        preferGpu: Boolean,
        systemInstruction: String
    ): Result<String> = withContext(dispatcher) {
        mutex.withLock {
            val file = File(modelPath)
            if (!file.exists() || !file.isFile || file.length() < 1024L * 1024L) {
                val msg = "Offline model file missing or invalid: ${file.name}"
                _status.value = LocalEngineStatus(LocalEnginePhase.ERROR, detail = msg)
                return@withContext Result.failure(IllegalStateException(msg))
            }

            // Already loaded with same path
            val currentEngine = engine
            if (currentEngine != null &&
                _status.value.loadedModelPath == modelPath &&
                _status.value.phase in setOf(LocalEnginePhase.READY, LocalEnginePhase.BUSY)
            ) {
                return@withContext Result.success(_status.value.activeBackend)
            }

            releaseLocked()
            _status.value = LocalEngineStatus(
                phase = LocalEnginePhase.LOADING,
                loadedModelPath = modelPath,
                loadedModelName = modelDisplayName,
                detail = "Loading ${file.name} on device..."
            )

            runCatching { Engine.setNativeMinLogSeverity(LogSeverity.ERROR) }

            val backendsToTry = if (preferGpu) {
                listOf("GPU" to Backend.GPU(), "CPU" to Backend.CPU())
            } else {
                listOf("CPU" to Backend.CPU())
            }

            var lastError: Throwable? = null
            for ((label, backend) in backendsToTry) {
                try {
                    val config = EngineConfig(
                        modelPath = file.absolutePath,
                        backend = backend,
                        cacheDir = context.cacheDir.path
                    )
                    val candidate = Engine(config)
                    // Only store into `engine` AFTER initialize() completes without throwing!
                    candidate.initialize()
                    engine = candidate
                    conversation = candidate.createConversation(
                        ConversationConfig(
                            systemInstruction = Contents.of(systemInstruction),
                            samplerConfig = SamplerConfig(topK = 40, topP = 0.92, temperature = 0.4)
                        )
                    )
                    activeSystemInstruction = systemInstruction
                    activeSessionKey = ""
                    val fallbackNote = if (preferGpu && label == "CPU") " (GPU unavailable, using CPU)" else ""
                    _status.value = LocalEngineStatus(
                        phase = LocalEnginePhase.READY,
                        loadedModelPath = file.absolutePath,
                        loadedModelName = modelDisplayName,
                        activeBackend = label,
                        detail = "Ready on $label$fallbackNote"
                    )
                    return@withContext Result.success(label)
                } catch (t: Throwable) {
                    lastError = t
                    // Do NOT close candidate if initialize() threw per LiteRT-LM docs
                }
            }

            val errMsg = lastError?.message ?: "Failed to initialize LiteRT-LM engine."
            _status.value = LocalEngineStatus(
                phase = LocalEnginePhase.ERROR,
                loadedModelPath = "",
                loadedModelName = modelDisplayName,
                detail = errMsg
            )
            Result.failure(lastError ?: IllegalStateException(errMsg))
        }
    }

    fun streamChat(
        modelPath: String,
        modelDisplayName: String,
        preferGpu: Boolean,
        sessionId: String,
        systemPrompt: String,
        priorHistory: List<EngineMessage>,
        latestUserPrompt: String
    ): Flow<AiStreamEvent> = channelFlow {
        cancelRequested = false

        val loaded = loadModel(modelPath, modelDisplayName, preferGpu, systemPrompt)
        if (loaded.isFailure) {
            val msg = loaded.exceptionOrNull()?.message ?: "Local model not ready."
            send(AiStreamEvent.Error(msg, kind = AiErrorKind.LOCAL_UNREADY))
            return@channelFlow
        }

        withContext(dispatcher) {
            mutex.withLock {
                val eng = engine
                if (eng == null) {
                    send(AiStreamEvent.Error("Local AI engine is not loaded.", kind = AiErrorKind.LOCAL_UNREADY))
                    return@withLock
                }

                // Rebuild conversation when switching sessions or entering local mode mid-session
                val needNewConv = conversation == null || activeSessionKey != sessionId || activeSystemInstruction != systemPrompt
                var promptToSend = latestUserPrompt
                if (needNewConv) {
                    runCatching { conversation?.close() }
                    conversation = null
                    conversation = eng.createConversation(
                        ConversationConfig(
                            systemInstruction = Contents.of(systemPrompt),
                            samplerConfig = SamplerConfig(topK = 40, topP = 0.92, temperature = 0.4)
                        )
                    )
                    activeSessionKey = sessionId
                    activeSystemInstruction = systemPrompt
                    if (priorHistory.isNotEmpty()) {
                        val transcript = priorHistory.takeLast(8).joinToString("\n\n") { m ->
                            val roleLabel = if (m.role == "assistant") "Assistant" else "User"
                            "$roleLabel: ${m.content.take(700)}"
                        }
                        promptToSend = "Previous conversation context (continue seamlessly):\n$transcript\n\nUser: $latestUserPrompt"
                    }
                }

                val conv = checkNotNull(conversation)
                _status.update { it.copy(phase = LocalEnginePhase.BUSY, detail = "Generating on ${it.activeBackend}...") }
                var generatedChars = 0
                try {
                    conv.sendMessageAsync(promptToSend).collect { piece ->
                        if (cancelRequested) {
                            runCatching { conv.cancelProcess() }
                            throw CancellationException("Stopped by user")
                        }
                        val chunk = piece.toString()
                        if (chunk.isNotEmpty()) {
                            generatedChars += chunk.length
                            send(AiStreamEvent.Delta(chunk))
                        }
                    }
                    val estOut = (generatedChars / 4).coerceAtLeast(1)
                    val estIn = (promptToSend.length / 4).coerceAtLeast(1)
                    send(AiStreamEvent.Usage(estIn, estOut))
                    send(AiStreamEvent.Done("stop"))
                } catch (_: CancellationException) {
                    runCatching { conv.cancelProcess() }
                    send(AiStreamEvent.Done("stopped"))
                } catch (e: Throwable) {
                    send(AiStreamEvent.Error(e.message ?: "Local inference error", kind = AiErrorKind.LOCAL_UNREADY))
                } finally {
                    _status.update {
                        if (engine != null) {
                            it.copy(phase = LocalEnginePhase.READY, detail = "Ready on ${it.activeBackend}")
                        } else it
                    }
                }
            }
        }
    }

    fun cancelActive() {
        cancelRequested = true
        scope.launch {
            runCatching { conversation?.cancelProcess() }
        }
    }

    private suspend fun releaseLocked() {
        _status.update { it.copy(phase = LocalEnginePhase.IDLE, detail = "Releasing engine...") }
        var tries = 0
        while (_status.value.phase == LocalEnginePhase.BUSY && tries < 20) {
            runCatching { conversation?.cancelProcess() }
            delay(100)
            tries++
        }
        conversation?.let { conv ->
            runCatching { conv.close() }
        }
        conversation = null
        engine?.let { eng ->
            runCatching { eng.close() }
        }
        engine = null
        activeSessionKey = ""
        activeSystemInstruction = ""
        _status.value = LocalEngineStatus(LocalEnginePhase.IDLE, detail = "No offline model loaded.")
    }

    fun unload() {
        scope.launch {
            mutex.withLock { releaseLocked() }
        }
    }

    fun shutdown() {
        cancelRequested = true
        scope.launch {
            mutex.withLock { releaseLocked() }
            executor.shutdown()
        }.invokeOnCompletion { scope.cancel() }
    }
}
