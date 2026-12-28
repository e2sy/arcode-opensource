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
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Slider
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.example.BuildConfig
import com.example.data.db.ProviderConfigEntity
import com.example.data.prefs.ArcodeSettingsState
import com.example.data.repository.UsageSummary
import com.example.data.security.KeystoreSecretStore
import com.example.engine.ArcodeAgents
import com.example.engine.ConnectionTestResult
import com.example.engine.InstalledLocalModel
import com.example.engine.LocalEndpointStatus
import com.example.engine.LocalEnginePhase
import com.example.engine.LocalEngineStatus
import com.example.engine.LocalModelCatalog
import com.example.engine.LocalModelSpec
import com.example.engine.ModelDownloadProgress
import com.example.engine.OpenCodeHealth
import com.example.ui.theme.ArcodeMonoFamily
import com.example.ui.theme.ArcodeThemes
import com.example.ui.theme.LocalArcodePalette

private enum class SettingsSection(val label: String) {
    APPEARANCE("Themes"),
    PROVIDERS("AI Providers"),
    LOCAL("Local AI"),
    ENGINE("OpenCode Engine"),
    EDITOR("Editor & Term"),
    PERMISSIONS("Permissions"),
    USAGE("Usage Limits"),
    ABOUT("About")
}

@Composable
fun SettingsScreen(
    settings: ArcodeSettingsState,
    providers: List<ProviderConfigEntity>,
    secrets: KeystoreSecretStore,
    providerTestResults: Map<String, ConnectionTestResult>,
    openCodeHealth: OpenCodeHealth?,
    usageSummary: UsageSummary,
    nextResetCountdown: String,
    installedLocalModels: List<InstalledLocalModel>,
    modelDownloadProgress: ModelDownloadProgress,
    localEngineStatus: LocalEngineStatus,
    localEndpoints: List<LocalEndpointStatus>,
    isScanningLocal: Boolean,
    availableStorageBytes: Long,
    initialSectionKey: String? = null,
    onConsumeInitialSection: () -> Unit = {},
    onUpdateSettings: ((ArcodeSettingsState) -> ArcodeSettingsState) -> Unit,
    onSaveProvider: (ProviderConfigEntity, String?) -> Unit,
    onTestProvider: (ProviderConfigEntity) -> Unit,
    onTestOpenCode: (url: String, user: String, pass: String) -> Unit,
    onDownloadLocalModel: (LocalModelSpec) -> Unit,
    onCancelLocalDownload: () -> Unit,
    onImportLocalModel: () -> Unit,
    onActivateLocalModel: (InstalledLocalModel) -> Unit,
    onDeleteLocalModel: (InstalledLocalModel) -> Unit,
    onScanLocalEndpoints: () -> Unit,
    onUseDiscoveredEndpoint: (LocalEndpointStatus, String) -> Unit,
    onResetUsage: () -> Unit,
    onClearCache: () -> Unit,
    onExportSettings: () -> Unit,
    onImportSettings: () -> Unit
) {
    val palette = LocalArcodePalette.current
    val context = LocalContext.current
    var section by remember { mutableStateOf(SettingsSection.APPEARANCE) }
    androidx.compose.runtime.LaunchedEffect(initialSectionKey) {
        if (initialSectionKey == "local") {
            section = SettingsSection.LOCAL
            onConsumeInitialSection()
        }
    }
    var noticeTitle by remember { mutableStateOf<String?>(null) }
    var noticeText by remember { mutableStateOf("") }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(palette.backgroundBase)
    ) {
        // Horizontal section pills matching Arcode settings sidebar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .background(palette.backgroundStrong)
                .horizontalScroll(rememberScrollState())
                .padding(horizontal = 10.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(6.dp)
        ) {
            SettingsSection.entries.forEach { sec ->
                val selected = sec == section
                Surface(
                    shape = RoundedCornerShape(6.dp),
                    color = if (selected) palette.primary.copy(alpha = 0.16f) else palette.surfaceBase,
                    border = BorderStroke(1.dp, if (selected) palette.primary else palette.borderWeak),
                    modifier = Modifier.clickable { section = sec }
                ) {
                    Text(
                        sec.label,
                        fontSize = 12.sp,
                        color = if (selected) palette.primary else palette.textWeak,
                        fontWeight = if (selected) FontWeight.Medium else FontWeight.Normal,
                        modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                    )
                }
            }
        }
        HorizontalDivider(color = palette.borderWeak)

        LazyColumn(
            modifier = Modifier.fillMaxSize().padding(14.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            when (section) {
                SettingsSection.APPEARANCE -> {
                    item {
                        SettingsCard("Color scheme") {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                listOf("system" to "System", "dark" to "Dark", "light" to "Light").forEach { (id, label) ->
                                    val sel = settings.colorSchemeMode == id
                                    Surface(
                                        shape = RoundedCornerShape(6.dp),
                                        color = if (sel) palette.primary else palette.surfaceBase,
                                        border = BorderStroke(1.dp, if (sel) palette.primary else palette.borderWeak),
                                        modifier = Modifier.clickable {
                                            onUpdateSettings { it.copy(colorSchemeMode = id) }
                                        }
                                    ) {
                                        Text(
                                            label,
                                            color = if (sel) palette.onPrimary else palette.textStrong,
                                            fontSize = 12.5.sp,
                                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp)
                                        )
                                    }
                                }
                            }
                        }
                    }
                    item {
                        SettingsCard("All ${ArcodeThemes.all.size} Original Arcode Themes") {
                            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                ArcodeThemes.all.chunked(2).forEach { pair ->
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        pair.forEach { t ->
                                            val sel = settings.themeId == t.id
                                            val swatch = if (palette.isDark) t.dark else t.light
                                            Surface(
                                                shape = RoundedCornerShape(6.dp),
                                                color = swatch.neutral,
                                                border = BorderStroke(
                                                    if (sel) 2.dp else 1.dp,
                                                    if (sel) palette.primary else palette.borderWeak
                                                ),
                                                modifier = Modifier
                                                    .weight(1f)
                                                    .clickable { onUpdateSettings { it.copy(themeId = t.id) } }
                                                    .testTag("theme_card_${t.id}")
                                            ) {
                                                Row(
                                                    modifier = Modifier.padding(10.dp),
                                                    verticalAlignment = Alignment.CenterVertically
                                                ) {
                                                    Box(Modifier.size(12.dp).clip(CircleShape).background(swatch.primary))
                                                    Spacer(Modifier.width(4.dp))
                                                    Box(Modifier.size(10.dp).clip(CircleShape).background(swatch.accent))
                                                    Spacer(Modifier.width(8.dp))
                                                    Text(
                                                        t.name,
                                                        fontSize = 11.5.sp,
                                                        color = swatch.ink,
                                                        maxLines = 1
                                                    )
                                                }
                                            }
                                        }
                                        if (pair.size == 1) Spacer(Modifier.weight(1f))
                                    }
                                }
                            }
                        }
                    }
                    item {
                        SettingsCard("Backup & Cache") {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(onClick = onExportSettings) { Text("Export JSON") }
                                OutlinedButton(onClick = onImportSettings) { Text("Import JSON") }
                                OutlinedButton(onClick = onClearCache) { Text("Clear cache") }
                            }
                        }
                    }
                }

                SettingsSection.PROVIDERS -> {
                    item {
                        Text(
                            "API keys are encrypted on-device with Android Keystore (AES-256-GCM) and excluded from cloud backups.",
                            fontSize = 12.sp,
                            color = palette.textWeak
                        )
                    }
                    providers.forEach { p ->
                        item(key = p.id) {
                            ProviderCard(
                                provider = p,
                                hasSavedKey = secrets.hasSecret(KeystoreSecretStore.providerApiKey(p.id)),
                                isActive = settings.activeProviderId == p.id,
                                testResult = providerTestResults[p.id],
                                onUseProvider = {
                                    onUpdateSettings {
                                        it.copy(
                                            engineMode = "direct",
                                            activeProviderId = p.id,
                                            activeModelId = p.defaultModel.ifBlank { it.activeModelId }
                                        )
                                    }
                                },
                                onSave = onSaveProvider,
                                onTest = { onTestProvider(p) }
                            )
                        }
                    }
                }

                SettingsSection.LOCAL -> {
                    item {
                        SettingsCard("Offline Local AI Mode (LiteRT-LM — No Key or Login)") {
                            val statusColor = when (localEngineStatus.phase) {
                                LocalEnginePhase.READY -> palette.success
                                LocalEnginePhase.BUSY, LocalEnginePhase.LOADING -> palette.primary
                                LocalEnginePhase.ERROR -> palette.error
                                LocalEnginePhase.IDLE -> palette.textWeak
                            }
                            Text(
                                text = "● ${localEngineStatus.phase.name} — ${localEngineStatus.detail}",
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 11.5.sp,
                                color = statusColor
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = "Free device storage: ${LocalModelCatalog.formatBytes(availableStorageBytes)} • Installed: ${installedLocalModels.size} model(s)",
                                fontSize = 11.5.sp,
                                color = palette.textWeak
                            )
                            Spacer(Modifier.height(8.dp))
                            ToggleRow("Auto-switch to Local AI on cloud quota/outage", settings.autoLocalFallback) { v ->
                                onUpdateSettings { it.copy(autoLocalFallback = v) }
                            }
                            Spacer(Modifier.height(6.dp))
                            Text("Inference Backend", fontSize = 12.sp, color = palette.textWeak)
                            Spacer(Modifier.height(4.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                listOf("cpu" to "CPU (Stable)", "gpu" to "GPU (CPU fallback)").forEach { (id, label) ->
                                    val sel = settings.localBackend == id
                                    Surface(
                                        shape = RoundedCornerShape(6.dp),
                                        color = if (sel) palette.primary else palette.surfaceBase,
                                        border = BorderStroke(1.dp, if (sel) palette.primary else palette.borderWeak),
                                        modifier = Modifier.clickable { onUpdateSettings { it.copy(localBackend = id) } }
                                    ) {
                                        Text(
                                            label,
                                            fontSize = 11.5.sp,
                                            color = if (sel) palette.onPrimary else palette.textStrong,
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)
                                        )
                                    }
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            OutlinedButton(
                                onClick = onImportLocalModel,
                                modifier = Modifier.testTag("import_local_model_button")
                            ) {
                                Text("Import local .litertlm / .task file")
                            }
                        }
                    }

                    item {
                        SettingsCard("One-Click Offline Model Download (Hugging Face)") {
                            Text(
                                "Models download directly to app-private storage with resume support — never bundled inside the APK.",
                                fontSize = 11.5.sp,
                                color = palette.textWeak
                            )
                            Spacer(Modifier.height(8.dp))
                            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                LocalModelCatalog.builtIn.forEach { spec ->
                                    val installed = installedLocalModels.firstOrNull { it.id == spec.id }
                                    val dlActive = modelDownloadProgress.modelId == spec.id &&
                                        modelDownloadProgress.state in setOf("downloading", "verifying")
                                    val dlError = modelDownloadProgress.modelId == spec.id &&
                                        modelDownloadProgress.state == "error"
                                    val isActiveModel = settings.activeProviderId == "local_litert" &&
                                        settings.activeModelId == spec.id

                                    Surface(
                                        shape = RoundedCornerShape(6.dp),
                                        color = palette.surfaceBase,
                                        border = BorderStroke(1.dp, if (isActiveModel) palette.primary else palette.borderWeak),
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Row(verticalAlignment = Alignment.CenterVertically) {
                                                Text(
                                                    spec.displayName,
                                                    style = MaterialTheme.typography.titleSmall,
                                                    color = palette.textStrong,
                                                    modifier = Modifier.weight(1f)
                                                )
                                                Box(
                                                    modifier = Modifier
                                                        .clip(RoundedCornerShape(4.dp))
                                                        .background(palette.primary.copy(alpha = 0.14f))
                                                        .padding(horizontal = 6.dp, vertical = 2.dp)
                                                ) {
                                                    Text(spec.badge, fontSize = 9.5.sp, fontFamily = ArcodeMonoFamily, color = palette.primary)
                                                }
                                            }
                                            Text(spec.summary, fontSize = 11.5.sp, color = palette.textWeak)
                                            Text(
                                                "Size: ${LocalModelCatalog.formatBytes(spec.approxSizeBytes)} • Min RAM: ${spec.recommendedRamGb} GB",
                                                fontFamily = ArcodeMonoFamily,
                                                fontSize = 10.5.sp,
                                                color = palette.textWeaker
                                            )
                                            if (dlActive) {
                                                LinearProgressIndicator(
                                                    progress = { modelDownloadProgress.fraction },
                                                    modifier = Modifier.fillMaxWidth().height(6.dp),
                                                    color = palette.primary,
                                                    trackColor = palette.borderWeak
                                                )
                                                val speedText = if (modelDownloadProgress.speedBytesPerSec > 0L) {
                                                    " • ${LocalModelCatalog.formatBytes(modelDownloadProgress.speedBytesPerSec)}/s"
                                                } else ""
                                                Text(
                                                    "${if (modelDownloadProgress.state == "verifying") "Verifying..." else "Downloading:"} ${LocalModelCatalog.formatBytes(modelDownloadProgress.bytesDownloaded)} / ${LocalModelCatalog.formatBytes(modelDownloadProgress.totalBytes)}$speedText",
                                                    fontFamily = ArcodeMonoFamily,
                                                    fontSize = 10.5.sp,
                                                    color = palette.textStrong
                                                )
                                            }
                                            if (dlError && modelDownloadProgress.errorMessage.isNotBlank()) {
                                                Text(
                                                    modelDownloadProgress.errorMessage,
                                                    fontSize = 11.sp,
                                                    color = palette.error
                                                )
                                            }
                                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                                when {
                                                    dlActive -> OutlinedButton(onClick = onCancelLocalDownload) {
                                                        Text("Cancel")
                                                    }
                                                    installed != null -> {
                                                        Button(
                                                            onClick = { onActivateLocalModel(installed) },
                                                            modifier = Modifier.testTag("activate_model_${spec.id}")
                                                        ) {
                                                            Text(if (isActiveModel) "Active" else "Use Offline")
                                                        }
                                                        OutlinedButton(onClick = { onDeleteLocalModel(installed) }) {
                                                            Text("Delete")
                                                        }
                                                    }
                                                    else -> Button(
                                                        onClick = { onDownloadLocalModel(spec) },
                                                        modifier = Modifier.testTag("download_model_${spec.id}")
                                                    ) {
                                                        Text("Download & Setup")
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }

                                // Any custom imported / adb-pushed models
                                installedLocalModels.filter { it.isCustomImport }.forEach { custom ->
                                    Surface(
                                        shape = RoundedCornerShape(6.dp),
                                        color = palette.surfaceBase,
                                        border = BorderStroke(1.dp, palette.borderWeak),
                                        modifier = Modifier.fillMaxWidth()
                                    ) {
                                        Row(
                                            modifier = Modifier.padding(10.dp),
                                            verticalAlignment = Alignment.CenterVertically
                                        ) {
                                            Column(Modifier.weight(1f)) {
                                                Text(custom.displayName, color = palette.textStrong, fontSize = 12.5.sp)
                                                Text(
                                                    "Imported • ${LocalModelCatalog.formatBytes(custom.sizeBytes)}",
                                                    fontFamily = ArcodeMonoFamily,
                                                    fontSize = 10.5.sp,
                                                    color = palette.textWeak
                                                )
                                            }
                                            Button(onClick = { onActivateLocalModel(custom) }) { Text("Use") }
                                            Spacer(Modifier.width(6.dp))
                                            OutlinedButton(onClick = { onDeleteLocalModel(custom) }) { Text("Del") }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    item {
                        var customUrl by remember(settings.localEndpointUrl) { mutableStateOf(settings.localEndpointUrl) }
                        SettingsCard("Ollama, Termux & Localhost Auto-Detection") {
                            Text(
                                "Probes localhost servers (zero cloud quota). Start Termux/Ollama first, then tap Scan:",
                                fontSize = 11.5.sp,
                                color = palette.textWeak
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(
                                "ollama serve  •  opencode serve --hostname 127.0.0.1 --port 4096",
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 10.sp,
                                color = palette.textWeaker
                            )
                            Spacer(Modifier.height(8.dp))
                            OutlinedTextField(
                                value = customUrl,
                                onValueChange = { customUrl = it },
                                label = { Text("Custom Localhost OpenAI-Compat URL") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(Modifier.height(8.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(
                                    onClick = {
                                        onUpdateSettings { it.copy(localEndpointUrl = customUrl.trim()) }
                                        onScanLocalEndpoints()
                                    },
                                    enabled = !isScanningLocal,
                                    modifier = Modifier.testTag("scan_local_endpoints_button")
                                ) {
                                    Text(if (isScanningLocal) "Scanning..." else "Save & Scan Local")
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            if (localEndpoints.isEmpty()) {
                                Text("No scan run yet.", fontSize = 11.5.sp, color = palette.textWeaker)
                            } else {
                                Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    localEndpoints.forEach { ep ->
                                        Surface(
                                            shape = RoundedCornerShape(6.dp),
                                            color = palette.surfaceBase,
                                            border = BorderStroke(1.dp, if (ep.reachable) palette.success.copy(alpha = 0.45f) else palette.borderWeak),
                                            modifier = Modifier.fillMaxWidth()
                                        ) {
                                            Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                                                Row(verticalAlignment = Alignment.CenterVertically) {
                                                    Text(
                                                        "${if (ep.reachable) "●" else "○"} ${ep.label}",
                                                        color = if (ep.reachable) palette.success else palette.textWeak,
                                                        fontWeight = FontWeight.Medium,
                                                        fontSize = 12.sp,
                                                        modifier = Modifier.weight(1f)
                                                    )
                                                    Text(ep.baseUrl, fontFamily = ArcodeMonoFamily, fontSize = 9.5.sp, color = palette.textWeaker)
                                                }
                                                Text(ep.detail, fontFamily = ArcodeMonoFamily, fontSize = 10.5.sp, color = palette.textWeak)
                                                if (ep.reachable && ep.id == "opencode_local") {
                                                    TextButton(onClick = { onUseDiscoveredEndpoint(ep, "") }) {
                                                        Text("Connect OpenCode Server")
                                                    }
                                                } else if (ep.reachable && ep.models.isNotEmpty()) {
                                                    Row(
                                                        modifier = Modifier.horizontalScroll(rememberScrollState()),
                                                        horizontalArrangement = Arrangement.spacedBy(6.dp)
                                                    ) {
                                                        ep.models.take(8).forEach { m ->
                                                            OutlinedButton(onClick = { onUseDiscoveredEndpoint(ep, m) }) {
                                                                Text("Use $m", fontSize = 10.5.sp)
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }

                SettingsSection.ENGINE -> {
                    item {
                        var url by remember(settings.openCodeServerUrl) { mutableStateOf(settings.openCodeServerUrl) }
                        var user by remember(settings.openCodeUsername) { mutableStateOf(settings.openCodeUsername) }
                        var pass by remember { mutableStateOf("") }
                        var ghToken by remember { mutableStateOf("") }

                        SettingsCard("Execution Mode") {
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                listOf("direct" to "Direct API (On-device)", "opencode_server" to "OpenCode Server").forEach { (mode, label) ->
                                    val sel = settings.engineMode == mode
                                    Surface(
                                        shape = RoundedCornerShape(6.dp),
                                        color = if (sel) palette.primary else palette.surfaceBase,
                                        border = BorderStroke(1.dp, if (sel) palette.primary else palette.borderWeak),
                                        modifier = Modifier.clickable { onUpdateSettings { it.copy(engineMode = mode) } }
                                    ) {
                                        Text(
                                            label,
                                            color = if (sel) palette.onPrimary else palette.textStrong,
                                            fontSize = 12.sp,
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp)
                                        )
                                    }
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            Text(
                                "Connect to a local Termux `opencode serve --hostname 127.0.0.1 --port 4096` instance or a private HTTPS OpenCode server. Never displays fake Connected status.",
                                fontSize = 12.sp,
                                color = palette.textWeak
                            )
                            Spacer(Modifier.height(10.dp))
                            OutlinedTextField(value = url, onValueChange = { url = it }, label = { Text("Server URL") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            Spacer(Modifier.height(6.dp))
                            OutlinedTextField(value = user, onValueChange = { user = it }, label = { Text("Basic Auth Username") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            Spacer(Modifier.height(6.dp))
                            OutlinedTextField(
                                value = pass,
                                onValueChange = { pass = it },
                                label = { Text("Password (optional)") },
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(Modifier.height(8.dp))
                            Button(onClick = { onTestOpenCode(url, user, pass) }) {
                                Text("Save & Test OpenCode Server")
                            }
                            openCodeHealth?.let { h ->
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = "${if (h.connected) "● Connected" else "○ Disconnected"} — ${h.detail}",
                                    fontFamily = ArcodeMonoFamily,
                                    fontSize = 11.5.sp,
                                    color = if (h.connected) palette.success else palette.error
                                )
                            }
                        }

                        Spacer(Modifier.height(12.dp))
                        var proxyHost by remember(settings.proxyHost) { mutableStateOf(settings.proxyHost) }
                        var proxyPort by remember(settings.proxyPort) { mutableStateOf(settings.proxyPort.toString()) }

                        SettingsCard("Network / HTTP Proxy") {
                            Text(
                                "Route outbound Direct API requests through a standard HTTP proxy you control (e.g., corporate or local debugging proxy).",
                                fontSize = 12.sp,
                                color = palette.textWeak
                            )
                            Spacer(Modifier.height(6.dp))
                            ToggleRow("Enable HTTP proxy", settings.proxyEnabled) { v ->
                                onUpdateSettings { it.copy(proxyEnabled = v) }
                            }
                            OutlinedTextField(
                                value = proxyHost,
                                onValueChange = { proxyHost = it },
                                label = { Text("Proxy host (e.g. 127.0.0.1)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(Modifier.height(6.dp))
                            OutlinedTextField(
                                value = proxyPort,
                                onValueChange = { proxyPort = it },
                                label = { Text("Proxy port (e.g. 8080)") },
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(Modifier.height(8.dp))
                            Button(
                                onClick = {
                                    onUpdateSettings {
                                        it.copy(
                                            proxyHost = proxyHost.trim(),
                                            proxyPort = (proxyPort.toIntOrNull() ?: 8080).coerceIn(1, 65535)
                                        )
                                    }
                                },
                                modifier = Modifier.testTag("save_proxy_button")
                            ) {
                                Text("Save proxy")
                            }
                        }

                        Spacer(Modifier.height(12.dp))
                        SettingsCard("GitHub Authentication (for Clone / Pull / Push)") {
                            Text(
                                if (secrets.hasSecret(KeystoreSecretStore.GITHUB_TOKEN)) "GitHub token stored securely in Android Keystore."
                                else "Optional personal access token for private repos.",
                                fontSize = 12.sp,
                                color = palette.textWeak
                            )
                            Spacer(Modifier.height(6.dp))
                            OutlinedTextField(
                                value = ghToken,
                                onValueChange = { ghToken = it },
                                label = { Text("GitHub Personal Access Token") },
                                visualTransformation = PasswordVisualTransformation(),
                                singleLine = true,
                                modifier = Modifier.fillMaxWidth()
                            )
                            Spacer(Modifier.height(8.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(onClick = {
                                    secrets.putSecret(KeystoreSecretStore.GITHUB_TOKEN, ghToken.trim())
                                    ghToken = ""
                                }) { Text("Save token") }
                                OutlinedButton(onClick = { secrets.deleteSecret(KeystoreSecretStore.GITHUB_TOKEN) }) {
                                    Text("Clear token")
                                }
                            }
                        }
                    }
                }

                SettingsSection.EDITOR -> {
                    item {
                        SettingsCard("Typography & Editor Preferences") {
                            Text("UI font size: ${settings.uiFontSize.toInt()}sp", color = palette.textStrong, fontSize = 13.sp)
                            Slider(value = settings.uiFontSize, onValueChange = { v -> onUpdateSettings { it.copy(uiFontSize = v) } }, valueRange = 12f..18f)
                            Text("Editor font size: ${settings.editorFontSize.toInt()}sp", color = palette.textStrong, fontSize = 13.sp)
                            Slider(value = settings.editorFontSize, onValueChange = { v -> onUpdateSettings { it.copy(editorFontSize = v) } }, valueRange = 10f..20f)
                            Text("Terminal font size: ${settings.terminalFontSize.toInt()}sp", color = palette.textStrong, fontSize = 13.sp)
                            Slider(value = settings.terminalFontSize, onValueChange = { v -> onUpdateSettings { it.copy(terminalFontSize = v) } }, valueRange = 9f..18f)
                            ToggleRow("Show line numbers", settings.editorLineNumbers) { v -> onUpdateSettings { it.copy(editorLineNumbers = v) } }
                            ToggleRow("Word wrap", settings.editorWordWrap) { v -> onUpdateSettings { it.copy(editorWordWrap = v) } }
                            ToggleRow("Auto-save edits", settings.editorAutoSave) { v -> onUpdateSettings { it.copy(editorAutoSave = v) } }
                            ToggleRow("Stream AI responses", settings.streamResponses) { v -> onUpdateSettings { it.copy(streamResponses = v) } }
                            ToggleRow("Show reasoning blocks", settings.showThinkingBlocks) { v -> onUpdateSettings { it.copy(showThinkingBlocks = v) } }
                        }
                    }
                    item {
                        SettingsCard("Built-in Coding Agents") {
                            ArcodeAgents.all.forEach { a ->
                                Column(Modifier.padding(vertical = 4.dp)) {
                                    Text(a.name, color = palette.primary, fontWeight = FontWeight.Medium, fontSize = 13.sp)
                                    Text(a.description, color = palette.textWeak, fontSize = 12.sp)
                                }
                            }
                        }
                    }
                }

                SettingsSection.PERMISSIONS -> {
                    item {
                        SettingsCard("AI Tool Approval Policies") {
                            PermissionPicker("Read / list files", settings.permReadFile) { v -> onUpdateSettings { it.copy(permReadFile = v) } }
                            PermissionPicker("Search workspace", settings.permSearchFile) { v -> onUpdateSettings { it.copy(permSearchFile = v) } }
                            PermissionPicker("Write new files", settings.permWriteFile) { v -> onUpdateSettings { it.copy(permWriteFile = v) } }
                            PermissionPicker("Edit existing files", settings.permEditFile) { v -> onUpdateSettings { it.copy(permEditFile = v) } }
                        }
                    }
                    item {
                        SettingsCard("Privacy & Notifications") {
                            ToggleRow("Redact detected API secrets from prompts", settings.privacyRedactSecretsInPrompt) { v ->
                                onUpdateSettings { it.copy(privacyRedactSecretsInPrompt = v) }
                            }
                            ToggleRow("Completion notifications", settings.notifyOnDone) { v ->
                                onUpdateSettings { it.copy(notifyOnDone = v) }
                            }
                        }
                    }
                }

                SettingsSection.USAGE -> {
                    item {
                        var reqCap by remember(settings.dailyRequestLimit) { mutableStateOf(settings.dailyRequestLimit.toString()) }
                        var tokCap by remember(settings.dailyTokenLimit) { mutableStateOf(settings.dailyTokenLimit.toString()) }
                        var sesCap by remember(settings.perSessionLimit) { mutableStateOf(settings.perSessionLimit.toString()) }
                        var resetHr by remember(settings.usageResetHour) { mutableStateOf(settings.usageResetHour.toString()) }

                        SettingsCard("Local Usage Ledger (Separate from Provider Quotas)") {
                            Text(
                                "Day ${usageSummary.dayKey}: ${usageSummary.requestsToday} requests • ${usageSummary.tokensToday} est. tokens • ${usageSummary.blockedToday} blocked",
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 12.sp,
                                color = palette.textStrong
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(
                                "Next scheduled local reset in: $nextResetCountdown",
                                fontFamily = ArcodeMonoFamily,
                                fontSize = 11.sp,
                                color = palette.textWeak
                            )
                            Spacer(Modifier.height(6.dp))
                            LinearProgressIndicator(
                                progress = { usageSummary.ratio },
                                modifier = Modifier.fillMaxWidth().height(6.dp),
                                color = if (usageSummary.exceeded) palette.error else if (usageSummary.warn) palette.warning else palette.primary,
                                trackColor = palette.borderWeak
                            )
                            Spacer(Modifier.height(8.dp))
                            ToggleRow("Enable local budget gate (0 = unlimited)", settings.usageEnabled) { v ->
                                onUpdateSettings { it.copy(usageEnabled = v) }
                            }
                            ToggleRow("Auto-reset local budget when hit", settings.usageAutoResetLocal) { v ->
                                onUpdateSettings { it.copy(usageAutoResetLocal = v) }
                            }
                            ToggleRow("Show bottom Usage Toolbar in Chat", settings.showUsageToolbar) { v ->
                                onUpdateSettings { it.copy(showUsageToolbar = v) }
                            }
                            OutlinedTextField(value = reqCap, onValueChange = { reqCap = it }, label = { Text("Daily request limit") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            Spacer(Modifier.height(6.dp))
                            OutlinedTextField(value = tokCap, onValueChange = { tokCap = it }, label = { Text("Daily estimated token limit") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            Spacer(Modifier.height(6.dp))
                            OutlinedTextField(value = sesCap, onValueChange = { sesCap = it }, label = { Text("Per-session daily request limit") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            Spacer(Modifier.height(6.dp))
                            OutlinedTextField(value = resetHr, onValueChange = { resetHr = it }, label = { Text("Reset hour (0-23 local)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
                            Spacer(Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(onClick = {
                                    onUpdateSettings {
                                        it.copy(
                                            dailyRequestLimit = reqCap.toIntOrNull() ?: 0,
                                            dailyTokenLimit = tokCap.toIntOrNull() ?: 0,
                                            perSessionLimit = sesCap.toIntOrNull() ?: 0,
                                            usageResetHour = (resetHr.toIntOrNull() ?: 0).coerceIn(0, 23)
                                        )
                                    }
                                }) { Text("Save limits") }
                                OutlinedButton(onClick = onResetUsage) { Text("Reset today") }
                            }
                        }
                    }
                }

                SettingsSection.ABOUT -> {
                    item {
                        SettingsCard("About Arcode Android") {
                            Text("Arcode Mobile v${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.titleMedium, color = palette.textStrong)
                            Text("Package: ${BuildConfig.APPLICATION_ID}", fontFamily = ArcodeMonoFamily, fontSize = 11.5.sp, color = palette.textWeak)
                            Spacer(Modifier.height(6.dp))
                            Text(
                                "Open-source, activation-free edition. No subscriptions, ads, trial limits, or license keys required.",
                                fontSize = 12.5.sp,
                                color = palette.textBase
                            )
                            Spacer(Modifier.height(10.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedButton(onClick = {
                                    noticeTitle = "MIT License"
                                    noticeText = runCatching { context.assets.open("notices/LICENSE").bufferedReader().readText() }.getOrDefault("MIT License")
                                }) { Text("MIT License") }
                                OutlinedButton(onClick = {
                                    noticeTitle = "Third-Party Notices"
                                    noticeText = runCatching { context.assets.open("notices/THIRD_PARTY_NOTICES.md").bufferedReader().readText() }.getOrDefault("See THIRD_PARTY_NOTICES.md")
                                }) { Text("Notices") }
                            }
                        }
                    }
                }
            }
            item { Spacer(Modifier.height(20.dp)) }
        }
    }

    noticeTitle?.let { t ->
        AlertDialog(
            onDismissRequest = { noticeTitle = null },
            containerColor = palette.surfaceRaised,
            title = { Text(t, color = palette.textStrong) },
            text = {
                Box(Modifier.height(320.dp).verticalScroll(rememberScrollState())) {
                    Text(noticeText, fontFamily = ArcodeMonoFamily, fontSize = 11.sp, color = palette.textBase)
                }
            },
            confirmButton = { TextButton(onClick = { noticeTitle = null }) { Text("Close") } }
        )
    }
}

@Composable
private fun SettingsCard(title: String, content: @Composable () -> Unit) {
    val palette = LocalArcodePalette.current
    Surface(
        shape = RoundedCornerShape(8.dp),
        color = palette.backgroundStrong,
        border = BorderStroke(1.dp, palette.borderWeak),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(Modifier.padding(14.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall, color = palette.textStrong)
            Spacer(Modifier.height(10.dp))
            content()
        }
    }
}

@Composable
private fun ToggleRow(label: String, checked: Boolean, onChange: (Boolean) -> Unit) {
    val palette = LocalArcodePalette.current
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 4.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, color = palette.textBase, fontSize = 13.sp, modifier = Modifier.weight(1f))
        Switch(checked = checked, onCheckedChange = onChange)
    }
}

@Composable
private fun PermissionPicker(label: String, current: String, onSelect: (String) -> Unit) {
    val palette = LocalArcodePalette.current
    Row(
        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically
    ) {
        Text(label, color = palette.textBase, fontSize = 13.sp, modifier = Modifier.weight(1f))
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            listOf("allow" to "Allow", "ask" to "Ask", "deny" to "Deny").forEach { (id, txt) ->
                val sel = current == id
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(4.dp))
                        .background(if (sel) palette.primary.copy(alpha = 0.2f) else palette.surfaceBase)
                        .border(1.dp, if (sel) palette.primary else palette.borderWeak, RoundedCornerShape(4.dp))
                        .clickable { onSelect(id) }
                        .padding(horizontal = 9.dp, vertical = 5.dp)
                ) {
                    Text(txt, fontSize = 11.sp, color = if (sel) palette.primary else palette.textWeak)
                }
            }
        }
    }
}

@Composable
private fun ProviderCard(
    provider: ProviderConfigEntity,
    hasSavedKey: Boolean,
    isActive: Boolean,
    testResult: ConnectionTestResult?,
    onUseProvider: () -> Unit,
    onSave: (ProviderConfigEntity, String?) -> Unit,
    onTest: () -> Unit
) {
    val palette = LocalArcodePalette.current
    var baseUrl by remember(provider.baseUrl) { mutableStateOf(provider.baseUrl) }
    var defaultModel by remember(provider.defaultModel) { mutableStateOf(provider.defaultModel) }
    var customModels by remember(provider.customModelsCsv) { mutableStateOf(provider.customModelsCsv) }
    var apiKeyInput by remember { mutableStateOf("") }

    Surface(
        shape = RoundedCornerShape(8.dp),
        color = palette.backgroundStrong,
        border = BorderStroke(1.dp, if (isActive) palette.primary else palette.borderWeak),
        modifier = Modifier.fillMaxWidth()
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(provider.name, style = MaterialTheme.typography.titleMedium, color = palette.textStrong, modifier = Modifier.weight(1f))
                val keyOptional = provider.type in setOf("ollama", "opencode", "litert_lm")
                val statusLabel = when {
                    provider.type == "litert_lm" -> "Offline (no key)"
                    hasSavedKey -> "Key saved"
                    keyOptional -> "Key optional"
                    else -> "No key"
                }
                Text(
                    statusLabel,
                    fontFamily = ArcodeMonoFamily,
                    fontSize = 10.5.sp,
                    color = if (hasSavedKey || keyOptional) palette.success else palette.warning
                )
            }
            OutlinedTextField(value = baseUrl, onValueChange = { baseUrl = it }, label = { Text("Base URL") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(
                value = apiKeyInput,
                onValueChange = { apiKeyInput = it },
                label = { Text(if (hasSavedKey) "Replace API key (encrypted)" else "API key") },
                visualTransformation = PasswordVisualTransformation(),
                singleLine = true,
                modifier = Modifier.fillMaxWidth()
            )
            OutlinedTextField(value = defaultModel, onValueChange = { defaultModel = it }, label = { Text("Default model ID") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            OutlinedTextField(value = customModels, onValueChange = { customModels = it }, label = { Text("Custom model IDs (comma-separated)") }, singleLine = true, modifier = Modifier.fillMaxWidth())
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Button(onClick = {
                    val updated = provider.copy(baseUrl = baseUrl.trim(), defaultModel = defaultModel.trim(), customModelsCsv = customModels.trim())
                    onSave(updated, if (apiKeyInput.isNotBlank()) apiKeyInput else null)
                    apiKeyInput = ""
                }) { Text("Save") }
                OutlinedButton(onClick = onTest) { Text("Test") }
                OutlinedButton(onClick = onUseProvider) { Text(if (isActive) "Active" else "Use") }
            }
            testResult?.let { r ->
                Text(
                    "${if (r.ok) "✓" else "✕"} ${r.message} (${r.latencyMs}ms)",
                    fontFamily = ArcodeMonoFamily,
                    fontSize = 11.sp,
                    color = if (r.ok) palette.success else palette.error
                )
            }
        }
    }
}
