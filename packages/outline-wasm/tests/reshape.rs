use iconforge_outline_wasm::{reshape_fill, reshape_json, Point, ReshapeOp, Segment, Subpath};

fn polygon(points: &[(f64, f64)]) -> Subpath {
    Subpath {
        start: Point(points[0].0, points[0].1),
        segments: points[1..]
            .iter()
            .map(|p| Segment::L {
                to: Point(p.0, p.1),
            })
            .collect(),
        closed: true,
    }
}

fn square(x: f64, y: f64, size: f64) -> Subpath {
    polygon(&[(x, y), (x + size, y), (x + size, y + size), (x, y + size)])
}

fn area(paths: &[Vec<Point>]) -> f64 {
    paths
        .iter()
        .map(|contour| {
            let n = contour.len();
            (0..n)
                .map(|i| {
                    let (a, b) = (contour[i], contour[(i + 1) % n]);
                    a.0 * b.1 - a.1 * b.0
                })
                .sum::<f64>()
                / 2.0
        })
        .sum::<f64>()
        .abs()
}

fn bounds(paths: &[Vec<Point>]) -> (f64, f64, f64, f64) {
    let points: Vec<_> = paths.iter().flatten().collect();
    (
        points.iter().map(|p| p.0).fold(f64::INFINITY, f64::min),
        points.iter().map(|p| p.1).fold(f64::INFINITY, f64::min),
        points.iter().map(|p| p.0).fold(f64::NEG_INFINITY, f64::max),
        points.iter().map(|p| p.1).fold(f64::NEG_INFINITY, f64::max),
    )
}

fn close(a: f64, b: f64, tolerance: f64) -> bool {
    (a - b).abs() <= tolerance
}

fn offset(distance: f64, join: &str) -> ReshapeOp {
    ReshapeOp::Offset {
        distance,
        join: join.into(),
        miter_limit: 4.0,
    }
}

#[test]
fn miter_offset_grows_a_square_with_sharp_corners() {
    let result = reshape_fill(&[square(4.0, 4.0, 16.0)], "nonzero", &offset(2.0, "miter")).unwrap();
    assert_eq!(bounds(&result.path), (2.0, 2.0, 22.0, 22.0));
    assert!(close(area(&result.path), 400.0, 0.01));
    assert!(!result.parts_removed);
}

#[test]
fn negative_offset_shrinks() {
    let result =
        reshape_fill(&[square(4.0, 4.0, 16.0)], "nonzero", &offset(-2.0, "miter")).unwrap();
    assert_eq!(bounds(&result.path), (6.0, 6.0, 18.0, 18.0));
    assert!(close(area(&result.path), 144.0, 0.01));
}

#[test]
fn round_offset_has_round_corners() {
    let result = reshape_fill(&[square(4.0, 4.0, 16.0)], "nonzero", &offset(2.0, "round")).unwrap();
    let expected = 256.0 + 4.0 * 16.0 * 2.0 + std::f64::consts::PI * 4.0;
    assert!(
        close(area(&result.path), expected, 0.05),
        "{}",
        area(&result.path)
    );
}

#[test]
fn rounding_cuts_convex_corners_and_keeps_the_extent() {
    let result = reshape_fill(
        &[square(4.0, 4.0, 16.0)],
        "nonzero",
        &ReshapeOp::Round { radius: 2.0 },
    )
    .unwrap();
    let (min_x, min_y, max_x, max_y) = bounds(&result.path);
    assert!(close(min_x, 4.0, 0.002) && close(min_y, 4.0, 0.002));
    assert!(close(max_x, 20.0, 0.002) && close(max_y, 20.0, 0.002));
    let expected = 256.0 - (4.0 - std::f64::consts::PI) * 4.0;
    assert!(
        close(area(&result.path), expected, 0.05),
        "{}",
        area(&result.path)
    );
}

#[test]
fn rounding_fills_concave_corners() {
    // An L shape: 12 x 4 bar plus a 4 x 8 leg; one concave corner at (8, 8).
    let shape = polygon(&[
        (4.0, 4.0),
        (16.0, 4.0),
        (16.0, 8.0),
        (8.0, 8.0),
        (8.0, 16.0),
        (4.0, 16.0),
    ]);
    let before = 12.0 * 4.0 + 4.0 * 8.0;
    let result = reshape_fill(&[shape], "nonzero", &ReshapeOp::Round { radius: 1.0 }).unwrap();
    let corner = 1.0 - std::f64::consts::PI / 4.0;
    // Five convex corners lose `corner` each, the concave one gains it.
    let expected = before - 5.0 * corner + corner;
    assert!(
        close(area(&result.path), expected, 0.05),
        "{}",
        area(&result.path)
    );
}

#[test]
fn holes_follow_the_fill_rule() {
    let ring = [square(4.0, 4.0, 16.0), square(8.0, 8.0, 8.0)];
    let result = reshape_fill(&ring, "evenodd", &offset(1.0, "miter")).unwrap();
    // Outer 18 x 18, hole shrinks to 6 x 6.
    assert!(
        close(area(&result.path), 324.0 - 36.0, 0.01),
        "{}",
        area(&result.path)
    );
    assert_eq!(result.path.len(), 2);
}

