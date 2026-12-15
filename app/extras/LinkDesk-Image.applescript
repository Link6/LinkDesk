use framework "Foundation"
use framework "AppKit"
use scripting additions

-- The folder is selected anew for each explicit transfer. No persistent
-- folder access, connection, background process or clipboard polling.
on run
    try
        set choice to button returned of (display dialog "选择图片传输方向。两端需要打开同一个共享文件夹或同步目录。" with title "LinkDesk · 图片" buttons {"取消", "取回 Windows 图片", "发布 Mac 图片"} default button 3 cancel button 1)
        set folderPath to POSIX path of (choose folder with prompt "选择 Windows 端 LinkDesk 使用的共享目录")
        set board to current application's NSPasteboard's generalPasteboard()
        if choice is "发布 Mac 图片" then
            my publishImage(board, folderPath & "LinkDesk-Mac.png")
        else
            my receiveImage(board, folderPath & "LinkDesk-Windows.png")
        end if
    on error messageText number errorNumber
        if errorNumber is not -128 then display alert "LinkDesk 无法传输图片" message messageText as warning
    end try
end run

on imageAttributes(filePath)
    set manager to current application's NSFileManager's defaultManager()
    set attrs to manager's attributesOfItemAtPath:filePath |error|:(missing value)
    if attrs is missing value then return missing value
    set itemKind to attrs's objectForKey:(current application's NSFileType)
    if ((itemKind's isEqualToString:(current application's NSFileTypeRegular)) as boolean) is false then error "同名项目不是普通文件，请选择其他文件夹。"
    return attrs
end imageAttributes

on publishImage(board, filePath)
    set originalImage to current application's NSImage's alloc()'s initWithPasteboard:board
    if originalImage is missing value then error "请在 Mac 上先复制一张图片。"
    set pixels to current application's NSBitmapImageRep's imageRepWithData:(originalImage's TIFFRepresentation())
    if pixels is missing value then error "无法读取剪贴板图片。"
    set pngBytes to pixels's representationUsingType:(current application's NSBitmapImageFileTypePNG) |properties|:(current application's NSDictionary's dictionary())
    if pngBytes is missing value then error "无法转换为 PNG。"
    if (pngBytes's |length|() as integer) > 67108864 then error "PNG 超过 64 MiB，请改用文件传输。"
    set attrs to my imageAttributes(filePath)
    if attrs is missing value then
        set flags to current application's NSDataWritingWithoutOverwriting
    else
        display dialog "已有同名图片，是否替换？" & return & filePath with title "LinkDesk · 确认替换" buttons {"取消", "替换"} default button 1 cancel button 1
        set flags to current application's NSDataWritingAtomic
    end if
    set saved to pngBytes's writeToFile:filePath options:flags |error|:(missing value)
    if (saved as boolean) is false then error "无法保存图片。请检查目录权限、剩余空间或同名文件。"
    display dialog "已发布 LinkDesk-Mac.png。请等待文件同步后，在 Windows 端选择「取回 Mac 图片」。" with title "LinkDesk · 图片" buttons {"完成"} default button 1
end publishImage

on receiveImage(board, filePath)
    set attrs to my imageAttributes(filePath)
    if attrs is missing value then error "未找到 LinkDesk-Windows.png。请先在 Windows 端发布图片并等待同步。"
    set byteCount to (attrs's objectForKey:(current application's NSFileSize)) as integer
    if byteCount is 0 or byteCount > 67108864 then error "文件为空或超过 64 MiB。"
    set pngBytes to current application's NSData's dataWithContentsOfFile:filePath
    if pngBytes is missing value then error "无法读取图片，请检查文件是否已同步。"
    set incoming to current application's NSImage's alloc()'s initWithData:pngBytes
    if incoming is missing value then error "无法识别图片。"
    if (incoming's isValid() as boolean) is false then error "图片损坏或尚未同步完成。"
    display dialog "将这张图片复制到 Mac 剪贴板，替换当前剪贴板内容？" & return & filePath with title "LinkDesk · 取回图片" buttons {"取消", "复制"} default button 1 cancel button 1
    board's clearContents()
    set copied to board's writeObjects:{incoming}
    if (copied as boolean) is false then error "Mac 剪贴板写入失败，请重试。"
    display dialog "已复制到 Mac 剪贴板。回到目标应用按 ⌘V 粘贴。" with title "LinkDesk · 图片" buttons {"完成"} default button 1
end receiveImage
