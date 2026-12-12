//! Trace analysis is shared by native validation and the browser WASM worker.
//! This is a reconstructed blocking chain, because rollout logs do not prove
//! scheduling causality or every wait's exact completion dependency.
use crate::{AgentOperation, ParsedSession, Span};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Flow {
    pub id: String,
    pub source_span_id: String,
    pub target_span_id: String,
    pub kind: String,
    pub inferred: bool,
    pub source_time: f64,
    pub target_time: f64,
}
#[derive(Clone, Debug, Serialize)]
pub struct CriticalSegment {
    pub span: Span,
    pub start: f64,
    pub end: f64,
    pub duration: f64,
}
#[derive(Clone, Debug, Default, Serialize)]
pub struct CriticalPath {
    pub segments: Vec<CriticalSegment>,
    pub total: f64,
    pub observed: f64,
    pub inferred: f64,

    pub statistics: Vec<Statistic>,
}
#[derive(Clone, Debug, Serialize)]
pub struct Statistic {
    pub name: String,
    pub count: usize,
    pub total: f64,
    pub max: f64,
    pub track: String,
}
#[derive(Debug, Serialize)]
pub struct Analysis {
    pub parallelism: crate::graph::Parallelism,
    pub flows: Vec<Flow>,
    pub path: CriticalPath,
    pub statistics: Vec<Statistic>,
}

