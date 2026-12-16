#include <windows.h>
#include <shellapi.h>
#include <shlobj.h>
#include <stdbool.h>
#include <stdint.h>

uint32_t clipboard_version(void) {
    return GetClipboardSequenceNumber();
}

bool publish_files(uint32_t version, const uint16_t *paths, size_t length) {
    size_t bytes = length * sizeof(uint16_t);
    HGLOBAL memory = GlobalAlloc(GMEM_MOVEABLE | GMEM_ZEROINIT, sizeof(DROPFILES) + bytes);
    if (!memory) return false;
    DROPFILES *drop = GlobalLock(memory);
    if (!drop) { GlobalFree(memory); return false; }
    drop->pFiles = sizeof(DROPFILES);
    drop->fWide = TRUE;
    CopyMemory(drop + 1, paths, bytes);
    GlobalUnlock(memory);

    // EmptyClipboard requires a non-null owner even after focus has
    // switched to Explorer. All data is rendered before we return.
    HWND owner = CreateWindowExW(0, L"STATIC", NULL, 0, 0, 0, 0, 0,
                                 HWND_MESSAGE, NULL, GetModuleHandleW(NULL), NULL);
    bool ok = false;
    if (owner && OpenClipboard(owner)) {
        if (version == clipboard_version() && EmptyClipboard())
            ok = SetClipboardData(CF_HDROP, memory) != NULL;
        CloseClipboard();
    }
    if (owner) DestroyWindow(owner);
    if (!ok) GlobalFree(memory);
    return ok;
}
