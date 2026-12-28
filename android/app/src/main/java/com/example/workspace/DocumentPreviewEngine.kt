package com.example.workspace

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import org.xmlpull.v1.XmlPullParser
import org.xmlpull.v1.XmlPullParserFactory
import java.io.File
import java.io.StringReader
import java.util.zip.ZipFile

sealed interface DocumentPreviewContent {
    data class TextPreview(val title: String, val text: String, val note: String = "") : DocumentPreviewContent
    data class TablePreview(val sheets: List<Pair<String, List<List<String>>>>) : DocumentPreviewContent
    data class SlidesPreview(val slides: List<Pair<String, String>>) : DocumentPreviewContent
    data class PdfPreview(val pageCount: Int, val filePath: String) : DocumentPreviewContent
    data class ErrorPreview(val message: String) : DocumentPreviewContent
}

/**
 * Real document preview engine supporting PDF (PdfRenderer), DOCX, XLSX, PPTX
 * (native OOXML ZIP/XML parsing), and JSON formatting.
 * Clearly distinguishes preview-only binary formats from editable text/code formats.
 */
object DocumentPreviewEngine {

    suspend fun loadPreview(file: File): DocumentPreviewContent = withContext(Dispatchers.IO) {
        if (!file.exists()) return@withContext DocumentPreviewContent.ErrorPreview("File not found.")
        when (file.extension.lowercase()) {
            "pdf" -> loadPdfInfo(file)
            "docx" -> parseDocx(file)
            "xlsx" -> parseXlsx(file)
            "pptx" -> parsePptx(file)
            "json" -> formatJson(file)
            else -> DocumentPreviewContent.TextPreview(file.name, runCatching { file.readText() }.getOrDefault(""))
        }
    }

