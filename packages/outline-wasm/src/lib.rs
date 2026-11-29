use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;
use i_overlay::float::overlay::FloatOverlay;
use serde::{Deserialize, Serialize};
use tiny_skia_path::{LineCap, LineJoin, Path, PathBuilder, PathSegment, Stroke};
use wasm_bindgen::prelude::wasm_bindgen;

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
pub struct Point(pub f64, pub f64);

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Subpath {
    pub start: Point,
    pub segments: Vec<Segment>,
    pub closed: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "k")]
pub enum Segment {
    L { to: Point },
    Q { c: Point, to: Point },
    C { c1: Point, c2: Point, to: Point },
}

impl Segment {
    fn points(&self) -> Vec<Point> {
        match self {
            Self::L { to } => vec![*to],
            Self::Q { c, to } => vec![*c, *to],
            Self::C { c1, c2, to } => vec![*c1, *c2, *to],
        }
    }
}

/// Geometry is stroked at this magnification. Tiny-skia's stroker places quadratic offset curves
/// within `1 / (4 * res_scale)` and approximates round caps and joins (conics) within 0.25 path
/// units; at 256x both bounds are below 0.001 icon units (the canonical quantum).
const STROKE_SCALE: f64 = 256.0;
/// Stroker resolution; tightens the offset-curve tolerance a further 4x.
const STROKE_RES_SCALE: f32 = 4.0;
/// Maximum distance, in icon units, between a curve and its flattened chords.
const FLATTEN_TOLERANCE: f64 = 0.0005;
/// Upper bound on chords per curve so huge coordinates cannot exhaust memory.
const MAX_CURVE_STEPS: usize = 1024;

impl Subpath {
    fn to_path(&self, close: bool, scale: f64) -> Result<Option<Path>, &'static str> {
        if !self.start.0.is_finite()
            || !self.start.1.is_finite()
            || self.segments.iter().flat_map(Segment::points).any(|p| {
                !p.0.is_finite()
                    || !p.1.is_finite()
                    || !(p.0 - self.start.0).is_finite()
                    || !(p.1 - self.start.1).is_finite()
                    || ((p.0 - self.start.0) * scale).abs() > f32::MAX as f64
                    || ((p.1 - self.start.1) * scale).abs() > f32::MAX as f64
            })
        {
            return Err("outline.invalid-path");
        }
        let local = |p: Point| {
            (
                ((p.0 - self.start.0) * scale) as f32,
                ((p.1 - self.start.1) * scale) as f32,
            )
        };
        let mut builder = PathBuilder::new();
        builder.move_to(0.0, 0.0);
        for segment in &self.segments {
            match segment {
                Segment::L { to } => {
                    let (x, y) = local(*to);
                    builder.line_to(x, y)
                }
                Segment::Q { c, to } => {
                    let (cx, cy) = local(*c);
                    let (x, y) = local(*to);
                    builder.quad_to(cx, cy, x, y)
                }
                Segment::C { c1, c2, to } => {
                    let (x1, y1) = local(*c1);
                    let (x2, y2) = local(*c2);
                    let (x, y) = local(*to);
                    builder.cubic_to(x1, y1, x2, y2, x, y)
                }
            };
        }
        if close {
            builder.close();
        }
        Ok(builder.finish())
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct StrokeSpec {
    pub width: f64,
    pub cap: String,
    pub join: String,
    pub miter_limit: f64,
    #[serde(default)]
    pub dash: Vec<f64>,
}

impl StrokeSpec {
    pub fn new(width: f64, cap: &str, join: &str, miter_limit: f64) -> Self {
        Self {
            width,
            cap: cap.into(),
            join: join.into(),
            miter_limit,
            dash: Vec::new(),
        }
    }

    fn to_skia(&self, scale: f64) -> Result<Stroke, &'static str> {
        if !self.width.is_finite()
            || self.width <= 0.0
            || self.width * scale > f32::MAX as f64
            || !self.miter_limit.is_finite()
            || self.miter_limit <= 0.0
        {
            return Err("outline.invalid-stroke");
        }
        let line_cap = match self.cap.as_str() {
            "butt" => LineCap::Butt,
            "round" => LineCap::Round,
            "square" => LineCap::Square,
            _ => return Err("outline.invalid-stroke"),
        };
        let line_join = match self.join.as_str() {
            "miter" => LineJoin::Miter,
            "round" => LineJoin::Round,
            "bevel" => LineJoin::Bevel,
            _ => return Err("outline.invalid-stroke"),
        };
        Ok(Stroke {
            width: (self.width * scale) as f32,
            miter_limit: self.miter_limit as f32,
            line_cap,
            line_join,
            ..Stroke::default()
        })
    }
}