fn excluded(span: &Span) -> bool {
    matches!(
        span.track.as_str(),
        "turns" | "messages" | "assistant" | "commentary" | "final" | "system"
    )
}
fn priority(span: &Span) -> u8 {
    match span.track.as_str() {
        "gap" => 0,
        "inference" => 1,
        "code" => 2,
        _ => 3,
    }
}
pub(crate) fn session_map(sessions: &[ParsedSession]) -> HashMap<&str, &ParsedSession> {
    let mut map = HashMap::new();
    let mut ambiguous = HashSet::new();
    for session in sessions {
        if let Some(path) = session.metadata.agent_path.as_deref() {
            if map.insert(path, session).is_some() {
                ambiguous.insert(path);
            }
        }
    }
    for path in ambiguous {
        map.remove(path);
    }
    for session in sessions {
        map.insert(session.metadata.id.as_str(), session);
    }
    // Root metadata in older logs omits agent_path even though messages target /root.
    let mut roots = sessions
        .iter()
        .filter(|session| session.metadata.parent_id.is_none());
    if let (Some(root), None) = (roots.next(), roots.next()) {
        map.entry("/root").or_insert(root);
    }
    map
}
pub(crate) fn operation_targets<'a>(
    by_id: &HashMap<&str, &'a ParsedSession>,
    parent: &ParsedSession,
    operation: &AgentOperation,
    span: &Span,
) -> Vec<&'a ParsedSession> {
    if matches!(
        span.status.as_str(),
        "error" | "failed" | "incomplete" | "running"
    ) {
        return Vec::new();
    }
    let outcome = span
        .output
        .as_deref()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(text).ok());
    if operation.kind == "wait"
        && outcome.as_ref().is_some_and(|output| {
            output["timed_out"].as_bool() == Some(true)
                || output["message"]
                    .as_str()
                    .is_some_and(|message| message.to_ascii_lowercase().contains("interrupt"))
        })
    {
        return Vec::new();
    }
    let mut targets: Vec<_> = operation
        .target_ids
        .iter()
        .filter_map(|id| {
            if let Some(&peer) = by_id.get(id.as_str()) {
                return Some(peer);
            }
            if id.starts_with('/') {
                return None;
            }
            let mut parts: Vec<_> = parent
                .metadata
                .agent_path
                .as_deref()
                .unwrap_or("/root")
                .split('/')
                .filter(|x| !x.is_empty())
                .collect();
            for segment in id.split('/') {
                match segment {
                    "" | "." => (),
                    ".." if parts.len() > 1 => {
                        parts.pop();
                    }
                    ".." => return None,
                    name => parts.push(name),
                }
            }
            by_id.get(format!("/{}", parts.join("/")).as_str()).copied()
        })
        .collect();
    if operation.kind == "wait"
        && operation.target_ids.is_empty()
        && crate::normalized(&span.name) == "wait_agent"
        && outcome.as_ref().is_some_and(|output| {
            output["timed_out"].as_bool() == Some(false)
                && output["message"].as_str().is_some_and(|message| {
                    message
                        .trim()
                        .trim_end_matches('.')
                        .eq_ignore_ascii_case("Wait completed")
                })
        })
    {
        // This tool waits for any child mailbox update. A successful result plus
        // a recorded direct-child completion within the interval permits the
        // same reconstructed join as a named wait; timeout alone never does.
        let reported = outcome.as_ref().map(crate::targets).unwrap_or_default();
        targets.extend(by_id.values().copied().filter(|child| {
            child.metadata.parent_id.as_deref() == Some(&parent.metadata.id)
                && (reported.is_empty()
                    || reported.iter().any(|id| {
                        by_id
                            .get(id.as_str())
                            .is_some_and(|matched| matched.metadata.id == child.metadata.id)
                    }))
        }));
    }
    targets.sort_by(|a, b| a.metadata.id.cmp(&b.metadata.id));
    targets.dedup_by(|a, b| a.metadata.id == b.metadata.id);
    targets
}
pub use crate::graph::build_flows;
fn append(segments: &mut Vec<CriticalSegment>, span: &Span, start: f64, end: f64) {
    if end <= start {
        return;
    }
    if let Some(last) = segments.last_mut() {
        if last.span.id == span.id && last.end == start {
            last.end = end;
            last.duration += end - start;
            return;
        }
    }
    segments.push(CriticalSegment {
        span: span.clone(),
        start,
        end,
        duration: end - start,
    });
}
fn walk(
    by_id: &HashMap<&str, &ParsedSession>,
    id: &str,
    start: f64,
    end: f64,
    visited: &mut HashSet<String>,
) -> Vec<CriticalSegment> {
    let Some(session) = by_id.get(id) else {
        return Vec::new();
    };
    if visited.len() >= 128 || !visited.insert(session.metadata.id.clone()) {
        return Vec::new();
    }
    let spans: Vec<&Span> = session
        .spans
        .iter()
        .filter(|span| {
            !excluded(span)
                && span.end_time > span.start_time
                && span.end_time > start
                && span.start_time < end
        })
        .collect();
    let mut events: Vec<(f64, bool, usize)> = spans
        .iter()
        .enumerate()
        .flat_map(|(i, span)| {
            [
                (span.start_time.max(start), true, i),
                (span.end_time.min(end), false, i),
            ]
        })
        .collect();
    events.sort_by(|a, b| {
        a.0.total_cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
    });
    // Nonnegative finite duration bits preserve numeric order. A sorted
    // active set avoids scanning every concurrent span at every boundary.
    let mut active = BTreeSet::new();
    let mut segments = Vec::new();
    let mut previous = start;
    for (time, is_start, index) in events {
        if time > previous {
            if let Some(&(_, _, _, i)) = active.first() {
                append(&mut segments, spans[i], previous, time);
            }
        }
        let span = spans[index];
        let key = (
            std::cmp::Reverse(priority(span)),
            (span.end_time - span.start_time).to_bits(),
            span.id.as_str(),
            index,
        );
        if is_start {
            active.insert(key);
        } else {
            active.remove(&key);
        }
        previous = time;
    }
    let mut result = Vec::new();
    for segment in segments {
        if segment.span.track != "agent_wait" {
            result.push(segment);
            continue;
        }
        let op = session
            .agent_operations
            .iter()
            .find(|op| op.span_id == segment.span.id && op.kind == "wait");
        let finished = op
            .into_iter()
            .flat_map(|op| operation_targets(by_id, session, op, &segment.span))
            .filter_map(|child| {
                child
                    .turns
                    .iter()
                    .filter(|turn| {
                        matches!(turn.status.as_str(), "complete" | "completed")
                            && turn.end_time >= segment.start
                            && turn.end_time <= segment.end
                    })
                    .max_by(|a, b| a.end_time.total_cmp(&b.end_time))
                    .map(|turn| (child.metadata.id.as_str(), turn.end_time))
            })
            .max_by(|a, b| a.1.total_cmp(&b.1));
        let Some((child_id, completion)) = finished else {
            result.push(segment);
            continue;
        };
        let children = walk(by_id, child_id, segment.start, completion, visited);
        if children.is_empty() {
            result.push(segment);
            continue;
        }
        let mut cursor = segment.start;
        for child in children {
            if child.start > cursor {
                append(&mut result, &segment.span, cursor, child.start);
            }
            cursor = child.end;
            result.push(child);
        }
        if cursor < segment.end {
            append(&mut result, &segment.span, cursor, segment.end);
        }
    }
    visited.remove(&session.metadata.id);
    result
}
pub fn aggregate(spans: &[Span]) -> Vec<Statistic> {
    let mut map: BTreeMap<(String, String), Statistic> = BTreeMap::new();
    for span in spans {
        let duration = (span.end_time - span.start_time).max(0.0);
        let row = map
            .entry((span.track.clone(), span.name.clone()))
            .or_insert_with(|| Statistic {
                name: span.name.clone(),
                count: 0,
                total: 0.0,
                max: 0.0,
                track: span.track.clone(),
            });
        row.count += 1;
        row.total += duration;
        row.max = row.max.max(duration);
    }
    let mut rows: Vec<_> = map.into_values().collect();
    rows.sort_by(|a, b| {
        b.total
            .total_cmp(&a.total)
            .then_with(|| a.name.cmp(&b.name))
    });
    rows
}
pub fn critical_path(
    sessions: &[ParsedSession],
    root_id: &str,
    start: f64,
    end: f64,
) -> CriticalPath {
    let segments = walk(
        &session_map(sessions),
        root_id,
        start,
        end,
        &mut HashSet::new(),
    );
    let observed = segments
        .iter()
        .filter(|s| !s.span.inferred)
        .map(|s| s.duration)
        .sum();
    let inferred = segments
        .iter()
        .filter(|s| s.span.inferred)
        .map(|s| s.duration)
        .sum();
    let mut merged: HashMap<&str, Span> = HashMap::new();
    // Count each operation once even if nesting splits its contribution into segments.
    for segment in &segments {
        let span = merged.entry(&segment.span.id).or_insert_with(|| {
            let mut s = segment.span.clone();
            s.start_time = 0.0;
            s.end_time = 0.0;
            s
        });
        span.end_time += segment.duration;
    }
    let stats = aggregate(&merged.into_values().collect::<Vec<_>>());
    CriticalPath {
        segments,
        total: observed + inferred,
        observed,
        inferred,

        statistics: stats,
    }
}
pub fn analyze(sessions: &[ParsedSession], root_id: &str, start: f64, end: f64) -> Analysis {
    let spans: Vec<Span> = sessions
        .iter()
        .flat_map(|s| &s.spans)
        .filter(|span| span.track != "turns" && span.end_time >= start && span.start_time <= end)
        .map(|span| {
            let mut span = span.clone();
            span.start_time = span.start_time.max(start);
            span.end_time = span.end_time.min(end);
            span
        })
        .collect();
    Analysis {
        parallelism: crate::graph::parallelism(sessions, start, end),
        flows: build_flows(sessions, start, end),
        path: critical_path(sessions, root_id, start, end),
        statistics: aggregate(&spans),
    }
}
