use super::*;

fn req(id: u64, start: Tick, end: Tick, profile: &str) -> ClipRequest {
    ClipRequest {
        id,
        span: Span { start, end },
        profile: profile.into(),
    }
}
fn timeline() -> Timeline {
    Timeline::new(vec![0, 2, 5, 6, 9], 10).unwrap()
}

#[test]
fn eof_is_a_boundary_but_not_a_keyframe() {
    let p = plan(&timeline(), &[req(1, 5, 10, "a")], 4).unwrap();
    assert_eq!(p.clips[0].effective, Span { start: 5, end: 10 });
    assert_eq!(p.groups[0].candidate_keyframes, vec![5]);
    assert_eq!(p.groups[0].boundaries, vec![5, 10]);
}

#[test]
fn vfr_snap_and_empty_interval() {
    assert_eq!(
        timeline().snap(1, Span { start: 1, end: 8 }),
        Ok(Span { start: 2, end: 9 })
    );
    assert_eq!(
        timeline().snap(1, Span { start: 3, end: 4 }),
        Err(PlanError::EmptyAfterSnap(1))
    );
    assert_eq!(
        timeline().snap(1, Span { start: 3, end: 11 }),
        Err(PlanError::InvalidSpan(1))
    );
}

#[test]
fn nested_and_duplicate_spans_keep_all_outputs() {
    let p = plan(
        &timeline(),
        &[req(10, 0, 10, "a"), req(11, 2, 6, "a"), req(12, 2, 6, "a")],
        2,
    )
    .unwrap();
    assert_eq!(
        p.clips.iter().map(|c| c.id).collect::<Vec<_>>(),
        vec![10, 11, 12]
    );
    let g = &p.groups[0];
    assert_eq!((g.total_ticks, g.union_ticks, g.peak_active), (18, 10, 3));
    assert_eq!(p.worker_limit, 2);
}

#[test]
fn adjacent_spans_are_not_simultaneously_active() {
    let p = plan(&timeline(), &[req(1, 0, 5, "a"), req(2, 5, 10, "a")], 4).unwrap();
    assert_eq!(p.groups[0].peak_active, 1);
    assert_eq!(p.groups[0].read_windows, vec![Span { start: 0, end: 10 }]);
}

#[test]
fn separate_profiles_and_gaps() {
    let p = plan(
        &timeline(),
        &[req(1, 0, 2, "a"), req(2, 5, 10, "a"), req(3, 0, 10, "b")],
        9,
    )
    .unwrap();
    assert_eq!(p.groups.len(), 2);
    assert_eq!(
        p.groups[0].read_windows,
        vec![Span { start: 0, end: 2 }, Span { start: 5, end: 10 }]
    );
    assert_eq!(p.groups[0].union_ticks, 7);
    assert_eq!(p.groups[1].union_ticks, 10);
}

#[test]
fn invalid_inputs() {
    assert!(matches!(
        Timeline::new(vec![0, 0], 1),
        Err(PlanError::InvalidTimeline)
    ));
    assert!(matches!(
        Timeline::new(vec![1], 2),
        Err(PlanError::InvalidTimeline)
    ));
    assert!(matches!(
        Timeline::new(vec![0, 5], 5),
        Err(PlanError::InvalidTimeline)
    ));
    assert_eq!(
        plan(&timeline(), &[req(1, 0, 5, "a"), req(1, 5, 10, "b")], 4),
        Err(PlanError::DuplicateId(1))
    );
    assert_eq!(
        plan(&timeline(), &[req(1, 0, 5, "")], 4),
        Err(PlanError::EmptyProfile(1))
    );
    assert_eq!(
        plan(&timeline(), &[], 0),
        Err(PlanError::InvalidWorkerLimit)
    );
    assert_eq!(plan(&timeline(), &[], 4).unwrap().worker_limit, 0);
}

#[test]
fn exhaustive_against_tick_oracle() {
    let t = Timeline::new((0..10).collect(), 10).unwrap();
    let spans: Vec<Span> = (0..10)
        .flat_map(|start| ((start + 1)..=10).map(move |end| Span { start, end }))
        .collect();
    for a in &spans {
        for b in &spans {
            let p = plan(
                &t,
                &[req(1, a.start, a.end, "a"), req(2, b.start, b.end, "a")],
                2,
            )
            .unwrap();
            let counts: Vec<usize> = (0..10)
                .map(|x| [a, b].iter().filter(|s| s.start <= x && x < s.end).count())
                .collect();
            let g = &p.groups[0];
            assert_eq!(
                g.union_ticks,
                counts.iter().filter(|&&c| c > 0).count() as u128
            );
            assert_eq!(g.peak_active, *counts.iter().max().unwrap());
            assert_eq!(g.total_ticks, counts.iter().sum::<usize>() as u128);
        }
    }
}

#[test]
fn wide_total_uses_u128() {
    let t = Timeline::new(vec![0], u64::MAX).unwrap();
    let p = plan(&t, &[req(1, 0, u64::MAX, "a"), req(2, 0, u64::MAX, "a")], 2).unwrap();
    assert_eq!(p.groups[0].total_ticks, 2 * u128::from(u64::MAX));
}

#[test]
fn continuous_clock_does_not_quantize_requests() {
    let t = Timeline::continuous(36_000_000).unwrap();
    let p = plan(
        &t,
        &[req(1, 123, 12345, "v"), req(2, 123, 36_000_000, "v")],
        1,
    )
    .unwrap();
    assert_eq!(
        p.clips[0].effective,
        Span {
            start: 123,
            end: 12345
        }
    );
    assert_eq!(p.groups[0].union_ticks, 36_000_000 - 123);
}