fn sample_quadratic(a: Point, b: Point, c: Point, t: f64) -> Point {
    let s = 1.0 - t;
    Point(
        s * s * a.0 + 2.0 * s * t * b.0 + t * t * c.0,
        s * s * a.1 + 2.0 * s * t * b.1 + t * t * c.1,
    )
}

fn sample_cubic(a: Point, b: Point, c: Point, d: Point, t: f64) -> Point {
    let s = 1.0 - t;
    Point(
        s * s * s * a.0 + 3.0 * s * s * t * b.0 + 3.0 * s * t * t * c.0 + t * t * t * d.0,
        s * s * s * a.1 + 3.0 * s * s * t * b.1 + 3.0 * s * t * t * c.1 + t * t * t * d.1,
    )
}

fn second_difference(a: Point, b: Point, c: Point) -> f64 {
    (a.0 - 2.0 * b.0 + c.0).hypot(a.1 - 2.0 * b.1 + c.1)
}

/// Chord count whose flattening error is at most `tolerance` for a curve whose second
/// derivative is bounded by `second` (uniform steps: error <= |B''| h^2 / 8).
fn curve_steps(second: f64, tolerance: f64) -> usize {
    let steps = (second / (8.0 * tolerance)).sqrt().ceil();
    if steps.is_finite() {
        (steps as usize).clamp(1, MAX_CURVE_STEPS)
    } else {
        MAX_CURVE_STEPS
    }
}

/// Converts a path in `scale`-magnified local coordinates back to icon units, flattening
/// curves adaptively to `FLATTEN_TOLERANCE`.
fn flatten(path: &tiny_skia_path::Path, origin: Point, scale: f64) -> Vec<Vec<[f64; 2]>> {
    let tolerance = FLATTEN_TOLERANCE * scale;
    let mut contours = Vec::new();
    let mut contour: Vec<[f64; 2]> = Vec::new();
    let mut current = Point(0.0, 0.0);
    let emit = |contour: &mut Vec<[f64; 2]>, p: Point| {
        contour.push([origin.0 + p.0 / scale, origin.1 + p.1 / scale]);
    };
    let point = |p: tiny_skia_path::Point| Point(p.x as f64, p.y as f64);
    for segment in path.segments() {
        match segment {
            PathSegment::MoveTo(p) => {
                if contour.len() >= 3 {
                    contours.push(std::mem::take(&mut contour));
                }
                contour.clear();
                current = point(p);
                emit(&mut contour, current);
            }
            PathSegment::LineTo(p) => {
                current = point(p);
                emit(&mut contour, current);
            }
            PathSegment::QuadTo(c, p) => {
                let (start, control, end) = (current, point(c), point(p));
                // |B''| = 2 |P0 - 2 P1 + P2|
                let steps = curve_steps(2.0 * second_difference(start, control, end), tolerance);
                for step in 1..=steps {
                    let sample = sample_quadratic(start, control, end, step as f64 / steps as f64);
                    emit(&mut contour, sample);
                }
                current = end;
            }
            PathSegment::CubicTo(c1, c2, p) => {
                let (start, first, second, end) = (current, point(c1), point(c2), point(p));
                // |B''| <= 6 max(|P0 - 2 P1 + P2|, |P1 - 2 P2 + P3|)
                let bound = 6.0
                    * second_difference(start, first, second)
                        .max(second_difference(first, second, end));
                let steps = curve_steps(bound, tolerance);
                for step in 1..=steps {
                    let sample =
                        sample_cubic(start, first, second, end, step as f64 / steps as f64);
                    emit(&mut contour, sample);
                }
                current = end;
            }
            PathSegment::Close => {
                if contour.len() >= 3 {
                    contours.push(std::mem::take(&mut contour));
                }
                contour.clear();
            }
        }
    }
    if contour.len() >= 3 {
        contours.push(contour);
    }
    contours
}

