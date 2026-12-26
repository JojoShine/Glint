use std::env;
use std::path::PathBuf;
use std::process::Command;

fn main() {
    #[cfg(target_os = "macos")]
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_macos_swift_bridge();
    }

    tauri_build::build();
}

#[cfg(target_os = "macos")]
fn build_macos_swift_bridge() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let native_dir = manifest_dir.join("native").join("macos");
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let lib_path = out_dir.join("libglint_macos.a");

    let mut swift_files: Vec<PathBuf> = std::fs::read_dir(&native_dir)
        .expect("read native/macos directory")
        .filter_map(|entry| {
            let path = entry.ok()?.path();
            if path.extension().and_then(|e| e.to_str()) == Some("swift") {
                Some(path)
            } else {
                None
            }
        })
        .collect();
    swift_files.sort();

    println!("cargo:rerun-if-changed={}", native_dir.display());
    for file in &swift_files {
        println!("cargo:rerun-if-changed={}", file.display());
    }

    if swift_files.is_empty() {
        return;
    }

    let arch = env::var("CARGO_CFG_TARGET_ARCH").unwrap_or_else(|_| "aarch64".to_string());
    let swift_arch = match arch.as_str() {
        "aarch64" => "arm64",
        other => other,
    };
    let target_triple = format!("{swift_arch}-apple-macosx13.0");

    let sdk_output = Command::new("xcrun")
        .args(["--sdk", "macosx", "--show-sdk-path"])
        .output()
        .expect("failed to query macOS SDK path via xcrun");
    let sdk_path = String::from_utf8_lossy(&sdk_output.stdout)
        .trim()
        .to_string();

    let mut cmd = Command::new("swiftc");
    cmd.args([
        "-swift-version",
        "5",
        "-parse-as-library",
        "-emit-library",
        "-static",
        "-O",
        "-module-name",
        "GlintMacOS",
        "-target",
        &target_triple,
        "-sdk",
        &sdk_path,
        "-o",
    ])
    .arg(&lib_path);

    for file in &swift_files {
        cmd.arg(file);
    }

    let status = cmd
        .status()
        .expect("failed to invoke swiftc for macOS native bridge");
    assert!(
        status.success(),
        "swiftc failed compiling macOS native bridge"
    );

    println!("cargo:rustc-link-search=native={}", out_dir.display());
    println!("cargo:rustc-link-lib=static=glint_macos");

    // Link Swift runtime library paths from swiftc target info
    if let Ok(info) = Command::new("swiftc")
        .args(["-target", &target_triple, "-print-target-info"])
        .output()
    {
        let stdout = String::from_utf8_lossy(&info.stdout);
        for line in stdout.lines() {
            let trimmed = line.trim().trim_end_matches(',').trim_matches('"');
            if trimmed.starts_with('/') && trimmed.contains("swift") {
                println!("cargo:rustc-link-search=native={trimmed}");
            }
        }
    }
    println!("cargo:rustc-link-search=native=/usr/lib/swift");
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");

    for framework in [
        "AppKit",
        "Foundation",
        "CoreGraphics",
        "CoreMedia",
        "CoreVideo",
        "CoreImage",
        "ImageIO",
        "UniformTypeIdentifiers",
        "ScreenCaptureKit",
        "Vision",
        "AVFoundation",
        "ApplicationServices",
    ] {
        println!("cargo:rustc-link-lib=framework={framework}");
    }
}