    private fun loadPdfInfo(file: File): DocumentPreviewContent = runCatching {
        ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
            PdfRenderer(pfd).use { renderer ->
                DocumentPreviewContent.PdfPreview(renderer.pageCount, file.absolutePath)
            }
        }
    }.getOrElse {
        DocumentPreviewContent.ErrorPreview("Could not open PDF: ${it.message}")
    }

    suspend fun renderPdfPage(filePath: String, pageIndex: Int, widthPx: Int = 1080): Bitmap? =
        withContext(Dispatchers.IO) {
            runCatching {
                val file = File(filePath)
                ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                    PdfRenderer(pfd).use { renderer ->
                        if (pageIndex !in 0 until renderer.pageCount) return@use null
                        renderer.openPage(pageIndex).use { page ->
                            val scale = widthPx.toFloat() / page.width.coerceAtLeast(1)
                            val h = (page.height * scale).toInt().coerceAtLeast(1)
                            val bmp = Bitmap.createBitmap(widthPx, h, Bitmap.Config.ARGB_8888)
                            bmp.eraseColor(android.graphics.Color.WHITE)
                            page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            bmp
                        }
                    }
                }
            }.getOrNull()
        }

    private fun formatJson(file: File): DocumentPreviewContent = runCatching {
        val raw = file.readText(Charsets.UTF_8).trim()
        val formatted = when {
            raw.startsWith("{") -> JSONObject(raw).toString(2)
            raw.startsWith("[") -> JSONArray(raw).toString(2)
            else -> raw
        }
        DocumentPreviewContent.TextPreview(file.name, formatted, "Pretty-printed JSON (valid)")
    }.getOrElse {
        DocumentPreviewContent.ErrorPreview("Invalid JSON: ${it.message}")
    }

    private fun parseDocx(file: File): DocumentPreviewContent = runCatching {
        ZipFile(file).use { zip ->
            val entry = zip.getEntry("word/document.xml") ?: error("Missing word/document.xml")
            val xml = zip.getInputStream(entry).bufferedReader(Charsets.UTF_8).readText()
            val parser = XmlPullParserFactory.newInstance().newPullParser()
            parser.setInput(StringReader(xml))
            val sb = StringBuilder()
            var inText = false
            var ev = parser.eventType
            while (ev != XmlPullParser.END_DOCUMENT) {
                when (ev) {
                    XmlPullParser.START_TAG -> {
                        val name = parser.name.substringAfter(':')
                        if (name == "t") inText = true
                        if (name == "tab") sb.append("\t")
                        if (name == "br") sb.append("\n")
                    }
                    XmlPullParser.TEXT -> if (inText) sb.append(parser.text)
                    XmlPullParser.END_TAG -> {
                        val name = parser.name.substringAfter(':')
                        if (name == "t") inText = false
                        if (name == "p") sb.append("\n\n")
                    }
                }
                ev = parser.next()
            }
            DocumentPreviewContent.TextPreview(
                title = file.name,
                text = sb.toString().trim().ifEmpty { "(empty DOCX document)" },
                note = "DOCX preview via native OOXML parser (read-only on Android)"
            )
        }
    }.getOrElse {
        DocumentPreviewContent.ErrorPreview("Failed to parse DOCX: ${it.message}")
    }

    private fun parseXlsx(file: File): DocumentPreviewContent = runCatching {
        ZipFile(file).use { zip ->
            val sharedStrings = mutableListOf<String>()
            zip.getEntry("xl/sharedStrings.xml")?.let { entry ->
                val xml = zip.getInputStream(entry).bufferedReader(Charsets.UTF_8).readText()
                val p = XmlPullParserFactory.newInstance().newPullParser()
                p.setInput(StringReader(xml))
                var inSi = false
                var inT = false
                val buf = StringBuilder()
                var ev = p.eventType
                while (ev != XmlPullParser.END_DOCUMENT) {
                    when (ev) {
                        XmlPullParser.START_TAG -> {
                            val n = p.name.substringAfter(':')
                            if (n == "si") { inSi = true; buf.clear() }
                            if (n == "t" && inSi) inT = true
                        }
                        XmlPullParser.TEXT -> if (inT) buf.append(p.text)
                        XmlPullParser.END_TAG -> {
                            val n = p.name.substringAfter(':')
                            if (n == "t") inT = false
                            if (n == "si") { sharedStrings.add(buf.toString()); inSi = false }
                        }
                    }
                    ev = p.next()
                }
            }

            val sheets = mutableListOf<Pair<String, List<List<String>>>>()
            val sheetEntries = zip.entries().asSequence()
                .filter { it.name.startsWith("xl/worksheets/sheet") && it.name.endsWith(".xml") }
                .sortedBy { it.name }
                .take(8)
                .toList()

            for ((idx, se) in sheetEntries.withIndex()) {
                val xml = zip.getInputStream(se).bufferedReader(Charsets.UTF_8).readText()
                val p = XmlPullParserFactory.newInstance().newPullParser()
                p.setInput(StringReader(xml))
                val rows = mutableListOf<List<String>>()
                var currentRow = mutableListOf<String>()
                var cellType = ""
                var inVal = false
                val valBuf = StringBuilder()
                var ev = p.eventType
                while (ev != XmlPullParser.END_DOCUMENT) {
                    when (ev) {
                        XmlPullParser.START_TAG -> {
                            val n = p.name.substringAfter(':')
                            if (n == "row") currentRow = mutableListOf()
                            if (n == "c") cellType = p.getAttributeValue(null, "t").orEmpty()
                            if (n == "v" || n == "t") { inVal = true; valBuf.clear() }
                        }
                        XmlPullParser.TEXT -> if (inVal) valBuf.append(p.text)
                        XmlPullParser.END_TAG -> {
                            val n = p.name.substringAfter(':')
                            if (n == "v" || n == "t") {
                                inVal = false
                                val raw = valBuf.toString()
                                val decoded = if (cellType == "s") {
                                    sharedStrings.getOrNull(raw.toIntOrNull() ?: -1) ?: raw
                                } else raw
                                currentRow.add(decoded)
                            }
                            if (n == "row" && currentRow.isNotEmpty() && rows.size < 100) {
                                rows.add(currentRow.toList())
                            }
                        }
                    }
                    ev = p.next()
                }
                sheets.add("Sheet ${idx + 1}" to rows)
            }
            DocumentPreviewContent.TablePreview(sheets)
        }
    }.getOrElse {
        DocumentPreviewContent.ErrorPreview("Failed to parse XLSX: ${it.message}")
    }

    private fun parsePptx(file: File): DocumentPreviewContent = runCatching {
        ZipFile(file).use { zip ->
            val slideEntries = zip.entries().asSequence()
                .filter { it.name.startsWith("ppt/slides/slide") && it.name.endsWith(".xml") }
                .sortedBy {
                    it.name.removePrefix("ppt/slides/slide").removeSuffix(".xml").toIntOrNull() ?: 999
                }
                .take(40)
                .toList()
            val slides = slideEntries.mapIndexed { idx, entry ->
                val xml = zip.getInputStream(entry).bufferedReader(Charsets.UTF_8).readText()
                val p = XmlPullParserFactory.newInstance().newPullParser()
                p.setInput(StringReader(xml))
                val sb = StringBuilder()
                var inT = false
                var ev = p.eventType
                while (ev != XmlPullParser.END_DOCUMENT) {
                    when (ev) {
                        XmlPullParser.START_TAG -> if (p.name.substringAfter(':') == "t") inT = true
                        XmlPullParser.TEXT -> if (inT) sb.append(p.text)
                        XmlPullParser.END_TAG -> {
                            val n = p.name.substringAfter(':')
                            if (n == "t") inT = false
                            if (n == "p") sb.append("\n")
                        }
                    }
                    ev = p.next()
                }
                "Slide ${idx + 1}" to sb.toString().trim().ifEmpty { "(no text content)" }
            }
            DocumentPreviewContent.SlidesPreview(slides)
        }
    }.getOrElse {
        DocumentPreviewContent.ErrorPreview("Failed to parse PPTX: ${it.message}")
    }
}