/// Expand line subpaths to filled, unioned contours with normalized winding.
pub fn outline_stroke(
    paths: &[Subpath],
    style: StrokeSpec,
) -> Result<Vec<Vec<Point>>, &'static str> {
    if !style.dash.is_empty() {
        return Err("font.dash-unsupported");
    }
    let stroke = style.to_skia(STROKE_SCALE)?;
    let mut result: Vec<Vec<[f64; 2]>> = Vec::new();
    for path in paths {
        let Some(source) = path.to_path(path.closed, STROKE_SCALE)? else {
            continue;
        };
        let Some(stroked) = source.stroke(&stroke, STROKE_RES_SCALE) else {
            continue;
        };
        let contours = flatten(&stroked, path.start, STROKE_SCALE);
        let mut overlay = FloatOverlay::<[f64; 2], i64>::from_subj_and_clip(&result, &contours);
        result = overlay
            .overlay(OverlayRule::Union, FillRule::NonZero)
            .into_iter()
            .flatten()
            .collect();
    }
    Ok(result
        .into_iter()
        .map(|contour| contour.into_iter().map(|p| Point(p[0], p[1])).collect())
        .collect())
}

#[derive(Deserialize)]
struct OutlineRequest {
    paths: Vec<Subpath>,
    stroke: StrokeSpec,
    #[serde(default)]
    fills: Vec<Subpath>,
    fill_rule: Option<String>,
}

fn outline_icon(input: OutlineRequest) -> Result<Vec<Vec<Point>>, &'static str> {
    let stroked = outline_stroke(&input.paths, input.stroke)?;
    if input.fills.is_empty() {
        return Ok(stroked);
    }
    let rule = match input.fill_rule.as_deref().unwrap_or("nonzero") {
        "nonzero" => FillRule::NonZero,
        "evenodd" => FillRule::EvenOdd,
        _ => return Err("outline.invalid-fill-rule"),
    };
    let mut filled = Vec::new();
    for path in input.fills {
        if !path.closed {
            return Err("outline.invalid-fill");
        }
        if let Some(source) = path.to_path(true, 1.0)? {
            filled.extend(flatten(&source, path.start, 1.0));
        }
    }
    let empty: Vec<Vec<[f64; 2]>> = Vec::new();
    let mut fill_overlay = FloatOverlay::<[f64; 2], i64>::from_subj_and_clip(&filled, &empty);
    let fill_shapes: Vec<Vec<[f64; 2]>> = fill_overlay
        .overlay(OverlayRule::Union, rule)
        .into_iter()
        .flatten()
        .collect();
    let stroke_contours: Vec<Vec<[f64; 2]>> = stroked
        .into_iter()
        .map(|contour| contour.into_iter().map(|p| [p.0, p.1]).collect())
        .collect();
    let mut overlay =
        FloatOverlay::<[f64; 2], i64>::from_subj_and_clip(&stroke_contours, &fill_shapes);
    Ok(overlay
        .overlay(OverlayRule::Union, FillRule::NonZero)
        .into_iter()
        .flatten()
        .map(|contour| contour.into_iter().map(|p| Point(p[0], p[1])).collect())
        .collect())
}

fn contour_area(contour: &[Point]) -> f64 {
    let Some(origin) = contour.first() else {
        return 0.0;
    };
    contour
        .iter()
        .zip(contour.iter().cycle().skip(1))
        .take(contour.len())
        .map(|(a, b)| (a.0 - origin.0) * (b.1 - origin.1) - (a.1 - origin.1) * (b.0 - origin.0))
        .sum::<f64>()
        / 2.0
}

#[wasm_bindgen]
pub fn outline_json(request: &str) -> String {
    let parsed: Result<OutlineRequest, _> = serde_json::from_str(request);
    let result = match parsed {
        Ok(input) => match outline_icon(input) {
            Ok(mut path) => {
                let before = path.len();
                path.retain(|contour| contour_area(contour).abs() >= 0.001);
                if path.len() < before {
                    serde_json::json!({ "path": path, "diagnostics": [
                        { "code": "font.degenerate-contour", "severity": "info" }
                    ] })
                } else {
                    serde_json::json!({ "path": path, "diagnostics": [] })
                }
            }
            Err(error) => serde_json::json!({ "error": error }),
        },
        Err(_) => serde_json::json!({ "error": "outline.invalid-input" }),
    };
    result.to_string()
}
