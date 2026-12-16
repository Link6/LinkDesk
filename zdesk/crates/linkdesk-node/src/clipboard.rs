//! The main process supplies only completed local paths. Both platforms
//! consume UTF-16 with a trailing NUL after the last terminated path.
#[cfg(any(target_os = "macos", windows))]
unsafe extern "C" {
    fn clipboard_version() -> u32;
    fn publish_files(version: u32, paths: *const u16, length: usize) -> bool;
}

pub fn version() -> u32 {
    #[cfg(any(target_os = "macos", windows))]
    // SAFETY: synchronous call on the Electron main thread, no input pointers.
    unsafe {
        clipboard_version()
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    0
}

pub fn write(version: u32, files: Vec<String>) -> bool {
    if files.is_empty()
        || files
            .iter()
            .any(|f| f.contains('\0') || !std::path::Path::new(f).is_absolute())
    {
        return false;
    }
    let mut paths = Vec::new();
    for file in files {
        paths.extend(file.encode_utf16());
        paths.push(0);
    }
    paths.push(0);
    #[cfg(any(target_os = "macos", windows))]
    // SAFETY: both implementations copy the double-terminated list before returning.
    unsafe {
        publish_files(version, paths.as_ptr(), paths.len())
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        let _ = version;
        false
    }
}
