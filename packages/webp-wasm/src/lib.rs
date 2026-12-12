//! WebP decoding for the IconForge CLI's `trace` command and MCP `trace_image` tool (ADR-030).
//!
//! A tiny WebAssembly module with a plain C-style interface and no JavaScript glue: the host asks for an input buffer of the file's
//! length, copies the bytes in, calls `decode`, then reads width, height and RGBA pixels. Decoding is done by the pure-Rust
//! `image-webp` crate, which has no `unsafe` code, instead of libwebp. The size limits are checked from the header before any pixel
//! buffer is allocated. Animated WebP is refused: a trace needs one still picture.

use std::cell::RefCell;
use std::io::Cursor;

use image_webp::WebPDecoder;

/// Decoded successfully.
pub const OK: i32 = 0;
/// The bytes are not a WebP file this decoder can read.
pub const DECODE_FAILED: i32 = 1;
/// The header names a picture larger than the limits.
pub const TOO_LARGE: i32 = 2;
/// The file is animated.
pub const ANIMATED: i32 = 3;

#[derive(Default)]
struct State {
    input: Vec<u8>,
    output: Vec<u8>,
    width: u32,
    height: u32,
}

thread_local! {
    static STATE: RefCell<State> = RefCell::new(State::default());
}

/// Pure decode used by the exports and the native tests. `max_side` and `max_pixels` bound the picture before allocation.
pub fn decode_rgba(
    bytes: &[u8],
    max_side: u32,
    max_pixels: u64,
) -> Result<(u32, u32, Vec<u8>), i32> {
    let mut decoder = WebPDecoder::new(Cursor::new(bytes)).map_err(|_| DECODE_FAILED)?;
    let (width, height) = decoder.dimensions();
    if width == 0 || height == 0 {
        return Err(DECODE_FAILED);
    }
    if width > max_side || height > max_side || u64::from(width) * u64::from(height) > max_pixels {
        return Err(TOO_LARGE);
    }
    if decoder.is_animated() {
        return Err(ANIMATED);
    }
    let size = decoder.output_buffer_size().ok_or(DECODE_FAILED)?;
    let channels = if decoder.has_alpha() { 4 } else { 3 };
    if size != width as usize * height as usize * channels {
        return Err(DECODE_FAILED);
    }
    let mut pixels = vec![0u8; size];
    decoder.read_image(&mut pixels).map_err(|_| DECODE_FAILED)?;
    if channels == 4 {
        return Ok((width, height, pixels));
    }
    let mut rgba = Vec::with_capacity(width as usize * height as usize * 4);
    for rgb in pixels.chunks_exact(3) {
        rgba.extend_from_slice(rgb);
        rgba.push(255);
    }
    Ok((width, height, rgba))
}

/// Makes the input buffer `len` bytes long (zeroed) and returns its address for the host to copy the file into.
#[no_mangle]
pub extern "C" fn input(len: u32) -> u32 {
    STATE.with(|state| {
        let mut state = state.borrow_mut();
        state.input.clear();
        state.input.resize(len as usize, 0);
        state.input.as_mut_ptr() as usize as u32
    })
}

/// Decodes the input buffer. Returns `OK` or one of the failure codes; on failure the output is empty.
#[no_mangle]
pub extern "C" fn decode(max_side: u32, max_pixels: u32) -> i32 {
    STATE.with(|state| {
        let mut state = state.borrow_mut();
        let result = decode_rgba(&state.input, max_side, u64::from(max_pixels));
        state.input = Vec::new();
        match result {
            Ok((width, height, rgba)) => {
                state.width = width;
                state.height = height;
                state.output = rgba;
                OK
            }
            Err(code) => {
                state.width = 0;
                state.height = 0;
                state.output = Vec::new();
                code
            }
        }
    })
}

#[no_mangle]
pub extern "C" fn width() -> u32 {
    STATE.with(|state| state.borrow().width)
}

#[no_mangle]
pub extern "C" fn height() -> u32 {
    STATE.with(|state| state.borrow().height)
}

/// Address of the RGBA pixels (width * height * 4 bytes) after a successful `decode`.
#[no_mangle]
pub extern "C" fn output() -> u32 {
    STATE.with(|state| state.borrow().output.as_ptr() as usize as u32)
}

#[no_mangle]
pub extern "C" fn output_len() -> u32 {
    STATE.with(|state| state.borrow().output.len() as u32)
}

/// Frees both buffers.
#[no_mangle]
pub extern "C" fn release() {
    STATE.with(|state| *state.borrow_mut() = State::default());
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOSSLESS: &[u8] =
        include_bytes!("../../../tests/fixtures/trace/images/logo-96-lossless.webp");
    const ANIMATED_FILE: &[u8] =
        include_bytes!("../../../tests/fixtures/trace/images/anim-16-2frames.webp");

    #[test]
    fn decodes_to_rgba_within_the_limits() {
        let (width, height, rgba) = decode_rgba(LOSSLESS, 4096, 4096 * 4096).unwrap();
        assert_eq!((width, height, rgba.len()), (96, 96, 96 * 96 * 4));
        assert_eq!(decode_rgba(LOSSLESS, 95, 4096 * 4096), Err(TOO_LARGE));
        assert_eq!(decode_rgba(LOSSLESS, 4096, 96 * 96 - 1), Err(TOO_LARGE));
    }

    #[test]
    fn refuses_animated_truncated_and_garbage_input() {
        assert_eq!(decode_rgba(ANIMATED_FILE, 4096, 4096 * 4096), Err(ANIMATED));
        assert_eq!(
            decode_rgba(&LOSSLESS[..40], 4096, 4096 * 4096),
            Err(DECODE_FAILED)
        );
        assert_eq!(
            decode_rgba(b"RIFF\0\0\0\0WEBPjunk", 4096, 4096 * 4096),
            Err(DECODE_FAILED)
        );
        assert_eq!(decode_rgba(&[], 4096, 4096 * 4096), Err(DECODE_FAILED));
    }

    #[test]
    fn exports_report_status_and_reset() {
        let at = input(LOSSLESS.len() as u32) as usize;
        assert_ne!(at, 0);
        STATE.with(|state| state.borrow_mut().input.copy_from_slice(LOSSLESS));
        assert_eq!(decode(4096, 4096 * 4096), OK);
        assert_eq!((width(), height(), output_len()), (96, 96, 96 * 96 * 4));
        release();
        assert_eq!((width(), height(), output_len()), (0, 0, 0));
    }
}
