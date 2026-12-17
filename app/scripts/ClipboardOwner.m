#import <AppKit/AppKit.h>
#include <unistd.h>

// The provider can block while the main application handles network I/O.
// It has no remote credentials or paths, only the number of promised items.
@interface FileProvider : NSObject <NSPasteboardItemDataProvider>
@property(nonatomic,strong) NSArray<NSPasteboardItem *> *items;
@property(nonatomic,strong) NSArray<NSString *> *paths;
@property(nonatomic) NSInteger version;
@end
@implementation FileProvider
- (void)pasteboard:(NSPasteboard *)board item:(NSPasteboardItem *)item
    provideDataForType:(NSPasteboardType)type {
    if (![type isEqualToString:NSPasteboardTypeFileURL]) return;
    if (board.changeCount != _version) exit(1);
    BOOL first = !_paths;
    if (first) {
        puts("PASTE");
        char *line = NULL;
        size_t capacity = 0;
        ssize_t len = getline(&line,&capacity,stdin);
        if (len <= 1) exit(1);
        NSData *data = [[NSData alloc] initWithBase64EncodedString:
            [[NSString stringWithUTF8String:line] stringByTrimmingCharactersInSet:NSCharacterSet.newlineCharacterSet]
            options:0];
        free(line);
        NSString *list = [[NSString alloc] initWithData:data encoding:NSUTF16LittleEndianStringEncoding];
        NSArray *parts = [list componentsSeparatedByString:@"\0"];
        if (parts.count != _items.count+2) exit(1);
        _paths = [parts subarrayWithRange:NSMakeRange(0,_items.count)];
    }
    NSUInteger i = [_items indexOfObjectIdenticalTo:item];
    if (i >= _paths.count || board.changeCount != _version) exit(1);
    NSString *url = [NSURL fileURLWithPath:_paths[i]].absoluteString;
    if (![item setString:url forType:type] || board.changeCount != _version) exit(1);
    if (first) printf("DONE %ld\n",(long)_version);
}
@end

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 4) return 1;
        setbuf(stdout,NULL);
        NSPasteboard *board = NSPasteboard.generalPasteboard;
        NSInteger expected = strtol(argv[1],NULL,10);
        NSInteger count = strtol(argv[2],NULL,10);
        pid_t parent = (pid_t)strtol(argv[3],NULL,10);
        FileProvider *provider = [FileProvider new];
        NSMutableArray *items = [NSMutableArray array];
        for (NSInteger i=0;i<count;i++) {
            NSPasteboardItem *item = [NSPasteboardItem new];
            if (![item setDataProvider:provider forTypes:@[NSPasteboardTypeFileURL]]) return 1;
            [items addObject:item];
        }
        provider.items = items;
        if (board.changeCount != expected) return 2;
        // These URLs point into a local staging directory. Sharing the
        // promises with other devices can request them before Finder does.
        [board prepareForNewContentsWithOptions:NSPasteboardContentsCurrentHostOnly];
        if (![board writeObjects:items]) return 1;
        NSInteger version = board.changeCount;
        provider.version = version;
        printf("READY %ld\n",(long)version);
        while (parent == getppid() && board.changeCount == version) {
            @autoreleasepool {
                [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.5]];
            }
        }
        (void)provider.paths;
    }
    return 0;
}
