//! Resolve communication against the complete loaded cohort before clipping.
//! A zoom or turn filter must never reassign a receive to a different sender.
use super::{
    analysis::{operation_targets, session_map, Flow},
    ParsedSession, Span,
};
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct Parallelism {
    pub peak: usize,
    pub overlap_ms: f64,
    pub windows: Vec<Window>,
}
#[derive(Serialize, Debug)]
pub struct Window {
    pub start: f64,
    pub end: f64,
    pub agents: usize,
}

pub fn parallelism(sessions: &[ParsedSession], start: f64, end: f64) -> Parallelism {
    let mut events = Vec::new();
    for (i, s) in sessions.iter().enumerate() {
        for t in &s.turns {
            let (a, b) = (start.max(t.start_time), end.min(t.end_time));
            if a < b {
                events.extend([(a, i, 1i32), (b, i, -1)])
            }
        }
    }
    events.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut result = Parallelism::default();
    let mut active = HashMap::new();
    let mut last = start;
    for (time, i, delta) in events {
        let agents = active.len();
        if last < time && agents > 0 {
            if agents > 1 {
                result.overlap_ms += time - last
            }
            result.peak = result.peak.max(agents);
            if let Some(w) = result
                .windows
                .last_mut()
                .filter(|w| w.agents == agents && w.end == last)
            {
                w.end = time
            } else {
                result.windows.push(Window {
                    start: last,
                    end: time,
                    agents,
                })
            }
        }
        let depth = active.entry(i).or_insert(0);
        *depth += delta;
        if *depth == 0 {
            active.remove(&i);
        }
        last = time;
    }
    result
}

pub fn build_flows(sessions: &[ParsedSession], start: f64, end: f64) -> Vec<Flow> {
    let directory = session_map(sessions);
    let spans: HashMap<_, _> = sessions
        .iter()
        .flat_map(|s| &s.spans)
        .map(|s| (s.id.as_str(), s))
        .collect();
    let mut pending = Vec::new();
    for actor in sessions {
        for op in &actor.agent_operations {
            let Some(&call) = spans.get(op.span_id.as_str()) else {
                continue;
            };
            if matches!(call.status.as_str(), "error" | "failed") || op.kind == "close" {
                continue;
            }
            for peer in operation_targets(&directory, actor, op, call) {
                if actor.metadata.id == peer.metadata.id {
                    continue;
                }
                pending.push((actor, op, call, peer));
            }
        }
    }
    pending.sort_by(|a, b| {
        a.2.start_time
            .total_cmp(&b.2.start_time)
            .then_with(|| a.2.id.cmp(&b.2.id))
    });
    let mut claimed = HashSet::new();
    let mut links = Vec::new();
    // Reserve exact correlations globally before considering chronological matches.
    for exact in [true, false] {
        for &(actor, op, call, peer) in &pending {
            if exact && (op.kind != "send" || call.call_id.is_none()) {
                continue;
            }
            let dispatch = (&call.id, &peer.metadata.id);
            if claimed.contains(&dispatch) {
                continue;
            }
            let mut a = call.start_time;
            let mut b = call.end_time;
            let endpoint = match op.kind.as_str() {
                "send" => peer
                    .spans
                    .iter()
                    .filter(|s| {
                        s.track == "agent_messages"
                            && s.name == "Agent message received"
                            && s.start_time >= a
                            && !claimed.contains(&(&s.id, &peer.metadata.id))
                            && s.target_agent_id.as_deref().is_none_or(|from| {
                                directory
                                    .get(from)
                                    .is_some_and(|x| x.metadata.id == actor.metadata.id)
                            })
                            && if exact {
                                call.call_id == s.call_id
                            } else {
                                s.call_id.is_none()
                            }
                    })
                    .min_by(|x, y| x.start_time.total_cmp(&y.start_time)),
                "spawn" | "resume" => peer
                    .spans
                    .iter()
                    .filter(|s| s.start_time >= a && !matches!(s.track.as_str(), "usage" | "gap"))
                    .min_by(|x, y| {
                        x.start_time
                            .total_cmp(&y.start_time)
                            .then_with(|| (x.track != "turns").cmp(&(y.track != "turns")))
                    }),
                "wait" => {
                    let Some(turn) = peer
                        .turns
                        .iter()
                        .filter(|t| {
                            matches!(t.status.as_str(), "complete" | "completed")
                                && t.end_time >= a
                                && t.end_time <= b
                        })
                        .max_by(|x, y| x.end_time.total_cmp(&y.end_time))
                    else {
                        continue;
                    };
                    peer.spans
                        .iter()
                        .find(|s| s.track == "turns" && s.turn_id.as_ref() == Some(&turn.id))
                        .or_else(|| {
                            peer.spans
                                .iter()
                                .filter(|s| s.end_time >= a && s.end_time <= turn.end_time)
                                .max_by(|x, y| x.end_time.total_cmp(&y.end_time))
                        })
                }
                _ => None,
            };
            let Some(other) = endpoint else { continue };
            claimed.insert(dispatch);
            if op.kind == "send" {
                claimed.insert((&other.id, &peer.metadata.id));
            }
            let (from, to): (&Span, &Span) = if op.kind == "wait" {
                a = other.end_time;
                (other, call)
            } else {
                b = other.start_time;
                (call, other)
            };
            if a < start || b > end || b < a {
                continue;
            }
            links.push(Flow {
                id: format!("{}:{}:{}", from.id, to.id, op.kind),
                source_span_id: from.id.clone(),
                target_span_id: to.id.clone(),
                source_time: a,
                target_time: b,
                kind: op.kind.clone(),
                inferred: !exact,
            });
        }
    }
    links
}
