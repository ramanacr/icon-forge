#!/usr/bin/env bash
# Reproducible release build of pkg/iconforge_webp_dec.wasm: remaps machine-specific paths embedded in panic messages.
# Requires Rust 1.99.0 with the wasm32-unknown-unknown target (see .github/workflows/ci.yml); no wasm-bindgen or wasm-pack.
set -euo pipefail
cd "$(dirname "$0")"
CARGO_HOME_DIR="$(cd "${CARGO_HOME:-$HOME/.cargo}" && pwd -P)"
CRATE_DIR="$(pwd -P)"
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=${CARGO_HOME_DIR}=/workspace/.cache/cargo --remap-path-prefix=${CRATE_DIR}=/workspace/webp-wasm"
cargo build --locked --release --target wasm32-unknown-unknown
mkdir -p pkg
cp target/wasm32-unknown-unknown/release/iconforge_webp_dec.wasm pkg/iconforge_webp_dec.wasm
