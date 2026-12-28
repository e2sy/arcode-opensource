package com.example.workspace

enum class DiffLineKind { CONTEXT, ADDED, REMOVED }

data class DiffLine(
    val kind: DiffLineKind,
    val oldLineNo: Int?,
    val newLineNo: Int?,
    val text: String
)

/**
 * Pure-Kotlin line diff generator for AI edit review and Git unified/side-by-side diffs.
 */
object DiffEngine {

    fun compute(oldText: String, newText: String, maxLines: Int = 500): List<DiffLine> {
        val a = oldText.lines().take(maxLines)
        val b = newText.lines().take(maxLines)
        val m = a.size
        val n = b.size

        // LCS DP table
        val dp = Array(m + 1) { IntArray(n + 1) }
        for (i in m - 1 downTo 0) {
            for (j in n - 1 downTo 0) {
                dp[i][j] = if (a[i] == b[j]) {
                    dp[i + 1][j + 1] + 1
                } else {
                    maxOf(dp[i + 1][j], dp[i][j + 1])
                }
            }
        }

        val out = mutableListOf<DiffLine>()
        var i = 0
        var j = 0
        while (i < m && j < n) {
            if (a[i] == b[j]) {
                out.add(DiffLine(DiffLineKind.CONTEXT, i + 1, j + 1, a[i]))
                i++
                j++
            } else if (dp[i + 1][j] >= dp[i][j + 1]) {
                out.add(DiffLine(DiffLineKind.REMOVED, i + 1, null, a[i]))
                i++
            } else {
                out.add(DiffLine(DiffLineKind.ADDED, null, j + 1, b[j]))
                j++
            }
        }
        while (i < m) {
            out.add(DiffLine(DiffLineKind.REMOVED, i + 1, null, a[i]))
            i++
        }
        while (j < n) {
            out.add(DiffLine(DiffLineKind.ADDED, null, j + 1, b[j]))
            j++
        }
        return out
    }
}
