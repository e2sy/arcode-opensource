// Arcode Windows launcher.
//
// Starts <tree>\electron\electron.exe with <tree>\desktop-pkg as its app
// directory, waits for the app to exit, and returns its exit code. Mirrors
// launcher/linux/arcode.
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <wchar.h>
#include <stdlib.h>

static void showError(const wchar_t *message) {
    MessageBoxW(NULL, message, L"Arcode", MB_OK | MB_ICONERROR);
}

static BOOL exists(const wchar_t *path) {
    DWORD attrs = GetFileAttributesW(path);
    return attrs != INVALID_FILE_ATTRIBUTES && !(attrs & FILE_ATTRIBUTE_DIRECTORY);
}

static const wchar_t *skipProgram(const wchar_t *cmd) {
    const wchar_t *p = cmd;
    while (*p == L' ' || *p == L'\t') p++;
    if (*p == L'"') {
        p++;
        while (*p && *p != L'"') p++;
        if (*p == L'"') p++;
    } else {
        while (*p && *p != L' ' && *p != L'\t') p++;
    }
    while (*p == L' ' || *p == L'\t') p++;
    return p;
}

int WINAPI WinMain(HINSTANCE hInstance, HINSTANCE hPrev, LPSTR cmdLine, int show) {
    (void)hInstance;
    (void)hPrev;
    (void)cmdLine;
    (void)show;

    wchar_t exe[MAX_PATH];
    DWORD n = GetModuleFileNameW(NULL, exe, MAX_PATH);
    if (n == 0 || n >= MAX_PATH) {
        showError(L"Arcode: unable to locate the launcher.");
        return 1;
    }

    wchar_t *slash = wcsrchr(exe, L'\\');
    if (!slash) {
        showError(L"Arcode: invalid launcher path.");
        return 1;
    }
    *slash = L'\0';

    wchar_t electron[MAX_PATH];
    wchar_t appDir[MAX_PATH];
    wchar_t pkgJson[MAX_PATH];
    swprintf_s(electron, MAX_PATH, L"%ls\\electron\\electron.exe", exe);
    swprintf_s(appDir, MAX_PATH, L"%ls\\desktop-pkg", exe);
    swprintf_s(pkgJson, MAX_PATH, L"%ls\\desktop-pkg\\package.json", exe);

    if (!exists(electron)) {
        wchar_t msg[1024];
        swprintf_s(msg, 1024, L"Arcode cannot start.\n\nMissing Electron runtime:\n%ls\n\nRe-extract the archive or reinstall.", electron);
        showError(msg);
        return 78;
    }
    if (!exists(pkgJson)) {
        wchar_t msg[1024];
        swprintf_s(msg, 1024, L"Arcode cannot start.\n\nMissing app payload:\n%ls\n\nRe-extract the archive or reinstall.", pkgJson);
        showError(msg);
        return 78;
    }

    const wchar_t *tail = skipProgram(GetCommandLineW());
    size_t capacity = wcslen(electron) + wcslen(appDir) + wcslen(tail) + 32;
    wchar_t *args = (wchar_t *)calloc(capacity, sizeof(wchar_t));
    if (!args) {
        showError(L"Arcode: out of memory.");
        return 1;
    }
    if (*tail) {
        swprintf_s(args, capacity, L"\"%ls\" \"%ls\" %ls", electron, appDir, tail);
    } else {
        swprintf_s(args, capacity, L"\"%ls\" \"%ls\"", electron, appDir);
    }

    // Do not hand a launcher-side Node toggle to the child.
    SetEnvironmentVariableW(L"ELECTRON_RUN_AS_NODE", NULL);

    STARTUPINFOW si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si));
    si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));

    if (!CreateProcessW(electron, args, NULL, NULL, FALSE, 0, NULL, exe, &si, &pi)) {
        DWORD err = GetLastError();
        wchar_t msg[512];
        swprintf_s(msg, 512, L"Arcode could not start Electron (error %lu).\n\nRe-extract the archive or reinstall.", (unsigned long)err);
        showError(msg);
        free(args);
        return 1;
    }

    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD code = 1;
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hThread);
    CloseHandle(pi.hProcess);
    free(args);
    return (int)code;
}
