# 在 Windows 上构建 LinkDesk 的 Mac ARM64 原生模块

本次目标是 aarch64-apple-darwin，部署下限 macOS 13.0。编译主机为 Windows x64，工作目录为 zdesk。示例使用 PowerShell 7.4 及以上。先按 [主构建说明](BUILD.md) 安装依赖并重建 frontend/dist。建议工作区路径不含空格，交叉编译参数里的 SDKROOT 和 CFLAGS 会以空格分词。

## 构建环境

- 使用项目私有的 Rust 1.100.1（x86_64-pc-windows-msvc）及其 aarch64-apple-darwin 标准库。rustup 根据官方组件清单核验标准库，清单中的 tar.xz SHA-256 为 8095a1b29a4ea8cc9233515a47aacc7708c2ff79a5b9b914242ce4dff1627b84。[Rust 平台说明](https://doc.rust-lang.org/rustc/platform-support/apple-darwin.html)列出了架构和部署目标设置。
- 本机安装 LLVM 17.0.6，PATH 中包含 clang、ld64.lld、llvm-ar、llvm-ranlib、llvm-objdump 和 llvm-nm。Windows 主机工具由现有 VS 2022 MSVC 14.38.33130 及 Windows SDK 10.0.22621.0 支持。
- 本项目的交叉构建从 [Zig 0.14.1 官方源码](https://ziglang.org/download/0.14.1/zig-0.14.1.tar.xz)取 Darwin 头文件及 libSystem.tbd。校验值来自 [Zig 下载索引](https://ziglang.org/download/index.json) 的 0.14.1.src.shasum。实际通过[官网列出的镜像](https://ziglang.org/download/community-mirrors.txt)取得原始压缩包，使用前校验了 SHA-256。没有执行 Zig 编译器，没有安装 Apple SDK。
- 项目使用 [libopus-prebuilt 的 Mac ARM64 归档](https://github.com/andrewtheguy/libopus-prebuilt/releases/tag/v1.6.1-20261106175320-d681e6f)。归档的摘要来自 GitHub release asset 的 digest，内部 libopus.a 的摘要来自归档中的 MANIFEST。

## 准备依赖

在新的同类主机上先准备临时目录和 Rust。以下命令假定项目私有 rustup 已安装在 tmp/cargo/bin。请使用与本次一致的 Rust 版本和 Cargo.lock。

~~~powershell
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
New-Item -ItemType Directory -Path tmp -Force | Out-Null
$env:CARGO_HOME = "$pwd\tmp\cargo"
$env:RUSTUP_HOME = "$pwd\tmp\rustup"
$env:Path = "$env:CARGO_HOME\bin;$pwd\tmp\bun-windows-x64;$env:Path"
rustup toolchain install 1.100.1 --profile minimal
$env:RUSTUP_TOOLCHAIN = '1.100.1'
rustup target add aarch64-apple-darwin
cargo fetch --locked
~~~

下面只解压构建需要的链接描述、头文件和音频库。

~~~powershell
$zigFile = 'tmp/zig-0.14.1.tar.xz'
curl.exe -fsSL -o $zigFile https://ziglang.org/download/0.14.1/zig-0.14.1.tar.xz
if ((Get-FileHash $zigFile).Hash -ne '237f8abcc8c3fd68c70c66cdbf63dce4fb5ad4a2e6225ac925e3d5b4c388f203') { throw 'Zig archive checksum' }
$tools = "$pwd\tmp\mac-cross"
$sdk = "$tools\MacOSX.sdk"
New-Item -ItemType Directory -Path "$sdk\usr\lib","$sdk\usr\include" -Force | Out-Null
tar.exe -xf $zigFile -C $tools zig-0.14.1/lib/libc/darwin zig-0.14.1/lib/libc/include/any-macos-any zig-0.14.1/LICENSE
$lib = "$tools\zig-0.14.1\lib\libc\darwin\libSystem.tbd"
if ((Get-FileHash $lib).Hash -ne 'cdb2217019505764ef1c0ede11f4702e5cbc8900aae7759bd08aed08ba5e6b33') { throw 'libSystem descriptor' }
foreach ($name in 'libSystem','libc','libm','libpthread','libdl','libresolv','libutil','librt') {
  Copy-Item -LiteralPath $lib -Destination "$sdk\usr\lib\$name.tbd"
}
Set-Content -LiteralPath "$sdk\SDKSettings.json" -Encoding utf8 -Value '{"Version":"15.1","MinimalDisplayName":"15.1","MaximumDeploymentTarget":"15.1"}'

$tag = 'v1.6.1-20261106175320-d681e6f'
$archive = 'tmp/libopus-macos-arm64.tar.gz'
$opus = "$env:CARGO_HOME\libopus-prebuilt\$tag\macos-arm64"
curl.exe -fsSL -o $archive "https://github.com/andrewtheguy/libopus-prebuilt/releases/download/$tag/libopus-1.6.1-macos-arm64.tar.gz"
if ((Get-FileHash $archive).Hash -ne '1f1a35b9a7cc7c93324176cabbf71b3303e12d315e4411d0f5224f27a0db7505') { throw 'Opus archive checksum' }
New-Item -ItemType Directory -Force -Path $opus | Out-Null
tar.exe -xzf $archive -C $opus
if ((Get-FileHash "$opus\lib\libopus.a").Hash -ne 'b27b168606aecd0882539af9a4366c15b053394a2ab11e03e29271a864ecaceb') { throw 'Opus library checksum' }
~~~

## 最小系统链接描述

本地目录 tmp/mac-cross/MacOSX.sdk 是交叉链接用的目录。SDKSettings.json 将 Zig 提供的 MinimalDisplayName 15.1 补全为 Clang 可读的版本字段。系统库的链接描述只在 Windows 链接阶段用到，应用运行时由 macOS 提供这些动态库。

libc 0.2.189 即使没用到转换函数也会要求链接 iconv，见本地 crate 源码 src/unix/bsd/apple/mod.rs 第 5254 行附近的三条声明。函数名还可在 Zig 的 any-macos-any/iconv.h 查到。以下链接描述只声明三个公开符号，运行时链接 macOS 的 libiconv.2.dylib。

~~~powershell
Set-Content -LiteralPath "$sdk\usr\lib\libiconv.tbd" -Encoding utf8 -Value @'
--- !tapi-tbd
tbd-version:     4
targets:         [ arm64-macos ]
install-name:    '/usr/lib/libiconv.2.dylib'
current-version: 7.0
compatibility-version: 7.0
exports:
  - targets: [ arm64-macos ]
    symbols: [ _iconv_open, _iconv, _iconv_close ]
...
'@
~~~

## 构建和核验

从 zdesk 运行以下命令。该终端的目标平台配置只用于交叉编译。打包脚本将 Mach-O 的安装名称设为 `@rpath/linkdesk.node`。

~~~powershell
$env:ZDESK_PREBUILT_FRONTEND = 'frontend/dist'
$env:SDKROOT = (Resolve-Path tmp/mac-cross/MacOSX.sdk).Path.Replace('\','/')
$env:MACOSX_DEPLOYMENT_TARGET = '13.0'
$env:CC_aarch64_apple_darwin = 'clang'
$env:AR_aarch64_apple_darwin = 'llvm-ar'
$env:RANLIB_aarch64_apple_darwin = 'llvm-ranlib'
$includeMac = (Resolve-Path tmp/mac-cross/zig-0.14.1/lib/libc/include/any-macos-any).Path.Replace('\','/')
$env:CFLAGS_aarch64_apple_darwin = "--target=arm64-apple-macos13 -isystem $includeMac -isysroot $env:SDKROOT"
$env:CARGO_TARGET_AARCH64_APPLE_DARWIN_LINKER = 'clang'
$env:CARGO_TARGET_AARCH64_APPLE_DARWIN_RUSTFLAGS = "-C link-arg=--target=arm64-apple-macos13 -C link-arg=-fuse-ld=lld -C link-arg=-nostdlib -C link-arg=-isysroot -C link-arg=$env:SDKROOT -C link-arg=-L$env:SDKROOT/usr/lib -C link-arg=-Wl,-adhoc_codesign"
node ../app/scripts/build-mac.cjs
node ../app/scripts/build-mac.cjs --verify
$file = 'target/aarch64-apple-darwin/desktop/liblinkdesk_node.dylib'
llvm-objdump --macho --all-headers $file | Select-String 'ARM64|LC_BUILD_VERSION|minos|LC_CODE_SIGNATURE'
llvm-objdump --macho --dylibs-used $file
llvm-objdump --macho --exports-trie $file
llvm-nm -um $file | Where-Object { $_ -notmatch 'from libSystem|from libiconv' }
~~~

已核对入口 _napi_register_module_v1、MH_MAGIC_64 ARM64 DYLIB、minos 13.0 和 LC_CODE_SIGNATURE。依赖列表中去掉 dylib 自身的 LC_ID_DYLIB 后仅有 /usr/lib/libSystem.B.dylib 与 /usr/lib/libiconv.2.dylib。最后一条命令本次没有输出。链接器生成的 ad-hoc 签名不构成 Apple Developer ID 签名或公证，仍需在真实的 Apple 芯片 Mac 上核对 Electron 加载、会话及权限行为。
