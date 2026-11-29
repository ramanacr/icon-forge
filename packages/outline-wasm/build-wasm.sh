#!/usr/bin/env bash
# Reproducible release build of pkg/: remaps machine-specific paths embedded in panic messages.
# Requires Rust 1.99.0 (see .github/workflows/ci.yml) and wasm-pack 0.15.0.
set -euo pipefail
cd "$(dirname "$0")"
CARGO_HOME_DIR="$(cd "${CARGO_HOME:-$HOME/.cargo}" && pwd -P)"
CRATE_DIR="$(pwd -P)"
export RUSTFLAGS="${RUSTFLAGS:-} --remap-path-prefix=${CARGO_HOME_DIR}=/workspace/.cache/cargo --remap-path-prefix=${CRATE_DIR}=/workspace/outline-wasm"
exec wasm-pack build . --target web --release --out-dir pkg
