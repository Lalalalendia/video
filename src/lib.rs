//! Independent overlapping intervals on indexed PTS or a continuous request clock.
use std::collections::{BTreeMap, BTreeSet};

pub type Tick = u64;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Span {
    pub start: Tick,
    pub end: Tick,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PlanError {
    InvalidTimeline,
    InvalidSpan(u64),
    EmptyAfterSnap(u64),
    DuplicateId(u64),
    EmptyProfile(u64),
    InvalidWorkerLimit,
}

#[derive(Debug, Clone)]
pub struct Timeline {
    pts: Vec<Tick>,
    eof: Tick,
}

impl Timeline {
    pub fn new(pts: Vec<Tick>, eof: Tick) -> Result<Self, PlanError> {
        if pts.first() != Some(&0)
            || pts.windows(2).any(|w| w[0] >= w[1])
            || pts.last().is_none_or(|last| *last >= eof)
        {
            return Err(PlanError::InvalidTimeline);
        }
        Ok(Self { pts, eof })
    }

    /// For input seeking, let the decoder resolve timestamps. Avoid a full frame
    /// scan and a millisecond-size lookup table on multi-hour sources.
    pub fn continuous(eof: Tick) -> Result<Self, PlanError> {
        if eof == 0 {
            return Err(PlanError::InvalidTimeline);
        }
        Ok(Self {
            pts: Vec::new(),
            eof,
        })
    }

    fn ceil_boundary(&self, tick: Tick) -> Tick {
        if self.pts.is_empty() {
            return tick;
        }
        let i = self.pts.partition_point(|p| *p < tick);
        self.pts.get(i).copied().unwrap_or(self.eof)
    }

    pub fn snap(&self, id: u64, span: Span) -> Result<Span, PlanError> {
        if span.start >= span.end || span.end > self.eof {
            return Err(PlanError::InvalidSpan(id));
        }
        let start = self.ceil_boundary(span.start);
        let end = self.ceil_boundary(span.end);
        if start >= end {
            return Err(PlanError::EmptyAfterSnap(id));
        }
        Ok(Span { start, end })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ClipRequest {
    pub id: u64,
    pub span: Span,
    /// A canonical identity for the entire absolute-time visual transform and
    /// output video codec settings. A matching string alone cannot prove that
    /// two recipes are compatible; the caller must establish that property.
    pub profile: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlannedClip {
    pub id: u64,
    pub requested: Span,
    pub effective: Span,
    pub profile: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GroupPlan {
    pub profile: String,
    pub clip_indices: Vec<usize>,
    /// Read windows only: never replace individual output clips with these.
    pub read_windows: Vec<Span>,
    pub boundaries: Vec<Tick>,
    /// Both start and end boundaries, except EOF which has no frame.
    pub candidate_keyframes: Vec<Tick>,
    pub total_ticks: u128,
    pub union_ticks: u128,
    pub peak_active: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExportPlan {
    pub clips: Vec<PlannedClip>,
    pub groups: Vec<GroupPlan>,
    pub worker_limit: usize,
}

fn make_group(profile: String, indices: Vec<usize>, clips: &[PlannedClip], eof: Tick) -> GroupPlan {
    let mut spans: Vec<Span> = indices.iter().map(|&i| clips[i].effective).collect();
    spans.sort_unstable_by_key(|s| (s.start, s.end));
    let mut read_windows: Vec<Span> = Vec::new();
    let mut events = Vec::new();
    let mut boundaries = BTreeSet::new();
    let mut total_ticks = 0u128;
    for span in spans {
        total_ticks += u128::from(span.end - span.start);
        // false (end) sorts before true (start) at a shared boundary.
        events.push((span.start, true));
        events.push((span.end, false));
        boundaries.insert(span.start);
        boundaries.insert(span.end);
        if let Some(last) = read_windows.last_mut().filter(|w| span.start <= w.end) {
            last.end = last.end.max(span.end);
            continue;
        }
        read_windows.push(span);
    }
    events.sort_unstable();
    let (mut active, mut peak_active) = (0usize, 0usize);
    for (_, is_start) in events {
        if is_start {
            active += 1;
            peak_active = peak_active.max(active);
        } else {
            active -= 1;
        }
    }
    let union_ticks = read_windows
        .iter()
        .map(|s| u128::from(s.end - s.start))
        .sum();
    let boundaries: Vec<Tick> = boundaries.into_iter().collect();
    let candidate_keyframes = boundaries.iter().copied().filter(|&t| t < eof).collect();
    GroupPlan {
        profile,
        clip_indices: indices,
        read_windows,
        boundaries,
        candidate_keyframes,
        total_ticks,
        union_ticks,
        peak_active,
    }
}

pub fn plan(
    timeline: &Timeline,
    requests: &[ClipRequest],
    max_workers: usize,
) -> Result<ExportPlan, PlanError> {
    if max_workers == 0 {
        return Err(PlanError::InvalidWorkerLimit);
    }
    let mut ids = BTreeSet::new();
    let mut groups: BTreeMap<String, Vec<usize>> = BTreeMap::new();
    let mut clips = Vec::with_capacity(requests.len());
    for r in requests {
        if !ids.insert(r.id) {
            return Err(PlanError::DuplicateId(r.id));
        }
        if r.profile.is_empty() {
            return Err(PlanError::EmptyProfile(r.id));
        }
        let effective = timeline.snap(r.id, r.span)?;
        groups
            .entry(r.profile.clone())
            .or_default()
            .push(clips.len());
        clips.push(PlannedClip {
            id: r.id,
            requested: r.span,
            effective,
            profile: r.profile.clone(),
        });
    }
    let groups = groups
        .into_iter()
        .map(|(p, indices)| make_group(p, indices, &clips, timeline.eof))
        .collect();
    Ok(ExportPlan {
        worker_limit: max_workers.min(clips.len()),
        clips,
        groups,
    })
}

#[cfg(test)]
mod tests;