#[test]
fn rounding_reports_parts_narrower_than_the_corner_diameter() {
    let shapes = [
        square(4.0, 4.0, 10.0),
        polygon(&[(16.0, 4.0), (16.5, 4.0), (16.5, 14.0), (16.0, 14.0)]),
    ];
    let result = reshape_fill(&shapes, "nonzero", &ReshapeOp::Round { radius: 1.0 }).unwrap();
    assert!(result.parts_removed);
    assert!(close(bounds(&result.path).2, 14.0, 0.002));
}

#[test]
fn errors_are_codes() {
    let thin = polygon(&[(4.0, 4.0), (4.5, 4.0), (4.5, 14.0), (4.0, 14.0)]);
    assert_eq!(
        reshape_fill(&[thin.clone()], "nonzero", &offset(-1.0, "miter")).err(),
        Some("reshape.empty-result")
    );
    assert_eq!(
        reshape_fill(&[thin.clone()], "nonzero", &offset(f64::NAN, "miter")).err(),
        Some("reshape.invalid-distance")
    );
    assert_eq!(
        reshape_fill(&[thin.clone()], "nonzero", &offset(1.0, "square")).err(),
        Some("reshape.invalid-join")
    );
    assert_eq!(
        reshape_fill(&[thin.clone()], "winding", &offset(1.0, "miter")).err(),
        Some("reshape.invalid-fill-rule")
    );
    assert_eq!(
        reshape_fill(&[thin], "nonzero", &ReshapeOp::Round { radius: -1.0 }).err(),
        Some("reshape.invalid-radius")
    );
    let mut open = square(4.0, 4.0, 4.0);
    open.closed = false;
    assert_eq!(
        reshape_fill(&[open], "nonzero", &offset(1.0, "miter")).err(),
        Some("reshape.invalid-fill")
    );
}

#[test]
fn json_entry_point() {
    let request = r#"{"fills":[{"start":[4,4],"segments":[{"k":"L","to":[20,4]},{"k":"L","to":[20,20]},{"k":"L","to":[4,20]}],"closed":true}],
        "fill_rule":"nonzero","op":{"kind":"round","radius":2}}"#;
    let reply: serde_json::Value = serde_json::from_str(&reshape_json(request)).unwrap();
    assert!(reply["path"].as_array().unwrap().len() == 1);
    assert_eq!(reply["diagnostics"], serde_json::json!([]));
    let bad: serde_json::Value = serde_json::from_str(&reshape_json("{}")).unwrap();
    assert_eq!(bad["error"], "outline.invalid-input");
}

#[test]
fn output_is_deterministic() {
    let shape = polygon(&[
        (4.0, 4.0),
        (16.0, 4.0),
        (16.0, 8.0),
        (8.0, 8.0),
        (8.0, 16.0),
        (4.0, 16.0),
    ]);
    let first = reshape_fill(
        &[shape.clone()],
        "nonzero",
        &ReshapeOp::Round { radius: 1.5 },
    )
    .unwrap();
    let second = reshape_fill(&[shape], "nonzero", &ReshapeOp::Round { radius: 1.5 }).unwrap();
    assert_eq!(format!("{:?}", first.path), format!("{:?}", second.path));
}

#[test]
fn thinning_a_rounded_shape_past_its_width_leaves_nothing() {
    // Regression: building the thinning band from one wide stroke turned its inner outline inside out and left
    // slivers of a rounded shape behind instead of reporting that nothing is left.
    let grown = reshape_fill(&[square(4.0, 4.0, 16.0)], "nonzero", &offset(1.0, "miter")).unwrap();
    let as_fill: Vec<Subpath> = grown
        .path
        .iter()
        .map(|contour| Subpath {
            start: contour[0],
            segments: contour[1..].iter().map(|p| Segment::L { to: *p }).collect(),
            closed: true,
        })
        .collect();
    let rounded = reshape_fill(&as_fill, "nonzero", &ReshapeOp::Round { radius: 1.0 }).unwrap();
    let rounded_fill: Vec<Subpath> = rounded
        .path
        .iter()
        .map(|contour| Subpath {
            start: contour[0],
            segments: contour[1..].iter().map(|p| Segment::L { to: *p }).collect(),
            closed: true,
        })
        .collect();
    for distance in [-9.5, -10.0, -30.0] {
        assert_eq!(
            reshape_fill(&rounded_fill, "nonzero", &offset(distance, "miter")).err(),
            Some("reshape.empty-result"),
            "{distance}"
        );
    }
    let thinner = reshape_fill(&rounded_fill, "nonzero", &offset(-5.0, "miter")).unwrap();
    assert_eq!(thinner.path.len(), 1);
    assert!(
        close(area(&thinner.path), 64.0, 0.05),
        "{}",
        area(&thinner.path)
    );
}
