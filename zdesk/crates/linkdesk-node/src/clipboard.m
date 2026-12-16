#import <AppKit/AppKit.h>

uint32_t clipboard_version(void) {
    return (uint32_t)NSPasteboard.generalPasteboard.changeCount;
}

// Called synchronously on Electron's main thread. Each URL must be a
// separate pasteboard item for Finder to paste multi-selections.
bool publish_files(uint32_t version, const uint16_t *paths, size_t length) {
    @autoreleasepool {
        NSMutableArray *items = [NSMutableArray array];
        for (size_t start = 0, i = 0; i < length && paths[start]; i++) {
            if (paths[i]) continue;
            NSString *path = [[NSString alloc] initWithCharacters:paths + start length:i - start];
            [items addObject:[NSURL fileURLWithPath:path]];
            start = i + 1;
        }
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        if (!items.count || version != (uint32_t)board.changeCount) return false;
        [board clearContents];
        return [board writeObjects:items];
    }
}
