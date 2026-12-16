fn main() {
    napi_build::setup();
    match std::env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => {
            println!("cargo:rerun-if-changed=src/clipboard.m");
            cc::Build::new()
                .file("src/clipboard.m")
                .flag("-fobjc-arc")
                .compile("clipboard");
            println!("cargo:rustc-link-lib=framework=AppKit");
        }
        Ok("windows") => {
            println!("cargo:rerun-if-changed=src/clipboard.c");
            cc::Build::new()
                .file("src/clipboard.c")
                .compile("clipboard");
            println!("cargo:rustc-link-lib=user32");
        }
        _ => {}
    }
}
